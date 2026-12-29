"""Resolve and record harvest dates without changing forecasts or occupancy."""

from dataclasses import replace
from datetime import date

from django.core.exceptions import ValidationError
from django.db.models import QuerySet

from farm.models import PlantingPlan, Season
from farm.services.actual_dates import (
    FUTURE_ACTUAL_DATE_CODE,
    FUTURE_ACTUAL_DATE_MESSAGE,
    is_future_actual_date,
)
from farm.services.seasonal_harvest import (
    HarvestActualDates,
    HarvestActualOccurrencePayload,
    RecurringHarvestSchedule,
    actual_occurrence_year_for_date,
    historical_actual_occurrences,
    legacy_actual_occurrence_year,
    one_off_harvest_actuals,
    recorded_occurrence_dates,
    recurring_actual_occurrences,
    recurring_harvest_actuals,
)

HARVEST_DATE_FIELDS = ('actual_harvest_start_date', 'recorded_harvest_end_date')


def recorded_harvest_plan_ids(plans: QuerySet[PlantingPlan], season: Season) -> list[int]:
    """Find plans with a saved occurrence after their planned occupancy ended."""
    recorded = plans.filter(
        PlantingPlan.assigned_growing_area(), operational_start_date__lte=season.end_date,
        harvest_occurrence_actuals__has_key='occurrences',
    ).values_list('pk', 'harvest_occurrence_actuals').order_by()
    return [
        plan_id for plan_id, storage in recorded.iterator()
        if any(actual.intersects(season) for actual in recorded_occurrence_dates(storage).values())
    ]


def harvest_actual_occurrences(
    plan: PlantingPlan, season: Season, schedule: RecurringHarvestSchedule | None,
    planned: tuple[date | None, date | None],
) -> list[HarvestActualOccurrencePayload]:
    if schedule is not None:
        return recurring_actual_occurrences(plan, season, schedule)
    history = historical_actual_occurrences(plan, season)
    actual = unscoped_harvest_actuals(plan)
    planned_start, planned_end = planned
    planned_here = HarvestActualDates(planned_start, planned_end).intersects(season)
    if plan.season_id != season.pk and not (
        plan.growing_area_assigned and plan.operational_start_date
        and plan.operational_start_date <= season.end_date
        and (planned_here or actual.intersects(season))
    ):
        return history
    current: HarvestActualOccurrencePayload = {
        'year': None,
        'planned_start_date': planned_start if planned_here else None,
        'planned_end_date': planned_end if planned_here else None,
        'actual_start_date': actual.start_date,
        'actual_end_date': actual.end_date,
    }
    return [current, *history] if planned_here or actual else [*history, current]


def _legacy_dates_are_in_history(plan: PlantingPlan) -> bool:
    storage = plan.harvest_occurrence_actuals
    return str(storage.get('legacy_year')) in storage.get('occurrences', {})


def unscoped_harvest_actuals(plan: PlantingPlan) -> HarvestActualDates:
    if _legacy_dates_are_in_history(plan):
        return HarvestActualDates()
    return one_off_harvest_actuals(plan)


def detach_stored_legacy_dates(plan: PlantingPlan) -> bool:
    """Let a new one-off harvest use fields previously bound to saved history."""
    if not _legacy_dates_are_in_history(plan):
        return False
    plan.harvest_occurrence_actuals = {
        key: value for key, value in plan.harvest_occurrence_actuals.items() if key != 'legacy_year'
    }
    return True


def apply_legacy_harvest_patch(
    plan: PlantingPlan, schedule: RecurringHarvestSchedule, season: Season | None,
    fields: dict[str, date | None],
) -> bool:
    """Keep the old plan PATCH effective when its occurrence already has actuals."""
    storage = plan.harvest_occurrence_actuals
    records = storage.get('occurrences', {})
    legacy_year = legacy_actual_occurrence_year(plan, schedule)
    changes = {
        field: fields[model_field]
        for field, model_field in zip(('start_date', 'end_date'), HARVEST_DATE_FIELDS, strict=True)
        if model_field in fields
    }
    year = legacy_year
    start = changes.get('start_date')
    if start is not None and str(legacy_year) not in records:
        year = actual_occurrence_year_for_date(schedule, start)
    if year is None and season is not None:
        occurrences = recurring_actual_occurrences(plan, season, schedule)
        primary = occurrences[0]['year'] if occurrences else None
        if str(primary) in records:
            year = primary
    end = changes.get('end_date')
    if year is None and end is not None:
        year = actual_occurrence_year_for_date(schedule, end)
    if year is None:
        return False
    if str(year) in records:
        update_harvest_actuals(plan, schedule, year, changes)
    current = plan.harvest_occurrence_actuals
    historical = one_off_harvest_actuals(plan)
    if legacy_year is not None and legacy_year != year and historical:
        current = {**current, 'occurrences': {
            str(legacy_year): _serialize_actuals(historical), **current.get('occurrences', {}),
        }}
    plan.harvest_occurrence_actuals = {**current, 'legacy_year': year}
    return plan.harvest_occurrence_actuals != storage


