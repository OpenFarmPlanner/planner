"""Planning from the harvest start (#3212): the server confirms the dates the browser derives.

The cases are shared with ``frontend/src/__tests__/planSowingDate.test.ts``.
"""

import json
from datetime import date
from pathlib import Path

from farm.models import Crop, CropGrowingMethod, PlantingPlan, Season
from farm.services.tasks import plan_event_dates
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
CASES = json.loads((FIXTURES / 'plan_harvest_dates.json').read_text(encoding='utf-8'))['cases']
PLANS_URL = '/openfarmplanner/api/planting-plans/'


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
