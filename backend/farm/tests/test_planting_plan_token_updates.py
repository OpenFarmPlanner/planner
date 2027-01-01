"""Changing planned planting plans through API tokens under the token contract (#2695)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.utils import timezone
from rest_framework import status
from rest_framework.settings import api_settings
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from farm.models import (
    BatchOperation,
    Crop,
    CropGrowingMethod,
    CropTimingWindow,
    EntityRevision,
    HarvestAllocation,
    HarvestRecord,
    PlantingPlan,
    ProjectApiToken,
)
from farm.services.crop_inheritance import GeneralCropIdentityConflict
from farm.tests.test_planting_plan_import import PlantingPlanTokenTestBase
from farm.tests.test_user_write_throttle import PRODUCTION_THROTTLES


class PlantingPlanTokenUpdateTests(PlantingPlanTokenTestBase):
    """PATCH /api/planting-plans/{id}/ with a write token (#2695)."""

    def setUp(self) -> None:
        super().setUp()
        self.plan = self._plan()

    def _plan(self, **overrides: object) -> PlantingPlan:
        values: dict[str, object] = {
            'project': self.project, 'season': self.season, 'crop': self.lettuce,
            'bed': self.bed_a1, 'planting_date': date(2031, 4, 1),
            'area_usage_sqm': Decimal('4'), 'cultivation_type': 'direct_sowing',
            **overrides,
        }
        return PlantingPlan.objects.create(**values)

    def _patch(self, plan: PlantingPlan, expected: object = None, *, headers=None, **fields):
        plan.refresh_from_db()
        body = {
            'expected_updated_at': (expected or plan.updated_at).isoformat()
            if not isinstance(expected, str) else expected,
            **fields,
        }
        return self.client.patch(
            f'/api/planting-plans/{plan.pk}/', body, format='json', **(headers or self.headers),
        )

    def _session_headers(self) -> dict[str, str]:
        self.client.force_authenticate(self.user)
        return {
            'HTTP_X_PROJECT_ID': str(self.project.pk), 'HTTP_X_SEASON_ID': str(self.season.pk),
        }

    def _snapshot(self, plan: PlantingPlan) -> tuple:
        plan.refresh_from_db()
        return (
            plan.bed_id, plan.planting_date, plan.area_usage_sqm, plan.cultivation_type,
            plan.notes, plan.updated_at,
        )

    def test_update_changes_allowed_fields_as_one_undoable_entry_named_after_the_token(self):
        before = self._snapshot(self.plan)

        response = self._patch(
            self.plan, bed=self.bed_a2.pk, planting_date='2031-04-15', area_usage_sqm='5',
            cultivation_type='direct_sowing', planned_harvest_end_date='2031-07-01',
            notes='Moved by the planning script',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        for key in (
            'rotation_status', 'rotation_findings', 'companion_findings',
            'timing_window_findings', 'updated_at',
        ):
            self.assertIn(key, response.data)
        self.plan.refresh_from_db()
        self.assertEqual(
            (self.plan.bed_id, self.plan.planting_date, self.plan.area_usage_sqm,
             self.plan.harvest_end_date, self.plan.notes),
            (self.bed_a2.pk, date(2031, 4, 15), Decimal('5.00'), date(2031, 7, 1),
             'Moved by the planning script'),
        )
        batch = BatchOperation.objects.get(
            project=self.project, context__source='planting_plan_update',
        )
        self.assertEqual(batch.operation_type, BatchOperation.TYPE_CROP_IMPORT)
        self.assertEqual(batch.user_name, 'Martin')
        self.assertEqual(batch.context['origin'], {'kind': 'api_token', 'name': 'Planungsskript'})
        self.assertEqual(batch.context['updated_count'], 1)

        session_headers = self._session_headers()
        history = self.client.get('/api/history/project/', **session_headers)
        group = next(entry for entry in history.data if entry.get('batch_id') == batch.pk)
        self.assertEqual(group['actor_origin'], {'kind': 'api_token', 'name': 'Planungsskript'})
        self.assertEqual(group['batch_context']['source'], 'planting_plan_update')
        self.assertIn(
            ('planting_plan', self.plan.pk),
            [(child['object_type'], child['object_id']) for child in group['children']],
        )
        preview = self.client.post(
            f'/api/history/batch/{batch.pk}/undo-preview/', **session_headers,
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual((preview.data['created_count'], preview.data['updated_count']), (0, 1))

        reverted = self.client.post(f'/api/history/batch/{batch.pk}/revert/', **session_headers)

        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        self.assertEqual(self._snapshot(self.plan)[:5], before[:5])

    def test_undo_refuses_when_the_plan_was_edited_later(self):
        self.assertEqual(self._patch(self.plan, notes='By the script').status_code, 200)
        batch = BatchOperation.objects.get(context__source='planting_plan_update')
        session_headers = self._session_headers()
        edited = self.client.patch(
            f'/api/planting-plans/{self.plan.pk}/', {'notes': 'By hand'}, format='json',
            **session_headers,
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)

        reverted = self.client.post(f'/api/history/batch/{batch.pk}/revert/', **session_headers)

        self.assertEqual(reverted.status_code, status.HTTP_409_CONFLICT, reverted.data)
        self.assertEqual(reverted.data['code'], 'crop_import_undo_conflict')
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.notes, 'By hand')

    def test_session_updates_behave_as_before(self):
        session_headers = self._session_headers()
        self._plan(bed=self.bed_a2, area_usage_sqm=Decimal('10'))

        response = self.client.patch(
            f'/api/planting-plans/{self.plan.pk}/',
            {'bed': self.bed_a2.pk, 'rotation_conflict_accepted': True, 'crop': self.tomato.pk,
             'cultivation_type': 'pre_cultivation'},
            format='json', **session_headers,
        )

        # No expected_updated_at needed, any field, and without check_bed_area
        # an over-full bed is still saved, exactly as before #2695.
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.plan.refresh_from_db()
        self.assertEqual((self.plan.bed_id, self.plan.crop_id), (self.bed_a2.pk, self.tomato.pk))
        self.assertTrue(self.plan.rotation_conflict_accepted)
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())
        revision = EntityRevision.objects.filter(
            project=self.project, entity_type='planting_plan', object_id=self.plan.pk,
        ).latest('created_at')
        self.assertIsNone(revision.batch_operation_id)
        history = self.client.get('/api/history/project/', **session_headers)
        flat = next(entry for entry in history.data if entry.get('history_id') == revision.pk)
        self.assertNotIn('actor_origin', flat)

    def test_bed_capacity_blocks_bed_date_and_area_changes(self):
        self._plan(bed=self.bed_a2, planting_date=date(2031, 5, 1), area_usage_sqm=Decimal('10'))
        later = self._plan(bed=self.bed_a2, planting_date=date(2031, 9, 1))
        cases = {
            'bed': (self.plan, {'bed': self.bed_a2.pk, 'planting_date': '2031-05-01'}),
            'date': (later, {'planting_date': '2031-05-01'}),
            'area': (self.plan, {'area_usage_sqm': '13'}),
        }

        for name, (plan, change) in cases.items():
            with self.subTest(name):
                before = self._snapshot(plan)
                response = self._patch(plan, **change)
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'bed_capacity_exceeded')
                self.assertIn('suggest_beds', response.data['detail'])
                self.assertIn('capacity', response.data)
                self.assertEqual(self._snapshot(plan), before)
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())

    def test_capacity_check_runs_without_check_bed_area_and_fitting_changes_pass(self):
        response = self._patch(self.plan, area_usage_sqm='12')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertNotIn('capacity_warning', response.data)

    def test_save_rule_guard_rolls_back_an_update_the_serializer_let_through(self):
        before = self._snapshot(self.plan)
        with patch(
            'farm.planning.serializers.PlantingPlanSerializer._check_planned_bed_area',
            return_value=None,
        ):
            response = self._patch(self.plan, area_usage_sqm='13')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'bed_capacity_exceeded')
        self.assertEqual(response.data['capacity']['requested_area_sqm'], 13.0)
        self.assertEqual(self._snapshot(self.plan), before)
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())

    def test_outdated_updated_at_changes_nothing_and_returns_the_current_state(self):
        self.plan.refresh_from_db()
        read_at = self.plan.updated_at
        session_headers = self._session_headers()
        edited = self.client.patch(
            f'/api/planting-plans/{self.plan.pk}/', {'notes': 'Changed in the app'},
            format='json', **session_headers,
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK, edited.data)
        self.client.force_authenticate(None)
        before = self._snapshot(self.plan)

        stale = self._patch(self.plan, read_at, planting_date='2031-04-20')

        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT, stale.data)
        self.assertEqual(stale.data['code'], 'planting_plan_changed')
        self.assertIn('expected_updated_at', stale.data['detail'])
        self.assertEqual(stale.data['current']['id'], self.plan.pk)
        self.assertEqual(stale.data['current']['notes'], 'Changed in the app')
        self.assertEqual(self._snapshot(self.plan), before)
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())

        retried = self._patch(
            self.plan, stale.data['current']['updated_at'], planting_date='2031-04-20',
        )
        self.assertEqual(retried.status_code, status.HTTP_200_OK, retried.data)

    def test_expected_updated_at_and_one_change_are_required(self):
        missing = self.client.patch(
            f'/api/planting-plans/{self.plan.pk}/', {'notes': 'x'}, format='json',
            **self.headers,
        )
        nothing = self._patch(self.plan)

        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST, missing.data)
        self.assertIn('expected_updated_at', missing.data)
        self.assertEqual(nothing.status_code, status.HTTP_400_BAD_REQUEST, nothing.data)
        self.assertIn('Send at least one field', str(nothing.data))

    def test_every_refused_field_names_the_next_step(self):
        before = self._snapshot(self.plan)
        cases = {
            'crop': ({'crop': self.tomato.pk}, 'field_not_allowed', 'in the app'),
            'season': ({'season': self.previous_season.pk}, 'field_not_allowed', 'in the app'),
            'clearing_date': ({'clearing_date': '2031-09-01'}, 'field_not_allowed', 'in the app'),
            'layout': ({'layout': None}, 'field_not_allowed', 'in the app'),
            'rows': ({'row_count': 3}, 'field_not_allowed', 'in the app'),
            'individual_positions': (
                {'individual_positions': []}, 'field_not_allowed', 'in the app',
            ),
            'area_input_value': (
                {'area_input_value': 4, 'area_input_unit': 'M2'}, 'field_not_allowed',
                'in the app',
            ),
            'planned_sowing_date': (
                {'planned_sowing_date': '2031-03-01'}, 'field_not_allowed', 'in the app',
            ),
            'rotation_conflict_accepted': (
                {'rotation_conflict_accepted': True}, 'rotation_conflict_accepted_not_allowed',
                'decided in the app',
            ),
            'actual_sowing_date': (
                {'actual_sowing_date': '2031-04-02'}, 'actual_dates_not_allowed',
                'send planned dates only',
            ),
            'actual_harvest_start_date': (
                {'actual_harvest_start_date': '2031-06-02'}, 'actual_dates_not_allowed',
                'send planned dates only',
            ),
            'recorded_harvest_end_date': (
                {'recorded_harvest_end_date': '2031-06-20'}, 'actual_dates_not_allowed',
                'send planned dates only',
            ),
        }

        for name, (fields, code, next_step) in cases.items():
            with self.subTest(name):
                response = self._patch(self.plan, notes='ignored?', **fields)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertEqual(response.data['code'], code)
                self.assertIn(next_step, response.data['detail'])
                self.assertTrue(set(response.data['fields']) <= set(fields))
        for name, fields in {
            'bed': {'bed': None}, 'planting_date': {'planting_date': None},
            'area': {'area_usage_sqm': None}, 'zero_area': {'area_usage_sqm': '0'},
            'cultivation_type': {'cultivation_type': 'greenhouse'},
        }.items():
            with self.subTest(name):
                response = self._patch(self.plan, **fields)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertIn(next(iter(fields)), response.data)
        self.assertEqual(self._snapshot(self.plan), before)

    def test_a_token_sets_changes_and_clears_the_growing_method_like_the_app(self):
        onion = Crop.objects.create(
            project=self.project, name='Zwiebel',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            growth_duration_days=100, harvest_duration_days=10,
        )
        seed = CropGrowingMethod.objects.create(
            crop=onion, name='Saatzwiebel', cultivation_type='direct_sowing',
            growth_duration_days=140,
        )
        sets = CropGrowingMethod.objects.create(
            crop=onion, name='Steckzwiebel', cultivation_type='pre_cultivation',
            growth_duration_days=60,
        )
        plan = self._plan(crop=onion)

        def state() -> tuple:
            plan.refresh_from_db()
            return plan.growing_method_id, plan.cultivation_type, plan.harvest_date

        response = self._patch(plan, growing_method=sets.pk)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['growing_method_name'], 'Steckzwiebel')
        self.assertEqual(state(), (sets.pk, 'pre_cultivation', date(2031, 5, 31)))
        # A cultivation type the method does not fit clears it: the last change wins.
        self.assertEqual(self._patch(plan, cultivation_type='direct_sowing').status_code, 200)
        self.assertEqual(state(), (None, 'direct_sowing', date(2031, 7, 10)))
        self.assertEqual(self._patch(plan, growing_method=seed.pk).status_code, 200)
        self.assertEqual(state(), (seed.pk, 'direct_sowing', date(2031, 8, 19)))
        self.assertEqual(self._patch(plan, growing_method=None).status_code, 200)
        self.assertEqual(state(), (None, 'direct_sowing', date(2031, 7, 10)))

        other_crop = CropGrowingMethod.objects.create(
            crop=self.lettuce, name='Schnittsalat', cultivation_type='direct_sowing',
        )
        foreign = CropGrowingMethod.objects.create(
            crop=self.foreign_crop, name='Fremd', cultivation_type='direct_sowing',
        )
        for name, fields, key, code in (
            ('another crop', {'growing_method': other_crop.pk}, 'growing_method',
             'growing_method_not_offered'),
            ('another project', {'growing_method': foreign.pk}, 'growing_method', 'does_not_exist'),
            ('unknown', {'growing_method': 999_999}, 'growing_method', 'does_not_exist'),
            ('zero', {'growing_method': 0}, 'growing_method', 'min_value'),
            ('mismatch', {'growing_method': sets.pk, 'cultivation_type': 'direct_sowing'},
             'cultivation_type', 'growing_method_cultivation_type_mismatch'),
        ):
            with self.subTest(name):
                response = self._patch(plan, **fields)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertEqual(response.data[key][0].code, code)
                self.assertEqual(state(), (None, 'direct_sowing', date(2031, 7, 10)))

    def test_plans_with_recorded_work_individual_plants_or_a_layout_are_changed_in_the_app(self):
        harvested = self._plan(planting_date=date(2031, 3, 1))
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.lettuce, date=date(2031, 5, 1),
            quantity=Decimal('2'), unit='kg',
        )
        HarvestAllocation.objects.create(
            project=self.project, planting_plan=harvested, harvest=harvest, quantity=Decimal('2'),
        )
        plans = {
            'actual_dates': (self._plan(actual_sowing_date=date(2031, 4, 2)), 'recorded_work'),
            'harvest': (harvested, 'recorded_work'),
            'individual': (
                self._plan(individual_bed=True, area_usage_sqm=None), 'individual',
            ),
            'layout': (
                self._plan(layout={
                    'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 1,
                }),
                'layout',
            ),
            'direct_area': (
                self._plan(bed=None, parcel=self.field_a, direct_area=True), 'layout',
            ),
        }

        for name, (plan, reason) in plans.items():
            with self.subTest(name):
                before = self._snapshot(plan)
                response = self._patch(plan, notes='Changed by the script')
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'planting_plan_changed_in_app_only')
                self.assertEqual(response.data['reason'], reason)
                self.assertIn('in the app', response.data['detail'])
                self.assertEqual(self._snapshot(plan), before)

    def test_a_placed_plan_moves_to_a_bed_only_with_its_layout(self):
        layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 1}
        for bed in (self.bed_a1, self.bed_a2):
            bed.width_m, bed.length_m = Decimal('2'), Decimal('10')
            bed.save()
        plan = self._plan(layout=layout)

        moved = self._patch(plan, bed=self.bed_a2.pk)
        self.assertEqual(moved.status_code, status.HTTP_200_OK, moved.data)
        plan.refresh_from_db()
        self.assertEqual((plan.bed_id, plan.layout), (self.bed_a2.pk, layout))
        batch = BatchOperation.objects.get(project=self.project)
        self.assertEqual(batch.context['source'], 'planting_plan_update')

        self.bed_a1.width_m = None
        self.bed_a1.save()
        before = self._snapshot(plan)
        for extra, code in (
            ({}, 'layout_move_bed_unmeasured'),
            # A token cannot confirm the removal.
            ({'allow_placement_removal': True}, None),
        ):
            refused = self._patch(plan, bed=self.bed_a1.pk, **extra)
            if code is None:
                self.assertEqual(refused.data['code'], 'field_not_allowed', refused.data)
            else:
                self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT, refused.data)
                self.assertEqual(refused.data['code'], 'planting_plan_changed_in_app_only')
                self.assertEqual(refused.data['reason'], 'layout')
                self.assertEqual(refused.data['placement_code'], code)
            self.assertEqual(self._snapshot(plan), before)

    def test_a_placed_plan_with_recorded_work_stays_in_the_app(self):
        plan = self._plan(
            actual_sowing_date=date(2031, 4, 2),
            layout={'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 1},
        )

        response = self._patch(plan, bed=self.bed_a2.pk)

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['reason'], 'recorded_work')

    def test_area_of_a_row_plan_follows_its_rows(self):
        rows = self._plan(row_count=3, row_length_m=Decimal('4'))

        area = self._patch(rows, area_usage_sqm='6')
        notes = self._patch(rows, notes='Rows stay')

        self.assertEqual(area.status_code, status.HTTP_409_CONFLICT, area.data)
        self.assertEqual(area.data['code'], 'area_follows_rows')
        self.assertIn('in the app', area.data['detail'])
        self.assertEqual(notes.status_code, status.HTTP_200_OK, notes.data)

    def test_rotation_and_timing_findings_are_returned_and_never_block(self):
        PlantingPlan.objects.create(
            project=self.project, season=self.previous_season, crop=self.tomato, bed=self.bed_a2,
            planting_date=date(2030, 5, 1), area_usage_sqm=Decimal('4'),
        )
        CropTimingWindow.objects.create(
            crop=self.lettuce, kind='direct_sowing', unit='decade',
            start_month=3, start_decade=1, end_month=5, end_decade=3,
        )
        # Accepted in the app for its old bed; moving it resets the acceptance.
        tomato = self._plan(
            crop=self.tomato, cultivation_type='pre_cultivation', planting_date=date(2031, 5, 10),
            rotation_conflict_accepted_at=timezone.now(), rotation_conflict_accepted_by=self.user,
        )

        rotation = self._patch(tomato, bed=self.bed_a2.pk)
        timing = self._patch(self.plan, planting_date='2031-08-01')

        self.assertEqual(rotation.status_code, status.HTTP_200_OK, rotation.data)
        self.assertEqual(rotation.data['rotation_status'], 'conflict')
        self.assertTrue(rotation.data['rotation_findings'])
        self.assertFalse(rotation.data['rotation_conflict_accepted'])
        self.assertEqual(timing.status_code, status.HTTP_200_OK, timing.data)
        finding = timing.data['timing_window_findings'][0]
        self.assertEqual((finding['kind'], finding['date']), ('direct_sowing', '2031-08-01'))

    def test_other_projects_plans_beds_and_seasons_are_refused(self):
        foreign_plan = PlantingPlan.objects.create(
            project=self.other_project, season=self.foreign_season, crop=self.foreign_crop,
            bed=self.foreign_bed, planting_date=date(2031, 4, 1), area_usage_sqm=Decimal('4'),
        )
        before = self._snapshot(self.plan)

        foreign = self._patch(foreign_plan, notes='Taken over')
        foreign_bed = self._patch(self.plan, bed=self.foreign_bed.pk)
        foreign_season = self._patch(
            self.plan, notes='x',
            headers={**self.headers, 'HTTP_X_SEASON_ID': str(self.foreign_season.pk)},
        )

        self.assertEqual(foreign.status_code, status.HTTP_404_NOT_FOUND, foreign.data)
        self.assertEqual(foreign_bed.status_code, status.HTTP_400_BAD_REQUEST, foreign_bed.data)
        self.assertIn('bed', foreign_bed.data)
        self.assertEqual(foreign_season.status_code, status.HTTP_404_NOT_FOUND)
        foreign_plan.refresh_from_db()
        self.assertEqual(foreign_plan.notes, '')
        self.assertEqual(self._snapshot(self.plan), before)

    def test_read_token_cannot_update(self):
        _, raw = ProjectApiToken.create_token(
            project=self.project, user=self.user, name='Reader', scope=ProjectApiToken.SCOPE_READ,
        )

        response = self._patch(
            self.plan, notes='x',
            headers={**self.headers, 'HTTP_AUTHORIZATION': f'Bearer {raw}'},
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_busy_project_lock_is_retryable_for_tokens_only(self):
        busy = GeneralCropIdentityConflict()
        with patch('farm.history.project_restore.ensure_project_checkpoint', side_effect=busy):
            refused = self._patch(self.plan, notes='x')
            session = self.client.patch(
                f'/api/planting-plans/{self.plan.pk}/', {'notes': 'y'}, format='json',
                **self._session_headers(),
            )
        self.client.force_authenticate(None)
        retried = self._patch(self.plan, notes='x')

        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused.data['code'], 'layout_allocation_busy')
        self.assertEqual(session.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(session.data['code'], 'crop_name_conflict')
        self.assertEqual(retried.status_code, status.HTTP_200_OK, retried.data)

    def test_token_updates_draw_on_the_owners_write_budget(self):
        merged_rates = {**api_settings.DEFAULT_THROTTLE_RATES, 'user_write_burst': '1/minute'}
        with (
            patch.object(APIView, 'throttle_classes', PRODUCTION_THROTTLES),
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', merged_rates),
        ):
            first = self._patch(self.plan, notes='first')
            second = self._patch(self.plan, notes='second')

        self.assertEqual(first.status_code, status.HTTP_200_OK, first.data)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.notes, 'first')
