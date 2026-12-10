"""Canonical species-derived public crop names and admin API repair (#2404)."""

from __future__ import annotations

from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.trust import grant_established_trust
from crops.models import CropLibraryApiToken, CropSpecies, CropSpeciesTranslation
from crops.permissions import grant_public_library_moderator_access
from farm.agent_api.permissions import DECLARED_AGENT_CLIENT_TYPE
from farm.models import (
    Crop,
    EntityRevision,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services.public_crops import (
    ensure_public_crop_revision,
    has_pending_public_crop_update,
    is_project_crop_up_to_date,
)
from farm.tests.api_base import User

PUBLIC_CROPS = '/openfarmplanner/api/public-crops/'
CROP_SPECIES = '/openfarmplanner/api/crop-species/'


class PublicCropSpeciesNameBase(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower', email='grower@example.com', password='pw', is_active=True,
        )
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)

        self.moderator = User.objects.create_user(
            username='mod', email='mod@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        grant_established_trust(self.moderator)

        self.admin = User.objects.create_user(
            username='admin', email='admin@example.com', password='pw',
            is_active=True, is_staff=True, is_superuser=True,
        )
        grant_established_trust(self.admin)

        self.project = Project.objects.create(
            name='Research Farm', slug='research-farm', region='switzerland',
        )
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        ProjectMembership.objects.create(user=self.admin, project=self.project, role='admin')

        self.beetroot, _ = CropSpecies.objects.get_or_create(
            name_normalized='rote rübe',
            defaults={'name': 'Rote Rübe', 'status': CropSpecies.STATUS_PUBLISHED},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.beetroot,
            language_code='de',
            defaults={
                'common_name': 'Rote Rübe',
                'synonyms': ['Rote Bete', 'Randen'],
                'regional_names': {'switzerland': 'Rande'},
            },
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.beetroot,
            language_code='en',
            defaults={'common_name': 'Beetroot', 'synonyms': ['Red Beet']},
        )

        self.celery, _ = CropSpecies.objects.get_or_create(
            name_normalized='stangensellerie',
            defaults={'name': 'Stangensellerie', 'status': CropSpecies.STATUS_PUBLISHED},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.celery,
            language_code='de',
            defaults={
                'common_name': 'Stangensellerie',
                'synonyms': ['Staudensellerie', 'Bleichsellerie'],
            },
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.celery,
            language_code='en',
            defaults={'common_name': 'Celery'},
        )

    def _auth_client(self, user: User) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        return client


class CanonicalPublishNameTests(PublicCropSpeciesNameBase):
    def test_publishing_variety_and_general_with_synonym_name_uses_canonical_species_name(
        self,
    ) -> None:
        general = Crop.objects.create(
            project=self.project,
            name='Rote Bete',
            variety='',
            growth_duration_days=80,
            harvest_duration_days=30,
        )
        variety = Crop.objects.create(
            project=self.project,
            name='Rote Bete',
            variety='Chioggia',
            growth_duration_days=75,
            harvest_duration_days=25,
        )
        client = self._auth_client(self.user)

        response = client.post(
            f'/api/crops/{variety.id}/publish-public/',
            {'crop_species_id': self.beetroot.id, 'original_language_code': 'de'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        general_entry = PublicCrop.objects.get(crop_species=self.beetroot, variety='')
        variety_entry = PublicCrop.objects.get(crop_species=self.beetroot, variety='Chioggia')
        # Canonical German species name — never the private synonym or Swiss regional override.
        self.assertEqual(general_entry.name, 'Rote Rübe')
        self.assertEqual(general_entry.name_normalized, 'rote rübe')
        self.assertEqual(variety_entry.name, 'Rote Rübe')
        self.assertEqual(variety_entry.name_normalized, 'rote rübe')
        # Private project crops keep their own names untouched and are not marked modified.
        general.refresh_from_db()
        variety.refresh_from_db()
        self.assertEqual(general.name, 'Rote Bete')
        self.assertEqual(variety.name, 'Rote Bete')
        self.assertFalse(general.is_modified_from_source)
        self.assertFalse(variety.is_modified_from_source)

        # Swiss project still sees the regional display name and synonym search still finds it.
        listed = client.get(PUBLIC_CROPS, {'q': 'Rote Bete', 'language': 'de'})
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        rows = {row['id']: row for row in listed.data['results']}
        self.assertIn(general_entry.id, rows)
        self.assertIn(variety_entry.id, rows)
        self.assertEqual(rows[variety_entry.id]['name'], 'Rote Rübe')
        self.assertEqual(rows[variety_entry.id]['display_name'], 'Rande')

    def test_publishing_in_english_uses_canonical_english_species_name(self) -> None:
        crop = Crop.objects.create(
            project=self.project,
            name='Red Beet',
            variety='Golden Eye',
            growth_duration_days=70,
            harvest_duration_days=20,
        )
        client = self._auth_client(self.user)

        response = client.post(
            f'/api/crops/{crop.id}/publish-public/',
            {'crop_species_id': self.beetroot.id, 'original_language_code': 'en'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        variety_entry = PublicCrop.objects.get(crop_species=self.beetroot, variety='Golden Eye')
        general_entry = PublicCrop.objects.get(crop_species=self.beetroot, variety='')
        self.assertEqual(variety_entry.name, 'Beetroot')
        self.assertEqual(general_entry.name, 'Beetroot')
        crop.refresh_from_db()
        self.assertEqual(crop.name, 'Red Beet')

    def test_queued_new_publish_proposal_uses_canonical_name_and_updates_on_approval(
        self,
    ) -> None:
        new_user = User.objects.create_user(
            username='new-grower', email='new-grower@example.com', password='pw', is_active=True,
        )
        record_acceptance(new_user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        ProjectMembership.objects.create(user=new_user, project=self.project, role='admin')
        crop = Crop.objects.create(
            project=self.project,
            name='Staudensellerie',
            variety='Tango',
            growth_duration_days=90,
            harvest_duration_days=30,
        )
        new_client = self._auth_client(new_user)

        queued = new_client.post(
            f'/api/crops/{crop.id}/publish-public/',
            {'crop_species_id': self.celery.id, 'original_language_code': 'de'},
            format='json',
        )

        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        proposal = PublicCropChangeProposal.objects.get(pk=queued.data['change_proposal']['id'])
        draft = proposal.public_crop
        self.assertEqual(draft.name, 'Stangensellerie')
        self.assertIn('Stangensellerie', proposal.summary)

        # Rename the species before approval; draft and final published entry follow.
        mod_client = self._auth_client(self.moderator)
        renamed = mod_client.patch(
            f'{CROP_SPECIES}{self.celery.id}/',
            {'translations': [{'language_code': 'de', 'common_name': 'Bleichsellerie'}]},
            format='json',
        )
        self.assertEqual(renamed.status_code, status.HTTP_200_OK, renamed.data)
        draft.refresh_from_db()
        self.assertEqual(draft.name, 'Bleichsellerie')

        approved = mod_client.post(
            f'{PUBLIC_CROPS}{draft.id}/change-proposals/{proposal.id}/approve/',
            {
                'expected_version': draft.version,
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
            },
            format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(draft.name, 'Bleichsellerie')


class SpeciesRenamePropagationTests(PublicCropSpeciesNameBase):
    def setUp(self) -> None:
        super().setUp()
        self.general = PublicCrop.objects.create(
            name='Rote Rübe',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.beetroot,
            original_language_code='de',
            created_by=self.user,
            version=1,
            growth_duration_days=80,
            harvest_duration_days=30,
        )
        self.variety_de = PublicCrop.objects.create(
            name='Rote Rübe',
            variety='Chioggia',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.beetroot,
            original_language_code='de',
            created_by=self.user,
            version=1,
            growth_duration_days=75,
            harvest_duration_days=25,
        )
        self.variety_en = PublicCrop.objects.create(
            name='Beetroot',
            variety='Detroit',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.beetroot,
            original_language_code='en',
            created_by=self.user,
            version=1,
            growth_duration_days=75,
            harvest_duration_days=25,
        )
        self.withdrawn = PublicCrop.objects.create(
            name='Rote Rübe',
            variety='WithdrawnOne',
            status=PublicCrop.STATUS_WITHDRAWN,
            crop_species=self.beetroot,
            original_language_code='de',
            created_by=self.user,
            version=1,
        )
        self.removed = PublicCrop.objects.create(
            name='Rote Rübe',
            variety='RemovedOne',
            status=PublicCrop.STATUS_REMOVED,
            crop_species=self.beetroot,
            original_language_code='de',
            created_by=self.user,
            version=1,
        )
        for entry in (self.general, self.variety_de, self.variety_en):
            ensure_public_crop_revision(entry)

    def test_species_rename_propagates_across_general_and_varieties_by_language(self) -> None:
        linked_old_name = Crop.objects.create(
            project=self.project,
            name='Rote Rübe',
            variety='Chioggia',
            crop_species=self.beetroot,
            source_public_crop=self.variety_de,
            source_public_version=self.variety_de.version,
            growth_duration_days=75,
            harvest_duration_days=25,
        )
        linked_already_new = Crop.objects.create(
            project=self.project,
            name='Rote Bete',
            variety='',
            crop_species=self.beetroot,
            source_public_crop=self.general,
            source_public_version=self.general.version,
            growth_duration_days=80,
            harvest_duration_days=30,
        )
        token, raw = CropLibraryApiToken.create_token(
            user=self.admin, name='Taxonomy sync', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(
            HTTP_AUTHORIZATION=f'Bearer {raw}',
            HTTP_X_CLIENT_DECLARED_TYPE=DECLARED_AGENT_CLIENT_TYPE,
        )

        response = token_client.patch(
            f'{CROP_SPECIES}{self.beetroot.id}/',
            {
                'name': 'Rote Bete',
                'translations': [{
                    'language_code': 'de',
                    'common_name': 'Rote Bete',
                    'synonyms': ['Rote Rübe'],
                    'regional_names': {'austria': 'Rote Rübe', 'switzerland': 'Rande'},
                }],
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.variety_de.refresh_from_db()
        self.variety_en.refresh_from_db()
        self.withdrawn.refresh_from_db()
        self.removed.refresh_from_db()

        self.assertEqual((self.general.name, self.general.version), ('Rote Bete', 2))
        self.assertEqual((self.variety_de.name, self.variety_de.version), ('Rote Bete', 2))
        # English entry is untouched because only the German translation changed.
        self.assertEqual((self.variety_en.name, self.variety_en.version), ('Beetroot', 1))
        # Historical withdrawn/removed entries stay untouched until restored/republished.
        self.assertEqual((self.withdrawn.name, self.withdrawn.version), ('Rote Rübe', 1))
        self.assertEqual((self.removed.name, self.removed.version), ('Rote Rübe', 1))

        revision = self.variety_de.revisions.get(version=2)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_UPDATED)
        self.assertTrue(revision.origin_api)
        self.assertTrue(revision.origin_declared_agent)
        self.assertEqual(
            revision.changed_fields,
            [{'field': 'name', 'old_value': 'Rote Rübe', 'new_value': 'Rote Bete'}],
        )

        # Private crops are never silently overwritten; normal update offers apply.
        linked_old_name.refresh_from_db()
        linked_already_new.refresh_from_db()
        self.assertEqual(linked_old_name.name, 'Rote Rübe')
        self.assertTrue(has_pending_public_crop_update(linked_old_name))
        self.assertFalse(has_pending_public_crop_update(linked_already_new))
        self.assertTrue(is_project_crop_up_to_date(linked_already_new, self.general))

        # Restoring a removed entry re-syncs its stale name before returning to published.
        mod_client = self._auth_client(self.moderator)
        restored = mod_client.post(f'{PUBLIC_CROPS}{self.removed.id}/restore/', {}, format='json')
        self.assertEqual(restored.status_code, status.HTTP_200_OK, restored.data)
        self.removed.refresh_from_db()
        self.assertEqual(self.removed.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(self.removed.name, 'Rote Bete')
        self.assertEqual(self.removed.version, 2)

        # Regional display names and synonym search continue to work.
        search = self._auth_client(self.user).get(
            PUBLIC_CROPS, {'q': 'Rote Rübe', 'language': 'de'},
        )
        ids = {row['id']: row for row in search.data['results']}
        self.assertIn(self.variety_de.id, ids)
        self.assertEqual(ids[self.variety_de.id]['display_name'], 'Rande')

    def test_updating_synonyms_or_regional_names_only_does_not_bump_entry_versions(self) -> None:
        mod_client = self._auth_client(self.moderator)

        response = mod_client.patch(
            f'{CROP_SPECIES}{self.beetroot.id}/',
            {
                'translations': [{
                    'language_code': 'de',
                    'common_name': 'Rote Rübe',
                    'synonyms': ['Rote Bete', 'Rahne'],
                    'regional_names': {'switzerland': 'Rande'},
                }],
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.variety_de.refresh_from_db()
        self.assertEqual(self.general.version, 1)
        self.assertEqual(self.variety_de.version, 1)


class SpeciesApprovalAndRelinkNameTests(PublicCropSpeciesNameBase):
    def test_approving_proposed_species_updates_entries_published_under_it(self) -> None:
        proposed = CropSpecies.objects.create(
            name='Testwurzel',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )
        entry = PublicCrop.objects.create(
            name='Testwurzel',
            variety='Vertus',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=proposed,
            original_language_code='de',
            created_by=self.user,
            version=1,
        )
        ensure_public_crop_revision(entry)

        mod_client = self._auth_client(self.moderator)
        response = mod_client.post(
            f'{CROP_SPECIES}{proposed.id}/approve/',
            {
                'translations': [
                    {'language_code': 'de', 'common_name': 'Kugelwurzel'},
                    {'language_code': 'en', 'common_name': 'Globe root'},
                    {'language_code': 'fr', 'common_name': 'Racine ronde'},
                    {'language_code': 'es', 'common_name': 'Raíz redonda'},
                ],
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.name, 'Kugelwurzel')
        self.assertEqual(entry.name_normalized, 'kugelwurzel')
        self.assertEqual(entry.version, 2)

    def test_relinking_same_species_repairs_stale_name_without_touching_private_crop(
        self,
    ) -> None:
        private_crop = Crop.objects.create(
            project=self.project,
            name='Rote Bete',
            variety='Alvro Mono',
            crop_species=self.beetroot,
        )
        stale = PublicCrop.objects.create(
            name='Rote Bete',
            variety='Alvro Mono',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.beetroot,
            original_language_code='de',
            created_by=self.user,
            source_project_crop=private_crop,
            source_project=self.project,
            version=1,
        )
        ensure_public_crop_revision(stale)
        project_revisions_before = EntityRevision.objects.filter(project=self.project).count()
        mod_client = self._auth_client(self.moderator)

        # Arbitrary independent name override is rejected.
        rejected = mod_client.post(
            f'{PUBLIC_CROPS}{stale.id}/relink-species/',
            {'crop_species': self.beetroot.id, 'name': 'Custom Name'},
            format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)

        # Sending the already-correct species repairs the stale stored name.
        repaired = mod_client.post(
            f'{PUBLIC_CROPS}{stale.id}/relink-species/',
            {
                'crop_species': self.beetroot.id,
                'base_version': 1,
                'note': 'Align stale synonym name with canonical species',
            },
            format='json',
        )
        self.assertEqual(repaired.status_code, status.HTTP_200_OK, repaired.data)
        self.assertEqual(repaired.data['relink_status'], 'relinked')
        stale.refresh_from_db()
        self.assertEqual(stale.name, 'Rote Rübe')
        self.assertEqual(stale.name_normalized, 'rote rübe')
        self.assertEqual(stale.version, 2)
        revision = stale.revisions.get(version=2)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_UPDATED)
        self.assertEqual(
            revision.changed_fields,
            [{'field': 'name', 'old_value': 'Rote Bete', 'new_value': 'Rote Rübe'}],
        )
        # Private crop and its history are untouched.
        private_crop.refresh_from_db()
        self.assertEqual(private_crop.name, 'Rote Bete')
        self.assertEqual(
            EntityRevision.objects.filter(project=self.project).count(),
            project_revisions_before,
        )

        # Calling again now that name matches is rejected as unchanged.
        repeat = mod_client.post(
            f'{PUBLIC_CROPS}{stale.id}/relink-species/',
            {'crop_species': self.beetroot.id, 'base_version': 2},
            format='json',
        )
        self.assertEqual(repeat.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(repeat.data['code'], 'crop_species_unchanged')
