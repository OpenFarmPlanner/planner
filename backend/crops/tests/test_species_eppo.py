"""Tests for optional CropSpecies EPPO codes, evidence validation, search, and export/import."""

from __future__ import annotations

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APITestCase

from crops.models import (
    CropLibraryApiToken,
    CropSpecies,
    CropSpeciesTranslation,
    PlantFamily,
    PlantFamilyTranslation,
)
from crops.permissions import grant_public_library_moderator_access
from farm.models import Crop, Project, ProjectMembership, PublicCrop

User = get_user_model()


def _species_approval_translations(de_name: str, en_name: str) -> list[dict[str, str]]:
    return [
        {'language_code': 'de', 'common_name': de_name},
        {'language_code': 'en', 'common_name': en_name},
        {'language_code': 'fr', 'common_name': f'{en_name} FR'},
        {'language_code': 'es', 'common_name': f'{en_name} ES'},
    ]


class CropSpeciesEppoModelTest(TestCase):
    def test_eppo_code_normalizes_uppercase_and_allows_non_unique_values(self) -> None:
        slicing = CropSpecies.objects.create(
            name='Slicing cucumber test',
            scientific_name='Cucumis sativus',
            eppo_code=' cumsa ',
            eppo_source_url='https://gd.eppo.int/taxon/CUMSA',
        )
        pickling = CropSpecies.objects.create(
            name='Pickling cucumber test',
            scientific_name='Cucumis sativus',
            eppo_code='CUMSA',
            eppo_source_url='https://gd.eppo.int/taxon/CUMSA',
        )
        slicing.full_clean()
        pickling.full_clean()
        self.assertEqual(slicing.eppo_code, 'CUMSA')
        self.assertEqual(pickling.eppo_code, 'CUMSA')
        self.assertNotIn('CUMSA', slicing.search_names())

    def test_model_clean_rejects_missing_or_mismatched_source_url(self) -> None:
        species = CropSpecies(name='Missing source test', eppo_code='CUMSA', eppo_source_url='')
        with self.assertRaises(DjangoValidationError) as ctx:
            species.clean()
        self.assertIn('eppo_source_url', ctx.exception.message_dict)

        mismatched = CropSpecies(
            name='Mismatched source test',
            eppo_code='CUMSA',
            eppo_source_url='https://gd.eppo.int/taxon/SOLLC',
        )
        with self.assertRaises(DjangoValidationError) as ctx:
            mismatched.clean()
        self.assertIn('eppo_source_url', ctx.exception.message_dict)


