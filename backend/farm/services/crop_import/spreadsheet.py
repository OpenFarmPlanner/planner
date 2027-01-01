"""Preview and apply for the crops page's spreadsheet import.

Separate from `analysis`/`apply` in this package, which serve the agent API's
draft-based import: this one takes already-parsed rows straight from the
spreadsheet the user uploaded and reports, or applies, one outcome per row.
"""

from collections import ChainMap
from collections.abc import Iterable, MutableMapping
from decimal import Decimal, InvalidOperation
from functools import cache
from typing import Any

from django.db import transaction
from rest_framework.exceptions import ValidationError

from crops.plant_families import coerce_plant_family_key
from crops.services import find_species_by_common_name, match_species_by_common_name
from farm.crops.serializers import CropSerializer
from farm.crops.serializers.crops import SKIP_SPECIES_REVIEW_CONTEXT
from farm.models import Crop, Project, Supplier
from farm.services.crop_companions import (
    LEGACY_COMPANION_LIMIT_CODE,
    CompanionNameResolver,
    ImportCompanionIndex,
    apply_import_companions,
    link_free_text_companions,
    preview_import_companions,
    preview_row_companions,
)
from farm.services.crop_inheritance import CROP_SPECIES_INVARIANT_FIELDS, lock_crop_project
from farm.services.data_ceilings import DataCeilingReached
from farm.services.timing_windows import (
    KIND_HARVEST,
    TIMING_WINDOW_KINDS,
    TimingWindow,
    load_timing_window_index,
    sort_windows,
)
from farm.utils import normalize_supplier_name, normalize_text

from .field_specs import INHERIT_DISPLAY_COLOR
from .germination import apply_germination_cells
from .growing_methods import GROWING_METHODS_KEY, apply_growing_method_cells, growing_method_diff
from .plant_health import apply_plant_health_cell
from .specific_properties import SpecificPropertyImportError, apply_specific_property_cells
from .supplier_associations import (
    INVALID_SUPPLIER_NAMES,
    add_supplier_associations,
    parse_supplier_associations,
    supplier_association_diff,
)
from .supplier_offers import (
    INVALID_SUPPLIER_OFFERS,
    SELECTED_SUPPLIER_WITHOUT_OFFER,
    SUPPLIER_OFFER_CURRENCY_CONFLICT,
    OfferImport,
    apply_offer_import,
    check_selection,
    drop_superseded_supplier_inputs,
    offer_import_diff,
    offered_supplier_names,
    plan_offer_changes,
    pop_offer_import,
    read_offer_import,
)
from .timing_windows import (
    PARSE_ERROR_MESSAGES,
    TimingWindowParseError,
    parse_timing_window_cell,
)

_ROW_SHAPE_ERROR = 'Entry must be an object with at least a "name" field.'
_COMPANION_FIELDS = ('good_companions', 'bad_companions')
_REFERENCE_FIELDS = ('image_file_id', 'supplier_id', 'crop_species')
_PROJECT_REFERENCE_ERRORS = {
    'image_file_id': 'image_file_project_mismatch',
    'supplier_id': 'supplier_project_mismatch',
}


def _pop_companions(crop_data: dict) -> dict[str, Any]:
    """Take the neighbour columns off a row; they are applied once every row exists."""
    return {name: crop_data.pop(name) for name in _COMPANION_FIELDS if name in crop_data}


# One text column per window kind ("Anfang März bis Ende April; KW 30").
TIMING_WINDOW_COLUMNS: dict[str, str] = {f'{kind}_windows': kind for kind in TIMING_WINDOW_KINDS}

# Text in the legacy harvest-duration column, sent separately from numeric days.
HARVEST_DURATION_TEXT_KEY = 'harvest_duration_days_text'


def _own_windows(crop: Crop | None) -> list[TimingWindow]:
    if crop is None or crop.pk is None:
        return []
    return load_timing_window_index([crop.pk]).get(crop.pk, [])


def apply_timing_window_cells(crop_data: dict, existing_crop: Crop | None) -> list[dict[str, Any]]:
    """Turn the window columns of a row into ``timing_windows``; return one issue per rejected cell.

    A cell replaces the windows of its kind only; kinds without a cell keep the
    crop's windows (an empty cell changes nothing, like for every other
    column). A rejected cell is dropped with an issue and the rest of the row
    is imported.
    """
    cells = {key: crop_data.pop(key) for key in TIMING_WINDOW_COLUMNS if key in crop_data}
    parsed: dict[str, list[TimingWindow]] = {}
    legacy_harvest = crop_data.pop(HARVEST_DURATION_TEXT_KEY, None)
    issues: list[dict[str, Any]] = []
    for column, value in cells.items():
        if value is None or not str(value).strip():
            continue
        try:
            parsed[TIMING_WINDOW_COLUMNS[column]] = parse_timing_window_cell(
                TIMING_WINDOW_COLUMNS[column], value,
            )
        except TimingWindowParseError as error:
            issues.append({
                'field': column,
                'value': error.value,
                'code': error.code,
                'message': PARSE_ERROR_MESSAGES[error.code],
            })
    if legacy_harvest and KIND_HARVEST not in parsed:
        # Older workbooks used the duration column for both numbers and
        # printed periods. Only a valid period becomes a reference window.
        try:
            windows = parse_timing_window_cell(KIND_HARVEST, legacy_harvest)
            if windows:
                parsed[KIND_HARVEST] = windows
        except TimingWindowParseError:
            pass
    merge_timing_window_kinds(crop_data, existing_crop, parsed)
    return issues


