"""US customary amounts survive storage; metric output stays as it was (#3231, docs/units.md)."""

from __future__ import annotations

import json
from datetime import date
from decimal import ROUND_DOWN, Decimal
from typing import Any

from django.test import SimpleTestCase
from rest_framework import serializers

from config import urls  # noqa: F401  (loads every serializer)
from farm.common.serializer_fields import MeasurementField
from farm.history.project_restore import capture_project_state
from farm.measurements import (
    area_from_sides,
    capacity_area,
    inch_spacing_area,
    is_area_notation,
    round_area,
    trim_measurement,
)
from farm.models import (
    Bed,
    Crop,
    HarvestAllocation,
    HarvestRecord,
    PlantingPlan,
    Project,
    Season,
)
from farm.models.measurement_fields import MeasurementDecimalField
from farm.planning.crop_layout_conversion import _part_positions
from farm.services.bed_capacity import SuccessionRule, planned_area_shortage
from farm.services.harvests import divide_by_plant_count
from farm.services.plant_count import compute_plan_plant_count
from farm.tests.api_base import ProjectApiTestCase

API = '/openfarmplanner/api'
FOOT = Decimal('0.3048')
INCH = Decimal('0.0254')
SQUARE_FOOT = Decimal('0.09290304')
POUND = Decimal('0.45359237')


