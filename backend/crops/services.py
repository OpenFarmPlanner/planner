"""
Crop Library service layer — the single place `crops.views` (and, in the
future, any other consumer) reads published crop data from.

This module must never import anything project-scoped (`Project`,
`PlantingPlan`, `Bed`, ...) or anything from farm's domain view/serializer packages
— see docs/crop-library-architecture.md for the dependency rule this
enforces ("the crop library knows nothing about projects; farm planning
uses the crop library, never the other way round").

Publishing a project's `Crop` into the library, and importing a
published crop back into a project, are intentionally NOT in this module:
those are bridge operations that need `Crop`/`Project`, and stay in
`farm.services.public_crops` until a future step decides how that
bridge should work once the crop library is a genuinely separate service
(e.g. an HTTP call instead of a direct ORM write). See the architecture
doc's "deliberately deferred" section.
"""
from __future__ import annotations

import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal

from django.db import connection, transaction
from django.db.models import (
    Case,
    Exists,
    F,
    FloatField,
    Func,
    IntegerField,
    OuterRef,
    Q,
    QuerySet,
    Subquery,
    Value,
    When,
)
from django.db.models.functions import Coalesce, Greatest
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from config.languages import explicit_ui_language
from farm.models import PublicCrop
from farm.services.public_crop_search import matching_public_crop_ids
from farm.services.public_crop_trade_names import variety_identity_query, variety_search_query
from farm.utils import normalize_search_text, normalize_text

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractBaseUser

    from .models import CropSpecies, PublicLibraryModeratorRequest

# How long the moderation page offers Undo for a single rejection (contribution
# or crop species proposal), sent as ``window_seconds`` (#2380, #3400).
REJECTION_UNDO_WINDOW_SECONDS = 12
# How long the server accepts that Undo and holds the notifications. Longer than
# offered, because the page starts counting when the response arrives and a
# last-moment click still has to travel back (#3475).
REJECTION_UNDO_ACCEPTED_SECONDS = REJECTION_UNDO_WINDOW_SECONDS + 5

SEARCH_ALIASES = {
    'paradeis': 'tomate',
    'paradeiser': 'tomate',
    'paradeisern': 'tomate',
    'paradeisers': 'tomate',
}

DISCOURAGED_PUBLIC_SPECIES_NORMALIZED_NAMES = {'bohne', 'bean'}

# Ranked search over official crop species — used by the "Offizielle
# Kulturart" field of the publishing wizard, and by the moderation page's
# synonym-alias search. See docs/crop-library-architecture.md.
SPECIES_SEARCH_RESULT_LIMIT = 20
# Longer queries are truncated: similarity scoring cost grows with query length.
MAX_SPECIES_SEARCH_QUERY_LENGTH = 100
# Results ranked purely on similarity (no exact/prefix hit) below this score
# are dropped as irrelevant noise rather than shown as weak suggestions. Kept
# fairly strict: a genuine typo of a longer name ("Fleichtomate" for
# "Fleischtomate") still scores well above it, while short queries stay
# gated by `MIN_SPECIES_SEARCH_FUZZY_QUERY_LENGTH` below instead of a lower
# threshold, since a 3-4 letter query can coincidentally resemble many
# unrelated names.
MIN_SPECIES_SEARCH_SIMILARITY = 0.5
# Below this normalized query length, only exact/prefix (alias-aware
# substring) matches are offered — pure similarity ranking is too noisy on
# a handful of characters (e.g. "tom" resembling "Topinambur").
MIN_SPECIES_SEARCH_FUZZY_QUERY_LENGTH = 4
SPECIES_SEARCH_RANK_EXACT = 2
SPECIES_SEARCH_RANK_PREFIX = 1

SpeciesMatchSource = Literal['name', 'synonym', 'botanical', 'eppo', 'fuzzy']
# Default result order of `search_crop_species`. Exact identities take priority
# if the result limit would otherwise hide one.
SPECIES_MATCH_SOURCE_ORDER: tuple[SpeciesMatchSource, ...] = (
    'name', 'synonym', 'botanical', 'eppo', 'fuzzy',
)


def build_crop_search_terms(value: str) -> set[str]:
    """Return normalized search variants for user-facing crop lookup."""
    normalized = normalize_text(value)
    if not normalized:
        return set()

    terms = {normalized}
    for token in normalized.split():
        terms.add(token)
        alias = SEARCH_ALIASES.get(token)
        if alias:
            terms.add(alias)
        # Naive plural stripping: German "-e" + "-n" plurals (Tomate ->
        # Tomaten) and English/German "-s" plurals both drop exactly one
        # trailing letter, so every matched suffix strips 1 char, not
        # len(suffix) - stripping "-en" as 2 chars would turn "Tomaten" into
        # the invalid "Tomat" instead of "Tomate". Guarded to a minimum
        # length so the truncated term stays specific enough for `icontains`.
        if any(token.endswith(suffix) for suffix in ('en', 'n', 's')) and len(token) > 4:
            terms.add(token[:-1])

    alias = SEARCH_ALIASES.get(normalized)
    if alias:
        terms.add(alias)
    return {term for term in terms if term}


def build_public_crop_search_query(value: str, *, include_variety: bool = True) -> Q:
    """Build a search query spanning crop names, species names, EPPO codes, and translations.

    The variety part covers the original name and every trade name in every
    language, so ``Poire jaune`` finds ``Gelbe Birne`` from any UI language.
    """
    query = Q()
    stripped_value = value.strip()
    if stripped_value and include_variety:
        query |= (
            variety_search_query(stripped_value)
            | Q(crop_family__botanical_name__icontains=stripped_value)
            | Q(crop_family__translations__name__icontains=stripped_value)
        )
    folded_query = normalize_search_text(value)
    if folded_query:
        query |= Q(crop_species__eppo_code__icontains=folded_query)
        for token in dict.fromkeys(folded_query.split()):
            query |= Q(crop_species__eppo_code__iexact=token)
    for term in build_crop_search_terms(value):
        query |= (
            Q(name_normalized__icontains=term)
            | Q(crop_species__name_normalized__icontains=term)
            | Q(crop_species__scientific_name__icontains=stripped_value)
            | Q(crop_species__translations__common_name_normalized__icontains=term)
            | Q(crop_species__translations__search_text_normalized__icontains=term)
        )
    return query


