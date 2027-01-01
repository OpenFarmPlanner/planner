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

One service serves the single approval and rejection and the bulk approval
(#2394, see ``public_crop_proposal_bulk``). Every decision reaches the
contributor through the same review notification, with the moderator's note
(#2422).

A moderator may also decide each open field group on its own (#2415):
accept the useful ones and reject the others, each with an optional note.
A conflicting group is rejected unless the moderator, having seen the
current value, explicitly takes the proposed one (#2936); an edit needs at
least one accepted group, and a new entry's identity is never rejected. The accepted
groups are validated as the resulting entry before anything is written;
the rejected values of a new entry are left out, so the entry inherits or
leaves them empty. The proposal is then ``partially_approved`` and records
every group decision.
"""

from __future__ import annotations

import copy
import hashlib
import json
import secrets
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from dataclasses import field as dataclass_field
from datetime import timedelta
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Max
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError as ApiValidationError

from crops.models import CropSpecies
from crops.plant_families import coerce_plant_family_key
from crops.services import REJECTION_UNDO_ACCEPTED_SECONDS, REJECTION_UNDO_WINDOW_SECONDS
from farm.crop_light import normalize_crop_light
from farm.growth_durations import GROWTH_DURATION_FIELDS, offered_growth_durations
from farm.history.records import _serialize_instance
from farm.models import (
    Crop,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
    PublicCropTradeName,
    PublicCropTradeNameEvent,
    format_crop_display_name,
)
from farm.models.crops import (
    PLANT_FAMILY_REFERENCE_FIELDS,
    set_crop_field_value,
)
from farm.services import contribution_messages
from farm.services.change_packages import (
    prepared_change_origin,
    settle_packages,
    should_notify_contributor,
)
from farm.services.crop_display import format_public_crop_label
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    is_unset_crop_value,
    taxonomy_botanical_name_fallback,
)
from farm.services.public_crop_provenance import (
    PROVENANCE_FIELD_GROUPS as PROPOSAL_FIELD_GROUPS,
)
from farm.services.public_crop_provenance import (
    effective_group_provenance,
    is_group_effectively_protected,
    is_group_effectively_reviewed,
    validate_moderator_provenance_updates,
)
from farm.services.public_crop_trade_names import find_variety_identity_conflict
from farm.services.public_crop_values import json_safe, same_snapshot_value
from farm.services.public_crops import (
    NOTES_LANGUAGE_KEY,
    PUBLIC_CROP_EDITABLE_FIELDS,
    PublicCropIdentityConflictError,
    PublicCropSpeciesRelinkError,
    PublicCropStatusTransitionError,
    VarietyParentReviewContext,
    _publication_identity_is_taken,
    _record_library_crop_revision,
    _record_public_crop_status_event,
    _restore_public_crop_translations,
    approve_new_publish_proposal,
    approve_public_crop_version_restore,
    build_public_crop_snapshot,
    create_public_crop_revision,
    find_general_public_crop,
    find_public_crop_identity_conflict,
    get_public_user_label,
    is_species_level_entry,
    lock_crop_project,
    normalize_language_code,
    notify_change_proposal_reviewed,
    prepare_public_crop_edit_values,
    public_crop_note_in_language,
    public_crop_proposed_restore_version,
    public_crop_restore_base_version,
    public_crop_revision_values,
    reject_new_publish_proposal,
    restore_rejected_new_publish_draft,
    revision_actor,
    update_public_crop_directly,
    variety_parent_review_conflict,
    withdraw_new_publish_proposal,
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
# A value of a new entry, published with it unless the moderator rejects it.
GROUP_NEW = 'new'
# The groups a moderator decides; the others are no-ops.
DECIDABLE_GROUP_STATUSES = frozenset({GROUP_APPLY, GROUP_UNKNOWN_BASE, GROUP_CONFLICT, GROUP_NEW})
# A new entry is never published without its identity.
IDENTITY_GROUPS = frozenset({'variety'})

DECISION_ACCEPT = 'accept'
DECISION_REJECT = 'reject'

# How a proposed value relates to the value the entry shows without it.
CHANGE_UNCHANGED = 'unchanged'
CHANGE_ADDED = 'added'
CHANGE_CHANGED = 'changed'
CHANGE_REMOVED = 'removed'
# Clearing a variety's own value, so its species entry's value applies.
CHANGE_INHERITS = 'inherits'
CHANGE_OVERRIDES_INHERITED = 'overrides_inherited'
CHANGE_SAME_AS_INHERITED = 'same_as_inherited'

REVIEW_APPROVABLE = 'approvable'
REVIEW_CONFLICT = 'conflict'
REVIEW_UNKNOWN_BASE = 'unknown_base'
REVIEW_INVALID = 'invalid'
REVIEW_IDENTITY_CONFLICT = 'identity_conflict'
REVIEW_DEPENDENCY_PENDING = 'dependency_pending'
REVIEW_PARENT_CHANGED = 'parent_changed'
REVIEW_NOT_PENDING = 'not_pending'

# Why a bulk approval leaves a proposal to single review (#2394). The review
# statuses `conflict`, `invalid`, `unknown_base` and `dependency_pending` are
# reasons of their own.
BULK_BLOCKER_NOT_PENDING = REVIEW_NOT_PENDING
BULK_BLOCKER_IDENTITY_CONFLICT = REVIEW_IDENTITY_CONFLICT
BULK_BLOCKER_UNKNOWN_BASE = REVIEW_UNKNOWN_BASE
BULK_BLOCKER_DEPENDENCY_PENDING = REVIEW_DEPENDENCY_PENDING
# A protected value only changes through an explicit field decision (#2418).
BULK_BLOCKER_PROTECTED = 'protected'
# Another pending proposal for the same field groups or identity (#2416, #2936).
BULK_BLOCKER_POSSIBLE_DUPLICATE = 'possible_duplicate'
# A prepared crop species correction that also renames the variety (#2931).
BULK_BLOCKER_IDENTITY_CHANGE = 'identity_change'

# The moderator's feedback to the contributor (#2422): long enough for a
# reasoned rejection, short enough to read in a notification.
REVIEW_NOTE_MAX_LENGTH = 2000

# Undoing a single approval (#3164) has the same offered and accepted times as
# undoing a rejection; both are defined in `crops.services`.
APPROVAL_UNDO_WINDOW_SECONDS = REJECTION_UNDO_WINDOW_SECONDS
APPROVAL_UNDO_ACCEPTED_SECONDS = REJECTION_UNDO_ACCEPTED_SECONDS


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
    # For a new entry: what each field would show without the proposed value.
    base: dict[str, dict[str, Any]] | None
    current: dict[str, dict[str, Any]]
    # The proposed stored value of each proposed field of the group.
    proposed: dict[str, Any]
    # field -> one of the CHANGE_* kinds, for each proposed field.
    changes: dict[str, str] = dataclass_field(default_factory=dict)
    # Whether a moderator may reject this group on its own.
    rejectable: bool = True
    # Effective protection and provenance context (#2418).
    protected: bool = False
    protected_inherited: bool = False
    current_provenance: dict[str, Any] | None = None
    proposed_provenance: dict[str, Any] | None = None
    # Reviewed or curated, own or inherited: a prepared change to it needs its
    # own decision (#2931).
    reviewed: bool = False
    # Set on a conflict a moderator may resolve towards the proposal (#2936):
    # it identifies the current values the review showed.
    conflict_token: str | None = None
    # Language version a notes proposal edits (#3069); ``None`` for other groups
    # or proposals submitted without an explicit language.
    notes_language_code: str | None = None
    # Original-language notes shown as read-only reference when a proposal adds
    # a new language version (#3392); ``None`` otherwise.
    notes_original_reference: dict[str, str] | None = None

    @property
    def decidable(self) -> bool:
        return self.status in DECIDABLE_GROUP_STATUSES

    def as_dict(self) -> dict[str, Any]:
        return {
            'key': self.key,
            'fields': list(self.fields),
            'status': self.status,
            'base': self.base,
            'current': self.current,
            'proposed': self.proposed,
            'changes': self.changes,
            'decidable': self.decidable,
            'rejectable': self.rejectable,
            'protected': self.protected,
            'protected_inherited': self.protected_inherited,
            'reviewed': self.reviewed,
            'conflict_token': self.conflict_token,
            'current_provenance': self.current_provenance,
            'proposed_provenance': self.proposed_provenance,
            'notes_language_code': self.notes_language_code,
            'notes_original_reference': self.notes_original_reference,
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
    proposal_revision: int = 1
    groups: tuple[FieldGroupReview, ...] = ()
    errors: Any = None
    # A new entry's values it would show from its species entry (#2415).
    inherited: dict[str, dict[str, Any]] = dataclass_field(default_factory=dict)
    # The published species entry a variety inherits from, as {'id', 'label'}.
    inherits_from: dict[str, Any] | None = None
    # The published entry that already has a new entry's identity.
    identity_conflict: dict[str, Any] | None = None
    # The recorded group decisions of a decided proposal.
    decisions: list[dict[str, Any]] = dataclass_field(default_factory=list)
    # Related pending duplicate / merge candidates (#2416).
    merge_candidates: tuple[dict[str, Any], ...] = ()
    # Advisory name hints of a new variety within its species and a match with
    # the crop type's own names (#2421), with the contributor's own explanation.
    name_suggestions: tuple[dict[str, Any], ...] = ()
    type_name_match: dict[str, str] | None = None
    # The species' canonical name and stored translations, so the client can name
    # the species in the UI language when it describes the type-name match.
    type_name_species: dict[str, Any] | None = None
    contributor_note: str = ''
    # The package of a change a moderator's token prepared (#2931).
    package: int | None = None
    # A prepared crop species correction: the species and names before and after.
    species_correction: dict[str, Any] | None = None
    # The types whose growth duration the entry or the proposal shows (#3500),
    # so a label names the type only where both occur. Empty while unknown.
    growth_duration_types: tuple[str, ...] = ()

    @property
    def bulk_blocker(self) -> str | None:
        """Why a bulk approval must leave this proposal to single review, or ``None`` (#2394).

        Pending duplicates only count when the review was built with its merge
        candidates, as every bulk path and the moderator review endpoints do.
        """
        if self.status == REVIEW_NOT_PENDING:
            return BULK_BLOCKER_NOT_PENDING
        if self.identity_conflict is not None:
            return BULK_BLOCKER_IDENTITY_CONFLICT
        if self.status in (REVIEW_CONFLICT, REVIEW_INVALID, REVIEW_UNKNOWN_BASE):
            return self.status
        if self.base_status == BASE_UNKNOWN:
            return BULK_BLOCKER_UNKNOWN_BASE
        if any(
            group.protected or (self.package is not None and group.reviewed)
            for group in self.groups if group.decidable
        ):
            return BULK_BLOCKER_PROTECTED
        if self.species_correction is not None and self.species_correction['variety_changed']:
            return BULK_BLOCKER_IDENTITY_CHANGE
        if (
            any(candidate['blocks_bulk_approval'] for candidate in self.merge_candidates)
            or self.name_suggestions or self.type_name_match
        ):
            return BULK_BLOCKER_POSSIBLE_DUPLICATE
        if self.status != REVIEW_APPROVABLE:
            return self.status
        return None

    @property
    def bulk_eligible(self) -> bool:
        """Whether a bulk or automatic approval may take this proposal as reviewed."""
        return self.bulk_blocker is None

    def as_dict(self) -> dict[str, Any]:
        return {
            'proposal': self.proposal_id,
            'proposal_updated_at': self.proposal_updated_at,
            'proposal_revision': self.proposal_revision,
            'kind': self.kind,
            'status': self.status,
            'base_status': self.base_status,
            'base_version': self.base_version,
            'current_version': self.current_version,
            'bulk_eligible': self.bulk_eligible,
            'bulk_blocker': self.bulk_blocker,
            'groups': [group.as_dict() for group in self.groups],
            'errors': self.errors,
            'inherited': self.inherited,
            'inherits_from': self.inherits_from,
            'identity_conflict': self.identity_conflict,
            'decisions': self.decisions,
            'merge_candidates': list(self.merge_candidates),
            'name_suggestions': list(self.name_suggestions),
            'type_name_match': self.type_name_match,
            'type_name_species': self.type_name_species,
            'contributor_note': self.contributor_note,
            'package': self.package,
            'species_correction': self.species_correction,
            'growth_duration_types': list(self.growth_duration_types),
        }


@dataclass(frozen=True)
class GroupDecision:
    """A moderator's decision on one field group, with an optional note."""

    group: str
    decision: str
    note: str = ''
    # The reviewed conflict's token: the statement that it was seen (#2936).
    conflict_token: str = ''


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
    if public_crop_restore_base_version(proposal) is not None:
        return BASE_RECORDED
    recorded = (proposal.base_state or {}).get('fields') if proposal.base_state else None
    if not isinstance(recorded, Mapping) or not recorded:
        return BASE_UNKNOWN
    fields = proposed_fields(proposal.proposed_data or {})
    if any(field not in recorded for _, group in proposal_field_groups(fields) for field in group):
        return BASE_UNKNOWN
    return BASE_RECORDED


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
    *,
    taxonomy_botanical_name: str = '',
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
        if (
            field == 'botanical_name'
            and taxonomy_botanical_name
            and is_unset_crop_value(states[field]['effective'])
        ):
            # Derived from the taxonomy, never stored: it only lets a repeated
            # canonical name count as already shown (#2420).
            states[field]['taxonomy_fallback'] = taxonomy_botanical_name
    return states


def _group_fields(fields: Iterable[str]) -> list[str]:
    return [field for _, group in proposal_field_groups(fields) for field in group]


def edit_proposal_base(
    public_crop: PublicCrop,
    fields: Iterable[str],
    *,
    base_revision: PublicCropRevision | None = None,
    notes_language_code: str | None = None,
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
        target_lang = normalize_language_code(notes_language_code)
        if target_lang and isinstance(base_revision.snapshot.get('translations'), Mapping):
            snapshot['notes'] = str(base_revision.snapshot['translations'].get(target_lang) or '')
    else:
        target_lang = normalize_language_code(notes_language_code)
        if target_lang:
            snapshot['notes'] = public_crop_note_in_language(public_crop, target_lang)[0]
    species_entry = _species_entry(public_crop)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    return {
        'base_version': version,
        'base_state': {
            'crop_species': public_crop.crop_species_id,
            'status': public_crop.status,
            'fields': _field_states(
                snapshot, _group_fields(fields), species_entry, species_snapshot,
                taxonomy_botanical_name=taxonomy_botanical_name_fallback(
                    public_crop.crop_species if public_crop.crop_species_id else None, None,
                ),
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
    fallback = state.get('taxonomy_fallback')
    if fallback and isinstance(value, str) and ' '.join(value.split()) == fallback:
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


def _conflict_token(
    fields: Iterable[str], current: Mapping[str, Mapping[str, Any]],
) -> str:
    """Identifies the current values of a conflicting group, as ``_same_state`` compares them.

    A species entry a variety inherits from can change without a new version
    of the variety, so the reviewed entry version alone does not show it.
    """
    state = [
        [field, *(current[field].get(key) for key in ('value', 'effective', 'inherited_from'))]
        for field in fields
    ]
    return hashlib.sha256(json.dumps(state, sort_keys=True, default=str).encode()).hexdigest()


def _validated_values(
    public_crop: PublicCrop, values: Mapping[str, Any],
) -> tuple[dict[str, Any] | None, Any]:
    """``values`` validated as a change of the entry, or ``(None, errors)``."""
    # The approval has always validated through the entry's update serializer;
    # imported here because serializers sit above services.
    from farm.crops.serializers.public import PublicCropUpdateSerializer

    serializer = PublicCropUpdateSerializer(
        public_crop,
        data=dict(values),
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


def _validated_edit_data(
    public_crop: PublicCrop,
    proposal: PublicCropChangeProposal,
    fields: Iterable[str] | None = None,
) -> tuple[dict[str, Any] | None, Any]:
    """The proposal's values (or those of ``fields``) validated against the entry."""
    selected = proposed_fields(proposal.proposed_data) if fields is None else fields
    return _validated_values(
        public_crop, {field: proposal.proposed_data[field] for field in selected},
    )


def _entry_reference(
    entry: PublicCrop | None,
    language_code: str | None = None,
) -> dict[str, Any] | None:
    if entry is None:
        return None
    return {'id': entry.pk, 'label': format_public_crop_label(entry, language_code)}


def _fallback_value(
    field: str, species_entry: PublicCrop | None, species_snapshot: Mapping[str, Any],
) -> Any:
    """The value a variety shows for ``field`` while its own is unset."""
    if species_entry is None or field not in PUBLIC_INHERITABLE_FIELDS:
        return None
    return species_snapshot.get(field)


def _field_change(field: str, state: Mapping[str, Any], value: Any, fallback: Any) -> str:
    """How proposing ``value`` changes what the entry in ``state`` stores and shows."""
    stored = state.get('value')
    if same_snapshot_value(value, stored, field=field):
        return CHANGE_UNCHANGED
    inheritable = not is_unset_crop_value(fallback)
    if is_unset_crop_value(value):
        return CHANGE_INHERITS if inheritable else CHANGE_REMOVED
    if is_unset_crop_value(stored):
        if not inheritable:
            return CHANGE_ADDED
        if same_snapshot_value(value, fallback, field=field):
            return CHANGE_SAME_AS_INHERITED
        return CHANGE_OVERRIDES_INHERITED
    return CHANGE_CHANGED


def shown_growth_duration_types(
    proposal: PublicCropChangeProposal, public_crop: PublicCrop,
    species_entry: PublicCrop | None = None,
) -> tuple[str, ...]:
    """The growth duration types the entry shows before or after the proposal."""
    owner = next(
        (entry for entry in (public_crop, species_entry)
         if entry and (entry.cultivation_types or entry.cultivation_type)),
        None,
    )
    shown = offered_growth_durations(
        owner.cultivation_types, owner.cultivation_type,
    ) if owner else set()
    proposed = (proposal.proposed_data or {}).get('cultivation_types')
    if isinstance(proposed, list) and proposed:
        shown |= offered_growth_durations(proposed, None)
    return tuple(item for item in GROWTH_DURATION_FIELDS if item in shown)


def _review(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    status: str,
    groups: tuple[FieldGroupReview, ...] = (),
    errors: Any = None,
    species_entry: PublicCrop | None = None,
    **details: Any,
) -> ProposalReview:
    return ProposalReview(
        proposal_id=proposal.pk,
        proposal_updated_at=proposal.updated_at.isoformat(),
        proposal_revision=proposal.revision or 1,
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
        decisions=list(proposal.group_decisions or []),
        package=proposal.package_id,
        growth_duration_types=shown_growth_duration_types(proposal, public_crop, species_entry),
        **details,
    )


def _identity_conflict(draft: PublicCrop) -> PublicCrop | None:
    """The published entry that already has the identity of ``draft``."""
    if not draft.crop_species_id or not _publication_identity_is_taken(draft):
        return None
    if is_species_level_entry(draft):
        return find_general_public_crop(draft.crop_species)
    return find_variety_identity_conflict(
        draft, names=[draft.variety], crop_species_id=draft.crop_species_id,
    )


def _group_provenance_kwargs(
    public_crop: PublicCrop,
    group_key: str,
    *,
    species_entry: PublicCrop | None,
    proposal: PublicCropChangeProposal,
    is_new_entry: bool = False,
) -> dict[str, Any]:
    protected, protected_inherited = is_group_effectively_protected(
        public_crop, group_key, species_entry=species_entry,
    )
    if is_new_entry:
        # A draft entry has no own published provenance yet; surface inherited
        # species-level provenance so moderators see why a general value is protected.
        current_prov = (
            effective_group_provenance(species_entry, group_key)
            if species_entry is not None and protected_inherited else None
        )
        if current_prov is not None:
            current_prov = {
                **current_prov,
                'inherited': True,
                'inherited_from': _entry_reference(species_entry),
            }
    else:
        current_prov = effective_group_provenance(
            public_crop, group_key, species_entry=species_entry,
        )
    raw_proposed = (
        proposal.proposed_provenance
        if isinstance(proposal.proposed_provenance, Mapping) else {}
    )
    proposed_prov = raw_proposed.get(group_key)
    return {
        'protected': protected,
        'protected_inherited': protected_inherited,
        'reviewed': is_group_effectively_reviewed(
            public_crop, group_key, species_entry=species_entry,
        ),
        'current_provenance': current_prov,
        'proposed_provenance': dict(proposed_prov) if isinstance(proposed_prov, Mapping) else None,
    }


def _new_entry_groups(
    draft: PublicCrop,
    species_entry: PublicCrop | None,
    species_snapshot: Mapping[str, Any],
    proposal: PublicCropChangeProposal,
) -> tuple[tuple[FieldGroupReview, ...], dict[str, dict[str, Any]]]:
    """Every value of a new entry as a decidable group, and the values it would inherit."""
    snapshot = build_public_crop_snapshot(draft)
    own = [
        field for field in PUBLIC_CROP_EDITABLE_FIELDS
        if not is_unset_crop_value(snapshot.get(field))
    ]
    groups = []
    for key, fields in proposal_field_groups(own):
        # What the entry would show for the group without the proposed values.
        without = _field_states({}, fields, species_entry, species_snapshot)
        proposed = {field: snapshot.get(field) for field in fields if field in own}
        groups.append(FieldGroupReview(
            key=key, fields=fields, status=GROUP_NEW, base=None, current=without,
            proposed=proposed,
            changes={
                field: _field_change(
                    field, without[field], value,
                    _fallback_value(field, species_entry, species_snapshot),
                )
                for field, value in proposed.items()
            },
            rejectable=key not in IDENTITY_GROUPS,
            **_group_provenance_kwargs(
                draft, key, species_entry=species_entry, proposal=proposal, is_new_entry=True,
            ),
        ))
    inherited = {
        field: _field_states({}, (field,), species_entry, species_snapshot)[field]
        for field in PUBLIC_CROP_EDITABLE_FIELDS
        if field not in own
        and not is_unset_crop_value(_fallback_value(field, species_entry, species_snapshot))
    }
    return tuple(groups), inherited


def _review_new_publish(
    proposal: PublicCropChangeProposal,
    draft: PublicCrop,
    *,
    language_code: str | None = None,
    parent_context: VarietyParentReviewContext | None = None,
) -> ProposalReview:
    species_entry = _species_entry(draft)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    groups, inherited = _new_entry_groups(draft, species_entry, species_snapshot, proposal)
    identity_conflict = _identity_conflict(draft)
    details = {
        'groups': groups,
        'inherited': inherited,
        'inherits_from': _entry_reference(species_entry, language_code),
        'identity_conflict': _entry_reference(identity_conflict, language_code),
        'species_entry': species_entry,
    }
    parent_id = proposal.proposed_data.get('_batch_public_parent_id')
    if parent_id and not PublicCrop.objects.filter(
        pk=parent_id, crop_species_id=draft.crop_species_id,
        status=PublicCrop.STATUS_PUBLISHED, variety_normalized='',
    ).exists():
        return _review(proposal, draft, status=REVIEW_DEPENDENCY_PENDING, **details)
    if identity_conflict is not None:
        return _review(proposal, draft, status=REVIEW_IDENTITY_CONFLICT, **details)
    if variety_parent_review_conflict(
        proposal, draft, species_entry=species_entry, parent_context=parent_context,
    ) is not None:
        return _review(proposal, draft, status=REVIEW_PARENT_CHANGED, **details)
    return _review(proposal, draft, status=REVIEW_APPROVABLE, **details)


def _review_restore(proposal: PublicCropChangeProposal, public_crop: PublicCrop) -> ProposalReview:
    # A restore replaces the whole entry with one version, so it is only
    # approvable against the exact version it was requested on.
    fields = proposed_fields(proposal.proposed_data)
    snapshot = build_public_crop_snapshot(public_crop)
    species_entry = _species_entry(public_crop)
    unchanged = public_crop.version == public_crop_restore_base_version(proposal)
    groups = tuple(
        FieldGroupReview(
            key=key,
            fields=group,
            status=GROUP_APPLY if unchanged else GROUP_CONFLICT,
            base=None,
            current=_field_states(snapshot, group, None, {}),
            proposed={field: proposal.proposed_data[field] for field in group if field in fields},
            # A restore brings back one whole version, never a part of it.
            rejectable=False,
            **_group_provenance_kwargs(
                public_crop, key, species_entry=species_entry, proposal=proposal,
            ),
        )
        for key, group in proposal_field_groups(fields)
    )
    return _review(
        proposal, public_crop, status=REVIEW_APPROVABLE if unchanged else REVIEW_CONFLICT,
        groups=groups, species_entry=species_entry,
    )


def _edit_review_snapshot(
    proposal: PublicCropChangeProposal, public_crop: PublicCrop, fields: Iterable[str],
) -> tuple[dict[str, Any], str | None, dict[str, str] | None]:
    """The entry's current values an edit is compared with, notes language and original reference.

    A notes edit is compared with the entry's note in the proposal's language, without
    another language as a fallback (#3069, #3234). The language is ``None`` when the
    proposal does not edit notes or was stored without a language.

    When a proposal adds notes in a language the entry does not have yet and the
    entry already has notes in its original language, the original-language note
    is returned as read-only reference context (#3392).
    """
    snapshot = dict(build_public_crop_snapshot(public_crop))
    proposed_data = proposal.proposed_data or {}
    notes_language = (
        normalize_language_code(proposed_data.get(NOTES_LANGUAGE_KEY))
        if 'notes' in fields else ''
    )
    notes_original_reference: dict[str, str] | None = None
    if notes_language:
        original_lang = normalize_language_code(public_crop.original_language_code)
        current_note = public_crop_note_in_language(public_crop, notes_language)[0]
        snapshot['notes'] = current_note
        if (
            is_unset_crop_value(current_note)
            and not is_unset_crop_value(proposed_data.get('notes'))
            and original_lang
            and original_lang != notes_language
        ):
            original_text = public_crop_note_in_language(public_crop, original_lang)[0]
            if not is_unset_crop_value(original_text):
                notes_original_reference = {
                    'language_code': original_lang,
                    'text': original_text,
                }
    return snapshot, notes_language or None, notes_original_reference


def _review_edit(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    lock: bool = False,
    language_code: str | None = None,
) -> tuple[ProposalReview, dict[str, Any]]:
    """The edit review and the validated values of the groups to apply."""
    data, errors = _validated_edit_data(public_crop, proposal)
    if data is None:
        return _review(proposal, public_crop, status=REVIEW_INVALID, errors=errors), {}
    prepared = prepare_public_crop_edit_values(public_crop, data)
    proposed_values = {field: json_safe(value) for field, value in prepared.items()}
    snapshot, notes_language, notes_original_reference = _edit_review_snapshot(
        proposal, public_crop, proposed_values,
    )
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
            # A changed species or status leaves nothing to compare values with.
            conflict_token=(
                _conflict_token(fields, current)
                if status == GROUP_CONFLICT and not context_changed else None
            ),
            changes={
                field: _field_change(
                    field, current[field], value,
                    _fallback_value(field, species_entry, species_snapshot),
                )
                for field, value in proposed.items()
            },
            notes_language_code=notes_language if 'notes' in fields else None,
            notes_original_reference=notes_original_reference if 'notes' in fields else None,
            **_group_provenance_kwargs(
                public_crop, key, species_entry=species_entry, proposal=proposal,
            ),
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
    review = _review(
        proposal, public_crop, status=status, groups=tuple(groups),
        inherits_from=_entry_reference(species_entry, language_code), species_entry=species_entry,
    )
    return review, to_apply


def _species_correction_request(proposal: PublicCropChangeProposal) -> dict[str, Any]:
    from farm.services.change_packages import SPECIES_CORRECTION_KEY

    request = (proposal.proposed_data or {}).get(SPECIES_CORRECTION_KEY)
    return request if isinstance(request, Mapping) else {}


def species_correction_base_holds(proposal: PublicCropChangeProposal) -> bool:
    """Whether the entry still has the species, variety and name a prepared correction saw.

    Like a field group of an edit, unrelated edits of the entry since then do
    not matter; a moved species, renamed variety or changed status does (#2931).
    """
    base = proposal.base_state or {}
    entry = proposal.public_crop
    return (
        base.get('crop_species') == entry.crop_species_id
        and (base.get('variety') or '') == (entry.variety or '')
        and (base.get('name') or '') == (entry.name or '')
        and base.get('status') == entry.status
    )


def _species_reference(species: CropSpecies | None, language_code: str | None) -> dict | None:
    if species is None:
        return None
    return {
        'id': species.pk,
        'name': species.canonical_name(language_code) if language_code else species.name,
        'status': species.status,
    }


def _species_correction_details(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    language_code: str | None = None,
) -> dict[str, Any]:
    """Old and new crop species, variety and the entry name the correction results in."""
    request = _species_correction_request(proposal)
    base = proposal.base_state or {}
    target = (
        CropSpecies.objects.prefetch_related('translations')
        .filter(pk=request.get('crop_species')).first()
    )
    source = (
        CropSpecies.objects.prefetch_related('translations')
        .filter(pk=base.get('crop_species')).first()
    )
    variety_from = base.get('variety') or ''
    variety_to = request['variety'] if isinstance(request.get('variety'), str) else variety_from
    target_name = target.canonical_name(public_crop.original_language_code) if target else ''
    return {
        'from_species': _species_reference(source, language_code),
        'to_species': _species_reference(target, language_code),
        'variety_from': variety_from,
        'variety_to': variety_to,
        'variety_changed': variety_to != variety_from,
        'name_from': base.get('name') or '',
        'resulting_name': format_crop_display_name(target_name, variety_to),
        'note': request.get('note') or '',
    }


def _review_species_correction(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    language_code: str | None = None,
) -> ProposalReview:
    """A prepared crop species correction, checked like the browser's relink would be."""
    from farm.services.public_crops import check_public_crop_species_relink_target

    details = _species_correction_details(proposal, public_crop, language_code=language_code)
    if not species_correction_base_holds(proposal):
        return _review(
            proposal, public_crop, status=REVIEW_CONFLICT, species_correction=details,
        )
    request = _species_correction_request(proposal)
    target = CropSpecies.objects.filter(pk=request.get('crop_species')).first()
    errors = None
    if target is None:
        errors = {'code': 'crop_species_missing', 'detail': 'The crop species no longer exists.'}
    else:
        try:
            check_public_crop_species_relink_target(
                public_crop=public_crop,
                crop_species=target,
                variety=request.get('variety') if isinstance(request.get('variety'), str) else None,
            )
        except PublicCropIdentityConflictError as error:
            return _review(
                proposal, public_crop, status=REVIEW_IDENTITY_CONFLICT,
                species_correction=details,
                identity_conflict=_entry_reference(error.conflicting_public_crop, language_code),
            )
        except (PublicCropSpeciesRelinkError, PublicCropStatusTransitionError) as error:
            errors = {'code': getattr(error, 'code', 'invalid'), 'detail': str(error)}
    return _review(
        proposal, public_crop,
        status=REVIEW_INVALID if errors else REVIEW_APPROVABLE,
        errors=errors,
        species_correction=details,
    )


def _approve_species_correction(
    proposal: PublicCropChangeProposal, locked: PublicCrop, user: Any,
) -> None:
    """Apply a prepared crop species correction with the browser's service and checks."""
    from farm.services.public_crops import (
        PublicCropPermissionError,
        relink_public_crop_species,
    )

    review = _review_species_correction(proposal, locked)
    if review.status == REVIEW_CONFLICT:
        raise ChangeProposalReviewError(
            'proposal_base_conflict',
            'The crop species or variety of this entry changed since the correction was '
            'prepared.',
            review=review,
        )
    request = _species_correction_request(proposal)
    try:
        relink_public_crop_species(
            public_crop=locked,
            user=user,
            crop_species=CropSpecies.objects.get(pk=request.get('crop_species')),
            note=request.get('note') or '',
            variety=request.get('variety') if isinstance(request.get('variety'), str) else None,
            base_version=locked.version,
        )
    except PublicCropIdentityConflictError as error:
        raise ChangeProposalReviewError(
            'duplicate_public_crop', str(error), review=review,
        ) from error
    except PublicCropPermissionError as error:
        raise ChangeProposalReviewError(
            getattr(error, 'code', None) or 'moderator_required', str(error),
            status_code=403, review=review,
        ) from error
    except (PublicCropSpeciesRelinkError, PublicCropStatusTransitionError) as error:
        raise ChangeProposalReviewError(
            'species_correction_invalid', str(error), status_code=400, review=review,
            reason=REVIEW_INVALID,
        ) from error
    except CropSpecies.DoesNotExist as error:
        raise ChangeProposalReviewError(
            'species_correction_invalid', 'The crop species no longer exists.',
            status_code=400, review=review, reason=REVIEW_INVALID,
        ) from error


def review_change_proposal(
    proposal: PublicCropChangeProposal,
    *,
    include_merge_candidates: bool = False,
    include_contributor_id: bool = False,
    language_code: str | None = None,
    parent_context: VarietyParentReviewContext | None = None,
) -> ProposalReview:
    """Read-only group-level review of ``proposal`` against the current library."""
    public_crop = proposal.public_crop
    if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
        return _review(proposal, public_crop, status=REVIEW_NOT_PENDING)
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        review = _review_new_publish(
            proposal, public_crop, language_code=language_code, parent_context=parent_context,
        )
    elif proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        review = _review_species_correction(proposal, public_crop, language_code=language_code)
    elif public_crop_proposed_restore_version(proposal) is not None:
        review = _review_restore(proposal, public_crop)
    else:
        review = _review_edit(proposal, public_crop, language_code=language_code)[0]
    if include_merge_candidates:
        from farm.services import moderation_queue

        candidates = tuple(
            moderation_queue.merge_candidates_for_proposal(
                proposal,
                language_code=language_code,
                include_contributor_id=include_contributor_id,
            ),
        )
        if candidates:
            review = replace(review, merge_candidates=candidates)
        if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
            review = replace(
                review,
                **_new_publish_name_review(
                    proposal, public_crop, language_code=language_code,
                ),
            )
    return review


def _new_publish_name_review(
    proposal: PublicCropChangeProposal,
    draft: PublicCrop,
    *,
    language_code: str | None = None,
) -> dict[str, Any]:
    """Name hints and the contributor's note for the moderator review of a new variety."""
    from farm.services.public_crop_name_suggestions import (
        find_name_suggestions,
        find_type_name_match,
        serialize_name_suggestion,
    )
    from farm.services.public_crop_proposal_dedupe import CONTRIBUTOR_NOTE_KEY

    note = str((proposal.proposed_data or {}).get(CONTRIBUTOR_NOTE_KEY) or '')
    species = draft.crop_species
    if species is None or not draft.variety_normalized:
        return {'contributor_note': note}
    species_display_name = species.localized_name(language_code)[0] if language_code else None
    match = find_type_name_match(crop_species=species, variety=draft.variety)
    return {
        'contributor_note': note,
        'name_suggestions': tuple(
            serialize_name_suggestion(item, display_name=species_display_name)
            for item in find_name_suggestions(
                crop_species=species, variety=draft.variety, exclude_ids=[draft.pk],
            )
        ),
        'type_name_match': match.as_dict() if match else None,
        'type_name_species': (
            {'name': species.name, 'translations': species.translations_by_language()}
            if match else None
        ),
    }


def _decided_new_publish_diff(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
) -> ProposalReview:
    """Reconstruct field-group diff for a decided/withdrawn new-publish contribution."""
    species_entry = _species_entry(public_crop)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    snapshot = dict(build_public_crop_snapshot(public_crop))
    rejected_values = (proposal.proposed_data or {}).get('_rejected_new_entry_values')
    if isinstance(rejected_values, Mapping):
        for field, value in rejected_values.items():
            if field in PUBLIC_CROP_EDITABLE_FIELDS:
                snapshot[field] = value
    own = [
        field for field in PUBLIC_CROP_EDITABLE_FIELDS
        if not is_unset_crop_value(snapshot.get(field))
    ]
    groups = []
    for key, fields in proposal_field_groups(own):
        without = _field_states({}, fields, species_entry, species_snapshot)
        proposed = {field: snapshot.get(field) for field in fields if field in own}
        groups.append(FieldGroupReview(
            key=key,
            fields=fields,
            status=GROUP_NEW,
            base=None,
            current=without,
            proposed=proposed,
            changes={
                field: _field_change(
                    field, without[field], value,
                    _fallback_value(field, species_entry, species_snapshot),
                )
                for field, value in proposed.items()
            },
            rejectable=key not in IDENTITY_GROUPS,
            **_group_provenance_kwargs(
                public_crop, key, species_entry=species_entry, proposal=proposal, is_new_entry=True,
            ),
        ))
    inherited = {
        field: _field_states({}, (field,), species_entry, species_snapshot)[field]
        for field in PUBLIC_CROP_EDITABLE_FIELDS
        if field not in own
        and not is_unset_crop_value(_fallback_value(field, species_entry, species_snapshot))
    }
    return _review(
        proposal,
        public_crop,
        status=REVIEW_NOT_PENDING,
        groups=tuple(groups),
        inherited=inherited,
        inherits_from=_entry_reference(species_entry),
        species_entry=species_entry,
    )


def _decided_edit_diff(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
) -> ProposalReview:
    """Build field-group diff against recorded base and current entry for a decided edit."""
    proposed_data = proposal.proposed_data or {}
    fields = proposed_fields(proposed_data)
    proposed_values = {field: json_safe(proposed_data[field]) for field in fields}
    snapshot, notes_language, notes_original_reference = _edit_review_snapshot(
        proposal, public_crop, fields,
    )
    species_entry = _species_entry(public_crop)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    recorded = (proposal.base_state or {}).get('fields') or None
    groups = []
    for key, group_fields in proposal_field_groups(fields):
        current = _field_states(snapshot, group_fields, species_entry, species_snapshot)
        proposed = {
            field: proposed_values[field]
            for field in group_fields
            if field in proposed_values
        }
        base = (
            {field: recorded[field] for field in group_fields if field in recorded}
            if recorded else None
        )
        # Compare proposed values against the recorded base (falling back to current
        # when the proposal predates base_state), so approved edits still display
        # what changed rather than showing "unchanged" against the updated entry.
        reference = base if base and all(field in base for field in proposed) else current
        groups.append(FieldGroupReview(
            key=key,
            fields=group_fields,
            status=GROUP_APPLY if base is not None else GROUP_UNKNOWN_BASE,
            base=base,
            current=current,
            proposed=proposed,
            changes={
                field: _field_change(
                    field, reference[field], value,
                    _fallback_value(field, species_entry, species_snapshot),
                )
                for field, value in proposed.items()
            },
            notes_language_code=notes_language if 'notes' in group_fields else None,
            notes_original_reference=(
                notes_original_reference if 'notes' in group_fields else None
            ),
            **_group_provenance_kwargs(
                public_crop, key, species_entry=species_entry, proposal=proposal,
            ),
        ))
    return _review(
        proposal,
        public_crop,
        status=REVIEW_NOT_PENDING,
        groups=tuple(groups),
        inherits_from=_entry_reference(species_entry),
        species_entry=species_entry,
    )


def build_contribution_diff(proposal: PublicCropChangeProposal) -> ProposalReview:
    """Return the field-group diff for a contribution in any status (pending or decided, #2502)."""
    if proposal.status == PublicCropChangeProposal.STATUS_PENDING:
        return review_change_proposal(proposal)
    public_crop = proposal.public_crop
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        return _decided_new_publish_diff(proposal, public_crop)
    if proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        return _review(
            proposal, public_crop, status=REVIEW_NOT_PENDING,
            species_correction=_species_correction_details(proposal, public_crop),
        )
    if public_crop_proposed_restore_version(proposal) is not None:
        return replace(_review_restore(proposal, public_crop), status=REVIEW_NOT_PENDING)
    return _decided_edit_diff(proposal, public_crop)


def _check_reviewed_state(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    *,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None = None,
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
    revision_mismatch = (
        expected_proposal_revision is not None
        and expected_proposal_revision != (proposal.revision or 1)
    )
    if (
        public_crop.version != expected_version
        or reviewed_at != proposal.updated_at
        or revision_mismatch
    ):
        raise ChangeProposalReviewError(
            'proposal_review_stale',
            'The entry or the proposal changed after it was reviewed.',
            current_version=public_crop.version,
            proposal_updated_at=proposal.updated_at.isoformat(),
            proposal_revision=proposal.revision or 1,
        )


def _resolve_group_decisions(
    review: ProposalReview,
    decisions: Mapping[str, GroupDecision],
    *,
    review_against_current: bool,
) -> list[dict[str, Any]]:
    """The decision records for ``decisions``, if they decide every open group validly."""
    open_groups = [group for group in review.groups if group.decidable]
    keys = {group.key for group in open_groups}
    if set(decisions) != keys:
        raise ChangeProposalReviewError(
            'group_decisions_mismatch',
            'Decide every open field group of the proposal exactly once.',
            review=review,
            missing=sorted(keys - set(decisions)),
            unknown=sorted(set(decisions) - keys),
        )
    accepted = [group for group in open_groups if decisions[group.key].decision == DECISION_ACCEPT]
    rejected = [group for group in open_groups if decisions[group.key].decision == DECISION_REJECT]
    _check_accepted_conflicts(review, accepted, decisions)
    if any(not group.rejectable for group in rejected):
        raise ChangeProposalReviewError(
            'group_not_rejectable',
            'This field group can only be decided with the whole proposal.',
            status_code=400,
            groups=[group.key for group in rejected if not group.rejectable],
        )
    if any(group.status == GROUP_UNKNOWN_BASE for group in accepted) and not review_against_current:
        raise ChangeProposalReviewError(
            'proposal_base_unknown',
            'This proposal has no recorded base; '
            'approve it only after reviewing it against the current entry.',
            review=review,
        )
    if review.kind == PublicCropChangeProposal.KIND_EDIT and open_groups and not accepted:
        raise ChangeProposalReviewError(
            'no_group_accepted',
            'Accept at least one field group, or reject the whole proposal.',
            status_code=400,
        )
    return [
        {
            'group': group.key,
            'fields': list(group.proposed),
            'decision': decisions[group.key].decision,
            'note': decisions[group.key].note,
            # The moderator knowingly overwrote a newer value (#2936).
            **(
                {'replaced_newer_value': True}
                if group.status == GROUP_CONFLICT and group in accepted else {}
            ),
        }
        for group in open_groups
    ]


def _check_accepted_conflicts(
    review: ProposalReview,
    accepted: list[FieldGroupReview],
    decisions: Mapping[str, GroupDecision],
) -> None:
    """Accept a conflicting group only with the token of the values the moderator saw (#2936)."""
    conflicts = [group for group in accepted if group.status == GROUP_CONFLICT]
    if any(
        group.conflict_token is None or not decisions[group.key].conflict_token
        for group in conflicts
    ):
        raise ChangeProposalReviewError(
            'proposal_base_conflict',
            'Accepting a conflicting field group overwrites newer values; '
            'send the conflict_token of the values reviewed.',
            review=review,
        )
    if any(decisions[group.key].conflict_token != group.conflict_token for group in conflicts):
        raise ChangeProposalReviewError(
            'proposal_review_stale',
            'The values of a conflicting field group changed after they were reviewed.',
            review=review,
        )


def _decided_fields(records: Iterable[Mapping[str, Any]], decision: str) -> list[str]:
    return [
        field
        for record in records if record['decision'] == decision
        for field in record['fields']
    ]


def _filter_provenance_for_groups(
    provenance: Mapping[str, Any] | None,
    allowed_groups: Iterable[str],
) -> dict[str, Any] | None:
    if not provenance:
        return None
    allowed = set(allowed_groups)
    filtered = {key: val for key, val in provenance.items() if key in allowed}
    return filtered or None


def _approve_edit_groups(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    user: Any,
    review: ProposalReview,
    decisions: Mapping[str, GroupDecision],
    *,
    review_against_current: bool,
    provenance_updates: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Apply the accepted groups of an edit, validated as the resulting entry."""
    records = _resolve_group_decisions(
        review, decisions, review_against_current=review_against_current,
    )
    accepted_groups = [
        record['group'] for record in records if record['decision'] == DECISION_ACCEPT
    ]
    fields = _decided_fields(records, DECISION_ACCEPT)
    if fields:
        data, errors = _validated_edit_data(public_crop, proposal, fields)
        if data is None:
            raise _invalid_result(errors)
        notes_lang = (
            normalize_language_code((proposal.proposed_data or {}).get(NOTES_LANGUAGE_KEY)) or None
            if 'notes' in data else None
        )
        update_public_crop_directly(
            public_crop=public_crop,
            user=user,
            data=data,
            provenance_updates=_filter_provenance_for_groups(provenance_updates, accepted_groups),
            proposal_author=proposal.proposed_by,
            proposed_provenance=_filter_provenance_for_groups(
                proposal.proposed_provenance, accepted_groups,
            ),
            notes_language_code=notes_lang,
        )
    return records


def _invalid_result(errors: Any) -> ChangeProposalReviewError:
    return ChangeProposalReviewError(
        'group_result_invalid',
        'The accepted field groups do not make a valid entry on their own.',
        status_code=400,
        errors=errors,
    )


def _unset_value(field: str) -> Any:
    """What an entry stores for ``field`` when it has no value of its own."""
    model_field = PublicCrop._meta.get_field(field)
    if model_field.has_default() and callable(model_field.default):
        return model_field.default()
    return None if model_field.null else ''


def _omit_new_entry_values(draft: PublicCrop, fields: list[str]) -> None:
    """Leave the rejected values out of a new entry, if the rest is a valid entry."""
    if not fields:
        return
    data, errors = _validated_values(draft, {field: _unset_value(field) for field in fields})
    if data is None:
        raise _invalid_result(errors)
    for field in fields:
        set_crop_field_value(draft, field, _unset_value(field))
    draft.save()


def _approve_edit(
    proposal: PublicCropChangeProposal,
    public_crop: PublicCrop,
    user: Any,
    *,
    review_against_current: bool,
    decisions: Mapping[str, GroupDecision] | None = None,
    provenance_updates: Mapping[str, Any] | None = None,
) -> list[dict[str, Any]]:
    review, to_apply = _review_edit(proposal, public_crop, lock=True)
    if review.status == REVIEW_INVALID:
        raise ApiValidationError(review.errors)
    if decisions is not None:
        return _approve_edit_groups(
            proposal, public_crop, user, review, decisions,
            review_against_current=review_against_current,
            provenance_updates=provenance_updates,
        )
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
        applied_groups = [group.key for group in review.groups if group.decidable]
        notes_lang = (
            normalize_language_code((proposal.proposed_data or {}).get(NOTES_LANGUAGE_KEY)) or None
            if 'notes' in to_apply else None
        )
        update_public_crop_directly(
            public_crop=public_crop,
            user=user,
            data=to_apply,
            provenance_updates=_filter_provenance_for_groups(provenance_updates, applied_groups),
            proposal_author=proposal.proposed_by,
            proposed_provenance=_filter_provenance_for_groups(
                proposal.proposed_provenance, applied_groups,
            ),
            notes_language_code=notes_lang,
        )
    return []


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


def clean_group_decisions(value: Any) -> dict[str, GroupDecision] | None:
    """The moderator's decision per field group, or ``None`` to decide the whole proposal."""
    if value is None:
        return None
    invalid = ChangeProposalReviewError(
        'invalid_group_decisions',
        'Group decisions must be a list of {"group", "decision": "accept" or "reject", "note", '
        '"conflict_token"}.',
        status_code=400,
    )
    if not isinstance(value, list):
        raise invalid
    decisions: dict[str, GroupDecision] = {}
    for item in value:
        if (
            not isinstance(item, dict)
            or not isinstance(item.get('group'), str)
            or item.get('decision') not in (DECISION_ACCEPT, DECISION_REJECT)
            or item['group'] in decisions
            or not isinstance(item.get('conflict_token') or '', str)
        ):
            raise invalid
        decisions[item['group']] = GroupDecision(
            group=item['group'],
            decision=item['decision'],
            note=clean_review_note(item.get('note')),
            conflict_token=item.get('conflict_token') or '',
        )
    return decisions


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
    proposal: PublicCropChangeProposal,
    status: str,
    user: Any,
    review_note: str,
    group_decisions: list[dict[str, Any]] | None = None,
    *,
    save_proposed_data: bool = False,
) -> None:
    proposal.status = status
    proposal.active_dedupe_key = None
    proposal.reviewed_by = user
    proposal.reviewed_at = timezone.now()
    proposal.review_note = review_note
    proposal.group_decisions = group_decisions or []
    proposal.rejection_undo_token = None
    proposal.rejection_undo_expires_at = None
    proposal.rejection_notification_id = None
    proposal.approval_undo_token = None
    proposal.approval_undo_expires_at = None
    proposal.approval_notification_id = None
    proposal.approval_undo_snapshot = {}
    update_fields = [
        'status', 'active_dedupe_key', 'reviewed_by', 'reviewed_at',
        'review_note', 'group_decisions',
        'rejection_undo_token', 'rejection_undo_expires_at', 'rejection_notification_id',
        'approval_undo_token', 'approval_undo_expires_at', 'approval_notification_id',
        'approval_undo_snapshot',
        'updated_at',
    ]
    if save_proposed_data:
        update_fields.append('proposed_data')
    proposal.save(update_fields=update_fields)


def _snapshot_omitted_new_entry_values(
    proposal: PublicCropChangeProposal,
    draft: PublicCrop,
    rejected_fields: list[str],
) -> bool:
    """Capture submitted values of rejected new-entry fields before they are cleared."""
    if not rejected_fields:
        return False
    snapshot = build_public_crop_snapshot(draft)
    omitted = {field: json_safe(snapshot.get(field)) for field in rejected_fields}
    proposal.proposed_data = {
        **(proposal.proposed_data or {}),
        '_rejected_new_entry_values': omitted,
    }
    return True


def _check_bulk_eligible(proposal: PublicCropChangeProposal, locked: PublicCrop) -> None:
    """Refuse a bulk approval of a proposal that needs a moderator's own decision (#2394).

    Runs under the row locks of the approval, so the review reflects every
    earlier write, including earlier approvals of the same batch. A message
    on the contribution takes the same proposal lock, so an open question or
    an unread reply (#2753) is seen here too.
    """
    _species_entry(locked, lock=True)
    proposal.public_crop = locked
    review = review_change_proposal(proposal, include_merge_candidates=True)
    blocker = contribution_messages.thread_bulk_blocker(proposal) or review.bulk_blocker
    if blocker is not None:
        raise ChangeProposalReviewError(
            'bulk_approval_not_eligible',
            'This proposal needs a decision in the single review.',
            review=review,
            reason=blocker,
        )


def is_approval_undoable_proposal(proposal: PublicCropChangeProposal) -> bool:
    """Only single edit or new-entry approvals outside packages are undoable (#3164)."""
    return (
        proposal.package_id is None
        and proposal.kind in (
            PublicCropChangeProposal.KIND_EDIT,
            PublicCropChangeProposal.KIND_NEW_PUBLISH,
        )
        and public_crop_proposed_restore_version(proposal) is None
    )


def _max_revision_id(public_crop: PublicCrop) -> int | None:
    return public_crop.revisions.aggregate(max_id=Max('id'))['max_id']


def _max_trade_name_event_id(public_crop: PublicCrop) -> int | None:
    return public_crop.trade_name_events.aggregate(max_id=Max('id'))['max_id']


def _capture_trade_names(public_crop: PublicCrop) -> list[dict[str, Any]]:
    return [
        {
            'language_code': row.language_code,
            'name': row.name,
            'source_url': row.source_url,
            'created_by_id': row.created_by_id,
            'updated_by_id': row.updated_by_id,
        }
        for row in public_crop.trade_names.order_by('language_code')
    ]


def _capture_edit_undo_before(locked: PublicCrop) -> dict[str, Any]:
    return {
        'kind': PublicCropChangeProposal.KIND_EDIT,
        'before_version': locked.version,
        'before_snapshot': json_safe(build_public_crop_snapshot(locked)),
        'before_variety_normalized': locked.variety_normalized,
        'before_field_provenance': copy.deepcopy(
            locked.field_provenance if isinstance(locked.field_provenance, dict) else {},
        ),
        'before_translations': locked.descriptions_by_language(),
        'before_trade_names': _capture_trade_names(locked),
    }


def _capture_new_publish_undo_before(locked: PublicCrop) -> dict[str, Any]:
    return {
        'kind': PublicCropChangeProposal.KIND_NEW_PUBLISH,
        'before': {
            'snapshot': json_safe(build_public_crop_snapshot(locked)),
            'name': locked.name,
            'name_normalized': locked.name_normalized,
            'variety_normalized': locked.variety_normalized,
            'status': locked.status,
            'removal_reason': locked.removal_reason,
            'status_note': locked.status_note,
            'published_at': locked.published_at.isoformat() if locked.published_at else None,
            'version': locked.version,
            'field_provenance': copy.deepcopy(
                locked.field_provenance if isinstance(locked.field_provenance, dict) else {},
            ),
            'translations': locked.descriptions_by_language(),
            'species_change_entry_count': locked.species_change_entries.count(),
            'other_proposal_count': locked.change_proposals.count(),
            'report_count': locked.reports.count(),
            'discussion_topic_count': locked.discussion_topics.count(),
            'relink_request_count': locked.species_relink_requests.count(),
        },
    }


def _finalize_approval_undo_snapshot(
    *,
    before: dict[str, Any],
    locked: PublicCrop,
    proposal: PublicCropChangeProposal,
    undo_collector: dict[str, Any],
) -> dict[str, Any]:
    common = {
        'proposal_updated_at': proposal.updated_at.isoformat(),
        'proposal_reviewed_at': proposal.reviewed_at.isoformat() if proposal.reviewed_at else None,
        'proposal_revision': proposal.revision or 1,
        'after_version': locked.version,
        'after_entry_updated_at': locked.updated_at.isoformat(),
        'after_max_revision_id': _max_revision_id(locked),
        'after_max_trade_name_event_id': _max_trade_name_event_id(locked),
    }
    if before['kind'] == PublicCropChangeProposal.KIND_EDIT:
        entry_changed = locked.version != before['before_version']
        after_translations = locked.descriptions_by_language()
        after_trade_name_langs = set(
            locked.trade_names.values_list('language_code', flat=True),
        )
        pruned_trade_names = [
            row for row in before['before_trade_names']
            if row['language_code'] not in after_trade_name_langs
        ]
        approval_snapshot = None
        if entry_changed:
            approval_snapshot = json_safe(build_public_crop_snapshot(locked))
            approval_snapshot['translations'] = after_translations
        return {
            'kind': PublicCropChangeProposal.KIND_EDIT,
            **common,
            'entry_changed': entry_changed,
            'before_version': before['before_version'],
            'before_snapshot': before['before_snapshot'],
            'before_variety_normalized': before['before_variety_normalized'],
            'before_field_provenance': before['before_field_provenance'],
            'before_translations': before['before_translations'],
            'after_translations': after_translations,
            'approval_snapshot': approval_snapshot,
            'pruned_trade_names': pruned_trade_names,
        }
    return {
        'kind': PublicCropChangeProposal.KIND_NEW_PUBLISH,
        **common,
        'before': before['before'],
        'after_translations': locked.descriptions_by_language(),
        'created_revision_id': undo_collector.get('created_revision_id'),
        'general_entry': undo_collector.get('general_entry'),
        'project_crops': undo_collector.get('project_crops') or [],
    }


@transaction.atomic
def _approve_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: str,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
    review_against_current: bool,
    decisions: Mapping[str, GroupDecision] | None,
    provenance_updates: Mapping[str, Any] | None = None,
    require_bulk_eligible: bool = False,
    ai_suggestion_submitted_at: Any = None,
    enable_undo: bool = False,
) -> PublicCropChangeProposal:
    from farm.services import moderation_suggestions

    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    proposal = _lock_pending_proposal(locked, proposal_id)
    _check_reviewed_state(
        proposal, locked,
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )
    if require_bulk_eligible:
        _check_bulk_eligible(proposal, locked)
    # Read before the approval changes the entry version (#2751).
    suggestion = moderation_suggestions.current_suggestion(
        proposal, locked, ai_suggestion_submitted_at,
    )
    can_undo = (
        enable_undo
        and not require_bulk_eligible
        and is_approval_undoable_proposal(proposal)
    )
    undo_before: dict[str, Any] | None = None
    undo_collector: dict[str, Any] | None = None
    if can_undo:
        if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
            undo_before = _capture_new_publish_undo_before(locked)
            undo_collector = {}
        else:
            undo_before = _capture_edit_undo_before(locked)
    records: list[dict[str, Any]] = []
    save_proposed_data = False
    with prepared_change_origin(proposal):
        records, save_proposed_data = _apply_approval(
            proposal, locked, user,
            decisions=decisions,
            review_against_current=review_against_current,
            provenance_updates=provenance_updates,
            undo_collector=undo_collector,
        )
    partial = any(record['decision'] == DECISION_REJECT for record in records)
    _record_decision(
        proposal,
        PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED
        if partial else PublicCropChangeProposal.STATUS_APPROVED,
        user, review_note, records,
        save_proposed_data=save_proposed_data,
    )
    if can_undo and undo_before is not None:
        locked.refresh_from_db()
        proposal.public_crop = locked
        undo_expires_at = proposal.reviewed_at + timedelta(seconds=APPROVAL_UNDO_ACCEPTED_SECONDS)
        undo_token = secrets.token_urlsafe(32)
        proposal.approval_undo_token = undo_token
        proposal.approval_undo_expires_at = undo_expires_at
        proposal.approval_undo_snapshot = _finalize_approval_undo_snapshot(
            before=undo_before,
            locked=locked,
            proposal=proposal,
            undo_collector=undo_collector or {},
        )
        # Hold the approval notification until the undo window expires so the
        # contributor never sees an approval that is undone (#3164).
        notification = (
            notify_change_proposal_reviewed(proposal, visible_at=undo_expires_at)
            if should_notify_contributor(proposal, user, bulk=False) else None
        )
        proposal.approval_notification_id = notification.pk if notification is not None else None
        # Omit 'updated_at' so it stays identical to snapshot['proposal_updated_at']
        # and the HTTP response returned to the moderator.
        proposal.save(update_fields=[
            'approval_undo_token',
            'approval_undo_expires_at',
            'approval_notification_id',
            'approval_undo_snapshot',
        ])
    moderation_suggestions.record_decision_outcome(proposal, suggestion)
    return proposal


def _apply_approval(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    user: Any,
    *,
    decisions: Mapping[str, GroupDecision] | None,
    review_against_current: bool,
    provenance_updates: Mapping[str, Any] | None,
    undo_collector: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], bool]:
    """Write what an approval changes in the library; return the group decisions."""
    records: list[dict[str, Any]] = []
    save_proposed_data = False
    if proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        if decisions is not None:
            raise ChangeProposalReviewError(
                'group_not_rejectable',
                'A crop species correction can only be decided as a whole.',
                status_code=400,
            )
        _approve_species_correction(proposal, locked, user)
    elif proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        review = _review_new_publish(proposal, locked)
        if review.status == REVIEW_DEPENDENCY_PENDING:
            raise ChangeProposalReviewError(
                'copublished_parent_not_approved',
                'Review the general crop publication before this variety.',
            )
        accepted_groups = [group.key for group in review.groups]
        rejected_groups: set[str] = set()
        if decisions is not None:
            records = _resolve_group_decisions(
                review, decisions, review_against_current=review_against_current,
            )
            accepted_groups = [
                record['group'] for record in records if record['decision'] == DECISION_ACCEPT
            ]
            rejected_groups = {
                record['group'] for record in records if record['decision'] == DECISION_REJECT
            }
            rejected_fields = _decided_fields(records, DECISION_REJECT)
            save_proposed_data = _snapshot_omitted_new_entry_values(
                proposal, locked, rejected_fields,
            )
            _omit_new_entry_values(locked, rejected_fields)
        source_crop_id = proposal.proposed_data.get('_source_crop_id')
        new_publish_provenance = (
            {
                group: meta
                for group, meta in proposal.proposed_provenance.items()
                if group not in rejected_groups
            }
            if isinstance(proposal.proposed_provenance, Mapping)
            else None
        )
        approve_new_publish_proposal(
            public_crop=locked,
            source_crop=Crop.objects.filter(pk=source_crop_id).first() if source_crop_id else None,
            publish_as_general=bool(proposal.proposed_data.get('_publish_as_general')),
            user=user,
            parent_decision=proposal.proposed_data.get('_variety_parent'),
            expected_source_version=proposal.proposed_data.get('_source_updated_at'),
            provenance_updates=_filter_provenance_for_groups(provenance_updates, accepted_groups),
            proposed_provenance=new_publish_provenance or None,
            proposal_author=proposal.proposed_by,
            review_against_current=review_against_current,
            undo_collector=undo_collector,
        )
    elif public_crop_proposed_restore_version(proposal) is not None:
        if decisions is not None:
            raise ChangeProposalReviewError(
                'group_not_rejectable',
                'A version restore can only be decided as a whole.',
                status_code=400,
            )
        if locked.crop_species_id and locked.crop_species.is_pending:
            raise ChangeProposalReviewError(
                'crop_species_pending',
                'The crop species of this entry is still awaiting moderation.',
            )
        approve_public_crop_version_restore(proposal, user)
    else:
        records = _approve_edit(
            proposal, locked, user,
            review_against_current=review_against_current,
            decisions=decisions,
            provenance_updates=provenance_updates,
        )
    return records, save_proposed_data


def approve_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: Any = '',
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None = None,
    review_against_current: bool = False,
    group_decisions: Any = None,
    group_provenance: Any = None,
    require_bulk_eligible: bool = False,
    ai_suggestion_submitted_at: Any = None,
    enable_undo: bool = False,
) -> PublicCropChangeProposal:
    """Approve one proposal exactly as reviewed, or raise without writing anything.

    ``expected_version``, ``expected_proposal_updated_at`` and
    ``expected_proposal_revision`` identify the entry version and proposal
    revision the moderator reviewed.
    ``review_against_current`` is the explicit confirmation an unknown-base
    proposal needs. ``group_decisions`` accepts or rejects each open field
    group (#2415); without it the proposal is approved as a whole.
    ``group_provenance`` optionally records moderator-reviewed/curated status,
    protection and sources for accepted groups (#2418).
    ``ai_suggestion_submitted_at`` names the AI suggestion the moderator saw;
    only that one is compared with the decision (#2751).
    ``require_bulk_eligible`` refuses, under the write locks, a proposal a
    bulk approval has to leave to single review (#2394). ``enable_undo`` arms
    the 12-second approval undo window and holds the contributor notification
    for eligible single approvals (#3164). The decision, the entry's new
    version and its history are written in one transaction; the contributor is
    notified after it when no undo window is active.
    """
    from farm.services.public_crops import dismiss_change_proposal_notifications

    review_note = clean_review_note(review_note)
    validated_provenance = (
        validate_moderator_provenance_updates(group_provenance, public_crop)
        if group_provenance is not None else None
    )
    proposal = _approve_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        review_note=review_note,
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
        review_against_current=review_against_current,
        decisions=clean_group_decisions(group_decisions),
        provenance_updates=validated_provenance,
        require_bulk_eligible=require_bulk_eligible,
        ai_suggestion_submitted_at=ai_suggestion_submitted_at,
        enable_undo=enable_undo,
    )
    dismiss_change_proposal_notifications(proposal)
    if (
        not proposal.approval_undo_token
        and should_notify_contributor(proposal, user, bulk=require_bulk_eligible)
    ):
        notify_change_proposal_reviewed(proposal)
    if not require_bulk_eligible:
        # A bulk approval settles its packages once, after the batch.
        settle_packages([proposal.package_id], user)
    return proposal


def _check_optional_reject_state(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    *,
    expected_version: int | None,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
) -> None:
    if (
        expected_version is None
        and expected_proposal_updated_at is None
        and expected_proposal_revision is None
    ):
        return
    if expected_proposal_updated_at is not None:
        _check_reviewed_state(
            proposal,
            locked,
            expected_version=expected_version if expected_version is not None else locked.version,
            expected_proposal_updated_at=expected_proposal_updated_at,
            expected_proposal_revision=expected_proposal_revision,
        )
        return
    if (
        expected_proposal_revision is not None
        and expected_proposal_revision != (proposal.revision or 1)
    ) or (expected_version is not None and locked.version != expected_version):
        raise ChangeProposalReviewError(
            'proposal_review_stale',
            'The entry or the proposal changed after it was reviewed.',
            current_version=locked.version,
            proposal_updated_at=proposal.updated_at.isoformat(),
            proposal_revision=proposal.revision or 1,
        )


@transaction.atomic
def _reject_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: str,
    expected_version: int | None = None,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
    ai_suggestion_submitted_at: Any = None,
) -> PublicCropChangeProposal:
    from farm.services import moderation_suggestions

    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    proposal = _lock_pending_proposal(locked, proposal_id)
    _check_optional_reject_state(
        proposal,
        locked,
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )
    suggestion = moderation_suggestions.current_suggestion(
        proposal, locked, ai_suggestion_submitted_at,
    )
    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        reject_new_publish_proposal(public_crop=locked, user=user)
        proposal.public_crop = locked
    now = timezone.now()
    undo_expires_at = now + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS)
    undo_token = secrets.token_urlsafe(32)
    proposal.status = PublicCropChangeProposal.STATUS_REJECTED
    proposal.active_dedupe_key = None
    proposal.reviewed_by = user
    proposal.reviewed_at = now
    proposal.review_note = review_note
    proposal.group_decisions = []
    proposal.rejection_undo_token = undo_token
    proposal.rejection_undo_expires_at = undo_expires_at
    proposal.approval_undo_token = None
    proposal.approval_undo_expires_at = None
    proposal.approval_notification_id = None
    proposal.approval_undo_snapshot = {}
    # Hold the rejection notification until the undo window expires so the
    # contributor never sees a misleading rejection that is undone (#2380).
    notification = (
        notify_change_proposal_reviewed(proposal, visible_at=undo_expires_at)
        if should_notify_contributor(proposal, user, bulk=False) else None
    )
    proposal.rejection_notification_id = notification.pk if notification is not None else None
    proposal.save(update_fields=[
        'status',
        'active_dedupe_key',
        'reviewed_by',
        'reviewed_at',
        'review_note',
        'group_decisions',
        'rejection_undo_token',
        'rejection_undo_expires_at',
        'rejection_notification_id',
        'approval_undo_token',
        'approval_undo_expires_at',
        'approval_notification_id',
        'approval_undo_snapshot',
        'updated_at',
    ])
    moderation_suggestions.record_decision_outcome(proposal, suggestion)
    return proposal


def reject_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    review_note: Any = '',
    expected_version: int | None = None,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
    ai_suggestion_submitted_at: Any = None,
) -> PublicCropChangeProposal:
    """Reject one pending proposal; the contributor's notice is held during the undo window.

    ``ai_suggestion_submitted_at`` names the AI suggestion the moderator saw
    (#2751); only that one is compared with the decision.
    """
    from farm.services.public_crops import dismiss_change_proposal_notifications

    proposal = _reject_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        review_note=clean_review_note(review_note),
        expected_version=expected_version,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
        ai_suggestion_submitted_at=ai_suggestion_submitted_at,
    )
    dismiss_change_proposal_notifications(proposal)
    settle_packages([proposal.package_id], user)
    return proposal


def _restorable_active_dedupe_key(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
) -> str | None:
    """Compute the active_dedupe_key to restore when returning a proposal to pending (#2380)."""
    if proposal.proposed_by_id is None:
        return None
    from farm.services.public_crop_proposal_dedupe import (
        edit_dedupe_key,
        new_publish_dedupe_key,
        restore_dedupe_key,
    )

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        return new_publish_dedupe_key(
            user_id=proposal.proposed_by_id,
            source_crop_id=proposal.source_crop_id,
            publish_as_general=bool((proposal.proposed_data or {}).get('_publish_as_general')),
            source_project_id=proposal.source_project_id,
            crop_species_id=locked.crop_species_id,
            variety_normalized=locked.variety_normalized,
        )
    if public_crop_proposed_restore_version(proposal) is not None:
        return restore_dedupe_key(proposal.proposed_by_id, locked.pk)
    if proposal.kind == PublicCropChangeProposal.KIND_SPECIES_CORRECTION:
        from farm.services.change_packages import species_correction_dedupe_key

        if proposal.package_id is None:
            return None
        return species_correction_dedupe_key(
            proposal.proposed_by_id, locked.pk, proposal.package_id,
        )
    return edit_dedupe_key(proposal.proposed_by_id, locked.pk, proposal.package_id)


def _rejection_undo_conflict() -> ChangeProposalReviewError:
    return ChangeProposalReviewError(
        'rejection_undo_conflict',
        'This rejection cannot be undone because the contribution was acted on afterwards.',
        status_code=409,
    )


def _proposal_reopen_conflict(
    code: str = 'proposal_reopen_conflict',
    detail: str = 'This proposal cannot be reopened because its state or target entry has changed.',
) -> ChangeProposalReviewError:
    return ChangeProposalReviewError(
        code,
        detail,
        status_code=409,
    )


def _check_expected_proposal_state(
    proposal: PublicCropChangeProposal,
    *,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
    conflict_factory: Any,
) -> None:
    if (
        expected_proposal_revision is not None
        and expected_proposal_revision != (proposal.revision or 1)
    ):
        raise conflict_factory()

    if expected_proposal_updated_at is not None:
        try:
            expected_ts = parse_datetime(str(expected_proposal_updated_at))
        except ValueError:
            expected_ts = None
        if expected_ts is None or expected_ts != proposal.updated_at:
            raise conflict_factory()


def _validate_rejection_undo_target(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    *,
    user: Any,
    undo_token: str,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
) -> None:
    """Verify the locked proposal still matches the rejecting moderator's active rejection."""
    if (
        proposal.status != PublicCropChangeProposal.STATUS_REJECTED
        or bool(proposal.group_decisions)
        or proposal.reviewed_by_id != getattr(user, 'pk', None)
        or not proposal.rejection_undo_token
        or not secrets.compare_digest(proposal.rejection_undo_token, undo_token)
    ):
        raise _rejection_undo_conflict()

    _check_expected_proposal_state(
        proposal,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
        conflict_factory=_rejection_undo_conflict,
    )

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        draft_changed_after_rejection = (
            proposal.reviewed_at is not None
            and locked.status_changed_at is not None
            and locked.status_changed_at > proposal.reviewed_at
        )
        if (
            locked.status != PublicCrop.STATUS_REMOVED
            or locked.removal_reason != PublicCrop.REMOVAL_REASON_PROPOSAL_REJECTED
            or locked.status_changed_by_id != getattr(user, 'pk', None)
            or draft_changed_after_rejection
        ):
            raise _rejection_undo_conflict()
    elif locked.status != PublicCrop.STATUS_PUBLISHED:
        raise _rejection_undo_conflict()

    now = timezone.now()
    if proposal.rejection_undo_expires_at is None or now >= proposal.rejection_undo_expires_at:
        raise ChangeProposalReviewError(
            'rejection_undo_expired',
            'The undo window for this rejection has expired.',
            status_code=409,
        )


def _validate_reopen_rejected_target(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    *,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
) -> None:
    """Verify a rejected proposal and its target entry can safely return to pending (#2603)."""
    if (
        proposal.status != PublicCropChangeProposal.STATUS_REJECTED
        or bool(proposal.group_decisions)
        or proposal.merged_into_id is not None
    ):
        raise _proposal_reopen_conflict(
            'reopen_not_rejected',
            'Only rejected proposals can be reopened.',
        )

    _check_expected_proposal_state(
        proposal,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
        conflict_factory=_proposal_reopen_conflict,
    )

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        draft_changed_after_rejection = (
            proposal.reviewed_at is not None
            and locked.status_changed_at is not None
            and locked.status_changed_at > proposal.reviewed_at
        )
        other_pending_on_draft = (
            PublicCropChangeProposal.objects
            .filter(
                public_crop=locked,
                status=PublicCropChangeProposal.STATUS_PENDING,
            )
            .exclude(pk=proposal.pk)
            .exists()
        )
        if (
            locked.status != PublicCrop.STATUS_REMOVED
            or locked.removal_reason != PublicCrop.REMOVAL_REASON_PROPOSAL_REJECTED
            or draft_changed_after_rejection
            or other_pending_on_draft
        ):
            raise _proposal_reopen_conflict()
    elif locked.status != PublicCrop.STATUS_PUBLISHED:
        raise _proposal_reopen_conflict()


def _available_active_dedupe_key(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
) -> str | None:
    candidate = _restorable_active_dedupe_key(proposal, locked)
    if candidate is None:
        return None
    taken = (
        PublicCropChangeProposal.objects
        .select_for_update()
        .filter(status=PublicCropChangeProposal.STATUS_PENDING, active_dedupe_key=candidate)
        .exclude(pk=proposal.pk)
        .exists()
    )
    return None if taken else candidate


def _restore_rejected_proposal_to_pending(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    *,
    user: Any,
    unread_notification_only: bool,
) -> PublicCropChangeProposal:
    from farm.services.moderation_suggestions import forget_decision_outcome
    from farm.services.public_crop_proposal_dedupe import _advance_updated_at
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    # The rejection no longer stands, so it no longer counts for the evaluation (#2751).
    forget_decision_outcome(proposal)

    if proposal.rejection_notification_id is not None:
        notification_qs = Notification.objects.filter(
            pk=proposal.rejection_notification_id,
            recipient_id=proposal.proposed_by_id,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        )
        if unread_notification_only:
            notification_qs = notification_qs.filter(is_read=False)
        deleted_count, _ = notification_qs.delete()
        if deleted_count and unread_notification_only and proposal.proposed_by_id is not None:
            schedule_notification_update(proposal.proposed_by_id, None)

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        restore_rejected_new_publish_draft(public_crop=locked, user=user)
        proposal.public_crop = locked

    previous_updated_at = proposal.updated_at
    proposal.status = PublicCropChangeProposal.STATUS_PENDING
    proposal.active_dedupe_key = _available_active_dedupe_key(proposal, locked)
    proposal.reviewed_by = None
    proposal.reviewed_at = None
    proposal.review_note = ''
    proposal.group_decisions = []
    proposal.rejection_undo_token = None
    proposal.rejection_undo_expires_at = None
    proposal.rejection_notification_id = None
    proposal.approval_undo_token = None
    proposal.approval_undo_expires_at = None
    proposal.approval_notification_id = None
    proposal.approval_undo_snapshot = {}
    update_fields = [
        'status',
        'active_dedupe_key',
        'reviewed_by',
        'reviewed_at',
        'review_note',
        'group_decisions',
        'rejection_undo_token',
        'rejection_undo_expires_at',
        'rejection_notification_id',
        'approval_undo_token',
        'approval_undo_expires_at',
        'approval_notification_id',
        'approval_undo_snapshot',
        'updated_at',
    ]
    try:
        with transaction.atomic():
            proposal.save(update_fields=update_fields)
    except IntegrityError:
        proposal.active_dedupe_key = None
        proposal.save(update_fields=update_fields)
    _advance_updated_at(proposal, previous_updated_at)
    return proposal


@transaction.atomic
def _undo_reject_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    undo_token: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    if not isinstance(undo_token, str) or not undo_token.strip():
        raise ChangeProposalReviewError(
            'undo_token_required',
            'Send the rejection undo token.',
            status_code=400,
        )

    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    proposal = (
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .filter(public_crop=locked, pk=proposal_id)
        .first()
    )
    if proposal is None:
        raise PublicCropChangeProposal.DoesNotExist()

    _validate_rejection_undo_target(
        proposal,
        locked,
        user=user,
        undo_token=undo_token.strip(),
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )

    return _restore_rejected_proposal_to_pending(
        proposal,
        locked,
        user=user,
        unread_notification_only=False,
    )


def undo_reject_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    undo_token: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    """Undo a recent single rejection before its proposer notification becomes visible (#2380)."""
    from farm.services.live_contributions import refresh_moderation_summary

    proposal = _undo_reject_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        undo_token=undo_token,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )
    refresh_moderation_summary(bump=False)
    settle_packages([proposal.package_id], user)
    return proposal


@transaction.atomic
def _reopen_rejected_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    proposal = (
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .filter(public_crop=locked, pk=proposal_id)
        .first()
    )
    if proposal is None:
        raise PublicCropChangeProposal.DoesNotExist()

    _validate_reopen_rejected_target(
        proposal,
        locked,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )

    reopened = _restore_rejected_proposal_to_pending(
        proposal,
        locked,
        user=user,
        unread_notification_only=True,
    )
    # Reopening takes a waiting reply out of "New replies" (#2753).
    contribution_messages.handle_replies_on_reopen(reopened, user)
    return reopened


def reopen_rejected_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    """Reopen a rejected proposal back to pending without sending a new notification (#2603)."""
    from farm.services.live_contributions import refresh_moderation_summary

    proposal = _reopen_rejected_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )
    refresh_moderation_summary(bump=False)
    settle_packages([proposal.package_id], user)
    return proposal


def withdraw_change_proposal(
    *,
    proposal_id: int | str,
    user: Any,
) -> PublicCropChangeProposal:
    """Withdraw a contributor's own pending proposal from the moderation queue (#2502)."""
    from farm.services.public_crops import dismiss_change_proposal_notifications

    with transaction.atomic():
        proposal = (
            PublicCropChangeProposal.objects
            .select_for_update(of=('self',))
            .select_related(
                'public_crop',
                'public_crop__crop_species',
                'proposed_by__public_profile',
                'reviewed_by__public_profile',
                'source_project',
                'merged_into',
                'merged_into__public_crop',
            )
            .filter(pk=proposal_id, proposed_by=user)
            .first()
        )
        if proposal is None:
            raise PublicCropChangeProposal.DoesNotExist()
        if proposal.status != PublicCropChangeProposal.STATUS_PENDING:
            raise ChangeProposalReviewError(
                'proposal_not_pending',
                'Only pending contributions can be withdrawn.',
                status_code=400,
            )
        if (
            proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH
            and proposal.public_crop.status == PublicCrop.STATUS_DRAFT
        ):
            withdraw_new_publish_proposal(public_crop=proposal.public_crop, user=user)
        proposal.status = PublicCropChangeProposal.STATUS_WITHDRAWN
        proposal.active_dedupe_key = None
        proposal.withdrawn_at = timezone.now()
        proposal.save(update_fields=['status', 'active_dedupe_key', 'withdrawn_at', 'updated_at'])
    dismiss_change_proposal_notifications(proposal)
    settle_packages([proposal.package_id], user)
    return proposal


_CROP_FIELDS_BY_ATTNAME = {field.attname: field for field in Crop._meta.concrete_fields}


def _approval_undo_conflict(
    detail: str = (
        'This approval cannot be undone because the entry, contribution, or linked project '
        'crop changed afterwards.'
    ),
) -> ChangeProposalReviewError:
    return ChangeProposalReviewError(
        'approval_undo_conflict',
        detail,
        status_code=409,
    )


def _restore_public_crop_snapshot_fields(
    locked: PublicCrop,
    snapshot: Mapping[str, Any],
) -> None:
    for field in PUBLIC_CROP_EDITABLE_FIELDS:
        value = snapshot.get(field, {} if field == 'specific_properties' else None)
        if field in PLANT_FAMILY_REFERENCE_FIELDS:
            value = coerce_plant_family_key(value)
        elif field == 'light_requirement':
            value = normalize_crop_light(value)
        elif field in {
            'botanical_name', 'seed_type', 'pests_diseases',
            'water_requirement', 'life_cycle', 'winter_hardiness', 'annual_harvest_window',
            'recommended_planning_type',
        } and value is None:
            value = ''
        else:
            model_field = PublicCrop._meta.get_field(field)
            if value is not None and not model_field.is_relation:
                value = model_field.to_python(value)
        set_crop_field_value(locked, field, value)


def _restore_pruned_trade_names(
    locked: PublicCrop,
    pruned_trade_names: list[dict[str, Any]],
    user: Any,
) -> None:
    for item in pruned_trade_names:
        language_code = item['language_code']
        if PublicCropTradeName.objects.filter(
            public_crop=locked, language_code=language_code,
        ).exists():
            raise _approval_undo_conflict()
        row = PublicCropTradeName.objects.create(
            public_crop=locked,
            language_code=language_code,
            name=item['name'],
            source_url=item.get('source_url') or '',
            created_by_id=item.get('created_by_id'),
            updated_by_id=item.get('updated_by_id'),
        )
        PublicCropTradeNameEvent.objects.create(
            public_crop=locked,
            language_code=language_code,
            action=PublicCropTradeNameEvent.ACTION_REVERTED,
            old_name='',
            new_name=row.name,
            old_source_url='',
            new_source_url=row.source_url,
            origin_api=False,
            created_by=user,
        )


def _check_approval_undo_entry_unchanged(
    locked: PublicCrop,
    snapshot: Mapping[str, Any],
) -> None:
    if (
        locked.status != PublicCrop.STATUS_PUBLISHED
        or locked.version != snapshot.get('after_version')
        or locked.updated_at.isoformat() != snapshot.get('after_entry_updated_at')
        or _max_revision_id(locked) != snapshot.get('after_max_revision_id')
        or _max_trade_name_event_id(locked) != snapshot.get('after_max_trade_name_event_id')
        or locked.descriptions_by_language() != snapshot.get('after_translations')
    ):
        raise _approval_undo_conflict()


def _check_approval_undo_deadline(proposal: PublicCropChangeProposal) -> None:
    now = timezone.now()
    if proposal.approval_undo_expires_at is None or now >= proposal.approval_undo_expires_at:
        raise ChangeProposalReviewError(
            'approval_undo_expired',
            'The undo window for this approval has expired.',
            status_code=409,
        )


def _validate_approval_undo_proposal(
    proposal: PublicCropChangeProposal,
    *,
    user: Any,
    undo_token: str,
    expected_proposal_updated_at: str | None,
    expected_proposal_revision: int | None,
) -> dict[str, Any]:
    if (
        proposal.status not in (
            PublicCropChangeProposal.STATUS_APPROVED,
            PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
        )
        or not is_approval_undoable_proposal(proposal)
        or proposal.reviewed_by_id != getattr(user, 'pk', None)
        or not proposal.approval_undo_token
        or not secrets.compare_digest(
            proposal.approval_undo_token.encode(), undo_token.encode(),
        )
    ):
        raise _approval_undo_conflict()

    _check_expected_proposal_state(
        proposal,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
        conflict_factory=_approval_undo_conflict,
    )

    snapshot = proposal.approval_undo_snapshot
    if not isinstance(snapshot, dict) or snapshot.get('kind') != proposal.kind:
        raise _approval_undo_conflict()

    reviewed_at_iso = proposal.reviewed_at.isoformat() if proposal.reviewed_at else None
    if (
        snapshot.get('proposal_updated_at') != proposal.updated_at.isoformat()
        or snapshot.get('proposal_revision') != (proposal.revision or 1)
        or snapshot.get('proposal_reviewed_at') != reviewed_at_iso
    ):
        raise _approval_undo_conflict()

    return snapshot


def _apply_edit_approval_undo(
    locked: PublicCrop,
    snapshot: Mapping[str, Any],
    *,
    user: Any,
) -> None:
    if not snapshot.get('entry_changed'):
        return

    before_snapshot = snapshot['before_snapshot']
    restored_variety = before_snapshot.get('variety') or ''
    if restored_variety != locked.variety:
        conflict = find_public_crop_identity_conflict(locked, variety=restored_variety)
        if conflict is not None:
            raise _approval_undo_conflict()

    _restore_public_crop_snapshot_fields(locked, before_snapshot)
    locked.variety_normalized = snapshot['before_variety_normalized']
    locked.field_provenance = copy.deepcopy(snapshot.get('before_field_provenance') or {})
    locked.version = max(locked.version, 1) + 1
    locked.save()
    _restore_public_crop_translations(locked, snapshot.get('before_translations') or {})
    pruned_trade_names = snapshot.get('pruned_trade_names') or []
    if pruned_trade_names:
        _restore_pruned_trade_names(locked, pruned_trade_names, user)
    create_public_crop_revision(
        public_crop=locked,
        user=user,
        action=PublicCropRevision.ACTION_APPROVAL_UNDONE,
        previous_snapshot=snapshot['approval_snapshot'],
        restored_from_version=snapshot['before_version'],
    )


def _check_no_external_imports(
    entry_ids: list[int],
    project_crops_snapshot: list[dict[str, Any]],
) -> None:
    allowed_source: dict[int, set[int]] = {entry_id: set() for entry_id in entry_ids}
    allowed_derived: dict[int, set[int]] = {entry_id: set() for entry_id in entry_ids}
    for entry in project_crops_snapshot:
        after = entry.get('after') or {}
        src_id = after.get('source_public_crop_id')
        drv_id = after.get('derived_from_public_crop_id')
        if src_id in allowed_source:
            allowed_source[src_id].add(entry['id'])
        if drv_id in allowed_derived:
            allowed_derived[drv_id].add(entry['id'])

    for entry_id in entry_ids:
        if (
            Crop.all_objects
            .filter(source_public_crop_id=entry_id)
            .exclude(pk__in=allowed_source[entry_id])
            .exists()
        ):
            raise _approval_undo_conflict(
                'This approval cannot be undone because the new entry has already been imported.',
            )
        if (
            Crop.all_objects
            .filter(derived_from_public_crop_id=entry_id)
            .exclude(pk__in=allowed_derived[entry_id])
            .exists()
        ):
            raise _approval_undo_conflict(
                'This approval cannot be undone because the new entry has already been imported.',
            )


def _restore_project_crop_from_snapshot(
    entry: Mapping[str, Any],
    *,
    user: Any,
    actor_label: str,
) -> None:
    crop_id = entry['id']
    crop = Crop.all_objects.get(pk=crop_id)
    before_undo = _serialize_instance(crop)
    restore_kwargs: dict[str, Any] = {'updated_at': timezone.now()}
    for attname in entry['changed_fields']:
        if attname == 'id' or attname not in _CROP_FIELDS_BY_ATTNAME:
            continue
        field = _CROP_FIELDS_BY_ATTNAME[attname]
        raw_val = entry['before'].get(attname)
        if field.is_relation or raw_val is None:
            restore_kwargs[attname] = raw_val
        else:
            restore_kwargs[attname] = field.to_python(raw_val)
    Crop.all_objects.filter(pk=crop_id).update(**restore_kwargs)
    crop.refresh_from_db()
    with revision_actor(user, public_label=actor_label):
        _record_library_crop_revision(crop, before_undo, force=True)


def _check_general_entry_undo_safe(
    general_entry: PublicCrop,
    general_entry_meta: Mapping[str, Any],
    *,
    locked_pk: int,
) -> None:
    if (
        general_entry.status != PublicCrop.STATUS_PUBLISHED
        or general_entry.version != 1
        or general_entry.updated_at.isoformat() != general_entry_meta.get('after_updated_at')
        or general_entry.descriptions_by_language()
        != general_entry_meta.get('after_translations')
        or general_entry.revisions.filter(version__gt=1).exists()
        or general_entry.change_proposals.exists()
        or general_entry.trade_names.exists()
        or general_entry.trade_name_events.exists()
        or general_entry.reports.exists()
        or general_entry.discussion_topics.exists()
        or general_entry.species_relink_requests.exists()
        or general_entry.species_change_entries.exists()
        or (
            general_entry.crop_species_id is not None
            and PublicCrop.objects.filter(
                crop_species_id=general_entry.crop_species_id,
                status=PublicCrop.STATUS_PUBLISHED,
            ).exclude(pk__in=[locked_pk, general_entry.pk]).exists()
        )
    ):
        raise _approval_undo_conflict()


def _check_project_crops_undo_safe(
    project_crops_snapshot: list[dict[str, Any]],
    locked_crop_rows: Mapping[int, dict[str, Any]],
) -> None:
    for entry in project_crops_snapshot:
        current_row = locked_crop_rows.get(entry['id'])
        if current_row is None or current_row.get('updated_at') != entry.get('after_updated_at'):
            raise _approval_undo_conflict()
        for attname in entry['changed_fields']:
            if current_row.get(attname) != entry['after'].get(attname):
                raise _approval_undo_conflict()


def _check_new_publish_relations_unchanged(
    locked: PublicCrop,
    before: Mapping[str, Any],
) -> None:
    if (
        locked.species_change_entries.count() != before.get('species_change_entry_count', 0)
        or locked.change_proposals.count() != before.get('other_proposal_count', 1)
        or locked.reports.count() != before.get('report_count', 0)
        or locked.discussion_topics.count() != before.get('discussion_topic_count', 0)
        or locked.species_relink_requests.count() != before.get('relink_request_count', 0)
    ):
        raise _approval_undo_conflict()


def _validate_and_undo_new_publish_approval(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
    snapshot: Mapping[str, Any],
    *,
    user: Any,
) -> None:
    before = snapshot['before']
    project_crops_snapshot: list[dict[str, Any]] = list(snapshot.get('project_crops') or [])
    general_entry_meta = snapshot.get('general_entry')

    # Lock projects and touched project crops in consistent PK order.
    for project_id in sorted({entry['project_id'] for entry in project_crops_snapshot}):
        lock_crop_project(project_id)
    crop_ids = sorted({entry['id'] for entry in project_crops_snapshot})
    locked_crop_rows: dict[int, dict[str, Any]] = {}
    if crop_ids:
        Crop.all_objects.select_for_update().filter(pk__in=crop_ids).order_by('pk').exists()
        locked_crop_rows = {
            row['id']: json_safe(row)
            for row in Crop.all_objects.filter(pk__in=crop_ids).values()
        }

    general_entry: PublicCrop | None = None
    entry_ids = [locked.pk]
    if isinstance(general_entry_meta, dict) and general_entry_meta.get('id'):
        general_entry = (
            PublicCrop.objects.select_for_update().filter(pk=general_entry_meta['id']).first()
        )
        if general_entry is None:
            raise _approval_undo_conflict()
        entry_ids.append(general_entry.pk)

    _check_approval_undo_entry_unchanged(locked, snapshot)
    _check_new_publish_relations_unchanged(locked, before)
    if general_entry is not None and isinstance(general_entry_meta, dict):
        _check_general_entry_undo_safe(general_entry, general_entry_meta, locked_pk=locked.pk)
    _check_no_external_imports(entry_ids, project_crops_snapshot)
    _check_project_crops_undo_safe(project_crops_snapshot, locked_crop_rows)
    _check_approval_undo_deadline(proposal)

    actor_label = get_public_user_label(user) or ''
    for entry in project_crops_snapshot:
        _restore_project_crop_from_snapshot(entry, user=user, actor_label=actor_label)

    if general_entry is not None:
        general_entry.delete()

    created_revision_id = snapshot.get('created_revision_id')
    if created_revision_id is not None:
        PublicCropRevision.objects.filter(
            public_crop=locked, pk=created_revision_id,
        ).delete()

    _restore_public_crop_snapshot_fields(locked, before['snapshot'])
    locked.name = before['name']
    locked.name_normalized = before['name_normalized']
    locked.variety_normalized = before['variety_normalized']
    locked.field_provenance = copy.deepcopy(before.get('field_provenance') or {})
    locked.version = before['version']
    locked.status = PublicCrop.STATUS_DRAFT
    locked.removal_reason = before.get('removal_reason') or ''
    locked.status_note = before.get('status_note') or ''
    locked.published_at = (
        parse_datetime(before['published_at']) if before.get('published_at') else None
    )
    locked.status_changed_at = timezone.now()
    locked.status_changed_by = user
    locked.save()
    _restore_public_crop_translations(locked, before.get('translations') or {})
    _record_public_crop_status_event(
        public_crop=locked,
        from_status=PublicCrop.STATUS_PUBLISHED,
        to_status=PublicCrop.STATUS_DRAFT,
        user=user,
        reason='approval_undone',
    )


def _restore_approved_proposal_to_pending(
    proposal: PublicCropChangeProposal,
    locked: PublicCrop,
) -> PublicCropChangeProposal:
    from farm.services.moderation_suggestions import forget_decision_outcome
    from farm.services.public_crop_proposal_dedupe import _advance_updated_at
    from notifications.models import Notification

    # The approval no longer stands, so it no longer counts for the evaluation (#2751, #3164).
    forget_decision_outcome(proposal)

    if proposal.approval_notification_id is not None:
        Notification.objects.filter(
            pk=proposal.approval_notification_id,
            recipient_id=proposal.proposed_by_id,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        ).delete()

    save_proposed_data = False
    if (
        isinstance(proposal.proposed_data, dict)
        and '_rejected_new_entry_values' in proposal.proposed_data
    ):
        proposal.proposed_data = {
            key: value for key, value in proposal.proposed_data.items()
            if key != '_rejected_new_entry_values'
        }
        save_proposed_data = True

    previous_updated_at = proposal.updated_at
    proposal.status = PublicCropChangeProposal.STATUS_PENDING
    proposal.active_dedupe_key = _available_active_dedupe_key(proposal, locked)
    proposal.reviewed_by = None
    proposal.reviewed_at = None
    proposal.review_note = ''
    proposal.group_decisions = []
    proposal.rejection_undo_token = None
    proposal.rejection_undo_expires_at = None
    proposal.rejection_notification_id = None
    proposal.approval_undo_token = None
    proposal.approval_undo_expires_at = None
    proposal.approval_notification_id = None
    proposal.approval_undo_snapshot = {}
    update_fields = [
        'status',
        'active_dedupe_key',
        'reviewed_by',
        'reviewed_at',
        'review_note',
        'group_decisions',
        'rejection_undo_token',
        'rejection_undo_expires_at',
        'rejection_notification_id',
        'approval_undo_token',
        'approval_undo_expires_at',
        'approval_notification_id',
        'approval_undo_snapshot',
        'updated_at',
    ]
    if save_proposed_data:
        update_fields.append('proposed_data')
    try:
        with transaction.atomic():
            proposal.save(update_fields=update_fields)
    except IntegrityError:
        proposal.active_dedupe_key = None
        proposal.save(update_fields=update_fields)
    _advance_updated_at(proposal, previous_updated_at)
    return proposal


@transaction.atomic
def _undo_approve_locked(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    undo_token: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    if not isinstance(undo_token, str) or not undo_token.strip():
        raise ChangeProposalReviewError(
            'undo_token_required',
            'Send the approval undo token.',
            status_code=400,
        )

    locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
    proposal = (
        PublicCropChangeProposal.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .filter(public_crop=locked, pk=proposal_id)
        .first()
    )
    if proposal is None:
        raise PublicCropChangeProposal.DoesNotExist()

    snapshot = _validate_approval_undo_proposal(
        proposal,
        user=user,
        undo_token=undo_token.strip(),
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )

    if proposal.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        _validate_and_undo_new_publish_approval(proposal, locked, snapshot, user=user)
    else:
        _check_approval_undo_entry_unchanged(locked, snapshot)
        _check_approval_undo_deadline(proposal)
        _apply_edit_approval_undo(locked, snapshot, user=user)

    return _restore_approved_proposal_to_pending(proposal, locked)


def undo_approve_change_proposal(
    *,
    public_crop: PublicCrop,
    proposal_id: int | str,
    user: Any,
    undo_token: Any,
    expected_proposal_updated_at: str | None = None,
    expected_proposal_revision: int | None = None,
) -> PublicCropChangeProposal:
    """Undo a recent single approval before its contributor notification becomes visible (#3164)."""
    from farm.services.live_contributions import refresh_moderation_summary

    proposal = _undo_approve_locked(
        public_crop=public_crop,
        proposal_id=proposal_id,
        user=user,
        undo_token=undo_token,
        expected_proposal_updated_at=expected_proposal_updated_at,
        expected_proposal_revision=expected_proposal_revision,
    )
    refresh_moderation_summary(bump=False)
    return proposal

