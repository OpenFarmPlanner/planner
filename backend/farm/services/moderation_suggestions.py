"""Suggested moderation decisions from AI clients, confirmed by a moderator in the app (#2751).

A moderator's API token or MCP connection with the ``library_moderation_suggest``
opt-in may store one suggestion per pending crop-library contribution: a
recommendation (approve, reject, unclear), a short reason, optional source links,
an optional decision per open field group and an optional draft of the note to
the contributor. It is bound to the reviewed state, the proposal revision and
the entry version, and is outdated once either changes.

A suggestion has no effect of its own. Storing it never saves the proposal or
the entry, never notifies anyone and never changes bulk-approval eligibility;
only moderators see it, in the session moderation view, where "Use suggestion"
fills in the review form and the decision still goes through the existing
approve and reject endpoints with their checks for changed data.

Each decision on a proposal with a current suggestion records whether it
matched the suggestion, changed it or went against it
(``PublicCropModerationSuggestionOutcome``), without any person, so the moderation
view can show the totals of the last 90 days. Suggestions are deleted with their
proposal and by ``cleanup_history`` 30 days after the decision.
"""

from __future__ import annotations

import ipaddress
from collections.abc import Iterable, Mapping
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import URLValidator
from django.db import transaction
from django.db.models import Count
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from farm.models import (
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropModerationSuggestion,
    PublicCropModerationSuggestionOutcome,
)
from farm.services.legacy_growth_durations import upgrade_group_decisions
from farm.services.public_crop_proposals import (
    DECISION_ACCEPT,
    DECISION_REJECT,
    GROUP_CONFLICT,
    REVIEW_NOTE_MAX_LENGTH,
    ProposalReview,
    review_change_proposal,
)
from farm.services.public_crops import public_crop_proposed_restore_version

RECOMMENDATION_APPROVE = PublicCropModerationSuggestion.RECOMMENDATION_APPROVE
RECOMMENDATION_REJECT = PublicCropModerationSuggestion.RECOMMENDATION_REJECT
RECOMMENDATION_UNCLEAR = PublicCropModerationSuggestion.RECOMMENDATION_UNCLEAR
RECOMMENDATIONS = (RECOMMENDATION_APPROVE, RECOMMENDATION_REJECT, RECOMMENDATION_UNCLEAR)

# "A short reason": long enough for a few sentences with values, short enough to read.
REASON_MAX_LENGTH = 1000
# The note draft and each group note fill the existing review form, which has this bound.
NOTE_MAX_LENGTH = REVIEW_NOTE_MAX_LENGTH
SOURCE_MAX_COUNT = 10
SOURCE_MAX_LENGTH = 500
SOURCE_SCHEMES = ('http', 'https')
GROUP_DECISION_MAX_COUNT = 50

# Retention after the decision, applied by `cleanup_history`.
SUGGESTION_RETENTION_DAYS = 30
EVALUATION_WINDOW_DAYS = 90

_SOURCE_VALIDATOR = URLValidator(schemes=list(SOURCE_SCHEMES))


class SuggestionError(Exception):
    """A suggestion the current state does not allow; mapped to an API error response."""

    def __init__(self, code: str, detail: str, *, status_code: int = 400, **context: Any) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.context = context


def _is_local_host(hostname: str) -> bool:
    """Loopback, private-network and other non-public hosts; no DNS lookup."""
    host = hostname.lower().rstrip('.')
    if host == 'localhost' or host.endswith('.localhost'):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    mapped = getattr(address, 'ipv4_mapped', None)
    return not (mapped or address).is_global


def is_http_url(value: str) -> bool:
    """Whether ``value`` is an absolute public http(s) URL the moderation view may link to.

    Refuses credentials in the URL (``user:pw@``) and loopback or
    private-network hosts, the same as the frontend's ``isPublicHttpUrl``.
    """
    parts = urlsplit(value)
    if parts.scheme.lower() not in SOURCE_SCHEMES or '@' in parts.netloc:
        return False
    try:
        _SOURCE_VALIDATOR(value)
    except DjangoValidationError:
        return False
    return not _is_local_host(parts.hostname or '')