def filter_public_crops_by_search(
    queryset: QuerySet[PublicCrop], value: str, *, candidates: QuerySet[PublicCrop],
) -> QuerySet[PublicCrop]:
    """The ``q`` search over ``queryset``: the column lookup plus the accent-folded match.

    ``candidates`` are the entries the folded match looks at: the same rows as
    ``queryset``, without its annotations.
    """
    return queryset.filter(
        build_public_crop_search_query(value)
        | Q(pk__in=matching_public_crop_ids(candidates, value)),
    ).distinct()


def build_exact_species_identity_query(normalized_name: str) -> Q:
    """Exact species identity match across canonical names, translations, and aliases."""
    return (
        Q(name_normalized=normalized_name)
        | Q(translations__common_name_normalized=normalized_name)
        | Q(translations__search_text_normalized__icontains=f'\n{normalized_name}\n')
    )


@dataclass(frozen=True)
class SpeciesTranslationConflict:
    """An added or changed translation whose common name matches another published species."""

    language_code: str
    common_name: str
    species: CropSpecies


def find_duplicate_species_translations(
    species: CropSpecies,
    translations: list[dict[str, Any]],
) -> list[SpeciesTranslationConflict]:
    """Return same-language common-name conflicts against other published species.

    Same spelling in a different language is allowed. Unchanged stored names on
    ``species`` are skipped so existing data never blocks an unrelated save.
    """
    from .models import CropSpecies, CropSpeciesTranslation

    existing_by_language = {
        translation.language_code: translation.common_name_normalized
        for translation in species.translations.all()
    }
    candidates: list[tuple[str, str, str]] = []
    for entry in translations:
        language_code = entry.get('language_code') or ''
        common_name = ' '.join((entry.get('common_name') or '').split())
        normalized = normalize_text(common_name) or ''
        if not language_code or not normalized:
            continue
        if existing_by_language.get(language_code) == normalized:
            continue
        candidates.append((language_code, common_name, normalized))
    if not candidates:
        return []

    match_query = Q()
    for language_code, _common_name, normalized in candidates:
        match_query |= Q(language_code=language_code, common_name_normalized=normalized)

    matched_rows = (
        CropSpeciesTranslation.objects
        .filter(species__status=CropSpecies.STATUS_PUBLISHED)
        .exclude(species_id=species.pk)
        .filter(match_query)
        .select_related('species')
        .prefetch_related('species__translations')
        .order_by('species_id')
    )
    by_key: dict[tuple[str, str], CropSpecies] = {}
    for row in matched_rows:
        by_key.setdefault((row.language_code, row.common_name_normalized), row.species)

    conflicts: list[SpeciesTranslationConflict] = []
    for language_code, common_name, normalized in candidates:
        other = by_key.get((language_code, normalized))
        if other is not None:
            conflicts.append(
                SpeciesTranslationConflict(
                    language_code=language_code,
                    common_name=common_name,
                    species=other,
                ),
            )
    return conflicts


class _WordSimilarity(Func):
    """PostgreSQL ``word_similarity()`` (from the ``pg_trgm`` extension).

    Unlike plain trigram ``similarity()``, this scores a short query against
    the best-matching *substring* of a longer text — exactly what's needed
    here since a species' ``search_text_normalized`` concatenates several
    names (common name, synonyms, regional names) into one field. Requires
    the ``pg_trgm`` extension (enabled by migration ``0017``); the matching
    GIN indexes on ``name_normalized`` / ``search_text_normalized`` make it
    fast but are not required for correctness.
    """

    function = 'word_similarity'
    arity = 2
    output_field = FloatField()


def _score_crop_species(value: str, queryset: QuerySet[CropSpecies]) -> list[tuple[CropSpecies, int, float]]:
    """Rank ``queryset`` against ``value`` by name/translation/synonym/EPPO match.

    Returns unsorted ``(species, rank, similarity)`` triples, ``rank`` being
    `SPECIES_SEARCH_RANK_EXACT` / `_PREFIX` / 0 (fuzzy-only). "Prefix" here
    also covers the existing alias/plural-aware substring match (regional
    names, "beans" -> "bean", "Paradeiser" -> "Tomate", ...) via
    `build_crop_search_terms` — unchanged from the previous plain-icontains
    search, so a real alias hit always outranks a merely similar-looking
    name. `search_crop_species` applies the minimum-similarity cutoff for
    the rank-0 rows.
    """
    normalized = normalize_text(value) or ''
    if not normalized:
        return []
    folded = normalize_search_text(value)
    search_terms = build_crop_search_terms(value)
    base = queryset.prefetch_related('translations')
    if connection.vendor == 'postgresql':
        return _score_crop_species_postgres(base, normalized, folded, search_terms)
    return _score_crop_species_fallback(base, normalized, folded, search_terms)


def _score_crop_species_postgres(
    base: QuerySet[CropSpecies], normalized: str, folded: str, search_terms: set[str],
) -> list[tuple[CropSpecies, int, float]]:
    from .models import CropSpeciesTranslation

    translation_similarity = Subquery(
        CropSpeciesTranslation.objects
        .filter(species=OuterRef('pk'))
        .annotate(sim=_WordSimilarity(Value(normalized), F('search_text_normalized')))
        .order_by('-sim')
        .values('sim')[:1],
        output_field=FloatField(),
    )
    # `Exists()` correlated subqueries, not a join on `translations__…` —
    # joining here would multiply a species row per translation, and
    # `.distinct()` cannot safely dedupe rows that carry a differing `rank`
    # annotation depending on which joined translation happened to match.
    translation_exact = Exists(
        CropSpeciesTranslation.objects.filter(
            species=OuterRef('pk'), search_text_normalized__icontains=f'\n{normalized}\n',
        ),
    )
    exact_query = Q(name_normalized=normalized) | Q(has_translation_exact=True)
    substring_query = Q(name_normalized__icontains=normalized) | Q(scientific_name__icontains=normalized)
    if folded:
        exact_query |= ~Q(eppo_code='') & Q(eppo_code__iexact=folded)
        substring_query |= ~Q(eppo_code='') & Q(eppo_code__icontains=folded)
    translation_substring_query = Q(search_text_normalized__icontains=normalized)
    for term in search_terms:
        substring_query |= Q(name_normalized__icontains=term)
        translation_substring_query |= Q(search_text_normalized__icontains=term)
    translation_substring = Exists(
        CropSpeciesTranslation.objects.filter(Q(species=OuterRef('pk')) & translation_substring_query),
    )
    annotated = base.annotate(
        name_similarity=_WordSimilarity(Value(normalized), F('name_normalized')),
        translation_similarity=Coalesce(translation_similarity, Value(0.0)),
        has_translation_exact=translation_exact,
        has_translation_substring=translation_substring,
    ).annotate(
        similarity=Greatest('name_similarity', 'translation_similarity'),
        rank=Case(
            When(exact_query, then=Value(SPECIES_SEARCH_RANK_EXACT)),
            When(
                substring_query | Q(has_translation_substring=True),
                then=Value(SPECIES_SEARCH_RANK_PREFIX),
            ),
            default=Value(0),
            output_field=IntegerField(),
        ),
    )
    return [(species, species.rank, float(species.similarity)) for species in annotated]


