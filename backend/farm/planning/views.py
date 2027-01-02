"""API endpoints for the planning domain (planting plans, tasks, yield calendar)."""

import logging
from collections.abc import Mapping
from copy import copy
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import uuid4

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import (
    BooleanField,
    Case,
    Count,
    F,
    OuterRef,
    Prefetch,
    Q,
    QuerySet,
    Subquery,
    Value,
    When,
)
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Coalesce
from django.http import Http404, QueryDict
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_date
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiParameter,
    OpenApiResponse,
    extend_schema,
    extend_schema_view,
)
from rest_framework import generics, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.fields import get_error_detail
from rest_framework.request import Request
from rest_framework.response import Response

from config.languages import resolve_request_language
from config.responses import api_error_response
from farm.agent_api.permissions import get_request_api_token
from farm.agent_api.schema import SEASON_HEADER_PARAMETER
from farm.agent_api.schema_serializers import (
    ApiErrorSerializer,
    BedSuggestionsSerializer,
    RotationCheckSerializer,
    TimingWindowCheckSerializer,
)
from farm.common.compact import COMPACT_PARAMETER, is_compact_list_request
from farm.common.mixins import ProjectRevisionMixin, ProjectScopedMixin
from farm.common.validation_codes import SaveValidationMixin, with_field_errors
from farm.history import _current_actor_label, _serialize_instance
from farm.history.actors import request_history_origin
from farm.history.graphic_conflicts import GraphicConflict
from farm.history.import_operations import execute_import_request
from farm.models import (
    Bed,
    Crop,
    CropGrowingMethod,
    CropLoss,
    EntityRevision,
    Field,
    HarvestAllocation,
    PlantingPlan,
    Project,
    Season,
    Task,
)
from farm.planning.credential_updates import (
    ALLOCATION_FIELDS,
    PLANTING_PLAN_UPDATE_SOURCE,
    PlantingPlanCredentialUpdateSerializer,
    capacity_conflict_response,
    ensure_saved_plan_fits,
    placement_move_refusal_response,
    plan_refusal_response,
    refused_fields_response,
    stale_plan_response,
)
from farm.planning.crop_layout_consequences import assess_crop_layout, read_layout_confirmation
from farm.planning.crop_layout_conversion import (
    ConversionConflict,
    CropLayoutConversionSerializer,
    convert_crop_layout,
)
from farm.planning.crop_layout_moves import (
    CropLayoutMoveReceiptSerializer,
    CropLayoutMoveSerializer,
    bed_change_history_basis,
    move_crop_layouts,
    record_bed_change,
)
from farm.planning.crop_layout_writes import (
    LAYOUT_FIELDS,
    SPACING_FIELDS,
    commit_crop_layout,
    layout_creation_request_hash,
    record_crop_layout_creation,
    replay_crop_layout_creation,
)
from farm.planning.direct_crop_layout import direct_layout_geometry_issue, pin_direct_layout_frame
from farm.planning.graphic_group import (
    MAX_GROUP_OPERATIONS,
    GraphicGroupSerializer,
    commit_graphic_group,
)
from farm.planning.individual_graphic_writes import (
    GraphicMoveRequestSerializer,
    GraphicPlacementRequestSerializer,
    move_graphic_stem,
    move_response,
    preview_graphic_placement,
    save_graphic_placement,
)
from farm.planning.individual_planting import (
    MAX_INDIVIDUAL_POSITIONS,
    check_placement_on_current_parent,
    lock_and_check_individual_crop,
)
from farm.planning.individual_removal import (
    IndividualRemovalRequestSerializer,
    remove_individual_stems,
)
from farm.planning.individual_translation import (
    IndividualTranslationSerializer,
    translate_individual_stems,
)
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.actual_harvest import (
    HARVEST_DATE_FIELDS,
    apply_legacy_harvest_patch,
    detach_stored_legacy_dates,
    harvest_actual_occurrences,
    recorded_harvest_plan_ids,
    update_harvest_actuals,
)
from farm.services.bed_capacity import (
    CropLayoutAllocationBusy,
    HarvestOverlapIndex,
    PlannedBedCapacityConflict,
    SuccessionRule,
    calculate_bed_capacity,
    lock_crop_layout_project,
    occupying_plans_payload,
    remaining_area_payload,
    succession_limit_payload,
)
from farm.services.crop_companions import CompanionService
from farm.services.crop_display import format_crop_label
from farm.services.crop_inheritance import (
    GeneralCropIdentityConflict,
    GeneralCropIndex,
    build_general_crop_index,
    lock_crop_project,
)
from farm.services.crop_rotation import RotationService, suggest_beds
from farm.services.germination_check import check_germination
from farm.services.growing_area_geometry import geometry_view_date
from farm.services.growing_methods import offered_growing_method
from farm.services.operational_dates import operational_dates, recorded_field_start
from farm.services.planning_type import PERENNIAL, PLANNING_TYPES, resolve_crop_planning_type
from farm.services.seasonal_harvest import (
    carried_into_season,
    continuing_perennial_in_season_q,
    harvest_occurrence_page,
    recurring_harvest_schedule,
    seasonal_harvest_payload,
)
from farm.services.site_suitability import check_site_suitability
from farm.services.tasks import (
    detach_plan_tasks,
    generate_plan_tasks,
    synchronize_plan_tasks,
    synchronize_recurring_harvest_tasks,
)
from farm.services.timing_window_check import TimingWindowChecker
from farm.services.yield_area_scope import (
    GrowingAreaScope,
    ResolvedAreaScope,
    growing_area_filter_options,
)
from farm.services.yield_calendar import build_yield_forecast
from farm.services.yield_comparison import (
    YieldComparisonScope,
    build_yield_comparison,
    comparison_crops,
    comparison_filter_options,
)

from .season_context import resolve_record_season
from .serializers import (
    BedChangeCheckSerializer,
    CompactPlantingPlanSerializer,
    CompactTaskSerializer,
    CropLayoutAllocationSerializer,
    CropLayoutPlacementSerializer,
    GrowingAreaPlanHierarchySerializer,
    HarvestActualDateResultSerializer,
    HarvestActualDateUpdateSerializer,
    HarvestDateRangeSerializer,
    IndividualPlantHierarchySerializer,
    PlacementMoveRefused,
    PlantingPlanDetailSerializer,
    PlantingPlanSerializer,
    PreviousRowSettingsSerializer,
    TaskFilterSerializer,
    TaskSerializer,
    YieldComparisonQuerySerializer,
    YieldForecastQuerySerializer,
)

logger = logging.getLogger(__name__)


def _parse_remaining_area_params(query_params) -> tuple[dict | None, str | None]:
    """Parse/validate the remaining-area query parameters.

    ``bed_id`` and ``start_date`` are required. Without ``end_date`` an annual
    plan uses its effective harvest end. A perennial uses ``clearing_date``,
    its saved removal date, or the suggested removal date from its lifespan.
    ``area_sqm`` (the plan's area) is only needed for harvest overlaps.

    Returns (params, None) on success or (None, error_detail) on failure.
    """
    bed_id_param = query_params.get('bed_id')
    start_date_param = query_params.get('start_date')
    end_date_param = query_params.get('end_date')

    if not bed_id_param or not start_date_param:
        return None, 'bed_id and start_date are required.'

    try:
        bed_id = int(bed_id_param)
    except ValueError:
        return None, 'bed_id must be an integer.'

    start_date = parse_date(start_date_param)
    end_date = parse_date(end_date_param) if end_date_param else None
    if start_date is None or (end_date_param and end_date is None):
        return None, 'start_date and end_date must use YYYY-MM-DD format.'

    clearing_date, error = _parse_clearing_date(query_params)
    if error:
        return None, error
    planning_type, error = _parse_planning_type(query_params)
    if error:
        return None, error

    harvest_start_param = query_params.get('harvest_start_date')
    harvest_start_date = parse_date(harvest_start_param) if harvest_start_param else None
    if harvest_start_param and harvest_start_date is None:
        return None, 'harvest_start_date must use YYYY-MM-DD format.'

    exclude_plan_id, error = _parse_optional_int(query_params.get('exclude_plan_id'), 'exclude_plan_id')
    if error:
        return None, error
    crop_id, error = _parse_optional_int(query_params.get('crop_id'), 'crop_id')
    if error:
        return None, error
    area_sqm, error = _parse_optional_decimal(query_params.get('area_sqm'), 'area_sqm')
    if error:
        return None, error

    return {
        'bed_id': bed_id,
        'start_date': start_date,
        'end_date': end_date,
        'clearing_date': clearing_date,
        'planning_type': planning_type,
        'harvest_start_date': harvest_start_date,
        'exclude_plan_id': exclude_plan_id,
        'crop_id': crop_id,
        'area_sqm': area_sqm,
    }, None


def _parse_optional_decimal(value: str | None, name: str) -> tuple[Decimal | None, str | None]:
    if not value:
        return None, None
    try:
        parsed = Decimal(value)
    except InvalidOperation:
        return None, f'{name} must be a number.'
    if not parsed.is_finite() or parsed < 0:
        return None, f'{name} must be a non-negative number.'
    return parsed, None


def _parse_planning_type(query_params) -> tuple[str | None, str | None]:
    """The optional ``planning_type`` of the plan being edited (#2395)."""
    value = query_params.get('planning_type')
    if not value:
        return None, None
    if value not in PLANNING_TYPES:
        return None, f"planning_type must be one of: {', '.join(PLANNING_TYPES)}."
    return value, None


def _parse_clearing_date(query_params) -> tuple[date | None, str | None]:
    value = query_params.get('clearing_date')
    if not value:
        return None, None
    try:
        parsed = parse_date(value)
    except ValueError:
        parsed = None
    return (parsed, None) if parsed else (None, 'clearing_date must use YYYY-MM-DD format.')


def _draft_planning_type(
    draft: PlantingPlan, crop_index: GeneralCropIndex | None,
    existing_plan: PlantingPlan | None, requested: str | None,
) -> str:
    """The requested type, else the saved plan's (same crop), else the crop's default (#2395)."""
    if requested is not None:
        return requested
    same_crop = existing_plan is not None and draft.crop_id == existing_plan.crop_id
    stored = existing_plan.planning_type if same_crop else None
    return stored or resolve_crop_planning_type(draft.crop, crop_index)


def _capacity_interval(
    draft: PlantingPlan,
    crop_index: GeneralCropIndex | None,
    *,
    existing_plan: PlantingPlan | None,
    end_date: date | None,
    clearing_date: date | None,
    planning_type: str | None = None,
) -> tuple[date | None, date | None, bool]:
    """Return the occupancy end, any soft-phase harvest start, and perennial status.

    The requested ``planning_type`` wins; otherwise the saved plan's stored type
    (same crop) or the crop's default (#2395). A saved removal date bounds the
    occupancy for every type, as before #2395.
    """
    same_crop = existing_plan is not None and draft.crop_id == existing_plan.crop_id
    saved_clearing_date = existing_plan.clearing_date if same_crop else None
    planning_type = _draft_planning_type(draft, crop_index, existing_plan, planning_type)
    perennial = saved_clearing_date is not None or planning_type == PERENNIAL
    if perennial:
        removal = clearing_date or saved_clearing_date or draft.suggested_clearing_date(crop_index)
        if removal is not None:
            return removal, None, True
    harvest_start, harvest_end = draft.calculate_effective_harvest_dates(crop_index)
    if same_crop and not perennial:
        if existing_plan.harvest_date_is_explicit:
            harvest_start = existing_plan.harvest_date
            harvest_end = draft.harvest_end_from(harvest_start, crop_index)
        if existing_plan.harvest_end_date_is_explicit:
            harvest_end = existing_plan.harvest_end_date
    derived_end = harvest_end or harvest_start
    if perennial:
        return derived_end, None, True
    return end_date or derived_end, harvest_start, False


