"""Growing methods per crop (#2912): resolution, planning, API, history and export."""

from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status

from crops.models import CropSpecies
from farm.history.project_restore import capture_project_state, record_project_checkpoint
from farm.models import (
    Crop,
    CropGrowingMethod,
    CropTimingWindow,
    EntityRevision,
    PlantingPlan,
    Project,
    Season,
)
from farm.services.crop_inheritance import (
    build_general_crop_index,
    sync_crop_species_across_crop_group,
)
from farm.services.growing_methods import (
    load_growing_method_snapshots,
    plan_growing_method,
    reconcile_offered_growing_methods,
    replace_crop_growing_methods,
    resolve_plan_crop_field,
)
from farm.services.seed_demand import compute_plan_requirement
from farm.services.tasks import plan_event_dates
from farm.services.timing_window_check import TimingWindowChecker
from farm.services.yield_comparison import _activity_dates, _plan_timing
from farm.tests.api_base import ProjectApiTestCase

CROPS_URL = '/openfarmplanner/api/crops/'
PLANS_URL = '/openfarmplanner/api/planting-plans/'
CHECK_URL = '/openfarmplanner/api/planting-plans/timing-window-check/'


def decade_window(kind: str, start_month: int, end_month: int) -> dict:
    return {
        'kind': kind, 'unit': 'decade', 'start_month': start_month, 'start_decade': 'early',
        'end_month': end_month, 'end_decade': 'late', 'start_week': None, 'end_week': None,
    }


def method_item(name: str, **values) -> dict:
    return {
        'name': name, 'cultivation_type': 'direct_sowing', 'growth_duration_days': None,
        'harvest_duration_days': None, 'propagation_duration_days': None,
        'row_spacing_cm': None, 'distance_within_row_cm': None, 'timing_windows': [],
        **values,
    }


