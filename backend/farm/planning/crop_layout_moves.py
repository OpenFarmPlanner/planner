"""Checked translation and exact inverses for layouts sharing a parent."""

import json
from copy import copy
from dataclasses import dataclass, replace

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from farm.history.graphic_conflicts import GraphicConflict, GraphicMutationConflict
from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import _diff_changed_fields, _entity_display_name, start_batch_operation
from farm.measurements import LENGTH_PLACES, is_whole_centimetres
from farm.models import (
    BatchOperation,
    Bed,
    CropLoss,
    EntityRevision,
    Field,
    HarvestAllocation,
    Location,
    PlantingPlan,
)
from farm.services.bed_capacity import (
    SuccessionRule,
    crop_layout_capacity_issue,
    direct_layout_capacity_issue,
    lock_crop_layout_project,
    translated_crop_layouts_overlap,
)
from farm.services.growing_area_geometry import (
    AvailabilityIndex,
    geometry_view_date,
    resolve_geometry,
)
from farm.services.plant_layouts import layout_inside, translate_layout
from farm.services.usage_capture import observe_entity_revision

from .crop_layout_relocation import proposed_area_layout, relocated_layout
from .crop_layout_writes import CropLayoutUndoConflict
from .direct_crop_layout import direct_layout_geometry_issue
from .individual_graphic import GraphicSceneSerializer, lock_graphic_scene
from .position_history import current_position_revisions, position_fingerprint


class CropLayoutMoveMemberSerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1)
    updated_at = serializers.DateTimeField()


LAYOUT_PARENTS = {'bed': Bed, 'parcel': Field, 'site': Location}


class CropLayoutMoveSerializer(serializers.Serializer):
    bed = serializers.IntegerField(min_value=1, required=False)
    parcel = serializers.IntegerField(min_value=1, required=False)
    site = serializers.IntegerField(min_value=1, required=False)
    graphic_scene = GraphicSceneSerializer(required=False)
    destination_bed = serializers.IntegerField(min_value=1, required=False)
    proposed_y_m = serializers.DecimalField(
        max_digits=16, decimal_places=9, min_value=0, required=False,
    )
    members = CropLayoutMoveMemberSerializer(many=True, allow_empty=False, max_length=100)
    dx_m = serializers.DecimalField(max_digits=16, decimal_places=LENGTH_PLACES)
    dy_m = serializers.DecimalField(max_digits=16, decimal_places=LENGTH_PLACES)

    def validate(self, data):
        parents = LAYOUT_PARENTS.keys() & data.keys()
        if len(parents) != 1 or ('bed' not in parents and 'graphic_scene' not in data):
            raise serializers.ValidationError(
                'Include one parent and the current scene for a parcel or location.'
            )
        if len({member['id'] for member in data['members']}) != len(data['members']):
            raise serializers.ValidationError({
                'members': 'Include each selected layout only once.',
            })
        if 'destination_bed' in data or 'proposed_y_m' in data:
            if 'bed' not in data or len(data['members']) != 1:
                raise serializers.ValidationError('Place or transfer one layout at a time.')
            target = data.get('destination_bed', data['bed'])
            if target != data['bed'] and 'graphic_scene' not in data:
                raise serializers.ValidationError('A bed transfer requires the current scene.')
        if not (data['dx_m'] or data['dy_m']):
            raise serializers.ValidationError('Enter a nonzero translation.')
        return data


class MovedCropLayoutSerializer(CropLayoutMoveMemberSerializer):
    layout = serializers.DictField()
    bed = serializers.IntegerField(allow_null=True)


class CropLayoutMoveReceiptSerializer(serializers.Serializer):
    batch_id = serializers.IntegerField()
    members = MovedCropLayoutSerializer(many=True)


class CropLayoutMoveConflict(GraphicMutationConflict):
    def __init__(self, reason, *, conflict=None):
        detail = {
            'changed': 'A selected layout or its bed changed. Review the current positions.',
            'outside': 'The whole layout must fit inside one measured growing area.',
            'capacity': 'The destination has insufficient area during this planting.',
            'unavailable': 'The destination is unavailable on the planting date.',
            'geometry': 'The selected layout no longer fits the current growing areas.',
            'overlap': 'Another crop occupies part of the destination during the same period.',
            'multi_part': (
                'A plan drawn as several layouts stays in its growing area. '
                'Plan the other growing area separately.'
            ),
        }
        super().__init__({'code': f'crop_layout_move_{reason}', 'detail': detail[reason]},
                         conflict=conflict)


