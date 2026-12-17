"""The exact cultivation and work affected by a checked growing-area removal."""

from __future__ import annotations

import hashlib
import json
from collections import Counter
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Any, TypedDict, TypeVar

from django.db.models import Model, Q, QuerySet
from django.utils import timezone

from farm.history.project_restore import ProjectStateEncoder, retain_upload_paths
from farm.history.records import _entity_display_name, _entity_type_for, record_entity_revision
from farm.models import (
    BatchOperation,
    CropLoss,
    EntityRevision,
    HarvestAllocation,
    HarvestRecord,
    NoteAttachment,
    PlantingPlan,
    Project,
    Season,
    Task,
)
from farm.planning.crop_layout_consequences import _recorded_events
from farm.services.geometry_changes import (
    GeometryChangeConflict,
    _finished_plans_before,
    _retirement_plans,
    _subtree_plan_filter,
    _task_dependency_summary,
)
from farm.services.growing_area_geometry import AreaKind

RowT = TypeVar('RowT', bound=Model)
Snapshot = dict[str, Any]


class EntryChange(TypedDict):
    """The original row and fingerprint of the state a checked inverse expects."""

    model: str
    before: Snapshot
    after: str


MODELS = (PlantingPlan, Task, HarvestAllocation, CropLoss, NoteAttachment)
MODELS_BY_NAME = {model._meta.model_name: model for model in MODELS}


def snapshot(row: Model) -> Snapshot:
    values = {f.attname: f.value_from_object(row) for f in row._meta.concrete_fields}
    if isinstance(row, NoteAttachment):
        values['image'] = row.image.name
    return json.loads(json.dumps(values, cls=ProjectStateEncoder))


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, cls=ProjectStateEncoder, sort_keys=True).encode()
    ).hexdigest()


def rows(query: QuerySet[RowT], lock: bool) -> list[RowT]:
    if lock:
        query = query.select_for_update(of=('self',))
    return list(query.order_by('pk'))


@dataclass
class RemovalEntries:
    plans: list[PlantingPlan] = field(default_factory=list)
    tasks: list[Task] = field(default_factory=list)
    allocations: list[HarvestAllocation] = field(default_factory=list)
    losses: list[CropLoss] = field(default_factory=list)
    attachments: list[NoteAttachment] = field(default_factory=list)
    unassign_plans: set[int] = field(default_factory=set)
    unassign_tasks: set[int] = field(default_factory=set)
    positioned: set[int] = field(default_factory=set)
    protected_delete: bool = False
    harvest_versions: list[Snapshot] = field(default_factory=list)

    def groups(self) -> tuple[Sequence[Model], ...]:
        return (self.plans, self.tasks, self.allocations, self.losses, self.attachments)

    @classmethod
    def combine(cls, selections: Sequence[RemovalEntries]) -> RemovalEntries:
        result = cls()
        for attr in ('plans', 'tasks', 'allocations', 'losses', 'attachments'):
            distinct = {row.pk: row for item in selections for row in getattr(item, attr)}
            setattr(result, attr, list(distinct.values()))
        for item in selections:
            result.unassign_plans.update(item.unassign_plans)
            result.unassign_tasks.update(item.unassign_tasks)
        return result

    def fingerprint(self, *, eligibility: bool = True) -> str:
        return digest(
            [
                [[snapshot(row) for row in group] for group in self.groups()],
                self.harvest_versions,
                [
                    sorted(self.unassign_plans),
                    sorted(self.unassign_tasks),
                    sorted(self.positioned),
                    self.protected_delete,
                ]
                if eligibility
                else [],
            ]
        )

    def describe_plans(self, summary: dict[str, Any]) -> dict[str, Any]:
        by_id = {row['id']: row for row in summary['results']}
        for plan in self.plans:
            if plan.pk not in by_id:
                continue
            row = by_id[plan.pk]
            row['requires_move'] = plan.pk in self.positioned
            row['facts'] = [{'kind': e['kind'], 'date': e['date']} for e in _recorded_events(plan)]
        for item in self.allocations:
            if row := by_id.get(item.planting_plan_id):
                row['facts'].append(
                    {
                        'kind': 'harvest',
                        'id': item.harvest_id,
                        'date': item.harvest.date,
                        'quantity': item.quantity,
                        'unit': item.harvest.unit,
                    }
                )
        for item in self.losses:
            if row := by_id.get(item.planting_plan_id):
                row['facts'].append({'kind': 'loss', 'id': item.pk, 'date': item.date})
        for item in self.attachments:
            if row := by_id.get(item.planting_plan_id):
                row['facts'].append(
                    {
                        'kind': 'attachment',
                        'id': item.pk,
                        'name': item.caption,
                        'date': item.created_at.date(),
                    }
                )
        return summary

    def consequences(
        self, task_offset: int, page_size: int, seen_tasks: set[int]
    ) -> dict[str, Any]:
        visible = [
            t
            for t in self.tasks
            if t.pk not in seen_tasks
            and t.deleted_at is None
            and not t.suppressed_by_harvest_configuration
        ]
        shown = visible[task_offset : task_offset + page_size]
        seen_tasks.update(t.pk for t in visible)
        display = Counter((task.title, task.season_id, task.due_date) for task in visible)
        possible_collisions = set()
        if len(visible) > page_size:
            schedule_counts = Counter(
                (task.season_id, task.due_date, task.status) for task in visible
            )
            automatic_schedules = {
                (task.season_id, task.due_date, task.status)
                for task in visible if task.origin == 'automatic'
            }
            possible_collisions = {key for key in automatic_schedules if schedule_counts[key] > 1}
        tasks = []
        for task in shown:
            task.same_display_task_count = display[task.title, task.season_id, task.due_date]
            schedule = (task.season_id, task.due_date, task.status)
            summary = _task_dependency_summary(
                task, possible_localized_collision=schedule in possible_collisions,
            )
            tasks.append({**summary, 'status': task.status})
        return {
            'tasks': tasks,
            'task_count': len(visible),
            'plan_count': len(self.plans),
            'unassign_plans': len(self.unassign_plans),
            'unassign_tasks': len(self.unassign_tasks),
            'actuals': sum(len(_recorded_events(plan)) for plan in self.plans),
            'allocations': len(self.allocations),
            'losses': len(self.losses),
            'completed_tasks': sum(task.status == 'completed' for task in visible),
            'attachments': len(self.attachments),
            'delete_restricted': self.protected_delete,
        }