def merge_timing_window_kinds(
    crop_data: dict, existing_crop: Crop | None, parsed: dict[str, list[TimingWindow]],
) -> None:
    """Replace the windows of each parsed kind in the row's (or else the crop's) windows."""
    if not parsed:
        return
    if 'timing_windows' in crop_data:
        base = [TimingWindow.from_dict(window) for window in crop_data['timing_windows'] or []]
    else:
        base = _own_windows(existing_crop)
    kept = [window for window in base if window.kind not in parsed]
    added = [window for windows in parsed.values() for window in windows]
    crop_data['timing_windows'] = [window.as_dict() for window in sort_windows(kept + added)]


def timing_window_diff(existing_crop: Crop, import_data: dict) -> list[dict]:
    """One diff entry per window kind the row changes, under that kind's column name."""
    if 'timing_windows' not in import_data:
        return []
    current = [window.as_dict() for window in _own_windows(existing_crop)]
    new = list(import_data['timing_windows'] or [])
    diff = []
    for column, kind in TIMING_WINDOW_COLUMNS.items():
        current_kind = [window for window in current if window['kind'] == kind]
        new_kind = [window for window in new if window['kind'] == kind]
        if current_kind != new_kind:
            diff.append({'field': column, 'current': current_kind, 'new': new_kind})
    return diff

# Read-only and auto-generated fields are excluded: a diff is only useful for
# values the import could actually change.
_COMPARABLE_FIELDS = [
    'name', 'variety', 'seed_type', 'notes', 'seed_supplier', 'botanical_name',
    'crop_family', 'nutrient_demand', 'cultivation_type', 'cultivation_types', 'tags',
    'growth_duration_days', 'growth_duration_pre_cultivation_days',
    'growth_duration_direct_sowing_days', 'harvest_duration_days', 'propagation_duration_days',
    'annual_harvest_window', 'first_harvest_delay_years',
    'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
    'germination_temperature_min_c', 'germination_days_min', 'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types', 'germination_pretreatment', 'specific_properties',
    'pests_diseases', 'plant_health', 'light_requirement', 'water_requirement',
    'life_cycle', 'planning_type', 'standing_time_years', 'winter_hardiness',
    'harvest_method', 'expected_yield',
    'default_harvest_unit', 'average_harvest_piece_weight_g', 'average_harvest_bunch_weight_g',
    'distance_within_row_cm', 'row_spacing_cm', 'sowing_depth_cm', 'sowing_depth_max_cm',
    'seed_rate_value', 'seed_rate_unit', 'sowing_calculation_safety_percent',
    'seed_rate_direct_value', 'seed_rate_direct_unit', 'sowing_calculation_safety_percent_direct',
    'seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit',
    'sowing_calculation_safety_percent_pre_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement', 'seeding_requirement_type', 'display_color',
]


def _is_importable_row(crop_data: Any) -> bool:
    return isinstance(crop_data, dict) and bool(crop_data.get('name'))


def _normalize_crop_family(crop_data: dict) -> None:
    """Map a family name or synonym in the sheet ("Kreuzblütler") to its botanical name.

    A value that names no listed family is left as it is, so the serializer
    reports it as an unknown plant family instead of the import dropping it.
    """
    raw_family = crop_data.get('crop_family')
    if isinstance(raw_family, str) and raw_family.strip():
        crop_data['crop_family'] = coerce_plant_family_key(raw_family) or raw_family


def resolve_import_crop_species(crop_data: dict, *, project_id: int | None = None) -> None:
    """Link a new row to the species its name names, as the crop form does.

    A sheet has no species column, so without this an imported Sorte had no
    species, hence no general Kultur to inherit from, and lost every value it
    inherits (nutrient demand, family, cultivation type, ...). A name of a
    retired species joins the project's crop group on it, or otherwise
    resolves to its successor (#2762, see ``find_species_by_common_name``).
    """
    if crop_data.get('crop_species'):
        return
    species = find_species_by_common_name(crop_data.get('name'), project_id=project_id)
    if species is not None:
        crop_data['crop_species'] = species.pk


def species_successor_hint(
    crop_data: dict, *, project_id: int, language: str,
) -> dict[str, Any] | None:
    """The successor a new row's name resolves to instead of a retired species (#2762).

    A non-blocking preview hint: the row is still imported, on the species
    the merge or swap went to, and the grower sees which one.
    """
    if crop_data.get('crop_species'):
        return None
    match = match_species_by_common_name(crop_data.get('name'), project_id=project_id)
    if match.replaces is None or match.species is None:
        return None
    return {
        'retired_species_id': match.replaces.pk,
        'crop_species_id': match.species.pk,
        'display_name': match.species.localized_name(language)[0],
    }


