"""The only size rules of the growing-area hierarchy: containment (#2593).

There is no fixed upper size for a bed, a parcel or a location. A bed must not
be larger than its parcel and a parcel not larger than its location, whenever
both areas are known. Every write path (serializers, bulk create, Graphic,
geometry confirmation, imports) asks this module, so the rule and its error
codes exist once. Dated geometry compares against the parent in effect on the
date of the change.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping
from datetime import date
from decimal import Decimal
from typing import Any

from rest_framework import serializers

from farm.common.validation_codes import coded
from farm.measurements import round_area
from farm.models import Bed, Field, GrowingAreaGeometryVersion, Location, Project
from farm.services.growing_area_geometry import (
    STATUS_ACTIVE,
    AreaKind,
    GeometryFacts,
    area_kind,
    derive_area,
    resolve_geometry,
)

BED_LARGER_THAN_PARCEL = 'bed_larger_than_parcel'
PARCEL_LARGER_THAN_LOCATION = 'parcel_larger_than_location'
AREA_TOO_LARGE = 'area_too_large'
# Metric areas are stored rounded to 0.1 m²; half of that never counts as larger.
ROUNDING_TOLERANCE_SQM = Decimal('0.05')
AREA_ERROR_FIELD = 'area_sqm'


def decimal_column_max(column: Any) -> Decimal:
    """The largest value a DecimalField stores."""
    return Decimal(10) ** (column.max_digits - column.decimal_places) - Decimal(1).scaleb(
        -column.decimal_places,
    )


# Beds and parcels store their area in `area_sqm`; a location's area exists only as a
# dated version's `confirmed_area_sqm`, which holds more whole digits.
AREA_COLUMN_MAX: dict[AreaKind, Decimal] = {
    'bed': decimal_column_max(Bed._meta.get_field('area_sqm')),
    'field': decimal_column_max(Field._meta.get_field('area_sqm')),
    'location': decimal_column_max(
        GrowingAreaGeometryVersion._meta.get_field('confirmed_area_sqm'),
    ),
}

_VIOLATION_BY_KIND: dict[AreaKind, str] = {
    'bed': BED_LARGER_THAN_PARCEL,
    'field': PARCEL_LARGER_THAN_LOCATION,
}
_MESSAGES = {
    BED_LARGER_THAN_PARCEL: 'The bed is larger than its parcel.',
    PARCEL_LARGER_THAN_LOCATION: 'The parcel is larger than its location.',
    AREA_TOO_LARGE: 'The area is too large to be stored.',
}
_PARENT_MODEL: dict[AreaKind, type[Field] | type[Location]] = {'bed': Field, 'field': Location}


class AreaRuleError(serializers.ValidationError):
    """A rejected area write: a stable code on the area field and the area it exceeds."""

    def __init__(self, code: str, limit: Decimal | None = None) -> None:
        super().__init__({AREA_ERROR_FIELD: [coded(_MESSAGES[code], code)]})
        self.code = code
        self.limit = limit
        self.error_params = (
            {code: {'limit': str(round_area(limit, 1))}} if limit is not None else {}
        )


def saved_area(
    kind: AreaKind, length_m: float | None, width_m: float | None, declared: Decimal | None,
) -> Decimal | None:
    """The area a save stores: from both sides when given, else the declared one.

    Raises ``AreaRuleError`` when it cannot be stored (no number, or beyond its column).
    """
    limit = AREA_COLUMN_MAX[kind]
    if length_m is not None and width_m is not None:
        product = length_m * width_m
        if not math.isfinite(product) or product > float(limit) + 1:
            raise AreaRuleError(AREA_TOO_LARGE)
        area: Decimal | None = derive_area(kind, length_m, width_m)
    else:
        area = declared
    if area is not None and area > limit:
        raise AreaRuleError(AREA_TOO_LARGE)
    return area


def present_area(area: Bed | Field | Location) -> Decimal | None:
    """The area recorded on a row: its column, or length × width for a location."""
    if isinstance(area, Location):
        if not (area.length_m and area.width_m):
            return None
        try:
            return saved_area('location', area.length_m, area.width_m, None)
        except AreaRuleError:
            return None
    return area.area_sqm


def parent_area_on(project: Project, parent: Field | Location, as_of: date) -> Decimal | None:
    """The parent's area in effect on ``as_of``; its present area without recorded geometry."""
    kind = area_kind(parent)
    entry = resolve_geometry(project, as_of, loaded=[parent], with_ancestors=False).get(
        kind, parent.pk,
    )
    if entry is not None and entry.status == STATUS_ACTIVE:
        return entry.area_sqm
    return present_area(parent)


