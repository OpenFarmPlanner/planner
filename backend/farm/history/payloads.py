"""Entry payloads for the crop history endpoints."""

import re
from typing import Any

from django.contrib.auth import get_user_model

from farm.common.serializer_fields import NEUTRAL_MEMBER_LABEL, token_member_label
from farm.models import EntityRevision

from .records import _build_entity_revision_changes

_EMAIL_PATTERN = re.compile(r'\S+@\S+')


def _member_safe_actor_labels(rows: list[EntityRevision]) -> dict[int, str | None]:
    """Actor labels that name members without revealing an email address (#2746).

    The label stored with a revision is the member's name, or the email address
    of a member without a name. A recorded account yields the current name or
    the neutral member label; an older row without an account keeps its stored
    label unless that is an address.
    """
    account_ids = {row.actor_account_id for row in rows if row.actor_account_id}
    users = get_user_model().objects.in_bulk(account_ids)
    labels: dict[int, str | None] = {}
    for row in rows:
        user = users.get(row.actor_account_id)
        if user is not None:
            labels[row.pk] = token_member_label(user)
        elif row.user_name and _EMAIL_PATTERN.search(row.user_name):
            labels[row.pk] = NEUTRAL_MEMBER_LABEL
        else:
            labels[row.pk] = row.user_name or None
    return labels


def build_crop_history_payload(
    rows: list[EntityRevision],
    *,
    label_crop_in_summary: bool = False,
    hide_member_emails: bool = False,
) -> list[dict[str, Any]]:
    """Turn crop revisions into `CropHistoryEntrySerializer` input.

    `rows` must be ordered newest first. Each entry is diffed against the next
    older revision *of the same crop*, so both the single-crop list and the
    global list (which interleaves crops) work. The global list sets
    `label_crop_in_summary` because its entries span several crops. Responses
    for an API token or MCP connection set `hide_member_emails`.
    """
    actor_labels = _member_safe_actor_labels(rows) if hide_member_emails else None
    current_revision_id = rows[0].id if rows else None
    payload: list[dict[str, Any]] = []

    for index, row in enumerate(rows):
        actor_label = actor_labels[row.pk] if actor_labels is not None else row.user_name or None
        summary = ', '.join(row.changed_fields[:5]) if row.changed_fields else 'snapshot'
        previous_snapshot = next(
            (
                candidate.snapshot
                for candidate in rows[index + 1:]
                if candidate.object_id == row.object_id
            ),
            None,
        )
        payload.append({
            'history_id': row.id,
            'crop_id': row.object_id,
            'history_date': row.created_at,
            'history_type': 'snapshot',
            'history_user': actor_label,
            'summary': f"Crop #{row.object_id}: {summary}" if label_crop_in_summary else summary,
            'object_type': 'crop',
            'object_display_name': row.display_name or None,
            'action': row.action,
            'actor_label': actor_label,
            'is_current_version': row.id == current_revision_id,
            'changes': _build_entity_revision_changes(
                row.snapshot,
                previous_snapshot,
                row.changed_fields,
            ),
        })

    return payload
