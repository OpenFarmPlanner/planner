"""Atomic apply for planting-plan imports with season confirmation and bulk writes (#2497)."""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import date
from hashlib import sha256
from typing import Any

from farm.history.import_operations import execute_import_request
from farm.history.records import current_revision_batch
from farm.models import CropTaskTemplate, PlantingPlan, Project, Season, Task
from farm.services.bed_capacity import lock_crop_layout_project
from farm.services.tasks import (
    _automatic_event_title,
    plan_event_dates,
    template_occurrence_dates,
)

from .limits import (
    PlantingPlanImportBlockedError,
    PlantingPlanImportSeasonsUnconfirmedError,
    ResolvedPlanRow,
    ResolvedSeasonInfo,
)
from .resolution import PreviewPlan, _estimate_harvest_dates, build_preview_plan


def _request_fingerprint(
    project_id: int,
    active_season_id: int | None,
    source_project_id: int | None,
    resolutions: dict[str, Any] | None,
    confirm_create_seasons: list[str],
    raw_plans: list[Any],
) -> str:
    canonical = json.dumps(
        {
            'project_id': project_id,
            'active_season_id': active_season_id,
            'source_project_id': source_project_id,
            'resolutions': resolutions or {},
            'confirm_create_seasons': sorted(set(confirm_create_seasons)),
            'plans': raw_plans,
        },
        sort_keys=True,
        separators=(',', ':'),
    )
    return sha256(canonical.encode('utf-8')).hexdigest()


def _create_confirmed_seasons(
    project: Project, missing: list[ResolvedSeasonInfo], actor_id: int,
) -> dict[str, Season]:
    created: dict[str, Season] = {}
    for info in sorted(missing, key=lambda entry: entry.start_date):
        created[info.key] = Season.objects.create(
            project=project,
            start_date=info.start_date,
            end_date=info.end_date,
            created_by_id=actor_id,
        )
    return created


def _build_history_plan(
    project: Project,
    item: ResolvedPlanRow,
    season_id: int,
    actor_id: int,
) -> PlantingPlan:
    parsed = item.parsed
    cultivation = item.effective_cultivation_type
    start = item.effective_start_date
    actual_sowing = parsed.actual_sowing_date
    actual_transplanting = parsed.actual_transplanting_date
    if start is not None:
        if cultivation == 'direct_sowing' and actual_sowing is None:
            actual_sowing = start
        elif (
            cultivation in ('pre_cultivation', 'purchased_transplant')
            and actual_transplanting is None
        ):
            actual_transplanting = start
        elif actual_sowing is None and actual_transplanting is None:
            actual_sowing = start
    actual_h_start = parsed.actual_harvest_start or parsed.planned_harvest_start
    actual_h_end = parsed.actual_harvest_end or parsed.planned_harvest_end
    return PlantingPlan(
        project=project,
        season_id=season_id,
        crop_id=item.crop_id,
        bed_id=item.bed_id,
        cultivation_type=cultivation,
        planting_date=None,
        harvest_date=None,
        harvest_end_date=None,
        harvest_date_is_explicit=False,
        harvest_end_date_is_explicit=False,
        actual_sowing_date=actual_sowing,
        actual_transplanting_date=actual_transplanting,
        actual_harvest_start_date=actual_h_start,
        recorded_harvest_end_date=actual_h_end,
        area_usage_sqm=item.resolved_area_sqm,
        notes=parsed.notes,
        created_by_id=actor_id,
        updated_by_id=actor_id,
    )


