"""Effective crop values for Sorten that inherit from their general Kultur.

Every variety (Sorte) in a project belongs to a general Kultur stored directly
on ``Crop.general_crop`` (a ``Crop`` row with an empty ``variety`` in the same
project). A Sorte only stores the values it actually overrides; every field it
leaves unset falls back to its general Kultur's value, with or without a
``crop_species``. This module owns that fallback so the API, the planning
calculations and the crop-library UI all resolve it the same way.

``crop_family``, ``nutrient_demand`` and ``rotation_break_years`` stay editable
on a variety without a ``crop_species`` (its own value wins); with a
``crop_species`` they belong to the general Kultur.
"""

from __future__ import annotations

import copy
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import datetime
from decimal import Decimal
from typing import Any

from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Q, QuerySet
from django.utils import timezone
from rest_framework.exceptions import APIException

from farm.germination import REQUIREMENT_LEGACY_VALUES, project_legacy_requirements
from farm.growth_durations import (
    GROWTH_DURATION_ALIAS,
    GROWTH_DURATION_FIELDS,
    growth_duration_type,
    needed_growth_duration_type,
    other_growth_duration_type,
)
from farm.models import Crop, EntityRevision, PlantingPlan, Project
from farm.models.crops import (
    HARVEST_TIMING_FIELDS,
    compute_plants_per_m2,
    crop_field_attname,
    crop_model_kwargs,
    get_crop_field_value,
    missing_harvest_timing_q,
    set_crop_field_value,
)
from farm.services.timing_windows import (
    KIND_HARVEST,
    TIMING_WINDOW_ENVIRONMENTS,
    TIMING_WINDOW_KINDS,
    TimingWindow,
    TimingWindowIndex,
    sort_windows,
    windows_by_group,
)

# Crop fields a Sorte inherits from its general Kultur. Kept in sync with the
# frontend's `VARIETY_INHERITABLE_FIELDS` (frontend/src/crops/varietyValueSource.ts),
# which prefills a new Sorte from the same set, with one deliberate difference:
#
# - The legacy `seed_rate_value`/`seed_rate_unit` pair and the derived
#   `seed_rate_by_cultivation` map are left out: the latter is validated as a
#   subset of the row's own `cultivation_types`, so inheriting it independently
#   could produce a combination the model itself rejects.
#
# Names are model field names; distances are the SI (meter) fields. Values are
# read and written through get_crop_field_value()/set_crop_field_value(), so
# ``crop_family`` resolves to its botanical-name key, never to a PlantFamily row.
#
# Timing windows are inherited too, but are rows, not a scalar field, so they
# live outside this tuple: see INHERITABLE_TIMING_WINDOW_KINDS and
# resolve_effective_timing_windows() below (frontend:
# `VARIETY_INHERITABLE_TIMING_WINDOW_KINDS` in varietyValueSource.ts).
CROP_INHERITABLE_FIELDS: tuple[str, ...] = (
    'botanical_name',
    'crop_family',
    'nutrient_demand',
    'rotation_break_years',
    'cultivation_type',
    'cultivation_types',
    *GROWTH_DURATION_FIELDS.values(),
    # The alias of the default type's duration, for the library and old API clients.
    GROWTH_DURATION_ALIAS,
    'harvest_duration_days',
    'annual_harvest_window',
    'first_harvest_delay_years',
    'propagation_duration_days',
    'germination_temperature_optimal_min_c',
    'germination_temperature_optimal_max_c',
    'germination_temperature_min_c',
    'germination_days_min',
    'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types',
    'germination_pretreatment',
    'pests_diseases',
    'plant_health',
    'light_requirement',
    'water_requirement',
    'life_cycle',
    'planning_type',
    'standing_time_years',
    'winter_hardiness',
    'harvest_method',
    'expected_yield',
    'default_harvest_unit',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth_m',
    'sowing_depth_max_m',
    'sowing_calculation_safety_percent',
    'sowing_calculation_safety_percent_direct',
    'sowing_calculation_safety_percent_pre_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement',
    'seeding_requirement_type',
    'seed_rate_direct_value',
    'seed_rate_direct_unit',
    'seed_rate_pre_cultivation_value',
    'seed_rate_pre_cultivation_unit',
    'tags',
)

# Without the alias, where naming a value twice would be wrong.
CROP_STORED_INHERITABLE_FIELDS: tuple[str, ...] = tuple(
    field for field in CROP_INHERITABLE_FIELDS if field != GROWTH_DURATION_ALIAS
)

CROP_SPECIES_INVARIANT_FIELDS: tuple[str, ...] = (
    'crop_family',
    'nutrient_demand',
    'rotation_break_years',
)

# The stored "no value" for each field in CROP_SPECIES_INVARIANT_FIELDS.
# ``nutrient_demand`` is a non-nullable ``CharField``, so its empty state is the
# blank string; the ``crop_family`` reference is ``NULL``.
SPECIES_INVARIANT_UNSET_VALUES: dict[str, Any] = {
    'crop_family': None,
    'nutrient_demand': '',
    'rotation_break_years': None,
}

CROP_OPTIONAL_GENERAL_COPY_FIELDS: tuple[str, ...] = (
    *HARVEST_TIMING_FIELDS,
    'annual_harvest_window',
    'first_harvest_delay_years',
    'propagation_duration_days',
    'germination_temperature_optimal_min_c',
    'germination_temperature_optimal_max_c',
    'germination_temperature_min_c',
    'germination_days_min',
    'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types',
    'germination_pretreatment',
    'pests_diseases',
    'plant_health',
    'light_requirement',
    'water_requirement',
    'life_cycle',
    'planning_type',
    'standing_time_years',
    'winter_hardiness',
    'harvest_method',
    'expected_yield',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth_m',
    'sowing_depth_max_m',
    'sowing_calculation_safety_percent',
    'sowing_calculation_safety_percent_direct',
    'sowing_calculation_safety_percent_pre_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement',
    'seeding_requirement_type',
    'seed_rate_direct_value',
    'seed_rate_direct_unit',
    'seed_rate_pre_cultivation_value',
    'seed_rate_pre_cultivation_unit',
)

