"""IETF RateLimit headers for throttled API responses (#2376).

Every throttle that mixes in `RateLimitHeadersMixin` records its budget on the
request once it has counted the request; `RateLimitHeadersMiddleware` then
answers with `RateLimit-Policy` (quota `q`, window `w` in seconds) and
`RateLimit` (remaining `r`, seconds until a slot frees `t`) in the structured
form of draft-ietf-httpapi-ratelimit-headers, one item per applied scope. A
`429` keeps DRF's `Retry-After` header and `retry_after` body field.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from rest_framework.throttling import ScopedRateThrottle

from config.throttle_log import record_throttled_scope

if TYPE_CHECKING:
    from django.http import HttpRequest, HttpResponse
    from rest_framework.request import Request
    from rest_framework.views import APIView

POLICIES_ATTRIBUTE = 'rate_limit_policies'


@dataclass(frozen=True)
class RateLimitPolicy:
    name: str
    quota: int
    window_seconds: int
    remaining: int
    reset_seconds: int


class RateLimitHeadersMixin:
    """Records the scope's budget for the response headers after counting a request.

    Mix in before a `SimpleRateThrottle` subclass. A throttle that does not
    apply to the request (no cache key, no rate) records nothing.
    """

    def allow_request(self, request: Request, view: APIView) -> bool:
        allowed = super().allow_request(request, view)  # type: ignore[misc]
        if getattr(self, 'key', None) is not None:
            _record(request, self._rate_limit_policy())
            if not allowed:
                record_throttled_scope(
                    getattr(request, '_request', request), getattr(self, 'scope', 'unknown'),
                )
        return allowed

    def _rate_limit_policy(self) -> RateLimitPolicy:
        throttle: Any = self
        history = throttle.history
        remaining = max(0, throttle.num_requests - len(history))
        reset = throttle.duration - (throttle.now - history[-1]) if history else 0
        return RateLimitPolicy(
            name=throttle.scope,
            quota=throttle.num_requests,
            window_seconds=throttle.duration,
            remaining=remaining,
            reset_seconds=max(0, math.ceil(reset)),
        )


class ReportingScopedRateThrottle(RateLimitHeadersMixin, ScopedRateThrottle):
    """DRF's per-view `throttle_scope` throttle, with RateLimit headers."""


def _record(request: Request, policy: RateLimitPolicy) -> None:
    http_request = getattr(request, '_request', request)
    policies = getattr(http_request, POLICIES_ATTRIBUTE, None)
    if policies is None:
        policies = []
        setattr(http_request, POLICIES_ATTRIBUTE, policies)
    policies.append(policy)


class RateLimitHeadersMiddleware:
    """Adds `RateLimit-Policy` and `RateLimit` for every scope that counted the request."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        response = self.get_response(request)
        policies: list[RateLimitPolicy] = getattr(request, POLICIES_ATTRIBUTE, None) or []
        if policies:
            response.headers['RateLimit-Policy'] = ', '.join(
                f'"{policy.name}";q={policy.quota};w={policy.window_seconds}' for policy in policies
            )
            response.headers['RateLimit'] = ', '.join(
                f'"{policy.name}";r={policy.remaining};t={policy.reset_seconds}'
                for policy in policies
            )
        return response
