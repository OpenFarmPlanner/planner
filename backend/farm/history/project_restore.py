"""Atomic project restoration with explicit absence and restorable checkpoints."""

import json
from contextlib import closing, nullcontext
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import uuid4

from django.core.files.storage import default_storage
from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, connection, models, transaction
from django.db.models import F, Q
from django.db.models.deletion import Collector, ProtectedError, RestrictedError
from django.db.models.fields.json import KeyTransform
from django.db.models.functions import Cast, Length
from django.utils import timezone
from django.utils.crypto import constant_time_compare
from django.utils.dateparse import parse_datetime

from farm.models import (
    BatchOperation,
    Crop,
    CropGrowingMethod,
    CropSupplierData,
    CropTaskTemplate,
    EntityRevision,
    GrowingAreaGeometryVersion,
    MediaFile,
    ParcelRotationGroup,
    ParcelRotationMember,
    PlantingPlan,
    Project,
    RetainedUpload,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
    format_crop_display_name,
)
from farm.services.crop_inheritance import lock_crop_project
from farm.services.crop_media import reconcile_media_orphans
from farm.services.growing_area_geometry import (
    AREA_MODELS,
    SETUP_ORIGINS,
    GeometryHistoryConflict,
    align_area_rows_to_timeline,
    reconcile_project_geometry,
    validate_geometry_timeline_rows,
    validate_project_geometry_target,
)
from farm.services.timing_windows import (
    TimingWindow,
    sort_windows,
    validate_timing_window,
)
from farm.services.usage_capture import observe_restored_state

from .geometry_evidence import GEOMETRY_ENTITY_TYPE, geometry_revisions_suppressed
from .project_restore_impact import (
    restore_preview_token,
    summarize_restore,
    valid_preview_token_for_revision,
)
from .records import (
    _ENTITY_TYPE_LABELS,
    _RESTORABLE_ENTITY_TYPES,
    _add_crop_children,
    _canonical_entity_type,
    _diff_changed_fields,
    _serialize_instances_bulk,
    internal_project_versions,
    record_entity_revision,
    record_entity_revisions_bulk,
)
from .restore import (
    _model_manager,
    _restore_snapshot_children,
    _validate_restored_general_identities,
    _with_legacy_snapshot_fields,
    is_latest_project_revision,
)

PROJECT_STATE_MODELS = [(MediaFile, "media_file")]
for _model, _label in _RESTORABLE_ENTITY_TYPES:
    if _model is Season:
        PROJECT_STATE_MODELS.append((SeasonPattern, "season_pattern"))
    PROJECT_STATE_MODELS.append((_model, _label))
    if _model is Season:
        # Dated geometry follows its areas and the season that explains it (#1981).
        PROJECT_STATE_MODELS.append((GrowingAreaGeometryVersion, GEOMETRY_ENTITY_TYPE))
    if _model is Crop:
        PROJECT_STATE_MODELS.extend(
            [
                (CropSupplierData, "crop_supplier_data"),
                (SeedPackage, "seed_package"),
                (CropTaskTemplate, "crop_task_template"),
            ]
        )
_MODELS = dict((label, model) for model, label in PROJECT_STATE_MODELS)
_RESTORABLE_REVISION_LABELS = _MODELS.keys() | _ENTITY_TYPE_LABELS.values()
ProjectState = dict[str, dict[str, dict[str, Any]]]
ValidatedRows = dict[type, dict[int, dict[str, Any]]]
CHECKPOINT_KEY = "project_state_v1"
AUTOMATIC_BACKUP_KEY = "_automatic_restore_backup"
_TIMESTAMPS = {"created_at", "updated_at"}
MAX_PREVIEW_REVISIONS = 25_000
MAX_PREVIEW_ROWS = 15_000
MAX_PREVIEW_HISTORY_BYTES = 24 * 1024 * 1024
MAX_PREVIEW_STORAGE_CHECKS = 250


class ProjectStateEncoder(DjangoJSONEncoder):
    """Preserve creation-time evidence through backup/restore round trips."""

    def default(self, obj):
        if isinstance(obj, datetime):
            return obj.isoformat()
        return super().default(obj)


class ProjectRestoreConflict(Exception):
    """The historical state cannot be reconstructed or applied without guessing."""


class ProjectRestoreGeometryConflict(ProjectRestoreConflict):
    """The selected state would rewrite protected dated area geometry."""


class ProjectRestorePreviewChanged(ProjectRestoreConflict):
    """The current or target state differs from the confirmed preview."""


class ProjectRestorePreviewTooLarge(ProjectRestoreConflict):
    """The selected project exceeds the synchronous preview budget."""


def capture_project_state(project: Project, *, lock: bool = False) -> ProjectState:
    """Capture domain rows, including soft-deleted rows and crop-owned windows."""
    state: ProjectState = {}
    for model, label in PROJECT_STATE_MODELS:
        queryset = _model_manager(model).filter(project=project).order_by("pk")
        if lock:
            queryset = queryset.select_for_update()
        rows = list(queryset.values())
        if model is Crop:
            _add_crop_children(rows)
        state[label] = {str(row["id"]): row for row in rows}
    return json.loads(json.dumps(state, cls=ProjectStateEncoder))


def record_project_checkpoint(
    project: Project,
    state: ProjectState,
    *,
    user_name: str = "",
    batch_operation: Any = None,
    action: str = EntityRevision.ACTION_RESTORED,
    automatic_backup: bool = False,
    restore_from: ProjectState | None = None,
    attribute_actor: bool = True,
) -> None:
    """A complete checkpoint makes a restore result and its backup selectable again."""
    snapshot = {CHECKPOINT_KEY: state}
    if automatic_backup:
        snapshot[AUTOMATIC_BACKUP_KEY] = True
    revision = record_entity_revision(
        project=project,
        entity_type="project",
        object_id=project.pk,
        action=action,
        snapshot=snapshot,
        display_name=project.name,
        user_name=user_name,
        batch_operation=batch_operation,
        attribute_actor=attribute_actor and not automatic_backup,
    )
    if restore_from is not None:
        observe_restored_state(revision, restore_from, state)


