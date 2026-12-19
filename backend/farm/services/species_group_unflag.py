"""Moderator preview and atomic split when removing a species-group flag.

Lives under ``farm.services`` (not ``crops.services``) so ``crops`` never
imports project-scoped models at module level. Every preview payload is
strictly tenant-safe: private project IDs, project names, user identities,
custom private crop names, and private companion notes are never exposed to
crop-library moderators.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from django.db import transaction

from crops.models import CropSpecies, CropSpeciesRevision
from crops.species_groups import binomial_key, record_species_revision
from farm.companion_notes import legacy_note, notes_of
from farm.models import Crop, CropCompanion, EntityRevision, PublicCrop, PublicCropRevision
from farm.services.crop_companions import (
    TARGET_CROP,
    CompanionTarget,
    _delete_relation,
    _record_relation,
    _save_relation,
    _touch_companion_crops,
    find_relation,
    relation_kwargs,
)
from farm.services.crop_inheritance import lock_crop_project


class SpeciesGroupUnflagError(Exception):
    """Raised when an unflag request cannot proceed."""

    def __init__(self, code: str, detail: str, status_code: int = 400) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


def _member_species_for_group(group: CropSpecies) -> list[CropSpecies]:
    """All published species sharing ``group``'s binomial, sorted deterministically."""
    key = binomial_key(group.scientific_name)
    if not key:
        return [group]
    candidates = (
        CropSpecies.objects
        .filter(status=CropSpecies.STATUS_PUBLISHED)
        .exclude(scientific_name='')
        .prefetch_related('translations')
        .order_by('name', 'id')
    )
    members = [species for species in candidates if binomial_key(species.scientific_name) == key]
    if all(species.pk != group.pk for species in members):
        members.append(group)
    return members


def _dependent_library_entries(group_id: int) -> list[tuple[PublicCrop, list[dict[str, Any]]]]:
    """Published or draft library entries whose ``companions`` reference ``group_id``."""
    entries = (
        PublicCrop.objects
        .filter(status__in=[PublicCrop.STATUS_PUBLISHED, PublicCrop.STATUS_DRAFT])
        .exclude(companions=[])
        .select_related('crop_species')
        .prefetch_related('crop_species__translations')
        .order_by('id')
    )
    matches: list[tuple[PublicCrop, list[dict[str, Any]]]] = []
    for entry in entries:
        items = [
            item for item in (entry.companions or [])
            if isinstance(item, dict) and item.get('species') == group_id
        ]
        if items:
            matches.append((entry, items))
    return matches


def _library_split_targets(
    entry: PublicCrop, group: CropSpecies, members: list[CropSpecies],
) -> list[CropSpecies]:
    """Member species a library entry's group relation splits into.

    Shared by the preview and the split so the count a moderator confirms is
    the number of items the split writes: never the entry's own species, and
    never a member the entry already names directly (that more specific item
    wins). The group species itself stays as a plain species item.
    """
    existing_ids = {
        item.get('species')
        for item in (entry.companions or [])
        if isinstance(item, dict) and item.get('species') is not None
    }
    return [
        species for species in members
        if species.pk != entry.crop_species_id
        and (species.pk == group.pk or species.pk not in existing_ids)
    ]


