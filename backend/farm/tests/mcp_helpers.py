"""Shared fixtures for MCP OAuth connections in tests (#2752)."""

from __future__ import annotations

from collections.abc import Mapping

from farm.models import McpOAuthClient, McpOAuthGrant, McpOAuthGrantProject, Project

TEST_MCP_RESOURCE = 'http://testserver/api/mcp'


def create_mcp_client(name: str = 'Test MCP Client') -> McpOAuthClient:
    """Create a dynamically registered public OAuth client."""
    return McpOAuthClient.objects.create(
        client_id=McpOAuthClient.generate_client_id(),
        client_name=name,
        redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
    )


def create_mcp_grant(
    *,
    user,
    projects: Mapping[Project, str],
    client: McpOAuthClient | None = None,
    resource: str = TEST_MCP_RESOURCE,
    auto_add_new_projects: bool = False,
    library_moderation_read: bool = False,
    library_moderation_suggest: bool = False,
) -> McpOAuthGrant:
    """Create a connection reaching ``projects`` (``{project: scope}``)."""
    grant = McpOAuthGrant.objects.create(
        client=client or create_mcp_client(),
        user=user,
        resource=resource,
        auto_add_new_projects=auto_add_new_projects,
        library_moderation_read=library_moderation_read,
        library_moderation_suggest=library_moderation_suggest,
    )
    McpOAuthGrantProject.objects.bulk_create([
        McpOAuthGrantProject(grant=grant, project=project, scope=scope)
        for project, scope in projects.items()
    ])
    return grant
