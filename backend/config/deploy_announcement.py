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


def build_payload(announcement: DeployAnnouncement | None, now: datetime) -> dict[str, object]:
    """The wire format shared by the REST endpoint and the WebSocket event.

    ``remaining_seconds`` is computed by the server so the client never has to
    trust its own clock; ``version`` is how a client notices that the update it
    was warned about has been installed.
    """
    return {
        'announcement': (
            None if announcement is None
            else {'remaining_seconds': announcement.remaining_seconds(now)}
        ),
        'version': get_version(),
    }


def public_payload(now: datetime | None = None) -> dict[str, object]:
    moment = now or datetime.now(UTC)
    return build_payload(current_announcement(moment), moment)
