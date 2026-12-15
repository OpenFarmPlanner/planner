"""Order-independent hierarchy resolution, matching and conflict detection."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from functools import cached_property
from typing import Any

from farm.models import Bed, BedLayout, Field, FieldLayout, Location, Project, Season
from farm.services.area_containment import violation_code
from farm.services.graphic_child_placement import child_area_position_issue, placed_direct_layouts
from farm.services.growing_area_geometry import (
    STATUS_NOT_YET_AVAILABLE,
    STATUS_RETIRED,
    AreaKind,
    GeometryResolution,
    ResolvedGeometry,
    geometry_view_date,
    resolve_geometry,
)

from .default_location import find_replaceable_default_location
from .limits import (
    SHARED_TEXT_FIELDS,
    SITE_ENUM_FIELDS,
    AreaType,
    ImportIssue,
    ParsedArea,
    ResolvedArea,
)
from .validation import parse_area_entry

_UNAVAILABLE_STATUSES = frozenset({STATUS_RETIRED, STATUS_NOT_YET_AVAILABLE})


@dataclass
class TargetIndex:
    """Snapshot of the target project's areas, layouts and dated geometry."""

    project: Project
    season: Season | None
    view_date: date
    same_project_source: bool
    locations_by_id: dict[int, Location]
    locations_by_name: dict[str, list[Location]]
    fields_by_id: dict[int, Field]
    fields_by_parent_name: dict[tuple[int, str], Field]
    fields_by_name: dict[str, list[Field]]
    beds_by_id: dict[int, Bed]
    beds_by_parent_name: dict[tuple[int, str], Bed]
    field_layouts: dict[int, FieldLayout]
    bed_layouts: dict[int, BedLayout]
    geometry: GeometryResolution
    direct_layouts_cache: dict[tuple[str, int], list[dict[str, Any]]]


@dataclass
class PreviewPlan:
    """Complete resolved plan produced by preview and revalidated by apply."""

    project: Project
    season: Season | None
    view_date: date
    items: list[ResolvedArea]
    target: TargetIndex

    def summary(self) -> dict[str, int]:
        counts = {'create': 0, 'skip': 0, 'conflict': 0, 'error': 0}
        by_type = {'location': 0, 'field': 0, 'bed': 0}
        for item in self.items:
            counts[item.status] += 1
            if item.status == 'create' and item.parsed.area_type in by_type:
                by_type[item.parsed.area_type] += 1
        return {
            'total': len(self.items),
            **counts,
            'locations_to_create': by_type['location'],
            'fields_to_create': by_type['field'],
            'beds_to_create': by_type['bed'],
        }

    @cached_property
    def replaceable_default_location(self) -> Location | None:
        """The untouched default location this import would leave empty (#2639)."""
        if not self.can_apply:
            return None
        return find_replaceable_default_location(self.target, self.items)

    @property
    def can_apply(self) -> bool:
        summary = self.summary()
        return summary['error'] == 0 and summary['conflict'] == 0 and summary['create'] > 0

    def as_dict(self) -> dict[str, Any]:
        season_info = None
        if self.season is not None:
            season_info = {
                'id': self.season.pk,
                'label': self.season.label,
                'start_date': self.season.start_date.isoformat(),
                'end_date': self.season.end_date.isoformat(),
            }
        replaceable = self.replaceable_default_location
        return {
            'project': {'id': self.project.pk, 'name': self.project.name},
            'season': season_info,
            'view_date': self.view_date.isoformat(),
            'summary': self.summary(),
            'can_apply': self.can_apply,
            'replaceable_default_location': (
                {'id': replaceable.pk, 'name': replaceable.name} if replaceable else None
            ),
            'items': [item.as_dict() for item in self.items],
        }


