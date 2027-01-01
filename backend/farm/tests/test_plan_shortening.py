"""Shortening planting plans together with their bed (#3357)."""

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext

from farm.models import (
    BatchOperation,
    Crop,
    CropGrowingMethod,
    CropLoss,
    EntityRevision,
    PlantingPlan,
    Project,
    ProjectMembership,
)
from farm.services.bed_capacity import calculate_bed_capacity
from farm.services.growing_area_geometry import GeometryFacts, correct_version
from farm.tests.test_geometry_changes import (
    CONFIRM_URL,
    NEXT_YEAR,
    PREVIEW_URL,
    GeometryChangeTestCase,
    Version,
)

FT = 0.3048
SQFT = Decimal('0.09290304')


def day(month: int, of_month: int = 1) -> date:
    return date(NEXT_YEAR, month, of_month)


class PlanShorteningTestCase(GeometryChangeTestCase):
    def setUp(self):
        super().setUp()
        self.crop_.row_spacing_m, self.crop_.distance_within_row_m = 0.3, 0.1
        self.crop_.save()
        self.set_bed(20, 1.2)

    def set_bed(self, length: float, width: float) -> None:
        self.bed.length_m, self.bed.width_m = length, width
        self.bed.save()

    def rows(self, start, end, area, *, count=4, length='20', **values) -> PlantingPlan:
        plan = self.plan(start, end, area)
        for name, value in {
            'row_count': count, 'row_length_m': Decimal(length), **values,
        }.items():
            setattr(plan, name, value)
        plan.save()
        plan.refresh_from_db()
        return plan

    def offered(self, **body):
        response = self.preview(**(body or {'length_m': 18}))
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data['can_confirm'])
        self.assertIsNone(response.data['token'])
        self.assertIsNotNone(response.data['plan_shortening'], response.data)
        return response

    def accept(self, preview, request_id=None):
        return self.client.post(CONFIRM_URL, {
            'token': preview.data['plan_shortening']['token'],
            'request_id': str(request_id or uuid4()),
        }, format='json')

    def shorten(self, **body):
        receipt = self.accept(self.offered(**body))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        return receipt

    def assert_no_offer(self, **body):
        response = self.preview(**(body or {'length_m': 18}))
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data['can_confirm'])
        self.assertIsNone(response.data['plan_shortening'])
        return response

    def correction(self, **body):
        version = Version.objects.filter(bed=self.bed).latest('effective_from')
        return {'action': 'correction', 'season': None, 'version_id': version.pk,
                'revision': version.revision, **body}

    def assert_area(self, plan, area):
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal(area))

    def assert_fits(self, *plans):
        """The normal save check accepts every plan as it is stored now."""
        for plan in plans:
            plan.refresh_from_db()
            capacity = calculate_bed_capacity(
                self.bed, start=plan.operational_start_date,
                end=plan.operational_harvest_end_date, exclude_plan_id=plan.pk,
                harvest_start=plan.operational_harvest_start_date,
            )
            self.assertTrue(capacity.has_room_for(plan.area_usage_sqm), (plan, capacity))


