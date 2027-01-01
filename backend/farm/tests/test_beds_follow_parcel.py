"""Beds follow when the length of their parcel changes (#3358)."""

import json
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import SimpleTestCase
from django.test.utils import CaptureQueriesContext

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
)
from farm.services.beds_follow_parcel import ParcelLengthChange
from farm.services.graphic_child_placement import area_units_per_meter
from farm.services.growing_area_geometry import (
    GeometryFacts,
    correct_version,
    refresh_present_mirrors,
    resolve_geometry,
)
from farm.tests.test_geometry_changes import CONFIRM_URL, NEXT_YEAR, GeometryChangeTestCase
from farm.tests.test_plan_shortening import day

Version = GrowingAreaGeometryVersion
RESET_URL = '/openfarmplanner/api/growing-area-geometry/reset-beds/'
FT = 0.3048
SHARED_CASES = json.loads(
    (Path(__file__).resolve().parents[3] / 'tests/fixtures/beds_follow_parcel.json').read_text(),
)


def parcel_facts(length, width=10.0):
    return GeometryFacts.from_measurements('field', length, width, None, None)


def bed_facts(length, width=0.75, area=None):
    return GeometryFacts.from_measurements('bed', length, width, area, 1)


class BedsFollowRuleTest(SimpleTestCase):
    def new_length(self, old, new, bed, *, across=False, width=10.0):
        change = ParcelLengthChange.between(parcel_facts(old, width), parcel_facts(new, width))
        facts = change and change.bed_facts(bed, runs_across=across)
        return facts and facts.length_m

    def test_every_row_of_the_table(self):
        for old, new, bed, expected in (
            (20, 18, 20, 18), (20, 22, 20, 22),
            (20, 18, 12, None), (20, 18, 18, None), (20, 10, 12, 10), (20, 18, 19, 18),
            (20, 22, 12, None), (20, 22, 19.9, None),
        ):
            with self.subTest(old=old, new=new, bed=bed):
                self.assertEqual(self.new_length(old, new, bed_facts(bed)), expected)

    def test_a_bed_that_was_longer_than_its_parcel_gets_shorter_with_it(self):
        self.assertEqual(self.new_length(20, 18, bed_facts(21)), 18)
        self.assertIsNone(self.new_length(20, 22, bed_facts(21)))

    def test_the_same_length_entered_in_feet_and_metres_is_the_same_length(self):
        self.assertEqual(self.new_length(20, 22, bed_facts(65.62 * FT)), 22)
        self.assertEqual(self.new_length(65.62 * FT, 72 * FT, bed_facts(20)), 72 * FT)
        self.assertIsNone(self.new_length(20, 22, bed_facts(65.60 * FT)))
        self.assertIsNone(self.new_length(20, 65.62 * FT, bed_facts(20)))

    def test_beds_across_the_parcel_stay(self):
        self.assertIsNone(self.new_length(20, 18, bed_facts(20), across=True))
        self.assertIsNone(self.new_length(10, 8, bed_facts(20), width=25))
        self.assertEqual(self.new_length(20, 18, bed_facts(20), width=25), 18)

    def test_beds_without_both_sides_stay(self):
        for facts in (
            bed_facts(None, None, 15), bed_facts(20, None, 15), bed_facts(None, 0.75, 15),
        ):
            self.assertIsNone(self.new_length(20, 18, facts))

    def test_a_first_or_removed_parcel_length_moves_nothing(self):
        self.assertIsNone(ParcelLengthChange.between(parcel_facts(None), parcel_facts(18)))
        self.assertIsNone(ParcelLengthChange.between(parcel_facts(20), parcel_facts(None)))
        self.assertIsNone(ParcelLengthChange.between(parcel_facts(20), parcel_facts(20, 12)))

    def test_a_bed_keeps_its_length_when_the_new_area_cannot_be_stored(self):
        self.assertIsNone(self.new_length(20, 0.1, bed_facts(20, 0.05)))
        self.assertIsNone(self.new_length(20, 1e9, bed_facts(20, 9)))


class SavedOffsetTest(SimpleTestCase):
    def test_saved_offsets_keep_their_place_in_metres(self):
        """The preview in Graphic reads the same offsets (#3364)."""
        for case in SHARED_CASES['storedPositions']:
            with self.subTest(case=case):
                old, new = (
                    area_units_per_meter('bed', (case[key]['width'], case[key]['length']))
                    for key in ('from', 'to')
                )
                for index, axis in enumerate(('x', 'y')):
                    self.assertAlmostEqual(
                        case['position'][axis] / old[index] * new[index],
                        case['expected'][axis], places=9,
                    )