def _load_target_index(
    project: Project, season: Season | None, source_project_id: int | None,
) -> TargetIndex:
    view_date = geometry_view_date(season)
    locations = list(Location.objects.filter(project=project).order_by('pk'))
    fields = list(Field.objects.select_related('location').filter(project=project).order_by('pk'))
    beds = list(
        Bed.objects.select_related('field', 'field__location')
        .filter(project=project)
        .order_by('pk')
    )
    loc_by_name: dict[str, list[Location]] = {}
    for loc in locations:
        loc_by_name.setdefault(loc.name, []).append(loc)
    fld_by_name: dict[str, list[Field]] = {}
    for fld in fields:
        fld_by_name.setdefault(fld.name, []).append(fld)
    geometry = resolve_geometry(
        project, view_date, loaded=[*locations, *fields, *beds], with_ancestors=False,
    )
    return TargetIndex(
        project=project,
        season=season,
        view_date=view_date,
        same_project_source=source_project_id is None or source_project_id == project.pk,
        locations_by_id={loc.pk: loc for loc in locations},
        locations_by_name=loc_by_name,
        fields_by_id={fld.pk: fld for fld in fields},
        fields_by_parent_name={(fld.location_id, fld.name): fld for fld in fields},
        fields_by_name=fld_by_name,
        beds_by_id={bed.pk: bed for bed in beds},
        beds_by_parent_name={(bed.field_id, bed.name): bed for bed in beds},
        field_layouts={
            row.field_id: row for row in FieldLayout.objects.filter(project=project)
        },
        bed_layouts={row.bed_id: row for row in BedLayout.objects.filter(project=project)},
        geometry=geometry,
        direct_layouts_cache={},
    )


def _floats_equal(left: float | None, right: float | None) -> bool:
    if left is None and right is None:
        return True
    if left is None or right is None:
        return False
    return math.isclose(left, right, rel_tol=1e-9, abs_tol=1e-6)


def _decimals_equal(left: Decimal | None, right: Decimal | None, quantum: Decimal) -> bool:
    if left is None and right is None:
        return True
    if left is None or right is None:
        return False
    return left.quantize(quantum) == right.quantize(quantum)


def _normalize_text(value: str | None) -> str:
    return (value or '').replace('\r\n', '\n').replace('\r', '\n')


def _parse_int_id(source_id: str | None) -> int | None:
    if source_id is None or not source_id.isdigit():
        return None
    parsed = int(source_id)
    return parsed if parsed > 0 else None


def _effective_measurements(
    kind: AreaKind, instance: Any, target: TargetIndex,
) -> tuple[float | None, float | None, Decimal | None, ResolvedGeometry | None]:
    entry = target.geometry.get(kind, instance.pk)
    if entry is not None and entry.version_id is not None:
        return entry.length_m, entry.width_m, entry.area_sqm, entry
    raw_area = instance.area_sqm
    area = None if raw_area is None else Decimal(str(raw_area))
    return instance.length_m, instance.width_m, area, entry


def _compare_measurements(
    parsed: ParsedArea, kind: AreaKind, instance: Any, target: TargetIndex,
    conflicts: list[ImportIssue],
) -> None:
    cur_len, cur_wid, cur_area, geo = _effective_measurements(kind, instance, target)
    if geo is not None and geo.status in _UNAVAILABLE_STATUSES:
        conflicts.append(
            ImportIssue(
                'area_unavailable_in_season', None, f'Area is {geo.status} in this season.',
            ),
        )
        return
    if 'length_m' in parsed.present_fields and not _floats_equal(cur_len, parsed.length_m):
        conflicts.append(
            ImportIssue('field_conflict', 'length_m', 'Length differs.', cur_len, parsed.length_m),
        )
    if 'width_m' in parsed.present_fields and not _floats_equal(cur_wid, parsed.width_m):
        conflicts.append(
            ImportIssue('field_conflict', 'width_m', 'Width differs.', cur_wid, parsed.width_m),
        )
    if kind != 'location' and 'area_sqm' in parsed.present_fields:
        if not _decimals_equal(cur_area, parsed.area_sqm, Decimal('0.1')):
            conflicts.append(
                ImportIssue(
                    'field_conflict', 'area_sqm', 'Area differs.',
                    float(cur_area) if cur_area is not None else None,
                    float(parsed.area_sqm) if parsed.area_sqm is not None else None,
                ),
            )


def _compare_common_attributes(
    parsed: ParsedArea, instance: Any, conflicts: list[ImportIssue],
) -> None:
    for fname in SITE_ENUM_FIELDS:
        if fname not in parsed.present_fields:
            continue
        cur = getattr(instance, fname, None) or None
        inc = getattr(parsed, fname, None) or None
        if cur != inc:
            conflicts.append(ImportIssue('field_conflict', fname, f'{fname} differs.', cur, inc))
    for fname in SHARED_TEXT_FIELDS:
        if fname not in parsed.present_fields:
            continue
        cur = _normalize_text(getattr(instance, fname, ''))
        inc = _normalize_text(getattr(parsed, fname, ''))
        if cur != inc:
            conflicts.append(ImportIssue('field_conflict', fname, f'{fname} differs.', cur, inc))


