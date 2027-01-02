"""What a linked crop's history says about its differences to its library entry (#3232).

Two facts decide what a difference means. The entry's revision at the version
the crop was last synced with tells whether the *library* changed the value
since. The moderators' decisions on the crop's own contributions tell whether
the difference is a proposed value that was not accepted, and which values were
accepted after that version: those count as synced too (#3257). Both are read
through :class:`LibrarySyncIndex`, so a list resolves them once for all its rows.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import datetime
from typing import TYPE_CHECKING, Any, NamedTuple

if TYPE_CHECKING:
    from farm.services.public_crop_proposals import ProposalReview

from farm.companion_notes import merge_library_notes
from farm.germination import (
    REQUIREMENT_LEGACY_VALUES,
    complete_germination_write,
    requirement_from_legacy,
)
from farm.models import Crop, PublicCrop, PublicCropChangeProposal, PublicCropRevision
from farm.services.crop_companions import entry_companions_for
from farm.services.public_crop_values import json_safe, same_snapshot_value
from farm.sowing_depth import complete_single_depth_write

_SYNC_INDEX_ATTR = '_library_sync_index'
# Every contribution that settles or reopens the question of a proposed value.
# A withdrawn, closed or merged one was never decided on.
_REPLACING_STATUSES = (
    PublicCropChangeProposal.STATUS_PENDING,
    PublicCropChangeProposal.STATUS_APPROVED,
    PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
    PublicCropChangeProposal.STATUS_REJECTED,
    PublicCropChangeProposal.STATUS_LIVE,
    PublicCropChangeProposal.STATUS_REVERTED,
)
_DECIDED_REPLACING_STATUSES = tuple(
    status for status in _REPLACING_STATUSES
    if status != PublicCropChangeProposal.STATUS_PENDING
)
REJECTED_NEW_ENTRY_VALUES_KEY = '_rejected_new_entry_values'

BaselineKey = tuple[int, int]


class Revision(NamedTuple):
    snapshot: dict[str, Any]
    created_at: datetime


@dataclass(frozen=True)
class NotAcceptedValue:
    """A value of the crop's own contribution that a moderator did not accept."""

    proposed_value: Any
    # Private: only for readers :func:`readable_decision_notes` lets through.
    # ``note`` was written for this field's group; ``general_note`` is the
    # contribution's overall review note (#3361).
    note: str
    proposed_by_id: int | None
    source_project_id: int | None
    proposal_id: int = 0
    reviewed_at: datetime | None = None
    general_note: str = ''


@dataclass(frozen=True)
class GeneralDecisionNote:
    """A contribution's general review note and the listed fields it applies to (#3361)."""

    note: str
    fields: tuple[str, ...]


@dataclass(frozen=True)
class ReadableDecisionNotes:
    """The field-specific and general moderator notes a reader may see (#3361)."""

    field_notes: dict[str, str]
    general_notes: list[GeneralDecisionNote]


@dataclass(frozen=True)
class AcceptedContribution:
    """The values of one of the crop's own contributions that a moderator accepted."""

    reviewed_at: datetime
    values: Mapping[str, Any]
    notes_language_code: str


@dataclass
class _CropDecisions:
    """The moderators' decisions on one crop's contributions, per library entry."""

    not_accepted: dict[int, dict[str, NotAcceptedValue]] = dataclass_field(default_factory=dict)
    # Oldest first.
    accepted: dict[int, list[AcceptedContribution]] = dataclass_field(default_factory=dict)


