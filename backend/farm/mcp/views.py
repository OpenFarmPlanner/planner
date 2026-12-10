"""HTTP transport view for the remote MCP Streamable HTTP endpoint (``/api/mcp/``)."""

from __future__ import annotations

import json
from typing import Any

from django.conf import settings
from django.http import HttpResponse
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from .authentication import McpBearerAuthentication, McpProtocolRateThrottle, validate_mcp_origin
from .protocol import (
    JSONRPC_INVALID_REQUEST,
    JSONRPC_PARSE_ERROR,
    SUPPORTED_PROTOCOL_VERSIONS,
    handle_jsonrpc_message,
    jsonrpc_error,
)


def _content_type_is_json(request: Request) -> bool:
    raw_type = (request.content_type or '').split(';', 1)[0].strip().lower()
    return raw_type == 'application/json'


class McpEndpointView(APIView):
    """Streamable HTTP JSON-RPC 2.0 endpoint for external MCP clients."""

    # Signals ApiTokenSurfaceMiddleware that this view accepts both
    # ProjectApiToken (`ofp_pat_`) and MCP OAuth (`ofp_mcp_at_`) credentials
    # without adding /api/mcp/ to the REST OpenAPI schema.
    mcp_endpoint = True
    authentication_classes = [McpBearerAuthentication]
    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [McpProtocolRateThrottle]

    def _reject_invalid_origin(self, request: Request) -> Response | None:
        if validate_mcp_origin(request):
            return None
        return Response(
            {'detail': 'Origin header is not allowed for MCP requests.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    def _validate_protocol_header(self, request: Request) -> Response | None:
        protocol_version = (request.META.get('HTTP_MCP_PROTOCOL_VERSION') or '').strip()
        if protocol_version and protocol_version not in SUPPORTED_PROTOCOL_VERSIONS:
            return Response(
                jsonrpc_error(None, JSONRPC_INVALID_REQUEST, 'Unsupported MCP-Protocol-Version.'),
                status=status.HTTP_400_BAD_REQUEST,
            )
        return None

    def _parse_json_body(self, request: Request) -> tuple[Any, Response | None]:
        if not _content_type_is_json(request):
            return None, Response(
                {'detail': 'Content-Type must be application/json.'},
                status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            )
        max_bytes = int(getattr(settings, 'MCP_MAX_REQUEST_BYTES', 2 * 1024 * 1024))
        raw_body = request._request.body
        if len(raw_body) > max_bytes:
            return None, Response(
                {'detail': 'MCP request payload exceeds maximum allowed size.'},
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )
        try:
            payload = json.loads(raw_body.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None, Response(
                jsonrpc_error(None, JSONRPC_PARSE_ERROR, 'Invalid JSON payload.'),
                status=status.HTTP_400_BAD_REQUEST,
            )
        return payload, None

    @extend_schema(exclude=True)
    def post(self, request: Request) -> HttpResponse:
        if (origin_error := self._reject_invalid_origin(request)) is not None:
            return origin_error
        if (header_error := self._validate_protocol_header(request)) is not None:
            return header_error
        payload, parse_error = self._parse_json_body(request)
        if parse_error is not None:
            return parse_error

        outcome = handle_jsonrpc_message(payload, request=request)
        if outcome.status_code == status.HTTP_202_ACCEPTED:
            response = HttpResponse(status=status.HTTP_202_ACCEPTED)
        else:
            response = Response(outcome.body, status=outcome.status_code)
        response['Cache-Control'] = 'no-store'
        for header_name, header_value in (outcome.headers or {}).items():
            response[header_name] = header_value
        return response

    @extend_schema(exclude=True)
    def get(self, request: Request) -> Response:
        if (origin_error := self._reject_invalid_origin(request)) is not None:
            return origin_error
        response = Response(
            {'detail': 'Server-initiated SSE streams are not enabled on this MCP endpoint.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        response['Allow'] = 'POST, OPTIONS'
        return response

    @extend_schema(exclude=True)
    def delete(self, request: Request) -> Response:
        if (origin_error := self._reject_invalid_origin(request)) is not None:
            return origin_error
        response = Response(
            {'detail': 'This MCP endpoint is stateless and does not manage server sessions.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        response['Allow'] = 'POST, OPTIONS'
        return response
