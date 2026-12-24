"""MCP Streamable HTTP JSON-RPC 2.0 protocol handler (#952)."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any

from rest_framework.views import set_rollback

from config.version import get_version

from .dispatcher import DispatchResult, ToolArgumentError, dispatch_tool_call
from .project_selection import ToolProjectSelection, select_tool_project
from .registry import MCP_TOOLS_BY_NAME, list_tools_for_credential

logger = logging.getLogger(__name__)

SUPPORTED_PROTOCOL_VERSIONS = ('2025-11-25', '2025-06-18', '2025-03-26')
DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

JSONRPC_PARSE_ERROR = -32700
JSONRPC_INVALID_REQUEST = -32600
JSONRPC_METHOD_NOT_FOUND = -32601
JSONRPC_INVALID_PARAMS = -32602
JSONRPC_INTERNAL_ERROR = -32603
JSONRPC_RATE_LIMITED = -32029
# Names the project a tool result belongs to (#2752).
SELECTED_PROJECT_KEY = 'selected_project'

SERVER_INSTRUCTIONS = (
    'Project-scoped OpenFarmPlanner MCP server. An OAuth connection can reach several '
    'projects, each with its own scope (read, write or delete); an API token reaches one. '
    'Call list_connected_projects first and pass project_id to every project tool; it is '
    'required when several projects are connected, and IDs of crops, beds, seasons, plans '
    'and import drafts must belong to that project. Responses name the project in '
    'selected_project. List tools return count, page, page_size, total_pages, '
    'next_page and previous_page; request next_page as page until it is null. Lists of crops, '
    'planting plans, tasks and library crops are compact: use the matching get_* tool for '
    'the full record.'
)


@dataclass(frozen=True)
class ProtocolResponse:
    """HTTP response envelope returned by the JSON-RPC handler."""

    status_code: int
    body: dict[str, Any] | None = None
    headers: dict[str, str] | None = None


def jsonrpc_result(msg_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {'jsonrpc': '2.0', 'id': msg_id, 'result': result}


def jsonrpc_error(
    msg_id: Any,
    code: int,
    message: str,
    *,
    data: Any = None,
) -> dict[str, Any]:
    error: dict[str, Any] = {'code': code, 'message': message}
    if data is not None:
        error['data'] = data
    return {'jsonrpc': '2.0', 'id': msg_id, 'error': error}


def _negotiate_protocol_version(params: Any) -> str:
    if isinstance(params, dict):
        requested = params.get('protocolVersion')
        if isinstance(requested, str) and requested in SUPPORTED_PROTOCOL_VERSIONS:
            return requested
    return DEFAULT_PROTOCOL_VERSION


def _handle_initialize(msg_id: Any, params: Any) -> ProtocolResponse:
    version = _negotiate_protocol_version(params)
    result = {
        'protocolVersion': version,
        'capabilities': {
            'tools': {'listChanged': False},
        },
        'serverInfo': {
            'name': 'openfarmplanner',
            'title': 'OpenFarmPlanner',
            'version': get_version(),
        },
        'instructions': SERVER_INSTRUCTIONS,
    }
    return ProtocolResponse(
        status_code=200,
        body=jsonrpc_result(msg_id, result),
        headers={'MCP-Protocol-Version': version},
    )


def _handle_tools_list(msg_id: Any, request) -> ProtocolResponse:
    tools = list_tools_for_credential(request.auth)
    return ProtocolResponse(
        status_code=200,
        body=jsonrpc_result(msg_id, {'tools': tools}),
    )


def _handle_tools_call(msg_id: Any, params: Any, request) -> ProtocolResponse:
    if not isinstance(params, dict):
        return ProtocolResponse(
            status_code=200,
            body=jsonrpc_error(
                msg_id, JSONRPC_INVALID_PARAMS, 'Tool call params must be an object.',
            ),
        )
    tool_name = params.get('name')
    if not isinstance(tool_name, str) or tool_name not in MCP_TOOLS_BY_NAME:
        return ProtocolResponse(
            status_code=200,
            body=jsonrpc_error(msg_id, JSONRPC_INVALID_PARAMS, 'Unknown MCP tool.'),
        )
    arguments = params.get('arguments')
    if arguments is None:
        arguments = {}
    if not isinstance(arguments, dict):
        return ProtocolResponse(
            status_code=200,
            body=jsonrpc_error(msg_id, JSONRPC_INVALID_PARAMS, 'Tool arguments must be an object.'),
        )

    spec = MCP_TOOLS_BY_NAME[tool_name]
    try:
        selection = select_tool_project(spec, arguments, request.auth)
        if selection.error is not None:
            return _tool_result(msg_id, selection.error, selection)
        dispatch = dispatch_tool_call(
            spec,
            selection.arguments,
            outer_request=request,
            credential=selection.credential,
        )
    except ToolArgumentError as exc:
        return ProtocolResponse(
            status_code=200,
            body=jsonrpc_error(msg_id, JSONRPC_INVALID_PARAMS, str(exc)),
        )
    except Exception:  # noqa: BLE001 - never leak tracebacks or internals to MCP clients
        logger.exception('Unexpected MCP tool dispatch failure for tool=%s', spec.name)
        # The HTTP 200 answer would commit the request transaction with whatever
        # the view wrote before it failed.
        set_rollback()
        return ProtocolResponse(
            status_code=200,
            body=jsonrpc_error(msg_id, JSONRPC_INTERNAL_ERROR, 'Internal server error.'),
        )

    if dispatch.status_code == 429:
        headers = {'Retry-After': dispatch.retry_after} if dispatch.retry_after else None
        return ProtocolResponse(
            status_code=429,
            body=jsonrpc_error(
                msg_id,
                JSONRPC_RATE_LIMITED,
                'Rate limit exceeded.',
                data={'status': 429, 'error': dispatch.data},
            ),
            headers=headers,
        )

    return _tool_result(msg_id, dispatch, selection)


def _tool_result(
    msg_id: Any,
    dispatch: DispatchResult,
    selection: ToolProjectSelection,
) -> ProtocolResponse:
    """Wrap a tool outcome as an MCP ``tools/call`` result naming its project."""
    if dispatch.is_error:
        structured: dict[str, Any] = {'status': dispatch.status_code, 'error': dispatch.data}
    else:
        structured = (
            dispatch.data if isinstance(dispatch.data, dict) else {'items': dispatch.data}
        )
    if selection.project is not None:
        structured = {**structured, SELECTED_PROJECT_KEY: selection.project.as_dict()}
    if dispatch.is_error:
        text = json.dumps(structured, ensure_ascii=False)
    elif selection.project is not None:
        text = json.dumps(structured, ensure_ascii=False, separators=(',', ':'))
    else:
        text = json.dumps(dispatch.data, ensure_ascii=False, separators=(',', ':'))

    return ProtocolResponse(
        status_code=200,
        body=jsonrpc_result(
            msg_id,
            {
                'content': [{'type': 'text', 'text': text}],
                'structuredContent': structured,
                'isError': dispatch.is_error,
            },
        ),
    )


def handle_jsonrpc_message(payload: Any, *, request) -> ProtocolResponse:
    """Validate and route a single JSON-RPC 2.0 MCP message."""
    if not isinstance(payload, dict) or payload.get('jsonrpc') != '2.0':
        return ProtocolResponse(
            status_code=400,
            body=jsonrpc_error(None, JSONRPC_INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request.'),
        )
    method = payload.get('method')
    if not isinstance(method, str) or not method:
        return ProtocolResponse(
            status_code=400,
            body=jsonrpc_error(
                payload.get('id'), JSONRPC_INVALID_REQUEST, 'Missing JSON-RPC method.',
            ),
        )
    is_notification = 'id' not in payload
    msg_id = payload.get('id')
    if not is_notification and msg_id is not None and not isinstance(msg_id, str | int):
        return ProtocolResponse(
            status_code=400,
            body=jsonrpc_error(None, JSONRPC_INVALID_REQUEST, 'Invalid JSON-RPC id.'),
        )

    if is_notification:
        if method in {'notifications/initialized', 'notifications/cancelled'}:
            return ProtocolResponse(status_code=202)
        return ProtocolResponse(status_code=202)

    params = payload.get('params')
    if method == 'initialize':
        return _handle_initialize(msg_id, params)
    if method == 'ping':
        return ProtocolResponse(status_code=200, body=jsonrpc_result(msg_id, {}))
    if method == 'tools/list':
        return _handle_tools_list(msg_id, request)
    if method == 'tools/call':
        return _handle_tools_call(msg_id, params, request)
    return ProtocolResponse(
        status_code=200,
        body=jsonrpc_error(msg_id, JSONRPC_METHOD_NOT_FOUND, f"Method '{method}' not found."),
    )
