"""Companion planting (Mischkultur): good and bad neighbours of a Kultur.

Every rule lives here, so the API, the spreadsheet import, the planning check
and the crop library bridge resolve neighbours identically. The rules are
documented in docs/crop-companions.md; in short:

- Relations belong to the general crop (Kultur, empty variety). A Sorte uses
  its Kultur's relations: the general crop of its crop species, else the
  general crop with the same name.
- Between two Kulturen a relation is one shared pair, stored once with the
  lower crop id first. A relation to a plant family or to free text belongs to
  one Kultur only.
- In planning, two plans are neighbours when they are on the same bed and
  their occupied periods share at least one day. A bad neighbour is a warning
  and never blocks saving.
"""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable, MutableMapping
from dataclasses import dataclass, field
from datetime import date
from functools import cached_property
from typing import Any

from django.db import transaction
from django.db.models import Q, QuerySet
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from crops.models import CropSpecies
from crops.plant_families import coerce_plant_family_key
from crops.services import find_species_by_common_name
from crops.species_groups import SpeciesGroupIndex
from farm.companion_notes import legacy_note, merge_notes, notes_of, validate_notes
from farm.models import Crop, CropCompanion, EntityRevision, PlantingPlan
from farm.services.crop_inheritance import (
    ensure_general_crop_for_variety,
    find_general_crop,
    get_general_crop,
    lock_crop_project,
)
from farm.utils import normalize_text

KINDS = (CropCompanion.KIND_GOOD, CropCompanion.KIND_BAD)
REASONS = tuple(value for value, _label in CropCompanion.REASON_CHOICES)

# Historical UI labels accepted only in legacy dash/colon cells.
LEGACY_REASON_LABELS = {'competition': ('Konkurrenz', 'Competition', 'Concurrence', 'Competencia'),
 'allelopathy': ('Hemmt das Wachstum',
                 'Inhibits growth',
                 'Inhibe la croissance',
                 'Inhibe el crecimiento'),
 'pest_control': ('Schädlingsabwehr',
                  'Pest control',
                  'Protection contre les ravageurs',
                  'Control de plagas'),
 'soil': ('Bodenverbesserung',
          'Soil improvement',
          'Amélioration du sol',
          'Mejora del suelo'),
 'shared_pests_diseases': ('Gleiche Schädlinge oder Krankheiten',
                           'Shared pests or diseases',
                           'Ravageurs ou maladies communs',
                           'Plagas o enfermedades comunes'),
 'other': ('Sonstiges', 'Other', 'Autre', 'Otro')}


TARGET_CROP = 'crop'
TARGET_SPECIES = 'species'
TARGET_FAMILY = 'family'
TARGET_TEXT = 'text'

MAX_LEGACY_COMPANION_LENGTH = 8_192
MAX_LEGACY_COMPANION_ITEM_WORK = 128
MAX_LEGACY_COMPANION_PASS_LENGTH = 131_072
MAX_LEGACY_COMPANION_PASS_WORK = 2_048
LEGACY_COMPANION_LIMIT_CODE = 'legacy_companion_import_limit'
_LEGACY_DASH = re.compile(r'(?<!\s)\s+[-–]\s+')


def active_relations(project_id: int) -> QuerySet[CropCompanion]:
    """The project's relations whose Kulturen are not soft-deleted."""
    return (
        CropCompanion.objects
        .filter(project_id=project_id, crop__deleted_at__isnull=True)
        .filter(Q(companion_crop__isnull=True) | Q(companion_crop__deleted_at__isnull=True))
        .select_related('crop', 'companion_crop', 'companion_species')
    )


def is_kultur(crop: Crop) -> bool:
    return not (crop.variety or '').strip()


@dataclass
class KulturIndex:
    """Resolves any crop of a project to its Kultur, from one query."""

    by_species: dict[int, int]
    by_name: dict[str, int]
    family_by_id: dict[int, str | None]
    species_by_id: dict[int, int | None] = field(default_factory=dict)

    @classmethod
    def for_project(cls, project_id: int) -> KulturIndex:
        general_crops = (
            Crop.objects
            .filter(project_id=project_id, variety_normalized__isnull=True)
            # Descending, so the lowest primary key wins a tie, as in
            # crop_inheritance.build_general_crop_index.
            .order_by('-pk')
            .values_list('id', 'name_normalized', 'crop_species_id', 'crop_family_id')
        )
        by_species: dict[int, int] = {}
        by_name: dict[str, int] = {}
        family_by_id: dict[int, str | None] = {}
        species_by_id: dict[int, int | None] = {}
        for crop_id, name_normalized, species_id, family_id in general_crops:
            if species_id is not None:
                by_species[species_id] = crop_id
            if name_normalized:
                by_name[name_normalized] = crop_id
            family_by_id[crop_id] = family_id
            species_by_id[crop_id] = species_id
        return cls(
            by_species=by_species,
            by_name=by_name,
            family_by_id=family_by_id,
            species_by_id=species_by_id,
        )

    def kultur_id(self, crop: Crop) -> int | None:
        if is_kultur(crop):
            return crop.id
        if crop.general_crop_id and crop.general_crop_id in self.family_by_id:
            return crop.general_crop_id
        if crop.crop_species_id and crop.crop_species_id in self.by_species:
            return self.by_species[crop.crop_species_id]
        return self.by_name.get(crop.name_normalized or '')

    def existing_kultur_id(self, crop: Crop) -> int | None:
        """The id of the Kultur :func:`find_kultur` finds."""
        if is_kultur(crop):
            return crop.id
        if crop.general_crop_id and crop.general_crop_id in self.family_by_id:
            return crop.general_crop_id
        if crop.crop_species_id:
            return self.by_species.get(crop.crop_species_id)
        return self.by_name.get(crop.name_normalized or '')

    def family(self, crop: Crop) -> str | None:
        """The plant family that counts for a crop: its Kultur's, else its own."""
        kultur_id = self.kultur_id(crop)
        kultur_family = self.family_by_id.get(kultur_id) if kultur_id is not None else None
        return kultur_family or crop.crop_family_id

    def species_id(self, crop: Crop) -> int | None:
        """The crop species that counts for a crop: its own, else its Kultur's."""
        if crop.crop_species_id is not None:
            return crop.crop_species_id
        kultur_id = self.kultur_id(crop)
        return self.species_by_id.get(kultur_id) if kultur_id is not None else None


def find_kultur(crop: Crop) -> Crop | None:
    """The crop's existing Kultur, as :func:`ensure_kultur` finds it; never creates one."""
    if is_kultur(crop):
        return crop
    resolved = get_general_crop(crop)
    if resolved is not None:
        return resolved
    if crop.crop_species_id:
        return None
    return Crop.objects.filter(
        project_id=crop.project_id,
        name_normalized=crop.name_normalized,
        variety_normalized__isnull=True,
    ).first()


@transaction.atomic
def ensure_kultur(crop: Crop) -> Crop:
    """The crop's Kultur, created when its group has none yet."""
    if is_kultur(crop):
        return crop
    lock_crop_project(crop.project_id)
    existing = find_kultur(crop)
    if existing is not None:
        return existing
    return ensure_general_crop_for_variety(crop) or crop


