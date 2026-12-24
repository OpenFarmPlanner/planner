"""Moderator endpoints for crop species changes: split, merge, swap (#2762).

Library moderators in the browser reach every action. A project API token
whose owner opted it into preparing library changes (or a superuser's
direct-edit token) and is still an active moderator
(``reaches_library_entry_editor``, #2761, #2931) reads drafts, creates
them, changes the drafts its owner created and reads the preview, with the same
rules; commit, revert and cancel stay in the app (403 for every token).
"""

from __future__ import annotations

from typing import Any

from django.db.models import QuerySet
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from config.languages import resolve_request_language
from config.responses import api_error_response
from farm.agent_api.permissions import ApiTokenAccessPermission, get_request_api_token
from farm.crops.serializers.species_changes import (
    CropSpeciesChangeCreateSerializer,
    CropSpeciesChangeEntriesSerializer,
    CropSpeciesChangeSerializer,
    CropSpeciesChangeUpdateSerializer,
)
from farm.crops.views.moderation_queue import IsPublicLibraryModeratorPermission
from farm.models import CropSpeciesChange
from farm.services import crop_species_changes as changes
from farm.services.public_crops import PublicCropIdentityConflictError

_CONFLICT_CODES = frozenset({
    'species_change_not_draft',
    'species_change_not_committed',
    'species_change_blocked',
    'species_change_not_revertible',
})


def _error_response(error: changes.CropSpeciesChangeError) -> Response:
    if error.permission:
        status_code = status.HTTP_403_FORBIDDEN
    elif error.code in _CONFLICT_CODES:
        status_code = status.HTTP_409_CONFLICT
    else:
        status_code = status.HTTP_400_BAD_REQUEST
    return api_error_response(
        code=error.code, detail=str(error), status_code=status_code, **error.details,
    )


def _identity_conflict_response(error: PublicCropIdentityConflictError) -> Response:
    return api_error_response(
        code=error.code,
        detail=str(error),
        status_code=status.HTTP_409_CONFLICT,
        conflicting_public_crop_id=error.conflicting_public_crop.id,
    )


def _redacted_for_token(preview: dict[str, Any]) -> dict[str, Any]:
    """The preview for an API token: other projects' crops by id and field name only.

    A token is bound to one project and has no read access to other projects'
    planning data. It learns which crop of which project an entry was
    published from and which inherited fields would change, but not the
    crop's local name, the project's name or any value; the moderator reads
    those in the app.
    """
    for row in preview.get('entries', []):
        source_crop = row.get('source_crop')
        if source_crop is None:
            continue
        source_crop.pop('project_name', None)
        source_crop.pop('display_name', None)
        source_crop['changed_fields'] = [
            {'field': item['field']} for item in source_crop.get('changed_fields', [])
        ]
    return preview


def _not_own_draft_response(request: Request, change: CropSpeciesChange) -> Response | None:
    """A token changes only drafts its owner created; others' drafts stay in the app.

    Draft edits record no editor, so a token editing a colleague's draft would
    leave no trace of who changed it.
    """
    if get_request_api_token(request) is None or change.created_by_id == request.user.pk:
        return None
    return api_error_response(
        code='species_change_not_own_draft',
        detail='An API token can only change crop species change drafts its owner created.',
        status_code=status.HTTP_403_FORBIDDEN,
    )


