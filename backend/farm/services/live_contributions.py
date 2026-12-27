"""Records, feed, conflict-aware revert and counts of live crop-library contributions (#2419).

A contribution that the contribution policy published directly is stored as a
``PublicCropChangeProposal`` with status ``live``, so it appears in the
contributor's history (#2502) next to the reviewed ones, with its field-level
diff, without ever being shown as a moderator approval. Moderators read them
in an optional feed, mark them seen (which is not a review) and revert one
without erasing later valid edits. Routine moderator notifications are one
updated summary per moderator. Nothing here needs Cron or Celery.
"""

from __future__ import annotations

import copy
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any

from django.db import transaction
from django.db.models import Count, F, Q, QuerySet
from django.utils import timezone

from crops.permissions import public_library_moderator_users
from farm.models import Crop, PublicCrop, PublicCropChangeProposal, PublicCropRevision
from farm.services.crop_inheritance import is_unset_crop_value
from farm.services.public_crop_contribution_policy import ContributionRouting
from farm.services.public_crop_values import json_safe, same_snapshot_value

LIVE_SUMMARY_PREFIX = 'Published directly:'
FEED_SEEN_ALL = 'all'
FEED_SEEN_UNSEEN = 'unseen'
FEED_SEEN_SEEN = 'seen'
FEED_SEEN_CHOICES = (FEED_SEEN_UNSEEN, FEED_SEEN_SEEN, FEED_SEEN_ALL)
FEED_STATUS_CHOICES = (
    PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED, 'all',
)
MARK_SEEN_LIMIT = 100

GROUP_REVERTIBLE = 'revertible'
GROUP_ALREADY_REVERTED = 'already_reverted'
GROUP_CONFLICT = 'conflict'


class LiveContributionError(Exception):
    """A revert or feed action that cannot be applied, with a stable code."""

    def __init__(self, code: str, message: str, **details: Any) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details


def _label(public_crop: PublicCrop) -> str:
    from farm.models import format_crop_display_name

    return format_crop_display_name(public_crop.name, public_crop.variety)


def _summary(public_crop: PublicCrop) -> str:
    from farm.crops.moderation import truncate_proposal_summary

    return truncate_proposal_summary(f'{LIVE_SUMMARY_PREFIX} {_label(public_crop)}')


