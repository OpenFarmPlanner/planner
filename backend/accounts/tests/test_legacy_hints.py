"""Temporary browser dismissal import regression tests. Remove with #1888."""

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from accounts.models import UserProjectSettings

ROOT = '/openfarmplanner/api/auth/account/'
MOUSE = 'table-context-menu-mouse'
TOUCH = 'table-context-menu-touch'
OPTIONAL = 'graphic-optional-planning'
GRAPHIC = 'graphic-context-menu-mouse'


class LegacyHintImportTest(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(
            username='legacy-hints', password='testpass',
        )
        self.client.force_authenticate(self.user)

    def import_hints(self, *hints, **scope):
        return self.client.post(f'{ROOT}legacy-hints/', {
            'account': self.user.pk, 'generation': 0, 'hints': hints, **scope,
        }, format='json')

    def test_import_merges_idempotently_and_never_crosses_accounts(self):
        UserProjectSettings.objects.create(user=self.user, retired_hints=[TOUCH])
        first = self.import_hints(MOUSE, OPTIONAL, GRAPHIC)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertTrue(first.data['imported'])
        self.assertEqual(set(first.data['state']['retired']), {MOUSE, TOUCH, OPTIONAL, GRAPHIC})
        self.assertEqual(self.import_hints(MOUSE, OPTIONAL).data, first.data)
        other = get_user_model().objects.create_user(username='other-legacy', password='testpass')
        self.client.force_authenticate(other)
        self.assertEqual(self.import_hints(MOUSE).status_code, 403)
        self.assertFalse(UserProjectSettings.objects.filter(user=other).exists())

    def test_only_known_legacy_lessons_are_accepted_and_reset_blocks_old_browsers(self):
        unsupported_hints = (
            'shortcut-discovery', 'graphic-plant-placement', 'table-edit', 'bad:other-user:key',
        )
        for unsupported in unsupported_hints:
            self.assertEqual(self.import_hints(unsupported).status_code, 400)
        self.assertEqual(self.import_hints(MOUSE).status_code, 200)
        reset = self.client.post(f'{ROOT}hints/', {
            'account': self.user.pk, 'generation': 0, 'event': 'reset',
        }, format='json')
        self.assertEqual(reset.status_code, 200, reset.data)
        for generation in (0, 1):
            self.assertEqual(self.import_hints(MOUSE, generation=generation).data, {
                'imported': False, 'state': reset.data,
            })
        self.client.force_authenticate(None)
        self.assertIn(self.import_hints(MOUSE).status_code, (401, 403))