class BedsFollowTestCase(GeometryChangeTestCase):
    """A parcel of 20 m with eight beds of 20 m and one of 12 m."""

    def setUp(self):
        super().setUp()
        self.field.length_m, self.field.width_m = 20, 10
        self.field.save()
        self.bed.length_m, self.bed.width_m, self.bed.area_sqm = 20, 0.75, None
        self.bed.save()
        self.long_beds = [self.bed, *(self.add_bed(f'Bed {n}', 20) for n in range(2, 9))]
        self.short_bed = self.add_bed('Bed 9', 12)
        self.url = f'/openfarmplanner/api/fields/{self.field.pk}/'

    def add_bed(self, name, length, width=0.75, **values):
        return Bed.objects.create(
            project=self.project, field=self.field, name=name, length_m=length, width_m=width,
            **values,
        )

    def preview_parcel(self, length, **body):
        response = self.preview(kind='field', id=self.field.pk, length_m=length, **body)
        self.assertEqual(response.status_code, 200, response.data)
        return response

    def correction(self):
        version = Version.objects.applicable().filter(field=self.field).latest('effective_from')
        return {'action': 'correction', 'season': None, 'version_id': version.pk,
                'revision': version.revision}

    def change(self, length, **body):
        """Save without an offer, like the client that needs no dialog."""
        preview = self.preview_parcel(length, **body)
        self.assertTrue(preview.data['can_confirm'], preview.data['conflicts'])
        receipt = self.confirm(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        return receipt

    def accept(self, preview):
        return self.client.post(CONFIRM_URL, {
            'token': preview.data['plan_shortening']['token'], 'request_id': str(uuid4()),
        }, format='json')

    def lengths(self, on=None):
        beds = [*self.long_beds, self.short_bed]
        resolved = resolve_geometry(self.project, on or day(1), beds=[bed.pk for bed in beds])
        return [resolved.get('bed', bed.pk).length_m for bed in beds]

    def parcel_length(self, on=None):
        entry = resolve_geometry(self.project, on or day(1), fields=[self.field.pk])
        return entry.get('field', self.field.pk).length_m

    def reset(self, receipt, request_id=None, client=None):
        return (client or self.client).post(RESET_URL, {
            'batch_id': receipt.data['batch_id'], 'request_id': str(request_id or uuid4()),
        }, format='json')

    def revert_latest(self):
        batch = BatchOperation.objects.latest('pk')
        return self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')


class BedsFollowSeasonChangeTest(BedsFollowTestCase):
    def test_shorter_parcel_takes_its_full_length_beds_along(self):
        preview = self.preview_parcel(18)
        expected = {'count': 8, 'previous_length_m': 20, 'length_m': 18}
        self.assertEqual(preview.data['bed_lengths'], expected)
        self.assertEqual(preview.data['warnings'], [])
        receipt = self.change(18)
        self.assertEqual(receipt.data['bed_lengths'], expected)
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        # The change starts with the season; today everything is as it was.
        self.assertEqual(self.lengths(date.today()), [20] * 8 + [12])
        self.assertEqual(self.parcel_length(date.today()), 20)

    def test_a_bed_that_no_longer_fits_is_cut_as_well(self):
        receipt = self.change(10)
        self.assertEqual(self.lengths(), [10] * 9)
        self.assertEqual(
            receipt.data['bed_lengths'], {'count': 9, 'previous_length_m': None, 'length_m': 10},
        )

    def test_longer_parcel_takes_only_its_full_length_beds_along(self):
        plan = self.plan(day(3), day(5), '15')
        receipt = self.change(22)
        self.assertEqual(self.lengths(), [22] * 8 + [12])
        self.assertEqual(receipt.data['bed_lengths']['length_m'], 22)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('15'))

    def test_no_bed_changes_when_all_are_shorter_than_both_lengths(self):
        Bed.objects.exclude(pk=self.short_bed.pk).delete()
        receipt = self.change(18)
        self.assertNotIn('bed_lengths', receipt.data)
        self.assertEqual(self.bed_length(self.short_bed), 12)

    def bed_length(self, bed, on=None):
        return resolve_geometry(
            self.project, on or day(1), beds=[bed.pk],
        ).get('bed', bed.pk).length_m

    def test_a_plan_that_still_fits_needs_no_offer(self):
        plan = self.plan(day(3), day(5), '7.5')
        preview = self.preview_parcel(18)
        self.assertTrue(preview.data['can_confirm'])
        self.assertIsNone(preview.data['plan_shortening'])
        self.change(18)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('7.5'))
        self.assertEqual(self.lengths()[0], 18)

    def test_plans_that_no_longer_fit_are_offered_for_all_beds_and_saved_together(self):
        plans = [self.plan(day(3), day(5), '15', bed=bed) for bed in self.long_beds[:2]]
        untouched = self.plan(day(3), day(5), '9', bed=self.short_bed)
        preview = self.preview_parcel(18)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['token'])
        offer = preview.data['plan_shortening']
        self.assertEqual([item['id'] for item in offer['plans']], [plan.pk for plan in plans])
        self.assertEqual(offer['plans'][0]['area_sqm'], {'old': 15.0, 'new': 13.5})
        self.assertEqual(
            [item['bed_name'] for item in preview.data['conflicts']],
            [bed.name for bed in self.long_beds[:2]],
        )
        # Cancelling saves nothing.
        self.assertEqual(self.lengths(), [20] * 8 + [12])
        receipt = self.accept(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertEqual(receipt.data['bed_lengths']['count'], 8)
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        for plan in plans:
            plan.refresh_from_db()
            self.assertEqual(plan.area_usage_sqm, Decimal('13.5'))
        untouched.refresh_from_db()
        self.assertEqual(untouched.area_usage_sqm, Decimal('9'))

        undone = self.undo(receipt)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.lengths(), [20] * 8 + [12])
        self.assertEqual(self.parcel_length(), 20)
        plans[0].refresh_from_db()
        self.assertEqual(plans[0].area_usage_sqm, Decimal('15'))
        redone = self.revert_latest()
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual((self.lengths(), self.parcel_length()), ([18] * 8 + [12], 18))
        plans[0].refresh_from_db()
        self.assertEqual(plans[0].area_usage_sqm, Decimal('13.5'))

    def test_one_bed_that_cannot_follow_blocks_everything_and_is_named(self):
        self.plan(day(3), day(5), '15', bed=self.long_beds[0])
        placed = self.plan(day(3), day(5), '15', bed=self.long_beds[1])
        placed.layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.75, 'length_m': 10}
        placed.save()
        preview = self.preview_parcel(18)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['plan_shortening'])
        self.assertEqual(
            {item['bed_id'] for item in preview.data['conflicts']}, {self.long_beds[1].pk},
        )
        self.assertEqual(self.lengths(), [20] * 8 + [12])

    def test_a_layout_outside_the_shorter_bed_blocks(self):
        plan = self.plan(day(3), day(5), '1')
        plan.layout = {'kind': 'area', 'x_m': 0, 'y_m': 18.5, 'width_m': 0.75, 'length_m': 1}
        plan.save()
        preview = self.preview_parcel(18)
        self.assertEqual(
            [(item['code'], item['bed_id']) for item in preview.data['conflicts']],
            [('geometry_layouts_outside', self.bed.pk)],
        )

    def test_recorded_cultivation_blocks_a_change_from_its_season_as_before(self):
        plan = self.plan(day(3), day(5), '1')
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=day(3))
        preview = self.preview_parcel(18)
        self.assertEqual(
            [item['code'] for item in preview.data['conflicts']], ['geometry_physical_use'],
        )

    def test_beds_that_fill_the_parcel_still_do_at_any_length(self):
        self.field.width_m = 6.75
        self.field.save()
        self.add_bed('Bed 10', 20)
        Bed.objects.filter(pk=self.short_bed.pk).delete()
        for bed in self.long_beds:
            self.plan(day(3), day(5), '1', bed=bed)
        for length in (18.35, 20.37, 7.77):
            with self.subTest(length=length):
                self.change(length)
                self.assertEqual(self.bed_length(self.bed), length)
                self.assertEqual(self.bed_length(Bed.objects.get(name='Bed 10')), length)

    def test_beds_that_cannot_grow_stay_without_blocking_the_parcel(self):
        # Together the longer beds would need more than the declared area of the parcel.
        self.field.length_m, self.field.width_m = 20, None
        self.field.area_sqm = Decimal('130')
        self.field.save()
        receipt = self.change(22)
        self.assertNotIn('bed_lengths', receipt.data)
        self.assertEqual(self.lengths(), [20] * 8 + [12])

    def test_a_bed_does_not_grow_into_a_crop_placed_on_the_parcel(self):
        for index, bed in enumerate(self.long_beds[:2]):
            BedLayout.objects.create(
                project=self.project, location=self.location, bed=bed, x=index * 40, y=0,
            )
        PlantingPlan.objects.create(
            project=self.project, crop=self.crop, planting_date=day(3), season=self.next_season,
            parcel=self.field, direct_area=True, area_usage_sqm=Decimal('0.5'),
            layout={'kind': 'area', 'x_m': 0.1, 'y_m': 21, 'width_m': 0.5, 'length_m': 1},
        )
        self.change(22)
        lengths = self.lengths()
        self.assertEqual(lengths[:2], [20, 22])

    def test_beds_across_without_length_or_retired_stay(self):
        across = self.add_bed('Across', 20)
        BedLayout.objects.create(
            project=self.project, location=self.location, bed=across, x=0, y=0,
            runs_across_parcel=True,
        )
        declared = self.add_bed('Declared', None, None, area_sqm=Decimal('8'))
        retired = self.add_bed('Retired', 20)
        Version.objects.create(
            project=self.project, bed=retired, parent_field=self.field, effective_from=day(1),
            origin=Version.ORIGIN_RETIREMENT, state=Version.STATE_RETIRED,
            length_m=20, width_m=0.75, confirmed_area_sqm=15,
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        receipt = self.change(18)
        self.assertEqual(receipt.data['bed_lengths']['count'], 8)
        for bed in (across, declared, retired):
            self.assertLessEqual(Version.objects.filter(
                bed=bed, origin=Version.ORIGIN_PHYSICAL_CHANGE,
            ).count(), 0)

    def test_later_recorded_lengths_follow_the_same_rule(self):
        for bed, length in ((self.long_beds[0], 15), (self.long_beds[1], 20)):
            Version.objects.create(
                project=self.project, bed=bed, parent_field=self.field,
                effective_from=date(NEXT_YEAR + 1, 1, 1), origin=Version.ORIGIN_PHYSICAL_CHANGE,
                length_m=length, width_m=1, confirmed_area_sqm=length,
                measurement_basis=Version.BASIS_DIMENSIONS,
            )
        receipt = self.change(18)
        self.assertEqual(receipt.data['bed_lengths']['count'], 8)
        later = self.lengths(date(NEXT_YEAR + 1, 6, 1))
        self.assertEqual(later[:3], [15, 18, 18])
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(date(NEXT_YEAR + 1, 6, 1))[:3], [15, 20, 20])

    def test_beds_keep_their_length_beyond_the_period_of_the_change(self):
        later = date(NEXT_YEAR + 1, 1, 1)
        Version.objects.create(
            project=self.project, field=self.field, parent_location=self.location,
            effective_from=later, origin=Version.ORIGIN_PHYSICAL_CHANGE,
            length_m=20, width_m=12, confirmed_area_sqm=240,
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        receipt = self.change(18)
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        self.assertEqual(self.lengths(later), [20] * 8 + [12])
        before = Version.objects.count()
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(), [20] * 8 + [12])
        self.assertEqual(Version.objects.count(), before - 1 - 16)

    def test_a_setup_of_the_same_season_is_replaced_and_restored(self):
        Version.objects.filter(project=self.project).update(
            origin=Version.ORIGIN_NEW_AREA, effective_from=day(1),
        )
        self.plan(day(3), day(5), '1')
        receipt = self.change(18)
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        self.assertEqual(Version.objects.filter(bed__isnull=False, superseded=True).count(), 8)
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(), [20] * 8 + [12])
        self.assertFalse(Version.objects.filter(superseded=True).exists())

    def test_a_preview_is_stale_once_a_bed_or_plan_changed(self):
        def shorten_bed():
            self.bed.length_m = 19
            self.bed.save()

        for change in (lambda: self.plan(day(3), day(5), '1'), shorten_bed):
            preview = self.preview_parcel(18)
            change()
            response = self.confirm(preview)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.data['code'], 'geometry_preview_stale')
        self.assertEqual(self.lengths(), [19] + [20] * 7 + [12])

    def test_feet_keep_exact_areas(self):
        self.field.length_m, self.field.width_m = 100 * FT, 30 * FT
        self.field.save()
        for bed in self.long_beds:
            bed.length_m, bed.width_m, bed.area_sqm = 100 * FT, 2.5 * FT, None
            bed.save()
        plan = self.plan(day(3), day(5), str(Decimal('250') * Decimal('0.09290304')))
        preview = self.preview_parcel(90 * FT)
        receipt = self.accept(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertEqual(self.lengths()[0], 90 * FT)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('225') * Decimal('0.09290304'))

    def test_queries_do_not_grow_with_beds_and_plans(self):
        def queries(length):
            with CaptureQueriesContext(connection) as preview_queries:
                preview = self.preview_parcel(length)
            self.assertIsNotNone(preview.data['plan_shortening'])
            return len(preview_queries)

        def confirm_queries(length):
            preview = self.preview_parcel(length)
            with CaptureQueriesContext(connection) as captured:
                receipt = self.confirm(preview)
            self.assertEqual(receipt.status_code, 200, receipt.data)
            return len(captured)

        for bed in self.long_beds[:2]:
            self.plan(day(3), day(5), '15', bed=bed)
        few = queries(18)
        for bed in self.long_beds[2:]:
            self.plan(day(3), day(5), '15', bed=bed)
        for number in range(20, 32):
            self.plan(day(3), day(5), '2.2', bed=self.add_bed(f'Bed {number}', 20, 0.11))
        self.assertEqual(queries(18), few)

        PlantingPlan.objects.all().delete()
        confirm_queries(19)  # starts the versions of the season
        many = confirm_queries(18)
        Bed.objects.filter(name__in=[f'Bed {number}' for number in range(20, 32)]).delete()
        self.assertEqual(confirm_queries(17), many)


