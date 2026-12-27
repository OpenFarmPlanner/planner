import asyncio
import contextlib
from datetime import datetime

from asgiref.sync import sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.utils import timezone

from config import deploy_announcement

from .models import Notification
from .realtime import (
    DEPLOY_ANNOUNCEMENT_GROUP,
    arm_delayed_notification_update,
    user_notifications_group,
)

# How often a socket re-reads the shared deploy announcement on its own. The
# group broadcast is the fast path; this bounds the delay when it cannot reach
# this process and makes an expired announcement disappear without any event.
DEPLOY_ANNOUNCEMENT_WATCH_SECONDS = 5.0


def _pending_held_notifications(user_id: int) -> list[tuple[int, datetime]]:
    return list(
        Notification.objects
        .filter(recipient_id=user_id, visible_at__gt=timezone.now())
        .order_by('visible_at', 'pk')
        .values_list('pk', 'visible_at'),
    )


class NotificationConsumer(AsyncJsonWebsocketConsumer):
    """Deliver notification invalidations to the authenticated recipient only.

    Every signed-in socket (guest demo sessions included) also joins the global
    deploy-announcement group; the announcement is not user data.
    """

    group_name: str
    _announcement_key: tuple[str | None, bool, str | None, int, str] | None = None
    _announcement_watcher: asyncio.Task[None] | None = None

    async def connect(self) -> None:
        user = self.scope['user']
        if not user.is_authenticated:
            await self.close(code=4401)
            return

        self.group_name = user_notifications_group(user.id)
        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.channel_layer.group_add(DEPLOY_ANNOUNCEMENT_GROUP, self.channel_name)
        await self.accept()
        await self._push_announcement()
        self._announcement_watcher = asyncio.create_task(self._watch_announcement())
        # Re-arm timers for still-held notifications after a worker restart (#2380).
        held = await sync_to_async(_pending_held_notifications)(user.id)
        for notification_id, visible_at in held:
            arm_delayed_notification_update(user.id, notification_id, visible_at)

    async def disconnect(self, close_code: int) -> None:
        if self._announcement_watcher is not None:
            self._announcement_watcher.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._announcement_watcher
        if hasattr(self, 'group_name'):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)
            await self.channel_layer.group_discard(DEPLOY_ANNOUNCEMENT_GROUP, self.channel_name)

    async def receive_json(self, content: object, **kwargs: object) -> None:
        if isinstance(content, dict) and content.get('type') == 'ping':
            await self.send_json({'type': 'pong'})

    async def notifications_updated(self, event: dict[str, object]) -> None:
        await self.send_json({
            'type': 'notifications.updated',
            'notification_id': event['notification_id'],
        })

    async def deploy_announcement_changed(self, event: dict[str, object]) -> None:
        await self._push_announcement()

    async def _watch_announcement(self) -> None:
        while True:
            await asyncio.sleep(DEPLOY_ANNOUNCEMENT_WATCH_SECONDS)
            await self._push_announcement()

    async def _push_announcement(self) -> None:
        """Send deploy state when it differs from what this client last heard."""
        (
            announcement,
            locked,
            started_at,
            duration,
            version,
            now,
        ) = await sync_to_async(deploy_announcement.current_snapshot)()
        key = (
            None if announcement is None else announcement.deploy_at.isoformat(),
            locked,
            None if started_at is None else started_at.isoformat(),
            duration,
            version,
        )
        if self._announcement_key is None and announcement is None and not locked:
            # Stay silent on a quiet connect; subsequent changes still push.
            self._announcement_key = key
            return
        if key == self._announcement_key:
            return
        self._announcement_key = key
        payload = deploy_announcement.build_payload(
            announcement,
            now,
            maintenance_locked=locked,
            lock_started_at=started_at,
            duration_seconds=duration,
            version=version,
        )
        await self.send_json({'type': 'deploy.announcement', **payload})