def _without_timestamps(row: dict[str, Any] | None) -> dict[str, Any] | None:
    return None if row is None else {
        key: value for key, value in row.items() if key not in _TIMESTAMPS
    }


def _restored_crop_action(old: dict[str, Any] | None, new: dict[str, Any]) -> str:
    was_live = old is not None and old.get("deleted_at") is None
    if new.get("deleted_at") is not None:
        # A crop that stays deleted but changed is an update, not a second deletion.
        return EntityRevision.ACTION_DELETED if was_live else EntityRevision.ACTION_UPDATED
    return EntityRevision.ACTION_UPDATED if was_live else EntityRevision.ACTION_RESTORED


def record_restored_crops(
    project: Project, before: ProjectState, after: ProjectState, *,
    user_name: str = "", batch_operation: BatchOperation | None = None,
) -> None:
    """Give each crop a state write changed a revision of its own history (#2903, #2911).

    Restores and undos write crop rows without ``Crop.save``. Without these
    revisions a crop's history would still end in the overwritten state. They
    are internal: the action's closing checkpoint is the selectable version.
    """
    changed = sorted(
        int(pk) for pk in after["crop"]
        if _without_timestamps(before["crop"].get(pk)) != _without_timestamps(after["crop"][pk])
    )
    if not changed:
        return
    snapshots = _serialize_instances_bulk(Crop, changed, project=project)
    entries = []
    for pk in changed:
        old, new = before["crop"].get(str(pk)), after["crop"][str(pk)]
        entries.append({
            "entity_type": "crop",
            "object_id": pk,
            "action": _restored_crop_action(old, new),
            "snapshot": snapshots[pk],
            "display_name": format_crop_display_name(new.get("name"), new.get("variety")) or "",
            # A row recreated with its old id has no before-image to compare with.
            "changed_fields": [] if old is None else _diff_changed_fields(old, new),
        })
    with internal_project_versions():
        record_entity_revisions_bulk(
            project=project, entries=entries, user_name=user_name,
            batch_operation=batch_operation, measure_usage=False,
        )


def ensure_project_checkpoint(project: Project, *, user_name: str = "") -> None:
    """Establish one complete baseline before ordinary API mutations, not per row."""
    checkpoints = EntityRevision.objects.filter(
        project=project,
        entity_type="project",
        snapshot__has_key=CHECKPOINT_KEY,
    )
    with transaction.atomic():
        lock_crop_project(project.pk)
        geometry_key = f"snapshot__{CHECKPOINT_KEY}__has_key"
        if checkpoints.filter(**{geometry_key: GEOMETRY_ENTITY_TYPE}).exists():
            return
        # A project whose checkpoints predate #1981 gets one internal baseline
        # with its dated geometry, so later versions restore it completely.
        upgrade = checkpoints.exists()
        with internal_project_versions() if upgrade else nullcontext():
            record_project_checkpoint(
                project,
                capture_project_state(project, lock=True),
                user_name=user_name,
                action=EntityRevision.ACTION_UPDATED,
                attribute_actor=False,
            )


def _through_revision(revision: EntityRevision) -> Q:
    return Q(created_at__lt=revision.created_at) | Q(
        created_at=revision.created_at, id__lte=revision.pk
    )


def _checkpoint_state(snapshot: dict[str, Any]) -> ProjectState | None:
    state = snapshot.get(CHECKPOINT_KEY)
    if CHECKPOINT_KEY not in snapshot:
        return None
    if not isinstance(state, dict):
        raise ProjectRestoreConflict("incompatible checkpoint")
    rotation_models = {"parcel_rotation_group", "parcel_rotation_member"}
    if not rotation_models.intersection(state):
        state = {**state, **{label: {} for label in rotation_models}}
    # Checkpoints before #1981 hold no dated geometry; it stays unknown, not absent.
    expected = set(_MODELS) - ({GEOMETRY_ENTITY_TYPE} - state.keys())
    # Older checkpoints predate the loss table or both dated event features.
    for added in ({"crop_loss"}, {"crop_loss", "harvest_record", "harvest_allocation"}):
        if set(state) == expected - added:
            return {**state, **{label: {} for label in added}}
    if set(state) != expected:
        raise ProjectRestoreConflict("incompatible checkpoint")
    return state


def reconstruct_project_state(
    project: Project,
    revision: EntityRevision,
    current: ProjectState,
) -> ProjectState:
    """Reconstruct at an exact (timestamp, id); unknown is never inferred as absent."""
    history = _restore_history(project, revision)
    return _reconstruct_project_state(project, revision, current, history)[0]


@dataclass(frozen=True)
class _RestoreHistory:
    baseline_id: int | None
    replay: models.QuerySet[EntityRevision]
    later_evidence: models.QuerySet[EntityRevision] | None


def _restore_history(project: Project, revision: EntityRevision) -> _RestoreHistory:
    revisions = EntityRevision.objects.filter(project=project)
    through_target = revisions.filter(_through_revision(revision))
    baseline = (
        through_target.filter(entity_type="project", snapshot__has_key=CHECKPOINT_KEY)
        .only("created_at")
        .order_by("-created_at", "-id")
        .first()
    )
    replay = through_target
    if baseline is not None:
        replay = replay.filter(
            Q(created_at__gt=baseline.created_at)
            | Q(created_at=baseline.created_at, id__gte=baseline.pk)
        )
    # A selected checkpoint proves absence. For other targets, only later
    # revisions of managed entities can supply legacy creation evidence.
    baseline_id = baseline.pk if baseline is not None else None
    later_evidence = None
    if baseline_id != revision.pk:
        later_evidence = revisions.filter(entity_type__in=_RESTORABLE_REVISION_LABELS).exclude(
            _through_revision(revision)
        )
    return _RestoreHistory(baseline_id, replay, later_evidence)