_CAPACITY_CULTIVATION_TYPE = serializers.ChoiceField(
    choices=PlantingPlan.CULTIVATION_TYPE_CHOICES, allow_blank=True, allow_null=True,
)


def _capacity_start(
    draft: PlantingPlan, existing: PlantingPlan | None, crop_index: GeneralCropIndex | None,
    *, cultivation_type: str | None,
) -> date:
    """Include the recorded start for the proposed cultivation type."""
    cultivation_type = _CAPACITY_CULTIVATION_TYPE.run_validation(cultivation_type)
    if existing is None or not (existing.actual_sowing_date or existing.actual_transplanting_date):
        return draft.planting_date
    if draft.crop_id is None:
        draft.crop = existing.crop
    draft.cultivation_type = (
        existing.cultivation_type if cultivation_type is None else cultivation_type
    )
    draft.actual_sowing_date = existing.actual_sowing_date
    draft.actual_transplanting_date = existing.actual_transplanting_date
    return recorded_field_start(draft, crop_index) or draft.planting_date


def _capacity_occupancy(
    draft: PlantingPlan,
    existing: PlantingPlan | None,
    crop_index: GeneralCropIndex | None,
    *,
    start_date: date,
    end_date: date,
    harvest_start_date: date | None,
    perennial: bool,
    cultivation_type: str | None,
) -> tuple[date, date, date | None]:
    """Return the inclusive occupancy period and soft-stage harvest start.

    For an existing plan with a recorded field start, reuse
    :func:`operational_dates` so the checked period matches what the saved plan
    actually occupies (shifting planned harvest dates when the start moved and
    honoring recorded harvest dates). A perennial's clearing date stays fixed
    and is clamped to end no earlier than the occupancy start.
    """
    occupancy_start = _capacity_start(
        draft, existing, crop_index, cultivation_type=cultivation_type,
    )
    if existing is None or recorded_field_start(draft, crop_index) is None:
        return start_date, end_date, harvest_start_date
    if perennial:
        return occupancy_start, max(occupancy_start, end_date), None
    draft.planting_date = start_date
    draft.harvest_date = harvest_start_date
    draft.harvest_end_date = end_date
    draft.actual_harvest_start_date = existing.actual_harvest_start_date
    draft.recorded_harvest_end_date = existing.recorded_harvest_end_date
    resolved = operational_dates(draft, crop_index)
    resolved_start = resolved.start or occupancy_start
    resolved_end = resolved.harvest_end or resolved.harvest_start or resolved_start
    return resolved_start, max(resolved_start, resolved_end), resolved.harvest_start


def _draft_growing_method(
    query_params: QueryDict, crop: Crop | None, existing_plan: PlantingPlan | None,
    crop_index: GeneralCropIndex | None,
) -> tuple[CropGrowingMethod | None, str | None]:
    """The growing method an unsaved plan's period is derived from (#2912).

    ``growing_method_id`` names it (empty for none); without the parameter an
    edited plan of the same crop keeps its own. A method the crop does not
    offer is ignored, as on a saved plan.
    """
    if crop is None:
        return None, None
    if 'growing_method_id' in query_params:
        method_id, error = _parse_optional_int(
            query_params.get('growing_method_id'), 'growing_method_id',
        )
        if error:
            return None, error
    elif existing_plan is not None and existing_plan.crop_id == crop.pk:
        method_id = existing_plan.growing_method_id
    else:
        method_id = None
    return offered_growing_method(crop, method_id, crop_index), None


def _timing_window_check_area(
    query_params: QueryDict, project: Project,
) -> tuple[dict[str, Bed | Field], str | None]:
    """The bed or parcel of an unsaved plan, whose parcel's growing environment selects its windows.

    An id outside the project is ignored, so the general windows apply.
    """
    bed_id, error = _parse_optional_int(query_params.get('bed_id'), 'bed_id')
    if error:
        return {}, error
    parcel_id, error = _parse_optional_int(query_params.get('parcel_id'), 'parcel_id')
    if error:
        return {}, error
    if bed_id is not None:
        bed = Bed.objects.select_related('field').filter(pk=bed_id, project=project).first()
        return ({'bed': bed} if bed else {}), None
    if parcel_id is not None:
        parcel = Field.objects.filter(pk=parcel_id, project=project).first()
        return ({'parcel': parcel} if parcel else {}), None
    return {}, None


def _parse_nursery_dates(query_params: QueryDict) -> tuple[dict[str, date], str | None]:
    """The optional planned nursery dates of an unsaved plan's timing check."""
    nursery_dates: dict[str, date] = {}
    for field in ('planned_propagation_start_date', 'planned_sowing_date'):
        value = query_params.get(field)
        if not value:
            continue
        try:
            parsed = parse_date(value)
        except ValueError:
            parsed = None
        if parsed is None:
            return {}, f'{field} must use YYYY-MM-DD format.'
        nursery_dates[field] = parsed
    return nursery_dates, None


def _parse_optional_int(value: str | None, name: str) -> tuple[int | None, str | None]:
    if not value:
        return None, None
    try:
        return int(value), None
    except ValueError:
        return None, f'{name} must be an integer.'


def _parse_rotation_params(query_params) -> tuple[dict | None, str | None]:
    """Parse the crop/date parameters shared by the rotation endpoints.

    ``crop_id`` and ``planting_date`` are required. The optional ``end_date``
    is the harvest boundary; ``clearing_date`` is the perennial removal date.
    """
    crop_id, error = _parse_optional_int(query_params.get('crop_id'), 'crop_id')
    if error:
        return None, error
    planting_date = parse_date(query_params.get('planting_date') or '')
    if crop_id is None or planting_date is None:
        return None, 'crop_id and planting_date (YYYY-MM-DD) are required.'
    end_date_param = query_params.get('end_date')
    end_date = parse_date(end_date_param) if end_date_param else None
    if end_date_param and end_date is None:
        return None, 'end_date must use YYYY-MM-DD format.'
    clearing_date, error = _parse_clearing_date(query_params)
    if error:
        return None, error
    planning_type, error = _parse_planning_type(query_params)
    if error:
        return None, error
    bed_id, error = _parse_optional_int(query_params.get('bed_id'), 'bed_id')
    if error:
        return None, error
    exclude_plan_id, error = _parse_optional_int(query_params.get('exclude_plan_id'), 'exclude_plan_id')
    if error:
        return None, error
    return {
        'crop_id': crop_id,
        'planting_date': planting_date,
        'end_date': end_date,
        'clearing_date': clearing_date,
        'planning_type': planning_type,
        'bed_id': bed_id,
        'exclude_plan_id': exclude_plan_id,
    }, None


class YieldCalendarListView(generics.GenericAPIView):
    """Return expected yield in kilograms, aggregated by ISO week and crop."""

    @extend_schema(
        description=(
            'Forecast kilograms by ISO week from each plan’s effective crop rate in kg/m² '
            'or kg/plant and its area or calculated plant count. The default response is '
            'an array of weeks. With include_incomplete=true, the response also includes '
            'crop_groups and incomplete_plans with the reasons those plans are omitted, '
            'forecast_plans, excluded_plans and the growing_areas offered as filters. '
            'Area filters keep plans assigned to that area or below it; plans assigned only '
            'to a broader area or to none are reported in excluded_plans. A date range keeps '
            'the harvest days within it without prorating the yield onto it.'
        ),
        parameters=[
            SEASON_HEADER_PARAMETER,
            OpenApiParameter('year', int, description='Limit the forecast to one ISO year.'),
            OpenApiParameter(
                'include_incomplete', bool, description='Include omitted plan details.',
            ),
            OpenApiParameter('location_id', int, description='Limit plans to this location.'),
            OpenApiParameter('field_id', int, description='Limit plans to this parcel.'),
            OpenApiParameter('bed_id', int, description='Limit plans to this bed.'),
            OpenApiParameter('start_date', date, description='First harvest day.'),
            OpenApiParameter('end_date', date, description='Last harvest day.'),
        ],
    )
    def get(self, request):
        active_project = get_active_project_or_400(request)
        year_param = request.query_params.get('year')
        try:
            iso_year = int(year_param) if year_param else date.today().year
        except ValueError:
            return api_error_response(code='invalid_year', detail='Invalid year parameter.', status_code=status.HTTP_400_BAD_REQUEST)

        if iso_year < 1 or iso_year > 9999:
            return api_error_response(code='year_out_of_range', detail='Year out of supported range.', status_code=status.HTTP_400_BAD_REQUEST)

        language_code = resolve_request_language(request)
        season_id = resolve_season_id_from_request(request)
        season = (
            Season.objects.filter(pk=season_id, project=active_project).first()
            if season_id is not None
            else None
        )
        query = YieldForecastQuerySerializer(data=request.query_params.dict())
        query.is_valid(raise_exception=True)
        filters = query.validated_data
        area_scope = GrowingAreaScope(**{
            name: filters.get(name) for name in ('location_id', 'field_id', 'bed_id')
        })
        date_range = (filters.get('start_date'), filters.get('end_date'))
        # Harvest dates define a season's forecast, including harvests from
        # older plans. An explicit year further limits the harvest interval.
        include_incomplete = request.query_params.get('include_incomplete') == 'true'
        forecast = build_yield_forecast(
            active_project, language_code,
            iso_year=None if season is not None and not year_param else iso_year,
            season=season, season_id=season_id, include_incomplete=include_incomplete,
            area=(
                ResolvedAreaScope.resolve(active_project, area_scope)
                if area_scope.has_area_filter else None
            ),
            date_range=date_range if any(date_range) else None,
        )
        if not include_incomplete:
            return Response(forecast['weeks'])
        return Response({**forecast, 'growing_areas': growing_area_filter_options(
            active_project, geometry_view_date(season),
        )})


class YieldComparisonView(generics.GenericAPIView):
    """Read comparable yields and recorded observations across a project's seasons."""

    @extend_schema(
        description=(
            'List crops with planting plans or harvest records. With crop_id, compare that crop '
            'across the active project’s non-deleted season periods. Supply season_window '
            'to compare a filtered set of crops, growing areas and seasons.'
        ),
        parameters=[
            OpenApiParameter('crop_id', int, many=True, description='Crop IDs to compare.'),
            OpenApiParameter('season_window', str, enum=['3', '5', 'all']),
            OpenApiParameter('location_id', int),
            OpenApiParameter('field_id', int),
            OpenApiParameter('bed_id', int),
            OpenApiParameter('variety_id', int),
            OpenApiParameter('filters', bool, description='Return comparison filter choices.'),
        ],
    )
    def get(self, request):
        project = get_active_project_or_400(request)
        language = resolve_request_language(request)
        params = request.query_params
        if params.get('filters') == 'true':
            return Response(comparison_filter_options(project, language))
        if 'season_window' in params:
            query = YieldComparisonQuerySerializer(data={
                **params.dict(), 'crop_ids': params.getlist('crop_id'),
            })
            query.is_valid(raise_exception=True)
            filters = query.validated_data.copy()
            limit = filters.pop('season_window')
            crop_ids = tuple(filters.pop('crop_ids'))
            return Response(build_yield_comparison(project, YieldComparisonScope(
                crop_ids=crop_ids, season_limit=None if limit == 'all' else int(limit), **filters,
            ), language))
        if 'crop_id' not in params:
            return Response({'crops': comparison_crops(project, language)})
        crop_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1).run_validation(
            params['crop_id'],
        )
        crop = get_object_or_404(Crop.all_objects, project=project, pk=crop_id)
        return Response(build_yield_comparison(
            project, YieldComparisonScope(crop_ids=(crop.pk,)), language, crop=crop,
        ))


