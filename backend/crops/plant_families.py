"""Vascular plant-family catalogue and the rules that map free text onto it.

The list is global master data (see :class:`crops.models.PlantFamily`): it is
populated from the pinned CC0 World Flora Online (WFO) vascular plant-family
snapshot in ``backend/crops/data/vascular_plant_families.json``, shared by
project crops and the public crop library, and never user-editable as free
text. The accepted botanical name is the stable primary key.

``PLANT_FAMILY_SEED_DATA`` and :func:`seed_plant_families` are preserved for
historical migration ``crops.0019_plant_family``. Current installations and
migration ``crops.0023_expand_vascular_plant_families`` use
:func:`sync_vascular_plant_families`, which is idempotent and preserves
existing family metadata, rotation defaults, and translations.

``default_rotation_break_years`` keeps the existing initial reference values
on the original 16 families (still to be verified against LfL Bayern / Bio
Austria through the crop-data workflow) and stays ``None`` (unknown) on newly
imported families unless agronomically justified.

:func:`resolve_plant_family_key` is the deterministic mapping rule for free
text and spreadsheet/library imports.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

VASCULAR_PLANT_FAMILIES_PATH = (
    Path(__file__).resolve().parent / 'data' / 'vascular_plant_families.json'
)


@dataclass(frozen=True)
class PlantFamilySeed:
    """One plant-family catalogue entry with display names and mapping aliases."""

    botanical_name: str
    names: dict[str, str]
    default_rotation_break_years: int | None
    # Additional spellings that unambiguously mean this family: historical
    # botanical synonyms, common vernacular names, and older groupings.
    aliases: tuple[str, ...] = field(default_factory=tuple)
    wfo_id: str = ''
    phylum: str = ''
    common: bool = False


@dataclass(frozen=True)
class PlantFamilySyncStats:
    """Counts produced by :func:`sync_vascular_plant_families`."""

    families_created: int
    families_existing: int
    translations_created: int
    translations_existing: int

    @property
    def has_changes(self) -> bool:
        return self.families_created > 0 or self.translations_created > 0


# Frozen 16-family starter list used by historical migration crops.0019.
PLANT_FAMILY_SEED_DATA: tuple[PlantFamilySeed, ...] = (
    PlantFamilySeed(
        'Brassicaceae',
        {'de': 'Kreuzblütler', 'en': 'Cabbage family'},
        4,
        (
            'Cruciferae', 'Kreuzblütengewächse', 'Kreuzblütlergewächse', 'Kohlgewächse',
            'Kreuzblüter', 'Brassicas', 'Brassica family', 'Crucifers', 'Mustard family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Solanaceae',
        {'de': 'Nachtschattengewächse', 'en': 'Nightshade family'},
        3,
        ('Nachtschatten', 'Nightshades', 'Potato family'),
        common=True,
    ),
    PlantFamilySeed(
        'Apiaceae',
        {'de': 'Doldenblütler', 'en': 'Carrot family'},
        3,
        (
            'Umbelliferae', 'Doldengewächse', 'Doldenblütengewächse', 'Umbellifers',
            'Parsley family', 'Celery family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Amaryllidaceae',
        {'de': 'Lauchgewächse', 'en': 'Onion family'},
        3,
        (
            'Alliaceae', 'Zwiebelgewächse', 'Amaryllisgewächse', 'Allium', 'Alliums',
            'Allium family', 'Amaryllis family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Fabaceae',
        {'de': 'Hülsenfrüchtler', 'en': 'Legume family'},
        3,
        (
            'Leguminosae', 'Papilionaceae', 'Leguminosen', 'Hülsenfrüchte',
            'Schmetterlingsblütler', 'Schmetterlingsblütengewächse', 'Legumes',
            'Pea family', 'Bean family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Amaranthaceae',
        {'de': 'Fuchsschwanzgewächse', 'en': 'Amaranth family'},
        3,
        common=True,
    ),
    PlantFamilySeed(
        'Cucurbitaceae',
        {'de': 'Kürbisgewächse', 'en': 'Gourd family'},
        2,
        ('Cucurbits', 'Cucumber family', 'Squash family', 'Pumpkin family'),
        common=True,
    ),
    PlantFamilySeed(
        'Asteraceae',
        {'de': 'Korbblütler', 'en': 'Daisy family'},
        2,
        (
            'Compositae', 'Korbblütengewächse', 'Composites', 'Aster family',
            'Sunflower family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Poaceae',
        {'de': 'Süßgräser', 'en': 'Grass family'},
        None,
        ('Gramineae', 'Gräser', 'Grasses'),
        common=True,
    ),
    PlantFamilySeed(
        'Lamiaceae',
        {'de': 'Lippenblütler', 'en': 'Mint family'},
        None,
        ('Labiatae', 'Lippenblütengewächse'),
        common=True,
    ),
    PlantFamilySeed(
        'Caprifoliaceae',
        {'de': 'Geißblattgewächse (Feldsalat)', 'en': "Honeysuckle family (lamb's lettuce)"},
        None,
        (
            'Valerianaceae', 'Geißblattgewächse', 'Baldriangewächse', 'Honeysuckle family',
            'Valerian family',
        ),
        common=True,
    ),
    PlantFamilySeed(
        'Boraginaceae',
        {'de': 'Raublattgewächse', 'en': 'Borage family'},
        None,
        ('Borretschgewächse',),
        common=True,
    ),
    PlantFamilySeed(
        'Polygonaceae',
        {'de': 'Knöterichgewächse', 'en': 'Knotweed family'},
        None,
        ('Buckwheat family',),
        common=True,
    ),
    PlantFamilySeed(
        'Malvaceae',
        {'de': 'Malvengewächse', 'en': 'Mallow family'},
        None,
        common=True,
    ),
    PlantFamilySeed(
        'Montiaceae',
        {'de': 'Quellkrautgewächse', 'en': "Miner's lettuce family"},
        None,
        ('Montia family',),
        common=True,
    ),
    PlantFamilySeed(
        'Tropaeolaceae',
        {'de': 'Kapuzinerkressengewächse', 'en': 'Nasturtium family'},
        None,
        common=True,
    ),
)

LEGACY_PLANT_FAMILY_NAMES: frozenset[str] = frozenset(
    seed.botanical_name for seed in PLANT_FAMILY_SEED_DATA
)


@lru_cache(maxsize=1)
def load_vascular_plant_family_source() -> dict[str, Any]:
    """Load the pinned WFO vascular plant-family catalogue JSON from disk."""
    return json.loads(VASCULAR_PLANT_FAMILIES_PATH.read_text(encoding='utf-8'))


@lru_cache(maxsize=1)
def load_vascular_plant_families() -> tuple[PlantFamilySeed, ...]:
    """Return every accepted vascular plant family from the pinned WFO snapshot."""
    payload = load_vascular_plant_family_source()
    return tuple(
        PlantFamilySeed(
            botanical_name=entry['botanical_name'],
            names=dict(entry.get('translations') or {}),
            default_rotation_break_years=entry.get('default_rotation_break_years'),
            aliases=tuple(entry.get('aliases') or ()),
            wfo_id=entry.get('wfo_id', ''),
            phylum=entry.get('phylum', ''),
            common=bool(entry.get('common', False)),
        )
        for entry in payload['families']
    )


VASCULAR_PLANT_FAMILY_DATA: tuple[PlantFamilySeed, ...] = load_vascular_plant_families()

PLANT_FAMILY_BOTANICAL_NAMES: tuple[str, ...] = tuple(
    entry.botanical_name for entry in VASCULAR_PLANT_FAMILY_DATA
)

COMMON_PLANT_FAMILY_NAMES: frozenset[str] = frozenset(
    entry.botanical_name for entry in VASCULAR_PLANT_FAMILY_DATA if entry.common
)

_UMLAUT_REPLACEMENTS = str.maketrans({'ä': 'ae', 'ö': 'oe', 'ü': 'ue'})
_PART_SEPARATORS = re.compile(r'[()\[\]/,;|]+')
_EDGE_PUNCTUATION = '"\'„“”‚‘’`.:-–— '


def normalize_plant_family_label(value: str | None) -> str:
    """Comparison key for a family spelling.

    Case-insensitive, whitespace-insensitive, umlaut-insensitive, and
    diacritic-insensitive, so "Kreuzblütler", " kreuzbluetler ", "Crucifères",
    and "cruciferes" normalize cleanly.
    """
    text = ' '.join((value or '').split()).casefold()
    text = text.translate(_UMLAUT_REPLACEMENTS)
    text = ''.join(
        char for char in unicodedata.normalize('NFD', text) if unicodedata.category(char) != 'Mn'
    )
    return text.strip(_EDGE_PUNCTUATION)


def _build_alias_index() -> dict[str, str]:
    index: dict[str, str] = {}
    for entry in VASCULAR_PLANT_FAMILY_DATA:
        spellings = (entry.botanical_name, *entry.names.values(), *entry.aliases)
        for spelling in spellings:
            key = normalize_plant_family_label(spelling)
            existing = index.get(key)
            if existing is not None and existing != entry.botanical_name:
                raise ValueError(f'Ambiguous plant family alias: {spelling!r}')
            index[key] = entry.botanical_name
    return index


PLANT_FAMILY_ALIAS_INDEX: dict[str, str] = _build_alias_index()


def resolve_plant_family_key(value: str | None) -> str | None:
    """The botanical name a free-text family value means, or ``None``.

    The whole value is matched first. Failing that, a compound value such as
    "Kreuzblütler (Brassicaceae)" or "Kohlgewächse / Cruciferae" is split into
    parts; it resolves only when every part names the same family, so a mixed
    or partly unknown value ("Nachtschatten / Kürbis") is never guessed.
    """
    key = normalize_plant_family_label(value)
    if not key:
        return None
    direct = PLANT_FAMILY_ALIAS_INDEX.get(key)
    if direct is not None:
        return direct
    part_keys = [
        part_key
        for part in _PART_SEPARATORS.split(key)
        if (part_key := normalize_plant_family_label(part))
    ]
    matches = {PLANT_FAMILY_ALIAS_INDEX.get(part_key) for part_key in part_keys}
    if len(part_keys) < 2 or len(matches) != 1:
        return None
    return matches.pop()


def load_plant_family_default_breaks() -> dict[str, int | None]:
    """Botanical name → ``default_rotation_break_years`` for every stored family."""
    from crops.models import PlantFamily

    return dict(PlantFamily.objects.values_list('botanical_name', 'default_rotation_break_years'))


def coerce_plant_family_key(value: str | None) -> str | None:
    """A stored family key for ``value``: an existing botanical name, else its mapping.

    For values written before the plant-family list existed (old public-crop
    version snapshots, history entries) and spreadsheet/library imports:
    1. A stored botanical name matches case-insensitively.
    2. Static catalogue names, attested translations, and aliases resolve via
       :func:`resolve_plant_family_key` when the target exists in the database.
    3. Admin-maintained database translations match when unambiguous.

    All three checks run in a single database query so bulk companion/import
    previews keep constant query overhead.
    """
    if not value or not isinstance(value, str):
        return None
    stripped = ' '.join(value.split())
    if not stripped:
        return None
    from django.db.models import Q

    from crops.models import PlantFamily

    candidate = resolve_plant_family_key(stripped)
    query = Q(botanical_name__iexact=stripped) | Q(translations__name__iexact=stripped)
    if candidate:
        query |= Q(pk=candidate)
    matches = list(
        PlantFamily.objects.filter(query)
        .values_list('pk', flat=True)
        .distinct()[:3]
    )
    folded = stripped.casefold()
    for pk in matches:
        if pk.casefold() == folded:
            return pk
    if candidate and candidate in matches:
        return candidate
    if len(matches) == 1:
        return matches[0]
    return None


def seed_plant_families(plant_family_model: Any, translation_model: Any) -> None:
    """Create or refresh the original 16 curated families for migration ``crops.0019``."""
    for seed in PLANT_FAMILY_SEED_DATA:
        family, _created = plant_family_model.objects.update_or_create(
            botanical_name=seed.botanical_name,
            defaults={'default_rotation_break_years': seed.default_rotation_break_years},
        )
        for language_code, name in seed.names.items():
            translation_model.objects.update_or_create(
                family=family,
                language_code=language_code,
                defaults={'name': name},
            )


def sync_vascular_plant_families(
    plant_family_model: Any,
    translation_model: Any,
    *,
    dry_run: bool = False,
) -> PlantFamilySyncStats:
    """Idempotently populate all accepted vascular plant families and missing labels.

    Existing ``PlantFamily`` records keep their ``default_rotation_break_years``
    and existing ``PlantFamilyTranslation`` rows keep their current labels
    unchanged. Admin-added families outside the WFO snapshot stay untouched.
    Running twice produces zero writes on the second call.
    """
    catalogue = load_vascular_plant_families()
    existing_families = set(plant_family_model.objects.values_list('botanical_name', flat=True))
    existing_translations = set(
        translation_model.objects.values_list('family_id', 'language_code')
    )

    families_to_create = [
        plant_family_model(
            botanical_name=entry.botanical_name,
            default_rotation_break_years=entry.default_rotation_break_years,
        )
        for entry in catalogue
        if entry.botanical_name not in existing_families
    ]
    translations_to_create = [
        translation_model(
            family_id=entry.botanical_name,
            language_code=language_code,
            name=name,
        )
        for entry in catalogue
        for language_code, name in entry.names.items()
        if (entry.botanical_name, language_code) not in existing_translations
    ]

    total_catalogue_translations = sum(len(entry.names) for entry in catalogue)
    stats = PlantFamilySyncStats(
        families_created=len(families_to_create),
        families_existing=len(catalogue) - len(families_to_create),
        translations_created=len(translations_to_create),
        translations_existing=total_catalogue_translations - len(translations_to_create),
    )
    if dry_run:
        return stats

    if families_to_create:
        plant_family_model.objects.bulk_create(families_to_create, ignore_conflicts=True)
    if translations_to_create:
        translation_model.objects.bulk_create(translations_to_create, ignore_conflicts=True)
    return stats


def remove_unreferenced_expanded_plant_families(apps: Any) -> int:
    """Reverse helper for migration ``crops.0023``: remove unreferenced new families only.

    The original 16 starter families and any newly added family referenced by
    project crops, public library crops, or companion relations stay untouched
    so rolling back never raises ``ProtectedError`` or drops user data.
    """
    plant_family_model = apps.get_model('crops', 'PlantFamily')
    candidates = {
        entry.botanical_name
        for entry in load_vascular_plant_families()
        if entry.botanical_name not in LEGACY_PLANT_FAMILY_NAMES
    }
    referenced: set[str] = set()
    for app_label, model_name, field_name in (
        ('farm', 'Crop', 'crop_family'),
        ('farm', 'PublicCrop', 'crop_family'),
        ('farm', 'CropCompanion', 'companion_family'),
    ):
        try:
            model = apps.get_model(app_label, model_name)
        except LookupError:
            continue
        field_names = {field.name for field in model._meta.fields}
        if field_name not in field_names:
            continue
        attname = f'{field_name}_id'
        referenced.update(
            model._base_manager.exclude(**{f'{attname}__isnull': True})
            .values_list(attname, flat=True)
            .distinct()
        )
    deletable = candidates - referenced
    if not deletable:
        return 0
    deleted_count, _ = plant_family_model.objects.filter(botanical_name__in=deletable).delete()
    return deleted_count
