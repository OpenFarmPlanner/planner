"""Conflict-safe review and approval of crop-library change proposals (#2414).

An edit proposal records, when it is submitted, the entry version it was
built against and the base of every proposed field group: the stored value,
the effective value (a variety entry falls back to its species entry for an
unset field) and the entry that value was inherited from. Approval compares
base, current and proposed values per group:

- a group the contributor did not change, or whose proposed values the entry
  already holds, is a no-op;
- a changed group whose base still matches the entry is applied;
- a changed group whose stored or effective value changed since submission is
  a conflict, so an approval never silently overwrites newer values.

Related values (range ends, quantity and unit or basis, cultivation methods
and the values that depend on them) form one group and are judged together.
Proposals from before base revisions existed have an unknown base: a
moderator may approve one only explicitly against the current entry, and it
is never eligible for a bulk approval. Approval also requires the proposal
revision and entry version the moderator reviewed, and rechecks everything
while holding the row locks of the write. New publications keep their exact
identity check and restores their exact version check.

One service serves the single approval and rejection and any later bulk
path. Every decision reaches the contributor through the same review
notification, with the moderator's note (#2422).
"""

from __future__ import annotations

import copy
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError as ApiValidationError

from farm.models import Crop, PublicCrop, PublicCropChangeProposal, PublicCropRevision
from farm.models.crops import set_crop_field_value
from farm.services.crop_inheritance import CROP_INHERITABLE_FIELDS, is_unset_crop_value
from farm.services.public_crop_values import json_safe, same_snapshot_value
from farm.services.public_crops import (
    PUBLIC_CROP_EDITABLE_FIELDS,
    _publication_identity_is_taken,
    approve_new_publish_proposal,
    approve_public_crop_version_restore,
    build_public_crop_snapshot,
    is_species_level_entry,
    notify_change_proposal_reviewed,
    prepare_public_crop_edit_values,
    public_crop_proposed_restore_version,
    public_crop_restore_base_version,
    public_crop_revision_values,
    reject_new_publish_proposal,
    update_public_crop_directly,
)

# Values that are only meaningful together. Every other editable field is a
# group of its own.
PROPOSAL_FIELD_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ('cultivation', (
        'cultivation_types', 'cultivation_type', 'seed_rate_by_cultivation',
        'propagation_duration_days',
    )),
    ('life_cycle', (
        'life_cycle', 'standing_time_years', 'first_harvest_delay_years', 'annual_harvest_window',
    )),
    ('germination_temperature_optimal', (
        'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
    )),
    ('germination_days', ('germination_days_min', 'germination_days_max')),
    ('germination_requirements', (
        'germination_types', 'germination_temperature_requirement',
        'germination_light_requirement',
    )),
    ('stratification_days', ('stratification_days_min', 'stratification_days_max')),
    ('stratification_temperature', (
        'stratification_temperature_min_c', 'stratification_temperature_max_c',
    )),
    ('expected_yield', ('harvest_method', 'expected_yield')),
    ('sowing_depth', ('sowing_depth_m', 'sowing_depth_max_m')),
    ('seed_rate', ('seed_rate_value', 'seed_rate_unit')),
    ('seeding_requirement', ('seeding_requirement', 'seeding_requirement_type')),
)
_GROUP_OF_FIELD: dict[str, str] = {
    field: key for key, fields in PROPOSAL_FIELD_GROUPS for field in fields
}
_FIELDS_OF_GROUP: dict[str, tuple[str, ...]] = dict(PROPOSAL_FIELD_GROUPS)

# A variety entry shows its species entry's value for these fields when its
# own is unset (the library detail view and the project inheritance agree).
PUBLIC_INHERITABLE_FIELDS = frozenset(CROP_INHERITABLE_FIELDS) & frozenset(
    PUBLIC_CROP_EDITABLE_FIELDS,
)

BASE_RECORDED = 'recorded'
BASE_UNKNOWN = 'unknown'
BASE_NOT_APPLICABLE = 'not_applicable'

