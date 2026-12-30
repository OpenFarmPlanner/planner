"""Validation and normalization of raw growing-area import entries."""

from __future__ import annotations

import math
from decimal import Decimal, InvalidOperation
from typing import Any

from farm.measurements import is_area_notation
from farm.models import Bed, Field
from farm.models.structure import AREA_METRIC_PLACES
from farm.services.area_containment import AREA_COLUMN_MAX, AreaRuleError, saved_area
from farm.services.growing_area_geometry import area_in_notation

from .limits import (
    AREA_TYPES,
    BED_ONLY_FIELDS,
    ENUM_FIELDS,
    FIELD_ONLY_FIELDS,
    LOCATION_ONLY_FIELDS,
    MAX_NAME_LENGTH,
    MAX_SOURCE_ID_LENGTH,
    MAX_TEXT_LENGTH,
    AreaType,
    ImportIssue,
    LayoutSpec,
    ParsedArea,
)

_TYPE_ALIASES: dict[str, AreaType] = {
    'location': 'location',
    'site': 'location',
    'field': 'field',
    'parcel': 'field',
    'plot': 'field',
    'bed': 'bed',
}


def _clean_text(value: Any, field: str, max_len: int, errors: list[ImportIssue]) -> str:
    if value is None:
        return ''
    if isinstance(value, bool) or not isinstance(value, str):
        errors.append(ImportIssue('invalid_text', field, f'{field} must be text.'))
        return ''
    if len(value) > max_len:
        errors.append(ImportIssue('text_too_long', field, f'{field} exceeds {max_len} characters.'))
        return value[:max_len]
    return value


def _clean_name(value: Any, field: str, errors: list[ImportIssue]) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, str):
        errors.append(ImportIssue('invalid_text', field, f'{field} must be text.'))
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_NAME_LENGTH:
        errors.append(
            ImportIssue('name_too_long', field, f'{field} exceeds {MAX_NAME_LENGTH} characters.'),
        )
        return cleaned[:MAX_NAME_LENGTH]
    return cleaned


def _clean_source_id(value: Any, field: str, errors: list[ImportIssue]) -> str | None:
    if value is None or value == '':
        return None
    if isinstance(value, bool):
        errors.append(ImportIssue('invalid_id', field, f'{field} must be text or an integer.'))
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer():
            return str(int(value))
        errors.append(ImportIssue('invalid_id', field, f'{field} must be text or an integer.'))
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if len(cleaned) > MAX_SOURCE_ID_LENGTH:
            errors.append(ImportIssue('invalid_id', field, f'{field} is too long.'))
            return None
        return cleaned
    errors.append(ImportIssue('invalid_id', field, f'{field} must be text or an integer.'))
    return None


def _parse_float(value: Any, field: str, errors: list[ImportIssue]) -> float | None:
    if value is None or value == '':
        return None
    if isinstance(value, bool):
        errors.append(ImportIssue('invalid_number', field, f'{field} must be a number.'))
        return None
    raw = value.strip().replace(',', '.') if isinstance(value, str) else value
    if raw == '':
        return None
    try:
        parsed = float(raw)
    except (TypeError, ValueError):
        errors.append(ImportIssue('invalid_number', field, f'{field} must be a valid number.'))
        return None
    if not math.isfinite(parsed):
        errors.append(ImportIssue('invalid_number', field, f'{field} must be a finite number.'))
        return None
    return parsed


def _parse_dimension(value: Any, field: str, errors: list[ImportIssue]) -> float | None:
    parsed = _parse_float(value, field, errors)
    if parsed is None:
        return None
    if parsed <= 0:
        errors.append(ImportIssue('dimension_not_positive', field, f'{field} must be > 0.'))
        return None
    return parsed


def _parse_decimal_area(
    value: Any, area_type: AreaType | None, errors: list[ImportIssue],
) -> Decimal | None:
    if value is None or value == '':
        return None
    if isinstance(value, bool):
        errors.append(ImportIssue('invalid_number', 'area_sqm', 'area_sqm must be a number.'))
        return None
    raw = value.strip().replace(',', '.') if isinstance(value, str) else str(value)
    if raw == '':
        return None
    try:
        parsed = Decimal(raw)
    except (InvalidOperation, ValueError):
        errors.append(ImportIssue('invalid_number', 'area_sqm', 'area_sqm must be a number.'))
        return None
    if not parsed.is_finite() or parsed <= 0:
        errors.append(ImportIssue('area_not_positive', 'area_sqm', 'area_sqm must be > 0.'))
        return None
    return _check_area_bounds(parsed, area_type, errors)


