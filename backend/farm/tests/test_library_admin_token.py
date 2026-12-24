"""A superuser's opt-in project token that edits the crop library directly (#1650)."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.throttling import UserWriteRateThrottle
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from farm.agent_api.permissions import DECLARED_AGENT_CLIENT_TYPE
from farm.agent_api.throttling import ApiTokenReadRateThrottle
from farm.crops.views.public import PublicCropViewSet
from farm.mcp.registry import get_compiled_tool_schemas
from farm.models import (
    Crop,
    EntityRevision,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services.public_crops import ensure_public_crop_revision
from farm.tests.api_base import User

PUBLIC_CROPS = '/openfarmplanner/api/public-crops/'
MCP_URL = '/openfarmplanner/api/mcp/'


class LibraryAdminTokenTestCase(APITestCase):
    def setUp(self) -> None:
        self.admin = User.objects.create_user(
            username='library-admin', email='library-admin@example.com', password='pw',
            is_active=True, is_superuser=True,
        )
        self.project = Project.objects.create(name='Research', slug='research')
        ProjectMembership.objects.create(user=self.admin, project=self.project, role='admin')
        record_acceptance(self.admin, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.author = User.objects.create_user(
            username='library-author', email='library-author@example.com', password='pw',
            is_active=True,
        )
        self.species = CropSpecies.objects.create(name='Spinach')
        self.entry = PublicCrop.objects.create(
            name='Spinat', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.author,
            growth_duration_days=40, harvest_duration_days=20, notes='Public notes',
        )
        ensure_public_crop_revision(self.entry)

    def _token_client(
        self,
        *,
        direct: bool,
        scope: str = ProjectApiToken.SCOPE_WRITE,
        declared_agent: bool = False,
    ) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.admin, project=self.project, name='Library sync', scope=scope,
            library_direct_edit=direct,
        )
        client = APIClient()
        headers = {'HTTP_AUTHORIZATION': f'Bearer {raw}'}
        if declared_agent:
            headers['HTTP_X_CLIENT_DECLARED_TYPE'] = DECLARED_AGENT_CLIENT_TYPE
        client.credentials(**headers)
        return client

    def _patch(self, client: APIClient, data: dict):
        return client.patch(f'{PUBLIC_CROPS}{self.entry.id}/', data, format='json')


class LibraryAdminTokenCreationTests(LibraryAdminTokenTestCase):
    def _create(self, user: User, **data):
        client = APIClient()
        client.force_authenticate(user=user)
        payload = {'name': 'Library sync', 'project': self.project.id, 'scope': 'write', **data}
        return client.post('/openfarmplanner/api/api-tokens/', payload, format='json')

    def test_only_a_superuser_opts_their_own_write_token_in(self) -> None:
        response = self._create(
            self.admin, library_direct_edit=True,
            expires_at=(timezone.now() + timedelta(days=7)).isoformat(),
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['library_direct_edit'])
        token = ProjectApiToken.objects.get(pk=response.data['id'])
        self.assertEqual(token.user, self.admin)
        self.assertTrue(token.edits_library_directly())

    def test_other_accounts_and_read_tokens_cannot_opt_in(self) -> None:
        member = User.objects.create_user(
            username='member', email='member@example.com', password='pw', is_active=True,
        )
        ProjectMembership.objects.create(user=member, project=self.project, role='admin')
        expires_at = (timezone.now() + timedelta(days=3)).isoformat()
        cases = [
            (member, {'library_direct_edit': True, 'expires_at': expires_at}),
            (self.admin, {'library_direct_edit': True, 'scope': 'read', 'expires_at': expires_at}),
        ]
        for user, data in cases:
            with self.subTest(user=user.username, scope=data.get('scope', 'write')):
                response = self._create(user, **data)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('library_direct_edit', response.data)
        self.assertFalse(ProjectApiToken.objects.exists())

    def test_tokens_default_to_moderated_library_writes(self) -> None:
        response = self._create(self.admin)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(response.data['library_direct_edit'])


class LibraryAdminTokenLibraryTests(LibraryAdminTokenTestCase):
    def test_direct_token_reads_entries_and_versions(self) -> None:
        client = self._token_client(direct=True)

        listing = client.get(PUBLIC_CROPS)
        detail = client.get(f'{PUBLIC_CROPS}{self.entry.id}/')
        versions = client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')

        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.data['version'], self.entry.version)
        self.assertEqual(versions.status_code, status.HTTP_200_OK)
        self.assertEqual(versions.data[0]['version'], self.entry.version)

    def test_ordinary_tokens_keep_todays_surface_and_moderation(self) -> None:
        client = self._token_client(direct=False)

        self.assertEqual(client.get(PUBLIC_CROPS).status_code, status.HTTP_200_OK)
        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        relink = client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/relink-species/',
            {'crop_species': self.species.id, 'base_version': self.entry.version},
            format='json',
        )
        self.assertEqual(relink.status_code, status.HTTP_403_FORBIDDEN)
        response = self._patch(client, {'notes': 'Queued', 'base_version': self.entry.version})

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Public notes')
        self.assertTrue(PublicCropChangeProposal.objects.get(public_crop=self.entry).origin_api)

    def test_direct_edit_applies_live_and_records_its_origin(self) -> None:
        client = self._token_client(direct=True, declared_agent=True)
        previous_version = self.entry.version

        response = self._patch(
            client, {'notes': 'Researched notes', 'base_version': previous_version})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Researched notes')
        self.assertEqual(self.entry.version, previous_version + 1)
        # Listed in the moderators' live feed, never queued (#2761).
        contribution = PublicCropChangeProposal.objects.get()
        self.assertEqual(contribution.status, PublicCropChangeProposal.STATUS_LIVE)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.created_by, self.admin)
        self.assertTrue(revision.origin_api)
        self.assertTrue(revision.origin_declared_agent)
        self.assertEqual([change['field'] for change in revision.changed_fields], ['notes'])
        baseline = self.entry.revisions.get(version=previous_version)
        self.assertFalse(baseline.origin_api)
        versions = client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')
        self.assertTrue(versions.data[0]['origin_api'])
        self.assertTrue(versions.data[0]['origin_declared_agent'])

    def test_direct_edit_needs_a_current_base_version(self) -> None:
        client = self._token_client(direct=True)

        missing = self._patch(client, {'notes': 'No version'})
        stale = self._patch(client, {'notes': 'Stale', 'base_version': self.entry.version + 1})

        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'base_version_required')
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Public notes')

    def test_losing_the_superuser_role_ends_the_exception_on_the_next_request(self) -> None:
        client = self._token_client(direct=True)
        self.admin.is_superuser = False
        self.admin.save(update_fields=['is_superuser'])

        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        response = self._patch(
            client, {'notes': 'After demotion', 'base_version': self.entry.version})

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Public notes')

    def test_a_session_edit_after_a_token_request_carries_no_token_origin(self) -> None:
        token_client = self._token_client(direct=True)
        self._patch(token_client, {'notes': 'Token edit', 'base_version': self.entry.version})
        self.entry.refresh_from_db()
        grant_established_trust(self.admin)
        session = APIClient()
        session.force_authenticate(user=self.admin)

        response = session.patch(
            f'{PUBLIC_CROPS}{self.entry.id}/',
            {'notes': 'Browser edit', 'base_version': self.entry.version}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertFalse(revision.origin_api)
        self.assertFalse(revision.origin_declared_agent)


class LibraryAdminTokenProjectCropTests(LibraryAdminTokenTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.crop = Crop.objects.create(
            project=self.project, name='Spinat', variety='', growth_duration_days=55,
            harvest_duration_days=20, notes='Researched notes',
            source_public_crop=self.entry, source_public_version=self.entry.version,
        )

    def _sync(self, client: APIClient, **data):
        payload = {
            'public_crop_id': self.entry.id, 'pull_fields': [], 'push_fields': ['notes'], **data,
        }
        return client.post(f'/api/crops/{self.crop.id}/public-sync/', payload, format='json')

    def test_direct_token_previews_and_pushes_named_fields_live(self) -> None:
        client = self._token_client(direct=True)

        preview = client.get(
            f'/api/crops/{self.crop.id}/public-sync/', {'public_crop_id': self.entry.id},
        )
        missing = self._sync(client)
        pushed = self._sync(client, base_version=self.entry.version)

        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['requires_moderation'])
        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'base_version_required')
        self.assertEqual(pushed.status_code, status.HTTP_200_OK, pushed.data)
        self.assertEqual(pushed.data['operation'], 'synced')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Researched notes')
        # Only the named field was written.
        self.assertEqual(self.entry.growth_duration_days, 40)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertTrue(revision.origin_api)
        self.assertEqual([change['field'] for change in revision.changed_fields], ['notes'])

    def _preview_over_mcp(self, client: APIClient, **arguments: int) -> dict:
        response = client.post(
            MCP_URL,
            {
                'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                'params': {'name': 'preview_crop_public_sync', 'arguments': arguments},
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        return response.json()['result']

    def test_mcp_sync_preview_matches_the_rest_preview(self) -> None:
        client = self._token_client(direct=True)
        schema = get_compiled_tool_schemas()['preview_crop_public_sync']

        result = self._preview_over_mcp(client, id=self.crop.id, public_crop_id=self.entry.id)
        rest = client.get(
            f'/api/crops/{self.crop.id}/public-sync/', {'public_crop_id': self.entry.id},
        )

        self.assertIn('public_crop_id', schema['required'])
        self.assertFalse(result['isError'], result)
        preview = dict(result['structuredContent'])
        self.assertEqual(preview.pop('selected_project')['id'], self.project.id)
        self.assertEqual(preview, rest.json())
        self.assertIn('notes', [change['field'] for change in rest.json()['changes']])

    def test_mcp_sync_preview_rejects_foreign_crops_and_unpublished_entries(self) -> None:
        other_project = Project.objects.create(name='Elsewhere', slug='elsewhere')
        ProjectMembership.objects.create(user=self.admin, project=other_project, role='admin')
        foreign_crop = Crop.objects.create(
            project=other_project, name='Spinat', variety='', growth_duration_days=55,
            source_public_crop=self.entry,
        )
        unpublished = PublicCrop.objects.create(
            name='Spinat', variety='Draft', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.author,
        )
        client = self._token_client(direct=True)

        for crop, entry in ((foreign_crop, self.entry), (self.crop, unpublished)):
            result = self._preview_over_mcp(client, id=crop.id, public_crop_id=entry.id)

            self.assertTrue(result['isError'], result)
            self.assertEqual(result['structuredContent']['status'], status.HTTP_404_NOT_FOUND)

        hidden = self._preview_over_mcp(client, id=self.crop.id, public_crop_id=unpublished.id)
        missing = self._preview_over_mcp(
            client, id=self.crop.id, public_crop_id=unpublished.id + 1000,
        )
        self.assertEqual(hidden, missing)

    def test_ordinary_tokens_cannot_reach_the_sync(self) -> None:
        client = self._token_client(direct=False)

        self.assertEqual(
            client.get(
                f'/api/crops/{self.crop.id}/public-sync/', {'public_crop_id': self.entry.id},
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self._sync(client, base_version=self.entry.version).status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_direct_token_publishes_a_new_entry_live(self) -> None:
        crop = Crop.objects.create(
            project=self.project, name='Spinat', variety='Matador', crop_species=self.species,
            growth_duration_days=50, harvest_duration_days=20,
        )
        client = self._token_client(direct=True)

        response = client.post(
            f'/api/crops/{crop.id}/publish-public/',
            {'crop_species_id': self.species.id, 'original_language_code': 'de'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['operation'], 'created')
        published = PublicCrop.objects.get(pk=response.data['public_crop']['id'])
        self.assertEqual(published.status, PublicCrop.STATUS_PUBLISHED)
        self.assertFalse(PublicCropChangeProposal.objects.exists())
        revision = PublicCropRevision.objects.get(public_crop=published)
        self.assertTrue(revision.origin_api)


class LibraryAdminTokenRelinkAndNameRepairTests(LibraryAdminTokenTestCase):
    def _relink(self, client: APIClient, data: dict):
        return client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/relink-species/', data, format='json',
        )

    def test_direct_token_repairs_stale_name_on_same_species_and_records_origin(self) -> None:
        # Fixture entry has name='Spinat' while species.name='Spinach'.
        client = self._token_client(direct=True, declared_agent=True)
        previous_version = self.entry.version

        response = self._relink(
            client,
            {
                'crop_species': self.species.id,
                'base_version': previous_version,
                'note': 'Repair stale name from canonical species',
            },
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['relink_status'], 'relinked')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.name, 'Spinach')
        self.assertEqual(self.entry.name_normalized, 'spinach')
        self.assertEqual(self.entry.version, previous_version + 1)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_UPDATED)
        self.assertEqual(revision.created_by, self.admin)
        self.assertTrue(revision.origin_api)
        self.assertTrue(revision.origin_declared_agent)
        self.assertEqual(
            revision.changed_fields,
            [{'field': 'name', 'old_value': 'Spinat', 'new_value': 'Spinach'}],
        )

    def test_direct_token_relinks_to_new_species_and_updates_name(self) -> None:
        chard = CropSpecies.objects.create(name='Swiss chard')
        client = self._token_client(direct=True)
        previous_version = self.entry.version

        response = self._relink(
            client, {'crop_species': chard.id, 'base_version': previous_version},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, chard.id)
        self.assertEqual(self.entry.name, 'Swiss chard')
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_SPECIES_RELINKED)
        self.assertTrue(revision.origin_api)

    def test_direct_token_relink_requires_current_base_version_and_forbids_name_override(
        self,
    ) -> None:
        client = self._token_client(direct=True)

        missing = self._relink(client, {'crop_species': self.species.id})
        stale = self._relink(
            client, {'crop_species': self.species.id, 'base_version': self.entry.version + 1},
        )
        arbitrary_name = self._relink(
            client,
            {
                'crop_species': self.species.id,
                'base_version': self.entry.version,
                'name': 'Arbitrary Override',
            },
        )

        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'base_version_required')
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(stale.data['code'], 'stale_public_crop_version')
        self.assertEqual(arbitrary_name.status_code, status.HTTP_400_BAD_REQUEST)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.name, 'Spinat')

    def test_ordinary_read_and_demoted_tokens_cannot_relink_or_repair_names(self) -> None:
        ordinary = self._token_client(direct=False)
        read_only = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        for client in (ordinary, read_only):
            response = self._relink(
                client, {'crop_species': self.species.id, 'base_version': self.entry.version},
            )
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

        direct = self._token_client(direct=True)
        self.admin.is_superuser = False
        self.admin.save(update_fields=['is_superuser'])
        demoted = self._relink(
            direct, {'crop_species': self.species.id, 'base_version': self.entry.version},
        )
        self.assertEqual(demoted.status_code, status.HTTP_403_FORBIDDEN)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.name, 'Spinat')


class OrdinaryTokenLibraryTestCase(LibraryAdminTokenTestCase):
    """The published library as an ordinary token or MCP connection sees it (#2693)."""

    def setUp(self) -> None:
        super().setUp()
        cache.clear()
        self.foreign_project = Project.objects.create(name='Publisher', slug='publisher')
        self.source_crop = Crop.objects.create(project=self.foreign_project, name='Private source')
        self.entry.source_project = self.foreign_project
        self.entry.source_project_crop = self.source_crop
        self.entry.save(update_fields=['source_project', 'source_project_crop'])
        self.draft = PublicCrop.objects.create(
            name='Draft entry', status=PublicCrop.STATUS_DRAFT, created_by=self.author,
        )
        self.removed = PublicCrop.objects.create(
            name='Removed entry', status=PublicCrop.STATUS_REMOVED, created_by=self.author,
        )
        self.withdrawn = PublicCrop.objects.create(
            name='Withdrawn entry', status=PublicCrop.STATUS_WITHDRAWN, created_by=self.author,
        )

    def _session(self, user: User) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        return client

    def _ids(self, response) -> set[int]:
        return {row['id'] for row in response.data['results']}


class OrdinaryTokenLibraryReadTests(OrdinaryTokenLibraryTestCase):
    def test_every_scope_lists_and_retrieves_published_entries(self) -> None:
        for scope in (
            ProjectApiToken.SCOPE_READ, ProjectApiToken.SCOPE_WRITE, ProjectApiToken.SCOPE_DELETE,
        ):
            with self.subTest(scope=scope):
                client = self._token_client(direct=False, scope=scope)

                listing = client.get(PUBLIC_CROPS)
                detail = client.get(f'{PUBLIC_CROPS}{self.entry.id}/')

                self.assertEqual(listing.status_code, status.HTTP_200_OK)
                self.assertEqual(self._ids(listing), {self.entry.id})
                self.assertEqual(detail.status_code, status.HTTP_200_OK)
                self.assertEqual(detail.data['id'], self.entry.id)
                self.assertEqual(detail.data['version'], self.entry.version)

    def test_search_filters_the_library(self) -> None:
        other = PublicCrop.objects.create(
            name='Carrot', status=PublicCrop.STATUS_PUBLISHED, created_by=self.author,
        )
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        everything = client.get(PUBLIC_CROPS)
        by_query = client.get(PUBLIC_CROPS, {'q': 'Spinat'})
        by_name = client.get(PUBLIC_CROPS, {'name': 'Carrot'})
        by_species = client.get(PUBLIC_CROPS, {'crop_species': self.species.id})
        ignored = client.get(PUBLIC_CROPS, {'search': 'Carrot'})

        self.assertEqual(self._ids(everything), {self.entry.id, other.id})
        self.assertEqual(self._ids(by_query), {self.entry.id})
        self.assertEqual(self._ids(by_name), {other.id})
        self.assertEqual(self._ids(by_species), {self.entry.id})
        self.assertEqual(self._ids(ignored), {self.entry.id, other.id})

    def test_unpublished_entries_are_never_visible(self) -> None:
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        for entry in (self.draft, self.removed, self.withdrawn):
            with self.subTest(status=entry.status):
                self.assertNotIn(entry.id, self._ids(client.get(PUBLIC_CROPS)))
                detail = client.get(f'{PUBLIC_CROPS}{entry.id}/')
                self.assertEqual(detail.status_code, status.HTTP_404_NOT_FOUND)

    def test_a_moderator_owned_token_does_not_widen_the_view(self) -> None:
        self.assertTrue(self.admin.is_superuser)
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        listing = client.get(PUBLIC_CROPS, {'status': 'removed'})
        detail = client.get(f'{PUBLIC_CROPS}{self.removed.id}/')

        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        self.assertEqual(self._ids(listing), {self.entry.id})
        self.assertEqual(detail.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', detail.data)
        self.assertNotIn('public_crop_id', detail.data)

    def test_the_browser_session_and_direct_edit_tokens_keep_the_moderator_view(self) -> None:
        session = self._session(self.admin)
        direct = self._token_client(direct=True)

        for client in (session, direct):
            self.assertEqual(
                self._ids(client.get(PUBLIC_CROPS, {'status': 'removed'})), {self.removed.id},
            )
        browser_detail = session.get(f'{PUBLIC_CROPS}{self.removed.id}/')
        self.assertEqual(browser_detail.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(browser_detail.data['code'], 'public_crop_removed')

    def test_the_publishers_project_ids_are_hidden_from_tokens_only(self) -> None:
        token = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)
        direct = self._token_client(direct=True)
        session = self._session(self.admin)

        for client in (token,):
            for response in (
                client.get(f'{PUBLIC_CROPS}{self.entry.id}/'),
                client.get(PUBLIC_CROPS).data['results'][0],
            ):
                row = getattr(response, 'data', response)
                self.assertIsNone(row['source_project'])
                self.assertIsNone(row['source_project_crop'])
        for client in (direct, session):
            row = client.get(f'{PUBLIC_CROPS}{self.entry.id}/').data
            self.assertEqual(row['source_project'], self.foreign_project.id)
            self.assertEqual(row['source_project_crop'], self.source_crop.id)

    def test_responses_carry_no_account_identity(self) -> None:
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        body = client.get(f'{PUBLIC_CROPS}{self.entry.id}/').content.decode()

        for private in (self.author.email, self.author.username, self.admin.email):
            self.assertNotIn(private, body)

    def test_reads_draw_on_the_token_read_budget(self) -> None:
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)
        rates = {'api_token_read': '1/hour'}

        with (
            patch.object(ApiTokenReadRateThrottle, 'THROTTLE_RATES', rates),
            patch.object(PublicCropViewSet, 'throttle_classes', [ApiTokenReadRateThrottle]),
        ):
            first = client.get(PUBLIC_CROPS)
            second = client.get(PUBLIC_CROPS)

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)


