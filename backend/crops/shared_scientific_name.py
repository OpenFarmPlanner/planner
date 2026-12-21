"""Review of a Latin name that other published crop species already carry.

A shared Latin name is the normal case (cabbage, kale and kohlrabi are all
*Brassica oleracea*), so it is reported as information. Only a real duplicate
signal asks the moderator for a confirmation: a common name, synonym or
regional name of the species that is similar to one of a sharing species.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .models import CropSpecies
from .species_groups import SpeciesGroupIndex
from .species_similarity import (
    species_terms_are_similar,
    stored_species_terms,
)

SHARING_SPECIES_LIMIT = 10


@dataclass
class DuplicateSignal:
    """One sharing species whose name resembles a name of the reviewed species."""

    species: CropSpecies
    own_term: str
    matching_term: str


@dataclass
class SharedScientificNameReview:
    species: list[CropSpecies] = field(default_factory=list)
    species_total: int = 0
    group: CropSpecies | None = None
    signals: list[DuplicateSignal] = field(default_factory=list)


def review_shared_scientific_name(
    species: CropSpecies,
    scientific_name: str,
    own_terms: dict[str, str],
    group_index: SpeciesGroupIndex,
) -> SharedScientificNameReview:
    """Finds the published species sharing ``scientific_name`` and any duplicate signal.

    ``own_terms`` maps the normalized names of ``species`` (as they will be
    stored) to their original text.
    """
    name = (scientific_name or '').strip()
    if not name:
        return SharedScientificNameReview()
    candidates = list(
        CropSpecies.objects
        .filter(status=CropSpecies.STATUS_PUBLISHED, scientific_name__iexact=name)
        .exclude(pk=species.pk)
        .prefetch_related('translations')
        .order_by('name'),
    )
    if not candidates:
        return SharedScientificNameReview()
    group = group_index.group_for_scientific_name(name)
    if group is not None and group.pk == species.pk:
        group = None
    review = SharedScientificNameReview(
        species=candidates[:SHARING_SPECIES_LIMIT],
        species_total=len(candidates),
        group=group,
    )
    for candidate in candidates:
        signal = _find_signal(candidate, own_terms)
        if signal is not None:
            review.signals.append(signal)
    return review


def _find_signal(candidate: CropSpecies, own_terms: dict[str, str]) -> DuplicateSignal | None:
    candidate_terms = stored_species_terms(candidate)
    for own_normalized, own_label in own_terms.items():
        for candidate_normalized, candidate_label in candidate_terms.items():
            if species_terms_are_similar(own_normalized, candidate_normalized):
                return DuplicateSignal(candidate, own_label, candidate_label)
    return None


def serialize_shared_scientific_name_review(
    review: SharedScientificNameReview,
    language: str,
    region: str = '',
) -> dict[str, Any]:
    """API shape shared by the preview endpoint and the 409 error payloads."""
    return {
        'species': [
            {
                'id': other.pk,
                'name': other.name,
                'display_name': other.localized_name(language, region)[0],
            }
            for other in review.species
        ],
        'species_total': review.species_total,
        'species_group': (
            {
                'id': review.group.pk,
                'name': review.group.name,
                'display_name': review.group.localized_name(language, region)[0],
            }
            if review.group is not None
            else None
        ),
        'duplicate_signals': [
            {
                'species_id': signal.species.pk,
                'species_name': signal.species.name,
                'species_display_name': signal.species.localized_name(language, region)[0],
                'own_name': signal.own_term,
                'matching_name': signal.matching_term,
            }
            for signal in review.signals
        ],
    }
