"""OAuth 2.1 + PKCE S256 helpers for the remote MCP server (RFC 8414, 8707, 9728, 7591)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode, urlsplit, urlunsplit

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from crops.permissions import is_public_library_moderator
from farm.models import (
    MCP_OAUTH_ACCESS_TOKEN_PREFIX,
    MCP_OAUTH_REFRESH_TOKEN_PREFIX,
    McpOAuthAccessToken,
    McpOAuthAuthorizationCode,
    McpOAuthClient,
    McpOAuthGrant,
    McpOAuthRefreshToken,
    ProjectApiToken,
    hash_mcp_token,
)
from farm.services.mcp_connections import (
    SCOPE_RANK,
    ProjectSelectionError,
    connected_projects,
    highest_scope,
    parse_project_selection,
    require_member_projects,
    set_grant_projects,
)

SUPPORTED_SCOPES = (
    ProjectApiToken.SCOPE_READ,
    ProjectApiToken.SCOPE_WRITE,
    ProjectApiToken.SCOPE_DELETE,
)
LOOPBACK_HOSTS = frozenset({'localhost', '127.0.0.1', '::1'})
PKCE_CHALLENGE_RE = re.compile(r'^[A-Za-z0-9\-_]{43,128}$')
PKCE_VERIFIER_RE = re.compile(r'^[A-Za-z0-9\-._~]{43,128}$')
MAX_REDIRECT_URIS = 10
MAX_URI_LENGTH = 512
MAX_CLIENT_NAME_LENGTH = 120
MAX_STATE_LENGTH = 512


class OAuthError(Exception):
    """Structured OAuth 2.1 error carrying the RFC error code and HTTP status."""

    def __init__(self, error: str, description: str, *, status_code: int = 400) -> None:
        super().__init__(description)
        self.error = error
        self.description = description
        self.status_code = status_code

    def to_dict(self) -> dict[str, str]:
        return {'error': self.error, 'error_description': self.description}


@dataclass(frozen=True)
class ValidatedAuthorizeRequest:
    """Validated parameters of an OAuth 2.1 authorization request."""

    client: McpOAuthClient
    redirect_uri: str
    code_challenge: str
    code_challenge_method: str
    requested_scope: str
    allowed_scopes: tuple[str, ...]
    state: str
    resource: str


def api_path_prefix() -> str:
    """Return the deployment API path prefix without trailing slash."""
    prefix = getattr(settings, 'URL_PREFIX', '').strip('/')
    return f'/{prefix}/api' if prefix else '/api'


def origin_from_request(request) -> str:
    """Return the canonical ``scheme://host[:port]`` origin for ``request``."""
    return request.build_absolute_uri('/').rstrip('/')


def mcp_resource_uri(request) -> str:
    """Return the canonical resource URI identifying the remote MCP server."""
    return f'{origin_from_request(request)}{api_path_prefix()}/mcp'


def oauth_issuer_uri(request) -> str:
    """Return the OAuth 2.1 authorization server issuer identifier."""
    return mcp_resource_uri(request)


def protected_resource_metadata_url(request) -> str:
    """Return the RFC 9728 metadata URL hosted under ``/api/mcp/``."""
    return f'{mcp_resource_uri(request)}/.well-known/oauth-protected-resource'


def www_authenticate_header(request, *, error: str | None = None) -> str:
    """Build the RFC 9728 ``WWW-Authenticate`` challenge for 401 MCP responses."""
    parts = [f'resource_metadata="{protected_resource_metadata_url(request)}"']
    if error:
        parts.append(f'error="{error}"')
    parts.append(f'scope="{" ".join(SUPPORTED_SCOPES)}"')
    return f'Bearer {", ".join(parts)}'


def protected_resource_metadata(request) -> dict[str, Any]:
    """Return the RFC 9728 OAuth 2.0 Protected Resource Metadata document."""
    resource = mcp_resource_uri(request)
    return {
        'resource': resource,
        'authorization_servers': [oauth_issuer_uri(request)],
        'scopes_supported': list(SUPPORTED_SCOPES),
        'bearer_methods_supported': ['header'],
        'resource_name': 'OpenFarmPlanner MCP Server',
        'resource_documentation': f'{origin_from_request(request)}{api_path_prefix()}/docs/',
    }


