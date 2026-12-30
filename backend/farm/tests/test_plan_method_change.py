"""Another growing method on a saved plan (#3227): the server confirms what the browser showed.

The cases are shared with ``frontend/src/__tests__/planAreaPlants.test.ts``.
"""

import json
from datetime import date
from decimal import Decimal
from pathlib import Path

from farm.models import Crop, CropGrowingMethod, PlantingPlan, Season
from farm.services.tasks import plan_event_dates
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
FIXTURE = json.loads((FIXTURES / 'plan_method_change.json').read_text(encoding='utf-8'))
PLANS_URL = '/openfarmplanner/api/planting-plans/'


class PlanMethodChangeTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.bed.area_sqm = 1000
        self.bed.save(update_fields=['area_sqm'])

    def _crop(self, number: int) -> tuple[Crop, dict[str, int]]:
        crop = Crop.objects.create(
            project=self.project, name=f'Method crop {number}',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            cultivation_type='direct_sowing',
        )
        methods = {}
        for position, values in enumerate(FIXTURE['crop']['methods']):
            spacing = {
                name.replace('_cm', '_m'): None if values[name] is None else values[name] / 100
                for name in ('row_spacing_cm', 'distance_within_row_cm')
            }
            methods[values['key']] = CropGrowingMethod.objects.create(
                crop=crop, name=values['key'], position=position,
                cultivation_type=values['cultivation_type'],
                growth_duration_days=values['growth_duration_days'],
                harvest_duration_days=values['harvest_duration_days'],
                propagation_duration_days=values['propagation_duration_days'],
                **spacing,
            ).pk
        return crop, methods

    def test_the_saved_plan_matches_what_the_open_row_showed(self) -> None:
        for number, case in enumerate(FIXTURE['cases']):
            with self.subTest(case['name']):
                crop, methods = self._crop(number)
                source = case['from']
                entered_plants = 'plants' in source
                base = {
                    'crop': crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
                    'planting_date': case['planting_date'],
                }
                created = self.client.post(PLANS_URL, {
                    **base,
                    'cultivation_type': source['cultivation_type'],
                    'growing_method': methods[source['method']],
                    'area_input_value': source['plants' if entered_plants else 'area'],
                    'area_input_unit': 'PLANTS' if entered_plants else 'M2',
                }, format='json')
                self.assertEqual(created.status_code, 201, created.data)

                # What the table sends: the value entered last and the stored plant count.
                # An area finer than `area_input_value` goes to its own field.
                by_plants = case['entered'] == 'plants_count'
                area = created.data['area_usage_sqm']
                exact_area = not by_plants and Decimal(area) != round(Decimal(area), 2)
                response = self.client.put(f"{PLANS_URL}{created.data['id']}/", {
                    **base,
                    'cultivation_type': case['to']['cultivation_type'],
                    'growing_method': methods[case['to']['method']],
                    'quantity': created.data['quantity'],
                    **({'area_usage_sqm': area} if exact_area else {
                        'area_input_value': created.data['plants_count'] if by_plants else area,
                        'area_input_unit': 'PLANTS' if by_plants else 'M2',
                    }),
                }, format='json')
                self.assertEqual(response.status_code, 200, response.data)

                plan = PlantingPlan.objects.get(pk=response.data['id'])
                events = plan_event_dates(plan)
                sowing = events.get(
                    'sowing' if plan.cultivation_type == 'direct_sowing' else 'propagation_start',
                )
                expected = case['expected']
                self.assertEqual(
                    {
                        'sowing_date': sowing and str(sowing),
                        'harvest_date': plan.harvest_date and str(plan.harvest_date),
                        'harvest_end_date': plan.harvest_end_date and str(plan.harvest_end_date),
                        'area': float(plan.area_usage_sqm),
                        'plants': response.data['plants_count'],
                    },
                    expected,
                )
