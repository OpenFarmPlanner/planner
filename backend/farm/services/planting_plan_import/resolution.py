"""Multi-season validation, duplicate detection, rotation and capacity preview (#2497)."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, NamedTuple

from farm.measurements import round_area
from farm.models import Bed, Crop, CropGrowingMethod, PlantingPlan, Project, Season
from farm.services.actual_dates import (
    FUTURE_ACTUAL_DATE_CODE,
    FUTURE_ACTUAL_DATE_MESSAGE,
    is_future_actual_date,
)
from farm.services.bed_capacity import BedOccupancy, _peak_area, build_occupancy
from farm.services.crop_inheritance import (
    default_cultivation_type,
    resolve_crop_field,
    resolve_growth_duration,
)
from farm.services.crop_rotation import STATUS_CONFLICT, STATUS_HINT
from farm.services.growing_methods import (
    growing_method_name_key,
    method_allows_cultivation,
    offering_crop,
)
from farm.services.planning_type import PERENNIAL, resolve_crop_planning_type
from farm.services.timing_window_check import TimingWindowChecker

from .credential_rules import add_timing_window_warnings, apply_credential_row_rules
from .limits import (
    MIN_AREA_USAGE_SQM,
    ImportIssue,
    ParsedPlanRow,
    ReferenceOption,
    ResolvedPlanRow,
    ResolvedSeasonInfo,
    UnresolvedReference,
)
from .matching import (
    TargetIndex,
    bed_area_on_date,
    format_bed_path,
    load_target_index,
    resolve_bed,
    resolve_crop,
    resolve_season,
    season_info_from_existing,
)
from .validation import parse_plan_row

_AREA_MATCH_TOLERANCE = Decimal('0.05')
_ACTUAL_DATE_COLUMNS = (
    'actual_planting_date', 'actual_sowing_date', 'actual_transplanting_date',
    'actual_harvest_start', 'actual_harvest_end',
)


@dataclass
class PreviewPlan:
    """Complete resolved plan produced by preview and revalidated under lock by apply."""

    project: Project
    target: TargetIndex
    items: list[ResolvedPlanRow]
    unresolved_crops: list[UnresolvedReference]
    unresolved_beds: list[UnresolvedReference]

    def missing_seasons_for_valid_rows(self) -> list[ResolvedSeasonInfo]:
        needed: dict[str, ResolvedSeasonInfo] = {}
        for item in self.items:
            if item.status == 'create' and item.season_info and not item.season_info.exists:
                needed[item.season_info.key] = item.season_info
        return sorted(needed.values(), key=lambda info: info.start_date)

    def season_summaries(self) -> list[dict[str, Any]]:
        buckets: dict[str, dict[str, Any]] = {}
        for item in self.items:
            info = item.season_info
            if info is None:
                continue
            bucket = buckets.get(info.key)
            if bucket is None:
                bucket = {
                    **info.as_dict(),
                    'total_rows': 0,
                    'create_count': 0,
                    'duplicate_count': 0,
                    'skipped_count': 0,
                    'error_count': 0,
                    'open_assignment_count': 0,
                    'warning_count': 0,
                    'history_count': 0,
                }
                buckets[info.key] = bucket
            bucket['total_rows'] += 1
            bucket[f'{item.status}_count'] += 1
            if item.assignment_open:
                bucket['open_assignment_count'] += 1
            if item.warnings:
                bucket['warning_count'] += 1
            if item.is_history and item.status == 'create':
                bucket['history_count'] += 1
        return sorted(buckets.values(), key=lambda b: b['start_date'])

    def summary(self) -> dict[str, int]:
        counts = {'create': 0, 'duplicate': 0, 'skipped': 0, 'error': 0}
        warning_rows = 0
        history_rows = 0
        open_assignment_rows = 0
        for item in self.items:
            counts[item.status] += 1
            if item.assignment_open:
                open_assignment_rows += 1
            if item.warnings:
                warning_rows += 1
            if item.is_history and item.status == 'create':
                history_rows += 1
        return {
            'total': len(self.items),
            **counts,
            # Part of ``error``, so existing clients keep their meaning of it.
            'open_assignment_rows': open_assignment_rows,
            'warning_rows': warning_rows,
            'history_rows': history_rows,
            'missing_seasons': len(self.missing_seasons_for_valid_rows()),
        }

    def first_season_assignment(self) -> dict[str, Any] | None:
        """Rows placed in the first season because they were established before it (#2700)."""
        rows = [
            item for item in self.items
            if item.status == 'create'
            and any(issue.code == 'assigned_first_season' for issue in item.warnings)
        ]
        if not rows or rows[0].season_info is None:
            return None
        return {
            'season': rows[0].season_info.label,
            'row_count': len(rows),
            'standing_time_expired_count': sum(
                any(issue.code == 'standing_time_expired' for issue in item.warnings)
                for item in rows
            ),
        }

    @property
    def can_apply(self) -> bool:
        return self.summary()['create'] > 0

    def as_dict(self) -> dict[str, Any]:
        active = self.target.active_season
        active_info = (
            {
                'id': active.pk,
                'label': active.label,
                'start_date': active.start_date.isoformat(),
                'end_date': active.end_date.isoformat(),
            }
            if active is not None else None
        )
        missing_with_counts = []
        season_list = self.season_summaries()
        counts_by_key = {entry['key']: entry['create_count'] for entry in season_list}
        for info in self.missing_seasons_for_valid_rows():
            missing_with_counts.append({
                **info.as_dict(),
                'row_count': counts_by_key.get(info.key, 0),
            })
        return {
            'project': {'id': self.project.pk, 'name': self.project.name},
            'active_season': active_info,
            'summary': self.summary(),
            'can_apply': self.can_apply,
            'seasons': season_list,
            'missing_seasons': missing_with_counts,
            'first_season_assignment': self.first_season_assignment(),
            'unresolved_references': {
                'crops': [ref.as_dict() for ref in self.unresolved_crops],
                'beds': [ref.as_dict() for ref in self.unresolved_beds],
            },
            'items': [item.as_dict() for item in self.items],
        }


def _record_unresolved(
    bucket: dict[str, UnresolvedReference],
    entity_type: str,
    spec: tuple[str, str, str, list[ReferenceOption]],
    row_index: int,
) -> None:
    kind, source_key, source_label, candidates = spec
    entry = bucket.get(source_key)
    if entry is None:
        entry = UnresolvedReference(
            kind=kind,  # type: ignore[arg-type]
            entity_type=entity_type,  # type: ignore[arg-type]
            source_key=source_key,
            source_label=source_label,
            candidates=candidates,
        )
        bucket[source_key] = entry
    entry.row_indices.append(row_index)


def _resolve_cultivation_type(
    parsed: ParsedPlanRow, crop: Crop | None, target: TargetIndex, errors: list[ImportIssue],
) -> str:
    if crop is None:
        return parsed.cultivation_type
    crop_types = resolve_crop_field(crop, 'cultivation_types', target.general_crop_index) or []
    allowed = set(crop_types)
    if 'pre_cultivation' in allowed:
        allowed.add('purchased_transplant')
    if parsed.cultivation_type:
        if allowed and parsed.cultivation_type not in allowed:
            errors.append(ImportIssue(
                code='disallowed_cultivation_type', severity='error', field='cultivation_type',
                detail=(
                    f'Cultivation type "{parsed.cultivation_type}" is not enabled for this crop.'
                ),
                params={'value': parsed.cultivation_type},
            ))
        return parsed.cultivation_type
    if len(crop_types) == 1:
        return str(crop_types[0])
    return ''


def _resolve_growing_method(
    parsed: ParsedPlanRow, crop: Crop | None, target: TargetIndex, errors: list[ImportIssue],
) -> CropGrowingMethod | None:
    """The method the row names among those its crop offers, matched by name (#2912)."""
    if not parsed.growing_method or crop is None:
        return None
    owner = offering_crop(crop, target.general_crop_index)
    key = growing_method_name_key(parsed.growing_method)
    for method in target.growing_methods.get(owner.pk, []) if owner else []:
        if growing_method_name_key(method.name) == key:
            return method
    errors.append(ImportIssue(
        code='unknown_growing_method', severity='error', field='growing_method',
        detail=f'The crop has no growing method "{parsed.growing_method}".',
        params={'value': parsed.growing_method},
    ))
    return None


def _cultivation_type_for_method(
    parsed: ParsedPlanRow, method: CropGrowingMethod | None, cultivation: str,
    errors: list[ImportIssue],
) -> str:
    """The cultivation type with the row's method: the method's unless the row's own fits."""
    if method is None:
        return cultivation
    if parsed.cultivation_type and not method_allows_cultivation(method, parsed.cultivation_type):
        errors.append(ImportIssue(
            code='growing_method_cultivation_type_mismatch', severity='error',
            field='cultivation_type',
            detail='The cultivation type does not match the growing method.',
            params={'value': parsed.cultivation_type, 'growing_method': method.name},
        ))
        return cultivation
    if not cultivation or not method_allows_cultivation(method, cultivation):
        return method.cultivation_type
    return cultivation


def _method_or_crop_days(
    crop: Crop, method: CropGrowingMethod | None, field: str, target: TargetIndex,
) -> Any:
    value = getattr(method, field, None) if method is not None else None
    return value if value is not None else resolve_crop_field(
        crop, field, target.general_crop_index,
    )


def _estimate_harvest_end(
    crop: Crop | None, harvest_start: date | None, target: TargetIndex,
    method: CropGrowingMethod | None = None,
) -> date | None:
    if crop is None or harvest_start is None:
        return None
    h_dur = _method_or_crop_days(crop, method, 'harvest_duration_days', target)
    if h_dur is None:
        return None
    try:
        return harvest_start + timedelta(days=int(h_dur))
    except OverflowError:
        return None


def _estimate_harvest_dates(
    crop: Crop | None, cultivation: str, start: date | None, target: TargetIndex,
    method: CropGrowingMethod | None = None,
) -> tuple[date | None, date | None]:
    if crop is None or start is None:
        return None, None
    growth = method.growth_duration_days if method is not None else None
    if growth is None:
        index = target.general_crop_index
        growth, _meant_for = resolve_growth_duration(
            crop, cultivation or default_cultivation_type(crop, index), index,
        )
    if growth is None:
        return None, None
    # A date outside the supported range is unknown, as in
    # PlantingPlan.harvest_dates_from: never a server error (#1252).
    try:
        h_start = start + timedelta(days=int(growth))
    except OverflowError:
        return None, None
    return h_start, _estimate_harvest_end(crop, h_start, target, method)


def _resolve_actual_start(parsed: ParsedPlanRow, cultivation: str) -> date | None:
    if parsed.actual_planting_date is not None:
        return parsed.actual_planting_date
    if cultivation == 'direct_sowing':
        return parsed.actual_sowing_date
    if cultivation in ('pre_cultivation', 'purchased_transplant'):
        return parsed.actual_transplanting_date
    return parsed.actual_sowing_date or parsed.actual_transplanting_date


def _validate_date_ordering(
    start: date | None,
    harvest_start: date | None,
    harvest_end: date | None,
    prefix: str,
    errors: list[ImportIssue],
) -> None:
    if start is not None and harvest_start is not None and harvest_start < start:
        errors.append(ImportIssue(
            code='harvest_before_planting', severity='error', field=f'{prefix}_harvest_start',
            detail='Harvest start cannot be before planting date.',
        ))
    if harvest_start is not None and harvest_end is not None and harvest_end < harvest_start:
        errors.append(ImportIssue(
            code='harvest_end_before_start', severity='error', field=f'{prefix}_harvest_end',
            detail='Harvest end cannot be before harvest start.',
        ))
    if (
        start is not None and harvest_start is None
        and harvest_end is not None and harvest_end < start
    ):
        errors.append(ImportIssue(
            code='harvest_before_planting', severity='error', field=f'{prefix}_harvest_end',
            detail='Harvest end cannot be before planting date.',
        ))


def _future_actual_date_errors(parsed: ParsedPlanRow) -> list[ImportIssue]:
    return [
        ImportIssue(
            code=FUTURE_ACTUAL_DATE_CODE, severity='error', field=column,
            detail=FUTURE_ACTUAL_DATE_MESSAGE, params={'date': value.isoformat()},
        )
        for column in _ACTUAL_DATE_COLUMNS
        if is_future_actual_date(value := getattr(parsed, column))
    ]


def _unrecorded_harvest_date_warnings(parsed: ParsedPlanRow) -> list[ImportIssue]:
    """A history row records planned harvest dates as actual ones, but none still ahead (#3205)."""
    return [
        ImportIssue(
            code='future_harvest_date_not_recorded', severity='warning', field=column,
            detail='A harvest date in the future is not stored in a history row.',
            params={'date': planned.isoformat()},
        )
        for column, planned, actual in (
            ('planned_harvest_start', parsed.planned_harvest_start, parsed.actual_harvest_start),
            ('planned_harvest_end', parsed.planned_harvest_end, parsed.actual_harvest_end),
        )
        if actual is None and is_future_actual_date(planned)
    ]


def _date_outside_season(start: date, season_info: ResolvedSeasonInfo) -> ImportIssue:
    return ImportIssue(
        code='date_outside_season', severity='error', field='planned_planting_date',
        detail=(
            f'Planting date {start.isoformat()} lies outside season '
            f'{season_info.label} ({season_info.start_date.isoformat()} – '
            f'{season_info.end_date.isoformat()}).'
        ),
        params={
            'date': start.isoformat(),
            'season': season_info.label,
            'start': season_info.start_date.isoformat(),
            'end': season_info.end_date.isoformat(),
        },
    )


class ResolvedDates(NamedTuple):
    start: date | None
    harvest_start: date | None
    harvest_end: date | None
    is_history: bool
    is_actual_only: bool
    # Placed by the first-season rule once every row's season is known (#2700).
    starts_before_season: bool


def _resolve_dates_and_history(
    parsed: ParsedPlanRow,
    crop: Crop | None,
    cultivation: str,
    season_info: ResolvedSeasonInfo | None,
    target: TargetIndex,
    errors: list[ImportIssue],
    method: CropGrowingMethod | None = None,
    *,
    is_perennial: bool = False,
) -> ResolvedDates:
    """The row's effective schedule; planned starts must lie in their season."""
    actual_start = _resolve_actual_start(parsed, cultivation)
    errors.extend(_future_actual_date_errors(parsed))
    _validate_date_ordering(
        parsed.planned_planting_date, parsed.planned_harvest_start,
        parsed.planned_harvest_end, 'planned', errors,
    )
    _validate_date_ordering(
        actual_start, parsed.actual_harvest_start, parsed.actual_harvest_end, 'actual', errors,
    )
    has_actual = any((
        actual_start, parsed.actual_sowing_date, parsed.actual_transplanting_date,
        parsed.actual_harvest_start, parsed.actual_harvest_end,
    ))
    is_actual_only = parsed.planned_planting_date is None and has_actual
    effective_start = actual_start or parsed.planned_planting_date

    starts_before_season = False
    if season_info is not None and effective_start is not None:
        if is_actual_only and effective_start < season_info.start_date:
            starts_before_season = True
        elif not (season_info.start_date <= effective_start <= season_info.end_date):
            errors.append(_date_outside_season(effective_start, season_info))

    est_h_start, est_h_end = _estimate_harvest_dates(
        crop, cultivation, effective_start, target, method,
    )
    eff_h_start = parsed.actual_harvest_start or parsed.planned_harvest_start or est_h_start
    if parsed.actual_harvest_end or parsed.planned_harvest_end:
        eff_h_end = parsed.actual_harvest_end or parsed.planned_harvest_end
    elif (
        not is_perennial
        and parsed.actual_harvest_start is None
        and parsed.planned_harvest_start is not None
    ):
        eff_h_end = _estimate_harvest_end(crop, parsed.planned_harvest_start, target, method)
    else:
        eff_h_end = est_h_end
    eff_end_bound = eff_h_end or eff_h_start or effective_start
    all_past = effective_start is not None and effective_start < target.today and (
        eff_end_bound is not None and eff_end_bound < target.today
    )
    is_history = bool((season_info and season_info.is_past) or is_actual_only or all_past)
    return ResolvedDates(
        effective_start, eff_h_start, eff_h_end, is_history, is_actual_only, starts_before_season,
    )


def _has_area_input_error(errors: list[ImportIssue]) -> bool:
    return any(issue.field in ('area_usage_sqm', 'bed_share') for issue in errors)


def _default_full_bed_area(
    bed: Bed | None,
    day: date,
    target: TargetIndex,
    errors: list[ImportIssue],
    warnings: list[ImportIssue],
    *,
    is_history: bool,
    credential_rules: bool,
) -> Decimal | None:
    """Default an omitted area/share to the bed's full area on ``day`` (#3319)."""
    if bed is None or credential_rules or _has_area_input_error(errors):
        return None
    bed_area = bed_area_on_date(bed, day, target)
    if bed_area is None or bed_area <= 0:
        warnings.append(ImportIssue(
            code='bed_area_unknown',
            severity='info' if is_history else 'warning',
            field='area_usage_sqm',
            detail=(
                'The selected bed has no area configured; the plan will be imported '
                'without an area.'
            ),
        ))
        return None
    default_area = round_area(bed_area, 2)
    if default_area < MIN_AREA_USAGE_SQM:
        errors.append(ImportIssue.area_below_minimum('area_usage_sqm'))
        return None
    return default_area


def _resolve_area(
    parsed: ParsedPlanRow,
    bed: Bed | None,
    day: date,
    target: TargetIndex,
    errors: list[ImportIssue],
    warnings: list[ImportIssue],
    *,
    bed_pending: bool,
    is_history: bool,
    credential_rules: bool,
) -> Decimal | None:
    if parsed.bed_share is None:
        if parsed.area_usage_sqm is not None:
            return parsed.area_usage_sqm
        return _default_full_bed_area(
            bed, day, target, errors, warnings,
            is_history=is_history, credential_rules=credential_rules,
        )
    if bed is None:
        # A bed reference that did not resolve (open, or an invalid choice) is reported
        # on its own; the share is checked once a bed is chosen.
        if bed_pending:
            return None
        errors.append(ImportIssue(
            code='bed_share_requires_bed_area', severity='error', field='bed_share',
            detail='A bed with a known area is required to calculate area from bed share.',
        ))
        return None
    bed_area = bed_area_on_date(bed, day, target)
    if bed_area is None or bed_area <= 0:
        errors.append(ImportIssue(
            code='bed_share_requires_bed_area', severity='error', field='bed_share',
            detail='The selected bed has no area configured for calculating bed share.',
        ))
        return None
    from_share = round_area(bed_area * parsed.bed_share, 2)
    if parsed.area_usage_sqm is None and from_share < MIN_AREA_USAGE_SQM:
        errors.append(ImportIssue.area_below_minimum('bed_share'))
        return None
    if parsed.area_usage_sqm is not None:
        if abs(parsed.area_usage_sqm - from_share) > _AREA_MATCH_TOLERANCE:
            errors.append(ImportIssue(
                code='conflicting_area_and_bed_share', severity='error', field='bed_share',
                detail='Provided area and bed share do not match the bed size.',
            ))
            return None
        return parsed.area_usage_sqm
    return from_share


def _check_duplicate(
    season_info: ResolvedSeasonInfo,
    crop_id: int | None,
    bed_id: int | None,
    effective_start: date | None,
    planned_start: date | None,
    target: TargetIndex,
    seen_in_file: set[tuple[str, int | None, int | None, date]],
) -> ImportIssue | None:
    check_dates = [d for d in {effective_start, planned_start} if d is not None]
    if not check_dates:
        return None
    if season_info.season_id is not None:
        for d in check_dates:
            if (season_info.season_id, crop_id, bed_id, d) in target.existing_duplicate_keys:
                return ImportIssue(
                    code='duplicate_existing', severity='warning',
                    detail='A matching planting plan already exists in this season.',
                )
    for d in check_dates:
        if (season_info.key, crop_id, bed_id, d) in seen_in_file:
            return ImportIssue(
                code='duplicate_in_file', severity='warning',
                detail='Duplicate row in the import file.',
            )
    return None


def _check_rotation_and_capacity(
    item: ResolvedPlanRow,
    crop: Crop | None,
    bed: Bed | None,
    is_actual_only: bool,
    target: TargetIndex,
    occupancies_by_bed: dict[int, list[BedOccupancy]],
) -> None:
    if bed is None or item.effective_start_date is None or item.season_info is None:
        return
    is_non_blocking = item.is_history or item.season_info.is_past or is_actual_only
    rot_occ = None
    if crop is not None:
        end_date = (
            item.effective_harvest_end or item.effective_harvest_start or item.effective_start_date
        )
        rot_occ = target.rotation_service.occupancy(
            crop=crop,
            bed_id=bed.pk,
            start=item.effective_start_date,
            end=end_date,
            perennial=item.effective_planning_type == PERENNIAL,
            harvest_start=item.effective_harvest_start,
        )
        rot_result = target.rotation_service.check(rot_occ)
        if rot_result.status in (STATUS_CONFLICT, STATUS_HINT):
            sev = 'info' if is_non_blocking else 'warning'
            first = rot_result.findings[0] if rot_result.findings else None
            item.warnings.append(ImportIssue(
                code=f'rotation_{rot_result.status}',
                severity=sev,  # type: ignore[arg-type]
                field='bed',
                detail='Crop rotation conflict detected for this bed.',
                params={
                    'family': first.family_name if first else '',
                    'previous_crop': first.previous_crop_label if first else '',
                    'earliest_year': first.earliest_year if first else None,
                },
            ))

    cap_occ = build_occupancy(
        rule=target.succession_rule,
        start=item.effective_start_date,
        harvest_start=item.effective_harvest_start,
        end=item.effective_harvest_end,
        area_sqm=item.resolved_area_sqm,
        crop_id=crop.pk if crop else None,
        crop_label=item.crop_label,
    )
    bed_area = bed_area_on_date(bed, item.effective_start_date, target, for_capacity=True)
    if bed_area is not None and item.resolved_area_sqm is not None:
        used = _peak_area(
            occupancies_by_bed.get(bed.pk, ()),
            cap_occ.start,
            cap_occ.firm_end,
            lambda occ, day: occ.firmly_covers(day),
        )
        if used + item.resolved_area_sqm > bed_area:
            params = {
                'bed_area': float(bed_area),
                'used_area': float(used),
                'requested_area': float(item.resolved_area_sqm),
            }
            if is_non_blocking:
                item.warnings.append(ImportIssue(
                    code='bed_capacity_exceeded', severity='info', field='area_usage_sqm',
                    detail='Bed capacity exceeded in historical/actual record.',
                    params=params,
                ))
            else:
                item.errors.append(ImportIssue(
                    code='bed_capacity_exceeded', severity='error', field='area_usage_sqm',
                    detail='Requested area exceeds available bed capacity in this period.',
                    params=params,
                ))
                item.status = 'error'
                return

    if rot_occ is not None:
        target.rotation_service.add_occupancies([rot_occ])
    occupancies_by_bed[bed.pk].append(cap_occ)


def _normalize_resolutions(
    resolutions: dict[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    if not isinstance(resolutions, dict):
        return {}, {}
    crops = resolutions.get('crops') if isinstance(resolutions.get('crops'), dict) else {}
    beds = resolutions.get('beds') if isinstance(resolutions.get('beds'), dict) else {}
    return crops, beds


def _build_initial_resolved_row(
    parsed: ParsedPlanRow,
    target: TargetIndex,
    crop_resolutions: dict[str, Any],
    bed_resolutions: dict[str, Any],
    unresolved_crops: dict[str, UnresolvedReference],
    unresolved_beds: dict[str, UnresolvedReference],
    *,
    credential_rules: bool = False,
) -> tuple[ResolvedPlanRow, Crop | None, Bed | None, bool]:
    errors = list(parsed.errors)
    warnings: list[ImportIssue] = []
    season_info, season_err = resolve_season(parsed, target)
    if season_err is not None:
        errors.append(season_err)

    crop, crop_skipped, crop_unres, crop_err = resolve_crop(parsed, target, crop_resolutions)
    if crop_unres is not None:
        _record_unresolved(unresolved_crops, 'crop', crop_unres, parsed.index)
    if crop_err is not None:
        errors.append(crop_err)

    bed, bed_skipped, bed_unres, bed_err = resolve_bed(parsed, target, bed_resolutions)
    if bed_unres is not None:
        _record_unresolved(unresolved_beds, 'bed', bed_unres, parsed.index)
    if bed_err is not None:
        errors.append(bed_err)

    if crop_skipped or bed_skipped:
        return (
            ResolvedPlanRow(
                parsed=parsed, status='skipped', season_info=season_info,
                crop_id=crop.pk if crop else None,
                crop_label=target.crop_labels.get(crop.pk, '') if crop else '',
                bed_id=bed.pk if bed else None,
                bed_label=format_bed_path(bed) if bed else '',
            ),
            crop, bed, False,
        )

    if crop is None and bed is None and not crop_err and not bed_err:
        errors.append(ImportIssue(
            code='crop_or_bed_required', severity='error', field='crop',
            detail='Each row must specify at least a crop or a bed.',
        ))

    method = _resolve_growing_method(parsed, crop, target, errors)
    cultivation = _cultivation_type_for_method(
        parsed, method, _resolve_cultivation_type(parsed, crop, target, errors), errors,
    )
    effective_planning_type = (
        parsed.planning_type
        or resolve_crop_planning_type(crop, target.general_crop_index)
    )
    (
        eff_start, eff_h_start, eff_h_end, is_history, is_actual_only, starts_before_season,
    ) = _resolve_dates_and_history(
        parsed, crop, cultivation, season_info, target, errors, method,
        is_perennial=effective_planning_type == PERENNIAL,
    )
    day_for_area = eff_start or (season_info.start_date if season_info else target.today)
    resolved_area = _resolve_area(
        parsed, bed, day_for_area, target, errors, warnings,
        bed_pending=bed_err is not None,
        is_history=is_history,
        credential_rules=credential_rules,
    )

    item = ResolvedPlanRow(
        parsed=parsed,
        status='error' if errors else 'create',
        season_info=season_info,
        crop_id=crop.pk if crop else None,
        crop_label=target.crop_labels.get(crop.pk, '') if crop else '',
        bed_id=bed.pk if bed else None,
        bed_label=format_bed_path(bed) if bed else '',
        effective_cultivation_type=cultivation,
        growing_method=method,
        effective_planning_type=effective_planning_type,
        resolved_area_sqm=resolved_area,
        is_history=is_history,
        effective_start_date=eff_start,
        effective_harvest_start=eff_h_start,
        effective_harvest_end=eff_h_end,
        starts_before_season=starts_before_season,
        errors=errors,
        warnings=warnings,
    )
    if is_history:
        item.warnings.extend(_unrecorded_harvest_date_warnings(parsed))
    return item, crop, bed, is_actual_only


RecordRow = tuple[ResolvedPlanRow, Crop | None, Bed | None, bool]


def _first_season_after_import(
    records: list[RecordRow], target: TargetIndex, *, with_open_assignments: bool,
) -> ResolvedSeasonInfo | None:
    """The earliest season once the import is applied: existing or created by a valid row.

    ``with_open_assignments`` also counts rows that become valid once assigned.
    """
    candidates = [
        season_info_from_existing(season, target.today)
        for season in target.seasons_by_id.values()
    ] + [
        rec[0].season_info for rec in records
        if rec[0].season_info is not None
        and (rec[0].status == 'create' or (with_open_assignments and rec[0].assignment_open))
    ]
    return min(candidates, key=lambda info: info.start_date, default=None)


def suggested_clearing_date(crop: Crop, start: date, target: TargetIndex) -> date | None:
    """A perennial's clearing proposal: its field establishment plus the standing time."""
    return PlantingPlan(crop=crop, planting_date=start).suggested_clearing_date(
        target.general_crop_index,
    )


def _expired_standing_time(
    item: ResolvedPlanRow, crop: Crop | None, start: date, season_info: ResolvedSeasonInfo,
    target: TargetIndex,
) -> date | None:
    """The proposed clearing date of a perennial when it lies before ``season_info``."""
    if crop is None or item.effective_planning_type != PERENNIAL:
        return None
    proposal = suggested_clearing_date(crop, start, target)
    return proposal if proposal is not None and proposal <= season_info.start_date else None


def _assign_rows_before_first_season(records: list[RecordRow], target: TargetIndex) -> None:
    """Place actual-only rows established before the first season in that season (#2700).

    The first season is the earliest one after the import, including seasons
    that valid rows create. A row whose establishment lies after it, but before
    its own season, still lies outside its season.
    """
    pending = [rec for rec in records if rec[0].starts_before_season]
    if not pending:
        return
    first_valid = _first_season_after_import(records, target, with_open_assignments=False)
    first_assigned = _first_season_after_import(records, target, with_open_assignments=True)
    # Picked before any row changes: an outside-season error ends its open state.
    firsts = [first_assigned if rec[0].assignment_open else first_valid for rec in pending]
    for (item, crop, _bed, _actual_only), first in zip(pending, firsts, strict=True):
        assert item.season_info is not None and item.effective_start_date is not None
        start = item.effective_start_date
        if first is None or start >= first.start_date:
            item.errors.append(_date_outside_season(start, item.season_info))
            item.status = 'error'
            continue
        item.season_info = first
        item.warnings.append(ImportIssue(
            code='assigned_first_season', severity='info', field='season',
            detail=(
                f'Established on {start.isoformat()}, before the first season; '
                f'assigned to season {first.label}.'
            ),
            params={'date': start.isoformat(), 'season': first.label},
        ))
        expired = _expired_standing_time(item, crop, start, first, target)
        if expired is not None:
            item.warnings.append(ImportIssue(
                code='standing_time_expired', severity='info', field='season',
                detail=(
                    f'The usual productive lifespan ended on {expired.isoformat()}; '
                    'enter the expected crop removal date if the crop is still standing.'
                ),
                params={'date': expired.isoformat()},
            ))


def _check_rows_in_order(records: list[RecordRow], target: TargetIndex) -> None:
    """Check duplicates, rotation and bed capacity of the valid rows, oldest first."""
    # Walk valid rows chronologically (oldest first) so duplicates, rotation and
    # bed capacity see earlier seasons and earlier rows from the same file.
    occupancies_by_bed: dict[int, list[BedOccupancy]] = defaultdict(list)
    for bed_id, occs in target.existing_occupancies_by_bed.items():
        occupancies_by_bed[bed_id] = list(occs)
    seen_in_file: set[tuple[str, int | None, int | None, date]] = set()

    chronological = sorted(
        (rec for rec in records if rec[0].status == 'create'),
        key=lambda rec: (
            rec[0].season_info.start_date if rec[0].season_info else date.max,
            rec[0].effective_start_date or date.max,
            rec[0].parsed.index,
        ),
    )
    for item, crop, bed, is_actual_only in chronological:
        assert item.season_info is not None
        dup_issue = _check_duplicate(
            item.season_info, item.crop_id, item.bed_id,
            item.effective_start_date, item.parsed.planned_planting_date,
            target, seen_in_file,
        )
        if dup_issue is not None:
            item.status = 'duplicate'
            item.warnings.append(dup_issue)
            continue

        _check_rotation_and_capacity(item, crop, bed, is_actual_only, target, occupancies_by_bed)
        if item.status == 'create':
            for d in {item.effective_start_date, item.parsed.planned_planting_date}:
                if d is not None:
                    seen_in_file.add((item.season_info.key, item.crop_id, item.bed_id, d))


def build_preview_plan(
    project: Project,
    active_season: Season | None,
    raw_plans: list[Any],
    *,
    language_code: str = 'de',
    source_project_id: int | None = None,
    resolutions: dict[str, Any] | None = None,
    today: date | None = None,
    credential_rules: bool = False,
) -> PreviewPlan:
    """Parse, match, validate and check rotation/capacity for every incoming row.

    ``credential_rules`` applies the narrower contract of API tokens and MCP
    connections (``credential_rules.py``): planned plans in existing seasons
    only, with timing-window findings reported as warnings.
    """
    target = load_target_index(
        project, active_season,
        language_code=language_code,
        source_project_id=source_project_id,
        today=today,
    )
    crop_resolutions, bed_resolutions = _normalize_resolutions(resolutions)
    unresolved_crops: dict[str, UnresolvedReference] = {}
    unresolved_beds: dict[str, UnresolvedReference] = {}

    records: list[RecordRow] = []
    for idx, raw in enumerate(raw_plans):
        parsed = parse_plan_row(idx, raw)
        record = _build_initial_resolved_row(
            parsed, target, crop_resolutions, bed_resolutions, unresolved_crops, unresolved_beds,
            credential_rules=credential_rules,
        )
        if credential_rules:
            apply_credential_row_rules(raw, record[0])
        records.append(record)

    _assign_rows_before_first_season(records, target)
    _check_rows_in_order(records, target)

    if credential_rules:
        checker = TimingWindowChecker(project.pk, target.general_crop_index)
        for item, crop, bed, _is_actual_only in records:
            add_timing_window_warnings(project, item, crop, bed, checker)

    return PreviewPlan(
        project=project,
        target=target,
        items=[rec[0] for rec in records],
        unresolved_crops=list(unresolved_crops.values()),
        unresolved_beds=list(unresolved_beds.values()),
    )


def preview_planting_plan_import(
    project: Project,
    active_season: Season | None,
    raw_plans: list[Any],
    *,
    language_code: str = 'de',
    source_project_id: int | None = None,
    resolutions: dict[str, Any] | None = None,
    credential_rules: bool = False,
) -> dict[str, Any]:
    """Read-only preview payload for the planting-plan import dialog."""
    plan = build_preview_plan(
        project, active_season, raw_plans,
        language_code=language_code,
        source_project_id=source_project_id,
        resolutions=resolutions,
        credential_rules=credential_rules,
    )
    return plan.as_dict()