def build_species_group_unflag_preview(
    group: CropSpecies,
    *,
    language: str | None = None,
    region: str | None = None,
) -> dict[str, Any]:
    """Return all dependent library and project relations for unflagging ``group``.

    Project relations omit tenant identifiers, custom crop names, and private
    notes so no private user data leaks into global moderation responses.
    """
    members = _member_species_for_group(group)
    member_ids = {species.pk for species in members}

    library_matches = _dependent_library_entries(group.pk)
    library_relations: list[dict[str, Any]] = []
    for entry, matched_items in library_matches:
        split_count = len(_library_split_targets(entry, group, members))
        for item in matched_items:
            library_relations.append({
                'public_crop_id': entry.pk,
                'display_name': entry.display_name(language, region)[0],
                'status': entry.status,
                'kind': item.get('kind', ''),
                'reason': item.get('reason', CropCompanion.REASON_OTHER),
                'split_species_count': split_count,
            })

    active_project_rels = list(
        CropCompanion.objects
        .filter(companion_species=group, crop__deleted_at__isnull=True)
        .select_related('crop', 'crop__crop_species')
        .prefetch_related('crop__crop_species__translations')
        .order_by('id'),
    )
    project_ids = {relation.project_id for relation in active_project_rels}
    member_crops_by_project: dict[int, list[int]] = defaultdict(list)
    if project_ids:
        rows = Crop.objects.filter(
            project_id__in=project_ids,
            variety_normalized__isnull=True,
            deleted_at__isnull=True,
            crop_species_id__in=member_ids,
        ).values_list('project_id', 'id')
        for project_id, crop_id in rows:
            member_crops_by_project[project_id].append(crop_id)

    project_relations: list[dict[str, Any]] = []
    for relation in active_project_rels:
        source_species = relation.crop.crop_species
        source_label = (
            source_species.localized_name(language, region)[0]
            if source_species is not None
            else None
        )
        targets = [
            crop_id for crop_id in member_crops_by_project.get(relation.project_id, [])
            if crop_id != relation.crop_id
        ]
        project_relations.append({
            'kind': relation.kind,
            'reason': relation.reason,
            'source_species_display_name': source_label,
            'target_crop_count': len(targets),
        })

    return {
        'species_id': group.pk,
        'species_name': group.name,
        'species_display_name': group.localized_name(language, region)[0],
        'scientific_name': group.scientific_name,
        'is_species_group': group.is_species_group,
        'member_species': [
            {
                'id': species.pk,
                'name': species.name,
                'display_name': species.localized_name(language, region)[0],
                'scientific_name': species.scientific_name,
            }
            for species in members
        ],
        'library_relations': library_relations,
        'project_relations': project_relations,
        'library_relation_count': len(library_relations),
        'project_relation_count': len(project_relations),
        'affected_project_count': len(project_ids),
        'total_dependent_count': len(library_relations) + len(project_relations),
    }


def _split_project_relation(
    relation: CropCompanion,
    group: CropSpecies,
    member_crops: list[Crop],
) -> int:
    """Replace one project species-group relation with per-member-crop pairs or free text."""
    created_count = 0
    touched: set[int | None] = {relation.crop_id}
    eligible = [crop for crop in member_crops if crop.pk != relation.crop_id]
    notes = notes_of(relation)

    if relation.crop.deleted_at is None and eligible:
        for member_crop in eligible:
            target = CompanionTarget(type=TARGET_CROP, crop=member_crop)
            if find_relation(relation.crop, target) is not None:
                continue
            created = CropCompanion.objects.create(
                project_id=relation.project_id,
                kind=relation.kind,
                reason=relation.reason,
                notes=notes,
                note=legacy_note(notes),
                **relation_kwargs(relation.crop, target),
            )
            _record_relation(created, EntityRevision.ACTION_CREATED, internal=False)
            touched.update((created.crop_id, created.companion_crop_id))
            created_count += 1
        _delete_relation(relation, internal=False)
        _touch_companion_crops(touched)
        return created_count

    fallback_name = group.name[:200]
    duplicate_text = CropCompanion.objects.filter(
        crop=relation.crop, companion_text=fallback_name,
    ).exists()
    if duplicate_text:
        _delete_relation(relation, internal=False)
    else:
        _save_relation(
            relation,
            internal=False,
            companion_species=None,
            companion_text=fallback_name,
        )
    _touch_companion_crops(touched)
    return created_count


