"""Session-only API endpoints for multi-season planting-plan import (#2497)."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.languages import resolve_request_language
from config.responses import api_error_response
from farm.history import _current_actor_label
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.import_operations import ImportOperationConflict
from farm.history.project_restore import ensure_project_checkpoint
from farm.models import Project, Season
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.growing_area_geometry import project_season
from farm.services.planting_plan_import import (
    MAX_IMPORT_PLANS,
    PlantingPlanImportBlockedError,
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


class PlantingPlanImportPreviewView(APIView):
    """Read-only preview of a multi-season planting-plan import."""

    def post(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        parsed, error = _parse_import_request(request, project)
        if error is not None or parsed is None:
            return error  # type: ignore[return-value]
        preview = preview_planting_plan_import(
            project,
            parsed['season'],
            parsed['plans'],
            language_code=resolve_request_language(request),
            source_project_id=parsed['source_project_id'],
            resolutions=parsed['resolutions'],
        )
        return Response(preview, status=status.HTTP_200_OK)


class PlantingPlanImportApplyView(ProjectHistoryActorMixin, APIView):
    """Atomically revalidate and create valid planting plans and confirmed seasons."""

    def post(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        parsed, error = _parse_import_request(request, project)
        if error is not None or parsed is None:
            return error  # type: ignore[return-value]
        actor_label = _current_actor_label(request)
        self.bind_project_history_actor(project)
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
        except ImportOperationConflict as exc:
            return api_error_response(
                code=exc.code,
                detail='This import request identifier cannot be reused.',
                status_code=status.HTTP_409_CONFLICT,
            )
        return Response(result, status=status.HTTP_200_OK)
