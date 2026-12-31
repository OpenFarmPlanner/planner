"""Save crop layouts and reverse only the exact committed layout change."""

from copy import copy
from decimal import Decimal
from hashlib import sha256
from json import dumps
from typing import Any
from uuid import UUID

from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.exceptions import APIException

from farm.history.project_restore import (
    capture_project_state,
    ensure_project_checkpoint,
    record_project_checkpoint,
)
from farm.history.records import (
    _current_actor_label,
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    restored_batch_revision,
    revision_batch,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    EntityRevision,
    PlantingPlan,
    Project,
    Season,
    Task,
)
from farm.planning.direct_crop_layout import direct_layout_geometry_issue, pin_direct_layout_frame
from farm.services.bed_capacity import (
    SuccessionRule,
    crop_layout_capacity_issue,
    direct_layout_capacity_issue,
    lock_crop_layout_project,
)
from farm.services.plant_count import (
    compute_plan_plant_count,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
)
from farm.services.plant_layouts import layout_footprint, layout_inside
from farm.services.tasks import generate_plan_tasks

from .crop_layout_consequences import assess_crop_layout, layout_allocation_snapshot
from .individual_planting import lock_placement_parent, positions_fit_parent
from .individual_removal import has_recorded_outcomes
from .position_history import current_position_revision, position_fingerprint

SPACING_FIELDS = ('in_row_spacing_m', 'row_spacing_m')
LAYOUT_FIELDS = (
    'layout', 'area_usage_sqm', 'row_count', 'row_length_m', 'row_plant_count',
    'row_area_is_explicit', *SPACING_FIELDS,
)
CONVERSION_FIELDS = (*LAYOUT_FIELDS, 'individual_bed', 'direct_area', 'individual_positions',
                     'estimated_canopy_diameter_m')
DECIMAL_FIELDS = {'area_usage_sqm', 'row_length_m', 'estimated_canopy_diameter_m', *SPACING_FIELDS}


def has_protected_layout_tasks(plan):
    return (
        plan.tasks.filter(project_id=plan.project_id, deleted_at__isnull=True)
        .exclude(status='pending')
        .exists()
    )


def conversion_geometry_valid(layout_plan, individual_plan, graphic_scene):
    parent = layout_plan.crop_layout_parent
    if not parent:
        return False
    if layout_plan.direct_area and direct_layout_geometry_issue(
        layout_plan, graphic_scene, positions=individual_plan.individual_positions,
    ):
        return False
    parent = lock_placement_parent(parent)
    if not parent.width_m or not parent.length_m or not layout_inside(
        layout_plan.layout, parent.width_m, parent.length_m,
    ):
        return False
    return positions_fit_parent(parent, individual_plan.individual_positions)


class CropLayoutUndoConflict(APIException):
    status_code = 409

    def __init__(self, *, undone=False):
        detail = 'The layout was already restored.' if undone else 'Later changes prevent undo.'
        super().__init__({
            'code': 'crop_layout_undo_done' if undone else 'crop_layout_undo_changed',
            'detail': detail,
        })


def _allocation_basis(plan: PlantingPlan) -> dict:
    basis = {'plants': compute_plan_plant_count(plan).count}
    if plan.layout.get('kind') == 'rows':
        basis['spacings'] = [str(spacing) for spacing in (
            effective_in_row_spacing_m(plan), effective_row_spacing_m(plan),
        )]
    return basis


def _position_only(before, after):
    if not before.layout or not after.layout or before.layout == after.layout:
        return False
    same_shape = all(
        before.layout.get(key) == after.layout.get(key)
        for key in before.layout.keys() | after.layout.keys()
        if key not in {'x_m', 'y_m'}
    )
    return same_shape and all(
        getattr(before, name) == getattr(after, name) for name in LAYOUT_FIELDS if name != 'layout'
    )