def record_live_edit(
    *,
    public_crop: PublicCrop,
    user: Any,
    data: Mapping[str, Any],
    base_info: Mapping[str, Any],
    routing: ContributionRouting,
    source_crop: Crop | None,
    origin_api: bool,
    origin_declared_agent: bool,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> PublicCropChangeProposal:
    """Record the groups of an existing entry a contribution changed live."""
    contribution = PublicCropChangeProposal.objects.create(
        public_crop=public_crop,
        source_project=source_crop.project if source_crop is not None else None,
        source_crop=source_crop,
        kind=PublicCropChangeProposal.KIND_EDIT,
        status=PublicCropChangeProposal.STATUS_LIVE,
        summary=_summary(public_crop),
        proposed_data=json_safe(dict(data)),
        proposed_provenance=dict(proposed_provenance or {}),
        proposed_by=user,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        live_version=public_crop.version,
        routing=routing.as_payload(),
        **base_info,
    )
    refresh_moderation_summary(bump=True, exclude_user_id=getattr(user, 'pk', None))
    return contribution


def record_live_new_publish(
    *,
    public_crop: PublicCrop,
    user: Any,
    routing: ContributionRouting,
    source_crop: Crop | None,
    origin_api: bool,
    origin_declared_agent: bool,
    proposed_provenance: Mapping[str, Any] | None = None,
) -> PublicCropChangeProposal:
    """Record a new entry a contribution published live."""
    contribution = PublicCropChangeProposal.objects.create(
        public_crop=public_crop,
        source_project=source_crop.project if source_crop is not None else None,
        source_crop=source_crop,
        kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
        status=PublicCropChangeProposal.STATUS_LIVE,
        summary=_summary(public_crop),
        proposed_data={},
        proposed_provenance=dict(proposed_provenance or {}),
        proposed_by=user,
        origin_api=origin_api,
        origin_declared_agent=origin_declared_agent,
        live_version=public_crop.version,
        routing=routing.as_payload(),
    )
    refresh_moderation_summary(bump=True, exclude_user_id=getattr(user, 'pk', None))
    return contribution


def edit_public_crop_through_token(
    *,
    public_crop: PublicCrop,
    user: Any,
    data: Mapping[str, Any],
    base_version: int | None,
    provenance_updates: Mapping[str, Any] | None,
    origin_declared_agent: bool,
    may_write_protected: bool,
) -> PublicCrop:
    """Apply a direct-edit token's entry edit live and list it in the moderators' feed (#2761).

    The edit itself is the browser's direct edit with the token owner's
    rights, so the variety stays admin-only. ``may_write_protected=False``
    (a moderator's token) additionally refuses protected, reviewed and
    curated field groups and curation changes, which stay in the app. The
    changed fields are recorded as a live contribution, so another moderator
    can take a second look at a scripted edit and revert it. A change of
    provenance alone stays in the entry's history only.
    """
    from farm.services.public_crop_contribution_policy import REASON_LIBRARY_EDITOR
    from farm.services.public_crop_proposals import edit_proposal_base
    from farm.services.public_crops import update_public_crop_directly

    with transaction.atomic():
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        base_info = edit_proposal_base(locked, data.keys())
        previous_version = locked.version
        updated = update_public_crop_directly(
            public_crop=locked,
            user=user,
            data=dict(data),
            base_version=base_version,
            provenance_updates=provenance_updates,
            may_write_protected=may_write_protected,
        )
        if updated.version == previous_version:
            return updated
        revision = updated.revisions.get(version=updated.version)
        changed = [
            change['field'] for change in revision.changed_fields if change['field'] in data
        ]
        if changed:
            record_live_edit(
                public_crop=updated,
                user=user,
                data={field: revision.snapshot.get(field) for field in changed},
                base_info=base_info,
                routing=ContributionRouting.build((), whole_live_reason=REASON_LIBRARY_EDITOR),
                source_crop=None,
                origin_api=True,
                origin_declared_agent=origin_declared_agent,
            )
    return updated


def record_contribution_routing(
    proposal: PublicCropChangeProposal,
    routing: ContributionRouting,
    *,
    paired: PublicCropChangeProposal | None,
) -> None:
    """Store why a proposal's groups are reviewed, and pair it with the live half."""
    proposal.routing = routing.as_payload()
    update_fields = ['routing']
    if paired is not None:
        proposal.paired_contribution = paired
        update_fields.append('paired_contribution')
        PublicCropChangeProposal.objects.filter(pk=paired.pk).update(paired_contribution=proposal)
        paired.paired_contribution = proposal
    PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
        **{name: getattr(proposal, name) for name in update_fields},
    )


# --- Moderator summary notification ---------------------------------------

def moderation_summary_counts() -> dict[str, int]:
    return {
        'pending': PublicCropChangeProposal.objects.filter(
            status=PublicCropChangeProposal.STATUS_PENDING,
        ).count(),
        'unseen_live': PublicCropChangeProposal.objects.filter(
            status=PublicCropChangeProposal.STATUS_LIVE, moderator_seen_at__isnull=True,
        ).count(),
    }


