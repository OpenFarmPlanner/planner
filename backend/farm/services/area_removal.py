"""Remove one or several growing areas of one kind in one checked step (#1637).

An unused area is deleted together with its (unused) descendants; a used one
is retired from the selected season through the same checks as a single
retirement (`geometry_changes`). The whole set is validated, then written in
one transaction and one batch: either every target is removed or none is.
Undo restores the deleted rows with their IDs, layouts and dated geometry and
makes the retired areas available again, while nothing later relies on them.

Graphic packs parcels and beds without a saved position around the others, so
removing one would move them. A removal from Graphic therefore saves the
positions it showed for them, the targets' included, in the same batch
(#2128); Undo keeps them, so every area returns to where it was.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Literal, TypedDict
from uuid import UUID, uuid4

from django.core import serializers, signing
from django.db import IntegrityError, transaction
from django.db.models import Model, Q
from django.utils import timezone

from farm.history.linked_batches import LINKED_BATCHES, link_batches
from farm.history.records import (
    _entity_display_name,
    _entity_type_for,
    _serialize_instance,
    record_entity_revision,
    revision_batch,
    start_batch_operation,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    FieldLayout,
    Location,
    Project,
    ProjectMembership,
    Season,
)
from farm.models import (
    GrowingAreaGeometryVersion as Version,
)
from farm.services.area_removal_entries import (
    RemovalEntries,
    apply_entries,
    digest,
    harvest_guard,
    removal_entries,
    restore_entries,
)
from farm.services.bed_layouts import preserve_relocated_bed_layouts, save_location_boundary
from farm.services.crop_inheritance import GeneralCropIdentityConflict, lock_crop_project
from farm.services.geometry_changes import (
    ACTION_RETIREMENT,
    MAX_LISTED_PLANS,
    MAX_SUGGESTED_SEASONS,
    GeometryChangeConflict,
    GeometryChangeRequest,
    GeometryPreview,
    _build_preview,
    _record,
    _retire,
    _season_summary,
    _sync_mirror_after,
    affected_plan_summary,
    area_removal_preserves_records,
    check_retirement_inverse,
    keeps_location,
    proposed_base,
    restore_superseded_setup,
    suggest_change_season,
)
from farm.services.graphic_area_moves import (
    current_graphic_history_revision,
    graphic_history_revision,
    load_graphic_area_scene,
)
from farm.services.graphic_measurements import apply_measurement_placement, measurement_location
from farm.services.growing_area_geometry import (
    AREA_MODELS,
    AreaKind,
    AvailabilityIndex,
    project_season,
)

MAX_TARGETS = 50
TOKEN_SALT = 'farm.area-removal'
TOKEN_MAX_AGE_SECONDS = 600
OUTCOME_DELETE = 'delete'
OUTCOME_RETIRE = 'retire'


class DependencyPage(TypedDict):
    area: int
    kind: Literal['plans', 'tasks']
    offset: int


@dataclass
class GraphicPins:
    """The shown positions a removal from Graphic saves (#2128), checked against the scene."""

    location: Location
    areas: list[tuple[Model, dict[str, Any]]]
    boundary: dict[str, float] | None

    def apply(self, actor_label: str) -> dict[str, Any]:
        """Save the positions inside the removal's batch; returns them for its receipt."""
        for area, pin in self.areas:
            placement = {'x': pin['x'], 'y': pin['y'], 'runs_across_parcel': False}
            apply_measurement_placement(area, placement, actor_label=actor_label)
        if self.boundary is not None:
            save_location_boundary(self.location, self.boundary, user_name=actor_label)
        return {
            'location': self.location.pk,
            'inferred_positions': [
                {'id': pin['id'], 'x': pin['x'], 'y': pin['y']} for _, pin in self.areas
            ],
            'location_boundary': self.boundary,
        }


def _graphic_layout(layout: dict[str, Any] | None) -> dict[str, Any] | None:
    """Plain JSON of the scene and the positions shown in it."""
    if layout is None:
        return None
    boundary = layout.get('location_boundary')
    return {
        'scene_revision': layout['scene_revision'],
        'inferred_positions': [
            {'id': pin['id'], 'x': pin['x'], 'y': pin['y']} for pin in layout['inferred_positions']
        ],
        **({'location_boundary': {'x': boundary['x'], 'y': boundary['y']}} if boundary else {}),
    }


def _layout_digest(layout: dict[str, Any] | None) -> dict[str, str]:
    """Token entry for the checked layout: a digest, since a scene can hold thousands of areas.

    The confirmation sends the layout again and must match it exactly.
    """
    if layout is None:
        return {}
    canonical = json.dumps(layout, sort_keys=True, separators=(',', ':'))
    return {'graphic_layout': hashlib.sha256(canonical.encode()).hexdigest()}


def _graphic_pins(
    kind: AreaKind, areas: list[Model], layout: dict[str, Any] | None, *, lock: bool,
) -> GraphicPins | None:
    """Only areas still without a saved position can keep the one Graphic showed."""
    if layout is None:
        return None
    if kind == 'location' or len({measurement_location(area).pk for area in areas}) != 1:
        raise GeometryChangeConflict('area_removal_invalid', 'Shown positions belong to one site.')
    scene = load_graphic_area_scene(measurement_location(areas[0]), lock=lock)
    if scene.revision != layout['scene_revision']:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The Graphic layout changed; check the removal again.',
        )
    rows, saved = (scene.fields, scene.field_layouts) if kind == 'field' else (
        scene.beds, scene.bed_layouts,
    )
    pins = layout['inferred_positions']
    boundary = layout.get('location_boundary')
    site = scene.location
    if not {pin['id'] for pin in pins} <= rows.keys() - saved.keys() or (
        boundary is not None and (site.boundary_x is not None or site.boundary_y is not None)
    ):
        raise GeometryChangeConflict(
            'area_removal_invalid', 'Only positions without a saved layout can be kept.',
        )
    return GraphicPins(site, [(rows[pin['id']], pin) for pin in pins], boundary)


