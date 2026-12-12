from datetime import datetime

from asgiref.sync import sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.utils import timezone

from .models import Notification
from .realtime import arm_delayed_notification_update, user_notifications_group


def _pending_held_notifications(user_id: int) -> list[tuple[int, datetime]]:
    return list(
        Notification.objects
        .filter(recipient_id=user_id, visible_at__gt=timezone.now())
        .order_by('visible_at', 'pk')
        .values_list('pk', 'visible_at'),
    )


class NotificationConsumer(AsyncJsonWebsocketConsumer):
    """Deliver notification invalidations to the authenticated recipient only."""

    group_name: str

    async def connect(self) -> None:
        user = self.scope['user']
        if not user.is_authenticated:
            await self.close(code=4401)
            return

        self.group_name = user_notifications_group(user.id)
        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()
        # Re-arm timers for still-held notifications after a worker restart (#2380).
        held = await sync_to_async(_pending_held_notifications)(user.id)
        for notification_id, visible_at in held:
            arm_delayed_notification_update(user.id, notification_id, visible_at)

    async def disconnect(self, close_code: int) -> None:
        if hasattr(self, 'group_name'):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)

    async def receive_json(self, content: object, **kwargs: object) -> None:
        if isinstance(content, dict) and content.get('type') == 'ping':
            await self.send_json({'type': 'pong'})

    async def notifications_updated(self, event: dict[str, object]) -> None:
        await self.send_json({
            'type': 'notifications.updated',
            'notification_id': event['notification_id'],
        })