GROUP_APPLY = 'apply'
GROUP_UNCHANGED = 'unchanged'
GROUP_ALREADY_APPLIED = 'already_applied'
GROUP_CONFLICT = 'conflict'
GROUP_UNKNOWN_BASE = 'unknown_base'

REVIEW_APPROVABLE = 'approvable'
REVIEW_CONFLICT = 'conflict'
REVIEW_UNKNOWN_BASE = 'unknown_base'
REVIEW_INVALID = 'invalid'
REVIEW_IDENTITY_CONFLICT = 'identity_conflict'
REVIEW_DEPENDENCY_PENDING = 'dependency_pending'
REVIEW_NOT_PENDING = 'not_pending'

# The moderator's feedback to the contributor (#2422): long enough for a
# reasoned rejection, short enough to read in a notification.
REVIEW_NOTE_MAX_LENGTH = 2000


class ChangeProposalReviewError(Exception):
    """An approval the current state does not allow; ``review`` explains why per group."""

    def __init__(
        self, code: str, detail: str, *, status_code: int = 409,
        review: ProposalReview | None = None, **context: Any,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.review = review
        self.context = context


@dataclass(frozen=True)
class FieldGroupReview:
    key: str
    fields: tuple[str, ...]
    status: str
    # field -> {'value', 'effective', 'inherited_from'}; ``None`` while unknown.
    base: dict[str, dict[str, Any]] | None
    current: dict[str, dict[str, Any]]
    # The proposed stored value of each proposed field of the group.
    proposed: dict[str, Any]

    def as_dict(self) -> dict[str, Any]:
        return {
            'key': self.key,
            'fields': list(self.fields),
            'status': self.status,
            'base': self.base,
            'current': self.current,
            'proposed': self.proposed,
        }


@dataclass(frozen=True)
class ProposalReview:
    proposal_id: int
    proposal_updated_at: str
    kind: str
    status: str
    base_status: str
    base_version: int | None
    current_version: int
    groups: tuple[FieldGroupReview, ...] = ()
    errors: Any = None

    @property
    def bulk_eligible(self) -> bool:
        """Whether a bulk or automatic approval may take this proposal as reviewed."""
        return self.status == REVIEW_APPROVABLE and self.base_status != BASE_UNKNOWN

    def as_dict(self) -> dict[str, Any]:
        return {
            'proposal': self.proposal_id,
            'proposal_updated_at': self.proposal_updated_at,
            'kind': self.kind,
            'status': self.status,
            'base_status': self.base_status,
            'base_version': self.base_version,
            'current_version': self.current_version,
            'bulk_eligible': self.bulk_eligible,
            'groups': [group.as_dict() for group in self.groups],
            'errors': self.errors,
        }


def proposal_field_groups(fields: Iterable[str]) -> list[tuple[str, tuple[str, ...]]]:
    """The field groups ``fields`` touch, in the order of the editable fields."""
    touched = {_GROUP_OF_FIELD.get(field, field) for field in fields}
    groups: list[tuple[str, tuple[str, ...]]] = []
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        key = _GROUP_OF_FIELD.get(field, field)
        if key in touched and all(key != existing for existing, _ in groups):
            groups.append((key, _FIELDS_OF_GROUP.get(key, (field,))))
    return groups


def proposed_fields(proposed_data: Mapping[str, Any]) -> list[str]:
    """The entry fields of a proposal, without its private approval metadata."""
    return [field for field in proposed_data if field in PUBLIC_CROP_EDITABLE_FIELDS]


def proposal_base_status(proposal: PublicCropChangeProposal) -> str:
    if proposal.kind != PublicCropChangeProposal.KIND_EDIT:
        return BASE_NOT_APPLICABLE
    if proposal.base_state or public_crop_restore_base_version(proposal) is not None:
        return BASE_RECORDED
    return BASE_UNKNOWN


def _species_entry(public_crop: PublicCrop, *, lock: bool = False) -> PublicCrop | None:
    """The published species entry a variety entry inherits unset values from."""
    if is_species_level_entry(public_crop) or not public_crop.crop_species_id:
        return None
    entries = PublicCrop.objects.filter(
        crop_species_id=public_crop.crop_species_id,
        variety_normalized='',
        status=PublicCrop.STATUS_PUBLISHED,
    ).exclude(pk=public_crop.pk).order_by('-updated_at', '-id')
    if lock:
        entries = entries.select_for_update()
    return entries.first()


def _field_states(
    snapshot: Mapping[str, Any],
    fields: Iterable[str],
    species_entry: PublicCrop | None,
    species_snapshot: Mapping[str, Any],
) -> dict[str, dict[str, Any]]:
    states = {}
    for field in fields:
        value = snapshot.get(field)
        inherits = (
            species_entry is not None
            and field in PUBLIC_INHERITABLE_FIELDS
            and is_unset_crop_value(value)
        )
        states[field] = {
            'value': value,
            'effective': species_snapshot.get(field) if inherits else value,
            'inherited_from': species_entry.pk if inherits else None,
            'inherited_version': species_entry.version if inherits else None,
        }
    return states


def _group_fields(fields: Iterable[str]) -> list[str]:
    return [field for _, group in proposal_field_groups(fields) for field in group]


def edit_proposal_base(
    public_crop: PublicCrop,
    fields: Iterable[str],
    *,
    base_revision: PublicCropRevision | None = None,
) -> dict[str, Any]:
    """``base_version`` and ``base_state`` for an edit proposal on ``fields``.

    The base is the entry as the contributor saw it: by default the entry as
    it is now (the submission was checked against that version), or an
    earlier ``base_revision`` the contributor's linked crop was last synced
    with. Inheritance always reads the species entry as it is now, because a
    revision of the variety does not say which species version it showed.
    """
    snapshot = build_public_crop_snapshot(public_crop)
    version = public_crop.version
    if base_revision is not None and base_revision.version != public_crop.version:
        candidate = copy.copy(public_crop)
        for field, value in public_crop_revision_values(public_crop, base_revision).items():
            set_crop_field_value(candidate, field, value)
        snapshot = build_public_crop_snapshot(candidate)
        version = base_revision.version
    species_entry = _species_entry(public_crop)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    return {
        'base_version': version,
        'base_state': {
            'crop_species': public_crop.crop_species_id,
            'status': public_crop.status,
            'fields': _field_states(
                snapshot, _group_fields(fields), species_entry, species_snapshot,
            ),
        },
    }


def proposal_base_revision(
    public_crop: PublicCrop, version: int | None,
) -> PublicCropRevision | None:
    """The revision of ``public_crop`` at ``version`` when that is an earlier version."""
    if version is None or version >= public_crop.version:
        return None
    return public_crop.revisions.filter(version=version).first()


def _same_state(field: str, base: Mapping[str, Any], current: Mapping[str, Any]) -> bool:
    return (
        same_snapshot_value(current.get('value'), base.get('value'), field=field)
        and same_snapshot_value(current.get('effective'), base.get('effective'), field=field)
        and current.get('inherited_from') == base.get('inherited_from')
    )


def _holds(field: str, state: Mapping[str, Any], value: Any) -> bool:
    """Whether the entry state already shows ``value`` (stored, or inherited while unset)."""
    if same_snapshot_value(value, state.get('value'), field=field):
        return True
    return (
        state.get('inherited_from') is not None
        and same_snapshot_value(value, state.get('effective'), field=field)
    )


def _group_status(
    fields: tuple[str, ...],
    proposed: Mapping[str, Any],
    base: Mapping[str, Mapping[str, Any]] | None,
    current: Mapping[str, Mapping[str, Any]],
    *,
    context_changed: bool,
) -> str:
    already_applied = all(_holds(field, current[field], value) for field, value in proposed.items())
    if base is None:
        return GROUP_ALREADY_APPLIED if already_applied else GROUP_UNKNOWN_BASE
    if any(field not in base for field in fields):
        # Recorded before this group existed in this shape: judge it as unknown.
        return GROUP_ALREADY_APPLIED if already_applied else GROUP_UNKNOWN_BASE
    if all(_holds(field, base[field], value) for field, value in proposed.items()):
        return GROUP_UNCHANGED
    if already_applied:
        return GROUP_ALREADY_APPLIED
    if context_changed:
        return GROUP_CONFLICT
    if not all(_same_state(field, base[field], current[field]) for field in fields):
        return GROUP_CONFLICT
    return GROUP_APPLY


def _validated_edit_data(
    public_crop: PublicCrop, proposal: PublicCropChangeProposal,
) -> tuple[dict[str, Any] | None, Any]:
    """The proposal's values validated against the entry, or ``(None, errors)``."""
    # The approval has always validated through the entry's update serializer;
    # imported here because serializers sit above services.
    from farm.crops.serializers.public import PublicCropUpdateSerializer

    serializer = PublicCropUpdateSerializer(
        public_crop,
        data={
            field: proposal.proposed_data[field]
            for field in proposed_fields(proposal.proposed_data)
        },
        partial=True,
        context={'companion_legacy_language': public_crop.original_language_code or 'de'},
    )
    if not serializer.is_valid():
        return None, serializer.errors
    data = dict(serializer.validated_data)
    data.pop('base_version', None)
    if 'seed_packages' in data:
        data['seed_packages'] = serializer.fields['seed_packages'].to_representation(
            data['seed_packages'],
        )
    return data, None


def _review(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    status: str,
    groups: tuple[FieldGroupReview, ...] = (),
    errors: Any = None,
) -> ProposalReview:
    return ProposalReview(
        proposal_id=proposal.pk,
        proposal_updated_at=proposal.updated_at.isoformat(),
        kind=proposal.kind,
        status=status,
        base_status=proposal_base_status(proposal),
        base_version=(
            proposal.base_version
            if proposal.base_version is not None
            else public_crop_restore_base_version(proposal)
        ),
        current_version=public_crop.version,
        groups=groups,
        errors=errors,
    )


def _review_new_publish(proposal: PublicCropChangeProposal, draft: PublicCrop) -> ProposalReview:
    parent_id = proposal.proposed_data.get('_batch_public_parent_id')
    if parent_id and not PublicCrop.objects.filter(
        pk=parent_id, crop_species_id=draft.crop_species_id,
        status=PublicCrop.STATUS_PUBLISHED, variety_normalized='',
    ).exists():
        return _review(proposal, draft, status=REVIEW_DEPENDENCY_PENDING)
    if draft.crop_species_id and _publication_identity_is_taken(draft):
        return _review(proposal, draft, status=REVIEW_IDENTITY_CONFLICT)
    return _review(proposal, draft, status=REVIEW_APPROVABLE)


def _review_restore(proposal: PublicCropChangeProposal, public_crop: PublicCrop) -> ProposalReview:
    # A restore replaces the whole entry with one version, so it is only
    # approvable against the exact version it was requested on.
    fields = proposed_fields(proposal.proposed_data)
    snapshot = build_public_crop_snapshot(public_crop)
    unchanged = public_crop.version == public_crop_restore_base_version(proposal)
    groups = tuple(
        FieldGroupReview(
            key=key,
            fields=group,
            status=GROUP_APPLY if unchanged else GROUP_CONFLICT,
            base=None,
            current=_field_states(snapshot, group, None, {}),
            proposed={field: proposal.proposed_data[field] for field in group if field in fields},
        )
        for key, group in proposal_field_groups(fields)
    )
    return _review(
        proposal, public_crop, status=REVIEW_APPROVABLE if unchanged else REVIEW_CONFLICT,
        groups=groups,
    )


def _review_edit(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    lock: bool = False,
) -> tuple[ProposalReview, dict[str, Any]]:
    """The edit review and the validated values of the groups to apply."""
    data, errors = _validated_edit_data(public_crop, proposal)
    if data is None:
        return _review(proposal, public_crop, status=REVIEW_INVALID, errors=errors), {}
    prepared = prepare_public_crop_edit_values(public_crop, data)
    proposed_values = {field: json_safe(value) for field, value in prepared.items()}
    snapshot = build_public_crop_snapshot(public_crop)
    species_entry = _species_entry(public_crop, lock=lock)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    base_state = proposal.base_state or {}
    recorded = base_state.get('fields') if base_state else None
    context_changed = bool(base_state) and (
        base_state.get('crop_species') != public_crop.crop_species_id
        or base_state.get('status') != public_crop.status
    )
    groups = []
    to_apply: dict[str, Any] = {}
    for key, fields in proposal_field_groups(proposed_values):
        current = _field_states(snapshot, fields, species_entry, species_snapshot)
        proposed = {field: proposed_values[field] for field in fields if field in proposed_values}
        base = (
            {field: recorded[field] for field in fields if field in recorded}
            if recorded else None
        )
        status = _group_status(fields, proposed, base, current, context_changed=context_changed)
        groups.append(FieldGroupReview(
            key=key, fields=fields, status=status, base=base, current=current, proposed=proposed,
        ))
        if status in (GROUP_APPLY, GROUP_UNKNOWN_BASE):
            to_apply.update({field: data[field] for field in proposed})
    statuses = {group.status for group in groups}
    if GROUP_CONFLICT in statuses:
        status = REVIEW_CONFLICT
    elif GROUP_UNKNOWN_BASE in statuses:
        status = REVIEW_UNKNOWN_BASE
    else:
        status = REVIEW_APPROVABLE
    return _review(proposal, public_crop, status=status, groups=tuple(groups)), to_apply


def review_change_proposal(proposal: PublicCropChangeProposal) -> ProposalReview:
    """Read-only group-level review of ``proposal`` against the current library."""
    public_crop = proposal.public_crop
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        return _review(proposal, public_crop, status=REVIEW_NOT_PENDING)
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        return _review_new_publish(proposal, public_crop)
    if public_crop_proposed_restore_version(proposal) is not None:
        return _review_restore(proposal, public_crop)
    return _review_edit(proposal, public_crop)[0]


def _check_reviewed_state(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
) -> None:
    if expected_version is None or not expected_proposal_updated_at:
        raise ChangeProposalReviewError(
            'review_state_required',
            'Send the entry version and proposal revision that were reviewed.',
            status_code=400,
        )
    try:
        reviewed_at = parse_datetime(str(expected_proposal_updated_at))
    except ValueError:
        reviewed_at = None
    if reviewed_at is None:
        raise ChangeProposalReviewError(
            'review_state_required',
            'The reviewed proposal revision is not a valid timestamp.',
            status_code=400,
        )
    if public_crop.version != expected_version or reviewed_at != proposal.updated_at:
        raise ChangeProposalReviewError(
            'proposal_review_stale',
            'The entry or the proposal changed after it was reviewed.',
            current_version=public_crop.version,
            proposal_updated_at=proposal.updated_at.isoformat(),
        )


def _approve_edit(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    user: Any,
    *,
    review_against_current: bool,
) -> None:
    review, to_apply = _review_edit(proposal, public_crop, lock=True)
    if review.status == REVIEW_INVALID:
        raise ApiValidationError(review.errors)
    if review.status == REVIEW_CONFLICT:
        raise ChangeProposalReviewError(
            'proposal_base_conflict',
            'The entry changed since this proposal was submitted; '
            'approving it would overwrite newer values.',
            review=review,
        )
    if review.status == REVIEW_UNKNOWN_BASE and not review_against_current:
        raise ChangeProposalReviewError(
            'proposal_base_unknown',
            'This proposal has no recorded base; '
            'approve it only after reviewing it against the current entry.',
            review=review,
        )
    if to_apply:
        update_public_crop_directly(public_crop=public_crop, user=user, data=to_apply)


def clean_review_note(value: Any) -> str:
    """The moderator's note to the contributor, kept verbatim apart from outer whitespace."""
    if value is None:
        return ''
    if not isinstance(value, str):
        raise ChangeProposalReviewError(
            'invalid_review_note', 'The review note must be text.', status_code=400,
        )
    note = value.strip()
    if len(note) > REVIEW_NOTE_MAX_LENGTH:
        raise ChangeProposalReviewError(
            'review_note_too_long',
            f'The review note may have at most {REVIEW_NOTE_MAX_LENGTH} characters.',
            status_code=400,
            max_length=REVIEW_NOTE_MAX_LENGTH,
        )
    return note


def _lock_pending_proposal(
    public_crop: PublicCrop, proposal_id: int | str,
) -> PublicCropChangeProposal:
    """The pending proposal, locked for a decision; a decided one is never decided twice."""
    proposal = (
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .filter(public_crop=public_crop, pk=proposal_id)
        .first()
    )
    if proposal is None:
        raise PublicCropChangeProposal.DoesNotExist()
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        raise ChangeProposalReviewError(
            'proposal_not_pending',
            'Only pending change proposals can be reviewed.',
            status_code=400,
        )
    return proposal


def _record_decision(
    proposal: PublicCropChangeProposal, status: str, user: Any, review_note: str,
) -> None:
    proposal.status = status
    proposal.reviewed_by = user
    proposal.reviewed_at = timezone.now()
    proposal.review_note = review_note
    proposal.save(
        update_fields=['status', 'reviewed_by', 'reviewed_at', 'review_note', 'updated_at'],
    )


@transaction.atomic
def _approve_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: str,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    review_against_current: bool,
) -> PublicCropChangeProposal:
    proposal = _lock_pending_proposal(public_crop, proposal_id)
    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    _check_reviewed_state(
        proposal, locked,
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
    )
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        review = _review_new_publish(proposal, locked)
        if review.status == REVIEW_DEPENDENCY_PENDING:
            raise ChangeProposalReviewError(
                'copublished_parent_not_approved',
                'Review the general crop publication before this variety.',
            )
        source_crop_id = proposal.proposed_data.get('_source_crop_id')
        approve_new_publish_proposal(
            public_crop=locked,
            source_crop=Crop.objects.filter(pk=source_crop_id).first() if source_crop_id else None,
            publish_as_general=bool(proposal.proposed_data.get('_publish_as_general')),
            user=user,
            parent_decision=proposal.proposed_data.get('_variety_parent'),
            expected_source_version=proposal.proposed_data.get('_source_updated_at'),
        )
    elif public_crop_proposed_restore_version(proposal) is not None:
        if locked.crop_species_id and locked.crop_species.is_pending:
            raise ChangeProposalReviewError(
                'crop_species_pending',
                'The crop species of this entry is still awaiting moderation.',
            )
        approve_public_crop_version_restore(proposal, user)
    else:
        _approve_edit(proposal, locked, user, review_against_current=review_against_current)
    _record_decision(proposal, PublicCropChangeProposal.STATUS_APPROVED, user, review_note)
    return proposal


