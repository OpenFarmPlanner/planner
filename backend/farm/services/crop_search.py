"""Free-text search over a project's crops, following ``docs/search.md`` (#2747).

The stored ``name_normalized`` columns only casefold, so a database lookup would
not fold diacritics ("rube" finding "Rübe") as the page search does. A project
holds a few hundred crops at most, so the candidates are matched in Python with
``normalize_search_text``, the same folding the frontend applies.
"""

from __future__ import annotations

from django.db.models import QuerySet

from farm.models import Crop
from farm.utils import normalize_search_text


def _search_texts(crop: Crop) -> list[str]:
    """The texts a term may occur in: the "Kultur (Sorte)" label and every species name."""
    label = f'{crop.name} ({crop.variety})' if crop.variety else crop.name
    texts = [label]
    if crop.crop_species_id:
        texts.extend(crop.crop_species.search_names())
    return [normalize_search_text(text) for text in texts]


def _matches(crop: Crop, terms: list[str]) -> bool:
    texts = _search_texts(crop)
    return all(any(term in text for text in texts) for term in terms)


def matching_crop_ids(queryset: QuerySet[Crop], query: str) -> list[int]:
    """Ids of the crops of ``queryset`` where every whitespace-separated term of ``query`` occurs.

    A term may sit anywhere inside a text. The searched texts are the crop name and
    variety plus every name of the linked crop species in every language
    (canonical, scientific, translations, synonyms, regional names).
    """
    terms = list(dict.fromkeys(normalize_search_text(query).split()))
    candidates = (
        queryset
        .order_by()
        .select_related(None)
        .prefetch_related(None)
        .only('id', 'name', 'variety', 'crop_species_id')
        .prefetch_related('crop_species__translations')
    )
    return [crop.pk for crop in candidates if _matches(crop, terms)]