def _build_prospective_plan(
    project: Project,
    item: ResolvedPlanRow,
    season_id: int,
    actor_id: int,
    plan: PreviewPlan,
) -> PlantingPlan:
    parsed = item.parsed
    cultivation = item.effective_cultivation_type
    crop = plan.target.crops_by_id.get(item.crop_id) if item.crop_id else None
    est_start, est_end = _estimate_harvest_dates(crop, parsed.planned_planting_date, plan.target)
    h_start = (
        parsed.planned_harvest_start if parsed.planned_harvest_start is not None else est_start
    )
    h_end = parsed.planned_harvest_end if parsed.planned_harvest_end is not None else est_end
    h_start_explicit = (
        parsed.planned_harvest_start is not None and parsed.planned_harvest_start != est_start
    )
    h_end_explicit = (
        parsed.planned_harvest_end is not None and parsed.planned_harvest_end != est_end
    )
    actual_sowing = parsed.actual_sowing_date
    actual_transplanting = parsed.actual_transplanting_date
    if parsed.actual_planting_date is not None:
        if cultivation == 'direct_sowing':
            actual_sowing = parsed.actual_planting_date
        elif cultivation in ('pre_cultivation', 'purchased_transplant'):
            actual_transplanting = parsed.actual_planting_date
        elif actual_sowing is None:
            actual_sowing = parsed.actual_planting_date
    return PlantingPlan(
        project=project,
        season_id=season_id,
        crop_id=item.crop_id,
        bed_id=item.bed_id,
        cultivation_type=cultivation,
        planting_date=parsed.planned_planting_date,
        harvest_date=h_start,
        harvest_end_date=h_end,
        harvest_date_is_explicit=h_start_explicit,
        harvest_end_date_is_explicit=h_end_explicit,
        actual_sowing_date=actual_sowing,
        actual_transplanting_date=actual_transplanting,
        actual_harvest_start_date=parsed.actual_harvest_start,
        recorded_harvest_end_date=parsed.actual_harvest_end,
        area_usage_sqm=item.resolved_area_sqm,
        notes=parsed.notes,
        created_by_id=actor_id,
        updated_by_id=actor_id,
    )


def _tasks_for_plan(
    project: Project,
    plan: PlantingPlan,
    preview: PreviewPlan,
    templates: list[CropTaskTemplate],
) -> list[Task]:
    crop_index = preview.target.general_crop_index
    plan.crop = preview.target.crops_by_id.get(plan.crop_id) if plan.crop_id else None
    events = plan_event_dates(plan, crop_index)
    tasks: list[Task] = [
        Task(
            project=project,
            planting_plan=plan,
            season_id=plan.season_id,
            crop_id=plan.crop_id,
            title=_automatic_event_title(plan, event, crop_index),
            origin='automatic',
            due_date=due_date,
            calculated_due_date=due_date,
            source_key=f'plan:{plan.pk}:event:{event}',
            occurrence_index=0,
        )
        for event, due_date in events.items()
        if event != 'harvest_end'
    ]
    for tpl in templates:
        for idx, due in enumerate(template_occurrence_dates(tpl, events)):
            tasks.append(Task(
                project=project,
                planting_plan=plan,
                season_id=plan.season_id,
                crop_id=plan.crop_id,
                template=tpl,
                title=tpl.title,
                description=tpl.description,
                origin='template',
                due_date=due,
                calculated_due_date=due,
                source_key=f'plan:{plan.pk}:template:{tpl.pk}',
                occurrence_index=idx,
            ))
    return tasks


def _bulk_create_tasks_for_prospective_plans(
    project: Project,
    plans: list[PlantingPlan],
    preview: PreviewPlan,
) -> int:
    if not plans:
        return 0
    crop_ids = {p.crop_id for p in plans if p.crop_id is not None}
    templates_by_crop: dict[int, list[CropTaskTemplate]] = defaultdict(list)
    if crop_ids:
        for tpl in CropTaskTemplate.objects.filter(
            project=project, crop_id__in=crop_ids, deleted_at__isnull=True,
        ):
            templates_by_crop[tpl.crop_id].append(tpl)

    tasks_to_create = [
        task
        for plan in plans if plan.season_id
        for task in _tasks_for_plan(
            project, plan, preview, templates_by_crop.get(plan.crop_id or 0, []),
        )
    ]
    if not tasks_to_create:
        return 0
    Task.objects.bulk_create(tasks_to_create, batch_size=500, ignore_conflicts=True)
    return len(tasks_to_create)


