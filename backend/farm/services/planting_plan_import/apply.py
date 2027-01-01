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
from farm.services.actual_dates import is_future_actual_date
from farm.services.bed_capacity import (
    SuccessionRule,
    lock_crop_layout_project,
    planned_area_shortage,
)
from farm.services.planning_type import PERENNIAL
from farm.services.tasks import (
    _automatic_event_title,
    plan_event_dates,
    template_occurrence_dates,
)

from .limits import (
    PlantingPlanImportBlockedError,
    PlantingPlanImportCapacityError,
    PlantingPlanImportSeasonsUnconfirmedError,
    ResolvedPlanRow,
    ResolvedSeasonInfo,
)
from .matching import format_bed_path
from .resolution import (
    PreviewPlan,
    _estimate_harvest_dates,
    _estimate_harvest_end,
    build_preview_plan,
    suggested_clearing_date,
)


def _request_fingerprint(
    project_id: int,
    active_season_id: int | None,
    source_project_id: int | None,
    resolutions: dict[str, Any] | None,
    confirm_create_seasons: list[str],
    raw_plans: list[Any],
    *,
    credential_rules: bool = False,
) -> str:
    payload: dict[str, Any] = {
        'project_id': project_id,
        'active_season_id': active_season_id,
        'source_project_id': source_project_id,
        'resolutions': resolutions or {},
        'confirm_create_seasons': sorted(set(confirm_create_seasons)),
        'plans': raw_plans,
    }
    if credential_rules:
        # A token request never replays a browser import with the same identifier.
        payload['credential_rules'] = True
    canonical = json.dumps(
        payload,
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


def _history_clearing_date(item: ResolvedPlanRow, preview: PreviewPlan) -> date | None:
    """A perennial's clearing proposal from its actual establishment, as in the table (#2700).

    Without a standing time the date stays open; the plan then asks for it.
    """
    crop = preview.target.crops_by_id.get(item.crop_id) if item.crop_id else None
    start = item.effective_start_date
    if crop is None or start is None or item.effective_planning_type != PERENNIAL:
        return None
    return suggested_clearing_date(crop, start, preview.target)


def _reached(planned: date | None) -> date | None:
    """A planned harvest date as a history record; one still ahead has not happened."""
    return None if is_future_actual_date(planned) else planned


def _build_history_plan(
    project: Project,
    item: ResolvedPlanRow,
    season_id: int,
    actor_id: int,
    preview: PreviewPlan,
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
    actual_h_start = parsed.actual_harvest_start or _reached(parsed.planned_harvest_start)
    actual_h_end = parsed.actual_harvest_end or _reached(parsed.planned_harvest_end)
    return PlantingPlan(
        project=project,
        season_id=season_id,
        crop_id=item.crop_id,
        bed_id=item.bed_id,
        cultivation_type=cultivation,
        growing_method=item.growing_method,
        planning_type=item.effective_planning_type or PlantingPlan.PLANNING_TYPE_SINGLE_CYCLE,
        planting_date=None,
        harvest_date=None,
        harvest_end_date=None,
        harvest_date_is_explicit=False,
        harvest_end_date_is_explicit=False,
        actual_sowing_date=actual_sowing,
        actual_transplanting_date=actual_transplanting,
        actual_harvest_start_date=actual_h_start,
        recorded_harvest_end_date=actual_h_end,
        clearing_date=_history_clearing_date(item, preview),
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
    planning_type = item.effective_planning_type or PlantingPlan.PLANNING_TYPE_SINGLE_CYCLE
    est_start, est_end = _estimate_harvest_dates(
        crop, cultivation, parsed.planned_planting_date, plan.target, item.growing_method,
    )
    h_start = (
        parsed.planned_harvest_start if parsed.planned_harvest_start is not None else est_start
    )
    h_start_explicit = (
        parsed.planned_harvest_start is not None and parsed.planned_harvest_start != est_start
    )
    expected_end = (
        _estimate_harvest_end(crop, h_start, plan.target, item.growing_method)
        if h_start_explicit and planning_type != PlantingPlan.PLANNING_TYPE_PERENNIAL
        else est_end
    )
    h_end = parsed.planned_harvest_end if parsed.planned_harvest_end is not None else expected_end
    h_end_explicit = (
        parsed.planned_harvest_end is not None and parsed.planned_harvest_end != expected_end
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
        growing_method=item.growing_method,
        planning_type=planning_type,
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
) -> tuple[list[PlantingPlan], list[Season], int, dict[int, int]]:
    missing = preview.missing_seasons_for_valid_rows()
    created_seasons_by_key = _create_confirmed_seasons(project, missing, actor_id)
    season_ids = {
        key: s.pk for key, s in created_seasons_by_key.items()
    } | {
        s.start_date.isoformat(): s.pk for s in preview.target.seasons_by_id.values()
    }

    objects_to_create: list[PlantingPlan] = []
    history_flags: list[bool] = []
    row_indices: list[int] = []
    for item in preview.items:
        if item.status != 'create' or item.season_info is None:
            continue
        row_indices.append(item.parsed.index)
        season_id = season_ids[item.season_info.key]
        if item.is_history:
            objects_to_create.append(
                _build_history_plan(project, item, season_id, actor_id, preview),
            )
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
    plan_ids_by_row = {
        index: plan.pk for index, plan in zip(row_indices, created_plans, strict=True)
    }
    return created_plans, list(created_seasons_by_key.values()), task_count, plan_ids_by_row


def _check_saved_bed_capacity(
    preview: PreviewPlan, created_plans: list[PlantingPlan], plan_ids_by_row: dict[int, int],
) -> None:
    """Check every created plan with the planting-plan save rule before the commit.

    The import's own check runs on the rows in memory; this repeats it with the
    rule of the planting-plan table (dated bed sizes included) against the
    stored plans, so a token request never leaves a bed over its free area.
    """
    rule = SuccessionRule.for_project(preview.project)
    rows_by_plan_id = {plan_id: index for index, plan_id in plan_ids_by_row.items()}
    for plan in created_plans:
        bed = preview.target.beds_by_id.get(plan.bed_id) if plan.bed_id else None
        if bed is None or plan.planting_date is None:
            continue
        shortage = planned_area_shortage(plan, bed, rule)
        if shortage is not None:
            raise PlantingPlanImportCapacityError(
                rows_by_plan_id[plan.pk],
                format_bed_path(bed),
                {
                    'bed_area_sqm': float(shortage.bed_area_sqm or 0),
                    'used_area_sqm': float(shortage.used_area_sqm),
                    'requested_area_sqm': float(plan.area_usage_sqm or 0),
                },
            )


def _row_outcomes(preview: PreviewPlan, plan_ids_by_row: dict[int, int]) -> dict[str, Any]:
    """Every row with its outcome, so a client learns which rows were not created and why."""
    payload = preview.as_dict()
    items = []
    for item in payload['items']:
        plan_id = plan_ids_by_row.get(item['index'])
        items.append({
            **item,
            'status': 'created' if plan_id is not None else item['status'],
            'planting_plan_id': plan_id,
        })
    return {'items': items, 'unresolved_references': payload['unresolved_references']}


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
    credential_rules: bool = False,
    origin: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Revalidate under lock and atomically commit valid plans and confirmed seasons.

    With ``credential_rules`` (API tokens and MCP connections, #2695) the rows
    are checked against the narrower token contract and the result lists every
    row with its outcome. ``origin`` names the connection in the history entry.
    """
    confirmed = sorted(set(confirm_create_seasons or []))
    fingerprint = _request_fingerprint(
        project.pk,
        active_season.pk if active_season else None,
        source_project_id,
        resolutions,
        confirmed,
        raw_plans,
        credential_rules=credential_rules,
    )

    def _run() -> dict[str, Any]:
        lock_crop_layout_project(project.pk)
        preview = build_preview_plan(
            project, active_season, raw_plans,
            language_code=language_code,
            source_project_id=source_project_id,
            resolutions=resolutions,
            today=today,
            credential_rules=credential_rules,
        )
        summary = preview.summary()
        if summary['create'] == 0:
            raise PlantingPlanImportBlockedError(preview.as_dict())
        missing = preview.missing_seasons_for_valid_rows()
        confirmed_set = set(confirmed)
        unconfirmed = [info.key for info in missing if info.key not in confirmed_set]
        if unconfirmed:
            raise PlantingPlanImportSeasonsUnconfirmedError(preview.as_dict(), unconfirmed)

        created_plans, created_seasons, task_count, plan_ids_by_row = _write_import_plan(
            project, preview, actor_id,
        )
        if credential_rules:
            _check_saved_bed_capacity(preview, created_plans, plan_ids_by_row)
        batch = current_revision_batch()
        season_labels = [
            entry['label'] for entry in preview.season_summaries() if entry['create_count'] > 0
        ]
        result: dict[str, Any] = {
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
        if credential_rules:
            result.update(_row_outcomes(preview, plan_ids_by_row))
        return result

    return execute_import_request(
        project,
        request_id=request_id,
        actor_id=actor_id,
        actor_label=actor_label,
        phase=None,
        run=_run,
        request_fingerprint=fingerprint,
        context={'origin': origin} if origin else None,
    )
