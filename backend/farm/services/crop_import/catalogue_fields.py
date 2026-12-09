"""Supplier offers, timing windows and seed requirements in a token import (#2378).

The draft import (``/api/crop-imports/``) takes these fields with the spreadsheet
import's parsers and merge rules: ``supplier_offers.py`` for offers, packages,
prices and the seed-demand selection, ``supplier_associations.py`` for names-only
suppliers, ``timing_windows.py`` for window cells and the crop serializer's own
seed-requirement normalization. Preview stores the normalized values in the
draft; apply re-reads only those stored values.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from farm.crops.serializers import CropSerializer
from farm.crops.serializers.timing_windows import TimingWindowListField
from farm.models import Crop
from farm.services.timing_windows import TimingWindow

from .spreadsheet import (
    TIMING_WINDOW_COLUMNS,
    check_offer_import,
    merge_timing_window_kinds,
    names_without_offers,
    timing_window_diff,
)
from .supplier_associations import parse_supplier_associations, supplier_association_diff
from .supplier_offers import (
    INVALID_SUPPLIER_OFFERS,
    LEGACY_PRICE_KEY,
    SELECTED_SUPPLIER_KEY,
    SELECTED_SUPPLIER_WITHOUT_OFFER,
    SUPPLIER_OFFERS_KEY,
    IncomingOffer,
    OfferImport,
    offer_import_diff,
    read_offer_import,
)
from .timing_windows import PARSE_ERROR_MESSAGES, TimingWindowParseError, parse_timing_window_cell

if TYPE_CHECKING:
    from .analysis import FieldAnalysis

SUPPLIER_NAMES_KEY = 'supplier_names'
TIMING_WINDOWS_KEY = 'timing_windows'
SEED_REQUIREMENTS_KEY = 'seed_requirements'
INVALID_TIMING_WINDOWS = 'invalid_timing_windows'
INVALID_SEED_REQUIREMENTS = 'invalid_seed_requirements'

CATALOGUE_KEYS = frozenset({
    SUPPLIER_OFFERS_KEY, SELECTED_SUPPLIER_KEY, SUPPLIER_NAMES_KEY,
    TIMING_WINDOWS_KEY, *TIMING_WINDOW_COLUMNS, SEED_REQUIREMENTS_KEY,
})


def split_catalogue_keys(raw_item: dict) -> tuple[dict, dict[str, tuple[str, Any]]]:
    """Separate the catalogue keys (case-insensitive) from the crop fields of a row."""
    rest: dict = {}
    catalogue: dict[str, tuple[str, Any]] = {}
    for key, value in raw_item.items():
        name = str(key).strip().lower()
        if name in CATALOGUE_KEYS and name not in catalogue:
            catalogue[name] = (str(key), value)
        else:
            rest[key] = value
    return rest, catalogue


def _portable_offer(offer: IncomingOffer) -> dict[str, Any]:
    values = {
        (LEGACY_PRICE_KEY if key == 'price' else key): (str(value) if value is not None else None)
        if key in ('price', 'germination_rate') else value
        for key, value in offer.values.items()
    }
    return {
        'supplier_name': offer.supplier_name,
        'supplier_homepage_url': offer.homepage_url,
        **values,
        'packages': [package.as_dict() for package in offer.packages],
    }


def _new(field_name: str, source: tuple[str, Any]) -> FieldAnalysis:
    from .analysis import FieldAnalysis

    return FieldAnalysis(field_name=field_name, source_key=source[0], source_value=source[1])


def _fail(analysis: FieldAnalysis, code: str, message: str) -> FieldAnalysis:
    from .units import CONFIDENCE_INVALID

    analysis.errors.append({'code': code, 'message': message})
    analysis.confidence = CONFIDENCE_INVALID
    analysis.api_value = None
    return analysis


def _error_text(error: ValidationError) -> tuple[str, str]:
    detail = error.detail
    first = detail[0] if isinstance(detail, list) and detail else detail
    code = getattr(first, 'code', None) or INVALID_SUPPLIER_OFFERS
    return code, str(first)


def _analyze_offers(
    catalogue: dict[str, tuple[str, Any]], existing: Crop | None,
) -> tuple[dict[str, FieldAnalysis], OfferImport | None]:
    present = {key: catalogue[key] for key in (SUPPLIER_OFFERS_KEY, SELECTED_SUPPLIER_KEY)
               if key in catalogue}
    if not present:
        return {}, None
    analyses = {key: _new(key, source) for key, source in present.items()}
    first = analyses.get(SUPPLIER_OFFERS_KEY) or analyses[SELECTED_SUPPLIER_KEY]
    try:
        offer_import = read_offer_import({key: value for key, (_, value) in present.items()})
        check_offer_import(existing, offer_import)
    except ValidationError as error:
        code, message = _error_text(error)
        selection = code == SELECTED_SUPPLIER_WITHOUT_OFFER
        _fail((analyses.get(SELECTED_SUPPLIER_KEY) if selection else None) or first, code, message)
        return analyses, None
    if SUPPLIER_OFFERS_KEY in analyses:
        analyses[SUPPLIER_OFFERS_KEY].api_value = [
            _portable_offer(offer) for offer in offer_import.offers or ()
        ]
    if SELECTED_SUPPLIER_KEY in analyses:
        analyses[SELECTED_SUPPLIER_KEY].api_value = offer_import.selection_name
    if existing is not None:
        diff = offer_import_diff(existing, offer_import)
        offer_changes = [entry for entry in diff if entry['field'] == 'supplier_offer']
        selection_changes = [entry for entry in diff if entry['field'] != 'supplier_offer']
        for key, changes in ((SUPPLIER_OFFERS_KEY, offer_changes),
                             (SELECTED_SUPPLIER_KEY, selection_changes)):
            if key in analyses:
                analyses[key].changes = changes
                analyses[key].changes_existing = bool(changes)
        if SELECTED_SUPPLIER_KEY in analyses:
            current = existing.selected_seed_demand_supplier
            analyses[SELECTED_SUPPLIER_KEY].current_value = current.name if current else None
    return analyses, offer_import


def _analyze_supplier_names(
    source: tuple[str, Any], existing: Crop | None, offer_import: OfferImport | None,
) -> FieldAnalysis:
    analysis = _new(SUPPLIER_NAMES_KEY, source)
    try:
        names = names_without_offers(parse_supplier_associations(source[1]), offer_import)
    except ValidationError as error:
        code, message = _error_text(error)
        return _fail(analysis, code, message)
    analysis.api_value = list(names.values())
    if existing is not None:
        diff = supplier_association_diff(existing, names)
        analysis.changes = [diff] if diff else []
        analysis.changes_existing = diff is not None
    return analysis


def _analyze_window_cell(column: str, source: tuple[str, Any]) -> FieldAnalysis:
    analysis = _new(column, source)
    value = source[1]
    if value is None or not str(value).strip():
        return analysis
    try:
        windows = parse_timing_window_cell(TIMING_WINDOW_COLUMNS[column], value)
    except TimingWindowParseError as error:
        # Like a rejected spreadsheet cell: the cell is dropped, the row is imported.
        analysis.warnings.append({
            'code': error.code, 'message': f'{PARSE_ERROR_MESSAGES[error.code]} ({error.value})',
        })
        return analysis
    analysis.api_value = [window.as_dict() for window in windows]
    return analysis


def _analyze_window_list(source: tuple[str, Any]) -> FieldAnalysis:
    analysis = _new(TIMING_WINDOWS_KEY, source)
    try:
        analysis.api_value = TimingWindowListField().run_validation(
            [] if source[1] is None else source[1],
        )
    except serializers.ValidationError as error:
        return _fail(analysis, INVALID_TIMING_WINDOWS, str(error.detail))
    return analysis


def _merged_windows(analyses: dict[str, FieldAnalysis], existing: Crop | None) -> dict | None:
    """The row's resulting ``timing_windows`` payload, or None when it states no windows."""
    row: dict[str, Any] = {}
    window_list = analyses.get(TIMING_WINDOWS_KEY)
    if window_list is not None and not window_list.errors:
        row[TIMING_WINDOWS_KEY] = window_list.api_value
    parsed = {
        TIMING_WINDOW_COLUMNS[column]: [TimingWindow.from_dict(window)
                                        for window in analyses[column].api_value]
        for column in TIMING_WINDOW_COLUMNS
        if column in analyses and analyses[column].api_value is not None
    }
    merge_timing_window_kinds(row, existing, parsed)
    return row or None