def _compare_location_fields(
    parsed: ParsedArea, location: Location, conflicts: list[ImportIssue],
) -> None:
    if 'exposure' in parsed.present_fields and (location.exposure or None) != parsed.exposure:
        conflicts.append(
            ImportIssue('field_conflict', 'exposure', 'Exposure differs.',
                        location.exposure, parsed.exposure),
        )
    for fname in ('address', 'description'):
        if fname in parsed.present_fields:
            cur = _normalize_text(getattr(location, fname, ''))
            inc = _normalize_text(getattr(parsed, fname, ''))
            if cur != inc:
                conflicts.append(
                    ImportIssue('field_conflict', fname, f'{fname} differs.', cur, inc),
                )
    for fname in ('latitude', 'longitude'):
        if fname in parsed.present_fields:
            cur = getattr(location, fname, None)
            inc = getattr(parsed, fname, None)
            if not _floats_equal(cur, inc):
                conflicts.append(
                    ImportIssue('field_conflict', fname, f'{fname} differs.', cur, inc),
                )


def _compare_layout(
    parsed: ParsedArea, kind: AreaKind, instance: Any, target: TargetIndex,
    conflicts: list[ImportIssue],
) -> None:
    if parsed.layout is None:
        return
    if kind == 'location':
        cur_x, cur_y, cur_across = instance.boundary_x, instance.boundary_y, False
    elif kind == 'field':
        existing = target.field_layouts.get(instance.pk)
        cur_x = existing.x if existing else None
        cur_y = existing.y if existing else None
        cur_across = False
    else:
        existing = target.bed_layouts.get(instance.pk)
        cur_x = existing.x if existing else None
        cur_y = existing.y if existing else None
        cur_across = existing.runs_across_parcel if existing else False
    if not (
        _floats_equal(cur_x, parsed.layout.x)
        and _floats_equal(cur_y, parsed.layout.y)
        and (kind != 'bed' or cur_across == parsed.layout.runs_across_parcel)
    ):
        conflicts.append(
            ImportIssue('field_conflict', 'layout', 'Schematic position differs.'),
        )


def _diff_against_existing(
    parsed: ParsedArea, kind: AreaKind, instance: Any, target: TargetIndex,
) -> list[ImportIssue]:
    conflicts: list[ImportIssue] = []
    _compare_measurements(parsed, kind, instance, target, conflicts)
    _compare_common_attributes(parsed, instance, conflicts)
    if kind == 'location':
        _compare_location_fields(parsed, instance, conflicts)
    elif kind == 'field' and 'cultivation_environment' in parsed.present_fields:
        cur = instance.cultivation_environment or None
        if cur != parsed.cultivation_environment:
            conflicts.append(
                ImportIssue(
                    'field_conflict', 'cultivation_environment',
                    'Cultivation environment differs.', cur, parsed.cultivation_environment,
                ),
            )
    _compare_layout(parsed, kind, instance, target, conflicts)
    return conflicts


def _direct_layouts(parent: Location | Field, target: TargetIndex) -> list[dict[str, Any]]:
    key = ('location' if isinstance(parent, Location) else 'field', parent.pk)
    if key not in target.direct_layouts_cache:
        starts_on = target.season.start_date if target.season is not None else None
        target.direct_layouts_cache[key] = placed_direct_layouts(parent, starts_on=starts_on)
    return target.direct_layouts_cache[key]


def _parent_area(
    parent_kind: AreaKind, parent_index: int | None, parent_id: int | None,
    target: TargetIndex, resolved: dict[int, ResolvedArea],
) -> Decimal | None:
    """The area a new child must fit in: the parent of the file or of the project."""
    if parent_index is not None:
        parent = resolved[parent_index]
        if parent.matched_target_id is None:
            return parent.parsed.area_sqm
        parent_id = parent.matched_target_id
    if parent_id is None:
        return None
    index = target.locations_by_id if parent_kind == 'location' else target.fields_by_id
    return _effective_measurements(parent_kind, index[parent_id], target)[2]