class BedsFollowUnusedParcelTest(BedsFollowTestCase):
    def patch(self, length, **headers):
        return self.client.patch(self.url, {'length_m': length}, format='json', **headers)

    def test_a_direct_save_takes_the_beds_along_in_one_history_entry(self):
        revisions = EntityRevision.objects.count()
        response = self.patch(18)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['length_m'], 18)
        lengths = dict(response.data['bed_lengths'])
        batch = BatchOperation.objects.get(pk=lengths.pop('batch_id'))
        self.assertEqual(lengths, {'count': 8, 'previous_length_m': 20, 'length_m': 18})
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        self.bed.refresh_from_db()
        self.field.refresh_from_db()
        self.assertEqual((self.bed.length_m, self.bed.area_sqm), (18, Decimal('13.5')))
        self.assertEqual((self.field.length_m, self.field.area_sqm), (18, Decimal('180')))
        visible = EntityRevision.objects.filter(
            entity_type__in=('field', 'bed'), pk__gt=0,
        ).order_by('-pk')[:9]
        self.assertEqual({revision.batch_operation_id for revision in visible}, {batch.pk})
        self.assertEqual(batch.revisions.count(), 9)
        self.assertGreater(EntityRevision.objects.count(), revisions)
        undone = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual((self.lengths(), self.parcel_length()), ([20] * 8 + [12], 20))

    def test_other_values_of_the_same_save_are_kept(self):
        response = self.client.patch(
            self.url, {'length_m': 22, 'name': 'Renamed', 'width_m': 11}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.field.refresh_from_db()
        self.assertEqual(
            (self.field.name, self.field.length_m, self.field.width_m), ('Renamed', 22, 11),
        )
        self.assertEqual(self.lengths(), [22] * 8 + [12])

    def test_a_setup_of_the_selected_season_is_corrected_with_its_beds(self):
        Version.objects.filter(project=self.project).update(
            origin=Version.ORIGIN_NEW_AREA, effective_from=day(1),
        )
        response = self.patch(18, HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['bed_lengths']['count'], 8)
        self.assertEqual(self.lengths(), [18] * 8 + [12])

    def test_beds_as_large_as_the_old_parcel_do_not_reject_the_shorter_one(self):
        Bed.objects.exclude(pk=self.bed.pk).delete()
        self.bed.width_m, self.bed.area_sqm = 10, None
        self.bed.save()
        response = self.patch(18)
        self.assertEqual(response.status_code, 200, response.data)
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.length_m, 18)

    def test_the_detail_correction_reaches_its_preview_with_beds_that_fill_the_parcel(self):
        Bed.objects.exclude(pk=self.bed.pk).delete()
        self.bed.width_m, self.bed.area_sqm = 10, None
        self.bed.save()
        shown = self.client.get(self.url).data
        match = {
            key: shown['geometry'][key]
            for key in ('as_of', 'version_id', 'revision', 'timeline_revision')
        }
        response = self.client.patch(f'{self.url}?geometry_action=correction', {
            'length_m': 18, 'expected_geometry': {**match, 'updated_at': shown['updated_at']},
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.json()['code'], 'geometry_preview_required')
        self.assertNotIn('graphic_resize', response.json())
        receipt = self.change(18, **self.correction())
        self.assertEqual(receipt.data['bed_lengths']['count'], 1)

    def test_beds_that_cannot_follow_send_a_shorter_parcel_to_the_preview(self):
        # The parcel's version starts before the bed became narrower.
        long_ago = date.today() - timedelta(days=800)
        Version.objects.filter(project=self.project).update(effective_from=long_ago)
        Version.objects.filter(bed=self.short_bed).update(width_m=16, confirmed_area_sqm=192)
        Version.objects.create(
            project=self.project, bed=self.short_bed, parent_field=self.field,
            effective_from=long_ago + timedelta(days=30), origin=Version.ORIGIN_PHYSICAL_CHANGE,
            length_m=12, width_m=0.75, confirmed_area_sqm=9,
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        self.assertEqual(self.patch(22).status_code, 200)
        response = self.patch(11.9)
        self.assertEqual(response.status_code, 409)
        preview = self.preview_parcel(11.9, **self.correction())
        self.assertFalse(preview.data['can_confirm'])
        self.assertTrue(preview.data['conflicts'])

    def test_a_parcel_moved_in_the_same_save_keeps_its_beds_with_it(self):
        target = Location.objects.create(project=self.project, name='Elsewhere')
        response = self.client.patch(
            self.url, {'length_m': 18, 'location': target.pk}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.field.refresh_from_db()
        self.assertEqual((self.field.location_id, self.field.length_m), (target.pk, 18))
        self.assertEqual(self.lengths(), [18] * 8 + [12])

    def test_changes_without_following_beds_are_saved_as_before(self):
        for body in ({'width_m': 12}, {'name': 'Other'}, {'length_m': None}):
            with self.subTest(body=body):
                response = self.client.patch(self.url, body, format='json')
                self.assertEqual(response.status_code, 200, response.data)
                self.assertNotIn('bed_lengths', response.data)
        self.assertEqual(self.lengths(), [20] * 8 + [12])
        self.assertFalse(BatchOperation.objects.exists())

    def test_a_position_edit_in_graphic_takes_the_beds_along(self):
        response = self.client.patch(
            self.url, {'length_m': 22, 'graphic_position_edit': True}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['bed_lengths']['count'], 8)
        self.assertEqual(self.lengths(), [22] * 8 + [12])

    def test_a_used_parcel_asks_for_the_checked_change(self):
        self.plan(day(3), day(5), '1')
        for headers in ({}, {'HTTP_X_SEASON_ID': str(self.next_season.pk)}):
            response = self.patch(18, **headers)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json()['code'], 'geometry_preview_required')
        self.assertEqual(self.lengths(), [20] * 8 + [12])

    def test_queries_of_a_direct_save_do_not_grow_with_the_beds(self):
        self.patch(19)  # the first write also records the project checkpoint
        self.add_bed('Bed 10', 19, 0.1)
        with CaptureQueriesContext(connection) as few:
            self.assertEqual(self.patch(18).data['bed_lengths']['count'], 9)
        for number in range(20, 40):
            self.add_bed(f'Bed {number}', 18, 0.1)
        with CaptureQueriesContext(connection) as many:
            self.assertEqual(self.patch(17).data['bed_lengths']['count'], 29)
        self.assertEqual(len(many), len(few))


class BedsFollowCorrectionTest(BedsFollowTestCase):
    def test_a_correction_takes_the_beds_along_and_is_undone_and_redone(self):
        # Recorded cultivation that still fits does not stop the bed.
        plan = self.plan(date.today(), date.today() + timedelta(days=30), '7.5')
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=date.today())
        receipt = self.change(18, **self.correction())
        self.assertEqual(self.lengths(date.today()), [18] * 8 + [12])
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 1)
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(date.today()), [20] * 8 + [12])
        self.assertEqual(self.parcel_length(date.today()), 20)
        redone = self.revert_latest()
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.lengths(date.today()), [18] * 8 + [12])

    def test_a_started_crop_that_would_have_to_change_blocks_the_correction(self):
        plan = self.plan(date.today(), date.today() + timedelta(days=30), '15')
        preview = self.preview_parcel(18, **self.correction())
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['plan_shortening'])
        self.assertEqual(preview.data['conflicts'][0]['bed_name'], self.bed.name)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('15'))

    def test_a_correction_from_a_later_version_starts_with_it(self):
        first = self.change(18)
        receipt = self.change(16, **self.correction())
        self.assertEqual(self.lengths(date.today()), [20] * 8 + [12])
        self.assertEqual(self.lengths(), [16] * 8 + [12])
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(), [18] * 8 + [12])
        undone = self.undo(first)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.lengths(), [20] * 8 + [12])


