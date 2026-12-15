"""Tests for field-level crop-library provenance, curation status and protection (#2418)."""

from __future__ import annotations

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, override_settings
from rest_framework import status
from rest_framework.exceptions import ValidationError as ApiValidationError
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent, PublicProfile
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services.public_crop_proposals import approve_change_proposal, review_change_proposal
from farm.services.public_crop_provenance import validate_source_reference, validate_sources
from farm.services.public_crops import (
    PublicCropProtectedFieldError,
    ensure_public_crop_revision,
    restore_public_crop_version,
    update_public_crop_directly,
)

User = get_user_model()

PROSPECIE_SOURCE = {
    'url': 'https://cms.prospecierara.ch/assets/website/prospecierara.ch/Pflanzen/Wissen/'
           '20221214_Angaben_zur_Pflanzenzucht_by_ProSpecieRara.pdf',
    'title': 'ProSpecieRara - Angaben zur Pflanzenanzucht',
    'kind': 'extension',
    'note': 'Direct sowing reference',
}
SATIVA_SOURCE = {
    'url': 'https://www.sativa-rheinau.ch/hausgarten/tipps/kulturblaetter/spinat.html',
    'title': 'Sativa Rheinau - Spinat',
    'kind': 'seed_supplier',
    'note': '',
}
SUPPLIER_SOURCE = {
    'url': 'https://example-seeds.org/spinach-matador',
    'title': 'Example Seeds - Matador',
    'kind': 'seed_supplier',
    'note': '',
}
PUBLIC_CROPS_URL = '/openfarmplanner/api/public-crops/'
CROPS_URL = '/openfarmplanner/api/crops/'