def removal_entries(
    project: Project,
    kind: AreaKind,
    area_id: int,
    season: Season,
    *,
    lock: bool = False,
    extra_plan_ids: Iterable[int] = (),
    extra_task_ids: Iterable[int] = (),
) -> RemovalEntries:
    start = season.start_date
    assigned = PlantingPlan.objects.filter(_subtree_plan_filter(kind, area_id), project=project)
    spanning = _retirement_plans(project, kind, area_id, start)
    scope = (
        Q(season__end_date__gte=start)
        | Q(planting_date__gte=start)
        | Q(pk__in=[p.pk for p in spanning])
    )
    for name in PlantingPlan.ACTUAL_DATE_FIELDS:
        scope |= Q(**{f'{name}__gte': start})
    scope |= Q(harvest_allocations__harvest__date__gte=start) | Q(crop_losses__date__gte=start)
    scope |= Q(tasks__due_date__gte=start) | Q(attachments__created_at__date__gte=start)
    established = list(
        assigned.filter(
            Q(actual_sowing_date__lt=start)
            | Q(actual_transplanting_date__lt=start)
            | Q(actual_harvest_start_date__lt=start)
            | ~Q(harvest_occurrence_actuals={})
            | Q(harvest_allocations__isnull=False)
            | Q(crop_losses__isnull=False)
            | Q(planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL, planting_date__lt=start),
        )
        .select_related('crop')
        .distinct()
    )
    finished = _finished_plans_before(established, project.pk, start)
    scope |= Q(pk__in=[plan.pk for plan in established if plan.pk not in finished])
    plan_ids = assigned.filter(scope).order_by().values('pk')
    plans = rows(
        PlantingPlan.objects.filter(
            Q(pk__in=plan_ids) | Q(pk__in=extra_plan_ids), project=project
        ).select_related('crop', 'bed', 'parcel', 'site', 'season'),
        lock,
    )
    ids = [p.pk for p in plans]
    direct = Q(pk__in=[])
    if kind == 'field':
        direct = Q(field_id=area_id)
    elif kind == 'location':
        direct = Q(field__location_id=area_id)
    timeframe = Q(due_date__gte=start) | (
        Q(due_date=None) & (Q(season=None) | Q(season__end_date__gte=start))
    )
    tasks = rows(
        Task.objects.filter(
            Q(planting_plan_id__in=ids)
            | (direct & timeframe & Q(deleted_at=None))
            | Q(pk__in=extra_task_ids),
            project=project,
        ).select_related('season', 'field'),
        lock,
    )
    entries = RemovalEntries(
        plans=plans,
        tasks=tasks,
        allocations=rows(
            HarvestAllocation.objects.filter(planting_plan_id__in=ids).select_related('harvest'),
            lock,
        ),
        losses=rows(CropLoss.objects.filter(planting_plan_id__in=ids), lock),
        attachments=rows(NoteAttachment.objects.filter(planting_plan_id__in=ids), lock),
    )
    entries.harvest_versions = [
        snapshot(harvest)
        for harvest in rows(
            HarvestRecord.objects.filter(pk__in=[row.harvest_id for row in entries.allocations]),
            lock,
        )
    ]
    _check_project_scope(project, entries, ids)
    history = _classify_tasks(entries, kind, area_id, start)
    _classify_plans(entries, history, start)
    entries.unassign_tasks.update(
        task.pk
        for task in entries.tasks
        if task.planting_plan_id in entries.unassign_plans
        and task.field_id
        and task.status == 'pending'
        and not _protected_task(task, start)
    )
    return entries


