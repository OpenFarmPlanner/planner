"""Row-level parsing and field validation for planting-plan imports (#2497)."""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from farm.measurements import round_area

from .limits import (
    AREA_USAGE_COLUMN_MAX,
    CULTIVATION_TYPES,
    MAX_NAME_LENGTH,
    MAX_TEXT_LENGTH,
    MIN_AREA_USAGE_SQM,
    PLANNING_TYPES,
    ImportIssue,
    ParsedPlanRow,
)

_FORMULA_PREFIXES = ('=', '+', '@')
_ISO_DATE_RE = re.compile(r'^(\d{4})-(\d{1,2})-(\d{1,2})$')
_DMY_DOT_RE = re.compile(r'^(\d{1,2})\.(\d{1,2})\.(\d{4})$')
_DMY_SLASH_RE = re.compile(r'^(\d{1,2})/(\d{1,2})/(\d{4})$')
_FRACTION_RE = re.compile(r'^(\d+)\s*/\s*(\d+)$')


def _is_formula_string(value: str) -> bool:
    stripped = value.lstrip()
    if not stripped:
        return False
    if stripped[0] in _FORMULA_PREFIXES:
        return True
    return stripped.startswith('-=')


def _parse_text(
    raw: Any, field: str, max_length: int, errors: list[ImportIssue],
) -> str:
    if raw is None or raw == '':
        return ''
    if isinstance(raw, bool):
        errors.append(ImportIssue(
            code='invalid_text', severity='error', field=field, detail=f'{field} must be text.',
        ))
        return ''
    text = str(raw).strip()
    if _is_formula_string(text):
        errors.append(ImportIssue(
            code='formula_not_allowed', severity='error', field=field,
            detail='Spreadsheet formulas are not allowed.',
        ))
        return ''
    if len(text) > max_length:
        errors.append(ImportIssue(
            code='text_too_long', severity='error', field=field,
            detail=f'{field} exceeds {max_length} characters.',
        ))
        return ''
    return text


def _parse_optional_int(raw: Any, field: str, errors: list[ImportIssue]) -> int | None:
    if raw is None or raw == '':
        return None
    if isinstance(raw, bool):
        errors.append(ImportIssue(
            code='invalid_id', severity='error', field=field, detail=f'{field} must be an integer.',
        ))
        return None
    if isinstance(raw, int):
        return raw if raw > 0 else None
    text = str(raw).strip()
    if not text:
        return None
    if text.isdigit():
        parsed = int(text)
        return parsed if parsed > 0 else None
    errors.append(ImportIssue(
        code='invalid_id', severity='error', field=field, detail=f'{field} must be an integer.',
    ))
    return None


def _parse_date_string(text: str) -> date | None:
    for pattern, order in (
        (_ISO_DATE_RE, 'ymd'), (_DMY_DOT_RE, 'dmy'), (_DMY_SLASH_RE, 'dmy'),
    ):
        match = pattern.match(text)
        if not match:
            continue
        a, b, c = (int(group) for group in match.groups())
        year, month, day = (a, b, c) if order == 'ymd' else (c, b, a)
        try:
            return date(year, month, day)
        except ValueError:
            return None
    return None


def _parse_date(raw: Any, field: str, errors: list[ImportIssue]) -> date | None:
    if raw is None or raw == '':
        return None
    if isinstance(raw, date):
        return raw
    if isinstance(raw, bool):
        errors.append(ImportIssue(
            code='invalid_date', severity='error', field=field, detail='Invalid date value.',
        ))
        return None
    text = str(raw).strip()
    if not text:
        return None
    if _is_formula_string(text):
        errors.append(ImportIssue(
            code='formula_not_allowed', severity='error', field=field,
            detail='Spreadsheet formulas are not allowed.',
        ))
        return None
    parsed = _parse_date_string(text)
    if parsed is None:
        errors.append(ImportIssue(
            code='invalid_date', severity='error', field=field,
            detail=f'Invalid date: {text}', params={'value': text},
        ))
    return parsed