def _score_crop_species_fallback(
    base: QuerySet[CropSpecies], normalized: str, folded: str, search_terms: set[str],
) -> list[tuple[CropSpecies, int, float]]:
    """Functionally equivalent scoring for backends without ``pg_trgm`` (SQLite in tests/dev).

    Same rank/similarity contract as the PostgreSQL path, computed in Python
    with :func:`difflib.SequenceMatcher` per candidate name instead of
    `word_similarity()`. The species list this runs over is bounded (the
    official species catalogue), so scoring it in Python per request is
    cheap enough that this never needs its own index.
    """
    from difflib import SequenceMatcher

    scored: list[tuple[CropSpecies, int, float]] = []
    for species in base:
        terms = [species.name_normalized]
        for translation in species.translations.all():
            terms.extend(term for term in translation.search_text_normalized.split('\n') if term)
        if not terms:
            continue
        eppo_folded = normalize_search_text(species.eppo_code)
        exact = any(term == normalized for term in terms) or (
            bool(eppo_folded) and bool(folded) and eppo_folded == folded
        )
        substring = not exact and (
            any(
                needle in term
                for term in terms
                for needle in (normalized, *search_terms)
            )
            or normalized in (species.scientific_name or '').lower()
            or (bool(eppo_folded) and bool(folded) and folded in eppo_folded)
        )
        similarity = max(SequenceMatcher(None, normalized, term).ratio() for term in terms)
        rank = SPECIES_SEARCH_RANK_EXACT if exact else SPECIES_SEARCH_RANK_PREFIX if substring else 0
        scored.append((species, rank, similarity))
    return scored


@dataclass(frozen=True)
class CropSpeciesSearchHit:
    """One ranked species search result plus why it matched the query.

    ``match_source`` is ``name`` (the displayed official name),
    ``synonym`` (any other name of the species: synonym, regional name,
    another language's common name or the canonical name when it is not
    the displayed one — ``matched_synonym`` names it), ``botanical`` (the
    scientific name), ``eppo`` (the EPPO code) or ``fuzzy`` (similarity only).
    """

    species: CropSpecies
    match_source: SpeciesMatchSource
    matched_synonym: str = ''


def official_species_name(
    species: CropSpecies, language_code: str | None, region: str | None = None,
) -> str:
    """The name a search result is listed under in ``language_code``.

    The plain common name in that language — not a regional override, so a
    result reads the same for every region — falling back to
    ``localized_name`` when the species has no such translation. Mirrors the
    frontend's ``getCropSpeciesResultLabel``.
    """
    base_language = (language_code or '').split('-')[0].lower()
    for translation in species.translations.all():
        if translation.language_code == base_language and translation.common_name:
            return translation.common_name
    return species.localized_name(language_code, region)[0]


def _classify_species_match(
    species: CropSpecies,
    normalized: str,
    folded: str,
    search_terms: set[str],
    official_name: str,
) -> tuple[SpeciesMatchSource, str, bool]:
    """``(source, matched_synonym, exact)`` for a species that had a substring hit.

    The literal query is checked before its alias/plural/token variants, so
    "Paradeiser" reports the synonym the user typed rather than the
    "Tomate" it also expands to.
    """
    official_key = normalize_text(official_name) or ''
    scientific_key = normalize_text(species.scientific_name) or ''
    eppo_key = normalize_search_text(species.eppo_code)
    synonyms = [
        (name, key)
        for name in species.search_names()
        if (key := normalize_text(name) or '') and key not in {official_key, scientific_key}
    ]
    if official_key == normalized:
        return 'name', '', True
    exact_synonym = next((name for name, key in synonyms if key == normalized), None)
    if exact_synonym is not None:
        return 'synonym', exact_synonym, True
    if eppo_key and folded and eppo_key == folded:
        return 'eppo', '', True
    for needles in ((normalized,), tuple(search_terms)):
        if any(needle in official_key for needle in needles):
            return 'name', '', False
        matched = next(
            (name for name, key in synonyms if any(needle in key for needle in needles)), None,
        )
        if matched is not None:
            return 'synonym', matched, False
    if scientific_key and normalized in scientific_key:
        return 'botanical', '', scientific_key == normalized
    if eppo_key and folded and folded in eppo_key:
        return 'eppo', '', False
    return 'fuzzy', '', False


def search_crop_species(
    value: str,
    *,
    queryset: QuerySet[CropSpecies] | None = None,
    limit: int = SPECIES_SEARCH_RESULT_LIMIT,
    language_code: str | None = None,
    region: str | None = None,
) -> list[CropSpeciesSearchHit]:
    """Typo-tolerant search over official species names, synonyms, EPPO codes, and translations.

    Results are grouped by match source (see `SPECIES_MATCH_SOURCE_ORDER`):
    hits on the official name in ``language_code`` first, then synonym hits,
    then scientific-name hits, then EPPO-code hits, then similarity-only hits;
    within a group exact matches lead, then higher similarity. When this order
    would cut off an exact name, synonym, or EPPO code, keep exact identities
    before partial matches.
    Results with neither a
    substring hit nor at least `MIN_SPECIES_SEARCH_SIMILARITY` are dropped as
    irrelevant. Backs the publishing wizard's "Offizielle Kulturart" field
    and the moderation page's synonym-alias search (both via
    `CropSpeciesViewSet.list`'s ``q`` param).
    """
    from .models import CropSpecies

    base = queryset if queryset is not None else CropSpecies.objects.filter(status=CropSpecies.STATUS_PUBLISHED)
    scored = _score_crop_species(value, base)
    normalized = normalize_text(value) or ''
    folded = normalize_search_text(value)
    search_terms = build_crop_search_terms(value)
    fuzzy_allowed = len(normalized) >= MIN_SPECIES_SEARCH_FUZZY_QUERY_LENGTH
    ranked: list[tuple[tuple[int, int, float, str], bool, CropSpeciesSearchHit]] = []
    for species, rank, similarity in scored:
        if rank > 0:
            official_name = official_species_name(species, language_code, region)
            source, synonym, exact = _classify_species_match(
                species, normalized, folded, search_terms, official_name,
            )
        elif fuzzy_allowed and similarity >= MIN_SPECIES_SEARCH_SIMILARITY:
            source, synonym, exact = 'fuzzy', '', False
        else:
            continue
        source_index = SPECIES_MATCH_SOURCE_ORDER.index(source)
        sort_key = (source_index, 0 if exact else 1, -similarity, species.name)
        exact_identity = exact and source in {'name', 'synonym', 'eppo'}
        ranked.append((sort_key, exact_identity, CropSpeciesSearchHit(species, source, synonym)))
    ranked.sort(key=lambda item: item[0])
    if any(exact_identity for _key, exact_identity, _hit in ranked[limit:]):
        # Python's stable sort keeps localized names ahead of synonyms among
        # the exact identities and leaves the other matches in their usual order.
        ranked.sort(key=lambda item: not item[1])
    return [hit for _key, _exact_identity, hit in ranked[:limit]]


