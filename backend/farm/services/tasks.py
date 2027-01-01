"""Persist dated planting-plan events as independently completable tasks."""

import json
from collections.abc import Iterable
from contextlib import suppress
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import date, timedelta
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.db.models import F, Q, QuerySet
from django.utils import timezone

from farm.models import EntityRevision, PlantingPlan, Project, Season, Task
from farm.services.crop_inheritance import (
    build_general_crop_index,
    plan_cultivation_type,
)
from farm.services.growing_methods import resolve_plan_crop_field
from farm.services.operational_dates import recorded_field_start
from farm.services.seasonal_harvest import (
    RecurringHarvestSchedule,
    day_in_year,
    recurring_harvest_schedule,
)

AUTOMATIC_TASK_TITLES = {
    'propagation_start': 'Start propagation',
    'sowing': 'Direct sowing',
    'planting': 'Transplant',
    'harvest_start': 'Start harvesting',
    'harvest_end': 'Finish harvesting',
}
# Sowing that precedes a transplant (pre-cultivation) rather than a direct sowing.
_PROPAGATION_SOWING_TITLE = 'Sowing'


def _automatic_event_title(
    plan: PlantingPlan, event: str, crop_index: dict[int, Any] | None,
) -> str:
    if event == 'sowing' and plan_cultivation_type(plan, crop_index) != 'direct_sowing':
        return _PROPAGATION_SOWING_TITLE
    return AUTOMATIC_TASK_TITLES[event]


def _automatic_event_titles(event: str) -> tuple[str, ...]:
    """Every title generation gives the task of an event."""
    if event not in AUTOMATIC_TASK_TITLES:
        return ()
    if event == 'sowing':
        return (_PROPAGATION_SOWING_TITLE, AUTOMATIC_TASK_TITLES[event])
    return (AUTOMATIC_TASK_TITLES[event],)


def generated_task_untouched(task: Task) -> bool:
    """Whether a generated task still holds only the content generation wrote.

    Title, description and growing area are edited through the task API without any
    marker; status, date override and assignee have their own fields. A template task
    needs its template loaded (`select_related('template')`).
    """
    if task.field_id is not None:
        return False
    if task.origin == 'automatic':
        event = task.source_key.partition(':event:')[2]
        return not task.description and task.title in _automatic_event_titles(event)
    if task.origin == 'template':
        template = task.template
        return template is not None and (task.title, task.description) == (
            template.title, template.description,
        )
    return False


def _harvest_event_dates(
    plan: PlantingPlan, crop_index: dict[int, Any] | None = None,
) -> tuple[date | None, date | None]:
    computed_start, computed_end = plan.calculate_effective_harvest_dates(crop_index)
    start = plan.harvest_date or computed_start
    if plan.harvest_date_is_explicit and not plan.is_perennial_planting:
        computed_end = plan.harvest_end_from(start, crop_index)
    return start, plan.harvest_end_date or computed_end


def plan_event_dates(
    plan: PlantingPlan, crop_index: dict[int, Any] | None = None,
) -> dict[str, date]:
    """Resolve known events from the same effective timing values as the plan."""
    cultivation_type = plan_cultivation_type(plan, crop_index)
    events = {}
    if cultivation_type == 'pre_cultivation':
        if plan.planned_propagation_start_date is not None:
            events['propagation_start'] = plan.planned_propagation_start_date
        if plan.planned_sowing_date is not None:
            events['sowing'] = plan.planned_sowing_date
    if plan.planting_date:
        if cultivation_type == 'direct_sowing':
            events['sowing'] = plan.planting_date
        elif cultivation_type in ('pre_cultivation', 'purchased_transplant'):
            events['planting'] = plan.planting_date
        propagation = resolve_plan_crop_field(plan, 'propagation_duration_days', crop_index)
        if (
            cultivation_type == 'pre_cultivation' and 'propagation_start' not in events
            and propagation is not None and propagation > 0
        ):
            # A date outside the supported range is unknown, as in
            # PlantingPlan.harvest_dates_from: never a server error (#1252).
            with suppress(OverflowError):
                events['propagation_start'] = plan.planting_date - timedelta(days=propagation)
    start, end = _harvest_event_dates(plan, crop_index)
    if start:
        events['harvest_start'] = start
    if end:
        events['harvest_end'] = end
    return events


@dataclass
class _NewPlanTasks:
    """Rows collected for plans without any task yet, so they can be inserted together."""

    seasons: list[tuple[int, date, date]]
    templates_by_crop: dict[int, list[Any]]
    creates: list[Task] = dataclass_field(default_factory=list)
    revisions: list[tuple[Task, Project]] = dataclass_field(default_factory=list)

    def flush(self) -> None:
        _flush_bulk_task_creates(self.creates, self.revisions)
        self.creates.clear()
        self.revisions.clear()


@dataclass
class _TaskWrites:
    """Task rows of many plans, written together so queries do not grow with the plans."""

    creates: list[Task] = dataclass_field(default_factory=list)
    create_revisions: list[tuple[Task, Project]] = dataclass_field(default_factory=list)
    updates: dict[int, tuple[Task, list[str]]] = dataclass_field(default_factory=dict)

    def add_update(self, task: Task, changed: list[str]) -> None:
        _, fields = self.updates.setdefault(task.pk, (task, []))
        fields.extend(field for field in changed if field not in fields)

    def flush(self, projects: dict[int, Project]) -> None:
        _flush_bulk_task_creates(self.creates, self.create_revisions)
        _flush_bulk_task_updates(list(self.updates.values()), projects)


@transaction.atomic
def generate_plan_tasks(
    plan: PlantingPlan,
    *,
    crop_index: dict[int, Any] | None = None,
    include_harvest_end: bool = False,
    synchronize_harvest: bool = False,
    preserve_past_templates: bool = False,
) -> list[Task]:
    """Create missing event tasks without rewriting existing dates or user work."""
    if not _can_generate_tasks(plan):
        return []
    unassigned = list(Task.objects.select_for_update().filter(
        project_id=plan.project_id, planting_plan=plan, season__isnull=True,
    ))
    if unassigned:
        Task.objects.filter(pk__in=[task.pk for task in unassigned]).update(
            season_id=plan.season_id,
        )
        for task in unassigned:
            task.season_id = plan.season_id
            _record_task_revision(
                task, plan.project, action=EntityRevision.ACTION_UPDATED,
                changed_fields=['season_id'],
            )
    events = plan_event_dates(plan, crop_index)
    schedule = recurring_harvest_schedule(plan, crop_index)
    generate_template_tasks(
        plan, events, crop_index=crop_index, schedule=schedule,
        preserve_before=timezone.localdate() if preserve_past_templates else None,
    )
    created = []
    for event, due_date in _automatic_task_events(events, schedule, include_harvest_end):
        task = _create_automatic_task(
            plan, event, due_date, plan.season_id, 0, crop_index,
        )
        if task is not None:
            created.append(task)
    if schedule is not None:
        created.extend(_reconcile_harvest_tasks(
            plan, schedule, preserve_before=timezone.localdate() if synchronize_harvest else None,
        ))
    return created