class LibrarySyncIndex:
    """Baseline revisions and contribution decisions of ``crops``, each loaded once on demand.

    ``crops`` yields the rows handled together. A crop outside them is still
    answered, with a query of its own.
    """

    def __init__(self, crops: Callable[[], Iterable[Crop]]) -> None:
        self._crops = crops
        self._baselines: dict[BaselineKey, Revision | None] = {}
        self._decisions: dict[int, _CropDecisions] = {}

    def baseline(self, crop: Crop) -> dict[str, Any] | None:
        """The entry's values ``crop`` holds as synced, if known.

        The snapshot at the version the crop was last synced with, with the
        values of its own contributions that were accepted afterwards. Only a
        copy with changes of its own can have contributed any.
        """
        key = _baseline_key(crop)
        if key is None:
            return None
        if key not in self._baselines:
            needed = {_baseline_key(row) for row in self._crops() if _needs_baseline(row)}
            self._baselines.update(_load_baselines((needed | {key}) - {None}))
        revision = self._baselines[key]
        if revision is None:
            return None
        if not crop.is_modified_from_source:
            return revision.snapshot
        accepted = self._crop_decisions(crop).accepted.get(crop.source_public_crop_id, ())
        return _with_accepted_values(revision.snapshot, (
            contribution for contribution in accepted
            if contribution.reviewed_at > revision.created_at
        ))

    def not_accepted(self, crop: Crop) -> dict[str, NotAcceptedValue]:
        """The latest contributed value per field that was not accepted for ``crop``'s entry."""
        return self._crop_decisions(crop).not_accepted.get(crop.source_public_crop_id, {})

    def _crop_decisions(self, crop: Crop) -> _CropDecisions:
        if crop.pk not in self._decisions:
            crop_ids = {row.pk for row in self._crops() if row.source_public_crop_id} | {crop.pk}
            self._decisions.update(_load_decisions(crop_ids))
        return self._decisions[crop.pk]


def attach_library_sync_index(crop: Crop, index: LibrarySyncIndex) -> Crop:
    setattr(crop, _SYNC_INDEX_ATTR, index)
    return crop


def _sync_index(crop: Crop) -> LibrarySyncIndex:
    index: LibrarySyncIndex | None = getattr(crop, _SYNC_INDEX_ATTR, None)
    return index if index is not None else LibrarySyncIndex(lambda: (crop,))


def _baseline_key(crop: Crop) -> BaselineKey | None:
    if crop.source_public_crop_id is None or crop.source_public_version is None:
        return None
    return crop.source_public_crop_id, crop.source_public_version


def _is_behind_entry(crop: Crop) -> bool:
    """Whether a baseline can matter: at the entry's own version nothing has moved."""
    entry = crop.source_public_crop if crop.source_public_crop_id else None
    return entry is not None and entry.version != crop.source_public_version


def _needs_baseline(crop: Crop) -> bool:
    # Changed notes are checked against it too, for their language label.
    return _is_behind_entry(crop) or (
        crop.is_modified_from_source and bool(crop.notes_language_code)
    )


def _load_baselines(keys: set[BaselineKey]) -> dict[BaselineKey, Revision | None]:
    rows = PublicCropRevision.objects.filter(
        public_crop_id__in={pair[0] for pair in keys}, version__in={pair[1] for pair in keys},
    ).values('public_crop_id', 'version', 'snapshot', 'created_at')
    found = {
        (row['public_crop_id'], row['version']): Revision(row['snapshot'], row['created_at'])
        for row in rows if isinstance(row['snapshot'], dict)
    }
    return {pair: found.get(pair) for pair in keys}


def _load_decisions(crop_ids: Iterable[int]) -> dict[int, _CropDecisions]:
    result = {pk: _CropDecisions() for pk in crop_ids}
    rows = PublicCropChangeProposal.objects.filter(
        source_crop_id__in=result,
        kind__in=(PublicCropChangeProposal.KIND_EDIT, PublicCropChangeProposal.KIND_NEW_PUBLISH),
        status__in=_REPLACING_STATUSES,
    ).values(
        'id', 'source_crop_id', 'public_crop_id', 'status', 'proposed_data', 'group_decisions',
        'review_note', 'proposed_by_id', 'source_project_id', 'reviewed_at', 'created_at',
        'base_version',
    )
    decided: set[tuple[int, int, str]] = set()
    for row in sorted(rows, key=_decision_order, reverse=True):
        crop_id, entry_id = row['source_crop_id'], row['public_crop_id']
        not_accepted = _not_accepted_of(row)
        for name in {*_contributed_values(row), *not_accepted}:
            if (crop_id, entry_id, name) in decided:
                continue
            decided.add((crop_id, entry_id, name))
            if name in not_accepted:
                result[crop_id].not_accepted.setdefault(entry_id, {})[name] = not_accepted[name]
        accepted = _accepted_of(row)
        if accepted is not None:
            result[crop_id].accepted.setdefault(entry_id, []).insert(0, accepted)
    return result


