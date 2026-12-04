"""Exact before/after states of the rows one individual-plant move writes.

A move only writes planting plans, their harvest allocations and their tasks.
Losses, attachments and the harvest records themselves are captured as well:
Undo and Redo apply a recorded state only while every one of these rows is
still exactly as the operation left it.
"""

import json
from typing import Any

from django.contrib.auth import get_user_model
from django.db.models import Model, Q, QuerySet
from django.utils import timezone

from farm.history.project_restore import ProjectStateEncoder
from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    record_entity_revision,
)
from farm.models import (
    CropLoss,
    EntityRevision,
    HarvestAllocation,
    HarvestRecord,
    NoteAttachment,
    PlantingPlan,
    Project,
    Task,
)

from .individual_graphic import IndividualGraphicConflict

MoveState = dict[str, dict[str, dict[str, Any] | None]]

PLANS = 'planting_plan'
ALLOCATIONS = 'harvest_allocation'
TASKS = 'task'
# Written rows in insertion order: plans before the rows that reference them.
_WRITTEN: tuple[tuple[str, type[Model]], ...] = (
    (PLANS, PlantingPlan), (ALLOCATIONS, HarvestAllocation), (TASKS, Task),
)
_LINKED: tuple[tuple[str, type[Model]], ...] = (
    (ALLOCATIONS, HarvestAllocation), (TASKS, Task),
    ('crop_loss', CropLoss), ('note_attachment', NoteAttachment),
)
_READ_ONLY = ('crop_loss', 'note_attachment', 'harvest_record')
_TIMESTAMPS = ('created_at', 'updated_at')


def _rows(queryset: QuerySet) -> dict[str, dict[str, Any]]:
    # Full timestamp precision: restored rows must equal the rows that were replaced.
    rows = json.loads(json.dumps(list(queryset.order_by('pk').values()), cls=ProjectStateEncoder))
    return {str(row['id']): row for row in rows}


def _ids(rows: dict[str, Any] | None) -> list[int]:
    return [int(pk) for pk in rows or {}]


def capture_move_state(
    project: Project, plan_ids: list[int], *, keys: MoveState | None = None, lock: bool = False,
) -> MoveState:
    """Rows of these plans plus every row named in `keys`; missing rows are None."""
    keys = keys or {}
    ids = sorted({*plan_ids, *_ids(keys.get(PLANS))})

    def query(model: type[Model], condition: Q) -> QuerySet:
        queryset = model.objects.filter(condition, project=project)
        return queryset.select_for_update() if lock else queryset

    state: MoveState = {PLANS: _rows(query(PlantingPlan, Q(pk__in=ids)))}
    for label, model in _LINKED:
        state[label] = _rows(query(
            model, Q(planting_plan_id__in=ids) | Q(pk__in=_ids(keys.get(label))),
        ))
    harvest_ids = {row['harvest_id'] for row in state[ALLOCATIONS].values()}
    state['harvest_record'] = _rows(query(
        HarvestRecord, Q(pk__in=[*harvest_ids, *_ids(keys.get('harvest_record'))]),
    ))
    for pk in ids:
        state[PLANS].setdefault(str(pk), None)
    for label, rows in keys.items():
        for pk in rows:
            state[label].setdefault(pk, None)
    return state


def align_move_states(before: MoveState, after: MoveState) -> None:
    """Give both states the same keys so each row has an explicit before and after."""
    for label in before.keys() | after.keys():
        first, second = before.setdefault(label, {}), after.setdefault(label, {})
        for pk in first.keys() | second.keys():
            first.setdefault(pk, None)
            second.setdefault(pk, None)


def plans_changed(current: MoveState, expected: MoveState) -> bool:
    return current[PLANS] != expected[PLANS]


def check_move_state(current: MoveState, expected: MoveState) -> None:
    if plans_changed(current, expected):
        raise IndividualGraphicConflict('individual_placement_undo_changed')
    if current != expected:
        raise IndividualGraphicConflict('individual_move_records_changed')


def _record(
    project: Project, label: str, instance: Model, action: str, snapshot: dict[str, Any],
    before: dict[str, Any] | None = None,
) -> None:
    record_entity_revision(
        project=project, entity_type=label, object_id=instance.pk, action=action,
        snapshot=snapshot, display_name=_entity_display_name(instance),
        changed_fields=None if before is None else _diff_changed_fields(before, snapshot),
    )


def _delete(project: Project, label: str, model: type[Model], pk: str, row: dict) -> None:
    instance = model.objects.get(pk=pk)
    if isinstance(instance, PlantingPlan) and (
        instance.crop_losses.exists() or instance.attachments.exists()
        or instance.harvest_allocations.exists() or instance.tasks.exists()
    ):
        raise IndividualGraphicConflict('individual_move_records_changed')
    _record(project, label, instance, EntityRevision.ACTION_DELETED, row)
    model.objects.filter(pk=pk).delete()


def _resolve_references(model: type[Model], values: dict[str, Any]) -> None:
    """Accounts deleted meanwhile are cleared as on live rows; other missing targets conflict."""
    for column in model._meta.concrete_fields:
        value = values.get(column.attname)
        if not column.is_relation or value is None:
            continue
        related = column.related_model
        if related._base_manager.filter(pk=value).exists():
            continue
        if related is get_user_model() and column.null:
            values[column.attname] = None
        else:
            raise IndividualGraphicConflict('individual_placement_undo_changed')


def _write(
    project: Project, label: str, model: type[Model], row: dict[str, Any],
    before: dict[str, Any] | None,
) -> None:
    values = {key: value for key, value in row.items() if key not in ('id', *_TIMESTAMPS)}
    _resolve_references(model, values)
    if before is None:
        model.objects.bulk_create([model(id=row['id'], **values)])
        # bulk_create applies auto_now_add; keep the identity's original creation time.
        model.objects.filter(pk=row['id']).update(created_at=row['created_at'])
        action = EntityRevision.ACTION_CREATED
    else:
        model.objects.filter(pk=row['id']).update(**values, updated_at=timezone.now())
        action = EntityRevision.ACTION_UPDATED
    instance = model.objects.get(pk=row['id'])
    snapshot = _rows(model.objects.filter(pk=row['id']))[str(row['id'])]
    _record(project, label, instance, action, snapshot, before)


def apply_move_state(project: Project, current: MoveState, target: MoveState) -> bool:
    """Write `target` over the verified `current` rows; True if tasks were replaced."""
    if any(current[label] != target[label] for label in _READ_ONLY):
        raise IndividualGraphicConflict('individual_move_records_changed')
    replaced_tasks = False
    for label, model in reversed(_WRITTEN[1:]):
        for pk, row in current[label].items():
            if row is not None and target[label].get(pk) is None:
                _delete(project, label, model, pk, row)
                replaced_tasks = replaced_tasks or label == TASKS
    for label, model in _WRITTEN:
        for pk, row in target[label].items():
            before = current[label].get(pk)
            if row is not None and row != before:
                _write(project, label, model, row, before)
                replaced_tasks = replaced_tasks or (label == TASKS and before is None)
    for pk, row in current[PLANS].items():
        if row is not None and target[PLANS].get(pk) is None:
            _delete(project, PLANS, PlantingPlan, pk, row)
    return replaced_tasks
