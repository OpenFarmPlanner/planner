"""Crop species that a committed merge or swap retired from new choices (#2762).

Like an iNaturalist taxon swap or merge deactivating its input taxon, the
input crop species of a committed merge or swap is no longer offered for new
crops, new library entries, proposals, relinks or new species changes. A
merge into one of its own inputs keeps that input. A split keeps its input
active. Existing crops and library entries keep their reference and keep
showing it.

Nothing is stored for this: a species is retired while it is an input, and
not an output, of a committed merge or swap. Reverting that change (status
``reverted``) makes the species selectable again with no extra step, the same
way the successor pointer of a withdrawn entry is derived
(:mod:`farm.services.crop_species_change_pointers`).

Every helper costs a constant number of queries, however many species it is
asked about.
"""

from __future__ import annotations

from collections.abc import Iterable

from django.db.models import Exists, OuterRef

from crops.models import CropSpecies
from farm.models import Crop, CropSpeciesChange

RETIRING_CHANGE_TYPES = (CropSpeciesChange.TYPE_MERGE, CropSpeciesChange.TYPE_SWAP)

_InputLink = CropSpeciesChange.input_species.through
_OutputLink = CropSpeciesChange.output_species.through
_RETIRING_CHANGE = {
    'cropspecieschange__status': CropSpeciesChange.STATUS_COMMITTED,
    'cropspecieschange__change_type__in': RETIRING_CHANGE_TYPES,
}


def _retiring_input_links():
    """Input links of committed merges and swaps whose species is not also an output."""
    return (
        _InputLink.objects
        .filter(**_RETIRING_CHANGE)
        .exclude(Exists(_OutputLink.objects.filter(
            cropspecieschange_id=OuterRef('cropspecieschange_id'),
            cropspecies_id=OuterRef('cropspecies_id'),
        )))
    )


def retired_species_expression() -> Exists:
    """``Exists`` expression telling, per ``CropSpecies`` row, whether it is retired.

    Annotate or filter a species queryset with it to learn retirement in the
    same query.
    """
    return Exists(_retiring_input_links().filter(cropspecies_id=OuterRef('pk')))


def inputs_retired_by(
    change_type: str, input_ids: Iterable[int], output_ids: Iterable[int],
) -> set[int]:
    """The inputs a change of ``change_type`` retires once committed: none for a split."""
    if change_type not in RETIRING_CHANGE_TYPES:
        return set()
    return set(input_ids) - set(output_ids)


def retired_species_ids(species_ids: Iterable[int] | None = None) -> set[int]:
    """Ids of the retired species among ``species_ids`` (all of them when ``None``); one query."""
    links = _retiring_input_links()
    if species_ids is not None:
        wanted = {species_id for species_id in species_ids if species_id}
        if not wanted:
            return set()
        links = links.filter(cropspecies_id__in=wanted)
    return set(links.values_list('cropspecies_id', flat=True))


def is_retired_species(species_id: int | None) -> bool:
    """Whether a committed merge or swap retired this species; one query."""
    return bool(species_id) and bool(retired_species_ids([species_id]))


def _retiring_outputs() -> dict[int, tuple[int, ...]]:
    """``retired species id -> output ids`` of the newest committed merge or swap retiring it."""
    newest: dict[int, int] = {}
    for change_id, species_id in (
        _retiring_input_links()
        .order_by('-cropspecieschange__committed_at', '-cropspecieschange_id')
        .values_list('cropspecieschange_id', 'cropspecies_id')
    ):
        newest.setdefault(species_id, change_id)
    if not newest:
        return {}
    outputs: dict[int, list[int]] = {}
    for change_id, species_id in (
        _OutputLink.objects
        .filter(cropspecieschange_id__in=set(newest.values()))
        .values_list('cropspecieschange_id', 'cropspecies_id')
    ):
        outputs.setdefault(change_id, []).append(species_id)
    return {
        species_id: tuple(sorted(outputs.get(change_id, ())))
        for species_id, change_id in newest.items()
    }


def _chain_ends(species_id: int, retiring: dict[int, tuple[int, ...]]) -> list[int]:
    """The species ``species_id`` ends up as: itself unless retired, else its outputs' ends."""
    ends: list[int] = []
    seen: set[int] = set()
    pending = [species_id]
    while pending:
        current = pending.pop(0)
        if current in seen:
            continue
        seen.add(current)
        if current in retiring:
            pending.extend(retiring[current])
        else:
            ends.append(current)
    return ends


def selectable_successors(species_ids: Iterable[int]) -> dict[int, list[CropSpecies]]:
    """``species id -> the selectable species it stands for now``, following merge/swap chains.

    A species that is not retired stands for itself; a retired one for the
    outputs of the change that retired it, each followed further if it was
    retired in turn. Only published species are kept (translations
    prefetched), so a successor that was rejected or is still proposed is
    dropped and the list can be empty. Four queries however many species are
    asked about.
    """
    requested = [species_id for species_id in dict.fromkeys(species_ids) if species_id]
    if not requested:
        return {}
    retiring = _retiring_outputs()
    ends = {species_id: _chain_ends(species_id, retiring) for species_id in requested}
    candidates = {end for chain in ends.values() for end in chain}
    published = {
        species.pk: species
        for species in CropSpecies.objects
        .filter(pk__in=candidates, status=CropSpecies.STATUS_PUBLISHED)
        .prefetch_related('translations')
    }
    return {
        species_id: [published[end] for end in chain if end in published]
        for species_id, chain in ends.items()
    }


def selectable_successor(species: CropSpecies) -> CropSpecies | None:
    """The one selectable species a retired ``species`` was merged or swapped into, if any.

    A merge or swap has a single output, so a retirement chain ends in one
    species; ``None`` when that species is not published (any more).
    """
    successors = selectable_successors([species.pk]).get(species.pk) or []
    if len(successors) != 1 or successors[0].pk == species.pk:
        return None
    return successors[0]


def project_uses_species(project_id: int | None, species_id: int | None) -> bool:
    """Whether an active crop of the project already sits on this species (its crop group)."""
    if not project_id or not species_id:
        return False
    return Crop.objects.filter(project_id=project_id, crop_species_id=species_id).exists()


def retired_choice_allowed(
    species_id: int | None,
    *,
    current_species_id: int | None = None,
    project_id: int | None = None,
) -> bool:
    """Whether a write may set ``species_id`` although it may be retired.

    Keeping the species a record already has is always allowed (existing
    references stay), and so is joining a crop group the project already has
    on it, such as a new variety under an existing general crop. Anything
    else must not be a retired species.
    """
    if not species_id or species_id == current_species_id:
        return True
    if not is_retired_species(species_id):
        return True
    return project_uses_species(project_id, species_id)
