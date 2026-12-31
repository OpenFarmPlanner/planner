"""API tests for the crop import preview/apply endpoints."""

import json
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.db import models
from rest_framework.test import APITestCase as DRFAPITestCase

from crops.models import CropSpecies
from farm.crops.serializers import CropSerializer
from farm.models import (
    BatchOperation,
    Crop,
    CropCompanion,
    CropSupplierData,
    EntityRevision,
    MediaFile,
    Project,
    ProjectMembership,
    Supplier,
)
from farm.services.crop_import.field_specs import INHERIT_DISPLAY_COLOR
from farm.services.demo_project import populate_demo_project
from farm.tests.api_base import User


class CropImportAPITest(DRFAPITestCase):
    """Tests for crop import API endpoints."""

    def setUp(self):
        """Set up test data."""
        self.user = User.objects.create_user(username='importuser', email='import@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Import Project', slug='import-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.supplier = Supplier.objects.create(name="Test Supplier", homepage_url='https://test-supplier.example', project=self.project)
        self.existing_crop = Crop.objects.create(
            name="Tomato",
            variety="Cherry",
            supplier=self.supplier,
            growth_duration_days=60,
            harvest_duration_days=30,
            harvest_method='per_plant',
            notes="Existing notes",
            project=self.project,
        )

    def test_preview_context_preserves_cross_batch_legacy_names_and_identity(self) -> None:
        response = self.client.post(
            '/openfarmplanner/api/crops/import/preview/',
            {'items': [{'name': ' Straße ', 'variety': ' EARLY ',
                        'good_companions': [
                            {'name': 'Next crop - named variety', 'legacy': True},
                        ]}],
             'known_crop_names': ['Next crop - named variety']}, format='json',
        )
        self.assertEqual(response.status_code, 200)
        row = response.data['results'][0]
        self.assertEqual(row['normalized_identity'], {'name': 'strasse', 'variety': 'early'})
        self.assertEqual(row['companions']['unresolved'], [])
        self.assertFalse(Crop.objects.filter(
            project=self.project, name_normalized='strasse',
        ).exists())

    def test_preview_rejects_invalid_context_without_writes(self) -> None:
        for names in ('Name', [42], [None], [{}]):
            with self.subTest(names=names):
                response = self.client.post(
                    '/openfarmplanner/api/crops/import/preview/',
                    {'items': [], 'known_crop_names': names}, format='json',
                )
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data['code'], 'invalid_crop_import_context')

    def test_crops_phase_receipts_and_deferred_companions(self) -> None:
        first = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'items': [
                {'name': 'Batch first', 'good_companions': [{'name': 'Batch second'}]},
            ],
            'confirm_updates': False,
        }, format='json')
        second = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'items': [{'name': 'Batch second'}], 'confirm_updates': False,
        }, format='json')
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        first_id = first.data['results'][0]['crop_id']
        second_id = second.data['results'][0]['crop_id']
        self.assertEqual(first.data['results'][0]['status'], 'created')
        self.assertFalse(CropCompanion.objects.filter(project=self.project).exists())

        good = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'companions', 'items': [{'crop_id': first_id,
                'good_companions': [{'name': 'Batch second', 'note': 'Note française'}]}],
            'companion_note_language': 'fr',
        }, format='json')
        bad = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'companions', 'items': [{'crop_id': second_id,
                                             'bad_companions': [{'name': 'Batch first'}]}],
        }, format='json')
        self.assertEqual(good.status_code, 200)
        self.assertEqual(good.data['updated_count'], 0)
        self.assertEqual(good.data['results'][0]['status'], 'companions_applied')
        self.assertEqual(bad.data['companions']['conflicts'][0]['kept'], 'good')
        relation = CropCompanion.objects.get(project=self.project)
        self.assertEqual(relation.notes, {'fr': 'Note française'})
        self.assertEqual(relation.kind, 'good')
        self.assertEqual({relation.crop_id, relation.companion_crop_id}, {first_id, second_id})

    def test_companion_phase_cannot_use_foreign_or_malformed_crop_ids(self) -> None:
        other = Project.objects.create(name='Other', slug='import-other')
        foreign = Crop.objects.create(project=other, name='Private crop')
        response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'companions',
            'items': [{'crop_id': value, 'good_companions': 'Tomato'}
                      for value in (foreign.pk, None, [], {}, True, '1')],
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['errors']), 6)
        self.assertTrue(all(row['status'] == 'error' for row in response.data['results']))
        self.assertFalse(CropCompanion.objects.exists())

    def test_finalize_links_old_free_text_only_after_crop_batches(self) -> None:
        history_url = '/openfarmplanner/api/history/project/'
        owner = Crop.objects.create(project=self.project, name='Previous owner')
        relation = CropCompanion.objects.create(
            project=self.project, crop=owner, companion_text='Future target', kind='good',
        )
        response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'items': [{'name': 'Future target'}], 'confirm_updates': False,
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(CropCompanion.objects.filter(companion_text='Future target').exists())
        before = self.client.get(history_url).data[0]['history_id']
        finished = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'finalize', 'items': [],
        }, format='json')
        self.assertEqual(finished.status_code, 200)
        self.assertFalse(CropCompanion.objects.filter(companion_text='Future target').exists())
        self.assertTrue(CropCompanion.objects.filter(companion_crop__isnull=False).exists())
        completed = self.client.get(history_url).data[0]
        self.assertEqual(completed['object_id'], relation.pk)
        self.assertEqual(completed['actor_label'], self.user.email)

        for history_id, linked in ((before, False), (completed['history_id'], True)):
            restored = self.client.post(
                f'{history_url}restore/', {'history_id': history_id}, format='json',
            )
            self.assertEqual(restored.status_code, 200, restored.data)
            relation.refresh_from_db()
            self.assertEqual(relation.companion_text, '' if linked else 'Future target')
            self.assertEqual(relation.companion_crop_id is not None, linked)

    def test_receipts_include_skips_errors_and_duplicates(self) -> None:
        response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'confirm_updates': False,
            'items': [{'name': 'Tomato', 'variety': 'Cherry'},
                      {'name': 'Valid crop'}, {'name': 'VALID CROP'},
                      {'name': 'Invalid crop', 'growth_duration_days': 'invalid'}],
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row['status'] for row in response.data['results']],
                         ['skipped', 'created', 'duplicate', 'error'])
        self.assertEqual(response.data['results'][0]['crop_id'], self.existing_crop.pk)

    def test_explicit_companions_precede_older_free_text_when_finalizing(self) -> None:
        owner = Crop.objects.create(project=self.project, name='Existing neighbour')
        CropCompanion.objects.create(
            project=self.project, crop=owner, companion_text='Future crop', kind='bad',
        )
        crop = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'items': [{'name': 'Future crop'}],
        }, format='json').data['results'][0]['crop_id']
        self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'companions', 'items': [{
                'crop_id': crop, 'good_companions': [{'name': 'Existing neighbour'}],
            }],
        }, format='json')
        self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'finalize', 'items': [],
        }, format='json')
        relation = CropCompanion.objects.get(project=self.project)
        self.assertEqual(relation.kind, 'good')
        self.assertEqual({relation.crop_id, relation.companion_crop_id}, {crop, owner.pk})

    def test_invalid_phase_and_finalization_payloads_do_not_write(self) -> None:
        for payload in ([], {'phase': 'unknown'}, {'phase': []},
                        {'phase': 'finalize', 'items': [{'name': 'Forbidden'}]}):
            with self.subTest(payload=payload):
                response = self.client.post(
                    '/openfarmplanner/api/crops/import/apply/', payload, format='json',
                )
                self.assertEqual(response.status_code, 400)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 1)

    def test_project_switch_rejects_preview_and_every_apply_phase_before_writes(self) -> None:
        other = Project.objects.create(name='Switched project', slug='switched-import')
        ProjectMembership.objects.create(user=self.user, project=other, role='admin')
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other.pk)
        preview = self.client.post('/openfarmplanner/api/crops/import/preview/', {
            'items': [{'name': 'Wrong project crop'}], 'expected_project_id': self.project.pk,
        }, format='json')
        self.assertEqual(preview.status_code, 409)
        self.assertEqual(preview.data['code'], 'crop_import_project_changed')
        for phase in ('crops', 'companions', 'finalize'):
            with self.subTest(phase=phase):
                response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
                    'phase': phase, 'expected_project_id': self.project.pk, 'items': [],
                }, format='json')
                self.assertEqual(response.status_code, 409)
        self.assertFalse(Crop.objects.filter(project=other).exists())
        self.assertFalse(CropCompanion.objects.exists())
        matching = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'phase': 'crops', 'expected_project_id': other.pk,
            'items': [{'name': 'Correct project crop'}],
        }, format='json')
        self.assertEqual(matching.data['created_count'], 1)

    def test_in_file_duplicates_preview_and_apply(self) -> None:
        for confirm_updates in (False, True):
            with self.subTest(confirm_updates=confirm_updates):
                Crop.objects.filter(project=self.project).exclude(pk=self.existing_crop.pk).delete()
                rows = [
                    {'name': ' Cucumber ', 'variety': 'Long  Green', 'notes': 'First'},
                    {'name': 'cucumber', 'variety': ' long green ', 'notes': 'Later',
                     'supplier_name': 'Duplicate-only supplier', 'good_companions': 'Tomato'},
                    {'name': 'Tomato', 'variety': 'Cherry', 'notes': 'First update'},
                    {'name': 'TOMATO', 'variety': 'CHERRY', 'notes': 'Later update'},
                    {'name': 'Lettuce'},
                    {'name': 'LETTUCE', 'variety': None},
                    {'name': 'Cucumber', 'variety': 'Other'},
                ]
                preview = self.client.post(
                    '/openfarmplanner/api/crops/import/preview/', rows, format='json',
                )
                self.assertEqual(preview.status_code, 200)
                results = preview.data['results']
                self.assertEqual([r['status'] for r in results], [
                    'create', 'duplicate', 'update_candidate', 'duplicate',
                    'create', 'duplicate', 'create',
                ])
                self.assertEqual([results[i]['duplicate_of_index'] for i in (1, 3, 5)], [0, 2, 4])
                self.assertFalse(Supplier.objects.filter(name='Duplicate-only supplier').exists())
                applied = self.client.post(
                    '/openfarmplanner/api/crops/import/apply/',
                    {'items': rows, 'confirm_updates': confirm_updates}, format='json',
                )
                self.assertEqual(applied.status_code, 200)
                self.assertEqual(applied.data['errors'], [])
                self.assertEqual(applied.data['created_count'], 3)
                self.assertEqual(applied.data['updated_count'], int(confirm_updates))
                self.assertEqual(applied.data['duplicate_count'], 3)
                self.assertEqual(applied.data['skipped_count'], 3 + int(not confirm_updates))
                crop = Crop.objects.get(project=self.project, variety_normalized='long green')
                self.assertEqual(crop.notes, 'First')
                self.existing_crop.refresh_from_db()
                self.assertEqual(self.existing_crop.notes,
                                 'First update' if confirm_updates else 'Existing notes')
                self.assertFalse(Supplier.objects.filter(name='Duplicate-only supplier').exists())
                self.assertNotIn('companions', applied.data)

    def test_duplicate_does_not_replace_a_failed_first_row(self) -> None:
        rows = [
            {'name': 'Cucumber', 'growth_duration_days': 'invalid'},
            {'name': 'CUCUMBER', 'notes': 'Must not replace the first row'},
        ]
        response = self.client.post(
            '/openfarmplanner/api/crops/import/apply/',
            {'items': rows, 'confirm_updates': True}, format='json',
        )
        self.assertEqual(response.data['created_count'], 0)
        self.assertEqual(response.data['duplicate_count'], 1)
        self.assertEqual(response.data['skipped_count'], 1)
        self.assertEqual([error['index'] for error in response.data['errors']], [0])
        self.assertFalse(Crop.objects.filter(project=self.project, name_normalized='cucumber').exists())

    def test_import_preview_new_crop(self):
        """Test preview endpoint for new crop."""
        data = [{
            'name': 'Cucumber',
            'variety': 'English',
            'growth_duration_days': 50,
            'harvest_duration_days': 20
        }]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['results']), 1)
        self.assertEqual(response.data['results'][0]['status'], 'create')

    def test_import_preview_rejects_non_list_with_standard_error(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/import/preview/',
            {'name': 'Cucumber'},
            format='json',
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'], 'invalid_crop_import_payload')
        self.assertIn('detail', response.data)

    def test_import_apply_rejects_non_list_items_with_standard_error(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/import/apply/',
            {'items': {'name': 'Cucumber'}},
            format='json',
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'], 'invalid_crop_import_items')
        self.assertIn('detail', response.data)

    def test_import_preview_update_candidate(self):
        """Test preview endpoint for matching crop."""
        data = [{
            'name': 'Tomato',
            'variety': 'Cherry',
            'supplier_id': self.supplier.id,
            'growth_duration_days': 65,  # Different value
            'harvest_duration_days': 30,
            'notes': 'Updated notes'  # Different value
        }]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['results']), 1)
        result = response.data['results'][0]
        self.assertEqual(result['status'], 'update_candidate')
        self.assertEqual(result['matched_crop_id'], self.existing_crop.id)
        self.assertIsInstance(result['diff'], list)
        self.assertGreater(len(result['diff']), 0)

    def test_import_apply_reports_unknown_reference_as_field_validation_error(self):
        """An unknown supplier_id is a field error on the row, not a stringified exception."""
        data = {'items': [{'name': 'Tomato', 'variety': 'Cherry', 'supplier_id': 999999}],
                'confirm_updates': True}

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['results'][0]['status'], 'error')
        self.assertIsInstance(response.data['errors'][0]['error'], dict)
        self.assertIn('supplier_id', response.data['errors'][0]['error'])

    def test_import_preview_ignores_numbers_that_only_differ_in_notation(self):
        """A re-imported export reports no change for "5.60" vs 5.6 or 55 cm vs 0.55 m."""
        self.existing_crop.expected_yield = '5.60'
        self.existing_crop.distance_within_row_m = 0.55
        self.existing_crop.save()
        data = [{
            'name': 'Tomato',
            'variety': 'Cherry',
            'supplier_id': self.supplier.id,
            'expected_yield': 5.6,
            'distance_within_row_cm': 55,
            'growth_duration_days': 60,
        }]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['results'][0]['diff'], [])

    def test_import_apply_and_preview_preserve_three_decimal_expected_yield(self):
        data = [{
            'name': 'Thyme',
            'harvest_method': 'per_plant',
            'expected_yield': 0.012,
        }]
        apply_res = self.client.post(
            '/openfarmplanner/api/crops/import/apply/', {'items': data}, format='json',
        )
        self.assertEqual(apply_res.status_code, 200, apply_res.data)
        crop = Crop.objects.get(project=self.project, name='Thyme')
        self.assertEqual(crop.expected_yield, Decimal('0.012'))

        preview_res = self.client.post(
            '/openfarmplanner/api/crops/import/preview/', data, format='json',
        )
        self.assertEqual(preview_res.status_code, 200)
        self.assertEqual(preview_res.data['results'][0]['diff'], [])

    def test_explicit_references_are_compared_individually_and_identical_values_are_skipped(self):
        crop = Crop.objects.create(project=self.project, name='Reference test')
        image = MediaFile.objects.create(project=self.project, storage_path='crops/reference.png')
        another_image = MediaFile.objects.create(
            project=self.project, storage_path='crops/replacement.png',
        )
        species = CropSpecies.objects.create(name='Reference species')
        for field, attr, value, current, new in [
            ('image_file_id', 'image_file_id', image.pk, False, True),
            ('image_file_id', 'image_file_id', another_image.pk, True, True),
            ('supplier_id', 'supplier_id', self.supplier.pk, None, self.supplier.name),
            ('crop_species', 'crop_species_id', species.pk, None, species.name),
            ('image_file_id', 'image_file_id', None, True, False),
            ('supplier_id', 'supplier_id', None, self.supplier.name, None),
            ('crop_species', 'crop_species_id', None, species.name, None),
        ]:
            with self.subTest(field=field, value=value):
                row = {'name': crop.name, field: value}
                preview = self.client.post('/api/crops/import/preview/', [row], format='json')
                self.assertEqual(preview.data['results'][0]['diff'], [
                    {'field': field, 'current': current, 'new': new},
                ])
                payload = {'items': [row], 'confirm_updates': True}
                applied = self.client.post('/api/crops/import/apply/', payload, format='json')
                self.assertEqual(applied.data['errors'], [])
                self.assertEqual(applied.data['updated_count'], 1)
                crop.refresh_from_db()
                self.assertEqual(getattr(crop, attr), value)
                updated_at = crop.updated_at
                revisions = EntityRevision.objects.filter(project=self.project).count()

                preview = self.client.post('/api/crops/import/preview/', [row], format='json')
                self.assertEqual(preview.data['results'][0]['diff'], [])
                repeated = self.client.post('/api/crops/import/apply/', payload, format='json')
                self.assertEqual(repeated.data['errors'], [])
                self.assertEqual(repeated.data['skipped_count'], 1)
                crop.refresh_from_db()
                self.assertEqual(crop.updated_at, updated_at)
                self.assertEqual(
                    EntityRevision.objects.filter(project=self.project).count(), revisions,
                )

    def test_preview_rejects_references_from_another_project(self):
        other = Project.objects.create(name='Other Project', slug='other-reference-project')
        image = MediaFile.objects.create(project=other, storage_path='crops/other-reference.png')
        supplier = Supplier.objects.create(project=other, name='Other project supplier')
        for field, pk in [('image_file_id', image.pk), ('supplier_id', supplier.pk)]:
            with self.subTest(field=field):
                row = {
                    'name': self.existing_crop.name,
                    'variety': self.existing_crop.variety,
                    field: pk,
                }
                preview = self.client.post('/api/crops/import/preview/', [row], format='json')
                result = preview.data['results'][0]
                self.assertIn('error', result)
                self.assertNotIn('diff', result)
                self.assertNotIn(supplier.name, str(result))
                self.assertNotIn(image.storage_path, str(result))

    def test_preview_keeps_uncompared_writable_values_actionable(self):
        row = {'name': 'Tomato', 'variety': 'Cherry', 'rotation_break_years': 5}
        preview = self.client.post('/api/crops/import/preview/', [row], format='json')
        result = preview.data['results'][0]
        self.assertEqual(result['diff'], [])
        self.assertTrue(result['has_uncompared_fields'])
        applied = self.client.post(
            '/api/crops/import/apply/', {'items': [row], 'confirm_updates': True}, format='json',
        )
        self.assertEqual(applied.data['errors'], [])
        self.existing_crop.refresh_from_db()
        self.assertEqual(self.existing_crop.rotation_break_years, 5)

    def test_a_row_naming_another_supplier_updates_the_variety(self):
        """One crop per name and variety: another supplier is a change, not a new crop
        (which the serializer would reject as a duplicate)."""
        row = {'name': 'Tomato', 'variety': 'Cherry', 'supplier_name': 'Other Seeds'}

        preview = self.client.post('/openfarmplanner/api/crops/import/preview/', [dict(row)], format='json')
        applied = self.client.post(
            '/openfarmplanner/api/crops/import/apply/',
            {'items': [dict(row)], 'confirm_updates': True},
            format='json',
        )

        result = preview.data['results'][0]
        self.assertEqual(result['status'], 'update_candidate')
        self.assertEqual(result['matched_crop_id'], self.existing_crop.id)
        self.assertIn(
            {'field': 'supplier_name', 'current': 'Test Supplier', 'new': 'Other Seeds'},
            result['diff'],
        )
        self.assertEqual(applied.data['errors'], [])
        self.assertEqual(applied.data['updated_count'], 1)
        self.existing_crop.refresh_from_db()
        self.assertEqual(self.existing_crop.supplier.name, 'Other Seeds')

    def test_a_row_naming_the_selected_supplier_changes_nothing(self):
        """Exports name the seed-demand selection; re-importing it is not a change (#1999)."""
        selected = Supplier.objects.create(name='Selected Seeds', project=self.project)
        CropSupplierData.objects.create(
            project=self.project, crop=self.existing_crop, supplier=selected,
        )
        self.existing_crop.selected_seed_demand_supplier = selected
        self.existing_crop.save(update_fields=['selected_seed_demand_supplier'])
        row = {'name': 'Tomato', 'variety': 'Cherry', 'supplier_name': 'selected seeds'}

        preview = self.client.post('/api/crops/import/preview/', [dict(row)], format='json')
        applied = self.client.post(
            '/api/crops/import/apply/', {'items': [dict(row)], 'confirm_updates': True},
            format='json',
        )

        self.assertEqual(preview.data['results'][0]['diff'], [])
        self.assertEqual(applied.data['errors'], [])
        after = Crop.objects.filter(pk=self.existing_crop.pk).values().get()
        self.assertEqual(after['supplier_id'], self.supplier.pk)
        self.assertEqual(after['selected_seed_demand_supplier_id'], selected.pk)

    def test_an_old_file_supplier_never_sets_replaces_or_reintroduces_a_selection(self):
        """Old files only know the legacy supplier; the selection stays a project choice."""
        chosen = Supplier.objects.create(name='Chosen Seeds', project=self.project)
        CropSupplierData.objects.create(
            project=self.project, crop=self.existing_crop, supplier=chosen,
        )
        cleared = Crop.objects.create(
            project=self.project, name='Tomato', variety='Roma', supplier=chosen,
        )
        CropSupplierData.objects.create(project=self.project, crop=cleared, supplier=chosen)
        self.existing_crop.selected_seed_demand_supplier = chosen
        self.existing_crop.save(update_fields=['selected_seed_demand_supplier'])
        rows = [
            {'name': 'Tomato', 'variety': 'Cherry', 'supplier_name': 'Test Supplier'},
            {'name': 'Tomato', 'variety': 'Roma', 'supplier_name': 'Chosen Seeds'},
            {'name': 'Tomato', 'variety': 'Plum', 'supplier_name': 'Chosen Seeds'},
        ]

        applied = self.client.post(
            '/api/crops/import/apply/', {'items': rows, 'confirm_updates': True}, format='json',
        )

        self.assertEqual(applied.data['errors'], [])
        self.existing_crop.refresh_from_db()
        cleared.refresh_from_db()
        created = Crop.objects.get(project=self.project, name='Tomato', variety='Plum')
        self.assertEqual(self.existing_crop.selected_seed_demand_supplier_id, chosen.pk)
        self.assertIsNone(cleared.selected_seed_demand_supplier_id)
        self.assertIsNone(created.selected_seed_demand_supplier_id)
        self.assertEqual(created.supplier_id, chosen.pk)
        self.assertFalse(created.supplier_data.exists())

    def test_import_rejects_a_display_color_that_is_not_hex(self):
        data = {'items': [{'name': 'Spinat', 'display_color': 'rot'}], 'confirm_updates': False}

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertIn('display_color', response.data['errors'][0]['error'])

    def test_variety_color_preview_and_import_distinguish_omitted_explicit_and_inherit(self):
        species = CropSpecies.objects.create(name='Lettuce color fixture')
        url = '/openfarmplanner/api/crops/import/'
        rows = [
            {'name': species.name, 'variety': 'Inherited', 'display_color': ''},
            {'name': species.name, 'variety': 'Explicit', 'display_color': '#227744'},
            {'name': species.name, 'display_color': '#227744'},
        ]
        response = self.client.post(f'{url}apply/', {
            'items': rows, 'confirm_updates': False,
        }, format='json')
        self.assertEqual(response.data['created_count'], 3, response.data)
        rows_by_species = Crop.objects.filter(project=self.project, crop_species=species)
        crops = {row.variety: row for row in rows_by_species}
        self.assertEqual(crops[''].display_color, '#227744')
        self.assertEqual(crops['Inherited'].display_color, '')
        self.assertEqual(crops['Explicit'].display_color, '#227744')

        variety = {'name': species.name, 'variety': 'Explicit'}
        for color_data in ({}, {'display_color': ''}, {'display_color': None}):
            updates = [{**variety, **color_data}]
            preview = self.client.post(f'{url}preview/', updates, format='json')
            self.assertEqual(preview.data['results'][0]['diff'], [])
            self.client.post(f'{url}apply/', {
                'items': updates, 'confirm_updates': True,
            }, format='json')
            crops['Explicit'].refresh_from_db()
            self.assertEqual(crops['Explicit'].display_color, '#227744')

        updates = [{**variety, 'display_color': 'inherit'}]
        preview = self.client.post(f'{url}preview/', updates, format='json')
        self.assertEqual(preview.data['results'][0]['diff'], [
            {'field': 'display_color', 'current': '#227744', 'new': 'inherit'},
        ])
        self.client.post(f'{url}apply/', {'items': updates, 'confirm_updates': True}, format='json')
        crops['Explicit'].refresh_from_db()
        self.assertEqual(crops['Explicit'].display_color, '')
        exported = self.client.post(f'{url}preview/', [
            {**variety, 'display_color': '#227744'}, {**rows[0], 'display_color': 'inherit'},
        ], format='json')
        self.assertEqual(exported.data['results'][0]['diff'], [
            {'field': 'display_color', 'current': 'inherit', 'new': '#227744'},
        ])
        self.assertEqual(exported.data['results'][1]['diff'], [])

        errors = self.client.post(f'{url}preview/', [
            {'name': species.name, 'display_color': 'inherit'},
            {**variety, 'display_color': 'blue'},
        ], format='json').data['results']
        self.assertEqual(
            [row['error_code'] for row in errors],
            ['color_inherit_requires_variety', 'invalid_color'],
        )

    def test_import_can_implicitly_create_the_base_color(self):
        species = CropSpecies.objects.create(name='Implicit color fixture')
        response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
            'items': [{'name': species.name, 'variety': 'Green'}], 'confirm_updates': False,
        }, format='json')
        self.assertEqual(response.data['created_count'], 1, response.data)
        rows = Crop.objects.filter(project=self.project, crop_species=species)
        general = rows.get(variety_normalized__isnull=True)
        variety = rows.get(variety='Green')
        self.assertRegex(general.display_color, r'^#[0-9a-f]{6}$')
        self.assertEqual(variety.display_color, '')
        result = CropSerializer(variety).data
        self.assertEqual(result['effective_display_color'], general.display_color)

    def test_import_preview_creates_no_supplier(self):
        """A preview only reports; cancelling it must leave no new supplier behind."""
        data = [{'name': 'Spinat', 'supplier_name': 'Neuer Lieferant'}]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['results'][0]['status'], 'create')
        self.assertFalse(Supplier.objects.filter(project=self.project, name='Neuer Lieferant').exists())

    def test_supplier_associations_merge_only_additions_and_preserve_existing_rows(self):
        primary = self.supplier
        existing = CropSupplierData.objects.create(
            project=self.project, crop=self.existing_crop, supplier=primary,
            supplier_product_name='Existing lot', supplier_product_url='https://test-supplier.example/lot',
            seed_status='organic', seed_exemption_status='not_required',
            packaging_sizes=[{'size_value': 25, 'size_unit': 'g', 'price': '4.0000'}],
            package_currency='EUR', notes='Retain exactly',
        )
        self.existing_crop.selected_seed_demand_supplier = primary
        self.existing_crop.save(update_fields=['selected_seed_demand_supplier'])
        other_project = Project.objects.create(name='Other project', slug='other-supplier-import')
        new_name = 'Graines, semences; „Öko“'
        other_supplier = Supplier.objects.create(project=other_project, name=new_name)
        row = {
            'name': self.existing_crop.name, 'variety': self.existing_crop.variety,
            'supplier_names': json.dumps(['test supplier GmbH', new_name, new_name]),
        }
        preview_url = '/api/crops/import/preview/'
        apply_url = '/api/crops/import/apply/'
        result = self.client.post(preview_url, [row], format='json').data['results'][0]
        self.assertEqual(result['diff'], [{
            'field': 'supplier_names',
            'current': [primary.name], 'new': [primary.name, new_name],
        }])
        self.assertFalse(Supplier.objects.filter(project=self.project, name=new_name).exists())
        response = self.client.post(apply_url, {'items': [row]}, format='json')
        self.assertEqual(response.data['skipped_count'], 1)
        self.assertFalse(Supplier.objects.filter(project=self.project, name=new_name).exists())

        before = CropSupplierData.objects.filter(pk=existing.pk).values().get()
        crop_before = Crop.objects.filter(pk=self.existing_crop.pk).values().get()
        response = self.client.post(
            apply_url, {'items': [row], 'confirm_updates': True}, format='json',
        )
        self.assertEqual(response.data['errors'], [])
        self.assertEqual(response.data['updated_count'], 1)
        self.assertEqual(CropSupplierData.objects.filter(pk=existing.pk).values().get(), before)
        self.assertEqual(Crop.objects.filter(pk=self.existing_crop.pk).values().get(), crop_before)
        imported = self.existing_crop.supplier_data.get(supplier__name=new_name)
        self.assertEqual(imported.supplier.project_id, self.project.pk)
        self.assertNotEqual(imported.supplier_id, other_supplier.pk)
        self.assertEqual(imported.seed_status, 'unknown')
        self.assertTrue(EntityRevision.objects.filter(
            project=self.project, entity_type='crop_supplier_data',
            object_id=imported.pk, action='created',
        ).exists())
        self.assertTrue(EntityRevision.objects.filter(
            project=self.project, entity_type='supplier',
            object_id=imported.supplier_id, action='created',
        ).exists())
        repeat = self.client.post(preview_url, [row], format='json').data['results'][0]
        self.assertEqual(repeat['diff'], [])
        for extra in ({}, {'supplier_names': []}, {'supplier_names': [new_name]}):
            repeated = {**{k: row[k] for k in ('name', 'variety')}, **extra}
            response = self.client.post(apply_url, {
                'items': [repeated], 'confirm_updates': True,
            }, format='json')
            self.assertEqual(response.data['errors'], [])
            saved_offer_ids = self.existing_crop.supplier_data.values_list('pk', flat=True)
            self.assertEqual(set(saved_offer_ids), {existing.pk, imported.pk})

    def test_supplier_associations_across_varieties_preserve_optional_preferred_supplier(self):
        second_name = 'Sementes, Coração; colheita'
        rows = [
            {'name': 'Synthetic Bean', 'variety': 'Early', 'supplier_name': self.supplier.name,
             'supplier_names': [self.supplier.name, second_name]},
            {'name': 'Synthetic Bean', 'variety': 'Late', 'supplier_names': [second_name]},
            {'name': 'Legacy Bean', 'variety': '', 'supplier_name': self.supplier.name},
        ]
        response = self.client.post('/api/crops/import/apply/', {'items': rows}, format='json')
        self.assertEqual(response.data['errors'], [])
        self.assertEqual(response.data['created_count'], 3)
        early = Crop.objects.get(project=self.project, name='Synthetic Bean', variety='Early')
        late = Crop.objects.get(project=self.project, name='Synthetic Bean', variety='Late')
        legacy = Crop.objects.get(project=self.project, name='Legacy Bean')
        self.assertEqual(early.supplier_id, self.supplier.pk)
        self.assertIsNone(late.supplier_id)
        self.assertEqual(legacy.supplier_id, self.supplier.pk)
        self.assertFalse(legacy.supplier_data.exists())
        self.assertEqual(set(early.supplier_data.values_list('supplier__name', flat=True)), {
            self.supplier.name, second_name,
        })
        reused_supplier_id = early.supplier_data.get(supplier__name=second_name).supplier_id
        self.assertEqual(late.supplier_data.get().supplier_id, reused_supplier_id)

    def test_rejects_malformed_supplier_associations_before_writing(self):
        invalid_values = (
            'A; B', '{"name":"Wrong shape"}', [123], ['Null\0 name'], ['x' * 201],
        )
        for index, value in enumerate(invalid_values):
            row = {'name': f'Synthetic malformed {index}', 'supplier_name': 'Do not create',
                   'supplier_names': value}
            preview = self.client.post('/api/crops/import/preview/', [row], format='json')
            applied = self.client.post('/api/crops/import/apply/', {'items': [row]}, format='json')
            self.assertEqual(preview.data['results'][0]['error_code'], 'invalid_supplier_names')
            self.assertEqual(applied.data['errors'][0]['error_code'], 'invalid_supplier_names')
            self.assertFalse(Crop.objects.filter(project=self.project, name=row['name']).exists())
        self.assertFalse(self.project.suppliers.filter(name='Do not create').exists())

    def test_imports_supplier_names_that_expand_during_case_folding(self):
        supplier_name = 'ß' * 200
        row = {'name': 'Synthetic unicode association', 'supplier_names': [supplier_name]}
        preview = self.client.post('/api/crops/import/preview/', [row], format='json')
        self.assertEqual(preview.data['results'][0]['status'], 'create')

        applied = self.client.post('/api/crops/import/apply/', {'items': [row]}, format='json')
        self.assertEqual(applied.data['errors'], [])
        crop = Crop.objects.get(project=self.project, name=row['name'])
        supplier = crop.supplier_data.get().supplier
        self.assertEqual(supplier.name, supplier_name)
        self.assertEqual(supplier.name_normalized, 'ss' * 200)

    def test_import_history_undo_removes_the_added_association_only(self):
        existing_offer = CropSupplierData.objects.create(
            project=self.project, crop=self.existing_crop, supplier=self.supplier,
            seed_status='organic', notes='Local lot',
        )
        import_id = str(uuid4())
        response = self.client.post('/api/crops/import/apply/', {
            'items': [{
                'name': self.existing_crop.name, 'variety': self.existing_crop.variety,
                'supplier_names': [self.supplier.name, 'Local import supplier'],
            }],
            'confirm_updates': True, 'import_operation_id': import_id,
        }, format='json')
        self.assertEqual(response.data['errors'], [])
        self.assertEqual(self.existing_crop.supplier_data.count(), 2)

        batch = BatchOperation.objects.get(project=self.project, request_id=import_id)
        undone = self.client.post(f'/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(undone.status_code, 200, undone.data)
        existing_offer.refresh_from_db()
        self.assertEqual(existing_offer.seed_status, 'organic')
        self.assertEqual(existing_offer.notes, 'Local lot')
        self.assertEqual(self.existing_crop.supplier_data.count(), 1)
        self.assertFalse(self.project.suppliers.filter(name='Local import supplier').exists())

    def test_import_undo_failing_after_the_rows_were_removed_changes_nothing(self):
        import_id = str(uuid4())
        response = self.client.post('/api/crops/import/apply/', {
            'items': [{'name': 'Imported then kept', 'supplier_names': ['Kept import supplier']}],
            'import_operation_id': import_id,
        }, format='json')
        self.assertEqual(response.data['errors'], [])
        batch = BatchOperation.objects.get(project=self.project, request_id=import_id)

        def stored():
            return (
                list(Crop.all_objects.filter(project=self.project).order_by('pk').values()),
                list(self.project.suppliers.order_by('pk').values()),
                EntityRevision.objects.filter(project=self.project).count(),
                BatchOperation.objects.filter(project=self.project).count(),
                BatchOperation.objects.get(pk=batch.pk).reverted_at,
            )

        before = stored()
        self.client.raise_request_exception = False
        with patch(
            'farm.history.import_operations.record_restored_crops',
            side_effect=RuntimeError('synthetic failure after the inverse was applied'),
        ) as failing_step:
            undone = self.client.post(f'/api/history/batch/{batch.pk}/revert/')

        failing_step.assert_called_once()
        self.assertEqual(undone.status_code, 500)
        self.assertEqual(stored(), before)

    def test_skipped_and_invalid_rows_leave_no_suppliers(self):
        names = ['Supplier for skipped row', 'Supplier for invalid row']
        response = self.client.post('/api/crops/import/apply/', {
            'items': [
                {'name': 'Tomato', 'variety': 'Cherry', 'supplier_name': names[0]},
                {'name': 'New crop', 'supplier_name': names[1], 'display_color': 'invalid'},
            ],
            'confirm_updates': False,
        }, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row['status'] for row in response.data['results']], ['skipped', 'error'])
        self.assertFalse(Supplier.objects.filter(project=self.project, name__in=names).exists())

    def test_import_preview_supplier_by_name(self):
        """Test preview resolves supplier by name."""
        data = [{
            'name': 'Tomato',
            'variety': 'Cherry',
            'supplier_name': 'test supplier',  # Same normalized name
            'growth_duration_days': 60,
            'harvest_duration_days': 30
        }]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        result = response.data['results'][0]
        self.assertEqual(result['status'], 'update_candidate')

    def test_import_preview_supplier_name_matches_seed_supplier_case_insensitive(self):
        """Test preview matches legacy seed_supplier case-insensitively."""
        Crop.objects.create(
            name="Lettuce",
            variety="Batavia",
            seed_supplier="Rainsaat R-Codes",
            growth_duration_days=45,
            harvest_duration_days=20,
            project=self.project,
        )
        data = [{
            'name': 'Lettuce',
            'variety': 'Batavia',
            'seed_supplier': 'RAINSAAT r-codes',
            'growth_duration_days': 45,
            'harvest_duration_days': 20,
        }]

        response = self.client.post('/openfarmplanner/api/crops/import/preview/', data, format='json')

        self.assertEqual(response.status_code, 200)
        result = response.data['results'][0]
        self.assertEqual(result['status'], 'update_candidate')

    def test_import_apply_supplier_name_matches_seed_supplier_case_insensitive(self):
        """Test apply updates existing crop when seed_supplier differs only by case."""
        existing = Crop.objects.create(
            name="Carrot",
            variety="Nantes",
            seed_supplier="Rainsaat R-Codes",
            growth_duration_days=70,
            harvest_duration_days=30,
            harvest_method='per_plant',
            notes="Before import",
            project=self.project,
        )
        data = {
            'items': [{
                'name': 'carrot',
                'variety': 'nantes',
                'seed_supplier': 'rainsaat r-codes',
                'growth_duration_days': 70,
                'harvest_duration_days': 30,
                'harvest_method': 'per_plant',
                'notes': 'After import',
                'project': self.project.id,
            }],
            'confirm_updates': True,
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertEqual(response.data['updated_count'], 1)

        existing.refresh_from_db()
        self.assertEqual(existing.notes, 'After import')

    def test_import_apply_create_new(self):
        """Test apply endpoint creates new crops."""
        data = {
            'items': [{
                'name': 'Cucumber',
                'variety': 'English',
                'growth_duration_days': 50,
                'harvest_duration_days': 20,
                'harvest_method': 'per_plant',
                'project': self.project.id,
            }],
            'confirm_updates': False
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 1)
        self.assertEqual(response.data['updated_count'], 0)
        self.assertEqual(response.data['skipped_count'], 0)

        # Verify crop was created
        self.assertTrue(Crop.objects.filter(name_normalized='cucumber').exists())

    def test_import_apply_maps_a_family_name_and_rejects_an_unknown_one(self):
        data = {
            'items': [
                {'name': 'Gurke', 'crop_family': 'Kürbisgewächse'},
                {'name': 'Neuseeländer Spinat', 'crop_family': 'IJskruidfamilie'},
                {'name': 'Fantasiekultur', 'crop_family': 'Fantasiegewächse'},
            ],
            'confirm_updates': False,
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 2)
        self.assertEqual(Crop.objects.get(name_normalized='gurke').crop_family_id, 'Cucurbitaceae')
        self.assertEqual(
            Crop.objects.get(name='Neuseeländer Spinat').crop_family_id,
            'Aizoaceae',
        )
        self.assertEqual(response.data['errors'][0]['index'], 2)
        self.assertIn('crop_family', response.data['errors'][0]['error'])

    def test_import_apply_skip_update_without_confirmation(self):
        """Test apply endpoint skips updates without confirmation."""
        data = {
            'items': [{
                'name': 'Tomato',
                'variety': 'Cherry',
                'supplier_id': self.supplier.id,
                'growth_duration_days': 65,
                'harvest_duration_days': 30,
                'notes': 'Updated notes',
                'project': self.project.id,
            }],
            'confirm_updates': False
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertEqual(response.data['updated_count'], 0)
        self.assertEqual(response.data['skipped_count'], 1)

        # Verify crop was not updated
        crop = Crop.objects.get(id=self.existing_crop.id)
        self.assertEqual(crop.growth_duration_days, 60)  # Original value
        self.assertEqual(crop.notes, "Existing notes")  # Original value

    def test_import_apply_update_with_confirmation(self):
        """Test apply endpoint updates crops with confirmation."""
        data = {
            'items': [{
                'name': 'Tomato',
                'variety': 'Cherry',
                'supplier_id': self.supplier.id,
                'growth_duration_days': 65,
                'harvest_duration_days': 30,
                'harvest_method': 'per_plant',
                'notes': 'Updated notes',
                'project': self.project.id,
            }],
            'confirm_updates': True
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertEqual(response.data['updated_count'], 1)
        self.assertEqual(response.data['skipped_count'], 0)

        # Verify crop was updated
        crop = Crop.objects.get(id=self.existing_crop.id)
        self.assertEqual(crop.growth_duration_days, 65)
        self.assertEqual(crop.notes, "Updated notes")

    def test_import_apply_decides_unchanged_against_the_crop_as_it_is_now(self):
        """#2109: the browser sends rows the preview showed unchanged; apply skips
        them without a write, unless the crop changed since the preview."""
        url = '/openfarmplanner/api/crops/import/apply/'
        row = {'name': 'Tomato', 'variety': 'Cherry', 'notes': 'Existing notes',
               'growth_duration_days': 60}
        preview = self.client.post(
            '/openfarmplanner/api/crops/import/preview/', [row], format='json',
        )
        self.assertEqual(preview.data['results'][0]['diff'], [])
        stamp = Crop.objects.get(pk=self.existing_crop.pk).updated_at
        crop_revisions = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.existing_crop.pk,
        )
        revisions = crop_revisions.count()

        unchanged = self.client.post(url, {
            'phase': 'crops', 'items': [row], 'confirm_updates': True,
        }, format='json')

        self.assertEqual(unchanged.data['results'], [
            {'index': 0, 'status': 'skipped', 'crop_id': self.existing_crop.pk},
        ])
        self.assertEqual((unchanged.data['updated_count'], unchanged.data['skipped_count']), (0, 1))
        self.assertEqual(Crop.objects.get(pk=self.existing_crop.pk).updated_at, stamp)
        self.assertEqual(crop_revisions.count(), revisions)

        # Edited in another tab after the preview: the file's value wins as for any update.
        Crop.objects.filter(pk=self.existing_crop.pk).update(notes='Edited elsewhere')
        stale = self.client.post(url, {
            'phase': 'crops', 'items': [row], 'confirm_updates': True,
        }, format='json')

        self.assertEqual(stale.data['results'][0]['status'], 'updated')
        self.assertEqual(Crop.objects.get(pk=self.existing_crop.pk).notes, 'Existing notes')
        self.assertEqual(crop_revisions.count(), revisions + 1)

    def test_import_apply_mixed_operations(self):
        """Test apply endpoint with both create and update operations."""
        data = {
            'items': [
                {
                    'name': 'Cucumber',
                    'variety': 'English',
                    'growth_duration_days': 50,
                    'harvest_duration_days': 20,
                    'harvest_method': 'per_plant',
                    'project': self.project.id,
                },
                {
                    'name': 'Tomato',
                    'variety': 'Cherry',
                    'supplier_id': self.supplier.id,
                    'growth_duration_days': 65,
                    'harvest_duration_days': 30,
                    'harvest_method': 'per_plant',
                    'project': self.project.id,
                }
            ],
            'confirm_updates': True
        }

        response = self.client.post('/openfarmplanner/api/crops/import/apply/', data, format='json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 1)
        self.assertEqual(response.data['updated_count'], 1)
        self.assertEqual(response.data['skipped_count'], 0)


class CropImportProjectBoundaryTest(DRFAPITestCase):
    """The import endpoints must not accept references from another project.

    `/api/crops/` already rejects a foreign `image_file_id`/`supplier_id`; the
    import route reaches the same serializer on a different path, so it needs
    its own coverage or the two can drift apart.
    """

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='importboundary', email='import-boundary@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Attacker Project', slug='attacker-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')

        self.other_project = Project.objects.create(name='Victim Project', slug='victim-project')
        self.other_supplier = Supplier.objects.create(
            name='Victim Supplier',
            homepage_url='https://victim-supplier.example',
            project=self.other_project,
        )
        self.other_media = MediaFile.objects.create(
            project=self.other_project,
            storage_path='crop-media/victim/secret.jpg',
        )

        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

    def _apply(self, item: dict) -> object:
        return self.client.post(
            '/openfarmplanner/api/crops/import/apply/',
            {'items': [item], 'confirm_updates': True},
            format='json',
        )

    def _base_item(self) -> dict:
        return {
            'name': 'Boundary Probe',
            'variety': 'Cross Project',
            'growth_duration_days': 50,
            'harvest_duration_days': 20,
            'harvest_method': 'per_plant',
        }

    def test_import_apply_rejects_media_file_from_other_project(self) -> None:
        response = self._apply({**self._base_item(), 'image_file_id': self.other_media.id})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertEqual(len(response.data['errors']), 1)
        self.assertIn('image_file_id', response.data['errors'][0]['error'])
        self.assertFalse(
            Crop.all_objects.filter(image_file=self.other_media).exists(),
            'a crop must never end up referencing another project\'s media file',
        )

    def test_import_apply_rejects_supplier_from_other_project(self) -> None:
        response = self._apply({**self._base_item(), 'supplier_id': self.other_supplier.id})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 0)
        self.assertFalse(
            Crop.all_objects.filter(supplier=self.other_supplier).exists(),
            'a crop must never end up referencing another project\'s supplier',
        )

    def test_import_apply_ignores_a_seed_demand_supplier_in_the_file(self) -> None:
        # Files never carry the project-local selection (#1999); a foreign id
        # in one is dropped instead of reaching the serializer.
        response = self._apply(
            {**self._base_item(), 'selected_seed_demand_supplier': self.other_supplier.id},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 1, response.data['errors'])
        crop = Crop.objects.get(project=self.project, name='Boundary Probe', variety__gt='')
        self.assertIsNone(crop.selected_seed_demand_supplier_id)
        self.assertFalse(
            Crop.all_objects.filter(selected_seed_demand_supplier=self.other_supplier).exists(),
            'a crop must never end up referencing another project\'s supplier',
        )

    def test_import_apply_still_accepts_own_project_references(self) -> None:
        own_supplier = Supplier.objects.create(
            name='Own Supplier',
            homepage_url='https://own-supplier.example',
            project=self.project,
        )
        own_media = MediaFile.objects.create(
            project=self.project, storage_path='crop-media/own/picture.jpg',
        )

        response = self._apply({
            **self._base_item(),
            'supplier_id': own_supplier.id,
            'image_file_id': own_media.id,
        })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['created_count'], 1, response.data['errors'])
        crop = Crop.objects.get(project=self.project, name='Boundary Probe', variety__gt='')
        self.assertEqual(crop.supplier_id, own_supplier.id)
        self.assertEqual(crop.image_file_id, own_media.id)


