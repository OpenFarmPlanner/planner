"""A superuser's opt-in project token that edits the crop library directly (#1650)."""

from __future__ import annotations

from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from farm.agent_api.permissions import DECLARED_AGENT_CLIENT_TYPE
from farm.models import (
    Crop,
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
        response = self._create(self.admin, library_direct_edit=True)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['library_direct_edit'])
        token = ProjectApiToken.objects.get(pk=response.data['id'])
        self.assertEqual(token.user, self.admin)
        self.assertTrue(token.edits_library_directly())

    def test_other_accounts_and_read_tokens_cannot_opt_in(self) -> None:
        staff = User.objects.create_user(
            username='staff', email='staff@example.com', password='pw',
            is_active=True, is_staff=True,
        )
        ProjectMembership.objects.create(user=staff, project=self.project, role='admin')
        cases = [
            (staff, {'library_direct_edit': True}),
            (self.admin, {'library_direct_edit': True, 'scope': 'read'}),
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

        self.assertEqual(client.get(PUBLIC_CROPS).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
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
        self.assertFalse(PublicCropChangeProposal.objects.exists())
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

        self.assertEqual(client.get(PUBLIC_CROPS).status_code, status.HTTP_403_FORBIDDEN)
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