def authorization_server_metadata(request) -> dict[str, Any]:
    """Return the RFC 8414 OAuth 2.0 Authorization Server Metadata document."""
    base = mcp_resource_uri(request)
    return {
        'issuer': oauth_issuer_uri(request),
        'authorization_endpoint': f'{base}/oauth/authorize/',
        'token_endpoint': f'{base}/oauth/token/',
        'registration_endpoint': f'{base}/oauth/register/',
        'revocation_endpoint': f'{base}/oauth/revoke/',
        'response_types_supported': ['code'],
        'grant_types_supported': ['authorization_code', 'refresh_token'],
        'token_endpoint_auth_methods_supported': ['none'],
        'revocation_endpoint_auth_methods_supported': ['none'],
        'code_challenge_methods_supported': ['S256'],
        'client_id_metadata_document_supported': True,
        'scopes_supported': list(SUPPORTED_SCOPES),
        'service_documentation': f'{origin_from_request(request)}{api_path_prefix()}/docs/',
    }


def normalize_resource_uri(raw_resource: str) -> str:
    """Normalize an RFC 8707 resource URI for strict audience comparison."""
    text = (raw_resource or '').strip()
    if not text or len(text) > MAX_URI_LENGTH:
        raise OAuthError('invalid_target', 'Invalid resource URI.')
    parsed = _safe_urlsplit(text, OAuthError('invalid_target', 'Invalid resource URI.'))
    if parsed.scheme not in {'http', 'https'} or not parsed.netloc:
        raise OAuthError('invalid_target', 'Invalid resource URI.')
    if parsed.query or parsed.fragment or parsed.username or parsed.password:
        raise OAuthError('invalid_target', 'Resource URI must not contain query or fragment.')
    clean_path = parsed.path.rstrip('/')
    return urlunsplit((parsed.scheme.lower(), parsed.netloc.lower(), clean_path, '', ''))


def resource_matches_request(raw_resource: str | None, request) -> str:
    """Validate optional RFC 8707 ``resource`` against this MCP server."""
    expected = normalize_resource_uri(mcp_resource_uri(request))
    if not raw_resource:
        return expected
    normalized = normalize_resource_uri(raw_resource)
    if normalized != expected:
        raise OAuthError('invalid_target', 'Resource URI does not match this MCP server.')
    return expected


def _safe_urlsplit(value: str, error: OAuthError):
    """Split a URL, mapping the ``ValueError`` of malformed hosts to ``error``."""
    try:
        return urlsplit(value)
    except ValueError as exc:
        raise error from exc


def _contains_control_or_whitespace(value: str) -> bool:
    return any(ord(ch) < 33 or ord(ch) == 127 for ch in value)


def validate_redirect_uri(uri: Any) -> str:
    """Validate a redirect URI: HTTPS or loopback HTTP only, no fragment or credentials."""
    if not isinstance(uri, str) or not uri or len(uri) > MAX_URI_LENGTH:
        raise OAuthError('invalid_redirect_uri', 'Redirect URI must be a non-empty URL string.')
    if _contains_control_or_whitespace(uri):
        raise OAuthError('invalid_redirect_uri', 'Redirect URI contains invalid characters.')
    parsed = _safe_urlsplit(
        uri, OAuthError('invalid_redirect_uri', 'Redirect URI format is not allowed.'),
    )
    if parsed.fragment or parsed.username or parsed.password or not parsed.hostname:
        raise OAuthError('invalid_redirect_uri', 'Redirect URI format is not allowed.')
    scheme = parsed.scheme.lower()
    host = parsed.hostname.lower()
    if scheme == 'https':
        return uri
    if scheme == 'http' and host in LOOPBACK_HOSTS:
        return uri
    raise OAuthError(
        'invalid_redirect_uri',
        'Redirect URIs must use https or a loopback http origin.',
    )


def _loopback_redirect_key(uri: str) -> tuple[str, str, str] | None:
    """Return the port-free identity of a loopback http redirect URI, else None."""
    try:
        parsed = urlsplit(uri)
        _port = parsed.port
    except ValueError:
        return None
    host = (parsed.hostname or '').lower()
    if parsed.scheme.lower() != 'http' or host not in LOOPBACK_HOSTS:
        return None
    return host, parsed.path, parsed.query


def redirect_uri_is_registered(uri: str, registered_uris: Any) -> bool:
    """Match ``uri`` exactly, or a loopback URI on any port (RFC 8252 section 7.3).

    Native clients such as Claude Code listen on an ephemeral port, so a loopback
    redirect matches when only the port differs. ``localhost`` is accepted the same
    way because Claude Code registers it next to ``127.0.0.1``.
    """
    if not isinstance(registered_uris, list | tuple):
        return False
    if uri in registered_uris:
        return True
    requested = _loopback_redirect_key(uri)
    if requested is None:
        return False
    return any(_loopback_redirect_key(item) == requested for item in registered_uris)


