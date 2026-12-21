"""Outermost gate for API-token requests: refuse views that never opted in.

:class:`~farm.agent_api.permissions.ApiTokenAccessPermission` already denies
non-allowlisted views, but it only runs for views that actually use the default
permission classes. A view setting its own ``permission_classes`` — several
account endpoints do — would silently drop out of that check, and so would any
non-DRF view such as the Django admin.

This middleware closes that hole one layer up, where no view configuration can
influence it: if a request carries an API-token bearer credential and the
resolved view does not declare ``api_token_actions``, it is refused before the
view runs. Requests without such a credential are untouched.
"""

from __future__ import annotations

import json

from django.http import HttpResponse

from .authentication import header_carries_api_token, header_carries_mcp_token

_DENIED_BODY = json.dumps(
    {'detail': 'This endpoint is not available for API tokens.'}
).encode('utf-8')

_MCP_DENIED_BODY = json.dumps(
    {'detail': 'This endpoint is not available for MCP OAuth tokens.'}
).encode('utf-8')


def _carries_api_token(request) -> bool:
    """Return True when the request presents an OpenFarmPlanner API token.

    Detection is shared with the authenticator rather than reimplemented here:
    if this check were narrower than the one that actually accepts the
    credential, a token could authenticate while staying invisible to the gate
    below.
    """
    return header_carries_api_token(request.META.get('HTTP_AUTHORIZATION', ''))


def _carries_mcp_token(request) -> bool:
    """Return True when the request presents an MCP OAuth access token."""
    return header_carries_mcp_token(request.META.get('HTTP_AUTHORIZATION', ''))


def _resolve_view_class(view_func):
    """Return the class backing a DRF or Django CBV, or None for plain functions."""
    return getattr(view_func, 'cls', None) or getattr(view_func, 'view_class', None)


def _view_is_mcp_endpoint(view_func) -> bool:
    """Return True when the resolved view is the remote MCP transport endpoint."""
    view_class = _resolve_view_class(view_func)
    return bool(getattr(view_class, 'mcp_endpoint', False))


def _view_opted_in(view_func) -> bool:
    """Return True when the resolved view declares an API-token allowlist or MCP endpoint."""
    view_class = _resolve_view_class(view_func)
    return bool(
        getattr(view_class, 'api_token_actions', None)
        or getattr(view_class, 'api_token_library_admin_actions', None)
        or getattr(view_class, 'api_token_library_editor_actions', None)
        or getattr(view_class, 'api_token_moderation_read_actions', None)
        or getattr(view_class, 'api_token_moderation_suggest_actions', None)
        or getattr(view_class, 'mcp_endpoint', False)
    )


class ApiTokenSurfaceMiddleware:
    """Refuse API-token and MCP-token requests aimed at non-allowlisted views."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        """Pass the request through; the decision happens in ``process_view``."""
        return self.get_response(request)

    def process_view(self, request, view_func, view_args, view_kwargs):
        """Return 403 for token requests aimed at a non-allowlisted view."""
        if _carries_mcp_token(request):
            if _view_is_mcp_endpoint(view_func):
                return None
            return HttpResponse(_MCP_DENIED_BODY, content_type='application/json', status=403)
        if not _carries_api_token(request):
            return None
        if _view_opted_in(view_func):
            return None
        return HttpResponse(_DENIED_BODY, content_type='application/json', status=403)
