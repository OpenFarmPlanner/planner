"""Bed occupancy with firm and soft stages (docs/bed-occupancy.md).

The pure rule tests drive :func:`find_harvest_overlaps` with hand-built
occupancies; the database tests go through the save check's capacity rule,
the ``remaining-area`` endpoint and the planting-plan list.
"""

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.test import SimpleTestCase
from rest_framework import status

from farm.models import Bed, Crop, CropLoss, PlantingPlan, Season
from farm.planning.crop_layout_consequences import area_reduction_blocker
from farm.services.bed_capacity import (
    ROLE_PREDECESSOR,
    ROLE_SUCCESSOR,
    BedOccupancy,
    SuccessionRule,
    actual_harvest_end,
    build_occupancy,
    calculate_bed_capacity,
    find_harvest_overlaps,
    planned_occupancy_interval,
)
from farm.tests.api_base import ProjectApiTestCase

DEFAULT_RULE = SuccessionRule()
BED_AREA = Decimal('10')


def occupancy(
    plan_id: int,
    start: date,
    harvest_start: date | None,
    end: date | None,
    area: str = '10',
    rule: SuccessionRule = DEFAULT_RULE,
) -> BedOccupancy:
    return build_occupancy(
        rule=rule, start=start, harvest_start=harvest_start, end=end,
        area_sqm=Decimal(area), plan_id=plan_id, crop_label=f'Kultur {plan_id}',
    )


class SuccessionRuleTest(SimpleTestCase):
    """Where the firm stage ends."""

    def test_firm_stage_ends_the_day_before_harvest_start_plus_min_gap(self):
        self.assertEqual(
            DEFAULT_RULE.firm_end(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1)),
            date(2026, 5, 14),
        )

    def test_harvest_phase_shorter_than_min_gap_is_firm_throughout(self):
        self.assertEqual(
            DEFAULT_RULE.firm_end(date(2026, 3, 1), date(2026, 5, 1), date(2026, 5, 10)),
            date(2026, 5, 10),
        )

    def test_switched_off_the_whole_harvest_phase_is_firm(self):
        rule = SuccessionRule(allow_during_harvest=False)
        self.assertEqual(
            rule.firm_end(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1)), date(2026, 7, 1),
        )

    def test_min_gap_zero_makes_the_whole_harvest_phase_soft(self):
        rule = SuccessionRule(min_days_after_harvest_start=0)
        self.assertEqual(
            rule.firm_end(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1)), date(2026, 4, 30),
        )

    def test_without_harvest_start_everything_is_firm(self):
        self.assertEqual(
            DEFAULT_RULE.firm_end(date(2026, 3, 1), None, date(2026, 7, 1)), date(2026, 7, 1),
        )

    def test_min_gap_past_the_calendar_is_firm_throughout(self):
        self.assertEqual(
            DEFAULT_RULE.firm_end(date(9999, 3, 1), date(9999, 12, 20), date.max), date.max,
        )

    def test_min_gap_zero_on_the_first_calendar_day_stays_on_it(self):
        rule = SuccessionRule(min_days_after_harvest_start=0)

        self.assertEqual(rule.firm_end(date.min, date.min, date(1, 2, 1)), date.min)


class HarvestOverlapRuleTest(SimpleTestCase):
    """Which plans overlap in a harvest phase, from either plan's view."""

    def setUp(self):
        # Harvest from 1 May to 1 July; firm until 14 May (min gap 14 days).
        self.predecessor = occupancy(1, date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

    def test_follow_up_in_the_soft_stage_is_reported_on_both_plans(self):
        successor = occupancy(2, date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1))

        on_predecessor = find_harvest_overlaps(self.predecessor, [successor], BED_AREA)
        on_successor = find_harvest_overlaps(successor, [self.predecessor], BED_AREA)

        self.assertEqual([(item.role, item.other_plan_id, item.date) for item in on_predecessor], [
            (ROLE_PREDECESSOR, 2, date(2026, 5, 20)),
        ])
        self.assertEqual(on_predecessor[0].other_crop_label, 'Kultur 2')
        self.assertEqual([(item.role, item.other_plan_id, item.date) for item in on_successor], [
            (ROLE_SUCCESSOR, 1, date(2026, 7, 1)),
        ])
        self.assertEqual(actual_harvest_end(on_predecessor), date(2026, 5, 20))
        self.assertIsNone(actual_harvest_end(on_successor))

    def test_follow_up_in_the_firm_stage_is_no_info(self):
        """Starting in the firm stage is the save check's error, never an info."""
        successor = occupancy(2, date(2026, 5, 10), date(2026, 7, 1), date(2026, 8, 1))

        self.assertEqual(find_harvest_overlaps(self.predecessor, [successor], BED_AREA), [])

    def test_partial_plans_that_fit_side_by_side_are_no_overlap(self):
        predecessor = occupancy(1, date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1), area='4')
        successor = occupancy(2, date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1), area='4')

        self.assertEqual(find_harvest_overlaps(predecessor, [successor], BED_AREA), [])

    def test_partial_plans_of_several_predecessors(self):
        first = occupancy(1, date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1), area='5')
        second = occupancy(2, date(2026, 3, 5), date(2026, 5, 5), date(2026, 7, 5), area='3')
        successor = occupancy(3, date(2026, 5, 25), date(2026, 7, 1), date(2026, 8, 1), area='5')

        overlaps = find_harvest_overlaps(successor, [first, second], BED_AREA)

        self.assertEqual(
            [(item.role, item.other_plan_id) for item in overlaps],
            [(ROLE_SUCCESSOR, 1), (ROLE_SUCCESSOR, 2)],
        )
        self.assertEqual(
            [item.other_plan_id for item in find_harvest_overlaps(second, [first, successor], BED_AREA)],
            [3],
        )

    def test_several_follow_ups_end_the_harvest_on_the_earliest_start(self):
        later = occupancy(2, date(2026, 6, 10), date(2026, 7, 20), date(2026, 8, 1), area='5')
        earlier = occupancy(3, date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1), area='5')

        overlaps = find_harvest_overlaps(self.predecessor, [later, earlier], BED_AREA)

        self.assertEqual([item.other_plan_id for item in overlaps], [3, 2])
        self.assertEqual(actual_harvest_end(overlaps), date(2026, 5, 20))

    def test_without_bed_area_nothing_overlaps(self):
        successor = occupancy(2, date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1))

        self.assertEqual(find_harvest_overlaps(self.predecessor, [successor], None), [])

    def test_switched_off_there_is_no_soft_stage(self):
        rule = SuccessionRule(allow_during_harvest=False)
        predecessor = occupancy(1, date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1), rule=rule)
        successor = occupancy(2, date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1), rule=rule)

        self.assertEqual(find_harvest_overlaps(predecessor, [successor], BED_AREA), [])