def _create_result(
    index: int, crop_data: dict, *, project_id: int, language: str,
) -> dict[str, Any]:
    """Preview outcome of a row that creates a crop, with its successor hint if any."""
    result: dict[str, Any] = {'index': index, 'status': 'create', 'import_data': crop_data}
    successor = species_successor_hint(crop_data, project_id=project_id, language=language)
    if successor is not None:
        result['species_successor'] = successor
    return result


def resolve_supplier(project: Project, crop_data: dict) -> Supplier | None:
    """Resolve an existing supplier for matching without changing the project."""
    supplier_id = crop_data.get('supplier_id')
    supplier_name = crop_data.get('supplier_name')

    if supplier_id:
        # Project-scoped so a supplied id cannot pull in a supplier from
        # another project and attach it to this project's crop.
        try:
            return Supplier.objects.get(id=supplier_id, project=project)
        except Supplier.DoesNotExist:
            return None
    elif supplier_name:
        normalized = normalize_supplier_name(supplier_name)
        if normalized:
            return Supplier.objects.filter(name_normalized=normalized, project=project).first()

    return None


def find_matching_crop(
    project: Project,
    name: str,
    variety: str | None,
    supplier: Supplier | None,
    supplier_name: str | None = None,
) -> Crop | None:
    """Find the crop an import row would update, by normalized name/variety."""
    name_norm = normalize_text(name) or ''
    variety_norm = normalize_text(variety)

    # Scoped to the active project: without this filter an import row could
    # match — and then overwrite — a crop belonging to a different
    # project that happens to share a name/variety pair.
    base_queryset = Crop.objects.filter(
        project=project,
        name_normalized=name_norm,
        variety_normalized=variety_norm,
    )

    # Prefer exact FK match when supplier could be resolved.
    if supplier:
        direct_match = base_queryset.filter(supplier=supplier).first()
        if direct_match:
            return direct_match

    # Fallback for legacy/partial imports: match supplier names case-insensitively,
    # whether supplier is stored as FK supplier or legacy seed_supplier text.
    supplier_name_normalized = normalize_supplier_name(supplier_name)
    if not supplier_name_normalized and supplier:
        supplier_name_normalized = supplier.name_normalized

    if supplier_name_normalized:
        for candidate in base_queryset.select_related('supplier'):
            candidate_supplier_normalized = normalize_supplier_name(
                candidate.supplier.name if candidate.supplier else candidate.seed_supplier
            )
            if candidate_supplier_normalized == supplier_name_normalized:
                return candidate

    # A project holds one crop per name and variety (the serializer rejects a
    # second one whatever its supplier; suppliers hang off it as
    # CropSupplierData). So a row naming another supplier still updates that
    # crop, its preferred supplier included, instead of failing as a "new" one.
    return (
        base_queryset.filter(supplier__isnull=True).first()
        or base_queryset.order_by('id').first()
    )


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float | Decimal) and not isinstance(value, bool)


def _values_equal(import_value: Any, existing_value: Any) -> bool:
    """Equal, treating a number and its decimal string as one value ("5.60" == 5.6)."""
    if import_value == existing_value:
        return True
    if not (_is_number(import_value) or _is_number(existing_value)):
        return False
    try:
        return Decimal(str(import_value)) == Decimal(str(existing_value))
    except (InvalidOperation, ValueError):
        return False


def compute_crop_diff(
    existing_crop: Crop, import_data: dict, supplier_names: dict[str, str],
    offer_import: OfferImport | None = None, *, language: str = 'de',
) -> list[dict]:
    """Field-by-field differences the import row would apply to the crop."""
    diff = []
    serializer = CropSerializer(existing_crop, context={SKIP_SPECIES_REVIEW_CONTEXT: True})
    existing_data = serializer.data
    effective_values = existing_data.get('effective_values') or {}

    for field in _COMPARABLE_FIELDS:
        if field in import_data:
            import_value = import_data[field]
            existing_value = existing_data.get(field)
            if field == 'display_color' and existing_crop.variety_normalized:
                existing_value = existing_crop.display_color or INHERIT_DISPLAY_COLOR
            # A linked Sorte keeps family and nutrient demand on its Kultur and
            # the import routes them there, so its own column is not the value.
            if field in CROP_SPECIES_INVARIANT_FIELDS and field in effective_values:
                # An empty value cannot clear it either (a JSON export writes
                # "" for every field the Sorte does not set itself).
                if import_value in (None, ''):
                    continue
                existing_value = effective_values[field]

            if not _values_equal(import_value, existing_value):
                # An empty string and a missing value mean the same thing here.
                if (import_value == '' and existing_value is None) or \
                   (import_value is None and existing_value == ''):
                    continue

                diff.append({
                    'field': field,
                    'current': existing_value,
                    'new': import_value,
                })

    diff.extend(_reference_diffs(existing_crop, import_data, serializer, language=language))
    diff.extend(timing_window_diff(existing_crop, import_data))
    diff.extend(growing_method_diff(existing_crop, import_data))
    diff.extend(_supplier_diffs(existing_crop, import_data, supplier_names, offer_import))
    return diff


