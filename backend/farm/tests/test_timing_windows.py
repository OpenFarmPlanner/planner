"""Timing windows: resolution, canonical text, parser, constraints, API, history, import, planning."""

import json
from datetime import date
from pathlib import Path

from django.db import IntegrityError, transaction
from django.test import SimpleTestCase, TestCase
from rest_framework import status

from crops.models import CropSpecies
from farm.models import (
    Bed,
    Crop,
    CropTimingWindow,
    EntityRevision,
    Field,
    Location,
    PlantingPlan,
    Season,
    Task,
)
from farm.services.crop_import.timing_windows import (
    ERROR_AMBIGUOUS_SLASH,
    ERROR_DAY_DATES,
    ERROR_INVALID_WEEK,
    ERROR_MIXED_UNITS,
    ERROR_NOT_RECOGNIZED,
    ERROR_OPEN_END,
    ERROR_UNKNOWN_ENVIRONMENT,
    TimingWindowParseError,
    parse_timing_window_cell,
)
from farm.services.growing_methods import METHOD_WINDOW_KINDS
from farm.services.timing_window_check import dates_to_check
from farm.services.timing_windows import (
    DECADES,
    MAX_ISO_WEEK,
    TimingWindow,
    applicable_windows,
    format_window,
    format_windows,
    method_timing_windows,
    months_covered,
    resolve_window,
    window_contains,
    window_overlaps_month,
)
from farm.services.yield_calendar import build_yield_forecast
from farm.tests.api_base import ProjectApiTestCase

FIXTURE_PATH = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'timing_windows.json'
FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))
LANGUAGES = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv')
CROPS_URL = '/openfarmplanner/api/crops/'


def _window(data: dict, kind: str = 'direct_sowing') -> TimingWindow:
    return TimingWindow.from_dict({'kind': kind, **data})


def decade(
    start_month, start_decade, end_month, end_decade, kind='direct_sowing', environment=None,
) -> TimingWindow:
    return TimingWindow.decade(
        kind, start_month, start_decade, end_month, end_decade, environment=environment,
    )


def weeks(start, end, kind='direct_sowing', environment=None) -> TimingWindow:
    return TimingWindow.weeks(kind, start, end, environment=environment)


class SharedFixtureTest(SimpleTestCase):
    """The cases the frontend's timingWindows.ts is tested against, too."""

    def test_canonical_text_in_every_language(self):
        for case in FIXTURE['format']:
            for language in LANGUAGES:
                with self.subTest(window=case['window'], language=language):
                    self.assertEqual(format_window(_window(case['window']), language), case['text'][language])

    def test_several_windows_are_joined_with_semicolons(self):
        for case in FIXTURE['formatList']:
            windows = [_window(window) for window in case['windows']]
            for language in LANGUAGES:
                self.assertEqual(format_windows(windows, language), case['text'][language])

    def test_resolution_to_date_ranges(self):
        for case in FIXTURE['resolve']:
            with self.subTest(window=case['window'], year=case['year']):
                expected = [(date.fromisoformat(start), date.fromisoformat(end)) for start, end in case['ranges']]
                self.assertEqual(resolve_window(_window(case['window']), case['year']), expected)

    def test_contains(self):
        for case in FIXTURE['contains']:
            with self.subTest(window=case['window'], day=case['date']):
                self.assertEqual(
                    window_contains(_window(case['window']), date.fromisoformat(case['date'])),
                    case['expected'],
                )

    def test_months_covered(self):
        for case in FIXTURE['months']:
            with self.subTest(windows=case['windows']):
                windows = [_window(window) for window in case['windows']]
                self.assertEqual(months_covered(windows, case['year']), case['months'])

    def test_applicable_windows_per_growing_environment(self):
        for case in FIXTURE['applicable']:
            windows = [TimingWindow.from_dict(window) for window in case['windows']]
            with self.subTest(windows=case['windows'], environment=case['environment']):
                self.assertEqual(
                    applicable_windows(windows, case['environment']),
                    [windows[index] for index in case['applicable']],
                )

    def test_a_growing_method_keeps_the_window_kinds_of_its_cultivation_type(self):
        self.assertEqual(
            {kind: list(kinds) for kind, kinds in METHOD_WINDOW_KINDS.items()},
            FIXTURE['methodWindowKinds'],
        )

    def test_growing_method_windows_replace_the_crop_windows_per_kind(self):
        for case in FIXTURE['method']:
            sources = {
                source: [TimingWindow.from_dict(window) for window in case[source]]
                for source in ('crop', 'method')
            }
            with self.subTest(case=case):
                self.assertEqual(
                    method_timing_windows(sources['crop'], sources['method']),
                    [sources[source][index] for source, index in case['expected']],
                )


class PlanDateKindsTest(SimpleTestCase):
    """The period recommended at a date is the one the planning check uses (#3209)."""

    def test_checked_kinds_match_the_recommended_ones(self):
        sowing, planting = date(2026, 3, 1), date(2026, 5, 1)
        for case in FIXTURE['planDates']:
            plan = PlantingPlan(
                cultivation_type=case['cultivation_type'],
                planned_sowing_date=sowing,
                planting_date=planting,
            )
            crop = Crop(
                cultivation_type=next(iter(case['crop_cultivation_types']), ''),
                cultivation_types=case['crop_cultivation_types'],
            )
            with self.subTest(case=case['name']):
                checked = {
                    kind for kind, _date in dates_to_check(plan, crop)
                    if kind in case['windowKinds']
                }
                self.assertEqual(checked, {case['sowing'], case['planting']} - {None})


class MonthsCoveredTest(SimpleTestCase):
    """``months_covered`` resolves each window once (#3012) and must still find exactly
    the months the per-month overlap check finds, for every window there is."""

    # The first year, a leap year with 53 ISO weeks and the year after it, an
    # ordinary year with 53 ISO weeks and a leap year with 52.
    YEARS = (1, 2020, 2021, 2026, 2028)

    def assert_months_match_the_overlap_check(self, windows: list[TimingWindow]) -> None:
        for window in windows:
            for year in self.YEARS:
                expected = [
                    month for month in range(1, 13) if window_overlaps_month(window, year, month)
                ]
                self.assertEqual(months_covered([window], year), expected, (window, year))

    def test_every_decade_window(self):
        bounds = [(month, third) for month in range(1, 13) for third in DECADES]
        self.assert_months_match_the_overlap_check([
            decade(start_month, start_third, end_month, end_third)
            for start_month, start_third in bounds
            for end_month, end_third in bounds
        ])

    def test_every_week_window(self):
        self.assert_months_match_the_overlap_check([
            weeks(start, end)
            for start in range(1, MAX_ISO_WEEK + 1)
            for end in range(1, MAX_ISO_WEEK + 1)
        ])

    def test_several_windows_cover_the_union_of_their_months(self):
        windows = [decade(3, 'early', 3, 'late'), weeks(50, 6), decade(11, 'late', 1, 'early')]
        self.assertEqual(months_covered(windows, 2026), [1, 2, 3, 11, 12])
        self.assertEqual(months_covered(iter(windows), 2026), [1, 2, 3, 11, 12])
        self.assertEqual(months_covered([], 2026), [])


