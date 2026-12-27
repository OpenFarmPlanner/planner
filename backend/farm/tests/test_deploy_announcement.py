"""Deploy announcement over the notification WebSocket and its REST fallback."""

from datetime import UTC, datetime, timedelta
from tempfile import TemporaryDirectory
from unittest.mock import patch

from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.db import connection
from django.test import Client, TestCase, TransactionTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from config import deploy_announcement, maintenance
from config.asgi import application
from notifications import consumers
from notifications.realtime import broadcast_deploy_announcement_changed

User = get_user_model()


class StateDirectoryMixin:
    def use_state_directory(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)  # type: ignore[attr-defined]
        override = override_settings(MAINTENANCE_STATE_DIR=directory.name)
        override.enable()
        self.addCleanup(override.disable)  # type: ignore[attr-defined]


class DeployAnnouncementRestTests(StateDirectoryMixin, TestCase):
    def setUp(self) -> None:
        self.use_state_directory()

    def test_nothing_announced(self) -> None:
        response = APIClient().get('/api/deploy-announcement/')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()['announcement'])
        self.assertRegex(response.json()['version'], r'^\d+\.\d+\.\d+$')
        self.assertEqual(response['Cache-Control'], 'no-store')

    def test_announced_deploy_reports_the_remaining_seconds(self) -> None:
        deploy_announcement.announce(datetime.now(UTC) + timedelta(minutes=3))
        body = APIClient().get('/api/deploy-announcement/').json()
        self.assertIn(body['announcement']['remaining_seconds'], range(178, 181))

    def test_there_is_no_way_to_set_the_state_over_http(self) -> None:
        client = APIClient()
        client.force_authenticate(User.objects.create_superuser('root', 'r@example.com', 'pw'))
        for method in ('post', 'put', 'patch', 'delete'):
            response = getattr(client, method)('/api/deploy-announcement/', {'deploy_at': 'x'})
            self.assertIn(response.status_code, (405, 503), method)
        self.assertIsNone(deploy_announcement.current_announcement())

    def test_it_reads_no_database_and_stays_reachable_during_the_write_lock(self) -> None:
        deploy_announcement.announce(datetime.now(UTC) + timedelta(minutes=3))
        maintenance.enable_write_lock(60, drain_timeout=1)
        with CaptureQueriesContext(connection) as queries:
            response = APIClient().get('/api/deploy-announcement/')
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body['maintenance_locked'])
        self.assertGreater(body['expected_duration_seconds'], 0)
        self.assertIsNotNone(body['update_remaining_seconds'])
        statements = [query['sql'] for query in queries if 'SAVEPOINT' not in query['sql']]
        self.assertEqual(statements, [])

    def test_maintenance_refuses_it_like_every_other_request(self) -> None:
        maintenance.enable_maintenance(60, drain_timeout=1)
        response = APIClient().get('/api/deploy-announcement/')
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()['code'], 'maintenance')


