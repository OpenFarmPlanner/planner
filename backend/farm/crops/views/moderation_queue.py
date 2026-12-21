"""Read-only API views for the crop-library moderation queue (#2503, #2750).

Access is restricted to active public-library moderators:
- Browser sessions of moderators pass through directly.
- Project API tokens and MCP OAuth connections require an explicit
  ``library_moderation_read=True`` opt-in AND a user who still holds moderator
  privileges at request time.
- Normal users and tokens or connections without the opt-in receive 403.
- Every write HTTP method is rejected; decisions stay in the web UI.

Tokens and connections pass responses on to an external AI provider, so they
get the minimized serializers without any personal data about contributors or
moderators, and cannot filter by contributor name (#2750).
"""

from __future__ import annotations

import logging
from typing import Any

from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.request import Request
from rest_framework.response import Response

from config.responses import api_error_response
from crops.permissions import is_public_library_moderator
from farm.agent_api.permissions import ApiTokenAccessPermission, get_request_api_token
from farm.crops.serializers.moderation_queue import (
    MinimalModerationQueueDetailSerializer,
    MinimalModerationQueueListSerializer,
    ModerationQueueDetailSerializer,
    ModerationQueueListSerializer,
)
from farm.models import McpOAuthAccessToken
from farm.services import moderation_queue, public_crop_proposals

logger = logging.getLogger(__name__)


class IsPublicLibraryModeratorPermission(permissions.BasePermission):
    """Allow only authenticated public-library moderators."""

    message = 'Moderator privileges are required.'

    def has_permission(self, request: Request, view: Any) -> bool:
        return is_public_library_moderator(request.user)


def _parse_optional_int_param(
    raw: str | None,
    *,
    name: str,
    minimum: int = 0,
) -> tuple[int | None, Response | None]:
    if raw is None or raw == '':
        return None, None
    try:
        parsed = int(raw)
    except ValueError:
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter '{name}' must be an integer.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if parsed < minimum:
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter '{name}' must be at least {minimum}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return parsed, None