class OrdinaryTokenLibrarySurfaceTests(OrdinaryTokenLibraryTestCase):
    def test_every_other_library_action_stays_refused(self) -> None:
        entry_url = f'{PUBLIC_CROPS}{self.entry.id}/'
        requests = (
            ('get', f'{entry_url}versions/', None),
            ('post', f'{entry_url}relink-species/', {'crop_species': self.species.id}),
            ('post', f'{entry_url}revert/', {'version': 1}),
            ('post', f'{entry_url}remove/', {'reason': 'x'}),
            ('post', f'{entry_url}restore/', {}),
            ('post', f'{entry_url}hard-delete/', {}),
            ('delete', entry_url, None),
            ('get', f'{entry_url}translations/', None),
            ('put', f'{entry_url}translations/', {}),
            ('get', f'{entry_url}trade-names/', None),
            ('post', f'{entry_url}reports/', {}),
            ('post', f'{entry_url}discussion-topics/', {}),
            ('get', f'{entry_url}change-proposals/', None),
            ('post', f'{entry_url}change-proposals/', {}),
            ('post', f'{entry_url}import-selection/', {}),
            ('post', f'{PUBLIC_CROPS}import-batch/', {}),
            ('get', f'{PUBLIC_CROPS}match/', None),
            ('get', f'{PUBLIC_CROPS}reports/', None),
            ('get', f'{PUBLIC_CROPS}pending-change-proposals/', None),
        )
        for scope in (
            ProjectApiToken.SCOPE_READ, ProjectApiToken.SCOPE_WRITE, ProjectApiToken.SCOPE_DELETE,
        ):
            client = self._token_client(direct=False, scope=scope)
            for method, url, data in requests:
                with self.subTest(scope=scope, method=method, url=url):
                    response = getattr(client, method)(url, data, format='json')
                    self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(self.entry.version, 1)

    def test_direct_edit_tokens_keep_their_abilities(self) -> None:
        client = self._token_client(direct=True)

        listing = client.get(PUBLIC_CROPS)
        versions = client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')
        relink = client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/relink-species/',
            {'crop_species': self.species.id, 'base_version': self.entry.version},
            format='json',
        )

        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        self.assertEqual(versions.status_code, status.HTTP_200_OK)
        self.assertNotEqual(relink.status_code, status.HTTP_403_FORBIDDEN)

    def test_browser_session_behavior_is_unchanged(self) -> None:
        session = self._session(self.admin)

        listing = session.get(PUBLIC_CROPS)
        preview = session.get(f'{PUBLIC_CROPS}{self.entry.id}/import-preview/')
        versions = session.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')

        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        self.assertEqual(self._ids(listing), {self.entry.id})
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(versions.status_code, status.HTTP_200_OK)


