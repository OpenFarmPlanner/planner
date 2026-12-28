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

    def test_unlocked_payload_reports_duration_and_no_update_remaining(self) -> None:
        with override_settings(DEPLOY_EXPECTED_DURATION_SECONDS=300):
            payload = deploy_announcement.public_payload(NOW)
        self.assertEqual(payload['maintenance_locked'], False)
        self.assertEqual(payload['expected_duration_seconds'], 300)
        self.assertIsNone(payload['update_remaining_seconds'])

    def test_lock_without_announcement_reports_remaining_from_server_clock(self) -> None:
        from config import maintenance

        self.directory.mkdir(parents=True)
        started = NOW - timedelta(seconds=95)
        (self.directory / maintenance.WRITE_LOCK_FILE).write_text(
            json.dumps({'since': started.isoformat(), 'retry_after': 60}),
            encoding='utf-8',
        )
        with override_settings(DEPLOY_EXPECTED_DURATION_SECONDS=240):
            payload = deploy_announcement.public_payload(NOW)
        self.assertIsNone(payload['announcement'])
        self.assertEqual(payload['maintenance_locked'], True)
        self.assertEqual(payload['expected_duration_seconds'], 240)
        self.assertEqual(payload['update_remaining_seconds'], 145)

    def test_lock_uses_earliest_sentinel_so_maintenance_does_not_reset_timer(self) -> None:
        from config import maintenance

        self.directory.mkdir(parents=True)
        lock_since = NOW - timedelta(seconds=120)
        maint_since = NOW - timedelta(seconds=30)
        (self.directory / maintenance.WRITE_LOCK_FILE).write_text(
            json.dumps({'since': lock_since.isoformat(), 'retry_after': 60}),
            encoding='utf-8',
        )
        (self.directory / maintenance.MAINTENANCE_FILE).write_text(
            json.dumps({'since': maint_since.isoformat(), 'retry_after': 60}),
            encoding='utf-8',
        )
        with override_settings(DEPLOY_EXPECTED_DURATION_SECONDS=240):
            payload = deploy_announcement.public_payload(NOW)
        self.assertEqual(payload['update_remaining_seconds'], 120)

    def test_lock_outlasting_announcement_and_expected_duration_clamps_to_zero(self) -> None:
        from config import maintenance

        deploy_announcement.announce(NOW + timedelta(minutes=1), now=NOW)
        self.directory.mkdir(parents=True, exist_ok=True)
        lock_since = NOW + timedelta(minutes=1)
        (self.directory / maintenance.WRITE_LOCK_FILE).write_text(
            json.dumps({'since': lock_since.isoformat(), 'retry_after': 60}),
            encoding='utf-8',
        )
        later = NOW + timedelta(minutes=20)
        with override_settings(DEPLOY_EXPECTED_DURATION_SECONDS=240):
            payload = deploy_announcement.public_payload(later)
        self.assertIsNone(payload['announcement'])
        self.assertEqual(payload['maintenance_locked'], True)
        self.assertEqual(payload['update_remaining_seconds'], 0)

    def test_lock_with_missing_since_falls_back_to_announcement_or_duration(self) -> None:
        from config import maintenance

        self.directory.mkdir(parents=True, exist_ok=True)
        (self.directory / maintenance.WRITE_LOCK_FILE).write_text('', encoding='utf-8')
        with override_settings(DEPLOY_EXPECTED_DURATION_SECONDS=240):
            self.assertEqual(
                deploy_announcement.public_payload(NOW)['update_remaining_seconds'], 240,
            )
            deploy_announcement.announce(NOW + timedelta(seconds=10), now=NOW)
            self.assertEqual(
                deploy_announcement.public_payload(NOW + timedelta(seconds=70))[
                    'update_remaining_seconds'
                ],
                180,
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

    def test_lock_and_unlock_notify_the_open_sockets(self) -> None:
        with patch(
            'farm.management.commands.maintenance.broadcast_deploy_announcement_changed',
        ) as broadcast:
            self.run_command('lock-writes', '--wait-timeout', '1')
            self.run_command('unlock-writes')
        self.assertEqual(broadcast.call_count, 2)
