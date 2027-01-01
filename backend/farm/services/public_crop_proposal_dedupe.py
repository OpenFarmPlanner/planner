"""Deduplication, canonical no-op filtering, and safe consolidation for crop-library proposals.

Implements #2416 on top of #2414 (base-revision conflict safety), #2415 (field-group
decisions), #2502 (contributor views), and #2503 (moderation queue API):

- Drops canonical no-op field groups before creating or updating a proposal.
- Consolidates open edit / sync_push contributions by the same contributor on the
  same target entry while preserving each group's original trustworthy baseline
  and leaving omitted groups untouched.
- Explicitly restoring a group's baseline cancels that group (and cleanly
  withdraws the proposal if no effective groups remain).
- Keeps at most one active new-publish draft per contributor and originating
  project crop / publication granularity; concurrent retries cannot create
  duplicate open proposals or drafts.
- Never merges across different contributors, never silently rebases onto a
  changed live value, and never overwrites moderator decisions.
"""

from __future__ import annotations

import copy
import hashlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError as ApiValidationError

from farm.models import (
    Crop,
    Project,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropRevision,
    format_crop_display_name,
)
from farm.models.crops import crop_model_kwargs, set_crop_field_value
from farm.services.public_crop_trade_names import variety_identity_query
from farm.services.public_crop_values import json_safe, same_snapshot_value

OUTCOME_CREATED = 'created'
OUTCOME_UPDATED = 'updated'
OUTCOME_UNCHANGED = 'unchanged'
OUTCOME_NO_OP = 'no_op'
OUTCOME_WITHDRAWN = 'withdrawn'

# The contributor's own words with a new publication (e.g. why it is a distinct
# cultivar, #2421). Private approval metadata shown only in the moderator review.
CONTRIBUTOR_NOTE_KEY = '_contributor_note'

_MAX_CONSOLIDATION_EVENTS = 100
_RESTORE_VERSION_KEY = '_restore_version'
_RESTORE_BASE_VERSION_KEY = '_restore_base_version'


class PendingProposalLimitExceededError(Exception):
    """Raised when creating a new pending proposal would exceed the per-user cap."""


@dataclass(frozen=True)
class ProposalSubmissionResult:
    """Result of submitting a moderated crop-library contribution."""

    proposal: PublicCropChangeProposal | None
    outcome: str

    @property
    def created_new(self) -> bool:
        return self.outcome == OUTCOME_CREATED


def edit_dedupe_key(user_id: int, public_crop_id: int, package_id: int | None = None) -> str:
    """Deterministic active dedupe key for an open edit/sync_push proposal.

    A prepared change (#2931) consolidates only within its package, so a
    package never absorbs or changes a contribution outside it.
    """
    key = f'edit:{user_id}:{public_crop_id}'
    return key if package_id is None else f'{key}:pkg:{package_id}'


def restore_dedupe_key(user_id: int, public_crop_id: int) -> str:
    """Deterministic active dedupe key for an open version-restore proposal."""
    return f'restore:{user_id}:{public_crop_id}'


def new_publish_dedupe_key(
    *,
    user_id: int,
    source_crop_id: int | None,
    publish_as_general: bool,
    source_project_id: int | None = None,
    crop_species_id: int | None = None,
    variety_normalized: str = '',
) -> str:
    """Deterministic active dedupe key for an open new-publish draft proposal."""
    granularity = 'gen' if publish_as_general else 'var'
    if source_crop_id is not None:
        return f'new:{user_id}:crop:{source_crop_id}:{granularity}'
    variety_hash = hashlib.sha256((variety_normalized or '').encode('utf-8')).hexdigest()[:24]
    return (
        f'new:{user_id}:proj:{source_project_id or 0}'
        f':sp:{crop_species_id or 0}:var:{variety_hash}:{granularity}'
    )


def pending_limit_exceeded_for_user(
    user: Any,
    *,
    exclude_proposal_id: int | None = None,
) -> bool:
    """Whether ``user`` already holds the maximum number of active pending proposals.

    Changes a moderator's token prepared have their own limit (#2931).
    """
    if user is None or not getattr(user, 'is_authenticated', False):
        return False
    limit = int(getattr(settings, 'PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER', 20))
    queryset = PublicCropChangeProposal.objects.filter(
        proposed_by=user,
        status=PublicCropChangeProposal.STATUS_PENDING,
        package__isnull=True,
    )
    if exclude_proposal_id is not None:
        queryset = queryset.exclude(pk=exclude_proposal_id)
    return queryset.count() >= limit


def _append_consolidation_event(
    existing_events: list[dict[str, Any]] | None,
    *,
    revision: int,
    action: str,
    origin_api: bool,
    origin_declared_agent: bool,
    changed_fields: list[str] | None = None,
    cancelled_groups: list[str] | None = None,
    merged_proposal_id: int | None = None,
) -> list[dict[str, Any]]:
    event: dict[str, Any] = {
        'at': timezone.now().isoformat(),
        'revision': revision,
        'action': action,
        'origin_api': bool(origin_api),
        'origin_declared_agent': bool(origin_declared_agent),
        'changed_fields': sorted(changed_fields or []),
    }
    if cancelled_groups:
        event['cancelled_groups'] = sorted(cancelled_groups)
    if merged_proposal_id is not None:
        event['merged_proposal_id'] = merged_proposal_id
    events = list(existing_events or [])
    events.append(event)
    if len(events) > _MAX_CONSOLIDATION_EVENTS:
        events = [events[0], *events[-(_MAX_CONSOLIDATION_EVENTS - 1):]]
    return events


def values_updated_at(proposal: PublicCropChangeProposal) -> str | None:
    """When the contribution's values last changed after it was submitted (#3495).

    Not ``updated_at``, which also moves when a contribution is decided or reopened.
    """
    for event in reversed(proposal.consolidation_events or []):
        if isinstance(event, dict) and event.get('action') in ('updated', 'merged'):
            return event.get('at') or None
    return None


def _advance_updated_at(proposal: PublicCropChangeProposal, previous_updated_at: Any) -> None:
    """Guarantee ``updated_at`` advances strictly so stale timestamp checks always reject."""
    if previous_updated_at is None or proposal.updated_at > previous_updated_at:
        return
    next_ts = previous_updated_at + timedelta(microseconds=1)
    PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(updated_at=next_ts)
    proposal.updated_at = next_ts