class CropSpeciesEppoApiTest(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='eppo-regular-user',
            email='eppo-regular@example.com',
            password='testpass',
            is_active=True,
        )
        self.moderator = User.objects.create_user(
            username='eppo-moderator',
            email='eppo-moderator@example.com',
            password='testpass',
            is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)

        self.project = Project.objects.create(name='EPPO Farm', slug='eppo-farm')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')

        self.slicing = CropSpecies.objects.create(
            name='Slicing cucumber EPPO',
            scientific_name='Cucumis sativus',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=self.slicing, language_code='de', common_name='Schlangengurke Test',
        )
        CropSpeciesTranslation.objects.create(
            species=self.slicing, language_code='en', common_name='Slicing cucumber EPPO',
        )
        self.pickling = CropSpecies.objects.create(
            name='Pickling cucumber EPPO',
            scientific_name='Cucumis sativus',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=self.pickling, language_code='de', common_name='Einlegegurke Test',
        )
        CropSpeciesTranslation.objects.create(
            species=self.pickling, language_code='en', common_name='Pickling cucumber EPPO',
        )

    def test_regular_user_cannot_set_or_edit_eppo_code(self) -> None:
        self.client.force_authenticate(user=self.user)

        create_response = self.client.post(
            '/openfarmplanner/api/crop-species/',
            {
                'name': 'User proposed EPPO crop',
                'eppo_code': 'CUMSA',
                'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA',
            },
            format='json',
        )
        self.assertEqual(create_response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(create_response.data['code'], 'moderator_required')

        patch_response = self.client.patch(
            f'/openfarmplanner/api/crop-species/{self.slicing.id}/',
            {
                'eppo_code': 'CUMSA',
                'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA',
            },
            format='json',
        )
        self.assertEqual(patch_response.status_code, status.HTTP_403_FORBIDDEN)

        # Regular user proposal without EPPO fields still succeeds.
        plain_proposal = self.client.post(
            '/openfarmplanner/api/crop-species/',
            {'name': 'User plain proposal'},
            format='json',
        )
        self.assertEqual(plain_proposal.status_code, status.HTTP_201_CREATED)
        self.assertEqual(plain_proposal.data['eppo_code'], '')
        self.assertEqual(plain_proposal.data['eppo_source_url'], '')

    def test_moderator_and_token_can_set_share_validate_and_clear_eppo_code(self) -> None:
        self.client.force_authenticate(user=self.moderator)

        # Reject bad format, missing/mismatched URL, non-HTTPS, credentials, and orphan URL.
        invalid_payloads = [
            {'eppo_code': 'ABC', 'eppo_source_url': 'https://gd.eppo.int/taxon/ABC'},
            {'eppo_code': 'CUMSA'},
            {'eppo_code': 'CUMSA', 'eppo_source_url': 'https://gd.eppo.int/taxon/SOLLC'},
            {'eppo_code': 'CUMSA', 'eppo_source_url': 'http://gd.eppo.int/taxon/CUMSA'},
            {'eppo_code': 'CUMSA', 'eppo_source_url': 'https://evil.example/taxon/CUMSA'},
            {'eppo_code': 'CUMSA', 'eppo_source_url': 'https://user:pass@gd.eppo.int/taxon/CUMSA'},
            {'eppo_code': 'CUMSA', 'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA?x=1'},
            {'eppo_code': '', 'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA'},
        ]
        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                response = self.client.patch(
                    f'/openfarmplanner/api/crop-species/{self.slicing.id}/',
                    payload,
                    format='json',
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid 5-char lowercase input normalizes to uppercase.
        ok_first = self.client.patch(
            f'/openfarmplanner/api/crop-species/{self.slicing.id}/',
            {
                'eppo_code': 'cumsa',
                'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA',
            },
            format='json',
        )
        self.assertEqual(ok_first.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_first.data['eppo_code'], 'CUMSA')
        self.assertEqual(ok_first.data['eppo_source_url'], 'https://gd.eppo.int/taxon/CUMSA')

        # Second species may share the exact same EPPO code via CropLibraryApiToken (write scope).
        _token_row, raw_token = CropLibraryApiToken.create_token(
            user=self.moderator,
            name='crop-data-sync',
            scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        self.client.force_authenticate(user=None)
        ok_second = self.client.patch(
            f'/openfarmplanner/api/crop-species/{self.pickling.id}/',
            {
                'eppo_code': 'CUMSA',
                'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA',
            },
            format='json',
            HTTP_AUTHORIZATION=f'Bearer {raw_token}',
        )
        self.assertEqual(ok_second.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_second.data['eppo_code'], 'CUMSA')

        # Partial translation PATCH preserves existing EPPO code + URL.
        self.client.force_authenticate(user=self.moderator)
        keep_eppo = self.client.patch(
            f'/openfarmplanner/api/crop-species/{self.slicing.id}/',
            {
                'translations': [{
                    'language_code': 'de',
                    'common_name': 'Schlangengurke Test',
                    'synonyms': ['Salatgurke Test'],
                    'regional_names': {},
                }],
            },
            format='json',
        )
        self.assertEqual(keep_eppo.status_code, status.HTTP_200_OK)
        self.assertEqual(keep_eppo.data['eppo_code'], 'CUMSA')
        self.assertEqual(keep_eppo.data['eppo_source_url'], 'https://gd.eppo.int/taxon/CUMSA')

        # Clearing eppo_code without passing eppo_source_url clears both cleanly.
        cleared = self.client.patch(
            f'/openfarmplanner/api/crop-species/{self.slicing.id}/',
            {'eppo_code': ''},
            format='json',
        )
        self.assertEqual(cleared.status_code, status.HTTP_200_OK)
        self.assertEqual(cleared.data['eppo_code'], '')
        self.assertEqual(cleared.data['eppo_source_url'], '')

    def test_species_approval_validates_and_stores_eppo_code(self) -> None:
        proposal = CropSpecies.objects.create(
            name='Proposal EPPO crop',
            status=CropSpecies.STATUS_PROPOSED,
            proposed_by=self.user,
        )
        self.client.force_authenticate(user=self.moderator)

        bad = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {
                'translations': _species_approval_translations('EPPO-Testkultur', 'EPPO test crop'),
                'eppo_code': 'SOLLC',
                'eppo_source_url': 'https://gd.eppo.int/taxon/CUMSA',
            },
            format='json',
        )
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(bad.data['code'], 'invalid_eppo_source_url')

        good = self.client.post(
            f'/openfarmplanner/api/crop-species/{proposal.id}/approve/',
            {
                'translations': _species_approval_translations('EPPO-Testkultur', 'EPPO test crop'),
                'eppo_code': 'sollc',
                'eppo_source_url': 'https://gd.eppo.int/taxon/SOLLC',
            },
            format='json',
        )
        self.assertEqual(good.status_code, status.HTTP_200_OK)
        self.assertEqual(good.data['eppo_code'], 'SOLLC')
        self.assertEqual(good.data['eppo_source_url'], 'https://gd.eppo.int/taxon/SOLLC')

    def test_multiword_query_does_not_match_eppo_code_by_partial_token(self) -> None:
        from crops.services import build_public_crop_search_query

        self.slicing.eppo_code = 'CUMSA'
        self.slicing.eppo_source_url = 'https://gd.eppo.int/taxon/CUMSA'
        self.slicing.save()
        crop = PublicCrop.objects.create(
            name='Zzz unrelated',
            crop_species=self.slicing,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        )
        for query, expected in (('qqq msa', False), ('qqq cumsa', True)):
            with self.subTest(query=query):
                found = PublicCrop.objects.filter(
                    build_public_crop_search_query(query, include_variety=False),
                    pk=crop.pk,
                ).exists()
                self.assertEqual(found, expected)

    def test_public_crop_and_species_search_match_eppo_code_with_folding(self) -> None:
        self.slicing.eppo_code = 'CUMSA'
        self.slicing.eppo_source_url = 'https://gd.eppo.int/taxon/CUMSA'
        self.slicing.save()
        self.pickling.eppo_code = 'CUMSA'
        self.pickling.eppo_source_url = 'https://gd.eppo.int/taxon/CUMSA'
        self.pickling.save()

        pub_slicing = PublicCrop.objects.create(
            name='Slicing cucumber EPPO',
            variety='Tanja',
            crop_species=self.slicing,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        )
        pub_pickling = PublicCrop.objects.create(
            name='Pickling cucumber EPPO',
            variety='Vorgebirgstraube',
            crop_species=self.pickling,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        )

        self.client.force_authenticate(user=self.user)

        for query in ('CUMSA', 'cumsa', 'cums', 'cümşa'):
            with self.subTest(endpoint='public-crops', query=query):
                response = self.client.get('/openfarmplanner/api/public-crops/', {'q': query})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                returned_ids = {row['id'] for row in response.data['results']}
                self.assertTrue({pub_slicing.id, pub_pickling.id}.issubset(returned_ids))
                for row in response.data['results']:
                    if row['id'] in {pub_slicing.id, pub_pickling.id}:
                        self.assertEqual(row['eppo_code'], 'CUMSA')

            with self.subTest(endpoint='crop-library', query=query):
                response = self.client.get('/openfarmplanner/api/crop-library/', {'q': query})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                returned_ids = {row['id'] for row in response.data['results']}
                self.assertTrue({pub_slicing.id, pub_pickling.id}.issubset(returned_ids))
                for row in response.data['results']:
                    if row['id'] in {pub_slicing.id, pub_pickling.id}:
                        self.assertEqual(row['eppo_code'], 'CUMSA')

            with self.subTest(endpoint='crop-species', query=query):
                response = self.client.get('/openfarmplanner/api/crop-species/', {'q': query})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                rows_by_id = {row['id']: row for row in response.data['results']}
                self.assertIn(self.slicing.id, rows_by_id)
                self.assertIn(self.pickling.id, rows_by_id)
                self.assertEqual(
                    rows_by_id[self.slicing.id]['search_match'],
                    {'source': 'eppo', 'synonym': ''},
                )

    def test_public_crop_search_matches_plant_family_botanical_and_localized_names(self) -> None:
        family, _ = PlantFamily.objects.get_or_create(botanical_name='Apiaceae')
        PlantFamilyTranslation.objects.update_or_create(
            family=family,
            language_code='de',
            defaults={'name': 'Doldenblütler'},
        )
        pub_crop = PublicCrop.objects.create(
            name='Karotte Familie Test',
            crop_species=self.slicing,
            crop_family=family,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        )
        other_crop = PublicCrop.objects.create(
            name='Spinat Familie Test',
            crop_species=self.pickling,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
        )
        self.client.force_authenticate(user=self.user)

        for query in ('Apiaceae', 'apiaceae', 'Doldenblütler', 'doldenblütler'):
            with self.subTest(query=query):
                response = self.client.get('/openfarmplanner/api/public-crops/', {'q': query})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                returned_ids = {row['id'] for row in response.data['results']}
                self.assertIn(pub_crop.id, returned_ids)
                self.assertNotIn(other_crop.id, returned_ids)

    def test_project_crop_serializer_tabular_export_and_import_ignore_eppo_code(self) -> None:
        self.slicing.eppo_code = 'CUMSA'
        self.slicing.eppo_source_url = 'https://gd.eppo.int/taxon/CUMSA'
        self.slicing.save()

        linked_crop = Crop.objects.create(
            project=self.project,
            name='Schlangengurke Test',
            variety='Tanja',
            crop_species=self.slicing,
        )
        unlinked_crop = Crop.objects.create(
            project=self.project,
            name='Custom Farm Crop',
            variety='',
        )

        self.client.force_authenticate(user=self.user)
        headers = {'HTTP_X_PROJECT_ID': str(self.project.id)}

        # Crop list exposes read-only eppo_code from linked species (blank when unlinked).
        list_resp = self.client.get('/openfarmplanner/api/crops/', **headers)
        self.assertEqual(list_resp.status_code, status.HTTP_200_OK)
        rows_by_id = {row['id']: row for row in list_resp.data['results']}
        self.assertEqual(rows_by_id[linked_crop.id]['eppo_code'], 'CUMSA')
        self.assertEqual(rows_by_id[unlinked_crop.id]['eppo_code'], '')

        # Regular user PATCH on project crop cannot alter species eppo_code.
        patch_resp = self.client.patch(
            f'/openfarmplanner/api/crops/{linked_crop.id}/',
            {'eppo_code': 'SOLLC', 'notes': 'Updated note'},
            format='json',
            **headers,
        )
        self.assertEqual(patch_resp.status_code, status.HTTP_200_OK)
        self.slicing.refresh_from_db()
        self.assertEqual(self.slicing.eppo_code, 'CUMSA')

        # Project tabular export includes read-only eppo_code column.
        export_resp = self.client.get('/openfarmplanner/api/project-tabular-export/', **headers)
        self.assertEqual(export_resp.status_code, status.HTTP_200_OK)
        crop_domain = export_resp.data['domains']['crop']
        exported_by_id = {
            row[0]: dict(zip([c['key'] for c in crop_domain['columns']], row, strict=True))
            for row in crop_domain['rows']
        }
        self.assertEqual(exported_by_id[str(linked_crop.id)]['eppo_code'], 'CUMSA')
        self.assertEqual(exported_by_id[str(unlinked_crop.id)]['eppo_code'], '')

        # Crop import preview & apply cleanly ignore eppo_code without error or diff.
        preview_resp = self.client.post(
            '/api/crops/import/preview/',
            [
                {'name': 'Schlangengurke Test', 'variety': 'Tanja', 'eppo_code': 'NOT_VALID_CODE'},
                {'name': 'Imported New Crop', 'variety': '', 'eppo_code': 'CUMSA'},
            ],
            format='json',
            **headers,
        )
        self.assertEqual(preview_resp.status_code, status.HTTP_200_OK)
        existing_preview, new_preview = preview_resp.data['results']
        self.assertEqual(existing_preview['status'], 'update_candidate')
        self.assertEqual(existing_preview['diff'], [])
        self.assertFalse(existing_preview['has_uncompared_fields'])
        self.assertEqual(new_preview['status'], 'create')

        apply_resp = self.client.post(
            '/api/crops/import/apply/',
            {
                'items': [
                    {
                        'name': 'Schlangengurke Test',
                        'variety': 'Tanja',
                        'eppo_code': 'NOT_VALID_CODE',
                    },
                    {'name': 'Imported New Crop', 'variety': '', 'eppo_code': 'CUMSA'},
                ],
                'confirm_updates': True,
            },
            format='json',
            **headers,
        )
        self.assertEqual(apply_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(apply_resp.data['errors'], [])
        self.assertEqual(apply_resp.data['created_count'], 1)
        self.assertEqual(apply_resp.data['updated_count'], 0)
        self.slicing.refresh_from_db()
        self.assertEqual(self.slicing.eppo_code, 'CUMSA')
