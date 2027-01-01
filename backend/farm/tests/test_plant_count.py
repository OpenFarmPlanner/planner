"""Counting plants in explicit rows, pinned to the frontend twin by a shared fixture."""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from farm.models import Crop, PlantingPlan
from farm.services.plant_count import (
    RowsBed,
    compute_plan_plant_count,
    in_row_spacing_for_plant_count,
    infer_row_direction,
    planting_plan_display_count,
    plants_in_fullest_row,
    plants_in_rows,
    row_length_for_plant_count,
    rows_area_sqm,
)

FIXTURE_PATH = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'explicit_rows.json'
FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))


class PlantsInRowsFixtureTests(SimpleTestCase):
    def test_counts_whole_plants_per_row_like_the_frontend(self) -> None:
        for case in FIXTURE['plantsInRows']:
            with self.subTest(case=case):
                count = plants_in_rows(
                    case['row_count'],
                    Decimal(case['row_length_m']),
                    Decimal(case['in_row_spacing_m']),
                )
                self.assertEqual(count, case['plants'])
                self.assertEqual(
                    case['row_count'] * Decimal(case['row_length_m']), Decimal(case['row_metres']),
                )

    def test_calculates_the_occupied_area_like_the_frontend(self) -> None:
        for case in FIXTURE['rowsArea']:
            with self.subTest(case=case):
                bed = RowsBed(*(
                    Decimal(case[name]) for name in ('bed_length_m', 'bed_width_m', 'bed_area_sqm')
                ))
                area = rows_area_sqm(
                    case['row_count'], Decimal(case['row_length_m']),
                    Decimal(case['row_spacing_m']), bed,
                )
                self.assertEqual(area, Decimal(case['area_sqm']))

    def test_infers_the_row_direction_like_the_frontend(self) -> None:
        for case in FIXTURE['inferRowDirection']:
            with self.subTest(case=case):
                bed = RowsBed(
                    Decimal(case['bed_length_m']), Decimal(case['bed_width_m']), None,
                )
                direction = infer_row_direction(
                    case['row_count'], Decimal(case['row_length_m']),
                    Decimal(case['row_spacing_m']), bed,
                )
                self.assertEqual(direction, case['direction'])

    def test_computes_row_length_for_fixed_plant_count_like_the_frontend(self) -> None:
        for case in FIXTURE['rowLengthForPlantCount']:
            with self.subTest(case=case):
                self.assertEqual(
                    plants_in_fullest_row(case['plant_count'], case['row_count']),
                    case['plants_in_fullest_row'],
                )
                length = row_length_for_plant_count(
                    case['plant_count'], case['row_count'], Decimal(case['in_row_spacing_m']),
                )
                self.assertEqual(length, Decimal(case['row_length_m']))
                self.assertGreaterEqual(
                    plants_in_rows(case['row_count'], length, Decimal(case['in_row_spacing_m'])),
                    case['plant_count'],
                )

    def test_computes_in_row_spacing_for_fixed_plant_count_like_the_frontend(self) -> None:
        for case in FIXTURE['inRowSpacingForPlantCount']:
            with self.subTest(case=case):
                self.assertEqual(
                    plants_in_fullest_row(case['plant_count'], case['row_count']),
                    case['plants_in_fullest_row'],
                )
                spacing = in_row_spacing_for_plant_count(
                    case['plant_count'],
                    case['row_count'],
                    Decimal(case['row_length_m']),
                    Decimal(case['step_m']),
                )
                expected = (
                    None
                    if case['in_row_spacing_m'] is None
                    else Decimal(case['in_row_spacing_m'])
                )
                self.assertEqual(spacing, expected)
                if spacing is not None:
                    self.assertGreaterEqual(
                        plants_in_rows(case['row_count'], Decimal(case['row_length_m']), spacing),
                        case['plant_count'],
                    )

    def test_fixed_row_plant_count_is_exact_and_legacy_quantity_is_ignored(self) -> None:
        crop = Crop(name='Salat', distance_within_row_m=0.15, row_spacing_m=0.30)
        fixed = PlantingPlan(
            crop=crop, row_count=3, row_length_m=Decimal('25.05'), row_plant_count=500,
        )
        legacy = PlantingPlan(
            crop=crop, row_count=3, row_length_m=Decimal('30'), quantity=500,
        )
        placed = PlantingPlan(
            crop=crop, row_count=3, row_length_m=Decimal('25.05'),
            layout={'kind': 'rows', 'plant_limit': 500},
        )
        self.assertEqual(compute_plan_plant_count(fixed).count, 500)
        self.assertEqual(planting_plan_display_count(fixed), 500)
        self.assertEqual(compute_plan_plant_count(legacy).count, 600)
        self.assertEqual(planting_plan_display_count(legacy), 600)
        self.assertEqual(compute_plan_plant_count(placed).count, 500)