def is_discouraged_public_species(species: CropSpecies) -> bool:
    """Return whether a species is too broad to use as a public mapping target."""
    names = [species.name]
    translations = getattr(species, 'translations', None)
    if translations is not None:
        names.extend(translation.common_name for translation in translations.all())
    return any(
        (normalize_text(name) or '') in DISCOURAGED_PUBLIC_SPECIES_NORMALIZED_NAMES
        for name in names
    )


def public_species_mapping_targets(queryset: QuerySet[CropSpecies]) -> QuerySet[CropSpecies]:
    """Species users may select as concrete public-library mapping targets."""
    from .models import CropSpecies

    return (
        queryset
        .filter(status=CropSpecies.STATUS_PUBLISHED)
        .exclude(name_normalized__in=DISCOURAGED_PUBLIC_SPECIES_NORMALIZED_NAMES)
        .exclude(translations__common_name_normalized__in=DISCOURAGED_PUBLIC_SPECIES_NORMALIZED_NAMES)
        .distinct()
    )


def visible_public_crop_species_query() -> Q:
    """Published public crops stay visible unless their species was rejected."""
    from .models import CropSpecies

    return (
        Q(crop_species__isnull=True)
        | Q(crop_species__status__in=[
            CropSpecies.STATUS_PUBLISHED,
            CropSpecies.STATUS_PROPOSED,
        ])
    )


def list_published_crops(
    *, query: str = '', name: str = '', variety: str = '',
) -> QuerySet[PublicCrop]:
    """Published crops, optionally filtered by a free-text query and/or exact-field substrings.

    Free-text and name search deliberately span **every** stored species
    translation, not just the caller's UI language: searching "Tomato" in a
    German UI must find the "Tomate / Tomato" species. The species
    translations are prefetched in the same round trip that the localized
    display name needs, so the wider search does not turn into an N+1.
    """
    queryset = (
        PublicCrop.objects
        .filter(status=PublicCrop.STATUS_PUBLISHED)
        .filter(visible_public_crop_species_query())
        # `created_by__public_profile` is joined because every serialized row
        # reads `created_by_label`; without it the attribution alone costs two
        # queries per result.
        .select_related('crop_species', 'created_by__public_profile')
        .prefetch_related('crop_species__translations', 'translations', 'trade_names')
        .order_by('name', 'variety')
    )

    query = query.strip()
    name = name.strip()
    variety = variety.strip()

    if query:
        queryset = filter_public_crops_by_search(queryset, query, candidates=queryset)
    if name:
        queryset = queryset.filter(
            build_public_crop_search_query(name, include_variety=False),
        ).distinct()
    if variety:
        # The original name is never translated; trade names are matched too.
        queryset = queryset.filter(variety_search_query(variety)).distinct()
    return queryset


def get_published_crop(pk: int) -> PublicCrop:
    """A single published crop by id.

    Raises `PublicCrop.DoesNotExist` if not found or unpublished.
    """
    return (
        PublicCrop.objects
        .filter(visible_public_crop_species_query())
        .get(pk=pk, status=PublicCrop.STATUS_PUBLISHED)
    )


def _species_matching_name(normalized: str) -> QuerySet[CropSpecies]:
    """Every species reachable by ``normalized``, before any policy filter."""
    from .models import CropSpecies

    return CropSpecies.objects.filter(
        Q(name_normalized=normalized)
        | Q(translations__common_name_normalized=normalized)
        | Q(translations__search_text_normalized__icontains=f'\n{normalized}\n'),
    ).prefetch_related('translations').distinct()


def find_published_species_by_name(name: str | None) -> CropSpecies | None:
    """Any published species this name resolves to, ignoring mapping policy.

    Answers "does the library know this name at all?", which is a different
    question from "may a user map onto it": the discouraged umbrella names
    ("Bohne") are excluded as mapping targets but are part of the library, so
    a coverage audit must not report them as gaps.
    """
    from .models import CropSpecies

    normalized = normalize_text(name)
    if not normalized:
        return None
    return (
        _species_matching_name(normalized)
        .filter(status=CropSpecies.STATUS_PUBLISHED)
        .first()
    )


def species_with_name(normalized: str) -> QuerySet[CropSpecies]:
    """Every species, of any status, whose name, common name or synonym is ``normalized``.

    The species-name uniqueness check: a name that already exists in any
    language names the same species.
    """
    from .models import CropSpecies

    return CropSpecies.objects.filter(
        Q(name_normalized=normalized)
        | Q(translations__common_name_normalized=normalized)
        | Q(translations__search_text_normalized__icontains=f'\n{normalized}\n'),
    ).distinct()


@dataclass(frozen=True)
class SpeciesNameMatch:
    """What a crop name resolves to; ``replaces`` is the retired species it stood for (#2762)."""

    species: CropSpecies | None
    replaces: CropSpecies | None = None


