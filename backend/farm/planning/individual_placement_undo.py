"""Undo a free placement that created planting plans or appended their stems."""

from django.db import transaction
from django.utils import timezone

from farm.history.project_restore import (
    capture_project_state,
    ensure_project_checkpoint,
    record_project_checkpoint,
)
from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    revision_batch,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import BatchOperation, EntityRevision, PlantingPlan, Project, Task
from farm.services.crop_inheritance import lock_crop_project
from farm.services.graphic_position_locks import require_unlocked_stem_edits

from .individual_graphic import IndividualGraphicConflict
from .individual_removal import has_recorded_outcomes


def _placement_changed():
    return IndividualGraphicConflict('individual_placement_undo_changed')


def _check_plans(project, batch):
    ids = batch.context['plans']
    undo = batch.context['_placement_undo']
    plans = list(
        PlantingPlan.objects.select_for_update().filter(project=project, pk__in=ids).order_by('pk')
    )
    if len(plans) != len(ids):
        raise _placement_changed()
    appended, created = [], []
    for plan in plans:
        key = str(plan.pk)
        previous = undo['appended'].get(key)
        revision = unchanged_batch_revision(plan, batch)
        expected_action = (
            EntityRevision.ACTION_CREATED if previous is None else EntityRevision.ACTION_UPDATED
        )
        if (
            not plan.is_individual or plan.updated_at.isoformat() != undo['versions'].get(key)
            or revision is None or revision.action != expected_action
            or has_recorded_outcomes(plan) or plan.attachments.exists()
        ):
            raise _placement_changed()
        if previous is None:
            created.append(plan)
        else:
            positioned, count = previous
            appended.append((plan, plan.individual_positions[:positioned], count))
    return appended, created


def _check_generated_tasks(project, batch, created_plans):
    ids = [plan.pk for plan in created_plans]
    expected = set(batch.revisions.filter(
        entity_type='task', action=EntityRevision.ACTION_CREATED,
        snapshot__planting_plan_id__in=ids,
    ).values_list('object_id', flat=True))
    tasks = list(Task.objects.select_for_update().filter(
        project=project, planting_plan_id__in=ids,
    ).order_by('pk'))
    if {task.pk for task in tasks} != expected:
        raise _placement_changed()
    for task in tasks:
        revision = unchanged_batch_revision(task, batch)
        if revision is None or revision.action != EntityRevision.ACTION_CREATED:
            raise _placement_changed()
    return tasks


def _record_deleted(project, kind, instance, snapshot):
    record_entity_revision(
        project=project, entity_type=kind, object_id=instance.pk,
        action=EntityRevision.ACTION_DELETED, display_name=_entity_display_name(instance),
        snapshot=snapshot,
    )


@transaction.atomic
def undo_individual_placement(project: Project, batch: BatchOperation, *, actor_label: str) -> None:
    lock_crop_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    if batch.completed_at is None:
        raise _placement_changed()
    appended, created = _check_plans(project, batch)
    for plan, positions, _ in appended:
        require_unlocked_stem_edits(plan, positions)
    for plan in created:
        require_unlocked_stem_edits(plan, [])
    tasks = _check_generated_tasks(project, batch, created)

    ensure_project_checkpoint(project)
    revert = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_REVERTED, user_name=actor_label,
        context={
            'reverted_operation_type': batch.operation_type, 'reverted_batch_id': batch.pk,
            'plans': batch.context['plans'],
        },
    )
    with revision_batch(revert):
        for task in tasks:
            _record_deleted(project, 'task', task, _serialize_instance(task))
        Task.objects.filter(pk__in=[task.pk for task in tasks]).delete()
        for plan in created:
            _record_deleted(project, 'planting_plan', plan, _serialize_instance(plan))
        PlantingPlan.objects.filter(pk__in=[plan.pk for plan in created]).delete()
        for plan, positions, count in appended:
            before = _serialize_instance(plan)
            plan.individual_positions = positions
            plan.individual_count = count
            plan.save(update_fields=['individual_positions', 'individual_count', 'updated_at'])
            snapshot = _serialize_instance(plan)
            record_entity_revision(
                project=project, entity_type='planting_plan', object_id=plan.pk,
                action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
                display_name=_entity_display_name(plan),
                changed_fields=_diff_changed_fields(before, snapshot),
            )
    if tasks:
        # Generated tasks are hard-deleted as part of this inverse. The audit rows
        # describe their original state, so record the resulting project version too.
        record_project_checkpoint(
            project, capture_project_state(project), user_name=actor_label, batch_operation=revert,
        )
    revert.completed_at = batch.reverted_at = timezone.now()
    revert.save(update_fields=['completed_at'])
    batch.save(update_fields=['reverted_at'])