def _check_containment(
    parsed: ParsedArea, parent_kind: AreaKind, parent_area: Decimal | None,
) -> list[ImportIssue]:
    child_kind: AreaKind = 'bed' if parent_kind == 'field' else 'field'
    code = violation_code(child_kind, parsed.area_sqm, parent_area)
    if code is None:
        return []
    return [ImportIssue(
        code, 'area_sqm', 'The area is larger than its parent.',
        float(parent_area), float(parsed.area_sqm),
    )]


def _check_new_child_placement(
    parent: Location | Field, parsed: ParsedArea, target: TargetIndex,
) -> list[ImportIssue]:
    if parsed.layout is None:
        return []
    crops = _direct_layouts(parent, target)
    if not crops:
        return []
    candidate = Field(length_m=parsed.length_m, width_m=parsed.width_m)
    placement: dict[str, Any] = {'x': parsed.layout.x, 'y': parsed.layout.y}
    if parsed.area_type == 'bed':
        placement['runs_across_parcel'] = parsed.layout.runs_across_parcel
    issue = child_area_position_issue(parent, candidate, placement, crops)
    if issue:
        return [ImportIssue(issue, 'layout', 'Schematic placement overlaps or lacks dimensions.')]
    return []


def _mark_duplicate_source_ids(parsed_items: list[ParsedArea]) -> dict[tuple[AreaType, str], int]:
    seen: dict[tuple[AreaType, str], int] = {}
    duplicates: set[tuple[AreaType, str]] = set()
    for item in parsed_items:
        if item.area_type is None or item.source_id is None:
            continue
        key = (item.area_type, item.source_id)
        if key in seen:
            duplicates.add(key)
        else:
            seen[key] = item.index
    for item in parsed_items:
        if item.area_type is not None and (item.area_type, item.source_id or '') in duplicates:
            item.errors.append(
                ImportIssue('duplicate_id_in_file', 'id', f'Duplicate id "{item.source_id}".'),
            )
    return {key: idx for key, idx in seen.items() if key not in duplicates}


def _resolve_locations(
    parsed_items: list[ParsedArea], target: TargetIndex, resolved: dict[int, ResolvedArea],
) -> dict[str, int]:
    file_locs_by_name: dict[str, int] = {}
    for parsed in parsed_items:
        if parsed.area_type != 'location':
            continue
        if parsed.errors:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=list(parsed.errors))
            continue
        if parsed.name in file_locs_by_name:
            resolved[parsed.index] = ResolvedArea(
                parsed, 'error',
                errors=[ImportIssue('duplicate_in_file', 'name', 'Duplicate location in file.')],
            )
            continue
        file_locs_by_name[parsed.name] = parsed.index
        resolved[parsed.index] = _match_location(parsed, target)
    return file_locs_by_name


def _match_location(parsed: ParsedArea, target: TargetIndex) -> ResolvedArea:
    matches = target.locations_by_name.get(parsed.name, [])
    if not matches:
        return ResolvedArea(parsed, 'create', resolved_location_name=parsed.name)
    matched = matches[0] if len(matches) == 1 else _disambiguate_location(parsed, matches, target)
    if matched is None:
        return ResolvedArea(
            parsed, 'conflict', resolved_location_name=parsed.name,
            conflicts=[ImportIssue('ambiguous_target', 'name', 'Multiple locations match name.')],
        )
    conflicts = _diff_against_existing(parsed, 'location', matched, target)
    status = 'conflict' if conflicts else 'skip'
    return ResolvedArea(
        parsed, status, matched_target_id=matched.pk,
        resolved_location_name=matched.name, conflicts=conflicts,
    )


def _disambiguate_location(
    parsed: ParsedArea, matches: list[Location], target: TargetIndex,
) -> Location | None:
    if not target.same_project_source:
        return None
    int_id = _parse_int_id(parsed.source_id)
    if int_id is None:
        return None
    for loc in matches:
        if loc.pk == int_id:
            return loc
    return None


