"""Private messages between a contributor and the moderators on one contribution (#2753).

A moderator may ask a question on a pending contribution before deciding it,
and the contributor may reply once a moderator asked or decided. The thread
is a short exchange on one contribution, not a chat:

- Plain text, at most ``MESSAGE_MAX_LENGTH`` characters, stored verbatim apart
  from outer whitespace and never translated. Messages cannot be edited or
  deleted after sending.
- Only the contributor and moderators read or send them, through browser
  sessions only: no API token, MCP client or project admin reaches a thread.
- The list also holds the moderator's decision at its place in time: always
  for a partial approval, otherwise only when it came with a note.
- A message never changes the contribution's status, values or revision. The
  proposal row is only locked (``SELECT ... FOR UPDATE``), like a decision,
  withdrawal or merge locks it, so a message and such an action are
  serialized: a contributor's reply after a withdrawal or merge is refused, a
  moderator's question after a decision becomes a message after the decision.
- A contributor reply stays unhandled until a moderator answers, marks it as
  done or reopens the contribution; while unhandled it is listed under "New
  replies" and blocks bulk approval, as an open question does.
- A contributor may send at most ``CONTRIBUTOR_STREAK_LIMIT`` messages in a
  row without a moderator message in between.

See docs/account-trust-levels.md ("Messages on a contribution").
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from django.db import transaction
from django.db.models import Exists, OuterRef, QuerySet, Subquery
from django.utils import timezone

from accounts.public_identity import get_public_user_label
from farm.models import (
    PublicCropChangeProposal,
    PublicCropChangeProposalMessage,
    format_crop_display_name,
)

Message = PublicCropChangeProposalMessage
Proposal = PublicCropChangeProposal

# The same bound as the moderator's review note (#2422).
MESSAGE_MAX_LENGTH = 2000
CONTRIBUTOR_STREAK_LIMIT = 5

# Contributions whose thread is read-only.
CLOSED_STATUSES = frozenset({
    Proposal.STATUS_WITHDRAWN, Proposal.STATUS_MERGED, Proposal.STATUS_CLOSED,
})
# Contributions without a moderator decision.
UNDECIDED_STATUSES = frozenset({Proposal.STATUS_PENDING, Proposal.STATUS_LIVE})

STATE_QUESTION_OPEN = 'question_open'
STATE_REPLY_RECEIVED = 'reply_received'
STATE_REPLY_HANDLED = 'reply_handled'

# Why a bulk approval leaves a proposal to single review (#2394 vocabulary).
BULK_BLOCKER_QUESTION_OPEN = STATE_QUESTION_OPEN
BULK_BLOCKER_REPLY_UNREAD = 'reply_unread'

REPLY_CLOSED = 'closed'
REPLY_NOT_AVAILABLE = 'not_available'
REPLY_LIMIT_REACHED = 'limit_reached'

ENTRY_MESSAGE = 'message'
ENTRY_DECISION = 'decision'

_DECISION_STATUSES = frozenset({
    Proposal.STATUS_APPROVED, Proposal.STATUS_PARTIALLY_APPROVED, Proposal.STATUS_REJECTED,
})


class ContributionMessageError(Exception):
    """A message the current state does not allow; ``field`` names the refused input."""

    def __init__(
        self, code: str, detail: str, *, status_code: int = 409, field: str | None = None,
        **context: Any,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.field = field
        self.context = context


@dataclass(frozen=True)
class ThreadSummary:
    """Latest message role and whether a contributor reply waits for a moderator."""

    last_role: str | None
    has_unhandled_reply: bool

    def state(self, proposal_status: str) -> str | None:
        """``question_open``, ``reply_received``, ``reply_handled`` or ``None``."""
        if self.has_unhandled_reply:
            return STATE_REPLY_RECEIVED
        if self.last_role == Message.ROLE_CONTRIBUTOR:
            return STATE_REPLY_HANDLED
        if self.last_role == Message.ROLE_MODERATOR and proposal_status == Proposal.STATUS_PENDING:
            return STATE_QUESTION_OPEN
        return None

    def bulk_blocker(self, proposal_status: str) -> str | None:
        state = self.state(proposal_status)
        if state == STATE_QUESTION_OPEN:
            return BULK_BLOCKER_QUESTION_OPEN
        if state == STATE_REPLY_RECEIVED:
            return BULK_BLOCKER_REPLY_UNREAD
        return None


# --- Queries ---------------------------------------------------------------

def _unhandled_replies() -> QuerySet[Message]:
    return Message.objects.filter(author_role=Message.ROLE_CONTRIBUTOR, handled_at__isnull=True)


def annotate_thread_summary(
    queryset: QuerySet[PublicCropChangeProposal],
) -> QuerySet[PublicCropChangeProposal]:
    """Add ``thread_last_role`` and ``thread_has_unhandled_reply`` as two subqueries."""
    latest = Message.objects.filter(proposal=OuterRef('pk')).order_by('-created_at', '-id')
    return queryset.annotate(
        thread_last_role=Subquery(latest.values('author_role')[:1]),
        thread_has_unhandled_reply=Exists(_unhandled_replies().filter(proposal=OuterRef('pk'))),
    )


def annotated_summary(proposal: PublicCropChangeProposal) -> ThreadSummary:
    """The summary of a proposal loaded through :func:`annotate_thread_summary`."""
    return ThreadSummary(
        last_role=getattr(proposal, 'thread_last_role', None),
        has_unhandled_reply=bool(getattr(proposal, 'thread_has_unhandled_reply', False)),
    )


def thread_summaries(proposal_ids: Iterable[int]) -> dict[int, ThreadSummary]:
    """The summary of each proposal in two queries, whatever the number of proposals."""
    ids = list(proposal_ids)
    if not ids:
        return {}
    unhandled = set(
        _unhandled_replies().filter(proposal_id__in=ids).values_list('proposal_id', flat=True),
    )
    last_roles: dict[int, str] = {}
    rows = (
        Message.objects.filter(proposal_id__in=ids)
        .order_by('proposal_id', 'created_at', 'id')
        .values_list('proposal_id', 'author_role')
    )
    for proposal_id, role in rows:
        last_roles[proposal_id] = role
    return {
        proposal_id: ThreadSummary(last_roles.get(proposal_id), proposal_id in unhandled)
        for proposal_id in ids
    }


def thread_bulk_blocker(proposal: PublicCropChangeProposal) -> str | None:
    """Why a bulk approval must leave ``proposal`` to single review, from its thread."""
    return thread_summaries([proposal.pk])[proposal.pk].bulk_blocker(proposal.status)


def new_replies_queryset(
    queryset: QuerySet[PublicCropChangeProposal],
) -> QuerySet[PublicCropChangeProposal]:
    """Contributions of any open status whose latest message is an unhandled reply.

    Withdrawn and merged contributions are read-only and never listed. Oldest
    waiting reply first, like the pending queue.
    """
    first_unhandled = (
        _unhandled_replies().filter(proposal=OuterRef('pk')).order_by('created_at', 'id')
    )
    return (
        queryset
        .exclude(status__in=CLOSED_STATUSES)
        .filter(Exists(_unhandled_replies().filter(proposal=OuterRef('pk'))))
        .annotate(thread_reply_waiting_since=Subquery(first_unhandled.values('created_at')[:1]))
        .order_by('thread_reply_waiting_since', 'id')
    )


# --- Reading a thread -------------------------------------------------------

def _author_label(message: Message, viewer: Any) -> tuple[str | None, bool]:
    is_self = message.author_id is not None and message.author_id == getattr(viewer, 'pk', None)
    return (get_public_user_label(message.author) or None, is_self)


def _decision_entry(proposal: PublicCropChangeProposal) -> dict[str, Any] | None:
    """The moderator's decision at its place in time.

    A partial approval always has one, with the outcome per field group (#3233).
    A complete decision has one only with a note; its status says the rest.
    """
    if proposal.status not in _DECISION_STATUSES or proposal.reviewed_at is None:
        return None
    # Imported late: ``contributions`` reaches back here through the proposal services.
    from farm.services.contributions import decision_group_outcomes

    partial = proposal.status == Proposal.STATUS_PARTIALLY_APPROVED
    if not partial and not proposal.review_note:
        return None
    return {
        'id': None,
        'kind': ENTRY_DECISION,
        'author_role': Message.ROLE_MODERATOR,
        'author_label': get_public_user_label(proposal.reviewed_by) or None,
        'is_self': False,
        'status': proposal.status,
        'body': proposal.review_note,
        'groups': decision_group_outcomes(proposal) if partial else [],
        'created_at': proposal.reviewed_at,
        'handled': True,
    }


def _message_entry(
    message: Message, viewer: Any, *, as_moderator: bool = False,
) -> dict[str, Any]:
    label, is_self = _author_label(message, viewer)
    entry: dict[str, Any] = {
        'id': message.pk,
        'kind': ENTRY_MESSAGE,
        'author_role': message.author_role,
        'author_label': label,
        'is_self': is_self,
        'status': None,
        'body': message.body,
        'created_at': message.created_at,
        'handled': (
            message.author_role != Message.ROLE_CONTRIBUTOR or message.handled_at is not None
        ),
    }
    # Only the moderators' session thread sees the contributor's account number
    # (or None for a deleted account); moderator labels stay as they are (#3159).
    if as_moderator and message.author_role == Message.ROLE_CONTRIBUTOR:
        entry['author_id'] = message.author_id
    return entry


def _thread_messages(proposal: PublicCropChangeProposal) -> list[Message]:
    return list(
        Message.objects.filter(proposal=proposal)
        .select_related('author__public_profile')
        .order_by('created_at', 'id'),
    )


def _contributor_streak(messages: Sequence[Message]) -> int:
    streak = 0
    for message in reversed(messages):
        if message.author_role != Message.ROLE_CONTRIBUTOR:
            break
        streak += 1
    return streak


def _reply_unavailable_reason(
    proposal: PublicCropChangeProposal, messages: Sequence[Message],
) -> str | None:
    """Why the contributor cannot reply now, or ``None`` when they can."""
    if proposal.status in CLOSED_STATUSES:
        return REPLY_CLOSED
    asked = any(message.author_role == Message.ROLE_MODERATOR for message in messages)
    if proposal.status in UNDECIDED_STATUSES and not asked:
        return REPLY_NOT_AVAILABLE
    if _contributor_streak(messages) >= CONTRIBUTOR_STREAK_LIMIT:
        return REPLY_LIMIT_REACHED
    return None


def _thread_payload(
    proposal: PublicCropChangeProposal,
    messages: Sequence[Message],
    viewer: Any,
    *,
    as_moderator: bool,
) -> dict[str, Any]:
    entries = [
        _message_entry(message, viewer, as_moderator=as_moderator)
        for message in messages
    ]
    decision = _decision_entry(proposal)
    if decision is not None:
        entries.append(decision)
    entries.sort(key=lambda entry: (entry['created_at'], entry['kind'] == ENTRY_MESSAGE))
    summary = ThreadSummary(
        last_role=messages[-1].author_role if messages else None,
        has_unhandled_reply=any(
            message.author_role == Message.ROLE_CONTRIBUTOR and message.handled_at is None
            for message in messages
        ),
    )
    payload: dict[str, Any] = {
        'contribution': proposal.pk,
        'status': proposal.status,
        'entries': entries,
        'state': summary.state(proposal.status),
        'max_length': MESSAGE_MAX_LENGTH,
    }
    if as_moderator:
        payload['can_send'] = proposal.status not in CLOSED_STATUSES
        payload['has_unhandled_reply'] = summary.has_unhandled_reply
    else:
        reason = _reply_unavailable_reason(proposal, messages)
        payload['can_reply'] = reason is None
        payload['reply_unavailable_reason'] = reason
        payload['streak_limit'] = CONTRIBUTOR_STREAK_LIMIT
    return payload


def own_contribution(user: Any, proposal_id: int | str) -> PublicCropChangeProposal:
    """The user's own contribution, or ``DoesNotExist`` for anyone else's."""
    return (
        Proposal.objects
        .select_related('reviewed_by__public_profile')
        .get(pk=proposal_id, proposed_by=user)
    )


def moderated_contribution(proposal_id: int | str) -> PublicCropChangeProposal:
    return (
        Proposal.objects
        .select_related('proposed_by__project_settings', 'reviewed_by__public_profile')
        .get(pk=proposal_id)
    )


def contributor_thread(proposal: PublicCropChangeProposal, user: Any) -> dict[str, Any]:
    return _thread_payload(proposal, _thread_messages(proposal), user, as_moderator=False)


def moderator_thread(proposal: PublicCropChangeProposal, user: Any) -> dict[str, Any]:
    return _thread_payload(proposal, _thread_messages(proposal), user, as_moderator=True)


# --- Writing ------------------------------------------------------------------

def clean_message_body(value: Any) -> str:
    """The message text, verbatim apart from outer whitespace; refused at the ``body`` field."""
    if not isinstance(value, str) or '\x00' in value:
        raise ContributionMessageError(
            'invalid_message', 'The message must be text.', status_code=400, field='body',
        )
    body = value.strip()
    if not body:
        raise ContributionMessageError(
            'message_required', 'Write a message.', status_code=400, field='body',
        )
    if len(body) > MESSAGE_MAX_LENGTH:
        raise ContributionMessageError(
            'message_too_long',
            f'A message may have at most {MESSAGE_MAX_LENGTH} characters.',
            status_code=400,
            field='body',
            max_length=MESSAGE_MAX_LENGTH,
        )
    return body


def _lock_proposal(**lookup: Any) -> PublicCropChangeProposal:
    """The proposal row locked like a decision, withdrawal or merge locks it."""
    proposal = (
        Proposal.objects
        .select_for_update(of=('self',))
        .select_related('public_crop', 'proposed_by', 'reviewed_by__public_profile')
        .filter(**lookup)
        .first()
    )
    if proposal is None:
        raise Proposal.DoesNotExist()
    return proposal


def _mark_replies_handled(proposal: PublicCropChangeProposal, user: Any) -> int:
    return _unhandled_replies().filter(proposal=proposal).update(
        handled_at=timezone.now(), handled_by=user,
    )


def send_contributor_message(*, proposal_id: int | str, user: Any, body: Any) -> dict[str, Any]:
    """Store the contributor's reply and tell the moderators; returns the updated thread."""
    text = clean_message_body(body)
    with transaction.atomic():
        proposal = _lock_proposal(pk=proposal_id, proposed_by=user)
        messages = _thread_messages(proposal)
        reason = _reply_unavailable_reason(proposal, messages)
        if reason == REPLY_CLOSED:
            raise ContributionMessageError(
                'contribution_messages_closed',
                'This contribution was withdrawn, merged or closed; its messages are read-only.',
            )
        if reason == REPLY_NOT_AVAILABLE:
            raise ContributionMessageError(
                'contribution_reply_not_available',
                'You can reply once a moderator asked a question or decided.',
            )
        if reason == REPLY_LIMIT_REACHED:
            raise ContributionMessageError(
                'contribution_reply_limit_reached',
                'The moderators answer next.',
                streak_limit=CONTRIBUTOR_STREAK_LIMIT,
            )
        Message.objects.create(
            proposal=proposal, author=user, author_role=Message.ROLE_CONTRIBUTOR, body=text,
        )
        notify_moderators_of_reply(proposal, sender=user)
        return contributor_thread(proposal, user)


def send_moderator_message(*, proposal_id: int | str, user: Any, body: Any) -> dict[str, Any]:
    """Store a moderator's question or message, handle open replies and tell the contributor."""
    text = clean_message_body(body)
    with transaction.atomic():
        proposal = _lock_proposal(pk=proposal_id)
        if proposal.status in CLOSED_STATUSES:
            raise ContributionMessageError(
                'contribution_messages_closed',
                'This contribution was withdrawn, merged or closed; its messages are read-only.',
            )
        Message.objects.create(
            proposal=proposal, author=user, author_role=Message.ROLE_MODERATOR, body=text,
        )
        _mark_replies_handled(proposal, user)
        resolve_reply_notifications(proposal.pk)
        notify_contributor_of_message(proposal, text)
        return moderator_thread(proposal, user)


def mark_replies_handled(*, proposal_id: int | str, user: Any) -> dict[str, Any]:
    """Mark the contributor's waiting replies as done; idempotent for a second moderator."""
    with transaction.atomic():
        proposal = _lock_proposal(pk=proposal_id)
        _mark_replies_handled(proposal, user)
        resolve_reply_notifications(proposal.pk)
        return moderator_thread(proposal, user)


def handle_replies_on_reopen(proposal: PublicCropChangeProposal, user: Any) -> None:
    """Reopening a rejected contribution handles its waiting replies (called under the lock)."""
    if _mark_replies_handled(proposal, user):
        resolve_reply_notifications(proposal.pk)


def erase_contributor_messages_of_account(user_id: int) -> None:
    """Delete the account's own replies; moderators' messages stay without the account.

    The contributor's free text goes with the account (docs/account-deletion.md);
    replies that waited for a moderator no longer do, so their notifications
    are marked read.
    """
    replies = Message.objects.filter(author_id=user_id, author_role=Message.ROLE_CONTRIBUTOR)
    proposal_ids = set(replies.values_list('proposal_id', flat=True))
    replies.delete()
    for proposal_id in proposal_ids:
        if not _unhandled_replies().filter(proposal_id=proposal_id).exists():
            resolve_reply_notifications(proposal_id)


def exported_messages_of_account(user: Any) -> list[dict[str, Any]]:
    """The account's own messages for the self-service data export."""
    return [
        {
            'id': message.pk,
            'contribution_id': message.proposal_id,
            'author_role': message.author_role,
            'body': message.body,
            'created_at': message.created_at.isoformat(),
        }
        for message in Message.objects.filter(author=user).order_by('created_at', 'id')
    ]


# --- Notifications -------------------------------------------------------------

def _contribution_name(proposal: PublicCropChangeProposal, language: str) -> str:
    public_crop = proposal.public_crop
    species_name = public_crop.display_name(language)[0]
    return format_crop_display_name(species_name, public_crop.variety) or public_crop.name


def notify_contributor_of_message(proposal: PublicCropChangeProposal, text: str) -> None:
    """One notification per moderator message, with its text, linked to the contribution."""
    from farm.services.public_crops import _recipient_language
    from notifications.models import Notification
    from notifications.services import create_notification

    contributor = proposal.proposed_by
    if contributor is None:
        return
    question = proposal.status == Proposal.STATUS_PENDING
    name = _contribution_name(proposal, _recipient_language(contributor))
    create_notification(
        recipient=contributor,
        notification_type=(
            Notification.TYPE_CONTRIBUTION_QUESTION if question
            else Notification.TYPE_CONTRIBUTION_MESSAGE
        ),
        message=(
            f'{"Question about" if question else "New message from the moderators about"} '
            f'your contribution "{name}": {text}'
        ),
        context={
            'name': name,
            'kind': proposal.kind,
            'proposal': str(proposal.pk),
            # Verbatim, in the language the moderator wrote it in.
            'text': text,
        },
        target_type=Notification.TARGET_CONTRIBUTION,
        target_id=proposal.pk,
    )


def notify_moderators_of_reply(proposal: PublicCropChangeProposal, *, sender: Any) -> None:
    """At most one unread reply notification per contribution and moderator.

    It carries no reply text: the reply is the contributor's free text and is
    deleted with their account, while moderators' notifications stay.
    """
    from crops.permissions import public_library_moderator_users
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update
    from notifications.services import create_notification

    unread = {
        row.recipient_id: row
        for row in Notification.objects.filter(
            notification_type=Notification.TYPE_CONTRIBUTION_REPLY,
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
            notification_type=Notification.TYPE_CONTRIBUTION_REPLY,
            message=f'New reply on the contribution "{name}".',
            context={'name': name, 'kind': proposal.kind, 'proposal': str(proposal.pk)},
            target_type=Notification.TARGET_CONTRIBUTION,
            target_id=proposal.pk,
        )


def _moderator_name(proposal: PublicCropChangeProposal, moderator: Any) -> str:
    from farm.services.public_crops import _recipient_language

    return _contribution_name(proposal, _recipient_language(moderator))


def resolve_reply_notifications(proposal_id: int) -> None:
    """Mark every moderator's unread reply notification of the contribution as read."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    unread = Notification.objects.filter(
        notification_type=Notification.TYPE_CONTRIBUTION_REPLY,
        target_type=Notification.TARGET_CONTRIBUTION,
        target_id=proposal_id,
        is_read=False,
    )
    recipient_ids = list(unread.values_list('recipient_id', flat=True).distinct())
    if not recipient_ids:
        return
    unread.update(is_read=True)
    for recipient_id in recipient_ids:
        schedule_notification_update(recipient_id, None)

