"""DRF serializers for the planning domain (planting plans and tasks)."""

from collections.abc import Callable
from copy import copy
from datetime import date
from decimal import Decimal
from math import isfinite
from typing import Any

from django.core.exceptions import ValidationError
from django.db.models import Exists, OuterRef, Q
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import APIException
from rest_framework.fields import get_error_detail

from config.languages import DEFAULT_LANGUAGE_CODE, resolve_request_language
from crops.models import CropSpecies
from farm.common.serializer_fields import (
    AuditUserSerializer,
    KeepStoredValuesMixin,
    MeasurementField,
    MeasurementSerializerMixin,
    _resolve_active_project_from_serializer,
    keep_stored_values,
    repeats_stored_value,
    text_length_kwargs,
)
from farm.common.validation_codes import coded
from farm.measurements import AREA_PLACES, LENGTH_PLACES, rectangles_area
from farm.models import (
    Bed,
    Crop,
    CropGrowingMethod,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    Season,
    Task,
)
from farm.planning.crop_layout_consequences import area_reduction_blocker
from farm.planning.crop_layout_moves import bed_change_placement
from farm.planning.direct_crop_layout import direct_layout_geometry_issue
from farm.planning.individual_graphic import GraphicSceneSerializer
from farm.planning.individual_planting import (
    MAX_INDIVIDUAL_POSITIONS,
    IndividualPlantParentField,
    IndividualPlantPositionSerializer,
    validate_individual_planting,
)
from farm.project_context import resolve_season_id_from_request
from farm.services.actual_dates import (
    FUTURE_ACTUAL_DATE_CODE,
    FUTURE_ACTUAL_DATE_MESSAGE,
    is_future_actual_date,
)
from farm.services.actual_harvest import (
    harvest_actual_occurrences,
    harvest_occupancy_start,
    unscoped_harvest_actuals,
)
from farm.services.bed_capacity import (
    LAYOUT_CAPACITY_ERRORS,
    HarvestOverlap,
    HarvestOverlapIndex,
    PlannedBedCapacityConflict,
    SuccessionRule,
    actual_harvest_end,
    bed_occupancy_period,
    crop_layout_capacity_issue,
    direct_layout_capacity_issue,
    lock_crop_layout_project,
    occupying_plans_payload,
    planned_area_shortage,
    planned_occupancy_interval,
    remaining_area_payload,
    succession_limit_payload,
)
from farm.services.crop_companions import CompanionService
from farm.services.crop_display import format_crop_label, resolve_crop_display_name
from farm.services.crop_inheritance import (
    build_general_crop_index,
    plan_cultivation_type,
    resolve_crop_display_color,
    resolve_crop_field,
)
from farm.services.crop_rotation import RotationResult, RotationService
from farm.services.demo_project import find_demo_crop_species, is_demo_project_description
from farm.services.existing_plantings import (
    ClearingDateReview,
    area_check_day,
    clearing_date_review,
    first_season,
)
from farm.services.germination_check import check_germination
from farm.services.growing_area_geometry import (
    AvailabilityIndex,
    BedWidthIndex,
    RemovedAreaIndex,
    attribution_geometry,
    geometry_view_date,
)
from farm.services.growing_methods import (
    method_allows_cultivation,
    method_offered_by,
    missing_growth_duration_type,
    plan_growing_method,
    resolve_plan_crop_field,
)
from farm.services.harvests import HarvestTotals, expected_harvest_payload, plan_harvest_totals
from farm.services.operational_dates import recorded_field_start
from farm.services.planning_type import PERENNIAL, resolve_crop_planning_type
from farm.services.plant_count import (
    area_estimate_plant_count,
    area_for_plant_count,
    effective_in_row_spacing_m,
    effective_row_spacing_m,
    planned_row_metres,
    plant_count_method,
    planting_plan_display_count,
    plants_in_rows,
    row_length_for_plant_count,
)
from farm.services.plant_layouts import (
    DIRECTION_ALONG_LENGTH,
    LAYOUT_KINDS,
    LAYOUT_ROWS,
    MAX_LAYOUT_PARTS,
    ROW_DIRECTIONS,
    generate_rows,
    layout_footprint,
    layout_inside,
    layout_parts,
    layouts_intersect,
    parts_bounding_box,
    translate_layout,
)
from farm.services.planting_plan_import.limits import MIN_AREA_USAGE_SQM
from farm.services.seasonal_harvest import (
    HarvestActualOccurrencePayload,
    HarvestOccurrencesPage,
    RecurringHarvestSchedule,
    SeasonalHarvestPayload,
    harvest_occurrence_page,
    recorded_occurrence_dates,
    recurring_harvest_actuals,
    recurring_harvest_schedule,
    recurring_plan_visible_in_season,
    seasonal_harvest_payload,
)
from farm.services.site_suitability import check_site_suitability
from farm.services.timing_window_check import TimingWindowChecker

ROW_DETAIL_FIELDS = ('row_length_m', 'row_spacing_m', 'in_row_spacing_m', 'row_plant_count')
ROW_GEOMETRY_FIELDS = ('row_count', 'row_length_m', 'row_spacing_m')
PROJECT_MISMATCH = 'project_mismatch'
HARVEST_OUTSIDE_OCCUPANCY = 'Use a date within the crop’s occupancy.'
OCCUPANCY_AFTER_RECORDED_HARVEST = 'Use a date on or before the recorded harvest.'
OCCUPANCY_START_FIELDS = ('planting_date', 'actual_sowing_date', 'actual_transplanting_date')
RECORDED_HARVEST_FIELDS = ('actual_harvest_start_date', 'recorded_harvest_end_date')
PLANTING_DATE_OUTSIDE_SEASON = 'planting_date_outside_season'
ROWS_NEED_A_ROW_COUNT = 'Enter the number of rows to plan explicit rows.'
ROWS_NOT_FOR_INDIVIDUAL_PLANTS = (
    'Individual plants are counted exactly; rows apply to an area plan.'
)
BED_ALLOCATION_FIELDS = (
    'bed', 'crop', 'planting_date', 'clearing_date', 'cultivation_type', 'area_usage_sqm',
    'harvest_date', 'harvest_end_date',
)
PLANNED_HARVEST_DATE_FIELDS = ('harvest_date', 'harvest_end_date')
RECORDED_BED_START_FIELDS = ('actual_sowing_date', 'actual_transplanting_date')
# Graphical layouts (#1582): stable codes for the frontend's localized messages.
LAYOUT_ERRORS = {
    'layout_needs_bed': 'A crop layout is placed in a bed of an area plan.',
    'layout_needs_measured_bed': 'Enter the bed length and width before placing a crop layout.',
    'layout_outside_bed': 'The crop layout must lie inside the bed.',
    'layout_needs_measured_parent': 'Enter the growing area dimensions before placing a layout.',
    'layout_outside_parent': 'The crop layout must lie inside its growing area.',
    'layout_scene_required': 'Open Graphic to place a layout in this growing area.',
    'layout_scene_changed': 'The growing areas changed. Reload the graphic and try again.',
    'layout_crosses_child_area': 'The crop layout crosses a nested growing area.',
    'layout_needs_spacing': 'Generated rows need an in-row spacing and a row spacing.',
    'layout_does_not_fit': 'No whole row fits this area with the chosen spacing and margin.',
    'layout_parts_overlap': 'The layouts of one plan must not overlap each other.',
    'layout_parts_resized': 'Resize each layout of a multi-part plan separately.',
    **LAYOUT_CAPACITY_ERRORS,
    'layout_area_needs_area_plan': (
        'A plan with explicit rows is placed as rows; remove the rows to place it as an area.'
    ),
    'layout_bed_changed': 'Remove the graphical placement before moving the plan to another bed.',
    'layout_move_bed_too_small': (
        'The crop layout does not fit into the new bed at its current position.'
    ),
    'layout_move_bed_unmeasured': (
        'The new bed has no length and width, so the crop layout cannot move along.'
    ),
    'layout_move_position_occupied': (
        "Another crop occupies the layout's position in the new bed during the same period."
    ),
    'layout_area_follows_layout': (
        'Edit the footprint to change the area or remove its graphical placement.'
    ),
    'layout_rows_follow_layout': (
        'The rows of a placed layout follow its area; edit the layout or remove its placement.'
    ),
}


class LayoutRejected(APIException):
    """A crop layout that cannot be saved, as the ``{code, detail}`` envelope (#1582)."""

    status_code = 400


class PlacementMoveRefused(LayoutRejected):
    """A bed change that would lose the placement, without the client's confirmation (#3505)."""

    status_code = 409


class BedChangeCheckSerializer(serializers.Serializer):
    code = serializers.CharField(
        allow_null=True,
        help_text='Why the crop layout cannot move to the bed, or null if it moves along.',
    )


class PlannedHarvestDateInvalid(APIException):
    status_code = 400


class RecordedStartSeasonChoice(APIException):
    """A new recorded-only plan whose field start lies in another existing season (#2371).

    A field start before the first season offers that first season (#2700).
    """

    status_code = 409

    def __init__(self, season: Season, *, before_first_season: bool = False) -> None:
        self.before_first_season = before_first_season
        super().__init__({
            'code': 'recorded_start_in_other_season',
            'detail': (
                'The recorded field start lies before the first season.' if before_first_season
                else 'The recorded field start lies in another season.'
            ),
            'season': {'id': str(season.pk), 'label': season.label},
        })


def _layout_error(code: str) -> LayoutRejected:
    return LayoutRejected({'code': code, 'detail': LAYOUT_ERRORS[code]})


_DECIMAL_LAYOUT_FIELDS = (
    'x_m', 'y_m', 'width_m', 'length_m', 'margin_width_m', 'margin_length_m', 'plant_diameter_m',
    'margin_m',
)


def _decimal_layout(layout: dict[str, Any]) -> dict[str, Any]:
    """A stored layout with the validated serializer's decimal values, parts included."""
    def decimals(item: dict[str, Any]) -> dict[str, Any]:
        return {
            **item,
            **{
                name: None if item[name] is None else Decimal(str(item[name]))
                for name in _DECIMAL_LAYOUT_FIELDS if name in item
            },
        }

    converted = decimals(layout)
    converted.setdefault('margin_m', None)
    if layout.get('parts'):
        converted['parts'] = [decimals(part) for part in layout['parts']]
    return converted


def _stored_layout(layout: dict[str, Any]) -> dict[str, Any]:
    """The JSON form of a validated layout, parts included."""
    def floats(item: dict[str, Any]) -> dict[str, Any]:
        return {
            name: float(value) if isinstance(value, Decimal) else value
            for name, value in item.items()
        }

    stored = floats(layout)
    if layout.get('parts'):
        stored['parts'] = [floats(part) for part in layout['parts']]
    return stored


def _planned_bed_allocation_changed(before: PlantingPlan | None, after: PlantingPlan) -> bool:
    if before is None or any(
        getattr(before, field) != getattr(after, field) for field in BED_ALLOCATION_FIELDS
    ):
        return True
    return bool(after.layout) and (
        not before.layout or layout_footprint(before.layout) != layout_footprint(after.layout)
    )


def _checks_planned_allocation(before: PlantingPlan | None, after: PlantingPlan) -> bool:
    """Whether a write changes the plan's prospective allocation (#2371).

    Recording or correcting what happened, actual dates or a plan that exists
    only as a recorded planting, is saved even when it reveals a conflict; the
    response then carries the conflict as ``capacity_warning`` instead.
    """
    if after.planting_date is None:
        return False
    return _planned_bed_allocation_changed(before, after)


def _recorded_start_changed(before: PlantingPlan | None, after: PlantingPlan) -> bool:
    if before is None:
        return any(getattr(after, field) for field in RECORDED_BED_START_FIELDS)
    return any(
        getattr(before, field) != getattr(after, field) for field in RECORDED_BED_START_FIELDS
    )


class LayoutMetresField(MeasurementField):
    """A side or offset of a layout: 0.01 m notation, finer for strips and for feet and inches."""

    def __init__(self, *, min_value):
        super().__init__(max_digits=14, decimal_places=9, metric_places=2, min_value=min_value,
                         max_value=Decimal('99999.99'))


class PlantLayoutPartSerializer(serializers.Serializer):
    """One rows layout in the bed frame: x across the width, y along the length (#1582)."""

    kind = serializers.ChoiceField(choices=LAYOUT_KINDS)
    x_m = LayoutMetresField(min_value=Decimal('0'))
    y_m = LayoutMetresField(min_value=Decimal('0'))
    width_m = LayoutMetresField(min_value=Decimal('0.01'))
    length_m = LayoutMetresField(min_value=Decimal('0.000000001'))
    direction = serializers.ChoiceField(choices=ROW_DIRECTIONS, required=False)
    angle_deg = serializers.DecimalField(
        max_digits=5,
        decimal_places=2,
        min_value=Decimal('-180'),
        max_value=Decimal('180'),
        required=False,
    )
    margin_width_m = MeasurementField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3,
        min_value=Decimal('0'), required=False,
    )
    margin_length_m = MeasurementField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3,
        min_value=Decimal('0'), required=False,
    )
    plant_diameter_m = MeasurementField(
        max_digits=11, decimal_places=LENGTH_PLACES, metric_places=2,
        min_value=Decimal('0'), required=False,
    )
    plant_limit = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)
    margin_m = MeasurementField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3,
        min_value=Decimal('0'), required=False, allow_null=True,
        help_text=(
            'Least distance from the edge to the outer plant centres; null keeps half a spacing.'
        ),
    )

    def to_representation(self, instance: Any) -> dict[str, Any]:
        data = super().to_representation(instance)
        if data.get('kind') != LAYOUT_ROWS:
            data.pop('direction', None)
            data.pop('margin_m', None)
        return data

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if attrs['kind'] != LAYOUT_ROWS:
            raise serializers.ValidationError({'kind': 'Each part of a layout is a rows layout.'})
        return _with_row_defaults(attrs)


def _with_row_defaults(attrs: dict[str, Any]) -> dict[str, Any]:
    attrs.setdefault('direction', DIRECTION_ALONG_LENGTH)
    attrs.setdefault('margin_m', None)
    if 'angle_deg' in attrs:
        attrs['direction'] = DIRECTION_ALONG_LENGTH
    return attrs


