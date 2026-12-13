"""Remove a permanently deleted account from project history (#2307).

History keeps what happened and when. A deleted account's identity goes:
its account links and the label recorded with them are cleared, and the
account's numeric id is removed from the entity snapshots. Only exact account
references are used; a recorded label is never matched against a name. See
docs/account-deletion.md.
"""

from collections.abc import Iterable
from functools import cache
from typing import Any

from django.contrib.auth import get_user_model
from django.db.models import Q, TextField
from django.db.models.functions import Cast

from farm.models import BatchOperation, EntityRevision, ProjectRevision

from .project_restore import CHECKPOINT_KEY, PROJECT_STATE_MODELS
from .records import _ENTITY_TYPE_LABELS

_CHUNK_SIZE = 500


@cache
def account_reference_fields() -> dict[str, tuple[str, ...]]:
    """Map each history entity type to the snapshot keys that hold an account id."""
    user_model = get_user_model()
    models = {**dict(PROJECT_STATE_MODELS), **_ENTITY_TYPE_LABELS}
    fields: dict[str, tuple[str, ...]] = {}
    for model, label in models.items():
        attnames = tuple(
            field.attname for field in model._meta.concrete_fields
            if field.remote_field is not None and field.remote_field.model is user_model
        )
        if attnames:
            fields[label] = attnames
    return fields


def _mentions_number(user_id: int) -> Q:
    """Cheap SQL pre-filter: the JSON text contains the account id's digits.

    It may also match other numbers that contain those digits; the rows it
    returns are then checked key by key, so only exact account ids are cleared.
    """
    return Q(snapshot_text__contains=str(user_id))


def _clear_account_ids(row: Any, attnames: Iterable[str], user_id: int) -> bool:
    if not isinstance(row, dict):
        return False
    changed = False
    for attname in attnames:
        if row.get(attname) == user_id:
            row[attname] = None
            changed = True
    return changed


def _scrub_entity_snapshots(user_id: int) -> None:
    fields = account_reference_fields()
    condition = Q(pk__in=[])
    for label, attnames in fields.items():
        for attname in attnames:
            condition |= Q(entity_type=label, **{f'snapshot__{attname}': user_id})
    changed: list[EntityRevision] = []
    for revision in EntityRevision.objects.filter(condition).only(
        'id', 'entity_type', 'snapshot',
    ).iterator(chunk_size=_CHUNK_SIZE):
        if _clear_account_ids(revision.snapshot, fields[revision.entity_type], user_id):
            changed.append(revision)
        if len(changed) >= _CHUNK_SIZE:
            EntityRevision.objects.bulk_update(changed, ['snapshot'])
            changed = []
    if changed:
        EntityRevision.objects.bulk_update(changed, ['snapshot'])


def _scrub_checkpoints(user_id: int) -> None:
    """Scrub every retained checkpoint, including projects the account left long ago."""
    fields = account_reference_fields()
    checkpoints = EntityRevision.objects.filter(
        entity_type='project', snapshot__has_key=CHECKPOINT_KEY,
    ).annotate(snapshot_text=Cast('snapshot', TextField())).filter(
        _mentions_number(user_id),
    ).only('id', 'snapshot')
    for revision in checkpoints.iterator(chunk_size=50):
        state = revision.snapshot.get(CHECKPOINT_KEY)
        if not isinstance(state, dict):
            continue
        changed = False
        for label, attnames in fields.items():
            rows = state.get(label)
            if not isinstance(rows, dict):
                continue
            for row in rows.values():
                changed = _clear_account_ids(row, attnames, user_id) or changed
        if changed:
            EntityRevision.objects.filter(pk=revision.pk).update(snapshot=revision.snapshot)


def _scrub_legacy_project_revisions(user_id: int) -> None:
    """Clear the account id from drain-only ``ProjectRevision`` snapshots.

    Their snapshot maps a table name to a list of ``values()`` rows. Nothing
    restores from them, so every account column of any listed row is cleared.
    """
    attnames = {name for names in account_reference_fields().values() for name in names}
    revisions = ProjectRevision.objects.annotate(
        snapshot_text=Cast('snapshot', TextField()),
    ).filter(_mentions_number(user_id)).only('id', 'snapshot').iterator(chunk_size=20)
    for revision in revisions:
        snapshot = revision.snapshot
        if not isinstance(snapshot, dict):
            continue
        changed = False
        for rows in snapshot.values():
            if not isinstance(rows, list):
                continue
            for row in rows:
                changed = _clear_account_ids(row, attnames, user_id) or changed
        if changed:
            ProjectRevision.objects.filter(pk=revision.pk).update(snapshot=snapshot)


def erase_account_from_project_history(user_id: int) -> None:
    """Remove the account's identity from history while keeping the recorded events.

    Call inside the finalization transaction, before the account row is
    deleted. Every store is searched for the exact account id, not only the
    account's current projects.

    :param user_id: Primary key of the account being deleted.
    :return: None.
    """
    EntityRevision.objects.filter(actor_account_id=user_id).update(
        actor_account=None, user_name='',
    )
    # Revisions of the account's own operations carry its label even when the
    # account link itself could not be verified at write time.
    EntityRevision.objects.filter(batch_operation__initiated_by_id=user_id).update(user_name='')
    BatchOperation.objects.filter(initiated_by_id=user_id).update(
        initiated_by=None, user_name='',
    )
    _scrub_entity_snapshots(user_id)
    _scrub_checkpoints(user_id)
    _scrub_legacy_project_revisions(user_id)
