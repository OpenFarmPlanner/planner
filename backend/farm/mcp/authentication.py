"""Bearer authentication, origin protection, and protocol throttling for ``/api/mcp/``."""

from __future__ import annotations

from urllib.parse import urlsplit

from django.conf import settings
from rest_framework import authentication, exceptions
from rest_framework.throttling import SimpleRateThrottle

from config.rate_limit_headers import RateLimitHeadersMixin
from farm.agent_api.authentication import AUTH_HEADER_KEYWORD, ProjectApiTokenAuthentication
from farm.models import (
    API_TOKEN_PREFIX,
    MCP_OAUTH_ACCESS_TOKEN_PREFIX,
    McpOAuthAccessToken,
    ProjectMembership,
    hash_mcp_token,
)

from .oauth import (
    mcp_resource_uri,
    normalize_resource_uri,
    origin_from_request,
    www_authenticate_header,
)


def _allowed_origins_for_request(request) -> set[str]:
    allowed = {origin_from_request(request).lower()}
    for origin in getattr(settings, 'CORS_ALLOWED_ORIGINS', ()):
        if origin:
            allowed.add(origin.strip().rstrip('/').lower())
    for origin in getattr(settings, 'MCP_ALLOWED_ORIGINS', ()):
        if origin:
            allowed.add(origin.strip().rstrip('/').lower())
    return allowed


def validate_mcp_origin(request) -> bool:
    """Validate the ``Origin`` header on MCP requests (DNS-rebinding protection).

    Non-browser MCP clients typically omit ``Origin`` and are permitted. When
    ``Origin`` is present, it must be an explicit ``http``/``https`` origin
    matching this server or an explicitly allowed origin.
    """
    raw_origin = (request.META.get('HTTP_ORIGIN') or '').strip()
    if not raw_origin:
        return True
    parsed = urlsplit(raw_origin)
    if parsed.scheme not in {'http', 'https'} or not parsed.netloc or parsed.path not in {'', '/'}:
        return False
    normalized = f'{parsed.scheme.lower()}://{parsed.netloc.lower()}'
    return normalized in _allowed_origins_for_request(request)


class McpBearerAuthentication(authentication.BaseAuthentication):
    """Authenticate ``/api/mcp/`` via MCP OAuth 2.1 tokens or ``ProjectApiToken``."""

    keyword = AUTH_HEADER_KEYWORD

    def authenticate(self, request):
        raw_token = self._extract_raw_bearer(request)
        if raw_token is None:
            return None
        if raw_token.startswith(MCP_OAUTH_ACCESS_TOKEN_PREFIX):
            return self._authenticate_oauth_token(request, raw_token)
        if raw_token.startswith(API_TOKEN_PREFIX):
            return ProjectApiTokenAuthentication().authenticate(request)
        raise exceptions.AuthenticationFailed('Invalid MCP bearer token.')

    def authenticate_header(self, request) -> str:
        """Return RFC 9728 ``WWW-Authenticate`` pointing to protected resource metadata."""
        header = authentication.get_authorization_header(request)
        error = 'invalid_token' if header else None
        return www_authenticate_header(request, error=error)

    def _extract_raw_bearer(self, request) -> str | None:
        header = authentication.get_authorization_header(request).split()
        if not header:
            return None
        if header[0].lower() != self.keyword.encode():
            raise exceptions.AuthenticationFailed('Bearer authentication is required.')
        if len(header) != 2:
            raise exceptions.AuthenticationFailed(
                'Invalid Authorization header. Expected "Bearer <token>".'
            )
        try:
            return header[1].decode('utf-8')
        except UnicodeError as exc:
            raise exceptions.AuthenticationFailed('Invalid MCP bearer token.') from exc

    def _authenticate_oauth_token(self, request, raw_token: str):
        token = (
            McpOAuthAccessToken.objects
            .select_related('grant__client', 'user', 'project')
            .filter(token_hash=hash_mcp_token(raw_token))
            .first()
        )
        if token is None or token.is_revoked or token.is_expired:
            raise exceptions.AuthenticationFailed('Invalid or expired MCP access token.')
        if not token.grant.client.is_active or not token.user.is_active:
            raise exceptions.AuthenticationFailed('Invalid or expired MCP access token.')
        if not token.project.is_active or token.project.deleted_at is not None:
            raise exceptions.AuthenticationFailed('Invalid or expired MCP access token.')
        expected_resource = normalize_resource_uri(mcp_resource_uri(request))
        if token.resource != expected_resource:
            raise exceptions.AuthenticationFailed('MCP access token audience mismatch.')
        if not ProjectMembership.objects.filter(
            user_id=token.user_id, project_id=token.project_id,
        ).exists():
            raise exceptions.AuthenticationFailed(
                'The token owner is no longer a member of the bound project.'
            )
        token.touch_last_used()
        return token.user, token


class McpProtocolRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Per-credential guard on outer MCP JSON-RPC requests (protocol methods)."""

    scope = 'mcp_protocol'

    def get_cache_key(self, request, view) -> str | None:
        auth = getattr(request, 'auth', None)
        if auth is None:
            return None
        ident = getattr(auth, 'read_throttle_ident', getattr(auth, 'pk', None))
        if ident is None:
            return None
        return self.cache_format % {'scope': self.scope, 'ident': ident}
