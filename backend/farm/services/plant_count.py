"""Plant count of a planting plan from its positions, explicit rows or area.

One implementation for every consumer: the ``plants_count`` column of the
planting-plans API, seed and young-plant demand
(``farm.services.young_plant_demand``) and the yield calendar. Inherited Sorte
spacing is resolved through the general Kultur, like everywhere else.

A plan has one representation (#961): individual plants count exactly; a plan
with explicit rows counts ``rows × floor(row length / in-row spacing)``, each
plant taking one in-row spacing with half of it at each end of the row; every
other plan estimates from its area and the crop's plants per m². A plan's
growing method's spacing comes before the crop's (#2912).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from typing import Literal

from farm.measurements import LENGTH_PLACES, inch_spacing_area, trim_measurement
from farm.models import PlantingPlan
from farm.services.crop_inheritance import GeneralCropIndex
from farm.services.growing_methods import resolve_plan_crop_field, resolve_plan_plants_per_m2

PLANT_COUNT_BLOCKER_MISSING_AREA = 'missing_area'
PLANT_COUNT_BLOCKER_MISSING_PLANT_SPACING = 'missing_plant_spacing'
PLANT_COUNT_BLOCKER_MISSING_ROW_LENGTH = 'missing_row_length'

PLANT_COUNT_METHOD_INDIVIDUAL = 'individual'
PLANT_COUNT_METHOD_ROWS = 'rows'
PLANT_COUNT_METHOD_AREA = 'area'

_MIN_IN_ROW_SPACING_M = Decimal('0.001')
_ROW_TOLERANCE = Decimal('1e-9')
_SPAN_TOLERANCE = Decimal('1e-8')

RowDirection = Literal['along_length', 'across_width']


@dataclass(frozen=True)
class PlantCountResult:
    """A plan's plant count, or the reasons it cannot be computed."""

    count: int | None
    blockers: tuple[str, ...] = ()


def plant_count_method(plan: PlantingPlan) -> str:
    """The representation that decides a plan's quantity, whatever the view."""
    if plan.is_individual:
        return PLANT_COUNT_METHOD_INDIVIDUAL
    return PLANT_COUNT_METHOD_ROWS if plan.row_count else PLANT_COUNT_METHOD_AREA