def _canonicalize_edit_data(
    public_crop: PublicCrop,
    raw_data: Mapping[str, Any],
) -> dict[str, Any]:
    """Validate editable fields while preserving proposal-time metadata like note_language_code."""
    from farm.services.public_crop_proposals import _validated_values
    from farm.services.public_crops import (
        NOTES_LANGUAGE_KEY,
        PUBLIC_CROP_EDITABLE_FIELDS,
        normalize_language_code,
    )

    editable = {
        field: value for field, value in raw_data.items() if field in PUBLIC_CROP_EDITABLE_FIELDS
    }
    if not editable:
        return {}
    validated, errors = _validated_values(public_crop, editable)
    if validated is None:
        raise ApiValidationError(errors)
    canonical = {field: json_safe(value) for field, value in validated.items()}
    if 'notes' in canonical:
        notes_lang = normalize_language_code(raw_data.get(NOTES_LANGUAGE_KEY))
        if notes_lang:
            canonical[NOTES_LANGUAGE_KEY] = notes_lang
    return canonical


def _find_active_edit_proposal(
    *,
    locked: PublicCrop,
    user: Any,
    dedupe_key: str,
    legacy_fallback: bool = True,
) -> PublicCropChangeProposal | None:
    existing = (
        PublicCropChangeProposal.objects
        .select_for_update()
        .filter(
            public_crop=locked,
            proposed_by=user,
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_EDIT,
            active_dedupe_key=dedupe_key,
        )
        .first()
    )
    if existing is not None or not legacy_fallback:
        return existing
    # Legacy fallback (e.g. proposals created before active_dedupe_key existed):
    # only consolidate into a single unambiguous non-restore edit with a recorded base.
    legacy = list(
        PublicCropChangeProposal.objects
        .select_for_update()
        .filter(
            public_crop=locked,
            proposed_by=user,
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_EDIT,
            active_dedupe_key__isnull=True,
        )
        .exclude(proposed_data__has_key=_RESTORE_VERSION_KEY)
        .order_by('created_at', 'id')[:2]
    )
    if len(legacy) == 1 and legacy[0].base_state and not legacy[0].group_decisions:
        return legacy[0]
    return None


def _group_matches_state(
    group_values: Mapping[str, Any],
    state_by_field: Mapping[str, Mapping[str, Any]],
) -> bool:
    from farm.companion_notes import merge_library_notes
    from farm.services.public_crop_proposals import _holds

    for field, value in group_values.items():
        if field not in state_by_field:
            return False
        compared = value
        if field == 'companions' and isinstance(value, list):
            base_companions = state_by_field[field].get('value')
            compared = merge_library_notes(value, base_companions, 'de')
        if not _holds(field, state_by_field[field], compared):
            return False
    return True


def _group_values_equal(
    fields: tuple[str, ...],
    left: Mapping[str, Any],
    right: Mapping[str, Any],
) -> bool:
    for field in fields:
        in_left = field in left
        in_right = field in right
        if in_left != in_right:
            return False
        if in_left and not same_snapshot_value(left[field], right[field], field=field):
            return False
    return True


def _add_new_group_to_existing(
    *,
    group_fields: tuple[str, ...],
    incoming_group: Mapping[str, Any],
    merged_proposed: dict[str, Any],
    merged_base_fields: dict[str, dict[str, Any]],
    incoming_base_fields: Mapping[str, dict[str, Any]],
    changed_fields: list[str],
) -> None:
    if _group_matches_state(incoming_group, incoming_base_fields):
        return
    for field, value in incoming_group.items():
        merged_proposed[field] = value
        changed_fields.append(field)
    for field in group_fields:
        if field in incoming_base_fields:
            merged_base_fields[field] = incoming_base_fields[field]


def _apply_group_to_existing(
    *,
    group_key: str,
    group_fields: tuple[str, ...],
    incoming_group: Mapping[str, Any],
    merged_proposed: dict[str, Any],
    merged_base_fields: dict[str, dict[str, Any]],
    incoming_base_fields: Mapping[str, dict[str, Any]],
    changed_fields: list[str],
    cancelled_groups: list[str],
) -> None:
    existing_group = {f: merged_proposed[f] for f in group_fields if f in merged_proposed}
    if not existing_group:
        _add_new_group_to_existing(
            group_fields=group_fields,
            incoming_group=incoming_group,
            merged_proposed=merged_proposed,
            merged_base_fields=merged_base_fields,
            incoming_base_fields=incoming_base_fields,
            changed_fields=changed_fields,
        )
        return

    existing_base = {f: merged_base_fields[f] for f in group_fields if f in merged_base_fields}
    has_recorded_base = all(f in existing_base for f in group_fields)
    reference_base = existing_base if has_recorded_base else incoming_base_fields
    if _group_matches_state(incoming_group, reference_base):
        for field in group_fields:
            merged_proposed.pop(field, None)
            merged_base_fields.pop(field, None)
        cancelled_groups.append(group_key)
        return

    updated_group = {**existing_group, **incoming_group}
    if _group_values_equal(group_fields, existing_group, updated_group):
        return
    merged_proposed.update(updated_group)
    changed_fields.extend(updated_group.keys())
    if not has_recorded_base:
        for field in group_fields:
            if field in incoming_base_fields and field not in merged_base_fields:
                merged_base_fields[field] = incoming_base_fields[field]


def _merge_edit_groups_into_existing(
    *,
    existing: PublicCropChangeProposal,
    locked: PublicCrop,
    canonical: Mapping[str, Any],
    incoming_base_fields: Mapping[str, dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any], list[str], list[str]]:
    """Apply canonical incoming groups onto ``existing`` preserving original bases."""
    from farm.services.public_crop_proposals import proposal_field_groups
    from farm.services.public_crops import NOTES_LANGUAGE_KEY, normalize_language_code

    merged_proposed = dict(existing.proposed_data or {})
    merged_base = copy.deepcopy(existing.base_state or {})
    if not merged_base:
        merged_base = {
            'crop_species': locked.crop_species_id,
            'status': locked.status,
            'fields': {},
        }
    merged_base_fields: dict[str, dict[str, Any]] = merged_base.setdefault('fields', {})
    changed_fields: list[str] = []
    cancelled_groups: list[str] = []
    incoming_notes_lang = normalize_language_code(canonical.get(NOTES_LANGUAGE_KEY))

    for group_key, group_fields in proposal_field_groups(canonical):
        incoming_group = {f: canonical[f] for f in group_fields if f in canonical}
        _apply_group_to_existing(
            group_key=group_key,
            group_fields=group_fields,
            incoming_group=incoming_group,
            merged_proposed=merged_proposed,
            merged_base_fields=merged_base_fields,
            incoming_base_fields=incoming_base_fields,
            changed_fields=changed_fields,
            cancelled_groups=cancelled_groups,
        )
        if 'notes' in group_fields:
            if 'notes' in merged_proposed:
                if incoming_notes_lang:
                    if merged_proposed.get(NOTES_LANGUAGE_KEY) != incoming_notes_lang:
                        merged_proposed[NOTES_LANGUAGE_KEY] = incoming_notes_lang
                        if 'notes' not in changed_fields:
                            changed_fields.append('notes')
                elif NOTES_LANGUAGE_KEY in merged_proposed:
                    merged_proposed.pop(NOTES_LANGUAGE_KEY, None)
                    if 'notes' not in changed_fields:
                        changed_fields.append('notes')
            else:
                merged_proposed.pop(NOTES_LANGUAGE_KEY, None)

    return merged_proposed, merged_base, changed_fields, cancelled_groups


