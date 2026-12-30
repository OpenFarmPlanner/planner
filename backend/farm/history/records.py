"""Recording of entity revisions: registry, snapshots, and revision writes."""

import json
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from django.core.serializers.json import DjangoJSONEncoder

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
    CropCompanion,
    CropLoss,
    CropSupplierData,
    CropTaskTemplate,
    EntityRevision,
    Field,
    FieldLayout,
    HarvestAllocation,
    HarvestRecord,
    Location,
    MediaFile,
    NoteAttachment,
    ParcelRotationGroup,
    ParcelRotationMember,
    PlantingPlan,
    Project,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
    format_crop_display_name,
)
from farm.services.growing_methods import load_growing_method_snapshots
from farm.services.timing_windows import load_timing_window_index
from farm.services.usage_capture import observe_entity_revision

from .actors import verified_history_account, verified_revision_account

_internal_versions: ContextVar[bool] = ContextVar('internal_project_versions', default=False)
PROMOTED_CROP_FIELD_CHANGES = '_promoted_crop_field_changes'
HISTORY_RETENTION_DAYS = 30


@contextmanager
def internal_project_versions() -> Iterator[None]:
    """Hide intermediate revisions until their enclosing action has completed."""
    token = _internal_versions.set(True)
    try:
        yield
    finally:
        _internal_versions.reset(token)


_active_batch: ContextVar[BatchOperation | None] = ContextVar('history_batch', default=None)
_revision_actor: ContextVar[str] = ContextVar('history_actor', default='')


def current_revision_batch() -> BatchOperation | None:
    """The operation that owns writes in this request, when there is one."""
    return _active_batch.get()


@contextmanager
def revision_batch(batch: BatchOperation) -> Iterator[None]:
    """Bind nested model/service revision writes to the server-selected operation."""
    token = _active_batch.set(batch)
    try:
        yield
    finally:
        _active_batch.reset(token)


@contextmanager
def revision_actor(user: Any, *, public_label: str = '') -> Iterator[None]:
    """Attribute nested history writes to the action's authenticated user."""
    label = public_label or _user_actor_label(user) or _revision_actor.get()
    token = _revision_actor.set(label[:EntityRevision._meta.get_field('user_name').max_length])
    try:
        yield
    finally:
        _revision_actor.reset(token)


@contextmanager
def system_revision_actor() -> Iterator[None]:
    """Attribute nested history writes to nobody: a change no person made in the project."""
    token = _revision_actor.set('')
    try:
        yield
    finally:
        _revision_actor.reset(token)


# Entity types that participate in per-entity revision history and whole-project
# point-in-time restore, in FK-dependency order (parents before children).
_RESTORABLE_ENTITY_TYPES: list[tuple[type, str]] = [
    (Location, 'location'),
    (Field, 'field'),
    (Bed, 'bed'),
    (ParcelRotationGroup, 'parcel_rotation_group'),
    (ParcelRotationMember, 'parcel_rotation_member'),
    (BedLayout, 'bed_layout'),
    (FieldLayout, 'field_layout'),
    (Supplier, 'supplier'),
    (Crop, 'crop'),
    (CropCompanion, 'crop_companion'),
    (Season, 'season'),
    (PlantingPlan, 'planting_plan'),
    (CropLoss, 'crop_loss'),
    (HarvestRecord, 'harvest_record'),
    (HarvestAllocation, 'harvest_allocation'),
    (Task, 'task'),
    (NoteAttachment, 'note_attachment'),
]

# Additional audit labels retain their persisted spellings. The complete-domain
# registry in project_restore includes these types in dependency order.
_ENTITY_TYPE_LABELS: dict[type, str] = {model: label for model, label in _RESTORABLE_ENTITY_TYPES} | {
    MediaFile: 'media_file',
    SeedPackage: 'seed_package',
    CropSupplierData: 'crop_supplier_data',
    CropTaskTemplate: 'croptasktemplate',
    SeasonPattern: 'seasonpattern',
}


def _canonical_entity_type(entity_type: str) -> str:
    return {'croptasktemplate': 'crop_task_template', 'seasonpattern': 'season_pattern'}.get(
        entity_type, entity_type,
    )


def _entity_type_for(instance) -> str:
    return _ENTITY_TYPE_LABELS.get(type(instance), type(instance).__name__.lower())


def _current_actor_label(request) -> str:
    return _user_actor_label(getattr(request, 'user', None))


