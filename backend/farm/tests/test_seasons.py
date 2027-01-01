"""Tests for the seasons domain: label computation, pattern math, CRUD, copy-data, and setup."""

from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from unittest.mock import patch

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import connection, transaction
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    Season,
    SeasonPattern,
    Task,
)
from farm.services.bed_capacity import CropLayoutCapacityConflict
from farm.services.demo_project import demo_current_year, populate_demo_project
from farm.services.hint_test_project import populate_hint_test_project
from farm.services.seasons import (
    add_months,
    analyze_period_transition,
    assign_unassigned_planting_plans,
    compute_custom_season_period,
    compute_due_season_period,
    compute_manual_season_period,
    compute_period_containing,
    compute_preview_periods,
    compute_season_period,
    copy_planting_plans,
    distribute_planting_plans,
    find_due_but_missing_season,
    whole_year_offset_into_period,
)
from farm.tests.api_base import ProjectApiTestCase


class SeasonLabelTest(ProjectApiTestCase):
    def test_calendar_year_label(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.assertEqual(season.label, '2026')

    def test_split_year_label(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        self.assertEqual(season.label, '25/26')

    def test_partial_year_within_one_calendar_year_uses_four_digit_label(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2026, 12, 31),
        )
        self.assertEqual(season.label, '2026')

    def test_custom_label_overrides_computed(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
            custom_label='Vor der Renovierung',
        )
        self.assertEqual(season.label, 'Vor der Renovierung')
        self.assertEqual(season.computed_label, '2026')


class SeasonPatternMathTest(ProjectApiTestCase):
    def test_compute_season_period_clamps_short_month(self):
        pattern = SeasonPattern(project=self.project, start_day=31, start_month=2)
        start_date, end_date = compute_season_period(pattern, 2026)
        self.assertEqual(start_date, date(2026, 2, 28))
        self.assertEqual(end_date, date(2027, 2, 27))

    def test_compute_period_containing_before_and_after_start(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=9)
        before_start = compute_period_containing(pattern, date(2026, 3, 1))
        self.assertEqual(before_start, (date(2025, 9, 1), date(2026, 8, 31)))
        after_start = compute_period_containing(pattern, date(2026, 10, 1))
        self.assertEqual(after_start, (date(2026, 9, 1), date(2027, 8, 31)))

    def test_preview_periods_mark_current(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=1)
        periods = compute_preview_periods(pattern, date(2026, 6, 1))
        self.assertEqual([period['is_current'] for period in periods], [False, True, False])
        self.assertEqual(periods[1]['start_date'], date(2026, 1, 1))
        self.assertEqual(periods[1]['end_date'], date(2026, 12, 31))

    def test_next_suggestion_follows_latest_season_independent_of_today(self):
        SeasonPattern.objects.update_or_create(
            project=self.project,
            defaults={'start_day': 1, 'start_month': 9},
        )
        Season.objects.create(
            project=self.project,
            start_date=date(2024, 9, 1),
            end_date=date(2025, 8, 31),
        )
        Season.objects.create(
            project=self.project,
            start_date=date(2025, 9, 1),
            end_date=date(2026, 8, 31),
        )

        suggestion = find_due_but_missing_season(self.project, today=date(2026, 2, 1))

        self.assertEqual(suggestion, (date(2026, 9, 1), date(2027, 8, 31)))

    def test_next_suggestion_advances_after_future_season_is_created(self):
        SeasonPattern.objects.update_or_create(
            project=self.project,
            defaults={'start_day': 1, 'start_month': 9},
        )
        Season.objects.create(
            project=self.project,
            start_date=date(2025, 9, 1),
            end_date=date(2026, 8, 31),
        )
        Season.objects.create(
            project=self.project,
            start_date=date(2026, 9, 1),
            end_date=date(2027, 8, 31),
        )

        suggestion = find_due_but_missing_season(self.project, today=date(2026, 2, 1))

        self.assertEqual(suggestion, (date(2027, 9, 1), date(2028, 8, 31)))


class SeasonTransitionMathTest(ProjectApiTestCase):
    def test_custom_season_period_snaps_to_next_pattern_start(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=1)
        start_date, end_date = compute_custom_season_period(pattern, date(2026, 4, 15))
        self.assertEqual(start_date, date(2026, 4, 15))
        self.assertEqual(end_date, date(2026, 12, 31))

    def test_custom_season_period_from_pattern_start_runs_a_full_year(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=9)
        start_date, end_date = compute_custom_season_period(pattern, date(2026, 9, 1))
        self.assertEqual(end_date, date(2027, 8, 31))

    def test_manual_season_period_runs_through_the_following_full_pattern_period(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=1)
        start_date, end_date = compute_manual_season_period(pattern, date(2026, 9, 1))
        self.assertEqual(start_date, date(2026, 9, 1))
        self.assertEqual(end_date, date(2027, 12, 31))

    def test_manual_season_period_from_a_grid_start_still_absorbs_one_more_year(self):
        pattern = SeasonPattern(project=self.project, start_day=1, start_month=9)
        _, end_date = compute_manual_season_period(pattern, date(2026, 5, 1))
        self.assertEqual(end_date, date(2027, 8, 31))

    def test_manual_season_period_from_an_exact_mid_month_start(self):
        # An exact start that is not a first of month (#1728), across the year end
        # and into a leap year; the frontend mirror is pinned to the same cases.
        january = SeasonPattern(project=self.project, start_day=1, start_month=1)
        self.assertEqual(
            compute_manual_season_period(january, date(2026, 12, 15)),
            (date(2026, 12, 15), date(2027, 12, 31)),
        )
        march = SeasonPattern(project=self.project, start_day=1, start_month=3)
        self.assertEqual(
            compute_manual_season_period(march, date(2027, 2, 15)),
            (date(2027, 2, 15), date(2028, 2, 29)),
        )

    def test_whole_year_offset_into_period_picks_the_year_that_fits(self):
        # Same calendar-year target: April plan -> the following April.
        self.assertEqual(
            whole_year_offset_into_period(date(2026, 4, 1), date(2028, 1, 1), date(2028, 12, 31)),
            2,
        )
        # Sep-Aug target: an April plan belongs to the second calendar year of it.
        self.assertEqual(
            whole_year_offset_into_period(date(2025, 4, 1), date(2026, 9, 1), date(2027, 8, 31)),
            2,
        )
        # A month the short target never covers lands just outside (then dropped).
        offset = whole_year_offset_into_period(date(2025, 9, 1), date(2026, 1, 1), date(2026, 4, 30))
        self.assertEqual(offset, 0)

    def test_analyze_period_transition_detects_gap_overlap_and_seam(self):
        self.assertIsNone(analyze_period_transition(date(2026, 8, 31), date(2026, 9, 1)))
        gap = analyze_period_transition(date(2026, 8, 31), date(2026, 10, 1))
        self.assertEqual(
            gap,
            {'kind': 'gap', 'start_date': date(2026, 9, 1), 'end_date': date(2026, 9, 30)},
        )
        overlap = analyze_period_transition(date(2026, 8, 31), date(2026, 6, 1))
        self.assertEqual(
            overlap,
            {'kind': 'overlap', 'start_date': date(2026, 6, 1), 'end_date': date(2026, 8, 31)},
        )


class SeasonGapDecisionApiTest(ProjectApiTestCase):
    def _set_pattern(self, day: int, month: int) -> None:
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': day, 'start_month': month},
        )

    def test_transition_input_errors_use_structured_codes(self):
        invalid_date = self.client.get(
            '/openfarmplanner/api/seasons/creation-options/',
            {'manual_start_date': 'not-a-date'},
        )
        self.assertEqual(invalid_date.status_code, 400)
        self.assertEqual(invalid_date.data['code'], 'invalid_manual_start_date')

        not_applicable = self.client.post('/openfarmplanner/api/seasons/create-transition/', {})
        self.assertEqual(not_applicable.status_code, 400)
        self.assertEqual(not_applicable.data['code'], 'season_transition_not_applicable')

        self._set_pattern(1, 1)
        Season.objects.create(
            project=self.project,
            start_date=date(2025, 1, 1),
            end_date=date(2025, 12, 31),
        )
        not_required = self.client.post('/openfarmplanner/api/seasons/create-transition/', {})
        self.assertEqual(not_required.status_code, 400)
        self.assertEqual(not_required.data['code'], 'season_transition_not_required')

    def test_pattern_preview_includes_reference_season_and_gap_row(self):
        self._set_pattern(1, 1)
        Season.objects.create(
            project=self.project, start_date=date(2024, 9, 1), end_date=date(2025, 8, 31),
        )

        response = self.client.get(
            '/openfarmplanner/api/season-pattern/preview/', {'start_day': 1, 'start_month': 1},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['reference_season']['start_date'], '2024-09-01')
        self.assertEqual(response.data['transition']['kind'], 'gap')
        self.assertEqual(response.data['transition']['start_date'], '2025-09-01')
        self.assertEqual(response.data['transition']['end_date'], '2025-12-31')
        self.assertTrue(response.data['periods'])

    def test_pattern_preview_has_no_transition_without_seasons(self):
        self._set_pattern(1, 1)
        response = self.client.get('/openfarmplanner/api/season-pattern/preview/')
        self.assertIsNone(response.data['reference_season'])
        self.assertIsNone(response.data['transition'])

    def test_creation_options_reports_gap_and_bridging_periods(self):
        self._set_pattern(1, 9)
        Season.objects.create(
            project=self.project, start_date=date(2024, 9, 1), end_date=date(2025, 3, 31),
        )

        response = self.client.get('/openfarmplanner/api/seasons/creation-options/')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['last_season']['end_date'], '2025-03-31')
        self.assertEqual(response.data['due_period']['start_date'], '2025-09-01')
        self.assertEqual(response.data['transition']['kind'], 'gap')
        self.assertEqual(response.data['seamless_period'], {
            'start_date': '2025-04-01', 'end_date': '2025-08-31',
        })

    def test_creation_options_reports_manual_overlap_without_adjusting_the_date(self):
        self._set_pattern(1, 1)
        Season.objects.create(
            project=self.project, start_date=date(2025, 4, 1), end_date=date(2026, 3, 31),
        )

        response = self.client.get(
            '/openfarmplanner/api/seasons/creation-options/',
            {'manual_start_date': '2026-01-01'},
        )

        self.assertEqual(response.status_code, 200)
        # The regular suggestion skips to the first non-overlapping pattern
        # period. The explicitly entered date is preserved and its overlap is
        # reported for the user to resolve rather than silently corrected.
        self.assertEqual(response.data['due_period'], {
            'start_date': '2027-01-01', 'end_date': '2027-12-31',
        })
        self.assertEqual(response.data['manual_period']['start_date'], '2026-01-01')
        self.assertEqual(response.data['manual_residual'], {
            'kind': 'overlap', 'start_date': '2026-01-01', 'end_date': '2026-03-31',
        })

    def test_creation_options_manual_start_reports_residual_gap(self):
        self._set_pattern(1, 9)
        Season.objects.create(
            project=self.project, start_date=date(2024, 9, 1), end_date=date(2025, 3, 31),
        )

        response = self.client.get(
            '/openfarmplanner/api/seasons/creation-options/', {'manual_start_date': '2025-05-01'},
        )

        # The manual season closes the gap from the chosen start and then runs
        # through the end of the following full pattern period (Sep 2025 - Aug
        # 2026), so copied plans land back in range.
        self.assertEqual(response.data['manual_period'], {
            'start_date': '2025-05-01', 'end_date': '2026-08-31',
        })
        self.assertEqual(response.data['manual_residual'], {
            'kind': 'gap', 'start_date': '2025-04-01', 'end_date': '2025-04-30',
        })

    def test_creation_options_manual_start_closing_the_gap_has_no_residual(self):
        self._set_pattern(1, 9)
        Season.objects.create(
            project=self.project, start_date=date(2024, 9, 1), end_date=date(2025, 3, 31),
        )

        response = self.client.get(
            '/openfarmplanner/api/seasons/creation-options/', {'manual_start_date': '2025-04-01'},
        )

        self.assertIsNone(response.data['manual_residual'])

    def test_create_transition_distributes_plans_across_both_new_seasons(self):
        self._set_pattern(1, 1)
        last_season = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        # One plan per month across the source season (Sep 2025 – Aug 2026).
        months = [(2025, m) for m in (9, 10, 11, 12)] + [(2026, m) for m in range(1, 9)]
        for year, month in months:
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season=last_season, planting_date=date(year, month, 15),
            )

        response = self.client.post(
            '/openfarmplanner/api/seasons/create-transition/', {'copy': True},
        )

        self.assertEqual(response.status_code, 201, getattr(response, 'data', None))
        transition = Season.objects.get(pk=response.data['transition_season']['id'])
        followup = Season.objects.get(pk=response.data['followup_season']['id'])
        self.assertEqual((transition.start_date, transition.end_date), (date(2026, 9, 1), date(2026, 12, 31)))
        self.assertEqual((followup.start_date, followup.end_date), (date(2027, 1, 1), date(2027, 12, 31)))

        transition_dates = sorted(PlantingPlan.objects.filter(season=transition).values_list('planting_date', flat=True))
        followup_dates = sorted(PlantingPlan.objects.filter(season=followup).values_list('planting_date', flat=True))
        self.assertEqual(transition_dates, [date(2026, m, 15) for m in (9, 10, 11, 12)])
        self.assertEqual(followup_dates, [date(2027, m, 15) for m in range(1, 9)])
        self.assertEqual(response.data['transition_copied_count'], 4)
        self.assertEqual(response.data['followup_copied_count'], 8)
        self.assertEqual(response.data['skipped_count'], 0)
        # Every source plan landed in exactly one of the two seasons.
        self.assertEqual(len(transition_dates) + len(followup_dates), len(months))
        source_ids = set(last_season.planting_plans.values_list('pk', flat=True))
        copied_source_ids = set(PlantingPlan.objects.filter(
            season__in=[transition, followup], copied_from_plan_id__isnull=False,
        ).values_list('copied_from_plan_id', flat=True))
        self.assertEqual(copied_source_ids, source_ids)

    def test_create_transition_resurrecting_seasons_restores_their_planting_plans(self):
        self._set_pattern(1, 1)
        last_season = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        for planting_date in (date(2025, 10, 15), date(2025, 11, 15), date(2026, 3, 15)):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season=last_season, planting_date=planting_date,
            )

        first = self.client.post('/openfarmplanner/api/seasons/create-transition/', {'copy': True})
        self.assertEqual(first.status_code, 201, getattr(first, 'data', None))
        transition_id = first.data['transition_season']['id']
        followup_id = first.data['followup_season']['id']
        plans_by_season = {
            transition_id: sorted(
                PlantingPlan.objects.filter(season_id=transition_id).values_list('pk', flat=True)
            ),
            followup_id: sorted(
                PlantingPlan.objects.filter(season_id=followup_id).values_list('pk', flat=True)
            ),
        }
        self.assertTrue(plans_by_season[transition_id] and plans_by_season[followup_id])

        # Delete both new seasons (hard-deletes their plans), leaving the gap.
        self.client.delete(f'/openfarmplanner/api/seasons/{transition_id}/')
        self.client.delete(f'/openfarmplanner/api/seasons/{followup_id}/')
        self.assertEqual(PlantingPlan.objects.exclude(season=last_season).count(), 0)

        # Re-running the transition flow resurrects both seasons AND brings
        # their previously contained plans back with their original ids.
        second = self.client.post('/openfarmplanner/api/seasons/create-transition/', {})
        self.assertEqual(second.status_code, 201, getattr(second, 'data', None))
        self.assertEqual(second.data['transition_season']['id'], transition_id)
        self.assertEqual(second.data['followup_season']['id'], followup_id)
        for season_id, plan_ids in plans_by_season.items():
            self.assertEqual(
                sorted(
                    PlantingPlan.objects.filter(season_id=season_id).values_list('pk', flat=True)
                ),
                plan_ids,
            )

    def test_creation_options_reports_copy_preview_for_each_option(self):
        self._set_pattern(1, 1)
        last_season = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        for planting_date in (date(2025, 10, 15), date(2025, 12, 20), date(2026, 3, 1)):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season=last_season, planting_date=planting_date,
            )

        response = self.client.get('/openfarmplanner/api/seasons/creation-options/')

        self.assertEqual(response.data['seamless_period'], {
            'start_date': '2026-09-01', 'end_date': '2026-12-31',
        })
        self.assertEqual(response.data['due_period']['start_date'], '2027-01-01')
        self.assertEqual(response.data['copy_source_season_id'], last_season.pk)
        self.assertEqual(response.data['copy_source_label'], last_season.label)
        preview = response.data['copy_preview']
        # Bridged routing: 2 of 3 plans land in the transition season, 1 in the
        # follow-up season, none are lost.
        self.assertEqual(preview['transition'], {'total': 3, 'copied': 2, 'skipped': 0})
        self.assertEqual(preview['transition_followup'], {'total': 3, 'copied': 1, 'skipped': 0})
        # Adopting the due period shifts each plan into 2027 by its own month,
        # so all three fit even though they span two calendar years in the source.
        self.assertEqual(preview['adopt'], {'total': 3, 'copied': 3, 'skipped': 0})

    def test_creation_options_manual_start_copies_every_plan_of_the_last_season(self):
        self._set_pattern(1, 1)
        last_season = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        # Plans spread across the whole source season, including spring months
        # that a short Sep-Dec transition season could never hold.
        for planting_date in (date(2025, 10, 15), date(2026, 3, 1), date(2026, 6, 20)):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season=last_season, planting_date=planting_date,
            )

        response = self.client.get(
            '/openfarmplanner/api/seasons/creation-options/',
            {'manual_start_date': '2026-09-01'},
        )

        self.assertEqual(response.data['manual_period'], {
            'start_date': '2026-09-01', 'end_date': '2027-12-31',
        })
        self.assertEqual(
            response.data['copy_preview']['manual'],
            {'total': 3, 'copied': 3, 'skipped': 0},
        )

        for start_date, eligible in (('2027-09-01', True), ('2026-08-01', False)):
            with self.subTest(start_date=start_date):
                options = self.client.get(
                    '/openfarmplanner/api/seasons/creation-options/',
                    {'manual_start_date': start_date},
                )
                self.assertEqual(options.data['copy_preview']['manual'] is not None, eligible)
                self.assertEqual(bool(options.data['copy_sources']['manual']), eligible)
                self.assertFalse(options.data['copy_is_preceding_source']['manual'])

    def test_transition_actual_date_preview_matches_the_split_and_preserves_originals(self):
        self._set_pattern(1, 1)
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        observed = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2025, 10, 15),
            actual_sowing_date=date(2026, 3, 1),
            harvest_date=date(2026, 4, 10), harvest_date_is_explicit=True,
            recorded_harvest_end_date=date(2026, 4, 20),
        )
        planned = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2025, 11, 2),
            harvest_date=date(2025, 11, 20), harvest_date_is_explicit=True,
        )
        url = '/openfarmplanner/api/seasons/'
        before = self.client.get(f'{url}creation-options/')
        preview = self.client.get(f'{url}creation-options/', {'use_actual_dates': 'true'})
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(before.data['copy_preview']['transition']['copied'], 2)
        self.assertEqual(preview.data['copy_preview']['transition']['copied'], 1)
        self.assertEqual(preview.data['copy_preview']['transition_followup']['copied'], 1)
        self.assertEqual(preview.data['copy_source_season_id'], source.pk)

        payload = {'copy': True, 'source_season_id': source.pk, 'use_actual_dates': True}
        result = self.client.post(f'{url}create-transition/', payload)
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data['transition_copied_count'], 1)
        self.assertEqual(result.data['followup_copied_count'], 1)
        transition = PlantingPlan.objects.get(season_id=result.data['transition_season']['id'])
        followup = PlantingPlan.objects.get(season_id=result.data['followup_season']['id'])
        self.assertEqual(transition.planting_date, date(2026, 11, 2))
        self.assertEqual(transition.harvest_date, date(2026, 11, 20))
        self.assertEqual(transition.copied_from_plan_id, planned.pk)
        self.assertEqual(followup.planting_date, date(2027, 3, 1))
        self.assertEqual(followup.harvest_date, date(2027, 4, 10))
        self.assertEqual(followup.harvest_end_date, date(2027, 4, 20))
        self.assertEqual(followup.copied_from_plan_id, observed.pk)
        self.assertIsNone(followup.actual_sowing_date)
        self.assertIsNone(followup.recorded_harvest_end_date)
        observed.refresh_from_db()
        self.assertEqual(observed.planting_date, date(2025, 10, 15))
        self.assertEqual(observed.actual_sowing_date, date(2026, 3, 1))
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 4)
        retry = self.client.post(f'{url}create-transition/', payload)
        self.assertEqual(retry.status_code, 400, retry.data)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 4)

    def test_transition_copies_the_selected_historical_source_once_across_both_periods(self):
        self._set_pattern(1, 1)
        older = Season.objects.create(
            project=self.project, start_date=date(2024, 1, 1), end_date=date(2024, 12, 31),
        )
        latest = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        for season, planned, actual in (
            (older, date(2024, 10, 1), date(2024, 10, 7)),
            (older, date(2024, 4, 1), None),
            (latest, date(2026, 6, 1), None),
        ):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project, season=season,
                cultivation_type='direct_sowing', planting_date=planned, actual_sowing_date=actual,
            )
        url = '/openfarmplanner/api/seasons/'
        for basis in ('false', 'true'):
            preview = self.client.get(f'{url}creation-options/', {
                'copy_target': 'transition', 'source_season_id': older.pk,
                'use_actual_dates': basis,
            })
            self.assertEqual(preview.status_code, 200, preview.data)
            self.assertEqual(preview.data['copy_source_season_id'], older.pk)
            self.assertFalse(preview.data['copy_is_preceding_source']['transition'])
            copied = preview.data['copy_preview']
            self.assertEqual(copied['transition']['copied'], 1)
            self.assertEqual(copied['transition_followup']['copied'], 1)
        payload = {'copy': True, 'source_season_id': older.pk, 'use_actual_dates': True}
        stale_periods = self.client.post(f'{url}create-transition/', {
            **payload, 'expected_followup': {'start_date': '2028-01-01', 'end_date': '2028-12-31'},
        }, format='json')
        self.assertEqual(stale_periods.status_code, 409, stale_periods.data)
        self.assertEqual(stale_periods.data['code'], 'season_transition_period_changed')
        self.assertEqual(Season.objects.filter(project=self.project).count(), 2)

        saved = self.client.post(f'{url}create-transition/', {
            **payload, 'expected_transition': preview.data['seamless_period'],
            'expected_followup': preview.data['due_period'],
        }, format='json')
        self.assertEqual(saved.status_code, 201, saved.data)
        for key, planned in (('transition', date(2026, 10, 7)), ('followup', date(2027, 4, 1))):
            plan = PlantingPlan.objects.get(season_id=saved.data[f'{key}_season']['id'])
            self.assertEqual(plan.planting_date, planned)
            self.assertIsNone(plan.actual_sowing_date)
        self.assertEqual(PlantingPlan.objects.filter(season=older).count(), 2)
        self.assertEqual(PlantingPlan.objects.get(season=latest).planting_date, date(2026, 6, 1))


