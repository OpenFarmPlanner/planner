"""Save crop layouts and reverse only the exact committed layout change."""

from copy import copy
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import APIException

from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import (
    _current_actor_label,
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import BatchOperation, Bed, EntityRevision, PlantingPlan, Project
from farm.services.bed_capacity import (
    SuccessionRule,
    crop_layout_capacity_issue,
    lock_crop_layout_project,
)
from farm.services.graphic_position_locks import (
    clear_crop_layout_lock_on_placement_change,
    require_unlocked_crop_layout_edit,
)
from farm.services.plant_count import (
    compute_plan_plant_count,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
)
from farm.services.plant_layouts import layout_bounds, layout_inside

from .crop_layout_consequences import assess_crop_layout, layout_allocation_snapshot
from .position_history import current_position_revision, position_fingerprint

SPACING_FIELDS = ('in_row_spacing_m', 'row_spacing_m')
LAYOUT_FIELDS = ('layout', 'area_usage_sqm', 'row_count', 'row_length_m', *SPACING_FIELDS)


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


def commit_crop_layout(view, before: PlantingPlan, proposed: PlantingPlan, fields: dict) -> int:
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
            '_before': {field: previous[field] for field in LAYOUT_FIELDS},
            '_basis': _allocation_basis(before),
        },
    )
    proposed.updated_by = view.request.user
    proposed.save(update_fields=[*fields, 'updated_by', 'updated_at'])
    clear_crop_layout_lock_on_placement_change(proposed, before.layout)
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


def _restore_layout_values(project, plan, before, basis):
    bed = Bed.objects.select_for_update().get(pk=plan.bed_id)
    if before['layout'] and (
        not bed.width_m or not bed.length_m
        or not layout_inside(before['layout'], bed.width_m, bed.length_m)
    ):
        raise CropLayoutUndoConflict()

    restored = copy(plan)
    fields = [field for field in LAYOUT_FIELDS if field in before]
    for field in fields:
        value = before[field]
        if field in {'area_usage_sqm', 'row_length_m', *SPACING_FIELDS} and value is not None:
            value = Decimal(value)
        setattr(restored, field, value)
    if not restored.crop_id or restored.crop.deleted_at is not None:
        raise CropLayoutUndoConflict()
    if _allocation_basis(restored) != basis:
        raise CropLayoutUndoConflict()
    footprint_changed = restored.layout and (
        not plan.layout or layout_bounds(restored.layout) != layout_bounds(plan.layout)
    )
    if footprint_changed and crop_layout_capacity_issue(
        restored, bed, SuccessionRule.for_project(project),
    ):
        raise CropLayoutUndoConflict()

    if assess_crop_layout(
        plan, restored, layout_allocation_snapshot(plan), layout_allocation_snapshot(restored),
    ).conflict:
        raise CropLayoutUndoConflict()
    return restored, fields


@transaction.atomic
def undo_crop_layout(
    project: Project, batch: BatchOperation, *, actor_label: str, user=None,
) -> int | None:
    lock_crop_layout_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise CropLayoutUndoConflict(undone=True)
    before = batch.context.get('_before')
    position_after = batch.context.get('_position_after')
    plan = PlantingPlan.objects.select_for_update().filter(
        pk=batch.context.get('plan'), project=project,
    ).first()
    if (
        not batch.completed_at or not before or plan is None or plan.is_individual
        or not plan.bed_id
        or not plan.season_id or plan.season.deleted_at is not None
        or plan.harvest_allocations.filter(updated_at__gt=batch.completed_at).exists()
        or plan.crop_losses.filter(updated_at__gt=batch.completed_at).exists()
    ):
        raise CropLayoutUndoConflict()
    matches = (
        current_position_revision(plan) == position_after if position_after
        else unchanged_batch_revision(plan, batch)
    )
    if not matches:
        raise CropLayoutUndoConflict()
    require_unlocked_crop_layout_edit(plan, before)
    restored, fields = _restore_layout_values(project, plan, before, batch.context.get('_basis'))

    ensure_project_checkpoint(project)
    previous = _serialize_instance(plan)
    revision = start_batch_operation(
        project=project,
        operation_type=batch.operation_type if position_after else BatchOperation.TYPE_REVERTED,
        user_name=actor_label,
        initiated_by_id=user.pk if user is not None else None,
        context={
            'plan': plan.pk,
            'reverted_operation_type': batch.operation_type,
            'reverted_batch_id': batch.pk,
            **({
                '_before': {field: previous[field] for field in LAYOUT_FIELDS},
                '_basis': _allocation_basis(plan),
                '_position_before': position_after,
                '_position_after': batch.context['_position_before'],
            } if position_after else {}),
        },
    )
    if user is not None:
        restored.updated_by = user
        fields.append('updated_by')
    restored.save(update_fields=[*fields, 'updated_at'])
    clear_crop_layout_lock_on_placement_change(restored, plan.layout)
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
    return revision.pk if position_after else None
