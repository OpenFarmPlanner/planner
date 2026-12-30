"""Shared fixtures of the community board tests."""
from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import override_settings
from rest_framework.response import Response
from rest_framework.test import APIClient, APITestCase

from accounts.models import PublicProfile
from community.models import CommunityReply, CommunityTopic
from community.services import create_reply, create_topic

User = get_user_model()
API = '/api/community'


def make_user(username: str, *, public_name: str = '') -> Any:
    user = User.objects.create_user(
        username=f'login-{username}', email=f'{username}@private.example',
        first_name=f'First{username}', last_name=f'Last{username}', password='pw',
    )
    if public_name:
        PublicProfile.objects.create(user=user, public_display_name=public_name)
    return user


def make_moderator(username: str = 'moderator') -> Any:
    user = make_user(username)
    user.user_permissions.add(
        Permission.objects.get(
            content_type__app_label='community', codename='moderate_community',
        ),
    )
    return User.objects.get(pk=user.pk)


def client_for(user: Any = None) -> APIClient:
    client = APIClient()
    if user is not None:
        client.force_authenticate(user)
    return client


@override_settings(COMMUNITY_BOARD_WRITING_ENABLED=True)
class CommunityTestCase(APITestCase):
    def setUp(self) -> None:
        self.author = make_user('author')
        self.other = make_user('other')
        self.moderator = make_moderator()
        self.anonymous_client = client_for()
        self.author_client = client_for(self.author)
        self.other_client = client_for(self.other)
        self.moderator_client = client_for(self.moderator)

    def make_topic(
        self, title: str = 'Calendar crashes', *, author: Any = None,
        category: str = CommunityTopic.CATEGORY_BUG, body: str = 'It happens when printing.',
    ) -> CommunityTopic:
        return create_topic(
            author=author or self.author, title=title, body=body, category=category,
        )

    def make_reply(
        self, topic: CommunityTopic, *, author: Any = None, body: str = 'Same here.',
    ) -> CommunityReply:
        return create_reply(topic.pk, author=author or self.other, body=body)

    def moderate(self, topic: CommunityTopic, **changes: Any) -> Response:
        return self.moderator_client.patch(
            f'{API}/topics/{topic.pk}/moderation/', changes, format='json',
        )

    def detail(self, topic: CommunityTopic, client: APIClient | None = None) -> dict[str, Any]:
        response = (client or self.anonymous_client).get(f'{API}/topics/{topic.pk}/')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def assert_error(self, response: Response, status_code: int, code: str) -> None:
        self.assertEqual(response.status_code, status_code, response.data)
        self.assertEqual(response.data.get('code'), code, response.data)
