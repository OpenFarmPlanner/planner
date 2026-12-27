"""Backfill Crop.notes_language_code only where notes verifiably match library text (#3069)."""

from __future__ import annotations

from collections import defaultdict

from django.db import migrations
from django.db.models import Q

SUPPORTED_LANGUAGE_CODES = frozenset({'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'sv'})
BATCH_SIZE = 500


def _normalize_language_code(value: object) -> str:
    if not isinstance(value, str):
        return ''
    normalized = value.strip().lower().replace('_', '-')
    if not normalized:
        return ''
    base = normalized.split('-', 1)[0]
    return base if base in SUPPORTED_LANGUAGE_CODES else ''


def _add_candidate(target: dict[str, set[str]], text: object, language: object) -> None:
    if not isinstance(text, str):
        return
    cleaned = text.strip()
    lang = _normalize_language_code(language)
    if cleaned and lang:
        target[cleaned].add(lang)


def _load_candidates_by_entry(
    entry_ids: set[int],
    *,
    public_crop_model,
    translation_model,
) -> dict[int, dict[str, set[str]]]:
    candidates: dict[int, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    for entry_id, original_lang, notes in public_crop_model.objects.filter(
        pk__in=entry_ids,
    ).values_list('id', 'original_language_code', 'notes'):
        _add_candidate(candidates[entry_id], notes, original_lang)

    for entry_id, lang, description in translation_model.objects.filter(
        public_crop_id__in=entry_ids,
    ).values_list('public_crop_id', 'language_code', 'description'):
        _add_candidate(candidates[entry_id], description, lang)
    return candidates


def _resolve_from_revisions(
    unmatched_revisions: dict[tuple[int, int], list],
    *,
    revision_model,
) -> list:
    rev_entry_ids = {entry_id for entry_id, _version in unmatched_revisions}
    rev_versions = {version for _entry_id, version in unmatched_revisions}
    snapshots: dict[tuple[int, int], dict] = {}
    for entry_id, version, snapshot in revision_model.objects.filter(
        public_crop_id__in=rev_entry_ids,
        version__in=rev_versions,
    ).values_list('public_crop_id', 'version', 'snapshot'):
        if isinstance(snapshot, dict):
            snapshots[(entry_id, version)] = snapshot

    matched_crops = []
    for key, crops in unmatched_revisions.items():
        snapshot = snapshots.get(key)
        if not snapshot:
            continue
        rev_candidates: dict[str, set[str]] = defaultdict(set)
        translations = snapshot.get('translations')
        if isinstance(translations, dict):
            for lang, text in translations.items():
                _add_candidate(rev_candidates, text, lang)
        _add_candidate(
            rev_candidates,
            snapshot.get('notes'),
            snapshot.get('original_language_code'),
        )
        for crop in crops:
            cleaned_notes = (crop.notes or '').strip()
            matched_langs = rev_candidates.get(cleaned_notes)
            if matched_langs and len(matched_langs) == 1:
                crop.notes_language_code = next(iter(matched_langs))
                matched_crops.append(crop)
    return matched_crops


def _flush_batch(
    batch: list,
    *,
    crop_model,
    public_crop_model,
    translation_model,
    revision_model,
) -> None:
    entry_ids = {
        crop.derived_from_public_crop_id or crop.source_public_crop_id
        for crop in batch
    }
    entry_ids.discard(None)
    if not entry_ids:
        return

    candidates_by_entry = _load_candidates_by_entry(
        entry_ids,
        public_crop_model=public_crop_model,
        translation_model=translation_model,
    )

    unmatched_revisions: dict[tuple[int, int], list] = defaultdict(list)
    to_update = []
    for crop in batch:
        entry_id = crop.derived_from_public_crop_id or crop.source_public_crop_id
        cleaned_notes = (crop.notes or '').strip()
        if entry_id is None or not cleaned_notes:
            continue
        matched_langs = candidates_by_entry[entry_id].get(cleaned_notes)
        if matched_langs:
            if len(matched_langs) == 1:
                crop.notes_language_code = next(iter(matched_langs))
                to_update.append(crop)
            continue
        if crop.source_public_version and crop.source_public_crop_id == entry_id:
            unmatched_revisions[(entry_id, crop.source_public_version)].append(crop)

    if unmatched_revisions:
        to_update.extend(
            _resolve_from_revisions(unmatched_revisions, revision_model=revision_model),
        )

    if to_update:
        crop_model.objects.bulk_update(to_update, ['notes_language_code'], batch_size=BATCH_SIZE)


def backfill_crop_notes_language_code(apps, schema_editor) -> None:
    crop_model = apps.get_model('farm', 'Crop')
    public_crop_model = apps.get_model('farm', 'PublicCrop')
    translation_model = apps.get_model('farm', 'PublicCropTranslation')
    revision_model = apps.get_model('farm', 'PublicCropRevision')

    queryset = (
        crop_model.objects
        .filter(notes_language_code='')
        .exclude(notes='')
        .filter(
            Q(derived_from_public_crop_id__isnull=False)
            | Q(source_public_crop_id__isnull=False),
        )
        .only(
            'id',
            'notes',
            'notes_language_code',
            'derived_from_public_crop_id',
            'source_public_crop_id',
            'source_public_version',
        )
        .order_by('id')
    )

    batch = []
    for crop in queryset.iterator(chunk_size=BATCH_SIZE):
        batch.append(crop)
        if len(batch) >= BATCH_SIZE:
            _flush_batch(
                batch,
                crop_model=crop_model,
                public_crop_model=public_crop_model,
                translation_model=translation_model,
                revision_model=revision_model,
            )
            batch = []
    if batch:
        _flush_batch(
            batch,
            crop_model=crop_model,
            public_crop_model=public_crop_model,
            translation_model=translation_model,
            revision_model=revision_model,
        )


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0226_crop_notes_language_code'),
    ]

    operations = [
        migrations.RunPython(
            backfill_crop_notes_language_code,
            reverse_code=migrations.RunPython.noop,
        ),
    ]
