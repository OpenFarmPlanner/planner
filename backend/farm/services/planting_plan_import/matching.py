"""Project-scoped loading and matching for crops, beds and seasons (#2497)."""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any

from django.utils import timezone

from farm.measurements import area_from_sides, capacity_area
from farm.models import Bed, Crop, Location, PlantingPlan, Project, Season, SeasonPattern
from farm.services.bed_capacity import BedOccupancy, SuccessionRule, build_occupancy
from farm.services.crop_display import format_crop_label, resolve_crop_display_name
from farm.services.crop_inheritance import GeneralCropIndex, build_general_crop_index
from farm.services.crop_rotation import RotationService
from farm.services.growing_area_geometry import AreaTimeline, bed_area_timelines
from farm.services.growing_methods import GrowingMethodIndex, load_growing_method_index
from farm.services.seasons import compute_season_period, season_pattern_for_planning

from .limits import (
    MAX_SEASON_YEAR,
    MIN_SEASON_YEAR,
    ImportIssue,
    ParsedPlanRow,
    ReferenceOption,
    ResolvedSeasonInfo,
)

_YEAR_RE = re.compile(r'^(\d{4})$')
_SPAN_RE = re.compile(r'^(\d{2}|\d{4})\s*[/\-]\s*(\d{2}|\d{4})$')
_CROP_VARIETY_RE = re.compile(r'^(.+?)\s*\(([^()]+)\)$')


def normalize_token(value: str) -> str:
    return ' '.join((value or '').split()).casefold()


def crop_source_key(crop_text: str, variety_text: str) -> str:
    return f'crop:{normalize_token(crop_text)}|{normalize_token(variety_text)}'


def bed_source_key(location_text: str, parcel_text: str, bed_text: str) -> str:
    return (
        f'bed:{normalize_token(location_text)}|{normalize_token(parcel_text)}'
        f'|{normalize_token(bed_text)}'
    )


def format_bed_path(bed: Bed) -> str:
    return f'{bed.field.location.name} / {bed.field.name} / {bed.name}'


@dataclass
class TargetIndex:
    """In-memory snapshot of the target project loaded in constant query count."""

    project: Project
    active_season: Season | None
    today: date
    language_code: str
    same_project_source: bool
    season_pattern: SeasonPattern
    seasons_by_id: dict[int, Season]
    seasons_by_label: dict[str, Season]
    seasons_by_start: dict[date, Season]
    deleted_season_starts: set[date]
    locations: list[Location]
    locations_by_name: dict[str, list[Location]]
    beds_by_id: dict[int, Bed]
    bed_options: list[ReferenceOption]
    crops_by_id: dict[int, Crop]
    crop_labels: dict[int, str]
    crop_options: list[ReferenceOption]
    crop_direct_names: dict[str, list[Crop]]
    crop_synonym_names: dict[str, list[Crop]]
    general_crop_index: GeneralCropIndex
    rotation_service: RotationService
    succession_rule: SuccessionRule
    bed_timelines: dict[int, AreaTimeline]
    existing_occupancies_by_bed: dict[int, list[BedOccupancy]]
    existing_duplicate_keys: set[tuple[int, int | None, int | None, date]]
    missing_seasons: dict[str, ResolvedSeasonInfo] = field(default_factory=dict)
    # The project's growing methods by owning crop, loaded once (#2912).
    growing_methods: GrowingMethodIndex = field(default_factory=dict)


def _index_crops(
    project: Project, language_code: str,
) -> tuple[
    dict[int, Crop], dict[int, str], list[ReferenceOption],
    dict[str, list[Crop]], dict[str, list[Crop]],
]:
    crops = list(
        Crop.objects.filter(project=project, deleted_at__isnull=True)
        .select_related('crop_species', 'crop_family')
        .prefetch_related('crop_species__translations')
        .order_by('name', 'variety', 'pk')
    )
    by_id: dict[int, Crop] = {}
    labels: dict[int, str] = {}
    options: list[ReferenceOption] = []
    direct_names: dict[str, list[Crop]] = defaultdict(list)
    synonym_names: dict[str, list[Crop]] = defaultdict(list)

    for crop in crops:
        by_id[crop.pk] = crop
        label = format_crop_label(crop, language_code, project.region or '')
        labels[crop.pk] = label
        options.append(ReferenceOption(
            id=crop.pk, label=label, extra={'name': crop.name, 'variety': crop.variety or ''},
        ))
        _register_crop_names(crop, project.region or '', language_code, direct_names, synonym_names)

    return by_id, labels, options, dict(direct_names), dict(synonym_names)