@dataclass(frozen=True)
class LockedLayoutSelection:
    parent_field: str
    parent: Bed | Field | Location
    plans: list[PlantingPlan]
    width_m: float
    length_m: float


def _parent_dimensions(project, key, parent, season):
    as_of = geometry_view_date(season)
    geometry = resolve_geometry(project, as_of, loaded=[parent], with_ancestors=False).get(
        {'bed': 'bed', 'parcel': 'field', 'site': 'location'}[key], parent.pk,
    )
    if geometry is None or not geometry.assignable:
        return None, None
    # Graphic shows present dimensions when no version is recorded at this date.
    if geometry.version_id is None:
        return parent.width_m, parent.length_m
    return geometry.width_m, geometry.length_m


def _locked_selection(
    project, parent_field, parent_id, plan_ids, season_id, *, inverse=False, allow_unplaced=False,
):
    error = CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('changed')
    ownership = {
        'bed': {'field__project': project, 'field__location__project': project},
        'parcel': {'location__project': project},
        'site': {},
    }
    parent = LAYOUT_PARENTS[parent_field].objects.filter(
        pk=parent_id, project=project, **ownership[parent_field],
    )
    if parent_field == 'bed':
        parent = parent.select_for_update(of=('self',)).select_related('field')
    parent = parent.first()
    if parent is None or season_id is None:
        raise error
    plans = list(PlantingPlan.objects.select_for_update(of=('self',)).filter(
        pk__in=plan_ids, project=project, season_id=season_id, season__project=project,
        season__deleted_at__isnull=True, crop__deleted_at__isnull=True,
        **{parent_field: parent},
    ).select_related('crop', 'season', 'growing_method').order_by('pk'))
    if not plans or len(plans) != len(plan_ids) or any(
        (not plan.layout and not allow_unplaced) or plan.is_individual or not plan.crop_id
        or (not inverse and plan.season.end_date < timezone.localdate())
        for plan in plans
    ):
        raise error
    width, length = _parent_dimensions(project, parent_field, parent, plans[0].season)
    if not width or not length:
        raise error
    for plan in plans:
        setattr(plan, parent_field, parent)
    return LockedLayoutSelection(parent_field, parent, plans, width, length)


def _snapshots(project, plans):
    rows = PlantingPlan.objects.filter(project=project, pk__in=[plan.pk for plan in plans]).values()
    return {row['id']: json.loads(json.dumps(row, cls=DjangoJSONEncoder)) for row in rows}


def _check_destination(project, selection, layouts, scene, *, inverse, single):
    parent, plans = selection.parent, selection.plans
    for plan in plans:
        layout = layouts[plan.pk]
        if layout and (min(layout['x_m'], layout['y_m']) < 0 or not layout_inside(
            layout, selection.width_m, selection.length_m,
        )):
            raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('outside')
        plan.layout = layout
    rule = SuccessionRule.for_project(project)
    if single:
        plan, = plans
        plan.bed = parent
        issue = crop_layout_capacity_issue(plan, parent, rule, check_unplaced=True)
        if issue:
            reason = 'capacity' if issue == 'layout_bed_capacity' else 'overlap'
            raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict(reason)
        overlap = False
    elif selection.parent_field == 'bed':
        overlap = translated_crop_layouts_overlap(parent, plans, rule)
    else:
        moving = tuple(plans)
        if any(direct_layout_geometry_issue(plan, scene) for plan in plans):
            raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('geometry')
        overlap = any(direct_layout_capacity_issue(plan, rule, moving=moving) for plan in plans)
    if overlap:
        raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('overlap')


