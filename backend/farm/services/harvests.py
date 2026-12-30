"""Harvest suggestions and unit-safe quantities for records and planting plans."""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

from django.db.models import Q
from django.db.models.query import QuerySet

from farm.models import Crop, PlantingPlan, Season
from farm.models.harvests import MIN_HARVEST_QUANTITY, HarvestConversionSource, HarvestUnit
from farm.services.crop_inheritance import GeneralCropIndex, get_general_crop, resolve_crop_field
from farm.services.public_crops import effective_library_pinned_fields
from farm.services.seasonal_harvest import (
    RecurringHarvestSchedule,
    recurring_harvest_schedule,
    recurring_plan_visible_in_season,
)
from farm.services.yield_calendar import compute_plan_expected_yield, forecast_yield_for_projection

REFERENCE_WEIGHT_FIELDS = {
    HarvestUnit.PIECE: "average_harvest_piece_weight_g",
    HarvestUnit.BUNCH: "average_harvest_bunch_weight_g",
}
GRAMS_PER_KILOGRAM = Decimal(1000)
DISPLAY_PRECISION = Decimal("0.000001")


def divide_by_plant_count(
    total: Decimal, counts: list[int], step: Decimal = MIN_HARVEST_QUANTITY,
) -> list[Decimal]:
    """Split a recorded quantity in proportion to plant counts, conserving the exact sum.

    Shares are truncated to the stored precision and the remaining steps go to the
    largest remainders, earlier groups first on ties (5 kg over 2 and 1 plants gives
    3.333 and 1.667). A total recorded with finer places is split at its own precision.
    """
    plants = sum(counts)
    if plants <= 0 or any(count < 0 for count in counts):
        raise ValueError('Plant counts must be non-negative and include at least one plant.')
    step = min(step, Decimal(1).scaleb(int(total.as_tuple().exponent)))
    units = int((total / step).to_integral_value())
    exact = [Decimal(units) * count / plants for count in counts]
    shares = [int(value.to_integral_value(rounding=ROUND_DOWN)) for value in exact]
    order = sorted(range(len(counts)), key=lambda index: (shares[index] - exact[index], index))
    for index in order[:units - sum(shares)]:
        shares[index] += 1
    return [step * share for share in shares]


def reference_weight(crop: Crop, unit: str) -> tuple[Decimal | None, str]:
    field_name = REFERENCE_WEIGHT_FIELDS.get(unit)
    if field_name is None:
        return None, ""
    owner = crop if getattr(crop, field_name) is not None else get_general_crop(crop)
    weight = getattr(owner, field_name, None)
    if weight is None or weight <= 0:
        return None, ""
    public = owner.source_public_crop or owner.derived_from_public_crop
    if (
        public is not None
        and getattr(public, field_name) == weight
        and field_name not in effective_library_pinned_fields(owner)
    ):
        return weight, HarvestConversionSource.LIBRARY
    return weight, HarvestConversionSource.CROP


def measured_weight_kg(quantity: Decimal, unit: str) -> Decimal | None:
    if unit == HarvestUnit.KILOGRAM:
        return quantity
    if unit == HarvestUnit.GRAM:
        return quantity / GRAMS_PER_KILOGRAM
    return None


def estimated_weight_kg(quantity: Decimal, grams_per_unit: Decimal | None) -> Decimal | None:
    return quantity * grams_per_unit / GRAMS_PER_KILOGRAM if grams_per_unit is not None else None


def harvest_number(value: Decimal | None) -> str | None:
    if value is None:
        return None
    return format(value.quantize(DISPLAY_PRECISION, rounding=ROUND_HALF_UP).normalize(), "f")


def eligible_harvest_plans(project_id: int, crop_id: int, day: date) -> QuerySet[PlantingPlan]:
    """Plans in the record's season or assigned to a growing area on its date."""
    plans = PlantingPlan.objects.filter(
        project_id=project_id, crop_id=crop_id, season__deleted_at__isnull=True,
    )
    return plans.alias(occupied_until=PlantingPlan.occupancy_end_expression()).filter(
        Q(season__start_date__lte=day, season__end_date__gte=day)
        | (PlantingPlan.assigned_growing_area()
           & Q(operational_start_date__lte=day, occupied_until__gte=day))
    )


def harvest_plan_sort_key(plan: PlantingPlan, day: date) -> tuple[int, int]:
    start = plan.harvest_date
    end = plan.harvest_end_date
    if start and end and start <= day <= end:
        return 0, plan.pk
    nearest = min(
        (abs((day - value).days) for value in (start, end) if value), default=date.max.toordinal()
    )
    return nearest, plan.pk