class PlantLayoutSerializer(PlantLayoutPartSerializer):
    """A crop layout in the bed frame: x across the width, y along the length (#1582).

    A generated layout drawn in several pieces (#2299) lists them in ``parts``.
    Its own rectangle is then their bounding box, and its ``plant_limit`` is the
    total of the parts' plants, both derived on save.
    """

    procedural = serializers.BooleanField(required=False)
    parts = PlantLayoutPartSerializer(
        many=True, required=False,
        help_text=(
            'Independently placed rows layouts of one plan, drawn in one session; '
            'the layout rectangle is their bounding box.'
        ),
    )

    def get_attribute(self, instance: Any) -> Any:
        # An unplaced plan stores an empty object and is served as null.
        return super().get_attribute(instance) or None

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if 'parts' in attrs:
            return self._validate_parts(attrs)
        if attrs['kind'] == LAYOUT_ROWS:
            _with_row_defaults(attrs)
        else:
            for name in (
                'direction', 'margin_m', 'angle_deg', 'margin_width_m', 'margin_length_m',
                'plant_limit',
            ):
                attrs.pop(name, None)
            if not attrs.get('procedural'):
                attrs.pop('plant_diameter_m', None)
        return attrs

    @staticmethod
    def _validate_parts(attrs: dict[str, Any]) -> dict[str, Any]:
        parts = attrs['parts']
        if attrs['kind'] != LAYOUT_ROWS or not attrs.get('procedural'):
            raise serializers.ValidationError({
                'parts': 'Only a generated rows layout consists of parts.',
            })
        if not 2 <= len(parts) <= MAX_LAYOUT_PARTS:
            raise serializers.ValidationError({
                'parts': f'A multi-part layout has 2 to {MAX_LAYOUT_PARTS} parts.',
            })
        if any(
            layouts_intersect(part, other)
            for index, part in enumerate(parts) for other in parts[index + 1:]
        ):
            raise _layout_error('layout_parts_overlap')
        box = parts_bounding_box(parts)
        # The rectangle is derived; a centimetre of rounding between clients is not a resize.
        if max(abs(attrs['width_m'] - box['width_m']), abs(attrs['length_m'] - box['length_m'])) > (
            Decimal('0.01')
        ):
            raise _layout_error('layout_parts_resized')
        if (attrs['x_m'], attrs['y_m']) != (box['x_m'], box['y_m']):
            # A client that moves the whole layout by its rectangle moves every part.
            moved = translate_layout(
                {'x_m': box['x_m'], 'y_m': box['y_m'], 'parts': parts},
                attrs['x_m'] - box['x_m'], attrs['y_m'] - box['y_m'],
            )['parts']
            parts = [
                {**part, 'x_m': Decimal(str(item['x_m'])), 'y_m': Decimal(str(item['y_m']))}
                for part, item in zip(parts, moved, strict=True)
            ]
            box = parts_bounding_box(parts)
        for name in ('angle_deg', 'margin_m', 'margin_width_m', 'margin_length_m', 'plant_limit'):
            attrs.pop(name, None)
        attrs.update(box, direction=DIRECTION_ALONG_LENGTH, parts=parts)
        return attrs


class PreviousRowSettingsSerializer(MeasurementSerializerMixin, serializers.ModelSerializer):
    direction = serializers.ChoiceField(
        choices=('along_length', 'across_width'), allow_null=True, read_only=True,
    )

    class Meta:
        model = PlantingPlan
        fields = (
            'id', 'planting_date', 'row_count', 'row_length_m',
            'row_spacing_m', 'in_row_spacing_m', 'direction',
        )


class CropLayoutAllocationSerializer(serializers.Serializer):
    area_sqm = MeasurementField(
        max_digits=18, decimal_places=AREA_PLACES, metric_places=2, allow_null=True,
    )
    row_count = serializers.IntegerField(allow_null=True)
    row_metres = MeasurementField(
        max_digits=17, decimal_places=LENGTH_PLACES, metric_places=3, allow_null=True,
    )
    plants = serializers.IntegerField(allow_null=True)


class CropLayoutPlacementSerializer(serializers.Serializer):
    layout = PlantLayoutSerializer(allow_null=True)
    graphic_scene = GraphicSceneSerializer(required=False)
    in_row_spacing_m = MeasurementField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3,
        min_value=Decimal('0.001'), required=False, allow_null=True,
    )
    row_spacing_m = MeasurementField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3,
        min_value=Decimal('0.001'), required=False, allow_null=True,
    )
    expected_updated_at = serializers.DateTimeField()
    confirmed_allocation = CropLayoutAllocationSerializer(required=False)
    confirmation_token = serializers.CharField(required=False, max_length=1024)

    def validate(self, attrs):
        if attrs.keys() & {'in_row_spacing_m', 'row_spacing_m'} and (
            attrs.get('layout') or {}
        ).get('kind') != LAYOUT_ROWS:
            raise serializers.ValidationError({
                'layout': 'Spacing applies to a graphical rows layout.',
            })
        return attrs


class ProjectGrowingMethodField(serializers.PrimaryKeyRelatedField):
    """A growing method of the active project's crops; others read as nonexistent.

    Reads as ``null`` while the plan's crop does not offer the stored method
    (it has no effect then); crop changes clear such a method anyway.
    """

    def get_attribute(self, instance: PlantingPlan) -> Any:
        if instance.growing_method_id is None or instance.crop is None:
            return None
        index = self.parent._general_crop_index(instance)
        return super().get_attribute(instance) if plan_growing_method(instance, index) else None

    def get_queryset(self):
        project = _resolve_active_project_from_serializer(self.parent)
        queryset = CropGrowingMethod.objects.all()
        return queryset.filter(crop__project=project) if project else queryset.none()


