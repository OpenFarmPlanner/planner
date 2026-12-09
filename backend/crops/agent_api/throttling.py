"""Rate limiting for crop-library API token requests.

Read and write are split into separate per-token scopes so polling cannot
starve the token's own write budget. This platform-admin token keeps these
ceilings instead of the per-user write budget and the library write scope
(#1650, #2376).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from rest_framework.throttling import SimpleRateThrottle

from config.rate_limit_headers import RateLimitHeadersMixin

from .permissions import get_request_crop_library_token

if TYPE_CHECKING:
    from rest_framework.request import Request
    from rest_framework.views import APIView

SAFE_METHODS = ('GET', 'HEAD', 'OPTIONS')


class CropLibraryTokenReadRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Rate-limits read requests authenticated by a crop-library API token."""

    scope = 'crop_library_token_read'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        if request.method not in SAFE_METHODS:
            return None
        token = get_request_crop_library_token(request)
        if token is None:
            return None
        return self.cache_format % {'scope': self.scope, 'ident': token.pk}


class CropLibraryTokenWriteRateThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    """Rate-limits write requests authenticated by a crop-library API token."""

    scope = 'crop_library_token_write'

    def get_cache_key(self, request: Request, view: APIView) -> str | None:
        if request.method in SAFE_METHODS:
            return None
        token = get_request_crop_library_token(request)
        if token is None:
            return None
        return self.cache_format % {'scope': self.scope, 'ident': token.pk}
