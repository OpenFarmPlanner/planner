"""Tests for crop notes language tracking across import, sync, publish,
moderation, and restore (#3069)."""

from __future__ import annotations

from django.contrib.auth import get_user_model
from rest_framework import status

from accounts.consent import CURRENT_VERSIONS
from accounts.models import AccountTrustProfile, DocumentConsent
from crops.models import CropSpecies, CropSpeciesTranslation
from farm.models import (
    Crop,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropTranslation,
)
from farm.services.public_crop_proposals import (
    approve_change_proposal,
    reject_change_proposal,
    review_change_proposal,
)
from farm.services.public_crops import (
    restore_public_crop_version,
    sync_crop_with_public_entry,
    sync_original_language_translation,
    update_public_crop_directly,
)
from farm.tests.api_base import ProjectApiTestCase

User = get_user_model()


class CropNotesLanguageFlowTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        DocumentConsent.objects.create(
            user=self.user,
            document=DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
            version=CURRENT_VERSIONS[DocumentConsent.DOCUMENT_PUBLIC_LIBRARY],
        )
        self.moderator = User.objects.create_user(
            username='notes-mod', email='notes-mod@example.com', password='pw', is_staff=True,
        )
        self.species, _ = CropSpecies.objects.get_or_create(
            name='Tomate',
            defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.species, language_code='de', defaults={'common_name': 'Tomate'},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.species, language_code='en', defaults={'common_name': 'Tomato'},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.species, language_code='nl', defaults={'common_name': 'Tomaat'},
        )
        CropSpeciesTranslation.objects.update_or_create(
            species=self.species, language_code='fr', defaults={'common_name': 'Tomate'},
        )
        self.entry = PublicCrop.objects.create(
            name='Tomate',
            variety='Moneymaker',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            original_language_code='de',
            notes='Deutsche Beschreibung',
            growth_duration_days=75,
            version=1,
        )
        PublicCropTranslation.objects.create(
            public_crop=self.entry, language_code='de', description='Deutsche Beschreibung',
        )
        PublicCropTranslation.objects.create(
            public_crop=self.entry, language_code='nl', description='Nederlandse beschrijving',
        )

    def _grant_direct_publish(self) -> None:
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        AccountTrustProfile.objects.update_or_create(
            user=self.user,
            defaults={'trust_level': AccountTrustProfile.TRUST_ESTABLISHED},
        )

    def _import(
        self,
        entry: PublicCrop,
        language: str,
        *,
        project: Project | None = None,
    ) -> dict:
        headers = {'HTTP_ACCEPT_LANGUAGE': language}
        if project is not None:
            headers['HTTP_X_PROJECT_ID'] = str(project.id)
        response = self.client.post(
            f'/openfarmplanner/api/public-crops/{entry.id}/import/',
            {},
            format='json',
            **headers,
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return response.data['crop']

    def _sync(self, crop: Crop, entry: PublicCrop, *, language: str | None = None, **extra):
        kwargs = {'HTTP_ACCEPT_LANGUAGE': language} if language else {}
        return self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/public-sync/',
            {
                'public_crop_id': entry.id,
                'base_version': entry.version,
                'pull_fields': [],
                'push_fields': ['notes'],
                'accepted_public_library_terms': True,
                **extra,
            },
            format='json',
            **kwargs,
        )

    def _german_only_entry(self) -> PublicCrop:
        entry = PublicCrop.objects.create(
            name='Tomate',
            variety='FallbackTest',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            original_language_code='de',
            notes='Nur deutsche Beschreibung',
            growth_duration_days=80,
            version=1,
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='de', description='Nur deutsche Beschreibung',
        )
        return entry

    def test_single_import_loads_ui_language_or_resolve_translation_fallback(self) -> None:
        dutch_crop = self._import(self.entry, 'nl')
        self.assertEqual(dutch_crop['notes'], 'Nederlandse beschrijving')
        self.assertEqual(dutch_crop['notes_language_code'], 'nl')
        self.assertEqual(dutch_crop['description_language_code'], 'nl')

        # Switching UI language later never relabels stored notes.
        detail_in_de = self.client.get(
            f"/openfarmplanner/api/crops/{dutch_crop['id']}/",
            HTTP_ACCEPT_LANGUAGE='de',
        )
        self.assertEqual(detail_in_de.data['notes_language_code'], 'nl')
        self.assertEqual(detail_in_de.data['description_language_code'], 'nl')

        # French UI with no fr or en version falls back to German and labels it German.
        fr_project = Project.objects.create(name='French Farm')
        ProjectMembership.objects.create(
            project=fr_project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        french_crop = self._import(self.entry, 'fr', project=fr_project)
        self.assertEqual(french_crop['notes'], 'Deutsche Beschreibung')
        self.assertEqual(french_crop['notes_language_code'], 'de')
        self.assertEqual(french_crop['description_language_code'], 'de')

        # Adding English makes French UI prefer English (resolve_translation order).
        PublicCropTranslation.objects.create(
            public_crop=self.entry, language_code='en', description='English fallback',
        )
        other_entry = PublicCrop.objects.create(
            name='Tomate',
            variety='EnFallback',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            original_language_code='de',
            notes='Deutsche Originalnotiz',
            version=1,
        )
        PublicCropTranslation.objects.create(
            public_crop=other_entry, language_code='de', description='Deutsche Originalnotiz',
        )
        PublicCropTranslation.objects.create(
            public_crop=other_entry, language_code='en', description='English version',
        )
        french_en_fallback = self._import(other_entry, 'fr')
        self.assertEqual(french_en_fallback['notes'], 'English version')
        self.assertEqual(french_en_fallback['notes_language_code'], 'en')
        self.assertEqual(french_en_fallback['description_language_code'], 'en')

    def test_batch_import_copies_same_language_as_preview(self) -> None:
        general = PublicCrop.objects.create(
            name='Tomate',
            variety='',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            original_language_code='de',
            notes='Allgemein deutsch',
            version=1,
        )
        PublicCropTranslation.objects.create(
            public_crop=general, language_code='de', description='Allgemein deutsch',
        )
        PublicCropTranslation.objects.create(
            public_crop=general, language_code='nl', description='Algemeen Nederlands',
        )
        response = self.client.post(
            '/openfarmplanner/api/public-crops/import-batch/',
            {
                'request_id': '30690000-0000-4000-8000-000000000001',
                'expected_project_id': self.project.id,
                'groups': [
                    {
                        'parent_id': general.id,
                        'decisions': [
                            {
                                'public_crop_id': general.id,
                                'base_version': general.version,
                                'mode': 'new',
                                'link_to_library': True,
                                'pull_fields': [],
                                'pin_fields': [],
                                'push_fields': [],
                            },
                            {
                                'public_crop_id': self.entry.id,
                                'base_version': self.entry.version,
                                'mode': 'new',
                                'link_to_library': True,
                                'pull_fields': [],
                                'pin_fields': [],
                                'push_fields': [],
                            },
                        ],
                    },
                ],
            },
            format='json',
            HTTP_ACCEPT_LANGUAGE='nl',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        variety_crop = Crop.objects.get(project=self.project, source_public_crop=self.entry)
        self.assertEqual(variety_crop.notes, 'Nederlandse beschrijving')
        self.assertEqual(variety_crop.notes_language_code, 'nl')
        general_crop = Crop.objects.get(project=self.project, source_public_crop=general)
        self.assertEqual(general_crop.notes, 'Algemeen Nederlands')
        self.assertEqual(general_crop.notes_language_code, 'nl')

    def test_editing_and_sharing_loaded_dutch_version_only_updates_dutch(self) -> None:
        imported = Crop.objects.get(pk=self._import(self.entry, 'nl')['id'])
        imported.notes = 'Verbeterde Nederlandse beschrijving'
        imported.save()

        # Staff user publishes directly (no moderation queue).
        self._grant_direct_publish()
        sync_response = self._sync(imported, self.entry, language='nl')
        self.assertEqual(sync_response.status_code, status.HTTP_200_OK, sync_response.data)

        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Deutsche Beschreibung')
        self.assertEqual(
            self.entry.descriptions_by_language(),
            {'de': 'Deutsche Beschreibung', 'nl': 'Verbeterde Nederlandse beschrijving'},
        )
        imported.refresh_from_db()
        self.assertEqual(imported.notes_language_code, 'nl')
        self.assertFalse(imported.is_modified_from_source)

    def test_fallback_share_add_as_user_language_leaves_original_unchanged(self) -> None:
        entry = self._german_only_entry()
        imported = Crop.objects.get(pk=self._import(entry, 'nl')['id'])
        self.assertEqual(imported.notes_language_code, 'de')

        imported.notes = 'Mijn Nederlandse beschrijving'
        imported.save()

        preview = self.client.get(
            f'/openfarmplanner/api/crops/{imported.id}/public-sync/',
            {'public_crop_id': entry.id},
            HTTP_ACCEPT_LANGUAGE='nl',
        )
        self.assertEqual(preview.data['notes_language_code'], 'de')
        self.assertEqual(preview.data['public_original_language_code'], 'de')

        # Direct publication with the preselected option (notes_language_code='nl').
        self._grant_direct_publish()
        response = self._sync(imported, entry, language='nl', notes_language_code='nl')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Nur deutsche Beschreibung')
        self.assertEqual(
            entry.descriptions_by_language(),
            {'de': 'Nur deutsche Beschreibung', 'nl': 'Mijn Nederlandse beschrijving'},
        )
        self.assertEqual(response.data['crop']['notes_language_code'], 'nl')
        self.assertEqual(response.data['crop']['description_language_code'], 'nl')
        self.assertFalse(response.data['crop']['is_modified_from_source'])

        # No remaining change to share.
        after_preview = self.client.get(
            f'/openfarmplanner/api/crops/{imported.id}/public-sync/',
            {'public_crop_id': entry.id},
            HTTP_ACCEPT_LANGUAGE='nl',
        )
        self.assertEqual(after_preview.data['changes'], [])

        # Switching UI language to German leaves stored language & entry texts intact.
        de_detail = self.client.get(
            f'/openfarmplanner/api/crops/{imported.id}/',
            HTTP_ACCEPT_LANGUAGE='de',
        )
        self.assertEqual(de_detail.data['notes_language_code'], 'nl')
        self.assertEqual(de_detail.data['description_language_code'], 'nl')

    def test_fallback_share_improve_original_updates_german_only(self) -> None:
        entry = self._german_only_entry()
        imported = Crop.objects.get(pk=self._import(entry, 'nl')['id'])
        imported.notes = 'Verbesserte deutsche Beschreibung'
        imported.save()

        self._grant_direct_publish()
        response = self._sync(imported, entry, language='nl', notes_language_code='de')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Verbesserte deutsche Beschreibung')
        self.assertEqual(
            entry.descriptions_by_language(),
            {'de': 'Verbesserte deutsche Beschreibung'},
        )
        self.assertNotIn('nl', entry.descriptions_by_language())
        self.assertEqual(response.data['crop']['notes_language_code'], 'de')
        self.assertFalse(response.data['crop']['is_modified_from_source'])

    def test_moderated_proposal_matches_direct_publication_and_shows_language(self) -> None:
        entry = self._german_only_entry()
        imported = Crop.objects.get(pk=self._import(entry, 'nl')['id'])
        imported.notes = 'Voorgestelde Nederlandse tekst'
        imported.save()

        # Non-staff user submits a moderated proposal choosing nl.
        response = self._sync(imported, entry, language='nl', notes_language_code='nl')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')

        proposal = PublicCropChangeProposal.objects.get(pk=response.data['change_proposal']['id'])
        review = review_change_proposal(proposal)
        notes_group = next(group for group in review.groups if group.key == 'notes')
        self.assertEqual(notes_group.notes_language_code, 'nl')
        self.assertEqual(notes_group.as_dict()['notes_language_code'], 'nl')

        # An unrelated German original edit must not cause a conflict on the nl proposal.
        update_public_crop_directly(
            public_crop=entry,
            user=self.moderator,
            data={'notes': 'Aktualisierte deutsche Beschreibung'},
        )
        entry.refresh_from_db()
        proposal.refresh_from_db()
        review_after_de = review_change_proposal(proposal)
        self.assertEqual(review_after_de.status, 'approvable')

        approve_change_proposal(
            public_crop=entry,
            proposal_id=proposal.id,
            user=self.moderator,
            expected_version=entry.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            expected_proposal_revision=proposal.revision,
        )
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Aktualisierte deutsche Beschreibung')
        self.assertEqual(
            entry.descriptions_by_language(),
            {
                'de': 'Aktualisierte deutsche Beschreibung',
                'nl': 'Voorgestelde Nederlandse tekst',
            },
        )
        imported.refresh_from_db()
        self.assertEqual(imported.notes_language_code, 'nl')
        self.assertTrue(imported.is_modified_from_source)
        self.assertEqual(self._label(imported), 'nl')

        # Further unshared changes hide the label again; pinning keeps it hidden.
        imported.notes = 'Nog niet gedeeld'
        imported.save()
        self.assertIsNone(self._label(imported))
        imported.notes = 'Voorgestelde Nederlandse tekst'
        imported.library_pinned_fields = ['notes']
        imported.save()
        self.assertIsNone(self._label(imported))

    def _label(self, crop: Crop) -> str | None:
        response = self.client.get(f'/openfarmplanner/api/crops/{crop.id}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['description_language_code']

    def _proposed_notes(self, text: str) -> tuple[PublicCrop, Crop, PublicCropChangeProposal]:
        entry = self._german_only_entry()
        imported = Crop.objects.get(pk=self._import(entry, 'nl')['id'])
        imported.notes = text
        imported.save()
        self.assertIsNone(self._label(imported))
        response = self._sync(imported, entry, language='nl', notes_language_code='nl')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        proposal = PublicCropChangeProposal.objects.get(pk=response.data['change_proposal']['id'])
        return entry, imported, proposal

    def test_notes_under_review_or_rejected_show_no_language(self) -> None:
        _entry, imported, proposal = self._proposed_notes('Voorgestelde Nederlandse tekst')
        self.assertIsNone(self._label(imported))

        reject_change_proposal(
            public_crop=proposal.public_crop,
            proposal_id=proposal.id,
            user=self.moderator,
            expected_version=proposal.public_crop.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            expected_proposal_revision=proposal.revision,
        )
        self.assertIsNone(self._label(imported))

    def test_accepted_notes_without_a_known_language_show_no_label(self) -> None:
        entry, imported, proposal = self._proposed_notes('Voorgestelde Nederlandse tekst')
        approve_change_proposal(
            public_crop=entry,
            proposal_id=proposal.id,
            user=self.moderator,
            expected_version=entry.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            expected_proposal_revision=proposal.revision,
        )
        self.assertEqual(self._label(imported), 'nl')

        Crop.objects.filter(pk=imported.pk).update(notes_language_code='')
        self.assertIsNone(self._label(imported))

    def test_restore_version_restores_exact_translations_per_language(self) -> None:
        entry = self._german_only_entry()
        sync_original_language_translation(entry)
        # v2: add Dutch translation leaving German intact.
        update_public_crop_directly(
            public_crop=entry,
            user=self.moderator,
            data={'notes': 'Nederlandse versie 2'},
            notes_language_code='nl',
        )
        # v3: edit Dutch translation again.
        update_public_crop_directly(
            public_crop=entry,
            user=self.moderator,
            data={'notes': 'Nederlandse versie 3'},
            notes_language_code='nl',
        )
        # Restore v2 -> Dutch returns to v2, German stays unchanged.
        restored_v2 = restore_public_crop_version(
            public_crop=entry, user=self.moderator, version=2,
        )
        self.assertEqual(restored_v2.notes, 'Nur deutsche Beschreibung')
        self.assertEqual(
            restored_v2.descriptions_by_language(),
            {'de': 'Nur deutsche Beschreibung', 'nl': 'Nederlandse versie 2'},
        )
        # Restore v1 -> Dutch translation removed, German stays intact.
        restored_v1 = restore_public_crop_version(
            public_crop=entry, user=self.moderator, version=1,
        )
        self.assertEqual(restored_v1.notes, 'Nur deutsche Beschreibung')
        self.assertEqual(
            restored_v1.descriptions_by_language(),
            {'de': 'Nur deutsche Beschreibung'},
        )

    def test_api_omitted_language_precedence_and_invalid_code_rejection(self) -> None:
        self._grant_direct_publish()

        # 1. Invalid notes_language_code returns 400.
        imported = Crop.objects.get(pk=self._import(self.entry, 'nl')['id'])
        imported.notes = 'Nieuwe tekst'
        imported.save()
        bad = self._sync(imported, self.entry, notes_language_code='ja')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(bad.data['code'], 'invalid_notes_language_code')

        # 2. Omitted notes_language_code & no Accept-Language still uses stored crop language (nl).
        ok = self._sync(imported, self.entry)
        self.assertEqual(ok.status_code, status.HTTP_200_OK, ok.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Deutsche Beschreibung')
        self.assertEqual(self.entry.descriptions_by_language()['nl'], 'Nieuwe tekst')

        # 3. User-written notes (notes_language_code='') with Accept-Language: nl saves as nl.
        own_crop = Crop.objects.create(
            project=self.project,
            name='Tomate',
            variety='Moneymaker',
            crop_species=self.species,
            notes='Eigen Nederlandse tekst',
            source_public_crop=self.entry,
            source_public_version=self.entry.version,
        )
        own_res = self._sync(own_crop, self.entry, language='nl')
        self.assertEqual(own_res.status_code, status.HTTP_200_OK, own_res.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Deutsche Beschreibung')
        self.assertEqual(self.entry.descriptions_by_language()['nl'], 'Eigen Nederlandse tekst')
        own_crop.refresh_from_db()
        self.assertEqual(own_crop.notes_language_code, 'nl')

    def test_clearing_notes_clears_notes_language_code_and_field_is_read_only(self) -> None:
        imported = Crop.objects.get(pk=self._import(self.entry, 'nl')['id'])
        self.assertEqual(imported.notes_language_code, 'nl')

        # Client cannot overwrite notes_language_code directly via PATCH.
        patched = self.client.patch(
            f'/openfarmplanner/api/crops/{imported.id}/',
            {'notes_language_code': 'de'},
            format='json',
        )
        self.assertEqual(patched.status_code, status.HTTP_200_OK)
        imported.refresh_from_db()
        self.assertEqual(imported.notes_language_code, 'nl')

        # Clearing notes clears notes_language_code.
        cleared = self.client.patch(
            f'/openfarmplanner/api/crops/{imported.id}/',
            {'notes': ''},
            format='json',
        )
        self.assertEqual(cleared.status_code, status.HTTP_200_OK)
        imported.refresh_from_db()
        self.assertEqual(imported.notes_language_code, '')

    def test_service_level_reproduction_preserves_original_when_notes_language_known(self) -> None:
        entry = self._german_only_entry()
        imported = Crop.objects.get(pk=self._import(entry, 'nl')['id'])
        imported.notes = 'Nederlandse vervanging'
        imported.save()
        sync_crop_with_public_entry(
            crop=imported,
            public_crop=entry,
            user=self.moderator,
            pull_fields=[],
            push_fields=['notes'],
            base_version=entry.version,
            notes_language_code='nl',
        )
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Nur deutsche Beschreibung')
        self.assertEqual(entry.descriptions_by_language()['nl'], 'Nederlandse vervanging')
        imported.refresh_from_db()
        self.assertEqual(imported.notes_language_code, 'nl')
        self.assertFalse(imported.is_modified_from_source)

    def test_first_publication_uses_ui_language_as_original_language(self) -> None:
        self._grant_direct_publish()
        crop = Crop.objects.create(
            project=self.project,
            name='Tomate',
            variety='FirstPubLang',
            crop_species=self.species,
            notes='Nieuwe Nederlandse beschrijving',
            growth_duration_days=72,
        )
        response = self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'nl'},
            format='json',
            HTTP_ACCEPT_LANGUAGE='nl',
        )
        self.assertIn(
            response.status_code,
            (status.HTTP_200_OK, status.HTTP_201_CREATED),
            response.data,
        )
        entry = PublicCrop.objects.get(pk=response.data['public_crop']['id'])
        self.assertEqual(entry.original_language_code, 'nl')
        self.assertEqual(entry.notes, 'Nieuwe Nederlandse beschrijving')
        self.assertEqual(
            entry.descriptions_by_language(),
            {'nl': 'Nieuwe Nederlandse beschrijving'},
        )

    def test_republish_owned_entry_updates_crop_notes_language_only(self) -> None:
        self._grant_direct_publish()
        entry = PublicCrop.objects.create(
            name='Tomate',
            variety='OwnedRepublish',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            original_language_code='de',
            notes='Deutsche Erstfassung',
            growth_duration_days=70,
            version=1,
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='de', description='Deutsche Erstfassung',
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='nl', description='Eerste Nederlandse tekst',
        )
        crop = Crop.objects.create(
            project=self.project,
            name='Tomate',
            variety='OwnedRepublish',
            crop_species=self.species,
            notes='Tweede Nederlandse tekst',
            notes_language_code='nl',
            growth_duration_days=70,
            source_public_crop=entry,
            source_public_version=entry.version,
        )
        response = self.client.post(
            f'/openfarmplanner/api/crops/{crop.id}/publish-public/',
            {'accepted_public_library_terms': True, 'original_language_code': 'de'},
            format='json',
            HTTP_ACCEPT_LANGUAGE='de',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Deutsche Erstfassung')
        self.assertEqual(
            entry.descriptions_by_language(),
            {'de': 'Deutsche Erstfassung', 'nl': 'Tweede Nederlandse tekst'},
        )