# Legacy placeholder some seed-rate unit columns still carry; treated as unset.
_EMPTY_UNIT_PLACEHOLDER = '-'

_UNRESOLVED = object()

@dataclass(frozen=True)
class GeneralCropIndex:
    """All active general Kulturen of one project, loaded in a single query.

    ``by_id`` maps ``general.pk -> general`` for direct resolution through
    ``Crop.general_crop_id``. ``by_species`` maps ``crop_species_id -> general``
    (lowest primary key wins ties) for species checks and #3013 fallback.
    """

    by_id: dict[int, Crop] = dataclass_field(default_factory=dict)
    by_species: dict[int, Crop] = dataclass_field(default_factory=dict)

    def __bool__(self) -> bool:
        return bool(self.by_id or self.by_species)

    def __getitem__(self, species_id: int) -> Crop:
        return self.by_species[species_id]

    def get(self, species_id: int, default: Crop | None = None) -> Crop | None:
        return self.by_species.get(species_id, default)

    def shallow_copy(self) -> GeneralCropIndex:
        copied_by_id = {pk: copy.copy(crop) for pk, crop in self.by_id.items()}
        copied_by_species = {
            species_id: copied_by_id.get(crop.pk, copy.copy(crop))
            for species_id, crop in self.by_species.items()
        }
        return GeneralCropIndex(by_id=copied_by_id, by_species=copied_by_species)

    def update_crop(self, crop: Crop) -> None:
        self.by_id[crop.pk] = crop
        if crop.crop_species_id is not None:
            existing = self.by_species.get(crop.crop_species_id)
            if existing is None or existing.pk == crop.pk or crop.pk < existing.pk:
                self.by_species[crop.crop_species_id] = crop


GENERAL_CROP_ROW_Q = Q(variety_normalized__isnull=True) | Q(variety_normalized='')


def find_general_crop(
    project_id: int | None,
    crop_species_id: int | None,
    *,
    exclude_pk: int | None = None,
    for_update: bool = False,
) -> Crop | None:
    """The project's general Kultur for a crop species, looked up by ids.

    The instance-based :func:`get_general_crop` needs a saved Sorte; this one
    also answers for a Sorte that is still being validated and has no row yet.
    """
    if project_id is None or crop_species_id is None:
        return None
    queryset = Crop.objects.filter(
        GENERAL_CROP_ROW_Q,
        project_id=project_id,
        crop_species_id=crop_species_id,
    )
    if exclude_pk is not None:
        queryset = queryset.exclude(pk=exclude_pk)
    if for_update:
        queryset = queryset.select_for_update()
    return queryset.order_by('pk').first()


def find_general_crop_for_variety(
    project_id: int | None,
    *,
    crop_species_id: int | None = None,
    name_normalized: str = '',
    exclude_pk: int | None = None,
    for_update: bool = False,
) -> Crop | None:
    """Resolve the active general Kultur a variety belongs to, without creating one.

    Matches in priority order:
    1. Lowest-ID active general crop with the same ``crop_species_id`` (when set).
    2. The unique active general crop with the same ``name_normalized``, unless
       both the variety and that general crop carry different ``crop_species_id``s.
    """
    if project_id is None:
        return None
    if crop_species_id is not None:
        by_species = find_general_crop(
            project_id, crop_species_id, exclude_pk=exclude_pk, for_update=for_update,
        )
        if by_species is not None:
            return by_species
    if not name_normalized:
        return None
    queryset = Crop.objects.filter(
        GENERAL_CROP_ROW_Q,
        project_id=project_id,
        name_normalized=name_normalized,
    )
    if exclude_pk is not None:
        queryset = queryset.exclude(pk=exclude_pk)
    if for_update:
        queryset = queryset.select_for_update()
    by_name = queryset.order_by('pk').first()
    if by_name is None:
        return None
    if (
        crop_species_id is not None
        and by_name.crop_species_id is not None
        and by_name.crop_species_id != crop_species_id
    ):
        return None
    return by_name


class GeneralCropIdentityConflict(APIException):
    status_code = 409
    default_code = 'crop_name_conflict'
    default_detail = 'The general crop identity conflicts with another write in this project.'

    def __init__(self) -> None:
        super().__init__({
            'code': self.default_code,
            'detail': self.default_detail,
        })


class CropNameConflict(GeneralCropIdentityConflict):
    default_detail = 'A general crop with this name already exists in this project.'


class CropVarietyConflict(GeneralCropIdentityConflict):
    default_code = 'crop_variety_conflict'
    default_detail = 'A crop with this name and variety already exists.'


def raise_crop_identity_conflict(exc: IntegrityError) -> None:
    constraint = getattr(getattr(exc.__cause__, 'diag', None), 'constraint_name', None)
    message = str(exc)
    if (
        constraint == 'unique_crop_normalized'
        or 'constraint "unique_crop_normalized"' in message
        or message == (
            'UNIQUE constraint failed: farm_crop.name_normalized, '
            'farm_crop.variety_normalized, farm_crop.supplier_id'
        )
    ):
        raise CropVarietyConflict() from exc
    if (
        constraint == 'unique_general_crop_name_per_project'
        or 'constraint "unique_general_crop_name_per_project"' in message
        or message == 'UNIQUE constraint failed: farm_crop.project_id, farm_crop.name_normalized'
    ):
        raise CropNameConflict() from exc