def _reference_diffs(
    crop: Crop, import_data: dict, serializer: CropSerializer, *, language: str,
) -> list[dict]:
    """Compare explicit references by ID, exposing only display values from the project."""
    changes = []
    for name in _REFERENCE_FIELDS:
        if name not in import_data:
            continue
        field = serializer.fields[name]
        incoming = field.run_validation(import_data[name])
        scope_error = _PROJECT_REFERENCE_ERRORS.get(name)
        if scope_error and incoming is not None and incoming.project_id != crop.project_id:
            raise ValidationError({name: scope_error})
        current_id = getattr(crop, f'{field.source}_id')
        if current_id == (incoming.pk if incoming is not None else None):
            continue
        if name == 'image_file_id':
            current_value, incoming_value = current_id is not None, incoming is not None
        else:
            current = getattr(crop, field.source)
            if name == 'supplier_id':
                current_value = (
                    current.name if current and current.project_id == crop.project_id else None
                )
                incoming_value = incoming.name if incoming else None
            else:
                region = crop.project.region
                current_value = current.localized_name(language, region)[0] if current else None
                incoming_value = incoming.localized_name(language, region)[0] if incoming else None
                if current is not None and incoming is not None and current_value == incoming_value:
                    current_value, incoming_value = current.name, incoming.name
        changes.append({'field': name, 'current': current_value, 'new': incoming_value})
    return changes


def _supplier_diffs(
    existing_crop: Crop, import_data: dict, supplier_names: dict[str, str],
    offer_import: OfferImport | None,
) -> list[dict]:
    """Legacy supplier, name-only associations, complete offers and the selection."""
    diff = [
        entry for entry in (
            _supplier_diff(existing_crop, import_data),
            supplier_association_diff(existing_crop, supplier_names),
        ) if entry is not None
    ]
    if offer_import is not None:
        diff.extend(offer_import_diff(existing_crop, offer_import))
    return diff


_LEGACY_SUPPLIER_INPUTS = ('supplier_name', 'supplier_id')
# The selection's database id never comes from a file: a portable file names
# the supplier in `selected_supplier_name` (#2000), older files leave the
# selection alone. See docs/crop-spreadsheet-import.md.
_SELECTION_INPUTS = (
    'selected_seed_demand_supplier',
    'selected_seed_demand_supplier_id',
    'eppo_code',
)


def _strip_selection_inputs(crop_data: dict) -> None:
    for key in _SELECTION_INPUTS:
        crop_data.pop(key, None)


def _names_current_selection(existing_crop: Crop, import_supplier: object) -> bool:
    selected = existing_crop.selected_seed_demand_supplier
    name = import_supplier if isinstance(import_supplier, str) else None
    normalized = normalize_supplier_name(name)
    return bool(selected and normalized and normalized == selected.name_normalized)


def _drop_supplier_input_naming_selection(crop_data: dict, matching_crop: Crop | None) -> None:
    """A file naming the crop's selected supplier (as exports do) changes nothing."""
    import_supplier = crop_data.get('supplier_name') or crop_data.get('seed_supplier')
    if matching_crop is not None and _names_current_selection(matching_crop, import_supplier):
        for key in _LEGACY_SUPPLIER_INPUTS:
            crop_data.pop(key, None)


def _supplier_diff(existing_crop: Crop, import_data: dict) -> dict | None:
    """The legacy supplier change a row would make, if it names another one."""
    if 'supplier_id' in import_data:
        return None  # The explicit reference takes precedence over the supplier name.
    import_supplier = import_data.get('supplier_name') or import_data.get('seed_supplier')
    if not normalize_supplier_name(import_supplier):
        return None
    if _names_current_selection(existing_crop, import_supplier):
        return None
    current = existing_crop.supplier.name if existing_crop.supplier else existing_crop.seed_supplier
    if normalize_supplier_name(import_supplier) == normalize_supplier_name(current):
        return None
    return {'field': 'supplier_name', 'current': current or None, 'new': import_supplier}


def _match_import_row(project: Project, crop_data: dict) -> Crop | None:
    return find_matching_crop(
        project,
        crop_data['name'],
        crop_data.get('variety', ''),
        resolve_supplier(project, crop_data),
        crop_data.get('supplier_name') or crop_data.get('seed_supplier'),
    )


