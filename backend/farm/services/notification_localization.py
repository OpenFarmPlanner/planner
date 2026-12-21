"""Dynamic read-time localization of crop-library notification names (#2836).

Notifications store an initial ``context`` payload at creation time, when the
recipient's UI language may be ``auto`` (browser-driven) or may later change.
Resolving linked crop-library entries, project crops, and crop species in one
batch per notification page keeps every crop-library notification in the active
UI language (matching ``PublicCrop.display_name`` and ``resolve_crop_display_name``)
with constant query count and clean fallback to stored text for deleted records.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from crops.models import CropSpecies
from farm.models import Crop, PublicCrop, PublicCropChangeProposal
from farm.services.crop_display import format_crop_label, format_public_crop_label
from notifications.models import Notification

_PROPOSAL_NOTIFICATION_TYPES = frozenset({
    Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
    Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
    Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED,
    Notification.TYPE_CONTRIBUTION_QUESTION,
    Notification.TYPE_CONTRIBUTION_MESSAGE,
    Notification.TYPE_CONTRIBUTION_REPLY,
})
_PUBLIC_CROP_ENTRY_TYPES = frozenset({
    Notification.TYPE_PUBLIC_CROP_REMOVED,
    Notification.TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED,
})
_SPECIES_PROPOSAL_TYPES = frozenset({
    Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED,
    Notification.TYPE_CROP_SPECIES_PROPOSAL_REJECTED,
    Notification.TYPE_CROP_SPECIES_PROPOSAL_SUBMITTED,
})
_PROPOSAL_TARGET_TYPES = frozenset({
    Notification.TARGET_CONTRIBUTION,
    Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
})


@dataclass
class _TargetIds:
    proposals: set[int] = field(default_factory=set)
    public_crops: set[int] = field(default_factory=set)
    crops: set[int] = field(default_factory=set)
    species: set[int] = field(default_factory=set)


@dataclass
class _LoadedTargets:
    proposals: dict[int, PublicCropChangeProposal]
    public_crops: dict[int, PublicCrop]
    crops: dict[int, Crop]
    species: dict[int, CropSpecies]


def _parse_positive_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str) and value.strip().isdigit():
        parsed = int(value.strip())
        return parsed if parsed > 0 else None
    return None


def _proposal_id_for(notification: Notification) -> int | None:
    ctx = notification.context if isinstance(notification.context, dict) else {}
    from_ctx = _parse_positive_int(ctx.get('proposal'))
    if from_ctx is not None:
        return from_ctx
    if notification.target_type in _PROPOSAL_TARGET_TYPES:
        return _parse_positive_int(notification.target_id)
    return None


def _collect_target_ids(notifications: Sequence[Notification]) -> _TargetIds:
    ids = _TargetIds()
    for notification in notifications:
        ntype = notification.notification_type
        ctx = notification.context if isinstance(notification.context, dict) else {}
        if ntype in _PROPOSAL_NOTIFICATION_TYPES:
            _collect_proposal_ids(notification, ids)
        elif ntype in _PUBLIC_CROP_ENTRY_TYPES:
            _collect_entry_ids(notification, ctx, ids)
        elif ntype in _SPECIES_PROPOSAL_TYPES:
            _collect_species_proposal_ids(notification, ids)
        elif ntype == Notification.TYPE_CROP_SPECIES_REASSIGNED:
            _collect_reassigned_ids(notification, ctx, ids)
        elif ntype == Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED:
            for key in _LIBRARY_SPECIES_CHANGED_KEYS:
                ids.species.update(_species_id_list(ctx.get(key)))
    return ids


# Context keys of ``crop_library_species_changed``: species ids -> joined names.
_LIBRARY_SPECIES_CHANGED_KEYS = {'from_species_ids': 'from_names', 'to_species_ids': 'to_names'}


def _species_id_list(value: Any) -> list[int]:
    if not isinstance(value, list):
        return []
    parsed = [_parse_positive_int(item) for item in value]
    return [species_id for species_id in parsed if species_id is not None]


def _collect_proposal_ids(notification: Notification, ids: _TargetIds) -> None:
    proposal_id = _proposal_id_for(notification)
    if proposal_id is not None:
        ids.proposals.add(proposal_id)
    if notification.target_type == Notification.TARGET_PUBLIC_CROP and notification.target_id:
        ids.public_crops.add(notification.target_id)


def _collect_entry_ids(
    notification: Notification,
    ctx: dict[str, Any],
    ids: _TargetIds,
) -> None:
    if notification.target_type == Notification.TARGET_PUBLIC_CROP and notification.target_id:
        ids.public_crops.add(notification.target_id)
    species_id = _parse_positive_int(ctx.get('species_id'))
    if species_id is not None:
        ids.species.add(species_id)


def _collect_species_proposal_ids(notification: Notification, ids: _TargetIds) -> None:
    if not notification.target_id:
        return
    if notification.target_type == Notification.TARGET_PUBLIC_CROP:
        ids.public_crops.add(notification.target_id)
    else:
        ids.species.add(notification.target_id)


def _collect_reassigned_ids(
    notification: Notification,
    ctx: dict[str, Any],
    ids: _TargetIds,
) -> None:
    if notification.target_type == Notification.TARGET_CROP and notification.target_id:
        ids.crops.add(notification.target_id)
    for key in ('old_species_id', 'new_species_id'):
        species_id = _parse_positive_int(ctx.get(key))
        if species_id is not None:
            ids.species.add(species_id)


def _load_targets(ids: _TargetIds) -> _LoadedTargets:
    proposals = (
        {
            row.pk: row
            for row in PublicCropChangeProposal.objects
            .filter(pk__in=ids.proposals)
            .select_related('public_crop', 'public_crop__crop_species')
            .prefetch_related('public_crop__crop_species__translations')
        }
        if ids.proposals
        else {}
    )
    public_crops = (
        {
            row.pk: row
            for row in PublicCrop.objects
            .filter(pk__in=ids.public_crops)
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
        }
        if ids.public_crops
        else {}
    )
    crops = (
        {
            row.pk: row
            for row in Crop.objects
            .filter(pk__in=ids.crops)
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
        }
        if ids.crops
        else {}
    )
    species = (
        {
            row.pk: row
            for row in CropSpecies.objects
            .filter(pk__in=ids.species)
            .prefetch_related('translations')
        }
        if ids.species
        else {}
    )
    return _LoadedTargets(
        proposals=proposals,
        public_crops=public_crops,
        crops=crops,
        species=species,
    )


def _resolve_proposal_override(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    proposal_id = _proposal_id_for(notification)
    proposal = targets.proposals.get(proposal_id) if proposal_id is not None else None
    entry = proposal.public_crop if proposal is not None else None
    if entry is None and notification.target_type == Notification.TARGET_PUBLIC_CROP:
        entry = targets.public_crops.get(notification.target_id or 0)
    if entry is None:
        return {}
    label = format_public_crop_label(entry, language_code)
    return {'name': label} if label else {}


def _resolve_entry_override(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    ctx = notification.context if isinstance(notification.context, dict) else {}
    entry = (
        targets.public_crops.get(notification.target_id or 0)
        if notification.target_type == Notification.TARGET_PUBLIC_CROP
        else None
    )
    if entry is not None:
        label = format_public_crop_label(entry, language_code)
        if label:
            updates['name'] = label
    species_id = _parse_positive_int(ctx.get('species_id'))
    species = targets.species.get(species_id) if species_id is not None else None
    if (
        species is None
        and entry is not None
        and notification.notification_type == Notification.TYPE_PUBLIC_CROP_REMOVED
    ):
        species = entry.crop_species
    if species is not None:
        species_label = species.localized_name(language_code)[0]
        if species_label:
            updates['species_name'] = species_label
    return updates


def _resolve_species_proposal_override(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    if not notification.target_id:
        return {}
    if notification.target_type == Notification.TARGET_PUBLIC_CROP:
        entry = targets.public_crops.get(notification.target_id)
        species = entry.crop_species if entry is not None else None
    else:
        species = targets.species.get(notification.target_id)
    if species is None:
        return {}
    label = species.localized_name(language_code)[0]
    return {'name': label} if label else {}


def _resolve_reassigned_override(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    ctx = notification.context if isinstance(notification.context, dict) else {}
    if notification.target_type == Notification.TARGET_CROP and notification.target_id:
        crop = targets.crops.get(notification.target_id)
        if crop is not None:
            crop_label = format_crop_label(crop, language_code)
            if crop_label:
                updates['crop_name'] = crop_label
    for id_key, name_key in (('old_species_id', 'old_name'), ('new_species_id', 'new_name')):
        species_id = _parse_positive_int(ctx.get(id_key))
        species = targets.species.get(species_id) if species_id is not None else None
        if species is not None:
            label = species.localized_name(language_code)[0]
            if label:
                updates[name_key] = label
    return updates


def _resolve_library_species_changed_override(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    """The moved-from and moved-to species names in the reader's language.

    A list is only replaced when every species still resolves; otherwise the
    stored names stay, so a deleted species never drops out of the message.
    """
    ctx = notification.context if isinstance(notification.context, dict) else {}
    updates: dict[str, Any] = {}
    for id_key, name_key in _LIBRARY_SPECIES_CHANGED_KEYS.items():
        species_ids = _species_id_list(ctx.get(id_key))
        species = [targets.species.get(species_id) for species_id in species_ids]
        if not species or any(item is None for item in species):
            continue
        labels = [item.localized_name(language_code)[0] for item in species if item is not None]
        if all(labels):
            updates[name_key] = ', '.join(labels)
    return updates


def _resolve_one(
    notification: Notification,
    targets: _LoadedTargets,
    language_code: str,
) -> dict[str, Any]:
    ntype = notification.notification_type
    if ntype in _PROPOSAL_NOTIFICATION_TYPES:
        return _resolve_proposal_override(notification, targets, language_code)
    if ntype in _PUBLIC_CROP_ENTRY_TYPES:
        return _resolve_entry_override(notification, targets, language_code)
    if ntype in _SPECIES_PROPOSAL_TYPES:
        return _resolve_species_proposal_override(notification, targets, language_code)
    if ntype == Notification.TYPE_CROP_SPECIES_REASSIGNED:
        return _resolve_reassigned_override(notification, targets, language_code)
    if ntype == Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED:
        return _resolve_library_species_changed_override(notification, targets, language_code)
    return {}


def localize_crop_library_notification_contexts(
    notifications: Sequence[Notification],
    language_code: str,
) -> dict[int, dict[str, Any]]:
    """Batch-resolve localized crop/entry names for crop-library notifications."""
    ids = _collect_target_ids(notifications)
    if not (ids.proposals or ids.public_crops or ids.crops or ids.species):
        return {}
    targets = _load_targets(ids)
    overrides: dict[int, dict[str, Any]] = {}
    for notification in notifications:
        updates = _resolve_one(notification, targets, language_code)
        if updates:
            overrides[notification.pk] = updates
    return overrides
