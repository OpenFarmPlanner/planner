"""Preview and apply one parcel-group step to unsaved planting plan copies."""

import json
from collections import defaultdict
from collections.abc import Iterable
from copy import copy
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from hashlib import sha256

from farm.measurements import AREA_PLACES
from farm.models import Bed, PlantingPlan, Season
from farm.planning.individual_planting import positions_fit_parent
from farm.services.bed_capacity import (
    BedOccupancy,
    HarvestOverlapIndex,
    build_occupancy,
    occupancy_harvest_start,
)
from farm.services.crop_inheritance import GeneralCropIndex, build_general_crop_index
from farm.services.crop_rotation import (
    COPY_CONFLICTS_KEEP,
    RotationService,
    check_season_copies,
    preview_season_copy,
)
from farm.services.growing_area_geometry import (
    AreaTimeline,
    AvailabilityIndex,
    bed_area_timelines,
)
from farm.services.parcel_rotation import ordered_group, rotation_group_queryset
from farm.services.plant_count import compute_plan_plant_count
from farm.services.plant_layouts import layout_inside, layouts_intersect
from farm.services.seed_demand import preview_plan_seed_demand
from farm.services.tasks import plan_event_dates

PlanPair = tuple[PlantingPlan, PlantingPlan]
# Copied areas are rounded to hundredths of a square metre. Exact areas entered in feet
# (docs/units.md) keep their precision, or a covered bed would seem over capacity.
AREA_UNITS = 100
EXACT_AREA_UNITS = 10 ** AREA_PLACES


@dataclass
class AreaAllocation:
    source: PlantingPlan
    plan: PlantingPlan
    original_area: Decimal
    original_bed_area: Decimal
    raw_units: Fraction
    start: date
    end: date
    units: int
    fixed: bool = False


def _area_units(areas: Iterable[Decimal | None]) -> int:
    """Units per square metre in which all given areas are divided without loss."""
    exact = any(area is not None and (area * AREA_UNITS) % 1 for area in areas)
    return EXACT_AREA_UNITS if exact else AREA_UNITS


@dataclass
class ParcelRotationPreview:
    pairs: list[PlanPair]
    summary: dict


class ParcelRotationConflict(Exception):
    def __init__(self, summary: dict):
        super().__init__('Parcel rotation preview is invalid or has changed.')
        self.summary = summary


def _reference_area(source: PlantingPlan, source_bed: Bed) -> tuple[Decimal, Decimal]:
    """Keep the exact fraction across copies until the current assignment or area changes."""
    basis = source.parcel_rotation_basis
    if basis.get('bed_id') == source_bed.pk:
        try:
            matches = (
                Decimal(basis['last_area_sqm']) == source.area_usage_sqm
                and Decimal(basis['last_bed_area_sqm']) == source_bed.area_sqm
            )
            original_area = Decimal(basis['area_sqm'])
            original_bed_area = Decimal(basis['bed_area_sqm'])
            if (
                matches
                and original_area.is_finite()
                and original_area >= 0
                and original_bed_area.is_finite()
                and original_bed_area > 0
            ):
                return original_area, original_bed_area
        except (InvalidOperation, KeyError, TypeError, ValueError):
            pass
    return source.area_usage_sqm, source_bed.area_sqm


def _occupancy(
    plan: PlantingPlan, index: HarvestOverlapIndex, crops: GeneralCropIndex
) -> BedOccupancy:
    events = plan_event_dates(plan, crops)
    return build_occupancy(
        rule=index.rule,
        start=plan.planting_date,
        harvest_start=None if plan.clearing_date else events.get('harvest_start'),
        end=plan.clearing_date or events.get('harvest_end'),
        area_sqm=plan.area_usage_sqm,
    )