class SeasonTransitionAreaAvailabilityTest(ProjectApiTestCase):
    """A transition copy never lands on an area retired on the copy's own date (#3247)."""

    OPTIONS_URL = '/openfarmplanner/api/seasons/creation-options/'
    CREATE_URL = '/openfarmplanner/api/seasons/create-transition/'

    def setUp(self) -> None:
        super().setUp()
        SeasonPattern.objects.create(project=self.project, start_day=1, start_month=1)
        self.source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )

    def _observe_since_2020(self, **owner: Any) -> None:
        GrowingAreaGeometryVersion.objects.filter(**owner).update(effective_from=date(2020, 1, 1))

    def _retire(self, day: date, **owner: Any) -> None:
        self._observe_since_2020(**owner)
        ((kind, area),) = owner.items()
        parent = (
            {'parent_field': area.field} if kind == 'bed'
            else {'parent_location': area.location} if kind == 'field'
            else {}
        )
        GrowingAreaGeometryVersion.objects.create(
            project=self.project, effective_from=day,
            state=GrowingAreaGeometryVersion.STATE_RETIRED,
            origin=GrowingAreaGeometryVersion.ORIGIN_RETIREMENT, **owner, **parent,
        )

    def _bed(self, name: str) -> Bed:
        return Bed.objects.create(
            name=name, field=self.field, project=self.project, length_m=4, width_m=1,
        )

    def _plan(self, planting_date: date, **fields: Any) -> PlantingPlan:
        return PlantingPlan.objects.create(
            crop=self.crop, project=self.project, season=self.source,
            planting_date=planting_date, cultivation_type='direct_sowing', **fields,
        )

    def _individual_plan(self, bed: Bed, planting_date: date, **fields: Any) -> PlantingPlan:
        return self._plan(
            planting_date, bed=bed, individual_bed=True, individual_count=1,
            individual_positions=[{'id': 'p1', 'x_m': 0.5, 'y_m': 1.0}], **fields,
        )

    def _plans_on_areas(self, planting_date: date, suffix: str) -> tuple[Bed, Field, Location]:
        """An area plan and an individual planting on a bed, and two direct plans."""
        bed = self._bed(f'Old bed {suffix}')
        location = Location.objects.create(name=f'Old location {suffix}', project=self.project)
        parcel = Field.objects.create(
            name=f'Old parcel {suffix}', location=self.location, project=self.project,
            length_m=5, width_m=4,
        )
        self._plan(planting_date, bed=bed, area_usage_sqm=Decimal('1'))
        self._individual_plan(bed, planting_date)
        for owner in ({'parcel': parcel}, {'site': location}):
            self._plan(planting_date, direct_area=True, area_usage_sqm=Decimal('2'), **owner)
        return bed, parcel, location

    def _retired_areas(self, day: date, suffix: str = '') -> tuple[Bed, Field, Location]:
        bed, parcel, location = self._plans_on_areas(date(2026, 4, 1), suffix)
        self._retire(day, bed=bed)
        self._retire(day, field=parcel)
        self._retire(day, location=location)
        return bed, parcel, location

    def _preview(self, use_actual_dates: bool) -> dict:
        response = self.client.get(self.OPTIONS_URL, {
            'source_season_id': self.source.pk, 'copy_target': 'transition',
            'use_actual_dates': use_actual_dates,
        })
        self.assertEqual(response.status_code, 200, response.data)
        return response.data['copy_preview']

    def _create(self, use_actual_dates: bool) -> dict:
        response = self.client.post(self.CREATE_URL, {
            'copy': True, 'source_season_id': self.source.pk,
            'use_actual_dates': use_actual_dates,
        }, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return response.data

    def test_transition_leaves_no_copy_on_a_retired_area(self) -> None:
        bed, parcel, location = self._retired_areas(date(2026, 9, 1))
        kept = self._plan(date(2026, 4, 1), bed=self.bed, area_usage_sqm=Decimal('1'))

        for use_actual_dates in (False, True):
            with self.subTest(use_actual_dates=use_actual_dates), transaction.atomic():
                preview = self._preview(use_actual_dates)
                summary = {'total': 5, 'skipped': 3, 'unavailable_area_count': 3}
                self.assertEqual(preview['transition'], {**summary, 'copied': 0})
                self.assertEqual(preview['transition_followup'], {**summary, 'copied': 2})

                result = self._create(use_actual_dates)

                self.assertEqual(
                    (result['transition_copied_count'], result['followup_copied_count']), (0, 2),
                )
                self.assertEqual(
                    (result['skipped_count'], result['unavailable_area_count']), (3, 3),
                )
                copies = PlantingPlan.objects.filter(
                    season_id=result['followup_season']['id'],
                )
                self.assertEqual(
                    sorted(copy.bed_id or 0 for copy in copies), [0, kept.bed_id],
                )
                new_plans = PlantingPlan.objects.exclude(season=self.source)
                self.assertFalse(new_plans.filter(bed=bed).exists())
                self.assertFalse(new_plans.filter(parcel=parcel).exists())
                self.assertFalse(new_plans.filter(site=location).exists())
                transaction.set_rollback(True)

    def test_transition_judges_availability_on_each_copys_own_date(self) -> None:
        bed = self._bed('Old bed')
        self._retire(date(2026, 11, 1), bed=bed)
        for planted in (date(2025, 10, 1), date(2025, 12, 1)):
            self._plan(planted, bed=bed, area_usage_sqm=Decimal('1'))
            self._individual_plan(bed, planted)
        # Planned before the retirement, but recorded after it.
        self._individual_plan(bed, date(2025, 10, 15), actual_sowing_date=date(2025, 12, 15))

        for use_actual_dates, copied, unavailable in ((False, 4, 1), (True, 3, 2)):
            with self.subTest(use_actual_dates=use_actual_dates), transaction.atomic():
                preview = self._preview(use_actual_dates)
                self.assertEqual(preview['transition'], {
                    'total': 5, 'copied': copied, 'skipped': unavailable,
                    'unavailable_area_count': unavailable,
                })

                result = self._create(use_actual_dates)

                self.assertEqual(result['transition_copied_count'], copied)
                self.assertEqual(result['followup_copied_count'], 0)
                self.assertEqual(result['unavailable_area_count'], unavailable)
                on_bed = PlantingPlan.objects.exclude(season=self.source).filter(bed=bed)
                self.assertTrue(all(plan.planting_date < date(2026, 11, 1) for plan in on_bed))
                self.assertEqual(on_bed.count(), copied - 1)
                transaction.set_rollback(True)

    def test_transition_preview_query_count_is_constant(self) -> None:
        def add_plans(suffix: str) -> None:
            self._retired_areas(date(2026, 9, 1), suffix)
            self._plans_on_areas(date(2026, 4, 1), f'kept {suffix}')

        add_plans('0')
        baselines = {}
        for use_actual_dates in (False, True):
            self._preview(use_actual_dates)  # warm up
            with CaptureQueriesContext(connection) as queries:
                self._preview(use_actual_dates)
            baselines[use_actual_dates] = len(queries)

        for index in range(1, 4):
            add_plans(str(index))

        for use_actual_dates, baseline in baselines.items():
            with self.subTest(use_actual_dates=use_actual_dates):
                with self.assertNumQueries(baseline):
                    preview = self._preview(use_actual_dates)
                self.assertEqual(preview['transition']['unavailable_area_count'], 12)
                self.assertEqual(preview['transition_followup']['copied'], 20)


class SeasonCopyServiceTest(ProjectApiTestCase):
    def test_copy_is_additive_not_replacing(self):
        source = Season.objects.create(project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
        target = Season.objects.create(project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31))
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source, planting_date=date(2026, 4, 1),
        )
        existing_target_plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=target, planting_date=date(2027, 4, 1),
        )

        created_plans, skipped_count, continuing, unconfigured = copy_planting_plans(
            source_season=source, target_season=target,
        )
        self.assertEqual(continuing, 0)
        self.assertEqual(unconfigured, 0)

        self.assertEqual(len(created_plans), 1)
        self.assertEqual(skipped_count, 0)
        target_plans = PlantingPlan.objects.filter(season=target)
        self.assertEqual(target_plans.count(), 2)
        self.assertTrue(target_plans.filter(pk=existing_target_plan.pk).exists())

    def test_copy_keeps_explicit_rows_unchanged(self):
        # Explicit rows (#961) travel with the plan; nothing rescales them.
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2026, 4, 1), area_usage_sqm=Decimal('4'),
            row_count=3, row_length_m=Decimal('5'), in_row_spacing_m=Decimal('0.3'),
        )

        copy_planting_plans(source_season=source, target_season=target)

        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(
            (copied.row_count, copied.row_length_m, copied.in_row_spacing_m, copied.area_usage_sqm),
            (3, Decimal('5'), Decimal('0.3'), Decimal('4')),
        )

    def _placed_plan(self, source: Season) -> tuple[Bed, PlantingPlan]:
        """A measured 1.2 × 3 m bed since 2020 with a rows layout over its whole area."""
        bed = Bed.objects.create(
            name='Reihenbeet', field=self.field, project=self.project, length_m=3, width_m=1.2,
        )
        GrowingAreaGeometryVersion.objects.filter(bed=bed).update(effective_from=date(2020, 1, 1))
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.2, 'length_m': 3.0,
            'direction': 'along_length', 'margin_m': None,
        }
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=bed, project=self.project, season=source,
            planting_date=date(2026, 4, 1), area_usage_sqm=Decimal('3.6'),
            row_count=4, row_length_m=Decimal('3'), layout=layout,
        )
        return bed, plan

    def _seasons(self) -> tuple[Season, Season]:
        return (
            Season.objects.create(
                project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
            ),
            Season.objects.create(
                project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
            ),
        )

    def test_copy_keeps_a_crop_layout_that_still_fits_its_bed(self):
        source, target = self._seasons()
        _, plan = self._placed_plan(source)

        copy_planting_plans(source_season=source, target_season=target)

        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(copied.layout, plan.layout)
        self.assertEqual((copied.row_count, copied.row_length_m), (4, Decimal('3')))

        with self.assertRaises(CropLayoutCapacityConflict) as error:
            copy_planting_plans(source_season=source, target_season=target)
        self.assertEqual(error.exception.detail['code'], 'layout_overlapping_footprint')
        self.assertEqual(PlantingPlan.objects.get(season=target).pk, copied.pk)

    def test_copy_unplaces_a_layout_that_no_longer_fits_the_recorded_bed(self):
        # The bed is recorded narrower from 2027: the copy is not squeezed or
        # moved, it keeps its quantities without a placement; the source stays.
        source, target = self._seasons()
        bed, plan = self._placed_plan(source)
        GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=bed, parent_field=self.field,
            effective_from=date(2027, 1, 1),
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            length_m=3, width_m=0.8, confirmed_area_sqm=Decimal('2.4'),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
        )

        copy_planting_plans(source_season=source, target_season=target)

        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(copied.layout, {})
        self.assertEqual(
            (copied.bed_id, copied.row_count, copied.row_length_m, copied.area_usage_sqm),
            (bed.pk, 4, Decimal('3'), Decimal('3.6')),
        )
        plan.refresh_from_db()
        self.assertEqual(plan.layout['width_m'], 1.2)

    def test_copy_without_its_bed_drops_the_layout(self):
        source, target = self._seasons()
        self._placed_plan(source)

        with patch('farm.services.crop_rotation.check_season_copies') as check:
            conflict = type('Conflict', (), {'is_conflict': True})()
            check.side_effect = lambda service, pairs: [conflict] * len(pairs)
            copy_planting_plans(
                source_season=source, target_season=target, rotation_conflicts='without_bed',
            )

        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual((copied.bed_id, copied.layout), (None, {}))

    def test_copy_a_direct_layout_keeps_its_parcel_and_allocation(self):
        source, target = self._seasons()
        self.field.width_m = 4
        self.field.length_m = 5
        self.field.save()
        source_plan = PlantingPlan.objects.create(
            crop=self.crop,
            parcel=self.field,
            direct_area=True,
            project=self.project,
            season=source,
            planting_date=date(2026, 4, 1),
            area_usage_sqm=Decimal('2.00'),
            row_count=2,
            row_length_m=Decimal('2'),
            layout={
                'kind': 'rows',
                'procedural': True,
                'x_m': 0,
                'y_m': 0,
                'width_m': 1,
                'length_m': 2,
            },
        )
        copy_planting_plans(source_season=source, target_season=target)
        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(copied.parcel_id, source_plan.parcel_id)
        self.assertEqual(copied.placement_mode, 'area')
        self.assertEqual(
            (copied.row_count, copied.row_length_m, copied.area_usage_sqm),
            (2, Decimal('2'), Decimal('2')),
        )
        self.assertEqual((copied.layout, copied.individual_positions), ({}, []))

    def test_copy_preview_counts_layouts_that_will_be_copied_unplaced(self):
        source, target = self._seasons()
        bed, plan = self._placed_plan(source)
        url = f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/'

        fitting = self.client.get(url, {'source_season_id': source.pk})
        self.assertEqual(fitting.status_code, 200, fitting.data)
        self.assertEqual(fitting.data['unplaced_layout_count'], 0)

        GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=bed, parent_field=self.field,
            effective_from=date(2027, 1, 1),
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            length_m=3, width_m=0.8, confirmed_area_sqm=Decimal('2.4'),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
        )
        narrower = self.client.get(url, {'source_season_id': source.pk})
        self.assertEqual(narrower.data['unplaced_layout_count'], 1)
        # The preview writes nothing.
        self.assertFalse(PlantingPlan.objects.filter(season=target).exists())
        plan.refresh_from_db()
        self.assertEqual(plan.layout['width_m'], 1.2)

    def test_copy_preview_layout_count_follows_the_rotation_conflict_policy(self):
        source, target = self._seasons()
        self._placed_plan(source)
        url = f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/'
        conflict = type(
            'Conflict', (), {'is_conflict': True, 'status': 'conflict', 'findings': []},
        )()

        counts = {}
        for policy in ('skip', 'without_bed'):
            with patch('farm.services.crop_rotation.check_season_copies') as check:
                check.side_effect = lambda service, pairs: [conflict] * len(pairs)
                response = self.client.get(
                    url, {'source_season_id': source.pk, 'rotation_conflicts': policy},
                )
            self.assertEqual(response.status_code, 200, response.data)
            counts[policy] = response.data['unplaced_layout_count']
        self.assertEqual(counts, {'skip': 0, 'without_bed': 1})

    def _narrow(self, bed: Bed) -> None:
        GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=bed, parent_field=self.field,
            effective_from=date(2027, 1, 1),
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            length_m=3, width_m=0.8, confirmed_area_sqm=Decimal('2.4'),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
        )

    def test_copy_preview_lists_a_layout_that_no_longer_fits_its_own_bed(self):
        source, target = self._seasons()
        bed, plan = self._placed_plan(source)
        self._narrow(bed)

        response = self.client.get(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/',
            {'source_season_id': source.pk},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['unplaced_layout_count'], 1)
        [entry] = response.data['unplaced_layout_plans']
        self.assertEqual(entry['source_plan_id'], plan.pk)
        self.assertEqual(entry['crop'], str(self.crop))
        self.assertEqual((entry['source_bed_id'], entry['target_bed_id']), (bed.pk, bed.pk))
        self.assertEqual((entry['source_bed'], entry['target_bed']), ('Reihenbeet', 'Reihenbeet'))
        self.assertEqual(entry['old_area_sqm'], entry['new_area_sqm'])

    def test_copy_preview_unplaced_list_follows_the_rotation_conflict_policy(self):
        source, target = self._seasons()
        bed, _ = self._placed_plan(source)
        url = f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/'
        conflict = type(
            'Conflict', (), {'is_conflict': True, 'status': 'conflict', 'findings': []},
        )()
        self._narrow(bed)

        for policy, expected in (('keep', [bed.pk]), ('without_bed', [None]), ('skip', [])):
            with self.subTest(policy=policy), patch(
                'farm.services.crop_rotation.check_season_copies',
            ) as check:
                check.side_effect = lambda service, pairs: [conflict] * len(pairs)
                response = self.client.get(
                    url, {'source_season_id': source.pk, 'rotation_conflicts': policy},
                )
                plans = response.data['unplaced_layout_plans']
                self.assertEqual([entry['target_bed_id'] for entry in plans], expected)
                self.assertEqual(response.data['unplaced_layout_count'], len(plans))

    def test_unplaced_layout_list_query_count_is_constant(self):
        source, target = self._seasons()
        bed, _ = self._placed_plan(source)
        self._narrow(bed)
        urls = (
            (f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/',
             {'source_season_id': source.pk}),
            # The empty target season is the default source; name the planned one.
            ('/openfarmplanner/api/seasons/creation-options/', {'source_season_id': source.pk}),
        )
        for url, params in urls:
            self.client.get(url, params)  # warm up
        baselines = []
        for url, params in urls:
            with CaptureQueriesContext(connection) as queries:
                self.assertEqual(self.client.get(url, params).status_code, 200)
            baselines.append(len(queries))

        for index in range(4):
            extra = Bed.objects.create(
                name=f'Reihenbeet {index}', field=self.field, project=self.project,
                length_m=3, width_m=1.2,
            )
            GrowingAreaGeometryVersion.objects.filter(bed=extra).update(
                effective_from=date(2020, 1, 1),
            )
            PlantingPlan.objects.create(
                crop=self.crop, bed=extra, project=self.project, season=source,
                planting_date=date(2026, 4, 1), area_usage_sqm=Decimal('3.6'),
                layout={
                    'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.2, 'length_m': 3.0,
                    'direction': 'along_length', 'margin_m': None,
                },
            )
            self._narrow(extra)

        for (url, params), baseline in zip(urls, baselines, strict=True):
            with self.subTest(url=url), self.assertNumQueries(baseline):
                response = self.client.get(url, params)
        self.assertEqual(len(response.data['unplaced_layout_plans']['adopt']), 5)

    def _source_with_retired_areas(self) -> tuple[Season, date]:
        """One plan that can be copied, and two whose areas are retired next season."""
        year = date.today().year
        source = Season.objects.create(
            project=self.project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
        )
        retired_bed = Bed.objects.create(
            name='Old bed', field=self.field, project=self.project, length_m=4, width_m=1,
        )
        retired_field = Field.objects.create(
            name='Old parcel', location=self.location, project=self.project,
            length_m=5, width_m=4,
        )
        common = {
            'crop': self.crop, 'project': self.project, 'season': source,
            'planting_date': date(year, 4, 1),
        }
        PlantingPlan.objects.create(bed=self.bed, area_usage_sqm=Decimal('1'), **common)
        PlantingPlan.objects.create(
            bed=retired_bed, individual_bed=True, individual_count=1,
            individual_positions=[{'id': 'p1', 'x_m': 0.5, 'y_m': 1.0}], **common,
        )
        PlantingPlan.objects.create(
            parcel=retired_field, direct_area=True, area_usage_sqm=Decimal('2'), **common,
        )
        target_start = date(year + 1, 1, 1)
        for owner, parent in (
            ({'bed': retired_bed}, {'parent_field': self.field}),
            ({'field': retired_field}, {'parent_location': self.location}),
        ):
            GrowingAreaGeometryVersion.objects.create(
                project=self.project, effective_from=target_start,
                state=GrowingAreaGeometryVersion.STATE_RETIRED,
                origin=GrowingAreaGeometryVersion.ORIGIN_RETIREMENT, **owner, **parent,
            )
        return source, target_start

    def test_guided_creation_counts_plans_on_retired_areas(self):
        source, target_start = self._source_with_retired_areas()

        for use_actual_dates in (False, True):
            with self.subTest(use_actual_dates=use_actual_dates):
                options = self.client.get(
                    '/openfarmplanner/api/seasons/creation-options/',
                    {'source_season_id': source.pk, 'use_actual_dates': use_actual_dates},
                ).data
                self.assertEqual(options['due_period']['start_date'], target_start.isoformat())
                self.assertEqual(options['copy_preview']['adopt'], {
                    'total': 3, 'copied': 1, 'skipped': 2, 'unavailable_area_count': 2,
                })

        created = self.client.post(
            '/openfarmplanner/api/seasons/create-and-copy/',
            {**options['due_period'], 'source_season_id': source.pk},
            format='json',
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['planting_plan_count'], 1)

    def test_existing_season_copy_counts_plans_on_retired_areas(self):
        source, target_start = self._source_with_retired_areas()
        target = Season.objects.create(
            project=self.project, start_date=target_start,
            end_date=date(target_start.year, 12, 31),
        )
        url = f'/openfarmplanner/api/seasons/{target.pk}/'

        preview = self.client.get(f'{url}copy-preview/', {'source_season_id': source.pk}).data
        copied = self.client.post(
            f'{url}copy-from/', {'source_season_id': source.pk}, format='json',
        ).data

        self.assertEqual(preview['total'], 1)
        self.assertEqual(copied['copied_count'], 1)
        for result in (preview, copied):
            self.assertEqual(
                (result['skipped_count'], result['unavailable_area_count']), (2, 2),
            )

    def test_creation_preview_query_count_is_constant_with_retired_areas(self):
        source, _ = self._source_with_retired_areas()
        url = '/openfarmplanner/api/seasons/creation-options/'
        params = {'source_season_id': source.pk}
        self.client.get(url, params)  # warm up
        with CaptureQueriesContext(connection) as baseline:
            self.client.get(url, params)
        dropped = PlantingPlan.objects.get(season=source, individual_bed=True)
        for _ in range(4):
            dropped.pk = None
            dropped.save()

        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url, params)
        self.assertEqual(response.data['copy_preview']['adopt']['unavailable_area_count'], 6)

    def test_distributed_copy_keeps_a_fitting_layout(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        transition = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 6, 30),
        )
        followup = Season.objects.create(
            project=self.project, start_date=date(2027, 7, 1), end_date=date(2028, 6, 30),
        )
        _, plan = self._placed_plan(source)

        created = distribute_planting_plans(
            source_season=source, transition_season=transition, followup_season=followup,
        )

        self.assertEqual([copy.layout for copy in created['transition']], [plan.layout])

    def test_copy_shifts_dates_into_the_target_seasons_year(self):
        source = Season.objects.create(project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31))
        target = Season.objects.create(project=self.project, start_date=date(2027, 9, 1), end_date=date(2028, 8, 31))
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2026, 4, 1),
        )

        copy_planting_plans(source_season=source, target_season=target)

        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(copied.planting_date, date(2028, 4, 1))
        self.assertEqual(copied.harvest_date, add_months(original.harvest_date, 24))
        self.assertEqual(copied.harvest_end_date, add_months(original.harvest_end_date, 24))
        self.assertIsNone(copied.copied_from_plan_id)

    def test_copy_clamps_leap_day_when_shifted_year_is_not_a_leap_year(self):
        source = Season.objects.create(project=self.project, start_date=date(2024, 1, 1), end_date=date(2024, 12, 31))
        target = Season.objects.create(project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31))
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source, planting_date=date(2024, 2, 29),
        )

        copy_planting_plans(source_season=source, target_season=target)

        self.assertEqual(PlantingPlan.objects.get(season=target).planting_date, date(2025, 2, 28))

    def test_copy_skips_plans_whose_shifted_planting_date_leaves_a_short_target(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 4, 30),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2025, 3, 1),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2025, 9, 1),
        )

        created_plans, skipped_count, continuing, unconfigured = copy_planting_plans(
            source_season=source, target_season=target,
        )
        self.assertEqual(continuing, 0)
        self.assertEqual(unconfigured, 0)

        self.assertEqual(len(created_plans), 1)
        self.assertEqual(skipped_count, 1)
        self.assertEqual(created_plans[0].planting_date, date(2026, 3, 1))

    def test_copy_from_a_multi_year_source_season_shifts_each_plan_into_range(self):
        # A manual transition season can span two calendar years (Sep 2026 -
        # Dec 2027). Its plans do not share one year offset relative to the next
        # regular season, so the shift must be derived per plan.
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2026, 10, 15),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2027, 3, 20),
        )

        created_plans, skipped_count, continuing, unconfigured = copy_planting_plans(
            source_season=source, target_season=target,
        )
        self.assertEqual(continuing, 0)
        self.assertEqual(unconfigured, 0)

        self.assertEqual(skipped_count, 0)
        self.assertEqual(
            sorted(plan.planting_date for plan in created_plans),
            [date(2028, 3, 20), date(2028, 10, 15)],
        )


