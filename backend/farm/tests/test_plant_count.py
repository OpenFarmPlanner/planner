"""Counting plants in explicit rows, pinned to the frontend twin by a shared fixture."""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from farm.services.plant_count import plants_in_rows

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
