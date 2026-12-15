"""Session-only API endpoints for growing-area import preview and atomic apply (#2125)."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.responses import api_error_response
from farm.history import _current_actor_label
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.import_operations import ImportOperationConflict
from farm.history.project_restore import ensure_project_checkpoint
from farm.models import Project, Season
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.growing_area_geometry import project_season, refresh_present_mirrors
from farm.services.growing_area_import import (
    MAX_IMPORT_AREAS,
    GrowingAreaImportBlockedError,
    apply_growing_area_import,
    preview_growing_area_import,
)


def _parse_optional_int(raw: Any, field: str) -> tuple[int | None, Response | None]:
    if raw is None or raw == '':
        return None, None
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None, api_error_response(
            code='invalid_growing_area_import_payload',
            detail=f'{field} must be an integer.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return raw, None


def _parse_import_request(
    request: Request, project: Project,
) -> tuple[list[Any], Season | None, int | None, Response | None]:
    if not isinstance(request.data, dict):
        return [], None, None, api_error_response(
            code='invalid_growing_area_import_payload',
            detail='Expected a JSON object with an "areas" list.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    expected_project_id, err = _parse_optional_int(
        request.data.get('expected_project_id'), 'expected_project_id',
    )
    if err is not None:
        return [], None, None, err
    if expected_project_id is not None and expected_project_id != project.pk:
        return [], None, None, api_error_response(
            code='growing_area_import_project_changed',
            detail='The active project no longer matches this import.',
            status_code=status.HTTP_409_CONFLICT,
        )
    season = project_season(project, resolve_season_id_from_request(request))
    expected_season_id, err = _parse_optional_int(
        request.data.get('expected_season_id'), 'expected_season_id',
    )
    if err is not None:
        return [], None, None, err
    if expected_season_id is not None and (season is None or season.pk != expected_season_id):
        return [], None, None, api_error_response(
            code='growing_area_import_season_changed',
            detail='The active season no longer matches this import.',
            status_code=status.HTTP_409_CONFLICT,
        )
    source_project_id, err = _parse_optional_int(
        request.data.get('source_project_id'), 'source_project_id',
    )
    if err is not None:
        return [], None, None, err
    areas = request.data.get('areas')
    if not isinstance(areas, list):
        return [], None, None, api_error_response(
            code='invalid_growing_area_import_payload',
            detail='Expected a list under "areas".',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if not areas:
        return [], None, None, api_error_response(
            code='empty_growing_area_import',
            detail='At least one growing area entry is required.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if len(areas) > MAX_IMPORT_AREAS:
        return [], None, None, api_error_response(
            code='growing_area_import_too_large',
            detail=f'At most {MAX_IMPORT_AREAS} growing areas can be imported at once.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return areas, season, source_project_id, None


class GrowingAreaImportPreviewView(APIView):
    """Read-only preview of a growing-area import for the active project and season."""

    def post(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        areas, season, source_project_id, error = _parse_import_request(request, project)
        if error is not None:
            return error
        preview = preview_growing_area_import(
            project, season, areas, source_project_id=source_project_id,
        )
        return Response(preview, status=status.HTTP_200_OK)


class GrowingAreaImportApplyView(ProjectHistoryActorMixin, APIView):
    """Atomically revalidate and create new growing areas in one history batch."""

    def post(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        areas, season, source_project_id, error = _parse_import_request(request, project)
        if error is not None:
            return error
        replace_default_location_id, error = _parse_optional_int(
            request.data.get('replace_default_location_id'), 'replace_default_location_id',
        )
        if error is not None:
            return error
        actor_label = _current_actor_label(request)
        self.bind_project_history_actor(project)
        ensure_project_checkpoint(project, user_name=actor_label)
        refresh_present_mirrors(project, actor_label=actor_label)
        request_id = request.data.get('request_id') or str(uuid4())
        try:
            result = apply_growing_area_import(
                project,
                season,
                areas,
                request_id=request_id,
                actor_id=request.user.pk,
                actor_label=actor_label,
                source_project_id=source_project_id,
                replace_default_location_id=replace_default_location_id,
            )
        except GrowingAreaImportBlockedError as exc:
            return api_error_response(
                code='growing_area_import_blocked',
                detail='Resolve validation errors or conflicts before importing.',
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
