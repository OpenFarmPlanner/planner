"""No write path stores an actual date that lies in the future (#3205)."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from rest_framework import status

from farm.models import Crop, PlantingPlan, Season
from farm.services.actual_dates import latest_actual_date
from farm.tests.api_base import ProjectApiTestCase
from farm.tests.test_planting_plan_import import (
    APPLY_URL,
    PREVIEW_URL,
    PlantingPlanTokenTestBase,
)

PLANS = '/openfarmplanner/api/planting-plans/'
NOW = datetime(2026, 6, 1, 10, 30, tzinfo=UTC)
# 10:30 UTC is already the next morning at UTC+14.
LATEST = date(2026, 6, 2)
FUTURE = LATEST + timedelta(days=1)
CODE = 'actual_date_in_future'


class PinnedClockMixin:
    def setUp(self) -> None:
        super().setUp()
        clock = patch('farm.services.actual_dates.latest_actual_date', return_value=LATEST)
        clock.start()
        self.addCleanup(clock.stop)


class LatestActualDateTests(ProjectApiTestCase):
    def test_the_day_is_the_one_in_the_time_zone_furthest_ahead(self) -> None:
        for moment, expected in (
            (datetime(2026, 6, 1, 9, 59, tzinfo=UTC), date(2026, 6, 1)),
            (datetime(2026, 6, 1, 10, 0, tzinfo=UTC), date(2026, 6, 2)),
        ):
            with self.subTest(moment=moment), patch(
                'farm.services.actual_dates.django_timezone.now', return_value=moment,
            ):
                self.assertEqual(latest_actual_date(), expected)

    def test_a_date_only_the_users_time_zone_has_reached_is_accepted(self) -> None:
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            project=self.project, season=season, crop=self.crop, bed=self.bed,
            planting_date=date(2026, 6, 1), area_usage_sqm=1,
        )
        with patch('farm.services.actual_dates.django_timezone.now', return_value=NOW):
            tomorrow_in_utc = self.client.patch(
                f'{PLANS}{plan.pk}/', {'actual_sowing_date': str(LATEST)}, format='json',
            )
            nobodys_today = self.client.patch(
                f'{PLANS}{plan.pk}/', {'actual_sowing_date': str(FUTURE)}, format='json',
            )
        self.assertEqual(tomorrow_in_utc.status_code, 200, tomorrow_in_utc.data)
        self.assertEqual(nobodys_today.status_code, 400, nobodys_today.data)
        plan.refresh_from_db()
        self.assertEqual(plan.actual_sowing_date, LATEST)


class FutureActualDateWriteTests(PinnedClockMixin, ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )

    def _plan(self, **values: object) -> PlantingPlan:
        return PlantingPlan.objects.create(**{
            'project': self.project, 'season': self.season, 'crop': self.crop, 'bed': self.bed,
            'planting_date': date(2026, 5, 1), 'area_usage_sqm': Decimal('1'), **values,
        })

    def _perennial(self, **values: object) -> PlantingPlan:
        crop = Crop.objects.create(
            project=self.project, name='Perennial trial', life_cycle='perennial',
            planning_type='perennial', standing_time_years=10, annual_harvest_window='03-01/12-20',
        )
        return self._plan(
            crop=crop, planting_date=date(2025, 3, 15), clearing_date=date(2030, 8, 1), **values,
        )

    def _assert_refused(self, response, *fields: str) -> None:
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], 'validation_error')
        for field in fields:
            self.assertEqual(response.data['field_errors'][field], [{'code': CODE}])

    def _harvest_patch(self, plan: PlantingPlan, **data: object):
        return self.client.patch(
            f'{PLANS}{plan.pk}/harvest-actual-dates/?record_season={self.season.pk}',
            data, format='json',
        )

    def test_create_refuses_every_future_actual_date(self) -> None:
        for field in sorted(PlantingPlan.ACTUAL_DATE_FIELDS):
            with self.subTest(field=field):
                response = self.client.post(
                    PLANS,
                    {'crop': self.crop.pk, 'bed': self.bed.pk, 'planting_date': '2026-05-01',
                     'area_usage_sqm': 1, field: str(FUTURE)},
                    format='json', HTTP_X_SEASON_ID=str(self.season.pk),
                )
                self._assert_refused(response, field)
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists())

    def test_updates_refuse_every_future_actual_date_and_accept_today(self) -> None:
        for method in ('patch', 'put'):
            for field in sorted(PlantingPlan.ACTUAL_DATE_FIELDS):
                with self.subTest(method=method, field=field):
                    plan = self._plan()
                    data: dict[str, object] = {field: str(FUTURE)}
                    if method == 'put':
                        data |= {'crop': self.crop.pk, 'bed': self.bed.pk,
                                 'planting_date': '2026-05-01', 'area_usage_sqm': 1}
                    response = getattr(self.client, method)(
                        f'{PLANS}{plan.pk}/', data, format='json',
                    )
                    self._assert_refused(response, field)
                    plan.refresh_from_db()
                    self.assertIsNone(getattr(plan, field))
                    plan.delete()
        plan = self._plan()
        today = {field: str(LATEST) for field in PlantingPlan.ACTUAL_DATE_FIELDS}
        response = self.client.patch(f'{PLANS}{plan.pk}/', today, format='json')
        self.assertEqual(response.status_code, 200, response.data)

    def test_a_stored_future_date_repeated_unchanged_passes(self) -> None:
        stored = {field: FUTURE for field in PlantingPlan.ACTUAL_DATE_FIELDS}
        plan = self._plan(**stored)

        notes = self.client.patch(f'{PLANS}{plan.pk}/', {'notes': 'Watered'}, format='json')
        repeated = self.client.put(
            f'{PLANS}{plan.pk}/',
            {'crop': self.crop.pk, 'bed': self.bed.pk, 'planting_date': '2026-05-01',
             'area_usage_sqm': 2, 'notes': 'Watered',
             **{field: str(value) for field, value in stored.items()}},
            format='json',
        )
        moved = self.client.patch(
            f'{PLANS}{plan.pk}/', {'actual_sowing_date': str(FUTURE + timedelta(days=1))},
            format='json',
        )

        self.assertEqual(notes.status_code, 200, notes.data)
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self._assert_refused(moved, 'actual_sowing_date')
        plan.refresh_from_db()
        self.assertEqual(plan.actual_sowing_date, FUTURE)
        self.assertEqual(plan.area_usage_sqm, Decimal('2'))

    def test_harvest_date_action_refuses_future_dates_of_a_one_off_harvest(self) -> None:
        plan = self._plan()

        response = self._harvest_patch(plan, start_date=str(FUTURE), end_date=str(FUTURE))

        self._assert_refused(response, 'start_date', 'end_date')
        plan.refresh_from_db()
        self.assertIsNone(plan.actual_harvest_start_date)
        self.assertIsNone(plan.recorded_harvest_end_date)

        plan.actual_harvest_start_date = FUTURE
        plan.save(update_fields=['actual_harvest_start_date'])
        repeated = self._harvest_patch(plan, start_date=str(FUTURE), end_date=str(LATEST))
        # The stored start passes; only the order rule applies to the new end.
        self.assertEqual(repeated.status_code, 400, repeated.data)
        self.assertNotIn(CODE, str(repeated.data))
        alone = self._harvest_patch(plan, start_date=str(FUTURE))
        self.assertEqual(alone.status_code, 200, alone.data)

    def test_recurring_harvest_occurrences_refuse_future_dates(self) -> None:
        plan = self._perennial()

        action = self._harvest_patch(plan, year=2026, start_date=str(FUTURE))
        self._assert_refused(action, 'start_date')
        today = self._harvest_patch(plan, year=2026, start_date=str(LATEST))
        self.assertEqual(today.status_code, 200, today.data)

        # The older plan PATCH reaches the same occurrence.
        legacy = self.client.patch(
            f'{PLANS}{plan.pk}/', {'recorded_harvest_end_date': str(FUTURE)}, format='json',
        )
        self._assert_refused(legacy, 'recorded_harvest_end_date')
        plan.refresh_from_db()
        self.assertIsNone(plan.recorded_harvest_end_date)

    def test_recurring_harvest_occurrence_repeats_its_stored_future_date(self) -> None:
        plan = self._perennial(harvest_occurrence_actuals={'occurrences': {
            '2026': {'start_date': str(FUTURE), 'end_date': None},
        }})

        response = self._harvest_patch(
            plan, year=2026, start_date=str(FUTURE), end_date=None,
        )

        self.assertEqual(response.status_code, 200, response.data)


class FutureActualDateImportTests(PinnedClockMixin, PlantingPlanTokenTestBase):
    """Spreadsheet import preview and apply, and the token and MCP contract."""

    COLUMNS = (
        'actual_planting_date', 'actual_sowing_date', 'actual_transplanting_date',
        'actual_harvest_start', 'actual_harvest_end',
    )

    def setUp(self) -> None:
        super().setUp()
        self.current = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )

    def _row(self, **values: object) -> dict[str, object]:
        return {
            'parcel': 'Parcel A', 'bed': 'Bed 2', 'crop': 'Kopfsalat',
            'planned_planting_date': '2026-05-01', 'area_usage_sqm': 4, **values,
        }

    def _post(self, url: str, rows: list[dict[str, object]], **body: object):
        self.client.force_authenticate(self.user)
        return self.client.post(
            url, {'plans': rows, **body}, format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk), HTTP_X_SEASON_ID=str(self.current.pk),
        )

    def test_preview_and_apply_name_each_future_actual_date_column(self) -> None:
        for column in self.COLUMNS:
            with self.subTest(column=column):
                rows = [self._row(**{column: str(FUTURE)})]
                preview = self._post(PREVIEW_URL, rows)
                applied = self._post(APPLY_URL, rows, request_id=str(uuid4()))

                self.assertEqual(preview.status_code, 200, preview.data)
                (item,) = preview.data['items']
                self.assertEqual(item['status'], 'error')
                (issue,) = [error for error in item['errors'] if error['code'] == CODE]
                self.assertEqual(issue['field'], column)
                self.assertEqual(issue['params'], {'date': str(FUTURE)})
                self.assertEqual(applied.status_code, 409, applied.data)
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists())

    def test_import_accepts_an_actual_date_of_today(self) -> None:
        response = self._post(
            APPLY_URL, [self._row(actual_planting_date=str(LATEST))], request_id=str(uuid4()),
        )

        self.assertEqual(response.status_code, 200, response.data)
        plan = PlantingPlan.objects.get(project=self.project)
        self.assertEqual(plan.actual_sowing_date, LATEST)

    def test_history_row_does_not_record_a_harvest_date_still_ahead(self) -> None:
        rows = [self._row(
            planned_planting_date=None, actual_planting_date='2026-04-01',
            planned_harvest_start='2026-05-20', planned_harvest_end=str(FUTURE),
        )]

        preview = self._post(PREVIEW_URL, rows)
        applied = self._post(APPLY_URL, rows, request_id=str(uuid4()))

        (item,) = preview.data['items']
        self.assertEqual(
            [(issue['code'], issue['field']) for issue in item['warnings']
             if issue['code'] == 'future_harvest_date_not_recorded'],
            [('future_harvest_date_not_recorded', 'planned_harvest_end')],
        )
        self.assertEqual(applied.status_code, 200, applied.data)
        plan = PlantingPlan.objects.get(project=self.project)
        self.assertEqual(plan.actual_harvest_start_date, date(2026, 5, 20))
        self.assertIsNone(plan.recorded_harvest_end_date)

    def test_token_writes_refuse_future_actual_dates(self) -> None:
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.current, crop=self.lettuce, bed=self.bed_a1,
            planting_date=date(2026, 5, 1), area_usage_sqm=Decimal('4'),
        )
        headers = {**self.headers, 'HTTP_X_SEASON_ID': str(self.current.pk)}

        patched = self.client.patch(
            f'/api/planting-plans/{plan.pk}/',
            {'expected_updated_at': plan.updated_at.isoformat(),
             'actual_sowing_date': str(FUTURE)},
            format='json', **headers,
        )
        imported = self.client.post(
            APPLY_URL,
            {'plans': [self._row(actual_planting_date=str(FUTURE))], 'request_id': str(uuid4())},
            format='json', **headers,
        )

        self.assertEqual(patched.status_code, 400, patched.data)
        self.assertEqual(patched.data['code'], 'actual_dates_not_allowed')
        self.assertEqual(imported.status_code, 409, imported.data)
        codes = {issue['code'] for issue in imported.data['preview']['items'][0]['errors']}
        self.assertLessEqual({CODE, 'actual_dates_not_allowed'}, codes)
        plan.refresh_from_db()
        self.assertIsNone(plan.actual_sowing_date)
