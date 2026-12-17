"""The operational schedule of plans recorded with actual field dates (#2371, #2700)."""

from datetime import date
from decimal import Decimal

from farm.models import Crop, PlantingPlan, Season, Task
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


class ExistingPlantingsTest(ProjectApiTestCase):
    """Plantings established before the first recorded season (#2700)."""

    def setUp(self):
        super().setUp()
        self.first = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.later = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.first.pk)
        # Set up with the first season, so the application knows it only from then on.
        created = self.client.post(
            '/openfarmplanner/api/beds/',
            {'name': 'Berry bed', 'field': self.field.pk, 'area_sqm': 10}, format='json',
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.berry_bed = created.json()['id']
        self.blackberry = Crop.objects.create(
            project=self.project, name='Blackberry',
            life_cycle='perennial', planning_type='perennial',
            standing_time_years=20,
            annual_harvest_window='07-15/09-15', first_harvest_delay_years=2,
            expected_yield=2, harvest_method='per_sqm', cultivation_types=['pre_cultivation'],
        )

    def record(self, crop: Crop, *, season: Season | None = None, **data):
        payload = {'crop': crop.pk, 'bed': self.berry_bed, 'area_usage_sqm': '5', **data}
        headers = {'HTTP_X_SEASON_ID': str(season.pk)} if season else {}
        return self.client.post(PLANS, payload, format='json', **headers)

    def record_blackberry(self, **data):
        return self.record(
            self.blackberry, cultivation_type='purchased_transplant',
            actual_transplanting_date='2006-01-01', **data,
        )

    def test_a_perennial_planted_before_the_first_season_keeps_its_history(self):
        created = self.record_blackberry()
        self.assertEqual(created.status_code, 201, created.data)
        body = created.json()
        self.assertEqual(body['season'], self.first.pk)
        self.assertIsNone(body['planting_date'])
        self.assertEqual(body['operational_start_date'], '2006-01-01')
        # The standing time counts from the actual establishment, not from the season.
        self.assertEqual(body['clearing_date'], '2026-01-01')
        self.assertEqual(body['clearing_date_review'], {'standing_time_end': '2026-01-01'})
        self.assertEqual(body['seasonal_harvest']['periods'], [])
        self.assertFalse(Task.objects.filter(planting_plan_id=body['id']).exists())

    def test_a_revised_clearing_date_makes_the_stand_continue_and_is_kept(self):
        plan_id = self.record_blackberry().json()['id']
        url = f'{PLANS}{plan_id}/'
        revised = self.client.patch(url, {'clearing_date': '2035-12-31'}, format='json')
        self.assertEqual(revised.status_code, 200, revised.data)
        body = revised.json()
        self.assertIsNone(body['clearing_date_review'])
        self.assertEqual(body['bed_layout_period']['occupied_end'], '2035-12-31')
        # Bearing age counts from 2006: the two-year delay does not restart in 2026.
        self.assertEqual(
            body['seasonal_harvest']['periods'],
            [{'start_date': '2026-07-15', 'end_date': '2026-09-15'}],
        )
        edited = self.client.patch(url, {'notes': 'Hedge by the fence'}, format='json')
        self.assertEqual(edited.json()['clearing_date'], '2035-12-31')
        moved = self.client.patch(url, {'actual_transplanting_date': '2006-03-01'}, format='json')
        self.assertEqual(moved.json()['clearing_date'], '2035-12-31')

        later = self.client.get(PLANS, HTTP_X_SEASON_ID=str(self.later.pk)).json()['results']
        self.assertEqual([(row['id'], row['carried_over']) for row in later], [(plan_id, True)])
        self.assertEqual(
            later[0]['seasonal_harvest']['periods'],
            [{'start_date': '2027-07-15', 'end_date': '2027-09-15'}],
        )
        self.client.patch(url, {'clearing_date': '2026-10-31'}, format='json')
        cleared = self.client.get(PLANS, HTTP_X_SEASON_ID=str(self.later.pk)).json()['results']
        self.assertEqual(cleared, [])

    def test_a_young_planting_waits_for_its_first_harvest(self):
        created = self.record(
            self.blackberry, cultivation_type='purchased_transplant',
            actual_transplanting_date='2025-03-01',
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.json()['clearing_date'], '2045-03-01')
        self.assertIsNone(created.json()['clearing_date_review'])
        self.assertEqual(created.json()['seasonal_harvest']['periods'], [])

    def test_a_later_season_offers_the_first_season(self):
        offered = self.record_blackberry(season=self.later)
        self.assertEqual(offered.status_code, 409, offered.data)
        self.assertEqual(offered.json()['code'], 'recorded_start_in_other_season')
        self.assertTrue(offered.json()['before_first_season'])
        self.assertEqual(offered.json()['season']['id'], str(self.first.pk))
        kept = self.record_blackberry(season=self.later, confirm_season=True)
        self.assertEqual(kept.status_code, 201, kept.data)
        self.assertEqual(kept.json()['season'], self.later.pk)
        in_first = self.record_blackberry()
        self.assertEqual(in_first.status_code, 201, in_first.data)

    def test_annuals_show_only_their_remaining_occupancy(self):
        garlic = Crop.objects.create(
            project=self.project, name='Garlic', growth_duration_days=240, harvest_duration_days=14,
            cultivation_types=['direct_sowing'], seed_rate_direct_value=Decimal('100'),
            seed_rate_direct_unit='g_per_m2',
        )
        overwintering = self.record(
            garlic, cultivation_type='direct_sowing', actual_sowing_date='2025-10-15',
        )
        self.assertEqual(overwintering.status_code, 201, overwintering.data)
        self.assertEqual(overwintering.json()['operational_start_date'], '2025-10-15')
        self.assertEqual(overwintering.json()['occupancy_end_date'], '2026-06-26')
        ended = self.record(
            garlic, cultivation_type='direct_sowing', actual_sowing_date='2025-01-10',
        )
        self.assertEqual(ended.status_code, 201, ended.data)
        self.assertLess(ended.json()['occupancy_end_date'], self.first.start_date.isoformat())
        self.assertIsNone(ended.json()['clearing_date'])

        demand = self.client.get('/openfarmplanner/api/seed-demand/').json()
        self.assertEqual(demand['results'] if isinstance(demand, dict) else demand, [])
        self.assertFalse(Task.objects.exists())

    def test_existing_young_plants_need_no_new_young_plants(self):
        self.assertEqual(self.record_blackberry().status_code, 201)
        demand = self.client.get('/openfarmplanner/api/young-plant-demand/').json()
        self.assertEqual(demand['results'] if isinstance(demand, dict) else demand, [])

    def test_planned_starts_before_the_first_season_are_still_rejected(self):
        rejected = self.record(
            self.blackberry, cultivation_type='purchased_transplant', planting_date='2006-01-01',
        )
        self.assertEqual(rejected.status_code, 400, rejected.data)
        self.assertEqual(
            rejected.json()['field_errors']['planting_date'][0]['code'],
            'planting_date_outside_season',
        )