@dataclass(frozen=True)
class CompanionTarget:
    """What one relation points at, seen from a Kultur."""

    type: str
    crop: Crop | None = None
    species: CropSpecies | None = None
    family_key: str | None = None
    text: str = ''


def target_from(relation: CropCompanion, kultur_id: int) -> CompanionTarget:
    """The relation's other side, as seen from ``kultur_id``."""
    if relation.companion_crop_id is not None:
        other = relation.companion_crop if relation.crop_id == kultur_id else relation.crop
        return CompanionTarget(type=TARGET_CROP, crop=other)
    if relation.companion_species_id is not None:
        return CompanionTarget(type=TARGET_SPECIES, species=relation.companion_species)
    if relation.companion_family_id is not None:
        return CompanionTarget(type=TARGET_FAMILY, family_key=relation.companion_family_id)
    return CompanionTarget(type=TARGET_TEXT, text=relation.companion_text)


def relation_kwargs(kultur: Crop, target: CompanionTarget) -> dict[str, Any]:
    """Model fields for a relation of ``kultur`` with ``target``, pairs in canonical order."""
    if target.type == TARGET_CROP and target.crop is not None:
        first, second = sorted((kultur, target.crop), key=lambda crop: crop.id)
        return {'crop': first, 'companion_crop': second}
    if target.type == TARGET_SPECIES and target.species is not None:
        return {'crop': kultur, 'companion_species': target.species}
    if target.type == TARGET_FAMILY:
        return {'crop': kultur, 'companion_family_id': target.family_key}
    return {'crop': kultur, 'companion_text': target.text.strip()}


def find_relation(kultur: Crop, target: CompanionTarget) -> CropCompanion | None:
    return CropCompanion.objects.filter(**relation_kwargs(kultur, target)).first()


# --- Linking free text ----------------------------------------------------------


@transaction.atomic
def link_free_text_companions(project_id: int, names: Iterable[str] | None = None) -> int:
    """Turn free-text neighbours named like a Kultur of the project into links to it.

    A neighbour entered before its crop existed stays free text; once a Kultur
    with that name (in any case) is created or renamed, the entry becomes a
    pair with it. A pair that already exists makes the entry redundant, so it
    is removed. ``names`` limits the run to those Kultur names (one crop
    saved); ``None`` checks every Kultur (the end of an import). Returns how
    many entries changed. Two queries when nothing matches.
    """
    lock_crop_project(project_id)
    wanted = None if names is None else {
        normalize_text(name) for name in names if normalize_text(name)
    }
    if wanted is not None and not wanted:
        return 0
    text_relations = [
        relation for relation in CropCompanion.objects.filter(
            project_id=project_id,
            companion_crop__isnull=True,
            companion_species__isnull=True,
            companion_family__isnull=True,
            crop__deleted_at__isnull=True,
        ).exclude(companion_text='').select_related('crop')
        if wanted is None or normalize_text(relation.companion_text) in wanted
    ]
    if not text_relations:
        return 0
    kulturen = Crop.objects.filter(
        project_id=project_id, variety_normalized__isnull=True, deleted_at__isnull=True,
    )
    if wanted is not None:
        kulturen = kulturen.filter(name_normalized__in=wanted)
    kultur_by_name = {kultur.name_normalized: kultur for kultur in kulturen.order_by('-pk')}
    changed = 0
    for relation in text_relations:
        neighbour = kultur_by_name.get(normalize_text(relation.companion_text))
        if neighbour is None or neighbour.id == relation.crop_id:
            continue
        target = CompanionTarget(type=TARGET_CROP, crop=neighbour)
        mark_library_copies_modified((relation.crop_id, neighbour.id))
        if find_relation(relation.crop, target) is not None:
            _delete_relation(relation, internal=False)
        else:
            _save_relation(
                relation, internal=False, companion_text='',
                **relation_kwargs(relation.crop, target),
            )
        changed += 1
    return changed


# --- Spreadsheet import ---------------------------------------------------------

def _legacy_companion_limit() -> ValidationError:
    return ValidationError(
        'Split legacy companion entries or use a smaller import batch.',
        code=LEGACY_COMPANION_LIMIT_CODE,
    )


@dataclass
class LegacyCompanionImportBudget:
    """Shared across rows and both kinds for one preview or apply pass.

    A request that previews and then applies has at most two passes. Reserve
    lookup work from the syntax before using the resolver so both passes have
    the same charge even if their available crop names differ.
    """

    text_remaining: int = MAX_LEGACY_COMPANION_PASS_LENGTH
    work_remaining: int = MAX_LEGACY_COMPANION_PASS_WORK

    def reserve_text(self, length: int) -> None:
        if length > MAX_LEGACY_COMPANION_LENGTH or length > self.text_remaining:
            raise _legacy_companion_limit()
        self.text_remaining -= length

    def reserve_work(self, work: int) -> None:
        if work > self.work_remaining:
            raise _legacy_companion_limit()
        self.work_remaining -= work


def normalize_import_items(raw: Any, budget: LegacyCompanionImportBudget) -> list[dict[str, Any]]:
    """Validated ``{name, reason, note}`` items from an import row's companion field.

    The frontend parses spreadsheet cells into these items
    (frontend/src/crops/companions.ts); the JSON export writes them as is.
    """
    if not isinstance(raw, list):
        return []
    items: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = item.get('name') or ''
        legacy = item.get('legacy') is True
        if legacy:
            if not isinstance(name, str):
                raise _legacy_companion_limit()
            budget.reserve_text(len(name))
        name = str(name).strip()
        if (len(name) > 200 and not legacy) or len(str(item.get('note') or '')) > 500:
            raise ValidationError('Companion names allow 200 characters and notes allow 500 characters.', code='companion_notes_invalid')
        if not any(char.isalnum() for char in name):
            continue
        reason = item.get('reason')
        items.append({
            'name': name,
            'reason': reason if reason in REASONS else CropCompanion.REASON_OTHER,
            'note': str(item.get('note') or ''),
            **({'notes': _import_notes_map(item['notes'])} if 'notes' in item else {}),
            **({'legacy': True} if legacy else {}),
        })
    return items


def _import_notes_map(value: Any) -> dict[str, str]:
    try:
        return validate_notes(value)
    except ValidationError as error:
        raise ValidationError('Invalid companion note language map.', code='companion_notes_invalid') from error


def resolve_import_items(raw: Any, resolver: CompanionNameResolver) -> tuple[list[dict[str, Any]], list[str]]:
    resolved: list[dict[str, Any]] = []
    warnings: list[str] = []
    budget = resolver.legacy_import_budget
    for item in normalize_import_items(raw, budget):
        if not item.pop('legacy', False):
            resolved.append(item)
            continue
        for entry in _prepare_legacy_entries(item['name'], budget):
            entry_items, warning = _resolve_legacy_entry(item, entry, resolver)
            resolved.extend(entry_items)
            if warning:
                warnings.append(warning)
    return resolved, warnings