def _collect_direct_crop_keys(crop: Crop, region: str, language_code: str) -> set[str]:
    display_name, _ = resolve_crop_display_name(crop, language_code, region)
    raws: list[str] = [crop.name, display_name]
    species = crop.crop_species if crop.crop_species_id else None
    if species is not None:
        for tr in species.translations.all():
            raws.append(tr.common_name)
            raws.extend(val for val in tr.regional_names.values() if isinstance(val, str))
    return {key for raw in raws if (key := normalize_token(raw))}


def _register_crop_names(
    crop: Crop,
    region: str,
    language_code: str,
    direct_names: dict[str, list[Crop]],
    synonym_names: dict[str, list[Crop]],
) -> None:
    direct_keys = _collect_direct_crop_keys(crop, region, language_code)
    for key in direct_keys:
        direct_names[key].append(crop)

    species = crop.crop_species if crop.crop_species_id else None
    if species is None:
        return
    synonym_keys = {
        key for raw in species.search_names()
        if (key := normalize_token(raw)) and key not in direct_keys
    }
    for key in synonym_keys:
        synonym_names[key].append(crop)


def _load_existing_plans_state(
    project: Project,
    rule: SuccessionRule,
    crop_labels: dict[int, str],
) -> tuple[dict[int, list[BedOccupancy]], set[tuple[int, int | None, int | None, date]]]:
    occupancies: dict[int, list[BedOccupancy]] = defaultdict(list)
    duplicates: set[tuple[int, int | None, int | None, date]] = set()
    rows = (
        PlantingPlan.objects.filter(project=project)
        .values_list(
            'id', 'season_id', 'crop_id', 'bed_id', 'planting_date',
            'operational_start_date', 'operational_harvest_start_date',
            'operational_harvest_end_date', 'clearing_date', 'area_usage_sqm',
        )
    )
    for (
        plan_id, season_id, crop_id, bed_id, planting_date,
        op_start, op_h_start, op_h_end, clearing_date, area_sqm,
    ) in rows.iterator(chunk_size=1000):
        if season_id is not None:
            for d in {planting_date, op_start}:
                if d is not None:
                    duplicates.add((season_id, crop_id, bed_id, d))
        if bed_id is not None and op_start is not None:
            end_date = clearing_date or op_h_end or op_h_start or op_start
            harvest_start = None if clearing_date else op_h_start
            occupancies[bed_id].append(build_occupancy(
                rule=rule,
                start=op_start,
                harvest_start=harvest_start,
                end=end_date,
                area_sqm=area_sqm,
                plan_id=plan_id,
                crop_id=crop_id,
                crop_label=crop_labels.get(crop_id, '') if crop_id else '',
            ))
    return dict(occupancies), duplicates