def _duplicate_row_indices(rows: list) -> dict[int, int]:
    """Map later occurrences to the first row, using the project's crop identity.

    Suppliers do not distinguish crops. Keep the first occurrence even when
    later rows have different data or the first row fails validation.
    """
    first_indices: dict[tuple[str, str | None], int] = {}
    duplicates: dict[int, int] = {}
    for index, row in enumerate(rows):
        if not _is_importable_row(row):
            continue
        try:
            key = (normalize_text(row['name']) or '', normalize_text(row.get('variety', '')))
        except (AttributeError, TypeError):
            continue  # Malformed identity values are handled by the row's normal error path.
        if key in first_indices:
            duplicates[index] = first_indices[key]
        else:
            first_indices[key] = index
    return duplicates


def _row_identity(row: Any) -> dict[str, str | None] | None:
    if not _is_importable_row(row):
        return None
    try:
        return {
            'name': normalize_text(row['name']) or '',
            'variety': normalize_text(row.get('variety', '')),
        }
    except (AttributeError, TypeError):
        return None


def _import_error_details(error: Exception) -> dict[str, Any]:
    details: dict[str, Any] = {'error': str(error)}
    if isinstance(error, SpecificPropertyImportError):
        details['error_code'] = 'specific_properties_invalid'
    code_reader = getattr(error, 'get_codes', None)
    if callable(code_reader):
        codes = str(code_reader())
        for code in (
            'companion_notes_invalid', LEGACY_COMPANION_LIMIT_CODE, 'invalid_color',
            'color_inherit_requires_variety', INVALID_SUPPLIER_NAMES,
            INVALID_SUPPLIER_OFFERS, SUPPLIER_OFFER_CURRENCY_CONFLICT,
            SELECTED_SUPPLIER_WITHOUT_OFFER, 'growing_method_name_duplicate',
        ):
            if code in codes:
                details['error_code'] = code
                break
    return details


def _validate_perennial_harvest_cells(data: dict[str, Any], serializer: CropSerializer) -> None:
    for field in ('annual_harvest_window', 'first_harvest_delay_years'):
        if field not in data:
            continue
        try:
            data[field] = serializer.fields[field].run_validation(data[field])
        except ValidationError as error:
            raise ValidationError({field: error.detail}) from error


def _validate_display_color_cell(data: dict[str, Any], serializer: CropSerializer) -> None:
    if 'display_color' not in data:
        return
    color = data['display_color']
    if color is None or (isinstance(color, str) and not color.strip()):
        del data['display_color']
    elif isinstance(color, str) and color.strip().casefold() == INHERIT_DISPLAY_COLOR:
        if not normalize_text(data.get('variety')):
            raise ValidationError(
                'Only a variety can inherit a display colour.',
                code='color_inherit_requires_variety',
            )
        data['display_color'] = INHERIT_DISPLAY_COLOR
    else:
        try:
            data['display_color'] = serializer.validate_display_color(
                serializer.fields['display_color'].run_validation(color),
            )
        except ValidationError as error:
            raise ValidationError(
                {'display_color': str(error.detail)}, code='invalid_color',
            ) from error


def preview_crop_import(
    project: Project, rows: list, *, known_names: Iterable[str] = (),
    companion_note_language: str = 'de',
    companion_plan: MutableMapping[str, tuple[str, dict[str, str]]] | None = None,
) -> list[dict]:
    """One outcome per row — `create`, `update_candidate`, `duplicate`, or an error.

    A row naming neighbours also reports which of them would stay free text
    (`companions`); names of rows in the same file count as known. The diff
    of an existing crop includes the neighbours the import would add or
    re-note. Writable fields outside the diff are reported separately.
    """
    results: list[dict] = []
    duplicates = _duplicate_row_indices(rows)
    field_validator = CropSerializer()
    resolver = CompanionNameResolver(
        project.id,
        extra_names=[
            *known_names,
            *(row['name'] for row in rows
              if _is_importable_row(row) and isinstance(row.get('name'), str)),
        ],
    )
    companion_index = ImportCompanionIndex(project.id)
    if companion_plan is None:
        companion_plan = companion_index.planned_pairs

    for idx, crop_data in enumerate(rows):
        if idx in duplicates:
            results.append({
                'index': idx,
                'status': 'duplicate',
                'duplicate_of_index': duplicates[idx],
                'import_data': crop_data,
            })
            continue
        if not _is_importable_row(crop_data):
            results.append({
                'index': idx,
                'error': _ROW_SHAPE_ERROR,
                'import_data': crop_data,
            })
            continue

        try:
            offer_import = read_offer_import(crop_data)
            drop_superseded_supplier_inputs(crop_data, offer_import)
            supplier_names = names_without_offers(
                parse_supplier_associations(crop_data.get('supplier_names')), offer_import,
            )
            _validate_perennial_harvest_cells(crop_data, field_validator)
            _validate_display_color_cell(crop_data, field_validator)
            germination_issues = apply_germination_cells(crop_data)
            _normalize_crop_family(crop_data)
            _strip_selection_inputs(crop_data)
            matching_crop = _match_import_row(project, crop_data)
            _drop_supplier_input_naming_selection(crop_data, matching_crop)
            apply_plant_health_cell(crop_data, project.pk, matching_crop)
            apply_specific_property_cells(crop_data, matching_crop, project_id=project.pk)
            timing_window_issues = [
                *germination_issues, *apply_timing_window_cells(crop_data, matching_crop),
                *apply_growing_method_cells(crop_data, matching_crop),
            ]
            check_offer_import(matching_crop, offer_import)

            diff = (
                compute_crop_diff(
                    matching_crop, crop_data, supplier_names, offer_import,
                    language=companion_note_language,
                )
                if matching_crop else []
            )
            changes_species = any(entry['field'] == 'crop_species' for entry in diff)
            companions, companion_changes = preview_import_companions(
                resolver, crop_data, None if changes_species else matching_crop,
                index=companion_index, language=companion_note_language,
                planned_pairs=companion_plan,
            )
            if matching_crop:
                result = {
                    'index': idx,
                    'status': 'update_candidate',
                    'matched_crop_id': matching_crop.id,
                    'diff': [*diff, *companion_changes],
                    'has_uncompared_fields': (
                        _has_uncompared_fields(crop_data)
                        or (changes_species and companions is not None)
                    ),
                    'import_data': crop_data,
                }
            else:
                result = _create_result(
                    idx, crop_data, project_id=project.pk, language=companion_note_language,
                )
            if companions is not None:
                result['companions'] = companions
            if timing_window_issues:
                result['timing_window_issues'] = timing_window_issues
            results.append(result)
        except Exception as error:
            results.append({
                'index': idx,
                **_import_error_details(error),
                'import_data': crop_data,
            })

    for row, result in zip(rows, results, strict=True):
        result['normalized_identity'] = _row_identity(row)
    return results


