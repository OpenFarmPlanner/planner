"""Commit selected cultures and their explicitly selected varieties."""

from typing import Any

from django.db import transaction
from rest_framework.exceptions import ValidationError

from crops.models import CropSpecies
from farm.models import Crop, Project, PublicCrop
from farm.services.public_crops import (
    CropLinkConflictError,
    LibraryPinnedFieldsError,
    PublicCropEditConflictError,
    PublicCropIdentityConflictError,
    PublicCropImportConfirmationRequiredError,
    PublicCropPermissionError,
    PublicCropSyncFieldsError,
    import_public_crop_into_project,
    link_project_crop_to_public_reference,
    public_crop_import_candidates,
)


def _apply_decision(
    *,
    entry: PublicCrop,
    decision: dict[str, Any],
    project: Project,
    user,
    language: str,
) -> dict[str, Any]:
    linked_crops = list(
        Crop.objects.filter(project=project, source_public_crop=entry).order_by("pk")
    )
    if linked_crops:
        # Completion never updates a parent or variety already linked locally.
        # Prefer a crop matching the entry's level (general vs. variety) so the
        # returned read-only id is deterministic when several crops are linked.
        entry_is_general = not entry.variety_normalized
        linked = next(
            (
                crop for crop in linked_crops
                if (crop.variety_normalized is None) == entry_is_general
            ),
            linked_crops[0],
        )
        return {"public_crop_id": entry.pk, "crop_id": linked.pk, "operation": "unchanged"}
    if entry.version != decision["base_version"]:
        raise PublicCropEditConflictError(
            "Preview this library entry again.", current_version=entry.version
        )
    target_id = decision.get("target_id")
    if target_id is not None:
        target = Crop.objects.filter(project=project, pk=target_id).first()
        candidates = public_crop_import_candidates(public_crop=entry, project=project)
        if target is None or target.pk not in {candidate.pk for candidate in candidates}:
            raise CropLinkConflictError()
        crop = link_project_crop_to_public_reference(
            crop=target,
            public_crop=entry,
            base_version=decision["base_version"],
            expected_updated_at=target.updated_at.isoformat(),
            pull_fields=decision["pull_fields"],
            pin_fields=decision["pin_fields"],
            push_fields=decision["push_fields"],
            establish_link=decision["link_to_library"],
            user=user,
            companion_note_language=language,
            language_code=language,
        )
        operation = "linked" if decision["link_to_library"] else "copied"
    else:
        # Unambiguous: the project lock is held and `linked_crops` above was empty,
        # so this call always creates a fresh crop and never updates a linked one.
        crop, operation = import_public_crop_into_project(
            public_crop=entry,
            project=project,
            base_version=decision["base_version"],
            mode=decision["mode"],
            establish_link=decision["link_to_library"],
            user=user,
            language_code=language,
        )
    return {"public_crop_id": entry.pk, "crop_id": crop.pk, "operation": operation}


def _validate_target_snapshots(*, project: Project, decisions: list[dict[str, Any]]) -> None:
    targets = [decision["target_id"] for decision in decisions if decision.get("target_id")]
    if len(set(targets)) != len(targets):
        raise ValidationError("Each local crop can be selected only once.")
    already_linked = set(
        Crop.objects.filter(
            project=project,
            source_public_crop_id__in=[item["public_crop_id"] for item in decisions],
        ).values_list("source_public_crop_id", flat=True)
    )
    # Validate every local snapshot before our own species adoption updates siblings.
    for decision in decisions:
        if decision["public_crop_id"] in already_linked:
            continue
        if decision.get("target_id"):
            target = (
                Crop.objects.select_for_update()
                .filter(project=project, pk=decision["target_id"])
                .first()
            )
            if target is None or target.updated_at.isoformat() != decision["expected_updated_at"]:
                raise CropLinkConflictError()


