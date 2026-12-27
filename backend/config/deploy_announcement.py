"""Announcement of an upcoming deploy, shared by every backend process.

One sentinel file, ``deploy-announcement``, in ``settings.MAINTENANCE_STATE_DIR``
(next to the maintenance sentinels, see ``config.maintenance``) carries the
state. It is visible to Gunicorn and Daphne alike, survives their restart, needs
no database and can be removed by hand. Only operators write it, through
``manage.py maintenance announce`` / ``withdraw``; the web processes only read.

The announcement expires on its own ``DEPLOY_ANNOUNCEMENT_GRACE_SECONDS`` after
the announced time, so a deploy runner that vanished cannot leave a banner
behind. Reading never writes: an expired file is simply ignored. See
docs/maintenance-mode.md and docs/realtime-updates.md.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from django.conf import settings

from config import maintenance
from config.version import get_version

ANNOUNCEMENT_FILE = 'deploy-announcement'
MAX_LEAD_TIME = timedelta(hours=24)


@dataclass(frozen=True)
class DeployAnnouncement:
    deploy_at: datetime
    announced_at: datetime
    expires_at: datetime

    def remaining_seconds(self, now: datetime) -> int:
        """Whole seconds until the announced time, never below zero."""
        return max(0, math.ceil((self.deploy_at - now).total_seconds()))


class InvalidAnnouncementTime(ValueError):
    """The requested deploy time is in the past or too far ahead."""


def _grace() -> timedelta:
    return timedelta(seconds=int(settings.DEPLOY_ANNOUNCEMENT_GRACE_SECONDS))


def _path() -> str:
    return os.path.join(os.fspath(maintenance.state_dir()), ANNOUNCEMENT_FILE)


def _parse_time(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _read() -> DeployAnnouncement | None:
    try:
        with open(_path(), encoding='utf-8') as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    deploy_at = _parse_time(data.get('deploy_at'))
    announced_at = _parse_time(data.get('announced_at'))
    expires_at = _parse_time(data.get('expires_at'))
    if deploy_at is None or announced_at is None or expires_at is None:
        return None
    return DeployAnnouncement(deploy_at, announced_at, expires_at)


def current_announcement(now: datetime | None = None) -> DeployAnnouncement | None:
    """Return the live announcement, or ``None`` when absent, unreadable or expired."""
    announcement = _read()
    if announcement is None:
        return None
    return announcement if (now or datetime.now(UTC)) < announcement.expires_at else None


def announce(deploy_at: datetime, now: datetime | None = None) -> DeployAnnouncement:
    """Publish an announcement for ``deploy_at``; a second call replaces the first."""
    moment = now or datetime.now(UTC)
    if deploy_at <= moment:
        raise InvalidAnnouncementTime('The deploy time must be in the future.')
    if deploy_at - moment > MAX_LEAD_TIME:
        raise InvalidAnnouncementTime('The deploy time must be within the next 24 hours.')
    announcement = DeployAnnouncement(deploy_at, moment, deploy_at + _grace())
    _write(announcement)
    return announcement


def _write(announcement: DeployAnnouncement) -> None:
    directory = maintenance.state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        'deploy_at': announcement.deploy_at.astimezone(UTC).isoformat(timespec='seconds'),
        'announced_at': announcement.announced_at.astimezone(UTC).isoformat(timespec='seconds'),
        'expires_at': announcement.expires_at.astimezone(UTC).isoformat(timespec='seconds'),
    }
    temporary = directory / f'.{ANNOUNCEMENT_FILE}.tmp'
    temporary.write_text(json.dumps(payload), encoding='utf-8')
    os.replace(temporary, directory / ANNOUNCEMENT_FILE)  # Atomic for concurrent readers.


def withdraw() -> bool:
    """Remove the announcement. Returns whether a file was there."""
    try:
        os.unlink(_path())
    except FileNotFoundError:
        return False
    return True


def expected_duration_seconds() -> int:
    """Configured expected duration of a deploy lock in seconds, at least one."""
    return max(1, int(settings.DEPLOY_EXPECTED_DURATION_SECONDS))


def update_remaining_seconds(
    now: datetime,
    *,
    maintenance_locked: bool,
    lock_started_at: datetime | None,
    announcement: DeployAnnouncement | None,
    duration_seconds: int,
) -> int | None:
    """Whole seconds left in the expected update duration, or ``None`` when unlocked."""
    if not maintenance_locked:
        return None
    started_at = lock_started_at
    if started_at is None and announcement is not None and announcement.deploy_at <= now:
        started_at = announcement.deploy_at
    if started_at is None:
        return duration_seconds
    expected_end = started_at + timedelta(seconds=duration_seconds)
    return max(0, math.ceil((expected_end - now).total_seconds()))


def build_payload(
    announcement: DeployAnnouncement | None,
    now: datetime,
    *,
    maintenance_locked: bool = False,
    lock_started_at: datetime | None = None,
    duration_seconds: int | None = None,
    version: str | None = None,
) -> dict[str, object]:
    """The wire format shared by the REST endpoint and the WebSocket event.

    ``remaining_seconds`` and ``update_remaining_seconds`` are computed by the
    server so the client never has to trust its own clock; ``maintenance_locked``
    prevents reporting the update as finished before writes are unlocked, and
    ``version`` tells the client when a new build is running.
    """
    duration = expected_duration_seconds() if duration_seconds is None else max(1, duration_seconds)
    return {
        'announcement': (
            None if announcement is None
            else {'remaining_seconds': announcement.remaining_seconds(now)}
        ),
        'version': get_version() if version is None else version,
        'maintenance_locked': maintenance_locked,
        'expected_duration_seconds': duration,
        'update_remaining_seconds': update_remaining_seconds(
            now,
            maintenance_locked=maintenance_locked,
            lock_started_at=lock_started_at,
            announcement=announcement,
            duration_seconds=duration,
        ),
    }


def current_snapshot(now: datetime | None = None) -> tuple[
    DeployAnnouncement | None,
    bool,
    datetime | None,
    int,
    str,
    datetime,
]:
    """Read the announcement, maintenance lock, duration and version consistently."""
    moment = now or datetime.now(UTC)
    announcement = current_announcement(moment)
    locked = maintenance.current_mode() is not maintenance.Mode.NONE
    started_at = maintenance.lock_started_at() if locked else None
    return announcement, locked, started_at, expected_duration_seconds(), get_version(), moment


def public_payload(now: datetime | None = None) -> dict[str, object]:
    announcement, locked, started_at, duration, version, moment = current_snapshot(now)
    return build_payload(
        announcement,
        moment,
        maintenance_locked=locked,
        lock_started_at=started_at,
        duration_seconds=duration,
        version=version,
    )
