"""Conflict-safe review and approval of crop-library change proposals (#2414)."""

from typing import Any

from django.db.models import F
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import PublicCrop, PublicCropChangeProposal
from farm.services.public_crop_proposals import (
    BASE_RECORDED,
    BASE_UNKNOWN,
    GROUP_ALREADY_APPLIED,
    GROUP_APPLY,
    GROUP_CONFLICT,
    GROUP_UNCHANGED,
    REVIEW_APPROVABLE,
    REVIEW_CONFLICT,
    REVIEW_IDENTITY_CONFLICT,
    REVIEW_UNKNOWN_BASE,
    review_change_proposal,
)
from farm.services.public_crops import update_public_crop_directly
from farm.tests.api_base import User

API = '/openfarmplanner/api/public-crops/'


class PublicCropProposalReviewTest(DRFAPITestCase):
    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='proposal-moderator', password='pw', is_active=True,
        )
        grant_established_trust(self.moderator)
        grant_public_library_moderator_access(self.moderator)
        self.client.force_authenticate(self.moderator)
        self.contributor = User.objects.create_user(
            username='proposal-contributor', password='pw', is_active=True,
        )
        self.contributor_client = APIClient()
        self.contributor_client.force_login(self.contributor)
        self.species = CropSpecies.objects.create(name='Spinach')

    def _entry(self, variety: str = '', **values: Any) -> PublicCrop:
        return PublicCrop.objects.create(
            name='Spinat', variety=variety, status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.moderator,
            growth_duration_days=50, harvest_duration_days=20, **values,
        )

    def _submit(
        self, entry: PublicCrop, data: dict[str, Any], **extra: Any,
    ) -> PublicCropChangeProposal:
        response = self.contributor_client.patch(
            f'{API}{entry.pk}/', {**data, **extra}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        return PublicCropChangeProposal.objects.get(pk=response.data['id'])

    def _edit(self, entry: PublicCrop, data: dict[str, Any]) -> PublicCrop:
        entry.refresh_from_db()
        return update_public_crop_directly(public_crop=entry, user=self.moderator, data=data)

    def _review(self, proposal: PublicCropChangeProposal) -> dict[str, Any]:
        response = self.client.get(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/review/',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _approve(self, proposal: PublicCropChangeProposal, **body: Any):
        proposal.refresh_from_db()
        payload = {
            'expected_version': proposal.public_crop.version,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
            **body,
        }
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/approve/',
            payload, format='json',
        )

    @staticmethod
    def _statuses(review: dict[str, Any]) -> dict[str, str]:
        return {group['key']: group['status'] for group in review['groups']}

    def test_newer_researched_values_block_the_approval_of_an_older_proposal(self):
        entry = self._entry()
        proposal = self._submit(entry, {
            'germination_days_min': 5, 'germination_days_max': 10, 'notes': 'Sow thinly.',
        })
        self.assertEqual(proposal.base_version, entry.version)
        self._edit(entry, {'germination_days_min': 7, 'germination_days_max': 14})
        entry.refresh_from_db()
        version = entry.version
        revisions = entry.revisions.count()

        review = self._review(proposal)
        response = self._approve(proposal)

        self.assertEqual(review['status'], REVIEW_CONFLICT)
        self.assertEqual(
            self._statuses(review), {'germination_days': GROUP_CONFLICT, 'notes': GROUP_APPLY},
        )
        group = next(group for group in review['groups'] if group['key'] == 'germination_days')
        self.assertEqual(group['base']['germination_days_min']['value'], None)
        self.assertEqual(group['current']['germination_days_min']['value'], 7)
        self.assertEqual(group['proposed']['germination_days_min'], 5)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'proposal_base_conflict')
        self.assertEqual(response.data['review']['status'], REVIEW_CONFLICT)
        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(
            (entry.germination_days_min, entry.germination_days_max, entry.notes), (7, 14, ''),
        )
        self.assertEqual((entry.version, entry.revisions.count()), (version, revisions))
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_an_unrelated_newer_edit_does_not_block_the_approval(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        self._edit(entry, {'growth_duration_days': 55})

        response = self._approve(proposal, review_note='Checked.')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual((entry.notes, entry.growth_duration_days), ('Sow thinly.', 55))
        revision = entry.revisions.order_by('-version').first()
        self.assertEqual((revision.version, revision.created_by), (entry.version, self.moderator))
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual((proposal.reviewed_by, proposal.review_note), (self.moderator, 'Checked.'))

    def test_unchanged_and_already_applied_groups_are_no_ops(self):
        entry = self._entry(notes='Old note')
        proposal = self._submit(entry, {'notes': 'New note', 'growth_duration_days': 50})
        self._edit(entry, {'notes': 'New note'})
        entry.refresh_from_db()
        version = entry.version

        review = self._review(proposal)
        response = self._approve(proposal)

        self.assertEqual(
            self._statuses(review),
            {'growth_duration_days': GROUP_UNCHANGED, 'notes': GROUP_ALREADY_APPLIED},
        )
        self.assertEqual(review['status'], REVIEW_APPROVABLE)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.version, version)

    def test_clearing_a_value_conflicts_with_a_newer_value(self):
        entry = self._entry(notes='Old note')
        cleared = self._submit(entry, {'notes': ''})
        self.assertEqual(self._statuses(self._review(cleared)), {'notes': GROUP_APPLY})

        self._edit(entry, {'notes': 'Newer note'})

        self.assertEqual(self._statuses(self._review(cleared)), {'notes': GROUP_CONFLICT})

    def test_a_range_is_judged_as_one_group(self):
        entry = self._entry(germination_days_min=5, germination_days_max=10)
        proposal = self._submit(entry, {'germination_days_max': 12})
        self._edit(entry, {'germination_days_min': 6})

        review = self._review(proposal)

        self.assertEqual(self._statuses(review), {'germination_days': GROUP_CONFLICT})
        self.assertEqual(
            review['groups'][0]['fields'], ['germination_days_min', 'germination_days_max'],
        )

    def test_a_variety_conflicts_when_the_value_it_inherits_changes(self):
        species_entry = self._entry(germination_days_min=5, germination_days_max=10)
        variety = self._entry(variety='Matador')
        proposal = self._submit(variety, {
            'germination_days_min': 6, 'germination_days_max': 12, 'notes': 'Bolts late.',
        })
        base = proposal.base_state['fields']['germination_days_min']
        self.assertEqual(
            (base['value'], base['effective'], base['inherited_from']),
            (None, 5, species_entry.pk),
        )
        self._edit(species_entry, {'notes': 'Unrelated species note.'})
        self.assertEqual(self._review(proposal)['status'], REVIEW_APPROVABLE)

        self._edit(species_entry, {'germination_days_min': 7, 'germination_days_max': 14})

        self.assertEqual(
            self._statuses(self._review(proposal)),
            {'germination_days': GROUP_CONFLICT, 'notes': GROUP_APPLY},
        )

    def test_a_changed_species_or_status_conflicts_with_every_group(self):
        other = CropSpecies.objects.create(name='Orache')
        for change in ({'crop_species': other}, {'status': PublicCrop.STATUS_WITHDRAWN}):
            with self.subTest(change=sorted(change)):
                entry = self._entry(variety=f'Context {sorted(change)[0]}')
                proposal = self._submit(entry, {'notes': 'Sow thinly.'})
                PublicCrop.objects.filter(pk=entry.pk).update(**change, version=F('version') + 1)
                proposal.refresh_from_db()

                review = review_change_proposal(proposal)

                self.assertEqual(
                    [(group.key, group.status) for group in review.groups],
                    [('notes', GROUP_CONFLICT)],
                )

    def test_an_approval_needs_the_reviewed_state(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        url = f'{API}{entry.pk}/change-proposals/{proposal.pk}/approve/'
        reviewed = {
            'expected_version': entry.version,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
        }

        missing = self.client.post(url, {}, format='json')
        malformed = self.client.post(
            url, {**reviewed, 'expected_proposal_updated_at': '2026-13-45T99:00'}, format='json',
        )
        self._edit(entry, {'growth_duration_days': 55})
        stale_entry = self.client.post(url, reviewed, format='json')
        entry.refresh_from_db()
        PublicCropChangeProposal.objects.get(pk=proposal.pk).save(update_fields=['updated_at'])
        stale_proposal = self.client.post(
            url, {**reviewed, 'expected_version': entry.version}, format='json',
        )

        self.assertEqual(
            (missing.status_code, missing.data['code']),
            (status.HTTP_400_BAD_REQUEST, 'review_state_required'),
        )
        self.assertEqual(malformed.status_code, status.HTTP_400_BAD_REQUEST, malformed.data)
        self.assertEqual(
            (stale_entry.status_code, stale_entry.data['code']),
            (status.HTTP_409_CONFLICT, 'proposal_review_stale'),
        )
        self.assertEqual(stale_entry.data['current_version'], entry.version)
        self.assertEqual(
            (stale_proposal.status_code, stale_proposal.data['code']),
            (status.HTTP_409_CONFLICT, 'proposal_review_stale'),
        )
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(self._approve(proposal).status_code, status.HTTP_200_OK)

    def test_a_proposal_without_a_recorded_base_needs_explicit_confirmation(self):
        entry = self._entry()
        legacy = PublicCropChangeProposal.objects.create(
            public_crop=entry, proposed_by=self.contributor, summary='Legacy proposal',
            proposed_data={'notes': 'Sow thinly.'},
        )

        review = self._review(legacy)
        unconfirmed = self._approve(legacy)
        confirmed = self._approve(legacy, review_against_current=True)

        self.assertEqual(
            (review['status'], review['base_status'], review['bulk_eligible']),
            (REVIEW_UNKNOWN_BASE, BASE_UNKNOWN, False),
        )
        self.assertEqual(
            (unconfirmed.status_code, unconfirmed.data['code']),
            (status.HTTP_409_CONFLICT, 'proposal_base_unknown'),
        )
        self.assertEqual(confirmed.status_code, status.HTTP_200_OK, confirmed.data)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Sow thinly.')

    def test_a_recorded_approvable_proposal_is_eligible_for_bulk_approval(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})

        review = review_change_proposal(proposal)

        self.assertEqual((review.status, review.base_status), (REVIEW_APPROVABLE, BASE_RECORDED))
        self.assertTrue(review.bulk_eligible)
        listed = self.client.get(f'{API}pending-change-proposals/')
        row = next(row for row in listed.data['results'] if row['id'] == proposal.pk)
        self.assertEqual(
            (row['public_crop_version'], row['base_version'], row['base_status']),
            (entry.version, entry.version, BASE_RECORDED),
        )

    def test_an_edit_of_an_older_version_keeps_that_version_as_its_base(self):
        entry = self._entry(notes='Old note')
        loaded_version = entry.version
        self._edit(entry, {'notes': 'Newer note'})

        proposal = self._submit(entry, {'notes': 'Contributor note'}, base_version=loaded_version)
        unknown = self.contributor_client.patch(
            f'{API}{entry.pk}/', {'notes': 'Other', 'base_version': loaded_version + 50},
            format='json',
        )

        self.assertEqual(proposal.base_version, loaded_version)
        self.assertEqual(proposal.base_state['fields']['notes']['value'], 'Old note')
        self.assertEqual(self._statuses(self._review(proposal)), {'notes': GROUP_CONFLICT})
        self.assertEqual(unknown.status_code, status.HTTP_409_CONFLICT, unknown.data)
        self.assertEqual(unknown.data['code'], 'stale_public_crop_version')

    def test_an_explicit_proposal_records_its_base(self):
        entry = self._entry()
        response = self.contributor_client.post(
            f'{API}{entry.pk}/change-proposals/',
            {'summary': 'Better notes', 'proposed_data': {'notes': 'Sow thinly.'}},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(
            (response.data['base_version'], response.data['base_status']),
            (entry.version, BASE_RECORDED),
        )

    def test_only_moderators_see_the_review(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})

        response = self.contributor_client.get(
            f'{API}{entry.pk}/change-proposals/{proposal.pk}/review/',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_a_taken_identity_still_blocks_a_new_publication(self):
        self._entry(variety='Matador')
        draft = PublicCrop.objects.create(
            name='Spinat', variety='Matador', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.contributor,
            growth_duration_days=50, harvest_duration_days=20,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New publish',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )

        review = self._review(proposal)
        response = self._approve(proposal)

        self.assertEqual(review['status'], REVIEW_IDENTITY_CONFLICT)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_DRAFT)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
