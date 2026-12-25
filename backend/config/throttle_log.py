"""One structured log line per refused (429) request, and a per-account daily count (#2379).

The line carries the rate-limit scope and the user id, nothing else: no IP
address, no path parameters, no payload. Gunicorn's access log has neither,
so this is what shows who hit which limit. The daily count feeds the
`check_data_growth` report; it lives in the cache, never in the database, so
a client hammering a limit causes no writes.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import date
from typing import TYPE_CHECKING

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone

if TYPE_CHECKING:
    from django.http import HttpRequest, HttpResponse

logger = logging.getLogger(__name__)

THROTTLED_SCOPES_ATTRIBUTE = 'throttled_scopes'
COUNTER_TIMEOUT_SECONDS = 3 * 24 * 60 * 60
# Keeps the flagged-account list bounded however many accounts cross the threshold.
MAX_FLAGGED_ACCOUNTS = 100


def record_throttled_scope(request: HttpRequest, scope: str) -> None:
    """Remember which scope refused the request, for the log line."""
    scopes = getattr(request, THROTTLED_SCOPES_ATTRIBUTE, None)
    if scopes is None:
        scopes = []
        setattr(request, THROTTLED_SCOPES_ATTRIBUTE, scopes)
    if scope not in scopes:
        scopes.append(scope)


def _scope(request: HttpRequest, response: HttpResponse) -> str:
    scopes = getattr(request, THROTTLED_SCOPES_ATTRIBUTE, None)
    if scopes:
        return ','.join(scopes)
    # Hand-written 429 answers (resend cooldown, moderation queue) carry a code.
    data = getattr(response, 'data', None)
    code = data.get('code') if isinstance(data, dict) else None
    return str(code) if code else 'unknown'


def _user_id(request: HttpRequest) -> int | None:
    user = getattr(request, 'user', None)
    return user.pk if user is not None and user.is_authenticated else None


def _counter_key(day: date, user_id: int) -> str:
    return f'throttled:{day.isoformat()}:{user_id}'


def _flagged_key(day: date) -> str:
    return f'throttled:{day.isoformat()}:flagged'


def _count(user_id: int) -> None:
    day = timezone.now().date()
    key = _counter_key(day, user_id)
    cache.add(key, 0, timeout=COUNTER_TIMEOUT_SECONDS)
    if cache.incr(key) != settings.GROWTH_ALERT_THROTTLED_PER_DAY:
        return
    flagged = list(cache.get(_flagged_key(day)) or [])
    if user_id not in flagged and len(flagged) < MAX_FLAGGED_ACCOUNTS:
        flagged.append(user_id)
        cache.set(_flagged_key(day), flagged, timeout=COUNTER_TIMEOUT_SECONDS)


def throttled_accounts(day: date) -> dict[int, int]:
    """Accounts that reached the daily 429 threshold on `day`, with their count."""
    flagged = cache.get(_flagged_key(day)) or []
    counts = cache.get_many([_counter_key(day, user_id) for user_id in flagged])
    return {
        user_id: int(counts.get(_counter_key(day, user_id)) or 0) for user_id in flagged
    }


class ThrottledRequestLogMiddleware:
    """Logs and counts every 429, whichever throttle or view produced it."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        response = self.get_response(request)
        if response.status_code == 429:
            self._report(request, response)
        return response

    @staticmethod
    def _report(request: HttpRequest, response: HttpResponse) -> None:
        from accounts.auth_abuse_alerts import record_auth_throttle

        scopes = _scope(request, response)
        user_id = _user_id(request)
        logger.info(
            'Request throttled scope=%s user_id=%s',
            scopes,
            user_id if user_id is not None else '-',
        )
        record_auth_throttle(request, scopes)
        if user_id is None:
            return
        try:
            _count(user_id)
        except Exception:  # noqa: BLE001 - a cache outage must not turn a 429 into a 500
            logger.warning('Throttled request counter unavailable')
