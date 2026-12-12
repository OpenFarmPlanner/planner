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


def arm_delayed_notification_update(
    recipient_id: int,
    notification_id: int | None,
    visible_at: datetime,
) -> None:
    """Start a daemon timer to push an invalidation once ``visible_at`` passes (#2380)."""
    delay = max((visible_at - timezone.now()).total_seconds(), 0) + 0.5

    def _fire() -> None:
        try:
            broadcast_notification_update(recipient_id, notification_id)
        except Exception:
            logger.exception(
                'Failed delayed notification broadcast recipient_id=%s notification_id=%s',
                recipient_id,
                notification_id,
            )

    timer = threading.Timer(delay, _fire)
    timer.daemon = True
    timer.start()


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
