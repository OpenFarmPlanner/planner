"""Review of crop-library change proposals.

Conflict-safe approval (#2414), feedback to the contributor (#2422) and
field-group decisions (#2415).
"""

from typing import Any
from unittest.mock import patch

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
    Crop,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
)
from farm.services import public_crop_proposal_bulk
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
from farm.services.public_crops import (
    NOTES_LANGUAGE_KEY,
    set_public_crop_note_translation,
    update_public_crop_directly,
)
from farm.tests.api_base import User
from notifications.models import Notification

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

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
        proposal = self._submit(entry, {'notes': 'New note', GROWTH_FIELD: 50})
        self._edit(entry, {'notes': 'New note'})
        entry.refresh_from_db()
        version = entry.version

        review = self._review(proposal)
        response = self._approve(proposal)

        self.assertEqual(
            self._statuses(review),
            {GROWTH_FIELD: GROUP_UNCHANGED, 'notes': GROUP_ALREADY_APPLIED},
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

    def _queue_rows(self, language: str) -> dict[int, dict[str, Any]]:
        listed = self.client.get(f'{API}pending-change-proposals/', {'language': language})
        self.assertEqual(listed.status_code, status.HTTP_200_OK, listed.data)
        return {row['id']: row for row in listed.data['results']}

    def test_the_queue_names_entries_in_the_moderators_language(self):
        """#2757: species name in the UI language, original name and language aside."""
        species = CropSpecies.objects.create(name='Lettuce', status=CropSpecies.STATUS_PUBLISHED)
        for code, name in (('de', 'Salat'), ('nl', 'Sla'), ('en', 'Lettuce')):
            CropSpeciesTranslation.objects.create(
                species=species, language_code=code, common_name=name,
            )
        def entry(
            name: str, variety: str, species_: CropSpecies | None, language: str,
        ) -> PublicCrop:
            return PublicCrop.objects.create(
                name=name, variety=variety, status=PublicCrop.STATUS_PUBLISHED,
                crop_species=species_, original_language_code=language,
                created_by=self.moderator, growth_duration_days=50, harvest_duration_days=20,
            )

        dutch = entry('Sla', 'Saladin', species, 'nl')
        german = entry('Salat', 'Hilde', species, 'de')
        fallback = entry('Laitue', 'Merveille', species, 'fr')
        legacy = entry('Mangold', 'Lucullus', None, 'de')
        proposals = {
            key: self._submit(entry, {'notes': f'note {key}'})
            for key, entry in (('nl', dutch), ('de', german), ('fr', fallback), ('legacy', legacy))
        }

        german_ui = self._queue_rows('de')
        dutch_ui = self._queue_rows('nl')

        row = german_ui[proposals['nl'].pk]
        self.assertEqual(
            (row['public_crop_label'], row['public_crop_species_name'],
             row['public_crop_original_name'], row['public_crop_original_language_code'],
             row['public_crop_species_id']),
            ('Salat (Saladin)', 'Salat', 'Sla', 'nl', species.pk),
        )
        self.assertEqual(row['public_crop_name'], 'Sla')
        same = german_ui[proposals['de'].pk]
        self.assertEqual(
            (same['public_crop_label'], same['public_crop_original_name'],
             same['public_crop_original_language_code']),
            ('Salat (Hilde)', '', ''),
        )
        unattested = german_ui[proposals['fr'].pk]
        self.assertEqual(
            (unattested['public_crop_original_name'],
             unattested['public_crop_original_language_code']),
            ('Laitue', ''),
        )
        legacy_row = german_ui[proposals['legacy'].pk]
        self.assertEqual(
            (legacy_row['public_crop_label'], legacy_row['public_crop_original_name'],
             legacy_row['public_crop_species_id']),
            ('Mangold (Lucullus)', '', None),
        )
        dutch_row = dutch_ui[proposals['nl'].pk]
        self.assertEqual(
            (dutch_row['public_crop_label'], dutch_row['public_crop_original_name']),
            ('Sla (Saladin)', ''),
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

    def _notifications(
        self, client: APIClient, *, after_undo_window: bool = False,
    ) -> list[dict[str, Any]]:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_ACCEPTED_SECONDS

        if after_undo_window:
            future = timezone.now() + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS + 1)
            with mock.patch('django.utils.timezone.now', return_value=future):
                response = client.get('/openfarmplanner/api/notifications/')
        else:
            response = client.get('/openfarmplanner/api/notifications/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['results']

    def test_a_rejection_reaches_the_contributor_with_the_note(self):
        proposal = self._proposal()

        response = self._reject(proposal, {'review_note': '  Please cite a source.\nThanks!  '})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['review_note'], 'Please cite a source.\nThanks!')
        # Held during the undo window so an undone rejection is never seen (#2380).
        self.assertEqual(self._notifications(self.contributor_client), [])
        [notification] = self._notifications(self.contributor_client, after_undo_window=True)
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
        self.assertEqual(self._notifications(self.bystander_client, after_undo_window=True), [])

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

        [notification] = self._notifications(self.contributor_client, after_undo_window=True)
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
            for item in self._notifications(self.contributor_client, after_undo_window=True)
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
        self.assertEqual(self._notifications(self.contributor_client), [])
        [notification] = self._notifications(self.contributor_client, after_undo_window=True)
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

    def _take_proposed(self, proposal: PublicCropChangeProposal, review: dict[str, Any]):
        """Accept every open group as the app does, echoing each conflict's token."""
        return self._approve(
            proposal,
            expected_version=review['current_version'],
            group_decisions=[
                {
                    'group': group['key'], 'decision': 'accept',
                    'conflict_token': group['conflict_token'],
                }
                for group in review['groups'] if group['decidable']
            ],
        )

    def test_a_reviewed_conflict_can_take_the_proposed_value(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        entry = self._edit(entry, {'notes': 'Sow densely.'})
        version = entry.version

        review = self._review(proposal)
        without_token = self._decide(proposal, {'notes': 'accept'})
        as_a_whole = self._approve(proposal)
        response = self._take_proposed(proposal, review)

        self.assertEqual(self._statuses(review), {'notes': GROUP_CONFLICT})
        for refused in (without_token, as_a_whole):
            self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT, refused.data)
            self.assertEqual(refused.data['code'], 'proposal_base_conflict')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'approved')
        entry.refresh_from_db()
        self.assertEqual((entry.notes, entry.version), ('Sow thinly.', version + 1))
        proposal.refresh_from_db()
        self.assertEqual(proposal.group_decisions, [{
            'group': 'notes', 'fields': ['notes'], 'decision': 'accept', 'note': '',
            'replaced_newer_value': True,
        }])

    def test_a_reviewed_conflict_is_not_taken_over_after_another_change(self):
        species_entry = self._entry(germination_days_min=5, germination_days_max=10)
        variety = self._entry(variety='Matador')
        proposal = self._submit(variety, {'germination_days_min': 6, 'germination_days_max': 12})
        self._edit(species_entry, {'germination_days_min': 7, 'germination_days_max': 14})
        review = self._review(proposal)
        # The species entry changes again: the variety keeps its version.
        self._edit(species_entry, {'germination_days_min': 8, 'germination_days_max': 15})

        inherited = self._take_proposed(proposal, review)
        second = self._review(proposal)
        self._edit(variety, {'notes': 'Changed while the review is open.'})
        entry_version = self._take_proposed(proposal, second)

        for refused in (inherited, entry_version):
            self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT, refused.data)
            self.assertEqual(refused.data['code'], 'proposal_review_stale')
        variety.refresh_from_db()
        proposal.refresh_from_db()
        self.assertIsNone(variety.germination_days_min)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_a_conflict_from_a_changed_status_has_no_token(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        PublicCrop.objects.filter(pk=entry.pk).update(
            status=PublicCrop.STATUS_WITHDRAWN, version=F('version') + 1,
        )
        proposal.refresh_from_db()

        review = self._review(proposal)
        response = self._approve(proposal, group_decisions=[
            {'group': 'notes', 'decision': 'accept', 'conflict_token': 'guessed'},
        ])

        self.assertIsNone(review['groups'][0]['conflict_token'])
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'proposal_base_conflict')

    def test_a_conflict_token_must_be_text(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})

        response = self._approve(proposal, group_decisions=[
            {'group': 'notes', 'decision': 'accept', 'conflict_token': True},
        ])

        self.assertEqual(response.data['code'], 'invalid_group_decisions')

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
        self.assertEqual(review['inherits_from']['label'], 'Spinach')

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
        self.assertEqual(review['inherits_from'], {'id': species_entry.pk, 'label': 'Spinach'})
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
        self.assertEqual(review['identity_conflict']['label'], 'Spinach (Matador)')
        self.assertEqual(taken.status_code, status.HTTP_409_CONFLICT, taken.data)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual((draft.status, draft.row_spacing_m), (PublicCrop.STATUS_DRAFT, 0.25))
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)