def suggestion_of(proposal: PublicCropChangeProposal) -> PublicCropModerationSuggestion | None:
    """The proposal's suggestion, using a ``select_related('ai_suggestion')`` cache when present."""
    try:
        suggestion = proposal.ai_suggestion
    except PublicCropModerationSuggestion.DoesNotExist:
        return None
    suggestion.group_decisions = upgrade_group_decisions(suggestion.group_decisions, proposal)
    return suggestion


def is_outdated(
    suggestion: PublicCropModerationSuggestion,
    proposal: PublicCropChangeProposal,
    entry: PublicCrop | None = None,
) -> bool:
    """Whether the proposal or the entry changed since the suggestion, or it was decided."""
    entry = entry if entry is not None else proposal.public_crop
    return (
        proposal.status != PublicCropChangeProposal.STATUS_PENDING
        or suggestion.proposal_revision != (proposal.revision or 1)
        or suggestion.entry_version != entry.version
    )


def _group_decisions(
    review: ProposalReview,
    proposal: PublicCropChangeProposal,
    recommendation: str,
    raw: list[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """The suggested decision of every open field group, or ``[]`` for a whole decision.

    Groups the client leaves out keep the review form's default (accept, a
    conflict reject), so "Use suggestion" and the evaluation compare complete
    sets. A rejection is always a whole decision.
    """
    if recommendation == RECOMMENDATION_REJECT or (
        recommendation == RECOMMENDATION_UNCLEAR and not raw
    ):
        if raw:
            raise SuggestionError(
                'group_decisions_not_allowed',
                'A rejection is suggested for the whole contribution, without group decisions.',
            )
        return []
    if raw and public_crop_proposed_restore_version(proposal) is not None:
        raise SuggestionError(
            'group_not_rejectable', 'A version restore can only be decided as a whole.',
        )
    open_groups = {group.key: group for group in review.groups if group.decidable}
    given: dict[str, Mapping[str, Any]] = {}
    for item in raw:
        key = item['group']
        group = open_groups.get(key)
        if group is None or key in given:
            raise SuggestionError(
                'unknown_group',
                'Each group must be an open field group of the contribution, named once.',
                open_groups=sorted(open_groups),
            )
        if item['decision'] == DECISION_ACCEPT and group.status == GROUP_CONFLICT:
            raise SuggestionError(
                'group_not_acceptable',
                'A conflicting field group can only be rejected.',
                groups=[key],
            )
        if item['decision'] == DECISION_REJECT and not group.rejectable:
            raise SuggestionError(
                'group_not_rejectable',
                'This field group can only be decided with the whole contribution.',
                groups=[key],
            )
        given[key] = item
    decisions = [
        {
            'group': key,
            'decision': given[key]['decision'] if key in given else (
                DECISION_REJECT if group.status == GROUP_CONFLICT else DECISION_ACCEPT
            ),
            'note': given[key].get('note', '') if key in given else '',
        }
        for key, group in open_groups.items()
    ]
    if (
        recommendation == RECOMMENDATION_APPROVE
        and proposal.kind == PublicCropChangeProposal.KIND_EDIT
        and decisions
        and not any(item['decision'] == DECISION_ACCEPT for item in decisions)
    ):
        raise SuggestionError(
            'no_group_accepted',
            'An approval needs at least one accepted field group; suggest a rejection instead.',
        )
    return decisions


@transaction.atomic
def store_suggestion(
    *,
    proposal_id: int,
    data: Mapping[str, Any],
    connection_kind: str,
    connection_name: str,
) -> tuple[PublicCropModerationSuggestion, PublicCropChangeProposal]:
    """Store ``data`` as the proposal's suggestion, replacing an earlier one.

    ``data`` is the validated request (``ModerationSuggestionWriteSerializer``).
    The proposal row is locked so a decision cannot slip in between the checks
    and the write, but it is never saved: storing a suggestion changes neither
    the proposal nor the entry and sends no notification.
    """
    proposal = (
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('public_crop', 'public_crop__crop_species')
        .filter(pk=proposal_id)
        .first()
    )
    if proposal is None:
        raise PublicCropChangeProposal.DoesNotExist()
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        raise SuggestionError(
            'proposal_not_pending',
            'Suggestions can only be stored for pending contributions.',
            status_code=409,
        )
    current_revision = proposal.revision or 1
    current_version = proposal.public_crop.version
    if (
        data['proposal_revision'] != current_revision
        or data['entry_version'] != current_version
    ):
        raise SuggestionError(
            'proposal_review_stale',
            'The contribution or its entry changed after it was read; read it again.',
            status_code=409,
            proposal_revision=current_revision,
            entry_version=current_version,
        )
    review = review_change_proposal(proposal)
    group_decisions = _group_decisions(
        review, proposal, data['recommendation'], data.get('group_decisions') or [],
    )
    suggestion, _created = PublicCropModerationSuggestion.objects.update_or_create(
        proposal=proposal,
        defaults={
            'recommendation': data['recommendation'],
            'reason': data['reason'],
            'group_decisions': group_decisions,
            'sources': list(data.get('sources') or []),
            'review_note_draft': data.get('review_note_draft') or '',
            'proposal_revision': current_revision,
            'entry_version': current_version,
            'connection_kind': connection_kind,
            'connection_name': connection_name[:200],
            'submitted_at': timezone.now(),
        },
    )
    return suggestion, proposal


def _content(suggestion: PublicCropModerationSuggestion) -> dict[str, Any]:
    return {
        'recommendation': suggestion.recommendation,
        'reason': suggestion.reason,
        'group_decisions': [
            {
                'group': item.get('group'),
                'decision': item.get('decision'),
                'note': item.get('note') or '',
            }
            for item in suggestion.group_decisions or ()
            if isinstance(item, Mapping)
        ],
        'sources': [source for source in suggestion.sources or () if isinstance(source, str)],
        'review_note_draft': suggestion.review_note_draft,
        'proposal_revision': suggestion.proposal_revision,
        'entry_version': suggestion.entry_version,
        'submitted_at': suggestion.submitted_at.isoformat(),
    }


def credential_response(
    suggestion: PublicCropModerationSuggestion,
    proposal: PublicCropChangeProposal,
) -> dict[str, Any]:
    """What the AI client gets back: its own suggestion, without any name (#2750)."""
    return {
        'proposal': proposal.pk,
        **_content(suggestion),
        'outdated': is_outdated(suggestion, proposal),
    }


def moderator_detail(proposal: PublicCropChangeProposal) -> dict[str, Any] | None:
    """The suggestion of a proposal as the session moderation view shows it, or ``None``."""
    suggestion = suggestion_of(proposal)
    if suggestion is None:
        return None
    return {
        **_content(suggestion),
        'connection_kind': suggestion.connection_kind,
        'connection_name': suggestion.connection_name,
        'outdated': is_outdated(suggestion, proposal),
    }


def is_partial(suggestion: PublicCropModerationSuggestion) -> bool:
    """Whether a suggested approval rejects at least one field group (#3165)."""
    return suggestion.recommendation == RECOMMENDATION_APPROVE and any(
        isinstance(item, Mapping) and item.get('decision') == DECISION_REJECT
        for item in suggestion.group_decisions or ()
    )


def queue_marker(proposal: PublicCropChangeProposal) -> dict[str, Any] | None:
    """The queue row's marker; needs ``select_related('ai_suggestion', 'public_crop')``."""
    suggestion = suggestion_of(proposal)
    if suggestion is None:
        return None
    return {
        'recommendation': suggestion.recommendation,
        'outdated': is_outdated(suggestion, proposal),
        'partial': is_partial(suggestion),
    }


def _parse_submitted_at(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return parse_datetime(value)
    except ValueError:
        return None


def current_suggestion(
    proposal: PublicCropChangeProposal,
    entry: PublicCrop,
    shown_submitted_at: Any,
) -> PublicCropModerationSuggestion | None:
    """The suggestion the moderator saw, if it still fits this state.

    Read before a decision changes the state. ``shown_submitted_at`` is the
    ``submitted_at`` of the suggestion shown in the review: without it, or
    when the AI client replaced the suggestion since, the decision is not
    compared with any suggestion.
    """
    shown = _parse_submitted_at(shown_submitted_at)
    if shown is None:
        return None
    suggestion = PublicCropModerationSuggestion.objects.filter(proposal=proposal).first()
    if (
        suggestion is None
        or suggestion.submitted_at != shown
        or is_outdated(suggestion, proposal, entry)
    ):
        return None
    return suggestion


def decision_outcome(
    suggestion: PublicCropModerationSuggestion,
    status: str,
    group_decisions: Iterable[Mapping[str, Any]],
) -> str:
    """Whether a decision matched the suggestion, changed it or went against it.

    Approving and rejecting are the two directions; within an approval, the
    set of rejected field groups must equal the suggested one to match.
    Notes never count.
    """
    if suggestion.recommendation == RECOMMENDATION_UNCLEAR:
        return PublicCropModerationSuggestionOutcome.OUTCOME_UNCLEAR
    rejected = status == PublicCropChangeProposal.STATUS_REJECTED
    if suggestion.recommendation == RECOMMENDATION_REJECT:
        return (
            PublicCropModerationSuggestionOutcome.OUTCOME_MATCHED
            if rejected else PublicCropModerationSuggestionOutcome.OUTCOME_OPPOSITE
        )
    if rejected:
        return PublicCropModerationSuggestionOutcome.OUTCOME_OPPOSITE
    suggested = {
        item.get('group') for item in suggestion.group_decisions or ()
        if isinstance(item, Mapping) and item.get('decision') == DECISION_REJECT
    }
    decided = {
        item.get('group') for item in group_decisions
        if item.get('decision') == DECISION_REJECT
    }
    return (
        PublicCropModerationSuggestionOutcome.OUTCOME_MATCHED
        if suggested == decided else PublicCropModerationSuggestionOutcome.OUTCOME_CHANGED
    )


def record_decision_outcome(
    proposal: PublicCropChangeProposal,
    suggestion: PublicCropModerationSuggestion | None,
) -> None:
    """Record how the decision just saved on ``proposal`` relates to ``suggestion``."""
    if suggestion is None:
        return
    PublicCropModerationSuggestionOutcome.objects.update_or_create(
        proposal=proposal,
        defaults={
            'recommendation': suggestion.recommendation,
            'decision': proposal.status,
            'outcome': decision_outcome(
                suggestion, proposal.status, proposal.group_decisions or (),
            ),
            'decided_at': proposal.reviewed_at or timezone.now(),
        },
    )


def forget_decision_outcome(proposal: PublicCropChangeProposal) -> None:
    """Drop the outcome of a decision that was undone or reopened."""
    PublicCropModerationSuggestionOutcome.objects.filter(proposal=proposal).delete()


def evaluation_totals(now: datetime | None = None) -> dict[str, int]:
    """Totals of the last ``EVALUATION_WINDOW_DAYS`` days.

    No names and no per-moderator figures.
    """
    since = (now or timezone.now()) - timedelta(days=EVALUATION_WINDOW_DAYS)
    counts = dict(
        PublicCropModerationSuggestionOutcome.objects
        .filter(decided_at__gte=since)
        .values_list('outcome')
        .annotate(total=Count('id'))
        .values_list('outcome', 'total'),
    )
    totals = {
        outcome: counts.get(outcome, 0)
        for outcome, _label in PublicCropModerationSuggestionOutcome.OUTCOME_CHOICES
    }
    return {'window_days': EVALUATION_WINDOW_DAYS, **totals, 'total': sum(totals.values())}


def purge_expired(now: datetime | None = None) -> tuple[int, int]:
    """Delete suggestions of long-decided proposals and outcomes outside the window.

    A proposal's ``updated_at`` is the time of its decision (or withdrawal);
    storing a suggestion never changes it.
    """
    moment = now or timezone.now()
    suggestions, _ = (
        PublicCropModerationSuggestion.objects
        .exclude(proposal__status=PublicCropChangeProposal.STATUS_PENDING)
        .filter(proposal__updated_at__lt=moment - timedelta(days=SUGGESTION_RETENTION_DAYS))
        .delete()
    )
    outcomes, _ = (
        PublicCropModerationSuggestionOutcome.objects
        .filter(decided_at__lt=moment - timedelta(days=EVALUATION_WINDOW_DAYS))
        .delete()
    )
    return suggestions, outcomes