class ResolutionTest(SimpleTestCase):
    def test_month_end_follows_the_real_calendar(self):
        self.assertEqual(resolve_window(decade(4, 'late', 4, 'late'), 2026), [(date(2026, 4, 21), date(2026, 4, 30))])
        self.assertEqual(resolve_window(decade(2, 'late', 2, 'late'), 2028), [(date(2028, 2, 21), date(2028, 2, 29))])
        self.assertEqual(resolve_window(decade(2, 'late', 2, 'late'), 2100), [(date(2100, 2, 21), date(2100, 2, 28))])

    def test_week_windows_run_monday_to_sunday(self):
        start, end = resolve_window(weeks(10, 14), 2026)[0]
        self.assertEqual((start.isoweekday(), end.isoweekday()), (1, 7))

    def test_a_week_window_across_new_year_covers_week_53(self):
        # 2026 has 53 ISO weeks; 31 Dec 2026 lies in week 53.
        self.assertEqual(date(2026, 12, 31).isocalendar().week, 53)
        self.assertTrue(window_contains(weeks(52, 1), date(2026, 12, 31)))
        self.assertFalse(window_contains(weeks(40, 52), date(2026, 12, 31)))

    def test_a_week_window_uses_the_iso_year_around_new_year(self):
        # 31 Dec 2025 is in week 1 of 2026.
        self.assertEqual(date(2025, 12, 31).isocalendar()[:2], (2026, 1))
        self.assertTrue(window_contains(weeks(1, 5), date(2025, 12, 31)))
        self.assertFalse(window_contains(weeks(2, 5), date(2025, 12, 31)))

    def test_dates_at_the_calendar_limits_do_not_raise(self):
        for window in (decade(11, 'early', 2, 'late'), weeks(50, 3)):
            self.assertFalse(window_contains(window, date.min))
            self.assertFalse(window_contains(window, date(9999, 6, 15)))
            window_contains(window, date(9999, 12, 31))

    def test_start_equal_to_end_is_one_third_or_one_week(self):
        self.assertTrue(window_contains(decade(6, 'mid', 6, 'mid'), date(2026, 6, 15)))
        self.assertFalse(window_contains(decade(6, 'mid', 6, 'mid'), date(2026, 6, 21)))
        self.assertTrue(window_contains(weeks(20, 20), date.fromisocalendar(2026, 20, 3)))