class PlantingPlanSerializer(MeasurementSerializerMixin, serializers.ModelSerializer):
    # allow_null=True lets DRF's dotted-source lookup gracefully return None
    # instead of raising when `crop` itself is null (draft plans without
    # a crop chosen yet) — see get_attribute in rest_framework/fields.py.
    crop_name = serializers.CharField(source='crop.name', read_only=True, allow_null=True)
    crop_variety = serializers.CharField(source='crop.variety', read_only=True, allow_blank=True, allow_null=True)
    crop_display_name = serializers.SerializerMethodField(read_only=True)
    crop_display_language_code = serializers.SerializerMethodField(read_only=True)
    crop_display_color = serializers.SerializerMethodField()
    # Crop timing/cultivation values the Gantt calendar plans from. Served as
    # *effective* values so a Sorte that only overrides some fields still drives
    # the calendar with its general Kultur's remaining values.
    crop_propagation_duration_days = serializers.SerializerMethodField(read_only=True)
    growing_method = ProjectGrowingMethodField(
        required=False, allow_null=True,
        help_text=(
            "One of the growing methods the crop offers (a Sorte offers its general Kultur's), "
            "or null for none. Its windows, durations and spacing replace the crop's, below the "
            "plan's own values. Choosing one sets the cultivation type to the method's (a "
            "transplanting method also allows bought-in plants); changing the crop or the "
            'cultivation type to one the method does not offer clears it (#2912).'
        ),
    )
    growing_method_name = serializers.SerializerMethodField(
        help_text="Name of the plan's growing method, or null for none (#2912).",
    )
    crop_cultivation_type = serializers.SerializerMethodField(read_only=True)
    crop_cultivation_types = serializers.SerializerMethodField(read_only=True)
    crop_life_cycle = serializers.SerializerMethodField(
        help_text=(
            'Deprecated (#2395): perennial for a perennial planting, otherwise the crop\'s '
            'effective botanical life cycle unless that is perennial. Read planning_type '
            'instead; remove once no client reads it.'
        ),
    )
    crop_planning_type = serializers.SerializerMethodField(
        help_text="The crop's effective default planning type; new plans start with it.",
    )
    crop_standing_time_years = serializers.SerializerMethodField()
    suggested_clearing_date = serializers.SerializerMethodField()
    clearing_date_review = serializers.SerializerMethodField(
        help_text=(
            'Set for a perennial established before its season whose crop removal date is '
            'missing or does not reach into that season: enter the expected removal date if '
            'the crop is still standing. standing_time_end is the expired end of the usual '
            'productive lifespan, else null (#2700).'
        ),
    )
    expected_harvest = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Expected harvest amount (whole planting for non-perennials, active season '
            'projection for recurring perennials) converted to the crop effective default '
            'harvest unit when possible, or calculation blockers when incomplete.'
        ),
    )
    actual_harvest = serializers.SerializerMethodField()
    crop_loss_count = serializers.SerializerMethodField()
    bed_name = serializers.SerializerMethodField(read_only=True)
    historical_area = serializers.SerializerMethodField(
        help_text=(
            'Whether the plan keeps its bed, parcel or site as recorded history while that '
            "area is removed from planning at the selected season's view date."
        ),
    )
    bed_width_m = serializers.SerializerMethodField(
        help_text=(
            'Recorded width in metres of the assigned bed at the plan date or season view '
            'date, or null when unknown. The base of the derived bed metres (#2362).'
        ),
    )
    parcel = IndividualPlantParentField(
        queryset=Field.objects.all(), required=False, allow_null=True,
        help_text='Direct parcel assignment for individual plants.',
    )
    parcel_name = serializers.CharField(source='parcel.name', read_only=True, allow_null=True)
    site = IndividualPlantParentField(
        queryset=Location.objects.all(), required=False, allow_null=True,
    )
    site_name = serializers.CharField(source='site.name', read_only=True, allow_null=True)
    parcel_location_id = serializers.SerializerMethodField()
    placement_mode = serializers.ChoiceField(choices=PlantingPlan.PLACEMENT_MODES, required=False)
    individual_positions = IndividualPlantPositionSerializer(
        many=True, required=False, max_length=MAX_INDIVIDUAL_POSITIONS,
    )
    placement_updated_at = serializers.DateTimeField(
        write_only=True, required=False,
        help_text='Current updated_at value required when changing individual positions or canopy.',
    )
    recommended_plant_spacing_m = serializers.SerializerMethodField()
    recommended_within_row_spacing_m = serializers.SerializerMethodField()
    layout = PlantLayoutSerializer(
        required=False, allow_null=True,
        help_text='Optional crop layout relative to its growing area; null removes the placement.',
    )
    graphic_scene = GraphicSceneSerializer(required=False, write_only=True)
    allow_placement_removal = serializers.BooleanField(
        required=False, write_only=True,
        help_text=(
            'Confirms that a bed change may remove the crop layout when the unchanged layout '
            'does not fit or is not free in the new bed. Without it such a change is refused '
            '(layout_move_bed_too_small, layout_move_bed_unmeasured or '
            'layout_move_position_occupied).'
        ),
    )
    request_id = serializers.UUIDField(required=False, write_only=True)
    layout_spacing = serializers.SerializerMethodField(
        help_text=(
            'Effective in-row and between-row spacing in metres of a numeric row plan '
            'or rows layout (in_row_m, row_m); null otherwise.'
        ),
    )
    layout_recommended_spacing = serializers.SerializerMethodField(
        help_text='Crop-derived in-row and between-row spacing before per-plan overrides.',
    )
    layout_location_id = serializers.SerializerMethodField(
        help_text='Location of a measured bed eligible for graphical crop layout editing.',
    )
    harvest_date = serializers.SerializerMethodField(read_only=True)
    harvest_end_date = serializers.SerializerMethodField(read_only=True)
    planned_harvest_start_date = serializers.DateField(
        source='harvest_date', required=False, allow_null=True, write_only=True,
        help_text='Explicit harvest start for a non-perennial plan. Null restores calculation.',
    )
    planned_harvest_end_date = serializers.DateField(
        source='harvest_end_date', required=False, allow_null=True, write_only=True,
        help_text='Explicit harvest end for a non-perennial plan. Null restores calculation.',
    )
    seasonal_harvest = serializers.SerializerMethodField(
        help_text='Selected-season periods and recorded dates for a recurring perennial harvest.',
    )
    harvest_actual_occurrences = serializers.SerializerMethodField(
        help_text='Harvest occurrences with actual dates in the selected season.',
    )
    plants_count = serializers.SerializerMethodField(read_only=True)
    plant_count_method = serializers.SerializerMethodField(
        help_text=(
            'What decides the plant count: individual (exact), rows (explicit rows) '
            'or area (estimate).'
        ),
    )
    planned_row_metres = serializers.SerializerMethodField(
        help_text='Total planned row length in metres for a plan with explicit rows, else null.',
    )
    positioned_plants_count = serializers.SerializerMethodField()
    pending_plants_count = serializers.SerializerMethodField()
    note_attachment_count = serializers.IntegerField(read_only=True)
    bed_layout_period = serializers.SerializerMethodField()
    occupancy_end_date = serializers.DateField(read_only=True)
    carried_over = serializers.SerializerMethodField()
    can_edit_documentation = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Whether notes and photo attachments can be edited in the active season '
            '(true for the owning season and for continuing perennial plantings in later seasons).'
        ),
    )
    origin_season_label = serializers.SerializerMethodField()
    created_by_user = AuditUserSerializer(source='created_by', read_only=True)
    updated_by_user = AuditUserSerializer(source='updated_by', read_only=True)
    rotation_status = serializers.SerializerMethodField(read_only=True)
    rotation_findings = serializers.SerializerMethodField(read_only=True)
    companion_findings = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Other plans on the same bed with an overlapping period whose crop is listed as a '
            'good or bad neighbour (companion planting); bad ones first. Never blocks saving.'
        ),
    )
    harvest_overlaps = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'Allowed bed overlaps with a follow-up crop planted during the harvest phase of a '
            'previous crop (infos, never errors); one entry per affected plan, sorted by date.'
        ),
    )
    actual_harvest_end_date = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            'The day the harvest ends at the latest because a follow-up crop takes over the bed '
            '(its first day); null without such an overlap. Calculated, never stored.'
        ),
    )
    germination_findings = serializers.SerializerMethodField(read_only=True)
    site_suitability_findings = serializers.SerializerMethodField(read_only=True)
    expected_emergence = serializers.SerializerMethodField(read_only=True)
    timing_window_findings = serializers.SerializerMethodField(
        read_only=True,
        help_text=(
            "Plan dates outside the crop's effective timing windows: kind (direct_sowing, "
            'pre_cultivation, planting), the checked date and every window of that kind. '
            'Only checked when the crop has windows of that kind. Never blocks saving.'
        ),
    )
    rotation_conflict_accepted = serializers.BooleanField(
        required=False,
        help_text=(
            'Whether a crop rotation conflict is consciously accepted. Writing true records '
            'the current user and time; it is reset automatically when crop, bed or dates change.'
        ),
    )
    rotation_conflict_accepted_by_user = AuditUserSerializer(
        source='rotation_conflict_accepted_by', read_only=True, allow_null=True,
    )
    
    # Write-only fields for area input
    area_input_value = serializers.DecimalField(
        max_digits=10,
        decimal_places=2,
        write_only=True,
        required=False,
        help_text='Area value to input (m² or plant count depending on unit)'
    )
    area_input_unit = serializers.ChoiceField(
        choices=[('M2', 'm²'), ('PLANTS', 'Plants')],
        write_only=True,
        required=False,
        help_text='Unit for area input: M2 (square meters) or PLANTS (plant count)'
    )
    confirm_season = serializers.BooleanField(
        write_only=True, required=False,
        help_text=(
            'Keep the target season for a new plan recorded without a planned start whose '
            'recorded field start lies in another season.'
        ),
    )

    def get_image_file(self, obj: PlantingPlan) -> dict[str, object] | None:
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    def get_bed_name(self, obj: PlantingPlan) -> str | None:
        return obj.bed.name if obj.bed else None

    def get_historical_area(self, obj: PlantingPlan) -> bool:
        area = next((
            (kind, area_id) for kind, area_id in (
                ('bed', obj.bed_id), ('field', obj.parcel_id), ('location', obj.site_id),
            ) if area_id is not None
        ), None)
        if area is None:
            return False
        indexes = self.context.setdefault('_removed_area_index_by_project', {})
        if obj.project_id not in indexes:
            indexes[obj.project_id] = RemovedAreaIndex(obj.project_id)
        view_day = geometry_view_date(self.context.get('harvest_season') or obj.season)
        return indexes[obj.project_id].removed(*area, view_day)

    def get_bed_width_m(self, obj: PlantingPlan) -> float | None:
        if obj.bed_id is None or obj.is_individual:
            return None
        indexes = self.context.setdefault('_bed_width_index_by_project', {})
        if obj.project_id not in indexes:
            indexes[obj.project_id] = BedWidthIndex(obj.project_id)
        view_day = geometry_view_date(self.context.get('harvest_season') or obj.season)
        return indexes[obj.project_id].width(obj.bed_id, obj.planting_date or view_day)

    def get_parcel_location_id(self, obj: PlantingPlan) -> int | None:
        location = obj.growing_area_location if obj.is_individual or obj.direct_area else None
        return location.pk if location else None

    def get_positioned_plants_count(self, obj: PlantingPlan) -> int | None:
        return len(obj.individual_positions) if obj.is_individual else None

    def get_pending_plants_count(self, obj: PlantingPlan) -> int | None:
        return obj.individual_total - len(obj.individual_positions) if obj.is_individual else None

    def get_recommended_plant_spacing_m(self, obj: PlantingPlan) -> float | None:
        return self.get_recommended_within_row_spacing_m(obj) or self._positive_individual_spacing(
            obj, 'row_spacing_m',
        )

    def get_recommended_within_row_spacing_m(self, obj: PlantingPlan) -> float | None:
        return self._positive_individual_spacing(obj, 'distance_within_row_m')

    def _positive_individual_spacing(self, obj: PlantingPlan, field: str) -> float | None:
        if not obj.is_individual or obj.crop_id is None:
            return None
        value = self._effective_crop_value(obj, field)
        return value if value and isfinite(value) and value > 0 else None

    def _general_crop_index(self, obj: PlantingPlan) -> dict[int, Crop]:
        """The project's general Kulturen, built once per request (not per row)."""
        cache = self.context.setdefault('_general_crop_index_by_project', {})
        if obj.project_id not in cache:
            cache[obj.project_id] = build_general_crop_index(obj.project_id)
        return cache[obj.project_id]

    def _effective_crop_value(self, obj: PlantingPlan, field: str) -> object:
        """A crop field as the plan uses it: its method's, else the Sorte -> Kultur fallback."""
        if obj.crop is None:
            return None
        return resolve_plan_crop_field(obj, field, self._general_crop_index(obj))

    def get_crop_propagation_duration_days(self, obj: PlantingPlan) -> int | None:
        return self._effective_crop_value(obj, 'propagation_duration_days')

    def get_crop_display_color(self, obj: PlantingPlan) -> str | None:
        if obj.crop is None:
            return None
        return resolve_crop_display_color(obj.crop, self._general_crop_index(obj))

    def get_growing_method_name(self, obj: PlantingPlan) -> str | None:
        if obj.growing_method_id is None or obj.crop is None:
            return None
        method = plan_growing_method(obj, self._general_crop_index(obj))
        return method.name if method is not None else None

    def get_crop_cultivation_type(self, obj: PlantingPlan) -> str | None:
        return self._effective_crop_value(obj, 'cultivation_type')

    def get_crop_cultivation_types(self, obj: PlantingPlan) -> list[str] | None:
        return self._effective_crop_value(obj, 'cultivation_types')

    def _active_succession_rule(self, obj: PlantingPlan) -> SuccessionRule | None:
        """The rule of the request's project, without a query; ``None`` for another project."""
        active = getattr(self.context.get('request'), 'active_project', None)
        if active is None or active.pk != obj.project_id:
            return None
        return SuccessionRule.for_project(active)

    def _rotation_result(self, obj: PlantingPlan) -> RotationResult:
        """The plan's rotation check, from one project-wide service per request."""
        services = self.context.setdefault('_rotation_service_by_project', {})
        if obj.project_id not in services:
            services[obj.project_id] = RotationService(
                obj.project_id,
                language_code=self._request_language(),
                region=self._request_region(),
                general_crop_index=self._general_crop_index(obj),
                succession_rule=self._active_succession_rule(obj),
            )
        results = self.context.setdefault('_rotation_result_by_plan', {})
        cache_key = obj.pk or id(obj)
        if cache_key not in results:
            results[cache_key] = services[obj.project_id].check_plan(obj)
        return results[cache_key]

    def get_rotation_status(self, obj: PlantingPlan) -> str:
        return self._rotation_result(obj).status

    def get_rotation_findings(self, obj: PlantingPlan) -> list[dict[str, Any]]:
        return [finding.as_dict() for finding in self._rotation_result(obj).findings]

    def get_companion_findings(self, obj: PlantingPlan) -> list[dict[str, Any]]:
        """The plan's neighbour findings, from one project-wide service per request."""
        from crops.serializers import get_request_language, get_request_region

        services = self.context.setdefault('_companion_service_by_project', {})
        if obj.project_id not in services:
            services[obj.project_id] = CompanionService(
                obj.project_id,
                language=get_request_language(self.context),
                region=get_request_region(self.context),
            )
        return [finding.as_dict() for finding in services[obj.project_id].check_plan(obj)]

    def _germination_result(self, obj: PlantingPlan) -> dict[str, Any]:
        cache = self.context.setdefault('_germination_results', {})
        key = obj.pk or id(obj)
        if key not in cache:
            cache[key] = check_germination(obj, self._timing_window_checker(obj))
        return cache[key]

    def get_germination_findings(self, obj: PlantingPlan) -> list[dict[str, str]]:
        return self._germination_result(obj)['germination_findings']

    def get_site_suitability_findings(self, obj: PlantingPlan) -> list[dict[str, Any]]:
        return check_site_suitability(
            obj.crop, obj.bed or obj.parcel or obj.site, self._general_crop_index(obj),
        )

    def get_expected_emergence(self, obj: PlantingPlan) -> dict[str, str] | None:
        return self._germination_result(obj)['expected_emergence']

    def get_timing_window_findings(self, obj: PlantingPlan) -> list[dict[str, Any]]:
        return [finding.as_dict() for finding in self._timing_window_checker(obj).check_plan(obj)]

    def _timing_window_checker(self, obj: PlantingPlan) -> TimingWindowChecker:
        checkers = self.context.setdefault('_timing_window_checker_by_project', {})
        if obj.project_id not in checkers:
            checkers[obj.project_id] = TimingWindowChecker(
                obj.project_id, general_crop_index=self._general_crop_index(obj),
            )
        return checkers[obj.project_id]

    def _harvest_overlaps(self, obj: PlantingPlan) -> list[HarvestOverlap]:
        """The plan's harvest overlaps, using the narrowest index for the response."""
        if obj.bed_id is None or obj.planting_date is None:
            return []
        bed_ids = (obj.bed_id,) if self.context.get('harvest_overlaps_for_bed') else None
        index_key = (obj.project_id, bed_ids)
        indexes = self.context.setdefault('_harvest_overlap_index_by_project', {})
        if index_key not in indexes:
            language_code = self._request_language()
            region = self._request_region()
            indexes[index_key] = HarvestOverlapIndex(
                obj.project_id,
                crop_label=lambda crop: format_crop_label(crop, language_code, region),
                rule=self._active_succession_rule(obj),
                bed_ids=bed_ids,
            )
        results = self.context.setdefault('_harvest_overlaps_by_plan', {})
        cache_key = obj.pk or id(obj)
        if cache_key not in results:
            results[cache_key] = indexes[index_key].plan_overlaps(obj)
        return results[cache_key]

    def get_harvest_overlaps(self, obj: PlantingPlan) -> list[dict[str, Any]]:
        return [overlap.as_dict() for overlap in self._harvest_overlaps(obj)]

    def get_actual_harvest_end_date(self, obj: PlantingPlan) -> date | None:
        return actual_harvest_end(self._harvest_overlaps(obj))

    def _request_language(self) -> str:
        request = self.context.get('request')
        if request is None:
            return DEFAULT_LANGUAGE_CODE
        return resolve_request_language(request)

    def _request_region(self) -> str:
        request = self.context.get('request')
        active_project = getattr(request, 'active_project', None) if request is not None else None
        if active_project is not None:
            return getattr(active_project, 'region', '') or ''
        plan_project = self.context.get('project')
        return getattr(plan_project, 'region', '') if plan_project is not None else ''

    def _get_crop_species(self, crop: Crop) -> CropSpecies | None:
        if crop.crop_species_id:
            return crop.crop_species
        if not is_demo_project_description(crop.project.description if crop.project_id else None):
            return None

        cache = self.context.setdefault('_demo_crop_species_by_name', {})
        if crop.name not in cache:
            cache[crop.name] = find_demo_crop_species(crop.name)
        return cache[crop.name]

    def _get_localized_crop_name(self, obj: PlantingPlan) -> tuple[str | None, str]:
        crop = obj.crop
        if crop is None:
            return None, ''
        if crop.crop_species_id:
            return resolve_crop_display_name(crop, self._request_language(), self._request_region())
        species = self._get_crop_species(crop)
        if species is None:
            return crop.name, ''
        return species.localized_name(self._request_language(), self._request_region())

    def get_crop_display_name(self, obj: PlantingPlan) -> str | None:
        return self._get_localized_crop_name(obj)[0]

    def get_crop_display_language_code(self, obj: PlantingPlan) -> str:
        return self._get_localized_crop_name(obj)[1]

    def _planned_harvest_dates(self, obj: PlantingPlan) -> tuple[date | None, date | None]:
        cache = self.context.setdefault('_planned_harvest_dates_by_plan', {})
        cache_key = obj.pk or id(obj)
        if cache_key not in cache:
            cache[cache_key] = obj.planned_harvest_dates(self._general_crop_index(obj))
        return cache[cache_key]

    def get_harvest_date(self, obj: PlantingPlan) -> date | None:
        return self._planned_harvest_dates(obj)[0]

    def get_harvest_end_date(self, obj: PlantingPlan) -> date | None:
        return self._planned_harvest_dates(obj)[1]

    def get_seasonal_harvest(self, obj: PlantingPlan) -> SeasonalHarvestPayload | None:
        season: Season | None = self.context.get('harvest_season')
        if season is None:
            return None
        schedule = self._recurring_harvest_schedule(obj)
        if schedule is None:
            return None

        return seasonal_harvest_payload(obj, season, schedule)

    def _recurring_harvest_schedule(self, obj: PlantingPlan) -> RecurringHarvestSchedule | None:
        schedules = self.context.setdefault('_recurring_harvest_schedules', {})
        key = obj.pk or id(obj)
        if key not in schedules:
            schedules[key] = recurring_harvest_schedule(obj, self._general_crop_index(obj))
        return schedules[key]

    def get_harvest_actual_occurrences(
        self, obj: PlantingPlan,
    ) -> list[HarvestActualOccurrencePayload] | None:
        season = self.context.get('harvest_season')
        if season is None:
            return None
        return harvest_actual_occurrences(
            obj, season, self._recurring_harvest_schedule(obj), self._planned_harvest_dates(obj),
        )

    def get_carried_over(self, obj: PlantingPlan) -> bool:
        return getattr(obj, 'carried_over', False)

    def get_can_edit_documentation(self, obj: PlantingPlan) -> bool:
        annotated = getattr(obj, 'can_edit_documentation', None)
        if annotated is not None:
            return bool(annotated)
        return not self.get_carried_over(obj)

    def get_crop_life_cycle(self, obj: PlantingPlan) -> str:
        if obj.is_perennial_planting:
            return PERENNIAL
        botanical = resolve_crop_field(obj.crop, 'life_cycle', self._general_crop_index(obj)) or ''
        return '' if botanical == PERENNIAL else botanical

    def get_crop_planning_type(self, obj: PlantingPlan) -> str | None:
        if obj.crop is None:
            return None
        return resolve_crop_planning_type(obj.crop, self._general_crop_index(obj))

    def get_crop_standing_time_years(self, obj: PlantingPlan) -> int | None:
        if not obj.is_perennial_planting:
            return None
        return resolve_crop_field(obj.crop, 'standing_time_years', self._general_crop_index(obj))

    def get_suggested_clearing_date(self, obj: PlantingPlan) -> date | None:
        if not obj.is_perennial_planting:
            return None
        return obj.suggested_clearing_date(self._general_crop_index(obj))

    def get_clearing_date_review(self, obj: PlantingPlan) -> ClearingDateReview | None:
        if obj.season_id is None:
            return None
        return clearing_date_review(obj, obj.season, self._general_crop_index(obj))

    def get_expected_harvest(self, obj: PlantingPlan) -> dict | None:
        if obj.pk is None:
            return None
        return expected_harvest_payload(
            obj,
            self.context.get('harvest_season'),
            self._general_crop_index(obj),
            schedule=self._recurring_harvest_schedule(obj),
        )

    def get_actual_harvest(self, obj: PlantingPlan) -> dict | None:
        if obj.pk is None:
            return None
        season = self.context.get('harvest_season')
        allocations = getattr(obj, 'visible_harvest_allocations', None)
        if allocations is None:
            allocations = obj.harvest_allocations.select_related('harvest')
            if season is not None:
                allocations = allocations.filter(
                    harvest__date__range=(season.start_date, season.end_date),
                )
        totals = HarvestTotals()
        different_crop = False
        for row in allocations:
            harvest = row.harvest
            totals.add(row.quantity, harvest.unit, harvest.grams_per_unit)
            different_crop = different_crop or harvest.crop_id != obj.crop_id
        if not totals.quantities:
            return None
        return plan_harvest_totals(
            obj, totals, season, self._general_crop_index(obj), comparable_crop=not different_crop,
        )

    def get_crop_loss_count(self, obj: PlantingPlan) -> int:
        count = getattr(obj, 'crop_loss_count', None)
        if count is not None or obj.pk is None:
            return count or 0
        incidents = obj.crop_losses.filter(project_id=obj.project_id)
        season = self.context.get('harvest_season')
        if season is not None:
            incidents = incidents.filter(date__range=(season.start_date, season.end_date))
        return incidents.count()

    def get_origin_season_label(self, obj: PlantingPlan) -> str | None:
        if self.get_carried_over(obj) and obj.season_id is not None:
            return obj.season.label
        return None

    class Meta:
        model = PlantingPlan
        exclude = [
            'copied_from_plan_id', 'harvest_window_overrides', 'harvest_occurrence_actuals',
            'individual_bed', 'direct_area',
        ]
        read_only_fields = [
            'project', 'harvest_date', 'harvest_end_date', 'created_by', 'updated_by',
            'rotation_conflict_accepted_by', 'rotation_conflict_accepted_at',
        ]
        # Like the API-token contract: an amount is positive or unknown (null);
        # negative ones would free bed capacity a plan never used (#1252).
        extra_kwargs = {
            'area_usage_sqm': {'min_value': MIN_AREA_USAGE_SQM},
            'quantity': {'min_value': 1},
            **text_length_kwargs(notes=('notes',)),
        }

    def get_fields(self) -> dict[str, serializers.Field]:
        fields = super().get_fields()
        keep_stored_values(fields, ('area_usage_sqm', 'quantity', 'notes'))
        return fields

    def get_plants_count(self, obj: PlantingPlan) -> int | None:
        """Compute plant count from area and the crop's effective spacing."""
        if not obj.crop:
            return None
        return planting_plan_display_count(obj, self._general_crop_index(obj))

    def get_bed_layout_period(self, obj: PlantingPlan) -> dict[str, str] | None:
        if not obj.bed_id or not obj.operational_start_date:
            return None
        rules = self.context.setdefault('_bed_layout_rules', {})
        if obj.project_id not in rules:
            active = getattr(self.context.get('request'), 'active_project', None)
            rules[obj.project_id] = (
                SuccessionRule.for_project(active) if active and active.pk == obj.project_id
                else SuccessionRule.for_project_id(obj.project_id)
            )
        period = bed_occupancy_period(obj, rules[obj.project_id])
        if not period:
            return None
        start, firm_end, occupied_end = period
        # `end` is the last firm day; the soft stage up to `occupied_end` admits a follow-up.
        return {
            'start': start.isoformat(),
            'end': firm_end.isoformat(),
            'occupied_end': occupied_end.isoformat(),
        }

    def get_layout_spacing(self, obj: PlantingPlan) -> dict[str, float] | None:
        if not obj.row_count and (obj.layout or {}).get('kind') != LAYOUT_ROWS:
            return None
        index = self._general_crop_index(obj) if obj.crop_id else None
        in_row = effective_in_row_spacing_m(obj, index)
        between = effective_row_spacing_m(obj, index)
        return {'in_row_m': float(in_row), 'row_m': float(between)} if in_row and between else None

    def get_layout_recommended_spacing(self, obj: PlantingPlan) -> dict[str, float | None] | None:
        bed_area = obj.bed_id and not obj.is_individual
        supports_spacing = bed_area or obj.row_count or (obj.layout or {}).get('procedural')
        if not obj.crop_id or not supports_spacing:
            return None
        probe = PlantingPlan(
            crop=obj.crop, project_id=obj.project_id, row_count=obj.row_count,
            growing_method=obj.growing_method,
        )
        index = self._general_crop_index(obj)
        in_row = effective_in_row_spacing_m(probe, index)
        between = effective_row_spacing_m(probe, index)
        if in_row is None and between is None:
            return None
        return {
            'in_row_m': float(in_row) if in_row is not None else None,
            'row_m': float(between) if between is not None else None,
        }

    def get_layout_location_id(self, obj: PlantingPlan) -> int | None:
        parent, season = obj.crop_layout_parent, obj.season
        if (not obj.crop_id or obj.crop.deleted_at is not None
                or not parent or (parent.width_m or 0) < 0.01 or (parent.length_m or 0) < 0.01
                or not season or season.deleted_at is not None
                or season.end_date < timezone.localdate()):
            return None
        location = obj.growing_area_location
        return location.pk if location else None

    def crop_layout_allocation(self, plan: PlantingPlan) -> dict:
        return {
            'area_sqm': plan.area_usage_sqm,
            'row_count': plan.row_count,
            'row_metres': planned_row_metres(plan, self._general_crop_index(plan)),
            'plants': self.get_plants_count(plan),
        }

    def get_plant_count_method(self, obj: PlantingPlan) -> str:
        return plant_count_method(obj)

    def get_planned_row_metres(self, obj: PlantingPlan) -> float | None:
        metres = planned_row_metres(obj, self._general_crop_index(obj) if obj.crop_id else None)
        return float(metres) if metres is not None else None

    def validate(self, attrs):
        self.layout_scene = attrs.pop('graphic_scene', None)
        self.allow_placement_removal = attrs.pop('allow_placement_removal', False)
        self.destination_bed: Bed | None = None
        attrs.pop('request_id', None)
        notes_only = self.instance is not None and self.is_notes_only_update(attrs)
        actual_dates_only = self.instance is not None and self.is_actual_date_update(attrs)
        if not actual_dates_only and not notes_only:
            self._validate_minimal_identity(attrs)
        self._validate_project_scope(attrs)
        if notes_only:
            return attrs
        self._validate_actual_dates_not_in_future(attrs)
        self._validate_recorded_harvest_dates(attrs)
        if actual_dates_only:
            return attrs
        self._resolve_growing_method(attrs)
        crop = attrs.get('crop', getattr(self.instance, 'crop', None))
        validate_individual_planting(
            attrs, self.instance, recorded_start=self._recorded_field_start(attrs, crop),
        )
        self._validate_explicit_rows(attrs)
        self._validate_create_has_active_season(attrs)
        self._validate_planting_date_within_season(attrs)
        self._validate_recorded_start_season(attrs)
        self._validate_growing_area_available(attrs)
        self._resolve_planning_type(attrs)
        self._resolve_clearing_date(attrs)
        self._apply_planned_harvest_dates(attrs)
        self._apply_planned_propagation_dates(attrs)
        self._apply_area_input_conversion(attrs)
        self._apply_layout(attrs)
        self._apply_row_area_explicit(attrs)
        self._apply_rotation_acceptance(attrs)
        self._run_model_clean(attrs)
        return attrs

    def _validate_actual_dates_not_in_future(self, attrs: dict[str, Any]) -> None:
        """Refuse an actual date nobody has reached yet (#3205); a stored one may be repeated."""
        errors = {
            field: coded(FUTURE_ACTUAL_DATE_MESSAGE, FUTURE_ACTUAL_DATE_CODE)
            for field in sorted(PlantingPlan.ACTUAL_DATE_FIELDS)
            if is_future_actual_date(attrs.get(field))
            and not repeats_stored_value(self, field, attrs[field])
        }
        if errors:
            raise serializers.ValidationError(errors)

    def _validate_recorded_harvest_dates(self, attrs: dict[str, Any]) -> None:
        """A recorded one-off harvest starts and ends within the crop's occupancy (#1252).

        The same rule as the harvest-date action (`farm/services/actual_harvest.py`,
        :func:`harvest_occupancy_start`), on every write: a harvest date before
        the occupancy start is refused on the harvest date, and a planting,
        sowing or transplanting date that moves the start past a stored
        recorded harvest on that date (coordinator decision 2026-12-24). A
        stored value the request repeats unchanged still passes, so a row that
        is already inconsistent stays editable while those dates stay as they are.
        """
        def current(name: str) -> Any:
            return attrs[name] if name in attrs else getattr(self.instance, name, None)

        start = harvest_occupancy_start(*(current(name) for name in OCCUPANCY_START_FIELDS))
        if start is None:
            return
        for field in RECORDED_HARVEST_FIELDS:
            value = attrs.get(field)
            if value is not None and value < start and not repeats_stored_value(self, field, value):
                raise serializers.ValidationError({
                    field: coded(HARVEST_OUTSIDE_OCCUPANCY, 'actual_harvest_before_planting'),
                })
        harvests = [current(name) for name in RECORDED_HARVEST_FIELDS]
        if not any(value is not None and value < start for value in harvests):
            return
        moved = [
            name for name in OCCUPANCY_START_FIELDS
            if name in attrs and not repeats_stored_value(self, name, attrs[name])
        ]
        if moved:
            raise serializers.ValidationError({
                name: coded(OCCUPANCY_AFTER_RECORDED_HARVEST, 'occupancy_after_recorded_harvest')
                for name in moved
            })

    def _validate_explicit_rows(self, attrs: dict[str, Any]) -> None:
        """Explicit rows (#961) belong to an area plan and need their row count.

        Clearing the row count returns the plan to the area estimate and clears
        the row details with it, so no stale row data stays behind.
        """
        def current(name: str) -> Any:
            return attrs[name] if name in attrs else getattr(self.instance, name, None)

        if 'row_count' in attrs and attrs['row_count'] is None:
            attrs.update({name: None for name in ROW_DETAIL_FIELDS})
            attrs['row_area_is_explicit'] = False
            return
        layout = attrs['layout'] if 'layout' in attrs else getattr(self.instance, 'layout', None)
        generated = (layout or {}).get('kind') == LAYOUT_ROWS
        if current('row_count') is None and not generated:
            detail = {
                name: [coded(ROWS_NEED_A_ROW_COUNT, 'rows_need_row_count')]
                for name in ROW_DETAIL_FIELDS if attrs.get(name) is not None
            }
            if detail:
                raise serializers.ValidationError(detail)
            return
        if generated and 'layout' in attrs:
            return  # The layout's own validation rejects it for individual plants.
        individual = not current('direct_area') and (
            bool(current('individual_bed'))
            or current('parcel') is not None or current('site') is not None
        )
        if individual:
            raise serializers.ValidationError({
                'row_count': [
                    coded(ROWS_NOT_FOR_INDIVIDUAL_PLANTS, 'rows_not_for_individual_plants'),
                ],
            })
        if not generated:
            self._validate_row_plant_count(attrs, current)

    def _bed_dimensions_m(
        self, bed: Bed, attrs: dict[str, Any],
    ) -> tuple[Decimal | None, Decimal | None]:
        season = self._resolve_target_season(attrs)
        view_day = geometry_view_date(self.context.get('harvest_season') or season)
        day = attrs.get('planting_date', getattr(self.instance, 'planting_date', None)) or view_day
        _, version = attribution_geometry(bed, day, view_day)
        length_m = version.length_m if version and version.length_m else bed.length_m
        width_m = version.width_m if version and version.width_m else bed.width_m
        return (
            Decimal(str(length_m)) if length_m and isfinite(length_m) and length_m > 0 else None,
            Decimal(str(width_m)) if width_m and isfinite(width_m) and width_m > 0 else None,
        )

    def _validate_row_plant_count(
        self, attrs: dict[str, Any], current: Callable[[str], Any],
    ) -> None:
        """Refuse a fixed row plant count that exceeds the measured bed or row length (#3407)."""
        plant_count = current('row_plant_count')
        if plant_count is None:
            return
        relevant = (
            'row_plant_count', 'row_count', 'row_length_m', 'in_row_spacing_m',
            'bed', 'crop', 'growing_method',
        )
        if not (attrs.keys() & set(relevant)):
            return
        row_count = current('row_count')
        if not row_count:
            return
        crop = current('crop')
        probe = PlantingPlan(
            crop=crop,
            project_id=crop.project_id if crop is not None else None,
            growing_method=current('growing_method'),
            in_row_spacing_m=current('in_row_spacing_m'),
        )
        crop_index = self._general_crop_index(probe) if crop is not None else None
        spacing = effective_in_row_spacing_m(probe, crop_index)
        if not spacing or spacing <= 0:
            return
        bed = current('bed')
        if bed is not None:
            sides = [side for side in self._bed_dimensions_m(bed, attrs) if side is not None]
            if sides:
                max_side = max(sides)
                needed = row_length_for_plant_count(plant_count, row_count, spacing)
                if needed > max_side + Decimal('1e-9'):
                    max_plants = plants_in_rows(row_count, max_side, spacing)
                    self.error_params = {
                        **getattr(self, 'error_params', {}),
                        'row_plant_count_exceeds_bed': {'limit': max_plants},
                    }
                    raise serializers.ValidationError({
                        'row_plant_count': [coded(
                            f'At most {max_plants} plants fit in {row_count} rows at {spacing} m.',
                            'row_plant_count_exceeds_bed',
                        )],
                    })
        row_length_m = current('row_length_m')
        if row_length_m:
            max_in_rows = plants_in_rows(row_count, Decimal(str(row_length_m)), spacing)
            if plant_count > max_in_rows:
                self.error_params = {
                    **getattr(self, 'error_params', {}),
                    'row_plant_count_exceeds_rows': {'limit': max_in_rows},
                }
                raise serializers.ValidationError({
                    'row_plant_count': [coded(
                        f'At most {max_in_rows} plants fit in {row_count} rows at {spacing} m.',
                        'row_plant_count_exceeds_rows',
                    )],
                })

    def _apply_layout(self, attrs: dict[str, Any]) -> None:
        """Validate a crop layout and derive its footprint area and generated rows (#1582)."""
        self._apply_bed_change(attrs)
        layout = self._requested_layout(attrs)
        if layout is None:
            return

        def value(name: str) -> Any:
            return attrs[name] if name in attrs else getattr(self.instance, name, None)

        if value('direct_area'):
            self._check_inside_parent(layout, value('parcel') or value('site'))
        else:
            bed = value('bed')
            if bed is None or value('individual_bed'):
                raise _layout_error('layout_needs_bed')
            self._check_inside_bed(layout, self.destination_bed or bed)
        # A multi-part layout (#2299) claims its parts, not the space between them.
        attrs['area_usage_sqm'] = rectangles_area(
            (part['width_m'], part['length_m']) for part in layout_parts(layout)
        )
        if layout['kind'] == LAYOUT_ROWS:
            self._generate_layout_rows(attrs, layout, value)
        elif value('row_count') is not None:
            raise _layout_error('layout_area_needs_area_plan')
        attrs['layout'] = _stored_layout(layout)

    def _apply_bed_change(self, attrs: dict[str, Any]) -> None:
        """Keep a bed layout at its position in the new bed, or remove it if confirmed (#3505)."""
        current = self.instance
        if current is None or not current.layout or current.direct_area or 'layout' in attrs:
            return
        bed = attrs.get('bed', current.bed)
        if bed is None or bed == current.bed:
            return
        project = self.context['request'].active_project
        proposed = self._proposed_plan(project, attrs)
        self._refresh_layout_harvest_dates(current, proposed, attrs)
        reason, self.destination_bed = bed_change_placement(project, proposed, bed)
        if reason is None:
            return
        if not self.allow_placement_removal:
            code = f'layout_move_{reason}'
            raise PlacementMoveRefused({'code': code, 'detail': LAYOUT_ERRORS[code]})
        attrs['layout'] = None
        self.destination_bed = None

    def _proposed_plan(self, project: Project, data: dict[str, Any]) -> PlantingPlan:
        """The plan as it would be stored, limited to what decides its bed allocation."""
        current = self.instance
        proposed = copy(current) if current else PlantingPlan(project=project)
        explicit_fields = tuple(f'{field}_is_explicit' for field in PLANNED_HARVEST_DATE_FIELDS)
        proposed_fields = (*BED_ALLOCATION_FIELDS, *RECORDED_BED_START_FIELDS, *explicit_fields)
        for field in (*proposed_fields, 'layout', 'parcel', 'site', 'direct_area'):
            if field in data:
                setattr(proposed, field, data[field])
        return proposed

    def _requested_layout(self, attrs: dict[str, Any]) -> dict[str, Any] | None:
        """The layout to validate, or None when there is nothing to (re)check.

        Without a layout in the request, a placed plan keeps its layout: its bed
        and numeric rows then follow the layout, and changed spacings or a
        changed crop regenerate the rows inside the same area.
        """
        if 'layout' in attrs:
            if attrs['layout'] is None:
                self._preserve_removed_layout_plant_limit(attrs)
                attrs['layout'] = {}
            return attrs['layout'] or None
        current = getattr(self.instance, 'layout', None) or {}
        if not current:
            return None
        bed = attrs.get('bed', self.instance.bed)
        if bed != self.instance.bed and (bed is None or self.instance.direct_area):
            raise _layout_error('layout_bed_changed')
        if 'area_usage_sqm' in attrs and attrs['area_usage_sqm'] != self.instance.area_usage_sqm:
            raise _layout_error('layout_area_follows_layout')
        if any(name in attrs for name in ('row_count', 'row_length_m', 'row_plant_count')):
            raise _layout_error('layout_rows_follow_layout')
        regenerate = any(name in attrs for name in ('row_spacing_m', 'in_row_spacing_m', 'crop'))
        if current.get('kind') != LAYOUT_ROWS or not regenerate:
            return None
        return _decimal_layout(current)

    def _preserve_removed_layout_plant_limit(self, attrs: dict[str, Any]) -> None:
        """Carry a capped rows layout's plant limit into row_plant_count on unplace (#3407)."""
        current = getattr(self.instance, 'layout', None) or {}
        limit = current.get('plant_limit')
        if (
            self.instance is None
            or not isinstance(limit, int)
            or limit <= 0
            or 'row_plant_count' in attrs
        ):
            return
        row_count = attrs.get('row_count', self.instance.row_count)
        row_length_m = attrs.get('row_length_m', self.instance.row_length_m)
        if not row_count or not row_length_m:
            return
        crop_index = self._general_crop_index(self.instance) if self.instance.crop_id else None
        spacing = effective_in_row_spacing_m(self.instance, crop_index)
        if not spacing or spacing <= 0:
            return
        if limit < plants_in_rows(row_count, Decimal(str(row_length_m)), spacing):
            attrs['row_plant_count'] = limit

    def check_layout_occupancy(
        self, project: Project, locked_bed: Bed | None = None, *, check_bed_area: bool = False,
    ) -> None:
        """Verify changed bed allocations, including unplaced plans sharing a measured bed.

        ``check_bed_area`` also rejects a prospective change of an unplaced plan
        that exceeds the bed's free area, as the Crop Calendar's moves ask (#1519).
        """
        current = self.instance
        data = self.validated_data
        proposed = self._proposed_plan(project, data)
        if proposed.direct_area:
            self._check_direct_layout_allocation(project, current, proposed, data)
        else:
            self._check_bed_layout_allocation(
                project, current, proposed, data, locked_bed, check_bed_area,
            )

    def to_representation(self, instance: Any) -> dict[str, Any]:
        data = super().to_representation(instance)
        if issue := getattr(self, '_capacity_warning', None):
            data['capacity_warning'] = {'code': issue, 'detail': LAYOUT_CAPACITY_ERRORS[issue]}
        return data

    def _capacity_issue(self, issue: str | None, planned: bool) -> None:
        """Reject a prospective conflict; report one revealed by recorded dates (#2371)."""
        if issue and planned:
            raise _layout_error(issue)
        self._capacity_warning = issue

    def _check_bed_layout_allocation(
        self, project, current, proposed, data, locked_bed, check_bed_area=False,
    ):
        has_allocation = proposed.layout or proposed.area_usage_sqm
        if not (proposed.bed_id and has_allocation):
            return
        planned = _checks_planned_allocation(current, proposed)
        if not planned and not _recorded_start_changed(current, proposed):
            return
        if locked_bed is None:
            # Serialize located and unlocated bookings, even before a crop has a schedule.
            self._lock_layout_allocation_inputs(project, proposed)
        self._refresh_layout_harvest_dates(current, proposed, data)
        if locked_bed is None:
            locked_bed = Bed.objects.select_for_update().get(pk=proposed.bed_id)
        if self.destination_bed is not None:
            # A layout moving with its plan is sized as Graphic shows the bed in this season.
            locked_bed.width_m = self.destination_bed.width_m
            locked_bed.length_m = self.destination_bed.length_m
        if proposed.layout:
            self._check_inside_bed(proposed.layout, locked_bed)
        rule = SuccessionRule.for_project(project)
        if check_bed_area and planned:
            self._check_planned_bed_area(current, proposed, locked_bed, rule)
        self._capacity_issue(crop_layout_capacity_issue(proposed, locked_bed, rule), planned)

    def _check_planned_bed_area(
        self, current: PlantingPlan | None, proposed: PlantingPlan, bed: Bed, rule: SuccessionRule,
    ) -> None:
        """Reject the stored dates and area when they exceed the bed's free area (#1519).

        A changed area is accepted only for an ordinary area allocation: rows,
        layouts, individual plants and recorded work keep their own editors.
        """
        blocker = area_reduction_blocker(current) if current is not None else None
        reducing = (
            current is not None
            and current.area_usage_sqm is not None
            and proposed.area_usage_sqm is not None
            and proposed.area_usage_sqm < current.area_usage_sqm
        )
        if blocker and reducing:
            raise PlannedBedCapacityConflict(
                'bed_capacity_reduction_unsupported', {'reduction_blocker': blocker},
            )
        capacity = planned_area_shortage(proposed, bed, rule)
        if capacity is None:
            return
        start, end, harvest_start = planned_occupancy_interval(proposed, rule)
        language_code, region = self._request_language(), self._request_region()
        succession_limit = succession_limit_payload(
            capacity, rule, crop=proposed.crop, start=start, harvest_start=harvest_start,
            language_code=language_code, region=region,
        )
        raise PlannedBedCapacityConflict('bed_capacity_exceeded', {
            **remaining_area_payload(
                capacity, start=start, end=end, harvest_start=harvest_start,
                succession_limit=succession_limit,
                occupying_plans=occupying_plans_payload(
                    capacity, language_code=language_code, region=region,
                ),
            ),
            'requested_area_sqm': float(proposed.area_usage_sqm),
            'reduction_blocker': blocker,
        })

    def _check_direct_layout_allocation(self, project, current, proposed, data) -> None:
        if not proposed.area_usage_sqm:
            return
        planned = _checks_planned_allocation(current, proposed)
        if not planned and not _recorded_start_changed(current, proposed):
            return
        self._lock_layout_allocation_inputs(project, proposed)
        if proposed.layout:
            self._check_inside_parent(proposed.layout, proposed.crop_layout_parent)
            if self.layout_scene is not None or not current or proposed.layout != current.layout:
                if issue := direct_layout_geometry_issue(proposed, self.layout_scene):
                    raise _layout_error(issue)
        self._refresh_layout_harvest_dates(current, proposed, data)
        rule = SuccessionRule.for_project(project)
        self._capacity_issue(direct_layout_capacity_issue(proposed, rule), planned)

    def _lock_layout_allocation_inputs(self, project: Project, proposed: PlantingPlan) -> None:
        lock_crop_layout_project(project.pk)
        if not proposed.crop_id:
            return
        crop = Crop.all_objects.get(pk=proposed.crop_id, project=project)
        proposed.crop = crop
        if 'crop' in self.validated_data:
            self.validated_data['crop'] = crop
        if self.instance and self.instance.crop_id == proposed.crop_id:
            self.instance.crop = crop

    @staticmethod
    def _refresh_layout_harvest_dates(
        current: PlantingPlan | None, proposed: PlantingPlan, data: dict[str, Any],
    ) -> None:
        crop_changed = current is not None and proposed.crop_id != current.crop_id
        if crop_changed:
            for field in PLANNED_HARVEST_DATE_FIELDS:
                flag = f'{field}_is_explicit'
                if flag not in data:
                    setattr(proposed, flag, False)
        if (
            current is None or crop_changed
            or proposed.planting_date != current.planting_date
            or proposed.growing_method_id != current.growing_method_id
            or proposed.cultivation_type != current.cultivation_type
            or proposed.planning_type != current.planning_type
        ):
            proposed.recalculate_harvest_dates()
        proposed.apply_operational_dates()

    @staticmethod
    def _check_inside_bed(layout: dict[str, Any], bed: Bed) -> None:
        if not bed.width_m or not bed.length_m:
            raise _layout_error('layout_needs_measured_bed')
        if not layout_inside(layout, bed.width_m, bed.length_m):
            raise _layout_error('layout_outside_bed')

    @staticmethod
    def _check_inside_parent(layout: dict[str, Any], parent: Field | Location | None) -> None:
        if not parent or not parent.width_m or not parent.length_m:
            raise _layout_error('layout_needs_measured_parent')
        if not layout_inside(layout, parent.width_m, parent.length_m):
            raise _layout_error('layout_outside_parent')

    def _generate_layout_rows(
        self, attrs: dict[str, Any], layout: dict[str, Any], value: Callable[[str], Any],
    ) -> None:
        probe = PlantingPlan(
            crop=value('crop'), in_row_spacing_m=value('in_row_spacing_m'),
            row_spacing_m=value('row_spacing_m'),
        )
        in_row = effective_in_row_spacing_m(probe)
        between = effective_row_spacing_m(probe)
        if not in_row or not between or in_row <= 0 or between <= 0:
            raise _layout_error('layout_needs_spacing')
        generated = []
        for part in layout_parts(layout):
            rows = generate_rows(
                width_m=part['width_m'],
                length_m=part['length_m'],
                direction=part['direction'],
                in_row_spacing_m=in_row,
                row_spacing_m=between,
                margin_m=part.get('margin_m'),
                margin_width_m=part.get('margin_width_m'),
                margin_length_m=part.get('margin_length_m'),
                single_row='angle_deg' in part,
                plant_diameter_m=part.get('plant_diameter_m'),
                plant_limit=part.get('plant_limit'),
            )
            if not rows.fits:
                raise _layout_error('layout_does_not_fit')
            generated.append(rows)
        # Parts of different lengths share one plan (#2299): all rows at the longest row's
        # length, capped at the parts' exact plants, keep the count and row metres exact.
        attrs['row_count'] = sum(rows.row_count for rows in generated)
        attrs['row_length_m'] = max(rows.row_length_m for rows in generated)
        attrs['row_plant_count'] = None
        attrs['row_area_is_explicit'] = False
        if 'parts' in layout:
            layout['plant_limit'] = sum(rows.plant_count for rows in generated)

    def _apply_row_area_explicit(self, attrs: dict[str, Any]) -> None:
        """Remember a deliberately entered occupied area for explicit rows (#3355).

        Cleared when rows are removed, when a graphical layout owns the area,
        when area is cleared, or when row count, length or spacing changes
        without an explicit flag in the same request. Set automatically when an
        existing explicit-row plan's area changes without changing row geometry
        (row editor, table, phone form or direct API write), and preserved when
        only in-row spacing, row plant count or unrelated fields change.
        """
        layout = attrs['layout'] if 'layout' in attrs else getattr(self.instance, 'layout', None)
        row_count = (
            attrs['row_count'] if 'row_count' in attrs
            else getattr(self.instance, 'row_count', None)
        )
        current_area = (
            attrs['area_usage_sqm'] if 'area_usage_sqm' in attrs
            else getattr(self.instance, 'area_usage_sqm', None)
        )
        if layout or row_count is None or current_area is None:
            if (
                'row_area_is_explicit' in attrs
                or getattr(self.instance, 'row_area_is_explicit', False)
            ):
                attrs['row_area_is_explicit'] = False
            return
        if 'row_area_is_explicit' in attrs:
            attrs['row_area_is_explicit'] = bool(attrs['row_area_is_explicit'])
            return
        if self.instance is None:
            return
        row_geometry_changed = any(
            name in attrs and attrs[name] != getattr(self.instance, name)
            for name in ROW_GEOMETRY_FIELDS
        )
        if row_geometry_changed:
            if self.instance.row_area_is_explicit:
                attrs['row_area_is_explicit'] = False
            return
        area_changed = (
            'area_usage_sqm' in attrs
            and attrs['area_usage_sqm'] != self.instance.area_usage_sqm
        )
        if self.instance.row_count is not None and area_changed:
            attrs['row_area_is_explicit'] = True

    def _recorded_field_start(self, attrs: dict[str, Any], crop: Crop | None) -> date | None:
        current = self.instance
        values = {
            field: attrs.get(field, getattr(current, field, None))
            for field in ('cultivation_type', 'actual_sowing_date', 'actual_transplanting_date')
        }
        values['cultivation_type'] = values['cultivation_type'] or ''
        return recorded_field_start(PlantingPlan(crop=crop, **values))

    def _resolve_planning_type(self, attrs: dict[str, Any]) -> None:
        """Store a concrete planning type: requested, else the crop's default (#2395).

        A new plan, or one that gets another crop, starts with the crop's
        effective default unless the request names a type. Every other write
        keeps the stored type; crop or library default changes never rewrite it.
        """
        current = self.instance
        crop = attrs.get('crop', getattr(current, 'crop', None))
        if 'planning_type' not in attrs:
            if current is not None and crop == current.crop:
                return
            attrs['planning_type'] = resolve_crop_planning_type(crop)
        if current is not None and attrs['planning_type'] != current.planning_type:
            self._validate_planning_type_change(current)

    def _validate_planning_type_change(self, current: PlantingPlan) -> None:
        """Refuse a type change that would reinterpret recorded harvests or another season."""
        request = self.context.get('request')
        if request is not None and current.season_id is not None:
            season_id = resolve_season_id_from_request(request)
            if season_id is not None and season_id != current.season_id:
                raise serializers.ValidationError({
                    'planning_type': coded(
                        'Change the planning type in the plan\'s originating season.',
                        'planning_type_origin_season_required',
                    ),
                })
        if (
            current.actual_harvest_start_date or current.recorded_harvest_end_date
            or current.harvest_occurrence_actuals or current.harvest_allocations.exists()
        ):
            raise serializers.ValidationError({
                'planning_type': coded(
                    'Recorded harvests belong to the current planning type. '
                    'Remove them before changing it.',
                    'planning_type_change_recorded_harvest',
                ),
            })

    def _resolve_clearing_date(self, attrs: dict[str, Any]) -> None:
        current = self.instance
        if current is not None and not any(
            key in attrs and attrs[key] != getattr(current, key)
            for key in ('crop', 'planting_date', 'clearing_date', 'planning_type')
        ):
            return
        crop = attrs.get('crop', getattr(current, 'crop', None))
        crop_changed = current is not None and crop != current.crop
        planning_type = attrs.get('planning_type', getattr(current, 'planning_type', None))
        # An explicit removal date belongs to the plan, not to its type: a type
        # switch keeps it, and it bounds occupancy for every type, as before #2395.
        previous = None if crop_changed else getattr(current, 'clearing_date', None)
        if planning_type != PERENNIAL and previous is None:
            if crop_changed or 'clearing_date' in attrs:
                attrs['clearing_date'] = None
            return

        planted = attrs.get('planting_date', getattr(current, 'planting_date', None))
        if planted is None:
            planted = self._recorded_field_start(attrs, crop)
        if planted is None:
            raise serializers.ValidationError({
                'planting_date': coded(
                    'A perennial planting requires a planting date.',
                    'perennial_planting_date_required',
                ),
            })
        clearing = attrs.get('clearing_date', previous)
        if previous is None:
            clearing = self._new_perennial_clearing_date(crop, planted, clearing)
        elif clearing is None:
            raise serializers.ValidationError({
                'clearing_date': coded(
                    'A perennial planting requires a crop removal date.', 'clearing_date_required',
                ),
            })
        if clearing < planted:
            raise serializers.ValidationError({
                'clearing_date': coded(
                    'Crop removal cannot be before planting.', 'clearing_before_planting',
                ),
            })
        attrs['clearing_date'] = clearing

    @staticmethod
    def _new_perennial_clearing_date(crop: Crop, planted: date, requested: date | None) -> date:
        """The requested removal date, else the crop's standing time from the planting."""
        if requested is None and not resolve_crop_field(crop, 'standing_time_years'):
            raise serializers.ValidationError({
                'crop': coded(
                    'Enter a crop removal date or set a productive lifespan on the crop.',
                    'productive_lifespan_missing',
                ),
            })
        draft = PlantingPlan(crop=crop, planting_date=planted)
        clearing = requested or draft.suggested_clearing_date()
        if clearing is None:
            raise serializers.ValidationError({
                'clearing_date': coded(
                    'Enter a crop removal date within the supported range.',
                    'clearing_date_out_of_range',
                ),
            })
        return clearing

    @staticmethod
    def is_actual_date_update(attrs: dict[str, Any]) -> bool:
        fields = attrs.keys() - {'updated_by'}
        return bool(fields) and fields <= PlantingPlan.ACTUAL_DATE_FIELDS

    @staticmethod
    def is_notes_only_update(attrs: dict[str, Any]) -> bool:
        fields = attrs.keys() - {'updated_by'}
        return fields == {'notes'}

    def _apply_planned_propagation_dates(self, attrs: dict[str, Any]) -> None:
        fields = attrs.keys() & {'planned_propagation_start_date', 'planned_sowing_date'}
        if not any(attrs[field] is not None for field in fields):
            return
        crop = attrs.get('crop', getattr(self.instance, 'crop', None))
        cultivation = attrs.get('cultivation_type', getattr(self.instance, 'cultivation_type', ''))
        plan = PlantingPlan(
            crop=crop, project_id=crop.project_id if crop else None, cultivation_type=cultivation,
        )
        if plan_cultivation_type(plan, self._general_crop_index(plan)) != 'pre_cultivation':
            attrs.update(dict.fromkeys(fields))

    @staticmethod
    def _apply_requested_harvest_dates(
        attrs: dict[str, Any],
        proposed: PlantingPlan,
        requested: set[str],
        dates: dict[str, date | None],
    ) -> None:
        automatic_start, automatic_end = proposed.calculate_effective_harvest_dates()
        if 'harvest_date' in requested:
            value = attrs['harvest_date']
            attrs['harvest_date_is_explicit'] = proposed.harvest_date_is_explicit = (
                value is not None
            )
            attrs['harvest_date'] = proposed.harvest_date = dates['harvest_date'] = (
                value if value is not None else automatic_start
            )
        recalculated_end = (
            proposed.harvest_end_from(dates['harvest_date'])
            if proposed.harvest_date_is_explicit
            else automatic_end
        )
        if 'harvest_end_date' in requested:
            value = attrs['harvest_end_date']
            attrs['harvest_end_date_is_explicit'] = proposed.harvest_end_date_is_explicit = (
                value is not None
            )
            end_value = value if value is not None else recalculated_end
            attrs['harvest_end_date'] = proposed.harvest_end_date = dates['harvest_end_date'] = (
                end_value
            )
        elif 'harvest_date' in requested and not proposed.harvest_end_date_is_explicit:
            attrs['harvest_end_date'] = proposed.harvest_end_date = dates['harvest_end_date'] = (
                recalculated_end
            )

    def _apply_planned_harvest_dates(self, attrs: dict[str, Any]) -> None:
        requested = attrs.keys() & PLANNED_HARVEST_DATE_FIELDS
        current = self.instance
        # A fixed date stays while the calculated one moves, so check their order.
        moving_harvest = (
            current is not None
            and any(
                attrs.get(field, getattr(current, field)) != getattr(current, field)
                for field in ('planting_date', 'cultivation_type', 'growing_method')
            )
            and (current.harvest_date_is_explicit or current.harvest_end_date_is_explicit)
            and attrs.get('crop', current.crop) == current.crop
        )
        if not requested and not moving_harvest:
            return
        proposed = copy(current) if current else PlantingPlan()
        for field in (
            'crop', 'planting_date', 'planning_type', 'cultivation_type', 'growing_method',
        ):
            if field in attrs:
                setattr(proposed, field, attrs[field])
        if proposed.crop is None or proposed.planting_date is None:
            raise serializers.ValidationError(
                {'planned_harvest_start_date': coded(
                    'A crop and planting date are required.', 'harvest_needs_crop_and_planting',
                )},
            )
        if proposed.is_perennial_planting:
            if requested:
                raise serializers.ValidationError(
                    {'planned_harvest_start_date': coded(
                        'Use seasonal dates for perennial harvests.', 'perennial_harvest_seasonal',
                    )},
                )
            return
        self._refresh_layout_harvest_dates(current, proposed, {})
        dates = dict(zip(
            PLANNED_HARVEST_DATE_FIELDS, proposed.planned_harvest_dates(), strict=True,
        ))
        if requested:
            self._apply_requested_harvest_dates(attrs, proposed, requested, dates)
        start, end = (dates[field] for field in PLANNED_HARVEST_DATE_FIELDS)
        if start is not None and start < proposed.planting_date:
            raise PlannedHarvestDateInvalid({
                'code': 'planned_harvest_before_planting',
                'detail': 'Harvest cannot start before planting.',
            })
        if end is not None and (start is None or end < start):
            raise PlannedHarvestDateInvalid({
                'code': 'planned_harvest_wrong_order',
                'detail': 'Enter the harvest start before the harvest end.',
            })

    def update(self, instance: PlantingPlan, validated_data: dict[str, Any]) -> PlantingPlan:
        if (
            not self.is_actual_date_update(validated_data)
            and not self.is_notes_only_update(validated_data)
        ):
            cultivation = validated_data.get('cultivation_type', instance.cultivation_type)
            crop_changed = 'crop' in validated_data and validated_data['crop'] != instance.crop
            if crop_changed:
                for field in PLANNED_HARVEST_DATE_FIELDS:
                    validated_data.setdefault(f'{field}_is_explicit', False)
            if crop_changed or cultivation != instance.cultivation_type:
                # Only retain applicable dates explicitly supplied with this change.
                validated_data.setdefault('planned_propagation_start_date', None)
                validated_data.setdefault('planned_sowing_date', None)
            return super().update(instance, validated_data)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save(update_fields=(*validated_data, 'updated_at'))
        return instance

    def _moves_plan(self, attrs) -> bool:
        """Whether this write changes the plan's crop, bed or dates."""
        relevant_fields = (
            'crop', 'bed', 'planting_date', 'clearing_date', 'planning_type',
            *PLANNED_HARVEST_DATE_FIELDS,
        )
        return any(
            name in attrs and attrs[name] != getattr(self.instance, name)
            for name in relevant_fields
        )

    def _apply_rotation_acceptance(self, attrs) -> None:
        """Turn the ``rotation_conflict_accepted`` flag into who/when fields.

        Accepting always stamps a fresh time, so accepting while moving the plan
        in the same request survives the model's reset-on-move rule.
        """
        accepted = attrs.pop('rotation_conflict_accepted', None)
        if accepted is None:
            return
        if not accepted:
            attrs['rotation_conflict_accepted_at'] = None
            attrs['rotation_conflict_accepted_by'] = None
            return
        if self.instance is not None and self.instance.rotation_conflict_accepted and not self._moves_plan(attrs):
            return
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        attrs['rotation_conflict_accepted_at'] = timezone.now()
        attrs['rotation_conflict_accepted_by'] = user if user is not None and user.is_authenticated else None

    def _resolve_target_season(self, attrs) -> Season | None:
        """The season the plan will end up in, mirroring PlantingPlanViewSet.

        Priority: an explicit ``season`` in the payload, then the season already
        on the instance (updates), then the active ``X-Season-Id`` header.
        """
        if 'season' in attrs:
            return attrs['season']
        if self.instance is not None and self.instance.season_id:
            return self.instance.season
        request = self.context.get('request')
        if request is None:
            return None
        season_id = resolve_season_id_from_request(request)
        if season_id is None:
            return None
        project = _resolve_active_project_from_serializer(self)
        queryset = Season.objects.filter(pk=season_id)
        if project is not None:
            queryset = queryset.filter(project=project)
        return queryset.first()

    def _validate_create_has_active_season(self, attrs) -> None:
        """New planting plans must be attached to an active season."""
        if self.instance is not None:
            return
        if 'season' in attrs and attrs['season'] is not None:
            return
        if self._resolve_target_season(attrs) is not None:
            return
        raise serializers.ValidationError({
            'season': coded(
                'An active season is required before creating planting plans.',
                'active_season_required',
            ),
        })

    def _validate_planting_date_within_season(self, attrs) -> None:
        """Hard boundary: planting_date must fall inside the season's period."""
        planting_date = attrs['planting_date'] if 'planting_date' in attrs else getattr(
            self.instance, 'planting_date', None,
        )
        if planting_date is None:
            return
        season = self._resolve_target_season(attrs)
        if season is None:
            return
        if season.start_date <= planting_date <= season.end_date:
            return
        start, end = season.start_date.isoformat(), season.end_date.isoformat()
        self.error_params = {PLANTING_DATE_OUTSIDE_SEASON: {'start': start, 'end': end}}
        raise serializers.ValidationError({
            'planting_date': coded(
                f'The planting date must fall within the season ({start} – {end}).',
                PLANTING_DATE_OUTSIDE_SEASON,
            ),
        })

    def _validate_recorded_start_season(self, attrs) -> None:
        """Offer the origin season for a new plan recorded without a planned start (#2371).

        A field start before the first season offers the first season (#2700).
        Its own season is not silently replaced; the grower confirms the
        offered season or keeps the target with ``confirm_season``.
        """
        confirmed = attrs.pop('confirm_season', False)
        if confirmed or self.instance is not None or attrs.get('planting_date') is not None:
            return
        recorded = self._recorded_field_start(attrs, attrs.get('crop'))
        season = self._resolve_target_season(attrs)
        if recorded is None or season is None or season.start_date <= recorded <= season.end_date:
            return
        origin = Season.objects.filter(
            project_id=season.project_id, start_date__lte=recorded, end_date__gte=recorded,
        ).order_by('start_date').first()
        if origin is not None:
            raise RecordedStartSeasonChoice(origin)
        first = first_season(season.project_id)
        if first is not None and first.pk != season.pk and recorded < first.start_date:
            raise RecordedStartSeasonChoice(first, before_first_season=True)

    def _validate_growing_area_available(self, attrs) -> None:
        """A new or moved assignment needs an area available on the plan's date (#1634).

        Retired and not-yet-available intervals take no new plans; a plan that
        keeps its area and date stays editable.
        """
        current = self.instance
        keys = ('bed', 'parcel', 'site', 'planting_date', 'season')
        if current is not None and not any(
            key in attrs and attrs[key] != getattr(current, key) for key in keys
        ):
            return
        assignments = (('bed', 'bed'), ('field', 'parcel'), ('location', 'site'))
        area = next(
            (
                (kind, value) for kind, key in assignments
                if (value := attrs.get(key, getattr(current, key, None))) is not None
            ),
            None,
        )
        if area is None:
            return
        season = (
            attrs.get('season', current.season) if current else self._resolve_target_season(attrs)
        )
        day = attrs.get('planting_date', getattr(current, 'planting_date', None))
        if day is None:
            crop = attrs.get('crop', getattr(current, 'crop', None))
            recorded = self._recorded_field_start(attrs, crop)
            day = area_check_day(recorded, season) if recorded is not None else None
        if day is None:
            day = season.start_date if season is not None else geometry_view_date(None)
        kind, value = area
        index = AvailabilityIndex(value.project, **{f'{kind}s': [value.pk]})
        if not index.available(kind, value.pk, day):
            field = {'bed': 'bed', 'field': 'parcel', 'location': 'site'}[kind]
            raise serializers.ValidationError({
                field: coded(
                    'This growing area is not available on the planting date.',
                    'growing_area_unavailable',
                ),
            })

    def _resolve_growing_method(self, attrs: dict[str, Any]) -> None:
        """Keep the plan's growing method, crop and cultivation type consistent (#2912).

        The last change wins: choosing a method sets its cultivation type;
        choosing a crop or cultivation type the method does not offer clears it.
        """
        instance = self.instance
        crop = attrs['crop'] if 'crop' in attrs else (instance.crop if instance else None)
        cultivation = attrs.get(
            'cultivation_type', instance.cultivation_type if instance else '',
        ) or ''
        if 'growing_method' not in attrs:
            method = instance.growing_method if instance and instance.growing_method_id else None
            if method is not None and not (
                method_offered_by(method, crop) and method_allows_cultivation(method, cultivation)
            ):
                attrs['growing_method'] = None
            return
        method = attrs['growing_method']
        if method is None:
            return
        if not method_offered_by(method, crop):
            raise serializers.ValidationError({'growing_method': coded(
                "The growing method does not belong to the plan's crop.",
                'growing_method_not_offered',
            )})
        if 'cultivation_type' in attrs and not method_allows_cultivation(method, cultivation):
            raise serializers.ValidationError({'cultivation_type': coded(
                'The cultivation type does not match the growing method.',
                'growing_method_cultivation_type_mismatch',
            )})
        if not cultivation or not method_allows_cultivation(method, cultivation):
            attrs['cultivation_type'] = method.cultivation_type

    def _validate_minimal_identity(self, attrs):
        """A plan can be saved as a draft missing bed/planting_date/
        cultivation_type, but it must identify itself by at least a crop
        or a bed — an entirely empty plan isn't a meaningful draft."""
        crop = attrs['crop'] if 'crop' in attrs else (self.instance.crop if self.instance else None)
        bed = attrs['bed'] if 'bed' in attrs else (self.instance.bed if self.instance else None)
        if crop is None and bed is None:
            raise serializers.ValidationError({
                name: coded('Either crop or bed must be set.', 'crop_or_bed_required')
                for name in ('crop', 'bed')
            })

    def _validate_project_scope(self, attrs):
        """Crop, bed, parcel, and season must belong to the active project."""
        project = _resolve_active_project_from_serializer(self)
        crop = attrs.get('crop') or (self.instance.crop if self.instance else None)
        bed = attrs.get('bed') or (self.instance.bed if self.instance else None)
        parcel = attrs.get('parcel') or (self.instance.parcel if self.instance else None)
        season = attrs.get('season') or (self.instance.season if self.instance else None)
        if project is not None and crop is not None and crop.project_id != project.id:
            raise serializers.ValidationError({
                'crop': coded('Crop does not belong to the active project.', PROJECT_MISMATCH),
            })
        if project is not None and bed is not None and bed.project_id != project.id:
            raise serializers.ValidationError({
                'bed': coded('Bed does not belong to the active project.', PROJECT_MISMATCH),
            })
        if project is not None and parcel is not None and parcel.project_id != project.id:
            raise serializers.ValidationError({
                'parcel': coded('Parcel does not belong to the active project.', PROJECT_MISMATCH),
            })
        if project is not None and season is not None and season.project_id != project.id:
            raise serializers.ValidationError({
                'season': coded('Season does not belong to the active project.', PROJECT_MISMATCH),
            })

    def _apply_area_input_conversion(self, attrs):
        """Convert the M2/PLANTS area input into area_usage_sqm on attrs."""
        area_input_value = attrs.pop('area_input_value', None)
        area_input_unit = attrs.pop('area_input_unit', None)

        if area_input_value is None:
            if ('area_usage_sqm' in attrs and 'quantity' not in attrs
                    and attrs['area_usage_sqm'] != getattr(self.instance, 'area_usage_sqm', None)):
                attrs['quantity'] = None
            return

        # Value must be positive
        if area_input_value <= 0:
            raise serializers.ValidationError({
                'area_input_value': coded(
                    'Area input value must be greater than 0.', 'area_input_positive',
                ),
            })

        # Unit is required when value is provided
        if not area_input_unit:
            raise serializers.ValidationError({
                'area_input_unit': coded(
                    'Area input unit is required when area_input_value is provided.', 'required',
                ),
            })

        # Get crop (could be from attrs for create, or from instance for update)
        crop = attrs.get('crop')
        if not crop and self.instance:
            crop = self.instance.crop

        # Convert based on unit
        if area_input_unit == 'M2':
            if ('quantity' not in attrs
                    and area_input_value != getattr(self.instance, 'area_usage_sqm', None)):
                attrs['quantity'] = None
            attrs['area_usage_sqm'] = area_input_value
        elif area_input_unit == 'PLANTS':
            method = attrs['growing_method'] if 'growing_method' in attrs else (
                self.instance.growing_method if self.instance else None
            )
            attrs['area_usage_sqm'] = self._plants_to_area(area_input_value, crop, method)
            attrs['quantity'] = (
                int(area_input_value) if area_input_value == area_input_value.to_integral_value()
                else None
            )

    def _plants_to_area(self, plant_count, crop, growing_method=None):
        """Convert a plant count into an area in m² using the method's, else the crop's spacing."""
        # Validate crop is present
        if not crop:
            raise serializers.ValidationError({
                'area_input_unit': coded(
                    'Crop must be selected to input area as plant count.',
                    'area_input_crop_required',
                ),
            })

        # Validate crop has valid spacing
        area = area_for_plant_count(
            PlantingPlan(crop=crop, project_id=crop.project_id, growing_method=growing_method),
            plant_count,
        )
        if area is None:
            raise serializers.ValidationError({
                'area_input_unit': coded(
                    'Crop spacing data is missing or invalid. '
                    'Cannot calculate area from plant count.',
                    'area_input_spacing_missing',
                ),
            })

        return area

    def _run_model_clean(self, attrs):
        """Run PlantingPlan.clean on a throwaway instance without mutating the real one."""
        model_field_names = {field.name for field in PlantingPlan._meta.fields}
        if self.instance:
            validation_attrs = {}
            for field_name in model_field_names:
                if field_name in attrs:
                    validation_attrs[field_name] = attrs[field_name]
                elif hasattr(self.instance, field_name):
                    validation_attrs[field_name] = getattr(self.instance, field_name)
            instance = PlantingPlan(
                **{name: value for name, value in validation_attrs.items() if name in model_field_names}
            )
            instance.pk = self.instance.pk
        else:
            instance = PlantingPlan(**{name: value for name, value in attrs.items() if name in model_field_names})

        try:
            instance.clean()
        except ValidationError as e:
            raise serializers.ValidationError(get_error_detail(e)) from e


