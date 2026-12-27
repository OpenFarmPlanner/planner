"""Internal moderator-only notes on a crop-library contribution (#3166).

Session-only endpoints for active public library moderators:
- ``GET  /api/public-crops/contribution-notes/<id>/``
- ``POST /api/public-crops/contribution-notes/<id>/`` (``{"body"}``)
- ``DELETE /api/public-crops/contribution-notes/<id>/<note_id>/``

No ``api_token_actions`` or ``crop_library_token_actions`` are declared, so
every API token and MCP connection is refused. Every request checks
``is_moderator_browser_session(request)`` so former moderators lose access on
their very next request.
"""

from __future__ import annotations

from typing import Any

from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import permissions, status, viewsets
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from config.responses import api_error_response
from crops.agent_api.permissions import CropLibraryTokenAccessPermission
from crops.permissions import is_moderator_browser_session
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.models import (
    PublicCropChangeProposal,
    PublicCropChangeProposalInternalNote,
)
from farm.services import contribution_messages, contribution_notes

_NOTES_RESPONSE = OpenApiResponse(description='The internal notes of the contribution.')


def _not_found(detail: str = 'Contribution not found.') -> Response:
    return api_error_response(
        code='not_found', detail=detail, status_code=status.HTTP_404_NOT_FOUND,
    )


def _error_response(error: contribution_messages.ContributionMessageError) -> Response:
    extra: dict[str, Any] = dict(error.context)
    if error.field is not None:
        extra['field'] = error.field
    return api_error_response(
        code=error.code, detail=error.detail, status_code=error.status_code, **extra,
    )


def _request_body(request: Request) -> Any:
    data = request.data
    return data.get('body') if hasattr(data, 'get') else None


class ModeratorInternalNotesViewSet(viewsets.GenericViewSet):
    """Moderator browser-session-only internal notes on a contribution."""

    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]
    http_method_names = ['get', 'post', 'delete', 'head', 'options']

    @staticmethod
    def _guard(request: Request) -> Response | None:
        if request.auth is not None:
            return api_error_response(
                code='session_required',
                detail='Internal notes are available in the web app only.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        if not is_moderator_browser_session(request):
            return api_error_response(
                code='moderator_required',
                detail='Moderator privileges are required.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        return None

    @extend_schema(responses={200: _NOTES_RESPONSE, 201: _NOTES_RESPONSE})
    def notes(self, request: Request, pk: str | None = None) -> Response:
        """List internal notes (GET) or add one (POST)."""
        if (forbidden := self._guard(request)) is not None:
            return forbidden
        if request.method == 'POST':
            return self._create(request, pk)
        try:
            payload = contribution_notes.list_internal_notes(
                proposal_id=pk or '', user=request.user,
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        return Response(payload)

    def _create(self, request: Request, pk: str | None) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        try:
            payload = contribution_notes.add_internal_note(
                proposal_id=pk or '', user=request.user, body=_request_body(request),
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        except contribution_messages.ContributionMessageError as error:
            return _error_response(error)
        return Response(payload, status=status.HTTP_201_CREATED)

    @extend_schema(responses={200: _NOTES_RESPONSE})
    def destroy_note(
        self, request: Request, pk: str | None = None, note_id: str | None = None,
    ) -> Response:
        """Delete the caller's own internal note."""
        if (forbidden := self._guard(request)) is not None:
            return forbidden
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        try:
            payload = contribution_notes.delete_internal_note(
                proposal_id=pk or '', note_id=note_id or '', user=request.user,
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        except PublicCropChangeProposalInternalNote.DoesNotExist:
            return _not_found('Internal note not found.')
        except contribution_notes.InternalNotePermissionError:
            return api_error_response(
                code='not_note_author',
                detail='You can only delete your own internal notes.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        except contribution_messages.ContributionMessageError as error:
            return _error_response(error)
        return Response(payload)