def names_without_offers(
    supplier_names: dict[str, str], offer_import: OfferImport | None,
) -> dict[str, str]:
    covered = offered_supplier_names(offer_import)
    return {key: name for key, name in supplier_names.items() if key not in covered}


def check_offer_import(crop: Crop | None, offer_import: OfferImport | None) -> None:
    """Raise the row's offer conflicts (currency, selection) before anything is written."""
    if offer_import is None:
        return
    plan_offer_changes(crop, offer_import.offers or ())
    check_selection(crop, offer_import)


def add_supplier_rows(
    crop: Crop, supplier_names: dict[str, str], offer_import: OfferImport | None,
) -> None:
    if offer_import is not None:
        apply_offer_import(crop, offer_import)
    if supplier_names:
        add_supplier_associations(crop, supplier_names)


@cache
def _undiffed_crop_fields() -> frozenset[str]:
    """Writable crop fields :func:`compute_crop_diff` does not compare.

    A row setting one of them is written, as its change cannot be ruled out.
    """
    writable = {name for name, field in CropSerializer().fields.items() if not field.read_only}
    compared = {
        *_COMPARABLE_FIELDS, *_REFERENCE_FIELDS, 'supplier_name', 'timing_windows',
        GROWING_METHODS_KEY,
    }
    return frozenset(writable - compared)


def _has_uncompared_fields(crop_data: dict) -> bool:
    return not crop_data.keys().isdisjoint(_undiffed_crop_fields())


class _UnchangedRowCheck:
    """Whether a matched row changes nothing, decided at apply time with the preview's diff (#2109).

    The browser sends unchanged rows too, so a crop edited since the preview
    still gets the file's values. Neighbours are compared with a resolver and
    index of their own, keeping the apply resolver's legacy budget for the
    rows it validates.
    """

    def __init__(
        self, project: Project, names: list[str], *, language: str, replace_notes: bool,
        planned_pairs: dict | None,
    ) -> None:
        self._resolver = CompanionNameResolver(project.id, extra_names=names)
        self._index = ImportCompanionIndex(project.id)
        self._language = language
        self._replace_notes = replace_notes
        self._planned_pairs = (
            planned_pairs if planned_pairs is not None else self._index.planned_pairs
        )

    def check(
        self, crop: Crop | None, crop_data: dict, supplier_names: dict[str, str],
        offer_import: OfferImport | None, companions: dict[str, Any],
    ) -> tuple[bool, dict]:
        """Check for a no-op and stage pair changes until this row succeeds."""
        if crop is None:
            return False, {}
        try:
            fields_unchanged = not _has_uncompared_fields(crop_data) and not compute_crop_diff(
                crop, crop_data, supplier_names, offer_import,
            )
        except ValidationError:
            return False, {}  # The save reports the invalid reference as validation errors.
        if not companions:
            return fields_unchanged, {}
        # A relink can change which general crops own the pair. Replacing notes
        # can clear notes that the additive preview keeps.
        changes_species = 'crop_species' in crop_data and not _values_equal(
            crop_data['crop_species'], crop.crop_species_id,
        )
        if self._replace_notes or changes_species:
            return False, {}
        staged = {}
        pair_plan = ChainMap(staged, self._planned_pairs)
        try:
            preview, changes = preview_import_companions(
                self._resolver, companions, crop, index=self._index, language=self._language,
                planned_pairs=pair_plan,
            )
        except ValidationError:
            return False, {}  # The companion step reports the invalid cell.
        # Core writes run general crops first, while companion operations
        # follow the file. A conflicting variety may win in that later phase.
        planned_conflict = bool(
            crop.variety_normalized and preview and preview.get('planned_conflicts')
        )
        return fields_unchanged and not changes and not planned_conflict, staged

    def record(self, staged: dict) -> None:
        self._planned_pairs.update(staged)