def violation_code(kind: AreaKind, area: Decimal | None, parent_area: Decimal | None) -> str | None:
    """The containment code when ``area`` is larger than ``parent_area``, both known."""
    if kind == 'location' or area is None or parent_area is None:
        return None
    return _VIOLATION_BY_KIND[kind] if area > parent_area + ROUNDING_TOLERANCE_SQM else None


def _raise_if_outside(
    kind: AreaKind, area: Decimal | None, parent_area: Decimal | None,
) -> None:
    code = violation_code(kind, area, parent_area)
    if code is not None:
        raise AreaRuleError(code, parent_area)


def ensure_fits_parent(
    project: Project, kind: AreaKind, area: Decimal | None, parent: Field | Location | None,
    as_of: date,
) -> None:
    """Reject a new or resized area that is larger than its parent in effect on ``as_of``."""
    if kind == 'location' or area is None or parent is None:
        return
    _raise_if_outside(kind, area, parent_area_on(project, parent, as_of))


def largest_child_area(
    project: Project, kind: AreaKind, area_id: int, as_of: date,
    new_areas: Mapping[int, Decimal] | None = None,
) -> Decimal | None:
    """The largest area inside a parcel or location on ``as_of``, or None without known ones.

    ``new_areas`` holds the areas of children that change in the same step.
    """
    if kind == 'bed':
        return None
    child_kind: AreaKind = 'bed' if kind == 'field' else 'field'
    model = Bed if kind == 'field' else Field
    parent_lookup = 'field_id' if kind == 'field' else 'location_id'
    present = dict(
        model.objects.filter(project=project, **{parent_lookup: area_id}).values_list(
            'pk', 'area_sqm',
        ),
    )
    if not present:
        return None
    resolution = resolve_geometry(
        project, as_of, **{f'{child_kind}s': present}, with_ancestors=False,
    )
    sizes = []
    for child_id, stored in present.items():
        if new_areas and child_id in new_areas:
            sizes.append(new_areas[child_id])
            continue
        entry = resolution.get(child_kind, child_id)
        sizes.append(entry.area_sqm if entry is not None and entry.status == STATUS_ACTIVE
                     else stored)
    return max((size for size in sizes if size is not None), default=None)


def children_violation_code(
    kind: AreaKind, area: Decimal | None, largest: Decimal | None,
) -> str | None:
    """The containment code when the largest child is larger than the shrunk ``area``."""
    if kind == 'bed':
        return None
    return violation_code('bed' if kind == 'field' else 'field', largest, area)


def ensure_children_fit(
    project: Project, kind: AreaKind, area_id: int, area: Decimal | None, as_of: date,
    new_areas: Mapping[int, Decimal] | None = None,
) -> None:
    """Reject shrinking a parcel or location below one of the areas inside it."""
    if kind == 'bed' or area is None:
        return
    largest = largest_child_area(project, kind, area_id, as_of, new_areas)
    code = children_violation_code(kind, area, largest)
    if code is not None:
        raise AreaRuleError(code, area)


def parent_of(
    project: Project, kind: AreaKind, parent_id: int | None,
) -> Field | Location | None:
    """The parcel of a bed or the location of a parcel in this project."""
    model = _PARENT_MODEL.get(kind)
    if model is None or parent_id is None:
        return None
    return model.objects.filter(project=project, pk=parent_id).first()


def ensure_new_areas_fit(
    project: Project, kind: AreaKind, areas: Iterable[Decimal | None],
    parent: Field | Location | None, as_of: date,
) -> None:
    """The containment check of created areas (create, bulk create, import); one parent lookup."""
    known = [area for area in areas if area is not None]
    if kind == 'location' or not known or parent is None:
        return
    _raise_if_outside(kind, max(known), parent_area_on(project, parent, as_of))


def ensure_changed_area_fits(
    project: Project, instance: Any, kind: AreaKind, base: GeometryFacts,
    proposed: GeometryFacts, as_of: date, new_areas: Mapping[int, Decimal] | None = None,
) -> None:
    """The containment check of an update of the measurements or of the parent.

    Only a change is checked, so renaming an area that predates the rule stays possible.
    """
    resized = proposed.area_sqm != base.area_sqm
    if resized or proposed.parent_id != base.parent_id:
        ensure_fits_parent(
            project, kind, proposed.area_sqm, parent_of(project, kind, proposed.parent_id),
            as_of,
        )
    shrunk = resized and (base.area_sqm is None or (
        proposed.area_sqm is not None and proposed.area_sqm < base.area_sqm
    ))
    if shrunk:
        ensure_children_fit(project, kind, instance.pk, proposed.area_sqm, as_of, new_areas)
