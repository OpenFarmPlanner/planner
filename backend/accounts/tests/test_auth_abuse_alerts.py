"""Tests for bounded sustained authentication abuse operator alerts (#2021)."""

from __future__ import annotations

import logging
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import RequestFactory, override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.auth_abuse_alerts import (
    QUOTA_KEY,
    SUBJECT,
    _peer_bucket,
    record_auth_throttle,
    record_login_failure,
    record_registration_abuse,
    record_token_failure,
)
from accounts.turnstile import TurnstileOutcome
from config.logging_filters import SkipDisallowedHostEmails

RECIPIENT = 'security-alerts@example.test'
CAPTURE = 'accounts.tests.test_operator_alerts.CapturedTransport'
LOGIN_URL = '/openfarmplanner/api/auth/login/'
REGISTER_URL = '/openfarmplanner/api/auth/register/'
ACTIVATE_URL = '/openfarmplanner/api/auth/activate/'
RESET_CONFIRM_URL = '/openfarmplanner/api/auth/password-reset-confirm/'
RESTORE_URL = '/openfarmplanner/api/auth/account/restore/'


@override_settings(
    OPERATOR_ALERT_EMAILS=[RECIPIENT],
    REGISTRATION_ALERT_SEND_ASYNC=False,
    EMAIL_BACKEND=CAPTURE,
    DEPLOYMENT_ENVIRONMENT='test',
    AUTH_ABUSE_WINDOW_SECONDS=900,
    AUTH_ABUSE_ALERT_COOLDOWN_SECONDS=1800,
    AUTH_ABUSE_ALERT_HOURLY_QUOTA=6,
    AUTH_ABUSE_LOGIN_FAILURE_GLOBAL_THRESHOLD=6,
    AUTH_ABUSE_MIN_DISTINCT_BUCKETS=3,
    AUTH_ABUSE_LOGIN_FAILURE_PEER_THRESHOLD=4,
    AUTH_ABUSE_CORROBORATING_THROTTLE_THRESHOLD=2,
    AUTH_ABUSE_THROTTLE_THRESHOLD=4,
    AUTH_ABUSE_TOKEN_FAILURE_THRESHOLD=4,
    AUTH_ABUSE_REGISTRATION_ABUSE_THRESHOLD=4,
)
class AuthAbuseAlertsTests(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        mail.outbox.clear()
        self.factory = RequestFactory()
        self.user = get_user_model().objects.create_user(
            username='synthetic_user',
            email='victim@example.test',
            password='CorrectPassword!123',
        )

    def _distinct_ips(self, count: int) -> list[str]:
        ips: list[str] = []
        seen_buckets: set[str] = set()
        for octet in range(1, 255):
            ip = f'198.51.100.{octet}'
            req = self.factory.post(LOGIN_URL, REMOTE_ADDR=ip)
            bucket = _peer_bucket(req)
            if bucket and bucket not in seen_buckets:
                seen_buckets.add(bucket)
                ips.append(ip)
            if len(ips) == count:
                return ips
        raise AssertionError(f'Could not find {count} distinct peer buckets')

    def _cache_keys(self) -> list[str]:
        raw = getattr(cache, '_cache', {})
        return [str(k) for k in raw]

    def test_sparse_and_routine_traffic_stays_quiet(self) -> None:
        # Isolated failed login
        resp = self.client.post(
            LOGIN_URL,
            {'email': self.user.email, 'password': 'wrong-password'},
            format='json',
            REMOTE_ADDR='198.51.100.10',
        )
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.data['code'], 'invalid_credentials')

        # Routine registration validation failure (missing fields)
        resp = self.client.post(REGISTER_URL, {}, format='json', REMOTE_ADDR='198.51.100.11')
        self.assertEqual(resp.status_code, 400)

        # Ordinary 200 probe and 401/403 on protected endpoint
        self.client.get('/openfarmplanner/api/auth/me/', REMOTE_ADDR='198.51.100.12')
        resp = self.client.get('/openfarmplanner/api/auth/account/data-export/')
        self.assertIn(resp.status_code, (401, 403))

        # Non-auth throttle scope is ignored
        req = self.factory.post('/openfarmplanner/api/crops/', REMOTE_ADDR='198.51.100.13')
        for _ in range(10):
            self.assertFalse(record_auth_throttle(req, 'user_write'))

        self.assertEqual(mail.outbox, [])

    def test_shared_network_single_peer_without_throttles_stays_quiet(self) -> None:
        # Even above the global threshold, a single peer bucket without corroborating
        # auth_login 429s must stay quiet so NAT offices don't page operators.
        shared_ip = '203.0.113.5'
        req = self.factory.post(LOGIN_URL, REMOTE_ADDR=shared_ip)
        for _ in range(8):
            self.assertFalse(record_login_failure(req, operation='login'))
        self.assertEqual(mail.outbox, [])

    def test_single_peer_corroborated_by_auth_login_throttles_alerts_once(self) -> None:
        ip = '203.0.113.42'
        req = self.factory.post(LOGIN_URL, REMOTE_ADDR=ip)
        for _ in range(4):
            record_login_failure(req, operation='login')
        self.assertEqual(mail.outbox, [])

        record_auth_throttle(req, 'auth_login')
        self.assertEqual(mail.outbox, [])

        # Second corroborating auth_login 429 triggers the rule regardless of order.
        record_auth_throttle(req, 'auth_login')
        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.subject, SUBJECT)
        self.assertEqual(message.to, [RECIPIENT])
        self.assertIn('Rule: sustained_login_failures', message.body)
        self.assertIn('Corroboration: single_peer_corroborated_by_rate_limits', message.body)
        self.assertIn('Severity: suspected_abuse (unconfirmed)', message.body)
        self.assertIn('Silence alone does not confirm', message.body)
        self.assertNotIn(ip, message.body)

    def test_distributed_login_failures_trigger_via_real_endpoints_and_scrub_pii(self) -> None:
        ips = self._distinct_ips(3)
        sensitive_email = 'target-person@example.test'
        sensitive_password = 'SuperSecretPassword!999'

        for i in range(6):
            ip = ips[i % len(ips)]
            resp = self.client.post(
                LOGIN_URL if i < 5 else RESTORE_URL,
                {'email': sensitive_email, 'password': sensitive_password},
                format='json',
                REMOTE_ADDR=ip,
                HTTP_X_FORWARDED_FOR='10.20.30.40',
            )
            self.assertEqual(resp.status_code, 401 if i < 5 else 400)

        self.assertEqual(len(mail.outbox), 1)
        body = mail.outbox[0].body
        self.assertIn('Rule: sustained_login_failures', body)
        self.assertIn('Corroboration: distributed_peer_buckets', body)
        self.assertIn('Window seconds: 900', body)
        self.assertIn('Window event count: 6', body)
        self.assertIn('docs/application-incidents.md#sustained-authentication-abuse-alerts', body)

        # Ensure zero PII leaks into emails or cache keys.
        for ip in (*ips, '10.20.30.40'):
            self.assertNotIn(ip, body)
        self.assertNotIn(sensitive_email, body)
        self.assertNotIn(sensitive_password, body)
        self.assertNotIn('target-person', body)

        keys_joined = ' '.join(self._cache_keys())
        for ip in (*ips, '10.20.30.40'):
            self.assertNotIn(ip, keys_joined)
        self.assertNotIn(sensitive_email, keys_joined)
        self.assertNotIn(sensitive_password, keys_joined)

    def test_spoofed_forwarding_headers_are_ignored(self) -> None:
        # All requests share one REMOTE_ADDR even though X-Forwarded-For rotates.
        # Distinct buckets must remain 1, so the distributed rule never fires.
        for i in range(10):
            req = self.factory.post(
                LOGIN_URL,
                REMOTE_ADDR='198.51.100.77',
                HTTP_X_FORWARDED_FOR=f'192.0.2.{i + 1}',
                HTTP_FORWARDED=f'for=192.0.2.{i + 1}',
            )
            record_login_failure(req, operation='login')
        self.assertEqual(mail.outbox, [])

    def test_sustained_auth_rate_limits_rule_and_cooldown_followup(self) -> None:
        req = self.factory.post(LOGIN_URL, REMOTE_ADDR='198.51.100.20')
        with patch('accounts.auth_abuse_alerts._deliver', return_value=1) as deliver:
            for _ in range(3):
                record_auth_throttle(req, 'auth_register')
            self.assertEqual(deliver.call_count, 0)

            record_auth_throttle(req, 'auth_register,auth_register_domain')
            self.assertEqual(deliver.call_count, 1)
            self.assertIn('Rule: sustained_auth_rate_limits', deliver.call_args.args[1])
            self.assertIn('Operation: auth_register', deliver.call_args.args[1])
            self.assertIn('Occurrences since previous alert: 1', deliver.call_args.args[1])

            # Further triggers inside cooldown are suppressed and counted for follow-up.
            record_auth_throttle(req, 'auth_login')
            record_auth_throttle(req, 'auth_login')
            self.assertEqual(deliver.call_count, 1)

            # Once cooldown expires, the next trigger carries the suppressed count.
            cache.delete('auth_abuse:rule:sustained_auth_rate_limits:cooldown')
            record_auth_throttle(req, 'auth_login')
            self.assertEqual(deliver.call_count, 2)
            self.assertIn('Occurrences since previous alert: 3', deliver.call_args.args[1])

    def test_throttle_middleware_hooks_real_auth_429(self) -> None:
        from django.http import HttpResponse

        from config.throttle_log import ThrottledRequestLogMiddleware, record_throttled_scope

        def view_429(request):
            record_throttled_scope(request, 'auth_password_reset_request')
            return HttpResponse('throttled', status=429)

        middleware = ThrottledRequestLogMiddleware(view_429)
        for _ in range(4):
            req = self.factory.post(
                '/openfarmplanner/api/auth/password-reset/',
                REMOTE_ADDR='198.51.100.31',
            )
            self.assertEqual(middleware(req).status_code, 429)

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('Rule: sustained_auth_rate_limits', mail.outbox[0].body)
        self.assertIn('Operation: auth_password_reset_request', mail.outbox[0].body)

    def test_sustained_token_failures_via_activation_and_reset_views(self) -> None:
        for _ in range(2):
            resp = self.client.post(
                ACTIVATE_URL,
                {'uid': 'invalid-uid', 'token': 'bad-token-secret'},
                format='json',
                REMOTE_ADDR='198.51.100.50',
            )
            self.assertEqual(resp.status_code, 400)
        self.assertEqual(mail.outbox, [])

        for _ in range(2):
            resp = self.client.post(
                RESET_CONFIRM_URL,
                {
                    'uid': 'invalid-uid',
                    'token': 'bad-reset-token-secret',
                    'password': 'NewValidPassword!123',
                    'password_confirm': 'NewValidPassword!123',
                },
                format='json',
                REMOTE_ADDR='198.51.100.50',
            )
            self.assertEqual(resp.status_code, 400)

        self.assertEqual(len(mail.outbox), 1)
        body = mail.outbox[0].body
        self.assertIn('Rule: sustained_token_failures', body)
        self.assertNotIn('bad-token-secret', body)
        self.assertNotIn('bad-reset-token-secret', body)
        self.assertNotIn('NewValidPassword!123', body)

    def test_sustained_registration_abuse_excludes_turnstile_outage(self) -> None:
        # Turnstile UNAVAILABLE must NOT count toward registration abuse alerts.
        with (
            patch('accounts.views.turnstile_enabled', return_value=True),
            patch(
                'accounts.views.verify_turnstile_token',
                return_value=TurnstileOutcome.UNAVAILABLE,
            ),
        ):
            for _ in range(5):
                resp = self.client.post(
                    REGISTER_URL,
                    {'email': 'a@example.test', 'password': 'ValidPassword!123'},
                    format='json',
                    REMOTE_ADDR='198.51.100.60',
                )
                self.assertEqual(resp.status_code, 503)
        self.assertEqual(mail.outbox, [])

        # Honeypot responses stay indistinguishable (201) and count toward abuse.
        for i in range(2):
            resp = self.client.post(
                REGISTER_URL,
                {
                    'email': f'bot{i}@example.test',
                    'password': 'ValidPassword!123',
                    'website': 'https://spam.invalid',
                },
                format='json',
                REMOTE_ADDR='198.51.100.60',
            )
            self.assertEqual(resp.status_code, 201)
        self.assertEqual(mail.outbox, [])

        # Turnstile REJECTED responses count toward abuse.
        with (
            patch('accounts.views.turnstile_enabled', return_value=True),
            patch('accounts.views.verify_turnstile_token', return_value=TurnstileOutcome.REJECTED),
        ):
            for _ in range(2):
                resp = self.client.post(
                    REGISTER_URL,
                    {'email': 'b@example.test', 'password': 'ValidPassword!123'},
                    format='json',
                    REMOTE_ADDR='198.51.100.60',
                )
                self.assertEqual(resp.status_code, 400)

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('Rule: sustained_registration_abuse', mail.outbox[0].body)
        self.assertNotIn('spam.invalid', mail.outbox[0].body)

    def test_activation_nonexistent_uid_returns_404_and_counts_token_failure(self) -> None:
        from django.utils.encoding import force_bytes
        from django.utils.http import urlsafe_base64_encode

        missing_uid = urlsafe_base64_encode(force_bytes(999999))
        for _ in range(4):
            resp = self.client.post(
                ACTIVATE_URL,
                {'uid': missing_uid, 'token': 'probe-token'},
                format='json',
                REMOTE_ADDR='198.51.100.55',
            )
            self.assertEqual(resp.status_code, 404)

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('Rule: sustained_token_failures', mail.outbox[0].body)
        self.assertNotIn('probe-token', mail.outbox[0].body)

    def test_registration_ip_cap_returns_429_and_counts_registration_abuse(self) -> None:
        with patch('accounts.views.registration_ip_limit_exceeded', return_value=True):
            for _ in range(4):
                resp = self.client.post(
                    REGISTER_URL,
                    {'email': 'cap@example.test', 'password': 'ValidPassword!123'},
                    format='json',
                    REMOTE_ADDR='198.51.100.66',
                )
                self.assertEqual(resp.status_code, 429)

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('Rule: sustained_registration_abuse', mail.outbox[0].body)
        self.assertIn('Operation: ip_registration_cap', mail.outbox[0].body)

    @override_settings(OPERATOR_ALERT_EMAILS=[])
    def test_empty_operator_alert_emails_sends_nothing(self) -> None:
        req = self.factory.post(LOGIN_URL, REMOTE_ADDR='198.51.100.70')
        for _ in range(6):
            self.assertFalse(record_token_failure(req, operation='activation_token'))
        self.assertEqual(mail.outbox, [])

    def test_high_cardinality_flood_stays_bounded(self) -> None:
        # Simulate 300 distinct peers; cache keys must stay bounded (<= 256 peer keys + overhead).
        for i in range(300):
            ip = f'198.51.{i // 250}.{(i % 250) + 1}'
            req = self.factory.post(LOGIN_URL, REMOTE_ADDR=ip)
            record_login_failure(req, operation='login')

        peer_keys = [k for k in self._cache_keys() if 'login_fail:peer:' in k]
        self.assertLessEqual(len(peer_keys), 256)

    def test_window_expiry_resets_counters(self) -> None:
        base = timezone.now()
        ips = self._distinct_ips(3)
        with patch('accounts.auth_abuse_alerts.timezone.now', return_value=base):
            for i in range(5):
                req = self.factory.post(LOGIN_URL, REMOTE_ADDR=ips[i % 3])
                record_login_failure(req, operation='login')
        self.assertEqual(mail.outbox, [])

        # Next fixed window starts fresh.
        later = base + timedelta(seconds=905)
        with patch('accounts.auth_abuse_alerts.timezone.now', return_value=later):
            req = self.factory.post(LOGIN_URL, REMOTE_ADDR=ips[0])
            self.assertFalse(record_login_failure(req, operation='login'))
        self.assertEqual(mail.outbox, [])

    @override_settings(AUTH_ABUSE_ALERT_HOURLY_QUOTA=1)
    def test_hourly_quota_caps_total_emails(self) -> None:
        req = self.factory.post(LOGIN_URL, REMOTE_ADDR='198.51.100.88')
        for _ in range(4):
            record_token_failure(req, operation='activation_token')
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(cache.get(QUOTA_KEY), 1)

        # A second rule crossing threshold in the same hour is capped by quota.
        for _ in range(4):
            record_registration_abuse(req, operation='honeypot')
        self.assertEqual(len(mail.outbox), 1)

    def test_cache_and_mail_failures_fail_closed(self) -> None:
        with patch('accounts.auth_abuse_alerts.cache.add', side_effect=RuntimeError('redis down')):
            resp = self.client.post(
                LOGIN_URL,
                {'email': self.user.email, 'password': 'wrong'},
                format='json',
                REMOTE_ADDR='198.51.100.90',
            )
            self.assertEqual(resp.status_code, 401)
            self.assertEqual(resp.data['code'], 'invalid_credentials')

        with patch('accounts.auth_abuse_alerts._deliver', side_effect=RuntimeError('smtp down')):
            req = self.factory.post(LOGIN_URL, REMOTE_ADDR='198.51.100.91')
            for _ in range(4):
                record_token_failure(req, operation='password_reset_token')

    def test_skip_disallowed_host_filter_remains_intact(self) -> None:
        log_filter = SkipDisallowedHostEmails()
        disallowed = logging.LogRecord(
            name='django.security.DisallowedHost',
            level=logging.ERROR,
            pathname='',
            lineno=1,
            msg='Invalid HTTP_HOST header',
            args=(),
            exc_info=None,
        )
        self.assertFalse(log_filter.filter(disallowed))