class ParserTest(SimpleTestCase):
    def parse_one(self, text: str) -> TimingWindow:
        windows = parse_timing_window_cell('direct_sowing', text)
        self.assertEqual(len(windows), 1, text)
        return windows[0]

    def assert_rejected(self, text: str, code: str) -> None:
        with self.assertRaises(TimingWindowParseError) as context:
            parse_timing_window_cell('direct_sowing', text)
        self.assertEqual(context.exception.code, code, text)

    def test_round_trip_of_the_canonical_text_in_every_language(self):
        for case in FIXTURE['format']:
            expected = _window(case['window'])
            for language in LANGUAGES:
                with self.subTest(text=case['text'][language]):
                    self.assertEqual(self.parse_one(case['text'][language]), expected)
        for case in FIXTURE['formatList']:
            for language in LANGUAGES:
                parsed = parse_timing_window_cell('direct_sowing', case['text'][language])
                self.assertEqual(parsed, [_window(window) for window in case['windows']])

    def test_dutch_mid_month_uses_glossary_word_and_accepts_half_as_an_alias(self):
        expected = decade(3, 'mid', 3, 'mid')
        self.assertEqual(format_window(expected, 'nl'), 'midden maart')
        for text in ('midden maart', 'half maart', 'MIDDEN MRT'):
            with self.subTest(text=text):
                self.assertEqual(self.parse_one(text), expected)

    def test_short_decades_and_week_forms(self):
        cases = {
            '04a-04c': decade(4, 'early', 4, 'late'),
            '4a-4c': decade(4, 'early', 4, 'late'),
            '04A–04C': decade(4, 'early', 4, 'late'),
            '03b bis 05a': decade(3, 'mid', 5, 'early'),
            '04b': decade(4, 'mid', 4, 'mid'),
            '10a-03c': decade(10, 'early', 3, 'late'),
            'KW10-14': weeks(10, 14),
            'W10–14': weeks(10, 14),
            'W10-14': weeks(10, 14),
            'KW10–14': weeks(10, 14),
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(self.parse_one(text), expected)
                for language in LANGUAGES:
                    self.assertEqual(self.parse_one(format_window(expected, language)), expected)
        self.assertEqual(
            parse_timing_window_cell('direct_sowing', '04b-04c; W10-14\nAnfang Mai'),
            [decade(4, 'mid', 4, 'late'), weeks(10, 14), decade(5, 'early', 5, 'early')],
        )

    def test_invalid_short_decades_are_not_guessed(self):
        for text in ('04d', '04m', '13a-13c', '00a', '004a', 'm-spät'):
            with self.subTest(text=text):
                self.assert_rejected(text, ERROR_NOT_RECOGNIZED)
        self.assert_rejected('04e', ERROR_DAY_DATES)
        self.assert_rejected('04a-', ERROR_OPEN_END)

    def test_accepted_decade_forms(self):
        cases = {
            'Anfang März bis Ende April': decade(3, 'early', 4, 'late'),
            'anfang   MÄRZ  –  ende april': decade(3, 'early', 4, 'late'),
            'Anfang März — Mitte Mai': decade(3, 'early', 5, 'mid'),
            'Mitte März - Ende April': decade(3, 'mid', 4, 'late'),
            'Mitte März': decade(3, 'mid', 3, 'mid'),
            'März': decade(3, 'early', 3, 'late'),
            'März bis Mai': decade(3, 'early', 5, 'late'),
            'Mär - Mai': decade(3, 'early', 5, 'late'),
            'Mär. bis Mai': decade(3, 'early', 5, 'late'),
            'Mrz–Apr': decade(3, 'early', 4, 'late'),
            'Jänner bis Feber': decade(1, 'early', 2, 'late'),
            'Jän - Mär': decade(1, 'early', 3, 'late'),
            'März bis Mitte Mai': decade(3, 'early', 5, 'mid'),
            'Mitte März bis Mai': decade(3, 'mid', 5, 'late'),
            'Anfang bis Mitte März': decade(3, 'early', 3, 'mid'),
            'von März bis Mai': decade(3, 'early', 5, 'late'),
            'Nov bis Feb': decade(11, 'early', 2, 'late'),
            'early March to mid May': decade(3, 'early', 5, 'mid'),
            'Mar to Sept': decade(3, 'early', 9, 'late'),
            'from March to May': decade(3, 'early', 5, 'late'),
            'end of August': decade(8, 'late', 8, 'late'),
            'début mars à mi-mai': decade(3, 'early', 5, 'mid'),
            'de mars à mai': decade(3, 'early', 5, 'late'),
            'fin août': decade(8, 'late', 8, 'late'),
            'mi - avril': decade(4, 'mid', 4, 'mid'),
            "mars jusqu'à mai": decade(3, 'early', 5, 'late'),
            'principios de marzo a mediados de mayo': decade(3, 'early', 5, 'mid'),
            'de marzo hasta mayo': decade(3, 'early', 5, 'late'),
            'finales de agosto': decade(8, 'late', 8, 'late'),
            'dic - ene': decade(12, 'early', 1, 'late'),
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(self.parse_one(text), expected)

    def test_accepted_week_forms(self):
        cases = {
            'KW 10': weeks(10, 10),
            'KW10': weeks(10, 10),
            'kw 10 bis 14': weeks(10, 14),
            'KW 10 bis KW 14': weeks(10, 14),
            'KW10-14': weeks(10, 14),
            'CW 10': weeks(10, 10),
            'week 10 to 14': weeks(10, 14),
            'semaine 10': weeks(10, 10),
            'semaines 10 à 14': weeks(10, 14),
            'S10 - S14': weeks(10, 14),
            'semana 10 a 14': weeks(10, 14),
            'KW 44 bis 8': weeks(44, 8),
            'KW 52': weeks(52, 52),
            'KW 1': weeks(1, 1),
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(self.parse_one(text), expected)

    def test_several_windows_and_empty_cells(self):
        self.assertEqual(
            parse_timing_window_cell('planting', 'Mitte März bis Ende April;KW 30 ; '),
            [decade(3, 'mid', 4, 'late', kind='planting'), weeks(30, 30, kind='planting')],
        )
        self.assertEqual(parse_timing_window_cell('planting', '  '), [])
        self.assertEqual(parse_timing_window_cell('planting', None), [])

    def test_or_separates_windows_in_every_language(self):
        early_feb, early_nov = decade(2, 'early', 2, 'early'), decade(11, 'early', 11, 'early')
        for text in ('02a o. 11a', '02a O.11a', 'Anfang Februar oder Anfang November',
                     'early February or early November', 'début février ou début novembre',
                     'inizio febbraio oppure inizio novembre',
                     'início fevereiro ou início novembro',
                     'begin februari of begin november', '02a OF 11a'):
            with self.subTest(text=text):
                self.assertEqual(
                    parse_timing_window_cell('direct_sowing', text), [early_feb, early_nov],
                )
        self.assertEqual(
            parse_timing_window_cell('direct_sowing', 'März bis April oder KW 40; Mai'),
            [decade(3, 'early', 4, 'late'), weeks(40, 40), decade(5, 'early', 5, 'late')],
        )

    def test_dutch_alternatives_preserve_english_of_phrases_and_day_date_errors(self):
        for text in ('maart of oktober', 'maart OF oktober'):
            with self.subTest(text=text):
                self.assertEqual(parse_timing_window_cell('direct_sowing', text), [
                    decade(3, 'early', 3, 'late'), decade(10, 'early', 10, 'late'),
                ])
        self.assertEqual(parse_timing_window_cell('direct_sowing', 'week 10 of week 40'), [
            weeks(10, 10), weeks(40, 40),
        ])
        self.assertEqual(parse_timing_window_cell(
            'direct_sowing', 'end of August of beginning of October',
        ), [decade(8, 'late', 8, 'late'), decade(10, 'early', 10, 'early')])
        self.assertEqual(self.parse_one('middle of March'), decade(3, 'mid', 3, 'mid'))
        self.assert_rejected('15 of March', ERROR_DAY_DATES)

    def test_rejected_forms(self):
        cases = {
            'Frühjahr': ERROR_NOT_RECOGNIZED,
            'nach den Eisheiligen': ERROR_NOT_RECOGNIZED,
            'März, April': ERROR_NOT_RECOGNIZED,
            'März und Oktober': ERROR_NOT_RECOGNIZED,
            'marzo o octubre': ERROR_NOT_RECOGNIZED,
            'März oder': ERROR_NOT_RECOGNIZED,
            '10': ERROR_NOT_RECOGNIZED,
            'März bis 14': ERROR_NOT_RECOGNIZED,
            'ab März': ERROR_OPEN_END,
            'bis April': ERROR_OPEN_END,
            'März bis': ERROR_OPEN_END,
            'from March': ERROR_OPEN_END,
            'à partir de mars': ERROR_OPEN_END,
            'desde marzo': ERROR_OPEN_END,
            'März/April': ERROR_AMBIGUOUS_SLASH,
            'Mar / Apr': ERROR_AMBIGUOUS_SLASH,
            '15.03. bis 30.04.': ERROR_DAY_DATES,
            '15.3.': ERROR_DAY_DATES,
            '2026-03-15': ERROR_DAY_DATES,
            '15/03/2026': ERROR_DAY_DATES,
            '15. März': ERROR_DAY_DATES,
            'March 15 to April 30': ERROR_DAY_DATES,
            '1er mars': ERROR_DAY_DATES,
            'Anfang März bis KW 16': ERROR_MIXED_UNITS,
            'KW 10 bis Mai': ERROR_MIXED_UNITS,
            'KW 0': ERROR_INVALID_WEEK,
            'KW 53': ERROR_INVALID_WEEK,
            'KW 60': ERROR_INVALID_WEEK,
            'KW 50 bis 53': ERROR_INVALID_WEEK,
        }
        for text, code in cases.items():
            with self.subTest(text=text):
                self.assert_rejected(text, code)

    def test_one_bad_part_rejects_the_cell_and_names_that_part(self):
        with self.assertRaises(TimingWindowParseError) as context:
            parse_timing_window_cell('direct_sowing', 'März bis Mai; Frühjahr')
        self.assertEqual(context.exception.value, 'Frühjahr')

    def test_a_growing_environment_prefix_belongs_to_its_own_window(self):
        self.assertEqual(
            parse_timing_window_cell(
                'direct_sowing', 'Folientunnel: Februar bis März; April; Kas: KW 40-42',
            ),
            [
                decade(2, 'early', 3, 'late', environment='polytunnel'),
                decade(4, 'early', 4, 'late'),
                weeks(40, 42, environment='greenhouse'),
            ],
        )
        for text, environment in (
            ('tunnel : 02a-03c', 'polytunnel'), ('GEWÄCHSHAUS: 02a-03c', 'greenhouse'),
            ('Gewaechshaus:02a-03c', 'greenhouse'), ('Plein champ : 02a-03c', 'open_field'),
            ('Serre\u202f: 02a-03c', 'greenhouse'),
            ('open  field: 02a-03c', 'open_field'), ('Allgemein: 02a-03c', None),
            ('general: 02a-03c', None),
        ):
            with self.subTest(text=text):
                self.assertEqual(
                    self.parse_one(text), decade(2, 'early', 3, 'late', environment=environment),
                )

    def test_an_unknown_growing_environment_rejects_the_cell(self):
        self.assert_rejected('Balkon: März bis April', ERROR_UNKNOWN_ENVIRONMENT)
        self.assert_rejected('März; Fensterbank: April', ERROR_UNKNOWN_ENVIRONMENT)


class TimingWindowConstraintTest(TestCase):
    def setUp(self):
        from farm.models import Project

        self.project = Project.objects.create(name='Constraint Project', slug='constraint-project')
        self.crop = Crop.objects.create(name='Möhre', project=self.project)

    def assert_rejected(self, **fields):
        with self.assertRaises(IntegrityError), transaction.atomic():
            CropTimingWindow.objects.create(crop=self.crop, kind=fields.pop('kind', 'planting'), **fields)

    def test_valid_rows_are_stored(self):
        CropTimingWindow.objects.create(
            crop=self.crop, kind='planting', unit='decade',
            start_month=11, start_decade=1, end_month=2, end_decade=3,
        )
        CropTimingWindow.objects.create(
            crop=self.crop, kind='harvest', unit='iso_week', start_week=52, end_week=1,
        )
        self.assertEqual(self.crop.timing_windows.count(), 2)

    def test_decade_windows_need_exactly_their_fields_in_range(self):
        self.assert_rejected(unit='decade', start_month=3, start_decade=1, end_month=4)
        self.assert_rejected(unit='decade', start_month=13, start_decade=1, end_month=4, end_decade=3)
        self.assert_rejected(unit='decade', start_month=3, start_decade=4, end_month=4, end_decade=3)
        self.assert_rejected(unit='decade', start_month=3, start_decade=1, end_month=4, end_decade=3, start_week=5)

    def test_week_windows_need_exactly_their_fields_in_range(self):
        self.assert_rejected(unit='iso_week', start_week=10)
        self.assert_rejected(unit='iso_week', start_week=0, end_week=10)
        self.assert_rejected(unit='iso_week', start_week=10, end_week=53)
        self.assert_rejected(unit='iso_week', start_week=10, end_week=12, start_month=3)

    def test_unknown_kind_or_unit_is_rejected(self):
        self.assert_rejected(kind='sowing', unit='iso_week', start_week=1, end_week=2)
        self.assert_rejected(unit='day', start_week=1, end_week=2)

    def test_only_parcel_growing_environments_or_general_are_stored(self):
        for environment in (None, 'open_field', 'polytunnel', 'greenhouse'):
            CropTimingWindow.objects.create(
                crop=self.crop, kind='planting', unit='iso_week', start_week=10, end_week=12,
                environment=environment,
            )
        self.assertEqual(self.crop.timing_windows.count(), 4)
        self.assert_rejected(unit='iso_week', start_week=10, end_week=12, environment='windowsill')


def api_window(kind='direct_sowing', unit='decade', **fields):
    window = {
        'kind': kind, 'unit': unit,
        'start_month': None, 'start_decade': None, 'end_month': None, 'end_decade': None,
        'start_week': None, 'end_week': None, 'environment': None,
    }
    window.update(fields)
    return window


class TimingWindowApiTest(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.species = CropSpecies.objects.create(name='Daucus carota')
        self.general = Crop.objects.create(name='Karotte', project=self.project, crop_species=self.species)
        self.variety = Crop.objects.create(
            name='Karotte', variety='Nantaise', project=self.project, crop_species=self.species,
        )

    def put_windows(self, crop, windows):
        return self.client.patch(f'{CROPS_URL}{crop.id}/', {'timing_windows': windows}, format='json')

    def test_an_oversized_window_list_is_rejected(self):
        window = api_window(start_month=3, start_decade='early', end_month=5, end_decade='late')
        response = self.put_windows(self.general, [window] * 51)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.general.timing_windows.count(), 0)

    def test_writing_replaces_the_whole_list_and_reads_it_back(self):
        march_to_may = api_window(start_month=3, start_decade='early', end_month=5, end_decade='late')
        response = self.put_windows(self.general, [
            march_to_may,
            api_window(kind='planting', unit='iso_week', start_week=28, end_week=40),
        ])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(len(response.data['timing_windows']), 2)

        response = self.put_windows(self.general, [march_to_may])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['timing_windows'], [march_to_may])
        self.assertEqual(self.general.timing_windows.count(), 1)
        self.assertEqual(response.data['sowing_months'], [3, 4, 5])

    def test_harvest_reference_inherits_by_kind_and_is_dormant_for_perennials(self):
        sowing = api_window(start_month=3, start_decade='early', end_month=5, end_decade='late')
        harvest = api_window(
            kind='harvest', start_month=7, start_decade='early', end_month=9, end_decade='late',
        )
        response = self.put_windows(self.general, [sowing, harvest])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['sowing_months'], [3, 4, 5])
        self.assertIsNone(self.general.growth_duration_days)
        variety_url = f'{CROPS_URL}{self.variety.id}/'
        row = self.client.get(variety_url).data
        self.assertEqual(row['timing_windows'], [])
        self.assertEqual(
            row['effective_timing_windows'], [{**w, 'inherited': True} for w in (sowing, harvest)],
        )

        own = api_window(kind='harvest', unit='iso_week', start_week=50, end_week=4)
        response = self.put_windows(self.variety, [own])
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['effective_timing_windows'], [
            {**sowing, 'inherited': True}, {**own, 'inherited': False},
        ])
        perennial = self.client.patch(variety_url, {
            'life_cycle': 'perennial', 'standing_time_years': 5,
            'annual_harvest_window': '06-20/08-10', 'first_harvest_delay_years': 2,
        }, format='json')
        self.assertEqual(perennial.status_code, 200, perennial.data)
        self.assertEqual(perennial.data['timing_windows'], [own])
        self.assertEqual(
            perennial.data['effective_timing_windows'], [{**sowing, 'inherited': True}],
        )
        self.assertEqual(perennial.data['annual_harvest_window'], '06-20/08-10')
        self.assertEqual(perennial.data['first_harvest_delay_years'], 2)

        annual = self.client.patch(variety_url, {'life_cycle': 'annual'}, format='json')
        self.assertEqual(annual.status_code, 200, annual.data)
        self.assertIn({**own, 'inherited': False}, annual.data['effective_timing_windows'])

    def test_incomplete_mixed_or_out_of_range_windows_are_rejected(self):
        invalid = [
            api_window(start_month=3, start_decade='early', end_month=None, end_decade='late'),
            api_window(start_month=3, start_decade='early', end_month=4, end_decade='late', start_week=3),
            api_window(unit='iso_week', start_week=10, end_week=53),
            api_window(unit='iso_week', start_week=10),
            api_window(start_month=3, start_decade='first', end_month=4, end_decade='late'),
        ]
        for window in invalid:
            with self.subTest(window=window):
                response = self.put_windows(self.general, [window])
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.general.timing_windows.count(), 0)

    def test_a_sorte_inherits_per_kind_and_live(self):
        self.put_windows(self.general, [
            api_window(start_month=3, start_decade='early', end_month=5, end_decade='late'),
            api_window(kind='planting', start_month=7, start_decade='mid', end_month=9, end_decade='late'),
        ])
        own_direct = api_window(unit='iso_week', start_week=12, end_week=16)
        response = self.put_windows(self.variety, [own_direct])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['timing_windows'], [own_direct])
        effective = response.data['effective_timing_windows']
        self.assertEqual(
            [(window['kind'], window['inherited']) for window in effective],
            [('direct_sowing', False), ('planting', True)],
        )

        # A change on the Kultur reaches the Sorte without a copy.
        self.put_windows(self.general, [api_window(kind='planting', unit='iso_week', start_week=30, end_week=35)])
        data = self.client.get(f'{CROPS_URL}{self.variety.id}/').data
        self.assertEqual(
            [(window['kind'], window['start_week'], window['inherited']) for window in data['effective_timing_windows']],
            [('direct_sowing', 12, False), ('planting', 30, True)],
        )

    def test_a_kultur_does_not_inherit_and_a_free_text_sorte_inherits_from_its_general_crop(self):
        free_text = Crop.objects.create(name='Karotte', variety='Unbekannt', project=self.project)
        other_free_text = Crop.objects.create(
            name='Rübe', variety='Unbekannt', project=self.project,
        )
        self.put_windows(self.general, [api_window(start_month=3, start_decade='early', end_month=5, end_decade='late')])
        data = self.client.get(f'{CROPS_URL}{free_text.id}/').data
        self.assertEqual(len(data['effective_timing_windows']), 1)
        self.assertTrue(data['effective_timing_windows'][0]['inherited'])
        other_data = self.client.get(f'{CROPS_URL}{other_free_text.id}/').data
        self.assertEqual(other_data['effective_timing_windows'], [])

    def test_windows_are_part_of_the_crop_history_and_restore(self):
        sowing = api_window(start_month=3, start_decade='early', end_month=5, end_decade='late')
        harvest = api_window(kind='harvest', unit='iso_week', start_week=50, end_week=2)
        self.put_windows(self.general, [sowing, harvest])
        revision = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.general.id,
        ).order_by('-id').first()
        self.assertIn('timing_windows', revision.changed_fields)
        # General windows keep the snapshot shape they had before growing
        # environments existed, so older revisions do not read as changed.
        self.assertEqual(
            revision.snapshot['timing_windows'],
            [
                {key: value for key, value in window.items() if key != 'environment'}
                for window in (sowing, harvest)
            ],
        )

        self.put_windows(self.general, [])
        self.assertEqual(self.general.timing_windows.count(), 0)
        response = self.client.post(
            f'{CROPS_URL}{self.general.id}/restore/', {'history_id': revision.id}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['timing_windows'], [sowing, harvest])

    def test_windows_per_growing_environment_save_and_read_back(self):
        general = api_window(start_month=4, start_decade='early', end_month=5, end_decade='late')
        tunnel = [
            api_window(
                start_month=2, start_decade='early', end_month=3, end_decade='late',
                environment='polytunnel',
            ),
            api_window(
                start_month=9, start_decade='early', end_month=9, end_decade='late',
                environment='polytunnel',
            ),
        ]
        greenhouse = api_window(
            kind='planting', unit='iso_week', start_week=10, end_week=14, environment='greenhouse',
        )
        response = self.put_windows(self.general, [tunnel[0], greenhouse, general, tunnel[1]])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        # By kind, then general before each environment, keeping the order within.
        self.assertEqual(response.data['timing_windows'], [general, *tunnel, greenhouse])
        self.assertEqual(response.data['sowing_months'], [2, 3, 4, 5, 9])
        self.assertEqual(response.data['sowing_months_by_environment'], {
            'open_field': [4, 5], 'polytunnel': [2, 3, 9], 'greenhouse': [4, 5],
        })
        data = self.client.get(f'{CROPS_URL}{self.general.id}/').data
        self.assertEqual(data['timing_windows'], [general, *tunnel, greenhouse])

        response = self.put_windows(self.general, [{**general, 'environment': 'windowsill'}])
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.general.timing_windows.count(), 4)

    def test_a_sorte_inherits_each_growing_environment_separately(self):
        kultur_general = api_window(
            start_month=4, start_decade='early', end_month=5, end_decade='late',
        )
        kultur_tunnel = api_window(
            start_month=2, start_decade='early', end_month=3, end_decade='late',
            environment='polytunnel',
        )
        kultur_planting = api_window(
            kind='planting', start_month=5, start_decade='mid', end_month=6, end_decade='late',
        )
        self.put_windows(self.general, [kultur_general, kultur_tunnel, kultur_planting])

        def effective(windows):
            response = self.put_windows(self.variety, windows)
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            return [
                (window['kind'], window['environment'], window['start_month'], window['inherited'])
                for window in response.data['effective_timing_windows']
            ]

        own_tunnel = api_window(
            start_month=1, start_decade='early', end_month=1, end_decade='late',
            environment='polytunnel',
        )
        self.assertEqual(effective([own_tunnel]), [
            ('direct_sowing', None, 4, True), ('direct_sowing', 'polytunnel', 1, False),
            ('planting', None, 5, True),
        ])
        own_greenhouse = {**own_tunnel, 'environment': 'greenhouse'}
        self.assertEqual(effective([own_greenhouse]), [
            ('direct_sowing', None, 4, True), ('direct_sowing', 'polytunnel', 2, True),
            ('direct_sowing', 'greenhouse', 1, False), ('planting', None, 5, True),
        ])
        own_general = api_window(
            start_month=6, start_decade='early', end_month=6, end_decade='late',
        )
        self.assertEqual(effective([own_general]), [
            ('direct_sowing', None, 6, False), ('direct_sowing', 'polytunnel', 2, True),
            ('planting', None, 5, True),
        ])
        data = self.client.get(f'{CROPS_URL}{self.variety.id}/').data
        self.assertEqual(data['sowing_months_by_environment']['polytunnel'], [2, 3])
        self.assertEqual(data['sowing_months_by_environment']['open_field'], [6])

    def test_growing_environments_survive_history_and_restore(self):
        tunnel = api_window(unit='iso_week', start_week=8, end_week=12, environment='polytunnel')
        general = api_window(start_month=4, start_decade='early', end_month=5, end_decade='late')
        self.put_windows(self.general, [general, tunnel])
        revision = EntityRevision.objects.filter(
            entity_type='crop', object_id=self.general.id,
        ).order_by('-id').first()
        self.assertEqual(revision.snapshot['timing_windows'], [
            {key: value for key, value in general.items() if key != 'environment'}, tunnel,
        ])
        self.put_windows(self.general, [general])
        response = self.client.post(
            f'{CROPS_URL}{self.general.id}/restore/', {'history_id': revision.id}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['timing_windows'], [general, tunnel])

    def test_windows_never_count_as_a_library_divergence(self):
        self.general.is_modified_from_source = False
        self.general.save()
        self.put_windows(self.general, [api_window(unit='iso_week', start_week=10, end_week=12)])
        self.general.refresh_from_db()
        self.assertFalse(self.general.is_modified_from_source)


