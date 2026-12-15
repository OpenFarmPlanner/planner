"""Deploy announcement: sentinel state, expiry, the operator command."""

from __future__ import annotations

import io
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, override_settings

from config import deploy_announcement
from config.deploy_announcement import InvalidAnnouncementTime

NOW = datetime(2026, 12, 15, 10, 0, tzinfo=UTC)


class AnnouncementTestCase(SimpleTestCase):
    def setUp(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name) / 'state'
        override = override_settings(
            MAINTENANCE_STATE_DIR=self.directory, DEPLOY_ANNOUNCEMENT_GRACE_SECONDS=600,
        )
        override.enable()
        self.addCleanup(override.disable)


class AnnouncementStateTests(AnnouncementTestCase):
    def test_nothing_is_announced_without_a_file(self) -> None:
        self.assertIsNone(deploy_announcement.current_announcement(NOW))
        self.assertIsNone(deploy_announcement.public_payload(NOW)['announcement'])

    def test_remaining_time_is_computed_by_the_server(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        later = NOW + timedelta(minutes=2)
        payload = deploy_announcement.public_payload(later)
        self.assertEqual(payload['announcement'], {'remaining_seconds': 180})
        self.assertIn('version', payload)

    def test_state_is_read_from_the_file_so_a_restarted_process_sees_it(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        self.assertTrue((self.directory / 'deploy-announcement').is_file())
        self.assertIsNotNone(deploy_announcement.current_announcement(NOW))

    def test_remaining_time_stops_at_zero_while_the_update_runs(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        during = NOW + timedelta(minutes=7)
        self.assertEqual(
            deploy_announcement.public_payload(during)['announcement'], {'remaining_seconds': 0},
        )

    def test_the_announcement_expires_on_its_own_after_the_grace_period(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        self.assertIsNotNone(
            deploy_announcement.current_announcement(NOW + timedelta(minutes=14, seconds=59)),
        )
        self.assertIsNone(
            deploy_announcement.current_announcement(NOW + timedelta(minutes=15)),
        )

    def test_reading_an_expired_announcement_writes_nothing(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        path = self.directory / 'deploy-announcement'
        before = path.read_bytes()
        deploy_announcement.current_announcement(NOW + timedelta(hours=1))
        self.assertEqual(path.read_bytes(), before)

    def test_withdraw_removes_it_and_is_idempotent(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        self.assertTrue(deploy_announcement.withdraw())
        self.assertFalse(deploy_announcement.withdraw())
        self.assertIsNone(deploy_announcement.current_announcement(NOW))

    def test_a_second_announcement_replaces_the_first(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        deploy_announcement.announce(NOW + timedelta(minutes=9), now=NOW)
        payload = deploy_announcement.public_payload(NOW)
        self.assertEqual(payload['announcement'], {'remaining_seconds': 540})

    def test_past_and_far_future_times_are_rejected(self) -> None:
        with self.assertRaises(InvalidAnnouncementTime):
            deploy_announcement.announce(NOW - timedelta(seconds=1), now=NOW)
        with self.assertRaises(InvalidAnnouncementTime):
            deploy_announcement.announce(NOW + timedelta(hours=25), now=NOW)

    def test_a_corrupt_file_means_no_announcement(self) -> None:
        self.directory.mkdir(parents=True)
        for content in ('not json', '[]', '{"deploy_at": "x"}'):
            (self.directory / 'deploy-announcement').write_text(content)
            self.assertIsNone(deploy_announcement.current_announcement(NOW))

    def test_the_state_never_touches_the_maintenance_sentinels(self) -> None:
        deploy_announcement.announce(NOW + timedelta(minutes=5), now=NOW)
        self.assertEqual(
            sorted(path.name for path in self.directory.iterdir()), ['deploy-announcement'],
        )


class AnnouncementCommandTests(AnnouncementTestCase):
    def run_command(self, *args: str) -> str:
        out = io.StringIO()
        call_command('maintenance', *args, stdout=out)
        return out.getvalue()

    def test_announce_in_minutes_and_status(self) -> None:
        self.run_command('announce', '--in-minutes', '5')
        status = json.loads(self.run_command('status', '--json'))
        self.assertIsNotNone(status['announced_deploy_at'])
        self.assertIn(status['announced_remaining_seconds'], range(298, 301))
        self.assertIn('announced=2', self.run_command('status'))

    def test_announce_at_an_iso_time_with_z_suffix(self) -> None:
        at = (datetime.now(UTC) + timedelta(minutes=10)).strftime('%Y-%m-%dT%H:%M:%SZ')
        self.run_command('announce', '--at', at)
        status = json.loads(self.run_command('status', '--json'))
        self.assertTrue(status['announced_deploy_at'].startswith(at[:16]))

    def test_withdraw_removes_the_announcement(self) -> None:
        self.run_command('announce', '--in-minutes', '5')
        self.run_command('withdraw')
        status = json.loads(self.run_command('status', '--json'))
        self.assertIsNone(status['announced_deploy_at'])
        self.assertIn('No announcement', self.run_command('withdraw'))

    def test_clear_after_an_aborted_deploy_also_withdraws_the_announcement(self) -> None:
        self.run_command('announce', '--in-minutes', '5')
        self.run_command('clear')
        self.assertIsNone(deploy_announcement.current_announcement())

    def test_unlock_and_stop_leave_the_announcement_alone(self) -> None:
        self.run_command('announce', '--in-minutes', '5')
        self.run_command('unlock-writes')
        self.run_command('stop')
        self.assertIsNotNone(deploy_announcement.current_announcement())

    def test_bad_times_fail_loudly(self) -> None:
        for args in (('--at', 'tomorrow-ish'), ('--in-minutes', '-1'), ('--in-minutes', '2000'),
                     ('--in-minutes', 'inf'), ('--in-minutes', 'nan')):
            with self.assertRaises(CommandError):
                self.run_command('announce', *args)
        self.assertIsNone(deploy_announcement.current_announcement())

    def test_announce_needs_a_time(self) -> None:
        with self.assertRaises(CommandError):
            self.run_command('announce')

    def test_an_unreachable_channel_layer_does_not_fail_the_command(self) -> None:
        with patch(
            'farm.management.commands.maintenance.broadcast_deploy_announcement_changed',
            side_effect=ConnectionError('redis down'),
        ):
            self.run_command('announce', '--in-minutes', '5')
        self.assertIsNotNone(deploy_announcement.current_announcement())

    def test_announce_and_withdraw_notify_the_open_sockets(self) -> None:
        with patch(
            'farm.management.commands.maintenance.broadcast_deploy_announcement_changed',
        ) as broadcast:
            self.run_command('announce', '--in-minutes', '5')
            self.run_command('withdraw')
        self.assertEqual(broadcast.call_count, 2)