def _filter_noop_groups(
    canonical: Mapping[str, Any],
    incoming_base_fields: Mapping[str, dict[str, Any]],
) -> dict[str, Any]:
    """Drop every group whose canonical proposed values equal the base state."""
    from farm.services.public_crop_proposals import proposal_field_groups
    from farm.services.public_crops import NOTES_LANGUAGE_KEY, normalize_language_code

    kept: dict[str, Any] = {}
    for _key, group_fields in proposal_field_groups(canonical):
        group_values = {f: canonical[f] for f in group_fields if f in canonical}
        if _group_matches_state(group_values, incoming_base_fields):
            continue
        kept.update(group_values)
    if 'notes' in kept:
        notes_lang = normalize_language_code(canonical.get(NOTES_LANGUAGE_KEY))
        if notes_lang:
            kept[NOTES_LANGUAGE_KEY] = notes_lang
    return kept


def _merge_proposed_provenance(
    existing_provenance: Mapping[str, Any] | None,
    incoming_provenance: Mapping[str, Any] | None,
    *,
    cancelled_groups: Iterable[str] = (),
) -> tuple[dict[str, Any], bool]:
    before = (
        copy.deepcopy(dict(existing_provenance))
        if isinstance(existing_provenance, Mapping) else {}
    )
    merged = copy.deepcopy(before)
    for group_key in cancelled_groups:
        merged.pop(group_key, None)
    if isinstance(incoming_provenance, Mapping):
        for group_key, spec in incoming_provenance.items():
            if group_key not in cancelled_groups and isinstance(spec, Mapping):
                merged[group_key] = copy.deepcopy(dict(spec))
    return merged, merged != before


def _update_existing_edit_proposal(
    *,
    existing: PublicCropChangeProposal,
    locked: PublicCrop,
    canonical: Mapping[str, Any],
    incoming_base_fields: Mapping[str, dict[str, Any]],
    dedupe_key: str,
    origin_api: bool,
    origin_declared_agent: bool,
    source_project: Project | None,
    source_crop: Crop | None,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> ProposalSubmissionResult:
    from farm.services.public_crop_proposals import proposed_fields

    merged_proposed, merged_base, changed_fields, cancelled_groups = (
        _merge_edit_groups_into_existing(
            existing=existing,
            locked=locked,
            canonical=canonical,
            incoming_base_fields=incoming_base_fields,
        )
    )
    merged_provenance, provenance_changed = _merge_proposed_provenance(
        existing.proposed_provenance,
        proposed_provenance,
        cancelled_groups=cancelled_groups,
    )
    if not changed_fields and not cancelled_groups and not provenance_changed:
        if existing.active_dedupe_key is None:
            existing.active_dedupe_key = dedupe_key
            existing.save(update_fields=['active_dedupe_key'])
        return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UNCHANGED)

    previous_updated_at = existing.updated_at
    existing.revision = (existing.revision or 1) + 1
    existing.origin_api = bool(existing.origin_api or origin_api)
    existing.origin_declared_agent = bool(existing.origin_declared_agent or origin_declared_agent)
    if existing.source_project_id is None and source_project is not None:
        existing.source_project = source_project
    if existing.source_crop_id is None and source_crop is not None:
        existing.source_crop = source_crop

    remaining_editable = proposed_fields(merged_proposed)
    if not remaining_editable:
        existing.proposed_data = merged_proposed
        existing.base_state = merged_base
        existing.proposed_provenance = {}
        existing.status = PublicCropChangeProposal.STATUS_WITHDRAWN
        existing.withdrawn_at = timezone.now()
        existing.active_dedupe_key = None
        existing.consolidation_events = _append_consolidation_event(
            existing.consolidation_events,
            revision=existing.revision,
            action='withdrawn_empty',
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            cancelled_groups=cancelled_groups,
        )
        existing.save(update_fields=[
            'proposed_data', 'base_state', 'proposed_provenance', 'status', 'withdrawn_at',
            'active_dedupe_key', 'revision', 'origin_api', 'origin_declared_agent',
            'source_project', 'source_crop', 'consolidation_events', 'updated_at',
        ])
        _advance_updated_at(existing, previous_updated_at)
        return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_WITHDRAWN)

    action = (
        'group_cancelled' if cancelled_groups and not changed_fields and not provenance_changed
        else 'updated'
    )
    existing.proposed_data = merged_proposed
    existing.base_state = merged_base
    existing.proposed_provenance = merged_provenance
    existing.active_dedupe_key = dedupe_key
    existing.consolidation_events = _append_consolidation_event(
        existing.consolidation_events,
        revision=existing.revision,
        action=action,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        changed_fields=changed_fields,
        cancelled_groups=cancelled_groups,
    )
    existing.save(update_fields=[
        'proposed_data', 'base_state', 'proposed_provenance', 'active_dedupe_key', 'revision',
        'origin_api', 'origin_declared_agent', 'source_project', 'source_crop',
        'consolidation_events', 'updated_at',
    ])
    _advance_updated_at(existing, previous_updated_at)
    return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UPDATED)


def _notify_submission_result(result: ProposalSubmissionResult) -> None:
    from farm.services.public_crops import (
        dismiss_change_proposal_notifications,
        notify_moderators_of_change_proposal,
    )

    if result.proposal is None:
        return
    if result.outcome == OUTCOME_CREATED:
        notify_moderators_of_change_proposal(result.proposal, updated=False)
    elif result.outcome == OUTCOME_UPDATED:
        notify_moderators_of_change_proposal(result.proposal, updated=True)
    elif result.outcome == OUTCOME_WITHDRAWN:
        dismiss_change_proposal_notifications(result.proposal)