class PublicCropBulkApprovalTest(ProposalReviewCase):
    """A moderator approves several reviewed proposals at once (#2394)."""

    BULK_REVIEW = f'{API}pending-change-proposals/bulk-review/'
    BULK_APPROVE = f'{API}pending-change-proposals/bulk-approve/'

    def _draft(
        self, variety: str = '', *, species: CropSpecies | None = None, **proposed: Any,
    ) -> PublicCropChangeProposal:
        draft = PublicCrop.objects.create(
            name='Spinat', variety=variety, status=PublicCrop.STATUS_DRAFT,
            crop_species=species or self.species, created_by=self.contributor,
            growth_duration_days=45, harvest_duration_days=15,
        )
        return PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New publish',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': not variety, **proposed},
        )

    @staticmethod
    def _item(proposal: PublicCropChangeProposal, **overrides: Any) -> dict[str, Any]:
        proposal.refresh_from_db()
        return {
            'proposal': proposal.pk,
            'expected_version': proposal.public_crop.version,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
            'expected_proposal_revision': proposal.revision or 1,
            **overrides,
        }

    def _bulk_review(self, *proposals: PublicCropChangeProposal) -> dict[int, dict[str, Any]]:
        ids = ','.join(str(proposal.pk) for proposal in proposals)
        response = self.client.get(f'{self.BULK_REVIEW}?ids={ids}')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return {row['proposal']: row for row in response.data['results']}

    def _bulk_approve(self, items: list[dict[str, Any]], client: APIClient | None = None):
        return (client or self.client).post(self.BULK_APPROVE, {'items': items}, format='json')

    @staticmethod
    def _outcomes(response) -> dict[int, tuple[str, str | None]]:
        return {
            row['proposal']: (row['outcome'], row['reason']) for row in response.data['results']
        }

    def test_a_mixed_batch_approves_the_valid_items_and_skips_every_unsafe_one(self):
        # Valid: an edit with a recorded base and a new general entry.
        tomato = CropSpecies.objects.create(name='Tomato')
        valid_entry = self._entry('Butterflay')
        valid_edit = self._submit(valid_entry, {'notes': 'Sow thinly.'})
        valid_new = self._draft(species=tomato)
        # Stale spinach: researched values replaced the base after submission.
        stale_entry = self._entry('Matador')
        stale = self._submit(stale_entry, {'growth_duration_days': 60})
        self._edit(stale_entry, {'growth_duration_days': 48})
        # Legacy proposal from before recorded bases.
        legacy_entry = self._entry('Giant Winter')
        legacy = PublicCropChangeProposal.objects.create(
            public_crop=legacy_entry, proposed_by=self.contributor, summary='Legacy',
            proposed_data={'notes': 'Old idea.'},
        )
        # Changed proposal revision after the moderator's review.
        revised_entry = self._entry('Securo')
        revised = self._submit(revised_entry, {'notes': 'First draft.'})
        revised_item = self._item(revised)
        PublicCropChangeProposal.objects.filter(pk=revised.pk).update(
            revision=2, proposed_data={'notes': 'Second draft.'},
        )
        # A protected value needs an explicit field decision.
        protected_entry = self._entry('Palco', germination_days_min=5, germination_days_max=10)
        protected_entry = update_public_crop_directly(
            public_crop=protected_entry, user=self.moderator, data={},
            provenance_updates={'germination_days': {'status': 'curated', 'protected': True}},
        )
        protected = self._submit(
            protected_entry, {'germination_days_min': 4, 'germination_days_max': 9},
        )
        # A new draft duplicating a published entry's identity.
        duplicate = self._draft('Butterflay')
        # A variety whose general entry is still an unselected draft.
        kale = CropSpecies.objects.create(name='Kale')
        parent = self._draft(species=kale)
        orphan = self._draft('Nero', species=kale, _batch_public_parent_id=parent.public_crop_id)
        selected = [valid_edit, valid_new, stale, legacy, protected, duplicate, orphan]
        reviews = self._bulk_review(*selected, revised)
        versions = {
            entry.pk: PublicCrop.objects.get(pk=entry.pk).version
            for entry in (stale_entry, legacy_entry, revised_entry, protected_entry)
        }

        response = self._bulk_approve(
            [self._item(proposal) for proposal in selected] + [revised_item],
        )

        self.assertEqual(
            {key: (row['eligible'], row['blocker']) for key, row in reviews.items()},
            {
                valid_edit.pk: (True, None),
                valid_new.pk: (True, None),
                stale.pk: (False, 'conflict'),
                legacy.pk: (False, 'unknown_base'),
                protected.pk: (False, 'protected'),
                duplicate.pk: (False, 'identity_conflict'),
                orphan.pk: (False, 'dependency_pending'),
                revised.pk: (True, None),
            },
        )
        self.assertEqual(reviews[revised.pk]['review']['proposal_revision'], 2)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._outcomes(response), {
            valid_edit.pk: ('approved', None),
            valid_new.pk: ('approved', None),
            stale.pk: ('skipped', 'conflict'),
            legacy.pk: ('skipped', 'unknown_base'),
            protected.pk: ('skipped', 'protected'),
            duplicate.pk: ('skipped', 'identity_conflict'),
            orphan.pk: ('skipped', 'dependency_pending'),
            revised.pk: ('skipped', 'stale'),
        })
        self.assertEqual(
            (response.data['approved'], response.data['skipped'], response.data['failed']),
            (2, 6, 0),
        )
        valid_entry.refresh_from_db()
        valid_new.public_crop.refresh_from_db()
        self.assertEqual(valid_entry.notes, 'Sow thinly.')
        self.assertEqual(valid_new.public_crop.status, PublicCrop.STATUS_PUBLISHED)
        revision = valid_entry.revisions.get(version=valid_entry.version)
        self.assertEqual(revision.created_by, self.moderator)
        for proposal in (valid_edit, valid_new):
            proposal.refresh_from_db()
            self.assertEqual(
                (proposal.status, proposal.reviewed_by),
                (PublicCropChangeProposal.STATUS_APPROVED, self.moderator),
            )
        for proposal in (stale, legacy, protected, duplicate, orphan, revised):
            proposal.refresh_from_db()
            self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        for entry_id, version in versions.items():
            self.assertEqual(PublicCrop.objects.get(pk=entry_id).version, version)
        stale_entry.refresh_from_db()
        self.assertEqual(stale_entry.growth_duration_days, 48)
        self.assertEqual(duplicate.public_crop.status, PublicCrop.STATUS_DRAFT)
        notified = Notification.objects.filter(
            recipient=self.contributor,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        )
        self.assertEqual(
            sorted(int(item.context['proposal']) for item in notified),
            sorted([valid_edit.pk, valid_new.pk]),
        )

    def test_a_variety_waits_for_its_general_entry_selected_in_the_same_batch(self):
        kale = CropSpecies.objects.create(name='Kale')
        parent = self._draft(species=kale)
        variety = self._draft('Nero', species=kale, _batch_public_parent_id=parent.public_crop_id)

        reviews = self._bulk_review(variety, parent)
        response = self._bulk_approve([self._item(variety), self._item(parent)])

        self.assertEqual(
            (reviews[variety.pk]['eligible'], reviews[variety.pk]['depends_on']),
            (True, parent.pk),
        )
        self.assertEqual(
            [row['proposal'] for row in response.data['results']], [variety.pk, parent.pk],
        )
        self.assertEqual(self._outcomes(response), {
            variety.pk: ('approved', None), parent.pk: ('approved', None),
        })
        self.assertEqual(
            set(PublicCrop.objects.filter(crop_species=kale).values_list('status', flat=True)),
            {PublicCrop.STATUS_PUBLISHED},
        )

    def test_a_change_after_the_preview_or_earlier_in_the_batch_is_never_overwritten(self):
        raced = self._entry('Butterflay')
        raced_proposal = self._submit(raced, {'notes': 'Sow thinly.'})
        shared = self._entry('Matador')
        first = self._submit(shared, {'notes': 'Water early.'})
        other = User.objects.create_user(username='second-contributor', password='pw')
        second = PublicCropChangeProposal.objects.create(
            public_crop=shared, proposed_by=other, summary='Other',
            kind=PublicCropChangeProposal.KIND_EDIT,
            proposed_data={'notes': 'Water late.'},
            **edit_proposal_base(shared, {'notes': 'Water late.'}),
        )
        items = [self._item(raced_proposal), self._item(first), self._item(second)]
        reviews = self._bulk_review(raced_proposal, first, second)
        # Another moderator edits the entry after the preview.
        self._edit(raced, {'notes': 'Researched note.'})

        response = self._bulk_approve(items)

        self.assertEqual(reviews[first.pk]['blocker'], 'possible_duplicate')
        self.assertEqual(self._outcomes(response), {
            raced_proposal.pk: ('skipped', 'stale'),
            first.pk: ('skipped', 'possible_duplicate'),
            second.pk: ('skipped', 'possible_duplicate'),
        })
        raced.refresh_from_db()
        self.assertEqual(raced.notes, 'Researched note.')

    def _other_edit(self, entry: PublicCrop, data: dict[str, Any]) -> PublicCropChangeProposal:
        other, _created = User.objects.get_or_create(username='second-contributor')
        entry.refresh_from_db()
        return PublicCropChangeProposal.objects.create(
            public_crop=entry, proposed_by=other, summary='Other',
            kind=PublicCropChangeProposal.KIND_EDIT, proposed_data=data,
            **edit_proposal_base(entry, data),
        )

    def test_edits_of_different_field_groups_of_one_entry_are_approved_together(self):
        entry = self._entry('Matador')
        first = self._submit(entry, {'notes': 'Water early.'})
        second = self._other_edit(entry, {'row_spacing_m': 0.3})
        third = self._other_edit(entry, {'germination_days_min': 5, 'germination_days_max': 9})
        items = [self._item(first), self._item(second), self._item(third)]
        reviews = self._bulk_review(first, second, third)
        version = items[0]['expected_version']

        response = self._bulk_approve(items)
        single = self._review(self._other_edit(entry, {'notes': 'Water late.'}))

        self.assertEqual({row['blocker'] for row in reviews.values()}, {None})
        self.assertEqual(
            {outcome for outcome, _reason in self._outcomes(response).values()}, {'approved'},
        )
        entry.refresh_from_db()
        self.assertEqual(
            (entry.notes, entry.row_spacing_m, entry.germination_days_max, entry.version),
            ('Water early.', 0.3, 9, version + 3),
        )
        self.assertEqual(single['merge_candidates'], [])

    def test_one_end_of_a_range_overlaps_with_the_other(self):
        entry = self._entry('Matador')
        first = self._submit(entry, {'germination_days_min': 5})
        second = self._other_edit(entry, {'germination_days_max': 9})

        reviews = self._bulk_review(first, second)
        single = self._review(first)

        self.assertEqual({row['blocker'] for row in reviews.values()}, {'possible_duplicate'})
        candidates = single['merge_candidates']
        self.assertEqual(
            [(item['proposal_id'], item['blocks_bulk_approval']) for item in candidates],
            [(second.pk, True)],
        )

    def test_a_change_by_someone_else_between_two_items_of_one_entry_is_not_overwritten(self):
        entry = self._entry('Matador')
        first = self._submit(entry, {'notes': 'Water early.'})
        second = self._other_edit(entry, {'row_spacing_m': 0.3})
        items = [self._item(first), self._item(second)]
        approve_one = public_crop_proposal_bulk._approve_one

        def edit_after_the_first_item(proposal, item, user):
            outcome = approve_one(proposal, item, user)
            if item.proposal_id == first.pk:
                self._edit(entry, {'growth_duration_days': 77})
            return outcome

        with patch.object(public_crop_proposal_bulk, '_approve_one', edit_after_the_first_item):
            response = self._bulk_approve(items)

        self.assertEqual(self._outcomes(response), {
            first.pk: ('approved', None),
            second.pk: ('skipped', 'stale'),
        })
        entry.refresh_from_db()
        self.assertEqual(entry.growth_duration_days, 77)
        self.assertNotEqual(entry.row_spacing_m, 0.3)

    def test_an_item_reviewed_at_an_older_version_does_not_follow_the_batch(self):
        entry = self._entry('Matador')
        first = self._submit(entry, {'notes': 'Water early.'})
        second = self._other_edit(entry, {'row_spacing_m': 0.3})
        older = self._item(second)
        self._edit(entry, {'growth_duration_days': 77})

        response = self._bulk_approve([self._item(first), older])

        self.assertEqual(self._outcomes(response), {
            first.pk: ('approved', None),
            second.pk: ('skipped', 'stale'),
        })

    def test_a_retried_or_concurrent_batch_decides_nothing_twice(self):
        entry = self._entry('Butterflay')
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        items = [self._item(proposal)]

        first = self._bulk_approve(items)
        retried = self._bulk_approve(items)

        self.assertEqual(self._outcomes(first), {proposal.pk: ('approved', None)})
        self.assertEqual(self._outcomes(retried), {proposal.pk: ('skipped', 'not_pending')})
        entry.refresh_from_db()
        self.assertEqual(entry.revisions.filter(version__gt=1).count(), 1)
        self.assertEqual(Notification.objects.filter(recipient=self.contributor).count(), 1)

    def test_one_failing_item_leaves_the_others_approved(self):
        from unittest import mock

        from farm.services import public_crop_proposal_bulk

        good_entry = self._entry('Butterflay')
        good = self._submit(good_entry, {'notes': 'Sow thinly.'})
        broken_entry = self._entry('Matador')
        broken = self._submit(broken_entry, {'notes': 'Water early.'})
        approve = public_crop_proposal_bulk.approve_change_proposal

        def flaky_approve(**kwargs: Any) -> PublicCropChangeProposal:
            if str(kwargs['proposal_id']) == str(broken.pk):
                approve(**kwargs)
                raise RuntimeError('Notification backend down')
            return approve(**kwargs)

        with mock.patch.object(
            public_crop_proposal_bulk, 'approve_change_proposal', side_effect=flaky_approve,
        ), self.assertLogs('farm.services.public_crop_proposal_bulk', level='ERROR'):
            response = self._bulk_approve([self._item(broken), self._item(good)])

        self.assertEqual(self._outcomes(response), {
            broken.pk: ('failed', 'unexpected_error'), good.pk: ('approved', None),
        })
        broken.refresh_from_db()
        broken_entry.refresh_from_db()
        good_entry.refresh_from_db()
        self.assertEqual(broken.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(broken_entry.notes, '')
        self.assertEqual(good_entry.notes, 'Sow thinly.')

    def test_over_limit_malformed_and_unauthorized_requests_are_refused(self):
        entry = self._entry('Butterflay')
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        item = self._item(proposal)
        over_limit = [{**item, 'proposal': proposal.pk + offset} for offset in range(51)]
        ordinary = APIClient()
        ordinary.force_authenticate(self.contributor)
        project = Project.objects.create(name='Review farm', slug='review-farm')
        ProjectMembership.objects.create(
            user=self.moderator, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator, project=project, name='Moderation review',
            scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        read_token = APIClient()
        read_token.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        ids = ','.join(str(proposal.pk + offset) for offset in range(51))

        responses = {
            'over_limit': self._bulk_approve(over_limit),
            'preview_over_limit': self.client.get(f'{self.BULK_REVIEW}?ids={ids}'),
            'preview_malformed': self.client.get(f'{self.BULK_REVIEW}?ids=1,x'),
            'preview_unicode_digit': self.client.get(f'{self.BULK_REVIEW}?ids=1,%C2%B2'),
            'duplicate': self._bulk_approve([item, item]),
            'missing_revision': self._bulk_approve([
                {key: value for key, value in item.items() if key != 'expected_proposal_revision'},
            ]),
            'empty': self._bulk_approve([]),
            'contributor': self._bulk_approve([item], client=ordinary),
            'contributor_preview': ordinary.get(f'{self.BULK_REVIEW}?ids={proposal.pk}'),
            'moderation_read_token': self._bulk_approve([item], client=read_token),
            'moderator_write_token': self._bulk_approve(
                [item], client=self._moderator_token_client(),
            ),
        }

        self.assertEqual(
            {name: response.status_code for name, response in responses.items()},
            {
                'over_limit': 400, 'preview_over_limit': 400, 'preview_malformed': 400,
                'preview_unicode_digit': 400,
                'duplicate': 400, 'missing_revision': 400, 'empty': 400,
                'contributor': 403, 'contributor_preview': 403,
                'moderation_read_token': 403, 'moderator_write_token': 403,
            },
        )
        self.assertEqual(
            (responses['over_limit'].data['code'], responses['over_limit'].data['limit']),
            ('bulk_approval_limit_exceeded', 50),
        )
        self.assertEqual(
            responses['preview_over_limit'].data['code'], 'bulk_approval_limit_exceeded',
        )
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def _linked_variety_proposal(
        self, variety: str, *, slug: str,
    ) -> tuple[PublicCropChangeProposal, Crop, PublicCrop]:
        project = Project.objects.create(name=f'Farm {slug}', slug=slug)
        ProjectMembership.objects.create(
            user=self.contributor, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        parent_entry = self._entry()
        parent = Crop.objects.create(
            project=project, name='Spinat', crop_species=self.species,
            source_public_crop=parent_entry, source_public_version=parent_entry.version,
            growth_duration_days=50, harvest_duration_days=20,
        )
        source_variety = Crop.objects.create(
            project=project, name='Spinat', variety=variety, crop_species=self.species,
            growth_duration_days=45, harvest_duration_days=15,
        )
        proposal = self._draft(
            variety,
            _source_crop_id=source_variety.pk,
            _source_updated_at=source_variety.updated_at.isoformat(),
            _variety_parent={
                'crop_id': parent.pk,
                'public_crop_id': parent_entry.pk,
                'already_linked': True,
                'expected_updated_at': parent.updated_at.isoformat(),
                'base_version': parent_entry.version,
                'pull_fields': [],
                'pin_fields': [],
            },
        )
        return proposal, parent, parent_entry

    def _single_review(self, proposal: PublicCropChangeProposal) -> dict[str, Any]:
        response = self.client.get(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/review/',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def test_variety_with_unchanged_linked_parent_is_eligible_and_approved_in_bulk(self) -> None:
        proposal, parent, parent_entry = self._linked_variety_proposal(
            'Verdil', slug='bulk-valid-linked-parent',
        )
        # Newer parent entry version and local parent notes stay approvable (#2755).
        PublicCrop.objects.filter(pk=parent_entry.pk).update(version=2)
        Crop.objects.filter(pk=parent.pk).update(notes='Saved locally')

        single_review = self._single_review(proposal)
        self.assertEqual(single_review['status'], 'approvable')
        self.assertEqual(single_review['bulk_blocker'], None)

        reviews = self._bulk_review(proposal)
        self.assertEqual(
            (reviews[proposal.pk]['eligible'], reviews[proposal.pk]['blocker']),
            (True, None),
        )

        response = self._bulk_approve([self._item(proposal)])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._outcomes(response), {proposal.pk: ('approved', None)})
        proposal.refresh_from_db()
        proposal.public_crop.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_PUBLISHED)

    def test_variety_with_unlinked_or_deleted_parent_is_flagged_as_parent_changed(self) -> None:
        unlinked, unlinked_parent, _ = self._linked_variety_proposal(
            'Saxa', slug='bulk-unlinked-parent',
        )
        Crop.objects.filter(pk=unlinked_parent.pk).update(source_public_crop=None)

        deleted, deleted_parent, _ = self._linked_variety_proposal(
            'Riesen', slug='bulk-deleted-parent',
        )
        deleted_parent.delete()

        reviews = self._bulk_review(unlinked, deleted)
        for proposal in (unlinked, deleted):
            single_review = self._single_review(proposal)
            self.assertEqual(single_review['status'], 'parent_changed')
            self.assertEqual(single_review['bulk_blocker'], 'parent_changed')
            self.assertEqual(
                (reviews[proposal.pk]['eligible'], reviews[proposal.pk]['blocker']),
                (False, 'parent_changed'),
            )
            self.assertEqual(reviews[proposal.pk]['review']['status'], 'parent_changed')

        response = self._bulk_approve([self._item(unlinked), self._item(deleted)])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            self._outcomes(response),
            {
                unlinked.pk: ('skipped', 'parent_changed'),
                deleted.pk: ('skipped', 'parent_changed'),
            },
        )
        self.assertEqual(
            (response.data['approved'], response.data['skipped'], response.data['failed']),
            (0, 2, 0),
        )
        for proposal in (unlinked, deleted):
            proposal.refresh_from_db()
            proposal.public_crop.refresh_from_db()
            self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
            self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_DRAFT)
            single = self._approve(proposal)
            self.assertEqual(single.status_code, status.HTTP_409_CONFLICT, single.data)
            self.assertEqual(single.data['code'], 'variety_parent_changed')

    def test_variety_with_unavailable_linked_parent_entry_is_flagged_and_skipped(self) -> None:
        proposal, _parent, parent_entry = self._linked_variety_proposal(
            'Ostergruß', slug='bulk-unavailable-parent',
        )
        PublicCrop.objects.filter(pk=parent_entry.pk).update(status=PublicCrop.STATUS_WITHDRAWN)

        single_review = self._single_review(proposal)
        self.assertEqual(single_review['status'], 'parent_changed')
        self.assertEqual(single_review['bulk_blocker'], 'parent_changed')

        reviews = self._bulk_review(proposal)
        self.assertEqual(
            (reviews[proposal.pk]['eligible'], reviews[proposal.pk]['blocker']),
            (False, 'parent_changed'),
        )
        self.assertEqual(reviews[proposal.pk]['review']['status'], 'parent_changed')

        response = self._bulk_approve([self._item(proposal)])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._outcomes(response), {proposal.pk: ('skipped', 'parent_changed')})
        self.assertEqual(
            (response.data['approved'], response.data['skipped'], response.data['failed']),
            (0, 1, 0),
        )
        proposal.refresh_from_db()
        proposal.public_crop.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_DRAFT)

        # Single approval still reports the specific conflict code.
        single = self._approve(proposal)
        self.assertEqual(single.status_code, status.HTTP_409_CONFLICT, single.data)
        self.assertEqual(single.data['code'], 'linked_parent_entry_unavailable')

    def test_variety_with_mismatched_linked_parent_species_is_flagged_and_skipped(self) -> None:
        proposal, _parent, parent_entry = self._linked_variety_proposal(
            'Matador', slug='bulk-mismatched-parent',
        )
        other_species = CropSpecies.objects.create(name='Swiss Chard')
        PublicCrop.objects.filter(pk=parent_entry.pk).update(crop_species=other_species)

        single_review = self._single_review(proposal)
        self.assertEqual(single_review['status'], 'parent_changed')
        self.assertEqual(single_review['bulk_blocker'], 'parent_changed')

        reviews = self._bulk_review(proposal)
        self.assertEqual(
            (reviews[proposal.pk]['eligible'], reviews[proposal.pk]['blocker']),
            (False, 'parent_changed'),
        )
        self.assertEqual(reviews[proposal.pk]['review']['status'], 'parent_changed')

        response = self._bulk_approve([self._item(proposal)])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._outcomes(response), {proposal.pk: ('skipped', 'parent_changed')})
        self.assertEqual(
            (response.data['approved'], response.data['skipped'], response.data['failed']),
            (0, 1, 0),
        )
        proposal.refresh_from_db()
        proposal.public_crop.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_DRAFT)

        # Single approval still reports the specific conflict code.
        single = self._approve(proposal)
        self.assertEqual(single.status_code, status.HTTP_409_CONFLICT, single.data)
        self.assertEqual(single.data['code'], 'linked_parent_species_mismatch')

    def test_variety_parent_changing_concurrently_during_bulk_apply_skips_as_stale(self) -> None:
        """Keep the #2789 apply-step safety net when the parent changes after eligibility check."""
        from unittest import mock

        from farm.services import public_crop_proposals

        other_species = CropSpecies.objects.create(name='Swiss Chard')
        cases = [
            (
                'Saxa', 'race-unlinked',
                lambda parent, _entry: Crop.objects.filter(pk=parent.pk).update(
                    source_public_crop=None,
                ),
            ),
            (
                'Ostergruß', 'race-withdrawn',
                lambda _parent, entry: PublicCrop.objects.filter(pk=entry.pk).update(
                    status=PublicCrop.STATUS_WITHDRAWN,
                ),
            ),
            (
                'Huchels Alpha', 'race-species',
                lambda _parent, entry: PublicCrop.objects.filter(pk=entry.pk).update(
                    crop_species=other_species,
                ),
            ),
        ]
        real_check = public_crop_proposals._check_bulk_eligible
        for variety, slug, mutate_parent in cases:
            proposal, parent, parent_entry = self._linked_variety_proposal(variety, slug=slug)
            reviews = self._bulk_review(proposal)
            self.assertEqual(reviews[proposal.pk]['eligible'], True)

            def check_then_mutate(
                prop: PublicCropChangeProposal,
                locked: PublicCrop,
                *,
                _parent: Crop = parent,
                _entry: PublicCrop = parent_entry,
                _mutate: Any = mutate_parent,
            ) -> None:
                real_check(prop, locked)
                _mutate(_parent, _entry)

            with mock.patch.object(
                public_crop_proposals, '_check_bulk_eligible', side_effect=check_then_mutate,
            ):
                response = self._bulk_approve([self._item(proposal)])

            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            self.assertEqual(self._outcomes(response), {proposal.pk: ('skipped', 'stale')})
            proposal.refresh_from_db()
            proposal.public_crop.refresh_from_db()
            self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
            self.assertEqual(proposal.public_crop.status, PublicCrop.STATUS_DRAFT)

    def test_unmapped_api_error_in_bulk_approval_is_reported_as_failed(self) -> None:
        from unittest import mock

        from rest_framework.exceptions import APIException

        from farm.services import public_crop_proposal_bulk

        entry = self._entry('Butterflay')
        proposal = self._submit(entry, {'notes': 'Sow thinly.'})
        error = APIException({'code': 'unexpected_conflict', 'detail': 'Unexpected failure.'})

        with mock.patch.object(
            public_crop_proposal_bulk, 'approve_change_proposal', side_effect=error,
        ):
            response = self._bulk_approve([self._item(proposal)])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            self._outcomes(response), {proposal.pk: ('failed', 'unexpected_conflict')},
        )
        self.assertEqual(
            (response.data['approved'], response.data['skipped'], response.data['failed']),
            (0, 0, 1),
        )
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def _unlinked_variety_proposal_with_parent_pins(
        self,
        variety: str,
        *,
        slug: str,
        pin_fields: list[str],
        pull_fields: list[str] | None = None,
        parent_kwargs: dict[str, Any] | None = None,
    ) -> tuple[PublicCropChangeProposal, Crop, PublicCrop]:
        project = Project.objects.create(name=f'Farm {slug}', slug=slug)
        ProjectMembership.objects.create(
            user=self.contributor, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        parent_entry = self._entry(botanical_name='Spinacia oleracea')
        parent = Crop.objects.create(
            project=project,
            name='Spinat',
            crop_species=self.species,
            growth_duration_days=55,
            harvest_duration_days=20,
            **(parent_kwargs or {}),
        )
        source_variety = Crop.objects.create(
            project=project, name='Spinat', variety=variety, crop_species=self.species,
            growth_duration_days=45, harvest_duration_days=15,
        )
        proposal = self._draft(
            variety,
            _source_crop_id=source_variety.pk,
            _source_updated_at=source_variety.updated_at.isoformat(),
            _variety_parent={
                'crop_id': parent.pk,
                'public_crop_id': parent_entry.pk,
                'already_linked': False,
                'expected_updated_at': parent.updated_at.isoformat(),
                'base_version': parent_entry.version,
                'pull_fields': list(pull_fields or []),
                'pin_fields': list(pin_fields),
            },
        )
        return proposal, parent, parent_entry

    def test_single_approval_drops_emptied_botanical_name_pin_and_supports_undo(self) -> None:
        proposal, parent, parent_entry = self._unlinked_variety_proposal_with_parent_pins(
            'Lazio',
            slug='empty-pin-botanical',
            pin_fields=['botanical_name', 'growth_duration_pre_cultivation_days'],
            parent_kwargs={'botanical_name': 'Local spinacia'},
        )
        # Emptying the pinned field before approval updates the parent crop.
        parent.botanical_name = ''
        parent.save(update_fields=['botanical_name', 'updated_at'])

        approved = self._approve(proposal, review_against_current=True)
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        self.assertIn('approval_undo', approved.data)

        parent.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, parent_entry.pk)
        self.assertEqual(parent.botanical_name, '')
        self.assertEqual(parent.library_pinned_fields, ['growth_duration_pre_cultivation_days'])
        # The stored submission keeps the contributor's original decision.
        self.assertEqual(
            proposal.proposed_data['_variety_parent']['pin_fields'],
            ['botanical_name', 'growth_duration_pre_cultivation_days'],
        )

        # Compatibility with #3164 Part 2 approval undo snapshot.
        undo = self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/undo-approve/',
            {
                'undo_token': approved.data['approval_undo']['token'],
                'expected_proposal_updated_at': approved.data['updated_at'],
                'expected_proposal_revision': approved.data['revision'],
            },
            format='json',
        )
        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        parent.refresh_from_db()
        proposal.refresh_from_db()
        self.assertIsNone(parent.source_public_crop_id)
        self.assertEqual(parent.library_pinned_fields, [])
        self.assertEqual(parent.botanical_name, '')
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_single_and_bulk_approval_drop_emptied_companions_pin(self) -> None:
        from farm.models import CropCompanion

        single_prop, single_parent, single_entry = self._unlinked_variety_proposal_with_parent_pins(
            'Monnopa',
            slug='empty-pin-companions-single',
            pin_fields=['companions'],
        )
        companion = CropCompanion.objects.create(
            project=single_parent.project,
            crop=single_parent,
            companion_text='Radieschen',
            kind='good',
        )
        companion.delete()
        single_parent.save(update_fields=['updated_at'])

        approved = self._approve(single_prop, review_against_current=True)
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        single_parent.refresh_from_db()
        self.assertEqual(single_parent.source_public_crop_id, single_entry.pk)
        self.assertEqual(single_parent.library_pinned_fields, [])

        # Bulk approval when the only companion row is gone without bumping parent.updated_at.
        bulk_prop, bulk_parent, bulk_entry = self._unlinked_variety_proposal_with_parent_pins(
            'Polaris',
            slug='empty-pin-companions-bulk',
            pin_fields=['companions'],
        )
        bulk_companion = CropCompanion.objects.create(
            project=bulk_parent.project, crop=bulk_parent, companion_text='Zwiebel', kind='good',
        )
        bulk_companion.delete()

        response = self._bulk_approve([self._item(bulk_prop)])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._outcomes(response), {bulk_prop.pk: ('approved', None)})
        bulk_parent.refresh_from_db()
        self.assertEqual(bulk_parent.source_public_crop_id, bulk_entry.pk)
        self.assertEqual(bulk_parent.library_pinned_fields, [])

    def test_invalid_parent_pin_or_sync_fields_return_409_and_skip_in_bulk(self) -> None:
        from unittest import mock

        from farm.services import public_crop_proposal_bulk
        from farm.services.public_crops import LibraryPinnedFieldsError, PublicCropSyncFieldsError

        not_allowed, not_allowed_parent, _ = self._unlinked_variety_proposal_with_parent_pins(
            'Apollo',
            slug='pin-not-allowed',
            pin_fields=['variety'],
        )
        single = self._approve(not_allowed)
        self.assertEqual(single.status_code, status.HTTP_409_CONFLICT, single.data)
        self.assertEqual(single.data['code'], 'library_pin_field_not_allowed')
        self.assertEqual(single.data['fields'], ['variety'])

        bulk = self._bulk_approve([self._item(not_allowed)])
        self.assertEqual(bulk.status_code, status.HTTP_200_OK, bulk.data)
        self.assertEqual(
            self._outcomes(bulk),
            {not_allowed.pk: ('skipped', 'parent_fields_invalid')},
        )
        self.assertEqual(
            (bulk.data['approved'], bulk.data['skipped'], bulk.data['failed']),
            (0, 1, 0),
        )
        not_allowed_parent.refresh_from_db()
        self.assertIsNone(not_allowed_parent.source_public_crop_id)

        overlap, _, _ = self._unlinked_variety_proposal_with_parent_pins(
            'Securo',
            slug='sync-overlap',
            pin_fields=['botanical_name'],
            pull_fields=['botanical_name'],
            parent_kwargs={'botanical_name': 'Local spinacia'},
        )
        single_overlap = self._approve(overlap)
        self.assertEqual(single_overlap.status_code, status.HTTP_409_CONFLICT, single_overlap.data)
        self.assertEqual(single_overlap.data['code'], 'invalid_public_crop_sync_fields')
        self.assertEqual(single_overlap.data['fields'], ['botanical_name'])

        bulk_overlap = self._bulk_approve([self._item(overlap)])
        self.assertEqual(bulk_overlap.status_code, status.HTTP_200_OK, bulk_overlap.data)
        self.assertEqual(
            self._outcomes(bulk_overlap),
            {overlap.pk: ('skipped', 'parent_fields_invalid')},
        )
        self.assertEqual(
            (
                bulk_overlap.data['approved'],
                bulk_overlap.data['skipped'],
                bulk_overlap.data['failed'],
            ),
            (0, 1, 0),
        )

        # Direct exception handling remains safe for library_pin_field_empty and
        # public_crop_sync_field_empty in both single and bulk approval.
        entry = self._entry('Wire')
        mocked_proposal = self._submit(entry, {'notes': 'Direct fallback check.'})
        for exc, expected_code in (
            (
                LibraryPinnedFieldsError(['companions'], code='library_pin_field_empty'),
                'library_pin_field_empty',
            ),
            (
                PublicCropSyncFieldsError(['botanical_name'], code='public_crop_sync_field_empty'),
                'public_crop_sync_field_empty',
            ),
        ):
            with mock.patch.object(
                public_crop_proposal_bulk, 'approve_change_proposal', side_effect=exc,
            ):
                bulk_exc = self._bulk_approve([self._item(mocked_proposal)])
            self.assertEqual(bulk_exc.status_code, status.HTTP_200_OK, bulk_exc.data)
            self.assertEqual(
                self._outcomes(bulk_exc),
                {mocked_proposal.pk: ('skipped', 'parent_fields_invalid')},
            )
            with mock.patch(
                'farm.services.public_crop_proposals.approve_change_proposal', side_effect=exc,
            ):
                single_exc = self._approve(mocked_proposal)
            self.assertEqual(single_exc.status_code, status.HTTP_409_CONFLICT, single_exc.data)
            self.assertEqual(single_exc.data['code'], expected_code)
            self.assertEqual(single_exc.data['fields'], exc.fields)