class GrowingMethodTestCase(ProjectApiTestCase):
    """An onion Kultur with the two direct-sown methods of the acceptance criteria."""

    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.species = CropSpecies.objects.create(name='Allium cepa')
        self.onion = Crop.objects.create(
            project=self.project, name='Onion', crop_species=self.species,
            cultivation_types=['direct_sowing', 'pre_cultivation'],
            growth_duration_days=100, harvest_duration_days=10,
            row_spacing_m=0.3, distance_within_row_m=0.1,
            pending_timing_windows=[decade_window('direct_sowing', 5, 6)],
        )
        response = self.client.patch(f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': [
            method_item(
                'Seed onion', growth_duration_days=140, row_spacing_cm=25, distance_within_row_cm=5,
                timing_windows=[decade_window('direct_sowing', 3, 4)],
            ),
            method_item(
                'Pickling onion', growth_duration_days=80, row_spacing_cm=15,
                timing_windows=[decade_window('direct_sowing', 4, 5)],
            ),
        ]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.seed_onion, self.pickling_onion = CropGrowingMethod.objects.filter(crop=self.onion)

    def create_plan(self, **values) -> dict:
        payload = {
            'crop': self.onion.pk, 'bed': self.bed.pk, 'planting_date': '2026-03-10',
            'area_usage_sqm': 1, 'season': self.season.pk, **values,
        }
        response = self.client.post(PLANS_URL, payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return response.data

    def findings(self, plan_id: int) -> list[tuple[str, str]]:
        data = self.client.get(f'{PLANS_URL}{plan_id}/').data
        return [(finding['kind'], finding['date']) for finding in data['timing_window_findings']]


class GrowingMethodCropApiTest(GrowingMethodTestCase):
    def test_methods_are_stored_in_si_units_and_read_in_centimeters(self):
        self.assertEqual(
            [(method.name, method.position, method.row_spacing_m, method.distance_within_row_m)
             for method in (self.seed_onion, self.pickling_onion)],
            [('Seed onion', 0, 0.25, 0.05), ('Pickling onion', 1, 0.15, None)],
        )
        data = self.client.get(f'{CROPS_URL}{self.onion.pk}/').data
        seed = data['growing_methods'][0]
        self.assertEqual(seed['id'], self.seed_onion.pk)
        self.assertEqual((seed['row_spacing_cm'], seed['distance_within_row_cm']), (25, 5))
        self.assertEqual([window['start_month'] for window in seed['timing_windows']], [3])
        # Method windows never become crop windows.
        self.assertEqual(
            [window['start_month'] for window in data['timing_windows']], [5],
        )
        self.assertEqual(
            [(item['name'], item['inherited']) for item in data['effective_growing_methods']],
            [('Seed onion', False), ('Pickling onion', False)],
        )
        # The sowing months cover the crop's and every method's windows.
        self.assertEqual(data['sowing_months'], [3, 4, 5, 6])

    def test_a_stale_window_of_another_kind_does_not_move_the_sowing_months(self):
        # Written past the serializer, as an older version could have left it.
        CropTimingWindow.objects.create(
            crop=self.onion, method=self.pickling_onion, kind='pre_cultivation', unit='decade',
            start_month=9, start_decade=1, end_month=10, end_decade=3,
        )
        data = self.client.get(f'{CROPS_URL}{self.onion.pk}/').data
        self.assertEqual(data['sowing_months'], [3, 4, 5, 6])
        self.assertEqual(data['sowing_months_by_environment']['open_field'], [3, 4, 5, 6])

    def test_a_crop_without_methods_reads_empty_lists(self):
        data = self.client.get(f'{CROPS_URL}{self.crop.pk}/').data
        self.assertEqual((data['growing_methods'], data['effective_growing_methods']), ([], []))

    def test_a_write_updates_methods_in_place_and_omitting_them_keeps_them(self):
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'notes': 'Changed'}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(CropGrowingMethod.objects.filter(crop=self.onion).count(), 2)

        response = self.client.patch(f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': [
            method_item('Pickling onion', id=self.pickling_onion.pk, growth_duration_days=70),
        ]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        method = CropGrowingMethod.objects.get(crop=self.onion)
        self.assertEqual((method.pk, method.growth_duration_days), (self.pickling_onion.pk, 70))
        self.assertFalse(CropTimingWindow.objects.filter(method__isnull=False).exists())

    def test_invalid_method_lists_are_rejected(self):
        cases = {
            'duplicate name': [method_item('Seed onion'), method_item(' seed ONION ')],
            # Inner spaces count like the crop form counts them.
            'duplicate name with inner spaces': [
                method_item('Seed  onion'), method_item('seed onion'),
            ],
            'foreign id': [method_item('Other', id=self.seed_onion.pk + 1000)],
        }
        for label, methods in cases.items():
            with self.subTest(label):
                response = self.client.patch(
                    f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': methods}, format='json',
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('growing_methods', response.data)
        response = self.client.patch(f'{CROPS_URL}{self.onion.pk}/', {
            'growing_methods': [method_item('Bad', cultivation_type='direct_sowing')],
            'cultivation_types': ['pre_cultivation'],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        # Dropping a cultivation type a stored method uses is refused, too.
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'cultivation_types': ['pre_cultivation']},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': [{'name': 'No type'}]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_cultivation_type_change_drops_what_the_new_type_does_not_use(self):
        response = self.client.patch(f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': [
            {**method_item(
                'Seed onion', cultivation_type='pre_cultivation', propagation_duration_days=30,
                timing_windows=[
                    decade_window('direct_sowing', 3, 4), decade_window('planting', 4, 5),
                    decade_window('harvest', 8, 9),
                ],
            ), 'id': self.seed_onion.pk},
            method_item(
                'Pickling onion', propagation_duration_days=20,
                timing_windows=[
                    decade_window('pre_cultivation', 2, 3), decade_window('direct_sowing', 4, 5),
                ],
            ),
        ]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        stored = {
            method.name: (
                method.propagation_duration_days,
                sorted(window.kind for window in method.timing_windows.all()),
            )
            for method in CropGrowingMethod.objects.filter(crop=self.onion)
        }
        self.assertEqual(stored, {
            'Seed onion': (30, ['harvest', 'planting']),
            'Pickling onion': (None, ['direct_sowing']),
        })

    def test_a_method_id_can_be_listed_only_once(self):
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/',
            {'growing_methods': [
                {**method_item('One'), 'id': self.seed_onion.pk},
                {**method_item('Two'), 'id': self.seed_onion.pk},
            ]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['growing_methods'][0].code, 'growing_method_id_duplicate')

    def test_a_variety_offers_the_methods_of_its_general_crop_and_has_none_of_its_own(self):
        sorte = Crop.objects.create(
            project=self.project, name='Onion', variety='Stuttgarter', crop_species=self.species,
        )
        data = self.client.get(f'{CROPS_URL}{sorte.pk}/').data
        self.assertEqual(data['growing_methods'], [])
        self.assertEqual(
            [(item['id'], item['inherited']) for item in data['effective_growing_methods']],
            [(self.seed_onion.pk, True), (self.pickling_onion.pk, True)],
        )
        response = self.client.patch(
            f'{CROPS_URL}{sorte.pk}/', {'growing_methods': [method_item('Own')]}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['growing_methods'][0].code, 'growing_methods_on_variety')


class GrowingMethodPlanningTest(GrowingMethodTestCase):
    def test_values_resolve_plan_then_method_then_variety_then_general_crop(self):
        sorte = Crop.objects.create(
            project=self.project, name='Onion', variety='Stuttgarter', crop_species=self.species,
            growth_duration_days=110, row_spacing_m=0.35,
        )
        plan = PlantingPlan(
            project=self.project, crop=sorte, growing_method=self.pickling_onion,
            planting_date=date(2026, 4, 1),
        )
        # Method value, then the Sorte's, then the Kultur's.
        self.assertEqual(resolve_plan_crop_field(plan, 'growth_duration_days'), 80)
        self.assertEqual(resolve_plan_crop_field(plan, 'row_spacing_m'), 0.15)
        self.assertEqual(resolve_plan_crop_field(plan, 'distance_within_row_m'), 0.1)
        plan.growing_method = None
        self.assertEqual(resolve_plan_crop_field(plan, 'growth_duration_days'), 110)
        self.assertEqual(resolve_plan_crop_field(plan, 'row_spacing_m'), 0.35)
        # Seed rate never comes from a method.
        plan.growing_method = self.seed_onion
        self.assertEqual(resolve_plan_crop_field(plan, 'harvest_duration_days'), 10)
        # The plan's own spacing comes first in the row layout.
        plan.row_spacing_m = 0.4
        from farm.services.plant_count import effective_row_spacing_m
        self.assertEqual(float(effective_row_spacing_m(plan)), 0.4)

    def test_the_method_drives_the_harvest_date_and_a_change_keeps_explicit_dates(self):
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        self.assertEqual(plan['cultivation_type'], 'direct_sowing')
        planting = date(2026, 3, 10)
        self.assertEqual(str(plan['harvest_date']), str(planting + timedelta(days=140)))

        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'growing_method': self.pickling_onion.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(str(response.data['harvest_date']), str(planting + timedelta(days=80)))

        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'planned_harvest_start_date': '2026-06-01'},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'growing_method': None}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(str(response.data['harvest_date']), '2026-06-01')
        self.assertEqual(
            str(response.data['harvest_end_date']),
            str(date(2026, 6, 1) + timedelta(days=10)),
        )

    def test_timing_hints_check_only_the_chosen_methods_windows(self):
        seed = self.create_plan(growing_method=self.seed_onion.pk, planting_date='2026-03-10')
        pickling = self.create_plan(
            growing_method=self.pickling_onion.pk, planting_date='2026-03-10',
        )
        without = self.create_plan(planting_date='2026-03-10', cultivation_type='direct_sowing')
        self.assertEqual(self.findings(seed['id']), [])
        self.assertEqual(self.findings(pickling['id']), [('direct_sowing', '2026-03-10')])
        self.assertEqual(self.findings(without['id']), [('direct_sowing', '2026-03-10')])

    def test_live_check_takes_the_method(self):
        query = {'crop_id': self.onion.pk, 'planting_date': '2026-03-10'}
        response = self.client.get(CHECK_URL, {**query, 'growing_method_id': self.seed_onion.pk})
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['timing_window_findings'], [])
        response = self.client.get(
            CHECK_URL, {**query, 'growing_method_id': self.pickling_onion.pk},
        )
        self.assertEqual(len(response.data['timing_window_findings']), 1)
        other = CropGrowingMethod.objects.create(
            crop=self.crop, name='Other', cultivation_type='direct_sowing',
        )
        response = self.client.get(CHECK_URL, {**query, 'growing_method_id': other.pk})
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_the_live_area_and_rotation_checks_derive_the_period_from_the_method(self):
        url = f'{PLANS_URL}remaining-area/'
        query = {'bed_id': self.bed.pk, 'crop_id': self.onion.pk, 'start_date': '2026-03-10'}

        def period(**params) -> tuple[str, str]:
            response = self.client.get(url, {**query, **params})
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            return response.data['harvest_start_date'], response.data['end_date']

        self.assertEqual(period(), ('2026-06-18', '2026-06-28'))
        self.assertEqual(
            period(growing_method_id=self.pickling_onion.pk), ('2026-05-29', '2026-06-08'),
        )
        # An edited plan keeps its own method unless the request names another or none.
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        self.assertEqual(period(exclude_plan_id=plan['id']), ('2026-07-28', '2026-08-07'))
        self.assertEqual(
            period(exclude_plan_id=plan['id'], growing_method_id=''), ('2026-06-18', '2026-06-28'),
        )
        # A method the crop does not offer is ignored, as on a saved plan.
        other = CropGrowingMethod.objects.create(
            crop=self.crop, name='Other', cultivation_type='direct_sowing', growth_duration_days=5,
        )
        self.assertEqual(period(growing_method_id=other.pk), ('2026-06-18', '2026-06-28'))
        response = self.client.get(f'{PLANS_URL}rotation-check/', {
            'crop_id': self.onion.pk, 'bed_id': self.bed.pk, 'planting_date': '2026-03-10',
            'growing_method_id': 'x',
        })
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.get(f'{PLANS_URL}rotation-check/', {
            'crop_id': self.onion.pk, 'bed_id': self.bed.pk, 'planting_date': '2026-03-10',
            'growing_method_id': self.pickling_onion.pk,
        })
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_a_plan_accepts_only_methods_its_crop_offers(self):
        sorte = Crop.objects.create(
            project=self.project, name='Onion', variety='Stuttgarter', crop_species=self.species,
        )
        plan = self.create_plan(crop=sorte.pk, growing_method=self.seed_onion.pk)
        self.assertEqual(plan['growing_method'], self.seed_onion.pk)
        self.assertEqual(plan['growing_method_name'], 'Seed onion')
        self.assertEqual(str(plan['harvest_date']), str(date(2026, 3, 10) + timedelta(days=140)))

        other = CropGrowingMethod.objects.create(
            crop=self.crop, name='Other', cultivation_type='direct_sowing',
        )
        response = self.client.post(PLANS_URL, {
            'crop': self.onion.pk, 'bed': self.bed.pk, 'planting_date': '2026-03-10',
            'area_usage_sqm': 1, 'season': self.season.pk, 'growing_method': other.pk,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['growing_method'][0].code, 'growing_method_not_offered')

        foreign_project = Project.objects.create(name='Foreign', slug='foreign')
        foreign_crop = Crop.objects.create(project=foreign_project, name='Foreign onion')
        foreign = CropGrowingMethod.objects.create(
            crop=foreign_crop, name='Foreign', cultivation_type='direct_sowing',
        )
        response = self.client.post(PLANS_URL, {
            'crop': self.onion.pk, 'bed': self.bed.pk, 'planting_date': '2026-03-10',
            'area_usage_sqm': 1, 'season': self.season.pk, 'growing_method': foreign.pk,
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['growing_method'][0].code, 'does_not_exist')

    def test_cultivation_type_follows_the_last_change(self):
        transplanted = CropGrowingMethod.objects.create(
            crop=self.onion, name='Transplanted', cultivation_type='pre_cultivation', position=2,
        )
        response = self.client.post(PLANS_URL, {
            'crop': self.onion.pk, 'bed': self.bed.pk, 'planting_date': '2026-03-10',
            'area_usage_sqm': 1, 'season': self.season.pk, 'growing_method': self.seed_onion.pk,
            'cultivation_type': 'pre_cultivation',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            response.data['cultivation_type'][0].code, 'growing_method_cultivation_type_mismatch',
        )
        plan = self.create_plan(
            growing_method=transplanted.pk, cultivation_type='purchased_transplant',
        )
        self.assertEqual(plan['cultivation_type'], 'purchased_transplant')
        self.assertEqual(plan['growing_method'], transplanted.pk)

        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'cultivation_type': 'direct_sowing'}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIsNone(response.data['growing_method'])

        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'growing_method': self.seed_onion.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        response = self.client.patch(
            f"{PLANS_URL}{plan['id']}/", {'crop': self.crop.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIsNone(response.data['growing_method'])

    def test_removing_or_changing_a_method_recalculates_its_plans(self):
        seed = self.create_plan(growing_method=self.seed_onion.pk)
        pickling = self.create_plan(growing_method=self.pickling_onion.pk)
        planting = date(2026, 3, 10)
        response = self.client.patch(f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': [
            method_item('Seed onion', id=self.seed_onion.pk, growth_duration_days=150),
        ]}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        seed_plan = PlantingPlan.objects.get(pk=seed['id'])
        pickling_plan = PlantingPlan.objects.get(pk=pickling['id'])
        self.assertEqual(seed_plan.harvest_date, planting + timedelta(days=150))
        self.assertIsNone(pickling_plan.growing_method_id)
        self.assertEqual(pickling_plan.harvest_date, planting + timedelta(days=100))


class GrowingMethodPlantCountTest(GrowingMethodTestCase):
    """Area plans count plants with the method's spacing (1 m² at 25 × 5 cm = 80, not 33)."""

    def test_plant_count_and_seed_demand_of_an_area_plan_use_the_method_spacing(self):
        Crop.objects.filter(pk=self.onion.pk).update(
            seed_rate_direct_value=2, seed_rate_direct_unit='seeds_per_plant',
        )
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        self.assertEqual(self.client.get(f"{PLANS_URL}{plan['id']}/").data['plants_count'], 80)
        without = self.create_plan(cultivation_type='direct_sowing')
        self.assertEqual(self.client.get(f"{PLANS_URL}{without['id']}/").data['plants_count'], 33)

        stored = PlantingPlan.objects.select_related('crop', 'growing_method').get(pk=plan['id'])
        self.assertEqual(compute_plan_requirement(stored).value, Decimal(160))

    def test_young_plant_demand_counts_with_the_method_spacing(self):
        transplanted = CropGrowingMethod.objects.create(
            crop=self.onion, name='Transplanted', cultivation_type='pre_cultivation',
            row_spacing_m=0.2, distance_within_row_m=0.1, position=2,
        )
        self.create_plan(growing_method=transplanted.pk, cultivation_type='purchased_transplant')
        rows = self.client.get('/openfarmplanner/api/young-plant-demand/').data['results']
        self.assertEqual([plan['plant_count'] for row in rows for plan in row['plans']], [50])

    def test_an_area_entered_as_plants_uses_the_method_spacing(self):
        plan = self.create_plan(
            growing_method=self.seed_onion.pk, area_usage_sqm=None,
            area_input_value=40, area_input_unit='PLANTS',
        )
        self.assertEqual(Decimal(str(plan['area_usage_sqm'])), Decimal('0.50'))

    def test_the_recommended_layout_spacing_is_the_methods(self):
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        data = self.client.get(f"{PLANS_URL}{plan['id']}/").data
        self.assertEqual(data['layout_recommended_spacing'], {'in_row_m': 0.05, 'row_m': 0.25})


class GrowingMethodConsumerTest(GrowingMethodTestCase):
    """Each consumer of the resolver takes the method's value, not the crop's."""

    def setUp(self):
        super().setUp()
        Crop.objects.filter(pk=self.onion.pk).update(
            propagation_duration_days=30, germination_days_max=45,
            seed_rate_direct_value=1, seed_rate_direct_unit='seeds_per_lfm',
        )
        self.onion.refresh_from_db()
        self.transplanted = CropGrowingMethod.objects.create(
            crop=self.onion, name='Transplanted', cultivation_type='pre_cultivation',
            propagation_duration_days=60, position=2,
        )
        for kind, month in (('pre_cultivation', 2), ('harvest', 9)):
            CropTimingWindow.objects.create(
                crop=self.onion, method=self.transplanted, kind=kind, unit='decade',
                start_month=month, start_decade=1, end_month=month, end_decade=3,
            )

    def transplanted_plan(self, **values) -> PlantingPlan:
        return PlantingPlan(
            project=self.project, crop=self.onion, growing_method=self.transplanted,
            cultivation_type='pre_cultivation', planting_date=date(2026, 3, 10),
            **values,
        )

    def test_the_nursery_sowing_hint_counts_back_the_methods_propagation(self):
        plan = self.create_plan(
            growing_method=self.transplanted.pk, cultivation_type='pre_cultivation',
        )
        # 60 days before 10 March, outside the method's February window
        # (the crop's 30 days would land inside it).
        self.assertEqual(self.findings(plan['id']), [('pre_cultivation', '2026-01-09')])

    def test_the_germination_check_compares_the_methods_propagation(self):
        plan = self.create_plan(
            growing_method=self.transplanted.pk, cultivation_type='pre_cultivation',
        )
        # 60 days are not shorter than the 45 germination days; the crop's 30 are.
        data = self.client.get(f"{PLANS_URL}{plan['id']}/").data
        self.assertEqual(data['germination_findings'], [])

    def test_task_event_dates_count_back_the_methods_propagation(self):
        index = build_general_crop_index(self.project.pk)
        events = plan_event_dates(self.transplanted_plan(), index)
        self.assertEqual(events['propagation_start'], date(2026, 1, 9))

    def test_the_yield_comparison_reads_the_methods_timing(self):
        index = build_general_crop_index(self.project.pk)
        timing = _plan_timing(self.transplanted_plan(), index)
        self.assertEqual(timing['crop_propagation_duration_days'], 60)
        plan = self.create_plan(
            growing_method=self.transplanted.pk, cultivation_type='pre_cultivation',
        )
        stored = PlantingPlan.objects.select_related('crop__project').get(pk=plan['id'])
        activity = _activity_dates(stored, original=True, crop_index=index, language_code='en')
        self.assertEqual(activity['crop_propagation_duration_days'], 60)

    def test_seed_demand_per_row_metre_uses_the_methods_row_spacing(self):
        plan = PlantingPlan(
            project=self.project, crop=self.onion, growing_method=self.seed_onion,
            cultivation_type='direct_sowing', area_usage_sqm=1,
        )
        # 1 m² at 25 cm between rows is 4 row metres (the crop's 30 cm: 3.33).
        self.assertEqual(compute_plan_requirement(plan).value, Decimal(4))

    def test_a_perennial_plan_ignores_the_methods_harvest_windows(self):
        checker = TimingWindowChecker(self.project.pk)
        annual = self.transplanted_plan()
        perennial = self.transplanted_plan(planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL)
        self.assertIn('harvest', [window.kind for window in checker.plan_windows(annual)])
        self.assertNotIn('harvest', [window.kind for window in checker.plan_windows(perennial)])

    def test_a_method_the_plans_crop_does_not_offer_supplies_no_values(self):
        leek = Crop.objects.create(
            project=self.project, name='Leek', growth_duration_days=120,
            cultivation_types=['direct_sowing'],
        )
        plan = PlantingPlan(project=self.project, crop=leek, growing_method=self.seed_onion)
        self.assertIsNone(plan_growing_method(plan))
        self.assertEqual(resolve_plan_crop_field(plan, 'growth_duration_days'), 120)


class GrowingMethodOfferTest(GrowingMethodTestCase):
    """A plan never keeps or reports a method its current crop does not offer."""

    def setUp(self):
        super().setUp()
        self.sorte = Crop.objects.create(
            project=self.project, name='Onion', variety='Stuttgarter', crop_species=self.species,
        )
        self.plan = self.create_plan(crop=self.sorte.pk, growing_method=self.seed_onion.pk)

    def method_of(self, plan_id: int) -> tuple[int | None, int | None]:
        stored = PlantingPlan.objects.get(pk=plan_id).growing_method_id
        return stored, self.client.get(f'{PLANS_URL}{plan_id}/').data['growing_method']

    def test_deleting_the_kultur_clears_the_sorte_plans_method_and_restoring_returns_it(self):
        # The history guard fails these requests if the method change has no revision.
        response = self.client.delete(f'{CROPS_URL}{self.onion.pk}/')
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.method_of(self.plan['id']), (None, None))
        cleared = EntityRevision.objects.filter(
            entity_type='planting_plan', object_id=self.plan['id'],
        ).latest('id')
        self.assertIn('growing_method_id', cleared.changed_fields)

        response = self.client.post(f'{CROPS_URL}{self.onion.pk}/undelete/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            self.method_of(self.plan['id']), (self.seed_onion.pk, self.seed_onion.pk),
        )

    def test_a_plan_the_user_changed_since_keeps_its_choice_when_the_kultur_returns(self):
        self.client.delete(f'{CROPS_URL}{self.onion.pk}/')
        response = self.client.patch(
            f"{PLANS_URL}{self.plan['id']}/", {'notes': 'checked'}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.client.post(f'{CROPS_URL}{self.onion.pk}/undelete/')
        self.assertEqual(self.method_of(self.plan['id']), (None, None))

    def test_moving_the_sorte_to_another_species_clears_the_method(self):
        other = CropSpecies.objects.create(name='Allium fistulosum')
        Crop.objects.create(project=self.project, name='Bunching onion', crop_species=other)
        response = self.client.patch(
            f'{CROPS_URL}{self.sorte.pk}/', {'crop_species': other.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self.method_of(self.plan['id']), (None, None))

    def add_cleared_plans(self, crop: Crop, count: int) -> None:
        """Plans of ``crop`` that lost a removed method (each with a clearing revision)."""
        response = self.client.patch(
            f'{CROPS_URL}{crop.pk}/', {'growing_methods': [method_item('Temporary')]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        method = CropGrowingMethod.objects.get(crop=crop)
        for _ in range(count):
            self.create_plan(crop=crop.pk, growing_method=method.pk)
        self.client.patch(f'{CROPS_URL}{crop.pk}/', {'growing_methods': []}, format='json')

    def test_reconciling_costs_the_same_however_many_other_plans_were_cleared(self):
        leek = Crop.objects.create(
            project=self.project, name='Leek', cultivation_types=['direct_sowing'],
            crop_species=CropSpecies.objects.create(name='Allium porrum'),
        )
        for count in (2, 5):
            self.add_cleared_plans(leek, count)
            # The general-Kultur index, the relink candidates (each with its
            # latest revision picked in SQL) and the plans to clear.
            with self.assertNumQueries(3):
                reconcile_offered_growing_methods(self.project.pk, {self.onion.pk})
        self.assertFalse(PlantingPlan.objects.filter(crop=leek, growing_method__isnull=False))

    def test_a_kultur_moving_alone_keeps_the_methods_of_its_sorten_plans(self):
        # Changing a general crop's species keeps its varieties below it (#3387).
        self.onion.crop_species = CropSpecies.objects.create(name='Allium fistulosum')
        self.onion.save()
        self.assertEqual(
            self.method_of(self.plan['id']), (self.seed_onion.pk, self.seed_onion.pk),
        )
        # Moving the Sorte to another general crop clears the method, and back relinks it.
        other_general = Crop.objects.create(
            project=self.project, name='Bunching onion', crop_species=self.onion.crop_species,
        )
        self.sorte.general_crop = other_general
        self.sorte.save()
        self.assertEqual(self.method_of(self.plan['id']), (None, None))
        self.sorte.general_crop = self.onion
        self.sorte.save()
        self.assertEqual(
            self.method_of(self.plan['id']), (self.seed_onion.pk, self.seed_onion.pk),
        )

    def test_the_crop_group_species_sync_keeps_the_sorten_plans_linked(self):
        previous = self.onion.crop_species_id
        self.onion.crop_species = CropSpecies.objects.create(name='Allium fistulosum')
        self.onion.save()
        sync_crop_species_across_crop_group(self.onion, previous_species_id=previous)
        self.sorte.refresh_from_db()
        self.assertEqual(self.sorte.crop_species_id, self.onion.crop_species_id)
        self.assertEqual(
            self.method_of(self.plan['id']), (self.seed_onion.pk, self.seed_onion.pk),
        )

    def test_a_cleared_plan_is_not_relinked_to_a_method_that_no_longer_fits_it(self):
        other = CropSpecies.objects.create(name='Allium fistulosum')
        Crop.objects.create(project=self.project, name='Bunching onion', crop_species=other)
        self.client.patch(f'{CROPS_URL}{self.sorte.pk}/', {'crop_species': other.pk}, format='json')
        methods = self.client.get(f'{CROPS_URL}{self.onion.pk}/').data['growing_methods']
        methods[0]['cultivation_type'] = 'pre_cultivation'
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': methods}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.client.patch(
            f'{CROPS_URL}{self.sorte.pk}/', {'crop_species': self.species.pk}, format='json',
        )
        # The direct-sown plan does not take the now transplanting method back.
        self.assertEqual(self.method_of(self.plan['id']), (None, None))

    def test_a_method_the_crop_does_not_offer_reads_as_null(self):
        # A write that bypasses the crop's save (no reconcile) still never reports it.
        Crop.objects.filter(pk=self.sorte.pk).update(general_crop=None, crop_species=None)
        self.assertEqual(self.method_of(self.plan['id']), (self.seed_onion.pk, None))


class GrowingMethodHistoryTest(GrowingMethodTestCase):
    def test_crop_history_records_and_restores_the_methods(self):
        history = self.client.get(f'{CROPS_URL}{self.onion.pk}/history/').json()
        self.assertIn('growing_methods', [change['field'] for change in history[0]['changes']])
        version = history[0]['history_id']
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': []}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertFalse(CropGrowingMethod.objects.filter(crop=self.onion).exists())

        response = self.client.post(
            f'{CROPS_URL}{self.onion.pk}/restore/', {'history_id': version}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        restored = list(CropGrowingMethod.objects.filter(crop=self.onion))
        self.assertEqual(
            [(method.pk, method.name, method.growth_duration_days) for method in restored],
            [(self.seed_onion.pk, 'Seed onion', 140),
             (self.pickling_onion.pk, 'Pickling onion', 80)],
        )
        self.assertEqual(
            list(CropTimingWindow.objects.filter(method=self.seed_onion).values_list(
                'start_month', flat=True,
            )),
            [3],
        )

    def test_removing_a_method_records_the_plans_and_a_crop_restore_relinks_them(self):
        """Explicit dates keep the plan's dates, so only the cleared method needs the revision."""
        plan = self.create_plan(
            growing_method=self.seed_onion.pk,
            planned_harvest_start_date='2026-07-01', planned_harvest_end_date='2026-07-20',
        )
        other = self.create_plan(growing_method=self.pickling_onion.pk)
        version = self.client.get(f'{CROPS_URL}{self.onion.pk}/history/').json()[0]['history_id']

        # The history guard fails this request if the cleared links have no revision.
        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': []}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        revision = EntityRevision.objects.filter(
            entity_type='planting_plan', object_id=plan['id'],
        ).latest('id')
        self.assertIn('growing_method_id', revision.changed_fields)
        self.assertIsNone(revision.snapshot['growing_method_id'])
        # The other plan picks a method again before the restore: it stays as chosen.
        PlantingPlan.objects.filter(pk=other['id']).update(growing_method=None)

        response = self.client.post(
            f'{CROPS_URL}{self.onion.pk}/restore/', {'history_id': version}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        restored = PlantingPlan.objects.get(pk=plan['id'])
        self.assertEqual(restored.growing_method_id, self.seed_onion.pk)
        self.assertEqual(
            (restored.harvest_date, restored.harvest_end_date),
            (date(2026, 7, 1), date(2026, 7, 20)),
        )
        relinked = EntityRevision.objects.filter(
            entity_type='planting_plan', object_id=plan['id'],
        ).latest('id')
        self.assertEqual(relinked.snapshot['growing_method_id'], self.seed_onion.pk)

    def test_project_restore_brings_back_methods_and_plan_references(self):
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        before = load_growing_method_snapshots([self.onion.pk])
        record_project_checkpoint(self.project, capture_project_state(self.project))
        version = EntityRevision.objects.filter(project=self.project).latest('pk')

        response = self.client.patch(
            f'{CROPS_URL}{self.onion.pk}/', {'growing_methods': []}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIsNone(PlantingPlan.objects.get(pk=plan['id']).growing_method_id)
        record_project_checkpoint(self.project, capture_project_state(self.project))

        response = self.client.post(
            '/api/history/project/restore/', {'history_id': version.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(load_growing_method_snapshots([self.onion.pk]), before)
        restored = PlantingPlan.objects.get(pk=plan['id'])
        self.assertEqual(restored.growing_method_id, self.seed_onion.pk)
        self.assertEqual(restored.harvest_date, date(2026, 3, 10) + timedelta(days=140))

    def test_a_snapshot_without_methods_keeps_the_current_ones(self):
        snapshot = load_growing_method_snapshots([self.onion.pk])[self.onion.pk]
        result = replace_crop_growing_methods(self.onion, snapshot)
        self.assertEqual(result.snapshot, snapshot)
        self.assertEqual(result.affected_plan_ids, set())


class GrowingMethodExportTest(GrowingMethodTestCase):
    def test_project_export_carries_methods_their_windows_and_plan_choices(self):
        plan = self.create_plan(growing_method=self.seed_onion.pk)
        domains = self.client.get('/openfarmplanner/api/project-tabular-export/').data['domains']

        def records(key):
            columns = [column['key'] for column in domains[key]['columns']]
            return [dict(zip(columns, row, strict=True)) for row in domains[key]['rows']]

        methods = records('growing_method')
        self.assertEqual(
            [(row['id'], row['crop_id'], row['name'], row['row_spacing_m']) for row in methods],
            [(str(self.seed_onion.pk), str(self.onion.pk), 'Seed onion', 0.25),
             (str(self.pickling_onion.pk), str(self.onion.pk), 'Pickling onion', 0.15)],
        )
        method_windows = [row for row in records('timing_window') if row['method_id']]
        self.assertEqual(len(method_windows), 2)
        plans = {row['id']: row for row in records('planting_plan')}
        self.assertEqual(plans[str(plan['id'])]['growing_method_id'], str(self.seed_onion.pk))


class GrowingMethodPlanImportTest(GrowingMethodTestCase):
    """The planting-plan spreadsheet import matches a method by name (#2912)."""

    URL = '/openfarmplanner/api/planting-plan-imports/'

    def setUp(self):
        super().setUp()
        # An imported plan that is already over is a record without a calculated harvest.
        today = patch('farm.services.planting_plan_import.matching.timezone.localdate',
                      return_value=date(2027, 3, 1))
        today.start()
        self.addCleanup(today.stop)
        Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )

    def row(self, **values) -> dict:
        return {
            'season': '2027', 'bed_id': self.bed.pk, 'crop_id': self.onion.pk,
            'planned_planting_date': '2027-03-10', 'area_usage_sqm': 1, **values,
        }

    def post(self, step: str, rows: list[dict]):
        return self.client.post(
            f'{self.URL}{step}/', {'plans': rows, 'source_project_id': self.project.pk},
            format='json',
        )

    def preview_items(self, *rows) -> list[dict]:
        response = self.post('preview', list(rows))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['items']

    def test_a_named_method_sets_the_type_and_dates_and_is_stored(self):
        item, = self.preview_items(self.row(growing_method='  pickling ONION '))
        self.assertEqual(item['status'], 'create', item)
        self.assertEqual(
            (item['growing_method'], item['cultivation_type']), ('Pickling onion', 'direct_sowing'),
        )
        response = self.post('apply', [self.row(growing_method='Pickling onion')])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        plan = PlantingPlan.objects.get(project=self.project)
        self.assertEqual(plan.growing_method_id, self.pickling_onion.pk)
        # The calculated harvest uses the method's 80 days and the crop's 10.
        self.assertEqual(
            (plan.harvest_date, plan.harvest_end_date, plan.harvest_date_is_explicit),
            (date(2027, 5, 29), date(2027, 6, 8), False),
        )

    def test_an_unknown_method_or_a_mismatching_type_is_a_row_error(self):
        unknown, mismatch, without = self.preview_items(
            self.row(growing_method='Winter onion'),
            self.row(growing_method='Seed onion', cultivation_type='pre_cultivation'),
            self.row(),
        )
        self.assertEqual([issue['code'] for issue in unknown['errors']], ['unknown_growing_method'])
        self.assertEqual(
            [issue['code'] for issue in mismatch['errors']],
            ['growing_method_cultivation_type_mismatch'],
        )
        self.assertEqual((without['status'], without['growing_method']), ('create', None))


class GrowingMethodCropImportTest(GrowingMethodTestCase):
    """The crops page's spreadsheet and JSON import adds and updates methods by name."""

    def preview(self, rows):
        return self.client.post(f'{CROPS_URL}import/preview/', rows, format='json')

    def apply(self, rows):
        return self.client.post(
            f'{CROPS_URL}import/apply/', {'items': rows, 'confirm_updates': True}, format='json',
        )

    def methods(self, crop: Crop) -> list[tuple]:
        return [
            (
                method.name, method.cultivation_type,
                method.growth_duration_days, method.row_spacing_m,
                sorted((window.kind, window.start_month) for window in method.timing_windows.all()),
            )
            for method in CropGrowingMethod.objects.filter(crop=crop)
        ]

    def test_a_reimported_export_changes_nothing(self):
        exported = self.client.get(f'{CROPS_URL}{self.onion.pk}/').data['growing_methods']
        row = {'name': 'Onion', 'growing_methods': [
            {key: value for key, value in method.items() if key != 'id'} for method in exported
        ]}
        result = self.preview([row]).data['results'][0]
        self.assertEqual(result['status'], 'update_candidate')
        self.assertEqual(result['diff'], [])
        self.assertEqual(self.apply([row]).data['skipped_count'], 1)
        self.assertEqual(
            list(CropGrowingMethod.objects.filter(crop=self.onion).values_list('pk', flat=True)),
            [self.seed_onion.pk, self.pickling_onion.pk],
        )

    def test_rows_update_by_name_add_new_methods_and_keep_unnamed_ones(self):
        plan = self.create_plan(growing_method=self.pickling_onion.pk)
        row = {'name': 'Onion', 'growing_methods': [
            {'id': 999999, 'name': ' pickling ONION ', 'growth_duration_days': 70,
             'direct_sowing_windows': 'Anfang Februar bis Ende März'},
            {'name': 'Winter onion', 'cultivation_type': 'direct_sowing',
             'growth_duration_days': 270, 'harvest_windows': 'Juni bis Juli'},
        ]}
        preview = self.preview([dict(row)]).data['results'][0]
        self.assertEqual(preview['diff'], [{
            'field': 'growing_methods',
            'current': ['Seed onion', 'Pickling onion'],
            'new': ['Seed onion', 'pickling ONION', 'Winter onion'],
        }])
        response = self.apply([row])
        self.assertEqual(response.data['updated_count'], 1, response.data)
        self.assertEqual(self.methods(self.onion), [
            ('Seed onion', 'direct_sowing', 140, 0.25, [('direct_sowing', 3)]),
            # Updated in place: the file's name, its duration, the windows of
            # the kind it gives; the spacing it leaves out stays.
            ('pickling ONION', 'direct_sowing', 70, 0.15, [('direct_sowing', 2)]),
            ('Winter onion', 'direct_sowing', 270, None, [('harvest', 6)]),
        ])
        self.assertEqual(
            PlantingPlan.objects.get(pk=plan['id']).growing_method_id, self.pickling_onion.pk,
        )

    def test_a_new_crop_gets_the_methods_of_its_row(self):
        response = self.apply([{
            'name': 'Leek', 'cultivation_types': ['pre_cultivation'],
            'growing_methods': [{
                'name': 'Winter leek', 'cultivation_type': 'pre_cultivation',
                'row_spacing_cm': 40, 'planting_windows': 'KW 26 bis 30',
            }],
        }])
        self.assertEqual(response.data['created_count'], 1, response.data)
        leek = Crop.objects.get(name='Leek')
        self.assertEqual(self.methods(leek), [
            ('Winter leek', 'pre_cultivation', None, 0.4, [('planting', None)]),
        ])

    def test_a_rejected_method_window_cell_is_reported_under_its_method(self):
        rows = [{'name': 'Onion', 'growing_methods': [
            {'name': 'Seed onion', 'harvest_windows': 'nach dem Laubfall'},
        ]}]
        issue = self.preview(rows).data['results'][0]['timing_window_issues'][0]
        self.assertEqual(
            (issue['field'], issue['method'], issue['value']),
            ('growing_methods.0.harvest_windows', 'Seed onion', 'nach dem Laubfall'),
        )

    def test_methods_on_a_linked_sorte_are_refused_by_the_crop_rules(self):
        Crop.objects.create(
            project=self.project, name='Onion', variety='Red', crop_species=self.species,
        )
        response = self.apply([{'name': 'Onion', 'variety': 'Red', 'growing_methods': [
            {'name': 'Own', 'cultivation_type': 'direct_sowing'},
        ]}])
        self.assertEqual(response.data['updated_count'], 0)
        self.assertEqual(
            response.data['errors'][0]['error']['growing_methods'][0].code,
            'growing_methods_on_variety',
        )

    def test_two_items_of_one_row_with_the_same_name_are_refused(self):
        for names in (('Seed onion', ' seed  ONION '), ('Brand new', 'brand NEW')):
            with self.subTest(names):
                rows = [{'name': 'Onion', 'growing_methods': [
                    {'name': names[0], 'growth_duration_days': 1},
                    {'name': names[1], 'growth_duration_days': 2},
                ]}]
                preview = self.preview(rows).data['results'][0]
                self.assertEqual(preview['error_code'], 'growing_method_name_duplicate')
                response = self.apply(rows)
                self.assertEqual(response.data['updated_count'], 0)
                self.assertEqual(
                    response.data['errors'][0]['error_code'], 'growing_method_name_duplicate',
                )
        self.assertEqual(
            [(name, days) for name, _, days, *_ in self.methods(self.onion)],
            [('Seed onion', 140), ('Pickling onion', 80)],
        )

    def test_an_imported_type_change_drops_the_windows_of_the_old_type(self):
        response = self.apply([{'name': 'Onion', 'growing_methods': [
            {'name': 'Seed onion', 'cultivation_type': 'pre_cultivation',
             'planting_windows': 'April bis Mai'},
        ]}])
        self.assertEqual(response.data['updated_count'], 1, response.data)
        self.assertEqual(self.methods(self.onion)[0], (
            'Seed onion', 'pre_cultivation', 140, 0.25, [('planting', 4)],
        ))

    def test_a_new_method_without_a_cultivation_type_gets_the_crops_default(self):
        self.onion.cultivation_types = ['pre_cultivation', 'direct_sowing']
        self.onion.cultivation_type = 'pre_cultivation'
        self.onion.save()
        rows = [{'name': 'Onion', 'growing_methods': [
            {'name': 'Seed onion', 'cultivation_type': None, 'growth_duration_days': 150},
            {'name': 'Sets', 'growth_duration_days': 90},
        ]}]
        response = self.apply(rows)
        self.assertEqual(response.data['updated_count'], 1, response.data)
        self.assertEqual(
            [(name, kind, days) for name, kind, days, *_ in self.methods(self.onion)],
            # An empty type keeps the stored one; a new method gets the crop default.
            [('Seed onion', 'direct_sowing', 150), ('Pickling onion', 'direct_sowing', 80),
             ('Sets', 'pre_cultivation', 90)],
        )
        leek = self.apply([{'name': 'Leek', 'cultivation_types': ['direct_sowing'],
                            'growing_methods': [{'name': 'Summer leek'}]}])
        self.assertEqual(leek.data['created_count'], 1, leek.data)
        self.assertEqual(
            CropGrowingMethod.objects.get(crop__name='Leek').cultivation_type, 'direct_sowing',
        )

    def test_a_new_method_gets_the_crops_default_even_when_it_is_not_listed_first(self):
        self.onion.cultivation_types = ['pre_cultivation', 'direct_sowing']
        self.onion.cultivation_type = 'direct_sowing'
        self.onion.save()
        response = self.apply([{'name': 'Onion', 'growing_methods': [{'name': 'Sets'}]}])
        self.assertEqual(response.data['updated_count'], 1, response.data)
        self.assertEqual(
            CropGrowingMethod.objects.get(crop=self.onion, name='Sets').cultivation_type,
            'direct_sowing',
        )
        leek = self.apply([{
            'name': 'Leek', 'cultivation_types': ['pre_cultivation', 'direct_sowing'],
            'cultivation_type': 'direct_sowing', 'growing_methods': [{'name': 'Summer leek'}],
        }])
        self.assertEqual(leek.data['created_count'], 1, leek.data)
        self.assertEqual(
            CropGrowingMethod.objects.get(crop__name='Leek').cultivation_type, 'direct_sowing',
        )

    def test_the_preview_loads_a_matched_crops_methods_once(self):
        rows = [{'name': 'Onion', 'growing_methods': [
            {'name': 'Seed onion', 'growth_duration_days': 1},
        ]}]
        with CaptureQueriesContext(connection) as queries:
            self.preview(rows)
        method_loads = [
            query for query in queries.captured_queries
            if 'FROM "farm_cropgrowingmethod" WHERE "farm_cropgrowingmethod"."crop_id"'
            in query['sql']
        ]
        self.assertEqual(len(method_loads), 1, [query['sql'] for query in method_loads])

    def test_a_row_without_methods_keeps_them(self):
        self.apply([{'name': 'Onion', 'notes': 'Changed', 'growing_methods': None}])
        self.assertEqual(len(self.methods(self.onion)), 2)