def _write_import_row(
    project: Project, crop_data: dict, matching_crop: Crop | None, supplier_names: dict[str, str],
    offer_import: OfferImport | None, *, unchanged: bool,
) -> tuple[str, Crop | None, dict]:
    """The row's status, crop and validation errors; a match that changes nothing is not written."""
    if matching_crop is not None and unchanged:
        return 'skipped', matching_crop, {}
    saved, errors = _save_import_row(
        project, crop_data, matching_crop, supplier_names, offer_import,
    )
    return 'updated' if matching_crop else 'created', saved, errors


@transaction.atomic
def _save_import_row(
    project: Project, crop_data: dict, matching_crop: Crop | None, supplier_names: dict[str, str],
    offer_import: OfferImport | None = None,
) -> tuple[Crop | None, dict]:
    if supplier_names or offer_import is not None:
        lock_crop_project(project.pk)
        if matching_crop is not None:
            matching_crop = Crop.objects.get(project=project, pk=matching_crop.pk)
            # A row specifying only the existing identity and supplier data
            # has no crop write to make, including no timestamp change.
            if all(field in {'name', 'variety'} and value == getattr(matching_crop, field)
                   for field, value in crop_data.items()):
                add_supplier_rows(matching_crop, supplier_names, offer_import)
                return matching_crop, {}
    if matching_crop is None:
        resolve_import_crop_species(crop_data, project_id=project.pk)
    if crop_data.get('display_color') == INHERIT_DISPLAY_COLOR:
        crop_data['display_color'] = ''
    # Resolve project-scoped references from trusted context; any project
    # supplied by the file is ignored by the read-only serializer field.
    serializer = CropSerializer(
        matching_crop, data=crop_data, partial=matching_crop is not None,
        context={'project': project, 'defer_companion_linking': True},
    )
    if not serializer.is_valid():
        return None, serializer.errors
    defaults = (
        {'project': project, 'creation_origin': Crop.CREATION_FILE_IMPORT}
        if matching_crop is None else {}
    )
    crop = serializer.save(**defaults)
    add_supplier_rows(crop, supplier_names, offer_import)
    return crop, {}


def _import_summary(
    results: list[dict[str, Any]], duplicate_count: int, errors: list[dict],
    timing_window_issues: list[dict[str, Any]],
) -> dict[str, Any]:
    summary: dict[str, Any] = {
        'created_count': sum(row['status'] == 'created' for row in results),
        'updated_count': sum(row['status'] == 'updated' for row in results),
        'skipped_count': sum(row['status'] in ('duplicate', 'skipped') for row in results),
        'duplicate_count': duplicate_count,
        'errors': errors,
        'results': sorted(results, key=lambda result: result['index']),
    }
    if timing_window_issues:
        summary['timing_window_issues'] = timing_window_issues
    return summary


def _refuse_batch_at_ceiling(error: Exception) -> None:
    """Refuse the whole batch instead of reporting the remaining rows as errors."""
    if isinstance(error, DataCeilingReached):
        raise error


