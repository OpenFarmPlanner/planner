"""Yearly crop task templates for perennial plantings (#3072)."""

from datetime import date
from unittest.mock import patch

from farm.models import Crop, CropTaskTemplate, PlantingPlan, Season, Task
from farm.projects.tabular_export import DOMAINS
from farm.services.tasks import generate_plan_tasks, synchronize_plan_tasks
from farm.tests.api_base import ProjectApiTestCase


class YearlyTaskTemplateTest(ProjectApiTestCase):
    templates_url = '/openfarmplanner/api/crop-task-templates/'
    seasons_url = '/openfarmplanner/api/seasons/'
    plans_url = '/openfarmplanner/api/planting-plans/'
    tasks_url = '/openfarmplanner/api/tasks/'

    def setUp(self) -> None:
        super().setUp()
        self.season_2026 = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.season_2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season_2026.pk)
        self.blackberry = Crop.objects.create(
            project=self.project,
            name='Blackberry',
            planning_type='perennial',
            cultivation_type='purchased_transplant',
            cultivation_types=['purchased_transplant'],
            annual_harvest_window='07-01/08-31',
            standing_time_years=25,
        )

    def make_plan(self, **overrides: object) -> PlantingPlan:
        defaults = {
            'project': self.project,
            'season': self.season_2026,
            'crop': self.blackberry,
            'planning_type': 'perennial',
            'cultivation_type': 'purchased_transplant',
            'planting_date': date(2026, 1, 1),
            'clearing_date': date(2030, 12, 31),
        }
        defaults.update(overrides)
        return PlantingPlan.objects.create(**defaults)

    def make_template(self, **overrides: object) -> CropTaskTemplate:
        defaults = {
            'project': self.project,
            'crop': self.blackberry,
            'title': 'Winter pruning',
            'reference_event': 'calendar_date',
            'calendar_month_day': '02-15',
            'day_offset': 0,
            'repeat_yearly': True,
        }
        defaults.update(overrides)
        return CropTaskTemplate.objects.create(**defaults)

    def test_calendar_date_template_for_2006_perennial_in_2026_and_2027(self) -> None:
        template = self.make_template()
        plan = self.make_plan(
            planting_date=None,
            actual_transplanting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )
        generate_plan_tasks(plan)
        tasks = list(Task.objects.filter(template=template).order_by('due_date'))
        self.assertEqual(
            [(t.due_date, t.season_id, t.occurrence_index) for t in tasks],
            [
                (date(2026, 2, 15), self.season_2026.pk, 2026),
                (date(2027, 2, 15), self.season_2027.pk, 2027),
            ],
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 1, 1))
    def test_yearly_harvest_end_and_override_moves_only_target_year(self, _today) -> None:
        template = self.make_template(
            title='Post-harvest cutback',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=0,
        )
        plan = self.make_plan()
        generate_plan_tasks(plan)
        tasks = {t.occurrence_index: t for t in Task.objects.filter(template=template)}
        self.assertEqual(tasks[2026].due_date, date(2026, 8, 31))
        self.assertEqual(tasks[2026].season_id, self.season_2026.pk)
        self.assertEqual(tasks[2027].due_date, date(2027, 8, 31))
        self.assertEqual(tasks[2027].season_id, self.season_2027.pk)

        resp = self.client.put(f'{self.plans_url}{plan.pk}/harvest-window/2027/', {
            'start_date': '2027-07-05', 'end_date': '2027-09-12',
        }, format='json')
        self.assertEqual(resp.status_code, 200, resp.data)
        tasks[2026].refresh_from_db()
        tasks[2027].refresh_from_db()
        self.assertEqual(tasks[2026].due_date, date(2026, 8, 31))
        self.assertEqual(tasks[2027].due_date, date(2027, 9, 12))

    def test_yearly_planting_anniversary_and_leap_day_clamp(self) -> None:
        template = self.make_template(
            title='Fertilize',
            reference_event='planting',
            calendar_month_day='',
            day_offset=120,
        )
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        generate_plan_tasks(plan)
        tasks = list(Task.objects.filter(template=template).order_by('due_date'))
        self.assertEqual(
            [(t.due_date, t.season_id) for t in tasks],
            [(date(2026, 5, 1), self.season_2026.pk), (date(2027, 5, 1), self.season_2027.pk)],
        )

        season_2028 = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        season_2029 = Season.objects.create(
            project=self.project, start_date=date(2029, 1, 1), end_date=date(2029, 12, 31),
        )
        leap_template = self.make_template(
            title='Leap check',
            reference_event='planting',
            calendar_month_day='',
            day_offset=0,
        )
        leap_plan = self.make_plan(planting_date=date(2028, 2, 29), season=season_2028)
        generate_plan_tasks(leap_plan)
        leap_tasks = list(
            Task.objects.filter(template=leap_template, planting_plan=leap_plan)
            .order_by('due_date'),
        )
        self.assertEqual(
            [(t.due_date, t.season_id) for t in leap_tasks],
            [(date(2028, 2, 29), season_2028.pk), (date(2029, 2, 28), season_2029.pk)],
        )

    def test_one_time_harvest_end_on_perennial_uses_first_eligible_window(self) -> None:
        self.blackberry.first_harvest_delay_years = 1
        self.blackberry.save(update_fields=['first_harvest_delay_years'])
        template = self.make_template(
            title='First harvest cleanup',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
        )
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        generate_plan_tasks(plan)
        tasks = list(Task.objects.filter(template=template))
        self.assertEqual(len(tasks), 1)
        self.assertEqual(
            (tasks[0].due_date, tasks[0].season_id), (date(2027, 8, 31), self.season_2027.pk),
        )

    def test_single_cycle_plan_creates_at_most_one_yearly_task(self) -> None:
        template = self.make_template()
        plan = self.make_plan(
            planning_type='single_cycle',
            planting_date=date(2026, 1, 1),
            harvest_end_date=date(2026, 6, 1),
            harvest_end_date_is_explicit=True,
            clearing_date=None,
        )
        generate_plan_tasks(plan)
        tasks = list(Task.objects.filter(template=template, planting_plan=plan))
        self.assertEqual(len(tasks), 1)
        self.assertEqual(tasks[0].due_date, date(2026, 2, 15))

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 6, 1))
    def test_creating_template_and_editing_plan_notes_never_add_past_tasks(self, _today) -> None:
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        resp = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Winter pruning',
            'reference_event': 'calendar_date',
            'calendar_month_day': '02-15',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(resp.status_code, 201, resp.data)
        template_id = resp.data['id']
        tasks = list(Task.objects.filter(template_id=template_id).order_by('due_date'))
        self.assertEqual([t.due_date for t in tasks], [date(2027, 2, 15)])

        # Editing plan notes later must not retroactively create the past 2026-02-15 task.
        patch_resp = self.client.patch(
            f'{self.plans_url}{plan.pk}/', {'notes': 'Updated note'}, format='json',
        )
        self.assertEqual(patch_resp.status_code, 200, patch_resp.data)
        tasks = list(Task.objects.filter(template_id=template_id).order_by('due_date'))
        self.assertEqual([t.due_date for t in tasks], [date(2027, 2, 15)])

        # Creating season 2028 adds its task once without duplicates.
        s2028 = self.client.post(self.seasons_url, {
            'start_date': '2028-01-01', 'end_date': '2028-12-31',
        }, format='json')
        self.assertEqual(s2028.status_code, 201, s2028.data)
        tasks = list(Task.objects.filter(template_id=template_id).order_by('due_date'))
        self.assertEqual([t.due_date for t in tasks], [date(2027, 2, 15), date(2028, 2, 15)])

        synchronize_plan_tasks(plan)
        self.assertEqual(Task.objects.filter(template_id=template_id).count(), 2)

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 1, 1))
    def test_clearing_date_cancels_open_tasks_after_it_and_keeps_completed(self, _today) -> None:
        template = self.make_template()
        plan = self.make_plan()
        generate_plan_tasks(plan)
        t2027 = Task.objects.get(template=template, occurrence_index=2027)
        t2027.status = 'completed'
        t2027.save(update_fields=['status'])

        season_2028 = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        synchronize_plan_tasks(plan)
        t2028 = Task.objects.get(template=template, occurrence_index=2028, season=season_2028)
        self.assertEqual(t2028.status, 'pending')

        resp = self.client.patch(
            f'{self.plans_url}{plan.pk}/', {'clearing_date': '2026-12-31'}, format='json',
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        t2027.refresh_from_db()
        t2028.refresh_from_db()
        self.assertEqual(t2027.status, 'completed')
        self.assertEqual(t2028.status, 'cancelled')

    def test_cross_year_harvest_window_sep_aug_seasons_and_offset(self) -> None:
        Season.objects.filter(project=self.project).delete()
        s26_27 = Season.objects.create(
            project=self.project, start_date=date(2026, 9, 1), end_date=date(2027, 8, 31),
        )
        s27_28 = Season.objects.create(
            project=self.project, start_date=date(2027, 9, 1), end_date=date(2028, 8, 31),
        )
        self.blackberry.annual_harvest_window = '11-15/01-15'
        self.blackberry.save(update_fields=['annual_harvest_window'])
        template = self.make_template(
            title='After winter harvest',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=5,
        )
        plan = self.make_plan(
            season=s26_27, planting_date=date(2026, 9, 1), clearing_date=date(2028, 8, 31),
        )
        generate_plan_tasks(plan)
        tasks = list(Task.objects.filter(template=template).order_by('due_date'))
        self.assertEqual(
            [(t.due_date, t.season_id) for t in tasks],
            [(date(2027, 1, 20), s26_27.pk), (date(2028, 1, 20), s27_28.pk)],
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 1, 1))
    def test_switching_repeat_modes_preserves_completed_and_avoids_duplicates(self, _today) -> None:
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Mulch',
            'reference_event': 'planting',
            'day_offset': 10,
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        first = Task.objects.get(template_id=tid, planting_plan=plan)
        first.status = 'completed'
        first.save(update_fields=['status'])

        # Switch once -> yearly (adopts index 0 to 2026, adds 2027).
        yearly = self.client.patch(
            f'{self.templates_url}{tid}/', {'repeat_yearly': True}, format='json',
        )
        self.assertEqual(yearly.status_code, 200, yearly.data)
        tasks = list(Task.objects.filter(template_id=tid).order_by('due_date'))
        self.assertEqual([(t.due_date, t.status, t.occurrence_index) for t in tasks], [
            (date(2026, 1, 11), 'completed', 2026),
            (date(2027, 1, 11), 'pending', 2027),
        ])

        # Switch yearly -> interval (preserves completed 2026-01-11, no duplicate at index 0).
        interval = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': False,
            'repeat_interval_days': 7,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(interval.status_code, 200, interval.data)
        tasks = list(Task.objects.filter(template_id=tid).order_by('due_date', 'occurrence_index'))
        self.assertEqual(
            [(t.due_date, t.status) for t in tasks if t.status != 'cancelled'],
            [(date(2026, 1, 11), 'completed'), (date(2026, 1, 18), 'pending')],
        )

        # Switch interval -> yearly (keeps completed 2026-01-11, reopens 2027-01-11,
        # cancels leftover 2026-01-18).
        t2027_before = Task.objects.get(template_id=tid, occurrence_index=2027)
        self.assertEqual(t2027_before.status, 'cancelled')
        self.assertIsNone(t2027_before.calculated_due_date)
        yearly_again = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': True,
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(yearly_again.status_code, 200, yearly_again.data)
        tasks = list(Task.objects.filter(template_id=tid).order_by('due_date', 'occurrence_index'))
        self.assertEqual(
            [(t.due_date, t.status) for t in tasks if t.status != 'cancelled'],
            [(date(2026, 1, 11), 'completed'), (date(2027, 1, 11), 'pending')],
        )
        t2027_after = Task.objects.get(pk=t2027_before.pk)
        self.assertEqual(t2027_after.status, 'pending')
        self.assertEqual(t2027_after.calculated_due_date, date(2027, 1, 11))
        self.assertEqual(t2027_after.season_id, self.season_2027.pk)

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 6, 1))
    def test_yearly_once_yearly_reopens_future_and_cancels_one_time_leftover(self, _today) -> None:
        season_2028 = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Spring feed',
            'reference_event': 'calendar_date',
            'calendar_month_day': '04-10',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        initial = {t.occurrence_index: t for t in Task.objects.filter(template_id=tid)}
        self.assertEqual(sorted(initial), [2027, 2028])

        # Every year -> Once (cancels 2027/2028, creates one-time task on 2026-01-01).
        once = self.client.patch(f'{self.templates_url}{tid}/', {
            'reference_event': 'planting',
            'calendar_month_day': '',
            'day_offset': 0,
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(once.status_code, 200, once.data)
        once_task = Task.objects.get(template_id=tid, planting_plan=plan, occurrence_index=0)
        self.assertEqual((once_task.due_date, once_task.status), (date(2026, 1, 1), 'pending'))

        # Once -> Every year (reopens 2027/2028, cancels 2026-01-01, no overdue 2026-04-10).
        yearly = self.client.patch(f'{self.templates_url}{tid}/', {
            'reference_event': 'calendar_date',
            'calendar_month_day': '04-10',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(yearly.status_code, 200, yearly.data)
        open_tasks = list(
            Task.objects.filter(template_id=tid).exclude(status='cancelled').order_by('due_date'),
        )
        self.assertEqual(
            [(t.pk, t.due_date, t.calculated_due_date, t.season_id, t.status) for t in open_tasks],
            [
                (
                    initial[2027].pk, date(2027, 4, 10), date(2027, 4, 10),
                    self.season_2027.pk, 'pending',
                ),
                (
                    initial[2028].pk, date(2028, 4, 10), date(2028, 4, 10),
                    season_2028.pk, 'pending',
                ),
            ],
        )
        once_task.refresh_from_db()
        self.assertEqual(once_task.status, 'cancelled')
        self.assertIsNone(once_task.calculated_due_date)
        self.assertFalse(Task.objects.filter(template_id=tid, due_date=date(2026, 4, 10)).exists())

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 6, 1))
    def test_user_cancelled_stays_cancelled_and_past_not_reopened(self, today_mock) -> None:
        Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        self.make_plan(planting_date=date(2026, 1, 1))
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Spring feed',
            'reference_event': 'calendar_date',
            'calendar_month_day': '04-10',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']

        t2027 = Task.objects.get(template_id=tid, occurrence_index=2027)
        cancel_resp = self.client.patch(
            f'{self.tasks_url}{t2027.pk}/',
            {'status': 'cancelled'},
            format='json',
            HTTP_X_SEASON_ID=str(self.season_2027.pk),
        )
        self.assertEqual(cancel_resp.status_code, 200, cancel_resp.data)
        t2027.refresh_from_db()
        self.assertEqual(t2027.calculated_due_date, date(2027, 4, 10))

        # Every year -> Every 14 days -> Every year.
        interval = self.client.patch(f'{self.templates_url}{tid}/', {
            'reference_event': 'planting',
            'calendar_month_day': '',
            'repeat_yearly': False,
            'repeat_interval_days': 14,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(interval.status_code, 200, interval.data)
        yearly = self.client.patch(f'{self.templates_url}{tid}/', {
            'reference_event': 'calendar_date',
            'calendar_month_day': '04-10',
            'repeat_yearly': True,
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(yearly.status_code, 200, yearly.data)

        t2027.refresh_from_db()
        self.assertEqual(t2027.status, 'cancelled')
        self.assertEqual(t2027.calculated_due_date, date(2027, 4, 10))
        t2028 = Task.objects.get(template_id=tid, occurrence_index=2028)
        self.assertEqual(t2028.status, 'pending')
        self.assertEqual(
            Task.objects.filter(template_id=tid, occurrence_index__lt=1000, status='pending')
            .count(),
            0,
        )

        # Past system-cancelled task is not reopened when clock moves past its due date.
        today_mock.return_value = date(2026, 1, 1)
        past_tpl = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Early check',
            'reference_event': 'calendar_date',
            'calendar_month_day': '03-15',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(past_tpl.status_code, 201, past_tpl.data)
        ptid = past_tpl.data['id']
        once = self.client.patch(f'{self.templates_url}{ptid}/', {
            'reference_event': 'planting',
            'calendar_month_day': '',
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(once.status_code, 200, once.data)
        today_mock.return_value = date(2026, 6, 1)
        reopen = self.client.patch(f'{self.templates_url}{ptid}/', {
            'reference_event': 'calendar_date',
            'calendar_month_day': '03-15',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(reopen.status_code, 200, reopen.data)
        self.assertEqual(Task.objects.get(template_id=ptid, occurrence_index=2026).status,
                         'cancelled')
        self.assertEqual(Task.objects.get(template_id=ptid, occurrence_index=2027).status,
                         'pending')

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_yearly_interval_365_once_yearly_has_no_duplicates_and_reopens_2028(
        self, _today,
    ) -> None:
        season_2028 = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        plan = self.make_plan(planting_date=date(2026, 1, 1))
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Fertilize',
            'reference_event': 'planting',
            'day_offset': 120,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        t2027 = Task.objects.get(template_id=tid, occurrence_index=2027)
        t2028 = Task.objects.get(template_id=tid, occurrence_index=2028)

        # Yearly -> Interval (365 days, count 3) -> Once -> Yearly.
        interval = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': False,
            'repeat_interval_days': 365,
            'repeat_until': 'count',
            'repeat_count': 3,
        }, format='json')
        self.assertEqual(interval.status_code, 200, interval.data)
        once = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': False,
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(once.status_code, 200, once.data)
        yearly = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': True,
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(yearly.status_code, 200, yearly.data)

        tasks_2027 = list(Task.objects.filter(template_id=tid, due_date__year=2027))
        self.assertEqual(len(tasks_2027), 1)
        self.assertEqual(tasks_2027[0].pk, t2027.pk)
        self.assertEqual(tasks_2027[0].occurrence_index, 2027)
        self.assertEqual(tasks_2027[0].season_id, self.season_2027.pk)
        self.assertEqual(tasks_2027[0].status, 'pending')

        t2028.refresh_from_db()
        self.assertEqual(t2028.status, 'pending')
        self.assertEqual(t2028.calculated_due_date, date(2028, 5, 1))
        self.assertEqual(t2028.season_id, season_2028.pk)

        resp_2027 = self.client.get(
            self.tasks_url,
            {'planting_plan': plan.pk},
            HTTP_X_SEASON_ID=str(self.season_2027.pk),
        )
        self.assertEqual(resp_2027.status_code, 200, resp_2027.data)
        results = resp_2027.data.get('results', resp_2027.data)
        matched = [row for row in results if row['title'] == 'Fertilize']
        self.assertEqual(len(matched), 1)
        self.assertEqual(matched[0]['status'], 'pending')

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 1, 1))
    def test_interval_template_switched_off_and_back_on_reopens_tasks(self, _today) -> None:
        self.make_plan(planting_date=date(2026, 1, 1))
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Water',
            'reference_event': 'planting',
            'day_offset': 10,
            'repeat_yearly': False,
            'repeat_interval_days': 365,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        t0 = Task.objects.get(template_id=tid, occurrence_index=0)
        t1 = Task.objects.get(template_id=tid, occurrence_index=1)
        self.assertEqual((t0.due_date, t1.due_date), (date(2026, 1, 11), date(2027, 1, 11)))

        # Every N days -> Once -> Every N days.
        once = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(once.status_code, 200, once.data)
        t1.refresh_from_db()
        self.assertEqual(t1.status, 'cancelled')
        self.assertIsNone(t1.calculated_due_date)

        back = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_interval_days': 365,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(back.status_code, 200, back.data)
        t1.refresh_from_db()
        self.assertEqual(t1.status, 'pending')
        self.assertEqual(t1.calculated_due_date, date(2027, 1, 11))

        # Every N days -> Every year -> Every N days (adopts 2027 row back cleanly).
        yearly = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': True,
            'repeat_interval_days': None,
            'repeat_until': '',
            'repeat_count': None,
        }, format='json')
        self.assertEqual(yearly.status_code, 200, yearly.data)
        back_again = self.client.patch(f'{self.templates_url}{tid}/', {
            'repeat_yearly': False,
            'repeat_interval_days': 365,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(back_again.status_code, 200, back_again.data)
        self.assertEqual(Task.objects.filter(template_id=tid).count(), 2)
        self.assertEqual(Task.objects.filter(template_id=tid, status='pending').count(), 2)

        # Yearly -> Once -> Interval (365d) reopens system-cancelled yearly task without duplicate.
        yearly_tpl = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Yearly then interval',
            'reference_event': 'planting',
            'day_offset': 20,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(yearly_tpl.status_code, 201, yearly_tpl.data)
        ytid = yearly_tpl.data['id']
        y2027 = Task.objects.get(template_id=ytid, occurrence_index=2027)
        self.client.patch(f'{self.templates_url}{ytid}/', {
            'repeat_yearly': False,
        }, format='json')
        y2027.refresh_from_db()
        self.assertEqual(y2027.status, 'cancelled')
        self.client.patch(f'{self.templates_url}{ytid}/', {
            'repeat_yearly': False,
            'repeat_interval_days': 365,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        y2027.refresh_from_db()
        self.assertEqual(y2027.status, 'pending')
        self.assertEqual(y2027.occurrence_index, 1)
        self.assertEqual(Task.objects.filter(template_id=ytid, due_date__year=2027).count(), 1)

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 1, 1))
    def test_season_delete_hides_and_restore_recovers_yearly_tasks(self, _today) -> None:
        template = self.make_template()
        plan = self.make_plan()
        generate_plan_tasks(plan)
        t2027 = Task.objects.get(template=template, occurrence_index=2027)
        headers_2027 = {'HTTP_X_SEASON_ID': str(self.season_2027.pk)}
        self.assertEqual(
            self.client.delete(f'{self.seasons_url}{self.season_2027.pk}/').status_code, 204,
        )
        self.assertEqual(
            self.client.get(f'{self.tasks_url}{t2027.pk}/', **headers_2027).status_code, 404,
        )
        restored = self.client.post(f'{self.seasons_url}{self.season_2027.pk}/undelete/')
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(
            self.client.get(f'{self.tasks_url}{t2027.pk}/', **headers_2027).status_code, 200,
        )

    def test_serializer_validation_and_tabular_export_fields(self) -> None:
        # Reject invalid combinations.
        bad_payloads = [
            {
                'reference_event': 'calendar_date',
                'repeat_yearly': False,
                'calendar_month_day': '02-15',
            },
            {'reference_event': 'calendar_date', 'repeat_yearly': True, 'calendar_month_day': ''},
            {
                'reference_event': 'calendar_date',
                'repeat_yearly': True,
                'calendar_month_day': '02-30',
            },
            {
                'reference_event': 'calendar_date',
                'repeat_yearly': True,
                'calendar_month_day': '02-15',
                'day_offset': 3,
            },
            {
                'reference_event': 'planting',
                'repeat_yearly': True,
                'repeat_interval_days': 7,
                'repeat_until': 'count',
                'repeat_count': 2,
            },
            {'reference_event': 'planting', 'repeat_yearly': True, 'calendar_month_day': '02-15'},
        ]
        for extra in bad_payloads:
            resp = self.client.post(self.templates_url, {
                'crop': self.blackberry.pk,
                'title': 'Invalid',
                **extra,
            }, format='json')
            self.assertEqual(resp.status_code, 400, (extra, resp.data))

        # Saving yearly template on a single-cycle crop stays allowed (for editability).
        lettuce = Crop.objects.create(
            project=self.project, name='Lettuce', planning_type='single_cycle',
        )
        ok = self.client.post(self.templates_url, {
            'crop': lettuce.pk,
            'title': 'Legacy yearly',
            'reference_event': 'planting',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(ok.status_code, 201, ok.data)
        self.assertTrue(ok.data['repeat_yearly'])

        export_fields = next(
            fields for name, _model, fields in DOMAINS if name == 'crop_task_template'
        )
        self.assertIn('repeat_yearly', export_fields)
        self.assertIn('calendar_month_day', export_fields)

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_onetime_harvest_template_skips_overdue_on_existing_perennial_plan(
        self, _today,
    ) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )

        # Creating a one-time harvest_end template creates no overdue 2006-08-31 task.
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Finish harvest cleanup',
            'reference_event': 'harvest_end',
            'day_offset': 0,
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        self.assertFalse(Task.objects.filter(template_id=tid, planting_plan=plan).exists())

        # Editing the template (offset / switch to harvest_start) still creates no overdue task.
        updated_offset = self.client.patch(
            f'{self.templates_url}{tid}/', {'day_offset': 3}, format='json',
        )
        self.assertEqual(updated_offset.status_code, 200, updated_offset.data)
        self.assertFalse(Task.objects.filter(template_id=tid, planting_plan=plan).exists())

        updated_event = self.client.patch(
            f'{self.templates_url}{tid}/',
            {'reference_event': 'harvest_start', 'day_offset': 0},
            format='json',
        )
        self.assertEqual(updated_event.status_code, 200, updated_event.data)
        self.assertFalse(Task.objects.filter(template_id=tid, planting_plan=plan).exists())

        # Switching yearly -> once skips the past 2006 harvest_end date and cancels 2027.
        yearly = self.client.patch(
            f'{self.templates_url}{tid}/',
            {'reference_event': 'harvest_end', 'day_offset': 0, 'repeat_yearly': True},
            format='json',
        )
        self.assertEqual(yearly.status_code, 200, yearly.data)
        self.assertEqual(
            list(
                Task.objects.filter(template_id=tid, planting_plan=plan)
                .values_list('due_date', flat=True),
            ),
            [date(2027, 8, 31)],
        )
        back_to_once = self.client.patch(
            f'{self.templates_url}{tid}/', {'repeat_yearly': False}, format='json',
        )
        self.assertEqual(back_to_once.status_code, 200, back_to_once.data)
        self.assertFalse(
            Task.objects.filter(
                template_id=tid, planting_plan=plan, due_date__lt=date(2026, 12, 26),
            ).exists(),
        )
        self.assertFalse(
            Task.objects.filter(
                template_id=tid, planting_plan=plan,
            ).exclude(status='cancelled').exists(),
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_editing_notes_on_existing_perennial_plan_skips_overdue_onetime_harvest(
        self, _today,
    ) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )
        # Simulate a template that already existed before the fix with no task yet.
        template = self.make_template(
            title='Pre-existing harvest cleanup',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
        )
        resp = self.client.patch(
            f'{self.plans_url}{plan.pk}/',
            {'notes': 'Checked trellis'},
            format='json',
            HTTP_X_SEASON_ID=str(season_2006.pk),
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertFalse(Task.objects.filter(template=template, planting_plan=plan).exists())

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_onetime_harvest_does_not_reopen_past_system_cancelled_yearly_task(
        self, today_mock,
    ) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )
        today_mock.return_value = date(2006, 1, 1)
        created = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Harvest end check',
            'reference_event': 'harvest_end',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        tid = created.data['id']
        t2006 = Task.objects.get(template_id=tid, planting_plan=plan, occurrence_index=2006)

        # Put the 2006 yearly task into the system-cancelled state (due_date preserved,
        # calculated_due_date cleared) as sync leaves it when cancelling a leftover occurrence.
        t2006.status = 'cancelled'
        t2006.calculated_due_date = None
        t2006.save(update_fields=['status', 'calculated_due_date'])

        # Back in 2026, switching to one-time harvest_end must not reopen or duplicate 2006-08-31.
        today_mock.return_value = date(2026, 12, 26)
        once = self.client.patch(
            f'{self.templates_url}{tid}/',
            {'reference_event': 'harvest_end', 'calendar_month_day': '', 'repeat_yearly': False},
            format='json',
        )
        self.assertEqual(once.status_code, 200, once.data)
        t2006.refresh_from_db()
        self.assertEqual(t2006.status, 'cancelled')
        self.assertEqual(
            Task.objects.filter(template_id=tid, planting_plan=plan, due_date=date(2006, 8, 31))
            .count(),
            1,
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_new_perennial_plan_still_gets_one_task_from_onetime_harvest_template(
        self, _today,
    ) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        template = self.make_template(
            title='First harvest end',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
        )
        resp = self.client.post(
            self.plans_url,
            {
                'crop': self.blackberry.pk,
                'planning_type': 'perennial',
                'cultivation_type': 'purchased_transplant',
                'planting_date': '2006-01-01',
                'clearing_date': '2035-12-31',
                'planted_area_sqm': '10',
            },
            format='json',
            HTTP_X_SEASON_ID=str(season_2006.pk),
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        tasks = list(Task.objects.filter(template=template, planting_plan_id=resp.data['id']))
        self.assertEqual(
            [(t.due_date, t.season_id, t.occurrence_index) for t in tasks],
            [(date(2006, 8, 31), season_2006.pk, 0)],
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_non_annual_and_yearly_templates_keep_existing_behavior(self, _today) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )

        # Non-annual one-time template on planting still creates the past date.
        once = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Check transplant',
            'reference_event': 'planting',
            'day_offset': 0,
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(once.status_code, 201, once.data)
        self.assertEqual(
            list(
                Task.objects.filter(template_id=once.data['id'], planting_plan=plan)
                .values_list('due_date', flat=True),
            ),
            [date(2006, 1, 1)],
        )

        # Non-annual interval template on planting still creates its past dates.
        interval = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Early watering',
            'reference_event': 'planting',
            'day_offset': 0,
            'repeat_yearly': False,
            'repeat_interval_days': 7,
            'repeat_until': 'count',
            'repeat_count': 2,
        }, format='json')
        self.assertEqual(interval.status_code, 201, interval.data)
        self.assertEqual(
            list(
                Task.objects.filter(template_id=interval.data['id'], planting_plan=plan)
                .order_by('due_date')
                .values_list('due_date', flat=True),
            ),
            [date(2006, 1, 1), date(2006, 1, 8)],
        )

        # Yearly template still skips past dates and creates only future 2027.
        yearly = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Annual harvest end',
            'reference_event': 'harvest_end',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(yearly.status_code, 201, yearly.data)
        self.assertEqual(
            list(
                Task.objects.filter(template_id=yearly.data['id'], planting_plan=plan)
                .values_list('due_date', flat=True),
            ),
            [date(2027, 8, 31)],
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_deleting_template_skips_overdue_onetime_harvest_and_cancels_own_past_tasks(
        self, _today,
    ) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )
        keep_resp = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Cut canes',
            'reference_event': 'harvest_end',
            'day_offset': 0,
            'repeat_yearly': False,
        }, format='json')
        self.assertEqual(keep_resp.status_code, 201, keep_resp.data)
        keep_id = keep_resp.data['id']
        self.assertFalse(Task.objects.filter(template_id=keep_id, planting_plan=plan).exists())

        drop_resp = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Temporary template',
            'reference_event': 'planting',
            'day_offset': 0,
            'repeat_yearly': False,
            'repeat_interval_days': 7,
            'repeat_until': 'count',
            'repeat_count': 3,
        }, format='json')
        self.assertEqual(drop_resp.status_code, 201, drop_resp.data)
        drop_id = drop_resp.data['id']
        t_open, t_done, t_override = list(
            Task.objects.filter(template_id=drop_id, planting_plan=plan)
            .order_by('occurrence_index'),
        )
        t_done.status = 'completed'
        t_done.save(update_fields=['status'])
        t_override.due_date = date(2006, 1, 20)
        t_override.due_date_overridden = True
        t_override.save(update_fields=['due_date', 'due_date_overridden'])

        deleted = self.client.delete(f'{self.templates_url}{drop_id}/')
        self.assertEqual(deleted.status_code, 204)

        # Remaining one-time harvest_end template gets no overdue 2006-08-31 task.
        self.assertFalse(Task.objects.filter(template_id=keep_id, planting_plan=plan).exists())

        # Deleted template cancels its open past task and preserves completed/overridden ones.
        t_open.refresh_from_db()
        t_done.refresh_from_db()
        t_override.refresh_from_db()
        self.assertEqual(t_open.status, 'cancelled')
        self.assertIsNone(t_open.calculated_due_date)
        self.assertEqual(t_done.status, 'completed')
        self.assertEqual(t_override.status, 'pending')
        self.assertEqual(t_override.due_date, date(2006, 1, 20))

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_deleting_template_skips_overdue_yearly_calendar_date_and_keeps_cancelled(
        self, today_mock,
    ) -> None:
        plan = self.make_plan(
            season=self.season_2026,
            planting_date=date(2026, 3, 20),
            clearing_date=date(2035, 12, 31),
        )
        # Simulate a previously system-cancelled past yearly occurrence on a May template.
        today_mock.return_value = date(2026, 1, 1)
        may = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'May check',
            'reference_event': 'calendar_date',
            'calendar_month_day': '05-05',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(may.status_code, 201, may.data)
        may_id = may.data['id']
        may_2026 = Task.objects.get(template_id=may_id, planting_plan=plan, occurrence_index=2026)
        may_2026.status = 'cancelled'
        may_2026.calculated_due_date = None
        may_2026.save(update_fields=['status', 'calculated_due_date'])

        today_mock.return_value = date(2026, 12, 26)
        april = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'April check',
            'reference_event': 'calendar_date',
            'calendar_month_day': '04-10',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(april.status_code, 201, april.data)
        april_id = april.data['id']
        self.assertFalse(
            Task.objects.filter(template_id=april_id, planting_plan=plan, due_date__year=2026)
            .exists(),
        )

        third = self.client.post(self.templates_url, {
            'crop': self.blackberry.pk,
            'title': 'Delete me',
            'reference_event': 'calendar_date',
            'calendar_month_day': '06-15',
            'day_offset': 0,
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(third.status_code, 201, third.data)
        self.assertEqual(
            self.client.delete(f'{self.templates_url}{third.data["id"]}/').status_code, 204,
        )

        self.assertFalse(
            Task.objects.filter(template_id=april_id, planting_plan=plan, due_date__year=2026)
            .exists(),
        )
        may_2026.refresh_from_db()
        self.assertEqual(may_2026.status, 'cancelled')
        self.assertEqual(
            Task.objects.filter(
                template_id=may_id, planting_plan=plan, due_date__year=2026,
            ).count(),
            1,
        )

    @patch('farm.services.tasks.timezone.localdate', return_value=date(2026, 12, 26))
    def test_deleting_template_keeps_planting_once_and_interval_behavior(self, _today) -> None:
        season_2006 = Season.objects.create(
            project=self.project, start_date=date(2006, 1, 1), end_date=date(2006, 12, 31),
        )
        plan = self.make_plan(
            season=season_2006,
            planting_date=date(2006, 1, 1),
            clearing_date=date(2035, 12, 31),
        )
        # Pre-existing planting templates without tasks yet keep creating past dates on sync.
        once = self.make_template(
            title='Transplant check',
            reference_event='planting',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
        )
        interval = self.make_template(
            title='Transplant watering',
            reference_event='planting',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
            repeat_interval_days=7,
            repeat_until='count',
            repeat_count=2,
        )
        drop = self.make_template(
            title='Drop me',
            reference_event='harvest_end',
            calendar_month_day='',
            day_offset=0,
            repeat_yearly=False,
        )
        self.assertEqual(self.client.delete(f'{self.templates_url}{drop.pk}/').status_code, 204)
        self.assertEqual(
            list(
                Task.objects.filter(template=once, planting_plan=plan)
                .values_list('due_date', flat=True),
            ),
            [date(2006, 1, 1)],
        )
        self.assertEqual(
            list(
                Task.objects.filter(template=interval, planting_plan=plan)
                .order_by('due_date')
                .values_list('due_date', flat=True),
            ),
            [date(2006, 1, 1), date(2006, 1, 8)],
        )