class MeasurementNotationTest(SimpleTestCase):
    def test_metric_values_keep_their_places(self) -> None:
        for stored, places, text in (
            ('12.5000000000', 2, '12.50'), ('0E-10', 2, '0.00'), ('250.0000000000', 1, '250.0'),
            ('0.063500', 3, '0.0635'), ('23.2257600000', 1, '23.22576'),
        ):
            with self.subTest(stored=stored):
                self.assertEqual(f'{trim_measurement(Decimal(stored), places)}', text)

    def test_area_of_sides_in_feet_is_exact_and_metric_sides_round_as_before(self) -> None:
        self.assertEqual(area_from_sides(30.48, 0.762, 1), 250 * SQUARE_FOOT)
        self.assertEqual(area_from_sides(3.1242, 0.77724, 1), Decimal('2.4282532080'))
        for length, width in ((10, 0.75), (25.5, 1.23), (0.33, 0.33), (12.345, 1.2)):
            with self.subTest(length=length, width=width):
                self.assertEqual(
                    str(area_from_sides(length, width, 1)),
                    str(Decimal(str(length * width)).quantize(Decimal('0.1'))),
                )

    def test_capacity_area_uses_side_precision_when_metric_area_rounds_down(self) -> None:
        cases = (
            (Decimal('1.4'), 1.2, 1.2, Decimal('1.44')),
            (Decimal('0.9'), 1.25, 0.75, Decimal('0.94')),
            (Decimal('13.7'), 18.3, 0.75, Decimal('13.73')),
            (Decimal('14.0'), 18.7, 0.75, Decimal('14.03')),
            (Decimal('14.3'), 19.1, 0.75, Decimal('14.33')),
            (Decimal('1.4'), 2.9, 0.5, Decimal('1.45')),
            (Decimal('2.9'), 1.2, 2.4, Decimal('2.9')),
            (Decimal('13.9'), 18.5, 0.75, Decimal('13.9')),
            (Decimal('12.0'), 1.2, 10.0, Decimal('12.0')),
            (Decimal('10.0'), None, None, Decimal('10.0')),
            (250 * SQUARE_FOOT, 30.48, 0.762, 250 * SQUARE_FOOT),
            # Contradictory sides do not override an unrelated stored area.
            (Decimal('5.0'), 10.0, 1.0, Decimal('5.0')),
            (None, 1.2, 1.2, None),
        )
        for stored, length, width, expected in cases:
            with self.subTest(stored=stored, length=length, width=width):
                self.assertEqual(capacity_area(stored, length, width), expected)

    def test_centimetre_sides_count_as_feet_only_at_multiples_of_381_cm(self) -> None:
        exact = {
            (length, width)
            for length in range(1, 1200) for width in (75, 120, 381, 762)
            if area_from_sides(length / 100, width / 100, 1).as_tuple().exponent < -1
        }
        self.assertEqual(exact, {
            (length, width) for length in (381, 762, 1143) for width in (381, 762)
        })

    def test_declared_areas_are_metric_notation_or_feet(self) -> None:
        for area in ('19.2', '23.22576', '0.0929030400', '2.428253208'):
            self.assertTrue(is_area_notation(Decimal(area), 1), area)
        for area in ('19.25', '0.1234', '23.2258', '12.345'):
            self.assertFalse(is_area_notation(Decimal(area), 1), area)

    def test_rounding_keeps_only_areas_measured_in_feet(self) -> None:
        for area, places, text in (
            ('29.44', 1, '29.4'), ('4.1625', 2, '4.16'), ('0.125', 2, '0.12'), ('12', 2, '12.00'),
            ('23.22576', 1, '23.22576'), ('4.6451520000', 2, '4.645152'),
        ):
            with self.subTest(area=area):
                self.assertEqual(str(round_area(Decimal(area), places)), text)

    def test_plants_at_spacings_in_inches_take_their_exact_area(self) -> None:
        self.assertEqual(inch_spacing_area(Decimal(900), 0.254, 0.1016), 250 * SQUARE_FOOT)
        eighths_and_hundredths = inch_spacing_area(Decimal(7), 2.125 * 0.0254, 1.13 * 0.0254)
        self.assertEqual(
            eighths_and_hundredths,
            (7 * Decimal('2.125') * Decimal('1.13') * INCH ** 2).quantize(
                Decimal('1e-10'), rounding=ROUND_DOWN,
            ),
        )
        self.assertIsNone(inch_spacing_area(Decimal(900), 0.254, 0.1))
        self.assertIsNone(inch_spacing_area(Decimal(900), 1270.0, 1270.0))

    def test_metric_spacings_round_as_before(self) -> None:
        """Whole and half centimetres only count as inches at multiples of 63.5 cm."""
        exact = {
            (row, plant) for row in range(1, 401) for plant in range(1, 401)
            if inch_spacing_area(Decimal(1), row / 200, plant / 200) is not None
        }
        multiples = (127, 254, 381)
        self.assertEqual(exact, {(row, plant) for row in multiples for plant in multiples})

    def test_converted_rows_keep_spacings_in_inches(self) -> None:
        layout = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': '0.762', 'length_m': '0.3048'}
        positions = _part_positions(layout, 4 * INCH, 10 * INCH)
        self.assertEqual(positions[:3], [(0.127, 0.0508), (0.127, 0.1524), (0.127, 0.254)])
        metric = {**layout, 'width_m': '0.75', 'length_m': '0.30'}
        self.assertEqual(
            _part_positions(metric, Decimal('0.125'), Decimal('0.25'))[:2],
            [(0.12, 0.09), (0.12, 0.21)],
        )

    def test_split_harvest_keeps_the_exact_total(self) -> None:
        for total in (3 * POUND, Decimal('5'), Decimal('0.004')):
            self.assertEqual(sum(divide_by_plant_count(total, [1, 2, 4])), total)
        self.assertEqual(
            [str(part) for part in divide_by_plant_count(Decimal('5'), [2, 1])], ['3.333', '1.667'],
        )

    def test_every_serializer_answers_measurements_in_metric_notation(self) -> None:
        """A plain ``DecimalField`` would answer ten decimals for a stored measurement."""
        pending, checked = [serializers.ModelSerializer], 0
        while pending:
            serializer_class = pending.pop()
            pending.extend(serializer_class.__subclasses__())
            meta = getattr(serializer_class, 'Meta', None)
            model = getattr(meta, 'model', None)
            if model is None or not serializer_class.__module__.startswith(('farm.', 'accounts.')):
                continue
            measured = {
                field.name for field in model._meta.concrete_fields
                if isinstance(field, MeasurementDecimalField)
            }
            for name, field in serializer_class().fields.items() if measured else ():
                if field.source in measured and isinstance(field, serializers.DecimalField):
                    checked += 1
                    self.assertIsInstance(field, MeasurementField, f'{serializer_class}.{name}')
        self.assertGreater(checked, 5)


class MeasurementRoundTripTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)

    def _create(self, path: str, **data: Any) -> dict[str, Any]:
        response = self.client.post(f'{API}/{path}/', data, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return self.client.get(f'{API}/{path}/{response.data["id"]}/').data

    def _bed(self, name: str = 'US bed', length_ft: str = '100', width_ft: str = '2.5') -> dict:
        return self._create(
            'beds', name=name, field=self.field.pk,
            length_m=float(Decimal(length_ft) * FOOT), width_m=float(Decimal(width_ft) * FOOT),
        )

    def _plan(self, bed: dict, **data: Any) -> dict:
        return self._create(
            'planting-plans', crop=self.crop.pk, bed=bed['id'], planting_date='2026-05-01', **data,
        )

    def test_a_bed_measured_in_feet_keeps_its_sides_and_area(self) -> None:
        bed = self._bed()
        self.assertEqual((bed['length_m'], bed['width_m']), (30.48, 0.762))
        self.assertEqual(Decimal(bed['area_sqm']) / SQUARE_FOOT, 250)

    def test_a_bed_area_typed_in_square_feet_is_kept(self) -> None:
        bed = self._create(
            'beds', name='Area only', field=self.field.pk, area_sqm=str(250 * SQUARE_FOOT),
        )
        self.assertEqual(Decimal(bed['area_sqm']) / SQUARE_FOOT, 250)
        rejected = self.client.patch(
            f'{API}/beds/{bed["id"]}/', {'area_sqm': '23.23'}, format='json',
        )
        self.assertEqual(rejected.status_code, 400, rejected.data)

    def test_plans_fill_a_bed_measured_in_feet_exactly(self) -> None:
        bed = self._bed()
        for _ in range(5):
            plan = self._plan(bed, area_usage_sqm=str(50 * SQUARE_FOOT))
            self.assertEqual(Decimal(plan['area_usage_sqm']) / SQUARE_FOOT, 50)
        last = PlantingPlan.objects.get(pk=plan['id'])
        rule = SuccessionRule.for_project(self.project)
        self.assertIsNone(planned_area_shortage(last, last.bed, rule))
        last.area_usage_sqm += SQUARE_FOOT / 100
        self.assertIsNotNone(planned_area_shortage(last, last.bed, rule))

    def test_typical_spacings_and_rows_are_kept(self) -> None:
        bed = self._bed()
        for inches in ('2.5', '0.125', '0.25', '4', '10', '7.01'):
            with self.subTest(inches=inches):
                spacing = (Decimal(inches) * INCH).normalize()
                plan = self._plan(
                    bed, area_usage_sqm=str(SQUARE_FOOT), row_count=1, row_length_m='0.3048',
                    row_spacing_m=str(spacing), in_row_spacing_m=str(spacing),
                )
                for name in ('row_spacing_m', 'in_row_spacing_m'):
                    self.assertEqual(Decimal(plan[name]) / INCH, Decimal(inches))
                self.client.delete(f'{API}/planting-plans/{plan["id"]}/')

    def test_plant_counts_match_the_spacing_in_inches(self) -> None:
        rows = PlantingPlan(
            crop=self.crop, row_count=1, row_length_m=8 * FOOT, in_row_spacing_m=4 * INCH,
        )
        self.assertEqual(compute_plan_plant_count(rows).count, 24)
        self.crop.row_spacing_m, self.crop.distance_within_row_m = 0.254, 0.1016
        area = PlantingPlan(crop=self.crop, area_usage_sqm=250 * SQUARE_FOOT)
        self.assertEqual(compute_plan_plant_count(area).count, 900)

    def test_an_area_from_a_plant_count_fits_the_bed_it_fills(self) -> None:
        self.crop.row_spacing_m, self.crop.distance_within_row_m = 0.254, 0.1016
        self.crop.save()
        plan = self._plan(self._bed(), area_input_value='900', area_input_unit='PLANTS')
        self.assertEqual(Decimal(plan['area_usage_sqm']) / SQUARE_FOOT, 250)
        self.assertEqual(plan['plants_count'], 900)
        stored = PlantingPlan.objects.get(pk=plan['id'])
        rule = SuccessionRule.for_project(self.project)
        self.assertIsNone(planned_area_shortage(stored, stored.bed, rule))

    def _filled(self, bed: dict, **layout: Any) -> dict:
        return self._plan(bed, area_usage_sqm=str(SQUARE_FOOT), layout={
            'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': '0.762', 'length_m': '30.48', **layout,
        })

    def test_a_layout_fills_a_bed_measured_in_feet(self) -> None:
        bed = self._bed()
        plan = self._filled(bed)
        self.assertEqual(Decimal(plan['area_usage_sqm']) / SQUARE_FOOT, 250)
        self.assertEqual(plan['layout']['width_m'], '0.762')
        self.assertEqual(plan['layout']['length_m'], '30.48')
        overbooked = self.client.post(f'{API}/planting-plans/', {
            'crop': self.crop.pk, 'bed': bed['id'], 'planting_date': '2026-05-01',
            'area_usage_sqm': str(SQUARE_FOOT),
        }, format='json')
        self.assertEqual(overbooked.data['code'], 'layout_bed_capacity', overbooked.data)

    def test_the_free_area_beside_a_layout_can_be_allocated(self) -> None:
        """The exact free area passes the server's capacity check, on create and on update."""
        bed = self._bed()
        self._filled(bed, length_m='15.24')
        free = Decimal(bed['area_sqm']) - 125 * SQUARE_FOOT
        plan = self._plan(bed, area_usage_sqm=str(free))
        url = f'{API}/planting-plans/{plan["id"]}/'
        self.assertEqual(Decimal(plan['area_usage_sqm']) / SQUARE_FOOT, 125)
        smaller = self.client.patch(url, {'area_usage_sqm': str(SQUARE_FOOT)}, format='json')
        self.assertEqual(smaller.status_code, 200, smaller.data)
        full = self.client.patch(url, {'area_usage_sqm': str(free)}, format='json')
        self.assertEqual(full.status_code, 200, full.data)
        over = self.client.patch(
            url, {'area_usage_sqm': str(free + SQUARE_FOOT / 100)}, format='json',
        )
        self.assertEqual(over.data['code'], 'layout_bed_capacity', over.data)

    def test_rows_in_inches_fill_the_bed(self) -> None:
        self.crop.row_spacing_m, self.crop.distance_within_row_m = 0.254, 0.1016
        self.crop.save()
        plan = self._filled(
            self._bed(), kind='rows', direction='along_length', procedural=True,
            plant_diameter_m='0.1016', margin_width_m='0.127',
        )
        self.assertEqual((plan['row_count'], plan['plants_count']), (3, 900))
        layout = plan['layout']
        self.assertEqual(layout['plant_diameter_m'], '0.1016')
        self.assertEqual(layout['margin_width_m'], '0.127')

    def test_metric_layouts_keep_their_notation(self) -> None:
        self.crop.row_spacing_m, self.crop.distance_within_row_m = 0.25, 0.25
        self.crop.save()
        bed = self._create('beds', name='Metric', field=self.field.pk, length_m=8, width_m=1.2)
        plan = self._filled(
            bed, kind='rows', direction='along_length', procedural=True,
            width_m=1.2, length_m=2.5, margin_width_m=0.125, plant_diameter_m=0.3,
        )
        self.assertEqual(plan['area_usage_sqm'], '3.00')
        self.assertEqual(plan['layout'], {
            'kind': 'rows', 'direction': 'along_length', 'procedural': True,
            'x_m': '0.00', 'y_m': '0.00', 'width_m': '1.20', 'length_m': '2.50',
            'margin_m': None, 'margin_width_m': '0.125', 'plant_diameter_m': '0.30',
        })

    def test_a_size_limit_names_the_exact_area(self) -> None:
        parcel = self._create(
            'fields', name='US parcel', location=self.location.pk, area_sqm=str(250 * SQUARE_FOOT),
        )
        response = self.client.post(f'{API}/beds/', {
            'name': 'Too large', 'field': parcel['id'], 'area_sqm': '25',
        }, format='json')
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn('23.22576', json.dumps(response.data, default=str))

    def test_harvest_shares_in_pounds_add_up(self) -> None:
        bed = self._bed()
        plans = [self._plan(bed, area_usage_sqm=str(50 * SQUARE_FOOT)) for _ in range(3)]
        harvest = self._create(
            'harvests', crop=self.crop.pk, date='2026-06-01', unit='kg', quantity=str(3 * POUND),
            allocations=[
                {'planting_plan': plan['id'], 'quantity': str(POUND)} for plan in plans
            ],
        )
        self.assertEqual(Decimal(harvest['quantity']) / POUND, 3)
        self.assertEqual(
            [Decimal(row['quantity']) / POUND for row in harvest['allocations']], [1, 1, 1],
        )


class UnitSystemLeavesDataAloneTest(ProjectApiTestCase):
    """The setting only tells clients how to show values: nothing else reacts to it."""

    PATHS = (
        'locations', 'fields', 'beds', 'crops', 'planting-plans', 'harvests',
        'yield-calendar/?year=2026', 'project-tabular-export',
    )

    def setUp(self) -> None:
        super().setUp()
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
        bed = Bed.objects.create(
            project=self.project, field=self.field, name='Metric', length_m=16, width_m=1.2,
        )
        Crop.objects.filter(pk=self.crop.pk).update(
            estimated_canopy_diameter_m='3.8', distance_within_row_m=0.25, row_spacing_m=0.3,
        )
        self.plan = PlantingPlan.objects.create(
            project=self.project, season=season, crop=self.crop, bed=bed,
            planting_date=date(2026, 5, 1), area_usage_sqm='12.5', row_count=2, row_length_m='16',
            row_spacing_m='0.255', in_row_spacing_m='0.3',
        )
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.crop, date=date(2026, 6, 1), quantity='4.5', unit='kg',
        )
        HarvestAllocation.objects.create(
            project=self.project, harvest=harvest, planting_plan=self.plan, quantity='4.5',
            harvested_area_sqm='2',
        )

    def _answers(self) -> dict[str, Any]:
        answers = {}
        for path in self.PATHS:
            response = self.client.get(f'{API}/{path}' if '?' in path else f'{API}/{path}/')
            self.assertEqual(response.status_code, 200, path)
            answers[path] = json.loads(response.content)
        del answers['project-tabular-export']['timestamp']
        return answers

    def test_responses_and_exports_are_identical_in_both_unit_systems(self) -> None:
        metric, state = self._answers(), capture_project_state(self.project)
        Project.objects.filter(pk=self.project.pk).update(
            unit_system=Project.UNIT_SYSTEM_US_CUSTOMARY,
        )
        for path, answer in self._answers().items():
            self.assertEqual(answer, metric[path], path)
        self.assertEqual(capture_project_state(self.project), state)

    def test_metric_values_keep_their_notation(self) -> None:
        plan = self.client.get(f'{API}/planting-plans/{self.plan.pk}/').data
        self.assertEqual(
            [plan[name] for name in (
                'area_usage_sqm', 'row_length_m', 'row_spacing_m', 'in_row_spacing_m',
            )],
            ['12.50', '16.000', '0.255', '0.300'],
        )
        beds = self.client.get(f'{API}/beds/').data['results']
        self.assertEqual([bed['area_sqm'] for bed in beds], ['20.0', '19.2'])
        harvest = self.client.get(f'{API}/harvests/').data['results'][0]
        self.assertEqual(harvest['quantity'], '4.500')
        self.assertEqual(harvest['allocations'][0]['harvested_area_sqm'], '2.000')
        crop = self.client.get(f'{API}/crops/{self.crop.pk}/').data
        self.assertEqual(crop['estimated_canopy_diameter_m'], '3.80')
        row = PlantingPlan.objects.values_list('area_usage_sqm', 'row_spacing_m').get()
        self.assertEqual([str(value) for value in row], ['12.50', '0.255'])