_ROTATION_CHECK_PARAMETERS = [
    OpenApiParameter('crop_id', int, required=True, description='Crop of the plan.'),
    OpenApiParameter(
        'planting_date', OpenApiTypes.DATE, required=True,
        description='Planned planting date in the bed.',
    ),
    OpenApiParameter(
        'end_date', OpenApiTypes.DATE,
        description=(
            "Harvest end; estimated from the crop's growth and harvest duration when omitted."
        ),
    ),
    OpenApiParameter(
        'clearing_date', OpenApiTypes.DATE, description='Removal date of a perennial planting.',
    ),
    OpenApiParameter(
        'planning_type', str, enum=list(PLANNING_TYPES),
        description=(
            "Planning type of the plan being edited; defaults to the saved plan's type, "
            "else the crop's default planning type."
        ),
    ),
    OpenApiParameter(
        'area_sqm', OpenApiTypes.DECIMAL, description='Area of the plan in m².',
    ),
    OpenApiParameter(
        'cultivation_type', str,
        enum=['direct_sowing', 'pre_cultivation', 'purchased_transplant'],
        description='Defaults to how the crop is usually grown.',
    ),
    OpenApiParameter(
        'exclude_plan_id', int,
        description='A saved plan of the project that does not count against itself.',
    ),
    OpenApiParameter(
        'growing_method_id', int,
        description=(
            "Growing method of the plan; its durations replace the crop's in the estimated "
            "period. Empty for none; omitted, an edited plan of the same crop keeps its own."
        ),
    ),
]