def _can_generate_tasks(plan: PlantingPlan) -> bool:
    if not plan.season_id or plan.season.deleted_at is not None:
        return False
    if plan.season.project_id != plan.project_id:
        return False
    return not plan.crop_id or plan.crop.project_id == plan.project_id


def _automatic_task_events(
    events: dict[str, date], schedule: RecurringHarvestSchedule | None,
    include_harvest_end: bool = False,
) -> list[tuple[str, date]]:
    """The events that get a one-time task; a recurring schedule owns its harvest starts."""
    return [
        (event, due_date) for event, due_date in events.items()
        if not (event == 'harvest_end' and not include_harvest_end)
        and not (event == 'harvest_start' and schedule is not None)
    ]


def _new_automatic_task(
    plan: PlantingPlan, event: str, due_date: date, season_id: int,
    occurrence_index: int, crop_index: dict[int, Any] | None,
) -> Task:
    """An unsaved automatic task for an event that has no stored task."""
    return Task(
        project_id=plan.project_id, source_key=f'plan:{plan.pk}:event:{event}',
        occurrence_index=occurrence_index, planting_plan=plan, season_id=season_id,
        crop_id=plan.crop_id, title=_automatic_event_title(plan, event, crop_index),
        origin='automatic', due_date=due_date, calculated_due_date=due_date,
    )


def _create_automatic_task(
    plan: PlantingPlan, event: str, due_date: date, season_id: int,
    occurrence_index: int, crop_index: dict[int, Any] | None = None,
) -> Task | None:
    source_key = f'plan:{plan.pk}:event:{event}'
    if event == 'harvest_start' and occurrence_index == 0:
        history = Task.objects.filter(
            project_id=plan.project_id, source_key=source_key, occurrence_index__gt=0,
        ).filter(Q(due_date=due_date) | Q(calculated_due_date=due_date)).filter(
            Q(deleted_at__isnull=False) | Q(due_date_overridden=True)
            | Q(status__in=('completed', 'cancelled')),
        )
        if history.exists():
            return None
    task, created = Task.objects.get_or_create(
        project_id=plan.project_id,
        source_key=source_key, occurrence_index=occurrence_index,
        defaults={
            'planting_plan': plan, 'season_id': season_id, 'crop_id': plan.crop_id,
            'title': _automatic_event_title(plan, event, crop_index), 'origin': 'automatic',
            'due_date': due_date, 'calculated_due_date': due_date,
        },
    )
    if not created:
        if (
            task.suppressed_by_harvest_configuration and _editable_harvest_task(task)
            and due_date >= timezone.localdate()
        ):
            _save_synchronized_task(task, {
                'suppressed_by_harvest_configuration': False,
                'due_date': due_date, 'calculated_due_date': due_date,
                'season_id': season_id, 'crop_id': plan.crop_id,
            })
        return None
    _record_task_revision(
        task, plan.project, action=EntityRevision.ACTION_CREATED, changed_fields=['created'],
    )
    return task


def _editable_harvest_task(task: Task) -> bool:
    return (
        task.deleted_at is None and not task.due_date_overridden
        and task.status in ('pending', 'in_progress')
    )


def _can_reschedule_harvest(task: Task, preserve_before: date | None) -> bool:
    return (
        preserve_before is not None and _editable_harvest_task(task)
        and task.due_date is not None and task.due_date >= preserve_before
    )


def _harvest_task_dates(
    plan: PlantingPlan, schedule: RecurringHarvestSchedule,
) -> dict[int, tuple[date, int]]:
    if schedule.eligible_from is None or schedule.occupied_until is None:
        return {}
    seasons = Season.objects.filter(
        project_id=plan.project_id, start_date__lte=schedule.occupied_until,
        end_date__gte=schedule.eligible_from,
    ).order_by('start_date', 'pk')
    return schedule.harvest_start_dates(
        (season.pk, season.start_date, season.end_date) for season in seasons
    )


def _adopt_legacy_harvest_task(
    stored: dict[int, Task], expected: dict[int, tuple[date, int]],
    schedule: RecurringHarvestSchedule,
) -> None:
    legacy = stored.get(0)
    if legacy is None:
        return
    year = schedule.legacy_harvest_year(legacy.calculated_due_date or legacy.due_date)
    if year in expected and year not in stored:
        # Pin the identity even for protected rows so a later crop-window edit
        # cannot reinterpret a January task as work for the following occurrence.
        changes = ['occurrence_index']
        if legacy.suppressed_by_harvest_configuration:
            changes.append('suppressed_by_harvest_configuration')
        Task.objects.filter(pk=legacy.pk).update(
            occurrence_index=year, suppressed_by_harvest_configuration=False,
        )
        legacy.occurrence_index = year
        legacy.suppressed_by_harvest_configuration = False
        _record_task_revision(
            legacy, legacy.project, action=EntityRevision.ACTION_UPDATED, changed_fields=changes,
        )
        stored[year] = stored.pop(0)


def _update_recurring_harvest_task(
    task: Task, plan: PlantingPlan, due: date, season_id: int, preserve_before: date | None,
) -> None:
    changes = {}
    if task.suppressed_by_harvest_configuration and _editable_harvest_task(task):
        changes['suppressed_by_harvest_configuration'] = False
    if _can_reschedule_harvest(task, preserve_before):
        changes.update({
            'due_date': due, 'calculated_due_date': due, 'season_id': season_id,
            'crop_id': plan.crop_id,
        })
    _save_synchronized_task(task, changes)


def _reconcile_harvest_tasks(
    plan: PlantingPlan, schedule: RecurringHarvestSchedule, *, preserve_before: date | None,
    new_season_id: int | None = None, fill_past_occurrences: bool = False,
    fill_past_season_id: int | None = None,
) -> list[Task]:
    expected = _harvest_task_dates(plan, schedule)
    stored = {
        task.occurrence_index: task for task in Task.objects.select_related('season').filter(
            project_id=plan.project_id, source_key=f'plan:{plan.pk}:event:harvest_start',
        ).select_for_update(of=('self',))
    }
    _adopt_legacy_harvest_task(stored, expected, schedule)
    if new_season_id is not None:
        expected = {year: dates for year, dates in expected.items() if dates[1] == new_season_id}

    create_on_or_after = preserve_before or date.min
    if fill_past_occurrences or new_season_id is not None:
        create_on_or_after = date.min
    created = []
    for year, (due, season_id) in expected.items():
        task = stored.pop(year, None)
        if task is None:
            if due >= create_on_or_after or season_id == fill_past_season_id:
                task = _create_automatic_task(plan, 'harvest_start', due, season_id, year)
                if task is not None:
                    created.append(task)
        else:
            _update_recurring_harvest_task(task, plan, due, season_id, preserve_before)
    for task in stored.values() if new_season_id is None else ():
        hidden_season = task.season is not None and task.season.deleted_at is not None
        if not hidden_season and _can_reschedule_harvest(task, preserve_before):
            changes = (
                {'suppressed_by_harvest_configuration': True} if task.occurrence_index == 0
                else {
                    'status': 'cancelled', 'calculated_due_date': None,
                    'suppressed_by_harvest_configuration': False,
                }
            )
            _save_synchronized_task(task, changes)
    return created


