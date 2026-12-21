"""Tell projects that the crop library moved entries they are linked to (#2762).

A species correction or a committed crop species change (split, merge, swap)
changes the library only. Project crops keep their own crop species until
somebody in the project changes it, so every project linked to a moved entry
gets one bundled notification per member instead of a silent move. A swap the
project took over automatically is announced the same way, with what was
applied (``applied`` / ``applied_partly``), and so is undoing it again when
the swap is reverted (``undone`` / ``undone_partly``).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from django.contrib.auth import get_user_model
from django.db.models import Q

from crops.models import CropSpecies
from farm.models import Crop, Project, ProjectMembership, PublicCrop

User = get_user_model()

CHANGE_KIND_RELINK = 'relink'
STATUS_COMMITTED = 'committed'
STATUS_REVERTED = 'reverted'
# Per project, for a committed swap the project took over automatically: with
# nothing of the change left to review, or with crops still waiting in it.
STATUS_APPLIED = 'applied'
STATUS_APPLIED_PARTLY = 'applied_partly'
# Per project, for a reverted swap whose automatic application was undone too:
# with nothing left to review, or with crops still waiting in the review.
STATUS_UNDONE = 'undone'
STATUS_UNDONE_PARTLY = 'undone_partly'


@dataclass(frozen=True)
class AutomaticOutcome:
    """What a library change did to one project's crops on its own (#2762)."""

    status: str
    crop_ids: tuple[int, ...]


@dataclass(frozen=True)
class LibrarySpeciesMove:
    """One library entry that left ``from_species`` (for ``to_species``, or the library)."""

    public_crop: PublicCrop
    from_species_id: int | None
    to_species_id: int | None


def linked_project_crops(public_crops: Iterable[PublicCrop]) -> list[Crop]:
    """Live project crops linked to ``public_crops``: imports and the published source crops.

    Crops of a deleted project (still restorable) are left out: nobody plans with them.
    """
    entries = list(public_crops)
    entry_ids = [entry.pk for entry in entries]
    source_crop_ids = [
        entry.source_project_crop_id for entry in entries if entry.source_project_crop_id
    ]
    if not entry_ids:
        return []
    return list(
        Crop.objects
        .filter(Q(source_public_crop_id__in=entry_ids) | Q(pk__in=source_crop_ids))
        .filter(project__deleted_at__isnull=True)
        .order_by('project_id', 'name', 'variety', 'pk')
    )


def _species_names(species_ids: Iterable[int | None]) -> tuple[list[int], list[str]]:
    """The existing species among ``species_ids`` in id order, with their stored names.

    The ids go into the notification context so it can be shown with the
    species names in the reader's language (``notification_localization``);
    the names are the fallback.
    """
    ids = sorted({species_id for species_id in species_ids if species_id is not None})
    names = dict(CropSpecies.objects.filter(pk__in=ids).values_list('pk', 'name'))
    found = [species_id for species_id in ids if species_id in names]
    return found, [names[species_id] for species_id in found]


def _english_message(
    *, change_kind: str, status: str, from_names: Sequence[str], to_names: Sequence[str],
    crop_count: int, project_name: str, applied_count: int = 0,
) -> str:
    source = ', '.join(f'"{name}"' for name in from_names)
    target = ', '.join(f'"{name}"' for name in to_names) or 'nothing'
    if status in (STATUS_APPLIED, STATUS_APPLIED_PARTLY):
        summary = f'The crop library replaced {source} with {target}.'
        remainder = (
            '' if status == STATUS_APPLIED else ' The other crops wait for your review.'
        )
        return (
            f'{summary} {applied_count} of {crop_count} linked crop(s) in project '
            f'"{project_name}" moved along automatically; you can undo this in the project '
            f'history.{remainder}'
        )
    if status in (STATUS_UNDONE, STATUS_UNDONE_PARTLY):
        remainder = (
            '' if status == STATUS_UNDONE else ' The other crops wait for your review.'
        )
        return (
            f'The crop library reverted its change of {source}. {applied_count} of '
            f'{crop_count} linked crop(s) in project "{project_name}" were switched back '
            f'automatically to their previous crop species.{remainder}'
        )
    if status == STATUS_REVERTED:
        summary = f'The crop library reverted its change of {source}.'
    elif change_kind == CHANGE_KIND_RELINK:
        summary = f'The crop library moved an entry from {source} to {target}.'
    else:
        summary = f'The crop library changed {source} into {target} ({change_kind}).'
    return (
        f'{summary} {crop_count} crop(s) in project "{project_name}" are linked to it; '
        'they keep their crop species until you change it.'
    )


