"""Correct saved plant positions across growing areas: split, merge and harvest shares.

Moving a saved plant corrects where it is recorded; it is not a transplant.
Plants that stay keep the source plan. Plants that end up under another parent
join the single compatible plan there, or form a plan with the same planned and
recorded values. Each harvest allocation of the source is divided among the
resulting groups in proportion to their plant counts. See
docs/architecture-overview.md (Graphic individual plants).
"""

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from django.db.models import Q

from farm.history.records import _serialize_instance
from farm.models import (
    CropLoss,
    EntityRevision,
    HarvestAllocation,
    NoteAttachment,
    PlantingPlan,
    Task,
)
from farm.models.crop_losses import CropLossType, CropLossUnit
from farm.services.harvests import divide_by_plant_count
from farm.services.seasons import PLANTING_PLAN_COPY_FIELDS
from farm.services.tasks import generate_plan_tasks, generated_task_untouched

from .individual_graphic import GraphicScene, IndividualGraphicConflict, plan_parent_key
from .individual_move_records import check_move_parent, linked_records
from .individual_move_state import MoveState, align_move_states, capture_move_state
from .individual_planting import MAX_INDIVIDUAL_POSITIONS

MAX_PLANT_COUNT = 2_147_483_647
ParentKey = tuple[str, int]

# Placement, identity and parent-specific values; every other column must match.
_UNMATCHED_FIELDS = frozenset({
    'id', 'created_at', 'updated_at', 'created_by_id', 'updated_by_id',
    'bed_id', 'parcel_id', 'site_id', 'individual_bed', 'individual_count',
    'individual_positions', 'parcel_rotation_basis', 'rotation_conflict_accepted_at',
    'rotation_conflict_accepted_by_id', 'copied_from_plan_id',
})
# A plan created for moved plants keeps the planned and the recorded values.
_SPLIT_COPY_FIELDS = (
    *PLANTING_PLAN_COPY_FIELDS, *sorted(PlantingPlan.ACTUAL_DATE_FIELDS),
    'harvest_occurrence_actuals', 'harvest_window_overrides', 'copied_from_plan_id',
)
_REGENERATED_ORIGINS = ('automatic', 'template')


def matched_settings() -> tuple[str, ...]:
    return tuple(
        column.attname for column in PlantingPlan._meta.concrete_fields
        if column.attname not in _UNMATCHED_FIELDS
    )


def is_regenerated_task(task: Task) -> bool:
    """Generated work without user input; the task service recreates it for every plan."""
    return task.origin in _REGENERATED_ORIGINS and (task.deleted_at is not None or (
        task.status == 'pending' and not task.due_date_overridden and task.assigned_to_id is None
        and generated_task_untouched(task)
    ))


def _parent_columns(key: ParentKey) -> dict[str, Any]:
    kind, pk = key
    return {
        'bed_id': pk if kind == 'bed' else None,
        'parcel_id': pk if kind == 'field' else None,
        'site_id': pk if kind == 'location' else None,
        'individual_bed': kind == 'bed',
    }


def _parent_filter(key: ParentKey) -> Q:
    kind, pk = key
    if kind == 'bed':
        return Q(individual_bed=True, bed_id=pk)
    return Q(parcel_id=pk) if kind == 'field' else Q(site_id=pk)


@dataclass
class _Group:
    key: ParentKey
    stems: list[dict[str, Any]]
    count: int
    target: PlantingPlan | None = None
    plan: PlantingPlan | None = None


@dataclass
class MoveResult:
    plans: list[PlantingPlan]
    retired: list[int] = field(default_factory=list)
    split: bool = False
    merged: bool = False
    harvest_shares: bool = False
    state: dict[str, MoveState] | None = None

    @property
    def summary(self) -> dict[str, bool]:
        return {'split': self.split, 'merged': self.merged, 'harvest_shares': self.harvest_shares}

    @property
    def public_context(self) -> dict[str, Any]:
        """Batch context shown in project history (keys without a leading underscore)."""
        context: dict[str, Any] = {'individual_move': True}
        if self.harvest_shares:
            context['harvest_allocation'] = 'plant_count'
        return context


