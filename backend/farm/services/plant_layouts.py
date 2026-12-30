"""Positioned crop layouts in a bed (#1582): a placed area or generated rows.

A layout is a rectangle in the bed's own frame, the frame of individual plants:
``x_m`` across the bed width and ``y_m`` along its length, in metres from the
unrotated origin. Generated rows run along the bed length (the default) or
across its width. Each outer plant centre keeps at least the margin to the
rectangle's edge; without a margin it keeps half a spacing, which is #961's
numeric rule (``floor(length / spacing)`` plants per row). A generated layout
therefore stores ``row_count`` and ``row_length_m = plants per row × in-row
spacing``, and ``plants_in_rows()`` stays the one count authority.

A layout drawn in several pieces in one Graphic session (#2299) lists them in
``parts``: each part is a complete rows layout of its own, and the layout's own
rectangle is only their bounding box. Every geometric check goes through
``layout_parts()``, so a plan never claims the space between its parts.

The frontend twin (``planting-plans/plantLayouts.ts``) is pinned to this by
``tests/fixtures/plant_layouts.json``.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal

from farm.measurements import is_inch_length

LAYOUT_AREA = 'area'
LAYOUT_ROWS = 'rows'
LAYOUT_KINDS = (LAYOUT_AREA, LAYOUT_ROWS)
# Rounding slack when a layout ends exactly at the bed edge.
LAYOUT_TOLERANCE_M = Decimal('0.005')
DIRECTION_ALONG_LENGTH = 'along_length'
DIRECTION_ACROSS_WIDTH = 'across_width'
ROW_DIRECTIONS = (DIRECTION_ALONG_LENGTH, DIRECTION_ACROSS_WIDTH)
# The pieces of one multi-part layout (#2299); more belong in separate plans.
MAX_LAYOUT_PARTS = 50
_TOLERANCE = Decimal('1e-9')
_CENTIMETRE = Decimal('0.01')
_STRIP_PRECISION = Decimal('0.000000001')


@dataclass(frozen=True)
class GeneratedRows:
    """Whole rows and plants that fit a layout rectangle; zero when nothing fits."""

    row_count: int
    plants_per_row: int
    in_row_spacing_m: Decimal
    plant_limit: int | None = None

    @property
    def plant_count(self) -> int:
        capacity = self.row_count * self.plants_per_row
        return min(capacity, self.plant_limit) if self.plant_limit is not None else capacity

    @property
    def row_length_m(self) -> Decimal:
        """Occupied length of one row: one in-row spacing per plant."""
        return self.plants_per_row * self.in_row_spacing_m

    @property
    def fits(self) -> bool:
        return self.row_count > 0 and self.plants_per_row > 0


def _fitting(extent: Decimal, spacing: Decimal, margin: Decimal) -> int:
    """Plant centres from ``margin`` to ``extent - margin`` at ``spacing`` apart."""
    free = extent - 2 * margin
    if free < -_TOLERANCE:
        return 0
    return math.floor(max(free, Decimal(0)) / spacing + _TOLERANCE) + 1


def _automatic_margin(extent: Decimal, spacing: Decimal, diameter: Decimal | None) -> Decimal:
    if diameter is None:
        return spacing / 2
    millimetre = Decimal('0.001')
    margin = max(spacing, diameter) / 2
    # Half of 5 in stays 2.5 in, so that a side of whole inches holds all its plants.
    if not is_inch_length(2 * margin):
        margin = margin.quantize(millimetre, rounding=ROUND_CEILING)
    if diameter <= extent < 2 * margin:
        return (extent / 2).quantize(millimetre, rounding=ROUND_FLOOR)
    return margin


def generate_rows(
    *,
    width_m: Decimal,
    length_m: Decimal,
    direction: str,
    in_row_spacing_m: Decimal,
    row_spacing_m: Decimal,
    margin_m: Decimal | None = None,
    margin_width_m: Decimal | None = None,
    margin_length_m: Decimal | None = None,
    single_row: bool = False,
    plant_diameter_m: Decimal | None = None,
    plant_limit: int | None = None,
) -> GeneratedRows:
    """The whole rows of a layout rectangle; a null margin keeps half a spacing."""
    along_length = direction == DIRECTION_ALONG_LENGTH
    along, across = (length_m, width_m) if along_length else (width_m, length_m)
    along_margin, across_margin = (
        (margin_length_m, margin_width_m) if along_length else (margin_width_m, margin_length_m)
    )
    if margin_m is not None:
        along_margin = across_margin = margin_m
    if along_margin is None:
        along_margin = _automatic_margin(along, in_row_spacing_m, plant_diameter_m)
    if across_margin is None:
        across_margin = _automatic_margin(across, row_spacing_m, plant_diameter_m)
    per_row = _fitting(along, in_row_spacing_m, along_margin)
    rows = _fitting(across, row_spacing_m, across_margin)
    if single_row:
        rows = min(rows, 1)
    if not per_row or not rows:
        return GeneratedRows(row_count=0, plants_per_row=0, in_row_spacing_m=in_row_spacing_m)
    if plant_limit is not None:
        per_row = min(per_row, plant_limit)
        rows = min(rows, (plant_limit + per_row - 1) // per_row)
    return GeneratedRows(rows, per_row, in_row_spacing_m, plant_limit)


def layout_parts(layout: dict) -> list[dict]:
    """The independently placed pieces of a layout: its parts, otherwise the layout itself."""
    return list(layout.get('parts') or ()) or [layout]


def _part_bounds(layout: dict) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    x, y, width, length = (
        Decimal(str(layout[key])) for key in ('x_m', 'y_m', 'width_m', 'length_m')
    )
    if layout.get('angle_deg') is not None:
        angle = math.radians(float(layout['angle_deg']))
        sine, cosine = Decimal(str(abs(math.sin(angle)))), Decimal(str(abs(math.cos(angle))))
        width, length = width * cosine + length * sine, width * sine + length * cosine
    return x, y, x + width, y + length


def layout_bounds(layout: dict) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """The two corners of a placed rectangle, or of all its parts, in the bed's frame."""
    corners = [_part_bounds(part) for part in layout_parts(layout)]
    return (
        min(corner[0] for corner in corners),
        min(corner[1] for corner in corners),
        max(corner[2] for corner in corners),
        max(corner[3] for corner in corners),
    )