class IndividualPlantHierarchySerializer(PlantingPlanSerializer):
    """The compact projection used by individual-plant reads."""

    class Meta:
        model = PlantingPlan
        fields = (
            'id', 'crop_name', 'crop_display_name', 'crop_variety', 'bed', 'parcel', 'site',
            'placement_mode', 'plants_count', 'positioned_plants_count',
            'pending_plants_count', 'carried_over',
        )

    def get_plants_count(self, obj: PlantingPlan) -> int:
        return obj.individual_total


class CompactPlantingPlanSerializer(PlantingPlanSerializer):
    """Plan list record for agents (#2747): what identifies, places and dates a plan.

    Leaves out the notes, layouts, individual positions, findings and the other long or
    nested values; the plan detail endpoint returns them.
    """

    class Meta:
        model = PlantingPlan
        fields = (
            'id', 'season', 'crop', 'crop_display_name', 'crop_variety', 'cultivation_type',
            'planning_type', 'planned_sowing_date', 'planting_date', 'harvest_date',
            'harvest_end_date', 'clearing_date', 'bed', 'bed_name', 'parcel', 'parcel_name',
            'site', 'site_name', 'area_usage_sqm', 'plants_count', 'carried_over',
        )
        read_only_fields = fields


class GrowingAreaPlanHierarchySerializer(PlantingPlanSerializer):
    """One assigned plan and its canonical quantity for the Growing Areas list."""

    class Meta:
        model = PlantingPlan
        fields = (*IndividualPlantHierarchySerializer.Meta.fields, 'plant_count_method')