class _Blocked:
    """A move whose records cannot be represented by any split stops with those records."""

    def __init__(self, plan: PlantingPlan, destinations: list[str], moved: int) -> None:
        self.plan, self.destinations, self.moved = plan, destinations, moved

    def conflict(self, records: list[dict[str, Any]]) -> IndividualGraphicConflict:
        error = IndividualGraphicConflict('individual_split_protected')
        error.detail['assessment'] = {
            'plan': self.plan.pk,
            'crop': str(self.plan.crop) if self.plan.crop else '',
            'source': self.plan.placement_parent.name,
            'destinations': self.destinations,
            'total': self.plan.individual_total,
            'moved': self.moved,
            'records': [
                {**record, 'key': f"{record['kind']}:{record['id']}"} for record in records
            ],
            # Deprecated: confirmations were removed in #2126; open tabs read null as blocked.
            'token': None,
        }
        return error


def _harvest_fact(allocation: HarvestAllocation, action: str) -> dict[str, Any]:
    return {
        'kind': 'harvest', 'id': allocation.pk, 'record_id': allocation.harvest_id,
        'date': allocation.harvest.date, 'quantity': allocation.quantity,
        'unit': allocation.harvest.unit, 'area_sqm': allocation.harvested_area_sqm,
        'action': action,
    }


def _loss_fact(loss: CropLoss) -> dict[str, Any]:
    return {
        'kind': 'loss', 'id': loss.pk, 'date': loss.date, 'loss_type': loss.loss_type,
        'unit': loss.extent_unit, 'quantity': loss.extent_value, 'cause': loss.cause,
        'action': 'lossScope',
    }


def _lock_candidates(
    source: PlantingPlan, key: ParentKey, excluded_targets: frozenset[int],
) -> list[PlantingPlan]:
    candidates = list(
        PlantingPlan.objects.select_for_update(of=('self',)).filter(
            _parent_filter(key), project_id=source.project_id, season_id=source.season_id,
            crop_id=source.crop_id, planting_date=source.planting_date,
            cultivation_type=source.cultivation_type,
        ).exclude(pk__in=excluded_targets | {source.pk}).order_by('pk')
    )
    ids = [plan.pk for plan in candidates]
    # Lock the commitments as well, so eligibility cannot change before the write.
    for model in (Task, HarvestAllocation, CropLoss, NoteAttachment):
        list(model.objects.select_for_update().filter(planting_plan_id__in=ids)
             .order_by('pk').values_list('pk', flat=True))
    return candidates


def _eligible(
    candidate: PlantingPlan, settings: dict[str, Any], group: _Group,
    allocations: list[HarvestAllocation],
) -> bool:
    if any(getattr(candidate, name) != value for name, value in settings.items()):
        return False
    if (len(candidate.individual_positions) + len(group.stems) > MAX_INDIVIDUAL_POSITIONS
            or candidate.individual_total + group.count > MAX_PLANT_COUNT):
        return False
    if (candidate.crop_losses.exists() or candidate.attachments.exists()
            or any(not is_regenerated_task(task)
                   for task in candidate.tasks.select_related('template'))):
        return False
    existing = {row.harvest_id: row for row in candidate.harvest_allocations.all()}
    # An added share must not mix a recorded harvested area with a missing one.
    return all(
        (existing[row.harvest_id].harvested_area_sqm is None) == (row.harvested_area_sqm is None)
        for row in allocations if row.harvest_id in existing
    )


def _merge_target(
    source: PlantingPlan, group: _Group, canopy: Decimal | None,
    allocations: list[HarvestAllocation], excluded_targets: frozenset[int],
) -> PlantingPlan | None:
    """The one compatible plan at the destination; none if there is none or several."""
    settings = {name: getattr(source, name) for name in matched_settings()}
    settings['estimated_canopy_diameter_m'] = canopy
    eligible = [
        plan for plan in _lock_candidates(source, group.key, excluded_targets)
        if _eligible(plan, settings, group, allocations)
    ]
    return eligible[0] if len(eligible) == 1 else None


def _retirable(
    losses: list[CropLoss], attachments: list[NoteAttachment], tasks: list[Task],
) -> bool:
    return not losses and not attachments and all(is_regenerated_task(task) for task in tasks)


