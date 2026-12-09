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
        return self.cache_format % {'scope': self.scope, 'ident': token.pk}