def _decision_order(row: Mapping[str, Any]) -> tuple[bool, Any, int]:
    """A contribution under review replaces every decision; otherwise the latest one counts."""
    return (
        row['status'] == PublicCropChangeProposal.STATUS_PENDING,
        row['reviewed_at'] or row['created_at'],
        row['id'],
    )


def _contributed_values(row: Mapping[str, Any]) -> dict[str, Any]:
    data = row['proposed_data'] if isinstance(row['proposed_data'], dict) else {}
    omitted = data.get(REJECTED_NEW_ENTRY_VALUES_KEY)
    return {
        **{field: value for field, value in data.items() if not str(field).startswith('_')},
        **(omitted if isinstance(omitted, dict) else {}),
    }


def _not_accepted_of(row: Mapping[str, Any]) -> dict[str, NotAcceptedValue]:
    """The values this contribution proposed in vain, with field and general notes."""
    values = _contributed_values(row)
    general_note = (row['review_note'] or '').strip()
    if row['status'] == PublicCropChangeProposal.STATUS_REJECTED:
        field_notes = dict.fromkeys(values, '')
        for record in row['group_decisions'] or ():
            if record.get('decision') == 'reject':
                note = (record.get('note') or '').strip()
                if note:
                    for field in record.get('fields') or ():
                        field_notes[field] = note
    elif row['status'] == PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED:
        field_notes = {
            field: (record.get('note') or '').strip()
            for record in row['group_decisions'] or ()
            if record.get('decision') == 'reject'
            for field in record.get('fields') or ()
        }
    else:
        field_notes = {}
    decided_at = row['reviewed_at'] or row['created_at']
    return {
        field: NotAcceptedValue(
            proposed_value=values[field],
            note=note,
            general_note=general_note,
            proposed_by_id=row['proposed_by_id'],
            source_project_id=row['source_project_id'],
            proposal_id=row['id'],
            reviewed_at=decided_at,
        )
        for field, note in field_notes.items() if field in values
    }


def _accepted_of(row: Mapping[str, Any]) -> AcceptedContribution | None:
    """What a moderator's approval of this contribution took over, if it was approved."""
    values = _contributed_values(row)
    if row['status'] == PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED:
        accepted_fields = {
            name
            for record in row['group_decisions'] or ()
            if record.get('decision') == 'accept'
            for name in record.get('fields') or ()
        }
        values = {name: value for name, value in values.items() if name in accepted_fields}
    elif row['status'] != PublicCropChangeProposal.STATUS_APPROVED:
        return None
    if not values or row['reviewed_at'] is None:
        return None
    from farm.services.public_crops import NOTES_LANGUAGE_KEY

    return AcceptedContribution(
        reviewed_at=row['reviewed_at'], values=values,
        notes_language_code=(row['proposed_data'] or {}).get(NOTES_LANGUAGE_KEY) or '',
    )


def _with_accepted_values(
    snapshot: dict[str, Any], contributions: Iterable[AcceptedContribution],
) -> dict[str, Any]:
    """``snapshot`` with the accepted values, completed the way an approval writes them."""
    from farm.services.public_crops import COMPANIONS_FIELD

    synced = snapshot
    for contribution in contributions:
        values = dict(contribution.values)
        complete_germination_write(values, synced)
        complete_single_depth_write(values)
        if COMPANIONS_FIELD in values:
            values[COMPANIONS_FIELD] = merge_library_notes(
                values[COMPANIONS_FIELD], synced.get(COMPANIONS_FIELD) or [], 'de',
            )
        if 'notes' in values:
            values.update(_accepted_note(
                synced, values.pop('notes'), contribution.notes_language_code,
            ))
        synced = {**synced, **values}
    return synced


