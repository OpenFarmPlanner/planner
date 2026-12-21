"""Crop species changes: a moderator's reviewed split, merge or swap (#2762).

A change is drafted with input and output species. Every library entry of the
inputs (general entries, varieties and drafts with a pending new-publish
proposal) is mapped to an output species, kept on its input species or
withdrawn. The read-only preview shows what a commit would do and what blocks
it; the commit then moves the mapped entries in one transaction, so an
interrupted commit leaves nothing half done and can simply be run again.

Committing changes the library. Project crops linked to a moved entry,
including the publishing project's source crops, keep their crop species; each
linked project is told once instead (see
:mod:`farm.services.crop_species_change_notifications`). Only a swap is applied
to linked crops automatically, through the project review's own apply path and
not in projects that confirm crop library changes first
(:func:`farm.services.crop_species_review.apply_species_change_automatically`).
Details: docs/crop-library-architecture.md, "Crop species changes".
"""

from __future__ import annotations

import copy
import logging
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from typing import Any

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import DatabaseError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.exceptions import APIException

from crops.models import CropSpecies
from crops.permissions import is_public_library_moderator
from crops.specific_properties import specific_property_errors
from farm.history.records import system_revision_actor
from farm.models import (
    BatchOperation,
    Crop,
    CropSpeciesChange,
    CropSpeciesChangeEntry,
    Project,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropSpeciesRelinkRequest,
    format_crop_display_name,
)
from farm.services.crop_inheritance import (
    CROP_INHERITABLE_FIELDS,
    GeneralCropIdentityConflict,
    build_effective_crop_values,
    build_general_crop_index,
    is_unset_crop_value,
    lock_crop_project,
)
from farm.services.crop_species_change_notifications import (
    STATUS_APPLIED,
    STATUS_APPLIED_PARTLY,
    STATUS_COMMITTED,
    STATUS_REVERTED,
    STATUS_UNDONE,
    STATUS_UNDONE_PARTLY,
    AutomaticOutcome,
    LibrarySpeciesMove,
    linked_project_crops,
    notify_projects_of_library_species_change,
)
from farm.services.crop_species_change_pointers import (
    APPLIED_STATUS_CHANGED_AT,
    status_stamp,
)
from farm.services.crop_species_retirement import inputs_retired_by, retired_species_ids
from farm.services.public_crop_values import json_safe
from farm.services.public_crops import (
    _apply_public_crop_species_relink,
    _set_public_crop_status,
    cancel_pending_species_relink,
    find_public_crop_identity_conflict,
    is_species_level_entry,
)
from farm.utils.normalization import normalize_text

User = get_user_model()
logger = logging.getLogger(__name__)

ACTIVE_ENTRY_STATUSES = (PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_DRAFT)

BLOCKER_UNMAPPED = 'unmapped_entry'
BLOCKER_UNLISTED = 'unlisted_entry'
BLOCKER_STALE = 'stale_entry'
BLOCKER_OUTPUT_PROPOSED = 'output_species_proposed'
BLOCKER_OUTPUT_REJECTED = 'output_species_rejected'
BLOCKER_INPUT_RETIRED = 'input_species_retired'
BLOCKER_OUTPUT_RETIRED = 'output_species_retired'
BLOCKER_KEPT_ON_RETIRED = 'kept_on_retired_species'
BLOCKER_MISSING_GENERAL = 'missing_general_entry'
BLOCKER_IDENTITY_CONFLICT = 'identity_conflict'
BLOCKER_SPECIFIC_PROPERTIES = 'invalid_specific_properties'
BLOCKER_NOTHING_TO_CHANGE = 'nothing_to_change'
REVERT_BLOCKER_EDITED = 'entry_edited_since'

_MIN_SUGGESTION_TERM_LENGTH = 3
_ENTRY_STAYS_ACTIONS = frozenset({
    CropSpeciesChangeEntry.ACTION_MOVE, CropSpeciesChangeEntry.ACTION_KEEP,
})