@contextmanager
def crop_identity_write(project_id: int, *, nowait: bool = True) -> Iterator[None]:
    """Lock the project and translate only recognized identity races after rollback."""
    try:
        with transaction.atomic():
            if nowait:
                lock_crop_project(project_id)
            else:
                Project.objects.select_for_update().get(pk=project_id)
            yield
    except IntegrityError as exc:
        raise_crop_identity_conflict(exc)
        raise


def lock_crop_project(project_id: int) -> None:
    """Serialize identity writers; fail fast if a library lock is held elsewhere."""
    try:
        with transaction.atomic():
            Project.objects.select_for_update(nowait=True).get(pk=project_id)
    except OperationalError as exc:
        cause = exc.__cause__
        if getattr(cause, 'sqlstate', None) == '55P03' or getattr(cause, 'pgcode', None) == '55P03':
            raise GeneralCropIdentityConflict() from exc
        raise


def validate_general_crop_identity(
    crop: Crop, *, restored_from: datetime | None = None,
) -> None:
    """Check a prospective active general row while its project lock is held.

    ``restored_from`` is the archive time of a row an undo brings back. Undo may
    restore a legacy duplicate general crop of a species beside the general
    crops it was active with at that time (#3013); any other duplicate is
    rejected.
    """
    from farm.utils import normalize_text

    if crop.deleted_at is not None or normalize_text(crop.variety):
        return
    others = (
        Crop.objects.filter(project_id=crop.project_id)
        .filter(GENERAL_CROP_ROW_Q).exclude(pk=crop.pk)
    )
    name = normalize_text(crop.name) or ''
    identity = Q(name_normalized=name)
    if crop.crop_species_id:
        identity |= Q(crop_species_id=crop.crop_species_id)
    conflicts = list(others.filter(identity))
    if not conflicts:
        return
    if restored_from is None or crop.crop_species_id is None or any(
        row.name_normalized == name
        or not _was_active_general_at(row, crop.crop_species_id, restored_from)
        for row in conflicts
    ):
        raise GeneralCropIdentityConflict()


def _was_active_general_at(row: Crop, crop_species_id: int, moment: datetime) -> bool:
    """Whether ``row`` was an active general crop of the species at ``moment``.

    Reads the row's latest history revision before ``moment``. A row that has
    revisions, but none before ``moment``, counts as not active: history cleanup
    may have pruned the revision that would tell, so an undo then fails closed
    instead of creating a new duplicate. Retention keeps each row's latest
    revision before the cutoff, so an undo within the retention window always
    finds one. A row with no revision at all never had history (old writes
    without it) and therefore never changed: it counts from its creation time.
    """
    revisions = EntityRevision.objects.filter(
        project_id=row.project_id, entity_type='crop', object_id=row.pk,
    )
    revision = revisions.filter(created_at__lt=moment).order_by('-created_at', '-id').first()
    if revision is None:
        return row.created_at < moment and not revisions.exists()
    snapshot = revision.snapshot
    return (
        snapshot.get('deleted_at') is None
        and not snapshot.get('variety_normalized')
        and snapshot.get('crop_species_id') == crop_species_id
    )


def has_variety_identity_conflict(
    project_id: int, name: str, variety: str | None, *, exclude_pk: int | None = None,
) -> bool:
    """Suppliers do not distinguish identities within a project."""
    from farm.utils import normalize_text

    others = Crop.objects.filter(
        project_id=project_id, name_normalized=normalize_text(name),
        variety_normalized=normalize_text(variety),
    )
    if exclude_pk is not None:
        others = others.exclude(pk=exclude_pk)
    return others.exists()


def validate_crop_identity(crop: Crop, *, restored_from: datetime | None = None) -> None:
    """Validate a prospective row under the project lock, preserving legacy edits.

    Pass ``restored_from`` (the row's archive time) when an undo restores it.
    """
    from farm.utils import normalize_text

    if crop.deleted_at is not None:
        return
    name, variety = normalize_text(crop.name), normalize_text(crop.variety)
    if not variety:
        validate_general_crop_identity(crop, restored_from=restored_from)
        return
    previous = (
        Crop.objects.filter(pk=crop.pk, project_id=crop.project_id).first() if crop.pk else None
    )
    if previous and (
        normalize_text(previous.name), normalize_text(previous.variety)
    ) == (name, variety):
        return
    if has_variety_identity_conflict(crop.project_id, crop.name, crop.variety, exclude_pk=crop.pk):
        raise CropVarietyConflict()


def _resolve_existing_general_crop_for_variety(
    variety: Crop, name_normalized: str,
) -> Crop | None:
    if variety.crop_species_id is not None:
        general = find_general_crop(
            variety.project_id, variety.crop_species_id, exclude_pk=variety.pk,
        )
        if general is not None:
            return general
    if variety.general_crop_id is not None:
        candidate = (
            Crop.objects
            .filter(
                GENERAL_CROP_ROW_Q,
                pk=variety.general_crop_id,
                project_id=variety.project_id,
            )
            .exclude(pk=variety.pk)
            .first()
        )
        if candidate is not None and not (
            variety.crop_species_id is not None
            and candidate.crop_species_id is not None
            and candidate.crop_species_id != variety.crop_species_id
        ):
            return candidate
    return find_general_crop_for_variety(
        variety.project_id,
        crop_species_id=variety.crop_species_id,
        name_normalized=name_normalized,
        exclude_pk=variety.pk,
    )


def _name_taken_by_other_species(variety: Crop, name_normalized: str) -> bool:
    if variety.crop_species_id is None or not name_normalized:
        return False
    return (
        Crop.objects
        .filter(
            GENERAL_CROP_ROW_Q,
            project_id=variety.project_id,
            name_normalized=name_normalized,
            crop_species__isnull=False,
        )
        .exclude(crop_species_id=variety.crop_species_id)
        .exists()
    )


