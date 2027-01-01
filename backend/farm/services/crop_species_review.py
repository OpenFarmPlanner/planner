"""The project side of crop library species changes: review, apply or keep (#2762).

The library moves its entries between crop species (a single correction or a
reviewed split, merge or swap) without touching any project crop. A project
crop linked to such an entry shows up here until somebody in the project
decides on it:

- ``moved``: the entry now sits on another species than the crop, and the
  library moved it there (its relink revisions left the crop's species). The
  entry's species is the suggestion.
- ``withdrawn``: the entry was withdrawn by a committed split while the crop
  still sits on the split species. There is no suggestion; the change's output
  species are offered.

Applying moves the crop to the chosen species (optionally renamed after it),
imports the library's general entry when a moved variety would otherwise have
no general crop, and can take a general crop's remaining varieties along. All
of it runs as one grouped history operation, so the state before is a restore
point and the whole review can be undone. Keeping a crop records the entry's
species on ``Crop.library_species_kept`` so the item stays hidden until the
entry moves again.

A committed swap is unambiguous, so :func:`apply_species_change_automatically`
applies it to the crop groups it moved as a whole, through the same apply
path, unless the project asked to confirm crop library changes first. Whatever
it cannot apply safely stays in the review. Details:
docs/crop-library-architecture.md, "Project review".
"""

from __future__ import annotations

import copy
import json
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from hashlib import sha256
from typing import Any
from uuid import UUID, uuid4

from django.conf import settings
from django.db.models import F, Q
from django.utils import timezone

from crops.models import CropSpecies
from crops.services import official_species_name
from farm.history.import_operations import execute_import_request
from farm.history.records import (
    current_revision_batch,
    revision_actor,
    system_revision_actor,
)
from farm.models import (
    Crop,
    CropSpeciesChange,
    CropSpeciesChangeEntry,
    Project,
    PublicCrop,
    PublicCropRevision,
    format_crop_display_name,
)
from farm.models.crops import crop_model_kwargs
from farm.services.crop_companions import is_kultur, link_free_text_companions
from farm.services.crop_inheritance import (
    CROP_STORED_INHERITABLE_FIELDS,
    GeneralCropIdentityConflict,
    GeneralCropIndex,
    build_effective_crop_values,
    build_general_crop_index,
    find_general_crop,
    is_unset_crop_value,
    lock_crop_project,
    validate_crop_identity,
)
from farm.services.crop_species_retirement import (
    is_retired_species,
    retired_species_ids,
    selectable_successors,
)
from farm.services.public_crop_values import json_safe
from farm.services.public_crops import (
    _create_crop_from_public,
    build_project_crop_payload,
    find_general_public_crop,
    revisions_moved_entry_from,
)
from farm.utils.normalization import normalize_text

SPECIES_REVIEW_SOURCE = 'library_species_review'
MAX_SPECIES_REVIEW_DECISIONS = 500

KIND_MOVED = 'moved'
KIND_WITHDRAWN = 'withdrawn'

ACTION_APPLY = 'apply'
ACTION_KEEP = 'keep'
ACTIONS = (ACTION_APPLY, ACTION_KEEP)

BLOCKED_GENERAL_CROP_EXISTS = 'general_crop_exists'
BLOCKED_SPECIFIC_PROPERTIES = 'invalid_specific_properties'

GENERAL_SOURCE_EXISTING = 'existing'
GENERAL_SOURCE_LIBRARY = 'library'