class PlantingPlanDetailSerializer(PlantingPlanSerializer):
    field_name = serializers.SerializerMethodField()
    location_name = serializers.SerializerMethodField()
    crop_available = serializers.SerializerMethodField()
    bed_area_sqm = serializers.SerializerMethodField()
    bed_dimensions = serializers.SerializerMethodField(
        help_text='Recorded bed sides in metres at the plan date or season view date.',
    )
    previous_season_reference = serializers.SerializerMethodField()
    harvest_windows_by_year = serializers.SerializerMethodField()
    observed_first_harvest_date = serializers.SerializerMethodField()
    record_season_ids = serializers.SerializerMethodField()
    crop_row_spacing_m = serializers.SerializerMethodField(
        help_text=(
            "The crop's effective distance between rows in metres, suggested for explicit rows."
        ),
    )
    crop_in_row_spacing_m = serializers.SerializerMethodField(
        help_text="The crop's effective in-row spacing in metres, suggested for explicit rows.",
    )
    area_estimate_plants_count = serializers.SerializerMethodField(
        help_text='Plant count of the area estimate, i.e. of the plan without its explicit rows.',
    )
    missing_growth_duration_type = serializers.SerializerMethodField(
        help_text=(
            'direct_sowing or pre_cultivation (transplanting) when the crop has no growth duration '
            'for it and the harvest start is calculated with the duration for the other type; '
            'otherwise null. The dates are not changed.'
        ),
    )

    def get_missing_growth_duration_type(self, obj: PlantingPlan) -> str | None:
        return missing_growth_duration_type(obj, self._general_crop_index(obj))

    def get_crop_row_spacing_m(self, obj: PlantingPlan) -> float | None:
        return self._positive_crop_value(obj, 'row_spacing_m')

    def get_crop_in_row_spacing_m(self, obj: PlantingPlan) -> float | None:
        return self._positive_crop_value(obj, 'distance_within_row_m')

    def _positive_crop_value(self, obj: PlantingPlan, field: str) -> float | None:
        value = self._effective_crop_value(obj, field)
        return float(value) if value and isfinite(value) and value > 0 else None

    def get_area_estimate_plants_count(self, obj: PlantingPlan) -> int | None:
        if obj.crop is None or obj.is_individual:
            return None
        return area_estimate_plant_count(obj, self._general_crop_index(obj)).count

    def _historical_parents(self, obj: PlantingPlan) -> tuple[Field | None, Location | None]:
        cache = self.context.setdefault('historical_area_parents', {})
        if obj.pk not in cache:
            _, version = self._attribution(obj)
            parcel = obj.parcel or (version.parent_field if version and obj.bed_id else None)
            if parcel and obj.bed_id:
                day = obj.planting_date or geometry_view_date(
                    self.context.get('harvest_season') or obj.season
                )
                _, version = attribution_geometry(parcel, day, day)
            location = obj.site or (version.parent_location if version else None)
            cache[obj.pk] = (parcel, location)
        return cache[obj.pk]

    def get_field_name(self, obj: PlantingPlan) -> str | None:
        parcel = (
            self._historical_parents(obj)[0]
            if self.get_historical_area(obj)
            else obj.growing_area_parcel
        )
        return parcel.name if parcel else None

    def get_location_name(self, obj: PlantingPlan) -> str | None:
        location = (
            self._historical_parents(obj)[1]
            if self.get_historical_area(obj)
            else obj.growing_area_location
        )
        return location.name if location else None

    def _attribution(self, obj: PlantingPlan) -> tuple[bool, GrowingAreaGeometryVersion | None]:
        area = obj.bed or obj.parcel or obj.site
        if area is None:
            return False, None
        cache = self.context.setdefault('area_attribution', {})
        if obj.pk not in cache:
            view_day = geometry_view_date(self.context.get('harvest_season') or obj.season)
            cache[obj.pk] = attribution_geometry(area, obj.planting_date or view_day, view_day)
        return cache[obj.pk]

    def get_historical_area(self, obj: PlantingPlan) -> bool:
        return self._attribution(obj)[0]

    def get_bed_area_sqm(self, obj: PlantingPlan) -> float | None:
        if not obj.bed_id:
            return None
        version = self._attribution(obj)[1]
        return (
            float(version.confirmed_area_sqm)
            if version and version.confirmed_area_sqm is not None
            else None
        )

    def get_bed_dimensions(self, obj: PlantingPlan) -> dict[str, float | None] | None:
        if obj.bed_id is None or obj.is_individual:
            return None
        version = self._attribution(obj)[1]
        return {'length_m': version.length_m, 'width_m': version.width_m} if version else None

    def get_observed_first_harvest_date(self, obj: PlantingPlan) -> date | None:
        if self.context.get('harvest_season') is None:
            return None
        allocations = getattr(obj, 'visible_harvest_allocations', ())
        return min((row.harvest.date for row in allocations), default=None)

    def get_record_season_ids(self, obj: PlantingPlan) -> list[int]:
        period = (OuterRef('start_date'), OuterRef('end_date'))
        harvests = obj.harvest_allocations.filter(
            project_id=obj.project_id, harvest__date__range=period,
        )
        losses = obj.crop_losses.filter(project_id=obj.project_id, date__range=period)
        tasks = obj.tasks.filter(
            project_id=obj.project_id, deleted_at__isnull=True, season__deleted_at__isnull=True,
        ).filter(Q(due_date__range=period) | Q(due_date__isnull=True, season_id=OuterRef('pk')))
        records = Exists(harvests) | Exists(losses) | Exists(tasks)
        schedule = self._recurring_harvest_schedule(obj)
        actuals = recurring_harvest_actuals(obj, schedule).values() if schedule else (
            *recorded_occurrence_dates(obj.harvest_occurrence_actuals).values(),
            unscoped_harvest_actuals(obj),
        )
        for interval in actuals:
            dates = [
                value for value in (interval.start_date, interval.end_date) if value is not None
            ]
            if dates:
                records |= Q(start_date__lte=max(dates), end_date__gte=min(dates))
        return list(Season.objects.filter(records, project_id=obj.project_id)
                    .order_by().values_list('pk', flat=True))

    def get_harvest_windows_by_year(
        self, obj: PlantingPlan,
    ) -> HarvestOccurrencesPage | None:
        schedule = self._recurring_harvest_schedule(obj)
        if schedule is None and not obj.harvest_occurrence_actuals:
            return None
        request = self.context.get('request')
        requested_year = request.query_params.get('harvest_year') if request else None
        if requested_year is not None:
            year = serializers.IntegerField(min_value=1, max_value=date.max.year).run_validation(
                requested_year,
            )
        else:
            season = self.context.get('harvest_season')
            year = schedule.year_for_season(season) if schedule and season else None
            if schedule and (season is None or obj.season_id == season.pk):
                year = schedule.first_conflicting_year() or year
        page = harvest_occurrence_page(obj, schedule, year)
        return page if schedule or page['occurrences'] else None

    def get_crop_available(self, obj: PlantingPlan) -> bool:
        return bool(obj.crop and obj.crop.deleted_at is None)

    def get_previous_season_reference(self, obj: PlantingPlan) -> dict | None:
        if obj.copied_from_plan_id is None:
            return None
        source = PlantingPlan.objects.select_related('season').filter(
            pk=obj.copied_from_plan_id, project_id=obj.project_id,
            season__project_id=obj.project_id, season__deleted_at__isnull=True,
        ).first()
        if source is None:
            return {'available': False}

        season = source.season
        period = (season.start_date, season.end_date)
        allocations = source.harvest_allocations.filter(
            project_id=obj.project_id, harvest__project_id=obj.project_id,
            harvest__date__range=period,
        ).values_list('quantity', 'harvest__unit')
        totals = HarvestTotals()
        for quantity, unit in allocations.iterator():
            totals.add(quantity, unit, None)

        return {
            'available': True,
            'source_plan_id': source.pk,
            'source_season_id': season.pk,
            'source_season_label': season.label,
            'actual_dates': {
                field: value.isoformat()
                for field in PlantingPlan.ACTUAL_DATE_FIELDS
                if (value := getattr(source, field)) is not None
            },
            'harvest_quantities': totals.quantities_payload(),
            'crop_loss_count': source.crop_losses.filter(
                project_id=obj.project_id, date__range=period,
            ).count(),
        }


