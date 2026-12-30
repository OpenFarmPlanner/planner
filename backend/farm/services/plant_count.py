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
from decimal import ROUND_HALF_UP, Decimal

from farm.measurements import inch_spacing_area, trim_measurement
from farm.models import PlantingPlan
from farm.services.crop_inheritance import GeneralCropIndex
from farm.services.growing_methods import resolve_plan_crop_field, resolve_plan_plants_per_m2

PLANT_COUNT_BLOCKER_MISSING_AREA = 'missing_area'
PLANT_COUNT_BLOCKER_MISSING_PLANT_SPACING = 'missing_plant_spacing'
PLANT_COUNT_BLOCKER_MISSING_ROW_LENGTH = 'missing_row_length'

PLANT_COUNT_METHOD_INDIVIDUAL = 'individual'
PLANT_COUNT_METHOD_ROWS = 'rows'
PLANT_COUNT_METHOD_AREA = 'area'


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
    return row_count * math.floor(row_length_m / in_row_spacing_m + Decimal('1e-9'))


def _row_plant_count(
    plan: PlantingPlan, general_crop_index: GeneralCropIndex | None,
) -> PlantCountResult:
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