class SeasonApiTest(ProjectApiTestCase):
    def test_create_list_and_soft_delete_with_undelete(self):
        create_response = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        self.assertEqual(create_response.status_code, 201)
        season_id = create_response.data['id']
        self.assertEqual(create_response.data['label'], '2026')

        delete_response = self.client.delete(f'/openfarmplanner/api/seasons/{season_id}/')
        self.assertEqual(delete_response.status_code, 204)
        self.assertFalse(Season.objects.filter(pk=season_id).exists())
        self.assertTrue(Season.all_objects.filter(pk=season_id).exists())

        undelete_response = self.client.post(f'/openfarmplanner/api/seasons/{season_id}/undelete/')
        self.assertEqual(undelete_response.status_code, 200)
        self.assertTrue(Season.objects.filter(pk=season_id).exists())

    def test_create_rejects_unassigned_plan_outside_period(self):
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project,
            planting_date=date(2026, 12, 15),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(harvest_end_date=date(2027, 1, 20))

        response = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'][0], 'season_unassigned_data_outside_period')
        self.assertEqual(str(response.data['conflict_count'][0]), '1')
        self.assertEqual(str(response.data['conflicts'][0]['id']), str(plan.pk))

    def test_whole_project_restore_rebuilds_seasons_and_keeps_plans_linked(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        )
        rename = self.client.patch(
            f'/openfarmplanner/api/seasons/{season.pk}/', {'custom_label': 'Ursprung'},
        )
        self.assertEqual(rename.status_code, 200)
        restore_point = self.client.get('/openfarmplanner/api/history/project/').json()[0]['history_id']

        self.client.patch(f'/openfarmplanner/api/seasons/{season.pk}/', {'custom_label': 'Geändert'})
        restore = self.client.post(
            '/openfarmplanner/api/history/project/restore/', {'history_id': restore_point},
        )

        self.assertEqual(restore.status_code, 200, restore.data)
        season.refresh_from_db()
        self.assertEqual(season.custom_label, 'Ursprung')
        # The plan stayed attached to the (rebuilt) season, not orphaned.
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk, season=season).exists())

    def test_deleting_a_season_records_and_restores_its_plans_tasks(self):
        from farm.models import Task
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        )
        task_id = Task.objects.create(
            project=self.project, planting_plan=plan, title='Aussäen',
        ).pk

        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        self.assertEqual(Task.objects.filter(pk=task_id).count(), 0)
        self.assertTrue(
            EntityRevision.objects.filter(
                project=self.project, entity_type='task', object_id=task_id,
                action=EntityRevision.ACTION_DELETED,
            ).exists()
        )

        self.client.post(f'/openfarmplanner/api/seasons/{season.pk}/undelete/')
        restored = Task.objects.get(pk=task_id)
        self.assertEqual(restored.title, 'Aussäen')
        self.assertEqual(restored.planting_plan_id, plan.pk)

    def test_reverting_season_create_records_the_cascade_deleted_plans(self):
        create = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        season_id = create.data['id']
        plan_id = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project,
            season_id=season_id, planting_date=date(2026, 4, 1),
        ).pk
        batch = BatchOperation.objects.get(project=self.project, operation_type='season_create')

        revert = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(revert.status_code, 200, revert.data)
        self.assertFalse(Season.all_objects.filter(pk=season_id).exists())
        self.assertEqual(PlantingPlan.objects.filter(pk=plan_id).count(), 0)

        # The plan the DB cascade removed is recorded on the revert batch, so
        # reverting the revert brings both season and plan back.
        revert_batch = BatchOperation.objects.filter(
            project=self.project, operation_type='batch_reverted',
        ).latest('id')
        self.assertTrue(
            revert_batch.revisions.filter(
                entity_type='planting_plan', object_id=plan_id,
                action=EntityRevision.ACTION_DELETED,
            ).exists()
        )
        second = self.client.post(f'/openfarmplanner/api/history/batch/{revert_batch.pk}/revert/')
        self.assertEqual(second.status_code, 200, second.data)
        self.assertTrue(Season.objects.filter(pk=season_id).exists())
        self.assertTrue(PlantingPlan.objects.filter(pk=plan_id, season_id=season_id).exists())

    @override_settings(STORAGES={
        'default': {'BACKEND': 'django.core.files.storage.InMemoryStorage'},
    })
    def test_reverted_season_and_later_versions_have_complete_restore_boundaries(self):
        from farm.models import NoteAttachment, RetainedUpload, Task

        create = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        season_id = create.data['id']
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project,
            season_id=season_id, planting_date=date(2026, 4, 1),
        )
        task = Task.objects.create(
            project=self.project, planting_plan=plan, season_id=season_id,
            title='Generated task', origin='automatic', source_key='sowing:fixture',
        )
        content = b'reverted season attachment fixture'
        path = default_storage.save('notes/reverted-season.jpg', ContentFile(content))
        attachment = NoteAttachment.objects.create(
            project=self.project, planting_plan=plan, image=path,
        )
        batch = BatchOperation.objects.get(project=self.project, operation_type='season_create')
        reverted = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(reverted.status_code, 200, reverted.data)
        entries = self.client.get('/openfarmplanner/api/history/project/').json()
        target = entries[0]
        self.assertEqual(target['batch_operation_type'], 'batch_reverted')
        self.assertTrue(target['is_current_version'])
        self.assertFalse(any(row['object_type'] == 'project' for row in target['children']))
        self.assertTrue(RetainedUpload.objects.filter(storage_path=attachment.image.name).exists())
        backup_id = entries[1]['history_id']

        self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'notes': 'After undo'})
        later = EntityRevision.objects.filter(project=self.project, entity_type='crop').latest('id')
        self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'notes': 'Newest'})
        for target_id, expected_notes in ((later.pk, 'After undo'), (target['history_id'], '')):
            restored = self.client.post('/openfarmplanner/api/history/project/restore/', {
                'history_id': target_id,
            })
            self.assertEqual(restored.status_code, 200, restored.data)
            self.assertFalse(Season.all_objects.filter(pk=season_id).exists())
            self.assertFalse(PlantingPlan.objects.filter(pk=plan.pk).exists())
            self.assertFalse(Task.objects.filter(pk=task.pk).exists())
            self.crop.refresh_from_db()
            self.assertEqual(self.crop.notes, expected_notes)

        restored = self.client.post('/openfarmplanner/api/history/project/restore/', {
            'history_id': backup_id,
        })
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertTrue(Season.objects.filter(pk=season_id).exists())
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk, season_id=season_id).exists())
        self.assertTrue(Task.objects.filter(pk=task.pk, planting_plan=plan).exists())
        self.assertEqual(
            NoteAttachment.objects.get(pk=attachment.pk).image.name, attachment.image.name,
        )
        with default_storage.open(path) as restored_attachment:
            self.assertEqual(restored_attachment.read(), content)

    def test_undelete_nulls_a_planting_plan_fk_whose_target_is_gone(self):
        from farm.models import Bed
        bed = Bed.objects.create(project=self.project, field=self.field, name='Doomed', area_sqm=5)
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan_id = PlantingPlan.objects.create(
            crop=self.crop, bed=bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        ).pk
        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        bed.delete()

        response = self.client.post(f'/openfarmplanner/api/seasons/{season.pk}/undelete/')

        self.assertEqual(response.status_code, 200, getattr(response, 'data', None))
        restored = PlantingPlan.objects.get(pk=plan_id)
        self.assertIsNone(restored.bed_id)
        self.assertEqual(restored.season_id, season.pk)

    def test_recreating_a_seasons_period_also_restores_its_planting_plans(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan_id = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        ).pk
        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        self.assertEqual(PlantingPlan.objects.filter(pk=plan_id).count(), 0)

        create = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })

        self.assertEqual(create.status_code, 201)
        self.assertEqual(create.data['id'], season.pk)
        self.assertTrue(PlantingPlan.objects.filter(pk=plan_id, season_id=season.pk).exists())

    def test_deleting_a_season_deletes_its_planting_plans_and_undelete_restores_them(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan_ids = [
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project, season=season,
                planting_date=date(2026, 4, day),
            ).pk
            for day in (1, 8, 15)
        ]

        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')

        self.assertEqual(PlantingPlan.objects.filter(pk__in=plan_ids).count(), 0)
        self.assertEqual(
            EntityRevision.objects.filter(
                project=self.project, entity_type='planting_plan',
                object_id__in=plan_ids, action=EntityRevision.ACTION_DELETED,
            ).count(),
            3,
        )

        self.client.post(f'/openfarmplanner/api/seasons/{season.pk}/undelete/')

        restored = PlantingPlan.objects.filter(season=season)
        self.assertEqual(sorted(restored.values_list('pk', flat=True)), sorted(plan_ids))
        self.assertEqual(
            {plan.planting_date for plan in restored},
            {date(2026, 4, 1), date(2026, 4, 8), date(2026, 4, 15)},
        )

    def test_undelete_restores_generated_recurring_tasks_with_their_state(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        )
        generated = Task.objects.create(
            project=self.project, season=season, planting_plan=plan, title='Water',
            source_key='rule:1', occurrence_index=0, status='completed',
        )
        deleted_at = timezone.now()
        archived = Task.objects.create(
            project=self.project, season=season, planting_plan=plan, title='Water',
            source_key='rule:1', occurrence_index=1, deleted_at=deleted_at,
        )

        response = self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        self.assertEqual(response.status_code, 204)
        generated.refresh_from_db()
        archived.refresh_from_db()
        self.assertIsNone(generated.planting_plan_id)
        self.assertIsNotNone(generated.deleted_at)
        self.assertIsNone(archived.planting_plan_id)
        self.assertEqual(archived.deleted_at, deleted_at)

        response = self.client.post(f'/openfarmplanner/api/seasons/{season.pk}/undelete/')

        self.assertEqual(response.status_code, 200)
        generated.refresh_from_db()
        self.assertEqual(generated.planting_plan_id, plan.pk)
        self.assertIsNone(generated.deleted_at)
        self.assertEqual(generated.status, 'completed')
        archived.refresh_from_db()
        self.assertEqual(archived.planting_plan_id, plan.pk)
        self.assertEqual(archived.deleted_at, deleted_at)

    def test_season_delete_groups_its_cascade_into_one_batch_operation(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        for day in (1, 8, 15):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project, season=season,
                planting_date=date(2026, 4, day),
            )

        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')

        batch = BatchOperation.objects.get(project=self.project, operation_type='season_delete')
        self.assertEqual(batch.context, {'season_label': season.label})
        # 1 season revision + 3 planting-plan revisions, all in the same batch.
        self.assertEqual(batch.revisions.count(), 4)
        self.assertEqual(
            batch.revisions.filter(entity_type='planting_plan').count(), 3,
        )
        self.assertEqual(
            batch.revisions.filter(entity_type='season', object_id=season.pk).count(), 1,
        )
        # Nothing from this cascade was left ungrouped.
        self.assertFalse(
            EntityRevision.objects
            .filter(project=self.project, batch_operation__isnull=True)
            .filter(entity_type__in=['season', 'planting_plan'])
            .exists()
        )

        history = self.client.get('/openfarmplanner/api/history/project/').json()
        batch_entries = [entry for entry in history if entry.get('is_batch')]
        self.assertEqual(len(batch_entries), 1)
        self.assertEqual(batch_entries[0]['batch_operation_type'], 'season_delete')
        self.assertEqual(len(batch_entries[0]['children']), 4)
        child_ids = {child['history_id'] for child in batch_entries[0]['children']}
        self.assertEqual(child_ids, set(batch.revisions.values_list('id', flat=True)))

    def test_copy_from_records_grouped_created_revisions_for_copied_plans(self):
        source = Season.objects.create(project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
        target = Season.objects.create(project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31))
        for day in (1, 8):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project, season=source,
                planting_date=date(2026, 4, day),
            )

        response = self.client.post(f'/openfarmplanner/api/seasons/{target.pk}/copy-from/', {
            'source_season_id': source.pk,
        })

        self.assertEqual(response.data['copied_count'], 2)
        batch = BatchOperation.objects.get(project=self.project, operation_type='season_copy_data')
        self.assertEqual(batch.context['target_season_label'], target.label)
        self.assertEqual(
            batch.revisions.filter(action=EntityRevision.ACTION_CREATED, entity_type='planting_plan').count(),
            2,
        )

    def test_reverting_a_season_delete_batch_brings_season_and_plans_back(self):
        create = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        season_id = create.data['id']
        plan_ids = [
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season_id=season_id, planting_date=date(2026, 4, day),
            ).pk
            for day in (1, 8)
        ]
        self.client.delete(f'/openfarmplanner/api/seasons/{season_id}/')
        self.assertFalse(Season.objects.filter(pk=season_id).exists())
        self.assertEqual(PlantingPlan.objects.filter(pk__in=plan_ids).count(), 0)

        batch = BatchOperation.objects.get(project=self.project, operation_type='season_delete')
        revert = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')

        self.assertEqual(revert.status_code, 200, revert.data)
        self.assertTrue(Season.objects.filter(pk=season_id).exists())
        self.assertEqual(
            sorted(PlantingPlan.objects.filter(season_id=season_id).values_list('pk', flat=True)),
            sorted(plan_ids),
        )

        # Reverting the revert re-applies the deletion.
        revert_batch = BatchOperation.objects.filter(
            project=self.project, operation_type='batch_reverted',
        ).latest('id')
        second = self.client.post(f'/openfarmplanner/api/history/batch/{revert_batch.pk}/revert/')
        self.assertEqual(second.status_code, 200, second.data)
        self.assertFalse(Season.objects.filter(pk=season_id).exists())

    def test_project_history_marks_no_flat_entry_current_when_a_batch_is_newest(self):
        """A newest batch keeps its revert action (undoing it changes state), so
        no flat entry below it may claim to be the current version."""
        self.client.patch(f'/openfarmplanner/api/crops/{self.crop.pk}/', {'name': 'Renamed'})
        self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })

        entries = self.client.get('/openfarmplanner/api/history/project/').json()

        self.assertTrue(entries[0]['is_batch'])
        self.assertTrue(entries[0].get('is_current_version'))
        self.assertFalse(any(entry.get('is_current_version') for entry in entries[1:]))

    def test_reverting_a_season_create_batch_deletes_the_season(self):
        create = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        season_id = create.data['id']
        batch = BatchOperation.objects.get(project=self.project, operation_type='season_create')

        revert = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')

        self.assertEqual(revert.status_code, 200, revert.data)
        self.assertFalse(Season.all_objects.filter(pk=season_id).exists())
        # Reverting again is idempotent, not an error.
        self.assertEqual(
            self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/').status_code, 200,
        )
        self.assertFalse(Season.all_objects.filter(pk=season_id).exists())

    def test_undelete_leaves_individually_deleted_plans_deleted(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        kept = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 4, 1),
        )
        removed = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 5, 1),
        )
        self.client.delete(f'/openfarmplanner/api/planting-plans/{removed.pk}/')

        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        self.client.post(f'/openfarmplanner/api/seasons/{season.pk}/undelete/')

        self.assertEqual(
            list(PlantingPlan.objects.filter(season=season).values_list('pk', flat=True)),
            [kept.pk],
        )

    def test_copy_from_endpoint_is_additive(self):
        source = Season.objects.create(project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
        target = Season.objects.create(project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31))
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source, planting_date=date(2026, 4, 1),
        )

        response = self.client.post(f'/openfarmplanner/api/seasons/{target.pk}/copy-from/', {
            'source_season_id': source.pk,
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['copied_count'], 1)
        self.assertEqual(response.data['target_planting_plan_count'], 1)

    def test_actual_dates_become_planned_with_mixed_fallbacks_and_a_leap_day(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2023, 9, 1), end_date=date(2024, 8, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2024, 9, 1), end_date=date(2025, 8, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='pre_cultivation', planting_date=date(2024, 3, 5),
            planned_sowing_date=date(2024, 3, 1),
            actual_propagation_start_date=date(2024, 2, 29),
            actual_transplanting_date=date(2024, 3, 8),
            actual_harvest_start_date=date(2024, 3, 13),
        )
        original.refresh_from_db()
        previous = PlantingPlan.objects.values().get(pk=original.pk)
        url = f'/openfarmplanner/api/seasons/{target.pk}/copy-from/'

        planned = self.client.post(url, {'source_season_id': source.pk})
        self.assertEqual(planned.status_code, 200)
        planned_copy = PlantingPlan.objects.get(season=target)
        self.assertEqual(planned_copy.planting_date, date(2025, 3, 5))
        self.assertEqual(planned_copy.harvest_date, date(2025, 3, 12))
        self.assertIsNone(planned_copy.planned_propagation_start_date)

        actual = self.client.post(url, {'source_season_id': source.pk, 'use_actual_dates': True})
        self.assertEqual(actual.status_code, 200)
        self.assertEqual(actual.data['copied_count'], 1)
        actual_copy = PlantingPlan.objects.filter(season=target).exclude(pk=planned_copy.pk).get()
        self.assertEqual(actual_copy.planned_propagation_start_date, date(2025, 2, 28))
        self.assertEqual(actual_copy.planned_sowing_date, date(2025, 3, 1))
        self.assertEqual(actual_copy.planting_date, date(2025, 3, 8))
        self.assertEqual(actual_copy.harvest_date, date(2025, 3, 13))
        self.assertEqual(actual_copy.harvest_end_date, date(2025, 3, 15))
        sowing = Task.objects.get(planting_plan=actual_copy, source_key__endswith=':event:sowing')
        self.assertEqual(sowing.title, 'Sowing')
        self.assertEqual(sowing.due_date, date(2025, 3, 1))
        for copy in (planned_copy, actual_copy):
            for field in PlantingPlan.ACTUAL_DATE_FIELDS:
                self.assertIsNone(getattr(copy, field))
        self.assertEqual(PlantingPlan.objects.values().get(pk=original.pk), previous)

    def test_actual_basis_preview_matches_copy_into_a_short_season(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 4, 30),
        )
        for day, actual_sowing in ((1, date(2026, 3, 10)), (2, date(2026, 7, 10))):
            PlantingPlan.objects.create(
                crop=self.crop, project=self.project, season=source,
                cultivation_type='direct_sowing', planting_date=date(2026, 3, day),
                actual_sowing_date=actual_sowing, recorded_harvest_end_date=date(2026, 5, 2),
            )
        url = f'/openfarmplanner/api/seasons/{target.pk}/'
        source_payload = {'source_season_id': source.pk}
        planned = self.client.get(f'{url}copy-preview/', source_payload)
        self.assertEqual((planned.data['total'], planned.data['skipped_count']), (2, 0))

        preview = self.client.get(
            f'{url}copy-preview/', {**source_payload, 'use_actual_dates': 'true'},
        )
        self.assertEqual(preview.status_code, 200)
        self.assertEqual((preview.data['total'], preview.data['skipped_count']), (1, 1))

        result = self.client.post(f'{url}copy-from/', {**source_payload, 'use_actual_dates': True})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['copied_count'], preview.data['total'])
        self.assertEqual(result.data['skipped_count'], preview.data['skipped_count'])
        copy = PlantingPlan.objects.get(season=target)
        self.assertEqual(copy.planting_date, date(2027, 3, 10))
        self.assertEqual(copy.harvest_end_date, date(2027, 5, 2))
        self.assertIsNone(copy.actual_sowing_date)

    def test_actual_basis_copies_only_applicable_activities(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        methods = (
            (PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT, date(2027, 4, 3), 'Transplant'),
            ('direct_sowing', date(2027, 3, 2), 'Direct sowing'),
        )
        for cultivation_type, _, _ in methods:
            PlantingPlan.objects.create(
                crop=self.crop, project=self.project, season=source,
                cultivation_type=cultivation_type,
                planting_date=date(2026, 4, 1), actual_transplanting_date=date(2026, 4, 3),
                actual_propagation_start_date=date(2026, 3, 1), actual_sowing_date=date(2026, 3, 2),
                actual_harvest_start_date=date(2026, 4, 12),
            )
        original_dates = list(PlantingPlan.objects.filter(season=source).order_by('pk').values())

        response = self.client.post(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-from/',
            {'source_season_id': source.pk, 'use_actual_dates': True},
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['copied_count'], 2)
        for cultivation_type, field_date, field_task in methods:
            with self.subTest(cultivation_type=cultivation_type):
                copy = PlantingPlan.objects.get(season=target, cultivation_type=cultivation_type)
                self.assertEqual(copy.planting_date, field_date)
                self.assertEqual(copy.harvest_date, date(2027, 4, 12))
                self.assertIsNone(copy.planned_sowing_date)
                self.assertIsNone(copy.planned_propagation_start_date)
                self.assertEqual(
                    set(Task.objects.filter(planting_plan=copy).values_list('title', flat=True)),
                    {field_task, 'Start harvesting'},
                )
        self.assertEqual(
            list(PlantingPlan.objects.filter(season=source).order_by('pk').values()),
            original_dates,
        )

    def test_actual_basis_preview_query_count_is_constant_per_plan(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        url = f'/openfarmplanner/api/seasons/{target.pk}/copy-preview/'
        params = {'source_season_id': source.pk, 'use_actual_dates': 'true'}

        def add_plans(count: int) -> None:
            for day in range(1, count + 1):
                PlantingPlan.objects.create(
                    crop=self.crop, project=self.project, season=source,
                    cultivation_type='direct_sowing', planting_date=date(2026, 3, day),
                    actual_sowing_date=date(2026, 3, day + 1),
                )

        add_plans(2)
        with CaptureQueriesContext(connection) as few:
            self.assertEqual(self.client.get(url, params).status_code, 200)
        add_plans(5)
        with CaptureQueriesContext(connection) as many:
            self.assertEqual(self.client.get(url, params).status_code, 200)
        self.assertEqual(len(few), len(many))

    def test_copy_rejects_an_invalid_actual_date_basis_in_preview_and_execution(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        url = f'/openfarmplanner/api/seasons/{target.pk}/'
        options = {'source_season_id': source.pk, 'use_actual_dates': 'either'}
        previous_revision_count = EntityRevision.objects.count()

        for response in (
            self.client.get(f'{url}copy-preview/', options),
            self.client.post(f'{url}copy-from/', options),
        ):
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.data['code'], 'invalid_season_copy_options')
            self.assertIn('use_actual_dates', response.data['fields'])
        self.assertEqual(EntityRevision.objects.count(), previous_revision_count)

    def test_actual_basis_keeps_computed_dates_computed_without_recorded_values(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2026, 3, 1),
        )
        PlantingPlan.objects.filter(pk=original.pk).update(harvest_date=None, harvest_end_date=None)
        result = self.client.post(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-from/',
            {'source_season_id': source.pk, 'use_actual_dates': True},
        )
        self.assertEqual(result.status_code, 200)
        copy = PlantingPlan.objects.get(season=target)
        self.assertIsNone(copy.planned_propagation_start_date)
        self.assertIsNone(copy.harvest_date)
        self.assertIsNone(copy.harvest_end_date)
        self.assertEqual(copy.planting_date, date(2027, 3, 1))

    def test_actual_basis_preserves_shifted_fallbacks_when_the_planting_date_changes(self):
        self.crop.propagation_duration_days = 14
        self.crop.save(update_fields=['propagation_duration_days'])
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, project=self.project, season=source,
            cultivation_type='pre_cultivation', planting_date=date(2026, 3, 1),
            actual_transplanting_date=date(2026, 3, 3),
        )
        PlantingPlan.objects.filter(pk=original.pk).update(harvest_date=None, harvest_end_date=None)

        response = self.client.post(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-from/',
            {'source_season_id': source.pk, 'use_actual_dates': True},
        )

        self.assertEqual(response.status_code, 200)
        copy = PlantingPlan.objects.get(season=target)
        self.assertEqual(copy.planting_date, date(2027, 3, 3))
        self.assertEqual(copy.planned_propagation_start_date, date(2027, 2, 15))
        self.assertEqual(copy.harvest_date, date(2027, 3, 8))
        self.assertEqual(copy.harvest_end_date, date(2027, 3, 10))

    def test_actual_based_harvest_dates_are_visible_without_crop_timing(self):
        self.crop.growth_duration_days = None
        self.crop.harvest_duration_days = None
        self.crop.save(update_fields=['growth_duration_days', 'harvest_duration_days'])
        source = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        PlantingPlan.objects.create(
            crop=self.crop, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2026, 3, 1),
            actual_harvest_start_date=date(2026, 6, 1), recorded_harvest_end_date=date(2026, 6, 10),
        )
        copied = self.client.post(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-from/',
            {'source_season_id': source.pk, 'use_actual_dates': True},
        )
        self.assertEqual(copied.status_code, 200, copied.data)
        copy = PlantingPlan.objects.get(season=target)
        url = f'/openfarmplanner/api/planting-plans/{copy.pk}/'

        original_dates = self.client.get(url)
        edited = self.client.patch(url, {'planting_date': '2027-03-02'})

        for response in (original_dates, edited):
            self.assertEqual(response.status_code, 200, response.data)
            plan = response.json()
            self.assertEqual(plan['harvest_date'], '2027-06-01')
            self.assertEqual(plan['harvest_end_date'], '2027-06-10')
            self.assertIsNone(plan['actual_harvest_start_date'])
            self.assertIsNone(plan['recorded_harvest_end_date'])

        replacement = Crop.objects.create(
            project=self.project, name='New crop', cultivation_type='direct_sowing',
            growth_duration_days=10, harvest_duration_days=3,
        )
        changed_crop = self.client.patch(url, {'crop': replacement.pk})
        self.assertEqual(changed_crop.status_code, 200, changed_crop.data)
        self.assertEqual(changed_crop.json()['harvest_date'], '2027-03-12')
        self.assertEqual(changed_crop.json()['harvest_end_date'], '2027-03-15')

    def test_create_and_copy_revalidates_the_source_before_writing_either_result(self):
        earlier = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        interim = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2026, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=interim,
            planting_date=date(2026, 10, 1), cultivation_type='direct_sowing',
            actual_sowing_date=date(2026, 10, 9),
        )
        url = '/openfarmplanner/api/seasons/create-and-copy/'
        period = {'start_date': '2027-01-01', 'end_date': '2027-12-31'}
        preview = self.client.get('/openfarmplanner/api/seasons/creation-options/', {
            'source_season_id': earlier.pk, 'copy_target': 'adopt',
        })
        self.assertEqual(preview.status_code, 200, preview.data)
        Season.objects.filter(pk=earlier.pk).update(deleted_at=timezone.now())
        revisions = EntityRevision.objects.filter(project=self.project).count()
        rejected = self.client.post(url, {**period, 'source_season_id': earlier.pk})

        self.assertEqual(rejected.status_code, 404)
        self.assertEqual(rejected.data['code'], 'source_season_not_found')
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())
        self.assertEqual(EntityRevision.objects.filter(project=self.project).count(), revisions)

        created = self.client.post(url, {**period, 'source_season_id': interim.pk})

        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.data['planting_plan_count'], 1)
        copied = PlantingPlan.objects.get(season_id=created.data['id'])
        self.assertEqual(copied.planting_date, date(2027, 10, 1))
        self.assertIsNone(copied.actual_sowing_date)
        self.assertNotEqual(copied.pk, original.pk)
        self.assertEqual(PlantingPlan.objects.get(pk=original.pk).season_id, interim.pk)
        self.assertEqual(
            BatchOperation.objects.filter(project=self.project, operation_type='season_copy_data')
            .get().context['source_season_label'],
            interim.label,
        )

    def test_creation_lists_historical_sources_and_defaults_to_latest_eligible_period(self):
        seasons = [Season.objects.create(
            project=self.project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
            custom_label=f'Garden {year}',
        ) for year in (2024, 2025, 2026)]
        url = '/openfarmplanner/api/seasons/creation-options/'
        options = self.client.get(url).data
        self.assertEqual(options['due_period']['start_date'], '2027-01-01')
        self.assertEqual(options['copy_sources']['adopt'], [
            {'id': season.pk, 'label': season.label} for season in reversed(seasons)
        ])
        self.assertEqual(options['copy_source_season_id'], seasons[-1].pk)
        self.assertTrue(options['copy_is_preceding_source']['adopt'])

        Season.objects.filter(pk=seasons[-1].pk).update(deleted_at=timezone.now())
        options = self.client.get(url, {'manual_start_date': '2027-01-01'}).data
        self.assertEqual(options['copy_source_season_id'], seasons[1].pk)
        self.assertEqual([source['id'] for source in options['copy_sources']['manual']], [
            seasons[1].pk, seasons[0].pk,
        ])
        self.assertFalse(options['copy_is_preceding_source']['manual'])

        empty = self.client.get(url, {'manual_start_date': '2023-01-01'}).data
        self.assertEqual(empty['copy_sources']['manual'], [])
        self.assertIsNone(empty['copy_preview']['manual'])
        self.assertIsNone(empty['copy_source_season_id'])

    def test_creation_rejects_foreign_or_non_historical_sources_without_writes(self):
        foreign_project = Project.objects.create(name='Other season farm', slug='other-season-farm')
        foreign = Season.objects.create(
            project=foreign_project, start_date=date(2024, 1, 1), end_date=date(2024, 12, 31),
        )
        future = Season.objects.create(
            project=self.project, start_date=date(2029, 1, 1), end_date=date(2029, 12, 31),
        )
        overlap = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 3, 31),
        )
        url = '/openfarmplanner/api/seasons/'
        prior_state = (SeasonPattern.objects.count(), BatchOperation.objects.count(),
                       EntityRevision.objects.count())
        for source, expected_status in ((foreign, 404), (future, 400), (overlap, 400)):
            with self.subTest(source=source.pk):
                target = '2026-01-01' if source == overlap else '2027-01-01'
                preview = self.client.get(f'{url}creation-options/', {
                    'manual_start_date': target, 'source_season_id': source.pk,
                    'copy_target': 'manual',
                })
                self.assertEqual(preview.status_code, expected_status, preview.data)
                closing = '2026-12-31' if source == overlap else '2027-12-31'
                saved = self.client.post(f'{url}create-and-copy/', {
                    'start_date': target, 'end_date': closing, 'source_season_id': source.pk,
                })
                self.assertEqual(saved.status_code, expected_status, saved.data)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 2)
        self.assertEqual((SeasonPattern.objects.count(), BatchOperation.objects.count(),
                          EntityRevision.objects.count()), prior_state)

    def test_historical_creation_preserves_leap_day_alignment_and_actual_date_fallback(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2024, 1, 1), end_date=date(2024, 12, 31),
        )
        Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2024, 2, 29),
            actual_sowing_date=date(2024, 3, 2), harvest_date=date(2024, 5, 5),
            harvest_date_is_explicit=True,
        )
        url = '/openfarmplanner/api/seasons/'
        for choice, start, actual, planting, harvest in (
            ('adopt', None, False, date(2027, 2, 28), date(2027, 5, 5)),
            ('manual', '2028-07-01', True, date(2029, 3, 2), date(2029, 5, 5)),
        ):
            with self.subTest(choice=choice, actual=actual):
                preview = self.client.get(f'{url}creation-options/', {
                    **({'manual_start_date': start} if start else {}), 'copy_target': choice,
                    'source_season_id': source.pk, 'use_actual_dates': str(actual).lower(),
                })
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertEqual(preview.data['copy_preview'][choice]['copied'], 1)
                self.assertFalse(preview.data['copy_is_preceding_source'][choice])
                period = preview.data['manual_period' if start else 'due_period']
                created = self.client.post(f'{url}create-and-copy/', {
                    **period,
                    'source_season_id': source.pk, 'use_actual_dates': actual,
                }, format='json')
                self.assertEqual(created.status_code, 201, created.data)
                copied = PlantingPlan.objects.get(season_id=created.data['id'])
                self.assertEqual((copied.planting_date, copied.harvest_date), (planting, harvest))
                self.assertIsNone(copied.actual_sowing_date)
        original.refresh_from_db()
        self.assertEqual(original.planting_date, date(2024, 2, 29))
        self.assertEqual(original.actual_sowing_date, date(2024, 3, 2))

    def test_create_and_copy_can_use_actual_dates_with_planned_fallback(self):
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': 1, 'start_month': 1},
        )
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='pre_cultivation', planting_date=date(2025, 5, 1),
            planned_propagation_start_date=date(2025, 3, 1),
            planned_sowing_date=date(2025, 3, 2),
            actual_propagation_start_date=date(2025, 3, 4),
            actual_transplanting_date=date(2025, 5, 7),
            harvest_date=date(2025, 6, 10), actual_harvest_start_date=date(2025, 6, 14),
            harvest_end_date=date(2025, 6, 30), harvest_end_date_is_explicit=True,
        )
        url = '/openfarmplanner/api/seasons/'
        planned = self.client.get(f'{url}creation-options/')
        for params, option in (
            ({'use_actual_dates': 'true'}, 'adopt'),
            ({'manual_start_date': '2026-02-01', 'use_actual_dates': 'true'}, 'manual'),
        ):
            preview = self.client.get(f'{url}creation-options/', params)
            self.assertEqual(preview.status_code, 200, preview.data)
            self.assertEqual(preview.data['copy_preview'][option]['copied'], 1)
            self.assertEqual(preview.data['copy_source_season_id'], source.pk)
        self.assertEqual(planned.data['copy_preview']['adopt']['copied'], 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

        payload = {
            'start_date': '2026-02-01', 'end_date': '2027-12-31', 'source_season_id': source.pk,
        }
        for response in (
            self.client.get(f'{url}creation-options/', {'use_actual_dates': 'either'}),
            self.client.post(f'{url}create-and-copy/', {**payload, 'use_actual_dates': 'either'}),
            self.client.post(
                f'{url}create-transition/', {'copy': True, 'use_actual_dates': 'either'},
            ),
        ):
            self.assertEqual(response.status_code, 400, response.data)
            self.assertEqual(response.data['code'], 'invalid_season_copy_options')
            self.assertIn('use_actual_dates', response.data['fields'])
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)
        result = self.client.post(f'{url}create-and-copy/', {**payload, 'use_actual_dates': True})
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data['planting_plan_count'], 1)
        copied = PlantingPlan.objects.get(season_id=result.data['id'])
        self.assertEqual(copied.copied_from_plan_id, original.pk)
        self.assertEqual(copied.planned_propagation_start_date, date(2026, 3, 4))
        self.assertEqual(copied.planned_sowing_date, date(2026, 3, 2))
        self.assertEqual(copied.planting_date, date(2026, 5, 7))
        self.assertEqual(copied.harvest_date, date(2026, 6, 14))
        self.assertEqual(copied.harvest_end_date, date(2026, 6, 30))
        for field in (
            'actual_propagation_start_date', 'actual_sowing_date', 'actual_transplanting_date',
            'actual_harvest_start_date', 'recorded_harvest_end_date',
        ):
            self.assertIsNone(getattr(copied, field))
        original.refresh_from_db()
        self.assertEqual(original.planting_date, date(2025, 5, 1))
        self.assertEqual(original.actual_transplanting_date, date(2025, 5, 7))

    def test_copy_uses_real_non_calendar_periods_and_preserves_existing_plans(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
            custom_label='Été au jardin avant la rénovation du système d’irrigation',
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 8, 31),
            custom_label='Nouveau jardin avec les plates-bandes de démonstration',
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            planting_date=date(2026, 4, 1), actual_sowing_date=date(2026, 4, 3),
        )
        existing = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=target,
            planting_date=date(2027, 5, 1),
        )
        url = f'/openfarmplanner/api/seasons/{target.pk}/'

        preview = self.client.get(f'{url}copy-preview/', {'resolve_source': 'true'})
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.data['source_season_id'], source.pk)
        self.assertEqual(preview.data['source_season_label'], source.label)
        self.assertTrue(preview.data['is_preceding_source'])
        self.assertEqual(preview.data['total'], 1)
        self.assertEqual(PlantingPlan.objects.filter(season=target).count(), 1)

        result = self.client.post(f'{url}copy-from/', {'source_season_id': source.pk})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['target_planting_plan_count'], 2)
        copied = PlantingPlan.objects.filter(season=target).exclude(pk=existing.pk).get()
        self.assertEqual(copied.planting_date, date(2027, 4, 1))
        self.assertIsNone(copied.actual_sowing_date)
        original.refresh_from_db()
        self.assertEqual(original.season_id, source.pk)
        self.assertEqual(original.planting_date, date(2026, 4, 1))
        self.assertEqual(original.actual_sowing_date, date(2026, 4, 3))

    def test_ineligible_or_malformed_copy_requests_make_no_writes(self):
        older = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        future = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        foreign_project = Project.objects.create(name='Other project', slug='other-project')
        foreign_season = Season.objects.create(
            project=foreign_project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=older,
            planting_date=date(2025, 4, 1),
        )
        revisions = EntityRevision.objects.filter(project=self.project).count()
        url = f'/openfarmplanner/api/seasons/{target.pk}/'

        for source, status_code, code in (
            (future.pk, 400, 'season_copy_source_not_earlier'),
            (target.pk, 400, 'same_source_and_target_season'),
            (foreign_season.pk, 404, 'source_season_not_found'),
            ('invalid', 400, 'invalid_source_season_id'),
            (None, 400, 'invalid_source_season_id'),
        ):
            payload = {'use_actual_dates': True}
            if source is not None:
                payload['source_season_id'] = source
            with self.subTest(source=source):
                for response in (
                    self.client.get(f'{url}copy-preview/', payload),
                    self.client.post(f'{url}copy-from/', payload),
                ):
                    self.assertEqual(response.status_code, status_code)
                    self.assertEqual(response.data['code'], code)

        payload = {'source_season_id': older.pk}
        endpoints = ((self.client.get, 'copy-preview'), (self.client.post, 'copy-from'))
        for request, endpoint in endpoints:
            response = request(f'{url}{endpoint}/', payload, HTTP_X_PROJECT_ID=foreign_project.pk)
            self.assertEqual(response.status_code, 403)

        missing = self.client.get(f'{url}copy-preview/', {'resolve_source': 'true'})
        self.assertEqual(missing.data['code'], 'season_copy_no_preceding_source')
        project_plans = PlantingPlan.objects.filter(project=self.project)
        self.assertEqual(list(project_plans.values_list('pk', flat=True)), [original.pk])
        self.assertFalse(BatchOperation.objects.filter(project=self.project).exists())
        self.assertEqual(EntityRevision.objects.filter(project=self.project).count(), revisions)

        preceding = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        automatic = self.client.get(f'{url}copy-preview/', {'resolve_source': 'true'})
        self.assertEqual(automatic.data['source_season_id'], preceding.pk)
        self.assertTrue(automatic.data['is_preceding_source'])
        self.assertFalse(PlantingPlan.objects.filter(season=target).exists())

    def test_historical_copy_without_intermediate_season_uses_real_periods_and_leap_dates(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2023, 9, 1), end_date=date(2024, 8, 31),
            custom_label='Historical garden',
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 8, 31),
        )
        original = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=source,
            cultivation_type='direct_sowing', planting_date=date(2024, 2, 26),
            actual_sowing_date=date(2024, 2, 29), harvest_date=date(2024, 5, 1),
            harvest_date_is_explicit=True,
        )
        existing = PlantingPlan.objects.create(
            crop=self.crop, project=self.project, season=target, planting_date=date(2027, 6, 1),
        )
        url = f'/openfarmplanner/api/seasons/{target.pk}/'
        options = {'source_season_id': source.pk, 'use_actual_dates': True}

        preview = self.client.get(f'{url}copy-preview/', options)
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.data['source_season_label'], source.label)
        self.assertFalse(preview.data['is_preceding_source'])
        self.assertEqual(preview.data['total'], 1)
        self.assertEqual(PlantingPlan.objects.filter(season=target).get().pk, existing.pk)

        result = self.client.post(f'{url}copy-from/', options)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['target_planting_plan_count'], 2)
        copied = PlantingPlan.objects.filter(season=target).exclude(pk=existing.pk).get()
        self.assertEqual(copied.planting_date, date(2027, 2, 28))
        self.assertEqual(copied.harvest_date, date(2027, 5, 1))
        self.assertEqual(copied.bed_id, original.bed_id)
        self.assertIsNone(copied.actual_sowing_date)
        self.assertIsNone(copied.copied_from_plan_id)
        original.refresh_from_db()
        existing.refresh_from_db()
        self.assertEqual(original.actual_sowing_date, date(2024, 2, 29))
        self.assertEqual(existing.planting_date, date(2027, 6, 1))
        batch = BatchOperation.objects.get(
            project=self.project, operation_type=BatchOperation.TYPE_SEASON_COPY_DATA,
        )
        self.assertEqual(batch.context['source_season_label'], source.label)

    def test_copy_from_returns_structured_error_for_missing_source(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )

        response = self.client.post(
            f'/openfarmplanner/api/seasons/{target.pk}/copy-from/',
            {'source_season_id': 999999},
        )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data['code'], 'source_season_not_found')
        self.assertEqual(response.data['detail'], 'Source season not found.')

    def test_copy_from_returns_structured_error_for_same_season(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )

        response = self.client.post(
            f'/openfarmplanner/api/seasons/{season.pk}/copy-from/',
            {'source_season_id': season.pk},
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'], 'same_source_and_target_season')

    def test_create_resurrects_a_soft_deleted_season_for_the_same_period(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 8, 31),
        )
        self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')
        self.assertFalse(Season.objects.filter(pk=season.pk).exists())

        response = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-09-01', 'end_date': '2027-08-31',
        })

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data['id'], season.pk)
        self.assertTrue(Season.objects.filter(pk=season.pk).exists())
        self.assertEqual(Season.all_objects.filter(project=self.project).count(), 1)

    def test_create_rejects_duplicate_or_overlapping_period(self):
        Season.objects.create(
            project=self.project,
            start_date=date(2025, 9, 1),
            end_date=date(2026, 8, 31),
        )

        duplicate_response = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2025-09-01', 'end_date': '2026-08-31',
        })
        overlap_response = self.client.post('/openfarmplanner/api/seasons/', {
            'start_date': '2026-08-01', 'end_date': '2027-07-31',
        })

        self.assertEqual(duplicate_response.status_code, 400)
        self.assertEqual(overlap_response.status_code, 400)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)

    def test_planting_plans_can_be_filtered_by_season_header(self):
        season_a = Season.objects.create(project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
        season_b = Season.objects.create(project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31))
        plan_a = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season_a, planting_date=date(2026, 4, 1),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season_b, planting_date=date(2027, 4, 1),
        )

        response = self.client.get('/openfarmplanner/api/planting-plans/', HTTP_X_SEASON_ID=str(season_a.pk))
        self.assertEqual(response.status_code, 200)
        ids = [row['id'] for row in response.data['results']]
        self.assertEqual(ids, [plan_a.pk])

    def test_carried_over_plans_use_inclusive_occupancy_and_are_read_only(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
            custom_label='Overwintering 25/26',
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 8, 31),
        )
        url = '/openfarmplanner/api/planting-plans/'
        later = {'HTTP_X_SEASON_ID': str(target.pk)}
        earlier = {'HTTP_X_SEASON_ID': str(source.pk)}

        def add_plan(season, planting, harvest, harvest_end):
            plan = PlantingPlan.objects.create(
                project=self.project, season=season, crop=self.crop, bed=self.bed,
                planting_date=planting,
            )
            PlantingPlan.objects.filter(pk=plan.pk).update(
                harvest_date=harvest, harvest_end_date=harvest_end,
            )
            return plan

        carried = add_plan(source, date(2026, 8, 1), date(2026, 8, 27), target.start_date)
        outside = add_plan(source, date(2026, 8, 2), date(2026, 8, 27), source.end_date)
        draft = add_plan(source, date(2026, 8, 4), target.start_date, None)
        PlantingPlan.objects.filter(pk=draft.pk).update(bed=None)
        own = add_plan(target, target.start_date, date(2026, 9, 4), None)
        with CaptureQueriesContext(connection) as queries:
            later_plans = self.client.get(url, **later).json()['results']
        self.assertEqual([row['id'] for row in later_plans], [own.pk, carried.pk])
        self.assertFalse(later_plans[0]['carried_over'])
        self.assertTrue(later_plans[1]['carried_over'])
        self.assertEqual(later_plans[1]['season'], source.pk)
        self.assertEqual(later_plans[1]['origin_season_label'], 'Overwintering 25/26')
        self.assertEqual(later_plans[1]['occupancy_end_date'], target.start_date.isoformat())
        fallback = add_plan(source, date(2026, 8, 3), target.start_date, None)
        with self.assertNumQueries(len(queries)):
            extra_rows = self.client.get(url, **later).json()['results']
        self.assertEqual({row['id'] for row in extra_rows}, {own.pk, carried.pk, fallback.pk})
        self.assertTrue(next(row for row in extra_rows if row['id'] == fallback.pk)['carried_over'])
        location_plans = self.client.get(url, {'location': self.location.pk}, **later)
        listed_ids = {row['id'] for row in location_plans.data['results']}
        self.assertEqual(listed_ids, {own.pk, carried.pk, fallback.pk})
        invalid_location = self.client.get(url, {'location': 'invalid'}, **later)
        self.assertEqual(invalid_location.data['results'], [])
        Task.objects.create(
            project=self.project, season=source, planting_plan=carried, title='Autumn care',
        )
        current_task = Task.objects.create(
            project=self.project, season=target, planting_plan=carried, title='Winter care',
        )
        tasks = self.client.get('/openfarmplanner/api/tasks/', **later).data['results']
        self.assertEqual([row['id'] for row in tasks], [current_task.pk])
        self.assertEqual(self.client.get(f'{url}{outside.pk}/', **later).status_code, 404)
        self.assertEqual(self.client.get(f'{url}{draft.pk}/', **later).status_code, 404)
        draft_details = self.client.get(f'{url}{draft.pk}/', {'across_seasons': 'true'}, **later)
        self.assertEqual(draft_details.status_code, 200)
        self.assertFalse(draft_details.data['carried_over'])
        details = self.client.get(f'{url}{carried.pk}/', **later)
        self.assertEqual(details.status_code, 200, details.data)
        self.assertTrue(details.json()['carried_over'])
        blocked = self.client.patch(f'{url}{carried.pk}/', {'notes': 'Blocked edit'}, **later)
        self.assertEqual(blocked.status_code, 404)
        self.assertEqual(self.client.delete(f'{url}{carried.pk}/', **later).status_code, 404)
        updated = self.client.patch(f'{url}{carried.pk}/', {'notes': 'Origin edit'}, **earlier)
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertFalse(updated.json()['carried_over'])
        carried.refresh_from_db()
        self.assertEqual(carried.notes, 'Origin edit')
        self.assertEqual(carried.season_id, source.id)

        attachment = NoteAttachment.objects.create(
            project=self.project, planting_plan=carried, image='notes/overwintering.webp',
        )
        attachment_list = f'/openfarmplanner/api/notes/{carried.pk}/attachments/'
        attachment_detail = f'/openfarmplanner/api/attachments/{attachment.pk}/'
        self.assertEqual(self.client.get(attachment_list, **later).json()[0]['id'], attachment.pk)
        self.assertEqual(self.client.post(attachment_list, {}, **later).status_code, 404)
        self.assertEqual(self.client.delete(attachment_detail, **later).status_code, 404)
        self.assertEqual(self.client.post(attachment_list, {}, **earlier).status_code, 400)
        self.assertTrue(NoteAttachment.objects.filter(pk=attachment.pk).exists())

    def test_copy_skips_plans_already_active_in_target_for_both_date_bases(self):
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        target = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        winter = PlantingPlan.objects.create(
            project=self.project, season=source, crop=self.crop, bed=self.bed,
            planting_date=date(2025, 10, 14), notes='Overwintering fixture',
            actual_harvest_start_date=date(2026, 6, 25),
        )
        PlantingPlan.objects.filter(pk=winter.pk).update(harvest_end_date=date(2026, 7, 10))
        ending = PlantingPlan.objects.create(
            project=self.project, season=source, crop=self.crop, bed=self.bed,
            cultivation_type='direct_sowing', planting_date=date(2025, 10, 2),
            notes='Ends before the first day', actual_sowing_date=date(2025, 10, 3),
        )
        # The recorded sowing one day late shifts the harvest end onto the last day.
        PlantingPlan.objects.filter(pk=ending.pk).update(
            harvest_end_date=source.end_date - timedelta(days=1),
        )
        draft = PlantingPlan.objects.create(
            project=self.project, season=source, crop=self.crop, bed=None,
            cultivation_type='direct_sowing', planting_date=date(2025, 10, 5),
            notes='Draft awaiting its bed', actual_sowing_date=date(2025, 10, 6),
        )
        PlantingPlan.objects.filter(pk=draft.pk).update(harvest_end_date=target.start_date)
        previous = PlantingPlan.objects.values().get(pk=winter.pk)
        url = f'/openfarmplanner/api/seasons/{target.pk}/'
        for use_actual_dates in (False, True):
            with self.subTest(use_actual_dates=use_actual_dates):
                options = {'source_season_id': source.pk, 'use_actual_dates': use_actual_dates}
                preview = self.client.get(f'{url}copy-preview/', options)
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertEqual(preview.data['total'], 2)
                self.assertEqual(preview.data['continuing_count'], 1)
                copied = self.client.post(f'{url}copy-from/', options)
                self.assertEqual(copied.status_code, 200, copied.data)
                self.assertEqual(copied.data['copied_count'], preview.data['total'])
                self.assertEqual(copied.data['continuing_count'], preview.data['continuing_count'])
        self.assertCountEqual(
            PlantingPlan.objects.filter(season=target).values_list('planting_date', flat=True),
            [date(2026, 10, 2), date(2026, 10, 3), date(2026, 10, 5), date(2026, 10, 6)],
        )
        self.assertEqual(PlantingPlan.objects.values().get(pk=winter.pk), previous)