# The keys of CROP_COLUMNS in frontend/src/crops/spreadsheetColumns.ts: what a
# spreadsheet export writes and the import sends back.
SPREADSHEET_COLUMN_KEYS = (
    'name', 'variety', 'supplier_name', 'crop_family', 'nutrient_demand', 'cultivation_types',
    'growth_duration_days', 'harvest_duration_days', 'propagation_duration_days',
    'harvest_method', 'expected_yield', 'distance_within_row_cm', 'row_spacing_cm',
    'sowing_depth_cm', 'thousand_kernel_weight_g', 'sowing_calculation_safety_percent',
    'seed_rate_direct_value', 'seed_rate_direct_unit', 'sowing_calculation_safety_percent_direct',
    'seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit',
    'sowing_calculation_safety_percent_pre_cultivation', 'display_color', 'notes',
)
# The columns of type 'number' there: a sheet cell comes back as a number, not
# as the API's decimal string ("5.60").
SPREADSHEET_NUMBER_KEYS = frozenset({
    'growth_duration_days', 'harvest_duration_days', 'propagation_duration_days',
    'expected_yield', 'distance_within_row_cm', 'row_spacing_cm', 'sowing_depth_cm',
    'thousand_kernel_weight_g', 'sowing_calculation_safety_percent',
    'seed_rate_direct_value', 'seed_rate_pre_cultivation_value',
    'sowing_calculation_safety_percent_direct', 'sowing_calculation_safety_percent_pre_cultivation',
})


