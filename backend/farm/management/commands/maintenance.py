"""Switch the deploy maintenance state shared by all backend processes."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError, CommandParser

from config import deploy_announcement, maintenance
from config.maintenance import Mode
from notifications.realtime import broadcast_deploy_announcement_changed

logger = logging.getLogger(__name__)

EXIT_DRAIN_TIMEOUT = 2


class Command(BaseCommand):
    help = (
        'Control the deploy write lock and maintenance mode (docs/maintenance-mode.md). '
        'Actions: status, lock-writes, unlock-writes, start, stop, clear, announce, withdraw.'
    )

    def add_arguments(self, parser: CommandParser) -> None:
        sub = parser.add_subparsers(dest='action', required=True)
        status = sub.add_parser('status', help='Print the current state.')
        status.add_argument('--json', action='store_true', help='Machine-readable output.')
        for name, help_text in (
            ('lock-writes', 'Refuse all writes, then wait for running writes to finish.'),
            ('start', 'Refuse every request except the health probe (implies the write lock).'),
        ):
            action = sub.add_parser(name, help=help_text)
            action.add_argument('--retry-after', type=int, default=None, metavar='SECONDS')
            action.add_argument(
                '--wait-timeout', type=float, default=120.0, metavar='SECONDS',
                help='How long to wait for running writes (default 120).',
            )
        sub.add_parser('unlock-writes', help='Remove the write lock.')
        sub.add_parser('stop', help='Leave maintenance mode; a write lock stays on.')
        sub.add_parser(
            'clear', help='Remove the lock, maintenance and the announcement (aborted deploy).',
        )
        announce = sub.add_parser('announce', help='Announce a deploy to every open tab.')
        when = announce.add_mutually_exclusive_group(required=True)
        when.add_argument('--at', metavar='ISO8601', help='Deploy time, e.g. 2026-12-15T10:00:00Z.')
        when.add_argument('--in-minutes', type=float, metavar='MINUTES', help='Minutes from now.')
        sub.add_parser('withdraw', help='Withdraw the announcement (also after the update).')

    def handle(self, *args: Any, **options: Any) -> None:
        action = options['action']
        try:
            if action == 'status':
                self._status(as_json=options['json'])
            elif action in ('lock-writes', 'start'):
                self._enable(action, options['retry_after'], options['wait_timeout'])
            elif action == 'announce':
                self._announce(options['at'], options['in_minutes'])
            elif action == 'withdraw':
                self._withdraw()
            else:
                self._disable(action)
        except OSError as error:
            raise CommandError(
                f'Cannot update the maintenance state directory: {error.strerror or error}'
            ) from error

    def _enable(self, action: str, retry_after: int | None, wait_timeout: float) -> None:
        seconds = maintenance.bounded_retry_after(
            retry_after if retry_after is not None else settings.MAINTENANCE_DEFAULT_RETRY_AFTER
        )
        locking_writes = action == 'lock-writes'
        enable = maintenance.enable_write_lock if locking_writes else maintenance.enable_maintenance
        drained = enable(seconds, wait_timeout)
        self._notify_sockets()
        mode = 'write lock' if locking_writes else 'maintenance mode'
        if not drained:
            raise CommandError(
                f'The {mode} is on, but writes started earlier are still running after '
                f'{wait_timeout:g}s. Do not take the backup yet; run this action again '
                'to keep waiting.',
                returncode=EXIT_DRAIN_TIMEOUT,
            )
        self.stdout.write(f'The {mode} is on; no write is running.')

    def _disable(self, action: str) -> None:
        if action in ('unlock-writes', 'clear'):
            maintenance.disable_write_lock()
        if action in ('stop', 'clear'):
            maintenance.disable_maintenance()
        if action == 'clear':
            self._withdraw()
        else:
            self._notify_sockets()
        state = maintenance.current_state()
        self.stdout.write(f'Mode is now: {state.mode.value}.')

    def _announce(self, at: str | None, in_minutes: float | None) -> None:
        try:
            deploy_at = self._deploy_time(at, in_minutes)
            announcement = deploy_announcement.announce(deploy_at)
        except (ValueError, OverflowError, deploy_announcement.InvalidAnnouncementTime) as error:
            raise CommandError(str(error)) from error
        self._notify_sockets()
        self.stdout.write(
            f'Deploy announced for {announcement.deploy_at.isoformat(timespec="seconds")}; '
            f'it expires at {announcement.expires_at.isoformat(timespec="seconds")}.'
        )

    @staticmethod
    def _deploy_time(at: str | None, in_minutes: float | None) -> datetime:
        if in_minutes is not None:
            return datetime.now(UTC) + timedelta(minutes=in_minutes)
        try:
            parsed = datetime.fromisoformat((at or '').replace('Z', '+00:00'))
        except ValueError as error:
            raise ValueError(f'Cannot read "{at}" as an ISO 8601 time.') from error
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)

    def _withdraw(self) -> None:
        removed = deploy_announcement.withdraw()
        self._notify_sockets()
        self.stdout.write('The announcement is withdrawn.' if removed else 'No announcement.')

    def _notify_sockets(self) -> None:
        """Wake the open sockets now; their own polling is the fallback if this fails."""
        try:
            broadcast_deploy_announcement_changed()
        except Exception:
            logger.warning('The deploy announcement could not be broadcast.', exc_info=True)

    def _status(self, *, as_json: bool) -> None:
        state = maintenance.current_state()
        now = datetime.now(UTC)
        announcement = deploy_announcement.current_announcement(now)
        deploy_at = announcement.deploy_at.isoformat(timespec='seconds') if announcement else None
        if as_json:
            self.stdout.write(json.dumps({
                'mode': state.mode.value,
                'write_lock': state.mode is not Mode.NONE,
                'maintenance': state.mode is Mode.MAINTENANCE,
                'since': state.since,
                'retry_after': state.retry_after,
                'announced_deploy_at': deploy_at,
                'announced_remaining_seconds': (
                    announcement.remaining_seconds(now) if announcement else None
                ),
            }))
            return
        self.stdout.write(
            f'mode={state.mode.value} since={state.since or "-"} retry_after={state.retry_after} '
            f'announced={deploy_at or "-"}'
        )