class SeasonPeriodEditApiTest(ProjectApiTestCase):
    def _patch_period(self, season, start_date, end_date):
        return self.client.patch(
            f'/openfarmplanner/api/seasons/{season.pk}/',
            {'start_date': start_date, 'end_date': end_date},
        )

    def test_period_edit_succeeds_and_updates_dates(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 5, 1),
        )

        response = self._patch_period(season, '2026-03-01', '2026-12-31')

        self.assertEqual(response.status_code, 200, getattr(response, 'data', None))
        season.refresh_from_db()
        self.assertEqual(season.start_date, date(2026, 3, 1))

    def test_period_edit_blocked_by_planting_date_outside_new_period(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 2, 10),
        )

        response = self._patch_period(season, '2026-06-01', '2026-12-31')

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'][0], 'season_period_edit_conflict')
        conflict = response.data['planting_plan_conflicts'][0]
        self.assertEqual(str(conflict['id']), str(plan.pk))
        self.assertEqual(str(conflict['planting_date']), '2026-02-10')
        season.refresh_from_db()
        self.assertEqual(season.start_date, date(2026, 1, 1))

    def test_period_edit_allows_harvest_dates_outside_new_period(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, season=season,
            planting_date=date(2026, 11, 1),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(harvest_end_date=date(2027, 3, 1))

        response = self._patch_period(season, '2026-01-01', '2026-12-15')

        self.assertEqual(response.status_code, 200, getattr(response, 'data', None))

    def test_period_edit_blocked_by_overlap_with_neighbouring_season(self):
        Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )

        response = self._patch_period(season, '2025-11-01', '2026-12-31')

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['code'][0], 'season_period_edit_conflict')
        overlap = response.data['overlap_conflicts'][0]
        self.assertEqual(str(overlap['overlap_start_date']), '2025-11-01')
        self.assertEqual(str(overlap['overlap_end_date']), '2025-12-31')


