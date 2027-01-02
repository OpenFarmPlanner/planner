"""Deduplication and safe consolidation of crop-library contributions (#2416)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from unittest.mock import patch

from django.db import IntegrityError, transaction
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.models import PublicProfile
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
)
from farm.services.public_crop_proposal_dedupe import (
    OUTCOME_CREATED,
    OUTCOME_NO_OP,
    OUTCOME_UNCHANGED,
    OUTCOME_UPDATED,
    OUTCOME_WITHDRAWN,
    edit_dedupe_key,
    new_publish_dedupe_key,
    submit_edit_proposal,
)
from farm.services.public_crop_proposals import (
    approve_change_proposal,
    edit_proposal_base,
    reject_change_proposal,
    withdraw_change_proposal,
)
from farm.services.public_crops import update_public_crop_directly
from farm.tests.api_base import User
from notifications.models import Notification

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

CROPS_URL = '/openfarmplanner/api/crops/'
PUBLIC_CROPS_URL = '/openfarmplanner/api/public-crops/'
MY_CONTRIBUTIONS_URL = '/openfarmplanner/api/public-crops/my-contributions/'
MODERATION_QUEUE_URL = '/openfarmplanner/api/public-crops/moderation-queue/'


class ProposalDeduplicationTests(DRFAPITestCase):
    """Verify #2416 deduplication, consolidation, stale review invalidation, and UI flags."""

    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='dedupe-mod', email='mod@example.com', password='pw', is_active=True,
        )
        grant_established_trust(self.moderator)
        grant_public_library_moderator_access(self.moderator)
        PublicProfile.objects.create(
            user=self.moderator, public_display_name='Mod Ada',
        )

        self.contributor = User.objects.create_user(
            username='dedupe-contrib', email='contrib@example.com', password='pw', is_active=True,
        )
        PublicProfile.objects.create(
            user=self.contributor, public_display_name='Grower Ben',
        )

        self.other_contributor = User.objects.create_user(
            username='dedupe-other', email='other@example.com', password='pw', is_active=True,
        )
        PublicProfile.objects.create(
            user=self.other_contributor, public_display_name='Grower Clara',
        )

        self.project = Project.objects.create(name='Pilot Farm', slug='pilot-farm-dedupe')
        ProjectMembership.objects.create(
            user=self.contributor, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )
        self.other_project = Project.objects.create(
            name='Second Farm', slug='second-farm-dedupe',
        )
        ProjectMembership.objects.create(
            user=self.other_contributor,
            project=self.other_project,
            role=ProjectMembership.ROLE_ADMIN,
        )

        self.mod_client = APIClient()
        self.mod_client.force_authenticate(self.moderator)

        self.contrib_client = APIClient()
        self.contrib_client.force_authenticate(self.contributor)
        self.contrib_client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)

        self.other_client = APIClient()
        self.other_client.force_authenticate(self.other_contributor)
        self.other_client.defaults['HTTP_X_PROJECT_ID'] = str(self.other_project.pk)

        self.lettuce_species = CropSpecies.objects.create(name='Test Dedupe Salat')
        self.zucchini_species = CropSpecies.objects.create(name='Test Dedupe Zucchini')

    def _public_entry(
        self,
        *,
        species: CropSpecies | None = None,
        name: str = 'Salat',
        variety: str = '',
        **values: Any,
    ) -> PublicCrop:
        defaults: dict[str, Any] = {
            'name': name,
            'variety': variety,
            'status': PublicCrop.STATUS_PUBLISHED,
            'crop_species': species or self.lettuce_species,
            'created_by': self.moderator,
            'growth_duration_days': 50,
            'harvest_duration_days': 20,
            'distance_within_row_m': Decimal('0.30'),
            'expected_yield': Decimal('2.50'),
        }
        defaults.update(values)
        return PublicCrop.objects.create(**defaults)

    def _project_crop(
        self,
        *,
        project: Project | None = None,
        species: CropSpecies | None = None,
        name: str = 'Salat',
        variety: str = '',
        source_public_crop: PublicCrop | None = None,
        **values: Any,
    ) -> Crop:
        defaults: dict[str, Any] = {
            'project': project or self.project,
            'crop_species': species or self.lettuce_species,
            'name': name,
            'variety': variety,
            'source_public_crop': source_public_crop,
            'source_public_version': (
                source_public_crop.version if source_public_crop else None
            ),
            'growth_duration_days': 50,
            'harvest_duration_days': 20,
            'distance_within_row_m': Decimal('0.30'),
            'expected_yield': Decimal('2.50'),
        }
        defaults.update(values)
        return Crop.objects.create(**defaults)

    def test_five_lettuce_submissions_consolidate_preserving_yield_and_base(self) -> None:
        """Yield edit + 38 -> repeat 38 -> 40 -> 36 cm leaves ONE active proposal."""
        entry = self._public_entry(variety='Kopfsalat')

        # 1. Independent yield edit
        r1 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'expected_yield': Decimal('3.10')},
            summary='Yield update',
        )
        self.assertEqual(r1.outcome, OUTCOME_CREATED)
        assert r1.proposal is not None
        proposal_id = r1.proposal.pk
        self.assertEqual(r1.proposal.revision, 1)

        # 2. Spacing 38 cm (omits yield — yield MUST remain intact!)
        r2 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'distance_within_row_m': Decimal('0.38')},
            summary='Spacing 38 cm',
        )
        self.assertEqual(r2.outcome, OUTCOME_UPDATED)
        assert r2.proposal is not None
        self.assertEqual(r2.proposal.pk, proposal_id)
        self.assertEqual(r2.proposal.revision, 2)
        self.assertEqual(
            Decimal(str(r2.proposal.proposed_data['distance_within_row_m'])),
            Decimal('0.38'),
        )
        self.assertEqual(
            Decimal(str(r2.proposal.proposed_data['expected_yield'])),
            Decimal('3.10'),
        )

        # 3. Exact repeat 0.380 (canonical match) -> unchanged, revision stays 2!
        r3 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'distance_within_row_m': Decimal('0.380')},
            summary='Spacing 38 cm repeat',
        )
        self.assertEqual(r3.outcome, OUTCOME_UNCHANGED)
        assert r3.proposal is not None
        self.assertEqual(r3.proposal.pk, proposal_id)
        self.assertEqual(r3.proposal.revision, 2)

        # 4. Spacing 40 cm
        r4 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'distance_within_row_m': Decimal('0.40')},
            summary='Spacing 40 cm',
        )
        self.assertEqual(r4.outcome, OUTCOME_UPDATED)
        assert r4.proposal is not None
        self.assertEqual(r4.proposal.revision, 3)

        # 5. Spacing 36 cm
        r5 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'distance_within_row_m': Decimal('0.36')},
            summary='Spacing 36 cm',
        )
        self.assertEqual(r5.outcome, OUTCOME_UPDATED)
        assert r5.proposal is not None
        self.assertEqual(r5.proposal.pk, proposal_id)
        self.assertEqual(r5.proposal.revision, 4)
        self.assertEqual(
            Decimal(str(r5.proposal.proposed_data['distance_within_row_m'])),
            Decimal('0.36'),
        )
        self.assertEqual(
            Decimal(str(r5.proposal.proposed_data['expected_yield'])),
            Decimal('3.10'),
        )
        self.assertEqual(r5.proposal.base_version, 1)
        self.assertEqual(
            Decimal(str(r5.proposal.base_state['fields']['distance_within_row_m']['value'])),
            Decimal('0.30'),
        )
        self.assertEqual(
            Decimal(str(r5.proposal.base_state['fields']['expected_yield']['value'])),
            Decimal('2.50'),
        )
        # 1 created + 3 updated = 4 events recorded in consolidation_events.
        self.assertEqual(len(r5.proposal.consolidation_events), 4)

        # Only ONE pending proposal and ONE moderator notification exist.
        self.assertEqual(
            PublicCropChangeProposal.objects.filter(
                public_crop=entry, status=PublicCropChangeProposal.STATUS_PENDING,
            ).count(),
            1,
        )
        self.assertEqual(
            Notification.objects.filter(
                recipient=self.moderator,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
            ).count(),
            1,
        )

    def test_bijella_repeat_vs_little_gem_stays_separate(self) -> None:
        """Repeated Bijella edit stays one proposal while Little Gem is independent."""
        bijella = self._public_entry(variety='Bijella')
        little_gem = self._public_entry(variety='Little Gem')

        b1 = submit_edit_proposal(
            public_crop=bijella,
            user=self.contributor,
            data={'notes': 'Crisp butterhead'},
            summary='Bijella notes',
        )
        b2 = submit_edit_proposal(
            public_crop=bijella,
            user=self.contributor,
            data={'notes': '  Crisp butterhead  '},
            summary='Bijella notes repeat',
        )
        lg = submit_edit_proposal(
            public_crop=little_gem,
            user=self.contributor,
            data={'notes': 'Compact romaine'},
            summary='Little Gem notes',
        )

        self.assertEqual(b1.outcome, OUTCOME_CREATED)
        self.assertEqual(b2.outcome, OUTCOME_UNCHANGED)
        assert b1.proposal and b2.proposal and lg.proposal
        self.assertEqual(b1.proposal.pk, b2.proposal.pk)
        self.assertNotEqual(b1.proposal.pk, lg.proposal.pk)
        self.assertEqual(
            PublicCropChangeProposal.objects.filter(
                status=PublicCropChangeProposal.STATUS_PENDING,
            ).count(),
            2,
        )

    def test_canonical_noop_drops_without_creating_proposal_or_notification(self) -> None:
        """No-op values after canonical normalization create 0 proposals and 0 notifications."""
        entry = self._public_entry(
            variety='NoOpVar',
            distance_within_row_m=Decimal('0.38'),
            notes='Exact note',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
        )
        result = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={
                'distance_within_row_m': Decimal('0.380'),
                'notes': '  Exact note  ',
                'cultivation_types': ['pre_cultivation', 'direct_sowing'],
            },
            summary='No-op edit',
        )
        self.assertEqual(result.outcome, OUTCOME_NO_OP)
        self.assertIsNone(result.proposal)
        self.assertEqual(PublicCropChangeProposal.objects.count(), 0)
        self.assertEqual(Notification.objects.count(), 0)

    def test_repeating_the_taxonomy_fallback_botanical_name_is_a_noop(self) -> None:
        """A Latin name equal to the species' scientific name is not a contribution (#2420)."""
        self.lettuce_species.scientific_name = 'Lactuca sativa'
        self.lettuce_species.save()
        entry = self._public_entry(variety='FallbackVar')

        repeated = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'botanical_name': '  Lactuca   sativa '},
            summary='Repeat canonical name',
        )
        self.assertEqual(repeated.outcome, OUTCOME_NO_OP)
        self.assertEqual(PublicCropChangeProposal.objects.count(), 0)
        entry.refresh_from_db()
        self.assertEqual(entry.botanical_name, '')

        precise = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'botanical_name': 'Lactuca sativa var. capitata'},
            summary='More precise name',
        )
        self.assertEqual(precise.outcome, OUTCOME_CREATED)

    def test_taxonomy_fallback_does_not_hide_an_explicit_different_name(self) -> None:
        self.lettuce_species.scientific_name = 'Lactuca sativa'
        self.lettuce_species.save()
        entry = self._public_entry(
            variety='ExplicitVar', botanical_name='Lactuca sativa var. crispa',
        )

        result = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'botanical_name': 'Lactuca sativa'},
            summary='Back to the canonical name',
        )

        self.assertEqual(result.outcome, OUTCOME_CREATED)

    def test_species_entry_name_beats_the_taxonomy_fallback(self) -> None:
        self.lettuce_species.scientific_name = 'Lactuca sativa'
        self.lettuce_species.save()
        self._public_entry(botanical_name='Lactuca sativa var. longifolia')
        entry = self._public_entry(variety='InheritVar')

        result = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'botanical_name': 'Lactuca sativa'},
            summary='Canonical name',
        )

        self.assertEqual(result.outcome, OUTCOME_CREATED)

    def test_missing_scientific_name_stays_unknown(self) -> None:
        entry = self._public_entry(variety='NoTaxonomyVar')

        result = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'botanical_name': 'Lactuca sativa'},
            summary='First name',
        )

        self.assertEqual(result.outcome, OUTCOME_CREATED)

    def test_explicit_baseline_restoration_cancels_group_and_withdraws_when_empty(self) -> None:
        """Restoring a group to its baseline cancels it; cancelling the last withdraws proposal."""
        entry = self._public_entry(variety='RestoreTest')
        r1 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={
                'growth_duration_pre_cultivation_days': 65,
                'harvest_duration_days': 30,
            },
            summary='Two groups',
        )
        assert r1.proposal is not None

        # Restore growth_duration_days back to baseline 50 -> only harvest_duration_days remains.
        r2 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_pre_cultivation_days': 50},
            summary='Revert growth',
        )
        self.assertEqual(r2.outcome, OUTCOME_UPDATED)
        assert r2.proposal is not None
        self.assertNotIn('growth_duration_pre_cultivation_days', r2.proposal.proposed_data)
        self.assertEqual(r2.proposal.proposed_data['harvest_duration_days'], 30)
        self.assertEqual(r2.proposal.revision, 2)

        # Restore harvest_duration_days back to baseline 20 -> proposal cleanly withdrawn!
        r3 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'harvest_duration_days': 20},
            summary='Revert harvest',
        )
        self.assertEqual(r3.outcome, OUTCOME_WITHDRAWN)
        assert r3.proposal is not None
        r3.proposal.refresh_from_db()
        self.assertEqual(r3.proposal.status, PublicCropChangeProposal.STATUS_WITHDRAWN)
        self.assertIsNone(r3.proposal.active_dedupe_key)
        self.assertIsNotNone(r3.proposal.withdrawn_at)
        self.assertEqual(
            Notification.objects.filter(
                recipient=self.moderator,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
                is_read=False,
            ).count(),
            0,
        )

    def test_cross_contributor_isolation_and_no_silent_rebase(self) -> None:
        """Different contributors never merge; live edits never silently rebase existing base."""
        entry = self._public_entry(variety='LiveConflict')
        r_a1 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_pre_cultivation_days': 60},
            summary='A first',
        )
        r_b1 = submit_edit_proposal(
            public_crop=entry,
            user=self.other_contributor,
            data={'growth_duration_pre_cultivation_days': 62},
            summary='B first',
        )
        assert r_a1.proposal and r_b1.proposal
        self.assertNotEqual(r_a1.proposal.pk, r_b1.proposal.pk)

        # Moderator changes live growth_duration_days to 55 (version 2).
        update_public_crop_directly(
            public_crop=entry, user=self.moderator, data={GROWTH_FIELD: 55},
        )

        # Contributor A updates their value to 64 -> must NOT silently rebase onto 55!
        r_a2 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_pre_cultivation_days': 64},
            summary='A second',
        )
        self.assertEqual(r_a2.outcome, OUTCOME_UPDATED)
        assert r_a2.proposal is not None
        self.assertEqual(r_a2.proposal.pk, r_a1.proposal.pk)
        # Original baseline 50 is preserved so moderator review detects the conflict!
        self.assertEqual(
            r_a2.proposal.base_state['fields']['growth_duration_pre_cultivation_days']['value'], 50,
        )
        review_resp = self.mod_client.get(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{r_a2.proposal.pk}/review/',
        )
        self.assertEqual(review_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(review_resp.data['status'], 'conflict')
        self.assertEqual(review_resp.data['proposal_revision'], 2)

    def test_stale_review_invalidated_on_approve_and_reject(self) -> None:
        """Updating a pending proposal invalidates stale moderator approve AND reject calls."""
        entry = self._public_entry(variety='StaleCheck')
        r1 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 60},
            summary='Initial',
        )
        assert r1.proposal is not None
        stale_updated_at = r1.proposal.updated_at.isoformat()
        stale_revision = r1.proposal.revision

        # Contributor updates proposal -> revision 2 & strictly newer updated_at.
        r2 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 65},
            summary='Refined',
        )
        assert r2.proposal is not None
        self.assertEqual(r2.proposal.revision, 2)
        self.assertGreater(r2.proposal.updated_at, r1.proposal.updated_at)

        # Stale approve -> 409 proposal_review_stale
        approve_res = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{r1.proposal.pk}/approve/',
            {
                'expected_version': entry.version,
                'expected_proposal_updated_at': stale_updated_at,
                'expected_proposal_revision': stale_revision,
            },
            format='json',
        )
        self.assertEqual(approve_res.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(approve_res.data['code'], 'proposal_review_stale')

        # Stale reject -> 409 proposal_review_stale
        reject_res = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{r1.proposal.pk}/reject/',
            {
                'review_note': 'Old value',
                'expected_version': entry.version,
                'expected_proposal_updated_at': stale_updated_at,
                'expected_proposal_revision': stale_revision,
            },
            format='json',
        )
        self.assertEqual(reject_res.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(reject_res.data['code'], 'proposal_review_stale')

        # Fresh reject succeeds.
        r2.proposal.refresh_from_db()
        fresh_reject = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{r1.proposal.pk}/reject/',
            {
                'review_note': 'Fresh review',
                'expected_version': entry.version,
                'expected_proposal_updated_at': r2.proposal.updated_at.isoformat(),
                'expected_proposal_revision': r2.proposal.revision,
            },
            format='json',
        )
        self.assertEqual(fresh_reject.status_code, status.HTTP_200_OK)

    def test_new_publish_dedupes_same_source_crop_and_isolates_others(self) -> None:
        """Publishing the same project crop twice updates one draft; others stay separate."""
        crop = self._project_crop(
            species=self.zucchini_species,
            name='Zucchini',
            variety='Costata Romanesco',
            harvest_duration_days=70,
        )
        other_variety = self._project_crop(
            species=self.zucchini_species,
            name='Zucchini',
            variety='Black Beauty',
            harvest_duration_days=60,
        )
        other_user_crop = self._project_crop(
            project=self.other_project,
            species=self.zucchini_species,
            name='Zucchini',
            variety='Costata Romanesco',
            harvest_duration_days=68,
        )

        # First publish -> creates draft + proposal rev 1
        res1 = self.contrib_client.post(
            f'{CROPS_URL}{crop.pk}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.zucchini_species.pk,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertEqual(res1.status_code, status.HTTP_202_ACCEPTED, res1.data)
        self.assertEqual(res1.data['proposal_outcome'], OUTCOME_CREATED)
        proposal_id = res1.data['change_proposal']['id']
        draft_id = res1.data['change_proposal']['public_crop']

        # Preview shows pending_draft_proposal for the same crop.
        preview_res = self.contrib_client.get(
            f'{CROPS_URL}{crop.pk}/publish-public/preview/',
            {'crop_species_id': self.zucchini_species.pk, 'original_language_code': 'de'},
        )
        self.assertEqual(preview_res.status_code, status.HTTP_200_OK, preview_res.data)
        self.assertEqual(preview_res.data['pending_draft_proposal']['id'], proposal_id)

        # Edit local crop and publish again -> updates SAME draft & proposal in place!
        crop.harvest_duration_days = 74
        crop.save(update_fields=['harvest_duration_days', 'updated_at'])
        res2 = self.contrib_client.post(
            f'{CROPS_URL}{crop.pk}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.zucchini_species.pk,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertEqual(res2.status_code, status.HTTP_202_ACCEPTED, res2.data)
        self.assertEqual(res2.data['proposal_outcome'], OUTCOME_UPDATED)
        self.assertEqual(res2.data['change_proposal']['id'], proposal_id)
        self.assertEqual(res2.data['change_proposal']['revision'], 2)
        self.assertEqual(res2.data['change_proposal']['public_crop'], draft_id)
        self.assertEqual(
            PublicCrop.objects.get(pk=draft_id).harvest_duration_days, 74,
        )

        # Distinct variety by same contributor -> separate draft.
        res_other_var = self.contrib_client.post(
            f'{CROPS_URL}{other_variety.pk}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.zucchini_species.pk,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertEqual(res_other_var.status_code, status.HTTP_202_ACCEPTED, res_other_var.data)
        self.assertNotEqual(res_other_var.data['change_proposal']['id'], proposal_id)

        # Same identity by different contributor -> separate draft AND privacy-safe preview match.
        other_preview = self.other_client.get(
            f'{CROPS_URL}{other_user_crop.pk}/publish-public/preview/',
            {'crop_species_id': self.zucchini_species.pk, 'original_language_code': 'de'},
        )
        self.assertEqual(other_preview.status_code, status.HTTP_200_OK, other_preview.data)
        self.assertEqual(len(other_preview.data['pending_duplicates']), 1)
        # Must NOT leak private project or contributor identity!
        self.assertNotIn('source_project', other_preview.data['pending_duplicates'][0])
        self.assertNotIn('contributor', other_preview.data['pending_duplicates'][0])

        res_other_user = self.other_client.post(
            f'{CROPS_URL}{other_user_crop.pk}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.zucchini_species.pk,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertEqual(res_other_user.status_code, status.HTTP_202_ACCEPTED, res_other_user.data)
        other_proposal_id = res_other_user.data['change_proposal']['id']
        self.assertNotEqual(other_proposal_id, proposal_id)

        # Moderator sees pending_exact_identity merge candidate (can_merge=False) without leaking.
        mod_review = self.mod_client.get(
            f'{PUBLIC_CROPS_URL}{draft_id}/change-proposals/{proposal_id}/review/',
        )
        self.assertEqual(mod_review.status_code, status.HTTP_200_OK)
        candidates = mod_review.data['merge_candidates']
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]['proposal_id'], other_proposal_id)
        self.assertEqual(candidates[0]['match_reason'], 'pending_exact_identity')
        self.assertFalse(candidates[0]['can_merge'])
        self.assertEqual(candidates[0]['contributor']['display_name'], 'Grower Clara')
        self.assertNotIn('email', candidates[0])
        self.assertNotIn('source_project', candidates[0])

        # Contributor's own My Contributions detail MUST NOT expose other user's pending draft!
        my_detail = self.contrib_client.get(f'{MY_CONTRIBUTIONS_URL}{proposal_id}/')
        self.assertEqual(my_detail.status_code, status.HTTP_200_OK)
        self.assertEqual(my_detail.data['review']['merge_candidates'], [])

    def test_qa_2026_12_09_browser_sync_update_flow_and_serializer_flags(self) -> None:
        """Exact 2026-12-09 QA flow: 70 -> 72 -> 74 updates single pending proposal."""
        entry = self._public_entry(
            species=self.zucchini_species,
            name='Zucchini',
            variety='Costata Romanesco',
            harvest_duration_days=70,
            cultivation_type='pre_cultivation',
            cultivation_types=['pre_cultivation'],
        )
        imported = self.contrib_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/import/',
            {'mode': 'new'},
            format='json',
        )
        self.assertEqual(imported.status_code, status.HTTP_201_CREATED, imported.data)
        crop = Crop.objects.get(pk=imported.data['crop']['id'])
        crop.harvest_duration_days = 72
        crop.save(update_fields=['harvest_duration_days', 'updated_at'])

        # Step 1: submit 70 -> 72 via public-sync
        sync1 = self.contrib_client.post(
            f'{CROPS_URL}{crop.pk}/public-sync/',
            {
                'public_crop_id': entry.pk,
                'base_version': entry.version,
                'pull_fields': [],
                'push_fields': ['harvest_duration_days'],
                'accepted_public_library_terms': True,
            },
            format='json',
        )
        self.assertEqual(sync1.status_code, status.HTTP_200_OK, sync1.data)
        self.assertEqual(sync1.data['operation'], 'pending_moderation')
        self.assertEqual(sync1.data['proposal_outcome'], OUTCOME_CREATED)
        prop_id = sync1.data['change_proposal']['id']

        # Serialized crop now reports pending=True, has_updates=False.
        get1 = self.contrib_client.get(f'{CROPS_URL}{crop.pk}/')
        self.assertTrue(get1.data['public_change_proposal_pending'])
        self.assertFalse(get1.data['public_change_proposal_has_updates'])

        # Step 2: user edits locally 72 -> 74 -> has_updates flips to True!
        patch_res = self.contrib_client.patch(
            f'{CROPS_URL}{crop.pk}/',
            {'harvest_duration_days': 74},
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_res.data['public_change_proposal_pending'])
        self.assertTrue(patch_res.data['public_change_proposal_has_updates'])

        # Step 3: user submits 74 via public-sync -> updates SAME pending proposal!
        sync2 = self.contrib_client.post(
            f'{CROPS_URL}{crop.pk}/public-sync/',
            {
                'public_crop_id': entry.pk,
                'base_version': entry.version,
                'pull_fields': [],
                'push_fields': ['harvest_duration_days'],
            },
            format='json',
        )
        self.assertEqual(sync2.status_code, status.HTTP_200_OK, sync2.data)
        self.assertEqual(sync2.data['proposal_outcome'], OUTCOME_UPDATED)
        self.assertEqual(sync2.data['change_proposal']['id'], prop_id)
        self.assertEqual(sync2.data['change_proposal']['revision'], 2)
        self.assertEqual(
            sync2.data['change_proposal']['proposed_data']['harvest_duration_days'], 74,
        )

        # Only ONE pending proposal exists in the moderation queue.
        queue = self.mod_client.get(f'{PUBLIC_CROPS_URL}pending-change-proposals/')
        self.assertEqual(queue.status_code, status.HTTP_200_OK)
        self.assertEqual(queue.data['count'], 1)
        self.assertEqual(queue.data['results'][0]['id'], prop_id)
        self.assertEqual(queue.data['results'][0]['revision'], 2)

        # Serialized crop returns to pending=True, has_updates=False.
        get2 = self.contrib_client.get(f'{CROPS_URL}{crop.pk}/')
        self.assertTrue(get2.data['public_change_proposal_pending'])
        self.assertFalse(get2.data['public_change_proposal_has_updates'])

    def test_pending_cap_allows_updating_existing_proposal_but_blocks_new(self) -> None:
        """Updating an active proposal works even at the pending cap; new entries get 429."""
        entry1 = self._public_entry(variety='CapOne')
        entry2 = self._public_entry(variety='CapTwo')
        crop1 = self._project_crop(
            variety='CapOne', source_public_crop=entry1, growth_duration_days=55,
        )
        crop2 = self._project_crop(
            variety='CapTwo', source_public_crop=entry2, growth_duration_days=55,
        )

        with patch('django.conf.settings.PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER', 1):
            # 1st proposal hits cap of 1.
            s1 = self.contrib_client.post(
                f'{CROPS_URL}{crop1.pk}/public-sync/',
                {
                    'public_crop_id': entry1.pk,
                    'base_version': entry1.version,
                    'pull_fields': [],
                    'push_fields': ['growth_duration_days'],
                    'accepted_public_library_terms': True,
                },
                format='json',
            )
            self.assertEqual(s1.status_code, status.HTTP_200_OK, s1.data)

            # Updating existing proposal on entry1 MUST succeed despite cap == 1!
            crop1.growth_duration_days = 58
            crop1.save(update_fields=['growth_duration_days'])
            s1_update = self.contrib_client.post(
                f'{CROPS_URL}{crop1.pk}/public-sync/',
                {
                    'public_crop_id': entry1.pk,
                    'base_version': entry1.version,
                    'pull_fields': [],
                    'push_fields': ['growth_duration_days'],
                },
                format='json',
            )
            self.assertEqual(s1_update.status_code, status.HTTP_200_OK, s1_update.data)
            self.assertEqual(s1_update.data['proposal_outcome'], OUTCOME_UPDATED)

            # Submitting a brand-new proposal on entry2 MUST return 429.
            s2 = self.contrib_client.post(
                f'{CROPS_URL}{crop2.pk}/public-sync/',
                {
                    'public_crop_id': entry2.pk,
                    'base_version': entry2.version,
                    'pull_fields': [],
                    'push_fields': ['growth_duration_days'],
                },
                format='json',
            )
            self.assertEqual(s2.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
            self.assertEqual(s2.data['code'], 'pending_proposal_limit_exceeded')

    def _values_updated_at(
        self, proposal: PublicCropChangeProposal,
    ) -> tuple[str | None, str | None]:
        """The field as the contributor and as the moderation queue get it."""
        detail = self.contrib_client.get(
            f'{PUBLIC_CROPS_URL}my-contributions/{proposal.pk}/',
        )
        self.assertEqual(detail.status_code, status.HTTP_200_OK, detail.data)
        view = 'rejected' if detail.data['status'] == 'rejected' else 'pending'
        queue = self.mod_client.get(
            f'{PUBLIC_CROPS_URL}pending-change-proposals/?status={view}',
        )
        self.assertEqual(queue.status_code, status.HTTP_200_OK, queue.data)
        rows = queue.data['results'] if isinstance(queue.data, dict) else queue.data
        row = next((item for item in rows if item['id'] == proposal.pk), None)
        return detail.data['values_updated_at'], row and row['values_updated_at']

    def test_values_updated_at_follows_value_updates_only(self) -> None:
        """Set by each update, never by a rejection or a reopening (#3495)."""
        entry = self._public_entry(variety='UpdateDate')
        untouched = submit_edit_proposal(
            public_crop=self._public_entry(variety='Untouched'),
            user=self.contributor,
            data={'growth_duration_days': 60},
            summary='Initial',
        ).proposal
        assert untouched is not None
        first = submit_edit_proposal(
            public_crop=entry, user=self.contributor,
            data={'growth_duration_days': 60}, summary='Initial',
        ).proposal
        assert first is not None
        self.assertEqual(self._values_updated_at(first), (None, None))

        seen: list[str] = []
        for days in (61, 62):
            updated = submit_edit_proposal(
                public_crop=entry, user=self.contributor,
                data={'growth_duration_days': days}, summary='Refined',
            ).proposal
            assert updated is not None
            at = updated.consolidation_events[-1]['at']
            self.assertEqual(self._values_updated_at(updated), (at, at))
            seen.append(at)
        self.assertLess(seen[0], seen[1])

        for proposal in (first, untouched):
            proposal.refresh_from_db()
            url = f'{PUBLIC_CROPS_URL}{proposal.public_crop_id}/change-proposals/{proposal.pk}/'
            rejected = self.mod_client.post(f'{url}reject/', {}, format='json')
            self.assertEqual(rejected.status_code, status.HTTP_200_OK, rejected.data)
        self.assertEqual(self._values_updated_at(first)[0], seen[1])
        self.assertIsNone(self._values_updated_at(untouched)[0])
        reopened = self.mod_client.post(f'{url}reopen/', {}, format='json')
        self.assertEqual(reopened.status_code, status.HTTP_200_OK, reopened.data)
        self.assertIsNone(reopened.data['values_updated_at'])
        self.assertEqual(self._values_updated_at(untouched), (None, None))

    def test_values_updated_at_stays_empty_after_approval(self) -> None:
        entry = self._public_entry(variety='ApprovedUntouched')
        proposal = submit_edit_proposal(
            public_crop=entry, user=self.contributor,
            data={'growth_duration_days': 60}, summary='Initial',
        ).proposal
        assert proposal is not None
        approved = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{proposal.pk}/approve/',
            self._merge_reviewed_payload(entry, proposal), format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        self.assertEqual(self._values_updated_at(proposal)[0], None)

    def test_safe_moderator_merge_and_my_contributions_and_moderation_queue_parity(self) -> None:
        """Moderator can safely merge legacy same-contributor duplicates, never across users."""
        entry = self._public_entry(variety='LegacyMerge')
        base = edit_proposal_base(entry, {GROWTH_FIELD: 55, 'notes': 'Legacy'})
        target = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='First legacy',
            proposed_data={'growth_duration_pre_cultivation_days': 55},
            active_dedupe_key=edit_dedupe_key(self.contributor.pk, entry.pk),
            **base,
        )
        # Simulate legacy second pending row (active_dedupe_key=None as left by migration).
        duplicate = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Second legacy',
            proposed_data={'notes': 'Legacy note'},
            active_dedupe_key=None,
            **base,
        )
        other_user_prop = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.other_contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Other user',
            proposed_data={'notes': 'Other'},
            active_dedupe_key=edit_dedupe_key(self.other_contributor.pk, entry.pk),
            **base,
        )

        # Moderation queue detail & UI review both surface merge_candidates identically!
        mod_token_project = Project.objects.create(name='Mod Ops', slug='mod-ops-dedupe')
        ProjectMembership.objects.create(
            user=self.moderator, project=mod_token_project, role=ProjectMembership.ROLE_ADMIN,
        )
        _tok, raw = ProjectApiToken.create_token(
            user=self.moderator,
            project=mod_token_project,
            name='Mod Read',
            scope=ProjectApiToken.SCOPE_READ,
            library_moderation_read=True,
        )
        tok_client = APIClient()
        tok_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        q_detail = tok_client.get(f'{MODERATION_QUEUE_URL}{target.pk}/')
        ui_review = self.mod_client.get(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{target.pk}/review/',
        )
        self.assertEqual(q_detail.status_code, status.HTTP_200_OK)
        self.assertEqual(ui_review.status_code, status.HTTP_200_OK)
        # The token's candidates are the UI's, with a contributor label instead of a name (#2750).
        self.assertEqual(
            [
                {key: value for key, value in item.items() if key != 'contributor'}
                for item in q_detail.data['merge_candidates']
            ],
            [
                {key: value for key, value in item.items() if key != 'contributor'}
                for item in ui_review.data['merge_candidates']
            ],
        )
        by_id = {c['proposal_id']: c for c in q_detail.data['merge_candidates']}
        self.assertEqual(
            by_id[duplicate.pk]['contributor'], {'label': 'contributor_1', 'language': None},
        )
        self.assertEqual(
            by_id[other_user_prop.pk]['contributor'], {'label': 'contributor_2', 'language': None},
        )
        self.assertTrue(by_id[duplicate.pk]['can_merge'])
        self.assertEqual(by_id[duplicate.pk]['match_reason'], 'same_contributor_duplicate')
        self.assertFalse(by_id[other_user_prop.pk]['can_merge'])
        self.assertEqual(by_id[other_user_prop.pk]['match_reason'], 'same_entry_other_contributor')

        # Cross-contributor merge MUST be rejected (400).
        target.refresh_from_db()
        reviewed_payload = {
            'expected_version': entry.version,
            'expected_proposal_updated_at': target.updated_at.isoformat(),
            'expected_proposal_revision': target.revision,
        }
        bad_merge = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{target.pk}/merge/',
            {'source_proposal_id': other_user_prop.pk, **reviewed_payload},
            format='json',
        )
        self.assertEqual(bad_merge.status_code, status.HTTP_400_BAD_REQUEST)

        # Same-contributor merge succeeds and updates #2502 My Contributions!
        good_merge = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{target.pk}/merge/',
            {'source_proposal_id': duplicate.pk, **reviewed_payload},
            format='json',
        )
        self.assertEqual(good_merge.status_code, status.HTTP_200_OK, good_merge.data)
        self.assertEqual(good_merge.data['revision'], 2)
        target.refresh_from_db()
        self.assertEqual(
            good_merge.data['values_updated_at'], target.consolidation_events[-1]['at'],
        )
        self.assertEqual(good_merge.data['proposed_data'][GROWTH_FIELD], 55)
        self.assertEqual(good_merge.data['proposed_data']['notes'], 'Legacy note')

        duplicate.refresh_from_db()
        self.assertEqual(duplicate.status, PublicCropChangeProposal.STATUS_MERGED)
        self.assertEqual(duplicate.merged_into_id, target.pk)

        my_list = self.contrib_client.get(f'{MY_CONTRIBUTIONS_URL}?status=all')
        self.assertEqual(my_list.status_code, status.HTTP_200_OK)
        merged_row = next(r for r in my_list.data['results'] if r['id'] == duplicate.pk)
        self.assertEqual(merged_row['status'], 'merged')
        self.assertEqual(merged_row['merged_into']['id'], target.pk)

    def test_unique_constraint_enforces_single_pending_key_and_allows_resubmission(self) -> None:
        """Partial UniqueConstraint blocks duplicate active keys and releases on terminal state."""
        entry = self._public_entry(variety='ResubmitVar')
        r1 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 55},
            summary='First',
        )
        assert r1.proposal is not None

        # Direct DB insert with the same active_dedupe_key fails with IntegrityError.
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                PublicCropChangeProposal.objects.create(
                    public_crop=entry,
                    proposed_by=self.contributor,
                    kind=PublicCropChangeProposal.KIND_EDIT,
                    status=PublicCropChangeProposal.STATUS_PENDING,
                    proposed_data={'growth_duration_days': 56},
                    active_dedupe_key=r1.proposal.active_dedupe_key,
                )

        # After withdraw, reject, and approve, resubmission succeeds cleanly.
        withdraw_change_proposal(proposal_id=r1.proposal.pk, user=self.contributor)
        r2 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 57},
            summary='After withdraw',
        )
        assert r2.proposal is not None
        self.assertEqual(r2.outcome, OUTCOME_CREATED)

        reject_change_proposal(
            public_crop=entry,
            proposal_id=r2.proposal.pk,
            user=self.moderator,
            review_note='Try again',
        )
        r3 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 58},
            summary='After reject',
        )
        assert r3.proposal is not None
        self.assertEqual(r3.outcome, OUTCOME_CREATED)

        r3.proposal.refresh_from_db()
        approve_change_proposal(
            public_crop=entry,
            proposal_id=r3.proposal.pk,
            user=self.moderator,
            expected_version=entry.version,
            expected_proposal_updated_at=r3.proposal.updated_at.isoformat(),
            expected_proposal_revision=r3.proposal.revision,
        )
        entry.refresh_from_db()
        r4 = submit_edit_proposal(
            public_crop=entry,
            user=self.contributor,
            data={'growth_duration_days': 62},
            summary='After approve',
        )
        assert r4.proposal is not None
        self.assertEqual(r4.outcome, OUTCOME_CREATED)
        self.assertEqual(r4.proposal.base_version, entry.version)

    def _merge_reviewed_payload(
        self, entry: PublicCrop, target: PublicCropChangeProposal,
    ) -> dict[str, Any]:
        entry.refresh_from_db()
        target.refresh_from_db()
        return {
            'expected_version': entry.version,
            'expected_proposal_updated_at': target.updated_at.isoformat(),
            'expected_proposal_revision': target.revision,
        }

    def test_merge_legacy_edit_proposals_when_third_sibling_holds_dedupe_key(self) -> None:
        """Merging two keyless legacy edits succeeds when a third sibling holds the key (#2760)."""
        entry = self._public_entry(variety='ThreeLegacyEdit')
        expected_key = edit_dedupe_key(self.contributor.pk, entry.pk)

        prop_a = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Legacy A',
            proposed_data={'growth_duration_pre_cultivation_days': 55},
            base_version=None,
            base_state={},
            active_dedupe_key=None,
        )
        prop_b = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Legacy B',
            proposed_data={'notes': 'From B'},
            base_version=None,
            base_state={},
            active_dedupe_key=None,
        )
        prop_c = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Legacy C (newest, holds key)',
            proposed_data={'harvest_duration_days': 25},
            base_version=None,
            base_state={},
            active_dedupe_key=expected_key,
        )

        # Merge A <- B while C still holds active_dedupe_key.
        resp1 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{prop_a.pk}/merge/',
            {
                'source_proposal_id': prop_b.pk,
                **self._merge_reviewed_payload(entry, prop_a),
            },
            format='json',
        )
        self.assertEqual(resp1.status_code, status.HTTP_200_OK, resp1.data)
        self.assertEqual(resp1.data['proposed_data']['growth_duration_pre_cultivation_days'], 55)
        self.assertEqual(resp1.data['proposed_data']['notes'], 'From B')

        prop_a.refresh_from_db()
        prop_b.refresh_from_db()
        prop_c.refresh_from_db()
        self.assertEqual(prop_b.status, PublicCropChangeProposal.STATUS_MERGED)
        self.assertEqual(prop_b.merged_into_id, prop_a.pk)
        self.assertIsNone(prop_b.active_dedupe_key)
        self.assertIsNone(prop_a.active_dedupe_key)
        self.assertEqual(prop_c.active_dedupe_key, expected_key)
        keyed_pending = list(
            PublicCropChangeProposal.objects.filter(
                public_crop=entry,
                proposed_by=self.contributor,
                status=PublicCropChangeProposal.STATUS_PENDING,
                active_dedupe_key__isnull=False,
            ).values_list('pk', 'active_dedupe_key')
        )
        self.assertEqual(keyed_pending, [(prop_c.pk, expected_key)])

        # Merging C into A afterward releases C's key and assigns it to A.
        resp2 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{prop_a.pk}/merge/',
            {
                'source_proposal_id': prop_c.pk,
                **self._merge_reviewed_payload(entry, prop_a),
            },
            format='json',
        )
        self.assertEqual(resp2.status_code, status.HTTP_200_OK, resp2.data)
        self.assertEqual(resp2.data['proposed_data']['harvest_duration_days'], 25)

        prop_a.refresh_from_db()
        prop_c.refresh_from_db()
        self.assertEqual(prop_c.status, PublicCropChangeProposal.STATUS_MERGED)
        self.assertIsNone(prop_c.active_dedupe_key)
        self.assertEqual(prop_a.active_dedupe_key, expected_key)
        keyed_after = list(
            PublicCropChangeProposal.objects.filter(
                public_crop=entry,
                proposed_by=self.contributor,
                status=PublicCropChangeProposal.STATUS_PENDING,
                active_dedupe_key__isnull=False,
            ).values_list('pk', 'active_dedupe_key')
        )
        self.assertEqual(keyed_after, [(prop_a.pk, expected_key)])

    def test_merge_legacy_edit_proposals_transfers_or_claims_dedupe_key(self) -> None:
        """Target gets the key when source holds it, target holds it, or neither holds it."""
        # Case 1: source holds the key, target is keyless (no third sibling).
        entry1 = self._public_entry(variety='SourceHoldsKey')
        key1 = edit_dedupe_key(self.contributor.pk, entry1.pk)
        target1 = PublicCropChangeProposal.objects.create(
            public_crop=entry1,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Target keyless',
            proposed_data={'growth_duration_days': 55},
            active_dedupe_key=None,
        )
        source1 = PublicCropChangeProposal.objects.create(
            public_crop=entry1,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Source keyed',
            proposed_data={'notes': 'From source'},
            active_dedupe_key=key1,
        )
        resp1 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry1.pk}/change-proposals/{target1.pk}/merge/',
            {
                'source_proposal_id': source1.pk,
                **self._merge_reviewed_payload(entry1, target1),
            },
            format='json',
        )
        self.assertEqual(resp1.status_code, status.HTTP_200_OK, resp1.data)
        target1.refresh_from_db()
        source1.refresh_from_db()
        self.assertEqual(target1.active_dedupe_key, key1)
        self.assertIsNone(source1.active_dedupe_key)

        # Case 2: target already holds the key while another keyless sibling exists.
        entry2 = self._public_entry(variety='TargetHoldsKey')
        key2 = edit_dedupe_key(self.contributor.pk, entry2.pk)
        target2 = PublicCropChangeProposal.objects.create(
            public_crop=entry2,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Target keyed',
            proposed_data={'growth_duration_days': 60},
            active_dedupe_key=key2,
        )
        source2 = PublicCropChangeProposal.objects.create(
            public_crop=entry2,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Source keyless',
            proposed_data={'notes': 'From source 2'},
            active_dedupe_key=None,
        )
        sibling2 = PublicCropChangeProposal.objects.create(
            public_crop=entry2,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Sibling keyless',
            proposed_data={'harvest_duration_days': 30},
            active_dedupe_key=None,
        )
        resp2 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry2.pk}/change-proposals/{target2.pk}/merge/',
            {
                'source_proposal_id': source2.pk,
                **self._merge_reviewed_payload(entry2, target2),
            },
            format='json',
        )
        self.assertEqual(resp2.status_code, status.HTTP_200_OK, resp2.data)
        target2.refresh_from_db()
        sibling2.refresh_from_db()
        self.assertEqual(target2.active_dedupe_key, key2)
        self.assertIsNone(sibling2.active_dedupe_key)

        # Case 3: no pending sibling holds the key yet -> target claims it.
        entry3 = self._public_entry(variety='NoKeyHeld')
        key3 = edit_dedupe_key(self.contributor.pk, entry3.pk)
        target3 = PublicCropChangeProposal.objects.create(
            public_crop=entry3,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Target none',
            proposed_data={'growth_duration_days': 65},
            active_dedupe_key=None,
        )
        source3 = PublicCropChangeProposal.objects.create(
            public_crop=entry3,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Source none',
            proposed_data={'notes': 'From source 3'},
            active_dedupe_key=None,
        )
        resp3 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{entry3.pk}/change-proposals/{target3.pk}/merge/',
            {
                'source_proposal_id': source3.pk,
                **self._merge_reviewed_payload(entry3, target3),
            },
            format='json',
        )
        self.assertEqual(resp3.status_code, status.HTTP_200_OK, resp3.data)
        target3.refresh_from_db()
        self.assertEqual(target3.active_dedupe_key, key3)

    def test_merge_legacy_new_publish_proposals_preserves_single_dedupe_key(self) -> None:
        """Merging legacy new-publish drafts respects a third keyed sibling and transfers later."""
        crop = self._project_crop(variety='LegacyDraft')
        expected_key = new_publish_dedupe_key(
            user_id=self.contributor.pk,
            source_crop_id=crop.pk,
            publish_as_general=False,
        )

        def _make_draft(key: str | None) -> PublicCropChangeProposal:
            draft = self._public_entry(
                variety='LegacyDraft',
                status=PublicCrop.STATUS_DRAFT,
                created_by=self.contributor,
                version=1,
            )
            return PublicCropChangeProposal.objects.create(
                public_crop=draft,
                source_project=self.project,
                source_crop=crop,
                proposed_by=self.contributor,
                kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
                summary='Legacy draft',
                proposed_data={'_source_crop_id': crop.pk, '_publish_as_general': False},
                active_dedupe_key=key,
            )

        prop_a = _make_draft(None)
        prop_b = _make_draft(None)
        prop_c = _make_draft(expected_key)

        resp1 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{prop_a.public_crop_id}/change-proposals/{prop_a.pk}/merge/',
            {
                'source_proposal_id': prop_b.pk,
                **self._merge_reviewed_payload(prop_a.public_crop, prop_a),
            },
            format='json',
        )
        self.assertEqual(resp1.status_code, status.HTTP_200_OK, resp1.data)
        prop_a.refresh_from_db()
        prop_b.refresh_from_db()
        prop_c.refresh_from_db()
        self.assertEqual(prop_b.status, PublicCropChangeProposal.STATUS_MERGED)
        self.assertIsNone(prop_a.active_dedupe_key)
        self.assertEqual(prop_c.active_dedupe_key, expected_key)

        resp2 = self.mod_client.post(
            f'{PUBLIC_CROPS_URL}{prop_a.public_crop_id}/change-proposals/{prop_a.pk}/merge/',
            {
                'source_proposal_id': prop_c.pk,
                **self._merge_reviewed_payload(prop_a.public_crop, prop_a),
            },
            format='json',
        )
        self.assertEqual(resp2.status_code, status.HTTP_200_OK, resp2.data)
        prop_a.refresh_from_db()
        prop_c.refresh_from_db()
        self.assertEqual(prop_c.status, PublicCropChangeProposal.STATUS_MERGED)
        self.assertIsNone(prop_c.active_dedupe_key)
        self.assertEqual(prop_a.active_dedupe_key, expected_key)

    def test_merge_unexpected_dedupe_integrity_error_returns_409(self) -> None:
        """A remaining dedupe-key IntegrityError during merge maps to HTTP 409, not 500 (#2760)."""
        entry = self._public_entry(variety='MergeConflict409')
        target = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Target',
            proposed_data={'growth_duration_days': 55},
            active_dedupe_key=None,
        )
        source = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Source',
            proposed_data={'notes': 'Conflict'},
            active_dedupe_key=None,
        )

        original_save = PublicCropChangeProposal.save
        for error_message in (
            'duplicate key value violates unique constraint '
            '"unique_pending_crop_proposal_dedupe_key"',
            'UNIQUE constraint failed: farm_publiccropchangeproposal.active_dedupe_key',
        ):
            def _save_raising(
                instance: PublicCropChangeProposal,
                *args: Any,
                _message: str = error_message,
                **kwargs: Any,
            ) -> Any:
                if instance.pk == target.pk:
                    raise IntegrityError(_message)
                return original_save(instance, *args, **kwargs)

            with patch.object(PublicCropChangeProposal, 'save', autospec=True) as mock_save:
                mock_save.side_effect = _save_raising
                resp = self.mod_client.post(
                    f'{PUBLIC_CROPS_URL}{entry.pk}/change-proposals/{target.pk}/merge/',
                    {
                        'source_proposal_id': source.pk,
                        **self._merge_reviewed_payload(entry, target),
                    },
                    format='json',
                )
            self.assertEqual(resp.status_code, status.HTTP_409_CONFLICT, resp.data)
            self.assertEqual(resp.data['code'], 'proposal_merge_conflict')
            target.refresh_from_db()
            source.refresh_from_db()
            self.assertEqual(source.status, PublicCropChangeProposal.STATUS_PENDING)
            self.assertEqual(target.revision, 1)