def _split_library_entry(
    entry: PublicCrop,
    group: CropSpecies,
    members: list[CropSpecies],
    *,
    actor: Any,
) -> int:
    """Replace group companion items on ``entry`` with one item per member species."""
    from farm.services.public_crops import (
        build_public_crop_snapshot,
        create_public_crop_revision,
    )

    previous_snapshot = build_public_crop_snapshot(entry)
    old_companions = list(entry.companions or [])
    targets = _library_split_targets(entry, group, members)
    written_ids: set[int] = set()
    new_companions: list[dict[str, Any]] = []
    added = 0
    for item in old_companions:
        if not isinstance(item, dict) or item.get('species') != group.pk:
            new_companions.append(item)
            continue
        for member in targets:
            if member.pk in written_ids:
                continue
            written_ids.add(member.pk)
            new_companions.append({
                **item,
                'species': member.pk,
                'species_name': member.name,
                'family': None,
            })
            added += 1

    entry.companions = new_companions
    entry.version = (entry.version or 1) + 1
    entry.save(update_fields=['companions', 'version', 'updated_at'])
    create_public_crop_revision(
        public_crop=entry,
        user=actor if getattr(actor, 'is_authenticated', False) else None,
        action=PublicCropRevision.ACTION_UPDATED,
        previous_snapshot=previous_snapshot,
    )
    return added


@transaction.atomic
def unflag_species_group(
    group: CropSpecies,
    *,
    actor: Any,
    split: bool,
) -> dict[str, Any]:
    """Remove ``is_species_group`` from ``group``, optionally splitting dependent relations."""
    locked = CropSpecies.objects.select_for_update().get(pk=group.pk)
    if not locked.is_species_group:
        raise SpeciesGroupUnflagError(
            code='not_a_species_group',
            detail='This crop species is not currently marked as a species group.',
            status_code=400,
        )

    members = _member_species_for_group(locked)
    member_ids = {species.pk for species in members}

    all_project_rels = list(
        CropCompanion.objects
        .filter(companion_species=locked)
        .select_related('crop', 'project')
        .order_by('project_id', 'id'),
    )
    active_project_rel_count = sum(
        1 for relation in all_project_rels if relation.crop.deleted_at is None
    )
    library_matches = _dependent_library_entries(locked.pk)

    if (active_project_rel_count > 0 or library_matches) and not split:
        raise SpeciesGroupUnflagError(
            code='species_group_has_dependents',
            detail=(
                'This species group is referenced by existing neighbour relations. '
                'Confirm splitting them or cancel.'
            ),
            status_code=409,
        )

    project_ids = sorted({relation.project_id for relation in all_project_rels})
    for project_id in project_ids:
        lock_crop_project(project_id)

    member_crops_by_project: dict[int, list[Crop]] = defaultdict(list)
    if project_ids:
        for crop in Crop.objects.filter(
            project_id__in=project_ids,
            variety_normalized__isnull=True,
            deleted_at__isnull=True,
            crop_species_id__in=member_ids,
        ).order_by('id'):
            member_crops_by_project[crop.project_id].append(crop)

    split_project_created = 0
    for relation in all_project_rels:
        split_project_created += _split_project_relation(
            relation, locked, member_crops_by_project.get(relation.project_id, []),
        )

    split_library_entries = 0
    if library_matches:
        entry_ids = [entry.pk for entry, _items in library_matches]
        for entry in PublicCrop.objects.select_for_update().filter(pk__in=entry_ids).order_by('pk'):
            _split_library_entry(entry, locked, members, actor=actor)
            split_library_entries += 1

    locked.is_species_group = False
    locked.save(update_fields=['is_species_group'])
    record_species_revision(
        locked,
        actor=actor,
        action=CropSpeciesRevision.ACTION_GROUP_UNFLAGGED,
        changes={
            'is_species_group': {'before': True, 'after': False},
            'split_project_relations': len(all_project_rels),
            'created_project_relations': split_project_created,
            'split_library_entries': split_library_entries,
        },
        origin_api=False,
    )
    return {
        'species': locked,
        'split_project_relations': len(all_project_rels),
        'created_project_relations': split_project_created,
        'split_library_entries': split_library_entries,
    }
