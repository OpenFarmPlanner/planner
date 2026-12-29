"""Private messages on a crop-library contribution (#2753), browser sessions only.

- ``ContributorMessagesViewSet`` (the contributor of the contribution):
  - ``GET /api/public-crops/my-contributions/<id>/messages/``
  - ``POST /api/public-crops/my-contributions/<id>/messages/`` (``{"body"}``)
- ``ModeratorMessagesViewSet`` (library moderators, checked on every request):
  - ``GET /api/public-crops/contribution-messages/<id>/``
  - ``POST /api/public-crops/contribution-messages/<id>/`` (``{"body"}``)
  - ``POST /api/public-crops/contribution-messages/<id>/mark-done/``

Neither view declares ``api_token_actions`` or ``crop_library_token_actions``,
so the token surface middlewares and permissions refuse every API token and
MCP client; ``_session_only`` refuses any other credential as well. Project
admins reach neither: the contributor view only finds the caller's own
contributions. See docs/account-trust-levels.md.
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
from crops.permissions import is_public_library_moderator
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.crops.moderation import library_contributions_disabled_for_request
from farm.crops.serializers.public import PublicCropChangeProposalSerializer
from farm.models import PublicCropChangeProposal
from farm.services import contribution_messages

_THREAD_RESPONSE = OpenApiResponse(
    description=(
        'The thread of the contribution: messages and, at its place in time, the decision. '
        'A partial approval always has a decision entry, with the outcome per field group '
        'in ``groups``.'
    ),
)


def _not_found() -> Response:
    return api_error_response(
        code='not_found', detail='Contribution not found.', status_code=status.HTTP_404_NOT_FOUND,
    )


def _message_error_response(error: contribution_messages.ContributionMessageError) -> Response:
    extra: dict[str, Any] = dict(error.context)
    if error.field is not None:
        extra['field'] = error.field
    return api_error_response(
        code=error.code, detail=error.detail, status_code=error.status_code, **extra,
    )


def _request_body(request: Request) -> Any:
    """The ``body`` input; a non-object payload yields ``None`` (refused as invalid)."""
    data = request.data
    return data.get('body') if hasattr(data, 'get') else None


class _SessionMessagesViewSet(viewsets.GenericViewSet):
    """Shared guards: a signed-in browser session, never a token."""

    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]
    http_method_names = ['get', 'post', 'head', 'options']

    @staticmethod
    def _session_only(request: Request) -> Response | None:
        if request.auth is None:
            return None
        return api_error_response(
            code='session_required',
            detail='Contribution messages are available in the web app only.',
            status_code=status.HTTP_403_FORBIDDEN,
        )

    @staticmethod
    def _send_forbidden(request: Request) -> Response | None:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        return library_contributions_disabled_for_request(request)


class ContributorMessagesViewSet(_SessionMessagesViewSet):
    """The contributor's side of the thread on their own contribution."""

    @extend_schema(responses={200: _THREAD_RESPONSE, 201: _THREAD_RESPONSE})
    def thread(self, request: Request, pk: str | None = None) -> Response:
        """Read the thread (GET) or send a reply to the moderators (POST)."""
        if (forbidden := self._session_only(request)) is not None:
            return forbidden
        if request.method == 'POST':
            return self._send(request, pk)
        try:
            proposal = contribution_messages.own_contribution(request.user, pk or '')
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        return Response(contribution_messages.contributor_thread(proposal, request.user))

    def _send(self, request: Request, pk: str | None) -> Response:
        if (forbidden := self._send_forbidden(request)) is not None:
            return forbidden
        try:
            thread = contribution_messages.send_contributor_message(
                proposal_id=pk or '', user=request.user, body=_request_body(request),
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        except contribution_messages.ContributionMessageError as error:
            return _message_error_response(error)
        return Response(thread, status=status.HTTP_201_CREATED)


class ModeratorMessagesViewSet(_SessionMessagesViewSet):
    """The moderators' side: read, ask or answer, and mark a reply as done."""

    def _guard(self, request: Request) -> Response | None:
        if (forbidden := self._session_only(request)) is not None:
            return forbidden
        if is_public_library_moderator(request.user):
            return None
        return api_error_response(
            code='moderator_required',
            detail='Moderator privileges are required.',
            status_code=status.HTTP_403_FORBIDDEN,
        )

    @extend_schema(responses={200: _THREAD_RESPONSE, 201: _THREAD_RESPONSE})
    def thread(self, request: Request, pk: str | None = None) -> Response:
        """Read the thread with the contribution (GET) or send a question or message (POST)."""
        if (forbidden := self._guard(request)) is not None:
            return forbidden
        if request.method == 'POST':
            return self._send(request, pk)
        try:
            proposal = contribution_messages.moderated_contribution(pk or '')
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        payload = contribution_messages.moderator_thread(proposal, request.user)
        from farm.services.contribution_notes import resolve_internal_note_notifications_for_user

        resolve_internal_note_notifications_for_user(proposal.pk, request.user.pk)
        payload['proposal'] = PublicCropChangeProposalSerializer(
            proposal, context={'request': request},
        ).data
        return Response(payload)

    def _send(self, request: Request, pk: str | None) -> Response:
        if (forbidden := self._send_forbidden(request)) is not None:
            return forbidden
        try:
            thread = contribution_messages.send_moderator_message(
                proposal_id=pk or '', user=request.user, body=_request_body(request),
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        except contribution_messages.ContributionMessageError as error:
            return _message_error_response(error)
        return Response(thread, status=status.HTTP_201_CREATED)

    @extend_schema(request=None, responses={200: _THREAD_RESPONSE})
    def mark_done(self, request: Request, pk: str | None = None) -> Response:
        """Mark the contributor's waiting replies as done, for every moderator."""
        if (forbidden := self._guard(request)) is not None:
            return forbidden
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        try:
            thread = contribution_messages.mark_replies_handled(
                proposal_id=pk or '', user=request.user,
            )
        except PublicCropChangeProposal.DoesNotExist:
            return _not_found()
        return Response(thread)