def _attach_variety_general_crop(
    variety: Crop, general: Crop, *, record_link_revision: bool,
) -> None:
    if variety.general_crop_id == general.pk:
        return
    variety.general_crop_id = general.pk
    variety.__dict__.pop('_resolved_general_crop', None)
    if variety.pk is None:
        return
    Crop.objects.filter(pk=variety.pk).update(general_crop_id=general.pk)
    if not record_link_revision:
        return
    from farm.history.records import (
        _entity_display_name,
        _serialize_instance,
        internal_project_versions,
        record_entity_revision,
    )

    with internal_project_versions():
        record_entity_revision(
            project=variety.project,
            entity_type='crop',
            object_id=variety.pk,
            action=EntityRevision.ACTION_UPDATED,
            snapshot=_serialize_instance(variety),
            display_name=_entity_display_name(variety),
            changed_fields=['general_crop_id'],
        )


@transaction.atomic
def ensure_general_crop_for_variety(
    variety: Crop,
    *,
    copy_values: bool = False,
    promote_fields: Sequence[str] = (),
    creation_origin: str | None = None,
    record_link_revision: bool = True,
) -> Crop | None:
    """Ensure a Sorte has a general Kultur and seed explicitly written gaps.

    ``promote_fields`` names the species-invariant fields this write actually
    sent (see :func:`promote_species_invariant_values`); they belong on the
    general Kultur, so they are lifted there and, together with the optional
    create-time copy choice, are the only values that move. A field the write
    did not send is left alone, so a routine Sorte edit never relocates a raw
    value behind the caller's back.
    """
    from farm.utils import normalize_text

    if not is_variety_crop(variety):
        return None

    lock_crop_project(variety.project_id)
    fields_to_copy = tuple(promote_fields) + (
        CROP_OPTIONAL_GENERAL_COPY_FIELDS if copy_values else ()
    )
    name_normalized = variety.name_normalized or normalize_text(variety.name) or ''
    general = _resolve_existing_general_crop_for_variety(variety, name_normalized)
    if general is None:
        # unique_general_crop_name_per_project scopes by name alone, not by
        # crop_species, so a general Kultur for an unrelated species can already
        # own this name. Skip auto-creation instead of failing the variety save.
        if _name_taken_by_other_species(variety, name_normalized):
            return None
        defaults: dict[str, Any] = {
            field: get_crop_field_value(variety, field)
            for field in fields_to_copy
            if not is_unset_crop_value(get_crop_field_value(variety, field))
        }
        general = Crop.objects.create(
            project_id=variety.project_id,
            crop_species_id=variety.crop_species_id,
            name=variety.name,
            variety='',
            creation_origin=creation_origin,
            **crop_model_kwargs(defaults),
        )
    else:
        changed_fields = [
            field
            for field in fields_to_copy
            if is_unset_crop_value(get_crop_field_value(general, field))
            and not is_unset_crop_value(get_crop_field_value(variety, field))
        ]
        for field in changed_fields:
            set_crop_field_value(general, field, get_crop_field_value(variety, field))
        if changed_fields:
            general.save(update_fields=changed_fields)

    _attach_variety_general_crop(variety, general, record_link_revision=record_link_revision)
    return general


def clear_species_invariant_overrides(
    crop: Crop,
    *,
    fields: Sequence[str] | None = None,
) -> list[str]:
    """Drop raw species-invariant values stored on a species-linked Sorte.

    These fields belong to the general Kultur; a value on the Sorte is never
    read (see :func:`forces_species_invariant_inheritance`) and would only be
    dead weight. Varieties without a crop species, general Kulturen and linked
    orphans without a general Kultur are left untouched.

    ``fields`` restricts the reset to the named columns; API writes pass the
    fields they just promoted so a legacy value on an untouched column is not
    dropped as a side effect. Returns the field names that were reset, empty
    when there was nothing to do.
    """
    if not is_species_linked_variety(crop):
        return []
    selected = SPECIES_INVARIANT_UNSET_VALUES if fields is None else {
        field: SPECIES_INVARIANT_UNSET_VALUES[field]
        for field in fields
        if field in SPECIES_INVARIANT_UNSET_VALUES
    }
    reset: dict[str, Any] = {
        field: unset_value
        for field, unset_value in selected.items()
        if not is_unset_crop_value(get_crop_field_value(crop, field))
    }
    if not reset:
        return []
    if get_general_crop(crop) is None:
        return []
    Crop.objects.filter(pk=crop.pk).update(updated_at=timezone.now(), **crop_model_kwargs(reset))
    for field, unset_value in reset.items():
        set_crop_field_value(crop, field, unset_value)
    return list(reset)


def promote_species_invariant_values(
    variety: Crop,
    fields: Sequence[str],
) -> dict[str, Any]:
    """Move the species-invariant values this write sent onto the general Kultur.

    The three species-invariant fields describe the species, not the Sorte, so a
    value the API accepted for a species-linked Sorte is stored on the general
    Kultur and cleared from the Sorte. Only a gap is filled: a general Kultur
    that already holds a value keeps it, because ``CropSerializer`` rejects a
    contradicting Sorte value before it ever gets here.

    Does nothing for a linked orphan (no general Kultur): its raw column is the
    only copy of the value. Returns the changes actually recorded on the
    general Kultur so the initiating variety's history can show them.
    """
    if not fields or not is_species_linked_variety(variety):
        return {}
    # Same lookup the serializer validated against, so a row this write was
    # checked against is also the row the values land on.
    general = find_general_crop(
        variety.project_id,
        variety.crop_species_id,
        exclude_pk=variety.pk,
    )
    if general is None:
        return {}
    changes = {
        field: {
            'old_value': get_crop_field_value(general, field),
            'new_value': get_crop_field_value(variety, field),
        }
        for field in fields
        if not is_unset_crop_value(get_crop_field_value(variety, field))
        and is_unset_crop_value(get_crop_field_value(general, field))
    }
    for field, change in changes.items():
        set_crop_field_value(general, field, change['new_value'])
    if changes:
        general.save(update_fields=changes)
    clear_species_invariant_overrides(variety, fields=fields)
    if not changes:
        return {}
    return {
        'general_crop_id': general.pk,
        'fields': {crop_field_attname(field): change for field, change in changes.items()},
    }


