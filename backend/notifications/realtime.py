import logging
import threading
from datetime import datetime

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction
from django.utils import timezone

logger = logging.getLogger(__name__)


def user_notifications_group(user_id: int) -> str:
    """Return the Channels group for one user's notification stream."""
    return f'user.{user_id}.notifications'


DEPLOY_ANNOUNCEMENT_GROUP = 'deploy.announcement'


def broadcast_deploy_announcement_changed() -> None:
    """Tell every connected notification socket to re-read the deploy announcement.

    Best effort: the event carries no state, each consumer re-reads the shared
    sentinel itself, and a consumer also polls it, so a layer that does not
    reach the web processes (a command run without ``CHANNEL_REDIS_URL``) only
    delays the banner.
    """
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    async_to_sync(channel_layer.group_send)(
        DEPLOY_ANNOUNCEMENT_GROUP,
        {'type': 'deploy.announcement.changed'},
    )


def broadcast_notification_update(recipient_id: int, notification_id: int | None) -> None:
    """Publish a lightweight notification invalidation for one signed-in user.

    ``notification_id`` is ``None`` for a bulk change that touched several rows.
    """
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    async_to_sync(channel_layer.group_send)(
        user_notifications_group(recipient_id),
        {
            'type': 'notifications.updated',
            'notification_id': notification_id,
        },
    )


def schedule_notification_update(recipient_id: int, notification_id: int | None) -> None:
    transaction.on_commit(
        lambda: broadcast_notification_update(recipient_id, notification_id),
        robust=True,
    )


_DELAYED_LOCK = threading.Lock()
_DELAYED_PENDING: dict[int, set[tuple[datetime, int | None]]] = {}
_DELAYED_TIMERS: dict[int, tuple[datetime, threading.Timer]] = {}


def _ensure_delayed_timer_locked(recipient_id: int, target_visible_at: datetime) -> None:
    active = _DELAYED_TIMERS.get(recipient_id)
    if active is not None and active[0] <= target_visible_at:
        return
    if active is not None:
        active[1].cancel()

    delay = max((target_visible_at - timezone.now()).total_seconds(), 0) + 0.5
    timer: threading.Timer

    def _fire() -> None:
        _flush_delayed_updates(recipient_id, timer)

    timer = threading.Timer(delay, _fire)
    timer.daemon = True
    _DELAYED_TIMERS[recipient_id] = (target_visible_at, timer)
    timer.start()


def _pop_due_delayed_updates(
    recipient_id: int,
    fired_timer: threading.Timer,
) -> list[tuple[datetime, int | None]]:
    with _DELAYED_LOCK:
        current = _DELAYED_TIMERS.get(recipient_id)
        if current is not None and current[1] is fired_timer:
            del _DELAYED_TIMERS[recipient_id]

        pending = _DELAYED_PENDING.get(recipient_id)
        if not pending:
            return []

        now = timezone.now()
        due: list[tuple[datetime, int | None]] = []
        remaining: set[tuple[datetime, int | None]] = set()
        for entry in pending:
            if entry[0] <= now:
                due.append(entry)
            else:
                remaining.add(entry)

        if remaining:
            _DELAYED_PENDING[recipient_id] = remaining
            _ensure_delayed_timer_locked(recipient_id, min(v for v, _ in remaining))
            return due

        del _DELAYED_PENDING[recipient_id]
        active = _DELAYED_TIMERS.pop(recipient_id, None)
        if active is not None:
            active[1].cancel()
        return due


def _flush_delayed_updates(recipient_id: int, fired_timer: threading.Timer) -> None:
    due = _pop_due_delayed_updates(recipient_id, fired_timer)
    if not due:
        return
    notification_id = due[0][1] if len(due) == 1 else None
    try:
        broadcast_notification_update(recipient_id, notification_id)
    except Exception:
        logger.exception(
            'Failed delayed notification broadcast recipient_id=%s notification_id=%s',
            recipient_id,
            notification_id,
        )


def arm_delayed_notification_update(
    recipient_id: int,
    notification_id: int | None,
    visible_at: datetime,
) -> None:
    """Coalesce and arm one daemon timer per recipient once ``visible_at`` passes (#2380)."""
    with _DELAYED_LOCK:
        pending = _DELAYED_PENDING.setdefault(recipient_id, set())
        pending.add((visible_at, notification_id))
        earliest = min(item_visible_at for item_visible_at, _ in pending)
        _ensure_delayed_timer_locked(recipient_id, earliest)


def clear_delayed_notification_updates() -> None:
    """Cancel all pending delayed notification timers (used in tests)."""
    with _DELAYED_LOCK:
        for _, timer in _DELAYED_TIMERS.values():
            timer.cancel()
        _DELAYED_TIMERS.clear()
        _DELAYED_PENDING.clear()


def schedule_delayed_notification_update(
    recipient_id: int,
    notification_id: int | None,
    visible_at: datetime,
) -> None:
    """Invalidate the recipient's streams once a held notification becomes visible (#2380).

    The row creation push is suppressed while the notification is held, so
    without this the recipient would only see it on the next refetch.
    """
    transaction.on_commit(
        lambda: arm_delayed_notification_update(recipient_id, notification_id, visible_at),
        robust=True,
    )