@dataclass
class HarvestTotals:
    quantities: dict[str, Decimal] = field(default_factory=lambda: defaultdict(Decimal))
    measured_kg: Decimal = Decimal(0)
    estimated_kg: Decimal = Decimal(0)
    has_measured: bool = False
    has_estimated: bool = False
    has_unconvertible: bool = False

    def add(self, quantity: Decimal, unit: str, grams_per_unit: Decimal | None) -> None:
        measured = measured_weight_kg(quantity, unit)
        if measured is not None:
            self.quantities[HarvestUnit.KILOGRAM] += measured
            self.measured_kg += measured
            self.has_measured = True
            return
        self.quantities[unit] += quantity
        estimated = estimated_weight_kg(quantity, grams_per_unit)
        if estimated is not None:
            self.estimated_kg += estimated
            self.has_estimated = True
        else:
            self.has_unconvertible = True

    def quantities_payload(self) -> list[dict[str, str | None]]:
        return [
            {"unit": unit, "quantity": harvest_number(self.quantities[unit])}
            for unit in (HarvestUnit.KILOGRAM, HarvestUnit.PIECE, HarvestUnit.BUNCH)
            if unit in self.quantities
        ]

    def weight_payload(self) -> dict[str, str | bool | None]:
        return {
            "measured_kg": harvest_number(self.measured_kg) if self.has_measured else None,
            "estimated_kg": harvest_number(self.estimated_kg) if self.has_estimated else None,
            "has_unconvertible_quantity": self.has_unconvertible,
        }


def plan_harvest_totals(
    plan: PlantingPlan,
    totals: HarvestTotals,
    season: Season | None,
    crop_index: GeneralCropIndex,
    *,
    comparable_crop: bool = True,
) -> dict:
    """Compare recorded totals with the forecast for the same period."""
    forecast = _matching_plan_forecast(plan, season, crop_index) if comparable_crop else None
    convertible = bool(totals.quantities) and not totals.has_unconvertible
    actual = totals.measured_kg + totals.estimated_kg if convertible else None
    area = plan.area_usage_sqm
    return {
        "quantities": totals.quantities_payload(),
        **totals.weight_payload(),
        "forecast_kg": harvest_number(forecast),
        "actual_kg_per_sqm": harvest_number(actual / area) if actual is not None and area else None,
        "forecast_percentage": (
            harvest_number(actual / forecast * 100) if actual is not None and forecast else None
        ),
    }


def _matching_plan_forecast(
    plan: PlantingPlan, season: Season | None, crop_index: GeneralCropIndex,
) -> Decimal | None:
    schedule = recurring_harvest_schedule(plan, crop_index)
    if schedule is not None:
        if season is None:
            return None
        projections = schedule.project(season.start_date, season.end_date)
        expected = compute_plan_expected_yield(plan, crop_index).kilograms
        if expected is None or not projections:
            return None
        return sum(
            (forecast_yield_for_projection(expected, part) for part in projections), Decimal(0),
        )

    start, end = plan.harvest_date, plan.harvest_end_date
    if start is None or end is None or start >= end:
        return None
    if season is not None and (start < season.start_date or end > season.end_date):
        return None
    return compute_plan_expected_yield(plan, crop_index).kilograms


def _convert_expected_harvest_unit(
    crop: Crop, kilograms: Decimal, crop_index: GeneralCropIndex,
) -> tuple[Decimal, str]:
    default_unit = resolve_crop_field(crop, "default_harvest_unit", crop_index)
    if default_unit == HarvestUnit.GRAM:
        return kilograms * GRAMS_PER_KILOGRAM, str(HarvestUnit.GRAM)
    weight_field = REFERENCE_WEIGHT_FIELDS.get(default_unit)
    if weight_field is not None:
        raw_weight = resolve_crop_field(crop, weight_field, crop_index)
        avg_weight_g = Decimal(str(raw_weight)) if raw_weight is not None else None
        if avg_weight_g is not None and avg_weight_g.is_finite() and avg_weight_g > 0:
            count = (kilograms * GRAMS_PER_KILOGRAM / avg_weight_g).to_integral_value(
                rounding=ROUND_HALF_UP,
            )
            return count, str(default_unit)
    return kilograms, str(HarvestUnit.KILOGRAM)


def _empty_expected_harvest(blockers: tuple[str, ...]) -> dict:
    return {
        "quantity": None,
        "unit": None,
        "kilograms": None,
        "blockers": list(blockers),
    }


def expected_harvest_payload(
    plan: PlantingPlan,
    season: Season | None,
    crop_index: GeneralCropIndex,
    *,
    schedule: RecurringHarvestSchedule | None = None,
) -> dict | None:
    """Return a plan's expected harvest in its crop's effective default harvest unit.

    Non-perennials (and perennials without a recurring harvest window) return the
    whole planting's forecast even without harvest dates. Recurring perennials
    use the same active-season projection as the Yield overview.
    """
    expected = compute_plan_expected_yield(plan, crop_index)
    active_schedule = (
        schedule if schedule is not None else recurring_harvest_schedule(plan, crop_index)
    )
    if active_schedule is not None:
        target_season = season or plan.season
        if target_season is None:
            return _empty_expected_harvest(expected.blockers + ("missing_harvest_period",))
        if not recurring_plan_visible_in_season(plan, target_season, active_schedule):
            return None
        projections = active_schedule.project(target_season.start_date, target_season.end_date)
        if not projections:
            return _empty_expected_harvest(expected.blockers + ("missing_harvest_period",))
        if expected.kilograms is None:
            return _empty_expected_harvest(expected.blockers)
        kilograms = sum(
            (forecast_yield_for_projection(expected.kilograms, part) for part in projections),
            Decimal(0),
        )
    else:
        if expected.kilograms is None:
            return _empty_expected_harvest(expected.blockers)
        kilograms = expected.kilograms

    quantity, unit = _convert_expected_harvest_unit(plan.crop, kilograms, crop_index)
    return {
        "quantity": harvest_number(quantity),
        "unit": unit,
        "kilograms": harvest_number(kilograms),
        "blockers": [],
    }
