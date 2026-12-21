"""Server-owned import groups and a guarded, atomic inverse of their own writes."""

import json
from collections.abc import Callable, Collection
from copy import deepcopy
from datetime import timedelta
from typing import Any
from uuid import UUID

from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.db.models import QuerySet
from django.db.models.deletion import Collector, ProtectedError, RestrictedError
from django.utils import timezone

from farm.models import BatchOperation, Crop, EntityRevision, Project, format_crop_display_name
from farm.models.crops import crop_field_attname
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    GENERAL_CROP_ROW_Q,
    GeneralCropIdentityConflict,
    lock_crop_project,
)
from farm.services.growing_area_geometry import removable_with_area
from farm.services.timing_windows import load_timing_window_index
from farm.services.usage_capture import observe_entity_revision

from .actors import history_origin, verified_revision_account
from .project_restore import (
    PROJECT_STATE_MODELS,
    ProjectRestoreConflict,
    ProjectState,
    _validated_rows,
    apply_project_state,
    capture_project_state,
    record_project_checkpoint,
)
from .records import (
    _canonical_entity_type,
    _diff_changed_fields,
    _entity_display_name,
    current_revision_batch,
    internal_project_versions,
    record_entity_revisions_bulk,
    revision_batch,
    start_batch_operation,
)
from .restore import _validate_restored_general_identities, _with_legacy_snapshot_fields

_MODELS = dict((label, model) for model, label in PROJECT_STATE_MODELS)
_INTERNAL = "_import_changes"
_REQUEST_FINGERPRINT = "_request_fingerprint"
_RESPONSE = "_request_response"
_PLANNED_PAIRS = "_planned_companion_pairs"
# Crop image keys whose change on a general crop can change what its varieties
# inherit: the inherited fields, the colour and timing windows (all kinds are
# inherited), and what makes the row the species' general crop.
_INHERITANCE_KEYS = frozenset(
    {crop_field_attname(field) for field in CROP_INHERITABLE_FIELDS}
    | {
        "crop_species_id", "variety", "variety_normalized", "deleted_at",
        "display_color", "timing_windows",
    }
)


def current_import_pair_plan() -> dict | None:
    """Server-owned companion plan for the import currently holding the lock."""
    batch = current_revision_batch()
    if batch is None or batch.operation_type != BatchOperation.TYPE_CROP_IMPORT:
        return None
    return batch.context.setdefault(_PLANNED_PAIRS, {})


class ImportOperationConflict(Exception):
    """An import group does not belong to this actor/project or is already closed."""

    def __init__(self, message: str, *, code: str = "crop_import_operation_unavailable") -> None:
        super().__init__(message)
        self.code = code


class ImportUndoNeedsConfirmation(ImportOperationConflict):
    """The undo changes inherited values of crops outside the group nobody confirmed (#2904)."""

    def __init__(self, preview: dict[str, Any]) -> None:
        super().__init__(
            "undo changes inherited values of other crops",
            code="crop_import_undo_unconfirmed",
        )
        self.preview = preview


