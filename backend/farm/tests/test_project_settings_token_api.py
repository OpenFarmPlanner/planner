"""Planning settings of a project for API tokens and MCP, read-only (#2752)."""

from __future__ import annotations

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.test import APIClient, APITestCase

from farm.models import (
    McpOAuthAccessToken,
    Project,
    ProjectApiToken,
    ProjectInvitation,
    ProjectMembership,
    SeasonPattern,
)
from farm.tests.mcp_helpers import create_mcp_grant

User = get_user_model()
SETTINGS_URL = '/api/project-settings/'
EXPECTED_KEYS = {
    'project_id',
    'project_name',
    'region',
    'default_currency',
    'default_bed_length_m',
    'default_bed_width_m',
    'season_pattern',
    'allow_succession_during_harvest',
    'succession_min_days_after_harvest_start',
}


class ProjectSettingsTokenApiTests(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(
            username='settings-owner', email='owner@example.com', password='pw',
        )
        self.member = User.objects.create_user(
            username='settings-member', email='member@example.com', password='pw',
        )
        self.project = Project.objects.create(
            name='Hof Lindenblick', slug='hof-lindenblick', region=Project.REGION_AUSTRIA,
            default_currency='EUR', default_bed_length_m=25, default_bed_width_m=0.8,
            allow_succession_during_harvest=False, succession_min_days_after_harvest_start=21,
        )
        self.other_project = Project.objects.create(name='Nachbarhof', slug='nachbarhof')
        for project in (self.project, self.other_project):
            ProjectMembership.objects.create(user=self.user, project=project, role='admin')
        ProjectMembership.objects.create(user=self.member, project=self.project)
        ProjectInvitation.objects.create(
            project=self.project, email='invitee@example.com', token='settings-invite',
            invited_by=self.user, expires_at='2099-01-01T00:00:00Z',
        )
        SeasonPattern.objects.create(project=self.project, start_day=1, start_month=10)

    def _pat(self, scope: str, project: Project | None = None) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=project or self.project, name='settings', scope=scope,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _mcp(self, projects: dict[Project, str]) -> APIClient:
        grant = create_mcp_grant(user=self.user, projects=projects)
        _token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _tool(self, client: APIClient, arguments: dict) -> dict:
        response = client.post('/api/mcp/', {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'get_project_settings', 'arguments': arguments},
        }, format='json')
        return response.data['result']

    def test_a_read_token_reads_the_settings_of_its_project(self) -> None:
        response = self._pat(ProjectApiToken.SCOPE_READ).get(SETTINGS_URL)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, {
            'project_id': self.project.id,
            'project_name': 'Hof Lindenblick',
            'region': 'austria',
            'default_currency': 'EUR',
            'default_bed_length_m': 25.0,
            'default_bed_width_m': 0.8,
            'season_pattern': {'start_day': 1, 'start_month': 10},
            'allow_succession_during_harvest': False,
            'succession_min_days_after_harvest_start': 21,
        })

    def test_without_a_saved_season_pattern_the_default_is_returned_and_nothing_saved(
        self,
    ) -> None:
        response = self._pat(ProjectApiToken.SCOPE_READ, self.other_project).get(SETTINGS_URL)

        self.assertEqual(response.data['season_pattern'], {'start_day': 1, 'start_month': 1})
        self.assertFalse(SeasonPattern.objects.filter(project=self.other_project).exists())

    def test_a_token_reads_only_its_own_project(self) -> None:
        response = self._pat(ProjectApiToken.SCOPE_READ).get(
            SETTINGS_URL, HTTP_X_PROJECT_ID=str(self.other_project.id),
        )
        self.assertEqual(response.status_code, 403)

    def test_rest_and_mcp_return_identical_settings(self) -> None:
        rest = self._pat(ProjectApiToken.SCOPE_READ).get(SETTINGS_URL)
        mcp = self._tool(
            self._mcp({
                self.project: ProjectApiToken.SCOPE_READ,
                self.other_project: ProjectApiToken.SCOPE_READ,
            }),
            {'project_id': self.project.id},
        )

        self.assertFalse(mcp['isError'], mcp)
        structured = dict(mcp['structuredContent'])
        self.assertEqual(structured.pop('selected_project')['id'], self.project.id)
        self.assertEqual(structured, rest.data)

    def test_the_response_carries_no_members_invitations_or_account_data(self) -> None:
        response = self._pat(ProjectApiToken.SCOPE_READ).get(SETTINGS_URL)

        self.assertEqual(set(response.data), EXPECTED_KEYS)
        text = response.content.decode()
        for secret in ('owner@example.com', 'member@example.com', 'invitee@example.com',
                       'settings-member', 'settings-invite'):
            self.assertNotIn(secret, text)

    def test_every_change_is_refused_for_tokens_and_connections(self) -> None:
        changes = (
            ('patch', SETTINGS_URL, {'region': 'germany'}),
            ('put', SETTINGS_URL, {'region': 'germany'}),
            ('post', SETTINGS_URL, {'region': 'germany'}),
            ('patch', f'/api/projects/{self.project.id}/', {'region': 'germany'}),
            ('patch', '/api/season-pattern/', {'start_month': 3}),
        )
        for scope in (ProjectApiToken.SCOPE_WRITE, ProjectApiToken.SCOPE_DELETE):
            client = self._pat(scope)
            for method, url, body in changes:
                with self.subTest(scope=scope, method=method, url=url):
                    response = getattr(client, method)(url, body, format='json')
                    self.assertEqual(response.status_code, 403)

        tool_names = {
            tool['name']
            for tool in self._mcp({self.project: ProjectApiToken.SCOPE_DELETE}).post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, format='json',
            ).data['result']['tools']
        }
        self.assertIn('get_project_settings', tool_names)
        self.assertFalse({name for name in tool_names if 'settings' in name} - {
            'get_project_settings',
        })

        self.project.refresh_from_db()
        self.assertEqual(self.project.region, Project.REGION_AUSTRIA)
        self.assertEqual(SeasonPattern.objects.get(project=self.project).start_month, 10)

    def test_a_browser_session_reads_with_the_project_header(self) -> None:
        browser = APIClient()
        browser.force_authenticate(user=self.user)

        response = browser.get(SETTINGS_URL, HTTP_X_PROJECT_ID=str(self.project.id))

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['region'], 'austria')
