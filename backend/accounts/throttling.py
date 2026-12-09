from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from rest_framework.throttling import SimpleRateThrottle

from config.rate_limit_headers import RateLimitHeadersMixin

if TYPE_CHECKING:
    from rest_framework.request import Request
    from rest_framework.views import APIView


class EmailDomainRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Throttles registration attempts by the submitted email's domain.

    Complements the IP-scoped `auth_register` throttle: an attacker rotating
    IPs but reusing one throwaway-domain family is still bounded.

    This runs as a global default throttle class, so it must opt in per view:
    only views setting `throttle_email_domain = True` are covered. Without
    that gate every endpoint taking an `email` in its body (login, password
    reset, resend activation) would share one domain-wide bucket, and all
    users behind a common domain would lock each other out.
    """

    scope = 'auth_register_domain'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        from accounts.serializers import normalize_email_lower

        if not getattr(view, 'throttle_email_domain', False):
            return None

        # A non-dict body (a bare JSON list, say) must not raise here: this
        # throttle runs before the view's own validation, so an AttributeError
        # would turn a 400 into a 500.
        data = getattr(request, 'data', None)
        email = data.get('email') if isinstance(data, Mapping) else None
        if not email:
            return None
        try:
            domain = normalize_email_lower(str(email)).rsplit('@', 1)[-1]
        except (ValueError, TypeError):
            return None
        if not domain:
            return None
        return self.cache_format % {'scope': self.scope, 'ident': domain}


SAFE_METHODS = ('GET', 'HEAD', 'OPTIONS')


def _write_budget_user_id(request: Request) -> int | None:
    """The user whose write budget a request draws on, or None when none applies.

    The browser session and all of the user's project API tokens share one
    budget. Reads, anonymous requests and the platform admin's crop-library
    token (which keeps its own ceilings, #1650) do not draw on it.
    """
    from crops.agent_api.permissions import get_request_crop_library_token

    if request.method in SAFE_METHODS:
        return None
    user = getattr(request, 'user', None)
    if user is None or not user.is_authenticated:
        return None
    if get_request_crop_library_token(request) is not None:
        return None
    return user.pk


class UserWriteRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """The sustained per-user write budget (#2376), the same for every account.

    Independent of account age, trust level and the self-declared client
    type, so a person and their automation get the same limits. Invalid
    requests count too. See docs/account-trust-levels.md.
    """

    scope = 'user_write'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        user_id = _write_budget_user_id(request)
        if user_id is None:
            return None
        return self.cache_format % {'scope': self.scope, 'ident': user_id}


class UserWriteBurstRateThrottle(UserWriteRateThrottle):
    """The short burst window of the same per-user write budget."""

    scope = 'user_write_burst'


class LibraryWriteRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Per-user ceiling on contributions to the public crop library (#2376).

    Applies to every trust level, on top of the user write budget and the
    moderation rules. A view opts a request in through
    `is_library_write(request)`; trade-name edits and reports keep their own
    scopes.
    """

    scope = 'library_write'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        user_id = _write_budget_user_id(request)
        if user_id is None:
            return None
        is_library_write = getattr(view, 'is_library_write', None)
        if not callable(is_library_write) or not is_library_write(request):
            return None
        if _is_direct_library_token(request):
            # Bounded by its own scope instead (LibraryAdminTokenWriteRateThrottle, #1650).
            return None
        return self.cache_format % {'scope': self.scope, 'ident': user_id}


def _is_direct_library_token(request: Request) -> bool:
    from farm.agent_api.permissions import get_request_api_token

    token = get_request_api_token(request)
    return token is not None and token.edits_library_directly()


class ClientErrorReportIpRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Per-IP limit for the unauthenticated client error report endpoint."""

    scope = 'client_error_report'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}


class ClientErrorReportGlobalRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """One bucket shared by every client, so rotating IPs cannot flood the alert pipeline."""

    scope = 'client_error_report_global'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        return self.cache_format % {'scope': self.scope, 'ident': 'all'}
