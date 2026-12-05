"""Generated crop rows in a layout rectangle, pinned to the frontend twin by a shared fixture."""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from farm.services.plant_count import plants_in_rows
from farm.services.plant_layouts import generate_rows, layouts_intersect

FIXTURE_PATH = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'plant_layouts.json'
FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


class GenerateRowsFixtureTests(SimpleTestCase):
    def test_fit_a_diagonal_row_and_exclude_only_its_actual_footprint(self):
        rows = generate_rows(
            width_m=Decimal('.60'), length_m=Decimal('3'), direction='along_length',
            row_spacing_m=Decimal('.25'), in_row_spacing_m=Decimal('.25'),
            margin_width_m=Decimal('0'), margin_length_m=Decimal('.30'), single_row=True,
        )
        self.assertEqual((rows.row_count, rows.plants_per_row), (1, 10))
        layout = {'x_m': 0, 'y_m': 0, 'width_m': .6, 'length_m': 3, 'angle_deg': 45}
        self.assertTrue(
            layouts_intersect(layout, {'x_m': 0.5, 'y_m': 0.7, 'width_m': 0.1, 'length_m': 0.1})
        )
        self.assertFalse(
            layouts_intersect(layout, {'x_m': 2, 'y_m': 0.05, 'width_m': 0.1, 'length_m': 0.1})
        )

    def test_fits_whole_rows_like_the_frontend(self) -> None:
        for case in FIXTURE['generateRows']:
            with self.subTest(case=case):
                rows = generate_rows(
                    width_m=Decimal(case['width_m']), length_m=Decimal(case['length_m']),
                    direction=case['direction'],
                    in_row_spacing_m=Decimal(case['in_row_spacing_m']),
                    row_spacing_m=Decimal(case['row_spacing_m']),
                    margin_m=_decimal(case['margin_m']),
                    margin_width_m=_decimal(case.get('margin_width_m')),
                    plant_diameter_m=_decimal(case.get('plant_diameter_m')),
                    plant_limit=case.get('plant_limit'),
                )
                expected = (case['row_count'], case['plants_per_row'])
                self.assertEqual((rows.row_count, rows.plants_per_row), expected)
                self.assertEqual(rows.fits, case['plants'] > 0)
                self.assertEqual(rows.plant_count, case['plants'])
                if rows.fits:
                    self.assertEqual(rows.row_length_m, Decimal(case['row_length_m']))
                    capacity = plants_in_rows(
                        rows.row_count, rows.row_length_m, rows.in_row_spacing_m,
                    )
                    self.assertEqual(
                        min(capacity, case.get('plant_limit', capacity)), case['plants'],
                    )