def parts_bounding_box(parts: list[dict]) -> dict[str, Decimal]:
    """The stored rectangle of a multi-part layout; angled parts round its width outwards."""
    left, top, right, bottom = layout_bounds({'parts': parts})
    width = right - left
    if any(part.get('angle_deg') is not None for part in parts):
        # The tolerance keeps the noise of a quarter turn from adding a centimetre.
        width = ((width - _TOLERANCE) / _CENTIMETRE).to_integral_value(
            rounding=ROUND_CEILING,
        ) * _CENTIMETRE
    length = ((bottom - top - _TOLERANCE * _STRIP_PRECISION) / _STRIP_PRECISION).to_integral_value(
        rounding=ROUND_CEILING,
    ) * _STRIP_PRECISION
    return {'x_m': left, 'y_m': top, 'width_m': width, 'length_m': length}


def translate_layout(layout: dict, dx: object, dy: object) -> dict:
    """The same layout moved by ``dx`` × ``dy`` metres, all of its parts included."""
    def shifted(item: dict) -> dict:
        return {
            **item,
            'x_m': float(Decimal(str(item['x_m'])) + Decimal(str(dx))),
            'y_m': float(Decimal(str(item['y_m'])) + Decimal(str(dy))),
        }

    moved = shifted(layout)
    if layout.get('parts'):
        moved['parts'] = [shifted(part) for part in layout['parts']]
    return moved


def layout_inside(layout: dict, width_m: object, length_m: object) -> bool:
    """Whether a layout rectangle lies inside a bed of ``width_m`` × ``length_m``."""
    width = Decimal(str(width_m)) + LAYOUT_TOLERANCE_M
    length = Decimal(str(length_m)) + LAYOUT_TOLERANCE_M
    _, _, right, bottom = layout_bounds(layout)
    return right <= width and bottom <= length


def layout_footprint(layout: dict) -> tuple[Decimal, ...]:
    """Compare the shape and orientation, even when two bounding boxes coincide."""
    return tuple(
        Decimal(str(value))
        for part in layout_parts(layout)
        for value in (
            part['x_m'], part['y_m'], part['width_m'], part['length_m'],
            part.get('angle_deg') or 0,
        )
    )


def layouts_intersect(a: dict, b: dict) -> bool:
    """Whether any part of one layout overlaps any part of the other."""
    return any(
        _parts_intersect(part, other) for part in layout_parts(a) for other in layout_parts(b)
    )


def _parts_intersect(a: dict, b: dict) -> bool:
    left, top, right, bottom = _part_bounds(a)
    other_left, other_top, other_right, other_bottom = _part_bounds(b)
    if not (
        left < other_right and other_left < right and top < other_bottom and other_top < bottom
    ):
        return False
    if a.get('angle_deg') is None and b.get('angle_deg') is None:
        return True

    def oriented(layout, bounds):
        x, y, right, bottom = map(float, bounds)
        angle = math.radians(float(layout.get('angle_deg') or 0))
        sine, cosine = math.sin(angle), math.cos(angle)
        return (
            ((x + right) / 2, (y + bottom) / 2),
            ((cosine, -sine), (sine, cosine)),
            (float(layout['width_m']) / 2, float(layout['length_m']) / 2),
        )

    center_a, axes_a, half_a = oriented(a, (left, top, right, bottom))
    center_b, axes_b, half_b = oriented(b, (other_left, other_top, other_right, other_bottom))
    offset = center_a[0] - center_b[0], center_a[1] - center_b[1]
    for x, y in (*axes_a, *axes_b):
        extent_a = sum(
            extent * abs(x * ax + y * ay) for extent, (ax, ay) in zip(half_a, axes_a, strict=True)
        )
        extent_b = sum(
            extent * abs(x * bx + y * by) for extent, (bx, by) in zip(half_b, axes_b, strict=True)
        )
        if abs(x * offset[0] + y * offset[1]) >= extent_a + extent_b - float(_TOLERANCE):
            return False
    return True