def validate_client_uri(uri: Any) -> str:
    """Validate an optional informational ``client_uri`` (HTTPS only)."""
    if uri in (None, ''):
        return ''
    if (
        not isinstance(uri, str)
        or len(uri) > MAX_URI_LENGTH
        or _contains_control_or_whitespace(uri)
    ):
        raise OAuthError('invalid_client_metadata', 'Invalid client_uri.')
    parsed = _safe_urlsplit(uri, OAuthError('invalid_client_metadata', 'Invalid client_uri.'))
    if (
        parsed.scheme.lower() != 'https'
        or not parsed.hostname
        or parsed.username
        or parsed.password
    ):
        raise OAuthError('invalid_client_metadata', 'client_uri must be a valid https URL.')
    return uri


def parse_requested_scope(raw_scope: str | None) -> tuple[str, tuple[str, ...]]:
    """Parse an OAuth ``scope`` string into ``(max_scope, selectable_scopes)``."""
    if not raw_scope or not raw_scope.strip():
        return ProjectApiToken.SCOPE_READ, SUPPORTED_SCOPES
    tokens = raw_scope.strip().split()
    unknown = [token for token in tokens if token not in SCOPE_RANK]
    if unknown:
        raise OAuthError('invalid_scope', 'Unsupported OAuth scope requested.')
    max_scope = max(tokens, key=lambda item: SCOPE_RANK[item])
    selectable = tuple(
        scope for scope in SUPPORTED_SCOPES if SCOPE_RANK[scope] <= SCOPE_RANK[max_scope]
    )
    return max_scope, selectable


def validate_code_challenge(challenge: str, method: str) -> None:
    """Require PKCE S256 with a RFC 7636-compliant challenge string."""
    if method != 'S256':
        raise OAuthError('invalid_request', 'PKCE code_challenge_method must be S256.')
    if not challenge or not PKCE_CHALLENGE_RE.match(challenge):
        raise OAuthError('invalid_request', 'Invalid PKCE code_challenge.')


def verify_pkce_s256(code_verifier: str, expected_challenge: str) -> bool:
    """Return True when ``code_verifier`` matches the stored S256 challenge."""
    if not isinstance(code_verifier, str) or not PKCE_VERIFIER_RE.match(code_verifier):
        return False
    digest = hashlib.sha256(code_verifier.encode('ascii')).digest()
    computed = base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')
    return hmac.compare_digest(computed, expected_challenge)


def _validate_registration_lists(payload: dict[str, Any]) -> None:
    grant_types = payload.get('grant_types')
    if grant_types is not None:
        if not isinstance(grant_types, list) or not set(grant_types).issubset(
            {'authorization_code', 'refresh_token'}
        ):
            raise OAuthError('invalid_client_metadata', 'Unsupported grant_types.')
    response_types = payload.get('response_types')
    if response_types is not None:
        if not isinstance(response_types, list) or not set(response_types).issubset({'code'}):
            raise OAuthError('invalid_client_metadata', 'Unsupported response_types.')


def register_oauth_client(payload: Any) -> McpOAuthClient:
    """Validate RFC 7591 metadata and persist a public PKCE OAuth client."""
    if not isinstance(payload, dict):
        raise OAuthError('invalid_client_metadata', 'Registration payload must be a JSON object.')
    auth_method = payload.get('token_endpoint_auth_method', 'none')
    if auth_method != 'none':
        raise OAuthError(
            'invalid_client_metadata',
            'Only public PKCE clients (token_endpoint_auth_method=none) are supported.',
        )
    _validate_registration_lists(payload)
    raw_name = str(payload.get('client_name') or '').strip()
    if not raw_name or len(raw_name) > MAX_CLIENT_NAME_LENGTH:
        raise OAuthError('invalid_client_metadata', 'client_name must be 1 to 120 characters.')
    raw_uris = payload.get('redirect_uris')
    if not isinstance(raw_uris, list) or not (1 <= len(raw_uris) <= MAX_REDIRECT_URIS):
        raise OAuthError('invalid_redirect_uri', 'Provide between 1 and 10 redirect_uris.')
    validated_uris = list(dict.fromkeys(validate_redirect_uri(uri) for uri in raw_uris))
    client_uri = validate_client_uri(payload.get('client_uri'))
    return McpOAuthClient.objects.create(
        client_id=McpOAuthClient.generate_client_id(),
        client_name=raw_name,
        redirect_uris=validated_uris,
        client_uri=client_uri,
        token_endpoint_auth_method='none',
    )


