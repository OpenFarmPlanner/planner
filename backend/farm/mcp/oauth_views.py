"""OAuth 2.1 metadata, registration, consent, token, revocation, and connection views."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlencode, urlsplit

from django.conf import settings
from django.db import transaction
from django.http import HttpResponseRedirect
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.parsers import FormParser, JSONParser
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.responses import api_error_response
from crops.permissions import is_public_library_moderator
from farm.models import McpOAuthGrant, ProjectApiToken
from farm.project_context import get_user_memberships
from farm.services.mcp_connections import (
    ProjectSelectionError,
    parse_project_selection,
    prefetch_live_grant_projects,
    require_member_projects,
    set_grant_projects,
)

from .oauth import (
    SUPPORTED_SCOPES,
    OAuthError,
    authorization_server_metadata,
    build_callback_url,
    exchange_authorization_code,
    exchange_refresh_token,
    issue_authorization_code,
    protected_resource_metadata,
    register_oauth_client,
    revoke_oauth_token,
    validate_authorize_params,
)

MAX_REGISTRATION_BYTES = 16 * 1024


def _no_store_response(data: Any, *, status_code: int = 200) -> Response:
    response = Response(data, status=status_code)
    response['Cache-Control'] = 'no-store'
    response['Pragma'] = 'no-cache'
    return response


def _oauth_error_response(exc: OAuthError) -> Response:
    return _no_store_response(exc.to_dict(), status_code=exc.status_code)


def _frontend_authorize_url(query_params: dict[str, str]) -> str:
    prefix = getattr(settings, 'URL_PREFIX', '').strip('/')
    base = f'/{prefix}/app/mcp/authorize' if prefix else '/app/mcp/authorize'
    return f'{base}?{urlencode(query_params)}'


def _extract_authorize_param_dict(source: Any) -> dict[str, str]:
    keys = (
        'client_id',
        'redirect_uri',
        'response_type',
        'code_challenge',
        'code_challenge_method',
        'scope',
        'state',
        'resource',
    )
    return {key: str(source.get(key) or '') for key in keys}


class McpProtectedResourceMetadataView(APIView):
    """RFC 9728 OAuth 2.0 Protected Resource Metadata for the MCP endpoint."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    throttle_classes: list[type] = []

    @extend_schema(exclude=True)
    def get(self, request: Request) -> Response:
        return Response(protected_resource_metadata(request))


