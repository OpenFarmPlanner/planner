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
        descendants = Q(plan__bed=area)
    elif isinstance(area, Field):
        location_id = area.location_id
        if parent_id == location_id:
            return
        descendants = Q(bed__field=area) | Q(plan__parcel=area) | Q(plan__bed__field=area)
    else:
        return
    if GraphicPositionLock.objects.filter(descendants, location_id=location_id).exists():
        raise DescendantPositionLocked()


def require_unlocked_crop_layout_edit(plan, changes, *, allow_unplacement=False):
    if not changes or (allow_unplacement and not changes.get('layout', plan.layout)):
        return
    if plan.layout and (location := plan.growing_area_location):
        require_unlocked_positions(location.pk, [f'layout:{plan.pk}'])


def clear_crop_layout_lock_on_placement_change(plan, before_layout):
    if bool(before_layout) != bool(plan.layout):
        GraphicPositionLock.objects.filter(plan=plan, target=f'layout:{plan.pk}').delete()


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


def _placed_target_owner(location, data):
    kind, key = data['target'].split(':')
    if kind == 'field':
        exists = Field.objects.filter(
            project_id=location.project_id, location=location, pk=key,
        ).exists()
        return {'field_id': key} if exists else None
    if kind == 'bed':
        exists = Bed.objects.filter(
            project_id=location.project_id, field__project_id=location.project_id,
            field__location=location, pk=key,
        ).exists()
        return {'bed_id': key} if exists else None
    plans = PlantingPlan.objects.filter(project_id=location.project_id).filter(
        Q(site=location) | Q(parcel__location=location) | Q(bed__field__location=location),
    )
    if kind == 'layout':
        exists = plans.filter(pk=key, layout__isnull=False).exclude(layout={}).exists()
        return {'plan_id': key} if exists else None
    plan_id = data['plan_id']
    positions = plans.filter(pk=plan_id).values_list(
        'individual_positions', flat=True,
    ).first()
    return {'plan_id': plan_id} if any(stem['id'] == key for stem in positions or []) else None


def _lock_matches_current_placement(lock):
    if lock.field_id:
        return lock.field.location_id == lock.location_id
    if lock.bed_id:
        return lock.bed.field.location_id == lock.location_id
    plan = lock.plan
    location = plan.growing_area_location
    if not location or location.pk != lock.location_id:
        return False
    kind, key = lock.target.split(':')
    if kind == 'layout':
        return bool(plan.layout)
    return any(stem['id'] == key for stem in plan.individual_positions)


def prune_unplaced_position_locks(project_id):
    """Keep preferences only for surviving placements after a project restore."""
    locks = GraphicPositionLock.objects.filter(location__project_id=project_id)
    scoped = locks.select_related(
        'field', 'bed__field', 'plan__site', 'plan__parcel__location', 'plan__bed__field__location',
    )
    stale = [lock.pk for lock in scoped.iterator() if not _lock_matches_current_placement(lock)]
    if stale:
        locks.filter(pk__in=stale).delete()


@transaction.atomic
def set_graphic_position_lock(location, data):
    lock_crop_layout_project(location.project_id)
    owner = _placed_target_owner(location, data)
    if owner is None:
        raise Http404
    targets = GraphicPositionLock.objects.filter(location=location, target=data['target'])
    if data['locked']:
        targets.get_or_create(location=location, target=data['target'], defaults=owner)
    else:
        targets.delete()
    return graphic_position_locks(location.pk)