def commit_crop_layout(
    view, before: PlantingPlan, proposed: PlantingPlan, fields: dict, *, allow_redo: bool = False,
    graphic_scene: dict | None = None, conversion: bool = False,
) -> int:
    if proposed.direct_area and proposed.layout and not before.layout:
        pin_direct_layout_frame(
            view.request.active_project, proposed.crop_layout_parent, graphic_scene,
            user_name=_current_actor_label(view.request),
        )
    previous = _serialize_instance(before)
    position_before = (
        current_position_revision(before, snapshot=previous) if _position_only(before, proposed)
        else None
    )
    batch = start_batch_operation(
        project=view.request.active_project,
        operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        user_name=_current_actor_label(view.request),
        initiated_by_id=view.request.user.pk,
        context={
            'plan': before.pk,
            '_before': {
                field: previous[field]
                for field in (CONVERSION_FIELDS if conversion else LAYOUT_FIELDS)
            },
            '_basis': _allocation_basis(before),
            **({'_allow_redo': True} if allow_redo else {}),
            **({'_graphic_scene': graphic_scene} if graphic_scene is not None else {}),
            **({'_layout_conversion': True} if conversion else {}),
            **(
                {'_procedural_layout': True}
                if conversion
                or before.direct_area
                or (before.layout or proposed.layout).get('procedural')
                else {}
            ),
        },
    )
    proposed.updated_by = view.request.user
    proposed.save(update_fields=[*fields, 'updated_by', 'updated_at'])
    view.record_revision(
        proposed, EntityRevision.ACTION_UPDATED, previous_snapshot=previous, batch_operation=batch,
    )
    if position_before is not None:
        batch.context.update(
            _position_before=position_before,
            _position_after=position_fingerprint(_serialize_instance(proposed)),
        )
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return batch.pk


def _restore_layout_values(project, plan, before, basis, graphic_scene=None):
    parent = (
        plan.crop_layout_parent if plan.direct_area
        else Bed.objects.select_for_update().get(pk=plan.bed_id)
    )
    if before['layout'] and (
        not parent
        or not parent.width_m
        or not parent.length_m
        or not layout_inside(before['layout'], parent.width_m, parent.length_m)
    ):
        raise CropLayoutUndoConflict()

    restored = copy(plan)
    fields = [field for field in LAYOUT_FIELDS if field in before]
    for field in fields:
        value = before[field]
        if field in DECIMAL_FIELDS and value is not None:
            value = Decimal(value)
        setattr(restored, field, value)
    if not restored.crop_id or restored.crop.deleted_at is not None:
        raise CropLayoutUndoConflict()
    if _allocation_basis(restored) != basis:
        raise CropLayoutUndoConflict()
    footprint_changed = restored.layout and (
        not plan.layout or layout_footprint(restored.layout) != layout_footprint(plan.layout)
    )
    if footprint_changed:
        rule = SuccessionRule.for_project(project)
        issue = (
            direct_layout_geometry_issue(restored, graphic_scene)
            or direct_layout_capacity_issue(restored, rule)
            if plan.direct_area else crop_layout_capacity_issue(restored, parent, rule)
        )
        if issue:
            raise CropLayoutUndoConflict()

    if assess_crop_layout(
        plan, restored, layout_allocation_snapshot(plan), layout_allocation_snapshot(restored),
    ).conflict:
        raise CropLayoutUndoConflict()
    return restored, fields


