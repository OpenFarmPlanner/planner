"""Checked translations of sibling parcels or beds in the schematic editor."""

from dataclasses import dataclass
from hashlib import sha256
from json import dumps
from math import floor, isfinite

from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers

from farm.history import _serialize_instance, record_entity_revision
from farm.history.graphic_conflicts import GraphicConflict, GraphicMutationConflict
from farm.history.linked_batches import link_batches
from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import revision_batch, start_batch_operation
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
)
from farm.services.bed_layouts import (
    create_bed_layout,
    create_field_layout,
    record_layout_revision,
    save_location_boundary,
)
from farm.services.crop_inheritance import GeneralCropIdentityConflict, lock_crop_project
from farm.services.plant_layouts import layouts_intersect

WORLD_UNITS_PER_METER = 18
POSITION_TOLERANCE = 1e-6


class GraphicAreaMoveConflict(GraphicMutationConflict):
    def __init__(self, code, *, conflict=None):
        super().__init__({'code': code}, conflict=conflict)


class _Coordinate(serializers.FloatField):
    def to_internal_value(self, value):
        result = super().to_internal_value(value)
        if not isfinite(result) or abs(result) > 1e9:
            raise serializers.ValidationError('Enter a finite layout coordinate.')
        return result


class GraphicPointSerializer(serializers.Serializer):
    x = _Coordinate()
    y = _Coordinate()


class GraphicInferredPositionSerializer(GraphicPointSerializer):
    id = serializers.IntegerField(min_value=1)


class GraphicAreaMoveGroupSerializer(serializers.Serializer):
    """Siblings of one parent translated by one stored delta."""

    kind = serializers.ChoiceField(choices=('field', 'bed'))
    parent = serializers.IntegerField(min_value=1)
    ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=1000,
    )
    inferred = GraphicInferredPositionSerializer(many=True, max_length=10000)
    dx = _Coordinate()
    dy = _Coordinate()

    def validate(self, attrs):
        ids = attrs['ids']
        inferred = attrs['inferred']
        if len(set(ids)) != len(ids) or len({entry['id'] for entry in inferred}) != len(inferred):
            raise serializers.ValidationError('Each area can occur only once in the move.')
        if not attrs['dx'] and not attrs['dy']:
            raise serializers.ValidationError('Enter a nonzero translation.')
        return attrs


class GraphicAreaMoveSerializer(serializers.Serializer):
    """One checked move: a single sibling group, or `groups` of several parents (#2152)."""

    revision = serializers.RegexField(r'^[0-9a-f]{64}$')
    groups = GraphicAreaMoveGroupSerializer(many=True, required=False, allow_empty=False,
                                            max_length=200)

    def to_internal_value(self, data):
        attrs = super().to_internal_value(data)
        if 'groups' not in attrs:
            single = {key: value for key, value in data.items() if key != 'revision'}
            group = GraphicAreaMoveGroupSerializer(data=single)
            if not group.is_valid():
                raise serializers.ValidationError(group.errors)
            attrs['groups'] = [group.validated_data]
        return attrs

    def validate_groups(self, groups):
        parents = [(group['kind'], group['parent']) for group in groups]
        moved = [(group['kind'], pk) for group in groups for pk in group['ids']]
        if len(set(parents)) != len(parents) or len(set(moved)) != len(moved):
            raise serializers.ValidationError('Each area can occur only once in the move.')
        return groups


@dataclass(frozen=True)
class GraphicAreaScene:
    location: Location
    fields: dict[int, Field]
    beds: dict[int, Bed]
    field_layouts: dict[int, FieldLayout]
    bed_layouts: dict[int, BedLayout]

    @property
    def revision(self):
        """Revision of the authoritative rows represented by the GET or commit response."""
        location = self.location
        state = (
            (location.pk, location.width_m, location.length_m,
             location.boundary_x, location.boundary_y),
            [(row.pk, row.updated_at.isoformat(), row.width_m, row.length_m, str(row.area_sqm))
             for row in self.fields.values()],
            [(row.pk, row.field_id, row.updated_at.isoformat(), row.width_m, row.length_m,
              str(row.area_sqm)) for row in self.beds.values()],
            [(row.pk, row.updated_at.isoformat(), row.x, row.y, row.version, row.scale)
             for row in self.field_layouts.values()],
            [(row.pk, row.updated_at.isoformat(), row.x, row.y, row.version, row.scale,
              row.runs_across_parcel) for row in self.bed_layouts.values()],
        )
        return sha256(dumps(state, separators=(',', ':')).encode()).hexdigest()

    def siblings(self, kind, parent):
        if kind == 'field' and parent == self.location.pk:
            return self.fields, self.field_layouts, self.location
        if kind == 'bed' and parent in self.fields:
            beds = {pk: bed for pk, bed in self.beds.items() if bed.field_id == parent}
            layouts = {pk: layout for pk, layout in self.bed_layouts.items() if pk in beds}
            return beds, layouts, self.fields[parent]
        raise GraphicAreaMoveConflict('graphic_area_move_changed')


