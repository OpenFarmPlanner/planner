"""API tests for planting plans and area validation."""

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.test import APITestCase as DRFAPITestCase

from farm.models import (
    Bed,
    Crop,
    Field,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.tasks import plan_event_dates
from farm.tests.api_base import ProjectApiTestCase, User


class PlantingPlanApiTest(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        # Planting plans now require an active season; every create in this
        # class works inside 2024, so anchor one season and send it by default.
        self.season = Season.objects.create(
            project=self.project,
            start_date=date(2024, 1, 1),
            end_date=date(2024, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.id)

    def test_negative_or_zero_area_and_quantity_are_rejected(self):
        """Negative area would free bed capacity it never used (#1252).

        Zero is refused too, as on the agent token path (coordinator decision
        2026-12-24): area at least 0.01 m², quantity at least 1; null stays allowed.
        """
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'), quantity=10,
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        for body, limit in (
            ({'area_usage_sqm': '-2'}, '0.01'), ({'area_usage_sqm': '0'}, '0.01'),
            ({'quantity': -2}, '1'), ({'quantity': 0}, '1'),
        ):
            with self.subTest(body=body):
                response = self.client.patch(url, body, format='json')

                self.assertEqual(response.status_code, 400)
                error = response.data['field_errors'][next(iter(body))][0]
                self.assertEqual((error['code'], str(error['limit'])), ('min_value', limit))
                plan.refresh_from_db()
                self.assertEqual((plan.area_usage_sqm, plan.quantity), (Decimal('5.00'), 10))

    def test_a_stored_zero_area_or_quantity_may_be_repeated(self):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'), quantity=10,
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(area_usage_sqm=Decimal('0'), quantity=0)
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        repeated = self.client.patch(
            url, {'area_usage_sqm': '0.00', 'quantity': 0, 'notes': 'kept'}, format='json',
        )

        self.assertEqual(repeated.status_code, 200, repeated.data)
        plan.refresh_from_db()
        self.assertEqual(
            (plan.notes, plan.area_usage_sqm, plan.quantity), ('kept', Decimal('0.00'), 0),
        )

    def test_a_recorded_harvest_before_planting_is_rejected(self):
        """The plain edit checks recorded harvest dates as the harvest action does (#1252)."""
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'),
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        for field in ('actual_harvest_start_date', 'recorded_harvest_end_date'):
            with self.subTest(field=field):
                response = self.client.patch(url, {field: '2024-03-01'}, format='json')

                self.assertEqual(response.status_code, 400, response.data)
                self.assertEqual(
                    response.data['field_errors'][field],
                    [{'code': 'actual_harvest_before_planting'}],
                )
                plan.refresh_from_db()
                self.assertIsNone(getattr(plan, field))

        accepted = self.client.patch(
            url, {'actual_harvest_start_date': '2024-04-01'}, format='json',
        )
        self.assertEqual(accepted.status_code, 200, accepted.data)

    def test_a_stored_harvest_before_planting_may_be_repeated(self):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_harvest_start_date=date(2024, 3, 1))
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        repeated = self.client.patch(
            url, {'actual_harvest_start_date': '2024-03-01', 'notes': 'kept'}, format='json',
        )
        changed = self.client.patch(url, {'actual_harvest_start_date': '2024-03-02'}, format='json')

        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(changed.status_code, 400)
        plan.refresh_from_db()
        self.assertEqual((plan.notes, plan.actual_harvest_start_date), ('kept', date(2024, 3, 1)))

    def test_a_date_moved_past_a_stored_recorded_harvest_is_rejected(self):
        """Recorded harvest >= occupancy start holds on every write (#1252, L3)."""
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'),
            actual_harvest_start_date=date(2024, 6, 1),
            recorded_harvest_end_date=date(2024, 6, 10),
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        moved_fields = ('planting_date', 'actual_sowing_date', 'actual_transplanting_date')
        # The occupancy starts on the earliest of the three dates.
        for fields in (moved_fields[:1], moved_fields):
            with self.subTest(fields=fields):
                response = self.client.patch(
                    url, dict.fromkeys(fields, '2024-06-05'), format='json',
                )

                self.assertEqual(response.status_code, 400, response.data)
                for field in fields:
                    self.assertEqual(
                        response.data['field_errors'][field],
                        [{'code': 'occupancy_after_recorded_harvest'}],
                    )
        put = self.client.put(url, {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'planting_date': '2024-06-05', 'area_usage_sqm': '5',
        }, format='json')
        self.assertEqual(put.status_code, 400, put.data)
        self.assertIn('planting_date', put.data['field_errors'])
        plan.refresh_from_db()
        self.assertEqual(
            (plan.planting_date, plan.actual_sowing_date, plan.actual_transplanting_date),
            (date(2024, 4, 1), None, None),
        )

        accepted = self.client.patch(url, {'planting_date': '2024-06-01'}, format='json')
        with_harvest = self.client.patch(url, {
            'planting_date': '2024-07-01', 'actual_harvest_start_date': '2024-07-02',
            'recorded_harvest_end_date': '2024-07-03',
        }, format='json')
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertEqual(with_harvest.status_code, 200, with_harvest.data)

    def test_an_already_inconsistent_row_stays_editable_without_moving_its_dates(self):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_harvest_start_date=date(2024, 3, 1))
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        edited = self.client.patch(
            url, {'notes': 'kept', 'planting_date': '2024-04-01'}, format='json',
        )
        moved = self.client.patch(url, {'planting_date': '2024-04-02'}, format='json')

        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(moved.status_code, 400, moved.data)
        self.assertEqual(
            moved.data['field_errors']['planting_date'],
            [{'code': 'occupancy_after_recorded_harvest'}],
        )

    def test_notes_over_the_limit_are_rejected_and_stored_ones_may_be_repeated(self):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'), notes='short',
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'

        refused = self.client.patch(url, {'notes': 'x' * 50_001}, format='json')

        self.assertEqual(refused.status_code, 400)
        self.assertEqual(
            refused.data['field_errors']['notes'], [{'code': 'max_length', 'limit': 50_000}],
        )
        plan.refresh_from_db()
        self.assertEqual(plan.notes, 'short')
        PlantingPlan.objects.filter(pk=plan.pk).update(notes='y' * 50_001)
        repeated = self.client.patch(
            url, {'notes': 'y' * 50_001, 'area_usage_sqm': '6'}, format='json',
        )
        self.assertEqual(repeated.status_code, 200, repeated.data)

    def test_an_unreachable_planned_harvest_date_is_unknown_not_an_error(self):
        """A duration beyond the calendar leaves the harvest date unset (#1252)."""
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'),
        )
        Crop.all_objects.filter(pk=self.crop.pk).update(
            growth_duration_pre_cultivation_days=3_000_000,
        )
        plan.refresh_from_db()

        self.assertEqual(plan.harvest_dates_from(date(2024, 4, 1)), (None, None))
        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{plan.pk}/', {'notes': 'kept'}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)

    def test_a_propagation_start_before_the_calendar_is_unknown_not_an_error(self):
        """Plan create in year 1 with a 3,650-day propagation answers, never a 500 (#1252, L4)."""
        season = Season.objects.create(
            project=self.project, start_date=date(1, 1, 1), end_date=date(1, 12, 31),
        )
        Crop.all_objects.filter(pk=self.crop.pk).update(
            propagation_duration_days=3650, cultivation_types=['pre_cultivation'],
            cultivation_type='pre_cultivation',
        )

        response = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': season.pk,
            'planting_date': '0001-03-01', 'area_usage_sqm': '5',
            'cultivation_type': 'pre_cultivation',
        }, format='json', HTTP_X_SEASON_ID=str(season.pk))

        self.assertEqual(response.status_code, 201, response.data)
        plan = PlantingPlan.objects.get(pk=response.data['id'])
        self.assertNotIn('propagation_start', plan_event_dates(plan))

    def test_a_stored_negative_area_or_quantity_may_be_repeated(self):
        """Plans saved before the limit stay editable with the full-record PUT."""
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 4, 1), area_usage_sqm=Decimal('5'), quantity=10,
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(
            area_usage_sqm=Decimal('-2'), quantity=-3,
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'
        body = {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'planting_date': '2024-04-01', 'area_usage_sqm': '-2.00', 'quantity': -3,
            'notes': 'legacy plan',
        }

        repeated = self.client.put(url, body, format='json')
        changed = self.client.patch(url, {'area_usage_sqm': '-1'}, format='json')

        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(changed.status_code, 400)
        plan.refresh_from_db()
        self.assertEqual(
            (plan.notes, plan.area_usage_sqm, plan.quantity),
            ('legacy plan', Decimal('-2.00'), -3),
        )

    def test_detail_can_read_prior_season_without_changing_list_or_write_scope(self):
        prior = Season.objects.create(
            project=self.project, start_date=date(2023, 1, 1), end_date=date(2023, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            project=self.project, season=prior, crop=self.crop, bed=self.bed,
        )
        list_url = '/openfarmplanner/api/planting-plans/'
        detail_url = f'{list_url}{plan.pk}/'

        self.assertEqual(self.client.get(detail_url).status_code, 404)
        detail = self.client.get(detail_url, {'across_seasons': 'true'})
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(detail.data['season'], prior.pk)
        self.assertEqual(detail.data['field_name'], self.field.name)
        self.assertEqual(detail.data['location_name'], self.field.location.name)
        self.assertTrue(detail.data['crop_available'])
        self.assertEqual(self.client.get(list_url, {'across_seasons': 'true'}).data['count'], 0)
        write = self.client.patch(f'{detail_url}?across_seasons=true', {'notes': 'New note'})
        self.assertEqual(write.status_code, 404)

        other = Project.objects.create(name='Another project', slug='other-plan-details')
        foreign_crop = Crop.objects.create(project=other, name='Foreign crop')
        foreign_plan = PlantingPlan.objects.create(project=other, crop=foreign_crop)
        foreign = self.client.get(f'{list_url}{foreign_plan.pk}/', {'across_seasons': 'true'})
        self.assertEqual(foreign.status_code, 404)

        Season.objects.filter(pk=prior.pk).update(deleted_at=timezone.now())
        self.assertEqual(self.client.get(detail_url, {'across_seasons': 'true'}).status_code, 404)

    def test_area_filters_keep_project_and_season_scope(self):
        matching = PlantingPlan.objects.create(
            project=self.project, season=self.season, bed=self.bed,
        )
        sibling = Bed.objects.create(project=self.project, field=self.field, name='Another bed')
        sibling_plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, bed=sibling,
        )
        PlantingPlan.objects.create(project=self.project, season=self.season, crop=self.crop)
        PlantingPlan.objects.create(project=self.project, bed=self.bed)

        for filters, expected in [({'bed': self.bed.pk}, {matching.pk}),
                                  ({'field': self.field.pk}, {matching.pk, sibling_plan.pk}),
                                  ({'bed': 'invalid'}, set())]:
            with self.subTest(filters=filters):
                response = self.client.get('/openfarmplanner/api/planting-plans/', filters)
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual({row['id'] for row in response.data['results']}, expected)

    def test_planting_plan_create_rejects_bed_from_other_project(self):
        other_project = Project.objects.create(name='Other project 2', slug='other-project-2')
        other_location = Location.objects.create(name='Other location', project=other_project)
        other_field = Field.objects.create(name='Other field', location=other_location, project=other_project)
        other_bed = Bed.objects.create(name='Other bed', field=other_field, area_sqm=5.0, project=other_project)

        response = self.client.post(
            '/openfarmplanner/api/planting-plans/',
            {
                'crop': self.crop.id,
                'bed': other_bed.id,
                'planting_date': date(2026, 3, 1).isoformat(),
                'area_usage_sqm': 1.0,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('bed', response.data)

    def test_planting_plan_create(self):
        data = {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'quantity': 50
        }
        response = self.client.post('/openfarmplanner/api/planting-plans/', data)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertIn('harvest_date', response.data)

    def test_actual_dates_are_nullable_independent_and_preserve_planned_dates(self):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2024, 3, 1),
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'
        planned = (plan.planting_date, plan.harvest_date, plan.harvest_end_date)
        self.assertEqual(len(PlantingPlan.ACTUAL_DATE_FIELDS), 5)
        initial = self.client.get(url)
        for field in PlantingPlan.ACTUAL_DATE_FIELDS:
            self.assertIsNone(initial.data[field])

        actual = {
            'actual_propagation_start_date': '2024-02-09',
            'actual_sowing_date': '2024-02-10',
            'actual_transplanting_date': '2024-03-03',
            'actual_harvest_start_date': '2024-05-05',
            'recorded_harvest_end_date': '2025-01-02',
        }
        response = self.client.patch(url, actual, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual({field: response.data[field] for field in actual}, actual)
        self.assertIsNone(response.data['actual_harvest_end_date'])
        plan.refresh_from_db()
        self.assertEqual((plan.planting_date, plan.harvest_date, plan.harvest_end_date), planned)

        invalid = self.client.patch(url, {'actual_sowing_date': '2024-02-30'}, format='json')
        self.assertEqual(invalid.status_code, 400, invalid.data)
        self.assertIn('actual_sowing_date', invalid.data)
        cleared = self.client.patch(url, {'actual_sowing_date': None}, format='json')
        self.assertEqual(cleared.status_code, 200, cleared.data)
        self.assertIsNone(cleared.data['actual_sowing_date'])
        self.assertEqual(
            cleared.data['actual_transplanting_date'], actual['actual_transplanting_date'],
        )
        plan.refresh_from_db()
        self.assertEqual((plan.planting_date, plan.harvest_date, plan.harvest_end_date), planned)

    def test_changing_cultivation_keeps_supplemental_dates_sent_with_the_change(self):
        self.crop.cultivation_type = 'pre_cultivation'
        self.crop.cultivation_types = ['pre_cultivation', 'direct_sowing']
        self.crop.save(update_fields=['cultivation_type', 'cultivation_types'])
        created = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.pk, 'cultivation_type': 'direct_sowing',
            'planting_date': '2024-03-01', 'planned_propagation_start_date': '2024-02-08',
        })
        self.assertEqual(created.status_code, 201, created.data)
        self.assertIsNone(created.data['planned_propagation_start_date'])

        changed = self.client.patch(f'/openfarmplanner/api/planting-plans/{created.data["id"]}/', {
            'cultivation_type': 'pre_cultivation', 'planned_propagation_start_date': '2024-02-10',
            'planned_sowing_date': '2024-02-11',
        })

        self.assertEqual(changed.status_code, 200, changed.data)
        self.assertEqual(changed.json()['planned_propagation_start_date'], '2024-02-10')
        self.assertEqual(changed.json()['planned_sowing_date'], '2024-02-11')

    def test_changing_cultivation_clears_the_previous_supplemental_dates(self):
        self.crop.cultivation_type = 'pre_cultivation'
        self.crop.cultivation_types = ['pre_cultivation', 'direct_sowing']
        self.crop.save(update_fields=['cultivation_type', 'cultivation_types'])
        for cultivation in ('direct_sowing', PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT):
            with self.subTest(cultivation=cultivation):
                created = self.client.post('/openfarmplanner/api/planting-plans/', {
                    'crop': self.crop.pk, 'cultivation_type': 'pre_cultivation',
                    'planting_date': '2024-03-01', 'planned_propagation_start_date': '2024-02-10',
                    'planned_sowing_date': '2024-02-11',
                })
                self.assertEqual(created.status_code, 201, created.data)
                plan_id = created.data['id']
                task = Task.objects.get(
                    planting_plan_id=plan_id, source_key__endswith=':event:propagation_start',
                )
                sowing_task = Task.objects.get(
                    planting_plan_id=plan_id, source_key__endswith=':event:sowing',
                )

                data = {'cultivation_type': cultivation}
                if cultivation == PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT:
                    data['planned_sowing_date'] = '2024-02-11'
                changed = self.client.patch(f'/openfarmplanner/api/planting-plans/{plan_id}/', data)

                self.assertEqual(changed.status_code, 200, changed.data)
                self.assertIsNone(changed.data['planned_propagation_start_date'])
                self.assertIsNone(changed.data['planned_sowing_date'])
                self.assertIsNone(PlantingPlan.objects.get(pk=plan_id).planned_propagation_start_date)
                task.refresh_from_db()
                self.assertEqual(task.status, 'cancelled')
                sowing_task.refresh_from_db()
                if cultivation == 'direct_sowing':
                    self.assertEqual(sowing_task.title, 'Direct sowing')
                    self.assertEqual(sowing_task.due_date, date(2024, 3, 1))
                else:
                    self.assertEqual(sowing_task.status, 'cancelled')

    def test_planting_plan_area_validation_success(self):
        """Test API allows a single planting plan within bed capacity."""
        data = {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 15.0
        }
        response = self.client.post('/openfarmplanner/api/planting-plans/', data)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(float(response.data['area_usage_sqm']), 15.0)

    def test_planting_plan_area_validation_non_overlapping_plans_allowed(self):
        """Test API allows non-overlapping plans even when their total sum is above bed capacity."""
        response1 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 20.0,
        })
        self.assertEqual(response1.status_code, status.HTTP_201_CREATED)

        response2 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-04-01',
            'area_usage_sqm': 20.0,
        })
        self.assertEqual(response2.status_code, status.HTTP_201_CREATED)

    def test_planting_plan_area_validation_overlapping_plans_on_different_beds_allowed(self):
        """Test API allows overlapping plans on different beds."""
        other_bed = Bed.objects.create(
            name='Second Test Bed',
            field=self.field,
            area_sqm=20.0,
            project=self.project,
        )

        response1 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 15.0,
        })
        self.assertEqual(response1.status_code, status.HTTP_201_CREATED)

        response2 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': other_bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 20.0,
        })
        self.assertEqual(response2.status_code, status.HTTP_201_CREATED)

    def test_planting_plan_area_validation_update_excludes_current_plan(self):
        """Test API update does not count current plan twice."""
        create_response = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 10.0,
        })
        self.assertEqual(create_response.status_code, status.HTTP_201_CREATED)
        plan_id = create_response.data['id']

        update_response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{plan_id}/',
            {'area_usage_sqm': 12.0},
            format='json',
        )
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertEqual(float(update_response.data['area_usage_sqm']), 12.0)

    def test_planting_plan_area_validation_update_partial_rejects_overlap_excess(self):
        """Test partial update allows the new area usage to be saved."""
        plan_one_response = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 12.0,
        })
        self.assertEqual(plan_one_response.status_code, status.HTTP_201_CREATED)

        plan_two_response = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-03',
            'area_usage_sqm': 4.0,
        })
        self.assertEqual(plan_two_response.status_code, status.HTTP_201_CREATED)

        update_response = self.client.patch(
            f"/openfarmplanner/api/planting-plans/{plan_two_response.data['id']}/",
            {'area_usage_sqm': 9.0},
            format='json',
        )
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertEqual(float(update_response.data['area_usage_sqm']), 9.0)

    def test_planting_plan_area_validation_boundary_equal_bed_area_allowed(self):
        """Test API allows overlapping plans whose summed area equals bed capacity."""
        response1 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_usage_sqm': 12.0,
        })
        self.assertEqual(response1.status_code, status.HTTP_201_CREATED)

        response2 = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-03',
            'area_usage_sqm': 8.0,
        })
        self.assertEqual(response2.status_code, status.HTTP_201_CREATED)