class ShortenPlansRuleTest(PlanShorteningTestCase):
    def test_rows_along_the_bed_get_its_new_length(self):
        plan = self.rows(day(3), day(6), '24')
        offer = self.offered().data['plan_shortening']
        self.assertEqual(len(offer['plans']), 1)
        row = offer['plans'][0]
        self.assertEqual(row['id'], plan.pk)
        self.assertEqual(row['area_sqm'], {'old': 24.0, 'new': 21.6})
        self.assertEqual(row['row_length_m'], {'old': 20.0, 'new': 18.0})
        self.assertIsNone(row['row_count'])
        self.assertIsNone(row['plant_count'])
        self.shorten()
        self.assert_area(plan, '21.6')
        self.assertEqual((plan.row_count, plan.row_length_m), (4, Decimal('18')))
        self.assertFalse(plan.row_area_is_explicit)
        self.assertEqual(self.bed_at(day(1)).length_m, 18)
        self.assert_fits(plan)

    def test_a_preview_alone_changes_nothing(self):
        plan = self.rows(day(3), day(6), '24')
        self.offered()
        self.assert_area(plan, '24')
        self.assertEqual(plan.row_length_m, Decimal('20'))
        self.assertEqual(self.bed_at(day(1)).length_m, 20)

    def test_successive_plans_that_both_fill_the_bed_are_both_shortened(self):
        plans = [self.plan(day(3), day(5), '24'), self.plan(day(8), day(10), '24')]
        self.shorten()
        for plan in plans:
            self.assert_area(plan, '21.6')
        self.assert_fits(*plans)

    def test_two_plans_side_by_side_keep_half_of_the_bed_each(self):
        with_rows = self.rows(day(3), day(6), '12', count=2)
        by_area = self.plan(day(3), day(6), '12')
        self.shorten()
        self.assert_area(with_rows, '10.8')
        self.assertEqual((with_rows.row_count, with_rows.row_length_m), (2, Decimal('18')))
        self.assert_area(by_area, '10.8')
        self.assert_fits(with_rows, by_area)

    def test_two_plans_behind_each_other_keep_their_share_of_the_length(self):
        plans = [self.rows(day(3), day(6), '12', length='10') for _ in range(2)]
        self.shorten()
        for plan in plans:
            self.assert_area(plan, '10.8')
            self.assertEqual((plan.row_count, plan.row_length_m), (4, Decimal('9')))
        self.assert_fits(*plans)

    def test_a_plan_that_still_fits_is_left_alone(self):
        full = self.plan(day(3), day(5), '24')
        half = self.plan(day(8), day(10), '12')
        stamp = half.updated_at
        offer = self.offered().data['plan_shortening']
        self.assertEqual([row['id'] for row in offer['plans']], [full.pk])
        self.shorten()
        self.assert_area(half, '12')
        self.assertEqual(half.updated_at, stamp)

    def test_only_plans_on_an_overbooked_day_keep_their_share(self):
        first = self.plan(day(3), day(6), '12')
        overlapping = self.plan(day(5), day(8), '12')
        later = self.plan(day(8, 20), day(10), '12')
        self.shorten()
        self.assert_area(first, '10.8')
        self.assert_area(overlapping, '10.8')
        self.assert_area(later, '12')
        self.assert_fits(first, overlapping, later)

    def test_rows_longer_than_the_bed_follow_it_even_when_their_area_would_fit(self):
        full = self.plan(day(3), day(5), '24')
        narrow = self.rows(day(8), day(10), '12', count=2)
        self.shorten()
        self.assert_area(full, '21.6')
        self.assert_area(narrow, '10.8')
        self.assertEqual(narrow.row_length_m, Decimal('18'))

    def test_shorter_rows_alone_can_be_enough(self):
        rows = self.rows(day(3), day(6), '18', count=3)
        by_area = self.plan(day(3), day(6), '5.4')
        self.shorten()
        self.assert_area(rows, '16.2')
        self.assert_area(by_area, '5.4')
        self.assert_fits(rows, by_area)

    def test_rows_across_the_bed_lose_the_last_ones(self):
        plan = self.rows(day(3), day(6), '24', count=66, length='1.2')
        row = self.offered().data['plan_shortening']['plans'][0]
        self.assertEqual(row['row_count'], {'old': 66, 'new': 60})
        self.assertIsNone(row['row_length_m'])
        self.shorten()
        self.assert_area(plan, '21.6')
        self.assertEqual((plan.row_count, plan.row_length_m), (60, Decimal('1.2')))

    def test_an_area_entered_on_purpose_shrinks_with_the_rows_and_stays_one(self):
        self.plan(day(8), day(10), '24')
        plan = self.rows(day(3), day(6), '20', row_area_is_explicit=True)
        self.shorten()
        self.assert_area(plan, '18')
        self.assertEqual(plan.row_length_m, Decimal('18'))
        self.assertTrue(plan.row_area_is_explicit)

    def test_entered_plant_counts_follow_the_new_area(self):
        rows = self.rows(day(3), day(5), '24', row_plant_count=790)
        by_area = self.plan(day(8), day(10), '24')
        by_area.quantity = 800
        by_area.save()
        shown = {row['id']: row['plant_count']
                 for row in self.offered().data['plan_shortening']['plans']}
        self.assertEqual(shown[rows.pk], {'old': 790, 'new': 720})
        self.assertEqual(shown[by_area.pk], {'old': 800, 'new': 720})
        self.shorten()
        rows.refresh_from_db()
        by_area.refresh_from_db()
        self.assertEqual(rows.row_plant_count, 720)
        self.assertIsNone(by_area.quantity)

    def test_a_fixed_plant_count_that_still_fits_stays(self):
        rows = self.rows(day(3), day(5), '24', row_plant_count=500)
        self.shorten()
        rows.refresh_from_db()
        self.assertEqual(rows.row_plant_count, 500)

    def test_the_soft_harvest_phase_does_not_count(self):
        self.crop_.harvest_duration_days = 60
        self.crop_.save()
        first = self.plan(day(3), day(7), '24')
        PlantingPlan.objects.filter(pk=first.pk).update(
            harvest_date=day(5), operational_harvest_start_date=day(5),
        )
        second = self.plan(day(6), day(9), '12')
        self.shorten()
        self.assert_area(first, '21.6')
        self.assert_area(second, '12')