def _check_project_scope(project: Project, entries: RemovalEntries, ids: list[int]) -> None:
    foreign_tasks = Task.objects.filter(planting_plan_id__in=ids).exclude(project=project)
    if foreign_tasks.exists() or any(
        row.project_id != project.pk for group in entries.groups() for row in group
    ):
        raise GeometryChangeConflict(
            'geometry_change_blocked', 'A linked record belongs to another project.'
        )
    if any(
        related and related.project_id != project.pk
        for plan in entries.plans
        for related in (plan.crop, plan.bed, plan.parcel, plan.site, plan.season)
    ):
        raise GeometryChangeConflict('geometry_change_blocked', 'A plan has a foreign reference.')
    if any(a.harvest.project_id != project.pk for a in entries.allocations):
        raise GeometryChangeConflict(
            'geometry_change_blocked', 'A harvest belongs to another project.'
        )
    if any(
        related and related.project_id != project.pk
        for task in entries.tasks
        for related in (task.field, task.season)
    ):
        raise GeometryChangeConflict('geometry_change_blocked', 'A task has a foreign reference.')


def _protected_task(task: Task, start: date) -> bool:
    boundary = task.due_date or (task.season and task.season.end_date)
    return bool(
        (boundary and boundary < start)
        or task.deleted_at
        or task.suppressed_by_harvest_configuration
        or (task.season and (task.season.deleted_at or task.season.end_date < start))
    )


def _classify_tasks(entries: RemovalEntries, kind: AreaKind, area_id: int, start: date) -> set[int]:
    entries.protected_delete = any(a.harvest.date < start for a in entries.allocations) or any(
        loss.date < start for loss in entries.losses
    )
    entries.protected_delete |= any(item.created_at.date() < start for item in entries.attachments)
    history = {
        row.planting_plan_id
        for row in (*entries.allocations, *entries.losses, *entries.attachments)
    }
    for task in entries.tasks:
        if task.planting_plan_id and task.status in ('completed', 'in_progress'):
            history.add(task.planting_plan_id)
        if _protected_task(task, start):
            entries.protected_delete = True
        elif (
            task.status == 'pending'
            and task.field_id
            and (
                (kind == 'field' and task.field_id == area_id)
                or (kind == 'location' and task.field.location_id == area_id)
            )
        ):
            entries.unassign_tasks.add(task.pk)
    return history


def _classify_plans(entries: RemovalEntries, history: set[int], start: date) -> None:
    today = timezone.localdate()
    for plan in entries.plans:
        events = _recorded_events(plan)
        if any(event['date'] < start for event in events):
            entries.protected_delete = True
        earlier = plan.season and plan.season.start_date < start
        if (
            earlier
            or (plan.season and plan.season.deleted_at)
            or (plan.planting_date and plan.planting_date < start)
        ):
            entries.protected_delete = True
            continue
        if (
            plan.pk in history
            or events
            or plan.harvest_occurrence_actuals
            or any(
                day and day <= today
                for day in (
                    plan.planting_date,
                    plan.planned_propagation_start_date,
                    plan.planned_sowing_date,
                )
            )
        ):
            continue
        if plan.is_individual or plan.direct_area or plan.layout or not plan.crop_id:
            entries.positioned.add(plan.pk)
        else:
            entries.unassign_plans.add(plan.pk)