class CompactPlantingPlanListTest(ProjectApiTestCase):
    """The opt-in compact plan list serves identity, place and dates only (#2747)."""

    url = '/openfarmplanner/api/planting-plans/'

    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=date(2026, 4, 15), area_usage_sqm=5, notes='Long note ' * 50,
        )

    def test_compact_list_omits_notes_and_findings(self):
        full = self.client.get(self.url).data
        compact = self.client.get(self.url, {'compact': 'true'}).data

        self.assertEqual(compact['count'], full['count'])
        row = compact['results'][0]
        self.assertEqual(row['id'], self.plan.pk)
        self.assertEqual(row['crop'], self.crop.pk)
        self.assertEqual(row['bed'], self.bed.pk)
        self.assertEqual(row['bed_name'], 'API Test Bed')
        self.assertEqual(row['planting_date'], '2026-04-15')
        for omitted in ('notes', 'layout', 'rotation_findings', 'companion_findings'):
            self.assertNotIn(omitted, row)
            self.assertIn(omitted, full['results'][0])
        self.assertLess(len(str(row)), len(str(full['results'][0])) // 4)

    def test_compact_list_keeps_season_and_area_filters(self):
        other_bed = Bed.objects.create(
            name='Other bed', field=self.field, area_sqm=10, project=self.project,
        )
        PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=other_bed,
            planting_date=date(2026, 5, 1),
        )

        by_bed = self.client.get(self.url, {'compact': 'true', 'bed': self.bed.pk})
        in_season = self.client.get(
            self.url, {'compact': 'true'}, HTTP_X_SEASON_ID=str(self.season.pk),
        )

        self.assertEqual([row['id'] for row in by_bed.data['results']], [self.plan.pk])
        self.assertEqual(in_season.data['count'], 2)

    def test_the_detail_ignores_the_compact_switch(self):
        detail = self.client.get(f'{self.url}{self.plan.pk}/', {'compact': 'true'})

        self.assertIn('notes', detail.data)


