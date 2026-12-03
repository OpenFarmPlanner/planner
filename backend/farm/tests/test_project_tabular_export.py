import json
from pathlib import Path
from unittest.mock import patch

from django.utils import timezone

from accounts.models import PublicProfile
from crops.models import CropSpecies
from farm.models import Crop, Field, Location, MediaFile, Project, ProjectMembership, PublicCrop
from farm.projects.tabular_export import DOMAINS
from farm.tests.api_base import ProjectApiTestCase

SCHEMA_FIXTURE = (
    Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'project_export_schema.json'
)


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

    def test_shared_schema_fixture_matches_columns_and_choices(self):
        # The frontend localizes headings and choice values from this fixture's
        # column keys and codes (projectTabularExport.test.ts); keep them in step.
        fixture = json.loads(SCHEMA_FIXTURE.read_text(encoding='utf-8'))
        domains = self.client.get(self.url).data['domains']
        self.assertEqual(
            {key: [{k: v for k, v in column.items() if k != 'choices'} for column in columns]
             for key, columns in fixture.items()},
            {key: domain['columns'] for key, domain in domains.items()},
        )
        for key, model, _ in DOMAINS:
            for column in fixture[key]:
                if column['type'] != 'string' or not hasattr(model, column['key']):
                    continue
                field = model._meta.get_field(column['key'])
                choices = [value for value, _ in field.choices or () if value != '']
                self.assertEqual(column.get('choices', []), choices, f'{key}.{column["key"]}')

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

    def test_only_legacy_global_media_referenced_by_this_project_is_included(self):
        image = MediaFile.objects.create(storage_path='legacy/scoped.png')
        MediaFile.objects.create(storage_path='legacy/unrelated.png')
        Crop.all_objects.filter(pk=self.crop.pk).update(image_file=image)
        result = self.client.get(self.url)
        self.assertEqual(result.status_code, 200)
        media = result.data['domains']['media_file']
        self.assertEqual([row[0] for row in media['rows']], [str(image.pk)])
        self.assertNotIn('storage_path', [c['key'] for c in media['columns']])
        image.project = self.other
        image.save(update_fields=['project'])
        self.assertEqual(self.client.get(self.url).status_code, 400)

    def test_variety_parent_and_public_attribution_survive_unlink(self):
        species = CropSpecies.objects.create(name='Export species')
        Crop.objects.filter(pk=self.crop.pk).update(crop_species=species)
        public = PublicCrop.objects.create(
            name='Published crop', variety='Export variety', created_by=self.user,
            source_project=self.other,
        )
        PublicProfile.objects.update_or_create(
            user=self.user, defaults={'public_display_name': 'Public grower'},
        )
        variety = Crop.objects.create(
            project=self.project, name=self.crop.name, variety='Export variety',
            crop_species=species, derived_from_public_crop=public,
        )

        def export_variety():
            response = self.client.get(self.url)
            self.assertEqual(response.status_code, 200)
            domain = response.data['domains']['crop']
            row = next(row for row in domain['rows'] if row[0] == str(variety.pk))
            return dict(zip([c['key'] for c in domain['columns']], row, strict=True))

        record = export_variety()
        self.assertEqual(record['general_crop_id'], str(self.crop.pk))
        self.assertEqual(record['crop_species_id'], str(species.pk))
        self.assertIsNone(record['source_public_crop_id'])
        self.assertEqual(record['derived_from_public_crop_id'], str(public.pk))
        self.assertIsNone(record['linked_source_attribution'])
        credit = record['origin_attribution']
        self.assertEqual(credit['author'], 'Public grower')
        self.assertEqual(credit['title'], 'Published crop')
        self.assertEqual(credit['license'], 'CC BY-SA 4.0')
        self.assertTrue(credit['url'].endswith(f'?cropId={public.pk}'))
        linked = PublicCrop.objects.create(name='New linked source', source_project=self.other)
        Crop.objects.filter(pk=variety.pk).update(source_public_crop=linked)
        relinked = export_variety()
        self.assertEqual(relinked['origin_attribution']['id'], str(public.pk))
        self.assertEqual(relinked['linked_source_attribution']['id'], str(linked.pk))
        self.assertEqual(relinked['linked_source_attribution']['title'], 'New linked source')
        PublicCrop.objects.filter(pk=public.pk).update(status=PublicCrop.STATUS_REMOVED)
        hidden = export_variety()
        self.assertEqual(hidden['derived_from_public_crop_id'], str(public.pk))
        self.assertIsNone(hidden['origin_attribution'])
        self.assertEqual(hidden['linked_source_attribution']['id'], str(linked.pk))

    @patch('farm.projects.tabular_export.MAX_EXPORT_BYTES', 1)
    def test_over_budget_returns_no_partial_export(self):
        result = self.client.get(self.url)
        self.assertEqual(result.status_code, 413)
        self.assertNotIn('domains', result.data)
