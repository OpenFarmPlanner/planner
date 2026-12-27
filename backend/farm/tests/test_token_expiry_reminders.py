"""Tests for seven-day project API token expiry reminders (#3161)."""

from __future__ import annotations

import threading
from datetime import timedelta
from io import StringIO
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import close_old_connections, connection
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from farm.models import Project, ProjectApiToken, ProjectMembership
from farm.services.token_expiry_reminders import send_token_expiry_reminders
from notifications.models import Notification

User = get_user_model()


class TokenExpiryReminderTests(TestCase):
    def setUp(self) -> None:
        self.now = timezone.now()
        self.owner = User.objects.create_user(
            username='token-owner',
            email='token-owner@example.com',
            password='pw',
            is_active=True,
        )
        self.inactive_owner = User.objects.create_user(
            username='inactive-owner',
            email='inactive-owner@example.com',
            password='pw',
            is_active=False,
        )
        self.project = Project.objects.create(name='Reminder Farm', slug='reminder-farm')
        ProjectMembership.objects.create(
            user=self.owner, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )

    def _make_token(
        self,
        *,
        name: str = 'My agent',
        user=None,
        created_days_ago: float = 30,
        expires_in_days: float | None = 7,
        scope: str = ProjectApiToken.SCOPE_READ,
        prepare: bool = False,
        revoked: bool = False,
    ) -> tuple[ProjectApiToken, str]:
        expires_at = (
            self.now + timedelta(days=expires_in_days)
            if expires_in_days is not None else None
        )
        token, raw = ProjectApiToken.create_token(
            user=user or self.owner,
            project=self.project,
            name=name,
            scope=scope,
            expires_at=expires_at,
            library_prepare_changes=prepare,
        )
        updates = {'created_at': self.now - timedelta(days=created_days_ago)}
        if revoked:
            updates['revoked_at'] = self.now - timedelta(hours=1)
        ProjectApiToken.objects.filter(pk=token.pk).update(**updates)
        token.refresh_from_db()
        return token, raw

    def test_reminds_owner_seven_days_before_expiry_without_leaking_secrets(self) -> None:
        token, raw = self._make_token(
            name='Long-lived prepare',
            created_days_ago=83,
            expires_in_days=7,
            scope=ProjectApiToken.SCOPE_WRITE,
            prepare=True,
        )
        ordinary, ordinary_raw = self._make_token(
            name='Ordinary read',
            created_days_ago=23,
            expires_in_days=6.5,
        )

        sent = send_token_expiry_reminders(self.now)

        self.assertEqual(sent, 2)
        notes = {
            note.target_id: note
            for note in Notification.objects.filter(
                notification_type=Notification.TYPE_API_TOKEN_EXPIRING,
            )
        }
        self.assertEqual(set(notes.keys()), {token.pk, ordinary.pk})
        for tok, raw_val in ((token, raw), (ordinary, ordinary_raw)):
            note = notes[tok.pk]
            self.assertEqual(note.recipient_id, self.owner.pk)
            self.assertEqual(note.target_type, Notification.TARGET_API_TOKENS)
            self.assertEqual(set(note.context.keys()), {'name', 'expires_at'})
            self.assertEqual(note.context['name'], tok.name)
            self.assertEqual(note.context['expires_at'], tok.expires_at.isoformat())
            expected_date = tok.expires_at.date().isoformat()
            self.assertIn(tok.name, note.message)
            self.assertIn(expected_date, note.message)
            serialized = f'{note.message} {note.context!r}'
            self.assertNotIn(raw_val, serialized)
            self.assertNotIn(tok.token_hash, serialized)
            self.assertNotIn(tok.token_prefix, serialized)
            tok.refresh_from_db()
            self.assertIsNotNone(tok.expiry_reminder_sent_at)

    def test_excludes_revoked_expired_inactive_future_and_short_lived(self) -> None:
        # Outside 7-day lead window
        self._make_token(name='Far future', created_days_ago=10, expires_in_days=8)
        # No expiry
        self._make_token(name='Never expires', created_days_ago=10, expires_in_days=None)
        # Revoked
        self._make_token(name='Revoked', created_days_ago=20, expires_in_days=5, revoked=True)
        # Already expired
        self._make_token(name='Expired', created_days_ago=20, expires_in_days=-1)
        # Inactive owner
        self._make_token(
            name='Inactive', user=self.inactive_owner, created_days_ago=20, expires_in_days=5,
        )
        # Total lifetime exactly 7 days
        self._make_token(name='Seven days exact', created_days_ago=0, expires_in_days=7)
        # Total lifetime 7d 13h (morning date-picker direct-edit token)
        self._make_token(name='Seven days end-of-day', created_days_ago=0, expires_in_days=7.55)
        # Total lifetime 8 days -> MUST be reminded once inside 7-day window
        eight_day, _ = self._make_token(
            name='Eight days', created_days_ago=1, expires_in_days=7,
        )

        sent = send_token_expiry_reminders(self.now)

        self.assertEqual(sent, 1)
        note = Notification.objects.get()
        self.assertEqual(note.target_id, eight_day.pk)

    def test_idempotent_on_repeated_runs_and_catches_up_after_missed_run(self) -> None:
        # Missed day -7, running on day -2 should catch up exactly once.
        token, _ = self._make_token(name='Catch up', created_days_ago=28, expires_in_days=2)

        first = send_token_expiry_reminders(self.now)
        second = send_token_expiry_reminders(self.now)
        third = send_token_expiry_reminders(self.now + timedelta(days=1))

        self.assertEqual((first, second, third), (1, 0, 0))
        self.assertEqual(
            Notification.objects.filter(
                notification_type=Notification.TYPE_API_TOKEN_EXPIRING,
                target_id=token.pk,
            ).count(),
            1,
        )

    def test_cleanup_history_command_sends_reminders_without_logging_secrets(self) -> None:
        token, raw = self._make_token(name='Via cleanup', created_days_ago=25, expires_in_days=5)
        out = StringIO()

        with mock.patch('django.utils.timezone.now', return_value=self.now):
            call_command('cleanup_history', stdout=out)

        output = out.getvalue()
        self.assertIn('sent 1 API token expiry reminders', output)
        self.assertNotIn(raw, output)
        self.assertNotIn(token.token_hash, output)
        self.assertNotIn(token.token_prefix, output)
        self.assertEqual(
            Notification.objects.filter(
                notification_type=Notification.TYPE_API_TOKEN_EXPIRING,
                target_id=token.pk,
            ).count(),
            1,
        )


