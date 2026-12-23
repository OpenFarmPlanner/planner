"""Growing methods in the crops page's spreadsheet and JSON import (#2912).

A row states methods under ``growing_methods``: a list of items in the API form
of :class:`farm.crops.serializers.growing_methods.GrowingMethodSerializer`
(centimetres, ``timing_windows``). A spreadsheet's method row may instead give
its windows as text cells under the crop's window column keys
(``direct_sowing_windows`` …), parsed like the crop's cells.

Items match the crop's methods by name (trimmed, inner spaces collapsed,
ignoring case); two items of one row with the same name are refused. A matching
method is updated in place, so its plans keep it; the item's keys replace its
values and the others stay, like the crop columns. An item without a match
becomes a new method after the crop's; without a cultivation type it gets the
crop's default, like a method added in the crop form. A method the row does not name stays:
the exchange adds and updates methods, it never removes or reorders them. Ids
in a file are never used; they belong to another project or an older state.

Details: ``docs/growing-methods.md`` and ``docs/crop-spreadsheet-import.md``.
"""

from __future__ import annotations

from typing import Any

from rest_framework.exceptions import ErrorDetail, ValidationError

from farm.crops.serializers.growing_methods import growing_method_representation
from farm.models import Crop, CropGrowingMethod
from farm.services.growing_methods import (
    METHOD_WINDOW_KINDS,
    PRE_CULTIVATION,
    growing_method_name_key,
)
from farm.services.timing_windows import (
    TIMING_WINDOW_KINDS,
    TimingWindow,
    load_method_timing_window_index,
    sort_windows,
)

from .timing_windows import PARSE_ERROR_MESSAGES, TimingWindowParseError, parse_timing_window_cell

GROWING_METHODS_KEY = 'growing_methods'
METHOD_WINDOW_COLUMNS: dict[str, str] = {f'{kind}_windows': kind for kind in TIMING_WINDOW_KINDS}
_METHOD_VALUE_FIELDS = (
    'cultivation_type', 'growth_duration_days', 'harvest_duration_days',
    'propagation_duration_days', 'row_spacing_cm', 'distance_within_row_cm',
)


_OWN_METHODS_ATTR = '_import_own_growing_methods'


def _own_methods(crop: Crop | None) -> list[dict[str, Any]]:
    """The crop's own methods in the API form, in their order.

    Loaded once per matched crop instance: a row's merge and its preview diff
    read the same stored state, and each row matches a fresh instance.
    """
    if crop is None or crop.pk is None:
        return []
    cached = getattr(crop, _OWN_METHODS_ATTR, None)
    if cached is None:
        methods = list(CropGrowingMethod.objects.filter(crop=crop))
        windows = load_method_timing_window_index(method_ids=[method.pk for method in methods])
        cached = [
            growing_method_representation(method, windows.get(method.pk, []))
            for method in methods
        ]
        setattr(crop, _OWN_METHODS_ATTR, cached)
    return [dict(method) for method in cached]


def _default_cultivation_type(crop_data: dict, existing_crop: Crop | None) -> str:
    """The crop's default cultivation type among those a method can use, as the form picks it."""
    types = crop_data.get('cultivation_types') if 'cultivation_types' in crop_data else (
        existing_crop.cultivation_types if existing_crop else None
    )
    offered = (
        [kind for kind in types if kind in METHOD_WINDOW_KINDS] if isinstance(types, list) else []
    )
    preferred = crop_data.get('cultivation_type') if 'cultivation_type' in crop_data else (
        existing_crop.cultivation_type if existing_crop else None
    )
    if preferred in (offered or METHOD_WINDOW_KINDS):
        return preferred
    return offered[0] if offered else PRE_CULTIVATION


def _duplicate_name_error(name: str) -> ValidationError:
    return ValidationError({GROWING_METHODS_KEY: [ErrorDetail(
        f'The growing method "{name}" is listed twice in this row.',
        code='growing_method_name_duplicate',
    )]})


def _parse_window_cells(
    item: dict[str, Any], position: int,
) -> tuple[dict[str, list[TimingWindow]], list[dict[str, Any]]]:
    """Take the item's window text cells off it.

    Returns the parsed windows per kind and one issue per rejected cell.
    """
    cells = {key: item.pop(key) for key in METHOD_WINDOW_COLUMNS if key in item}
    parsed: dict[str, list[TimingWindow]] = {}
    issues: list[dict[str, Any]] = []
    for column, value in cells.items():
        if value is None or not str(value).strip():
            continue
        try:
            parsed[METHOD_WINDOW_COLUMNS[column]] = parse_timing_window_cell(
                METHOD_WINDOW_COLUMNS[column], value,
            )
        except TimingWindowParseError as error:
            issues.append({
                'field': f'{GROWING_METHODS_KEY}.{position}.{column}',
                'method': str(item.get('name') or ''),
                'value': error.value,
                'code': error.code,
                'message': PARSE_ERROR_MESSAGES[error.code],
            })
    return parsed, issues


