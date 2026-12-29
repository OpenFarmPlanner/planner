"""Stored precision of measurements that can be entered in US customary units.

A foot is exactly 0.3048 m, an inch 0.0254 m and a pound 0.45359237 kg, so the
places below hold 0.01 ft, 1/8 in, 0.01 ft², 0.01 lb and 1/8 oz without any
rounding. Sums, capacity checks and whole-plant counts therefore need no
tolerance. Values that need no more than the metric places keep exactly those,
wherever they are read. Design and precision table: docs/units.md.
"""

from __future__ import annotations

from decimal import Decimal

LENGTH_PLACES = 6
AREA_PLACES = 10
QUANTITY_PLACES = 12

_HUNDREDTH_FOOT_M = Decimal('0.003048')
# Far beyond any growing area, but small enough for exact decimal arithmetic.
_MAX_GRID_SIDE_M = 1e9


def trim_measurement(value: Decimal, metric_places: int) -> Decimal:
    """``value`` with ``metric_places`` decimals, or with as many more as it needs."""
    metric = value.quantize(Decimal(1).scaleb(-metric_places))
    if metric == value:
        return metric
    return value.normalize()


def _on_foot_grid(side_m: float) -> bool:
    return abs(side_m) < _MAX_GRID_SIDE_M and (
        Decimal(str(round(side_m, 9))) % _HUNDREDTH_FOOT_M == 0
    )


def foot_grid_area(length_m: float, width_m: float) -> Decimal | None:
    """The exact area of two sides measured in feet (whole 0.01 ft), else None.

    Decided by the sides alone, never by the project's unit system. Sides in
    whole centimetres only qualify when both are multiples of 3.81 m.
    """
    if not (_on_foot_grid(length_m) and _on_foot_grid(width_m)):
        return None
    product = Decimal(str(round(length_m, 9))) * Decimal(str(round(width_m, 9)))
    return product.quantize(Decimal(1).scaleb(-AREA_PLACES))


def is_area_notation(area_sqm: Decimal, metric_places: int) -> bool:
    """Whether an area has at most ``metric_places`` decimals or was measured in feet."""
    if area_sqm == area_sqm.quantize(Decimal(1).scaleb(-metric_places)):
        return True
    grid_steps = (area_sqm / _HUNDREDTH_FOOT_M ** 2).to_integral_value()
    rounding = Decimal(5).scaleb(-AREA_PLACES - 1)
    return abs(grid_steps * _HUNDREDTH_FOOT_M ** 2 - area_sqm) <= rounding


def area_from_sides(length_m: float, width_m: float, metric_places: int) -> Decimal:
    """Area in m² rounded to ``metric_places``; exact for sides measured in feet."""
    exact = foot_grid_area(length_m, width_m)
    if exact is not None:
        return trim_measurement(exact, metric_places)
    return Decimal(str(length_m * width_m)).quantize(Decimal(1).scaleb(-metric_places))
