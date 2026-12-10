"""The per-user write budget and the library write scope (#2376).

DRF throttling is disabled in test settings (config/settings_test.py), so
these tests switch the production throttle classes back on for every view
and keep the production rates from `DEFAULT_THROTTLE_RATES` unless a test
narrows one. A fake clock replaces the throttles' timer.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
from rest_framework.settings import api_settings
from rest_framework.test import APIClient, APIRequestFactory, APITestCase, force_authenticate
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from accounts.models import AccountTrustProfile
from accounts.throttling import (
    LibraryWriteRateThrottle,
    UserWriteBurstRateThrottle,
    UserWriteRateThrottle,
)
from accounts.trust import grant_established_trust, resolve_trust_level
from crops.models import CropLibraryApiToken
from crops.permissions import grant_public_library_moderator_access
from farm.agent_api.permissions import DECLARED_AGENT_CLIENT_TYPE, DECLARED_CLIENT_TYPE_HEADER
from farm.agent_api.throttling import ApiTokenReadRateThrottle, LibraryAdminTokenWriteRateThrottle
from farm.models import Crop, Project, ProjectApiToken, ProjectMembership, PublicCrop

User = get_user_model()

PRODUCTION_THROTTLES = [
    UserWriteBurstRateThrottle,
    UserWriteRateThrottle,
    LibraryWriteRateThrottle,
    LibraryAdminTokenWriteRateThrottle,
    ApiTokenReadRateThrottle,
]


class FakeClock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


class WriteBudgetTestCase(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.clock = FakeClock()
        self.user = self._member('fresh-grower')
        self.project = ProjectMembership.objects.get(user=self.user).project
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

    def _member(self, username: str) -> User:
        user = User.objects.create_user(
            username=username, email=f'{username}@example.com', password='pw', is_active=True,
        )
        project = Project.objects.create(name=f'{username} farm', slug=f'{username}-farm')
        ProjectMembership.objects.create(user=user, project=project, role='admin')
        return user

    def _token_client(self, user: User | None = None, **headers: str) -> APIClient:
        owner = user or self.user
        project = ProjectMembership.objects.get(user=owner).project
        _token, raw = ProjectApiToken.create_token(
            user=owner, project=project, name='Import', scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}', **headers)
        return client

    @contextmanager
    def throttled(self, **rates: str) -> Iterator[None]:
        with ExitStack() as stack:
            stack.enter_context(patch.object(APIView, 'throttle_classes', PRODUCTION_THROTTLES))
            stack.enter_context(patch.object(SimpleRateThrottle, 'timer', staticmethod(self.clock)))
            if rates:
                merged = {**api_settings.DEFAULT_THROTTLE_RATES, **rates}
                stack.enter_context(patch.object(SimpleRateThrottle, 'THROTTLE_RATES', merged))
            yield

    def create_crop(self, name: str, client: APIClient | None = None) -> int:
        response = (client or self.client).post('/api/crops/', {'name': name}, format='json')
        return response.status_code


class UserWriteBudgetTests(WriteBudgetTestCase):
    def test_production_rates(self) -> None:
        rates = api_settings.DEFAULT_THROTTLE_RATES
        self.assertEqual(rates['user_write_burst'], '120/minute')
        self.assertEqual(rates['user_write'], '2000/hour')
        self.assertEqual(rates['library_write'], '60/hour')
        self.assertEqual(rates['library_admin_token_write'], '600/hour')
        self.assertEqual(rates['api_token_read'], '2000/hour')
        for removed in ('write_new_account', 'api_token_write', 'api_token_write_declared_agent'):
            self.assertNotIn(removed, rates)

    def test_a_fresh_account_imports_300_crops_through_a_token(self) -> None:
        client = self._token_client()
        with self.throttled():
            for index in range(300):
                response = client.post('/api/crops/', {'name': f'Variety {index}'}, format='json')
                self.assertEqual(response.status_code, 201, (index, response.data))
                self.clock.now += 0.6
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 300)

    def test_every_refusal_logs_one_line_with_scope_and_user_id(self) -> None:
        """#2379: no IP address, path or payload, only the scope and the account."""
        client = self._token_client(REMOTE_ADDR='203.0.113.7')
        with self.throttled(user_write_burst='1/minute'):
            accepted = client.post('/api/crops/', {'name': 'Kale'}, format='json')
            self.assertEqual(accepted.status_code, 201)
            with self.assertLogs('config.throttle_log', 'INFO') as logs:
                refused = client.post('/api/crops/', {'name': 'Private name'}, format='json')
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(
            logs.output,
            [
                'INFO:config.throttle_log:Request throttled '
                f'scope=user_write_burst user_id={self.user.pk}',
            ],
        )

    def test_request_121_within_a_minute_is_refused_for_at_most_a_minute(self) -> None:
        """Invalid requests count too; the wait after a burst stays under a minute."""
        client = self._token_client()
        with self.throttled():
            for index in range(120):
                response = client.post('/api/crops/', {}, format='json')
                self.assertEqual(response.status_code, 400, index)
                self.clock.now += 0.25
            refused = client.post('/api/crops/', {'name': 'Spinach'}, format='json')
            self.assertEqual(refused.status_code, 429)
            self.assertLessEqual(int(refused['Retry-After']), 60)
            self.assertLessEqual(refused.data['retry_after'], 60)
            self.clock.now += int(refused['Retry-After'])
            accepted = client.post('/api/crops/', {'name': 'Spinach'}, format='json')
            self.assertEqual(accepted.status_code, 201)

    def test_an_hour_of_graphic_autosaves_stays_within_the_budget(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Layout crop')
        with self.throttled():
            for index in range(150):
                response = self.client.patch(
                    f'/api/crops/{crop.id}/', {'notes': str(index)}, format='json',
                )
                self.assertEqual(response.status_code, 200, index)
                self.clock.now += 24

    def test_session_and_tokens_share_one_budget(self) -> None:
        first_token = self._token_client()
        second_token = self._token_client()
        other_user = self._member('neighbour')
        with self.throttled(user_write='3/hour'):
            self.assertEqual(self.create_crop('A'), 201)
            self.assertEqual(self.create_crop('B', first_token), 201)
            self.assertEqual(self.create_crop('C', second_token), 201)
            self.assertEqual(self.create_crop('D', second_token), 429)
            self.assertEqual(self.create_crop('E'), 429)
            self.assertEqual(self.create_crop('F', self._token_client(other_user)), 201)

    def test_declaring_an_agent_changes_no_limit(self) -> None:
        def statuses(client: APIClient, label: str) -> list[int]:
            cache.clear()
            return [self.create_crop(f'{label} {index}', client) for index in range(3)]

        declared = self._token_client(**{DECLARED_CLIENT_TYPE_HEADER: DECLARED_AGENT_CLIENT_TYPE})
        undeclared = self._token_client()
        with self.throttled(user_write='2/hour'):
            self.assertEqual(statuses(declared, 'Agent crop'), [201, 201, 429])
            self.assertEqual(statuses(undeclared, 'Import crop'), [201, 201, 429])

    def test_reads_never_draw_on_the_write_budget(self) -> None:
        with self.throttled(user_write='1/hour', user_write_burst='1/minute'):
            self.assertEqual(self.create_crop('Radish'), 201)
            for _attempt in range(3):
                self.assertEqual(self.client.get('/api/crops/').status_code, 200)

    def test_the_write_path_runs_no_query_and_no_trust_check(self) -> None:
        request = APIRequestFactory().post('/api/crops/', {'name': 'Radish'}, format='json')
        force_authenticate(request, user=self.user)
        drf_request = APIView().initialize_request(request)
        with self.throttled(), self.assertNumQueries(0):
            for throttle_class in PRODUCTION_THROTTLES:
                self.assertTrue(throttle_class().allow_request(drf_request, APIView()))
        self.client.post('/api/crops/', {'name': 'Radish'}, format='json')
        self.assertFalse(AccountTrustProfile.objects.filter(user=self.user).exists())

    def test_the_crop_library_token_keeps_its_own_ceilings(self) -> None:
        """#1650: the platform admin's library token is not part of the user budget."""
        admin = User.objects.create_superuser(
            username='library-admin', email='admin@example.com', password='pw',
        )
        token, _raw = CropLibraryApiToken.create_token(
            user=admin, name='Library', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        request = APIRequestFactory().post('/api/crop-species/', {}, format='json')
        force_authenticate(request, user=admin, token=token)
        drf_request = APIView().initialize_request(request)
        user_budget = (UserWriteBurstRateThrottle, UserWriteRateThrottle, LibraryWriteRateThrottle)
        for throttle_class in user_budget:
            self.assertIsNone(throttle_class().get_cache_key(drf_request, APIView()))


class RateLimitHeaderTests(WriteBudgetTestCase):
    def test_writes_report_both_windows_of_the_budget(self) -> None:
        with self.throttled():
            response = self.client.post('/api/crops/', {'name': 'Radish'}, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            response['RateLimit-Policy'],
            '"user_write_burst";q=120;w=60, "user_write";q=2000;w=3600',
        )
        self.assertEqual(
            response['RateLimit'], '"user_write_burst";r=119;t=60, "user_write";r=1999;t=3600',
        )

    def test_a_refused_write_reports_the_exhausted_window(self) -> None:
        with self.throttled(user_write_burst='2/minute'):
            self.create_crop('A')
            self.clock.now += 10
            self.create_crop('B')
            self.clock.now += 5
            refused = self.client.post('/api/crops/', {'name': 'C'}, format='json')
        self.assertEqual(refused.status_code, 429)
        self.assertTrue(refused['RateLimit'].startswith('"user_write_burst";r=0;t=45, '))
        self.assertEqual(int(refused['Retry-After']), 45)
        self.assertEqual(refused.data['retry_after'], 45)

    def test_token_reads_report_the_read_ceiling(self) -> None:
        client = self._token_client()
        with self.throttled():
            response = client.get('/api/crops/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['RateLimit-Policy'], '"api_token_read";q=2000;w=3600')
        self.assertEqual(response['RateLimit'], '"api_token_read";r=1999;t=3600')

    def test_unthrottled_requests_carry_no_headers(self) -> None:
        with self.throttled():
            response = self.client.get('/api/crops/')
        self.assertNotIn('RateLimit', response)
        self.assertNotIn('RateLimit-Policy', response)


class LibraryWriteScopeTests(WriteBudgetTestCase):
    PUBLIC_CROPS = '/openfarmplanner/api/public-crops/'

    def setUp(self) -> None:
        super().setUp()
        self.author = self._member('library-author')
        self.public_crop = PublicCrop.objects.create(
            name='Tomato', variety='Roma', status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.author,
        )
        # The library editor is moderator-only (#2417); its writes share one budget.
        grant_public_library_moderator_access(self.user)

    def _edit(self, index: int):
        url = f'{self.PUBLIC_CROPS}{self.public_crop.id}/'
        return self.client.patch(url, {'notes': f'Edit {index}'}, format='json')

    def _assert_61st_library_write_is_refused(self, accepted_status: int) -> None:
        with self.throttled():
            for index in range(60):
                self.assertEqual(self._edit(index).status_code, accepted_status, index)
                self.clock.now += 1
            refused = self._edit(60)
            self.assertEqual(refused.status_code, 429)
            self.assertIn('"library_write";r=0', refused['RateLimit'])
            self.assertEqual(self.create_crop('Private work'), 201)

    @override_settings(PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER=100)
    def test_a_new_moderator_account_gets_60_queued_library_writes_an_hour(self) -> None:
        self._assert_61st_library_write_is_refused(202)
        self.assertEqual(resolve_trust_level(self.user), AccountTrustProfile.TRUST_NEW)

    def test_an_established_moderator_gets_the_same_60_library_writes(self) -> None:
        grant_established_trust(self.user)
        self._assert_61st_library_write_is_refused(200)

    def _edit_entry(self, public_crop: PublicCrop, index: int):
        url = f'{self.PUBLIC_CROPS}{public_crop.id}/'
        return self.client.patch(url, {'notes': f'Edit {index}'}, format='json')

    def test_the_21st_pending_proposal_is_still_refused(self) -> None:
        # Edits to the same entry consolidate into one active pending proposal (#2416),
        # so the 20-proposal pending cap counts distinct active contributions.
        entries = [
            PublicCrop.objects.create(
                name='Tomato',
                variety=f'Roma {index}',
                status=PublicCrop.STATUS_PUBLISHED,
                created_by=self.author,
            )
            for index in range(21)
        ]
        with self.throttled():
            for index in range(20):
                self.assertEqual(self._edit_entry(entries[index], index).status_code, 202, index)
            # Updating an already-open proposal does not add a 21st pending item.
            self.assertEqual(self._edit_entry(entries[0], 99).status_code, 202)
            refused = self._edit_entry(entries[20], 20)
        self.assertEqual(refused.status_code, 429)
        self.assertEqual(refused.data['code'], 'pending_proposal_limit_exceeded')

    def test_publish_and_sync_push_count_but_a_pull_does_not(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Tomato', variety='Roma')
        with self.throttled(library_write='1/hour'):
            pull = self.client.post(
                f'/api/crops/{crop.id}/public-sync/',
                {'public_crop_id': self.public_crop.id, 'pull_fields': ['notes']}, format='json',
            )
            self.assertNotEqual(pull.status_code, 429)
            self.assertNotIn('library_write', pull.get('RateLimit-Policy', ''))
            publish = self.client.post(f'/api/crops/{crop.id}/publish-public/', {}, format='json')
            self.assertNotEqual(publish.status_code, 429)
            self.assertIn('"library_write";q=1;w=3600', publish['RateLimit-Policy'])
            push = self.client.post(
                f'/api/crops/{crop.id}/public-sync/',
                {'public_crop_id': self.public_crop.id, 'push_fields': ['notes']}, format='json',
            )
            self.assertEqual(push.status_code, 429)

    def test_a_direct_edit_token_draws_on_its_own_scope_instead(self) -> None:
        """A superuser's opted-in token is bounded per token, not by library_write (#1650)."""
        self.user.is_superuser = True
        self.user.save(update_fields=['is_superuser'])
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Library sync',
            scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=True,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        url = f'{self.PUBLIC_CROPS}{self.public_crop.id}/'
        with self.throttled(library_write='1/hour', library_admin_token_write='2/hour'):
            for index in range(2):
                self.public_crop.refresh_from_db()
                response = token_client.patch(
                    url, {'notes': f'Edit {index}', 'base_version': self.public_crop.version},
                    format='json',
                )
                self.assertEqual(response.status_code, 200, response.data)
                self.assertNotIn('"library_write"', response.get('RateLimit-Policy', ''))
            self.public_crop.refresh_from_db()
            refused = token_client.patch(
                url, {'notes': 'Edit 2', 'base_version': self.public_crop.version}, format='json',
            )
            self.assertEqual(refused.status_code, 429)
            self.assertIn('"library_admin_token_write";r=0', refused['RateLimit'])
            # The browser session keeps its own library budget.
            self.assertNotEqual(self._edit(3).status_code, 429)

    def test_relink_species_via_direct_edit_token_uses_library_admin_token_write_scope(
        self,
    ) -> None:
        from crops.models import CropSpecies

        self.user.is_superuser = True
        self.user.save(update_fields=['is_superuser'])
        species = CropSpecies.objects.create(name='Solanum tomato')
        self.public_crop.crop_species = species
        self.public_crop.save(update_fields=['crop_species'])
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Relink sync',
            scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=True,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        url = f'{self.PUBLIC_CROPS}{self.public_crop.id}/relink-species/'
        with self.throttled(library_write='1/hour', library_admin_token_write='1/hour'):
            repaired = token_client.post(
                url,
                {'crop_species': species.id, 'base_version': self.public_crop.version},
                format='json',
            )
            self.assertEqual(repaired.status_code, 200, repaired.data)
            self.assertNotIn('"library_write"', repaired.get('RateLimit-Policy', ''))
            self.public_crop.refresh_from_db()
            refused = token_client.post(
                url,
                {'crop_species': species.id, 'base_version': self.public_crop.version},
                format='json',
            )
            self.assertEqual(refused.status_code, 429)
            self.assertIn('"library_admin_token_write";r=0', refused['RateLimit'])