def _metadata_document_client(client_id: str, request) -> McpOAuthClient:
    """Return the client of a metadata document URL, unsaved until the user approves."""
    # Imported here: client_metadata builds on the validators of this module.
    from .client_metadata import resolve_client_metadata

    stored = McpOAuthClient.objects.filter(client_id=client_id).first()
    if stored is not None and not stored.is_active:
        raise OAuthError('invalid_client', 'Unknown or inactive OAuth client.')
    metadata = resolve_client_metadata(client_id, request=request)
    client = stored or McpOAuthClient(client_id=client_id, token_endpoint_auth_method='none')
    client.client_name = metadata.client_name
    client.client_uri = metadata.client_uri
    client.redirect_uris = list(metadata.redirect_uris)
    return client


def _authorize_client(client_id: str, request) -> McpOAuthClient:
    from .client_metadata import is_metadata_document_client_id

    if is_metadata_document_client_id(client_id):
        return _metadata_document_client(client_id, request)
    client = McpOAuthClient.objects.filter(client_id=client_id, is_active=True).first()
    if client is None:
        raise OAuthError('invalid_client', 'Unknown or inactive OAuth client.')
    return client


def _require_registered_redirect(client: McpOAuthClient, redirect_uri: str) -> None:
    error = OAuthError('invalid_redirect_uri', 'Redirect URI is not registered for this client.')
    if not redirect_uri:
        raise error
    try:
        validate_redirect_uri(redirect_uri)
    except OAuthError as exc:
        raise error from exc
    if not redirect_uri_is_registered(redirect_uri, client.redirect_uris):
        raise error


def validate_authorize_params(params: dict[str, str], request) -> ValidatedAuthorizeRequest:
    """Validate OAuth 2.1 authorization request parameters before any redirect."""
    client_id = (params.get('client_id') or '').strip()
    redirect_uri = (params.get('redirect_uri') or '').strip()
    client = _authorize_client(client_id, request)
    _require_registered_redirect(client, redirect_uri)
    if (params.get('response_type') or '').strip() != 'code':
        raise OAuthError('unsupported_response_type', 'Only response_type=code is supported.')
    code_challenge = (params.get('code_challenge') or '').strip()
    code_challenge_method = (params.get('code_challenge_method') or '').strip()
    validate_code_challenge(code_challenge, code_challenge_method)
    state = (params.get('state') or '').strip()
    if len(state) > MAX_STATE_LENGTH:
        raise OAuthError('invalid_request', 'State parameter is too long.')
    requested_scope, allowed_scopes = parse_requested_scope(params.get('scope'))
    resource = resource_matches_request(params.get('resource'), request)
    return ValidatedAuthorizeRequest(
        client=client,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
        requested_scope=requested_scope,
        allowed_scopes=allowed_scopes,
        state=state,
        resource=resource,
    )


def build_callback_url(redirect_uri: str, query_params: dict[str, str]) -> str:
    """Append OAuth callback parameters to a validated redirect URI."""
    parsed = urlsplit(redirect_uri)
    existing = parsed.query
    encoded = urlencode(query_params)
    combined = f'{existing}&{encoded}' if existing else encoded
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, combined, ''))


def _persist_client(client: McpOAuthClient) -> McpOAuthClient:
    """Store or refresh a metadata-document client once a user approves it."""
    if not client.uses_metadata_document:
        return client
    stored, _created = McpOAuthClient.objects.update_or_create(
        client_id=client.client_id,
        defaults={
            'client_name': client.client_name,
            'client_uri': client.client_uri,
            'redirect_uris': client.redirect_uris,
            'token_endpoint_auth_method': 'none',
        },
    )
    if not stored.is_active:
        raise OAuthError('invalid_client', 'Unknown or inactive OAuth client.')
    return stored


