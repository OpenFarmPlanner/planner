"""How planting plans follow their bed when it gets shorter (#3357).

The one rule for every change that shortens a bed. It only calculates; the
caller checks, asks the user and saves. Within the checked period:

1. Numeric rows that no longer fit the new length are shortened: rows along the
   bed get the new length, of rows across the bed the last ones are dropped.
   The occupied area follows the rows.
2. If the plans still exceed the bed on some day, every plan that firmly
   occupies the bed on such a day keeps its share of the bed.

All other plans stay as they are. Shares are rounded down, so plans that filled
the bed fit again. Design: docs/growing-area-geometry-history.md.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from copy import copy
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from fractions import Fraction

from farm.measurements import (
    area_at_most,
    foot_grid_area,
    is_inch_length,
    length_at_most,
    trim_measurement,
)
from farm.models import PlantingPlan
from farm.services.bed_capacity import ZERO_AREA, SuccessionRule, planned_occupancies
from farm.services.crop_inheritance import GeneralCropIndex
from farm.services.growing_area_geometry import GeometryFacts
from farm.services.plant_count import (
    RowDirection,
    RowsBed,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
    infer_row_direction,
    plants_in_rows,
    rows_area_sqm,
    rows_span_m,
)

SHORTENED_FIELDS = (
    'area_usage_sqm', 'quantity', 'row_count', 'row_length_m', 'row_plant_count',
    'row_area_is_explicit',
)
_LENGTH_TOLERANCE = Fraction(1, 10 ** 8)
_AREA_TOLERANCE = Decimal('1e-9')


class PlanCannotBeShortened(Exception):
    """A plan that would have to change cannot follow the bed."""


@dataclass(frozen=True)
class ShortenedPlan:
    """A stored plan and an unsaved copy with its new values."""

    before: PlantingPlan
    after: PlantingPlan


@dataclass(frozen=True)
class BedShortening:
    """A bed's measurements before and after; only the length differs."""

    previous: RowsBed
    proposed: RowsBed
    previous_capacity_sqm: Decimal
    capacity_sqm: Decimal

    @classmethod
    def between(cls, previous: GeometryFacts, proposed: GeometryFacts) -> BedShortening | None:
        """The shortening between two recorded facts, or None for any other change."""
        sides = (previous.length_m, previous.width_m, proposed.length_m, proposed.width_m)
        if (
            not all(sides) or previous.area_sqm is None or proposed.area_sqm is None
            or proposed.width_m != previous.width_m or proposed.parent_id != previous.parent_id
            or proposed.length_m >= previous.length_m
        ):
            return None
        return cls(
            _rows_bed(previous), _rows_bed(proposed),
            previous.capacity_area_sqm, proposed.capacity_area_sqm,
        )

    @property
    def length_ratio(self) -> Fraction:
        return Fraction(self.proposed.length_m) / Fraction(self.previous.length_m)

    @property
    def in_feet(self) -> bool:
        """Whether the new bed is measured in feet, so areas keep the 0.01 ft² grid."""
        bed = self.proposed
        return foot_grid_area(float(bed.length_m), float(bed.width_m)) is not None

    def share_of(self, area_sqm: Decimal) -> Decimal:
        """The same share of the shorter bed as ``area_sqm`` had of the longer one."""
        share = Fraction(area_sqm) * Fraction(self.capacity_sqm)
        return area_at_most(share / Fraction(self.previous_capacity_sqm), in_feet=self.in_feet)


def _rows_bed(facts: GeometryFacts) -> RowsBed:
    return RowsBed(Decimal(str(facts.length_m)), Decimal(str(facts.width_m)), facts.area_sqm)


def shorten_plans(
    plans: Sequence[PlantingPlan], bed: BedShortening, *, rule: SuccessionRule,
    start: date | None, end: date | None, index: GeneralCropIndex,
) -> list[ShortenedPlan]:
    """The plans that have to change with the bed, in the given order.

    ``plans`` are the bed's dated plans without individual plants, annotated
    with ``occupied_until``. Raises ``PlanCannotBeShortened`` when one of them
    would have to change but cannot, such as a plan placed in Graphic.
    """
    stored = {plan.pk: plan for plan in plans}
    current = dict(stored)
    for plan in plans:
        if not plan.layout and plan.row_count and plan.row_length_m:
            current[plan.pk] = _with_fitting_rows(plan, bed, index)
    for plan_id in _overbooked_plan_ids(
        list(current.values()), bed.capacity_sqm, rule=rule, start=start, end=end,
    ):
        current[plan_id] = _with_kept_share(stored[plan_id], bed, index)
    return [
        ShortenedPlan(plan, current[plan.pk]) for plan in plans if current[plan.pk] is not plan
    ]


def _overbooked_plan_ids(
    plans: list[PlantingPlan], limit: Decimal, *, rule: SuccessionRule,
    start: date | None, end: date | None,
) -> set[int]:
    """Plans that firmly occupy the bed on a day on which it is too small."""
    occupancies = planned_occupancies(
        [plan for plan in plans if plan.area_usage_sqm is not None], rule,
    )
    days = {item.start for item in occupancies
            if (start is None or start <= item.start) and (end is None or item.start <= end)}
    if start is not None:
        days.add(start)
    overbooked: set[int] = set()
    for day in days:
        present = [item for item in occupancies if item.firmly_covers(day)]
        if sum((item.area_sqm for item in present), ZERO_AREA) > limit:
            overbooked.update(item.plan_id for item in present)
    return overbooked


