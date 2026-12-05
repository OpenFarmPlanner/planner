"""Check parcel and location crop layouts against the current Graphic scene."""

from farm.models import PlantingPlan
from farm.planning.individual_graphic import IndividualGraphicConflict, lock_graphic_scene
from farm.services.plant_layouts import layout_bounds, layouts_intersect


def direct_layout_geometry_issue(
    plan: PlantingPlan, supplied: dict | None, *, positions: list[dict] | None = None,
) -> str | None:
    if supplied is None:
        return 'layout_scene_required'
    location = plan.growing_area_location
    if location is None or supplied['location'] != location.pk:
        return 'layout_scene_changed'
    try:
        scene = lock_graphic_scene(plan.project, supplied)
    except IndividualGraphicConflict:
        return 'layout_scene_changed'
    target = scene.parcels.get(plan.parcel_id) if plan.parcel_id else scene.site
    if target is None or not target.measured:
        return 'layout_needs_measured_parent'
    left, top, right, bottom = map(float, layout_bounds(plan.layout))
    left += target.footprint.x
    right += target.footprint.x
    top += target.footprint.y
    bottom += target.footprint.y
    if scene.site.measured and not (
        scene.site.footprint.contains(left, top) and scene.site.footprint.contains(right, bottom)
    ):
        return 'layout_outside_parent'
    excluded = [
        *(area for key, area in scene.parcels.items() if key != plan.parcel_id),
        *scene.beds_by_field.get(plan.parcel_id, ()),
    ]
    translated = {**plan.layout, 'x_m': left, 'y_m': top}
    for child in excluded:
        box = child.footprint
        if layouts_intersect(translated, {
            'x_m': box.x, 'y_m': box.y, 'width_m': box.width, 'length_m': box.height,
        }):
            return 'layout_crosses_child_area'
        if positions and any(box.contains(
            target.footprint.x + point['x_m'], target.footprint.y + point['y_m'],
        ) for point in positions):
            return 'layout_crosses_child_area'
    return None