def _load_one_time_harvest_tasks(
    plans: list[PlantingPlan],
) -> dict[tuple[int, str], dict[int, Task]]:
    """The stored harvest tasks of ``plans`` by project and source key, in one query."""
    tasks: dict[tuple[int, str], dict[int, Task]] = {}
    if not plans:
        return tasks
    for task in Task.objects.select_for_update().filter(
        project_id__in={plan.project_id for plan in plans},
        source_key__in=[
            f'plan:{plan.pk}:event:{event}'
            for plan in plans for event in ('harvest_start', 'harvest_end')
        ],
    ):
        key = (task.project_id, task.source_key)
        tasks.setdefault(key, {})[task.occurrence_index] = task
    return tasks


def _reconcile_one_time_harvest(
    plan: PlantingPlan, crop_index: dict[int, Any], preserve_before: date,
    stored_tasks: dict[tuple[int, str], dict[int, Task]], writes: _TaskWrites,
) -> None:
    events = plan_event_dates(plan, crop_index)
    for event in ('harvest_start', 'harvest_end'):
        stored = stored_tasks.get((plan.project_id, f'plan:{plan.pk}:event:{event}'), {})
        due = events.get(event)
        first = stored.get(0)
        if first is None:
            if event == 'harvest_start' and due is not None and due >= preserve_before:
                _add_one_time_harvest_task(plan, due, stored, crop_index, writes)
        elif due is None or first.deleted_at is not None:
            continue
        elif first.suppressed_by_harvest_configuration:
            if (
                event == 'harvest_start' and due >= preserve_before
                and _editable_harvest_task(first)
            ):
                _save_synchronized_task(first, {
                    'suppressed_by_harvest_configuration': False,
                    'due_date': due, 'calculated_due_date': due,
                    'season_id': plan.season_id, 'crop_id': plan.crop_id,
                }, writes)
        elif first.status in ('pending', 'in_progress'):
            _save_synchronized_task(first, _automatic_due_changes(first, due), writes)
    start_tasks = stored_tasks.get(
        (plan.project_id, f'plan:{plan.pk}:event:harvest_start'), {},
    )
    for index, task in start_tasks.items():
        if index > 0 and _can_reschedule_harvest(task, preserve_before):
            _save_synchronized_task(task, {'suppressed_by_harvest_configuration': True}, writes)


def _add_one_time_harvest_task(
    plan: PlantingPlan, due: date, stored: dict[int, Task], crop_index: dict[int, Any],
    writes: _TaskWrites,
) -> None:
    """Queue the missing harvest start unless protected yearly work already covers it."""
    for index, task in stored.items():
        if index > 0 and due in (task.due_date, task.calculated_due_date) and (
            task.deleted_at is not None or task.due_date_overridden
            or task.status in ('completed', 'cancelled')
        ):
            return
    task = _new_automatic_task(plan, 'harvest_start', due, plan.season_id, 0, crop_index)
    writes.creates.append(task)
    writes.create_revisions.append((task, plan.project))


def _load_recurring_sync_chunk_context(
    chunk: list[PlantingPlan],
    indexes: dict[int, dict[int, Any]],
    seasons_by_project: dict[int, list[tuple[int, date, date]]],
) -> tuple[dict[tuple[int, int], list[Any]], dict[int, list[Task]]]:
    from farm.models import CropTaskTemplate

    project_ids = {plan.project_id for plan in chunk}
    crop_ids = {plan.crop_id for plan in chunk if plan.crop_id is not None}
    plan_ids = [plan.pk for plan in chunk]

    for project_id in project_ids:
        if project_id not in indexes:
            indexes[project_id] = build_general_crop_index(project_id)
        if project_id not in seasons_by_project:
            seasons_by_project[project_id] = _project_seasons(project_id)

    templates_by_crop: dict[tuple[int, int], list[Any]] = {}
    if crop_ids:
        for template in CropTaskTemplate.objects.filter(
            project_id__in=project_ids, crop_id__in=crop_ids, deleted_at__isnull=True,
        ):
            templates_by_crop.setdefault(
                (template.project_id, template.crop_id), [],
            ).append(template)

    stored_by_plan: dict[int, list[Task]] = {}
    for task in Task.objects.select_related('season', 'template').filter(
        project_id__in=project_ids, planting_plan_id__in=plan_ids, origin='template',
    ).select_for_update(of=('self',)):
        if task.planting_plan_id is not None:
            stored_by_plan.setdefault(task.planting_plan_id, []).append(task)

    return templates_by_crop, stored_by_plan


@transaction.atomic
def synchronize_recurring_harvest_tasks(
    plans: QuerySet[PlantingPlan], *, new_season_id: int | None = None,
    cancel_obsolete: bool = False, fill_past_occurrences: bool = False,
    fill_past_season_id: int | None = None,
) -> None:
    """Reconcile harvest starts and recurring template tasks on schedule or season changes."""
    indexes: dict[int, dict[int, Any]] = {}
    seasons_by_project: dict[int, list[tuple[int, date, date]]] = {}
    preserve_before = timezone.localdate()
    if not cancel_obsolete:
        plans = plans.filter(planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL)
    plans = plans.filter(
        Q(planting_date__isnull=False) | Q(operational_start_date__isnull=False),
        season__isnull=False, season__deleted_at__isnull=True, season__project_id=F('project_id'),
        crop__project_id=F('project_id'),
    ).select_related(
        'crop', 'growing_method', 'project',
    ).order_by('pk').select_for_update(of=('self',))

    plan_ids_and_rows = list(plans)
    for offset in range(0, len(plan_ids_and_rows), 100):
        chunk = plan_ids_and_rows[offset:offset + 100]
        templates_by_crop, stored_by_plan = _load_recurring_sync_chunk_context(
            chunk, indexes, seasons_by_project,
        )
        writes = _TaskWrites()
        schedules = {
            plan.pk: recurring_harvest_schedule(plan, indexes[plan.project_id]) for plan in chunk
        }
        harvest_tasks = _load_one_time_harvest_tasks(
            [plan for plan in chunk if cancel_obsolete and schedules[plan.pk] is None],
        )
        for plan in chunk:
            crop_index = indexes[plan.project_id]
            schedule = schedules[plan.pk]
            if schedule is not None:
                _reconcile_harvest_tasks(
                    plan, schedule, preserve_before=preserve_before, new_season_id=new_season_id,
                    fill_past_occurrences=fill_past_occurrences,
                    fill_past_season_id=fill_past_season_id,
                )
            elif cancel_obsolete:
                _reconcile_one_time_harvest(
                    plan, crop_index, preserve_before, harvest_tasks, writes,
                )

            plan_templates = templates_by_crop.get((plan.project_id, plan.crop_id), [])
            plan_tasks = stored_by_plan.get(plan.pk, [])
            if plan_templates or plan_tasks:
                events = plan_event_dates(plan, crop_index)
                _reconcile_plan_templates(
                    plan, events, schedule,
                    crop_index=crop_index,
                    seasons=seasons_by_project[plan.project_id],
                    templates=plan_templates,
                    stored_tasks=plan_tasks,
                    sync_existing=True,
                    preserve_before=preserve_before,
                    new_season_id=new_season_id,
                    fill_past_occurrences=fill_past_occurrences,
                    fill_past_season_id=fill_past_season_id,
                    pending_creates=writes.creates,
                    pending_revisions=writes.create_revisions,
                    writes=writes,
                )
        writes.flush({plan.project_id: plan.project for plan in chunk})