def _create_new_edit_proposal(
    *,
    locked: PublicCrop,
    user: Any,
    effective: dict[str, Any],
    summary: str,
    dedupe_key: str | None,
    origin_api: bool,
    origin_declared_agent: bool,
    source_project: Project | None,
    source_crop: Crop | None,
    base_revision: PublicCropRevision | None,
    enforce_pending_limit: bool,
    proposed_provenance: Mapping[str, Any] | None = None,
    package: PublicCropChangePackage | None = None,
) -> ProposalSubmissionResult:
    from farm.crops.moderation import truncate_proposal_summary
    from farm.services.change_packages import prepared_limit_exceeded_for_user
    from farm.services.public_crop_proposals import edit_proposal_base
    from farm.services.public_crops import NOTES_LANGUAGE_KEY, normalize_language_code

    if package is not None:
        if prepared_limit_exceeded_for_user(user):
            raise PendingProposalLimitExceededError()
    elif enforce_pending_limit and pending_limit_exceeded_for_user(user):
        raise PendingProposalLimitExceededError()

    filtered_base = edit_proposal_base(
        locked, effective.keys(), base_revision=base_revision,
        notes_language_code=normalize_language_code(effective.get(NOTES_LANGUAGE_KEY)) or None,
    )
    events = _append_consolidation_event(
        [],
        revision=1,
        action='created',
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        changed_fields=list(effective.keys()),
    )
    proposal = PublicCropChangeProposal.objects.create(
        public_crop=locked,
        source_project=source_project,
        source_crop=source_crop,
        kind=PublicCropChangeProposal.KIND_EDIT,
        summary=truncate_proposal_summary(summary),
        proposed_data=effective,
        proposed_provenance=dict(proposed_provenance or {}),
        proposed_by=user,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        revision=1,
        active_dedupe_key=dedupe_key,
        consolidation_events=events,
        package=package,
        **filtered_base,
    )
    return ProposalSubmissionResult(proposal=proposal, outcome=OUTCOME_CREATED)


def submit_edit_proposal(
    *,
    public_crop: PublicCrop,
    user: Any,
    data: Mapping[str, Any],
    summary: str,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    source_project: Project | None = None,
    source_crop: Crop | None = None,
    base_revision: PublicCropRevision | None = None,
    enforce_pending_limit: bool = True,
    notify: bool = True,
    proposed_provenance: Mapping[str, Any] | None = None,
    package: PublicCropChangePackage | None = None,
) -> ProposalSubmissionResult:
    """Create or consolidate a contributor's pending edit proposal on ``public_crop``.

    With ``package`` the edit is a change a moderator's token prepared
    (#2931): it consolidates only with the same entry's change in that
    package and counts against the prepared-change limit instead.
    """
    from farm.services.public_crop_proposals import _species_entry, edit_proposal_base
    from farm.services.public_crop_provenance import validate_contributor_proposed_provenance
    from farm.services.public_crops import (
        NOTES_LANGUAGE_KEY,
        _with_edited_types,
        expand_entry_growth_duration,
        normalize_language_code,
    )

    data = expand_entry_growth_duration(public_crop, data)
    cleaned_provenance = validate_contributor_proposed_provenance(
        proposed_provenance, _with_edited_types(public_crop, data),
    )
    dedupe_key = (
        edit_dedupe_key(user.pk, public_crop.pk, package.pk if package is not None else None)
        if user and user.pk else None
    )

    def _run_locked() -> ProposalSubmissionResult:
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        _species_entry(locked, lock=True)
        canonical = _canonicalize_edit_data(locked, data)
        if not canonical:
            return ProposalSubmissionResult(proposal=None, outcome=OUTCOME_NO_OP)

        base_info = edit_proposal_base(
            locked, canonical.keys(), base_revision=base_revision,
            notes_language_code=normalize_language_code(canonical.get(NOTES_LANGUAGE_KEY)) or None,
        )
        incoming_base_fields = (base_info.get('base_state') or {}).get('fields') or {}

        existing = (
            _find_active_edit_proposal(
                locked=locked, user=user, dedupe_key=dedupe_key,
                legacy_fallback=package is None,
            )
            if dedupe_key is not None else None
        )
        if existing is not None:
            return _update_existing_edit_proposal(
                existing=existing,
                locked=locked,
                canonical=canonical,
                incoming_base_fields=incoming_base_fields,
                dedupe_key=dedupe_key or '',
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                source_project=source_project,
                source_crop=source_crop,
                proposed_provenance=cleaned_provenance,
            )

        effective = _filter_noop_groups(canonical, incoming_base_fields)
        if not effective:
            return ProposalSubmissionResult(proposal=None, outcome=OUTCOME_NO_OP)

        return _create_new_edit_proposal(
            locked=locked,
            user=user,
            effective=effective,
            summary=summary,
            dedupe_key=dedupe_key,
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            source_project=source_project,
            source_crop=source_crop,
            base_revision=base_revision,
            enforce_pending_limit=enforce_pending_limit,
            proposed_provenance=cleaned_provenance,
            package=package,
        )

    with transaction.atomic():
        try:
            with transaction.atomic():
                result = _run_locked()
        except IntegrityError:
            if dedupe_key is None:
                raise
            result = _run_locked()

    if notify:
        _notify_submission_result(result)
    return result


def submit_restore_proposal(
    *,
    public_crop: PublicCrop,
    user: Any,
    changes: Mapping[str, Any],
    restore_version: int,
    restore_base_version: int,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    source_project: Project | None = None,
    enforce_pending_limit: bool = True,
    notify: bool = True,
) -> ProposalSubmissionResult:
    """Create or update a contributor's pending version-restore proposal."""
    from farm.crops.moderation import truncate_proposal_summary
    from farm.services.public_crop_proposals import edit_proposal_base
    from farm.services.public_crops import notify_moderators_of_change_proposal

    dedupe_key = restore_dedupe_key(user.pk, public_crop.pk) if user and user.pk else None
    payload = json_safe({
        **changes,
        _RESTORE_VERSION_KEY: restore_version,
        _RESTORE_BASE_VERSION_KEY: restore_base_version,
    })

    def _run_locked() -> ProposalSubmissionResult:
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        existing = (
            PublicCropChangeProposal.objects
            .select_for_update()
            .filter(
                public_crop=locked,
                proposed_by=user,
                status=PublicCropChangeProposal.STATUS_PENDING,
                kind=PublicCropChangeProposal.KIND_EDIT,
                active_dedupe_key=dedupe_key,
            )
            .first()
            if dedupe_key is not None else None
        )
        if existing is not None:
            existing_data = existing.proposed_data or {}
            if (
                existing_data.get(_RESTORE_VERSION_KEY) == restore_version
                and existing_data.get(_RESTORE_BASE_VERSION_KEY) == restore_base_version
            ):
                return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UNCHANGED)
            previous_updated_at = existing.updated_at
            existing.proposed_data = payload
            existing.revision = (existing.revision or 1) + 1
            existing.origin_api = bool(existing.origin_api or origin_api)
            existing.origin_declared_agent = bool(
                existing.origin_declared_agent or origin_declared_agent
            )
            existing.consolidation_events = _append_consolidation_event(
                existing.consolidation_events,
                revision=existing.revision,
                action='updated',
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                changed_fields=list(changes.keys()),
            )
            existing.save(update_fields=[
                'proposed_data', 'revision', 'origin_api', 'origin_declared_agent',
                'consolidation_events', 'updated_at',
            ])
            _advance_updated_at(existing, previous_updated_at)
            return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UPDATED)

        if enforce_pending_limit and pending_limit_exceeded_for_user(user):
            raise PendingProposalLimitExceededError()

        label = format_crop_display_name(locked.name, locked.variety)
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=locked,
            source_project=source_project,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary=truncate_proposal_summary(f'Update awaiting moderation: {label}'),
            proposed_data=payload,
            proposed_by=user,
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            revision=1,
            active_dedupe_key=dedupe_key,
            consolidation_events=_append_consolidation_event(
                [],
                revision=1,
                action='created',
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                changed_fields=list(changes.keys()),
            ),
            **edit_proposal_base(locked, changes),
        )
        return ProposalSubmissionResult(proposal=proposal, outcome=OUTCOME_CREATED)

    with transaction.atomic():
        try:
            with transaction.atomic():
                result = _run_locked()
        except IntegrityError:
            if dedupe_key is None:
                raise
            result = _run_locked()

    if notify and result.proposal is not None:
        if result.outcome == OUTCOME_CREATED:
            notify_moderators_of_change_proposal(result.proposal, updated=False)
        elif result.outcome == OUTCOME_UPDATED:
            notify_moderators_of_change_proposal(result.proposal, updated=True)
    return result


