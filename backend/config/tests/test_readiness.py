import socket
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic
from unittest.mock import patch

import psycopg2
import pytest
from django.core import mail
from django.db import OperationalError, connection
from django.db.backends.sqlite3.base import DatabaseWrapper
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse


@override_settings(DEBUG=False, ADMINS=[('Test', 'operator@example.invalid')],
                   EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend')
class DatabaseReadinessTests(SimpleTestCase):
    def assert_probe(self, status_code: int, status: str) -> None:
        response = self.client.get(reverse('database-readiness'))
        self.assertEqual(response.status_code, status_code)
        self.assertEqual(response.json(), {'status': status})
        self.assertEqual(response['Content-Type'], 'application/json')
        self.assertIn('no-store', response['Cache-Control'])
        self.assertIn('no-cache', response['Cache-Control'])

    def test_file_database_unavailable_ready_unavailable(self):
        # The real Django handler must reach the view even when starting a
        # transaction on its default connection would itself fail.
        self.assertTrue(connection.settings_dict['ATOMIC_REQUESTS'])
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'probe.sqlite3'
            db = DatabaseWrapper({'NAME': path})
            with (
                patch('config.readiness.connection', db),
                patch.object(connection, 'ensure_connection', side_effect=OperationalError('down')),
            ):
                self.assert_probe(503, 'unavailable')
                self.assertFalse(path.exists())
                with closing(sqlite3.connect(path)) as local:
                    local.execute('CREATE TABLE fixture (id INTEGER)')
                self.assert_probe(200, 'ready')
                path.write_bytes(b'Invalid SQLite database for the readiness test')
                self.assert_probe(503, 'unavailable')
        self.assertEqual(mail.outbox, [])

    def test_stalled_postgres_handshake_returns_unavailable(self):
        # A local listener accepts TCP but never answers the PostgreSQL handshake.
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen(1)
            port = listener.getsockname()[1]
            with (
                patch('config.readiness.connection') as db,
                patch('config.readiness.PROBE_TIMEOUT_SECONDS', 0.1),
            ):
                db.vendor = 'postgresql'
                db.get_connection_params.return_value = {
                    'host': '127.0.0.1', 'port': port, 'dbname': 'fixture', 'user': 'fixture',
                }
                start = monotonic()
                self.assert_probe(503, 'unavailable')
                self.assertLess(monotonic() - start, 3)

    def test_stalled_connects_are_bounded_before_a_socket_exists(self):
        release = Event()

        def stalled_connect(**params):
            release.wait(5)
            raise psycopg2.OperationalError('private fixture detail')

        with (
            patch('config.readiness.connection') as db,
            patch('config.readiness.PROBE_TIMEOUT_SECONDS', 0.1),
            patch('config.readiness.psycopg2.connect', side_effect=stalled_connect) as connect,
        ):
            db.vendor = 'postgresql'
            db.get_connection_params.return_value = {}
            try:
                start = monotonic()
                for _ in range(3):
                    self.assert_probe(503, 'unavailable')
                self.assertLess(monotonic() - start, 3)
                self.assertEqual(connect.call_count, 2)
            finally:
                release.set()
            connect.side_effect = None
            cursor = connect.return_value.cursor.return_value.__enter__.return_value
            cursor.fetchone.return_value = (1,)
            self.assert_probe(200, 'ready')
            cursor.execute.assert_called_once_with('SELECT 1')

    def test_only_get_probes_the_database(self):
        with (
            patch('config.readiness._sqlite_ready') as sqlite,
            patch('config.readiness._postgres_ready') as postgres,
        ):
            for method in ('post', 'head', 'put', 'patch', 'delete'):
                response = getattr(self.client, method)(reverse('database-readiness'))
                self.assertEqual(response.status_code, 405)
                self.assertEqual(response['Allow'], 'GET')
            sqlite.assert_not_called()
            postgres.assert_not_called()


class ConfiguredDatabaseReadinessTests(TestCase):
    @pytest.mark.postgres  # Also run this contract against both PostgreSQL CI versions.
    def test_configured_database_is_ready(self):
        response = self.client.get(reverse('database-readiness'))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'status': 'ready'})