class FirstSeasonApiTest(ProjectApiTestCase):
    root_url = '/openfarmplanner/api/seasons/'

    def create_first(self, year, month, **headers):
        return self.client.post(
            f'{self.root_url}create-first/', {'start_year': year, 'start_month': month},
            format='json', **headers,
        )

    def test_first_season_defaults_are_read_only_and_future_year_is_created_directly(self):
        with patch('farm.services.seasons.date', wraps=date) as simulated_date:
            simulated_date.today.return_value = date(2026, 11, 27)
            options = self.client.get(f'{self.root_url}creation-options/')
            suggestion = self.client.get(f'{self.root_url}due-suggestion/')
        self.client.get('/openfarmplanner/api/season-setup/status/')
        self.assertEqual(options.status_code, 200)
        self.assertTrue(options.data['first_season'])
        self.assertEqual((options.data['start_day'], options.data['start_month']), (1, 1))
        self.assertEqual(options.data['due_period'], {
            'start_date': '2026-01-01', 'end_date': '2026-12-31',
        })
        self.assertEqual(suggestion.data, {'due': True, **options.data['due_period']})
        self.assertFalse(SeasonPattern.objects.filter(project=self.project).exists())
        self.assertFalse(Season.objects.filter(project=self.project).exists())

        response = self.create_first(2027, 1)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['label'], '2027')
        self.assertEqual(response.data['start_date'], '2027-01-01')
        self.assertEqual(response.data['end_date'], '2027-12-31')
        season = Season.objects.get(project=self.project)
        self.assertEqual(season.pk, response.data['id'])
        self.assertEqual(season.created_by_id, self.user.pk)
        pattern = SeasonPattern.objects.get(project=self.project)
        self.assertEqual((pattern.start_day, pattern.start_month), (1, 1))
        self.assertEqual(self.create_first(2027, 1).status_code, 409)
        self.assertEqual(self.create_first(2028, 10).status_code, 409)
        pattern.refresh_from_db()
        self.assertEqual(pattern.start_month, 1)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)

    def test_first_season_defaults_to_the_month_start_without_editing_a_saved_legacy_pattern(self):
        pattern = SeasonPattern.objects.create(project=self.project, start_day=15, start_month=10)
        with patch('farm.services.seasons.date', wraps=date) as simulated_date:
            simulated_date.today.return_value = date(2026, 10, 10)
            options = self.client.get(f'{self.root_url}creation-options/')
            suggestion = self.client.get(f'{self.root_url}due-suggestion/')
        self.assertEqual(options.data['due_period']['start_date'], '2026-10-01')
        self.assertEqual(suggestion.data['start_date'], '2026-10-01')
        self.assertEqual(options.data['start_day'], 15)
        pattern.refresh_from_db()
        self.assertEqual(pattern.start_day, 15)

        response = self.create_first(2027, 3)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['label'], '27/28')
        self.assertEqual(response.data['start_date'], '2027-03-01')
        self.assertEqual(response.data['end_date'], '2028-02-29')
        pattern.refresh_from_db()
        self.assertEqual((pattern.start_day, pattern.start_month), (1, 3))
        earlier_revision = EntityRevision.objects.get(
            project=self.project, entity_type='season_pattern', object_id=pattern.pk,
            action=EntityRevision.ACTION_CREATED,
        )
        self.assertEqual(earlier_revision.snapshot['start_day'], 15)

    def test_invalid_or_failed_creation_leaves_pattern_and_history_intact(self):
        pattern = SeasonPattern.objects.create(project=self.project, start_day=15, start_month=10)
        revision_count = EntityRevision.objects.filter(project=self.project).count()
        for year, month in ((0, 10), (9999, 10), (2027, 0), (2027, 13), (2027.5, 10)):
            with self.subTest(year=year, month=month):
                self.assertEqual(self.create_first(year, month).status_code, 400)
        with patch(
            'farm.seasons.views.SeasonViewSet.perform_create',
            side_effect=ValidationError('Failed'),
        ):
            response = self.create_first(2026, 3)
        self.assertEqual(response.status_code, 400)
        pattern.refresh_from_db()
        self.assertEqual((pattern.start_day, pattern.start_month), (15, 10))
        self.assertEqual(
            EntityRevision.objects.filter(project=self.project).count(), revision_count,
        )
        self.assertFalse(Season.objects.filter(project=self.project).exists())

    def test_first_season_flow_leaves_legacy_plans_and_deleted_periods_to_existing_flows(self):
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2024, 4, 1),
        )
        self.assertFalse(self.client.get(f'{self.root_url}creation-options/').data['first_season'])
        self.assertEqual(self.create_first(2025, 1).data['code'], 'first_season_unavailable')
        response = self.client.post('/openfarmplanner/api/season-setup/apply/', {
            'start_day': 1, 'start_month': 1,
        })
        self.assertEqual(response.status_code, 200, response.data)
        plan.refresh_from_db()
        self.assertEqual(plan.season_id, response.data['season']['id'])
        self.assertEqual(self.client.delete(f'{self.root_url}{plan.season_id}/').status_code, 204)
        self.assertFalse(self.client.get(f'{self.root_url}creation-options/').data['first_season'])
        self.assertEqual(self.create_first(2025, 1).status_code, 409)
        archived = Season.all_objects.get(pk=plan.season_id)
        self.assertIsNotNone(archived.deleted_at)

    def test_first_season_does_not_write_to_an_unauthorized_project(self):
        other = Project.objects.create(name='Other project', slug='other-first-season')
        response = self.create_first(2027, 10, HTTP_X_PROJECT_ID=str(other.pk))
        self.assertIn(response.status_code, (403, 404), response.data)
        self.assertFalse(Season.objects.filter(project=other).exists())
        self.assertFalse(SeasonPattern.objects.filter(project=other).exists())

    def test_latest_supported_first_season_keeps_season_views_available(self):
        response = self.create_first(9998, 10)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['end_date'], '9999-09-30')
        self.assertEqual(self.client.get(f'{self.root_url}due-suggestion/').data, {'due': False})
        options = self.client.get(f'{self.root_url}creation-options/')
        self.assertEqual(options.status_code, 200, options.data)
        self.assertIsNone(options.data['due_period'])
        preview = self.client.get('/openfarmplanner/api/season-pattern/preview/')
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertIsNone(preview.data['transition'])