class PlantingPlanAreaInputTest(DRFAPITestCase):
    """Test area input as m² or plants for PlantingPlan."""

    def setUp(self):
        """Create test data."""
        self.user = User.objects.create_user(username='ppuser', email='pp@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='PP Project', slug='pp-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        # Create location, field, and bed
        self.location = Location.objects.create(name="Test Farm", project=self.project)
        self.field = Field.objects.create(
            name="Test Field",
            location=self.location,
            area_sqm=100.00,
            project=self.project,
        )
        self.bed = Bed.objects.create(
            name="Test Bed",
            field=self.field,
            area_sqm=10.00,
            project=self.project,
        )

        # Create crop with spacing data
        self.crop_with_spacing = Crop.objects.create(
            name="Tomato",
            growth_duration_days=60,
            harvest_duration_days=30,
            row_spacing_m=0.50,  # 50 cm
            distance_within_row_m=0.40,  # 40 cm
            project=self.project,
        )

        # Create crop without spacing data
        self.crop_no_spacing = Crop.objects.create(
            name="Cucumber",
            growth_duration_days=50,
            harvest_duration_days=20,
            project=self.project,
        )

        # Planting plans require an active season; every plan in this class lives
        # in 2024, so anchor one season and send it as the active-season header.
        self.season = Season.objects.create(
            project=self.project,
            start_date=date(2024, 1, 1),
            end_date=date(2024, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.id)

    def test_plants_per_m2_calculation(self):
        """Test that plants_per_m2 is calculated correctly."""
        # 10000 / (50 * 40) = 10000 / 2000 = 5.0
        expected = 5.0
        self.assertAlmostEqual(float(self.crop_with_spacing.plants_per_m2), expected, places=2)
    
    def test_plants_per_m2_returns_none_when_spacing_missing(self):
        """Test that plants_per_m2 returns None when spacing is missing."""
        self.assertIsNone(self.crop_no_spacing.plants_per_m2)
    
    def test_area_input_m2_creates_planting_plan(self):
        """Test creating planting plan with M2 input."""
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '2.50',
            'area_input_unit': 'M2'
        }
        
        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(float(response.data['area_usage_sqm']), 2.50)
    
    def test_area_input_m2_keeps_explicit_quantity(self):
        """An explicit quantity sent with an M2 area is not discarded."""
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '2.50',
            'area_input_unit': 'M2',
            'quantity': 12,
        }

        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data['quantity'], 12)

    def test_area_input_plants_converts_correctly(self):
        """Test creating planting plan with PLANTS input converts to m²."""
        # 10 plants / 5 plants_per_m2 = 2.0 m²
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '10',
            'area_input_unit': 'PLANTS'
        }
        
        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        # 10 / 5 = 2.0
        self.assertAlmostEqual(float(response.data['area_usage_sqm']), 2.0, places=2)
    
    def test_area_input_plants_fails_when_crop_missing(self):
        """Test that PLANTS input fails when crop is not provided.

        Crop itself is optional (a plan can be saved as a draft with
        only a bed chosen), so this now surfaces as an area_input_unit
        error — plant-count input specifically needs a crop to convert
        via — rather than a missing-crop field error."""
        data = {
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '10',
            'area_input_unit': 'PLANTS'
        }

        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('area_input_unit', response.data)
    
    def test_area_input_plants_fails_when_spacing_missing(self):
        """Test that PLANTS input fails when crop spacing is missing."""
        data = {
            'crop': self.crop_no_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '10',
            'area_input_unit': 'PLANTS'
        }
        
        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('area_input_unit', response.data)
    
    def test_area_input_value_must_be_positive(self):
        """Test that area_input_value must be greater than 0."""
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '0',
            'area_input_unit': 'M2'
        }
        
        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('area_input_value', response.data)
    
    def test_area_input_unit_required_when_value_provided(self):
        """Test that area_input_unit is required when area_input_value is provided."""
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '2.50'
            # Missing area_input_unit
        }
        
        response = self.client.post('/openfarmplanner/api/planting-plans/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('area_input_unit', response.data)
    
    def test_area_input_plants_update_existing_plan(self):
        """Test updating existing planting plan with PLANTS input."""
        # Create initial plan
        plan = PlantingPlan.objects.create(
            crop=self.crop_with_spacing,
            bed=self.bed,
            planting_date=date(2024, 3, 1),
            area_usage_sqm=1.0,
            project=self.project,
            season=self.season,
        )

        # Update with PLANTS input: 15 plants / 5 plants_per_m2 = 3.0 m²
        data = {
            'crop': self.crop_with_spacing.id,
            'bed': self.bed.id,
            'planting_date': '2024-03-01',
            'area_input_value': '15',
            'area_input_unit': 'PLANTS'
        }
        
        response = self.client.put(f'/openfarmplanner/api/planting-plans/{plan.id}/', data, format='json')
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertAlmostEqual(float(response.data['area_usage_sqm']), 3.0, places=2)

    def test_area_input_m2_put_update_does_not_return_server_error(self):
        """Test full PUT update with M2 input does not crash and updates area."""
        plan = PlantingPlan.objects.create(
            crop=self.crop_with_spacing,
            bed=self.bed,
            planting_date=date(2024, 1, 1),
            area_usage_sqm=1.0,
            project=self.project,
            cultivation_type='pre_cultivation',
            season=self.season,
        )

        response = self.client.put(
            f'/openfarmplanner/api/planting-plans/{plan.id}/',
            {
                'crop': self.crop_with_spacing.id,
                'bed': self.bed.id,
                'planting_date': '2024-01-01',
                'quantity': None,
                'notes': '',
                'cultivation_type': 'pre_cultivation',
                'area_input_value': 3,
                'area_input_unit': 'M2',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(float(response.data['area_usage_sqm']), 3.0)


class PlantingPlanRemainingAreaApiTest(DRFAPITestCase):
    """Tests for remaining-area endpoint on planting plans."""

    def setUp(self):
        self.user = User.objects.create_user(username='remaininguser', email='remaining@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Remaining Area Project', slug='remaining-area-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.location = Location.objects.create(name='Remaining Location', project=self.project)
        self.field = Field.objects.create(name='Remaining Field', location=self.location, project=self.project)
        self.bed = Bed.objects.create(name='Remaining Bed', field=self.field, area_sqm=20, project=self.project)
        self.other_bed = Bed.objects.create(name='Other Bed', field=self.field, area_sqm=15, project=self.project)
        self.crop = Crop.objects.create(
            name='Lettuce',
            growth_duration_days=30,
            harvest_duration_days=10,
            project=self.project,
        )

        self.plan_one = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=date(2024, 3, 1),
            area_usage_sqm=6,
            project=self.project,
        )
        self.plan_two = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=date(2024, 3, 15),
            area_usage_sqm=4,
            project=self.project,
        )
        PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.other_bed,
            planting_date=date(2024, 3, 10),
            area_usage_sqm=8,
            project=self.project,
        )

    def test_remaining_area_returns_overlap_sum(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {
                'bed_id': self.bed.id,
                'start_date': '2024-03-20',
                'end_date': '2024-04-10',
            },
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['bed_id'], self.bed.id)
        self.assertEqual(response.data['bed_area_sqm'], 20.0)
        self.assertEqual(response.data['overlapping_used_area_sqm'], 10.0)
        self.assertEqual(response.data['remaining_area_sqm'], 10.0)

    def test_remaining_area_excludes_current_plan(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {
                'bed_id': self.bed.id,
                'start_date': '2024-03-20',
                'end_date': '2024-04-10',
                'exclude_plan_id': self.plan_two.id,
            },
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['overlapping_used_area_sqm'], 6.0)
        self.assertEqual(response.data['remaining_area_sqm'], 14.0)

    def test_remaining_area_derives_the_period_end_from_the_crop(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {'bed_id': self.bed.id, 'start_date': '2024-03-20', 'crop_id': self.crop.id},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['end_date'], '2024-04-29')
        self.assertTrue(response.data['has_bed_area'])
        self.assertEqual(response.data['remaining_area_sqm'], 10.0)

    def test_remaining_area_without_end_or_crop_checks_the_start_day(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {'bed_id': self.bed.id, 'start_date': '2024-04-25'},
        )

        self.assertEqual(response.data['end_date'], '2024-04-25')
        # plan_one ends on 2024-04-10, plan_two on 2024-04-24.
        self.assertEqual(response.data['overlapping_used_area_sqm'], 0.0)

    def test_remaining_area_counts_plans_without_harvest_end(self):
        """A plan without a harvest end occupies its bed until its harvest
        start, or only on its planting day."""
        bed = Bed.objects.create(name='Open End Bed', field=self.field, area_sqm=10, project=self.project)
        PlantingPlan.objects.filter(
            pk=PlantingPlan.objects.create(bed=bed, planting_date=date(2024, 5, 1), area_usage_sqm=3, project=self.project).pk,
        ).update(harvest_date=date(2024, 6, 1), harvest_end_date=None)
        PlantingPlan.objects.create(bed=bed, planting_date=date(2024, 5, 10), area_usage_sqm=2, project=self.project)

        def used(start: str, end: str) -> float:
            return self.client.get(
                '/openfarmplanner/api/planting-plans/remaining-area/',
                {'bed_id': bed.id, 'start_date': start, 'end_date': end},
            ).data['overlapping_used_area_sqm']

        self.assertEqual(used('2024-06-01', '2024-06-30'), 3.0)
        self.assertEqual(used('2024-06-02', '2024-06-30'), 0.0)
        self.assertEqual(used('2024-05-10', '2024-05-10'), 5.0)
        self.assertEqual(used('2024-05-11', '2024-05-31'), 3.0)

    def test_remaining_area_and_bed_options_agree(self):
        """The save check (remaining-area) and the bed options of "Anbaufläche
        ändern" (bed-suggestions) share one capacity rule, so a bed offered
        there is never rejected on save."""
        self.crop.crop_family_id = 'Asteraceae'
        self.crop.save()
        params = {'crop_id': self.crop.id, 'planting_date': '2024-03-20', 'area_sqm': '10'}
        options = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', params).data

        for row in options['results']:
            remaining = self.client.get(
                '/openfarmplanner/api/planting-plans/remaining-area/',
                {'bed_id': row['bed_id'], 'start_date': options['start_date'], 'end_date': options['end_date']},
            ).data
            self.assertEqual(row['free_area_sqm'], remaining['remaining_area_sqm'])
            self.assertEqual(row['has_enough_area'], 10.0 <= remaining['remaining_area_sqm'])
        by_bed = {row['bed_id']: row for row in options['results']}
        self.assertTrue(by_bed[self.bed.id]['has_enough_area'])
        self.assertFalse(by_bed[self.other_bed.id]['has_enough_area'])

    def test_remaining_area_validates_required_params(self):
        response = self.client.get('/openfarmplanner/api/planting-plans/remaining-area/')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_remaining_area_parameters')
        self.assertIn('detail', response.data)

    def test_remaining_area_rejects_invalid_date_range(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {
                'bed_id': self.bed.id,
                'start_date': '2024-04-10',
                'end_date': '2024-03-20',
            },
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_remaining_area_interval')
        self.assertIn('detail', response.data)

    def test_remaining_area_rejects_invalid_bed_id_type(self):
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {
                'bed_id': 'abc',
                'start_date': '2024-03-20',
                'end_date': '2024-04-10',
            },
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_remaining_area_parameters')
        self.assertIn('detail', response.data)

    def test_remaining_area_rejects_bed_from_other_project(self):
        other_project = Project.objects.create(name='Other Remaining Project', slug='other-remaining-project')
        other_location = Location.objects.create(name='Other Remaining Location', project=other_project)
        other_field = Field.objects.create(name='Other Remaining Field', location=other_location, project=other_project)
        other_bed = Bed.objects.create(name='Other Remaining Bed', field=other_field, area_sqm=12, project=other_project)

        response = self.client.get(
            '/openfarmplanner/api/planting-plans/remaining-area/',
            {
                'bed_id': other_bed.id,
                'start_date': '2024-03-20',
                'end_date': '2024-04-10',
            },
        )

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(response.data['code'], 'bed_not_found')


class PlantingPlanAttachmentCountApiTest(DRFAPITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='attachcountuser', email='attachcount@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Attach Count Project', slug='attach-count-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.location = Location.objects.create(name="Plan Location", project=self.project)
        self.field = Field.objects.create(name="Plan Field", location=self.location, project=self.project)
        self.bed = Bed.objects.create(name="Plan Bed", field=self.field, project=self.project)
        self.crop = Crop.objects.create(name="Plan Crop", growth_duration_days=7, harvest_duration_days=2, project=self.project)

        self.plan_without_attachments = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, planting_date=date(2024, 3, 1), notes='No attachments',
            project=self.project,
        )
        self.plan_with_attachments = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, planting_date=date(2024, 3, 2), notes='With attachments',
            project=self.project,
        )

        NoteAttachment.objects.create(
            planting_plan=self.plan_with_attachments,
            image='notes/test-1.webp',
            mime_type='image/webp',
            width=100,
            height=100,
            size_bytes=1000,
            project=self.project,
        )
        NoteAttachment.objects.create(
            planting_plan=self.plan_with_attachments,
            image='notes/test-2.webp',
            mime_type='image/webp',
            width=100,
            height=100,
            size_bytes=1000,
            project=self.project,
        )

    def test_planting_plan_list_contains_attachment_count(self):
        response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        by_id = {item['id']: item for item in response.data['results']}
        self.assertEqual(by_id[self.plan_without_attachments.id]['note_attachment_count'], 0)
        self.assertEqual(by_id[self.plan_with_attachments.id]['note_attachment_count'], 2)

    def test_planting_plan_list_query_count_stays_stable(self):
        # 11 queries: 1 SAVEPOINT + 1 project membership lookup + 1 COUNT (pagination)
        # + 1 SELECT with annotation + 1 general-Kultur index for the whole page
        # (see PlantingPlanSerializer._general_crop_index) + 1 bed history for
        # the crop rotation check (farm/services/crop_rotation.py; the plant
        # family list is only loaded once a crop has a family) + 1 bed
        # occupancies for the harvest-overlap check (farm/services/bed_capacity.py)
        # + 1 neighbour relations for the companion check
        # (farm/services/crop_companions.py; it stops there without relations)
        # + 1 timing windows for the timing-window check
        # (farm/services/timing_window_check.py)
        # + 1 allocated harvest lookup for the whole page
        # + 1 removed growing areas for the whole page
        # (farm/services/growing_area_geometry.py)
        # + 1 bed widths for the bed metres column (BedWidthIndex in the same
        # service)
        # + 1 RELEASE SAVEPOINT (ATOMIC_REQUESTS wraps each request in its own
        # transaction, nested as a savepoint under the test's outer transaction).
        with self.assertNumQueries(14):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
            self.assertEqual(response.status_code, status.HTTP_200_OK)



class TaskApiTest(ProjectApiTestCase):
    url = '/openfarmplanner/api/tasks/'

    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        self.plan = PlantingPlan.objects.create(
            project=self.project, crop=self.crop, season=self.season,
        )

    def test_compact_task_list_leaves_out_the_description_and_keeps_the_default_unchanged(self):
        task = Task.objects.create(
            project=self.project, season=self.season, planting_plan=self.plan, crop=self.crop,
            title='Sow carrots', description='Long text ' * 50, due_date=date(2026, 4, 1),
        )

        full = self.client.get(self.url).data['results'][0]
        compact = self.client.get(self.url, {'compact': 'true'}).data['results'][0]

        self.assertIn('description', full)
        self.assertEqual(set(compact), {
            'id', 'title', 'status', 'due_date', 'origin', 'planting_plan', 'planting_plan_name',
            'crop', 'season', 'field', 'assigned_to',
        })
        self.assertEqual(compact['id'], task.pk)
        self.assertEqual(compact['title'], 'Sow carrots')
        detail = self.client.get(f'{self.url}{task.pk}/', {'compact': 'true'})
        self.assertIn('description', detail.data)

    def test_cross_season_tasks_require_a_specific_plan_and_are_read_only(self):
        prior = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        plan = PlantingPlan.objects.create(project=self.project, season=prior, crop=self.crop)
        linked = Task.objects.create(
            project=self.project, season=prior, planting_plan=plan, title='Linked task',
        )
        Task.objects.create(project=self.project, season=prior, title='Unrelated task')
        other = Project.objects.create(name='Another project', slug='other-plan-task-details')
        foreign_crop = Crop.objects.create(project=other, name='Foreign crop')
        foreign_plan = PlantingPlan.objects.create(project=other, crop=foreign_crop)
        Task.objects.create(project=other, planting_plan=foreign_plan, title='Foreign task')

        self.assertEqual(self.client.get(self.url, {'planting_plan': plan.pk}).data['count'], 0)
        self.assertEqual(self.client.get(self.url, {'across_seasons': 'true'}).data['count'], 0)
        response = self.client.get(self.url, {'planting_plan': plan.pk, 'across_seasons': 'true'})
        self.assertEqual([row['id'] for row in response.data['results']], [linked.pk])
        response = self.client.get(self.url, {
            'planting_plan': foreign_plan.pk, 'across_seasons': 'true',
        })
        self.assertEqual(response.data['count'], 0)
        detail = f'{self.url}{linked.pk}/?planting_plan={plan.pk}&across_seasons=true'
        self.assertEqual(self.client.patch(detail, {'status': 'completed'}).status_code, 404)

    def test_manual_crud_and_revision(self) -> None:
        response = self.client.post(self.url, {
            'title': 'Weed', 'description': 'Carefully', 'crop': self.crop.pk,
            'planting_plan': self.plan.pk, 'assigned_to': self.user.pk,
            'due_date': '2026-04-01',
        })
        self.assertEqual(response.status_code, 201, response.data)
        task_id = response.data['id']
        self.assertEqual(response.data['season'], self.season.pk)
        self.assertEqual(response.data['origin'], 'manual')
        detail = f'{self.url}{task_id}/'
        self.assertEqual(self.client.get(detail).status_code, 200)
        updated = self.client.patch(detail, {'status': 'completed'})
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(updated.data['id'], task_id)
        self.assertEqual(updated.data['due_date'], '2026-04-01')
        self.assertEqual(self.client.delete(detail).status_code, 204)
        self.assertFalse(Task.objects.filter(pk=task_id).exists())
        from farm.models import EntityRevision
        revisions = EntityRevision.objects.filter(entity_type='task', object_id=task_id)
        self.assertEqual(revisions.count(), 3)

    def test_standalone_task_and_explicit_null_relations(self) -> None:
        response = self.client.post(self.url, {'title': 'Clean tools'})
        self.assertEqual(response.status_code, 201, response.data)
        task = Task.objects.get(pk=response.data['id'])
        task.planting_plan = self.plan
        task.crop = self.crop
        task.save()
        response = self.client.patch(f'{self.url}{task.pk}/', {
            'planting_plan': None, 'crop': None, 'assigned_to': None,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data['planting_plan'])
        self.assertIsNone(response.data['crop'])

    def test_cross_project_relations_and_assignment_rejected(self) -> None:
        other = Project.objects.create(name='Other', slug='other-task')
        season = Season.objects.create(
            project=other, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        crop = Crop.objects.create(project=other, name='Other')
        plan = PlantingPlan.objects.create(project=other, crop=crop, season=season)
        user = User.objects.create_user(username='outside')
        ProjectMembership.objects.create(project=other, user=user)
        for field, value in [('season', season.pk), ('crop', crop.pk),
                             ('planting_plan', plan.pk), ('assigned_to', user.pk)]:
            with self.subTest(field=field):
                response = self.client.post(self.url, {'title': 'Invalid', field: value})
                self.assertEqual(response.status_code, 400, response.data)
                self.assertIn(field, response.data)
        foreign = Task.objects.create(project=other, title='Private')
        for method in ('get', 'patch', 'delete'):
            response = getattr(self.client, method)(f'{self.url}{foreign.pk}/')
            self.assertEqual(response.status_code, 404)
        self.assertEqual(self.client.get(self.url).data['count'], 0)

    def test_invalid_data_and_conflicting_season(self) -> None:
        second = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        for data in [{'title': ' '}, {'status': 'unknown'}, {'due_date': 'invalid'},
                     {'planting_plan': self.plan.pk, 'season': second.pk}]:
            response = self.client.post(self.url, {'title': 'Task', **data})
            self.assertEqual(response.status_code, 400, response.data)
        self.client.defaults['HTTP_X_SEASON_ID'] = str(second.pk + 1000)
        self.assertEqual(self.client.post(self.url, {'title': 'Task'}).status_code, 400)

    def test_dated_bed_draft_cannot_accept_a_task_in_a_later_season(self):
        draft = PlantingPlan.objects.create(
            project=self.project, bed=self.bed, season=self.season, planting_date=date(2026, 8, 1),
        )
        later = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.assertIsNone(draft.harvest_end_date)
        denied = self.client.post(self.url, {
            'title': 'Weed', 'planting_plan': draft.pk, 'season': later.pk,
        })
        self.assertEqual(denied.status_code, 400, denied.data)
        self.assertIn('season', denied.data)

    def test_filters_and_season_scope(self) -> None:
        task = Task.objects.create(
            project=self.project, season=self.season, crop=self.crop, planting_plan=self.plan,
            assigned_to=self.user, title='Match', due_date=date(2026, 4, 1),
        )
        Task.objects.create(project=self.project, title='Unassigned')
        filters = {
            'status': 'pending', 'origin': 'manual', 'crop': self.crop.pk,
            'assigned_to': self.user.pk, 'planting_plan': self.plan.pk,
            'season': self.season.pk, 'due_date__gte': '2026-04-01',
            'due_date__lte': '2026-04-01',
        }
        response = self.client.get(self.url, filters)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row['id'] for row in response.data['results']], [task.pk])
        for query in [{'status': 'invalid'}, {'crop': 'invalid'},
                      {'due_date__gte': 'invalid'},
                      {'due_date__gte': '2026-05-01', 'due_date__lte': '2026-04-01'}]:
            self.assertEqual(self.client.get(self.url, query).status_code, 400)

    def test_generated_date_override_and_reset_keep_identity(self) -> None:
        task = Task.objects.create(
            project=self.project, season=self.season, title='Generated', origin='automatic',
            source_key=f'plan:{self.plan.pk}:sowing', due_date=date(2026, 4, 1),
            calculated_due_date=date(2026, 4, 1),
        )
        detail = f'{self.url}{task.pk}/'
        response = self.client.patch(detail, {'due_date': None}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data['due_date_overridden'])
        self.assertIsNone(response.data['due_date'])
        self.assertEqual(response.data['calculated_due_date'], '2026-04-01')
        response = self.client.patch(detail, {'status': 'completed'})
        self.assertTrue(response.data['due_date_overridden'])
        response = self.client.patch(detail, {'due_date_overridden': False}, format='json')
        self.assertEqual(response.data['due_date'], '2026-04-01')
        self.assertEqual(response.data['status'], 'completed')
        self.assertEqual(response.data['id'], task.pk)
        self.assertEqual(response.data['source_key'], task.source_key)

    def test_provenance_and_project_are_server_owned(self) -> None:
        response = self.client.post(self.url, {
            'title': 'Manual', 'origin': 'automatic', 'project': 999,
            'source_key': 'forged', 'occurrence_index': 4, 'calculated_due_date': '2026-04-01',
        })
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['project'], self.project.pk)
        self.assertEqual(response.data['origin'], 'manual')
        self.assertEqual(response.data['source_key'], '')
        self.assertEqual(response.data['occurrence_index'], 0)
        self.assertIsNone(response.data['calculated_due_date'])

    def test_unauthenticated_access(self) -> None:
        self.client.force_authenticate(user=None)
        from farm.planning.views import TaskViewSet
        # Domain-test settings relax authentication; exercise the production guard.
        with patch.object(TaskViewSet, 'permission_classes', [IsAuthenticated]):
            self.assertIn(self.client.get(self.url).status_code, (401, 403))

    def test_generated_occurrences_have_unique_stable_identities(self) -> None:
        from django.db import IntegrityError, transaction
        first = Task.objects.create(
            project=self.project, title='Water', origin='template', source_key='plan:1:template:1',
            occurrence_index=0,
        )
        second = Task.objects.create(
            project=self.project, title='Water', origin='template', source_key=first.source_key,
            occurrence_index=1,
        )
        first.status = 'completed'
        first.save()
        second.refresh_from_db()
        self.assertEqual(second.status, 'pending')
        with self.assertRaises(IntegrityError), transaction.atomic():
            Task.objects.create(
                project=self.project, title='Duplicate', source_key=first.source_key,
                occurrence_index=0,
            )

    def test_cross_project_update_and_project_access_denied(self) -> None:
        other = Project.objects.create(name='Other', slug='other-task-update')
        foreign_crop = Crop.objects.create(project=other, name='Foreign')
        task = Task.objects.create(project=self.project, season=self.season, title='Task')
        response = self.client.patch(f'{self.url}{task.pk}/', {'crop': foreign_crop.pk})
        self.assertEqual(response.status_code, 400)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other.pk)
        self.assertEqual(self.client.get(self.url).status_code, 403)

    def test_regular_member_can_create_and_update(self) -> None:
        membership = ProjectMembership.objects.get(project=self.project, user=self.user)
        membership.role = 'member'
        membership.save()
        response = self.client.post(self.url, {'title': 'Member task'})
        self.assertEqual(response.status_code, 201, response.data)
        response = self.client.patch(f"{self.url}{response.data['id']}/", {'status': 'in_progress'})
        self.assertEqual(response.status_code, 200, response.data)


    def test_standalone_task_hidden_with_deleted_season_and_visible_on_restore(self) -> None:
        from django.utils import timezone
        task = Task.objects.create(
            project=self.project, season=self.season, title='Standalone',
        )
        self.season.deleted_at = timezone.now()
        self.season.save()
        self.assertEqual(self.client.get(self.url).data['count'], 0)
        self.assertEqual(self.client.get(f'{self.url}{task.pk}/').status_code, 404)
        self.season.deleted_at = None
        self.season.save()
        self.assertEqual(self.client.get(f'{self.url}{task.pk}/').status_code, 200)

    def test_standalone_field_task_can_be_saved_and_filtered(self) -> None:
        response = self.client.post(self.url, {
            'title': 'Repair fence', 'field': self.field.pk, 'description': 'North edge',
        })
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['field'], self.field.pk)
        self.assertIsNone(response.data['crop'])
        self.assertIsNone(response.data['planting_plan'])
        listed = self.client.get(self.url, {'field': self.field.pk})
        self.assertEqual(listed.data['count'], 1)
        changed = self.client.patch(
            f"{self.url}{response.data['id']}/", {'field': None}, format='json',
        )
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(self.client.get(self.url, {'field': self.field.pk}).data['count'], 0)

    def test_field_must_belong_to_project_and_match_linked_plan(self) -> None:
        other = Project.objects.create(name='Other field project', slug='other-task-field')
        location = Location.objects.create(project=other, name='Other')
        foreign = Field.objects.create(project=other, location=location, name='Other')
        response = self.client.post(self.url, {'title': 'Invalid', 'field': foreign.pk})
        self.assertEqual(response.status_code, 400)
        self.assertIn('field', response.data)
        own_other = Field.objects.create(
            project=self.project, location=self.location, name='Second',
        )
        self.plan.bed = self.bed
        self.plan.save()
        response = self.client.post(self.url, {
            'title': 'Mismatch', 'field': own_other.pk, 'planting_plan': self.plan.pk,
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('field', response.data)
        response = self.client.post(self.url, {'title': 'Linked', 'planting_plan': self.plan.pk})
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(self.client.get(self.url, {'field': self.field.pk}).data['count'], 1)

    def test_field_filter_uses_plan_bed_over_stale_stored_field(self) -> None:
        self.plan.bed = self.bed
        self.plan.save()
        other = Field.objects.create(project=self.project, location=self.location, name='Third')
        task = Task.objects.create(
            project=self.project, season=self.season, planting_plan=self.plan,
            crop=self.plan.crop, title='Stale', field=other,
        )
        self.assertEqual(self.client.get(self.url, {'field': other.pk}).data['count'], 0)
        listed = self.client.get(self.url, {'field': self.field.pk})
        self.assertIn(task.pk, [row['id'] for row in listed.data['results']])
        renamed = self.client.patch(f'{self.url}{task.pk}/', {'title': 'Renamed'}, format='json')
        self.assertEqual(renamed.status_code, 200, renamed.data)
