"""The operational schedule of a planting plan (#2371).

A recorded field establishment, the actual direct sowing of a direct-sown plan
or the actual planting out of a transplanted or bought-in one, replaces the
planned planting date for everything that describes the ground: the crop
calendar, Graphic, bed occupancy, succession, crop rotation and the harvest
forecast. Without it the planned planting date applies. The planned dates
themselves stay untouched; they remain the plan's baseline.

The harvest phase follows the operational start. A plan with a planned start
keeps its own planned growing time and shifts by the difference; a plan
recorded without a planned start uses the crop's timing. Recorded harvest
dates of a one-off harvest replace the estimate for their phase. Recurring
perennial harvests keep their per-occurrence actuals elsewhere.

The three results are stored on the plan, so that querysets can filter by
them; :class:`farm.models.planning.PlantingPlanQuerySet` keeps them current
for bulk writes as well.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from datetime import date, timedelta
from typing import TYPE_CHECKING, NamedTuple

from django.db.models import Q

if TYPE_CHECKING:
    from farm.models import PlantingPlan
    from farm.services.crop_inheritance import GeneralCropIndex

OPERATIONAL_DATE_FIELDS = (
    'operational_start_date', 'operational_harvest_start_date', 'operational_harvest_end_date',
)
# Writing any of these can change the operational schedule.
OPERATIONAL_SOURCE_FIELDS = frozenset({
    'crop', 'crop_id', 'growing_method', 'growing_method_id', 'cultivation_type', 'planning_type',
    'planting_date', 'harvest_date',
    'harvest_end_date',
    'harvest_date_is_explicit', 'harvest_end_date_is_explicit', 'actual_sowing_date',
    'actual_transplanting_date', 'actual_harvest_start_date', 'recorded_harvest_end_date',
})
TRANSPLANTED_CULTIVATION_TYPES = frozenset({'pre_cultivation', 'purchased_transplant'})
_SOURCE_DATE_FIELDS = (
    'planting_date', 'harvest_date', 'harvest_end_date', 'actual_sowing_date',
    'actual_transplanting_date', 'actual_harvest_start_date', 'recorded_harvest_end_date',
)


def actual_only_history_q() -> Q:
    """Plans recorded solely via actual dates (history/onboarding, #1641/#2497).

    Such plans carry no prospective planned baseline and must not generate
    open tasks or new seed/young-plant purchase demand.
    """
    return Q(planting_date__isnull=True) & (
        Q(actual_sowing_date__isnull=False)
        | Q(actual_transplanting_date__isnull=False)
        | Q(actual_harvest_start_date__isnull=False)
        | Q(recorded_harvest_end_date__isnull=False)
    )


class OperationalDates(NamedTuple):
    start: date | None
    harvest_start: date | None
    harvest_end: date | None


def _needs_crop(plan: PlantingPlan) -> bool:
    return bool(
        plan.actual_sowing_date or plan.actual_transplanting_date
        or plan.actual_harvest_start_date or plan.recorded_harvest_end_date
    )


def recorded_field_start(
    plan: PlantingPlan, crop_index: GeneralCropIndex | None = None,
) -> date | None:
    """The recorded day the crop went into its growing area, if any.

    Nursery sowing of a transplanted crop never counts: the young plants do
    not occupy the final area yet.
    """
    if not (plan.actual_sowing_date or plan.actual_transplanting_date):
        return None
    from farm.services.crop_inheritance import plan_cultivation_type

    cultivation = plan_cultivation_type(plan, crop_index) if plan.crop_id else plan.cultivation_type
    if cultivation == 'direct_sowing':
        return plan.actual_sowing_date
    if cultivation in TRANSPLANTED_CULTIVATION_TYPES:
        return plan.actual_transplanting_date
    return plan.actual_sowing_date or plan.actual_transplanting_date


def has_recurring_harvest(
    plan: PlantingPlan, crop_index: GeneralCropIndex | None = None,
) -> bool:
    """Whether the harvest follows the crop's annual window instead of its growth duration."""
    from farm.services.crop_inheritance import resolve_crop_field

    return bool(
        plan.crop_id
        and plan.is_perennial_planting
        and resolve_crop_field(plan.crop, 'annual_harvest_window', crop_index)
    )


def _shifted(day: date | None, shift: timedelta) -> date | None:
    try:
        return day + shift if day is not None else None
    except OverflowError:
        return None


def _estimated_harvest(
    plan: PlantingPlan, start: date, planned: date | None, crop_index: GeneralCropIndex | None,
) -> tuple[date | None, date | None]:
    if planned is not None:
        shift = start - planned
        return _shifted(plan.harvest_date, shift), _shifted(plan.harvest_end_date, shift)
    estimate_start, estimate_end = plan.harvest_dates_from(start, crop_index)
    harvest_start = plan.harvest_date if plan.harvest_date_is_explicit else estimate_start
    if plan.harvest_end_date_is_explicit:
        harvest_end = plan.harvest_end_date
    elif plan.harvest_date_is_explicit and not plan.is_perennial_planting:
        harvest_end = plan.harvest_end_from(harvest_start, crop_index)
    else:
        harvest_end = estimate_end
    return harvest_start, harvest_end


def operational_dates(
    plan: PlantingPlan, crop_index: GeneralCropIndex | None = None,
) -> OperationalDates:
    """The operational start and harvest phase of ``plan``; see the module docstring."""
    planned = plan.planting_date
    if not _needs_crop(plan):
        if planned is None:
            return OperationalDates(None, None, None)
        return OperationalDates(planned, plan.harvest_date, plan.harvest_end_date)
    start = recorded_field_start(plan, crop_index) or planned
    if start is None:
        return OperationalDates(None, None, None)
    if start == planned:
        harvest_start, harvest_end = plan.harvest_date, plan.harvest_end_date
    else:
        harvest_start, harvest_end = _estimated_harvest(plan, start, planned, crop_index)
    if (
        (plan.actual_harvest_start_date or plan.recorded_harvest_end_date)
        and not has_recurring_harvest(plan, crop_index)
    ):
        harvest_start, harvest_end = _with_recorded_harvest(plan, start, harvest_start, harvest_end)
    if harvest_end is not None and harvest_start is not None and harvest_end < harvest_start:
        harvest_end = harvest_start
    return OperationalDates(start, harvest_start, harvest_end)


def _with_recorded_harvest(
    plan: PlantingPlan, start: date, harvest_start: date | None, harvest_end: date | None,
) -> tuple[date | None, date | None]:
    """Recorded one-off harvest dates replace the estimate; an estimated end keeps its duration."""
    recorded_start, recorded_end = plan.actual_harvest_start_date, plan.recorded_harvest_end_date
    if recorded_start:
        if recorded_end is None and harvest_start and harvest_end:
            harvest_end = _shifted(harvest_end, recorded_start - harvest_start)
        harvest_start = recorded_start
    if recorded_end:
        harvest_end = recorded_end
        if not recorded_start and harvest_start and harvest_start > recorded_end:
            harvest_start = max(start, recorded_end)
    return harvest_start, harvest_end


def refresh_operational_dates(plans: Iterable[PlantingPlan]) -> list[PlantingPlan]:
    """Recompute the stored schedule of ``plans`` in memory; return those that changed.

    Plans with recorded dates resolve their crop through one general-crop index
    per project instead of a lookup per plan.
    """
    from farm.services.crop_inheritance import build_general_crop_index

    indexes: dict[int, GeneralCropIndex] = {}
    changed = []
    for plan in plans:
        _parse_date_strings(plan)
        index = None
        if plan.crop_id and _needs_crop(plan):
            if plan.project_id not in indexes:
                indexes[plan.project_id] = build_general_crop_index(plan.project_id)
            index = indexes[plan.project_id]
        if plan.apply_operational_dates(index):
            changed.append(plan)
    return changed


def _parse_date_strings(plan: PlantingPlan) -> None:
    """Turn ISO strings into dates, as rows rebuilt from history carry them unparsed."""
    for name in _SOURCE_DATE_FIELDS:
        value = getattr(plan, name)
        if isinstance(value, str):
            setattr(plan, name, plan._meta.get_field(name).to_python(value))


def refresh_stored_operational_dates(plan_ids: Iterable[int]) -> None:
    """Bring the stored schedule of the given plans up to date in the database."""
    from farm.models import PlantingPlan

    ids = list(plan_ids)
    if not ids:
        return
    by_project: dict[int, list[PlantingPlan]] = defaultdict(list)
    for plan in PlantingPlan.objects.filter(pk__in=ids).select_related('crop'):
        by_project[plan.project_id].append(plan)
    changed = [
        plan for plans in by_project.values() for plan in refresh_operational_dates(plans)
    ]
    if changed:
        PlantingPlan.objects.bulk_update(changed, OPERATIONAL_DATE_FIELDS)