def _parse_list_filters(request: Request) -> tuple[dict[str, Any] | None, Response | None]:
    params = request.query_params
    status_filter = (params.get('status') or moderation_queue.QUEUE_STATUS_PENDING).strip()
    if status_filter not in moderation_queue.QUEUE_STATUS_FILTER_CHOICES:
        allowed = ', '.join(moderation_queue.QUEUE_STATUS_FILTER_CHOICES)
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter 'status' must be one of: {allowed}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    kind_filter = (params.get('kind') or '').strip() or None
    if kind_filter is not None and kind_filter not in moderation_queue.QUEUE_KIND_CHOICES:
        allowed = ', '.join(moderation_queue.QUEUE_KIND_CHOICES)
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter 'kind' must be one of: {allowed}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    crop_species_id, err = _parse_optional_int_param(
        params.get('crop_species'), name='crop_species', minimum=1,
    )
    if err is not None:
        return None, err

    min_age_days, err = _parse_optional_int_param(
        params.get('min_age_days'), name='min_age_days', minimum=0,
    )
    if err is not None:
        return None, err

    max_age_days, err = _parse_optional_int_param(
        params.get('max_age_days'), name='max_age_days', minimum=0,
    )
    if err is not None:
        return None, err

    if min_age_days is not None and max_age_days is not None and min_age_days > max_age_days:
        return None, api_error_response(
            code='invalid_query_parameter',
            detail="Parameter 'min_age_days' cannot exceed 'max_age_days'.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    contributor = (params.get('contributor') or '').strip() or None
    if contributor is not None and get_request_api_token(request) is not None:
        # Looking people up by name is no part of a technical review (#2750).
        return None, api_error_response(
            code='invalid_query_parameter',
            detail="Parameter 'contributor' is not available for API tokens and MCP connections.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return {
        'status_filter': status_filter,
        'kind_filter': kind_filter,
        'crop_species_id': crop_species_id,
        'contributor': contributor,
        'min_age_days': min_age_days,
        'max_age_days': max_age_days,
    }, None


def _log_token_moderation_read(
    request: Request,
    *,
    action: str,
    proposal_id: int | None = None,
) -> None:
    """Audit reads performed with a moderator-opted-in credential (never logs secrets or PII)."""
    token = get_request_api_token(request)
    if token is None:
        return
    if isinstance(token, McpOAuthAccessToken):
        project = token.selected_project
        logger.info(
            'Moderation queue read via MCP connection action=%s user_id=%s grant_id=%s '
            'token_prefix=%s proposal_id=%s',
            action,
            request.user.pk,
            token.grant_id,
            token.token_prefix,
            proposal_id if proposal_id is not None else '-',
            extra={
                'event': 'moderation_queue_token_read',
                'action': action,
                'user_id': request.user.pk,
                'grant_id': token.grant_id,
                'token_prefix': token.token_prefix,
                'project_id': project.pk if project is not None else None,
                'proposal_id': proposal_id,
            },
        )
        return
    logger.info(
        'Moderation queue read via API token action=%s user_id=%s token_id=%s '
        'token_prefix=%s proposal_id=%s',
        action,
        request.user.pk,
        token.pk,
        token.token_prefix,
        proposal_id if proposal_id is not None else '-',
        extra={
            'event': 'moderation_queue_token_read',
            'action': action,
            'user_id': request.user.pk,
            'token_id': token.pk,
            'token_prefix': token.token_prefix,
            'project_id': token.project_id,
            'proposal_id': proposal_id,
        },
    )


class PublicCropModerationQueueViewSet(viewsets.GenericViewSet):
    """Strictly read-only moderation queue endpoints for crop-library moderators (#2503)."""

    # Deliberately NOT in `api_token_actions`: ordinary project tokens never reach
    # these views. Only a moderator's `library_moderation_read=True` token or MCP
    # connection unlocks `list` and `retrieve` via `ApiTokenAccessPermission`.
    api_token_moderation_read_actions = {'list', 'retrieve'}
    http_method_names = ['get', 'head', 'options']
    permission_classes = [
        permissions.IsAuthenticated,
        ApiTokenAccessPermission,
        IsPublicLibraryModeratorPermission,
    ]
    serializer_class = ModerationQueueListSerializer

    def get_queryset(self):
        return moderation_queue.moderation_queue_base_queryset()

    def list(self, request: Request) -> Response:
        """List crop-library moderation queue contributions with filters and pagination."""
        filters, error_response = _parse_list_filters(request)
        if error_response is not None:
            return error_response

        _log_token_moderation_read(request, action='list')
        queryset = moderation_queue.apply_moderation_queue_filters(
            self.get_queryset(), **filters,
        )
        page = self.paginate_queryset(queryset)
        items = list(page) if page is not None else list(queryset)
        actions_by_id = moderation_queue.available_actions_for_list_page(items, request.user)
        serializer_class = (
            MinimalModerationQueueListSerializer
            if get_request_api_token(request) is not None else ModerationQueueListSerializer
        )
        serializer = serializer_class(
            items,
            many=True,
            context={'request': request, 'available_actions_by_id': actions_by_id},
        )
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    def retrieve(self, request: Request, pk: str | None = None) -> Response:
        """Retrieve full read-only detail of one contribution (diff, history, comments, actions)."""
        from config.languages import resolve_request_language

        proposal = get_object_or_404(self.get_queryset(), pk=pk)
        _log_token_moderation_read(request, action='retrieve', proposal_id=proposal.pk)
        review = public_crop_proposals.review_change_proposal(
            proposal,
            include_merge_candidates=True,
            language_code=resolve_request_language(request),
        )
        serializer_class = (
            MinimalModerationQueueDetailSerializer
            if get_request_api_token(request) is not None else ModerationQueueDetailSerializer
        )
        serializer = serializer_class(
            proposal,
            context={'request': request, 'review': review},
        )
        return Response(serializer.data)
