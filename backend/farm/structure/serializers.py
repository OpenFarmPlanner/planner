"""DRF serializers for the farm structure domain (locations, fields, beds, layouts)."""

import math

from rest_framework import serializers

from farm.common.serializer_fields import (
    CentimetersField,
    KeepStoredValuesMixin,
    _resolve_active_project_from_serializer,
    text_length_kwargs,
)
from farm.common.validation_codes import coded
from farm.models import Bed, BedLayout, Field, FieldLayout, Location
from farm.services.area_containment import saved_area
from farm.services.growing_area_geometry import AreaKind
from farm.services.site_conditions import (
    EffectiveCondition,
    effective_conditions_for_bed,
    effective_conditions_for_field,
    effective_conditions_for_location,
)
from farm.structure.dated_geometry import DatedGeometrySerializerMixin, GeometryEditMatchSerializer

LOCATION_PATH_GAP_FIELDS = ('bed_path_spacing_m', 'parcel_path_spacing_m')

# Coded, so every rejection that raises them tells the browser the name is taken (#3011).
FIELD_NAME_DUPLICATE_MESSAGE = coded(
    'Eine Parzelle mit diesem Namen existiert in diesem Standort bereits.', 'field_name_taken',
)
BED_NAME_DUPLICATE_MESSAGE = coded(
    'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.', 'bed_name_taken',
)

EFFECTIVE_SITE_CONDITIONS_HELP = (
    'Read-only inherited site conditions: for light_condition, soil_moisture, irrigation and '
    'soil_type the nearest explicitly set value (bed -> field -> location) with its source '
    'level, id and name; value null means not specified anywhere.'
)


def _serialize_effective(conditions: dict[str, EffectiveCondition]) -> dict[str, dict]:
    return {name: condition.as_dict() for name, condition in conditions.items()}


class GraphicPlacementSerializer(serializers.Serializer):
    """A schematic position in Graphic's stored (unrotated) frame, in world pixels."""

    x = serializers.FloatField(min_value=0)
    y = serializers.FloatField(min_value=0)

    def validate(self, attrs):
        if not all(math.isfinite(attrs[axis]) for axis in ('x', 'y')):
            raise serializers.ValidationError('Layout coordinates must be finite.')
        return attrs


class BedPlacementSerializer(GraphicPlacementSerializer):
    """A bed's position inside its parcel, and whether it runs across the parcel."""

    runs_across_parcel = serializers.BooleanField(default=False)


BOUNDARY_ON_CREATE_ONLY = (
    'A boundary origin is set with the first parcel; move it through the layouts.'
)


class StorableAreaMixin:
    """Dimensions that never reach the database as a number it cannot store (#2593).

    There is no fixed upper size; only an area beyond what the column holds, or
    a side that is not a finite number, is rejected.
    """

    area_kind: AreaKind

    @staticmethod
    def _finite_side(value: float | None, label: str) -> float | None:
        if value is not None and not math.isfinite(value):
            raise serializers.ValidationError(f'{label} must be a finite number.')
        return value

    def _check_storable_area(self, attrs: dict) -> None:
        if not {'length_m', 'width_m', 'area_sqm'} & attrs.keys():
            return
        current = self.instance
        length = attrs['length_m'] if 'length_m' in attrs else getattr(current, 'length_m', None)
        width = attrs['width_m'] if 'width_m' in attrs else getattr(current, 'width_m', None)
        declared = attrs['area_sqm'] if 'area_sqm' in attrs else getattr(current, 'area_sqm', None)
        saved_area(self.area_kind, length, width, declared)


SITE_TEXT_FIELDS = ('soil_description', 'wind_exposure', 'water_supply')
# Growing-area texts: rich notes and short free texts (#1252).
LOCATION_TEXT_LIMITS = text_length_kwargs(
    notes=('notes',), texts=('address', 'description', *SITE_TEXT_FIELDS),
)
AREA_TEXT_LIMITS = text_length_kwargs(notes=('notes',), texts=SITE_TEXT_FIELDS)