def load_target_index(
    project: Project,
    active_season: Season | None,
    *,
    language_code: str,
    source_project_id: int | None = None,
    today: date | None = None,
) -> TargetIndex:
    """Load all project entities needed for preview/apply in constant query count."""
    now_date = today or timezone.localdate()
    pattern = season_pattern_for_planning(project)
    all_seasons = list(Season.all_objects.filter(project=project).order_by('start_date', 'pk'))
    active_seasons = [s for s in all_seasons if s.deleted_at is None]
    deleted_starts = {s.start_date for s in all_seasons if s.deleted_at is not None}

    seasons_by_id = {s.pk: s for s in active_seasons}
    seasons_by_start = {s.start_date: s for s in active_seasons}
    seasons_by_label: dict[str, Season] = {}
    for season in active_seasons:
        seasons_by_label[normalize_token(season.label)] = season
        seasons_by_label.setdefault(normalize_token(season.computed_label), season)

    locations = list(Location.objects.filter(project=project).order_by('name', 'pk'))
    locations_by_name: dict[str, list[Location]] = defaultdict(list)
    for loc in locations:
        locations_by_name[normalize_token(loc.name)].append(loc)

    beds = list(
        Bed.objects.filter(project=project)
        .select_related('field', 'field__location')
        .order_by('field__location__name', 'field__name', 'name', 'pk')
    )
    beds_by_id = {bed.pk: bed for bed in beds}
    bed_options = [
        ReferenceOption(
            id=bed.pk,
            label=format_bed_path(bed),
            extra={
                'location': bed.field.location.name,
                'parcel': bed.field.name,
                'bed': bed.name,
            },
        )
        for bed in beds
    ]

    crops_by_id, crop_labels, crop_options, direct_names, synonym_names = _index_crops(
        project, language_code,
    )
    general_crop_index = build_general_crop_index(project.pk)
    rule = SuccessionRule.for_project(project)
    rotation_service = RotationService(
        project.pk,
        language_code=language_code,
        region=project.region or '',
        general_crop_index=general_crop_index,
        succession_rule=rule,
    )
    timelines = bed_area_timelines(beds)
    occupancies, duplicate_keys = _load_existing_plans_state(project, rule, crop_labels)

    return TargetIndex(
        project=project,
        active_season=active_season,
        today=now_date,
        language_code=language_code,
        same_project_source=source_project_id is not None and source_project_id == project.pk,
        season_pattern=pattern,
        seasons_by_id=seasons_by_id,
        seasons_by_label=seasons_by_label,
        seasons_by_start=seasons_by_start,
        deleted_season_starts=deleted_starts,
        locations=locations,
        locations_by_name=dict(locations_by_name),
        beds_by_id=beds_by_id,
        bed_options=bed_options,
        crops_by_id=crops_by_id,
        crop_labels=crop_labels,
        crop_options=crop_options,
        crop_direct_names=direct_names,
        crop_synonym_names=synonym_names,
        general_crop_index=general_crop_index,
        rotation_service=rotation_service,
        succession_rule=rule,
        bed_timelines=timelines,
        existing_occupancies_by_bed=occupancies,
        existing_duplicate_keys=duplicate_keys,
        growing_methods=load_growing_method_index(project_id=project.pk),
    )


def season_info_from_existing(season: Season, today: date) -> ResolvedSeasonInfo:
    return ResolvedSeasonInfo(
        key=season.start_date.isoformat(),
        label=season.label,
        start_date=season.start_date,
        end_date=season.end_date,
        season_id=season.pk,
        exists=True,
        is_past=season.end_date < today,
    )


def _computed_season_label(start_date: date, end_date: date) -> str:
    if start_date.year == end_date.year:
        return str(start_date.year)
    return f'{start_date.year % 100:02d}/{end_date.year % 100:02d}'


def _parse_season_anchor_year(raw: str, pattern: SeasonPattern) -> int | None:
    text = raw.strip()
    year_match = _YEAR_RE.match(text)
    if year_match:
        year = int(year_match.group(1))
        return year if MIN_SEASON_YEAR <= year <= MAX_SEASON_YEAR else None
    span_match = _SPAN_RE.match(text)
    if not span_match:
        return None
    if pattern.start_month == 1 and pattern.start_day == 1:
        return None
    first_raw, second_raw = span_match.groups()
    first = int(first_raw) + 2000 if len(first_raw) == 2 else int(first_raw)
    second = int(second_raw) + 2000 if len(second_raw) == 2 else int(second_raw)
    if second != first + 1 or not (MIN_SEASON_YEAR <= first <= MAX_SEASON_YEAR):
        return None
    return first


def resolve_season(
    row: ParsedPlanRow, target: TargetIndex,
) -> tuple[ResolvedSeasonInfo | None, ImportIssue | None]:
    """Resolve the row's target season, or register a missing pattern-based season."""
    if not row.season:
        if target.active_season is None:
            return None, ImportIssue(
                code='season_required', severity='error', field='season',
                detail='No active season is selected and the row specifies no season.',
            )
        return season_info_from_existing(target.active_season, target.today), None

    existing = target.seasons_by_label.get(normalize_token(row.season))
    if existing is not None:
        return season_info_from_existing(existing, target.today), None

    anchor_year = _parse_season_anchor_year(row.season, target.season_pattern)
    if anchor_year is None:
        return None, ImportIssue(
            code='invalid_season', severity='error', field='season',
            detail=f'Season "{row.season}" could not be matched or parsed.',
            params={'value': row.season},
        )
    start_date, end_date = compute_season_period(target.season_pattern, anchor_year)
    if start_date in target.seasons_by_start:
        return season_info_from_existing(target.seasons_by_start[start_date], target.today), None
    if start_date in target.deleted_season_starts:
        return None, ImportIssue(
            code='season_archived_conflict', severity='error', field='season',
            detail=f'Season starting {start_date.isoformat()} exists as an archived season.',
            params={'value': row.season},
        )
    for season in target.seasons_by_id.values():
        if season.start_date <= end_date and start_date <= season.end_date:
            return None, ImportIssue(
                code='season_overlap_conflict', severity='error', field='season',
                detail=f'Season "{row.season}" overlaps existing season "{season.label}".',
                params={'value': row.season, 'existing': season.label},
            )
    key = start_date.isoformat()
    info = target.missing_seasons.get(key)
    if info is None:
        info = ResolvedSeasonInfo(
            key=key,
            label=_computed_season_label(start_date, end_date),
            start_date=start_date,
            end_date=end_date,
            season_id=None,
            exists=False,
            is_past=end_date < target.today,
        )
        target.missing_seasons[key] = info
    return info, None