class McpAuthorizationServerMetadataView(APIView):
    """RFC 8414 OAuth 2.0 Authorization Server Metadata for the MCP endpoint."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    throttle_classes: list[type] = []

    @extend_schema(exclude=True)
    def get(self, request: Request) -> Response:
        return Response(authorization_server_metadata(request))


class McpOAuthRegisterView(APIView):
    """RFC 7591 dynamic registration for public PKCE MCP clients."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'mcp_oauth_register'

    @extend_schema(exclude=True)
    def post(self, request: Request) -> Response:
        raw_body = request._request.body
        if len(raw_body) > MAX_REGISTRATION_BYTES:
            return _no_store_response(
                {'error': 'invalid_client_metadata', 'error_description': 'Payload too large.'},
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )
        try:
            payload = json.loads(raw_body.decode('utf-8')) if raw_body else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            return _no_store_response(
                {'error': 'invalid_client_metadata', 'error_description': 'Invalid JSON payload.'},
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        try:
            client = register_oauth_client(payload)
        except OAuthError as exc:
            return _oauth_error_response(exc)
        return _no_store_response(
            {
                'client_id': client.client_id,
                'client_name': client.client_name,
                'redirect_uris': client.redirect_uris,
                'client_uri': client.client_uri,
                'token_endpoint_auth_method': client.token_endpoint_auth_method,
                'grant_types': ['authorization_code', 'refresh_token'],
                'response_types': ['code'],
                'client_id_issued_at': int(client.created_at.timestamp()),
            },
            status_code=status.HTTP_201_CREATED,
        )


class McpOAuthAuthorizeView(APIView):
    """OAuth 2.1 authorization entry point; validates params before consent UI redirect."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    throttle_classes: list[type] = []

    @extend_schema(exclude=True)
    def get(self, request: Request):
        params = _extract_authorize_param_dict(request.query_params)
        try:
            validated = validate_authorize_params(params, request)
        except OAuthError as exc:
            return _oauth_error_response(exc)
        forwarded = {
            'client_id': validated.client.client_id,
            'redirect_uri': validated.redirect_uri,
            'response_type': 'code',
            'code_challenge': validated.code_challenge,
            'code_challenge_method': validated.code_challenge_method,
            'scope': params.get('scope', ''),
            'state': validated.state,
            'resource': validated.resource,
        }
        response = HttpResponseRedirect(_frontend_authorize_url(forwarded))
        response['Cache-Control'] = 'no-store'
        return response


def _reject_agent_session(request: Request) -> Response | None:
    if request.session.get('agent_mode'):
        return api_error_response(
            code='agent_session_forbidden',
            detail='Agent sessions cannot manage MCP connections.',
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return None


class McpOAuthAuthorizeContextView(APIView):
    """Return validated OAuth client details and selectable projects for the consent screen."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes: list[type] = []

    @extend_schema(exclude=True)
    def get(self, request: Request) -> Response:
        blocked = _reject_agent_session(request)
        if blocked is not None:
            return blocked
        params = _extract_authorize_param_dict(request.query_params)
        try:
            validated = validate_authorize_params(params, request)
        except OAuthError as exc:
            return _oauth_error_response(exc)
        memberships = get_user_memberships(request.user)
        projects = [
            {'id': membership.project_id, 'name': membership.project.name}
            for membership in memberships
        ]
        redirect_host = urlsplit(validated.redirect_uri).netloc
        client = validated.client
        # The name in a metadata document is self-asserted; its host is verified.
        client_id_host = urlsplit(client.client_id).netloc if client.uses_metadata_document else ''
        return _no_store_response({
            'client_id': client.client_id,
            'client_name': client.client_name,
            'client_id_host': client_id_host,
            'client_uri': client.client_uri,
            'redirect_uri': validated.redirect_uri,
            'redirect_host': redirect_host,
            'requested_scope': validated.requested_scope,
            'allowed_scopes': list(validated.allowed_scopes),
            'resource': validated.resource,
            'state': validated.state,
            'projects': projects,
            # Only a moderator is offered the moderation queue switch (#2750).
            'can_read_library_moderation': is_public_library_moderator(request.user),
        })


def _decision_projects(data: dict[str, Any]) -> Any:
    """The selected projects of a consent decision, ``[{"project_id", "scope"}]``.

    Deprecated shim (#2752): a consent page loaded before the multi-project release
    posts a single ``project_id`` with an optional ``granted_scope``. It can go once
    no consent page from before that release can still be open (a few hours after
    the deploy; the OAuth request it belongs to expires long before).
    """
    if 'projects' in data or 'project_id' not in data:
        return data.get('projects')
    raw_project = data.get('project_id')
    if isinstance(raw_project, bool):
        return None
    try:
        project_id = int(raw_project)
    except (TypeError, ValueError):
        return None
    # Least privilege: without an explicit choice the grant is read-only (#2748).
    scope = str(data.get('granted_scope') or ProjectApiToken.SCOPE_READ).strip()
    return [{'project_id': project_id, 'scope': scope}]


class McpOAuthAuthorizeDecisionView(APIView):
    """Record explicit user approval or denial and return the validated callback redirect URL."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(exclude=True)
    def post(self, request: Request) -> Response:
        blocked = _reject_agent_session(request)
        if blocked is not None:
            return blocked
        data = request.data if isinstance(request.data, dict) else {}
        params = _extract_authorize_param_dict(data)
        try:
            validated = validate_authorize_params(params, request)
        except OAuthError as exc:
            return _oauth_error_response(exc)

        decision = str(data.get('decision') or '').strip().lower()
        if decision == 'deny':
            callback_params = {'error': 'access_denied'}
            if validated.state:
                callback_params['state'] = validated.state
            return _no_store_response({
                'redirect_url': build_callback_url(validated.redirect_uri, callback_params),
            })
        if decision != 'approve':
            return _oauth_error_response(
                OAuthError('invalid_request', 'Decision must be approve or deny.'),
            )

        auto_add = data.get('auto_add_new_projects', False)
        moderation_read = data.get('library_moderation_read', False)
        moderation_suggest = data.get('library_moderation_suggest', False)
        for name, value in (
            ('auto_add_new_projects', auto_add),
            ('library_moderation_read', moderation_read),
            ('library_moderation_suggest', moderation_suggest),
        ):
            if not isinstance(value, bool):
                return _oauth_error_response(
                    OAuthError('invalid_request', f'{name} must be a boolean.'),
                )
        try:
            raw_code = issue_authorization_code(
                validated=validated,
                user=request.user,
                raw_projects=_decision_projects(data),
                auto_add_new_projects=auto_add,
                library_moderation_read=moderation_read,
                library_moderation_suggest=moderation_suggest,
            )
        except OAuthError as exc:
            return _oauth_error_response(exc)

        callback_params = {'code': raw_code}
        if validated.state:
            callback_params['state'] = validated.state
        return _no_store_response({
            'redirect_url': build_callback_url(validated.redirect_uri, callback_params),
        })


class McpOAuthTokenView(APIView):
    """OAuth 2.1 token endpoint supporting authorization_code (PKCE S256) and refresh_token."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    parser_classes = [FormParser, JSONParser]
    throttle_scope = 'mcp_oauth_token'

    @extend_schema(exclude=True)
    def post(self, request: Request) -> Response:
        data = request.data if isinstance(request.data, dict) else {}
        grant_type = str(data.get('grant_type') or '').strip()
        client_id = str(data.get('client_id') or '').strip()
        raw_resource = str(data.get('resource') or '').strip() or None
        try:
            if grant_type == 'authorization_code':
                payload = exchange_authorization_code(
                    client_id=client_id,
                    raw_code=str(data.get('code') or '').strip(),
                    redirect_uri=str(data.get('redirect_uri') or '').strip(),
                    code_verifier=str(data.get('code_verifier') or '').strip(),
                    raw_resource=raw_resource,
                    request=request,
                )
            elif grant_type == 'refresh_token':
                payload = exchange_refresh_token(
                    client_id=client_id,
                    raw_refresh_token=str(data.get('refresh_token') or '').strip(),
                    raw_resource=raw_resource,
                    request=request,
                )
            else:
                raise OAuthError(
                    'unsupported_grant_type',
                    'Supported grant types are authorization_code and refresh_token.',
                )
        except OAuthError as exc:
            return _oauth_error_response(exc)
        return _no_store_response(payload)


class McpOAuthRevokeView(APIView):
    """RFC 7009 token revocation endpoint for MCP OAuth clients."""

    authentication_classes: list[type] = []
    permission_classes = [permissions.AllowAny]
    parser_classes = [FormParser, JSONParser]
    throttle_scope = 'mcp_oauth_revoke'

    @extend_schema(exclude=True)
    def post(self, request: Request) -> Response:
        data = request.data if isinstance(request.data, dict) else {}
        try:
            revoke_oauth_token(
                client_id=str(data.get('client_id') or '').strip(),
                raw_token=str(data.get('token') or '').strip(),
            )
        except OAuthError as exc:
            return _oauth_error_response(exc)
        return _no_store_response({})


class McpOAuthConnectionSerializer(serializers.ModelSerializer):
    """Non-secret representation of a user's OAuth MCP connection.

    ``projects`` lists only the projects the connection reaches right now, so it
    expects the grants to carry ``live_projects`` (``prefetch_live_grant_projects``).
    ``library_moderation_read`` is the moderation queue access in effect: the
    connection's switch while its user is a moderator (#2750), and
    ``library_moderation_suggest`` the suggestion access in effect, which also
    needs the queue access (#2751); both need ``is_moderator`` in the context.
    """

    client_id = serializers.CharField(source='client.client_id', read_only=True)
    client_name = serializers.CharField(source='client.client_name', read_only=True)
    client_uri = serializers.CharField(source='client.client_uri', read_only=True)
    projects = serializers.SerializerMethodField()
    library_moderation_read = serializers.SerializerMethodField()
    library_moderation_suggest = serializers.SerializerMethodField()
    status = serializers.CharField(read_only=True)

    class Meta:
        model = McpOAuthGrant
        fields = [
            'id',
            'client_id',
            'client_name',
            'client_uri',
            'projects',
            'auto_add_new_projects',
            'library_moderation_read',
            'library_moderation_suggest',
            'status',
            'created_at',
            'last_used_at',
            'revoked_at',
        ]
        read_only_fields = fields

    def get_projects(self, grant: McpOAuthGrant) -> list[dict[str, Any]]:
        return [
            {'id': row.project_id, 'name': row.project.name, 'scope': row.scope}
            for row in grant.live_projects
        ]

    def get_library_moderation_read(self, grant: McpOAuthGrant) -> bool:
        return bool(grant.library_moderation_read and self.context.get('is_moderator'))

    def get_library_moderation_suggest(self, grant: McpOAuthGrant) -> bool:
        return bool(grant.library_moderation_suggest and self.get_library_moderation_read(grant))


class McpOAuthConnectionUpdateSerializer(serializers.Serializer):
    """The project selection of an edited connection (#2752)."""

    projects = serializers.JSONField()
    auto_add_new_projects = serializers.BooleanField()
    # Optional: left unchanged when omitted, so a client that does not know the
    # switch cannot turn it off by accident (#2750).
    library_moderation_read = serializers.BooleanField(required=False)
    # Optional like the queue access; needs it, and switching the queue access
    # off switches this off too (#2751).
    library_moderation_suggest = serializers.BooleanField(required=False)

    def validate_projects(self, value: Any) -> dict[int, str]:
        try:
            selection = parse_project_selection(value, allowed_scopes=SUPPORTED_SCOPES)
            require_member_projects(self.context['user'], selection)
        except ProjectSelectionError as exc:
            raise serializers.ValidationError(exc.message, code=exc.code) from exc
        return selection

    def validate_library_moderation_read(self, value: bool) -> bool:
        if value and not is_public_library_moderator(self.context['user']):
            raise serializers.ValidationError(
                'Only crop-library moderators can allow moderation queue read access.',
                code='not_a_moderator',
            )
        return value

    def validate_library_moderation_suggest(self, value: bool) -> bool:
        if value and not is_public_library_moderator(self.context['user']):
            raise serializers.ValidationError(
                'Only crop-library moderators can allow suggested decisions.',
                code='not_a_moderator',
            )
        return value


def _moderation_switches(grant: McpOAuthGrant, data: dict[str, Any]) -> list[str]:
    """Apply the moderation switches of an edit to ``grant``; return the changed fields.

    Suggestions need the queue access: turning the queue access off turns them
    off, and turning them on without it is refused (#2751).
    """
    changed: list[str] = []
    if 'library_moderation_read' in data:
        grant.library_moderation_read = data['library_moderation_read']
        changed.append('library_moderation_read')
    if 'library_moderation_suggest' in data:
        if data['library_moderation_suggest'] and not grant.library_moderation_read:
            raise serializers.ValidationError({
                'library_moderation_suggest': [
                    'Suggested decisions need moderation queue read access.',
                ],
            })
        grant.library_moderation_suggest = data['library_moderation_suggest']
        changed.append('library_moderation_suggest')
    if not grant.library_moderation_read and grant.library_moderation_suggest:
        grant.library_moderation_suggest = False
        changed.append('library_moderation_suggest')
    return list(dict.fromkeys(changed))


class McpOAuthConnectionViewSet(viewsets.ViewSet):
    """Session-only self-service listing, editing and revocation of MCP OAuth connections.

    Every lookup is filtered by the signed-in user, and the session-only
    authentication keeps API tokens and MCP connections themselves out (#2752).
    """

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return (
            McpOAuthGrant.objects
            .select_related('client')
            .prefetch_related(prefetch_live_grant_projects(self.request.user.pk))
            .filter(user=self.request.user)
        )

    def _serialize(self, connections: Any, *, many: bool = False) -> Any:
        context = {'is_moderator': is_public_library_moderator(self.request.user)}
        return McpOAuthConnectionSerializer(connections, many=many, context=context).data

    @extend_schema(exclude=True)
    def list(self, request: Request) -> Response:
        blocked = _reject_agent_session(request)
        if blocked is not None:
            return blocked
        connections = self.get_queryset()
        project_id = request.query_params.get('project')
        if project_id:
            try:
                connections = connections.filter(
                    grant_projects__project_id=int(project_id),
                    grant_projects__project__is_active=True,
                    grant_projects__project__deleted_at__isnull=True,
                ).distinct()
            except ValueError:
                return Response(
                    {'project': ['A valid integer is required.']},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        return Response(self._serialize(connections, many=True))

    @extend_schema(exclude=True)
    def partial_update(self, request: Request, pk: str | None = None) -> Response:
        blocked = _reject_agent_session(request)
        if blocked is not None:
            return blocked
        grant = get_object_or_404(self.get_queryset(), pk=pk)
        if grant.is_revoked:
            return api_error_response(
                code='connection_revoked',
                detail='A revoked connection cannot be edited.',
                status_code=status.HTTP_409_CONFLICT,
            )
        serializer = McpOAuthConnectionUpdateSerializer(
            data=request.data, context={'user': request.user},
        )
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            locked = McpOAuthGrant.objects.select_for_update().get(pk=grant.pk)
            if locked.is_revoked:
                return api_error_response(
                    code='connection_revoked',
                    detail='A revoked connection cannot be edited.',
                    status_code=status.HTTP_409_CONFLICT,
                )
            try:
                require_member_projects(request.user, serializer.validated_data['projects'])
            except ProjectSelectionError as exc:
                return api_error_response(
                    code=exc.code,
                    detail=exc.message,
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            switched = _moderation_switches(locked, serializer.validated_data)
            set_grant_projects(locked, serializer.validated_data['projects'])
            locked.auto_add_new_projects = serializer.validated_data['auto_add_new_projects']
            locked.save(update_fields=['auto_add_new_projects', 'updated_at', *switched])
        updated = self.get_queryset().get(pk=grant.pk)
        return Response(self._serialize(updated), status=status.HTTP_200_OK)

    @extend_schema(exclude=True)
    def destroy(self, request: Request, pk: str | None = None) -> Response:
        blocked = _reject_agent_session(request)
        if blocked is not None:
            return blocked
        grant = get_object_or_404(self.get_queryset(), pk=pk)
        grant.revoke()
        return Response(self._serialize(grant), status=status.HTTP_200_OK)