def _choose_keeper(moved: list[_Group], retirable: bool) -> _Group | None:
    """Keep the source plan for a group without a merge target, or retire it if it is empty."""
    free = next((group for group in moved if group.target is None), None)
    if free is not None or retirable:
        return free
    moved[0].target = None
    return moved[0]


def _check_losses(blocked: _Blocked, losses: list[CropLoss], kept: int, total: int) -> None:
    """Losses stay with the source plan; refuse a split that would change what they state."""
    if kept == total:
        return
    conflicts = [
        loss for loss in losses
        if loss.loss_type == CropLossType.TOTAL or loss.extent_unit == CropLossUnit.PERCENT or (
            loss.extent_unit == CropLossUnit.PLANTS and loss.extent_value > kept
        )
    ]
    if conflicts:
        raise blocked.conflict([_loss_fact(loss) for loss in conflicts])


def _harvest_shares(
    blocked: _Blocked, allocations: list[HarvestAllocation], groups: list[_Group],
) -> dict[int, list[tuple[Decimal, Decimal | None]]]:
    counts = [group.count for group in groups]
    shares, unrepresentable = {}, []
    for row in allocations:
        quantities = divide_by_plant_count(row.quantity, counts)
        areas = (divide_by_plant_count(row.harvested_area_sqm, counts)
                 if row.harvested_area_sqm is not None else [None] * len(groups))
        if any(value is not None and value <= 0 for value in (*quantities, *areas)):
            unrepresentable.append(row)
        shares[row.pk] = list(zip(quantities, areas, strict=True))
    if unrepresentable:
        raise blocked.conflict([_harvest_fact(row, 'harvestPrecision') for row in unrepresentable])
    return shares


class _Writer:
    """Record a revision for every row the move writes."""

    def __init__(self, view: Any) -> None:
        self.view = view

    def update(self, instance: Any, **values: Any) -> Any:
        before = _serialize_instance(instance)
        for name, value in values.items():
            setattr(instance, name, value)
        fields = [*values, 'updated_at']
        if isinstance(instance, PlantingPlan):
            instance.updated_by = self.view.request.user
            fields.append('updated_by')
        instance.save(update_fields=fields)
        self.view.record_revision(instance, EntityRevision.ACTION_UPDATED, previous_snapshot=before)
        return instance

    def created(self, instance: Any) -> Any:
        self.view.record_revision(instance, EntityRevision.ACTION_CREATED)
        return instance

    def delete(self, instance: Any) -> None:
        self.view.record_revision(instance, EntityRevision.ACTION_DELETED)
        instance.delete()


def _new_plan(view: Any, source: PlantingPlan, group: _Group, explicit: bool,
              canopy: Decimal | None) -> PlantingPlan:
    values = {name: getattr(source, name) for name in _SPLIT_COPY_FIELDS}
    values.update(
        _parent_columns(group.key),
        individual_count=group.count if explicit else None,
        estimated_canopy_diameter_m=canopy,
        individual_positions=group.stems,
        parcel_rotation_basis={},
        project_id=source.project_id,
        season_id=source.season_id,
        created_by=view.request.user,
        updated_by=view.request.user,
    )
    # bulk_create skips save(), which would recalculate the copied harvest dates.
    created = PlantingPlan.objects.bulk_create([PlantingPlan(**values)])[0]
    plan = PlantingPlan.objects.get(pk=created.pk)
    generate_plan_tasks(plan)
    return plan


def _write_groups(
    writer: _Writer, source: PlantingPlan, groups: list[_Group], keeper: _Group | None,
    explicit: bool, canopy: Decimal | None,
) -> None:
    for group in groups:
        if group is keeper:
            parent = {} if group.key == plan_parent_key(source) else _parent_columns(group.key)
            group.plan = writer.update(
                source, individual_positions=group.stems, estimated_canopy_diameter_m=canopy,
                individual_count=group.count if explicit else None, **parent,
            )
        elif group.target is not None:
            target = group.target
            exact = target.individual_count is not None or explicit
            group.plan = writer.update(
                target, individual_positions=[*target.individual_positions, *group.stems],
                individual_count=target.individual_total + group.count if exact else None,
            )
        else:
            group.plan = writer.created(_new_plan(writer.view, source, group, explicit, canopy))