def refresh_moderation_summary(*, bump: bool, exclude_user_id: int | None = None) -> None:
    """Keep one unread summary per moderator up to date instead of one row per contribution.

    ``bump`` marks new work: the summary moves to the top (or a new one is
    created once the previous one was read). Without it only the counts of
    unread summaries change, and a summary with nothing left to do is marked
    read. Reports keep their own, separate notifications. Inactive while
    contributor trust is off (#2419 activation).
    """
    from accounts.trust import contributor_trust_enabled

    if not contributor_trust_enabled():
        return
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update
    from notifications.services import create_notification

    counts = moderation_summary_counts()
    has_work = counts['pending'] > 0 or counts['unseen_live'] > 0
    message = (
        f'{counts["pending"]} crop-library contributions await review; '
        f'{counts["unseen_live"]} published directly are not yet seen.'
    )
    existing = {
        row.recipient_id: row
        for row in Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY, is_read=False,
        )
    }
    now = timezone.now()
    for moderator in public_library_moderator_users():
        row = existing.get(moderator.pk)
        bump_row = bump and moderator.pk != exclude_user_id
        if row is not None:
            row.context = counts
            row.message = message
            update_fields = ['context', 'message']
            if not has_work:
                row.is_read = True
                update_fields.append('is_read')
            elif bump_row:
                row.created_at = now
                update_fields.append('created_at')
            row.save(update_fields=update_fields)
            schedule_notification_update(moderator.pk, row.pk)
        elif bump_row and has_work:
            create_notification(
                recipient=moderator,
                notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY,
                message=message,
                context=counts,
                target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            )


# --- Feed -----------------------------------------------------------------

def live_feed_queryset() -> QuerySet[PublicCropChangeProposal]:
    """Live and reverted contributions with every relation the feed row reads."""
    return (
        PublicCropChangeProposal.objects
        .filter(status__in=(
            PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED,
        ))
        .select_related(
            'public_crop',
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'proposed_by__trust_profile',
            'moderator_seen_by__public_profile',
            'reverted_by__public_profile',
            'paired_contribution',
        )
        .prefetch_related('public_crop__crop_species__translations')
        .annotate(open_report_count=Count(
            'public_crop__reports',
            filter=Q(public_crop__reports__status='open'),
            distinct=True,
        ))
    )


def _day_start(value: date) -> datetime:
    return timezone.make_aware(datetime.combine(value, time.min))


_MAX_ACCOUNT_ID = 9_223_372_036_854_775_807