@dataclass
class RemovalItem:
    """One target and what removing it means."""

    kind: AreaKind
    area: Model
    outcome: str
    retirement: GeometryPreview | None = None
    descendants: dict[str, int] = field(default_factory=dict)
    conflicts: list[dict[str, Any]] = field(default_factory=list)
    fingerprint: str = ''
    entries: RemovalEntries = field(default_factory=RemovalEntries)
    task_offset: int = 0

    def as_dict(self, plan_offset: int, seen_tasks: set[int]) -> dict[str, Any]:
        """Serialize the target for the API."""
        legacy = self.retirement and not self.retirement.request.resolve_removal_entries
        plans = affected_plan_summary(
            self.retirement.plans if legacy else self.entries.plans,
            offset=plan_offset, disambiguate=True,
        )
        return {
            'id': self.area.pk,
            'name': self.area.name,
            'outcome': self.outcome,
            'descendants': self.descendants,
            'effective_from': self.retirement.effective_from if self.retirement else None,
            'suggested_season': _season_summary(
                self.retirement.suggested_season if self.retirement else None,
            ),
            'affected_plans': plans if legacy else self.entries.describe_plans(plans),
            'entries': self.entries.consequences(self.task_offset, MAX_LISTED_PLANS, seen_tasks),
            'conflicts': self.conflicts,
        }


def _subtree(project: Project, kind: AreaKind, area_id: int) -> tuple[list[Field], list[Bed]]:
    if kind == 'bed':
        return [], []
    fields = list(Field.objects.filter(project=project, **(
        {'location_id': area_id} if kind == 'location' else {'pk': area_id}
    )))
    field_ids = [item.pk for item in fields]
    beds = list(Bed.objects.filter(project=project, field_id__in=field_ids))
    return ([] if kind == 'field' else fields), beds


def _subtree_versions(kind: AreaKind, area: Model, fields: list[Field], beds: list[Bed]) -> Q:
    return (
        Q(**{f'{kind}_id': area.pk})
        | Q(field_id__in=[item.pk for item in fields])
        | Q(bed_id__in=[item.pk for item in beds])
    )


def _delete_fingerprint(project: Project, kind: AreaKind, area: Model) -> str:
    fields, beds = _subtree(project, kind, area.pk)
    versions = Version.objects.filter(project=project).filter(
        _subtree_versions(kind, area, fields, beds),
    ).order_by('pk').values_list('pk', 'revision')
    rows = [(kind, area.pk, area.updated_at.isoformat())] + [
        (_entity_type_for(row), row.pk, row.updated_at.isoformat()) for row in [*fields, *beds]
    ]
    payload = json.dumps([rows, list(versions)], default=str)
    return hashlib.sha256(payload.encode()).hexdigest()


def _tagged(conflicts: list[dict[str, Any]], area: Model) -> list[dict[str, Any]]:
    return [{**conflict, 'area_id': area.pk, 'area_name': area.name} for conflict in conflicts]