def _write_allocations(
    writer: _Writer, allocations: list[HarvestAllocation], groups: list[_Group],
    keeper: _Group | None, shares: dict[int, list[tuple[Decimal, Decimal | None]]],
) -> None:
    for row in allocations:
        for group, (quantity, area) in zip(groups, shares[row.pk], strict=True):
            if group is keeper:
                if (quantity, area) != (row.quantity, row.harvested_area_sqm):
                    writer.update(row, quantity=quantity, harvested_area_sqm=area)
                continue
            existing = HarvestAllocation.objects.filter(
                harvest_id=row.harvest_id, planting_plan=group.plan,
            ).first()
            if existing is not None:
                writer.update(
                    existing, quantity=existing.quantity + quantity,
                    harvested_area_sqm=None if area is None else existing.harvested_area_sqm + area,
                )
            else:
                writer.created(HarvestAllocation.objects.create(
                    project_id=row.project_id, harvest_id=row.harvest_id,
                    planting_plan=group.plan, quantity=quantity, harvested_area_sqm=area,
                ))
        if keeper is None:
            writer.delete(row)


def _retire(writer: _Writer, source: PlantingPlan, tasks: list[Task]) -> None:
    """Every plant joined other plans; drop regenerated work, then the empty plan."""
    for task in tasks:
        writer.delete(task)
    writer.delete(source)


def reassign_plants(
    view: Any, source: PlantingPlan, scene: GraphicScene, *,
    kept: list[dict[str, Any]], remaining: int, groups: dict[ParentKey, list[dict[str, Any]]],
    explicit: bool, canopy: Decimal | None, population_changed: bool, consolidate: bool,
    excluded_targets: frozenset[int] = frozenset(),
) -> MoveResult:
    """Apply one cross-parent correction atomically and return its exact before/after state.

    Without `consolidate` (deprecated, see `consolidate_field`) the source plan is never
    retired: a whole plan keeps its ID instead of joining a matching plan.
    """
    for kind, pk in groups:
        check_move_parent(source, kind, scene.area((kind, pk)).entity)
    allocations, losses, attachments, tasks = linked_records(source)
    blocked = _Blocked(
        source, [scene.area(key).entity.name for key in groups],
        moved=sum(len(stems) for stems in groups.values()),
    )
    if population_changed and allocations:
        # Shares need one plant population; save added or removed plants separately.
        raise blocked.conflict([_harvest_fact(row, 'separateEdits') for row in allocations])
    moved = [_Group(key, stems, len(stems)) for key, stems in groups.items()]
    for group in moved:
        group.target = _merge_target(source, group, canopy, allocations, excluded_targets)
    kept_group = _Group(plan_parent_key(source), kept, remaining) if remaining else None
    retirable = consolidate and _retirable(losses, attachments, tasks)
    keeper = kept_group or _choose_keeper(moved, retirable)
    resulting = [group for group in (kept_group, *moved) if group is not None]
    _check_losses(blocked, losses, keeper.count if keeper else 0, sum(g.count for g in resulting))
    shares = _harvest_shares(blocked, allocations, resulting)

    source_id = source.pk
    targets = [group.target.pk for group in moved if group.target is not None]
    before = capture_move_state(source.project, [source_id, *targets])
    writer = _Writer(view)
    _write_groups(writer, source, resulting, keeper, explicit, canopy)
    _write_allocations(writer, allocations, resulting, keeper, shares)
    if keeper is None:
        _retire(writer, source, tasks)
    plans = list({group.plan.pk: group.plan for group in resulting}.values())
    after = capture_move_state(source.project, [plan.pk for plan in plans], keys=before)
    align_move_states(before, after)
    return MoveResult(
        plans=plans,
        retired=[] if keeper else [source_id],
        split=any(group.target is None and group is not keeper for group in moved),
        merged=bool(targets),
        harvest_shares=bool(allocations) and len(resulting) > 1,
        state={'before': before, 'after': after},
    )