def graphic_scene_conflict(scene: GraphicAreaScene, previous: str, current: str) -> GraphicConflict:
    """A scene hash alone cannot identify a writer. Match one committed transition."""
    site = scene.location
    matches = list(EntityRevision.objects.filter(
        project_id=site.project_id, entity_type='project', object_id=site.project_id,
        batch_operation__project_id=site.project_id,
        batch_operation__operation_type=BatchOperation.TYPE_AREA_MOVE,
        batch_operation__completed_at__isnull=False,
        batch_operation__context__location_id=site.pk,
        batch_operation__context___before_revision=previous,
        batch_operation__context___after_revision=current,
    ).order_by().values_list('pk', flat=True)[:2])
    revision = (matches[0], 'project', site.project_id) if len(matches) == 1 else None
    return GraphicConflict('area_layout', revision)


def load_graphic_area_scene(location, *, lock=False):
    project = location.project_id
    beds = Bed.objects.filter(
        project_id=project, field__project_id=project, field__location=location,
    ).order_by('pk')
    fields = Field.objects.filter(project_id=project, location=location).order_by('pk')
    # Structure changes take the bed locks before parcel locks.
    if lock:
        beds = beds.select_for_update(of=('self',), no_key=True)
        fields = fields.select_for_update(no_key=True)
    bed_rows = {row.pk: row for row in beds}
    field_rows = {row.pk: row for row in fields}
    bed_layouts = BedLayout.objects.filter(project_id=project, bed_id__in=bed_rows).order_by('pk')
    field_layouts = FieldLayout.objects.filter(
        project_id=project, field_id__in=field_rows, location=location,
    ).order_by('pk')
    if lock:
        bed_layouts = bed_layouts.select_for_update(of=('self',), no_key=True)
        field_layouts = field_layouts.select_for_update(no_key=True)
    return GraphicAreaScene(
        location, field_rows, bed_rows,
        {row.field_id: row for row in field_layouts},
        {row.bed_id: row for row in bed_layouts.select_related('bed__field')},
    )


def _locked_scene(project, location_id):
    try:
        lock_crop_project(project.pk)
    except GeneralCropIdentityConflict as exc:
        raise GraphicAreaMoveConflict('graphic_area_move_busy') from exc
    location = get_object_or_404(
        Location.objects.select_for_update(no_key=True), project=project, pk=location_id,
    )
    return load_graphic_area_scene(location, lock=True)


def _dimensions(area, *, across=False):
    width, length = area.width_m, area.length_m
    if not all(value and value > 0 and isfinite(value) for value in (width, length)):
        return None
    return (length, width) if across else (width, length)


def _units_per_meter(kind, parent_size):
    if kind == 'field' or parent_size is None:
        return WORLD_UNITS_PER_METER, WORLD_UNITS_PER_METER
    # Bed offsets are stored in the editor's original, padded parcel frame.
    width, height = (max(1, value * WORLD_UNITS_PER_METER) for value in parent_size)
    short_side = min(width, height)
    if short_side < 72:
        factor = 72 / short_side
        width, height = floor(width * factor + 0.5), floor(height * factor + 0.5)
    return (width - 20) / parent_size[0], (height - 44) / parent_size[1]


def _overlap(first, second):
    x, y, width, height = first
    other_x, other_y, other_width, other_height = second
    across = min(x + width, other_x + other_width) - max(x, other_x)
    along = min(y + height, other_y + other_height) - max(y, other_y)
    if across <= POSITION_TOLERANCE or along <= POSITION_TOLERANCE:
        return 0
    return across * along


def _inside_axis(position, extent, parent_origin, parent_extent):
    far = parent_origin + parent_extent - extent
    # An existing oversized area can move along the axis while spanning the parent.
    return min(parent_origin, far) - POSITION_TOLERANCE <= position <= max(
        parent_origin, far,
    ) + POSITION_TOLERANCE


def _check_translation(kind, parent, siblings, layouts, before, moved, dx, dy, origin):
    parent_size = _dimensions(parent)
    sx, sy = _units_per_meter(kind, parent_size)
    shift_x, shift_y = dx / sx, dy / sy
    rects = {}
    for pk, area in siblings.items():
        size = _dimensions(area, across=getattr(layouts.get(pk), 'runs_across_parcel', False))
        if size:
            x, y = before[pk]
            rects[pk] = (x / sx, y / sy, *size)
    stationary = [rect for pk, rect in rects.items() if pk not in moved]
    for pk in moved & rects.keys():
        x, y, width, height = old = rects[pk]
        x, y = x + shift_x, y + shift_y
        if parent_size is not None:
            left, top = origin[0] / sx, origin[1] / sy
            if (
                not _inside_axis(x, width, left, parent_size[0])
                or not _inside_axis(y, height, top, parent_size[1])
            ):
                raise GraphicAreaMoveConflict('graphic_area_move_outside')
        new = x, y, width, height
        if any(
            _overlap(new, sibling) > _overlap(old, sibling) + POSITION_TOLERANCE
            for sibling in stationary
        ):
            raise GraphicAreaMoveConflict('graphic_area_move_overlap')