@transaction.atomic
def sync_crop_species_across_crop_group(
    crop: Crop,
    *,
    previous_species_id: int | None = None,
) -> int:
    """Hand a crop's crop species to the rows of its Kultur group.

    On a general crop, its varieties adopt the species. On a variety, if the
    project already has another general crop of that species the variety moves
    there instead and its former group stays untouched; otherwise its whole
    group (its general crop and sibling varieties) adopts the species.

    ``previous_species_id`` is for changes where the crop moves between two
    species rather than gaining one from none. Rows on any unrelated species
    stay untouched.

    Returns the number of rows that adopted the species. They are written
    through the queryset so adopting the species preserves their divergence
    flags. Their after-images are internal to the initiating crop action.
    """
    from farm.history.records import (
        _entity_display_name,
        _serialize_instance,
        internal_project_versions,
        record_entity_revision,
    )
    from farm.models import EntityRevision

    if not crop.crop_species_id:
        return 0
    lock_crop_project(crop.project_id)
    rows = crop_group_rows_to_sync(
        crop,
        target_species_id=crop.crop_species_id,
        previous_species_id=previous_species_id,
    )
    members = list(rows.order_by('pk'))
    general_rows = [member for member in members if not member.variety_normalized]
    if len(general_rows) > 1:
        raise GeneralCropIdentityConflict()
    old_general_species_ids = {
        general.crop_species_id for general in general_rows if general.crop_species_id is not None
    }
    for general in general_rows:
        general.crop_species_id = crop.crop_species_id
        validate_general_crop_identity(general)
    if not members:
        return 0
    changed_members = Crop.objects.filter(pk__in=[member.pk for member in members])
    updated = changed_members.update(
        crop_species_id=crop.crop_species_id, updated_at=timezone.now(),
    )
    if hasattr(crop, '_resolved_general_crop'):
        del crop._resolved_general_crop
    with internal_project_versions():
        for member in changed_members.order_by('pk'):
            record_entity_revision(
                project=crop.project, entity_type='crop', object_id=member.pk,
                action=EntityRevision.ACTION_UPDATED, snapshot=_serialize_instance(member),
                display_name=_entity_display_name(member), changed_fields=['crop_species_id'],
            )
    from farm.services.growing_methods import reconcile_offered_growing_methods

    reconcile_offered_growing_methods(crop.project_id, {crop.pk, *(m.pk for m in members)})
    _recalculate_plans_after_group_species_sync(
        crop,
        members=members,
        general_rows=general_rows,
        old_general_species_ids=old_general_species_ids,
    )
    return updated


@transaction.atomic
def clear_crop_species_on_group_varieties(
    general: Crop,
    *,
    previous_species_id: int | None,
) -> int:
    """Clear ``crop_species`` on varieties of ``general`` that carried ``previous_species_id``.

    Varieties keep their ``general_crop`` link so they stay below ``general``
    and keep all inherited values (#3387). Varieties linked to a public library
    entry or holding species-specific properties keep their species so they
    remain valid.
    """
    from farm.history.records import (
        _entity_display_name,
        _serialize_instance,
        internal_project_versions,
        record_entity_revision,
    )
    from farm.models import EntityRevision

    if general.variety_normalized or not previous_species_id:
        return 0
    lock_crop_project(general.project_id)
    members = list(
        Crop.objects.filter(
            project_id=general.project_id,
            general_crop_id=general.pk,
            crop_species_id=previous_species_id,
            source_public_crop__isnull=True,
        )
        .exclude(GENERAL_CROP_ROW_Q)
        .order_by('pk')
    )
    members = [member for member in members if not (member.specific_properties or {})]
    if not members:
        return 0
    changed_members = Crop.objects.filter(pk__in=[member.pk for member in members])
    updated = changed_members.update(crop_species_id=None, updated_at=timezone.now())
    with internal_project_versions():
        for member in changed_members.order_by('pk'):
            record_entity_revision(
                project=general.project, entity_type='crop', object_id=member.pk,
                action=EntityRevision.ACTION_UPDATED, snapshot=_serialize_instance(member),
                display_name=_entity_display_name(member), changed_fields=['crop_species_id'],
            )
    return updated


def _recalculate_plans_after_group_species_sync(
    crop: Crop,
    *,
    members: Sequence[Crop],
    general_rows: Sequence[Crop],
    old_general_species_ids: set[int],
) -> None:
    """Recalculate variety plans whose effective timing changed through a group species sync."""
    affected = Q()
    variety_member_ids = [
        member.pk for member in members
        if member.variety_normalized
        and any(getattr(member, field) is None for field in HARVEST_TIMING_FIELDS)
    ]
    if variety_member_ids:
        affected |= Q(crop_id__in=variety_member_ids)
    if general_rows:
        general_ids = [general.pk for general in general_rows]
        affected_species_ids = {crop.crop_species_id, *old_general_species_ids}
        affected |= (
            Q(crop__project_id=crop.project_id, crop__variety_normalized__isnull=False)
            & ~Q(crop__variety_normalized='')
            & (
                Q(crop__general_crop_id__in=general_ids)
                | Q(crop__crop_species_id__in=affected_species_ids)
            )
            & missing_harvest_timing_q('crop__')
        )
    if not affected:
        return
    crop._recalculate_plan_dates(
        PlantingPlan.objects.filter(
            affected, project_id=crop.project_id,
        ).select_related('crop', 'growing_method'),
    )


