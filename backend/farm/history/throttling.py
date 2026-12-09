"""Request limits for the full project history preview."""

from rest_framework.throttling import SimpleRateThrottle, UserRateThrottle

from config.rate_limit_headers import RateLimitHeadersMixin


class ProjectRestorePreviewUserThrottle(RateLimitHeadersMixin, UserRateThrottle):
    scope = 'project_restore_preview_user'


class ProjectRestorePreviewIpThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    scope = 'project_restore_preview_ip'

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}
