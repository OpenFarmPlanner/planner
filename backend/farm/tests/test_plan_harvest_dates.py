"""Planning from the harvest start (#3212): the server confirms the dates the browser derives.

The cases are shared with ``frontend/src/__tests__/planSowingDate.test.ts``.
"""

import json
from datetime import date
from decimal import Decimal
from pathlib import Path

from farm.models import Bed, Crop, CropGrowingMethod, PlantingPlan, Season, Task
from farm.services.operational_dates import operational_dates
from farm.services.seasons import copy_planting_plans
from farm.services.tasks import plan_event_dates
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
CASES = json.loads((FIXTURES / 'plan_harvest_dates.json').read_text(encoding='utf-8'))['cases']
PLANS_URL = '/openfarmplanner/api/planting-plans/'
IMPORT_PREVIEW_URL = '/api/planting-plan-imports/preview/'
IMPORT_APPLY_URL = '/api/planting-plan-imports/apply/'


class PlanHarvestDatesTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2029, 12, 31),
        )

    def _payload(self, number: int, case: dict) -> dict:
        """The save the browser sends: the derived planting date, never a harvest date."""
        method_type = (
            'direct_sowing' if case['cultivation_type'] == 'direct_sowing' else 'pre_cultivation'
        )
        crop = Crop.objects.create(
            project=self.project, name=f'Harvest crop {number}', cultivation_types=[method_type],
            cultivation_type=method_type, **case['crop'],
        )
        method = case['method'] and CropGrowingMethod.objects.create(
            crop=crop, name='Method', position=0, cultivation_type=method_type, **case['method'],
        )
        return {
            'crop': crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'cultivation_type': case['cultivation_type'],
            'growing_method': method.pk if method else None,
            'planting_date': case['planting_date'],
        }

    def _assert_saved(self, data: dict, case: dict) -> None:
        self.assertEqual(
            (data['planting_date'], str(data['harvest_date']), data['harvest_date_is_explicit']),
            (case['planting_date'], case['harvest_date'], False),
        )
        end = data['harvest_end_date']
        self.assertEqual(end and str(end), case['harvest_end_date'])
        plan = PlantingPlan.objects.get(pk=data['id'])
        self.assertEqual(plan.harvest_date, date.fromisoformat(case['harvest_date']))
        events = plan_event_dates(plan)
        sowing = events.get(
            'sowing' if case['cultivation_type'] == 'direct_sowing' else 'propagation_start',
        )
        self.assertEqual(sowing and str(sowing), case['sowing_date'])

    def test_a_new_plan_harvests_on_the_entered_date(self) -> None:
        for number, case in enumerate(CASES):
            with self.subTest(case['name']):
                response = self.client.post(PLANS_URL, self._payload(number, case), format='json')
                self.assertEqual(response.status_code, 201, response.data)
                self._assert_saved(response.data, case)

    def test_a_moved_plan_harvests_on_the_entered_date(self) -> None:
        for number, case in enumerate(CASES):
            with self.subTest(case['name']):
                payload = self._payload(number, case)
                created = self.client.post(
                    PLANS_URL, {**payload, 'planting_date': '2025-06-01'}, format='json',
                )
                self.assertEqual(created.status_code, 201, created.data)
                moved = self.client.put(f"{PLANS_URL}{created.data['id']}/", payload, format='json')
                self.assertEqual(moved.status_code, 200, moved.data)
                self._assert_saved(moved.data, case)

    def test_a_fixed_harvest_start_derives_the_same_harvest_end_as_the_browser(self) -> None:
        for number, case in enumerate(CASES):
            with self.subTest(case['name']):
                payload = self._payload(number, case)
                created = self.client.post(
                    PLANS_URL, {**payload, 'planting_date': '2025-06-01'}, format='json',
                )
                self.assertEqual(created.status_code, 201, created.data)
                patched = self.client.patch(
                    f"{PLANS_URL}{created.data['id']}/",
                    {'planned_harvest_start_date': case['harvest_date']},
                    format='json',
                )
                self.assertEqual(patched.status_code, 200, patched.data)
                self.assertEqual(str(patched.data['harvest_date']), case['harvest_date'])
                end = patched.data['harvest_end_date']
                self.assertEqual(end and str(end), case['harvest_end_date'])
                self.assertTrue(patched.data['harvest_date_is_explicit'])
                self.assertFalse(patched.data['harvest_end_date_is_explicit'])