def crop_group_rows_to_sync(
    crop: Crop,
    *,
    target_species_id: int,
    previous_species_id: int | None = None,
) -> QuerySet[Crop]:
    """The rows :func:`sync_crop_species_across_crop_group` would hand the species to.

    Separate from the update itself so a caller can look at those rows *before*
    the move — which is what the public library's "Kulturart korrigieren"
    correction needs to tell whether the move changes anyone's inherited
    values. ``target_species_id`` is passed explicitly rather than read off
    ``crop`` so the same set resolves before and after the move.
    """
    if crop.variety_normalized:
        existing_target_general = find_general_crop(
            crop.project_id, target_species_id, exclude_pk=crop.pk,
        )
        if (
            existing_target_general is not None
            and existing_target_general.pk != crop.general_crop_id
        ):
            return Crop.objects.none()

    group_filter = Q(crop_species__isnull=True)
    if previous_species_id and previous_species_id != target_species_id:
        group_filter |= Q(crop_species_id=previous_species_id)

    root_id = crop.general_crop_id if crop.variety_normalized else crop.pk
    membership = Q()
    if root_id is not None:
        membership |= Q(pk=root_id) | Q(general_crop_id=root_id)
    if crop.name_normalized:
        membership |= Q(name_normalized=crop.name_normalized, general_crop_id__isnull=True)
        if root_id is None:
            membership |= Q(name_normalized=crop.name_normalized)
    if not membership:
        return Crop.objects.none()

    return (
        Crop.objects
        .filter(
            group_filter,
            membership,
            project_id=crop.project_id,
        )
        .exclude(pk=crop.pk)
    )


def is_unset_crop_value(value: Any) -> bool:
    """Whether a crop field holds no value and may fall back to the Kultur.

    ``False`` and ``0`` are real values, not gaps — only ``None``, blank text and
    empty collections count as unset.
    """
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip() or value.strip() == _EMPTY_UNIT_PLACEHOLDER
    if isinstance(value, (list, tuple, dict, set)):
        return not value
    return False


def is_variety_crop(crop: Crop | None) -> bool:
    """Whether the row is a Sorte, i.e. carries a non-empty variety."""
    return bool(crop is not None and (crop.variety or '').strip())


def is_species_linked_variety(crop: Crop | None) -> bool:
    """Whether the row is a Sorte with an official ``crop_species`` link."""
    return is_variety_crop(crop) and bool(crop.crop_species_id)


def inherits_from_general_crop(crop: Crop | None) -> bool:
    """Whether the row is a Sorte that inherits unset values from its general Kultur."""
    return is_variety_crop(crop)


def build_general_crop_index(project_id: int | None) -> GeneralCropIndex:
    """Load all active general Kulturen of one project in a single query.

    One query for a whole page of crops, so serializers can resolve the
    fallback per row without an N+1. Ties per species (legacy #3013 data) are
    broken by the lowest primary key so the result stays stable.
    """
    if project_id is None:
        return GeneralCropIndex()
    general_crops = (
        Crop.objects
        .filter(GENERAL_CROP_ROW_Q, project_id=project_id)
        # Descending, so the lowest primary key is the one left standing below.
        .order_by('-pk')
    )
    by_id: dict[int, Crop] = {}
    by_species: dict[int, Crop] = {}
    for general in general_crops:
        by_id[general.pk] = general
        if general.crop_species_id is not None:
            by_species[general.crop_species_id] = general
    return GeneralCropIndex(by_id=by_id, by_species=by_species)


def _lookup_general_crop_from_index(
    crop: Crop, index: GeneralCropIndex | Mapping[int, Crop],
) -> Crop | None:
    if not isinstance(index, GeneralCropIndex):
        return index.get(crop.crop_species_id) if crop.crop_species_id else None
    if crop.general_crop_id is not None:
        general = index.by_id.get(crop.general_crop_id)
        if general is not None and general.pk != crop.pk:
            return general
    if crop.crop_species_id is not None:
        general = index.by_species.get(crop.crop_species_id)
        if general is not None and general.pk != crop.pk:
            return general
    return None


def get_general_crop(
    crop: Crop | None,
    index: GeneralCropIndex | Mapping[int, Crop] | None = None,
) -> Crop | None:
    """The general Kultur a Sorte inherits from, or ``None``.

    Resolves through the stored ``general_crop_id`` first; if that row is no
    longer active (e.g. a deleted duplicate general crop in a #3013 group) or
    unset on an unsaved row, falls back to ``crop_species_id``.

    Pass ``index`` (see :func:`build_general_crop_index`) when resolving many
    crops at once. Without it the lookup is cached on the instance so repeated
    field resolution stays cheap.
    """
    if not inherits_from_general_crop(crop):
        return None
    if index is not None:
        return _lookup_general_crop_from_index(crop, index)

    cached = getattr(crop, '_resolved_general_crop', _UNRESOLVED)
    if cached is not _UNRESOLVED:
        return cached
    resolved: Crop | None = None
    if crop.general_crop_id is not None:
        resolved = (
            Crop.objects
            .filter(GENERAL_CROP_ROW_Q, pk=crop.general_crop_id, project_id=crop.project_id)
            .exclude(pk=crop.pk)
            .first()
        )
    if resolved is None and crop.crop_species_id is not None:
        resolved = find_general_crop(crop.project_id, crop.crop_species_id, exclude_pk=crop.pk)
    crop._resolved_general_crop = resolved
    return resolved


def resolve_crop_display_color(crop: Crop, index: GeneralCropIndex | None = None) -> str:
    """Resolve the project-local color used by planning and crop views."""
    if crop.display_color:
        return crop.display_color
    general = get_general_crop(crop, index)
    return (general.display_color if general else '') or '#3b82f6'