class UndoBedsFollowTest(BedsFollowTestCase):
    def test_undo_is_refused_when_a_bed_changed_afterwards(self):
        receipt = self.change(18)
        version = Version.objects.get(bed=self.bed, effective_from=day(1))
        correct_version(
            version, GeometryFacts(17.0, 0.75, Decimal('12.8'), 'dimensions', self.field.pk),
        )
        response = self.undo(receipt)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_undo_changed')
        self.assertEqual(self.lengths(), [17] + [18] * 7 + [12])
        self.assertEqual(self.parcel_length(), 18)

    def test_undo_is_refused_when_a_plan_uses_the_longer_bed(self):
        receipt = self.change(22)
        self.plan(day(3), day(5), '16')
        response = self.undo(receipt)
        self.assertEqual(response.data['code'], 'geometry_undo_blocked')
        self.assertEqual(self.lengths(), [22] * 8 + [12])

    def test_the_mirror_of_a_future_change_follows_when_the_season_starts(self):
        self.change(18)
        refresh_present_mirrors(self.project)
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.length_m, 20 if day(1) > date.today() else 18)

    def test_a_member_may_save_but_not_undo(self):
        ProjectMembership.objects.filter(user=self.user).update(role='member')
        receipt = self.change(18)
        self.assertEqual(self.undo(receipt).status_code, 403)


