"""Advisory name hints for a new library variety within its canonical species (#2421).

The exact identity checks (normalized original name or trade name within the
same species, see ``public_crop_trade_names.py``) stay the only blocking rule.
This module only adds *hints* beyond them, and a hint is never proof of a
duplicate:

- ``spelling_variant``: the names differ only in case, accents, punctuation or
  spacing (``Black-Krim`` / ``Black Krim``), which the shallow original-name
  identity does not fold.
- ``composite_name``: one name is a slash- or parenthesis-separated composite
  that contains the other (``Nantaise 2`` / ``Nantaise 2/Milan``).
- ``similar_spelling``: a close spelling (a bounded edit distance).

Numbers and generation markers decide identity: names whose digit groups differ
(``Sungold F1`` / ``Sungold F2``, ``Nantaise 2`` / ``Nantaise 3``) are never
suggested. Only entries of the *same* species are compared and the work is
bounded: one scan of at most ``SCAN_LIMIT`` entries (and trade names) of the
species, at most ``NAME_SUGGESTION_LIMIT`` hints returned.

A second advisory compares the variety with the canonical species names,
translations, synonyms and regional names (``type_name_match``). A variety may
legitimately carry the crop type's name, so that is only flagged.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from crops.models import CropSpecies
from farm.models import PublicCrop, PublicCropTradeName
from farm.services.public_crop_trade_names import variety_identity_query
from farm.utils import normalize_search_text

NAME_SUGGESTION_LIMIT = 5
SCAN_LIMIT = 5000

SUGGESTION_SPELLING_VARIANT = 'spelling_variant'
SUGGESTION_COMPOSITE_NAME = 'composite_name'
SUGGESTION_SIMILAR_SPELLING = 'similar_spelling'
_KIND_RANK = {
    SUGGESTION_SPELLING_VARIANT: 0,
    SUGGESTION_COMPOSITE_NAME: 1,
    SUGGESTION_SIMILAR_SPELLING: 2,
}

TYPE_NAME_SOURCE_NAME = 'name'
TYPE_NAME_SOURCE_TRANSLATION = 'translation'
TYPE_NAME_SOURCE_SYNONYM = 'synonym'
TYPE_NAME_SOURCE_REGIONAL = 'regional_name'

_PUNCTUATION = re.compile(r'[\W_]+')
_COMPOSITE_SPLIT = re.compile(r'\s*[/|;]\s*|\s+\+\s+|\s*[()]\s*')
_DIGIT_GROUPS = re.compile(r'\d+')
_MIN_SIMILAR_LENGTH = 5
_LONG_NAME_LENGTH = 10


@dataclass(frozen=True)
class NameSuggestion:
    id: int
    name: str
    variety: str
    version: int
    kind: str
    # The name that matched: the entry's original variety, or one of its trade
    # names (then ``matched_trade_name`` carries the language).
    matched_name: str
    matched_trade_name: dict[str, str] | None = None


@dataclass(frozen=True)
class TypeNameMatch:
    name: str
    source: str
    language_code: str = ''

    def as_dict(self) -> dict[str, str]:
        return {'name': self.name, 'source': self.source, 'language_code': self.language_code}


def _compact(value: str | None) -> str:
    return _PUNCTUATION.sub('', normalize_search_text(value))


def _parts(value: str | None) -> set[str]:
    folded = normalize_search_text(value)
    return {part for part in (_compact(piece) for piece in _COMPOSITE_SPLIT.split(folded)) if part}


def _edit_distance(left: str, right: str, limit: int) -> int:
    """Optimal string alignment distance, or ``limit + 1`` once it exceeds ``limit``."""
    if abs(len(left) - len(right)) > limit:
        return limit + 1
    previous2: list[int] = []
    previous = list(range(len(right) + 1))
    for i, left_char in enumerate(left, start=1):
        current = [i]
        for j, right_char in enumerate(right, start=1):
            cost = 0 if left_char == right_char else 1
            value = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
            if i > 1 and j > 1 and left_char == right[j - 2] and left[i - 2] == right_char:
                value = min(value, previous2[j - 2] + 1)
            current.append(value)
        if min(current) > limit:
            return limit + 1
        previous2, previous = previous, current
    return previous[-1]


def classify_name_pair(name: str, other: str) -> str | None:
    """How ``other`` relates to ``name`` as a duplicate hint, or ``None`` when it does not."""
    compact, other_compact = _compact(name), _compact(other)
    if not compact or not other_compact:
        return None
    if compact == other_compact:
        return SUGGESTION_SPELLING_VARIANT
    parts, other_parts = _parts(name), _parts(other)
    if (len(other_parts) > 1 and compact in other_parts) or (
        len(parts) > 1 and other_compact in parts
    ):
        return SUGGESTION_COMPOSITE_NAME
    if _DIGIT_GROUPS.findall(compact) != _DIGIT_GROUPS.findall(other_compact):
        return None
    shortest = min(len(compact), len(other_compact))
    if shortest < _MIN_SIMILAR_LENGTH:
        return None
    limit = 2 if shortest >= _LONG_NAME_LENGTH else 1
    if _edit_distance(compact, other_compact, limit) <= limit:
        return SUGGESTION_SIMILAR_SPELLING
    return None


def exact_identity_ids(crop_species_id: int, variety: str) -> set[int]:
    """Published entries of the species the exact identity check already claims."""
    return set(
        PublicCrop.objects
        .filter(
            variety_identity_query(variety),
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species_id=crop_species_id,
        )
        .values_list('pk', flat=True),
    )


def _best_suggestions(
    variety: str,
    entries: Iterable[tuple[int, str, str, int]],
    trade_names: Iterable[tuple[int, str, str]],
    limit: int,
) -> list[NameSuggestion]:
    by_id: dict[int, tuple[str, str, int]] = {}
    ranked: dict[int, NameSuggestion] = {}

    def offer(entry_id: int, kind: str, matched: str, trade: dict[str, str] | None) -> None:
        name, entry_variety, version = by_id[entry_id]
        current = ranked.get(entry_id)
        if current is not None and _KIND_RANK[current.kind] <= _KIND_RANK[kind]:
            return
        ranked[entry_id] = NameSuggestion(
            id=entry_id, name=name, variety=entry_variety, version=version, kind=kind,
            matched_name=matched, matched_trade_name=trade,
        )

    for entry_id, name, entry_variety, version in entries:
        by_id[entry_id] = (name, entry_variety, version)
        kind = classify_name_pair(variety, entry_variety)
        if kind:
            offer(entry_id, kind, entry_variety, None)
    for entry_id, language_code, trade_name in trade_names:
        if entry_id not in by_id:
            continue
        kind = classify_name_pair(variety, trade_name)
        if kind:
            offer(entry_id, kind, trade_name, {'language_code': language_code, 'name': trade_name})
    ordered = sorted(ranked.values(), key=lambda item: (_KIND_RANK[item.kind], item.id))
    return ordered[:limit]


def find_name_suggestions(
    *,
    crop_species: CropSpecies | None,
    variety: str,
    exclude_ids: Iterable[int] = (),
    limit: int = NAME_SUGGESTION_LIMIT,
) -> list[NameSuggestion]:
    """Published entries of ``crop_species`` whose name resembles ``variety``.

    Two bounded queries at most, whatever the number of varieties. Entries in
    ``exclude_ids`` (the exact identity matches and the caller's own entry) are
    never suggested.
    """
    if crop_species is None or not (variety or '').strip():
        return []
    excluded = set(exclude_ids) | exact_identity_ids(crop_species.pk, variety)
    entries = list(
        PublicCrop.objects
        .filter(status=PublicCrop.STATUS_PUBLISHED, crop_species_id=crop_species.pk)
        .exclude(variety_normalized='')
        .exclude(pk__in=excluded)
        .order_by('id')
        .values_list('id', 'name', 'variety', 'version')[:SCAN_LIMIT],
    )
    if not entries:
        return []
    trade_names = list(
        PublicCropTradeName.objects
        .filter(public_crop_id__in=[entry[0] for entry in entries[:SCAN_LIMIT]])
        .order_by('id')
        .values_list('public_crop_id', 'language_code', 'name')[:SCAN_LIMIT],
    )
    return _best_suggestions(variety, entries, trade_names, limit)


def _species_names(crop_species: CropSpecies) -> Iterable[tuple[str, str, str]]:
    """Every canonical name of the species as ``(name, source, language_code)``."""
    yield crop_species.name, TYPE_NAME_SOURCE_NAME, ''
    # ``.all()`` reuses a prefetch, so a batch of reviews loads the translations once.
    for translation in crop_species.translations.all():
        language_code, common_name = translation.language_code, translation.common_name
        synonyms, regional_names = translation.synonyms, translation.regional_names
        yield common_name, TYPE_NAME_SOURCE_TRANSLATION, language_code
        for synonym in synonyms or []:
            yield str(synonym), TYPE_NAME_SOURCE_SYNONYM, language_code
        for regional in (regional_names or {}).values():
            yield str(regional), TYPE_NAME_SOURCE_REGIONAL, language_code


def find_type_name_match(
    *, crop_species: CropSpecies | None, variety: str,
) -> TypeNameMatch | None:
    """The canonical species name, translation, synonym or regional name ``variety`` equals.

    Compared in the search-folded, punctuation-free form, never fuzzy: a variety
    may legitimately be named like its crop type, so this only flags it.
    """
    compact = _compact(variety)
    if crop_species is None or not compact:
        return None
    for name, source, language_code in _species_names(crop_species):
        if _compact(name) == compact:
            return TypeNameMatch(name=name, source=source, language_code=language_code)
    return None


def serialize_name_suggestion(
    item: NameSuggestion,
    *,
    display_name: str | None = None,
) -> dict[str, Any]:
    return {
        'id': item.id,
        'name': item.name,
        'display_name': (display_name or '').strip() or item.name,
        'variety': item.variety,
        'version': item.version,
        'kind': item.kind,
        'matched_name': item.matched_name,
        'matched_trade_name': item.matched_trade_name,
    }
