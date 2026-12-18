"""Keep the projects of MCP connections in step with project memberships (#2752)."""

from __future__ import annotations

from typing import Any

from django.db.models.signals import post_delete
from django.dispatch import receiver

from farm.models import ProjectMembership
from farm.services.mcp_connections import remove_project_from_user_connections


@receiver(
    post_delete,
    sender=ProjectMembership,
    dispatch_uid='farm.mcp.remove_project_from_connections',
)
def remove_project_from_connections(
    sender: type[ProjectMembership],
    instance: ProjectMembership,
    **kwargs: Any,
) -> None:
    """Leaving a project removes it from the member's MCP connections for good."""
    remove_project_from_user_connections(
        user_id=instance.user_id, project_id=instance.project_id,
    )