def _accepted_note(
    snapshot: Mapping[str, Any], note: Any, language_code: str,
) -> dict[str, Any]:
    """The snapshot keys an accepted note changes: the original text or one translation."""
    from farm.services.public_crops import _snapshot_translations, normalize_language_code

    original = normalize_language_code(snapshot.get('original_language_code'))
    language = normalize_language_code(language_code) or original
    changed: dict[str, Any] = {} if language != original else {'notes': note}
    if language:
        changed['translations'] = {**(_snapshot_translations(snapshot) or {}), language: note}
    return changed


def is_derived_germination_difference(field: str, local_value: Any, public_value: Any) -> bool:
    """Whether a ``germination_types`` difference only repeats the canonical requirement fields.

    Ambiguous historical flags (several of one axis) stay a difference of their own.
    """
    return field == 'germination_types' and not any(
        sum(kind in (value or []) for kind in axis.values()) > 1
        for value in (local_value, public_value)
        for axis in REQUIREMENT_LEGACY_VALUES.values()
    )


def not_accepted_values(
    crop: Crop, public_crop: PublicCrop, changes: Iterable[tuple[str, Any, Any]],
) -> dict[str, NotAcceptedValue]:
    """The differing fields whose value is exactly what a moderator did not accept.

    ``changes`` are the differences between ``crop`` and ``public_crop``
    (``(field, local value, public value)``); an edited value, or one the
    library holds by now, is no longer covered by the decision.
    """
    changes = list(changes)
    if not changes or crop.source_public_crop_id != public_crop.pk:
        return {}
    decisions = _sync_index(crop).not_accepted(crop)
    return {
        field: decisions[field] for field, local_value, _public_value in changes
        if field in decisions
        and _same_as_proposed(field, local_value, decisions[field].proposed_value, crop)
    }


def _same_as_proposed(field: str, value: Any, proposed: Any, crop: Crop) -> bool:
    from farm.services.public_crops import COMPANIONS_FIELD

    if field == COMPANIONS_FIELD:
        proposed = entry_companions_for(crop, proposed)
    return same_as_baseline(field, value, proposed, crop)


def readable_decision_notes(
    crop: Crop,
    values: Mapping[str, NotAcceptedValue],
    user: Any,
    *,
    field_order: Iterable[str] | None = None,
) -> ReadableDecisionNotes:
    """Field notes and grouped general notes for the contributor and project admins only.

    The same readers as "My contributions" and "Contributions from this project".
    """
    from farm.services.contributions import can_read_project_contributions

    user_id = getattr(user, 'pk', None)
    with_notes = {
        field: value for field, value in values.items()
        if value.note or value.general_note
    }
    if user_id is None or not with_notes:
        return ReadableDecisionNotes(field_notes={}, general_notes=[])
    reads_project = any(
        value.proposed_by_id != user_id for value in with_notes.values()
    ) and can_read_project_contributions(user, crop.project_id)
    readable = {
        field: value for field, value in with_notes.items()
        if value.proposed_by_id == user_id
        or (reads_project and value.source_project_id == crop.project_id)
    }
    field_notes = {
        field: value.note for field, value in readable.items() if value.note
    }
    ordered_fields = (
        [field for field in field_order if field in readable]
        if field_order is not None
        else list(readable)
    )
    grouped: dict[str, list[str]] = {}
    for field in ordered_fields:
        general_note = readable[field].general_note
        if general_note:
            grouped.setdefault(general_note, []).append(field)
    general_notes = [
        GeneralDecisionNote(note=note, fields=tuple(fields))
        for note, fields in grouped.items()
    ]
    return ReadableDecisionNotes(field_notes=field_notes, general_notes=general_notes)


