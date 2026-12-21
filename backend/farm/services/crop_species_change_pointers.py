"""Where a library entry withdrawn by a crop species change went (#2762).

A committed split, merge or swap can withdraw an input's general entry
(``CropSpeciesChangeEntry.ACTION_WITHDRAW``). The entry is kept, removed with
reason ``species_change``, and points to its successors like a Wikidata
redirect: "split into Kopfsalat and Römersalat". Nothing is stored for the
pointer itself. It is derived from the change row the commit already writes,
so a revert (change ``reverted``, entry published again) clears it with no
extra step, and an entry that was restored and later removed again (another
status timestamp than the one the commit left) no longer points anywhere.

Successors are the change's output species as they stand now: an output that
a later merge or swap retired is replaced by the species it went to, followed
along the chain (:mod:`farm.services.crop_species_retirement`), and only
selectable (published, not retired) species are named.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, MutableMapping
from typing import Any

from crops.models import CropSpecies
from farm.models import CropSpeciesChange, CropSpeciesChangeEntry, PublicCrop
from farm.services.crop_species_retirement import selectable_successors

# Key in ``CropSpeciesChangeEntry.before_state``: the status stamp the commit left behind.
APPLIED_STATUS_CHANGED_AT = 'applied_status_changed_at'
# Serializer context key holding the pointers resolved so far in one request.
POINTER_CONTEXT_KEY = '_species_change_pointers'


def is_species_change_removal(public_crop: PublicCrop | None) -> bool:
    """Whether ``public_crop`` was removed by a crop species change (no query)."""
    return bool(
        public_crop is not None
        and public_crop.status == PublicCrop.STATUS_REMOVED
        and public_crop.removal_reason == PublicCrop.REMOVAL_REASON_SPECIES_CHANGE
    )


def status_stamp(public_crop: PublicCrop) -> str | None:
    """The entry's status timestamp as the commit records it."""
    changed_at = public_crop.status_changed_at
    return changed_at.isoformat() if changed_at else None


def _withdrew_current_state(row: CropSpeciesChangeEntry, public_crop: PublicCrop) -> bool:
    """Whether the entry is still in the removed state this change's commit left."""
    state = row.before_state or {}
    if APPLIED_STATUS_CHANGED_AT not in state:
        return True
    return state[APPLIED_STATUS_CHANGED_AT] == status_stamp(public_crop)


def _withdrawing_rows(entry_ids: list[int]) -> dict[int, CropSpeciesChangeEntry]:
    """The newest committed change row that withdrew each entry, outputs prefetched."""
    rows = (
        CropSpeciesChangeEntry.objects
        .filter(
            public_crop_id__in=entry_ids,
            action=CropSpeciesChangeEntry.ACTION_WITHDRAW,
            change__status=CropSpeciesChange.STATUS_COMMITTED,
        )
        .select_related('change')
        .prefetch_related('change__output_species')
        .order_by('-change__committed_at', '-change_id')
    )
    latest: dict[int, CropSpeciesChangeEntry] = {}
    for row in rows:
        latest.setdefault(row.public_crop_id, row)
    return latest


def _published_general_entries(species_ids: set[int]) -> dict[int, int]:
    """``species_id -> id`` of the published general library entry of each species."""
    generals: dict[int, int] = {}
    rows = (
        PublicCrop.objects
        .filter(
            crop_species_id__in=list(species_ids),
            variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .order_by('-updated_at', '-id')
        .values_list('crop_species_id', 'id')
    )
    for species_id, entry_id in rows:
        generals.setdefault(species_id, entry_id)
    return generals


def _successor_species(
    row: CropSpeciesChangeEntry, successors_by_output: dict[int, list[CropSpecies]],
) -> list[CropSpecies]:
    """The selectable species the change's outputs stand for now, without duplicates."""
    found: dict[int, CropSpecies] = {}
    for output in row.change.output_species.all():
        for species in successors_by_output.get(output.pk, ()):
            found.setdefault(species.pk, species)
    return list(found.values())


def _pointer_payload(
    row: CropSpeciesChangeEntry,
    successor_species: list[CropSpecies],
    generals: dict[int, int],
    language_code: str | None,
) -> dict[str, Any]:
    change = row.change
    successors = [
        {
            'crop_species_id': species.pk,
            'display_name': species.localized_name(language_code)[0],
            'public_crop_id': generals.get(species.pk),
        }
        for species in successor_species
    ]
    successors.sort(key=lambda item: (item['display_name'].casefold(), item['crop_species_id']))
    return {
        'change_id': change.pk,
        'change_type': change.change_type,
        'committed_at': change.committed_at.isoformat() if change.committed_at else None,
        'successors': successors,
    }


def species_change_pointers(
    public_crops: Iterable[PublicCrop], *, language_code: str | None,
) -> dict[int, dict[str, Any]]:
    """``entry_id -> pointer`` for every given entry a committed species change withdrew.

    The pointer names the change (id, type, commit time) and the selectable
    species its outputs stand for now (an output a later merge or swap
    retired is followed to where it went), each with its published general
    library entry when one exists. An entry left with no selectable successor
    gets no pointer, since it could only say "replaced by nothing".
    Costs no query when none of the entries was removed by a species change,
    otherwise a constant number however many entries are passed.
    """
    removed = {
        public_crop.pk: public_crop
        for public_crop in public_crops
        if is_species_change_removal(public_crop)
    }
    if not removed:
        return {}
    rows = {
        entry_id: row
        for entry_id, row in _withdrawing_rows(list(removed)).items()
        if _withdrew_current_state(row, removed[entry_id]) and row.change.output_species.all()
    }
    if not rows:
        return {}
    successors_by_output = selectable_successors(
        species.pk for row in rows.values() for species in row.change.output_species.all()
    )
    successors = {
        entry_id: species
        for entry_id, row in rows.items()
        if (species := _successor_species(row, successors_by_output))
    }
    if not successors:
        return {}
    generals = _published_general_entries(
        {species.pk for species_list in successors.values() for species in species_list},
    )
    return {
        entry_id: _pointer_payload(rows[entry_id], species, generals, language_code)
        for entry_id, species in successors.items()
    }


def cached_species_change_pointer(
    context: MutableMapping[str, Any],
    public_crop: PublicCrop | None,
    *,
    batch: Callable[[], Iterable[PublicCrop | None]],
    language_code: str | None,
) -> dict[str, Any] | None:
    """The pointer of ``public_crop``, resolved once per serializer context.

    ``batch`` lists the entries of the whole page being serialized, so the
    first entry that needs a pointer resolves them all in one go and a list
    costs the same few queries however many rows it has.
    """
    if not is_species_change_removal(public_crop):
        return None
    cache: dict[int, dict[str, Any] | None] = context.setdefault(POINTER_CONTEXT_KEY, {})
    if public_crop.pk not in cache:
        pending = {public_crop.pk: public_crop}
        for candidate in batch():
            if is_species_change_removal(candidate) and candidate.pk not in cache:
                pending.setdefault(candidate.pk, candidate)
        found = species_change_pointers(pending.values(), language_code=language_code)
        for entry_id in pending:
            cache[entry_id] = found.get(entry_id)
    return cache[public_crop.pk]
