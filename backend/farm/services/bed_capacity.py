"""Bed capacity: how much of a bed's area is still free in a period.

One rule answers every capacity question: the planting-plan table's save check
(through the ``remaining-area`` endpoint), the bed suggestions and the bed
options of "Anbaufläche ändern" (``bed-suggestions``), and the harvest-overlap
infos on saved plans. A bed that is offered there is therefore never rejected
when the plan is saved. The rules are documented in
docs/bed-occupancy.md; in short:

- A plan occupies its bed from its planting date to its harvest end, else its
  harvest start, else its planting date. Plans without a planting date or bed
  have no place in time and never count.
- That occupancy has two stages. The *firm* stage runs up to the day before
  harvest start + the project's minimum gap (capped at the harvest end); the
  rest of the harvest phase is *soft*. A follow-up crop may take over the bed
  during the soft stage: the previous crop is then harvested and cleared early.
  With the project setting off, or without a harvest start, everything is firm.
- The save check only counts firm stages: when at any day the firm areas of
  the plans exceed the bed, the plan does not fit. Overlapping soft stages are
  allowed and reported as a harvest overlap (an info, never an error).
- Two periods overlap when they share at least one day (inclusive bounds).
- The plan being edited (``exclude_plan_id``) never counts against itself.
- A plan without an area skips the check, and so does a bed without an area.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.db.models import Q, QuerySet
from rest_framework.exceptions import APIException

from farm.measurements import area_from_sides, capacity_area
from farm.models import Bed, Crop, PlantingPlan, Project
from farm.services.crop_display import format_crop_label
from farm.services.crop_inheritance import (
    GeneralCropIdentityConflict,
    GeneralCropIndex,
    build_general_crop_index,
    lock_crop_project,
)
from farm.services.growing_area_geometry import AreaTimeline, bed_area_timelines
from farm.services.operational_dates import refresh_stored_operational_dates
from farm.services.plant_layouts import layouts_intersect

ZERO_AREA = Decimal('0.00')
DEFAULT_SUCCESSION_MIN_DAYS = 14
MAX_SUCCESSION_MIN_DAYS = 365

ROLE_PREDECESSOR = 'predecessor'
ROLE_SUCCESSOR = 'successor'
LAYOUT_CAPACITY_ERRORS = {
    'layout_overlapping_footprint': (
        'Another crop occupies part of this footprint during the same period.'
    ),
    'layout_bed_capacity': 'The bed has insufficient area for these plans during this period.',
    'layout_parent_capacity': (
        'The growing area has insufficient area for these plans during this period.'
    ),
}

PLANNED_CAPACITY_ERRORS = {
    'bed_capacity_exceeded': 'The bed has insufficient area for this plan during this period.',
    'bed_capacity_reduction_unsupported': (
        'The area of this plan cannot be reduced here; change it in its own editor.'
    ),
}


class CropLayoutCapacityConflict(APIException):
    """An indirect plan change would conflict with existing bed allocations."""

    status_code = 409

    def __init__(self, code: str) -> None:
        super().__init__({'code': code, 'detail': LAYOUT_CAPACITY_ERRORS[code]})


class PlannedBedCapacityConflict(APIException):
    """A checked prospective move does not fit its bed (#1519).

    ``capacity`` keeps its JSON types: the API exception handler adds it to the
    response next to ``code`` and ``detail``, which DRF turns into strings.
    """

    status_code = 409

    def __init__(self, code: str, capacity: dict[str, Any]) -> None:
        super().__init__({'code': code, 'detail': PLANNED_CAPACITY_ERRORS[code]})
        self.capacity = capacity


class CropLayoutAllocationBusy(APIException):
    status_code = 409
    default_detail = {
        'code': 'layout_allocation_busy',
        'detail': 'Another change is saving in this project. Try saving again.',
    }


def lock_crop_layout_project(project_id: int) -> None:
    """Use the shared project lock and report contention as a retryable allocation conflict."""
    try:
        lock_crop_project(project_id)
    except GeneralCropIdentityConflict as exc:
        raise CropLayoutAllocationBusy() from exc


@dataclass(frozen=True)
class SuccessionRule:
    """When a follow-up crop may take over a bed during a harvest phase."""

    allow_during_harvest: bool = True
    min_days_after_harvest_start: int = DEFAULT_SUCCESSION_MIN_DAYS

    @classmethod
    def for_project(cls, project: Project | None) -> SuccessionRule:
        if project is None:
            return cls()
        return cls(
            allow_during_harvest=project.allow_succession_during_harvest,
            min_days_after_harvest_start=project.succession_min_days_after_harvest_start,
        )

    @classmethod
    def for_project_id(cls, project_id: int) -> SuccessionRule:
        project = (
            Project.objects
            .only('allow_succession_during_harvest', 'succession_min_days_after_harvest_start')
            .filter(pk=project_id)
            .first()
        )
        return cls.for_project(project)

    def firm_end(self, start: date, harvest_start: date | None, end: date) -> date:
        """The last day (inclusive) the plan occupies its bed firmly."""
        if not self.allow_during_harvest or harvest_start is None or harvest_start > end:
            return end
        # Count days from ``start`` so a gap reaching past the calendar cannot
        # overflow: the plan then stays firm up to ``end`` (#3008).
        firm_days = (harvest_start - start).days + self.min_days_after_harvest_start - 1
        return start + timedelta(days=max(0, min((end - start).days, firm_days)))


@dataclass(frozen=True)
class BedOccupancy:
    """A plan's place on its bed: the whole period and its firm stage (inclusive)."""

    plan_id: int | None
    crop_id: int | None
    area_sqm: Decimal
    start: date
    harvest_start: date | None
    end: date
    firm_end: date
    crop_label: str = ''

    def covers(self, day: date) -> bool:
        return self.start <= day <= self.end

    def firmly_covers(self, day: date) -> bool:
        return self.start <= day <= self.firm_end

    def firmly_overlaps(self, start: date, end: date) -> bool:
        return self.start <= end and start <= self.firm_end

    def is_soft_on(self, day: date) -> bool:
        """Whether ``day`` falls in the soft stage, where a follow-up may start."""
        return self.firm_end < day <= self.end


def build_occupancy(
    *,
    rule: SuccessionRule,
    start: date,
    harvest_start: date | None,
    end: date | None,
    area_sqm: Decimal | None,
    plan_id: int | None = None,
    crop_id: int | None = None,
    crop_label: str = '',
) -> BedOccupancy:
    """An occupancy from a plan's dates; ``end`` falls back to the harvest start."""
    period_end = end or harvest_start or start
    if period_end < start:
        period_end = start
    return BedOccupancy(
        plan_id=plan_id,
        crop_id=crop_id,
        area_sqm=area_sqm if area_sqm is not None else ZERO_AREA,
        start=start,
        harvest_start=harvest_start,
        end=period_end,
        firm_end=rule.firm_end(start, harvest_start, period_end),
        crop_label=crop_label,
    )


def planned_occupancies(
    plans: Iterable[PlantingPlan], rule: SuccessionRule,
) -> list[BedOccupancy]:
    """Occupancies of dated plans annotated with ``occupied_until``."""
    return [
        build_occupancy(
            rule=rule, start=plan.operational_start_date,
            harvest_start=occupancy_harvest_start(plan),
            end=plan.occupied_until, area_sqm=plan.area_usage_sqm, plan_id=plan.pk,
        )
        for plan in plans
    ]


def _peak_area(
    occupancies: Iterable[BedOccupancy],
    start: date,
    end: date,
    covers: Callable[[BedOccupancy, date], bool],
) -> Decimal:
    """The largest summed area of ``occupancies`` on any day of ``[start, end]``.

    Occupied area only grows on a plan's first day, so the peak is on the
    window's first day or on one of those.
    """
    occupancies = list(occupancies)
    days = {start} | {item.start for item in occupancies if start <= item.start <= end}
    return max(
        (
            sum((item.area_sqm for item in occupancies if covers(item, day)), ZERO_AREA)
            for day in days
        ),
        default=ZERO_AREA,
    )


@dataclass(frozen=True)
class OccupyingPlan:
    """A plan whose firm stage takes up area on a bed during the checked period."""

    plan_id: int
    crop_id: int | None
    area_sqm: Decimal
    # The last day of the firm stage: from the next day on, the area is free
    # for a follow-up crop.
    end: date
    start: date | None = None
    harvest_start: date | None = None


@dataclass(frozen=True)
class BedCapacity:
    """Area of one bed and how much of it other plans firmly use in the period (m²)."""

    bed_id: int
    bed_area_sqm: Decimal | None
    used_area_sqm: Decimal
    occupying_plans: tuple[OccupyingPlan, ...] = ()
    has_unmeasured_placement: bool = False

    @property
    def free_area_sqm(self) -> Decimal | None:
        """Remaining area when every overlapping allocation is measured."""
        if self.has_unmeasured_placement:
            return None
        return self.unallocated_measured_area_sqm

    @property
    def unallocated_measured_area_sqm(self) -> Decimal | None:
        if self.bed_area_sqm is None:
            return None
        return max(self.bed_area_sqm - self.used_area_sqm, ZERO_AREA)

    @property
    def is_partially_occupied(self) -> bool:
        return self.used_area_sqm > ZERO_AREA

    def has_room_for(self, needed_area_sqm: Decimal | None) -> bool:
        """Whether a plan needing ``needed_area_sqm`` m² fits; the save check's rule."""
        free = self.unallocated_measured_area_sqm
        if needed_area_sqm is None or needed_area_sqm <= ZERO_AREA or free is None:
            return True
        return needed_area_sqm <= free

    def last_ending_plan(self) -> OccupyingPlan | None:
        """The occupying plan that frees its area last (named as the blocker)."""
        return max(self.occupying_plans, key=lambda plan: (plan.end, plan.plan_id), default=None)


def _plans_with_period() -> QuerySet[PlantingPlan]:
    return PlantingPlan.objects.annotate(occupied_until=PlantingPlan.occupancy_end_expression())


def _occupancy_candidates_in_period(
    *,
    bed_ids: Iterable[int],
    start: date,
    end: date,
    exclude_plan_id: int | None = None,
) -> QuerySet[PlantingPlan]:
    """Plans whose operational occupancy could overlap the checked period."""
    plans = _plans_with_period().filter(
        bed_id__in=list(bed_ids), occupied_until__gte=start, operational_start_date__lte=end,
    )
    if exclude_plan_id is not None:
        plans = plans.exclude(pk=exclude_plan_id)
    return plans


def occupancy_harvest_start(plan: PlantingPlan) -> date | None:
    """The harvest start that ends the firm stage; an explicit removal date keeps it firm."""
    return None if plan.clearing_date else plan.operational_harvest_start_date


def bed_occupancy_period(
    plan: PlantingPlan, rule: SuccessionRule,
) -> tuple[date, date, date] | None:
    """Inclusive start, last firm day and last occupied day, when the plan supplies both bounds.

    The days after the firm stage up to the last occupied day are the soft
    stage, in which a permitted follow-up may already use the area.
    """
    end = (
        plan.clearing_date or plan.operational_harvest_end_date
        or plan.operational_harvest_start_date
    )
    start = plan.operational_start_date
    if not start or not end:
        return None
    end = max(start, end)
    return start, rule.firm_end(start, occupancy_harvest_start(plan), end), end


def crop_recorded_bed_starts(crop: Crop, previous: dict[str, Any] | None) -> dict[int, date]:
    """Snapshot recorded operational starts potentially affected by a crop or its defaults."""
    species_ids = set()
    if crop.crop_species_id and not crop.variety_normalized:
        species_ids.add(crop.crop_species_id)
    if previous and previous['crop_species_id'] and not previous['variety_normalized']:
        species_ids.add(previous['crop_species_id'])
    relevant = Q(crop_id=crop.pk) | Q(crop__general_crop_id=crop.pk) | Q(
        crop__crop_species_id__in=species_ids, crop__variety_normalized__isnull=False,
    )
    plans = PlantingPlan.objects.filter(
        relevant, project_id=crop.project_id, crop_id__isnull=False, bed_id__isnull=False,
        season__deleted_at__isnull=True,
    ).filter(
        Q(actual_sowing_date__isnull=False) | Q(actual_transplanting_date__isnull=False),
    ).filter(Q(area_usage_sqm__gt=ZERO_AREA) | ~Q(layout={}))
    return dict(plans.values_list('pk', 'operational_start_date'))


def check_crop_recorded_bed_starts(crop: Crop, previous_starts: dict[int, date | None]) -> None:
    """Refresh the recorded schedules after a crop change and check starts that moved earlier."""
    if not previous_starts:
        return
    refresh_stored_operational_dates(previous_starts)
    plans = PlantingPlan.objects.filter(project_id=crop.project_id, pk__in=previous_starts)
    check_crop_layout_allocations([
        plan for plan in plans.select_related('crop')
        if plan.operational_start_date is not None and (
            previous_starts[plan.pk] is None
            or plan.operational_start_date < previous_starts[plan.pk]
        )
    ], crop.project)


def _binding_slice(
    timeline: AreaTimeline, occupancies: list[BedOccupancy], start: date, end: date,
) -> tuple[Decimal | None, Decimal]:
    """The capacity area and firm peak of the slice with the least free room.

    A period crossing a dated size change is checked against each size on
    its own dates; slices without a recorded size do not constrain the plan.
    """
    candidates = [
        (
            item.capacity_area_sqm,
            _peak_area(occupancies, item.start, item.end, BedOccupancy.firmly_covers),
        )
        for item in timeline.between(start, end)
        if item.capacity_area_sqm is not None
    ]
    if not candidates:
        return None, _peak_area(occupancies, start, end, BedOccupancy.firmly_covers)
    return min(candidates, key=lambda candidate: candidate[0] - candidate[1])


def calculate_bed_capacities(
    beds: Sequence[Bed],
    *,
    start: date,
    end: date,
    harvest_start: date | None = None,
    exclude_plan_id: int | None = None,
    rule: SuccessionRule | None = None,
) -> dict[int, BedCapacity]:
    """Capacity of every bed in ``beds`` for a plan in ``[start, end]``.

    Only the firm stages count, the checked plan's own (from ``harvest_start``)
    and the other plans'. ``used_area_sqm`` is the peak firmly used area on
    any day of the checked plan's firm stage. Without ``rule`` the rule of the
    beds' project applies.
    """
    if end < start:
        raise ValueError('end must be greater than or equal to start.')
    if rule is None:
        rule = SuccessionRule.for_project_id(beds[0].project_id) if beds else SuccessionRule()
    firm_end = rule.firm_end(start, harvest_start, end)
    occupying: dict[int, list[BedOccupancy]] = defaultdict(list)
    unmeasured_beds = set()
    plans = _occupancy_candidates_in_period(
        bed_ids=[bed.pk for bed in beds], start=start, end=firm_end,
        exclude_plan_id=exclude_plan_id,
    ).only(
        'bed', 'project', 'crop', 'area_usage_sqm', 'individual_bed', 'individual_positions',
        'individual_count', 'clearing_date', 'operational_start_date',
        'operational_harvest_start_date', 'operational_harvest_end_date',
    )
    for plan in plans:
        occupancy = build_occupancy(
            rule=rule, start=plan.operational_start_date,
            harvest_start=occupancy_harvest_start(plan),
            end=plan.occupied_until, area_sqm=plan.area_usage_sqm,
            plan_id=plan.pk, crop_id=plan.crop_id,
        )
        if occupancy.firmly_overlaps(start, firm_end):
            if plan.individual_bed:
                if plan.individual_total:
                    unmeasured_beds.add(plan.bed_id)
            else:
                occupying[plan.bed_id].append(occupancy)
    timelines = bed_area_timelines(beds)
    binding = {
        bed.pk: _binding_slice(timelines[bed.pk], occupying[bed.pk], start, firm_end)
        for bed in beds
    }
    return {
        bed.pk: BedCapacity(
            bed_id=bed.pk,
            bed_area_sqm=binding[bed.pk][0],
            has_unmeasured_placement=bed.pk in unmeasured_beds,
            used_area_sqm=binding[bed.pk][1],
            occupying_plans=tuple(
                OccupyingPlan(
                    plan_id=item.plan_id,
                    crop_id=item.crop_id,
                    area_sqm=item.area_sqm,
                    end=item.firm_end,
                    start=item.start,
                    harvest_start=item.harvest_start,
                )
                for item in occupying[bed.pk]
                if item.plan_id is not None
            ),
        )
        for bed in beds
    }


def calculate_bed_capacity(
    bed: Bed,
    *,
    start: date,
    end: date,
    harvest_start: date | None = None,
    exclude_plan_id: int | None = None,
    rule: SuccessionRule | None = None,
) -> BedCapacity:
    """Capacity of one bed for a plan in ``[start, end]``."""
    capacities = calculate_bed_capacities(
        [bed], start=start, end=end, harvest_start=harvest_start,
        exclude_plan_id=exclude_plan_id, rule=rule,
    )
    return capacities[bed.pk]


def planned_occupancy_interval(
    plan: PlantingPlan, rule: SuccessionRule,
) -> tuple[date, date, date | None] | None:
    """The start, last occupied day and soft-stage harvest start the save check uses."""
    start = plan.operational_start_date
    if not start:
        return None
    return start, max(start, plan.occupancy_end_date or start), occupancy_harvest_start(plan)


def planned_area_shortage(plan: PlantingPlan, bed: Bed, rule: SuccessionRule) -> BedCapacity | None:
    """The bed's capacity when the plan's measured area does not fit its firm stage, else None.

    Applies the save check's rule to the dates and area that will be stored,
    the plan itself excluded; individual plants with unknown area never count
    as claimed or as free ground.
    """
    interval = planned_occupancy_interval(plan, rule)
    if interval is None or plan.is_individual:
        return None
    start, end, harvest_start = interval
    capacity = calculate_bed_capacity(
        bed, start=start, end=end, harvest_start=harvest_start, exclude_plan_id=plan.pk, rule=rule,
    )
    return None if capacity.has_room_for(plan.area_usage_sqm) else capacity


def succession_limit_payload(
    capacity: BedCapacity,
    rule: SuccessionRule,
    *,
    crop: Crop | None,
    start: date,
    harvest_start: date | None,
    language_code: str,
    region: str,
) -> dict | None:
    """When a follow-up may take over the bed, for the "Beetfläche überschritten" message.

    Of the checked plan and the plan whose firm stage frees its area last, the
    one that starts first is the predecessor; ``None`` when it has no harvest
    start or the project does not allow a follow-up during the harvest phase.
    """
    blocker = capacity.last_ending_plan()
    if blocker is None or not rule.allow_during_harvest:
        return None
    if blocker.start is not None and blocker.start <= start:
        predecessor_crop = (
            Crop.objects.filter(pk=blocker.crop_id)
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
            .first()
            if blocker.crop_id else None
        )
        predecessor_harvest_start = blocker.harvest_start
    else:
        predecessor_crop, predecessor_harvest_start = crop, harvest_start
    if predecessor_harvest_start is None:
        return None
    min_days = rule.min_days_after_harvest_start
    try:
        earliest_date = predecessor_harvest_start + timedelta(days=min_days)
    except OverflowError:
        return None
    return {
        'crop_label': (
            format_crop_label(predecessor_crop, language_code, region) if predecessor_crop else ''
        ),
        'harvest_start_date': predecessor_harvest_start.isoformat(),
        'min_days_after_harvest_start': min_days,
        'earliest_date': earliest_date.isoformat(),
    }


def _shown_period(
    plan: PlantingPlan, crop_index: GeneralCropIndex,
) -> tuple[date | None, date | None]:
    """The period by the dates the plan's card shows, so growers recognize the plan.

    The card names the planned dates, else the recorded field start. A perennial's
    harvest windows recur, so only its removal date ends the period.
    """
    start = plan.planting_date or plan.operational_start_date
    if plan.is_perennial_planting:
        return start, plan.clearing_date
    harvest_start, harvest_end = plan.planned_harvest_dates(crop_index)
    return start, harvest_end or harvest_start


def occupying_plans_payload(
    capacity: BedCapacity,
    *,
    language_code: str,
    region: str,
    crop_index: GeneralCropIndex | None = None,
) -> list[dict[str, Any]]:
    """The plans taking up area on the bed, largest area first, ties by start date (#3577)."""
    areas = {
        item.plan_id: item.area_sqm
        for item in capacity.occupying_plans if item.area_sqm > ZERO_AREA
    }
    if not areas:
        return []
    plans = list(
        PlantingPlan.objects.filter(pk__in=areas)
        .select_related('crop__crop_species', 'growing_method')
        .prefetch_related('crop__crop_species__translations')
    )
    if crop_index is None:
        crop_index = build_general_crop_index(plans[0].project_id)
    periods = {plan.pk: _shown_period(plan, crop_index) for plan in plans}
    plans.sort(key=lambda plan: (-areas[plan.pk], periods[plan.pk][0] or date.max, plan.pk))
    return [
        {
            'plan_id': plan.pk,
            'crop_label': (
                format_crop_label(plan.crop, language_code, region) if plan.crop else ''
            ),
            'start_date': start.isoformat() if start else None,
            'end_date': end.isoformat() if end else None,
        }
        for plan in plans
        for start, end in [periods[plan.pk]]
    ]


def remaining_area_payload(
    capacity: BedCapacity,
    *,
    start: date,
    end: date,
    harvest_start: date | None,
    succession_limit: dict | None,
    occupying_plans: list[dict[str, Any]],
) -> dict[str, Any]:
    """The capacity fields of ``remaining-area``, also sent with a rejected calendar move."""
    free_area = capacity.free_area_sqm
    return {
        'bed_id': capacity.bed_id,
        'bed_area_sqm': float(capacity.bed_area_sqm or 0),
        'has_bed_area': capacity.bed_area_sqm is not None,
        'area_capacity_known': free_area is not None,
        'overlapping_used_area_sqm': float(capacity.used_area_sqm),
        'remaining_area_sqm': (
            None if capacity.has_unmeasured_placement else float(free_area or 0)
        ),
        'unallocated_measured_area_sqm': (
            float(capacity.unallocated_measured_area_sqm)
            if capacity.bed_area_sqm is not None else None
        ),
        'start_date': start.isoformat(),
        'end_date': end.isoformat(),
        'harvest_start_date': harvest_start.isoformat() if harvest_start else None,
        'succession_limit': succession_limit,
        'occupying_plans': occupying_plans,
    }


def crop_layout_capacity_issue(
    plan: PlantingPlan, bed: Bed, rule: SuccessionRule, *, check_unplaced=False,
) -> str | None:
    """Check exclusive space and measured area against the same succession calendar."""
    interval = planned_occupancy_interval(plan, rule)
    if interval is None:
        return None
    start, end, harvest_start = interval
    firm_end = rule.firm_end(start, harvest_start, end)
    candidates = _occupancy_candidates_in_period(
        bed_ids=[bed.pk], start=start, end=firm_end, exclude_plan_id=plan.pk,
    ).exclude(layout={}).filter(season__deleted_at__isnull=True)
    has_placed_plan = bool(plan.layout)
    for existing in candidates:
        if not existing.layout:
            continue
        existing_start = existing.operational_start_date
        existing_harvest = occupancy_harvest_start(existing)
        existing_end = rule.firm_end(
            existing_start, existing_harvest, max(existing_start, existing.occupied_until),
        )
        if existing_start <= firm_end and start <= existing_end:
            has_placed_plan = True
            if plan.layout and layouts_intersect(plan.layout, existing.layout):
                return 'layout_overlapping_footprint'
    if not has_placed_plan and not check_unplaced:
        return None
    capacity = calculate_bed_capacity(
        bed, start=start, end=end, harvest_start=harvest_start, exclude_plan_id=plan.pk, rule=rule,
    )
    # Individual plans can have unknown area. Their presence does not increase
    # the measured area available for explicit footprints.
    if not capacity.has_room_for(plan.area_usage_sqm):
        return 'layout_bed_capacity'
    return None


def direct_layout_capacity_issue(
    plan: PlantingPlan, rule: SuccessionRule, *, moving: tuple[PlantingPlan, ...] = (),
) -> str | None:
    """Direct layouts share a parcel or location's firm occupancy calendar."""
    if not plan.operational_start_date or not plan.area_usage_sqm:
        return None

    def period(item):
        return build_occupancy(
            rule=rule, start=item.operational_start_date,
            harvest_start=occupancy_harvest_start(item),
            end=item.occupancy_end_date, area_sqm=item.area_usage_sqm,
        )

    target = period(plan)
    siblings = (
        _plans_with_period()
        .filter(
            project_id=plan.project_id,
            direct_area=True,
            parcel_id=plan.parcel_id,
            site_id=plan.site_id,
            area_usage_sqm__gt=0,
            operational_start_date__lte=target.firm_end,
            season__deleted_at__isnull=True,
            occupied_until__gte=target.start,
        )
        .exclude(pk__in=(plan.pk, *(peer.pk for peer in moving)))
    )
    periods = []
    for existing in [
        *siblings,
        *(peer for peer in moving if peer.pk != plan.pk and peer.operational_start_date),
    ]:
        occupancy = period(existing)
        if not occupancy.firmly_overlaps(target.start, target.firm_end):
            continue
        if plan.layout and existing.layout and layouts_intersect(plan.layout, existing.layout):
            return 'layout_overlapping_footprint'
        periods.append(occupancy)
    parent = plan.crop_layout_parent
    if parent and parent.width_m and parent.length_m:
        stored = (
            Decimal(str(parent.area_sqm))
            if parent.area_sqm is not None
            else area_from_sides(parent.length_m, parent.width_m, 2)
        )
        available = capacity_area(stored, parent.length_m, parent.width_m)
        if (
            available is not None
            and target.area_sqm
            + _peak_area(periods, target.start, target.firm_end, BedOccupancy.firmly_covers)
            > available
        ):
            return 'layout_parent_capacity'
    return None


def translated_crop_layouts_overlap(
    bed: Bed, plans: list[PlantingPlan], rule: SuccessionRule,
) -> bool:
    """Check the combined destination against unchanged occupants of this bed."""

    def occupied_period(plan):
        start = plan.operational_start_date
        end = max(start, plan.occupancy_end_date or start)
        return start, rule.firm_end(start, occupancy_harvest_start(plan), end)

    periods = [
        (plan.layout, *occupied_period(plan)) for plan in plans if plan.operational_start_date
    ]
    if not periods:
        return False
    # A common translation leaves each selected footprint in the same relation
    # to every other selected footprint. Only the surrounding plans can conflict.
    others = _occupancy_candidates_in_period(
        bed_ids=[bed.pk], start=min(start for _, start, _ in periods),
        end=max(end for _, _, end in periods),
    ).filter(project_id=bed.project_id, season__deleted_at__isnull=True).exclude(
        pk__in=[plan.pk for plan in plans],
    ).exclude(layout={})
    for other in others:
        if not other.layout:
            continue
        start, end = occupied_period(other)
        if any(left <= end and start <= right and layouts_intersect(layout, other.layout)
               for layout, left, right in periods):
            return True
    return False


def harvest_timing_expands_bed_occupancy(
    plan: PlantingPlan,
    rule: SuccessionRule,
    previous_start: date | None,
    previous_end: date | None,
) -> bool:
    planting = plan.operational_start_date
    if not planting or plan.clearing_date:
        return False
    previous_firm_end = rule.firm_end(
        planting, previous_start, previous_end or previous_start or planting,
    )
    firm_end = rule.firm_end(
        planting, plan.operational_harvest_start_date, plan.occupancy_end_date or planting,
    )
    return firm_end > previous_firm_end


def check_crop_layout_allocations(plans: Iterable[PlantingPlan], project: Project) -> None:
    """Verify a newly written cohort before its transaction commits."""
    plans = list(plans)
    rule = SuccessionRule.for_project(project)
    for plan in plans:
        if plan.direct_area and (issue := direct_layout_capacity_issue(plan, rule)):
            raise CropLayoutCapacityConflict(issue)
    allocations = [plan for plan in plans if plan.bed_id and (plan.layout or plan.area_usage_sqm)]
    bed_ids = {plan.bed_id for plan in allocations}
    if not bed_ids:
        return
    positioned_beds = PlantingPlan.objects.filter(
        project=project, bed_id__in=bed_ids, season__deleted_at__isnull=True,
    ).exclude(layout={}).values_list('bed_id', flat=True)
    beds = {
        bed.pk: bed for bed in Bed.objects.select_for_update()
        .filter(project=project, pk__in=positioned_beds).order_by('pk')
    }
    for plan in allocations:
        bed = beds.get(plan.bed_id)
        if bed is not None and (issue := crop_layout_capacity_issue(plan, bed, rule)):
            raise CropLayoutCapacityConflict(issue)


@dataclass(frozen=True)
class HarvestOverlap:
    """An allowed overlap: a follow-up crop starts in a previous crop's harvest phase.

    ``role`` is the checked plan's part. As the predecessor (Vorkultur) its
    harvest ends on ``date`` at the latest, the follow-up's first day; as the
    successor (Folgekultur) ``date`` is the predecessor's planned harvest end.
    """

    role: str
    other_plan_id: int | None
    other_crop_label: str
    date: date

    def as_dict(self) -> dict[str, Any]:
        return {
            'role': self.role,
            'other_plan_id': self.other_plan_id,
            'other_crop_label': self.other_crop_label,
            'date': self.date.isoformat(),
        }


def _overflows_bed(
    arrival: BedOccupancy,
    occupancies: Sequence[BedOccupancy],
    bed_area: AreaTimeline,
) -> bool:
    """Whether the bed is over-full on the day ``arrival`` takes it over."""
    area = bed_area.capacity_at(arrival.start)
    if area is None:
        return False
    used = sum((item.area_sqm for item in occupancies if item.covers(arrival.start)), ZERO_AREA)
    return used > area


def find_harvest_overlaps(
    candidate: BedOccupancy,
    others: Sequence[BedOccupancy],
    bed_area_sqm: Decimal | None | AreaTimeline,
) -> list[HarvestOverlap]:
    """The harvest overlaps of ``candidate`` with the other plans on its bed.

    A pair overlaps when the follow-up starts in the soft stage of the
    predecessor and the bed is over-full on that day, so the predecessor has
    to make room early. Partial plans that fit side by side are no overlap.
    Sorted by date, so the first predecessor entry is the actual harvest end.
    """
    if bed_area_sqm is None:
        return []
    bed_area = (
        bed_area_sqm if isinstance(bed_area_sqm, AreaTimeline)
        else AreaTimeline.constant(bed_area_sqm)
    )
    everyone = [candidate, *others]
    overlaps: list[HarvestOverlap] = []
    for other in others:
        if candidate.is_soft_on(other.start):
            if _overflows_bed(other, everyone, bed_area):
                overlaps.append(HarvestOverlap(
                    role=ROLE_PREDECESSOR,
                    other_plan_id=other.plan_id,
                    other_crop_label=other.crop_label,
                    date=other.start,
                ))
        elif other.is_soft_on(candidate.start):
            if _overflows_bed(candidate, everyone, bed_area):
                overlaps.append(HarvestOverlap(
                    role=ROLE_SUCCESSOR,
                    other_plan_id=other.plan_id,
                    other_crop_label=other.crop_label,
                    date=other.end,
                ))
    overlaps.sort(key=lambda item: (item.date, item.role, item.other_plan_id or 0))
    return overlaps


def actual_harvest_end(overlaps: Iterable[HarvestOverlap]) -> date | None:
    """The day the plan's harvest ends at the latest: its earliest follow-up's start."""
    return min((item.date for item in overlaps if item.role == ROLE_PREDECESSOR), default=None)


class HarvestOverlapIndex:
    """Loads the bed occupancies of one project once and answers overlap questions.

    ``crop_label`` turns a crop into the label the infos name it by; the
    queries are constant however many plans are checked.
    """

    def __init__(
        self,
        project_id: int,
        *,
        crop_label: Callable[[Crop], str],
        rule: SuccessionRule | None = None,
        bed_ids: Iterable[int] | None = None,
    ) -> None:
        self.project_id = project_id
        self._crop_label = crop_label
        self._rule = rule
        self._bed_ids = list(bed_ids) if bed_ids is not None else None
        self._by_bed: dict[int, list[BedOccupancy]] | None = None
        self._bed_areas: dict[int, AreaTimeline] = {}

    @property
    def rule(self) -> SuccessionRule:
        if self._rule is None:
            self._rule = SuccessionRule.for_project_id(self.project_id)
        return self._rule

    def _load(self) -> dict[int, list[BedOccupancy]]:
        if self._by_bed is None:
            plans = (
                _plans_with_period()
                .filter(
                    project_id=self.project_id, bed__isnull=False,
                    operational_start_date__isnull=False,
                )
                .select_related('bed', 'crop', 'crop__crop_species')
                .prefetch_related('crop__crop_species__translations')
            )
            if self._bed_ids is not None:
                plans = plans.filter(bed_id__in=self._bed_ids)
            by_bed: dict[int, list[BedOccupancy]] = defaultdict(list)
            plans = list(plans)
            self._bed_areas = bed_area_timelines({plan.bed_id: plan.bed for plan in plans}.values())
            for plan in plans:
                by_bed[plan.bed_id].append(build_occupancy(
                    rule=self.rule,
                    start=plan.operational_start_date,
                    harvest_start=occupancy_harvest_start(plan),
                    end=plan.occupied_until,
                    area_sqm=plan.area_usage_sqm,
                    plan_id=plan.pk,
                    crop_id=plan.crop_id,
                    crop_label=self._crop_label(plan.crop) if plan.crop is not None else '',
                ))
            self._by_bed = dict(by_bed)
        return self._by_bed

    def plan_overlaps(self, plan: PlantingPlan) -> list[HarvestOverlap]:
        """The harvest overlaps of a saved plan, as stored."""
        if plan.bed_id is None or plan.operational_start_date is None:
            return []
        occupancies = self._load().get(plan.bed_id, [])
        candidate = next((item for item in occupancies if item.plan_id == plan.pk), None)
        if candidate is None:
            return []
        others = [item for item in occupancies if item is not candidate]
        return find_harvest_overlaps(candidate, others, self._bed_areas.get(plan.bed_id))

    def occupancies_for_bed(self, bed_id: int) -> tuple[BedOccupancy, ...]:
        """Existing and continuing plantings used to check proposed copies."""
        return tuple(self._load().get(bed_id, ()))

    def candidate_overlaps(
        self,
        bed: Bed,
        *,
        start: date,
        harvest_start: date | None,
        end: date | None,
        area_sqm: Decimal | None,
        exclude_plan_id: int | None = None,
    ) -> list[HarvestOverlap]:
        """The harvest overlaps a plan with these (unsaved) values would have."""
        candidate = build_occupancy(
            rule=self.rule, start=start, harvest_start=harvest_start, end=end,
            area_sqm=area_sqm, plan_id=exclude_plan_id,
        )
        others = [
            item for item in self._load().get(bed.pk, [])
            if exclude_plan_id is None or item.plan_id != exclude_plan_id
        ]
        self._load()
        timeline = self._bed_areas.get(bed.pk) or bed_area_timelines([bed])[bed.pk]
        return find_harvest_overlaps(candidate, others, timeline)