def forces_species_invariant_inheritance(crop: Crop | None, field: str) -> bool:
    """Whether ``field`` must come from the general Kultur when one exists.

    ``crop_family``, ``nutrient_demand`` and ``rotation_break_years`` describe
    the crop species, not a single variety. A species-linked Sorte therefore
    uses the general Kultur's value whenever that row exists. A variety without
    a crop species keeps these fields editable and its own value wins (#3387).
    """
    return field in CROP_SPECIES_INVARIANT_FIELDS and is_species_linked_variety(crop)


def _stored_field(crop: Crop, field: str, index: GeneralCropIndex | None) -> str:
    """The column behind ``field``: the growth-duration alias names its default type's (#3500)."""
    if field != GROWTH_DURATION_ALIAS or not isinstance(crop, Crop):
        return field
    return GROWTH_DURATION_FIELDS[default_growth_duration_type(crop, index)]


def resolve_crop_field(
    crop: Crop | None,
    field: str,
    index: GeneralCropIndex | None = None,
) -> Any:
    """The effective value of ``field``: the Sorte's own value, else the Kultur's.

    Species-invariant fields use the general Kultur whenever it exists. A
    linked orphan falls back to its own raw value rather than hiding the only
    copy.
    """
    if crop is None:
        return None
    field = _stored_field(crop, field, index)
    own_value = get_crop_field_value(crop, field)
    if field in REQUIREMENT_LEGACY_VALUES and not own_value:
        flags = crop.germination_types or []
        if sum(flag in flags for flag in REQUIREMENT_LEGACY_VALUES[field].values()) > 1:
            # Conflicting own data is unknown, rather than a request to inherit.
            return own_value
    if field == 'germination_types':
        general = get_general_crop(crop, index) if not own_value else None
        legacy = own_value or (general.germination_types if general is not None else [])
        return project_legacy_requirements(
            resolve_crop_field(crop, 'germination_temperature_requirement', index),
            resolve_crop_field(crop, 'germination_light_requirement', index),
            legacy,
        )
    if field not in CROP_INHERITABLE_FIELDS:
        return own_value
    force_inherit = forces_species_invariant_inheritance(crop, field)
    if not force_inherit and not is_unset_crop_value(own_value):
        return own_value
    general_crop = get_general_crop(crop, index)
    if general_crop is None:
        return own_value
    general_value = get_crop_field_value(general_crop, field)
    if force_inherit:
        return None if is_unset_crop_value(general_value) else general_value
    return own_value if is_unset_crop_value(general_value) else general_value


def taxonomy_botanical_name_fallback(
    crop_species: Any,
    effective_botanical_name: Any,
) -> str:
    """The linked species' scientific name while no Latin name is set, else ``''``.

    Derived display data only (#2420): ``Crop.botanical_name`` and
    ``PublicCrop.botanical_name`` stay empty, so the fallback follows every
    taxonomy correction and is never mistaken for a contributor's value.
    ``effective_botanical_name`` is the already-resolved value (own, else the
    Kultur's or the species entry's); an explicit value of any precision wins.
    """
    if crop_species is None or not is_unset_crop_value(effective_botanical_name):
        return ''
    return ' '.join((getattr(crop_species, 'scientific_name', '') or '').split())


def plan_cultivation_type(
    plan: PlantingPlan, crop_index: GeneralCropIndex | None = None,
) -> str:
    """Use the plan's cultivation choice or the crop's effective defaults."""
    return plan.cultivation_type or default_cultivation_type(plan.crop, crop_index)


def default_cultivation_type(
    crop: Crop | None, crop_index: GeneralCropIndex | None = None,
) -> str:
    """The cultivation type a crop is grown with unless a plan chooses another one."""
    cultivation_type = resolve_crop_field(crop, 'cultivation_type', crop_index)
    if not cultivation_type:
        types = resolve_crop_field(crop, 'cultivation_types', crop_index) or []
        if 'pre_cultivation' in types:
            cultivation_type = 'pre_cultivation'
        elif 'direct_sowing' in types:
            cultivation_type = 'direct_sowing'
    return cultivation_type or ''


def default_growth_duration_type(
    crop: Crop, crop_index: GeneralCropIndex | None = None,
) -> str:
    """``Crop.default_growth_duration_type`` without a lookup per row."""
    owner = crop
    if not (crop.cultivation_types or crop.cultivation_type):
        owner = get_general_crop(crop, crop_index) or crop
    return growth_duration_type(owner.cultivation_types, owner.cultivation_type)


def offered_growth_duration_types(
    crop: Crop, crop_index: GeneralCropIndex | None = None,
) -> set[str]:
    """The types whose duration ``crop`` shows; a variety without types uses its Kultur's."""
    owner = crop
    if not (crop.cultivation_types or crop.cultivation_type):
        owner = get_general_crop(crop, crop_index) or crop
    return {item for item in owner.cultivation_types or () if item in GROWTH_DURATION_FIELDS} or {
        growth_duration_type(owner.cultivation_types, owner.cultivation_type),
    }


def resolve_growth_duration(
    crop: Crop | None, cultivation_type: str, crop_index: GeneralCropIndex | None = None,
) -> tuple[int | None, str]:
    """The growth duration ``crop`` is grown with and the type it is meant for (#3500).

    The needed type's value wins, the Sorte's before its Kultur's; only when neither has
    one does the other type's value stand in, in the same order.
    """
    needed = needed_growth_duration_type(cultivation_type)
    for duration_type in (needed, other_growth_duration_type(needed)):
        value = resolve_crop_field(crop, GROWTH_DURATION_FIELDS[duration_type], crop_index)
        if value is not None:
            return value, duration_type
    return None, needed