def _allocate_area(
    allocations: list[AreaAllocation],
    existing: tuple[BedOccupancy, ...],
    capacity: Decimal,
    area_units: int,
) -> bool:
    """Distribute area units deterministically without rounding a covered bed over capacity."""
    starts = {item.start for item in allocations}
    first, last = min(starts), max(item.end for item in allocations)
    days = sorted(starts | {item.start for item in existing if first <= item.start <= last})
    active = [[item for item in allocations if item.start <= day <= item.end] for day in days]
    limits = [
        int(
            (
                capacity
                - sum((item.area_sqm for item in existing if item.firmly_covers(day)), Decimal(0))
            )
            * area_units
        )
        for day in days
    ]
    if any(
        sum((item.raw_units for item in items), Fraction()) > cap
        for items, cap in zip(active, limits, strict=True)
        if items
    ):
        return False
    totals = [sum(item.units for item in items) for items in active]
    desired = [round(sum((item.raw_units for item in items), Fraction())) for items in active]
    for item in sorted(allocations, key=lambda row: (row.units - row.raw_units, row.source.pk)):
        if item.fixed or item.units == item.raw_units:
            continue
        affected = [i for i, day in enumerate(days) if item.start <= day <= item.end]
        if all(totals[i] < limits[i] for i in affected) and any(
            totals[i] < desired[i] for i in affected
        ):
            item.units += 1
            for i in affected:
                totals[i] += 1
    return all(item.raw_units == 0 or item.units > 0 for item in allocations)


def _move_area(
    plan: PlantingPlan,
    bed: Bed,
    units: int,
    original_area: Decimal,
    original_bed_area: Decimal,
    area_units: int,
) -> None:
    plan.area_usage_sqm = Decimal(units) / area_units
    plan.parcel_rotation_basis = {
        'bed_id': bed.pk,
        'area_sqm': str(original_area),
        'bed_area_sqm': str(original_bed_area),
        'last_area_sqm': str(plan.area_usage_sqm),
        'last_bed_area_sqm': str(bed.area_sqm),
    }


def _describe_move(
    source: PlantingPlan,
    plan: PlantingPlan,
    crop_index: GeneralCropIndex,
    requirement: tuple[Decimal | None, str | None],
) -> dict:
    events = plan_event_dates(plan, crop_index)
    return {
        'source_plan_id': source.pk,
        'crop': str(plan.crop) if plan.crop else '',
        'source_bed_id': source.bed_id,
        'source_bed': source.bed.name,
        'target_bed_id': plan.bed_id,
        'target_bed': plan.bed.name,
        'old_area_sqm': source.area_usage_sqm,
        'new_area_sqm': plan.area_usage_sqm,
        'old_plant_count': compute_plan_plant_count(source, crop_index).count,
        'new_plant_count': compute_plan_plant_count(plan, crop_index).count,
        'quantity_override': plan.quantity,
        'seed_requirement': requirement[0],
        'seed_unit': requirement[1],
        'planting_date': plan.planting_date,
        'harvest_date': events.get('harvest_start'),
        'harvest_end_date': events.get('harvest_end'),
        'planned_sowing_date': events.get('sowing'),
        'planned_propagation_start_date': events.get('propagation_start'),
        'clearing_date': plan.clearing_date,
        'layout_kept': bool(plan.layout),
    }


def _describe_without_bed(
    source: PlantingPlan,
    plan: PlantingPlan,
    crop_index: GeneralCropIndex,
) -> dict:
    events = plan_event_dates(plan, crop_index)
    return {
        'source_plan_id': source.pk,
        'crop': str(plan.crop) if plan.crop else '',
        'source_bed_id': source.bed_id,
        'source_bed': source.bed.name,
        'area_sqm': plan.area_usage_sqm,
        'planting_date': plan.planting_date,
        'planned_sowing_date': events.get('sowing'),
    }


def _describe_skipped_individual(source: PlantingPlan, plan: PlantingPlan) -> dict:
    return {
        'source_plan_id': source.pk,
        'crop': str(plan.crop) if plan.crop else '',
        'source_bed_id': source.bed_id,
        'source_bed': source.bed.name,
        'individual_count': source.individual_total,
        'planting_date': plan.planting_date,
    }


def _map_groups(
    project,
) -> tuple[dict[int, tuple[Bed, Bed | None]], list[dict], list[dict], list]:
    beds: dict[int, tuple[Bed, Bed | None]] = {}
    mappings: list[dict] = []
    issues: list[dict] = []
    bed_orders: list = []
    for model in rotation_group_queryset(project):
        group = ordered_group(model)
        if len(group.parcels) < 2:
            continue
        bed_orders.append(
            (model.pk, [(p.member.field_id, [bed.pk for bed in p.beds]) for p in group.parcels])
        )
        for source, target in zip(
            group.parcels, (*group.parcels[1:], group.parcels[0]), strict=True
        ):
            mappings.append(
                {
                    'group': model.name,
                    'source_parcel_id': source.member.field_id,
                    'source_parcel': source.member.field.name,
                    'target_parcel_id': target.member.field_id,
                    'target_parcel': target.member.field.name,
                }
            )
            for position, source_bed in enumerate(source.beds):
                target_bed = target.beds[position] if position < len(target.beds) else None
                beds[source_bed.pk] = (source_bed, target_bed)
    return beds, mappings, issues, bed_orders