class BedOccupancyApiTest(ProjectApiTestCase):
    """The save check's capacity rule, ``remaining-area`` and the plan list."""

    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.id)
        self.client.defaults['HTTP_ACCEPT_LANGUAGE'] = 'de'
        self.full_bed = Bed.objects.create(name='Beet 10', field=self.field, area_sqm=10, project=self.project)
        self.salad = Crop.objects.create(
            name='Salat', project=self.project, growth_duration_days=61, harvest_duration_days=61,
        )
        self.kale = Crop.objects.create(
            name='Grünkohl', project=self.project, growth_duration_days=40, harvest_duration_days=60,
        )

    def plan(
        self,
        start: date,
        harvest_start: date,
        harvest_end: date,
        area: str = '10',
        crop: Crop | None = None,
    ) -> PlantingPlan:
        plan = PlantingPlan.objects.create(
            crop=crop or self.salad, bed=self.full_bed, planting_date=start, season=self.season,
            project=self.project, area_usage_sqm=Decimal(area),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(
            harvest_date=harvest_start, harvest_end_date=harvest_end,
        )
        plan.refresh_from_db()
        return plan

    def capacity_for(self, start: date, harvest_start: date, end: date, exclude: PlantingPlan | None = None):
        return calculate_bed_capacity(
            self.full_bed, start=start, end=end, harvest_start=harvest_start,
            exclude_plan_id=exclude.pk if exclude is not None else None,
        )

    def remaining_area(self, **params) -> dict:
        response = self.client.get('/openfarmplanner/api/planting-plans/remaining-area/', {
            'bed_id': self.full_bed.id, **params,
        })
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def test_follow_up_in_the_soft_stage_fits(self):
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

        capacity = self.capacity_for(date(2026, 5, 15), date(2026, 6, 15), date(2026, 8, 1))

        self.assertTrue(capacity.has_room_for(Decimal('10')))

    def test_follow_up_in_the_firm_stage_does_not_fit(self):
        predecessor = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

        capacity = self.capacity_for(date(2026, 5, 14), date(2026, 6, 15), date(2026, 8, 1))

        self.assertFalse(capacity.has_room_for(Decimal('1')))
        self.assertEqual(capacity.last_ending_plan().plan_id, predecessor.pk)
        self.assertEqual(capacity.last_ending_plan().end, date(2026, 5, 14))

    def test_harvest_phase_shorter_than_min_gap_blocks_until_harvest_end(self):
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 5, 10))

        self.assertFalse(
            self.capacity_for(date(2026, 5, 10), date(2026, 6, 15), date(2026, 8, 1)).has_room_for(Decimal('1')),
        )
        self.assertTrue(
            self.capacity_for(date(2026, 5, 11), date(2026, 6, 15), date(2026, 8, 1)).has_room_for(Decimal('10')),
        )

    def test_switched_off_the_whole_harvest_phase_blocks(self):
        self.project.allow_succession_during_harvest = False
        self.project.save()
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

        capacity = self.capacity_for(date(2026, 6, 20), date(2026, 7, 15), date(2026, 8, 1))

        self.assertFalse(capacity.has_room_for(Decimal('1')))

    def test_min_gap_zero_allows_a_follow_up_from_harvest_start(self):
        self.project.succession_min_days_after_harvest_start = 0
        self.project.save()
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

        self.assertTrue(
            self.capacity_for(date(2026, 5, 1), date(2026, 6, 15), date(2026, 8, 1)).has_room_for(Decimal('10')),
        )
        self.assertFalse(
            self.capacity_for(date(2026, 4, 30), date(2026, 6, 15), date(2026, 8, 1)).has_room_for(Decimal('1')),
        )

    def test_only_the_peak_of_firm_stages_counts(self):
        """Two half-bed plans one after the other leave half the bed free."""
        self.plan(date(2026, 3, 1), date(2026, 4, 1), date(2026, 4, 5), area='5')
        self.plan(date(2026, 4, 10), date(2026, 5, 1), date(2026, 5, 5), area='5')

        capacity = self.capacity_for(date(2026, 3, 15), date(2026, 5, 1), date(2026, 5, 20))

        self.assertEqual(capacity.used_area_sqm, Decimal('5'))
        self.assertTrue(capacity.has_room_for(Decimal('5')))
        self.assertFalse(capacity.has_room_for(Decimal('6')))

    def test_moving_the_predecessor_later_is_checked_against_the_follow_up(self):
        """Symmetric: the predecessor's firm stage must not reach the follow-up."""
        predecessor = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))
        self.plan(date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1))

        unchanged = self.capacity_for(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1), exclude=predecessor)
        moved = self.capacity_for(date(2026, 3, 10), date(2026, 5, 10), date(2026, 7, 10), exclude=predecessor)

        self.assertTrue(unchanged.has_room_for(Decimal('10')))
        self.assertFalse(moved.has_room_for(Decimal('1')))

    def test_rounded_down_bed_fits_exact_side_area_and_rejects_excess(self):
        """A bed whose 0.1 m² area rounds down still holds length x width at 0.01 m² (#3303)."""
        square = Bed.objects.create(
            name='Beet 1.2x1.2', field=self.field, length_m=1.2, width_m=1.2, project=self.project,
        )
        self.assertEqual(square.area_sqm, Decimal('1.4'))
        capacity = calculate_bed_capacity(square, start=date(2026, 4, 1), end=date(2026, 6, 1))
        self.assertEqual(capacity.bed_area_sqm, Decimal('1.44'))
        self.assertTrue(capacity.has_room_for(Decimal('1.44')))
        self.assertFalse(capacity.has_room_for(Decimal('1.45')))

        remaining = self.client.get('/openfarmplanner/api/planting-plans/remaining-area/', {
            'bed_id': square.id, 'start_date': '2026-04-01', 'end_date': '2026-06-01',
        })
        self.assertEqual(remaining.status_code, status.HTTP_200_OK, remaining.data)
        self.assertEqual(remaining.data['bed_area_sqm'], 1.44)
        self.assertEqual(remaining.data['remaining_area_sqm'], 1.44)

        # Two half-bed plans fit side by side without a false harvest overlap in the soft stage.
        first = PlantingPlan.objects.create(
            crop=self.salad, bed=square, planting_date=date(2026, 3, 1), season=self.season,
            project=self.project, area_usage_sqm=Decimal('0.72'),
        )
        PlantingPlan.objects.filter(pk=first.pk).update(
            harvest_date=date(2026, 5, 1), harvest_end_date=date(2026, 7, 1),
        )
        overlap_check = self.client.get('/openfarmplanner/api/planting-plans/remaining-area/', {
            'bed_id': square.id, 'start_date': '2026-05-20', 'end_date': '2026-08-01',
            'harvest_start_date': '2026-07-01', 'area_sqm': '0.72',
        })
        self.assertEqual(overlap_check.status_code, status.HTTP_200_OK, overlap_check.data)
        self.assertEqual(overlap_check.data['harvest_overlaps'], [])

        # An area-only bed (no length/width) keeps its declared area with no extra slack.
        area_only = Bed.objects.create(
            name='Fläche 1.4', field=self.field, area_sqm=Decimal('1.4'), project=self.project,
        )
        declared = calculate_bed_capacity(area_only, start=date(2026, 4, 1), end=date(2026, 6, 1))
        self.assertEqual(declared.bed_area_sqm, Decimal('1.4'))
        self.assertTrue(declared.has_room_for(Decimal('1.40')))
        self.assertFalse(declared.has_room_for(Decimal('1.41')))

        # Checked writes (?check_bed_area=true) also accept exact side area and reject +0.01 m².
        narrow = Bed.objects.create(
            name='Beet 18.3x0.75', field=self.field, length_m=18.3, width_m=0.75,
            project=self.project,
        )
        self.assertEqual(narrow.area_sqm, Decimal('13.7'))
        plan = PlantingPlan.objects.create(
            crop=self.salad, bed=narrow, planting_date=date(2026, 4, 1), season=self.season,
            project=self.project, area_usage_sqm=Decimal('10.00'),
        )
        url = f'/openfarmplanner/api/planting-plans/{plan.pk}/?check_bed_area=true'
        exact = self.client.patch(url, {'area_usage_sqm': '13.73'}, format='json')
        self.assertEqual(exact.status_code, status.HTTP_200_OK, exact.data)
        too_large = self.client.patch(url, {'area_usage_sqm': '13.74'}, format='json')
        self.assertEqual(too_large.status_code, status.HTTP_409_CONFLICT, too_large.data)
        self.assertEqual(too_large.data['code'], 'bed_capacity_exceeded')

    def test_remaining_area_lists_the_occupying_plans_largest_first(self):
        kale = Crop.objects.create(
            name='Grünkohl', variety='Halbhoher', project=self.project,
            growth_duration_days=40, harvest_duration_days=60,
        )
        later = self.plan(date(2026, 3, 10), date(2026, 6, 1), date(2026, 6, 30), area='2')
        largest = self.plan(
            date(2026, 3, 20), date(2026, 6, 1), date(2026, 6, 20), area='5', crop=kale,
        )
        earlier = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 6, 10), area='2')
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 6, 10), area='0')
        self.plan(date(2026, 8, 1), date(2026, 9, 1), date(2026, 9, 30), area='3')
        edited = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 6, 10), area='1')

        data = self.remaining_area(
            start_date='2026-04-01', end_date='2026-04-30', exclude_plan_id=edited.pk,
        )

        shown = [
            (item['plan_id'], item['crop_label'], item['start_date'], item['end_date'])
            for item in data['occupying_plans']
        ]
        self.assertEqual(shown, [
            (
                largest.pk, 'Grünkohl (Halbhoher)', '2026-03-20',
                largest.harvest_end_date.isoformat(),
            ),
            (earlier.pk, 'Salat', '2026-03-01', earlier.harvest_end_date.isoformat()),
            (later.pk, 'Salat', '2026-03-10', later.harvest_end_date.isoformat()),
        ])

    def test_occupying_plan_dates_are_the_ones_its_card_shows(self):
        # The card keeps the planned start, although the field start was recorded later.
        planned = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 6, 10), area='3')
        planned.actual_sowing_date = date(2026, 3, 8)
        planned.save(update_fields=('actual_sowing_date',))
        recorded_only = PlantingPlan.objects.create(
            crop=self.salad, bed=self.full_bed, season=self.season, project=self.project,
            area_usage_sqm=Decimal('2'), actual_sowing_date=date(2026, 3, 5),
        )
        perennial = PlantingPlan.objects.create(
            crop=self.salad, bed=self.full_bed, season=self.season, project=self.project,
            area_usage_sqm=Decimal('1'), planting_date=date(2026, 3, 2),
            planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL, clearing_date=date(2028, 10, 31),
        )

        data = self.remaining_area(start_date='2026-04-01', end_date='2026-04-30')

        periods = {
            item['plan_id']: (item['start_date'], item['end_date'])
            for item in data['occupying_plans']
        }
        self.assertEqual(
            periods,
            {
                planned.pk: ('2026-03-01', self.card_harvest_end(planned)),
                recorded_only.pk: ('2026-03-05', None),
                perennial.pk: ('2026-03-02', '2028-10-31'),
            },
        )

    def card_harvest_end(self, plan: PlantingPlan) -> str:
        """The harvest end the plan API gives the card."""
        response = self.client.get(f'/openfarmplanner/api/planting-plans/{plan.pk}/')
        return str(response.data['harvest_end_date'])

    def test_remaining_area_reports_the_overlap_and_the_succession_limit(self):
        self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))

        allowed = self.remaining_area(
            start_date='2026-05-20', end_date='2026-08-01', harvest_start_date='2026-07-01', area_sqm='10',
        )
        blocked = self.remaining_area(
            start_date='2026-05-10', end_date='2026-08-01', harvest_start_date='2026-07-01', area_sqm='10',
        )

        self.assertEqual(allowed['remaining_area_sqm'], 10.0)
        self.assertEqual(allowed['harvest_overlaps'], [{
            'role': ROLE_SUCCESSOR, 'other_plan_id': allowed['harvest_overlaps'][0]['other_plan_id'],
            'other_crop_label': 'Salat', 'date': '2026-07-01',
        }])
        self.assertEqual(blocked['remaining_area_sqm'], 0.0)
        self.assertEqual(blocked['harvest_overlaps'], [])
        self.assertEqual(blocked['succession_limit'], {
            'crop_label': 'Salat',
            'harvest_start_date': '2026-05-01',
            'min_days_after_harvest_start': 14,
            'earliest_date': '2026-05-15',
        })

    def test_remaining_area_derives_the_harvest_phase_from_the_crop(self):
        """Without dates the crop's timing places the plan's own harvest phase."""
        self.plan(date(2026, 6, 1), date(2026, 7, 15), date(2026, 8, 1))

        # Kale planted 1 April: harvest from 11 May to 10 July, firm until 24 May.
        data = self.remaining_area(start_date='2026-04-01', crop_id=self.kale.id, area_sqm='10')

        self.assertEqual(data['harvest_start_date'], '2026-05-11')
        self.assertEqual(data['remaining_area_sqm'], 10.0)
        self.assertEqual(
            [(item['role'], item['date']) for item in data['harvest_overlaps']],
            [(ROLE_PREDECESSOR, '2026-06-01')],
        )

    def test_list_reports_overlaps_and_recalculates_after_a_setting_change(self):
        predecessor = self.plan(date(2026, 3, 1), date(2026, 5, 1), date(2026, 7, 1))
        early = self.plan(date(2026, 5, 20), date(2026, 7, 1), date(2026, 8, 1), area='5', crop=self.kale)
        late = self.plan(date(2026, 6, 10), date(2026, 7, 20), date(2026, 8, 1), area='5')

        rows = self.list_rows()

        self.assertEqual(rows[predecessor.pk]['actual_harvest_end_date'], date(2026, 5, 20))
        self.assertEqual(
            [(item['other_plan_id'], item['other_crop_label'], item['date'])
             for item in rows[predecessor.pk]['harvest_overlaps']],
            [(early.pk, 'Grünkohl', '2026-05-20'), (late.pk, 'Salat', '2026-06-10')],
        )
        self.assertEqual(
            [(item['role'], item['date']) for item in rows[early.pk]['harvest_overlaps']],
            [(ROLE_SUCCESSOR, '2026-07-01')],
        )
        self.assertIsNone(rows[early.pk]['actual_harvest_end_date'])

        scoped_rows = self.list_rows(bed=self.full_bed.pk)
        self.assertEqual(scoped_rows, rows)
        detail = self.client.get(f'/openfarmplanner/api/planting-plans/{predecessor.pk}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.data['harvest_overlaps'], rows[predecessor.pk]['harvest_overlaps'])
        self.assertEqual(
            detail.data['actual_harvest_end_date'], rows[predecessor.pk]['actual_harvest_end_date'],
        )

        self.project.allow_succession_during_harvest = False
        self.project.save()

        rows = self.list_rows()
        self.assertEqual(rows[predecessor.pk]['harvest_overlaps'], [])
        self.assertIsNone(rows[predecessor.pk]['actual_harvest_end_date'])

    def list_rows(self, **filters) -> dict[int, dict]:
        response = self.client.get('/openfarmplanner/api/planting-plans/', filters)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row['id']: row for row in response.data['results']}

    def test_project_settings_round_trip_and_validation(self):
        url = f'/openfarmplanner/api/projects/{self.project.id}/'

        response = self.client.get(url)
        self.assertTrue(response.data['allow_succession_during_harvest'])
        self.assertEqual(response.data['succession_min_days_after_harvest_start'], 14)

        response = self.client.patch(url, {
            'allow_succession_during_harvest': False, 'succession_min_days_after_harvest_start': 0,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.project.refresh_from_db()
        self.assertFalse(self.project.allow_succession_during_harvest)
        self.assertEqual(self.project.succession_min_days_after_harvest_start, 0)

        response = self.client.patch(url, {'succession_min_days_after_harvest_start': -1}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)


class EndOfCalendarBedOccupancyApiTest(ProjectApiTestCase):
    """A minimum gap reaching past the calendar never fails a request (#3008)."""

    def setUp(self):
        super().setUp()
        # Only a clock at the end of the calendar accepts these actual dates (#3205).
        clock = patch('farm.services.actual_dates.latest_actual_date', return_value=date.max)
        clock.start()
        self.addCleanup(clock.stop)
        season = Season.objects.create(
            project=self.project, start_date=date(9999, 1, 1), end_date=date.max,
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
        self.bed = Bed.objects.create(
            name='Beet 10', field=self.field, area_sqm=10, project=self.project,
        )
        crop = Crop.objects.create(
            name='Salat', project=self.project, growth_duration_days=61, harvest_duration_days=61,
        )
        self.plan = PlantingPlan.objects.create(
            crop=crop, bed=self.bed, planting_date=date(9999, 3, 1), season=season,
            project=self.project, area_usage_sqm=Decimal('10'),
        )

    def record_late_harvest_start(self):
        return self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
            {'actual_harvest_start_date': '9999-12-20'}, format='json',
        )

    def test_late_recorded_harvest_start_keeps_the_bed_firmly_occupied(self):
        response = self.record_late_harvest_start()

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.actual_harvest_start_date, date(9999, 12, 20))
        capacity = calculate_bed_capacity(
            self.bed, start=date(9999, 12, 20), end=date.max,
        )
        self.assertFalse(capacity.has_room_for(Decimal('1')))

    def test_remaining_area_omits_a_succession_date_past_the_calendar(self):
        self.record_late_harvest_start()

        response = self.client.get('/openfarmplanner/api/planting-plans/remaining-area/', {
            'bed_id': self.bed.id, 'start_date': '9999-12-19', 'end_date': '9999-12-31',
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['remaining_area_sqm'], 0)
        self.assertIsNone(response.data['succession_limit'])


class CalendarMoveCapacityApiTest(ProjectApiTestCase):
    """A Crop Calendar move asks the server to enforce the bed's free area (#1519).

    The crop grows 40 days and is harvested for 20: a plan planted on 1 April
    is harvested from 11 May and occupies its bed firmly until 24 May.
    """

    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.id)
        self.client.defaults['HTTP_ACCEPT_LANGUAGE'] = 'de'
        self.bed_30 = Bed.objects.create(
            name='Beet 30', field=self.field, area_sqm=30, project=self.project,
        )
        self.salad = Crop.objects.create(
            name='Salat', project=self.project, growth_duration_days=40, harvest_duration_days=20,
            row_spacing_m=Decimal('0.25'), distance_within_row_m=Decimal('0.25'),
        )
        self.moved = self.plan(date(2026, 8, 1), '20')

    def plan(self, start: date, area: str, season: Season | None = None, **fields) -> PlantingPlan:
        return PlantingPlan.objects.create(
            crop=self.salad, bed=self.bed_30, planting_date=start, season=season or self.season,
            project=self.project, area_usage_sqm=Decimal(area), cultivation_type='direct_sowing',
            **fields,
        )

    def move(self, plan: PlantingPlan, start: str, *, checked: bool = True, **fields):
        query = '?check_bed_area=true' if checked else ''
        return self.client.patch(
            f'/openfarmplanner/api/planting-plans/{plan.pk}/{query}',
            {'planting_date': start, **fields}, format='json',
        )

    def assert_unchanged(self, plan: PlantingPlan) -> None:
        stored = PlantingPlan.objects.get(pk=plan.pk)
        self.assertEqual(
            (
                stored.planting_date,
                stored.harvest_date,
                stored.harvest_end_date,
                stored.area_usage_sqm,
            ),
            (plan.planting_date, plan.harvest_date, plan.harvest_end_date, plan.area_usage_sqm),
        )

    def test_conflicting_move_is_rejected_with_the_remaining_area(self):
        self.plan(date(2026, 4, 1), '10')
        self.plan(date(2026, 4, 5), '8')

        response = self.move(self.moved, '2026-04-10')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'bed_capacity_exceeded')
        capacity = response.data['capacity']
        self.assertEqual(capacity['bed_area_sqm'], 30.0)
        self.assertEqual(capacity['overlapping_used_area_sqm'], 18.0)
        self.assertEqual(capacity['unallocated_measured_area_sqm'], 12.0)
        self.assertEqual(capacity['requested_area_sqm'], 20.0)
        self.assertTrue(capacity['area_capacity_known'])
        self.assertIsNone(capacity['reduction_blocker'])
        # The interval checked is the one the server derives for the stored plan.
        self.assertEqual(
            (capacity['start_date'], capacity['harvest_start_date'], capacity['end_date']),
            ('2026-04-10', '2026-05-20', '2026-06-09'),
        )
        self.assert_unchanged(self.moved)

    def test_using_the_remaining_area_saves_dates_and_area_together(self):
        self.plan(date(2026, 4, 1), '10')
        self.plan(date(2026, 4, 5), '8')

        response = self.move(self.moved, '2026-04-10', area_input_value='12', area_input_unit='M2')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        stored = PlantingPlan.objects.get(pk=self.moved.pk)
        self.assertEqual(stored.planting_date, date(2026, 4, 10))
        self.assertEqual(stored.harvest_date, date(2026, 5, 20))
        self.assertEqual(stored.area_usage_sqm, Decimal('12'))
        # 16 plants per m² at 25 × 25 cm.
        self.assertEqual(response.data['plants_count'], 192)

    def test_the_remaining_area_is_revalidated_when_it_shrank_meanwhile(self):
        self.plan(date(2026, 4, 1), '10')
        neighbour = self.plan(date(2026, 4, 5), '8')
        PlantingPlan.objects.filter(pk=neighbour.pk).update(area_usage_sqm=Decimal('14'))

        response = self.move(self.moved, '2026-04-10', area_input_value='12', area_input_unit='M2')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['capacity']['unallocated_measured_area_sqm'], 6.0)
        self.assert_unchanged(self.moved)

    def test_without_remaining_area_the_move_is_rejected(self):
        self.plan(date(2026, 4, 1), '30')

        response = self.move(self.moved, '2026-04-10')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['capacity']['unallocated_measured_area_sqm'], 0.0)
        self.assert_unchanged(self.moved)

    def test_partial_overlap_and_an_exact_fit_save(self):
        self.plan(date(2026, 4, 1), '10')

        response = self.move(self.moved, '2026-04-10')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        stored = PlantingPlan.objects.get(pk=self.moved.pk)
        self.assertEqual(stored.planting_date, date(2026, 4, 10))

    def test_a_follow_up_in_the_soft_harvest_stage_saves(self):
        self.plan(date(2026, 3, 1), '30')  # harvest from 10 April, firm until 23 April

        response = self.move(self.moved, '2026-04-24')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_the_tightest_day_of_the_whole_interval_limits_the_area(self):
        self.plan(date(2026, 3, 20), '12')  # firm until 12 May
        self.plan(date(2026, 5, 20), '6')  # firm from 20 May

        fits = self.move(self.moved, '2026-04-10', area_input_value='18', area_input_unit='M2')

        self.assertEqual(fits.status_code, status.HTTP_200_OK, fits.data)
        too_large = self.move(self.moved, '2026-04-10', area_input_value='19', area_input_unit='M2')
        self.assertEqual(too_large.status_code, status.HTTP_409_CONFLICT, too_large.data)
        self.assertEqual(too_large.data['capacity']['overlapping_used_area_sqm'], 12.0)

    def test_a_plan_carried_over_from_another_season_counts(self):
        previous = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        self.plan(date(2025, 12, 1), '15', season=previous, clearing_date=date(2026, 6, 30))

        response = self.move(self.moved, '2026-04-10')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['capacity']['unallocated_measured_area_sqm'], 15.0)
        # The carried-over plan is named; the moved plan itself is not.
        self.assertEqual(
            [
                (item['crop_label'], item['start_date'])
                for item in response.data['capacity']['occupying_plans']
            ],
            [('Salat', '2025-12-01')],
        )

    def test_an_unchecked_write_keeps_the_existing_behaviour(self):
        self.plan(date(2026, 4, 1), '30')

        response = self.move(self.moved, '2026-04-10', checked=False)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_explicit_rows_are_explained_and_never_resized(self):
        PlantingPlan.objects.filter(pk=self.moved.pk).update(row_count=4, row_length_m=Decimal('5'))
        self.moved.refresh_from_db()
        self.plan(date(2026, 4, 1), '25')

        rejected = self.move(self.moved, '2026-04-10')
        resized = self.move(self.moved, '2026-04-10', area_input_value='5', area_input_unit='M2')

        self.assertEqual(rejected.status_code, status.HTTP_409_CONFLICT, rejected.data)
        self.assertEqual(rejected.data['capacity']['reduction_blocker'], 'rows')
        self.assertEqual(resized.status_code, status.HTTP_409_CONFLICT, resized.data)
        self.assertEqual(resized.data['code'], 'bed_capacity_reduction_unsupported')
        self.assert_unchanged(self.moved)
        self.assertEqual(PlantingPlan.objects.get(pk=self.moved.pk).row_count, 4)

    def test_recorded_work_is_explained_and_never_resized(self):
        CropLoss.objects.create(
            project=self.project, planting_plan=self.moved, date=date(2026, 8, 20),
            loss_type='partial', cause='frost',
        )
        self.plan(date(2026, 4, 1), '25')

        rejected = self.move(self.moved, '2026-04-10')
        resized = self.move(self.moved, '2026-04-10', area_input_value='5', area_input_unit='M2')

        self.assertEqual(rejected.data['capacity']['reduction_blocker'], 'recorded_work')
        self.assertEqual(resized.data['code'], 'bed_capacity_reduction_unsupported')
        self.assert_unchanged(self.moved)

    def test_combined_row_and_area_reduction_saves_together(self):
        PlantingPlan.objects.filter(pk=self.moved.pk).update(
            row_count=4, row_length_m=Decimal('10'), row_spacing_m=Decimal('0.300'),
            area_usage_sqm=Decimal('12.00'),
        )
        self.moved.refresh_from_db()

        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.moved.pk}/',
            {
                'row_count': 2, 'row_length_m': '10.00', 'in_row_spacing_m': '0.300',
                'row_spacing_m': '0.300', 'area_usage_sqm': '6.00',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.moved.refresh_from_db()
        self.assertEqual(self.moved.row_count, 2)
        self.assertEqual(self.moved.area_usage_sqm, Decimal('6.00'))

    def test_combined_row_enlargement_checks_bed_capacity_and_saves_nothing_when_full(self):
        PlantingPlan.objects.filter(pk=self.moved.pk).update(
            row_count=2, row_length_m=Decimal('10'), row_spacing_m=Decimal('0.300'),
            area_usage_sqm=Decimal('6.00'),
        )
        self.moved.refresh_from_db()
        self.plan(date(2026, 8, 1), '20')  # Leaves 10 m² free on the 30 m² bed during August.

        rejected = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.moved.pk}/?check_bed_area=true',
            {
                'row_count': 4, 'row_length_m': '10.00', 'in_row_spacing_m': '0.300',
                'row_spacing_m': '0.300', 'area_usage_sqm': '12.00',
            },
            format='json',
        )

        self.assertEqual(rejected.status_code, status.HTTP_409_CONFLICT, rejected.data)
        self.assertEqual(rejected.data['code'], 'bed_capacity_exceeded')
        self.assertEqual(rejected.data['capacity']['remaining_area_sqm'], 10.0)
        self.assertEqual(rejected.data['capacity']['requested_area_sqm'], 12.0)
        self.moved.refresh_from_db()
        self.assertEqual(self.moved.row_count, 2)
        self.assertEqual(self.moved.area_usage_sqm, Decimal('6.00'))

    def test_combined_row_enlargement_saves_when_it_fits_including_with_recorded_work(self):
        PlantingPlan.objects.filter(pk=self.moved.pk).update(
            row_count=2, row_length_m=Decimal('10'), row_spacing_m=Decimal('0.300'),
            area_usage_sqm=Decimal('6.00'),
        )
        self.moved.refresh_from_db()
        CropLoss.objects.create(
            project=self.project, planting_plan=self.moved, date=date(2026, 8, 20),
            loss_type='partial', cause='frost',
        )
        self.plan(date(2026, 8, 1), '18')  # Leaves 12 m² free on the 30 m² bed during August.

        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.moved.pk}/?check_bed_area=true',
            {
                'row_count': 4, 'row_length_m': '10.00', 'in_row_spacing_m': '0.300',
                'row_spacing_m': '0.300', 'area_usage_sqm': '12.00',
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.moved.refresh_from_db()
        self.assertEqual(self.moved.row_count, 4)
        self.assertEqual(self.moved.area_usage_sqm, Decimal('12.00'))


class AreaReductionBlockerTest(SimpleTestCase):
    """Representations whose quantity a capacity conflict never changes (#1519)."""

    def test_placed_layouts_individual_plants_and_rows_block_a_reduction(self):
        self.assertEqual(area_reduction_blocker(PlantingPlan(layout={'kind': 'area'})), 'layout')
        self.assertEqual(area_reduction_blocker(PlantingPlan(individual_bed=True)), 'individual')
        self.assertEqual(area_reduction_blocker(PlantingPlan(row_count=3)), 'rows')


class RemainingAreaActualStartTest(ProjectApiTestCase):
    """``remaining-area`` uses a consistent occupancy period for recorded starts (#3168)."""

    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.id)
        self.bed = Bed.objects.create(
            name='Beet 24', field=self.field, area_sqm=24, project=self.project,
        )
        self.crop = Crop.objects.create(
            name='Direktsaat-Test', project=self.project,
            cultivation_type='direct_sowing',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            growth_duration_days=30, harvest_duration_days=14,
        )
        self.rule = SuccessionRule.for_project(self.project)

    def make_plan(self, **overrides) -> PlantingPlan:
        defaults = {
            'project': self.project,
            'season': self.season,
            'bed': self.bed,
            'crop': self.crop,
            'cultivation_type': 'direct_sowing',
            'planting_date': date(2026, 4, 7),
            'area_usage_sqm': Decimal('6'),
        }
        plan = PlantingPlan.objects.create(**{**defaults, **overrides})
        plan.refresh_from_db()
        return plan

    def remaining_area(self, plan: PlantingPlan, **overrides):
        params = {
            'bed_id': self.bed.id,
            'start_date': '2026-04-07',
            'end_date': '2026-05-21',
            'harvest_start_date': '2026-05-07',
            'crop_id': self.crop.id,
            'exclude_plan_id': plan.id,
            'cultivation_type': plan.cultivation_type,
        }
        params.update(overrides)
        return self.client.get('/openfarmplanner/api/planting-plans/remaining-area/', params)

    def test_actual_start_after_on_and_before_planned_end_matches_saved_occupancy(self):
        cases = (
            # (label, actual_sowing_date, other_start, other_end, expected_used)
            ('after planned end', date(2026, 8, 10), date(2026, 8, 20), date(2026, 9, 5), 10.0),
            ('on planned end', date(2026, 5, 21), date(2026, 6, 10), date(2026, 6, 25), 10.0),
            ('before planned end', date(2026, 4, 20), date(2026, 5, 10), date(2026, 5, 25), 10.0),
            ('before planned start', date(2026, 3, 20), date(2026, 4, 1), date(2026, 4, 10), 10.0),
        )
        for label, actual_start, other_start, other_end, expected_used in cases:
            with self.subTest(case=label):
                PlantingPlan.objects.filter(bed=self.bed).delete()
                plan = self.make_plan(actual_sowing_date=actual_start)
                saved_start, saved_end, saved_harvest_start = planned_occupancy_interval(
                    plan, self.rule,
                )

                alone = self.remaining_area(plan)
                self.assertEqual(alone.status_code, status.HTTP_200_OK, alone.data)
                self.assertEqual(alone.data['start_date'], saved_start.isoformat())
                self.assertEqual(alone.data['end_date'], saved_end.isoformat())
                self.assertEqual(
                    alone.data['harvest_start_date'], saved_harvest_start.isoformat(),
                )
                self.assertEqual(alone.data['overlapping_used_area_sqm'], 0.0)
                self.assertEqual(alone.data['remaining_area_sqm'], 24.0)

                other = PlantingPlan.objects.create(
                    project=self.project, season=self.season, bed=self.bed, crop=self.crop,
                    planting_date=other_start, area_usage_sqm=Decimal('10'),
                )
                PlantingPlan.objects.filter(pk=other.pk).update(
                    harvest_date=other_end, harvest_end_date=other_end,
                    operational_harvest_start_date=other_end,
                    operational_harvest_end_date=other_end,
                )
                saved_capacity = calculate_bed_capacity(
                    self.bed, start=saved_start, end=saved_end,
                    harvest_start=saved_harvest_start, exclude_plan_id=plan.pk, rule=self.rule,
                )

                with_other = self.remaining_area(plan)
                self.assertEqual(with_other.status_code, status.HTTP_200_OK, with_other.data)
                self.assertEqual(with_other.data['overlapping_used_area_sqm'], expected_used)
                self.assertEqual(
                    with_other.data['overlapping_used_area_sqm'],
                    float(saved_capacity.used_area_sqm),
                )
                self.assertEqual(
                    with_other.data['remaining_area_sqm'],
                    float(saved_capacity.free_area_sqm),
                )

    def test_late_actual_start_ignores_plan_that_only_overlaps_planned_period(self):
        plan = self.make_plan(actual_sowing_date=date(2026, 8, 10))
        planned_only = PlantingPlan.objects.create(
            project=self.project, season=self.season, bed=self.bed, crop=self.crop,
            planting_date=date(2026, 4, 10), area_usage_sqm=Decimal('10'),
        )
        PlantingPlan.objects.filter(pk=planned_only.pk).update(
            harvest_date=date(2026, 5, 1), harvest_end_date=date(2026, 5, 1),
            operational_harvest_start_date=date(2026, 5, 1),
            operational_harvest_end_date=date(2026, 5, 1),
        )

        response = self.remaining_area(plan)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['start_date'], '2026-08-10')
        self.assertEqual(response.data['end_date'], '2026-09-23')
        self.assertEqual(response.data['overlapping_used_area_sqm'], 0.0)
        self.assertEqual(response.data['remaining_area_sqm'], 24.0)

    def test_late_actual_start_honors_recorded_harvest_dates(self):
        plan = self.make_plan(
            actual_sowing_date=date(2026, 8, 10),
            actual_harvest_start_date=date(2026, 9, 1),
            recorded_harvest_end_date=date(2026, 9, 10),
        )
        saved_start, saved_end, saved_harvest_start = planned_occupancy_interval(plan, self.rule)

        response = self.remaining_area(plan)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['start_date'], saved_start.isoformat())
        self.assertEqual(response.data['harvest_start_date'], saved_harvest_start.isoformat())
        self.assertEqual(response.data['end_date'], saved_end.isoformat())

    def test_nursery_only_sowing_and_plans_without_actual_start_keep_planned_period(self):
        nursery_only = self.make_plan(
            cultivation_type='pre_cultivation', actual_sowing_date=date(2026, 8, 10),
        )
        no_actual = self.make_plan(actual_sowing_date=None)

        for plan in (nursery_only, no_actual):
            with self.subTest(cultivation_type=plan.cultivation_type):
                response = self.remaining_area(plan)
                self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
                self.assertEqual(response.data['start_date'], '2026-04-07')
                self.assertEqual(response.data['harvest_start_date'], '2026-05-07')
                self.assertEqual(response.data['end_date'], '2026-05-21')

    def test_invalid_client_interval_still_returns_400(self):
        no_actual = self.make_plan(actual_sowing_date=None)
        with_actual = self.make_plan(actual_sowing_date=date(2026, 8, 10))

        for plan in (no_actual, with_actual):
            with self.subTest(has_actual=bool(plan.actual_sowing_date)):
                response = self.remaining_area(
                    plan, start_date='2026-05-21', end_date='2026-04-07',
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
                self.assertEqual(response.data['code'], 'invalid_remaining_area_interval')

    def test_perennial_clearing_date_before_actual_start_returns_200_clamped(self):
        perennial = Crop.objects.create(
            name='Staude', project=self.project, planning_type='perennial',
            cultivation_type='direct_sowing', cultivation_types=['direct_sowing'],
            standing_time_years=1,
        )
        plan = self.make_plan(
            crop=perennial, planning_type='perennial',
            clearing_date=date(2026, 5, 21), actual_sowing_date=date(2026, 8, 10),
        )
        saved_start, saved_end, _ = planned_occupancy_interval(plan, self.rule)

        response = self.remaining_area(
            plan, crop_id=perennial.id, planning_type='perennial',
            end_date='', harvest_start_date='',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['start_date'], saved_start.isoformat())
        self.assertEqual(response.data['end_date'], saved_end.isoformat())
        self.assertIsNone(response.data['harvest_start_date'])