def _restore_conversion(project, plan, before, basis, graphic_scene):
    restored = copy(plan)
    for field in CONVERSION_FIELDS:
        value = before[field]
        setattr(
            restored,
            field,
            Decimal(value) if field in DECIMAL_FIELDS and value is not None else value,
        )
    regular, individual = (restored, plan) if restored.layout else (plan, restored)
    if not plan.crop_id or plan.crop.deleted_at is not None or not conversion_geometry_valid(
        regular, individual, graphic_scene,
    ) or has_protected_layout_tasks(plan) or _allocation_basis(restored) != basis:
        raise CropLayoutUndoConflict()
    if assess_crop_layout(plan, restored, layout_allocation_snapshot(plan),
                          layout_allocation_snapshot(restored)).has_recorded_work:
        raise CropLayoutUndoConflict()
    if restored.layout:
        rule = SuccessionRule.for_project(project)
        issue = (direct_layout_capacity_issue(restored, rule) if restored.direct_area
                 else crop_layout_capacity_issue(restored, restored.bed, rule))
        if issue:
            raise CropLayoutUndoConflict()
    return restored, list(CONVERSION_FIELDS)


class CropLayoutRequestConflict(APIException):
    status_code = 409

    def __init__(self) -> None:
        super().__init__({
            'code': 'layout_request_changed',
            'detail': 'This save request already completed with different values.',
        })


def layout_creation_request_hash(
    raw_data: dict[str, Any], *, season_id: int | None = None,
) -> str:
    """Stable digest of a drawn layout creation payload for idempotent retry matching."""
    payload = {key: value for key, value in raw_data.items() if key != 'request_id'}
    canonical = {'payload': payload, 'season_id': season_id}
    return sha256(dumps(canonical, cls=DjangoJSONEncoder, sort_keys=True).encode()).hexdigest()


def replay_crop_layout_creation(
    project: Project,
    user_id: int | None,
    request_id: UUID,
    expected_hash: str,
) -> tuple[PlantingPlan, int] | None:
    """Return the previously created plan and batch for an identical retry, or None if new."""
    existing = BatchOperation.objects.filter(request_id=request_id).first()
    if existing is None:
        return None
    if (
        existing.project_id != project.pk
        or existing.initiated_by_id != user_id
        or existing.operation_type != BatchOperation.TYPE_CROP_LAYOUT_CHANGE
        or existing.completed_at is None
        or existing.reverted_at is not None
        or existing.context.get('_layout_creation') != 'remove'
        or existing.context.get('_request_hash') != expected_hash
    ):
        raise CropLayoutRequestConflict()
    plan = PlantingPlan.objects.filter(project=project, pk=existing.context.get('plan')).first()
    if plan is None:
        raise CropLayoutRequestConflict()
    return plan, existing.pk


def record_crop_layout_creation(
    view: Any,
    plan: PlantingPlan,
    scene: dict[str, Any] | None,
    *,
    request_id: UUID | None = None,
    request_hash: str | None = None,
) -> int:
    project = view.request.active_project
    context: dict[str, Any] = {
        'plan': plan.pk,
        '_layout_creation': 'remove',
        '_graphic_scene': scene,
        '_basis': _allocation_basis(plan),
    }
    if request_hash is not None:
        context['_request_hash'] = request_hash
    try:
        with transaction.atomic():
            batch = start_batch_operation(
                project=project,
                operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
                request_id=request_id,
                initiated_by_id=view.request.user.pk,
                user_name=_current_actor_label(view.request),
                context=context,
            )
    except IntegrityError as exc:
        raise CropLayoutRequestConflict() from exc
    with revision_batch(batch):
        generate_plan_tasks(plan)
        view.record_revision(plan, EntityRevision.ACTION_CREATED)
    batch.completed_at = timezone.now()
    batch.save(update_fields=['completed_at'])
    return batch.pk