def _filter_by_variety(crops: list[Crop], variety_norm: str) -> list[Crop]:
    unique = list({crop.pk: crop for crop in crops}.values())
    if variety_norm:
        return [crop for crop in unique if normalize_token(crop.variety or '') == variety_norm]
    generals = [crop for crop in unique if not normalize_token(crop.variety or '')]
    return generals if generals else unique


def _match_crop_candidates(
    crop_text: str, variety_text: str, target: TargetIndex,
) -> list[Crop]:
    name_norm = normalize_token(crop_text)
    variety_norm = normalize_token(variety_text)
    direct = _filter_by_variety(target.crop_direct_names.get(name_norm, []), variety_norm)
    if direct:
        return direct
    synonym = _filter_by_variety(target.crop_synonym_names.get(name_norm, []), variety_norm)
    if synonym:
        return synonym
    if not variety_norm:
        split = _CROP_VARIETY_RE.match(crop_text.strip())
        if split:
            return _match_crop_candidates(split.group(1), split.group(2), target)
    return []


UnresolvedSpec = tuple[str, str, str, list[ReferenceOption]]


def resolve_crop(
    row: ParsedPlanRow,
    target: TargetIndex,
    crop_resolutions: dict[str, Any],
) -> tuple[Crop | None, bool, UnresolvedSpec | None, ImportIssue | None]:
    """Return (crop, skipped, unresolved_spec, error_issue).

    ``unresolved_spec`` is ``(kind, source_key, source_label, candidates)`` when the
    user needs to choose a target crop or skip rows with this source value.
    """
    if not row.crop and row.crop_id is None:
        return None, False, None, None

    src_key = crop_source_key(row.crop, row.variety)
    src_label = f'{row.crop} ({row.variety})' if row.variety else (row.crop or f'#{row.crop_id}')

    if src_key in crop_resolutions:
        choice = crop_resolutions[src_key]
        if choice == 'skip':
            return None, True, None, None
        resolved = target.crops_by_id.get(choice) if isinstance(choice, int) else None
        if resolved is not None:
            return resolved, False, None, None
        return None, False, None, ImportIssue(
            code='invalid_crop_resolution', severity='error', field='crop',
            detail='Selected crop does not belong to the active project.',
        )

    if row.crop_id is not None and target.same_project_source:
        by_id = target.crops_by_id.get(row.crop_id)
        if by_id is not None:
            return by_id, False, None, None

    if not row.crop:
        return None, False, ('unknown', src_key, src_label, target.crop_options), ImportIssue(
            code='unknown_crop', severity='error', field='crop',
            detail=f'Crop "{src_label}" was not found in this project.',
            params={'value': src_label},
        )

    matches = _match_crop_candidates(row.crop, row.variety, target)
    if len(matches) == 1:
        return matches[0], False, None, None
    if len(matches) > 1:
        opts = [
            ReferenceOption(
                id=c.pk, label=target.crop_labels[c.pk],
                extra={'name': c.name, 'variety': c.variety or ''},
            )
            for c in matches
        ]
        return None, False, ('ambiguous', src_key, src_label, opts), ImportIssue(
            code='ambiguous_crop', severity='error', field='crop',
            detail=f'Crop "{src_label}" matches multiple crops in this project.',
            params={'value': src_label},
        )
    return None, False, ('unknown', src_key, src_label, target.crop_options), ImportIssue(
        code='unknown_crop', severity='error', field='crop',
        detail=f'Crop "{src_label}" was not found in this project.',
        params={'value': src_label},
    )