class SeasonSetupApiTest(ProjectApiTestCase):
    def test_status_reports_unassigned_plans(self):
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2026, 4, 1),
        )
        response = self.client.get('/openfarmplanner/api/season-setup/status/')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data['needs_setup'])
        self.assertEqual(response.data['unassigned_planting_plan_count'], 1)

    def test_apply_assigns_existing_plans_without_touching_data(self):
        plan = PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2026, 4, 1), notes='keep me',
        )
        response = self.client.post('/openfarmplanner/api/season-setup/apply/', {
            'start_day': 1, 'start_month': 1,
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['assigned_planting_plan_count'], 1)
        plan.refresh_from_db()
        self.assertIsNotNone(plan.season_id)
        self.assertEqual(plan.notes, 'keep me')

        pattern = SeasonPattern.objects.get(project=self.project)
        self.assertEqual((pattern.start_day, pattern.start_month), (1, 1))

    def test_apply_anchors_on_the_plans_own_dates_not_on_today(self):
        """Legacy plans predating the feature must land in the season matching
        their own history, not whatever period contains "today" when a user
        happens to run the setup — see docs/seasons-architecture.md."""
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2023, 3, 1),
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2023, 9, 1),
        )

        status_response = self.client.get('/openfarmplanner/api/season-setup/status/')
        self.assertEqual(status_response.data['computed_start_date'], '2023-01-01')
        self.assertEqual(status_response.data['computed_end_date'], '2023-12-31')

        response = self.client.post('/openfarmplanner/api/season-setup/apply/', {
            'start_day': 1, 'start_month': 1,
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['assigned_planting_plan_count'], 2)
        self.assertEqual(response.data['season']['start_date'], '2023-01-01')
        self.assertEqual(response.data['season']['label'], '2023')

    def test_status_preview_reflects_an_unsaved_pattern_selection(self):
        """The dialog recomputes its preview as the user changes day/month,
        before saving — the status endpoint must support that override."""
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project, planting_date=date(2026, 4, 1),
        )
        default_response = self.client.get('/openfarmplanner/api/season-setup/status/')
        self.assertEqual(default_response.data['computed_start_date'], '2026-01-01')

        preview_response = self.client.get(
            '/openfarmplanner/api/season-setup/status/', {'start_day': 1, 'start_month': 9},
        )
        self.assertEqual(preview_response.status_code, 200)
        self.assertEqual(preview_response.data['computed_start_date'], '2025-09-01')
        self.assertEqual(preview_response.data['computed_end_date'], '2026-08-31')

        self.assertFalse(SeasonPattern.objects.filter(project=self.project).exists())

    def test_due_suggestion_advances_once_season_exists(self):
        start_date, end_date = compute_due_season_period(self.project, today=date(2026, 6, 1))
        missing = find_due_but_missing_season(self.project, today=date(2026, 6, 1))
        self.assertEqual(missing, (start_date, end_date))

        Season.objects.create(project=self.project, start_date=start_date, end_date=end_date)
        self.assertEqual(
            find_due_but_missing_season(self.project, today=date(2026, 6, 1)),
            (date(2027, 1, 1), date(2027, 12, 31)),
        )


