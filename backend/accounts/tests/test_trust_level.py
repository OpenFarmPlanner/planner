from __future__ import annotations

from datetime import timedelta

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from accounts.models import AccountTrustProfile
from accounts.trust import grant_established_trust, resolve_trust_level, write_limit_lifted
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
            self.assertTrue(write_limit_lifted(self.user))
            self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)

        profile = AccountTrustProfile.objects.get(user=self.user)
        self.assertEqual(profile.trust_level, AccountTrustProfile.TRUST_NEW)
        self.assertIsNone(profile.established_at)
        self.assertIsNotNone(profile.write_limit_lifted_at)

    def test_explicit_grant_establishes_the_account(self) -> None:
        grant_established_trust(self.user)

        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_ESTABLISHED)
        self.assertTrue(write_limit_lifted(self.user))
        profile = AccountTrustProfile.objects.get(user=self.user)
        self.assertIsNone(profile.write_limit_lifted_at)

    def test_revoked_automatic_promotion_stays_new_and_uncapped(self) -> None:
        AccountTrustProfile.objects.create(
            user=self.user,
            trust_level=AccountTrustProfile.TRUST_NEW,
            established_at=timezone.now(),
            write_limit_lifted_at=timezone.now(),
            automatic_trust_revoked_at=timezone.now(),
        )

        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)
        self.assertTrue(write_limit_lifted(self.user))
        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)


class WriteLimitTests(TestCase):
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

    def test_account_age_alone_does_not_lift_the_cap(self) -> None:
        self.user.date_joined = timezone.now() - timedelta(days=30)
        self.user.save(update_fields=['date_joined'])
        self._make_membership()

        self.assertFalse(write_limit_lifted(self.user))

    def test_activity_alone_does_not_lift_the_cap_of_a_fresh_account(self) -> None:
        project = self._make_membership()
        for index in range(3):
            Crop.objects.create(project=project, name=f'Crop {index}')

        self.assertFalse(write_limit_lifted(self.user))

    def test_soft_deleted_crops_do_not_count_toward_activity(self) -> None:
        self.user.date_joined = timezone.now() - timedelta(days=30)
        self.user.save(update_fields=['date_joined'])
        project = self._make_membership()
        for index in range(3):
            Crop.objects.create(project=project, name=f'Crop {index}', deleted_at=timezone.now())

        self.assertFalse(write_limit_lifted(self.user))

    def test_lift_is_recorded_once(self) -> None:
        self.user.date_joined = timezone.now() - timedelta(days=30)
        self.user.save(update_fields=['date_joined'])
        project = self._make_membership()
        for index in range(3):
            Crop.objects.create(project=project, name=f'Crop {index}')

        self.assertTrue(write_limit_lifted(self.user))
        lifted_at = AccountTrustProfile.objects.get(user=self.user).write_limit_lifted_at
        Crop.objects.filter(project=project).delete()
        self.assertTrue(write_limit_lifted(self.user))
        profile = AccountTrustProfile.objects.get(user=self.user)
        self.assertEqual(profile.write_limit_lifted_at, lifted_at)
