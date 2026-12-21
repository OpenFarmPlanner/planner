"""Name similarity between crop species, shared by the proposal hints and the Latin-name check."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from farm.utils import normalize_text

from .models import CropSpecies

# Same prefix length the proposal hint query uses for substring matches.
_CONTAINMENT_PREFIX_LENGTH = 24


def bounded_levenshtein(left: str, right: str, max_distance: int) -> int:
    """Small typo-distance helper for proposal hints."""
    if abs(len(left) - len(right)) > max_distance:
        return max_distance + 1
    previous = list(range(len(right) + 1))
    for left_index, left_char in enumerate(left, start=1):
        current = [left_index]
        row_min = current[0]
        for right_index, right_char in enumerate(right, start=1):
            substitution_cost = 0 if left_char == right_char else 1
            value = min(
                previous[right_index] + 1,
                current[right_index - 1] + 1,
                previous[right_index - 1] + substitution_cost,
            )
            current.append(value)
            row_min = min(row_min, value)
        if row_min > max_distance:
            return max_distance + 1
        previous = current
    return previous[-1]


def species_search_terms(species: CropSpecies) -> set[str]:
    terms = {species.name_normalized}
    for translation in species.translations.all():
        terms.add(translation.common_name_normalized)
        terms.update(term for term in translation.search_text_normalized.splitlines() if term)
    return {term for term in terms if term}


def species_fuzzy_distance(left: str, right: str) -> int:
    max_distance = 1 if min(len(left), len(right)) < 8 else 2
    return bounded_levenshtein(left, right, max_distance)


def species_terms_are_similar(proposal_term: str, candidate_term: str) -> bool:
    """Whether a candidate's name probably denotes the same species as the proposal's.

    Mirrors the proposal hint: the candidate contains the proposal's name, or a
    typo-sized edit distance separates them. The check is directional on
    purpose, so "Snackgurke" is not similar to "Gurke" while "Gurke" is
    similar to "Einlegegurke".
    """
    if not proposal_term or not candidate_term:
        return False
    if proposal_term[:_CONTAINMENT_PREFIX_LENGTH] in candidate_term:
        return True
    return species_fuzzy_distance(proposal_term, candidate_term) <= (
        1 if min(len(proposal_term), len(candidate_term)) < 8 else 2
    )


def labeled_species_terms(
    name: str, translations: Iterable[Mapping[str, Any]],
) -> dict[str, str]:
    """Maps each normalized name, common name, synonym and regional name to its original text."""
    labels: dict[str, str] = {}

    def add(raw: Any) -> None:
        if not isinstance(raw, str):
            return
        normalized = normalize_text(raw)
        if normalized:
            labels.setdefault(normalized, ' '.join(raw.split()))

    add(name)
    for translation in translations:
        add(translation.get('common_name'))
        synonyms = translation.get('synonyms')
        for synonym in synonyms if isinstance(synonyms, list) else []:
            add(synonym)
        regional = translation.get('regional_names')
        for value in regional.values() if isinstance(regional, dict) else []:
            add(value)
    return labels


def stored_species_terms(species: CropSpecies) -> dict[str, str]:
    """:func:`labeled_species_terms` for a stored species (translations prefetched)."""
    return labeled_species_terms(
        species.name,
        (
            {
                'common_name': translation.common_name,
                'synonyms': translation.synonyms,
                'regional_names': translation.regional_names,
            }
            for translation in species.translations.all()
        ),
    )