class CropSpeciesChangeViewSet(viewsets.GenericViewSet):
    """Draft, map, preview, commit and revert a crop species change."""

    # A moderator's (or superuser's) direct-edit token reaches drafts and the
    # preview; `commit`, `revert` and `cancel` are on no token allowlist. Every
    # request also passes the live moderator check below and in the services.
    api_token_library_editor_actions = {
        'list', 'retrieve', 'create', 'partial_update', 'entries', 'preview',
    }
    # Token draft writes count against the per-user `library_write` scope like
    # the token's entry edits (#2376, #2761), a superuser's direct-edit token
    # against its per-token `library_admin_token_write` scope instead (#1650);
    # browser moderation does not count.
    _TOKEN_LIBRARY_WRITE_ACTIONS = frozenset({'create', 'partial_update', 'entries'})
    http_method_names = ['get', 'post', 'patch', 'put', 'head', 'options']
    permission_classes = [
        permissions.IsAuthenticated,
        ApiTokenAccessPermission,
        IsPublicLibraryModeratorPermission,
    ]
    serializer_class = CropSpeciesChangeSerializer

    def is_library_write(self, request: Request) -> bool:
        return (
            self.action in self._TOKEN_LIBRARY_WRITE_ACTIONS
            and get_request_api_token(request) is not None
        )

    def get_queryset(self) -> QuerySet[CropSpeciesChange]:
        queryset = (
            CropSpeciesChange.objects
            .select_related(
                'created_by__public_profile',
                'committed_by__public_profile',
                'reverted_by__public_profile',
            )
            .prefetch_related('input_species__translations', 'output_species__translations')
        )
        status_filter = self.request.query_params.get('status')
        if self.action == 'list' and status_filter:
            queryset = queryset.filter(status=status_filter)
        return queryset

    def _serialize(self, change: CropSpeciesChange, *, detail: bool = False) -> dict[str, Any]:
        change = self.get_queryset().get(pk=change.pk)
        context = {
            **self.get_serializer_context(),
            'language_code': resolve_request_language(self.request),
            'entry_counts': changes.species_change_entry_counts([change]),
        }
        if detail and change.status == CropSpeciesChange.STATUS_COMMITTED:
            context['revert_blockers'] = {
                change.pk: changes.species_change_revert_blockers(change),
            }
        return CropSpeciesChangeSerializer(change, context=context).data

    def list(self, request: Request) -> Response:
        queryset = self.get_queryset()
        page = self.paginate_queryset(queryset)
        items = list(page) if page is not None else list(queryset)
        serializer = CropSpeciesChangeSerializer(
            items,
            many=True,
            context={
                **self.get_serializer_context(),
                'language_code': resolve_request_language(request),
                'entry_counts': changes.species_change_entry_counts(items),
            },
        )
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    def retrieve(self, request: Request, pk: str | None = None) -> Response:
        change = get_object_or_404(self.get_queryset(), pk=pk)
        return Response(self._serialize(change, detail=True))

    def create(self, request: Request) -> Response:
        serializer = CropSpeciesChangeCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            change = changes.create_species_change(
                user=request.user,
                change_type=data['change_type'],
                input_species_ids=data['input_species'],
                output_species_ids=data['output_species'],
                reason=data['reason'],
            )
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        return Response(self._serialize(change, detail=True), status=status.HTTP_201_CREATED)

    def partial_update(self, request: Request, pk: str | None = None) -> Response:
        change = get_object_or_404(self.get_queryset(), pk=pk)
        if (refused := _not_own_draft_response(request, change)) is not None:
            return refused
        serializer = CropSpeciesChangeUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            change = changes.update_species_change(
                change=change,
                user=request.user,
                reason=data.get('reason'),
                input_species_ids=data.get('input_species'),
                output_species_ids=data.get('output_species'),
            )
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        return Response(self._serialize(change, detail=True))

    @action(detail=True, methods=['put'], url_path='entries')
    def entries(self, request: Request, pk: str | None = None) -> Response:
        """Replace the mapping of the listed entries; the rest keep theirs."""
        change = get_object_or_404(self.get_queryset(), pk=pk)
        if (refused := _not_own_draft_response(request, change)) is not None:
            return refused
        serializer = CropSpeciesChangeEntriesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            change = changes.set_species_change_entries(
                change=change, user=request.user, mappings=serializer.validated_data['entries'],
            )
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        return Response(self._preview(request, change))

    def _preview(self, request: Request, change: CropSpeciesChange) -> dict[str, Any]:
        preview = changes.build_species_change_preview(
            change, language_code=resolve_request_language(request),
        )
        if get_request_api_token(request) is not None:
            return _redacted_for_token(preview)
        return preview

    @action(detail=True, methods=['get'], url_path='preview')
    def preview(self, request: Request, pk: str | None = None) -> Response:
        """The read-only impact of committing the change, with its blockers."""
        change = get_object_or_404(self.get_queryset(), pk=pk)
        return Response(self._preview(request, change))

    @action(detail=True, methods=['post'], url_path='commit')
    def commit(self, request: Request, pk: str | None = None) -> Response:
        change = get_object_or_404(self.get_queryset(), pk=pk)
        try:
            change = changes.commit_species_change(change=change, user=request.user)
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        except PublicCropIdentityConflictError as error:
            return _identity_conflict_response(error)
        return Response(self._serialize(change, detail=True))

    @action(detail=True, methods=['post'], url_path='revert')
    def revert(self, request: Request, pk: str | None = None) -> Response:
        change = get_object_or_404(self.get_queryset(), pk=pk)
        try:
            change = changes.revert_species_change(change=change, user=request.user)
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        except PublicCropIdentityConflictError as error:
            return _identity_conflict_response(error)
        return Response(self._serialize(change, detail=True))

    @action(detail=True, methods=['post'], url_path='cancel')
    def cancel(self, request: Request, pk: str | None = None) -> Response:
        change = get_object_or_404(self.get_queryset(), pk=pk)
        try:
            change = changes.cancel_species_change(change=change, user=request.user)
        except changes.CropSpeciesChangeError as error:
            return _error_response(error)
        return Response(self._serialize(change, detail=True))