def _selected_supplier_name(crop: Crop) -> str | None:
    selected = crop.selected_seed_demand_supplier
    return selected.name if selected else None


def _same_value(left: object, right: object) -> bool:
    """Equal, with numbers compared by value ("5.60" == 5.6) and empty == missing."""
    if left in (None, '', []) and right in (None, '', []):
        return True
    try:
        return float(left) == float(right)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return left == right


class CropSpreadsheetRoundTripTest(DRFAPITestCase):
    """The demo project's crops, exported as a sheet, import back without loss.

    The demo crops are the realistic case: they are what a new user exports
    first, and they cover species, varieties, suppliers and every seed unit.
    """

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='roundtrip', email='roundtrip@example.com', password='testpass', is_active=True,
        )
        self.client.force_authenticate(user=self.user)
        self.source = Project.objects.create(name='Solawi Sonnenacker', slug='roundtrip-source')
        self.target = Project.objects.create(name='Test', slug='roundtrip-target')
        for project in (self.source, self.target):
            ProjectMembership.objects.create(user=self.user, project=project, role='admin')
        populate_demo_project(self.source, owner=self.user, language_code='de')

    def _source_crops(self) -> models.QuerySet[Crop]:
        return Crop.objects.filter(project=self.source).select_related(
            'selected_seed_demand_supplier',
        ).order_by('id')

    def _export_rows(self) -> list[dict]:
        rows = []
        for crop in self._source_crops():
            data = dict(CropSerializer(crop).data)
            if crop.variety_normalized:
                data['display_color'] = data['display_color_override'] or INHERIT_DISPLAY_COLOR
            # Exports name the seed-demand selection (exportUtils.toPortableCrop).
            data['supplier_name'] = _selected_supplier_name(crop)
            # Empty cells are left out on import, exactly like here.
            rows.append({
                key: float(data[key]) if key in SPREADSHEET_NUMBER_KEYS else data[key]
                for key in SPREADSHEET_COLUMN_KEYS
                if data.get(key) not in (None, '', [])
            })
        return rows

    def _export_json_rows(self) -> list[dict]:
        """Rows as the JSON export writes them: every field, empty ones included."""
        rows = []
        for crop in self._source_crops():
            data = dict(CropSerializer(crop).data)
            if crop.variety_normalized:
                data['display_color'] = data['display_color_override'] or INHERIT_DISPLAY_COLOR
            row = {key: data.get(key) for key in SPREADSHEET_COLUMN_KEYS}
            # What importUtils.normalizeImportCropEntry sends for `supplierName`.
            row['supplier_name'] = _selected_supplier_name(crop)
            if not row.get('cultivation_types'):
                row.pop('cultivation_types', None)
            rows.append(row)
        return rows

    def test_a_json_export_imports_like_a_sheet(self) -> None:
        rows = self._export_json_rows()

        applied = self._post(self.target, 'apply', {'items': rows, 'confirm_updates': False})
        preview = self._post(self.target, 'preview', self._export_json_rows())

        self.assertEqual(applied.data['errors'], [])
        self.assertEqual(self._differences(self.source, self.target), {})
        self.assertEqual([r.get('diff') for r in preview.data['results'] if r.get('diff')], [])

    def _post(self, project: Project, path: str, payload: object):
        return self.client.post(
            f'/openfarmplanner/api/crops/import/{path}/',
            payload,
            format='json',
            HTTP_X_PROJECT_ID=str(project.id),
        )

    def test_exported_demo_crops_import_into_an_empty_project_without_errors(self) -> None:
        rows = self._export_rows()
        self.assertGreater(len(rows), 20)

        response = self._post(self.target, 'apply', {'items': rows, 'confirm_updates': False})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['errors'], [])
        self.assertEqual(response.data['created_count'], len(rows))

    @staticmethod
    def _effective_columns(project: Project) -> dict[tuple[str, str], dict]:
        """Compare effective growing data and the portable color intent."""
        result = {}
        for crop in Crop.objects.filter(project=project).select_related('supplier'):
            data = dict(CropSerializer(crop).data)
            if crop.variety_normalized:
                data['display_color'] = data['display_color_override'] or INHERIT_DISPLAY_COLOR
            data['supplier_name'] = crop.supplier.name if crop.supplier else crop.seed_supplier
            effective = data.get('effective_values') or {}
            result[(crop.name, crop.variety or '')] = {
                key: effective.get(key, data.get(key)) for key in SPREADSHEET_COLUMN_KEYS
            }
        return result

    def _differences(self, source_project: Project, target_project: Project) -> dict:
        source = self._effective_columns(source_project)
        target = self._effective_columns(target_project)
        differences = {
            crop: {key: (value, target.get(crop, {}).get(key)) for key, value in values.items()
                   if not _same_value(value, target.get(crop, {}).get(key))}
            for crop, values in source.items()
        }
        return {crop: diff for crop, diff in differences.items() if diff}

    def test_imported_varieties_keep_what_they_inherit_from_their_species(self) -> None:
        rows = self._export_rows()
        self._post(self.target, 'apply', {'items': rows, 'confirm_updates': False})

        self.assertEqual(self._differences(self.source, self.target), {})

    def test_re_importing_into_an_imported_project_changes_nothing(self) -> None:
        """Second import of the same sheet: the first one moved the Sorten's
        family and nutrient demand onto their Kultur, which must not read as a change."""
        rows = self._export_rows()
        self._post(self.target, 'apply', {'items': rows, 'confirm_updates': False})

        response = self._post(self.target, 'preview', self._export_rows())

        changes = [
            (result['import_data']['name'], result['import_data'].get('variety'), result.get('diff'))
            for result in response.data['results'] if result.get('diff')
        ]
        self.assertEqual(changes, [])

    def test_re_importing_the_export_into_its_own_project_changes_nothing(self) -> None:
        rows = self._export_rows()

        response = self._post(self.source, 'preview', rows)

        self.assertEqual(response.status_code, 200)
        problems = [
            (result['import_data']['name'], result.get('variety'), result.get('error') or result.get('diff'))
            for result in response.data['results']
            if result.get('status') != 'update_candidate' or result.get('diff')
        ]
        self.assertEqual(problems, [])