class DeployAnnouncementSocketTests(StateDirectoryMixin, TransactionTestCase):
    def setUp(self) -> None:
        self.use_state_directory()
        patcher = patch.object(consumers, 'DEPLOY_ANNOUNCEMENT_WATCH_SECONDS', 0.05)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.cookies = {
            name: self._cookie(name)
            for name in ('late', 'quiet', 'one', 'two', 'watcher', 'expiring', 'locker')
        }

    def _cookie(self, username: str) -> tuple[bytes, bytes]:
        user = User.objects.create_user(username=username, password='pw')
        client = Client()
        client.force_login(user)
        return (b'cookie', f'sessionid={client.cookies["sessionid"].value}'.encode())

    def _communicator(self, username: str) -> WebsocketCommunicator:
        cookie = self.cookies[username]
        return WebsocketCommunicator(
            application,
            '/ws/notifications/',
            headers=[cookie, (b'host', b'localhost'), (b'origin', b'http://localhost')],
        )

    def test_a_socket_opened_during_the_countdown_gets_the_remaining_time(self) -> None:
        deploy_announcement.announce(datetime.now(UTC) + timedelta(minutes=3))

        async def scenario() -> dict:
            communicator = self._communicator('late')
            await communicator.connect()
            message = await communicator.receive_json_from(timeout=1)
            await communicator.disconnect()
            return message

        message = async_to_sync(scenario)()
        self.assertEqual(message['type'], 'deploy.announcement')
        self.assertIn(message['announcement']['remaining_seconds'], range(178, 181))
        self.assertIn('version', message)
        self.assertFalse(message['maintenance_locked'])
        self.assertIsNone(message['update_remaining_seconds'])
        self.assertEqual(message['expected_duration_seconds'], 240)

    def test_a_socket_without_an_announcement_hears_nothing(self) -> None:
        async def scenario() -> bool:
            communicator = self._communicator('quiet')
            await communicator.connect()
            silent = await communicator.receive_nothing(timeout=0.3)
            await communicator.disconnect()
            return silent

        self.assertTrue(async_to_sync(scenario)())

    def test_the_group_broadcast_reaches_every_open_socket_and_withdrawal_follows(self) -> None:
        async def scenario() -> tuple[dict, dict, dict]:
            first, second = self._communicator('one'), self._communicator('two')
            await first.connect()
            await second.connect()
            # Written and announced by another process: only the group tells the sockets.
            with patch.object(consumers, 'DEPLOY_ANNOUNCEMENT_WATCH_SECONDS', 3600):
                deploy_announcement.announce(datetime.now(UTC) + timedelta(minutes=5))
                await _broadcast()
                shown_first = await first.receive_json_from(timeout=1)
                shown_second = await second.receive_json_from(timeout=1)
                deploy_announcement.withdraw()
                await _broadcast()
                withdrawn = await first.receive_json_from(timeout=1)
            await first.disconnect()
            await second.disconnect()
            return shown_first, shown_second, withdrawn

        async def _broadcast() -> None:
            from asgiref.sync import sync_to_async
            await sync_to_async(broadcast_deploy_announcement_changed)()

        shown_first, shown_second, withdrawn = async_to_sync(scenario)()
        self.assertEqual(shown_first['type'], 'deploy.announcement')
        self.assertEqual(shown_second['announcement'], shown_first['announcement'])
        self.assertIn(shown_first['announcement']['remaining_seconds'], range(298, 301))
        self.assertIsNone(withdrawn['announcement'])

    def test_a_socket_hears_lock_start_and_end_without_any_announcement(self) -> None:
        async def scenario() -> tuple[dict, dict]:
            from asgiref.sync import sync_to_async

            communicator = self._communicator('locker')
            await communicator.connect()
            with patch.object(consumers, 'DEPLOY_ANNOUNCEMENT_WATCH_SECONDS', 3600):
                await sync_to_async(maintenance.enable_write_lock)(60, 1)
                await sync_to_async(broadcast_deploy_announcement_changed)()
                locked = await communicator.receive_json_from(timeout=1)
                await sync_to_async(maintenance.disable_write_lock)()
                await sync_to_async(broadcast_deploy_announcement_changed)()
                unlocked = await communicator.receive_json_from(timeout=1)
            await communicator.disconnect()
            return locked, unlocked

        locked, unlocked = async_to_sync(scenario)()
        self.assertIsNone(locked['announcement'])
        self.assertTrue(locked['maintenance_locked'])
        self.assertIn(locked['update_remaining_seconds'], range(238, 241))
        self.assertFalse(unlocked['maintenance_locked'])
        self.assertIsNone(unlocked['update_remaining_seconds'])

    def test_a_socket_the_broadcast_cannot_reach_still_learns_by_watching_the_file(self) -> None:
        async def scenario() -> dict:
            communicator = self._communicator('watcher')
            await communicator.connect()
            deploy_announcement.announce(datetime.now(UTC) + timedelta(minutes=5))
            message = await communicator.receive_json_from(timeout=2)
            await communicator.disconnect()
            return message

        message = async_to_sync(scenario)()
        self.assertEqual(message['type'], 'deploy.announcement')

    def test_an_expired_announcement_disappears_without_any_action(self) -> None:
        with override_settings(DEPLOY_ANNOUNCEMENT_GRACE_SECONDS=1):
            deploy_announcement.announce(datetime.now(UTC) + timedelta(seconds=1))

        async def scenario() -> tuple[dict, dict]:
            communicator = self._communicator('expiring')
            await communicator.connect()
            shown = await communicator.receive_json_from(timeout=1)
            gone = await communicator.receive_json_from(timeout=3)
            await communicator.disconnect()
            return shown, gone

        shown, gone = async_to_sync(scenario)()
        self.assertIsNotNone(shown['announcement'])
        self.assertIsNone(gone['announcement'])
        self.assertEqual(maintenance.current_mode(), maintenance.Mode.NONE)

    def test_anonymous_visitors_are_still_refused(self) -> None:
        async def scenario() -> bool:
            communicator = WebsocketCommunicator(
                application, '/ws/notifications/',
                headers=[(b'host', b'localhost'), (b'origin', b'http://localhost')],
            )
            connected, _ = await communicator.connect()
            return connected

        self.assertFalse(async_to_sync(scenario)())
