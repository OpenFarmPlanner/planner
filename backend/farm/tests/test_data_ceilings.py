"""Data-growth guard rails: crop and project ceilings and the daily growth check (#2379)."""

from __future__ import annotations

from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.core.management import call_command
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from config.throttle_log import ThrottledRequestLogMiddleware
from farm.models import Crop, EntityRevision, Project, ProjectApiToken, ProjectMembership
from farm.services.data_ceilings import CROP_LIMIT_CODE, PROJECT_LIMIT_CODE, DataCeilingReached

User = get_user_model()

IMPORT_PREVIEW_URL = '/openfarmplanner/api/crops/import/preview/'
IMPORT_APPLY_URL = '/openfarmplanner/api/crops/import/apply/'


class CeilingTestCase(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower', email='grower@example.com', password='pw', is_active=True,
        )
        self.project = Project.objects.create(name='Farm', slug='farm')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

    def fill(self, count: int) -> None:
        for index in range(count):
            Crop.objects.create(project=self.project, name=f'Existing {index}')

    def token_client(self) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Agent', scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def assert_refused(self, response, code: str, limit: int) -> None:
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], code)
        self.assertEqual(response.data['limit'], limit)
        self.assertIsInstance(response.data['limit'], int)


@override_settings(MAX_CROPS_PER_PROJECT=3)
class CropCeilingTests(CeilingTestCase):
    def test_the_browser_creates_crops_up_to_the_ceiling_and_no_further(self) -> None:
        self.fill(2)
        third = self.client.post('/api/crops/', {'name': 'Third'}, format='json')
        self.assertEqual(third.status_code, 201, third.data)

        refused = self.client.post('/api/crops/', {'name': 'Fourth'}, format='json')

        self.assert_refused(refused, CROP_LIMIT_CODE, 3)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 3)

    def test_a_token_is_refused_the_same_way(self) -> None:
        self.fill(3)

        refused = self.token_client().post('/api/crops/', {'name': 'Fourth'}, format='json')

        self.assert_refused(refused, CROP_LIMIT_CODE, 3)

    def test_deleted_crops_do_not_count(self) -> None:
        self.fill(3)
        Crop.objects.filter(project=self.project).first().delete()

        response = self.client.post('/api/crops/', {'name': 'Replacement'}, format='json')

        self.assertEqual(response.status_code, 201, response.data)

    def test_every_creation_path_meets_the_model_backstop(self) -> None:
        self.fill(3)
        with self.assertRaises(DataCeilingReached):
            Crop.objects.create(project=self.project, name='Library copy')
        other = Project.objects.create(name='Other', slug='other')
        Crop.objects.create(project=other, name='Unaffected')

    def test_the_spreadsheet_preview_reports_the_remaining_capacity(self) -> None:
        self.fill(1)

        response = self.client.post(
            IMPORT_PREVIEW_URL, {'items': [{'name': 'Kale'}]}, format='json',
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['crop_capacity'], {'limit': 3, 'available': 2})

    def test_a_spreadsheet_batch_crossing_the_ceiling_is_refused_as_a_whole(self) -> None:
        self.fill(1)
        items = [{'name': name} for name in ('Kale', 'Leek', 'Pea')]

        refused = self.client.post(
            IMPORT_APPLY_URL, {'items': items, 'phase': 'crops'}, format='json',
        )

        self.assert_refused(refused, CROP_LIMIT_CODE, 3)
        self.assertEqual(
            list(Crop.objects.filter(project=self.project).values_list('name', flat=True)),
            ['Existing 0'],
        )

    def test_a_token_import_crossing_the_ceiling_writes_nothing(self) -> None:
        self.fill(2)
        client = self.token_client()
        draft = client.post(
            '/api/crop-imports/preview/', {'items': [{'name': 'Kale'}, {'name': 'Leek'}]},
            format='json',
        )
        self.assertEqual(draft.status_code, 200, draft.data)

        refused = client.post(
            f'/api/crop-imports/{draft.data["draft_id"]}/apply/',
            {'confirm': True, 'checksum': draft.data['checksum'], 'acknowledge_warnings': True},
            format='json',
        )

        self.assert_refused(refused, CROP_LIMIT_CODE, 3)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 2)


