"""Account discovery hints, reset isolation, and protected writes."""

from uuid import uuid4

from django.contrib.auth import get_user_model
from rest_framework.test import APIClient, APITestCase

from accounts.models import UserProjectSettings
from farm.models import Project

ROOT = '/openfarmplanner/api/auth/'
HINTS = f'{ROOT}account/hints/'
TABLE_MOUSE = 'table-context-menu-mouse'
TABLE_TOUCH = 'table-context-menu-touch'
GRAPHIC_TOUCH = 'graphic-context-menu-touch'


class AccountHintsTest(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username='hints', password='testpass')
        self.client.force_authenticate(self.user)

    def event(self, event, hint=None, *, generation=0, **fields):
        return self.client.post(HINTS, {
            'account': self.user.pk, 'generation': generation, 'event': event,
            **({'hint': hint} if hint else {}), **fields,
        }, format='json')

    def test_read_with_no_settings_and_retirement_are_account_scoped(self):
        before = self.client.get(HINTS)
        self.assertEqual(before.data['retired'], [])
        self.assertFalse(UserProjectSettings.objects.filter(user=self.user).exists())
        for event in ('used', 'dismissed', 'used'):
            saved = self.event(event, TABLE_MOUSE)
            self.assertEqual(saved.data['retired'], [TABLE_MOUSE])
        state = self.event('used', GRAPHIC_TOUCH).data
        self.assertEqual(set(state['retired']), {TABLE_MOUSE, GRAPHIC_TOUCH})
        self.assertNotIn(TABLE_TOUCH, state['retired'])
        self.user.refresh_from_db()
        self.assertEqual(self.client.get(f'{ROOT}me/').data['account_hints'], state)
        other = get_user_model().objects.create_user(username='other-hints', password='testpass')
        self.client.force_authenticate(other)
        self.assertEqual(self.client.get(HINTS).data['retired'], [])
        self.assertEqual(self.client.get(f'{HINTS}?account={self.user.pk}').status_code, 403)
        self.assertEqual(self.event('used', TABLE_TOUCH).status_code, 403)
        self.assertFalse(UserProjectSettings.objects.filter(user=other).exists())

    def test_display_receipts_are_idempotent_and_cap_at_three(self):
        receipt = str(uuid4())
        for _ in range(2):
            result = self.event('shown', 'table-edit', display_id=receipt)
            self.assertEqual(result.data['table_edit'], {'done': False, 'shown_count': 1})
        for expected in (2, 3, 3):
            result = self.event('shown', 'table-edit', display_id=str(uuid4()))
            self.assertEqual(
                result.data['table_edit'], {'done': expected == 3, 'shown_count': expected},
            )
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual(len(row.table_edit_hint_display_ids), 3)

    def test_reset_clears_all_hints_without_touching_other_account_preferences(self):
        project = Project.objects.create(name='Hints project', slug='hints-project')
        UserProjectSettings.objects.create(
            user=self.user, ui_language='fr', default_project=project,
        )
        used = self.event('used', 'graphic-plant-placement')
        self.assertIn('graphic-plant-placement', used.data['retired'])
        for hint in (TABLE_MOUSE, 'shortcut-discovery', 'task-drag'):
            self.assertEqual(self.event('dismissed', hint).status_code, 200)
        shown = self.event('shown', 'table-edit', display_id=str(uuid4()))
        self.assertEqual(shown.data['table_edit']['shown_count'], 1)
        reset = self.event('reset')
        self.assertEqual(reset.data, {
            'generation': 1, 'retired': [], 'table_edit': {'done': False, 'shown_count': 0},
            'task_drag_done': False,
        })
        self.assertEqual(self.event('reset').status_code, 409)
        self.assertEqual(self.event('used', TABLE_TOUCH).data, reset.data)
        self.assertEqual(self.event('used', 'task-drag').data, reset.data)
        self.assertEqual(
            self.event('shown', 'table-edit', display_id=str(uuid4())).data, reset.data,
        )
        for route, event in (('task-drag-hint', 'moved'), ('table-edit-hint', 'shown')):
            response = self.client.post(f'{ROOT}account/{route}/', {'event': event}, format='json')
            self.assertFalse(response.data['done'])
        row = UserProjectSettings.objects.get(user=self.user)
        self.assertEqual((row.ui_language, row.default_project), ('fr', project))
        saved = self.event('used', 'task-drag', generation=1)
        self.assertTrue(saved.data['task_drag_done'])
        self.assertEqual(self.event('reset').status_code, 409)
        self.assertTrue(UserProjectSettings.objects.get(user=self.user).task_drag_hint_done)
        retried = self.event('reset', generation=1)
        self.assertEqual(retried.data['generation'], 2)
        self.assertFalse(retried.data['task_drag_done'])

    def test_rejects_invalid_events_and_requires_authentication_and_csrf(self):
        for event, hint, fields in (
            ('used', 'unknown-key', {}), ('unknown', TABLE_MOUSE, {}), ('shown', TABLE_MOUSE, {}),
            ('shown', 'table-edit', {}), ('reset', TABLE_MOUSE, {}), ('dismissed', None, {}),
            ('used', TABLE_MOUSE, {'display_id': str(uuid4())}),
        ):
            self.assertEqual(self.event(event, hint, **fields).status_code, 400)
        self.assertFalse(UserProjectSettings.objects.filter(user=self.user).exists())
        self.client.force_authenticate(None)
        self.assertIn(self.event('used', TABLE_MOUSE).status_code, (401, 403))

        client = APIClient(enforce_csrf_checks=True)
        client.force_login(self.user)
        data = {'account': self.user.pk, 'generation': 0, 'event': 'used', 'hint': TABLE_MOUSE}
        self.assertEqual(client.post(HINTS, data, format='json').status_code, 403)
        client.get(f'{ROOT}csrf/')
        csrf = client.cookies['csrftoken'].value
        saved = client.post(HINTS, data, format='json', HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(saved.status_code, 200, saved.data)