class PublicCropProposalRejectionUndoTest(ProposalReviewCase):
    """Undo accidental single rejections in the contributions queue (#2380)."""

    def setUp(self) -> None:
        super().setUp()
        self.contributor_client = APIClient()
        self.contributor_client.force_authenticate(user=self.contributor)
        self.other_moderator = User.objects.create_user(
            username='other-undo-mod', email='other-undo-mod@example.com',
            password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.other_moderator)
        self.other_moderator_client = APIClient()
        self.other_moderator_client.force_authenticate(user=self.other_moderator)

    def _reject(self, proposal: PublicCropChangeProposal, review_note: str = 'Accidental reject.'):
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            {'review_note': review_note},
            format='json',
        )

    def _undo(
        self,
        proposal: PublicCropChangeProposal,
        body: dict[str, Any],
        *,
        client: APIClient | None = None,
    ):
        return (client or self.client).post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/undo-reject/',
            body,
            format='json',
        )

    def _notifications(self, *, after_undo_window: bool = False) -> list[dict[str, Any]]:
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_ACCEPTED_SECONDS

        if after_undo_window:
            future = timezone.now() + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS + 2)
            with mock.patch('django.utils.timezone.now', return_value=future):
                response = self.contributor_client.get('/openfarmplanner/api/notifications/')
        else:
            response = self.contributor_client.get('/openfarmplanner/api/notifications/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['results']

    def test_undo_edit_rejection_restores_pending_clears_review_and_suppresses_notification(self):
        from farm.services.public_crop_proposal_dedupe import edit_dedupe_key

        entry = self._entry(notes='Original notes')
        proposal = self._submit(entry, {'notes': 'Updated notes'})
        expected_dedupe_key = edit_dedupe_key(self.contributor.pk, entry.pk)
        proposal.active_dedupe_key = expected_dedupe_key
        proposal.save(update_fields=['active_dedupe_key'])

        reject_response = self._reject(proposal, review_note='Clicked by mistake.')
        self.assertEqual(reject_response.status_code, status.HTTP_200_OK, reject_response.data)
        undo_meta = reject_response.data['rejection_undo']
        self.assertTrue(undo_meta['token'])
        self.assertEqual(self._notifications(), [])

        undo_response = self._undo(proposal, {
            'undo_token': undo_meta['token'],
            'expected_proposal_updated_at': reject_response.data['updated_at'],
            'expected_proposal_revision': reject_response.data['revision'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        self.assertEqual(undo_response.data['status'], PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(undo_response.data['reviewed_by_label'], '')
        self.assertIsNone(undo_response.data['reviewed_at'])
        self.assertEqual(undo_response.data['review_note'], '')

        proposal.refresh_from_db()
        entry.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_data['notes'], 'Updated notes')
        self.assertIsNone(proposal.reviewed_by)
        self.assertIsNone(proposal.reviewed_at)
        self.assertEqual(proposal.review_note, '')
        self.assertEqual(proposal.active_dedupe_key, expected_dedupe_key)
        self.assertIsNone(proposal.rejection_undo_token)
        self.assertIsNone(proposal.rejection_undo_expires_at)
        self.assertIsNone(proposal.rejection_notification_id)
        self.assertEqual(entry.notes, 'Original notes')
        self.assertEqual(self._notifications(after_undo_window=True), [])

        # Approving afterwards applies the edit and delivers only the approved notification.
        approve_response = self._approve(proposal, review_note='Looks good!')
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Updated notes')
        [notification] = self._notifications(after_undo_window=True)
        self.assertEqual(
            notification['context']['status'], PublicCropChangeProposal.STATUS_APPROVED,
        )
        self.assertEqual(notification['context']['review_note'], 'Looks good!')

    def test_undo_new_entry_rejection_restores_draft_and_allows_subsequent_publish(self):
        draft = PublicCrop.objects.create(
            name='Spinat', variety='Matador', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.contributor, row_spacing_m=0.25,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New publish',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )

        reject_response = self._reject(proposal, review_note='Oops.')
        self.assertEqual(reject_response.status_code, status.HTTP_200_OK, reject_response.data)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(draft.removal_reason, PublicCrop.REMOVAL_REASON_PROPOSAL_REJECTED)
        self.assertEqual(self._notifications(), [])

        undo_response = self._undo(proposal, {
            'undo_token': reject_response.data['rejection_undo']['token'],
            'expected_proposal_updated_at': reject_response.data['updated_at'],
            'expected_proposal_revision': reject_response.data['revision'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)

        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_DRAFT)
        self.assertEqual(draft.removal_reason, '')
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertIsNone(proposal.reviewed_by)
        self.assertIsNone(proposal.reviewed_at)
        self.assertEqual(proposal.review_note, '')
        self.assertEqual(self._notifications(after_undo_window=True), [])

        approve_response = self._approve(proposal)
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        [notification] = self._notifications(after_undo_window=True)
        self.assertEqual(
            notification['context']['status'], PublicCropChangeProposal.STATUS_APPROVED,
        )

    def test_undo_just_after_the_offered_time_succeeds_with_the_notice_still_held(self):
        from datetime import timedelta
        from unittest import mock

        from farm.services.public_crop_proposals import REJECTION_UNDO_WINDOW_SECONDS

        proposal = self._submit(self._entry(), {'notes': 'Clicked at the last moment.'})
        reject_response = self._reject(proposal, review_note='Mistake.')
        proposal.refresh_from_db()
        late = proposal.reviewed_at + timedelta(seconds=REJECTION_UNDO_WINDOW_SECONDS + 1)

        with mock.patch('django.utils.timezone.now', return_value=late):
            self.assertEqual(self._notifications(), [])
            undo_response = self._undo(proposal, {
                'undo_token': reject_response.data['rejection_undo']['token'],
                'expected_proposal_updated_at': reject_response.data['updated_at'],
                'expected_proposal_revision': reject_response.data['revision'],
            })

        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        self.assertEqual(undo_response.data['status'], PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(self._notifications(after_undo_window=True), [])

    def test_rejection_stands_after_window_expires_and_late_undo_is_refused(self):
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_ACCEPTED_SECONDS

        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Will stay rejected.'})
        reject_response = self._reject(proposal, review_note='Needs a source.')
        self.assertEqual(reject_response.status_code, status.HTTP_200_OK, reject_response.data)

        expired_at = timezone.now() + timedelta(seconds=REJECTION_UNDO_ACCEPTED_SECONDS + 1)
        with mock.patch('django.utils.timezone.now', return_value=expired_at):
            late_undo = self._undo(proposal, {
                'undo_token': reject_response.data['rejection_undo']['token'],
                'expected_proposal_updated_at': reject_response.data['updated_at'],
                'expected_proposal_revision': reject_response.data['revision'],
            })
            notices_resp = self.contributor_client.get('/openfarmplanner/api/notifications/')
            notices = notices_resp.data['results']

        self.assertEqual(late_undo.status_code, status.HTTP_409_CONFLICT, late_undo.data)
        self.assertEqual(late_undo.data['code'], 'rejection_undo_expired')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]['context']['status'], PublicCropChangeProposal.STATUS_REJECTED)
        self.assertEqual(notices[0]['context']['review_note'], 'Needs a source.')

    def test_concurrent_actions_and_partial_approvals_refuse_undo_without_overwriting(self):
        # 1. Another moderator modifies/re-handles the proposal after rejection.
        entry = self._entry(notes='Initial')
        proposal = self._submit(entry, {'notes': 'Edited'})
        reject_response = self._reject(proposal, review_note='First')
        token = reject_response.data['rejection_undo']['token']
        PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
            reviewed_by=self.other_moderator, review_note='Reviewed by second moderator',
        )

        conflict_1 = self._undo(proposal, {'undo_token': token})
        self.assertEqual(conflict_1.status_code, status.HTTP_409_CONFLICT, conflict_1.data)
        self.assertEqual(conflict_1.data['code'], 'rejection_undo_conflict')
        proposal.refresh_from_db()
        self.assertEqual(proposal.reviewed_by, self.other_moderator)
        self.assertEqual(proposal.review_note, 'Reviewed by second moderator')

        # 2. Another moderator restores a rejected new-entry draft -> undo must not revert it.
        draft = PublicCrop.objects.create(
            name='Spinat', variety='Lazio', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.contributor,
        )
        draft_proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New draft',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )
        draft_reject = self._reject(draft_proposal)
        restore_resp = self.other_moderator_client.post(f'{API}{draft.pk}/restore/')
        self.assertEqual(restore_resp.status_code, status.HTTP_200_OK, restore_resp.data)

        conflict_2 = self._undo(draft_proposal, {
            'undo_token': draft_reject.data['rejection_undo']['token'],
        })
        self.assertEqual(conflict_2.status_code, status.HTTP_409_CONFLICT, conflict_2.data)
        self.assertEqual(conflict_2.data['code'], 'rejection_undo_conflict')
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)

        # 3. Partially approved proposal cannot be undone via undo-reject.
        partial_entry = self._entry('Giant', notes='Old', row_spacing_m=0.2)
        partial_proposal = self._submit(partial_entry, {'notes': 'New', 'row_spacing_m': 0.3})
        partial_resp = self._approve(partial_proposal, group_decisions=[
            {'group': 'notes', 'decision': 'accept', 'note': ''},
            {'group': 'row_spacing_m', 'decision': 'reject', 'note': 'Keep 0.2'},
        ])
        self.assertEqual(partial_resp.status_code, status.HTTP_200_OK, partial_resp.data)
        self.assertNotIn('rejection_undo', partial_resp.data)

        conflict_3 = self._undo(partial_proposal, {'undo_token': 'any-token'})
        self.assertEqual(conflict_3.status_code, status.HTTP_409_CONFLICT, conflict_3.data)
        self.assertEqual(conflict_3.data['code'], 'rejection_undo_conflict')
        partial_entry.refresh_from_db()
        self.assertEqual(partial_entry.notes, 'New')

    def test_undo_permissions_token_scoping_and_replay_protection(self):
        entry = self._entry()
        proposal = self._submit(entry, {'notes': 'Scoped'})
        reject_response = self._reject(proposal)
        token = reject_response.data['rejection_undo']['token']

        # Listing proposals never exposes the undo token to anyone.
        for client in (self.client, self.contributor_client):
            listed = client.get(f'{API}{entry.pk}/change-proposals/')
            self.assertEqual(listed.status_code, status.HTTP_200_OK)
            for item in listed.data:
                self.assertNotIn('rejection_undo', item)
                self.assertNotIn('rejection_undo_token', item)

        # Non-moderator is forbidden; different moderator is refused with conflict.
        contributor_undo = self._undo(
            proposal, {'undo_token': token}, client=self.contributor_client,
        )
        self.assertEqual(contributor_undo.status_code, status.HTTP_403_FORBIDDEN)
        other_mod_undo = self._undo(
            proposal, {'undo_token': token}, client=self.other_moderator_client,
        )
        self.assertEqual(other_mod_undo.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(other_mod_undo.data['code'], 'rejection_undo_conflict')

        # Missing token is 400; wrong token is 409.
        missing = self._undo(proposal, {})
        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'undo_token_required')
        wrong = self._undo(proposal, {'undo_token': 'wrong-token'})
        self.assertEqual(wrong.status_code, status.HTTP_409_CONFLICT)

        # Valid undo succeeds once; second replay fails with conflict.
        first = self._undo(proposal, {
            'undo_token': token,
            'expected_proposal_updated_at': reject_response.data['updated_at'],
            'expected_proposal_revision': reject_response.data['revision'],
        })
        self.assertEqual(first.status_code, status.HTTP_200_OK)
        replay = self._undo(proposal, {'undo_token': token})
        self.assertEqual(replay.status_code, status.HTTP_409_CONFLICT)

    def test_undo_succeeds_when_contributor_filed_a_new_pending_proposal_meanwhile(self):
        from farm.services.public_crop_proposal_dedupe import edit_dedupe_key

        entry = self._entry(notes='Base')
        first_proposal = self._submit(entry, {'notes': 'First edit'})
        reject_response = self._reject(first_proposal)

        # Contributor submits a fresh pending proposal before undo runs, taking active_dedupe_key.
        second_proposal = self._submit(entry, {'notes': 'Second edit'})
        second_proposal.active_dedupe_key = edit_dedupe_key(self.contributor.pk, entry.pk)
        second_proposal.save(update_fields=['active_dedupe_key'])

        undo_response = self._undo(first_proposal, {
            'undo_token': reject_response.data['rejection_undo']['token'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        first_proposal.refresh_from_db()
        second_proposal.refresh_from_db()
        self.assertEqual(first_proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertIsNone(first_proposal.active_dedupe_key)
        self.assertEqual(second_proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(
            second_proposal.active_dedupe_key, edit_dedupe_key(self.contributor.pk, entry.pk),
        )


class PublicCropProposalReopenTest(ProposalReviewCase):
    """List rejected proposals and reopen them back to pending (#2603)."""

    def setUp(self) -> None:
        super().setUp()
        self.contributor_client = APIClient()
        self.contributor_client.force_authenticate(user=self.contributor)
        self.other_moderator = User.objects.create_user(
            username='other-reopen-mod', email='other-reopen-mod@example.com',
            password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.other_moderator)
        self.other_moderator_client = APIClient()
        self.other_moderator_client.force_authenticate(user=self.other_moderator)

    def _reject(self, proposal: PublicCropChangeProposal, review_note: str = 'Accidental reject.'):
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            {'review_note': review_note},
            format='json',
        )

    def _reopen(
        self,
        proposal: PublicCropChangeProposal,
        body: dict[str, Any] | None = None,
        *,
        client: APIClient | None = None,
    ):
        return (client or self.client).post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reopen/',
            body or {},
            format='json',
        )

    def test_list_rejected_proposals_permissions_ordering_and_validation(self):
        from datetime import timedelta

        from django.utils import timezone

        entry_a = self._entry('A')
        entry_b = self._entry('B')
        older = self._submit(entry_a, {'notes': 'Older rejected'})
        newer = self._submit(entry_b, {'notes': 'Newer rejected'})
        still_pending = self._submit(entry_a, {'notes': 'Pending'})

        self.assertEqual(self._reject(older, 'First').status_code, status.HTTP_200_OK)
        self.assertEqual(self._reject(newer, 'Second').status_code, status.HTTP_200_OK)

        now = timezone.now()
        PublicCropChangeProposal.objects.filter(pk=older.pk).update(
            reviewed_at=now - timedelta(hours=2),
        )
        PublicCropChangeProposal.objects.filter(pk=newer.pk).update(
            reviewed_at=now - timedelta(minutes=5),
        )

        # Non-moderator is forbidden.
        forbidden = self.contributor_client.get(f'{API}pending-change-proposals/?status=rejected')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Invalid status is rejected with 400.
        invalid = self.client.get(f'{API}pending-change-proposals/?status=approved')
        self.assertEqual(invalid.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(invalid.data['code'], 'invalid_status')

        # Default (pending) lists only pending proposals.
        pending_resp = self.client.get(f'{API}pending-change-proposals/')
        self.assertEqual(pending_resp.status_code, status.HTTP_200_OK)
        self.assertEqual([item['id'] for item in pending_resp.data['results']], [still_pending.pk])

        # Rejected view lists most-recently-rejected first.
        rejected_resp = self.client.get(f'{API}pending-change-proposals/?status=rejected')
        self.assertEqual(rejected_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [item['id'] for item in rejected_resp.data['results']],
            [newer.pk, older.pk],
        )

    def test_reopen_edit_proposal_deletes_unread_notification_and_sends_no_new_notification(self):
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_WINDOW_SECONDS
        from notifications.models import Notification

        entry = self._entry(notes='Original live notes')
        proposal = self._submit(entry, {'notes': 'Proposed improvement'})
        reject_resp = self._reject(proposal, review_note='Mistake')
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK, reject_resp.data)

        proposal.refresh_from_db()
        notif_id = proposal.rejection_notification_id
        self.assertIsNotNone(notif_id)

        # Reopen after the 12-second undo window expires, even by another moderator.
        later = timezone.now() + timedelta(seconds=REJECTION_UNDO_WINDOW_SECONDS + 60)
        with mock.patch('django.utils.timezone.now', return_value=later):
            reopen_resp = self._reopen(
                proposal,
                {
                    'expected_proposal_updated_at': reject_resp.data['updated_at'],
                    'expected_proposal_revision': reject_resp.data['revision'],
                },
                client=self.other_moderator_client,
            )

        self.assertEqual(reopen_resp.status_code, status.HTTP_200_OK, reopen_resp.data)
        self.assertEqual(reopen_resp.data['status'], PublicCropChangeProposal.STATUS_PENDING)
        proposal.refresh_from_db()
        entry.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.proposed_data, {'notes': 'Proposed improvement'})
        self.assertIsNone(proposal.reviewed_by)
        self.assertIsNone(proposal.reviewed_at)
        self.assertEqual(proposal.review_note, '')
        self.assertIsNone(proposal.rejection_notification_id)
        self.assertIsNone(proposal.rejection_undo_token)
        # Live entry stays untouched until approved.
        self.assertEqual(entry.notes, 'Original live notes')
        # Unread rejection notification was deleted silently and no new notification was sent.
        self.assertFalse(Notification.objects.filter(pk=notif_id).exists())
        self.assertEqual(
            Notification.objects.filter(
                recipient=self.contributor,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            ).count(),
            0,
        )

    def test_reopen_preserves_read_rejection_notification_and_later_approval_notifies(self):
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_WINDOW_SECONDS
        from notifications.models import Notification

        entry = self._entry(notes='Original')
        proposal = self._submit(entry, {'notes': 'Better notes'})
        reject_resp = self._reject(proposal, review_note='Rejected initially')
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK)

        proposal.refresh_from_db()
        notif_id = proposal.rejection_notification_id
        self.assertIsNotNone(notif_id)
        Notification.objects.filter(pk=notif_id).update(is_read=True)

        later = timezone.now() + timedelta(seconds=REJECTION_UNDO_WINDOW_SECONDS + 120)
        with mock.patch('django.utils.timezone.now', return_value=later):
            reopen_resp = self._reopen(
                proposal,
                {
                    'expected_proposal_updated_at': reject_resp.data['updated_at'],
                    'expected_proposal_revision': reject_resp.data['revision'],
                },
            )

        self.assertEqual(reopen_resp.status_code, status.HTTP_200_OK, reopen_resp.data)
        # Already-read rejection notification stays intact, and no new notification is created.
        self.assertTrue(Notification.objects.filter(pk=notif_id, is_read=True).exists())
        self.assertEqual(
            Notification.objects.filter(
                recipient=self.contributor,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            ).count(),
            1,
        )

        # Approving afterward sends the normal approval notification.
        approve_resp = self._approve(proposal)
        self.assertEqual(approve_resp.status_code, status.HTTP_200_OK, approve_resp.data)
        self.assertEqual(
            Notification.objects.filter(
                recipient=self.contributor,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            ).count(),
            2,
        )
        latest = (
            Notification.objects.filter(
                recipient=self.contributor,
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
            )
            .order_by('-id')
            .first()
        )
        self.assertIsNotNone(latest)
        self.assertEqual(latest.context['status'], PublicCropChangeProposal.STATUS_APPROVED)

    def test_reopen_new_publish_restores_draft_and_subsequent_approval_publishes(self):
        from datetime import timedelta
        from unittest import mock

        from django.utils import timezone

        from farm.services.public_crop_proposals import REJECTION_UNDO_WINDOW_SECONDS

        draft = PublicCrop.objects.create(
            name='Spinat',
            variety='Matador Reopen',
            status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species,
            created_by=self.contributor,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft,
            proposed_by=self.contributor,
            summary='New variety',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )

        reject_resp = self._reject(proposal, review_note='Accidental reject of draft')
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_REMOVED)

        # Rejected new_publish proposal is visible in the rejected queue listing.
        rejected_list = self.client.get(f'{API}pending-change-proposals/?status=rejected')
        self.assertEqual(rejected_list.status_code, status.HTTP_200_OK)
        self.assertIn(proposal.pk, [item['id'] for item in rejected_list.data['results']])

        later = timezone.now() + timedelta(seconds=REJECTION_UNDO_WINDOW_SECONDS + 30)
        with mock.patch('django.utils.timezone.now', return_value=later):
            reopen_resp = self._reopen(
                proposal,
                {
                    'expected_proposal_updated_at': reject_resp.data['updated_at'],
                    'expected_proposal_revision': reject_resp.data['revision'],
                },
            )
        self.assertEqual(reopen_resp.status_code, status.HTTP_200_OK, reopen_resp.data)
        draft.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_DRAFT)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

        # Subsequent approval publishes the entry normally.
        approve_resp = self._approve(proposal)
        self.assertEqual(approve_resp.status_code, status.HTTP_200_OK, approve_resp.data)
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)

    def test_reopen_permissions_and_conflict_guards(self):
        entry = self._entry(notes='Base')
        proposal = self._submit(entry, {'notes': 'Proposed'})
        reject_resp = self._reject(proposal)
        self.assertEqual(reject_resp.status_code, status.HTTP_200_OK)

        # Non-moderator is forbidden.
        forbidden = self._reopen(proposal, client=self.contributor_client)
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Optimistic concurrency mismatch refuses without mutating.
        stale = self._reopen(proposal, {'expected_proposal_revision': 999})
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(stale.data['code'], 'proposal_reopen_conflict')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)

        # Reopening an edit proposal whose target entry was removed is refused.
        entry.status = PublicCrop.STATUS_REMOVED
        entry.save(update_fields=['status'])
        removed_target = self._reopen(proposal)
        self.assertEqual(removed_target.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(removed_target.data['code'], 'proposal_reopen_conflict')
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_REJECTED)
        entry.status = PublicCrop.STATUS_PUBLISHED
        entry.save(update_fields=['status'])

        # Pending, approved, partially approved, and withdrawn proposals cannot be reopened.
        pending_proposal = self._submit(entry, {'notes': 'Still pending'})
        pending_reopen = self._reopen(pending_proposal)
        self.assertEqual(pending_reopen.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(pending_reopen.data['code'], 'reopen_not_rejected')

        approved_proposal = self._submit(entry, {'notes': 'Approved'})
        self.assertEqual(self._approve(approved_proposal).status_code, status.HTTP_200_OK)
        approved_reopen = self._reopen(approved_proposal)
        self.assertEqual(approved_reopen.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(approved_reopen.data['code'], 'reopen_not_rejected')

        # Restored new_publish draft cannot be reopened.
        draft = PublicCrop.objects.create(
            name='Spinat', variety='Restored Draft', status=PublicCrop.STATUS_DRAFT,
            crop_species=self.species, created_by=self.contributor,
        )
        draft_proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft, proposed_by=self.contributor, summary='New draft',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
        )
        self.assertEqual(self._reject(draft_proposal).status_code, status.HTTP_200_OK)
        restore_resp = self.other_moderator_client.post(f'{API}{draft.pk}/restore/')
        self.assertEqual(restore_resp.status_code, status.HTTP_200_OK)
        draft_conflict = self._reopen(draft_proposal)
        self.assertEqual(draft_conflict.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(draft_conflict.data['code'], 'proposal_reopen_conflict')
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)


class NotesOriginalReferenceReviewTest(ProposalReviewCase):
    """Original-language notes reference when adding a new language version (#3392)."""

    def _submit_notes(
        self,
        entry: PublicCrop,
        text: str,
        language_code: str | None,
    ) -> PublicCropChangeProposal:
        proposed_data: dict[str, Any] = {'notes': text}
        if language_code is not None:
            proposed_data[NOTES_LANGUAGE_KEY] = language_code
        entry.refresh_from_db()
        return PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            summary='Notes contribution',
            kind=PublicCropChangeProposal.KIND_EDIT,
            proposed_data=proposed_data,
            **edit_proposal_base(entry, ['notes'], notes_language_code=language_code),
        )

    def _notes_group(self, proposal: PublicCropChangeProposal) -> dict[str, Any]:
        review = self._review(proposal)
        return next(group for group in review['groups'] if group['key'] == 'notes')

    def _reject(self, proposal: PublicCropChangeProposal, **body: Any):
        proposal.refresh_from_db()
        return self.client.post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            {'review_note': 'Not needed.', **body},
            format='json',
        )

    def test_new_language_version_includes_original_notes_reference(self) -> None:
        entry = self._entry(
            variety='English Only',
            original_language_code='en',
            notes='Sow directly in cool soil.',
        )
        set_public_crop_note_translation(entry, 'en', 'Sow directly in cool soil.')
        proposal = self._submit_notes(entry, 'Direkt in kühlen Boden säen.', 'de')

        group = self._notes_group(proposal)
        self.assertEqual(group['notes_language_code'], 'de')
        self.assertEqual(group['current']['notes']['value'], '')
        self.assertEqual(group['changes']['notes'], 'added')
        self.assertEqual(
            group['notes_original_reference'],
            {'language_code': 'en', 'text': 'Sow directly in cool soil.'},
        )

    def test_new_language_version_falls_back_to_entry_notes_without_translation_row(self) -> None:
        entry = self._entry(
            variety='Legacy English',
            original_language_code='en',
            notes='Legacy English notes.',
        )
        proposal = self._submit_notes(entry, 'Deutsche Version.', 'de')

        group = self._notes_group(proposal)
        self.assertEqual(
            group['notes_original_reference'],
            {'language_code': 'en', 'text': 'Legacy English notes.'},
        )

    def test_modifying_existing_language_version_omits_reference(self) -> None:
        entry = self._entry(
            variety='Bilingual',
            original_language_code='en',
            notes='English original.',
        )
        set_public_crop_note_translation(entry, 'en', 'English original.')
        set_public_crop_note_translation(entry, 'de', 'Bestehende deutsche Notiz.')
        proposal = self._submit_notes(entry, 'Aktualisierte deutsche Notiz.', 'de')

        group = self._notes_group(proposal)
        self.assertEqual(group['notes_language_code'], 'de')
        self.assertEqual(group['current']['notes']['value'], 'Bestehende deutsche Notiz.')
        self.assertIsNone(group['notes_original_reference'])

    def test_modifying_original_language_omits_reference(self) -> None:
        entry = self._entry(
            variety='Original Edit',
            original_language_code='en',
            notes='English original.',
        )
        set_public_crop_note_translation(entry, 'en', 'English original.')
        proposal = self._submit_notes(entry, 'Improved English original.', 'en')

        group = self._notes_group(proposal)
        self.assertEqual(group['notes_language_code'], 'en')
        self.assertIsNone(group['notes_original_reference'])

    def test_entry_without_notes_or_without_original_notes_omits_reference(self) -> None:
        empty_entry = self._entry(variety='No Notes', original_language_code='en', notes='')
        empty_proposal = self._submit_notes(empty_entry, 'Erste deutsche Notiz.', 'de')
        self.assertIsNone(self._notes_group(empty_proposal)['notes_original_reference'])

        # Original language has no notes, even though another language translation exists.
        other_lang_entry = self._entry(
            variety='Other Lang Only', original_language_code='en', notes='',
        )
        set_public_crop_note_translation(other_lang_entry, 'fr', 'Notes en français.')
        other_lang_proposal = self._submit_notes(other_lang_entry, 'Deutsche Notiz.', 'de')
        self.assertIsNone(self._notes_group(other_lang_proposal)['notes_original_reference'])

    def test_legacy_proposal_without_notes_language_omits_reference(self) -> None:
        entry = self._entry(
            variety='Legacy Proposal',
            original_language_code='en',
            notes='English original.',
        )
        proposal = self._submit_notes(entry, 'Updated text.', None)

        group = self._notes_group(proposal)
        self.assertIsNone(group['notes_language_code'])
        self.assertIsNone(group['notes_original_reference'])

    def test_accept_and_reject_only_touch_proposed_language_version(self) -> None:
        entry = self._entry(
            variety='Approve Isolation',
            original_language_code='en',
            notes='English original.',
        )
        set_public_crop_note_translation(entry, 'en', 'English original.')
        accepted_proposal = self._submit_notes(entry, 'Deutsche Übersetzung.', 'de')

        self.assertEqual(self._approve(accepted_proposal).status_code, status.HTTP_200_OK)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'English original.')
        self.assertEqual(
            entry.descriptions_by_language(),
            {'en': 'English original.', 'de': 'Deutsche Übersetzung.'},
        )

        rejected_proposal = self._submit_notes(entry, 'Traduction française.', 'fr')
        self.assertEqual(
            self._notes_group(rejected_proposal)['notes_original_reference'],
            {'language_code': 'en', 'text': 'English original.'},
        )
        self.assertEqual(self._reject(rejected_proposal).status_code, status.HTTP_200_OK)
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'English original.')
        self.assertNotIn('fr', entry.descriptions_by_language())