def _resolve_field_parent(
    parsed: ParsedArea,
    target: TargetIndex,
    id_index: dict[tuple[AreaType, str], int],
    file_locs_by_name: dict[str, int],
    resolved: dict[int, ResolvedArea],
) -> tuple[int | None, int | None, str | None, ImportIssue | None]:
    if parsed.parent_id is not None and ('location', parsed.parent_id) in id_index:
        loc_idx = id_index[('location', parsed.parent_id)]
        parent_res = resolved[loc_idx]
        if parent_res.status == 'error':
            err = ImportIssue('parent_invalid', 'parent_id', 'Parent has errors.')
            return None, None, None, err
        if parsed.location_name and parsed.location_name != parent_res.parsed.name:
            return None, None, None, ImportIssue(
                'parent_name_mismatch', 'location', 'Location name does not match parent_id.',
            )
        return loc_idx, parent_res.matched_target_id, parent_res.parsed.name, None
    if parsed.parent_id is not None and target.same_project_source:
        int_pid = _parse_int_id(parsed.parent_id)
        loc = target.locations_by_id.get(int_pid) if int_pid is not None else None
        if loc is not None and (not parsed.location_name or loc.name == parsed.location_name):
            return None, loc.pk, loc.name, None
    if parsed.location_name:
        return _resolve_location_by_name(parsed.location_name, target, file_locs_by_name, resolved)
    code = 'parent_not_found' if parsed.parent_id else 'missing_parent'
    return None, None, None, ImportIssue(code, 'location', 'Parent location not found.')


def _resolve_location_by_name(
    name: str,
    target: TargetIndex,
    file_locs_by_name: dict[str, int],
    resolved: dict[int, ResolvedArea],
) -> tuple[int | None, int | None, str | None, ImportIssue | None]:
    if name in file_locs_by_name:
        loc_idx = file_locs_by_name[name]
        parent_res = resolved[loc_idx]
        if parent_res.status == 'error':
            return None, None, None, ImportIssue('parent_invalid', 'location', 'Parent has errors.')
        return loc_idx, parent_res.matched_target_id, parent_res.parsed.name, None
    matches = target.locations_by_name.get(name, [])
    if len(matches) == 1:
        return None, matches[0].pk, matches[0].name, None
    if len(matches) > 1:
        return None, None, None, ImportIssue(
            'ambiguous_parent', 'location', f'Multiple locations named "{name}".',
        )
    return None, None, None, ImportIssue(
        'parent_not_found', 'location', f'Location "{name}" not found.',
    )


def _resolve_fields(
    parsed_items: list[ParsedArea],
    target: TargetIndex,
    id_index: dict[tuple[AreaType, str], int],
    file_locs_by_name: dict[str, int],
    resolved: dict[int, ResolvedArea],
) -> dict[tuple[str, str], int]:
    seen_in_file: set[tuple[tuple[str, int], str]] = set()
    file_fields_by_path: dict[tuple[str, str], int] = {}
    for parsed in parsed_items:
        if parsed.area_type != 'field':
            continue
        if parsed.errors:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=list(parsed.errors))
            continue
        loc_idx, loc_tid, loc_name, err = _resolve_field_parent(
            parsed, target, id_index, file_locs_by_name, resolved,
        )
        if err is not None:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=[err])
            continue
        parent_key = ('t', loc_tid) if loc_tid is not None else ('f', loc_idx or 0)
        if (parent_key, parsed.name) in seen_in_file:
            resolved[parsed.index] = ResolvedArea(
                parsed, 'error',
                errors=[ImportIssue('duplicate_in_file', 'name', 'Duplicate field in file.')],
            )
            continue
        seen_in_file.add((parent_key, parsed.name))
        res = _match_field(parsed, loc_idx, loc_tid, loc_name or '', target, resolved)
        resolved[parsed.index] = res
        file_fields_by_path[(loc_name or '', parsed.name)] = parsed.index
    return file_fields_by_path


def _match_field(
    parsed: ParsedArea,
    loc_idx: int | None,
    loc_tid: int | None,
    loc_name: str,
    target: TargetIndex,
    resolved: dict[int, ResolvedArea],
) -> ResolvedArea:
    existing = target.fields_by_parent_name.get((loc_tid, parsed.name)) if loc_tid else None
    if existing is None:
        placement_errs = (
            _check_new_child_placement(target.locations_by_id[loc_tid], parsed, target)
            if loc_tid is not None else []
        ) + _check_containment(
            parsed, 'location', _parent_area('location', loc_idx, loc_tid, target, resolved),
        )
        return ResolvedArea(
            parsed, 'error' if placement_errs else 'create',
            parent_file_index=loc_idx, parent_target_id=loc_tid,
            resolved_location_name=loc_name, resolved_field_name=parsed.name,
            errors=placement_errs,
        )
    conflicts = _diff_against_existing(parsed, 'field', existing, target)
    return ResolvedArea(
        parsed, 'conflict' if conflicts else 'skip',
        parent_file_index=loc_idx, parent_target_id=loc_tid,
        matched_target_id=existing.pk,
        resolved_location_name=loc_name, resolved_field_name=existing.name,
        conflicts=conflicts,
    )


