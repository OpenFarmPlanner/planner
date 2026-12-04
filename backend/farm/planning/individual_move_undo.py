"""Checked Undo and Redo of an individual-plant move from its exact recorded states.

A receipt `{'scene', 'before', 'after'}` records the rows one operation turned
from `before` into `after`. Reverting it requires the current rows to equal
`after` and writes `before` back with the same plan, stem, allocation and task
IDs. The revert stores its own receipt, so Redo is the same check in reverse.
"""

from typing import Any

from django.db import IntegrityError, transaction
from django.http import Http404
from django.utils import timezone

from farm.history.project_restore import (
    capture_project_state,
    ensure_project_checkpoint,
    record_project_checkpoint,
)
from farm.history.records import revision_batch, start_batch_operation
from farm.models import BatchOperation, PlantingPlan, Project
from farm.services.crop_inheritance import lock_crop_project

from .individual_graphic import IndividualGraphicConflict, lock_graphic_scene, plan_parent_key
from .individual_move_records import check_move_parent
from .individual_move_state import (
    PLANS,
    MoveState,
    apply_move_state,
    capture_move_state,
    check_move_state,
)
from .individual_planting import positions_fit_parent

MOVE_RECEIPT = '_move_state'
REDO_RECEIPT = '_move_redo'


def _changed() -> IndividualGraphicConflict:
    return IndividualGraphicConflict('individual_placement_undo_changed')


def _plan_from_row(row: dict[str, Any]) -> PlantingPlan:
    return PlantingPlan(**{
        column.attname: column.to_python(row[column.attname])
        for column in PlantingPlan._meta.concrete_fields
    })


def _check_geometry(project: Project, scene: dict[str, Any], target: MoveState) -> None:
    """Every restored plan must still fit an available parent of the same Graphic scene."""
    try:
        locked = lock_graphic_scene(project, scene)
        for row in target[PLANS].values():
            if row is None:
                continue
            plan = _plan_from_row(row)
            if plan.season_id and plan.season.deleted_at is not None:
                raise _changed()
            kind, pk = plan_parent_key(plan)
            area = locked.area((kind, pk))
            check_move_parent(plan, kind, area.entity)
            if not positions_fit_parent(area.entity, plan.individual_positions):
                raise _changed()
    except (IndividualGraphicConflict, Http404) as exc:
        raise _changed() from exc


def _revert_receipt(
    project: Project, receipt: dict[str, Any], *, operation_type: str, context: dict[str, Any],
    receipt_key: str, actor_label: str, actor_id: int | None,
) -> BatchOperation:
    expected, target = receipt['after'], receipt['before']
    plan_ids = [int(pk) for pk in expected[PLANS]]
    list(PlantingPlan.objects.select_for_update().filter(project=project, pk__in=plan_ids)
         .order_by('pk').values_list('pk', flat=True))
    current = capture_move_state(project, plan_ids, keys=expected, lock=True)
    check_move_state(current, expected)
    _check_geometry(project, receipt['scene'], target)
    ensure_project_checkpoint(project)
    operation = start_batch_operation(
        project=project, operation_type=operation_type, user_name=actor_label,
        initiated_by_id=actor_id, context=context,
    )
    with revision_batch(operation):
        try:
            replaced_tasks = apply_move_state(project, current, target)
        except IntegrityError as exc:
            raise _changed() from exc
        result = capture_move_state(project, plan_ids, keys=target)
        if replaced_tasks:
            # Hard-deleted or re-inserted generated tasks: record the complete version too.
            record_project_checkpoint(
                project, capture_project_state(project), user_name=actor_label,
                batch_operation=operation,
            )
    operation.context[receipt_key] = {'scene': receipt['scene'], 'before': current, 'after': result}
    operation.completed_at = timezone.now()
    operation.save(update_fields=['context', 'completed_at'])
    return operation


def _locked_batch(project: Project, batch: BatchOperation) -> BatchOperation:
    lock_crop_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    if batch.completed_at is None:
        raise _changed()
    return batch


def _public(context: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in context.items() if not key.startswith('_')}


@transaction.atomic
def undo_individual_move(
    project: Project, batch: BatchOperation, *, actor_label: str, actor_id: int | None = None,
) -> int:
    batch = _locked_batch(project, batch)
    revert = _revert_receipt(
        project, batch.context[MOVE_RECEIPT], operation_type=BatchOperation.TYPE_REVERTED,
        context={
            **_public(batch.context), 'reverted_operation_type': batch.operation_type,
            'reverted_batch_id': batch.pk,
        },
        receipt_key=REDO_RECEIPT, actor_label=actor_label, actor_id=actor_id,
    )
    batch.reverted_at = revert.completed_at
    batch.save(update_fields=['reverted_at'])
    return revert.pk


@transaction.atomic
def redo_individual_move(
    project: Project, undo: BatchOperation, *, actor_label: str, actor_id: int | None = None,
) -> int:
    undo = _locked_batch(project, undo)
    redo = _revert_receipt(
        project, undo.context[REDO_RECEIPT], operation_type=undo.context['reverted_operation_type'],
        context={
            key: value for key, value in _public(undo.context).items()
            if key not in ('reverted_operation_type', 'reverted_batch_id')
        },
        receipt_key=MOVE_RECEIPT, actor_label=actor_label, actor_id=actor_id,
    )
    undo.reverted_at = redo.completed_at
    undo.save(update_fields=['reverted_at'])
    return redo.pk