class TimingWindowImportTest(ProjectApiTestCase):
    def test_mixed_formats_in_one_column_preview_and_store_the_same_windows(self):
        values = ['04b-04c', 'Mitte April bis Ende April', 'KW10-14',
                  '04b-04c; W10-14; Mitte Mai']
        rows = [{'name': f'Mixed {index}', 'direct_sowing_windows': value}
                for index, value in enumerate(values)]
        results = self.preview(rows).data['results']
        for result, value in zip(results, values, strict=True):
            self.assertNotIn('timing_window_issues', result)
            self.assertEqual(result['import_data']['timing_windows'],
                             [window.as_dict() for window in
                              parse_timing_window_cell('direct_sowing', value)])
        self.assertEqual(self.apply(rows).data['created_count'], len(rows))
        for index, value in enumerate(values):
            crop = Crop.objects.get(name=f'Mixed {index}')
            self.assertEqual(
                [TimingWindow.from_model(row) for row in crop.timing_windows.order_by('position')],
                parse_timing_window_cell('direct_sowing', value),
            )

    def test_the_legacy_harvest_duration_column_distinguishes_numbers_and_windows(self):
        rows = [
            {'name': 'Kürbis', 'harvest_duration_days_text': 'Juli bis September'},
            {'name': 'Zucchini', 'harvest_duration_days_text': 'laufend'},
            {'name': 'Bohne', 'harvest_duration_days': 21},
            {'name': 'Mangold', 'harvest_duration_days': '14'},
            {'name': 'Lauch', 'harvest_duration_days': 10, 'harvest_windows': 'KW 50 bis 4'},
            {'name': 'Salat', 'harvest_duration_days_text': 'Juli', 'harvest_windows': 'August'},
        ]
        preview = self.preview([dict(row) for row in rows]).data['results']
        july_to_september = decade(7, 'early', 9, 'late', kind='harvest')
        self.assertEqual(preview[0]['import_data']['timing_windows'], [july_to_september.as_dict()])
        for result in preview:
            self.assertNotIn('timing_window_issues', result)

        response = self.apply([dict(row) for row in rows])
        self.assertEqual(response.data['created_count'], len(rows))
        pumpkin = Crop.objects.get(name='Kürbis')
        self.assertIsNone(pumpkin.harvest_duration_days)
        self.assertEqual(TimingWindow.from_model(pumpkin.timing_windows.get()), july_to_september)
        self.assertFalse(Crop.objects.get(name='Zucchini').timing_windows.exists())
        self.assertEqual(Crop.objects.get(name='Bohne').harvest_duration_days, 21)
        # A numeric string is days as well, never a window.
        chard = Crop.objects.get(name='Mangold')
        self.assertEqual(chard.harvest_duration_days, 14)
        self.assertFalse(chard.timing_windows.exists())
        leek = Crop.objects.get(name='Lauch')
        self.assertEqual(leek.harvest_duration_days, 10)
        self.assertEqual(
            TimingWindow.from_model(leek.timing_windows.get()), weeks(50, 4, 'harvest'),
        )
        self.assertEqual(
            TimingWindow.from_model(Crop.objects.get(name='Salat').timing_windows.get()),
            decade(8, 'early', 8, 'late', kind='harvest'),
        )

    def test_an_imported_sorte_keeps_inheriting_the_kinds_without_a_cell(self):
        species = CropSpecies.objects.create(name='Brassica oleracea')
        kultur = {
            'pre_cultivation_windows': 'Mitte Februar bis Ende März',
            'direct_sowing_windows': 'Anfang März bis Ende Mai; KW 30',
            'planting_windows': 'KW 44 bis 8; Mitte Juli',
            'harvest_windows': 'Anfang November bis Ende Februar; KW 50 bis 2',
        }
        rows = [
            {'name': 'Kohl', 'crop_species': species.pk, 'growth_duration_days': 70,
             'harvest_duration_days': 21, 'propagation_duration_days': 35, **kultur},
            {'name': 'Kohl', 'variety': 'Früh', 'crop_species': species.pk},
            {'name': 'Kohl', 'variety': 'Spät', 'crop_species': species.pk,
             'planting_windows': 'KW 20 bis 22', 'harvest_duration_days': 30},
        ]
        response = self.apply(rows)
        self.assertEqual(response.data['created_count'], 3, response.data)
        self.assertNotIn('timing_window_issues', response.data)

        expected_kultur = [
            window for kind, text in kultur.items()
            for window in parse_timing_window_cell(kind.removesuffix('_windows'), text)
        ]
        general = Crop.objects.exclude(variety__in=['Früh', 'Spät']).get(name='Kohl')
        self.assertCountEqual(
            [TimingWindow.from_model(row) for row in general.timing_windows.all()], expected_kultur,
        )
        early = self.client.get(f"{CROPS_URL}{Crop.objects.get(variety='Früh').pk}/").data
        self.assertEqual(early['timing_windows'], [])
        self.assertTrue(all(window['inherited'] for window in early['effective_timing_windows']))
        self.assertEqual(len(early['effective_timing_windows']), len(expected_kultur))
        self.assertEqual(early['effective_values']['harvest_duration_days'], 21)

        late = self.client.get(f"{CROPS_URL}{Crop.objects.get(variety='Spät').pk}/").data
        self.assertEqual(
            [(window['kind'], window['inherited']) for window in late['effective_timing_windows']],
            [('pre_cultivation', True), ('direct_sowing', True), ('direct_sowing', True),
             ('planting', False), ('harvest', True), ('harvest', True)],
        )
        self.assertEqual(late['harvest_duration_days'], 30)

    def preview(self, rows):
        return self.client.post(f'{CROPS_URL}import/preview/', rows, format='json')

    def apply(self, rows, confirm_updates=True):
        return self.client.post(
            f'{CROPS_URL}import/apply/', {'items': rows, 'confirm_updates': confirm_updates}, format='json',
        )

    def test_a_rejected_cell_is_reported_and_only_that_cell_is_dropped(self):
        row = {
            'name': 'Salat',
            'direct_sowing_windows': 'Anfang März bis Ende April; KW 30',
            'planting_windows': 'nach den Eisheiligen',
        }
        preview = self.preview([dict(row)])
        result = preview.data['results'][0]
        self.assertEqual(result['status'], 'create')
        self.assertEqual(result['timing_window_issues'], [{
            'field': 'planting_windows',
            'value': 'nach den Eisheiligen',
            'code': ERROR_NOT_RECOGNIZED,
            'message': result['timing_window_issues'][0]['message'],
        }])

        response = self.apply([dict(row)])
        self.assertEqual(response.data['created_count'], 1)
        self.assertEqual(response.data['timing_window_issues'][0]['index'], 0)
        crop = Crop.objects.get(name='Salat')
        self.assertEqual(
            [(window.kind, window.unit) for window in crop.timing_windows.order_by('position')],
            [('direct_sowing', 'decade'), ('direct_sowing', 'iso_week')],
        )

    def test_an_update_replaces_only_the_kinds_with_a_cell(self):
        CropTimingWindow.objects.create(
            crop=self.crop, kind='planting', unit='iso_week', start_week=28, end_week=30,
        )
        rows = [{'name': self.crop.name, 'direct_sowing_windows': 'März bis Mai'}]
        preview = self.preview([dict(rows[0])]).data['results'][0]
        self.assertEqual(preview['status'], 'update_candidate')
        window_diff = [change for change in preview['diff'] if change['field'] == 'direct_sowing_windows']
        self.assertEqual(len(window_diff), 1)
        self.assertEqual(window_diff[0]['current'], [])

        self.apply(rows)
        self.assertEqual(
            sorted(self.crop.timing_windows.values_list('kind', flat=True)),
            ['direct_sowing', 'planting'],
        )

    def test_export_text_imports_back_to_the_same_windows_in_every_language(self):
        windows = [
            decade(3, 'early', 4, 'late', kind='pre_cultivation'),
            decade(3, 'mid', 5, 'early', kind='direct_sowing'),
            weeks(19, 22, kind='planting'),
            decade(7, 'mid', 7, 'mid', kind='planting'),
            weeks(44, 8, kind='planting'),
            decade(7, 'early', 9, 'late', kind='harvest'),
            weeks(50, 4, kind='harvest'),
            decade(2, 'early', 3, 'late', kind='direct_sowing', environment='polytunnel'),
            weeks(8, 12, kind='direct_sowing', environment='polytunnel'),
            weeks(10, 14, kind='planting', environment='greenhouse'),
            decade(11, 'mid', 2, 'early', kind='harvest', environment='open_field'),
        ]
        for language in LANGUAGES:
            with self.subTest(language=language):
                Crop.objects.filter(name=f'Kohl {language}').delete()
                row = {'name': f'Kohl {language}'}
                for kind in ('pre_cultivation', 'direct_sowing', 'planting', 'harvest'):
                    row[f'{kind}_windows'] = format_windows(
                        [window for window in windows if window.kind == kind], language,
                    )
                response = self.apply([row])
                self.assertNotIn('timing_window_issues', response.data)
                crop = Crop.objects.get(name=f'Kohl {language}')
                stored = [TimingWindow.from_model(row) for row in crop.timing_windows.order_by('kind', 'position')]
                self.assertEqual(
                    sorted(stored, key=lambda window: (window.kind, str(window.as_dict()))),
                    sorted(windows, key=lambda window: (window.kind, str(window.as_dict()))),
                )