def _check_area_bounds(
    parsed: Decimal, area_type: AreaType | None, errors: list[ImportIssue],
) -> Decimal | None:
    if area_type == 'location':
        return parsed
    model = Field if area_type == 'field' else Bed
    if parsed < model.MIN_AREA_SQM:
        errors.append(
            ImportIssue(
                'area_too_small', 'area_sqm', f'Area must be at least {model.MIN_AREA_SQM}.',
            ),
        )
        return None
    if parsed > AREA_COLUMN_MAX[area_type or 'bed']:
        errors.append(
            ImportIssue('area_too_large', 'area_sqm', 'Area is too large to be stored.'),
        )
        return None
    if not is_area_notation(parsed, AREA_METRIC_PLACES):
        errors.append(
            ImportIssue('area_precision', 'area_sqm', 'Area may have at most one decimal place.'),
        )
        return None
    return area_in_notation(area_type or 'bed', parsed)


def _parse_enum(value: Any, field: str, errors: list[ImportIssue]) -> str | None:
    if value is None or value == '':
        return None
    if not isinstance(value, str):
        errors.append(ImportIssue('invalid_choice', field, f'Invalid value for {field}.'))
        return None
    cleaned = value.strip().lower()
    if not cleaned:
        return None
    if cleaned not in ENUM_FIELDS[field]:
        errors.append(ImportIssue('invalid_choice', field, f'Unsupported value "{value}".'))
        return None
    return cleaned


def _parse_bool(value: Any, field: str, errors: list[ImportIssue]) -> bool | None:
    if value is None or value == '':
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ('true', '1', 'yes'):
            return True
        if lowered in ('false', '0', 'no'):
            return False
    errors.append(ImportIssue('invalid_boolean', field, f'{field} must be true or false.'))
    return None


def _parse_area_type(raw: dict[str, Any], errors: list[ImportIssue]) -> AreaType | None:
    raw_type = raw.get('type')
    if raw_type not in (None, ''):
        if isinstance(raw_type, str) and raw_type.strip().lower() in _TYPE_ALIASES:
            return _TYPE_ALIASES[raw_type.strip().lower()]
        errors.append(ImportIssue('invalid_type', 'type', f'Unsupported area type "{raw_type}".'))
        return None
    if raw.get('bed') not in (None, ''):
        return 'bed'
    if raw.get('field') not in (None, ''):
        return 'field'
    if raw.get('location') not in (None, ''):
        return 'location'
    errors.append(ImportIssue('missing_type', 'type', 'Area type is required.'))
    return None


def _resolve_names(
    raw: dict[str, Any], area_type: AreaType | None, errors: list[ImportIssue],
) -> tuple[str, str | None, str | None]:
    loc_name = _clean_name(raw.get('location'), 'location', errors)
    fld_name = _clean_name(raw.get('field'), 'field', errors)
    bed_name = _clean_name(raw.get('bed'), 'bed', errors)
    explicit_name = _clean_name(raw.get('name'), 'name', errors)
    if area_type == 'location':
        name = explicit_name or loc_name or ''
        loc_name = name or loc_name
    elif area_type == 'field':
        name = explicit_name or fld_name or ''
        fld_name = name or fld_name
    elif area_type == 'bed':
        name = explicit_name or bed_name or ''
    else:
        name = explicit_name or ''
    if area_type in AREA_TYPES and not name:
        errors.append(ImportIssue('missing_name', 'name', 'Name is required.'))
    return name, loc_name, fld_name


def _parse_coordinates(
    raw: dict[str, Any], errors: list[ImportIssue],
) -> tuple[float | None, float | None]:
    lat = _parse_float(raw.get('latitude'), 'latitude', errors)
    lon = _parse_float(raw.get('longitude'), 'longitude', errors)
    if lat is not None and not (-90 <= lat <= 90):
        errors.append(ImportIssue('invalid_latitude', 'latitude', 'Latitude must be -90..90.'))
        lat = None
    if lon is not None and not (-180 <= lon <= 180):
        errors.append(ImportIssue('invalid_longitude', 'longitude', 'Longitude must be -180..180.'))
        lon = None
    return lat, lon


