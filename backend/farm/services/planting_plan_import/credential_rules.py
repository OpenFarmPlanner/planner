"""Narrower planting-plan import rules for API tokens and MCP connections (#2695).

A token creates only planned plans in existing seasons, with a crop, a bed,
a planned planting date and an area, so the bed-capacity check always runs.
Rows that would need a decision made in the app (actual dates, history rows,
new seasons, an accepted rotation conflict) are refused with a message that
names the next step. Timing-window findings are added as non-blocking warnings,
as the planting-plan dialog shows them.
"""

from __future__ import annotations

from typing import Any

from farm.models import Bed, Crop, PlantingPlan, Project
from farm.services.timing_window_check import TimingWindowChecker

from .limits import ImportIssue, ResolvedPlanRow

CREDENTIAL_MAX_PLANS = 50

ACTUAL_DATE_FIELDS = (
    'actual_planting_date',
    'actual_sowing_date',
    'actual_transplanting_date',
    'actual_harvest_start',
    'actual_harvest_end',
)
CREDENTIAL_ROW_FIELDS = frozenset({
    'season',
    'location',
    'parcel',
    'field',
    'bed',
    'bed_id',
    'crop',
    'variety',
    'crop_id',
    'cultivation_type',
    'planning_type',
    'growing_method',
    'planned_planting_date',
    'planned_harvest_start',
    'planned_harvest_end',
    'area_usage_sqm',
    'bed_share',
    'notes',
})
ROTATION_ACCEPTANCE_FIELDS = frozenset({
    'rotation_conflict_accepted',
    'rotation_conflict_accepted_at',
    'rotation_conflict_accepted_by',
})


def _present(raw: dict[str, Any], key: str) -> bool:
    return raw.get(key) not in (None, '')


def _field_issues(raw: dict[str, Any]) -> list[ImportIssue]:
    issues: list[ImportIssue] = []
    accepted = sorted(key for key in raw if key in ROTATION_ACCEPTANCE_FIELDS)
    if accepted:
        issues.append(ImportIssue(
            code='rotation_conflict_accepted_not_allowed', severity='error', field=accepted[0],
            detail=(
                'Accepting a crop rotation conflict is decided in the app. Remove '
                f'{", ".join(accepted)}; a rotation conflict is reported as a warning and '
                'does not block creating the plan.'
            ),
            params={'fields': accepted},
        ))
    actual = [key for key in ACTUAL_DATE_FIELDS if _present(raw, key)]
    if actual:
        issues.append(ImportIssue(
            code='actual_dates_not_allowed', severity='error', field=actual[0],
            detail=(
                f'Actual dates ({", ".join(actual)}) are recorded in the app. Remove them and '
                'send planned dates only.'
            ),
            params={'fields': actual},
        ))
    unknown = sorted(
        key for key in raw
        if key not in CREDENTIAL_ROW_FIELDS
        and key not in ROTATION_ACCEPTANCE_FIELDS
        and key not in ACTUAL_DATE_FIELDS
    )
    if unknown:
        issues.append(ImportIssue(
            code='field_not_allowed', severity='error', field=unknown[0],
            detail=(
                f'{", ".join(unknown)} cannot be set here. Remove them; allowed fields are '
                f'{", ".join(sorted(CREDENTIAL_ROW_FIELDS))}.'
            ),
            params={'fields': unknown},
        ))
    return issues


def _required_issues(raw: dict[str, Any], item: ResolvedPlanRow) -> list[ImportIssue]:
    issues: list[ImportIssue] = []
    if not _present(raw, 'crop') and not _present(raw, 'crop_id'):
        issues.append(ImportIssue(
            code='crop_required', severity='error', field='crop',
            detail='Name the crop (crop and variety) or send crop_id from list_crops.',
        ))
    if not any(_present(raw, key) for key in ('bed', 'bed_id')):
        issues.append(ImportIssue(
            code='bed_required', severity='error', field='bed',
            detail=(
                'Name the bed (location, parcel, bed) or send bed_id; suggest_beds lists '
                'suitable beds with their free area.'
            ),
        ))
    if item.parsed.planned_planting_date is None and not _present(raw, 'planned_planting_date'):
        issues.append(ImportIssue(
            code='planting_date_required', severity='error', field='planned_planting_date',
            detail='Send planned_planting_date (YYYY-MM-DD).',
        ))
    if not _present(raw, 'area_usage_sqm') and not _present(raw, 'bed_share'):
        issues.append(ImportIssue(
            code='area_required', severity='error', field='area_usage_sqm',
            detail=(
                'Send area_usage_sqm (m²) or bed_share; suggest_beds reports the free area '
                'of each bed for the period.'
            ),
        ))
    return issues


def _season_and_history_issues(item: ResolvedPlanRow) -> list[ImportIssue]:
    info = item.season_info
    if info is not None and not info.exists:
        return [ImportIssue(
            code='season_not_found', severity='error', field='season',
            detail=(
                f'Season "{info.label}" does not exist in this project and cannot be created '
                'here. Create it in the app, or use an existing season from list_seasons.'
            ),
            params={'value': info.label},
        )]
    if item.is_history:
        return [ImportIssue(
            code='history_row_not_allowed', severity='error', field='planned_planting_date',
            detail=(
                'This row lies in the past (an ended season, or planting and harvest before '
                'today) and would be stored as a record of past cultivation. Record it in '
                'the app; here only planned plans can be created.'
            ),
        )]
    return []


def apply_credential_row_rules(raw: Any, item: ResolvedPlanRow) -> None:
    """Refuse a row a token may not create; the row then stays out of every later check."""
    if item.status == 'skipped' or not isinstance(raw, dict):
        return
    issues = [
        *_field_issues(raw),
        *_required_issues(raw, item),
        *_season_and_history_issues(item),
    ]
    if issues:
        item.errors.extend(issues)
        item.status = 'error'


def add_timing_window_warnings(
    project: Project,
    item: ResolvedPlanRow,
    crop: Crop | None,
    bed: Bed | None,
    checker: TimingWindowChecker,
) -> None:
    """Report planting dates outside the crop's timing windows; never blocks the row."""
    if item.status != 'create' or crop is None or item.parsed.planned_planting_date is None:
        return
    candidate = PlantingPlan(
        project=project,
        crop=crop,
        bed=bed,
        planting_date=item.parsed.planned_planting_date,
        cultivation_type=item.effective_cultivation_type,
        growing_method=item.growing_method,
        planning_type=item.effective_planning_type or PlantingPlan.PLANNING_TYPE_SINGLE_CYCLE,
    )
    for finding in checker.check_plan(candidate):
        item.warnings.append(ImportIssue(
            code='timing_window_outside', severity='warning', field='planned_planting_date',
            detail=(
                f'The {finding.kind} date {finding.checked_date.isoformat()} lies outside the '
                "crop's timing windows."
            ),
            params=finding.as_dict(),
        ))
