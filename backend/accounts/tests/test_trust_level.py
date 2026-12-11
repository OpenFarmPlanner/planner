from __future__ import annotations

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone

from accounts.models import (
    AccountDeletionRequest,
    AccountTrustProfile,
    AccountTrustTransition,
    CropLibraryPublicationSwitchEvent,
)
from accounts.services import finalize_account_deletion
from accounts.trust import (
    TrustChangeError,
    grant_established_trust,
    is_direct_publication_enabled,
    resolve_trust_level,
    set_contributor_trust,
    set_direct_publication_enabled,
)
from farm.models import Crop, PlantingPlan, Project, ProjectMembership

User = get_user_model()


class TrustLevelTests(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower', email='grower@example.com', is_active=True,
        )

    def _make_membership(self) -> Project:
        project = Project.objects.create(name='Test farm', slug='test-farm')
        ProjectMembership.objects.create(
            user=self.user, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        return project

    def _make_old_and_active(self) -> None:
        """An account past the age rule whose template brought more than three crops and plans."""
        self.user.date_joined = timezone.now() - timedelta(days=30)
        self.user.save(update_fields=['date_joined'])
        project = self._make_membership()
        Crop.objects.create(project=project, name='Tomato')
        Crop.objects.create(project=project, name='Carrot')
        crop = Crop.objects.create(project=project, name='Lettuce')
        PlantingPlan.objects.create(project=project, crop=crop)

    def test_new_account_defaults_to_new_trust_level(self) -> None:
        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)
        self.assertFalse(AccountTrustProfile.objects.filter(user=self.user).exists())

    def test_age_and_activity_never_promote_to_established(self) -> None:
        """#2413: repeated resolution of an old, active account keeps it moderated."""
        self._make_old_and_active()

        for _attempt in range(3):
            self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)

        self.assertFalse(AccountTrustProfile.objects.filter(user=self.user).exists())

    def test_explicit_grant_establishes_the_account(self) -> None:
        grant_established_trust(self.user)

        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_ESTABLISHED)

    def test_revoked_automatic_promotion_stays_new(self) -> None:
        AccountTrustProfile.objects.create(
            user=self.user,
            trust_level=AccountTrustProfile.TRUST_NEW,
            established_at=timezone.now(),
            write_limit_lifted_at=timezone.now(),
            automatic_trust_revoked_at=timezone.now(),
        )

        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)



@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class ContributorTrustDecisionTests(TestCase):
    """#2419: a moderator's explicit, recorded and reversible trust decision."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='contributor', email='contributor@example.com', is_active=True,
        )
        self.moderator = User.objects.create_user(
            username='moderator', email='moderator@example.com', is_active=True,
        )

    def test_each_decision_is_recorded_with_actor_reason_and_levels(self) -> None:
        set_contributor_trust(
            subject=self.user, level=AccountTrustProfile.TRUST_REVIEW_REQUIRED,
            actor=self.moderator, reason=' Unsourced values ',
        )
        set_contributor_trust(
            subject=self.user, level=AccountTrustProfile.TRUST_NEW,
            actor=self.moderator, reason='Resolved', expected_level='review_required',
        )

        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)
        self.assertEqual(
            list(AccountTrustTransition.objects.order_by('id').values_list(
                'from_level', 'to_level', 'reason', 'actor_id',
            )),
            [
                ('new', 'review_required', 'Unsourced values', self.moderator.pk),
                ('review_required', 'new', 'Resolved', self.moderator.pk),
            ],
        )

    def test_a_stale_or_self_decision_changes_nothing(self) -> None:
        for kwargs, code in (
            ({'subject': self.moderator, 'level': 'established'}, 'cannot_change_own_trust'),
            ({'subject': self.user, 'level': 'established', 'expected_level': 'established'},
             'trust_level_changed'),
            ({'subject': self.user, 'level': 'established', 'reason': 'x' * 501},
             'trust_reason_too_long'),
        ):
            with self.subTest(code=code):
                with self.assertRaises(TrustChangeError) as raised:
                    set_contributor_trust(
                        **{'actor': self.moderator, 'reason': 'Because', **kwargs},
                    )
                self.assertEqual(raised.exception.code, code)
        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)
        self.assertFalse(AccountTrustTransition.objects.exists())

    def test_the_emergency_switch_is_an_append_only_history(self) -> None:
        self.assertTrue(is_direct_publication_enabled())

        set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='Spam wave')

        self.assertFalse(is_direct_publication_enabled())
        with self.assertRaises(TrustChangeError):
            set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='Again')
        set_direct_publication_enabled(enabled=True, actor=self.moderator, reason='Over')
        self.assertTrue(is_direct_publication_enabled())
        self.assertEqual(CropLibraryPublicationSwitchEvent.objects.count(), 2)

    def test_account_deletion_keeps_a_neutral_trust_history(self) -> None:
        set_contributor_trust(
            subject=self.user, level=AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED,
            actor=self.moderator, reason='Spam from contributor@example.com',
        )
        set_direct_publication_enabled(enabled=False, actor=self.moderator, reason='Spam wave')
        for account in (self.user, self.moderator):
            deletion = AccountDeletionRequest.objects.create(
                user=account, deletion_requested_at=timezone.now(),
                scheduled_deletion_at=timezone.now(),
            )
            finalize_account_deletion(deletion=deletion)

        transition = AccountTrustTransition.objects.get()
        self.assertEqual(
            (transition.subject_id, transition.actor_id, transition.reason),
            (None, None, ''),
        )
        self.assertEqual(
            (transition.from_level, transition.to_level), ('new', 'contributions_disabled'),
        )
        event = CropLibraryPublicationSwitchEvent.objects.get()
        self.assertEqual((event.actor_id, event.reason), (None, 'Spam wave'))