class ShortenPlansRoundingTest(PlanShorteningTestCase):
    """The bed 0.75 × 18.3 m stores 13.7 m² and holds 13.73 m² of plans (#3303)."""

    def setUp(self):
        super().setUp()
        self.crop_.row_spacing_m = 0.25
        self.crop_.save()
        self.set_bed(20, 0.75)

    def test_a_plan_that_filled_the_bed_fills_it_again(self):
        plan = self.plan(day(3), day(6), '15')
        self.shorten(length_m=18.3)
        self.assert_area(plan, '13.73')
        self.assert_fits(plan)

    def test_numeric_rows_match_the_area_the_row_editor_calculates(self):
        plan = self.rows(day(3), day(6), '15', count=3)
        self.shorten(length_m=18.3)
        self.assert_area(plan, '13.7')
        self.assertEqual(plan.row_length_m, Decimal('18.3'))

    def test_three_thirds_fit_again(self):
        plans = [self.plan(day(3), day(6), '5') for _ in range(3)]
        self.shorten(length_m=18.3)
        for plan in plans:
            self.assert_area(plan, '4.57')
        self.assert_fits(*plans)

    def test_three_single_rows_fit_again_and_accept_the_smaller_area(self):
        plans = [self.rows(day(3), day(6), '5', count=1) for _ in range(3)]
        self.shorten(length_m=18.3)
        for plan in plans:
            self.assert_area(plan, '4.57')
            self.assertEqual(plan.row_length_m, Decimal('18.3'))
            self.assertTrue(plan.row_area_is_explicit)
        self.assert_fits(*plans)

    def test_a_bed_in_feet_stays_exact(self):
        self.crop_.row_spacing_m, self.crop_.distance_within_row_m = 0.3048, 0.1016
        self.crop_.save()
        self.set_bed(60 * FT, 4 * FT)
        plans = [
            self.rows(day(3), day(5), str(240 * SQFT), length='18.288'),
            *[self.plan(day(8), day(10), str(80 * SQFT)) for _ in range(3)],
        ]
        self.shorten(length_m=50 * FT)
        self.assert_area(plans[0], 200 * SQFT)
        self.assertEqual(plans[0].row_length_m, Decimal('15.24'))
        for plan in plans[1:]:
            self.assert_area(plan, (Decimal('66.66') * SQFT).quantize(Decimal('1e-10')))
        self.assert_fits(*plans)