def apply_crop_import(
    project: Project, rows: list, *, confirm_updates: bool,
    companion_note_language: str = 'de', replace_companion_notes: bool = False,
    defer_companions: bool = False,
    planned_companion_pairs: dict | None = None,
) -> dict[str, Any]:
    """Create the rows that are new and, when confirmed, update the ones that match.

    A confirmed match whose diff is empty, the preview's "unchanged", is
    skipped without a write. Neighbours named by the imported rows are added
    afterwards, so a neighbour created by a later row of the same file is found.
    """
    row_names = [
        row['name'] for row in rows
        if _is_importable_row(row) and isinstance(row.get('name'), str)
    ]
    companion_resolver = CompanionNameResolver(project.id, extra_names=row_names)
    unchanged = _UnchangedRowCheck(
        project, row_names,
        language=companion_note_language, replace_notes=replace_companion_notes,
        planned_pairs=planned_companion_pairs,
    )
    duplicates = _duplicate_row_indices(rows)
    errors: list[dict] = []
    timing_window_issues: list[dict[str, Any]] = []
    companion_rows: list[tuple[Crop, dict[str, Any]]] = []
    results: list[dict[str, Any]] = [
        {'index': index, 'status': 'duplicate', 'duplicate_of_index': first}
        for index, first in duplicates.items()
    ]

    unique_rows = ((idx, row) for idx, row in enumerate(rows) if idx not in duplicates)
    # Explicit general rows take precedence over implicit parents, regardless
    # of the order the workbook lists its varieties.
    ordered_rows = sorted(
        unique_rows,
        key=lambda pair: isinstance(pair[1], dict)
        and bool(str(pair[1].get('variety') or '').strip()),
    )
    field_validator = CropSerializer()
    for idx, crop_data in ordered_rows:
        if not _is_importable_row(crop_data):
            errors.append({'index': idx, 'error': _ROW_SHAPE_ERROR})
            results.append({'index': idx, 'status': 'error'})
            continue

        try:
            offer_import = pop_offer_import(crop_data)
            drop_superseded_supplier_inputs(crop_data, offer_import)
            supplier_names = names_without_offers(
                parse_supplier_associations(crop_data.pop('supplier_names', None)), offer_import,
            )
            _validate_display_color_cell(crop_data, field_validator)
            companions = _pop_companions(crop_data)
            preview_row_companions(companion_resolver, {} if defer_companions else companions)
            germination_issues = apply_germination_cells(crop_data)
            _normalize_crop_family(crop_data)
            _strip_selection_inputs(crop_data)
            matching_crop = _match_import_row(project, crop_data)
            _drop_supplier_input_naming_selection(crop_data, matching_crop)
            apply_plant_health_cell(crop_data, project.pk, matching_crop)
            apply_specific_property_cells(crop_data, matching_crop, project_id=project.pk)
            if matching_crop and not confirm_updates:
                results.append({'index': idx, 'status': 'skipped', 'crop_id': matching_crop.pk})
                continue
            row_timing_issues = [
                *apply_timing_window_cells(crop_data, matching_crop),
                *apply_growing_method_cells(crop_data, matching_crop),
            ]
            timing_window_issues.extend(
                {'index': idx, **issue} for issue in [*germination_issues, *row_timing_issues]
            )
            check_offer_import(matching_crop, offer_import)
            previous_species = matching_crop.crop_species_id if matching_crop else None
            no_changes, staged = unchanged.check(
                matching_crop, crop_data, supplier_names, offer_import, companions,
            )
            result_status, saved, validation_errors = _write_import_row(
                project, crop_data, matching_crop, supplier_names, offer_import,
                unchanged=no_changes,
            )
            if saved is None:
                errors.append({'index': idx, 'error': validation_errors})
                results.append({'index': idx, 'status': 'error'})
                continue
            if result_status != 'skipped':
                unchanged.record(staged)
            species_changed = (
                matching_crop is not None and saved.crop_species_id != previous_species
            )
            results.append({
                'index': idx, 'status': result_status, 'crop_id': saved.pk,
                **({'species_changed': True} if species_changed else {}),
            })
            # Unphased clients still need the companion result for skipped rows.
            if companions:
                companion_rows.append((saved, companions))
        except Exception as error:
            _refuse_batch_at_ceiling(error)
            errors.append({
                'index': idx, **_import_error_details(error),
            })
            results.append({'index': idx, 'status': 'error'})

    summary = _import_summary(results, len(duplicates), errors, timing_window_issues)
    if companion_rows and not defer_companions:
        summary['companions'] = apply_import_companions(project.id, companion_rows, language=companion_note_language, replace_notes=replace_companion_notes).as_dict()
    # Once for the whole file: neighbours entered as free text before these
    # crops existed now link to them.
    if not defer_companions:
        link_free_text_companions(project.id)
    return summary


def apply_crop_import_companions(
    project: Project,
    rows: list,
    *,
    language: str,
    replace_notes: bool,
) -> dict[str, Any]:
    """Continue a batched import using acknowledged crop IDs, without crop updates."""
    ids = [row.get('crop_id') for row in rows if isinstance(row, dict)]
    ids = [value for value in ids if type(value) is int and value > 0]
    crops = {
        crop.pk: crop for crop in Crop.objects.filter(project=project, pk__in=ids)
    }
    resolver = CompanionNameResolver(project.pk)
    errors: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    valid_rows: list[tuple[Crop, dict[str, Any]]] = []
    for index, row in enumerate(rows):
        crop_id = row.get('crop_id') if isinstance(row, dict) else None
        crop = crops.get(crop_id) if type(crop_id) is int else None
        if crop is None:
            errors.append({
                'index': index,
                'error': 'Crop not found in the active project.',
                'error_code': 'invalid_crop_import_reference',
            })
            results.append({'index': index, 'status': 'error'})
            continue
        companions = {key: row[key] for key in _COMPANION_FIELDS if key in row}
        try:
            preview_row_companions(resolver, companions)
        except Exception as error:
            errors.append({'index': index, **_import_error_details(error)})
            results.append({'index': index, 'status': 'error'})
            continue
        valid_rows.append((crop, companions))
        results.append({'index': index, 'status': 'companions_applied', 'crop_id': crop.pk})
    report = apply_import_companions(
        project.pk, valid_rows, language=language, replace_notes=replace_notes,
    )
    return {
        'created_count': 0, 'updated_count': 0, 'skipped_count': 0, 'duplicate_count': 0,
        'errors': errors, 'results': results, 'companions': report.as_dict(),
    }