class FixedHarvestStartEndTest(ProjectApiTestCase):
    """End of harvest follows a fixed harvest start for non-perennial plans (#3370)."""

    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.kohlrabi = Crop.objects.create(
            project=self.project,
            name='Kohlrabi',
            cultivation_types=['pre_cultivation'],
            cultivation_type='pre_cultivation',
            growth_duration_days=48,
            harvest_duration_days=14,
        )
        self.long_method = CropGrowingMethod.objects.create(
            crop=self.kohlrabi,
            name='Storage',
            position=0,
            cultivation_type='pre_cultivation',
            growth_duration_days=60,
            harvest_duration_days=30,
        )
        self.no_harvest_duration = Crop.objects.create(
            project=self.project,
            name='Cut flower',
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
            growth_duration_days=50,
            harvest_duration_days=None,
        )
        self.no_growth_duration = Crop.objects.create(
            project=self.project,
            name='Heirloom greens',
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
            growth_duration_days=None,
            harvest_duration_days=14,
        )

    def _create_plan(self, **overrides: object) -> PlantingPlan:
        defaults: dict[str, object] = {
            'project': self.project,
            'season': self.season,
            'bed': self.bed,
            'crop': self.kohlrabi,
            'cultivation_type': 'pre_cultivation',
            'planting_date': date(2026, 4, 4),
            'area_usage_sqm': Decimal('10.00'),
        }
        defaults.update(overrides)
        return PlantingPlan.objects.create(**defaults)

    def test_fixing_harvest_start_updates_end_and_moving_planting_keeps_both(self) -> None:
        plan = self._create_plan()
        self.assertEqual(
            (plan.harvest_date, plan.harvest_end_date),
            (date(2026, 5, 22), date(2026, 6, 5)),
        )
        url = f'{PLANS_URL}{plan.pk}/'

        fixed = self.client.patch(url, {'planned_harvest_start_date': '2026-06-01'}, format='json')
        self.assertEqual(fixed.status_code, 200, fixed.data)
        fixed_json = fixed.json()
        self.assertEqual(
            (
                fixed_json['harvest_date'],
                fixed_json['harvest_end_date'],
                fixed_json['harvest_date_is_explicit'],
                fixed_json['harvest_end_date_is_explicit'],
                fixed_json['operational_harvest_end_date'],
            ),
            ('2026-06-01', '2026-06-15', True, False, '2026-06-15'),
        )
        detail = self.client.get(url)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()['harvest_end_date'], '2026-06-15')
        listed = self.client.get(PLANS_URL, HTTP_X_SEASON_ID=str(self.season.pk))
        self.assertEqual(listed.status_code, 200)
        row = next(item for item in listed.json()['results'] if item['id'] == plan.pk)
        self.assertEqual(
            (row['harvest_date'], row['harvest_end_date']), ('2026-06-01', '2026-06-15'),
        )

        # Moving planting later or earlier keeps fixed start and derived end.
        for new_planting in ('2026-04-11', '2026-03-28'):
            with self.subTest(planting_date=new_planting):
                moved = self.client.patch(url, {'planting_date': new_planting}, format='json')
                self.assertEqual(moved.status_code, 200, moved.data)
                moved_json = moved.json()
                self.assertEqual(moved_json['planting_date'], new_planting)
                self.assertEqual(moved_json['harvest_date'], '2026-06-01')
                self.assertEqual(moved_json['harvest_end_date'], '2026-06-15')
                self.assertTrue(moved_json['harvest_date_is_explicit'])
                self.assertFalse(moved_json['harvest_end_date_is_explicit'])

        # Clearing the fixed start recalculates both start and end from planting date again.
        cleared = self.client.patch(url, {'planned_harvest_start_date': None}, format='json')
        self.assertEqual(cleared.status_code, 200, cleared.data)
        cleared_json = cleared.json()
        self.assertEqual(
            (
                cleared_json['harvest_date'],
                cleared_json['harvest_end_date'],
                cleared_json['harvest_date_is_explicit'],
                cleared_json['harvest_end_date_is_explicit'],
            ),
            ('2026-05-15', '2026-05-29', False, False),
        )

    def test_the_open_harvest_task_follows_a_released_start_and_its_undo(self) -> None:
        plan = self._create_plan()
        url = f'{PLANS_URL}{plan.pk}/'
        harvest_task = f'plan:{plan.pk}:event:harvest_start'
        # "Calculate again" sends null, its undo the released date (#3371).
        for sent, due in (
            ('2026-06-01', date(2026, 6, 1)),
            (None, date(2026, 5, 22)),
            ('2026-06-01', date(2026, 6, 1)),
        ):
            with self.subTest(planned_harvest_start_date=sent):
                response = self.client.patch(
                    url, {'planned_harvest_start_date': sent}, format='json',
                )
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(Task.objects.get(source_key=harvest_task).due_date, due)

    def test_fixed_start_and_fixed_end_stay_and_contradictions_still_fail(self) -> None:
        plan = self._create_plan()
        url = f'{PLANS_URL}{plan.pk}/'

        fixed = self.client.patch(
            url,
            {'planned_harvest_start_date': '2026-06-01', 'planned_harvest_end_date': '2026-06-25'},
            format='json',
        )
        self.assertEqual(fixed.status_code, 200, fixed.data)
        fixed_json = fixed.json()
        self.assertEqual(
            (
                fixed_json['harvest_date'],
                fixed_json['harvest_end_date'],
                fixed_json['harvest_date_is_explicit'],
                fixed_json['harvest_end_date_is_explicit'],
            ),
            ('2026-06-01', '2026-06-25', True, True),
        )

        moved = self.client.patch(url, {'planting_date': '2026-03-28'}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        moved_json = moved.json()
        self.assertEqual(
            (moved_json['harvest_date'], moved_json['harvest_end_date']),
            ('2026-06-01', '2026-06-25'),
        )

        # Planting moved past fixed harvest start is still refused.
        after_start = self.client.patch(url, {'planting_date': '2026-06-05'}, format='json')
        self.assertEqual(after_start.status_code, 400)
        self.assertEqual(after_start.data['code'], 'planned_harvest_before_planting')

        # Fixed harvest start moved past fixed harvest end is still refused.
        past_end = self.client.patch(
            url, {'planned_harvest_start_date': '2026-06-26'}, format='json',
        )
        self.assertEqual(past_end.status_code, 400)
        self.assertEqual(past_end.data['code'], 'planned_harvest_wrong_order')

        # Clearing only the fixed harvest end makes it follow the still-fixed start.
        cleared_end = self.client.patch(url, {'planned_harvest_end_date': None}, format='json')
        self.assertEqual(cleared_end.status_code, 200, cleared_end.data)
        cleared_json = cleared_end.json()
        self.assertEqual(
            (
                cleared_json['harvest_date'],
                cleared_json['harvest_end_date'],
                cleared_json['harvest_date_is_explicit'],
                cleared_json['harvest_end_date_is_explicit'],
            ),
            ('2026-06-01', '2026-06-15', True, False),
        )

    def test_existing_stored_dates_stay_until_recalculated(self) -> None:
        plan = self._create_plan()
        PlantingPlan.objects.filter(pk=plan.pk).update(
            harvest_date=date(2026, 6, 1),
            harvest_date_is_explicit=True,
            harvest_end_date=date(2026, 6, 5),
            harvest_end_date_is_explicit=False,
        )
        url = f'{PLANS_URL}{plan.pk}/'

        detail = self.client.get(url)
        self.assertEqual(detail.status_code, 200)
        detail_json = detail.json()
        self.assertEqual(
            (detail_json['harvest_date'], detail_json['harvest_end_date']),
            ('2026-06-01', '2026-06-05'),
        )

        notes_only = self.client.patch(url, {'notes': 'Still untouched'}, format='json')
        self.assertEqual(notes_only.status_code, 200)
        self.assertEqual(notes_only.json()['harvest_end_date'], '2026-06-05')

        # Moving planting earlier recalculates the stale end from the fixed start and succeeds.
        moved = self.client.patch(url, {'planting_date': '2026-03-28'}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        moved_json = moved.json()
        self.assertEqual(
            (moved_json['harvest_date'], moved_json['harvest_end_date']),
            ('2026-06-01', '2026-06-15'),
        )

    def test_growing_method_duration_and_missing_durations(self) -> None:
        plan = self._create_plan(growing_method=self.long_method)
        url = f'{PLANS_URL}{plan.pk}/'

        fixed = self.client.patch(url, {'planned_harvest_start_date': '2026-06-01'}, format='json')
        self.assertEqual(fixed.status_code, 200, fixed.data)
        self.assertEqual(fixed.json()['harvest_end_date'], '2026-07-01')

        # Switching back to no growing method recalculates harvest end using the crop's 14 days.
        switched = self.client.patch(url, {'growing_method': None}, format='json')
        self.assertEqual(switched.status_code, 200, switched.data)
        switched_json = switched.json()
        self.assertEqual(
            (switched_json['harvest_date'], switched_json['harvest_end_date']),
            ('2026-06-01', '2026-06-15'),
        )

        # Crop without harvest duration keeps harvest end empty.
        no_dur_plan = self._create_plan(
            crop=self.no_harvest_duration, cultivation_type='direct_sowing',
        )
        no_dur_res = self.client.patch(
            f'{PLANS_URL}{no_dur_plan.pk}/',
            {'planned_harvest_start_date': '2026-06-01'},
            format='json',
        )
        self.assertEqual(no_dur_res.status_code, 200, no_dur_res.data)
        no_dur_json = no_dur_res.json()
        self.assertEqual(
            (no_dur_json['harvest_date'], no_dur_json['harvest_end_date']),
            ('2026-06-01', None),
        )

        # Crop without growth duration but with harvest duration derives end from fixed start.
        no_growth_plan = self._create_plan(
            crop=self.no_growth_duration, cultivation_type='direct_sowing',
        )
        no_growth_res = self.client.patch(
            f'{PLANS_URL}{no_growth_plan.pk}/',
            {'planned_harvest_start_date': '2026-06-01'},
            format='json',
        )
        self.assertEqual(no_growth_res.status_code, 200, no_growth_res.data)
        no_growth_json = no_growth_res.json()
        self.assertEqual(
            (no_growth_json['harvest_date'], no_growth_json['harvest_end_date']),
            ('2026-06-01', '2026-06-15'),
        )
        cleared = self.client.patch(
            f'{PLANS_URL}{no_growth_plan.pk}/',
            {'planned_harvest_start_date': None},
            format='json',
        )
        self.assertEqual(cleared.status_code, 200, cleared.data)
        cleared_json = cleared.json()
        self.assertEqual(
            (cleared_json['harvest_date'], cleared_json['harvest_end_date']), (None, None),
        )

    def test_bed_counts_as_occupied_until_new_harvest_end(self) -> None:
        self.project.allow_succession_during_harvest = False
        self.project.save(update_fields=['allow_succession_during_harvest'])
        self.bed.area_sqm = Decimal('10.00')
        self.bed.save(update_fields=['area_sqm'])

        plan = self._create_plan(area_usage_sqm=Decimal('10.00'))
        res = self.client.patch(
            f'{PLANS_URL}{plan.pk}/',
            {'planned_harvest_start_date': '2026-06-01'},
            format='json',
        )
        self.assertEqual(res.status_code, 200, res.data)

        # On 2026-06-10 (past old 2026-06-05 end, before new 2026-06-15 end), bed is still full.
        during = self.client.get(
            f'{PLANS_URL}remaining-area/',
            {'bed_id': self.bed.pk, 'start_date': '2026-06-10', 'end_date': '2026-06-20'},
        )
        self.assertEqual(during.status_code, 200, during.data)
        self.assertEqual(during.data['remaining_area_sqm'], 0)

        # From 2026-06-16 (day after new harvest end), bed is free again.
        after = self.client.get(
            f'{PLANS_URL}remaining-area/',
            {'bed_id': self.bed.pk, 'start_date': '2026-06-16', 'end_date': '2026-07-01'},
        )
        self.assertEqual(after.status_code, 200, after.data)
        self.assertEqual(after.data['remaining_area_sqm'], 10.0)

        # Editing the fixed-start plan itself without passing end_date also checks until 2026-06-15.
        other_bed = Bed.objects.create(
            project=self.project, field=self.bed.field, name='Other bed', area_sqm=Decimal('10.00'),
        )
        PlantingPlan.objects.create(
            project=self.project, season=self.season, bed=other_bed, crop=self.kohlrabi,
            cultivation_type='pre_cultivation', planting_date=date(2026, 6, 10),
            area_usage_sqm=Decimal('10.00'),
        )
        preflight = self.client.get(
            f'{PLANS_URL}remaining-area/',
            {
                'bed_id': other_bed.pk,
                'crop_id': self.kohlrabi.pk,
                'start_date': '2026-03-28',
                'exclude_plan_id': plan.pk,
            },
        )
        self.assertEqual(preflight.status_code, 200, preflight.data)
        self.assertEqual(preflight.data['remaining_area_sqm'], 0)

    def test_operational_dates_without_planned_planting_derives_end_from_fixed_start(self) -> None:
        plan = PlantingPlan(
            project=self.project,
            crop=self.kohlrabi,
            cultivation_type='pre_cultivation',
            planting_date=None,
            actual_transplanting_date=date(2026, 4, 4),
            harvest_date=date(2026, 6, 1),
            harvest_date_is_explicit=True,
            harvest_end_date=None,
            harvest_end_date_is_explicit=False,
        )
        resolved = operational_dates(plan)
        self.assertEqual(
            (resolved.start, resolved.harvest_start, resolved.harvest_end),
            (date(2026, 4, 4), date(2026, 6, 1), date(2026, 6, 15)),
        )

    def test_import_derives_harvest_end_from_explicit_harvest_start(self) -> None:
        future_season = Season.objects.create(
            project=self.project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
        )
        self.bed.area_sqm = Decimal('10.00')
        self.bed.save(update_fields=['area_sqm'])
        self.project.allow_succession_during_harvest = False
        self.project.save(update_fields=['allow_succession_during_harvest'])

        rows = [
            {
                'season': '2030',
                'bed_id': self.bed.pk,
                'crop_id': self.kohlrabi.pk,
                'planned_planting_date': '2030-04-04',
                'planned_harvest_start': '2030-06-01',
                'area_usage_sqm': 5,
            },
            {
                'season': '2030',
                'bed_id': self.bed.pk,
                'crop_id': self.kohlrabi.pk,
                'growing_method': self.long_method.name,
                'planned_planting_date': '2030-04-05',
                'planned_harvest_start': '2030-06-01',
                'area_usage_sqm': 5,
            },
            {
                'season': '2030',
                'bed_id': self.bed.pk,
                'crop_id': self.no_harvest_duration.pk,
                'planned_planting_date': '2030-08-01',
                'planned_harvest_start': '2030-10-01',
                'area_usage_sqm': 5,
            },
            {
                'season': '2030',
                'bed_id': self.bed.pk,
                'crop_id': self.kohlrabi.pk,
                'planned_planting_date': '2030-08-02',
                'planned_harvest_start': '2030-10-01',
                'planned_harvest_end': '2030-10-25',
                'area_usage_sqm': 5,
            },
        ]
        preview = self.client.post(
            IMPORT_PREVIEW_URL,
            {'plans': rows, 'source_project_id': self.project.pk},
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(future_season.pk),
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(
            [item['status'] for item in preview.data['items']],
            ['create', 'create', 'create', 'create'],
        )

        # Preview capacity check sees the bed occupied through 2030-06-15 and 2030-07-01.
        conflict_preview = self.client.post(
            IMPORT_PREVIEW_URL,
            {
                'plans': [
                    *rows[:2],
                    {
                        'season': '2030',
                        'bed_id': self.bed.pk,
                        'crop_id': self.kohlrabi.pk,
                        'planned_planting_date': '2030-06-10',
                        'area_usage_sqm': 6,
                    },
                ],
                'source_project_id': self.project.pk,
            },
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(future_season.pk),
        )
        self.assertEqual(conflict_preview.status_code, 200, conflict_preview.data)
        self.assertIn(
            'bed_capacity_exceeded',
            [issue['code'] for issue in conflict_preview.data['items'][2]['errors']],
        )

        applied = self.client.post(
            IMPORT_APPLY_URL,
            {'plans': rows, 'source_project_id': self.project.pk},
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
            HTTP_X_SEASON_ID=str(future_season.pk),
        )
        self.assertEqual(applied.status_code, 200, applied.data)
        created = list(PlantingPlan.objects.filter(season=future_season).order_by('pk'))
        self.assertEqual(len(created), 4)
        self.assertEqual(
            (
                created[0].harvest_date,
                created[0].harvest_end_date,
                created[0].harvest_date_is_explicit,
                created[0].harvest_end_date_is_explicit,
                created[0].operational_harvest_end_date,
            ),
            (date(2030, 6, 1), date(2030, 6, 15), True, False, date(2030, 6, 15)),
        )
        self.assertEqual(
            (
                created[1].harvest_date,
                created[1].harvest_end_date,
                created[1].harvest_date_is_explicit,
                created[1].harvest_end_date_is_explicit,
            ),
            (date(2030, 6, 1), date(2030, 7, 1), True, False),
        )
        self.assertEqual(
            (
                created[2].harvest_date,
                created[2].harvest_end_date,
                created[2].harvest_date_is_explicit,
            ),
            (date(2030, 10, 1), None, True),
        )
        self.assertEqual(
            (
                created[3].harvest_date,
                created[3].harvest_end_date,
                created[3].harvest_date_is_explicit,
                created[3].harvest_end_date_is_explicit,
            ),
            (date(2030, 10, 1), date(2030, 10, 25), True, True),
        )

    def test_season_copy_keeps_harvest_length_for_fixed_harvest_start(self) -> None:
        leap_source = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        next_target = Season.objects.create(
            project=self.project, start_date=date(2029, 1, 1), end_date=date(2029, 12, 31),
        )
        # Fixed start spanning leap day + growing method with 30-day harvest.
        plan = PlantingPlan.objects.create(
            project=self.project,
            season=leap_source,
            bed=self.bed,
            crop=self.kohlrabi,
            growing_method=self.long_method,
            cultivation_type='pre_cultivation',
            planting_date=date(2028, 1, 10),
            harvest_date=date(2028, 2, 20),
            harvest_date_is_explicit=True,
            harvest_end_date=date(2028, 3, 21),
            harvest_end_date_is_explicit=False,
        )
        # Plan with both fixed start and fixed end.
        fixed_both = PlantingPlan.objects.create(
            project=self.project,
            season=leap_source,
            bed=self.bed,
            crop=self.kohlrabi,
            cultivation_type='pre_cultivation',
            planting_date=date(2028, 4, 4),
            harvest_date=date(2028, 6, 1),
            harvest_date_is_explicit=True,
            harvest_end_date=date(2028, 6, 25),
            harvest_end_date_is_explicit=True,
        )

        copied, _, _, _ = copy_planting_plans(source_season=leap_source, target_season=next_target)
        by_source = {item.copied_from_plan_id: item for item in copied}

        copied_method = by_source[plan.pk]
        self.assertEqual(
            (
                copied_method.harvest_date,
                copied_method.harvest_end_date,
                copied_method.harvest_date_is_explicit,
                copied_method.harvest_end_date_is_explicit,
                (copied_method.harvest_end_date - copied_method.harvest_date).days,
            ),
            (date(2029, 2, 20), date(2029, 3, 22), True, False, 30),
        )
        copied_both = by_source[fixed_both.pk]
        self.assertEqual(
            (
                copied_both.harvest_date,
                copied_both.harvest_end_date,
                copied_both.harvest_date_is_explicit,
                copied_both.harvest_end_date_is_explicit,
            ),
            (date(2029, 6, 1), date(2029, 6, 25), True, True),
        )

        # Actual-dates season copy with a recorded harvest start keeps length & unfixed end.
        actual_target = Season.objects.create(
            project=self.project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
        )
        recorded = PlantingPlan.objects.create(
            project=self.project,
            season=self.season,
            bed=self.bed,
            crop=self.kohlrabi,
            cultivation_type='pre_cultivation',
            planting_date=date(2026, 4, 4),
            actual_harvest_start_date=date(2026, 6, 1),
        )
        actual_copied, _, _, _ = copy_planting_plans(
            source_season=self.season, target_season=actual_target, use_actual_dates=True,
        )
        self.assertEqual(len(actual_copied), 1)
        copy = actual_copied[0]
        self.assertEqual(
            (
                copy.harvest_date,
                copy.harvest_end_date,
                copy.harvest_date_is_explicit,
                copy.harvest_end_date_is_explicit,
                copy.operational_harvest_end_date,
            ),
            (date(2030, 6, 1), date(2030, 6, 15), True, False, date(2030, 6, 15)),
        )
        self.assertEqual(recorded.harvest_end_date, date(2026, 6, 5))

