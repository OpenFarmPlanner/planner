"""Checked translation and exact inverses for placed layouts of one bed."""

import json
from dataclasses import dataclass
from decimal import Decimal

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from farm.history.graphic_conflicts import GraphicConflict, GraphicMutationConflict
from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import _diff_changed_fields, _entity_display_name, start_batch_operation
from farm.models import (
    BatchOperation,
    Bed,
    CropLoss,
    EntityRevision,
    HarvestAllocation,
    PlantingPlan,
)
from farm.services.bed_capacity import (
    SuccessionRule,
    lock_crop_layout_project,
    translated_crop_layouts_overlap,
)
from farm.services.graphic_position_locks import require_unlocked_positions
from farm.services.growing_area_geometry import geometry_view_date, resolve_geometry
from farm.services.plant_layouts import layout_inside
from farm.services.usage_capture import observe_entity_revision

from .crop_layout_writes import CropLayoutUndoConflict
from .position_history import current_position_revisions, position_fingerprint


class CropLayoutMoveMemberSerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1)
    updated_at = serializers.DateTimeField()


class CropLayoutMoveSerializer(serializers.Serializer):
    bed = serializers.IntegerField(min_value=1)
    members = CropLayoutMoveMemberSerializer(many=True, allow_empty=False, max_length=100)
    dx_m = serializers.DecimalField(max_digits=12, decimal_places=2)
    dy_m = serializers.DecimalField(max_digits=12, decimal_places=2)

    def validate(self, data):
        if len({member['id'] for member in data['members']}) != len(data['members']):
            raise serializers.ValidationError({
                'members': 'Include each selected layout only once.',
            })
        if not (data['dx_m'] or data['dy_m']):
            raise serializers.ValidationError('Enter a nonzero translation.')
        return data


class MovedCropLayoutSerializer(CropLayoutMoveMemberSerializer):
    layout = serializers.DictField()


class CropLayoutMoveReceiptSerializer(serializers.Serializer):
    batch_id = serializers.IntegerField()
    members = MovedCropLayoutSerializer(many=True)


class CropLayoutMoveConflict(GraphicMutationConflict):
    def __init__(self, reason, *, conflict=None):
        detail = {
            'changed': 'A selected layout or its bed changed. Review the current positions.',
            'outside': 'The selection must stay inside its bed.',
            'overlap': 'Another crop occupies part of the destination during the same period.',
        }
        super().__init__({'code': f'crop_layout_move_{reason}', 'detail': detail[reason]},
                         conflict=conflict)


@dataclass(frozen=True)
class LockedLayoutSelection:
    bed: Bed
    plans: list[PlantingPlan]
    width_m: float
    length_m: float


def _bed_dimensions(project, bed, season):
    as_of = geometry_view_date(season)
    geometry = resolve_geometry(project, as_of, loaded=[bed], with_ancestors=False).get(
        'bed', bed.pk,
    )
    if geometry is None or not geometry.assignable:
        return None, None
    # Graphic shows present dimensions when no version is recorded at this date.
    if geometry.version_id is None:
        return bed.width_m, bed.length_m
    return geometry.width_m, geometry.length_m


def _locked_selection(project, bed_id, plan_ids, season_id, *, inverse=False):
    error = CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('changed')
    bed = Bed.objects.select_for_update(of=('self',)).select_related('field').filter(
        pk=bed_id, project=project, field__project=project, field__location__project=project,
    ).first()
    if bed is None or season_id is None:
        raise error
    plans = list(PlantingPlan.objects.select_for_update(of=('self',)).filter(
        pk__in=plan_ids, project=project, bed=bed, season_id=season_id, season__project=project,
        season__deleted_at__isnull=True, crop__deleted_at__isnull=True,
    ).select_related('crop', 'season').exclude(layout={}).order_by('pk'))
    if not plans or len(plans) != len(plan_ids) or any(
        not plan.layout or plan.is_individual or not plan.crop_id
        or (not inverse and plan.season.end_date < timezone.localdate())
        for plan in plans
    ):
        raise error
    width, length = _bed_dimensions(project, bed, plans[0].season)
    if not width or not length:
        raise error
    for plan in plans:
        plan.bed = bed
    require_unlocked_positions(bed.field.location_id, [f'layout:{plan.pk}' for plan in plans])
    return LockedLayoutSelection(bed, plans, width, length)


def _snapshots(project, plans):
    rows = PlantingPlan.objects.filter(project=project, pk__in=[plan.pk for plan in plans]).values()
    return {row['id']: json.loads(json.dumps(row, cls=DjangoJSONEncoder)) for row in rows}