def _filter_live_feed_contributor(
    queryset: QuerySet[PublicCropChangeProposal],
    contributor: str,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter live contributions by ``#<id>`` account number or public display name."""
    account_match = re.fullmatch(r'#(\d+)', contributor)
    if account_match is not None:
        account_id = int(account_match.group(1))
        if 1 <= account_id <= _MAX_ACCOUNT_ID:
            return queryset.filter(proposed_by_id=account_id)
        return queryset.none()
    # Public display name only, never email or username.
    return queryset.filter(
        proposed_by__public_profile__public_display_name__icontains=contributor,
    )


def apply_live_feed_filters(
    queryset: QuerySet[PublicCropChangeProposal],
    *,
    status_filter: str = PublicCropChangeProposal.STATUS_LIVE,
    seen: str = FEED_SEEN_ALL,
    kind: str | None = None,
    contributor: str | None = None,
    search: str | None = None,
    since: date | None = None,
    until: date | None = None,
    reported: bool = False,
) -> QuerySet[PublicCropChangeProposal]:
    """Filter the feed by author, entry, type and date; newest first."""
    filtered = queryset
    if status_filter != 'all':
        filtered = filtered.filter(status=status_filter)
    if seen == FEED_SEEN_UNSEEN:
        filtered = filtered.filter(moderator_seen_at__isnull=True)
    elif seen == FEED_SEEN_SEEN:
        filtered = filtered.filter(moderator_seen_at__isnull=False)
    if kind:
        filtered = filtered.filter(kind=kind)
    if contributor:
        filtered = _filter_live_feed_contributor(filtered, contributor)
    if search:
        filtered = filtered.filter(
            Q(public_crop__name__icontains=search) | Q(public_crop__variety__icontains=search),
        )
    if since is not None:
        filtered = filtered.filter(created_at__gte=_day_start(since))
    if until is not None:
        filtered = filtered.filter(created_at__lt=_day_start(until + timedelta(days=1)))
    if reported:
        filtered = filtered.filter(open_report_count__gt=0)
    return filtered.order_by('-created_at', '-id')


@transaction.atomic
def mark_live_contributions_seen(ids: Iterable[int], moderator: Any) -> int:
    """Mark live contributions as seen by a moderator; seeing is not reviewing."""
    updated = PublicCropChangeProposal.objects.filter(
        pk__in=list(ids),
        status__in=(
            PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED,
        ),
        moderator_seen_at__isnull=True,
    ).update(moderator_seen_at=timezone.now(), moderator_seen_by=moderator)
    if updated:
        refresh_moderation_summary(bump=False)
    return updated


# --- Conflict-aware revert ------------------------------------------------

@dataclass(frozen=True)
class RevertGroup:
    group: str
    fields: tuple[str, ...]
    status: str
    live: dict[str, Any]
    previous: dict[str, Any]
    current: dict[str, Any]

    def as_dict(self) -> dict[str, Any]:
        return {
            'group': self.group, 'fields': list(self.fields), 'status': self.status,
            'live': self.live, 'previous': self.previous, 'current': self.current,
        }


@dataclass(frozen=True)
class RevertPreview:
    contribution_id: int
    kind: str
    current_version: int
    live_version: int | None
    groups: tuple[RevertGroup, ...] = ()
    blocker: str | None = None
    later_versions: int = 0
    details: dict[str, Any] = field(default_factory=dict)

    @property
    def revertible_groups(self) -> list[str]:
        return [group.group for group in self.groups if group.status == GROUP_REVERTIBLE]

    def as_payload(self) -> dict[str, Any]:
        return {
            'contribution': self.contribution_id,
            'kind': self.kind,
            'current_version': self.current_version,
            'live_version': self.live_version,
            'groups': [group.as_dict() for group in self.groups],
            'blocker': self.blocker,
            'later_versions': self.later_versions,
        }


def _previous_values(
    public_crop: PublicCrop, contribution: PublicCropChangeProposal, fields: Iterable[str],
) -> dict[str, Any]:
    recorded = (contribution.base_state or {}).get('fields') or {}
    return {name: (recorded.get(name) or {}).get('value') for name in fields}


def _edit_revert_groups(
    contribution: PublicCropChangeProposal, public_crop: PublicCrop,
) -> tuple[RevertGroup, ...]:
    from farm.services.public_crop_proposals import proposal_field_groups, proposed_fields
    from farm.services.public_crops import build_public_crop_snapshot

    applied = contribution.proposed_data or {}
    snapshot = build_public_crop_snapshot(public_crop)
    groups = []
    for key, group_fields in proposal_field_groups(proposed_fields(applied)):
        previous = _previous_values(public_crop, contribution, group_fields)
        live = {name: applied[name] if name in applied else previous[name] for name in group_fields}
        current = {name: snapshot.get(name) for name in group_fields}
        if all(same_snapshot_value(current[name], live[name], field=name) for name in group_fields):
            status = GROUP_REVERTIBLE
        elif all(
            same_snapshot_value(current[name], previous[name], field=name) for name in group_fields
        ):
            status = GROUP_ALREADY_REVERTED
        else:
            status = GROUP_CONFLICT
        groups.append(RevertGroup(
            group=key, fields=group_fields, status=status,
            live=json_safe(live), previous=json_safe(previous), current=json_safe(current),
        ))
    return tuple(groups)


def _has_published_varieties(general_entry: PublicCrop) -> bool:
    if general_entry.crop_species_id is None:
        return False
    return PublicCrop.objects.filter(
        crop_species_id=general_entry.crop_species_id, status=PublicCrop.STATUS_PUBLISHED,
    ).exclude(variety='').exists()


def build_revert_preview(contribution: PublicCropChangeProposal) -> RevertPreview:
    """Which groups of a live contribution a revert would restore, and which it would leave."""
    public_crop = contribution.public_crop
    common = {
        'contribution_id': contribution.pk,
        'kind': contribution.kind,
        'current_version': public_crop.version,
        'live_version': contribution.live_version,
    }
    if contribution.status != PublicCropChangeProposal.STATUS_LIVE:
        return RevertPreview(**common, blocker='not_live')
    if contribution.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        later = max(public_crop.version - (contribution.live_version or public_crop.version), 0)
        if public_crop.status != PublicCrop.STATUS_PUBLISHED:
            return RevertPreview(**common, blocker='entry_not_published')
        if later:
            return RevertPreview(**common, blocker='later_versions', later_versions=later)
        if not public_crop.variety and _has_published_varieties(public_crop):
            # Removing a general entry would leave its varieties without the
            # values they inherit; a moderator decides on those first.
            return RevertPreview(**common, blocker='has_varieties')
        paired = contribution.paired_contribution
        if paired is not None and paired.status == PublicCropChangeProposal.STATUS_PENDING:
            return RevertPreview(**common, blocker='paired_proposal_pending')
        return RevertPreview(**common)
    groups = _edit_revert_groups(contribution, public_crop)
    blocker = None
    if not any(group.status == GROUP_REVERTIBLE for group in groups):
        blocker = (
            'already_reverted'
            if all(group.status == GROUP_ALREADY_REVERTED for group in groups)
            else 'conflict'
        )
    return RevertPreview(**common, groups=groups, blocker=blocker)


def _restore_values(
    locked: PublicCrop, contribution: PublicCropChangeProposal, fields: Iterable[str],
) -> dict[str, Any]:
    """The pre-contribution values of ``fields`` in the form a write stores them."""
    from farm.services.public_crops import public_crop_revision_values

    fields = list(fields)
    revision = (
        locked.revisions.filter(version=contribution.base_version).first()
        if contribution.base_version is not None else None
    )
    if revision is not None:
        values = public_crop_revision_values(locked, revision)
        return {name: values.get(name) for name in fields}
    return _previous_values(locked, contribution, fields)


def _restored_provenance(
    locked: PublicCrop,
    contribution: PublicCropChangeProposal,
    groups: Iterable[str],
) -> dict[str, Any]:
    """Provenance after the revert: only what the restored version itself recorded.

    A reverted group gets back exactly the provenance of the version before
    the contribution, or none, so no newer source, review status or
    protection is attached to an older value (and none the contribution
    brought in survives it).
    """
    from farm.services.public_crop_provenance import group_fields_for_key
    from farm.services.public_crops import build_public_crop_snapshot

    current = (
        copy.deepcopy(locked.field_provenance)
        if isinstance(locked.field_provenance, dict) else {}
    )
    revision = (
        locked.revisions.filter(version=contribution.base_version).first()
        if contribution.base_version is not None else None
    )
    recorded = revision.field_provenance if revision is not None and isinstance(
        revision.field_provenance, dict) else {}
    snapshot = build_public_crop_snapshot(locked)
    for group in groups:
        has_value = any(
            not is_unset_crop_value(snapshot.get(name)) for name in group_fields_for_key(group)
        )
        if has_value and isinstance(recorded.get(group), Mapping):
            current[group] = copy.deepcopy(recorded[group])
        else:
            current.pop(group, None)
    return current


def _lock_live_contribution(contribution_id: int) -> PublicCropChangeProposal:
    return (
        PublicCropChangeProposal.objects.select_for_update(of=('self',))
        .select_related('public_crop', 'proposed_by', 'paired_contribution')
        .get(pk=contribution_id)
    )


def _finish_revert(
    contribution: PublicCropChangeProposal, moderator: Any, result: dict[str, Any],
) -> None:
    from farm.services.public_crops import notify_change_proposal_reviewed

    contribution.status = PublicCropChangeProposal.STATUS_REVERTED
    contribution.reverted_at = timezone.now()
    contribution.reverted_by = moderator
    contribution.revert_result = result
    if contribution.moderator_seen_at is None:
        contribution.moderator_seen_at = contribution.reverted_at
        contribution.moderator_seen_by = moderator
    contribution.save(update_fields=[
        'status', 'reverted_at', 'reverted_by', 'revert_result',
        'moderator_seen_at', 'moderator_seen_by', 'updated_at',
    ])
    notify_change_proposal_reviewed(contribution)
    refresh_moderation_summary(bump=False)


@transaction.atomic
def revert_live_contribution(
    *, contribution_id: int, moderator: Any, expected_version: Any,
) -> RevertPreview:
    """Undo a live contribution without erasing later valid edits.

    Every group still showing the contributed value goes back to the value
    and provenance of the version before the contribution, as one new
    version by the moderator. A group a later edit changed is left as it is
    and reported. A live new entry is removed only while nobody edited it
    since and its reviewed half (if any) is decided.
    """
    from farm.services.public_crops import (
        _save_edited_public_crop,
        build_public_crop_snapshot,
        create_public_crop_revision,
        ensure_public_crop_revision,
        remove_public_crop,
        set_crop_field_value,
    )

    contribution = _lock_live_contribution(contribution_id)
    locked = PublicCrop.objects.select_for_update().get(pk=contribution.public_crop_id)
    contribution.public_crop = locked
    if type(expected_version) is not int:
        raise LiveContributionError('review_state_required', 'expected_version is required.')
    if expected_version != locked.version:
        raise LiveContributionError(
            'live_contribution_revert_stale', 'The entry changed since the preview.',
            current_version=locked.version,
        )
    preview = build_revert_preview(contribution)
    if preview.blocker is not None:
        raise LiveContributionError(
            f'live_contribution_revert_{preview.blocker}',
            'This live contribution cannot be reverted.',
            preview=preview.as_payload(),
        )
    if contribution.kind == PublicCropChangeProposal.KIND_NEW_PUBLISH:
        remove_public_crop(
            public_crop=locked, user=moderator,
            reason=PublicCrop.REMOVAL_REASON_CONTRIBUTION_REVERTED,
            force_moderator_reason=True,
        )
        _finish_revert(contribution, moderator, {'removed_entry': True})
        return preview
    revertible = preview.revertible_groups
    fields = [
        name for group in preview.groups if group.group in revertible for name in group.fields
    ]
    ensure_public_crop_revision(locked)
    previous_snapshot = build_public_crop_snapshot(locked)
    for name, value in _restore_values(locked, contribution, fields).items():
        set_crop_field_value(locked, name, value)
    locked.field_provenance = _restored_provenance(locked, contribution, revertible)
    _save_edited_public_crop(locked, [*fields, 'field_provenance'], user=moderator)
    create_public_crop_revision(
        public_crop=locked,
        user=moderator,
        action=PublicCropRevision.ACTION_UPDATED,
        previous_snapshot=previous_snapshot,
    )
    _finish_revert(contribution, moderator, {
        'reverted_groups': revertible,
        'conflict_groups': [
            group.group for group in preview.groups if group.status == GROUP_CONFLICT
        ],
        'reverted_version': locked.version,
    })
    return preview


# --- Counts ---------------------------------------------------------------

def contribution_counts() -> dict[str, int]:
    """Simple counts for the moderation page, in one grouped query plus one for conflicts.

    ``conflict`` counts pending proposals whose entry changed after their
    recorded base, which a moderator has to review against the newer values.
    ``partial_submissions`` counts submissions split into a live and a
    reviewed half.
    """
    rows = PublicCropChangeProposal.objects.order_by().values('status').annotate(total=Count('id'))
    by_status = {row['status']: int(row['total']) for row in rows}
    status = PublicCropChangeProposal
    conflict = PublicCropChangeProposal.objects.filter(
        status=status.STATUS_PENDING,
        kind=status.KIND_EDIT,
        base_version__isnull=False,
        base_version__lt=F('public_crop__version'),
    ).count()
    partial_submissions = PublicCropChangeProposal.objects.filter(
        status__in=(status.STATUS_LIVE, status.STATUS_REVERTED),
        paired_contribution__isnull=False,
    ).count()
    return {
        'queued': by_status.get(status.STATUS_PENDING, 0),
        'live': by_status.get(status.STATUS_LIVE, 0),
        'partial_submissions': partial_submissions,
        'accepted': by_status.get(status.STATUS_APPROVED, 0),
        'partially_accepted': by_status.get(status.STATUS_PARTIALLY_APPROVED, 0),
        'rejected': by_status.get(status.STATUS_REJECTED, 0),
        'reverted': by_status.get(status.STATUS_REVERTED, 0),
        'conflict': conflict,
    }
