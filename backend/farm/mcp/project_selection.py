"""Select the project an MCP tool call acts on (#2752).

An OAuth connection may reach several projects, each with its own scope. Every
tool call names its project with ``project_id``; the access token is then bound
to that project and its live scope for this one call. There is no current
project and no default: with several connected projects a project tool without
``project_id`` is refused before anything is read or written. With exactly one,
``project_id`` may be omitted, so connections made before #2752 keep working.

A ``ProjectApiToken`` stays bound to its one project; a ``project_id`` naming
another project is refused.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from farm.agent_api.permissions import ProjectScopedCredential
from farm.models import McpOAuthAccessToken, Project
from farm.services.mcp_connections import ConnectedProject, connected_projects

from .dispatcher import DispatchResult, ToolArgumentError
from .registry import PROJECT_ID_ARG, McpToolSpec


@dataclass(frozen=True)
class ToolProjectSelection:
    """The credential and project one tool call runs with, or why it may not run."""

    credential: ProjectScopedCredential
    arguments: dict[str, Any]
    project: ConnectedProject | None = None
    error: DispatchResult | None = None


def _requested_project_id(arguments: dict[str, Any]) -> int | None:
    raw = arguments.get(PROJECT_ID_ARG)
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < 1:
        raise ToolArgumentError(f"Parameter '{PROJECT_ID_ARG}' must be a positive integer.")
    return raw


def _refusal(
    status_code: int,
    code: str,
    detail: str,
    projects: list[ConnectedProject],
) -> DispatchResult:
    return DispatchResult(
        status_code=status_code,
        data={
            'code': code,
            'detail': detail,
            'connected_projects': [item.as_dict() for item in projects],
        },
    )


def _select_for_api_token(
    spec: McpToolSpec,
    arguments: dict[str, Any],
    credential: ProjectScopedCredential,
    requested: int | None,
) -> ToolProjectSelection:
    own = ConnectedProject(project=credential.project, scope=credential.scope)
    if requested is not None and requested != credential.project_id:
        return ToolProjectSelection(
            credential=credential,
            arguments=arguments,
            error=_refusal(
                403,
                'project_not_connected',
                'This API token is bound to a different project.',
                [own],
            ),
        )
    named = own if spec.project_scoped or requested is not None else None
    return ToolProjectSelection(credential=credential, arguments=arguments, project=named)


def _bound(
    token: McpOAuthAccessToken,
    arguments: dict[str, Any],
    connected: ConnectedProject,
) -> ToolProjectSelection:
    project: Project = connected.project
    return ToolProjectSelection(
        credential=token.bind_project(project, connected.scope),
        arguments=arguments,
        project=connected,
    )


def _select_for_connection(
    spec: McpToolSpec,
    arguments: dict[str, Any],
    token: McpOAuthAccessToken,
    requested: int | None,
) -> ToolProjectSelection:
    connected = connected_projects(token.grant)
    if requested is not None:
        match = next((item for item in connected if item.project.pk == requested), None)
        if match is None:
            return ToolProjectSelection(
                credential=token,
                arguments=arguments,
                error=_refusal(
                    403,
                    'project_not_connected',
                    f'Project {requested} is not connected to this MCP connection.',
                    connected,
                ),
            )
        return _bound(token, arguments, match)
    if len(connected) == 1:
        return _bound(token, arguments, connected[0])
    if not spec.project_scoped:
        return ToolProjectSelection(credential=token, arguments=arguments)
    if not connected:
        return ToolProjectSelection(
            credential=token,
            arguments=arguments,
            error=_refusal(
                403,
                'no_connected_project',
                'This MCP connection reaches no project. The user can add projects to it '
                'under Account settings, API access.',
                connected,
            ),
        )
    return ToolProjectSelection(
        credential=token,
        arguments=arguments,
        error=_refusal(
            400,
            'project_id_required',
            'This MCP connection reaches several projects. Pass project_id with the ID of '
            'one of the connected projects.',
            connected,
        ),
    )


def select_tool_project(
    spec: McpToolSpec,
    arguments: dict[str, Any],
    credential: ProjectScopedCredential,
) -> ToolProjectSelection:
    """Resolve ``project_id`` for one tool call and bind the credential to it.

    :raises ToolArgumentError: when ``project_id`` is not a positive integer.
    """
    requested = _requested_project_id(arguments)
    remaining = {key: value for key, value in arguments.items() if key != PROJECT_ID_ARG}
    if isinstance(credential, McpOAuthAccessToken):
        return _select_for_connection(spec, remaining, credential, requested)
    return _select_for_api_token(spec, remaining, credential, requested)