def _bed_source_label(row: ParsedPlanRow) -> str:
    parts = [p for p in (row.location, row.parcel, row.bed) if p]
    return ' / '.join(parts) if parts else f'#{row.bed_id}'


def _candidate_locations_for_row(
    row: ParsedPlanRow, target: TargetIndex,
) -> tuple[list[Location] | None, str | None]:
    if row.location:
        locs = target.locations_by_name.get(normalize_token(row.location), [])
        if not locs:
            return [], 'unknown'
        return locs, None
    if len(target.locations) == 1:
        return [target.locations[0]], None
    return None, None


def _match_bed_candidates(row: ParsedPlanRow, target: TargetIndex) -> list[Bed]:
    locs, status_override = _candidate_locations_for_row(row, target)
    if status_override == 'unknown':
        return []
    loc_ids = {loc.pk for loc in locs} if locs is not None else None
    parcel_norm = normalize_token(row.parcel)
    bed_norm = normalize_token(row.bed)
    matches: list[Bed] = []
    for bed in target.beds_by_id.values():
        if loc_ids is not None and bed.field.location_id not in loc_ids:
            continue
        if parcel_norm and normalize_token(bed.field.name) != parcel_norm:
            continue
        if normalize_token(bed.name) == bed_norm:
            matches.append(bed)
    return matches


def resolve_bed(
    row: ParsedPlanRow,
    target: TargetIndex,
    bed_resolutions: dict[str, Any],
) -> tuple[Bed | None, bool, UnresolvedSpec | None, ImportIssue | None]:
    """Return (bed, skipped, unresolved_spec, error_issue) for a row's bed reference."""
    if not row.location and not row.parcel and not row.bed and row.bed_id is None:
        return None, False, None, None

    src_key = bed_source_key(row.location, row.parcel, row.bed)
    src_label = _bed_source_label(row)

    if src_key in bed_resolutions:
        choice = bed_resolutions[src_key]
        if choice == 'skip':
            return None, True, None, None
        resolved = target.beds_by_id.get(choice) if isinstance(choice, int) else None
        if resolved is not None:
            return resolved, False, None, None
        return None, False, None, ImportIssue(
            code='invalid_bed_resolution', severity='error', field='bed',
            detail='Selected bed does not belong to the active project.',
        )

    if row.bed_id is not None and target.same_project_source:
        by_id = target.beds_by_id.get(row.bed_id)
        if by_id is not None:
            return by_id, False, None, None

    if not row.bed:
        return None, False, ('unknown', src_key, src_label, target.bed_options), ImportIssue(
            code='unknown_bed', severity='error', field='bed',
            detail=f'Bed "{src_label}" was not found in this project.',
            params={'value': src_label},
        )

    matches = _match_bed_candidates(row, target)
    if len(matches) == 1:
        return matches[0], False, None, None
    if len(matches) > 1:
        opts = [
            ReferenceOption(
                id=b.pk, label=format_bed_path(b),
                extra={'location': b.field.location.name, 'parcel': b.field.name, 'bed': b.name},
            )
            for b in matches
        ]
        return None, False, ('ambiguous', src_key, src_label, opts), ImportIssue(
            code='ambiguous_bed', severity='error', field='bed',
            detail=f'Bed "{src_label}" matches multiple beds in this project.',
            params={'value': src_label},
        )
    return None, False, ('unknown', src_key, src_label, target.bed_options), ImportIssue(
        code='unknown_bed', severity='error', field='bed',
        detail=f'Bed "{src_label}" was not found in this project.',
        params={'value': src_label},
    )


def bed_area_on_date(
    bed: Bed, day: date, target: TargetIndex, *, for_capacity: bool = False,
) -> Decimal | None:
    """Resolve bed area in m² on ``day`` using dated geometry, falling back to Bed.area_sqm."""
    timeline = target.bed_timelines.get(bed.pk)
    if timeline is not None:
        area = timeline.capacity_at(day) if for_capacity else timeline.at(day)
        if area is not None:
            return area
    if bed.area_sqm is not None:
        stored = Decimal(str(bed.area_sqm))
        return capacity_area(stored, bed.length_m, bed.width_m) if for_capacity else stored
    if bed.length_m is not None and bed.width_m is not None:
        return area_from_sides(bed.length_m, bed.width_m, 2)
    return None
