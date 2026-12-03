from unittest.mock import patch

from django.utils import timezone

from farm.models import Crop, Field, Location, Project, ProjectMembership
from farm.projects.tabular_export import DOMAINS
from farm.tests.api_base import ProjectApiTestCase


class ProjectTabularExportTest(ProjectApiTestCase):
    url = '/openfarmplanner/api/project-tabular-export/'

    def setUp(self):
        super().setUp()
        self.other = Project.objects.create(name='Other holding', slug='other-holding')

    def test_only_selected_project_even_with_membership_in_both(self):
        ProjectMembership.objects.create(user=self.user, project=self.other, role='member')
        foreign = Location.objects.create(project=self.other, name='Outside project')
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response['Cache-Control'])
        domains = response.data['domains']

        def records(key):
            domain = domains[key]
            return [dict(zip([c['key'] for c in domain['columns']], row, strict=True))
                    for row in domain['rows']]

        self.assertEqual([r['id'] for r in records('project')], [str(self.project.pk)])
        self.assertNotIn(str(foreign.pk), [r['id'] for r in records('location')])
        self.assertEqual(records('field')[0]['location_id'], str(self.location.pk))
        self.assertEqual(records('bed')[0]['field_id'], str(self.field.pk))
        self.assertEqual(set(domains), {key for key, _, _ in DOMAINS})
        self.assertNotIn('membership', domains)

    def test_inactive_deleted_foreign_and_anonymous_projects_are_denied(self):
        response = self.client.get(self.url, HTTP_X_PROJECT_ID=self.other.pk)
        self.assertEqual(response.status_code, 403)
        self.other.is_active = False
        self.other.save(update_fields=['is_active'])
        ProjectMembership.objects.create(user=self.user, project=self.other, role='admin')
        response = self.client.get(self.url, HTTP_X_PROJECT_ID=self.other.pk)
        self.assertEqual(response.status_code, 403)
        self.other.is_active = True
        self.other.deleted_at = timezone.now()
        self.other.save(update_fields=['is_active', 'deleted_at'])
        response = self.client.get(self.url, HTTP_X_PROJECT_ID=self.other.pk)
        self.assertEqual(response.status_code, 403)
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get(self.url).status_code, 403)

    def test_inconsistent_cross_project_link_fails_closed(self):
        foreign = Location.objects.create(project=self.other, name='Outside project')
        Field.objects.filter(pk=self.field.pk).update(location_id=foreign.pk)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 400)
        self.assertNotIn('domains', response.data)

    def test_empty_project_still_has_column_schemas(self):
        ProjectMembership.objects.create(user=self.user, project=self.other, role='member')
        response = self.client.get(self.url, HTTP_X_PROJECT_ID=self.other.pk)
        self.assertEqual(response.status_code, 200)
        for key, domain in response.data['domains'].items():
            self.assertTrue(domain['columns'])
            self.assertEqual(len(domain['rows']), 1 if key == 'project' else 0)

    def test_unicode_nested_data_and_archived_crops(self):
        Crop.all_objects.filter(pk=self.crop.pk).update(
            deleted_at=timezone.now(), tags=['été', '豆'], notes='line 1\n"line 2"',
        )
        crop = self.client.get(self.url).data['domains']['crop']
        values = dict(zip([c['key'] for c in crop['columns']], crop['rows'][0], strict=True))
        self.assertEqual(values['tags'], ['été', '豆'])
        self.assertEqual(values['notes'], 'line 1\n"line 2"')
        self.assertTrue(values['deleted_at'])

    @patch('farm.projects.tabular_export.MAX_EXPORT_BYTES', 1)
    def test_over_budget_returns_no_partial_export(self):
        result = self.client.get(self.url)
        self.assertEqual(result.status_code, 413)
        self.assertNotIn('domains', result.data)
