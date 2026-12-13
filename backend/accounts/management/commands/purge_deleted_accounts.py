from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.db.models import Q, QuerySet
from django.utils import timezone

from accounts.models import AccountDeletionRequest
from accounts.services import finalize_account_deletion
from accounts.trust import erase_trust_decisions_without_subject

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
    """Permanently delete accounts whose recovery window has ended."""

    help = (
        'Permanently delete accounts whose 14-day recovery window has ended. '
        'With --legacy-anonymized, also delete accounts an earlier release only '
        'anonymized. See docs/account-deletion.md.'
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

        if legacy:
            erased = erase_trust_decisions_without_subject()
            self.stdout.write(f'Deleted {erased} trust decisions about deleted accounts.')

        self.stdout.write(
            self.style.SUCCESS(
                f'{now.isoformat()} Finalized {len(finalized_user_ids)} accounts. '
                f'user_ids={finalized_user_ids}'
            )
        )
        if failed_user_ids:
            raise CommandError(
                f'{len(failed_user_ids)} accounts could not be deleted and stay scheduled: '
                f'user_ids={failed_user_ids}'
            )