def generate_tasks_for_plans(plans: Iterable[PlantingPlan]) -> int:
    """Share inheritance indexes across a batch, including season copies/seeders."""
    indexes = {}
    count = 0
    for plan in plans:
        if plan.project_id not in indexes:
            indexes[plan.project_id] = build_general_crop_index(plan.project_id)
        count += len(generate_plan_tasks(plan, crop_index=indexes[plan.project_id]))
    return count


@transaction.atomic
def generate_tasks_in_bulk(plans: Iterable[PlantingPlan]) -> None:
    """``generate_tasks_for_plans`` for many mostly new plans of one project.

    For seeding, where nothing else writes to the project. Templates and seasons
    are read once, and the tasks and revisions of plans without any task are
    inserted together, in the order the per-plan path would create them. Plans
    that already have a task take the per-plan path.
    """
    from farm.models import CropTaskTemplate

    plan_list = list({plan.pk: plan for plan in plans if _can_generate_tasks(plan)}.values())
    if not plan_list:
        return
    project_id = plan_list[0].project_id
    if any(plan.project_id != project_id for plan in plan_list):
        raise ValueError('Bulk task generation covers one project.')
    crop_index = build_general_crop_index(project_id)
    planned_ids = set(
        Task.objects.filter(project_id=project_id, planting_plan__in=plan_list)
        .values_list('planting_plan_id', flat=True)
    )
    batch = _NewPlanTasks(seasons=_project_seasons(project_id), templates_by_crop={})
    for template in CropTaskTemplate.objects.filter(
        project_id=project_id, deleted_at__isnull=True,
    ):
        batch.templates_by_crop.setdefault(template.crop_id, []).append(template)
    for plan in plan_list:
        if plan.pk in planned_ids:
            batch.flush()
            generate_plan_tasks(plan, crop_index=crop_index)
        else:
            _collect_new_plan_tasks(plan, crop_index, batch)
    batch.flush()


def _collect_new_plan_tasks(
    plan: PlantingPlan, crop_index: dict[int, Any], batch: _NewPlanTasks,
) -> None:
    events = plan_event_dates(plan, crop_index)
    schedule = recurring_harvest_schedule(plan, crop_index)
    _reconcile_plan_templates(
        plan, events, schedule, crop_index=crop_index,
        seasons=batch.seasons, templates=batch.templates_by_crop.get(plan.crop_id, []),
        stored_tasks=[], pending_creates=batch.creates, pending_revisions=batch.revisions,
    )
    for event, due_date in _automatic_task_events(events, schedule):
        task = _new_automatic_task(plan, event, due_date, plan.season_id, 0, crop_index)
        batch.creates.append(task)
        batch.revisions.append((task, plan.project))
    if schedule is not None:
        # Keeps the insertion order: earlier rows first, then this plan's harvests.
        batch.flush()
        _reconcile_harvest_tasks(plan, schedule, preserve_before=None)


def _flush_bulk_task_updates(
    updates: list[tuple[Task, list[str]]], projects: dict[int, Project],
) -> None:
    if not updates:
        return
    from farm.history import record_entity_revisions_bulk

    now = timezone.now()
    fields = {'updated_at'}
    entries_by_project: dict[int, list[dict[str, Any]]] = {}
    for task, changed in updates:
        task.updated_at = now
        fields.update(changed)
        entries_by_project.setdefault(task.project_id, []).append(
            _task_revision_entry(task, EntityRevision.ACTION_UPDATED, changed),
        )
    Task.objects.bulk_update([task for task, _ in updates], sorted(fields))
    for project_id, entries in entries_by_project.items():
        record_entity_revisions_bulk(project=projects[project_id], entries=entries)


def _task_revision_entry(task: Task, action: str, changed_fields: list[str]) -> dict[str, Any]:
    values = {field.attname: getattr(task, field.attname) for field in task._meta.concrete_fields}
    values['_project_version_internal'] = True
    return {
        'entity_type': 'task',
        'object_id': task.pk,
        'action': action,
        'snapshot': json.loads(json.dumps(values, cls=DjangoJSONEncoder)),
        'display_name': task.title,
        'changed_fields': changed_fields,
    }


def _save_synchronized_task(
    task: Task, changes: dict[str, Any], writes: _TaskWrites | None = None,
) -> None:
    """Record only actual changes, so repeated synchronization adds no history."""
    changed = [field for field, value in changes.items() if getattr(task, field) != value]
    if not changed:
        return
    for field in changed:
        setattr(task, field, changes[field])
    if writes is not None:
        writes.add_update(task, changed)
        return
    task.save(update_fields=[*changed, 'updated_at'])
    _record_task_revision(
        task, task.project, action=EntityRevision.ACTION_UPDATED, changed_fields=changed,
    )


def _record_task_revision(
    task: Task, project: Project, *, action: str, changed_fields: list[str],
) -> None:
    from farm.history import record_entity_revision

    record_entity_revision(project=project, **_task_revision_entry(task, action, changed_fields))


@transaction.atomic
def synchronize_plan_tasks(
    plan: PlantingPlan,
    *,
    preserve_past_templates: bool = True,
) -> None:
    """Reconcile event dates while preserving completed, overridden and deleted work."""
    # Serialize concurrent writes to one plan; the source uniqueness constraint
    # remains the final guard for concurrent task creation. Lock only the plan
    # row: crop and season are nullable, and PostgreSQL rejects FOR UPDATE on
    # the nullable side of the outer joins select_related produces for them.
    plan = (
        PlantingPlan.objects
        .select_related('crop', 'season')
        .select_for_update(of=('self',))
        .get(pk=plan.pk)
    )
    if not plan.season_id or plan.season.deleted_at is not None:
        return
    crop_index = build_general_crop_index(plan.project_id)
    generate_plan_tasks(
        plan, crop_index=crop_index, synchronize_harvest=True,
        preserve_past_templates=preserve_past_templates,
    )
    events = plan_event_dates(plan, crop_index)
    schedule = recurring_harvest_schedule(plan, crop_index)
    synchronize_template_tasks(
        plan, events, crop_index=crop_index, schedule=schedule,
        preserve_before=timezone.localdate() if preserve_past_templates else None,
    )
    _synchronize_automatic_tasks(plan, events, crop_index, schedule is not None)


