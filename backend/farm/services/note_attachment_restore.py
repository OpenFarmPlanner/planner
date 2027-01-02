"""Bring back a single deleted note photo from its deletion revision (#3450)."""

from typing import Any

from django.contrib.auth import get_user_model
from django.core.files.storage import default_storage
from django.db import transaction

from farm.history import _serialize_instance, record_entity_revision
from farm.history.project_restore import ensure_project_checkpoint
from farm.models import EntityRevision, NoteAttachment, Project
from farm.services.crop_inheritance import lock_crop_project
from farm.services.seasonal_harvest import scope_plans_for_documentation

MAX_ATTACHMENTS_PER_NOTE = 10


class NoteAttachmentNotRestorable(Exception):
    """No deleted photo the caller may document, or its image is gone."""


class NoteAttachmentLimitReached(Exception):
    """The note already holds the maximum number of photos."""


def _deleted_snapshot(project: Project, attachment_id: int) -> dict[str, Any]:
    revision = (
        EntityRevision.objects
        .filter(project=project, entity_type='note_attachment', object_id=attachment_id)
        .order_by('-created_at', '-id')
        .first()
    )
    if revision is None or revision.action != EntityRevision.ACTION_DELETED:
        raise NoteAttachmentNotRestorable
    return {
        field.attname: revision.snapshot.get(field.attname)
        for field in NoteAttachment._meta.concrete_fields
    }


def restore_note_attachment(
    project: Project, attachment_id: int, *, season_id: int | None, user_name: str,
) -> NoteAttachment:
    """Restore the photo with its identity, caption and place in the list.

    A photo that is there again is returned unchanged, so a repeated request
    never duplicates it. The season rules are those of deleting.
    """
    with transaction.atomic():
        lock_crop_project(project.pk)
        plans = scope_plans_for_documentation(project.pk, season_id)
        existing = NoteAttachment.objects.filter(project=project, pk=attachment_id).first()
        if existing is not None:
            if not plans.filter(pk=existing.planting_plan_id).exists():
                raise NoteAttachmentNotRestorable
            return existing

        row = _deleted_snapshot(project, attachment_id)
        if not plans.filter(pk=row['planting_plan_id']).exists():
            raise NoteAttachmentNotRestorable
        if not row['image'] or not default_storage.exists(row['image']):
            raise NoteAttachmentNotRestorable
        note = NoteAttachment.objects.filter(planting_plan_id=row['planting_plan_id'])
        if note.count() >= MAX_ATTACHMENTS_PER_NOTE:
            raise NoteAttachmentLimitReached

        for column in ('created_by_id', 'updated_by_id'):
            if not get_user_model().objects.filter(pk=row[column]).exists():
                row[column] = None
        ensure_project_checkpoint(project, user_name=user_name)
        NoteAttachment.objects.bulk_create([NoteAttachment(**row)])
        # bulk_create stamps the auto timestamps anew; the list is ordered by them.
        restored = NoteAttachment.objects.filter(pk=attachment_id)
        restored.update(created_at=row['created_at'], updated_at=row['updated_at'])
        attachment = restored.get()
        record_entity_revision(
            project=project,
            entity_type='note_attachment',
            object_id=attachment.pk,
            action=EntityRevision.ACTION_RESTORED,
            snapshot=_serialize_instance(attachment),
            user_name=user_name,
        )
        return attachment