def update_harvest_actuals(
    plan: PlantingPlan, schedule: RecurringHarvestSchedule | None, year: int | None,
    changes: dict[str, date | None],
) -> tuple[str, ...]:
    """Apply a partial edit to a locked plan. The caller verifies season scope."""
    if year is None:
        return _update_one_off_actuals(plan, changes)
    dates_by_year = recurring_harvest_actuals(plan, schedule) if schedule else (
        recorded_occurrence_dates(plan.harvest_occurrence_actuals)
    )
    previous = dates_by_year.get(year, HarvestActualDates())
    updated = replace(previous, **changes)
    if updated == previous:
        return ()
    storage = plan.harvest_occurrence_actuals
    legacy_year = legacy_actual_occurrence_year(plan, schedule) if schedule else (
        storage.get('legacy_year')
    )
    # The legacy occurrence also stores its dates on the plan itself.
    stored = (previous, one_off_harvest_actuals(plan)) if year == legacy_year else (previous,)
    _validate_not_in_future(changes, *stored)
    # A shorter forecast cannot invalidate a record already saved for that
    # occurrence. Corrections still have to fit its cycle and recorded neighbours.
    window = schedule.eligible_window(year) if schedule else None
    _validate_dates(
        updated, changes, schedule.occupied_from if window and schedule else None,
        schedule.occupied_until if window and schedule else None,
    )
    boundary = tuple(value for value in (updated.start_date, updated.end_date) if value is not None)
    if boundary:
        if schedule is not None:
            _validate_occurrence_cycle(schedule, year, changes)
        _validate_neighbouring_actuals(year, boundary, dates_by_year)

    occurrences = dict(storage.get('occurrences', {}))
    if updated or year == legacy_year:
        # A cleared legacy entry still overrides the legacy plan-level dates.
        occurrences[str(year)] = _serialize_actuals(updated)
    else:
        occurrences.pop(str(year), None)
    plan.harvest_occurrence_actuals = {'occurrences': occurrences}
    if legacy_year is not None:
        plan.harvest_occurrence_actuals['legacy_year'] = legacy_year
    return ('harvest_occurrence_actuals',)


def harvest_occupancy_start(
    planting_date: date | None, actual_sowing_date: date | None,
    actual_transplanting_date: date | None,
) -> date | None:
    """The earliest date a one-off harvest may be recorded: the crop's first day on site."""
    return min(
        (value for value in (planting_date, actual_sowing_date, actual_transplanting_date)
         if value is not None),
        default=None,
    )


def _update_one_off_actuals(
    plan: PlantingPlan, changes: dict[str, date | None],
) -> tuple[str, ...]:
    raw = one_off_harvest_actuals(plan)
    previous = unscoped_harvest_actuals(plan)
    updated = replace(previous, **changes)
    if updated == previous:
        return ()
    _validate_not_in_future(changes, previous, raw)
    planting = harvest_occupancy_start(
        plan.planting_date, plan.actual_sowing_date, plan.actual_transplanting_date,
    )
    _validate_dates(updated, changes, planting)
    fields = ['harvest_occurrence_actuals'] if detach_stored_legacy_dates(plan) else []
    for name, model_field in zip(('start_date', 'end_date'), HARVEST_DATE_FIELDS, strict=True):
        if getattr(raw, name) != getattr(updated, name):
            setattr(plan, model_field, getattr(updated, name))
            fields.append(model_field)
    return tuple(fields)


def _serialize_actuals(actual: HarvestActualDates) -> dict[str, str | None]:
    return {
        'start_date': actual.start_date.isoformat() if actual.start_date else None,
        'end_date': actual.end_date.isoformat() if actual.end_date else None,
    }


def _validate_not_in_future(
    changes: dict[str, date | None], *stored: HarvestActualDates,
) -> None:
    """Refuse a harvest date nobody has reached yet (#3205); a stored one may be repeated."""
    errors = {
        field: ValidationError(FUTURE_ACTUAL_DATE_MESSAGE, code=FUTURE_ACTUAL_DATE_CODE)
        for field, value in changes.items()
        if is_future_actual_date(value)
        and all(getattr(dates, field) != value for dates in stored)
    }
    if errors:
        raise ValidationError(errors)


def _validate_dates(
    actual: HarvestActualDates, changes: dict[str, date | None],
    planting: date | None, clearing: date | None = None,
) -> None:
    if actual.start_date and actual.end_date and actual.start_date > actual.end_date:
        raise ValidationError({
            'end_date': 'The harvest end must be on or after the harvest start.',
        })
    for field, value in changes.items():
        if value and ((planting and value < planting) or (clearing and value > clearing)):
            raise ValidationError({field: 'Use a date within the crop’s occupancy.'})


def _validate_occurrence_cycle(
    schedule: RecurringHarvestSchedule, year: int, changes: dict[str, date | None],
) -> None:
    previous = schedule.default_window(year - 1)[0] if year > date.min.year else None
    following = schedule.default_window(year + 1)[0] if year < date.max.year else None
    for field, value in changes.items():
        if value and ((previous and value <= previous) or (following and value >= following)):
            raise ValidationError({field: 'Use a date for the selected harvest occurrence.'})


def _validate_neighbouring_actuals(
    year: int, dates: tuple[date, ...], actuals: dict[int, HarvestActualDates],
) -> None:
    for other_year, actual in actuals.items():
        if other_year == year or not actual:
            continue
        other_dates = tuple(
            value for value in (actual.start_date, actual.end_date) if value is not None
        )
        if (other_year < year and max(other_dates) >= min(dates)) or (
            other_year > year and min(other_dates) <= max(dates)
        ):
            raise ValidationError({
                'year': 'Recorded harvests must be ordered by occurrence and cannot overlap.',
            })
