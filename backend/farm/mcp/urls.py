"""URL routing for the remote MCP endpoint and OAuth 2.1 authorization server."""

from __future__ import annotations

from django.urls import path

from .oauth_views import (
    McpAuthorizationServerMetadataView,
    McpOAuthAuthorizeContextView,
    McpOAuthAuthorizeDecisionView,
    McpOAuthAuthorizeView,
    McpOAuthConnectionViewSet,
    McpOAuthRegisterView,
    McpOAuthRevokeView,
    McpOAuthTokenView,
    McpProtectedResourceMetadataView,
)
from .views import McpEndpointView

connection_list = McpOAuthConnectionViewSet.as_view({'get': 'list'})
connection_detail = McpOAuthConnectionViewSet.as_view({
    'patch': 'partial_update',
    'delete': 'destroy',
})

mcp_api_urlpatterns = [
    path('mcp/', McpEndpointView.as_view(), name='mcp-endpoint'),
    path('mcp', McpEndpointView.as_view(), name='mcp-endpoint-noslash'),
    path(
        'mcp/.well-known/oauth-protected-resource',
        McpProtectedResourceMetadataView.as_view(),
        name='mcp-oauth-protected-resource',
    ),
    path(
        'mcp/.well-known/oauth-authorization-server',
        McpAuthorizationServerMetadataView.as_view(),
        name='mcp-oauth-authorization-server',
    ),
    path(
        'mcp/.well-known/openid-configuration',
        McpAuthorizationServerMetadataView.as_view(),
        name='mcp-oauth-openid-configuration',
    ),
    path('mcp/oauth/register/', McpOAuthRegisterView.as_view(), name='mcp-oauth-register'),
    path('mcp/oauth/authorize/', McpOAuthAuthorizeView.as_view(), name='mcp-oauth-authorize'),
    path(
        'mcp/oauth/authorize/context/',
        McpOAuthAuthorizeContextView.as_view(),
        name='mcp-oauth-authorize-context',
    ),
    path(
        'mcp/oauth/authorize/decision/',
        McpOAuthAuthorizeDecisionView.as_view(),
        name='mcp-oauth-authorize-decision',
    ),
    path('mcp/oauth/token/', McpOAuthTokenView.as_view(), name='mcp-oauth-token'),
    path('mcp/oauth/revoke/', McpOAuthRevokeView.as_view(), name='mcp-oauth-revoke'),
    path('mcp/oauth/connections/', connection_list, name='mcp-oauth-connections-list'),
    path('mcp/oauth/connections/<int:pk>/', connection_detail, name='mcp-oauth-connections-detail'),
]

# Root well-known aliases (RFC 9728 / RFC 8414 path-inserted and root forms)
# for direct Django/reverse-proxy deployments that forward /.well-known/oauth-*.
mcp_well_known_urlpatterns = [
    path(
        '.well-known/oauth-protected-resource',
        McpProtectedResourceMetadataView.as_view(),
        name='well-known-oauth-protected-resource',
    ),
    path(
        '.well-known/oauth-protected-resource/api/mcp',
        McpProtectedResourceMetadataView.as_view(),
        name='well-known-oauth-protected-resource-mcp',
    ),
    path(
        '.well-known/oauth-authorization-server',
        McpAuthorizationServerMetadataView.as_view(),
        name='well-known-oauth-authorization-server',
    ),
    path(
        '.well-known/oauth-authorization-server/api/mcp',
        McpAuthorizationServerMetadataView.as_view(),
        name='well-known-oauth-authorization-server-mcp',
    ),
]