class PlanShorteningOfferTest(PlanShorteningTestCase):
    def test_no_offer_without_a_capacity_conflict(self):
        self.plan(day(3), day(6), '12')
        response = self.preview(length_m=18)
        self.assertTrue(response.data['can_confirm'])
        self.assertIsNone(response.data['plan_shortening'])

    def test_no_offer_for_another_width_or_a_declared_area(self):
        self.plan(day(3), day(6), '24')
        self.assert_no_offer(width_m=1)
        self.assert_no_offer(length_m=18, width_m=1.1)
        self.assert_no_offer(length_m=None, width_m=None, area_sqm='20')

    def test_no_offer_in_graphic(self):
        self.plan(day(3), day(6), '24')
        self.assert_no_offer(length_m=18, graphic_position_edit=True)

    def test_a_plan_placed_in_graphic_keeps_blocking(self):
        placed = self.plan(day(3), day(6), '12')
        placed.layout = {'kind': 'area', 'x_m': 0, 'y_m': 10, 'width_m': 1.2, 'length_m': 10}
        placed.save()
        other = self.plan(day(3), day(6), '12')
        response = self.assert_no_offer()
        self.assertEqual(
            {item['code'] for item in response.data['conflicts']},
            {'geometry_capacity_exceeded', 'geometry_layouts_outside'},
        )
        self.assert_area(placed, '12')
        self.assert_area(other, '12')

    def test_a_placed_plan_that_shares_the_overbooked_day_blocks_the_offer(self):
        placed = self.plan(day(3), day(6), '12')
        placed.layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 10}
        placed.save()
        self.plan(day(3), day(6), '12')
        self.assert_no_offer()

    def test_a_placed_plan_that_still_fits_alone_does_not(self):
        placed = self.plan(day(8), day(10), '12')
        placed.layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 10}
        placed.save()
        full = self.plan(day(3), day(6), '24')
        self.shorten()
        self.assert_area(full, '21.6')
        self.assert_area(placed, '12')

    def test_started_or_recorded_cultivation_is_never_shortened(self):
        season = date.today()
        started = self.plan(season - timedelta(days=5), season + timedelta(days=30), '24')
        self.assert_no_offer(**self.correction(length_m=18))
        started.delete()
        planned = self.plan(day(3), day(6), '24')
        self.offered(**self.correction(length_m=18))
        CropLoss.objects.create(
            project=self.project, planting_plan=planned, date=day(4), loss_type='total',
            cause='frost',
        )
        self.assert_no_offer(**self.correction(length_m=18))

    def test_no_offer_when_the_bed_was_overbooked_before(self):
        self.plan(day(3), day(6), '30')
        self.assert_no_offer()

    def test_no_offer_when_no_plant_would_be_left(self):
        self.crop_.distance_within_row_m = 19
        self.crop_.save()
        self.rows(day(3), day(6), '24')
        self.assert_no_offer()

    def test_plans_outside_the_checked_period_stay_as_they_are(self):
        self.plan(day(3), day(6), '24')
        earlier = self.plan(date(NEXT_YEAR - 1, 1, 5), date(NEXT_YEAR - 1, 2, 20), '24')
        self.shorten()
        self.assert_area(earlier, '24')

    def test_the_offer_reads_a_constant_number_of_queries(self):
        method = CropGrowingMethod.objects.create(
            crop=self.crop_, name='Eng', cultivation_type='direct_sowing', row_spacing_m=0.3,
        )

        def queries(count: int) -> int:
            for _ in range(count):
                self.rows(day(3), day(6), '3', count=1, growing_method=method,
                          row_plant_count=100)
            with CaptureQueriesContext(connection) as captured:
                self.offered(length_m=5)
            return len(captured)

        few = queries(4)
        with self.assertNumQueries(few):
            self.offered(length_m=5)
        self.assertEqual(queries(4), few)


