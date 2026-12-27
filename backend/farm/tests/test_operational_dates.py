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
        self.assertIs(offered.json()['before_first_season'], True)
        self.assertEqual(offered.json()['season']['id'], str(self.first.pk))
        in_first_offered = self.record(
            self.blackberry, season=self.later, cultivation_type='purchased_transplant',
            actual_transplanting_date='2026-03-01',
        )
        self.assertEqual(in_first_offered.status_code, 409, in_first_offered.data)
        self.assertEqual(in_first_offered.json()['code'], 'recorded_start_in_other_season')
        self.assertIs(in_first_offered.json()['before_first_season'], False)
        self.assertEqual(in_first_offered.json()['season']['id'], str(self.first.pk))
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


class IndividualActualOnlyPlansTest(ProjectApiTestCase):
    """Actual-only individual planting plans on bed, parcel and location (#3105)."""

    def setUp(self):
        super().setUp()
        self.earlier = Season.objects.create(
            project=self.project, start_date=date(2025, 3, 1), end_date=date(2026, 2, 28),
        )
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 3, 1), end_date=date(2027, 2, 28),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        self.location.width_m, self.location.length_m = Decimal('30'), Decimal('30')
        self.location.boundary_x, self.location.boundary_y = 0, 0
        self.location.save()
        self.field.width_m, self.field.length_m = Decimal('12'), Decimal('20')
        self.field.save()
        self.other_field = self.location.fields.create(
            project=self.project, name='South Field', width_m=Decimal('10'), length_m=Decimal('10'),
        )
        self.bed.width_m, self.bed.length_m = Decimal('1.20'), Decimal('10')
        self.bed.save()
        self.berry = Crop.objects.create(
            project=self.project, name='Blackberry',
            life_cycle='perennial', planning_type='perennial',
            standing_time_years=15,
            growth_duration_days=60, harvest_duration_days=10,
            expected_yield=Decimal('2'), harvest_method='per_plant',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            estimated_canopy_diameter_m=Decimal('1.00'),
        )
        self.annual = Crop.objects.create(
            project=self.project, name='Bush Bean',
            life_cycle='annual', planning_type='annual',
            growth_duration_days=60, harvest_duration_days=10,
            expected_yield=Decimal('1.5'), harvest_method='per_plant',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            estimated_canopy_diameter_m=Decimal('0.50'),
        )

    def create_individual(self, **data):
        return self.client.post(PLANS, {'crop': self.annual.pk, **data}, format='json')

    def graphic_scene(self):
        return {
            'location': self.location.pk,
            'origin_x': 0,
            'origin_y': 0,
            'footprints': [
                {'kind': 'field', 'id': self.field.pk, 'x': 0, 'y': 0, 'width': 12, 'height': 20},
                {
                    'kind': 'field', 'id': self.other_field.pk,
                    'x': 15, 'y': 0, 'width': 10, 'height': 10,
                },
                {'kind': 'bed', 'id': self.bed.pk, 'x': 0, 'y': 0, 'width': 1.2, 'height': 10},
            ],
        }

    def test_create_actual_only_individual_on_bed_parcel_and_location(self):
        cases = (
            (
                'bed',
                {'placement_mode': 'individual_bed', 'bed': self.bed.pk},
                'direct_sowing', 'actual_sowing_date',
            ),
            (
                'parcel',
                {'placement_mode': 'individual_parcel', 'parcel': self.field.pk},
                'purchased_transplant', 'actual_transplanting_date',
            ),
            (
                'location',
                {'placement_mode': 'individual_site', 'site': self.location.pk},
                'pre_cultivation', 'actual_transplanting_date',
            ),
        )
        for label, parent, cultivation, actual_field in cases:
            with self.subTest(parent=label):
                created = self.create_individual(
                    **parent,
                    cultivation_type=cultivation,
                    planting_date=None,
                    individual_count=4,
                    **{actual_field: '2026-04-10'},
                )
                self.assertEqual(created.status_code, 201, created.data)
                body = created.json()
                self.assertIsNone(body['planting_date'])
                self.assertEqual(body[actual_field], '2026-04-10')
                self.assertEqual(body['operational_start_date'], '2026-04-10')
                self.assertEqual(body['operational_harvest_start_date'], '2026-06-09')
                self.assertEqual(body['operational_harvest_end_date'], '2026-06-19')
                self.assertEqual(body['individual_count'], 4)
                self.assertFalse(Task.objects.filter(planting_plan_id=body['id']).exists())
                PlantingPlan.objects.filter(pk=body['id']).delete()

    def test_neither_date_and_nursery_sowing_only_are_rejected(self):
        for extra in (
            {'cultivation_type': 'direct_sowing'},
            {'cultivation_type': 'purchased_transplant', 'actual_sowing_date': '2026-04-10'},
            {'cultivation_type': 'pre_cultivation', 'actual_sowing_date': '2026-03-05'},
        ):
            with self.subTest(extra=extra):
                rejected = self.create_individual(
                    placement_mode='individual_parcel', parcel=self.field.pk,
                    individual_count=4, **extra,
                )
                self.assertEqual(rejected.status_code, 400, rejected.data)
                self.assertEqual(
                    rejected.json()['field_errors']['planting_date'][0]['code'],
                    'individual_planting_date_required',
                )

    def test_clearing_planned_date_requires_recorded_start(self):
        created = self.create_individual(
            placement_mode='individual_parcel', parcel=self.field.pk,
            cultivation_type='purchased_transplant', planting_date='2026-04-10',
            individual_count=3,
        )
        self.assertEqual(created.status_code, 201, created.data)
        url = f"{PLANS}{created.json()['id']}/"

        # Cannot clear planting_date when no recorded field start exists.
        blocked = self.client.patch(url, {'planting_date': None}, format='json')
        self.assertEqual(blocked.status_code, 400, blocked.data)
        self.assertEqual(
            blocked.json()['field_errors']['planting_date'][0]['code'],
            'individual_planting_date_required',
        )

        # Once a recorded start exists, clearing planting_date succeeds and keeps it empty.
        recorded = self.client.patch(
            url, {'actual_transplanting_date': '2026-04-12'}, format='json',
        )
        self.assertEqual(recorded.status_code, 200, recorded.data)
        cleared = self.client.patch(url, {'planting_date': None}, format='json')
        self.assertEqual(cleared.status_code, 200, cleared.data)
        self.assertIsNone(cleared.json()['planting_date'])
        self.assertEqual(cleared.json()['actual_transplanting_date'], '2026-04-12')
        self.assertEqual(cleared.json()['operational_start_date'], '2026-04-12')

        # Cannot clear both at once via serializer update.
        both = self.client.patch(
            url, {'planting_date': None, 'actual_transplanting_date': None}, format='json',
        )
        self.assertEqual(both.status_code, 400, both.data)
        self.assertEqual(
            both.json()['field_errors']['planting_date'][0]['code'],
            'individual_planting_date_required',
        )

    def test_outside_season_and_before_first_season_offer_season_choice(self):
        # Other existing season
        offered = self.create_individual(
            placement_mode='individual_parcel', parcel=self.field.pk,
            cultivation_type='purchased_transplant', planting_date=None,
            actual_transplanting_date='2025-10-05', individual_count=4,
        )
        self.assertEqual(offered.status_code, 409, offered.data)
        self.assertEqual(offered.json()['code'], 'recorded_start_in_other_season')
        self.assertEqual(offered.json()['season']['id'], str(self.earlier.pk))
        self.assertIs(offered.json()['before_first_season'], False)

        moved = self.create_individual(
            placement_mode='individual_parcel', parcel=self.field.pk,
            cultivation_type='purchased_transplant', planting_date=None,
            actual_transplanting_date='2025-10-05', individual_count=4,
            season=self.earlier.pk,
        )
        self.assertEqual(moved.status_code, 201, moved.data)
        self.assertIsNone(moved.json()['planting_date'])
        self.assertEqual(moved.json()['season'], self.earlier.pk)

        # Before first season offers the first season (earlier).
        before = self.client.post(
            PLANS,
            {
                'crop': self.berry.pk,
                'placement_mode': 'individual_parcel',
                'parcel': self.field.pk,
                'cultivation_type': 'purchased_transplant',
                'planting_date': None,
                'actual_transplanting_date': '2006-05-01',
                'individual_count': 4,
            },
            format='json',
        )
        self.assertEqual(before.status_code, 409, before.data)
        self.assertEqual(before.json()['code'], 'recorded_start_in_other_season')
        self.assertIs(before.json()['before_first_season'], True)
        self.assertEqual(before.json()['season']['id'], str(self.earlier.pk))

        kept = self.client.post(
            PLANS,
            {
                'crop': self.berry.pk,
                'placement_mode': 'individual_parcel',
                'parcel': self.field.pk,
                'cultivation_type': 'purchased_transplant',
                'planting_date': None,
                'actual_transplanting_date': '2006-05-01',
                'individual_count': 4,
                'confirm_season': True,
            },
            format='json',
        )
        self.assertEqual(kept.status_code, 201, kept.data)
        self.assertIsNone(kept.json()['planting_date'])
        self.assertEqual(kept.json()['season'], self.season.pk)
        self.assertEqual(kept.json()['operational_start_date'], '2006-05-01')

    def test_occupancy_yield_and_positions_use_recorded_start(self):
        from farm.services.bed_capacity import calculate_bed_capacity

        created = self.create_individual(
            placement_mode='individual_bed', bed=self.bed.pk,
            cultivation_type='direct_sowing', planting_date=None,
            actual_sowing_date='2026-04-10',
            individual_positions=[{'x_m': 0.5, 'y_m': 2}, {'x_m': 0.5, 'y_m': 5}],
        )
        self.assertEqual(created.status_code, 201, created.data)
        body = created.json()
        self.assertIsNone(body['planting_date'])
        self.assertEqual(body['operational_start_date'], '2026-04-10')
        self.assertFalse(Task.objects.filter(planting_plan_id=body['id']).exists())

        capacity = calculate_bed_capacity(
            self.bed, start=date(2026, 4, 15), end=date(2026, 5, 1),
        )
        self.assertTrue(capacity.has_unmeasured_placement)

        weeks = self.client.get(YIELD_CALENDAR).json()
        total = sum(Decimal(str(crop['yield'])) for week in weeks for crop in week['crops'])
        # 2 plants × 1.5 kg per plant = 3.0 kg
        self.assertEqual(total, Decimal('3'))

    def test_graphic_move_and_split_preserve_null_planting_date(self):
        from farm.models import FieldLayout

        FieldLayout.objects.create(
            project=self.project, location=self.location, field=self.field, x=0, y=0,
        )
        FieldLayout.objects.create(
            project=self.project, location=self.location, field=self.other_field, x=270, y=0,
        )
        created = self.create_individual(
            placement_mode='individual_parcel', parcel=self.field.pk,
            cultivation_type='purchased_transplant', planting_date=None,
            actual_transplanting_date='2026-04-10',
            individual_positions=[{'x_m': 2, 'y_m': 4}, {'x_m': 4, 'y_m': 4}],
        )
        self.assertEqual(created.status_code, 201, created.data)
        plan = created.json()
        stem_a, stem_b = plan['individual_positions']
        scene = self.graphic_scene()

        # Same-parent translate preserves planting_date=None
        translated = self.client.post(
            f"{PLANS}{plan['id']}/graphic-translation/",
            {
                'placement_updated_at': plan['updated_at'],
                'stems': [stem_a['id']],
                'dx_m': 1,
                'dy_m': 0,
                'scene': scene,
            },
            format='json',
        )
        self.assertEqual(translated.status_code, 200, translated.data)
        plan = translated.json()['plan']
        self.assertIsNone(plan['planting_date'])
        self.assertEqual(plan['actual_transplanting_date'], '2026-04-10')

        # Cross-parent split onto South Field preserves planting_date=None on both plans
        moved = self.client.post(
            f"{PLANS}{plan['id']}/graphic-move/",
            {
                'placement_updated_at': plan['updated_at'],
                'scene': scene,
                'stem': stem_b['id'],
                'point': {
                    'x_m': 17, 'y_m': 3,
                    'parent': {'kind': 'field', 'id': self.other_field.pk},
                },
                'consolidate': True,
            },
            format='json',
        )
        self.assertEqual(moved.status_code, 200, moved.data)
        plans = moved.json()['plans']
        self.assertEqual(len(plans), 2)
        for item in plans:
            self.assertIsNone(item['planting_date'])
            self.assertEqual(item['actual_transplanting_date'], '2026-04-10')
            self.assertEqual(item['operational_start_date'], '2026-04-10')