def _item(
    project: Project, kind: AreaKind, area: Model, season: Season | None, *, lock: bool,
    suggest: bool, resolution: str | None, task_offset: int = 0,
) -> RemovalItem:
    if not area_removal_preserves_records(project, kind, area.pk, season=season):
        fields, beds = _subtree(project, kind, area.pk)
        return RemovalItem(
            kind=kind, area=area, outcome=OUTCOME_DELETE,
            descendants={'field': len(fields), 'bed': len(beds)},
            fingerprint=_delete_fingerprint(project, kind, area),
        )
    if season is None:
        conflict = {'code': 'geometry_season_required'}
        return RemovalItem(
            kind=kind, area=area, outcome=OUTCOME_RETIRE, conflicts=_tagged([conflict], area),
        )
    request = GeometryChangeRequest(
        kind=kind, area_id=area.pk, action=ACTION_RETIREMENT, season=season,
        facts=proposed_base(project, kind, area.pk, None, season),
        resolve_removal_entries=resolution is not None, task_dependency_offset=task_offset,
    )
    preview = _build_preview(project, request, lock=lock)
    entries = removal_entries(project, kind, area.pk, season, lock=lock)
    if suggest:
        suggest_change_season(project, preview)
    conflicts = list(preview.conflicts)
    if resolution == 'delete' and entries.protected_delete:
        conflicts.append({'code': 'area_removal_protected_entries'})
    if resolution == 'keep' and entries.positioned:
        conflicts.append({'code': 'area_removal_move_entries', 'count': len(entries.positioned)})
    return RemovalItem(
        kind=kind,
        area=area,
        outcome=OUTCOME_RETIRE,
        retirement=preview,
        entries=entries,
        task_offset=task_offset,
        descendants={'total': preview.descendant_count},
        conflicts=_tagged(conflicts, area),
        fingerprint=digest([preview.fingerprint, entries.fingerprint()]),
    )


def _load_targets(project: Project, kind: str, ids: list[int], *, lock: bool) -> list[Model]:
    if kind not in AREA_MODELS:
        raise GeometryChangeConflict('area_removal_invalid', 'Unknown growing-area kind.')
    if not ids or len(ids) > MAX_TARGETS or len(set(ids)) != len(ids):
        raise GeometryChangeConflict(
            'area_removal_invalid', f'Name between 1 and {MAX_TARGETS} different areas.',
        )
    queryset = AREA_MODELS[kind].objects.filter(project=project, pk__in=ids)
    if lock:
        queryset = queryset.select_for_update()
    areas = {area.pk: area for area in queryset}
    if len(areas) != len(ids):
        raise GeometryChangeConflict('not_found', 'An area does not exist.')
    return [areas[area_id] for area_id in ids]


def _build(
    project: Project,
    kind: AreaKind,
    ids: list[int],
    season: Season | None,
    *,
    lock: bool,
    resolution: str | None = None,
    suggest: bool = False,
    dependency_page: DependencyPage | None = None,
) -> tuple[list[RemovalItem], list[dict[str, Any]]]:
    areas = _load_targets(project, kind, ids, lock=lock)
    items = [
        _item(
            project, kind, area, season, lock=lock, suggest=suggest, resolution=resolution,
            task_offset=_dependency_offset(dependency_page, area.pk, 'tasks'),
        )
        for area in areas
    ]
    conflicts = [conflict for item in items for conflict in item.conflicts]
    if kind == 'location' and not keeps_location(project, ids) and not any(
        conflict['code'] == 'area_last_location' for conflict in conflicts
    ):
        # The project keeps at least one location; one would be recreated anyway.
        conflicts.append({'code': 'area_last_location'})
    if kind == 'location' and resolution and season and not any(
        c['code'] == 'area_last_location' for c in conflicts
    ):
        others = list(AREA_MODELS['location'].objects.filter(project=project).exclude(pk__in=ids)
                      .values_list('pk', flat=True))
        availability = AvailabilityIndex(project, locations=others)
        boundaries = Version.objects.applicable().filter(
            project=project, location_id__in=others, effective_from__gte=season.start_date,
        ).values_list('effective_from', flat=True)
        if any(not any(availability.available('location', pk, day) for pk in others)
               for day in {season.start_date, *boundaries}):
            conflicts.append({'code': 'area_last_location'})
    return items, conflicts


def _dependency_offset(
    page: DependencyPage | None, area_id: int, kind: Literal['plans', 'tasks'],
) -> int:
    return page['offset'] if page and page['area'] == area_id and page['kind'] == kind else 0


def _token_payload(
    project: Project, kind: str, items: list[RemovalItem], season: Season | None, user_id: int,
) -> dict[str, Any]:
    return {
        'project': project.pk, 'user': user_id, 'kind': kind,
        'ids': [item.area.pk for item in items], 'season': season.pk if season else None,
        'outcomes': [item.outcome for item in items],
        'fingerprints': [item.fingerprint for item in items],
    }


