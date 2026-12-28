"""Deploy maintenance switch shared by every backend process.

Two sentinel files in ``settings.MAINTENANCE_STATE_DIR`` carry the state, so it
is visible to Gunicorn and Daphne alike, survives a restart, needs no database
(the gate must keep working while a migration holds locks or the schema is half
applied) and can be cleared by hand with ``rm`` after an aborted deploy:

``write-lock``   every write is refused, reads continue
``maintenance``  every request except the health probe is refused

A third file, ``writers.lock``, drains writes that are already running: a
write request holds a shared ``flock`` on it from before its first state check
until its response (and with it the request transaction) is complete. Enabling
the lock first publishes the sentinel and then takes the exclusive ``flock``, so
it returns only once every write that started before the sentinel appeared has
committed or failed. See docs/maintenance-mode.md.
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import Path

from django.conf import settings

try:  # POSIX only; the deployment targets are Linux, local development may differ.
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

WRITE_LOCK_FILE = 'write-lock'
MAINTENANCE_FILE = 'maintenance'
WRITERS_LOCK_FILE = 'writers.lock'

SAFE_METHODS = frozenset({'GET', 'HEAD', 'OPTIONS', 'TRACE'})
SLOT_WAIT_SECONDS = 2.0
POLL_SECONDS = 0.05


class Mode(StrEnum):
    NONE = 'none'
    WRITE_LOCK = 'write_lock'
    MAINTENANCE = 'maintenance'


@dataclass(frozen=True)
class MaintenanceState:
    mode: Mode
    retry_after: int
    since: str | None = None

    @property
    def active(self) -> bool:
        return self.mode is not Mode.NONE


def state_dir() -> Path:
    return Path(settings.MAINTENANCE_STATE_DIR)


def _sentinel(name: str) -> Path:
    return state_dir() / name


def current_mode() -> Mode:
    """Return the active mode with two ``stat`` calls and no file reads."""
    directory = os.fspath(state_dir())
    try:
        if os.path.exists(os.path.join(directory, MAINTENANCE_FILE)):
            return Mode.MAINTENANCE
        if os.path.exists(os.path.join(directory, WRITE_LOCK_FILE)):
            return Mode.WRITE_LOCK
    except OSError:  # pragma: no cover - os.path.exists swallows these today
        logger.warning('Maintenance state directory is not readable.')
    return Mode.NONE


def bounded_retry_after(value: object) -> int:
    """Clamp a ``Retry-After`` value to ``1 .. MAINTENANCE_MAX_RETRY_AFTER`` seconds."""
    maximum = int(settings.MAINTENANCE_MAX_RETRY_AFTER)
    try:
        seconds = int(value)  # type: ignore[call-overload]
    except (TypeError, ValueError):
        seconds = int(settings.MAINTENANCE_DEFAULT_RETRY_AFTER)
    return max(1, min(seconds, maximum))


def _read_sentinel(path: Path) -> dict[str, object]:
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _parse_since(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def lock_started_at() -> datetime | None:
    """Earliest start time of the active write-lock or maintenance sentinels."""
    starts: list[datetime] = []
    for name in (WRITE_LOCK_FILE, MAINTENANCE_FILE):
        path = _sentinel(name)
        if not path.exists():
            continue
        since = _parse_since(_read_sentinel(path).get('since'))
        if since is not None:
            starts.append(since)
    return min(starts) if starts else None


def current_state() -> MaintenanceState:
    """Return the active state including the sentinel's retry hint and start time."""
    mode = current_mode()
    if mode is Mode.NONE:
        return MaintenanceState(Mode.NONE, bounded_retry_after(None))
    name = MAINTENANCE_FILE if mode is Mode.MAINTENANCE else WRITE_LOCK_FILE
    data = _read_sentinel(_sentinel(name))
    since = data.get('since')
    return MaintenanceState(
        mode,
        bounded_retry_after(data.get('retry_after')),
        since if isinstance(since, str) else None,
    )


def _write_sentinel(name: str, retry_after: int) -> None:
    directory = state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        'since': datetime.now(UTC).isoformat(timespec='seconds'),
        'retry_after': bounded_retry_after(retry_after),
    }
    target = directory / name
    temporary = directory / f'.{name}.tmp'
    temporary.write_text(json.dumps(payload), encoding='utf-8')
    os.replace(temporary, target)  # Atomic: a reader never sees a half-written file.


def _remove_sentinel(name: str) -> None:
    with contextlib.suppress(FileNotFoundError):
        _sentinel(name).unlink()


@contextlib.contextmanager
def write_slot() -> Iterator[bool]:
    """Hold the shared drain lock for the duration of one write request.

    Yields ``False`` when the lock cannot be taken in time; the caller then
    refuses the request. A state directory that cannot be opened at all (not
    writable, no ``fcntl``) fails open: refusing every write on an unrelated
    filesystem problem would be a worse outage than the lost drain guarantee,
    and ``manage.py maintenance lock-writes`` reports the same problem loudly
    because it must create the sentinel in that directory.
    """
    if fcntl is None:  # pragma: no cover - Windows
        yield True
        return
    try:
        descriptor = _open_lock_file()
    except OSError:
        logger.warning('Maintenance drain lock is unavailable; writes are not drained.')
        yield True
        return
    try:
        if not _flock(descriptor, fcntl.LOCK_SH, SLOT_WAIT_SECONDS):
            yield False
            return
        yield True
    finally:
        os.close(descriptor)  # Closing the descriptor releases the flock.


def _open_lock_file() -> int:
    directory = state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    return os.open(directory / WRITERS_LOCK_FILE, os.O_CREAT | os.O_RDWR | os.O_CLOEXEC, 0o660)


def _flock(descriptor: int, operation: int, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(descriptor, operation | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            if time.monotonic() >= deadline:
                return False
            time.sleep(POLL_SECONDS)


def drain_writers(timeout: float) -> bool:
    """Wait until no write request that predates the sentinel is still running.

    Call this only after the sentinel exists: writers that start later see it
    and leave again at once. Returns ``False`` when ``timeout`` ran out.
    """
    if fcntl is None:  # pragma: no cover - Windows
        return True
    descriptor = _open_lock_file()
    try:
        return _flock(descriptor, fcntl.LOCK_EX, timeout)
    finally:
        os.close(descriptor)


def enable_write_lock(retry_after: int, drain_timeout: float) -> bool:
    """Refuse all writes, then wait for the ones already running. False = still draining."""
    _write_sentinel(WRITE_LOCK_FILE, retry_after)
    return drain_writers(drain_timeout)


def enable_maintenance(retry_after: int, drain_timeout: float) -> bool:
    """Refuse every request but the health probe, then wait for running writes."""
    _write_sentinel(MAINTENANCE_FILE, retry_after)
    return drain_writers(drain_timeout)


def disable_write_lock() -> None:
    _remove_sentinel(WRITE_LOCK_FILE)


def disable_maintenance() -> None:
    _remove_sentinel(MAINTENANCE_FILE)
