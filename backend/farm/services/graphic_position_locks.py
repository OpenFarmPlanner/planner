"""Persist independent positioning safeguards for the Graphic editor."""

from uuid import UUID

from django.db import transaction
from django.db.models import Q
from django.http import Http404
from rest_framework import serializers
from rest_framework.exceptions import APIException

from farm.models import Bed, Field, GraphicPositionLock, PlantingPlan
from farm.services.bed_capacity import lock_crop_layout_project


class GraphicPositionLockSerializer(serializers.Serializer):
    target = serializers.CharField(max_length=42)
    plan_id = serializers.IntegerField(min_value=1, required=False)
    locked = serializers.BooleanField()

    def validate(self, attrs):
        kind, _, key = attrs['target'].partition(':')
        if kind == 'plant' and attrs.get('plan_id'):
            try:
                stem_id = UUID(key)
            except ValueError:
                pass
            else:
                if str(stem_id) == key:
                    return attrs
        if kind in {'field', 'bed', 'layout'} and 'plan_id' not in attrs:
            if key.isascii() and key.isdecimal() and not key.startswith('0') and len(key) <= 19:
                return attrs
        raise serializers.ValidationError({'target': 'Choose an existing Graphic placement.'})


class GraphicPositionLocked(APIException):
    status_code = 409
    default_detail = {
        'code': 'graphic_position_locked',
        'detail': 'Unlock the selected position before changing it.',
    }


class DescendantPositionLocked(GraphicPositionLocked):
    default_detail = {
        'code': 'graphic_descendant_position_locked',
        'detail': 'Unlock the positions in this area before moving it to another location.',
    }


def graphic_position_locks(location_id):
    return list(GraphicPositionLock.objects.filter(location_id=location_id)
                .order_by('target').values_list('target', flat=True))


def require_unlocked_positions(location_id, targets):
    if GraphicPositionLock.objects.filter(location_id=location_id, target__in=targets).exists():
        raise GraphicPositionLocked()


def require_unlocked_area_edit(area):
    if isinstance(area, Bed):
        require_unlocked_positions(area.field.location_id, [f'bed:{area.pk}'])
    elif isinstance(area, Field):
        require_unlocked_positions(area.location_id, [f'field:{area.pk}'])


def require_unlocked_area_reparent(area, parent_id):
    require_unlocked_area_edit(area)
    if isinstance(area, Bed):
        location_id = area.field.location_id
        if Field.objects.filter(
            project_id=area.project_id, pk=parent_id, location_id=location_id,
        ).exists():
            return
        beds = Bed.objects.none()
        plan_scope = Q(bed_id=area.pk)
    elif isinstance(area, Field):
        location_id = area.location_id
        if parent_id == location_id:
            return
        beds = Bed.objects.filter(project_id=area.project_id, field_id=area.pk)
        plan_scope = Q(parcel_id=area.pk) | Q(bed__field_id=area.pk)
    else:
        return
    locks = set(graphic_position_locks(location_id))
    if locks and _has_locked_descendants(area.project_id, locks, beds, plan_scope):
        raise DescendantPositionLocked()


def _has_locked_descendants(project_id, locks, beds, plan_scope):
    if any(f'bed:{pk}' in locks for pk in beds.values_list('pk', flat=True)):
        return True
    plans = PlantingPlan.objects.filter(plan_scope, project_id=project_id)
    for pk, positions, layout in plans.values_list('pk', 'individual_positions', 'layout'):
        if layout and f'layout:{pk}' in locks:
            return True
        if any(f"plant:{stem['id']}" in locks for stem in positions):
            return True
    return False


def require_unlocked_crop_layout_edit(plan, changes, *, allow_unplacement=False):
    if not changes or (allow_unplacement and not changes.get('layout', plan.layout)):
        return
    if plan.layout and (location := plan.growing_area_location):
        require_unlocked_positions(location.pk, [f'layout:{plan.pk}'])


def clear_crop_layout_lock_on_placement_change(plan, before_layout):
    if bool(before_layout) != bool(plan.layout):
        GraphicPositionLock.objects.filter(
            location__project_id=plan.project_id, target=f'layout:{plan.pk}',
        ).delete()


def require_unlocked_stem_edits(plan, positions=None, *, reparented=()):
    originals = {
        str(stem['id']): (float(stem['x_m']), float(stem['y_m']))
        for stem in plan.individual_positions
    }
    changed = {str(stem['id']) for stem in reparented if str(stem.get('id')) in originals}
    if positions is not None:
        replacement = {
            str(stem.get('id')): (float(stem['x_m']), float(stem['y_m'])) for stem in positions
        }
        changed.update(stem_id for stem_id, point in originals.items()
                       if replacement.get(stem_id) != point)
    if changed and (location := plan.growing_area_location):
        require_unlocked_positions(location.pk, [f'plant:{stem}' for stem in changed])


def _target_is_placed(location, data):
    kind, key = data['target'].split(':')
    if kind == 'field':
        return Field.objects.filter(
            project_id=location.project_id, location=location, pk=key,
        ).exists()
    if kind == 'bed':
        return Bed.objects.filter(
            project_id=location.project_id, field__project_id=location.project_id,
            field__location=location, pk=key,
        ).exists()
    plans = PlantingPlan.objects.filter(project_id=location.project_id).filter(
        Q(site=location) | Q(parcel__location=location) | Q(bed__field__location=location),
    )
    if kind == 'layout':
        return plans.filter(pk=key, layout__isnull=False).exclude(layout={}).exists()
    positions = plans.filter(pk=data['plan_id']).values_list(
        'individual_positions', flat=True,
    ).first()
    return any(stem['id'] == key for stem in positions or [])


@transaction.atomic
def set_graphic_position_lock(location, data):
    lock_crop_layout_project(location.project_id)
    if not _target_is_placed(location, data):
        raise Http404
    targets = GraphicPositionLock.objects.filter(location=location, target=data['target'])
    if data['locked']:
        targets.get_or_create(location=location, target=data['target'])
    else:
        targets.delete()
    return graphic_position_locks(location.pk)
