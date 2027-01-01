"""API tests for crops, supplier data, and seed demand."""

from datetime import date, datetime, timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch

from django.core.management import call_command
from django.db import connection
from django.test import SimpleTestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status

from crops.models import CropSpecies, CropSpeciesTranslation, PlantFamily
from farm.crops.serializers.crops import CropSerializer
from farm.models import (
    Crop,
    CropSupplierData,
    CropTaskTemplate,
    CropTimingWindow,
    EntityRevision,
    PlantingPlan,
    Project,
    PublicCrop,
    Season,
    SeedPackage,
    Supplier,
    Task,
)
from farm.services.crop_inheritance import (
    GeneralCropIdentityConflict,
    find_general_crop,
    resolve_crop_field,
    validate_general_crop_identity,
)
from farm.services.tasks import generate_plan_tasks
from farm.tests.api_base import ProjectApiTestCase


class CropSerializerRowValueTest(SimpleTestCase):
    """The per-row cache of the crop list (#3012) never mixes crops or breaks on re-entry."""

    def test_each_crop_keeps_its_own_value_under_the_same_key(self) -> None:
        serializer = CropSerializer()
        serializer._row_cache = {}
        first, second = Crop(pk=1, name='First'), Crop(pk=2, name='Second')
        calls: list[str] = []

        def compute(name: str):
            return lambda: calls.append(name) or name

        self.assertEqual(serializer._row_value('windows', first, compute('first')), 'first')
        self.assertEqual(serializer._row_value('windows', second, compute('second')), 'second')
        self.assertEqual(serializer._row_value('windows', first, compute('again')), 'first')
        self.assertEqual(calls, ['first', 'second'])

    def test_a_nested_representation_that_drops_the_cache_does_not_break_the_row(self) -> None:
        serializer = CropSerializer()
        serializer._row_cache = {}

        def nested_row_finishes() -> str:
            serializer._row_cache = None
            return 'value'

        self.assertEqual(
            serializer._row_value('windows', Crop(pk=1), nested_row_finishes), 'value',
        )
        self.assertEqual(serializer._row_value('windows', Crop(pk=1), lambda: 'fresh'), 'fresh')


