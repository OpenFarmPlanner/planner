"""Review of crop-library change proposals.

Conflict-safe approval (#2414), feedback to the contributor (#2422) and
field-group decisions (#2415).
"""

from typing import Any

from django.db.models import F
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.models import UserProjectSettings
from accounts.trust import grant_established_trust
from crops.models import CropSpecies, CropSpeciesTranslation
from crops.permissions import grant_public_library_moderator_access
from farm.crops.serializers.public import PublicCropChangeProposalSerializer
from farm.models import (
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
)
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
    REVIEW_NOTE_MAX_LENGTH,
    REVIEW_UNKNOWN_BASE,
    edit_proposal_base,
    review_change_proposal,
)
from farm.services.public_crops import update_public_crop_directly
from farm.tests.api_base import User
from notifications.models import Notification

API = '/openfarmplanner/api/public-crops/'


class ProposalReviewCase(DRFAPITestCase):
    """A moderator, a contributor and the requests of the review tests."""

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

    def _submit(self, entry: PublicCrop, data: dict[str, Any]) -> PublicCropChangeProposal:
        """Queue the contributor's edit as their project-crop contribution would (#2417).

        Ordinary accounts no longer reach the direct editor; their edits arrive
        through `publish-public` / `public-sync`, which validate the values and
        record the entry's current version as the proposal's base.
        """
        serializer = PublicCropChangeProposalSerializer(
            data={'summary': 'Contribution', 'proposed_data': data},
            context={'public_crop': entry},
        )
        serializer.is_valid(raise_exception=True)
        entry.refresh_from_db()
        return serializer.save(
            public_crop=entry, proposed_by=self.contributor,
            kind=PublicCropChangeProposal.KIND_EDIT,
            **edit_proposal_base(entry, serializer.validated_data['proposed_data']),
        )

    def _moderator_token_client(self) -> APIClient:
        """A moderator's project token: its edits are still queued for review."""
        project = Project.objects.create(name='Moderator farm', slug='moderator-farm')
        ProjectMembership.objects.create(
            user=self.moderator, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator, project=project, name='Review', scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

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


class PublicCropProposalReviewTest(ProposalReviewCase):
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

        token_client = self._moderator_token_client()
        response = token_client.patch(
            f'{API}{entry.pk}/', {'notes': 'Contributor note', 'base_version': loaded_version},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        proposal = PublicCropChangeProposal.objects.get(pk=response.data['id'])
        unknown = token_client.patch(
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
        body = {'summary': 'Better notes', 'proposed_data': {'notes': 'Sow thinly.'}}
        refused = self.contributor_client.post(
            f'{API}{entry.pk}/change-proposals/', body, format='json',
        )
        response = self.client.post(f'{API}{entry.pk}/change-proposals/', body, format='json')

        self.assertEqual(refused.status_code, status.HTTP_403_FORBIDDEN, refused.data)
        self.assertEqual(refused.data['code'], 'library_editor_moderator_required')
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


class PublicCropProposalFeedbackTest(DRFAPITestCase):
    """The moderator's note reaches the contributor with the decision (#2422)."""

    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='feedback-moderator', password='pw', is_active=True,
        )
        grant_established_trust(self.moderator)
        grant_public_library_moderator_access(self.moderator)
        self.client.force_authenticate(self.moderator)
        self.contributor = User.objects.create_user(
            username='feedback-contributor', password='pw', is_active=True,
        )
        self.contributor_client = APIClient()
        self.contributor_client.force_authenticate(self.contributor)
        self.bystander = User.objects.create_user(
            username='feedback-bystander', password='pw', is_active=True,
        )
        self.bystander_client = APIClient()
        self.bystander_client.force_authenticate(self.bystander)
        self.entry = PublicCrop.objects.create(
            name='Spinat', variety='Matador', status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator, growth_duration_days=50, harvest_duration_days=20,
        )

    def _proposal(self, **values: Any) -> PublicCropChangeProposal:
        return PublicCropChangeProposal.objects.create(
            public_crop=self.entry, proposed_by=self.contributor, summary='Change notes',
            **{'proposed_data': {'notes': 'Sow thinly.'}, **values},
        )

    def _reject(self, proposal: PublicCropChangeProposal, payload: dict[str, Any]):
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            payload, format='json',
        )

    def _approve(self, proposal: PublicCropChangeProposal, **body: Any):
        proposal.refresh_from_db()
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/approve/',
            {
                'expected_version': proposal.public_crop.version,
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
                'review_against_current': True,
                **body,
            },
            format='json',
        )

    def _notifications(self, client: APIClient) -> list[dict[str, Any]]:
        response = client.get('/openfarmplanner/api/notifications/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['results']

    def test_a_rejection_reaches_the_contributor_with_the_note(self):
        proposal = self._proposal()

        response = self._reject(proposal, {'review_note': '  Please cite a source.\nThanks!  '})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['review_note'], 'Please cite a source.\nThanks!')
        [notification] = self._notifications(self.contributor_client)
        self.assertEqual(
            notification['notification_type'],
            Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        )
        self.assertEqual(notification['context'], {
            'name': 'Spinat (Matador)',
            'status': PublicCropChangeProposal.STATUS_REJECTED,
            'kind': PublicCropChangeProposal.KIND_EDIT,
            'proposal': str(proposal.pk),
            'review_note': 'Please cite a source.\nThanks!',
        })
        self.assertEqual(
            (notification['target_type'], notification['target_id']),
            (Notification.TARGET_PUBLIC_CROP, self.entry.pk),
        )
        self.assertEqual(self._notifications(self.bystander_client), [])

    def test_the_crop_is_named_in_the_contributors_language(self):
        species = CropSpecies.objects.create(name='Spinacia oleracea')
        CropSpeciesTranslation.objects.create(
            species=species, language_code='de', common_name='Spinat',
        )
        CropSpeciesTranslation.objects.create(
            species=species, language_code='en', common_name='Spinach',
        )
        self.entry.crop_species = species
        self.entry.save(update_fields=['crop_species'])
        UserProjectSettings.objects.create(user=self.contributor, ui_language='en')

        self._reject(self._proposal(), {'review_note': 'Please cite a source.'})

        [notification] = self._notifications(self.contributor_client)
        self.assertEqual(notification['context']['name'], 'Spinach (Matador)')

    def test_an_approval_carries_its_note_and_a_blank_note_is_left_out(self):
        noted = self._proposal()
        silent = self._proposal(proposed_data={'growth_duration_days': 55})

        noted_response = self._approve(noted, review_note='Thanks, checked against the catalogue.')
        silent_response = self._approve(silent, review_note='   ')

        self.assertEqual(noted_response.status_code, status.HTTP_200_OK, noted_response.data)
        self.assertEqual(silent_response.status_code, status.HTTP_200_OK, silent_response.data)
        contexts = {
            item['context']['proposal']: item['context']
            for item in self._notifications(self.contributor_client)
        }
        self.assertEqual(
            contexts[str(noted.pk)]['review_note'], 'Thanks, checked against the catalogue.',
        )
        self.assertEqual(
            contexts[str(noted.pk)]['status'], PublicCropChangeProposal.STATUS_APPROVED,
        )
        self.assertNotIn('review_note', contexts[str(silent.pk)])
        silent.refresh_from_db()
        self.assertEqual(silent.review_note, '')

    def test_a_rejected_new_publication_explains_itself_without_a_dead_link(self):
        self.entry.status = PublicCrop.STATUS_DRAFT
        self.entry.save(update_fields=['status'])
        proposal = self._proposal(
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )

        response = self._reject(proposal, {'review_note': 'This variety already exists.'})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.status, PublicCrop.STATUS_REMOVED)
        [notification] = self._notifications(self.contributor_client)
        self.assertEqual(notification['context']['kind'], PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(notification['context']['review_note'], 'This variety already exists.')
        self.assertEqual((notification['target_type'], notification['target_id']), ('', None))

    def test_an_invalid_note_changes_nothing(self):
        proposal = self._proposal()
        too_long = 'x' * (REVIEW_NOTE_MAX_LENGTH + 1)
        cases = {
            'not text': ({'review_note': 42}, 'invalid_review_note'),
            'object': ({'review_note': {'text': 'Hi'}}, 'invalid_review_note'),
            'too long': ({'review_note': too_long}, 'review_note_too_long'),
        }
        for label, (payload, code) in cases.items():
            with self.subTest(label):
                responses = (self._reject(proposal, payload), self._approve(proposal, **payload))
                for response in responses:
                    self.assertEqual(
                        response.status_code, status.HTTP_400_BAD_REQUEST, response.data,
                    )
                    self.assertEqual(response.data['code'], code)
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertFalse(Notification.objects.exists())

        response = self._reject(proposal, {'review_note': 'x' * REVIEW_NOTE_MAX_LENGTH})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_a_decided_proposal_is_not_decided_or_notified_twice(self):
        proposal = self._proposal()
        self.assertEqual(self._reject(proposal, {'review_note': 'First.'}).status_code, 200)

        repeated = self._reject(proposal, {'review_note': 'Second.'})
        approved = self._approve(proposal, review_note='Third.')

        for response in (repeated, approved):
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
            self.assertEqual(response.data['code'], 'proposal_not_pending')
        proposal.refresh_from_db()
        self.assertEqual(proposal.review_note, 'First.')
        self.assertEqual(Notification.objects.filter(recipient=self.contributor).count(), 1)

    def test_the_entry_proposal_list_shows_others_nothing_of_a_proposal(self):
        proposal = self._proposal()
        self._reject(proposal, {'review_note': 'Private feedback.'})
        url = f'{API}{self.entry.pk}/change-proposals/'

        listed = {
            'moderator': self.client.get(url),
            'contributor': self.contributor_client.get(url),
            'bystander': self.bystander_client.get(url),
        }

        for response in listed.values():
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual([item['id'] for item in listed['moderator'].data], [proposal.pk])
        self.assertEqual(
            [item['review_note'] for item in listed['contributor'].data], ['Private feedback.'],
        )
        self.assertEqual(listed['bystander'].data, [])


class PublicCropFieldGroupReviewTest(ProposalReviewCase):
    """A moderator decides each field group of a proposal on its own (#2415)."""

    def _decide(
        self, proposal: PublicCropChangeProposal, decisions: dict[str, str | tuple[str, str]],
        **body: Any,
    ):
        group_decisions = []
        for group, decision in decisions.items():
            verdict, note = decision if isinstance(decision, tuple) else (decision, '')
            group_decisions.append({'group': group, 'decision': verdict, 'note': note})
        return self._approve(proposal, group_decisions=group_decisions, **body)

    def _new_variety(self, **values: Any) -> tuple[PublicCrop, PublicCropChangeProposal]:
        draft = PublicCrop.objects.create(
            name='Spinat', variety='Matador', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.contributor, **values,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New publish',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )
        return draft, proposal

    def test_a_moderator_accepts_only_the_botanical_name_of_a_tomato_proposal(self):
        tomato = CropSpecies.objects.create(name='Tomato')
        entry = PublicCrop.objects.create(
            name='Tomate', status=PublicCrop.STATUS_PUBLISHED, crop_species=tomato,
            created_by=self.moderator, distance_within_row_m=0.5, row_spacing_m=0.8,
        )
        proposal = self._submit(entry, {
            'distance_within_row_m': 0.4, 'row_spacing_m': 0.7,
            'botanical_name': 'Solanum lycopersicum',
        })
        version = entry.version

        review = self._review(proposal)
        response = self._decide(proposal, {
            'botanical_name': 'accept',
            'distance_within_row_m': ('reject', 'Keep the tested spacing.'),
            'row_spacing_m': ('reject', 'Keep the tested spacing.'),
        }, review_note='Thanks for the name.')

        groups = {group['key']: group for group in review['groups']}
        self.assertEqual(groups['botanical_name']['changes'], {'botanical_name': 'added'})
        self.assertEqual(groups['row_spacing_m']['changes'], {'row_spacing_m': 'changed'})
        self.assertTrue(all(
            group['decidable'] and group['rejectable'] for group in groups.values()
        ))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'partially_approved')
        entry.refresh_from_db()
        self.assertEqual(
            (entry.botanical_name, entry.distance_within_row_m, entry.row_spacing_m),
            ('Solanum lycopersicum', 0.5, 0.8),
        )
        self.assertEqual(entry.version, version + 1)
        revision = entry.revisions.get(version=entry.version)
        self.assertEqual(
            ([change['field'] for change in revision.changed_fields], revision.created_by),
            (['botanical_name'], self.moderator),
        )
        proposal.refresh_from_db()
        self.assertEqual(proposal.reviewed_by, self.moderator)
        self.assertEqual(proposal.group_decisions, [
            {'group': 'botanical_name', 'fields': ['botanical_name'], 'decision': 'accept',
             'note': ''},
            {'group': 'distance_within_row_m', 'fields': ['distance_within_row_m'],
             'decision': 'reject', 'note': 'Keep the tested spacing.'},
            {'group': 'row_spacing_m', 'fields': ['row_spacing_m'], 'decision': 'reject',
             'note': 'Keep the tested spacing.'},
        ])
        decided = self._review(proposal)
        self.assertEqual(decided['status'], 'not_pending')
        self.assertEqual(decided['decisions'], proposal.group_decisions)

        notification = Notification.objects.get(recipient=self.contributor)
        self.assertEqual(notification.context['status'], 'partially_approved')
        self.assertEqual(notification.context['review_note'], 'Thanks for the name.')
        self.assertEqual(notification.context['groups'], [
            {'fields': ['botanical_name'], 'decision': 'accept'},
            {'fields': ['distance_within_row_m'], 'decision': 'reject',
             'note': 'Keep the tested spacing.'},
            {'fields': ['row_spacing_m'], 'decision': 'reject',
             'note': 'Keep the tested spacing.'},
        ])
        self.assertEqual(
            (notification.target_type, notification.target_id), ('public_crop', entry.pk),
        )
        self.assertIn('partially approved', notification.message)

    def test_every_open_group_is_decided_exactly_once(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.', 'row_spacing_m': 0.2})
        version = entry.version
        cases = {
            'missing': ({'notes': 'accept'}, status.HTTP_409_CONFLICT, 'group_decisions_mismatch'),
            'unknown': (
                {'notes': 'accept', 'row_spacing_m': 'accept', 'variety': 'accept'},
                status.HTTP_409_CONFLICT, 'group_decisions_mismatch',
            ),
            'none accepted': (
                {'notes': 'reject', 'row_spacing_m': 'reject'},
                status.HTTP_400_BAD_REQUEST, 'no_group_accepted',
            ),
        }
        for label, (decisions, expected_status, code) in cases.items():
            with self.subTest(label):
                response = self._decide(proposal, decisions)
                self.assertEqual(response.status_code, expected_status, response.data)
                self.assertEqual(response.data['code'], code)
        malformed = [
            {'notes': 'accept'},
            [{'group': 'notes', 'decision': 'maybe'}],
            [{'group': 'notes', 'decision': 'accept'}, {'group': 'notes', 'decision': 'reject'}],
            [{'group': 'notes', 'decision': 'reject', 'note': 'x' * (REVIEW_NOTE_MAX_LENGTH + 1)}],
        ]
        for group_decisions in malformed:
            with self.subTest(group_decisions=str(group_decisions)[:60]):
                response = self._approve(proposal, group_decisions=group_decisions)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        stale = self._decide(
            proposal, {'notes': 'accept', 'row_spacing_m': 'reject'},
            expected_proposal_updated_at='2020-01-01T00:00:00+00:00',
        )
        self.assertEqual(stale.data['code'], 'proposal_review_stale')
        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual((entry.version, entry.notes), (version, ''))
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertFalse(Notification.objects.filter(recipient=self.contributor).exists())

    def test_a_conflicting_group_can_only_be_rejected(self):
        entry = self._entry()
        proposal = self._submit(entry, {
            'germination_days_min': 5, 'germination_days_max': 10, 'notes': 'Sow thinly.',
        })
        self._edit(entry, {'germination_days_min': 7, 'germination_days_max': 14})

        accepted = self._decide(proposal, {'germination_days': 'accept', 'notes': 'accept'})
        rejected = self._decide(proposal, {
            'germination_days': ('reject', 'Newer research applies.'), 'notes': 'accept',
        })

        self.assertEqual(accepted.status_code, status.HTTP_409_CONFLICT, accepted.data)
        self.assertEqual(accepted.data['code'], 'proposal_base_conflict')
        self.assertEqual(rejected.status_code, status.HTTP_200_OK, rejected.data)
        entry.refresh_from_db()
        self.assertEqual(
            (entry.germination_days_min, entry.germination_days_max, entry.notes),
            (7, 14, 'Sow thinly.'),
        )

    def test_no_op_groups_need_no_decision(self):
        entry = self._entry(notes='Sow thinly.')
        proposal = self._submit(entry, {'notes': 'Sow thinly, thin later.', 'row_spacing_m': 0.2})
        self._edit(entry, {'notes': 'Sow thinly, thin later.'})

        review = self._review(proposal)
        response = self._decide(proposal, {'row_spacing_m': 'accept'})

        self.assertEqual(
            {group['key']: group['decidable'] for group in review['groups']},
            {'notes': False, 'row_spacing_m': True},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], PublicCropChangeProposal.STATUS_APPROVED)

    def test_the_accepted_groups_are_validated_as_the_resulting_entry(self):
        entry = self._entry()
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry, proposed_by=self.contributor, summary='Make it a variety',
            proposed_data={'variety': 'Matador', 'seed_type': 'f1_hybrid'},
            **edit_proposal_base(entry, ['variety', 'seed_type']),
        )

        response = self._decide(proposal, {'variety': 'reject', 'seed_type': 'accept'})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], 'group_result_invalid')
        self.assertIn('seed_type', response.data['errors'])
        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual((entry.variety, entry.seed_type), ('', ''))
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_the_review_names_how_each_value_of_a_variety_changes(self):
        self._entry(germination_days_min=5, germination_days_max=10, row_spacing_m=0.3)
        variety = self._entry(variety='Matador', row_spacing_m=0.25)
        proposal = self._submit(variety, {
            'germination_days_min': 6, 'germination_days_max': 12, 'row_spacing_m': None,
            'distance_within_row_m': 0.05,
        })

        review = self._review(proposal)

        changes = {
            field: change
            for group in review['groups'] for field, change in group['changes'].items()
        }
        self.assertEqual(changes, {
            'germination_days_min': 'overrides_inherited',
            'germination_days_max': 'overrides_inherited',
            'row_spacing_m': 'inherits',
            'distance_within_row_m': 'added',
        })
        self.assertEqual(review['inherits_from']['label'], 'Spinat')

    def test_a_new_variety_shows_every_value_with_its_origin(self):
        species_entry = self._entry(
            germination_days_min=5, germination_days_max=10, row_spacing_m=0.3,
            water_requirement='high',
        )
        draft, proposal = self._new_variety(
            germination_days_min=5, germination_days_max=10, row_spacing_m=0.25,
            distance_within_row_m=0.05,
        )

        review = self._review(proposal)

        groups = {group['key']: group for group in review['groups']}
        self.assertEqual(set(groups), {
            'variety', 'germination_days', 'row_spacing_m', 'distance_within_row_m',
        })
        self.assertTrue(all(group['status'] == 'new' for group in groups.values()))
        self.assertFalse(groups['variety']['rejectable'])
        self.assertEqual(groups['germination_days']['changes'], {
            'germination_days_min': 'same_as_inherited',
            'germination_days_max': 'same_as_inherited',
        })
        self.assertEqual(
            groups['row_spacing_m']['changes'], {'row_spacing_m': 'overrides_inherited'},
        )
        self.assertEqual(
            groups['row_spacing_m']['current']['row_spacing_m'],
            {'value': None, 'effective': 0.3, 'inherited_from': species_entry.pk,
             'inherited_version': species_entry.version},
        )
        self.assertEqual(
            groups['distance_within_row_m']['changes'], {'distance_within_row_m': 'added'},
        )
        self.assertEqual(review['inherited']['water_requirement']['effective'], 'high')
        self.assertNotIn('row_spacing_m', review['inherited'])
        self.assertEqual(review['inherits_from'], {'id': species_entry.pk, 'label': 'Spinat'})
        self.assertIsNone(review['identity_conflict'])

    def test_a_new_variety_is_published_without_its_rejected_overrides(self):
        self._entry(row_spacing_m=0.3)
        draft, proposal = self._new_variety(row_spacing_m=0.25, distance_within_row_m=0.05)

        response = self._decide(proposal, {
            'variety': 'accept',
            'row_spacing_m': ('reject', 'The species spacing applies.'),
            'distance_within_row_m': 'accept',
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'partially_approved')
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual((draft.row_spacing_m, draft.distance_within_row_m), (None, 0.05))
        self.assertIsNone(draft.revisions.get().snapshot['row_spacing_m'])
        notification = Notification.objects.get(recipient=self.contributor)
        self.assertIn({
            'fields': ['row_spacing_m'], 'decision': 'reject',
            'note': 'The species spacing applies.',
        }, notification.context['groups'])

    def test_a_new_entry_is_never_published_without_its_identity(self):
        draft, proposal = self._new_variety(row_spacing_m=0.25)
        self._entry(variety='Matador')

        rejected_identity = self._decide(proposal, {'variety': 'reject', 'row_spacing_m': 'accept'})
        review = self._review(proposal)
        taken = self._decide(proposal, {'variety': 'accept', 'row_spacing_m': 'accept'})

        self.assertEqual(rejected_identity.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(rejected_identity.data['code'], 'group_not_rejectable')
        self.assertEqual(review['status'], REVIEW_IDENTITY_CONFLICT)
        self.assertEqual(review['identity_conflict']['label'], 'Spinat (Matador)')
        self.assertEqual(taken.status_code, status.HTTP_409_CONFLICT, taken.data)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual((draft.status, draft.row_spacing_m), (PublicCrop.STATUS_DRAFT, 0.25))
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