def graphic_history_revision(scene):
    """Include dated geometry even when the version changed is absent from the mirror."""
    versions = GrowingAreaGeometryVersion.objects.filter(
        Q(location_id=scene.location.pk) | Q(field_id__in=scene.fields) | Q(bed_id__in=scene.beds),
        project_id=scene.location.project_id,
    ).order_by('pk').values_list('pk', 'revision', 'superseded')
    state = dumps((scene.revision, list(versions)), separators=(',', ':'))
    return sha256(state.encode()).hexdigest()


def current_graphic_history_revision(scene, history_revision):
    # Undo/redo writes receive a new database revision while returning to a
    # previously verified geometry state. An intervening ordinary edit breaks
    # this chain, even if its final coordinates look identical.
    context = BatchOperation.objects.filter(
        project_id=scene.location.project_id, context__location_id=scene.location.pk,
        context___after_logical__isnull=False, completed_at__isnull=False,
    ).order_by('-pk').values_list('context', flat=True).first()
    if context:
        expected = context.get('_after_history_revision')
        current = history_revision if expected else scene.revision
        if (expected or context['_after_revision']) == current:
            return context['_after_logical']
        return current
    return history_revision


def _apply(kind, siblings, layouts, positions, *, actor_label):
    for pk, point in sorted(positions.items()):
        if pk not in layouts:
            coords = dict(zip(('x', 'y'), point, strict=True))
            create = create_field_layout if kind == 'field' else create_bed_layout
            create(siblings[pk], coords, user_name=actor_label)
        else:
            layout = layouts[pk]
            if (layout.x, layout.y) == tuple(point):
                continue
            previous = _serialize_instance(layout)
            layout.x, layout.y = point
            layout.save(update_fields=['x', 'y', 'updated_at'])
            record_layout_revision(layout, previous, user_name=actor_label)


def placed_direct_layouts(parent, *, first_season=None):
    parent_lookup = 'site_id' if isinstance(parent, Location) else 'parcel_id'
    plans = PlantingPlan.objects.filter(
        project_id=parent.project_id, direct_area=True, season__deleted_at__isnull=True,
        **{parent_lookup: parent.pk},
    ).exclude(layout={})
    if first_season is not None:
        plans = plans.filter(
            Q(season__isnull=True) | Q(season__end_date__gte=first_season.start_date),
        )
    return list(plans.values_list('layout', flat=True))


def check_child_area_position(parent, area, placement, crops, *, boundary=None):
    """Check a child's stored footprint against direct plantings in its parent."""
    if not crops:
        return
    if placement is None:
        raise GraphicAreaMoveConflict('graphic_area_child_position_required')
    parent_size = _dimensions(parent)
    size = _dimensions(area, across=placement.get('runs_across_parcel', False))
    if parent_size is None or size is None:
        raise GraphicAreaMoveConflict('graphic_area_move_layout_unmeasured')
    x0 = y0 = 0
    site = isinstance(parent, Location)
    if site:
        x0, y0 = parent.boundary_x, parent.boundary_y
        if boundary is not None:
            x0, y0 = boundary['x'], boundary['y']
    if x0 is None or y0 is None:
        raise GraphicAreaMoveConflict('graphic_area_move_layout_unmeasured')
    sx, sy = _units_per_meter('field' if site else 'bed', parent_size)
    child = {
        'x_m': (placement['x'] - x0) / sx, 'y_m': (placement['y'] - y0) / sy,
        'width_m': size[0], 'length_m': size[1],
    }
    if any(layouts_intersect(child, crop) for crop in crops):
        raise GraphicAreaMoveConflict('graphic_area_move_layout_overlap')


def _check_direct_layouts(parent, siblings, layouts, positions, *, boundary):
    crops = placed_direct_layouts(parent)
    if not crops:
        return
    for pk, point in positions.items():
        existing = layouts.get(pk)
        if existing is not None and (existing.x, existing.y) == tuple(point):
            continue
        x, y = point
        placement = {
            'x': x, 'y': y, 'runs_across_parcel': getattr(existing, 'runs_across_parcel', False),
        }
        check_child_area_position(parent, siblings[pk], placement, crops, boundary=boundary)


