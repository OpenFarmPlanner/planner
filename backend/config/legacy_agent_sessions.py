"""Reject sessions left over from the retired browser agent login (#1191).

The removed ``/agent-login/<token>/`` view logged a superuser in and marked
the session with ``agent_mode`` and ``agent_project_id``; every restriction on
such a session (one project, member permissions only) keyed off those
markers. With the restrictions gone, a surviving session would fall through to
the superuser's full access, so it is flushed before authentication instead:
the request continues anonymously and the browser's cookie is deleted.

Migration ``farm.0224_retire_agent_login`` already deletes these sessions from
the database session store. This guard covers what the migration cannot see:
a session store other than the database, and a session written by an old
process between the migration and the restart of every worker.

Deprecated: remove this module, its middleware entry and its WebSocket wrapper
14 days (``SESSION_COOKIE_AGE``) after the last pre-change worker stopped (in
practice: ``farm.0224_retire_agent_login`` applied in production plus 14 days),
so that no session such a worker could have written can still be loaded.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from channels.db import database_sync_to_async
from channels.middleware import BaseMiddleware
from django.conf import settings

if TYPE_CHECKING:
    from django.contrib.sessions.backends.base import SessionBase
    from django.http import HttpRequest, HttpResponse

logger = logging.getLogger(__name__)

LEGACY_AGENT_SESSION_KEYS = ('agent_mode', 'agent_project_id')


def retire_legacy_agent_session(session: SessionBase) -> bool:
    """Flush the session if it came from the retired agent login; True if it did."""
    if not any(key in session for key in LEGACY_AGENT_SESSION_KEYS):
        return False
    logger.warning(
        'Rejected a retired agent-login session (user id %s).',
        session.get('_auth_user_id', 'unknown'),
    )
    session.flush()
    return True


class LegacyAgentSessionMiddleware:
    """Flush retired agent-login sessions before authentication reads them.

    Runs right after the session middleware. Only requests that carry a session
    cookie are inspected, so cookieless requests keep their responses free of
    ``Vary: Cookie``.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        session = getattr(request, 'session', None)
        if session is not None and settings.SESSION_COOKIE_NAME in request.COOKIES:
            retire_legacy_agent_session(session)
        return self.get_response(request)


class LegacyAgentSessionWebsocketGuard(BaseMiddleware):
    """Channels counterpart: flush the session between session and auth middleware."""

    async def __call__(
        self,
        scope: dict[str, Any],
        receive: Callable[..., Any],
        send: Callable[..., Any],
    ) -> Any:
        session = scope.get('session')
        if session is not None:
            await database_sync_to_async(retire_legacy_agent_session)(session)
        return await super().__call__(scope, receive, send)