def _draft_changed_fields(
    draft: PublicCrop,
    draft_kwargs: Mapping[str, Any],
    *,
    crop_species_id: int | None,
    original_language_code: str,
) -> list[str]:
    from farm.services.public_crops import PUBLIC_CROP_EDITABLE_FIELDS, build_public_crop_snapshot

    current_snapshot = build_public_crop_snapshot(draft)
    candidate = copy.copy(draft)
    for field, value in draft_kwargs.items():
        if hasattr(candidate, field):
            setattr(candidate, field, value)
    candidate.crop_species_id = crop_species_id
    candidate.original_language_code = original_language_code
    next_snapshot = build_public_crop_snapshot(candidate)

    changed: list[str] = []
    if draft.crop_species_id != crop_species_id:
        changed.append('crop_species')
    if (draft.original_language_code or '') != (original_language_code or ''):
        changed.append('original_language_code')
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        if not same_snapshot_value(
            next_snapshot.get(field), current_snapshot.get(field), field=field,
        ):
            changed.append(field)
    return changed


def _find_existing_new_publish(
    *,
    user: Any,
    crop: Crop,
    dedupe_key: str,
    publish_as_general: bool,
) -> PublicCropChangeProposal | None:
    found = (
        PublicCropChangeProposal.objects
        .select_for_update()
        .filter(
            proposed_by=user,
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            active_dedupe_key=dedupe_key,
        )
        .first()
    )
    if found is not None:
        return found
    legacy = list(
        PublicCropChangeProposal.objects
        .select_for_update()
        .filter(
            proposed_by=user,
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            active_dedupe_key__isnull=True,
            source_crop=crop,
        )
        .order_by('-created_at', '-id')
    )
    matching = [
        row for row in legacy
        if bool((row.proposed_data or {}).get('_publish_as_general')) == publish_as_general
    ]
    return matching[0] if len(matching) == 1 else None


def _update_existing_new_publish(
    *,
    existing: PublicCropChangeProposal,
    crop: Crop,
    crop_species: Any,
    original_language_code: str,
    draft_kwargs: Mapping[str, Any],
    proposed_data: dict[str, Any],
    dedupe_key: str,
    origin_api: bool,
    origin_declared_agent: bool,
    proposed_provenance: Mapping[str, Any] | None = None,
    proposal_reason: str = '',
) -> ProposalSubmissionResult:
    from farm.crops.moderation import truncate_proposal_summary

    draft = PublicCrop.objects.select_for_update().get(pk=existing.public_crop_id)
    changed = _draft_changed_fields(
        draft,
        draft_kwargs,
        crop_species_id=crop_species.pk if crop_species else None,
        original_language_code=original_language_code,
    )
    meta_keys = (
        '_variety_parent', '_batch_public_parent_id', '_publish_as_general', CONTRIBUTOR_NOTE_KEY,
    )
    existing_meta = {key: (existing.proposed_data or {}).get(key) for key in meta_keys}
    next_meta = {key: proposed_data.get(key) for key in meta_keys}
    merged_prov, prov_changed = _merge_proposed_provenance(
        existing.proposed_provenance, proposed_provenance,
    )
    if not changed and existing_meta == next_meta and not prov_changed:
        if existing.active_dedupe_key is None:
            existing.active_dedupe_key = dedupe_key
            existing.save(update_fields=['active_dedupe_key'])
        return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UNCHANGED)

    for field, value in draft_kwargs.items():
        set_crop_field_value(draft, field, value)
    draft.crop_species = crop_species
    draft.original_language_code = original_language_code
    draft.save()

    previous_updated_at = existing.updated_at
    label = format_crop_display_name(draft.name, draft.variety)
    summary_text = (
        f'New publish awaiting moderation: {label} — {proposal_reason}'
        if proposal_reason else f'New publish awaiting moderation: {label}'
    )
    existing.summary = truncate_proposal_summary(summary_text)
    existing.proposed_data = proposed_data
    existing.proposed_provenance = merged_prov
    existing.source_crop = crop
    existing.source_project = crop.project
    existing.active_dedupe_key = dedupe_key
    existing.revision = (existing.revision or 1) + 1
    existing.origin_api = bool(existing.origin_api or origin_api)
    existing.origin_declared_agent = bool(
        existing.origin_declared_agent or origin_declared_agent
    )
    existing.consolidation_events = _append_consolidation_event(
        existing.consolidation_events,
        revision=existing.revision,
        action='updated',
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        changed_fields=changed,
    )
    existing.save(update_fields=[
        'summary', 'proposed_data', 'proposed_provenance', 'source_crop', 'source_project',
        'active_dedupe_key', 'revision', 'origin_api', 'origin_declared_agent',
        'consolidation_events', 'updated_at',
    ])
    _advance_updated_at(existing, previous_updated_at)
    return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UPDATED)


