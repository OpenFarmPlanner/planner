"""Tests for species-group (Sammelart) parsing, flagging, API tokens, and unflag split."""

from __future__ import annotations

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from crops.models import (
    CropLibraryApiToken,
    CropSpecies,
    CropSpeciesRevision,
    CropSpeciesTranslation,
)
from crops.permissions import grant_public_library_moderator_access
from crops.species_groups import binomial_key, is_plain_binomial, parse_scientific_binomial
from crops.views import CropSpeciesViewSet
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.models import (
    Crop,
    CropCompanion,
    CropSpeciesChange,
    EntityRevision,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
)

User = get_user_model()
SPECIES_URL = '/api/crop-species/'


class ScientificBinomialParsingTests(TestCase):
    def test_plain_binomials_and_hybrids(self) -> None:
        for name, expected_key, expected_hybrid in [
            ('Solanum lycopersicum', 'solanum lycopersicum', False),
            ('  Cucumis   sativus ', 'cucumis sativus', False),
            ('Capsella bursa-pastoris', 'capsella bursa-pastoris', False),
            ('Fragaria × ananassa', 'fragaria × ananassa', True),
            ('Fragaria x ananassa', 'fragaria × ananassa', True),
            ('Fragaria ×ananassa', 'fragaria × ananassa', True),
        ]:
            parsed = parse_scientific_binomial(name)
            self.assertIsNotNone(parsed, name)
            assert parsed is not None
            self.assertEqual(parsed.binomial_key, expected_key, name)
            self.assertEqual(parsed.is_hybrid, expected_hybrid, name)
            self.assertTrue(parsed.is_plain_binomial, name)
            self.assertTrue(is_plain_binomial(name), name)

    def test_hybrid_sign_distinguishes_species_name(self) -> None:
        self.assertNotEqual(
            binomial_key('Fragaria × ananassa'),
            binomial_key('Fragaria ananassa'),
        )

    def test_infraspecific_taxa_extract_binomial_but_are_not_plain(self) -> None:
        cases = [
            ('Solanum lycopersicum var. cerasiforme', 'solanum lycopersicum'),
            ('Brassica oleracea var. capitata f. alba', 'brassica oleracea'),
            ('Beta vulgaris subsp. vulgaris', 'beta vulgaris'),
            ('Lactuca sativa ssp. crispa', 'lactuca sativa'),
            ('Brassica oleracea convar. botrytis', 'brassica oleracea'),
            ('Solanum lycopersicum (Beefsteak Group)', 'solanum lycopersicum'),
            ('Solanum lycopersicum cv. Roma', 'solanum lycopersicum'),
            ("Solanum lycopersicum 'San Marzano'", 'solanum lycopersicum'),
            ('Fragaria × ananassa var. cuneifolia', 'fragaria × ananassa'),
        ]
        for raw, expected_key in cases:
            parsed = parse_scientific_binomial(raw)
            self.assertIsNotNone(parsed, raw)
            assert parsed is not None
            self.assertEqual(parsed.binomial_key, expected_key, raw)
            self.assertFalse(parsed.is_plain_binomial, raw)
            self.assertFalse(is_plain_binomial(raw), raw)

    def test_non_binomials_and_interspecific_crosses_return_none(self) -> None:
        for raw in [
            '',
            '   ',
            'Solanum',
            'Solanum sp.',
            'Mentha spp.',
            'Solanum cf. lycopersicum',
            'Cucurbita maxima × Cucurbita moschata',
            'Brassica oleracea x rapa',
        ]:
            self.assertIsNone(parse_scientific_binomial(raw), raw)
            self.assertFalse(is_plain_binomial(raw), raw)