class LocationSerializer(
    KeepStoredValuesMixin, StorableAreaMixin, DatedGeometrySerializerMixin,
    serializers.ModelSerializer,
):
    stored_value_fields = tuple(LOCATION_TEXT_LIMITS)
    area_kind: AreaKind = 'location'
    # A resize in Graphic may move the site's boundary origin with its measurements (#1636).
    location_boundary = GraphicPlacementSerializer(write_only=True, required=False)
    expected_geometry = GeometryEditMatchSerializer(write_only=True, required=False)
    bed_path_spacing_cm = CentimetersField(
        source='bed_path_spacing_m', required=False,
        help_text='Recommended path between sibling beds in centimetres.',
    )
    parcel_path_spacing_cm = CentimetersField(
        source='parcel_path_spacing_m', required=False,
        help_text='Recommended path between sibling parcels in centimetres.',
    )

    @staticmethod
    def _parse_coordinate(value, field_name: str):
        if value in (None, ''):
            return None
        if isinstance(value, str):
            value = value.strip().replace(',', '.')
            if value == '':
                return None
        try:
            return float(value)
        except (TypeError, ValueError) as exc:
            raise serializers.ValidationError({field_name: f'{field_name.capitalize()} must be a valid number.'}) from exc

    def to_internal_value(self, data):
        payload = data.copy() if isinstance(data, dict) else data
        if isinstance(payload, dict):
            for field in ('bed_path_spacing_cm', 'parcel_path_spacing_cm'):
                if isinstance(payload.get(field), bool):
                    raise serializers.ValidationError({field: 'The spacing must be a number.'})
            if 'latitude' in payload:
                payload['latitude'] = self._parse_coordinate(payload.get('latitude'), 'latitude')
            if 'longitude' in payload:
                payload['longitude'] = self._parse_coordinate(payload.get('longitude'), 'longitude')
        return super().to_internal_value(payload)

    def update(self, instance, validated_data):
        spacing_fields = {*LOCATION_PATH_GAP_FIELDS, 'snap_to_path_spacing'}
        if validated_data and validated_data.keys() <= spacing_fields:
            # Applying spacing must not overwrite a concurrently saved layout origin.
            for field, value in validated_data.items():
                setattr(instance, field, value)
            instance.save(update_fields=[*validated_data, 'updated_at'])
            instance.refresh_from_db()
            return instance
        return super().update(instance, validated_data)

    def validate_latitude(self, value):
        if value is None:
            return value
        if not (-90 <= value <= 90):
            raise serializers.ValidationError('Latitude must be between -90 and 90.')
        return value

    def validate_longitude(self, value):
        if value is None:
            return value
        if not (-180 <= value <= 180):
            raise serializers.ValidationError('Longitude must be between -180 and 180.')
        return value

    area_sqm = serializers.FloatField(read_only=True)
    effective_site_conditions = serializers.SerializerMethodField(
        help_text=EFFECTIVE_SITE_CONDITIONS_HELP,
    )

    def get_effective_site_conditions(self, obj: Location) -> dict[str, dict]:
        return _serialize_effective(effective_conditions_for_location(obj))

    @staticmethod
    def _validate_positive_dimension(value: float | None, label: str) -> float | None:
        if value is not None and not math.isfinite(value):
            raise serializers.ValidationError(f'{label} must be a finite number.')
        if value is not None and value <= 0:
            raise serializers.ValidationError(f'{label} must be greater than 0.')
        return value

    def validate(self, attrs: dict) -> dict:
        attrs = super().validate(attrs)
        self._check_storable_area(attrs)
        return attrs

    def validate_length_m(self, value: float | None) -> float | None:
        return self._validate_positive_dimension(value, 'Length')

    def validate_width_m(self, value: float | None) -> float | None:
        return self._validate_positive_dimension(value, 'Width')

    @staticmethod
    def _validate_path_spacing(value: float) -> float:
        if not math.isfinite(value) or value < 0:
            raise serializers.ValidationError('The spacing must be a finite, non-negative number.')
        return value

    def validate_bed_path_spacing_cm(self, value: float) -> float:
        return self._validate_path_spacing(value)

    def validate_parcel_path_spacing_cm(self, value: float) -> float:
        return self._validate_path_spacing(value)

    def get_image_file(self, obj):
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    class Meta:
        model = Location
        exclude = LOCATION_PATH_GAP_FIELDS
        # Server-assigned from the active project on create; never client-settable
        # (prevents cross-tenant record reassignment via update).
        # The boundary origin is written by the graphical layouts endpoint and,
        # with a resize in Graphic, through `location_boundary` (#1636).
        read_only_fields = ['project', 'boundary_x', 'boundary_y']
        extra_kwargs = LOCATION_TEXT_LIMITS


