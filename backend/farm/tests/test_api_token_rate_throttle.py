"""Focused tests for farm.agent_api.throttling's per-token read throttle.

Token writes draw on the owner's write budget instead
(farm/tests/test_user_write_throttle.py, #2376). DRF throttling is disabled
in test settings (config/settings_test.py), so each test re-enables exactly
the throttle classes it exercises.
"""

from __future__ import annotations

from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.test import APIClient, APITestCase

from accounts.throttling import UserWriteRateThrottle
from farm.agent_api.throttling import ApiTokenReadRateThrottle
from farm.crops.views.crops import CropViewSet
from farm.models import Crop, Project, ProjectApiToken, ProjectMembership

User = get_user_model()

THROTTLES = [ApiTokenReadRateThrottle, UserWriteRateThrottle]


def _rates(*, read: str = '1000/hour', write: str = '1000/hour') -> dict:
    return {'api_token_read': read, 'user_write': write}


class ApiTokenRateThrottleTests(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(
            username='agent-owner', email='owner@example.com', password='pw', is_active=True,
        )
        self.project = Project.objects.create(name='Home Farm', slug='home-farm')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.crop = Crop.objects.create(name='Brokkoli', project=self.project)

    def _issue_token(self, scope: str = ProjectApiToken.SCOPE_WRITE) -> str:
        _token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Test token', scope=scope,
        )
        return raw_token

    def _bearer_client(self, raw_token: str) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        return client

    def _enable_throttles(self, rates: dict):
        return (
            patch.object(ApiTokenReadRateThrottle, 'THROTTLE_RATES', rates),
            patch.object(UserWriteRateThrottle, 'THROTTLE_RATES', rates),
            patch.object(CropViewSet, 'throttle_classes', THROTTLES),
        )

    def test_read_requests_do_not_consume_write_budget(self) -> None:
        raw_token = self._issue_token(scope=ProjectApiToken.SCOPE_WRITE)
        client = self._bearer_client(raw_token)
        patches = self._enable_throttles(_rates(read='1/hour', write='1/hour'))
        with patches[0], patches[1], patches[2]:
            first_read = client.get('/api/crops/')
            self.assertEqual(first_read.status_code, 200)

            write_response = client.post('/api/crops/', {'name': 'Unthrottled'}, format='json')
            self.assertEqual(write_response.status_code, 201)

            second_read = client.get('/api/crops/')
            self.assertEqual(second_read.status_code, 429)

    def test_session_reads_are_never_throttled_by_the_token_read_ceiling(self) -> None:
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        patches = self._enable_throttles(_rates(read='0/hour'))
        with patches[0], patches[1], patches[2]:
            response = self.client.get('/api/crops/')
            self.assertEqual(response.status_code, 200)