@dataclass
class LegacyCompanionEntry:
    text: str
    plain_names: list[str]
    dash_options: list[tuple[list[str], str]]


def _prepare_legacy_entries(
    name: str, budget: LegacyCompanionImportBudget,
) -> list[LegacyCompanionEntry]:
    entries = []
    work = 0
    limit = min(MAX_LEGACY_COMPANION_ITEM_WORK, budget.work_remaining)
    for entry in _legacy_names(name, separators=';'):
        if not any(character.isalnum() for character in entry):
            continue
        plain_names = _legacy_names(entry)
        max_neighbours = max(1, len(plain_names))
        work += 2 * max_neighbours  # Whole entry, then final name resolution.
        dash_options = []
        for match in _LEGACY_DASH.finditer(entry):
            if work >= limit:
                raise _legacy_companion_limit()
            names = _legacy_names(entry[:match.start()])
            # Count alternatives that require parsing even when they have no names.
            work += max(1, len(names))
            dash_options.append((names, entry[match.end():]))
        if work > limit:
            raise _legacy_companion_limit()
        entries.append(LegacyCompanionEntry(entry, plain_names, dash_options))
    budget.reserve_work(work)
    return entries


def _resolve_legacy_entry(
    item: dict[str, Any], entry: LegacyCompanionEntry, resolver: CompanionNameResolver,
) -> tuple[list[dict[str, Any]], str | None]:
    """One ``;``-separated entry of a legacy dash cell: ``Name``, ``A, B`` or ``A, B - Note``.

    The note after the dash belongs only to the name directly before it.
    """
    def resolves(names: list[str]) -> bool:
        return bool(names) and all(
            resolver.resolve(name, create=False).type != TARGET_TEXT for name in names
        )

    plain = {**item, 'note': ''}
    if resolves(entry.plain_names):
        return [{**plain, 'name': name} for name in entry.plain_names], None
    candidates = [(prefix, note) for prefix, note in entry.dash_options if resolves(prefix)]
    if len(candidates) == 1:
        prefix, note = candidates[0]
        reason, note = _legacy_reason(note)
        if len(note) > 500:
            raise ValidationError(
                'Companion notes allow at most 500 characters.', code='companion_notes_invalid',
            )
        noted = {**item, 'name': prefix[-1], 'note': note, 'reason': reason or item['reason']}
        return [*({**plain, 'name': name} for name in prefix[:-1]), noted], None
    if len(entry.text) > 200:
        raise ValidationError(
            'The unresolved companion name exceeds 200 characters; split or correct the group.',
            code='companion_notes_invalid',
        )
    return [{**plain, 'name': entry.text}], entry.text


def _legacy_reason(note: str) -> tuple[str | None, str]:
    label, separator, text = note.partition(':')
    if separator:
        for code, aliases in LEGACY_REASON_LABELS.items():
            if normalize_text(label) in {normalize_text(alias) for alias in aliases}:
                return code, text.lstrip()
    return None, note


def _legacy_names(value: str, separators: str = ',;') -> list[str]:
    names: list[str] = []
    start = 0
    depth = 0
    for index, character in enumerate(value):
        if character in '([':
            depth += 1
        elif character in ')]' and depth:
            depth -= 1
        if character in separators and not depth:
            name = value[start:index].strip()
            if name:
                names.append(name)
            start = index + 1
    name = value[start:].strip()
    if name:
        names.append(name)
    return names


class CompanionNameResolver:
    """Resolves a neighbour's name to a flagged species group, Kultur, family or free text.

    Order: a flagged species group (Sammelart) whose name in any language is
    exactly the given name (wins even when an older project also has a crop
    of that name), then a crop of the project with that name, then a group
    named like the name without a trailing parenthetical (the editor's
    ``Tomate (alle Kulturarten)`` label — after the crop so a crop named
    ``Tomate (Rispe)`` is not swallowed by the group), then the project's
    crops of the crop species the name names (in any language), then a plant
    family (botanical name, translation or synonym), else free text.
    ``create`` makes a missing Kultur for a group that only has Sorten; the
    preview passes ``False`` and never writes.
    """

    def __init__(self, project_id: int, *, extra_names: Iterable[str] = ()) -> None:
        self.project_id = project_id
        self._cache: dict[str, CompanionTarget] = {}
        self._species_groups: SpeciesGroupIndex | None = None
        self.legacy_import_budget = LegacyCompanionImportBudget()
        # Names of rows the import is about to create count as resolvable in
        # the preview, so a neighbour named later in the same file is not
        # reported as unknown.
        self._pending_names = {normalize_text(name) for name in extra_names if normalize_text(name)}

    def _species_group_index(self) -> SpeciesGroupIndex:
        if self._species_groups is None:
            self._species_groups = SpeciesGroupIndex()
        return self._species_groups

    def resolve(self, name: str, *, create: bool) -> CompanionTarget:
        key = f'{int(create)}:{normalize_text(name)}'
        if key not in self._cache:
            self._cache[key] = self._resolve(name, create=create)
        return self._cache[key]

    def _resolve(self, name: str, *, create: bool) -> CompanionTarget:
        groups = self._species_group_index()
        normalized = normalize_text(name)
        group = groups.find_group_by_name(name)
        crop = None if group is not None else self._crop_by_name(normalized)
        pending = not create and normalized in self._pending_names
        if group is None and crop is None and not pending:
            group = groups.find_group_by_name(name, strip_suffix=True)
        if group is not None:
            return CompanionTarget(type=TARGET_SPECIES, species=group)
        crop = crop or self._crop_by_species(name)
        if crop is not None:
            return CompanionTarget(type=TARGET_CROP, crop=ensure_kultur(crop) if create else crop)
        if not create and normalized in self._pending_names:
            return CompanionTarget(type=TARGET_CROP)
        family_key = coerce_plant_family_key(name)
        if family_key:
            return CompanionTarget(type=TARGET_FAMILY, family_key=family_key)
        return CompanionTarget(type=TARGET_TEXT, text=name)

    def _crop_by_name(self, normalized: str | None) -> Crop | None:
        if not normalized:
            return None
        return (
            Crop.objects.filter(project_id=self.project_id, name_normalized=normalized)
            .order_by('variety_normalized', 'id')
            .first()
        )

    def _crop_by_species(self, name: str) -> Crop | None:
        # Looks up crops the project already has, which keep a retired species (#2762).
        species = find_species_by_common_name(name, include_retired=True)
        if species is None:
            return None
        return (
            Crop.objects.filter(project_id=self.project_id, crop_species=species)
            .order_by('variety_normalized', 'id')
            .first()
        )


@dataclass
class CompanionImportReport:
    created: int = 0
    unresolved: list[str] = field(default_factory=list)
    conflicts: list[dict[str, str]] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            'created': self.created,
            'unresolved': sorted(set(self.unresolved)),
            'conflicts': self.conflicts,
        }


