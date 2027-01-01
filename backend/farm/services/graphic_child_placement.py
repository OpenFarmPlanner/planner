"""Keep schematic child footprints clear of direct planting patterns."""

from math import ceil, floor, isfinite

from django.db.models import Q

from farm.history.graphic_conflicts import GraphicMutationConflict
from farm.models import Field, Location, PlantingPlan
from farm.services.plant_layouts import layout_bounds, layout_parts, layouts_intersect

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


def in_seasons_between(plans, *, starts_on=None, ends_on=None):
    """Plans whose season may lie in the period; an open side does not limit it."""
    if starts_on is not None:
        plans = plans.filter(
            Q(season__isnull=True) | Q(season__end_date__gte=starts_on),
        )
    if ends_on is not None:
        plans = plans.filter(
            Q(season__isnull=True) | Q(season__start_date__lte=ends_on),
        )
    return plans


def placed_direct_layouts(parent, *, starts_on=None, ends_on=None):
    parent_lookup = 'site_id' if isinstance(parent, Location) else 'parcel_id'
    plans = PlantingPlan.objects.filter(
        project_id=parent.project_id, direct_area=True, season__deleted_at__isnull=True,
        **{parent_lookup: parent.pk},
    ).exclude(layout={})
    return list(in_seasons_between(
        plans, starts_on=starts_on, ends_on=ends_on,
    ).values_list('layout', flat=True))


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


def _free_position(width, length, parent_width, parent_length, occupied):
    # At the first free row or column, an extent either starts at zero or
    # follows the edge of an obstacle. Round the edges outward for float offsets.
    def above(edge):
        return ceil((edge + 1e-9) * 1_000_000) / 1_000_000

    rows = sorted({0, *(above(bottom) for _, _, _, bottom in occupied if bottom >= 0)})
    for y in rows:
        if y + length > parent_length:
            break
        x = 0
        for left, top, right, bottom in occupied:
            if top >= y + length or bottom <= y or right <= x:
                continue
            if x + width <= left:
                break
            x = above(right)
        if x + width <= parent_width:
            return x, y
    return None


def automatic_child_position(parent, area, crops):
    """Place an undrawn child in measured free space when plantings fix its frame."""
    if not crops:
        return None
    parent_size, size = area_dimensions(parent), area_dimensions(area)
    site = isinstance(parent, Location)
    origin = (parent.boundary_x, parent.boundary_y) if site else (0, 0)
    if not parent_size or not size or None in origin:
        raise GraphicMutationConflict({'code': 'graphic_area_move_layout_unmeasured'})
    sx, sy = area_units_per_meter('field' if site else 'bed', parent_size)
    siblings = parent.fields if site else parent.beds
    occupied = [
        tuple(map(float, layout_bounds(part))) for crop in crops for part in layout_parts(crop)
    ]
    siblings = siblings.filter(project_id=parent.project_id).exclude(pk=area.pk)
    for sibling in siblings.select_related('layout'):
        layout = getattr(sibling, 'layout', None)
        sibling_size = area_dimensions(sibling, across=getattr(layout, 'runs_across_parcel', False))
        if layout is None or sibling_size is None:
            raise GraphicMutationConflict({'code': 'graphic_area_child_position_required'})
        x, y = (layout.x - origin[0]) / sx, (layout.y - origin[1]) / sy
        occupied.append((x, y, x + sibling_size[0], y + sibling_size[1]))
    position = _free_position(*size, *parent_size, sorted(occupied))
    if position is None:
        raise GraphicMutationConflict({'code': 'graphic_area_child_position_required'})
    x, y = position
    return {'x': origin[0] + x * sx, 'y': origin[1] + y * sy}