def _delete_created_layout(project, batch, plan_id):
    plan = PlantingPlan.objects.select_for_update().filter(project=project, pk=plan_id).first()
    # Later rows may have been undone first (#2670): the plan then matches its creation again.
    revision = plan and (
        unchanged_batch_revision(plan, batch) or restored_batch_revision(plan, batch)
    )
    if (
        not revision
        or revision.action != EntityRevision.ACTION_CREATED
        or has_recorded_outcomes(plan)
        or (plan.attachments.exists() or _allocation_basis(plan) != batch.context['_basis'])
    ):
        raise CropLayoutUndoConflict()
    tasks = list(
        Task.objects.select_for_update().filter(project=project, planting_plan=plan).order_by('pk')
    )
    task_ids = set(batch.revisions.filter(entity_type='task', action=EntityRevision.ACTION_CREATED)
                   .values_list('object_id', flat=True))
    if {task.pk for task in tasks} != task_ids or any(
        not unchanged_batch_revision(task, batch) for task in tasks
    ):
        raise CropLayoutUndoConflict()
    for model, records in (('task', tasks), ('planting_plan', [plan])):
        for item in records:
            record_entity_revision(
                project=project,
                entity_type=model,
                object_id=item.pk,
                action=EntityRevision.ACTION_DELETED,
                snapshot=_serialize_instance(item),
                display_name=_entity_display_name(item),
            )
            item.delete()


def _restore_created_layout(project, batch, plan_id):
    deletion = batch.revisions.filter(entity_type='planting_plan', object_id=plan_id,
                                      action=EntityRevision.ACTION_DELETED).first()
    if (
        not deletion
        or PlantingPlan.objects.filter(pk=plan_id).exists()
        or EntityRevision.objects.filter(
            project=project,
            entity_type='planting_plan',
            object_id=plan_id,
            pk__gt=deletion.pk,
        ).exists()
    ):
        raise CropLayoutUndoConflict()
    plan = PlantingPlan(
        **{
            field.attname: field.target_field.to_python(deletion.snapshot[field.attname])
            if field.is_relation
            else field.to_python(deletion.snapshot[field.attname])
            for field in PlantingPlan._meta.concrete_fields
        }
    )
    if not Season.objects.filter(
        pk=plan.season_id, project=project, deleted_at__isnull=True
    ).exists() or not (Crop.objects.filter(pk=plan.crop_id, project=project).exists()):
        raise CropLayoutUndoConflict()
    parent = plan.crop_layout_parent
    if not parent or parent.project_id != project.pk:
        raise CropLayoutUndoConflict()
    if plan.direct_area and direct_layout_geometry_issue(plan, batch.context['_graphic_scene']):
        raise CropLayoutUndoConflict()
    parent = lock_placement_parent(parent)
    if (
        not parent.width_m
        or not parent.length_m
        or not layout_inside(plan.layout, parent.width_m, parent.length_m)
    ):
        raise CropLayoutUndoConflict()
    rule = SuccessionRule.for_project(project)
    issue = (
        direct_layout_capacity_issue(plan, rule)
        if plan.direct_area
        else crop_layout_capacity_issue(plan, parent, rule)
    )
    if issue or _allocation_basis(plan) != batch.context['_basis']:
        raise CropLayoutUndoConflict()
    created_at = plan.created_at
    try:
        PlantingPlan.objects.bulk_create([plan])
    except IntegrityError as exc:
        raise CropLayoutUndoConflict() from exc
    # The restored plan keeps its creation time, so a later redo of its edits still matches (#2670).
    PlantingPlan.objects.filter(pk=plan.pk).update(created_at=created_at)
    plan.created_at = created_at
    generate_plan_tasks(plan)
    record_entity_revision(
        project=project,
        entity_type='planting_plan',
        object_id=plan.pk,
        action=EntityRevision.ACTION_CREATED,
        snapshot=_serialize_instance(plan),
        display_name=_entity_display_name(plan),
    )


def _reverse_layout_creation(project, batch, user, actor_label):
    removing = batch.context['_layout_creation'] == 'remove'
    plan_id = batch.context['plan']
    ensure_project_checkpoint(project)
    inverse = start_batch_operation(
        project=project,
        operation_type=batch.operation_type,
        initiated_by_id=user.pk,
        user_name=actor_label,
        context={
            **batch.context,
            'reverted_batch_id': batch.pk,
            '_layout_creation': 'restore' if removing else 'remove',
        },
    )
    with revision_batch(inverse):
        if removing:
            _delete_created_layout(project, batch, plan_id)
        else:
            _restore_created_layout(project, batch, plan_id)
    if removing:
        record_project_checkpoint(
            project, capture_project_state(project), user_name=actor_label, batch_operation=inverse
        )
    inverse.completed_at = batch.reverted_at = timezone.now()
    inverse.save(update_fields=['context', 'completed_at'])
    batch.save(update_fields=['reverted_at'])
    return inverse.pk