def _window_dicts(windows: Any) -> list[dict[str, Any]]:
    return [window for window in windows or [] if isinstance(window, dict)]


def _merged_windows(
    base: list[dict[str, Any]], parsed: dict[str, list[TimingWindow]],
) -> list[dict[str, Any]]:
    """Replace the windows of each parsed kind; other kinds keep ``base``."""
    kept = [TimingWindow.from_dict(window) for window in base if window.get('kind') not in parsed]
    added = [window for windows in parsed.values() for window in windows]
    return [window.as_dict() for window in sort_windows(kept + added)]


def _merged_item(
    item: dict[str, Any], existing: dict[str, Any] | None, position: int,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """The item laid over the existing method (or alone), with its window cells applied."""
    item = {key: value for key, value in item.items() if key != 'id'}
    if item.get('cultivation_type') in (None, ''):
        item.pop('cultivation_type', None)  # An empty cell keeps the value, like the crop's.
    parsed, issues = _parse_window_cells(item, position)
    merged = {**(existing or {}), **item}
    if parsed:
        source = item if 'timing_windows' in item else (existing or {})
        base = source.get('timing_windows')
        try:
            merged['timing_windows'] = _merged_windows(_window_dicts(base), parsed)
        except (KeyError, TypeError, ValueError):
            pass  # A malformed JSON window: the serializer reports it.
    return merged, issues


def apply_growing_method_cells(crop_data: dict, existing_crop: Crop | None) -> list[dict[str, Any]]:
    """Turn the row's ``growing_methods`` into the crop's whole new list; return window issues.

    The crop's methods come first, in their order, updated by the items of the
    same name; new items follow in file order. Anything malformed is left to
    the serializer, which reports it as the row's validation error; two items
    with the same name raise ``growing_method_name_duplicate`` here, since
    merging them would silently keep only the last.
    """
    items = crop_data.get(GROWING_METHODS_KEY)
    if not isinstance(items, list):
        crop_data.pop(GROWING_METHODS_KEY, None)
        return []
    current = _own_methods(existing_crop)
    position_by_name = {
        growing_method_name_key(method['name']): index for index, method in enumerate(current)
    }
    merged_list: list[Any] = list(current)
    issues: list[dict[str, Any]] = []
    named_in_row: set[str] = set()
    for position, item in enumerate(items):
        if not isinstance(item, dict):
            merged_list.append(item)
            continue
        name = growing_method_name_key(item.get('name'))
        if name and name in named_in_row:
            raise _duplicate_name_error(' '.join(str(item.get('name')).split()))
        if name:
            named_in_row.add(name)
        index = position_by_name.get(name) if name else None
        existing = merged_list[index] if index is not None else None
        merged, item_issues = _merged_item(item, existing, position)
        issues.extend(item_issues)
        if index is not None:
            merged_list[index] = merged
            continue
        merged.setdefault('cultivation_type', _default_cultivation_type(crop_data, existing_crop))
        if name:
            position_by_name[name] = len(merged_list)
        merged_list.append(merged)
    crop_data[GROWING_METHODS_KEY] = merged_list
    return issues


def _comparable(method: dict[str, Any]) -> dict[str, Any]:
    windows = [
        TimingWindow.from_dict(window).as_dict() for window in method.get('timing_windows') or []
    ]
    return {
        'name': ' '.join(str(method.get('name') or '').split()),
        **{field: method.get(field) for field in _METHOD_VALUE_FIELDS},
        'timing_windows': sorted(windows, key=repr),
    }


def growing_method_diff(existing_crop: Crop, import_data: dict) -> list[dict]:
    """One diff entry when the row's method list differs from the crop's."""
    items = import_data.get(GROWING_METHODS_KEY)
    if not isinstance(items, list):
        return []
    current = [_comparable(method) for method in _own_methods(existing_crop)]
    try:
        new = [_comparable(item) for item in items]
    except (AttributeError, KeyError, TypeError, ValueError):
        new = None  # The serializer reports the malformed item; the row changes anyway.
    if new is not None and _same_methods(current, new):
        return []
    return [{
        'field': GROWING_METHODS_KEY,
        'current': [method['name'] for method in current],
        'new': [method['name'] for method in new] if new is not None else items,
    }]


def _same_methods(current: list[dict[str, Any]], new: list[dict[str, Any]]) -> bool:
    if len(current) != len(new):
        return False
    return all(
        _values_match(before, after) for before, after in zip(current, new, strict=True)
    )


def _values_match(before: dict[str, Any], after: dict[str, Any]) -> bool:
    for key, value in before.items():
        other = after.get(key)
        if isinstance(value, int | float) and isinstance(other, int | float):
            if float(value) != float(other):
                return False
        elif value != other:
            return False
    return True
