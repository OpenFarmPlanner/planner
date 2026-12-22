"""Species-group (Sammelart) binomial parsing, membership resolution, and audit helpers.

A crop species belongs to a species group when its genus and species epithet
match a published species explicitly flagged with ``is_species_group=True``.
Infraspecific ranks (``var.``, ``subsp.``, ``ssp.``, ``convar.``, ``f.``,
``cv.``), cultivar quotes, and parenthetical group labels are ignored for
membership, while a hybrid sign belongs to the species name
(e.g. ``Fragaria × ananassa``). Only a plain binomial without infraspecific
parts may carry the ``is_species_group`` flag.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from farm.utils import normalize_text

if TYPE_CHECKING:
    from crops.models import CropSpecies, CropSpeciesRevision

_NON_EPITHET_TOKENS = frozenset({
    'sp', 'spp', 'spec', 'cf', 'aff', 'var', 'subsp', 'ssp',
    'convar', 'f', 'forma', 'cv', 'group', 'hybr', 'hybrid', 'x',
})

# Matches: Genus [optional hybrid marker ×/x] epithet [optional remainder]
_SCIENTIFIC_BINOMIAL_RE = re.compile(
    r'^(?P<genus>[A-Za-z]+)'
    r'(?:(?:\s+(?P<hybrid_spaced>[×xX])\s+)|(?:\s+(?P<hybrid_tight>×)(?=[A-Za-z]))|\s+)'
    r'(?P<epithet>[A-Za-z][A-Za-z-]*)'
    r'(?P<rest>.*)$',
)

# An interspecific cross formula like "Cucurbita maxima × Cucurbita moschata"
# is not an infraspecific taxon of the first species.
_INTERSPECIFIC_CROSS_RE = re.compile(r'^(?:×|[xX]\b)')


@dataclass(frozen=True)
class ParsedScientificName:
    """Normalized binomial extracted from a species' scientific name."""

    genus: str
    epithet: str
    is_hybrid: bool
    is_plain_binomial: bool

    @property
    def binomial_key(self) -> str:
        if self.is_hybrid:
            return f'{self.genus} × {self.epithet}'
        return f'{self.genus} {self.epithet}'


def parse_scientific_binomial(raw: str | None) -> ParsedScientificName | None:
    """Parse ``raw`` into genus + epithet + hybrid flag, or ``None`` if not binomial."""
    cleaned = ' '.join((raw or '').split())
    if not cleaned:
        return None
    match = _SCIENTIFIC_BINOMIAL_RE.match(cleaned)
    if match is None:
        return None
    genus = match.group('genus').lower()
    epithet = match.group('epithet').lower()
    if genus in _NON_EPITHET_TOKENS or epithet in _NON_EPITHET_TOKENS:
        return None
    rest = (match.group('rest') or '').strip()
    if rest.startswith('.'):
        # Reject abbreviations like "Solanum sp." or "Solanum cf." where the
        # epithet token immediately ends with a dot.
        return None
    if rest and _INTERSPECIFIC_CROSS_RE.match(rest):
        return None
    is_hybrid = bool(match.group('hybrid_spaced') or match.group('hybrid_tight'))
    return ParsedScientificName(
        genus=genus,
        epithet=epithet,
        is_hybrid=is_hybrid,
        is_plain_binomial=(rest == ''),
    )


def binomial_key(raw: str | None) -> str | None:
    """Canonical binomial key for species-group membership, or ``None``."""
    parsed = parse_scientific_binomial(raw)
    return parsed.binomial_key if parsed is not None else None


def is_plain_binomial(raw: str | None) -> bool:
    """Whether ``raw`` is a plain binomial eligible to be flagged as a species group."""
    parsed = parse_scientific_binomial(raw)
    return bool(parsed and parsed.is_plain_binomial)


def validate_species_group_flag(
    species: CropSpecies | None,
    *,
    is_species_group: bool,
    scientific_name: str,
    status: str,
) -> dict[str, str]:
    """Validate whether a species may have ``is_species_group=True``."""
    from crops.models import CropSpecies

    if not is_species_group:
        return {}
    if status != CropSpecies.STATUS_PUBLISHED:
        return {
            'is_species_group': 'Only published crop species can be marked as a species group.',
        }
    parsed = parse_scientific_binomial(scientific_name)
    if parsed is None or not parsed.is_plain_binomial:
        return {
            'is_species_group': (
                'A species group requires a plain binomial scientific name without '
                'infraspecific parts.'
            ),
        }
    others = CropSpecies.objects.filter(
        status=CropSpecies.STATUS_PUBLISHED,
        is_species_group=True,
    )
    if species is not None and species.pk is not None:
        others = others.exclude(pk=species.pk)
    for other in others.only('id', 'scientific_name'):
        if binomial_key(other.scientific_name) == parsed.binomial_key:
            return {
                'is_species_group': (
                    'Another crop species with this scientific binomial is already '
                    'marked as a species group.'
                ),
            }
    return {}