class ConfirmPlanShorteningTest(PlanShorteningTestCase):
    def test_a_plan_changed_after_the_offer_makes_it_stale(self):
        plan = self.rows(day(3), day(6), '24')
        offer = self.offered()
        plan.notes = 'Neu'
        plan.save()
        response = self.accept(offer)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_preview_stale')
        self.assert_area(plan, '24')
        self.assertEqual(self.bed_at(day(1)).length_m, 20)

    def test_a_new_plan_or_other_spacing_makes_the_offer_stale(self):
        plan = self.rows(day(3), day(6), '24', row_plant_count=800)
        offer = self.offered()
        added = self.plan(day(8), day(10), '1')
        self.assertEqual(self.accept(offer).data['code'], 'geometry_preview_stale')
        added.delete()
        offer = self.offered()
        Crop.objects.filter(pk=self.crop_.pk).update(distance_within_row_m=0.2)
        self.assertEqual(self.accept(offer).data['code'], 'geometry_preview_stale')
        self.assert_area(plan, '24')

    def test_a_bed_changed_after_the_offer_makes_it_stale(self):
        self.rows(day(3), day(6), '24')
        offer = self.offered()
        version = Version.objects.get(bed=self.bed)
        correct_version(version, GeometryFacts.from_version(version))
        self.assertEqual(self.accept(offer).status_code, 409)

    def test_client_values_are_ignored(self):
        plan = self.rows(day(3), day(6), '24')
        response = self.client.post(CONFIRM_URL, {
            'token': self.offered().data['plan_shortening']['token'],
            'request_id': str(uuid4()),
            'plans': [{'id': plan.pk, 'area_sqm': 1}],
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assert_area(plan, '21.6')

    def test_a_repeated_confirmation_replays_its_receipt(self):
        plan = self.rows(day(3), day(6), '24')
        offer, request_id = self.offered(), uuid4()
        first = self.accept(offer, request_id)
        self.assertEqual(self.accept(offer, request_id).data, first.data)
        self.assert_area(plan, '21.6')
        self.assertFalse([key for key in first.data if key.startswith('_')])

    def test_offers_stay_with_their_user_and_project(self):
        self.rows(day(3), day(6), '24')
        offer = self.offered()
        other = get_user_model().objects.create_user(username='other', password='x', is_active=True)
        ProjectMembership.objects.create(user=other, project=self.project, role='admin')
        self.client.force_authenticate(user=other)
        self.assertEqual(self.accept(offer).data['code'], 'geometry_preview_stale')

        stranger = get_user_model().objects.create_user(
            username='stranger', password='x', is_active=True,
        )
        foreign = Project.objects.create(name='Fremd', slug='foreign-shortening')
        ProjectMembership.objects.create(user=stranger, project=foreign, role='admin')
        self.client.force_authenticate(user=stranger)
        response = self.client.post(PREVIEW_URL, {
            'kind': 'bed', 'id': self.bed.pk, 'action': 'physical_change',
            'season': self.next_season.pk, 'length_m': 18,
        }, format='json', HTTP_X_PROJECT_ID=str(foreign.pk))
        self.assertIn(response.status_code, (403, 404, 409))
        self.assertNotIn('plan_shortening', response.data)

    def test_a_correction_shortens_plans_too(self):
        plan = self.rows(day(3), day(6), '24')
        self.shorten(**self.correction(length_m=18))
        self.assert_area(plan, '21.6')
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.length_m, 18)


    def test_the_shortened_plan_can_be_saved_with_the_normal_capacity_check(self):
        plan = self.rows(day(3), day(6), '24', row_plant_count=790, season=self.next_season)
        self.shorten()
        self.assert_area(plan, '21.6')
        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{plan.pk}/?check_bed_area=1',
            {'area_usage_sqm': '21.6', 'row_plant_count': plan.row_plant_count,
             'planting_date': day(3, 2).isoformat()},
            format='json', HTTP_X_SEASON_ID=str(self.next_season.pk),
        )
        self.assertEqual(response.status_code, 200, response.data)


