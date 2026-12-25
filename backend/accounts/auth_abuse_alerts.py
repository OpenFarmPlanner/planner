"""Bounded operator alerts for sustained authentication abuse (#2021).

These signals detect sustained abnormal traffic patterns across authentication
endpoints using fixed-window counters and 256 salted peer buckets derived only
from the trusted proxy middleware's resolved ``REMOTE_ADDR``.

No raw IP addresses, emails, usernames, account IDs, tokens, URLs, headers or
request payloads are ever stored in cache keys, emitted to logs or sent in
alert emails. Every failure fails closed so alerting never alters auth status
codes, anti-enumeration behavior, throttles or registration error handling.

See docs/application-incidents.md#sustained-authentication-abuse-alerts.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from typing import TYPE_CHECKING

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from django.utils.crypto import salted_hmac

from .registration_alerts import _deliver, _dispatch

if TYPE_CHECKING:
    from django.http import HttpRequest

logger = logging.getLogger(__name__)

RETENTION = 24 * 60 * 60
QUOTA_WINDOW_SECONDS = 3600
QUOTA_KEY = 'incident:mail:quota:auth_abuse'
RUNBOOK_REF = 'docs/application-incidents.md#sustained-authentication-abuse-alerts'
SUBJECT = '[OpenFarmPlanner] Security signal: suspected authentication abuse'

AUTH_THROTTLE_SCOPES = frozenset({
    'auth_login',
    'auth_register',
    'auth_register_domain',
    'auth_activation',
    'auth_resend_activation',
    'auth_password_reset_request',
    'auth_password_reset_confirm',
})

LOGIN_FAILURE_OPERATIONS = frozenset({'login', 'account_restore'})
TOKEN_FAILURE_OPERATIONS = frozenset({
    'activation_token',
    'password_reset_token',
    'email_change_token',
})
REGISTRATION_ABUSE_OPERATIONS = frozenset({
    'honeypot',
    'ip_registration_cap',
    'turnstile_failed',
})

RULES = frozenset({
    'sustained_login_failures',
    'sustained_auth_rate_limits',
    'sustained_token_failures',
    'sustained_registration_abuse',
})

NEXT_ACTIONS = {
    'sustained_login_failures': (
        'Review aggregate auth_login 401/429 counts and trusted proxy logs; '
        'check whether a credential-stuffing wave or shared-network burst is ongoing.'
    ),
    'sustained_auth_rate_limits': (
        'Review throttled auth scope counts and web server access logs; '
        'verify existing rate limits remain effective and no legitimate outage is retrying.'
    ),
    'sustained_token_failures': (
        'Review activation/reset/email-change link failures; check whether automated '
        'token probing or a broken link template is generating repeated invalid tokens.'
    ),
    'sustained_registration_abuse': (
        'Review honeypot, Turnstile failure and per-IP registration cap counts; '
        'confirm Turnstile health and disposable-domain filtering are operating normally.'
    ),
}

LIMITATION_NOTICE = (
    'This signal indicates sustained abnormal traffic, not confirmed account compromise '
    'or exploit success. Silence alone does not confirm an account is safe or an incident resolved.'
)


def _window_seconds() -> int:
    return max(60, int(settings.AUTH_ABUSE_WINDOW_SECONDS))


def _window_id(window_seconds: int) -> int:
    return int(timezone.now().timestamp()) // window_seconds


def _counter_ttl(window_seconds: int) -> int:
    # Kept strictly <= 1 hour for default 900s window to match privacy disclosure.
    return window_seconds * 2


def _increment(key: str, lifetime: int) -> int:
    cache.add(key, 0, timeout=lifetime)
    return int(cache.incr(key))


def _peer_bucket(request: HttpRequest | None) -> str | None:
    """Resolve the canonical trusted peer into 1 of 256 fixed buckets.

    Reads only ``REMOTE_ADDR`` populated by ``TrustedProxyMiddleware`` (#880);
    arbitrary forwarding headers are never inspected.
    """
    if request is None:
        return None
    meta = getattr(request, 'META', None)
    if not isinstance(meta, dict):
        return None
    raw_ip = meta.get('REMOTE_ADDR')
    if not isinstance(raw_ip, str) or not raw_ip.strip():
        return None
    return salted_hmac('auth_abuse:peer', raw_ip.strip()).hexdigest()[:2]


def _record_distinct_bucket(key: str, bucket: str, ttl: int) -> int:
    """Track distinct peer buckets for a window in a single 256-bit integer key."""
    bit = 1 << int(bucket, 16)
    current = cache.get(key)
    mask = current if isinstance(current, int) else 0
    updated = mask | bit
    if updated != mask or current is None:
        cache.set(key, updated, timeout=ttl)
    return updated.bit_count()


def _safe_env() -> str:
    env = settings.DEPLOYMENT_ENVIRONMENT
    return env if env in {'production', 'staging', 'development', 'test'} else 'other'


def _notify(
    *,
    rule: str,
    operation: str,
    window_seconds: int,
    window_count: int,
    corroboration: str,
) -> bool:
    if rule not in RULES:
        return False
    recipients = settings.OPERATOR_ALERT_EMAILS
    if not recipients:
        return False

    count_key = f'auth_abuse:rule:{rule}:count'
    cooldown_key = f'auth_abuse:rule:{rule}:cooldown'
    _increment(count_key, RETENTION)
    cache.touch(count_key, RETENTION)

    cooldown = max(60, int(settings.AUTH_ABUSE_ALERT_COOLDOWN_SECONDS))
    if not cache.add(cooldown_key, True, timeout=cooldown):
        return True

    quota = max(1, int(settings.AUTH_ABUSE_ALERT_HOURLY_QUOTA))
    if _increment(QUOTA_KEY, QUOTA_WINDOW_SECONDS) > quota:
        return True

    occurrences = int(cache.get(count_key, 1) or 1)
    # Subtract only this snapshot so concurrent triggers remain for the next alert.
    cache.incr(count_key, -occurrences)

    body = '\n'.join((
        f'Timestamp (UTC): {timezone.now().isoformat()}',
        f'Environment: {_safe_env()}',
        f'API release: {settings.APP_VERSION}',
        'Category: auth_abuse',
        f'Rule: {rule}',
        f'Operation: {operation}',
        'Severity: suspected_abuse (unconfirmed)',
        f'Window seconds: {window_seconds}',
        f'Window event count: {window_count}',
        f'Occurrences since previous alert: {occurrences}',
        f'Corroboration: {corroboration}',
        f'Limitations: {LIMITATION_NOTICE}',
        f'Next action: {NEXT_ACTIONS[rule]}',
        f'Runbook: {RUNBOOK_REF}',
    ))

    def deliver() -> None:
        try:
            if not _deliver(SUBJECT, body, recipients):
                logger.warning('Auth abuse alert transport accepted zero messages (rule=%s)', rule)
        except Exception:  # noqa: BLE001 - never emit SMTP exceptions or alter responses
            logger.warning('Auth abuse alert transport failed (rule=%s)', rule)

    _dispatch(deliver)
    return True


def _check_login_failure_rule(
    *,
    window_id: int,
    window_seconds: int,
    bucket: str | None,
    operation: str,
    global_count: int | None = None,
    distinct_buckets: int | None = None,
    peer_count: int | None = None,
    peer_throttles: int | None = None,
) -> bool:
    global_threshold = int(settings.AUTH_ABUSE_LOGIN_FAILURE_GLOBAL_THRESHOLD)
    min_buckets = int(settings.AUTH_ABUSE_MIN_DISTINCT_BUCKETS)
    peer_threshold = int(settings.AUTH_ABUSE_LOGIN_FAILURE_PEER_THRESHOLD)
    corroborating_throttles = int(settings.AUTH_ABUSE_CORROBORATING_THROTTLE_THRESHOLD)

    if (
        global_count is not None
        and distinct_buckets is not None
        and global_count >= global_threshold
        and distinct_buckets >= min_buckets
    ):
        return _notify(
            rule='sustained_login_failures',
            operation=operation,
            window_seconds=window_seconds,
            window_count=global_count,
            corroboration='distributed_peer_buckets',
        )

    if bucket is None:
        return False

    if peer_count is None:
        peer_count = int(cache.get(f'auth_abuse:w:{window_id}:login_fail:peer:{bucket}', 0) or 0)
    if peer_throttles is None:
        peer_throttles = int(
            cache.get(f'auth_abuse:w:{window_id}:throttle_login:peer:{bucket}', 0) or 0
        )

    if peer_count >= peer_threshold and peer_throttles >= corroborating_throttles:
        return _notify(
            rule='sustained_login_failures',
            operation=operation,
            window_seconds=window_seconds,
            window_count=peer_count,
            corroboration='single_peer_corroborated_by_rate_limits',
        )
    return False


def record_login_failure(request: HttpRequest | None, *, operation: str = 'login') -> bool:
    """Record a failed password login or account-restore attempt."""
    if operation not in LOGIN_FAILURE_OPERATIONS:
        return False
    try:
        window_seconds = _window_seconds()
        window_id = _window_id(window_seconds)
        ttl = _counter_ttl(window_seconds)
        bucket = _peer_bucket(request)

        global_count = _increment(f'auth_abuse:w:{window_id}:login_fail:global', ttl)
        distinct_buckets = 0
        peer_count = 0
        if bucket is not None:
            distinct_buckets = _record_distinct_bucket(
                f'auth_abuse:w:{window_id}:login_fail:buckets',
                bucket,
                ttl,
            )
            peer_count = _increment(f'auth_abuse:w:{window_id}:login_fail:peer:{bucket}', ttl)

        return _check_login_failure_rule(
            window_id=window_id,
            window_seconds=window_seconds,
            bucket=bucket,
            operation=operation,
            global_count=global_count,
            distinct_buckets=distinct_buckets,
            peer_count=peer_count,
        )
    except Exception:  # noqa: BLE001 - fail closed when cache or alerting is unavailable
        logger.warning('Auth abuse alert unavailable (rule=sustained_login_failures)')
        return False


def record_auth_throttle(request: HttpRequest | None, scopes: Iterable[str] | str) -> bool:
    """Record a 429 response for allowlisted authentication throttle scopes."""
    if isinstance(scopes, str):
        raw_scopes = [part.strip() for part in scopes.split(',') if part.strip()]
    else:
        raw_scopes = [str(part).strip() for part in scopes if str(part).strip()]
    matched = sorted({scope for scope in raw_scopes if scope in AUTH_THROTTLE_SCOPES})
    if not matched:
        return False
    try:
        window_seconds = _window_seconds()
        window_id = _window_id(window_seconds)
        ttl = _counter_ttl(window_seconds)
        bucket = _peer_bucket(request)

        alerted = False
        if 'auth_login' in matched and bucket is not None:
            peer_throttles = _increment(
                f'auth_abuse:w:{window_id}:throttle_login:peer:{bucket}',
                ttl,
            )
            if _check_login_failure_rule(
                window_id=window_id,
                window_seconds=window_seconds,
                bucket=bucket,
                operation='login',
                peer_throttles=peer_throttles,
            ):
                alerted = True

        global_count = _increment(f'auth_abuse:w:{window_id}:throttle:global', ttl)
        if global_count >= int(settings.AUTH_ABUSE_THROTTLE_THRESHOLD):
            if _notify(
                rule='sustained_auth_rate_limits',
                operation=matched[0],
                window_seconds=window_seconds,
                window_count=global_count,
                corroboration='repeated_auth_429',
            ):
                alerted = True
        return alerted
    except Exception:  # noqa: BLE001 - fail closed when cache or alerting is unavailable
        logger.warning('Auth abuse alert unavailable (rule=sustained_auth_rate_limits)')
        return False


def record_token_failure(request: HttpRequest | None, *, operation: str) -> bool:
    """Record an invalid or expired activation, reset or email-change token attempt."""
    if operation not in TOKEN_FAILURE_OPERATIONS:
        return False
    try:
        window_seconds = _window_seconds()
        window_id = _window_id(window_seconds)
        ttl = _counter_ttl(window_seconds)
        global_count = _increment(f'auth_abuse:w:{window_id}:token_fail:global', ttl)
        if global_count >= int(settings.AUTH_ABUSE_TOKEN_FAILURE_THRESHOLD):
            return _notify(
                rule='sustained_token_failures',
                operation=operation,
                window_seconds=window_seconds,
                window_count=global_count,
                corroboration='repeated_invalid_tokens',
            )
        return False
    except Exception:  # noqa: BLE001 - fail closed when cache or alerting is unavailable
        logger.warning('Auth abuse alert unavailable (rule=sustained_token_failures)')
        return False


def record_registration_abuse(request: HttpRequest | None, *, operation: str) -> bool:
    """Record a honeypot, failed Turnstile check or per-IP registration-cap hit.

    Turnstile configuration/outage errors stay exclusively in ``registration_alerts``.
    """
    if operation not in REGISTRATION_ABUSE_OPERATIONS:
        return False
    try:
        window_seconds = _window_seconds()
        window_id = _window_id(window_seconds)
        ttl = _counter_ttl(window_seconds)
        global_count = _increment(f'auth_abuse:w:{window_id}:reg_abuse:global', ttl)
        if global_count >= int(settings.AUTH_ABUSE_REGISTRATION_ABUSE_THRESHOLD):
            return _notify(
                rule='sustained_registration_abuse',
                operation=operation,
                window_seconds=window_seconds,
                window_count=global_count,
                corroboration='repeated_registration_abuse_signals',
            )
        return False
    except Exception:  # noqa: BLE001 - fail closed when cache or alerting is unavailable
        logger.warning('Auth abuse alert unavailable (rule=sustained_registration_abuse)')
        return False
