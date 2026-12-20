"""Projects of an MCP OAuth connection: live lookup, selection and auto-add (#2752).

A connection (``McpOAuthGrant``) reaches one or more projects, each with its own
scope. Access is decided live on every request: a project counts only while it
is active, not deleted and the connection's user is still a member, so losing
one project ends access to that project only.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from django.db import transaction
from django.db.models import Prefetch, QuerySet

from farm.models import (
    McpOAuthGrant,
    McpOAuthGrantProject,
    Project,
    ProjectApiToken,
    ProjectMembership,
)

SCOPE_RANK = {
    ProjectApiToken.SCOPE_READ: 1,
    ProjectApiToken.SCOPE_WRITE: 2,
    ProjectApiToken.SCOPE_DELETE: 3,
}
# A user reaches far fewer projects than this; it only bounds a hostile payload.
MAX_SELECTED_PROJECTS = 500


class ProjectSelectionError(ValueError):
    """A project selection for a connection is invalid; ``code`` names the rule."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ConnectedProject:
    """A project a connection reaches right now, with the scope granted for it."""

    project: Project
    scope: str

    def as_dict(self) -> dict[str, Any]:
        """Return the non-secret summary shown to the AI client and the user."""
        return {'id': self.project.pk, 'name': self.project.name, 'scope': self.scope}


def live_grant_projects(user_id: int) -> QuerySet[McpOAuthGrantProject]:
    """Grant projects whose project is usable and still has ``user_id`` as a member."""
    return (
        McpOAuthGrantProject.objects
        .select_related('project')
        .filter(
            project__is_active=True,
            project__deleted_at__isnull=True,
            project__memberships__user_id=user_id,
        )
        .order_by('project__name', 'project_id')
    )


def connected_projects(grant: McpOAuthGrant) -> list[ConnectedProject]:
    """Return the projects ``grant`` reaches right now, ordered by name."""
    rows = live_grant_projects(grant.user_id).filter(grant_id=grant.pk)
    return [ConnectedProject(project=row.project, scope=row.scope) for row in rows]


def prefetch_live_grant_projects(user_id: int) -> Prefetch:
    """Prefetch the live projects of a user's grants as ``live_projects``."""
    return Prefetch(
        'grant_projects',
        queryset=live_grant_projects(user_id),
        to_attr='live_projects',
    )


def highest_scope(scopes: Iterable[str]) -> str:
    """Return the broadest scope among ``scopes``, or ``read`` when there is none."""
    return max(scopes, key=SCOPE_RANK.__getitem__, default=ProjectApiToken.SCOPE_READ)


def parse_project_selection(
    raw: Any,
    *,
    allowed_scopes: Iterable[str],
) -> dict[int, str]:
    """Validate ``[{"project_id": 1, "scope": "read"}, ...]`` into ``{project_id: scope}``.

    :raises ProjectSelectionError: for an empty, malformed or duplicate selection
        or a scope outside ``allowed_scopes``.
    """
    if not isinstance(raw, list) or not raw:
        raise ProjectSelectionError('empty_selection', 'Select at least one project.')
    if len(raw) > MAX_SELECTED_PROJECTS:
        raise ProjectSelectionError('invalid_selection', 'Too many projects selected.')
    allowed = set(allowed_scopes)
    selection: dict[int, str] = {}
    for item in raw:
        if not isinstance(item, Mapping):
            raise ProjectSelectionError('invalid_selection', 'Invalid project selection.')
        project_id = item.get('project_id')
        if isinstance(project_id, bool) or not isinstance(project_id, int) or project_id < 1:
            raise ProjectSelectionError('invalid_selection', 'Invalid project selection.')
        scope = item.get('scope', ProjectApiToken.SCOPE_READ)
        if scope not in allowed:
            raise ProjectSelectionError('invalid_scope', 'Selected scope is not allowed.')
        if project_id in selection:
            raise ProjectSelectionError('invalid_selection', 'A project is selected twice.')
        selection[project_id] = scope
    return selection


def require_member_projects(user, project_ids: Iterable[int]) -> dict[int, Project]:
    """Return the selected projects, all active and with ``user`` as a member.

    :raises ProjectSelectionError: when any selected project is not available to
        the user; the message does not say which one.
    """
    wanted = set(project_ids)
    memberships = ProjectMembership.objects.select_related('project').filter(
        user=user,
        project_id__in=wanted,
        project__is_active=True,
        project__deleted_at__isnull=True,
    )
    projects = {membership.project_id: membership.project for membership in memberships}
    if set(projects) != wanted:
        raise ProjectSelectionError(
            'not_a_member', 'You are not a member of every selected project.',
        )
    return projects


def set_grant_projects(grant: McpOAuthGrant, selection: Mapping[int, str]) -> None:
    """Replace the projects of ``grant`` with ``selection`` (``{project_id: scope}``).

    Callers validate the selection first (:func:`parse_project_selection` and
    :func:`require_member_projects`). The change applies from the next request on,
    including for access tokens already issued.
    """
    with transaction.atomic():
        grant.grant_projects.exclude(project_id__in=list(selection)).delete()
        existing = {row.project_id: row for row in grant.grant_projects.all()}
        for project_id, scope in selection.items():
            row = existing.get(project_id)
            if row is None:
                McpOAuthGrantProject.objects.create(
                    grant=grant, project_id=project_id, scope=scope,
                )
            elif row.scope != scope:
                row.scope = scope
                row.save(update_fields=['scope'])


def add_created_project_to_connections(*, user, project: Project) -> None:
    """Add a project ``user`` just created to their connections that opted in.

    Only active connections with ``auto_add_new_projects`` get it, and only with
    read access. Projects joined by invitation never come through here.
    """
    grants = McpOAuthGrant.objects.filter(
        user=user,
        auto_add_new_projects=True,
        revoked_at__isnull=True,
        client__is_active=True,
    ).only('pk')
    McpOAuthGrantProject.objects.bulk_create(
        [
            McpOAuthGrantProject(
                grant=grant, project=project, scope=ProjectApiToken.SCOPE_READ,
            )
            for grant in grants
        ],
        ignore_conflicts=True,
    )


def remove_project_from_user_connections(*, user_id: int, project_id: int) -> None:
    """Drop a project from a user's connections once their membership ends.

    Rejoining the project later, for example by invitation, does not bring it
    back to an existing connection.
    """
    McpOAuthGrantProject.objects.filter(
        grant__user_id=user_id, project_id=project_id,
    ).delete()
