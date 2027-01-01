"""Accent-insensitive free-text search over the crop library (``docs/search.md``).

The stored ``*_normalized`` columns only casefold, and neither PostgreSQL nor
SQLite folds diacritics without an extension. The library holds a few thousand
entries at most, so the texts are read as plain values and folded in Python, as
the crop list search does. Nothing here is project-scoped.
"""

from __future__ import annotations

from collections import defaultdict

from django.db.models import QuerySet

from crops.models import CropSpecies, PlantFamilyTranslation
from farm.models import PublicCrop, PublicCropTradeName
from farm.utils import all_terms_found, normalize_search_text, search_query_terms


def matching_public_crop_ids(queryset: QuerySet[PublicCrop], query: str) -> list[int]:
    """Ids of the entries of ``queryset`` where every term of ``query`` occurs, accents aside.

    The searched texts are the crop name, variety and trade names, every name of
    the linked crop species in every language, its EPPO code and the plant
    family. The number of database queries does not grow with the entries.
    """
    terms = search_query_terms(query)
    if not terms:
        return []
    rows = list(
        queryset
        .order_by()
        .values_list('pk', 'name', 'variety', 'crop_species_id', 'crop_family_id')
    )
    species_texts = _species_texts({row[3] for row in rows if row[3]})
    family_texts = _family_texts({row[4] for row in rows if row[4]})
    trade_names = _trade_name_texts([row[0] for row in rows])
    return [
        pk
        for pk, name, variety, species_id, family_id in rows
        if all_terms_found(terms, [
            normalize_search_text(name),
            normalize_search_text(variety),
            normalize_search_text(family_id),
            *species_texts.get(species_id, ()),
            *family_texts.get(family_id, ()),
            *trade_names.get(pk, ()),
        ])
    ]


def _species_texts(species_ids: set[int]) -> dict[int, list[str]]:
    species_list = CropSpecies.objects.filter(pk__in=species_ids).prefetch_related('translations')
    return {
        species.pk: [
            normalize_search_text(name)
            for name in (*species.search_names(), species.eppo_code)
        ]
        for species in species_list
    }


def _family_texts(family_ids: set[str]) -> dict[str, list[str]]:
    texts: defaultdict[str, list[str]] = defaultdict(list)
    rows = PlantFamilyTranslation.objects.filter(family_id__in=family_ids)
    for family_id, name in rows.values_list('family_id', 'name'):
        texts[family_id].append(normalize_search_text(name))
    return texts


def _trade_name_texts(entry_ids: list[int]) -> dict[int, list[str]]:
    texts: defaultdict[int, list[str]] = defaultdict(list)
    rows = PublicCropTradeName.objects.filter(public_crop_id__in=entry_ids)
    for entry_id, name in rows.values_list('public_crop_id', 'name'):
        texts[entry_id].append(normalize_search_text(name))
    return texts