@dataclass(frozen=True)
class _Rows:
    """The numeric rows of a plan on the bed before the change."""

    count: int
    length_m: Decimal
    spacing_m: Decimal | None
    direction: RowDirection

    @classmethod
    def of(cls, plan: PlantingPlan, bed: RowsBed, index: GeneralCropIndex) -> _Rows:
        spacing = effective_row_spacing_m(plan, index)
        direction: RowDirection = 'along_length'
        if spacing:
            direction = infer_row_direction(plan.row_count, plan.row_length_m, spacing, bed)
        return cls(plan.row_count, plan.row_length_m, spacing, direction)

    @property
    def is_across(self) -> bool:
        return self.direction == 'across_width'


def _with_fitting_rows(
    plan: PlantingPlan, bed: BedShortening, index: GeneralCropIndex,
) -> PlantingPlan:
    rows = _Rows.of(plan, bed.previous, index)
    side = Fraction(bed.proposed.length_m)
    if rows.is_across:
        if rows.count * Fraction(rows.spacing_m) <= side + _LENGTH_TOLERANCE:
            return plan
        return _with_rows(plan, bed, rows, index, count=_rows_within(side, rows))
    if Fraction(rows.length_m) <= side + _LENGTH_TOLERANCE:
        return plan
    return _with_rows(plan, bed, rows, index, length_m=_bed_length(bed))


def _with_kept_share(
    plan: PlantingPlan, bed: BedShortening, index: GeneralCropIndex,
) -> PlantingPlan:
    if plan.layout:
        raise PlanCannotBeShortened
    share = bed.share_of(plan.area_usage_sqm)
    if not plan.row_count or not plan.row_length_m:
        return _with_values(plan, area_usage_sqm=share)
    rows = _Rows.of(plan, bed.previous, index)
    if rows.is_across:
        span = Fraction(rows_span_m(rows.count, rows.spacing_m, bed.previous, rows.direction))
        count = min(rows.count, _rows_within(span * bed.length_ratio, rows))
        return _with_rows(plan, bed, rows, index, count=count, limit=share)
    length = Fraction(rows.length_m) * bed.length_ratio
    if length >= Fraction(bed.proposed.length_m):
        length_m = _bed_length(bed)
    else:
        length_m = length_at_most(length, in_feet=(
            is_inch_length(rows.length_m) and is_inch_length(bed.proposed.length_m)
        ))
    return _with_rows(plan, bed, rows, index, length_m=length_m, limit=share)


def _bed_length(bed: BedShortening) -> Decimal:
    return trim_measurement(bed.proposed.length_m, 3)


def _rows_within(span_m: Fraction, rows: _Rows) -> int:
    return math.floor((span_m + _LENGTH_TOLERANCE) / Fraction(rows.spacing_m))


def _with_rows(
    plan: PlantingPlan, bed: BedShortening, rows: _Rows, index: GeneralCropIndex, *,
    count: int | None = None, length_m: Decimal | None = None, limit: Decimal | None = None,
) -> PlantingPlan:
    """The plan with fewer or shorter rows; its area and plant count follow them."""
    count = rows.count if count is None else count
    length_m = rows.length_m if length_m is None else length_m
    if count < 1 or length_m <= 0:
        raise PlanCannotBeShortened
    values: dict[str, object] = {'row_count': count, 'row_length_m': length_m}
    if plan.area_usage_sqm is not None:
        area, follows_rows = _area_of_rows(plan, bed, rows, count, length_m)
        if limit is not None and limit < area:
            # The rows alone would round up past the bed: the smaller area is accepted on purpose.
            values['row_area_is_explicit'] = plan.row_area_is_explicit or follows_rows
            area = limit
        values['area_usage_sqm'] = area
    in_row_spacing = effective_in_row_spacing_m(plan, index)
    if in_row_spacing:
        plants = plants_in_rows(count, length_m, in_row_spacing)
        if plants < 1:
            raise PlanCannotBeShortened
        if plan.row_plant_count is not None:
            values['row_plant_count'] = min(plan.row_plant_count, plants)
    return _with_values(plan, **values)


def _area_of_rows(
    plan: PlantingPlan, bed: BedShortening, rows: _Rows, count: int, length_m: Decimal,
) -> tuple[Decimal, bool]:
    """The area of the new rows, and whether the plan's area follows its rows.

    An area entered on purpose (#3355) shrinks in proportion to the rows instead.
    """
    if rows.spacing_m and not plan.row_area_is_explicit:
        expected = rows_area_sqm(rows.count, rows.length_m, rows.spacing_m, bed.previous,
                                 rows.direction)
        if abs(expected - plan.area_usage_sqm) <= _AREA_TOLERANCE:
            area = rows_area_sqm(count, length_m, rows.spacing_m, bed.proposed, rows.direction)
            return min(area, plan.area_usage_sqm), True
    ratio = Fraction(count, rows.count) * Fraction(length_m) / Fraction(rows.length_m)
    return area_at_most(Fraction(plan.area_usage_sqm) * ratio, in_feet=bed.in_feet), False


def _with_values(plan: PlantingPlan, **values: object) -> PlantingPlan:
    changed = copy(plan)
    for name, value in values.items():
        setattr(changed, name, value)
    if changed.area_usage_sqm is not None and changed.area_usage_sqm <= 0:
        raise PlanCannotBeShortened
    if changed.area_usage_sqm != plan.area_usage_sqm:
        # As in the plan editor: an entered plant count belongs to the entered area.
        changed.quantity = None
    return changed
