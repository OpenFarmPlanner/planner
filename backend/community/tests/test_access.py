"""Who may read and write: the switch, visitors, demos, tokens and throttles."""
from __future__ import annotations

import os
import subprocess
import sys
from datetime import timedelta
from typing import Any
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from drf_spectacular.generators import SchemaGenerator
from rest_framework.settings import api_settings
from rest_framework.test import APIClient
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from accounts.models import GuestDemoSession
from accounts.throttling import UserWriteRateThrottle
from community.models import CommunityReply, CommunityTopic, CommunityVote
from community.tests.base import API, CommunityTestCase, client_for, make_user
from community.urls import urlpatterns
from config.rate_limit_headers import ReportingScopedRateThrottle
from crops.models import CropLibraryApiToken
from farm.mcp.registry import MCP_TOOL_SPECS
from farm.models import McpOAuthAccessToken, Project, ProjectApiToken, ProjectMembership
from farm.tests.mcp_helpers import create_mcp_grant


class AccessTestCase(CommunityTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.topic = self.make_topic()
        self.reply = self.make_reply(self.topic)
        self.other_client.put(f'{API}/topics/{self.topic.pk}/vote/')

    def read_urls(self) -> list[str]:
        topic = f'{API}/topics/{self.topic.pk}/'
        return [
            f'{API}/topics/', f'{API}/topics/similar/?title=Calendar', topic, f'{topic}replies/',
        ]

    def publishing_requests(self) -> list[tuple[str, str, dict[str, Any]]]:
        topic = f'{API}/topics/{self.topic.pk}/'
        return [
            ('post', f'{API}/topics/', {'title': 'T', 'body': 'B', 'category': 'bug'}),
            ('patch', topic, {'title': 'Changed'}),
            ('patch', f'{topic}moderation/', {'status': 'confirmed'}),
            ('put', f'{topic}vote/', {}),
            ('post', f'{topic}replies/', {'body': 'B'}),
            ('patch', f'{API}/replies/{self.reply.pk}/', {'body': 'Changed'}),
        ]

    def removing_requests(self) -> list[tuple[str, str, dict[str, Any]]]:
        topic = f'{API}/topics/{self.topic.pk}/'
        return [
            ('delete', f'{topic}vote/', {}),
            ('delete', f'{API}/replies/{self.reply.pk}/', {}),
            ('delete', topic, {}),
        ]

    def write_requests(self) -> list[tuple[str, str, dict[str, Any]]]:
        return [*self.publishing_requests(), *self.removing_requests()]

    def snapshot(self) -> list[list[dict[str, Any]]]:
        return [
            list(model.objects.order_by('pk').values())
            for model in (CommunityTopic, CommunityReply, CommunityVote)
        ]

    def assert_all_refused(
        self, client: APIClient, requests: list[tuple[str, str, dict[str, Any]]],
        *, code: str | None = None, **headers: str,
    ) -> None:
        before = self.snapshot()
        for method, url, data in requests:
            with self.subTest(method=method, url=url):
                response = getattr(client, method)(url, data, format='json', **headers)
                self.assertEqual(response.status_code, 403, response.content)
                if code is not None:
                    self.assertEqual(response.data['code'], code)
        self.assertEqual(self.snapshot(), before)


class ReaderTests(AccessTestCase):
    def test_a_visitor_reads_but_cannot_write_or_vote(self) -> None:
        for url in self.read_urls():
            self.assertEqual(self.anonymous_client.get(url).status_code, 200, url)
        data = self.anonymous_client.get(self.read_urls()[0]).data
        self.assertFalse(data['can_create_topic'])
        self.assert_all_refused(self.anonymous_client, self.write_requests())

    def test_a_guest_demo_reads_but_cannot_write_or_vote(self) -> None:
        demo = make_user('demo')
        project = Project.objects.create(name='Demo', slug='demo')
        GuestDemoSession.objects.create(
            user=demo, project=project, expires_at=timezone.now() + timedelta(hours=1),
        )
        client = client_for(demo)
        for url in self.read_urls():
            self.assertEqual(client.get(url).status_code, 200, url)
        detail = self.detail(self.topic, client)
        self.assertFalse(
            [key for key, value in detail.items() if key.startswith('can_') and value],
        )
        self.assert_all_refused(client, self.write_requests(), code='guest_demo_restricted')

    def test_session_writes_need_a_csrf_token(self) -> None:
        client = APIClient(enforce_csrf_checks=True)
        client.force_login(self.other)
        self.assert_all_refused(client, self.write_requests())


class WritingSwitchTests(AccessTestCase):
    def test_writing_is_off_unless_it_is_switched_on(self) -> None:
        """Loads the real settings module, without the variable and any local .env."""
        name = 'COMMUNITY_BOARD_WRITING_ENABLED'
        script = (
            'import dotenv; dotenv.load_dotenv = lambda *args, **kwargs: False; '
            f'from config import settings; print(settings.{name})'
        )
        environment = {key: value for key, value in os.environ.items() if key != name}
        for extra, expected in (({}, 'False'), ({name: ''}, 'False'), ({name: 'True'}, 'True')):
            with self.subTest(extra=extra):
                result = subprocess.run(
                    [sys.executable, '-c', script], cwd=settings.BASE_DIR,
                    env={**environment, **extra}, capture_output=True, text=True, check=True,
                )
                self.assertEqual(result.stdout.strip(), expected)

    @override_settings(COMMUNITY_BOARD_WRITING_ENABLED=False)
    def test_nobody_publishes_while_writing_is_off(self) -> None:
        for client in (self.author_client, self.other_client, self.moderator_client):
            self.assert_all_refused(
                client, self.publishing_requests(), code='community_writing_disabled',
            )

    @override_settings(COMMUNITY_BOARD_WRITING_ENABLED=False)
    def test_reading_and_taking_down_keep_working_while_writing_is_off(self) -> None:
        for url in self.read_urls():
            self.assertEqual(self.anonymous_client.get(url).status_code, 200, url)
        listed = self.author_client.get(f'{API}/topics/').data
        self.assertFalse(listed['can_create_topic'])
        detail = self.detail(self.topic, self.moderator_client)
        self.assertEqual(
            (detail['can_vote'], detail['can_reply'], detail['can_moderate']),
            (False, False, True),
        )
        topic_url = f'{API}/topics/{self.topic.pk}/'
        withdrawn = self.other_client.delete(f'{topic_url}vote/')
        self.assertEqual(withdrawn.data, {'vote_count': 0, 'has_voted': False})
        own_reply = self.other_client.delete(f'{API}/replies/{self.reply.pk}/')
        self.assertEqual(own_reply.status_code, 204)
        self.assertEqual(self.moderator_client.delete(topic_url).status_code, 204)


class CredentialTests(AccessTestCase):
    """API tokens and MCP connections get no access at all, reading included."""

    def setUp(self) -> None:
        super().setUp()
        self.project = Project.objects.create(name='Farm', slug='farm')
        ProjectMembership.objects.create(project=self.project, user=self.moderator, role='admin')

    def bearer_tokens(self) -> dict[str, str]:
        _token, project_token = ProjectApiToken.create_token(
            user=self.moderator, project=self.project, name='t',
            scope=ProjectApiToken.SCOPE_DELETE,
        )
        _token, library_token = CropLibraryApiToken.create_token(
            user=self.moderator, name='t', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        grant = create_mcp_grant(
            user=self.moderator, projects={self.project: ProjectApiToken.SCOPE_DELETE},
        )
        _token, mcp_token = McpOAuthAccessToken.create_token(grant=grant)
        return {'project': project_token, 'library': library_token, 'mcp': mcp_token}

    def test_every_token_type_is_refused_everywhere(self) -> None:
        requests = [('get', url, {}) for url in self.read_urls()] + self.write_requests()
        for name, raw in self.bearer_tokens().items():
            with self.subTest(token=name):
                self.assert_all_refused(
                    APIClient(), requests, HTTP_AUTHORIZATION=f'Bearer {raw}',
                )

    def test_a_token_next_to_a_session_is_refused_too(self) -> None:
        client = APIClient()
        client.force_login(self.moderator)
        for raw in self.bearer_tokens().values():
            self.assert_all_refused(
                client, self.write_requests(), HTTP_AUTHORIZATION=f'Bearer {raw}',
            )

    def test_the_view_refuses_any_credential_object_without_the_middleware(self) -> None:
        """As the internal MCP dispatch authenticates, past the header checks."""
        client = APIClient()
        client.force_authenticate(self.moderator, token=object())
        requests = [('get', url, {}) for url in self.read_urls()] + self.write_requests()
        self.assert_all_refused(client, requests)

    def test_neither_the_api_reference_nor_mcp_knows_the_board(self) -> None:
        for pattern in urlpatterns:
            view = pattern.callback.cls
            for name in dir(view):
                self.assertFalse(
                    name.startswith(('api_token_', 'crop_library_token_', 'mcp_')), name,
                )
        paths = SchemaGenerator().get_schema(request=None, public=True)['paths']
        self.assertFalse([path for path in paths if '/community/' in path])
        agent_reference = self.anonymous_client.get('/api/agent/openapi.json').content.decode()
        self.assertNotIn('/community/', agent_reference)
        self.assertFalse([spec for spec in MCP_TOOL_SPECS if 'community' in repr(spec)])


class ThrottleTests(AccessTestCase):
    def test_production_rates(self) -> None:
        rates = api_settings.DEFAULT_THROTTLE_RATES
        self.assertEqual(
            [rates[scope] for scope in ('community_topic', 'community_post', 'community_vote')],
            ['10/hour', '60/hour', '120/hour'],
        )

    def test_each_kind_of_write_has_its_own_limit_per_account(self) -> None:
        topic = f'{API}/topics/{self.topic.pk}/'
        rates = {
            **api_settings.DEFAULT_THROTTLE_RATES,
            'community_topic': '1/hour', 'community_post': '2/hour', 'community_vote': '1/hour',
        }
        new_topic = {'title': 'T', 'body': 'B', 'category': 'bug'}
        cache.clear()
        self.addCleanup(cache.clear)
        with (
            patch.object(
                APIView, 'throttle_classes', [ReportingScopedRateThrottle, UserWriteRateThrottle],
            ),
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', rates),
        ):
            def status_of(client: APIClient, method: str, url: str, data: Any = None) -> int:
                return getattr(client, method)(url, data, format='json').status_code

            self.assertEqual(status_of(self.other_client, 'post', f'{API}/topics/', new_topic), 201)
            self.assertEqual(status_of(self.other_client, 'post', f'{API}/topics/', new_topic), 429)
            self.assertEqual(
                status_of(self.author_client, 'post', f'{API}/topics/', new_topic), 201,
            )
            # Replies and edits share one limit, so an edit loop is no way around it.
            self.assertEqual(
                status_of(self.other_client, 'post', f'{topic}replies/', {'body': 'x'}), 201,
            )
            reply_url = f'{API}/replies/{self.reply.pk}/'
            self.assertEqual(status_of(self.other_client, 'patch', reply_url, {'body': 'y'}), 200)
            self.assertEqual(status_of(self.other_client, 'patch', reply_url, {'body': 'z'}), 429)
            self.assertEqual(status_of(self.other_client, 'put', f'{topic}vote/'), 200)
            self.assertEqual(status_of(self.other_client, 'delete', f'{topic}vote/'), 429)
            for _attempt in range(3):
                self.assertEqual(status_of(self.other_client, 'get', f'{topic}replies/'), 200)
            self.assertEqual(status_of(self.other_client, 'delete', reply_url), 204)