@transaction.atomic
def undo_crop_layout(
    project: Project, batch: BatchOperation, *, actor_label: str, user=None,
) -> int | None:
    lock_crop_layout_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise CropLayoutUndoConflict(undone=True)
    if batch.context.get('_layout_creation') and batch.completed_at and user is not None:
        return _reverse_layout_creation(project, batch, user, actor_label)
    before = batch.context.get('_before')
    conversion = batch.context.get('_layout_conversion')
    position_after = batch.context.get('_position_after')
    plan = PlantingPlan.objects.select_for_update().filter(
        pk=batch.context.get('plan'), project=project,
    ).first()
    if (
        not batch.completed_at or not before or plan is None
        or (not conversion and (plan.is_individual or not plan.crop_layout_parent))
        or not plan.season_id or plan.season.deleted_at is not None
        or plan.harvest_allocations.filter(updated_at__gt=batch.completed_at).exists()
        or plan.crop_losses.filter(updated_at__gt=batch.completed_at).exists()
    ):
        raise CropLayoutUndoConflict()
    matches = (
        current_position_revision(plan) == position_after if position_after
        else unchanged_batch_revision(plan, batch) or restored_batch_revision(plan, batch)
    )
    if not matches:
        raise CropLayoutUndoConflict()
    graphic_scene = batch.context.get('_graphic_scene')
    restore = _restore_conversion if conversion else _restore_layout_values
    restored, fields = restore(
        project, plan, before, batch.context.get('_basis'), graphic_scene,
    )

    ensure_project_checkpoint(project)
    previous = _serialize_instance(plan)
    reversible = position_after or batch.context.get('_allow_redo')
    revision = start_batch_operation(
        project=project,
        operation_type=batch.operation_type if reversible else BatchOperation.TYPE_REVERTED,
        user_name=actor_label,
        initiated_by_id=user.pk if user is not None else None,
        context={
            'plan': plan.pk,
            'reverted_operation_type': batch.operation_type,
            'reverted_batch_id': batch.pk,
            **(
                {
                    '_before': {
                        field: previous[field]
                        for field in (CONVERSION_FIELDS if conversion else LAYOUT_FIELDS)
                    },
                    '_basis': _allocation_basis(plan),
                }
                if reversible
                else {}
            ),
            **(
                {
                    '_position_before': position_after,
                    '_position_after': batch.context['_position_before'],
                }
                if position_after
                else {}
            ),
            **({'_allow_redo': True} if batch.context.get('_allow_redo') else {}),
            **({'_graphic_scene': graphic_scene} if graphic_scene is not None else {}),
            **({'_layout_conversion': True} if conversion else {}),
            **({'_procedural_layout': True} if batch.context.get('_procedural_layout') else {}),
        },
    )
    if user is not None:
        restored.updated_by = user
        fields.append('updated_by')
    restored.save(update_fields=[*fields, 'updated_at'])
    snapshot = _serialize_instance(restored)
    record_entity_revision(
        project=project, entity_type='planting_plan', object_id=plan.pk,
        action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
        display_name=_entity_display_name(restored),
        changed_fields=_diff_changed_fields(previous, snapshot),
        user_name=actor_label, batch_operation=revision,
    )
    revision.completed_at = batch.reverted_at = timezone.now()
    revision.save(update_fields=['completed_at'])
    batch.save(update_fields=['reverted_at'])
    return revision.pk if reversible else None