def _reconstruct_project_state(
    project: Project, revision: EntityRevision, current: ProjectState, history: _RestoreHistory,
) -> tuple[ProjectState, bool]:
    """Return the target and whether its dated geometry is completely evidenced.

    Only a checkpoint that holds the geometry timeline proves which versions
    existed. Before it, the live timeline is kept and checked as before #1981.
    """
    state, seen, checkpoint = _revision_overlay(history)
    geometry_known = checkpoint is not None and GEOMETRY_ENTITY_TYPE in checkpoint
    if checkpoint is not None:
        for label, objects in checkpoint.items():
            state[label].update(
                {pk: snapshot for pk, snapshot in objects.items() if (label, pk) not in seen}
            )
    _apply_recorded_parent_deletions(state, seen)
    if not geometry_known:
        _keep_live_geometry(state, seen, current)
    if history.later_evidence is not None:
        _require_legacy_evidence(
            project, revision, current, seen, state, history.later_evidence,
            skip=frozenset() if geometry_known else frozenset({GEOMETRY_ENTITY_TYPE}),
        )
    return state, geometry_known


def _keep_live_geometry(
    state: ProjectState, seen: set[tuple[str, str]], current: ProjectState,
) -> None:
    """Legacy targets keep the live timeline; an area removed takes only its setup records."""
    areas = {kind: state[kind].keys() for kind in AREA_MODELS}
    kept: dict[str, dict[str, Any]] = {}
    for pk, row in current[GEOMETRY_ENTITY_TYPE].items():
        seen.add((GEOMETRY_ENTITY_TYPE, pk))
        owner = next(kind for kind in AREA_MODELS if row.get(f"{kind}_id") is not None)
        parent = (
            ("location", row.get("parent_location_id")), ("field", row.get("parent_field_id")),
        )
        present = str(row[f"{owner}_id"]) in areas[owner] and all(
            value is None or str(value) in areas[kind] for kind, value in parent
        )
        if present:
            kept[pk] = dict(row)
        elif row.get("origin") not in SETUP_ORIGINS:
            raise ProjectRestoreGeometryConflict("protected dated geometry history")
    state[GEOMETRY_ENTITY_TYPE] = kept


def _revision_overlay(
    history: _RestoreHistory,
) -> tuple[ProjectState, set[tuple[str, str]], ProjectState | None]:
    state: ProjectState = {label: {} for label in _MODELS}
    seen: set[tuple[str, str]] = set()
    for row in history.replay.order_by("-created_at", "-id").iterator(chunk_size=50):
        if row.pk == history.baseline_id:
            return state, seen, _checkpoint_state(row.snapshot)
        if row.entity_type == "project" and row.action == EntityRevision.ACTION_RESTORED:
            raise ProjectRestoreConflict("legacy restore has no resulting-state checkpoint")
        entity_type = _canonical_entity_type(row.entity_type)
        key = (entity_type, str(row.object_id))
        if entity_type not in _MODELS or key in seen:
            continue
        seen.add(key)
        if (
            (
                entity_type in {"crop_task_template", "season"}
                or (entity_type == "task" and row.snapshot.get("source_key"))
            )
            and row.action == EntityRevision.ACTION_DELETED
            and row.snapshot.get("deleted_at") is None
        ):
            raise ProjectRestoreConflict("legacy soft deletion has no complete after-state")
        soft_deleted = row.snapshot.get("deleted_at") is not None and any(
            field.name == "deleted_at" for field in _MODELS[entity_type]._meta.concrete_fields
        )
        if row.action != EntityRevision.ACTION_DELETED or soft_deleted:
            state[entity_type][key[1]] = row.snapshot
    return state, seen, None


def _references_recorded_absence(
    field: models.Field, snapshot: dict[str, Any], absent: set[tuple[str, str]]
) -> bool:
    if field.remote_field is None:
        return False
    label = next(
        (label for model, label in PROJECT_STATE_MODELS if model is field.remote_field.model), None
    )
    return (label, str(snapshot.get(field.attname))) in absent


def _apply_recorded_parent_deletions(state: ProjectState, seen: set[tuple[str, str]]) -> None:
    """Replay FK effects only when a parent's deletion is positively recorded."""
    absent = {(label, pk) for label, pk in seen if pk not in state[label]}
    for model, label in PROJECT_STATE_MODELS:
        for pk, snapshot in list(state[label].items()):
            for field in model._meta.concrete_fields:
                if not _references_recorded_absence(field, snapshot, absent):
                    continue
                if field.remote_field.on_delete is models.SET_NULL and field.null:
                    snapshot[field.attname] = None
                # Plans now RESTRICT their growing area (#1634); a recorded older
                # area deletion still removed them by cascade.
                elif field.remote_field.on_delete in (models.CASCADE, models.RESTRICT):
                    state[label].pop(pk)
                    absent.add((label, pk))
                    seen.add((label, pk))
                    break
                else:
                    raise ProjectRestoreConflict("inconsistent protected historical relation")


def _require_legacy_evidence(
    project: Project,
    revision: EntityRevision,
    current: ProjectState,
    seen: set[tuple[str, str]],
    state: ProjectState,
    later_evidence: models.QuerySet[EntityRevision],
    *,
    skip: frozenset[str] = frozenset(),
) -> None:
    for model, label in PROJECT_STATE_MODELS:
        unknown = {
            pk for pk in current[label] if (label, pk) not in seen and pk not in state[label]
        }
        if not unknown:
            continue
        fields = {field.name for field in model._meta.concrete_fields}
        creation_field = next(
            (name for name in ("created_at", "uploaded_at") if name in fields), None
        )
        if creation_field is None:
            raise ProjectRestoreConflict("incomplete historical evidence")
        # JSON snapshots truncate timestamps to milliseconds. Read the locked
        # live rows to prove creation after a target within that same millisecond.
        created = dict(
            _model_manager(model)
            .filter(project=project, pk__in=unknown)
            .values_list("pk", creation_field)
        )
        if len(created) != len(unknown) or any(
            value is None or value <= revision.created_at for value in created.values()
        ):
            raise ProjectRestoreConflict("incomplete historical evidence")
    future_keys: set[tuple[str, str]] = set()
    for row in later_evidence.order_by("created_at", "id").iterator(chunk_size=50):
        entity_type = _canonical_entity_type(row.entity_type)
        key = (entity_type, str(row.object_id))
        if entity_type not in _MODELS or entity_type in skip or key in seen or key in future_keys:
            continue
        future_keys.add(key)
        if key[1] in state[entity_type]:
            continue
        created_at = row.snapshot.get("created_at") or row.snapshot.get("uploaded_at")
        if created_at and parse_datetime(created_at) > revision.created_at:
            continue
        if row.action != EntityRevision.ACTION_CREATED:
            raise ProjectRestoreConflict("missing pre-change history")