def build_inherited_crop_values(
    crop: Crop | None,
    index: GeneralCropIndex | None = None,
) -> dict[str, Any]:
    """Only the fields whose effective value comes from the general Kultur.

    Fields the Sorte sets itself are absent, so the caller can tell an inherited
    value from an own one per field. The species-invariant fields are always
    listed here for a linked Sorte (when the general Kultur has a value),
    regardless of any raw value still stored on the Sorte.
    """
    general_crop = get_general_crop(crop, index)
    if general_crop is None:
        return {}
    inherited: dict[str, Any] = {}
    for field in CROP_INHERITABLE_FIELDS:
        force_inherit = forces_species_invariant_inheritance(crop, field)
        stored = _stored_field(crop, field, index)
        if not force_inherit and not is_unset_crop_value(get_crop_field_value(crop, stored)):
            continue
        general_value = get_crop_field_value(general_crop, stored)
        if is_unset_crop_value(general_value):
            continue
        verify_effective = field in REQUIREMENT_LEGACY_VALUES
        if verify_effective and resolve_crop_field(crop, field, index) != general_value:
            continue
        inherited[field] = general_value
    return inherited


def build_effective_crop_values(
    crop: Crop | None,
    index: GeneralCropIndex | None = None,
) -> dict[str, Any]:
    """The effective value of every inheritable field, own values included."""
    if crop is None:
        return {}
    return {
        field: resolve_crop_field(crop, field, index)
        for field in CROP_INHERITABLE_FIELDS
    }


def resolve_plants_per_m2(
    crop: Crop | None,
    index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """Plants per m² from the crop's effective spacing, not only its own."""
    if crop is None:
        return None
    return compute_plants_per_m2(
        resolve_crop_field(crop, 'row_spacing_m', index),
        resolve_crop_field(crop, 'distance_within_row_m', index),
    )


def resolve_effective_rotation_break_years(
    crop: Crop | None,
    index: GeneralCropIndex | None = None,
    family_default_breaks: Mapping[str, int | None] | None = None,
) -> int | None:
    """The rotation break a crop rotation check must use for this crop.

    ``rotation_break_years`` counts the calendar years *without* this plant
    family on the same bed in between: a family grown last in year ``Y`` may
    be grown again from year ``Y + break + 1``. The effective break is the
    crop's own (effective) value, otherwise its family's
    ``default_rotation_break_years``, otherwise ``None``.

    Pass ``family_default_breaks`` (see
    :func:`crops.plant_families.load_plant_family_default_breaks`) when
    resolving many crops at once; without it the defaults are loaded per call.
    """
    own_break = resolve_crop_field(crop, 'rotation_break_years', index)
    if own_break is not None:
        return own_break
    family_key = resolve_crop_field(crop, 'crop_family', index)
    if not family_key:
        return None
    if family_default_breaks is None:
        from crops.plant_families import load_plant_family_default_breaks

        family_default_breaks = load_plant_family_default_breaks()
    return family_default_breaks.get(family_key)


# The timing-window kinds a Sorte inherits from its general Kultur, each on its
# own and per growing environment: a Sorte with own Direktsaat windows but none
# for Pflanzung uses its own Direktsaat windows and the Kultur's Pflanzung
# windows, and a Sorte with own polytunnel Pflanzung windows still uses the
# Kultur's general and greenhouse Pflanzung windows. Like the scalar fields in
# CROP_INHERITABLE_FIELDS the fallback is live, never a copy. Kept in sync with
# the frontend's `VARIETY_INHERITABLE_TIMING_WINDOW_KINDS`
# (frontend/src/crops/varietyValueSource.ts).
INHERITABLE_TIMING_WINDOW_KINDS: tuple[str, ...] = TIMING_WINDOW_KINDS


def resolve_effective_timing_windows(
    crop: Crop | None,
    windows_index: TimingWindowIndex,
    index: GeneralCropIndex | None = None,
    planning_type: str | None = None,
) -> list[tuple[TimingWindow, bool]]:
    """The windows a crop plans with, each paired with whether it is inherited.

    Per kind and environment (general or one growing environment): the crop's
    own windows when it has any, otherwise its general Kultur's (for a linked
    Sorte), otherwise none. Which of them apply on a given parcel is decided
    later, by ``applicable_windows``. ``windows_index`` maps crop ids to their
    own windows (see ``load_timing_window_index``) and must cover the general
    Kultur too. General harvest windows apply to single-cycle planning only:
    ``planning_type`` is the plan's stored type, else the crop's default.
    """
    if crop is None:
        return []
    from farm.services.planning_type import PERENNIAL, resolve_crop_planning_type

    own = windows_by_group(windows_index.get(crop.pk, ()))
    general_crop = get_general_crop(crop, index)
    inherited = windows_by_group(windows_index.get(general_crop.pk, ())) if general_crop else {}
    effective: list[tuple[TimingWindow, bool]] = []
    for kind in TIMING_WINDOW_KINDS:
        if kind == KIND_HARVEST and any(group[0] == kind for group in (*own, *inherited)):
            if (planning_type or resolve_crop_planning_type(crop, index)) == PERENNIAL:
                continue
        for environment in (None, *TIMING_WINDOW_ENVIRONMENTS):
            group = (kind, environment)
            if own.get(group):
                effective.extend((window, False) for window in own[group])
            elif kind in INHERITABLE_TIMING_WINDOW_KINDS and inherited.get(group):
                effective.extend((window, True) for window in inherited[group])
    return effective


def resolve_effective_timing_window_list(
    crop: Crop | None,
    windows_index: TimingWindowIndex,
    index: GeneralCropIndex | None = None,
    planning_type: str | None = None,
) -> list[TimingWindow]:
    """:func:`resolve_effective_timing_windows` without the inherited flags."""
    return sort_windows(window for window, _inherited in resolve_effective_timing_windows(
        crop, windows_index, index, planning_type,
    ))