def _automatic_due_changes(task: Task, due: date) -> dict[str, Any]:
    """The new baseline of an open event task; a date set by hand stays."""
    if task.due_date_overridden:
        return {'calculated_due_date': due}
    return {'calculated_due_date': due, 'due_date': due}


def _synchronize_automatic_tasks(
    plan: PlantingPlan, events: dict[str, date], crop_index: dict[int, Any], recurring: bool,
) -> None:
    preserve_before = timezone.localdate()
    prefix = f'plan:{plan.pk}:event:'
    for task in Task.objects.select_for_update().filter(
        project_id=plan.project_id, planting_plan=plan, origin='automatic', deleted_at__isnull=True,
    ):
        if not task.source_key.startswith(prefix):
            continue
        event = task.source_key[len(prefix):]
        if event not in AUTOMATIC_TASK_TITLES or task.status in ('completed', 'cancelled'):
            continue
        if event == 'harvest_start' and (recurring or task.occurrence_index > 0):
            if not recurring and _can_reschedule_harvest(task, preserve_before):
                _save_synchronized_task(task, {'suppressed_by_harvest_configuration': True})
            continue
        changes = {'season_id': plan.season_id, 'crop_id': plan.crop_id, 'field_id': None}
        if event in events:
            if event == 'sowing' and task.title in _automatic_event_titles(event):
                changes['title'] = _automatic_event_title(plan, event, crop_index)
            changes.update(_automatic_due_changes(task, events[event]))
        elif not task.due_date_overridden:
            changes['status'] = 'cancelled'
            changes['calculated_due_date'] = None
        _save_synchronized_task(task, changes)


@transaction.atomic
def detach_plan_tasks(plan: PlantingPlan) -> None:
    """Keep task history when a plan is removed; cancel obsolete automatic work."""
    for task in Task.objects.select_for_update().filter(
        project_id=plan.project_id, planting_plan=plan,
    ):
        changes = {'planting_plan_id': None}
        if (task.origin != 'manual' and task.status in ('pending', 'in_progress')
                and not task.due_date_overridden):
            changes['status'] = 'cancelled'
        _save_synchronized_task(task, changes)


def _project_seasons(project_id: int) -> list[tuple[int, date, date]]:
    return list(
        Season.objects.filter(project_id=project_id, deleted_at__isnull=True)
        .order_by('start_date', 'pk')
        .values_list('pk', 'start_date', 'end_date')
    )


def _season_for_date(due: date, seasons: list[tuple[int, date, date]]) -> int | None:
    for season_id, start, end in seasons:
        if start <= due <= end:
            return season_id
    return None


def _parse_calendar_month_day(value: str) -> tuple[int, int] | None:
    if not value or len(value) != 5 or value[2] != '-':
        return None
    try:
        month, day = int(value[:2]), int(value[3:])
        date(2000, month, day)
    except ValueError:
        return None
    return month, day


def _template_events_for_plan(
    events: dict[str, date], schedule: RecurringHarvestSchedule | None,
) -> tuple[dict[str, date], set[str]]:
    template_events = dict(events)
    annual_harvest_events: set[str] = set()
    if schedule is not None:
        first_window = schedule.first_eligible_window()
        if first_window is not None:
            _, (w_start, w_end) = first_window
            if 'harvest_start' not in template_events:
                template_events['harvest_start'] = w_start
                annual_harvest_events.add('harvest_start')
            if 'harvest_end' not in template_events:
                template_events['harvest_end'] = w_end
                annual_harvest_events.add('harvest_end')
    return template_events, annual_harvest_events


def _single_cycle_yearly_template_dates(
    plan: PlantingPlan,
    template: Any,
    events: dict[str, date],
    occupied_from: date | None,
    occupied_until: date | None,
    seasons: list[tuple[int, date, date]],
) -> dict[int, tuple[date, int]]:
    if template.reference_event == 'calendar_date':
        month_day = _parse_calendar_month_day(template.calendar_month_day)
        if (
            month_day is None
            or occupied_from is None
            or occupied_until is None
            or occupied_from > occupied_until
        ):
            return {}
        for year in range(occupied_from.year, occupied_until.year + 1):
            due = day_in_year(year, month_day)
            if occupied_from <= due <= occupied_until:
                sid = _season_for_date(due, seasons) or plan.season_id
                return {due.year: (due, sid)} if sid is not None else {}
        return {}
    due = _template_due_date(template, events)
    if due is None:
        return {}
    sid = _season_for_date(due, seasons) or plan.season_id
    return {due.year: (due, sid)} if sid is not None else {}


def _yearly_harvest_template_dates(
    template: Any,
    events: dict[str, date],
    schedule: RecurringHarvestSchedule | None,
    occupied_from: date,
    occupied_until: date,
    seasons: list[tuple[int, date, date]],
    min_s: int,
    max_s: int,
) -> dict[int, tuple[date, int]]:
    expected: dict[int, tuple[date, int]] = {}
    if schedule is None:
        due = _template_due_date(template, events)
        if due is not None and occupied_from <= due <= occupied_until:
            sid = _season_for_date(due, seasons)
            if sid is not None:
                expected[due.year] = (due, sid)
        return expected

    for year, (w_start, w_end) in schedule.eligible_windows_for_range(min_s - 11, max_s + 11):
        base = w_start if template.reference_event == 'harvest_start' else w_end
        try:
            due = base + timedelta(days=template.day_offset)
        except OverflowError:
            continue
        if occupied_from <= due <= occupied_until:
            sid = _season_for_date(due, seasons)
            if sid is not None:
                expected[year] = (due, sid)
    return expected


def _yearly_calendar_template_dates(
    template: Any,
    occupied_from: date,
    occupied_until: date,
    seasons: list[tuple[int, date, date]],
    min_s: int,
    max_s: int,
) -> dict[int, tuple[date, int]]:
    month_day = _parse_calendar_month_day(template.calendar_month_day)
    if month_day is None:
        return {}
    expected: dict[int, tuple[date, int]] = {}
    first_year = max(occupied_from.year, min_s)
    last_year = min(occupied_until.year, max_s)
    for year in range(first_year, last_year + 1):
        due = day_in_year(year, month_day)
        if occupied_from <= due <= occupied_until:
            sid = _season_for_date(due, seasons)
            if sid is not None:
                expected[year] = (due, sid)
    return expected