def _validated_rows(project: Project, state: ProjectState) -> dict[type, dict[int, dict[str, Any]]]:
    result: dict[type, dict[int, dict[str, Any]]] = {}
    for model, label in PROJECT_STATE_MODELS:
        result[model] = {}
        for key, snapshot in state[label].items():
            if (
                not isinstance(snapshot, dict)
                or str(snapshot.get("id")) != key
                or snapshot.get("project_id") != project.pk
            ):
                raise ProjectRestoreConflict("invalid historical ownership")
            fields = {field.attname for field in model._meta.concrete_fields}
            row = {
                key: value
                for key, value in _with_legacy_snapshot_fields(
                    model, snapshot,
                    general_row=(
                        state[label].get(str(snapshot.get("general_crop_id")))
                        if model is Crop else None
                    ),
                ).items()
                if key in fields
            }
            if model is Crop:
                from farm.utils import normalize_text

                row["name_normalized"] = normalize_text(row["name"]) or ""
                row["variety_normalized"] = normalize_text(row.get("variety"))
                row.setdefault("general_crop_id", None)
            result[model][int(key)] = row
    _resolve_legacy_crop_general_links(result[Crop], state["crop"])
    _validate_relations(result, _snapshot_growing_method_ids(state))
    return result


def _index_legacy_general_crops(
    crop_rows: dict[int, dict[str, Any]], *, active: bool,
) -> tuple[dict[int, int], dict[str, tuple[int, int | None]]]:
    by_species: dict[int, int] = {}
    by_name: dict[str, tuple[int, int | None]] = {}
    for pk in sorted(crop_rows):
        row = crop_rows[pk]
        if row.get("variety_normalized") or ((row.get("deleted_at") is None) != active):
            continue
        species_id = row.get("crop_species_id")
        if species_id is not None:
            by_species.setdefault(species_id, pk)
        name_norm = row.get("name_normalized") or ""
        if name_norm:
            by_name.setdefault(name_norm, (pk, species_id))
    return by_species, by_name


def _match_legacy_general_crop(
    row: dict[str, Any],
    by_species: dict[int, int],
    by_name: dict[str, tuple[int, int | None]],
) -> int | None:
    species_id = row.get("crop_species_id")
    if species_id is not None and species_id in by_species:
        return by_species[species_id]
    name_norm = row.get("name_normalized") or ""
    if name_norm in by_name:
        cand_pk, cand_species = by_name[name_norm]
        if species_id is None or cand_species is None or cand_species == species_id:
            return cand_pk
    return None


def _resolve_legacy_crop_general_links(
    crop_rows: dict[int, dict[str, Any]], raw_snapshots: dict[str, dict[str, Any]],
) -> None:
    """Assign ``general_crop_id`` for pre-#3387 snapshots that did not record it."""
    active_by_species, active_by_name = _index_legacy_general_crops(crop_rows, active=True)
    deleted_by_species, deleted_by_name = _index_legacy_general_crops(crop_rows, active=False)
    all_by_species = {**deleted_by_species, **active_by_species}
    all_by_name = {**deleted_by_name, **active_by_name}

    for pk, row in crop_rows.items():
        if "general_crop_id" in raw_snapshots.get(str(pk), {}):
            continue
        if not row.get("variety_normalized"):
            row["general_crop_id"] = None
            continue
        is_active = row.get("deleted_at") is None
        row["general_crop_id"] = _match_legacy_general_crop(
            row,
            active_by_species if is_active else all_by_species,
            active_by_name if is_active else all_by_name,
        )


def _validate_relations(
    result: dict[type, dict[int, dict[str, Any]]], restored_method_ids: set[int],
) -> None:
    external, media = _external_reference_indexes(result)
    for model, rows in result.items():
        for row in rows.values():
            for field in model._meta.concrete_fields:
                if field.remote_field is None or row.get(field.attname) is None:
                    continue
                # A plan's growing method comes back with its crop's snapshot.
                if (
                    field.remote_field.model is CropGrowingMethod
                    and row[field.attname] in restored_method_ids
                ):
                    continue
                _validate_reference(field, row, result, external, media)


def _external_reference_indexes(
    result: dict[type, dict[int, dict[str, Any]]],
) -> tuple[dict[type, set[Any]], dict[int, int | None]]:
    wanted: dict[type, set[Any]] = {}
    for model, rows in result.items():
        for field in model._meta.concrete_fields:
            if field.remote_field is None:
                continue
            related = field.remote_field.model
            if related not in result or related is MediaFile:
                wanted.setdefault(related, set()).update(
                    {row.get(field.attname) for row in rows.values()} - {None}
                )
    external = {
        model: set(model._base_manager.filter(pk__in=ids).values_list("pk", flat=True))
        for model, ids in wanted.items()
        if model is not MediaFile
    }
    media = dict(
        MediaFile.objects.filter(pk__in=wanted.get(MediaFile, set())).values_list(
            "pk", "project_id"
        )
    )
    return external, media


def _validate_reference(
    field: models.Field,
    row: dict[str, Any],
    result: dict[type, dict[int, dict[str, Any]]],
    external: dict[type, set[Any]],
    media: dict[int, int | None],
) -> None:
    related, value = field.remote_field.model, row[field.attname]
    if related not in result:
        if value not in external[related]:
            if not field.null:
                raise ProjectRestoreConflict("missing required external reference")
            row[field.attname] = None
        return
    if value in result[related]:
        return
    if related is MediaFile:
        if value in media and media[value] is None:
            return
        if value not in media and field.null:
            row[field.attname] = None
            return
    raise ProjectRestoreConflict("missing historical dependency")