def _conflicting_rotated_copies(pairs, mapping, service) -> set[int]:
    """Source plans whose copy breaks the crop rotation on its rotated bed.

    The check only needs the rotated beds, not the scaled areas, and runs on all
    copies together, exactly like the conflict treatment at execution. Plans
    whose source bed has no counterpart are copied without a bed (or dropped if
    individual) and cannot conflict on a rotated bed.
    """
    rotated = []
    for source, proposed in pairs:
        match = mapping.get(source.bed_id)
        if match is not None and match[1] is None and source.individual_bed:
            continue
        plan = copy(proposed)
        if match is not None:
            plan.bed = match[1]
        rotated.append((source, plan))
    return {
        source.pk
        for (source, _), result in zip(rotated, check_season_copies(service, rotated), strict=True)
        if result.is_conflict
    }


def _existing_bed_layouts(
    project, target_bed_ids: set[int], index: HarvestOverlapIndex,
) -> dict[int, list[tuple[date, date, dict]]]:
    """Load existing placed layouts on target beds in one query for overlap checks."""
    bed_layouts: dict[int, list[tuple[date, date, dict]]] = defaultdict(list)
    if not target_bed_ids:
        return bed_layouts
    placed_rows = (
        PlantingPlan.objects
        .filter(
            project_id=project.pk,
            bed_id__in=target_bed_ids,
            operational_start_date__isnull=False,
            season__deleted_at__isnull=True,
        )
        .exclude(layout={})
        .annotate(occupied_until=PlantingPlan.occupancy_end_expression())
        .only(
            'bed_id', 'layout', 'clearing_date',
            'operational_start_date', 'operational_harvest_start_date',
            'operational_harvest_end_date',
        )
    )
    for existing in placed_rows:
        if not existing.layout:
            continue
        e_start = existing.operational_start_date
        e_end = max(e_start, existing.occupied_until or e_start)
        e_firm_end = index.rule.firm_end(e_start, occupancy_harvest_start(existing), e_end)
        bed_layouts[existing.bed_id].append((e_start, e_firm_end, existing.layout))
    return bed_layouts


def _can_keep_rotated_layout(
    source: PlantingPlan,
    rotated_plan: PlantingPlan,
    target_bed: Bed,
    target_day: date,
    availability: AvailabilityIndex,
    bed_layouts: dict[int, list[tuple[date, date, dict]]],
    index: HarvestOverlapIndex,
    crops: GeneralCropIndex,
) -> tuple[bool, tuple[date, date] | None]:
    if not source.layout:
        return False, None
    size = availability.dimensions('bed', target_bed.pk, target_day)
    if not size or not layout_inside(source.layout, *size):
        return False, None
    if rotated_plan.planting_date is None:
        return True, None
    occupancy = _occupancy(rotated_plan, index, crops)
    for e_start, e_firm_end, e_layout in bed_layouts.get(target_bed.pk, ()):
        if (
            e_start <= occupancy.firm_end
            and occupancy.start <= e_firm_end
            and layouts_intersect(source.layout, e_layout)
        ):
            return False, None
    return True, (occupancy.start, occupancy.firm_end)


def _queue_scaled_allocation(
    source: PlantingPlan,
    rotated_plan: PlantingPlan,
    source_bed: Bed,
    target_bed: Bed,
    index: HarvestOverlapIndex,
    crops: GeneralCropIndex,
    allocations: dict[int, list[AreaAllocation]],
    issues: list[dict],
    area_units: int,
) -> None:
    if not source_bed.area_sqm or not target_bed.area_sqm:
        issues.append(
            {'code': 'missing_bed_area', 'bed': target_bed.name, 'source_bed': source_bed.name}
        )
        return
    if source.area_usage_sqm is None:
        return
    original_area, original_bed = _reference_area(source, source_bed)
    ideal = Fraction(original_area) * Fraction(target_bed.area_sqm)
    units = ideal * area_units / Fraction(original_bed)
    if rotated_plan.planting_date is None:
        # Undated drafts do not reserve time on a bed.
        if units > target_bed.area_sqm * area_units:
            issues.append(_bed_capacity_issue(target_bed))
        else:
            rounded = max(int(units > 0), round(units))
            _move_area(
                rotated_plan, target_bed, rounded, original_area, original_bed, area_units,
            )
        return
    occupancy = _occupancy(rotated_plan, index, crops)
    allocations[target_bed.pk].append(
        AreaAllocation(
            source,
            rotated_plan,
            original_area,
            original_bed,
            units,
            occupancy.start,
            occupancy.firm_end,
            int(units),
        )
    )