class CropImportBoundsTest(DRFAPITestCase):
    """The spreadsheet import takes at most 500 rows and one import per project (#2378)."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(username='bounded', password='x', is_active=True)
        self.project = Project.objects.create(name='Bounded', slug='bounded-import')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

    @staticmethod
    def rows(count: int) -> list[dict]:
        return [{'name': f'Crop {index}'} for index in range(count)]

    def test_preview_and_apply_take_at_most_500_rows(self) -> None:
        for url, body in (
            ('/api/crops/import/preview/', self.rows(501)),
            ('/api/crops/import/apply/', {'items': self.rows(501)}),
        ):
            with self.subTest(url=url):
                response = self.client.post(url, body, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data['code'], 'crop_import_too_many_rows')
        self.assertFalse(Crop.objects.filter(project=self.project).exists())

        preview = self.client.post('/api/crops/import/preview/', self.rows(500), format='json')
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(len(preview.data['results']), 500)

    def test_a_running_import_refuses_a_second_one_of_the_same_project(self) -> None:
        from farm.services.crop_import.limits import project_import_slot

        other = Project.objects.create(name='Elsewhere', slug='bounded-elsewhere')
        ProjectMembership.objects.create(user=self.user, project=other, role='admin')
        with project_import_slot(self.project.pk):
            for url, body in (
                ('/api/crops/import/preview/', self.rows(1)),
                ('/api/crops/import/apply/', {'items': self.rows(1)}),
            ):
                with self.subTest(url=url):
                    response = self.client.post(url, body, format='json')
                    self.assertEqual(response.status_code, 409)
                    self.assertEqual(response.data['code'], 'crop_import_in_progress')
                    self.assertEqual(response['Retry-After'], '30')
            elsewhere = self.client.post(
                '/api/crops/import/apply/', {'items': self.rows(1)}, format='json',
                HTTP_X_PROJECT_ID=str(other.pk),
            )
            self.assertEqual(elsewhere.status_code, 200, elsewhere.data)
        self.assertFalse(Crop.objects.filter(project=self.project).exists())

        applied = self.client.post(
            '/api/crops/import/apply/', {'items': self.rows(1)}, format='json',
        )
        self.assertEqual(applied.status_code, 200, applied.data)
        self.assertEqual(applied.data['created_count'], 1)