def _delete_restored_rows(project: Project, queryset: models.QuerySet) -> None:
    try:
        with transaction.atomic():
            queryset.delete()
    except RestrictedError as exc:
        for item in _restricted_rows(project, exc):
            type(item)._base_manager.filter(project=project, pk=item.pk).delete()
        queryset.delete()


def _restricted_rows(project: Project, error: RestrictedError) -> list[models.Model]:
    """Rows whose growing area a restore removes; the target replaces them.

    Plans RESTRICT their area so ordinary deletes cannot take them along
    (#1634), and dated geometry RESTRICTs a former parent. A restore that
    removes a later parent still replaces the whole affected subtree, as the
    former cascade did. The validated target already holds every version it
    keeps, including its historical parent (#1981).
    """
    restricted = list(error.restricted_objects)
    if restricted and all(
        item.project_id == project.pk
        and isinstance(item, PlantingPlan | GrowingAreaGeometryVersion)
        for item in restricted
    ):
        return restricted
    raise ProjectRestoreConflict("protected dependent data") from error


def _validate_delete(project: Project, instances: list[models.Model]) -> None:
    if not instances:
        return
    collector = Collector(using="default")
    try:
        collector.collect(instances)
    except RestrictedError as exc:
        _validate_delete(project, _restricted_rows(project, exc))
        # The collector has also populated the cascades from the original areas.
    except ProtectedError as exc:
        raise ProjectRestoreConflict("protected dependent data") from exc
    _validate_collected(project, collector)


def _validate_collected(project: Project, collector: Collector) -> None:
    collected = list(collector.data.items()) + [
        (queryset.model, queryset) for queryset in collector.fast_deletes
    ]
    for model, objects in collected:
        if model._meta.model_name == "croptimingwindow":
            continue
        if model not in _MODELS.values() or any(obj.project_id != project.pk for obj in objects):
            raise ProjectRestoreConflict("untracked dependent data")
    for (_field, _value), groups in collector.field_updates.items():
        for objects in groups:
            if any(
                type(obj) not in _MODELS.values() or obj.project_id != project.pk for obj in objects
            ):
                raise ProjectRestoreConflict("external dependent data")


def _kept_geometry(target: ValidatedRows, current: ProjectState) -> set[int]:
    """Versions the target leaves as they are; every other one is replaced.

    Replacing changed versions before areas are removed releases a former
    parent that only a later correction referred to.
    """
    live = current[GEOMETRY_ENTITY_TYPE]
    return {
        pk for pk, row in target[GrowingAreaGeometryVersion].items()
        if str(pk) in live and all(
            live[str(pk)].get(key) == value for key, value in row.items() if key not in _TIMESTAMPS
        )
    }


def _check_planning_removal_assignments(target: ValidatedRows, current: ProjectState) -> None:
    """A changed assignment must not reach an area the target removes from planning."""
    removed = {}
    for row in target[GrowingAreaGeometryVersion].values():
        if row.get("superseded") or row.get("origin") != (
            GrowingAreaGeometryVersion.ORIGIN_PLANNING_REMOVAL
        ):
            continue
        kind = next(kind for kind in AREA_MODELS if row.get(f"{kind}_id") is not None)
        removed[(kind, row[f"{kind}_id"])] = str(row["effective_from"])
    if not removed:
        return
    today = timezone.localdate().isoformat()
    for model, label, date_key, assignments in (
        (PlantingPlan, 'planting_plan', 'planting_date',
         (('bed', 'bed_id'), ('field', 'parcel_id'), ('location', 'site_id'))),
        (Task, 'task', 'due_date', (('field', 'field_id'),)),
    ):
        for pk, row in target[model].items():
            before = current[label].get(str(pk), {})
            season = target[Season].get(row.get('season_id'), {})
            day = row.get(date_key) or season.get('start_date') or today
            previous_season = current['season'].get(str(before.get('season_id')), {})
            previous_day = before.get(date_key) or previous_season.get('start_date') or today
            rescheduled = day != previous_day or before.get('season_id') != row.get('season_id')
            reopened = (
                model is Task
                and row.get('status') == 'pending'
                and before.get('status') != 'pending'
            )
            for kind, key in assignments:
                boundary = removed.get((kind, row.get(key)))
                if boundary is None or str(day) < boundary:
                    continue
                if before.get(key) != row.get(key) or rescheduled or reopened:
                    raise ProjectRestoreGeometryConflict('assignment to a removed growing area')


def _validated_target(
    project: Project, state: ProjectState, current: ProjectState, *, geometry_known: bool = True,
) -> ValidatedRows:
    """Validate the complete target, its dated geometry included (#1981).

    A completely evidenced timeline is checked as a whole and becomes the
    authority for present measurements. A legacy target keeps the live
    timeline, which the apply step reconciles as before.
    """
    if GEOMETRY_ENTITY_TYPE not in state:
        _keep_live_geometry(state, set(), current)
        geometry_known = False
    if geometry_known:
        try:
            validate_geometry_timeline_rows(state[GEOMETRY_ENTITY_TYPE].values())
        except GeometryHistoryConflict as exc:
            raise ProjectRestoreConflict("inconsistent historical geometry") from exc
        align_area_rows_to_timeline(
            {kind: state[kind] for kind in AREA_MODELS}, state[GEOMETRY_ENTITY_TYPE].values(),
        )
    target = _validated_rows(project, state)
    _check_planning_removal_assignments(target, current)
    _validate_restored_general_identities(
        {int(pk): row for pk, row in current["crop"].items()},
        {pk: row for pk, row in target[Crop].items() if row.get("deleted_at") is None},
    )
    return target


def apply_project_state(
    project: Project, state: ProjectState, current: ProjectState,
    *, validated_target: ValidatedRows | None = None,
) -> None:
    """Apply a validated state or roll back the entire transaction on any conflict."""
    target = validated_target if validated_target is not None else _validated_target(
        project, state, current,
    )
    # The resulting checkpoint records the restored timeline as a whole.
    with geometry_revisions_suppressed():
        _apply_validated_state(project, state, current, target)