def _yearly_anchor_template_dates(
    plan: PlantingPlan,
    template: Any,
    events: dict[str, date],
    occupied_until: date,
    seasons: list[tuple[int, date, date]],
    crop_index: dict[int, Any] | None,
    min_s: int,
    max_s: int,
) -> dict[int, tuple[date, int]]:
    event = template.reference_event
    first_base = events.get(event)
    if first_base is None and event in ('sowing', 'planting'):
        cultivation_type = plan_cultivation_type(plan, crop_index)
        matches_sowing = event == 'sowing' and cultivation_type == 'direct_sowing'
        matches_planting = (
            event == 'planting'
            and cultivation_type in ('pre_cultivation', 'purchased_transplant')
        )
        if matches_sowing or matches_planting:
            first_base = recorded_field_start(plan, crop_index)
    if first_base is None:
        return {}
    try:
        first_due = first_base + timedelta(days=template.day_offset)
    except OverflowError:
        return {}
    month_day = (first_due.month, first_due.day)
    expected: dict[int, tuple[date, int]] = {}
    first_year = max(first_due.year, min_s)
    last_year = min(occupied_until.year, max_s)
    for year in range(first_year, last_year + 1):
        due = first_due if year == first_due.year else day_in_year(year, month_day)
        if due <= occupied_until:
            sid = _season_for_date(due, seasons)
            if sid is not None:
                expected[year] = (due, sid)
    return expected


def _yearly_template_dates(
    plan: PlantingPlan,
    template: Any,
    events: dict[str, date],
    schedule: RecurringHarvestSchedule | None,
    seasons: list[tuple[int, date, date]],
    crop_index: dict[int, Any] | None,
) -> dict[int, tuple[date, int]]:
    if template.deleted_at is not None or not seasons:
        return {}
    occupied_from = (
        schedule.occupied_from
        if schedule is not None
        else (recorded_field_start(plan, crop_index) or plan.planting_date)
    )
    occupied_until = schedule.occupied_until if schedule is not None else plan.occupancy_end_date
    if not plan.is_perennial_planting:
        return _single_cycle_yearly_template_dates(
            plan, template, events, occupied_from, occupied_until, seasons,
        )
    if occupied_from is None or occupied_until is None or occupied_from > occupied_until:
        return {}
    min_s = seasons[0][1].year
    max_s = max(end.year for _, _, end in seasons)
    event = template.reference_event
    if event in ('harvest_start', 'harvest_end'):
        return _yearly_harvest_template_dates(
            template, events, schedule, occupied_from, occupied_until, seasons, min_s, max_s,
        )
    if event == 'calendar_date':
        return _yearly_calendar_template_dates(
            template, occupied_from, occupied_until, seasons, min_s, max_s,
        )
    if event in ('propagation_start', 'sowing', 'planting'):
        return _yearly_anchor_template_dates(
            plan, template, events, occupied_until, seasons, crop_index, min_s, max_s,
        )
    return {}


def _template_due_date(template: Any, events: dict[str, date]) -> date | None:
    reference = events.get(template.reference_event)
    if reference is None or template.deleted_at is not None:
        return None
    try:
        return reference + timedelta(days=template.day_offset)
    except OverflowError:
        return None


def template_occurrence_dates(template: Any, events: dict[str, date]) -> list[date]:
    """Expand stable occurrence indices from the start event and inclusive end."""
    start = _template_due_date(template, events)
    if start is None:
        return []
    interval = template.repeat_interval_days
    if interval is None:
        return [start]
    if template.repeat_until == 'count':
        count = template.repeat_count or 0
    else:
        end = events.get(template.repeat_until)
        if end is None or end < start:
            return []
        count = (end - start).days // interval + 1
    if count > 1000:
        from rest_framework.exceptions import ValidationError

        raise ValidationError({
            'repeat_interval_days': 'A rule may generate at most 1000 tasks per plan.',
        })
    dates = []
    for index in range(count):
        try:
            dates.append(start + timedelta(days=index * interval))
        except OverflowError:
            break
    return dates


def _flush_bulk_task_creates(
    pending_creates: list[Task],
    pending_revisions: list[tuple[Task, Project]],
) -> None:
    if not pending_creates:
        return
    from farm.history import record_entity_revisions_bulk

    Task.objects.bulk_create(pending_creates)
    by_project: dict[int, tuple[Project, list[dict[str, Any]]]] = {}
    for task, project in pending_revisions:
        _, entries = by_project.setdefault(project.pk, (project, []))
        entries.append(_task_revision_entry(task, EntityRevision.ACTION_CREATED, ['created']))
    for project, entries in by_project.values():
        record_entity_revisions_bulk(project=project, entries=entries)


def _create_template_task(
    plan: PlantingPlan,
    template: Any,
    due: date,
    season_id: int,
    occurrence_index: int,
    *,
    pending_creates: list[Task] | None = None,
    pending_revisions: list[tuple[Task, Project]] | None = None,
) -> Task | None:
    source_key = f'plan:{plan.pk}:template:{template.pk}'
    if pending_creates is not None and pending_revisions is not None:
        task = Task(
            project_id=plan.project_id,
            source_key=source_key,
            occurrence_index=occurrence_index,
            planting_plan=plan,
            season_id=season_id,
            crop_id=plan.crop_id,
            template=template,
            title=template.title,
            description=template.description,
            origin='template',
            due_date=due,
            calculated_due_date=due,
        )
        pending_creates.append(task)
        pending_revisions.append((task, plan.project))
        return task
    task, created = Task.objects.get_or_create(
        project_id=plan.project_id,
        source_key=source_key,
        occurrence_index=occurrence_index,
        defaults={
            'planting_plan': plan, 'season_id': season_id, 'crop_id': plan.crop_id,
            'template': template, 'title': template.title,
            'description': template.description, 'origin': 'template',
            'due_date': due, 'calculated_due_date': due,
        },
    )
    if created:
        _record_task_revision(
            task, plan.project, action=EntityRevision.ACTION_CREATED,
            changed_fields=['created'],
        )
        return task
    return None


def _is_protected_template_task(task: Task) -> bool:
    return (
        task.deleted_at is not None
        or task.due_date_overridden
        or task.status in ('completed', 'cancelled')
    )


def _is_system_cancelled_template_task(task: Task) -> bool:
    """Whether a template task was cancelled by sync rather than by a user action.

    Sync clears ``calculated_due_date`` when cancelling; user cancellations via the
    read-only API keep it populated.
    """
    return (
        task.origin == 'template'
        and task.deleted_at is None
        and not task.due_date_overridden
        and task.status == 'cancelled'
        and task.calculated_due_date is None
    )


def _is_hidden_season(task: Task) -> bool:
    return task.season is not None and task.season.deleted_at is not None


def _cancel_task_if_open_visible(task: Task, writes: _TaskWrites | None = None) -> None:
    if _is_protected_template_task(task) or _is_hidden_season(task):
        return
    _save_synchronized_task(task, {'status': 'cancelled', 'calculated_due_date': None}, writes)


def _sync_template_task_dates(
    task: Task, plan: PlantingPlan, due: date, season_id: int, *, can_reschedule: bool,
    writes: _TaskWrites | None = None,
) -> None:
    """Refresh an open or system-cancelled template task; keep manual overrides."""
    system_cancelled = _is_system_cancelled_template_task(task)
    if task.deleted_at is not None or (
        task.status in ('completed', 'cancelled') and not system_cancelled
    ):
        return
    changes: dict[str, Any] = {'season_id': season_id, 'crop_id': plan.crop_id, 'field_id': None}
    if task.due_date_overridden:
        changes['calculated_due_date'] = due
    elif can_reschedule:
        changes.update({'due_date': due, 'calculated_due_date': due})
        if system_cancelled:
            changes['status'] = 'pending'
    else:
        return
    _save_synchronized_task(task, changes, writes)