def _parse_decimal_number(raw: Any) -> Decimal | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int | float | Decimal):
        try:
            val = Decimal(str(raw))
        except InvalidOperation:
            return None
        return val if val.is_finite() else None
    text = str(raw).strip().replace(' ', '')
    if not text:
        return None
    if ',' in text and '.' in text:
        if text.rfind(',') > text.rfind('.'):
            text = text.replace('.', '').replace(',', '.')
        else:
            text = text.replace(',', '')
    elif ',' in text:
        text = text.replace(',', '.')
    try:
        val = Decimal(text)
    except InvalidOperation:
        return None
    return val if val.is_finite() else None


def _parse_area(raw: Any, errors: list[ImportIssue]) -> Decimal | None:
    if raw is None or raw == '':
        return None
    if isinstance(raw, str) and _is_formula_string(raw):
        errors.append(ImportIssue(
            code='formula_not_allowed', severity='error', field='area_usage_sqm',
            detail='Spreadsheet formulas are not allowed.',
        ))
        return None
    val = _parse_decimal_number(raw)
    if val is None or val <= 0:
        errors.append(ImportIssue(
            code='invalid_area', severity='error', field='area_usage_sqm',
            detail='Area must be a positive number.',
        ))
        return None
    # There is no fixed upper size (#2593); only what the column stores is refused here.
    area = round_area(val, 2) if val <= AREA_USAGE_COLUMN_MAX else None
    if area is None or area > AREA_USAGE_COLUMN_MAX:
        errors.append(ImportIssue(
            code='area_too_large', severity='error', field='area_usage_sqm',
            detail='Area is too large to be stored.',
        ))
        return None
    if area < MIN_AREA_USAGE_SQM:
        errors.append(ImportIssue.area_below_minimum('area_usage_sqm'))
        return None
    return area


def _parse_bed_share(raw: Any, errors: list[ImportIssue]) -> Decimal | None:
    if raw is None or raw == '':
        return None
    text = str(raw).strip() if not isinstance(raw, bool) else ''
    if isinstance(raw, str) and _is_formula_string(raw):
        errors.append(ImportIssue(
            code='formula_not_allowed', severity='error', field='bed_share',
            detail='Spreadsheet formulas are not allowed.',
        ))
        return None
    val = _parse_bed_share_value(raw, text)
    if val is None or val <= 0 or val > Decimal('1'):
        errors.append(ImportIssue(
            code='invalid_bed_share', severity='error', field='bed_share',
            detail='Bed share must be between 0 and 1 (or 0% and 100%).',
        ))
        return None
    return val


def _parse_bed_share_value(raw: Any, text: str) -> Decimal | None:
    if isinstance(raw, bool):
        return None
    if text.endswith('%'):
        pct = _parse_decimal_number(text[:-1])
        return pct / Decimal('100') if pct is not None else None
    frac = _FRACTION_RE.match(text)
    if frac:
        num, den = int(frac.group(1)), int(frac.group(2))
        return Decimal(num) / Decimal(den) if den > 0 else None
    return _parse_decimal_number(raw)


def _parse_cultivation_type(raw: Any, errors: list[ImportIssue]) -> str:
    if raw is None or raw == '':
        return ''
    text = str(raw).strip().lower()
    if not text:
        return ''
    if text in CULTIVATION_TYPES:
        return text
    errors.append(ImportIssue(
        code='invalid_cultivation_type', severity='error', field='cultivation_type',
        detail=f'Unknown cultivation type: {raw}', params={'value': str(raw)},
    ))
    return ''


def _parse_planning_type(raw: Any, errors: list[ImportIssue]) -> str:
    text = str(raw).strip().lower() if raw not in (None, '') else ''
    if not text or text in PLANNING_TYPES:
        return text
    errors.append(ImportIssue(
        code='invalid_planning_type', severity='error', field='planning_type',
        detail=f'Unknown planning type: {raw}', params={'value': str(raw)},
    ))
    return ''


