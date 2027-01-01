"""Stored precision of measurements that can be entered in US customary units.

A foot is exactly 0.3048 m, an inch 0.0254 m and a pound 0.45359237 kg, so the
places below hold 0.01 ft, 1/8 in, 0.01 ft², 0.01 lb and 1/8 oz without any
rounding. Sums, capacity checks and whole-plant counts therefore need no
tolerance. Values that need no more than the metric places keep exactly those,
wherever they are read. Design and precision table: docs/units.md.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal
from fractions import Fraction

LENGTH_PLACES = 6
AREA_PLACES = 10
QUANTITY_PLACES = 12

_HUNDREDTH_FOOT_M = Decimal('0.003048')
_HUNDREDTH_SQUARE_FOOT_M2 = Decimal('0.0009290304')
_CENTIMETRE = Decimal('0.01')
# Stored metric bed/parcel areas round to 0.1 m², at most 0.05 m² from length × width.
_AREA_ROUNDING_TOLERANCE = Decimal('0.05')
# 0.005 in: the coarsest step that holds every 1/8 in and every 0.01 in.
_INCH_STEP_M = Decimal('0.000127')
# Far beyond any growing area, but small enough for exact decimal arithmetic.
_MAX_GRID_SIDE_M = 1e9
_MAX_SPACING_M = 1e3


def trim_measurement(value: Decimal, metric_places: int) -> Decimal:
    """``value`` with ``metric_places`` decimals, or with as many more as it needs."""
    metric = value.quantize(Decimal(1).scaleb(-metric_places))
    if metric == value:
        return metric
    return value.normalize()


def _on_grid(side_m: float, step_m: Decimal) -> bool:
    return abs(side_m) < _MAX_GRID_SIDE_M and Decimal(str(round(side_m, 9))) % step_m == 0


def foot_grid_area(length_m: float, width_m: float) -> Decimal | None:
    """The exact area of two sides measured in feet (whole 0.01 ft), else None.

    Decided by the sides alone, never by the project's unit system. Sides in
    whole centimetres only qualify when both are multiples of 3.81 m.
    """
    if not (_on_grid(length_m, _HUNDREDTH_FOOT_M) and _on_grid(width_m, _HUNDREDTH_FOOT_M)):
        return None
    product = Decimal(str(round(length_m, 9))) * Decimal(str(round(width_m, 9)))
    return product.quantize(Decimal(1).scaleb(-AREA_PLACES))


def inch_spacing_area(
    plant_count: Decimal, row_spacing_m: float, plant_spacing_m: float,
) -> Decimal | None:
    """The exact area of plants whose two spacings are measured in inches, else None.

    Decided by the spacings alone. Spacings in whole centimetres only qualify
    when both are multiples of 127 cm. Rounds down, so that a bed the plants
    fill exactly still holds them.
    """
    if max(row_spacing_m, plant_spacing_m) > _MAX_SPACING_M or not (
        _on_grid(row_spacing_m, _INCH_STEP_M) and _on_grid(plant_spacing_m, _INCH_STEP_M)
    ):
        return None
    per_plant = Decimal(str(round(row_spacing_m, 9))) * Decimal(str(round(plant_spacing_m, 9)))
    return (plant_count * per_plant).quantize(
        Decimal(1).scaleb(-AREA_PLACES), rounding=ROUND_DOWN,
    )


def is_area_notation(area_sqm: Decimal, metric_places: int) -> bool:
    """Whether an area has at most ``metric_places`` decimals or was measured in feet."""
    if area_sqm == area_sqm.quantize(Decimal(1).scaleb(-metric_places)):
        return True
    grid_steps = (area_sqm / _HUNDREDTH_FOOT_M ** 2).to_integral_value()
    rounding = Decimal(5).scaleb(-AREA_PLACES - 1)
    return abs(grid_steps * _HUNDREDTH_FOOT_M ** 2 - area_sqm) <= rounding


def round_area(area_sqm: Decimal, metric_places: int) -> Decimal:
    """An area rounded to ``metric_places``; kept exact when it was measured in feet."""
    if is_area_notation(area_sqm, metric_places):
        return trim_measurement(area_sqm, metric_places)
    return area_sqm.quantize(Decimal(1).scaleb(-metric_places))


def area_at_most(area_sqm: Fraction, *, in_feet: bool) -> Decimal:
    """The largest storable plan area up to ``area_sqm``: 0.01 m², or 0.01 ft² in feet.

    An area that is already valid as it is stays exact, so parts of a bed still
    add up to no more than the bed.
    """
    digits = Decimal(10) ** AREA_PLACES
    stored = Decimal(math.floor(area_sqm * int(digits))) / digits
    if is_area_notation(stored, 2):
        return trim_measurement(stored, 2)
    step = _HUNDREDTH_SQUARE_FOOT_M2 if in_feet else _CENTIMETRE
    return trim_measurement(math.floor(area_sqm / Fraction(step)) * step, 2)


def length_at_most(length_m: Fraction, *, in_feet: bool) -> Decimal:
    """The largest whole millimetre, or 0.01 ft, up to ``length_m``."""
    step = _HUNDREDTH_FOOT_M if in_feet else Decimal('0.001')
    return trim_measurement(math.floor(length_m / Fraction(step)) * step, 3)


def area_from_sides(length_m: float, width_m: float, metric_places: int) -> Decimal:
    """Area in m² rounded to ``metric_places``; exact for sides measured in feet."""
    exact = foot_grid_area(length_m, width_m)
    if exact is not None:
        return trim_measurement(exact, metric_places)
    return Decimal(str(length_m * width_m)).quantize(Decimal(1).scaleb(-metric_places))


def _positive_finite(value: float | None) -> bool:
    return value is not None and math.isfinite(value) and value > 0


def capacity_area(
    area_sqm: Decimal | None,
    length_m: float | None = None,
    width_m: float | None = None,
) -> Decimal | None:
    """Capacity limit of a growing area in m² when comparing against plan areas.

    Beds and parcels store metric areas at 0.1 m², while plans store 0.01 m².
    When both sides are recorded and consistent with ``area_sqm``, plans that
    fill the sides (rounded half-up to 0.01 m², matching layouts and explicit
    rows) still fit. Sides measured in feet stay exact with no extra rounding.
    """
    if area_sqm is None or not (_positive_finite(length_m) and _positive_finite(width_m)):
        return area_sqm
    exact = foot_grid_area(length_m, width_m)
    if exact is not None:
        limit = trim_measurement(exact, 1)
    else:
        limit = (Decimal(str(length_m)) * Decimal(str(width_m))).quantize(
            _CENTIMETRE, rounding=ROUND_HALF_UP,
        )
    if abs(limit - area_sqm) > _AREA_ROUNDING_TOLERANCE:
        return area_sqm
    return max(area_sqm, limit)


def is_whole_centimetres(length_m: float | Decimal) -> bool:
    return Decimal(str(length_m)) % _CENTIMETRE == 0


def is_inch_length(length_m: float | Decimal) -> bool:
    """Whether a length is a whole number of 0.005 in, as every 1/8 in and 0.01 ft is."""
    return _on_grid(float(length_m), _INCH_STEP_M)


# A strip side has nine decimals, so its area misses the allocated one by less than this.
_STRIP_AREA_NOISE_M2 = Decimal('0.0000001')


def _exact_rectangle_area(width_m: Decimal, length_m: Decimal) -> Decimal | None:
    exact = foot_grid_area(float(length_m), float(width_m))
    if exact is not None:
        return exact
    if is_whole_centimetres(width_m) and is_whole_centimetres(length_m):
        return None
    area = width_m * length_m
    if abs(area - area.quantize(_CENTIMETRE)) <= _STRIP_AREA_NOISE_M2:
        return None
    exact = inch_spacing_area(Decimal(1), float(width_m), float(length_m))
    if exact is not None:
        return exact
    entered = (area / _HUNDREDTH_SQUARE_FOOT_M2).to_integral_value() * _HUNDREDTH_SQUARE_FOOT_M2
    return entered if abs(area - entered) <= _STRIP_AREA_NOISE_M2 else None


def rectangles_area(sides: Iterable[tuple[Decimal, Decimal]]) -> Decimal:
    """The area of one crop layout: exact when all its rectangles are measured in feet or inches.

    Also exact for the strip of an area allocated in ft². Decided by the sides
    alone; anything else is rounded to 0.01 m². Twin of ``rectanglesArea`` in
    ``planting-plans/plantLayouts.ts``, pinned by ``tests/fixtures/plant_layouts.json``.
    """
    rectangles = list(sides)
    exact = [_exact_rectangle_area(width, length) for width, length in rectangles]
    known = [area for area in exact if area is not None]
    if len(known) == len(rectangles):
        return trim_measurement(sum(known, Decimal(0)), 2)
    return sum((width * length for width, length in rectangles), Decimal(0)).quantize(_CENTIMETRE)
