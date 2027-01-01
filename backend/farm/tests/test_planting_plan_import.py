"""Tests for multi-season planting-plan import preview, apply, history, undo and scale (#2497)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework import status
from rest_framework.settings import api_settings
from rest_framework.test import APITestCase
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from crops.models import CropSpecies, CropSpeciesTranslation, PlantFamily
from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    CropTimingWindow,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    Season,
    SeasonPattern,
    Task,
)
from farm.services.crop_inheritance import GeneralCropIdentityConflict
from farm.tests.test_user_write_throttle import PRODUCTION_THROTTLES

User = get_user_model()

PREVIEW_URL = '/api/planting-plan-imports/preview/'
APPLY_URL = '/api/planting-plan-imports/apply/'


class PlantingPlanImportTests(APITestCase):
    """Verify matching, multi-season creation, history rules, undo, permissions and scale."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='plan_importer', password='pw', email='plan_importer@example.org',
        )
        self.other_user = User.objects.create_user(
            username='plan_outsider', password='pw', email='plan_outsider@example.org',
        )
        self.project = Project.objects.create(
            name='Pilot Farm', slug='pilot-farm-import', region='austria',
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.other_project = Project.objects.create(
            name='Other Farm', slug='other-farm-import',
        )
        ProjectMembership.objects.create(
            project=self.other_project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.season_2026 = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.loc = Location.objects.create(project=self.project, name='Main Site')
        self.field_a = Field.objects.create(
            project=self.project, location=self.loc, name='Parcel A',
        )
        self.field_b = Field.objects.create(
            project=self.project, location=self.loc, name='Parcel B',
        )
        self.bed_a1 = Bed.objects.create(
            project=self.project, field=self.field_a, name='Bed 1',
            length_m=10.0, width_m=1.2, area_sqm=Decimal('12.0'),
        )
        self.bed_b1 = Bed.objects.create(
            project=self.project, field=self.field_b, name='Bed 1',
            length_m=10.0, width_m=1.2, area_sqm=Decimal('12.0'),
        )

        self.solanaceae, _ = PlantFamily.objects.get_or_create(
            botanical_name='Solanaceae',
            defaults={'default_rotation_break_years': 3},
        )
        self.tomato_species, _ = CropSpecies.objects.get_or_create(name='TomatoImportTest')
        CropSpeciesTranslation.objects.update_or_create(
            species=self.tomato_species,
            language_code='de',
            defaults={
                'common_name': 'Tomate',
                'synonyms': ['Paradeiser', 'Liebesapfel'],
            },
        )
        self.tomato_general = Crop.objects.create(
            project=self.project,
            name='Tomate',
            crop_species=self.tomato_species,
            crop_family=self.solanaceae,
            cultivation_types=['pre_cultivation'],
            growth_duration_days=70,
            harvest_duration_days=45,
            row_spacing_m=0.8,
            distance_within_row_m=0.5,
            seed_rate_pre_cultivation_value=2,
            seed_rate_pre_cultivation_unit='seeds_per_plant',
        )
        self.carrot = Crop.objects.create(
            project=self.project,
            name='Karotte',
            variety='Nantaise',
            cultivation_types=['direct_sowing'],
            growth_duration_days=80,
            harvest_duration_days=20,
            row_spacing_m=0.25,
            distance_within_row_m=0.05,
            seed_rate_direct_value=1.5,
            seed_rate_direct_unit='g_per_m2',
        )
        self.client.force_authenticate(self.user)

    def _headers(
        self, project: Project | None = None, season: Season | None = None,
    ) -> dict[str, str]:
        headers = {'HTTP_X_PROJECT_ID': str((project or self.project).pk)}
        if season is not None:
            headers['HTTP_X_SEASON_ID'] = str(season.pk)
        return headers

    def test_equal_bed_names_single_location_fallback_and_synonym_matching(self) -> None:
        headers = self._headers(season=self.season_2026)
        plans = [
            {
                # Missing location -> falls back to the only location in the project.
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'liebesapfel',  # case-insensitive synonym of Tomate
                'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2026-12-15',
                'bed_share': '50%',
                'notes': 'Parcel A tomato',
            },
            {
                'location': 'Main Site',
                'parcel': 'Parcel B',
                'bed': 'Bed 1',
                'crop': 'KAROTTE',
                'variety': 'nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2026-12-16',
                'bed_share': '1/2',
                'notes': 'Parcel B carrot',
            },
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 2)
        self.assertEqual(preview.data['items'][0]['bed_id'], self.bed_a1.pk)
        self.assertEqual(preview.data['items'][0]['crop_id'], self.tomato_general.pk)
        self.assertEqual(preview.data['items'][0]['area_usage_sqm'], 6.0)
        self.assertEqual(preview.data['items'][1]['bed_id'], self.bed_b1.pk)
        self.assertEqual(preview.data['items'][1]['crop_id'], self.carrot.pk)
        self.assertEqual(preview.data['items'][1]['area_usage_sqm'], 6.0)

        applied = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 2)
        db_plans = {p.bed_id: p for p in PlantingPlan.objects.filter(project=self.project)}
        self.assertEqual(db_plans[self.bed_a1.pk].crop_id, self.tomato_general.pk)
        self.assertEqual(db_plans[self.bed_b1.pk].crop_id, self.carrot.pk)
        self.assertEqual(db_plans[self.bed_a1.pk].area_usage_sqm, Decimal('6.00'))

    def _preview_area(self, bed: Bed, area: object) -> dict:
        plan = {
            'location': 'Main Site', 'parcel': bed.field.name, 'bed': bed.name,
            'crop': 'Karotte', 'variety': 'Nantaise', 'cultivation_type': 'direct_sowing',
            'planned_planting_date': '2026-12-16', 'area_usage_sqm': area,
        }
        response = self.client.post(
            PREVIEW_URL, {'plans': [plan]}, format='json', **self._headers(season=self.season_2026),
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['items'][0]

    def test_area_has_no_fixed_upper_limit_beyond_the_stored_column(self) -> None:
        big_bed = Bed.objects.create(
            project=self.project, field=self.field_a, name='Huge Bed',
            length_m=2000.0, width_m=1000.0, area_sqm=Decimal('2000000.0'),
        )

        accepted = self._preview_area(big_bed, 1_200_000)
        self.assertEqual(accepted['area_usage_sqm'], 1_200_000.0)
        self.assertNotIn('invalid_area', [i['code'] for i in accepted['errors']])

    def test_areas_measured_in_feet_stay_exact_and_others_round(self) -> None:
        """Five plans of 50 ft² from an export still fill a bed of 250 ft² (#3231)."""
        Bed.objects.create(
            project=self.project, field=self.field_a, name='US bed', length_m=30.48, width_m=0.762,
        )
        for values, stored in (
            ({'area_usage_sqm': '4.645152'}, 4.645152), ({'bed_share': '20%'}, 4.645152),
            ({'area_usage_sqm': '4.6449'}, 4.64),
        ):
            with self.subTest(values=values):
                plan = {
                    'location': 'Main Site', 'parcel': 'Parcel A', 'bed': 'US bed',
                    'crop': 'Karotte', 'variety': 'Nantaise', 'cultivation_type': 'direct_sowing',
                    'planned_planting_date': '2026-12-16', **values,
                }
                response = self.client.post(
                    PREVIEW_URL, {'plans': [plan]}, format='json',
                    **self._headers(season=self.season_2026),
                )
                self.assertEqual(response.data['items'][0]['area_usage_sqm'], stored)

    def test_area_rejects_only_non_positive_numbers(self) -> None:
        for raw in (0, -5):
            with self.subTest(raw=raw):
                item = self._preview_area(self.bed_a1, raw)
                self.assertIn('invalid_area', [i['code'] for i in item['errors']])

    def test_area_that_rounds_below_the_smallest_stored_area_is_refused(self) -> None:
        """Rounding never stores a zero area: the serializer's rule and code (#1252, L2)."""
        for raw in ('0.004', 0.001):
            with self.subTest(raw=raw):
                item = self._preview_area(self.bed_a1, raw)
                issue = next(i for i in item['errors'] if i['code'] == 'min_value')
                self.assertEqual(
                    (issue['field'], issue['params']), ('area_usage_sqm', {'limit': '0.01'}),
                )
        rounded_up = self._preview_area(self.bed_a1, '0.006')
        self.assertNotIn('min_value', [i['code'] for i in rounded_up['errors']])

    def test_bed_share_that_rounds_below_the_smallest_stored_area_is_refused(self) -> None:
        plan = {
            'location': 'Main Site', 'parcel': 'Parcel A', 'bed': 'Bed 1', 'crop': 'Karotte',
            'variety': 'Nantaise', 'cultivation_type': 'direct_sowing',
            'planned_planting_date': '2026-12-16', 'bed_share': '0.0001',
        }
        headers = self._headers(season=self.season_2026)

        preview = self.client.post(PREVIEW_URL, {'plans': [plan]}, format='json', **headers)
        applied = self.client.post(APPLY_URL, {'plans': [plan]}, format='json', **headers)

        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertIn(
            ('min_value', 'bed_share'),
            [(i['code'], i.get('field')) for i in preview.data['items'][0]['errors']],
        )
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists(), applied.data)

    def test_a_harvest_estimate_beyond_the_calendar_is_unknown_not_a_server_error(self) -> None:
        """An oversized stored duration leaves the estimate unset (#1252, L4)."""
        Crop.all_objects.filter(pk=self.carrot.pk).update(
            growth_duration_pre_cultivation_days=3_000_000,
        )

        item = self._preview_area(self.bed_a1, 5)

        self.assertEqual(item['crop_id'], self.carrot.pk)

    def test_area_beyond_the_stored_column_is_a_row_error_not_a_server_error(self) -> None:
        for raw in (10 ** 9, '1e40'):
            with self.subTest(raw=raw):
                item = self._preview_area(self.bed_a1, raw)
                self.assertIn('area_too_large', [i['code'] for i in item['errors']])

    def test_ambiguous_crop_and_bed_resolution_reused_across_rows_and_skip(self) -> None:
        lettuce_a = Crop.objects.create(project=self.project, name='Salat', variety='Batavia')
        lettuce_b = Crop.objects.create(project=self.project, name='Salat', variety='Kopfsalat')
        headers = self._headers(season=self.season_2026)

        plans = [
            {
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'Salat',  # ambiguous between Batavia and Kopfsalat
                'planned_planting_date': '2026-12-15',
                'area_usage_sqm': 4.0,
            },
            {
                'parcel': 'Parcel B',
                'bed': 'Bed 1',
                'crop': 'Salat',  # same source value -> single resolution entry reused!
                'planned_planting_date': '2026-12-16',
                'area_usage_sqm': 4.0,
            },
            {
                'bed': 'Bed 1',  # blank parcel -> ambiguous between Parcel A and Parcel B
                'crop': 'Karotte',
                'variety': 'Nantaise',
                'planned_planting_date': '2026-12-17',
                'area_usage_sqm': 3.0,
            },
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(preview.data['summary']['error'], 3)
        self.assertEqual(len(preview.data['unresolved_references']['crops']), 1)
        crop_ref = preview.data['unresolved_references']['crops'][0]
        self.assertEqual(crop_ref['kind'], 'ambiguous')
        self.assertEqual(crop_ref['row_count'], 2)
        self.assertEqual({c['id'] for c in crop_ref['candidates']}, {lettuce_a.pk, lettuce_b.pk})

        self.assertEqual(len(preview.data['unresolved_references']['beds']), 1)
        bed_ref = preview.data['unresolved_references']['beds'][0]
        self.assertEqual(bed_ref['kind'], 'ambiguous')
        self.assertEqual({b['id'] for b in bed_ref['candidates']}, {self.bed_a1.pk, self.bed_b1.pk})

        # Resolve Salat -> Batavia (reused for both rows) and skip the ambiguous bed row.
        resolutions = {
            'crops': {crop_ref['source_key']: lettuce_a.pk},
            'beds': {bed_ref['source_key']: 'skip'},
        }
        resolved_preview = self.client.post(
            PREVIEW_URL, {'plans': plans, 'resolutions': resolutions}, format='json', **headers,
        )
        self.assertEqual(resolved_preview.data['summary']['create'], 2)
        self.assertEqual(resolved_preview.data['summary']['skipped'], 1)
        self.assertEqual(resolved_preview.data['summary']['error'], 0)

        applied = self.client.post(
            APPLY_URL, {'plans': plans, 'resolutions': resolutions}, format='json', **headers,
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK)
        self.assertEqual(applied.data['created_count'], 2)
        self.assertEqual(
            PlantingPlan.objects.filter(project=self.project, crop=lettuce_a).count(), 2,
        )

    def test_multi_season_2024_to_2027_requires_confirmation_and_history_rules(self) -> None:
        headers = self._headers(season=self.season_2026)
        plans = [
            {
                'season': '2024',
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'Tomate',
                'cultivation_type': 'purchased_transplant',
                'planned_planting_date': '2024-05-10',
                'area_usage_sqm': 10.0,
            },
            {
                # Over-capacity in past season -> info only, never blocks.
                'season': '2024',
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'Karotte',
                'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2024-05-15',
                'area_usage_sqm': 10.0,
            },
            {
                'season': '2025',
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'Tomate',  # Rotation conflict with 2024 Tomate -> info only!
                'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2025-05-12',
                'area_usage_sqm': 8.0,
            },
            {
                # Current season 2026, actual-only history row -> no tasks, no demand!
                'season': '2026',
                'parcel': 'Parcel B',
                'bed': 'Bed 1',
                'crop': 'Karotte',
                'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'actual_planting_date': '2026-04-01',
                'area_usage_sqm': 8.0,
            },
            {
                # Future season 2027, prospective row -> creates tasks and demand!
                'season': '2027',
                'parcel': 'Parcel A',
                'bed': 'Bed 1',
                'crop': 'Tomate',  # Rotation conflict with 2025 Tomate -> warning (non-blocking)
                'cultivation_type': 'purchased_transplant',
                'planned_planting_date': '2027-05-15',
                'area_usage_sqm': 6.0,
            },
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 5)
        self.assertEqual(preview.data['summary']['error'], 0)
        self.assertEqual(preview.data['summary']['history_rows'], 4)
        missing_labels = [s['label'] for s in preview.data['missing_seasons']]
        self.assertEqual(missing_labels, ['2024', '2025', '2027'])

        # 2024 over-capacity row has info warning (not error).
        row_2024_cap = preview.data['items'][1]
        self.assertEqual(row_2024_cap['status'], 'create')
        self.assertTrue(
            any(w['code'] == 'bed_capacity_exceeded' and w['severity'] == 'info'
                for w in row_2024_cap['warnings'])
        )
        # 2025 rotation conflict is info; 2027 rotation conflict is warning.
        self.assertTrue(
            any(w['code'] == 'rotation_conflict' and w['severity'] == 'info'
                for w in preview.data['items'][2]['warnings'])
        )
        self.assertTrue(
            any(w['code'] == 'rotation_conflict' and w['severity'] == 'warning'
                for w in preview.data['items'][4]['warnings'])
        )

        # Unconfirmed apply must be rejected with 409 and create nothing.
        unconfirmed = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(unconfirmed.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(unconfirmed.data['code'], 'planting_plan_import_seasons_unconfirmed')
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 0)

        # Confirmed apply creates missing seasons and all 5 plans.
        missing_keys = [s['key'] for s in preview.data['missing_seasons']]
        applied = self.client.post(
            APPLY_URL,
            {'plans': plans, 'confirm_create_seasons': missing_keys},
            format='json',
            **headers,
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 5)
        self.assertEqual(applied.data['season_count'], 3)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 4)

        seasons_by_label = {s.label: s for s in Season.objects.filter(project=self.project)}
        # History rows (2024, 2025, 2026 actual-only): ZERO tasks!
        for label in ('2024', '2025', '2026'):
            self.assertEqual(
                Task.objects.filter(project=self.project, season=seasons_by_label[label]).count(),
                0,
                f'History season {label} must not generate open tasks',
            )
            seed_resp = self.client.get(
                '/api/seed-demand/', **self._headers(season=seasons_by_label[label]),
            )
            self.assertEqual(seed_resp.status_code, status.HTTP_200_OK)
            self.assertEqual(
                seed_resp.data['results'], [],
                f'History season {label} must not generate seed demand',
            )
            yp_resp = self.client.get(
                '/api/young-plant-demand/', **self._headers(season=seasons_by_label[label]),
            )
            self.assertEqual(yp_resp.status_code, status.HTTP_200_OK)
            self.assertEqual(
                yp_resp.data['results'], [],
                f'History season {label} must not generate young-plant demand',
            )

        # Future 2027 prospective purchased_transplant plan creates tasks and young-plant demand.
        s2027 = seasons_by_label['2027']
        self.assertGreater(Task.objects.filter(project=self.project, season=s2027).count(), 0)
        yp_2027 = self.client.get('/api/young-plant-demand/', **self._headers(season=s2027))
        self.assertEqual(len(yp_2027.data['results']), 1)

        # Re-importing the exact same file creates ZERO duplicates.
        re_preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(re_preview.data['summary']['create'], 0)
        self.assertEqual(re_preview.data['summary']['duplicate'], 5)
        self.assertFalse(re_preview.data['can_apply'])

    def test_future_capacity_and_row_level_errors_block_only_failing_rows(self) -> None:
        s2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        headers = self._headers(season=s2027)
        plans = [
            {
                'parcel': 'Parcel A', 'bed': 'Bed 1', 'crop': 'Tomate',
                'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2027-05-10', 'area_usage_sqm': 8.0,
            },
            {
                # Exceeds remaining 4 m² of 12 m² bed in future season -> blocks ONLY this row!
                'parcel': 'Parcel A', 'bed': 'Bed 1', 'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-05-15', 'area_usage_sqm': 8.0,
            },
            {
                # Date outside season -> blocks ONLY this row!
                'parcel': 'Parcel B', 'bed': 'Bed 1', 'crop': 'Karotte', 'variety': 'Nantaise',
                'planned_planting_date': '2028-02-01', 'area_usage_sqm': 4.0,
            },
            {
                # Valid row on Parcel B -> still imports!
                'parcel': 'Parcel B', 'bed': 'Bed 1', 'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-04-10', 'area_usage_sqm': 5.0,
            },
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.data['summary']['create'], 2)
        self.assertEqual(preview.data['summary']['error'], 2)
        self.assertTrue(preview.data['can_apply'])
        self.assertEqual(preview.data['items'][1]['errors'][0]['code'], 'bed_capacity_exceeded')
        self.assertEqual(preview.data['items'][2]['errors'][0]['code'], 'date_outside_season')

        applied = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK)
        self.assertEqual(applied.data['created_count'], 2)
        self.assertEqual(applied.data['error_count'], 2)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 2)

    def test_custom_season_pattern_and_atomic_batch_undo_with_season_guard(self) -> None:
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': 1, 'start_month': 9},
        )
        self.season_2026.delete()
        s_2526 = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        headers = self._headers(season=s_2526)
        plans = [
            {
                'season': '26/27',
                'parcel': 'Parcel A', 'bed': 'Bed 1', 'crop': 'Tomate',
                'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2027-05-01', 'area_usage_sqm': 5.0,
            },
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(len(preview.data['missing_seasons']), 1)
        self.assertEqual(preview.data['missing_seasons'][0]['label'], '26/27')
        self.assertEqual(preview.data['missing_seasons'][0]['start_date'], '2026-09-01')

        applied = self.client.post(
            APPLY_URL,
            {'plans': plans, 'confirm_create_seasons': ['2026-09-01']},
            format='json',
            **headers,
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK)
        batch_id = applied.data['batch_id']
        batch = BatchOperation.objects.get(pk=batch_id)
        self.assertEqual(batch.context['source'], 'planting_plan_import')
        self.assertEqual(batch.context['created_count'], 1)
        self.assertEqual(batch.context['season_count'], 1)

        # Undo preview reports 1 plan, 1 season, 0 conflicts.
        undo_prev = self.client.post(f'/api/history/batch/{batch_id}/undo-preview/', **headers)
        self.assertEqual(undo_prev.status_code, status.HTTP_200_OK)
        self.assertEqual(undo_prev.data['created_count'], 1)
        self.assertEqual(undo_prev.data['season_count'], 1)
        self.assertEqual(undo_prev.data['conflicts'], [])

        # Reverting removes ALL plans, tasks AND created seasons atomically!
        reverted = self.client.post(f'/api/history/batch/{batch_id}/revert/', **headers)
        self.assertEqual(reverted.status_code, status.HTTP_200_OK)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 0)
        self.assertEqual(Task.objects.filter(project=self.project).count(), 0)
        self.assertFalse(
            Season.objects.filter(project=self.project, start_date=date(2026, 9, 1)).exists(),
        )

        # Re-import, then add an external plan to the created season -> undo must be blocked!
        applied_2 = self.client.post(
            APPLY_URL,
            {'plans': plans, 'confirm_create_seasons': ['2026-09-01'], 'request_id': str(uuid4())},
            format='json',
            **headers,
        )
        batch_id_2 = applied_2.data['batch_id']
        created_season = Season.objects.get(project=self.project, start_date=date(2026, 9, 1))
        PlantingPlan.objects.create(
            project=self.project, season=created_season, crop=self.carrot, bed=self.bed_b1,
            planting_date=date(2027, 4, 1),
        )
        blocked_prev = self.client.post(f'/api/history/batch/{batch_id_2}/undo-preview/', **headers)
        self.assertTrue(
            any(
                c['code'] == 'dependent_data' and c['object_type'] == 'season'
                and c['object_display_name'] == '26/27'
                for c in blocked_prev.data['conflicts']
            )
        )
        blocked_rev = self.client.post(f'/api/history/batch/{batch_id_2}/revert/', **headers)
        self.assertEqual(blocked_rev.status_code, status.HTTP_409_CONFLICT)
        self.assertTrue(Season.objects.filter(pk=created_season.pk).exists())

    def test_cross_project_internal_ids_never_attach_and_read_tokens_cannot_import(self) -> None:
        other_loc = Location.objects.create(project=self.other_project, name='Other')
        other_field = Field.objects.create(project=self.other_project, location=other_loc, name='F')
        other_bed = Bed.objects.create(project=self.other_project, field=other_field, name='B')
        other_crop = Crop.objects.create(project=self.other_project, name='OtherCrop')
        headers = self._headers(season=self.season_2026)

        # Even if crop_id/bed_id from another project are passed, they must NEVER attach!
        preview = self.client.post(
            PREVIEW_URL,
            {
                'source_project_id': self.other_project.pk,
                'plans': [{
                    'crop_id': other_crop.pk, 'bed_id': other_bed.pk,
                    'crop': 'OtherCrop', 'bed': 'B',
                    'planned_planting_date': '2026-12-20',
                }],
            },
            format='json',
            **headers,
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(preview.data['summary']['error'], 1)
        self.assertIsNone(preview.data['items'][0]['crop_id'])
        self.assertIsNone(preview.data['items'][0]['bed_id'])

        # Project mismatch rejected with 409.
        mismatch = self.client.post(
            PREVIEW_URL,
            {'expected_project_id': self.other_project.pk, 'plans': [{'crop': 'Tomate'}]},
            format='json',
            **headers,
        )
        self.assertEqual(mismatch.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(mismatch.data['code'], 'planting_plan_import_project_changed')

        # Non-member denied.
        self.client.force_authenticate(self.other_user)
        denied = self.client.post(
            PREVIEW_URL, {'plans': [{'crop': 'Tomate'}]}, format='json', **headers,
        )
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

        # A read token can neither preview nor create (#2695 opened both to write tokens).
        _token, raw_key = ProjectApiToken.create_token(
            project=self.project, user=self.user, name='Agent', scope=ProjectApiToken.SCOPE_READ,
        )
        self.client.force_authenticate(user=None)
        for url in (PREVIEW_URL, APPLY_URL):
            token_resp = self.client.post(
                url,
                {'plans': [{'crop': 'Tomate'}], 'request_id': str(uuid4())},
                format='json',
                HTTP_AUTHORIZATION=f'Bearer {raw_key}',
                **headers,
            )
            self.assertEqual(token_resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists())

    def test_2000_row_multi_season_import_passes_within_user_write_throttle(self) -> None:
        # 200 beds x 4 seasons (2024-2027) -> 2000 rows in one atomic write request.
        beds_bulk = [
            Bed(
                project=self.project, field=self.field_a, name=f'BulkBed {i}',
                length_m=20.0, width_m=1.0, area_sqm=Decimal('20.0'),
            )
            for i in range(1, 201)
        ]
        Bed.objects.bulk_create(beds_bulk)

        seasons = ('2024', '2025', '2026', '2027')
        plans = []
        for idx in range(2000):
            season_label = seasons[idx % 4]
            bed_num = (idx // 10) + 1
            month = 3 + ((idx % 10) % 7)
            day = 1 + (idx % 20)
            is_carrot = idx % 2 == 0
            plans.append({
                'season': season_label,
                'parcel': 'Parcel A',
                'bed': f'BulkBed {bed_num}',
                'crop': 'Karotte' if is_carrot else 'Tomate',
                'variety': 'Nantaise' if is_carrot else '',
                'cultivation_type': 'direct_sowing' if is_carrot else 'pre_cultivation',
                'planned_planting_date': f'{season_label}-{month:02d}-{day:02d}',
                'area_usage_sqm': 2.0,
            })

        headers = self._headers(season=self.season_2026)
        cache.clear()
        merged_rates = {**api_settings.DEFAULT_THROTTLE_RATES, 'user_write_burst': '2/minute'}
        with (
            patch.object(APIView, 'throttle_classes', PRODUCTION_THROTTLES),
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', merged_rates),
        ):
            applied = self.client.post(
                APPLY_URL,
                {
                    'plans': plans,
                    'confirm_create_seasons': ['2024-01-01', '2025-01-01', '2027-01-01'],
                },
                format='json',
                **headers,
            )
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 2000)
        self.assertEqual(applied.data['season_count'], 3)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 2000)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 4)

    def _blackberry(self) -> Crop:
        return Crop.objects.create(
            project=self.project, name='Brombeere',
            life_cycle='perennial', planning_type='perennial',
            standing_time_years=20, annual_harvest_window='07-15/09-15',
            first_harvest_delay_years=2, cultivation_types=['pre_cultivation'],
        )

    def _existing_planting(self, **fields: object) -> dict[str, object]:
        return {
            'parcel': 'Parcel A', 'bed': 'Bed 1', 'crop': 'Brombeere',
            'cultivation_type': 'purchased_transplant', 'actual_planting_date': '2006-01-01',
            'area_usage_sqm': 5.0, **fields,
        }

    def test_planning_type_column_overrides_the_crop_default(self) -> None:
        """#2395: a row may set the stored plan type; blank takes the crop default."""
        self._blackberry()
        headers = self._headers(season=self.season_2026)
        plans = [
            self._existing_planting(actual_planting_date='2026-03-01'),
            self._existing_planting(
                parcel='Parcel B', actual_planting_date='2026-03-01', planning_type='single_cycle',
            ),
            self._existing_planting(
                parcel='Parcel B', actual_planting_date='2026-03-01', planning_type='yearly',
            ),
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        default, single, invalid = preview.data['items']
        self.assertEqual(default['planning_type'], 'perennial')
        self.assertEqual(single['planning_type'], 'single_cycle')
        self.assertIn('invalid_planning_type', [issue['code'] for issue in invalid['errors']])

        applied = self.client.post(APPLY_URL, {'plans': plans[:2]}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        stored = dict(PlantingPlan.objects.filter(project=self.project).values_list(
            'bed__field__name', 'planning_type',
        ))
        self.assertEqual(stored, {'Parcel A': 'perennial', 'Parcel B': 'single_cycle'})

    def test_actual_only_row_before_the_first_season_joins_it_like_a_table_entry(self) -> None:
        """#2700: the import keeps the true establishment and explains the assignment."""
        blackberry = self._blackberry()
        headers = self._headers(season=self.season_2026)
        plans = [
            self._existing_planting(),
            self._existing_planting(
                bed='Bed 1', parcel='Parcel B', actual_planting_date=None,
                planned_planting_date='2025-05-01',
            ),
        ]
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        existing, planned = preview.data['items']
        self.assertEqual(existing['status'], 'create')
        self.assertEqual(existing['season'], '2026')
        self.assertEqual(existing['planting_date'], '2006-01-01')
        warnings = {issue['code']: issue for issue in existing['warnings']}
        self.assertEqual(
            warnings['assigned_first_season']['params'], {'date': '2006-01-01', 'season': '2026'},
        )
        self.assertEqual(warnings['standing_time_expired']['params'], {'date': '2026-01-01'})
        self.assertEqual(preview.data['first_season_assignment'], {
            'season': '2026', 'row_count': 1, 'standing_time_expired_count': 1,
        })
        self.assertEqual(preview.data['missing_seasons'], [])
        self.assertEqual(planned['status'], 'error')
        self.assertEqual([issue['code'] for issue in planned['errors']], ['date_outside_season'])

        applied = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        imported = PlantingPlan.objects.get(project=self.project)
        self.assertFalse(Task.objects.filter(planting_plan=imported).exists())

        entered = self.client.post(
            '/openfarmplanner/api/planting-plans/',
            {
                'crop': blackberry.pk, 'bed': self.bed_b1.pk, 'area_usage_sqm': '5',
                'cultivation_type': 'purchased_transplant',
                'actual_transplanting_date': '2006-01-01',
            },
            format='json', **headers,
        )
        self.assertEqual(entered.status_code, status.HTTP_201_CREATED, entered.data)
        listed = self.client.get('/openfarmplanner/api/planting-plans/', **headers).json()
        by_bed = {row['bed']: row for row in listed['results']}
        compared = (
            'season', 'planting_date', 'actual_transplanting_date', 'clearing_date',
            'operational_start_date', 'clearing_date_review', 'seasonal_harvest',
            'carried_over',
        )
        self.assertEqual(
            {key: by_bed[self.bed_a1.pk][key] for key in compared},
            {key: by_bed[self.bed_b1.pk][key] for key in compared},
        )
        self.assertEqual(by_bed[self.bed_a1.pk]['clearing_date'], '2026-01-01')
        self.assertEqual(
            by_bed[self.bed_a1.pk]['clearing_date_review'], {'standing_time_end': '2026-01-01'},
        )

    def test_actual_only_row_before_the_first_season_joins_the_earliest_created_one(self) -> None:
        """#2700: seasons created by the same import count; no historical season is proposed."""
        self._blackberry()
        self.season_2026.delete()
        plans = [
            {
                'season': '2027', 'parcel': 'Parcel B', 'bed': 'Bed 1', 'crop': 'Tomate',
                'cultivation_type': 'purchased_transplant',
                'planned_planting_date': '2027-05-10', 'area_usage_sqm': 4.0,
            },
            {
                'season': '2026', 'parcel': 'Parcel B', 'bed': 'Bed 1', 'crop': 'Karotte',
                'variety': 'Nantaise', 'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2026-04-10', 'area_usage_sqm': 4.0,
            },
            self._existing_planting(season='2027'),
            self._existing_planting(
                season='2027', parcel='Parcel B', actual_planting_date='2026-06-01',
            ),
        ]
        headers = self._headers()
        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(
            [season['key'] for season in preview.data['missing_seasons']],
            ['2026-01-01', '2027-01-01'],
        )
        existing, inside_first = preview.data['items'][2:]
        self.assertEqual((existing['status'], existing['season']), ('create', '2026'))
        self.assertEqual(inside_first['status'], 'error')
        self.assertEqual(inside_first['errors'][0]['code'], 'date_outside_season')

        applied = self.client.post(
            APPLY_URL,
            {'plans': plans, 'confirm_create_seasons': ['2026-01-01', '2027-01-01']},
            format='json', **headers,
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 3)
        imported = PlantingPlan.objects.get(project=self.project, crop__name='Brombeere')
        self.assertEqual(imported.season.start_date, date(2026, 1, 1))
        self.assertEqual(imported.actual_transplanting_date, date(2006, 1, 1))
        self.assertIsNone(imported.planting_date)
        self.assertFalse(
            Season.objects.filter(project=self.project, start_date__year=2006).exists(),
        )

    def test_omitted_area_and_bed_share_defaults_to_full_bed_area_and_feeds_seed_demand(
        self,
    ) -> None:
        """#3319: omitting area and bed share uses the bed's full area on the plan's date."""
        s2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        bed = Bed.objects.create(
            project=self.project, field=self.field_a, name='Bed 9m',
            length_m=12.0, width_m=0.75, area_sqm=Decimal('9.0'),
        )
        headers = self._headers(season=s2027)
        plans = [
            {
                'parcel': 'Parcel A', 'bed': 'Bed 9m',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-04-10',
            },
            {
                'parcel': 'Parcel A', 'bed': 'Bed 9m',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-08-10',
                'bed_share': '50%',
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 2)
        self.assertEqual(preview.data['summary']['warning_rows'], 0)
        self.assertEqual(preview.data['items'][0]['area_usage_sqm'], 9.0)
        self.assertEqual(preview.data['items'][0]['warnings'], [])
        self.assertEqual(preview.data['items'][1]['area_usage_sqm'], 4.5)

        applied = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 2)
        stored = list(
            PlantingPlan.objects.filter(project=self.project, bed=bed)
            .order_by('planting_date')
            .values_list('area_usage_sqm', flat=True),
        )
        self.assertEqual(stored, [Decimal('9.00'), Decimal('4.50')])

        seed_resp = self.client.get('/api/seed-demand/', **headers)
        self.assertEqual(seed_resp.status_code, status.HTTP_200_OK, seed_resp.data)
        self.assertEqual(len(seed_resp.data['results']), 1)
        row = seed_resp.data['results'][0]
        self.assertEqual(row['calculation_blockers'], [])
        self.assertEqual(row['required_amount_value'], 20.25)
        self.assertEqual(row['required_amount_unit'], 'g')

    def test_omitted_area_and_bed_share_enforces_bed_capacity_conflicts(self) -> None:
        """#3319: two overlapping rows without area/share conflict like explicit full-bed areas."""
        s2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        bed = Bed.objects.create(
            project=self.project, field=self.field_a, name='Bed 9m',
            length_m=12.0, width_m=0.75, area_sqm=Decimal('9.0'),
        )
        headers = self._headers(season=s2027)
        plans = [
            {
                'parcel': 'Parcel A', 'bed': 'Bed 9m',
                'crop': 'Tomate', 'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2027-05-01',
            },
            {
                'parcel': 'Parcel A', 'bed': 'Bed 9m',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-05-15',
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 1)
        self.assertEqual(preview.data['summary']['error'], 1)
        self.assertEqual(preview.data['items'][0]['status'], 'create')
        self.assertEqual(preview.data['items'][0]['area_usage_sqm'], 9.0)
        conflict = preview.data['items'][1]
        self.assertEqual(conflict['status'], 'error')
        self.assertEqual(conflict['area_usage_sqm'], 9.0)
        self.assertEqual([e['code'] for e in conflict['errors']], ['bed_capacity_exceeded'])
        self.assertEqual(
            conflict['errors'][0]['params'],
            {'bed_area': 9.0, 'used_area': 9.0, 'requested_area': 9.0},
        )

        # Also conflicts against an existing saved partial plan in the same period.
        PlantingPlan.objects.create(
            project=self.project, season=s2027, crop=self.carrot, bed=bed,
            cultivation_type='direct_sowing', planting_date=date(2027, 4, 15),
            area_usage_sqm=Decimal('4.50'),
        )
        against_existing = self.client.post(
            PREVIEW_URL, {'plans': [plans[0]]}, format='json', **headers,
        )
        self.assertEqual(against_existing.data['items'][0]['status'], 'error')
        self.assertEqual(
            [e['code'] for e in against_existing.data['items'][0]['errors']],
            ['bed_capacity_exceeded'],
        )

    def test_omitted_area_on_bed_without_dimensions_shows_notice_instead_of_staying_silent(
        self,
    ) -> None:
        """#3319: a bed without area stays importable without an area and surfaces a notice."""
        s2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        unmeasured = Bed.objects.create(
            project=self.project, field=self.field_a, name='Unmeasured Bed',
        )
        headers = self._headers(season=s2027)
        plans = [
            {
                'parcel': 'Parcel A', 'bed': 'Unmeasured Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-04-10',
            },
            {
                # Explicit area on an unmeasured bed needs no notice.
                'parcel': 'Parcel A', 'bed': 'Unmeasured Bed',
                'crop': 'Tomate', 'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2027-05-10',
                'area_usage_sqm': 5.0,
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 2)
        self.assertEqual(preview.data['summary']['warning_rows'], 1)
        omitted, explicit = preview.data['items']
        self.assertIsNone(omitted['area_usage_sqm'])
        self.assertEqual(
            [(w['code'], w['severity'], w['field']) for w in omitted['warnings']],
            [('bed_area_unknown', 'warning', 'area_usage_sqm')],
        )
        self.assertEqual(explicit['area_usage_sqm'], 5.0)
        self.assertEqual(explicit['warnings'], [])

        applied = self.client.post(APPLY_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        stored = list(
            PlantingPlan.objects.filter(project=self.project, bed=unmeasured)
            .order_by('planting_date')
            .values_list('area_usage_sqm', flat=True),
        )
        self.assertEqual(stored, [None, Decimal('5.00')])

    def test_omitted_area_keeps_rules_for_no_bed_and_invalid_area_input(self) -> None:
        """#3319: rows without a bed and rows with invalid area input do not default or warn."""
        s2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        Bed.objects.create(project=self.project, field=self.field_a, name='Unmeasured Bed')
        headers = self._headers(season=s2027)
        plans = [
            {
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2027-04-10',
            },
            {
                'parcel': 'Parcel A', 'bed': 'Bed 1',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'planned_planting_date': '2027-04-10',
                'area_usage_sqm': -5,
            },
            {
                'parcel': 'Parcel A', 'bed': 'Unmeasured Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'planned_planting_date': '2027-04-10',
                'area_usage_sqm': -5,
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        no_bed, bad_measured, bad_unmeasured = preview.data['items']
        self.assertEqual(no_bed['status'], 'create')
        self.assertIsNone(no_bed['area_usage_sqm'])
        self.assertEqual(no_bed['warnings'], [])
        for bad in (bad_measured, bad_unmeasured):
            self.assertEqual(bad['status'], 'error')
            self.assertIsNone(bad['area_usage_sqm'])
            self.assertEqual([e['code'] for e in bad['errors']], ['invalid_area'])
            self.assertEqual(bad['warnings'], [])

    def test_omitted_area_on_historical_rows_defaults_to_full_bed_without_blocking_overlaps(
        self,
    ) -> None:
        """#3319: overlapping historical rows without area never fail (past, actual, all-past)."""
        Bed.objects.create(project=self.project, field=self.field_a, name='Unmeasured Bed')
        headers = self._headers(season=self.season_2026)
        plans = [
            # Past season (2025): two overlapping rows without area.
            {
                'season': '2025', 'parcel': 'Parcel A', 'bed': 'Bed 1',
                'crop': 'Tomate', 'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2025-05-01',
            },
            {
                'season': '2025', 'parcel': 'Parcel A', 'bed': 'Bed 1',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2025-05-10',
            },
            # Current season (2026), actual-only: two overlapping rows without area.
            {
                'season': '2026', 'parcel': 'Parcel B', 'bed': 'Bed 1',
                'crop': 'Tomate', 'cultivation_type': 'pre_cultivation',
                'actual_planting_date': '2026-04-01',
            },
            {
                'season': '2026', 'parcel': 'Parcel B', 'bed': 'Bed 1',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'actual_planting_date': '2026-04-10',
            },
            # Current season (2026), planned dates completely in the past (all_past history).
            {
                'season': '2026', 'parcel': 'Parcel A', 'bed': 'Bed 1',
                'crop': 'Tomate', 'cultivation_type': 'pre_cultivation',
                'planned_planting_date': '2026-02-01',
                'planned_harvest_start': '2026-04-15',
                'planned_harvest_end': '2026-05-15',
            },
            {
                'season': '2026', 'parcel': 'Parcel A', 'bed': 'Bed 1',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2026-02-15',
                'planned_harvest_start': '2026-05-01',
                'planned_harvest_end': '2026-05-20',
            },
            # Past season on bed without dimensions -> info notice, still importable.
            {
                'season': '2025', 'parcel': 'Parcel A', 'bed': 'Unmeasured Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2025-04-01',
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 7)
        self.assertEqual(preview.data['summary']['error'], 0)
        self.assertEqual(preview.data['summary']['history_rows'], 7)

        items = preview.data['items']
        for idx in range(6):
            self.assertEqual(items[idx]['area_usage_sqm'], 12.0)
        for overlap_idx in (1, 3, 5):
            self.assertTrue(
                any(
                    w['code'] == 'bed_capacity_exceeded' and w['severity'] == 'info'
                    for w in items[overlap_idx]['warnings']
                ),
                f'Expected non-blocking info capacity notice on row {overlap_idx}: '
                f'{items[overlap_idx]["warnings"]}',
            )
        self.assertIsNone(items[6]['area_usage_sqm'])
        self.assertEqual(
            [(w['code'], w['severity']) for w in items[6]['warnings']],
            [('bed_area_unknown', 'info')],
        )

    def test_omitted_area_uses_dated_bed_geometry_and_exact_us_customary_area(self) -> None:
        """#3319: default area follows dated bed geometry and preserves exact US customary ft²."""
        dated_bed = Bed.objects.create(
            project=self.project, field=self.field_a, name='Resized Bed',
            length_m=15.0, width_m=1.0, area_sqm=Decimal('15.0'),
        )
        initial = GrowingAreaGeometryVersion.objects.get(bed=dated_bed)
        initial.effective_from = date(2025, 1, 1)
        initial.length_m = 10.0
        initial.width_m = 1.0
        initial.confirmed_area_sqm = Decimal('10.0')
        initial.measurement_basis = GrowingAreaGeometryVersion.BASIS_DIMENSIONS
        initial.save(update_fields=[
            'effective_from', 'length_m', 'width_m', 'confirmed_area_sqm', 'measurement_basis',
        ])
        GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=dated_bed, parent_field=self.field_a,
            effective_from=date(2026, 1, 1),
            length_m=15.0, width_m=1.0, confirmed_area_sqm=Decimal('15.0'),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
            state=GrowingAreaGeometryVersion.STATE_ACTIVE,
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
        )
        Bed.objects.create(
            project=self.project, field=self.field_a, name='US Bed',
            length_m=30.48, width_m=0.762,
        )
        headers = self._headers(season=self.season_2026)
        plans = [
            {
                'season': '2025', 'parcel': 'Parcel A', 'bed': 'Resized Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2025-05-01',
            },
            {
                'season': '2026', 'parcel': 'Parcel A', 'bed': 'Resized Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2026-12-15',
            },
            {
                'season': '2026', 'parcel': 'Parcel A', 'bed': 'US Bed',
                'crop': 'Karotte', 'variety': 'Nantaise',
                'cultivation_type': 'direct_sowing',
                'planned_planting_date': '2026-12-15',
            },
        ]

        preview = self.client.post(PREVIEW_URL, {'plans': plans}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 3)
        self.assertEqual(preview.data['items'][0]['area_usage_sqm'], 10.0)
        self.assertEqual(preview.data['items'][1]['area_usage_sqm'], 15.0)
        self.assertEqual(preview.data['items'][2]['area_usage_sqm'], 23.22576)


class PlantingPlanTokenTestBase(APITestCase):
    """A project with seasons, beds and crops, and a write token named after a script (#2695).

    Shared with the token update tests in ``test_planting_plan_token_updates.py``.
    """

    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(
            username='plan_agent_owner', password='pw', email='plan_agent_owner@example.org',
            first_name='Martin',
        )
        self.project = Project.objects.create(name='Agent Farm', slug='agent-farm-import')
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.other_project = Project.objects.create(name='Foreign Farm', slug='foreign-plan-farm')
        self.season = Season.objects.create(
            project=self.project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
        )
        self.previous_season = Season.objects.create(
            project=self.project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
        )
        self.past_season = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        loc = Location.objects.create(project=self.project, name='Main Site')
        self.field_a = Field.objects.create(project=self.project, location=loc, name='Parcel A')
        field_b = Field.objects.create(project=self.project, location=loc, name='Parcel B')
        self.bed_a1 = Bed.objects.create(
            project=self.project, field=self.field_a, name='Bed 1', area_sqm=Decimal('12.0'),
        )
        self.bed_b1 = Bed.objects.create(
            project=self.project, field=field_b, name='Bed 1', area_sqm=Decimal('12.0'),
        )
        self.bed_a2 = Bed.objects.create(
            project=self.project, field=self.field_a, name='Bed 2', area_sqm=Decimal('12.0'),
        )
        family, _ = PlantFamily.objects.get_or_create(
            botanical_name='Solanaceae', defaults={'default_rotation_break_years': 3},
        )
        self.tomato = Crop.objects.create(
            project=self.project, name='Tomate', crop_family=family,
            cultivation_types=['pre_cultivation'], growth_duration_days=70,
            harvest_duration_days=45,
        )
        self.lettuce = Crop.objects.create(
            project=self.project, name='Kopfsalat', cultivation_types=['direct_sowing'],
            growth_duration_days=50, harvest_duration_days=14,
        )
        self.foreign_crop = Crop.objects.create(project=self.other_project, name='Kopfsalat')
        foreign_loc = Location.objects.create(project=self.other_project, name='Foreign')
        foreign_field = Field.objects.create(
            project=self.other_project, location=foreign_loc, name='F',
        )
        self.foreign_bed = Bed.objects.create(
            project=self.other_project, field=foreign_field, name='Bed 1', area_sqm=Decimal('50'),
        )
        self.foreign_season = Season.objects.create(
            project=self.other_project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
        )
        self.token, raw = ProjectApiToken.create_token(
            project=self.project, user=self.user, name='Planungsskript',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.headers = {
            'HTTP_AUTHORIZATION': f'Bearer {raw}', 'HTTP_X_SEASON_ID': str(self.season.pk),
        }


class PlantingPlanImportTokenTests(PlantingPlanTokenTestBase):
    """The import endpoints under the API-token and MCP contract (#2695)."""

    def _row(self, **overrides: object) -> dict[str, object]:
        return {
            'parcel': 'Parcel A', 'bed': 'Bed 2', 'crop': 'Kopfsalat',
            'planned_planting_date': '2031-04-01', 'area_usage_sqm': 4, **overrides,
        }

    def _preview(self, plans: list[dict[str, object]], **body: object):
        return self.client.post(
            PREVIEW_URL, {'plans': plans, **body}, format='json', **self.headers,
        )

    def _apply(self, plans: list[dict[str, object]], request_id: str | None = None, **body: object):
        return self.client.post(
            APPLY_URL,
            {'plans': plans, 'request_id': request_id or str(uuid4()), **body},
            format='json',
            **self.headers,
        )

    def _plans(self):
        return PlantingPlan.objects.filter(project=self.project)

    def _error_codes(self, row: dict) -> list[str]:
        return [issue['code'] for issue in row['errors']]

    def test_create_records_one_undoable_history_entry_named_after_the_token(self) -> None:
        plans = [
            self._row(planned_planting_date=f'2031-04-{day:02d}') for day in (1, 15, 29)
        ]

        preview = self._preview(plans)
        applied = self._apply(plans)

        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['create'], 3)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(applied.data['created_count'], 3)
        created_ids = [row['planting_plan_id'] for row in applied.data['items']]
        self.assertEqual([row['status'] for row in applied.data['items']], ['created'] * 3)
        self.assertEqual(
            sorted(created_ids), sorted(self._plans().values_list('pk', flat=True)),
        )
        batch = BatchOperation.objects.get(pk=applied.data['batch_id'])
        self.assertEqual(batch.user_name, 'Martin')
        self.assertEqual(batch.context['origin'], {'kind': 'api_token', 'name': 'Planungsskript'})

        self.client.force_authenticate(self.user)
        session_headers = {'HTTP_X_PROJECT_ID': str(self.project.pk)}
        history = self.client.get('/api/history/project/', **session_headers)
        group = next(entry for entry in history.data if entry.get('batch_id') == batch.pk)
        self.assertEqual(group['actor_label'], 'Martin')
        self.assertEqual(group['actor_origin'], {'kind': 'api_token', 'name': 'Planungsskript'})
        self.assertTrue(all(
            child['actor_origin']['name'] == 'Planungsskript' for child in group['children']
        ))
        self.assertEqual(
            [child['object_type'] for child in group['children']].count('planting_plan'), 3,
        )

        reverted = self.client.post(
            f'/api/history/batch/{batch.pk}/revert/', **session_headers,
        )
        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        self.assertFalse(self._plans().exists())
        self.assertFalse(Task.objects.filter(project=self.project).exists())

        revert_batch = BatchOperation.objects.get(
            project=self.project, operation_type=BatchOperation.TYPE_REVERTED,
        )
        self.assertTrue(revert_batch.context.get('reverted_from_connection'))
        self.assertNotIn('origin', revert_batch.context)
        after_revert = self.client.get('/api/history/project/', **session_headers)
        revert_entry = next(
            entry for entry in after_revert.data if entry.get('batch_id') == revert_batch.pk
        )
        self.assertEqual(revert_entry['actor_label'], 'Martin')
        self.assertNotIn('actor_origin', revert_entry)
        self.assertEqual(revert_entry['batch_context']['source'], 'planting_plan_import')
        self.assertEqual(revert_entry['batch_context']['created_count'], 3)
        self.assertIs(revert_entry['batch_context']['reverted_from_connection'], True)

    def test_manual_import_history_entries_carry_no_connection(self) -> None:
        self.client.force_authenticate(self.user)
        session_headers = {
            'HTTP_X_PROJECT_ID': str(self.project.pk), 'HTTP_X_SEASON_ID': str(self.season.pk),
        }
        applied = self.client.post(
            APPLY_URL, {'plans': [self._row()]}, format='json', **session_headers,
        )

        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertNotIn('items', applied.data)
        batch = BatchOperation.objects.get(pk=applied.data['batch_id'])
        self.assertNotIn('origin', batch.context)
        history = self.client.get('/api/history/project/', **session_headers)
        group = next(entry for entry in history.data if entry.get('batch_id') == batch.pk)
        self.assertNotIn('actor_origin', group)
        self.assertNotIn('actor_origin', group['children'][0])

        reverted = self.client.post(
            f'/api/history/batch/{batch.pk}/revert/', **session_headers,
        )
        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        revert_batch = BatchOperation.objects.get(
            project=self.project, operation_type=BatchOperation.TYPE_REVERTED,
        )
        self.assertNotIn('reverted_from_connection', revert_batch.context)
        self.assertNotIn('origin', revert_batch.context)
        after_revert = self.client.get('/api/history/project/', **session_headers)
        revert_entry = next(
            entry for entry in after_revert.data if entry.get('batch_id') == revert_batch.pk
        )
        self.assertNotIn('actor_origin', revert_entry)
        self.assertNotIn('reverted_from_connection', revert_entry['batch_context'])

    def test_same_request_id_never_creates_duplicates(self) -> None:
        request_id = str(uuid4())
        plans = [self._row()]

        first = self._apply(plans, request_id)
        again = self._apply(plans, request_id)
        reused_for_other_rows = self._apply(
            [self._row(planned_planting_date='2031-05-01')], request_id,
        )
        fresh_identifier = self._apply(plans)

        self.assertEqual(first.status_code, status.HTTP_200_OK, first.data)
        self.assertEqual(again.status_code, status.HTTP_200_OK, again.data)
        self.assertEqual(again.data, first.data)
        self.assertEqual(reused_for_other_rows.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(fresh_identifier.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(
            fresh_identifier.data['preview']['items'][0]['warnings'][0]['code'],
            'duplicate_existing',
        )
        self.assertEqual(self._plans().count(), 1)

    def test_apply_requires_a_request_id(self) -> None:
        response = self.client.post(
            APPLY_URL, {'plans': [self._row()]}, format='json', **self.headers,
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'request_id_required')
        self.assertIn('retry', response.data['detail'])
        self.assertFalse(self._plans().exists())

    def test_more_than_fifty_rows_are_refused_with_the_limit(self) -> None:
        rows = [self._row(area_usage_sqm=0.1) for _ in range(51)]

        for response in (self._preview(rows), self._apply(rows)):
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertEqual(response.data['code'], 'planting_plan_import_too_large')
            self.assertEqual(response.data['max_plans'], 50)
            self.assertIn('Split', response.data['detail'])
        self.assertEqual(self._preview(rows[:50]).status_code, status.HTTP_200_OK)
        self.assertFalse(self._plans().exists())

    def test_season_creation_and_foreign_or_missing_seasons_are_refused(self) -> None:
        confirmed = self._apply(
            [self._row(season='2032', planned_planting_date='2032-04-01')],
            confirm_create_seasons=['2032-01-01'],
        )
        missing = self._apply([self._row(season='2032', planned_planting_date='2032-04-01')])
        foreign_header = self.client.post(
            PREVIEW_URL, {'plans': [self._row()]}, format='json',
            **{**self.headers, 'HTTP_X_SEASON_ID': str(self.foreign_season.pk)},
        )

        self.assertEqual(confirmed.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(confirmed.data['code'], 'planting_plan_import_seasons_not_allowed')
        self.assertIn('list_seasons', confirmed.data['detail'])
        self.assertEqual(missing.status_code, status.HTTP_409_CONFLICT)
        row = missing.data['preview']['items'][0]
        self.assertEqual(self._error_codes(row), ['season_not_found'])
        self.assertIn('list_seasons', row['errors'][0]['detail'])
        self.assertEqual(missing.data['preview']['missing_seasons'], [])
        self.assertEqual(foreign_header.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(foreign_header.data['code'], 'season_not_found')
        self.assertFalse(
            Season.objects.filter(project=self.project, start_date__year=2032).exists(),
        )
        self.assertFalse(self._plans().exists())

    def test_actual_dates_history_rows_and_refused_fields_name_the_next_step(self) -> None:
        cases = {
            'actual_dates_not_allowed': self._row(actual_planting_date='2031-04-02'),
            'history_row_not_allowed': self._row(
                season='2025', planned_planting_date='2025-04-01',
            ),
            'rotation_conflict_accepted_not_allowed': self._row(rotation_conflict_accepted=True),
            'field_not_allowed': self._row(quantity=40),
            'crop_required': self._row(crop=''),
            'bed_required': self._row(parcel='', bed=''),
            'planting_date_required': self._row(planned_planting_date=''),
            'area_required': self._row(area_usage_sqm=None),
        }
        next_steps = {
            'actual_dates_not_allowed': 'app',
            'history_row_not_allowed': 'app',
            'rotation_conflict_accepted_not_allowed': 'decided in the app',
            'field_not_allowed': 'Remove',
            'crop_required': 'list_crops',
            'bed_required': 'suggest_beds',
            'planting_date_required': 'planned_planting_date',
            'area_required': 'suggest_beds',
        }

        response = self._apply(list(cases.values()))

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        items = response.data['preview']['items']
        for (code, _row), item in zip(cases.items(), items, strict=True):
            with self.subTest(code=code):
                self.assertEqual(item['status'], 'error')
                issue = next(issue for issue in item['errors'] if issue['code'] == code)
                self.assertIn(next_steps[code], issue['detail'])
        self.assertFalse(self._plans().exists())

    @patch('farm.services.actual_dates.latest_actual_date', new=lambda: date(2031, 12, 31))
    def test_session_import_keeps_actual_dates_history_and_bed_only_rows(self) -> None:
        self.client.force_authenticate(self.user)
        response = self.client.post(
            PREVIEW_URL,
            {'plans': [
                self._row(actual_planting_date='2031-04-02'),
                self._row(season='2025', planned_planting_date='2025-04-01'),
                self._row(crop='', planned_planting_date='2031-06-01'),
                self._row(area_usage_sqm=None, planned_planting_date='2031-07-01'),
            ]},
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(self.season.pk),
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['summary']['create'], 4)
        self.assertEqual(response.data['summary']['history_rows'], 1)

    def test_unknown_and_ambiguous_names_return_candidates_and_need_a_choice(self) -> None:
        plans = [
            self._row(crop='Eisbergsalat'),
            self._row(parcel='', bed='Bed 1', planned_planting_date='2031-05-01'),
        ]

        blocked = self._apply(plans)
        crops = blocked.data['preview']['unresolved_references']['crops']
        beds = blocked.data['preview']['unresolved_references']['beds']

        self.assertEqual(blocked.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(crops[0]['kind'], 'unknown')
        self.assertIn(
            self.lettuce.pk, [candidate['id'] for candidate in crops[0]['candidates']],
        )
        self.assertNotIn(
            self.foreign_crop.pk, [candidate['id'] for candidate in crops[0]['candidates']],
        )
        self.assertEqual(beds[0]['kind'], 'ambiguous')
        self.assertEqual(
            {candidate['id'] for candidate in beds[0]['candidates']},
            {self.bed_a1.pk, self.bed_b1.pk},
        )
        self.assertFalse(self._plans().exists())

        chosen = self._apply(plans, resolutions={
            'crops': {crops[0]['source_key']: self.lettuce.pk},
            'beds': {beds[0]['source_key']: self.bed_b1.pk},
        })

        self.assertEqual(chosen.status_code, status.HTTP_200_OK, chosen.data)
        self.assertEqual(
            sorted(self._plans().values_list('bed_id', flat=True)),
            sorted([self.bed_a2.pk, self.bed_b1.pk]),
        )

    def test_other_projects_crops_beds_and_choices_never_attach(self) -> None:
        by_id = self._preview([self._row(
            crop='', crop_id=self.foreign_crop.pk, parcel='', bed='', bed_id=self.foreign_bed.pk,
        )])
        foreign_choice = self._preview(
            [self._row(crop='Eisbergsalat')],
            resolutions={'crops': {'crop:eisbergsalat|': self.foreign_crop.pk}},
        )
        wrong_project = self._preview([self._row()], expected_project_id=self.other_project.pk)
        header = self.client.post(
            PREVIEW_URL, {'plans': [self._row()]}, format='json',
            HTTP_X_PROJECT_ID=str(self.other_project.pk), **self.headers,
        )

        item = by_id.data['items'][0]
        self.assertEqual(item['status'], 'error')
        self.assertIsNone(item['crop_id'])
        self.assertIsNone(item['bed_id'])
        self.assertIn('invalid_crop_resolution', self._error_codes(foreign_choice.data['items'][0]))
        self.assertEqual(wrong_project.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(wrong_project.data['code'], 'planting_plan_import_project_changed')
        self.assertEqual(header.status_code, status.HTTP_403_FORBIDDEN)

    def test_own_ids_from_the_list_tools_resolve_without_names(self) -> None:
        response = self._apply([self._row(
            crop='', crop_id=self.lettuce.pk, parcel='', bed='', bed_id=self.bed_a2.pk,
        )])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        plan = self._plans().get()
        self.assertEqual((plan.crop_id, plan.bed_id), (self.lettuce.pk, self.bed_a2.pk))

    def test_bed_capacity_blocks_rows_within_one_call_and_against_saved_plans(self) -> None:
        PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.lettuce, bed=self.bed_a1,
            planting_date=date(2031, 4, 1), area_usage_sqm=Decimal('10'),
        )
        plans = [
            self._row(area_usage_sqm=8),
            self._row(area_usage_sqm=8, planned_planting_date='2031-04-05'),
            self._row(bed='Bed 1', area_usage_sqm=3, planned_planting_date='2031-04-02'),
            self._row(area_usage_sqm=None, bed_share='50%', planned_planting_date='2031-04-03'),
        ]

        response = self._apply(plans)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        statuses = [(row['status'], self._error_codes(row)) for row in response.data['items']]
        self.assertEqual(statuses, [
            ('created', []),
            ('error', ['bed_capacity_exceeded']),
            ('error', ['bed_capacity_exceeded']),
            ('error', ['bed_capacity_exceeded']),
        ])
        self.assertEqual(self._plans().count(), 2)

    def test_apply_revalidates_capacity_after_the_preview(self) -> None:
        plans = [self._row(area_usage_sqm=8)]
        preview = self._preview(plans)
        PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.tomato, bed=self.bed_a2,
            planting_date=date(2031, 3, 20), area_usage_sqm=Decimal('6'),
        )

        applied = self._apply(plans)

        self.assertEqual(preview.data['summary']['create'], 1)
        self.assertEqual(applied.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(
            self._error_codes(applied.data['preview']['items'][0]), ['bed_capacity_exceeded'],
        )
        self.assertEqual(self._plans().count(), 1)

    def test_save_rule_guard_rolls_back_a_plan_the_import_check_let_through(self) -> None:
        PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.tomato, bed=self.bed_a2,
            planting_date=date(2031, 3, 20), area_usage_sqm=Decimal('10'),
        )
        request_id = str(uuid4())
        with patch(
            'farm.services.planting_plan_import.resolution.bed_area_on_date',
            return_value=Decimal('1000'),
        ):
            response = self._apply([self._row(area_usage_sqm=8)], request_id)

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'bed_capacity_exceeded')
        self.assertEqual(response.data['row_index'], 0)
        self.assertIn('suggest_beds', response.data['detail'])
        self.assertEqual(self._plans().count(), 1)
        self.assertFalse(BatchOperation.objects.filter(request_id=request_id).exists())

    def test_busy_project_lock_is_retryable_with_the_same_request_id(self) -> None:
        request_id = str(uuid4())
        busy = GeneralCropIdentityConflict()
        with patch('farm.planning.import_views.ensure_project_checkpoint', side_effect=busy):
            refused = self._apply([self._row()], request_id)
        self.client.force_authenticate(self.user)
        with patch('farm.planning.import_views.ensure_project_checkpoint', side_effect=busy):
            session = self.client.post(
                APPLY_URL, {'plans': [self._row()], 'request_id': str(uuid4())},
                format='json', HTTP_X_PROJECT_ID=str(self.project.pk),
            )
        self.client.force_authenticate(None)

        retried = self._apply([self._row()], request_id)

        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused.data['code'], 'layout_allocation_busy')
        self.assertEqual(session.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(session.data['code'], 'crop_name_conflict')
        self.assertEqual(retried.status_code, status.HTTP_200_OK, retried.data)
        self.assertEqual(self._plans().count(), 1)

    def test_rotation_and_timing_findings_are_returned_but_never_block(self) -> None:
        PlantingPlan.objects.create(
            project=self.project, season=self.previous_season, crop=self.tomato, bed=self.bed_a2,
            planting_date=date(2030, 5, 1), area_usage_sqm=Decimal('4'),
        )
        CropTimingWindow.objects.create(
            crop=self.lettuce, kind='direct_sowing', unit='decade',
            start_month=3, start_decade=1, end_month=5, end_decade=3,
        )
        plans = [
            self._row(crop='Tomate', cultivation_type='pre_cultivation',
                      planned_planting_date='2031-05-10'),
            self._row(parcel='Parcel B', bed='Bed 1', planned_planting_date='2031-08-01'),
        ]

        preview = self._preview(plans)
        applied = self._apply(plans)

        for payload in (preview.data, applied.data):
            warnings = [[issue['code'] for issue in row['warnings']] for row in payload['items']]
            self.assertIn('rotation_conflict', warnings[0])
            self.assertEqual(warnings[1], ['timing_window_outside'])
        timing = applied.data['items'][1]['warnings'][0]['params']
        self.assertEqual((timing['kind'], timing['date']), ('direct_sowing', '2031-08-01'))
        self.assertEqual(applied.data['created_count'], 2)
        self.assertFalse(
            self._plans().filter(rotation_conflict_accepted_at__isnull=False).exists(),
        )

    def test_token_creates_draw_on_the_owners_write_budget(self) -> None:
        merged_rates = {**api_settings.DEFAULT_THROTTLE_RATES, 'user_write_burst': '1/minute'}
        with (
            patch.object(APIView, 'throttle_classes', PRODUCTION_THROTTLES),
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', merged_rates),
        ):
            first = self._apply([self._row()])
            second = self._apply([self._row(planned_planting_date='2031-06-01')])

        self.assertEqual(first.status_code, status.HTTP_200_OK, first.data)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(self._plans().count(), 1)

    def test_token_omitted_area_never_defaults_or_warns_about_missing_bed_area(self) -> None:
        """#3319: tokens still require an explicit area or bed share, even on measured beds."""
        Bed.objects.create(project=self.project, field=self.field_a, name='Unmeasured')
        preview = self._preview([
            self._row(area_usage_sqm=None),
            self._row(bed='Unmeasured', area_usage_sqm=None),
        ])

        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        for item in preview.data['items']:
            self.assertEqual(item['status'], 'error')
            self.assertIsNone(item['area_usage_sqm'])
            self.assertEqual(self._error_codes(item), ['area_required'])
            self.assertEqual(item['warnings'], [])


class PlantingPlanImportOpenAssignmentTests(APITestCase):
    """Rows that only lack a crop or bed are open, not faulty (#2939)."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='open_importer', password='pw', email='open_importer@example.org',
        )
        self.project = Project.objects.create(name='Open Farm', slug='open-farm-import')
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.season = Season.objects.create(
            project=self.project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
        )
        location = Location.objects.create(project=self.project, name='Main Site')
        field = Field.objects.create(project=self.project, location=location, name='Parcel A')
        self.bed = Bed.objects.create(
            project=self.project, field=field, name='Bed 1', area_sqm=Decimal('12.0'),
        )
        self.bed_without_area = Bed.objects.create(
            project=self.project, field=field, name='Bed 2',
        )
        self.crop = Crop.objects.create(
            project=self.project, name='Tomato', cultivation_types=['pre_cultivation'],
        )
        self.client.force_authenticate(self.user)

    def _preview(self, *plans: dict, resolutions: dict | None = None) -> dict:
        response = self.client.post(
            PREVIEW_URL,
            {'plans': list(plans), 'resolutions': resolutions or {}},
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(self.season.pk),
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _row(self, **overrides: object) -> dict:
        return {
            'parcel': 'Parcel A', 'bed': 'Nowhere', 'crop': 'Unknown crop',
            'planned_planting_date': '2030-05-01', **overrides,
        }

    def test_unassigned_row_is_open_and_counted_separately(self) -> None:
        data = self._preview(
            self._row(), self._row(season='2031', planned_planting_date='2031-05-01'),
        )

        self.assertEqual([item['status'] for item in data['items']], ['error', 'error'])
        self.assertTrue(all(item['assignment_open'] for item in data['items']))
        self.assertEqual(data['summary']['error'], 2)
        self.assertEqual(data['summary']['open_assignment_rows'], 2)
        self.assertEqual(
            [(s['error_count'], s['open_assignment_count']) for s in data['seasons']],
            [(1, 1), (1, 1)],
        )
        self.assertFalse(data['can_apply'])
        self.assertEqual(data['missing_seasons'], [])

    def test_row_with_open_assignment_and_real_error_is_an_error(self) -> None:
        data = self._preview(self._row(planned_planting_date='not-a-date'))

        self.assertFalse(data['items'][0]['assignment_open'])
        self.assertIn('invalid_date', [e['code'] for e in data['items'][0]['errors']])
        self.assertEqual(data['summary']['open_assignment_rows'], 0)

    def test_bed_share_message_waits_for_the_bed(self) -> None:
        row = self._row(crop='Tomato', bed_share='50%')
        source_key = 'bed:|parcel a|nowhere'

        data = self._preview(row)
        self.assertEqual([e['code'] for e in data['items'][0]['errors']], ['unknown_bed'])
        self.assertTrue(data['items'][0]['assignment_open'])

        data = self._preview(row, resolutions={'beds': {source_key: self.bed.pk}})
        self.assertEqual(data['items'][0]['status'], 'create')
        self.assertFalse(data['items'][0]['assignment_open'])
        self.assertEqual(data['items'][0]['area_usage_sqm'], 6.0)

        data = self._preview(row, resolutions={'beds': {source_key: self.bed_without_area.pk}})
        self.assertEqual(
            [e['code'] for e in data['items'][0]['errors']], ['bed_share_requires_bed_area'],
        )
        self.assertFalse(data['items'][0]['assignment_open'])

    def test_bed_share_without_any_bed_stays_an_error(self) -> None:
        data = self._preview({
            'crop': 'Tomato', 'bed_share': '50%', 'planned_planting_date': '2030-05-01',
        })

        self.assertIn(
            'bed_share_requires_bed_area', [e['code'] for e in data['items'][0]['errors']],
        )
        self.assertFalse(data['items'][0]['assignment_open'])

    def test_open_row_established_before_its_new_season_stays_open(self) -> None:
        Season.objects.all().delete()
        data = self._preview({
            'season': '2024', 'parcel': 'Parcel A', 'bed': 'Nowhere', 'crop': 'Unknown crop',
            'actual_planting_date': '2023-04-01',
        })

        self.assertTrue(data['items'][0]['assignment_open'], data['items'][0]['errors'])

    def test_open_row_is_never_imported(self) -> None:
        data = self._preview(self._row(), self._row(bed='Bed 1', crop='Tomato'))
        self.assertEqual(data['summary']['create'], 1)

        response = self.client.post(
            APPLY_URL,
            {
                'plans': [self._row(), self._row(bed='Bed 1', crop='Tomato')],
                'request_id': str(uuid4()),
            },
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(self.season.pk),
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['created_count'], 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

    def test_omitted_area_waits_for_bed_resolution_before_defaulting_or_warning(self) -> None:
        """#3319: resolving an unknown bed applies full bed area or surfaces bed_area_unknown."""
        row = self._row(crop='Tomato')
        source_key = 'bed:|parcel a|nowhere'

        unresolved = self._preview(row)['items'][0]
        self.assertTrue(unresolved['assignment_open'])
        self.assertIsNone(unresolved['area_usage_sqm'])
        self.assertEqual(unresolved['warnings'], [])

        measured = self._preview(row, resolutions={'beds': {source_key: self.bed.pk}})['items'][0]
        self.assertEqual(measured['status'], 'create')
        self.assertEqual(measured['area_usage_sqm'], 12.0)
        self.assertEqual(measured['warnings'], [])

        unmeasured = self._preview(
            row, resolutions={'beds': {source_key: self.bed_without_area.pk}},
        )['items'][0]
        self.assertEqual(unmeasured['status'], 'create')
        self.assertIsNone(unmeasured['area_usage_sqm'])
        self.assertEqual(
            [(w['code'], w['severity']) for w in unmeasured['warnings']],
            [('bed_area_unknown', 'warning')],
        )