def match_species_by_common_name(
    name: str | None,
    *,
    include_retired: bool = False,
    project_id: int | None = None,
) -> SpeciesNameMatch:
    """:func:`find_species_by_common_name`, also naming the retired species a name stood for.

    ``replaces`` is set when the name matched only a species a committed
    merge or swap retired and resolved to its successor instead, so an import
    preview can say which species a row will get.
    """
    from farm.services.crop_species_retirement import (
        project_uses_species,
        retired_species_ids,
        selectable_successor,
    )

    normalized = normalize_text(name)
    if not normalized:
        return SpeciesNameMatch(None)
    matches = [
        species
        for species in public_species_mapping_targets(_species_matching_name(normalized))
        if not is_discouraged_public_species(species)
    ]
    if not matches or include_retired:
        return SpeciesNameMatch(matches[0] if matches else None)
    retired = retired_species_ids(species.pk for species in matches)
    active = next((species for species in matches if species.pk not in retired), None)
    if active is not None:
        return SpeciesNameMatch(active)
    species = matches[0]
    if project_uses_species(project_id, species.pk):
        return SpeciesNameMatch(species)
    successor = selectable_successor(species)
    return SpeciesNameMatch(successor, replaces=species if successor is not None else None)


def find_species_by_common_name(
    name: str | None,
    *,
    include_retired: bool = False,
    project_id: int | None = None,
) -> CropSpecies | None:
    """The species whose canonical name or *any* translation matches ``name``.

    This is what makes "Tomate" and "Tomato" resolve to one species, so
    matching and duplicate detection can work on the language-independent
    record instead of on whichever name the user happened to type.

    Restricted to species a user may actually map onto — see
    `find_published_species_by_name` when the question is library coverage.

    A name (or synonym) of a species that a committed merge or swap retired
    (#2762) resolves to the species it was merged or swapped into, since that
    is where the library put its entries; with no published successor it
    resolves to nothing, like an unknown name. Two exceptions keep the retired
    species itself: ``include_retired`` (lookups of existing crops, which keep
    their reference) and a ``project_id`` whose crops already use it (a new
    variety joins the project's existing crop group).
    """
    return match_species_by_common_name(
        name, include_retired=include_retired, project_id=project_id,
    ).species


def find_species_by_own_name(name: str) -> CropSpecies | None:
    """The mappable species that is itself called ``name``, never through a synonym.

    For callers that must not fall back to a broader species listing ``name`` as
    an alias. Retired species are ignored rather than followed to a successor.
    """
    from farm.services.crop_species_retirement import retired_species_ids

    normalized = normalize_text(name)
    if not normalized:
        return None
    from .models import CropSpecies

    matches = list(public_species_mapping_targets(CropSpecies.objects.filter(
        Q(name_normalized=normalized)
        | Q(translations__common_name_normalized=normalized),
    )).order_by('pk'))
    retired = retired_species_ids(species.pk for species in matches)
    return next((species for species in matches if species.pk not in retired), None)


def find_exact_crop_match(*, name: str | None, variety: str | None) -> PublicCrop | None:
    """The most recently published crop matching this crop identity, if any.

    Identity is (species, normalized variety) whenever the name resolves to a
    species, so a German and an English spelling of the same species find the
    same entry. The variety matches the original name or any trade name.
    Entries published before species links existed are still matched on their
    own normalized name.
    """
    normalized_name = normalize_text(name)
    normalized_variety = normalize_text(variety)
    if not normalized_name or not normalized_variety:
        return None

    queryset = PublicCrop.objects.filter(
        variety_identity_query(variety),
        status=PublicCrop.STATUS_PUBLISHED,
    ).filter(visible_public_crop_species_query())
    species = find_species_by_common_name(name)
    if species is not None:
        queryset = queryset.filter(Q(crop_species=species) | Q(name_normalized=normalized_name))
    else:
        queryset = queryset.filter(name_normalized=normalized_name)

    return (
        queryset
        .distinct()
        .only('id', 'name', 'variety', 'variety_normalized', 'published_at')
        .prefetch_related('trade_names')
        .order_by('-published_at', '-id')
        .first()
    )


class CropSpeciesRejectionError(Exception):
    """Species proposal rejection or undo error with stable API error code."""

    def __init__(self, code: str, detail: str, *, status_code: int = 409) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


@dataclass(frozen=True)
class SpeciesRejectionCascadeResult:
    """Artifacts captured while cascading a species proposal rejection (#3400)."""

    removed_entries: list[dict[str, Any]] = field(default_factory=list)
    cancelled_relinks: list[dict[str, Any]] = field(default_factory=list)
    notification_ids: list[int] = field(default_factory=list)


def notify_species_proposal_reviewed(
    species: CropSpecies,
    *,
    visible_at: datetime | None = None,
) -> Any:
    """Tell the proposing user that a moderator accepted or rejected their species.

    Silently does nothing for species nobody proposed (seeded/admin-created
    rows) and for statuses that are not a review outcome, so callers can invoke
    this unconditionally after a moderation action.

    The notification links to the proposer's own public entry under that
    species when there is one — that variety is what the decision actually
    affects — and falls back to the species itself otherwise.
    """
    from notifications.models import Notification
    from notifications.services import create_notification

    from .models import CropSpecies

    notification_type = {
        CropSpecies.STATUS_PUBLISHED: Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED,
        CropSpecies.STATUS_REJECTED: Notification.TYPE_CROP_SPECIES_PROPOSAL_REJECTED,
    }.get(species.status)
    if notification_type is None or species.proposed_by is None:
        return None

    published_variety = (
        PublicCrop.objects
        .filter(crop_species=species, created_by=species.proposed_by)
        .order_by('-published_at', '-id')
        .values_list('id', flat=True)
        .first()
    )
    accepted = notification_type == Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED
    preferred_language = explicit_ui_language(species.proposed_by)
    species_label = species.localized_name(preferred_language, None)[0]
    return create_notification(
        recipient=species.proposed_by,
        notification_type=notification_type,
        message=(
            f'Your proposal for the crop species "{species_label}" was '
            f'{"accepted" if accepted else "rejected"}.'
        ),
        context={'name': species_label},
        target_type=(
            Notification.TARGET_PUBLIC_CROP if published_variety
            else Notification.TARGET_CROP_SPECIES
        ),
        target_id=published_variety or species.id,
        visible_at=visible_at,
    )