@override_settings(MAX_PROJECTS_PER_USER=2)
class ProjectCeilingTests(CeilingTestCase):
    def test_a_project_beyond_the_ceiling_is_refused(self) -> None:
        self.assertEqual(
            self.client.post('/api/projects/', {'name': 'Second'}, format='json').status_code, 201,
        )

        refused = self.client.post('/api/projects/', {'name': 'Third'}, format='json')

        self.assert_refused(refused, PROJECT_LIMIT_CODE, 2)
        self.assertFalse(Project.objects.filter(name='Third').exists())

    def test_the_demo_project_is_refused_the_same_way(self) -> None:
        second = Project.objects.create(name='Second', slug='second')
        ProjectMembership.objects.create(user=self.user, project=second, role='admin')

        refused = self.client.post('/api/projects/create-demo/', {}, format='json')

        self.assert_refused(refused, PROJECT_LIMIT_CODE, 2)

    def test_memberships_without_admin_role_and_trashed_projects_do_not_count(self) -> None:
        shared = Project.objects.create(name='Shared', slug='shared')
        ProjectMembership.objects.create(user=self.user, project=shared, role='member')
        trashed = Project.objects.create(name='Trashed', slug='trashed', deleted_at=timezone.now())
        ProjectMembership.objects.create(user=self.user, project=trashed, role='admin')

        response = self.client.post('/api/projects/', {'name': 'Second'}, format='json')

        self.assertEqual(response.status_code, 201, response.data)

    def test_restoring_a_trashed_project_beyond_the_ceiling_is_refused(self) -> None:
        second = Project.objects.create(name='Second', slug='second')
        ProjectMembership.objects.create(user=self.user, project=second, role='admin')
        trashed = Project.objects.create(name='Trashed', slug='trashed', deleted_at=timezone.now())
        ProjectMembership.objects.create(user=self.user, project=trashed, role='admin')

        refused = self.client.post(f'/api/projects/{trashed.pk}/restore/', format='json')

        self.assert_refused(refused, PROJECT_LIMIT_CODE, 2)
        trashed.refresh_from_db()
        self.assertIsNotNone(trashed.deleted_at)


@override_settings(
    OPERATOR_ALERT_EMAILS=['ops@example.com'],
    GROWTH_ALERT_ROWS_PER_DAY=3,
    GROWTH_ALERT_THROTTLED_PER_DAY=2,
    GROWTH_ALERT_CEILING_SHARE=0.5,
    MAX_CROPS_PER_PROJECT=8,
    MAX_PROJECTS_PER_USER=4,
)
class DailyGrowthCheckTests(CeilingTestCase):
    def setUp(self) -> None:
        super().setUp()
        cache.clear()
        self.yesterday = timezone.now().date() - timedelta(days=1)

    def run_check(self) -> str:
        output = StringIO()
        call_command('check_data_growth', '--day', self.yesterday.isoformat(), stdout=output)
        return output.getvalue()

    def created_revisions(self, count: int, *, day_offset: int = 1) -> None:
        stamp = timezone.now() - timedelta(days=day_offset)
        rows = EntityRevision.objects.bulk_create([
            EntityRevision(
                project=self.project, entity_type='crop', object_id=index,
                action=EntityRevision.ACTION_CREATED, snapshot={}, actor_account=self.user,
            )
            for index in range(count)
        ])
        EntityRevision.objects.filter(pk__in=[row.pk for row in rows]).update(created_at=stamp)

    def test_below_every_threshold_nothing_is_sent(self) -> None:
        self.created_revisions(2)
        self.created_revisions(5, day_offset=0)
        self.fill(4)

        output = self.run_check()

        self.assertEqual(mail.outbox, [])
        self.assertIn('No data-growth threshold crossed', output)

    def test_above_the_thresholds_one_email_lists_the_ids(self) -> None:
        self.created_revisions(3)
        self.fill(5)
        for index in range(3):
            extra = Project.objects.create(name='Extra', slug=f'extra-{index}')
            ProjectMembership.objects.create(user=self.user, project=extra, role='admin')

        self.run_check()

        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.to, ['ops@example.com'])
        self.assertIn(f'account {self.user.pk}: 3', message.body)
        self.assertIn(f'project {self.project.pk}: 5', message.body)
        self.assertIn(f'account {self.user.pk}: 4', message.body)
        self.assertNotIn(self.user.email, message.body)
        self.assertNotIn('Existing', message.body)

    def test_accounts_refused_with_429_are_reported_without_database_writes(self) -> None:
        request = type('Request', (), {'user': self.user})()
        response = type('Response', (), {'status_code': 429, 'data': {}})()
        yesterday = timezone.now() - timedelta(days=1)
        clock = patch('config.throttle_log.timezone.now', return_value=yesterday)
        with clock, self.assertNumQueries(0):
            for _ in range(2):
                ThrottledRequestLogMiddleware._report(request, response)

        self.run_check()

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn('refused with 429', mail.outbox[0].body)
        self.assertIn(f'account {self.user.pk}: 2', mail.outbox[0].body)

    def test_without_recipients_the_report_is_printed_only(self) -> None:
        self.created_revisions(3)

        with self.settings(OPERATOR_ALERT_EMAILS=[]):
            output = self.run_check()

        self.assertEqual(mail.outbox, [])
        self.assertIn(f'account {self.user.pk}: 3', output)