def _apply_validated_state(
    project: Project, state: ProjectState, current: ProjectState, target: ValidatedRows,
) -> None:
    crop_rows = target[Crop]
    kept_geometry = _kept_geometry(target, current)
    _prepare_restored_uploads(project, state, current)
    for model, label in reversed(PROJECT_STATE_MODELS):
        kept = kept_geometry if model is GrowingAreaGeometryVersion else set(target[model])
        removed = set(map(int, current[label])) - kept
        queryset = _model_manager(model).filter(project=project, pk__in=removed)
        if model is Crop:
            # Keep crop identity/provenance and drain-only legacy audit records.
            queryset.update(deleted_at=timezone.now())
        else:
            _validate_delete(project, list(queryset))
            _delete_restored_rows(project, queryset)
    # Parent deletion can cascade or clear FKs on rows the inverse will restore.
    current = capture_project_state(project)
    prefix = f"restore{uuid4().hex}"
    for pk in crop_rows.keys() & set(map(int, current["crop"])):
        if state["crop"][str(pk)] != current["crop"][str(pk)]:
            Crop.all_objects.filter(project=project, pk=pk).update(name_normalized=f"{prefix}{pk}")
    for pk, row in target[ParcelRotationGroup].items():
        old = current["parcel_rotation_group"].get(str(pk))
        if old is not None and old["name"] != row["name"]:
            ParcelRotationGroup.objects.filter(project=project, pk=pk).update(name=f"{prefix}{pk}")
    _write_target_rows(project, target, state, current)
    _create_missing_general_crops_after_restore(project, crop_rows, state["crop"])
    # Restored rows bypass save(); keep the dated geometry timeline in step.
    try:
        reconcile_project_geometry(project)
    except GeometryHistoryConflict as exc:
        raise ProjectRestoreGeometryConflict("protected dated geometry history") from exc
    reconcile_media_orphans(project.pk)


def _create_missing_general_crops_after_restore(
    project: Project,
    crop_rows: dict[int, dict[str, Any]],
    raw_snapshots: dict[str, dict[str, Any]],
) -> None:
    """Create missing general crops for active pre-#3387 varieties that lacked one."""
    from farm.services.crop_inheritance import GENERAL_CROP_ROW_Q, find_general_crop_for_variety

    missing_pks = [
        pk for pk in sorted(crop_rows)
        if "general_crop_id" not in raw_snapshots.get(str(pk), {})
        and crop_rows[pk].get("deleted_at") is None
        and crop_rows[pk].get("variety_normalized")
        and crop_rows[pk].get("general_crop_id") is None
    ]
    if not missing_pks:
        return
    for variety in Crop.objects.filter(project=project, pk__in=missing_pks).order_by("pk"):
        if variety.general_crop_id is not None:
            continue
        general = find_general_crop_for_variety(
            project.pk,
            crop_species_id=variety.crop_species_id,
            name_normalized=variety.name_normalized,
            exclude_pk=variety.pk,
        )
        if general is None:
            if variety.crop_species_id is not None and variety.name_normalized:
                name_taken = (
                    Crop.objects.filter(
                        GENERAL_CROP_ROW_Q,
                        project=project,
                        name_normalized=variety.name_normalized,
                        crop_species__isnull=False,
                    )
                    .exclude(crop_species_id=variety.crop_species_id)
                    .exists()
                )
                if name_taken:
                    continue
            general = Crop(
                project=project,
                crop_species_id=variety.crop_species_id,
                name=variety.name,
                variety="",
            )
            general._bypass_project_capacity = True
            general.save(record_history=False)
        Crop.objects.filter(pk=variety.pk).update(general_crop_id=general.pk)


def _prepare_restored_uploads(project: Project, state: ProjectState, current: ProjectState) -> None:
    retain_upload_paths(project, _uploads_to_retain(state, current, lock=True))


def _uploads_to_retain(
    state: ProjectState, current: ProjectState, *, lock: bool = False,
    max_checks: int | None = None,
) -> set[str]:
    def paths(snapshot: ProjectState) -> set[str]:
        return {
            row[field]
            for label, field in (("media_file", "storage_path"), ("note_attachment", "image"))
            for row in snapshot[label].values()
            if row.get(field)
        }

    restored_images = _live_crop_image_ids(state)
    current_images = _live_crop_image_ids(current)
    legacy_ids = (
        (set(restored_images.values()) - state['media_file'].keys())
        | (set(current_images.values()) - current['media_file'].keys())
    )
    legacy_media = MediaFile.objects.filter(pk__in=legacy_ids, project__isnull=True).order_by('pk')
    if lock:
        legacy_media = legacy_media.select_for_update()
    legacy_paths = {str(pk): path for pk, path in legacy_media.values_list('pk', 'storage_path')}
    restored = _live_upload_references(state, restored_images, legacy_paths)
    before = _live_upload_references(current, current_images, legacy_paths)
    restored_paths, current_paths = paths(state), paths(current)
    added_paths = (restored_paths - current_paths) | {
        path for reference, path in restored.items() if before.get(reference) != path
    }
    if max_checks is not None and len(added_paths) > max_checks:
        raise ProjectRestorePreviewTooLarge("too many historical files to check in a preview")
    if any(not path or not default_storage.exists(path) for path in added_paths):
        raise ProjectRestoreConflict("historical image is no longer available in storage")

    # A restore can keep the media row and its historical orphan timestamp while
    # disconnecting an image the automatic backup still needs.
    detached = set(filter(None, before.values())) - set(restored.values())
    return (current_paths - restored_paths) | detached


def _live_crop_image_ids(state: ProjectState) -> dict[str, str]:
    return {
        key: str(row['image_file_id']) for key, row in state['crop'].items()
        if row.get('image_file_id') is not None and row.get('deleted_at') is None
    }


def _live_upload_references(
    state: ProjectState, crop_images: dict[str, str], legacy_paths: dict[str, str],
) -> dict[tuple[str, str], str]:
    paths = {
        **legacy_paths, **{key: row['storage_path'] for key, row in state['media_file'].items()},
    }
    return {
        **{('crop', key): paths[media] for key, media in crop_images.items() if media in paths},
        **{
            ('note_attachment', key): row['image'] for key, row in state['note_attachment'].items()
            if row.get('image')
        },
    }