@transaction.atomic
def import_public_crop_selection(
    *,
    parent: PublicCrop,
    project: Project,
    decisions: list[dict[str, Any]],
    user,
    language: str,
    allow_legacy_parent: bool = False,
) -> list[dict[str, Any]]:
    Project.objects.select_for_update().get(pk=project.pk)
    ids = {decision["public_crop_id"] for decision in decisions}
    entries = dict(
        (entry.pk, entry)
        for entry in PublicCrop.objects.select_for_update()
        .filter(pk__in=ids | {parent.pk})
        .order_by("pk")
    )
    parent = entries.get(parent.pk)
    if parent is None:
        raise CropLinkConflictError()
    legacy_entry = allow_legacy_parent and len(ids) == 1
    if parent.variety_normalized or (not parent.crop_species_id and not legacy_entry):
        raise ValidationError("A general culture with a crop species is required.")
    if parent.status != PublicCrop.STATUS_PUBLISHED or (
        parent.crop_species_id and parent.crop_species.is_pending
    ):
        raise CropLinkConflictError()
    if len(ids) != len(decisions) or parent.pk not in ids or len(entries) != len(ids):
        raise ValidationError("Select the parent once and each variety at most once.")
    for entry in entries.values():
        if (
            entry.status != PublicCrop.STATUS_PUBLISHED
            or entry.crop_species_id != parent.crop_species_id
            or (entry.pk != parent.pk and not entry.variety_normalized)
        ):
            raise CropLinkConflictError()
    _validate_target_snapshots(project=project, decisions=decisions)
    by_id = {decision["public_crop_id"]: decision for decision in decisions}
    # Resolve existing varieties against their original inherited values before changing the parent.
    varieties = [entry for entry in entries.values() if entry.pk != parent.pk]
    ordered = [
        *(entry for entry in varieties if by_id[entry.pk].get("target_id")),
        parent,
        *(entry for entry in varieties if not by_id[entry.pk].get("target_id")),
    ]
    results = {
        entry.pk: _apply_decision(
            entry=entry,
            decision=by_id[entry.pk],
            project=project,
            user=user,
            language=language,
        )
        for entry in ordered
    }
    return [results[parent.pk], *(results[entry.pk] for entry in varieties)]


def import_public_crop_batch(
    *, project: Project, groups: list[dict[str, Any]], user, language: str,
) -> dict[str, Any]:
    """Apply each parent and its selected varieties together within the history transaction."""
    public_ids = [item['public_crop_id'] for group in groups for item in group['decisions']]
    # The outer transaction retains locks across groups. Lock every entry in a
    # consistent order even when different projects submit the reverse order.
    library = {
        entry.pk: entry
        for entry in PublicCrop.objects.select_for_update().filter(pk__in=public_ids).order_by('pk')
    }
    outcomes = []
    revisions = []
    skipped_count = 0
    for group in groups:
        parent_id = group['parent_id']
        parent = library.get(parent_id)
        if (
            parent is None
            or parent.status != PublicCrop.STATUS_PUBLISHED
            or (
                parent.crop_species_id
                and parent.crop_species.status != CropSpecies.STATUS_PUBLISHED
            )
        ):
            outcomes.append({'parent_id': parent_id, 'error_code': 'library_entry_unavailable'})
            continue
        try:
            entries = import_public_crop_selection(
                parent=parent, project=project, decisions=group['decisions'], user=user,
                language=language, allow_legacy_parent=True,
            )
        except (
            CropLinkConflictError, LibraryPinnedFieldsError, PublicCropEditConflictError,
            PublicCropIdentityConflictError, PublicCropImportConfirmationRequiredError,
            PublicCropPermissionError, PublicCropSyncFieldsError, ValidationError,
        ) as error:
            outcomes.append({
                'parent_id': parent_id, 'error_code': getattr(error, 'code', 'crop_link_conflict'),
            })
            continue
        outcomes.append({'parent_id': parent_id, 'entries': entries})
        for entry in entries:
            if entry['operation'] == 'unchanged':
                skipped_count += 1
            else:
                revisions.append({
                    'crop_id': entry['crop_id'],
                    'status': 'created' if entry['operation'] == 'created' else 'updated',
                })
    return {'groups': outcomes, 'results': revisions, 'skipped_count': skipped_count}
