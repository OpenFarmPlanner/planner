"""Retention of superseded contributor-trust history (#2531)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from io import StringIO
from unittest import mock
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from accounts import trust_retention
from accounts.models import (
    AccountDeletionRequest,
    AccountTrustProfile,
    AccountTrustTransition,
    CropLibraryPublicationSwitchEvent,
)
from accounts.services import finalize_account_deletion
from accounts.trust import (
    REDACTED_REFERENCE,
    TrustChangeError,
    grant_established_trust,
    is_direct_publication_enabled,
    resolve_trust_level,
    set_contributor_trust,
    set_direct_publication_enabled,
)
from accounts.trust_retention import (
    TRUST_HISTORY_CLEANUP_LEAD,
    expire_trust_history,
    is_due_for_deletion,
    retention_deadline,
)

User = get_user_model()

REVIEW = AccountTrustProfile.TRUST_REVIEW_REQUIRED
DISABLED = AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED
NEW = AccountTrustProfile.TRUST_NEW
ESTABLISHED = AccountTrustProfile.TRUST_ESTABLISHED


def utc(*args: int) -> datetime:
    return datetime(*args, tzinfo=UTC)


class RetentionDeadlineTests(SimpleTestCase):
    """Six calendar months after supersession, same day and time; clamped to the month end."""

    def test_deadline_is_six_calendar_months_later(self) -> None:
        cases = [
            (utc(2026, 1, 15, 10, 30), utc(2026, 7, 15, 10, 30)),
            (utc(2026, 8, 31, 23, 59), utc(2027, 2, 28, 23, 59)),
            (utc(2027, 8, 31, 12, 0), utc(2028, 2, 29, 12, 0)),
            (utc(2026, 3, 31, 0, 0), utc(2026, 9, 30, 0, 0)),
            (utc(2026, 12, 13, 8, 0), utc(2027, 6, 13, 8, 0)),
        ]
        for superseded_at, deadline in cases:
            with self.subTest(superseded_at=superseded_at):
                self.assertEqual(retention_deadline(superseded_at), deadline)

    def test_deadline_is_computed_in_utc(self) -> None:
        vienna = datetime(2026, 1, 1, 0, 30, tzinfo=ZoneInfo('Europe/Vienna'))

        self.assertEqual(retention_deadline(vienna), utc(2026, 6, 30, 23, 30))

    def test_the_cleanup_deletes_within_the_lead_time_before_the_deadline(self) -> None:
        superseded_at = utc(2026, 8, 31, 9, 0)
        last_moment_kept = retention_deadline(superseded_at) - TRUST_HISTORY_CLEANUP_LEAD

        self.assertTrue(is_due_for_deletion(superseded_at, now=last_moment_kept))
        self.assertFalse(
            is_due_for_deletion(superseded_at, now=last_moment_kept - timedelta(microseconds=1)),
        )


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class TrustHistoryRetentionTests(TestCase):
    def setUp(self) -> None:
        self.subject = User.objects.create_user(
            username='contributor', email='contributor@example.com', is_active=True,
        )
        self.moderator = User.objects.create_user(
            username='moderator', email='moderator@example.com', is_active=True,
        )
        self.now = timezone.now()

    def _decide(self, level: str, reason: str, *, subject: User | None = None):
        return set_contributor_trust(
            subject=subject or self.subject, level=level, actor=self.moderator, reason=reason,
        )

    def _age(self, record, *, created: datetime, superseded: datetime | None = None) -> None:
        type(record).objects.filter(pk=record.pk).update(
            created_at=created, superseded_at=superseded,
        )

    def _months_ago(self, months: int, *, days: int = 0) -> datetime:
        return trust_retention._shift_months(self.now, -months) - timedelta(days=days)

    # Supersession

    def test_a_new_decision_supersedes_the_current_one(self) -> None:
        first = self._decide(REVIEW, 'Unsourced values')
        second = self._decide(DISABLED, 'Repeated spam')

        first.refresh_from_db()
        self.assertIsNotNone(first.superseded_at)
        self.assertGreaterEqual(second.created_at, first.superseded_at)
        self.assertIsNone(second.superseded_at)

    def test_keeping_the_level_replaces_the_current_reason(self) -> None:
        first = self._decide(REVIEW, 'Spam, see contributor@example.com and phone 0123')
        replacement = self._decide(REVIEW, 'Unsourced values in three entries')

        first.refresh_from_db()
        self.assertIsNotNone(first.superseded_at)
        self.assertEqual(
            (replacement.from_level, replacement.to_level, replacement.superseded_at),
            (REVIEW, REVIEW, None),
        )
        self.assertEqual(resolve_trust_level(self.subject), REVIEW)

    def test_a_decision_on_a_stale_current_decision_is_refused(self) -> None:
        first = self._decide(REVIEW, 'First')
        set_contributor_trust(
            subject=self.subject, level=REVIEW, actor=self.moderator, reason='Second',
            expected_level=REVIEW, expected_decision_id=first.pk,
        )

        for level in (REVIEW, DISABLED):
            with self.subTest(level=level), self.assertRaises(TrustChangeError) as raised:
                set_contributor_trust(
                    subject=self.subject, level=level, actor=self.moderator, reason='Third',
                    expected_level=REVIEW, expected_decision_id=first.pk,
                )
            self.assertEqual(raised.exception.code, 'trust_decision_changed')
        self.assertEqual(AccountTrustTransition.objects.count(), 2)

    def test_a_replacement_needs_a_current_decision_and_a_new_reason(self) -> None:
        with self.assertRaises(TrustChangeError) as raised:
            self._decide(NEW, 'Nothing to replace')
        self.assertEqual(raised.exception.code, 'trust_level_unchanged')

        self._decide(REVIEW, 'Unsourced values')
        with self.assertRaises(TrustChangeError) as raised:
            self._decide(REVIEW, ' Unsourced values ')
        self.assertEqual(raised.exception.code, 'trust_reason_unchanged')
        self.assertEqual(AccountTrustTransition.objects.count(), 1)

    def test_leaving_the_trusted_level_clears_established_at(self) -> None:
        self._decide(ESTABLISHED, 'Reliable sources')
        self.assertIsNotNone(AccountTrustProfile.objects.get(user=self.subject).established_at)

        self._decide(REVIEW, 'Unsourced values')

        self.assertIsNone(AccountTrustProfile.objects.get(user=self.subject).established_at)

    def test_a_switch_change_supersedes_the_previous_one(self) -> None:
        paused = set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='Spam')
        resumed = set_direct_publication_enabled(enabled=True, actor=self.moderator, reason='Over')

        paused.refresh_from_db()
        self.assertIsNotNone(paused.superseded_at)
        self.assertIsNone(resumed.superseded_at)

    # Expiry

    def test_expired_history_goes_and_recent_history_and_the_current_decision_stay(self) -> None:
        expired = self._decide(REVIEW, 'Old reason')
        recent = self._decide(NEW, 'Lifted')
        current = self._decide(DISABLED, 'Spam wave')
        self._age(expired, created=self._months_ago(30), superseded=self._months_ago(7))
        self._age(recent, created=self._months_ago(7), superseded=self._months_ago(5))
        self._age(current, created=self._months_ago(5))

        result = expire_trust_history(now=self.now)

        self.assertEqual(result.deleted_decisions, 1)
        self.assertEqual(
            set(AccountTrustTransition.objects.values_list('pk', flat=True)),
            {recent.pk, current.pk},
        )
        self.assertEqual(resolve_trust_level(self.subject), DISABLED)

    def test_the_six_month_boundary_is_exact_at_a_month_end(self) -> None:
        kept = self._decide(REVIEW, 'Kept')
        deleted = self._decide(NEW, 'Deleted')
        self._decide(REVIEW, 'Current')
        # 31 August + 6 calendar months = 28 February 2027, minus the two-day lead.
        run_at = utc(2027, 2, 26, 9, 0)
        self._age(deleted, created=utc(2026, 8, 1), superseded=utc(2026, 8, 31, 9, 0))
        self._age(kept, created=utc(2026, 8, 1), superseded=utc(2026, 8, 31, 9, 0, 1))

        expire_trust_history(now=run_at)

        self.assertFalse(AccountTrustTransition.objects.filter(pk=deleted.pk).exists())
        self.assertTrue(AccountTrustTransition.objects.filter(pk=kept.pk).exists())

        expire_trust_history(now=run_at + timedelta(seconds=1))

        self.assertFalse(AccountTrustTransition.objects.filter(pk=kept.pk).exists())

    def test_account_activity_does_not_restart_the_clock(self) -> None:
        old = self._decide(REVIEW, 'Old reason')
        self._decide(DISABLED, 'Current')
        self._age(old, created=self._months_ago(8), superseded=self._months_ago(7))
        self.subject.last_login = self.now
        self.subject.save(update_fields=['last_login'])
        self.subject.refresh_from_db()

        expire_trust_history(now=self.now)

        self.assertFalse(AccountTrustTransition.objects.filter(pk=old.pk).exists())

    def test_expiry_never_lifts_a_restriction_or_grants_publication_rights(self) -> None:
        old_pause = set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='A')
        old_resume = set_direct_publication_enabled(enabled=True, actor=self.moderator, reason='B')
        pause = set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='C')
        restriction = self._decide(DISABLED, 'Spam')
        for event in (old_pause, old_resume):
            self._age(event, created=self._months_ago(9), superseded=self._months_ago(8))
        self._age(pause, created=self._months_ago(8))
        self._age(restriction, created=self._months_ago(24))

        result = expire_trust_history(now=self.now)

        self.assertEqual(result.deleted_switch_changes, 2)
        self.assertEqual(list(CropLibraryPublicationSwitchEvent.objects.all()), [pause])
        self.assertFalse(is_direct_publication_enabled())
        self.assertEqual(resolve_trust_level(self.subject), DISABLED)
        self.assertTrue(AccountTrustTransition.objects.filter(pk=restriction.pk).exists())

    def test_rows_from_before_supersession_was_recorded_are_marked_from_their_successor(
        self,
    ) -> None:
        first = self._decide(REVIEW, 'First')
        second = self._decide(NEW, 'Second')
        third = self._decide(DISABLED, 'Third')
        self._age(first, created=self._months_ago(10))
        self._age(second, created=self._months_ago(7))
        self._age(third, created=self._months_ago(1))
        pause = set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='A')
        resume = set_direct_publication_enabled(enabled=True, actor=self.moderator, reason='B')
        self._age(pause, created=self._months_ago(9))
        self._age(resume, created=self._months_ago(1))

        dry = expire_trust_history(now=self.now, dry_run=True)
        self.assertEqual(dry.marked_superseded, 3)
        self.assertEqual(
            AccountTrustTransition.objects.filter(superseded_at__isnull=True).count(), 3,
        )

        result = expire_trust_history(now=self.now)

        self.assertEqual(dry, result)
        self.assertEqual((result.marked_superseded, result.deleted_decisions), (3, 1))
        second.refresh_from_db()
        self.assertEqual(second.superseded_at, third.__class__.objects.get(pk=third.pk).created_at)
        self.assertFalse(AccountTrustTransition.objects.filter(pk=first.pk).exists())
        self.assertIsNone(AccountTrustTransition.objects.get(pk=third.pk).superseded_at)
        self.assertEqual(result.deleted_switch_changes, 0)
        pause.refresh_from_db()
        self.assertEqual(pause.superseded_at, resume.__class__.objects.get(pk=resume.pk).created_at)
        self.assertTrue(is_direct_publication_enabled())

    def test_a_new_decision_keeps_the_successor_dates_of_legacy_rows(self) -> None:
        first = self._decide(REVIEW, 'First')
        second = self._decide(NEW, 'Second')
        self._age(first, created=self._months_ago(10))
        self._age(second, created=self._months_ago(8))
        pause = set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='A')
        resume = set_direct_publication_enabled(enabled=True, actor=self.moderator, reason='B')
        self._age(pause, created=self._months_ago(9))
        self._age(resume, created=self._months_ago(7))

        self._decide(DISABLED, 'Third')
        set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='C')

        first.refresh_from_db()
        second.refresh_from_db()
        pause.refresh_from_db()
        resume.refresh_from_db()
        self.assertEqual(first.superseded_at, self._months_ago(8))
        self.assertGreater(second.superseded_at, self._months_ago(1))
        self.assertEqual(pause.superseded_at, self._months_ago(7))
        result = expire_trust_history(now=self.now)
        self.assertEqual((result.deleted_decisions, result.deleted_switch_changes), (1, 1))

    def test_a_second_run_changes_nothing(self) -> None:
        old = self._decide(REVIEW, 'Old')
        self._decide(NEW, 'Current')
        self._age(old, created=self._months_ago(8), superseded=self._months_ago(7))

        expire_trust_history(now=self.now)
        again = expire_trust_history(now=self.now)

        self.assertEqual(again, trust_retention.TrustHistoryExpiry(0, 0, 0, 0, 0))

    def test_deletes_in_bounded_batches(self) -> None:
        records = [self._decide(REVIEW if index % 2 else NEW, f'R{index}') for index in range(1, 6)]
        self._decide(DISABLED, 'Current')
        for index, record in enumerate(records):
            superseded = self._months_ago(7, days=index)
            self._age(record, created=superseded - timedelta(days=1), superseded=superseded)

        result = expire_trust_history(now=self.now, batch_size=2)

        self.assertEqual(result.deleted_decisions, 5)
        self.assertEqual(AccountTrustTransition.objects.count(), 1)

    def test_rows_due_earlier_after_month_end_clamping_are_not_skipped(self) -> None:
        later = [self._decide(NEW if index % 2 else REVIEW, f'Later {index}') for index in range(2)]
        due = [self._decide(REVIEW if index % 2 else NEW, f'Due {index}') for index in range(2)]
        self._decide(DISABLED, 'Current')
        run_at = utc(2027, 2, 26, 9, 0)
        # 29 August 20:00 falls due on 28 February 20:00, after the run's lead window,
        # while the later 31 August 08:00 falls due on 28 February 08:00, inside it.
        for minute, record in enumerate(later):
            superseded = utc(2026, 8, 29, 20, minute)
            self._age(record, created=superseded - timedelta(days=1), superseded=superseded)
        for minute, record in enumerate(due):
            superseded = utc(2026, 8, 31, 8, minute)
            self._age(record, created=superseded - timedelta(days=1), superseded=superseded)

        result = expire_trust_history(now=run_at, batch_size=2)

        self.assertEqual(result.deleted_decisions, 2)
        remaining = set(AccountTrustTransition.objects.values_list('pk', flat=True))
        self.assertTrue({record.pk for record in later} <= remaining)
        self.assertFalse({record.pk for record in due} & remaining)

    def test_a_decision_made_during_the_cleanup_stays_current(self) -> None:
        """Retry/concurrency: the newly current justification is never deleted."""
        old = self._decide(REVIEW, 'Old')
        current = self._decide(NEW, 'Lifted')
        self._age(old, created=self._months_ago(8), superseded=self._months_ago(7))
        real_check = trust_retention.is_due_for_deletion
        interleaved: list[AccountTrustTransition] = []

        def decide_meanwhile(superseded_at: datetime, *, now: datetime) -> bool:
            if not interleaved:
                interleaved.append(self._decide(DISABLED, 'Decided during the cleanup'))
            return real_check(superseded_at, now=now)

        with mock.patch.object(trust_retention, 'is_due_for_deletion', decide_meanwhile):
            expire_trust_history(now=self.now)

        newest = interleaved[0]
        self.assertEqual(
            set(AccountTrustTransition.objects.values_list('pk', flat=True)),
            {current.pk, newest.pk},
        )
        self.assertIsNone(AccountTrustTransition.objects.get(pk=newest.pk).superseded_at)
        self.assertEqual(resolve_trust_level(self.subject), DISABLED)

    def test_decisions_without_an_account_are_deleted(self) -> None:
        AccountTrustTransition.objects.create(
            subject=None, actor=None, from_level=NEW, to_level=REVIEW, reason='',
        )

        self.assertEqual(expire_trust_history(now=self.now).deleted_decisions_without_account, 1)
        self.assertFalse(AccountTrustTransition.objects.exists())

    def test_deleting_an_account_row_deletes_the_decisions_about_it(self) -> None:
        self._decide(REVIEW, 'Spam')

        self.subject.delete()

        self.assertFalse(AccountTrustTransition.objects.exists())

    # Profile fields

    def _profile(self, user: User, **fields: object) -> AccountTrustProfile:
        return AccountTrustProfile.objects.create(user=user, **fields)

    def test_profile_fields_of_superseded_classifications_are_cleared(self) -> None:
        promoted_at = self._months_ago(12)
        expired = self._profile(
            self.subject, trust_level=NEW, established_at=promoted_at,
            write_limit_lifted_at=promoted_at, automatic_trust_revoked_at=self._months_ago(7),
        )
        recent_user = User.objects.create_user(username='recent', email='recent@example.com')
        recent = self._profile(
            recent_user, trust_level=NEW, established_at=promoted_at,
            automatic_trust_revoked_at=self._months_ago(5),
        )
        trusted_user = User.objects.create_user(username='trusted', email='trusted@example.com')
        trusted = self._profile(
            trusted_user, trust_level=ESTABLISHED, established_at=promoted_at,
            write_limit_lifted_at=promoted_at,
        )
        updated_at = {
            profile.pk: profile.updated_at
            for profile in AccountTrustProfile.objects.all()
        }

        result = expire_trust_history(now=self.now)

        self.assertEqual(result.cleared_profiles, 2)
        expired.refresh_from_db()
        recent.refresh_from_db()
        trusted.refresh_from_db()
        self.assertEqual(
            (expired.trust_level, expired.established_at, expired.write_limit_lifted_at,
             expired.automatic_trust_revoked_at),
            (NEW, None, None, None),
        )
        self.assertEqual(recent.established_at, promoted_at)
        self.assertIsNotNone(recent.automatic_trust_revoked_at)
        self.assertEqual(
            (trusted.trust_level, trusted.established_at, trusted.write_limit_lifted_at),
            (ESTABLISHED, promoted_at, None),
        )
        for profile in (expired, recent, trusted):
            self.assertEqual(profile.updated_at, updated_at[profile.pk])

    def test_a_re_established_account_keeps_its_current_established_at(self) -> None:
        profile = self._profile(
            self.subject, trust_level=NEW, established_at=self._months_ago(12),
            automatic_trust_revoked_at=self._months_ago(7),
        )
        grant_established_trust(self.subject, now=self.now)

        expire_trust_history(now=self.now)

        profile.refresh_from_db()
        self.assertEqual((profile.trust_level, profile.established_at), (ESTABLISHED, self.now))
        self.assertIsNone(profile.automatic_trust_revoked_at)

    # Default resets (#2638)

    def test_resets_to_new_expire_six_calendar_months_after_reset(self) -> None:
        kept_user = User.objects.create_user(username='kept-new', email='kept-new@example.com')
        expired_user = User.objects.create_user(
            username='expired-new', email='expired-new@example.com',
        )
        self._decide(REVIEW, 'Earlier', subject=kept_user)
        recent_reset = self._decide(NEW, 'Cleared recently', subject=kept_user)
        self._age(recent_reset, created=utc(2026, 9, 26, 9, 0))

        self._decide(REVIEW, 'Earlier', subject=expired_user)
        old_reset = self._decide(NEW, 'Cleared long ago', subject=expired_user)
        self._age(old_reset, created=utc(2026, 8, 31, 9, 0))
        AccountTrustTransition.objects.exclude(pk__in=(recent_reset.pk, old_reset.pk)).delete()

        # Just before 6 calendar months minus 2-day cleanup lead (2027-02-26 09:00 UTC).
        before = expire_trust_history(now=utc(2027, 2, 26, 8, 59))
        self.assertEqual(before.deleted_decisions, 0)
        self.assertTrue(AccountTrustTransition.objects.filter(pk=old_reset.pk).exists())

        dry = expire_trust_history(now=utc(2027, 2, 26, 9, 0), dry_run=True)
        self.assertEqual(dry.deleted_decisions, 1)
        self.assertTrue(AccountTrustTransition.objects.filter(pk=old_reset.pk).exists())

        result = expire_trust_history(now=utc(2027, 2, 26, 9, 0))
        self.assertEqual(result.deleted_decisions, 1)
        self.assertFalse(AccountTrustTransition.objects.filter(pk=old_reset.pk).exists())
        self.assertTrue(AccountTrustTransition.objects.filter(pk=recent_reset.pk).exists())
        self.assertEqual(resolve_trust_level(expired_user), NEW)

        # Idempotent second run.
        self.assertEqual(expire_trust_history(now=utc(2027, 2, 26, 9, 0)).deleted_decisions, 0)

    def test_active_non_default_decisions_do_not_expire_after_six_months(self) -> None:
        established_user = User.objects.create_user(username='est-u', email='est@example.com')
        review_user = User.objects.create_user(username='rev-u', email='rev@example.com')
        disabled_user = User.objects.create_user(username='dis-u', email='dis@example.com')
        decisions = [
            self._decide(ESTABLISHED, 'Trusted long ago', subject=established_user),
            self._decide(REVIEW, 'Still under review', subject=review_user),
            self._decide(DISABLED, 'Still restricted', subject=disabled_user),
        ]
        for decision in decisions:
            self._age(decision, created=self._months_ago(12))

        result = expire_trust_history(now=self.now)

        self.assertEqual(result.deleted_decisions, 0)
        self.assertEqual(AccountTrustTransition.objects.count(), 3)

    # Final account deletion (#2307)

    def _finalize(self, account: User) -> None:
        deletion = AccountDeletionRequest.objects.create(
            user=account, deletion_requested_at=self.now - timedelta(days=15),
            scheduled_deletion_at=self.now - timedelta(days=1),
        )
        finalize_account_deletion(deletion=deletion)

    def test_final_deletion_redacts_only_complete_addresses(self) -> None:
        other = User.objects.create_user(username='other', email='other@example.com')
        reason = (
            'Like jocontributor@example.com, jo#contributor@example.com, '
            "jo'contributor@example.com, contributor@example.com.au, "
            '"contributor@example.com"@example.org, "x contributor@example.com"@example.org, '
            'contributor@example.community, "contributor@example.com" and contributor@example.com.'
        )
        decision = self._decide(REVIEW, reason, subject=other)
        unrelated = self._decide(DISABLED, 'Like jocontributor@example.com', subject=other)

        self._finalize(self.subject)

        decision.refresh_from_db()
        self.assertEqual(
            decision.reason,
            'Like jocontributor@example.com, jo#contributor@example.com, '
            "jo'contributor@example.com, contributor@example.com.au, "
            '"contributor@example.com"@example.org, "x contributor@example.com"@example.org, '
            f'contributor@example.community, "{REDACTED_REFERENCE}" and {REDACTED_REFERENCE}.',
        )
        unrelated.refresh_from_db()
        self.assertEqual(unrelated.reason, 'Like jocontributor@example.com')

    def test_final_deletion_redacts_addresses_before_an_unrelated_quote_at(self) -> None:
        other = User.objects.create_user(username='other', email='other@example.com')
        decision = self._decide(
            REVIEW,
            'Spam from contributor@example.com; see "@admin" and "x" contributor@example.com "@y"\n'
            '"a contributor@example.com\nb"@example.org',
            subject=other,
        )

        self._finalize(self.subject)

        decision.refresh_from_db()
        self.assertEqual(
            decision.reason,
            f'Spam from {REDACTED_REFERENCE}; see "@admin" and "x" {REDACTED_REFERENCE} "@y"\n'
            f'"a {REDACTED_REFERENCE}\nb"@example.org',
        )

    def test_final_deletion_removes_subject_history_and_the_moderators_identity(self) -> None:
        other = User.objects.create_user(username='other', email='other@example.com')
        self._decide(REVIEW, 'Unsourced values')
        self._decide(DISABLED, 'Spam')
        superseded = self._decide(REVIEW, 'Same pattern as Contributor@Example.com', subject=other)
        current = self._decide(DISABLED, 'Spam like contributor@example.com', subject=other)
        set_direct_publication_enabled(
            enabled=False, actor=self.moderator, reason='Wave from contributor@example.com',
        )
        subject_id = self.subject.pk

        self._finalize(self.subject)
        self._finalize(self.moderator)
        expire_trust_history(now=self.now)

        self.assertFalse(AccountTrustTransition.objects.filter(subject_id=subject_id).exists())
        self.assertFalse(AccountTrustProfile.objects.filter(user_id=subject_id).exists())
        remaining = AccountTrustTransition.objects.order_by('id')
        self.assertEqual([row.pk for row in remaining], [superseded.pk, current.pk])
        self.assertEqual(
            [(row.actor_id, row.reason) for row in remaining],
            [
                (None, f'Same pattern as {REDACTED_REFERENCE}'),
                (None, f'Spam like {REDACTED_REFERENCE}'),
            ],
        )
        event = CropLibraryPublicationSwitchEvent.objects.get()
        self.assertEqual((event.actor_id, event.reason), (None, f'Wave from {REDACTED_REFERENCE}'))
        self.assertEqual(resolve_trust_level(other), DISABLED)
        self.assertFalse(is_direct_publication_enabled())


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class PurgeCommandTrustHistoryTests(TestCase):
    def setUp(self) -> None:
        self.subject = User.objects.create_user(username='subject', email='subject@example.com')
        self.moderator = User.objects.create_user(username='mod', email='mod@example.com')
        self.old = set_contributor_trust(
            subject=self.subject, level=REVIEW, actor=self.moderator, reason='Old',
        )
        set_contributor_trust(
            subject=self.subject, level=DISABLED, actor=self.moderator, reason='Now',
        )
        long_ago = timezone.now() - timedelta(days=400)
        AccountTrustTransition.objects.filter(pk=self.old.pk).update(
            created_at=long_ago, superseded_at=long_ago,
        )

    def test_the_nightly_run_deletes_expired_history(self) -> None:
        output = StringIO()

        call_command('purge_deleted_accounts', stdout=output)

        self.assertIn('Trust history: deleted 1 superseded decisions', output.getvalue())
        self.assertEqual(AccountTrustTransition.objects.count(), 1)

    def test_a_dry_run_only_reports(self) -> None:
        output = StringIO()

        call_command('purge_deleted_accounts', '--dry-run', stdout=output)

        self.assertIn('Trust history: would delete 1 superseded decisions', output.getvalue())
        self.assertEqual(AccountTrustTransition.objects.count(), 2)

    def test_a_failed_cleanup_fails_the_run_and_the_next_run_retries(self) -> None:
        with mock.patch(
            'accounts.management.commands.purge_deleted_accounts.expire_trust_history',
            side_effect=RuntimeError('database unavailable'),
        ), self.assertRaises(CommandError):
            call_command('purge_deleted_accounts', stdout=StringIO())
        self.assertEqual(AccountTrustTransition.objects.count(), 2)

        call_command('purge_deleted_accounts', stdout=StringIO())

        self.assertEqual(AccountTrustTransition.objects.count(), 1)
        self.assertEqual(resolve_trust_level(self.subject), DISABLED)
