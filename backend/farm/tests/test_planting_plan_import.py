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
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    Season,
    SeasonPattern,
    Task,
)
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

    def test_area_rejects_only_non_positive_numbers(self) -> None:
        for raw in (0, -5):
            with self.subTest(raw=raw):
                item = self._preview_area(self.bed_a1, raw)
                self.assertIn('invalid_area', [i['code'] for i in item['errors']])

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

    def test_cross_project_internal_ids_never_attach_and_session_only_auth(self) -> None:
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

        # API token denied (session-only endpoint).
        _token, raw_key = ProjectApiToken.create_token(
            project=self.project, user=self.user, name='Agent', scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.client.force_authenticate(user=None)
        token_resp = self.client.post(
            PREVIEW_URL,
            {'plans': [{'crop': 'Tomate'}]},
            format='json',
            HTTP_AUTHORIZATION=f'Bearer {raw_key}',
            **headers,
        )
        self.assertIn(
            token_resp.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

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
