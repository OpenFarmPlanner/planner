"""HTTP and WebSocket gates for the deploy maintenance switch (config/maintenance.py).

Sits right behind ``CorsMiddleware`` so a refusal carries the CORS headers the
browser needs to read it, and ahead of CSRF, authentication and every view, so
the answer is identical for every caller: nothing about sessions, tokens,
projects or the deployment is revealed.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from html import escape
from typing import Any

from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.utils.log import log_response

from config import maintenance
from config.maintenance import MaintenanceState, Mode

logger = logging.getLogger(__name__)

CODE_MAINTENANCE = 'maintenance'
CODE_WRITE_LOCKED = 'write_locked'
DETAIL = {
    Mode.MAINTENANCE: 'OpenFarmPlanner is being updated. Try again shortly.',
    Mode.WRITE_LOCK: 'OpenFarmPlanner is being updated. Saving is possible again shortly.',
}
CODES = {Mode.MAINTENANCE: CODE_MAINTENANCE, Mode.WRITE_LOCK: CODE_WRITE_LOCKED}
# Daphne only sends 1000 or application codes (3000-4999), so 1013 is not possible;
# 4503 follows the 4401/4403 convention of the consumers (HTTP 503 as application code).
WEBSOCKET_CLOSE_MAINTENANCE = 4503

_HTML_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>OpenFarmPlanner is being updated</title>
</head>
<body style="font-family: sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem;">
<h1>OpenFarmPlanner is being updated</h1>
<p>{detail}</p>
<p>Please try again in about {retry_after} seconds.</p>
</body>
</html>
"""


def _health_path() -> str:
    prefix = settings.URL_PREFIX.strip('/')
    return f'/{prefix}/api/health/' if prefix else '/api/health/'


def _api_prefixes() -> tuple[str, ...]:
    prefix = settings.URL_PREFIX.strip('/')
    base = f'/{prefix}' if prefix else ''
    return (f'{base}/api/', '/openfarmplanner/api/')


def refusal_response(request: HttpRequest, state: MaintenanceState) -> HttpResponse:
    """Build the 503 contract: bounded Retry-After, no-store, stable machine code."""
    detail = DETAIL[state.mode]
    if _wants_html(request):
        response: HttpResponse = HttpResponse(
            _HTML_PAGE.format(detail=escape(detail), retry_after=state.retry_after),
            status=503,
            content_type='text/html; charset=utf-8',
        )
    else:
        response = JsonResponse(
            {'code': CODES[state.mode], 'detail': detail, 'retry_after': state.retry_after},
            status=503,
        )
    response['Retry-After'] = str(state.retry_after)
    response['Cache-Control'] = 'no-store'
    # An expected refusal, not a server error: keep it out of the ERROR-level
    # django.request log, which e-mails the admins for every 5xx.
    log_response('Maintenance refusal', request=request, response=response, level='info')
    return response


def _wants_html(request: HttpRequest) -> bool:
    """HTML for browser navigation and admin forms, JSON for everything API-shaped."""
    if request.path_info.startswith(_api_prefixes()):
        return False
    return 'text/html' in request.headers.get('Accept', '')


class MaintenanceMiddleware:
    """Answer 503 while the write lock or maintenance mode is on.

    Reads pass under the write lock; every other method is a write. The health
    probe is always exempt so ops can confirm readiness before releasing.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        if request.path_info == _health_path():
            return self.get_response(request)
        mode = maintenance.current_mode()
        is_write = request.method not in maintenance.SAFE_METHODS
        if mode is Mode.MAINTENANCE or (mode is Mode.WRITE_LOCK and is_write):
            return refusal_response(request, maintenance.current_state())
        if not is_write:
            return self.get_response(request)
        return self._serve_write(request)

    def _serve_write(self, request: HttpRequest) -> HttpResponse:
        # The slot is taken before the state is read again: a write that passed the
        # first check while ops was enabling the lock is either already counted by
        # the drain or sees the sentinel here and is refused.
        with maintenance.write_slot() as acquired:
            state = maintenance.current_state()
            if not acquired or state.active:
                return refusal_response(request, state if state.active else _retry_state())
            return self.get_response(request)


def _retry_state() -> MaintenanceState:
    """State used when the drain lock stayed contended, i.e. a lock is being enabled."""
    return MaintenanceState(Mode.WRITE_LOCK, maintenance.bounded_retry_after(None))


ASGIReceive = Callable[[], Awaitable[dict[str, Any]]]
ASGISend = Callable[[dict[str, Any]], Awaitable[None]]
ASGIApp = Callable[[dict[str, Any], ASGIReceive, ASGISend], Awaitable[None]]


class MaintenanceWebsocketGate:
    """Close WebSocket handshakes with application code 4503 during maintenance.

    The socket carries read-only invalidations, so the write lock leaves it
    alone. A browser cannot read the status of a refused handshake; accepting
    and then closing with 4503 gives the client a machine-readable reason, and
    its existing reconnect backoff does the retrying. Where the server offers the
    ASGI denial-response extension, a plain 503 is sent instead.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: ASGIReceive, send: ASGISend) -> None:
        if scope['type'] != 'websocket' or maintenance.current_mode() is not Mode.MAINTENANCE:
            await self.app(scope, receive, send)
            return
        state = maintenance.current_state()
        await receive()  # websocket.connect
        if 'websocket.http.response' in scope.get('extensions', {}):
            await self._deny_with_503(send, state)
        else:
            await send({'type': 'websocket.accept'})
            await send({
                'type': 'websocket.close',
                'code': WEBSOCKET_CLOSE_MAINTENANCE,
                'reason': CODE_MAINTENANCE,
            })

    @staticmethod
    async def _deny_with_503(send: ASGISend, state: MaintenanceState) -> None:
        await send({
            'type': 'websocket.http.response.start',
            'status': 503,
            'headers': [
                (b'retry-after', str(state.retry_after).encode()),
                (b'cache-control', b'no-store'),
            ],
        })
        await send({'type': 'websocket.http.response.body', 'body': b''})
