"""Resolve Graphic stem clicks against the current schematic growing areas."""

from dataclasses import dataclass
from math import floor, isclose, isfinite

from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import APIException

from farm.measurements import LENGTH_PLACES
from farm.models import Bed, BedLayout, Field, FieldLayout, GrowingAreaGeometryVersion, Location
from farm.services.growing_area_geometry import geometry_view_date, resolve_geometry

WORLD_UNITS_PER_METER = 18
METRIC_TOLERANCE = 0.0001
METRIC_COORDINATE_PLACES = 2


class IndividualGraphicConflict(APIException):
    status_code = 409

    def __init__(self, code):
        super().__init__({'code': code})


def plan_parent_key(plan):
    if plan.individual_bed:
        return 'bed', plan.bed_id
    if plan.parcel_id is not None:
        return 'field', plan.parcel_id
    return 'location', plan.site_id


def geometry_changed():
    return IndividualGraphicConflict('individual_geometry_changed')


class FiniteCoordinate(serializers.FloatField):
    def to_internal_value(self, data):
        value = super().to_internal_value(data)
        if not isfinite(value):
            raise serializers.ValidationError('Enter a finite coordinate.')
        return value


def coordinate_places_field() -> serializers.IntegerField:
    """Decimals of the stored stem coordinates in metres: 0.01 m, or finer for feet and inches."""
    return serializers.IntegerField(
        min_value=METRIC_COORDINATE_PLACES, max_value=LENGTH_PLACES, required=False,
    )


class GraphicParentSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=('location', 'field', 'bed'))
    id = serializers.IntegerField(min_value=1)


class GraphicPointSerializer(serializers.Serializer):
    x_m = FiniteCoordinate()
    y_m = FiniteCoordinate()
    parent = GraphicParentSerializer()


class GraphicFootprintSerializer(GraphicParentSerializer):
    x = FiniteCoordinate()
    y = FiniteCoordinate()
    width = FiniteCoordinate(min_value=0)
    height = FiniteCoordinate(min_value=0)


class GraphicSceneSerializer(serializers.Serializer):
    location = serializers.IntegerField(min_value=1)
    origin_x = FiniteCoordinate()
    origin_y = FiniteCoordinate()
    footprints = GraphicFootprintSerializer(many=True)


@dataclass(frozen=True)
class Footprint:
    x: float
    y: float
    width: float
    height: float

    def contains(self, x, y):
        return self.x <= x <= self.x + self.width and self.y <= y <= self.y + self.height


@dataclass(frozen=True)
class Area:
    entity: Location | Field | Bed
    footprint: Footprint
    measured: bool
    across: bool = False

    @property
    def parent(self):
        kind = (
            'location'
            if isinstance(self.entity, Location)
            else 'field'
            if isinstance(self.entity, Field)
            else 'bed'
        )
        return {'kind': kind, 'id': self.entity.pk}

    def local_stem(self, x, y, places=METRIC_COORDINATE_PLACES):
        dx, dy = x - self.footprint.x, y - self.footprint.y
        x_m, y_m = (dy, self.footprint.width - dx) if self.across else (dx, dy)
        return {
            'x_m': _round_inside(x_m, self.entity.width_m, places),
            'y_m': _round_inside(y_m, self.entity.length_m, places),
        }


@dataclass(frozen=True)
class GraphicScene:
    site: Area
    parcels: dict[int, Area]
    beds_by_field: dict[int, list[Area]]

    def area(self, key):
        kind, pk = key
        if kind == 'location' and self.site.entity.pk == pk:
            return self.site
        if kind == 'field' and pk in self.parcels:
            return self.parcels[pk]
        if kind == 'bed':
            for beds in self.beds_by_field.values():
                for bed in beds:
                    if bed.entity.pk == pk:
                        return bed
        raise geometry_changed()

    def resolve(self, point, places=METRIC_COORDINATE_PLACES):
        if not self.site.measured:
            raise IndividualGraphicConflict('individual_geometry_unknown')
        x, y = point['x_m'], point['y_m']
        if not self.site.footprint.contains(x, y):
            raise IndividualGraphicConflict('individual_outside_location')
        parcels = [area for area in self.parcels.values() if area.footprint.contains(x, y)]
        parent = _one_containing_area(parcels) or self.site
        if parent is not self.site:
            beds = [
                area
                for area in self.beds_by_field.get(parent.entity.pk, [])
                if area.footprint.contains(x, y)
            ]
            parent = _one_containing_area(beds) or parent
        if point['parent'] != parent.parent:
            raise geometry_changed()
        return parent, parent.local_stem(x, y, places)


def _one_containing_area(areas):
    if any(not area.measured for area in areas):
        raise IndividualGraphicConflict('individual_geometry_unknown')
    if len(areas) > 1:
        raise IndividualGraphicConflict('individual_parent_ambiguous')
    return areas[0] if areas else None


def _verified(value, expected):
    if not isclose(value, expected, rel_tol=0, abs_tol=METRIC_TOLERANCE):
        raise geometry_changed()


def _round_inside(value, bound, places):
    steps = 10 ** places
    return min(max(0.0, round(value, places)), floor(float(bound) * steps + 1e-8) / steps)


def _measured_size(area):
    width, length = area.width_m, area.length_m
    if width is None or length is None or width <= 0 or length <= 0:
        return None
    return float(width), float(length)


def _legacy_bed_meters(layout, parcel_size):
    """Invert the historical storage frame exactly as Graphic does."""
    width, height = (max(1, metres * WORLD_UNITS_PER_METER) for metres in parcel_size)
    short_side = min(width, height)
    if short_side < 72:
        factor = 72 / short_side
        width, height = floor(width * factor + 0.5), floor(height * factor + 0.5)
    return layout.x * parcel_size[0] / (width - 20), layout.y * parcel_size[1] / (height - 44)


