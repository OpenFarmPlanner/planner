"""Translate a complete crop footprint through the checked schematic bed frames."""

from decimal import Decimal

from farm.measurements import LENGTH_PLACES, is_inch_length
from farm.services.plant_count import effective_in_row_spacing_m, effective_row_spacing_m
from farm.services.plant_layouts import generate_rows, layout_bounds, layouts_intersect

from .individual_graphic import lock_graphic_scene


def proposed_area_layout(plan, width, length, proposed_y):
    """The renderer supplies the strip offset. Its size comes from the allocation."""
    if plan.layout or plan.row_count or plan.is_individual or not plan.area_usage_sqm:
        return None
    depth = round(plan.area_usage_sqm / Decimal(str(width)), 9)
    if depth <= 0 or proposed_y + depth > Decimal(str(length)) + Decimal('0.000000001'):
        return None
    return {'kind': 'area', 'x_m': 0, 'y_m': float(proposed_y),
            'width_m': float(width), 'length_m': float(depth)}


TOLERANCE_M = 0.000001


def _contains(frame, bounds):
    left, top, right, bottom = bounds
    return (left >= frame.x - TOLERANCE_M and top >= frame.y - TOLERANCE_M
            and right <= frame.x + frame.width + TOLERANCE_M
            and bottom <= frame.y + frame.height + TOLERANCE_M)


def _intersects(frame, bounds, angled_layout):
    left, top, right, bottom = bounds
    if (left >= frame.x + frame.width - TOLERANCE_M or right <= frame.x + TOLERANCE_M
            or top >= frame.y + frame.height - TOLERANCE_M or bottom <= frame.y + TOLERANCE_M):
        return False
    return angled_layout is None or layouts_intersect(angled_layout, {
        'x_m': frame.x, 'y_m': frame.y, 'width_m': frame.width, 'length_m': frame.height,
    })


def _align_to_bed(frame, bounds):
    # Stored drag deltas have centimetre precision, while schematic bed origins can be
    # fractional centimetres. Anchor a rounded edge to the bed without resizing the pattern.
    left, top, right, bottom = bounds
    width, height = right - left, bottom - top
    if width > frame.width + TOLERANCE_M or height > frame.height + TOLERANCE_M:
        return None
    aligned_left = max(frame.x, min(left, frame.x + frame.width - width))
    aligned_top = max(frame.y, min(top, frame.y + frame.height - height))
    if max(abs(aligned_left - left), abs(aligned_top - top)) > 0.005 + TOLERANCE_M:
        return None
    left, top = aligned_left, aligned_top
    right, bottom = left + width, top + height
    return left, top, right, bottom


def relocated_layout(project, submitted, plan, destination_id, translated, *, in_centimetres: bool):
    """Return a destination and its local layout only for one fully containing bed.

    ``in_centimetres``: whether the drag moved by whole centimetres; a drag in feet keeps
    the finer offset.
    """
    scene = lock_graphic_scene(project, submitted, season=plan.season)
    source = scene.area(('bed', plan.bed_id))
    if not source.measured:
        return None
    left, top, right, bottom = map(float, layout_bounds(translated))
    frame = source.footprint
    if source.across:
        left, top, right, bottom = frame.width - bottom, left, frame.width - top, right
    left, right = left + frame.x, right + frame.x
    top, bottom = top + frame.y, bottom + frame.y
    bounds = left, top, right, bottom
    world_layout = None
    if 'angle_deg' in translated:
        world_layout = {
            **translated, 'x_m': left, 'y_m': top,
            'angle_deg': float(translated['angle_deg']) - (90 if source.across else 0),
        }
    candidates = [bed for beds in scene.beds_by_field.values() for bed in beds
                  if _intersects(bed.footprint, bounds, world_layout)]
    if len(candidates) != 1:
        return None
    target, = candidates
    frame = target.footprint
    if target.entity.pk != destination_id or not target.measured:
        return None
    bounds = _align_to_bed(frame, bounds)
    if bounds is None:
        return None
    left, top, right, bottom = bounds
    ancestors = (scene.parcels[target.entity.field_id], scene.site)
    if any(area.measured and not _contains(area.footprint, bounds) for area in ancestors):
        return None
    x, y = left - frame.x, top - frame.y
    if target.across:
        x, y = y, frame.width - (right - frame.x)
    layout = {**translated, 'x_m': round(x, 2 if in_centimetres else LENGTH_PLACES),
              'y_m': round(y, 9)}
    if source.across == target.across:
        return target.entity, layout
    rotated = _quarter_turn(layout, plan, clockwise=source.across)
    return target.entity, rotated


def _has_partial_row(plan, layout):
    if not layout.get('plant_limit'):
        return False
    in_row, between_rows = effective_in_row_spacing_m(plan), effective_row_spacing_m(plan)
    if not in_row or not between_rows:
        return True

    def metres(key):
        value = layout.get(key)
        return Decimal(str(value)) if value is not None else None

    rows = generate_rows(
        width_m=metres('width_m'), length_m=metres('length_m'),
        direction=layout.get('direction', 'along_length'),
        in_row_spacing_m=in_row, row_spacing_m=between_rows,
        margin_m=metres('margin_m'), margin_width_m=metres('margin_width_m'),
        margin_length_m=metres('margin_length_m'), plant_diameter_m=metres('plant_diameter_m'),
        plant_limit=layout['plant_limit'],
    )
    return rows.plant_count != rows.row_count * rows.plants_per_row


def _quarter_turn(layout, plan, *, clockwise):
    if 'angle_deg' in layout:
        quarter_turn = -90 if clockwise else 90
        layout['angle_deg'] = (float(layout['angle_deg']) + quarter_turn + 180) % 360 - 180
        return layout
    # A capped partial row has an ordered end. Flipping axes would otherwise
    # put the unfilled part of that row at the opposite end of the layout.
    if _has_partial_row(plan, layout):
        return None
    width = layout['length_m']
    if not is_inch_length(width) and abs(float(width) - round(float(width), 2)) > 0.000001:
        return None
    layout['width_m'], layout['length_m'] = width, layout['width_m']
    if layout['kind'] == 'rows':
        direction = layout.get('direction', 'along_length')
        layout['direction'] = 'across_width' if direction == 'along_length' else 'along_length'
        width_margin = layout.pop('margin_width_m', None)
        length_margin = layout.pop('margin_length_m', None)
        if width_margin is not None:
            layout['margin_length_m'] = width_margin
        if length_margin is not None:
            layout['margin_width_m'] = length_margin
    return layout