class SpeciesGroupModerationAndTokenApiTests(TestCase):
    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='mod_sg', email='mod_sg@example.com', password='pw',
        )
        grant_public_library_moderator_access(self.moderator)
        self.regular = User.objects.create_user(
            username='user_sg', email='user_sg@example.com', password='pw',
        )
        self.client = APIClient()
        self.client.force_authenticate(self.moderator)

        self.tomate = CropSpecies.objects.create(
            name='SG Tomate',
            scientific_name='Solanum lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=self.tomate, language_code='de', common_name='SG Tomate',
        )
        CropSpeciesTranslation.objects.create(
            species=self.tomate, language_code='en', common_name='SG Tomato',
        )
        self.fleisch = CropSpecies.objects.create(
            name='SG Fleischtomate',
            scientific_name='Solanum lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.kirsch = CropSpecies.objects.create(
            name='SG Kirschtomate',
            scientific_name='Solanum lycopersicum var. cerasiforme',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.salat_tomate = CropSpecies.objects.create(
            name='SG Salattomate',
            scientific_name='Solanum lycopersicum (Salat Group)',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.sossen = CropSpecies.objects.create(
            name='SG Soßentomate',
            scientific_name='Solanum lycopersicum subsp. lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.beta = CropSpecies.objects.create(
            name='SG Mangold',
            scientific_name='Beta vulgaris subsp. vulgaris',
            family='Amaranthaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )

    def test_flagging_requires_plain_binomial_unique_and_records_revision(self) -> None:
        # Infraspecific species cannot be flagged
        bad_resp = self.client.patch(
            f'{SPECIES_URL}{self.kirsch.id}/', {'is_species_group': True}, format='json',
        )
        self.assertEqual(bad_resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('is_species_group', bad_resp.data)

        # Plain binomial succeeds and records revision
        ok_resp = self.client.patch(
            f'{SPECIES_URL}{self.tomate.id}/', {'is_species_group': True}, format='json',
        )
        self.assertEqual(ok_resp.status_code, status.HTTP_200_OK)
        self.assertTrue(ok_resp.data['is_species_group'])
        self.assertEqual(ok_resp.data['species_group']['id'], self.tomate.id)
        self.assertEqual(ok_resp.data['species_group']['member_count'], 5)

        revision = CropSpeciesRevision.objects.get(species=self.tomate)
        self.assertEqual(revision.action, CropSpeciesRevision.ACTION_GROUP_FLAGGED)
        self.assertEqual(revision.actor, self.moderator)
        self.assertFalse(revision.origin_api)

        # Second species with same binomial cannot also be flagged
        dup_resp = self.client.patch(
            f'{SPECIES_URL}{self.fleisch.id}/', {'is_species_group': True}, format='json',
        )
        self.assertEqual(dup_resp.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('is_species_group', dup_resp.data)

        # Member species reports group membership; unflagged Beta vulgaris does not
        member_resp = self.client.get(f'{SPECIES_URL}{self.kirsch.id}/')
        self.assertEqual(member_resp.data['species_group']['id'], self.tomate.id)
        self.assertEqual(member_resp.data['species_group']['member_count'], 5)
        beta_resp = self.client.get(f'{SPECIES_URL}{self.beta.id}/')
        self.assertIsNone(beta_resp.data['species_group'])
        self.assertFalse(beta_resp.data['can_be_species_group'])

    def test_group_lists_localized_member_names_without_itself_and_retired(self) -> None:
        self.tomate.is_species_group = True
        self.tomate.save(update_fields=['is_species_group'])
        for language_code, common_name in [
            ('de', 'SG Fleischtomate'), ('en', 'SG Beefsteak tomato'),
        ]:
            CropSpeciesTranslation.objects.create(
                species=self.fleisch, language_code=language_code, common_name=common_name,
            )
        change = CropSpeciesChange.objects.create(
            change_type=CropSpeciesChange.TYPE_SWAP,
            status=CropSpeciesChange.STATUS_COMMITTED,
            committed_at=timezone.now(),
        )
        change.input_species.set([self.sossen])
        change.output_species.set([self.beta])

        self.client.force_authenticate(self.regular)
        url = f'{SPECIES_URL}?is_species_group=true'
        german = self.client.get(url, HTTP_ACCEPT_LANGUAGE='de').data['results']
        english = self.client.get(url, HTTP_ACCEPT_LANGUAGE='en').data['results']

        self.assertEqual(
            german[0]['species_group']['member_names'],
            ['SG Fleischtomate', 'SG Kirschtomate', 'SG Salattomate'],
        )
        self.assertEqual(
            english[0]['species_group']['member_names'],
            ['SG Beefsteak tomato', 'SG Kirschtomate', 'SG Salattomate'],
        )
        member = self.client.get(f'{SPECIES_URL}{self.kirsch.id}/').data
        self.assertNotIn('member_names', member['species_group'])

    def test_query_filters_for_species_groups_and_publish_exclusion(self) -> None:
        self.tomate.is_species_group = True
        self.tomate.save(update_fields=['is_species_group'])

        # Regular user can list flagged species groups for the companion editor
        self.client.force_authenticate(self.regular)
        groups_resp = self.client.get(f'{SPECIES_URL}?is_species_group=true')
        self.assertEqual(groups_resp.status_code, status.HTTP_200_OK)
        group_ids = [row['id'] for row in groups_resp.data['results']]
        self.assertIn(self.tomate.id, group_ids)
        self.assertNotIn(self.beta.id, group_ids)

        # exclude_species_groups hides flagged groups even for moderators
        self.client.force_authenticate(self.moderator)
        excl_resp = self.client.get(f'{SPECIES_URL}?q=SG Tomate&exclude_species_groups=true')
        self.assertEqual(excl_resp.status_code, status.HTTP_200_OK)
        excl_ids = [row['id'] for row in excl_resp.data['results']]
        self.assertNotIn(self.tomate.id, excl_ids)

    def test_crop_library_token_can_read_and_set_flag_but_cannot_unset(self) -> None:
        _token, raw_token = CropLibraryApiToken.create_token(
            user=self.moderator, name='Taxonomy sync', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')

        # Set flag via token -> allowed and records origin_api=True
        set_resp = token_client.patch(
            f'{SPECIES_URL}{self.tomate.id}/', {'is_species_group': True}, format='json',
        )
        self.assertEqual(set_resp.status_code, status.HTTP_200_OK)
        self.assertTrue(set_resp.data['is_species_group'])
        rev = CropSpeciesRevision.objects.filter(species=self.tomate).first()
        self.assertIsNotNone(rev)
        assert rev is not None
        self.assertTrue(rev.origin_api)

        # Unset flag via token PATCH -> 403 Forbidden
        unset_resp = token_client.patch(
            f'{SPECIES_URL}{self.tomate.id}/', {'is_species_group': False}, format='json',
        )
        self.assertEqual(unset_resp.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(unset_resp.data['code'], 'species_group_unflag_web_only')

        # Unflag actions are blocked for tokens
        preview_resp = token_client.get(f'{SPECIES_URL}{self.tomate.id}/unflag-preview/')
        self.assertEqual(preview_resp.status_code, status.HTTP_403_FORBIDDEN)
        confirm_resp = token_client.post(
            f'{SPECIES_URL}{self.tomate.id}/unflag/', {'split': True}, format='json',
        )
        self.assertEqual(confirm_resp.status_code, status.HTTP_403_FORBIDDEN)

        # Plain PATCH unset via web session is also rejected (must use unflag action)
        session_unset = self.client.patch(
            f'{SPECIES_URL}{self.tomate.id}/', {'is_species_group': False}, format='json',
        )
        self.assertEqual(session_unset.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(session_unset.data['code'], 'species_group_unflag_requires_action')
        for falsy in (0, 'off', 'no', 'False'):
            variant = self.client.patch(
                f'{SPECIES_URL}{self.tomate.id}/', {'is_species_group': falsy}, format='json',
            )
            self.assertEqual(variant.status_code, status.HTTP_400_BAD_REQUEST, falsy)
            self.assertEqual(variant.data['code'], 'species_group_unflag_requires_action')

    def test_unflag_preview_hides_private_pii_and_split_expands_relations(self) -> None:
        self.tomate.is_species_group = True
        self.tomate.save(update_fields=['is_species_group'])

        # Private user project with secret farm name, private note, and custom crop
        private_owner = User.objects.create_user(
            username='secret_farmer', email='secret@farm.invalid', password='pw',
        )
        private_project = Project.objects.create(name='Top Secret Farm Name', slug='secret-farm')
        ProjectMembership.objects.create(project=private_project, user=private_owner, role='owner')

        pflueck_species = CropSpecies.objects.create(
            name='SG Pflücksalat',
            scientific_name='Lactuca sativa var. crispa',
            family='Asteraceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        pflueck_crop = Crop.objects.create(
            project=private_project, name='Pflücksalat', crop_species=pflueck_species,
        )
        custom_crop = Crop.objects.create(
            project=private_project, name='My Secret Private Custom Crop',
        )
        fleisch_crop = Crop.objects.create(
            project=private_project, name='Fleischtomate', crop_species=self.fleisch,
        )
        sossen_crop = Crop.objects.create(
            project=private_project, name='Soßentomate', crop_species=self.sossen,
        )
        # Existing specific bad relation with Soßentomate must survive split!
        first_c, second_c = sorted((pflueck_crop, sossen_crop), key=lambda c: c.id)
        CropCompanion.objects.create(
            project=private_project, crop=first_c, companion_crop=second_c,
            kind=CropCompanion.KIND_BAD, notes={'de': 'Specific bad note'},
        )
        # Group relation on Pflücksalat (with private note) and on custom crop
        CropCompanion.objects.create(
            project=private_project, crop=pflueck_crop, companion_species=self.tomate,
            kind=CropCompanion.KIND_GOOD, reason='pest_control',
            notes={'de': 'Super secret private note'},
        )
        CropCompanion.objects.create(
            project=private_project, crop=custom_crop, companion_species=self.tomate,
            kind=CropCompanion.KIND_GOOD,
        )

        # Second project with NO tomato crops -> fallback to free text on split
        empty_project = Project.objects.create(name='No Tomatoes Farm', slug='no-tomatoes')
        empty_crop = Crop.objects.create(project=empty_project, name='Basilikum')
        CropCompanion.objects.create(
            project=empty_project, crop=empty_crop, companion_species=self.tomate,
            kind=CropCompanion.KIND_GOOD, notes={'de': 'Keep my note'},
        )

        # Public library entry pointing to Tomate group, plus a specific bad entry for Soßentomate
        lib_entry = PublicCrop.objects.create(
            name='SG Pflücksalat',
            crop_species=pflueck_species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            companions=[
                {
                    'species': self.tomate.id, 'species_name': 'SG Tomate',
                    'family': None, 'kind': 'good', 'reason': 'soil', 'note': 'Lib note',
                    'notes': {'de': 'Lib note'},
                },
                {
                    'species': self.sossen.id, 'species_name': 'SG Soßentomate',
                    'family': None, 'kind': 'bad', 'reason': 'competition', 'note': '',
                },
            ],
        )

        preview_resp = self.client.get(f'{SPECIES_URL}{self.tomate.id}/unflag-preview/')
        self.assertEqual(preview_resp.status_code, status.HTTP_200_OK)
        data = preview_resp.data
        self.assertEqual(data['library_relation_count'], 1)
        self.assertEqual(data['project_relation_count'], 3)
        self.assertEqual(data['affected_project_count'], 2)
        self.assertEqual(data['total_dependent_count'], 4)
        # Four items are written: the group species itself plus Fleisch-, Kirsch-
        # and Salattomate. Soßentomate already has its own (bad) item and the
        # entry's species is not a member, so neither is counted.
        self.assertEqual(data['library_relations'][0]['split_species_count'], 4)

        # Strict PII check: no private farm name, custom crop name, user email, or private note!
        serialized = str(data)
        self.assertNotIn('Top Secret Farm Name', serialized)
        self.assertNotIn('My Secret Private Custom Crop', serialized)
        self.assertNotIn('Super secret private note', serialized)
        self.assertNotIn('secret@farm.invalid', serialized)
        self.assertNotIn('No Tomatoes Farm', serialized)

        # Unflag without split=True is rejected with 409
        reject_resp = self.client.post(
            f'{SPECIES_URL}{self.tomate.id}/unflag/', {'split': False}, format='json',
        )
        self.assertEqual(reject_resp.status_code, status.HTTP_409_CONFLICT)
        self.tomate.refresh_from_db()
        self.assertTrue(self.tomate.is_species_group)

        # Confirm split=True -> unflags and splits cleanly
        unflag_resp = self.client.post(
            f'{SPECIES_URL}{self.tomate.id}/unflag/', {'split': True}, format='json',
        )
        self.assertEqual(unflag_resp.status_code, status.HTTP_200_OK)
        self.tomate.refresh_from_db()
        self.assertFalse(self.tomate.is_species_group)
        self.assertFalse(CropCompanion.objects.filter(companion_species=self.tomate).exists())

        # Pflücksalat gets a good pair with Fleischtomate and keeps its bad pair with Soßentomate
        pair_fleisch = CropCompanion.objects.filter(
            project=private_project,
            crop_id=min(pflueck_crop.id, fleisch_crop.id),
            companion_crop_id=max(pflueck_crop.id, fleisch_crop.id),
        ).get()
        self.assertEqual(pair_fleisch.kind, CropCompanion.KIND_GOOD)
        self.assertEqual(pair_fleisch.notes, {'de': 'Super secret private note'})

        pair_sossen = CropCompanion.objects.filter(
            project=private_project,
            crop_id=min(pflueck_crop.id, sossen_crop.id),
            companion_crop_id=max(pflueck_crop.id, sossen_crop.id),
        ).get()
        self.assertEqual(pair_sossen.kind, CropCompanion.KIND_BAD)
        self.assertEqual(pair_sossen.notes, {'de': 'Specific bad note'})

        # Empty project preserved relation as free text
        preserved = CropCompanion.objects.get(project=empty_project, crop=empty_crop)
        self.assertEqual(preserved.companion_text, 'SG Tomate')
        self.assertEqual(preserved.notes, {'de': 'Keep my note'})

        # Library entry split into member species while preserving existing bad Soßentomate
        lib_entry.refresh_from_db()
        by_species = {item['species']: item for item in lib_entry.companions}
        self.assertEqual(by_species[self.sossen.id]['kind'], 'bad')
        self.assertEqual(by_species[self.fleisch.id]['kind'], 'good')
        self.assertEqual(by_species[self.kirsch.id]['kind'], 'good')
        self.assertEqual(by_species[self.salat_tomate.id]['kind'], 'good')
        self.assertEqual(by_species[self.tomate.id]['kind'], 'good')

        # Revision recorded for unflagging and project history recorded
        rev = CropSpeciesRevision.objects.filter(
            species=self.tomate, action=CropSpeciesRevision.ACTION_GROUP_UNFLAGGED,
        ).first()
        self.assertIsNotNone(rev)
        self.assertTrue(
            EntityRevision.objects.filter(
                project=private_project, entity_type='crop_companion',
            ).exists(),
        )
        self.assertEqual(len(lib_entry.companions), 5)

    def _flag_tomate(self) -> None:
        self.tomate.is_species_group = True
        self.tomate.save(update_fields=['is_species_group'])

    def test_every_false_spelling_is_blocked_on_patch_and_put(self) -> None:
        """DRF's BooleanField reads 0, 'no', 'off' ... as False; none may bypass the split."""
        self._flag_tomate()
        _token, raw_token = CropLibraryApiToken.create_token(
            user=self.moderator, name='Taxonomy sync', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        url = f'{SPECIES_URL}{self.tomate.id}/'
        cases = (
            (token_client, status.HTTP_403_FORBIDDEN, 'species_group_unflag_web_only'),
            (self.client, status.HTTP_400_BAD_REQUEST, 'species_group_unflag_requires_action'),
        )
        for client, expected_status, expected_code in cases:
            for value in (0, 0.0, 'no', 'off', 'OFF', 'f', 'n', '0', 'false'):
                for method in ('patch', 'put'):
                    with self.subTest(client=expected_code, value=value, method=method):
                        payload = {'is_species_group': value}
                        if method == 'put':
                            payload = {
                                'name': self.tomate.name,
                                'scientific_name': self.tomate.scientific_name,
                                **payload,
                            }
                        response = getattr(client, method)(url, payload, format='json')
                        self.assertEqual(response.status_code, expected_status, response.data)
                        self.assertEqual(response.data['code'], expected_code)
        self.tomate.refresh_from_db()
        self.assertTrue(self.tomate.is_species_group)
        self.assertFalse(
            CropSpeciesRevision.objects.filter(
                species=self.tomate, action=CropSpeciesRevision.ACTION_UPDATED,
            ).exists(),
        )

    def test_update_rejects_a_non_object_body(self) -> None:
        self._flag_tomate()
        response = self.client.patch(
            f'{SPECIES_URL}{self.tomate.id}/', [{'is_species_group': False}], format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_request_body')

    def test_unflag_parses_split_strictly(self) -> None:
        self._flag_tomate()
        other_project = Project.objects.create(name='Split parsing', slug='split-parsing')
        crop = Crop.objects.create(project=other_project, name='Basilikum')
        CropCompanion.objects.create(
            project=other_project, crop=crop, companion_species=self.tomate,
            kind=CropCompanion.KIND_GOOD,
        )
        url = f'{SPECIES_URL}{self.tomate.id}/unflag/'
        # The string 'false' is false, not a truthy non-empty string.
        refused = self.client.post(url, {'split': 'false'}, format='json')
        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        invalid = self.client.post(url, {'split': 'maybe'}, format='json')
        self.assertEqual(invalid.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(invalid.data['code'], 'invalid_split')
        array_body = self.client.post(url, [{'split': True}], format='json')
        self.assertEqual(array_body.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(array_body.data['code'], 'invalid_request_body')
        self.tomate.refresh_from_db()
        self.assertTrue(self.tomate.is_species_group)
        confirmed = self.client.post(url, {'split': 'true'}, format='json')
        self.assertEqual(confirmed.status_code, status.HTTP_200_OK)
        self.tomate.refresh_from_db()
        self.assertFalse(self.tomate.is_species_group)

    def _project_token_client(self) -> APIClient:
        project = Project.objects.create(name='Token farm', slug='token-farm')
        ProjectMembership.objects.create(project=project, user=self.moderator, role='owner')
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator, project=project, name='Agent',
            scope=ProjectApiToken.SCOPE_DELETE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _assert_project_token_refused(self) -> None:
        self._flag_tomate()
        client = self._project_token_client()
        base = f'{SPECIES_URL}{self.tomate.id}/'
        for method, url, data in (
            ('post', f'{base}unflag/', {'split': True}),
            ('get', f'{base}unflag-preview/', None),
            ('get', f'{base}revisions/', None),
            ('patch', base, {'is_species_group': False}),
        ):
            with self.subTest(method=method, url=url):
                response = getattr(client, method)(url, data, format='json')
                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.tomate.refresh_from_db()
        self.assertTrue(self.tomate.is_species_group)

    def test_project_api_token_cannot_reach_moderation_actions(self) -> None:
        self.assertIn(ApiTokenAccessPermission, CropSpeciesViewSet.permission_classes)
        self._assert_project_token_refused()

    def test_view_permission_refuses_project_token_without_surface_middleware(self) -> None:
        """Defense in depth: the view itself refuses project tokens, not only the middleware."""
        middleware = [
            entry for entry in settings.MIDDLEWARE
            if entry != 'farm.agent_api.middleware.ApiTokenSurfaceMiddleware'
        ]
        with override_settings(MIDDLEWARE=middleware):
            self._assert_project_token_refused()