class FieldSerializer(
    KeepStoredValuesMixin, StorableAreaMixin, DatedGeometrySerializerMixin,
    serializers.ModelSerializer,
):
    stored_value_fields = tuple(AREA_TEXT_LIMITS)
    area_kind: AreaKind = 'field'
    location_name = serializers.CharField(source='location.name', read_only=True)
    # Graphic creates or resizes a parcel together with its placement (#1635, #1636).
    layout = GraphicPlacementSerializer(write_only=True, required=False)
    graphic_position_edit = serializers.BooleanField(write_only=True, required=False)
    expected_geometry = GeometryEditMatchSerializer(write_only=True, required=False)
    location_boundary = GraphicPlacementSerializer(write_only=True, required=False)
    effective_site_conditions = serializers.SerializerMethodField(
        help_text=EFFECTIVE_SITE_CONDITIONS_HELP,
    )

    def get_effective_site_conditions(self, obj: Field) -> dict[str, dict]:
        return _serialize_effective(effective_conditions_for_field(obj))

    def get_image_file(self, obj):
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    class Meta:
        model = Field
        fields = '__all__'
        validators = []
        # `project` is server-assigned on create and never client-settable
        # (prevents cross-tenant record reassignment via update).
        read_only_fields = ['project']
        extra_kwargs = {
            'name': {'label': 'Parzelle'},
            **AREA_TEXT_LIMITS,
        }
    
    def validate_area_sqm(self, value):
        if value is not None:
            if value < Field.MIN_AREA_SQM:
                raise serializers.ValidationError(
                    f'Area must be at least {Field.MIN_AREA_SQM} sqm.'
                )
            if value.as_tuple().exponent < -1:
                raise serializers.ValidationError('Area must have at most one decimal place for fields.')
        return value

    def validate_length_m(self, value):
        if self._finite_side(value, 'Length') is not None and value < 0:
            raise serializers.ValidationError('Length must be greater than or equal to 0.')
        return value

    def validate_width_m(self, value):
        if self._finite_side(value, 'Width') is not None and value < 0:
            raise serializers.ValidationError('Width must be greater than or equal to 0.')
        return value

    def validate(self, attrs):
        # A resize in Graphic may move the parcel with its measurements (#1636).
        if self.instance is not None and 'location_boundary' in attrs:
            raise serializers.ValidationError({'location_boundary': [BOUNDARY_ON_CREATE_ONLY]})
        attrs = super().validate(attrs)
        self._check_storable_area(attrs)
        project = _resolve_active_project_from_serializer(self)
        location = attrs.get('location') or getattr(self.instance, 'location', None)
        if project is not None and location is not None and location.project_id != project.id:
            raise serializers.ValidationError({'location': 'Location does not belong to the active project.'})
        name = attrs.get('name') or getattr(self.instance, 'name', None)
        if location is not None and name:
            duplicate_fields = Field.objects.filter(location=location, name=name)
            if self.instance is not None and self.instance.pk is not None:
                duplicate_fields = duplicate_fields.exclude(pk=self.instance.pk)
            if duplicate_fields.exists():
                raise serializers.ValidationError({'name': FIELD_NAME_DUPLICATE_MESSAGE})
        return attrs


