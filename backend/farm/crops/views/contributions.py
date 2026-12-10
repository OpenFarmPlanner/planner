"""API views for contributor-facing crop-library contributions (#2502).

- ``MyContributionsViewSet``:
  - ``GET /api/public-crops/my-contributions/`` (session + project API token + MCP)
  - ``GET /api/public-crops/my-contributions/<id>/`` (session + project API token + MCP)
  - ``POST /api/public-crops/my-contributions/<id>/withdraw/`` (session-only web action)
- ``ProjectContributionsViewSet``:
  - ``GET /api/public-crops/project-contributions/`` (project admin; session + token + MCP)
  - ``GET /api/public-crops/project-contributions/<id>/`` (project admin; session + token + MCP)
"""

from __future__ import annotations

from typing import Any

from django.shortcuts import get_object_or_404
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import exceptions, permissions, status, viewsets
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from config.responses import api_error_response
from farm.agent_api.permissions import ApiTokenAccessPermission, get_request_api_token
from farm.agent_api.schema import PROJECT_HEADER_PARAMETER
from farm.crops.serializers.contributions import (
    ContributionDetailSerializer,
    ContributionListPageSerializer,
    ContributionListSerializer,
)
from farm.models import Project, ProjectMembership, PublicCropChangeProposal
from farm.project_context import get_active_project_or_400
from farm.services import contributions, public_crop_proposals

_CONTRIBUTION_LIST_PARAMETERS = [
    OpenApiParameter(
        name='status',
        type=OpenApiTypes.STR,
        location=OpenApiParameter.QUERY,
        required=False,
        enum=list(contributions.CONTRIBUTION_STATUS_FILTER_CHOICES),
        description='Filter by contribution status (default: all).',
    ),
    OpenApiParameter(
        name='crop_species',
        type=OpenApiTypes.INT,
        location=OpenApiParameter.QUERY,
        required=False,
        description='Filter by canonical CropSpecies ID.',
    ),
    OpenApiParameter(
        name='public_crop',
        type=OpenApiTypes.INT,
        location=OpenApiParameter.QUERY,
        required=False,
        description='Filter by target public crop-library entry ID.',
    ),
    OpenApiParameter(
        name='search',
        type=OpenApiTypes.STR,
        location=OpenApiParameter.QUERY,
        required=False,
        description='Case-insensitive filter on crop name, variety, species name, or summary.',
    ),
    OpenApiParameter(
        name='page',
        type=OpenApiTypes.INT,
        location=OpenApiParameter.QUERY,
        required=False,
        description='Page number (1-indexed).',
    ),
    OpenApiParameter(
        name='page_size',
        type=OpenApiTypes.INT,
        location=OpenApiParameter.QUERY,
        required=False,
        description='Results per page.',
    ),
]


