"""Read-only database availability probe for the external availability monitor."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from math import ceil
from pathlib import Path
from threading import BoundedSemaphore
from time import monotonic
from typing import Any

import psycopg2
from django.db import DatabaseError, connection, transaction
from django.http import HttpRequest, JsonResponse
from django.utils.log import log_response
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET

PROBE_TIMEOUT_SECONDS = 3

# Bound work as well as caller latency. During a resolver or network outage a
# timed-out probe owns its slot until libpq returns. No backlog of stale probes
# can accumulate. Threads are created lazily after Gunicorn forks its workers.
_POSTGRES_WORKERS = 2
_postgres_pool = ThreadPoolExecutor(_POSTGRES_WORKERS, thread_name_prefix='db-readiness')
_postgres_slots = BoundedSemaphore(_POSTGRES_WORKERS)


def _query_postgres(params: dict[str, Any]) -> bool:
    # Synchronous libpq releases the GIL during DNS, connection and query I/O.
    # Driver/server bounds also release resources after an HTTP caller times out.
    params['connect_timeout'] = max(2, ceil(PROBE_TIMEOUT_SECONDS))
    params['options'] = (
        f"{params.get('options', '')} -c statement_timeout={int(PROBE_TIMEOUT_SECONDS * 1000)} "
        "-c default_transaction_read_only=on"
    ).strip()
    with closing(psycopg2.connect(**params)) as db:
        db.autocommit = True
        with db.cursor() as cursor:
            cursor.execute('SELECT 1')
            return cursor.fetchone() == (1,)


def _postgres_ready() -> bool:
    deadline = monotonic() + PROBE_TIMEOUT_SECONDS
    params = connection.get_connection_params()
    if not _postgres_slots.acquire(timeout=max(0, deadline - monotonic())):
        return False
    try:
        probe = _postgres_pool.submit(_query_postgres, params)
    except RuntimeError:  # Executor shutdown.
        _postgres_slots.release()
        return False
    probe.add_done_callback(lambda _: _postgres_slots.release())
    return probe.result(timeout=max(0, deadline - monotonic()))


def _sqlite_ready() -> bool:
    name = connection.settings_dict['NAME']
    # Reading schema_version touches the database file. A literal SELECT 1 can
    # succeed even for an unreadable schema. Opening in mode=ro also keeps an
    # absent database absent and avoids the application's writable WAL setup.
    query = 'SELECT 1 FROM pragma_schema_version'
    if connection.is_in_memory_db():
        with connection.cursor() as cursor:
            cursor.execute(query)
            return cursor.fetchone() == (1,)
    uri = Path(name).resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(uri, uri=True, timeout=PROBE_TIMEOUT_SECONDS)) as db:
        return db.execute(query).fetchone() == (1,)


@transaction.non_atomic_requests
@never_cache
@require_GET
def database_readiness(request: HttpRequest) -> JsonResponse:
    """Run the probe before Django could open an implicit request transaction."""
    try:
        ready = _sqlite_ready() if connection.vendor == 'sqlite' else _postgres_ready()
    except (DatabaseError, sqlite3.Error, psycopg2.Error, OSError):
        ready = False
    if ready:
        return JsonResponse({'status': 'ready'})
    response = JsonResponse({'status': 'unavailable'}, status=503)
    # This is an expected monitor result. Log it once without sending Django's
    # generic admin exception email for every check during an outage.
    log_response(
        'Database readiness probe unavailable', request=request, response=response, level='warning',
    )
    return response