def issue_authorization_code(
    *,
    validated: ValidatedAuthorizeRequest,
    user,
    raw_projects: Any,
    auto_add_new_projects: bool = False,
    library_moderation_read: bool = False,
    library_moderation_suggest: bool = False,
) -> str:
    """Create an approved grant for the selected projects and return its auth code.

    ``raw_projects`` is the consent page's ``[{"project_id": …, "scope": …}]``;
    every scope is capped to the requested scope and every project must be an
    active project the user is a member of (#2752). ``library_moderation_read``
    is refused unless the user is a public-library moderator (#2750), and
    ``library_moderation_suggest`` also needs ``library_moderation_read`` (#2751).
    """
    if (library_moderation_read or library_moderation_suggest) and not (
        is_public_library_moderator(user)
    ):
        raise OAuthError(
            'access_denied',
            'Only crop-library moderators can allow moderation queue access.',
        )
    if library_moderation_suggest and not library_moderation_read:
        raise OAuthError(
            'invalid_request',
            'Suggested decisions need moderation queue read access.',
        )
    try:
        selection = parse_project_selection(
            raw_projects, allowed_scopes=validated.allowed_scopes,
        )
    except ProjectSelectionError as exc:
        error = 'invalid_scope' if exc.code == 'invalid_scope' else 'invalid_request'
        raise OAuthError(error, exc.message) from exc
    try:
        require_member_projects(user, selection)
    except ProjectSelectionError as exc:
        raise OAuthError('access_denied', exc.message) from exc
    with transaction.atomic():
        client = _persist_client(validated.client)
        grant = McpOAuthGrant.objects.create(
            client=client,
            user=user,
            auto_add_new_projects=auto_add_new_projects,
            library_moderation_read=library_moderation_read,
            library_moderation_suggest=library_moderation_suggest,
            resource=validated.resource,
        )
        set_grant_projects(grant, selection)
        _code_obj, raw_code = McpOAuthAuthorizationCode.create_code(
            grant=grant,
            redirect_uri=validated.redirect_uri,
            code_challenge=validated.code_challenge,
            resource=validated.resource,
        )
    return raw_code


def _verify_grant_still_authorized(grant: McpOAuthGrant) -> None:
    # Projects are checked per tool call (#2752); a connection whose projects are
    # all gone stays valid but reaches nothing until the user edits or revokes it.
    if grant.is_revoked or not grant.client.is_active or not grant.user.is_active:
        raise OAuthError('invalid_grant', 'Authorization grant is no longer active.')


def _granted_scope(grant: McpOAuthGrant) -> str:
    """The broadest scope the grant holds in any of its projects right now."""
    return highest_scope(item.scope for item in connected_projects(grant))


def _token_response_payload(
    *,
    raw_access: str,
    raw_refresh: str,
    scope: str,
    access_ttl: int,
) -> dict[str, Any]:
    return {
        'access_token': raw_access,
        'token_type': 'Bearer',
        'expires_in': access_ttl,
        'refresh_token': raw_refresh,
        'scope': scope,
    }


def exchange_authorization_code(
    *,
    client_id: str,
    raw_code: str,
    redirect_uri: str,
    code_verifier: str,
    raw_resource: str | None,
    request,
) -> dict[str, Any]:
    """Exchange a single-use PKCE authorization code for access and refresh tokens."""
    if not client_id or not raw_code or not redirect_uri or not code_verifier:
        raise OAuthError('invalid_request', 'Missing required token exchange parameters.')
    resource = resource_matches_request(raw_resource, request)
    access_ttl = int(getattr(settings, 'MCP_ACCESS_TOKEN_TTL_SECONDS', 3600))
    refresh_ttl = int(getattr(settings, 'MCP_REFRESH_TOKEN_TTL_SECONDS', 30 * 24 * 3600))

    replay_detected = False
    with transaction.atomic():
        code_obj = (
            McpOAuthAuthorizationCode.objects
            .select_for_update()
            .select_related('grant__client', 'grant__user')
            .filter(code_hash=hash_mcp_token(raw_code))
            .first()
        )
        if code_obj is None:
            raise OAuthError('invalid_grant', 'Invalid authorization code.')
        grant = code_obj.grant
        if code_obj.used_at is not None:
            # OAuth 2.1 §4.1.2: code replay revokes the entire grant.
            # Persist revocation cleanly before raising outside the atomic block.
            grant.revoke()
            replay_detected = True
        else:
            if code_obj.is_expired:
                raise OAuthError('invalid_grant', 'Authorization code has expired.')
            if grant.client.client_id != client_id or code_obj.redirect_uri != redirect_uri:
                raise OAuthError('invalid_grant', 'Authorization code binding mismatch.')
            if code_obj.resource != resource:
                raise OAuthError('invalid_target', 'Resource mismatch.')
            if not verify_pkce_s256(code_verifier, code_obj.code_challenge):
                raise OAuthError('invalid_grant', 'PKCE verification failed.')
            _verify_grant_still_authorized(grant)

            code_obj.used_at = timezone.now()
            code_obj.save(update_fields=['used_at'])
            _access_obj, raw_access = McpOAuthAccessToken.create_token(
                grant=grant, ttl_seconds=access_ttl,
            )
            _refresh_obj, raw_refresh = McpOAuthRefreshToken.create_token(
                grant=grant, ttl_seconds=refresh_ttl,
            )
    if replay_detected:
        raise OAuthError('invalid_grant', 'Authorization code has already been used.')
    return _token_response_payload(
        raw_access=raw_access,
        raw_refresh=raw_refresh,
        scope=_granted_scope(grant),
        access_ttl=access_ttl,
    )