def _resolve_bed_parent_by_id(
    parsed: ParsedArea,
    target: TargetIndex,
    id_index: dict[tuple[AreaType, str], int],
    resolved: dict[int, ResolvedArea],
) -> tuple[int | None, int | None, str | None, str | None, ImportIssue | None] | None:
    if parsed.parent_id is None:
        return None
    if ('field', parsed.parent_id) in id_index:
        fld_idx = id_index[('field', parsed.parent_id)]
        parent_res = resolved[fld_idx]
        if parent_res.status == 'error':
            err = ImportIssue('parent_invalid', 'parent_id', 'Parent error.')
            return None, None, None, None, err
        if parsed.field_name and parsed.field_name != parent_res.parsed.name:
            return None, None, None, None, ImportIssue(
                'parent_name_mismatch', 'field', 'Field name does not match parent_id.',
            )
        if parsed.location_name and parsed.location_name != parent_res.resolved_location_name:
            return None, None, None, None, ImportIssue(
                'parent_name_mismatch', 'location', 'Location name does not match parent_id.',
            )
        return (
            fld_idx, parent_res.matched_target_id,
            parent_res.resolved_location_name, parent_res.parsed.name, None,
        )
    if target.same_project_source:
        int_pid = _parse_int_id(parsed.parent_id)
        fld = target.fields_by_id.get(int_pid) if int_pid is not None else None
        if fld is not None:
            name_ok = not parsed.field_name or fld.name == parsed.field_name
            loc_ok = not parsed.location_name or fld.location.name == parsed.location_name
            if name_ok and loc_ok:
                return None, fld.pk, fld.location.name, fld.name, None
    return None


def _collect_bed_parent_candidates(
    parsed: ParsedArea,
    target: TargetIndex,
    file_fields_by_path: dict[tuple[str, str], int],
    resolved: dict[int, ResolvedArea],
) -> list[tuple[int | None, int | None, str, str]]:
    candidates: list[tuple[int | None, int | None, str, str]] = []
    matched_target_ids: set[int] = set()
    for (loc_name, fld_name), fld_idx in file_fields_by_path.items():
        if fld_name != parsed.field_name:
            continue
        if parsed.location_name and loc_name != parsed.location_name:
            continue
        parent_res = resolved[fld_idx]
        if parent_res.matched_target_id is not None:
            matched_target_ids.add(parent_res.matched_target_id)
        candidates.append((fld_idx, parent_res.matched_target_id, loc_name, fld_name))
    for fld in target.fields_by_name.get(parsed.field_name or '', []):
        if fld.pk in matched_target_ids:
            continue
        if parsed.location_name and fld.location.name != parsed.location_name:
            continue
        candidates.append((None, fld.pk, fld.location.name, fld.name))
    return candidates


def _resolve_bed_parent(
    parsed: ParsedArea,
    target: TargetIndex,
    id_index: dict[tuple[AreaType, str], int],
    file_fields_by_path: dict[tuple[str, str], int],
    resolved: dict[int, ResolvedArea],
) -> tuple[int | None, int | None, str | None, str | None, ImportIssue | None]:
    by_id = _resolve_bed_parent_by_id(parsed, target, id_index, resolved)
    if by_id is not None:
        return by_id
    if not parsed.field_name:
        code = 'parent_not_found' if parsed.parent_id else 'missing_parent'
        return None, None, None, None, ImportIssue(code, 'field', 'Parent field not found.')
    candidates = _collect_bed_parent_candidates(parsed, target, file_fields_by_path, resolved)
    if len(candidates) == 1:
        fld_idx, fld_tid, loc_name, fld_name = candidates[0]
        if fld_idx is not None and resolved[fld_idx].status == 'error':
            return None, None, None, None, ImportIssue('parent_invalid', 'field', 'Parent error.')
        return fld_idx, fld_tid, loc_name, fld_name, None
    if len(candidates) > 1:
        return None, None, None, None, ImportIssue(
            'ambiguous_parent', 'field', f'Multiple fields named "{parsed.field_name}".',
        )
    return None, None, None, None, ImportIssue(
        'parent_not_found', 'field', f'Field "{parsed.field_name}" not found.',
    )