def _extract_layout_raw(
    raw: dict[str, Any], errors: list[ImportIssue],
) -> tuple[Any, Any, Any, bool]:
    layout_obj = raw.get('layout')
    if layout_obj is not None:
        if not isinstance(layout_obj, dict):
            errors.append(ImportIssue('invalid_layout', 'layout', 'Layout must be an object.'))
            return None, None, None, True
        return (
            layout_obj.get('x'),
            layout_obj.get('y'),
            layout_obj.get('runs_across_parcel'),
            True,
        )
    has_flat = any(k in raw for k in ('layout_x', 'layout_y', 'runs_across_parcel'))
    return raw.get('layout_x'), raw.get('layout_y'), raw.get('runs_across_parcel'), has_flat


def _parse_layout(
    raw: dict[str, Any], area_type: AreaType | None, errors: list[ImportIssue],
) -> tuple[LayoutSpec | None, bool]:
    raw_x, raw_y, raw_across, has_layout_keys = _extract_layout_raw(raw, errors)
    x = _parse_float(raw_x, 'layout_x', errors)
    y = _parse_float(raw_y, 'layout_y', errors)
    across = _parse_bool(raw_across, 'runs_across_parcel', errors)
    if (x is None) != (y is None):
        errors.append(
            ImportIssue('incomplete_layout', 'layout', 'Both layout_x and layout_y are required.'),
        )
        return None, has_layout_keys
    if x is None or y is None:
        if across and area_type != 'bed':
            errors.append(
                ImportIssue('field_not_allowed', 'runs_across_parcel', 'Only beds support this.'),
            )
        return None, has_layout_keys
    if area_type in ('field', 'bed') and (x < 0 or y < 0):
        errors.append(
            ImportIssue('negative_layout', 'layout', 'Layout coordinates must be >= 0.'),
        )
        return None, has_layout_keys
    if across and area_type != 'bed':
        errors.append(
            ImportIssue('field_not_allowed', 'runs_across_parcel', 'Only beds support this.'),
        )
        return None, has_layout_keys
    return LayoutSpec(x=x, y=y, runs_across_parcel=bool(across)), has_layout_keys


def _validate_area_consistency(
    area_type: AreaType | None,
    length_m: float | None,
    width_m: float | None,
    area_sqm: Decimal | None,
    errors: list[ImportIssue],
) -> Decimal | None:
    if area_type is None:
        return area_sqm
    if length_m is not None and width_m is not None:
        try:
            derived = saved_area(area_type, length_m, width_m, None)
        except AreaRuleError:
            errors.append(
                ImportIssue('area_too_large', 'area_sqm', 'Derived area is too large.'),
            )
            return None
        if area_type in ('field', 'bed'):
            model = Field if area_type == 'field' else Bed
            if derived < model.MIN_AREA_SQM:
                errors.append(
                    ImportIssue('area_out_of_bounds', 'area_sqm', 'Derived area invalid.'),
                )
                return None
        if area_sqm is not None:
            quantum = Decimal('0.01') if area_type == 'location' else Decimal('0.1')
            if abs(area_sqm.quantize(quantum) - derived.quantize(quantum)) > quantum:
                errors.append(
                    ImportIssue('area_mismatch', 'area_sqm', 'Area does not match length x width.'),
                )
        return derived
    if area_type == 'location' and area_sqm is not None:
        errors.append(
            ImportIssue(
                'location_area_requires_dimensions',
                'area_sqm',
                'Location area requires both length_m and width_m.',
            ),
        )
        return None
    return area_sqm


_LEVEL_RESTRICTIONS: tuple[tuple[AreaType, frozenset[str], str], ...] = (
    ('location', LOCATION_ONLY_FIELDS, 'locations'),
    ('field', FIELD_ONLY_FIELDS, 'fields'),
)


def _check_level_fields(
    area_type: AreaType | None, parsed: ParsedArea, errors: list[ImportIssue],
) -> None:
    if area_type is None:
        return
    for allowed_type, restricted_fields, label in _LEVEL_RESTRICTIONS:
        if area_type == allowed_type:
            continue
        for fname in sorted(restricted_fields):
            if getattr(parsed, fname) not in (None, ''):
                errors.append(
                    ImportIssue('field_not_allowed', fname, f'{fname} applies to {label} only.'),
                )
    if area_type != 'bed' and parsed.layout and parsed.layout.runs_across_parcel:
        for fname in sorted(BED_ONLY_FIELDS):
            errors.append(
                ImportIssue('field_not_allowed', fname, f'{fname} applies to beds only.'),
            )