def _resolve_row_items(
    resolver: CompanionNameResolver, row: dict[str, Any],
) -> tuple[list[tuple[str, dict[str, Any]]], list[str]]:
    """The row's ``(kind, item)`` neighbours in file order, and its legacy warnings."""
    items: list[tuple[str, dict[str, Any]]] = []
    warnings: list[str] = []
    for kind in KINDS:
        kind_items, kind_warnings = resolve_import_items(row.get(f'{kind}_companions'), resolver)
        items.extend((kind, item) for item in kind_items)
        warnings.extend(kind_warnings)
    return items, warnings


def _companion_preview(
    resolver: CompanionNameResolver, items: list[tuple[str, dict[str, Any]]], warnings: list[str],
) -> dict[str, Any] | None:
    names = [item['name'] for _kind, item in items]
    if not names:
        return None
    unresolved = [
        name for name in names if resolver.resolve(name, create=False).type == TARGET_TEXT
    ]
    return {'count': len(names), 'unresolved': unresolved, **({'warnings': warnings} if warnings else {})}


def preview_row_companions(
    resolver: CompanionNameResolver,
    row: dict[str, Any],
) -> dict[str, Any] | None:
    """Which neighbours of an import row would stay free text."""
    return _companion_preview(resolver, *_resolve_row_items(resolver, row))


class ImportCompanionIndex:
    """An import preview's view of the stored Kulturen and relations, each loaded once.

    Comparing every row's neighbours therefore costs the same for a batch of 3
    rows as for 200: one query for the project's Kulturen and one for its
    relations, both on first use. Resolving a name stays once per distinct
    name, in :class:`CompanionNameResolver`'s cache.
    """

    def __init__(self, project_id: int) -> None:
        self.project_id = project_id
        self._relations = CompanionRelationIndex(project_id)
        self._by_kultur: dict[int, dict[tuple[str, Any], CropCompanion]] = {}
        self.planned_pairs: dict[str, tuple[str, dict[str, str]]] = {}

    @cached_property
    def _kulturen(self) -> KulturIndex:
        return KulturIndex.for_project(self.project_id)

    def kultur_id(self, crop: Crop) -> int | None:
        """The id of the crop's existing Kultur, as :func:`find_kultur` finds it."""
        return self._kulturen.existing_kultur_id(crop)

    def relation(self, kultur_id: int, target: tuple[str, Any]) -> CropCompanion | None:
        """The relation :func:`find_relation` finds between the Kultur and ``target``."""
        if kultur_id not in self._by_kultur:
            stored: dict[tuple[str, Any], CropCompanion] = {}
            for relation in self._relations.relations_of(kultur_id):
                stored.setdefault(_target_identity(target_from(relation, kultur_id)), relation)
            self._by_kultur[kultur_id] = stored
        return self._by_kultur[kultur_id].get(target)


def _target_identity(target: CompanionTarget) -> tuple[str, Any]:
    """What tells one Kultur's relations apart, as :func:`relation_kwargs` stores them."""
    if target.type == TARGET_CROP:
        return TARGET_CROP, target.crop.pk if target.crop is not None else None
    if target.type == TARGET_SPECIES:
        return TARGET_SPECIES, target.species.pk if target.species is not None else None
    if target.type == TARGET_FAMILY:
        return TARGET_FAMILY, target.family_key
    return TARGET_TEXT, target.text.strip()


