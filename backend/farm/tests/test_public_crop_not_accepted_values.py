"""A linked crop after a moderator's decision on its own contribution (#3232, #3257)."""

from __future__ import annotations

from typing import Any

from rest_framework import status
from rest_framework.test import APIClient
from rest_framework.test import APITestCase as DRFAPITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    CropCompanion,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
)
from farm.services.public_crops import ensure_public_crop_revision, update_public_crop_directly
from farm.tests.api_base import User

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

API = '/openfarmplanner/api'
OWN_VALUES: dict[str, Any] = {
    'growth_duration_pre_cultivation_days': 85, 'distance_within_row_m': 0.35, 'row_spacing_m': 0.4,
}
SPACINGS = ['distance_within_row_m', 'row_spacing_m']


class NotAcceptedValuesCase(DRFAPITestCase):
    """A contributor whose edits are reviewed, a moderator and a linked crop."""

    def setUp(self) -> None:
        self.contributor = self._user('contributor')
        self.moderator = self._user('moderator')
        grant_established_trust(self.moderator)
        grant_public_library_moderator_access(self.moderator)
        self.project = Project.objects.create(name='Garden', slug='garden')
        self.contributor_client = self._member_client(self.contributor)
        self.moderator_client = APIClient()
        self.moderator_client.force_authenticate(self.moderator)
        self.species = CropSpecies.objects.create(name='Beetroot')
        self.entry = PublicCrop.objects.create(
            name='Beetroot', status=PublicCrop.STATUS_PUBLISHED, crop_species=self.species,
            created_by=self.moderator, growth_duration_days=90, harvest_duration_days=20,
            distance_within_row_m=0.3, row_spacing_m=0.3,
        )
        ensure_public_crop_revision(self.entry)
        self.crop = Crop.objects.create(
            project=self.project, name='Beetroot', crop_species=self.species,
            source_public_crop=self.entry, source_public_version=1, harvest_duration_days=20,
            is_modified_from_source=True, **OWN_VALUES,
        )

    @staticmethod
    def _user(username: str) -> Any:
        user = User.objects.create_user(username=username, password='pw', is_active=True)
        record_acceptance(user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        return user

    def _member_client(self, user: Any, role: str = 'member') -> APIClient:
        ProjectMembership.objects.create(user=user, project=self.project, role=role)
        client = APIClient()
        client.force_authenticate(user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)
        return client

    def _sync(self, **fields: list[str]):
        self.entry.refresh_from_db()
        response = self.contributor_client.post(
            f'{API}/crops/{self.crop.pk}/public-sync/',
            {
                'public_crop_id': self.entry.pk, 'base_version': self.entry.version,
                'pull_fields': [], 'push_fields': [], 'pin_fields': [], **fields,
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response

    def _propose(self, fields: list[str] | None = None) -> PublicCropChangeProposal:
        self._sync(push_fields=fields or list(OWN_VALUES))
        return PublicCropChangeProposal.objects.get(status=PublicCropChangeProposal.STATUS_PENDING)

    def _approve(
        self, proposal: PublicCropChangeProposal, rejected: dict[str, str] | None = None,
        review_note: str = '',
    ):
        """Approve ``proposal``; ``rejected`` maps each rejected group to its note."""
        self.entry.refresh_from_db()
        body: dict[str, Any] = {
            'expected_version': self.entry.version, 'review_note': review_note,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
        }
        if rejected is not None:
            review = self.moderator_client.get(self._proposal_url(proposal, 'review')).data
            body['group_decisions'] = [
                {
                    'group': group['key'],
                    'decision': 'reject' if group['key'] in rejected else 'accept',
                    'note': rejected.get(group['key'], ''),
                }
                for group in review['groups']
            ]
        response = self.moderator_client.post(
            self._proposal_url(proposal, 'approve'), body, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response

    def _reject(self, proposal: PublicCropChangeProposal, note: str = ''):
        response = self.moderator_client.post(
            self._proposal_url(proposal, 'reject'), {'review_note': note}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response

    def _proposal_url(self, proposal: PublicCropChangeProposal, action: str) -> str:
        return f'{API}/public-crops/{self.entry.pk}/change-proposals/{proposal.pk}/{action}/'

    def _crop_data(self, client: APIClient | None = None) -> dict[str, Any]:
        response = (client or self.contributor_client).get(f'{API}/crops/{self.crop.pk}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _library_edit(self, **data: Any) -> None:
        self.entry.refresh_from_db()
        self.entry = update_public_crop_directly(
            public_crop=self.entry, user=self.moderator, data=data,
        )


    def _assert_state(self, blocked: str | None, *, update: bool = False, count: int = 0) -> None:
        """The crop, its list row, the preview, the bulk update and the library agree."""
        rows = self.contributor_client.get(f'{API}/crops/').data['results']
        row = next(row for row in rows if row['id'] == self.crop.pk)
        for data in (self._crop_data(), row):
            self.assertEqual(data['public_publish_blocked_reason'], blocked)
            self.assertEqual(data['public_update_available'], update)
            self.assertEqual(data['public_not_accepted_count'], count)
        preview = self.contributor_client.get(f'{API}/crops/{self.crop.pk}/public-update/')
        self.assertEqual(preview.data['available'], update)
        bulk = self.contributor_client.post(
            f'{API}/crops/bulk-library-update/preview/',
            {'expected_project_id': self.project.pk, 'crop_ids': [self.crop.pk]}, format='json',
        )
        self.assertEqual(bulk.status_code, status.HTTP_200_OK, bulk.data)
        self.assertEqual(
            bulk.data['items'][0]['status'], 'eligible' if update else 'up_to_date',
        )
        entry = self.contributor_client.get(f'{API}/public-crops/{self.entry.pk}/')
        self.assertEqual(
            entry.data['project_import_status']['is_up_to_date'],
            not update and blocked is not None,
        )


class NotAcceptedValuesStateTest(NotAcceptedValuesCase):
    def test_a_partly_accepted_contribution_leaves_the_rejected_values(self) -> None:
        proposal = self._propose()
        self._approve(proposal, rejected=dict.fromkeys(SPACINGS, ''))

        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED)
        self._assert_state('values_not_accepted', count=2)

    def test_a_rejected_contribution_leaves_every_proposed_value(self) -> None:
        self._reject(self._propose(), note='Please add a source.')

        self._assert_state('values_not_accepted', count=3)

    def test_a_fully_accepted_contribution_is_up_to_date(self) -> None:
        self._approve(self._propose())

        self._assert_state('no_local_changes')

    def test_changing_a_value_or_another_field_brings_the_contribution_back(self) -> None:
        self._reject(self._propose())

        for change in ({'row_spacing_m': 0.45}, {'harvest_duration_days': 25}):
            with self.subTest(change=change):
                Crop.objects.filter(pk=self.crop.pk).update(**change)
                self._assert_state(None)
                Crop.objects.filter(pk=self.crop.pk).update(
                    row_spacing_m=0.4, harvest_duration_days=20,
                )
        self._assert_state('values_not_accepted', count=3)

    def test_a_library_change_comes_first(self) -> None:
        self._approve(self._propose(), rejected=dict.fromkeys(SPACINGS, 'Too wide.'))
        self._library_edit(harvest_duration_days=30)

        self._assert_state(None, update=True)
        preview = self.contributor_client.get(f'{API}/crops/{self.crop.pk}/public-update/')
        changes = {change['field']: change for change in preview.data['changes']}
        self.assertEqual(set(changes), {'harvest_duration_days', *SPACINGS})
        self.assertFalse(changes['harvest_duration_days']['not_accepted'])
        self.assertEqual(changes['harvest_duration_days']['moderator_note'], '')
        for field in SPACINGS:
            self.assertTrue(changes[field]['not_accepted'])
            self.assertEqual(changes[field]['moderator_note'], 'Too wide.')

    def test_a_library_change_of_a_rejected_value_is_an_update(self) -> None:
        self._reject(self._propose())
        self._library_edit(row_spacing_m=0.32)

        self._assert_state(None, update=True)

    def test_an_unknown_baseline_keeps_offering_the_update(self) -> None:
        self._approve(self._propose(), rejected=dict.fromkeys(SPACINGS, ''))
        self.entry.revisions.filter(version=1).delete()

        self._assert_state(None, update=True)

    def test_a_value_the_library_adopts_later_is_not_open_anymore(self) -> None:
        self._reject(self._propose())
        self._library_edit(row_spacing_m=0.4)

        self._assert_state('values_not_accepted', count=2)

    def test_a_newer_contribution_replaces_the_older_decision(self) -> None:
        self._reject(self._propose())
        again = self._propose(['row_spacing_m'])

        data = self._crop_data()
        self.assertTrue(data['public_change_proposal_pending'])
        self.assertFalse(data['public_change_proposal_has_updates'])

        self._approve(again)
        self._assert_state('values_not_accepted', count=2)

    def test_a_withdrawn_contribution_does_not_replace_the_decision(self) -> None:
        self._reject(self._propose())
        again = self._propose(['row_spacing_m'])
        response = self.contributor_client.post(
            f'{API}/public-crops/my-contributions/{again.pk}/withdraw/', {}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        self._assert_state('values_not_accepted', count=3)

    def test_undoing_the_decision_leads_back_to_the_review(self) -> None:
        def undo(proposal: PublicCropChangeProposal, action: str, **body: str) -> None:
            proposal.refresh_from_db()
            response = self.moderator_client.post(
                self._proposal_url(proposal, action),
                {'expected_proposal_updated_at': proposal.updated_at.isoformat(), **body},
                format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            data = self._crop_data()
            self.assertTrue(data['public_change_proposal_pending'])
            self.assertFalse(data['public_change_proposal_has_updates'])
            self.assertFalse(data['public_update_available'])
            self.assertEqual(data['public_not_accepted_count'], 0)

        proposal = self._propose()
        approval = self._approve(proposal, rejected=dict.fromkeys(SPACINGS, ''))
        undo(proposal, 'undo-approve', undo_token=approval.data['approval_undo']['token'])
        self._reject(proposal)
        undo(proposal, 'reopen')

    def test_a_contribution_from_another_crop_does_not_count(self) -> None:
        self._reject(self._propose())
        PublicCropChangeProposal.objects.update(source_crop=None)

        self._assert_state(None)

    def test_a_new_entry_accepted_in_part_leaves_the_rejected_values(self) -> None:
        proposal = self._propose()
        self._reject(proposal)
        PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            status=PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
            proposed_data={'_rejected_new_entry_values': OWN_VALUES},
            group_decisions=[
                {'group': field, 'fields': [field], 'decision': 'reject', 'note': ''}
                for field in OWN_VALUES
            ],
        )

        self._assert_state('values_not_accepted', count=3)

    def test_the_library_import_changes_nothing(self) -> None:
        self._reject(self._propose())

        response = self.contributor_client.post(
            f'{API}/public-crops/{self.entry.pk}/import/', {'mode': 'auto'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'unchanged')


class NotAcceptedValuesSyncTest(NotAcceptedValuesCase):
    def _preview_response(self, client: APIClient | None = None) -> dict[str, Any]:
        response = (client or self.contributor_client).get(
            f'{API}/crops/{self.crop.pk}/public-sync/', {'public_crop_id': self.entry.pk},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _preview(self, client: APIClient | None = None) -> dict[str, dict[str, Any]]:
        return {change['field']: change for change in self._preview_response(client)['changes']}

    def _reject_spacings(
        self, *, review_note: str = 'Thank you!', distance_note: str = 'Which source?',
    ) -> None:
        self._approve(
            self._propose(),
            rejected={'distance_within_row_m': distance_note, 'row_spacing_m': ''},
            review_note=review_note,
        )

    def test_the_preview_separates_field_notes_from_the_general_note(self) -> None:
        self._reject_spacings()

        data = self._preview_response()
        changes = {change['field']: change for change in data['changes']}

        self.assertEqual(set(changes), set(SPACINGS))
        self.assertTrue(all(change['not_accepted'] for change in changes.values()))
        self.assertEqual(changes['distance_within_row_m']['moderator_note'], 'Which source?')
        self.assertEqual(changes['row_spacing_m']['moderator_note'], '')
        self.assertEqual(
            data['moderator_notes'],
            [{'note': 'Thank you!', 'fields': SPACINGS}],
        )

    def test_complete_rejection_keeps_general_note_out_of_fields(self) -> None:
        self._reject(self._propose(), note='Please cite a source.')
        self._library_edit(harvest_duration_days=30)

        sync_data = self._preview_response()
        update_data = self.contributor_client.get(
            f'{API}/crops/{self.crop.pk}/public-update/',
        ).data

        for payload in (sync_data, update_data):
            changes = {change['field']: change for change in payload['changes']}
            for field in OWN_VALUES:
                self.assertTrue(changes[field]['not_accepted'])
                self.assertEqual(changes[field]['moderator_note'], '')
            self.assertEqual(len(payload['moderator_notes']), 1)
            self.assertEqual(payload['moderator_notes'][0]['note'], 'Please cite a source.')
            self.assertEqual(set(payload['moderator_notes'][0]['fields']), set(OWN_VALUES))

    def test_without_general_note_moderator_notes_is_empty(self) -> None:
        self._reject_spacings(review_note='')

        data = self._preview_response()
        changes = {change['field']: change for change in data['changes']}

        self.assertEqual(changes['distance_within_row_m']['moderator_note'], 'Which source?')
        self.assertEqual(changes['row_spacing_m']['moderator_note'], '')
        self.assertEqual(data['moderator_notes'], [])

    def test_several_contributions_group_general_notes_with_their_fields(self) -> None:
        self._reject(self._propose(['distance_within_row_m']), note='Needs spacing source.')
        self._reject(self._propose(['row_spacing_m']), note='Too wide for open field.')

        data = self._preview_response()
        self.assertEqual(
            data['moderator_notes'],
            [
                {'note': 'Needs spacing source.', 'fields': ['distance_within_row_m']},
                {'note': 'Too wide for open field.', 'fields': ['row_spacing_m']},
            ],
        )

    def test_identical_general_notes_from_several_contributions_are_deduplicated(self) -> None:
        self._reject(self._propose(['distance_within_row_m']), note='Please add a source.')
        self._reject(self._propose(['row_spacing_m']), note='Please add a source.')

        data = self._preview_response()
        self.assertEqual(
            data['moderator_notes'],
            [{'note': 'Please add a source.', 'fields': SPACINGS}],
        )

    def test_only_the_contributor_and_project_admins_read_the_notes(self) -> None:
        self._reject_spacings()
        self._library_edit(harvest_duration_days=30)
        member = self._member_client(self._user('member'))
        admin = self._member_client(self._user('admin'), role='admin')

        for client, readable in ((member, False), (admin, True), (self.contributor_client, True)):
            with self.subTest(readable=readable):
                sync_data = self._preview_response(client)
                update_data = client.get(f'{API}/crops/{self.crop.pk}/public-update/').data
                for payload in (sync_data, update_data):
                    changes = {change['field']: change for change in payload['changes']}
                    self.assertTrue(changes['distance_within_row_m']['not_accepted'])
                    self.assertEqual(
                        changes['distance_within_row_m']['moderator_note'],
                        'Which source?' if readable else '',
                    )
                    self.assertEqual(changes['row_spacing_m']['moderator_note'], '')
                    self.assertEqual(
                        payload['moderator_notes'],
                        [{'note': 'Thank you!', 'fields': SPACINGS}] if readable else [],
                    )
                crop_text = str(self._crop_data(client))
                self.assertNotIn('Which source?', crop_text)
                self.assertNotIn('Thank you!', crop_text)

    def test_notes_on_a_contribution_from_elsewhere_stay_private_to_their_author(self) -> None:
        self._reject_spacings()
        other = Project.objects.create(name='Elsewhere', slug='elsewhere')
        PublicCropChangeProposal.objects.update(source_project=other)
        admin = self._member_client(self._user('admin'), role='admin')

        admin_data = self._preview_response(admin)
        admin_changes = {change['field']: change for change in admin_data['changes']}
        self.assertEqual(admin_changes['distance_within_row_m']['moderator_note'], '')
        self.assertEqual(admin_data['moderator_notes'], [])

        author_data = self._preview_response()
        author_changes = {change['field']: change for change in author_data['changes']}
        self.assertEqual(author_changes['distance_within_row_m']['moderator_note'], 'Which source?')
        self.assertEqual(
            author_data['moderator_notes'],
            [{'note': 'Thank you!', 'fields': SPACINGS}],
        )

    def test_keeping_the_values_locally_ends_the_state_without_a_contribution(self) -> None:
        self._reject_spacings()

        self._sync(pin_fields=SPACINGS)

        self.crop.refresh_from_db()
        for field, value in OWN_VALUES.items():
            self.assertAlmostEqual(float(getattr(self.crop, field)), value)
        self.assertEqual(PublicCropChangeProposal.objects.count(), 1)
        data = self._crop_data()
        self.assertEqual(data['public_publish_blocked_reason'], 'no_local_changes')
        self.assertEqual(data['public_not_accepted_count'], 0)
        self.assertEqual(sorted(data['library_pinned_fields']), sorted(SPACINGS))
        self.assertFalse(any(change['not_accepted'] for change in self._preview().values()))

    def test_proposing_one_value_again_submits_only_that_value(self) -> None:
        self._reject_spacings()

        self._sync(push_fields=['row_spacing_m'], pin_fields=['distance_within_row_m'])

        proposal = PublicCropChangeProposal.objects.get(
            status=PublicCropChangeProposal.STATUS_PENDING,
        )
        submitted = {key for key in proposal.proposed_data if not key.startswith('_')}
        self.assertEqual(submitted, {'row_spacing_m'})


class NotAcceptedValuesFieldsTest(NotAcceptedValuesCase):
    """Every kind of field value is recognized again after a rejection."""

    VALUES: dict[str, Any] = {
        'cultivation_types': ['direct_sowing', 'pre_cultivation'],
        'cultivation_type': 'direct_sowing',
        'seed_rate_by_cultivation': {'direct_sowing': {'value': 2.5, 'unit': 'g_per_m2'}},
        'germination_light_requirement': 'light',
        'thousand_kernel_weight_g': 12.5,
        'harvest_method': 'per_plant',
        'notes': 'Sow in rows.',
    }

    def test_rejected_values_of_all_kinds_are_not_accepted(self) -> None:
        for field, value in self.VALUES.items():
            setattr(self.crop, field, value)
        self.crop.save()
        fields = [
            change['field'] for change in self.contributor_client.get(
                f'{API}/crops/{self.crop.pk}/public-sync/', {'public_crop_id': self.entry.pk},
            ).data['changes'] if change['pushable']
        ]
        self.assertLessEqual({'notes', 'seed_rate_by_cultivation'}, set(fields))
        self._reject(self._propose(fields))

        data = self._crop_data()

        self.assertEqual(data['public_publish_blocked_reason'], 'values_not_accepted')
        self.assertEqual(data['public_not_accepted_count'], len(fields))


class AcceptedValuesTest(NotAcceptedValuesCase):
    """Accepted values count as synced: editing one is no library update (#3257)."""

    def _set(self, **values: Any) -> None:
        for field, value in values.items():
            setattr(self.crop, field, value)
        self.crop.save()

    def _refresh_crop(self) -> None:
        self.crop.refresh_from_db()

    def _update_changes(self) -> dict[str, dict[str, Any]]:
        response = self.contributor_client.get(f'{API}/crops/{self.crop.pk}/public-update/')
        return {change['field']: change for change in response.data['changes']}

    def _bulk_groups(self) -> dict[str, dict[str, Any]]:
        response = self.contributor_client.post(
            f'{API}/crops/bulk-library-update/preview/',
            {'expected_project_id': self.project.pk, 'crop_ids': [self.crop.pk]}, format='json',
        )
        return {group['group']: group for group in response.data['items'][0]['groups']}

    def _approve_all_and_refresh(self) -> None:
        self._approve(self._propose())
        self._refresh_crop()

    def test_editing_an_accepted_value_offers_the_contribution(self) -> None:
        self._approve_all_and_refresh()

        self._set(growth_duration_days=95)

        self._assert_state(None)

    def test_editing_a_partly_accepted_contributions_value_offers_the_contribution(self) -> None:
        self._approve(self._propose(), rejected=dict.fromkeys(SPACINGS, ''))
        self._refresh_crop()

        self._set(growth_duration_days=95)

        self._assert_state(None)

    def test_going_back_to_the_earlier_value_offers_the_contribution(self) -> None:
        self._approve_all_and_refresh()

        self._set(growth_duration_days=90)

        self._assert_state(None)

        self._set(growth_duration_days=85)

        self._assert_state('no_local_changes')

    def test_another_change_of_the_library_is_still_offered(self) -> None:
        proposal = self._propose()
        self._library_edit(harvest_duration_days=30)
        self._approve(proposal)
        self._refresh_crop()
        self._set(growth_duration_days=95)

        self._assert_state(None, update=True)
        self.assertEqual(
            set(self._update_changes()), {'harvest_duration_days', GROWTH_FIELD},
        )

    def test_the_update_keeps_an_edited_accepted_value_as_the_own_change(self) -> None:
        self._approve_all_and_refresh()
        self._library_edit(harvest_duration_days=30)

        for own_value in (95, 90):
            with self.subTest(own_value=own_value):
                self._set(growth_duration_days=own_value)
                self._assert_state(None, update=True)
                changes = self._update_changes()
                self.assertTrue(changes['growth_duration_pre_cultivation_days']['locally_changed'])
                self.assertFalse(changes['harvest_duration_days']['locally_changed'])
                group = self._bulk_groups()['growth_duration_pre_cultivation_days']
                self.assertEqual(group['classification'], 'conflict')
                self.assertEqual(group['conflict_reason'], 'local_modified')

    def test_a_later_library_change_of_an_accepted_value_is_an_update(self) -> None:
        self._approve_all_and_refresh()

        # The second one puts back what the entry held before the approval.
        for library_value in (80, 90):
            with self.subTest(library_value=library_value):
                self._library_edit(growth_duration_days=library_value)
                self._assert_state(None, update=True)
                self.assertFalse(
                    self._update_changes()[GROWTH_FIELD]['locally_changed'],
                )

    def test_a_sync_after_the_approval_replaces_the_accepted_value(self) -> None:
        self._approve_all_and_refresh()
        self._library_edit(growth_duration_days=80)
        self._sync(pull_fields=['growth_duration_days'])
        self._refresh_crop()

        self._set(growth_duration_days=95)

        self._assert_state(None)

    def test_the_latest_of_several_accepted_contributions_counts(self) -> None:
        self._approve_all_and_refresh()
        self._set(growth_duration_days=95)
        self._approve(self._propose(['growth_duration_days']))
        self._refresh_crop()
        self._assert_state('no_local_changes')

        self._set(growth_duration_days=85)

        self._assert_state(None)

    def test_a_later_rejection_keeps_the_earlier_acceptance(self) -> None:
        self._approve_all_and_refresh()
        synced_version = self.crop.source_public_version
        self._set(growth_duration_days=95)
        self._reject(self._propose(['growth_duration_days']))
        # A contribution that did not come with a sync leaves the version behind.
        Crop.objects.filter(pk=self.crop.pk).update(source_public_version=synced_version)

        self._assert_state('values_not_accepted', count=1)

        self._set(growth_duration_days=100)

        self._assert_state(None)

    def test_an_undone_approval_does_not_count(self) -> None:
        proposal = self._propose()
        approval = self._approve(proposal)
        proposal.refresh_from_db()
        response = self.moderator_client.post(
            self._proposal_url(proposal, 'undo-approve'),
            {
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
                'undo_token': approval.data['approval_undo']['token'],
            },
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self._library_edit(growth_duration_days=85)
        self._refresh_crop()

        self._set(growth_duration_days=95)

        self._assert_state(None, update=True)

    def test_values_an_approval_completes_count_as_accepted_too(self) -> None:
        self._set(sowing_depth_m=0.02, germination_light_requirement='light')
        self._approve_all_after(['sowing_depth_m', 'germination_light_requirement'])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.germination_types, ['light'])

        self._set(
            sowing_depth_m=0.04, sowing_depth_max_m=0.04, germination_light_requirement='dark',
        )

        self._assert_state(None)

    def test_an_accepted_translation_of_the_note_counts(self) -> None:
        self.entry.original_language_code = 'en'
        self.entry.save(update_fields=['original_language_code'])
        self._set(notes='Reihen säen.', notes_language_code='de')
        self._approve_all_after(['notes'])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.descriptions_by_language()['de'], 'Reihen säen.')

        self._set(notes='Dicht säen.')

        self._assert_state(None)

    def test_accepted_neighbours_count(self) -> None:
        relation = CropCompanion.objects.create(
            project=self.project, crop=self.crop, companion_text='Onion', kind='good',
        )
        relation.companion_text = ''
        relation.companion_crop = Crop.objects.create(
            project=self.project, name='Onion',
            crop_species=CropSpecies.objects.create(name='Onion'),
        )
        relation.save()
        self._approve_all_after(['companions'])
        self.entry.refresh_from_db()
        self.assertEqual([item['kind'] for item in self.entry.companions], ['good'])

        relation.kind = 'bad'
        relation.save()

        self._assert_state(None)

    def test_a_pinned_accepted_value_is_no_change_of_the_library(self) -> None:
        self._approve_all_and_refresh()
        self._set(growth_duration_days=95, library_pinned_fields=['growth_duration_days'])
        self._library_edit(harvest_duration_days=30)

        response = self.contributor_client.get(f'{API}/crops/{self.crop.pk}/public-update/')

        self.assertTrue(response.data['available'])
        self.assertEqual(response.data['pinned_changes'], [])

    def _approve_all_after(self, fields: list[str]) -> None:
        self._approve(self._propose(fields))
        self._refresh_crop()

    def test_an_inherited_value_of_a_variety_counts(self) -> None:
        kultur = self.crop
        entry = PublicCrop.objects.create(
            name='Beetroot', variety='Chioggia', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.moderator, growth_duration_days=90,
        )
        ensure_public_crop_revision(entry)
        self.entry = entry
        self.crop = Crop.objects.create(
            project=self.project, name='Beetroot', variety='Chioggia',
            crop_species=self.species, source_public_crop=entry, source_public_version=1,
            is_modified_from_source=True,
        )
        self._approve_all_after(['growth_duration_days'])

        Crop.objects.filter(pk=kultur.pk).update(growth_duration_pre_cultivation_days=95)

        data = self._crop_data()
        self.assertIsNone(data['public_publish_blocked_reason'])
        self.assertFalse(data['public_update_available'])

    def test_another_project_linked_to_the_entry_is_offered_the_update(self) -> None:
        other = Project.objects.create(name='Elsewhere', slug='elsewhere')
        ProjectMembership.objects.create(user=self.contributor, project=other, role='member')
        linked = Crop.objects.create(
            project=other, name='Beetroot', crop_species=self.species,
            source_public_crop=self.entry, source_public_version=1, growth_duration_days=95,
            is_modified_from_source=True,
        )
        self._approve_all_and_refresh()

        response = self.contributor_client.get(
            f'{API}/crops/{linked.pk}/', HTTP_X_PROJECT_ID=str(other.pk),
        )

        self.assertTrue(response.data['public_update_available'])


class ReviewEarlierDeclinedValuesTest(NotAcceptedValuesCase):
    """Moderator review dialog shows earlier declined values of the same contributor (#3360)."""

    def _review_data(self, proposal: PublicCropChangeProposal) -> dict[str, Any]:
        response = self.moderator_client.get(self._proposal_url(proposal, 'review'))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _undo(self, proposal: PublicCropChangeProposal, action: str, **body: str) -> None:
        proposal.refresh_from_db()
        response = self.moderator_client.post(
            self._proposal_url(proposal, action),
            {'expected_proposal_updated_at': proposal.updated_at.isoformat(), **body},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_partial_approval_separates_field_notes_from_general_note(self) -> None:
        first = self._propose()
        self._approve(
            first,
            rejected={'distance_within_row_m': 'Bitte Quelle angeben.', 'row_spacing_m': ''},
            review_note='Allgemeine Rückmeldung',
        )
        first.refresh_from_db()
        # Add a new field alongside the re-proposed declined fields.
        Crop.objects.filter(pk=self.crop.pk).update(harvest_duration_days=25)
        reproposed = self._propose([*SPACINGS, 'harvest_duration_days'])

        earlier = self._review_data(reproposed)['earlier_declined_values']

        self.assertEqual(set(earlier), set(SPACINGS))
        self.assertNotIn('harvest_duration_days', earlier)
        self.assertEqual(earlier['distance_within_row_m'], {
            'proposal_id': first.pk,
            'reviewed_at': first.reviewed_at.isoformat(),
            'note': 'Bitte Quelle angeben.',
            'general_note': 'Allgemeine Rückmeldung',
        })
        self.assertEqual(earlier['row_spacing_m'], {
            'proposal_id': first.pk,
            'reviewed_at': first.reviewed_at.isoformat(),
            'note': '',
            'general_note': 'Allgemeine Rückmeldung',
        })

    def test_complete_rejection_keeps_general_note_out_of_field_notes(self) -> None:
        first = self._propose()
        self._reject(first, note='Bitte erst prüfen.')
        first.refresh_from_db()
        reproposed = self._propose()

        earlier = self._review_data(reproposed)['earlier_declined_values']

        self.assertEqual(set(earlier), set(OWN_VALUES))
        for field in OWN_VALUES:
            self.assertEqual(earlier[field], {
                'proposal_id': first.pk,
                'reviewed_at': first.reviewed_at.isoformat(),
                'note': '',
                'general_note': 'Bitte erst prüfen.',
            })

    def test_several_earlier_contributions_keep_each_general_note_with_its_field(self) -> None:
        first = self._propose(SPACINGS)
        self._reject(first, note='Bitte Quelle für Abstände nennen.')
        first.refresh_from_db()

        second = self._propose(['growth_duration_pre_cultivation_days'])
        self._reject(second, note='Wachstumsdauer bitte nochmal prüfen.')
        second.refresh_from_db()

        reproposed = self._propose()
        earlier = self._review_data(reproposed)['earlier_declined_values']

        self.assertEqual(set(earlier), set(OWN_VALUES))
        for field in SPACINGS:
            self.assertEqual(earlier[field], {
                'proposal_id': first.pk,
                'reviewed_at': first.reviewed_at.isoformat(),
                'note': '',
                'general_note': 'Bitte Quelle für Abstände nennen.',
            })
        self.assertEqual(earlier['growth_duration_pre_cultivation_days'], {
            'proposal_id': second.pk,
            'reviewed_at': second.reviewed_at.isoformat(),
            'note': '',
            'general_note': 'Wachstumsdauer bitte nochmal prüfen.',
        })

    def test_earlier_decision_without_general_note_returns_empty_general_note(self) -> None:
        first = self._propose()
        self._approve(
            first,
            rejected={'distance_within_row_m': 'Bitte Quelle angeben.', 'row_spacing_m': ''},
            review_note='',
        )
        first.refresh_from_db()
        reproposed = self._propose(SPACINGS)

        earlier = self._review_data(reproposed)['earlier_declined_values']
        self.assertEqual(earlier['distance_within_row_m'], {
            'proposal_id': first.pk,
            'reviewed_at': first.reviewed_at.isoformat(),
            'note': 'Bitte Quelle angeben.',
            'general_note': '',
        })
        self.assertEqual(earlier['row_spacing_m'], {
            'proposal_id': first.pk,
            'reviewed_at': first.reviewed_at.isoformat(),
            'note': '',
            'general_note': '',
        })

    def test_changed_value_is_not_marked(self) -> None:
        self._reject(self._propose(), note='Zu weit.')
        Crop.objects.filter(pk=self.crop.pk).update(row_spacing_m=0.45)
        reproposed = self._propose(['row_spacing_m', 'distance_within_row_m'])

        earlier = self._review_data(reproposed)['earlier_declined_values']

        self.assertEqual(set(earlier), {'distance_within_row_m'})
        self.assertNotIn('row_spacing_m', earlier)

    def test_several_decisions_show_newest_decline_and_newer_approval_clears_mark(self) -> None:
        first = self._propose(['row_spacing_m'])
        self._reject(first, note='Erste Begründung')
        second = self._propose(['row_spacing_m'])
        self._reject(second, note='Zweite Begründung')
        second.refresh_from_db()

        third = self._propose(['row_spacing_m'])
        earlier = self._review_data(third)['earlier_declined_values']
        self.assertEqual(earlier['row_spacing_m']['proposal_id'], second.pk)
        self.assertEqual(earlier['row_spacing_m']['note'], '')
        self.assertEqual(earlier['row_spacing_m']['general_note'], 'Zweite Begründung')
        self.assertEqual(earlier['row_spacing_m']['reviewed_at'], second.reviewed_at.isoformat())

        # Approving the value later supersedes the earlier declines; even if
        # the entry moves back and the contributor proposes the same value
        # again, the newest decision was an approval, not a decline.
        self._approve(third)
        self._library_edit(row_spacing_m=0.3)
        Crop.objects.filter(pk=self.crop.pk).update(row_spacing_m=0.4)
        fourth = self._propose(['row_spacing_m'])
        self.assertEqual(self._review_data(fourth)['earlier_declined_values'], {})

    def test_undone_partial_approval_and_reopened_rejection_no_longer_count(self) -> None:
        first = self._propose()
        approval = self._approve(
            first,
            rejected={'row_spacing_m': 'Abgelehnt'},
            review_note='Teilweise angenommen',
        )
        self._undo(first, 'undo-approve', undo_token=approval.data['approval_undo']['token'])
        other_open = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            proposed_by=self.contributor,
            summary='Re-proposal while first was undone',
            proposed_data={'row_spacing_m': 0.4},
            base_version=self.entry.version,
        )
        self.assertEqual(self._review_data(other_open)['earlier_declined_values'], {})

        # Reject and reopen: the reopened decision no longer counts either.
        self._reject(first, note='Komplett abgelehnt')
        self.assertIn('row_spacing_m', self._review_data(other_open)['earlier_declined_values'])
        self._undo(first, 'reopen')
        self.assertEqual(self._review_data(other_open)['earlier_declined_values'], {})

    def test_other_contributors_declined_value_is_not_marked(self) -> None:
        self._reject(self._propose(['row_spacing_m']), note='Von anderem Konto')
        other_user = self._user('other-contributor')
        other_proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            proposed_by=other_user,
            summary='Same value from another contributor',
            proposed_data={'row_spacing_m': 0.4},
            base_version=self.entry.version,
        )

        self.assertEqual(self._review_data(other_proposal)['earlier_declined_values'], {})

    def test_partially_approved_new_publish_marks_reproposed_rejected_field(self) -> None:
        first = self._propose()
        self._reject(first)
        PublicCropChangeProposal.objects.filter(pk=first.pk).update(
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            status=PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
            proposed_data={'_rejected_new_entry_values': {'row_spacing_m': 0.4}},
            group_decisions=[{
                'group': 'row_spacing_m',
                'fields': ['row_spacing_m'],
                'decision': 'reject',
                'note': 'Bei neuem Eintrag nicht übernommen',
            }],
        )
        reproposed = self._propose(['row_spacing_m'])

        earlier = self._review_data(reproposed)['earlier_declined_values']
        self.assertEqual(earlier['row_spacing_m']['proposal_id'], first.pk)
        self.assertEqual(earlier['row_spacing_m']['note'], 'Bei neuem Eintrag nicht übernommen')
        self.assertEqual(earlier['row_spacing_m']['general_note'], '')

    def test_api_token_moderation_detail_omits_earlier_declined_values(self) -> None:
        from farm.models import ProjectApiToken

        self._reject(self._propose(['row_spacing_m']), note='Moderator-Notiz')
        reproposed = self._propose(['row_spacing_m'])
        ProjectMembership.objects.create(user=self.moderator, project=self.project, role='admin')
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator, project=self.project, name='Moderation token',
            scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        response = token_client.get(f'{API}/public-crops/moderation-queue/{reproposed.pk}/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertNotIn('earlier_declined_values', response.data['review'])

    def test_review_query_count_does_not_grow_with_number_of_fields(self) -> None:
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        many_fields: dict[str, Any] = {
            'growth_duration_pre_cultivation_days': 85,
            'harvest_duration_days': 25,
            'propagation_duration_days': 28,
            'distance_within_row_m': 0.35,
            'row_spacing_m': 0.4,
            'sowing_depth_m': 0.02,
            'thousand_kernel_weight_g': 12.5,
            'nutrient_demand': 'medium',
        }
        # Several prior decisions on the entry so the history query returns multiple rows.
        for note in ('Erste Entscheidung', 'Zweite Entscheidung'):
            prior = PublicCropChangeProposal.objects.create(
                public_crop=self.entry,
                proposed_by=self.contributor,
                summary=note,
                proposed_data=many_fields,
                base_version=self.entry.version,
            )
            self._reject(prior, note=note)

        one_field = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            proposed_by=self.contributor,
            summary='One field',
            proposed_data={'growth_duration_pre_cultivation_days': 85},
            base_version=self.entry.version,
        )
        eight_fields = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            proposed_by=self.contributor,
            summary='Eight fields',
            proposed_data=many_fields,
            base_version=self.entry.version,
        )

        # Warm one-off auth/permission lookups.
        self._review_data(one_field)

        with CaptureQueriesContext(connection) as one_field_queries:
            one_data = self._review_data(one_field)
        self.assertEqual(set(one_data['earlier_declined_values']), {GROWTH_FIELD})

        with self.assertNumQueries(len(one_field_queries)):
            eight_data = self._review_data(eight_fields)
        self.assertEqual(set(eight_data['earlier_declined_values']), set(many_fields))