def _annotate_window_changes(analyses: dict[str, FieldAnalysis], existing: Crop) -> None:
    row = _merged_windows(analyses, existing)
    if row is None:
        return
    changed = {entry['field']: entry for entry in timing_window_diff(existing, row)}
    for column in TIMING_WINDOW_COLUMNS:
        if column in analyses and analyses[column].api_value is not None:
            analyses[column].changes = [changed[column]] if column in changed else []
            analyses[column].changes_existing = column in changed
    window_list = analyses.get(TIMING_WINDOWS_KEY)
    if window_list is not None and not window_list.errors:
        window_list.changes = list(changed.values())
        window_list.changes_existing = bool(changed)


def _analyze_seed_requirements(
    source: tuple[str, Any], existing: Crop | None, cultivation_types: list[str] | None,
) -> FieldAnalysis:
    analysis = _new(SEED_REQUIREMENTS_KEY, source)
    value = source[1]
    if not isinstance(value, dict):
        return _fail(analysis, INVALID_SEED_REQUIREMENTS, 'Seed requirements must be an object.')
    serializer = CropSerializer()
    target_types = cultivation_types or (existing.cultivation_types if existing else None)
    method_error = serializer._seed_requirements_method_error({}, target_types, value)
    if method_error:
        return _fail(analysis, INVALID_SEED_REQUIREMENTS, method_error)
    normalized: dict[str, dict[str, Any]] = {}
    for method, payload in value.items():
        entry, entry_error = serializer._normalize_seed_requirement_entry(method, payload)
        if entry_error:
            return _fail(analysis, INVALID_SEED_REQUIREMENTS, entry_error)
        normalized[method] = entry
    analysis.api_value = normalized
    if existing is not None:
        fields = serializer._seed_requirement_method_fields()
        current = {}
        for method, entry in normalized.items():
            value_field, unit_field, safety_field = fields[method]
            stored = {'value': _number(getattr(existing, value_field)),
                      'unit': getattr(existing, unit_field)}
            if 'safety_percent' in entry:
                stored['safety_percent'] = _number(getattr(existing, safety_field))
            current[method] = stored
        analysis.current_value = current
        analysis.changes_existing = current != normalized
    return analysis