class PlanningWindowsTestCase(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.crop.growth_duration_days = 60
        self.crop.propagation_duration_days = 28
        self.crop.cultivation_types = ['pre_cultivation', 'direct_sowing']
        self.crop.save()

    def add_windows(self, *windows):
        self.crop.pending_timing_windows = list(windows)
        self.crop.save()


class TimingWindowPlanningHintTest(PlanningWindowsTestCase):

    def findings_for(self, cultivation_type, planting_date):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=self.crop, bed=self.bed,
            planting_date=planting_date, cultivation_type=cultivation_type, area_usage_sqm=2,
        )
        data = self.client.get(f'/openfarmplanner/api/planting-plans/{plan.id}/').data
        return [(finding['kind'], finding['date']) for finding in data['timing_window_findings']]

    def test_no_windows_means_no_hint(self):
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 8, 1)), [])

    def test_direct_sowing_checks_the_sowing_date(self):
        self.add_windows(decade(3, 'early', 5, 'late'))
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 4, 1)), [])
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 8, 1)), [('direct_sowing', '2026-08-01')])

    def test_own_propagation_checks_the_sowing_and_the_planting_date_each_against_its_window(self):
        self.add_windows(
            decade(3, 'early', 3, 'late', kind='pre_cultivation'),
            weeks(17, 19, kind='planting'),
        )
        # Planted 2026-04-22 (week 17), sown 2026-03-25: both inside.
        self.assertEqual(self.findings_for('pre_cultivation', date(2026, 4, 22)), [])
        # Planted 2026-04-29 (week 18): fine, but sown 2026-04-01, after the Anzucht window.
        self.assertEqual(
            self.findings_for('pre_cultivation', date(2026, 4, 29)),
            [('pre_cultivation', '2026-04-01')],
        )
        # Planted 2026-06-01, sown 2026-05-04: one hint per date.
        self.assertEqual(
            self.findings_for('pre_cultivation', date(2026, 6, 1)),
            [('pre_cultivation', '2026-05-04'), ('planting', '2026-06-01')],
        )

    def test_own_propagation_checks_the_sowing_date_without_planting_windows(self):
        self.add_windows(decade(3, 'early', 3, 'late', kind='pre_cultivation'))
        # Planted 2026-04-15: sown 2026-03-18, inside the Anzucht window.
        self.assertEqual(self.findings_for('pre_cultivation', date(2026, 4, 15)), [])
        # Planted 2026-04-29: sown 2026-04-01, outside it.
        self.assertEqual(
            self.findings_for('pre_cultivation', date(2026, 4, 29)),
            [('pre_cultivation', '2026-04-01')],
        )

    def test_bought_in_plants_only_check_the_planting_date(self):
        self.add_windows(
            decade(3, 'early', 3, 'late', kind='pre_cultivation'),
            weeks(17, 19, kind='planting'),
        )
        self.assertEqual(self.findings_for('purchased_transplant', date(2026, 4, 29)), [])
        self.assertEqual(
            self.findings_for('purchased_transplant', date(2026, 6, 1)),
            [('planting', '2026-06-01')],
        )
        # Without Pflanzung windows bought-in plants get no hint, even with Anzucht windows.
        self.add_windows(decade(3, 'early', 3, 'late', kind='pre_cultivation'))
        self.assertEqual(self.findings_for('purchased_transplant', date(2026, 6, 1)), [])

    def test_the_harvest_start_is_never_checked(self):
        self.add_windows(
            decade(3, 'early', 5, 'late'), decade(8, 'early', 9, 'late', kind='harvest'),
        )
        # 2026-05-01 + 60 days growth = 2026-06-30. Hints cover only sowing and transplanting.
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 5, 1)), [])

    def test_reference_only_leaves_exact_dates_unknown_until_the_plan_has_explicit_dates(self):
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.expected_yield = 2
        self.crop.harvest_method = 'per_sqm'
        self.add_windows(
            decade(3, 'early', 5, 'late'), decade(7, 'early', 9, 'late', kind='harvest'),
        )
        endpoint = '/openfarmplanner/api/planting-plans/'
        data = {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'planting_date': '2026-04-15', 'cultivation_type': 'direct_sowing', 'area_usage_sqm': 2,
        }
        response = self.client.post(endpoint, data, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        plan_id = response.data['id']
        self.assertIsNone(response.data['harvest_date'])
        self.assertIsNone(response.data['harvest_end_date'])
        tasks = Task.objects.filter(planting_plan_id=plan_id, source_key__endswith=':harvest_start')
        self.assertFalse(tasks.exists())
        forecast = build_yield_forecast(self.project, 'de', iso_year=None, season=self.season)
        self.assertEqual(forecast['weeks'], [])
        self.assertEqual(len(forecast['incomplete_plans']), 1)

        payload = {
            'planned_harvest_start_date': '2026-07-12', 'planned_harvest_end_date': '2026-08-02',
        }
        response = self.client.patch(f'{endpoint}{plan_id}/', payload, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.json()['harvest_date'], '2026-07-12')
        self.assertEqual(response.json()['harvest_end_date'], '2026-08-02')
        self.assertTrue(response.data['harvest_date_is_explicit'])
        self.assertTrue(response.data['harvest_end_date_is_explicit'])
        self.assertEqual(tasks.get().due_date, date(2026, 7, 12))
        forecast = build_yield_forecast(self.project, 'de', iso_year=None, season=self.season)
        self.assertTrue(forecast['weeks'])
        self.assertEqual(forecast['incomplete_plans'], [])

        response = self.client.patch(f'{endpoint}{plan_id}/', {
            'actual_harvest_start_date': '2026-07-15',
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        response = self.client.patch(f'{endpoint}{plan_id}/', dict.fromkeys(payload), format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data['harvest_date'])
        self.assertIsNone(response.data['harvest_end_date'])
        self.assertEqual(response.json()['actual_harvest_start_date'], '2026-07-15')
        self.assertEqual(tasks.get().status, 'cancelled')

    def test_explicit_plan_dates_and_reset_do_not_change_duration_based_calculation(self):
        self.crop.harvest_duration_days = 14
        self.add_windows(decade(8, 'early', 10, 'late', kind='harvest'))
        endpoint = '/openfarmplanner/api/planting-plans/'
        response = self.client.post(endpoint, {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'planting_date': '2026-05-01', 'cultivation_type': 'direct_sowing', 'area_usage_sqm': 2,
            'planned_harvest_start_date': '2026-07-01',
            'planned_harvest_end_date': '2026-07-15',
        }, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.json()['harvest_date'], '2026-07-01')
        self.assertEqual(response.json()['harvest_end_date'], '2026-07-15')
        url = f'{endpoint}{response.data["id"]}/'
        for field, value, code in (
            ('planned_harvest_start_date', '2026-04-30', 'planned_harvest_before_planting'),
            ('planned_harvest_end_date', '2026-06-30', 'planned_harvest_wrong_order'),
            ('planting_date', '2026-07-02', 'planned_harvest_before_planting'),
        ):
            invalid = self.client.patch(url, {field: value}, format='json')
            self.assertEqual(invalid.status_code, 400, invalid.data)
            self.assertEqual(invalid.data['code'], code)
            self.assertEqual(self.client.get(url).json()['harvest_date'], '2026-07-01')
        moved = self.client.patch(url, {'planting_date': '2026-05-04'}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.json()['harvest_date'], '2026-07-01')
        self.assertEqual(moved.json()['harvest_end_date'], '2026-07-15')
        reset = self.client.patch(url, {
            'planned_harvest_start_date': None, 'planned_harvest_end_date': None,
        }, format='json')
        self.assertEqual(reset.status_code, 200, reset.data)
        self.assertEqual(reset.json()['harvest_date'], '2026-07-03')
        self.assertEqual(reset.json()['harvest_end_date'], '2026-07-17')
        self.assertFalse(reset.data['harvest_date_is_explicit'])
        self.assertFalse(reset.data['harvest_end_date_is_explicit'])

    def test_a_window_across_new_year_is_resolved_in_the_dates_year(self):
        self.add_windows(decade(11, 'early', 2, 'late', kind='direct_sowing'))
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 1, 20)), [])
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 11, 20)), [])
        self.assertEqual(self.findings_for('direct_sowing', date(2026, 3, 5)), [('direct_sowing', '2026-03-05')])

    def test_a_sorte_is_checked_against_its_inherited_windows(self):
        species = CropSpecies.objects.create(name='Lactuca sativa')
        self.crop.crop_species = species
        self.crop.save()
        variety = Crop.objects.create(
            name=self.crop.name, variety='Grün', project=self.project, crop_species=species,
        )
        self.add_windows(decade(3, 'early', 5, 'late'))
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=variety, bed=self.bed,
            planting_date=date(2026, 9, 1), cultivation_type='direct_sowing', area_usage_sqm=2,
        )
        data = self.client.get(f'/openfarmplanner/api/planting-plans/{plan.id}/').data
        self.assertEqual([finding['kind'] for finding in data['timing_window_findings']], ['direct_sowing'])

    def test_live_check_for_an_unsaved_plan(self):
        self.add_windows(decade(3, 'early', 5, 'late'))
        url = '/openfarmplanner/api/planting-plans/timing-window-check/'
        response = self.client.get(url, {
            'crop_id': self.crop.id, 'planting_date': '2026-08-01', 'cultivation_type': 'direct_sowing',
        })
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            [(finding['kind'], finding['date']) for finding in response.data['timing_window_findings']],
            [('direct_sowing', '2026-08-01')],
        )
        self.assertEqual(self.client.get(url, {'crop_id': self.crop.id}).status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            self.client.get(url, {'crop_id': self.crop.id, 'planting_date': '2026-02-30'}).status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.get(url, {'crop_id': 999999, 'planting_date': '2026-08-01'}).status_code,
            status.HTTP_404_NOT_FOUND,
        )