def submit_new_publish_proposal(
    *,
    crop: Crop,
    user: Any,
    crop_species: Any,
    original_language_code: str,
    draft_payload: Mapping[str, Any],
    publish_as_general: bool,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
    parent_decision: dict[str, Any] | None = None,
    pending_parent_id: int | None = None,
    enforce_pending_limit: bool = True,
    notify: bool = True,
    proposed_provenance: Mapping[str, Any] | None = None,
    proposal_reason: str = '',
) -> ProposalSubmissionResult:
    """Create or update the single active new-publish draft for ``(user, crop, granularity)``."""
    from farm.crops.moderation import truncate_proposal_summary
    from farm.services.public_crop_provenance import validate_contributor_proposed_provenance

    cleaned_provenance = validate_contributor_proposed_provenance(proposed_provenance, crop)
    reason = (proposal_reason or '').strip()
    dedupe_key = new_publish_dedupe_key(
        user_id=user.pk,
        source_crop_id=crop.pk,
        publish_as_general=publish_as_general,
        source_project_id=crop.project_id,
        crop_species_id=crop_species.pk if crop_species else None,
        variety_normalized='' if publish_as_general else (crop.variety_normalized or ''),
    )
    draft_kwargs = crop_model_kwargs(dict(draft_payload))
    proposed_data: dict[str, Any] = {
        '_source_crop_id': crop.pk,
        '_publish_as_general': publish_as_general,
    }
    if reason:
        proposed_data[CONTRIBUTOR_NOTE_KEY] = reason
    if parent_decision is not None:
        proposed_data['_variety_parent'] = parent_decision
        proposed_data['_source_updated_at'] = crop.updated_at.isoformat()
    if pending_parent_id is not None:
        proposed_data['_batch_public_parent_id'] = pending_parent_id

    def _run_locked() -> ProposalSubmissionResult:
        existing = _find_existing_new_publish(
            user=user,
            crop=crop,
            dedupe_key=dedupe_key,
            publish_as_general=publish_as_general,
        )
        if existing is not None:
            return _update_existing_new_publish(
                existing=existing,
                crop=crop,
                crop_species=crop_species,
                original_language_code=original_language_code,
                draft_kwargs=draft_kwargs,
                proposed_data=proposed_data,
                dedupe_key=dedupe_key,
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                proposed_provenance=cleaned_provenance,
                proposal_reason=reason,
            )

        if enforce_pending_limit and pending_limit_exceeded_for_user(user):
            raise PendingProposalLimitExceededError()

        draft = PublicCrop.objects.create(
            created_by=user,
            status=PublicCrop.STATUS_DRAFT,
            version=1,
            crop_species=crop_species,
            original_language_code=original_language_code,
            **draft_kwargs,
        )
        label = format_crop_display_name(draft.name, draft.variety)
        summary_text = (
            f'New publish awaiting moderation: {label} — {reason}'
            if reason else f'New publish awaiting moderation: {label}'
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft,
            source_project=crop.project,
            source_crop=crop,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            summary=truncate_proposal_summary(summary_text),
            proposed_data=proposed_data,
            proposed_provenance=cleaned_provenance,
            proposed_by=user,
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
            revision=1,
            active_dedupe_key=dedupe_key,
            consolidation_events=_append_consolidation_event(
                [],
                revision=1,
                action='created',
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                changed_fields=[],
            ),
        )
        return ProposalSubmissionResult(proposal=proposal, outcome=OUTCOME_CREATED)

    with transaction.atomic():
        try:
            with transaction.atomic():
                result = _run_locked()
        except IntegrityError:
            result = _run_locked()

    if notify:
        _notify_submission_result(result)
    return result


def pending_exact_identity_matches(
    *,
    crop_species_id: int | None,
    variety: str | None,
    name_normalized: str | None = None,
    exclude_proposal_id: int | None = None,
    exclude_public_crop_id: int | None = None,
    limit: int = 5,
    prefetch_translations: bool = False,
) -> list[PublicCropChangeProposal]:
    """Return pending ``KIND_NEW_PUBLISH`` proposals matching an exact publication identity."""
    queryset = (
        PublicCropChangeProposal.objects
        .filter(
            status=PublicCropChangeProposal.STATUS_PENDING,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            public_crop__status=PublicCrop.STATUS_DRAFT,
        )
        .select_related(
            'public_crop',
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'proposed_by__trust_profile',
        )
    )
    if prefetch_translations:
        queryset = queryset.prefetch_related('public_crop__crop_species__translations')
    if exclude_proposal_id is not None:
        queryset = queryset.exclude(pk=exclude_proposal_id)
    if exclude_public_crop_id is not None:
        queryset = queryset.exclude(public_crop_id=exclude_public_crop_id)

    variety_norm = (variety or '').strip()
    if crop_species_id is not None:
        queryset = queryset.filter(public_crop__crop_species_id=crop_species_id)
    elif name_normalized:
        queryset = queryset.filter(
            public_crop__crop_species__isnull=True,
            public_crop__name_normalized=name_normalized,
        )
    else:
        return []

    if variety_norm:
        queryset = queryset.filter(
            Q(public_crop__variety_normalized__iexact=variety_norm)
            | Q(public_crop__in=PublicCrop.objects.filter(variety_identity_query(variety_norm)))
        )
    else:
        queryset = queryset.filter(public_crop__variety_normalized='')
    return list(queryset.distinct().order_by('created_at', 'id')[:limit])