class UndoPlanShorteningTest(PlanShorteningTestCase):
    def snapshot(self, *plans):
        return [
            PlantingPlan.objects.values(
                'area_usage_sqm', 'quantity', 'row_count', 'row_length_m', 'row_plant_count',
                'row_area_is_explicit',
            ).get(pk=plan.pk)
            for plan in plans
        ]

    def revert(self, batch):
        return self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')

    def test_bed_and_plans_are_one_history_entry(self):
        plan = self.rows(day(3), day(6), '24')
        receipt = self.shorten()
        batch = BatchOperation.objects.get(pk=receipt.data['batch_id'])
        revision = batch.revisions.get(entity_type='planting_plan')
        self.assertEqual(revision.object_id, plan.pk)
        self.assertEqual(revision.action, EntityRevision.ACTION_UPDATED)
        self.assertLessEqual({'area_usage_sqm', 'row_length_m'}, set(revision.changed_fields))
        self.assertTrue(batch.revisions.filter(entity_type='bed').exists())
        revisions = EntityRevision.objects.filter(entity_type='planting_plan')
        self.assertEqual(revisions.filter(object_id=plan.pk).count(), 1)

    def _check_undo_and_redo(self, **body):
        plans = [
            self.rows(day(3), day(5), '24', row_plant_count=790),
            self.plan(day(8), day(10), '24'),
        ]
        plans[1].quantity = 800
        plans[1].save()
        before = self.snapshot(*plans)
        receipt = self.shorten(**body)
        after = self.snapshot(*plans)
        self.assertNotEqual(before, after)
        undone = self.undo(receipt)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.snapshot(*plans), before)
        self.assertEqual(self.bed_at(day(1)).length_m, 20)

        inverse = BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_REVERTED,
        ).latest('pk')
        redone = self.revert(inverse)
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.snapshot(*plans), after)
        self.assertEqual(self.bed_at(day(1)).length_m, 18)

        again = self.undo(redone)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(self.snapshot(*plans), before)
        self.assertEqual(self.bed_at(day(1)).length_m, 20)

    def test_one_undo_and_redo_for_a_change_from_a_season(self):
        self._check_undo_and_redo(length_m=18)

    def test_one_undo_and_redo_for_a_correction(self):
        self._check_undo_and_redo(**self.correction(length_m=18))

    def test_undo_keeps_other_edits_of_the_plan(self):
        plan = self.rows(day(3), day(6), '24')
        receipt = self.shorten()
        plan.refresh_from_db()
        plan.notes = 'Später ergänzt'
        plan.save()
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assert_area(plan, '24')
        self.assertEqual(plan.notes, 'Später ergänzt')

    def test_undo_is_refused_when_a_shortened_value_or_the_bed_changed(self):
        plan = self.rows(day(3), day(6), '24')
        receipt = self.shorten()
        for values, original in (
            ({'area_usage_sqm': Decimal('20')}, {'area_usage_sqm': Decimal('21.6')}),
            ({'bed': None}, {'bed': self.bed}),
        ):
            PlantingPlan.objects.filter(pk=plan.pk).update(**values)
            response = self.undo(receipt)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.data['code'], 'geometry_undo_changed')
            PlantingPlan.objects.filter(pk=plan.pk).update(**original)
        self.assertEqual(self.bed_at(day(1)).length_m, 18)
        self.assertEqual(self.undo(receipt).status_code, 200)

    def test_undo_is_refused_when_the_old_areas_no_longer_fit(self):
        plan = self.plan(day(3), day(6), '24')
        receipt = self.shorten()
        PlantingPlan.objects.filter(pk=plan.pk).update(area_usage_sqm=Decimal('21.6'))
        self.plan(day(3), day(6), '1')
        response = self.undo(receipt)
        self.assertEqual(response.data['code'], 'geometry_undo_blocked')
        self.assert_area(plan, '21.6')

    def test_two_shortenings_are_undone_one_after_the_other(self):
        plan = self.rows(day(3), day(6), '24')
        first = self.shorten()
        second = self.shorten(length_m=15)
        self.assert_area(plan, '18')
        self.assertEqual(self.undo(second).status_code, 200)
        self.assert_area(plan, '21.6')
        undone = self.undo(first)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assert_area(plan, '24')