def _user_actor_label(user: Any) -> str:
    if not user or not getattr(user, 'is_authenticated', False):
        return ''
    display_name = (getattr(user, 'display_name', '') or '').strip()
    label = (
        display_name or (user.get_full_name() or '').strip()
        or user.email or user.username or ''
    )
    return label[:EntityRevision._meta.get_field('user_name').max_length]


def _serialize_instance(instance) -> dict[str, Any]:
    """Serialize a single model instance's current DB row to a JSON-safe dict."""
    manager = getattr(type(instance), 'all_objects', None) or type(instance)._base_manager
    row = manager.filter(pk=instance.pk).values().first()
    if row is None:
        # Instance has already been deleted from the DB (hard delete) — fall back
        # to its still-populated in-memory field values.
        row = {field.attname: getattr(instance, field.attname) for field in instance._meta.concrete_fields}
    if isinstance(instance, Crop):
        # The crop's own timing windows and growing methods are part of its
        # revision (see Crop.save).
        row['timing_windows'] = instance.timing_window_snapshot()
        row['growing_methods'] = instance.growing_method_snapshot()
    return json.loads(json.dumps(row, cls=DjangoJSONEncoder))


def _serialize_instances_bulk(
    model, pks: list[int], *, project: Project | None = None,
) -> dict[int, dict[str, Any]]:
    """Serialize a batch of model rows to snapshot dicts shaped like ``_serialize_instance``.

    One query for the rows, plus for crops one for their timing windows, one
    for their growing methods and, if there are any, one for the methods' windows.
    """
    if not pks:
        return {}
    manager = getattr(model, 'all_objects', None) or model._base_manager
    queryset = manager.filter(pk__in=pks)
    if project is not None:
        queryset = queryset.filter(project=project)
    rows = list(queryset.values())
    if model is Crop:
        _add_crop_children(rows)
    serialized = json.loads(json.dumps(rows, cls=DjangoJSONEncoder))
    return {int(row['id']): row for row in serialized}


def _add_crop_children(rows: list[dict[str, Any]]) -> None:
    """Add each crop row's own timing windows and growing methods, as ``Crop.save`` records them."""
    crop_ids = [row['id'] for row in rows]
    windows = load_timing_window_index(crop_ids)
    methods = load_growing_method_snapshots(crop_ids)
    for row in rows:
        row['timing_windows'] = [window.snapshot_dict() for window in windows.get(row['id'], [])]
        row['growing_methods'] = methods.get(row['id'], [])


_DECIMAL_REVISION_FIELDS = frozenset({'expected_yield'})


def _parse_revision_decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value if value.is_finite() else None
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        parsed = Decimal(str(value))
        return parsed if parsed.is_finite() else None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            parsed = Decimal(text)
        except InvalidOperation:
            return None
        return parsed if parsed.is_finite() else None
    return None


# Snapshots cut times to milliseconds. A time in the first millisecond of a second is
# written as ".000Z", but as "Z" once a record was restored from its snapshot.
_TIMESTAMP_REVISION_FIELDS = frozenset({'created_at', 'updated_at'})


def _same_revision_value(field: str, left: Any, right: Any) -> bool:
    if left == right:
        return True
    if field in _DECIMAL_REVISION_FIELDS:
        left_dec = _parse_revision_decimal(left)
        right_dec = _parse_revision_decimal(right)
        if left_dec is not None and right_dec is not None:
            return left_dec == right_dec
    if field in _TIMESTAMP_REVISION_FIELDS and isinstance(left, str) and isinstance(right, str):
        return left.replace('.000', '') == right.replace('.000', '')
    return False


