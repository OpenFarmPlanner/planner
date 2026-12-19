"""OAuth 2.1 metadata, registration, consent, token, revocation, and connection views."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlencode, urlsplit

from django.conf import settings
from django.http import HttpResponseRedirect
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.parsers import FormParser, JSONParser
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from farm.models import McpOAuthGrant, ProjectApiToken
from farm.project_context import get_user_memberships

from .oauth import (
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


class McpOAuthAuthorizeContextView(APIView):
    """Return validated OAuth client details and selectable projects for the consent screen."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes: list[type] = []

    @extend_schema(exclude=True)
    def get(self, request: Request) -> Response:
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
        })


class McpOAuthAuthorizeDecisionView(APIView):
    """Record explicit user approval or denial and return the validated callback redirect URL."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(exclude=True)
    def post(self, request: Request) -> Response:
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

        raw_project = data.get('project_id')
        try:
            project_id = int(raw_project)
        except (TypeError, ValueError):
            return _oauth_error_response(
                OAuthError('invalid_request', 'A valid project_id is required.'),
            )
        # Least privilege: without an explicit choice the grant is read-only (#2748).
        granted_scope = str(data.get('granted_scope') or ProjectApiToken.SCOPE_READ).strip()
        try:
            raw_code = issue_authorization_code(
                validated=validated,
                user=request.user,
                project_id=project_id,
                granted_scope=granted_scope,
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
    """Non-secret representation of a user's OAuth MCP connection."""

    client_id = serializers.CharField(source='client.client_id', read_only=True)
    client_name = serializers.CharField(source='client.client_name', read_only=True)
    client_uri = serializers.CharField(source='client.client_uri', read_only=True)
    project_name = serializers.CharField(source='project.name', read_only=True)
    status = serializers.CharField(read_only=True)

    class Meta:
        model = McpOAuthGrant
        fields = [
            'id',
            'client_id',
            'client_name',
            'client_uri',
            'project',
            'project_name',
            'scope',
            'status',
            'created_at',
            'last_used_at',
            'revoked_at',
        ]
        read_only_fields = fields


class McpOAuthConnectionViewSet(viewsets.ViewSet):
    """Session-only self-service listing and revocation of MCP OAuth connections."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return (
            McpOAuthGrant.objects
            .select_related('client', 'project')
            .filter(user=self.request.user)
        )

    @extend_schema(exclude=True)
    def list(self, request: Request) -> Response:
        connections = self.get_queryset()
        project_id = request.query_params.get('project')
        if project_id:
            try:
                connections = connections.filter(project_id=int(project_id))
            except ValueError:
                return Response(
                    {'project': ['A valid integer is required.']},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        return Response(McpOAuthConnectionSerializer(connections, many=True).data)

    @extend_schema(exclude=True)
    def destroy(self, request: Request, pk: str | None = None) -> Response:
        grant = get_object_or_404(self.get_queryset(), pk=pk)
        grant.revoke()
        return Response(McpOAuthConnectionSerializer(grant).data, status=status.HTTP_200_OK)