def _strip_parenthetical_suffix(value: str) -> str:
    """Drop a trailing parenthetical group label like ``Tomate (alle Kulturarten)``."""
    trimmed = value.strip()
    if trimmed.endswith(')') and '(' in trimmed:
        head = trimmed[:trimmed.rfind('(')].strip()
        if head:
            return head
    return trimmed


class SpeciesGroupIndex:
    """Request-scoped lookup of flagged species groups and their derived members.

    Costs one query when no species is flagged, and two queries total when at
    least one species group exists — regardless of how many rows a list
    serializer renders. Member names add two more, once, when asked for.
    """

    def __init__(self) -> None:
        self._groups_by_id: dict[int, CropSpecies] | None = None
        self._groups_by_binomial: dict[str, CropSpecies] = {}
        self._member_ids_by_group: dict[int, set[int]] | None = None
        self._member_species: dict[int, CropSpecies] | None = None
        self._groups_by_name: dict[str, CropSpecies] | None = None
        self._retired_group_ids: set[int] = set()
        self._selectable_groups_by_binomial: dict[str, CropSpecies] = {}

    def _load_groups(self) -> None:
        if self._groups_by_id is not None:
            return
        from crops.models import CropSpecies
        from farm.services.crop_species_retirement import retired_species_expression

        groups = list(
            CropSpecies.objects
            .filter(status=CropSpecies.STATUS_PUBLISHED, is_species_group=True)
            .annotate(is_retired=retired_species_expression())
            .prefetch_related('translations')
            .order_by('id'),
        )
        by_id: dict[int, CropSpecies] = {}
        by_binomial: dict[str, CropSpecies] = {}
        selectable_by_binomial: dict[str, CropSpecies] = {}
        for group in groups:
            by_id[group.pk] = group
            key = binomial_key(group.scientific_name)
            if key:
                by_binomial.setdefault(key, group)
                if not group.is_retired:
                    selectable_by_binomial.setdefault(key, group)
        self._groups_by_id = by_id
        self._groups_by_binomial = by_binomial
        self._selectable_groups_by_binomial = selectable_by_binomial
        self._retired_group_ids = {group.pk for group in groups if group.is_retired}

    def _load_members(self) -> None:
        self._load_groups()
        if self._member_ids_by_group is not None:
            return
        if not self._groups_by_binomial:
            self._member_ids_by_group = {}
            return
        from crops.models import CropSpecies

        members: dict[int, set[int]] = {gid: set() for gid in self._groups_by_id or {}}
        rows = (
            CropSpecies.objects
            .filter(status=CropSpecies.STATUS_PUBLISHED)
            .exclude(scientific_name='')
            .values_list('id', 'scientific_name')
        )
        for species_id, sci_name in rows:
            group = self._groups_by_binomial.get(binomial_key(sci_name) or '')
            if group is not None:
                members[group.pk].add(species_id)
        self._member_ids_by_group = members

    def member_names(
        self, group_id: int, language_code: str | None, region: str | None = None,
    ) -> list[str]:
        """Display names of the species a group covers, without itself and retired ones."""
        self._load_member_species()
        species_by_id = self._member_species or {}
        return sorted(
            (
                species_by_id[species_id].localized_name(language_code, region)[0]
                for species_id in self.member_species_ids(group_id) - {group_id}
                if species_id in species_by_id
            ),
            key=str.casefold,
        )

    def _load_member_species(self) -> None:
        """Load the selectable members of all groups at once."""
        if self._member_species is not None:
            return
        self._load_members()
        from crops.models import CropSpecies
        from farm.services.crop_species_retirement import retired_species_expression

        member_ids: set[int] = set()
        for group_id, ids in (self._member_ids_by_group or {}).items():
            member_ids |= ids - {group_id}
        self._member_species = {
            species.pk: species
            for species in CropSpecies.objects
            .filter(pk__in=member_ids)
            .filter(~retired_species_expression())
            .prefetch_related('translations')
        } if member_ids else {}

    def has_groups(self) -> bool:
        self._load_groups()
        return bool(self._groups_by_id)

    def group_ids(self) -> set[int]:
        self._load_groups()
        return set(self._groups_by_id or ())

    def group_by_id(self, species_id: int | None) -> CropSpecies | None:
        if species_id is None:
            return None
        self._load_groups()
        return (self._groups_by_id or {}).get(species_id)

    def is_group_id(self, species_id: int | None) -> bool:
        return self.group_by_id(species_id) is not None

    def group_for_scientific_name(self, scientific_name: str | None) -> CropSpecies | None:
        key = binomial_key(scientific_name)
        if not key:
            return None
        self._load_groups()
        return self._groups_by_binomial.get(key)

    def group_for_species(self, species: CropSpecies | None) -> CropSpecies | None:
        if species is None:
            return None
        if species.is_species_group:
            self._load_groups()
            return (self._groups_by_id or {}).get(species.pk) or species
        return self.group_for_scientific_name(species.scientific_name)

    def member_species_ids(self, group_id: int) -> set[int]:
        self._load_members()
        return set((self._member_ids_by_group or {}).get(group_id, ()))

    def member_count(self, group_id: int) -> int:
        self._load_members()
        return len((self._member_ids_by_group or {}).get(group_id, ()))

    def can_be_species_group(self, species: CropSpecies) -> bool:
        from crops.models import CropSpecies

        if species.status != CropSpecies.STATUS_PUBLISHED:
            return False
        parsed = parse_scientific_binomial(species.scientific_name)
        if parsed is None or not parsed.is_plain_binomial:
            return False
        self._load_groups()
        existing = self._groups_by_binomial.get(parsed.binomial_key)
        return existing is None or existing.pk == species.pk

    def serialize_group_for(
        self,
        species: CropSpecies | None,
        language_code: str | None,
        region: str | None = None,
        *,
        include_member_names: bool = False,
    ) -> dict[str, Any] | None:
        group = self.group_for_species(species)
        if group is None:
            return None
        summary: dict[str, Any] = {
            'id': group.pk,
            'name': group.name,
            'display_name': group.localized_name(language_code, region)[0],
            'scientific_name': group.scientific_name,
            'member_count': self.member_count(group.pk),
        }
        if include_member_names:
            summary['member_names'] = self.member_names(group.pk, language_code, region)
        return summary

    def find_group_by_name(
        self, name: str | None, *, strip_suffix: bool = False,
    ) -> CropSpecies | None:
        """Resolve a neighbour name to a flagged species group across all translations/aliases.

        A group that a committed merge or swap retired (#2762) is no new
        choice, so a name never resolves to it; links that already point at
        it keep showing it through the other lookups.

        Matches the full name (any translation, synonym or plain binomial).
        With ``strip_suffix`` it matches only the name without a trailing
        parenthetical such as ``Tomate (alle Kulturarten)`` instead; callers
        try that last so a crop named ``Tomate (Rispe)`` keeps its exact match.
        """
        if not name:
            return None
        self._load_groups()
        if not self._groups_by_id:
            return None
        groups_by_name = self._group_name_index()
        if strip_suffix:
            stripped = normalize_text(_strip_parenthetical_suffix(name))
            return groups_by_name.get(stripped) if stripped else None
        normalized = normalize_text(name)
        if normalized and normalized in groups_by_name:
            return groups_by_name[normalized]
        key = binomial_key(name)
        if key and is_plain_binomial(name):
            return self._selectable_groups_by_binomial.get(key)
        return None

    def _group_name_index(self) -> dict[str, CropSpecies]:
        """Normalized translation/synonym -> flagged group, built once per index."""
        if self._groups_by_name is None:
            by_name: dict[str, CropSpecies] = {}
            for group in (self._groups_by_id or {}).values():
                if group.pk in self._retired_group_ids:
                    continue
                for candidate in group.search_names():
                    normalized = normalize_text(candidate)
                    if normalized and normalized not in by_name:
                        by_name[normalized] = group
            self._groups_by_name = by_name
        return self._groups_by_name


