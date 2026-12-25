"""Detect the untouched, automatically created location an import may replace (#2639).

Every new project gets one location named after it (``initial_location_name``). When a
growing-area file brings its own locations, that location would stay behind empty. It is
offered for replacement only when nothing indicates that the grower ever used it. Whenever
the evidence is incomplete the answer is "not replaceable".
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from django.db.models.deletion import Collector, ProtectedError, RestrictedError
from django.utils.dateparse import parse_datetime

from farm.history.project_restore import CHECKPOINT_KEY
from farm.models import BatchOperation, EntityRevision, Location
from farm.services.geometry_changes import area_removal_preserves_records
from farm.services.growing_area_geometry import removable_with_area

if TYPE_CHECKING:
    from .limits import ResolvedArea
    from .resolution import TargetIndex

# Saving the row again after creation moves ``updated_at`` away from ``created_at``;
# this absorbs only the gap between the two timestamps of the creating save.
_CREATION_SAVE_TOLERANCE = timedelta(seconds=5)
_NOT_CONTENT_FIELDS = frozenset({'id', 'name', 'project', 'created_at', 'updated_at'})
_GROWING_AREA_IMPORT_SOURCE = 'growing_area_import'


def _has_creation_content(location: Location) -> bool:
    """Whether any stored value differs from what a new location starts with (name excluded)."""
    return any(
        getattr(location, field.attname) != field.get_default()
        for field in Location._meta.concrete_fields
        if field.name not in _NOT_CONTENT_FIELDS
    )


def _snapshot_was_edited(snapshot: Any) -> bool:
    """Whether a deletion snapshot's timestamps already show a save after creation."""
    if not isinstance(snapshot, dict):
        return False
    created_raw = snapshot.get('created_at')
    updated_raw = snapshot.get('updated_at')
    if not isinstance(created_raw, str) or not isinstance(updated_raw, str):
        return False
    created_at = parse_datetime(created_raw)
    updated_at = parse_datetime(updated_raw)
    if created_at is None or updated_at is None:
        return True
    return updated_at - created_at > _CREATION_SAVE_TOLERANCE


def _is_growing_area_import_batch(batch: BatchOperation | None, project_id: int) -> bool:
    """Whether a batch is a growing-area import in the given project."""
    return (
        batch is not None
        and batch.project_id == project_id
        and batch.operation_type == BatchOperation.TYPE_CROP_IMPORT
        and (batch.context or {}).get('source') == _GROWING_AREA_IMPORT_SOURCE
    )


def _is_unreverted_import_revert_batch(batch: BatchOperation | None, project_id: int) -> bool:
    """Whether a batch is an unreverted undo of a growing-area import in the given project."""
    context = batch.context or {} if batch is not None else {}
    return (
        batch is not None
        and batch.project_id == project_id
        and batch.operation_type == BatchOperation.TYPE_REVERTED
        and batch.reverted_at is None
        and context.get('reverted_operation_type') == BatchOperation.TYPE_CROP_IMPORT
        and context.get('source') == _GROWING_AREA_IMPORT_SOURCE
    )


def _timestamp_matches_creation_or_restore(
    location: Location, latest_restore_at: datetime | None,
) -> bool:
    """Whether ``updated_at`` still aligns with creation or the verified restore."""
    if location.updated_at - location.created_at <= _CREATION_SAVE_TOLERANCE:
        return True
    return (
        latest_restore_at is not None
        and abs(location.updated_at - latest_restore_at) <= _CREATION_SAVE_TOLERANCE
    )


def _classify_non_creation_revisions(
    revisions: list[EntityRevision], project_id: int,
) -> tuple[dict[int, BatchOperation], list[EntityRevision], list[EntityRevision]] | None:
    """Return reverted imports, unreverted import deletions and revert revisions, or None."""
    reverted_import_batches: dict[int, BatchOperation] = {}
    unreverted_import_deletions: list[EntityRevision] = []
    revert_revisions: list[EntityRevision] = []
    for rev in revisions:
        batch = rev.batch_operation
        if batch is None:
            return None
        if rev.action == EntityRevision.ACTION_DELETED:
            if (
                not _is_growing_area_import_batch(batch, project_id)
                or _snapshot_was_edited(rev.snapshot)
            ):
                return None
            if batch.reverted_at is not None:
                reverted_import_batches[batch.pk] = batch
            else:
                unreverted_import_deletions.append(rev)
        elif rev.action == EntityRevision.ACTION_RESTORED:
            if not _is_unreverted_import_revert_batch(batch, project_id):
                return None
            reverted_id = (batch.context or {}).get('reverted_batch_id')
            valid_target = (
                reverted_id in reverted_import_batches
                if reverted_id is not None
                else bool(reverted_import_batches)
            )
            if not valid_target:
                return None
            revert_revisions.append(rev)
        else:
            return None
    return reverted_import_batches, unreverted_import_deletions, revert_revisions


