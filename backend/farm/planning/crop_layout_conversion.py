"""Explicit, checked conversion of a generated crop layout to individual plants."""

import math
from copy import copy
from decimal import Decimal
from uuid import uuid4

from rest_framework import serializers
from rest_framework.exceptions import APIException

from farm.measurements import LENGTH_PLACES, is_inch_length, is_whole_centimetres
from farm.services.plant_count import (
    compute_plan_plant_count,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
)
from farm.services.plant_layouts import generate_rows, layout_bounds, layout_parts

from .crop_layout_consequences import (
    assess_crop_layout,
    layout_allocation_snapshot,
    read_layout_confirmation,
)
from .crop_layout_writes import (
    CONVERSION_FIELDS,
    commit_crop_layout,
    conversion_geometry_valid,
    has_protected_layout_tasks,
)
from .individual_graphic import GraphicSceneSerializer
from .individual_planting import MAX_INDIVIDUAL_POSITIONS, suggested_canopy_diameter


class CropLayoutConversionSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField()
    graphic_scene = GraphicSceneSerializer(required=False)
    confirmation_token = serializers.CharField(required=False)


class ConversionConflict(APIException):
    status_code = 409

    def __init__(self, reason):
        super().__init__({'code': f'layout_conversion_{reason}'})


def _decimal(value):
    return None if value is None else Decimal(str(value))


def _generated_positions(plan):
    layout = plan.layout
    spacing = effective_in_row_spacing_m(plan)
    pitch = effective_row_spacing_m(plan)
    if layout.get('kind') != 'rows' or not spacing or not pitch:
        raise ConversionConflict('pattern')
    positions = []
    for part in layout_parts(layout):
        positions.extend(_part_positions(part, spacing, pitch))
    count = len(positions)
    if not count or count != compute_plan_plant_count(plan).count:
        raise ConversionConflict('pattern')
    if count > MAX_INDIVIDUAL_POSITIONS:
        raise ConversionConflict('limit')
    if len(set(positions)) != count:
        raise ConversionConflict('precision')
    return [{'id': str(uuid4()), 'x_m': x, 'y_m': y} for x, y in positions]


def _part_positions(layout, spacing, pitch):
    """The plant centres of one rows layout, in its bed frame."""
    width, length = _decimal(layout['width_m']), _decimal(layout['length_m'])
    direction = layout.get('direction', 'along_length')
    along_length = direction == 'along_length'
    # Spacings in inches keep their distance; in centimetres the centres are whole centimetres.
    in_inches = is_inch_length(spacing) and is_inch_length(pitch) and not (
        is_whole_centimetres(spacing) and is_whole_centimetres(pitch)
    )
    places = LENGTH_PLACES if in_inches else 2
    pattern = generate_rows(
        width_m=width,
        length_m=length,
        direction=direction,
        in_row_spacing_m=spacing,
        row_spacing_m=pitch,
        margin_m=_decimal(layout.get('margin_m')),
        margin_width_m=_decimal(layout.get('margin_width_m')),
        margin_length_m=_decimal(layout.get('margin_length_m')),
        single_row='angle_deg' in layout,
        plant_diameter_m=_decimal(layout.get('plant_diameter_m')),
        plant_limit=layout.get('plant_limit'),
    )
    count = pattern.plant_count
    if count > MAX_INDIVIDUAL_POSITIONS:
        raise ConversionConflict('limit')
    rows = (width if along_length else length) - (pattern.row_count - 1) * pitch
    plants = (length if along_length else width) - (pattern.plants_per_row - 1) * spacing
    left, top, _, _ = map(float, layout_bounds(layout))
    angle = math.radians(float(layout.get('angle_deg', 0)))
    sine, cosine = math.sin(angle), math.cos(angle)
    left -= min(0, float(width) * cosine) + min(0, float(length) * sine)
    top -= min(0, -float(width) * sine) + min(0, float(length) * cosine)
    positions = []
    for r in range(pattern.row_count):
        across = float(rows / 2 + r * pitch)
        for p in range(min(pattern.plants_per_row, count - len(positions))):
            along = float(plants / 2 + p * spacing)
            x, y = (across, along) if along_length else (along, across)
            positions.append((
                round(left + x * cosine + y * sine, places),
                round(top - x * sine + y * cosine, places),
            ))
    return positions


def convert_crop_layout(view, plan, data):
    """Return a consequence preview or write the matching, explicitly confirmed change."""
    if not plan.layout or plan.is_individual or not plan.crop_id or not plan.planting_date:
        raise ConversionConflict('pattern')
    if plan.updated_at != data['expected_updated_at']:
        raise ConversionConflict('changed')
    proposed = copy(plan)
    proposed.individual_positions = _generated_positions(plan)
    proposed.individual_bed = bool(plan.bed_id)
    proposed.direct_area = False
    diameter = _decimal(plan.layout.get('plant_diameter_m'))
    proposed.estimated_canopy_diameter_m = (
        suggested_canopy_diameter(plan.crop) if diameter is None else diameter or None
    )
    proposed.layout = {}
    proposed.area_usage_sqm = proposed.row_count = proposed.row_length_m = None
    proposed.row_plant_count = None
    proposed.row_area_is_explicit = False
    if plan.quantity is not None:
        raise ConversionConflict('protected')
    scene = data.get('graphic_scene')
    if not conversion_geometry_valid(plan, proposed, scene):
        raise ConversionConflict('geometry')
    before, after = layout_allocation_snapshot(plan), layout_allocation_snapshot(proposed)
    assessment = assess_crop_layout(plan, proposed, before, after)
    if assessment.has_recorded_work or has_protected_layout_tasks(plan):
        raise ConversionConflict('protected')
    confirmation = data.get('confirmation_token')
    if confirmation is None:
        return {'plants': after['plants'], 'area_sqm': before['area_sqm'], **assessment.preview()}
    if not assessment.accepts(read_layout_confirmation(confirmation)):
        raise ConversionConflict('changed')
    fields = {field: getattr(proposed, field) for field in CONVERSION_FIELDS}
    batch = commit_crop_layout(
        view, plan, proposed, fields, allow_redo=True, graphic_scene=scene, conversion=True
    )
    return {'plan': view.get_serializer(proposed).data, 'undo_batch_id': batch}