def _content(snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
    return (
        None
        if snapshot is None
        else {
            key: value for key, value in snapshot.items() if key not in {"updated_at", "created_at"}
        }
    )


def _season_snapshot_label(snapshot: dict[str, Any]) -> str:
    custom = (snapshot.get("custom_label") or "").strip()
    if custom:
        return custom
    start_raw = str(snapshot.get("start_date") or "")
    end_raw = str(snapshot.get("end_date") or "")
    if len(start_raw) >= 4 and len(end_raw) >= 4:
        start_y, end_y = start_raw[:4], end_raw[:4]
        return start_y if start_y == end_y else f"{start_y[-2:]}/{end_y[-2:]}"
    return start_raw or ""


def _snapshot_display_name(
    label: str,
    model: type,
    snapshot: dict[str, Any],
    after: ProjectState,
    before: ProjectState,
) -> str:
    if label == "season":
        return _season_snapshot_label(snapshot)
    if label == "planting_plan":
        crop_id = snapshot.get("crop_id")
        crop_row = (
            after.get("crop", {}).get(str(crop_id)) or before.get("crop", {}).get(str(crop_id))
            if crop_id is not None else None
        )
        crop_label = (
            format_crop_display_name(crop_row.get("name"), crop_row.get("variety"))
            if crop_row else None
        )
        area_label = None
        area_pairs = (("bed_id", "bed"), ("parcel_id", "field"), ("site_id", "location"))
        for area_key, state_key in area_pairs:
            area_id = snapshot.get(area_key)
            if area_id is not None:
                area_row = (
                    after.get(state_key, {}).get(str(area_id))
                    or before.get(state_key, {}).get(str(area_id))
                )
                if area_row and area_row.get("name"):
                    area_label = str(area_row["name"])
                    break
        return " / ".join(part for part in (crop_label, area_label) if part)
    if label in {
        "location", "field", "bed", "bed_layout", "field_layout",
        "growing_area_geometry_version", "parcel_rotation_group", "parcel_rotation_member",
    }:
        return str(snapshot.get("name") or "")
    instance = model(
        **{
            key: value
            for key, value in snapshot.items()
            if key in {field.attname for field in model._meta.concrete_fields}
        }
    )
    return _entity_display_name(instance)


def _flush_pending_revisions(
    project: Project, batch: BatchOperation, pending: list[EntityRevision],
) -> None:
    if not pending:
        return
    with verified_revision_account(project.pk, batch) as actor_id:
        for rev in pending:
            rev.actor_account_id = actor_id
        created = EntityRevision.objects.bulk_create(pending, batch_size=500)
    for rev in created:
        observe_entity_revision(rev, measure_usage=True)


def _record_changes(
    project: Project,
    before: ProjectState,
    after: ProjectState,
    batch: BatchOperation,
) -> None:
    changes = batch.context.setdefault(_INTERNAL, {})
    existing = {
        (_canonical_entity_type(label), pk)
        for label, pk in batch.revisions.values_list("entity_type", "object_id")
    }
    pending_revisions: list[EntityRevision] = []
    for model, label in PROJECT_STATE_MODELS:
        for pk in before[label].keys() | after[label].keys():
            old, new = before[label].get(pk), after[label].get(pk)
            previous = changes.get(label, {}).get(pk)
            if previous is not None and old != new:
                if not _matches_after_image(model, previous["after"], old):
                    previous["interleaved_edit"] = True
                previous["after"] = new
            if _content(old) == _content(new):
                continue
            if previous is None:
                changes.setdefault(label, {})[pk] = {"before": old, "after": new}
            if (label, int(pk)) in existing:
                continue
            snapshot = new or old
            action = (
                EntityRevision.ACTION_CREATED if old is None
                else EntityRevision.ACTION_DELETED if new is None
                else EntityRevision.ACTION_UPDATED
            )
            pending_revisions.append(
                EntityRevision(
                    project=project,
                    entity_type=label,
                    object_id=int(pk),
                    action=action,
                    snapshot=snapshot,
                    display_name=_snapshot_display_name(label, model, snapshot, after, before),
                    changed_fields=[
                        key for key in snapshot
                        if old is None or new is None or old.get(key) != new.get(key)
                    ],
                    batch_operation=batch,
                    user_name=batch.user_name,
                )
            )
    _flush_pending_revisions(project, batch, pending_revisions)


def _create_import_batch(
    project: Project,
    identifier: UUID,
    actor_id: int | None,
    actor_label: str,
    context: dict[str, Any] | None = None,
) -> BatchOperation:
    try:
        with transaction.atomic():
            return start_batch_operation(
                project=project,
                operation_type=BatchOperation.TYPE_CROP_IMPORT,
                context=dict(context or {}),
                user_name=actor_label,
                request_id=identifier,
                initiated_by_id=actor_id,
            )
    except IntegrityError as exc:
        raise ImportOperationConflict("import identifier is already in use") from exc


def _existing_import_response(
    batch: BatchOperation, project: Project, actor_id: int | None, request_fingerprint: str | None,
) -> dict[str, Any] | None:
    if (
        batch.project_id != project.pk
        or batch.initiated_by_id != actor_id
        or batch.operation_type != BatchOperation.TYPE_CROP_IMPORT
        or batch.reverted_at is not None
        or batch.created_at < timezone.now() - timedelta(days=1)
        or batch.context.get(_REQUEST_FINGERPRINT) != request_fingerprint
    ):
        raise ImportOperationConflict("import operation is unavailable")
    if batch.completed_at is None:
        return None
    if request_fingerprint is None or _RESPONSE not in batch.context:
        raise ImportOperationConflict("import operation is unavailable")
    return batch.context[_RESPONSE]


def _apply_custom_import_context(batch: BatchOperation, summary: dict[str, Any]) -> bool:
    source = summary.get("source")
    if source == "growing_area_import":
        batch.context["source"] = source
        batch.context["created_count"] = summary.get("created_count", 0)
        batch.context["updated_count"] = 0
        batch.context["skipped_count"] = summary.get("skipped_count", 0)
        for key in ("location_count", "field_count", "bed_count", "season_label"):
            if summary.get(key) is not None:
                batch.context[key] = summary[key]
        return True
    if source == "planting_plan_import":
        batch.context["source"] = source
        batch.context["created_count"] = summary.get("created_count", 0)
        batch.context["updated_count"] = 0
        batch.context["skipped_count"] = summary.get("skipped_count", 0)
        for key in ("season_count", "duplicate_count", "history_count", "season_labels"):
            if summary.get(key) is not None:
                batch.context[key] = summary[key]
        return True
    if source == "library_species_review":
        # Crops moved to or kept on a crop species after a library change (#2762).
        batch.context["source"] = source
        for key in (
            "created_count", "updated_count", "applied_count", "kept_count",
            "moved_variety_count",
        ):
            batch.context[key] = summary.get(key, 0)
        return True
    if source == "planting_plan_update":
        # One plan changed through an API token or MCP connection (#2695).
        batch.context["source"] = source
        batch.context["created_count"] = 0
        batch.context["updated_count"] = summary.get("updated_count", 0)
        return True
    return False


def _record_import_request(
    project: Project, batch: BatchOperation, run: Callable[[], dict[str, Any]], *, keep_empty: bool,
) -> dict[str, Any]:
    before = capture_project_state(project, lock=True)
    with revision_batch(batch):
        record_project_checkpoint(
            project, before, batch_operation=batch, action=EntityRevision.ACTION_UPDATED,
            attribute_actor=False,
        )
        summary = run()
        after = capture_project_state(project)
        _record_changes(project, before, after, batch)
        if keep_empty or batch.context[_INTERNAL]:
            record_project_checkpoint(project, after, batch_operation=batch)
        else:
            # Keep a replayable receipt for a no-op without showing an empty history group.
            batch.revisions.filter(entity_type="project").delete()
    if _apply_custom_import_context(batch, summary):
        return summary
    statuses = batch.context.setdefault("_crop_statuses", {})
    for receipt in summary.get("results", []):
        if receipt["status"] in ("created", "updated"):
            key = str(receipt["crop_id"])
            if statuses.get(key) != "created":
                statuses[key] = receipt["status"]
    batch.context["created_count"] = sum(status == "created" for status in statuses.values())
    batch.context["updated_count"] = sum(status == "updated" for status in statuses.values())
    batch.context["skipped_count"] = batch.context.get("skipped_count", 0) + summary.get(
        "skipped_count", 0
    )
    return summary


def execute_import_request(
    project: Project,
    *,
    request_id: Any,
    actor_id: int | None,
    actor_label: str,
    phase: str | None,
    run: Callable[[], dict[str, Any]],
    request_fingerprint: str | None = None,
    context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """One logical client UUID groups all HTTP batches without timestamp heuristics.

    ``context`` seeds the context of a new import group, for example the
    connection ``origin`` of an API token or MCP request (#2695). ``actor_id``
    is ``None`` for a change nobody in the project made, such as a crop
    library swap applied automatically (#2762).
    """
    if request_id is None:
        return run()
    try:
        identifier = UUID(str(request_id))
    except (ValueError, TypeError, AttributeError) as exc:
        raise ImportOperationConflict("invalid import identifier") from exc
    with transaction.atomic():
        lock_crop_project(project.pk)
        batch = BatchOperation.objects.select_for_update().filter(request_id=identifier).first()
        if batch is None:
            if phase not in (None, "crops", "finalize"):
                raise ImportOperationConflict("unknown import operation")
            batch = _create_import_batch(project, identifier, actor_id, actor_label, context)
            if request_fingerprint is not None:
                batch.context[_REQUEST_FINGERPRINT] = request_fingerprint
        else:
            existing = _existing_import_response(batch, project, actor_id, request_fingerprint)
            if existing is not None:
                return existing
        summary = _record_import_request(
            project, batch, run, keep_empty=request_fingerprint is None,
        )
        if phase in (None, "finalize"):
            batch.context.pop(_PLANNED_PAIRS, None)
            batch.completed_at = timezone.now()
            if request_fingerprint is not None:
                batch.context[_RESPONSE] = summary
        batch.save()
        return summary


def import_batch_changes(batch: BatchOperation, label: str) -> dict[str, dict[str, Any]]:
    """The ``{pk: {"before", "after"}}`` row images an import group recorded for ``label``."""
    changes = batch.context.get(_INTERNAL)
    return dict(changes.get(label, {})) if isinstance(changes, dict) else {}


def crops_beside_import(
    batch: BatchOperation, *, inheriting_only: bool = False,
) -> QuerySet[Crop]:
    """Active crops outside an import group on a crop species its crop rows had or have.

    Crops inherit by crop species, so undoing the group can give such a crop
    other inherited values: a variety a member added after the group on a
    species the group moved a general crop to, for example. The undo itself
    only looks at the group's own rows. ``inheriting_only`` narrows this to
    varieties on a species whose general crop the group created, deleted or
    changed in a way its varieties inherit (see ``_INHERITANCE_KEYS``), the
    crops whose inherited values the undo can actually change.
    """
    rows = import_batch_changes(batch, "crop")
    species_ids = {
        image.get("crop_species_id")
        for row in rows.values()
        if not inheriting_only or _changes_inheritance(row)
        for image in (row.get("before"), row.get("after"))
        if image and not (inheriting_only and (image.get("variety") or "").strip())
    }
    species_ids.discard(None)
    crops = (
        Crop.objects
        .filter(project_id=batch.project_id, crop_species_id__in=species_ids)
        .exclude(pk__in=[int(pk) for pk in rows])
    )
    return crops.exclude(GENERAL_CROP_ROW_Q) if inheriting_only else crops


def _changes_inheritance(change: dict[str, Any]) -> bool:
    """Whether a recorded crop change can change what varieties inherit from the row."""
    before, after = change.get("before"), change.get("after")
    if before is None or after is None:
        return True
    before = _with_legacy_snapshot_fields(Crop, dict(before))
    after = _with_legacy_snapshot_fields(Crop, dict(after))
    return any(before.get(key) != after.get(key) for key in _INHERITANCE_KEYS)


def _inherited_value_warnings(batch: BatchOperation) -> list[dict[str, Any]]:
    """Varieties added or edited since the group whose inherited values the undo can change.

    A variety that was there before the group and is unchanged since gets
    back what it inherited before the group, which is what the undo promises.
    Any edit of a variety since the group start counts, even one of its own
    notes, because the row's ``updated_at`` is the only trace of it. One query,
    whatever the number of crops.
    """
    crops = (
        crops_beside_import(batch, inheriting_only=True)
        .filter(updated_at__gte=batch.created_at)
        .order_by("name", "variety", "pk")
        .values_list("pk", "name", "variety")
    )
    return [
        {
            "code": "inherited_values",
            "object_type": "crop",
            "object_id": pk,
            "object_display_name": format_crop_display_name(name, variety) or "",
        }
        for pk, name, variety in crops
    ]


def _counted_labels_for_batch(batch: BatchOperation) -> set[str]:
    source = batch.context.get("source")
    if source == "growing_area_import":
        return {"location", "field", "bed"}
    if source in ("planting_plan_import", "planting_plan_update"):
        return {"planting_plan"}
    return {"crop"}


def _attach_source_undo_counts(
    batch: BatchOperation, result: dict[str, Any], changes: dict[str, Any],
) -> None:
    if batch.context.get("source") == "planting_plan_import":
        result["season_count"] = sum(
            1 for change in changes.get("season", {}).values() if change["before"] is None
        )


def import_undo_preview(project: Project, batch: BatchOperation) -> dict[str, Any]:
    """Return user-facing counts, conflicts and warnings; execution recomputes them under locks.

    A conflict blocks the undo. A warning names a crop outside the group the
    undo changes as well; the undo runs only once each of them is confirmed.
    """
    changes = batch.context.get(_INTERNAL)
    if batch.operation_type != BatchOperation.TYPE_CROP_IMPORT or not isinstance(changes, dict):
        raise ImportOperationConflict("not an import group")
    if batch.reverted_at is not None:
        raise ImportOperationConflict("already undone", code="crop_import_already_undone")
    current = capture_project_state(project)
    conflicts = []
    deleting: set[tuple[type, int]] = set()
    created = updated = 0
    counted_labels = _counted_labels_for_batch(batch)
    for label, rows in changes.items():
        if label not in _MODELS:
            raise ImportOperationConflict("incompatible import history")
        for pk, change in rows.items():
            is_created = change["before"] is None
            if label in counted_labels:
                created += int(is_created)
                updated += int(not is_created)
            if change.get("interleaved_edit") or not _matches_after_image(
                _MODELS[label], change["after"], current[label].get(pk),
            ):
                conflicts.append({"code": "later_edit", "object_type": label, "object_id": int(pk)})
            if is_created:
                deleting.add((_MODELS[label], int(pk)))
    reverting = {(_MODELS[label], int(pk)) for label, rows in changes.items() for pk in rows}
    conflicts.extend(_dependency_conflicts(project, deleting, reverting))
    if not conflicts and not _inverse_is_compatible(project, current, changes):
        conflicts.append(
            {"code": "unavailable_state", "object_type": "crop_import", "object_id": batch.pk}
        )
    conflicts = _named_conflicts(conflicts, current, changes)
    result: dict[str, Any] = {
        "created_count": created, "updated_count": updated, "conflicts": conflicts,
        "warnings": _inherited_value_warnings(batch),
    }
    _attach_source_undo_counts(batch, result, changes)
    return result


def _matches_after_image(
    model: type, recorded: dict[str, Any] | None, current: dict[str, Any] | None,
) -> bool:
    if recorded is not None and model is Crop:
        recorded = _with_legacy_snapshot_fields(model, recorded)
    return recorded == current


def _inverse_is_compatible(
    project: Project, current: ProjectState, changes: dict[str, Any]
) -> bool:
    try:
        target = _validated_rows(project, _inverse_state(current, changes))
        _validate_restored_general_identities(
            {int(pk): row for pk, row in current["crop"].items()},
            {pk: row for pk, row in target[Crop].items() if row.get("deleted_at") is None},
        )
        return True
    except (ProjectRestoreConflict, GeneralCropIdentityConflict, KeyError, ValueError, TypeError):
        return False


def _inverse_state(current: ProjectState, changes: dict[str, Any]) -> ProjectState:
    target = deepcopy(current)
    for label, rows in changes.items():
        for pk, change in rows.items():
            if change["before"] is None:
                target[label].pop(pk, None)
            else:
                target[label][pk] = change["before"]
    return target


def _named_conflicts(
    conflicts: list[dict[str, Any]], current: ProjectState, changes: dict[str, Any]
) -> list[dict[str, Any]]:
    unique = {}
    for conflict in conflicts:
        label, pk = conflict["object_type"], str(conflict["object_id"])
        snapshot = (
            current.get(label, {}).get(pk) or changes.get(label, {}).get(pk, {}).get("after") or {}
        )
        if label == "season":
            name = _season_snapshot_label(snapshot)
        else:
            name = snapshot.get("name") or snapshot.get("title") or ""
            if name and snapshot.get("variety"):
                name = f"{name} ({snapshot['variety']})"
        unique[(conflict["code"], label, pk)] = {**conflict, "object_display_name": name}
    return list(unique.values())


def _dependency_conflicts(
    project: Project,
    deleting: set[tuple[type, int]],
    reverting: set[tuple[type, int]],
) -> list[dict[str, Any]]:
    conflicts = []
    for model, pk in deleting:
        label = next(label for label, candidate in _MODELS.items() if candidate is model)
        instance = (
            (getattr(model, "all_objects", None) or model._base_manager)
            .filter(project=project, pk=pk)
            .first()
        )
        if instance is None:
            continue
        collector = Collector(using="default")
        try:
            collector.collect([instance])
        except (ProtectedError, RestrictedError):
            conflicts.append({"code": "dependent_data", "object_type": label, "object_id": pk})
            continue
        collected = list(collector.data.items()) + [
            (queryset.model, queryset) for queryset in collector.fast_deletes
        ]
        for dependent, objects in collected:
            if dependent._meta.model_name == "croptimingwindow":
                continue
            if removable_with_area(dependent, objects, project.pk):
                continue
            if any((dependent, obj.pk) not in reverting for obj in objects):
                conflicts.append(
                    {
                        "code": "dependent_data",
                        "object_type": label,
                        "object_id": pk,
                    }
                )
        for (_field, _value), groups in collector.field_updates.items():
            if any((type(obj), obj.pk) not in reverting for objects in groups for obj in objects):
                conflicts.append(
                    {
                        "code": "dependent_data",
                        "object_type": label,
                        "object_id": pk,
                    }
                )
    return conflicts


def _crop_revision_snapshots(project: Project, crop_ids: list[int]) -> dict[int, dict[str, Any]]:
    """Crop rows in the shape ``Crop.save`` records, so history diffs compare like with like."""
    rows = list(Crop.all_objects.filter(project=project, pk__in=crop_ids).values())
    windows = load_timing_window_index(crop_ids)
    for row in rows:
        row["timing_windows"] = [window.snapshot_dict() for window in windows.get(row["id"], [])]
    serialized = json.loads(json.dumps(rows, cls=DjangoJSONEncoder))
    return {int(row["id"]): row for row in serialized}


def _restored_crop_action(old: dict[str, Any] | None, new: dict[str, Any]) -> str:
    if new.get("deleted_at") is not None:
        return EntityRevision.ACTION_DELETED
    if old is None or old.get("deleted_at") is not None:
        return EntityRevision.ACTION_RESTORED
    return EntityRevision.ACTION_UPDATED


def _record_restored_crops(
    project: Project, revert: BatchOperation, before: ProjectState, after: ProjectState,
) -> None:
    """Give each crop the undo changed a revision of its own history (#2903).

    The rows bypass ``Crop.save``. Without these revisions a crop's history
    would still end in the undone change. They belong to the undo group and
    carry its actor; they stay internal because the group's closing
    checkpoint is the completed version.
    """
    changed = sorted(
        int(pk) for pk in after["crop"]
        if _content(before["crop"].get(pk)) != _content(after["crop"][pk])
    )
    if not changed:
        return
    snapshots = _crop_revision_snapshots(project, changed)
    entries = []
    for pk in changed:
        old, new = before["crop"].get(str(pk)), after["crop"][str(pk)]
        entries.append({
            "entity_type": "crop",
            "object_id": pk,
            "action": _restored_crop_action(old, new),
            "snapshot": snapshots[pk],
            "display_name": format_crop_display_name(new.get("name"), new.get("variety")) or "",
            "changed_fields": _diff_changed_fields(old or {}, new),
        })
    with internal_project_versions():
        record_entity_revisions_bulk(
            project=project, entries=entries, user_name=revert.user_name,
            batch_operation=revert, measure_usage=False,
        )


def undo_crop_import(
    project: Project,
    batch: BatchOperation,
    *,
    user_name: str,
    confirmed_crop_ids: Collection[int] = (),
) -> dict[str, Any]:
    """Undo only captured writes, refusing dependencies and any later same-row edit.

    ``confirmed_crop_ids`` are the crops of the preview's warnings the caller
    confirmed; an unconfirmed warning raises :class:`ImportUndoNeedsConfirmation`.
    """
    with transaction.atomic():
        lock_crop_project(project.pk)
        batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
        current = capture_project_state(project, lock=True)
        preview = import_undo_preview(project, batch)
        if preview["conflicts"]:
            return preview
        if {warning["object_id"] for warning in preview["warnings"]} - set(confirmed_crop_ids):
            raise ImportUndoNeedsConfirmation(preview)
        target = _inverse_state(current, batch.context[_INTERNAL])
        record_project_checkpoint(
            project, current, user_name=user_name,
            action=EntityRevision.ACTION_UPDATED, automatic_backup=True,
        )
        revert_context = {
            "reverted_operation_type": BatchOperation.TYPE_CROP_IMPORT,
            "_library_import": _REQUEST_FINGERPRINT in batch.context,
            "created_count": preview["created_count"],
            "updated_count": preview["updated_count"],
        }
        if batch.context.get("source"):
            revert_context["source"] = batch.context["source"]
        if history_origin(batch.context) is not None:
            revert_context["reverted_from_connection"] = True
        if batch.context.get("automatic") is True:
            # A crop library swap the project took over automatically (#2762).
            revert_context["automatic"] = True
        revert = start_batch_operation(
            project=project,
            operation_type=BatchOperation.TYPE_REVERTED,
            context=revert_context,
            user_name=user_name,
        )
        with revision_batch(revert):
            apply_project_state(project, target, current)
            result = capture_project_state(project)
            _record_restored_crops(project, revert, current, result)
            record_project_checkpoint(project, result, restore_from=current)
        revert.completed_at = timezone.now()
        revert.save(update_fields=["completed_at"])
        batch.reverted_at = revert.completed_at
        batch.completed_at = batch.completed_at or batch.reverted_at
        batch.save(update_fields=["reverted_at", "completed_at"])
        return preview