class OrdinaryTokenLibraryImportTests(OrdinaryTokenLibraryTestCase):
    def _import(self, client: APIClient, data: dict | None = None, **extra):
        return client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/import/', data or {}, format='json', **extra,
        )

    def test_a_write_token_imports_a_linked_crop_and_records_history(self) -> None:
        client = self._token_client(direct=False)

        response = self._import(client, {'expected_project_id': self.project.id})

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['operation'], 'created')
        crop = Crop.objects.get(pk=response.data['crop']['id'])
        self.assertEqual(crop.project, self.project)
        self.assertEqual(crop.source_public_crop, self.entry)
        self.assertTrue(
            EntityRevision.objects.filter(
                project=self.project, entity_type='crop', object_id=crop.pk,
                action=EntityRevision.ACTION_CREATED,
            ).exists(),
        )

    def test_a_delete_token_may_import_too(self) -> None:
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_DELETE)

        self.assertEqual(self._import(client).status_code, status.HTTP_201_CREATED)

    def test_a_read_token_is_refused_the_import_but_may_preview_it(self) -> None:
        client = self._token_client(direct=False, scope=ProjectApiToken.SCOPE_READ)

        refused = self._import(client)
        preview = client.get(f'{PUBLIC_CROPS}{self.entry.id}/import-preview/')

        self.assertEqual(refused.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(Crop.objects.filter(project=self.project).exists())
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(preview.data['candidates'], [])

    def test_unpublished_entries_cannot_be_imported(self) -> None:
        client = self._token_client(direct=False)

        for entry in (self.draft, self.removed, self.withdrawn):
            with self.subTest(status=entry.status):
                response = client.post(f'{PUBLIC_CROPS}{entry.id}/import/', {}, format='json')
                self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(Crop.objects.filter(project=self.project).exists())

    def test_a_linked_crop_without_local_changes_is_reported_unchanged(self) -> None:
        client = self._token_client(direct=False)
        first = self._import(client)

        second = self._import(client)

        self.assertEqual(second.status_code, status.HTTP_200_OK, second.data)
        self.assertEqual(second.data['operation'], 'unchanged')
        self.assertEqual(second.data['crop']['id'], first.data['crop']['id'])
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 1)

    def test_a_linked_crop_with_local_changes_is_never_overwritten_silently(self) -> None:
        client = self._token_client(direct=False)
        crop = Crop.objects.get(pk=self._import(client).data['crop']['id'])
        Crop.objects.filter(pk=crop.pk).update(notes='Local notes', is_modified_from_source=True)
        PublicCrop.objects.filter(pk=self.entry.pk).update(
            version=self.entry.version + 1, notes='Newer library notes',
        )

        response = self._import(client)

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'import_requires_confirmation')
        self.assertEqual(response.data['existing_crop_id'], crop.pk)
        crop.refresh_from_db()
        self.assertEqual(crop.notes, 'Local notes')
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 1)

    def test_an_unlinked_crop_with_the_same_name_is_reported_not_replaced(self) -> None:
        own = Crop.objects.create(
            project=self.project, name='Spinat', notes='Own notes', growth_duration_days=11,
        )
        client = self._token_client(direct=False)

        response = self._import(client)
        preview = client.get(f'{PUBLIC_CROPS}{self.entry.id}/import-preview/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'existing_crop_requires_link')
        self.assertEqual([row['id'] for row in preview.data['candidates']], [own.pk])
        own.refresh_from_db()
        self.assertEqual((own.notes, own.growth_duration_days), ('Own notes', 11))
        self.assertIsNone(own.source_public_crop_id)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 1)

    def test_an_import_aimed_at_another_project_is_refused(self) -> None:
        other = Project.objects.create(name='Other farm', slug='other-farm')
        ProjectMembership.objects.create(user=self.admin, project=other, role='admin')
        client = self._token_client(direct=False)

        by_header = self._import(client, HTTP_X_PROJECT_ID=str(other.id))
        by_expectation = self._import(client, {'expected_project_id': other.id})

        self.assertEqual(by_header.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(by_expectation.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(by_expectation.data['code'], 'public_crop_import_project_changed')
        self.assertFalse(Crop.objects.filter(project__in=[self.project, other]).exists())

    def test_a_token_cannot_import_into_a_project_its_owner_left(self) -> None:
        client = self._token_client(direct=False)
        ProjectMembership.objects.filter(user=self.admin, project=self.project).delete()

        response = self._import(client)

        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertFalse(Crop.objects.filter(project=self.project).exists())

    def test_imports_draw_on_the_owners_write_budget(self) -> None:
        client = self._token_client(direct=False)
        rates = {'user_write': '1/hour'}

        with (
            patch.object(UserWriteRateThrottle, 'THROTTLE_RATES', rates),
            patch.object(PublicCropViewSet, 'throttle_classes', [UserWriteRateThrottle]),
        ):
            first = self._import(client)
            second = self._import(client, {'mode': 'new'})

        self.assertEqual(first.status_code, status.HTTP_201_CREATED)
        self.assertEqual(second.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(Crop.objects.filter(project=self.project).count(), 1)