def _adopt_occurrence_index(
    task: Task, plan: PlantingPlan, new_index: int,
) -> None:
    Task.objects.filter(pk=task.pk).update(occurrence_index=new_index)
    task.occurrence_index = new_index
    _record_task_revision(
        task, plan.project, action=EntityRevision.ACTION_UPDATED,
        changed_fields=['occurrence_index'],
    )


def _matching_template_index(
    candidates: dict[int, Task], due: date, *, match_either_date: bool = False,
) -> int | None:
    """Find a candidate matching `due`, preferring non-system-cancelled rows."""
    fallback: int | None = None
    for idx in sorted(candidates):
        task = candidates[idx]
        matches = (
            (task.calculated_due_date == due or task.due_date == due)
            if match_either_date
            else (task.calculated_due_date or task.due_date) == due
        )
        if not matches:
            continue
        if not _is_system_cancelled_template_task(task):
            return idx
        if fallback is None:
            fallback = idx
    return fallback


def _adopt_non_yearly_yearly_tasks(
    plan: PlantingPlan, stored: dict[int, Task], expected: dict[int, tuple[date, int]],
) -> None:
    """Adopt non-yearly tasks (index < 1000) whose date matches an expected year."""
    non_yearly = {idx: task for idx, task in stored.items() if idx < 1000}
    if not non_yearly:
        return
    for year, (due, _) in expected.items():
        if year in stored:
            continue
        matched_idx = _matching_template_index(non_yearly, due)
        if matched_idx is None:
            continue
        task = non_yearly.pop(matched_idx)
        _adopt_occurrence_index(task, plan, year)
        stored[year] = stored.pop(matched_idx)


def _can_reschedule_yearly_task(
    existing: Task,
    due: date,
    season_id: int,
    *,
    preserve_before: date | None,
    yearly_create_floor: date,
    fill_past_season_id: int | None,
) -> bool:
    if _is_system_cancelled_template_task(existing):
        return due >= yearly_create_floor or season_id == fill_past_season_id
    return (
        preserve_before is None
        or (existing.due_date is not None and existing.due_date >= preserve_before)
    )


def _reconcile_yearly_template(
    plan: PlantingPlan,
    template: Any,
    stored: dict[int, Task],
    events: dict[str, date],
    schedule: RecurringHarvestSchedule | None,
    seasons: list[tuple[int, date, date]],
    crop_index: dict[int, Any] | None,
    *,
    occupied_until: date | None,
    yearly_create_floor: date,
    sync_existing: bool,
    preserve_before: date | None,
    new_season_id: int | None,
    fill_past_season_id: int | None,
    pending_creates: list[Task] | None,
    pending_revisions: list[tuple[Task, Project]] | None,
    writes: _TaskWrites | None,
) -> None:
    expected = _yearly_template_dates(plan, template, events, schedule, seasons, crop_index)
    # Adopt non-yearly tasks (index < 1000) whose date matches an expected year.
    _adopt_non_yearly_yearly_tasks(plan, stored, expected)

    active_expected = (
        {year: pair for year, pair in expected.items() if pair[1] == new_season_id}
        if new_season_id is not None
        else expected
    )
    for year, (due, season_id) in active_expected.items():
        existing = stored.pop(year, None)
        if existing is None:
            if due >= yearly_create_floor or season_id == fill_past_season_id:
                _create_template_task(
                    plan, template, due, season_id, year,
                    pending_creates=pending_creates,
                    pending_revisions=pending_revisions,
                )
        elif sync_existing:
            can_reschedule = _can_reschedule_yearly_task(
                existing, due, season_id,
                preserve_before=preserve_before,
                yearly_create_floor=yearly_create_floor,
                fill_past_season_id=fill_past_season_id,
            )
            _sync_template_task_dates(
                existing, plan, due, season_id, can_reschedule=can_reschedule, writes=writes,
            )

    if not (sync_existing and new_season_id is None):
        return
    for leftover in stored.values():
        past_clearing = (
            occupied_until is not None
            and leftover.due_date is not None
            and leftover.due_date > occupied_until
        )
        non_yearly_leftover = leftover.occurrence_index < 1000
        can_cancel = (
            preserve_before is None
            or past_clearing
            or non_yearly_leftover
            or (leftover.due_date is not None and leftover.due_date >= preserve_before)
        )
        if can_cancel:
            _cancel_task_if_open_visible(leftover, writes)


def _adopt_yearly_leftovers_for_non_yearly(
    plan: PlantingPlan,
    stored: dict[int, Task],
    expected_non_yearly: dict[int, tuple[date, int]],
    *,
    sync_existing: bool,
    active_indices: set[int],
    reopen_floor: date = date.min,
    fill_past_season_id: int | None = None,
) -> set[int]:
    yearly_leftovers = {idx: task for idx, task in stored.items() if idx >= 1000}
    skip_indices: set[int] = set()
    for index, (due, season_id) in list(expected_non_yearly.items()):
        if index in stored:
            continue
        matched_idx = _matching_template_index(
            yearly_leftovers, due, match_either_date=True,
        )
        if matched_idx is None:
            continue
        matched_task = stored[matched_idx]
        reopenable = (
            sync_existing
            and index in active_indices
            and _is_system_cancelled_template_task(matched_task)
            and (due >= reopen_floor or season_id == fill_past_season_id)
        )
        if _is_protected_template_task(matched_task) and not reopenable:
            # Keep the protected row untouched and avoid creating a duplicate at `index`.
            skip_indices.add(index)
            stored.pop(matched_idx, None)
        else:
            _adopt_occurrence_index(matched_task, plan, index)
            stored[index] = stored.pop(matched_idx)
        yearly_leftovers.pop(matched_idx, None)
    return skip_indices


def _expected_non_yearly_dates(
    plan: PlantingPlan,
    template: Any,
    template_events: dict[str, date],
    seasons: list[tuple[int, date, date]],
    *,
    uses_annual_window: bool,
) -> dict[int, tuple[date, int]]:
    expected: dict[int, tuple[date, int]] = {}
    for index, due in enumerate(template_occurrence_dates(template, template_events)):
        season_id = _season_for_date(due, seasons) if uses_annual_window else plan.season_id
        if season_id is not None:
            expected[index] = (due, season_id)
    return expected


def _non_yearly_reschedule_allowed(
    existing: Task,
    due: date,
    season_id: int,
    *,
    skip_past_annual: bool,
    preserve_before: date | None,
    create_floor: date,
    fill_past_season_id: int | None,
) -> bool:
    if not skip_past_annual:
        return True
    return _can_reschedule_yearly_task(
        existing, due, season_id,
        preserve_before=preserve_before,
        yearly_create_floor=create_floor,
        fill_past_season_id=fill_past_season_id,
    )