class TimingWindowEnvironmentPlanningTest(PlanningWindowsTestCase):
    """The parcel's growing environment selects the windows a plan is checked against."""

    def set_environment(self, environment):
        self.field.cultivation_environment = environment
        self.field.save()

    def hints(self, cultivation_type, planting_date, crop=None):
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.season, crop=crop or self.crop, bed=self.bed,
            planting_date=planting_date, cultivation_type=cultivation_type, area_usage_sqm=2,
        )
        data = self.client.get(f'/openfarmplanner/api/planting-plans/{plan.id}/').data
        plan.refresh_from_db()
        self.assertEqual(plan.planting_date, planting_date)
        return [
            (finding['kind'], finding['date'], finding['environment'])
            for finding in data['timing_window_findings']
        ]

    def test_environment_windows_replace_the_general_ones_per_kind(self):
        self.add_windows(
            decade(4, 'early', 5, 'late'),
            decade(2, 'early', 3, 'late', environment='polytunnel'),
            decade(11, 'early', 1, 'late', environment='polytunnel'),
        )
        march, april, january = date(2026, 3, 10), date(2026, 4, 15), date(2026, 1, 20)
        self.assertEqual(
            self.hints('direct_sowing', march), [('direct_sowing', '2026-03-10', None)],
        )
        self.assertEqual(self.hints('direct_sowing', april), [])

        self.set_environment('polytunnel')
        self.assertEqual(self.hints('direct_sowing', march), [])
        self.assertEqual(self.hints('direct_sowing', january), [])
        self.assertEqual(
            self.hints('direct_sowing', april), [('direct_sowing', '2026-04-15', 'polytunnel')],
        )

        # No open-field window: the general ones apply.
        self.set_environment('open_field')
        self.assertEqual(
            self.hints('direct_sowing', march), [('direct_sowing', '2026-03-10', None)],
        )
        self.assertEqual(self.hints('direct_sowing', april), [])

    def test_the_derived_propagation_date_is_checked_against_the_tunnel_window(self):
        self.add_windows(
            decade(3, 'early', 3, 'late', kind='pre_cultivation'),
            decade(2, 'early', 2, 'late', kind='pre_cultivation', environment='polytunnel'),
        )
        # Planted 2026-03-15 after 28 days of propagation: sown 2026-02-15.
        planting = date(2026, 3, 15)
        self.set_environment('polytunnel')
        self.assertEqual(self.hints('pre_cultivation', planting), [])
        self.set_environment('open_field')
        self.assertEqual(
            self.hints('pre_cultivation', planting), [('pre_cultivation', '2026-02-15', None)],
        )

    def test_a_tunnel_planting_window_without_a_tunnel_propagation_window(self):
        self.add_windows(
            decade(3, 'early', 3, 'late', kind='pre_cultivation'),
            weeks(10, 12, kind='planting', environment='polytunnel'),
        )
        # In the tunnel the planting date is checked against the tunnel window and
        # the sowing date against the general one, as there is no tunnel window for it.
        self.set_environment('polytunnel')
        self.assertEqual(
            self.hints('pre_cultivation', date(2026, 3, 16)),
            [('pre_cultivation', '2026-02-16', None)],
        )
        self.assertEqual(
            self.hints('pre_cultivation', date(2026, 4, 20)),
            [('planting', '2026-04-20', 'polytunnel')],
        )
        # In the open field there is no planting window: the sowing date, the
        # planting date minus the propagation duration, meets the general one.
        self.set_environment('open_field')
        self.assertEqual(self.hints('pre_cultivation', date(2026, 4, 20)), [])
        self.assertEqual(
            self.hints('pre_cultivation', date(2026, 5, 10)),
            [('pre_cultivation', '2026-04-12', None)],
        )

    def test_only_environment_windows_give_no_hint_elsewhere(self):
        self.add_windows(decade(2, 'early', 3, 'late', environment='polytunnel'))
        for environment in (None, 'open_field', 'greenhouse'):
            with self.subTest(environment=environment):
                self.set_environment(environment)
                self.assertEqual(self.hints('direct_sowing', date(2026, 8, 1)), [])
        self.set_environment('polytunnel')
        self.assertEqual(
            self.hints('direct_sowing', date(2026, 8, 1)),
            [('direct_sowing', '2026-08-01', 'polytunnel')],
        )

    def test_a_sorte_uses_the_inherited_tunnel_window(self):
        species = CropSpecies.objects.create(name='Lactuca sativa')
        self.crop.crop_species = species
        self.crop.save()
        variety = Crop.objects.create(
            name=self.crop.name, variety='Grün', project=self.project, crop_species=species,
        )
        self.add_windows(
            decade(4, 'early', 5, 'late'), decade(2, 'early', 3, 'late', environment='polytunnel'),
        )
        self.set_environment('polytunnel')
        self.assertEqual(self.hints('direct_sowing', date(2026, 3, 1), crop=variety), [])
        self.assertEqual(
            self.hints('direct_sowing', date(2026, 4, 15), crop=variety),
            [('direct_sowing', '2026-04-15', 'polytunnel')],
        )

    def test_the_live_check_uses_the_chosen_bed_or_parcel(self):
        self.add_windows(
            decade(4, 'early', 5, 'late'), decade(2, 'early', 3, 'late', environment='polytunnel'),
        )
        self.set_environment('polytunnel')
        other_project_bed = Bed.objects.create(
            name='Fremd', field=Field.objects.create(
                name='Fremd',
                location=Location.objects.create(name='Fremd', project=self.other_project()),
                project=self.other_project(), cultivation_environment='polytunnel',
            ),
            area_sqm=10, project=self.other_project(),
        )
        url = '/openfarmplanner/api/planting-plans/timing-window-check/'
        base = {
            'crop_id': self.crop.id, 'planting_date': '2026-03-10',
            'cultivation_type': 'direct_sowing',
        }

        def kinds(**params):
            response = self.client.get(url, {**base, **params})
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            return [
                (finding['kind'], finding['environment'])
                for finding in response.data['timing_window_findings']
            ]

        self.assertEqual(kinds(), [('direct_sowing', None)])
        self.assertEqual(kinds(bed_id=self.bed.id), [])
        self.assertEqual(kinds(parcel_id=self.field.id), [])
        # A bed of another project is not looked up: the general windows apply.
        self.assertEqual(kinds(bed_id=other_project_bed.id), [('direct_sowing', None)])
        invalid = self.client.get(url, {**base, 'bed_id': 'x'})
        self.assertEqual(invalid.status_code, status.HTTP_400_BAD_REQUEST)

    def other_project(self):
        from farm.models import Project

        project, _created = Project.objects.get_or_create(
            name='Other', slug='other-environment-project',
        )
        return project
