"""Remove one or several growing areas of one kind in one checked step (#1637).

An unused area is deleted together with its (unused) descendants; a used one
is retired from the selected season through the same checks as a single
retirement (`geometry_changes`). The whole set is validated, then written in
one transaction and one batch: either every target is removed or none is.
Undo restores the deleted rows with their IDs, layouts and dated geometry and
makes the retired areas available again, while nothing later relies on them.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Literal, TypedDict
from uuid import UUID

from django.core import serializers, signing
from django.db import IntegrityError, transaction
from django.db.models import Model, Q
from django.utils import timezone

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
    EntityRevision,
    Field,
    Project,
    Season,
)
from farm.models import (
    GrowingAreaGeometryVersion as Version,
)
from farm.services.bed_layouts import preserve_relocated_bed_layouts
from farm.services.crop_inheritance import lock_crop_project
from farm.services.geometry_changes import (
    ACTION_RETIREMENT,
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
    keeps_location,
    proposed_base,
    restore_superseded_setup,
    suggest_change_season,
)
from farm.services.growing_area_geometry import AREA_MODELS, AreaKind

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
class RemovalItem:
    """One target and what removing it means."""

    kind: AreaKind
    area: Model
    outcome: str
    retirement: GeometryPreview | None = None
    descendants: dict[str, int] = field(default_factory=dict)
    conflicts: list[dict[str, Any]] = field(default_factory=list)
    fingerprint: str = ''

    def as_dict(self, plan_offset: int = 0) -> dict[str, Any]:
        """Serialize the target for the API."""
        return {
            'id': self.area.pk,
            'name': self.area.name,
            'outcome': self.outcome,
            'descendants': self.descendants,
            'effective_from': self.retirement.effective_from if self.retirement else None,
            'suggested_season': _season_summary(
                self.retirement.suggested_season if self.retirement else None,
            ),
            'affected_plans': affected_plan_summary(
                self.retirement.plans if self.retirement else [],
                offset=plan_offset, disambiguate=True,
            ),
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
    suggest: bool, task_offset: int = 0,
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
        task_dependency_offset=task_offset,
    )
    preview = _build_preview(project, request, lock=lock)
    if suggest:
        suggest_change_season(project, preview)
    return RemovalItem(
        kind=kind, area=area, outcome=OUTCOME_RETIRE, retirement=preview,
        descendants={'total': preview.descendant_count},
        conflicts=_tagged(preview.conflicts, area), fingerprint=preview.fingerprint,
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
    project: Project, kind: AreaKind, ids: list[int], season: Season | None, *, lock: bool,
    suggest: bool = False, dependency_page: DependencyPage | None = None,
) -> tuple[list[RemovalItem], list[dict[str, Any]]]:
    areas = _load_targets(project, kind, ids, lock=lock)
    items = [
        _item(
            project, kind, area, season, lock=lock, suggest=suggest,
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
    dependency_page: DependencyPage | None = None,
) -> dict[str, Any]:
    """Dry run: what removing the areas would do, and a token to confirm exactly that."""
    items, conflicts = _build(
        project, kind, ids, season, lock=False, suggest=True, dependency_page=dependency_page,
    )
    suggested = _common_suggestion(project, kind, ids, items, conflicts)
    token = signing.dumps(
        _token_payload(project, kind, items, season, user_id), salt=TOKEN_SALT, compress=True,
    ) if not conflicts else None
    return {
        'kind': kind,
        'season': season.pk if season else None,
        'season_label': season.label if season else '',
        'targets': [item.as_dict(_dependency_offset(dependency_page, item.area.pk, 'plans'))
                    for item in items],
        'conflicts': conflicts,
        'can_confirm': not conflicts,
        'suggested_season': _season_summary(suggested),
        'token': token,
    }


def _common_suggestion(
    project: Project, kind: AreaKind, ids: list[int], items: list[RemovalItem],
    conflicts: list[dict[str, Any]],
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
        _, later_conflicts = _build(project, kind, ids, candidate, lock=False)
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
    return {**_public(existing.context), 'batch_id': existing.pk}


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


def confirm_area_removal(
    project: Project, token: str, request_id: UUID, *, user_id: int, actor_label: str,
) -> dict[str, Any]:
    """Recheck and remove every previewed area atomically, or replay its receipt."""
    payload = _read_token(token, project, user_id)
    previous = BatchOperation.objects.filter(request_id=request_id).first()
    if previous is not None:
        return _replayed(previous, project, user_id, token)
    season = None
    if payload['season'] is not None:
        season = Season.objects.filter(project=project, pk=payload['season']).first()
        if season is None:
            raise GeometryChangeConflict(
                'geometry_preview_stale', 'The season changed since the preview.',
            )
    with transaction.atomic():
        lock_crop_project(project.pk)
        items, conflicts = _build(project, payload['kind'], payload['ids'], season, lock=True)
        if _token_payload(project, payload['kind'], items, season, user_id) != payload:
            raise GeometryChangeConflict(
                'geometry_preview_stale', 'The areas or their plans changed; check again.',
            )
        if conflicts:
            raise GeometryChangeConflict(
                'geometry_change_blocked', 'The removal conflicts with existing records.',
                conflicts=conflicts,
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
        with revision_batch(batch):
            for item in items:
                if item.outcome == OUTCOME_RETIRE:
                    retired += [version.pk for version in _retire(item.retirement)]
                    replaced_setup += [
                        setup.pk for setup in item.retirement.replaced_setup.values()
                    ]
                    changed = _sync_mirror_after(item.area, item.kind, actor_label=actor_label)
                    _record(project, item.area, changed, actor_label=actor_label, batch=batch)
                else:
                    deleted_versions.append(_delete(project, item, batch, actor_label))
        batch.context = {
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
        }
        batch.completed_at = timezone.now()
        batch.save(update_fields=['context', 'completed_at'])
    # The receipt names its batch, so the client can offer the checked Undo.
    return {**_public(batch.context), 'batch_id': batch.pk}


def undo_area_removal(project: Project, batch: BatchOperation, *, actor_label: str) -> None:
    """Restore deleted areas with their geometry and make retired ones available again."""
    from farm.history.restore import revert_batch_operation

    if batch.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This removal was already undone.')
    context = batch.context
    with transaction.atomic():
        lock_crop_project(project.pk)
        batch.refresh_from_db(fields=['reverted_at'])
        if batch.reverted_at is not None:
            raise GeometryChangeConflict('geometry_undo_done', 'This removal was already undone.')
        retired = _checked_retirements(project, batch)
        Version.objects.filter(pk__in=context['version_ids']).delete()
        restore_superseded_setup(project, batch)
        deletions = batch.revisions.filter(action=EntityRevision.ACTION_DELETED)
        if deletions.exists():
            # Recreates the deleted rows with their IDs and layouts.
            revert = revert_batch_operation(
                project, batch, user_name=actor_label, revisions=deletions,
            )
            _restore_versions(project, context.get('_deleted_versions', []))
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
            for kind, area in retired:
                changed = _sync_mirror_after(area, kind, actor_label=actor_label)
                _record(project, area, changed, actor_label=actor_label, batch=revert)
        revert.completed_at = timezone.now()
        revert.save(update_fields=['completed_at'])


def _checked_retirements(project: Project, batch: BatchOperation) -> list[tuple[AreaKind, Model]]:
    """The retired areas, provided nothing changed or relies on the retirement since."""
    ids = batch.context['version_ids']
    retired = list(Version.objects.select_for_update().filter(project=project, pk__in=ids))
    if len(retired) != len(ids) or any(version.revision != 1 for version in retired):
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A retirement changed after this action.',
        )
    later = Version.objects.filter(project=project, created_at__gt=batch.created_at).filter(
        Q(location_id__in=[v.location_id for v in retired if v.location_id])
        | Q(field_id__in=[v.field_id for v in retired if v.field_id])
        | Q(bed_id__in=[v.bed_id for v in retired if v.bed_id]),
    ).exclude(pk__in=ids)
    if later.exists():
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A later geometry change relies on this retirement.',
        )
    kind = batch.context['kind']
    target_ids = {
        target['id'] for target in batch.context['targets'] if target['outcome'] == OUTCOME_RETIRE
    }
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