class HarvestDateRangeSerializer(serializers.Serializer):
    start_date = serializers.DateField()
    end_date = serializers.DateField()


class HarvestActualDateUpdateSerializer(serializers.Serializer):
    year = serializers.IntegerField(
        min_value=1, max_value=date.max.year, allow_null=True, default=None,
    )
    start_date = serializers.DateField(required=False, allow_null=True)
    end_date = serializers.DateField(required=False, allow_null=True)

    def validate(self, attrs):
        if not attrs.keys() & {'start_date', 'end_date'}:
            raise serializers.ValidationError('Supply at least one actual harvest date.')
        return attrs


class HarvestActualOccurrenceSerializer(serializers.Serializer):
    year = serializers.IntegerField(allow_null=True)
    planned_start_date = serializers.DateField(allow_null=True)
    planned_end_date = serializers.DateField(allow_null=True)
    actual_start_date = serializers.DateField(allow_null=True)
    actual_end_date = serializers.DateField(allow_null=True)


class HarvestActualDateResultSerializer(serializers.Serializer):
    actual_harvest_start_date = serializers.DateField(allow_null=True)
    recorded_harvest_end_date = serializers.DateField(allow_null=True)
    harvest_actual_occurrences = HarvestActualOccurrenceSerializer(many=True)
    seasonal_harvest = serializers.JSONField(allow_null=True)


