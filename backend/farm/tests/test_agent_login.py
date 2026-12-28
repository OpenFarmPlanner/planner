"""The browser agent login is gone and its sessions get no access (#1191)."""

from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.sessions.models import Session
from django.urls import reverse
from rest_framework.permissions import IsAuthenticated
from rest_framework.test import APIClient, APITestCase
from rest_framework.views import APIView

from crops.agent_api.permissions import CropLibraryTokenAccessPermission
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.models import Location, Project, ProjectApiToken, ProjectMembership

User = get_user_model()

RETIRED_LOGIN_PATHS = (
    '/agent-login/{token}/',
    '/openfarmplanner/agent-login/{token}/',
)

# settings_test relaxes IsAuthenticated, and APIView copies the default
# permission classes when it is imported, so override_settings cannot restore
# them; the views without their own permission_classes get production's list.
PRODUCTION_DEFAULT_PERMISSIONS = [
    IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
]


class RetiredAgentLoginTests(APITestCase):
    def setUp(self) -> None:
        patcher = patch.object(APIView, 'permission_classes', PRODUCTION_DEFAULT_PERMISSIONS)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.superuser = User.objects.create_superuser(
            username='admin', email='admin@example.com', password='pass12345',
        )
        self.member = User.objects.create_user(
            username='member', email='member@example.com', password='pass12345',
        )
        self.project = Project.objects.create(name='Project One', slug='project-one')
        self.other_project = Project.objects.create(name='Project Two', slug='project-two')
        for user in (self.superuser, self.member):
            ProjectMembership.objects.create(
                user=user, project=self.project, role=ProjectMembership.ROLE_ADMIN,
            )
        ProjectMembership.objects.create(
            user=self.superuser, project=self.other_project, role=ProjectMembership.ROLE_ADMIN,
        )
        Location.objects.create(name='Scoped Location', project=self.project)
        Location.objects.create(name='Other Location', project=self.other_project)

    def _legacy_agent_client(self, **markers: object) -> APIClient:
        """A superuser session as the removed `/agent-login/<token>/` view left it."""
        client = APIClient()
        client.force_login(self.superuser)
        session = client.session
        for key, value in (markers or {
            'agent_mode': True, 'agent_project_id': self.project.id,
        }).items():
            session[key] = value
        session.save()
        return client

    def _session_key(self, client: APIClient) -> str:
        return client.cookies[settings.SESSION_COOKIE_NAME].value

    def test_retired_login_urls_answer_404_without_authenticating(self) -> None:
        for path in RETIRED_LOGIN_PATHS:
            with self.subTest(path=path):
                client = APIClient()
                response = client.get(path.format(token='a' * 64))

                self.assertEqual(response.status_code, 404)
                self.assertNotIn('_auth_user_id', client.session)
                self.assertIn(
                    client.get('/api/projects-bootstrap/').status_code, {401, 403},
                )

    def test_legacy_agent_session_loses_api_access(self) -> None:
        client = self._legacy_agent_client()
        session_key = self._session_key(client)

        response = client.get('/api/locations/', HTTP_X_PROJECT_ID=str(self.project.id))

        self.assertIn(response.status_code, {401, 403})
        self.assertFalse(Session.objects.filter(session_key=session_key).exists())
        self.assertEqual(response.cookies[settings.SESSION_COOKIE_NAME].value, '')
        # The flushed session stays gone: the next request is anonymous too.
        self.assertIn(client.get('/api/projects-bootstrap/').status_code, {401, 403})

    def test_legacy_agent_session_gains_no_cross_project_or_admin_access(self) -> None:
        requests = {
            'other project': ('get', '/api/locations/', self.other_project.id),
            'bootstrap': ('get', '/api/projects-bootstrap/', None),
            'project admin': ('get', f'/api/projects/{self.project.id}/invitations/', None),
            'legacy prefix': ('get', '/openfarmplanner/api/locations/', self.project.id),
            'write': ('post', '/api/locations/', self.project.id),
        }
        for label, (method, path, project_id) in requests.items():
            with self.subTest(label):
                client = self._legacy_agent_client()
                headers = {'HTTP_X_PROJECT_ID': str(project_id)} if project_id else {}
                if method == 'post':
                    response = client.post(path, {'name': 'New'}, format='json', **headers)
                else:
                    response = client.get(path, **headers)

                self.assertIn(response.status_code, {401, 403})
        self.assertFalse(Location.objects.filter(name='New').exists())

    def test_legacy_agent_session_loses_django_admin_access(self) -> None:
        client = self._legacy_agent_client()

        response = client.get('/admin/')

        self.assertEqual(response.status_code, 302)
        self.assertIn('/admin/login/', response['Location'])

    def test_either_marker_alone_retires_the_session(self) -> None:
        for markers in ({'agent_mode': True}, {'agent_project_id': self.project.id}):
            with self.subTest(markers=markers):
                client = self._legacy_agent_client(**markers)

                response = client.get(
                    '/api/locations/', HTTP_X_PROJECT_ID=str(self.project.id),
                )

                self.assertIn(response.status_code, {401, 403})

    def test_ordinary_sessions_keep_their_access(self) -> None:
        for user in (self.superuser, self.member):
            with self.subTest(user=user.username):
                client = APIClient()
                client.force_login(user)
                session_key = self._session_key(client)

                response = client.get(
                    '/api/locations/', HTTP_X_PROJECT_ID=str(self.project.id),
                )

                self.assertEqual(response.status_code, 200)
                self.assertEqual(
                    [row['name'] for row in response.data['results']], ['Scoped Location'],
                )
                self.assertTrue(Session.objects.filter(session_key=session_key).exists())
                self.assertEqual(client.get('/api/projects-bootstrap/').status_code, 200)

    def test_ordinary_session_keeps_project_admin_and_django_admin_access(self) -> None:
        client = APIClient()
        client.force_login(self.superuser)

        invitations = client.get(f'/api/projects/{self.project.id}/invitations/')
        admin_index = client.get('/admin/')
        model_index = client.get(reverse('admin:model_index'))

        self.assertEqual(invitations.status_code, 200)
        self.assertRedirects(admin_index, reverse('admin:farm_project_engagement'))
        self.assertEqual(model_index.status_code, 200)

    def test_project_api_token_keeps_its_project_binding(self) -> None:
        _, raw_token = ProjectApiToken.create_token(
            user=self.member, project=self.project, name='Agent',
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')

        allowed = client.get('/api/locations/')
        other = client.get('/api/locations/', HTTP_X_PROJECT_ID=str(self.other_project.id))

        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(
            [row['name'] for row in allowed.data['results']], ['Scoped Location'],
        )
        self.assertEqual(other.status_code, 403)