def _has_reverted_import_revert(project_id: int) -> bool:
    """Any revert-of-revert (redo) makes the history ambiguous."""
    return BatchOperation.objects.filter(
        project_id=project_id,
        operation_type=BatchOperation.TYPE_REVERTED,
        reverted_at__isnull=False,
        context__reverted_operation_type=BatchOperation.TYPE_CROP_IMPORT,
        context__source=_GROWING_AREA_IMPORT_SOURCE,
    ).exists()


def _verified_restore_time(
    location_pk: int,
    reverted_import_batches: dict[int, BatchOperation],
    unreverted_import_deletions: list[EntityRevision],
    revert_revisions: list[EntityRevision],
    project_restores: list[EntityRevision],
) -> datetime | None:
    """Return the verified restore timestamp if history unambiguously undid the import."""
    if not unreverted_import_deletions:
        if (
            not reverted_import_batches
            or project_restores
            or len(revert_revisions) > len(reverted_import_batches)
        ):
            return None
        return max(b.reverted_at for b in reverted_import_batches.values())

    if len(unreverted_import_deletions) != 1 or len(project_restores) != 1:
        return None
    (unreverted_rev,) = unreverted_import_deletions
    (restore_checkpoint,) = project_restores
    if restore_checkpoint.pk <= unreverted_rev.pk:
        return None
    if (
        reverted_import_batches
        and max(b.reverted_at for b in reverted_import_batches.values())
        > unreverted_rev.created_at
    ):
        return None
    checkpoint = (restore_checkpoint.snapshot or {}).get(CHECKPOINT_KEY)
    locations = checkpoint.get('location') if isinstance(checkpoint, dict) else None
    if not isinstance(locations, dict) or str(location_pk) not in locations:
        return None
    return restore_checkpoint.created_at


def _edited_since_creation(location: Location) -> bool:
    """Whether history or timestamps show an edit beyond an undone replacing import (#2712)."""
    revisions = list(
        EntityRevision.objects.filter(
            project_id=location.project_id, entity_type='location', object_id=location.pk,
        )
        .exclude(action=EntityRevision.ACTION_CREATED)
        .select_related('batch_operation')
        .order_by('created_at', 'id')
    )
    if not revisions:
        return location.updated_at - location.created_at > _CREATION_SAVE_TOLERANCE

    classified = _classify_non_creation_revisions(revisions, location.project_id)
    if classified is None or _has_reverted_import_revert(location.project_id):
        return True
    reverted_import_batches, unreverted_import_deletions, revert_revisions = classified

    project_restores = list(
        EntityRevision.objects.filter(
            project_id=location.project_id,
            entity_type='project',
            action=EntityRevision.ACTION_RESTORED,
            batch_operation__isnull=True,
            id__gt=revisions[0].pk,
        ).order_by('id')
    )
    latest_restore_at = _verified_restore_time(
        location.pk,
        reverted_import_batches,
        unreverted_import_deletions,
        revert_revisions,
        project_restores,
    )
    if latest_restore_at is None:
        return True
    return not _timestamp_matches_creation_or_restore(location, latest_restore_at)


def _removal_takes_only_the_location(location: Location) -> bool:
    """Whether deleting the location cascades to nothing but its own setup records."""
    collector = Collector(using='default')
    try:
        collector.collect([location])
    except (ProtectedError, RestrictedError):
        return False
    if collector.field_updates:
        return False
    dependents = [*collector.data.items(), *((qs.model, qs) for qs in collector.fast_deletes)]
    for model, objects in dependents:
        rows = list(objects)
        if model is not Location and rows and not removable_with_area(
            model, rows, location.project_id,
        ):
            return False
    return True


def _referenced_by_file(location: Location, items: list[ResolvedArea]) -> bool:
    """Whether a file entry matches, fills or names the location, so it is not replaced."""
    for item in items:
        area_type = item.parsed.area_type
        if area_type == 'location' and item.matched_target_id == location.pk:
            return True
        if area_type == 'field' and item.parent_target_id == location.pk:
            return True
        if location.name in (item.resolved_location_name, item.parsed.location_name):
            return True
    return False


def find_replaceable_default_location(
    target: TargetIndex, items: list[ResolvedArea],
) -> Location | None:
    """Return the untouched default location an applicable import would leave empty."""
    if len(target.locations_by_id) != 1 or target.fields_by_id or target.beds_by_id:
        return None
    if target.field_layouts or target.bed_layouts:
        return None
    if not any(item.status == 'create' and item.parsed.area_type == 'location' for item in items):
        return None
    if any(item.status in ('conflict', 'error') for item in items):
        return None
    (location,) = target.locations_by_id.values()
    if _referenced_by_file(location, items) or _has_creation_content(location):
        return None
    if _edited_since_creation(location):
        return None
    in_use = area_removal_preserves_records(
        target.project, 'location', location.pk, season=target.season,
    )
    if in_use:
        return None
    return location if _removal_takes_only_the_location(location) else None