def remove_public_crops_for_rejected_species(
    species: CropSpecies,
    moderator: AbstractBaseUser,
    *,
    visible_at: datetime | None = None,
) -> SpeciesRejectionCascadeResult:
    """Withdraw every published entry left under a species a moderator just rejected.

    `CropSpeciesViewSet.reject()` only flips the species' own status — nothing
    stops a variety published *while the species was still under review* from
    staying published afterwards, still carrying the rejected species' name
    (`PublicCrop.display_name()` always defers to the linked species). Left
    alone, a rejected proposal like "Karotsdasdas" keeps showing up in the
    library forever. This closes that gap by running every affected entry
    through the same moderator-removal path as a manual "remove from library"
    action (`farm.services.public_crops.remove_public_crop`), so it's
    non-destructive and shows up in the moderation queue's "removed" table
    with a reason a moderator can see and reverse.

    Imports the removal helper locally rather than at module level: it lives
    in `farm.services.public_crops`, a service module (not a project-scoped
    model or a view/serializer package), and only ever touches `PublicCrop`
    rows — the same model this file already reads/writes elsewhere — so it
    does not cross the "crop library knows nothing about projects" boundary
    documented at the top of this file.

    Also notifies every affected entry's contributor, except the species
    proposer themselves — they already get a species-level notification from
    `notify_species_proposal_reviewed`, so a second one about "their" entry
    would be redundant. A collaborator who published a variety under someone
    else's still-under-review species proposal would otherwise never learn
    their contribution was pulled.
    """
    from farm.models import PublicCropRevision, PublicCropStatusEvent
    from farm.services.public_crops import (
        cancel_public_crop_species_relinks_for_rejection,
        remove_public_crop,
    )
    from notifications.models import Notification
    from notifications.services import create_notification

    # Lock affected PublicCrop rows in PK order before relink requests so
    # rejection and undo acquire row locks in identical order (#3400).
    affected = list(
        PublicCrop.objects
        .select_for_update(of=('self',))
        .select_related('created_by')
        .filter(crop_species=species, status=PublicCrop.STATUS_PUBLISHED)
        .order_by('pk')
    )
    # A parked "Kulturart korrigieren" correction pointing at this species can
    # never run now; drop it rather than leaving it pending forever.
    cancelled_relinks, notification_ids = cancel_public_crop_species_relinks_for_rejection(
        crop_species=species,
        visible_at=visible_at,
    )

    removed_entries: list[dict[str, Any]] = []
    for public_crop in affected:
        previous_published_at = (
            public_crop.published_at.isoformat() if public_crop.published_at else None
        )
        remove_public_crop(
            public_crop=public_crop,
            user=moderator,
            reason=PublicCrop.REMOVAL_REASON_SPECIES_REJECTED,
            # A moderator rejecting a species may also be the contributor of
            # one of the affected entries (they proposed and self-published
            # under it) — this is still a moderation action, not a personal
            # withdrawal, so it must always carry the real removal reason.
            force_moderator_reason=True,
        )
        latest_status_event_id = (
            PublicCropStatusEvent.objects
            .filter(public_crop=public_crop)
            .order_by('-id')
            .values_list('id', flat=True)
            .first()
        )
        latest_revision_id = (
            PublicCropRevision.objects
            .filter(public_crop=public_crop)
            .order_by('-id')
            .values_list('id', flat=True)
            .first()
        )
        removed_entries.append({
            'id': public_crop.pk,
            'version': public_crop.version,
            'status_changed_at': (
                public_crop.status_changed_at.isoformat()
                if public_crop.status_changed_at else None
            ),
            'updated_at': public_crop.updated_at.isoformat() if public_crop.updated_at else None,
            'latest_status_event_id': latest_status_event_id,
            'latest_revision_id': latest_revision_id,
            'previous_published_at': previous_published_at,
        })
        if public_crop.created_by_id and public_crop.created_by_id != species.proposed_by_id:
            notification = create_notification(
                recipient=public_crop.created_by,
                notification_type=Notification.TYPE_PUBLIC_CROP_REMOVED,
                message=(
                    f'Your published crop "{public_crop.name}" was removed from the '
                    f'public library because its crop species "{species.name}" was rejected.'
                ),
                context={
                    'name': public_crop.name,
                    'species_name': species.name,
                    'species_id': species.pk,
                },
                target_type=Notification.TARGET_PUBLIC_CROP,
                target_id=public_crop.id,
                visible_at=visible_at,
            )
            if notification is not None:
                notification_ids.append(notification.pk)

    return SpeciesRejectionCascadeResult(
        removed_entries=removed_entries,
        cancelled_relinks=cancelled_relinks,
        notification_ids=notification_ids,
    )


def _species_rejection_undo_conflict() -> CropSpeciesRejectionError:
    return CropSpeciesRejectionError(
        'rejection_undo_conflict',
        (
            'This rejection cannot be undone because the crop species proposal or '
            'an affected entry was changed afterwards.'
        ),
        status_code=409,
    )


def _datetimes_match(actual: datetime | None, recorded: Any) -> bool:
    if actual is None and recorded is None:
        return True
    if actual is None or not isinstance(recorded, str):
        return False
    parsed = parse_datetime(recorded)
    return parsed is not None and parsed == actual


def _species_rejection_state_fingerprint(species: CropSpecies) -> dict[str, Any]:
    translations = sorted(
        [
            {
                'language_code': translation.language_code,
                'common_name': translation.common_name,
                'synonyms': list(translation.synonyms or []),
                'regional_names': dict(translation.regional_names or {}),
            }
            for translation in species.translations.all()
        ],
        key=lambda item: item['language_code'],
    )
    latest_revision_id = (
        species.revisions.order_by('-id').values_list('id', flat=True).first()
    )
    return {
        'name': species.name,
        'name_normalized': species.name_normalized,
        'scientific_name': species.scientific_name,
        'eppo_code': species.eppo_code,
        'eppo_source_url': species.eppo_source_url,
        'family': species.family,
        'categories': list(species.categories or []),
        'is_species_group': species.is_species_group,
        'proposed_by_id': species.proposed_by_id,
        'reviewed_by_id': species.reviewed_by_id,
        'reviewed_at': species.reviewed_at.isoformat() if species.reviewed_at else None,
        'review_note': species.review_note,
        'translations': translations,
        'latest_revision_id': latest_revision_id,
    }


