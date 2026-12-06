"""Check parcel and location crop layouts against the current Graphic scene."""

from farm.models import BedLayout, FieldLayout, Location, PlantingPlan
from farm.planning.individual_graphic import IndividualGraphicConflict, lock_graphic_scene
from farm.services.bed_layouts import create_bed_layout, create_field_layout, save_location_boundary
from farm.services.graphic_child_placement import WORLD_UNITS_PER_METER, area_units_per_meter
from farm.services.plant_layouts import layout_bounds, layouts_intersect, translate_layout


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
    translated = translate_layout(plan.layout, target.footprint.x, target.footprint.y)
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


def pin_direct_layout_frame(project, parent, supplied, *, user_name):
    """Keep the verified exclusions and origin fixed when adding a direct layout."""
    if supplied is None:
        return
    scene = lock_graphic_scene(project, supplied)
    if isinstance(parent, Location):
        _pin_site_frame(project, scene, supplied, user_name)
    else:
        _pin_parcel_frame(project, parent, scene, user_name)


def _pin_site_frame(project, scene, supplied, user_name):
    site = scene.site.entity
    has_origin = site.boundary_x is not None and site.boundary_y is not None
    origin = ({'x': site.boundary_x, 'y': site.boundary_y} if has_origin
              else {'x': supplied['origin_x'], 'y': supplied['origin_y']})
    saved = set(FieldLayout.objects.filter(project=project, location=site)
                .values_list('field_id', flat=True))
    for pk in scene.parcels.keys() - saved:
        parcel = scene.parcels[pk]
        create_field_layout(parcel.entity, {
            'x': origin['x'] + parcel.footprint.x * WORLD_UNITS_PER_METER,
            'y': origin['y'] + parcel.footprint.y * WORLD_UNITS_PER_METER,
        }, user_name=user_name)
    if not has_origin:
        save_location_boundary(site, origin, user_name=user_name)


def _pin_parcel_frame(project, parent, scene, user_name):
    parcel = scene.parcels[parent.pk]
    footprint = parcel.footprint
    sx, sy = area_units_per_meter('bed', (footprint.width, footprint.height))
    beds = scene.beds_by_field.get(parent.pk, [])
    saved = set(BedLayout.objects.filter(project=project, bed__field=parent)
                .values_list('bed_id', flat=True))
    for bed in beds:
        if bed.entity.pk not in saved:
            create_bed_layout(bed.entity, {
                'x': (bed.footprint.x - footprint.x) * sx,
                'y': (bed.footprint.y - footprint.y) * sy,
            }, user_name=user_name)