def approve_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: Any = '',
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    review_against_current: bool = False,
) -> PublicCropChangeProposal:
    """Approve one proposal exactly as reviewed, or raise without writing anything.

    ``expected_version`` and ``expected_proposal_updated_at`` are the entry
    version and proposal revision the moderator reviewed.
    ``review_against_current`` is the explicit confirmation an unknown-base
    proposal needs. The decision, the entry's new version and its history are
    written in one transaction; the contributor is notified after it.
    """
    proposal = _approve_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        review_note=clean_review_note(review_note),
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
        review_against_current=review_against_current,
    )
    notify_change_proposal_reviewed(proposal)
    return proposal


@transaction.atomic
def _reject_locked(
    *, public_crop: PublicCrop, proposal_id: int | str, user: Any, review_note: str,
) -> PublicCropChangeProposal:
    proposal = _lock_pending_proposal(public_crop, proposal_id)
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        reject_new_publish_proposal(public_crop=public_crop, user=user)
    _record_decision(proposal, PublicCropChangeProposal.STATUS_REJECTED, user, review_note)
    return proposal


def reject_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: Any = '',
) -> PublicCropChangeProposal:
    """Reject one pending proposal; the contributor is notified with the note after it."""
    proposal = _reject_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        review_note=clean_review_note(review_note),
    )
    notify_change_proposal_reviewed(proposal)
    return proposal
