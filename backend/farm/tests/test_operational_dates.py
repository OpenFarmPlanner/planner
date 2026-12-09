"""The operational schedule of plans recorded with actual field dates (#2371)."""

from datetime import date
from decimal import Decimal

from farm.models import Crop, PlantingPlan, Season
from farm.services.operational_dates import operational_dates, recorded_field_start
from farm.tests.api_base import ProjectApiTestCase

PLANS = '/openfarmplanner/api/planting-plans/'
YIELD_CALENDAR = '/openfarmplanner/api/yield-calendar/'


class OperationalDatesTest(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 3, 1), end_date=date(2027, 2, 28),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        self.lettuce = Crop.objects.create(
            project=self.project, name='Lettuce', growth_duration_days=60,
            harvest_duration_days=10, harvest_method='per_sqm', expected_yield=Decimal('2'),
            cultivation_types=['direct_sowing', 'pre_cultivation'],
        )

    def create(self, **data):
        payload = {'crop': self.lettuce.pk, 'bed': self.bed.pk, 'area_usage_sqm': '5', **data}
        return self.client.post(PLANS, payload, format='json')

    def test_field_start_depends_on_the_cultivation_type(self):
        plan = PlantingPlan(
            crop=self.lettuce, actual_sowing_date=date(2026, 3, 2),
            actual_transplanting_date=date(2026, 4, 2),
        )
        for cultivation, expected in (
            ('direct_sowing', date(2026, 3, 2)),
            ('pre_cultivation', date(2026, 4, 2)),
            ('purchased_transplant', date(2026, 4, 2)),
        ):
            with self.subTest(cultivation=cultivation):
                plan.cultivation_type = cultivation
                self.assertEqual(recorded_field_start(plan), expected)
        plan.cultivation_type, plan.actual_transplanting_date = 'pre_cultivation', None
        self.assertIsNone(recorded_field_start(plan))
        self.assertEqual(operational_dates(plan), (None, None, None))

    def test_actual_only_plans_save_without_a_planned_start_and_take_part(self):
        for cultivation, field in (
            ('direct_sowing', 'actual_sowing_date'),
            ('pre_cultivation', 'actual_transplanting_date'),
            ('purchased_transplant', 'actual_transplanting_date'),
        ):
            with self.subTest(cultivation=cultivation):
                created = self.create(cultivation_type=cultivation, **{field: '2026-04-05'})
                self.assertEqual(created.status_code, 201, created.data)
                body = created.json()
                self.assertIsNone(body['planting_date'])
                self.assertIsNone(body['harvest_date'])
                self.assertEqual(body['operational_start_date'], '2026-04-05')
                self.assertEqual(body['operational_harvest_start_date'], '2026-06-04')
                self.assertEqual(body['operational_harvest_end_date'], '2026-06-14')
                self.assertEqual(body['bed_layout_period']['start'], '2026-04-05')
                PlantingPlan.objects.filter(pk=body['id']).delete()

    def test_nursery_sowing_alone_does_not_occupy_the_bed(self):
        created = self.create(cultivation_type='pre_cultivation', actual_sowing_date='2026-03-05')
        self.assertEqual(created.status_code, 201, created.data)
        self.assertIsNone(created.json()['operational_start_date'])
        self.assertIsNone(created.json()['bed_layout_period'])

    def test_a_later_actual_start_moves_the_schedule_and_clearing_it_restores_the_plan(self):
        created = self.create(cultivation_type='direct_sowing', planting_date='2026-04-01')
        self.assertEqual(created.status_code, 201, created.data)
        url = f"{PLANS}{created.json()['id']}/"
        later = self.client.patch(url, {'actual_sowing_date': '2026-04-11'}, format='json')
        self.assertEqual(later.status_code, 200, later.data)
        self.assertEqual(
            [later.json()[key] for key in ('planting_date', 'harvest_date', 'harvest_end_date')],
            ['2026-04-01', '2026-05-31', '2026-06-10'],
        )
        self.assertEqual(
            [later.json()[f'operational_{key}'] for key in (
                'start_date', 'harvest_start_date', 'harvest_end_date',
            )],
            ['2026-04-11', '2026-06-10', '2026-06-20'],
        )
        cleared = self.client.patch(url, {'actual_sowing_date': None}, format='json')
        self.assertEqual(cleared.status_code, 200, cleared.data)
        self.assertEqual(cleared.json()['operational_start_date'], '2026-04-01')
        self.assertEqual(cleared.json()['operational_harvest_end_date'], '2026-06-10')

    def test_the_forecast_includes_an_actual_only_plan(self):
        created = self.create(cultivation_type='direct_sowing', actual_sowing_date='2026-04-05')
        self.assertEqual(created.status_code, 201, created.data)
        weeks = self.client.get(YIELD_CALENDAR).json()
        total = sum(Decimal(str(crop['yield'])) for week in weeks for crop in week['crops'])
        self.assertEqual(total, Decimal(10))

    def test_a_new_actual_only_plan_is_offered_the_season_of_its_recorded_start(self):
        earlier = Season.objects.create(
            project=self.project, start_date=date(2025, 3, 1), end_date=date(2026, 2, 28),
        )
        offered = self.create(cultivation_type='direct_sowing', actual_sowing_date='2025-10-05')
        self.assertEqual(offered.status_code, 409, offered.data)
        self.assertEqual(offered.json()['code'], 'recorded_start_in_other_season')
        self.assertEqual(offered.json()['season']['id'], str(earlier.pk))
        self.assertFalse(PlantingPlan.objects.exists())

        moved = self.create(
            cultivation_type='direct_sowing', actual_sowing_date='2025-10-05', season=earlier.pk,
        )
        self.assertEqual(moved.status_code, 201, moved.data)
        self.assertEqual(moved.json()['season'], earlier.pk)
        kept = self.create(
            cultivation_type='direct_sowing', actual_sowing_date='2025-10-05', confirm_season=True,
        )
        self.assertEqual(kept.status_code, 201, kept.data)
        self.assertEqual(kept.json()['season'], self.season.pk)
        self.assertNotIn('confirm_season', kept.json())

    def test_planned_starts_keep_the_hard_season_check(self):
        rejected = self.create(cultivation_type='direct_sowing', planting_date='2025-10-05')
        self.assertEqual(rejected.status_code, 400, rejected.data)
        self.assertIn('planting_date', rejected.json())

    def test_bulk_and_queryset_writes_keep_the_stored_schedule_current(self):
        plan = PlantingPlan.objects.create(
            project=self.project, crop=self.lettuce, bed=self.bed, season=self.season,
            cultivation_type='direct_sowing', planting_date=date(2026, 4, 1),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=date(2026, 4, 3))
        plan.refresh_from_db()
        self.assertEqual(plan.operational_start_date, date(2026, 4, 3))
        plan.actual_sowing_date = None
        PlantingPlan.objects.bulk_update([plan], ['actual_sowing_date'])
        plan.refresh_from_db()
        self.assertEqual(plan.operational_start_date, date(2026, 4, 1))
        bulk, = PlantingPlan.objects.bulk_create([PlantingPlan(
            project=self.project, crop=self.lettuce, season=self.season,
            cultivation_type='purchased_transplant', actual_transplanting_date=date(2026, 5, 1),
        )])
        bulk.refresh_from_db()
        self.assertEqual(bulk.operational_start_date, date(2026, 5, 1))
        self.assertEqual(bulk.operational_harvest_start_date, date(2026, 6, 30))