def _same_revision_snapshot(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return set(left) == set(right) and all(
        _same_revision_value(field, value, right[field]) for field, value in left.items()
    )


def unchanged_batch_revision(instance, batch: BatchOperation) -> EntityRevision | None:
    """Return a receipt's latest revision only when the current record matches it."""
    revision = EntityRevision.objects.filter(
        project=batch.project, entity_type=_entity_type_for(instance), object_id=instance.pk,
    ).order_by('-id').first()
    if revision is None or revision.batch_operation_id != batch.pk:
        return None
    snapshot = {
        name: value for name, value in revision.snapshot.items() if not name.startswith('_')
    }
    return revision if _same_revision_snapshot(snapshot, _serialize_instance(instance)) else None


REVISION_BOOKKEEPING = frozenset({'updated_at', 'updated_by_id'})


def restored_batch_revision(instance, batch: BatchOperation) -> EntityRevision | None:
    """Return a receipt's revision when every later change was undone and the record matches it.

    Successive checked edits of one record are undone one after another: once the later ones are
    reverted, the record is back at exactly this receipt's result, apart from who saved it when.
    """
    revisions = EntityRevision.objects.filter(
        project=batch.project, entity_type=_entity_type_for(instance), object_id=instance.pk,
    )
    revision = revisions.filter(batch_operation=batch).order_by('-id').first()
    if revision is None:
        return None
    later = revisions.filter(id__gt=revision.id).select_related('batch_operation')
    # Only reverted changes and the checked undos or redos themselves may follow.
    if any(
        later_revision.batch_operation is None
        or (
            later_revision.batch_operation.reverted_at is None
            and not later_revision.batch_operation.context.get('reverted_batch_id')
        )
        for later_revision in later
    ):
        return None

    def comparable(values: dict[str, Any]) -> dict[str, Any]:
        return {
            name: value for name, value in values.items()
            if not name.startswith('_') and name not in REVISION_BOOKKEEPING
        }

    current = comparable(_serialize_instance(instance))
    return revision if _same_revision_snapshot(comparable(revision.snapshot), current) else None


def _diff_changed_fields(previous: dict[str, Any], current: dict[str, Any]) -> list[str]:
    return [
        key for key, value in current.items()
        if key not in {'created_at', 'updated_at'}
        and not _same_revision_value(key, previous.get(key), value)
    ]


def _entity_display_name(instance) -> str:
    if isinstance(instance, Crop):
        return format_crop_display_name(instance.name, instance.variety) or ''
    if isinstance(instance, PlantingPlan):
        crop_label = format_crop_display_name(instance.crop.name, instance.crop.variety) if instance.crop_id else None
        area = instance.bed or instance.parcel or instance.site
        return ' / '.join(part for part in (crop_label, area.name if area else None) if part)
    if isinstance(instance, (CropSupplierData, SeedPackage)):
        return format_crop_display_name(instance.crop.name, instance.crop.variety) if instance.crop_id else ''
    if isinstance(instance, CropCompanion):
        if instance.companion_crop_id:
            partner = instance.companion_crop.name
        elif instance.companion_species_id:
            partner = instance.companion_species.name
        else:
            partner = instance.companion_family_id or instance.companion_text
        return ' / '.join(
            part for part in (instance.crop.name if instance.crop_id else '', partner) if part
        )
    if isinstance(instance, CropLoss):
        return _entity_display_name(instance.planting_plan)
    if isinstance(instance, Task | CropTaskTemplate):
        return instance.title or ''
    if isinstance(instance, Season):
        return instance.label or ''
    return getattr(instance, 'name', None) or ''


def start_batch_operation(
    *,
    project: Project,
    operation_type: str,
    context: dict[str, Any] | None = None,
    user_name: str = '',
    request_id: UUID | None = None,
    initiated_by_id: int | None = None,
) -> BatchOperation:
    """Create a BatchOperation to group the revisions of one cascading action.

    Pass the returned instance as `batch_operation` to every
    `record_entity_revision` / `record_revision` call the action triggers.
    """
    with verified_history_account(project.pk, initiated_by_id) as actor_id:
        return BatchOperation.objects.create(
            project=project,
            operation_type=operation_type,
            context=context or {},
            user_name=user_name or '',
            request_id=request_id,
            initiated_by_id=actor_id,
        )


def record_entity_revision(
    *,
    project: Project,
    entity_type: str,
    object_id: int,
    action: str,
    snapshot: dict[str, Any],
    display_name: str = '',
    changed_fields: list[str] | None = None,
    user_name: str = '',
    batch_operation: BatchOperation | None = None,
    measure_usage: bool = True,
    attribute_actor: bool = True,
) -> EntityRevision:
    if batch_operation is None:
        candidate = _active_batch.get()
        if candidate is not None and candidate.project_id == project.pk:
            batch_operation = candidate
            user_name = user_name or candidate.user_name
    if _internal_versions.get():
        snapshot = {**snapshot, "_project_version_internal": True}
    actor = verified_revision_account(project.pk, batch_operation)
    if changed_fields is None:
        changed_fields = (
            [EntityRevision.ACTION_CREATED] if action == EntityRevision.ACTION_CREATED else []
        )
    with (actor if attribute_actor else nullcontext()) as actor_id:
        revision = EntityRevision.objects.create(
            project=project,
            entity_type=entity_type,
            object_id=object_id,
            action=action,
            display_name=display_name or '',
            snapshot=snapshot,
            changed_fields=changed_fields,
            user_name=user_name or _revision_actor.get(),
            actor_account_id=actor_id,
            batch_operation=batch_operation,
        )
    observe_entity_revision(revision, measure_usage=measure_usage)
    return revision


def record_entity_revisions_bulk(
    *,
    project: Project,
    entries: list[dict[str, Any]],
    user_name: str = '',
    batch_operation: BatchOperation | None = None,
    measure_usage: bool = True,
    attribute_actor: bool = True,
) -> list[EntityRevision]:
    """Insert a batch of EntityRevisions for one project with one bulk_create."""
    if not entries:
        return []
    if batch_operation is None:
        candidate = _active_batch.get()
        if candidate is not None and candidate.project_id == project.pk:
            batch_operation = candidate
            user_name = user_name or candidate.user_name
    internal = _internal_versions.get()
    resolved_user_name = user_name or _revision_actor.get()
    actor = verified_revision_account(project.pk, batch_operation)
    with (actor if attribute_actor else nullcontext()) as actor_id:
        revisions = []
        for entry in entries:
            action = entry['action']
            snapshot = entry['snapshot']
            if internal:
                snapshot = {**snapshot, '_project_version_internal': True}
            changed_fields = entry.get('changed_fields')
            if changed_fields is None:
                changed_fields = (
                    [EntityRevision.ACTION_CREATED]
                    if action == EntityRevision.ACTION_CREATED
                    else []
                )
            revisions.append(EntityRevision(
                project=project,
                entity_type=entry['entity_type'],
                object_id=entry['object_id'],
                action=action,
                display_name=entry.get('display_name') or '',
                snapshot=snapshot,
                changed_fields=changed_fields,
                user_name=resolved_user_name,
                actor_account_id=actor_id,
                batch_operation=batch_operation,
            ))
        created = EntityRevision.objects.bulk_create(revisions, batch_size=500)
    for revision in created:
        observe_entity_revision(revision, measure_usage=measure_usage)
    return created


def record_completed_crop_revision(
    crop: Crop, *, action: str, before: dict[str, Any] | None = None,
    promoted: dict[str, Any] | None = None,
) -> None:
    snapshot = _serialize_instance(crop)
    changed_fields = None if before is None else _diff_changed_fields(before, snapshot)
    if promoted:
        snapshot[PROMOTED_CROP_FIELD_CHANGES] = promoted
        promoted_fields = [
            field for field, values in promoted['fields'].items()
            if values['old_value'] != values['new_value']
        ]
        changed_fields = list(dict.fromkeys([*(changed_fields or []), *promoted_fields]))
    record_entity_revision(
        project=crop.project, entity_type='crop', object_id=crop.pk, action=action,
        snapshot=snapshot, display_name=_entity_display_name(crop), changed_fields=changed_fields,
        measure_usage=before is None or bool(changed_fields),
    )


_ENTITY_HISTORY_IGNORED_FIELDS = {
    'id',
    'created_at',
    'updated_at',
    'deleted_at',
    'project_id',
    'created_by_id',
    'updated_by_id',
    'name_normalized',
    'variety_normalized',
}


def _build_entity_revision_changes(
    snapshot: dict[str, Any],
    previous_snapshot: dict[str, Any] | None,
    changed_fields: list[str] | None,
) -> list[dict[str, Any]]:
    """Build displayable field changes from entity revision snapshots."""
    if not isinstance(snapshot, dict):
        return []

    if not isinstance(changed_fields, list):
        changed_fields = []

    promoted = snapshot.get(PROMOTED_CROP_FIELD_CHANGES, {}).get('fields', {})
    changes: list[dict[str, Any]] = []
    for field in changed_fields:
        if field in _ENTITY_HISTORY_IGNORED_FIELDS:
            continue
        if field == EntityRevision.ACTION_CREATED:
            changes.append({
                'field': field,
                'old_value': None,
                'new_value': True,
            })
            continue
        if field not in snapshot:
            continue

        if field in promoted:
            changes.append({'field': field, **promoted[field]})
            continue

        old_value = previous_snapshot.get(field) if isinstance(previous_snapshot, dict) else None
        changes.append({
            'field': field,
            'old_value': old_value,
            'new_value': snapshot.get(field),
        })

    return changes
