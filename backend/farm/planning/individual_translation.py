"""Translate existing stem coordinates without changing their plan or parent."""

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    start_batch_operation,
)
from farm.measurements import LENGTH_PLACES
from farm.models import BatchOperation, EntityRevision, PlantingPlan
from farm.services.crop_inheritance import lock_crop_project

from .individual_graphic import (
    METRIC_COORDINATE_PLACES,
    FiniteCoordinate,
    GraphicSceneSerializer,
    IndividualGraphicConflict,
    coordinate_places_field,
    geometry_changed,
    lock_graphic_scene,
    plan_parent_key,
)
from .individual_planting import (
    MAX_INDIVIDUAL_POSITIONS,
    PlacementConflict,
    check_placement_version,
    lock_placement_parent,
    positions_fit_parent,
)
from .position_history import current_position_revision, position_fingerprint


class IndividualTranslationSerializer(serializers.Serializer):
    placement_updated_at = serializers.DateTimeField()
    stems = serializers.ListField(
        child=serializers.UUIDField(), allow_empty=False, max_length=MAX_INDIVIDUAL_POSITIONS,
    )
    scene = GraphicSceneSerializer(required=False)
    dx_m = FiniteCoordinate()
    dy_m = FiniteCoordinate()
    coordinate_places = coordinate_places_field()

    def validate(self, attrs):
        if len(set(attrs['stems'])) != len(attrs['stems']):
            raise serializers.ValidationError('Include each selected stem only once.')
        places = attrs.get('coordinate_places', METRIC_COORDINATE_PLACES)
        attrs['dx_m'], attrs['dy_m'] = round(attrs['dx_m'], places), round(attrs['dy_m'], places)
        if not attrs['dx_m'] and not attrs['dy_m']:
            raise serializers.ValidationError('Enter a nonzero translation.')
        return attrs


def _position_frame(project, plan, submitted):
    location = plan.growing_area_location
    parent = plan.placement_parent
    if not location or not parent:
        raise geometry_changed()
    if not submitted:
        if location.width_m and location.length_m:
            raise geometry_changed()
        return lock_placement_parent(parent), None, None
    if location.pk != submitted['location']:
        raise geometry_changed()
    scene = lock_graphic_scene(project, submitted)
    kind, parent_id = plan_parent_key(plan)
    if kind == 'location':
        area = scene.site
    elif kind == 'field':
        area = scene.parcels.get(parent_id)
    else:
        area = next((item for item in scene.beds_by_field.get(parent.field_id, [])
                     if item.entity.pk == parent_id), None)
    if area is None or not area.measured:
        raise geometry_changed()
    return area.entity, scene, area


def _validate_stem_parent(scene, area, stem):
    frame = area.footprint
    x, y = stem['x_m'], stem['y_m']
    across, along = (frame.width - y, x) if area.across else (x, y)
    scene.resolve({'x_m': frame.x + across, 'y_m': frame.y + along, 'parent': area.parent})


def _write_translation(project, plan, positions, *, user, actor_label, submitted, inverse=None):
    before = _serialize_instance(plan)
    logical_before = current_position_revision(plan, snapshot=before)
    ensure_project_checkpoint(project)
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_INDIVIDUAL_PLACEMENT,
        user_name=actor_label, initiated_by_id=user.pk,
        context={'plan': plan.pk, 'position_only': True, '_position_before': logical_before,
                 '_positions': plan.individual_positions, '_scene': submitted},
    )
    plan.individual_positions = positions
    plan.updated_by = user
    plan.save(update_fields=['individual_positions', 'updated_by', 'updated_at'])
    snapshot = _serialize_instance(plan)
    record_entity_revision(
        project=project, entity_type='planting_plan', object_id=plan.pk,
        action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
        display_name=_entity_display_name(plan),
        changed_fields=_diff_changed_fields(before, snapshot),
        user_name=actor_label, batch_operation=batch,
    )
    if inverse is None:
        batch.context['_position_after'] = position_fingerprint(snapshot)
    else:
        batch.context['_position_after'] = inverse.context['_position_before']
        batch.context['reverted_batch_id'] = inverse.pk
        inverse.reverted_at = timezone.now()
        inverse.save(update_fields=['reverted_at'])
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return batch


def translate_individual_stems(project, plan, data, *, user, actor_label):
    if not plan.is_individual:
        raise PlacementConflict()
    check_placement_version(plan, data['placement_updated_at'])
    selected = {str(stem) for stem in data['stems']}
    if not selected <= {stem['id'] for stem in plan.individual_positions}:
        raise PlacementConflict()
    submitted = data.get('scene')
    parent, scene, area = _position_frame(project, plan, submitted)
    dx, dy = data['dx_m'], data['dy_m']
    if area is not None and area.across:
        dx, dy = dy, -dx
    positions = [
        {
            **stem,
            'x_m': round(stem['x_m'] + dx, LENGTH_PLACES),
            'y_m': round(stem['y_m'] + dy, LENGTH_PLACES),
        }
        if stem['id'] in selected else stem for stem in plan.individual_positions
    ]
    if not positions_fit_parent(parent, positions):
        raise IndividualGraphicConflict('individual_outside_location')
    if scene is not None:
        for stem in positions:
            if stem['id'] in selected:
                _validate_stem_parent(scene, area, stem)
    if positions == plan.individual_positions:
        return None
    return _write_translation(
        project, plan, positions, user=user, actor_label=actor_label, submitted=submitted,
    )


@transaction.atomic
def undo_individual_translation(project, batch, *, user, actor_label):
    lock_crop_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise IndividualGraphicConflict('individual_placement_undo_done')
    plan = PlantingPlan.objects.select_for_update().filter(
        project=project, pk=batch.context['plan'],
    ).first()
    if not plan or current_position_revision(plan) != batch.context['_position_after']:
        raise IndividualGraphicConflict('individual_placement_undo_changed')
    positions = batch.context['_positions']
    submitted = batch.context['_scene']
    try:
        parent, scene, area = _position_frame(project, plan, submitted)
        if not positions_fit_parent(parent, positions):
            raise geometry_changed()
        if scene is not None:
            current_positions = {stem['id']: stem for stem in plan.individual_positions}
            for stem in positions:
                if current_positions.get(stem['id']) != stem:
                    _validate_stem_parent(scene, area, stem)
    except IndividualGraphicConflict as exc:
        raise IndividualGraphicConflict('individual_placement_undo_changed') from exc
    return _write_translation(
        project, plan, positions, user=user, actor_label=actor_label,
        submitted=submitted, inverse=batch,
    )