def _reconcile_non_yearly_template(
    plan: PlantingPlan,
    template: Any,
    stored: dict[int, Task],
    template_events: dict[str, date],
    annual_harvest_events: set[str],
    seasons: list[tuple[int, date, date]],
    *,
    sync_existing: bool,
    new_season_id: int | None,
    pending_creates: list[Task] | None,
    pending_revisions: list[tuple[Task, Project]] | None,
    preserve_before: date | None = None,
    create_floor: date = date.min,
    fill_past_season_id: int | None = None,
    writes: _TaskWrites | None = None,
) -> None:
    uses_annual_window = template.reference_event in annual_harvest_events
    skip_past_annual = uses_annual_window and template.repeat_interval_days is None
    annual_floor = create_floor if skip_past_annual else date.min
    expected_non_yearly = _expected_non_yearly_dates(
        plan, template, template_events, seasons, uses_annual_window=uses_annual_window,
    )
    active_non_yearly = (
        {idx: pair for idx, pair in expected_non_yearly.items() if pair[1] == new_season_id}
        if new_season_id is not None
        else expected_non_yearly
    )
    # Preserve completed/overridden/open tasks when switching from yearly mode.
    skip_indices = _adopt_yearly_leftovers_for_non_yearly(
        plan, stored, expected_non_yearly,
        sync_existing=sync_existing,
        active_indices=set(active_non_yearly),
        reopen_floor=annual_floor,
        fill_past_season_id=fill_past_season_id,
    )
    for index, (due, season_id) in active_non_yearly.items():
        if index in skip_indices:
            continue
        existing = stored.pop(index, None)
        if existing is None:
            if due >= annual_floor or season_id == fill_past_season_id:
                _create_template_task(
                    plan, template, due, season_id, index,
                    pending_creates=pending_creates,
                    pending_revisions=pending_revisions,
                )
        elif sync_existing:
            can_reschedule = _non_yearly_reschedule_allowed(
                existing, due, season_id,
                skip_past_annual=skip_past_annual,
                preserve_before=preserve_before,
                create_floor=create_floor,
                fill_past_season_id=fill_past_season_id,
            )
            _sync_template_task_dates(
                existing, plan, due, season_id, can_reschedule=can_reschedule, writes=writes,
            )

    if sync_existing and new_season_id is None:
        for leftover in stored.values():
            _cancel_task_if_open_visible(leftover, writes)


def _load_plan_template_state(
    plan: PlantingPlan,
    seasons: list[tuple[int, date, date]] | None,
    templates: list[Any] | None,
    stored_tasks: list[Task] | None,
) -> tuple[list[tuple[int, date, date]], list[Any], dict[int, dict[int, Task]]]:
    from farm.models import CropTaskTemplate

    if seasons is None:
        seasons = _project_seasons(plan.project_id)
    if templates is None:
        templates = list(CropTaskTemplate.objects.filter(
            project_id=plan.project_id, crop_id=plan.crop_id, deleted_at__isnull=True,
        ))
    if stored_tasks is None:
        stored_tasks = list(
            Task.objects.select_for_update(of=('self',))
            .select_related('season', 'template')
            .filter(project_id=plan.project_id, planting_plan=plan, origin='template')
        )
    tasks_by_template: dict[int, dict[int, Task]] = {}
    for task in stored_tasks:
        if task.template_id is not None:
            tasks_by_template.setdefault(task.template_id, {})[task.occurrence_index] = task
    return seasons, templates, tasks_by_template


def _cancel_orphan_template_tasks(
    tasks_by_template: dict[int, dict[int, Task]], active_ids: set[int],
    writes: _TaskWrites | None,
) -> None:
    """Cancel open non-overridden tasks whose template was deleted or moved off this crop."""
    for orphan_template_id, orphan_map in tasks_by_template.items():
        if orphan_template_id in active_ids:
            continue
        for task in orphan_map.values():
            _cancel_task_if_open_visible(task, writes)


def _reconcile_plan_templates(
    plan: PlantingPlan,
    events: dict[str, date],
    schedule: RecurringHarvestSchedule | None,
    *,
    crop_index: dict[int, Any] | None = None,
    seasons: list[tuple[int, date, date]] | None = None,
    templates: list[Any] | None = None,
    stored_tasks: list[Task] | None = None,
    sync_existing: bool = False,
    preserve_before: date | None = None,
    new_season_id: int | None = None,
    fill_past_occurrences: bool = False,
    fill_past_season_id: int | None = None,
    pending_creates: list[Task] | None = None,
    pending_revisions: list[tuple[Task, Project]] | None = None,
    writes: _TaskWrites | None = None,
) -> None:
    seasons, templates, tasks_by_template = _load_plan_template_state(
        plan, seasons, templates, stored_tasks,
    )
    template_events, annual_harvest_events = _template_events_for_plan(events, schedule)
    active_ids = {template.pk for template in templates}
    occupied_until = schedule.occupied_until if schedule is not None else plan.occupancy_end_date
    yearly_create_floor = (
        date.min
        if (preserve_before is None or fill_past_occurrences or new_season_id is not None)
        else preserve_before
    )

    for template in templates:
        stored = tasks_by_template.pop(template.pk, {})
        if template.repeat_yearly:
            _reconcile_yearly_template(
                plan, template, stored, events, schedule, seasons, crop_index,
                occupied_until=occupied_until,
                yearly_create_floor=yearly_create_floor,
                sync_existing=sync_existing,
                preserve_before=preserve_before,
                new_season_id=new_season_id,
                fill_past_season_id=fill_past_season_id,
                pending_creates=pending_creates,
                pending_revisions=pending_revisions,
                writes=writes,
            )
        else:
            _reconcile_non_yearly_template(
                plan, template, stored, template_events, annual_harvest_events, seasons,
                sync_existing=sync_existing,
                new_season_id=new_season_id,
                pending_creates=pending_creates,
                pending_revisions=pending_revisions,
                preserve_before=preserve_before,
                create_floor=yearly_create_floor,
                fill_past_season_id=fill_past_season_id,
                writes=writes,
            )

    if sync_existing and new_season_id is None:
        _cancel_orphan_template_tasks(tasks_by_template, active_ids, writes)


def generate_template_tasks(
    plan: PlantingPlan,
    events: dict[str, date],
    *,
    crop_index: dict[int, Any] | None = None,
    schedule: RecurringHarvestSchedule | None = None,
    preserve_before: date | None = None,
) -> None:
    _reconcile_plan_templates(
        plan, events, schedule,
        crop_index=crop_index,
        sync_existing=False,
        preserve_before=preserve_before,
    )


def synchronize_template_tasks(
    plan: PlantingPlan,
    events: dict[str, date],
    *,
    crop_index: dict[int, Any] | None = None,
    schedule: RecurringHarvestSchedule | None = None,
    preserve_before: date | None = None,
) -> None:
    _reconcile_plan_templates(
        plan, events, schedule,
        crop_index=crop_index,
        sync_existing=True,
        preserve_before=preserve_before,
    )