def _number(value: Any) -> float | None:
    return None if value is None else float(value)


def analyze_catalogue_fields(
    catalogue: dict[str, tuple[str, Any]], existing: Crop | None,
    cultivation_types: list[str] | None,
) -> dict[str, FieldAnalysis]:
    """Per-field preview analyses of a row's catalogue keys against its matched crop."""
    analyses, offer_import = _analyze_offers(catalogue, existing)
    if SUPPLIER_NAMES_KEY in catalogue:
        analyses[SUPPLIER_NAMES_KEY] = _analyze_supplier_names(
            catalogue[SUPPLIER_NAMES_KEY], existing, offer_import,
        )
    for column in TIMING_WINDOW_COLUMNS:
        if column in catalogue:
            analyses[column] = _analyze_window_cell(column, catalogue[column])
    if TIMING_WINDOWS_KEY in catalogue:
        analyses[TIMING_WINDOWS_KEY] = _analyze_window_list(catalogue[TIMING_WINDOWS_KEY])
    if existing is not None:
        _annotate_window_changes(analyses, existing)
    if SEED_REQUIREMENTS_KEY in catalogue:
        analyses[SEED_REQUIREMENTS_KEY] = _analyze_seed_requirements(
            catalogue[SEED_REQUIREMENTS_KEY], existing, cultivation_types,
        )
    return analyses


class CatalogueWrite:
    """What a stored draft row writes besides its crop fields."""

    def __init__(self, item: dict[str, Any]) -> None:
        stored = {
            entry['field']: entry['api_value'] for entry in item['fields']
            if entry['field'] in CATALOGUE_KEYS and not entry['errors']
        }
        self._stored = stored
        offer_values = {
            key: stored[key] for key in (SUPPLIER_OFFERS_KEY, SELECTED_SUPPLIER_KEY)
            if key in stored
        }
        self.offer_import = read_offer_import(offer_values) if offer_values else None
        names = stored.get(SUPPLIER_NAMES_KEY) or []
        self.supplier_names = names_without_offers(
            parse_supplier_associations(names), self.offer_import,
        )

    @property
    def writes_suppliers(self) -> bool:
        return self.offer_import is not None or bool(self.supplier_names)

    def crop_payload(self, existing: Crop | None) -> dict[str, Any]:
        """Serializer fields for the windows and seed requirements, merged with the crop now."""
        from .analysis import FieldAnalysis

        payload: dict[str, Any] = {}
        if self._stored.get(SEED_REQUIREMENTS_KEY) is not None:
            payload[SEED_REQUIREMENTS_KEY] = self._stored[SEED_REQUIREMENTS_KEY]
        window_analyses = {
            key: FieldAnalysis(field_name=key, api_value=value)
            for key, value in self._stored.items()
            if (key in TIMING_WINDOW_COLUMNS or key == TIMING_WINDOWS_KEY) and value is not None
        }
        windows = _merged_windows(window_analyses, existing)
        if windows is not None:
            payload.update(windows)
        return payload