def _apply(
    project, selection, layouts, previous, before, *, user, actor_label, scene=None,
    inverse=None, single=False,
):
    parent, plans = selection.parent, selection.plans
    _check_destination(project, selection, layouts, scene, inverse=inverse, single=single)
    plan = plans[0]
    changed_at = timezone.now()
    for member in plans:
        member.updated_by = user
        member.updated_at = changed_at
    fields = ['layout', 'updated_by', 'updated_at']
    if single and previous[plan.pk]['bed_id'] != parent.pk:
        # A recorded rotation acceptance belongs to the original bed. Restore it
        # only when applying the checked inverse of that exact reassignment.
        restored = inverse.context['_layout_move'].get('rotation', {}) if inverse else {}
        plan.rotation_conflict_accepted_at = restored.get('at')
        plan.rotation_conflict_accepted_by_id = restored.get('by')
        fields.extend(['bed', 'rotation_conflict_accepted_at', 'rotation_conflict_accepted_by'])
    PlantingPlan.objects.bulk_update(plans, fields)
    current = _snapshots(project, plans)
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        user_name=actor_label, initiated_by_id=user.pk,
        context={
            selection.parent_field: parent.pk, 'count': len(plans),
            '_layout_move': {
                'season': plans[0].season_id,
                'layouts': {str(key): row['layout'] for key, row in previous.items()},
                'before': before,
                **({
                    'source_bed': previous[plan.pk]['bed_id'],
                    'rotation': {'at': previous[plan.pk]['rotation_conflict_accepted_at'],
                                 'by': previous[plan.pk]['rotation_conflict_accepted_by_id']},
                } if single else {}),
                **({'graphic_scene': scene} if scene is not None else {}),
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


def _with_destination(project, selection, bed, *, inverse=False):
    plan, = selection.plans
    day = plan.planting_date or plan.season.start_date
    if not AvailabilityIndex(project, beds=[bed.pk]).available('bed', bed.pk, day):
        raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('unavailable')
    dated = resolve_geometry(project, geometry_view_date(plan.season), loaded=[bed]).get(
        'bed', bed.pk,
    )
    if not dated or not dated.assignable or dated.parent_id != bed.field_id:
        raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('geometry')
    width, length = ((bed.width_m, bed.length_m) if dated.version_id is None
                     else (dated.width_m, dated.length_m))
    if not width or not length:
        raise CropLayoutUndoConflict() if inverse else CropLayoutMoveConflict('geometry')
    selected_bed = copy(bed)
    selected_bed.width_m, selected_bed.length_m = width, length
    return replace(selection, parent=selected_bed, width_m=width, length_m=length)


@transaction.atomic
def move_crop_layouts(project, season_id, data, *, user, actor_label):
    lock_crop_layout_project(project.pk)
    members = {member['id']: member['updated_at'] for member in data['members']}
    parent_field = next(iter(LAYOUT_PARENTS.keys() & data.keys()))
    promotion = 'proposed_y_m' in data
    selection = _locked_selection(
        project, parent_field, data[parent_field], members, season_id, allow_unplaced=promotion,
    )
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
    if promotion:
        plan, = plans
        layout = proposed_area_layout(
            plan, selection.width_m, selection.length_m, data['proposed_y_m'],
        )
        if layout is None:
            raise CropLayoutMoveConflict('changed')
        layouts = {plan.pk: translate_layout(layout, data['dx_m'], data['dy_m'])}
    else:
        layouts = {
            plan.pk: translate_layout(plan.layout, data['dx_m'], data['dy_m']) for plan in plans
        }
    target_id = data.get('destination_bed')
    if target_id is not None and target_id != selection.parent.pk:
        plan, = plans
        if plan.layout.get('parts'):
            # Moving one part across would split the plan; moving all would move unseen parts.
            raise CropLayoutMoveConflict('multi_part')
        transfer = relocated_layout(
            project, data['graphic_scene'], plan, target_id, layouts[plan.pk],
            in_centimetres=all(is_whole_centimetres(data[axis]) for axis in ('dx_m', 'dy_m')),
        )
        if transfer is None:
            raise CropLayoutMoveConflict('outside')
        target, layouts[plan.pk] = transfer
        if layouts[plan.pk] is None:
            raise CropLayoutMoveConflict('geometry')
        selection = _with_destination(project, selection, target)
    batch = _apply(
        project,
        selection,
        layouts,
        previous,
        before,
        user=user,
        actor_label=actor_label,
        scene=data.get('graphic_scene'), single=promotion or target_id is not None,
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
    parent_field = next(iter(LAYOUT_PARENTS.keys() & batch.context.keys()))
    selection = _locked_selection(
        project, parent_field, batch.context[parent_field], layouts, move['season'], inverse=True,
        allow_unplaced='source_bed' in move,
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
    if 'source_bed' in move and move['source_bed'] != selection.parent.pk:
        scene = lock_graphic_scene(project, move['graphic_scene'], season=selection.plans[0].season)
        target = scene.area(('bed', move['source_bed']))
        if not target.measured:
            raise CropLayoutUndoConflict()
        selection = _with_destination(project, selection, target.entity, inverse=True)
    return _apply(
        project, selection, layouts, previous, before,
        user=user, actor_label=actor_label, scene=move.get('graphic_scene'),
        inverse=batch, single='source_bed' in move,
    )