class ResetBedsTest(BedsFollowTestCase):
    def test_only_the_beds_get_their_earlier_length(self):
        for body in ({}, self.correction()):
            with self.subTest(body=body):
                receipt = self.change(22, **body)
                on = day(1) if not body else date.today()
                request_id = uuid4()
                reset = self.reset(receipt, request_id)
                self.assertEqual(reset.status_code, 200, reset.data)
                self.assertEqual(self.lengths(on), [20] * 8 + [12])
                self.assertEqual(self.parcel_length(on), 22)
                self.assertEqual(reset.data['action'], 'beds_reset')
                self.assertEqual(
                    reset.data['bed_lengths'],
                    {'count': 8, 'previous_length_m': 22, 'length_m': 20},
                )
                batch = BatchOperation.objects.get(pk=reset.data['batch_id'])
                self.assertEqual(
                    list(batch.revisions.values_list('entity_type', flat=True)), ['bed'] * 8,
                )
                replay = self.reset(receipt, request_id)
                self.assertEqual(replay.data, reset.data)
                self.assertEqual(self.reset(receipt).data['code'], 'geometry_undo_done')
                self.assertEqual(self.undo(receipt).status_code, 200)
                self.assertEqual((self.lengths(on), self.parcel_length(on)), ([20] * 8 + [12], 20))

    def test_the_reset_has_its_own_undo_and_redo(self):
        for body in ({}, self.correction()):
            with self.subTest(body=body):
                receipt = self.change(22, **body)
                reset = self.reset(receipt)
                undone = self.undo(reset)
                self.assertEqual(undone.status_code, 200, undone.data)
                self.assertEqual(self.lengths(), [22] * 8 + [12])
                redone = self.revert_latest()
                self.assertEqual(redone.status_code, 200, redone.data)
                self.assertEqual(self.lengths(), [20] * 8 + [12])
                self.assertEqual(self.revert_latest().status_code, 200)
                self.assertEqual(self.undo(receipt).status_code, 200)
                self.assertEqual((self.lengths(), self.parcel_length()), ([20] * 8 + [12], 20))

    def test_undoing_and_redoing_the_parcel_after_a_reset_keeps_the_beds(self):
        receipt = self.change(22)
        reset = self.reset(receipt)
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.undo(reset).data['code'], 'geometry_undo_changed')
        redone = self.revert_latest()
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual((self.lengths(), self.parcel_length()), ([20] * 8 + [12], 22))

    def test_it_is_refused_when_something_changed_meanwhile(self):
        receipt = self.change(22)
        self.plan(day(3), day(5), '16')
        blocked = self.reset(receipt)
        self.assertEqual(blocked.status_code, 409)
        self.assertEqual(blocked.data['code'], 'geometry_undo_blocked')
        PlantingPlan.objects.all().delete()
        self.change(21, **self.correction())
        changed = self.reset(receipt)
        self.assertEqual(changed.status_code, 409)
        self.assertEqual(changed.data['code'], 'geometry_undo_changed')
        self.assertEqual(self.lengths(), [21] * 8 + [12])

    def test_it_exists_only_for_a_longer_parcel_with_following_beds(self):
        shorter = self.change(18)
        self.assertEqual(self.reset(shorter).data['code'], 'geometry_change_blocked')
        wider = self.change(18, width_m=12, **self.correction())
        self.assertEqual(self.reset(wider).status_code, 404)

    def test_other_projects_and_roles(self):
        receipt = self.change(22)
        stranger = get_user_model().objects.create_user(
            username='stranger', email='stranger@example.com', password='x', is_active=True,
        )
        other = Project.objects.create(name='Other', slug='other')
        ProjectMembership.objects.create(user=stranger, project=other, role='admin')
        client = self.client_class()
        client.force_authenticate(user=stranger)
        client.defaults['HTTP_X_PROJECT_ID'] = str(other.pk)
        self.assertEqual(self.reset(receipt, client=client).status_code, 404)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)
        self.assertIn(self.reset(receipt, client=client).status_code, (403, 404))
        self.assertEqual(self.lengths(), [22] * 8 + [12])
        ProjectMembership.objects.filter(user=self.user).update(role='member')
        self.assertEqual(self.reset(receipt).status_code, 200)