class SpeciesReviewConflict(Exception):
    """A review decision that cannot be applied; ``code`` is the API error code."""

    def __init__(
        self, code: str, detail: str, *, status_code: int = 409, crop_id: int | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.crop_id = crop_id


@dataclass(frozen=True)
class ReviewItem:
    """One project crop the library moved away from, waiting for the project's decision."""

    crop: Crop
    entry: PublicCrop
    kind: str
    suggested_species_id: int | None
    option_species_ids: tuple[int, ...]
    change: CropSpeciesChange | None


def _candidate_crops(project_id: int) -> list[Crop]:
    """Linked crops whose entry sits elsewhere or was withdrawn by a species change."""
    crops = (
        Crop.objects
        .filter(
            project_id=project_id,
            source_public_crop__isnull=False,
            crop_species__isnull=False,
        )
        .filter(
            (
                Q(source_public_crop__crop_species__isnull=False)
                & ~Q(source_public_crop__crop_species_id=F('crop_species_id'))
            )
            | Q(
                source_public_crop__status=PublicCrop.STATUS_REMOVED,
                source_public_crop__removal_reason=PublicCrop.REMOVAL_REASON_SPECIES_CHANGE,
            ),
        )
        .select_related('source_public_crop')
        .order_by('name', 'variety', 'pk')
    )
    return [
        crop for crop in crops
        if crop.library_species_kept_id is None
        or crop.library_species_kept_id != crop.source_public_crop.crop_species_id
    ]


def _entry_revisions(entry_ids: Iterable[int]) -> dict[int, list[tuple[str, Any]]]:
    revisions: dict[int, list[tuple[str, Any]]] = defaultdict(list)
    rows = (
        PublicCropRevision.objects
        .filter(public_crop_id__in=list(entry_ids))
        .order_by('public_crop_id', '-version', '-id')
        .values_list('public_crop_id', 'action', 'changed_fields')
    )
    for public_crop_id, action, changed_fields in rows:
        revisions[public_crop_id].append((action, changed_fields))
    return revisions


def _latest_change_entries(entry_ids: Iterable[int]) -> dict[int, CropSpeciesChangeEntry]:
    """The entry row of the most recent committed change per library entry."""
    latest: dict[int, CropSpeciesChangeEntry] = {}
    rows = (
        CropSpeciesChangeEntry.objects
        .filter(
            public_crop_id__in=list(entry_ids),
            change__status=CropSpeciesChange.STATUS_COMMITTED,
        )
        .select_related('change')
        .prefetch_related('change__output_species')
        .order_by('-change__committed_at', '-change_id')
    )
    for row in rows:
        latest.setdefault(row.public_crop_id, row)
    return latest


def _output_ids(change_entry: CropSpeciesChangeEntry) -> list[int]:
    return sorted(species.pk for species in change_entry.change.output_species.all())


def _review_item(
    crop: Crop,
    revisions: Mapping[int, list[tuple[str, Any]]],
    change_entries: Mapping[int, CropSpeciesChangeEntry],
) -> ReviewItem | None:
    entry = crop.source_public_crop
    change_entry = change_entries.get(entry.pk)
    from_this_species = (
        change_entry is not None and change_entry.before_species_id == crop.crop_species_id
    )
    if entry.crop_species_id is not None and entry.crop_species_id != crop.crop_species_id:
        if not revisions_moved_entry_from(revisions.get(entry.pk, ()), crop.crop_species_id):
            return None
        options = _output_ids(change_entry) if from_this_species else []
        suggested = entry.crop_species_id
        ordered = [suggested, *(species_id for species_id in options if species_id != suggested)]
        return ReviewItem(
            crop=crop, entry=entry, kind=KIND_MOVED, suggested_species_id=suggested,
            option_species_ids=tuple(ordered),
            change=change_entry.change if from_this_species else None,
        )
    withdrawn = (
        from_this_species
        and change_entry.action == CropSpeciesChangeEntry.ACTION_WITHDRAW
        and entry.status == PublicCrop.STATUS_REMOVED
    )
    if not withdrawn:
        return None
    return ReviewItem(
        crop=crop, entry=entry, kind=KIND_WITHDRAWN, suggested_species_id=None,
        option_species_ids=tuple(_output_ids(change_entry)), change=change_entry.change,
    )


def review_items(project_id: int) -> list[ReviewItem]:
    """Every crop of the project waiting for a decision on a library species change."""
    candidates = _candidate_crops(project_id)
    if not candidates:
        return []
    entry_ids = {crop.source_public_crop_id for crop in candidates}
    revisions = _entry_revisions(entry_ids)
    change_entries = _latest_change_entries(entry_ids)
    items = [_review_item(crop, revisions, change_entries) for crop in candidates]
    return [item for item in items if item is not None]


def species_review_crop_ids(project_id: int) -> set[int]:
    """Ids of the crops :func:`review_items` lists, for the crop list's review flag."""
    return {item.crop.pk for item in review_items(project_id)}


# --- Preview -----------------------------------------------------------------


@dataclass
class _ProjectView:
    crops: list[Crop]
    general_index: GeneralCropIndex
    library_generals: dict[int, PublicCrop]
    species: dict[int, CropSpecies]
    general_names: set[str]
    identities: set[tuple[str, str]]


def _load_species(ids: Iterable[int]) -> dict[int, CropSpecies]:
    return CropSpecies.objects.prefetch_related('translations').in_bulk(list(set(ids)))


def _library_generals(species: Iterable[CropSpecies]) -> dict[int, PublicCrop]:
    generals: dict[int, PublicCrop] = {}
    rows = (
        PublicCrop.objects
        .filter(
            crop_species_id__in=[item.pk for item in species],
            variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .select_related('crop_species')
        .prefetch_related('translations')
        .order_by('-updated_at', '-id')
    )
    for row in rows:
        generals.setdefault(row.crop_species_id, row)
    return generals


def _project_view(project_id: int, items: Sequence[ReviewItem]) -> _ProjectView:
    crops = list(
        Crop.objects.filter(project_id=project_id).order_by('name', 'variety', 'pk'),
    )
    species_ids = {item.crop.crop_species_id for item in items}
    for item in items:
        species_ids.update(item.option_species_ids)
    species = _load_species(species_ids)
    return _ProjectView(
        crops=crops,
        general_index=build_general_crop_index(project_id),
        library_generals=_library_generals(species.values()),
        species=species,
        general_names={crop.name_normalized for crop in crops if not crop.variety_normalized},
        identities={(crop.name_normalized, crop.variety_normalized or '') for crop in crops},
    )


def _species_label(species: CropSpecies | None, language_code: str) -> dict[str, Any] | None:
    if species is None:
        return None
    return {
        'id': species.pk,
        'display_name': species.localized_name(language_code)[0],
        'rename_to': official_species_name(species, language_code),
    }


def _virtual_general(project_id: int, entry: PublicCrop) -> Crop:
    """An unsaved crop holding what importing the library's general entry would create."""
    return Crop(project_id=project_id, **crop_model_kwargs(build_project_crop_payload(entry)))


def _changed_values(
    crop: Crop, target_id: int, before_index: GeneralCropIndex, target_general: Crop | None,
) -> list[dict[str, Any]]:
    """Effective values of ``crop`` that differ once it sits on ``target_id``."""
    moved = copy.copy(crop)
    moved.crop_species_id = target_id
    moved.general_crop_id = target_general.pk if target_general is not None else None
    after_by_id = dict(before_index.by_id)
    after_by_species = dict(before_index.by_species)
    if target_general is not None:
        if target_general.pk is not None:
            after_by_id[target_general.pk] = target_general
        after_by_species[target_id] = target_general
    else:
        after_by_species.pop(target_id, None)
    after_index = GeneralCropIndex(by_id=after_by_id, by_species=after_by_species)
    return _value_changes(crop, before_index, moved, after_index)


def _value_changes(
    before_crop: Crop, before_index: GeneralCropIndex,
    after_crop: Crop, after_index: GeneralCropIndex,
) -> list[dict[str, Any]]:
    before = build_effective_crop_values(before_crop, before_index)
    after = build_effective_crop_values(after_crop, after_index)
    return [
        {
            'field': field,
            'old_value': json_safe(before.get(field)),
            'new_value': json_safe(after.get(field)),
        }
        for field in CROP_STORED_INHERITABLE_FIELDS
        if before.get(field) != after.get(field)
        and not (is_unset_crop_value(before.get(field)) and is_unset_crop_value(after.get(field)))
    ]


def _general_after(
    view: _ProjectView, crop: Crop, target_id: int,
) -> tuple[Crop | None, str | None]:
    """The general crop a variety inherits from on ``target_id``, and where it comes from."""
    existing = view.general_index.get(target_id)
    if existing is not None and existing.pk != crop.pk:
        return existing, GENERAL_SOURCE_EXISTING
    library = view.library_generals.get(target_id)
    if library is None or normalize_text(library.name) in view.general_names:
        return None, None
    return _virtual_general(crop.project_id, library), GENERAL_SOURCE_LIBRARY


def _option_blocked_reason(view: _ProjectView, crop: Crop, target_id: int) -> str | None:
    from crops.specific_properties import crop_specific_property_errors

    if not crop.variety_normalized:
        existing = view.general_index.get(target_id)
        if existing is not None and existing.pk != crop.pk:
            return BLOCKED_GENERAL_CROP_EXISTS
    target = view.species.get(target_id)
    if crop_specific_property_errors(crop, {'crop_species': target}):
        return BLOCKED_SPECIFIC_PROPERTIES
    return None


def _rename_conflict(view: _ProjectView, crop: Crop, new_name: str) -> bool:
    name = normalize_text(new_name) or ''
    if name == crop.name_normalized:
        return False
    if not crop.variety_normalized:
        return name in view.general_names
    return (name, crop.variety_normalized or '') in view.identities


def _left_behind_ids(crops: Iterable[Crop], general: Crop, review_crop_ids: set[int]) -> list[int]:
    """Reviewed varieties of ``general``'s group that stay behind when it moves alone."""
    if general.variety_normalized:
        return []
    return [
        crop.pk for crop in crops
        if crop.pk != general.pk
        and crop.pk in review_crop_ids
        and crop.variety_normalized
        and (
            crop.crop_species_id == general.crop_species_id
            or (crop.crop_species_id is None and crop.general_crop_id == general.pk)
        )
    ]


def _left_behind_varieties(
    view: _ProjectView, general: Crop, review_crop_ids: set[int],
) -> list[dict[str, Any]]:
    """What the reviewed varieties left on the old species lose when the general crop moves.

    They keep inheriting only from a general crop of their own species, so
    each one is listed with the effective values that change; applying the
    general crop is refused until each of them has a decision of its own.
    """
    ids = set(_left_behind_ids(view.crops, general, review_crop_ids))
    if not ids:
        return []
    after_index = GeneralCropIndex(
        by_id={pk: crop for pk, crop in view.general_index.by_id.items() if pk != general.pk},
        by_species={
            species_id: crop for species_id, crop in view.general_index.by_species.items()
            if crop.pk != general.pk
        },
    )
    return [
        {
            'crop_id': crop.pk,
            'display_name': format_crop_display_name(crop.name, crop.variety),
            'changed_values': _value_changes(crop, view.general_index, crop, after_index),
        }
        for crop in view.crops if crop.pk in ids
    ]


def _option_payload(
    view: _ProjectView, crop: Crop, target_id: int, language_code: str,
    review_crop_ids: set[int],
) -> dict[str, Any] | None:
    species = view.species.get(target_id)
    if species is None:
        return None
    label = _species_label(species, language_code)
    general, source = (None, None)
    changed: list[dict[str, Any]] = []
    if crop.variety_normalized:
        general, source = _general_after(view, crop, target_id)
        changed = _changed_values(crop, target_id, view.general_index, general)
    return {
        'species': label,
        'new_display_name': format_crop_display_name(label['rename_to'], crop.variety),
        'rename_conflict': _rename_conflict(view, crop, label['rename_to']),
        'general_crop': (
            {'name': general.name, 'source': source} if general is not None else None
        ),
        'changed_values': changed,
        'blocked_reason': _option_blocked_reason(view, crop, target_id),
        'left_behind_varieties': _left_behind_varieties(view, crop, review_crop_ids),
    }


def _group_varieties(
    view: _ProjectView, crop: Crop, review_crop_ids: set[int],
) -> list[dict[str, Any]]:
    """Varieties of a general crop's group that are not reviewed themselves.

    Applying the general crop offers to take them along, so the group is not
    torn apart; they are listed by name and moved only when the user keeps
    them selected.
    """
    if crop.variety_normalized:
        return []
    return [
        {'crop_id': other.pk, 'display_name': format_crop_display_name(other.name, other.variety)}
        for other in view.crops
        if other.variety_normalized
        and (
            other.general_crop_id == crop.pk
            or other.crop_species_id == crop.crop_species_id
        )
        and other.pk not in review_crop_ids
    ]


def _offered_species_ids(
    item: ReviewItem, retired: set[int], successors: Mapping[int, list[CropSpecies]],
) -> tuple[int, ...]:
    """The item's options, a species a later merge or swap retired replaced by its successors.

    The successors follow merge and swap chains and are selectable only, as
    in the successor pointer (#2762). The suggestion is the library entry's
    own species and stays, since following the entry keeps an existing
    reference.
    """
    offered: list[int] = []
    for species_id in item.option_species_ids:
        if species_id in retired and species_id != item.suggested_species_id:
            offered.extend(species.pk for species in successors.get(species_id, ()))
        else:
            offered.append(species_id)
    return tuple(dict.fromkeys(offered))


def _with_offered_options(items: Sequence[ReviewItem]) -> list[ReviewItem]:
    """The items with the options a grower is offered now; constant queries."""
    retired = retired_species_ids(
        species_id for item in items for species_id in item.option_species_ids
    )
    if not retired:
        return list(items)
    successors = selectable_successors(retired)
    return [
        replace(item, option_species_ids=_offered_species_ids(item, retired, successors))
        for item in items
    ]


def _item_payload(
    view: _ProjectView, item: ReviewItem, review_crop_ids: set[int], language_code: str,
) -> dict[str, Any]:
    crop = item.crop
    options = [
        option for option in (
            _option_payload(view, crop, species_id, language_code, review_crop_ids)
            for species_id in item.option_species_ids
        )
        if option is not None
    ]
    return {
        'crop_id': crop.pk,
        'name': crop.name,
        'variety': crop.variety or '',
        'display_name': format_crop_display_name(crop.name, crop.variety),
        'is_variety': bool(crop.variety_normalized),
        'crop_species': _species_label(view.species.get(crop.crop_species_id), language_code),
        'kind': item.kind,
        'change_id': item.change.pk if item.change else None,
        'change_type': item.change.change_type if item.change else None,
        'library_entry': {
            'id': item.entry.pk,
            'display_name': format_crop_display_name(item.entry.name, item.entry.variety),
            # Sent back with the decision, so a library change made meanwhile is noticed.
            'crop_species_id': item.entry.crop_species_id,
        },
        'suggested_species_id': item.suggested_species_id,
        'options': options,
        'group_varieties': _group_varieties(view, crop, review_crop_ids),
    }


def build_species_review(project: Project, *, language_code: str) -> dict[str, Any]:
    """Read-only: the review rows of the project with what each choice would change."""
    items = review_items(project.pk)
    if not items:
        return {'items': []}
    items = _with_offered_options(items)
    view = _project_view(project.pk, items)
    review_crop_ids = {item.crop.pk for item in items}
    return {
        'items': [
            _item_payload(view, item, review_crop_ids, language_code)
            for item in items
        ],
    }


def species_review_option(
    project: Project, crop_id: int, species_id: int, *, language_code: str,
) -> dict[str, Any]:
    """What choosing any other ``species_id`` would change for one review crop."""
    items = review_items(project.pk)
    item = next((row for row in items if row.crop.pk == crop_id), None)
    if item is None:
        raise SpeciesReviewConflict(
            'species_review_stale', 'This crop no longer waits for a review.', crop_id=crop_id,
        )
    view = _project_view(project.pk, [item])
    chosen = _load_species([species_id]).get(species_id)
    if (
        chosen is None or chosen.status != CropSpecies.STATUS_PUBLISHED
        or _retired_target(item, species_id)
    ):
        raise SpeciesReviewConflict(
            'species_review_species_unavailable', 'This crop species cannot be chosen.',
            status_code=400, crop_id=crop_id,
        )
    view.species[species_id] = chosen
    view.library_generals.update(_library_generals([chosen]))
    option = _option_payload(
        view, item.crop, species_id, language_code, {row.crop.pk for row in items},
    )
    if option is None:
        raise SpeciesReviewConflict(
            'species_review_species_unavailable', 'This crop species cannot be chosen.',
            status_code=400, crop_id=crop_id,
        )
    return option


# --- Apply -------------------------------------------------------------------


@dataclass(frozen=True)
class ReviewDecision:
    crop_id: int
    action: str
    species_id: int | None = None
    rename: bool = False
    variety_ids: tuple[int, ...] = ()
    # The library entry's crop species the user decided on (staleness check).
    expected_entry_species_id: int | None = None


def _normalized_decisions(decisions: Sequence[Mapping[str, Any]]) -> list[ReviewDecision]:
    normalized: list[ReviewDecision] = []
    seen: set[int] = set()
    for raw in decisions:
        crop_id = int(raw['crop_id'])
        if crop_id in seen:
            raise SpeciesReviewConflict(
                'species_review_duplicate_crop', 'Each crop can be decided once.',
                status_code=400, crop_id=crop_id,
            )
        seen.add(crop_id)
        action = raw['action']
        species_id = raw.get('species_id')
        if action == ACTION_APPLY and not species_id:
            raise SpeciesReviewConflict(
                'species_review_species_required', 'Choose a crop species to apply.',
                status_code=400, crop_id=crop_id,
            )
        normalized.append(ReviewDecision(
            crop_id=crop_id,
            action=action,
            species_id=int(species_id) if action == ACTION_APPLY else None,
            rename=bool(raw.get('rename')) if action == ACTION_APPLY else False,
            variety_ids=tuple(sorted({int(pk) for pk in raw.get('variety_ids') or ()}))
            if action == ACTION_APPLY else (),
            expected_entry_species_id=raw.get('expected_entry_species_id'),
        ))
    if not normalized:
        raise SpeciesReviewConflict(
            'species_review_empty', 'Decide on at least one crop.', status_code=400,
        )
    if len(normalized) > MAX_SPECIES_REVIEW_DECISIONS:
        raise SpeciesReviewConflict(
            'species_review_limit',
            f'Decide on at most {MAX_SPECIES_REVIEW_DECISIONS} crops at once.',
            status_code=400,
        )
    return normalized


def _fingerprint(project_id: int, decisions: Sequence[ReviewDecision], language: str) -> str:
    payload = [
        project_id, language,
        [
            [
                d.crop_id, d.action, d.species_id, d.rename, list(d.variety_ids),
                d.expected_entry_species_id,
            ]
            for d in sorted(decisions, key=lambda decision: decision.crop_id)
        ],
    ]
    return sha256(json.dumps(payload, separators=(',', ':')).encode()).hexdigest()


def _retired_target(item: ReviewItem, species_id: int) -> bool:
    """Whether ``species_id`` is a retired species the item does not suggest (#2762)."""
    return species_id != item.suggested_species_id and is_retired_species(species_id)


def _refuse_retired_targets(
    items: Mapping[int, ReviewItem], decisions: Sequence[ReviewDecision],
) -> None:
    """A crop moves onto a retired species only by following its entry's own suggestion."""
    chosen = {
        decision.crop_id: decision.species_id
        for decision in decisions
        if decision.species_id is not None
        and decision.species_id != items[decision.crop_id].suggested_species_id
    }
    retired = retired_species_ids(chosen.values())
    for crop_id, species_id in chosen.items():
        if species_id in retired:
            raise SpeciesReviewConflict(
                'species_review_species_unavailable', 'This crop species cannot be chosen.',
                status_code=400, crop_id=crop_id,
            )


def _chosen_species(decisions: Sequence[ReviewDecision]) -> dict[int, CropSpecies]:
    ids = {decision.species_id for decision in decisions if decision.species_id}
    species = _load_species(ids)
    for decision in decisions:
        if decision.species_id is None:
            continue
        chosen = species.get(decision.species_id)
        if chosen is None or chosen.status != CropSpecies.STATUS_PUBLISHED:
            raise SpeciesReviewConflict(
                'species_review_species_unavailable', 'This crop species cannot be chosen.',
                status_code=400, crop_id=decision.crop_id,
            )
    return species


def _save_moved_crop(
    crop: Crop,
    target: CropSpecies,
    new_name: str | None,
    *,
    general_crop_id: int | None = None,
    set_general_crop: bool = False,
) -> None:
    from crops.specific_properties import crop_specific_property_errors

    aligned_with_entry = crop.source_public_crop_id is not None and (
        crop.source_public_crop.crop_species_id == target.pk
    )
    was_modified = crop.is_modified_from_source
    if crop_specific_property_errors(crop, {'crop_species': target}):
        raise SpeciesReviewConflict(
            'species_review_invalid_specific_properties',
            'The crop-specific properties do not fit the chosen crop species.',
            crop_id=crop.pk,
        )
    crop.crop_species = target
    crop.library_species_kept = None
    if set_general_crop:
        crop.general_crop_id = general_crop_id
    if new_name:
        crop.name = new_name
    try:
        validate_crop_identity(crop)
    except GeneralCropIdentityConflict as exc:
        raise SpeciesReviewConflict(
            'species_review_identity_conflict',
            'Another crop of the project already has this name or crop species.',
            crop_id=crop.pk,
        ) from exc
    crop.save(record_history=False)
    if aligned_with_entry and crop.is_modified_from_source != was_modified:
        # Adopting the library's own species is no local edit of the copy.
        Crop.objects.filter(pk=crop.pk).update(is_modified_from_source=was_modified)
        crop.is_modified_from_source = was_modified


def _missing_general_entry(
    project: Project, variety: Crop, target: CropSpecies,
) -> PublicCrop | None:
    """The library's general entry to import when the moved variety has no general crop."""
    if find_general_crop(project.pk, target.pk, exclude_pk=variety.pk) is not None:
        return None
    general_entry = find_general_public_crop(target)
    if general_entry is None:
        return None
    name_taken = Crop.objects.filter(
        Q(variety_normalized__isnull=True) | Q(variety_normalized=''),
        project=project,
        name_normalized=normalize_text(general_entry.name) or '',
    ).exists()
    return None if name_taken else general_entry


def _ensure_general_crop(
    project: Project, variety: Crop, target: CropSpecies, *, import_generals: bool = True,
) -> bool:
    """Import the library's general entry when the moved variety has no general crop.

    Without ``import_generals`` (the automatic path, which only changes crop
    species) a variety that would need one is refused, so it stays in the review.
    """
    general_entry = _missing_general_entry(project, variety, target)
    if general_entry is None:
        return False
    if not import_generals:
        raise SpeciesReviewConflict(
            'species_review_needs_decision',
            'Moving this variety would import a general crop from the library.',
            crop_id=variety.pk,
        )
    general = _create_crop_from_public(public_crop=general_entry, project=project)
    if variety.general_crop_id != general.pk:
        Crop.objects.filter(pk=variety.pk).update(general_crop_id=general.pk)
        variety.general_crop_id = general.pk
    return True


def _group_variety_rows(
    project: Project, general: Crop, variety_ids: Sequence[int], review_crop_ids: set[int],
) -> list[Crop]:
    rows = list(
        Crop.objects
        .select_for_update()
        .filter(
            Q(general_crop_id=general.pk) | Q(crop_species_id=general.crop_species_id),
            project=project,
            pk__in=list(variety_ids),
        )
        .exclude(Q(variety_normalized__isnull=True) | Q(variety_normalized=''))
        .exclude(pk__in=list(review_crop_ids))
        .select_related('source_public_crop')
    )
    if len(rows) != len(variety_ids):
        raise SpeciesReviewConflict(
            'species_review_stale',
            'The varieties of this crop changed since the review was loaded.',
            crop_id=general.pk,
        )
    return rows


def _apply_general(
    project: Project, item: ReviewItem, decision: ReviewDecision, target: CropSpecies,
    new_name: str | None, review_crop_ids: set[int], decided_apply_ids: set[int],
) -> int:
    general = item.crop
    old_name = general.name_normalized
    old_species_id = general.crop_species_id
    varieties = _group_variety_rows(project, general, decision.variety_ids, review_crop_ids)
    moved_ids = {variety.pk for variety in varieties} | decided_apply_ids
    _save_moved_crop(general, target, new_name)
    for variety in varieties:
        follows_name = new_name and variety.name_normalized == old_name
        _save_moved_crop(
            variety, target, new_name if follows_name else None,
            general_crop_id=general.pk, set_general_crop=True,
        )
    left_behind_species_q = Q(crop_species__isnull=True)
    if old_species_id is not None:
        left_behind_species_q |= Q(crop_species_id=old_species_id)
    left_behind_ids = list(
        Crop.objects.filter(
            left_behind_species_q, project=project, general_crop_id=general.pk,
        )
        .exclude(pk__in=moved_ids)
        .exclude(crop_species_id=target.pk)
        .values_list('pk', flat=True)
    )
    if left_behind_ids:
        successor = (
            find_general_crop(project.pk, old_species_id, exclude_pk=general.pk)
            if old_species_id is not None
            else None
        )
        general._update_linked_varieties_general_crop(
            left_behind_ids,
            successor.pk if successor is not None else None,
            record_history=False,
        )
    if new_name and is_kultur(general):
        link_free_text_companions(project.pk, [general.name])
    return len(varieties)


def _keep(crop: Crop, kept: int | None) -> None:
    Crop.objects.filter(pk=crop.pk).update(library_species_kept_id=kept, updated_at=timezone.now())
    crop.library_species_kept_id = kept


def _check_decisions(items: Mapping[int, ReviewItem], decisions: Sequence[ReviewDecision]) -> None:
    """Refuse decisions on what the user did not see, and general crops leaving varieties behind."""
    for decision in decisions:
        item = items.get(decision.crop_id)
        if (
            item is None
            or item.entry.crop_species_id != decision.expected_entry_species_id
            or not items.keys().isdisjoint(decision.variety_ids)
        ):
            raise SpeciesReviewConflict(
                'species_review_stale', 'This crop no longer waits for this review.',
                crop_id=decision.crop_id,
            )
    decided = {decision.crop_id for decision in decisions}
    crops = [item.crop for item in items.values()]
    for decision in decisions:
        if decision.action != ACTION_APPLY:
            continue
        undecided = [
            pk for pk in _left_behind_ids(crops, items[decision.crop_id].crop, set(items))
            if pk not in decided
        ]
        if undecided:
            raise SpeciesReviewConflict(
                'species_review_group_undecided',
                'Decide on the reviewed varieties of this crop as well; they would no longer '
                'inherit from it.',
                crop_id=decision.crop_id,
            )


def _run_decisions(
    project: Project, decisions: Sequence[ReviewDecision], language_code: str,
    *, import_generals: bool = True,
) -> dict[str, Any]:
    lock_crop_project(project.pk)
    items = {item.crop.pk: item for item in review_items(project.pk)}
    _check_decisions(items, decisions)
    species = _chosen_species(decisions)
    _refuse_retired_targets(items, decisions)
    review_crop_ids = set(items)
    counts = {'applied_count': 0, 'kept_count': 0, 'moved_variety_count': 0,
              'created_general_count': 0}
    # General crops first, so a variety moved in the same review finds its new general crop.
    ordered = sorted(decisions, key=lambda d: bool(items[d.crop_id].crop.variety_normalized))
    decided_apply_ids = {
        decision.crop_id for decision in ordered if decision.action == ACTION_APPLY
    }
    for decision in ordered:
        item = items[decision.crop_id]
        if decision.action == ACTION_KEEP:
            _keep(item.crop, decision.expected_entry_species_id)
            counts['kept_count'] += 1
            continue
        target = species[decision.species_id]
        if target.pk == item.crop.crop_species_id:
            raise SpeciesReviewConflict(
                'species_review_same_species', 'The crop already has this crop species.',
                status_code=400, crop_id=item.crop.pk,
            )
        new_name = official_species_name(target, language_code) if decision.rename else None
        if item.crop.variety_normalized:
            target_general = find_general_crop(project.pk, target.pk, exclude_pk=item.crop.pk)
            _save_moved_crop(
                item.crop, target, new_name,
                general_crop_id=target_general.pk if target_general is not None else None,
                set_general_crop=True,
            )
            counts['created_general_count'] += _ensure_general_crop(
                project, item.crop, target, import_generals=import_generals,
            )
        else:
            counts['moved_variety_count'] += _apply_general(
                project, item, decision, target, new_name, review_crop_ids, decided_apply_ids,
            )
        counts['applied_count'] += 1
    changed = counts['applied_count'] + counts['moved_variety_count'] + counts['kept_count']
    batch = current_revision_batch()
    return {
        'source': SPECIES_REVIEW_SOURCE,
        'batch_id': batch.pk if batch is not None else None,
        'created_count': counts['created_general_count'],
        'updated_count': changed,
        **counts,
    }


def apply_species_review(
    *,
    project: Project,
    user: Any,
    actor_label: str,
    request_id: UUID,
    decisions: Sequence[Mapping[str, Any]],
    language_code: str,
) -> dict[str, Any]:
    """Apply or keep the decided crops as one grouped, undoable history operation."""
    normalized = _normalized_decisions(decisions)
    with revision_actor(user):
        return execute_import_request(
            project,
            request_id=request_id,
            actor_id=user.pk,
            actor_label=actor_label,
            phase=None,
            request_fingerprint=_fingerprint(project.pk, normalized, language_code),
            context={'source': SPECIES_REVIEW_SOURCE},
            run=lambda: _run_decisions(project, normalized, language_code),
        )


# --- Automatic application -----------------------------------------------------


def _applies_automatically(
    view: _ProjectView, item: ReviewItem, target_id: int, group_has_general: bool,
) -> bool:
    """Whether applying ``target_id`` to ``item`` needs no decision of the project."""
    target = view.species.get(target_id)
    if target is None or target.status != CropSpecies.STATUS_PUBLISHED:
        return False
    crop = item.crop
    if _option_blocked_reason(view, crop, target_id) is not None:
        return False
    if not crop.variety_normalized or group_has_general:
        # The general crop moves along, so its varieties keep inheriting from it.
        return True
    general, source = _general_after(view, crop, target_id)
    if source == GENERAL_SOURCE_LIBRARY:
        # Would import a general crop: more than a species change, so the project decides.
        return False
    return not _changed_values(crop, target_id, view.general_index, general)


def automatic_decisions(project_id: int, change: CropSpeciesChange) -> list[dict[str, Any]]:
    """Apply decisions for the crop groups of the project that ``change`` moved as a whole.

    A group is every crop of the project on one crop species. It is applied
    only when each of its crops is linked to an entry the change moved to the
    same species, no other crop of the project sits on that species (it would
    start or stop inheriting from the group), none of them is blocked, no
    variety would need a general crop imported from the library and none would
    inherit different values; otherwise the whole group stays in the review,
    so the automatic path never tears a crop group apart or decides anything
    the review dialog would ask about. Crops keep their names.
    """
    items = [
        item for item in review_items(project_id)
        if item.kind == KIND_MOVED and item.change is not None and item.change.pk == change.pk
    ]
    if not items:
        return []
    view = _project_view(project_id, items)
    groups: dict[int, list[ReviewItem]] = defaultdict(list)
    for item in items:
        groups[item.crop.crop_species_id].append(item)
    decisions: list[dict[str, Any]] = []
    for species_id, group in groups.items():
        targets = {item.suggested_species_id for item in group}
        members = {crop.pk for crop in view.crops if crop.crop_species_id == species_id}
        if len(targets) != 1 or members != {item.crop.pk for item in group}:
            continue
        target_id = targets.pop()
        if any(crop.crop_species_id == target_id for crop in view.crops):
            # A crop already on the target would start or stop inheriting from the group.
            continue
        has_general = any(not item.crop.variety_normalized for item in group)
        if not all(_applies_automatically(view, item, target_id, has_general) for item in group):
            continue
        decisions.extend(
            {
                'crop_id': item.crop.pk,
                'action': ACTION_APPLY,
                'species_id': target_id,
                'expected_entry_species_id': item.entry.crop_species_id,
            }
            for item in group
        )
    return decisions


def change_review_pending(project_id: int, change_id: int) -> bool:
    """Whether any crop of the project still waits for a decision on ``change_id``."""
    return any(
        item.change is not None and item.change.pk == change_id
        for item in review_items(project_id)
    )


def entries_review_pending(project_id: int, entry_ids: Iterable[int]) -> bool:
    """Whether any crop of the project linked to ``entry_ids`` waits in the review."""
    ids = set(entry_ids)
    return any(item.entry.pk in ids for item in review_items(project_id))


def apply_species_change_automatically(
    project: Project, change: CropSpeciesChange,
) -> list[int]:
    """Apply a committed swap to the project's crops as one undoable history group.

    Runs the review's own apply path, attributed to nobody in the project and
    marked ``automatic``; returns the ids of the crops it moved (none when the
    project confirms library changes first or nothing qualifies). Raises
    :class:`SpeciesReviewConflict` or :class:`GeneralCropIdentityConflict` when
    the project changed meanwhile; the caller then leaves it to the review.
    """
    if project.confirm_crop_library_changes:
        return []
    lock_crop_project(project.pk)
    # Read the setting again under the lock: an admin may have turned it on meanwhile.
    if Project.objects.filter(pk=project.pk, confirm_crop_library_changes=True).exists():
        return []
    decisions = automatic_decisions(project.pk, change)
    if not decisions:
        return []
    normalized = _normalized_decisions(decisions)
    language_code = settings.LANGUAGE_CODE
    with system_revision_actor():
        execute_import_request(
            project,
            request_id=uuid4(),
            actor_id=None,
            actor_label='',
            phase=None,
            request_fingerprint=_fingerprint(project.pk, normalized, language_code),
            context={
                'source': SPECIES_REVIEW_SOURCE, 'automatic': True, 'change_id': change.pk,
            },
            run=lambda: _run_decisions(
                project, normalized, language_code, import_generals=False,
            ),
        )
    return [decision.crop_id for decision in normalized]