def _queue_kept_layout_allocation(
    source: PlantingPlan,
    rotated_plan: PlantingPlan,
    source_bed: Bed,
    target_bed: Bed,
    index: HarvestOverlapIndex,
    crops: GeneralCropIndex,
    allocations: dict[int, list[AreaAllocation]],
    issues: list[dict],
    area_units: int,
) -> None:
    """Keep the layout's unscaled area and check bed capacity against it."""
    rotated_plan.layout = dict(source.layout)
    rotated_plan.parcel_rotation_basis = {}
    if source.area_usage_sqm is None or not target_bed.area_sqm:
        return
    if rotated_plan.planting_date is None:
        if source.area_usage_sqm > target_bed.area_sqm:
            issues.append(_bed_capacity_issue(target_bed))
        return
    raw_units = Fraction(source.area_usage_sqm) * area_units
    occupancy = _occupancy(rotated_plan, index, crops)
    allocations[target_bed.pk].append(
        AreaAllocation(
            source,
            rotated_plan,
            source.area_usage_sqm,
            source_bed.area_sqm or target_bed.area_sqm,
            raw_units,
            occupancy.start,
            occupancy.firm_end,
            int(raw_units),
            fixed=True,
        )
    )


def _place_on_matched_bed(
    source: PlantingPlan,
    rotated_plan: PlantingPlan,
    source_bed: Bed,
    target_bed: Bed,
    proposed: PlantingPlan,
    availability: AvailabilityIndex,
    bed_layouts: dict[int, list[tuple[date, date, dict]]],
    index: HarvestOverlapIndex,
    crops: GeneralCropIndex,
    allocations: dict[int, list[AreaAllocation]],
    issues: list[dict],
    area_units: int,
) -> None:
    """Apply the individual check, layout retention, or a scaled allocation."""
    if source.individual_bed:
        if not positions_fit_parent(target_bed, source.individual_positions):
            issues.append({
                'code': 'bed_placement_incompatible', 'bed': target_bed.name,
                'source_bed': source_bed.name,
            })
        return
    target_day = proposed.planting_date or proposed.season.start_date
    if source.layout:
        kept, period = _can_keep_rotated_layout(
            source, rotated_plan, target_bed, target_day,
            availability, bed_layouts, index, crops,
        )
        if kept:
            if period is not None:
                bed_layouts[target_bed.pk].append((*period, source.layout))
            _queue_kept_layout_allocation(
                source, rotated_plan, source_bed, target_bed,
                index, crops, allocations, issues, area_units,
            )
            return
        rotated_plan.layout = {}
    _queue_scaled_allocation(
        source, rotated_plan, source_bed, target_bed, index, crops, allocations, issues,
        area_units,
    )


