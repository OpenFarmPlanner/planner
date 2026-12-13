"""Retention of superseded contributor-trust history (#2531).

The current trust level and the decision that justifies it stay as long as
the account exists. A decision, a replaced reason or a switch change that a
newer one superseded is deleted at the latest six calendar months after the
supersession; expiry never touches the current level or the current
decision, so it cannot lift a restriction or grant publication rights.
See docs/account-trust-levels.md#retention-of-trust-and-moderation-data.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, Q, QuerySet

from farm.services.seasons import add_months

from .models import AccountTrustProfile, AccountTrustTransition, CropLibraryPublicationSwitchEvent
from .trust import erase_trust_decisions_without_subject

User = get_user_model()

TRUST_HISTORY_RETENTION_MONTHS = 6
# The cleanup runs daily. Deleting what reaches its deadline within the next
# two days keeps the six-month maximum even when one run fails.
TRUST_HISTORY_CLEANUP_LEAD = timedelta(days=2)
DEFAULT_BATCH_SIZE = 500
# Shifting back by calendar months can land up to three days before the
# earliest moment whose deadline has passed (31 August -> 28 February);
# candidates inside this slack are checked exactly.
_MONTH_CLAMP_SLACK = timedelta(days=4)

SupersededModel = type[AccountTrustTransition] | type[CropLibraryPublicationSwitchEvent]


@dataclass(frozen=True)
class TrustHistoryExpiry:
    """What one cleanup run marked, deleted and cleared (or would, in a dry run)."""

    marked_superseded: int
    deleted_decisions: int
    deleted_switch_changes: int
    deleted_decisions_without_account: int
    cleared_profiles: int


def retention_deadline(superseded_at: datetime) -> datetime:
    """When a superseded record must be gone: six calendar months after supersession.

    Same day of the month and time of day in UTC; a day the target month
    lacks becomes its last day (31 August -> 28 or 29 February).

    :param superseded_at: When a newer decision or change replaced the record.
    :return: The latest moment the record may still exist.
    """
    return _shift_months(superseded_at, TRUST_HISTORY_RETENTION_MONTHS)


def is_due_for_deletion(superseded_at: datetime, *, now: datetime) -> bool:
    """Whether the cleanup at ``now`` deletes a record superseded at ``superseded_at``.

    :param superseded_at: When the record was superseded.
    :param now: Time of the cleanup run.
    :return: True once the deadline lies within the cleanup lead time.
    """
    return retention_deadline(superseded_at) <= now + TRUST_HISTORY_CLEANUP_LEAD


def expire_trust_history(
    *, now: datetime, dry_run: bool = False, batch_size: int = DEFAULT_BATCH_SIZE,
) -> TrustHistoryExpiry:
    """Delete superseded trust history whose retention ends; idempotent and batched.

    :param now: Reference time of this run.
    :param dry_run: Only count; change nothing.
    :param batch_size: Rows deleted per transaction.
    :return: Counts of what was (or would be) changed.
    """
    marked = _mark_superseded_records(dry_run=dry_run)
    deleted_decisions = _delete_expired(
        AccountTrustTransition, now=now, dry_run=dry_run, batch_size=batch_size,
    )
    deleted_switch_changes = _delete_expired(
        CropLibraryPublicationSwitchEvent, now=now, dry_run=dry_run, batch_size=batch_size,
    )
    if dry_run:
        without_account = AccountTrustTransition.objects.filter(subject__isnull=True).count()
    else:
        without_account = erase_trust_decisions_without_subject()
    return TrustHistoryExpiry(
        marked_superseded=marked,
        deleted_decisions=deleted_decisions,
        deleted_switch_changes=deleted_switch_changes,
        deleted_decisions_without_account=without_account,
        cleared_profiles=_clear_superseded_profile_fields(now=now, dry_run=dry_run),
    )


def _shift_months(moment: datetime, months: int) -> datetime:
    utc_moment = moment.astimezone(UTC)
    return datetime.combine(add_months(utc_moment.date(), months), utc_moment.timetz())


def _candidate_bound(now: datetime) -> datetime:
    """A supersession time after which no record is due yet (a superset bound)."""
    return _shift_months(now + TRUST_HISTORY_CLEANUP_LEAD, -TRUST_HISTORY_RETENTION_MONTHS) + (
        _MONTH_CLAMP_SLACK
    )


def _mark_superseded_records(*, dry_run: bool) -> int:
    """Give every record that is not the newest of its chain its supersession time.

    Writes keep exactly one current record per chain; this repairs rows from
    before ``superseded_at`` existed (#2531) and a concurrent first switch
    change. A record is superseded when its successor was created.
    """
    marked = 0
    subject_ids = (
        AccountTrustTransition.objects.filter(superseded_at__isnull=True, subject__isnull=False)
        .values('subject_id').annotate(current=Count('id')).filter(current__gt=1)
        .values_list('subject_id', flat=True)
    )
    for subject_id in list(subject_ids):
        with transaction.atomic():
            # The same lock as set_contributor_trust, so a new decision cannot interleave.
            User.objects.select_for_update().filter(pk=subject_id).first()
            marked += _mark_chain(
                AccountTrustTransition.objects.filter(subject_id=subject_id), dry_run=dry_run,
            )
    events = CropLibraryPublicationSwitchEvent.objects.filter(superseded_at__isnull=True)
    if events.count() > 1:
        with transaction.atomic():
            list(events.select_for_update())
            marked += _mark_chain(CropLibraryPublicationSwitchEvent.objects.all(), dry_run=dry_run)
    return marked


def _mark_chain(
    queryset: QuerySet[AccountTrustTransition] | QuerySet[CropLibraryPublicationSwitchEvent],
    *,
    dry_run: bool,
) -> int:
    current = queryset.filter(superseded_at__isnull=True)
    oldest_current = current.order_by('created_at', 'id').first()
    if oldest_current is None:
        return 0
    chain = list(
        queryset.filter(created_at__gte=oldest_current.created_at)
        .order_by('created_at', 'id').only('pk', 'created_at', 'superseded_at')
    )
    stale = []
    for record, successor in zip(chain, chain[1:], strict=False):
        if record.superseded_at is None:
            record.superseded_at = successor.created_at
            stale.append(record)
    if stale and not dry_run:
        queryset.model.objects.bulk_update(stale, ['superseded_at'])
    return len(stale)


def _delete_expired(
    model: SupersededModel, *, now: datetime, dry_run: bool, batch_size: int,
) -> int:
    candidates = model.objects.filter(
        superseded_at__isnull=False, superseded_at__lte=_candidate_bound(now),
    ).order_by('superseded_at', 'pk')
    if dry_run:
        return sum(
            1 for superseded_at in candidates.values_list('superseded_at', flat=True).iterator()
            if is_due_for_deletion(superseded_at, now=now)
        )
    deleted_total = 0
    while True:
        batch = list(candidates.values_list('pk', 'superseded_at')[:batch_size])
        # The deadline grows with the supersession time, so the due rows are a prefix.
        due = [pk for pk, superseded_at in batch if is_due_for_deletion(superseded_at, now=now)]
        if not due:
            return deleted_total
        with transaction.atomic():
            # Only superseded rows: the current record is never deleted.
            deleted, _ = model.objects.filter(pk__in=due, superseded_at__isnull=False).delete()
        deleted_total += deleted
        if len(due) < batch_size or deleted == 0:
            return deleted_total


def _clear_superseded_profile_fields(*, now: datetime, dry_run: bool) -> int:
    """Clear profile timestamps that record a classification the account no longer has.

    ``write_limit_lifted_at`` has had no purpose since #2376; the record of a
    promotion that migration 0022 revoked expires six calendar months after
    the revocation; ``established_at`` stays only while the account is trusted.
    The level itself is never changed.
    """
    revoked = AccountTrustProfile.objects.filter(
        automatic_trust_revoked_at__isnull=False,
        automatic_trust_revoked_at__lte=_candidate_bound(now),
    ).values_list('pk', 'automatic_trust_revoked_at')
    expired_ids = [pk for pk, revoked_at in revoked if is_due_for_deletion(revoked_at, now=now)]
    not_trusted = ~Q(trust_level=AccountTrustProfile.TRUST_ESTABLISHED)
    stale_established = (
        Q(established_at__isnull=False)
        & not_trusted
        & (Q(automatic_trust_revoked_at__isnull=True) | Q(pk__in=expired_ids))
    )
    affected = AccountTrustProfile.objects.filter(
        Q(write_limit_lifted_at__isnull=False) | Q(pk__in=expired_ids) | stale_established,
    )
    if dry_run:
        return affected.count()
    with transaction.atomic():
        cleared = affected.count()
        AccountTrustProfile.objects.filter(write_limit_lifted_at__isnull=False).update(
            write_limit_lifted_at=None,
        )
        # Ordered before the revocation marker is cleared, which the condition reads.
        AccountTrustProfile.objects.filter(stale_established).update(established_at=None)
        AccountTrustProfile.objects.filter(pk__in=expired_ids).update(
            automatic_trust_revoked_at=None,
        )
    return cleared