def retain_upload_paths(project: Project, paths: set[str]) -> None:
    """Keep removed bytes recoverable until the history retention window expires."""
    removed_at = timezone.now()
    RetainedUpload.objects.bulk_create(
        [
            RetainedUpload(project=project, storage_path=path, removed_at=removed_at)
            for path in paths
        ],
        update_conflicts=True,
        unique_fields=["storage_path"],
        update_fields=["project", "removed_at"],
    )


def _write_target_rows(
    project: Project,
    target: dict[type, dict[int, dict[str, Any]]],
    state: ProjectState,
    current: ProjectState,
) -> None:
    for model, _label in PROJECT_STATE_MODELS:
        manager = _model_manager(model)
        _stage_target_conflicts(model, project, target[model], current[_label])
        items = (
            sorted(
                target[model].items(),
                key=lambda item: (item[1].get("general_crop_id") is not None, item[0]),
            )
            if model is Crop
            else target[model].items()
        )
        for pk, row in items:
            if str(pk) in current[_label]:
                if state[_label][str(pk)] == current[_label][str(pk)]:
                    continue
                values = {
                    key: value for key, value in row.items() if key not in {"id", *_TIMESTAMPS}
                }
                # Supplier unlink undo can recreate these IDs with a different creation time.
                if model in (Supplier, CropSupplierData) and "created_at" in row:
                    values["created_at"] = row["created_at"]
                if "updated_at" in row:
                    values["updated_at"] = timezone.now()
                manager.filter(project=project, pk=pk).update(**values)
            else:
                if manager.filter(pk=pk).exists():
                    raise ProjectRestoreConflict("historical identity belongs to another project")
                manager.bulk_create([model(**row)])
                creation = {key: row[key] for key in ("created_at", "uploaded_at") if key in row}
                if creation:
                    manager.filter(project=project, pk=pk).update(**creation)
            _restore_snapshot_children(model, pk, state[_label][str(pk)])


def _stage_target_conflicts(model: type, project: Project, target: dict, current: dict) -> None:
    if model is ParcelRotationMember:
        _stage_rotation_order(project, target, current)
    elif model is CropSupplierData:
        _stage_supplier_offers(project, target, current)


def _stage_supplier_offers(project: Project, target: dict, current: dict) -> None:
    """Clear supplier offers whose (crop, supplier) changes so swaps never collide."""
    changed = [
        pk for pk, row in target.items()
        if str(pk) in current
        and (row['crop_id'], row['supplier_id']) != (
            current[str(pk)]['crop_id'], current[str(pk)]['supplier_id'],
        )
    ]
    if changed:
        CropSupplierData.objects.filter(project=project, pk__in=changed).delete()
        for pk in changed:
            current.pop(str(pk), None)


def _stage_rotation_order(project: Project, target: dict, current: dict) -> None:
    """Move changed positions out of the way before restoring a group's order."""
    changed = [pk for pk, row in target.items() if str(pk) in current
               and row['position'] != current[str(pk)]['position']]
    if changed:
        offset = max(item['position'] for item in [*target.values(), *current.values()])
        ParcelRotationMember.objects.filter(project=project, pk__in=changed).update(
            position=F('position') + offset,
        )


def _effective_target(
    state: ProjectState, current: ProjectState, target: ValidatedRows,
) -> ProjectState:
    effective = {label: {} for _model, label in PROJECT_STATE_MODELS}
    for model, label in PROJECT_STATE_MODELS:
        for pk, values in target[model].items():
            key = str(pk)
            # An older snapshot may lack fields added later. The write preserves
            # those fields on surviving records and uses defaults on new rows.
            row = {**current[label].get(key, {}), **values}
            if model is Crop and "timing_windows" in state[label][key]:
                windows = [
                    TimingWindow.from_dict(window)
                    for window in state[label][key]["timing_windows"] or []
                ]
                if any(validate_timing_window(window) for window in windows):
                    raise ProjectRestoreConflict("invalid historical crop timing window")
                row["timing_windows"] = [window.snapshot_dict() for window in sort_windows(windows)]
            if model is Crop and "growing_methods" in state[label][key]:
                row["growing_methods"] = _validated_growing_methods(
                    state[label][key]["growing_methods"] or [],
                )
            effective[label][key] = row
    return effective


def _validated_growing_methods(methods: list[Any]) -> list[dict[str, Any]]:
    """A crop snapshot's growing methods with canonical windows, or a conflict."""
    validated = []
    for method in methods:
        if not isinstance(method, dict) or not method.get("name") or method.get(
            "cultivation_type",
        ) not in Crop.CULTIVATION_TYPE_VALUES:
            raise ProjectRestoreConflict("invalid historical crop growing method")
        windows = [TimingWindow.from_dict(window) for window in method.get("timing_windows") or []]
        if any(validate_timing_window(window) for window in windows):
            raise ProjectRestoreConflict("invalid historical crop timing window")
        validated.append({
            **method,
            "timing_windows": [window.snapshot_dict() for window in sort_windows(windows)],
        })
    return validated


def _snapshot_growing_method_ids(state: ProjectState) -> set[int]:
    """Ids of the growing methods the crop snapshots of ``state`` hold."""
    return {
        method["id"]
        for row in state.get("crop", {}).values() if isinstance(row, dict)
        for method in row.get("growing_methods") or []
        if isinstance(method, dict) and isinstance(method.get("id"), int)
    }


def _validate_preview_removals_and_identities(
    project: Project, current: ProjectState, target: ValidatedRows,
) -> None:
    for model, label in PROJECT_STATE_MODELS:
        manager = _model_manager(model)
        live_ids = set(map(int, current[label]))
        removed = live_ids - target[model].keys()
        if removed and model is not Crop:
            _validate_delete(project, list(manager.filter(project=project, pk__in=removed)))
        recreated = target[model].keys() - live_ids
        if recreated and manager.filter(pk__in=recreated).exists():
            raise ProjectRestoreConflict("historical identity belongs to another project")


