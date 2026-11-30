"""Generated crop rows in a layout rectangle, pinned to the frontend twin by a shared fixture."""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from farm.services.plant_count import plants_in_rows
from farm.services.plant_layouts import generate_rows

FIXTURE_PATH = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'plant_layouts.json'
FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


class GenerateRowsFixtureTests(SimpleTestCase):
    def test_fits_whole_rows_like_the_frontend(self) -> None:
        for case in FIXTURE['generateRows']:
            with self.subTest(case=case):
                rows = generate_rows(
                    width_m=Decimal(case['width_m']), length_m=Decimal(case['length_m']),
                    direction=case['direction'],
                    in_row_spacing_m=Decimal(case['in_row_spacing_m']),
                    row_spacing_m=Decimal(case['row_spacing_m']),
                    margin_m=_decimal(case['margin_m']),
                )
                expected = (case['row_count'], case['plants_per_row'])
                self.assertEqual((rows.row_count, rows.plants_per_row), expected)
                self.assertEqual(rows.fits, case['plants'] > 0)
                if rows.fits:
                    self.assertEqual(rows.row_length_m, Decimal(case['row_length_m']))
                    # The stored numeric rows count the same plants (#961 stays the authority).
                    self.assertEqual(
                        plants_in_rows(rows.row_count, rows.row_length_m, rows.in_row_spacing_m),
                        case['plants'],
                    )