class CropSpeciesChangeError(Exception):
    """A change request that cannot be carried out; ``code`` is the API error code."""

    def __init__(
        self,
        message: str,
        *,
        code: str,
        details: dict[str, Any] | None = None,
        permission: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.details = details or {}
        self.permission = permission


def _require_moderator(user: Any) -> None:
    if not is_public_library_moderator(user):
        raise CropSpeciesChangeError(
            'Moderator privileges are required for crop species changes.',
            code='moderator_required',
            permission=True,
        )


def _require_status(change: CropSpeciesChange, status: str) -> None:
    if change.status != status:
        raise CropSpeciesChangeError(
            f'Only a {status} crop species change can do this.',
            code=f'species_change_not_{status}',
        )


def validate_species_sets(
    change_type: str,
    input_species: Sequence[CropSpecies],
    output_species: Sequence[CropSpecies],
) -> None:
    """The shape every change type needs, iNaturalist-style.

    A split has one input and at least two outputs, a merge at least two
    inputs and one output (which may be one of the inputs), a swap one of
    each. Inputs must be published species; outputs may still be proposals,
    which the preview reports as a blocker until they are approved. A species
    an earlier committed merge or swap retired is neither (#2762): it is no
    new choice, and a second retirement would make its successor ambiguous.
    """
    input_ids = {species.pk for species in input_species}
    output_ids = {species.pk for species in output_species}
    shapes = {
        CropSpeciesChange.TYPE_SPLIT: len(input_ids) == 1 and len(output_ids) >= 2,
        CropSpeciesChange.TYPE_MERGE: len(input_ids) >= 2 and len(output_ids) == 1,
        CropSpeciesChange.TYPE_SWAP: len(input_ids) == 1 and len(output_ids) == 1,
    }
    if change_type not in shapes or not shapes[change_type]:
        raise CropSpeciesChangeError(
            'The input and output crop species do not fit the change type.',
            code='invalid_species_sets',
        )
    if change_type != CropSpeciesChange.TYPE_MERGE and input_ids & output_ids:
        raise CropSpeciesChangeError(
            'An input crop species cannot also be an output of a split or swap.',
            code='invalid_species_sets',
        )
    if any(species.status != CropSpecies.STATUS_PUBLISHED for species in input_species):
        raise CropSpeciesChangeError(
            'Only published crop species can be changed.', code='input_species_not_published',
        )
    if any(species.status == CropSpecies.STATUS_REJECTED for species in output_species):
        raise CropSpeciesChangeError(
            'A rejected crop species cannot be an output.', code='output_species_rejected',
        )
    retired = retired_species_ids(input_ids | output_ids)
    if retired & input_ids:
        raise CropSpeciesChangeError(
            'A crop species that a committed merge or swap retired cannot be changed again.',
            code=BLOCKER_INPUT_RETIRED,
            details={'species_ids': sorted(retired & input_ids)},
        )
    if retired & output_ids:
        raise CropSpeciesChangeError(
            'A crop species that a committed merge or swap retired cannot be an output.',
            code=BLOCKER_OUTPUT_RETIRED,
            details={'species_ids': sorted(retired & output_ids)},
        )


def _species_ids(change: CropSpeciesChange) -> tuple[set[int], set[int]]:
    return (
        set(change.input_species.values_list('pk', flat=True)),
        set(change.output_species.values_list('pk', flat=True)),
    )


def expected_entries_query(input_ids: Iterable[int], output_ids: Iterable[int]) -> Any:
    """Every library entry the change has to map: active entries of an input species.

    Entries already on an output species (a merge into one of its inputs)
    stay where they are and are not part of the mapping.
    """
    return (
        PublicCrop.objects
        .filter(crop_species_id__in=list(input_ids), status__in=ACTIVE_ENTRY_STATUSES)
        .exclude(crop_species_id__in=list(output_ids))
    )


def _suggestion_terms(
    output_species: Sequence[CropSpecies], input_species: Sequence[CropSpecies],
) -> dict[int, set[str]]:
    """Normalized names per output species, minus anything an input species shares.

    "Lactuca sativa" names every lettuce type, so it suggests none of them; a
    more specific name such as "Pflücksalat" or "Lactuca sativa var. crispa"
    does.
    """
    def names(species: CropSpecies) -> set[str]:
        return {
            normalized
            for name in species.search_names()
            if (normalized := normalize_text(name))
            and len(normalized) >= _MIN_SUGGESTION_TERM_LENGTH
        }

    shared = set().union(*(names(species) for species in input_species)) if input_species else set()
    return {species.pk: names(species) - shared for species in output_species}


def _contains_term(text: str, term: str) -> bool:
    return re.search(rf'(?<!\w){re.escape(term)}(?!\w)', text) is not None


def suggest_output_species(
    public_crop: PublicCrop,
    terms_by_species: dict[int, set[str]],
) -> int | None:
    """The one output species the entry's own text names, or ``None`` when unclear.

    Reads the variety, botanical name and notes; a split suggestion is only a
    default the moderator reviews, so two matching outputs suggest nothing.
    """
    text = normalize_text(' '.join(
        value for value in (public_crop.variety, public_crop.botanical_name, public_crop.notes)
        if value
    )) or ''
    if not text:
        return None
    matches = [
        species_id for species_id, terms in terms_by_species.items()
        if any(_contains_term(text, term) for term in terms)
    ]
    return matches[0] if len(matches) == 1 else None


def _default_mapping(
    change: CropSpeciesChange, suggested_id: int | None, output_ids: set[int],
) -> tuple[str, int | None]:
    if change.change_type != CropSpeciesChange.TYPE_SPLIT and len(output_ids) == 1:
        return CropSpeciesChangeEntry.ACTION_MOVE, next(iter(output_ids))
    if suggested_id is not None:
        return CropSpeciesChangeEntry.ACTION_MOVE, suggested_id
    return '', None


def sync_change_entries(change: CropSpeciesChange) -> set[int]:
    """Bring a draft's mapping rows in line with the entries the inputs hold now.

    New entries (a draft published since, a fresh variety) get a row with the
    default mapping; rows of entries that left the inputs are dropped; a target
    that is no longer an output is cleared so the moderator maps it again.
    Returns the ids of the public crops whose rows were dropped.
    """
    input_ids, output_ids = _species_ids(change)
    expected = {
        entry.pk: entry
        for entry in expected_entries_query(input_ids, output_ids)
    }
    stale = change.entries.exclude(public_crop_id__in=list(expected))
    dropped = set(stale.values_list('public_crop_id', flat=True))
    stale.delete()
    existing = set(change.entries.values_list('public_crop_id', flat=True))
    missing = [entry for entry_id, entry in expected.items() if entry_id not in existing]
    change.entries.filter(
        action=CropSpeciesChangeEntry.ACTION_MOVE,
    ).exclude(target_species_id__in=list(output_ids)).update(action='', target_species=None)
    change.entries.exclude(suggested_species_id__in=list(output_ids)).exclude(
        suggested_species__isnull=True,
    ).update(suggested_species=None)
    if not missing:
        return dropped
    outputs = list(CropSpecies.objects.filter(pk__in=output_ids).prefetch_related('translations'))
    inputs = list(CropSpecies.objects.filter(pk__in=input_ids).prefetch_related('translations'))
    terms = _suggestion_terms(outputs, inputs)
    rows = []
    for entry in missing:
        suggested_id = suggest_output_species(entry, terms)
        action, target_id = _default_mapping(change, suggested_id, output_ids)
        rows.append(CropSpeciesChangeEntry(
            change=change,
            public_crop=entry,
            action=action,
            target_species_id=target_id,
            suggested_species_id=suggested_id,
        ))
    CropSpeciesChangeEntry.objects.bulk_create(rows)
    return dropped


def _load_species(ids: Sequence[int]) -> list[CropSpecies]:
    species = list(CropSpecies.objects.filter(pk__in=list(ids)).prefetch_related('translations'))
    if len(species) != len(set(ids)):
        raise CropSpeciesChangeError('Unknown crop species.', code='unknown_crop_species')
    return species


@transaction.atomic
def create_species_change(
    *,
    user: Any,
    change_type: str,
    input_species_ids: Sequence[int],
    output_species_ids: Sequence[int],
    reason: str = '',
) -> CropSpeciesChange:
    """Draft a change and pre-map every entry of its input species."""
    _require_moderator(user)
    inputs = _load_species(input_species_ids)
    outputs = _load_species(output_species_ids)
    validate_species_sets(change_type, inputs, outputs)
    change = CropSpeciesChange.objects.create(
        change_type=change_type, reason=reason.strip(), created_by=user,
    )
    change.input_species.set(inputs)
    change.output_species.set(outputs)
    sync_change_entries(change)
    return change


@transaction.atomic
def update_species_change(
    *,
    change: CropSpeciesChange,
    user: Any,
    reason: str | None = None,
    input_species_ids: Sequence[int] | None = None,
    output_species_ids: Sequence[int] | None = None,
) -> CropSpeciesChange:
    """Edit a draft's reason or species; the mapping follows the new species."""
    _require_moderator(user)
    change = CropSpeciesChange.objects.select_for_update().get(pk=change.pk)
    _require_status(change, CropSpeciesChange.STATUS_DRAFT)
    if input_species_ids is not None or output_species_ids is not None:
        input_ids, output_ids = _species_ids(change)
        inputs = _load_species(
            input_species_ids if input_species_ids is not None else sorted(input_ids),
        )
        outputs = _load_species(
            output_species_ids if output_species_ids is not None else sorted(output_ids),
        )
        validate_species_sets(change.change_type, inputs, outputs)
        change.input_species.set(inputs)
        change.output_species.set(outputs)
    if reason is not None:
        change.reason = reason.strip()
    change.save(update_fields=['reason', 'updated_at'])
    sync_change_entries(change)
    return change


@transaction.atomic
def set_species_change_entries(
    *,
    change: CropSpeciesChange,
    user: Any,
    mappings: Sequence[dict[str, Any]],
) -> CropSpeciesChange:
    """Store the moderator's mapping: ``{public_crop, action, target_species}`` per entry.

    The rows are synced with the inputs first, so an entry that appeared since
    the draft was opened can be mapped right away, and a mapping for an entry
    that has left the inputs since (moved, deleted) is dropped with its row.
    """
    _require_moderator(user)
    change = CropSpeciesChange.objects.select_for_update().get(pk=change.pk)
    _require_status(change, CropSpeciesChange.STATUS_DRAFT)
    dropped = sync_change_entries(change)
    input_ids, output_ids = _species_ids(change)
    retiring = inputs_retired_by(change.change_type, input_ids, output_ids)
    entries = {
        entry.public_crop_id: entry
        for entry in change.entries.select_related('public_crop')
    }
    for mapping in mappings:
        if mapping['public_crop'] in dropped:
            continue
        entry = entries.get(mapping['public_crop'])
        if entry is None:
            raise CropSpeciesChangeError(
                'The entry is not part of this crop species change.',
                code='unknown_species_change_entry',
                details={'public_crop_id': mapping['public_crop']},
            )
        action = mapping.get('action') or ''
        target_id = mapping.get('target_species')
        if action == CropSpeciesChangeEntry.ACTION_MOVE:
            if target_id not in output_ids:
                raise CropSpeciesChangeError(
                    'Moving an entry needs one of the output crop species.',
                    code='invalid_species_change_target',
                    details={'public_crop_id': entry.public_crop_id},
                )
        else:
            target_id = None
        if (
            action == CropSpeciesChangeEntry.ACTION_WITHDRAW
            and entry.public_crop.status != PublicCrop.STATUS_PUBLISHED
        ):
            raise CropSpeciesChangeError(
                'Only a published entry can be withdrawn; move or keep a draft.',
                code='withdraw_requires_published_entry',
                details={'public_crop_id': entry.public_crop_id},
            )
        if (
            action == CropSpeciesChangeEntry.ACTION_KEEP
            and entry.public_crop.crop_species_id in retiring
        ):
            raise CropSpeciesChangeError(
                'This change retires the entry\'s crop species: move or withdraw the entry.',
                code='keep_on_retired_species',
                details={'public_crop_id': entry.public_crop_id},
            )
        entry.action = action
        entry.target_species_id = target_id
        entry.save(update_fields=['action', 'target_species'])
    CropSpeciesChange.objects.filter(pk=change.pk).update(updated_at=timezone.now())
    return change


@transaction.atomic
def cancel_species_change(*, change: CropSpeciesChange, user: Any) -> CropSpeciesChange:
    """Drop a draft; nothing in the library has changed yet."""
    _require_moderator(user)
    change = CropSpeciesChange.objects.select_for_update().get(pk=change.pk)
    _require_status(change, CropSpeciesChange.STATUS_DRAFT)
    change.status = CropSpeciesChange.STATUS_CANCELLED
    change.save(update_fields=['status', 'updated_at'])
    return change


def _species_payload(species: CropSpecies, language_code: str | None) -> dict[str, Any]:
    return {
        'id': species.pk,
        'name': species.name,
        'display_name': species.localized_name(language_code)[0],
        'status': species.status,
    }


def _entry_label(public_crop: PublicCrop) -> str:
    return format_crop_display_name(public_crop.name, public_crop.variety) or public_crop.name


def _staying_general_entries(
    species_ids: set[int], leaving_ids: set[int],
) -> dict[int, PublicCrop]:
    """The published general entry each species keeps whatever the change moves onto it."""
    staying: dict[int, PublicCrop] = {}
    for public_crop in (
        PublicCrop.objects
        .filter(
            crop_species_id__in=list(species_ids),
            variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .exclude(pk__in=list(leaving_ids))
        .order_by('-updated_at', '-id')
    ):
        staying.setdefault(public_crop.crop_species_id, public_crop)
    return staying


def _general_entries_after(
    staying: dict[int, PublicCrop], moving: Sequence[CropSpeciesChangeEntry],
) -> dict[int, PublicCrop]:
    """The published general entry each species will have once the change is committed."""
    general = dict(staying)
    for entry in moving:
        public_crop = entry.public_crop
        published = public_crop.status == PublicCrop.STATUS_PUBLISHED
        if is_species_level_entry(public_crop) and published:
            general.setdefault(entry.target_species_id, public_crop)
    return general


def _identity_conflicts(
    moving: Sequence[CropSpeciesChangeEntry],
    leaving_ids: set[int],
    staying_general: dict[int, PublicCrop],
) -> dict[int, int]:
    """``public_crop_id -> conflicting_public_crop_id`` for every move that would collide.

    A general entry collides with the general entry its target keeps, a variety
    with an entry of the target that the identity rule already matches, and
    two moves onto the same target identity collide with each other. Entries
    leaving their species in the same change are no conflict.
    """
    conflicts: dict[int, int] = {}
    claimed: dict[tuple[int, str], int] = {}
    for entry in moving:
        public_crop = entry.public_crop
        key = (entry.target_species_id, public_crop.variety_normalized or '')
        if key in claimed:
            conflicts[public_crop.pk] = claimed[key]
            continue
        claimed[key] = public_crop.pk
        if is_species_level_entry(public_crop):
            existing = staying_general.get(entry.target_species_id)
            if existing is not None:
                conflicts[public_crop.pk] = existing.pk
            continue
        conflict = find_public_crop_identity_conflict(
            public_crop, variety=public_crop.variety, crop_species_id=entry.target_species_id,
        )
        if conflict is not None and conflict.pk not in leaving_ids:
            conflicts[public_crop.pk] = conflict.pk
    return conflicts


def _changed_effective_values(
    crop: Crop, target: CropSpecies, index: dict[int, Crop],
) -> list[dict[str, Any]]:
    """What ``crop`` would plan with if the project moved it alone to ``target``."""
    before = build_effective_crop_values(crop, index)
    moved = copy.copy(crop)
    moved.crop_species = target
    after = build_effective_crop_values(moved, index)
    return [
        {
            'field': field,
            'old_value': json_safe(before.get(field)),
            'new_value': json_safe(after.get(field)),
        }
        for field in CROP_INHERITABLE_FIELDS
        if before.get(field) != after.get(field)
        # '' and None both mean "not set"; telling them apart would report a non-change.
        and not (is_unset_crop_value(before.get(field)) and is_unset_crop_value(after.get(field)))
    ]


def _project_usage(entry_ids: list[int], source_crop_ids: list[int]) -> tuple[dict, set[int]]:
    live = Crop.objects.filter(project__deleted_at__isnull=True)
    imported = (
        live
        .filter(source_public_crop_id__in=entry_ids)
        .exclude(pk__in=source_crop_ids)
        .values('source_public_crop_id')
        .annotate(crops=Count('id'), projects=Count('project_id', distinct=True))
    )
    usage = {row['source_public_crop_id']: row for row in imported}
    project_ids = set(
        live
        .filter(Q(source_public_crop_id__in=entry_ids) | Q(pk__in=source_crop_ids))
        .values_list('project_id', flat=True),
    )
    return usage, project_ids


def _count_by_entry(queryset: Any) -> dict[int, int]:
    return {
        row['public_crop_id']: row['total']
        for row in queryset.values('public_crop_id').annotate(total=Count('id'))
    }


@dataclass
class _PreviewContext:
    """Everything the preview reads once, so each row is assembled without queries."""

    change: CropSpeciesChange
    input_ids: set[int]
    output_ids: set[int]
    species_by_id: dict[int, CropSpecies]
    entries: list[CropSpeciesChangeEntry]
    moving: list[CropSpeciesChangeEntry]
    withdrawing: list[CropSpeciesChangeEntry]
    general_after: dict[int, PublicCrop]
    retired_general_species: set[int]
    retiring_input_ids: set[int]
    conflicts: dict[int, int]
    source_crops: dict[int, Crop]
    usage: dict[int, dict[str, int]]
    project_ids: set[int]
    pending_proposals: dict[int, int]
    parked_relinks: set[int]
    indexes: dict[int, dict[int, Crop]] = dataclass_field(default_factory=dict)

    @property
    def is_draft(self) -> bool:
        return self.change.status == CropSpeciesChange.STATUS_DRAFT


def _load_preview_context(change: CropSpeciesChange) -> _PreviewContext:
    input_ids, output_ids = _species_ids(change)
    species_by_id = {
        species.pk: species
        for species in CropSpecies.objects
        .filter(pk__in=list(input_ids | output_ids))
        .prefetch_related('translations')
    }
    entries = list(
        change.entries
        .filter(public_crop__isnull=False)
        .select_related(
            'public_crop', 'public_crop__source_project_crop',
            'public_crop__source_project_crop__project',
        )
        .order_by('public_crop__variety_normalized', 'public_crop_id')
    )
    moving = [e for e in entries if e.action == CropSpeciesChangeEntry.ACTION_MOVE]
    withdrawing = [e for e in entries if e.action == CropSpeciesChangeEntry.ACTION_WITHDRAW]
    leaving_ids = {entry.public_crop_id for entry in [*moving, *withdrawing]}
    staying_general = _staying_general_entries(input_ids | output_ids, leaving_ids)
    general_after = _general_entries_after(staying_general, moving)
    is_draft = change.status == CropSpeciesChange.STATUS_DRAFT
    entry_ids = [entry.public_crop_id for entry in entries]
    source_crops = {
        entry.public_crop_id: entry.public_crop.source_project_crop
        for entry in entries
        if entry.public_crop.source_project_crop is not None
        and entry.public_crop.source_project_crop.deleted_at is None
        and entry.public_crop.source_project_crop.project.deleted_at is None
    }
    usage, project_ids = _project_usage(entry_ids, [crop.pk for crop in source_crops.values()])
    return _PreviewContext(
        change=change,
        input_ids=input_ids,
        output_ids=output_ids,
        species_by_id=species_by_id,
        entries=entries,
        moving=moving,
        withdrawing=withdrawing,
        general_after=general_after,
        # A variety kept on its species loses its general entry only when this
        # change moves or withdraws that general entry.
        retired_general_species={
            entry.public_crop.crop_species_id
            for entry in [*moving, *withdrawing]
            if is_species_level_entry(entry.public_crop)
        },
        retiring_input_ids=inputs_retired_by(change.change_type, input_ids, output_ids),
        conflicts=_identity_conflicts(moving, leaving_ids, staying_general) if is_draft else {},
        source_crops=source_crops,
        usage=usage,
        project_ids=project_ids,
        pending_proposals=_count_by_entry(PublicCropChangeProposal.objects.filter(
            public_crop_id__in=entry_ids, status=PublicCropChangeProposal.STATUS_PENDING,
        )),
        parked_relinks=set(PublicCropSpeciesRelinkRequest.objects.filter(
            public_crop_id__in=entry_ids, status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
        ).values_list('public_crop_id', flat=True)),
    )


def _change_level_blockers(context: _PreviewContext) -> list[dict[str, Any]]:
    """Unlisted entries, output species that cannot take entries yet, and retired species.

    A species another change retired since this draft was created blocks it
    the same way it is refused when drafting (see :func:`validate_species_sets`).
    """
    listed = {entry.public_crop_id for entry in context.entries}
    blockers: list[dict[str, Any]] = [
        {'code': BLOCKER_UNLISTED, 'public_crop_id': public_crop_id}
        for public_crop_id in (
            expected_entries_query(context.input_ids, context.output_ids)
            .exclude(pk__in=list(listed))
            .values_list('pk', flat=True)
        )
    ]
    for species_id in sorted(context.output_ids):
        status = context.species_by_id[species_id].status
        if status == CropSpecies.STATUS_PROPOSED:
            blockers.append({'code': BLOCKER_OUTPUT_PROPOSED, 'species_id': species_id})
        elif status == CropSpecies.STATUS_REJECTED:
            blockers.append({'code': BLOCKER_OUTPUT_REJECTED, 'species_id': species_id})
    retired = retired_species_ids(context.input_ids | context.output_ids)
    blockers.extend(
        {'code': BLOCKER_INPUT_RETIRED, 'species_id': species_id}
        for species_id in sorted(retired & context.input_ids)
    )
    blockers.extend(
        {'code': BLOCKER_OUTPUT_RETIRED, 'species_id': species_id}
        for species_id in sorted(retired & context.output_ids)
    )
    if not context.moving and not context.withdrawing:
        blockers.append({'code': BLOCKER_NOTHING_TO_CHANGE})
    return blockers


def _target_species(
    context: _PreviewContext, entry: CropSpeciesChangeEntry,
) -> CropSpecies | None:
    if entry.target_species_id is None:
        return None
    return context.species_by_id.get(entry.target_species_id)


def _general_entry_after(
    context: _PreviewContext, entry: CropSpeciesChangeEntry,
) -> tuple[PublicCrop | None, bool]:
    """The general entry a variety inherits from afterwards, and whether one is missing."""
    public_crop = entry.public_crop
    if is_species_level_entry(public_crop) or entry.action not in _ENTRY_STAYS_ACTIONS:
        return None, False
    stays_on = entry.target_species_id or public_crop.crop_species_id
    general = context.general_after.get(stays_on)
    orphaned = (
        entry.action == CropSpeciesChangeEntry.ACTION_MOVE
        or stays_on in context.retired_general_species
    )
    return general, general is None and orphaned


def _entry_blockers(context: _PreviewContext, entry: CropSpeciesChangeEntry) -> list[dict]:
    public_crop = entry.public_crop
    blockers: list[dict[str, Any]] = []
    if (
        public_crop.status not in ACTIVE_ENTRY_STATUSES
        or public_crop.crop_species_id not in context.input_ids
    ):
        blockers.append({'code': BLOCKER_STALE, 'public_crop_id': public_crop.pk})
    if not entry.action:
        blockers.append({'code': BLOCKER_UNMAPPED, 'public_crop_id': public_crop.pk})
    if (
        entry.action == CropSpeciesChangeEntry.ACTION_KEEP
        and public_crop.crop_species_id in context.retiring_input_ids
    ):
        # An entry kept on a species the commit retires would stay importable
        # on it; a draft mapped before this rule must be mapped again.
        blockers.append({
            'code': BLOCKER_KEPT_ON_RETIRED,
            'public_crop_id': public_crop.pk,
            'species_id': public_crop.crop_species_id,
        })
    if public_crop.pk in context.conflicts:
        blockers.append({
            'code': BLOCKER_IDENTITY_CONFLICT,
            'public_crop_id': public_crop.pk,
            'conflicting_public_crop_id': context.conflicts[public_crop.pk],
        })
    target = _target_species(context, entry)
    properties = public_crop.specific_properties
    if (
        target is not None and isinstance(properties, dict) and properties
        and specific_property_errors(properties, target.specific_property_profile)
    ):
        blockers.append({'code': BLOCKER_SPECIFIC_PROPERTIES, 'public_crop_id': public_crop.pk})
    if _general_entry_after(context, entry)[1]:
        blockers.append({
            'code': BLOCKER_MISSING_GENERAL,
            'public_crop_id': public_crop.pk,
            'species_id': entry.target_species_id or public_crop.crop_species_id,
        })
    return blockers


def _source_crop_payload(
    context: _PreviewContext, entry: CropSpeciesChangeEntry,
) -> dict[str, Any] | None:
    """The publishing project's crop, and what it would inherit differently on the target."""
    source_crop = context.source_crops.get(entry.public_crop_id)
    if source_crop is None:
        return None
    target = _target_species(context, entry)
    changed_fields: list[dict[str, Any]] = []
    if target is not None and source_crop.crop_species_id != target.pk:
        index = context.indexes.get(source_crop.project_id)
        if index is None:
            index = build_general_crop_index(source_crop.project_id)
            context.indexes[source_crop.project_id] = index
        changed_fields = _changed_effective_values(source_crop, target, index)
    return {
        'crop_id': source_crop.pk,
        'project_id': source_crop.project_id,
        'project_name': source_crop.project.name,
        'display_name': format_crop_display_name(source_crop.name, source_crop.variety),
        'crop_species_id': source_crop.crop_species_id,
        'changed_fields': changed_fields,
    }


def _entry_row(context: _PreviewContext, entry: CropSpeciesChangeEntry) -> dict[str, Any]:
    public_crop = entry.public_crop
    target = _target_species(context, entry)
    new_name = (
        target.canonical_name(public_crop.original_language_code)
        if target is not None else public_crop.name
    )
    general, _ = _general_entry_after(context, entry)
    usage = context.usage.get(public_crop.pk, {})
    return {
        'id': entry.pk,
        'public_crop_id': public_crop.pk,
        'status': public_crop.status,
        'is_general': is_species_level_entry(public_crop),
        'display_name': _entry_label(public_crop),
        'new_display_name': format_crop_display_name(new_name, public_crop.variety),
        'crop_species_id': public_crop.crop_species_id,
        'action': entry.action,
        'target_species_id': entry.target_species_id,
        'suggested_species_id': entry.suggested_species_id,
        'general_entry_after': (
            {'id': general.pk, 'display_name': _entry_label(general)}
            if general is not None else None
        ),
        'conflicting_public_crop_id': context.conflicts.get(public_crop.pk),
        'imported_crop_count': usage.get('crops', 0),
        'imported_project_count': usage.get('projects', 0),
        'source_crop': _source_crop_payload(context, entry),
        'pending_proposal_count': context.pending_proposals.get(public_crop.pk, 0),
        'has_parked_species_correction': public_crop.pk in context.parked_relinks,
    }


def _preview_totals(context: _PreviewContext, rows: list[dict[str, Any]]) -> dict[str, int]:
    entries = context.entries
    return {
        'entries': len(entries),
        'moved': len(context.moving),
        'withdrawn': len(context.withdrawing),
        'kept': sum(1 for e in entries if e.action == CropSpeciesChangeEntry.ACTION_KEEP),
        'unmapped': sum(1 for e in entries if not e.action),
        'drafts': sum(1 for e in entries if e.public_crop.status == PublicCrop.STATUS_DRAFT),
        'imported_crops': sum(row['imported_crop_count'] for row in rows),
        'source_crops': len(context.source_crops),
        'projects': len(context.project_ids),
        'pending_proposals': sum(context.pending_proposals.values()),
    }


def build_species_change_preview(
    change: CropSpeciesChange, *, language_code: str | None = None,
) -> dict[str, Any]:
    """Read-only impact of committing ``change``: per entry, totals and blockers.

    Blockers are only computed for a draft; a committed or reverted change
    reports what it did.
    """
    context = _load_preview_context(change)
    rows = [_entry_row(context, entry) for entry in context.entries]
    blockers: list[dict[str, Any]] = []
    if context.is_draft:
        blockers = _change_level_blockers(context)
        for entry in context.entries:
            blockers.extend(_entry_blockers(context, entry))
    return {
        'change_id': change.pk,
        'status': change.status,
        'input_species': [
            _species_payload(context.species_by_id[pk], language_code)
            for pk in sorted(context.input_ids)
        ],
        'output_species': [
            _species_payload(context.species_by_id[pk], language_code)
            for pk in sorted(context.output_ids)
        ],
        'entries': rows,
        'totals': _preview_totals(context, rows),
        'blockers': blockers,
        'can_commit': context.is_draft and not blockers,
    }


def _withdrawal_note(change: CropSpeciesChange) -> str:
    outputs = ', '.join(change.output_species.order_by('name').values_list('name', flat=True))
    return f'Crop species change #{change.pk} ({change.change_type}) into {outputs}.'


def _lock_change_entries(change: CropSpeciesChange) -> None:
    """Lock every entry the draft maps or should map before its preview is read.

    Another change (or a single correction) may move or withdraw an entry at
    the same time; under the locks the preview, and the per-entry check in the
    commit, read the entries as they are now, so two overlapping drafts cannot
    both apply to one entry.
    """
    input_ids, output_ids = _species_ids(change)
    mapped_ids = change.entries.filter(public_crop__isnull=False).values('public_crop_id')
    _lock_public_crops(
        Q(pk__in=mapped_ids)
        | Q(pk__in=expected_entries_query(input_ids, output_ids).values('pk')),
    )


def _lock_public_crops(condition: Q) -> None:
    """Row-lock the matching entries in primary-key order, the one order every
    commit and revert takes, so two of them never wait on each other crosswise."""
    list(
        PublicCrop.objects
        .select_for_update()
        .filter(condition)
        .order_by('pk')
        .values_list('pk', flat=True)
    )


def _require_entry_still_in_change(
    public_crop: PublicCrop, input_ids: set[int], output_ids: set[int],
) -> None:
    """Refuse the commit for an entry another change moved or withdrew meanwhile."""
    if (
        public_crop.status in ACTIVE_ENTRY_STATUSES
        and public_crop.crop_species_id in input_ids
        and public_crop.crop_species_id not in output_ids
    ):
        return
    raise CropSpeciesChangeError(
        'The crop species change has blockers.',
        code='species_change_blocked',
        details={'blockers': [{'code': BLOCKER_STALE, 'public_crop_id': public_crop.pk}]},
    )


@transaction.atomic
def commit_species_change(*, change: CropSpeciesChange, user: Any) -> CropSpeciesChange:
    """Apply a blocker-free draft to the library, notify linked projects, and audit it.

    Each moved entry gets a ``species_relinked`` revision referencing the
    change; each withdrawn entry is removed with reason ``species_change`` and
    a note naming the outputs, so it stays findable as a pointer. A parked
    single correction of a moved entry is cancelled: the change supersedes it.
    """
    _require_moderator(user)
    change = CropSpeciesChange.objects.select_for_update().get(pk=change.pk)
    _require_status(change, CropSpeciesChange.STATUS_DRAFT)
    _lock_change_entries(change)
    preview = build_species_change_preview(change)
    if preview['blockers']:
        raise CropSpeciesChangeError(
            'The crop species change has blockers.',
            code='species_change_blocked',
            details={'blockers': preview['blockers']},
        )
    input_ids, output_ids = _species_ids(change)
    moves: list[LibrarySpeciesMove] = []
    note = _withdrawal_note(change)
    entries = (
        change.entries
        .exclude(action=CropSpeciesChangeEntry.ACTION_KEEP)
        .filter(public_crop__isnull=False)
        .select_related('target_species')
    )
    for entry in entries:
        public_crop = PublicCrop.objects.select_for_update().get(pk=entry.public_crop_id)
        _require_entry_still_in_change(public_crop, input_ids, output_ids)
        entry.before_species_id = public_crop.crop_species_id
        entry.before_state = {
            'status': public_crop.status,
            'removal_reason': public_crop.removal_reason,
            'status_note': public_crop.status_note,
        }
        if entry.action == CropSpeciesChangeEntry.ACTION_MOVE:
            cancel_pending_species_relink(
                public_crop, resolution_note='Replaced by a crop species change.',
            )
            updated = _apply_public_crop_species_relink(
                public_crop=public_crop,
                user=user,
                crop_species=entry.target_species,
                species_change=change,
            )
            to_species_id = entry.target_species_id
        else:
            updated = _set_public_crop_status(
                public_crop=public_crop,
                status=PublicCrop.STATUS_REMOVED,
                user=user,
                reason=PublicCrop.REMOVAL_REASON_SPECIES_CHANGE,
                note=note,
            )
            to_species_id = None
        entry.applied_version = updated.version
        entry.before_state[APPLIED_STATUS_CHANGED_AT] = status_stamp(updated)
        entry.save(update_fields=['before_species', 'before_state', 'applied_version'])
        moves.append(LibrarySpeciesMove(
            public_crop=updated,
            from_species_id=entry.before_species_id,
            to_species_id=to_species_id,
        ))
    change.status = CropSpeciesChange.STATUS_COMMITTED
    change.committed_by = user
    change.committed_at = timezone.now()
    change.save(update_fields=['status', 'committed_by', 'committed_at', 'updated_at'])
    notify_projects_of_library_species_change(
        moves=moves, change_kind=change.change_type, status=STATUS_COMMITTED, change_id=change.pk,
        automatic=_apply_swap_to_projects(change, moves),
    )
    return change


def _apply_swap_to_projects(
    change: CropSpeciesChange, moves: Sequence[LibrarySpeciesMove],
) -> dict[int, AutomaticOutcome]:
    """Apply a committed swap to the linked crops of every project that takes it over.

    A swap is unambiguous (owner decision 2026-12-17); splits and merges only
    notify. Each project runs in a savepoint of its own: a project that is
    busy, changed meanwhile or failing for any other reason (a database or
    validation error, a data ceiling) keeps its crops in the review, and the
    other projects and the library commit are not affected. Returns, per
    project, the moved crops and whether anything of the change is left for
    its review.
    """
    from farm.history.import_operations import ImportOperationConflict
    from farm.services.crop_species_review import (
        SpeciesReviewConflict,
        apply_species_change_automatically,
        change_review_pending,
    )

    if change.change_type != CropSpeciesChange.TYPE_SWAP:
        return {}
    project_ids = {
        crop.project_id for crop in linked_project_crops(move.public_crop for move in moves)
    }
    projects = Project.objects.filter(
        pk__in=project_ids, is_active=True, deleted_at__isnull=True,
        confirm_crop_library_changes=False,
    ).order_by('pk')
    applied: dict[int, AutomaticOutcome] = {}
    for project in projects:
        try:
            with transaction.atomic():
                crop_ids = apply_species_change_automatically(project, change)
                pending = bool(crop_ids) and change_review_pending(project.pk, change.pk)
        except (SpeciesReviewConflict, GeneralCropIdentityConflict, ImportOperationConflict):
            logger.info(
                'Crop species change %s left for the review of project %s.',
                change.pk, project.pk, exc_info=True,
            )
            continue
        except (DatabaseError, APIException, DjangoValidationError):
            # The savepoint undid this project's part; the library commit and the
            # other projects go on, and this project keeps its crops in the review.
            logger.warning(
                'Crop species change %s could not be applied to project %s; '
                'left for its review.',
                change.pk, project.pk, exc_info=True,
            )
            continue
        if crop_ids:
            applied[project.pk] = AutomaticOutcome(
                status=STATUS_APPLIED_PARTLY if pending else STATUS_APPLIED,
                crop_ids=tuple(crop_ids),
            )
    return applied


def _entry_unchanged_since_commit(entry: CropSpeciesChangeEntry) -> bool:
    """Whether nothing touched ``entry``'s public crop after the change applied to it.

    Besides the version and species, the status must be the one the change
    left behind, set by the change itself: an entry withdrawn by the change,
    reinstated and removed again for another reason is no longer the change's.
    """
    public_crop = entry.public_crop
    state = entry.before_state or {}
    if public_crop.version != entry.applied_version:
        return False
    if APPLIED_STATUS_CHANGED_AT in state and state[APPLIED_STATUS_CHANGED_AT] != status_stamp(
        public_crop,
    ):
        return False
    if entry.action == CropSpeciesChangeEntry.ACTION_MOVE:
        return (
            public_crop.crop_species_id == entry.target_species_id
            and public_crop.status == state.get('status')
        )
    return (
        public_crop.status == PublicCrop.STATUS_REMOVED
        and public_crop.removal_reason == PublicCrop.REMOVAL_REASON_SPECIES_CHANGE
    )


def _revert_identity_conflict(
    entry: CropSpeciesChangeEntry, applied_ids: set[int],
) -> PublicCrop | None:
    """An entry outside the change that took the identity ``entry`` returns to."""
    public_crop = entry.public_crop
    if is_species_level_entry(public_crop):
        return (
            PublicCrop.objects
            .filter(
                crop_species_id=entry.before_species_id,
                variety_normalized='',
                status=PublicCrop.STATUS_PUBLISHED,
            )
            .exclude(pk__in=list(applied_ids))
            .order_by('-updated_at', '-id')
            .first()
        )
    conflict = find_public_crop_identity_conflict(
        public_crop, variety=public_crop.variety, crop_species_id=entry.before_species_id,
    )
    return conflict if conflict is not None and conflict.pk not in applied_ids else None


def species_change_revert_blockers(change: CropSpeciesChange) -> list[dict[str, Any]]:
    """Why a committed change can no longer be reverted as a whole (empty when it can).

    A revert is only safe while nothing touched the entries it moved or
    withdrew: a newer version, another species or another status means
    somebody built on the change, and undoing it would silently discard that
    work. Moving back or reinstating must also not collide with an entry that
    took the old identity meanwhile (a general entry with the species' new
    general entry, a variety with the identity rule).
    """
    if change.status != CropSpeciesChange.STATUS_COMMITTED:
        return [{'code': 'species_change_not_committed'}]
    # An entry deleted for good since has nothing left to put back.
    entries = list(
        change.entries
        .exclude(action=CropSpeciesChangeEntry.ACTION_KEEP)
        .filter(public_crop__isnull=False)
        .select_related('public_crop')
    )
    applied_ids = {entry.public_crop_id for entry in entries}
    blockers: list[dict[str, Any]] = []
    for entry in entries:
        if not _entry_unchanged_since_commit(entry):
            blockers.append({'code': REVERT_BLOCKER_EDITED, 'public_crop_id': entry.public_crop_id})
            continue
        conflict = _revert_identity_conflict(entry, applied_ids)
        if conflict is not None:
            blockers.append({
                'code': BLOCKER_IDENTITY_CONFLICT,
                'public_crop_id': entry.public_crop_id,
                'conflicting_public_crop_id': conflict.pk,
            })
    return blockers


@transaction.atomic
def revert_species_change(*, change: CropSpeciesChange, user: Any) -> CropSpeciesChange:
    """Undo a committed change as a whole while no later edit touched its entries."""
    _require_moderator(user)
    change = CropSpeciesChange.objects.select_for_update().get(pk=change.pk)
    _require_status(change, CropSpeciesChange.STATUS_COMMITTED)
    # Lock the entries before checking them, so a concurrent edit cannot slip in
    # between the check and the revert and be silently overwritten.
    _lock_public_crops(
        Q(pk__in=change.entries.filter(public_crop__isnull=False).values('public_crop_id')),
    )
    blockers = species_change_revert_blockers(change)
    if blockers:
        raise CropSpeciesChangeError(
            'The crop species change can no longer be reverted.',
            code='species_change_not_revertible',
            details={'blockers': blockers},
        )
    moves: list[LibrarySpeciesMove] = []
    entries = (
        change.entries
        .exclude(action=CropSpeciesChangeEntry.ACTION_KEEP)
        .filter(public_crop__isnull=False)
        .select_related('before_species')
        .order_by('-id')
    )
    for entry in entries:
        public_crop = PublicCrop.objects.select_for_update().get(pk=entry.public_crop_id)
        if entry.action == CropSpeciesChangeEntry.ACTION_MOVE:
            updated = _apply_public_crop_species_relink(
                public_crop=public_crop,
                user=user,
                crop_species=entry.before_species,
                species_change=change,
            )
        else:
            updated = _set_public_crop_status(
                public_crop=public_crop,
                status=entry.before_state.get('status', PublicCrop.STATUS_PUBLISHED),
                user=user,
                reason=entry.before_state.get('removal_reason', ''),
                note=entry.before_state.get('status_note', ''),
            )
        moves.append(LibrarySpeciesMove(
            public_crop=updated,
            from_species_id=entry.before_species_id,
            to_species_id=entry.target_species_id,
        ))
    change.status = CropSpeciesChange.STATUS_REVERTED
    change.reverted_by = user
    change.reverted_at = timezone.now()
    change.save(update_fields=['status', 'reverted_by', 'reverted_at', 'updated_at'])
    notify_projects_of_library_species_change(
        moves=moves, change_kind=change.change_type, status=STATUS_REVERTED, change_id=change.pk,
        automatic=_undo_automatic_applications(change, moves),
    )
    return change


def _undo_reaches_other_crops(batch: BatchOperation) -> bool:
    """Whether undoing an automatic group would change crops outside it.

    Crops inherit by crop species, so any crop that is not part of the group
    but sits on a species the group moved crops from or to (a variety a member
    added after the swap, or one that already sat there) could gain or lose
    inherited values. The selective undo does not look at such crops, so the
    group is left to the review.
    """
    from farm.history.import_operations import import_batch_changes

    rows = import_batch_changes(batch, 'crop')
    species_ids = {
        image.get('crop_species_id')
        for row in rows.values()
        for image in (row.get('before'), row.get('after'))
        if image
    }
    species_ids.discard(None)
    return (
        Crop.objects
        .filter(project_id=batch.project_id, crop_species_id__in=species_ids)
        .exclude(pk__in=[int(pk) for pk in rows])
        .exists()
    )


def _undo_automatic_applications(
    change: CropSpeciesChange, moves: Sequence[LibrarySpeciesMove],
) -> dict[int, AutomaticOutcome]:
    """Undo what the commit of ``change`` applied to projects automatically.

    Each automatic history group of the change is undone through the
    project's own selective undo, in a savepoint per project and attributed
    to nobody in the project, unless the project confirms crop library
    changes first by now. A group that cannot be undone cleanly (a crop
    edited since, another crop on one of its crop species, a busy
    project, any other error) is kept; its crops then
    show up in the review with the way back. Returns, per project, the crops
    switched back and whether anything of the revert is left for its review.
    """
    from farm.history import import_operations
    from farm.services.crop_species_review import (
        SPECIES_REVIEW_SOURCE,
        entries_review_pending,
    )

    batches = (
        BatchOperation.objects
        .filter(
            operation_type=BatchOperation.TYPE_CROP_IMPORT,
            completed_at__isnull=False,
            reverted_at__isnull=True,
            context__source=SPECIES_REVIEW_SOURCE,
            context__automatic=True,
            context__change_id=change.pk,
            project__is_active=True,
            project__deleted_at__isnull=True,
        )
        .select_related('project')
        .order_by('project_id', 'pk')
    )
    entry_ids = {move.public_crop.pk for move in moves}
    undone: dict[int, AutomaticOutcome] = {}
    for batch in batches:
        project = batch.project
        try:
            with transaction.atomic(), system_revision_actor():
                lock_crop_project(project.pk)
                if Project.objects.filter(
                    pk=project.pk, confirm_crop_library_changes=True,
                ).exists():
                    # The project asked to confirm library changes first by now.
                    continue
                if _undo_reaches_other_crops(batch):
                    logger.info(
                        'Automatic application of crop species change %s kept in project %s: '
                        'other crops sit on its crop species.',
                        change.pk, project.pk,
                    )
                    continue
                result = import_operations.undo_crop_import(project, batch, user_name='')
                if result['conflicts']:
                    logger.info(
                        'Automatic application of crop species change %s kept in project %s: %s',
                        change.pk, project.pk, result['conflicts'],
                    )
                    continue
                crop_ids = tuple(sorted(
                    batch.revisions.filter(entity_type='crop').values_list('object_id', flat=True),
                ))
                pending = entries_review_pending(project.pk, entry_ids)
        except (import_operations.ImportOperationConflict, GeneralCropIdentityConflict):
            logger.info(
                'Automatic application of crop species change %s kept in project %s.',
                change.pk, project.pk, exc_info=True,
            )
            continue
        except (DatabaseError, APIException, DjangoValidationError):
            logger.warning(
                'Automatic application of crop species change %s could not be undone in '
                'project %s; left for its review.',
                change.pk, project.pk, exc_info=True,
            )
            continue
        undone[project.pk] = AutomaticOutcome(
            status=STATUS_UNDONE_PARTLY if pending else STATUS_UNDONE, crop_ids=crop_ids,
        )
    return undone


def species_change_entry_counts(changes: Sequence[CropSpeciesChange]) -> dict[int, dict[str, int]]:
    """``change_id -> {action: count}`` for a page of changes, in one query."""
    counts: dict[int, dict[str, int]] = defaultdict(dict)
    rows = (
        CropSpeciesChangeEntry.objects
        .filter(change_id__in=[change.pk for change in changes])
        .values('change_id', 'action')
        .annotate(total=Count('id'))
    )
    for row in rows:
        counts[row['change_id']][row['action'] or 'unmapped'] = row['total']
    return counts