def get_request_species_group_index(context: dict[str, Any]) -> SpeciesGroupIndex:
    """Return one cached :class:`SpeciesGroupIndex` per serializer context."""
    index = context.get('_species_group_index')
    if not isinstance(index, SpeciesGroupIndex):
        index = SpeciesGroupIndex()
        context['_species_group_index'] = index
    return index


def species_snapshot(species: CropSpecies) -> dict[str, Any]:
    """Compact JSON snapshot stored on :class:`CropSpeciesRevision`."""
    return {
        'id': species.pk,
        'name': species.name,
        'scientific_name': species.scientific_name,
        'eppo_code': species.eppo_code,
        'eppo_source_url': species.eppo_source_url,
        'family': species.family,
        'status': species.status,
        'is_species_group': species.is_species_group,
    }


def record_species_revision(
    species: CropSpecies,
    *,
    actor: Any,
    action: str,
    changes: dict[str, Any] | None = None,
    origin_api: bool = False,
) -> CropSpeciesRevision:
    """Persist an audit revision for a moderator species edit or group-flag toggle."""
    from crops.models import CropSpeciesRevision

    return CropSpeciesRevision.objects.create(
        species=species,
        actor=actor if getattr(actor, 'is_authenticated', False) else None,
        action=action,
        snapshot=species_snapshot(species),
        changes=changes or {},
        origin_api=origin_api,
    )
