"""Read-only crop-library moderation queue queries, privacy-safe summaries, and UI action hints.

Serves the moderator REST API and remote MCP tools (#2503) using the exact same
diff/review rules as the moderation UI (`farm.services.public_crop_proposals`).
Contributors are represented solely by public display name and trust level —
never email addresses, usernames, or private account data.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import timedelta
from typing import Any

from django.db.models import Q, QuerySet
from django.utils import timezone

from accounts.models import AccountTrustProfile
from accounts.public_identity import get_public_user_label
from crops.permissions import is_public_library_moderator
from farm.models import (
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropStatusEvent,
)
from farm.services import public_crop_proposals
from farm.services.crop_display import format_public_crop_label
from farm.services.crop_inheritance import is_unset_crop_value
from farm.services.public_crop_trade_names import variety_identity_query
from farm.services.public_crops import (
    PUBLIC_CROP_EDITABLE_FIELDS,
    build_public_crop_snapshot,
    is_species_level_entry,
    public_crop_proposed_restore_version,
    public_crop_restore_base_version,
)

# Public contribution kinds exposed by the moderation queue API.
QUEUE_KIND_NEW_PUBLISH = 'new_publish'
QUEUE_KIND_EDIT = 'edit'
QUEUE_KIND_SYNC_PUSH = 'sync_push'
QUEUE_KIND_RESTORE = 'restore'
# A crop species correction a moderator's token prepared (#2931).
QUEUE_KIND_SPECIES_CORRECTION = PublicCropChangeProposal.KIND_SPECIES_CORRECTION
QUEUE_KIND_CHOICES = (
    QUEUE_KIND_NEW_PUBLISH,
    QUEUE_KIND_EDIT,
    QUEUE_KIND_SYNC_PUSH,
    QUEUE_KIND_RESTORE,
    QUEUE_KIND_SPECIES_CORRECTION,
)

# Status filter choices (`decided` groups every non-pending terminal status).
QUEUE_STATUS_PENDING = PublicCropChangeProposal.STATUS_PENDING
QUEUE_STATUS_APPROVED = PublicCropChangeProposal.STATUS_APPROVED
QUEUE_STATUS_PARTIALLY_APPROVED = PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED
QUEUE_STATUS_REJECTED = PublicCropChangeProposal.STATUS_REJECTED
QUEUE_STATUS_DECIDED = 'decided'
QUEUE_STATUS_ALL = 'all'
QUEUE_STATUS_FILTER_CHOICES = (
    QUEUE_STATUS_PENDING,
    QUEUE_STATUS_DECIDED,
    QUEUE_STATUS_APPROVED,
    QUEUE_STATUS_PARTIALLY_APPROVED,
    QUEUE_STATUS_REJECTED,
    QUEUE_STATUS_ALL,
)
DECIDED_STATUSES = (
    QUEUE_STATUS_APPROVED,
    QUEUE_STATUS_PARTIALLY_APPROVED,
    QUEUE_STATUS_REJECTED,
)

# Actions a moderator can perform in the web UI (read-only API performs none).
ACTION_APPROVE = 'approve'
ACTION_APPROVE_FIELDS = 'approve_fields'
ACTION_REJECT = 'reject'

# Summary prefix stamped on queued project-crop sync pushes and updates.
_SYNC_PUSH_SUMMARY_PREFIX = 'Update awaiting moderation:'
_RESTORE_VERSION_KEY = '_restore_version'
_HISTORY_ENTRY_LIMIT = 20
_DUPLICATE_CANDIDATE_LIMIT = 5

_WHOLE_APPROVABLE_REVIEW_STATUSES = frozenset({
    public_crop_proposals.REVIEW_APPROVABLE,
    public_crop_proposals.REVIEW_UNKNOWN_BASE,
    public_crop_proposals.REVIEW_PARENT_CHANGED,
})
_PARTIAL_APPROVABLE_REVIEW_STATUSES = frozenset({
    public_crop_proposals.REVIEW_APPROVABLE,
    public_crop_proposals.REVIEW_UNKNOWN_BASE,
    public_crop_proposals.REVIEW_PARENT_CHANGED,
    public_crop_proposals.REVIEW_CONFLICT,
})


def classify_contribution_kind(proposal: PublicCropChangeProposal) -> str:
    """Map a stored ``PublicCropChangeProposal`` to its moderation-queue kind."""
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        return QUEUE_KIND_NEW_PUBLISH
    if proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        return QUEUE_KIND_SPECIES_CORRECTION
    if public_crop_proposed_restore_version(proposal) is not None:
        return QUEUE_KIND_RESTORE
    if (proposal.summary or '').startswith(_SYNC_PUSH_SUMMARY_PREFIX):
        return QUEUE_KIND_SYNC_PUSH
    return QUEUE_KIND_EDIT


def moderation_queue_base_queryset() -> QuerySet[PublicCropChangeProposal]:
    """Return proposals with all relations needed for constant-query list serialization.

    Contributions published directly (#2419) are no decisions: they live in
    the recent-live feed, never in this queue.
    """
    return (
        PublicCropChangeProposal.objects.exclude(status__in=(
            PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED,
        ))
        .select_related(
            'public_crop',
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'proposed_by__project_settings',
            'proposed_by__trust_profile',
            'reviewed_by__public_profile',
        )
        .prefetch_related('public_crop__crop_species__translations')
    )


def apply_status_filter(
    queryset: QuerySet[PublicCropChangeProposal],
    status_filter: str,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter by status and apply deterministic ordering (FIFO for pending, newest for decided)."""
    if status_filter == QUEUE_STATUS_PENDING:
        return queryset.filter(status=QUEUE_STATUS_PENDING).order_by('created_at', 'id')
    if status_filter == QUEUE_STATUS_DECIDED:
        return queryset.filter(status__in=DECIDED_STATUSES).order_by(
            '-reviewed_at', '-created_at', '-id',
        )
    if status_filter == QUEUE_STATUS_ALL:
        return queryset.order_by('-created_at', '-id')
    return queryset.filter(status=status_filter).order_by('-reviewed_at', '-created_at', '-id')


def apply_kind_filter(
    queryset: QuerySet[PublicCropChangeProposal],
    kind_filter: str | None,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter proposals by queue contribution kind."""
    if not kind_filter:
        return queryset
    if kind_filter == QUEUE_KIND_NEW_PUBLISH:
        return queryset.filter(kind=PublicCropChangeProposal.KIND_NEW_PUBLISH)
    if kind_filter == QUEUE_KIND_SPECIES_CORRECTION:
        return queryset.filter(kind=PublicCropChangeProposal.KIND_SPECIES_CORRECTION)
    if kind_filter == QUEUE_KIND_RESTORE:
        return queryset.filter(
            kind=PublicCropChangeProposal.KIND_EDIT,
            proposed_data__has_key=_RESTORE_VERSION_KEY,
        )
    if kind_filter == QUEUE_KIND_SYNC_PUSH:
        return queryset.filter(
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary__startswith=_SYNC_PUSH_SUMMARY_PREFIX,
        ).exclude(proposed_data__has_key=_RESTORE_VERSION_KEY)
    return queryset.filter(kind=PublicCropChangeProposal.KIND_EDIT).exclude(
        summary__startswith=_SYNC_PUSH_SUMMARY_PREFIX,
    ).exclude(proposed_data__has_key=_RESTORE_VERSION_KEY)


def apply_moderation_queue_filters(
    queryset: QuerySet[PublicCropChangeProposal],
    *,
    status_filter: str = QUEUE_STATUS_PENDING,
    kind_filter: str | None = None,
    crop_species_id: int | None = None,
    contributor: str | None = None,
    min_age_days: int | None = None,
    max_age_days: int | None = None,
    now: Any = None,
) -> QuerySet[PublicCropChangeProposal]:
    """Apply all read-only moderation queue filters without exposing private user attributes."""
    filtered = apply_status_filter(queryset, status_filter)
    filtered = apply_kind_filter(filtered, kind_filter)
    if crop_species_id is not None:
        filtered = filtered.filter(public_crop__crop_species_id=crop_species_id)
    if contributor:
        # Match strictly against public display name — never email, username, or legal name.
        filtered = filtered.filter(
            proposed_by__public_profile__public_display_name__icontains=contributor,
        )
    reference_now = now or timezone.now()
    if min_age_days is not None:
        filtered = filtered.filter(created_at__lte=reference_now - timedelta(days=min_age_days))
    if max_age_days is not None:
        filtered = filtered.filter(created_at__gte=reference_now - timedelta(days=max_age_days))
    return filtered


def contributor_trust_level(user: Any) -> str | None:
    """Return the user's trust level using the prefetched profile when available."""
    if user is None:
        return None
    profile = getattr(user, 'trust_profile', None)
    if profile is None:
        return AccountTrustProfile.TRUST_NEW
    return profile.trust_level or AccountTrustProfile.TRUST_NEW


def serialize_contributor(user: Any, *, include_id: bool = False) -> dict[str, Any]:
    """Return privacy-safe contributor metadata: public display name and trust level only.

    ``include_id`` adds the stable account ``id`` (or ``None`` for a deleted
    account) strictly for a moderator's browser session (#3159).
    """
    if user is None:
        data: dict[str, Any] = {'display_name': None, 'trust_level': None}
        if include_id:
            data['id'] = None
        return data
    display_name = get_public_user_label(user) or None
    data = {
        'display_name': display_name,
        'trust_level': contributor_trust_level(user),
    }
    if include_id:
        data['id'] = user.pk
    return data


def serialize_reviewer(user: Any) -> dict[str, str | None] | None:
    """Return privacy-safe reviewer metadata: public display name only, or None."""
    if user is None:
        return None
    return {'display_name': get_public_user_label(user) or None}


def strip_internal_proposed_data(proposed_data: Any) -> dict[str, Any]:
    """Exclude private ``_``-prefixed approval metadata keys from API responses."""
    if not isinstance(proposed_data, dict):
        return {}
    return {
        key: value
        for key, value in proposed_data.items()
        if not str(key).startswith('_')
    }


def available_actions_from_review(
    proposal: PublicCropChangeProposal,
    review: public_crop_proposals.ProposalReview,
    user: Any,
) -> list[str]:
    """Return the UI actions ``user`` could perform on ``proposal``, from its live review.

    Mirrors ``farm/services/public_crop_proposals.py`` and
    ``frontend/src/crop-library/changeProposalReview.ts`` so API/MCP clients do
    not duplicate moderation permission or conflict logic.
    """
    if not is_public_library_moderator(user):
        return []
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        return []

    actions: list[str] = []
    if review.status in _WHOLE_APPROVABLE_REVIEW_STATUSES:
        actions.append(ACTION_APPROVE)
    if _can_approve_fields_from_review(proposal, review):
        actions.append(ACTION_APPROVE_FIELDS)
    actions.append(ACTION_REJECT)
    return actions


def _can_approve_fields_from_review(
    proposal: PublicCropChangeProposal,
    review: public_crop_proposals.ProposalReview,
) -> bool:
    """Whether per-field-group partial approval (#2415) is valid for this proposal review."""
    if public_crop_proposed_restore_version(proposal) is not None:
        return False
    if review.status not in _PARTIAL_APPROVABLE_REVIEW_STATUSES:
        return False
    open_groups = [group for group in review.groups if group.decidable]
    rejectable_groups = [group for group in open_groups if group.rejectable]
    if not rejectable_groups:
        return False
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        return True
    resolvable = any(group.conflict_token for group in open_groups)
    acceptable = resolvable or any(
        group.status != public_crop_proposals.GROUP_CONFLICT for group in open_groups
    )
    # One open group is decided with the whole proposal, unless it is a
    # conflict, which only a field decision can take over (#2936).
    return (resolvable or len(open_groups) >= 2) and acceptable


def _prefetch_published_parent_ids(
    proposals: Sequence[PublicCropChangeProposal],
) -> set[int]:
    parent_ids: set[int] = set()
    for proposal in proposals:
        if (
            proposal.status == PublicCropChangeProposal.STATUS_PENDING
            and proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH
        ):
            parent_id = (proposal.proposed_data or {}).get('_batch_public_parent_id')
            if isinstance(parent_id, int):
                parent_ids.add(parent_id)
    if not parent_ids:
        return set()
    return set(
        PublicCrop.objects.filter(
            pk__in=parent_ids,
            status=PublicCrop.STATUS_PUBLISHED,
            variety_normalized='',
        ).values_list('pk', flat=True)
    )


def _prefetch_species_entries(
    proposals: Sequence[PublicCropChangeProposal],
) -> dict[int, PublicCrop]:
    species_ids = {
        proposal.public_crop.crop_species_id
        for proposal in proposals
        if proposal.status == PublicCropChangeProposal.STATUS_PENDING
        and proposal.kind == PublicCropChangeProposal.KIND_EDIT
        and proposal.base_state
        and proposal.public_crop.crop_species_id
        and not is_species_level_entry(proposal.public_crop)
    }
    if not species_ids:
        return {}
    entries = PublicCrop.objects.filter(
        crop_species_id__in=species_ids,
        variety_normalized='',
        status=PublicCrop.STATUS_PUBLISHED,
    ).order_by('-updated_at', '-id')
    resolved: dict[int, PublicCrop] = {}
    for entry in entries:
        if entry.crop_species_id not in resolved:
            resolved[entry.crop_species_id] = entry
    return resolved


def _list_edit_available_actions(
    proposal: PublicCropChangeProposal,
    species_entries: dict[int, PublicCrop],
) -> list[str]:
    fields = public_crop_proposals.proposed_fields(proposal.proposed_data or {})
    groups = public_crop_proposals.proposal_field_groups(fields)
    if not proposal.base_state:
        actions = [ACTION_APPROVE]
        if len(groups) >= 2:
            actions.append(ACTION_APPROVE_FIELDS)
        actions.append(ACTION_REJECT)
        return actions

    public_crop = proposal.public_crop
    snapshot = build_public_crop_snapshot(public_crop)
    species_entry = (
        None if is_species_level_entry(public_crop)
        else species_entries.get(public_crop.crop_species_id)
    )
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    recorded = proposal.base_state.get('fields') or {}
    context_changed = (
        proposal.base_state.get('crop_species') != public_crop.crop_species_id
        or proposal.base_state.get('status') != public_crop.status
    )

    decidable_statuses: list[str] = []
    proposed_data = proposal.proposed_data or {}
    for _key, group_fields in groups:
        current = public_crop_proposals._field_states(
            snapshot, group_fields, species_entry, species_snapshot,
        )
        proposed = {f: proposed_data[f] for f in group_fields if f in proposed_data}
        base = {f: recorded[f] for f in group_fields if f in recorded}
        group_status = public_crop_proposals._group_status(
            group_fields, proposed, base, current, context_changed=context_changed,
        )
        if group_status in public_crop_proposals.DECIDABLE_GROUP_STATUSES:
            decidable_statuses.append(group_status)

    has_conflict = public_crop_proposals.GROUP_CONFLICT in decidable_statuses
    resolvable = has_conflict and not context_changed
    has_acceptable = resolvable or any(
        s != public_crop_proposals.GROUP_CONFLICT for s in decidable_statuses
    )

    actions: list[str] = []
    if not has_conflict:
        actions.append(ACTION_APPROVE)
    if (resolvable or len(decidable_statuses) >= 2) and has_acceptable:
        actions.append(ACTION_APPROVE_FIELDS)
    actions.append(ACTION_REJECT)
    return actions


def _list_new_publish_available_actions(
    proposal: PublicCropChangeProposal,
    published_parent_ids: set[int],
) -> list[str]:
    parent_id = (proposal.proposed_data or {}).get('_batch_public_parent_id')
    if parent_id and parent_id not in published_parent_ids:
        return [ACTION_REJECT]
    snapshot = build_public_crop_snapshot(proposal.public_crop)
    own = [
        field for field in PUBLIC_CROP_EDITABLE_FIELDS
        if not is_unset_crop_value(snapshot.get(field))
    ]
    groups = public_crop_proposals.proposal_field_groups(own)
    actions = [ACTION_APPROVE]
    if any(key not in public_crop_proposals.IDENTITY_GROUPS for key, _ in groups):
        actions.append(ACTION_APPROVE_FIELDS)
    actions.append(ACTION_REJECT)
    return actions


def available_actions_for_list_page(
    proposals: Sequence[PublicCropChangeProposal],
    user: Any,
) -> dict[int, list[str]]:
    """Compute ``available_actions`` for every proposal on a list page in O(1) queries."""
    if not is_public_library_moderator(user):
        return {proposal.pk: [] for proposal in proposals}

    published_parent_ids = _prefetch_published_parent_ids(proposals)
    species_entries = _prefetch_species_entries(proposals)

    result: dict[int, list[str]] = {}
    for proposal in proposals:
        if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
            result[proposal.pk] = []
        elif public_crop_proposed_restore_version(proposal) is not None:
            unchanged = proposal.public_crop.version == public_crop_restore_base_version(proposal)
            result[proposal.pk] = [ACTION_APPROVE, ACTION_REJECT] if unchanged else [ACTION_REJECT]
        elif proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
            result[proposal.pk] = _list_new_publish_available_actions(
                proposal, published_parent_ids,
            )
        elif proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
            result[proposal.pk] = (
                [ACTION_APPROVE, ACTION_REJECT]
                if public_crop_proposals.species_correction_base_holds(proposal)
                else [ACTION_REJECT]
            )
        else:
            result[proposal.pk] = _list_edit_available_actions(proposal, species_entries)
    return result


def possible_duplicates_for_proposal(
    proposal: PublicCropChangeProposal,
    review: public_crop_proposals.ProposalReview,
    *,
    language_code: str | None = None,
) -> list[dict[str, Any]]:
    """Return published entries with the same identity as ``proposal.public_crop``."""
    candidates: list[dict[str, Any]] = []
    seen_ids: set[int] = {proposal.public_crop_id}

    if review.identity_conflict is not None:
        conflict_id = review.identity_conflict['id']
        seen_ids.add(conflict_id)
        conflict_entry = (
            PublicCrop.objects
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
            .filter(pk=conflict_id)
            .first()
        )
        if conflict_entry is not None:
            candidates.append({
                'id': conflict_entry.pk,
                'label': format_public_crop_label(conflict_entry, language_code),
                'name': conflict_entry.name,
                'variety': conflict_entry.variety,
                'version': conflict_entry.version,
                'match_reason': 'identity_conflict',
            })

    target = proposal.public_crop
    queryset = (
        PublicCrop.objects
        .filter(
            variety_identity_query(target.variety),
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .exclude(pk__in=seen_ids)
        .select_related('crop_species')
        .prefetch_related('crop_species__translations')
    )
    if target.crop_species_id:
        queryset = queryset.filter(
            Q(crop_species_id=target.crop_species_id)
            | Q(crop_species__isnull=True, name_normalized=target.name_normalized),
        )
    else:
        queryset = queryset.filter(name_normalized=target.name_normalized)

    remaining = max(_DUPLICATE_CANDIDATE_LIMIT - len(candidates), 0)
    for entry in queryset.distinct().order_by('-published_at', '-id')[:remaining]:
        candidates.append({
            'id': entry.pk,
            'label': format_public_crop_label(entry, language_code),
            'name': entry.name,
            'variety': entry.variety,
            'version': entry.version,
            'match_reason': 'duplicate_identity',
        })

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        from farm.services.public_crop_proposal_dedupe import pending_exact_identity_matches

        remaining = max(_DUPLICATE_CANDIDATE_LIMIT - len(candidates), 0)
        if remaining > 0:
            pending_matches = pending_exact_identity_matches(
                crop_species_id=target.crop_species_id,
                variety=target.variety,
                name_normalized=target.name_normalized,
                exclude_proposal_id=proposal.pk,
                exclude_public_crop_id=target.pk,
                limit=remaining,
                prefetch_translations=bool(language_code),
            )
            for other in pending_matches:
                other_entry = other.public_crop
                if other_entry.pk in seen_ids:
                    continue
                seen_ids.add(other_entry.pk)
                candidates.append({
                    'id': other_entry.pk,
                    'proposal_id': other.pk,
                    'label': format_public_crop_label(other_entry, language_code),
                    'name': other_entry.name,
                    'variety': other_entry.variety,
                    'version': other_entry.version,
                    'status': other_entry.status,
                    'match_reason': 'pending_duplicate_identity',
                })
    return candidates


def _serialize_merge_candidate(
    other: PublicCropChangeProposal,
    *,
    match_reason: str,
    can_merge: bool,
    blocks_bulk_approval: bool = True,
    language_code: str | None = None,
    include_contributor_id: bool = False,
) -> dict[str, Any]:
    """Return strictly privacy-safe candidate metadata (no project, crop, email, or username)."""
    entry = other.public_crop
    return {
        'proposal_id': other.pk,
        'kind': classify_contribution_kind(other),
        'public_crop_id': other.public_crop_id,
        'public_crop_label': format_public_crop_label(entry, language_code),
        'contributor': serialize_contributor(other.proposed_by, include_id=include_contributor_id),
        'revision': other.revision or 1,
        'fields': public_crop_proposals.proposed_fields(other.proposed_data or {}),
        'match_reason': match_reason,
        'can_merge': can_merge,
        'blocks_bulk_approval': blocks_bulk_approval,
        'created_at': other.created_at.isoformat(),
        'updated_at': other.updated_at.isoformat(),
    }


def _species_correction_candidates(
    proposal: PublicCropChangeProposal,
    *,
    language_code: str | None,
    include_contributor_id: bool = False,
) -> list[dict[str, Any]]:
    """Other pending crop species corrections of the same entry (#2931); never merged."""
    others = (
        PublicCropChangeProposal.objects
        .filter(
            public_crop_id=proposal.public_crop_id,
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_SPECIES_CORRECTION,
        )
        .exclude(pk=proposal.pk)
        .select_related(
            'public_crop',
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'proposed_by__trust_profile',
        )
        .prefetch_related('public_crop__crop_species__translations')
        .order_by('created_at', 'id')[:10]
    )
    return [
        _serialize_merge_candidate(
            other,
            match_reason=(
                'same_contributor_duplicate'
                if other.proposed_by_id == proposal.proposed_by_id
                else 'same_entry_other_contributor'
            ),
            can_merge=False,
            language_code=language_code,
            include_contributor_id=include_contributor_id,
        )
        for other in others
    ]


def _proposed_group_keys(proposal: PublicCropChangeProposal) -> set[str]:
    fields = public_crop_proposals.proposed_fields(proposal.proposed_data or {})
    return {key for key, _ in public_crop_proposals.proposal_field_groups(fields)}


def merge_candidates_for_proposal(
    proposal: PublicCropChangeProposal,
    *,
    language_code: str | None = None,
    include_contributor_id: bool = False,
) -> list[dict[str, Any]]:
    """Return privacy-safe pending duplicate and merge candidates for moderators (#2416).

    - Same-contributor pending duplicates on the same target/identity have ``can_merge=True``.
    - Other-contributor pending edits on the same entry or pending exact-identity drafts
      are surfaced with ``can_merge=False`` so moderators never miss overlapping work
      and never merge across contributors.
    - ``blocks_bulk_approval`` is false only for another edit of the same entry
      that touches none of this edit's field groups (#2936).
    """
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        return []
    if public_crop_proposed_restore_version(proposal) is not None:
        return []

    candidates: list[dict[str, Any]] = []
    if proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        return _species_correction_candidates(
            proposal,
            language_code=language_code,
            include_contributor_id=include_contributor_id,
        )
    if proposal.kind == PublicCropChangeProposal.KIND_EDIT:
        others = (
            PublicCropChangeProposal.objects
            .filter(
                public_crop_id=proposal.public_crop_id,
                status=PublicCropChangeProposal.STATUS_PENDING,
                kind=PublicCropChangeProposal.KIND_EDIT,
            )
            .exclude(pk=proposal.pk)
            .exclude(proposed_data__has_key=_RESTORE_VERSION_KEY)
            .select_related(
                'public_crop',
                'public_crop__crop_species',
                'proposed_by__public_profile',
                'proposed_by__trust_profile',
            )
            .prefetch_related('public_crop__crop_species__translations')
            # All of them: an overlap left out would not block a bulk approval.
            .order_by('created_at', 'id')
        )
        own_groups = _proposed_group_keys(proposal)
        for other in others:
            same_contributor = (
                proposal.proposed_by_id is not None
                and other.proposed_by_id == proposal.proposed_by_id
            )
            candidates.append(_serialize_merge_candidate(
                other,
                match_reason=(
                    'same_contributor_duplicate'
                    if same_contributor else 'same_entry_other_contributor'
                ),
                # A prepared change stays in its own package (#2931).
                can_merge=(
                    same_contributor
                    and proposal.package_id is None
                    and other.package_id is None
                ),
                blocks_bulk_approval=bool(own_groups & _proposed_group_keys(other)),
                language_code=language_code,
                include_contributor_id=include_contributor_id,
            ))
        return candidates

    from farm.services.public_crop_proposal_dedupe import pending_exact_identity_matches

    target = proposal.public_crop
    pending_matches = pending_exact_identity_matches(
        crop_species_id=target.crop_species_id,
        variety=target.variety,
        name_normalized=target.name_normalized,
        exclude_proposal_id=proposal.pk,
        limit=10,
        prefetch_translations=bool(language_code),
    )
    for other in pending_matches:
        same_contributor = (
            proposal.proposed_by_id is not None
            and other.proposed_by_id == proposal.proposed_by_id
        )
        candidates.append(_serialize_merge_candidate(
            other,
            match_reason=(
                'same_contributor_duplicate'
                if same_contributor else 'pending_exact_identity'
            ),
            can_merge=same_contributor,
            language_code=language_code,
            include_contributor_id=include_contributor_id,
        ))
    return candidates


def curation_status_for_entry(public_crop: PublicCrop) -> str | None:
    """Return entry curation status once #2418 adds it, otherwise None."""
    return getattr(public_crop, 'curation_status', None)


def field_provenance_for_entry(public_crop: PublicCrop) -> dict[str, Any]:
    """Return per-field provenance metadata once #2418 adds it, otherwise {}."""
    provenance = getattr(public_crop, 'field_provenance', None)
    return dict(provenance) if isinstance(provenance, dict) else {}


def _proposal_decision_event(proposal: PublicCropChangeProposal) -> dict[str, Any]:
    return {
        'event_type': 'proposal_decision',
        'proposal_id': proposal.pk,
        'status': proposal.status,
        'kind': classify_contribution_kind(proposal),
        'summary': proposal.summary,
        'reviewer': serialize_reviewer(proposal.reviewed_by),
        'reviewed_at': proposal.reviewed_at.isoformat() if proposal.reviewed_at else None,
        'review_note': proposal.review_note or '',
        'group_decisions': list(proposal.group_decisions or []),
    }


def _status_change_event(event: PublicCropStatusEvent) -> dict[str, Any]:
    return {
        'event_type': 'status_change',
        'from_status': event.from_status,
        'to_status': event.to_status,
        'reason': event.reason,
        'note': event.note,
        'actor': serialize_reviewer(event.created_by),
        'created_at': event.created_at.isoformat(),
    }


def decision_history_for_proposal(proposal: PublicCropChangeProposal) -> list[dict[str, Any]]:
    """Return moderation decision history for this proposal and its target library entry."""
    history: list[dict[str, Any]] = []
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        history.append(_proposal_decision_event(proposal))

    prior_decisions: Iterable[PublicCropChangeProposal] = (
        PublicCropChangeProposal.objects
        .filter(public_crop_id=proposal.public_crop_id, status__in=DECIDED_STATUSES)
        .exclude(pk=proposal.pk)
        .select_related('reviewed_by__public_profile')
        .order_by('-reviewed_at', '-created_at', '-id')[:_HISTORY_ENTRY_LIMIT]
    )
    for prior in prior_decisions:
        history.append(_proposal_decision_event(prior))

    status_events: Iterable[PublicCropStatusEvent] = (
        PublicCropStatusEvent.objects
        .filter(public_crop_id=proposal.public_crop_id)
        .select_related('created_by__public_profile')
        .order_by('-created_at', '-id')[:_HISTORY_ENTRY_LIMIT]
    )
    for event in status_events:
        history.append(_status_change_event(event))
    return history


def moderator_comments_for_proposal(proposal: PublicCropChangeProposal) -> list[dict[str, Any]]:
    """Return structured moderator comments from the proposal note and field-group decisions."""
    comments: list[dict[str, Any]] = []
    author = serialize_reviewer(proposal.reviewed_by)
    timestamp = proposal.reviewed_at.isoformat() if proposal.reviewed_at else None

    if proposal.review_note:
        comments.append({
            'scope': 'proposal',
            'group': None,
            'fields': [],
            'decision': proposal.status,
            'comment': proposal.review_note,
            'author': author,
            'created_at': timestamp,
        })

    for record in proposal.group_decisions or ():
        note = str(record.get('note') or '').strip()
        if not note:
            continue
        comments.append({
            'scope': 'field_group',
            'group': record.get('group'),
            'fields': list(record.get('fields') or ()),
            'decision': record.get('decision'),
            'comment': note,
            'author': author,
            'created_at': timestamp,
        })
    return comments
