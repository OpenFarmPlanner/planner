"""Maintenance switch: state files, 503 contract, write drain, WebSocket gate, command."""

from __future__ import annotations

import asyncio
import io
import json
import os
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.http import HttpRequest, HttpResponse
from django.test import RequestFactory, SimpleTestCase, override_settings

from config import maintenance
from config.maintenance import Mode
from config.maintenance_middleware import MaintenanceMiddleware, MaintenanceWebsocketGate


class StateDirectoryTestCase(SimpleTestCase):
    def setUp(self) -> None:
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name) / 'state'
        override = override_settings(MAINTENANCE_STATE_DIR=self.directory)
        override.enable()
        self.addCleanup(override.disable)
        self.factory = RequestFactory()
        self.served: list[str] = []

    def get_response(self, request: HttpRequest) -> HttpResponse:
        self.served.append(request.method or '')
        return HttpResponse('served')

    @property
    def middleware(self) -> MaintenanceMiddleware:
        return MaintenanceMiddleware(self.get_response)


class MaintenanceStateTests(StateDirectoryTestCase):
    def test_no_state_directory_means_no_maintenance(self) -> None:
        self.assertEqual(maintenance.current_mode(), Mode.NONE)

    def test_state_is_read_from_files_so_a_new_process_sees_it(self) -> None:
        maintenance.enable_write_lock(45, drain_timeout=1)
        self.assertEqual(maintenance.current_mode(), Mode.WRITE_LOCK)
        # A restarted worker has no memory: only the files tell it.
        state = maintenance.current_state()
        self.assertEqual((state.mode, state.retry_after), (Mode.WRITE_LOCK, 45))
        self.assertIsNotNone(state.since)

    def test_maintenance_wins_over_write_lock_and_stop_keeps_the_lock(self) -> None:
        maintenance.enable_write_lock(30, drain_timeout=1)
        maintenance.enable_maintenance(30, drain_timeout=1)
        self.assertEqual(maintenance.current_mode(), Mode.MAINTENANCE)
        maintenance.disable_maintenance()
        self.assertEqual(maintenance.current_mode(), Mode.WRITE_LOCK)

    def test_retry_after_is_bounded(self) -> None:
        self.assertEqual(maintenance.bounded_retry_after(10**6), 300)
        self.assertEqual(maintenance.bounded_retry_after(0), 1)
        self.assertEqual(maintenance.bounded_retry_after('junk'), 60)

    def test_corrupt_sentinel_still_locks_with_default_retry_after(self) -> None:
        self.directory.mkdir(parents=True)
        (self.directory / maintenance.WRITE_LOCK_FILE).write_text('{not json')
        state = maintenance.current_state()
        self.assertEqual((state.mode, state.retry_after), (Mode.WRITE_LOCK, 60))

    def test_disable_without_state_is_a_noop(self) -> None:
        maintenance.disable_write_lock()
        maintenance.disable_maintenance()
        self.assertEqual(maintenance.current_mode(), Mode.NONE)