@extend_schema_view(
    list=extend_schema(parameters=[
        SEASON_HEADER_PARAMETER,
        OpenApiParameter('bed', int, description='Limit plans to this bed.'),
        OpenApiParameter('field', int, description='Limit plans to this field.'),
        OpenApiParameter(
            'location', int, description='Limit plans assigned to beds at this location.',
        ),
        OpenApiParameter(
            'individual_location', int,
            description='Limit to individual plant plans at this location.',
        ),
        OpenApiParameter(
            'growing_area_hierarchy', bool,
            description='Summarize crop plans assigned to an area in the selected season.',
        ),
        COMPACT_PARAMETER,
    ]),
    retrieve=extend_schema(parameters=[SEASON_HEADER_PARAMETER, OpenApiParameter(
        'across_seasons', bool,
        description='Read a plan in any non-deleted season of the active project.',
    )]),
    bed_suggestions=extend_schema(
        description=(
            'Every bed of the project for a crop and period, ranked by crop rotation fit, with '
            'its free area in the period. With area_sqm, beds that cannot hold the plan are '
            'flagged has_enough_area: false and listed last.'
        ),
        parameters=_ROTATION_CHECK_PARAMETERS,
        responses={
            200: BedSuggestionsSerializer, 400: ApiErrorSerializer, 404: ApiErrorSerializer,
        },
    ),
    rotation_check=extend_schema(
        description=(
            'Crop rotation, companion planting and site findings for a crop on a bed in a '
            'period, as the planting-plan dialog shows them. Findings never block saving.'
        ),
        parameters=[
            OpenApiParameter('bed_id', int, required=True, description='Bed to check.'),
            *_ROTATION_CHECK_PARAMETERS,
        ],
        responses={
            200: RotationCheckSerializer, 400: ApiErrorSerializer, 404: ApiErrorSerializer,
        },
    ),
    timing_window_check=extend_schema(
        description=(
            "Whether a planting date fits the crop's timing windows (sowing, planting), and "
            'germination hints. Findings never block saving.'
        ),
        parameters=[
            OpenApiParameter('crop_id', int, required=True, description='Crop of the plan.'),
            OpenApiParameter(
                'planting_date', OpenApiTypes.DATE, required=True,
                description='Planned planting date in the bed.',
            ),
            OpenApiParameter(
                'cultivation_type', str,
                enum=['direct_sowing', 'pre_cultivation', 'purchased_transplant'],
                description='Defaults to how the crop is usually grown.',
            ),
            OpenApiParameter(
                'bed_id', int,
                description=(
                    "Bed of the plan; its parcel's growing environment selects the windows."
                ),
            ),
            OpenApiParameter(
                'parcel_id', int, description='Parcel of the plan when it has no bed.',
            ),
            OpenApiParameter(
                'growing_method_id', int,
                description=(
                    "Growing method of the plan (one the crop offers); its windows and "
                    "propagation duration replace the crop's. Omitted: the crop's own."
                ),
            ),
            OpenApiParameter(
                'planned_sowing_date', OpenApiTypes.DATE,
                description='Planned sowing date of own propagation.',
            ),
            OpenApiParameter(
                'planned_propagation_start_date', OpenApiTypes.DATE,
                description='Planned start of own propagation.',
            ),
        ],
        responses={
            200: TimingWindowCheckSerializer, 400: ApiErrorSerializer, 404: ApiErrorSerializer,
        },
    ),
    partial_update=extend_schema(
        description=(
            'Change a planned planting plan: bed, planting date, planned harvest dates, '
            'cultivation type, growing method, area and notes. Send expected_updated_at (the '
            'plan\'s updated_at '
            'as last read); any other field is refused, not ignored. The bed\'s free area is '
            'always checked; crop rotation, companion and timing-window findings are returned '
            'with the plan and never block. A plan with a crop layout in a bed can only change '
            'its bed (and notes); the layout moves along if it fits and is free there. Other '
            'changes of such plans, and plans with recorded work or individual plants, are '
            'made in the app. The change is one entry in the project history that can be '
            'undone in the app.'
        ),
        parameters=[SEASON_HEADER_PARAMETER],
        request=PlantingPlanCredentialUpdateSerializer,
        responses={
            200: PlantingPlanSerializer,
            400: OpenApiResponse(
                ApiErrorSerializer,
                description=(
                    '`field_not_allowed`, `actual_dates_not_allowed`, '
                    '`rotation_conflict_accepted_not_allowed` (with `fields`), or a field '
                    'validation error such as a bed of another project.'
                ),
            ),
            404: ApiErrorSerializer,
            409: OpenApiResponse(
                ApiErrorSerializer,
                description=(
                    '`planting_plan_changed`: the plan changed since it was read; nothing was '
                    'saved and `current` holds its state. `bed_capacity_exceeded` (with '
                    '`capacity`): the plan does not fit the bed. '
                    '`planting_plan_changed_in_app_only` (with `reason`) and '
                    '`area_follows_rows`: change it in the app. `layout_allocation_busy`: '
                    'another change is being saved; retry.'
                ),
            ),
        },
    ),
)
class PlantingPlanViewSet(
    SaveValidationMixin, ProjectScopedMixin, ProjectRevisionMixin,
    viewsets.ModelViewSet,
):
    """ViewSet for PlantingPlan model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for planting plans. The harvest_date is automatically calculated
    on creation and update based on the crop's growth_duration_days.
    
    Attributes:
        queryset: All PlantingPlan objects ordered by planting_date (descending)
        serializer_class: PlantingPlanSerializer for serialization
    """

    # API tokens read plans and run the planning dialog's read-only checks
    # (#2695). They create plans through the planting-plan import endpoints
    # (farm/planning/import_views.py) and change planned plans through
    # partial_update, both under the token contract
    # (farm/planning/credential_updates.py); create, PUT, delete and every
    # layout or recorded-work action stay session-only.
    api_token_actions = {
        'list', 'retrieve', 'partial_update',
        'bed_suggestions', 'rotation_check', 'timing_window_check',
    }
    save_resource = 'plan'
    include_field_errors = True
    queryset = (
        PlantingPlan.objects
        .select_related(
            'crop', 'crop__crop_species', 'crop__project', 'growing_method',
            'bed__field__location', 'parcel__location', 'site',
            'created_by', 'updated_by',
            'rotation_conflict_accepted_by', 'season',
        )
        .prefetch_related('crop__crop_species__translations')
        .annotate(note_attachment_count=Count('attachments'))
        .order_by('-planting_date')
    )
    serializer_class = PlantingPlanSerializer
    graphical_placement_actions = {
        'individual_placement', 'graphic_placement', 'graphic_move', 'graphic_translation',
        'individual_removal',
    }

    def annotate_validation_response(
        self, response: Response, exc: serializers.ValidationError,
        serializer: serializers.Field | None,
    ) -> None:
        if self.action == 'harvest_actual_dates':
            # Not a plan save route with operator diagnostics, but it names the same codes (#3205).
            with_field_errors(response, exc, serializer)
            return
        super().annotate_validation_response(response, exc, serializer)

    @extend_schema(
        parameters=[OpenApiParameter('crop', int, required=True)],
        responses=PreviousRowSettingsSerializer(many=True),
    )
    @action(detail=False, methods=['get'], url_path='row-settings')
    def row_settings(self, request):
        """Previous row settings for this project crop across seasons."""
        crop_id = serializers.IntegerField(min_value=1).run_validation(
            request.query_params.get('crop'),
        )
        sources = (
            PlantingPlan.objects.filter(
                project=request.active_project, crop_id=crop_id,
                crop__project=request.active_project,
                season__deleted_at__isnull=True, row_count__gt=0, row_length_m__gt=0,
            ).exclude(PlantingPlan.individual_placements())
            .exclude(layout__has_key='angle_deg')
            .filter(~Q(layout__has_key='procedural') | Q(layout__procedural=False))
            .order_by(F('planting_date').desc(nulls_last=True), '-created_at', '-pk')
            .annotate(direction=KeyTextTransform('direction', 'layout'))
            .values(*PreviousRowSettingsSerializer.Meta.fields)
        )
        page = self.paginate_queryset(sources)
        return self.get_paginated_response(PreviousRowSettingsSerializer(page, many=True).data)

    def _is_individual_hierarchy_read(self) -> bool:
        return self.action == 'list' and self.request.query_params.get('individual_only') == 'true'

    def _is_growing_area_hierarchy_read(self) -> bool:
        return (
            self.action == 'list'
            and self.request.query_params.get('growing_area_hierarchy') == 'true'
        )

    def get_serializer_class(self):
        if self.action == 'retrieve':
            return PlantingPlanDetailSerializer
        if self._is_individual_hierarchy_read():
            return IndividualPlantHierarchySerializer
        if self._is_growing_area_hierarchy_read():
            return GrowingAreaPlanHierarchySerializer
        if is_compact_list_request(self.request, self.action):
            return CompactPlantingPlanSerializer
        return super().get_serializer_class()

    def get_serializer_context(self):
        context = super().get_serializer_context()
        season = getattr(self, '_harvest_season', None)
        if self.action in {'create', 'update', 'partial_update'}:
            season_id = resolve_season_id_from_request(self.request)
            if season_id is not None:
                season = Season.objects.filter(
                    pk=season_id, project=self.request.active_project,
                ).first()
        context['harvest_season'] = season
        context['harvest_overlaps_for_bed'] = (
            self.action in {'retrieve', 'create', 'update', 'partial_update'}
            or (self.action == 'list' and self.request.query_params.get('bed') is not None)
        )
        return context

    def _filter_by_season_scope(
        self,
        queryset: QuerySet[PlantingPlan],
        season_id: int | None,
        across_seasons: bool,
        *,
        record_season: Season | None = None,
    ) -> QuerySet[PlantingPlan]:
        if season_id is None:
            return queryset.filter(season__deleted_at__isnull=True) if across_seasons else queryset
        if self.action in {'list', 'retrieve'} | self.graphical_placement_actions:
            return self._read_season_plans(
                queryset, season_id, across_seasons, record_season=record_season,
            )
        if self.action == 'partial_update' and self._is_later_season_documentation_request():
            return self._documentation_season_plans(queryset, season_id)
        return queryset.filter(season_id=season_id)

    def get_queryset(self):
        queryset = super().get_queryset()
        season_id = resolve_season_id_from_request(self.request)
        across_seasons = (
            self.action == 'retrieve' and self.request.query_params.get('across_seasons') == 'true'
        )
        record_season = resolve_record_season(self.request) if across_seasons else None
        season_id = record_season.pk if record_season is not None else season_id
        queryset = self._filter_by_season_scope(
            queryset, season_id, across_seasons, record_season=record_season,
        )
        individual_hierarchy = self._is_individual_hierarchy_read()
        if not individual_hierarchy and self._is_growing_area_hierarchy_read():
            return self._growing_area_hierarchy_queryset(queryset, season_id)
        if self.action in self.graphical_placement_actions or individual_hierarchy:
            if season_id is None:
                return queryset.none()
            queryset = queryset.filter(PlantingPlan.individual_placements())
        if self.action == 'list':
            queryset = self._filter_by_growing_area(queryset)
        if (self.action in {'list', 'retrieve'} | self.graphical_placement_actions
                and not individual_hierarchy):
            allocations = HarvestAllocation.objects.filter(
                project=self.request.active_project,
            ).select_related('harvest').only(
                'planting_plan_id', 'quantity', 'harvest__crop_id',
                'harvest__unit', 'harvest__grams_per_unit', 'harvest__date',
            )
            season = getattr(self, '_harvest_season', None)
            if season is not None:
                allocations = allocations.filter(
                    harvest__date__range=(season.start_date, season.end_date),
                )
            queryset = queryset.prefetch_related(Prefetch(
                'harvest_allocations', queryset=allocations, to_attr='visible_harvest_allocations',
            ))
            queryset = self._with_crop_loss_count(queryset, season)
        return queryset

    def _growing_area_hierarchy_queryset(
        self, queryset: QuerySet[PlantingPlan], season_id: int | None,
    ) -> QuerySet[PlantingPlan]:
        if season_id is None:
            return queryset.none()
        assigned = queryset.filter(
            PlantingPlan.assigned_growing_area(), crop__isnull=False,
        ).order_by('-planting_date', 'pk')
        return self._filter_by_growing_area(assigned)

    def _filter_by_growing_area(self, queryset: QuerySet[PlantingPlan]) -> QuerySet[PlantingPlan]:
        for name, lookup in (
            ('bed', 'bed_id'),
            ('field', 'bed__field_id'),
            ('location', 'bed__field__location_id'),
            ('individual_location', 'parcel__location_id'),
        ):
            value = self.request.query_params.get(name)
            if value is None:
                continue
            try:
                area_id = int(value)
            except ValueError:
                return queryset.none()
            area_filter = Q(**{lookup: area_id})
            if name == 'field':
                area_filter |= Q(parcel_id=area_id)
            if name == 'location':
                area_filter |= Q(site_id=area_id) | Q(direct_area=True, parcel__location_id=area_id)
            if name == 'individual_location':
                area_filter |= Q(individual_bed=True, bed__field__location_id=area_id)
                area_filter |= Q(site_id=area_id)
                area_filter &= PlantingPlan.individual_placements()
            queryset = queryset.filter(area_filter)
        return queryset

    def _with_crop_loss_count(
        self, queryset: QuerySet[PlantingPlan], season: Season | None,
    ) -> QuerySet[PlantingPlan]:
        losses = CropLoss.objects.filter(
            project=self.request.active_project, planting_plan_id=OuterRef('pk'),
        )
        if season is not None:
            losses = losses.filter(date__range=(season.start_date, season.end_date))
        counts = (
            losses.order_by().values('planting_plan_id').annotate(total=Count('pk')).values('total')
        )
        return queryset.annotate(crop_loss_count=Coalesce(Subquery(counts), 0))

    def _read_season_plans(
        self, queryset: QuerySet[PlantingPlan], season_id: int, across_seasons: bool,
        *, record_season: Season | None = None,
    ) -> QuerySet[PlantingPlan]:
        active_season = record_season or Season.objects.filter(
            pk=season_id, project=self.request.active_project,
        ).first()
        queryset = queryset.filter(season__deleted_at__isnull=True)
        if active_season is None:
            return queryset if across_seasons else queryset.none()
        self._harvest_season = active_season
        queryset = queryset.alias(occupied_until=PlantingPlan.occupancy_end_expression())
        assigned = PlantingPlan.assigned_growing_area()
        bounds = (active_season.start_date, active_season.end_date)
        recorded_harvest_overlap = assigned & Q(
            operational_start_date__lte=active_season.end_date,
        ) & (
            Q(actual_harvest_start_date__range=bounds) | Q(recorded_harvest_end_date__range=bounds)
            | Q(actual_harvest_start_date__lt=active_season.start_date,
                recorded_harvest_end_date__gt=active_season.end_date)
        )
        project_id = self.request.active_project.pk
        candidates = PlantingPlan.objects.filter(
            project_id=project_id, season__deleted_at__isnull=True,
        ).exclude(season_id=season_id)
        carries = carried_into_season(active_season) | recorded_harvest_overlap
        if self.action in {'list', 'retrieve'} | self.graphical_placement_actions:
            after_occupancy = candidates.alias(
                occupied_until=PlantingPlan.occupancy_end_expression(),
            ).exclude(carries)
            carries |= Q(pk__in=recorded_harvest_plan_ids(after_occupancy, active_season))
        carried_over = carries & ~Q(season_id=season_id)
        continuing_perennial = continuing_perennial_in_season_q(active_season)
        if not across_seasons:
            queryset = queryset.filter(Q(season_id=season_id) | carried_over)
        return queryset.annotate(
            carried_over=Case(
                When(carried_over, then=Value(True)),
                default=Value(False),
                output_field=BooleanField(),
            ),
            can_edit_documentation=Case(
                When(Q(season_id=season_id) | continuing_perennial, then=Value(True)),
                default=Value(False),
                output_field=BooleanField(),
            ),
        )

    def _is_later_season_documentation_request(self) -> bool:
        """True when a session PATCH only writes ``notes`` (plus optional matching ``project``)."""
        if self.action != 'partial_update' or get_request_api_token(self.request) is not None:
            return False
        data = self.request.data
        if not isinstance(data, Mapping) or 'notes' not in data:
            return False
        if hasattr(data, 'getlist') and len(data.getlist('notes')) != 1:
            return False
        extra_keys = set(data.keys()) - {'notes'}
        if not extra_keys:
            return True
        if extra_keys != {'project'}:
            return False
        active_project = getattr(self.request, 'active_project', None)
        if active_project is None:
            return False
        if hasattr(data, 'getlist'):
            project_values = data.getlist('project')
            if len(project_values) != 1:
                return False
            raw_project = project_values[0]
        else:
            raw_project = data.get('project')
        if isinstance(raw_project, bool) or raw_project is None:
            return False
        return str(raw_project) == str(active_project.pk)

    def _documentation_season_plans(
        self, queryset: QuerySet[PlantingPlan], season_id: int,
    ) -> QuerySet[PlantingPlan]:
        active_season = Season.objects.filter(
            pk=season_id, project=self.request.active_project, deleted_at__isnull=True,
        ).first()
        if active_season is None:
            return queryset.none()
        continuing_perennial = continuing_perennial_in_season_q(active_season)
        return queryset.alias(
            occupied_until=PlantingPlan.occupancy_end_expression(),
        ).filter(
            Q(season_id=season_id) | continuing_perennial,
        ).annotate(
            carried_over=Case(
                When(~Q(season_id=season_id), then=Value(True)),
                default=Value(False),
                output_field=BooleanField(),
            ),
            can_edit_documentation=Value(True, output_field=BooleanField()),
        )

    def _create_with_batch(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        self._created_layout_batch = None
        response = super().create(request, *args, **kwargs)
        batch = self._created_layout_batch
        if batch is not None:
            response.data['undo_batch_id'] = batch
        return response

    def _commit_idempotent_layout(
        self, serializer: PlantingPlanSerializer, request_id: Any, request_hash: str,
    ) -> Response:
        self._created_layout_batch = None
        self._create_request_id = request_id
        self._create_request_hash = request_hash
        try:
            self.perform_create(serializer)
        finally:
            self._create_request_id = None
            self._create_request_hash = None
        headers = self.get_success_headers(serializer.data)
        payload = dict(serializer.data)
        if self._created_layout_batch is not None:
            payload['undo_batch_id'] = self._created_layout_batch
        return Response(payload, status=status.HTTP_201_CREATED, headers=headers)

    def _create_idempotent_layout(
        self, request: Request, *args: Any, **kwargs: Any,
    ) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        layout = serializer.validated_data.get('layout') or {}
        if not layout.get('procedural'):
            raise serializers.ValidationError({
                'request_id': ['Idempotent request_id is only supported for drawn layouts.'],
            })
        request_id = serializers.UUIDField().run_validation(request.data['request_id'])
        season = serializer.validated_data.get('season')
        season_id = season.pk if season is not None else resolve_season_id_from_request(request)
        try:
            request_hash = layout_creation_request_hash(dict(request.data), season_id=season_id)
        except (TypeError, ValueError) as exc:
            raise serializers.ValidationError({
                'request_id': ['Request payload must be JSON-serializable.'],
            }) from exc
        with transaction.atomic():
            lock_crop_layout_project(request.active_project.pk)
            replayed = replay_crop_layout_creation(
                request.active_project, request.user.pk, request_id, request_hash,
            )
            if replayed is not None:
                plan, batch_id = replayed
                payload = dict(self.get_serializer(plan).data)
                payload['undo_batch_id'] = batch_id
                return Response(payload, status=status.HTTP_200_OK)
            return self._commit_idempotent_layout(serializer, request_id, request_hash)

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        if isinstance(request.data, dict) and request.data.get('request_id') is not None:
            return self._create_idempotent_layout(request, *args, **kwargs)
        return self._create_with_batch(request, *args, **kwargs)

    @transaction.atomic
    def perform_create(self, serializer: PlantingPlanSerializer) -> None:
        data = serializer.validated_data
        serializer.check_layout_occupancy(self.request.active_project)
        if data.get('direct_area') and data.get('layout'):
            pin_direct_layout_frame(
                self.request.active_project, data.get('parcel') or data['site'],
                serializer.layout_scene, user_name=_current_actor_label(self.request),
            )
        direct_parent = None if data.get('direct_area') else data.get('parcel') or data.get('site')
        parent = data.get('bed') if data.get('individual_bed') else direct_parent
        if parent is not None:
            lock_and_check_individual_crop(data['crop'])
            check_placement_on_current_parent(parent, data.get('individual_positions', []))
        current_user = self.request.user if self.request.user.is_authenticated else None
        extra_fields = {}
        if 'season' not in serializer.validated_data:
            season_id = resolve_season_id_from_request(self.request)
            if season_id is not None:
                extra_fields['season_id'] = season_id
        instance = serializer.save(
            created_by=current_user,
            updated_by=current_user,
            project=self.request.active_project,
            **extra_fields,
        )
        if instance.layout.get('procedural'):
            self._created_layout_batch = record_crop_layout_creation(
                self,
                instance,
                serializer.layout_scene,
                request_id=getattr(self, '_create_request_id', None),
                request_hash=getattr(self, '_create_request_hash', None),
            )
        else:
            generate_plan_tasks(instance)
            self.record_revision(instance, EntityRevision.ACTION_CREATED)

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        placement_fields = {
            'individual_positions', 'bed', 'crop', *LAYOUT_FIELDS,
            'planned_harvest_start_date', 'planned_harvest_end_date',
        }
        if isinstance(request.data, dict) and request.data.keys() & placement_fields:
            lock_crop_layout_project(request.active_project.pk)
        # Serialize ordinary edits with amendments to the same plan's forecast.
        self._lock_plan()
        return super().update(request, *args, **kwargs)

    def partial_update(self, request, *args, **kwargs):
        if get_request_api_token(request) is None:
            return super().partial_update(request, *args, **kwargs)
        return self._credential_partial_update(request, *args, **kwargs)

    def handle_exception(self, exc):
        # The project lock is taken for every write; a token gets the retryable
        # conflict when another change holds it, as on the import apply (#2695).
        if type(exc) is GeneralCropIdentityConflict and get_request_api_token(self.request):
            exc = CropLayoutAllocationBusy()
        return super().handle_exception(exc)

    @transaction.atomic
    def _credential_partial_update(self, request: Request, *args, **kwargs) -> Response:
        """Change a planned plan under the token contract, as one undoable history entry."""
        refusal = refused_fields_response(request.data)
        if refusal is not None:
            return refusal
        payload = PlantingPlanCredentialUpdateSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        changes = payload.validated_data
        self._lock_plan()
        plan = self.get_object()
        if plan.season_id is not None and plan.season.deleted_at is not None:
            raise Http404
        refusal = plan_refusal_response(plan, changes)
        if refusal is not None:
            return refusal
        if plan.updated_at != changes['expected_updated_at']:
            return stale_plan_response(self.get_serializer(plan).data)
        responses: list[Response] = []

        def run() -> dict[str, Any]:
            responses.append(self.update(request, *args, partial=True, **kwargs))
            if changes.keys() & ALLOCATION_FIELDS:
                ensure_saved_plan_fits(plan.pk)
            return {
                'source': PLANTING_PLAN_UPDATE_SOURCE, 'updated_count': 1,
                'planting_plan_id': plan.pk,
            }

        origin = request_history_origin(request)
        try:
            execute_import_request(
                request.active_project,
                request_id=uuid4(),
                actor_id=request.user.pk,
                actor_label=_current_actor_label(request),
                phase=None,
                run=run,
                request_fingerprint=f'{PLANTING_PLAN_UPDATE_SOURCE}:{plan.pk}',
                context={'origin': origin} if origin else None,
            )
        except PlannedBedCapacityConflict as exc:
            return capacity_conflict_response(exc)
        except PlacementMoveRefused as exc:
            return placement_move_refusal_response(exc.detail)
        return responses[0]

    @extend_schema(request=PlantingPlanSerializer, responses=BedChangeCheckSerializer)
    @action(detail=True, methods=['post'], url_path='bed-change-check')
    @transaction.atomic
    def bed_change_check(self, request: Request, pk: str | None = None) -> Response:
        """Dry run of a bed change: can the plan's crop layout move along (#3505)?

        Takes the values about to be saved and writes nothing.
        """
        serializer = self.get_serializer(self.get_object(), data=request.data, partial=True)
        try:
            serializer.is_valid(raise_exception=True)
        except PlacementMoveRefused as exc:
            return Response({'code': str(exc.detail['code'])})
        return Response({'code': None})

    @extend_schema(request=CropLayoutMoveSerializer, responses=CropLayoutMoveReceiptSerializer)
    @action(detail=False, methods=['post'], url_path='layout-move')
    def layout_move(self, request) -> Response:
        """Move selected layouts with checked plan versions and bed assignment."""
        payload = CropLayoutMoveSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        batch, plans = move_crop_layouts(
            request.active_project, resolve_season_id_from_request(request), payload.validated_data,
            user=request.user, actor_label=_current_actor_label(request),
        )
        return Response({
            'batch_id': batch.pk,
            'members': [
                {'id': plan.pk, 'bed': plan.bed_id, 'layout': plan.layout,
                 'updated_at': plan.updated_at}
                for plan in plans
            ],
        })

    @extend_schema(request=CropLayoutPlacementSerializer)
    @action(detail=True, methods=['post'], url_path='layout-placement')
    @transaction.atomic
    def layout_placement(self, request: Request, pk: str | None = None) -> Response:
        """Preview and change the footprint of this exact existing plan (#1582)."""
        payload = CropLayoutPlacementSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        lock_crop_layout_project(request.active_project.pk)
        self._lock_plan()
        plan = self.get_object()
        expected = data['expected_updated_at']
        token = read_layout_confirmation(data.get('confirmation_token'))
        stale = plan.updated_at != expected
        if stale and token is None:
            return self._stale_layout_placement(plan, expected)
        proposal = self._validated_layout_placement(plan, data)
        if isinstance(proposal, Response):
            return proposal
        serializer, values = proposal
        proposed = copy(plan)
        for name, value in values.items():
            setattr(proposed, name, value)
        before = serializer.crop_layout_allocation(plan)
        after = serializer.crop_layout_allocation(proposed)
        consequences = assess_crop_layout(plan, proposed, before, after)
        if stale and not consequences.same_proposal(token, expected):
            return self._stale_layout_placement(plan, expected)
        if consequences.conflict:
            return api_error_response(
                code='layout_allocation_conflict',
                detail='A recorded quantity exceeds the proposed allocation.',
                status_code=status.HTTP_409_CONFLICT,
                record=consequences.conflict,
            )
        preview = {
            'before': CropLayoutAllocationSerializer(before).data,
            'after': CropLayoutAllocationSerializer(after).data,
            'expected_updated_at': plan.updated_at.isoformat(),
            **consequences.preview(),
        }
        if 'confirmed_allocation' not in data:
            return Response(preview)
        if stale or (
            (consequences.has_recorded_work or 'confirmation_token' in data)
            and not consequences.accepts(token)
        ):
            return api_error_response(
                code='layout_work_changed',
                detail='Review the current allocation and recorded work before confirming.',
                status_code=status.HTTP_409_CONFLICT,
                preview=preview,
            )
        if after != data['confirmed_allocation']:
            return api_error_response(
                code='layout_preview_stale',
                detail='The allocation changed. Reload it and review the placement.',
                status_code=status.HTTP_409_CONFLICT,
            )
        batch_id = commit_crop_layout(
            self, plan, proposed, values,
            # Removing a placement is redoable like Graphic group removal (#2303).
            allow_redo=bool(plan.bed_id) or plan.direct_area
            or bool((plan.layout or proposed.layout).get('procedural')),
            graphic_scene=serializer.layout_scene,
        ) if values else None
        return Response({**self.get_serializer(proposed).data, 'undo_batch_id': batch_id})

    def _validated_layout_placement(
        self, plan: PlantingPlan, data: dict[str, Any], layout_input: Any = ...,
    ) -> tuple[PlantingPlanSerializer, dict[str, Any]] | Response:
        if plan.bed_id:
            plan.bed = Bed.objects.select_for_update().get(pk=plan.bed_id)
        options = {name: data[name] for name in (*SPACING_FIELDS, 'graphic_scene') if name in data}
        if layout_input is ...:
            layout_input = self.request.data['layout']
        payload = {'layout': layout_input, **options}
        previous = plan.layout or {}
        to_area = (
            plan.bed_id and not plan.is_individual and previous.get('kind') == 'rows'
            and not previous.get('procedural') and 'angle_deg' not in previous
            and data['layout'] is not None and data['layout']['kind'] == 'area'
            and not data['layout'].get('procedural')
        )
        if to_area:
            # Only this checked placement endpoint clears the row prescription. The
            # consequence preview, revision check and undo batch below apply together.
            payload['row_count'] = None
        serializer = self.get_serializer(plan, data=payload, partial=True)
        season_id = resolve_season_id_from_request(self.request)
        if not serializer.get_layout_location_id(plan) or plan.season_id != season_id:
            return api_error_response(
                code='layout_placement_unavailable',
                detail='This plan cannot be placed in Graphic.',
                status_code=status.HTTP_409_CONFLICT,
            )
        layout = data['layout']
        if layout is None and not plan.layout:
            raise serializers.ValidationError({'layout': 'This plan has no graphical placement.'})
        if layout is None and plan.direct_area:
            if issue := direct_layout_geometry_issue(plan, data.get('graphic_scene')):
                return api_error_response(
                    code=issue,
                    detail='Review the current growing areas before removing this placement.',
                    status_code=status.HTTP_409_CONFLICT,
                )
        if layout is not None and layout['kind'] != ('rows' if plan.row_count else 'area'):
            enables_procedural_rows = (
                previous.get('kind') == 'area' and previous.get('procedural')
                and layout['kind'] == 'rows' and layout.get('procedural')
            )
            enables_bed_rows = (plan.bed_id and not plan.is_individual and not plan.row_count
                                and layout['kind'] == 'rows' and not previous.get('procedural'))
            if not (enables_procedural_rows or enables_bed_rows or to_area):
                raise serializers.ValidationError({
                    'layout': 'Place the existing area or rows representation.',
                })
        serializer.is_valid(raise_exception=True)
        values = {
            name: value for name, value in serializer.validated_data.items()
            if name in LAYOUT_FIELDS and value != getattr(plan, name)
        }
        serializer.check_layout_occupancy(self.request.active_project, locked_bed=plan.bed)
        return serializer, values

    def _stale_layout_placement(self, plan: PlantingPlan, expected: datetime) -> Response:
        return api_error_response(
            code='layout_preview_stale',
            detail='The plan changed. Reload it and review the placement.',
            status_code=status.HTTP_409_CONFLICT,
            conflict=GraphicConflict.from_updated_record('crop_layout', plan, expected)
            .payload(self.request),
        )

    @extend_schema(request=CropLayoutConversionSerializer)
    @action(detail=True, methods=['post'], url_path='layout-conversion')
    @transaction.atomic
    def layout_conversion(self, request, pk: str | None = None) -> Response:
        payload = CropLayoutConversionSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        lock_crop_layout_project(request.active_project.pk)
        self._lock_plan()
        plan = self.get_object()
        if not plan.season_id or plan.season_id != resolve_season_id_from_request(request):
            raise ConversionConflict('changed')
        return Response(convert_crop_layout(self, plan, payload.validated_data))

    @action(detail=True, methods=['patch'], url_path='individual-placement')
    @transaction.atomic
    def individual_placement(self, request, pk: str | None = None) -> Response:
        """Edit geometry on an individual plan visible in the selected season."""
        lock_crop_project(request.active_project.pk)
        self._lock_plan()
        plan = self.get_object()
        fields = {'individual_positions', 'estimated_canopy_diameter_m', 'individual_count'}
        if not isinstance(request.data, dict) or (
            not request.data.keys() & fields
            or request.data.keys() - fields - {'placement_updated_at'}
        ):
            raise serializers.ValidationError(
                'Only individual placement fields can be edited here.',
            )
        raw_positions = request.data.get('individual_positions')
        if isinstance(raw_positions, list) and len(raw_positions) > MAX_INDIVIDUAL_POSITIONS:
            return api_error_response(
                code='individual_position_limit',
                detail=f'At most {MAX_INDIVIDUAL_POSITIONS} plant positions per planting plan.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        serializer = self.get_serializer(plan, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)
        return Response(serializer.data)

    @extend_schema(request=GraphicPlacementRequestSerializer)
    @action(detail=False, methods=['post'], url_path='graphic-placement')
    @transaction.atomic
    def graphic_placement(self, request) -> Response:
        """Place a batch of stems together and group them by their real parents."""
        raw_points = request.data.get('points') if isinstance(request.data, dict) else None
        if isinstance(raw_points, list) and len(raw_points) > MAX_INDIVIDUAL_POSITIONS:
            return api_error_response(
                code='individual_position_limit',
                detail=f'At most {MAX_INDIVIDUAL_POSITIONS} plant positions per planting plan.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        payload = GraphicPlacementRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        source_id = data.get('plan')
        source = None
        if source_id is not None:
            lock_crop_project(request.active_project.pk)
            self._lock_plan(source_id)
            source = get_object_or_404(self.get_queryset(), pk=source_id)
        plans, batch = save_graphic_placement(self, data, source)
        return Response({
            'plans': self.get_serializer(plans, many=True).data, **move_response(batch),
        })

    @extend_schema(request=GraphicPlacementRequestSerializer)
    @action(detail=False, methods=['post'], url_path='graphic-placement-preview')
    @transaction.atomic
    def graphic_placement_preview(self, request) -> Response:
        """Show compatible plans for each actual parent before a free-placement save."""
        payload = GraphicPlacementRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        return Response({'groups': preview_graphic_placement(self, payload.validated_data)})

    @extend_schema(request=GraphicMoveRequestSerializer)
    @action(detail=True, methods=['post'], url_path='graphic-move')
    @transaction.atomic
    def graphic_move(self, request, pk: str | None = None) -> Response:
        """Move a saved stem, preserving its ID if the move changes its parent."""
        payload = GraphicMoveRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        lock_crop_project(request.active_project.pk)
        self._lock_plan()
        plans, batch = move_graphic_stem(self, self.get_object(), payload.validated_data)
        return Response({
            'plans': self.get_serializer(plans, many=True).data, **move_response(batch),
        })

    @extend_schema(request=IndividualTranslationSerializer)
    @action(detail=True, methods=['post'], url_path='graphic-translation')
    @transaction.atomic
    def graphic_translation(self, request, pk: str | None = None) -> Response:
        payload = IndividualTranslationSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        project = request.active_project
        lock_crop_project(project.pk)
        self._lock_plan()
        plan = self.get_object()
        batch = translate_individual_stems(
            project, plan, payload.validated_data, user=request.user,
            actor_label=_current_actor_label(request),
        )
        return Response({
            'plan': self.get_serializer(plan).data, 'batch_id': batch.pk if batch else None,
        })

    @extend_schema(request=GraphicGroupSerializer)
    @action(detail=False, methods=['post'], url_path='graphic-group')
    def graphic_group(self, request) -> Response:
        """Move or remove a mixed or cross-parent selection in one checked step (#2152)."""
        raw_ops = request.data.get('operations') if isinstance(request.data, dict) else None
        if isinstance(raw_ops, list) and len(raw_ops) > MAX_GROUP_OPERATIONS:
            return api_error_response(
                code='graphic_group_limit',
                detail=f'At most {MAX_GROUP_OPERATIONS} group operations can be run at once.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        payload = GraphicGroupSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        batch, plan_ids, reassignment = commit_graphic_group(
            self, payload.validated_data['operations'], resolve_season_id_from_request(request),
            _current_actor_label(request),
        )
        plans = list(self.get_queryset().filter(pk__in=plan_ids).order_by('pk'))
        return Response({
            'batch_id': batch.pk if batch else None,
            'plans': self.get_serializer(plans, many=True).data,
            'retired_plans': sorted(plan_ids - {plan.pk for plan in plans}),
            'reassignment': reassignment,
        })

    @extend_schema(request=IndividualRemovalRequestSerializer)
    @action(detail=False, methods=['post'], url_path='individual-removal')
    @transaction.atomic
    def individual_removal(self, request) -> Response:
        """Remove selected saved plants, or only their positions, across plans as one batch."""
        payload = IndividualRemovalRequestSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        batch = remove_individual_stems(self, payload.validated_data, self.get_queryset())
        plans = self.get_queryset().filter(pk__in=batch.context['plans']).order_by('pk')
        return Response({'batch_id': batch.pk, 'plans': self.get_serializer(plans, many=True).data})

    def _lock_plan(self, plan_id=None) -> PlantingPlan:
        return generics.get_object_or_404(
            PlantingPlan.objects.select_for_update().filter(project=self.request.active_project),
            pk=self.kwargs['pk'] if plan_id is None else plan_id,
        )

    @transaction.atomic
    def perform_update(self, serializer: PlantingPlanSerializer) -> None:
        data = serializer.validated_data
        plan = serializer.instance
        notes_only = serializer.is_notes_only_update(data)
        season_id = resolve_season_id_from_request(self.request)
        if (
            self.action in {'update', 'partial_update'}
            and season_id is not None
            and plan.season_id != season_id
            and not notes_only
        ):
            raise PermissionDenied('Only notes can be updated from a later season.')
        current_user = self.request.user if self.request.user.is_authenticated else None
        if notes_only:
            previous_snapshot = _serialize_instance(plan)
            instance = serializer.save(updated_by=current_user)
            self.record_revision(
                instance, EntityRevision.ACTION_UPDATED, previous_snapshot=previous_snapshot,
            )
            return
        if self.action in {'update', 'partial_update'}:
            self._require_checked_ordinary_layout(serializer)
        serializer.check_layout_occupancy(
            self.request.active_project, check_bed_area=self._requests_bed_area_check(),
        )
        if plan.direct_area and not plan.layout and data.get('layout'):
            pin_direct_layout_frame(
                self.request.active_project, plan.crop_layout_parent, serializer.layout_scene,
                user_name=_current_actor_label(self.request),
            )
        crop = data.get('crop')
        if plan.is_individual and crop is not None and crop.pk != plan.crop_id:
            lock_and_check_individual_crop(crop)
        if plan.is_individual and 'individual_positions' in data:
            check_placement_on_current_parent(plan.placement_parent, data['individual_positions'])
        previous_snapshot = _serialize_instance(serializer.instance)
        bed_change = self._bed_change_basis(plan, data)
        actual_dates_only = serializer.is_actual_date_update(serializer.validated_data)
        save_legacy_occurrence = actual_dates_only and self._apply_legacy_harvest_patch(serializer)
        instance = serializer.save(updated_by=current_user)
        if save_legacy_occurrence:
            instance.save(update_fields=['harvest_occurrence_actuals', 'updated_at'])
        if not actual_dates_only:
            synchronize_plan_tasks(instance)
        elif {'actual_sowing_date', 'actual_transplanting_date'} & serializer.validated_data.keys():
            synchronize_recurring_harvest_tasks(PlantingPlan.objects.filter(pk=instance.pk))
        self._record_plan_update(instance, previous_snapshot, bed_change)

    def _bed_change_basis(
        self, plan: PlantingPlan, data: dict[str, Any],
    ) -> tuple[dict, dict] | None:
        """The state to restore when a plan with a bed layout changes its bed (#3505).

        A token change is already one undoable entry of its own (#2695).
        """
        if (not plan.layout or plan.direct_area or data.get('bed', plan.bed) == plan.bed
                or get_request_api_token(self.request) is not None):
            return None
        return bed_change_history_basis(self.request.active_project, plan)

    def _record_plan_update(
        self, plan: PlantingPlan, previous_snapshot: dict[str, Any],
        bed_change: tuple[dict, dict] | None,
    ) -> None:
        if bed_change is None:
            self.record_revision(
                plan, EntityRevision.ACTION_UPDATED, previous_snapshot=previous_snapshot,
            )
            return
        record_bed_change(
            self.request.active_project, plan, bed_change,
            user=self.request.user, actor_label=_current_actor_label(self.request),
        )

    def _requests_bed_area_check(self) -> bool:
        """The Crop Calendar's moves ask for the bed's free area to be enforced (#1519).

        Token and MCP updates always enforce it (#2695).
        """
        if get_request_api_token(self.request) is not None:
            return True
        return self.request.query_params.get('check_bed_area') in {'1', 'true'}

    @staticmethod
    def _require_checked_ordinary_layout(serializer: PlantingPlanSerializer) -> None:
        plan = serializer.instance
        data = serializer.validated_data
        changes = {name: data[name] for name in LAYOUT_FIELDS if name in data
                   and data[name] != getattr(plan, name)}
        if not changes or not (plan.layout or changes.get('layout')):
            return
        proposed = copy(plan)
        for name, value in changes.items():
            setattr(proposed, name, value)
        consequences = assess_crop_layout(
            plan, proposed, serializer.crop_layout_allocation(plan),
            serializer.crop_layout_allocation(proposed),
        )
        if consequences.has_recorded_work or data.keys() & PlantingPlan.ACTUAL_DATE_FIELDS:
            error = APIException({
                'code': 'layout_confirmation_required',
                'detail': 'Review and confirm this correction in Graphic.',
            })
            error.status_code = status.HTTP_409_CONFLICT
            raise error

    def _apply_legacy_harvest_patch(self, serializer: PlantingPlanSerializer) -> bool:
        fields = serializer.validated_data
        plan = serializer.instance
        if not fields.keys() & set(HARVEST_DATE_FIELDS) or not plan.harvest_occurrence_actuals:
            return False
        schedule = recurring_harvest_schedule(plan, build_general_crop_index(plan.project_id))
        if schedule is None:
            detached = detach_stored_legacy_dates(plan)
            if detached:
                for field in HARVEST_DATE_FIELDS:
                    fields.setdefault(field, None)
            return detached
        try:
            return apply_legacy_harvest_patch(
                plan, schedule, serializer.context.get('harvest_season') or plan.season, fields,
            )
        except DjangoValidationError as error:
            raise serializers.ValidationError(get_error_detail(error)) from error

    @extend_schema(
        request=HarvestActualDateUpdateSerializer, responses=HarvestActualDateResultSerializer,
    )
    @action(detail=True, methods=['patch'], url_path='harvest-actual-dates')
    @transaction.atomic
    def harvest_actual_dates(self, request, pk=None):
        plan = self._lock_plan()
        self.check_object_permissions(request, plan)
        if plan.season_id is not None and plan.season.deleted_at is not None:
            raise Http404
        season = resolve_record_season(request)
        if season is None:
            season = get_object_or_404(
                Season, pk=resolve_season_id_from_request(request), project=request.active_project,
            )
        if season.deleted_at is not None:
            raise Http404
        crop_index = build_general_crop_index(plan.project_id)
        schedule = recurring_harvest_schedule(plan, crop_index)
        planned = plan.planned_harvest_dates(crop_index)
        occurrences = harvest_actual_occurrences(plan, season, schedule, planned)
        if not occurrences:
            raise Http404

        payload = HarvestActualDateUpdateSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        dates = dict(payload.validated_data)
        year = dates.pop('year')
        if year not in {occurrence['year'] for occurrence in occurrences}:
            raise serializers.ValidationError({
                'year': 'Select a harvest occurrence in this season.',
            })
        before = _serialize_instance(plan)
        try:
            fields = update_harvest_actuals(plan, schedule, year, dates)
        except DjangoValidationError as error:
            raise serializers.ValidationError(get_error_detail(error)) from error
        if fields:
            plan.updated_by = request.user
            plan.save(update_fields=(*fields, 'updated_by', 'updated_at'))
            self.record_revision(plan, EntityRevision.ACTION_UPDATED, previous_snapshot=before)
        return Response({
            'actual_harvest_start_date': plan.actual_harvest_start_date,
            'recorded_harvest_end_date': plan.recorded_harvest_end_date,
            'harvest_actual_occurrences': harvest_actual_occurrences(
                plan, season, schedule, planned,
            ),
            'seasonal_harvest': (
                seasonal_harvest_payload(plan, season, schedule) if schedule else None
            ),
        })

    @extend_schema(
        parameters=[SEASON_HEADER_PARAMETER, HarvestDateRangeSerializer],
        responses={200: {
            'type': 'object',
            'required': ['windows_by_plan', 'next_start_date'],
            'properties': {
                'next_start_date': {'type': ['string', 'null'], 'format': 'date'},
                'windows_by_plan': {
                    'type': 'object',
                    'additionalProperties': {
                        'type': 'array',
                        'items': {
                            'type': 'object',
                            'required': ['start_date', 'end_date', 'occurrence_start_date'],
                            'properties': {
                                'start_date': {'type': 'string', 'format': 'date'},
                                'end_date': {'type': 'string', 'format': 'date'},
                                'occurrence_start_date': {'type': 'string', 'format': 'date'},
                            },
                        },
                    },
                },
            },
        }},
    )
    @action(detail=False, methods=['get'], url_path='calendar-harvest-windows')
    def calendar_harvest_windows(self, request):
        """Project visible plans in bulk for the requested Crop Calendar axis."""
        dates = HarvestDateRangeSerializer(data=request.query_params)
        dates.is_valid(raise_exception=True)
        start, end = dates.validated_data['start_date'], dates.validated_data['end_date']
        if start > end:
            raise serializers.ValidationError({'end_date': 'Use a date on or after start_date.'})
        season_id = resolve_season_id_from_request(request)
        if season_id is None:
            return Response({'windows_by_plan': {}, 'next_start_date': None})

        # Bound the work per request while allowing a wider calendar to continue fetching.
        page_end = min(end, date(min(start.year + 9, date.max.year), 12, 31))
        next_start = page_end + timedelta(days=1) if page_end < end else None

        project_id = request.active_project.pk
        candidates = PlantingPlan.objects.filter(
            PlantingPlan.assigned_growing_area(), project_id=project_id, crop__isnull=False,
            operational_start_date__isnull=False,
        )
        plans = self._read_season_plans(candidates, season_id, across_seasons=False)
        if getattr(self, '_harvest_season', None) is None:
            return Response({'windows_by_plan': {}, 'next_start_date': None})
        crop_index = build_general_crop_index(project_id)
        windows_by_plan = {}
        for plan in plans.filter(occupied_until__gte=start).select_related('crop'):
            schedule = recurring_harvest_schedule(plan, crop_index)
            if schedule is not None:
                windows_by_plan[str(plan.pk)] = [
                    {
                        'start_date': window.start_date,
                        'end_date': window.end_date,
                        'occurrence_start_date': window.window_start,
                    }
                    for window in schedule.project(start, page_end)
                ]
        return Response({'windows_by_plan': windows_by_plan, 'next_start_date': next_start})

    @extend_schema(request=HarvestDateRangeSerializer, methods=['PUT'])
    @action(detail=True, methods=['put', 'delete'], url_path=r'harvest-window/(?P<year>[0-9]{4})')
    @transaction.atomic
    def harvest_window(self, request, pk=None, year=None):
        plan = self._lock_plan()
        self.check_object_permissions(request, plan)
        season_id = resolve_season_id_from_request(request)
        season = plan.season
        if season_id != plan.season_id or (season is not None and season.deleted_at is not None):
            return api_error_response(
                code='origin_season_required', detail='Edit the plan in its originating season.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        occurrence_year = int(year)
        if occurrence_year < date.min.year:
            raise serializers.ValidationError({'year': 'A valid occurrence year is required.'})

        crop_index = build_general_crop_index(plan.project_id)
        schedule = recurring_harvest_schedule(plan, crop_index)
        if schedule is None:
            raise serializers.ValidationError({
                'year': 'This plan has no recurring harvest window.',
            })

        stored = dict(plan.harvest_window_overrides)
        key = str(occurrence_year)
        if request.method == 'DELETE':
            stored.pop(key, None)
        else:
            dates = HarvestDateRangeSerializer(data=request.data)
            dates.is_valid(raise_exception=True)
            start, end = dates.validated_data['start_date'], dates.validated_data['end_date']
            if not schedule.can_override(occurrence_year, start, end):
                return api_error_response(
                    code='invalid_harvest_window',
                    detail='Use ordered dates within this occurrence and the growing period.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            stored[key] = {'start_date': start.isoformat(), 'end_date': end.isoformat()}

        if stored != plan.harvest_window_overrides:
            before = _serialize_instance(plan)
            plan.harvest_window_overrides = stored
            plan.updated_by = request.user
            plan.save(update_fields=['harvest_window_overrides', 'updated_by', 'updated_at'])
            synchronize_recurring_harvest_tasks(PlantingPlan.objects.filter(pk=plan.pk))
            self.record_revision(plan, EntityRevision.ACTION_UPDATED, previous_snapshot=before)
            schedule = recurring_harvest_schedule(plan, crop_index)
        return Response({
            'harvest_windows_by_year': harvest_occurrence_page(plan, schedule, occurrence_year),
            'seasonal_harvest': (
                seasonal_harvest_payload(plan, season, schedule) if season else None
            ),
        })

    @transaction.atomic
    def perform_destroy(self, instance: PlantingPlan) -> None:
        detach_plan_tasks(instance)
        super().perform_destroy(instance)

    @action(detail=False, methods=['get'], url_path='remaining-area')
    def remaining_area(self, request):
        """Calculate remaining bed area for a time interval.

        The planting-plan table's save check uses this, so it applies the same
        capacity rule (farm/services/bed_capacity.py) as the bed options and
        suggestions of ``bed-suggestions``.

        :param request: DRF request with a bed, start date and optional harvest or removal dates.
        :return: Remaining area payload for the requested bed and interval.
        """
        active_project = request.active_project
        params, error_detail = _parse_remaining_area_params(request.query_params)
        if error_detail:
            return api_error_response(code='invalid_remaining_area_parameters', detail=error_detail, status_code=status.HTTP_400_BAD_REQUEST)

        bed = Bed.objects.filter(id=params['bed_id'], project=active_project).only(
            'id', 'area_sqm', 'length_m', 'width_m', 'project_id',
        ).first()
        if bed is None:
            return api_error_response(code='bed_not_found', detail='Bed not found.', status_code=status.HTTP_404_NOT_FOUND)

        existing_plan = None
        if params['exclude_plan_id'] is not None:
            existing_plan = PlantingPlan.objects.filter(
                id=params['exclude_plan_id'], project=active_project,
            ).only(
                'crop_id', 'clearing_date', 'cultivation_type', 'planning_type',
                'actual_sowing_date', 'actual_transplanting_date',
                'actual_harvest_start_date', 'recorded_harvest_end_date',
                'growing_method_id', 'harvest_date', 'harvest_date_is_explicit',
                'harvest_end_date', 'harvest_end_date_is_explicit',
            ).first()
            if existing_plan is None:
                return api_error_response(code='exclude_plan_not_found', detail='exclude_plan_id not found in active project.', status_code=status.HTTP_400_BAD_REQUEST)

        crop = None
        if params['crop_id'] is not None:
            crop = Crop.objects.filter(pk=params['crop_id'], project=active_project).first()
            if crop is None:
                return api_error_response(code='crop_not_found', detail='Crop not found.', status_code=status.HTTP_404_NOT_FOUND)
        start_date = params['start_date']
        crop_index = build_general_crop_index(active_project.pk) if crop is not None else None
        method, method_error = _draft_growing_method(
            request.query_params, crop, existing_plan, crop_index,
        )
        if method_error:
            return api_error_response(
                code='invalid_remaining_area_parameters', detail=method_error,
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        draft = PlantingPlan(crop=crop, planting_date=start_date, growing_method=method)
        end_date, harvest_start, perennial = _capacity_interval(
            draft, crop_index,
            existing_plan=existing_plan, end_date=params['end_date'],
            clearing_date=params['clearing_date'], planning_type=params['planning_type'],
        )
        end_date = end_date or start_date
        if end_date < start_date:
            field = 'clearing_date' if perennial else 'end_date'
            if params[field] is not None:
                return api_error_response(
                    code='invalid_remaining_area_interval',
                    detail=f'{field} must be greater than or equal to start_date.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            end_date = start_date
        harvest_start_date = None if perennial else params['harvest_start_date'] or harvest_start
        occupancy_start, occupancy_end, occupancy_harvest_start = _capacity_occupancy(
            draft, existing_plan, crop_index,
            start_date=start_date, end_date=end_date, harvest_start_date=harvest_start_date,
            perennial=perennial, cultivation_type=request.query_params.get('cultivation_type'),
        )

        language_code = resolve_request_language(request)
        region = getattr(active_project, 'region', '') or ''
        rule = SuccessionRule.for_project(active_project)
        capacity = calculate_bed_capacity(
            bed,
            start=occupancy_start,
            end=occupancy_end,
            harvest_start=occupancy_harvest_start,
            exclude_plan_id=params['exclude_plan_id'],
            rule=rule,
        )
        overlap_index = HarvestOverlapIndex(
            active_project.pk,
            crop_label=lambda item: format_crop_label(item, language_code, region),
            rule=rule,
            bed_ids=[bed.pk],
        )
        harvest_overlaps = overlap_index.candidate_overlaps(
            bed,
            start=occupancy_start,
            harvest_start=occupancy_harvest_start,
            end=occupancy_end,
            area_sqm=params['area_sqm'],
            exclude_plan_id=params['exclude_plan_id'],
        )
        return Response({
            **remaining_area_payload(
                capacity, start=occupancy_start, end=occupancy_end,
                harvest_start=occupancy_harvest_start,
                succession_limit=succession_limit_payload(
                    capacity, rule, crop=crop, start=occupancy_start,
                    harvest_start=occupancy_harvest_start, language_code=language_code,
                    region=region,
                ),
                occupying_plans=occupying_plans_payload(
                    capacity, language_code=language_code, region=region, crop_index=crop_index,
                ),
            ),
            'harvest_overlaps': [overlap.as_dict() for overlap in harvest_overlaps],
        })

    def _rotation_request_context(self, request) -> tuple[dict, Crop, RotationService] | Response:
        """Validated rotation parameters, the crop, and a service for the project."""
        active_project = request.active_project
        params, error_detail = _parse_rotation_params(request.query_params)
        if error_detail is None:
            params['area_sqm'], error_detail = _parse_optional_decimal(request.query_params.get('area_sqm'), 'area_sqm')
        if error_detail:
            return api_error_response(code='invalid_rotation_parameters', detail=error_detail, status_code=status.HTTP_400_BAD_REQUEST)
        crop = (
            Crop.objects
            .filter(pk=params['crop_id'], project=active_project)
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
            .first()
        )
        if crop is None:
            return api_error_response(code='crop_not_found', detail='Crop not found.', status_code=status.HTTP_404_NOT_FOUND)
        service = RotationService(
            active_project.pk,
            language_code=resolve_request_language(request),
            region=getattr(active_project, 'region', '') or '',
            succession_rule=SuccessionRule.for_project(active_project),
        )
        existing_plan = None
        if params['exclude_plan_id'] is not None:
            existing_plan = PlantingPlan.objects.filter(
                pk=params['exclude_plan_id'], project=active_project,
            ).only(
                'crop_id', 'clearing_date', 'cultivation_type', 'planning_type',
                'actual_sowing_date', 'actual_transplanting_date', 'growing_method_id',
                'actual_harvest_start_date', 'recorded_harvest_end_date',
                'planting_date', 'harvest_date', 'harvest_date_is_explicit',
                'harvest_end_date', 'harvest_end_date_is_explicit',
            ).first()
        method, method_error = _draft_growing_method(
            request.query_params, crop, existing_plan, service.general_crop_index,
        )
        if method_error:
            return api_error_response(
                code='invalid_rotation_parameters', detail=method_error,
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        draft = PlantingPlan(
            crop=crop, planting_date=params['planting_date'], growing_method=method,
        )
        params['end_date'], harvest_start, params['perennial'] = _capacity_interval(
            draft, service.general_crop_index, existing_plan=existing_plan,
            end_date=params['end_date'], clearing_date=params['clearing_date'],
            planning_type=params['planning_type'],
        )
        cultivation_type = request.query_params.get('cultivation_type')
        params['occupancy_start'] = _capacity_start(
            draft, existing_plan, service.general_crop_index, cultivation_type=cultivation_type,
        )
        if (
            params['perennial'] and params['clearing_date']
            and params['clearing_date'] < params['planting_date']
        ):
            return api_error_response(
                code='invalid_rotation_parameters',
                detail='clearing_date must be greater than or equal to planting_date.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        start, end, harvest_start = _capacity_occupancy(
            draft, existing_plan, service.general_crop_index,
            start_date=params['planting_date'],
            end_date=params['end_date'] or params['planting_date'],
            harvest_start_date=harvest_start,
            perennial=params['perennial'], cultivation_type=cultivation_type,
        )
        # A saved removal date bounds an annual plan's occupancy like a perennial's,
        # but only the planning type decides the perennial rotation rules (#2395).
        params['rotation_occupancy'] = service.occupancy(
            crop=crop, bed_id=params['bed_id'] or 0, start=start, end=end,
            plan_id=params['exclude_plan_id'], harvest_start=harvest_start,
            perennial=_draft_planning_type(
                draft, service.general_crop_index, existing_plan, params['planning_type'],
            ) == PERENNIAL,
        )
        return params, crop, service

    @action(detail=False, methods=['get'], url_path='timing-window-check')
    def timing_window_check(self, request):
        """Timing-window hints for an unsaved crop/date/cultivation-type combination.

        The planting-plan dialog asks this while the user edits; the same
        service produces ``timing_window_findings`` on saved plans
        (farm/services/timing_window_check.py). Hints only, never blocking.
        """
        crop_id, error_detail = _parse_optional_int(request.query_params.get('crop_id'), 'crop_id')
        area, area_error = _timing_window_check_area(request.query_params, request.active_project)
        method_id, method_error = _parse_optional_int(
            request.query_params.get('growing_method_id'), 'growing_method_id',
        )
        error_detail = error_detail or area_error or method_error
        try:
            planting_date = parse_date(request.query_params.get('planting_date') or '')
        except ValueError:  # well-formed but not a calendar date, e.g. 2026-02-30
            planting_date = None
        cultivation_type = request.query_params.get('cultivation_type') or ''
        valid_types = {value for value, _label in PlantingPlan.CULTIVATION_TYPE_CHOICES}
        if error_detail is None and (crop_id is None or planting_date is None):
            error_detail = 'crop_id and planting_date (YYYY-MM-DD) are required.'
        if error_detail is None and cultivation_type and cultivation_type not in valid_types:
            error_detail = 'Unknown cultivation_type.'
        nursery_dates, nursery_error = _parse_nursery_dates(request.query_params)
        error_detail = error_detail or nursery_error
        if error_detail:
            return api_error_response(
                code='invalid_timing_window_parameters', detail=error_detail,
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        crop = Crop.objects.filter(pk=crop_id, project=request.active_project).first()
        if crop is None:
            return api_error_response(code='crop_not_found', detail='Crop not found.', status_code=status.HTTP_404_NOT_FOUND)
        checker = TimingWindowChecker(request.active_project.pk)
        method = offered_growing_method(crop, method_id, checker.general_crop_index)
        if method_id is not None and method is None:
            return api_error_response(
                code='growing_method_not_found', detail='Growing method not found for this crop.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        candidate = PlantingPlan(
            project=request.active_project, crop=crop, growing_method=method,
            planting_date=planting_date,
            cultivation_type=cultivation_type or (method.cultivation_type if method else ''),
            **area, **nursery_dates,
        )
        findings = checker.check_plan(candidate)
        return Response({
            'timing_window_findings': [finding.as_dict() for finding in findings],
            **check_germination(candidate, checker),
        })

    @action(detail=False, methods=['get'], url_path='site-suitability-check')
    def site_suitability_check(self, request):
        """Preview site hints while a draft has a crop and bed but no date."""
        crop_id, crop_error = _parse_optional_int(request.query_params.get('crop_id'), 'crop_id')
        bed_id, bed_error = _parse_optional_int(request.query_params.get('bed_id'), 'bed_id')
        if crop_id is None or bed_id is None or crop_error or bed_error:
            return api_error_response(
                code='invalid_site_suitability_parameters',
                detail=crop_error or bed_error or 'crop_id and bed_id are required.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        project = request.active_project
        crop = Crop.objects.filter(pk=crop_id, project=project).first()
        if crop is None:
            return api_error_response(
                code='crop_not_found', detail='Crop not found.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        bed = (
            Bed.objects.select_related('field__location')
            .filter(pk=bed_id, project=project).first()
        )
        if bed is None:
            return api_error_response(
                code='bed_not_found', detail='Bed not found.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        findings = check_site_suitability(crop, bed, build_general_crop_index(project.pk))
        return Response({'site_suitability_findings': findings})

    @action(detail=False, methods=['get'], url_path='rotation-check')
    def rotation_check(self, request):
        """Crop rotation check for an unsaved crop/bed/date combination.

        Used by the planting-plan dialog before saving; the same rules produce
        ``rotation_status`` on saved plans. Returns the bed's recorded history
        too, for "Belegung ansehen".
        """
        context = self._rotation_request_context(request)
        if isinstance(context, Response):
            return context
        params, crop, service = context
        if params['bed_id'] is None:
            return api_error_response(code='invalid_rotation_parameters', detail='bed_id is required.', status_code=status.HTTP_400_BAD_REQUEST)
        bed = Bed.objects.select_related('field__location').filter(
            pk=params['bed_id'], project=request.active_project,
        ).first()
        if bed is None:
            return api_error_response(code='bed_not_found', detail='Bed not found.', status_code=status.HTTP_404_NOT_FOUND)
        candidate = params['rotation_occupancy']
        from config.languages import resolve_request_language

        companion_findings = CompanionService(
            request.active_project.id,
            language=resolve_request_language(request),
            region=getattr(request.active_project, 'region', '') or '',
        ).check(
            crop=crop,
            bed_id=params['bed_id'],
            start=candidate.start,
            end=candidate.end,
            exclude_plan_id=params['exclude_plan_id'],
        )
        return Response({
            **service.check(candidate).as_dict(),
            'bed_history': service.bed_history(params['bed_id'], exclude_plan_id=params['exclude_plan_id']),
            'companion_findings': [finding.as_dict() for finding in companion_findings],
            'site_suitability_findings': check_site_suitability(
                crop, bed, service.general_crop_index,
            ),
        })

    @action(detail=False, methods=['get'], url_path='bed-suggestions')
    def bed_suggestions(self, request):
        """Every bed for the crop and period, ranked by crop rotation fit.

        One row per bed of the project with its rotation status and its free
        area in the period. With ``area_sqm`` (the plan's area), beds that
        cannot hold it are flagged ``has_enough_area: false`` and listed last;
        the bed options of "Anbaufläche ändern" show them disabled and the
        suggestions leave them out.
        """
        context = self._rotation_request_context(request)
        if isinstance(context, Response):
            return context
        params, crop, service = context
        end_date = params['end_date'] if params['end_date'] and params['end_date'] >= params['planting_date'] else params['planting_date']
        results = suggest_beds(
            service,
            crop=crop,
            start=params['planting_date'],
            end=end_date,
            exclude_plan_id=params['exclude_plan_id'],
            needed_area_sqm=params['area_sqm'],
            firm_occupancy=params['perennial'],
            occupancy_start=params['occupancy_start'],
            perennial=params['perennial'],
            candidate=params['rotation_occupancy'],
        )
        return Response({
            'count': len(results),
            'available_count': sum(1 for row in results if row['has_enough_area']),
            'start_date': params['planting_date'].isoformat(),
            'end_date': end_date.isoformat(),
            'results': results,
        })


@extend_schema_view(list=extend_schema(
    parameters=[TaskFilterSerializer, SEASON_HEADER_PARAMETER, COMPACT_PARAMETER],
))
class TaskViewSet(ProjectScopedMixin, ProjectRevisionMixin, viewsets.ModelViewSet):
    """ViewSet for Task model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for farm management tasks.
    
    Attributes:
        queryset: All Task objects ordered by due_date and created_at
        serializer_class: TaskSerializer for serialization
    """

    # Read-only for project-bound API tokens: agents may look these up to
    # resolve references, but changing them stays session-only in this
    # version (see farm/agent_api/permissions.py).
    api_token_actions = {'list', 'retrieve'}
    queryset = Task.objects.select_related(
        'planting_plan__crop', 'planting_plan__bed', 'planting_plan__parcel', 'planting_plan__site',
    )
    serializer_class = TaskSerializer

    def get_serializer_class(self):
        if is_compact_list_request(self.request, self.action):
            return CompactTaskSerializer
        return super().get_serializer_class()

    def get_queryset(self) -> QuerySet[Task]:
        queryset = super().get_queryset().filter(
            season__deleted_at__isnull=True, deleted_at__isnull=True,
            suppressed_by_harvest_configuration=False,
        )
        filters = TaskFilterSerializer(data=self.request.query_params)
        filters.is_valid(raise_exception=True)
        across_seasons = filters.validated_data.pop('across_seasons', False)
        record_season = resolve_record_season(self.request)
        if record_season is not None:
            queryset = queryset.filter(
                Q(due_date__range=(record_season.start_date, record_season.end_date))
                | Q(due_date__isnull=True, season_id=record_season.pk),
            )
        elif self.action == 'list' and across_seasons and 'planting_plan' in filters.validated_data:
            queryset = queryset.filter(
                planting_plan__project=self.request.active_project,
                planting_plan__season__deleted_at__isnull=True,
            )
        else:
            season_id = resolve_season_id_from_request(self.request)
            if season_id is not None:
                queryset = queryset.filter(season_id=season_id)
        field_id = filters.validated_data.pop('field', None)
        if field_id is not None:
            direct = Q(planting_plan=None) | Q(
                status__in=('completed', 'in_progress'), field__isnull=False
            )
            plan_field = Q(planting_plan__bed__field_id=field_id) | Q(
                planting_plan__parcel_id=field_id
            )
            queryset = queryset.filter((direct & Q(field_id=field_id)) | (~direct & plan_field))
        return queryset.filter(**filters.validated_data)

    def perform_create(self, serializer: TaskSerializer) -> None:
        instance = serializer.save(project=self.request.active_project)
        self.record_revision(instance, EntityRevision.ACTION_CREATED)

    def perform_destroy(self, instance: Task) -> None:
        instance_id = instance.pk
        snapshot = _serialize_instance(instance)
        title = getattr(instance, 'title', None)
        if instance.source_key:
            instance.deleted_at = timezone.now()
            instance.save(update_fields=['deleted_at', 'updated_at'])
            snapshot = _serialize_instance(instance)
        else:
            instance.delete()
        self.record_revision(
            instance, EntityRevision.ACTION_DELETED,
            object_id=instance_id, snapshot=snapshot, display_name=title, changed_fields=[],
        )