def preview_area_removal(
    project: Project, kind: AreaKind, ids: list[int], season: Season | None, *, user_id: int,
    dependency_page: DependencyPage | None = None, resolution: str | None = None,
    graphic_layout: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dry run: what removing the areas would do, and a token to confirm exactly that."""
    items, conflicts = _build(
        project,
        kind,
        ids,
        season,
        lock=False,
        suggest=True,
        dependency_page=dependency_page,
        resolution=resolution,
    )
    layout = _graphic_layout(graphic_layout)
    _graphic_pins(kind, [item.area for item in items], layout, lock=False)
    suggested = _common_suggestion(project, kind, ids, items, conflicts, resolution)
    payload = {
        **_token_payload(project, kind, items, season, user_id), 'resolution': resolution,
        **_layout_digest(layout),
    }
    token = signing.dumps(
        payload, salt=TOKEN_SALT, compress=True,
    ) if not conflicts else None
    seen_tasks: set[int] = set()
    return {
        'kind': kind,
        'season': season.pk if season else None,
        'season_label': season.label if season else '',
        'targets': [
            item.as_dict(_dependency_offset(dependency_page, item.area.pk, 'plans'), seen_tasks)
            for item in items
        ],
        'conflicts': conflicts,
        'can_confirm': not conflicts,
        'suggested_season': _season_summary(suggested),
        'token': token,
    }


def _common_suggestion(
    project: Project, kind: AreaKind, ids: list[int], items: list[RemovalItem],
    conflicts: list[dict[str, Any]], resolution: str | None,
) -> Season | None:
    """The first later season from which the whole set can be removed, if any."""
    blocked = [item for item in items if item.conflicts]
    if not conflicts or any(conflict.get('area_id') is None for conflict in conflicts) or any(
        item.retirement is None or item.retirement.suggested_season is None for item in blocked
    ):
        return None
    first_possible = max(
        (item.retirement.suggested_season for item in blocked),
        key=lambda season: (season.start_date, season.pk),
    )
    candidates = Season.objects.filter(
        project=project, start_date__gte=first_possible.start_date, deleted_at__isnull=True,
    ).order_by('start_date', 'pk')[:MAX_SUGGESTED_SEASONS]
    for candidate in candidates:
        _, later_conflicts = _build(
            project, kind, ids, candidate, lock=False, resolution=resolution
        )
        if not later_conflicts:
            return candidate
    return None


def _read_token(token: str, project: Project, user_id: int) -> dict[str, Any]:
    try:
        payload = signing.loads(token, salt=TOKEN_SALT, max_age=TOKEN_MAX_AGE_SECONDS)
    except signing.BadSignature as exc:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The preview expired; check the removal again.',
        ) from exc
    if payload.get('project') != project.pk or payload.get('user') != user_id:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The preview belongs to another project or user.',
        )
    return payload


def _request_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _public(context: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in context.items() if not key.startswith('_')}


def _receipt(batch: BatchOperation) -> dict[str, Any]:
    """The receipt names its batch, so the client can offer the checked Undo."""
    layout = batch.context.get('_graphic_layout')
    return {
        **_public(batch.context), 'batch_id': batch.pk,
        **({'graphic_layout': layout} if layout else {}),
    }


def _replayed(existing: BatchOperation, project: Project, user_id: int, token: str) -> dict:
    if (
        existing.project_id != project.pk or existing.initiated_by_id != user_id
        or existing.operation_type != BatchOperation.TYPE_AREA_REMOVAL
        or not existing.completed_at
        or existing.context.get('_request_hash') != _request_hash(token)
    ):
        raise GeometryChangeConflict(
            'geometry_request_changed', 'This request ID belongs to another change.',
        )
    return _receipt(existing)


def _delete(project: Project, item: RemovalItem, batch: BatchOperation, actor_label: str) -> str:
    """Delete an unused area and its subtree; return its dated geometry for undo."""
    from farm.history.restore import _record_cascade_deletions

    area = item.area
    fields, beds = _subtree(project, item.kind, area.pk)
    versions = Version.objects.filter(project=project).filter(
        _subtree_versions(item.kind, area, fields, beds),
    ).order_by('pk')
    saved = serializers.serialize('json', versions)
    if item.kind == 'location':
        preserve_relocated_bed_layouts(area, user_name=actor_label)
    snapshot = _serialize_instance(area)
    display_name = _entity_display_name(area)
    _record_cascade_deletions(project, [area], batch, actor_label)
    area_id = area.pk
    area.delete()
    record_entity_revision(
        project=project, entity_type=_entity_type_for(area), object_id=area_id,
        action=EntityRevision.ACTION_DELETED, snapshot=snapshot, display_name=display_name,
        changed_fields=[], user_name=actor_label, batch_operation=batch,
    )
    return saved


def _require_current_membership(project: Project, user_id: int, *, admin: bool = False) -> None:
    from rest_framework.exceptions import PermissionDenied

    memberships = ProjectMembership.objects.select_for_update().filter(
        project=project, user_id=user_id, project__is_active=True, project__deleted_at=None,
    )
    if admin:
        memberships = memberships.filter(role=ProjectMembership.ROLE_ADMIN)
    if not memberships.exists():
        detail = (
            'Project admin role required.' if admin
            else 'You are no longer a member of this project.'
        )
        raise PermissionDenied(detail)


@dataclass(frozen=True)
class CheckedAreaRemoval:
    payload: dict[str, Any]
    items: list[RemovalItem]
    season: Season | None
    pins: GraphicPins | None


def _removal_history_location(items: list[RemovalItem]) -> int | None:
    sites = {measurement_location(item.area).pk for item in items}
    return sites.pop() if len(sites) == 1 else None


def _removal_parents(items: list[RemovalItem]) -> list[int | None]:
    return [getattr(item.area, 'field_id' if item.kind == 'bed' else 'location_id', None)
            for item in items]


def _graphic_history_state(
    project: Project, location_id: int | None,
) -> tuple[str | None, str | None]:
    if location_id is None:
        return None, None
    location = Location.objects.select_for_update(no_key=True).filter(
        project=project, pk=location_id,
    ).first()
    if location is None:
        return None, None
    scene = load_graphic_area_scene(location, lock=True)
    revision = graphic_history_revision(scene)
    return revision, current_graphic_history_revision(scene, revision)


def _graphic_history_context(
    project: Project, location_id: int | None, before_logical: str | None,
    *, after_logical: str | None = None,
) -> dict[str, Any]:
    if location_id is None:
        return {}
    revision, _ = _graphic_history_state(project, location_id)
    history = {'location_id': location_id, '_before_logical': before_logical}
    if revision:
        history.update(_after_history_revision=revision, _after_logical=after_logical or revision)
    return history


def _check_area_removal(
    project, token, user_id, graphic_layout,
) -> CheckedAreaRemoval:
    payload = _read_token(token, project, user_id)
    season = project_season(project, payload['season']) if payload['season'] is not None else None
    if payload['season'] is not None and season is None:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The season changed since the preview.',
        )
    resolution = payload.get('resolution')
    layout = _graphic_layout(graphic_layout)
    items, conflicts = _build(
        project, payload['kind'], payload['ids'], season, lock=True, resolution=resolution,
    )
    current = {
        **_token_payload(project, payload['kind'], items, season, user_id),
        'resolution': resolution, **_layout_digest(layout),
    }
    if current != payload:
        raise GeometryChangeConflict(
            'geometry_preview_stale',
            'The areas, their plans or the checked layout changed; check again.',
        )
    if conflicts:
        raise GeometryChangeConflict(
            'geometry_change_blocked', 'The removal conflicts with existing records.',
            conflicts=conflicts,
        )
    pins = _graphic_pins(payload['kind'], [item.area for item in items], layout, lock=True)
    return CheckedAreaRemoval(payload, items, season, pins)


def _commit_area_removal(
    project, checked: CheckedAreaRemoval, token, request_id, *, user_id, actor_label,
    allow_redo=False, after_logical=None,
) -> BatchOperation:
    payload, items, season, pins = checked.payload, checked.items, checked.season, checked.pins
    resolution = payload.get('resolution')
    location_id = _removal_history_location(items) if allow_redo else None
    _, before_logical = _graphic_history_state(project, location_id)
    redo_context = (
        {'_redo_resolution': resolution, '_redo_parents': _removal_parents(items)}
        if allow_redo else {}
    )
    try:
        with transaction.atomic():
            batch = start_batch_operation(
                project=project, operation_type=BatchOperation.TYPE_AREA_REMOVAL,
                request_id=request_id, initiated_by_id=user_id, user_name=actor_label,
            )
    except IntegrityError as exc:
        raise GeometryChangeConflict(
            'geometry_request_changed', 'This request ID belongs to another change.',
        ) from exc
    retired: list[int] = []
    replaced_setup: list[int] = []
    deleted_versions: list[str] = []
    targets = [
        {'id': item.area.pk, 'name': item.area.name, 'outcome': item.outcome}
        for item in items
    ]
    combined = RemovalEntries.combine([item.entries for item in items])
    harvest_ids = (
        {row.harvest_id for row in combined.allocations} if resolution == 'delete' else set()
    )
    entry_guards = []
    with revision_batch(batch):
        # Before any deletion, so a deleted target's position is restored with it.
        shown = pins.apply(actor_label) if pins else None
        entry_changes = (
            apply_entries(combined, resolution, batch, actor_label) if resolution else []
        )
        for item in items:
            if item.outcome == OUTCOME_RETIRE:
                entry_guards.append({
                    'area': item.area.pk, 'plans': [p.pk for p in item.entries.plans],
                    'tasks': [t.pk for t in item.entries.tasks],
                })
                retired += [version.pk for version in _retire(item.retirement)]
                replaced_setup += [
                    setup.pk for setup in item.retirement.replaced_setup.values()
                ]
                changed = _sync_mirror_after(item.area, item.kind, actor_label=actor_label)
                _record(project, item.area, changed, actor_label=actor_label, batch=batch)
            else:
                deleted_versions.append(_delete(project, item, batch, actor_label))
    for guard in entry_guards:
        guard['fingerprint'] = _entry_guard(project, payload['kind'], season, guard)
    batch.context = {
        '_harvest_ids': sorted(harvest_ids),
        '_harvest_guard': harvest_guard(project, harvest_ids),
        '_entry_changes': entry_changes, '_entry_guards': entry_guards,
        'kind': payload['kind'],
        'targets': targets,
        'name': items[0].area.name if len(items) == 1 else '',
        'count': len(items),
        'season': season.pk if season else None,
        'season_label': season.label if season else '',
        'version_ids': retired,
        '_superseded_setup_ids': replaced_setup,
        '_deleted_versions': deleted_versions,
        '_request_hash': _request_hash(token),
        **redo_context,
        **({'_graphic_layout': shown} if shown else {}),
        **_graphic_history_context(
            project, location_id, before_logical, after_logical=after_logical,
        ),
    }
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return batch


@transaction.atomic
def confirm_area_removal(
    project: Project, token: str, request_id: UUID, *, user_id: int, actor_label: str,
    graphic_layout: dict[str, Any] | None = None, graphic_history: bool = False,
) -> dict[str, Any]:
    """Recheck and remove every previewed area atomically, or replay its receipt."""
    _read_token(token, project, user_id)
    lock_crop_project(project.pk)
    _require_current_membership(project, user_id)
    previous = BatchOperation.objects.filter(request_id=request_id).first()
    if previous is not None:
        return _replayed(previous, project, user_id, token)
    checked = _check_area_removal(project, token, user_id, graphic_layout)
    return _receipt(_commit_area_removal(
        project, checked, token, request_id, user_id=user_id, actor_label=actor_label,
        allow_redo=graphic_history,
    ))


@transaction.atomic
def confirm_mixed_area_removal(project, requests, *, user_id, actor_label):
    """Check both kinds against the original scene before removing any target."""
    lock_crop_project(project.pk)
    _require_current_membership(project, user_id)
    ids = [request['request_id'] for request in requests]
    previous = {
        batch.request_id: batch for batch in BatchOperation.objects.filter(request_id__in=ids)
    }
    if previous:
        matches = [previous.get(request_id) for request_id in ids]
        if all(matches):
            batch_ids = [batch.pk for batch in matches]
            if all(batch.context.get(LINKED_BATCHES) == batch_ids for batch in matches):
                return {
                    'batch_id': batch_ids[-1],
                    'removals': [_replayed(batch, project, user_id, request['token'])
                                 for batch, request in zip(matches, requests, strict=True)],
                }
        raise GeometryChangeConflict(
            'geometry_request_changed', 'Removal request IDs do not match one group.',
        )

    preparations = [
        _check_area_removal(project, request['token'], user_id, request.get('graphic_layout'))
        for request in requests
    ]
    areas = [item.area for checked in preparations for item in checked.items]
    if ({checked.payload['kind'] for checked in preparations} != {'field', 'bed'}
            or len({checked.payload['season'] for checked in preparations}) != 1
            or len({measurement_location(area).pk for area in areas}) != 1):
        raise GeometryChangeConflict(
            'area_removal_invalid', 'Select parcels and beds at one site and use one season.',
        )
    fields = {area.pk for area in areas if isinstance(area, Field)}
    if any(isinstance(area, Bed) and area.field_id in fields for area in areas):
        raise GeometryChangeConflict(
            'area_removal_invalid', 'A removed parcel already contains its beds.',
        )

    batches = [
        _commit_area_removal(
            project, checked, request['token'], request['request_id'],
            user_id=user_id, actor_label=actor_label, allow_redo=True,
        )
        for checked, request in zip(preparations, requests, strict=True)
    ]
    receipt = link_batches(batches)
    return {'batch_id': receipt.pk, 'removals': [_receipt(batch) for batch in batches]}


def _entry_guard(
    project: Project, kind: AreaKind, season: Season | None, guard: dict[str, Any]
) -> str:
    if season is None:
        raise GeometryChangeConflict('geometry_preview_stale', 'The removal season is unavailable.')
    return removal_entries(
        project, kind, guard['area'], season, lock=True,
        extra_plan_ids=guard['plans'], extra_task_ids=guard['tasks'],
    ).fingerprint(eligibility=False)


AREA_REMOVAL_REDO = '_area_removal_redo'


def _lock_removal_history(project: Project) -> None:
    try:
        lock_crop_project(project.pk)
    except GeneralCropIdentityConflict as exc:
        raise GeometryChangeConflict(
            'geometry_undo_busy', 'Another project edit is in progress. Try again.',
        ) from exc


def _restored_removal_state(item: RemovalItem, *, checked_scene: bool) -> tuple:
    if not checked_scene:
        return item.outcome, item.fingerprint
    # A checked resize can replay the same geometry with new timestamps and version IDs.
    # The logical scene guards that geometry. Keep exact checks on the removal and its records.
    area = _serialize_instance(item.area)
    area.pop('updated_at', None)
    retirement = item.retirement
    return (
        item.outcome, area, item.descendants, item.entries.fingerprint(),
        retirement.effective_from if retirement else None,
        retirement.interval_end if retirement else None,
        [(plan.pk, plan.updated_at) for plan in retirement.plans] if retirement else [],
    )


def _restored_area_removal(project, context):
    kind, ids, season_id, resolution = (
        context['kind'], context['ids'], context['season'], context['resolution'],
    )
    season = project_season(project, season_id) if season_id is not None else None
    if season_id is not None and season is None:
        raise GeometryChangeConflict('geometry_undo_changed', 'The removal season is unavailable.')
    items, conflicts = _build(project, kind, ids, season, lock=True, resolution=resolution)
    if conflicts:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'Removal dependencies changed.', conflicts=conflicts,
        )
    fields = set(ids) if kind == 'field' else set()
    beds = set(ids) if kind == 'bed' else set()
    for area in items:
        child_fields, child_beds = _subtree(project, kind, area.area.pk)
        fields.update(field.pk for field in child_fields)
        beds.update(bed.pk for bed in child_beds)
    if 'geometry_guard' not in context:
        # Existing linked undo receipts use the original fingerprint representation.
        old_layouts = [
            list(model.objects.filter(pk__in=target_ids).order_by('pk').values_list(
                'pk', 'x', 'y', 'updated_at',
            ))
            for model, target_ids in ((FieldLayout, fields), (BedLayout, beds))
        ]
        fingerprint = digest([(item.outcome, item.fingerprint) for item in items] + old_layouts)
        return CheckedAreaRemoval(context, items, season, None), fingerprint
    checked_scene = context.get('before_logical') is not None
    revisions = () if checked_scene else ('updated_at',)
    layouts = [
        list(FieldLayout.objects.filter(project=project, field_id__in=fields).order_by('field_id')
             .values_list('field_id', 'x', 'y', 'scale', *revisions)),
        list(BedLayout.objects.filter(project=project, bed_id__in=beds).order_by('bed_id')
             .values_list('bed_id', 'x', 'y', 'scale', 'runs_across_parcel', *revisions)),
    ]
    fingerprint = digest([
        [_restored_removal_state(item, checked_scene=checked_scene) for item in items], layouts,
    ])
    return CheckedAreaRemoval(context, items, season, None), fingerprint


def _record_restored_removal(
    project: Project, revert: BatchOperation, context: dict[str, Any], before_logical: str | None,
) -> None:
    if '_redo_resolution' not in context:
        return
    location_id = context.get('location_id')
    continues_history = location_id is not None and before_logical == context.get('_after_logical')
    redo = {
        'kind': context['kind'], 'ids': [target['id'] for target in context['targets']],
        'season': context['season'], 'resolution': context['_redo_resolution'],
        'geometry_guard': True,
        'after_logical': context.get('_after_logical') if continues_history else None,
    }
    history = _graphic_history_context(
        project, location_id, before_logical,
        after_logical=context.get('_before_logical') if continues_history else None,
    )
    if history:
        if history.get('_after_logical') is None:
            for key in ('location_id', '_before_logical', '_after_logical',
                        '_after_history_revision'):
                revert.context.pop(key, None)
            return
        redo['location_id'] = location_id
        redo['before_logical'] = history['_after_logical']
        revert.context.update(history)
    try:
        checked, fingerprint = _restored_area_removal(project, redo)
    except GeometryChangeConflict:
        # Undo succeeded. Current dependencies would require a separate removal preview.
        return
    original_parents = context.get('_redo_parents')
    if original_parents is not None and _removal_parents(checked.items) != original_parents:
        return
    original_outcomes = [target['outcome'] for target in context['targets']]
    if [item.outcome for item in checked.items] != original_outcomes:
        return
    redo['fingerprint'] = fingerprint
    revert.context[AREA_REMOVAL_REDO] = redo


def undo_area_removal(project: Project, batch: BatchOperation, *, actor_label: str) -> int | None:
    """Restore deleted areas with their geometry and make retired ones available again."""
    from farm.history.restore import _MODEL_BY_ENTITY_TYPE, revert_batch_operation

    if batch.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This removal was already undone.')
    context = batch.context
    with transaction.atomic():
        _lock_removal_history(project)
        batch.refresh_from_db(fields=['reverted_at'])
        if batch.reverted_at is not None:
            raise GeometryChangeConflict('geometry_undo_done', 'This removal was already undone.')
        _, before_logical = _graphic_history_state(project, context.get('location_id'))
        after_logical = context.get('_after_logical')
        if after_logical is not None and before_logical != after_logical:
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'The Graphic layout changed since the removal.',
            )
        retired = _checked_retirements(project, batch)
        if context.get('_harvest_ids') and (harvest_guard(project, context['_harvest_ids'])
                                             != context['_harvest_guard']):
            raise GeometryChangeConflict('geometry_undo_changed', 'A harvest allocation changed.')
        guards = context.get('_entry_guards', [])
        if guards:
            season = Season.objects.filter(project=project, pk=context['season']).first()
            if season is None or any(
                _entry_guard(project, context['kind'], season, g) != g['fingerprint']
                for g in guards
            ):
                raise GeometryChangeConflict(
                    'geometry_undo_changed', 'Removal dependencies changed.'
                )
        Version.objects.filter(pk__in=context['version_ids']).delete()
        restore_superseded_setup(project, batch)
        deletions = batch.revisions.filter(action=EntityRevision.ACTION_DELETED).exclude(
            entity_type__in=[
                'planting_plan',
                'task',
                'harvest_allocation',
                'crop_loss',
                'note_attachment',
            ],
        )
        if deletions.exists():
            if any(_MODEL_BY_ENTITY_TYPE[label]._base_manager.filter(pk=pk).exists()
                   for label, pk in deletions.values_list('entity_type', 'object_id')):
                raise GeometryChangeConflict(
                    'geometry_undo_changed', 'A removed identity is in use.'
                )
            # Recreates the deleted rows with their IDs and layouts.
            revert = revert_batch_operation(
                project, batch, user_name=actor_label, revisions=deletions,
                restore_geometry=lambda: _restore_versions(
                    project, context.get('_deleted_versions', []),
                ),
            )
        else:
            revert = start_batch_operation(
                project=project, operation_type=BatchOperation.TYPE_REVERTED,
                context={'reverted_operation_type': batch.operation_type, **_public(context)},
                user_name=actor_label,
            )
            batch.reverted_at = timezone.now()
            batch.save(update_fields=['reverted_at'])
        # Retired areas keep their rows; their mirrors follow the restored timeline.
        with revision_batch(revert):
            restore_entries(context.get('_entry_changes', []), revert, actor_label)
            for kind, area in retired:
                changed = _sync_mirror_after(area, kind, actor_label=actor_label)
                _record(project, area, changed, actor_label=actor_label, batch=revert)
        revert.completed_at = timezone.now()
        _record_restored_removal(project, revert, context, before_logical)
        revert.save(update_fields=['completed_at', 'context'])
        return revert.pk if AREA_REMOVAL_REDO in revert.context else None


@transaction.atomic
def redo_area_removal(project, undo, *, user_id, actor_label):
    _lock_removal_history(project)
    _require_current_membership(project, user_id, admin=True)
    undo = BatchOperation.objects.select_for_update().get(pk=undo.pk, project=project)
    if undo.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This removal was already redone.')
    context = undo.context[AREA_REMOVAL_REDO]
    location_id = context.get('location_id')
    _, logical = _graphic_history_state(project, location_id)
    if location_id is not None and logical != context['before_logical']:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'The Graphic layout changed since Undo.',
        )
    checked, fingerprint = _restored_area_removal(project, context)
    if context['fingerprint'] != fingerprint:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'Removal dependencies or layouts changed.',
        )
    batch = _commit_area_removal(
        project, checked, f'redo:{undo.pk}', uuid4(), user_id=user_id, actor_label=actor_label,
        allow_redo=True, after_logical=context.get('after_logical'),
    )
    undo.reverted_at = timezone.now()
    undo.save(update_fields=['reverted_at'])
    return batch.pk


def _checked_retirements(project: Project, batch: BatchOperation) -> list[tuple[AreaKind, Model]]:
    """The retired areas, provided nothing changed or relies on the retirement since."""
    kind = batch.context['kind']
    target_ids = {
        target['id'] for target in batch.context['targets'] if target['outcome'] == OUTCOME_RETIRE
    }
    check_retirement_inverse(project, batch, kind, target_ids)
    areas = AREA_MODELS[kind].objects.filter(project=project, pk__in=target_ids)
    return [(kind, area) for area in areas]


def _restore_versions(project: Project, saved: list[str]) -> None:
    """Put back the dated geometry of restored areas, replacing reconciled stand-ins."""
    for payload in saved:
        rows = [item.object for item in serializers.deserialize('json', payload)]
        if not rows:
            continue
        restored = Q(location_id__in={row.location_id for row in rows if row.location_id}) | Q(
            field_id__in={row.field_id for row in rows if row.field_id},
        ) | Q(bed_id__in={row.bed_id for row in rows if row.bed_id})
        Version.objects.filter(project=project).filter(restored).delete()
        Version.objects.bulk_create(rows)