class SeededProjectSeasonTest(ProjectApiTestCase):
    """The first-run setup modal targets pre-season projects only — a project
    the app itself just seeded must come out already assigned to a season."""

    def _assert_no_setup_needed(self):
        response = self.client.get('/openfarmplanner/api/season-setup/status/')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data['needs_setup'])
        self.assertEqual(response.data['unassigned_planting_plan_count'], 0)

    def test_demo_project_plans_are_assigned_to_the_season_of_their_dates(self):
        populate_demo_project(self.project, owner=self.user)

        plans = list(PlantingPlan.objects.filter(project=self.project))
        self.assertGreater(len(plans), 0)
        self.assertEqual({plan.season_id for plan in plans if plan.season_id is None}, set())

        seasons = {(season.start_date, season.end_date) for season in Season.objects.filter(project=self.project)}
        current_year = demo_current_year()
        self.assertEqual(seasons, {
            (date(year, 1, 1), date(year, 12, 31))
            for year in range(current_year - 3, current_year + 2)
        })
        options = self.client.get('/openfarmplanner/api/seasons/creation-options/')
        current = self.project.seasons.get(start_date__year=current_year)
        self.assertEqual(options.data['preferred_active_season_id'], current.pk)
        self._assert_no_setup_needed()

    def test_repopulating_the_demo_project_does_not_accumulate_seasons(self):
        populate_demo_project(self.project, owner=self.user)
        populate_demo_project(self.project, owner=self.user)

        self.assertEqual(Season.objects.filter(project=self.project).count(), 5)
        self._assert_no_setup_needed()

    def test_hint_test_project_plans_are_assigned_to_a_season(self):
        populate_hint_test_project(self.project, owner=self.user)

        self.assertFalse(
            PlantingPlan.objects.filter(project=self.project, season__isnull=True).exists(),
        )
        self._assert_no_setup_needed()

    def test_assignment_respects_a_non_calendar_season_pattern(self):
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': 1, 'start_month': 9},
        )
        PlantingPlan.objects.create(
            crop=self.crop, bed=self.bed, project=self.project,
            planting_date=date(2026, 4, 1),
        )

        season = assign_unassigned_planting_plans(self.project)

        self.assertIsNotNone(season)
        self.assertEqual(season.start_date, date(2025, 9, 1))
        self.assertEqual(season.end_date, date(2026, 8, 31))
        self.assertEqual(season.label, '25/26')

    def test_assignment_is_a_no_op_without_planting_plans(self):
        self.assertIsNone(assign_unassigned_planting_plans(self.project))
        self.assertEqual(Season.objects.filter(project=self.project).count(), 0)


