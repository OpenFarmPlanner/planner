"""Check a Graphic resize against the measurements and position it started from."""

from datetime import date
from typing import Any

from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import APIException

from farm.models import Bed, Field, GrowingAreaGeometryVersion, Location
from farm.services.bed_layouts import place_area_layout, save_location_boundary
from farm.services.graphic_area_moves import load_graphic_area_scene
from farm.services.growing_area_geometry import geometry_timeline_revision


class GraphicMeasurementsChanged(APIException):
    status_code = 409

    def __init__(self) -> None:
        super().__init__({
            'code': 'geometry_edit_stale',
            'detail': 'The saved measurements or position changed while this editor was open.',
        })


def check_measurement_match(
    area: Bed | Field | Location,
    versions: list[GrowingAreaGeometryVersion],
    as_of: date,
    expected: dict[str, Any],
) -> GrowingAreaGeometryVersion | None:
    """Call under the area lock before saving a checked resize."""
    recorded = next((row for row in reversed(versions) if row.effective_from <= as_of), None)
    if (
        expected['as_of'] != as_of.isoformat()
        or parse_datetime(expected['updated_at']) != area.updated_at
        or expected['version_id'] != (recorded.pk if recorded else None)
        or expected['revision'] != (recorded.revision if recorded else None)
        or expected['timeline_revision'] != geometry_timeline_revision(versions)
    ):
        raise GraphicMeasurementsChanged()
    if revision := expected.get('scene_revision'):
        location = area.field.location if isinstance(area, Bed) else (
            area.location if isinstance(area, Field) else area
        )
        if load_graphic_area_scene(location).revision != revision:
            raise GraphicMeasurementsChanged()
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