def exchange_refresh_token(
    *,
    client_id: str,
    raw_refresh_token: str,
    raw_resource: str | None,
    request,
) -> dict[str, Any]:
    """Rotate a refresh token and issue a fresh access/refresh token pair."""
    if not client_id or not raw_refresh_token:
        raise OAuthError('invalid_request', 'Missing required refresh parameters.')
    resource = resource_matches_request(raw_resource, request)
    access_ttl = int(getattr(settings, 'MCP_ACCESS_TOKEN_TTL_SECONDS', 3600))
    refresh_ttl = int(getattr(settings, 'MCP_REFRESH_TOKEN_TTL_SECONDS', 30 * 24 * 3600))

    replay_detected = False
    with transaction.atomic():
        token_obj = (
            McpOAuthRefreshToken.objects
            .select_for_update()
            .select_related('grant__client', 'grant__user')
            .filter(token_hash=hash_mcp_token(raw_refresh_token))
            .first()
        )
        if token_obj is None:
            raise OAuthError('invalid_grant', 'Invalid refresh token.')
        grant = token_obj.grant
        if token_obj.replaced_by_id is not None or token_obj.revoked_at is not None:
            # Refresh token replay revokes the entire grant family.
            grant.revoke()
            replay_detected = True
        else:
            if token_obj.is_expired or grant.client.client_id != client_id:
                raise OAuthError('invalid_grant', 'Refresh token is expired or client mismatch.')
            if grant.resource != resource:
                raise OAuthError('invalid_target', 'Resource mismatch.')
            _verify_grant_still_authorized(grant)

            now = timezone.now()
            new_refresh, raw_refresh = McpOAuthRefreshToken.create_token(
                grant=grant, ttl_seconds=refresh_ttl,
            )
            token_obj.revoked_at = now
            token_obj.replaced_by = new_refresh
            token_obj.save(update_fields=['revoked_at', 'replaced_by'])
            _access_obj, raw_access = McpOAuthAccessToken.create_token(
                grant=grant, ttl_seconds=access_ttl,
            )
    if replay_detected:
        raise OAuthError('invalid_grant', 'Refresh token has been revoked.')
    return _token_response_payload(
        raw_access=raw_access,
        raw_refresh=raw_refresh,
        scope=_granted_scope(grant),
        access_ttl=access_ttl,
    )


def revoke_oauth_token(*, client_id: str, raw_token: str) -> None:
    """RFC 7009 revocation: revoke matching access or refresh token for ``client_id``."""
    if not client_id:
        raise OAuthError('invalid_client', 'client_id is required.')
    client = McpOAuthClient.objects.filter(client_id=client_id, is_active=True).first()
    if client is None:
        raise OAuthError('invalid_client', 'Unknown OAuth client.')
    if not raw_token:
        return
    digest = hash_mcp_token(raw_token)
    if raw_token.startswith(MCP_OAUTH_ACCESS_TOKEN_PREFIX):
        access = (
            McpOAuthAccessToken.objects
            .select_related('grant')
            .filter(token_hash=digest, grant__client=client)
            .first()
        )
        if access is not None and access.revoked_at is None:
            access.revoked_at = timezone.now()
            access.save(update_fields=['revoked_at'])
        return
    if raw_token.startswith(MCP_OAUTH_REFRESH_TOKEN_PREFIX):
        refresh = (
            McpOAuthRefreshToken.objects
            .select_related('grant')
            .filter(token_hash=digest, grant__client=client)
            .first()
        )
        if refresh is not None:
            refresh.grant.revoke()