class YieldComparisonQuerySerializer(serializers.Serializer):
    season_window = serializers.ChoiceField(choices=('3', '5', 'all'))
    crop_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=2**63 - 1), required=False,
    )
    variety_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    location_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    field_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    bed_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)


class YieldForecastQuerySerializer(serializers.Serializer):
    location_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    field_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    bed_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    start_date = serializers.DateField(required=False)
    end_date = serializers.DateField(required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        start, end = attrs.get('start_date'), attrs.get('end_date')
        if start is not None and end is not None and start > end:
            raise serializers.ValidationError({'end_date': 'Must not be before start_date.'})
        return attrs


class TaskSerializer(KeepStoredValuesMixin, serializers.ModelSerializer):
    planting_plan_name = serializers.CharField(source='planting_plan.__str__', read_only=True)
    stored_value_fields = ('description',)

    class Meta:
        model = Task
        exclude = ['suppressed_by_harvest_configuration']
        read_only_fields = [
            'project', 'origin', 'source_key', 'occurrence_index', 'calculated_due_date',
            'created_at', 'updated_at', 'deleted_at', 'template',
        ]
        extra_kwargs = text_length_kwargs(texts=('description',))

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        attrs = super().validate(attrs)
        project = _resolve_active_project_from_serializer(self)
        for field in ('planting_plan', 'crop', 'season', 'field'):
            related = attrs.get(field, getattr(self.instance, field, None))
            if related is not None and project is not None and related.project_id != project.id:
                raise serializers.ValidationError({field: 'Does not belong to the active project.'})
        if self.instance is not None and self.instance.source_key:
            for name in ('planting_plan', 'crop', 'season'):
                previous_id = getattr(self.instance, f'{name}_id')
                if name in attrs and getattr(attrs[name], 'pk', None) != previous_id:
                    raise serializers.ValidationError({
                        name: 'Generated task relations are managed by the plan.',
                    })
        self._validate_task_relations(attrs, project)
        self._validate_due_date_override(attrs)
        self._validate_task_field(attrs)
        return attrs

    def _validate_task_relations(self, attrs: dict[str, Any], project: Any) -> None:
        plan = attrs.get('planting_plan', getattr(self.instance, 'planting_plan', None))
        request = self.context.get('request')
        if self.instance is None and 'season' not in attrs:
            season_id = resolve_season_id_from_request(request) if request else None
            if season_id is not None:
                season = Season.objects.filter(pk=season_id, project=project).first()
                if season is None:
                    raise serializers.ValidationError({'season': 'Invalid active season.'})
                attrs['season'] = season
            elif plan is not None:
                attrs['season'] = plan.season
        if self.instance is None and plan is not None and 'crop' not in attrs:
            attrs['crop'] = plan.crop
        season = attrs.get('season', getattr(self.instance, 'season', None))
        if season is None and (self.instance is None or 'season' in attrs):
            raise serializers.ValidationError({'season': 'An active season is required.'})
        if (plan is not None
                and (self.instance is None or {'season', 'planting_plan'} & attrs.keys())
                and not self._plan_matches_task_season(plan, season)):
            raise serializers.ValidationError({'season': 'Must match the planting plan season.'})
        crop = attrs.get('crop', getattr(self.instance, 'crop', None))
        if (plan is not None and crop is not None
                and (self.instance is None or {'crop', 'planting_plan'} & attrs.keys())
                and crop.id != plan.crop_id):
            raise serializers.ValidationError({'crop': 'Must match the planting plan crop.'})
        assigned_to = attrs.get('assigned_to', getattr(self.instance, 'assigned_to', None))
        if assigned_to is not None and not assigned_to.project_memberships.filter(
            project=project,
        ).exists():
            raise serializers.ValidationError({
                'assigned_to': 'Must be a member of the active project.',
            })

    @staticmethod
    def _plan_matches_task_season(plan: PlantingPlan, season: Season | None) -> bool:
        if season is None:
            return False
        if plan.season_id == season.pk:
            return True
        start = plan.operational_start_date
        if not plan.growing_area_assigned or start is None:
            return False
        occupancy_end = plan.occupancy_end_date
        if occupancy_end is None:
            return False
        if start <= season.end_date and occupancy_end >= season.start_date and (
            start < season.start_date or start != plan.planting_date
        ):
            return True
        schedule = recurring_harvest_schedule(plan)
        return schedule is not None and recurring_plan_visible_in_season(plan, season, schedule)

    def _validate_task_field(self, attrs: dict[str, Any]) -> None:
        current = self.instance
        field = attrs.get('field', getattr(current, 'field', None))
        if field is None:
            return
        field_changed = current is None or current.field_id != field.pk
        rescheduled = current and any(
            key in attrs and attrs[key] != getattr(current, key) for key in ('season', 'due_date')
        )
        reopened = current and current.status != 'pending' and attrs.get('status') == 'pending'
        if field_changed or rescheduled or reopened:
            season = attrs.get('season', getattr(current, 'season', None))
            day = attrs.get('due_date', getattr(current, 'due_date', None)) or geometry_view_date(
                season
            )
            if not AvailabilityIndex(field.project, fields=[field.pk]).available(
                'field', field.pk, day
            ):
                raise serializers.ValidationError(
                    {'field': 'This growing area is unavailable on the task date.'}
                )
        plan = attrs.get('planting_plan', getattr(current, 'planting_plan', None))
        if plan is not None and (field_changed or current.planting_plan_id != plan.pk):
            parcel = plan.growing_area_parcel
            if parcel is None or field.pk != parcel.pk:
                raise serializers.ValidationError({'field': 'Must match the planting plan field.'})

    def _validate_due_date_override(self, attrs: dict[str, Any]) -> None:
        if self.instance is None or self.instance.origin == 'manual':
            if attrs.get('due_date_overridden'):
                raise serializers.ValidationError({
                    'due_date_overridden': 'Only generated tasks have date overrides.',
                })
            return
        if attrs.get('due_date_overridden') is False:
            if 'due_date' in attrs:
                raise serializers.ValidationError({
                    'due_date': 'Cannot set a date and clear its override together.',
                })
            attrs['due_date'] = self.instance.calculated_due_date
        elif 'due_date' in attrs:
            attrs['due_date_overridden'] = True
        elif attrs.get('due_date_overridden') is True:
            raise serializers.ValidationError({'due_date': 'Supply the overridden date.'})


class CompactTaskSerializer(TaskSerializer):
    """Task list record for agents (#2747): what identifies, dates and places a task.

    Leaves out the description and the generation bookkeeping; the task detail endpoint
    returns them.
    """

    class Meta:
        model = Task
        fields = (
            'id', 'title', 'status', 'due_date', 'origin', 'planting_plan', 'planting_plan_name',
            'crop', 'season', 'field', 'assigned_to',
        )
        read_only_fields = fields


class TaskFilterSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=Task.STATUS_CHOICES, required=False)
    origin = serializers.ChoiceField(choices=['manual', 'automatic', 'template'], required=False)
    season = serializers.IntegerField(min_value=1, required=False)
    crop = serializers.IntegerField(min_value=1, required=False)
    planting_plan = serializers.IntegerField(min_value=1, required=False)
    across_seasons = serializers.BooleanField(required=False)
    assigned_to = serializers.IntegerField(min_value=1, required=False)
    field = serializers.IntegerField(min_value=1, required=False)
    due_date__gte = serializers.DateField(required=False)
    due_date__lte = serializers.DateField(required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        start, end = attrs.get('due_date__gte'), attrs.get('due_date__lte')
        if start and end and start > end:
            raise serializers.ValidationError('The date range must be ordered.')
        return attrs