def _check_parcel(parcel, rect, layout, origin):
    size = _measured_size(parcel)
    if size is not None:
        _verified(rect.width, size[0])
        _verified(rect.height, size[1])
    if layout is not None:
        _verified(rect.x, (layout.x - origin[0]) / WORLD_UNITS_PER_METER)
        _verified(rect.y, (layout.y - origin[1]) / WORLD_UNITS_PER_METER)
    return Area(parcel, rect, size is not None)


def _check_bed(bed, rect, layout, parcel):
    size = _measured_size(bed)
    across = layout is not None and layout.runs_across_parcel
    if size is not None:
        displayed = size[::-1] if across else size
        _verified(rect.width, displayed[0])
        _verified(rect.height, displayed[1])
    if layout is not None:
        parcel_size = _measured_size(parcel.entity)
        if parcel_size is None:
            dx, dy = layout.x / WORLD_UNITS_PER_METER, layout.y / WORLD_UNITS_PER_METER
        else:
            dx, dy = _legacy_bed_meters(layout, parcel_size)
        _verified(rect.x, parcel.footprint.x + dx)
        _verified(rect.y, parcel.footprint.y + dy)
    return Area(bed, rect, size is not None, across)


def _scene_rows(project, site, season):
    fields = Field.objects.filter(project=project)
    beds = Bed.objects.filter(project=project, field__project=project)
    if season is None:
        return fields.filter(location=site), beds.filter(field__location=site)
    versions = GrowingAreaGeometryVersion.objects.applicable().filter(
        project=project, effective_from__lte=geometry_view_date(season),
    )
    fields = fields.filter(
        Q(location=site) | Q(pk__in=versions.filter(parent_location=site).values('field_id')),
    )
    beds = beds.filter(
        Q(field__in=fields) | Q(pk__in=versions.filter(parent_field__in=fields).values('bed_id')),
    )
    return fields, beds


def _season_scene_areas(project, season, site, fields, beds, frames):
    dated = resolve_geometry(project, geometry_view_date(season), loaded=[site, *fields, *beds])
    if not dated.get('location', site.pk).assignable:
        raise geometry_changed()
    # Check membership against the date drawn on the canvas. Only these in-memory
    # copies use dated parents and dimensions, including visible inactive references.
    def visible(kind, entity):
        version = dated.get(kind, entity.pk)
        if version.version_id is not None:
            entity.width_m, entity.length_m = version.width_m, version.length_m
        if kind == 'field':
            entity.location_id = version.parent_id
        elif kind == 'bed':
            entity.field_id = version.parent_id
        return version.assignable or (kind, entity.pk) in frames

    visible('location', site)
    fields = [f for f in fields if visible('field', f) and f.location_id == site.pk]
    field_ids = {f.pk for f in fields}
    beds = [b for b in beds if visible('bed', b) and b.field_id in field_ids]
    return fields, beds


def lock_graphic_scene(project, submitted, *, season=None):
    """Recheck site/parent membership, dimensions, and stored offsets under the layout locks.

    A footprint without a saved offset uses the current automatic layout seen
    by the user. Its size and ancestry still come from the database.
    """
    site = get_object_or_404(
        Location.objects.select_for_update(no_key=True), project=project, pk=submitted['location']
    )
    origin = submitted['origin_x'], submitted['origin_y']
    saved_origin = site.boundary_x is not None and site.boundary_y is not None
    if saved_origin:
        _verified(origin[0], site.boundary_x)
        _verified(origin[1], site.boundary_y)
    # Match save_location_layouts: evaluate the bed locks before locking fields.
    field_rows, bed_rows = _scene_rows(project, site, season)
    beds = list(bed_rows.select_for_update(no_key=True, of=('self',)).order_by('pk'))
    fields = list(field_rows.select_for_update(no_key=True).order_by('pk'))
    frame_rows = submitted['footprints']
    frames = {
        (row['kind'], row['id']): Footprint(row['x'], row['y'], row['width'], row['height'])
        for row in frame_rows
    }
    if season is not None:
        fields, beds = _season_scene_areas(project, season, site, fields, beds, frames)
    required = {('field', field.pk) for field in fields} | {('bed', bed.pk) for bed in beds}
    if len(frames) != len(frame_rows) or frames.keys() != required:
        raise geometry_changed()
    field_layouts = {
        layout.field_id: layout
        for layout in FieldLayout.objects.filter(project=project, location=site)
    }
    layouts = BedLayout.objects.filter(project=project, bed_id__in=[bed.pk for bed in beds])
    if season is not None:
        # The schematic location endpoint only returns offsets for its present beds.
        layouts = layouts.filter(bed__field__location=site)
    bed_layouts = {layout.bed_id: layout for layout in layouts}
    parcels = {
        field.pk: _check_parcel(
            field, frames['field', field.pk], field_layouts.get(field.pk), origin
        )
        for field in fields
    }
    if parcels and not saved_origin:
        _verified(min(item.footprint.x for item in parcels.values()), 0)
        _verified(min(item.footprint.y for item in parcels.values()), 0)
    beds_by_field = {}
    for bed in beds:
        if bed.field_id not in parcels:
            raise geometry_changed()
        area = _check_bed(
            bed, frames['bed', bed.pk], bed_layouts.get(bed.pk), parcels[bed.field_id]
        )
        beds_by_field.setdefault(bed.field_id, []).append(area)
    size = _measured_size(site)
    return GraphicScene(
        Area(site, Footprint(0, 0, *(size or (0, 0))), size is not None), parcels, beds_by_field
    )