def preview_import_companions(
    resolver: CompanionNameResolver,
    row: dict[str, Any],
    existing: Crop | None,
    *, index: ImportCompanionIndex, language: str,
    planned_pairs: MutableMapping[str, tuple[str, dict[str, str]]] | None = None,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """:func:`preview_row_companions` plus, for an existing crop, the changes its neighbours make.

    The changes are diff entries under the kind's column (``good_companions``,
    ``bad_companions``): ``add`` for a relation the import creates, and one
    ``update`` per note language whose text the merge changes, with that
    ``language`` and its ``current`` and ``new`` note. A neighbour kept as it
    is and a repeated name are no change. A pair stored with the other kind is
    no change either, as apply keeps it; the preview lists its name under
    ``conflicts`` so the mismatch is not reported as current. A Kultur the
    import would create has no relations yet. Mirrors :func:`_apply_import_item`
    without writing. Callers may share planned crop pairs between rows.
    """
    items, warnings = _resolve_row_items(resolver, row)
    preview = _companion_preview(resolver, items, warnings)
    if existing is None or preview is None:
        return preview, []
    kultur_id = index.kultur_id(existing)
    planned: dict[tuple[Any, ...], tuple[str, dict[str, str]]] = {}
    conflicts: list[str] = []
    planned_conflicts: list[str] = []
    changes: list[dict[str, Any]] = []
    for kind, item in items:
        changes.extend(_import_item_changes(
            index, kultur_id, kind, item, resolver, language, planned, conflicts, planned_pairs,
            planned_conflicts,
        ))
    if conflicts:
        preview['conflicts'] = conflicts
    if planned_conflicts:
        preview['planned_conflicts'] = planned_conflicts
    return preview, changes


def _preview_target(
    index: ImportCompanionIndex, kultur_id: int | None, name: str, resolver: CompanionNameResolver,
) -> tuple[tuple[str, Any] | None, tuple[Any, ...]] | None:
    """The neighbour as apply links it, and its key among planned additions.

    ``None`` for the Kultur itself. A crop neighbour counts by its Kultur and
    has no identity while the import still creates that Kultur.
    """
    target = resolver.resolve(name, create=False)
    if target.type != TARGET_CROP:
        species_id = target.species.pk if target.species is not None else None
        key = (target.type, species_id, target.family_key, normalize_text(target.text))
        return _target_identity(target), key
    target_kultur_id = index.kultur_id(target.crop) if target.crop is not None else None
    if target_kultur_id is not None and target_kultur_id == kultur_id:
        return None
    identity = (TARGET_CROP, target_kultur_id) if target_kultur_id is not None else None
    return identity, (TARGET_CROP, target_kultur_id or normalize_text(name))


def _import_item_changes(
    index: ImportCompanionIndex,
    kultur_id: int | None,
    kind: str,
    item: dict[str, Any],
    resolver: CompanionNameResolver,
    language: str,
    planned: dict[tuple[Any, ...], tuple[str, dict[str, str]]],
    conflicts: list[str],
    planned_pairs: MutableMapping[str, tuple[str, dict[str, str]]] | None,
    planned_conflicts: list[str],
) -> list[dict[str, Any]]:
    resolved = _preview_target(index, kultur_id, item['name'], resolver)
    if resolved is None:
        return []
    identity, key = resolved
    field_name = f'{kind}_companions'
    pair_key = None
    plan: MutableMapping[Any, tuple[str, dict[str, str]]] = planned
    if (
        planned_pairs is not None and kultur_id is not None
        and identity is not None and identity[0] == TARGET_CROP
    ):
        # A crop pair has the same identity from either end.
        first, second = sorted((kultur_id, identity[1]))
        pair_key = f'{first}:{second}'
        plan = planned_pairs
    key = pair_key or key
    state = plan.get(key)
    existing = None
    if kultur_id is not None and identity is not None:
        existing = index.relation(kultur_id, identity)
        if existing is not None and (state is None or state[0] != existing.kind):
            state = (existing.kind, notes_of(existing))
    if state is None:
        plan[key] = (kind, _imported_notes({}, item, language, replace_notes=False))
        return [{
            'field': field_name, 'action': 'add', 'neighbour': item['name'],
            'current': None, 'new': item['name'],
        }]
    stored_kind, current = state
    if stored_kind != kind:
        if pair_key is not None:
            plan[key] = state
            if existing is None:
                planned_conflicts.append(item['name'])
        conflicts.append(item['name'])
        return []
    notes = _imported_notes(current, item, language, replace_notes=False)
    plan[key] = (kind, notes)
    return _note_changes(field_name, item['name'], current, notes, language)


def _note_changes(
    field_name: str, neighbour: str, current: dict[str, str], notes: dict[str, str], language: str,
) -> list[dict[str, Any]]:
    """One ``update`` per note language the import changes, the import's own language first."""
    languages = sorted(
        (code for code in {*current, *notes} if current.get(code) != notes.get(code)),
        key=lambda code: (code != language, code),
    )
    return [
        {
            'field': field_name, 'action': 'update', 'neighbour': neighbour, 'language': code,
            'current': current.get(code, ''), 'new': notes.get(code, ''),
        }
        for code in languages
    ]


def _imported_notes(
    existing: dict[str, str], item: dict[str, Any], language: str, replace_notes: bool,
) -> dict[str, str]:
    """The notes a relation has after an import item; an empty note keeps them unless replacing."""
    patch = dict(item)
    if not patch.get('note') and not replace_notes:
        patch.pop('note', None)
    return merge_notes(existing, patch, language)


@transaction.atomic
def apply_import_companions(
    project_id: int,
    rows: list[tuple[Crop, dict[str, Any]]],
    *, language: str = 'de', replace_notes: bool = False,
) -> CompanionImportReport:
    """Add the neighbours named by imported rows; existing relations are kept.

    Additive: nothing is deleted. A pair that already exists with the other
    kind (or is named both ways in the file) keeps the first one and is
    reported as a conflict.
    """
    lock_crop_project(project_id)
    resolver = CompanionNameResolver(project_id)
    report = CompanionImportReport()
    with transaction.atomic():
        for crop, row in rows:
            kultur = ensure_kultur(crop)
            for kind in KINDS:
                for item in resolve_import_items(row.get(f'{kind}_companions'), resolver)[0]:
                    _apply_import_item(kultur, kind, item, resolver, report, language, replace_notes)
    return report


def _apply_import_item(
    kultur: Crop,
    kind: str,
    item: dict[str, Any],
    resolver: CompanionNameResolver,
    report: CompanionImportReport,
    language: str,
    replace_notes: bool,
) -> None:
    target = resolver.resolve(item['name'], create=True)
    if target.type == TARGET_TEXT:
        report.unresolved.append(item['name'])
    if target.type == TARGET_CROP and target.crop is not None and target.crop.id == kultur.id:
        return
    existing = find_relation(kultur, target)
    if existing is not None:
        existing = CropCompanion.objects.select_for_update().get(pk=existing.pk)
        if existing.kind != kind:
            report.conflicts.append({
                'crop': kultur.name,
                'neighbour': item['name'],
                'kept': existing.kind,
            })
        elif item.get('note') or item.get('notes') or replace_notes:
            notes = _imported_notes(notes_of(existing), item, language, replace_notes)
            if notes != notes_of(existing):
                mark_library_copies_modified([existing.crop_id, existing.companion_crop_id])
                _save_relation(existing, internal=False, notes=notes)
        return
    notes = _imported_notes({}, item, language, replace_notes)
    relation = CropCompanion.objects.create(
        project_id=kultur.project_id,
        kind=kind,
        reason=item['reason'],
        notes=notes,
        note=legacy_note(notes),
        **relation_kwargs(kultur, target),
    )
    _touch_companion_crops((relation.crop_id, relation.companion_crop_id))
    _record_relation(relation, EntityRevision.ACTION_CREATED, internal=False)
    report.created += 1


# --- Crop library ---------------------------------------------------------------
# The library knows no projects: a published neighbour names a crop species or a
# plant family, never a project crop (docs/crop-library-architecture.md §3).


class CompanionRelationIndex:
    """Every active relation of a project by Kultur, loaded on first use.

    The crop list and library list serializers attach one per request to the
    crops they render (:func:`attach_relation_index`), so comparing a Kultur's
    neighbours with its library entry costs one query for the whole list.
    """

    def __init__(self, project_id: int) -> None:
        self.project_id = project_id
        self._by_kultur: dict[int, list[CropCompanion]] | None = None

    def relations_of(self, kultur_id: int) -> list[CropCompanion]:
        if self._by_kultur is None:
            by_kultur: dict[int, list[CropCompanion]] = defaultdict(list)
            for relation in active_relations(self.project_id):
                by_kultur[relation.crop_id].append(relation)
                if relation.companion_crop_id is not None:
                    by_kultur[relation.companion_crop_id].append(relation)
            self._by_kultur = by_kultur
        return self._by_kultur.get(kultur_id, [])


_RELATION_INDEX_ATTR = '_companion_relation_index'


def attach_relation_index(crop: Crop, index: CompanionRelationIndex) -> Crop:
    setattr(crop, _RELATION_INDEX_ATTR, index)
    return crop


def kultur_relations(kultur: Crop) -> list[CropCompanion]:
    """The Kultur's relations, from both sides of a pair."""
    index: CompanionRelationIndex | None = getattr(kultur, _RELATION_INDEX_ATTR, None)
    if index is not None and index.project_id == kultur.project_id:
        return index.relations_of(kultur.id)
    return list(
        active_relations(kultur.project_id).filter(Q(crop=kultur) | Q(companion_crop=kultur)),
    )


def canonical_library_items(items: Iterable[Any] | None) -> list[dict[str, Any]]:
    """Library neighbour items with every default filled in, in one stable order.

    Both sides of a comparison go through here, so a missing ``note`` or an
    item order does not read as a difference.
    """
    canonical: list[dict[str, Any]] = []
    for item in items or []:
        if not isinstance(item, dict) or item.get('kind') not in KINDS:
            continue
        family = item.get('family') or None
        species = None if family else item.get('species') or None
        if family is None and species is None:
            continue
        canonical.append({
            'species': species,
            'species_name': '' if family else str(item.get('species_name') or '').strip(),
            'family': family,
            'kind': item['kind'],
            'reason': (
                item['reason'] if item.get('reason') in REASONS else CropCompanion.REASON_OTHER
            ),
            'note': notes_of(item).get('de', ''),
            **({'notes': notes_of(item)} if notes_of(item) else {}),
        })
    canonical.sort(key=lambda entry: (
        entry['kind'], entry['family'] or '', entry['species'] or 0, entry['reason'], entry['note'],
    ))
    return canonical


@dataclass(frozen=True)
class LibraryCompanionView:
    """A Kultur's neighbours as its library entry holds them."""

    items: list[dict[str, Any]]
    # The relations behind ``items``: the ones a pull from the library replaces.
    relation_ids: list[int]
    # Relations the library cannot hold (free text, a Kultur without a species).
    skipped: int


def _library_item_for_relation(
    relation: CropCompanion,
    kultur_id: int,
    names_by_species: dict[int, str],
    species_by_name: dict[str, int],
) -> tuple[dict[str, Any] | None, int | None, bool]:
    """Convert one relation to a library item plus ``(species_id, is_species_target)``."""
    target = target_from(relation, kultur_id)
    notes = notes_of(relation)
    detail = {
        'kind': relation.kind,
        'reason': relation.reason,
        'note': notes.get('de', ''),
        **({'notes': notes} if notes else {}),
    }
    if target.type == TARGET_FAMILY:
        item = {'species': None, 'species_name': '', 'family': target.family_key, **detail}
        return item, None, False
    species_id: int | None = None
    fallback_name = ''
    is_species_target = False
    if target.type == TARGET_SPECIES and target.species is not None:
        species_id = target.species.pk
        fallback_name = target.species.name
        is_species_target = True
    elif target.type == TARGET_CROP and target.crop is not None:
        species_id = target.crop.crop_species_id
        fallback_name = target.crop.name
    elif target.type == TARGET_TEXT:
        species_id = species_by_name.get(normalize_text(target.text))
        fallback_name = target.text
    if species_id is None:
        return None, None, False
    item = {
        'species': species_id,
        'species_name': names_by_species.get(species_id) or fallback_name,
        'family': None,
        **detail,
    }
    return item, species_id, is_species_target


def library_companion_view(
    kultur: Crop, entry_items: Iterable[Any] | None = (),
) -> LibraryCompanionView:
    """The Kultur's neighbours as library items, measured against ``entry_items``.

    A neighbouring Kultur is shared through its crop species, a flagged
    species group through its group species, and a family as is.
    ``entry_items`` are the linked entry's current neighbours: a species
    neighbour takes the name stored there, and a free-text neighbour named like
    one of them counts as that species (it is what importing a species the
    project has no Kultur for leaves behind). Other free text and Kulturen
    without a species stay in the project.
    """
    entry = canonical_library_items(entry_items)
    names_by_species = {item['species']: item['species_name'] for item in entry if item['species']}
    species_by_name = {
        normalize_text(item['species_name']): item['species']
        for item in entry if item['species'] and normalize_text(item['species_name'])
    }
    family_items: list[dict[str, Any]] = []
    species_items: dict[int, tuple[bool, dict[str, Any]]] = {}
    relation_ids: list[int] = []
    skipped = 0
    for relation in kultur_relations(kultur):
        item, species_id, is_species_target = _library_item_for_relation(
            relation, kultur.id, names_by_species, species_by_name,
        )
        if item is None:
            skipped += 1
            continue
        relation_ids.append(relation.id)
        if species_id is None:
            family_items.append(item)
        elif species_id not in species_items or (
            # A crop pair (or free text naming the species) is more specific
            # than a species-group relation onto the same species and wins.
            species_items[species_id][0] and not is_species_target
        ):
            species_items[species_id] = (is_species_target, item)
    items = [*family_items, *(entry_item for _pref, entry_item in species_items.values())]
    return LibraryCompanionView(
        items=canonical_library_items(items), relation_ids=relation_ids, skipped=skipped,
    )


def library_companions(
    kultur: Crop, entry_items: Iterable[Any] | None = (),
) -> tuple[list[dict[str, Any]], int]:
    """The Kultur's neighbours as library items, and how many cannot be shared."""
    view = library_companion_view(kultur, entry_items)
    return view.items, view.skipped


def entry_companions_for(kultur: Crop, entry_items: Iterable[Any] | None) -> list[dict[str, Any]]:
    """An entry's neighbours as ``kultur`` can hold them: never the Kultur's own species."""
    return [
        item for item in canonical_library_items(entry_items)
        if item['species'] is None or item['species'] != kultur.crop_species_id
    ]


@transaction.atomic
def replace_library_companions(kultur: Crop, entry_items: Iterable[Any] | None) -> bool:
    """Make the Kultur's shareable neighbours exactly the entry's; returns whether anything changed.

    "Take the library's value" for neighbours: the relations the library can
    hold are replaced, free text and Kulturen without a species stay. A pair
    that is removed is gone from the other Kultur as well, because a pair is
    shared (docs/crop-companions.md).
    """
    lock_crop_project(kultur.project_id)
    entry = entry_companions_for(kultur, entry_items)
    view = library_companion_view(kultur, entry)
    if view.items == entry:
        return False
    species_groups = SpeciesGroupIndex()
    with transaction.atomic():
        touched = {kultur.pk}
        for first, second in CropCompanion.objects.filter(pk__in=view.relation_ids).values_list(
            'crop_id', 'companion_crop_id',
        ):
            touched.update((first, second))
        keep_ids = set()
        for item in entry:
            target = _library_item_target(kultur, item, species_groups=species_groups)
            existing = find_relation(kultur, target) if target else None
            if existing is not None:
                existing = CropCompanion.objects.select_for_update().get(pk=existing.pk)
                keep_ids.add(existing.pk)
                notes = {**notes_of(existing), **notes_of(item)}
                _save_relation(existing, kind=item['kind'], reason=item['reason'], notes=notes)
        removed = CropCompanion.objects.filter(pk__in=view.relation_ids).exclude(pk__in=keep_ids)
        for relation in removed:
            _delete_relation(relation)
        apply_library_companions(kultur, entry, species_groups=species_groups)
        _touch_companion_crops(touched)
    return True


def _record_relation(
    relation: CropCompanion,
    action: str,
    *,
    previous: dict[str, Any] | None = None,
    snapshot: dict[str, Any] | None = None,
    display_name: str | None = None,
    internal: bool = True,
) -> None:
    """Record the relation after-image or, for a deletion, its prior state.

    Library writes are internal to the closing crop revision. Direct import
    and relinking writes can serve as the latest project version themselves.
    """
    from farm.history import (
        _diff_changed_fields,
        _entity_display_name,
        _serialize_instance,
        record_entity_revision,
    )

    current = snapshot if snapshot is not None else _serialize_instance(relation)
    if action == EntityRevision.ACTION_CREATED:
        changed = [EntityRevision.ACTION_CREATED]
    elif action == EntityRevision.ACTION_DELETED:
        changed = []
    else:
        changed = _diff_changed_fields(previous or {}, current)
    record_entity_revision(
        project=relation.project,
        entity_type='crop_companion',
        object_id=relation.pk,
        action=action,
        snapshot={**current, '_project_version_internal': True} if internal else current,
        display_name=display_name if display_name is not None else _entity_display_name(relation),
        changed_fields=changed,
    )


def _save_relation(relation: CropCompanion, *, internal: bool = True, **values: Any) -> None:
    """Save changed relation values (notes keep their legacy ``note`` copy) with history."""
    from farm.history import _serialize_instance

    if 'notes' in values:
        values['note'] = legacy_note(values['notes'])
    changed = [name for name, value in values.items() if getattr(relation, name) != value]
    if not changed:
        return
    previous = _serialize_instance(relation)
    for name in changed:
        setattr(relation, name, values[name])
    relation.save(update_fields=[*changed, 'updated_at'])
    _record_relation(relation, EntityRevision.ACTION_UPDATED, previous=previous, internal=internal)


def _delete_relation(relation: CropCompanion, *, internal: bool = True) -> None:
    from farm.history import _entity_display_name, _serialize_instance

    relation_id, snapshot = relation.pk, _serialize_instance(relation)
    display_name = _entity_display_name(relation)
    relation.delete()
    relation.pk = relation_id
    _record_relation(
        relation, EntityRevision.ACTION_DELETED, snapshot=snapshot, display_name=display_name,
        internal=internal,
    )


def _touch_companion_crops(kultur_ids: Iterable[int | None]) -> None:
    """Companion-only changes invalidate a crop's comparison timestamp too."""
    Crop.objects.filter(pk__in={pk for pk in kultur_ids if pk is not None}).update(
        updated_at=timezone.now(),
    )


def mark_library_copies_modified(kultur_ids: Iterable[int | None], *, user_name: str = '') -> None:
    """Flag linked Kulturen whose neighbours were edited as changed locally.

    Neighbours are rows of their own, so ``Crop.save``'s divergence check never
    sees them; without the flag a publish would report "nothing to contribute".
    """
    from farm.history.records import (
        _entity_display_name,
        _serialize_instance,
        internal_project_versions,
        record_entity_revision,
    )

    ids = {kultur_id for kultur_id in kultur_ids if kultur_id is not None}
    if ids:
        _touch_companion_crops(ids)
        changed_ids = list(Crop.objects.filter(
            pk__in=ids, source_public_crop__isnull=False, variety_normalized__isnull=True,
            is_modified_from_source=False,
        ).values_list('pk', flat=True))
        changed_crops = Crop.objects.filter(pk__in=changed_ids)
        changed_crops.update(is_modified_from_source=True)
        with internal_project_versions():
            for crop in changed_crops.select_related('project').order_by('pk'):
                record_entity_revision(
                    project=crop.project, entity_type='crop', object_id=crop.pk,
                    action=EntityRevision.ACTION_UPDATED, snapshot=_serialize_instance(crop),
                    display_name=_entity_display_name(crop),
                    changed_fields=['is_modified_from_source'], user_name=user_name,
                )


@transaction.atomic
def apply_library_companions(
    kultur: Crop,
    items: Iterable[dict[str, Any]],
    *,
    species_groups: SpeciesGroupIndex | None = None,
) -> int:
    """Add a library entry's neighbours to a project Kultur; returns how many were added.

    A flagged species group becomes a ``companion_species`` relation that
    resolves for every member crop in the project; a regular species becomes
    the project's Kultur of that species, else free text with the name the
    entry carries; existing relations are kept.
    """
    lock_crop_project(kultur.project_id)
    groups = species_groups or SpeciesGroupIndex()
    touched: set[int | None] = set()
    added = 0
    for item in items:
        kind = item.get('kind')
        if kind not in KINDS:
            continue
        target = _library_item_target(kultur, item, species_groups=groups)
        if target is None or (target.crop is not None and target.crop.id == kultur.id):
            continue
        existing = find_relation(kultur, target)
        if existing is not None:
            if existing.kind == kind:
                with transaction.atomic():
                    existing = CropCompanion.objects.select_for_update().get(pk=existing.pk)
                    notes = {**notes_of(item), **notes_of(existing)}
                    if notes != notes_of(existing):
                        _save_relation(existing, notes=notes)
                        touched.update((existing.crop_id, existing.companion_crop_id))
            continue
        relation = CropCompanion.objects.create(
            project_id=kultur.project_id,
            kind=kind,
            reason=item['reason'] if item.get('reason') in REASONS else CropCompanion.REASON_OTHER,
            note=notes_of(item).get('de', '')[:500],
            notes=notes_of(item),
            **relation_kwargs(kultur, target),
        )
        _record_relation(relation, EntityRevision.ACTION_CREATED)
        touched.update((kultur.pk, target.crop.pk if target.crop is not None else None))
        added += 1
    _touch_companion_crops(touched)
    return added


def _library_item_target(
    kultur: Crop,
    item: dict[str, Any],
    *,
    species_groups: SpeciesGroupIndex | None = None,
) -> CompanionTarget | None:
    family_key = item.get('family')
    if family_key:
        resolved = coerce_plant_family_key(family_key)
        return CompanionTarget(type=TARGET_FAMILY, family_key=resolved) if resolved else None
    species_id = item.get('species')
    if species_id:
        groups = species_groups or SpeciesGroupIndex()
        group = groups.group_by_id(species_id)
        if group is not None:
            return CompanionTarget(type=TARGET_SPECIES, species=group)
        neighbour = find_general_crop(kultur.project_id, species_id)
        if neighbour is not None:
            return CompanionTarget(type=TARGET_CROP, crop=neighbour)
    name = str(item.get('species_name') or '').strip()[:200]
    return CompanionTarget(type=TARGET_TEXT, text=name) if name else None


# --- Planning check -------------------------------------------------------------


@dataclass(frozen=True)
class CompanionFinding:
    """Another plan on the same bed, in the same period, that is a listed neighbour."""

    kind: str
    reason: str
    note: str
    other_plan_id: int
    other_crop_id: int
    other_crop_label: str
    other_start: date
    other_end: date
    via_family_key: str | None = None
    via_species_group_id: int | None = None
    via_species_group_name: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            'kind': self.kind,
            'reason': self.reason,
            'note': self.note,
            'other_plan_id': self.other_plan_id,
            'other_crop_id': self.other_crop_id,
            'other_crop_label': self.other_crop_label,
            'other_start': self.other_start.isoformat(),
            'other_end': self.other_end.isoformat(),
            'via_family_key': self.via_family_key,
            'via_species_group_id': self.via_species_group_id,
            'via_species_group_name': self.via_species_group_name,
        }