def _build_rotated_pairs(pairs, mapping, index, issues, crops, excluded=frozenset()):
    """Rotate the copies; `excluded` copies get their bed but no area or capacity check.

    Excluded copies are the crop-rotation conflicts the user copies without a bed
    or skips, so they never occupy the rotated bed. Area plans whose source bed
    has no counterpart are copied without a bed (unscaled); individual bed plans
    without a counterpart are dropped and returned separately.
    """
    rotated = []
    without_bed: list[PlanPair] = []
    skipped_individuals: list[PlanPair] = []
    allocations: dict[int, list[AreaAllocation]] = defaultdict(list)
    beds = {bed.pk: bed for pair in mapping.values() for bed in pair if bed is not None}
    sizes = bed_area_timelines(beds.values())
    area_units = _area_units([
        *(source.area_usage_sqm for source, _ in pairs), *(bed.area_sqm for bed in beds.values()),
    ])
    project = next(iter(beds.values())).project if beds else None
    availability = AvailabilityIndex(project, beds=beds) if beds else None
    has_placed_rotated = any(
        source.layout
        and not source.individual_bed
        and source.pk not in excluded
        and source.bed_id in mapping
        and mapping[source.bed_id][1] is not None
        for source, _ in pairs
    )
    target_bed_ids = {pair[1].pk for pair in mapping.values() if pair[1] is not None}
    bed_layouts = (
        _existing_bed_layouts(project, target_bed_ids, index)
        if has_placed_rotated and project is not None
        else {}
    )
    for source, proposed in pairs:
        match = mapping.get(source.bed_id)
        if match is None:
            rotated.append((source, proposed))
            continue
        source_bed, target_bed = match
        if target_bed is None:
            if source.individual_bed:
                skipped_individuals.append((source, proposed))
                continue
            unassigned = copy(proposed)
            unassigned.bed = None
            unassigned.layout = {}
            unassigned.parcel_rotation_basis = {}
            without_bed.append((source, unassigned))
            rotated.append((source, unassigned))
            continue
        rotated_plan = copy(proposed)
        rotated_plan.bed = target_bed
        dated = (
            None
            if source.pk in excluded
            else _dated_rotation_beds(
                source, proposed, (source_bed, target_bed), sizes, availability, issues,
            )
        )
        if dated is not None:
            source_bed, target_bed = dated
            rotated_plan.bed = target_bed
            _place_on_matched_bed(
                source, rotated_plan, source_bed, target_bed, proposed,
                availability, bed_layouts, index, crops, allocations, issues, area_units,
            )
        rotated.append((source, rotated_plan))
    _apply_allocations(allocations, index, issues, area_units)
    return rotated, without_bed, skipped_individuals


def _dated_rotation_beds(
    source: PlantingPlan, proposed: PlantingPlan, match: tuple[Bed, Bed],
    sizes: dict[int, AreaTimeline], availability: AvailabilityIndex, issues: list[dict],
) -> tuple[Bed, Bed] | None:
    """Each side's recorded size on its own date, or None for an unavailable target (#1634).

    The source bed counts when the plan grew there, the target bed when the
    copy would occupy it.
    """
    source_bed, target_bed = match
    target_day = proposed.planting_date or proposed.season.start_date
    if not availability.available('bed', target_bed.pk, target_day):
        issues.append({'code': 'bed_unavailable', 'bed': target_bed.name})
        return None
    source_day = source.planting_date or target_day
    return _dated_bed(source_bed, sizes, source_day), _dated_bed(target_bed, sizes, target_day)


def _dated_bed(bed: Bed, sizes: dict[int, AreaTimeline], day: date) -> Bed:
    """The same bed carrying its capacity area on ``day``."""
    dated = copy(bed)
    dated.area_sqm = sizes[bed.pk].capacity_at(day)
    return dated


def _bed_capacity_issue(bed: Bed) -> dict:
    return {'code': 'bed_capacity', 'bed': bed.name, 'parcel': bed.field.name}


def _apply_allocations(
    allocations: dict[int, list[AreaAllocation]], index: HarvestOverlapIndex,
    issues: list[dict], area_units: int,
) -> None:
    for bed_id, rows in allocations.items():
        # Copies on one bed may fall into differently sized intervals.
        bed = min((row.plan.bed for row in rows), key=lambda item: item.area_sqm)
        if not _allocate_area(rows, index.occupancies_for_bed(bed_id), bed.area_sqm, area_units):
            issues.append(_bed_capacity_issue(bed))
            continue
        for row in rows:
            if row.fixed:
                continue
            _move_area(
                row.plan, bed, row.units, row.original_area, row.original_bed_area, area_units,
            )