def effective_in_row_spacing_m(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """The plan's own in-row spacing, else its growing method's, else the crop's effective one."""
    if plan.in_row_spacing_m:
        return Decimal(str(plan.in_row_spacing_m))
    value = resolve_plan_crop_field(plan, 'distance_within_row_m', general_crop_index)
    return Decimal(str(value)) if value else None


def effective_row_spacing_m(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """The plan's own distance between rows, else its growing method's, else the crop's."""
    if plan.row_spacing_m:
        return Decimal(str(plan.row_spacing_m))
    value = resolve_plan_crop_field(plan, 'row_spacing_m', general_crop_index)
    return Decimal(str(value)) if value else None


def _layout_plant_limit(plan: PlantingPlan) -> int | None:
    limit = (plan.layout or {}).get('plant_limit')
    return limit if isinstance(limit, int) and limit > 0 else None


def planned_row_metres(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """Planned row length in total for a plan with explicit rows, else None."""
    if plant_count_method(plan) != PLANT_COUNT_METHOD_ROWS or not plan.row_length_m:
        return None
    length = Decimal(plan.row_count) * Decimal(str(plan.row_length_m))
    limit = _layout_plant_limit(plan)
    if limit is None:
        return length
    spacing = effective_in_row_spacing_m(plan, general_crop_index)
    return min(length, limit * spacing) if spacing is not None else length


def plants_in_rows(row_count: int, row_length_m: Decimal, in_row_spacing_m: Decimal) -> int:
    """Whole plants in equal rows; each takes one in-row spacing, half of it at each end.

    The frontend twin (``planting-plans/explicitRows.ts``) is pinned to this by
    ``tests/fixtures/explicit_rows.json``.
    """
    # A tiny tolerance keeps 5 m at 0.25 m spacing at exactly 20 plants per row.
    return row_count * math.floor(row_length_m / in_row_spacing_m + _ROW_TOLERANCE)


def plants_in_fullest_row(plant_count: int, row_count: int) -> int:
    """Plants in the fullest row when ``plant_count`` is spread across ``row_count`` rows."""
    return (plant_count + row_count - 1) // row_count


def row_length_for_plant_count(
    plant_count: int, row_count: int, in_row_spacing_m: Decimal,
) -> Decimal:
    """Row length in metres holding ``plant_count`` across ``row_count`` rows.

    Uses ``in_row_spacing_m`` and is pinned to ``planting-plans/explicitRows.ts``
    by ``tests/fixtures/explicit_rows.json`` (#3407).
    """
    length = Decimal(plants_in_fullest_row(plant_count, row_count)) * in_row_spacing_m
    return trim_measurement(length.quantize(Decimal(1).scaleb(-LENGTH_PLACES)), 3)


def in_row_spacing_for_plant_count(
    plant_count: int,
    row_count: int,
    row_length_m: Decimal,
    step_m: Decimal = _MIN_IN_ROW_SPACING_M,
) -> Decimal | None:
    """Largest spacing (multiple of ``step_m``) that fits ``plant_count`` in ``row_count`` rows.

    Rounded down so every plant fits on ``row_length_m``; returns None below the minimum 1 mm.
    Pinned to ``planting-plans/explicitRows.ts`` by ``tests/fixtures/explicit_rows.json`` (#3407).
    """
    if plant_count <= 0 or row_count <= 0 or row_length_m <= 0 or step_m <= 0:
        return None
    per_row = plants_in_fullest_row(plant_count, row_count)
    steps = int(
        ((row_length_m / Decimal(per_row)) / step_m + _ROW_TOLERANCE).to_integral_value(
            rounding=ROUND_FLOOR,
        )
    )
    if steps < 1:
        return None
    spacing = (Decimal(steps) * step_m).quantize(Decimal(1).scaleb(-LENGTH_PLACES))
    if spacing < _MIN_IN_ROW_SPACING_M:
        return None
    return trim_measurement(spacing, 3)


@dataclass(frozen=True)
class RowsBed:
    """The measured bed that numeric rows stand on: sides in m, recorded area in m²."""

    length_m: Decimal
    width_m: Decimal
    area_sqm: Decimal


def infer_row_direction(
    row_count: int, row_length_m: Decimal, row_spacing_m: Decimal, bed: RowsBed,
) -> RowDirection:
    """The bed side numeric rows run along: the only one they fit, else the likelier one."""
    span = row_count * row_spacing_m
    fits_along = (row_length_m <= bed.length_m + _SPAN_TOLERANCE
                  and span <= bed.width_m + _SPAN_TOLERANCE)
    fits_across = (row_length_m <= bed.width_m + _SPAN_TOLERANCE
                   and span <= bed.length_m + _SPAN_TOLERANCE)
    if fits_along != fits_across:
        return 'along_length' if fits_along else 'across_width'
    if row_length_m == bed.width_m != bed.length_m or bed.width_m > bed.length_m:
        return 'across_width'
    return 'along_length'


def rows_span_m(
    row_count: int, row_spacing_m: Decimal, bed: RowsBed, direction: RowDirection,
) -> Decimal:
    """The bed side numeric rows take up across their direction.

    A strip beside the rows that is narrower than one row spacing belongs to them.
    """
    span = row_count * row_spacing_m
    side = bed.width_m if direction == 'along_length' else bed.length_m
    return side if side - span < row_spacing_m - _SPAN_TOLERANCE else span


def rows_area_sqm(
    row_count: int, row_length_m: Decimal, row_spacing_m: Decimal, bed: RowsBed,
    direction: RowDirection | None = None,
) -> Decimal:
    """Occupied area in m² of numeric rows (#3177), never more than the recorded bed area.

    Rounded to 0.01 m², or exact when both sides are measured in inches. The
    frontend twin (``planting-plans/explicitRows.ts``) is pinned to this by
    ``tests/fixtures/explicit_rows.json``.
    """
    direction = direction or infer_row_direction(row_count, row_length_m, row_spacing_m, bed)
    span = rows_span_m(row_count, row_spacing_m, bed, direction)
    area = inch_spacing_area(Decimal(1), float(span), float(row_length_m))
    if area is None:
        area = (span * row_length_m).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    return trim_measurement(min(area, bed.area_sqm), 2)


def _row_plant_count(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None,
) -> PlantCountResult:
    if not plan.layout and plan.row_plant_count is not None:
        return PlantCountResult(count=plan.row_plant_count)
    blockers: list[str] = []
    if not plan.row_length_m:
        blockers.append(PLANT_COUNT_BLOCKER_MISSING_ROW_LENGTH)
    spacing = effective_in_row_spacing_m(plan, general_crop_index)
    if not spacing or spacing <= 0:
        blockers.append(PLANT_COUNT_BLOCKER_MISSING_PLANT_SPACING)
    if blockers:
        return PlantCountResult(count=None, blockers=tuple(blockers))
    count = plants_in_rows(plan.row_count, Decimal(str(plan.row_length_m)), spacing)
    limit = _layout_plant_limit(plan)
    return PlantCountResult(count=min(count, limit) if limit is not None else count)


def area_for_plant_count(
    plan: PlantingPlan, plant_count: Decimal, general_crop_index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """The area in m² ``plant_count`` plants occupy at the plan's spacing; None without spacing.

    Rounded to 0.01 m², or exact for spacings measured in inches: 900 plants at
    10 × 4 in fill 250 ft² and must fit a bed of that size. The frontend twin
    (``planting-plans/plantDensity.ts``) is pinned to this by
    ``tests/fixtures/plan_method_change.json``.
    """
    plants_per_m2 = resolve_plan_plants_per_m2(plan, general_crop_index)
    if not plants_per_m2 or plants_per_m2 <= 0:
        return None
    exact = inch_spacing_area(
        plant_count,
        resolve_plan_crop_field(plan, 'row_spacing_m', general_crop_index),
        resolve_plan_crop_field(plan, 'distance_within_row_m', general_crop_index),
    )
    if exact is not None:
        return trim_measurement(exact, 2)
    return (plant_count / plants_per_m2).quantize(Decimal('0.01'))


def area_estimate_plant_count(
    plan: PlantingPlan,
    general_crop_index: GeneralCropIndex | None = None,
) -> PlantCountResult:
    """The geometric estimate, including for comparison with explicit rows."""
    return _area_plant_count(plan, general_crop_index, entered_count=None)


def _area_plant_count(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None, entered_count: int | None,
) -> PlantCountResult:
    blockers: list[str] = []
    area = Decimal(str(plan.area_usage_sqm)) if plan.area_usage_sqm else Decimal('0')
    if not area.is_finite() or area <= 0:
        blockers.append(PLANT_COUNT_BLOCKER_MISSING_AREA)
    plants_per_m2 = resolve_plan_plants_per_m2(plan, general_crop_index)
    if not plants_per_m2 or plants_per_m2 <= 0:
        blockers.append(PLANT_COUNT_BLOCKER_MISSING_PLANT_SPACING)
    if blockers:
        return PlantCountResult(count=None, blockers=tuple(blockers))
    # Several whole counts can occupy the same footprint rounded to 0.01 m².
    if entered_count and entered_count > 0:
        if area_for_plant_count(plan, Decimal(entered_count), general_crop_index) == area:
            return PlantCountResult(count=entered_count)
    estimate = (area * plants_per_m2).to_integral_value(rounding=ROUND_HALF_UP)
    return PlantCountResult(count=int(estimate))


def compute_plan_plant_count(
    plan: PlantingPlan,
    general_crop_index: GeneralCropIndex | None = None,
) -> PlantCountResult:
    """Read the exact individual total, count the explicit rows, or estimate from the area."""
    method = plant_count_method(plan)
    if method == PLANT_COUNT_METHOD_INDIVIDUAL:
        return PlantCountResult(count=plan.individual_total)
    if method == PLANT_COUNT_METHOD_ROWS:
        return _row_plant_count(plan, general_crop_index)
    return _area_plant_count(plan, general_crop_index, entered_count=plan.quantity)


def planting_plan_display_count(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None = None,
) -> int | None:
    """The editor and seed demand also support older area plans with only a quantity."""
    count = compute_plan_plant_count(plan, general_crop_index).count
    if count is None and plant_count_method(plan) == PLANT_COUNT_METHOD_AREA:
        return plan.quantity if (plan.quantity or 0) > 0 else None
    return count
