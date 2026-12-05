"""Keep schematic child footprints clear of direct planting patterns."""

from math import floor, isfinite

from django.db.models import Q

from farm.history.graphic_conflicts import GraphicMutationConflict
from farm.models import Field, Location, PlantingPlan
from farm.services.plant_layouts import layouts_intersect

WORLD_UNITS_PER_METER = 18


def area_dimensions(area, *, across=False):
    width, length = area.width_m, area.length_m
    if not all(value and value > 0 and isfinite(value) for value in (width, length)):
        return None
    return (length, width) if across else (width, length)


def area_units_per_meter(kind, parent_size):
    if kind == 'field' or parent_size is None:
        return WORLD_UNITS_PER_METER, WORLD_UNITS_PER_METER
    # Bed offsets are stored in the editor's original, padded parcel frame.
    width, height = (max(1, value * WORLD_UNITS_PER_METER) for value in parent_size)
    short_side = min(width, height)
    if short_side < 72:
        factor = 72 / short_side
        width, height = floor(width * factor + 0.5), floor(height * factor + 0.5)
    return (width - 20) / parent_size[0], (height - 44) / parent_size[1]


def placed_direct_layouts(parent, *, starts_on=None, ends_on=None):
    parent_lookup = 'site_id' if isinstance(parent, Location) else 'parcel_id'
    plans = PlantingPlan.objects.filter(
        project_id=parent.project_id, direct_area=True, season__deleted_at__isnull=True,
        **{parent_lookup: parent.pk},
    ).exclude(layout={})
    if starts_on is not None:
        plans = plans.filter(
            Q(season__isnull=True) | Q(season__end_date__gte=starts_on),
        )
    if ends_on is not None:
        plans = plans.filter(
            Q(season__isnull=True) | Q(season__start_date__lte=ends_on),
        )
    return list(plans.values_list('layout', flat=True))


def child_area_position_issue(parent, area, placement, crops, *, boundary=None):
    """Check a child's stored footprint against direct plantings in its parent."""
    if not crops:
        return None
    if placement is None:
        return 'graphic_area_child_position_required'
    parent_size = area_dimensions(parent)
    size = area_dimensions(area, across=placement.get('runs_across_parcel', False))
    if parent_size is None or size is None:
        return 'graphic_area_move_layout_unmeasured'
    x0 = y0 = 0
    site = isinstance(parent, Location)
    if site:
        x0, y0 = parent.boundary_x, parent.boundary_y
        if boundary is not None:
            x0, y0 = boundary['x'], boundary['y']
    if x0 is None or y0 is None or not all(isfinite(placement[axis]) for axis in ('x', 'y')):
        return 'graphic_area_move_layout_unmeasured'
    sx, sy = area_units_per_meter('field' if site else 'bed', parent_size)
    child = {
        'x_m': (placement['x'] - x0) / sx, 'y_m': (placement['y'] - y0) / sy,
        'width_m': size[0], 'length_m': size[1],
    }
    if any(layouts_intersect(child, crop) for crop in crops):
        return 'graphic_area_move_layout_overlap'
    return None


def check_child_area_position(parent, area, placement, crops, *, boundary=None):
    if issue := child_area_position_issue(parent, area, placement, crops, boundary=boundary):
        raise GraphicMutationConflict({'code': issue})


def check_site_boundary(location, boundary, crops):
    """An origin change also moves every parcel relative to a site planting."""
    if not crops:
        return
    parcels = Field.objects.filter(location=location, project_id=location.project_id)
    for parcel in parcels.select_related('layout'):
        if boundary is None:
            raise GraphicMutationConflict({'code': 'graphic_area_move_layout_unmeasured'})
        layout = getattr(parcel, 'layout', None)
        placement = {'x': layout.x, 'y': layout.y} if layout is not None else None
        check_child_area_position(location, parcel, placement, crops, boundary=boundary)