class PublicCropProvenanceTests(APITestCase):
    """End-to-end protection, provenance, inheritance, review, API and revert coverage."""

    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='prov-mod', email='prov-mod@example.com', password='pw',
        )
        grant_public_library_moderator_access(self.moderator)
        PublicProfile.objects.create(user=self.moderator, public_display_name='Mod Team')
        grant_established_trust(self.moderator)

        self.superuser = User.objects.create_superuser(
            username='prov-admin', email='prov-admin@example.com', password='pw',
        )
        PublicProfile.objects.create(user=self.superuser, public_display_name='Library Admin')

        self.trusted = User.objects.create_user(
            username='prov-trusted', email='prov-trusted@example.com', password='pw',
        )
        PublicProfile.objects.create(user=self.trusted, public_display_name='Trusted Grower')
        grant_established_trust(self.trusted)

        self.new_user = User.objects.create_user(
            username='prov-new', email='prov-new@example.com', password='pw',
        )
        PublicProfile.objects.create(user=self.new_user, public_display_name='New Grower')

        for actor in (self.moderator, self.superuser, self.trusted, self.new_user):
            record_acceptance(actor, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)

        self.project = Project.objects.create(
            name='Pilot farm project', slug='pilot-farm-project',
        )
        for member in (self.trusted, self.new_user, self.moderator, self.superuser):
            ProjectMembership.objects.get_or_create(
                project=self.project,
                user=member,
                defaults={'role': ProjectMembership.ROLE_ADMIN},
            )

        self.spinach_species, _ = CropSpecies.objects.get_or_create(
            name_normalized='spinat',
            defaults={'name': 'Spinat', 'status': CropSpecies.STATUS_PUBLISHED},
        )
        PublicCrop.objects.filter(crop_species=self.spinach_species).delete()
        self.spinach_general = PublicCrop.objects.create(
            name='Spinat',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.spinach_species,
            original_language_code='de',
            created_by=self.trusted,
            version=1,
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
            growth_duration_days=45,
            harvest_duration_days=20,
            germination_temperature_optimal_min_c=10.0,
            germination_temperature_optimal_max_c=20.0,
            germination_days_min=6,
            germination_days_max=15,
            row_spacing_m=0.25,
            notes='General spinach notes',
        )
        ensure_public_crop_revision(self.spinach_general)

        # Moderator explicitly curates & protects Spinach germination temperature range.
        self.spinach_general = update_public_crop_directly(
            public_crop=self.spinach_general,
            user=self.moderator,
            data={},
            provenance_updates={
                'germination_temperature_optimal': {
                    'status': 'curated',
                    'protected': True,
                    'sources': [PROSPECIE_SOURCE],
                    'scope': 'Direct sowing; Central Europe',
                },
            },
        )

        self.mod_client = self._client(self.moderator)
        self.trusted_client = self._client(self.trusted)
        self.new_client = self._client(self.new_user)

    def _client(self, user: User) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        return client

    def _make_local_spinach(self, *, variety: str = '', **overrides: object) -> Crop:
        defaults: dict[str, object] = {
            'project': self.project,
            'name': 'Spinat',
            'variety': variety,
            'crop_species': self.spinach_species,
            'cultivation_types': ['direct_sowing'],
            'cultivation_type': 'direct_sowing',
            'growth_duration_days': 45,
            'harvest_duration_days': 20,
            'germination_temperature_optimal_min_c': 10.0,
            'germination_temperature_optimal_max_c': 20.0,
            'germination_days_min': 6,
            'germination_days_max': 15,
            'row_spacing_m': 0.25,
            'notes': 'General spinach notes',
        }
        defaults.update(overrides)
        return Crop.objects.create(**defaults)

    def test_protected_spinach_germination_cannot_be_replaced_directly_by_trusted_sync(
        self,
    ) -> None:
        local = self._make_local_spinach(
            source_public_crop=self.spinach_general,
            source_public_version=self.spinach_general.version,
            germination_temperature_optimal_min_c=15.0,
            germination_temperature_optimal_max_c=25.0,
        )

        # Preview flags the field as protected and requiring review.
        preview = self.trusted_client.get(
            f'{CROPS_URL}{local.id}/public-sync/?public_crop_id={self.spinach_general.id}',
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        by_field = {row['field']: row for row in preview.data['changes']}
        self.assertTrue(by_field['germination_temperature_optimal_min_c']['protected'])
        self.assertTrue(by_field['germination_temperature_optimal_min_c']['requires_review_for_push'])
        self.assertEqual(
            by_field['germination_temperature_optimal_min_c']['provenance']['status'], 'curated',
        )

        # Trusted contributor pushing protected range routes to review instead of overwriting live.
        response = self.trusted_client.post(
            f'{CROPS_URL}{local.id}/public-sync/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'pull_fields': [],
                'push_fields': [
                    'germination_temperature_optimal_min_c',
                    'germination_temperature_optimal_max_c',
                ],
                'proposal_reason': 'Warmer greenhouse trial data',
                'proposed_provenance': {
                    'germination_temperature_optimal': {
                        'sources': [SUPPLIER_SOURCE],
                        'scope': 'Heated tunnel',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        self.assertIsNotNone(response.data['change_proposal'])

        # Live entry stays completely unchanged!
        self.spinach_general.refresh_from_db()
        self.assertEqual(self.spinach_general.germination_temperature_optimal_min_c, 10.0)
        self.assertEqual(self.spinach_general.germination_temperature_optimal_max_c, 20.0)

        # Moderator review shows protected flag, current source, and proposed source.
        proposal_id = response.data['change_proposal']['id']
        review_resp = self.mod_client.get(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/change-proposals/{proposal_id}/review/',
        )
        self.assertEqual(review_resp.status_code, status.HTTP_200_OK)
        self.assertFalse(review_resp.data['bulk_eligible'])
        group = review_resp.data['groups'][0]
        self.assertTrue(group['protected'])
        self.assertFalse(group['protected_inherited'])
        self.assertEqual(group['current_provenance']['status'], 'curated')
        self.assertEqual(
            group['proposed_provenance']['sources'][0]['url'], SUPPLIER_SOURCE['url'],
        )

    def test_trusted_owner_cannot_bypass_protection_via_publish_public_update(self) -> None:
        local = self._make_local_spinach(
            source_public_crop=self.spinach_general,
            source_public_version=self.spinach_general.version,
            germination_temperature_optimal_min_c=14.0,
            germination_temperature_optimal_max_c=24.0,
        )
        response = self.trusted_client.post(
            f'{CROPS_URL}{local.id}/publish-public/',
            {
                'crop_species_id': self.spinach_species.id,
                'original_language_code': 'de',
                'publish_as_general': True,
                'accepted_public_library_terms': True,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        self.spinach_general.refresh_from_db()
        self.assertEqual(self.spinach_general.germination_temperature_optimal_min_c, 10.0)

    def test_new_variety_cannot_bypass_protected_general_value_through_override(self) -> None:
        local_general = self._make_local_spinach(
            source_public_crop=self.spinach_general,
            source_public_version=self.spinach_general.version,
        )
        # Variety overrides protected general germination range 10-20 with 16-24.
        local_variety = self._make_local_spinach(
            variety='Matador',
            germination_temperature_optimal_min_c=16.0,
            germination_temperature_optimal_max_c=24.0,
            growth_duration_days=49,
        )
        _ = local_general

        response = self.trusted_client.post(
            f'{CROPS_URL}{local_variety.id}/publish-public/',
            {
                'crop_species_id': self.spinach_species.id,
                'original_language_code': 'de',
                'publish_as_general': False,
                'accepted_public_library_terms': True,
                'proposed_provenance': {
                    'germination_temperature_optimal': {
                        'sources': [SUPPLIER_SOURCE],
                        'scope': 'Seed packet',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        proposal = PublicCropChangeProposal.objects.get(pk=response.data['change_proposal']['id'])
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_DRAFT)

        # Moderator review highlights inherited protection on the germination group.
        review = review_change_proposal(proposal)
        self.assertFalse(review.bulk_eligible)
        germ_group = next(
            g for g in review.groups if g.key == 'germination_temperature_optimal'
        )
        self.assertTrue(germ_group.protected)
        self.assertTrue(germ_group.protected_inherited)
        self.assertIsNotNone(germ_group.current_provenance)
        self.assertTrue(germ_group.current_provenance['inherited'])

        # Moderator partially approves: rejects the germination override, accepts the rest.
        decisions = [
            {
                'group': g.key,
                'decision': 'reject' if g.key == 'germination_temperature_optimal' else 'accept',
                'note': 'Use general researched germination range.'
                if g.key == 'germination_temperature_optimal' else '',
            }
            for g in review.groups
            if g.decidable
        ]
        approve_resp = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{proposal.public_crop_id}/change-proposals/{proposal.pk}/approve/',
            {
                'expected_version': review.current_version,
                'expected_proposal_updated_at': review.proposal_updated_at,
                'expected_proposal_revision': review.proposal_revision,
                'group_decisions': decisions,
            },
            format='json',
        )
        self.assertEqual(approve_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(approve_resp.data['status'], 'partially_approved')

        published_variety = PublicCrop.objects.get(pk=proposal.public_crop_id)
        self.assertEqual(published_variety.status, PublicCrop.STATUS_PUBLISHED)
        # Override was omitted so variety cleanly inherits general Spinach's protected range!
        self.assertIsNone(published_variety.germination_temperature_optimal_min_c)
        self.assertIsNone(published_variety.germination_temperature_optimal_max_c)

        # Retrieving the variety exposes effective_field_provenance inherited from general Spinach!
        detail = self.trusted_client.get(f'{PUBLIC_CROPS_URL}{published_variety.id}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        eff = detail.data['effective_field_provenance']['germination_temperature_optimal']
        self.assertTrue(eff['inherited'])
        self.assertTrue(eff['protected'])
        self.assertEqual(eff['status'], 'curated')
        self.assertEqual(eff['inherited_from']['id'], self.spinach_general.id)

    @override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
    def test_new_variety_goes_live_but_protected_override_waits_with_trust_on(self) -> None:
        local_general = self._make_local_spinach(
            source_public_crop=self.spinach_general,
            source_public_version=self.spinach_general.version,
        )
        # Variety overrides protected general germination range 10-20 with 16-24.
        local_variety = self._make_local_spinach(
            variety='Matador',
            germination_temperature_optimal_min_c=16.0,
            germination_temperature_optimal_max_c=24.0,
            growth_duration_days=49,
        )
        _ = local_general

        response = self.trusted_client.post(
            f'{CROPS_URL}{local_variety.id}/publish-public/',
            {
                'crop_species_id': self.spinach_species.id,
                'original_language_code': 'de',
                'publish_as_general': False,
                'accepted_public_library_terms': True,
                'proposed_provenance': {
                    'germination_temperature_optimal': {
                        'sources': [SUPPLIER_SOURCE],
                        'scope': 'Seed packet',
                    },
                },
            },
            format='json',
        )
        # The new variety identity and its unprotected values are published
        # directly; only the protected germination override waits (#2419).
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['operation'], 'created')
        contribution = response.data['contribution']
        self.assertEqual(
            [group['group'] for group in contribution['pending_groups']],
            ['germination_temperature_optimal'],
        )
        self.assertEqual(contribution['pending_groups'][0]['reason'], 'protected')
        proposal = PublicCropChangeProposal.objects.get(pk=response.data['change_proposal']['id'])
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_EDIT)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(proposal.public_crop.growth_duration_days, 49)
        self.assertIsNone(proposal.public_crop.germination_temperature_optimal_min_c)
        self.assertEqual(
            set(proposal.proposed_data),
            {'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'},
        )
        live = proposal.paired_contribution
        self.assertEqual(live.status, PublicCropChangeProposal.STATUS_LIVE)
        self.assertEqual(live.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)

        # Moderator review highlights inherited protection on the germination group.
        review = review_change_proposal(proposal)
        self.assertFalse(review.bulk_eligible)
        germ_group = next(
            g for g in review.groups if g.key == 'germination_temperature_optimal'
        )
        self.assertTrue(germ_group.protected)
        self.assertTrue(germ_group.protected_inherited)
        self.assertIsNotNone(germ_group.current_provenance)
        self.assertTrue(germ_group.current_provenance['inherited'])

        # The moderator rejects the germination override, the only queued group.
        self.assertEqual(
            [group.key for group in review.groups if group.decidable],
            ['germination_temperature_optimal'],
        )
        reject_resp = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            {
                'review_note': 'Use general researched germination range.',
                'expected_version': review.current_version,
                'expected_proposal_updated_at': review.proposal_updated_at,
                'expected_proposal_revision': review.proposal_revision,
            },
            format='json',
        )
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)
        self.assertEqual(reject_resp.data['status'], 'rejected')

        published_variety = PublicCrop.objects.get(pk=proposal.public_crop_id)
        self.assertEqual(published_variety.status, PublicCrop.STATUS_PUBLISHED)
        # Override was omitted so variety cleanly inherits general Spinach's protected range!
        self.assertIsNone(published_variety.germination_temperature_optimal_min_c)
        self.assertIsNone(published_variety.germination_temperature_optimal_max_c)

        # Retrieving the variety exposes effective_field_provenance inherited from general Spinach!
        detail = self.trusted_client.get(f'{PUBLIC_CROPS_URL}{published_variety.id}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        eff = detail.data['effective_field_provenance']['germination_temperature_optimal']
        self.assertTrue(eff['inherited'])
        self.assertTrue(eff['protected'])
        self.assertEqual(eff['status'], 'curated')
        self.assertEqual(eff['inherited_from']['id'], self.spinach_general.id)

    def test_existing_variety_sync_cannot_override_inherited_protected_group_directly(self) -> None:
        variety_entry = PublicCrop.objects.create(
            name='Spinat',
            variety='Butterflay',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.spinach_species,
            original_language_code='de',
            created_by=self.trusted,
            version=1,
        )
        ensure_public_crop_revision(variety_entry)
        local_var = self._make_local_spinach(
            variety='Butterflay',
            source_public_crop=variety_entry,
            source_public_version=1,
            germination_temperature_optimal_min_c=17.0,
            germination_temperature_optimal_max_c=23.0,
        )
        response = self.trusted_client.post(
            f'{CROPS_URL}{local_var.id}/public-sync/',
            {
                'public_crop_id': variety_entry.id,
                'base_version': 1,
                'pull_fields': [],
                'push_fields': [
                    'germination_temperature_optimal_min_c',
                    'germination_temperature_optimal_max_c',
                ],
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        variety_entry.refresh_from_db()
        self.assertIsNone(variety_entry.germination_temperature_optimal_min_c)

    def test_initial_link_push_refuses_protected_group_while_pull_and_pin_succeed(self) -> None:
        unlinked = self._make_local_spinach(
            germination_temperature_optimal_min_c=15.0,
            germination_temperature_optimal_max_c=25.0,
            row_spacing_m=0.30,
        )
        # Attempting to push protected germination on initial link is rejected with 403.
        blocked = self.trusted_client.post(
            f'{CROPS_URL}{unlinked.id}/link-public-crop/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'expected_updated_at': unlinked.updated_at.isoformat(),
                'pull_fields': [],
                'push_fields': [
                    'germination_temperature_optimal_min_c',
                    'germination_temperature_optimal_max_c',
                ],
                'pin_fields': [],
            },
            format='json',
        )
        self.assertEqual(blocked.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(blocked.data['code'], 'public_crop_protected_field_requires_review')
        self.assertIn('germination_temperature_optimal', blocked.data['protected_groups'])

        # Pulling or pinning works cleanly.
        unlinked.refresh_from_db()
        ok = self.trusted_client.post(
            f'{CROPS_URL}{unlinked.id}/link-public-crop/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'expected_updated_at': unlinked.updated_at.isoformat(),
                'pull_fields': [
                    'germination_temperature_optimal_min_c',
                    'germination_temperature_optimal_max_c',
                ],
                'push_fields': [],
                'pin_fields': ['row_spacing_m'],
            },
            format='json',
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK)

    def test_seed_supplier_link_stays_community_and_change_never_retains_stale_source(self) -> None:
        # Contributor cannot self-assign reviewed/curated/protected via proposed_provenance.
        local = self._make_local_spinach(
            source_public_crop=self.spinach_general,
            source_public_version=self.spinach_general.version,
            row_spacing_m=0.30,
        )
        bad = self.trusted_client.post(
            f'{CROPS_URL}{local.id}/public-sync/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'pull_fields': [],
                'push_fields': ['row_spacing_m'],
                'proposed_provenance': {
                    'row_spacing_m': {
                        'status': 'curated',
                        'protected': True,
                        'sources': [SUPPLIER_SOURCE],
                    },
                },
            },
            format='json',
        )
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid seed-supplier link on unprotected row_spacing_m records community + source_provided.
        ok = self.trusted_client.post(
            f'{CROPS_URL}{local.id}/public-sync/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'pull_fields': [],
                'push_fields': ['row_spacing_m'],
                'proposed_provenance': {
                    'row_spacing_m': {
                        'sources': [SUPPLIER_SOURCE],
                        'scope': 'Catalogue spacing',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        self.spinach_general.refresh_from_db()
        row_prov = self.spinach_general.field_provenance['row_spacing_m']
        self.assertEqual(row_prov['status'], 'community')
        self.assertFalse(row_prov['protected'])
        self.assertEqual(row_prov['sources'][0]['url'], SUPPLIER_SOURCE['url'])
        # API representation explicitly distinguishes source_provided vs moderator_reviewed.
        detail = self.trusted_client.get(f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/')
        serialized_row = detail.data['field_provenance']['row_spacing_m']
        self.assertTrue(serialized_row['source_provided'])
        self.assertFalse(serialized_row['moderator_reviewed'])
        self.assertNotIn('author_id', serialized_row)
        self.assertNotIn('reviewed_by_id', serialized_row)

        # Changing the protected germination field via approved proposal WITHOUT moderator
        # provenance does NOT misleadingly retain the previous ProSpecieRara source!
        local.refresh_from_db()
        local.germination_temperature_optimal_min_c = 12.0
        local.germination_temperature_optimal_max_c = 22.0
        local.source_public_version = self.spinach_general.version
        local.save()
        queued = self.trusted_client.post(
            f'{CROPS_URL}{local.id}/public-sync/',
            {
                'public_crop_id': self.spinach_general.id,
                'base_version': self.spinach_general.version,
                'pull_fields': [],
                'push_fields': [
                    'germination_temperature_optimal_min_c',
                    'germination_temperature_optimal_max_c',
                ],
                'proposed_provenance': {
                    'germination_temperature_optimal': {
                        'sources': [SUPPLIER_SOURCE],
                        'scope': 'New seed packet',
                    },
                },
            },
            format='json',
        )
        proposal = PublicCropChangeProposal.objects.get(pk=queued.data['change_proposal']['id'])
        review = review_change_proposal(proposal)
        approve_change_proposal(
            public_crop=self.spinach_general,
            proposal_id=proposal.pk,
            user=self.moderator,
            expected_version=review.current_version,
            expected_proposal_updated_at=review.proposal_updated_at,
            expected_proposal_revision=review.proposal_revision,
        )
        self.spinach_general.refresh_from_db()
        germ_prov = self.spinach_general.field_provenance['germination_temperature_optimal']
        self.assertEqual(germ_prov['status'], 'community')
        self.assertFalse(germ_prov['protected'])
        self.assertEqual([s['url'] for s in germ_prov['sources']], [SUPPLIER_SOURCE['url']])
        self.assertEqual(germ_prov['revision'], self.spinach_general.version)

    def test_moderator_can_set_and_remove_protection_and_revert_preserves_provenance(self) -> None:
        curated_version = self.spinach_general.version

        # Moderator updates germination with multiple sources and marks reviewed (unprotected).
        edit_resp = self.mod_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'base_version': curated_version,
                'germination_temperature_optimal_min_c': 12.0,
                'germination_temperature_optimal_max_c': 22.0,
                'field_provenance': {
                    'germination_temperature_optimal': {
                        'status': 'reviewed',
                        'protected': False,
                        'sources': [SATIVA_SOURCE, SUPPLIER_SOURCE],
                        'scope': 'Two independent sheets',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(edit_resp.status_code, status.HTTP_200_OK)
        prov_v3 = edit_resp.data['field_provenance']['germination_temperature_optimal']
        self.assertEqual(prov_v3['status'], 'reviewed')
        self.assertFalse(prov_v3['protected'])
        self.assertEqual(len(prov_v3['sources']), 2)
        self.assertTrue(prov_v3['moderator_reviewed'])

        # Moderator reverts back to curated_version -> restores BOTH values AND curated protection!
        revert_resp = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/revert/',
            {'version': curated_version, 'base_version': edit_resp.data['version']},
            format='json',
        )
        self.assertEqual(revert_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(revert_resp.data['germination_temperature_optimal_min_c'], 10.0)
        self.assertEqual(revert_resp.data['germination_temperature_optimal_max_c'], 20.0)
        restored_prov = revert_resp.data['field_provenance']['germination_temperature_optimal']
        self.assertEqual(restored_prov['status'], 'curated')
        self.assertTrue(restored_prov['protected'])
        self.assertEqual(restored_prov['sources'][0]['url'], PROSPECIE_SOURCE['url'])

        # Moderator can explicitly remove protection while keeping the citation, or clear it.
        unprotect = self.mod_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'base_version': revert_resp.data['version'],
                'field_provenance': {
                    'germination_temperature_optimal': {
                        'status': 'curated',
                        'protected': False,
                        'sources': [PROSPECIE_SOURCE],
                        'scope': 'Direct sowing; Central Europe',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(unprotect.status_code, status.HTTP_200_OK)
        self.assertFalse(
            unprotect.data['field_provenance']['germination_temperature_optimal']['protected'],
        )
        self.assertEqual(
            unprotect.data['field_provenance']['germination_temperature_optimal']['status'],
            'curated',
        )

        # Protecting an unverified community status is rejected.
        invalid_prot = self.mod_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'base_version': unprotect.data['version'],
                'field_provenance': {
                    'germination_temperature_optimal': {
                        'status': 'community',
                        'protected': True,
                        'sources': [SUPPLIER_SOURCE],
                    },
                },
            },
            format='json',
        )
        self.assertEqual(invalid_prot.status_code, status.HTTP_400_BAD_REQUEST)

    def test_revert_to_pre_provenance_revision_never_carries_stale_badge(self) -> None:
        # Version 1 was created before provenance was set (unverified).
        v1 = PublicCropRevision.objects.get(public_crop=self.spinach_general, version=1)
        self.assertEqual(v1.field_provenance, {})

        # Change value in v3 and curate it, then revert to unverified v1.
        updated = update_public_crop_directly(
            public_crop=self.spinach_general,
            user=self.moderator,
            data={'germination_days_min': 8, 'germination_days_max': 12},
            provenance_updates={
                'germination_days': {
                    'status': 'curated',
                    'protected': True,
                    'sources': [PROSPECIE_SOURCE],
                    'scope': '',
                },
            },
        )
        restored = restore_public_crop_version(
            public_crop=updated,
            user=self.moderator,
            version=1,
            base_version=updated.version,
        )
        # germination_days reverted from (8, 12) back to (6, 15) -> stale badge dropped!
        self.assertEqual(restored.germination_days_min, 6)
        self.assertNotIn('germination_days', restored.field_provenance)
        # germination_temperature_optimal did NOT change from v1 -> still preserved!
        self.assertIn('germination_temperature_optimal', restored.field_provenance)

    def test_non_moderator_restore_succeeds_when_only_unprotected_provenance_changes(
        self,
    ) -> None:
        updated = update_public_crop_directly(
            public_crop=self.spinach_general,
            user=self.moderator,
            data={'germination_days_min': 8, 'germination_days_max': 12},
            provenance_updates={
                'germination_days': {
                    'status': 'reviewed',
                    'protected': False,
                    'sources': [PROSPECIE_SOURCE],
                    'scope': '',
                },
            },
        )
        restored = restore_public_crop_version(
            public_crop=updated,
            user=self.trusted,
            version=1,
            base_version=updated.version,
        )
        self.assertEqual(restored.germination_days_min, 6)
        self.assertNotIn('germination_days', restored.field_provenance)

    def test_admin_api_token_1650_is_versioned_audited_and_ordinary_token_queues(self) -> None:
        admin_token, admin_raw = ProjectApiToken.create_token(
            project=self.project,
            user=self.superuser,
            name='Admin library curation token',
            scope=ProjectApiToken.SCOPE_WRITE,
            library_direct_edit=True,
        )
        _ = admin_token
        admin_client = APIClient()
        admin_client.credentials(HTTP_AUTHORIZATION=f'Bearer {admin_raw}')

        # Missing base_version is rejected (#1650).
        missing_base = admin_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'germination_days_min': 6,
                'germination_days_max': 14,
                'field_provenance': {
                    'germination_days': {
                        'status': 'curated',
                        'protected': True,
                        'sources': [PROSPECIE_SOURCE],
                        'scope': 'Admin API curation',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(missing_base.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing_base.data['code'], 'base_version_required')

        # With base_version, admin token updates value + provenance and audits origin_api.
        ok = admin_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'base_version': self.spinach_general.version,
                'germination_days_min': 6,
                'germination_days_max': 14,
                'field_provenance': {
                    'germination_days': {
                        'status': 'curated',
                        'protected': True,
                        'sources': [PROSPECIE_SOURCE],
                        'scope': 'Admin API curation',
                    },
                },
            },
            format='json',
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        self.assertTrue(ok.data['field_provenance']['germination_days']['protected'])
        latest_rev = self.spinach_general.revisions.order_by('-version').first()
        self.assertIsNotNone(latest_rev)
        self.assertTrue(latest_rev.origin_api)
        self.assertTrue(latest_rev.field_provenance['germination_days']['protected'])

        # Ordinary moderator PAT (library_direct_edit=False) queues and strips status/protected.
        mod_token, mod_raw = ProjectApiToken.create_token(
            project=self.project,
            user=self.moderator,
            name='Ordinary mod token',
            scope=ProjectApiToken.SCOPE_WRITE,
            library_direct_edit=False,
        )
        _ = mod_token
        mod_api_client = APIClient()
        mod_api_client.credentials(HTTP_AUTHORIZATION=f'Bearer {mod_raw}')
        queued = mod_api_client.patch(
            f'{PUBLIC_CROPS_URL}{self.spinach_general.id}/',
            {
                'base_version': ok.data['version'],
                'row_spacing_m': 0.28,
                'field_provenance': {
                    'row_spacing_m': {
                        'status': 'curated',
                        'protected': True,
                        'sources': [SUPPLIER_SOURCE],
                    },
                },
            },
            format='json',
        )
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED)
        self.assertEqual(
            queued.data['proposed_provenance']['row_spacing_m']['sources'][0]['url'],
            SUPPLIER_SOURCE['url'],
        )
        self.assertNotIn('status', queued.data['proposed_provenance']['row_spacing_m'])
        self.assertNotIn('protected', queued.data['proposed_provenance']['row_spacing_m'])

    def test_service_layer_blocks_non_moderator_direct_edit_and_restore_on_protected_group(
        self,
    ) -> None:
        with self.assertRaises(PublicCropProtectedFieldError):
            update_public_crop_directly(
                public_crop=self.spinach_general,
                user=self.trusted,
                data={'germination_temperature_optimal_min_c': 18.0},
            )
        # Moderator updates the protected group to a new curated range (v3).
        v3 = update_public_crop_directly(
            public_crop=self.spinach_general,
            user=self.moderator,
            data={'germination_temperature_optimal_min_c': 12.0},
            provenance_updates={
                'germination_temperature_optimal': {
                    'status': 'curated',
                    'protected': True,
                    'sources': [PROSPECIE_SOURCE],
                    'scope': 'Updated trial range',
                },
            },
        )
        # Non-moderator cannot bypass protection via restore to v2.
        with self.assertRaises(PublicCropProtectedFieldError):
            restore_public_crop_version(
                public_crop=v3,
                user=self.trusted,
                version=2,
            )


class SourceReferenceValidationTests(SimpleTestCase):
    """Contributor sources may be a kind alone or a link alone (#2629)."""

    def test_kind_only_source_is_accepted(self) -> None:
        self.assertEqual(
            validate_source_reference({'kind': 'community'}),
            {'url': '', 'title': '', 'kind': 'community', 'note': ''},
        )

    def test_link_only_source_is_accepted_with_default_kind(self) -> None:
        cleaned = validate_source_reference({'url': 'https://example.org/guide'})
        self.assertEqual(cleaned['url'], 'https://example.org/guide')
        self.assertEqual(cleaned['title'], '')
        self.assertEqual(cleaned['kind'], 'other')

    def test_source_without_kind_url_or_title_is_rejected(self) -> None:
        with self.assertRaises(ApiValidationError):
            validate_source_reference({'note': 'Only a note'})

    def test_invalid_kind_is_still_rejected(self) -> None:
        with self.assertRaises(ApiValidationError):
            validate_source_reference({'kind': 'unknown'})

    def test_kind_only_sources_of_different_kinds_are_not_deduplicated(self) -> None:
        cleaned = validate_sources([
            {'kind': 'community'}, {'kind': 'reference'}, {'kind': 'community'},
        ])
        self.assertEqual([source['kind'] for source in cleaned], ['community', 'reference'])