def synced_snapshot(crop: Crop) -> dict[str, Any] | None:
    """:meth:`LibrarySyncIndex.baseline` of ``crop``."""
    return _sync_index(crop).baseline(crop)


def crop_baseline(crop: Crop) -> dict[str, Any] | None:
    """:func:`synced_snapshot`, normalized for comparisons.

    A seed-rate unit without a seed rate carries no information, as in
    :func:`farm.services.public_crop_values.comparable_copy_fields`.
    """
    baseline = synced_snapshot(crop)
    if baseline is None:
        return None
    normalized = dict(baseline)
    if (
        normalized.get('seed_rate_value') is None
        and not normalized.get('seed_rate_by_cultivation')
        and 'seed_rate_unit' in normalized
    ):
        normalized['seed_rate_unit'] = None
    return normalized


def is_synced_library_note(crop: Crop) -> bool:
    """Whether the crop's notes are the library text in their stored language."""
    if not crop.notes_language_code:
        return False
    known, value = baseline_value_for_field(crop_baseline(crop), 'notes', crop)
    return known and same_as_baseline('notes', crop.notes, value, crop)


def baseline_value_for_field(
    baseline: Mapping[str, Any] | None, field: str, crop: Crop,
) -> tuple[bool, Any]:
    """Return ``(is_known, value)`` for one field of a baseline snapshot."""
    from farm.services.public_crops import COMPANIONS_FIELD

    if baseline is None:
        return False, None
    if field == 'notes' and crop.notes_language_code:
        return _baseline_note(baseline, crop.notes_language_code)
    if field in baseline:
        value = baseline[field]
        if field == COMPANIONS_FIELD:
            return True, entry_companions_for(crop, value)
        return True, value
    if field in REQUIREMENT_LEGACY_VALUES and 'germination_types' in baseline:
        legacy = baseline.get('germination_types') or []
        if isinstance(legacy, list):
            flags = [kind for kind in REQUIREMENT_LEGACY_VALUES[field].values() if kind in legacy]
            if len(flags) <= 1:
                return True, requirement_from_legacy(
                    legacy,
                    field,
                    override_missing=bool(legacy and crop.variety and crop.crop_species_id),
                )
    return False, None


def _baseline_note(baseline: Mapping[str, Any], language_code: str) -> tuple[bool, Any]:
    """``public_crop_note_in_language`` for a snapshot."""
    from farm.services.public_crops import _snapshot_translations, normalize_language_code

    language = normalize_language_code(language_code)
    original = normalize_language_code(baseline.get('original_language_code'))
    translations = _snapshot_translations(baseline)
    if translations is not None and language in translations:
        return True, translations[language]
    if not language or language == original:
        return 'notes' in baseline, baseline.get('notes')
    return translations is not None, ''


def _same_proposed_value(field: str, value: Any, other: Any) -> bool:
    from farm.services.public_crops import COMPANIONS_FIELD, _companion_key

    if field == COMPANIONS_FIELD:
        return _companion_key(value) == _companion_key(other)
    return same_snapshot_value(json_safe(value), other, field=field)


def same_as_baseline(field: str, value: Any, baseline_value: Any, crop: Crop) -> bool:
    return _same_proposed_value(field, value, baseline_value)


def _decided_field_names(row: Mapping[str, Any], not_accepted: Mapping[str, Any]) -> set[str]:
    """Every field whose latest decision this row settled."""
    names = {*_contributed_values(row), *not_accepted}
    for record in row['group_decisions'] or ():
        names.update(record.get('fields') or ())
    return names


def _notes_key(field: str, data: Mapping[str, Any], default_lang: str) -> tuple[str, str]:
    from farm.services.public_crops import NOTES_LANGUAGE_KEY, normalize_language_code

    if field != 'notes':
        return (field, '')
    return ('notes', normalize_language_code(data.get(NOTES_LANGUAGE_KEY)) or default_lang)