def preview_parcel_rotation(
    source: Season,
    target: Season,
    pairs: list[PlanPair],
    *,
    preceding: bool,
    requested: bool | None,
    continuing_count: int,
    language_code: str = 'de',
    rotation_conflicts: str = COPY_CONFLICTS_KEEP,
) -> ParcelRotationPreview:
    """Preview one rotation step for the copies that keep a bed.

    `rotation_conflicts` is the crop-rotation conflict treatment of the copy
    (`farm.services.crop_rotation`). With `without_bed` or `skip`, conflicting
    copies are not placed on their rotated bed, so they take no area there and
    cause no capacity issue; they still count in the crop-rotation summary.
    """
    mapping, mappings, issues, bed_orders = _map_groups(source.project)
    available = preceding and bool(mappings) and not issues
    summary = {
        'eligible': preceding,
        'available': available,
        'enabled': False,
        'mappings': mappings,
        'issues': issues,
        'moves': [],
        'without_bed_plans': [],
        'skipped_individual_plans': [],
        # Set by callers from the list of plans that lose their placement
        # (`farm.services.seasons.keep_fitting_layouts`).
        'unplaced_layout_count': 0,
        'fingerprint': None,
        'continuing_count': continuing_count,
        'unchanged_count': 0,
    }
    if requested is False or not available:
        return ParcelRotationPreview(pairs, summary)

    def rotation_service() -> RotationService:
        return RotationService(
            source.project_id,
            language_code=language_code,
            region=source.project.region or '',
        )

    excluded = (
        frozenset()
        if rotation_conflicts == COPY_CONFLICTS_KEEP
        else frozenset(_conflicting_rotated_copies(pairs, mapping, rotation_service()))
    )
    target_beds = {
        mapping[plan.bed_id][1].pk
        for plan, _ in pairs
        if plan.bed_id in mapping and mapping[plan.bed_id][1] is not None
    }
    index = HarvestOverlapIndex(source.project_id, bed_ids=target_beds, crop_label=str)
    crop_index = build_general_crop_index(source.project_id)
    rotated, without_bed_pairs, skipped_pairs = _build_rotated_pairs(
        pairs, mapping, index, issues, crop_index, excluded,
    )
    if issues:
        summary['available'] = False
        return ParcelRotationPreview(pairs, summary)

    retained = [(a, b) for a, b in rotated if a.pk not in excluded]
    moved = [(a, b) for a, b in retained if b.bed_id is not None and a.bed_id != b.bed_id]
    demand = preview_plan_seed_demand(source.project, [plan for _, plan in moved], crop_index)
    moves = [
        _describe_move(a, b, crop_index, seeds) for (a, b), seeds in zip(moved, demand, strict=True)
    ]
    without_bed_plans = [_describe_without_bed(a, b, crop_index) for a, b in without_bed_pairs]
    skipped_individual_plans = [_describe_skipped_individual(a, b) for a, b in skipped_pairs]
    crop_rotation = preview_season_copy(rotation_service(), rotated)
    summary.update(
        enabled=True,
        moves=moves,
        without_bed_plans=without_bed_plans,
        skipped_individual_plans=skipped_individual_plans,
        crop_rotation=crop_rotation,
        unchanged_count=sum(
            1 for a, b in retained if b.bed_id is not None and a.bed_id == b.bed_id
        ),
    )
    fingerprint = {
        'source': source.pk,
        'start': target.start_date,
        'end': target.end_date,
        'mappings': mappings,
        'bed_orders': bed_orders,
        'moves': moves,
        'without_bed_plans': without_bed_plans,
        'skipped_individual_plans': skipped_individual_plans,
        'kept_layouts': [(a.pk, b.bed_id, b.layout) for a, b in retained if b.layout],
        'continuing': continuing_count,
        'copies': [
            (a.pk, b.bed_id, b.area_usage_sqm, plan_event_dates(b, crop_index)) for a, b in rotated
        ],
        'individual_copies': [
            (
                a.pk, a.placement_mode, b.bed_id, a.parcel_id, a.individual_positions,
                a.estimated_canopy_diameter_m, b.individual_count,
            )
            for a, b in rotated if a.is_individual
        ],
        'crop_rotation': crop_rotation,
    }
    summary['fingerprint'] = sha256(
        json.dumps(fingerprint, sort_keys=True, default=str).encode()
    ).hexdigest()
    return ParcelRotationPreview(rotated, summary)


def apply_confirmed_parcel_rotation(
    source: Season,
    target: Season,
    pairs: list[PlanPair],
    *,
    preceding: bool,
    continuing_count: int,
    fingerprint: str,
    language_code: str,
    rotation_conflicts: str = COPY_CONFLICTS_KEEP,
) -> list[PlanPair]:
    preview = preview_parcel_rotation(
        source,
        target,
        pairs,
        preceding=preceding,
        requested=True,
        continuing_count=continuing_count,
        language_code=language_code,
        rotation_conflicts=rotation_conflicts,
    )
    if not preview.summary['enabled'] or preview.summary['fingerprint'] != fingerprint:
        raise ParcelRotationConflict(preview.summary)
    return preview.pairs
