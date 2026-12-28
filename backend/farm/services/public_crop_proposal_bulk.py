"""Bulk approval of crop-library change proposals in the moderation queue (#2394).

A moderator selects pending proposals, inspects their reviews and approves
the ones that need no decision of their own. Nothing here approves anything
itself: every item goes through ``approve_change_proposal`` with the entry
version and proposal revision the moderator saw, and that service rechecks
the review under its row locks (``require_bulk_eligible``). Each item is its
own transaction, so a skipped or failed item never undoes another one, and
the result names the outcome of every item. Proposals for different field
groups of one entry can share a batch (#2936): the version an earlier item of
the batch wrote replaces the reviewed one for the next item.

A batch is bounded by ``BULK_APPROVAL_LIMIT``; there is no background job.
Rejection stays a single decision.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any

from django.db import transaction
from rest_framework.exceptions import APIException, ValidationError

from farm.models import PublicCrop, PublicCropChangeProposal
from farm.services import contribution_messages
from farm.services.public_crop_proposals import (
    BULK_BLOCKER_DEPENDENCY_PENDING,
    BULK_BLOCKER_IDENTITY_CONFLICT,
    BULK_BLOCKER_NOT_PENDING,
    BULK_BLOCKER_UNKNOWN_BASE,
    REVIEW_CONFLICT,
    REVIEW_INVALID,
    ChangeProposalReviewError,
    ProposalReview,
    approve_change_proposal,
    review_change_proposal,
)
from farm.services.public_crops import (
    PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE,
    PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH,
    LibraryPinnedFieldsError,
    PublicCropSyncFieldsError,
    preload_variety_parent_review_context,
)

logger = logging.getLogger(__name__)

# A conservative first bound per request; each item is a transaction of its own.
BULK_APPROVAL_LIMIT = 50

OUTCOME_APPROVED = 'approved'
OUTCOME_SKIPPED = 'skipped'
OUTCOME_FAILED = 'failed'

# The proposal or the entry changed after the moderator's review.
REASON_STALE = 'stale'
REASON_PARENT_FIELDS_INVALID = 'parent_fields_invalid'
REASON_UNEXPECTED_ERROR = 'unexpected_error'

_PARENT_KEY = '_batch_public_parent_id'

# Refusals of the approval service that are safety checks, not failures.
_SKIP_REASONS: dict[str, str] = {
    'proposal_not_pending': BULK_BLOCKER_NOT_PENDING,
    'proposal_review_stale': REASON_STALE,
    'review_state_required': REASON_STALE,
    'proposal_base_conflict': REVIEW_CONFLICT,
    'proposal_base_unknown': BULK_BLOCKER_UNKNOWN_BASE,
    'copublished_parent_not_approved': BULK_BLOCKER_DEPENDENCY_PENDING,
    'duplicate_public_crop': BULK_BLOCKER_IDENTITY_CONFLICT,
    'variety_parent_changed': REASON_STALE,
    PUBLISH_BLOCKER_PARENT_ENTRY_UNAVAILABLE: REASON_STALE,
    PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH: REASON_STALE,
    'library_pin_requires_link': REASON_PARENT_FIELDS_INVALID,
    'library_pin_field_not_allowed': REASON_PARENT_FIELDS_INVALID,
    'library_pin_field_empty': REASON_PARENT_FIELDS_INVALID,
    'library_unpin_field_not_pinned': REASON_PARENT_FIELDS_INVALID,
    'library_pin_field_not_in_update': REASON_PARENT_FIELDS_INVALID,
    'invalid_public_crop_sync_fields': REASON_PARENT_FIELDS_INVALID,
    'public_crop_sync_field_empty': REASON_PARENT_FIELDS_INVALID,
    'public_crop_sync_field_not_pushable': REASON_PARENT_FIELDS_INVALID,
    'invalid_notes_language_code': REASON_PARENT_FIELDS_INVALID,
    'invalid_contribution_values': REASON_PARENT_FIELDS_INVALID,
}


class BulkApprovalLimitExceeded(Exception):
    """More proposals than ``BULK_APPROVAL_LIMIT`` in one request."""


@dataclass(frozen=True)
class BulkApprovalPreview:
    """What a bulk approval would do with one selected proposal."""

    proposal_id: int
    review: ProposalReview | None
    blocker: str | None
    # The selected general entry's proposal this variety waits for.
    depends_on: int | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            'proposal': self.proposal_id,
            'eligible': self.blocker is None,
            'blocker': self.blocker,
            'depends_on': self.depends_on,
            'review': self.review.as_dict() if self.review is not None else None,
        }


@dataclass(frozen=True)
class BulkApprovalItem:
    """One selected proposal with the state the moderator reviewed."""

    proposal_id: int
    expected_version: int
    expected_proposal_updated_at: str
    expected_proposal_revision: int


@dataclass(frozen=True)
class BulkApprovalOutcome:
    proposal_id: int
    outcome: str
    reason: str | None = None
    proposal: PublicCropChangeProposal | None = None
    # The entry version right after an approval.
    entry_version: int | None = None


def _check_limit(count: int) -> None:
    if count > BULK_APPROVAL_LIMIT:
        raise BulkApprovalLimitExceeded()


def _pending_proposals(proposal_ids: Sequence[int]) -> dict[int, PublicCropChangeProposal]:
    proposals = (
        PublicCropChangeProposal.objects
        .filter(pk__in=proposal_ids, status=PublicCropChangeProposal.STATUS_PENDING)
        .select_related('public_crop', 'public_crop__crop_species')
        .prefetch_related('public_crop__crop_species__translations')
    )
    return {proposal.pk: proposal for proposal in proposals}


def _parent_entry_id(proposal: PublicCropChangeProposal) -> int | None:
    parent_id = (proposal.proposed_data or {}).get(_PARENT_KEY)
    return parent_id if isinstance(parent_id, int) else None


def preview_bulk_approval(
    proposal_ids: Sequence[int],
    *,
    include_contributor_id: bool = False,
) -> list[BulkApprovalPreview]:
    """The review and bulk eligibility of each selected proposal, in the given order.

    A variety that waits for its general entry counts as eligible when that
    entry's proposal is selected and eligible too: the approval publishes the
    general entry first and checks the variety again afterwards.
    """
    _check_limit(len(proposal_ids))
    proposals = _pending_proposals(proposal_ids)
    threads = contribution_messages.thread_summaries(proposals.keys())
    parent_context = preload_variety_parent_review_context(list(proposals.values()))
    previews: list[BulkApprovalPreview] = []
    for proposal_id in proposal_ids:
        proposal = proposals.get(proposal_id)
        if proposal is None:
            previews.append(BulkApprovalPreview(proposal_id, None, BULK_BLOCKER_NOT_PENDING))
            continue
        review = review_change_proposal(
            proposal,
            include_merge_candidates=True,
            include_contributor_id=include_contributor_id,
            parent_context=parent_context,
        )
        # An open question or an unread reply waits for a moderator (#2753).
        blocker = threads[proposal_id].bulk_blocker(proposal.status) or review.bulk_blocker
        previews.append(BulkApprovalPreview(proposal_id, review, blocker))

    eligible_by_entry = {
        proposals[preview.proposal_id].public_crop_id: preview.proposal_id
        for preview in previews
        if preview.blocker is None
        and proposals[preview.proposal_id].kind == PublicCropChangeProposal.KIND_NEW_PUBLISH
    }
    resolved = []
    for preview in previews:
        parent_proposal = None
        if preview.blocker == BULK_BLOCKER_DEPENDENCY_PENDING:
            parent_entry = _parent_entry_id(proposals[preview.proposal_id])
            parent_proposal = eligible_by_entry.get(parent_entry)
        resolved.append(
            BulkApprovalPreview(preview.proposal_id, preview.review, None, parent_proposal)
            if parent_proposal is not None else preview,
        )
    return resolved


def _error_code(error: APIException) -> str:
    detail = error.detail
    if isinstance(detail, dict) and 'code' in detail:
        return str(detail['code'])
    codes = error.get_codes()
    return codes if isinstance(codes, str) else REASON_UNEXPECTED_ERROR


def _approve_one(
    proposal: PublicCropChangeProposal | None,
    item: BulkApprovalItem,
    user: Any,
) -> BulkApprovalOutcome:
    if proposal is None:
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_SKIPPED, BULK_BLOCKER_NOT_PENDING)
    try:
        with transaction.atomic():
            approved = approve_change_proposal(
                public_crop=proposal.public_crop,
                proposal_id=item.proposal_id,
                user=user,
                expected_version=item.expected_version,
                expected_proposal_updated_at=item.expected_proposal_updated_at,
                expected_proposal_revision=item.expected_proposal_revision,
                require_bulk_eligible=True,
            )
            # Read while the approval still holds the entry's row lock.
            entry_version = PublicCrop.objects.values_list('version', flat=True).get(
                pk=proposal.public_crop_id,
            )
    except PublicCropChangeProposal.DoesNotExist:
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_SKIPPED, BULK_BLOCKER_NOT_PENDING)
    except ChangeProposalReviewError as error:
        reason = error.context.get('reason') or _SKIP_REASONS.get(error.code)
        if reason is None:
            return BulkApprovalOutcome(item.proposal_id, OUTCOME_FAILED, error.code)
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_SKIPPED, reason)
    except ValidationError:
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_SKIPPED, REVIEW_INVALID)
    except (LibraryPinnedFieldsError, PublicCropSyncFieldsError) as error:
        return BulkApprovalOutcome(
            item.proposal_id,
            OUTCOME_SKIPPED,
            _SKIP_REASONS.get(error.code, REASON_PARENT_FIELDS_INVALID),
        )
    except APIException as error:
        code = _error_code(error)
        reason = _SKIP_REASONS.get(code)
        if reason is None:
            return BulkApprovalOutcome(item.proposal_id, OUTCOME_FAILED, code)
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_SKIPPED, reason)
    except Exception:
        # One broken item must not cost the moderator the outcome of the others.
        logger.exception('Bulk approval of change proposal %s failed', item.proposal_id)
        return BulkApprovalOutcome(item.proposal_id, OUTCOME_FAILED, REASON_UNEXPECTED_ERROR)
    return BulkApprovalOutcome(
        item.proposal_id, OUTCOME_APPROVED, proposal=approved, entry_version=entry_version,
    )


def bulk_approve_change_proposals(
    *,
    items: Sequence[BulkApprovalItem],
    user: Any,
) -> list[BulkApprovalOutcome]:
    """Approve each selected proposal exactly as reviewed, or skip it with a reason.

    General entries are approved before the varieties waiting for them, so a
    variety whose general entry is in the same batch is checked against it.
    The outcomes follow the order of ``items``.
    """
    _check_limit(len(items))
    proposals = _pending_proposals([item.proposal_id for item in items])
    ordered = sorted(
        items,
        key=lambda item: (
            item.proposal_id in proposals
            and _parent_entry_id(proposals[item.proposal_id]) is not None
        ),
    )
    outcomes: dict[int, BulkApprovalOutcome] = {}
    # entry id -> (version the moderator reviewed, version this batch wrote)
    advanced: dict[int, tuple[int, int]] = {}
    for item in ordered:
        proposal = proposals.get(item.proposal_id)
        reviewed = item.expected_version
        if proposal is not None:
            seen, written = advanced.get(proposal.public_crop_id, (None, None))
            if reviewed == seen:
                # Only this batch moved the entry on; a change by anyone else
                # still differs from the written version and is refused.
                item = replace(item, expected_version=written)
        outcome = _approve_one(proposal, item, user)
        outcomes[item.proposal_id] = outcome
        if proposal is not None and outcome.entry_version is not None:
            advanced[proposal.public_crop_id] = (reviewed, outcome.entry_version)
    return [outcomes[item.proposal_id] for item in items]


def bulk_approval_result(outcomes: Sequence[BulkApprovalOutcome]) -> dict[str, Any]:
    """The API result: every item's outcome and the number of each outcome."""
    return {
        'results': [
            {
                'proposal': outcome.proposal_id,
                'outcome': outcome.outcome,
                'reason': outcome.reason,
                'status': outcome.proposal.status if outcome.proposal is not None else None,
            }
            for outcome in outcomes
        ],
        **{
            name: sum(1 for outcome in outcomes if outcome.outcome == name)
            for name in (OUTCOME_APPROVED, OUTCOME_SKIPPED, OUTCOME_FAILED)
        },
    }
