from datetime import timedelta
from typing import ClassVar
from urllib.parse import urlencode

import pytest
from django.apps.registry import Apps
from django.utils import timezone
from rest_framework.test import APIClient

from farm.models import hash_mcp_token
from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0210_mcp_oauth_grant_projects')]
TO: list[tuple[str, str]] = [('farm', '0211_backfill_mcp_oauth_grant_projects')]
RESOURCE = 'http://testserver/api/mcp'
RAW_ACCESS = 'ofp_mcp_at_' + 'a' * 43
RAW_REFRESH = 'ofp_mcp_rt_' + 'b' * 43
RAW_PAT = 'ofp_pat_' + 'c' * 43


def _seed(cls: type, apps: Apps) -> None:
    user_model = apps.get_model('auth', 'User')
    Project = apps.get_model('farm', 'Project')
    Membership = apps.get_model('farm', 'ProjectMembership')
    Client = apps.get_model('farm', 'McpOAuthClient')
    Grant = apps.get_model('farm', 'McpOAuthGrant')
    AccessToken = apps.get_model('farm', 'McpOAuthAccessToken')
    RefreshToken = apps.get_model('farm', 'McpOAuthRefreshToken')
    ApiToken = apps.get_model('farm', 'ProjectApiToken')

    user = user_model.objects.create(username='grant-migration', is_active=True)
    projects = [
        Project.objects.create(name=f'Grant migration {index}', slug=f'grant-migration-{index}')
        for index in range(2)
    ]
    for project in projects:
        Membership.objects.create(user=user, project=project, role='admin')
    client = Client.objects.create(
        client_id='ofp_mcp_cli_migration', client_name='Migration client',
        redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
    )
    cls.grants = {
        'read': Grant.objects.create(
            client=client, user=user, project=projects[0], scope='read', resource=RESOURCE,
        ).pk,
        'delete': Grant.objects.create(
            client=client, user=user, project=projects[1], scope='delete', resource=RESOURCE,
        ).pk,
    }
    cls.project_ids = [project.pk for project in projects]
    later = timezone.now() + timedelta(days=1)
    AccessToken.objects.create(
        grant_id=cls.grants['delete'], user=user, project=projects[1], scope='delete',
        resource=RESOURCE, token_hash=hash_mcp_token(RAW_ACCESS), token_prefix='aaaaaaaa',
        expires_at=later,
    )
    RefreshToken.objects.create(
        grant_id=cls.grants['delete'], token_hash=hash_mcp_token(RAW_REFRESH),
        token_prefix='bbbbbbbb', expires_at=later,
    )
    ApiToken.objects.create(
        user=user, project=projects[0], name='Existing token', scope='read',
        token_hash=_pat_hash(), token_prefix='cccccccc',
    )


def _pat_hash() -> str:
    from farm.models import ProjectApiToken

    return ProjectApiToken.hash_token(RAW_PAT)


@pytest.mark.django_db
class TestBackfillMcpOAuthGrantProjects(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_every_connection_keeps_its_project_and_scope(self) -> None:
        GrantProject = self.new_apps.get_model('farm', 'McpOAuthGrantProject')
        rows = GrantProject.objects.filter(grant_id__in=self.grants.values())

        assert sorted(rows.values_list('grant_id', 'project_id', 'scope')) == sorted([
            (self.grants['read'], self.project_ids[0], 'read'),
            (self.grants['delete'], self.project_ids[1], 'delete'),
        ])

    def test_the_automatic_option_is_off(self) -> None:
        Grant = self.new_apps.get_model('farm', 'McpOAuthGrant')
        flags = Grant.objects.filter(pk__in=self.grants.values()).values_list(
            'auto_add_new_projects', flat=True,
        )
        assert set(flags) == {False}


@pytest.mark.django_db
class TestMigratedConnectionsKeepWorking(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = None

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def _tool(self, client: APIClient, name: str) -> dict:
        response = client.post('/api/mcp/', {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': name, 'arguments': {}},
        }, format='json')
        assert response.status_code == 200, response.content
        return response.data['result']

    def test_an_access_token_issued_before_works_without_project_id(self) -> None:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {RAW_ACCESS}')

        context = self._tool(client, 'get_agent_context')

        assert context['isError'] is False
        assert context['structuredContent']['project_id'] == self.project_ids[1]
        assert context['structuredContent']['token_scope'] == 'delete'

    def test_a_refresh_token_issued_before_still_refreshes(self) -> None:
        response = APIClient().post(
            '/api/mcp/oauth/token/',
            data=urlencode({
                'grant_type': 'refresh_token',
                'client_id': 'ofp_mcp_cli_migration',
                'refresh_token': RAW_REFRESH,
                'resource': RESOURCE,
            }),
            content_type='application/x-www-form-urlencoded',
        )

        assert response.status_code == 200, response.content
        assert response.json()['scope'] == 'delete'

    def test_an_api_token_works_unchanged(self) -> None:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {RAW_PAT}')

        response = client.get('/api/agent/context/')

        assert response.status_code == 200, response.content
        assert response.data['project_id'] == self.project_ids[0]


@pytest.mark.django_db(transaction=True)
class TestBackfillMcpOAuthGrantProjectsReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = [('farm', '0212_remove_mcp_oauth_single_project')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_reverse_restores_the_single_project(self) -> None:
        current = self.new_apps
        GrantProject = current.get_model('farm', 'McpOAuthGrantProject')
        GrantProject.objects.filter(grant_id=self.grants['read']).delete()
        GrantProject.objects.create(
            grant_id=self.grants['delete'], project_id=self.project_ids[0], scope='read',
        )

        apps = self.migrate_to_state(FROM)
        Grant = apps.get_model('farm', 'McpOAuthGrant')
        AccessToken = apps.get_model('farm', 'McpOAuthAccessToken')

        # A connection without any project had no single-project equivalent.
        assert not Grant.objects.filter(pk=self.grants['read']).exists()
        restored = Grant.objects.get(pk=self.grants['delete'])
        assert (restored.project_id, restored.scope) == (self.project_ids[1], 'delete')
        assert set(AccessToken.objects.values_list('project_id', 'scope')) == {
            (self.project_ids[1], 'delete'),
        }