class BedSerializer(
    KeepStoredValuesMixin, StorableAreaMixin, DatedGeometrySerializerMixin,
    serializers.ModelSerializer,
):
    stored_value_fields = tuple(AREA_TEXT_LIMITS)
    area_kind: AreaKind = 'bed'
    field_name = serializers.CharField(source='field.name', read_only=True)
    # Graphic creates or resizes a bed together with its placement in the parcel (#1635, #1636).
    layout = BedPlacementSerializer(write_only=True, required=False)
    graphic_position_edit = serializers.BooleanField(write_only=True, required=False)
    expected_geometry = GeometryEditMatchSerializer(write_only=True, required=False)
    effective_site_conditions = serializers.SerializerMethodField(
        help_text=EFFECTIVE_SITE_CONDITIONS_HELP,
    )

    def get_effective_site_conditions(self, obj: Bed) -> dict[str, dict]:
        return _serialize_effective(effective_conditions_for_bed(obj))

    def get_image_file(self, obj):
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    class Meta:
        model = Bed
        fields = '__all__'
        validators = []
        # `project` is server-assigned on create and never client-settable
        # (prevents cross-tenant record reassignment via update).
        read_only_fields = ['project']
        extra_kwargs = {
            'field': {'label': 'Parzelle'},
            **AREA_TEXT_LIMITS,
        }

    def validate_area_sqm(self, value):
        if value is not None:
            if value < Bed.MIN_AREA_SQM:
                raise serializers.ValidationError(
                    f'Area must be at least {Bed.MIN_AREA_SQM} sqm.'
                )
            if value.as_tuple().exponent < -1:
                raise serializers.ValidationError('Area must have at most one decimal place for beds.')
        return value

    def validate_length_m(self, value):
        if self._finite_side(value, 'Length') is not None and value < 0:
            raise serializers.ValidationError('Length must be greater than or equal to 0.')
        return value

    def validate_width_m(self, value):
        if self._finite_side(value, 'Width') is not None and value < 0:
            raise serializers.ValidationError('Width must be greater than or equal to 0.')
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        self._check_storable_area(attrs)
        project = _resolve_active_project_from_serializer(self)
        field = attrs.get('field') or getattr(self.instance, 'field', None)
        if project is not None and field is not None and field.project_id != project.id:
            raise serializers.ValidationError({'field': 'Field does not belong to the active project.'})
        name = attrs.get('name') or getattr(self.instance, 'name', None)
        if field is not None and name:
            duplicate_beds = Bed.objects.filter(field=field, name=name)
            if self.instance is not None and self.instance.pk is not None:
                duplicate_beds = duplicate_beds.exclude(pk=self.instance.pk)
            if duplicate_beds.exists():
                raise serializers.ValidationError({'name': BED_NAME_DUPLICATE_MESSAGE})
        return attrs


MAX_BULK_BED_COUNT = 1000


# Bulk creation places each bed like a single creation in Graphic.
BulkBedPlacementSerializer = BedPlacementSerializer


class BulkBedItemSerializer(serializers.Serializer):
    """One bed of a bulk create; dimensions in meters, both required."""

    name = serializers.CharField(max_length=200)
    length_m = serializers.FloatField(min_value=0, help_text='Bed length in meters (> 0).')
    width_m = serializers.FloatField(min_value=0, help_text='Bed width in meters (> 0).')
    layout = BulkBedPlacementSerializer(required=False)
    # Structured site conditions, so a batch can duplicate beds like "Beet duplizieren" does.
    light_condition = serializers.ChoiceField(
        choices=Bed._meta.get_field('light_condition').choices, required=False, allow_null=True,
    )
    soil_moisture = serializers.ChoiceField(
        choices=Bed._meta.get_field('soil_moisture').choices, required=False, allow_null=True,
    )
    irrigation = serializers.ChoiceField(
        choices=Bed._meta.get_field('irrigation').choices, required=False, allow_null=True,
    )
    soil_type = serializers.ChoiceField(
        choices=Bed._meta.get_field('soil_type').choices, required=False, allow_null=True,
    )

    def validate(self, attrs: dict) -> dict:
        attrs = super().validate(attrs)
        dimensions = (attrs['length_m'], attrs['width_m'])
        if not all(math.isfinite(side) and side > 0 for side in dimensions):
            raise serializers.ValidationError('Length and width must be greater than 0.')
        return attrs