def project_restore_revisions(project: Project) -> models.QuerySet[EntityRevision]:
    return EntityRevision.objects.filter(project=project).only("created_at", "project_id").annotate(
        is_internal=KeyTransform("_project_version_internal", "snapshot"),
    )


def _is_internal_revision(revision: EntityRevision) -> bool:
    """Whether an intermediate revision is selected; ``project_restore_revisions`` annotates it."""
    if hasattr(revision, "is_internal"):
        return bool(revision.is_internal)
    return EntityRevision.objects.filter(
        pk=revision.pk, snapshot__has_key="_project_version_internal",
    ).exists()


def _locked_preview_revision(project: Project, revision_id: int) -> EntityRevision:
    selected = project_restore_revisions(project).select_for_update().filter(pk=revision_id).first()
    if (
        selected is None or selected.is_internal
        or is_latest_project_revision(project, selected)
    ):
        raise ProjectRestorePreviewChanged("historical revision is no longer available")
    return selected


def _bounded_row_count(queryset, limit: int) -> int:
    observed = queryset.order_by().values("pk")[:limit + 1].count()
    if observed > limit:
        raise ProjectRestorePreviewTooLarge("too many records to preview")
    return observed


def _check_preview_size(project: Project, history: _RestoreHistory) -> None:
    querysets = [history.replay]
    if history.later_evidence is not None:
        querysets.append(history.later_evidence)
    remaining_revisions = MAX_PREVIEW_REVISIONS
    for revisions in querysets:
        remaining_revisions -= _bounded_row_count(revisions, remaining_revisions)
    # Stop at the payload budget without importing snapshots into Python. Count
    # decoded bytes so large compressed snapshots still consume their full budget.
    size = (
        models.Func(
            Cast("snapshot", models.TextField()),
            function="octet_length",
            output_field=models.IntegerField(),
        )
        if connection.vendor == "postgresql" else Length(Cast("snapshot", models.BinaryField()))
    )
    remaining_bytes = MAX_PREVIEW_HISTORY_BYTES
    for revisions in querysets:
        encoded_sizes = revisions.order_by().values_list(size, flat=True).iterator(chunk_size=50)
        with closing(encoded_sizes) as sizes:
            for snapshot_bytes in sizes:
                remaining_bytes -= snapshot_bytes
                if remaining_bytes < 0:
                    raise ProjectRestorePreviewTooLarge(
                        "historical snapshots are too large to preview"
                    )
    remaining = MAX_PREVIEW_ROWS
    for model, _label in PROJECT_STATE_MODELS:
        remaining -= _bounded_row_count(_model_manager(model).filter(project=project), remaining)


def _check_preview_target_size(state: ProjectState) -> None:
    if sum(len(rows) for rows in state.values()) > MAX_PREVIEW_ROWS:
        raise ProjectRestorePreviewTooLarge("historical target has too many records")


def _restore_states(
    project: Project, revision: EntityRevision, *, lock: bool, bounded: bool,
) -> tuple[ProjectState, ProjectState, bool]:
    history = _restore_history(project, revision)
    if bounded:
        _check_preview_size(project, history)
    current = capture_project_state(project, lock=lock)
    state, geometry_known = _reconstruct_project_state(project, revision, current, history)
    if bounded:
        _check_preview_target_size(state)
    return current, state, geometry_known


def preview_project_restore(project: Project, revision_id: int) -> dict:
    """Read and validate the same historical state the restore would apply."""
    try:
        with transaction.atomic():
            lock_crop_project(project.pk)
            revision = _locked_preview_revision(project, revision_id)
            current, state, geometry_known = _restore_states(
                project, revision, lock=False, bounded=True,
            )
            target = _validated_target(project, state, current, geometry_known=geometry_known)
            _validate_preview_removals_and_identities(project, current, target)
            _uploads_to_retain(state, current, max_checks=MAX_PREVIEW_STORAGE_CHECKS)
            effective = _effective_target(state, current, target)
            if not geometry_known:
                # Execution reconciles legacy targets against the live timeline.
                area_rows = {
                    model: [model(**row) for row in effective[kind].values()]
                    for kind, model in AREA_MODELS.items()
                }
                validate_project_geometry_target(project, area_rows)
            return {
                "token": restore_preview_token(project.pk, revision.pk, current, effective),
                "impact": summarize_restore(current, effective),
            }
    except GeometryHistoryConflict as exc:
        raise ProjectRestoreGeometryConflict("protected dated geometry history") from exc
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        raise ProjectRestoreConflict("incompatible historical state") from exc


def restore_project_version(
    project: Project, revision: EntityRevision, *, user_name: str = "",
    preview_token: str | None = None,
) -> None:
    """Save an exact backup and result, and never publish a partial restore."""
    if revision.project_id != project.pk:
        raise ProjectRestoreConflict("wrong project")
    if preview_token is not None and not valid_preview_token_for_revision(
        preview_token, project.pk, revision.pk,
    ):
        raise ProjectRestorePreviewChanged("preview does not match the selected version")
    if preview_token is None and _is_internal_revision(revision):
        raise ProjectRestoreConflict("internal revisions are not project versions")
    try:
        with transaction.atomic():
            lock_crop_project(project.pk)
            if preview_token is not None:
                revision = _locked_preview_revision(project, revision.pk)
            current, state, geometry_known = _restore_states(
                project, revision, lock=True, bounded=preview_token is not None,
            )
            target = _validated_target(project, state, current, geometry_known=geometry_known)
            if preview_token is not None:
                effective = _effective_target(state, current, target)
                expected = restore_preview_token(project.pk, revision.pk, current, effective)
                if not constant_time_compare(preview_token, expected):
                    raise ProjectRestorePreviewChanged("preview no longer matches the project")
            record_project_checkpoint(
                project, current, user_name=user_name,
                action=EntityRevision.ACTION_UPDATED, automatic_backup=True,
            )
            apply_project_state(project, state, current, validated_target=target)
            result = capture_project_state(project)
            record_restored_crops(project, current, result, user_name=user_name)
            record_project_checkpoint(
                project, result, user_name=user_name, restore_from=current,
            )
    except (IntegrityError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise ProjectRestoreConflict("incompatible historical state") from exc
