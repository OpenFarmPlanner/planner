"""Internal moderator-only notes on a crop-library contribution (#3166).

Stored in their own table (``PublicCropChangeProposalInternalNote``) so
contributor-facing message thread queries can never leak a note.

- Plain text, at most ``MESSAGE_MAX_LENGTH`` characters, stored verbatim apart
  from outer whitespace, never translated and never edited.
- Only active moderators in a signed-in browser session can read, write or
  delete their own note. Contributors, project admins, other users, API tokens
  and MCP connections receive neither note content nor note counts.
- A note changes neither status, values, revision nor queue position, and does
  not block a single decision.
- Read-only when the contribution is withdrawn, merged or closed.
- Deleted with the contribution and when the contributor's account is
  permanently deleted; kept with ``author=None`` when a moderator's account is
  deleted.
"""

from __future__ import annotations

from typing import Any

from django.db import transaction
from django.db.models import Count, IntegerField, OuterRef, QuerySet, Subquery, Value
from django.db.models.functions import Coalesce
from django.utils import timezone

from crops.moderator_services import moderator_team_name
from crops.permissions import public_library_moderator_users
from farm.models import (
    PublicCropChangeProposal,
    PublicCropChangeProposalInternalNote,
)
from farm.services.contribution_messages import (
    CLOSED_STATUSES,
    MESSAGE_MAX_LENGTH,
    ContributionMessageError,
    _lock_proposal,
    _moderator_name,
    clean_message_body,
)

Note = PublicCropChangeProposalInternalNote
Proposal = PublicCropChangeProposal

AUTHOR_STATE_ACTIVE = 'active'
AUTHOR_STATE_FORMER = 'former_moderator'
AUTHOR_STATE_DELETED = 'deleted'


class InternalNotePermissionError(Exception):
    """Raised when a moderator tries to delete another moderator's note."""


# --- Queries ------------------------------------------------------------------

def annotate_internal_note_count(
    queryset: QuerySet[PublicCropChangeProposal],
) -> QuerySet[PublicCropChangeProposal]:
    """Attach ``internal_note_count`` as a single correlated subquery."""
    counts = (
        Note.objects.filter(proposal=OuterRef('pk'))
        .values('proposal')
        .annotate(total=Count('pk'))
        .values('total')
    )
    return queryset.annotate(
        internal_note_count=Coalesce(
            Subquery(counts[:1], output_field=IntegerField()),
            Value(0),
        ),
    )


def _proposal_notes(proposal: PublicCropChangeProposal) -> list[Note]:
    return list(
        Note.objects.filter(proposal=proposal)
        .select_related('author__public_profile', 'author__public_library_moderator_profile')
        .order_by('created_at', 'id'),
    )


def _active_moderator_ids(notes: list[Note]) -> set[int]:
    author_ids = {note.author_id for note in notes if note.author_id is not None}
    if not author_ids:
        return set()
    return set(
        public_library_moderator_users()
        .filter(pk__in=author_ids)
        .values_list('pk', flat=True),
    )


def _serialize_note(
    note: Note,
    *,
    viewer: Any,
    proposal_status: str,
    active_ids: set[int],
) -> dict[str, Any]:
    viewer_id = getattr(viewer, 'pk', None)
    is_self = note.author_id is not None and note.author_id == viewer_id
    if note.author_id is None or note.author is None:
        author_state = AUTHOR_STATE_DELETED
        author_id = None
        author_label = ''
    elif note.author_id in active_ids:
        author_state = AUTHOR_STATE_ACTIVE
        author_id = note.author_id
        author_label = moderator_team_name(note.author)
    else:
        author_state = AUTHOR_STATE_FORMER
        author_id = None
        author_label = ''
    return {
        'id': note.pk,
        'author_state': author_state,
        'author_id': author_id,
        'author_label': author_label,
        'is_self': is_self,
        'body': note.body,
        'created_at': note.created_at,
        'can_delete': is_self and proposal_status not in CLOSED_STATUSES,
    }


def _notes_payload(proposal: PublicCropChangeProposal, viewer: Any) -> dict[str, Any]:
    notes = _proposal_notes(proposal)
    active_ids = _active_moderator_ids(notes)
    return {
        'contribution': proposal.pk,
        'status': proposal.status,
        'can_write': proposal.status not in CLOSED_STATUSES,
        'max_length': MESSAGE_MAX_LENGTH,
        'notes': [
            _serialize_note(
                note,
                viewer=viewer,
                proposal_status=proposal.status,
                active_ids=active_ids,
            )
            for note in notes
        ],
    }


def list_internal_notes(*, proposal_id: int | str, user: Any) -> dict[str, Any]:
    """Return all internal notes of a contribution and clear the caller's unread notice."""
    proposal = Proposal.objects.get(pk=proposal_id)
    resolve_internal_note_notifications_for_user(proposal.pk, user.pk)
    return _notes_payload(proposal, user)