class MaintenanceMiddlewareContractTests(StateDirectoryTestCase):
    def test_everything_passes_without_state(self) -> None:
        for method in ('get', 'post', 'patch', 'delete'):
            response = self.middleware(getattr(self.factory, method)('/api/crops/'))
            self.assertEqual(response.status_code, 200)

    def test_write_lock_refuses_every_unsafe_method_and_serves_reads(self) -> None:
        maintenance.enable_write_lock(90, drain_timeout=1)
        for method in ('post', 'put', 'patch', 'delete'):
            response = getattr(self.factory, method)('/api/crops/')
            refused = self.middleware(response)
            self.assertEqual(refused.status_code, 503, method)
        for method in ('get', 'head', 'options'):
            self.assertEqual(
                self.middleware(getattr(self.factory, method)('/api/crops/')).status_code, 200,
            )
        self.assertEqual(self.served, ['GET', 'HEAD', 'OPTIONS'])

    def test_api_refusal_is_json_with_stable_code_and_headers(self) -> None:
        maintenance.enable_write_lock(90, drain_timeout=1)
        response = self.middleware(self.factory.post('/api/crops/'))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response['Retry-After'], '90')
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertEqual(response['Content-Type'], 'application/json')
        self.assertEqual(json.loads(response.content), {
            'code': 'write_locked',
            'detail': 'OpenFarmPlanner is being updated. Saving is possible again shortly.',
            'retry_after': 90,
        })

    def test_maintenance_refuses_reads_too_with_its_own_code(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        response = self.middleware(self.factory.get('/api/crops/'))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(json.loads(response.content)['code'], 'maintenance')
        self.assertEqual(response['Retry-After'], '20')
        self.assertEqual(self.served, [])

    def test_health_probe_is_exempt_in_every_mode(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        self.assertEqual(self.middleware(self.factory.get('/api/health/')).status_code, 200)
        self.assertEqual(self.middleware(self.factory.post('/api/health/')).status_code, 200)

    @override_settings(URL_PREFIX='planner')
    def test_health_probe_respects_the_url_prefix(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        self.assertEqual(self.middleware(self.factory.get('/planner/api/health/')).status_code, 200)
        self.assertEqual(self.middleware(self.factory.get('/api/health/')).status_code, 503)

    def test_admin_and_browser_navigation_get_html(self) -> None:
        maintenance.enable_write_lock(30, drain_timeout=1)
        response = self.middleware(self.factory.post('/admin/login/', HTTP_ACCEPT='text/html,*/*'))
        self.assertEqual(response.status_code, 503)
        self.assertTrue(response['Content-Type'].startswith('text/html'))
        self.assertEqual(response['Retry-After'], '30')
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertIn(b'being updated', response.content)

    def test_api_paths_stay_json_even_for_a_browser_accept_header(self) -> None:
        maintenance.enable_maintenance(30, drain_timeout=1)
        response = self.middleware(self.factory.get('/api/docs/', HTTP_ACCEPT='text/html'))
        self.assertEqual(response['Content-Type'], 'application/json')

    def test_refusal_is_not_an_error_log_entry(self) -> None:
        maintenance.enable_maintenance(30, drain_timeout=1)
        with self.assertNoLogs('django.request', level='ERROR'):
            self.middleware(self.factory.get('/api/crops/'))

    def test_refusal_leaks_neither_paths_nor_state_details(self) -> None:
        maintenance.enable_maintenance(30, drain_timeout=1)
        body = self.middleware(self.factory.get('/api/crops/')).content.decode()
        self.assertNotIn(str(self.directory), body)
        self.assertNotIn('since', body)

    def test_refusal_does_not_depend_on_credentials(self) -> None:
        maintenance.enable_write_lock(30, drain_timeout=1)
        anonymous = self.middleware(self.factory.post('/api/crops/'))
        forged = self.middleware(
            self.factory.post('/api/crops/', HTTP_AUTHORIZATION='Bearer not-a-token'),
        )
        self.assertEqual(anonymous.content, forged.content)


class WriteDrainTests(StateDirectoryTestCase):
    def test_lock_waits_for_a_write_that_started_before_it(self) -> None:
        entered, release = threading.Event(), threading.Event()
        results: list[int] = []

        def slow_view(request: HttpRequest) -> HttpResponse:
            entered.set()
            release.wait(5)
            return HttpResponse('saved')

        writer = threading.Thread(
            target=lambda: results.append(
                MaintenanceMiddleware(slow_view)(self.factory.post('/api/crops/')).status_code
            ),
        )
        writer.start()
        self.assertTrue(entered.wait(5))

        # The write is still running: the lock is on but not drained.
        self.assertFalse(maintenance.enable_write_lock(30, drain_timeout=0.3))
        # Writes arriving now are refused while the old one is still in flight.
        self.assertEqual(self.middleware(self.factory.post('/api/crops/')).status_code, 503)

        release.set()
        writer.join(5)
        self.assertEqual(results, [200])
        self.assertTrue(maintenance.drain_writers(timeout=1))

    def test_write_that_wins_the_race_with_the_sentinel_is_refused(self) -> None:
        # Ops publishes the sentinel after the writer passed its first check but
        # before it took the slot: the re-check under the slot must refuse.
        real_slot = maintenance.write_slot

        def slot_then_lock():
            maintenance._write_sentinel(maintenance.WRITE_LOCK_FILE, 30)
            return real_slot()

        with patch.object(maintenance, 'write_slot', slot_then_lock):
            response = self.middleware(self.factory.post('/api/crops/'))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.served, [])

    def test_a_failing_write_releases_the_slot(self) -> None:
        def failing(request: HttpRequest) -> HttpResponse:
            raise RuntimeError('boom')

        with self.assertRaises(RuntimeError):
            MaintenanceMiddleware(failing)(self.factory.post('/api/crops/'))
        self.assertTrue(maintenance.enable_write_lock(30, drain_timeout=0.5))

    def test_unusable_state_directory_fails_open_for_requests(self) -> None:
        with patch.object(maintenance, '_open_lock_file', side_effect=PermissionError):
            response = self.middleware(self.factory.post('/api/crops/'))
        self.assertEqual(response.status_code, 200)


class MaintenanceWebsocketGateTests(StateDirectoryTestCase):
    def run_gate(self, scope: dict) -> list[dict]:
        sent: list[dict] = []
        reached: list[bool] = []

        async def app(scope, receive, send):
            reached.append(True)

        async def receive():
            return {'type': 'websocket.connect'}

        async def send(message):
            sent.append(message)

        asyncio.run(MaintenanceWebsocketGate(app)(scope, receive, send))
        self.sent_app_reached = bool(reached)
        return sent

    def test_closes_with_the_maintenance_code_during_maintenance(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        sent = self.run_gate({'type': 'websocket'})
        self.assertFalse(self.sent_app_reached)
        self.assertEqual([m['type'] for m in sent], ['websocket.accept', 'websocket.close'])
        self.assertEqual(sent[1]['code'], 4503)

    def test_sends_a_503_when_the_server_supports_denial_responses(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        sent = self.run_gate({'type': 'websocket', 'extensions': {'websocket.http.response': {}}})
        self.assertEqual(sent[0]['status'], 503)
        self.assertIn((b'retry-after', b'20'), sent[0]['headers'])

    def test_write_lock_leaves_the_read_only_socket_alone(self) -> None:
        maintenance.enable_write_lock(20, drain_timeout=1)
        self.run_gate({'type': 'websocket'})
        self.assertTrue(self.sent_app_reached)

    def test_http_scopes_pass_through(self) -> None:
        maintenance.enable_maintenance(20, drain_timeout=1)
        self.run_gate({'type': 'http'})
        self.assertTrue(self.sent_app_reached)


class MaintenanceCommandTests(StateDirectoryTestCase):
    def run_command(self, *args: str) -> str:
        out = io.StringIO()
        call_command('maintenance', *args, stdout=out)
        return out.getvalue()

    def test_lock_unlock_cycle_and_status_json(self) -> None:
        self.run_command('lock-writes', '--retry-after', '40')
        status = json.loads(self.run_command('status', '--json'))
        self.assertEqual(status['mode'], 'write_lock')
        self.assertEqual(status['retry_after'], 40)
        self.run_command('unlock-writes')
        self.assertEqual(json.loads(self.run_command('status', '--json'))['mode'], 'none')

    def test_start_stop_and_clear_after_an_aborted_deploy(self) -> None:
        self.run_command('lock-writes')
        self.run_command('start')
        self.assertEqual(maintenance.current_mode(), Mode.MAINTENANCE)
        self.run_command('stop')
        self.assertEqual(maintenance.current_mode(), Mode.WRITE_LOCK)
        self.run_command('start')
        self.run_command('clear')
        self.assertEqual(maintenance.current_mode(), Mode.NONE)

    def test_clear_is_idempotent(self) -> None:
        self.run_command('clear')
        self.run_command('clear')
        self.assertIn('mode=none', self.run_command('status'))

    def test_lock_writes_exits_2_while_a_write_is_still_running(self) -> None:
        fd = maintenance._open_lock_file()
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_SH)
        self.addCleanup(os.close, fd)
        with self.assertRaises(CommandError) as raised:
            self.run_command('lock-writes', '--wait-timeout', '0.2')
        self.assertEqual(raised.exception.returncode, 2)
        # The lock stays on, so a later run only has to keep waiting.
        self.assertEqual(maintenance.current_mode(), Mode.WRITE_LOCK)

    def test_unwritable_state_directory_is_reported(self) -> None:
        self.directory.parent.mkdir(parents=True, exist_ok=True)
        self.directory.write_text('a file where the directory should be')
        with self.assertRaises(CommandError):
            self.run_command('lock-writes')
