"""Undo a free placement or an individual stem's checked change of parent."""

from typing import Any

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.http import Http404
from django.utils import timezone

from farm.history.project_restore import (
    capture_project_state,
    ensure_project_checkpoint,
    record_project_checkpoint,
)
from farm.history.records import (
    REVISION_BOOKKEEPING,
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    restored_batch_revision,
    revision_batch,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import BatchOperation, EntityRevision, PlantingPlan, Project, Task
from farm.services.crop_inheritance import lock_crop_project
from farm.services.tasks import generate_plan_tasks

from .individual_graphic import IndividualGraphicConflict, lock_graphic_scene, plan_parent_key
from .individual_move_records import check_move_parent, move_records
from .individual_removal import has_recorded_outcomes

PLACEMENT_REDO = '_placement_redo'


def _placement_changed():
    return IndividualGraphicConflict('individual_placement_undo_changed')


def _check_plans(project, batch):
    ids = batch.context['plans']
    undo = batch.context['_placement_undo']
    source = undo.get('source')
    plans = list(
        PlantingPlan.objects.select_for_update().filter(project=project, pk__in=ids).order_by('pk')
    )
    if len(plans) != len(ids):
        raise _placement_changed()
    updated, created = [], []
    for plan in plans:
        key = str(plan.pk)
        previous = undo['appended'].get(key)
        moved_from = source and source['id'] == plan.pk
        was_created = previous is None and not moved_from
        revision = unchanged_batch_revision(plan, batch)
        version = undo['versions'].get(key)
        if not source and (revision is None or plan.updated_at.isoformat() != version):
            # Plants placed one after another are taken back in the reverse order (#2716): the
            # plan equals this receipt again once the later ones were reverted.
            revision = restored_batch_revision(plan, batch)
            version_changed = revision is not None
        else:
            version_changed = False
        expected_action = (
            EntityRevision.ACTION_CREATED if was_created else EntityRevision.ACTION_UPDATED
        )
        if source:
            version, records = move_records(plan)
            previous_versions = source.get('record_versions')
            # Prior receipts cannot establish when independently linked facts were recorded.
            if (previous_versions is None and records) or (
                previous_versions is not None and version != previous_versions.get(key)
            ):
                raise IndividualGraphicConflict('individual_move_records_changed')
        if (
            not plan.is_individual
            or (plan.updated_at.isoformat() != undo['versions'].get(key) and not version_changed)
            or revision is None or revision.action != expected_action
            or (not moved_from and (has_recorded_outcomes(plan) or plan.attachments.exists()))
        ):
            raise _placement_changed()
        if was_created:
            created.append(plan)
        elif moved_from:
            updated.append((plan, source['fields']))
        else:
            positioned, count = previous
            updated.append((plan, {
                'individual_positions': plan.individual_positions[:positioned],
                'individual_count': count,
            }))
    return updated, created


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


def _check_move_geometry(project, source, plans):
    if not source:
        return
    try:
        scene = lock_graphic_scene(project, source['scene'])
        for plan in plans:
            if plan.season_id and plan.season.deleted_at is not None:
                raise _placement_changed()
            kind, pk = plan_parent_key(plan)
            check_move_parent(plan, kind, scene.area((kind, pk)).entity)
    except (IndividualGraphicConflict, Http404) as exc:
        raise _placement_changed() from exc


def _write_source(project, plan, fields):
    before = _serialize_instance(plan)
    for name, value in fields.items():
        if name == 'rotation_conflict_accepted_by_id' and value is not None:
            # Account deletion clears this optional reference on every live plan.
            value = (get_user_model().objects.select_for_update().filter(pk=value)
                     .values_list('pk', flat=True).first())
        setattr(plan, name, value)
    plan.save(update_fields=[*fields, 'updated_at'])
    snapshot = _serialize_instance(plan)
    record_entity_revision(
        project=project,
        entity_type='planting_plan',
        object_id=plan.pk,
        action=EntityRevision.ACTION_UPDATED,
        snapshot=snapshot,
        display_name=_entity_display_name(plan),
        changed_fields=_diff_changed_fields(before, snapshot),
    )


@transaction.atomic
def undo_individual_placement(
    project: Project, batch: BatchOperation, *, actor_label: str, actor_id=None
) -> int | None:
    lock_crop_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    if batch.completed_at is None:
        raise _placement_changed()
    updated, created = _check_plans(project, batch)
    source = batch.context['_placement_undo'].get('source')
    if source:
        plan, fields = updated[0]
        restored = PlantingPlan(**{**_serialize_instance(plan), **fields})
        restored.planting_date = plan.planting_date
        _check_move_geometry(project, source, [restored])
    tasks = _check_generated_tasks(project, batch, created)

    ensure_project_checkpoint(project)
    revert = start_batch_operation(
        project=project,
        operation_type=BatchOperation.TYPE_REVERTED,
        user_name=actor_label,
        initiated_by_id=actor_id,
        context={
            'reverted_operation_type': batch.operation_type,
            'reverted_batch_id': batch.pk,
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
        for plan, fields in updated:
            _write_source(project, plan, fields)
    if source and source.get('record_versions'):
        revert.context['_reparent_redo'] = {
            'source_version': updated[0][0].updated_at.isoformat(),
            'records': move_records(updated[0][0])[0],
        }
    if tasks:
        # Generated tasks are hard-deleted as part of this inverse. The audit rows
        # describe their original state, so record the resulting project version too.
        record_project_checkpoint(
            project, capture_project_state(project), user_name=actor_label, batch_operation=revert,
        )
    if not source:
        revert.context[PLACEMENT_REDO] = {
            'plans': [plan.pk for plan in [*created, *(item[0] for item in updated)]],
        }
    revert.completed_at = batch.reverted_at = timezone.now()
    revert.save(update_fields=['completed_at', 'context'])
    batch.save(update_fields=['reverted_at'])
    return revert.pk if {'_reparent_redo', PLACEMENT_REDO} & revert.context.keys() else None


@transaction.atomic
def redo_individual_move(project, undo, *, actor_label, actor_id):
    """Reapply only a still-current checked inverse, retaining plan and stem IDs."""
    lock_crop_project(project.pk)
    undo = BatchOperation.objects.select_for_update().get(project=project, pk=undo.pk)
    if undo.reverted_at:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    previous = BatchOperation.objects.get(project=project, pk=undo.context['reverted_batch_id'])
    source = previous.context['_placement_undo']['source']
    receipt = undo.context['_reparent_redo']
    plan = PlantingPlan.objects.select_for_update().filter(project=project, pk=source['id']).first()
    if (
        not plan
        or plan.updated_at.isoformat() != receipt['source_version']
        or not unchanged_batch_revision(plan, undo)
    ):
        raise _placement_changed()
    if move_records(plan)[0] != receipt['records']:
        raise IndividualGraphicConflict('individual_move_records_changed')
    rows = previous.revisions.filter(entity_type='planting_plan').order_by('object_id')
    proposals = []
    for row in rows:
        instance = PlantingPlan(**row.snapshot)
        instance.planting_date = plan.planting_date
        proposals.append(instance)
    _check_move_geometry(project, source, proposals)
    created = [item for item in proposals if item.pk != plan.pk]
    created_ids = [item.pk for item in created]
    last_deletion = undo.revisions.filter(entity_type='planting_plan',
                                          action=EntityRevision.ACTION_DELETED)
    later_revisions = EntityRevision.objects.filter(
        project=project, entity_type='planting_plan', object_id__in=created_ids,
        id__gt=last_deletion.order_by('id').values('id')[:1],
    ).exclude(batch_operation=undo)
    if PlantingPlan.objects.filter(pk__in=created_ids).exists() or later_revisions.exists():
        raise _placement_changed()
    ensure_project_checkpoint(project)
    redo = start_batch_operation(project=project, operation_type=previous.operation_type,
                                 user_name=actor_label, initiated_by_id=actor_id)
    with revision_batch(redo):
        target = next(item for item in proposals if item.pk == plan.pk)
        _write_source(project, plan, {key: getattr(target, key) for key in source['fields']})
        for item in created:
            try:
                # Keep the plan ID and regenerate pending work using the current rules.
                item.save(force_insert=True)
            except IntegrityError as exc:
                raise _placement_changed() from exc
            item.refresh_from_db()
            generate_plan_tasks(item)
            record_entity_revision(
                project=project,
                entity_type='planting_plan',
                object_id=item.pk,
                action=EntityRevision.ACTION_CREATED,
                snapshot=_serialize_instance(item),
                display_name=_entity_display_name(item),
            )
    plans = [plan, *created]
    redo.context = {
        'plans': [item.pk for item in plans],
        '_placement_undo': {
            'appended': {},
            'versions': {str(item.pk): item.updated_at.isoformat() for item in plans},
            'source': {
                **source,
                'record_versions': {str(item.pk): move_records(item)[0] for item in plans},
            },
        },
    }
    redo.completed_at = undo.reverted_at = timezone.now()
    redo.save(update_fields=['context', 'completed_at'])
    undo.save(update_fields=['reverted_at'])
    return redo.pk


def _comparable(snapshot: dict[str, Any]) -> dict[str, Any]:
    return {
        name: value for name, value in snapshot.items()
        if not name.startswith('_') and name not in REVISION_BOOKKEEPING and name != 'created_at'
    }


def _final_revisions(batch: BatchOperation) -> list[EntityRevision]:
    """Each plan's last revision of the batch, marked created when the batch created the plan."""
    final: dict[int, EntityRevision] = {}
    for row in batch.revisions.filter(entity_type='planting_plan').order_by('id'):
        first = final.get(row.object_id)
        if first is not None and first.action == EntityRevision.ACTION_CREATED:
            row.action = EntityRevision.ACTION_CREATED
        final[row.object_id] = row
    return list(final.values())


def _redo_plans(project: Project, undo: BatchOperation, previous: BatchOperation):
    """The plans a taken-back placement restores, each checked to be exactly as the undo left it."""
    rows = _final_revisions(previous)
    created_ids = [row.object_id for row in rows if row.action == EntityRevision.ACTION_CREATED]
    deleted = undo.revisions.filter(
        entity_type='planting_plan', action=EntityRevision.ACTION_DELETED,
    )
    later_revisions = EntityRevision.objects.filter(
        project=project, entity_type='planting_plan', object_id__in=created_ids,
        id__gt=deleted.order_by('id').values('id')[:1],
    ).exclude(batch_operation=undo)
    if PlantingPlan.objects.filter(pk__in=created_ids).exists() or later_revisions.exists():
        raise _placement_changed()
    appended = []
    for row in rows:
        if row.action == EntityRevision.ACTION_CREATED:
            continue
        plan = PlantingPlan.objects.select_for_update().filter(
            project=project, pk=row.object_id,
        ).first()
        left = undo.revisions.filter(
            entity_type='planting_plan', object_id=row.object_id,
        ).order_by('-id').first()
        if (
            plan is None or left is None or has_recorded_outcomes(plan) or plan.attachments.exists()
            or _comparable(left.snapshot) != _comparable(_serialize_instance(plan))
        ):
            raise _placement_changed()
        appended.append((plan, row))
    return rows, appended


def _plan_from_snapshot(snapshot: dict[str, Any]) -> PlantingPlan:
    """A plan with the typed values of its JSON snapshot, as it was created."""
    values = {
        field.attname: field.to_python(snapshot[field.attname])
        for field in PlantingPlan._meta.concrete_fields if field.attname in snapshot
    }
    return PlantingPlan(**values)


@transaction.atomic
def redo_individual_placement(
    project: Project, undo: BatchOperation, *, actor_label: str, actor_id: int | None = None,
) -> int:
    """Reapply a taken-back placement when the plans are exactly as the undo left them (#2716).

    New plans keep their IDs and get their pending work generated again; plants added to a plan
    are appended again. The returned receipt is itself a placement that can be taken back.
    """
    lock_crop_project(project.pk)
    undo = BatchOperation.objects.select_for_update().get(project=project, pk=undo.pk)
    if undo.reverted_at:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    previous = BatchOperation.objects.get(project=project, pk=undo.context['reverted_batch_id'])
    rows, appended = _redo_plans(project, undo, previous)
    ensure_project_checkpoint(project)
    redo = start_batch_operation(
        project=project, operation_type=previous.operation_type, user_name=actor_label,
        initiated_by_id=actor_id,
    )
    receipts: dict[str, list[int | None]] = {}
    plans: list[PlantingPlan] = []
    with revision_batch(redo):
        for plan, row in appended:
            target = _plan_from_snapshot(row.snapshot)
            receipts[str(plan.pk)] = [len(plan.individual_positions), plan.individual_count]
            _write_source(project, plan, {
                'individual_positions': target.individual_positions,
                'individual_count': target.individual_count,
            })
            plans.append(plan)
        for row in rows:
            if row.action != EntityRevision.ACTION_CREATED:
                continue
            item = _plan_from_snapshot(row.snapshot)
            try:
                item.save(force_insert=True)
            except IntegrityError as exc:
                raise _placement_changed() from exc
            item.refresh_from_db()
            generate_plan_tasks(item)
            record_entity_revision(
                project=project, entity_type='planting_plan', object_id=item.pk,
                action=EntityRevision.ACTION_CREATED, snapshot=_serialize_instance(item),
                display_name=_entity_display_name(item),
            )
            plans.append(item)
    redo.context = {
        'plans': [item.pk for item in plans],
        '_placement_undo': {
            'appended': receipts,
            'versions': {str(item.pk): item.updated_at.isoformat() for item in plans},
        },
    }
    redo.completed_at = undo.reverted_at = timezone.now()
    redo.save(update_fields=['context', 'completed_at'])
    undo.save(update_fields=['reverted_at'])
    return redo.pk