def _extract_present_fields(raw: dict[str, Any], has_layout_keys: bool) -> frozenset[str]:
    known = {
        'length_m', 'width_m', 'area_sqm', 'light_condition', 'soil_moisture',
        'irrigation', 'soil_type', 'cultivation_environment', 'exposure',
        'address', 'description', 'latitude', 'longitude', 'soil_description',
        'wind_exposure', 'water_supply', 'notes',
    }
    present = {key for key in known if key in raw}
    if has_layout_keys or 'layout' in raw:
        present.add('layout')
    return frozenset(present)


def _source_meta(raw: dict[str, Any]) -> tuple[str | None, int | None]:
    sheet = raw.get('source_sheet')
    row = raw.get('source_row')
    sheet_val = sheet if isinstance(sheet, str) and sheet else None
    row_val = row if isinstance(row, int) and not isinstance(row, bool) and row > 0 else None
    return sheet_val, row_val


def parse_area_entry(index: int, raw: Any) -> ParsedArea:
    """Validate and normalize one incoming growing-area dict."""
    if not isinstance(raw, dict):
        return ParsedArea(
            index=index, area_type=None, name='', source_id=None, parent_id=None,
            location_name=None, field_name=None, length_m=None, width_m=None, area_sqm=None,
            light_condition=None, soil_moisture=None, irrigation=None, soil_type=None,
            cultivation_environment=None, exposure=None, address='', description='',
            latitude=None, longitude=None, soil_description='', wind_exposure='',
            water_supply='', notes='', layout=None, present_fields=frozenset(),
            errors=[ImportIssue('invalid_entry', None, 'Each entry must be an object.')],
        )
    errors: list[ImportIssue] = []
    area_type = _parse_area_type(raw, errors)
    name, loc_name, fld_name = _resolve_names(raw, area_type, errors)
    source_id = _clean_source_id(raw.get('id'), 'id', errors)
    parent_id = _clean_source_id(raw.get('parent_id'), 'parent_id', errors)
    length_m = _parse_dimension(raw.get('length_m'), 'length_m', errors)
    width_m = _parse_dimension(raw.get('width_m'), 'width_m', errors)
    raw_area = _parse_decimal_area(raw.get('area_sqm'), area_type, errors)
    area_sqm = _validate_area_consistency(area_type, length_m, width_m, raw_area, errors)
    lat, lon = _parse_coordinates(raw, errors)
    layout, has_layout_keys = _parse_layout(raw, area_type, errors)
    source_sheet, source_row = _source_meta(raw)
    parsed = ParsedArea(
        index=index,
        area_type=area_type,
        name=name,
        source_id=source_id,
        parent_id=parent_id,
        location_name=loc_name,
        field_name=fld_name,
        length_m=length_m,
        width_m=width_m,
        area_sqm=area_sqm,
        light_condition=_parse_enum(raw.get('light_condition'), 'light_condition', errors),
        soil_moisture=_parse_enum(raw.get('soil_moisture'), 'soil_moisture', errors),
        irrigation=_parse_enum(raw.get('irrigation'), 'irrigation', errors),
        soil_type=_parse_enum(raw.get('soil_type'), 'soil_type', errors),
        cultivation_environment=_parse_enum(
            raw.get('cultivation_environment'), 'cultivation_environment', errors,
        ),
        exposure=_parse_enum(raw.get('exposure'), 'exposure', errors),
        address=_clean_text(raw.get('address'), 'address', MAX_TEXT_LENGTH, errors),
        description=_clean_text(raw.get('description'), 'description', MAX_TEXT_LENGTH, errors),
        latitude=lat,
        longitude=lon,
        soil_description=_clean_text(
            raw.get('soil_description'), 'soil_description', MAX_TEXT_LENGTH, errors,
        ),
        wind_exposure=_clean_text(
            raw.get('wind_exposure'), 'wind_exposure', MAX_TEXT_LENGTH, errors,
        ),
        water_supply=_clean_text(
            raw.get('water_supply'), 'water_supply', MAX_TEXT_LENGTH, errors,
        ),
        notes=_clean_text(raw.get('notes'), 'notes', MAX_TEXT_LENGTH, errors),
        layout=layout,
        present_fields=_extract_present_fields(raw, has_layout_keys),
        source_sheet=source_sheet,
        source_row=source_row,
        errors=errors,
    )
    _check_level_fields(area_type, parsed, errors)
    return parsed