def privacy_safe_pending_preview_matches(
    *,
    crop: Crop,
    crop_species_id: int | None,
    publish_as_general: bool,
    user: Any,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Return (own_pending_draft_for_this_crop, privacy_safe_pending_identity_matches)."""
    own_draft: dict[str, Any] | None = None
    if user is not None and getattr(user, 'is_authenticated', False):
        dedupe_key = new_publish_dedupe_key(
            user_id=user.pk,
            source_crop_id=crop.pk,
            publish_as_general=publish_as_general,
        )
        own = (
            PublicCropChangeProposal.objects
            .filter(
                proposed_by=user,
                status=PublicCropChangeProposal.STATUS_PENDING,
                kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            )
            .filter(Q(active_dedupe_key=dedupe_key) | Q(source_crop_id=crop.pk))
            .order_by('-updated_at', '-id')
            .first()
        )
        if own is not None and (
            own.active_dedupe_key == dedupe_key
            or bool((own.proposed_data or {}).get('_publish_as_general')) == publish_as_general
        ):
            own_draft = {
                'id': own.pk,
                'revision': own.revision,
                'summary': own.summary,
                'updated_at': own.updated_at.isoformat(),
            }

    variety = '' if publish_as_general else (crop.variety or '')
    matches = pending_exact_identity_matches(
        crop_species_id=crop_species_id,
        variety=variety,
        name_normalized=crop.name_normalized,
        exclude_proposal_id=own_draft['id'] if own_draft else None,
    )
    is_authed = bool(user and getattr(user, 'is_authenticated', False))
    user_id = getattr(user, 'pk', None) if is_authed else None
    safe_matches: list[dict[str, Any]] = []
    for item in matches:
        is_mine = user_id is not None and item.proposed_by_id == user_id
        # Never expose another user's proposal id, source project, or private details.
        safe_matches.append({
            'proposal_id': item.pk if is_mine else None,
            'is_mine': is_mine,
            'name': item.public_crop.name,
            'variety': item.public_crop.variety,
            'crop_species_id': item.public_crop.crop_species_id,
            'created_at': item.created_at.isoformat(),
        })
    return own_draft, safe_matches


def _validate_merge_pair(
    target: PublicCropChangeProposal,
    source: PublicCropChangeProposal,
) -> None:
    from farm.services.public_crop_proposals import ChangeProposalReviewError
    from farm.services.public_crops import public_crop_proposed_restore_version

    if target.pk == source.pk:
        raise ChangeProposalReviewError(
            'cannot_merge_same_proposal',
            'Choose a different proposal to merge into this one.',
            status_code=400,
        )
    if (
        target.status != PublicCropChangeProposal.STATUS_PENDING
        or source.status != PublicCropChangeProposal.STATUS_PENDING
    ):
        raise ChangeProposalReviewError(
            'proposal_not_pending',
            'Only pending proposals can be merged.',
            status_code=400,
        )
    if target.proposed_by_id is None or target.proposed_by_id != source.proposed_by_id:
        raise ChangeProposalReviewError(
            'cannot_merge_different_contributors',
            'Proposals from different contributors cannot be merged.',
            status_code=400,
        )
    if target.kind != source.kind:
        raise ChangeProposalReviewError(
            'cannot_merge_different_kinds',
            'Only proposals of the same kind can be merged.',
            status_code=400,
        )
    if (
        target.package_id is not None
        or source.package_id is not None
        or target.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION
    ):
        # A prepared change stays in its own package (#2931).
        raise ChangeProposalReviewError(
            'cannot_merge_prepared_change',
            'Changes prepared through a moderator token cannot be merged.',
            status_code=400,
        )
    if (
        public_crop_proposed_restore_version(target) is not None
        or public_crop_proposed_restore_version(source) is not None
    ):
        raise ChangeProposalReviewError(
            'cannot_merge_restore_proposal',
            'Version restore proposals cannot be merged field by field.',
            status_code=400,
        )
    if target.kind == PublicCropChangeProposal.KIND_EDIT:
        if target.public_crop_id != source.public_crop_id:
            raise ChangeProposalReviewError(
                'cannot_merge_different_entries',
                'Edit proposals can only be merged when they target the same library entry.',
                status_code=400,
            )
    else:
        same_identity = (
            target.public_crop.crop_species_id == source.public_crop.crop_species_id
            and (target.public_crop.variety_normalized or '')
            == (source.public_crop.variety_normalized or '')
        )
        if not same_identity:
            raise ChangeProposalReviewError(
                'cannot_merge_different_identities',
                'New-publish drafts can only be merged when they share the same identity.',
                status_code=400,
            )


_DEDUPE_KEY_CONSTRAINT_NAME = 'unique_pending_crop_proposal_dedupe_key'


def _is_dedupe_key_integrity_error(exc: IntegrityError) -> bool:
    """Return True when ``exc`` came from the pending-proposal dedupe unique index."""
    constraint = getattr(getattr(exc.__cause__, 'diag', None), 'constraint_name', None)
    message = str(exc)
    return (
        constraint == _DEDUPE_KEY_CONSTRAINT_NAME
        or f'constraint "{_DEDUPE_KEY_CONSTRAINT_NAME}"' in message
        or 'UNIQUE constraint failed: farm_publiccropchangeproposal.active_dedupe_key' in message
    )


def _resolve_edit_target_dedupe_key_locked(
    *,
    target: PublicCropChangeProposal,
    source: PublicCropChangeProposal,
) -> str | None:
    """Keep the single-key invariant across legacy unconsolidated edit siblings (#2760).

    Locks all remaining pending edit siblings for the same contributor and entry
    (plus any pending row holding ``dedupe_key``) in deterministic primary-key
    order before deciding whether ``target`` should hold ``dedupe_key``.
    """
    if target.proposed_by_id is None:
        return None
    dedupe_key = edit_dedupe_key(target.proposed_by_id, target.public_crop_id)
    siblings = list(
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .filter(status=PublicCropChangeProposal.STATUS_PENDING)
        .filter(
            Q(
                public_crop_id=target.public_crop_id,
                proposed_by_id=target.proposed_by_id,
                kind=PublicCropChangeProposal.KIND_EDIT,
            )
            | Q(active_dedupe_key=dedupe_key),
        )
        .exclude(pk__in=[target.pk, source.pk])
        .order_by('pk')
    )
    if any(sibling.active_dedupe_key == dedupe_key for sibling in siblings):
        return None
    return dedupe_key


def _resolve_new_publish_target_dedupe_key_locked(
    *,
    target: PublicCropChangeProposal,
    source: PublicCropChangeProposal,
) -> str | None:
    """Keep the single-key invariant across legacy new-publish merges (#2760)."""
    if target.active_dedupe_key:
        return target.active_dedupe_key
    if target.proposed_by_id is None:
        return None
    dedupe_key = new_publish_dedupe_key(
        user_id=target.proposed_by_id,
        source_crop_id=target.source_crop_id,
        publish_as_general=bool((target.proposed_data or {}).get('_publish_as_general')),
        source_project_id=target.source_project_id,
        crop_species_id=target.public_crop.crop_species_id,
        variety_normalized=target.public_crop.variety_normalized,
    )
    key_holders = list(
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .filter(
            status=PublicCropChangeProposal.STATUS_PENDING,
            active_dedupe_key=dedupe_key,
        )
        .exclude(pk__in=[target.pk, source.pk])
        .order_by('pk')
    )
    if key_holders:
        return None
    return dedupe_key


def _merge_edit_pair_locked(
    *,
    target: PublicCropChangeProposal,
    source: PublicCropChangeProposal,
    locked_crop: PublicCrop,
    user: Any,
) -> None:
    from farm.services.public_crop_proposals import proposed_fields

    ordered = sorted([target, source], key=lambda item: (item.created_at, item.pk))
    older, newer = ordered[0], ordered[1]
    older_fields = proposed_fields(older.proposed_data or {})
    newer_fields = proposed_fields(newer.proposed_data or {})

    merged_data = {
        **(older.proposed_data or {}),
        **{f: (newer.proposed_data or {})[f] for f in newer_fields},
    }
    older_base = (older.base_state or {}).get('fields') or {}
    newer_base = (newer.base_state or {}).get('fields') or {}
    merged_base_fields = {**newer_base, **older_base}
    merged_base = (
        {
            'crop_species': (older.base_state or newer.base_state or {}).get(
                'crop_species', locked_crop.crop_species_id,
            ),
            'status': (older.base_state or newer.base_state or {}).get(
                'status', locked_crop.status,
            ),
            'fields': merged_base_fields,
        }
        if merged_base_fields else {}
    )
    previous_updated_at = target.updated_at
    target.proposed_data = merged_data
    target.base_state = merged_base
    merged_prov, _ = _merge_proposed_provenance(
        older.proposed_provenance, newer.proposed_provenance,
    )
    target.proposed_provenance = merged_prov
    if target.base_version is None and source.base_version is not None:
        target.base_version = source.base_version
    elif older.base_version is not None:
        target.base_version = older.base_version
    target.revision = (target.revision or 1) + 1
    target.origin_api = bool(target.origin_api or source.origin_api)
    target.origin_declared_agent = bool(
        target.origin_declared_agent or source.origin_declared_agent
    )
    target.consolidation_events = _append_consolidation_event(
        target.consolidation_events,
        revision=target.revision,
        action='merged',
        origin_api=source.origin_api,
        origin_declared_agent=source.origin_declared_agent,
        changed_fields=sorted(set(older_fields) | set(newer_fields)),
        merged_proposal_id=source.pk,
    )
    target_dedupe_key = _resolve_edit_target_dedupe_key_locked(
        target=target, source=source,
    )
    now = timezone.now()
    source.status = PublicCropChangeProposal.STATUS_MERGED
    source.merged_into = target
    source.active_dedupe_key = None
    source.reviewed_by = user
    source.reviewed_at = now
    source.save(update_fields=[
        'status', 'merged_into', 'active_dedupe_key', 'reviewed_by', 'reviewed_at', 'updated_at',
    ])
    target.active_dedupe_key = target_dedupe_key
    target.save(update_fields=[
        'proposed_data', 'base_state', 'proposed_provenance', 'base_version', 'active_dedupe_key',
        'revision', 'origin_api', 'origin_declared_agent', 'consolidation_events', 'updated_at',
    ])
    _advance_updated_at(target, previous_updated_at)


def _merge_new_publish_pair_locked(
    *,
    target: PublicCropChangeProposal,
    source: PublicCropChangeProposal,
    user: Any,
) -> None:
    from farm.services.public_crop_proposals import ChangeProposalReviewError
    from farm.services.public_crops import withdraw_new_publish_proposal

    if PublicCropChangeProposal.objects.filter(
        status=PublicCropChangeProposal.STATUS_PENDING,
        kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
        proposed_data___batch_public_parent_id=source.public_crop_id,
    ).exists():
        raise ChangeProposalReviewError(
            'cannot_merge_referenced_parent_draft',
            'Another pending variety depends on the source draft; merge into that draft instead.',
            status_code=409,
        )
    previous_updated_at = target.updated_at
    target.revision = (target.revision or 1) + 1
    target.origin_api = bool(target.origin_api or source.origin_api)
    target.origin_declared_agent = bool(
        target.origin_declared_agent or source.origin_declared_agent
    )
    target.consolidation_events = _append_consolidation_event(
        target.consolidation_events,
        revision=target.revision,
        action='merged',
        origin_api=source.origin_api,
        origin_declared_agent=source.origin_declared_agent,
        changed_fields=[],
        merged_proposal_id=source.pk,
    )
    target_dedupe_key = _resolve_new_publish_target_dedupe_key_locked(
        target=target, source=source,
    )
    now = timezone.now()
    source.status = PublicCropChangeProposal.STATUS_MERGED
    source.merged_into = target
    source.active_dedupe_key = None
    source.reviewed_by = user
    source.reviewed_at = now
    source.save(update_fields=[
        'status', 'merged_into', 'active_dedupe_key', 'reviewed_by', 'reviewed_at', 'updated_at',
    ])
    if source.public_crop.status == PublicCrop.STATUS_DRAFT:
        withdraw_new_publish_proposal(public_crop=source.public_crop, user=user)
    target.active_dedupe_key = target_dedupe_key
    target.save(update_fields=[
        'active_dedupe_key', 'revision', 'origin_api', 'origin_declared_agent',
        'consolidation_events', 'updated_at',
    ])
    _advance_updated_at(target, previous_updated_at)


def merge_pending_proposals(
    *,
    public_crop: PublicCrop,
    target_proposal_id: int | str,
    source_proposal_id: int | str,
    user: Any,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    """Safely merge a legacy duplicate pending proposal into ``target_proposal_id``."""
    from farm.services.public_crop_proposals import (
        ChangeProposalReviewError,
        _check_reviewed_state,
    )
    from farm.services.public_crops import (
        dismiss_change_proposal_notifications,
        notify_moderators_of_change_proposal,
    )

    try:
        target_pk = int(target_proposal_id)
        source_pk = int(source_proposal_id)
    except (TypeError, ValueError):
        raise PublicCropChangeProposal.DoesNotExist() from None

    try:
        with transaction.atomic():
            locked_crop = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
            # Lock proposals in deterministic primary-key order to prevent deadlocks.
            ids = sorted({target_pk, source_pk})
            locked_rows = {
                row.pk: row
                for row in (
                    PublicCropChangeProposal.objects
                    .select_for_update(of=('self',))
                    .select_related(
                        'public_crop',
                        'proposed_by__public_profile',
                        'reviewed_by__public_profile',
                    )
                    .filter(pk__in=ids)
                    .order_by('pk')
                )
            }
            target = locked_rows.get(target_pk)
            source = locked_rows.get(source_pk)
            if target is None or source is None or target.public_crop_id != locked_crop.pk:
                raise PublicCropChangeProposal.DoesNotExist()
            _validate_merge_pair(target, source)
            _check_reviewed_state(
                target,
                locked_crop,
                expected_version=expected_version,
                expected_proposal_updated_at=expected_proposal_updated_at,
                expected_proposal_revision=expected_proposal_revision,
            )
            if target.kind == PublicCropChangeProposal.KIND_EDIT:
                _merge_edit_pair_locked(
                    target=target, source=source, locked_crop=locked_crop, user=user,
                )
            else:
                _merge_new_publish_pair_locked(target=target, source=source, user=user)
    except IntegrityError as exc:
        if _is_dedupe_key_integrity_error(exc):
            raise ChangeProposalReviewError(
                'proposal_merge_conflict',
                'These proposals could not be merged because another pending proposal '
                'changed concurrently. Reload the queue and try again.',
                status_code=409,
            ) from exc
        raise

    dismiss_change_proposal_notifications(source)
    notify_moderators_of_change_proposal(target, updated=True)
    return target
