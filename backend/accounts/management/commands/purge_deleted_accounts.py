from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.db.models import Q, QuerySet
from django.utils import timezone

from accounts.models import AccountDeletionRequest
from accounts.services import finalize_account_deletion
from accounts.trust_retention import TrustHistoryExpiry, expire_trust_history

logger = logging.getLogger(__name__)


def due_deletion_requests(*, now: datetime, legacy: bool) -> QuerySet[AccountDeletionRequest]:
    """Deletion requests whose account must be deleted now."""
    due = Q(
        deleted_at__isnull=True,
        deletion_requested_at__isnull=False,
        scheduled_deletion_at__isnull=False,
        scheduled_deletion_at__lte=now,
    )
    if legacy:
        due |= Q(deleted_at__isnull=False)
    return AccountDeletionRequest.objects.filter(due).order_by('pk')


class Command(BaseCommand):
    """Permanently delete accounts whose recovery window has ended, then expire trust history."""

    help = (
        'Permanently delete accounts whose 14-day recovery window has ended, then delete '
        'superseded contributor-trust history whose six-month retention ends. Run daily. '
        'With --legacy-anonymized, also delete accounts an earlier release only '
        'anonymized. See docs/account-deletion.md and docs/account-trust-levels.md.'
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument(
            '--legacy-anonymized',
            action='store_true',
            help='Also delete accounts that an earlier release anonymized but kept (one-off '
            'cleanup; take a database backup first).',
        )
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='Only report which accounts would be deleted; change nothing.',
        )

    def handle(self, *args: tuple[str, ...], **options: Any) -> None:
        """
        Delete due accounts, each in its own transaction.

        :param args: Positional command arguments.
        :param options: Parsed command options.
        :return: None.
        """
        now = timezone.now()
        legacy = bool(options['legacy_anonymized'])
        requests = list(due_deletion_requests(now=now, legacy=legacy))

        if options['dry_run']:
            user_ids = [deletion.user_id for deletion in requests]
            self.stdout.write(
                f'{now.isoformat()} Dry run: would delete {len(user_ids)} accounts. '
                f'user_ids={user_ids}'
            )
            self._write_trust_history(expire_trust_history(now=now, dry_run=True), dry_run=True)
            return

        finalized_user_ids: list[int] = []
        failed_user_ids: list[int] = []
        for deletion in requests:
            try:
                result = finalize_account_deletion(deletion=deletion, finalized_at=now)
            except Exception:  # noqa: BLE001 - one failing account must not block the others
                logger.exception(
                    'Account deletion could not be finalized',
                    extra={'account_deletion_request_id': deletion.pk, 'user_id': deletion.user_id},
                )
                failed_user_ids.append(deletion.user_id)
                continue
            if result is not None:
                finalized_user_ids.append(result.user_id)

        self.stdout.write(
            self.style.SUCCESS(
                f'{now.isoformat()} Finalized {len(finalized_user_ids)} accounts. '
                f'user_ids={finalized_user_ids}'
            )
        )
        trust_history_failed = False
        try:
            self._write_trust_history(expire_trust_history(now=now), dry_run=False)
        except Exception:  # noqa: BLE001 - reported below so the run exits non-zero
            logger.exception('Trust history retention could not be applied')
            trust_history_failed = True

        problems = []
        if failed_user_ids:
            problems.append(
                f'{len(failed_user_ids)} accounts could not be deleted and stay scheduled: '
                f'user_ids={failed_user_ids}'
            )
        if trust_history_failed:
            problems.append('Superseded trust history could not be deleted; the next run retries.')
        if problems:
            raise CommandError(' '.join(problems))

    def _write_trust_history(self, expiry: TrustHistoryExpiry, *, dry_run: bool) -> None:
        verb = 'would delete' if dry_run else 'deleted'
        self.stdout.write(
            f'Trust history: {verb} {expiry.deleted_decisions} superseded decisions, '
            f'{expiry.deleted_switch_changes} superseded switch changes and '
            f'{expiry.deleted_decisions_without_account} decisions without account; '
            f'marked {expiry.marked_superseded} records superseded; '
            f'cleared outdated fields of {expiry.cleared_profiles} trust profiles.'
        )
        self.stdout.write(
            f'Moderator role records: {verb} '
            f'{expiry.deleted_moderator_role_events} superseded records.'
        )
