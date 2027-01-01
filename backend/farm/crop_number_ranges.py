"""Value ranges of crop and library-entry numbers that every write path shares (#1252).

Longer durations overflow the plan date calculations; negative spacings and
yields have no meaning. Project crops, library-entry edits and the values a
library import, pull or sync copies into a project all apply them.
"""

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from farm.growth_durations import GROWTH_DURATION_ALIAS, GROWTH_DURATION_FIELDS

# Ten years: longer durations are typing errors, and plan dates must stay in range.
MAX_CROP_DURATION_DAYS = 3650
CROP_DURATION_FIELDS = (
    GROWTH_DURATION_ALIAS, *GROWTH_DURATION_FIELDS.values(),
    'harvest_duration_days', 'propagation_duration_days',
)
NON_NEGATIVE_CROP_FIELDS = ('expected_yield', 'distance_within_row_m', 'row_spacing_m')
CROP_NUMBER_RANGES: dict[str, dict[str, int]] = {
    **{
        name: {'min_value': 0, 'max_value': MAX_CROP_DURATION_DAYS}
        for name in CROP_DURATION_FIELDS
    },
    **{name: {'min_value': 0} for name in NON_NEGATIVE_CROP_FIELDS},
}


def crop_number_range_error(field: str, value: object) -> str | None:
    """The refusal for ``value`` in ``field``, or None when it is in range or unranged."""
    limits = CROP_NUMBER_RANGES.get(field)
    if limits is None or not isinstance(value, int | float | Decimal) or isinstance(value, bool):
        return None
    if value < limits['min_value']:
        return f"Ensure this value is greater than or equal to {limits['min_value']}."
    if 'max_value' in limits and value > limits['max_value']:
        return f"Ensure this value is less than or equal to {limits['max_value']}."
    return None


def crop_number_range_errors(
    values: Mapping[str, Any], stored: object | None = None,
) -> dict[str, str]:
    """Range refusals for ``values``; a value ``stored`` already holds still passes."""
    errors = {}
    for field, value in values.items():
        if stored is not None and getattr(stored, field, None) == value:
            continue
        if (message := crop_number_range_error(field, value)) is not None:
            errors[field] = message
    return errors