class BulkBedCreateSerializer(serializers.Serializer):
    """Validates a series of beds created in one field in one request."""

    field = serializers.PrimaryKeyRelatedField(queryset=Field.objects.none())
    beds = BulkBedItemSerializer(many=True)

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        # Only the active project's fields resolve, so a foreign field id
        # reads as nonexistent instead of confirming that it exists.
        project = _resolve_active_project_from_serializer(self)
        if project is not None:
            self.fields['field'].queryset = Field.objects.filter(project=project)

    def validate_beds(self, value: list[dict]) -> list[dict]:
        if not 1 <= len(value) <= MAX_BULK_BED_COUNT:
            raise serializers.ValidationError(
                f'Between 1 and {MAX_BULK_BED_COUNT} beds can be created at once.'
            )
        names = [entry['name'] for entry in value]
        if len(set(names)) != len(names):
            raise serializers.ValidationError('Bed names must be unique.')
        layout_count = sum('layout' in entry for entry in value)
        if layout_count not in (0, len(value)):
            raise serializers.ValidationError(
                'Layout positions must be supplied for the whole batch.'
            )
        return value

    def validate(self, attrs: dict) -> dict:
        attrs = super().validate(attrs)
        project = _resolve_active_project_from_serializer(self)
        field = attrs['field']
        if project is None or field.project_id != project.id:
            raise serializers.ValidationError(
                {'field': 'Field does not belong to the active project.'}
            )
        for entry in attrs['beds']:
            # Same rounding as Bed.save(), which derives area_sqm from the dimensions.
            area = saved_area('bed', entry['length_m'], entry['width_m'], None)
            if area < Bed.MIN_AREA_SQM:
                raise serializers.ValidationError(
                    {'beds': [f'Area must be at least {Bed.MIN_AREA_SQM} sqm.']}
                )
        names = [entry['name'] for entry in attrs['beds']]
        taken = sorted(
            Bed.objects.filter(field=field, name__in=names).values_list('name', flat=True)
        )
        if taken:
            raise serializers.ValidationError(
                {'beds': [BED_NAME_DUPLICATE_MESSAGE], 'taken_names': taken}
            )
        return attrs


class FieldDuplicateSerializer(serializers.Serializer):
    """Input of "Parzelle duplizieren": the new name and how to copy the beds."""

    name = serializers.CharField(max_length=200)
    copy_beds = serializers.BooleanField(default=True)
    # Not trimmed: a space can be part of what is searched or inserted.
    replace_search = serializers.CharField(
        max_length=200, required=False, allow_blank=True, trim_whitespace=False, default='',
        help_text='Replaced in each copied bed name, first case-sensitive occurrence only.',
    )
    replace_with = serializers.CharField(
        max_length=200, required=False, allow_blank=True, trim_whitespace=False, default='',
    )


class FieldLayoutSerializer(serializers.ModelSerializer):
    class Meta:
        model = FieldLayout
        fields = [
            'id',
            'field',
            'location',
            'x',
            'y',
            'version',
            'scale',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate(self, attrs):
        attrs = super().validate(attrs)
        field = attrs.get('field') or getattr(self.instance, 'field', None)
        location = attrs.get('location') or getattr(self.instance, 'location', None)
        if field and location and field.location_id != location.id:
            raise serializers.ValidationError('Layout location must match the field location.')
        return attrs


class BedLayoutSerializer(serializers.ModelSerializer):
    field_id = serializers.IntegerField(source='bed.field_id', read_only=True)

    class Meta:
        model = BedLayout
        fields = [
            'id',
            'bed',
            'location',
            'field_id',
            'x',
            'y',
            'version',
            'scale',
            'runs_across_parcel',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'field_id', 'created_at', 'updated_at']

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data['location'] = instance.bed.field.location_id
        return data

    def validate(self, attrs):
        attrs = super().validate(attrs)
        bed = attrs.get('bed') or getattr(self.instance, 'bed', None)
        location = attrs.get('location') or getattr(self.instance, 'location', None)
        if bed and location and bed.field.location_id != location.id:
            raise serializers.ValidationError('Layout location must match the bed location.')
        return attrs