def _resolve_beds(
    parsed_items: list[ParsedArea],
    target: TargetIndex,
    id_index: dict[tuple[AreaType, str], int],
    file_fields_by_path: dict[tuple[str, str], int],
    resolved: dict[int, ResolvedArea],
) -> None:
    seen_in_file: set[tuple[tuple[str, int], str]] = set()
    for parsed in parsed_items:
        if parsed.area_type != 'bed':
            continue
        if parsed.errors:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=list(parsed.errors))
            continue
        fld_idx, fld_tid, loc_name, fld_name, err = _resolve_bed_parent(
            parsed, target, id_index, file_fields_by_path, resolved,
        )
        if err is not None:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=[err])
            continue
        parent_key = ('t', fld_tid) if fld_tid is not None else ('f', fld_idx or 0)
        if (parent_key, parsed.name) in seen_in_file:
            resolved[parsed.index] = ResolvedArea(
                parsed, 'error',
                errors=[ImportIssue('duplicate_in_file', 'name', 'Duplicate bed in file.')],
            )
            continue
        seen_in_file.add((parent_key, parsed.name))
        resolved[parsed.index] = _match_bed(
            parsed, fld_idx, fld_tid, loc_name or '', fld_name or '', target, resolved,
        )


def _match_bed(
    parsed: ParsedArea,
    fld_idx: int | None,
    fld_tid: int | None,
    loc_name: str,
    fld_name: str,
    target: TargetIndex,
    resolved: dict[int, ResolvedArea],
) -> ResolvedArea:
    existing = target.beds_by_parent_name.get((fld_tid, parsed.name)) if fld_tid else None
    if existing is None:
        placement_errs = (
            _check_new_child_placement(target.fields_by_id[fld_tid], parsed, target)
            if fld_tid is not None else []
        ) + _check_containment(
            parsed, 'field', _parent_area('field', fld_idx, fld_tid, target, resolved),
        )
        return ResolvedArea(
            parsed, 'error' if placement_errs else 'create',
            parent_file_index=fld_idx, parent_target_id=fld_tid,
            resolved_location_name=loc_name, resolved_field_name=fld_name,
            errors=placement_errs,
        )
    conflicts = _diff_against_existing(parsed, 'bed', existing, target)
    return ResolvedArea(
        parsed, 'conflict' if conflicts else 'skip',
        parent_file_index=fld_idx, parent_target_id=fld_tid,
        matched_target_id=existing.pk,
        resolved_location_name=loc_name, resolved_field_name=fld_name,
        conflicts=conflicts,
    )


def build_preview_plan(
    project: Project,
    season: Season | None,
    raw_areas: list[Any],
    *,
    source_project_id: int | None = None,
) -> PreviewPlan:
    """Parse, resolve hierarchy order-independently, and check conflicts."""
    parsed_items = [parse_area_entry(idx, raw) for idx, raw in enumerate(raw_areas)]
    id_index = _mark_duplicate_source_ids(parsed_items)
    target = _load_target_index(project, season, source_project_id)
    resolved: dict[int, ResolvedArea] = {}
    for parsed in parsed_items:
        if parsed.area_type is None:
            resolved[parsed.index] = ResolvedArea(parsed, 'error', errors=list(parsed.errors))
    file_locs_by_name = _resolve_locations(parsed_items, target, resolved)
    file_fields_by_path = _resolve_fields(
        parsed_items, target, id_index, file_locs_by_name, resolved,
    )
    _resolve_beds(parsed_items, target, id_index, file_fields_by_path, resolved)
    ordered = [resolved[parsed.index] for parsed in parsed_items]
    return PreviewPlan(
        project=project, season=season, view_date=target.view_date, items=ordered, target=target,
    )


def preview_growing_area_import(
    project: Project,
    season: Season | None,
    raw_areas: list[Any],
    *,
    source_project_id: int | None = None,
) -> dict[str, Any]:
    """Read-only preview of a growing-area import."""
    return build_preview_plan(
        project, season, raw_areas, source_project_id=source_project_id,
    ).as_dict()