class OtherParcelWritersTest(BedsFollowTestCase):
    def test_model_writes_and_other_parcels_leave_beds_alone(self):
        other = Field.objects.create(
            project=self.project, location=self.location, name='Other', length_m=20, width_m=10,
        )
        elsewhere = Bed.objects.create(
            project=self.project, field=other, name='Elsewhere', length_m=20, width_m=1,
        )
        self.change(18)
        self.assertFalse(Version.objects.filter(
            bed=elsewhere, origin=Version.ORIGIN_PHYSICAL_CHANGE,
        ).exists())
        other.length_m = 18
        other.save()
        elsewhere.refresh_from_db()
        self.assertEqual(elsewhere.length_m, 20)
        self.assertEqual(Season.objects.count(), 1)


class GraphicParcelLengthTest(BedsFollowTestCase):
    """The length of a parcel changed in Graphic, with a handle or in the sidebar (#3364)."""

    def setUp(self):
        super().setUp()
        Bed.objects.filter(pk__in=[bed.pk for bed in self.long_beds[1:]]).delete()
        self.location.width_m, self.location.length_m = 40, 60
        self.location.boundary_x = self.location.boundary_y = 0
        self.location.save()
        self.layout = FieldLayout.objects.create(
            project=self.project, location=self.location, field=self.field, x=90, y=180,
        )
        self.place(self.bed, 0.5, 0)
        self.place(self.short_bed, 2.5, 5)
        self.season = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}

    def place(self, bed, x_m, y_m, *, length=20, width=10, **values):
        sx, sy = area_units_per_meter('bed', (width, length))
        return BedLayout.objects.update_or_create(
            bed=bed, defaults={'project': self.project, 'location': self.location,
                               'x': x_m * sx, 'y': y_m * sy, **values},
        )[0]

    def resize(self, length, *, width=10, correction=False, seasonless=False, **body):
        """What Graphic sends on release, up to the preview that its dialog reads."""
        headers = {} if seasonless else self.season
        match = self.measurement_match(self.url, with_position=True, **headers)
        query = '?graphic_measurement=checked' if not correction else '?geometry_action=correction'
        refused = self.client.patch(self.url + query, {
            'length_m': length, 'width_m': width, 'graphic_position_edit': True,
            'expected_geometry': match, **body,
        }, format='json', **headers)
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual(refused.data['code'], 'geometry_preview_required', refused.data)
        action = refused.data['measurement_action']
        preview = self.preview(
            kind='field', id=self.field.pk, action=action, length_m=length, width_m=width,
            season=refused.data['season'] if action == 'physical_change' else None,
            version_id=refused.data['version_id'], revision=refused.data['revision'],
            graphic_position_edit=True, graphic_resize=refused.data['graphic_resize'],
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        return preview

    def save(self, length, **options):
        preview = self.resize(length, **options)
        self.assertTrue(preview.data['can_confirm'], preview.data['conflicts'])
        receipt = self.confirm(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        return receipt

    def place_of(self, bed, *, length, width=10):
        layout = BedLayout.objects.get(bed=bed)
        sx, sy = area_units_per_meter('bed', (width, length))
        return round(layout.x / sx, 6), round(layout.y / sy, 6)

    def state(self):
        self.layout.refresh_from_db()
        return (
            self.parcel_length(), self.lengths(), (self.layout.x, self.layout.y),
            list(BedLayout.objects.order_by('pk').values_list('x', 'y')),
        )

    def lengths(self, on=None):
        beds = Bed.objects.filter(field=self.field).order_by('pk').values_list('pk', flat=True)
        resolved = resolve_geometry(self.project, on or day(1), beds=beds)
        return [resolved.get('bed', pk).length_m for pk in beds]

    def test_the_acceptance_cases(self):
        for length, lengths, start in ((18, [18, 12], 5), (15, [15, 12], 3), (10, [10, 10], 0)):
            with self.subTest(length=length):
                before = self.state()
                receipt = self.save(length)
                self.assertEqual(self.lengths(), lengths)
                self.assertEqual(self.place_of(self.bed, length=length), (0.5, 0))
                self.assertEqual(self.place_of(self.short_bed, length=length), (2.5, start))
                self.assertEqual(self.undo(receipt).status_code, 200)
                self.assertEqual(self.state(), before)

    def create_shared_case(self, index, case):
        self.field = Field.objects.create(
            project=self.project, location=self.location, name=f'Parcel {index}',
            length_m=case['from']['length'], width_m=case['from']['width'],
        )
        beds = {}
        for bed in case['beds']:
            row = beds[str(bed['id'])] = self.add_bed(
                f"Bed {bed['id']}", bed['length'], bed['width'],
                area_sqm=None if bed['length'] else Decimal('5'),
            )
            if 'x' in bed:
                self.place(row, bed['x'], bed['y'], **case['from'],
                           runs_across_parcel=bed.get('across', False))
        for crop in case.get('crops', []):
            self.crop_on_parcel({
                'kind': 'area', 'x_m': crop['x'], 'y_m': crop['y'],
                'width_m': crop['width'], 'length_m': crop['length'],
            })
        if 'plants' in case:
            PlantingPlan.objects.create(
                project=self.project, crop=self.crop, planting_date=day(3),
                season=self.next_season, parcel=self.field, individual_count=len(case['plants']),
                individual_positions=[
                    {'id': str(uuid4()), 'x_m': plant['x'], 'y_m': plant['y']}
                    for plant in case['plants']
                ],
            )
        return self.field, beds

    def test_the_cases_shared_with_the_preview_in_graphic(self):
        created = [
            self.create_shared_case(index, case) for index, case in enumerate(SHARED_CASES['cases'])
        ]
        for case, (self.field, beds) in zip(SHARED_CASES['cases'], created, strict=True):
            with self.subTest(case['name']):
                old, new = case['from'], case['to']
                self.url = f'/openfarmplanner/api/fields/{self.field.pk}/'
                if old != new:
                    self.save(new['length'], width=new['width'])
                resolved = resolve_geometry(
                    self.project, day(1), beds=[bed.pk for bed in beds.values()],
                )
                for key, expected in case['expected'].items():
                    bed = beds[key]
                    self.assertEqual(
                        resolved.get('bed', bed.pk).length_m, expected['length'],
                    )
                    if expected['y'] is None:
                        self.assertFalse(BedLayout.objects.filter(bed=bed).exists())
                        continue
                    # Another width alone leaves the saved offsets as they are.
                    size = new if old['length'] != new['length'] else old
                    self.assertAlmostEqual(
                        self.place_of(bed, **size)[1], expected['y'], places=6,
                    )

    def crop_on_parcel(self, layout):
        return PlantingPlan.objects.create(
            project=self.project, crop=self.crop, planting_date=day(3), season=self.next_season,
            parcel=self.field, direct_area=True, area_usage_sqm=Decimal('0.5'), layout=layout,
        )

    def test_handle_sidebar_and_correction_give_the_same_result(self):
        before = self.state()
        states = []
        for options in ({}, {'layout': {'x': 90, 'y': 180}}, {'correction': True}):
            receipt = self.save(15, **options)
            states.append(self.state())
            self.assertEqual(self.undo(receipt).status_code, 200)
            self.assertEqual(self.state(), before)
        self.assertEqual(states, [states[0]] * 3)

    def test_an_origin_side_handle_moves_the_parcel_with_its_beds(self):
        before = self.state()
        receipt = self.save(18, layout={'x': 90, 'y': 216})
        self.layout.refresh_from_db()
        self.assertEqual((self.layout.x, self.layout.y), (90, 216))
        self.assertEqual(self.place_of(self.short_bed, length=18), (2.5, 5))
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.state(), before)

    def test_one_undo_and_redo_cover_parcel_beds_positions_and_plans(self):
        plan = self.plan(day(3), day(5), '15')
        before = self.state()
        preview = self.resize(18, layout={'x': 90, 'y': 216})
        self.assertFalse(preview.data['can_confirm'])
        offered = preview.data['plan_shortening']['plans']
        self.assertEqual([item['id'] for item in offered], [plan.pk])
        self.assertEqual(self.state(), before)
        batches = BatchOperation.objects.count()
        receipt = self.accept(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertEqual(BatchOperation.objects.count(), batches + 1)
        self.assertEqual(receipt.data['bed_lengths'],
                         {'count': 1, 'previous_length_m': 20, 'length_m': 18})
        after = self.state()
        self.assertEqual(after[:2], (18, [18, 12]))
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('13.5'))
        undone = self.undo(receipt)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.state(), before)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('15'))
        redone = self.undo(undone)
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.state(), after)
        self.assertEqual(self.undo(redone).status_code, 200)
        self.assertEqual(self.state(), before)

    def test_undo_is_refused_once_a_bed_moved(self):
        for options in ({}, {'correction': True}):
            with self.subTest(options=options):
                receipt = self.save(15, **options)
                layout = BedLayout.objects.get(bed=self.short_bed)
                moved = layout.y
                layout.y += 1
                layout.save()
                refused = self.undo(receipt)
                self.assertEqual(refused.status_code, 409)
                self.assertEqual(refused.data['code'], 'geometry_undo_changed')
                layout.y = moved
                layout.save()
                if options:
                    self.assertEqual(self.undo(receipt).status_code, 200)
                else:
                    self.field.refresh_from_db()
                    self.place(self.bed, 0.5, 0)
                    self.place(self.short_bed, 2.5, 5)
                    self.save(20)

    def test_a_bed_that_moved_since_the_preview_makes_it_stale(self):
        preview = self.resize(15)
        BedLayout.objects.filter(bed=self.short_bed).update(y=1)
        refused = self.confirm(preview)
        self.assertEqual(refused.status_code, 409)
        self.assertEqual(self.lengths(), [20, 12])

    def test_a_crop_on_the_parcel_keeps_its_space(self):
        self.crop_on_parcel(
            {'kind': 'area', 'x_m': 2.6, 'y_m': 4, 'width_m': 0.5, 'length_m': 0.5},
        )
        # Every place inside would cover the crop, so the bed stays where it is, uncut.
        self.save(15)
        self.assertEqual(self.lengths(), [15, 12])
        self.assertEqual(self.place_of(self.short_bed, length=15), (2.5, 5))

    def test_a_narrower_parcel_changes_no_bed(self):
        before = self.state()
        receipt = self.save(20, width=2)
        self.assertNotIn('bed_lengths', receipt.data)
        self.assertEqual(self.state(), before)
        batch = BatchOperation.objects.get(pk=receipt.data['batch_id'])
        self.assertEqual(set(batch.revisions.values_list('entity_type', flat=True)), {'field'})

    def test_a_longer_parcel_takes_only_its_full_length_bed_along(self):
        self.save(30)
        self.assertEqual(self.lengths(), [30, 12])
        self.assertEqual(self.place_of(self.short_bed, length=30), (2.5, 5))

    def test_a_seasonless_setup_follows_as_well(self):
        before = self.lengths(date.today())
        receipt = self.save(15, seasonless=True)
        self.assertEqual(self.lengths(date.today()), [15, 12])
        self.assertEqual(self.place_of(self.short_bed, length=15), (2.5, 3))
        self.assertEqual(self.undo(receipt).status_code, 200)
        self.assertEqual(self.lengths(date.today()), before)

    def test_an_unused_parcel_saved_without_a_preview_follows_as_well(self):
        before = self.state()
        response = self.client.patch(self.url, {
            'length_m': 15, 'layout': {'x': 90, 'y': 270}, 'graphic_position_edit': True,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self.lengths(), [15, 12])
        self.assertEqual(self.place_of(self.short_bed, length=15), (2.5, 3))
        self.layout.refresh_from_db()
        self.assertEqual(self.layout.y, 270)
        reverted = self.revert_latest()
        self.assertEqual(reverted.status_code, 200, reverted.data)
        self.assertEqual(self.state(), before)

    def test_only_moved_beds_need_no_following_bed(self):
        self.bed.delete()
        response = self.client.patch(
            self.url, {'length_m': 15, 'graphic_position_edit': True}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertNotIn('bed_lengths', response.data)
        self.assertEqual(self.lengths(), [12])
        self.assertEqual(self.place_of(self.short_bed, length=15), (2.5, 3))

    def test_a_later_season_keeps_the_positions_of_the_season_shown(self):
        later = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR + 1, 1, 1),
            end_date=date(NEXT_YEAR + 1, 12, 31),
        )
        before = self.state()[3]
        shown = self.resize(15)
        preview = self.preview(
            kind='field', id=self.field.pk, length_m=15, width_m=10, season=later.pk,
            graphic_position_edit=True, graphic_resize=self.client.patch(
                f'{self.url}?graphic_measurement=checked', {
                    'length_m': 15, 'graphic_position_edit': True,
                    'expected_geometry': self.measurement_match(
                        self.url, with_position=True, **self.season,
                    ),
                }, format='json', **self.season,
            ).data['graphic_resize'],
        )
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertEqual(self.lengths(later.start_date), [15, 12])
        self.assertEqual(self.lengths(), [20, 12])
        self.assertEqual(list(BedLayout.objects.order_by('pk').values_list('x', 'y')), before)
        self.assertEqual(self.confirm(shown).status_code, 409)

    def test_a_bed_resized_alone_gets_no_offer(self):
        self.plan(day(3), day(5), '15')
        preview = self.preview(
            length_m=18, width_m=0.75, graphic_position_edit=True,
        )
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['plan_shortening'])

    def test_queries_do_not_grow_with_beds_and_their_positions(self):
        counts = []
        parcels = [Field.objects.create(
            project=self.project, location=self.location, name=f'Parcel of {number}',
            length_m=20, width_m=10,
        ) for number in (2, 4, 24)]
        for parcel, number in zip(parcels, (2, 4, 24), strict=True):
            self.field = parcel
            for index in range(number):
                # Half of them follow, the others have to move inside.
                long = bool(index % 2)
                bed = self.add_bed(f'Bed {parcel.pk}-{index}', 20 if long else 12, 0.1)
                self.place(bed, index * 0.2, 0 if long else 8)
        for parcel in parcels:
            self.field = parcel
            self.url = f'/openfarmplanner/api/fields/{parcel.pk}/'
            preview = self.resize(15)
            self.assertTrue(preview.data['can_confirm'], preview.data)
            with CaptureQueriesContext(connection) as confirmed:
                self.assertEqual(self.confirm(preview).status_code, 200)
            with CaptureQueriesContext(connection) as undone:
                self.assertEqual(self.revert_latest().status_code, 200)
            counts.append((len(confirmed), len(undone)))
        # The first write of the project also records its checkpoint.
        self.assertEqual(counts[1], counts[2])
