"""The note on a growth duration meant for the other cultivation type (#3500).

The cases are shared with ``frontend/src/__tests__/growthDurationTypes.test.ts``.
"""

import json
from datetime import date
from pathlib import Path

from farm.models import Crop, CropGrowingMethod, PlantingPlan, Season
from farm.services.growing_methods import missing_growth_duration_type
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
CASES = json.loads((FIXTURES / 'growth_duration_types.json').read_text(encoding='utf-8'))['cases']
PLANS_URL = '/openfarmplanner/api/planting-plans/'
TRANSPLANTED = {'cultivation_types': ['pre_cultivation'], 'cultivation_type': 'pre_cultivation'}


class MissingGrowthDurationTypeTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )

    def _plan(self, crop: Crop, **values: object) -> PlantingPlan:
        return PlantingPlan(
            project=self.project, season=self.season, bed=self.bed, crop=crop,
            **{'planting_date': date(2026, 5, 4), **values},
        )

    def _crop(self, number: int, case: dict) -> Crop:
        general = case.get('general_crop')
        name = f'Duration crop {number}'
        if general is None:
            return Crop.objects.create(project=self.project, name=name, **case['crop'])
        owner = Crop.objects.create(project=self.project, name=name, **general)
        return Crop.objects.create(
            project=self.project, name=name, variety='Variety', general_crop=owner, **case['crop'],
        )

    def test_shared_cases(self) -> None:
        for number, case in enumerate(CASES):
            crop = self._crop(number, case)
            method = case.get('method') and CropGrowingMethod.objects.create(
                crop=crop, name='Method', position=0, **case['method'],
            )
            values = {
                field: date.fromisoformat(value)
                if field.endswith('_date') and value else value
                for field, value in case.get('plan', {}).items()
            }
            for cultivation_type, expected in case['expected'].items():
                with self.subTest(case['name'], cultivation_type=cultivation_type):
                    plan = self._plan(
                        crop, cultivation_type=cultivation_type, growing_method=method or None,
                        **values,
                    )
                    self.assertEqual(missing_growth_duration_type(plan), expected)

    def test_a_plan_without_a_crop_has_no_note(self) -> None:
        plan = PlantingPlan(
            project=self.project, season=self.season, bed=self.bed,
            cultivation_type='direct_sowing', planting_date=date(2026, 5, 4),
        )
        self.assertIsNone(missing_growth_duration_type(plan))

    def test_the_plan_detail_names_the_missing_type_and_keeps_the_dates(self) -> None:
        crop = Crop.objects.create(
            project=self.project, name='Lettuce', growth_duration_days=60, **TRANSPLANTED,
        )
        plan = self._plan(crop, cultivation_type='direct_sowing')
        plan.save()
        url = f'{PLANS_URL}{plan.pk}/'

        data = self.client.get(url).data
        self.assertEqual(data['missing_growth_duration_type'], 'direct_sowing')
        self.assertEqual(str(data['harvest_date']), '2026-07-03')
        # The list stays as it was; the table decides from the crops it already has.
        listed = self.client.get(PLANS_URL).data['results'][0]
        self.assertNotIn('missing_growth_duration_type', listed)

        method = CropGrowingMethod.objects.create(
            crop=crop, name='Sown', position=0, cultivation_type='direct_sowing',
            growth_duration_days=75,
        )
        response = self.client.patch(url, {'growing_method': method.pk}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        data = self.client.get(url).data
        self.assertIsNone(data['missing_growth_duration_type'])
        self.assertEqual(str(data['harvest_date']), '2026-07-18')