class PlantingPlanSeasonCreateGuardTest(ProjectApiTestCase):
    """New planting plans require an active season."""

    def _create_plan(self, planting_date='2026-04-01', **headers):
        payload = {
            'crop': self.crop.id,
            'bed': self.bed.id,
            'cultivation_type': 'pre_cultivation',
            'area_usage_sqm': '2.0',
        }
        if planting_date is not None:
            payload['planting_date'] = planting_date
        return self.client.post('/openfarmplanner/api/planting-plans/', payload, **headers)

    def test_create_without_season_header_is_rejected(self):
        response = self._create_plan()
        self.assertEqual(response.status_code, 400)
        self.assertIn('season', response.data)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 0)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 0)

    def test_create_without_planting_date_is_rejected_without_active_season(self):
        response = self._create_plan(planting_date=None)
        self.assertEqual(response.status_code, 400)
        self.assertIn('season', response.data)

    def test_season_header_assigns_the_plan(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        response = self._create_plan(HTTP_X_SEASON_ID=str(season.id))

        self.assertEqual(response.status_code, 201)
        self.assertEqual(PlantingPlan.objects.get(pk=response.data['id']).season_id, season.id)
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)

    def test_repeated_creates_use_the_active_season(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self._create_plan(planting_date='2026-04-01', HTTP_X_SEASON_ID=str(season.id))
        self._create_plan(planting_date='2026-09-15', HTTP_X_SEASON_ID=str(season.id))
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project, season=season).count(), 2)


class SeasonMultiWriteRollbackTest(ProjectApiTestCase):
    """Creating seasons and copying plans is one request: all of it or nothing (#1274)."""

    def setUp(self):
        super().setUp()
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': 1, 'start_month': 1},
        )
        self.source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        for planting_date in (date(2025, 10, 15), date(2026, 3, 15)):
            PlantingPlan.objects.create(
                crop=self.crop, bed=self.bed, project=self.project,
                season=self.source, planting_date=planting_date,
            )
        self.client.raise_request_exception = False

    def _stored(self):
        return tuple(
            list(rows.filter(project=self.project).order_by('pk').values_list('pk', flat=True))
            for rows in (
                Season.all_objects, PlantingPlan.objects, Task.objects,
                EntityRevision.objects, BatchOperation.objects,
            )
        )

    def _create_and_copy(self, **options):
        return self.client.post('/openfarmplanner/api/seasons/create-and-copy/', {
            'start_date': '2027-01-01', 'end_date': '2027-12-31',
            'source_season_id': self.source.pk, **options,
        }, format='json')

    def test_failed_task_generation_leaves_no_season_and_no_copies(self):
        before = self._stored()

        with patch(
            'farm.services.seasons.generate_tasks_for_plans',
            side_effect=RuntimeError('synthetic failure after the copies were inserted'),
        ) as failing_step:
            response = self._create_and_copy()

        failing_step.assert_called_once()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(self._stored(), before)

    def test_refused_copy_returns_an_error_and_removes_the_new_season(self):
        before = self._stored()

        response = self._create_and_copy(
            rotate_parcels=True, parcel_rotation_fingerprint='0' * 64,
        )

        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'parcel_rotation_preview_changed')
        self.assertEqual(self._stored(), before)

    def test_failure_while_recording_a_copied_plan_removes_both_transition_seasons(self):
        before = self._stored()

        with patch(
            'farm.seasons.views.SeasonViewSet.record_revision',
            side_effect=RuntimeError('synthetic failure after both seasons were filled'),
        ) as failing_step:
            response = self.client.post(
                '/openfarmplanner/api/seasons/create-transition/', {'copy': True}, format='json',
            )

        failing_step.assert_called_once()
        self.assertEqual(response.status_code, 500)
        self.assertEqual(self._stored(), before)


class SeasonRestoreAnnouncementTest(ProjectApiTestCase):
    """Creating a deleted season's period again announces what comes back (#3350)."""

    BASE = '/openfarmplanner/api/seasons/'

    def setUp(self) -> None:
        super().setUp()
        SeasonPattern.objects.update_or_create(
            project=self.project, defaults={'start_day': 1, 'start_month': 1},
        )

    def _season(self, start: date, end: date) -> Season:
        return Season.objects.create(project=self.project, start_date=start, end_date=end)

    def _plan(self, season: Season, planting_date: date, **fields: Any) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project, crop=self.crop, bed=self.bed, season=season,
            planting_date=planting_date, **fields,
        )

    def _delete(self, *season_ids: int) -> None:
        for season_id in season_ids:
            self.assertEqual(self.client.delete(f'{self.BASE}{season_id}/').status_code, 204)

    def _options(self, **params: Any) -> dict:
        response = self.client.get(f'{self.BASE}creation-options/', params)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def _dates_in(self, season_id: int) -> list[date]:
        return sorted(
            PlantingPlan.objects.filter(season_id=season_id).values_list('planting_date', flat=True)
        )

    def _deleted_next_season(
        self, year: int = 2026, **source_fields: Any,
    ) -> tuple[Season, int]:
        """A season with one plan, and a deleted next season that held its copy."""
        source = self._season(date(year, 1, 1), date(year, 12, 31))
        self._plan(source, date(year, 4, 1), **source_fields)
        created = self.client.post(f'{self.BASE}create-and-copy/', {
            'start_date': f'{year + 1}-01-01', 'end_date': f'{year + 1}-12-31',
            'source_season_id': source.pk,
        })
        self.assertEqual(created.status_code, 201, created.data)
        self._delete(created.data['id'])
        return source, created.data['id']

    def test_next_season_preview_names_restored_plans_without_writing(self) -> None:
        source = self._season(date(2026, 1, 1), date(2026, 12, 31))
        self._plan(source, date(2026, 4, 1))
        target = self._season(date(2027, 1, 1), date(2027, 12, 31))
        target.custom_label = 'Spring trial'
        target.save()
        removed_earlier = self._plan(target, date(2027, 3, 1))
        self._plan(target, date(2027, 5, 1))
        self._plan(target, date(2027, 6, 1))
        self.client.delete(f'/openfarmplanner/api/planting-plans/{removed_earlier.pk}/')
        self._delete(target.pk)
        revisions = EntityRevision.objects.count()

        options = self._options()

        self.assertEqual(
            options['restored_seasons']['adopt'],
            {'label': 'Spring trial', 'planting_plan_count': 2},
        )
        self.assertEqual(EntityRevision.objects.count(), revisions)
        self.assertFalse(Season.objects.filter(pk=target.pk).exists())
        self.assertEqual(PlantingPlan.objects.exclude(season=source).count(), 0)

        created = self.client.post(self.BASE, options['due_period'])

        self.assertEqual(created.data['planting_plan_count'], 2)
        self.assertEqual(self._dates_in(target.pk), [date(2027, 5, 1), date(2027, 6, 1)])

    def test_copying_on_top_reports_both_numbers_and_creates_both(self) -> None:
        source, target_id = self._deleted_next_season()

        options = self._options()

        self.assertEqual(
            options['restored_seasons']['adopt'], {'label': '2027', 'planting_plan_count': 1},
        )
        self.assertEqual(options['copy_preview']['adopt']['copied'], 1)
        created = self.client.post(f'{self.BASE}create-and-copy/', {
            **options['due_period'], 'source_season_id': source.pk,
        })
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['planting_plan_count'], 2)
        self.assertEqual(len(self._dates_in(target_id)), 2)

    def test_a_period_without_a_deleted_season_announces_nothing(self) -> None:
        source = self._season(date(2026, 1, 1), date(2026, 12, 31))
        self._plan(source, date(2026, 4, 1))

        options = self._options(manual_start_date='2027-03-01')

        self.assertEqual(
            options['restored_seasons'], {'adopt': None, 'transition': None, 'manual': None},
        )

    def test_manual_start_names_restored_plans_and_matches_the_result(self) -> None:
        last = self._season(date(2025, 9, 1), date(2026, 8, 31))
        self._plan(last, date(2025, 10, 15))
        deleted = self._season(date(2026, 10, 1), date(2027, 12, 31))
        self._plan(deleted, date(2026, 10, 15))
        self._delete(deleted.pk)

        options = self._options(manual_start_date='2026-10-01')

        self.assertEqual(
            options['restored_seasons']['manual'], {'label': '26/27', 'planting_plan_count': 1},
        )
        self.assertIsNone(options['restored_seasons']['adopt'])
        copied = options['copy_preview']['manual']['copied']
        created = self.client.post(f'{self.BASE}create-and-copy/', {
            **options['manual_period'], 'source_season_id': last.pk,
        })
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['id'], deleted.pk)
        self.assertEqual(created.data['planting_plan_count'], 1 + copied)

    def test_transition_names_restored_plans_per_season_and_matches_the_result(self) -> None:
        last = self._season(date(2025, 9, 1), date(2026, 8, 31))
        for planting_date in (date(2025, 10, 15), date(2026, 3, 15), date(2026, 4, 15)):
            self._plan(last, planting_date)
        first = self.client.post(f'{self.BASE}create-transition/', {'copy': True})
        self.assertEqual(first.status_code, 201, first.data)
        transition_id = first.data['transition_season']['id']
        followup_id = first.data['followup_season']['id']
        self._delete(transition_id, followup_id)

        options = self._options()

        restored = options['restored_seasons']
        self.assertEqual(restored['transition']['planting_plan_count'], 1)
        self.assertEqual(restored['adopt']['planting_plan_count'], 2)
        preview = options['copy_preview']
        second = self.client.post(f'{self.BASE}create-transition/', {'copy': True})
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(
            second.data['transition_season']['planting_plan_count'],
            1 + preview['transition']['copied'],
        )
        self.assertEqual(
            second.data['followup_season']['planting_plan_count'],
            2 + preview['transition_followup']['copied'],
        )

    def _layout_fields(self) -> dict[str, Any]:
        self.bed.width_m, self.bed.length_m, self.bed.area_sqm = 2, 5, Decimal('10')
        self.bed.save()
        return {
            'area_usage_sqm': Decimal('6'),
            'layout': {
                'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 2, 'length_m': 3,
                'direction': 'along_width', 'margin_m': None,
            },
        }

    def test_copies_that_do_not_fit_leave_the_season_deleted(self) -> None:
        # Future dates: the measured bed size applies from today on.
        source, target_id = self._deleted_next_season(2090, **self._layout_fields())

        response = self.client.post(f'{self.BASE}create-and-copy/', {
            'start_date': '2091-01-01', 'end_date': '2091-12-31', 'source_season_id': source.pk,
        })

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'layout_overlapping_footprint')
        self.assertFalse(Season.objects.filter(pk=target_id).exists())
        self.assertEqual(PlantingPlan.objects.exclude(season=source).count(), 0)

    def test_transition_copies_that_do_not_fit_leave_both_seasons_deleted(self) -> None:
        # Future dates: the measured bed size applies from today on.
        last = self._season(date(2090, 9, 1), date(2091, 8, 31))
        self._plan(last, date(2090, 10, 15), **self._layout_fields())
        first = self.client.post(f'{self.BASE}create-transition/', {'copy': True})
        self.assertEqual(first.status_code, 201, first.data)
        self._delete(first.data['transition_season']['id'], first.data['followup_season']['id'])

        response = self.client.post(f'{self.BASE}create-transition/', {'copy': True})

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'layout_overlapping_footprint')
        self.assertEqual(list(Season.objects.filter(project=self.project)), [last])
        self.assertEqual(PlantingPlan.objects.exclude(season=last).count(), 0)

    def test_creation_options_queries_do_not_grow_with_restored_plans(self) -> None:
        self._season(date(2026, 1, 1), date(2026, 12, 31))
        counts = []
        for plan_count in (1, 8):
            target, _ = Season.all_objects.update_or_create(
                project=self.project, start_date=date(2027, 1, 1),
                defaults={'end_date': date(2027, 12, 31), 'deleted_at': None},
            )
            PlantingPlan.objects.filter(season=target).delete()
            for day in range(1, plan_count + 1):
                self._plan(target, date(2027, 4, day))
            self._delete(target.pk)
            with CaptureQueriesContext(connection) as captured:
                options = self._options()
            self.assertEqual(
                options['restored_seasons']['adopt']['planting_plan_count'], plan_count,
            )
            counts.append(len(captured))
        self.assertEqual(counts[0], counts[1])