def _translate(layout, dx, dy):
    return {
        **layout,
        'x_m': float(Decimal(str(layout['x_m'])) + dx),
        'y_m': float(Decimal(str(layout['y_m'])) + dy),
    }


def _apply(project, selection, layouts, previous, before, *, user, actor_label, inverse=None):
    bed, plans = selection.bed, selection.plans
    for plan in plans:
        layout = layouts[plan.pk]
        if min(layout['x_m'], layout['y_m']) < 0 or not layout_inside(
            layout, selection.width_m, selection.length_m,
        ):
            raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('outside')
        plan.layout = layout
    if translated_crop_layouts_overlap(bed, plans, SuccessionRule.for_project(project)):
        raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('overlap')

    changed_at = timezone.now()
    for plan in plans:
        plan.updated_by = user
        plan.updated_at = changed_at
    # Only coordinates and audit metadata change. Bulk update keeps the crop,
    # dates, quantities and rotation acceptance from the locked rows intact.
    PlantingPlan.objects.bulk_update(plans, ['layout', 'updated_by', 'updated_at'])
    current = _snapshots(project, plans)
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        user_name=actor_label, initiated_by_id=user.pk,
        context={
            'bed': bed.pk, 'count': len(plans),
            '_layout_move': {
                'season': plans[0].season_id,
                'layouts': {str(key): row['layout'] for key, row in previous.items()},
                'before': before,
                'after': (
                    inverse.context['_layout_move']['before'] if inverse else
                    {str(key): position_fingerprint(row) for key, row in current.items()}
                ),
            },
            **({'reverted_batch_id': inverse.pk} if inverse else {}),
        },
    )
    revisions = EntityRevision.objects.bulk_create([
        EntityRevision(
            project=project, entity_type='planting_plan', object_id=plan.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot=current[plan.pk],
            changed_fields=_diff_changed_fields(previous[plan.pk], current[plan.pk]),
            display_name=_entity_display_name(plan), user_name=actor_label, batch_operation=batch,
            actor_account_id=batch.initiated_by_id,
        )
        for plan in plans
    ])
    for revision in revisions:
        observe_entity_revision(revision, measure_usage=True)
    batch.completed_at = timezone.now()
    batch.save(update_fields=['completed_at'])
    if inverse:
        inverse.reverted_at = batch.completed_at
        inverse.save(update_fields=['reverted_at'])
    return batch


@transaction.atomic
def move_crop_layouts(project, season_id, data, *, user, actor_label):
    lock_crop_layout_project(project.pk)
    members = {member['id']: member['updated_at'] for member in data['members']}
    selection = _locked_selection(project, data['bed'], members, season_id)
    plans = selection.plans
    changed = [plan for plan in plans if plan.updated_at != members[plan.pk]]
    if changed:
        conflict = GraphicConflict('crop_layout')
        if len(changed) == 1:
            plan = changed[0]
            conflict = GraphicConflict.from_updated_record('crop_layout', plan, members[plan.pk])
        raise CropLayoutMoveConflict('changed', conflict=conflict)
    previous = _snapshots(project, plans)
    before = current_position_revisions(project.pk, previous)
    layouts = {plan.pk: _translate(plan.layout, data['dx_m'], data['dy_m']) for plan in plans}
    batch = _apply(
        project, selection, layouts, previous, before, user=user, actor_label=actor_label,
    )
    return batch, plans


@transaction.atomic
def revert_crop_layout_move(project, batch, *, user, actor_label):
    lock_crop_layout_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise CropLayoutUndoConflict(undone=True)
    move = batch.context['_layout_move']
    layouts = {int(key): layout for key, layout in move['layouts'].items()}
    if not batch.completed_at or not layouts:
        raise CropLayoutUndoConflict()
    selection = _locked_selection(
        project, batch.context['bed'], layouts, move['season'], inverse=True,
    )
    previous = _snapshots(project, selection.plans)
    before = current_position_revisions(project.pk, previous)
    if before != move['after'] or any(
        records.objects.filter(
            project=project, planting_plan_id__in=layouts, updated_at__gt=batch.completed_at,
        ).exists()
        for records in (HarvestAllocation, CropLoss)
    ):
        raise CropLayoutUndoConflict()
    ensure_project_checkpoint(project, user_name=actor_label)
    return _apply(
        project, selection, layouts, previous, before,
        user=user, actor_label=actor_label, inverse=batch,
    )