@transaction.atomic
def reject_crop_species_proposal(
    *,
    species_id: int | str,
    moderator: AbstractBaseUser,
    review_note: str = '',
) -> CropSpecies:
    """Reject a pending crop species proposal and hold its notifications for the undo window."""
    from .models import CropSpecies

    species = (
        CropSpecies.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .prefetch_related('translations')
        .filter(pk=species_id)
        .first()
    )
    if species is None:
        raise CropSpecies.DoesNotExist()
    if not species.is_pending:
        raise CropSpeciesRejectionError(
            'proposal_not_pending',
            'Only pending crop species proposals can be reviewed.',
            status_code=400,
        )

    now = timezone.now()
    undo_expires_at = now + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS)
    undo_token = secrets.token_urlsafe(32)
    species.status = CropSpecies.STATUS_REJECTED
    species.reviewed_by = moderator
    species.reviewed_at = now
    species.review_note = review_note
    species.rejection_undo_token = undo_token
    species.rejection_undo_expires_at = undo_expires_at
    species.rejection_undo_snapshot = {}
    species.save(update_fields=[
        'status',
        'reviewed_by',
        'reviewed_at',
        'review_note',
        'rejection_undo_token',
        'rejection_undo_expires_at',
        'rejection_undo_snapshot',
    ])

    cascade = remove_public_crops_for_rejected_species(
        species,
        moderator,
        visible_at=undo_expires_at,
    )
    proposer_notification = notify_species_proposal_reviewed(
        species,
        visible_at=undo_expires_at,
    )
    notification_ids = list(cascade.notification_ids)
    if proposer_notification is not None:
        notification_ids.append(proposer_notification.pk)

    species.rejection_undo_snapshot = {
        'species': _species_rejection_state_fingerprint(species),
        'removed_entries': cascade.removed_entries,
        'cancelled_relinks': cascade.cancelled_relinks,
        'notification_ids': notification_ids,
    }
    species.save(update_fields=['rejection_undo_snapshot'])
    return species


def _validate_removed_entries_for_species_undo(
    species: CropSpecies,
    removed_snapshots: list[dict[str, Any]],
    locked_crops: dict[int, PublicCrop],
    *,
    moderator: AbstractBaseUser,
) -> None:
    from farm.models import PublicCropRevision, PublicCropStatusEvent

    moderator_pk = getattr(moderator, 'pk', None)
    for entry_snap in removed_snapshots:
        entry_id = entry_snap.get('id')
        crop = locked_crops.get(entry_id) if isinstance(entry_id, int) else None
        if crop is None:
            raise _species_rejection_undo_conflict()
        latest_status_event_id = (
            PublicCropStatusEvent.objects
            .filter(public_crop=crop)
            .order_by('-id')
            .values_list('id', flat=True)
            .first()
        )
        latest_revision_id = (
            PublicCropRevision.objects
            .filter(public_crop=crop)
            .order_by('-id')
            .values_list('id', flat=True)
            .first()
        )
        if (
            crop.crop_species_id != species.pk
            or crop.status != PublicCrop.STATUS_REMOVED
            or crop.removal_reason != PublicCrop.REMOVAL_REASON_SPECIES_REJECTED
            or crop.status_changed_by_id != moderator_pk
            or crop.version != entry_snap.get('version')
            or not _datetimes_match(crop.status_changed_at, entry_snap.get('status_changed_at'))
            or not _datetimes_match(crop.updated_at, entry_snap.get('updated_at'))
            or latest_status_event_id != entry_snap.get('latest_status_event_id')
            or latest_revision_id != entry_snap.get('latest_revision_id')
        ):
            raise _species_rejection_undo_conflict()
        if (
            PublicCrop.objects
            .filter(
                crop_species=species,
                variety_normalized=crop.variety_normalized,
                status=PublicCrop.STATUS_PUBLISHED,
            )
            .exclude(pk=crop.pk)
            .exists()
        ):
            raise _species_rejection_undo_conflict()


def _validate_cancelled_relinks_for_species_undo(
    species: CropSpecies,
    relink_snapshots: list[dict[str, Any]],
    locked_crops: dict[int, PublicCrop],
    locked_relinks: dict[int, Any],
) -> None:
    from farm.models import PublicCropSpeciesRelinkRequest

    for relink_snap in relink_snapshots:
        relink_id = relink_snap.get('id')
        relink = locked_relinks.get(relink_id) if isinstance(relink_id, int) else None
        if relink is None:
            raise _species_rejection_undo_conflict()
        target_crop = locked_crops.get(relink.public_crop_id)
        if (
            relink.to_crop_species_id != species.pk
            or relink.public_crop_id != relink_snap.get('public_crop_id')
            or relink.status != PublicCropSpeciesRelinkRequest.STATUS_CANCELLED
            or not _datetimes_match(relink.resolved_at, relink_snap.get('resolved_at'))
            or relink.resolution_note != relink_snap.get('resolution_note')
            or target_crop is None
            or target_crop.status != PublicCrop.STATUS_PUBLISHED
            or target_crop.crop_species_id != relink_snap.get('public_crop_species_id')
        ):
            raise _species_rejection_undo_conflict()
        if (
            PublicCropSpeciesRelinkRequest.objects
            .filter(
                public_crop_id=relink.public_crop_id,
                status=PublicCropSpeciesRelinkRequest.STATUS_PENDING,
            )
            .exclude(pk=relink.pk)
            .exists()
        ):
            raise _species_rejection_undo_conflict()