def _record(
    row: Model,
    before: Snapshot | None,
    after: Snapshot | None,
    batch: BatchOperation,
    actor_label: str,
) -> None:
    action = (
        EntityRevision.ACTION_UPDATED
        if before and after
        else (EntityRevision.ACTION_DELETED if before else EntityRevision.ACTION_RESTORED)
    )
    if isinstance(row, Task) and before and after and before['deleted_at'] != after['deleted_at']:
        action = (
            EntityRevision.ACTION_DELETED if after['deleted_at'] else EntityRevision.ACTION_RESTORED
        )
    state = after or before
    record_entity_revision(
        project=batch.project,
        entity_type=_entity_type_for(row),
        object_id=state['id'],
        action=action,
        snapshot=state,
        display_name=_entity_display_name(row),
        changed_fields=[
            key for key, value in state.items() if before and after and before[key] != value
        ],
        batch_operation=batch,
        user_name=actor_label,
    )


def _write_entry(
    row: Model,
    fields: dict[str, Any] | None,
    batch: BatchOperation,
    actor_label: str,
) -> EntryChange:
    before = snapshot(row)
    manager = type(row).objects.filter(pk=row.pk)
    if fields is None:
        _record(row, before, None, batch, actor_label)
        manager.delete()
        after = None
    else:
        for name, value in fields.items():
            setattr(row, name, value)
        row.save(update_fields=[*fields, 'updated_at'])
        row.refresh_from_db()
        after = snapshot(row)
        _record(row, before, after, batch, actor_label)
    return {'model': row._meta.model_name, 'before': before, 'after': digest(after)}


def apply_entries(
    entries: RemovalEntries,
    resolution: str,
    batch: BatchOperation,
    actor_label: str,
) -> list[EntryChange]:
    changes = []

    def write(row: Model, fields: dict[str, Any] | None = None) -> None:
        changes.append(_write_entry(row, fields, batch, actor_label))

    if resolution == 'delete':
        retain_upload_paths(
            batch.project, {row.image.name for row in entries.attachments if row.image.name}
        )
        for row in (*entries.attachments, *entries.allocations, *entries.losses):
            write(row)
        for task in entries.tasks:
            write(
                task,
                {'deleted_at': timezone.now(), 'planting_plan_id': None}
                if task.source_key
                else None,
            )
        for plan in entries.plans:
            write(plan)
    else:
        for plan in entries.plans:
            if plan.pk in entries.unassign_plans:
                write(plan, {'bed_id': None, 'parcel_rotation_basis': {}})
        for task in entries.tasks:
            if task.pk in entries.unassign_tasks:
                write(task, {'field_id': None})
    return changes


def harvest_guard(project: Project, ids: Collection[int]) -> str:
    """Undo may restore an allocation only to the same harvest and remaining allocation set."""
    return digest(
        [
            [
                snapshot(row)
                for row in rows(HarvestRecord.objects.filter(project=project, pk__in=ids), True)
            ],
            [
                snapshot(row)
                for row in rows(HarvestAllocation.objects.filter(harvest_id__in=ids), True)
            ],
        ]
    )


def restore_entries(
    changes: Sequence[EntryChange], batch: BatchOperation, actor_label: str
) -> None:
    """Check all rows and their exact references before restoring parents, then children."""
    from django.core.files.storage import default_storage

    ordered = sorted(changes, key=lambda change: MODELS.index(MODELS_BY_NAME[change['model']]))
    restored_ids = {(MODELS_BY_NAME[c['model']], c['before']['id']) for c in ordered}
    for change in ordered:
        model = MODELS_BY_NAME[change['model']]
        before = change['before']
        current = model.objects.select_for_update().filter(pk=before['id']).first()
        if (
            model is NoteAttachment
            and before['image']
            and not default_storage.exists(before['image'])
        ):
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'An original attachment is unavailable.'
            )
        if digest(snapshot(current) if current else None) != change['after']:
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'An affected entry changed after removal.'
            )
        for fk in model._meta.concrete_fields:
            if fk.remote_field and (pk := before.get(fk.attname)) is not None:
                parent = fk.remote_field.model
                if (parent, pk) not in restored_ids and not parent._base_manager.filter(
                    pk=pk
                ).exists():
                    raise GeometryChangeConflict(
                        'geometry_undo_changed', 'An original reference no longer exists.'
                    )
    for change in ordered:
        model = MODELS_BY_NAME[change['model']]
        before = change['before']
        row = model.objects.filter(pk=before['id']).first()
        previous = snapshot(row) if row else None
        if row is None:
            model.objects.bulk_create([model(**before)])
        model.objects.filter(pk=before['id']).update(**before)
        row = model.objects.get(pk=before['id'])
        _record(row, previous, before, batch, actor_label)