class CropApiTest(ProjectApiTestCase):
    def test_crop_with_supplier(self):
        """Test creating crop with supplier"""
        data = {
            'name': 'Crop with Supplier',
            'growth_duration_days': 8,
            'harvest_duration_days': 3,
            'harvest_method': 'per_plant',
            'supplier_name': self.supplier.name,
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['supplier']['id'], self.supplier.id)

    def test_crop_list(self):
        response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 1)

    def _search_crops(self, term: str, **params: str) -> list[str]:
        response = self.client.get('/openfarmplanner/api/crops/', {'q': term, **params})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return [f"{row['name']} {row['variety'] or ''}".strip() for row in response.data['results']]

    def test_crop_list_search_follows_the_page_search_rules(self):
        tomato = CropSpecies.objects.create(
            name='Solanum lycopersicum', scientific_name='Solanum lycopersicum L.',
        )
        CropSpeciesTranslation.objects.create(
            species=tomato, language_code='de', common_name='Tomate',
            synonyms=['Paradeiser'], regional_names={'austria': 'Paradeiser'},
        )
        CropSpeciesTranslation.objects.create(
            species=tomato, language_code='fr', common_name='Tomate cerise',
        )
        beet = CropSpecies.objects.create(name='Beta vulgaris')
        CropSpeciesTranslation.objects.create(species=beet, language_code='de', common_name='Rübe')
        Crop.objects.create(
            project=self.project, name='Fleischtomate', variety='Harzfeuer', crop_species=tomato,
        )
        Crop.objects.create(project=self.project, name='Rote Bete', crop_species=beet)
        Crop.objects.create(project=self.project, name='Straße Beet', variety='Cœur de bœuf')

        self.assertEqual(self._search_crops('harz'), ['Fleischtomate Harzfeuer'])
        # Every name of the linked species, in every language, finds the crop.
        self.assertEqual(self._search_crops('Paradeiser'), ['Fleischtomate Harzfeuer'])
        self.assertEqual(self._search_crops('cerise'), ['Fleischtomate Harzfeuer'])
        self.assertEqual(self._search_crops('lycopersicum'), ['Fleischtomate Harzfeuer'])
        # Diacritics, ß and ligatures fold; terms combine with AND across the fields.
        self.assertEqual(self._search_crops('rube'), ['Rote Bete'])
        self.assertEqual(self._search_crops('strasse'), ['Straße Beet Cœur de bœuf'])
        self.assertEqual(self._search_crops('coeur de boeuf'), ['Straße Beet Cœur de bœuf'])
        self.assertEqual(self._search_crops('paradeiser harzfeuer'), ['Fleischtomate Harzfeuer'])
        # Umlauts are also found spelled out, without touching "coeur".
        self.assertEqual(self._search_crops('ruebe'), ['Rote Bete'])
        self.assertEqual(self._search_crops('paradeiser rote'), [])
        self.assertEqual(self._search_crops('no such crop'), [])
        self.assertEqual(len(self._search_crops('   ')), 4)

    def test_crop_list_search_stays_in_the_active_project_and_honours_include_deleted(self):
        other_project = Project.objects.create(name='Other project', slug='other-project')
        Crop.objects.create(project=other_project, name='Searchterm elsewhere')
        removed = Crop.objects.create(project=self.project, name='Searchterm removed')
        Crop.objects.create(project=self.project, name='Searchterm kept')
        removed.deleted_at = timezone.now()
        removed.save(update_fields=['deleted_at'])

        self.assertEqual(self._search_crops('searchterm'), ['Searchterm kept'])
        self.assertEqual(
            sorted(self._search_crops('searchterm', include_deleted='true')),
            ['Searchterm kept', 'Searchterm removed'],
        )

    def test_crop_search_only_narrows_the_list(self):
        response = self.client.get(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'q': 'nomatch'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_compact_crop_list_returns_identity_fields_and_keeps_the_default_list_unchanged(self):
        self.crop.notes = 'Long notes ' * 100
        self.crop.save(update_fields=['notes'])
        full = self.client.get('/openfarmplanner/api/crops/').data
        compact = self.client.get('/openfarmplanner/api/crops/', {'compact': 'true'}).data

        self.assertEqual(set(compact), {'count', 'next', 'previous', 'results'})
        self.assertEqual(compact['count'], full['count'])
        row = compact['results'][0]
        self.assertEqual(row['id'], self.crop.pk)
        self.assertEqual(row['name'], 'API Test Crop')
        self.assertEqual(set(row), {
            'id', 'name', 'variety', 'crop_display_name', 'crop_species',
            'crop_species_scientific_name', 'crop_family', 'cultivation_types',
            'effective_planning_type', 'growth_duration_days',
            'growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days',
            'tags', 'source_public_crop', 'deleted_at',
        })
        self.assertIn('notes', full['results'][0])
        self.assertIn('library_pinnable_fields', full['results'][0])
        self.assertLess(len(str(row)), len(str(full['results'][0])) // 5)
        for value in ('1', 'True'):
            switched = self.client.get('/openfarmplanner/api/crops/', {'compact': value})
            self.assertNotIn('notes', switched.data['results'][0])
        for value in ('false', '0', ''):
            kept = self.client.get('/openfarmplanner/api/crops/', {'compact': value})
            self.assertIn('notes', kept.data['results'][0])
        detail = self.client.get(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'compact': 'true'})
        self.assertIn('notes', detail.data)

    def test_crop_list_query_count_does_not_scale_with_result_count(self):
        # Regression test: get_queryset() previously dropped the select_related/
        # prefetch_related applied on the class-level `queryset`, causing one extra
        # query per crop for `supplier`, `image_file`, `source_public_crop`,
        # `seed_packages`, and the owned-public-crop lookup.
        families = ['Brassicaceae', 'Solanaceae', 'Apiaceae', 'Fabaceae', 'Poaceae']
        for index in range(5):
            crop = Crop.objects.create(
                name=f'Extra Crop {index}',
                growth_duration_days=7,
                harvest_duration_days=2,
                project=self.project,
                supplier=self.supplier,
                crop_family_id=families[index],
            )
            CropTimingWindow.objects.create(
                crop=crop, kind='direct_sowing', unit='decade',
                start_month=3, start_decade=1, end_month=5, end_decade=3,
            )

        # One of the queries resolves the project's general Kulturen for the
        # whole page (see CropSerializer._general_crop_index); two more load
        # the plant-family list with its translations once for the page
        # (crop_family_display_name, effective_rotation_break_years); one
        # loads the project's timing windows (timing_windows,
        # effective_timing_windows, sowing_months) and one its growing methods
        # (growing_methods, effective_growing_methods; #2912).
        with self.assertNumQueries(13):
            response = self.client.get('/openfarmplanner/api/crops/')
            self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['results']), 6)

    def test_crop_detail_returns_all_supplier_data_rows(self):
        supplier_a = Supplier.objects.create(name='Supplier A', homepage_url='https://supplier-a.example', project=self.project)
        supplier_b = Supplier.objects.create(name='Supplier B', homepage_url='https://supplier-b.example', project=self.project)
        CropSupplierData.objects.create(
            crop=self.crop,
            supplier=supplier_a,
            project=self.project,
            supplier_product_name='Alpha Product',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}],
        )
        CropSupplierData.objects.create(
            crop=self.crop,
            supplier=supplier_b,
            project=self.project,
            supplier_product_name='Beta Product',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}],
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{self.crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['supplier_data']), 2)
        supplier_names = {entry['supplier']['name'] for entry in response.data['supplier_data']}
        self.assertEqual(supplier_names, {'Supplier A', 'Supplier B'})

    def test_crop_list_reuses_supplier_data_serializer_for_empty_single_and_multiple_offers(
        self,
    ) -> None:
        from unittest.mock import patch

        from farm.crops.serializers.suppliers import CropSupplierDataSerializer

        supplier_a = Supplier.objects.create(
            name='Supplier Alpha',
            homepage_url='https://alpha.example',
            project=self.project,
        )
        supplier_b = Supplier.objects.create(
            name='Supplier Beta',
            homepage_url='https://beta.example',
            project=self.project,
        )
        crop_single = Crop.objects.create(name='Single Offer Crop', project=self.project)
        crop_multi = Crop.objects.create(name='Multi Offer Crop', project=self.project)

        # Zero offers across all crops: never constructs the nested offer serializer.
        with patch(
            'farm.crops.serializers.crops.CropSupplierDataSerializer',
            wraps=CropSupplierDataSerializer,
        ) as wrapped:
            empty_response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(empty_response.status_code, status.HTTP_200_OK)
        self.assertEqual(wrapped.call_count, 0)
        self.assertTrue(
            all(row['supplier_data'] == [] for row in empty_response.data['results'])
        )

        # Populate single and multiple offers while self.crop stays empty.
        offer_single = CropSupplierData.objects.create(
            crop=crop_single,
            supplier=supplier_a,
            project=self.project,
            supplier_product_name='Single Product',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}],
        )
        CropSupplierData.objects.create(
            crop=crop_multi,
            supplier=supplier_a,
            project=self.project,
            supplier_product_name='Multi Product A',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}],
        )
        CropSupplierData.objects.create(
            crop=crop_multi,
            supplier=supplier_b,
            project=self.project,
            supplier_product_name='Multi Product B',
            packaging_sizes=[{'size_value': 25, 'size_unit': 'g'}],
        )

        with patch(
            'farm.crops.serializers.crops.CropSupplierDataSerializer',
            wraps=CropSupplierDataSerializer,
        ) as wrapped:
            list_response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(wrapped.call_count, 1)

        rows_by_id = {row['id']: row['supplier_data'] for row in list_response.data['results']}
        for crop in (self.crop, crop_single, crop_multi):
            expected = CropSupplierDataSerializer(
                crop.supplier_data.select_related('supplier').all(), many=True
            ).data
            self.assertEqual(rows_by_id[crop.id], list(expected))

        # Writes and subsequent reads must reflect updated offers without stale caching.
        patch_response = self.client.patch(
            f'/openfarmplanner/api/crops/{crop_single.id}/',
            {
                'supplier_data_input': [
                    {
                        'id': offer_single.id,
                        'supplier_id': supplier_a.id,
                        'supplier_product_name': 'Updated Single Product',
                    },
                ],
            },
            format='json',
        )
        self.assertEqual(patch_response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            patch_response.data['supplier_data'][0]['supplier_product_name'],
            'Updated Single Product',
        )

    def test_crop_create(self):
        data = {
            'name': 'New Crop',
            'variety': 'Test Variety',
            'growth_duration_days': 6,
            'harvest_duration_days': 2,
            'harvest_method': 'per_plant',
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        # Creating a variety without an existing general crop creates the general crop too (#3387).
        self.assertEqual(Crop.objects.count(), 3)
        self.assertIsNotNone(response.data['general_crop'])
        general = Crop.objects.get(pk=response.data['general_crop'])
        self.assertEqual(general.name, 'New Crop')
        self.assertEqual(general.variety, '')
        self.assertEqual(response.data['display_color'], '')
        self.assertEqual(
            response.data['effective_display_color'],
            general.display_color or '#3b82f6',
        )

    def _legacy_duplicate_group(self, *, varieties: int = 1) -> tuple[Crop, Crop, list[Crop]]:
        """Two general crops of one species, as legacy data still holds them (#3013)."""
        species = CropSpecies.objects.create(name='Legacy synthetic leek')
        first = Crop.objects.create(project=self.project, name='Lauch', crop_species=species)
        second = Crop.objects.create(project=self.project, name='Porree', crop_species=species)
        rows = [
            Crop.objects.create(project=self.project, name=first.name, crop_species=species,
                                variety=f'Avano {index}')
            for index in range(varieties)
        ]
        return first, second, rows

    def _crop_url(self, crop: Crop, suffix: str = '') -> str:
        return f'/openfarmplanner/api/crops/{crop.pk}/{suffix}'

    def test_legacy_duplicate_general_group_cannot_rename_but_deletes_only_the_surplus_row(self):
        first, second, varieties = self._legacy_duplicate_group(varieties=12)
        plan = PlantingPlan.objects.create(project=self.project, crop=varieties[0], bed=self.bed,
                                          planting_date=date(2026, 3, 1))
        response = self.client.patch(self._crop_url(first), {'name': 'Renamed leek'}, format='json')
        self.assertEqual(response.status_code, 409)
        first.refresh_from_db()
        self.assertEqual(first.name, 'Lauch')

        variety_preview = self.client.get(self._crop_url(varieties[1], 'delete-preview/'))
        self.assertEqual(variety_preview.data['crop_ids'], [varieties[1].pk])
        preview = self.client.get(self._crop_url(second, 'delete-preview/'))
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.data['crop_ids'], [second.pk])
        self.assertTrue(preview.data['ambiguous_general_group'])
        self.assertTrue(preview.data['deletes_general_crop'])
        self.assertEqual(preview.data['variety_count'], 0)
        self.assertEqual(preview.data['kept_variety_count'], 12)
        self.assertEqual(preview.data['planning_data_count'], 0)
        self.assertIsNone(preview.data['inheritance_source'])
        self.assertFalse(preview.data['inherited_values_change'])

        response = self.client.delete(self._crop_url(second))
        self.assertEqual(response.status_code, 204)
        self.assertEqual(
            set(Crop.objects.filter(project=self.project, crop_species=first.crop_species)
                .values_list('pk', flat=True)),
            {first.pk, *[variety.pk for variety in varieties]},
        )
        plan.refresh_from_db()
        self.assertEqual(plan.crop_id, varieties[0].pk)

        response = self.client.post(self._crop_url(second, 'undelete/'))
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            Crop.objects.filter(project=self.project, crop_species=first.crop_species).count(), 14,
        )

    def test_surplus_general_crop_preview_counts_its_own_planting_plans(self):
        first, second, _varieties = self._legacy_duplicate_group()
        PlantingPlan.objects.create(project=self.project, crop=second, bed=self.bed,
                                    planting_date=date(2026, 3, 1))
        preview = self.client.get(self._crop_url(second, 'delete-preview/'))
        self.assertEqual(preview.data['crop_ids'], [second.pk])
        self.assertEqual(preview.data['planning_data_count'], 1)
        first_preview = self.client.get(self._crop_url(first, 'delete-preview/'))
        self.assertEqual(first_preview.data['planning_data_count'], 0)

    def test_deleting_the_inheritance_source_of_a_duplicate_group_keeps_its_varieties(self):
        first, second, varieties = self._legacy_duplicate_group()
        first.growth_duration_days = 60
        first.save(update_fields=['growth_duration_days'])
        second.growth_duration_days = 90
        second.save(update_fields=['growth_duration_days'])
        self.assertEqual(find_general_crop(self.project.pk, first.crop_species_id), first)

        preview = self.client.get(self._crop_url(first, 'delete-preview/'))
        self.assertEqual(preview.data['crop_ids'], [first.pk])
        self.assertEqual(preview.data['kept_variety_count'], 1)
        self.assertEqual(preview.data['inheritance_source'], {'id': second.pk, 'name': 'Porree'})
        self.assertTrue(preview.data['inherited_values_change'])

        self.assertEqual(self.client.delete(self._crop_url(first)).status_code, 204)
        varieties[0].refresh_from_db()
        self.assertIsNone(varieties[0].deleted_at)
        self.assertEqual(find_general_crop(self.project.pk, first.crop_species_id), second)
        self.assertEqual(resolve_crop_field(varieties[0], 'growth_duration_days'), 90)

        self.assertEqual(self.client.post(self._crop_url(first, 'undelete/')).status_code, 200)
        self.assertEqual(find_general_crop(self.project.pk, first.crop_species_id), first)

    def test_inheritance_source_change_without_differing_values_is_not_announced(self):
        first, second, _varieties = self._legacy_duplicate_group()
        preview = self.client.get(self._crop_url(first, 'delete-preview/'))
        self.assertEqual(preview.data['inheritance_source'], {'id': second.pk, 'name': 'Porree'})
        self.assertFalse(preview.data['inherited_values_change'])

    def test_last_general_crop_of_former_duplicates_cascades_and_undo_restores_all(self):
        first, second, varieties = self._legacy_duplicate_group(varieties=2)
        self.assertEqual(self.client.delete(self._crop_url(second)).status_code, 204)
        preview = self.client.get(self._crop_url(first, 'delete-preview/'))
        self.assertFalse(preview.data['ambiguous_general_group'])
        self.assertEqual(preview.data['crop_ids'], [first.pk, *[row.pk for row in varieties]])
        self.assertEqual(preview.data['kept_variety_count'], 0)
        self.assertEqual(self.client.delete(self._crop_url(first)).status_code, 204)
        self.assertFalse(Crop.objects.filter(crop_species=first.crop_species).exists())

        self.assertEqual(self.client.post(self._crop_url(first, 'undelete/')).status_code, 200)
        self.assertEqual(self.client.post(self._crop_url(second, 'undelete/')).status_code, 200)
        self.assertEqual(Crop.objects.filter(crop_species=first.crop_species).count(), 4)

    def test_single_delete_rejects_stale_preview_token_after_sibling_removed(self):
        first, second, varieties = self._legacy_duplicate_group(varieties=2)
        stale_preview = self.client.get(self._crop_url(second, 'delete-preview/'))
        self.assertEqual(stale_preview.status_code, 200)
        self.assertEqual(stale_preview.data['crop_ids'], [second.pk])
        stale_token = stale_preview.data['preview_token']
        self.assertTrue(stale_token)

        # Tab B deletes the sibling general crop, turning `second` into the last general crop.
        self.assertEqual(self.client.delete(self._crop_url(first)).status_code, 204)

        # Tab A confirms with the stale token -> 409 with refreshed preview, nothing archived.
        conflict = self.client.delete(
            f'{self._crop_url(second)}?preview_token={stale_token}',
        )
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.data['code'], 'crop_delete_preview_changed')
        refreshed = conflict.data['preview']
        expected_ids = [second.pk, *[row.pk for row in varieties]]
        self.assertEqual(refreshed['crop_ids'], expected_ids)
        self.assertEqual(
            set(Crop.objects.filter(project=self.project, crop_species=first.crop_species)
                .values_list('pk', flat=True)),
            set(expected_ids),
        )

        # Confirming with the refreshed token deletes the full updated set.
        ok = self.client.delete(
            f'{self._crop_url(second)}?preview_token={refreshed["preview_token"]}',
        )
        self.assertEqual(ok.status_code, 204)
        self.assertFalse(Crop.objects.filter(crop_species=first.crop_species).exists())

    def test_single_delete_rejects_tampered_token_and_grown_expected_crop_ids(self):
        first, second, varieties = self._legacy_duplicate_group(varieties=1)
        self.assertEqual(self.client.delete(self._crop_url(first)).status_code, 204)

        tampered = self.client.delete(f'{self._crop_url(second)}?preview_token=bad:token')
        self.assertEqual(tampered.status_code, 409)
        self.assertEqual(tampered.data['code'], 'crop_delete_preview_changed')

        grown = self.client.delete(f'{self._crop_url(second)}?expected_crop_ids={second.pk}')
        self.assertEqual(grown.status_code, 409)
        self.assertEqual(grown.data['code'], 'crop_delete_preview_changed')
        self.assertTrue(Crop.objects.filter(pk=second.pk).exists())
        self.assertTrue(Crop.objects.filter(pk=varieties[0].pk).exists())

        exact_ids = f'{second.pk},{varieties[0].pk}'
        ok = self.client.delete(f'{self._crop_url(second)}?expected_crop_ids={exact_ids}')
        self.assertEqual(ok.status_code, 204)
        self.assertFalse(Crop.objects.filter(pk__in=[second.pk, varieties[0].pk]).exists())

    def test_single_delete_allows_empty_json_body_without_preview_token(self):
        crop = Crop.objects.create(project=self.project, name='EmptyBodyDelete')
        response = self.client.delete(
            self._crop_url(crop),
            content_type='application/json',
        )
        self.assertEqual(response.status_code, 204)
        self.assertFalse(Crop.objects.filter(pk=crop.pk).exists())

    def test_undo_does_not_restore_a_general_crop_that_never_coexisted_with_the_active_one(self):
        species = CropSpecies.objects.create(name='Sequential general species')
        original = Crop.objects.create(project=self.project, name='Original', crop_species=species)
        self.assertEqual(self.client.delete(self._crop_url(original)).status_code, 204)
        created = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Successor', 'crop_species': species.pk,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        successor = Crop.objects.get(pk=created.data['id'])
        self.assertEqual(self.client.delete(self._crop_url(successor)).status_code, 204)
        self.assertEqual(self.client.post(self._crop_url(original, 'undelete/')).status_code, 200)

        response = self.client.post(self._crop_url(successor, 'undelete/'))
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'crop_name_conflict')
        successor.refresh_from_db()
        self.assertIsNotNone(successor.deleted_at)

    def _age_crop_history(self, *crops: Crop, days: int = 60) -> datetime:
        """Move the crops and their revisions before the history retention cutoff."""
        long_ago = timezone.now() - timedelta(days=days)
        ids = [crop.pk for crop in crops]
        EntityRevision.objects.filter(entity_type='crop', object_id__in=ids).update(
            created_at=long_ago,
        )
        Crop.all_objects.filter(pk__in=ids).update(created_at=long_ago)
        return long_ago

    def test_undo_fails_closed_once_history_cleanup_pruned_the_coexistence_evidence(self):
        leek = CropSpecies.objects.create(name='Pruned history leek')
        onion = CropSpecies.objects.create(name='Pruned history onion')
        deleted = Crop.objects.create(project=self.project, name='Lauch', crop_species=leek)
        moved = Crop.objects.create(project=self.project, name='Zwiebel', crop_species=onion)
        long_ago = self._age_crop_history(deleted, moved)
        deleted_at = long_ago + timedelta(days=1)
        with patch('django.utils.timezone.now', return_value=deleted_at):
            self.assertEqual(self.client.delete(self._crop_url(deleted)).status_code, 204)
        EntityRevision.objects.filter(
            entity_type='crop', object_id=deleted.pk, action=EntityRevision.ACTION_DELETED,
        ).update(created_at=deleted_at + timedelta(seconds=1))
        # Only after the deletion does the other crop become a general crop of the species.
        moved_at = long_ago + timedelta(days=2)
        with patch('django.utils.timezone.now', return_value=moved_at):
            response = self.client.patch(self._crop_url(moved), {'crop_species': leek.pk},
                                         format='json')
        self.assertEqual(response.status_code, 200, response.data)
        EntityRevision.objects.filter(
            entity_type='crop', object_id=moved.pk, created_at__gt=long_ago,
        ).update(created_at=moved_at)
        self.assertEqual(self.client.post(self._crop_url(deleted, 'undelete/')).status_code, 409)

        call_command('cleanup_history', stdout=StringIO())
        self.assertFalse(EntityRevision.objects.filter(
            entity_type='crop', object_id=moved.pk, created_at__lt=deleted_at,
        ).exists())
        response = self.client.post(self._crop_url(deleted, 'undelete/'))
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(
            Crop.objects.filter(crop_species=leek, variety_normalized__isnull=True).count(), 1,
        )

    def test_undo_of_a_surplus_general_crop_survives_history_cleanup_of_old_rows(self):
        first, second, _varieties = self._legacy_duplicate_group()
        self._age_crop_history(first, second)
        call_command('cleanup_history', stdout=StringIO())
        self.assertTrue(EntityRevision.objects.filter(
            entity_type='crop', object_id=first.pk,
        ).exists())
        self.assertEqual(self.client.delete(self._crop_url(second)).status_code, 204)
        response = self.client.post(self._crop_url(second, 'undelete/'))
        self.assertEqual(response.status_code, 200, response.data)

    def test_undo_counts_a_general_crop_without_any_history_from_its_creation(self):
        first, second, _varieties = self._legacy_duplicate_group()
        # Old writes left some crops without any revision; cleanup never removes the last one.
        EntityRevision.objects.filter(entity_type='crop', object_id=first.pk).delete()
        self.assertEqual(self.client.delete(self._crop_url(second)).status_code, 204)
        response = self.client.post(self._crop_url(second, 'undelete/'))
        self.assertEqual(response.status_code, 200, response.data)

    def test_restore_evidence_must_predate_the_deletion_instant(self):
        first, second, _varieties = self._legacy_duplicate_group()
        moment = timezone.now()
        EntityRevision.objects.filter(entity_type='crop', object_id=first.pk).update(
            created_at=moment,
        )
        with self.assertRaises(GeneralCropIdentityConflict):
            validate_general_crop_identity(second, restored_from=moment)
        validate_general_crop_identity(second, restored_from=moment + timedelta(microseconds=1))

    def test_undo_of_a_surplus_general_crop_rejects_a_name_taken_since(self):
        first, second, _varieties = self._legacy_duplicate_group()
        self.assertEqual(self.client.delete(self._crop_url(first)).status_code, 204)
        renamed = self.client.patch(self._crop_url(second), {'name': 'Lauch'}, format='json')
        self.assertEqual(renamed.status_code, 200, renamed.data)
        response = self.client.post(self._crop_url(first, 'undelete/'))
        self.assertEqual(response.status_code, 409, response.data)
        first.refresh_from_db()
        self.assertIsNotNone(first.deleted_at)

    def test_general_species_identity_cannot_be_duplicated_by_crud(self):
        species = CropSpecies.objects.create(name='Identity guard species')
        general = Crop.objects.create(
            project=self.project, name='Existing identity', crop_species=species,
        )
        response = self.client.post('/openfarmplanner/api/crops/', {
            'name': 'Another label', 'crop_species': species.pk,
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        unclassified = Crop.objects.create(project=self.project, name='Unclassified identity')
        response = self.client.patch(f'/openfarmplanner/api/crops/{unclassified.pk}/', {
            'crop_species': species.pk,
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        unclassified.refresh_from_db()
        self.assertIsNone(unclassified.crop_species_id)
        remaining = Crop.objects.get(project=self.project, crop_species=species)
        self.assertEqual(remaining.pk, general.pk)

    def test_undelete_rejects_conflicting_general_without_partial_restoration(self):
        species = CropSpecies.objects.create(name='Restore guard species')
        general = Crop.objects.create(
            project=self.project, name='Old general', crop_species=species,
        )
        variety = Crop.objects.create(
            project=self.project, name=general.name, crop_species=species, variety='Old variety',
        )
        deleted = self.client.delete(f'/openfarmplanner/api/crops/{general.pk}/')
        self.assertEqual(deleted.status_code, 204)
        replacement = Crop.objects.create(
            project=self.project, name='Replacement', crop_species=species,
        )
        response = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/undelete/')
        self.assertEqual(response.status_code, 409, response.data)
        for row in (general, variety):
            row.refresh_from_db()
            self.assertIsNotNone(row.deleted_at)
        self.assertEqual(list(Crop.objects.filter(crop_species=species)), [replacement])

    def test_revision_restore_rejects_conflicting_general(self):
        species = CropSpecies.objects.create(name='Revision guard species')
        general = Crop.objects.create(
            project=self.project, name='Historical general', crop_species=species,
        )
        revision = EntityRevision.objects.filter(
            entity_type='crop', object_id=general.pk,
        ).latest('id')
        self.client.delete(f'/openfarmplanner/api/crops/{general.pk}/')
        replacement = Crop.objects.create(
            project=self.project, name='Current general', crop_species=species,
        )
        response = self.client.post(f'/openfarmplanner/api/crops/{general.pk}/restore/', {
            'history_id': revision.pk,
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        general.refresh_from_db()
        self.assertIsNotNone(general.deleted_at)
        self.assertEqual(list(Crop.objects.filter(crop_species=species)), [replacement])

    def _identity_state(self):
        return {
            model.__name__: list(model._base_manager.order_by("pk").values())
            for model in (Crop, EntityRevision, PlantingPlan, Task, CropTimingWindow, SeedPackage)
        }

    def test_variety_undelete_conflict_is_atomic_with_and_without_supplier(self):
        from farm.history.records import _serialize_instance, record_entity_revision

        for supplier in (self.supplier, None):
            with self.subTest(supplier=supplier):
                name = f'Carrot {supplier.pk if supplier else "none"}'
                general = Crop.objects.create(project=self.project, name=name)
                old = Crop.objects.create(
                    project=self.project, name=name, variety="Nantes", supplier=supplier
                )
                plan = PlantingPlan.objects.create(
                    project=self.project, crop=old, bed=self.bed, planting_date=date(2026, 3, 1),
                )
                # The setup writes through the ORM instead of the history-aware plan API.
                plan_snapshot = _serialize_instance(plan)
                record_entity_revision(
                    project=self.project, entity_type='planting_plan', object_id=plan.pk,
                    action=EntityRevision.ACTION_CREATED, snapshot=plan_snapshot,
                )
                self.assertEqual(
                    self.client.delete(f"/openfarmplanner/api/crops/{general.pk}/").status_code, 204
                )
                self.assertEqual(_serialize_instance(plan), plan_snapshot)
                Crop.objects.create(
                    project=self.project, name=name, variety="Nantes", supplier=supplier
                )
                before = self._identity_state()
                response = self.client.post(f"/openfarmplanner/api/crops/{general.pk}/undelete/")
                self.assertEqual(response.status_code, 409, response.data)
                self.assertEqual(response.data["code"], "crop_variety_conflict")
                self.assertEqual(self._identity_state(), before)
                old.refresh_from_db()
                self.assertIsNotNone(old.deleted_at)

    def test_variety_revision_restore_conflict_preserves_current_state(self):
        old = Crop.objects.create(
            project=self.project, name="Beet", variety="Boro", supplier=self.supplier
        )
        revision = EntityRevision.objects.filter(entity_type="crop", object_id=old.pk).latest("pk")
        response = self.client.patch(
            f"/openfarmplanner/api/crops/{old.pk}/", {"variety": "Boltardy"}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.data)
        Crop.objects.create(
            project=self.project, name="Beet", variety="Boro", supplier=self.supplier
        )
        before = self._identity_state()
        response = self.client.post(
            f"/openfarmplanner/api/crops/{old.pk}/restore/",
            {"history_id": revision.pk},
            format="json",
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data["code"], "crop_variety_conflict")
        self.assertEqual(self._identity_state(), before)

    def test_general_rename_rejects_sibling_variety_conflict_atomically(self):
        general = Crop.objects.create(project=self.project, name="Source")
        sibling = Crop.objects.create(
            project=self.project, name="Source", variety="V", supplier=self.supplier
        )
        PlantingPlan.objects.create(
            project=self.project, crop=sibling, bed=self.bed, planting_date=date(2026, 3, 1),
        )
        Crop.objects.create(
            project=self.project, name="Target", variety="V", supplier=self.supplier
        )
        before = self._identity_state()
        response = self.client.patch(
            f"/openfarmplanner/api/crops/{general.pk}/", {"name": "Target"}, format="json"
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data["code"], "crop_variety_conflict")
        self.assertEqual(self._identity_state(), before)

    def test_variety_identity_controls_preserve_legacy_edits_and_project_scope(self):
        old = Crop.objects.create(project=self.project, name="Legacy", variety="V")
        Crop.objects.create(project=self.project, name="Legacy", variety="V")
        response = self.client.patch(
            f"/openfarmplanner/api/crops/{old.pk}/", {"notes": "Editable"}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.data)
        other = Project.objects.create(name="Isolated", slug="isolated-identities")
        Crop.objects.create(project=other, name="Control", variety="V")
        response = self.client.post(
            "/openfarmplanner/api/crops/", {"name": "Control", "variety": "V"}, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        response = self.client.post(
            "/openfarmplanner/api/crops/", {"name": "Control", "variety": "Other"}, format="json"
        )
        self.assertEqual(response.status_code, 201, response.data)
        response = self.client.post(
            "/openfarmplanner/api/crops/",
            {
                "name": "Control",
                "variety": "V",
                "supplier_name": self.supplier.name,
            },
            format="json",
        )
        self.assertEqual(response.status_code, 400, response.data)

    def test_delete_preview_reports_cascaded_varieties_and_planning_data(self):
        species = CropSpecies.objects.create(name='Daucus carota')
        general = Crop.objects.create(name='Karotte', variety='', project=self.project, crop_species=species)
        nantaise = Crop.objects.create(name='Karotte', variety='Nantaise 2', project=self.project, crop_species=species)
        milan = Crop.objects.create(name='Karotte', variety='Milan', project=self.project, crop_species=species)
        PlantingPlan.objects.create(project=self.project, crop=nantaise, bed=self.bed, planting_date=date(2026, 3, 1))
        PlantingPlan.objects.create(project=self.project, crop=milan, bed=self.bed, planting_date=date(2026, 3, 2))

        response = self.client.get(f'/openfarmplanner/api/crops/{general.id}/delete-preview/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(set(response.data['crop_ids']), {general.id, nantaise.id, milan.id})
        self.assertEqual(response.data['variety_count'], 2)
        self.assertEqual(
            [variety['name'] for variety in response.data['varieties']],
            ['Nantaise 2', 'Milan'],
        )
        self.assertEqual(response.data['planning_data_count'], 2)
        self.assertTrue(response.data['deletes_general_crop'])
        self.assertFalse(response.data['group_without_general'])

    def test_deleting_general_crop_cascades_to_its_varieties_and_undo_restores_all(self):
        species = CropSpecies.objects.create(name='Daucus carota')
        general = Crop.objects.create(name='Karotte', variety='', project=self.project, crop_species=species)
        nantaise = Crop.objects.create(name='Karotte', variety='Nantaise 2', project=self.project, crop_species=species)
        milan = Crop.objects.create(name='Karotte', variety='Milan', project=self.project, crop_species=species)

        response = self.client.delete(f'/openfarmplanner/api/crops/{general.id}/')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        for crop in (general, nantaise, milan):
            crop.refresh_from_db()
            self.assertIsNotNone(crop.deleted_at)
        self.assertEqual(Crop.objects.filter(crop_species=species).count(), 0)

        restore_response = self.client.post(f'/openfarmplanner/api/crops/{general.id}/undelete/')

        self.assertEqual(restore_response.status_code, status.HTTP_200_OK)
        for crop in (general, nantaise, milan):
            crop.refresh_from_db()
            self.assertIsNone(crop.deleted_at)
        self.assertEqual(Crop.objects.filter(crop_species=species).count(), 3)

    def test_deleting_variety_group_without_general_cascades_to_sibling_varieties(self):
        nantaise = Crop.objects.create(name='Karotte', variety='Nantaise 2', project=self.project)
        milan = Crop.objects.create(name='Karotte', variety='Milan', project=self.project)
        other = Crop.objects.create(name='Pastinake', variety='Halblange', project=self.project)

        response = self.client.delete(f'/openfarmplanner/api/crops/{nantaise.id}/')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        nantaise.refresh_from_db()
        milan.refresh_from_db()
        other.refresh_from_db()
        self.assertIsNotNone(nantaise.deleted_at)
        self.assertIsNotNone(milan.deleted_at)
        self.assertIsNone(other.deleted_at)

    def test_deleting_single_variety_with_general_keeps_sibling_varieties(self):
        species = CropSpecies.objects.create(name='Daucus carota')
        general = Crop.objects.create(name='Karotte', variety='', project=self.project, crop_species=species)
        nantaise = Crop.objects.create(name='Karotte', variety='Nantaise 2', project=self.project, crop_species=species)
        milan = Crop.objects.create(name='Karotte', variety='Milan', project=self.project, crop_species=species)

        response = self.client.delete(f'/openfarmplanner/api/crops/{nantaise.id}/')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        general.refresh_from_db()
        nantaise.refresh_from_db()
        milan.refresh_from_db()
        self.assertIsNone(general.deleted_at)
        self.assertIsNotNone(nantaise.deleted_at)
        self.assertIsNone(milan.deleted_at)

    def test_creating_linked_variety_copies_species_fields_only_by_default(self):
        species = CropSpecies.objects.create(name='Solanum lycopersicum')

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Tomato',
                'variety': 'Matina',
                'crop_species': species.id,
                'growth_duration_days': 65,
                'harvest_method': 'per_sqm',
                'expected_yield': '2.50',
                'row_spacing_cm': 50,
                'seed_rate_direct_value': 12,
                'seed_rate_direct_unit': 'seeds_per_lfm',
                'crop_family': 'Solanaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 4,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general = Crop.objects.get(
            project=self.project,
            crop_species=species,
            variety_normalized__isnull=True,
        )
        self.assertIsNone(general.growth_duration_days)
        self.assertEqual(general.harvest_method, '')
        self.assertIsNone(general.expected_yield)
        self.assertIsNone(general.row_spacing_m)
        self.assertIsNone(general.seed_rate_direct_value)
        self.assertIsNone(general.seed_rate_direct_unit)
        self.assertEqual(general.crop_family_id, 'Solanaceae')
        self.assertEqual(general.nutrient_demand, 'high')
        self.assertEqual(general.rotation_break_years, 4)

    def test_creating_linked_variety_can_fill_empty_general_crop_fields(self):
        species = CropSpecies.objects.create(name='Solanum lycopersicum')

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Tomato',
                'variety': 'Matina',
                'crop_species': species.id,
                'growth_duration_days': 65,
                'harvest_method': 'per_sqm',
                'expected_yield': '2.50',
                'row_spacing_cm': 50,
                'seed_rate_direct_value': 12,
                'seed_rate_direct_unit': 'seeds_per_lfm',
                'crop_family': 'Solanaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 4,
                'copy_values_to_crop': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general = Crop.objects.get(
            project=self.project,
            crop_species=species,
            variety_normalized__isnull=True,
        )
        self.assertEqual(general.growth_duration_days, 65)
        self.assertEqual(general.harvest_method, 'per_sqm')
        self.assertEqual(general.expected_yield, Decimal('2.50'))
        self.assertEqual(general.row_spacing_m, 0.5)
        self.assertEqual(general.seed_rate_direct_value, 12)
        self.assertEqual(general.seed_rate_direct_unit, 'seeds_per_lfm')
        self.assertEqual(general.crop_family_id, 'Solanaceae')
        self.assertEqual(general.nutrient_demand, 'high')
        self.assertEqual(general.rotation_break_years, 4)
        # The values landed on the Kultur, not on the Sorte: the Sorte keeps
        # none of the three species-invariant fields itself.
        variety = Crop.objects.get(id=response.data['id'])
        self.assertIsNone(variety.crop_family_id)
        self.assertEqual(variety.nutrient_demand, '')
        self.assertIsNone(variety.rotation_break_years)

    def test_copying_variety_values_never_overwrites_general_crop_fields(self):
        species = CropSpecies.objects.create(name='Solanum lycopersicum')
        general = Crop.objects.create(
            name='Tomato',
            variety='',
            project=self.project,
            crop_species=species,
            growth_duration_days=80,
            crop_family_id='Solanaceae',
            rotation_break_years=6,
        )

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Tomato',
                'variety': 'Matina',
                'crop_species': species.id,
                'growth_duration_days': 65,
                'nutrient_demand': 'high',
                'copy_values_to_crop': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        general.refresh_from_db()
        # The Kultur keeps every value it already had; only its gaps are filled.
        self.assertEqual(general.growth_duration_days, 80)
        self.assertEqual(general.crop_family_id, 'Solanaceae')
        self.assertEqual(general.nutrient_demand, 'high')
        self.assertEqual(general.rotation_break_years, 6)
        variety = Crop.objects.get(id=response.data['id'])
        self.assertIsNone(variety.crop_family_id)
        self.assertEqual(variety.nutrient_demand, '')
        self.assertIsNone(variety.rotation_break_years)

    def test_creating_variety_rejects_invariant_values_the_general_crop_contradicts(self):
        """A Sorte value that the Kultur already contradicts is rejected, not
        silently dropped: the caller has to change it on the Kultur."""
        species = CropSpecies.objects.create(name='Solanum lycopersicum')
        general = Crop.objects.create(
            name='Tomato',
            variety='',
            project=self.project,
            crop_species=species,
            crop_family_id='Solanaceae',
            rotation_break_years=6,
        )

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Tomato',
                'variety': 'Matina',
                'crop_species': species.id,
                'crop_family': 'Fabaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 4,
                'copy_values_to_crop': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('crop_family', response.data)
        self.assertIn('rotation_break_years', response.data)
        # The gap-filling value alone is not an error; the request still fails.
        self.assertNotIn('nutrient_demand', response.data)
        general.refresh_from_db()
        self.assertEqual(general.crop_family_id, 'Solanaceae')
        self.assertEqual(general.nutrient_demand, '')
        self.assertEqual(general.rotation_break_years, 6)
        self.assertFalse(Crop.objects.filter(project=self.project, variety='Matina').exists())

    def test_creating_first_variety_skips_auto_general_when_name_taken_by_other_species(self):
        tomato_species = CropSpecies.objects.create(name='Solanum lycopersicum')
        pepper_species = CropSpecies.objects.create(name='Capsicum annuum')
        Crop.objects.create(name='Tomate', variety='', project=self.project, crop_species=None)

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Tomate',
                'variety': 'San Marzano',
                'crop_species': tomato_species.id,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(
            Crop.objects.filter(
                project=self.project,
                crop_species=tomato_species,
                variety_normalized__isnull=True,
            ).exists()
        )
        # Sanity check: a differently-named variety for an unrelated species
        # still gets its own auto-created general crop as usual.
        other_response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Paprika',
                'variety': 'Sweet',
                'crop_species': pepper_species.id,
            },
            format='json',
        )
        self.assertEqual(other_response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(
            Crop.objects.filter(
                project=self.project,
                crop_species=pepper_species,
                variety_normalized__isnull=True,
            ).exists()
        )

    def test_creating_first_variety_attributes_actor_to_auto_created_general_crop(self):
        species = CropSpecies.objects.create(name='Solanum lycopersicum')

        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {'name': 'Tomato', 'variety': 'Matina', 'crop_species': species.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        general = Crop.objects.get(
            project=self.project,
            crop_species=species,
            variety_normalized__isnull=True,
        )
        revision = (
            EntityRevision.objects
            .filter(project=self.project, entity_type='crop', object_id=general.id)
            .order_by('-id')
            .first()
        )
        self.assertIsNotNone(revision)
        self.assertTrue(revision.user_name)

    def test_updating_linked_variety_copies_species_fields_only(self):
        species = CropSpecies.objects.create(name='Solanum lycopersicum')
        general = Crop.objects.create(
            name='Tomato',
            variety='',
            project=self.project,
            crop_species=species,
        )
        variety = Crop.objects.create(
            name='Tomato',
            variety='Matina',
            project=self.project,
            crop_species=species,
            growth_duration_days=45,
            harvest_duration_days=7,
        )
        plan = PlantingPlan.objects.create(
            project=self.project, crop=variety, bed=self.bed, planting_date=date(2026, 3, 1),
        )
        earlier_harvest = plan.harvest_date

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{variety.id}/',
            {
                'growth_duration_days': 65,
                'crop_family': 'Solanaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 4,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        general.refresh_from_db()
        self.assertIsNone(general.growth_duration_days)
        self.assertEqual(general.crop_family_id, 'Solanaceae')
        self.assertEqual(general.nutrient_demand, 'high')
        self.assertEqual(general.rotation_break_years, 4)
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, earlier_harvest + timedelta(days=20))
        project_revisions = EntityRevision.objects.filter(project=self.project)
        plan_revision = project_revisions.get(entity_type='planting_plan', object_id=plan.pk)
        self.assertTrue(plan_revision.snapshot['_project_version_internal'])
        self.assertEqual(plan_revision.snapshot['harvest_date'], plan.harvest_date.isoformat())
        final_revision = project_revisions.latest('pk')
        self.assertEqual(final_revision.entity_type, 'crop')
        self.assertEqual(final_revision.object_id, variety.pk)
        self.assertLess(plan_revision.pk, final_revision.pk)

    def test_linked_variety_revision_uses_the_locked_crop_as_its_before_image(self):
        species = CropSpecies.objects.create(name='History before image species')
        Crop.objects.create(name='Tomato', crop_species=species, project=self.project)
        stale_variety = Crop.objects.create(
            name='Tomato', variety='Matina', crop_species=species, project=self.project,
            cultivation_types=['pre_cultivation'], cultivation_type='pre_cultivation',
        )
        serializer = CropSerializer(
            stale_variety, data={'nutrient_demand': 'high'}, partial=True,
            context={'project': self.project},
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        response = self.client.patch(f'/openfarmplanner/api/crops/{stale_variety.pk}/', {
            'notes': 'Notes saved by another edit',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        serializer.save()
        revision = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id=stale_variety.pk,
        ).latest('pk')
        self.assertEqual(revision.snapshot['notes'], 'Notes saved by another edit')
        self.assertEqual(revision.changed_fields, ['nutrient_demand'])

    def test_crop_create_allows_same_name_with_different_variety(self):
        data = {
            'name': self.crop.name,
            'variety': 'Different Variety',
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)

    def test_crop_create_allows_new_variety_for_existing_general_crop(self):
        Crop.objects.create(
            name='Bean',
            variety='',
            project=self.project,
        )
        data = {
            'name': 'Bean',
            'variety': 'Faraday',
            'project': self.project.id,
        }

        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['name'], 'Bean')
        self.assertEqual(response.data['variety'], 'Faraday')

    def test_crop_create_rejects_duplicate_general_name_with_conflict_code(self):
        existing = Crop.objects.create(
            name='General Duplicate Crop',
            variety='',
            project=self.project,
        )
        data = {
            'name': f"  {existing.name.upper()}  ",
            'variety': '',
            'project': self.project.id,
        }

        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'crop_name_conflict')

    def test_crop_create_aggregates_name_conflict_with_other_validation_errors(self):
        existing = Crop.objects.create(
            name='General Duplicate Crop',
            variety='',
            project=self.project,
        )
        data = {
            'name': existing.name,
            'variety': '',
            'project': self.project.id,
            'cultivation_types': ['not_a_real_type'],
        }

        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('name', response.data)
        self.assertIn('cultivation_types', response.data)

    def test_crop_create_and_update_general_data_with_null_variety(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'General Tomato',
                'variety': None,
                'crop_family': 'Solanaceae',
                'growth_duration_days': 80,
                'row_spacing_cm': 60,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['variety'], '')

        update_response = self.client.patch(
            f'/openfarmplanner/api/crops/{response.data["id"]}/',
            {'variety': None, 'growth_duration_days': 90, 'notes': 'General baseline'},
            format='json',
        )

        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertEqual(update_response.data['variety'], '')
        self.assertEqual(update_response.data['growth_duration_days'], 90)
        self.assertEqual(update_response.data['notes'], 'General baseline')

    def test_seed_rate_constraints_endpoint_returns_backend_owned_unit_rules(self):
        response = self.client.get('/openfarmplanner/api/crops/seed-rate-constraints/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response.data['units']['seeds_per_plant'],
            {'value_type': 'integer', 'step': 1, 'minimum': 1},
        )
        self.assertEqual(response.data['units']['g_per_m2']['value_type'], 'number')

    def test_crop_create_rejects_fractional_seeds_per_plant_requirement(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Aubergine',
                'variety': '',
                'cultivation_types': ['pre_cultivation'],
                'seed_requirements': {
                    'pre_cultivation': {
                        'value': 1.1,
                        'unit': 'seeds_per_plant',
                    },
                },
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('seed_requirements', response.data)

    def test_crop_create_accepts_whole_number_seeds_per_plant_requirement(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Aubergine',
                'variety': '',
                'cultivation_types': ['pre_cultivation'],
                'seed_requirements': {
                    'pre_cultivation': {
                        'value': 1,
                        'unit': 'seeds_per_plant',
                    },
                },
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['seed_requirements']['pre_cultivation']['value'], 1.0)

    def test_crop_safety_margin_has_no_upper_limit_but_rejects_negative(self):
        payload = {'name': 'Safety Margin Crop', 'variety': ''}

        accepted = self.client.post(
            '/openfarmplanner/api/crops/',
            {**payload, 'sowing_calculation_safety_percent_direct': 150}, format='json',
        )
        self.assertEqual(accepted.status_code, status.HTTP_201_CREATED, accepted.data)
        self.assertEqual(accepted.data['sowing_calculation_safety_percent_direct'], 150.0)

        rejected = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Negative Margin Crop',
                'variety': '',
                'sowing_calculation_safety_percent': -1,
            },
            format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)

    def test_seed_requirement_safety_percent_has_no_upper_limit(self):
        def post(name: str, safety_percent: float):
            return self.client.post(
                '/openfarmplanner/api/crops/',
                {
                    'name': name,
                    'variety': '',
                    'cultivation_types': ['pre_cultivation'],
                    'seed_requirements': {
                        'pre_cultivation': {
                            'value': 1, 'unit': 'seeds_per_plant', 'safety_percent': safety_percent,
                        },
                    },
                },
                format='json',
            )

        self.assertEqual(post('Margin 150', 150).status_code, status.HTTP_201_CREATED)
        self.assertEqual(post('Margin -1', -1).status_code, status.HTTP_400_BAD_REQUEST)

    def test_crop_create_rejects_duplicate_name_and_variety(self):
        existing = Crop.objects.create(
            name='Duplicate Test Crop',
            variety='Nantaise',
            project=self.project,
        )
        data = {
            'name': existing.name,
            'variety': existing.variety,
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('name', response.data)

    def test_crop_create_rejects_duplicate_name_and_variety_case_and_whitespace_insensitive(self):
        existing = Crop.objects.create(
            name='Duplicate Whitespace Crop',
            variety='Nantaise',
            project=self.project,
        )
        data = {
            'name': f"  {existing.name.upper()}  ",
            'variety': f"  {existing.variety.upper()}  ",
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('name', response.data)

    def test_crop_duplicate_check_is_project_scoped_and_excludes_public_crops(self):
        Crop.objects.create(name='Tomate', variety='', project=self.project)
        other_project = Project.objects.create(name='Other Project', slug='other-project')
        Crop.objects.create(name='Paprika', variety='', project=other_project)
        PublicCrop.objects.create(name='Bohne', variety='Neckargold', status='published')

        matching_response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': ' tomate ', 'variety': ''},
        )
        other_project_response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': 'Paprika', 'variety': ''},
        )
        public_response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': 'Bohne', 'variety': 'Neckargold'},
        )

        self.assertEqual(matching_response.status_code, status.HTTP_200_OK)
        self.assertTrue(matching_response.data['exists'])
        self.assertTrue(matching_response.data['name_exists'])
        self.assertFalse(other_project_response.data['exists'])
        self.assertFalse(other_project_response.data['name_exists'])
        self.assertFalse(public_response.data['exists'])
        self.assertFalse(public_response.data['name_exists'])

    def test_crop_duplicate_check_supports_general_data_without_variety(self):
        Crop.objects.create(name='General Bean', variety='', project=self.project)

        response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': ' general bean ', 'variety': ''},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['exists'])

    def test_crop_duplicate_check_name_exists_ignores_variety_only_matches(self):
        Crop.objects.create(name='Karotte', variety='Nantaise 2', project=self.project)
        Crop.objects.create(name='Karotte', variety='Milan', project=self.project)

        response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': 'Karotte', 'variety': ''},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['exists'])
        self.assertFalse(response.data['name_exists'])

    def test_crop_duplicate_check_ignores_invalid_exclusion_id(self):
        Crop.objects.create(name='Tomate', variety='', project=self.project)

        response = self.client.get(
            '/openfarmplanner/api/crops/duplicate-check/',
            {'name': 'Tomate', 'variety': '', 'exclude_id': 'not-an-integer'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['exists'])
        self.assertTrue(response.data['name_exists'])

    def test_public_crop_match_returns_exact_normalized_match(self):
        PublicCrop.objects.create(name='Tomate', variety='Roma', status='published')

        response = self.client.get(
            '/openfarmplanner/api/public-crops/match/',
            {'name': ' tomate ', 'variety': 'ROMA'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(response.data['exists'])
        self.assertEqual(response.data['crop']['name'], 'Tomate')

    def test_link_public_crop_updates_private_reference_without_creating_public_entry(self):
        species = CropSpecies.objects.get(name_normalized='tomate')
        public_crop = PublicCrop.objects.create(
            name='Tomate',
            variety='Roma',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            version=4,
        )
        private_crop = Crop.objects.create(
            name='Paradeiser',
            variety='Roma',
            growth_duration_days=88,
            project=self.project,
        )
        public_count_before = PublicCrop.objects.count()

        response = self.client.post(
            f'/openfarmplanner/api/crops/{private_crop.id}/link-public-crop/',
            {'public_crop_id': public_crop.id},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        private_crop.refresh_from_db()
        self.assertEqual(PublicCrop.objects.count(), public_count_before)
        self.assertEqual(private_crop.source_public_crop_id, public_crop.id)
        # Content diverges (name, missing growth_duration_days), so this must
        # not be recorded as already synced to version 4 — that would hide
        # the divergence from has_pending_public_crop_update() and leave only
        # a push action that can never succeed for an entry this user doesn't
        # own. See link_project_crop_to_public_reference().
        self.assertIsNone(private_crop.source_public_version)
        self.assertEqual(private_crop.crop_species_id, species.id)
        self.assertEqual(private_crop.name, 'Paradeiser')
        self.assertTrue(private_crop.is_modified_from_source)

    def test_crop_create_with_all_fields(self):
        """Test creating crop with all manual planning fields"""
        data = {
            'name': 'Comprehensive Crop',
            'variety': 'Special Edition',
            'notes': 'Test notes',
            'crop_family': 'Solanaceae',
            'nutrient_demand': 'high',
            'rotation_break_years': 3,
            'cultivation_type': 'pre_cultivation',
            'growth_duration_days': 8,
            'harvest_duration_days': 3,
            'propagation_duration_days': 4,
            'harvest_method': 'per_plant',
            'expected_yield': 500.0,
            'distance_within_row_cm': 40.0,
            'row_spacing_cm': 60.0,
            'sowing_depth_cm': 1.5,
            'thousand_kernel_weight_g': 472.02,
            'display_color': '#FF5733',
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['name'], 'Comprehensive Crop')
        self.assertEqual(response.data['crop_family'], 'Solanaceae')
        self.assertEqual(response.data['nutrient_demand'], 'high')
        self.assertEqual(response.data['rotation_break_years'], 3)
        self.assertEqual(response.data['thousand_kernel_weight_g'], 472.02)
        self.assertEqual(response.data['display_color'], '#FF5733')

    def test_crop_create_without_durations(self):
        """Test that creating crop without durations is allowed"""
        data = {
            'name': 'Crop Without Durations',
            'variety': 'Optional Timing',
            'supplier_name': self.supplier.name,
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertIsNone(response.data['growth_duration_days'])
        self.assertIsNone(response.data['harvest_duration_days'])
        self.assertIsNone(response.data['rotation_break_years'])

    def test_crop_create_rejects_negative_rotation_break_years(self):
        """Test that a negative rotation break in years is rejected by the API"""
        data = {
            'name': 'Crop With Bad Rotation Break',
            'rotation_break_years': -2,
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('rotation_break_years', response.data)

    def test_crop_create_invalid_display_color(self):
        """Test that invalid display color format is rejected"""
        data = {
            'name': 'Test Crop',
            'growth_duration_days': 6,
            'harvest_duration_days': 2,
            'harvest_method': 'per_plant',
            'display_color': 'invalid',  # Not hex format
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('display_color', response.data)

    def test_crop_update(self):
        """Test updating a crop"""
        data = {
            'name': 'Updated Crop',
            'growth_duration_days': 8,
            'harvest_duration_days': 3,
            'harvest_method': 'per_plant',
            'crop_family': 'Fabaceae',
            'nutrient_demand': 'medium',
            'project': self.project.id,
        }
        response = self.client.put(f'/openfarmplanner/api/crops/{self.crop.id}/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['name'], 'Updated Crop')
        self.assertEqual(response.data['crop_family'], 'Fabaceae')

    def test_crop_family_is_written_as_botanical_name_and_read_with_its_display_name(self):
        url = f'/openfarmplanner/api/crops/{self.crop.id}/?language=de'
        response = self.client.patch(url, {'crop_family': ' brassicaceae '}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['crop_family'], 'Brassicaceae')
        self.assertEqual(response.data['crop_family_display_name'], 'Kreuzblütler')
        self.assertEqual(response.data['effective_rotation_break_years'], 4)
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.crop_family_id, 'Brassicaceae')

        english = self.client.get(f'/openfarmplanner/api/crops/{self.crop.id}/?language=en')
        self.assertEqual(english.data['crop_family_display_name'], 'Cabbage family')

    def test_own_rotation_break_overrides_the_family_default(self):
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/',
            {'crop_family': 'Brassicaceae', 'rotation_break_years': 2},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['effective_rotation_break_years'], 2)

    def test_unknown_crop_family_is_rejected_with_a_clear_error(self):
        for value in ('Kreuzblütler', 'Notafamilyaceae'):
            response = self.client.patch(
                f'/openfarmplanner/api/crops/{self.crop.id}/', {'crop_family': value}, format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            message = str(response.data['crop_family'][0])
            self.assertIn(f'Unknown plant family "{value}"', message)
            self.assertIn('/api/plant-families/', message)

    def test_vascular_families_save_and_distinguish_unknown_from_explicit_zero_break(self):
        for family_key, locale, expected_label in (
            ('Aizoaceae', 'nl', 'IJskruidfamilie'),
            ('Portulacaceae', 'nl', 'Posteleinfamilie'),
            ('Rosaceae', 'de', 'Rosengewächse'),
            ('Polypodiaceae', 'de', 'Tüpfelfarngewächse'),
            ('Acanthaceae', 'nl', 'Acanthaceae'),
        ):
            with self.subTest(family=family_key, locale=locale):
                patch = self.client.patch(
                    f'/openfarmplanner/api/crops/{self.crop.id}/?language={locale}',
                    {'crop_family': family_key, 'rotation_break_years': None},
                    format='json',
                )
                self.assertEqual(patch.status_code, status.HTTP_200_OK, patch.data)
                self.assertEqual(patch.data['crop_family'], family_key)
                self.assertEqual(patch.data['crop_family_display_name'], expected_label)
                self.assertIsNone(patch.data['rotation_break_years'])
                self.assertIsNone(patch.data['effective_rotation_break_years'])

        # Explicit 0 stays 0 and explicit override stays intact on a family with unknown default.
        zero_resp = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/',
            {'crop_family': 'Aizoaceae', 'rotation_break_years': 0},
            format='json',
        )
        self.assertEqual(zero_resp.status_code, status.HTTP_200_OK, zero_resp.data)
        self.assertEqual(zero_resp.data['rotation_break_years'], 0)
        self.assertEqual(zero_resp.data['effective_rotation_break_years'], 0)

        override_resp = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/',
            {'crop_family': 'Aizoaceae', 'rotation_break_years': 3},
            format='json',
        )
        self.assertEqual(override_resp.status_code, status.HTTP_200_OK, override_resp.data)
        self.assertEqual(override_resp.data['rotation_break_years'], 3)
        self.assertEqual(override_resp.data['effective_rotation_break_years'], 3)

    def test_blank_crop_family_clears_the_reference(self):
        Crop.objects.filter(pk=self.crop.pk).update(crop_family_id='Apiaceae')
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/', {'crop_family': ''}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIsNone(response.data['crop_family'])
        self.assertIsNone(response.data['crop_family_display_name'])
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.crop_family_id)

    def test_plant_family_list_returns_localized_names_and_default_breaks(self):
        response = self.client.get('/openfarmplanner/api/plant-families/?language=de')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        families = {item['botanical_name']: item for item in response.data}
        self.assertEqual(len(families), 496)
        self.assertEqual(families['Brassicaceae']['display_name'], 'Kreuzblütler')
        self.assertEqual(families['Brassicaceae']['default_rotation_break_years'], 4)
        self.assertTrue(families['Brassicaceae']['is_common'])
        self.assertEqual(families['Brassicaceae']['translations']['en'], 'Cabbage family')
        self.assertIsNone(families['Poaceae']['default_rotation_break_years'])
        self.assertEqual(
            families['Caprifoliaceae']['display_name'], 'Geißblattgewächse (Feldsalat)',
        )
        self.assertEqual(families['Aizoaceae']['display_name'], 'Mittagsblumengewächse')
        self.assertIsNone(families['Aizoaceae']['default_rotation_break_years'])
        self.assertTrue(families['Aizoaceae']['is_common'])
        self.assertEqual(families['Acanthaceae']['display_name'], 'Acanthaceae')
        self.assertFalse(families['Acanthaceae']['is_common'])

    def test_plant_family_list_query_count_does_not_scale_with_family_count(self):
        with CaptureQueriesContext(connection) as first_queries:
            first = self.client.get('/openfarmplanner/api/plant-families/')
        PlantFamily.objects.create(botanical_name='Testoneaceae')
        PlantFamily.objects.create(botanical_name='Testtwoaceae')
        with CaptureQueriesContext(connection) as second_queries:
            second = self.client.get('/openfarmplanner/api/plant-families/')
        self.assertEqual(len(second.data), len(first.data) + 2)
        # Families plus one prefetch for their translations, whatever the count.
        for queries in (first_queries, second_queries):
            family_queries = [q for q in queries if 'crops_plantfamily' in q['sql']]
            self.assertEqual(len(family_queries), 2)

    def test_plant_family_list_is_read_only(self):
        response = self.client.post(
            '/openfarmplanner/api/plant-families/',
            {'botanical_name': 'Testoneaceae'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

    def test_crop_update_persists_thousand_kernel_weight_on_crop(self):
        data = {
            'name': self.crop.name,
            'variety': self.crop.variety,
            'growth_duration_days': self.crop.growth_duration_days,
            'harvest_duration_days': self.crop.harvest_duration_days,
            'harvest_method': self.crop.harvest_method,
            'thousand_kernel_weight_g': 4.2,
            'project': self.project.id,
        }
        response = self.client.put(f'/openfarmplanner/api/crops/{self.crop.id}/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['thousand_kernel_weight_g'], 4.2)
        self.crop.refresh_from_db()
        self.assertEqual(float(self.crop.thousand_kernel_weight_g), 4.2)

    def test_conflicting_variety_rename_is_atomic_for_both_group_types_and_methods(self):
        for index, (linked, method) in enumerate([(False, 'patch'), (False, 'put'), (True, 'patch'), (True, 'put')]):
            with self.subTest(linked=linked, method=method):
                species = CropSpecies.objects.create(name=f'Rename conflict species {index}') if linked else None
                name = f'Source crop {index}'
                Crop.objects.create(project=self.project, name=name, crop_species=species)
                variety = Crop.objects.create(project=self.project, name=name, variety='Source variety', crop_species=species)
                Crop.objects.create(project=self.project, name=name, variety='Sibling variety', crop_species=species)
                target = f'Existing crop {index}'
                Crop.objects.create(project=self.project, name=target)
                before = list(Crop.objects.order_by('id').values())
                revisions = EntityRevision.objects.count()

                response = getattr(self.client, method)(f'/openfarmplanner/api/crops/{variety.pk}/', {
                    'name': f'  {target.upper()}   ', 'variety': variety.variety,
                    'notes': 'This change must also roll back',
                    'growth_duration_days': 60, 'harvest_duration_days': 14,
                }, format='json')

                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'crop_name_conflict')
                self.assertEqual(list(Crop.objects.order_by('id').values()), before)
                self.assertEqual(EntityRevision.objects.count(), revisions)

    def test_general_name_database_conflict_rolls_back_the_whole_rename_cascade(self):
        from unittest.mock import patch

        variety = Crop.objects.create(project=self.project, name=self.crop.name, variety='Source variety')
        Crop.objects.create(project=self.project, name='Existing target')
        before = list(Crop.objects.order_by('id').values())
        revisions = EntityRevision.objects.count()
        with patch('farm.crops.views.crops.CropViewSet._validate_crop_group_rename'):
            response = self.client.patch(f'/openfarmplanner/api/crops/{variety.pk}/', {
                'name': 'Existing target', 'notes': 'Rejected update',
            }, format='json')
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'crop_name_conflict')
        self.assertEqual(list(Crop.objects.order_by('id').values()), before)
        self.assertEqual(EntityRevision.objects.count(), revisions)

    def test_named_postgresql_general_name_conflict_is_translated_after_rollback(self):
        from unittest.mock import patch

        from django.db import IntegrityError

        variety = Crop.objects.create(project=self.project, name=self.crop.name, variety='Source variety')
        before = list(Crop.objects.order_by('id').values())
        failure = IntegrityError('duplicate key value violates unique constraint "unique_general_crop_name_per_project"')
        with patch('farm.crops.views.crops.CropViewSet._rename_sibling_crops', side_effect=failure):
            response = self.client.patch(f'/openfarmplanner/api/crops/{variety.pk}/', {'name': 'New target'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'crop_name_conflict')
        self.assertEqual(list(Crop.objects.order_by('id').values()), before)

    def test_unrelated_database_errors_are_not_reported_as_name_conflicts(self):
        from unittest.mock import patch

        from django.db import IntegrityError

        before = list(Crop.objects.order_by('id').values())
        with patch('farm.crops.views.crops.CropViewSet._rename_sibling_crops', side_effect=IntegrityError('unrelated failure')):
            with self.assertRaisesRegex(IntegrityError, 'unrelated failure'):
                self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'name': 'New target'}, format='json')
        self.assertEqual(list(Crop.objects.order_by('id').values()), before)

    def test_variety_rename_ignores_general_crops_in_other_projects_and_trash(self):
        from django.utils import timezone

        other_project = Project.objects.create(name='Other rename project', slug='other-rename-project')
        target = 'Available target'
        other = Crop.objects.create(project=other_project, name=target)
        archived = Crop.all_objects.create(project=self.project, name=target, deleted_at=timezone.now())
        variety = Crop.objects.create(project=self.project, name=self.crop.name, variety='Source variety')
        response = self.client.patch(f'/openfarmplanner/api/crops/{variety.pk}/', {'name': target}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.crop.refresh_from_db()
        variety.refresh_from_db()
        other.refresh_from_db()
        archived.refresh_from_db()
        self.assertEqual((self.crop.name, variety.name), (target, target))
        self.assertIsNotNone(archived.deleted_at)
        self.assertEqual(other.project_id, other_project.pk)

    def test_crop_rename_cascades_to_sibling_varieties_grouped_by_name(self):
        """Renaming one row of a crop (grouped by name, no crop_species link)
        must rename its siblings too, so the variety stays in the same crop
        group instead of splitting off into what looks like a new crop."""
        variety_a = Crop.objects.create(
            name=self.crop.name, variety='Variety A', project=self.project,
        )
        variety_b = Crop.objects.create(
            name=self.crop.name, variety='Variety B', project=self.project,
        )
        unrelated = Crop.objects.create(
            name='Unrelated Crop', variety='', project=self.project,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{variety_a.id}/',
            {'name': 'Renamed Crop'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.crop.refresh_from_db()
        variety_b.refresh_from_db()
        unrelated.refresh_from_db()
        self.assertEqual(self.crop.name, 'Renamed Crop')
        self.assertEqual(variety_b.name, 'Renamed Crop')
        self.assertEqual(unrelated.name, 'Unrelated Crop')

    def test_crop_rename_cascades_to_siblings_grouped_by_crop_species(self):
        """Renaming a general crop cascades to its linked varieties (with or without
        crop_species) while leaving unrelated groups untouched."""
        species = CropSpecies.objects.create(name='Rename Species Test')
        self.crop.crop_species = species
        self.crop.save(update_fields=['crop_species'])
        linked_variety = Crop.objects.create(
            name=self.crop.name, variety='Linked Variety', crop_species=species,
            project=self.project,
        )
        same_group_without_species = Crop.objects.create(
            name=self.crop.name, variety='Unlinked Same Name', project=self.project,
        )
        other_general = Crop.objects.create(
            name='Other Group', variety='', project=self.project,
        )
        other_variety = Crop.objects.create(
            name='Other Group', variety='Other Variety', project=self.project,
        )

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/',
            {'name': 'Renamed Species Crop'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        linked_variety.refresh_from_db()
        same_group_without_species.refresh_from_db()
        other_general.refresh_from_db()
        other_variety.refresh_from_db()
        self.assertEqual(linked_variety.name, 'Renamed Species Crop')
        self.assertEqual(same_group_without_species.name, 'Renamed Species Crop')
        self.assertEqual(other_general.name, 'Other Group')
        self.assertEqual(other_variety.name, 'Other Group')

    def test_crop_partial_update_persists_thousand_kernel_weight_on_crop(self):
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.crop.id}/',
            {'thousand_kernel_weight_g': 3.8},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['thousand_kernel_weight_g'], 3.8)
        self.crop.refresh_from_db()
        self.assertEqual(float(self.crop.thousand_kernel_weight_g), 3.8)

    def test_crop_update_with_seed_packages_payload_from_get(self):
        """PUT with seed package objects (including id/crop) should stay valid."""
        supplier = Supplier.objects.create(name='Seed Supplier', homepage_url='https://seed-supplier.example', project=self.project)
        crop = Crop.objects.create(
            name='Payload Crop',
            variety='Classic',
            supplier=supplier,
            growth_duration_days=10,
            harvest_duration_days=2,
            harvest_method='per_plant',
            project=self.project,
        )
        package = SeedPackage.objects.create(crop=crop, size_value='25.0', size_unit='g', project=self.project)

        payload = {
            'id': crop.id,
            'name': crop.name,
            'variety': crop.variety,
            'supplier_id': supplier.id,
            'growth_duration_days': crop.growth_duration_days,
            'harvest_duration_days': crop.harvest_duration_days,
            'harvest_method': crop.harvest_method,
            'project': self.project.id,
            'seed_packages': [
                {
                    'id': package.id,
                    'crop': crop.id,
                    'size_value': 25.0,
                    'size_unit': 'g',
                                    }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{crop.id}/', payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['seed_packages']), 1)
        self.assertEqual(response.data['seed_packages'][0]['size_unit'], 'g')
        self.assertEqual(float(response.data['seed_packages'][0]['size_value']), 25.0)
        self.assertEqual(SeedPackage.objects.get(crop=crop).project, self.project)

    def test_crop_update_creates_supplier_data_without_crop_in_payload(self):
        """Nested supplier rows should inherit the parent crop automatically."""
        supplier = Supplier.objects.create(name='Nested Supplier', homepage_url='https://nested-supplier.example', project=self.project)
        crop = Crop.objects.create(
            name='Nested Crop',
            variety='Create',
            growth_duration_days=10,
            harvest_duration_days=3,
            harvest_method='per_plant',
            project=self.project,
        )
        payload = {
            'id': crop.id,
            'name': crop.name,
            'variety': crop.variety,
            'growth_duration_days': crop.growth_duration_days,
            'harvest_duration_days': crop.harvest_duration_days,
            'harvest_method': crop.harvest_method,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'supplier_id': supplier.id,
                    'supplier_product_name': 'Nested product',
                    'packaging_sizes': [{'size_value': 50, 'size_unit': 'g'}],
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data['supplier_data']), 1)
        row = CropSupplierData.objects.get(crop=crop, supplier=supplier)
        self.assertEqual(row.supplier_product_name, 'Nested product')
        self.assertEqual(row.project_id, self.project.id)

    def test_crop_update_updates_existing_supplier_data_rows(self):
        """Rows with ids should update in place instead of being recreated."""
        supplier = Supplier.objects.create(name='Update Supplier', homepage_url='https://update-supplier.example', project=self.project)
        crop = Crop.objects.create(
            name='Nested Update',
            variety='Update',
            growth_duration_days=10,
            harvest_duration_days=3,
            harvest_method='per_plant',
            project=self.project,
        )
        existing = CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier,
            project=self.project,
            supplier_product_name='Before',
        )
        payload = {
            'id': crop.id,
            'name': crop.name,
            'variety': crop.variety,
            'growth_duration_days': crop.growth_duration_days,
            'harvest_duration_days': crop.harvest_duration_days,
            'harvest_method': crop.harvest_method,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'id': existing.id,
                    'supplier_id': supplier.id,
                    'supplier_product_name': 'After',
                    'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(CropSupplierData.objects.filter(crop=crop).count(), 1)
        existing.refresh_from_db()
        self.assertEqual(existing.supplier_product_name, 'After')
        self.assertEqual(existing.packaging_sizes, [{'size_value': 25, 'size_unit': 'g'}])

    def test_crop_update_changes_existing_supplier_data_supplier(self):
        """Changing the supplier on an existing supplier-data row should persist."""
        supplier_a = Supplier.objects.create(name='Lieferant2', homepage_url='https://supplier-a.example', project=self.project)
        supplier_b = Supplier.objects.create(name='Reinsaat', homepage_url='https://reinsaat.example', project=self.project)
        crop = Crop.objects.create(
            name='Supplier Switch',
            variety='A to B',
            growth_duration_days=10,
            harvest_duration_days=3,
            harvest_method='per_plant',
            project=self.project,
        )
        existing = CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier_a,
            project=self.project,
            supplier_product_name='Before',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}],
        )
        payload = {
            'id': crop.id,
            'name': crop.name,
            'variety': crop.variety,
            'growth_duration_days': crop.growth_duration_days,
            'harvest_duration_days': crop.harvest_duration_days,
            'harvest_method': crop.harvest_method,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'id': existing.id,
                    'supplier_id': supplier_b.id,
                    'supplier_product_name': 'After',
                    'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(CropSupplierData.objects.filter(crop=crop).count(), 1)
        existing.refresh_from_db()
        self.assertEqual(existing.supplier_id, supplier_b.id)
        self.assertEqual(existing.supplier_product_name, 'After')
        self.assertEqual(response.data['supplier_data'][0]['supplier']['name'], 'Reinsaat')

        payload['supplier_data_input'][0]['supplier_id'] = supplier_a.id
        payload['supplier_data_input'][0]['supplier_product_name'] = 'Back to A'

        response = self.client.put(f'/openfarmplanner/api/crops/{crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(CropSupplierData.objects.filter(crop=crop).count(), 1)
        existing.refresh_from_db()
        self.assertEqual(existing.supplier_id, supplier_a.id)
        self.assertEqual(existing.supplier_product_name, 'Back to A')
        self.assertEqual(response.data['supplier_data'][0]['supplier']['name'], 'Lieferant2')

    def test_crop_update_supplier_data_without_crop_field_regression(self):
        """Regression: nested supplier rows must not fail with crop required 400."""
        supplier = Supplier.objects.create(name='Regression Supplier', homepage_url='https://regression-supplier.example', project=self.project)
        payload = {
            'id': self.crop.id,
            'name': self.crop.name,
            'growth_duration_days': self.crop.growth_duration_days,
            'harvest_duration_days': self.crop.harvest_duration_days,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'supplier_id': supplier.id,
                    'supplier_product_name': 'Regression row',
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{self.crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertNotIn('crop', response.data)
        self.assertEqual(CropSupplierData.objects.filter(crop=self.crop, supplier=supplier).count(), 1)

    def test_independent_supplier_patch_preserves_crop_and_package_identity(self) -> None:
        supplier = Supplier.objects.create(name='Independent', project=self.project)
        row = CropSupplierData.objects.create(
            crop=self.crop, supplier=supplier, project=self.project,
        )
        package = SeedPackage.objects.create(
            crop=self.crop, project=self.project, size_value=25, size_unit='g',
        )
        original_name = self.crop.name
        response = self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {
            'supplier_data_input': [{
                'id': row.pk, 'supplier_id': supplier.pk, 'supplier_product_name': 'Updated',
                'seed_status': 'conventional', 'seed_exemption_status': 'approved',
                'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
            }],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.crop.refresh_from_db()
        row.refresh_from_db()
        self.assertEqual(self.crop.name, original_name)
        self.assertEqual(row.supplier_product_name, 'Updated')
        self.assertEqual(row.seed_status, 'conventional')
        self.assertTrue(SeedPackage.objects.filter(pk=package.pk, crop=self.crop).exists())
        self.assertEqual(float(row.packaging_sizes[0]['size_value']), 25)
        response = self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {
            'supplier_data_input': [],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(CropSupplierData.objects.filter(pk=row.pk).exists())

    def test_supplier_offer_crud_preserves_other_offers_packages_and_task_rules(self) -> None:
        first_supplier = Supplier.objects.create(name='First offer', project=self.project)
        second_supplier = Supplier.objects.create(name='Second offer', project=self.project)
        first = CropSupplierData.objects.create(
            project=self.project, crop=self.crop, supplier=first_supplier,
            packaging_sizes=[{'size_value': 25, 'size_unit': 'g'}],
        )
        second = CropSupplierData.objects.create(
            project=self.project, crop=self.crop, supplier=second_supplier,
            packaging_sizes=[{'size_value': 100, 'size_unit': 'seeds'}], notes='Keep offer notes',
        )
        package = SeedPackage.objects.create(
            project=self.project, crop=self.crop, size_value=25, size_unit='g',
        )
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        template = CropTaskTemplate.objects.create(
            project=self.project, crop=self.crop, title='Cover crop', reference_event='sowing',
            day_offset=-2, repeat_interval_days=7, repeat_until='count', repeat_count=3,
        )
        plan = PlantingPlan.objects.create(
            project=self.project, crop=self.crop, bed=self.bed, season=season,
            planting_date=date(2026, 5, 1), cultivation_type='direct_sowing',
        )
        generate_plan_tasks(plan)
        tasks = Task.objects.filter(planting_plan=plan).order_by('pk')
        snapshot = list(tasks.values_list('pk', 'due_date', 'calculated_due_date', 'status'))
        self.assertTrue(snapshot)
        original_name = self.crop.name
        url = f'/openfarmplanner/api/crops/{self.crop.pk}/'
        response = self.client.patch(url, {'supplier_data_input': [
            {'id': first.pk, 'supplier_id': first_supplier.pk, 'supplier_product_name': 'Edited'},
            {'id': second.pk, 'supplier_id': second_supplier.pk},
        ]}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        second.refresh_from_db()
        self.assertEqual(second.notes, 'Keep offer notes')
        self.assertEqual(second.packaging_sizes, [{'size_value': 100, 'size_unit': 'seeds'}])
        response = self.client.patch(url, {'supplier_data_input': [
            {'id': second.pk, 'supplier_id': second_supplier.pk},
        ]}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(CropSupplierData.objects.filter(pk=first.pk).exists())
        self.assertTrue(Supplier.objects.filter(pk=first_supplier.pk).exists())
        self.assertTrue(SeedPackage.objects.filter(pk=package.pk).exists())
        self.assertTrue(CropTaskTemplate.objects.filter(pk=template.pk).exists())
        self.assertEqual(
            list(tasks.values_list('pk', 'due_date', 'calculated_due_date', 'status')), snapshot,
        )
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.name, original_name)

    def test_crop_update_ignores_empty_supplier_data_rows(self):
        payload = {
            'id': self.crop.id,
            'name': self.crop.name,
            'growth_duration_days': self.crop.growth_duration_days,
            'harvest_duration_days': self.crop.harvest_duration_days,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'packaging_sizes': [],
                    'supplier_product_name': '',
                    'notes': '',
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{self.crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(CropSupplierData.objects.filter(crop=self.crop).count(), 0)

    def test_crop_update_rejects_supplier_data_without_supplier(self):
        payload = {
            'id': self.crop.id,
            'name': self.crop.name,
            'growth_duration_days': self.crop.growth_duration_days,
            'harvest_duration_days': self.crop.harvest_duration_days,
            'project': self.project.id,
            'supplier_data_input': [
                {
                    'supplier_product_name': 'Product without supplier',
                    'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
                }
            ],
        }

        response = self.client.put(f'/openfarmplanner/api/crops/{self.crop.id}/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('supplier_data_input', response.data)
        self.assertEqual(CropSupplierData.objects.filter(crop=self.crop).count(), 0)

    def test_seed_demand_uses_supplier_specific_packages_for_existing_crops(self):
        """Supplier-scoped package sizes should appear in seed demand for existing crops."""
        crop = Crop.objects.create(
            name='Legacy Bean',
            variety='Classic',
            growth_duration_days=70,
            harvest_duration_days=14,
            harvest_method='per_plant',
            seed_rate_value=5,
            seed_rate_unit='g_per_m2',
            project=self.project,
        )
        supplier = Supplier.objects.create(
            name='Bean Supplier',
            homepage_url='https://beans.example',
            project=self.project,
        )
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier,
            project=self.project,
            packaging_sizes=[{'size_value': 25.0, 'size_unit': 'g'}],
        )
        PlantingPlan.objects.create(
            crop=crop,
            bed=self.bed,
            planting_date=date(2025, 3, 1),
            area_usage_sqm=5,
            project=self.project,
        )

        response = self.client.get('/openfarmplanner/api/seed-demand/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = next(item for item in response.data['results'] if item['crop_name'] == 'Legacy Bean')
        self.assertEqual(row['seed_packages'], [{'size_value': 25.0, 'size_unit': 'g'}])
        self.assertEqual(row['package_suggestion']['pack_count'], 1)

    def test_crop_supplier_product_url_domain_mismatch_rejected(self):
        data = {
            'name': 'Crop with URL mismatch',
            'variety': 'X',
            'supplier_id': self.supplier.id,
            'supplier_product_url': 'https://other.example/product',
            'growth_duration_days': 8,
            'harvest_duration_days': 3,
            'harvest_method': 'per_plant',
            'project': self.project.id,
        }
        response = self.client.post('/openfarmplanner/api/crops/', data, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('supplier_product_url', response.data)


class CropWriteBoundaryTest(ProjectApiTestCase):
    """Direct API writes cannot set what the crop form never could (#1252)."""

    def test_unpublished_library_entries_read_as_nonexistent_source_links(self):
        for entry_status in (
            PublicCrop.STATUS_DRAFT, PublicCrop.STATUS_WITHDRAWN, PublicCrop.STATUS_REMOVED,
        ):
            with self.subTest(entry_status=entry_status):
                hidden = PublicCrop.objects.create(name='Hidden entry', status=entry_status)

                patched = self.client.patch(
                    f'/api/crops/{self.crop.id}/', {'source_public_crop': hidden.id},
                    format='json',
                )
                created = self.client.post(
                    '/api/crops/', {'name': 'Probe', 'source_public_crop': hidden.id},
                    format='json',
                )

                for response in (patched, created):
                    self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                    self.assertEqual(
                        response.data['field_errors']['source_public_crop'][0]['code'],
                        'does_not_exist',
                    )
                    self.assertNotIn('Hidden entry', str(response.data))
                self.crop.refresh_from_db()
                self.assertIsNone(self.crop.source_public_crop_id)
                self.assertFalse(Crop.all_objects.filter(name='Probe').exists())

    def test_published_entries_and_links_the_project_holds_stay_selectable(self):
        published = PublicCrop.objects.create(name='Tomato', status=PublicCrop.STATUS_PUBLISHED)
        withdrawn = PublicCrop.objects.create(name='Pepper', status=PublicCrop.STATUS_WITHDRAWN)
        Crop.objects.create(
            name='Pepper', variety='Linked', project=self.project, source_public_crop=withdrawn,
        )
        linked = Crop.objects.create(
            name='Chili', project=self.project, source_public_crop=withdrawn,
        )

        from_library = self.client.post(
            '/api/crops/', {'name': 'Tomato', 'source_public_crop': published.id}, format='json',
        )
        copied_link = self.client.post(
            '/api/crops/', {'name': 'Pepper', 'source_public_crop': withdrawn.id}, format='json',
        )
        kept_link = self.client.patch(
            f'/api/crops/{linked.id}/',
            {'source_public_crop': withdrawn.id, 'notes': 'kept'},
            format='json',
        )

        self.assertEqual(from_library.status_code, status.HTTP_201_CREATED, from_library.data)
        self.assertEqual(from_library.data['source_public_crop'], published.id)
        self.assertEqual(copied_link.status_code, status.HTTP_201_CREATED, copied_link.data)
        self.assertEqual(kept_link.status_code, status.HTTP_200_OK, kept_link.data)
        linked.refresh_from_db()
        self.assertEqual((linked.source_public_crop_id, linked.notes), (withdrawn.id, 'kept'))

    def test_another_projects_unpublished_link_is_not_selectable(self):
        other_project = Project.objects.create(name='Other', slug='other')
        draft = PublicCrop.objects.create(name='Their draft', status=PublicCrop.STATUS_DRAFT)
        Crop.objects.create(name='Theirs', project=other_project, source_public_crop=draft)

        response = self.client.patch(
            f'/api/crops/{self.crop.id}/', {'source_public_crop': draft.id}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.source_public_crop_id)

    def test_deleted_at_is_read_only(self):
        response = self.client.patch(
            f'/api/crops/{self.crop.id}/', {'deleted_at': '2026-01-01T00:00:00Z'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.deleted_at)

    def test_durations_beyond_ten_years_are_rejected(self):
        for field in (
            'growth_duration_days', 'growth_duration_pre_cultivation_days',
            'growth_duration_direct_sowing_days', 'harvest_duration_days',
            'propagation_duration_days',
        ):
            with self.subTest(field=field):
                before = getattr(self.crop, field)

                response = self.client.patch(
                    f'/api/crops/{self.crop.id}/', {field: 10**9}, format='json',
                )

                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(
                    response.data['field_errors'][field][0], {'code': 'max_value', 'limit': 3650},
                )
                self.crop.refresh_from_db()
                self.assertEqual(getattr(self.crop, field), before)

    def test_seed_package_size_must_be_positive(self):
        package = SeedPackage.objects.create(
            crop=self.crop, project=self.project, size_value=Decimal('10'),
        )

        for size in (0, -1):
            with self.subTest(size=size):
                created = self.client.post(
                    '/api/seed-packages/', {'crop': self.crop.id, 'size_value': size},
                    format='json',
                )
                patched = self.client.patch(
                    f'/api/seed-packages/{package.id}/', {'size_value': size}, format='json',
                )

                self.assertEqual(created.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(patched.status_code, status.HTTP_400_BAD_REQUEST)
                package.refresh_from_db()
                self.assertEqual(package.size_value, Decimal('10'))
                self.assertEqual(SeedPackage.objects.filter(crop=self.crop).count(), 1)

    def test_a_stored_seed_package_size_may_be_repeated(self):
        package = SeedPackage.objects.create(
            crop=self.crop, project=self.project, size_value=Decimal('10'),
        )
        SeedPackage.objects.filter(pk=package.pk).update(size_value=Decimal('0'))

        response = self.client.patch(
            f'/api/seed-packages/{package.id}/',
            {'size_value': '0', 'evidence_text': 'legacy row'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        package.refresh_from_db()
        self.assertEqual(package.evidence_text, 'legacy row')

    def test_a_stored_duration_beyond_the_limit_may_be_repeated(self):
        Crop.objects.filter(pk=self.crop.pk).update(growth_duration_pre_cultivation_days=4000)
        url = f'/api/crops/{self.crop.id}/'

        response = self.client.patch(
            url, {'growth_duration_days': 4000, 'notes': 'unchanged duration'}, format='json',
        )
        changed = self.client.patch(url, {'growth_duration_days': 4001}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(changed.status_code, status.HTTP_400_BAD_REQUEST)
        self.crop.refresh_from_db()
        self.assertEqual(
            (self.crop.notes, self.crop.growth_duration_days), ('unchanged duration', 4000),
        )


class CropLibraryMarkerDerivationTest(ProjectApiTestCase):
    """The server derives the library link markers of a crop write (#1252, O1).

    Coordinator decision 2026-12-24: the markers are read-only for clients and
    follow the sync-link comparison whenever ``source_public_crop`` is set or
    changed.
    """

    def setUp(self):
        super().setUp()
        self.entry = PublicCrop.objects.create(
            name='Tomato', status=PublicCrop.STATUS_PUBLISHED, growth_duration_days=60,
            cultivation_types=['pre_cultivation'], cultivation_type='pre_cultivation',
        )
        PublicCrop.objects.filter(pk=self.entry.pk).update(version=4)
        self.entry.refresh_from_db()
        self.client_markers = {
            'origin_type': 'manual', 'source_public_version': 99,
            'rejected_public_version': 98, 'is_modified_from_source': False,
        }

    def _markers(self, crop_id):
        crop = Crop.objects.get(pk=crop_id)
        return (
            crop.origin_type, crop.source_public_version,
            crop.is_modified_from_source, crop.rejected_public_version,
        )

    def test_an_edited_library_draft_is_created_as_modified_with_the_entry_baseline(self):
        response = self.client.post('/api/crops/', {
            'name': 'Tomato', 'source_public_crop': self.entry.id,
            'growth_duration_days': 75, **self.client_markers,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(self._markers(response.data['id']), (Crop.ORIGIN_IMPORTED, 4, True, None))

    def test_an_unchanged_library_draft_is_created_unmodified(self):
        response = self.client.post('/api/crops/', {
            'name': 'Tomato', 'source_public_crop': self.entry.id,
            'growth_duration_days': 60, **self.client_markers,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(
            self._markers(response.data['id']), (Crop.ORIGIN_IMPORTED, 4, False, None),
        )

    def test_client_markers_are_ignored_without_a_link_change(self):
        url = f'/api/crops/{self.crop.id}/'

        response = self.client.patch(
            url, self.client_markers | {'origin_type': 'imported'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._markers(self.crop.id), (Crop.ORIGIN_MANUAL, None, False, None))

    def test_relinking_to_an_equal_entry_is_not_modified(self):
        """A relink is not a local edit, even when values change with it (#1252, L1)."""
        other = PublicCrop.objects.create(
            name='Tomato', variety='Other', status=PublicCrop.STATUS_PUBLISHED,
            growth_duration_days=75, cultivation_types=['pre_cultivation'],
            cultivation_type='pre_cultivation',
        )
        linked = Crop.objects.create(
            project=self.project, name='Tomato', variety='Other', growth_duration_days=60,
            source_public_crop=self.entry, source_public_version=4,
            cultivation_types=['pre_cultivation'], cultivation_type='pre_cultivation',
        )

        response = self.client.patch(f'/api/crops/{linked.id}/', {
            'source_public_crop': other.id, 'growth_duration_days': 75,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            self._markers(linked.id), (Crop.ORIGIN_IMPORTED, other.version, False, None),
        )

    def test_linking_on_update_derives_and_unlinking_clears_the_baseline(self):
        url = f'/api/crops/{self.crop.id}/'

        linked = self.client.patch(url, {'source_public_crop': self.entry.id}, format='json')

        self.assertEqual(linked.status_code, status.HTTP_200_OK, linked.data)
        self.assertEqual(self._markers(self.crop.id), (Crop.ORIGIN_IMPORTED, 4, True, None))
        Crop.objects.filter(pk=self.crop.pk).update(rejected_public_version=5)
        unlinked = self.client.patch(url, {'source_public_crop': None}, format='json')
        self.assertEqual(unlinked.status_code, status.HTTP_200_OK, unlinked.data)
        self.assertEqual(self._markers(self.crop.id), (Crop.ORIGIN_IMPORTED, None, True, None))


class CropInheritanceApiTest(ProjectApiTestCase):
    """A Sorte's API row exposes its own values and the resolved effective ones."""

    def setUp(self):
        super().setUp()
        self.species = CropSpecies.objects.create(name='Daucus carota')
        self.general = Crop.objects.create(
            name='Karotte',
            variety='',
            project=self.project,
            crop_species=self.species,
            growth_duration_days=70,
            harvest_duration_days=21,
            row_spacing_m=0.3,
            distance_within_row_m=0.05,
            crop_family_id='Apiaceae',
            seed_rate_direct_value=2.0,
            seed_rate_direct_unit='g/m²',
        )
        self.sorte = Crop.objects.create(
            name='Karotte',
            variety='Nantaise',
            project=self.project,
            crop_species=self.species,
            growth_duration_days=65,
        )

    def test_variety_colors_resolve_parent_and_preserve_identical_override(self):
        url = '/openfarmplanner/api/crops/'
        varieties = [self.client.post(url, {
            'name': 'Karotte', 'variety': f'Variety {number}', 'crop_species': self.species.id,
        }, format='json') for number in range(10)]
        for response in varieties:
            self.assertEqual(response.status_code, 201, response.data)
            self.assertEqual(response.data['display_color'], '')
            self.assertEqual(response.data['effective_display_color'], self.general.display_color)
            self.assertIsNone(response.data['display_color_override'])
        explicit_id = varieties[0].data['id']
        explicit_url = f'{url}{explicit_id}/'
        legacy_url = f"{url}{varieties[1].data['id']}/"
        legacy = self.client.get(legacy_url).data
        response = self.client.put(legacy_url, {
            **{key: legacy[key] for key in ('name', 'variety', 'crop_species', 'display_color')},
            'notes': 'Edited by an older client',
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data['display_color_override'])
        # Legacy writes treat a hex value as explicit, even if it matches the parent.
        original_color = self.general.display_color
        response = self.client.patch(explicit_url, {'display_color': original_color}, format='json')
        self.assertEqual(response.data['display_color_override'], original_color)
        response = self.client.patch(f'{url}{self.general.id}/', {
            'display_color': '#486721', 'cultivation_types': ['direct_sowing'],
            'seed_rate_direct_unit': 'g_per_m2',
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['display_color'], '#486721')
        rows = {row['id']: row for row in self.client.get(url).data['results']}
        self.assertEqual(rows[explicit_id]['effective_display_color'], original_color)
        inherited_colors = {
            rows[row.data['id']]['effective_display_color'] for row in varieties[1:]
        }
        self.assertEqual(inherited_colors, {'#486721'})

        response = self.client.patch(explicit_url, {
            'display_color_override': 'invalid',
        }, format='json')
        self.assertEqual(response.status_code, 400)
        self.assertIn('display_color_override', response.data)
        response = self.client.patch(explicit_url, {
            'display_color': original_color, 'display_color_override': None,
        }, format='json')
        self.assertEqual(response.data['effective_display_color'], '#486721')
        self.assertIsNone(response.data['display_color_override'])

        species = CropSpecies.objects.create(name='Reparented color species')
        general = Crop.objects.create(
            project=self.project, crop_species=species,
            name='Other carrot', display_color='#aaccee',
        )
        response = self.client.patch(explicit_url, {'crop_species': species.id}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['general_crop'], general.id)
        self.assertEqual(response.data['effective_display_color'], '#aaccee')
        # Legacy missing-parent rows remain readable and resume inheritance when restored.
        other = Project.objects.create(name='Unaffiliated project', slug='isolated-color-project')
        Crop.objects.create(
            project=other, crop_species=species, name=general.name, display_color='#111111',
        )
        Crop.objects.filter(pk=general.pk).update(deleted_at=general.updated_at)
        self.assertEqual(self.client.get(explicit_url).data['effective_display_color'], '#3b82f6')
        Crop.all_objects.filter(pk=general.pk).update(deleted_at=None)
        self.assertEqual(self.client.get(explicit_url).data['effective_display_color'], '#aaccee')

    def test_bulk_color_reset_is_scoped_atomic_and_restorable(self):
        self.sorte.display_color = self.general.display_color
        self.sorte.save()
        other = Project.objects.create(name='Other project', slug='other-color-project')
        foreign = Crop.objects.create(
            project=other, name='Carrot', variety='Other', display_color='#123456',
        )
        url = '/openfarmplanner/api/crops/'
        selected = {'id': self.sorte.id, 'updated_at': self.sorte.updated_at.isoformat()}
        target = {'expected_project_id': self.project.id, 'crops': [selected]}
        for invalid in (foreign, self.general):
            response = self.client.post(f'{url}reset-colors/', {
                **target, 'crops': [selected, {
                    'id': invalid.id, 'updated_at': invalid.updated_at.isoformat(),
                }],
            }, format='json')
            self.assertEqual(response.status_code, 409, response.data)
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.display_color, self.general.display_color)

        response = self.client.post(f'{url}reset-colors/', target, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['updated_count'], 1)
        history = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id=self.sorte.id,
        )
        reset_revision = history.latest('id')
        self.assertEqual(reset_revision.snapshot['display_color'], '')
        self.assertIn('display_color', reset_revision.changed_fields)
        undo = {'expected_project_id': self.project.id, 'undo_token': response.data['undo_token']}
        wrong_project = self.client.post(f'{url}undo-color-reset/', {
            **undo, 'expected_project_id': other.id,
        }, format='json')
        self.assertEqual(wrong_project.status_code, 409)
        response = self.client.post(f'{url}undo-color-reset/', undo, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.display_color, self.general.display_color)
        response = self.client.post(f'{url}undo-color-reset/', undo, format='json')
        self.assertEqual(response.status_code, 409)
        restored = self.client.post(f'{url}{self.sorte.id}/restore/', {
            'history_id': reset_revision.id,
        }, format='json')
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertIsNone(restored.data['display_color_override'])
        self.assertEqual(restored.data['effective_display_color'], self.general.display_color)

    def test_bulk_color_reset_rejects_stale_confirmation_for_the_whole_selection(self):
        self.sorte.display_color = '#445566'
        self.sorte.save()
        other = Crop.objects.create(
            project=self.project, name=self.sorte.name, crop_species=self.species,
            variety='Second choice', display_color='#112233',
        )
        url = '/openfarmplanner/api/crops/'
        selected = [self.client.get(f'{url}{crop.pk}/').data for crop in (self.sorte, other)]
        response = self.client.patch(f'{url}{other.pk}/', {
            'display_color_override': '#772211',
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)

        response = self.client.post(f'{url}reset-colors/', {
            'expected_project_id': self.project.pk,
            'crops': [{'id': crop['id'], 'updated_at': crop['updated_at']} for crop in selected],
        }, format='json')

        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'crop_color_reset_conflict')
        self.sorte.refresh_from_db()
        other.refresh_from_db()
        self.assertEqual(self.sorte.display_color, '#445566')
        self.assertEqual(other.display_color, '#772211')

    def test_legacy_general_row_provides_color_and_cannot_be_reset(self):
        Crop.objects.filter(pk=self.general.pk).update(variety_normalized='')
        url = '/openfarmplanner/api/crops/'
        inheriting = self.client.get(f'{url}{self.sorte.pk}/').data
        self.assertEqual(inheriting['effective_display_color'], self.general.display_color)
        self.assertEqual(inheriting['general_crop'], self.general.pk)
        response = self.client.post(f'{url}reset-colors/', {
            'expected_project_id': self.project.pk,
            'crops': [{'id': self.general.pk, 'updated_at': self.general.updated_at.isoformat()}],
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(
            Crop.objects.get(pk=self.general.pk).display_color, self.general.display_color,
        )

    def test_seed_type_is_set_on_a_sorte_and_defaults_to_blank(self):
        url = f'/openfarmplanner/api/crops/{self.sorte.id}/'
        self.assertEqual(self.client.get(url).data['seed_type'], '')

        response = self.client.patch(url, {'seed_type': 'open_pollinated'}, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.seed_type, 'open_pollinated')

    def test_seed_type_is_rejected_on_a_general_kultur(self):
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.general.id}/',
            {'seed_type': 'f1_hybrid'},
            format='json',
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn('seed_type', response.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.seed_type, '')

    def test_seed_type_rejects_an_unknown_value(self):
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.sorte.id}/',
            {'seed_type': 'unknown'},
            format='json',
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn('seed_type', response.data)

    def test_seed_type_is_not_derived_from_the_variety_name(self):
        response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Karotte',
                'variety': 'Nerac F1',
                'crop_species': self.species.id,
                'growth_duration_days': 65,
                'harvest_duration_days': 14,
            },
            format='json',
        )

        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['seed_type'], '')

    def _row(self, crop: Crop) -> dict:
        response = self.client.get(f'/openfarmplanner/api/crops/{crop.id}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def test_sorte_exposes_raw_and_effective_values_per_field(self):
        row = self._row(self.sorte)
        self.assertEqual(row['general_crop'], self.general.id)
        # Raw own values stay untouched, so the client can still tell them apart.
        self.assertEqual(row['growth_duration_days'], 65)
        self.assertIsNone(row['harvest_duration_days'])
        self.assertEqual(row['effective_values']['growth_duration_days'], 65)
        self.assertEqual(row['effective_values']['harvest_duration_days'], 21)
        self.assertEqual(row['inherited_fields'].count('harvest_duration_days'), 1)
        self.assertNotIn('growth_duration_days', row['inherited_fields'])

    def test_effective_values_use_the_api_units_of_the_own_fields(self):
        row = self._row(self.sorte)
        self.assertIsNone(row['row_spacing_cm'])
        self.assertEqual(row['effective_values']['row_spacing_cm'], 30.0)
        self.assertIn('row_spacing_cm', row['inherited_fields'])
        # Units go through the same normalization as the own-value field.
        self.assertEqual(row['effective_values']['seed_rate_direct_unit'], 'g_per_m2')

    def test_plants_per_m2_is_computed_from_the_effective_spacing(self):
        """A Sorte with inherited spacing must report the same plants/m² the
        planting-plan side plans with — otherwise the grid shows a plant count
        it then refuses to let the user edit."""
        row = self._row(self.sorte)
        self.assertIsNone(row['row_spacing_cm'])
        # 30 cm x 5 cm -> 10000 / 150.
        self.assertEqual(float(row['plants_per_m2']), 66.67)

    def test_an_own_spacing_value_still_drives_plants_per_m2(self):
        self.sorte.row_spacing_m = 0.5
        self.sorte.save(update_fields=['row_spacing_m'])
        row = self._row(self.sorte)
        # 50 cm x the inherited 5 cm -> 10000 / 250.
        self.assertEqual(float(row['plants_per_m2']), 40.0)

    def test_general_kultur_has_no_inheritance_payload(self):
        row = self._row(self.general)
        self.assertIsNone(row['general_crop'])
        self.assertEqual(row['effective_values'], {})
        self.assertEqual(row['inherited_fields'], [])

    def test_sorte_without_species_inherits_from_general_crop_and_keeps_editable_taxonomy(self):
        general_free = Crop.objects.create(
            name='Mangold',
            variety='',
            project=self.project,
            growth_duration_days=55,
            harvest_duration_days=25,
            crop_family_id='Amaranthaceae',
            nutrient_demand='medium',
            rotation_break_years=3,
        )
        free_text = Crop.objects.create(
            name='Mangold',
            variety='Freitext',
            project=self.project,
            crop_family_id='Fabaceae',
            nutrient_demand='low',
        )
        row = self._row(free_text)
        self.assertEqual(row['general_crop'], general_free.pk)
        self.assertEqual(row['effective_values']['growth_duration_days'], 55)
        self.assertEqual(row['effective_values']['harvest_duration_days'], 25)
        self.assertEqual(row['effective_values']['rotation_break_years'], 3)
        self.assertIn('growth_duration_days', row['inherited_fields'])
        self.assertIn('rotation_break_years', row['inherited_fields'])
        # Without crop_species, crop_family and nutrient_demand stay own-winning and editable.
        self.assertEqual(row['effective_values']['crop_family'], 'Fabaceae')
        self.assertEqual(row['effective_values']['nutrient_demand'], 'low')
        self.assertNotIn('crop_family', row['inherited_fields'])
        self.assertNotIn('nutrient_demand', row['inherited_fields'])

        patch_response = self.client.patch(
            f'/openfarmplanner/api/crops/{free_text.pk}/',
            {'crop_family': 'Solanaceae', 'nutrient_demand': 'high', 'rotation_break_years': 5},
            format='json',
        )
        self.assertEqual(patch_response.status_code, status.HTTP_200_OK, patch_response.data)
        self.assertEqual(patch_response.data['crop_family'], 'Solanaceae')
        self.assertEqual(patch_response.data['nutrient_demand'], 'high')
        self.assertEqual(patch_response.data['rotation_break_years'], 5)
        self.assertEqual(patch_response.data['effective_values']['crop_family'], 'Solanaceae')
        self.assertEqual(patch_response.data['effective_values']['nutrient_demand'], 'high')
        self.assertEqual(patch_response.data['effective_values']['rotation_break_years'], 5)

    def test_clearing_an_own_value_falls_back_to_the_general_value(self):
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.sorte.id}/',
            {'growth_duration_days': None},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = self._row(self.sorte)
        self.assertIsNone(row['growth_duration_days'])
        self.assertEqual(row['effective_values']['growth_duration_days'], 70)
        self.assertIn('growth_duration_days', row['inherited_fields'])

    def test_clearing_durations_recalculates_the_dates_of_affected_plans(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.sorte.harvest_duration_days = 10
        self.sorte.save()
        # The fixture's raw seed-rate unit would be refused by the general row's write.
        self.general.seed_rate_direct_value = None
        self.general.seed_rate_direct_unit = None
        self.general.save()
        plan = PlantingPlan.objects.create(
            project=self.project, season=season, crop=self.sorte, bed=self.bed,
            planting_date=date(2027, 4, 1),
        )
        url = '/openfarmplanner/api/crops/'

        def plan_dates() -> tuple[date | None, date | None]:
            plan.refresh_from_db()
            return plan.harvest_date, plan.harvest_end_date

        self.assertEqual(plan_dates(), (date(2027, 6, 5), date(2027, 6, 15)))

        response = self.client.patch(f'{url}{self.sorte.id}/', {
            'growth_duration_days': None, 'harvest_duration_days': None,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(plan_dates(), (date(2027, 6, 10), date(2027, 7, 1)))

        response = self.client.patch(f'{url}{self.general.id}/', {
            'growth_duration_days': None, 'harvest_duration_days': None,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(plan_dates(), (None, None))

    def test_seed_requirements_put_preserves_explicit_inherited_default_and_unset_rotation(self):
        self.general.rotation_break_years = 4
        self.general.save(update_fields=['rotation_break_years'])
        family_default = Crop.objects.create(
            name='Synthetic default', project=self.project, crop_family_id='Brassicaceae',
            creation_origin=Crop.CREATION_FILE_IMPORT,
        )
        unset = Crop.objects.create(name='Synthetic unset', project=self.project)
        self.sorte.notes = 'Retain the variety notes'
        self.sorte.save(update_fields=['notes'])

        for crop, stored, effective in (
            (self.general, 4, 4), (self.sorte, None, 4),
            (family_default, None, 4), (unset, None, None), (self.general, 0, 0),
        ):
            with self.subTest(crop=crop.pk, stored=stored):
                seed_rates = {'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'}}
                direct_rate = {}
                if crop == self.general:
                    seed_rates['direct_sowing'] = {'value': 2, 'unit': 'g_per_m2'}
                    direct_rate = {'seed_rate_direct_value': 2, 'seed_rate_direct_unit': 'g_per_m2'}
                response = self.client.put(f'/openfarmplanner/api/crops/{crop.pk}/', {
                    'name': crop.name,
                    'variety': crop.variety,
                    'rotation_break_years': stored,
                    'cultivation_types': list(seed_rates),
                    'seed_rate_by_cultivation': seed_rates,
                    'sowing_calculation_safety_percent_pre_cultivation': 10,
                    'thousand_kernel_weight_g': 4.2,
                    **direct_rate,
                }, format='json')
                self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
                row = self._row(crop)
                self.assertEqual(row['rotation_break_years'], stored)
                self.assertEqual(row['effective_rotation_break_years'], effective)
                self.assertEqual(row['seed_rate_by_cultivation'], seed_rates)
                self.assertEqual(row['sowing_calculation_safety_percent_pre_cultivation'], 10)
                self.assertEqual(row['thousand_kernel_weight_g'], 4.2)
        self.assertIn('rotation_break_years', self._row(self.sorte)['inherited_fields'])
        self.assertEqual(self._row(self.sorte)['effective_rotation_break_years'], 0)
        self.assertEqual(self._row(self.sorte)['notes'], 'Retain the variety notes')
        family_default.refresh_from_db()
        self.assertEqual(family_default.creation_origin, Crop.CREATION_FILE_IMPORT)

    def test_invalid_rotation_on_seed_edit_is_rejected_without_writing(self):
        self.general.rotation_break_years = 4
        self.general.save(update_fields=['rotation_break_years'])
        for invalid in ('', 'invalid', 4.5, -1):
            with self.subTest(rotation=invalid):
                response = self.client.put(f'/openfarmplanner/api/crops/{self.sorte.pk}/', {
                    'name': self.sorte.name,
                    'variety': self.sorte.variety,
                    'rotation_break_years': invalid,
                    'cultivation_types': ['pre_cultivation'],
                    'seed_rate_by_cultivation': {
                        'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'},
                    },
                }, format='json')
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertIn('rotation_break_years', response.data)
        self.sorte.refresh_from_db()
        self.assertIsNone(self.sorte.seed_rate_pre_cultivation_value)
        self.assertIsNone(self.sorte.rotation_break_years)
        self.assertEqual(self._row(self.sorte)['effective_rotation_break_years'], 4)

    def test_species_invariant_fields_are_read_only_for_a_linked_sorte(self):
        """crop_family / nutrient_demand / rotation_break_years belong to the
        Kultur, so an attempted Sorte override is rejected explicitly."""
        self.general.nutrient_demand = 'medium'
        self.general.rotation_break_years = 3
        self.general.save(update_fields=['nutrient_demand', 'rotation_break_years'])

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.sorte.id}/',
            {'crop_family': 'Poaceae', 'nutrient_demand': 'high', 'rotation_break_years': 9},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'validation_error')
        for field in ('crop_family', 'nutrient_demand', 'rotation_break_years'):
            self.assertIn(field, response.data)
            self.assertIn('general crop', str(response.data[field][0]))
            self.assertEqual(
                response.data['field_errors'][field],
                [{'code': 'species_invariant_conflict'}],
            )
            self.assertIn(f'{field}:species_invariant_conflict', response['X-Save-Validation'])

        self.general.refresh_from_db()
        self.assertEqual(self.general.crop_family_id, 'Apiaceae')
        self.assertEqual(self.general.nutrient_demand, 'medium')
        self.assertEqual(self.general.rotation_break_years, 3)

        self.sorte.refresh_from_db()
        self.assertIsNone(self.sorte.crop_family_id)
        self.assertEqual(self.sorte.nutrient_demand, '')
        self.assertIsNone(self.sorte.rotation_break_years)

        row = self._row(self.sorte)
        self.assertEqual(row['effective_values']['crop_family'], 'Apiaceae')
        self.assertEqual(row['effective_values']['nutrient_demand'], 'medium')
        self.assertEqual(row['effective_values']['rotation_break_years'], 3)
        for field in ('crop_family', 'nutrient_demand', 'rotation_break_years'):
            self.assertIn(field, row['inherited_fields'])

    def test_linking_free_text_variety_conflict_code_preserves_general_crop(self):
        """Linking a free-text Sorte rejects contradicting species-invariant values with a code,
        succeeds once those fields are left empty, and promotes only into empty general fields."""
        self.general.nutrient_demand = 'medium'
        self.general.rotation_break_years = 3
        self.general.save(update_fields=['nutrient_demand', 'rotation_break_years'])

        free_text = Crop.objects.create(
            name='Karotte',
            variety='Freitext-Sorte',
            project=self.project,
            crop_family_id='Poaceae',
            nutrient_demand='high',
            rotation_break_years=6,
        )

        rejected = self.client.put(
            f'/openfarmplanner/api/crops/{free_text.id}/',
            {
                'name': 'Karotte',
                'variety': 'Freitext-Sorte',
                'crop_species': self.species.id,
                'crop_family': 'Poaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 6,
            },
            format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(rejected.data['code'], 'validation_error')
        for field in ('crop_family', 'nutrient_demand', 'rotation_break_years'):
            self.assertEqual(
                rejected.data['field_errors'][field],
                [{'code': 'species_invariant_conflict'}],
            )
            self.assertIn(f'{field}:species_invariant_conflict', rejected['X-Save-Validation'])

        self.general.refresh_from_db()
        self.assertEqual(self.general.crop_family_id, 'Apiaceae')
        self.assertEqual(self.general.nutrient_demand, 'medium')
        self.assertEqual(self.general.rotation_break_years, 3)

        linked = self.client.put(
            f'/openfarmplanner/api/crops/{free_text.id}/',
            {
                'name': 'Karotte',
                'variety': 'Freitext-Sorte',
                'crop_species': self.species.id,
                'crop_family': None,
                'nutrient_demand': '',
                'rotation_break_years': None,
            },
            format='json',
        )
        self.assertEqual(linked.status_code, status.HTTP_200_OK, linked.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.crop_family_id, 'Apiaceae')
        self.assertEqual(self.general.nutrient_demand, 'medium')
        self.assertEqual(self.general.rotation_break_years, 3)
        self.assertEqual(linked.data['effective_values']['crop_family'], 'Apiaceae')
        self.assertEqual(linked.data['effective_values']['nutrient_demand'], 'medium')
        self.assertEqual(linked.data['effective_values']['rotation_break_years'], 3)

    def test_linking_free_text_variety_promotes_values_when_general_crop_empty(self):
        species = CropSpecies.objects.create(name='Beta vulgaris')
        general = Crop.objects.create(
            name='Rote Bete', variety='', project=self.project, crop_species=species,
        )
        free_text = Crop.objects.create(
            name='Rote Bete',
            variety='Rote Kugel',
            project=self.project,
            crop_family_id='Apiaceae',
            nutrient_demand='high',
            rotation_break_years=4,
        )

        response = self.client.put(
            f'/openfarmplanner/api/crops/{free_text.id}/',
            {
                'name': 'Rote Bete',
                'variety': 'Rote Kugel',
                'crop_species': species.id,
                'crop_family': 'Apiaceae',
                'nutrient_demand': 'high',
                'rotation_break_years': 4,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        general.refresh_from_db()
        free_text.refresh_from_db()
        self.assertEqual(general.crop_family_id, 'Apiaceae')
        self.assertEqual(general.nutrient_demand, 'high')
        self.assertEqual(general.rotation_break_years, 4)
        self.assertIsNone(free_text.crop_family_id)
        self.assertEqual(free_text.nutrient_demand, '')
        self.assertIsNone(free_text.rotation_break_years)

    def test_unrelated_update_does_not_silently_clear_legacy_invariant_values(self):
        Crop.objects.filter(pk=self.sorte.pk).update(crop_family_id='Lamiaceae')

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{self.sorte.id}/',
            {'notes': 'Unrelated edit'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.crop_family_id, 'Lamiaceae')

    def test_linked_orphan_preserves_and_can_edit_its_only_invariant_value(self):
        orphan_species = CropSpecies.objects.create(name='Pastinaca sativa')
        orphan = Crop.objects.create(
            name='Pastinake', variety='Halblange', project=self.project,
            crop_species=orphan_species, crop_family_id='Apiaceae',
        )

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{orphan.id}/',
            {'crop_family': 'Asteraceae'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        orphan.refresh_from_db()
        self.assertEqual(orphan.crop_family_id, 'Asteraceae')
        row = self._row(orphan)
        self.assertEqual(row['crop_family'], 'Asteraceae')
        self.assertEqual(row['effective_values'], {})
        self.assertFalse(Crop.objects.filter(
            project=self.project, crop_species=orphan_species, variety_normalized__isnull=True,
        ).exists())

    def test_linked_sorte_ignores_a_raw_species_invariant_value_from_the_db(self):
        """A value written straight to the column (pre-rule, or by a migration
        that has not run yet) is still ignored when resolving."""
        Crop.objects.filter(pk=self.sorte.pk).update(
            crop_family_id='Lamiaceae', rotation_break_years=7,
        )
        row = self._row(self.sorte)
        self.assertEqual(row['crop_family'], 'Lamiaceae')  # raw field is untouched
        self.assertEqual(row['effective_values']['crop_family'], 'Apiaceae')
        self.assertIn('crop_family', row['inherited_fields'])

    def test_free_text_sorte_can_still_edit_species_invariant_fields(self):
        free_text = Crop.objects.create(
            name='Karotte', variety='Freitext', project=self.project,
        )
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{free_text.id}/',
            {'crop_family': 'Apiaceae', 'rotation_break_years': 2},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        free_text.refresh_from_db()
        self.assertEqual(free_text.crop_family_id, 'Apiaceae')
        self.assertEqual(free_text.rotation_break_years, 2)

    def test_general_kultur_can_still_edit_species_invariant_fields(self):
        species = CropSpecies.objects.create(name='Petroselinum crispum')
        general = Crop.objects.create(
            name='Petersilie', variety='', project=self.project, crop_species=species,
        )
        response = self.client.patch(
            f'/openfarmplanner/api/crops/{general.id}/',
            {'crop_family': 'Apiaceae', 'rotation_break_years': 5},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        general.refresh_from_db()
        self.assertEqual(general.crop_family_id, 'Apiaceae')
        self.assertEqual(general.rotation_break_years, 5)

    def test_inheritance_payload_costs_one_query_for_a_whole_list_page(self):
        CropTimingWindow.objects.create(
            crop=self.general, kind='planting', unit='iso_week', start_week=20, end_week=30,
        )
        for index in range(5):
            crop = Crop.objects.create(
                name='Karotte', variety=f'Sorte {index}',
                project=self.project, crop_species=self.species,
            )
            CropTimingWindow.objects.create(
                crop=crop, kind='direct_sowing', unit='iso_week', start_week=10, end_week=14,
            )
        # +2 for the plant-family list, +1 for the timing windows and +1 for the growing
        # methods (#2912), each loaded once per page.
        with self.assertNumQueries(15):
            response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        inherited_rows = [
            item for item in response.data['results'] if item['general_crop'] == self.general.id
        ]
        self.assertEqual(len(inherited_rows), 6)
        for item in inherited_rows:
            self.assertEqual(item['effective_values']['harvest_duration_days'], 21)

    def test_crop_api_species_link_create_and_delete_update_variety_plan_dates(self):
        from farm.models import Bed, Field, Location

        location = Location.objects.create(name='Farm', project=self.project)
        field = Field.objects.create(name='North', location=location, project=self.project)
        bed = Bed.objects.create(name='Bed 1', field=field, project=self.project)
        season = Season.objects.create(
            project=self.project,
            start_date=date(2024, 1, 1),
            end_date=date(2024, 12, 31),
        )
        planting_date = date(2024, 4, 1)

        # 1. Link an already-planned variety from another crop to self.species via PATCH.
        other_free_variety = Crop.objects.create(
            name='Möhre',
            variety='Rote Riesen',
            project=self.project,
        )
        plan = PlantingPlan.objects.create(
            project=self.project,
            season=season,
            bed=bed,
            crop=other_free_variety,
            planting_date=planting_date,
            quantity=100,
        )
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(plan.operational_harvest_start_date)
        self.assertEqual(plan.occupancy_end_date, planting_date)

        patch_response = self.client.patch(
            f'/openfarmplanner/api/crops/{other_free_variety.id}/',
            {'crop_species': self.species.id},
            format='json',
        )
        self.assertEqual(patch_response.status_code, status.HTTP_200_OK, patch_response.data)
        self.assertEqual(patch_response.data['general_crop'], self.general.pk)

        expected_start = planting_date + timedelta(days=70)
        expected_end = expected_start + timedelta(days=21)
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, expected_start)
        self.assertEqual(plan.harvest_end_date, expected_end)
        self.assertEqual(plan.operational_harvest_start_date, expected_start)
        self.assertEqual(plan.operational_harvest_end_date, expected_end)
        self.assertEqual(plan.occupancy_end_date, expected_end)

        plan_response = self.client.get(f'/openfarmplanner/api/planting-plans/{plan.id}/')
        self.assertEqual(plan_response.status_code, status.HTTP_200_OK)
        plan_payload = plan_response.json()
        self.assertEqual(plan_payload['harvest_date'], expected_start.isoformat())
        self.assertEqual(plan_payload['harvest_end_date'], expected_end.isoformat())
        self.assertEqual(
            plan_payload['operational_harvest_start_date'], expected_start.isoformat(),
        )
        self.assertEqual(
            plan_payload['operational_harvest_end_date'], expected_end.isoformat(),
        )
        self.assertEqual(plan_payload['occupancy_end_date'], expected_end.isoformat())

        # Removing crop_species keeps general_crop and preserves inherited harvest dates (#3387).
        unlink_response = self.client.patch(
            f'/openfarmplanner/api/crops/{other_free_variety.id}/',
            {'crop_species': None},
            format='json',
        )
        self.assertEqual(unlink_response.status_code, status.HTTP_200_OK, unlink_response.data)
        self.assertEqual(unlink_response.data['general_crop'], self.general.pk)
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, expected_start)
        self.assertEqual(plan.harvest_end_date, expected_end)
        self.assertEqual(plan.operational_harvest_start_date, expected_start)
        self.assertEqual(plan.operational_harvest_end_date, expected_end)
        self.assertEqual(plan.occupancy_end_date, expected_end)

        # 2. Creating a general crop via POST updates plans of an existing linked variety.
        other_species = CropSpecies.objects.create(name='Brassica rapa')
        planned_variety = Crop.objects.create(
            name='Turnip',
            variety='Milan',
            crop_species=other_species,
            project=self.project,
        )
        turnip_plan = PlantingPlan.objects.create(
            project=self.project,
            season=season,
            bed=bed,
            crop=planned_variety,
            planting_date=planting_date,
            quantity=100,
        )
        self.assertEqual(turnip_plan.occupancy_end_date, planting_date)

        create_response = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'Turnip',
                'variety': '',
                'crop_species': other_species.id,
                'growth_duration_days': 45,
                'harvest_duration_days': 15,
            },
            format='json',
        )
        self.assertEqual(create_response.status_code, status.HTTP_201_CREATED, create_response.data)
        general_id = create_response.data['id']
        turnip_plan.refresh_from_db()
        self.assertEqual(turnip_plan.harvest_date, planting_date + timedelta(days=45))
        self.assertEqual(turnip_plan.harvest_end_date, planting_date + timedelta(days=60))
        self.assertEqual(turnip_plan.operational_harvest_start_date, turnip_plan.harvest_date)
        self.assertEqual(turnip_plan.operational_harvest_end_date, turnip_plan.harvest_end_date)
        self.assertEqual(turnip_plan.occupancy_end_date, turnip_plan.harvest_end_date)

        # 3. Soft-deleting and undeleting the general crop clears and restores the variety's plan.
        delete_response = self.client.delete(f'/openfarmplanner/api/crops/{general_id}/')
        self.assertEqual(delete_response.status_code, status.HTTP_204_NO_CONTENT)
        turnip_plan.refresh_from_db()
        self.assertIsNone(turnip_plan.harvest_date)
        self.assertIsNone(turnip_plan.harvest_end_date)
        self.assertIsNone(turnip_plan.operational_harvest_start_date)
        self.assertEqual(turnip_plan.occupancy_end_date, planting_date)

        undelete_response = self.client.post(f'/openfarmplanner/api/crops/{general_id}/undelete/')
        self.assertEqual(undelete_response.status_code, status.HTTP_200_OK, undelete_response.data)
        turnip_plan.refresh_from_db()
        self.assertEqual(turnip_plan.harvest_date, planting_date + timedelta(days=45))
        self.assertEqual(turnip_plan.harvest_end_date, planting_date + timedelta(days=60))
        self.assertEqual(turnip_plan.operational_harvest_start_date, turnip_plan.harvest_date)
        self.assertEqual(turnip_plan.operational_harvest_end_date, turnip_plan.harvest_end_date)

    def test_species_less_general_crop_durations_update_variety_plans_while_own_value_wins(self):
        """AC1 & AC2: editing durations on a species-less crop updates inheriting variety plans
        while a variety with its own growth duration keeps its own value."""
        from farm.models import Bed, Field, Location

        location = Location.objects.create(name='Farm', project=self.project)
        field = Field.objects.create(name='East', location=location, project=self.project)
        bed = Bed.objects.create(name='Bed 1', field=field, project=self.project)
        season = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        general = Crop.objects.create(name='Mangold', variety='', project=self.project)
        inheriting = Crop.objects.create(
            name='Mangold', variety='Bright Lights', project=self.project,
        )
        override = Crop.objects.create(
            name='Mangold', variety='Lucullus', growth_duration_days=90, project=self.project,
        )
        planting_date = date(2025, 4, 1)
        inherited_plan = PlantingPlan.objects.create(
            project=self.project, season=season, bed=bed, crop=inheriting,
            planting_date=planting_date, quantity=50,
        )
        override_plan = PlantingPlan.objects.create(
            project=self.project, season=season, bed=bed, crop=override,
            planting_date=planting_date, quantity=50,
        )
        self.assertIsNone(inherited_plan.harvest_date)
        self.assertEqual(override_plan.harvest_date, planting_date + timedelta(days=90))

        response = self.client.patch(
            f'/openfarmplanner/api/crops/{general.pk}/',
            {'growth_duration_days': 50, 'harvest_duration_days': 20},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        inherited_plan.refresh_from_db()
        override_plan.refresh_from_db()
        self.assertEqual(inherited_plan.harvest_date, planting_date + timedelta(days=50))
        self.assertEqual(inherited_plan.harvest_end_date, planting_date + timedelta(days=70))
        self.assertEqual(
            inherited_plan.operational_harvest_start_date, planting_date + timedelta(days=50),
        )
        self.assertEqual(
            inherited_plan.operational_harvest_end_date, planting_date + timedelta(days=70),
        )
        self.assertEqual(inherited_plan.occupancy_end_date, planting_date + timedelta(days=70))
        self.assertEqual(override_plan.harvest_date, planting_date + timedelta(days=90))
        self.assertEqual(override_plan.harvest_end_date, planting_date + timedelta(days=110))

    def test_choosing_and_removing_species_keeps_group_and_inherited_values(self):
        """AC5: setting crop_species on a general crop applies to its varieties, removing it
        keeps varieties below it with inherited values; setting crop_species on a variety moves
        it to an existing general crop or applies the species to its whole group."""
        species_a = CropSpecies.objects.create(name='Beta vulgaris subsp. vulgaris')
        species_b = CropSpecies.objects.create(name='Spinacia oleracea')

        general = Crop.objects.create(
            name='Mangold', variety='', growth_duration_days=55, project=self.project,
        )
        var_1 = Crop.objects.create(name='Mangold', variety='Bright Lights', project=self.project)
        var_2 = Crop.objects.create(name='Mangold', variety='Lucullus', project=self.project)

        # Choosing a species on the general crop propagates to its varieties.
        resp_set = self.client.patch(
            f'/openfarmplanner/api/crops/{general.pk}/',
            {'crop_species': species_a.pk},
            format='json',
        )
        self.assertEqual(resp_set.status_code, status.HTTP_200_OK, resp_set.data)
        for variety in (var_1, var_2):
            variety.refresh_from_db()
            self.assertEqual(variety.crop_species_id, species_a.pk)
            self.assertEqual(variety.general_crop_id, general.pk)

        # Removing the species on the general crop keeps varieties below it and inheriting.
        resp_clear = self.client.patch(
            f'/openfarmplanner/api/crops/{general.pk}/',
            {'crop_species': None},
            format='json',
        )
        self.assertEqual(resp_clear.status_code, status.HTTP_200_OK, resp_clear.data)
        for variety in (var_1, var_2):
            variety.refresh_from_db()
            self.assertIsNone(variety.crop_species_id)
            self.assertEqual(variety.general_crop_id, general.pk)
            row = self._row(variety)
            self.assertEqual(row['general_crop'], general.pk)
            self.assertEqual(row['effective_values']['growth_duration_days'], 55)

        # Choosing a species on a variety with no existing general crop applies to whole group.
        resp_group = self.client.patch(
            f'/openfarmplanner/api/crops/{var_1.pk}/',
            {'crop_species': species_b.pk},
            format='json',
        )
        self.assertEqual(resp_group.status_code, status.HTTP_200_OK, resp_group.data)
        general.refresh_from_db()
        var_2.refresh_from_db()
        self.assertEqual(general.crop_species_id, species_b.pk)
        self.assertEqual(var_2.crop_species_id, species_b.pk)

        # Choosing a species on a variety whose project already has a general crop moves only it.
        resp_move = self.client.patch(
            f'/openfarmplanner/api/crops/{var_1.pk}/',
            {'crop_species': self.species.pk},
            format='json',
        )
        self.assertEqual(resp_move.status_code, status.HTTP_200_OK, resp_move.data)
        var_1.refresh_from_db()
        general.refresh_from_db()
        var_2.refresh_from_db()
        self.assertEqual(var_1.general_crop_id, self.general.pk)
        self.assertEqual(general.crop_species_id, species_b.pk)
        self.assertEqual(var_2.general_crop_id, general.pk)

    def test_publishing_species_less_variety_does_not_copy_inherited_values(self):
        """Publishing a variety without crop_species must not copy inherited general values."""
        from farm.services.public_crops import build_public_crop_payload

        species = CropSpecies.objects.create(name='Beta vulgaris pub')
        Crop.objects.create(
            name='Mangold Pub',
            variety='',
            growth_duration_days=60,
            harvest_duration_days=30,
            row_spacing_m=0.4,
            project=self.project,
        )
        variety = Crop.objects.create(
            name='Mangold Pub',
            variety='Rhubarb',
            growth_duration_days=None,
            harvest_duration_days=20,
            project=self.project,
        )
        payload = build_public_crop_payload(
            variety, crop_species=species, original_language_code='de',
        )
        # Inherited growth_duration_days and row_spacing_m must NOT be copied onto variety entry.
        self.assertNotIn('growth_duration_days', payload)
        self.assertNotIn('row_spacing_m', payload)
        # Own value IS kept.
        self.assertEqual(payload['harvest_duration_days'], 20)

    def test_restore_pre_3387_crop_snapshot_assigns_general_crop(self):
        """Restoring a historical snapshot without general_crop_id resolves the general crop."""
        from farm.history.records import _serialize_instance
        from farm.history.restore import restore_crop_from_revision
        from farm.models import EntityRevision

        general = Crop.objects.create(
            name='Kürbis', variety='', growth_duration_days=100, project=self.project,
        )
        variety = Crop.objects.create(
            name='Kürbis', variety='Hokkaido', project=self.project,
        )
        legacy_snapshot = _serialize_instance(variety)
        legacy_snapshot.pop('general_crop_id', None)
        rev = EntityRevision.objects.create(
            project=self.project, entity_type='crop', object_id=variety.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot=legacy_snapshot,
            display_name='Kürbis (Hokkaido)',
        )
        Crop.objects.filter(pk=variety.pk).update(general_crop_id=None)
        variety.refresh_from_db()
        self.assertIsNone(variety.general_crop_id)

        restore_crop_from_revision(variety, rev)
        variety.refresh_from_db()
        self.assertEqual(variety.general_crop_id, general.pk)


class LegacyCultureEndpointAliasTest(ProjectApiTestCase):
    """The pre-"Crop" paths must keep working after the rename.

    A deploy restarts the backend while browsers keep the JS bundle they
    already loaded, and external agent integrations are not ours to update, so
    both keep calling the old spellings until they are replaced.
    """

    def test_legacy_crop_list_and_detail_serve_the_same_rows(self):
        crop = Crop.objects.create(name='Legacy Kale', project=self.project)

        list_response = self.client.get('/openfarmplanner/api/cultures/')
        detail_response = self.client.get(f'/openfarmplanner/api/cultures/{crop.id}/')

        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_response.data['name'], 'Legacy Kale')
        self.assertIn(crop.id, [row['id'] for row in list_response.data['results']])

    def test_legacy_crop_path_still_writes(self):
        response = self.client.post(
            '/openfarmplanner/api/cultures/',
            {
                'name': 'Written Through Legacy Path',
                'growth_duration_days': 8,
                'harvest_duration_days': 3,
                'harvest_method': 'per_plant',
                'project': self.project.id,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(Crop.objects.filter(name='Written Through Legacy Path').exists())

    def test_legacy_crop_detail_routes_expose_custom_actions(self):
        crop = Crop.objects.create(name='Legacy History', project=self.project)

        response = self.client.get(f'/openfarmplanner/api/cultures/{crop.id}/history/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_legacy_supplier_data_and_public_crop_paths_resolve(self):
        public_crop = PublicCrop.objects.create(
            name='Legacy Public', variety='Alpha', status=PublicCrop.STATUS_PUBLISHED
        )

        supplier_data_response = self.client.get('/openfarmplanner/api/culture-supplier-data/')
        public_list_response = self.client.get('/openfarmplanner/api/public-cultures/')
        public_detail_response = self.client.get(
            f'/openfarmplanner/api/public-cultures/{public_crop.id}/'
        )

        self.assertEqual(supplier_data_response.status_code, status.HTTP_200_OK)
        self.assertEqual(public_list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(public_detail_response.status_code, status.HTTP_200_OK)

    def test_legacy_paths_stay_out_of_the_browsable_api_index(self):
        """Only the current names should be discoverable."""
        response = self.client.get('/openfarmplanner/api/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn('crops', response.data)
        self.assertNotIn('cultures', response.data)


class CropIdentityConstraintTest(ProjectApiTestCase):
    def test_only_named_identity_constraints_are_translated(self):
        from django.db import IntegrityError

        from farm.services.crop_inheritance import CropVarietyConflict, crop_identity_write

        for message in (
            'duplicate key violates constraint "unique_crop_normalized"',
            'UNIQUE constraint failed: farm_crop.name_normalized, '
            'farm_crop.variety_normalized, farm_crop.supplier_id',
        ):
            with self.subTest(message=message), self.assertRaises(CropVarietyConflict):
                with crop_identity_write(self.project.pk):
                    raise IntegrityError(message)
        with self.assertRaises(IntegrityError):
            with crop_identity_write(self.project.pk):
                raise IntegrityError(
                    'duplicate key violates constraint "other_unique_crop_normalized"'
                )

    def test_projected_restore_identity_allows_only_unchanged_legacy_duplicates(self):
        from farm.history.restore import _validate_restored_general_identities
        from farm.services.crop_inheritance import CropVarietyConflict

        rows = {pk: {'name': 'Carrot', 'variety': 'Nantes', 'deleted_at': None}
                for pk in (1, 2)}
        _validate_restored_general_identities(rows, rows)
        previous = {1: rows[1], 2: {**rows[2], 'variety': 'Other'}}
        with self.assertRaises(CropVarietyConflict):
            _validate_restored_general_identities(previous, rows)
        with self.assertRaises(CropVarietyConflict):
            _validate_restored_general_identities({1: rows[1]}, rows)


class ExpectedYieldPrecisionTest(ProjectApiTestCase):
    def test_kultur_and_sorte_accept_three_decimal_expected_yields(self):
        species = CropSpecies.objects.create(name='Thymus vulgaris')

        for idx, (variety, raw_value, expected) in enumerate((
            ('', '1.234', Decimal('1.234')),
            ('', '0.012', Decimal('0.012')),
            ('German Winter', '0.004', Decimal('0.004')),
            ('High Yield', '99999999.999', Decimal('99999999.999')),
        )):
            name = f'Thymian {idx}' if not variety else 'Thymian'
            with self.subTest(variety=variety, raw_value=raw_value):
                create_res = self.client.post(
                    '/openfarmplanner/api/crops/',
                    {
                        'name': name,
                        'variety': variety,
                        'crop_species': species.id if variety else None,
                        'harvest_method': 'per_plant',
                        'expected_yield': raw_value,
                    },
                    format='json',
                )
                self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
                crop_id = create_res.data['id']
                self.assertEqual(Decimal(str(create_res.data['expected_yield'])), expected)

                get_res = self.client.get(f'/openfarmplanner/api/crops/{crop_id}/')
                self.assertEqual(get_res.status_code, status.HTTP_200_OK)
                self.assertEqual(Decimal(str(get_res.data['expected_yield'])), expected)

    def test_expected_yield_rejects_fourth_decimal_and_ninth_whole_digit(self):
        crop = Crop.objects.create(
            project=self.project, name='Safran', harvest_method='per_sqm',
            expected_yield=Decimal('0.001'),
        )

        too_precise = self.client.patch(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {'expected_yield': '1.2345'},
            format='json',
        )
        self.assertEqual(too_precise.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            too_precise.data['field_errors']['expected_yield'],
            [{'code': 'max_decimal_places', 'limit': 3}],
        )

        too_large = self.client.patch(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {'expected_yield': '123456789'},
            format='json',
        )
        self.assertEqual(too_large.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            too_large.data['field_errors']['expected_yield'],
            [{'code': 'max_whole_digits'}],
        )

    def test_history_and_restore_treat_pre_migration_1_23_equal_to_1_230(self):
        from farm.history.project_restore_impact import summarize_restore
        from farm.history.records import (
            _diff_changed_fields,
            _serialize_instance,
            restored_batch_revision,
            unchanged_batch_revision,
        )
        from farm.models import BatchOperation, EntityRevision

        crop = Crop.objects.create(
            project=self.project, name='Salbei', harvest_method='per_plant',
            expected_yield=Decimal('1.23'),
        )
        serialized = _serialize_instance(crop)
        pre_migration_snapshot = {**serialized, 'expected_yield': '1.23'}
        post_migration_snapshot = {**serialized, 'expected_yield': '1.230'}

        self.assertEqual(_diff_changed_fields(pre_migration_snapshot, post_migration_snapshot), [])

        batch = BatchOperation.objects.create(
            project=self.project, operation_type='crop_import',
        )
        rev = EntityRevision.objects.create(
            project=self.project, entity_type='crop', object_id=crop.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot=pre_migration_snapshot,
            changed_fields=['expected_yield'], batch_operation=batch,
        )
        self.assertEqual(unchanged_batch_revision(crop, batch), rev)
        self.assertEqual(restored_batch_revision(crop, batch), rev)

        base_state = {
            'crop': {str(crop.pk): post_migration_snapshot},
            'bed_layout': {},
            'field_layout': {},
        }
        target_state = {
            'crop': {str(crop.pk): pre_migration_snapshot},
            'bed_layout': {},
            'field_layout': {},
        }
        self.assertEqual(summarize_restore(base_state, target_state), [])