def _latest_declined_for_entry(
    proposal: PublicCropChangeProposal,
    default_lang: str,
) -> dict[tuple[str, str], NotAcceptedValue]:
    """Newest decided declined value per field for the same contributor and entry."""
    rows = (
        PublicCropChangeProposal.objects
        .filter(
            public_crop_id=proposal.public_crop_id,
            proposed_by_id=proposal.proposed_by_id,
            kind__in=(
                PublicCropChangeProposal.KIND_EDIT,
                PublicCropChangeProposal.KIND_NEW_PUBLISH,
            ),
            status__in=_DECIDED_REPLACING_STATUSES,
        )
        .exclude(pk=proposal.pk)
        .values(
            'id', 'status', 'proposed_data', 'group_decisions',
            'review_note', 'proposed_by_id', 'source_project_id',
            'reviewed_at', 'created_at', 'public_crop_id', 'base_version',
        )
    )
    decided: set[tuple[str, str]] = set()
    latest_declined: dict[tuple[str, str], NotAcceptedValue] = {}
    for row in sorted(rows, key=_decision_order, reverse=True):
        row_data = row['proposed_data'] if isinstance(row['proposed_data'], dict) else {}
        if '_restore_version' in row_data:
            continue
        not_accepted = _not_accepted_of(row)
        for name in _decided_field_names(row, not_accepted):
            key = _notes_key(name, row_data, default_lang)
            if key in decided:
                continue
            decided.add(key)
            if name in not_accepted:
                latest_declined[key] = not_accepted[name]
    return latest_declined


def earlier_declined_for_review(
    proposal: PublicCropChangeProposal,
    review: ProposalReview,
) -> dict[str, dict[str, Any]]:
    """Earlier declined decisions of the same contributor on the same entry (#3360, #3432).

    Follows the same comparison and "newest decision wins" rule as
    :func:`not_accepted_values`, so contributor and moderator see the same
    decision. Keeps field-specific ``note`` and contribution-level
    ``general_note`` separate so the review dialog shows each general note
    once above the field list. Runs a single query regardless of the number of
    proposed fields.
    """
    from farm.services.public_crops import (
        normalize_language_code,
        public_crop_proposed_restore_version,
    )

    if (
        proposal.status != PublicCropChangeProposal.STATUS_PENDING
        or proposal.proposed_by_id is None
        or proposal.kind not in (
            PublicCropChangeProposal.KIND_EDIT,
            PublicCropChangeProposal.KIND_NEW_PUBLISH,
        )
        or public_crop_proposed_restore_version(proposal) is not None
    ):
        return {}

    proposed: dict[str, Any] = {
        field: value
        for group in review.groups
        if group.decidable
        for field, value in group.proposed.items()
    }
    if not proposed:
        return {}

    default_lang = normalize_language_code(proposal.public_crop.original_language_code)
    proposal_data = proposal.proposed_data if isinstance(proposal.proposed_data, dict) else {}
    latest_declined = _latest_declined_for_entry(proposal, default_lang)

    matches: dict[str, dict[str, Any]] = {}
    for field, value in proposed.items():
        decision = latest_declined.get(_notes_key(field, proposal_data, default_lang))
        if decision is None or not _same_proposed_value(field, value, decision.proposed_value):
            continue
        matches[field] = {
            'proposal_id': decision.proposal_id,
            'reviewed_at': decision.reviewed_at.isoformat() if decision.reviewed_at else None,
            'note': decision.note,
            'general_note': decision.general_note,
        }
    return matches


def is_library_update(crop: Crop, changes: Iterable[tuple[str, Any, Any]]) -> bool:
    """Whether the library itself changed one of the differing fields since the last sync.

    ``changes`` are the ``(field, local value, public value)`` differences to
    the entry ``crop`` is linked to. A field whose earlier library value is
    unknown counts: without it a real update could go unnoticed.
    """
    changes = list(changes)
    if not changes:
        return False
    baseline = crop_baseline(crop)
    for field, _local_value, public_value in changes:
        known, value = baseline_value_for_field(baseline, field, crop)
        if not known or not same_as_baseline(field, public_value, value, crop):
            return True
    return False
