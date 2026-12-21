"""Internal DRF request dispatcher for MCP tool invocations (#952).

Dispatches every ``tools/call`` through Django's URL resolver and the real DRF
view, reusing all existing permissions, project scoping, serializers, domain
services, moderation queues, revision history, import limits, and shared
per-user rate limits with zero duplicated business logic.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from io import BytesIO
from typing import Any
from urllib.parse import parse_qs, quote, urlencode, urlsplit

from django.contrib.auth.models import AnonymousUser
from django.http import HttpRequest, QueryDict
from django.urls import Resolver404, resolve

from config.pagination import OpenFarmPlannerPageNumberPagination
from config.rate_limit_headers import POLICIES_ATTRIBUTE
from config.throttle_log import THROTTLED_SCOPES_ATTRIBUTE
from farm.agent_api.schema import _public_api_prefix

from .registry import (
    COMPACT_LIST_PAGE_SIZE,
    COMPACT_QUERY_ARG,
    LANGUAGE_QUERY_ARG,
    SEASON_HEADER_ARG,
    McpToolSpec,
)

SAFE_PATH_PARAM_RE = re.compile(r'^[A-Za-z0-9._\- ]{1,128}$')
PAGE_SIZE_ARG = 'page_size'
COPIED_META_KEYS = (
    'SERVER_NAME',
    'SERVER_PORT',
    'wsgi.url_scheme',
    'REMOTE_ADDR',
    'HTTP_HOST',
    'HTTP_ACCEPT_LANGUAGE',
    'HTTP_X_CLIENT_DECLARED_TYPE',
    'HTTP_X_PROJECT_ID',
)


class InternalRequest(HttpRequest):
    """Inner request that reports the outer request's public scheme and host.

    A bare ``HttpRequest`` always answers ``http`` and has no proxy headers, so any
    absolute URL built during a tool call would point to a plain-HTTP, internal host.
    """

    def __init__(self, *, scheme: str, host: str) -> None:
        super().__init__()
        self._public_scheme = scheme
        self._public_host = host

    @property
    def scheme(self) -> str:
        return self._public_scheme

    def get_host(self) -> str:
        return self._public_host


class ToolArgumentError(Exception):
    """Raised when a caller supplies malformed path/query/header tool arguments."""


@dataclass(frozen=True)
class DispatchResult:
    """Normalized result of executing an underlying DRF view for an MCP tool."""

    status_code: int
    data: Any
    retry_after: str | None = None

    @property
    def is_error(self) -> bool:
        return self.status_code >= 400


def _validate_path_segment(name: str, value: Any) -> str:
    if value is None or isinstance(value, bool):
        raise ToolArgumentError(f"Missing or invalid required parameter '{name}'.")
    text = str(value).strip()
    if not text or '/' in text or '..' in text or not SAFE_PATH_PARAM_RE.match(text):
        raise ToolArgumentError(f"Invalid path parameter '{name}'.")
    return quote(text, safe='')


def _build_target_path(spec: McpToolSpec, arguments: dict[str, Any]) -> str:
    api_prefix = _public_api_prefix().rstrip('/')
    relative = spec.path.removeprefix('/api')
    for param_name in spec.path_params:
        if param_name not in arguments:
            raise ToolArgumentError(f"Missing required parameter '{param_name}'.")
        encoded = _validate_path_segment(param_name, arguments[param_name])
        relative = relative.replace(f'{{{param_name}}}', encoded)
    return f'{api_prefix}{relative}'


def _stringify_query_value(value: Any) -> str:
    if isinstance(value, bool):
        return 'true' if value else 'false'
    return str(value)


def _split_arguments(
    spec: McpToolSpec,
    arguments: dict[str, Any],
) -> tuple[list[tuple[str, str]], dict[str, Any], str | None]:
    reserved = set(spec.path_params)
    query_names = set(spec.query_params)
    if spec.supports_language_param:
        query_names.add(LANGUAGE_QUERY_ARG)

    query_items: list[tuple[str, str]] = []
    season_header: str | None = None
    body: dict[str, Any] = {}

    for key, value in arguments.items():
        if key in reserved:
            continue
        if key == SEASON_HEADER_ARG and spec.supports_season_header:
            if value is not None:
                if isinstance(value, bool) or not isinstance(value, int):
                    raise ToolArgumentError("Parameter 'season_id' must be an integer.")
                season_header = str(value)
            continue
        if key in query_names:
            if value is not None:
                query_items.append((key, _stringify_query_value(value)))
            continue
        body[key] = value
    return query_items, body, season_header


def _build_inner_request(
    *,
    outer_request,
    method: str,
    target_path: str,
    query_items: list[tuple[str, str]],
    body: dict[str, Any],
    season_header: str | None,
    credential: Any = None,
) -> HttpRequest:
    inner = InternalRequest(scheme=outer_request.scheme, host=outer_request.get_host())
    inner.method = method.upper()
    inner.path = target_path
    inner.path_info = target_path
    query_string = urlencode(query_items, doseq=True)
    inner.GET = QueryDict(query_string)
    inner.META = {
        'REQUEST_METHOD': inner.method,
        'PATH_INFO': target_path,
        'QUERY_STRING': query_string,
        'SERVER_NAME': 'localhost',
        'SERVER_PORT': '80',
        'wsgi.url_scheme': 'https',
    }
    outer_meta = getattr(outer_request, 'META', {})
    for key in COPIED_META_KEYS:
        if key in outer_meta:
            inner.META[key] = outer_meta[key]
    if season_header is not None:
        inner.META['HTTP_X_SEASON_ID'] = season_header

    body_bytes = b''
    if inner.method in {'POST', 'PUT', 'PATCH'}:
        body_bytes = json.dumps(body).encode('utf-8')
        inner.META['CONTENT_TYPE'] = 'application/json'
        inner.META['CONTENT_LENGTH'] = str(len(body_bytes))
    inner._body = body_bytes
    inner._stream = BytesIO(body_bytes)
    inner._read_started = False
    # Never inherit a browser session; authenticate solely via the validated MCP credential.
    inner.user = AnonymousUser()
    inner._mcp_internal_auth = (
        outer_request.user,
        outer_request.auth if credential is None else credential,
    )
    return inner


def _forward_rate_limit_metadata(inner_request: HttpRequest, outer_request) -> None:
    outer_http = getattr(outer_request, '_request', outer_request)
    inner_policies = getattr(inner_request, POLICIES_ATTRIBUTE, None)
    if inner_policies:
        existing = getattr(outer_http, POLICIES_ATTRIBUTE, None)
        if existing is None:
            setattr(outer_http, POLICIES_ATTRIBUTE, list(inner_policies))
        else:
            existing.extend(inner_policies)
    inner_scopes = getattr(inner_request, THROTTLED_SCOPES_ATTRIBUTE, None)
    if inner_scopes:
        existing_scopes = getattr(outer_http, THROTTLED_SCOPES_ATTRIBUTE, None)
        if existing_scopes is None:
            setattr(outer_http, THROTTLED_SCOPES_ATTRIBUTE, list(inner_scopes))
        else:
            for scope in inner_scopes:
                if scope not in existing_scopes:
                    existing_scopes.append(scope)


def _decode_response_payload(response) -> Any:
    if response.status_code == 204 or not response.content:
        return {'status': response.status_code}
    try:
        return json.loads(response.content.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {'status': response.status_code}


def _page_from_link(link: str | None, *, default: int) -> int | None:
    """The ``page`` query value of a DRF pagination link; ``default`` when it is omitted."""
    if not link:
        return None
    values = parse_qs(urlsplit(link).query).get('page')
    try:
        return int(values[0]) if values else default
    except ValueError:
        return None


def _requested_page_size(spec: McpToolSpec, arguments: dict[str, Any]) -> int:
    paginator = OpenFarmPlannerPageNumberPagination
    requested = arguments.get(PAGE_SIZE_ARG)
    if isinstance(requested, int) and not isinstance(requested, bool) and requested >= 1:
        return min(requested, paginator.max_page_size)
    return COMPACT_LIST_PAGE_SIZE if spec.compact_list else paginator.page_size


def _replace_page_links(spec: McpToolSpec, data: Any, arguments: dict[str, Any]) -> Any:
    """Swap the REST ``next``/``previous`` URLs of a paginated list for page numbers.

    The URLs point to REST endpoints an MCP credential cannot call; a client continues
    with the same tool and ``page`` set to ``next_page``.
    """
    if not (
        isinstance(data, dict)
        and {'count', 'next', 'previous', 'results'} <= data.keys()
        and isinstance(data['count'], int)
    ):
        return data
    next_page = _page_from_link(data['next'], default=1)
    previous_page = _page_from_link(data['previous'], default=1)
    if previous_page is not None:
        page = previous_page + 1
    elif next_page is not None:
        page = next_page - 1
    else:
        page = 1
    page_size = _requested_page_size(spec, arguments)
    paging = {
        'count': data['count'],
        'page': page,
        'page_size': page_size,
        'total_pages': max(1, math.ceil(data['count'] / page_size)),
        'next_page': next_page,
        'previous_page': previous_page,
    }
    extras = {
        key: value for key, value in data.items()
        if key not in {*paging, 'next', 'previous', 'results'}
    }
    return {**paging, **extras, 'results': data['results']}


def dispatch_tool_call(
    spec: McpToolSpec,
    arguments: dict[str, Any],
    *,
    outer_request,
    credential: Any = None,
) -> DispatchResult:
    """Invoke the underlying DRF view for ``spec`` using the caller's MCP credential.

    ``credential`` is the caller's credential bound to the project the call
    selected (``project_selection.select_tool_project``); it defaults to the
    outer request's credential.
    """
    target_path = _build_target_path(spec, arguments)
    query_items, body, season_header = _split_arguments(spec, arguments)
    if spec.compact_list:
        query_items.append((COMPACT_QUERY_ARG, 'true'))
        query_items = [item for item in query_items if item[0] != PAGE_SIZE_ARG]
        query_items.append((PAGE_SIZE_ARG, str(_requested_page_size(spec, arguments))))

    try:
        match = resolve(target_path)
    except Resolver404 as exc:
        raise ToolArgumentError('Target API route could not be resolved.') from exc

    view_class = getattr(match.func, 'cls', None) or getattr(match.func, 'view_class', None)
    if not (
        getattr(view_class, 'api_token_actions', None)
        or getattr(view_class, 'api_token_library_admin_actions', None)
        or getattr(view_class, 'api_token_library_editor_actions', None)
        or getattr(view_class, 'api_token_moderation_read_actions', None)
        or getattr(view_class, 'api_token_moderation_suggest_actions', None)
    ):
        return DispatchResult(
            status_code=403,
            data={'detail': 'This endpoint is not available for API tokens.'},
        )

    inner_request = _build_inner_request(
        outer_request=outer_request,
        method=spec.method,
        target_path=target_path,
        query_items=query_items,
        body=body,
        season_header=season_header,
        credential=credential,
    )
    response = match.func(inner_request, *match.args, **match.kwargs)
    if hasattr(response, 'render') and callable(response.render):
        response.render()
    _forward_rate_limit_metadata(inner_request, outer_request)

    data = _decode_response_payload(response)
    if response.status_code < 400:
        data = _replace_page_links(spec, data, arguments)
    return DispatchResult(
        status_code=response.status_code,
        data=data,
        retry_after=response.get('Retry-After'),
    )