def notify_projects_of_library_species_change(
    *,
    moves: Sequence[LibrarySpeciesMove],
    change_kind: str,
    status: str = STATUS_COMMITTED,
    change_id: int | None = None,
    automatic: Mapping[int, AutomaticOutcome] | None = None,
) -> int:
    """One notification per active member of every project linked to a moved entry.

    ``change_kind`` is the change type (``split``/``merge``/``swap``) or
    ``relink`` for a single correction; ``status`` tells a commit from its
    revert. ``automatic`` maps a project to what the change already did to
    its crops automatically; its notification then says so with that status.
    Nothing in the project is changed here. Returns the number of notifications created.
    """
    from notifications.models import Notification
    from notifications.services import create_notification

    if not moves:
        return 0
    crops = linked_project_crops(move.public_crop for move in moves)
    if not crops:
        return 0
    crops_by_project: dict[int, list[Crop]] = defaultdict(list)
    for crop in crops:
        crops_by_project[crop.project_id].append(crop)
    from_ids, from_names = _species_names(move.from_species_id for move in moves)
    to_ids, to_names = _species_names(move.to_species_id for move in moves)
    projects = Project.objects.in_bulk(list(crops_by_project))
    members_by_project: dict[int, list[User]] = defaultdict(list)
    memberships = (
        ProjectMembership.objects
        .filter(project_id__in=list(crops_by_project), user__is_active=True)
        .select_related('user')
        .order_by('project_id', 'user_id')
    )
    for membership in memberships:
        members_by_project[membership.project_id].append(membership.user)
    created = 0
    for project_id, project_crops in crops_by_project.items():
        project = projects.get(project_id)
        if project is None:
            continue
        recipients = members_by_project.get(project_id, [])
        crop_ids = [crop.pk for crop in project_crops]
        outcome = (automatic or {}).get(project_id)
        automatic_ids = sorted(set(outcome.crop_ids)) if outcome is not None else []
        project_status = outcome.status if outcome is not None else status
        prefix = (
            'undone' if project_status in (STATUS_UNDONE, STATUS_UNDONE_PARTLY) else 'applied'
        )
        context = {
            'change_kind': change_kind,
            'status': project_status,
            'project_id': project_id,
            'project_name': project.name,
            'crop_count': len(crop_ids),
            'count': len(crop_ids),
            'crop_ids': crop_ids,
            'from_species_ids': from_ids,
            'to_species_ids': to_ids,
            'from_names': ', '.join(from_names),
            'to_names': ', '.join(to_names),
            **({'change_id': change_id} if change_id is not None else {}),
            **(
                {f'{prefix}_count': len(automatic_ids), f'{prefix}_crop_ids': automatic_ids}
                if outcome is not None else {}
            ),
        }
        single_crop = len(crop_ids) == 1
        for recipient in recipients:
            notification = create_notification(
                recipient=recipient,
                notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
                message=_english_message(
                    change_kind=change_kind, status=project_status, from_names=from_names,
                    to_names=to_names, crop_count=len(crop_ids), project_name=project.name,
                    applied_count=len(automatic_ids),
                ),
                context=context,
                target_type=Notification.TARGET_CROP if single_crop else '',
                target_id=crop_ids[0] if single_crop else None,
            )
            created += notification is not None
    return created