class TokenExpiryReminderConcurrencyTests(TransactionTestCase):
    def test_concurrent_runs_send_at_most_one_reminder(self) -> None:
        if connection.vendor != 'postgresql':
            pytest.skip('Requires PostgreSQL row-level concurrency')
        now = timezone.now()
        user = User.objects.create_user(
            username='race-owner',
            email='race-owner@example.com',
            password='pw',
            is_active=True,
        )
        project = Project.objects.create(name='Race Farm', slug='race-farm')
        token, _ = ProjectApiToken.create_token(
            user=user,
            project=project,
            name='Race token',
            scope=ProjectApiToken.SCOPE_READ,
            expires_at=now + timedelta(days=6),
        )
        ProjectApiToken.objects.filter(pk=token.pk).update(created_at=now - timedelta(days=30))

        barrier = threading.Barrier(2)
        results: list[int] = []
        lock = threading.Lock()

        def worker() -> None:
            close_old_connections()
            try:
                barrier.wait(timeout=5)
                count = send_token_expiry_reminders(now)
                with lock:
                    results.append(count)
            finally:
                close_old_connections()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)

        self.assertEqual(sum(results), 1)
        self.assertEqual(
            Notification.objects.filter(
                notification_type=Notification.TYPE_API_TOKEN_EXPIRING,
                target_id=token.pk,
            ).count(),
            1,
        )
