"""Positioned crop layouts in a bed (#1582): a placed area or generated rows.

A layout is a rectangle in the bed's own frame, the frame of individual plants:
``x_m`` across the bed width and ``y_m`` along its length, in metres from the
unrotated origin. Generated rows run along the bed length (the default) or
across its width. Each outer plant centre keeps at least the margin to the
rectangle's edge; without a margin it keeps half a spacing, which is #961's
numeric rule (``floor(length / spacing)`` plants per row). A generated layout
therefore stores ``row_count`` and ``row_length_m = plants per row × in-row
spacing``, and ``plants_in_rows()`` stays the one count authority.

The frontend twin (``planting-plans/plantLayouts.ts``) is pinned to this by
``tests/fixtures/plant_layouts.json``.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal

LAYOUT_AREA = 'area'
LAYOUT_ROWS = 'rows'
LAYOUT_KINDS = (LAYOUT_AREA, LAYOUT_ROWS)
# Rounding slack when a layout ends exactly at the bed edge.
LAYOUT_TOLERANCE_M = Decimal('0.005')
DIRECTION_ALONG_LENGTH = 'along_length'
DIRECTION_ACROSS_WIDTH = 'across_width'
ROW_DIRECTIONS = (DIRECTION_ALONG_LENGTH, DIRECTION_ACROSS_WIDTH)
_TOLERANCE = Decimal('1e-9')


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
    margin = (max(spacing, diameter) / 2).quantize(millimetre, rounding=ROUND_CEILING)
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


def layout_bounds(layout: dict) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """The two corners of a placed rectangle in the bed's frame."""
    x, y, width, length = (
        Decimal(str(layout[key])) for key in ('x_m', 'y_m', 'width_m', 'length_m')
    )
    if layout.get('angle_deg') is not None:
        angle = math.radians(float(layout['angle_deg']))
        sine, cosine = Decimal(str(abs(math.sin(angle)))), Decimal(str(abs(math.cos(angle))))
        width, length = width * cosine + length * sine, width * sine + length * cosine
    return x, y, x + width, y + length


def layout_inside(layout: dict, width_m: object, length_m: object) -> bool:
    """Whether a layout rectangle lies inside a bed of ``width_m`` × ``length_m``."""
    width = Decimal(str(width_m)) + LAYOUT_TOLERANCE_M
    length = Decimal(str(length_m)) + LAYOUT_TOLERANCE_M
    _, _, right, bottom = layout_bounds(layout)
    return right <= width and bottom <= length


def layout_footprint(layout: dict) -> tuple[Decimal, ...]:
    """Compare the shape and orientation, even when two bounding boxes coincide."""
    values = (
        layout['x_m'],
        layout['y_m'],
        layout['width_m'],
        layout['length_m'],
        layout.get('angle_deg') or 0,
    )
    return tuple(Decimal(str(value)) for value in values)


def layouts_intersect(a: dict, b: dict) -> bool:
    left, top, right, bottom = layout_bounds(a)
    other_left, other_top, other_right, other_bottom = layout_bounds(b)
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
