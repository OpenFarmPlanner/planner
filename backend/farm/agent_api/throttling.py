"""Read rate limit for project API token requests.

Writes draw on the token owner's per-user write budget
(`accounts.throttling.UserWriteRateThrottle`, #2376), shared with the
browser session and every other token of the same user, so a second token
does not double it. Reads keep a per-token ceiling (`api_token_read`) as a
polling guard. The `X-Client-Declared-Type: agent` header no longer changes
any limit; it only labels crop-library contributions.

The class is a no-op (returns None from `get_cache_key`) for anything but a
token read, so it sits in `DEFAULT_THROTTLE_CLASSES` unconditionally.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from rest_framework.throttling import SimpleRateThrottle

from config.rate_limit_headers import RateLimitHeadersMixin
from farm.agent_api.permissions import get_request_api_token

if TYPE_CHECKING:
    from rest_framework.request import Request
    from rest_framework.views import APIView

SAFE_METHODS = ('GET', 'HEAD', 'OPTIONS')


class ApiTokenReadRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Rate-limits read requests authenticated by a project API token."""

    scope = 'api_token_read'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        if request.method not in SAFE_METHODS:
            return None
        token = get_request_api_token(request)
        if token is None:
            return None
        ident = getattr(token, 'read_throttle_ident', token.pk)
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class LibraryAdminTokenWriteRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Per-token ceiling on live crop-library writes by a direct-edit token (#1650).

    Replaces the per-user `library_write` scope for a token whose superuser
    owner opted it into direct library edits, so a research batch can sync
    hundreds of entries without sharing the browser's contribution budget.
    The per-user write budget still applies.
    """

    scope = 'library_admin_token_write'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        if request.method in SAFE_METHODS:
            return None
        token = get_request_api_token(request)
        if token is None or not token.edits_library_directly():
            return None
        is_library_write = getattr(view, 'is_library_write', None)
        if not callable(is_library_write) or not is_library_write(request):
            return None
        return self.cache_format % {'scope': self.scope, 'ident': token.pk}
