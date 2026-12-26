"""Retention of contributor-trust history (#2531, #2638).

Active non-default trust levels (``established`` or restricted) and the
decision that justifies them stay as long as the account exists. A current
decision resetting the account back to the default level (``new``), as well as
any decision, replaced reason or switch change that a newer one superseded, is
deleted at the latest six calendar months after that reset or supersession.
Expiry never touches the current level or an active non-default decision, so
it cannot lift a restriction or grant publication rights.
See docs/account-trust-levels.md#retention-of-trust-and-moderation-data.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, Q

from crops.models import PublicLibraryModeratorRoleEvent
from farm.services.seasons import add_months

from .models import AccountTrustProfile, AccountTrustTransition, CropLibraryPublicationSwitchEvent
from .trust import erase_trust_decisions_without_subject, mark_superseded_chain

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

SupersededModel = (
    type[AccountTrustTransition]
    | type[CropLibraryPublicationSwitchEvent]
    | type[PublicLibraryModeratorRoleEvent]
)


@dataclass(frozen=True)
class TrustHistoryExpiry:
    """What one cleanup run marked, deleted and cleared (or would, in a dry run)."""

    marked_superseded: int
    deleted_decisions: int
    deleted_switch_changes: int
    deleted_decisions_without_account: int
    cleared_profiles: int
    deleted_moderator_role_events: int = 0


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

    A dry run performs the real run in one transaction and rolls it back, so
    its counts include what reconstructed supersession times make due; it
    holds the run's row locks until it ends.

    :param now: Reference time of this run.
    :param dry_run: Only count; change nothing.
    :param batch_size: Rows deleted per transaction.
    :return: Counts of what was (or would be) changed.
    """
    if not dry_run:
        return _expire(now=now, batch_size=batch_size)
    with transaction.atomic():
        result = _expire(now=now, batch_size=batch_size)
        transaction.set_rollback(True)
    return result


def _expire(*, now: datetime, batch_size: int) -> TrustHistoryExpiry:
    marked = _mark_superseded_records()
    deleted_decisions = (
        _delete_expired(AccountTrustTransition, now=now, batch_size=batch_size)
        + _delete_expired_default_resets(now=now, batch_size=batch_size)
    )
    deleted_switch_changes = _delete_expired(
        CropLibraryPublicationSwitchEvent, now=now, batch_size=batch_size,
    )
    return TrustHistoryExpiry(
        marked_superseded=marked,
        deleted_decisions=deleted_decisions,
        deleted_switch_changes=deleted_switch_changes,
        deleted_decisions_without_account=erase_trust_decisions_without_subject(),
        cleared_profiles=_clear_superseded_profile_fields(now=now),
        # The moderator role record (#2923) follows the same retention.
        deleted_moderator_role_events=_delete_expired(
            PublicLibraryModeratorRoleEvent, now=now, batch_size=batch_size,
        ),
    )


def _shift_months(moment: datetime, months: int) -> datetime:
    utc_moment = moment.astimezone(UTC)
    return datetime.combine(add_months(utc_moment.date(), months), utc_moment.timetz())


def _candidate_bound(now: datetime) -> datetime:
    """A supersession time after which no record is due yet (a superset bound)."""
    return _shift_months(now + TRUST_HISTORY_CLEANUP_LEAD, -TRUST_HISTORY_RETENTION_MONTHS) + (
        _MONTH_CLAMP_SLACK
    )


def _mark_superseded_records() -> int:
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
            marked += mark_superseded_chain(
                AccountTrustTransition.objects.filter(subject_id=subject_id),
            )
    events = CropLibraryPublicationSwitchEvent.objects.filter(superseded_at__isnull=True)
    if events.count() > 1:
        with transaction.atomic():
            list(events.select_for_update())
            marked += mark_superseded_chain(CropLibraryPublicationSwitchEvent.objects.all())
    return marked


def _delete_expired(
    model: SupersededModel, *, now: datetime, batch_size: int,
) -> int:
    """Delete the due candidates, paging through all of them by supersession time.

    The deadline is not monotonic in the supersession time: clamping to a
    month end lets a later supersession fall due earlier (29 August 20:00 ->
    28 February 20:00, 31 August 08:00 -> 28 February 08:00), so rows that
    are not yet due can precede due ones and every candidate is checked.
    """
    candidates = model.objects.filter(
        superseded_at__isnull=False, superseded_at__lte=_candidate_bound(now),
    ).order_by('superseded_at', 'pk')
    deleted_total = 0
    page = candidates
    while True:
        batch = list(page.values_list('pk', 'superseded_at')[:batch_size])
        due = [pk for pk, superseded_at in batch if is_due_for_deletion(superseded_at, now=now)]
        if due:
            with transaction.atomic():
                # Only superseded rows: the current record is never deleted.
                deleted, _ = model.objects.filter(pk__in=due, superseded_at__isnull=False).delete()
            deleted_total += deleted
        if len(batch) < batch_size:
            return deleted_total
        last_pk, last_superseded_at = batch[-1]
        page = candidates.filter(
            Q(superseded_at__gt=last_superseded_at)
            | Q(superseded_at=last_superseded_at, pk__gt=last_pk),
        )


def _delete_expired_default_resets(*, now: datetime, batch_size: int) -> int:
    """Delete current resets back to ``new`` six calendar months after the reset (#2638)."""
    default_level = AccountTrustProfile.TRUST_NEW
    candidates = AccountTrustTransition.objects.filter(
        superseded_at__isnull=True,
        subject__isnull=False,
        to_level=default_level,
        subject__trust_profile__trust_level=default_level,
        created_at__lte=_candidate_bound(now),
    ).order_by('created_at', 'pk')
    deleted_total = 0
    page = candidates
    while True:
        batch = list(page.values_list('pk', 'created_at')[:batch_size])
        due = [pk for pk, created_at in batch if is_due_for_deletion(created_at, now=now)]
        if due:
            with transaction.atomic():
                deleted, _ = AccountTrustTransition.objects.filter(
                    pk__in=due,
                    superseded_at__isnull=True,
                    to_level=default_level,
                    subject__trust_profile__trust_level=default_level,
                ).delete()
            deleted_total += deleted
        if len(batch) < batch_size:
            return deleted_total
        last_pk, last_created_at = batch[-1]
        page = candidates.filter(
            Q(created_at__gt=last_created_at)
            | Q(created_at=last_created_at, pk__gt=last_pk),
        )


def _clear_superseded_profile_fields(*, now: datetime) -> int:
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