@transaction.atomic
def undo_reject_crop_species_proposal(
    *,
    species_id: int | str,
    moderator: AbstractBaseUser,
    undo_token: Any,
) -> CropSpecies:
    """Atomically undo a recent crop species proposal rejection within its undo window (#3400)."""
    from farm.models import PublicCropSpeciesRelinkRequest
    from farm.services.public_crops import restore_public_crop_for_undone_species_rejection
    from notifications.models import Notification

    from .models import CropSpecies

    if not isinstance(undo_token, str) or not undo_token.strip():
        raise CropSpeciesRejectionError(
            'undo_token_required',
            'Send the rejection undo token.',
            status_code=400,
        )
    cleaned_token = undo_token.strip()

    species = (
        CropSpecies.objects
        .select_for_update(of=('self',))
        .select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
        .prefetch_related('translations')
        .filter(pk=species_id)
        .first()
    )
    if species is None:
        raise CropSpecies.DoesNotExist()

    snapshot = species.rejection_undo_snapshot
    if (
        species.status != CropSpecies.STATUS_REJECTED
        or species.reviewed_by_id != getattr(moderator, 'pk', None)
        or not species.rejection_undo_token
        or not secrets.compare_digest(
            species.rejection_undo_token.encode(), cleaned_token.encode(),
        )
        or not isinstance(snapshot, dict)
        or 'species' not in snapshot
        or _species_rejection_state_fingerprint(species) != snapshot.get('species')
    ):
        raise _species_rejection_undo_conflict()

    removed_snapshots = snapshot.get('removed_entries')
    relink_snapshots = snapshot.get('cancelled_relinks')
    if not isinstance(removed_snapshots, list) or not isinstance(relink_snapshots, list):
        raise _species_rejection_undo_conflict()

    all_crop_ids = sorted({
        *[item['id'] for item in removed_snapshots if isinstance(item.get('id'), int)],
        *[
            item['public_crop_id']
            for item in relink_snapshots
            if isinstance(item.get('public_crop_id'), int)
        ],
    })
    locked_crops = (
        {
            crop.pk: crop
            for crop in PublicCrop.objects
            .select_for_update(of=('self',))
            .filter(pk__in=all_crop_ids)
            .order_by('pk')
        }
        if all_crop_ids else {}
    )
    relink_ids = sorted(
        item['id'] for item in relink_snapshots if isinstance(item.get('id'), int)
    )
    locked_relinks = (
        {
            req.pk: req
            for req in PublicCropSpeciesRelinkRequest.objects
            .select_for_update(of=('self',))
            .filter(pk__in=relink_ids)
            .order_by('pk')
        }
        if relink_ids else {}
    )

    _validate_removed_entries_for_species_undo(
        species, removed_snapshots, locked_crops, moderator=moderator,
    )
    _validate_cancelled_relinks_for_species_undo(
        species, relink_snapshots, locked_crops, locked_relinks,
    )

    if (
        species.rejection_undo_expires_at is None
        or timezone.now() >= species.rejection_undo_expires_at
    ):
        raise CropSpeciesRejectionError(
            'rejection_undo_expired',
            'The undo window for this rejection has expired.',
            status_code=409,
        )

    species.status = CropSpecies.STATUS_PROPOSED
    species.reviewed_by = None
    species.reviewed_at = None
    species.review_note = ''
    species.rejection_undo_token = None
    species.rejection_undo_expires_at = None
    species.rejection_undo_snapshot = {}
    species.save(update_fields=[
        'status',
        'reviewed_by',
        'reviewed_at',
        'review_note',
        'rejection_undo_token',
        'rejection_undo_expires_at',
        'rejection_undo_snapshot',
    ])

    for entry_snap in removed_snapshots:
        raw_published_at = entry_snap.get('previous_published_at')
        previous_published_at = (
            parse_datetime(raw_published_at) if isinstance(raw_published_at, str) else None
        )
        restore_public_crop_for_undone_species_rejection(
            public_crop=locked_crops[entry_snap['id']],
            user=moderator,
            previous_published_at=previous_published_at,
        )

    for relink_snap in relink_snapshots:
        relink = locked_relinks[relink_snap['id']]
        relink.status = PublicCropSpeciesRelinkRequest.STATUS_PENDING
        relink.resolution_note = ''
        relink.resolved_at = None
        relink.save(update_fields=['status', 'resolution_note', 'resolved_at'])

    notification_ids = [
        nid for nid in (snapshot.get('notification_ids') or [])
        if isinstance(nid, int)
    ]
    if notification_ids:
        Notification.objects.filter(pk__in=notification_ids).delete()

    return species


def apply_public_crop_species_relinks_for_approved_species(
    species: CropSpecies, moderator: AbstractBaseUser,
) -> None:
    """Finish the crop species corrections that were waiting on this proposal.

    The counterpart of :func:`remove_public_crops_for_rejected_species`, called
    from `CropSpeciesViewSet.approve()`. A moderator correcting an entry's
    mapping onto a species that did not exist yet files the proposal and the
    correction in one action; approving the species has to complete it, or the
    moderator would have to remember to come back and repeat the correction by
    hand.

    Imports the relink service locally for the same reason the rejection
    cleanup does: it lives in `farm.services.public_crops` and only ever
    touches `PublicCrop` rows, so it does not cross the "crop library knows
    nothing about projects" boundary documented at the top of this file.
    """
    from farm.services.public_crops import complete_public_crop_species_relinks

    complete_public_crop_species_relinks(crop_species=species, user=moderator)


def sync_public_crop_names_for_species(
    species: CropSpecies,
    user: AbstractBaseUser | None = None,
    *,
    origin_api: bool = False,
    origin_declared_agent: bool = False,
) -> list[PublicCrop]:
    """Propagate canonical species name changes to linked published and draft entries.

    Imports the farm service locally for the same reason as
    :func:`apply_public_crop_species_relinks_for_approved_species`: it only
    touches `PublicCrop` rows and preserves the `crops` -> `farm` dependency
    boundary.
    """
    from farm.services.public_crops import (
        public_crop_revision_origin,
    )
    from farm.services.public_crops import (
        sync_public_crop_names_for_species as sync_entries,
    )

    if origin_api or origin_declared_agent:
        with public_crop_revision_origin(
            origin_api=origin_api,
            origin_declared_agent=origin_declared_agent,
        ):
            return sync_entries(crop_species=species, user=user)
    return sync_entries(crop_species=species, user=user)


def notify_moderators_of_species_proposal(species: CropSpecies) -> None:
    """Tell every public library moderator that a new species proposal is waiting for review.

    Skips the proposer themselves: a moderator proposing their own species
    doesn't need to be told their own submission is waiting for review.
    """
    from notifications.models import Notification
    from notifications.services import create_notification

    from .permissions import public_library_moderator_users

    for recipient in public_library_moderator_users().exclude(pk=species.proposed_by_id):
        create_notification(
            recipient=recipient,
            notification_type=Notification.TYPE_CROP_SPECIES_PROPOSAL_SUBMITTED,
            message=f'A new crop species proposal "{species.name}" is waiting for review.',
            context={'name': species.name},
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=species.id,
        )


def notify_admins_of_moderator_request(moderator_request: PublicLibraryModeratorRequest) -> None:
    """Tell every public library admin that a new moderator access request is waiting for review."""
    from notifications.models import Notification
    from notifications.services import create_notification

    from .permissions import public_library_admin_users

    requester = moderator_request.user
    requester_label = (
        (requester.get_full_name() or '').strip()
        or requester.email
        or requester.username
    )
    for recipient in public_library_admin_users():
        create_notification(
            recipient=recipient,
            notification_type=Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
            message=f'{requester_label} requested public library moderator access.',
            context={'name': requester_label},
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=moderator_request.id,
        )