def _write_import_plan(
    project: Project,
    preview: PreviewPlan,
    actor_id: int,
) -> tuple[list[PlantingPlan], list[Season], int]:
    missing = preview.missing_seasons_for_valid_rows()
    created_seasons_by_key = _create_confirmed_seasons(project, missing, actor_id)
    season_ids = {
        key: s.pk for key, s in created_seasons_by_key.items()
    } | {
        s.start_date.isoformat(): s.pk for s in preview.target.seasons_by_id.values()
    }

    objects_to_create: list[PlantingPlan] = []
    history_flags: list[bool] = []
    for item in preview.items:
        if item.status != 'create' or item.season_info is None:
            continue
        season_id = season_ids[item.season_info.key]
        if item.is_history:
            objects_to_create.append(_build_history_plan(project, item, season_id, actor_id))
        else:
            objects_to_create.append(
                _build_prospective_plan(project, item, season_id, actor_id, preview)
            )
        history_flags.append(item.is_history)

    created_plans = PlantingPlan.objects.bulk_create(objects_to_create, batch_size=500)
    prospective = [
        p for p, is_hist in zip(created_plans, history_flags, strict=True) if not is_hist
    ]
    task_count = _bulk_create_tasks_for_prospective_plans(project, prospective, preview)
    return created_plans, list(created_seasons_by_key.values()), task_count


def apply_planting_plan_import(
    project: Project,
    active_season: Season | None,
    raw_plans: list[Any],
    *,
    request_id: Any,
    actor_id: int,
    actor_label: str,
    language_code: str = 'de',
    source_project_id: int | None = None,
    resolutions: dict[str, Any] | None = None,
    confirm_create_seasons: list[str] | None = None,
    today: date | None = None,
) -> dict[str, Any]:
    """Revalidate under lock and atomically commit valid plans and confirmed seasons."""
    confirmed = sorted(set(confirm_create_seasons or []))
    fingerprint = _request_fingerprint(
        project.pk,
        active_season.pk if active_season else None,
        source_project_id,
        resolutions,
        confirmed,
        raw_plans,
    )

    def _run() -> dict[str, Any]:
        lock_crop_layout_project(project.pk)
        preview = build_preview_plan(
            project, active_season, raw_plans,
            language_code=language_code,
            source_project_id=source_project_id,
            resolutions=resolutions,
            today=today,
        )
        summary = preview.summary()
        if summary['create'] == 0:
            raise PlantingPlanImportBlockedError(preview.as_dict())
        missing = preview.missing_seasons_for_valid_rows()
        confirmed_set = set(confirmed)
        unconfirmed = [info.key for info in missing if info.key not in confirmed_set]
        if unconfirmed:
            raise PlantingPlanImportSeasonsUnconfirmedError(preview.as_dict(), unconfirmed)

        created_plans, created_seasons, task_count = _write_import_plan(project, preview, actor_id)
        batch = current_revision_batch()
        season_labels = [
            entry['label'] for entry in preview.season_summaries() if entry['create_count'] > 0
        ]
        return {
            'source': 'planting_plan_import',
            'batch_id': batch.pk if batch is not None else None,
            'created_count': len(created_plans),
            'season_count': len(created_seasons),
            'created_seasons': [
                {
                    'id': s.pk,
                    'label': s.label,
                    'start_date': s.start_date.isoformat(),
                    'end_date': s.end_date.isoformat(),
                }
                for s in created_seasons
            ],
            'duplicate_count': summary['duplicate'],
            'skipped_count': summary['skipped'] + summary['duplicate'],
            'error_count': summary['error'],
            'history_count': summary['history_rows'],
            'task_count': task_count,
            'season_labels': season_labels,
            'project': {'id': project.pk, 'name': project.name},
        }

    return execute_import_request(
        project,
        request_id=request_id,
        actor_id=actor_id,
        actor_label=actor_label,
        phase=None,
        run=_run,
        request_fingerprint=fingerprint,
    )
