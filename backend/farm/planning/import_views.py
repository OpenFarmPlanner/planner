"""API endpoints for multi-season planting-plan import (#2497).

Browser sessions use the full import of the Planting Plans page. API tokens
and MCP connections reach the same two endpoints under a narrower contract
(#2695): at most ``CREDENTIAL_MAX_PLANS`` rows, planned plans in existing
seasons only, a required ``request_id`` on apply and the connection recorded in
the project history (see docs/planting-plan-import-export.md).
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.languages import resolve_request_language
from config.responses import api_error_response
from farm.agent_api.permissions import get_request_api_token
from farm.agent_api.schema import SEASON_HEADER_PARAMETER
from farm.agent_api.schema_serializers import (
    ApiErrorSerializer,
    PlantingPlanImportApplyRequestSerializer,
    PlantingPlanImportApplyResultSerializer,
    PlantingPlanImportPreviewSerializer,
    PlantingPlanImportRequestSerializer,
)
from farm.history import _current_actor_label
from farm.history.actors import ProjectHistoryActorMixin, request_history_origin
from farm.history.import_operations import ImportOperationConflict
from farm.history.project_restore import ensure_project_checkpoint
from farm.models import Project, Season
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.bed_capacity import CropLayoutAllocationBusy
from farm.services.crop_inheritance import GeneralCropIdentityConflict
from farm.services.growing_area_geometry import project_season
from farm.services.planting_plan_import import (
    CREDENTIAL_MAX_PLANS,
    MAX_IMPORT_PLANS,
    PlantingPlanImportBlockedError,
    PlantingPlanImportCapacityError,
    PlantingPlanImportSeasonsUnconfirmedError,
    apply_planting_plan_import,
    preview_planting_plan_import,
)


def _parse_optional_int(raw: Any, field: str) -> tuple[int | None, Response | None]:
    if raw is None or raw == '':
        return None, None
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None, api_error_response(
            code='invalid_planting_plan_import_payload',
            detail=f'{field} must be an integer.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return raw, None


def _parse_resolutions(raw: Any) -> tuple[dict[str, Any] | None, Response | None]:
    if raw is None:
        return None, None
    if not isinstance(raw, dict):
        return None, api_error_response(
            code='invalid_planting_plan_import_payload',
            detail='resolutions must be a JSON object.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return raw, None


def _parse_confirm_seasons(raw: Any) -> tuple[list[str], Response | None]:
    if raw is None:
        return [], None
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        return [], api_error_response(
            code='invalid_planting_plan_import_payload',
            detail='confirm_create_seasons must be a list of season keys.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return list(raw), None


def _validate_context_ids(
    request: Request, project: Project,
) -> tuple[Season | None, int | None, Response | None]:
    expected_project_id, err = _parse_optional_int(
        request.data.get('expected_project_id'), 'expected_project_id',
    )
    if err is not None:
        return None, None, err
    if expected_project_id is not None and expected_project_id != project.pk:
        return None, None, api_error_response(
            code='planting_plan_import_project_changed',
            detail='The active project no longer matches this import.',
            status_code=status.HTTP_409_CONFLICT,
        )
    season: Season | None = project_season(project, resolve_season_id_from_request(request))
    expected_season_id, err = _parse_optional_int(
        request.data.get('expected_season_id'), 'expected_season_id',
    )
    if err is not None:
        return None, None, err
    if expected_season_id is not None and (season is None or season.pk != expected_season_id):
        return None, None, api_error_response(
            code='planting_plan_import_season_changed',
            detail='The active season no longer matches this import.',
            status_code=status.HTTP_409_CONFLICT,
        )
    source_project_id, err = _parse_optional_int(
        request.data.get('source_project_id'), 'source_project_id',
    )
    return season, source_project_id, err


def _parse_import_request(
    request: Request, project: Project,
) -> tuple[dict[str, Any] | None, Response | None]:
    if not isinstance(request.data, dict):
        return None, api_error_response(
            code='invalid_planting_plan_import_payload',
            detail='Expected a JSON object with a "plans" list.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    season, source_project_id, err = _validate_context_ids(request, project)
    if err is not None:
        return None, err
    resolutions, err = _parse_resolutions(request.data.get('resolutions'))
    if err is not None:
        return None, err
    confirm_seasons, err = _parse_confirm_seasons(request.data.get('confirm_create_seasons'))
    if err is not None:
        return None, err
    plans = request.data.get('plans')
    if not isinstance(plans, list):
        return None, api_error_response(
            code='invalid_planting_plan_import_payload',
            detail='Expected a list under "plans".',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if not plans:
        return None, api_error_response(
            code='empty_planting_plan_import',
            detail='At least one planting plan row is required.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if len(plans) > MAX_IMPORT_PLANS:
        return None, api_error_response(
            code='planting_plan_import_too_large',
            detail=f'At most {MAX_IMPORT_PLANS} planting plans can be imported at once.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return {
        'plans': plans,
        'season': season,
        'source_project_id': source_project_id,
        'resolutions': resolutions,
        'confirm_create_seasons': confirm_seasons,
    }, None


def _credential_refusal(
    request: Request, project: Project, parsed: dict[str, Any], *, applying: bool,
) -> Response | None:
    """Refuse what the token contract excludes before any row is analysed (#2695)."""
    if len(parsed['plans']) > CREDENTIAL_MAX_PLANS:
        return api_error_response(
            code='planting_plan_import_too_large',
            detail=(
                f'API tokens and MCP connections create at most {CREDENTIAL_MAX_PLANS} '
                'planting plans per call. Split the rows into several calls.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
            max_plans=CREDENTIAL_MAX_PLANS,
        )
    if parsed['confirm_create_seasons']:
        return api_error_response(
            code='planting_plan_import_seasons_not_allowed',
            detail=(
                'API tokens and MCP connections cannot create seasons. Create the season in '
                'the app, or use an existing season from list_seasons.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    season_id = resolve_season_id_from_request(request)
    if season_id is not None and parsed['season'] is None:
        return api_error_response(
            code='season_not_found',
            detail=(
                f'Season {season_id} is not a season of the connected project. Use an id '
                'from list_seasons.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if applying and not request.data.get('request_id'):
        return api_error_response(
            code='request_id_required',
            detail=(
                'Send a request_id (a UUID you generate once per batch) and reuse it when you '
                'retry, so a retry never creates the plans twice.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    # Internal IDs of a token request always refer to the connected project.
    parsed['source_project_id'] = project.pk
    return None


def _parse_request_for_caller(
    request: Request, *, applying: bool,
) -> tuple[Project, dict[str, Any] | None, bool, Response | None]:
    project = get_active_project_or_400(request)
    parsed, error = _parse_import_request(request, project)
    if error is not None or parsed is None:
        return project, None, False, error
    is_credential = get_request_api_token(request) is not None
    if is_credential:
        error = _credential_refusal(request, project, parsed, applying=applying)
    return project, parsed, is_credential, error


_REFUSED_TOKEN_REQUEST = OpenApiResponse(
    ApiErrorSerializer,
    description=(
        'Refused before any row is analysed: `planting_plan_import_too_large` (more than '
        f'{CREDENTIAL_MAX_PLANS} rows), `planting_plan_import_seasons_not_allowed`, '
        '`season_not_found`, `request_id_required` (apply), `empty_planting_plan_import` or '
        '`invalid_planting_plan_import_payload`.'
    ),
)


class PlantingPlanImportPreviewView(APIView):
    """Read-only preview of a multi-season planting-plan import."""

    api_token_actions = {'post'}

    @extend_schema(
        operation_id='planting_plan_imports_preview',
        description=(
            'Check planting-plan rows without saving anything. Crops and beds are matched by '
            'name (or crop_id and bed_id of the connected project); unknown and ambiguous '
            'names are listed with candidates under `unresolved_references` and are never '
            'guessed. Each row reports its status, errors (blocking) and warnings (crop '
            'rotation, timing windows; never blocking). The rows are checked again when they '
            'are created.'
        ),
        parameters=[SEASON_HEADER_PARAMETER],
        request=PlantingPlanImportRequestSerializer,
        responses={
            200: PlantingPlanImportPreviewSerializer,
            400: _REFUSED_TOKEN_REQUEST,
            409: ApiErrorSerializer,
        },
    )
    def post(self, request: Request) -> Response:
        project, parsed, is_credential, error = _parse_request_for_caller(
            request, applying=False,
        )
        if error is not None or parsed is None:
            return error  # type: ignore[return-value]
        preview = preview_planting_plan_import(
            project,
            parsed['season'],
            parsed['plans'],
            language_code=resolve_request_language(request),
            source_project_id=parsed['source_project_id'],
            resolutions=parsed['resolutions'],
            credential_rules=is_credential,
        )
        return Response(preview, status=status.HTTP_200_OK)


class PlantingPlanImportApplyView(ProjectHistoryActorMixin, APIView):
    """Atomically revalidate and create valid planting plans and confirmed seasons."""

    api_token_actions = {'post'}

    @extend_schema(
        operation_id='planting_plan_imports_apply',
        description=(
            'Create the valid rows as planned planting plans in one transaction. Every row is '
            'checked again, whatever an earlier preview said: rows that are blocked (an '
            'unresolved name, exceeded bed capacity, a refused field) or duplicate an '
            'existing plan are skipped, and `items` names each row with its outcome and the '
            'new `planting_plan_id`. The created plans form one entry in the project history '
            'that can be undone in the app. Repeating the call with the same `request_id` '
            'returns the first result and creates nothing.'
        ),
        parameters=[SEASON_HEADER_PARAMETER],
        request=PlantingPlanImportApplyRequestSerializer,
        responses={
            200: PlantingPlanImportApplyResultSerializer,
            400: _REFUSED_TOKEN_REQUEST,
            409: OpenApiResponse(
                ApiErrorSerializer,
                description=(
                    '`planting_plan_import_empty`: no row can be created; `preview` lists '
                    'every row and why. `crop_import_operation_unavailable`: the request_id '
                    'was already used for different rows. `bed_capacity_exceeded`: a row does '
                    'not fit its bed by the planting-plan save rule; nothing was created. '
                    '`layout_allocation_busy`: another change is being saved; nothing was created, '
                    'retry with the same request_id.'
                ),
            ),
        },
    )
    def post(self, request: Request) -> Response:
        project, parsed, is_credential, error = _parse_request_for_caller(
            request, applying=True,
        )
        if error is not None or parsed is None:
            return error  # type: ignore[return-value]
        actor_label = _current_actor_label(request)
        self.bind_project_history_actor(project)
        try:
            return self._apply(request, project, parsed, is_credential, actor_label)
        except GeneralCropIdentityConflict as exc:
            # A concurrent write holds the project lock. Tokens get the
            # retryable conflict; nothing was saved, so the same request_id
            # can be sent again. Sessions keep their existing response.
            if is_credential:
                raise CropLayoutAllocationBusy() from exc
            raise

    def _apply(
        self,
        request: Request,
        project: Project,
        parsed: dict[str, Any],
        is_credential: bool,
        actor_label: str,
    ) -> Response:
        ensure_project_checkpoint(project, user_name=actor_label)
        request_id = request.data.get('request_id') or str(uuid4())
        try:
            result = apply_planting_plan_import(
                project,
                parsed['season'],
                parsed['plans'],
                request_id=request_id,
                actor_id=request.user.pk,
                actor_label=actor_label,
                language_code=resolve_request_language(request),
                source_project_id=parsed['source_project_id'],
                resolutions=parsed['resolutions'],
                confirm_create_seasons=parsed['confirm_create_seasons'],
                credential_rules=is_credential,
                origin=request_history_origin(request),
            )
        except PlantingPlanImportSeasonsUnconfirmedError as exc:
            return api_error_response(
                code='planting_plan_import_seasons_unconfirmed',
                detail='Confirm creating missing seasons before importing.',
                status_code=status.HTTP_409_CONFLICT,
                preview=exc.preview_payload,
                missing_seasons=exc.missing_keys,
            )
        except PlantingPlanImportBlockedError as exc:
            return api_error_response(
                code=exc.code,
                detail='No valid planting plans are ready to import.',
                status_code=status.HTTP_409_CONFLICT,
                preview=exc.preview_payload,
            )
        except PlantingPlanImportCapacityError as exc:
            return api_error_response(
                code='bed_capacity_exceeded',
                detail=(
                    f'Row {exc.row_index} does not fit the free area of bed {exc.bed_label} in '
                    'its period, so nothing was created. Check the free area with suggest_beds '
                    'and reduce the area, or choose another bed or date.'
                ),
                status_code=status.HTTP_409_CONFLICT,
                row_index=exc.row_index,
                capacity=exc.capacity,
            )
        except ImportOperationConflict as exc:
            return api_error_response(
                code=exc.code,
                detail='This import request identifier cannot be reused.',
                status_code=status.HTTP_409_CONFLICT,
            )
        return Response(result, status=status.HTTP_200_OK)