def add_internal_note(*, proposal_id: int | str, user: Any, body: Any) -> dict[str, Any]:
    """Store a new internal note without altering the proposal, and notify colleagues."""
    text = clean_message_body(body)
    with transaction.atomic():
        proposal = _lock_proposal(pk=proposal_id)
        if proposal.status in CLOSED_STATUSES:
            raise ContributionMessageError(
                'contribution_notes_closed',
                (
                    'This contribution was withdrawn, merged or closed; '
                    'its internal notes are read-only.'
                ),
            )
        Note.objects.create(proposal=proposal, author=user, body=text)
        notify_moderators_of_internal_note(proposal, sender=user)
        resolve_internal_note_notifications_for_user(proposal.pk, user.pk)
        return _notes_payload(proposal, user)


def delete_internal_note(
    *, proposal_id: int | str, note_id: int | str, user: Any,
) -> dict[str, Any]:
    """Delete the caller's own internal note unless the contribution is read-only."""
    with transaction.atomic():
        proposal = _lock_proposal(pk=proposal_id)
        if proposal.status in CLOSED_STATUSES:
            raise ContributionMessageError(
                'contribution_notes_closed',
                (
                    'This contribution was withdrawn, merged or closed; '
                    'its internal notes are read-only.'
                ),
            )
        note = Note.objects.filter(pk=note_id, proposal=proposal).first()
        if note is None:
            raise Note.DoesNotExist()
        if note.author_id != user.pk:
            raise InternalNotePermissionError()
        note.delete()
        return _notes_payload(proposal, user)


# --- Lifecycle & export -------------------------------------------------------

def erase_internal_notes_of_contributor(user_id: int) -> None:
    """Delete internal notes written on a permanently deleted contributor's contributions.

    Notes written by this user as a moderator on *other* contributors'
    contributions stay with ``author=None`` via ``on_delete=SET_NULL``.
    """
    notes = Note.objects.filter(proposal__proposed_by_id=user_id)
    proposal_ids = set(notes.values_list('proposal_id', flat=True))
    notes.delete()
    if proposal_ids:
        resolve_internal_note_notifications_for_proposals(proposal_ids)


def exported_internal_notes_of_account(user: Any) -> list[dict[str, Any]]:
    """The account's own written internal notes for the self-service data export.

    Never includes notes other moderators wrote about the user's contributions.
    """
    return [
        {
            'id': note.pk,
            'contribution_id': note.proposal_id,
            'body': note.body,
            'created_at': note.created_at.isoformat(),
        }
        for note in Note.objects.filter(author=user).order_by('created_at', 'id')
    ]


# --- Notifications ------------------------------------------------------------

def notify_moderators_of_internal_note(
    proposal: PublicCropChangeProposal, *, sender: Any,
) -> None:
    """At most one unread internal-note notification per contribution and moderator.

    Never contains the note text.
    """
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update
    from notifications.services import create_notification

    unread = {
        row.recipient_id: row
        for row in Notification.objects.filter(
            notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
            target_type=Notification.TARGET_CONTRIBUTION,
            target_id=proposal.pk,
            is_read=False,
        )
    }
    now = timezone.now()
    for moderator in public_library_moderator_users().select_related('project_settings'):
        if moderator.pk == getattr(sender, 'pk', None):
            continue
        name = _moderator_name(proposal, moderator)
        row = unread.get(moderator.pk)
        if row is not None:
            row.created_at = now
            row.context = {**row.context, 'name': name}
            row.save(update_fields=['created_at', 'context'])
            schedule_notification_update(moderator.pk, row.pk)
            continue
        create_notification(
            recipient=moderator,
            notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
            message=f'New internal note on the contribution "{name}".',
            context={'name': name, 'kind': proposal.kind, 'proposal': str(proposal.pk)},
            target_type=Notification.TARGET_CONTRIBUTION,
            target_id=proposal.pk,
        )


def resolve_internal_note_notifications_for_user(proposal_id: int, user_id: int) -> None:
    """Mark one moderator's unread internal-note notification of the contribution as read."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    unread = Notification.objects.filter(
        recipient_id=user_id,
        notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
        target_type=Notification.TARGET_CONTRIBUTION,
        target_id=proposal_id,
        is_read=False,
    )
    if unread.update(is_read=True):
        schedule_notification_update(user_id, None)


def resolve_internal_note_notifications_for_proposals(proposal_ids: set[int]) -> None:
    """Mark unread internal-note notifications for deleted notes as read."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    unread = Notification.objects.filter(
        notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
        target_type=Notification.TARGET_CONTRIBUTION,
        target_id__in=proposal_ids,
        is_read=False,
    )
    recipient_ids = list(unread.values_list('recipient_id', flat=True).distinct())
    if not recipient_ids:
        return
    unread.update(is_read=True)
    for recipient_id in recipient_ids:
        schedule_notification_update(recipient_id, None)
