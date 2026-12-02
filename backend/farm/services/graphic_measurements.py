"""Check a Graphic resize against the measurements and position it started from."""

from datetime import date
from typing import Any

from django.utils.dateparse import parse_datetime

from farm.history.actors import confirmed_geometry_revision_id
from farm.history.graphic_conflicts import GraphicConflict, GraphicMutationConflict
from farm.history.records import _entity_type_for, _serialize_instance, record_entity_revision
from farm.models import (
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    Location,
)
from farm.services.bed_layouts import place_area_layout, save_location_boundary
from farm.services.graphic_area_moves import graphic_scene_conflict, load_graphic_area_scene
from farm.services.growing_area_geometry import geometry_timeline_revision


class GraphicMeasurementsChanged(GraphicMutationConflict):
    def __init__(self, conflict: GraphicConflict) -> None:
        super().__init__({
            'code': 'geometry_edit_stale',
            'detail': 'The saved measurements or position changed while this editor was open.',
        }, conflict=conflict)


def check_measurement_match(
    area: Bed | Field | Location,
    versions: list[GrowingAreaGeometryVersion],
    as_of: date,
    expected: dict[str, Any],
) -> GrowingAreaGeometryVersion | None:
    """Call under the area lock before saving a checked resize."""
    recorded = next((row for row in reversed(versions) if row.effective_from <= as_of), None)
    kind = _entity_type_for(area)
    updated = parse_datetime(expected['updated_at'])
    if expected['as_of'] != as_of.isoformat():
        raise GraphicMeasurementsChanged(GraphicConflict(kind))
    if (expected['version_id'], expected['revision']) != (
        (recorded.pk, recorded.revision) if recorded else (None, None)
    ):
        source = (
            confirmed_geometry_revision_id(area.project, kind, area.pk, recorded)
            if recorded else None
        )
        conflict = (
            GraphicConflict(kind, (source, kind, area.pk)) if source is not None
            else GraphicConflict.from_updated_record(kind, area, updated)
        )
        raise GraphicMeasurementsChanged(conflict)
    if expected['timeline_revision'] != geometry_timeline_revision(versions):
        raise GraphicMeasurementsChanged(GraphicConflict(kind))
    if updated != area.updated_at:
        raise GraphicMeasurementsChanged(
            GraphicConflict.from_updated_record(kind, area, updated),
        )
    if revision := expected.get('scene_revision'):
        location = area.field.location if isinstance(area, Bed) else (
            area.location if isinstance(area, Field) else area
        )
        scene = load_graphic_area_scene(location)
        actual_revision = scene.revision
        if actual_revision != revision:
            raise GraphicMeasurementsChanged(
                graphic_scene_conflict(scene, revision, actual_revision),
            )
    return recorded


def apply_measurement_placement(
    area: Bed | Field | Location, placement: dict[str, Any], *, actor_label: str,
) -> None:
    position = {axis: placement[axis] for axis in ('x', 'y')}
    if isinstance(area, Location):
        save_location_boundary(area, position, user_name=actor_label)
    else:
        if isinstance(area, Bed):
            position['runs_across_parcel'] = placement['runs_across_parcel']
        place_area_layout(area, position, user_name=actor_label)


def measurement_location(area: Bed | Field | Location) -> Location:
    if isinstance(area, Bed):
        return area.field.location
    return area.location if isinstance(area, Field) else area


def _measurement_layout(area: Bed | Field) -> BedLayout | FieldLayout | None:
    if isinstance(area, Bed):
        return BedLayout.objects.filter(bed=area).first()
    return FieldLayout.objects.filter(field=area).first()


def measurement_placement(area: Bed | Field | Location) -> dict[str, Any] | None:
    if isinstance(area, Location):
        return (None if area.boundary_x is None or area.boundary_y is None
                else {'x': area.boundary_x, 'y': area.boundary_y})
    layout = _measurement_layout(area)
    if layout is None:
        return None
    return {'x': layout.x, 'y': layout.y, **(
        {'runs_across_parcel': layout.runs_across_parcel} if isinstance(layout, BedLayout) else {}
    )}


def restore_measurement_placement(area, placement, *, actor_label):
    if placement is not None:
        apply_measurement_placement(area, placement, actor_label=actor_label)
    elif isinstance(area, Location):
        save_location_boundary(area, None, user_name=actor_label)
    elif (layout := _measurement_layout(area)) is not None:
        record_entity_revision(
            project=area.project, entity_type=_entity_type_for(layout), object_id=layout.pk,
            action=EntityRevision.ACTION_DELETED, display_name=str(layout),
            snapshot={**_serialize_instance(layout), '_project_version_internal': True},
            user_name=actor_label,
        )
        layout.delete()
