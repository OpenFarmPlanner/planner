"""Generated crop rows in a layout rectangle, pinned to the frontend twin by a shared fixture."""

import json
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase

from farm.measurements import rectangles_area
from farm.services.plant_count import plants_in_rows
from farm.services.plant_layouts import (
    generate_rows,
    layout_bounds,
    layout_footprint,
    layout_inside,
    layouts_intersect,
    parts_bounding_box,
    translate_layout,
)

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

    def test_holds_the_rows_spread_by_the_frontend(self) -> None:
        """The rows a frontend spreads for a fixed row count (#2662) are those the backend fits."""
        for case in FIXTURE['spreadRowSpacing']:
            if case['spacing_m'] is None:
                continue
            with self.subTest(case=case):
                spacing = Decimal(case['spacing_m'])
                row_count = case['row_count']

                def fitted_rows(row_spacing: Decimal, case: dict = case) -> int:
                    return generate_rows(
                        width_m=Decimal(case['width_m']), length_m=Decimal(case['length_m']),
                        direction=case['direction'],
                        in_row_spacing_m=Decimal(case['in_row_spacing_m']),
                        row_spacing_m=row_spacing, margin_m=_decimal(case['margin_m']),
                        plant_diameter_m=_decimal(case.get('plant_diameter_m')),
                    ).row_count

                self.assertGreaterEqual(fitted_rows(spacing), row_count)
                if row_count > 1:
                    self.assertLess(fitted_rows(spacing + Decimal('0.001')), row_count)


class FeetAndInchesFixtureTests(SimpleTestCase):
    """Layouts measured in feet keep their exact size like the frontend's (#3231)."""

    def test_allocates_the_area_of_the_fixture(self) -> None:
        for case in FIXTURE['rectanglesArea']:
            with self.subTest(case=case):
                sides = [(Decimal(width), Decimal(length)) for width, length in case['sides']]
                self.assertEqual(rectangles_area(sides), Decimal(case['area_sqm']))

    def test_metric_areas_keep_two_decimals(self) -> None:
        area = rectangles_area([(Decimal('0.75'), Decimal('30'))])
        self.assertEqual(str(area), '22.50')

    def test_bounds_the_parts_like_the_frontend(self) -> None:
        names = ('x_m', 'y_m', 'width_m', 'length_m')
        for case in FIXTURE['partsBoundingBox']:
            with self.subTest(case=case):
                parts = [dict(zip(names, part, strict=True)) for part in case['parts']]
                box = parts_bounding_box(parts)
                self.assertEqual([box[name] for name in names], [Decimal(v) for v in case['box']])


class MultiPartLayoutTests(SimpleTestCase):
    """A layout drawn in several pieces claims its parts, not the space between them (#2299)."""

    row = {'kind': 'rows', 'angle_deg': 0, 'x_m': 0.2, 'y_m': 0, 'width_m': 0.25, 'length_m': 2}
    area = {'kind': 'rows', 'x_m': 1.5, 'y_m': 0, 'width_m': 1, 'length_m': 1}

    def composite(self) -> dict:
        return {
            'kind': 'rows', 'procedural': True, 'x_m': 0.2, 'y_m': 0, 'width_m': 2.3,
            'length_m': 2, 'parts': [self.row, self.area],
        }

    def test_checks_each_part_and_leaves_the_gap_between_them_free(self) -> None:
        layout = self.composite()
        gap = {'x_m': 0.6, 'y_m': 0.2, 'width_m': 0.8, 'length_m': 1.5}
        self.assertFalse(layouts_intersect(layout, gap))
        self.assertFalse(layouts_intersect(gap, layout))
        self.assertTrue(layouts_intersect(layout, {**gap, 'x_m': 0.3, 'width_m': 0.1}))
        self.assertTrue(layouts_intersect(layout, {**gap, 'x_m': 2, 'width_m': 0.2}))

    def test_bounds_and_containment_cover_every_part(self) -> None:
        layout = self.composite()
        self.assertEqual(layout_bounds(layout), (Decimal('0.2'), 0, Decimal('2.5'), 2))
        self.assertTrue(layout_inside(layout, 2.5, 2))
        self.assertFalse(layout_inside(layout, 2.4, 2))
        self.assertEqual(parts_bounding_box(layout['parts']), {
            'x_m': Decimal('0.2'), 'y_m': 0, 'width_m': Decimal('2.30'), 'length_m': 2,
        })
        turned = {**self.row, 'angle_deg': 90, 'x_m': 0, 'y_m': 1.2}
        self.assertEqual(parts_bounding_box([turned, self.area])['width_m'], Decimal('2.50'))

    def test_translation_moves_every_part_and_changes_the_footprint(self) -> None:
        layout = self.composite()
        moved = translate_layout(layout, Decimal('0.1'), Decimal('0.5'))
        self.assertEqual((moved['x_m'], moved['y_m']), (0.3, 0.5))
        self.assertEqual([(part['x_m'], part['y_m']) for part in moved['parts']],
                         [(0.3, 0.5), (1.6, 0.5)])
        self.assertEqual(layout['parts'][0]['x_m'], 0.2)
        self.assertNotEqual(layout_footprint(moved), layout_footprint(layout))
        self.assertEqual(len(layout_footprint(layout)), 10)
