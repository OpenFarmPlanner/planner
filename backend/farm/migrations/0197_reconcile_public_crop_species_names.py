"""Reconcile stale ``PublicCrop.name`` values from their linked ``CropSpecies``.

Linked public entries now derive ``name`` and ``name_normalized`` from their
authoritative ``CropSpecies`` in the entry's ``original_language_code`` (#2404).
Earlier publications copied the contributor's private project crop name (for
example a synonym like "Rote Bete" instead of canonical "Rote Rübe"), leaving
entries split from their general species entry.

Only ``published`` and ``draft`` entries with a linked ``crop_species`` are
reconciled:
- ``published`` entries with a stale name get their ``version`` bumped and an
  ``updated`` :class:`PublicCropRevision` recording the ``name`` change
  (creating a baseline revision first when none existed at the prior version).
- ``draft`` entries (queued proposals with no revisions yet) update their
  stored name in place without writing a revision.
- Unlinked legacy rows (``crop_species IS NULL``), ``withdrawn`` rows, and
  ``removed`` rows are left untouched: this migration never guesses a species
  link, deletes entries, or mutates historical/withdrawn records.

Reversing is a no-op: the reconciled names are derived compatibility values and
every prior name remains recorded in ``PublicCropRevision``.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from django.db import migrations

SUPPORTED_LANGUAGE_CODES: tuple[str, ...] = ('en', 'de', 'fr', 'es', 'it', 'pt', 'nl')
DEFAULT_LANGUAGE_CODE = 'en'

SNAPSHOT_FIELDS: tuple[str, ...] = (
    'variety',
    'seed_type',
    'notes',
    'botanical_name',
    'crop_family_id',
    'nutrient_demand',
    'cultivation_types',
    'cultivation_type',
    'growth_duration_days',
    'harvest_duration_days',
    'annual_harvest_window',
    'first_harvest_delay_years',
    'propagation_duration_days',
    'germination_temperature_optimal_min_c',
    'germination_temperature_optimal_max_c',
    'germination_temperature_min_c',
    'germination_days_min',
    'germination_days_max',
    'germination_temperature_requirement',
    'germination_light_requirement',
    'stratification_days_min',
    'stratification_days_max',
    'stratification_temperature_min_c',
    'stratification_temperature_max_c',
    'germination_types',
    'germination_pretreatment',
    'specific_properties',
    'pests_diseases',
    'plant_health',
    'light_requirement',
    'water_requirement',
    'life_cycle',
    'standing_time_years',
    'winter_hardiness',
    'harvest_method',
    'expected_yield',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth_m',
    'sowing_depth_max_m',
    'seed_rate_value',
    'seed_rate_unit',
    'seed_rate_by_cultivation',
    'thousand_kernel_weight_g',
    'seeding_requirement',
    'seeding_requirement_type',
    'seed_packages',
    'companions',
)


def _normalize_text(value: str | None) -> str:
    if not value:
        return ''
    compacted = ' '.join(value.split())
    return compacted.casefold() if compacted else ''


def _normalize_language_tag(value: str | None) -> str:
    normalized = (value or '').strip().lower().replace('_', '-')
    if not normalized:
        return ''
    base = normalized.split('-', 1)[0]
    return base if base in SUPPORTED_LANGUAGE_CODES else ''


def _resolve_translation(
    translations: dict[str, str],
    language_code: str | None,
    *,
    fallback: str,
) -> str:
    requested = _normalize_language_tag(language_code)
    chain: list[str] = []
    for code in (requested, DEFAULT_LANGUAGE_CODE, *SUPPORTED_LANGUAGE_CODES):
        if code and code not in chain:
            chain.append(code)
    for code in chain:
        text = (translations.get(code) or '').strip()
        if text:
            return text
    for text in translations.values():
        if (text or '').strip():
            return text.strip()
    return fallback


def _canonical_species_name(
    species_name: str,
    translations: dict[str, str],
    original_language_code: str | None,
) -> str:
    normalized = _normalize_language_tag(original_language_code)
    if normalized:
        return _resolve_translation(translations, normalized, fallback=species_name)
    canonical = ' '.join((species_name or '').split())
    if canonical:
        return canonical
    return _resolve_translation(translations, None, fallback=species_name)


def _json_safe(value: Any) -> Any:
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, list):
        return [_json_safe(item) for item in value]
    if isinstance(value, dict):
        return {key: _json_safe(item) for key, item in value.items()}
    return value


def _build_snapshot(entry: Any) -> dict[str, Any]:
    snapshot: dict[str, Any] = {}
    for attr in SNAPSHOT_FIELDS:
        key = 'crop_family' if attr == 'crop_family_id' else attr
        snapshot[key] = _json_safe(getattr(entry, attr))
    snapshot['name'] = entry.name
    snapshot['crop_species'] = entry.crop_species_id
    snapshot['original_language_code'] = entry.original_language_code
    return snapshot


def reconcile_public_crop_species_names(apps: Any, schema_editor: Any) -> None:
    PublicCrop = apps.get_model('farm', 'PublicCrop')
    PublicCropRevision = apps.get_model('farm', 'PublicCropRevision')
    CropSpeciesTranslation = apps.get_model('crops', 'CropSpeciesTranslation')

    translations_by_species: dict[int, dict[str, str]] = {}
    for species_id, lang, common_name in (
        CropSpeciesTranslation.objects
        .values_list('species_id', 'language_code', 'common_name')
        .iterator(chunk_size=500)
    ):
        if common_name:
            translations_by_species.setdefault(species_id, {})[lang] = common_name

    queryset = (
        PublicCrop.objects
        .filter(status__in=('published', 'draft'), crop_species__isnull=False)
        .select_related('crop_species')
        .order_by('id')
    )
    for entry in queryset.iterator(chunk_size=200):
        species = entry.crop_species
        target_name = _canonical_species_name(
            species.name,
            translations_by_species.get(species.pk, {}),
            entry.original_language_code,
        )
        target_normalized = _normalize_text(target_name)
        if entry.name == target_name and entry.name_normalized == target_normalized:
            continue

        if entry.status == 'draft':
            entry.name = target_name
            entry.name_normalized = target_normalized
            entry.save(update_fields=['name', 'name_normalized'])
            continue

        old_name = entry.name
        before_snapshot = _build_snapshot(entry)
        if not PublicCropRevision.objects.filter(
            public_crop_id=entry.pk, version=entry.version,
        ).exists():
            PublicCropRevision.objects.create(
                public_crop_id=entry.pk,
                version=entry.version,
                action='created',
                snapshot=before_snapshot,
                changed_fields=[],
                created_by_id=entry.created_by_id,
                origin_api=False,
                origin_declared_agent=False,
            )

        entry.name = target_name
        entry.name_normalized = target_normalized
        entry.version = max(entry.version, 1) + 1
        entry.save(update_fields=['name', 'name_normalized', 'version'])

        after_snapshot = {**before_snapshot, 'name': target_name}
        changed_fields = (
            [{'field': 'name', 'old_value': old_name, 'new_value': target_name}]
            if old_name != target_name
            else []
        )
        PublicCropRevision.objects.create(
            public_crop_id=entry.pk,
            version=entry.version,
            action='updated',
            snapshot=after_snapshot,
            changed_fields=changed_fields,
            created_by=None,
            origin_api=False,
            origin_declared_agent=False,
        )


class Migration(migrations.Migration):

    dependencies = [
        ('crops', '0007_crop_species_regional_names'),
        ('farm', '0196_library_direct_edit_token_and_revision_origin'),
    ]

    operations = [
        migrations.RunPython(
            reconcile_public_crop_species_names,
            migrations.RunPython.noop,
        ),
    ]