def _source_meta(raw: dict[str, Any]) -> tuple[str | None, int | None]:
    sheet = raw.get('source_sheet')
    sheet_str = (
        str(sheet).strip()[:MAX_NAME_LENGTH]
        if isinstance(sheet, str) and sheet.strip() else None
    )
    row_raw = raw.get('source_row')
    row_int = (
        row_raw
        if isinstance(row_raw, int) and not isinstance(row_raw, bool) and row_raw > 0 else None
    )
    return sheet_str, row_int


def parse_plan_row(index: int, raw: Any) -> ParsedPlanRow:
    """Normalize one raw JSON row into a ParsedPlanRow with syntax-level errors."""
    if not isinstance(raw, dict):
        return ParsedPlanRow(
            index=index, season='', location='', parcel='', bed='', bed_id=None,
            crop='', variety='', crop_id=None, cultivation_type='',
            planned_planting_date=None, planned_harvest_start=None, planned_harvest_end=None,
            area_usage_sqm=None, bed_share=None, actual_planting_date=None,
            actual_sowing_date=None, actual_transplanting_date=None,
            actual_harvest_start=None, actual_harvest_end=None, notes='',
            errors=[ImportIssue(
                code='invalid_row', severity='error', detail='Row must be a JSON object.',
            )],
        )
    errors: list[ImportIssue] = []
    parcel_raw = raw.get('parcel') if raw.get('parcel') not in (None, '') else raw.get('field')
    source_sheet, source_row = _source_meta(raw)
    return ParsedPlanRow(
        index=index,
        season=_parse_text(raw.get('season'), 'season', MAX_NAME_LENGTH, errors),
        location=_parse_text(raw.get('location'), 'location', MAX_NAME_LENGTH, errors),
        parcel=_parse_text(parcel_raw, 'parcel', MAX_NAME_LENGTH, errors),
        bed=_parse_text(raw.get('bed'), 'bed', MAX_NAME_LENGTH, errors),
        bed_id=_parse_optional_int(raw.get('bed_id'), 'bed_id', errors),
        crop=_parse_text(raw.get('crop'), 'crop', MAX_NAME_LENGTH, errors),
        variety=_parse_text(raw.get('variety'), 'variety', MAX_NAME_LENGTH, errors),
        crop_id=_parse_optional_int(raw.get('crop_id'), 'crop_id', errors),
        cultivation_type=_parse_cultivation_type(raw.get('cultivation_type'), errors),
        planning_type=_parse_planning_type(raw.get('planning_type'), errors),
        growing_method=_parse_text(
            raw.get('growing_method'), 'growing_method', MAX_NAME_LENGTH, errors,
        ),
        planned_planting_date=_parse_date(
            raw.get('planned_planting_date'), 'planned_planting_date', errors,
        ),
        planned_harvest_start=_parse_date(
            raw.get('planned_harvest_start'), 'planned_harvest_start', errors,
        ),
        planned_harvest_end=_parse_date(
            raw.get('planned_harvest_end'), 'planned_harvest_end', errors,
        ),
        area_usage_sqm=_parse_area(raw.get('area_usage_sqm'), errors),
        bed_share=_parse_bed_share(raw.get('bed_share'), errors),
        actual_planting_date=_parse_date(
            raw.get('actual_planting_date'), 'actual_planting_date', errors,
        ),
        actual_sowing_date=_parse_date(
            raw.get('actual_sowing_date'), 'actual_sowing_date', errors,
        ),
        actual_transplanting_date=_parse_date(
            raw.get('actual_transplanting_date'), 'actual_transplanting_date', errors,
        ),
        actual_harvest_start=_parse_date(
            raw.get('actual_harvest_start'), 'actual_harvest_start', errors,
        ),
        actual_harvest_end=_parse_date(
            raw.get('actual_harvest_end'), 'actual_harvest_end', errors,
        ),
        notes=_parse_text(raw.get('notes'), 'notes', MAX_TEXT_LENGTH, errors),
        source_sheet=source_sheet,
        source_row=source_row,
        errors=errors,
    )