@dataclass(frozen=True)
class _Occupancy:
    plan_id: int | None
    bed_id: int
    crop: Crop
    start: date
    end: date


def _plan_end(plan: PlantingPlan) -> date | None:
    if plan.planting_date is None:
        return None
    end = plan.occupancy_end_date
    return end if end >= plan.planting_date else plan.planting_date


class CompanionService:
    """Loads one project's relations and bed occupancies once and checks plans.

    A list response therefore costs a constant number of queries, whatever its
    length (pinned in farm/tests/test_api_query_counts.py).
    """

    def __init__(
        self,
        project_id: int,
        *,
        language: str | None = None,
        region: str | None = None,
    ) -> None:
        self.project_id = project_id
        self.language = language
        self.region = region
        self._kultur_index: KulturIndex | None = None
        self._crop_pairs: dict[tuple[int, int], CropCompanion] | None = None
        self._species_relations: dict[int, list[CropCompanion]] | None = None
        self._family_relations: dict[int, list[CropCompanion]] | None = None
        self._by_bed: dict[int, list[_Occupancy]] | None = None
        self._species_groups: SpeciesGroupIndex | None = None
        self._group_by_species_id: dict[int, CropSpecies | None] | None = None

    @property
    def kultur_index(self) -> KulturIndex:
        if self._kultur_index is None:
            self._kultur_index = KulturIndex.for_project(self.project_id)
        return self._kultur_index

    def _load_relations(self) -> None:
        if self._crop_pairs is not None:
            return
        pairs: dict[tuple[int, int], CropCompanion] = {}
        species_rels: dict[int, list[CropCompanion]] = defaultdict(list)
        families: dict[int, list[CropCompanion]] = defaultdict(list)
        for relation in active_relations(self.project_id):
            if relation.companion_crop_id is not None:
                pairs[(relation.crop_id, relation.companion_crop_id)] = relation
            elif relation.companion_species_id is not None:
                species_rels[relation.crop_id].append(relation)
            elif relation.companion_family_id is not None:
                families[relation.crop_id].append(relation)
        self._crop_pairs = pairs
        self._species_relations = dict(species_rels)
        self._family_relations = dict(families)

    def _load_occupancies(self) -> dict[int, list[_Occupancy]]:
        if self._by_bed is None:
            plans = (
                PlantingPlan.objects
                .filter(
                    project_id=self.project_id,
                    bed__isnull=False,
                    crop__isnull=False,
                    planting_date__isnull=False,
                    crop__deleted_at__isnull=True,
                )
                .select_related('crop')
            )
            by_bed: dict[int, list[_Occupancy]] = defaultdict(list)
            for plan in plans:
                by_bed[plan.bed_id].append(_Occupancy(
                    plan_id=plan.pk,
                    bed_id=plan.bed_id,
                    crop=plan.crop,
                    start=plan.planting_date,
                    end=_plan_end(plan),
                ))
            self._by_bed = dict(by_bed)
        return self._by_bed

    def _ensure_species_groups(self) -> dict[int, CropSpecies | None]:
        """Build species_id -> flagged group map once, only when species relations exist."""
        if self._group_by_species_id is not None:
            return self._group_by_species_id
        groups = SpeciesGroupIndex()
        self._species_groups = groups
        mapping: dict[int, CropSpecies | None] = {}
        if groups.has_groups():
            for group_id in groups.group_ids():
                group = groups.group_by_id(group_id)
                for member_id in groups.member_species_ids(group_id):
                    mapping[member_id] = group
        self._group_by_species_id = mapping
        return mapping

    def _group_for_crop(self, crop: Crop) -> CropSpecies | None:
        species_id = self.kultur_index.species_id(crop)
        if species_id is None:
            return None
        return self._ensure_species_groups().get(species_id)

    def has_relations(self) -> bool:
        self._load_relations()
        return (
            bool(self._crop_pairs)
            or bool(self._species_relations)
            or bool(self._family_relations)
        )

    def check(
        self,
        *,
        crop: Crop,
        bed_id: int | None,
        start: date | None,
        end: date | None,
        exclude_plan_id: int | None = None,
    ) -> list[CompanionFinding]:
        """Neighbour findings for a (possibly unsaved) plan of ``crop`` on ``bed_id``."""
        if bed_id is None or start is None or not self.has_relations():
            return []
        end = end if end is not None and end >= start else start
        kultur_id = self.kultur_index.kultur_id(crop)
        findings: list[CompanionFinding] = []
        for other in self._load_occupancies().get(bed_id, []):
            if exclude_plan_id is not None and other.plan_id == exclude_plan_id:
                continue
            if other.start > end or start > other.end:
                continue
            findings.extend(self._pair_findings(crop, kultur_id, other))
        findings.sort(key=lambda found: (found.kind != CropCompanion.KIND_BAD, found.other_start))
        return findings

    def check_plan(self, plan: PlantingPlan) -> list[CompanionFinding]:
        if plan.crop is None:
            return []
        return self.check(
            crop=plan.crop,
            bed_id=plan.bed_id,
            start=plan.planting_date,
            end=_plan_end(plan),
            exclude_plan_id=plan.pk,
        )

    def _species_relations_of(
        self, kultur_id: int | None, group_id: int | None,
    ) -> list[CropCompanion]:
        if kultur_id is None or group_id is None or not self._species_relations:
            return []
        return [
            relation for relation in self._species_relations.get(kultur_id, [])
            if relation.companion_species_id == group_id
        ]

    def _family_relations_of(
        self, kultur_id: int | None, family: str | None,
    ) -> list[CropCompanion]:
        if kultur_id is None or not family:
            return []
        return [
            relation for relation in self._family_relations.get(kultur_id, [])
            if relation.companion_family_id == family
        ]

    def _finding_from(
        self,
        relation: CropCompanion,
        other: _Occupancy,
        *,
        family_key: str | None = None,
        group: CropSpecies | None = None,
    ) -> CompanionFinding:
        group_name = (
            group.localized_name(self.language, self.region)[0]
            if group is not None
            else None
        )
        return CompanionFinding(
            kind=relation.kind,
            reason=relation.reason,
            note=relation.note,
            other_plan_id=other.plan_id,
            other_crop_id=other.crop.id,
            other_crop_label=str(other.crop),
            other_start=other.start,
            other_end=other.end,
            via_family_key=family_key,
            via_species_group_id=group.pk if group is not None else None,
            via_species_group_name=group_name,
        )

    def _species_group_findings(
        self,
        crop: Crop,
        kultur_id: int | None,
        other: _Occupancy,
        other_kultur_id: int | None,
    ) -> list[CompanionFinding]:
        if not self._species_relations:
            return []
        findings: list[CompanionFinding] = []
        other_group = self._group_for_crop(other.crop)
        if other_group is not None:
            for relation in self._species_relations_of(kultur_id, other_group.pk):
                findings.append(self._finding_from(relation, other, group=other_group))
        if other_kultur_id != kultur_id:
            own_group = self._group_for_crop(crop)
            if own_group is not None:
                for relation in self._species_relations_of(other_kultur_id, own_group.pk):
                    findings.append(self._finding_from(relation, other, group=own_group))
        return findings

    def _pair_findings(
        self,
        crop: Crop,
        kultur_id: int | None,
        other: _Occupancy,
    ) -> list[CompanionFinding]:
        """Resolve neighbour relations with precedence: crop pair > species group > plant family."""
        other_kultur_id = self.kultur_index.kultur_id(other.crop)
        if kultur_id is not None and other_kultur_id is not None and kultur_id != other_kultur_id:
            pair = self._crop_pairs.get(tuple(sorted((kultur_id, other_kultur_id))))
            if pair is not None:
                return [self._finding_from(pair, other)]

        group_findings = self._species_group_findings(crop, kultur_id, other, other_kultur_id)
        if group_findings:
            return group_findings

        other_family = self.kultur_index.family(other.crop)
        own_family = self.kultur_index.family(crop)
        findings = [
            self._finding_from(relation, other, family_key=other_family)
            for relation in self._family_relations_of(kultur_id, other_family)
        ]
        if other_kultur_id != kultur_id:
            # The same Kultur on both plans would report its family relation twice.
            findings.extend(
                self._finding_from(relation, other, family_key=own_family)
                for relation in self._family_relations_of(other_kultur_id, own_family)
            )
        return findings