def _record_move(project, scene, kind, parent, before, after, *, user, actor_label,
                 boundary=None, prior_batch=None):
    siblings, layouts, container = scene.siblings(kind, parent)
    _check_direct_layouts(container, siblings, layouts, after, boundary=boundary)
    before_revision = scene.revision
    before_logical = current_graphic_history_revision(scene, graphic_history_revision(scene))
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_AREA_MOVE,
        initiated_by_id=user.pk, user_name=actor_label,
    )
    with revision_batch(batch):
        _apply(kind, siblings, layouts, after, actor_label=actor_label)
        if boundary is not None:
            save_location_boundary(scene.location, boundary, user_name=actor_label)
        record_entity_revision(
            project=project, entity_type='project', object_id=project.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot={},
            display_name=project.name, user_name=actor_label,
        )
    result = load_graphic_area_scene(scene.location)
    after_history_revision = graphic_history_revision(result)
    after_logical = (prior_batch.context['_before_logical'] if prior_batch
                     else after_history_revision)
    batch.context = {
        'location_id': scene.location.pk, 'kind': kind, 'parent': parent,
        '_before': before, '_after': after, '_before_logical': before_logical,
        '_before_revision': before_revision, '_after_revision': result.revision,
        '_after_logical': after_logical,
        '_after_history_revision': after_history_revision,
    }
    if prior_batch:
        batch.context['reverted_batch_id'] = prior_batch.pk
        prior_batch.reverted_at = timezone.now()
        prior_batch.save(update_fields=['reverted_at'])
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return result, batch


def _move_group(project, scene, group, *, user, actor_label):
    kind, parent_id, dx, dy = group['kind'], group['parent'], group['dx'], group['dy']
    siblings, layouts, parent = scene.siblings(kind, parent_id)
    selected = set(group['ids'])
    inferred = {row['id']: (row['x'], row['y']) for row in group['inferred']}
    if not selected <= siblings.keys() or inferred.keys() != siblings.keys() - layouts.keys():
        raise GraphicAreaMoveConflict('graphic_area_move_changed')
    starts = {pk: (layout.x, layout.y) for pk, layout in layouts.items()} | inferred
    origin = (0, 0)
    boundary = None
    if kind == 'field':
        if parent.boundary_x is not None and parent.boundary_y is not None:
            origin = parent.boundary_x, parent.boundary_y
        elif _dimensions(parent):
            origin = tuple(map(min, zip(*starts.values(), strict=True)))
            boundary = dict(zip(('x', 'y'), origin, strict=True))
    _check_translation(kind, parent, siblings, layouts, starts, selected, dx, dy, origin)
    after = {pk: (starts[pk][0] + dx, starts[pk][1] + dy) for pk in selected}
    # Materialize previously inferred positions in the same commit, so the
    # editor's automatic packing cannot move stationary siblings on reload.
    before = {pk: starts[pk] for pk in selected | inferred.keys()}
    return _record_move(project, scene, kind, parent_id, before, inferred | after,
                        user=user, actor_label=actor_label, boundary=boundary)


@transaction.atomic
def move_graphic_areas(project, location_id, data, *, user, actor_label):
    scene = _locked_scene(project, location_id)
    actual_revision = scene.revision
    if actual_revision != data['revision']:
        raise GraphicAreaMoveConflict('graphic_area_move_changed', conflict=graphic_scene_conflict(
            scene, data['revision'], actual_revision,
        ))
    groups = data['groups']
    moved_fields = {pk for group in groups if group['kind'] == 'field' for pk in group['ids']}
    if any(group['kind'] == 'bed' and group['parent'] in moved_fields for group in groups):
        # A moved parcel already carries its beds; moving them again would double the delta.
        raise GraphicAreaMoveConflict('graphic_area_move_changed')
    ensure_project_checkpoint(project)
    batches = []
    for group in groups:
        scene, batch = _move_group(project, scene, group, user=user, actor_label=actor_label)
        batches.append(batch)
    return scene, link_batches(batches)


@transaction.atomic
def revert_graphic_area_move(project, batch, *, user, actor_label):
    # Read the batch again under the scene lock to synchronize with a second
    # undo of the same receipt and with movements in the same location.
    context = batch.context
    scene = _locked_scene(project, context['location_id'])
    batch.refresh_from_db(fields=['reverted_at'])
    if batch.reverted_at is not None:
        raise GraphicAreaMoveConflict('graphic_area_move_undo_done')
    current_logical = current_graphic_history_revision(scene, graphic_history_revision(scene))
    if current_logical != context['_after_logical']:
        raise GraphicAreaMoveConflict('graphic_area_move_changed')
    kind, before, after = context['kind'], context['_before'], context['_after']
    return _record_move(
        project, scene, kind, context['parent'],
        {int(pk): point for pk, point in after.items()},
        {int(pk): point for pk, point in before.items()},
        user=user, actor_label=actor_label, prior_batch=batch,
    )
