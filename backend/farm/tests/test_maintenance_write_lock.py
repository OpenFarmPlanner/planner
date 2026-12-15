"""The write lock and maintenance mode against the real API, for every kind of client."""

from tempfile import TemporaryDirectory

from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import Client, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from config import maintenance
from config.asgi import application
from farm.models import Crop, ProjectApiToken
from farm.tests.test_agent_api_tokens import ApiTokenTestBase

User = get_user_model()


def crop_payload(name: str) -> dict[str, str]:
    return {'name': name, 'variety': 'X'}


class WriteLockApiTests(ApiTokenTestBase):
    def setUp(self) -> None:
        super().setUp()
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        override = override_settings(MAINTENANCE_STATE_DIR=directory.name)
        override.enable()
        self.addCleanup(override.disable)
        self.session_client = APIClient()
        self.session_client.force_login(self.user)
        self.session_client.credentials(HTTP_X_PROJECT_ID=str(self.project.id))
        _, self.write_token = self.issue_token(scope=ProjectApiToken.SCOPE_WRITE)
        self.token_client = self.bearer_client(self.write_token)

    def assert_refused(self, response, code: str = 'write_locked') -> None:
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()['code'], code)
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertTrue(response['Retry-After'].isdigit())

    def test_saving_works_normally_before_the_lock(self) -> None:
        response = self.session_client.post('/api/crops/', crop_payload('Vor'), format='json')
        self.assertEqual(response.status_code, 201)

    def test_browser_session_writes_are_refused_and_nothing_is_stored(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        before = Crop.objects.count()
        response = self.session_client.post('/api/crops/', crop_payload('Nach'), format='json')
        self.assert_refused(response)
        patched = self.session_client.patch(
            f'/api/crops/{self.crop.id}/', {'name': 'Renamed'}, format='json',
        )
        self.assert_refused(patched)
        deleted = self.session_client.delete(f'/api/crops/{self.crop.id}/')
        self.assert_refused(deleted)
        self.assertEqual(Crop.objects.count(), before)
        self.crop.refresh_from_db()
        self.assertEqual(self.crop.name, 'Brokkoli')

    def test_api_token_writes_are_refused_and_reads_continue(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        refused = self.token_client.post('/api/crops/', crop_payload('Agent'), format='json')
        self.assert_refused(refused)
        self.assertFalse(Crop.objects.filter(name='Agent').exists())
        self.assertEqual(self.token_client.get('/api/crops/').status_code, 200)
        self.assertEqual(self.session_client.get('/api/crops/').status_code, 200)

    def test_refusal_happens_before_authentication_and_leaks_no_isolation_info(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        foreign = self.token_client.patch(
            f'/api/crops/{self.foreign_crop.id}/', {'name': 'x'}, format='json',
        )
        missing = self.token_client.patch('/api/crops/999999/', {'name': 'x'}, format='json')
        anonymous = APIClient().post('/api/crops/', {'name': 'x'}, format='json')
        self.assertEqual(foreign.json(), missing.json())
        self.assertEqual(foreign.json(), anonymous.json())

    def test_mcp_posts_are_refused(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        response = self.token_client.post(
            '/api/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, format='json',
        )
        self.assert_refused(response)

    def test_admin_login_form_gets_an_html_refusal(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        response = self.client.post(
            '/admin/login/', {'username': 'a', 'password': 'b'}, HTTP_ACCEPT='text/html',
        )
        self.assertEqual(response.status_code, 503)
        self.assertTrue(response['Content-Type'].startswith('text/html'))
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertEqual(self.client.get('/admin/login/').status_code, 200)

    def test_manual_release_restores_saving_without_restart(self) -> None:
        maintenance.enable_write_lock(60, drain_timeout=1)
        self.assert_refused(
            self.session_client.post('/api/crops/', crop_payload('A'), format='json')
        )
        maintenance.disable_write_lock()
        self.assertEqual(
            self.session_client.post('/api/crops/', crop_payload('A'), format='json').status_code,
            201,
        )

    def test_maintenance_refuses_reads_but_not_the_health_probe(self) -> None:
        maintenance.enable_maintenance(60, drain_timeout=1)
        self.assert_refused(self.session_client.get('/api/crops/'), code='maintenance')
        self.assert_refused(self.token_client.get('/api/crops/'), code='maintenance')
        health = APIClient().get('/api/health/')
        self.assertEqual(health.status_code, 200)

    def test_cached_refusal_cannot_leak_across_projects(self) -> None:
        maintenance.enable_maintenance(60, drain_timeout=1)
        response = self.session_client.get(
            '/api/crops/', HTTP_X_PROJECT_ID=str(self.foreign_project.id),
        )
        self.assertEqual(response.status_code, 503)
        self.assertIn('no-store', response['Cache-Control'])
        self.assertNotIn('Foreign', response.content.decode())


class MaintenanceWebSocketTests(TransactionTestCase):
    """The real ASGI router: maintenance closes sockets deliberately, the write lock does not."""

    def setUp(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        override = override_settings(MAINTENANCE_STATE_DIR=directory.name)
        override.enable()
        self.addCleanup(override.disable)
        user = User.objects.create_user(username='ws-user', password='pw')
        client = Client()
        client.force_login(user)
        self.cookie = (b'cookie', f'sessionid={client.cookies["sessionid"].value}'.encode())

    async def _connect(self) -> tuple[bool, dict | None]:
        communicator = WebsocketCommunicator(
            application,
            '/ws/notifications/',
            headers=[self.cookie, (b'host', b'localhost'), (b'origin', b'http://localhost')],
        )
        connected, _ = await communicator.connect()
        message = await communicator.receive_output(timeout=1) if connected else None
        await communicator.disconnect()
        return connected, message

    def test_maintenance_closes_the_handshake_with_the_maintenance_code(self) -> None:
        maintenance.enable_maintenance(30, drain_timeout=1)
        connected, message = async_to_sync(self._connect)()
        self.assertTrue(connected)
        self.assertEqual(message['type'], 'websocket.close')
        self.assertEqual(message['code'], 4503)

    def test_write_lock_keeps_the_read_only_socket_open(self) -> None:
        maintenance.enable_write_lock(30, drain_timeout=1)
        async def connect_only() -> bool:
            communicator = WebsocketCommunicator(
                application,
                '/ws/notifications/',
                headers=[self.cookie, (b'host', b'localhost'), (b'origin', b'http://localhost')],
            )
            connected, _ = await communicator.connect()
            await communicator.disconnect()
            return connected
        self.assertTrue(async_to_sync(connect_only)())
