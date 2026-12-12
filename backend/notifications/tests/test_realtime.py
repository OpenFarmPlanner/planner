from unittest.mock import AsyncMock, patch

from django.db import transaction
from redis.exceptions import ConnectionError as RedisConnectionError
from asgiref.sync import async_to_sync, sync_to_async
from channels.testing import WebsocketCommunicator
from django.contrib.auth import get_user_model
from django.test import Client, TransactionTestCase

from config.asgi import application
from notifications.models import Notification
from notifications.services import create_notification, mark_all_notifications_read

User = get_user_model()


class NotificationWebSocketTests(TransactionTestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='notification-recipient', password='test-password'
        )
        self.other_user = User.objects.create_user(
            username='other-notification-recipient', password='test-password'
        )
        client = Client()
        client.force_login(self.user)
        self.cookie_header = (
            b'cookie', f'sessionid={client.cookies["sessionid"].value}'.encode()
        )

    def test_redis_failure_does_not_fail_committed_write_or_later_callbacks(self) -> None:
        later_callbacks: list[str] = []
        with patch('notifications.realtime.get_channel_layer') as get_layer:
            get_layer.return_value.group_send = AsyncMock(side_effect=RedisConnectionError('Redis unavailable'))
            with self.assertLogs('django.db.backends.base', level='ERROR') as logs:
                with transaction.atomic():
                    notification = create_notification(recipient=self.user, notification_type=Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED, message='Committed during Redis outage')
                    transaction.on_commit(lambda: later_callbacks.append('ran'))
        self.assertTrue(Notification.objects.filter(pk=notification.pk).exists())
        self.assertEqual(later_callbacks, ['ran'])
        self.assertIn('Redis unavailable', logs.output[0])

    def test_authenticated_connection_receives_only_own_notification_updates(self) -> None:
        async_to_sync(self._assert_isolated_delivery)()

    async def _assert_isolated_delivery(self) -> None:
        communicator = self._communicator(authenticated=True)
        self.assertTrue((await communicator.connect())[0])

        await sync_to_async(create_notification)(
            recipient=self.other_user,
            notification_type=Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED,
            message='Other user notification',
        )
        self.assertTrue(await communicator.receive_nothing(timeout=0.1))

        notification = await sync_to_async(create_notification)(
            recipient=self.user,
            notification_type=Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED,
            message='Own notification',
        )
        event = await communicator.receive_json_from()
        self.assertEqual(event, {
            'type': 'notifications.updated',
            'notification_id': notification.id,
        })
        await communicator.disconnect()

    def test_mark_all_read_sends_one_bulk_update_and_none_when_nothing_changed(self) -> None:
        async_to_sync(self._assert_bulk_update)()

    async def _assert_bulk_update(self) -> None:
        for name in ('First', 'Second'):
            await sync_to_async(create_notification)(
                recipient=self.user,
                notification_type=Notification.TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED,
                message=name,
            )
        communicator = self._communicator(authenticated=True)
        self.assertTrue((await communicator.connect())[0])

        await sync_to_async(mark_all_notifications_read)(self.user)
        event = await communicator.receive_json_from()
        self.assertEqual(event, {'type': 'notifications.updated', 'notification_id': None})
        self.assertTrue(await communicator.receive_nothing(timeout=0.1))

        await sync_to_async(mark_all_notifications_read)(self.user)
        self.assertTrue(await communicator.receive_nothing(timeout=0.1))
        await communicator.disconnect()

    def test_unauthenticated_connection_is_rejected(self) -> None:
        async_to_sync(self._assert_rejected)()

    async def _assert_rejected(self) -> None:
        communicator = self._communicator(authenticated=False)
        connected, close_code = await communicator.connect()
        self.assertFalse(connected)
        self.assertEqual(close_code, 4401)

    def test_delayed_notification_does_not_broadcast_while_hidden(self) -> None:
        async_to_sync(self._assert_delayed_not_broadcast)()

    async def _assert_delayed_not_broadcast(self) -> None:
        from datetime import timedelta

        from django.utils import timezone

        communicator = self._communicator(authenticated=True)
        self.assertTrue((await communicator.connect())[0])

        notification = await sync_to_async(create_notification)(
            recipient=self.user,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            message='Held rejection',
            visible_at=timezone.now() + timedelta(seconds=30),
        )
        self.assertTrue(await communicator.receive_nothing(timeout=0.1))

        await sync_to_async(notification.delete)()
        self.assertTrue(await communicator.receive_nothing(timeout=0.1))
        await communicator.disconnect()

    def _communicator(self, *, authenticated: bool) -> WebsocketCommunicator:
        headers = [(b'host', b'localhost'), (b'origin', b'http://localhost')]
        if authenticated:
            headers.append(self.cookie_header)
        return WebsocketCommunicator(
            application,
            '/ws/notifications/',
            headers=headers,
        )


class DelayedNotificationBroadcastTests(TransactionTestCase):
    def test_held_notification_schedules_push_when_visible(self) -> None:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from notifications.services import create_notification

        user = get_user_model().objects.create_user(username='held', password='x')
        with mock.patch('notifications.services.schedule_delayed_notification_update') as sched:
            note = create_notification(
                recipient=user,
                notification_type='public_crop_change_proposal_reviewed',
                message='m',
                visible_at=timezone.now() + timedelta(seconds=12),
            )
        sched.assert_called_once()
        self.assertEqual(sched.call_args.args[:2], (user.pk, note.pk))

    def test_websocket_connect_rearms_still_held_notifications(self) -> None:
        async_to_sync(self._assert_connect_rearms)()

    async def _assert_connect_rearms(self) -> None:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        user = await sync_to_async(get_user_model().objects.create_user)(
            username='held-reconnect', password='x',
        )
        client = Client()
        await sync_to_async(client.force_login)(user)
        cookie_header = (b'cookie', f'sessionid={client.cookies["sessionid"].value}'.encode())
        visible_at = timezone.now() + timedelta(seconds=12)
        note = await sync_to_async(Notification.objects.create)(
            recipient=user,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            message='Held across restart',
            visible_at=visible_at,
        )

        with mock.patch('notifications.consumers.arm_delayed_notification_update') as arm:
            communicator = WebsocketCommunicator(
                application,
                '/ws/notifications/',
                headers=[(b'host', b'localhost'), (b'origin', b'http://localhost'), cookie_header],
            )
            self.assertTrue((await communicator.connect())[0])
            await communicator.disconnect()

        arm.assert_called_once_with(user.pk, note.pk, visible_at)