def _parse_optional_positive_int(
    raw: str | None,
    *,
    name: str,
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
    if parsed < 1:
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter '{name}' must be at least 1.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return parsed, None


def _parse_contribution_filters(request: Request) -> tuple[dict[str, Any] | None, Response | None]:
    params = request.query_params
    status_filter = (params.get('status') or contributions.CONTRIBUTION_STATUS_ALL).strip()
    if status_filter not in contributions.CONTRIBUTION_STATUS_FILTER_CHOICES:
        allowed = ', '.join(contributions.CONTRIBUTION_STATUS_FILTER_CHOICES)
        return None, api_error_response(
            code='invalid_query_parameter',
            detail=f"Parameter 'status' must be one of: {allowed}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    crop_species_id, err = _parse_optional_positive_int(
        params.get('crop_species'), name='crop_species',
    )
    if err is not None:
        return None, err

    public_crop_id, err = _parse_optional_positive_int(
        params.get('public_crop'), name='public_crop',
    )
    if err is not None:
        return None, err

    search = (params.get('search') or '').strip() or None
    return {
        'status_filter': status_filter,
        'crop_species_id': crop_species_id,
        'public_crop_id': public_crop_id,
        'search': search,
    }, None


def _resolve_admin_project(request: Request) -> Project:
    """Resolve the active project and require live project-admin membership.

    Works identically for browser sessions (using ``X-Project-Id``) and
    project-bound API/MCP tokens (always locked to ``token.project``).
    Agent-mode sessions stay restricted to member permissions.
    """
    project = get_active_project_or_400(request)
    if get_request_api_token(request) is None and bool(request.session.get('agent_mode')):
        raise exceptions.PermissionDenied('Agent sessions are restricted to member permissions.')
    is_admin = ProjectMembership.objects.filter(
        user=request.user,
        project_id=project.pk,
        role=ProjectMembership.ROLE_ADMIN,
    ).exists()
    if not is_admin:
        raise exceptions.PermissionDenied('Project admin role required.')
    return project


class _BaseContributionsViewSet(viewsets.GenericViewSet):
    """Shared list/retrieve implementation for own and project contribution views."""

    permission_classes = [permissions.IsAuthenticated, ApiTokenAccessPermission]
    serializer_class = ContributionListSerializer
    is_project_view = False

    def _serializer_context(self, request: Request, **extra: Any) -> dict[str, Any]:
        token = get_request_api_token(request)
        return {
            'request': request,
            'is_project_view': self.is_project_view,
            'token_project_id': token.project_id if token is not None else None,
            **extra,
        }

    def _list_contributions(self, request: Request) -> Response:
        filters, error_response = _parse_contribution_filters(request)
        if error_response is not None:
            return error_response

        crop_filtered = contributions.apply_contribution_crop_filters(
            self.get_queryset(),
            crop_species_id=filters['crop_species_id'],
            public_crop_id=filters['public_crop_id'],
            search=filters['search'],
        )
        status_counts = contributions.status_counts_for_queryset(crop_filtered)
        ordered = contributions.apply_contribution_status_filter(
            crop_filtered,
            filters['status_filter'],
        )
        page = self.paginate_queryset(ordered)
        items = list(page) if page is not None else list(ordered)
        serializer = ContributionListSerializer(
            items,
            many=True,
            context=self._serializer_context(request),
        )
        if page is not None:
            response = self.get_paginated_response(serializer.data)
            response.data = {
                'count': response.data['count'],
                'next': response.data['next'],
                'previous': response.data['previous'],
                'status_counts': status_counts,
                'results': response.data['results'],
            }
            return response
        return Response({
            'count': len(items),
            'next': None,
            'previous': None,
            'status_counts': status_counts,
            'results': serializer.data,
        })

    def _retrieve_contribution(self, request: Request, pk: str | None = None) -> Response:
        proposal = get_object_or_404(self.get_queryset(), pk=pk)
        diff = public_crop_proposals.build_contribution_diff(proposal)
        serializer = ContributionDetailSerializer(
            proposal,
            context=self._serializer_context(request, contribution_diff=diff),
        )
        return Response(serializer.data)


class MyContributionsViewSet(_BaseContributionsViewSet):
    """Authenticated user's own crop-library contributions (read-only for API tokens/MCP)."""

    # Read-only endpoints are available to ordinary read-scope project API tokens
    # and MCP tools (#952, #2502). Withdrawing stays a web-UI session action.
    api_token_actions = {'list', 'retrieve'}
    http_method_names = ['get', 'post', 'head', 'options']
    is_project_view = False

    def get_queryset(self):
        return contributions.own_contributions_queryset(self.request.user)

    @extend_schema(
        parameters=_CONTRIBUTION_LIST_PARAMETERS,
        responses={200: ContributionListPageSerializer},
    )
    def list(self, request: Request) -> Response:
        """List all crop-library contributions submitted by the authenticated user."""
        return self._list_contributions(request)

    @extend_schema(responses={200: ContributionDetailSerializer})
    def retrieve(self, request: Request, pk: str | None = None) -> Response:
        """Retrieve full detail, field diff, per-field decisions, and moderator feedback."""
        return self._retrieve_contribution(request, pk=pk)

    def withdraw(self, request: Request, pk: str | None = None) -> Response:
        """Withdraw the authenticated user's own pending contribution (session-only)."""
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        try:
            proposal = public_crop_proposals.withdraw_change_proposal(
                proposal_id=pk or '',
                user=request.user,
            )
        except PublicCropChangeProposal.DoesNotExist:
            return api_error_response(
                code='not_found',
                detail='Contribution not found.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        except public_crop_proposals.ChangeProposalReviewError as error:
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=error.status_code,
            )
        diff = public_crop_proposals.build_contribution_diff(proposal)
        serializer = ContributionDetailSerializer(
            proposal,
            context=self._serializer_context(request, contribution_diff=diff),
        )
        return Response(serializer.data, status=status.HTTP_200_OK)


class ProjectContributionsViewSet(_BaseContributionsViewSet):
    """Read-only view of contributions submitted from the active project (project admins only)."""

    api_token_actions = {'list', 'retrieve'}
    http_method_names = ['get', 'head', 'options']
    is_project_view = True

    def get_queryset(self):
        project = _resolve_admin_project(self.request)
        return contributions.project_contributions_queryset(project)

    @extend_schema(
        parameters=[PROJECT_HEADER_PARAMETER, *_CONTRIBUTION_LIST_PARAMETERS],
        responses={200: ContributionListPageSerializer},
    )
    def list(self, request: Request) -> Response:
        """List contributions submitted from the active project (project admins only)."""
        return self._list_contributions(request)

    @extend_schema(
        parameters=[PROJECT_HEADER_PARAMETER],
        responses={200: ContributionDetailSerializer},
    )
    def retrieve(self, request: Request, pk: str | None = None) -> Response:
        """Retrieve one contribution submitted from the active project (project admins only)."""
        return self._retrieve_contribution(request, pk=pk)
