"""A linked crop after a moderator's decision on its own contribution (#3232)."""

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
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
)
from farm.services.public_crops import ensure_public_crop_revision, update_public_crop_directly
from farm.tests.api_base import User

API = '/openfarmplanner/api'
OWN_VALUES: dict[str, Any] = {
    'growth_duration_days': 85, 'distance_within_row_m': 0.35, 'row_spacing_m': 0.4,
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


class NotAcceptedValuesStateTest(NotAcceptedValuesCase):
    def _assert_state(self, blocked: str | None, *, update: bool = False, count: int = 0) -> None:
        """The crop, the update preview, the bulk update and the library agree."""
        data = self._crop_data()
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
    def _preview(self, client: APIClient | None = None) -> dict[str, dict[str, Any]]:
        response = (client or self.contributor_client).get(
            f'{API}/crops/{self.crop.pk}/public-sync/', {'public_crop_id': self.entry.pk},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return {change['field']: change for change in response.data['changes']}

    def _reject_spacings(self) -> None:
        self._approve(
            self._propose(),
            rejected={'distance_within_row_m': 'Which source?', 'row_spacing_m': ''},
            review_note='Thank you!',
        )

    def test_the_preview_names_the_decision_and_its_note(self) -> None:
        self._reject_spacings()

        changes = self._preview()

        self.assertEqual(set(changes), set(SPACINGS))
        self.assertTrue(all(change['not_accepted'] for change in changes.values()))
        self.assertEqual(changes['distance_within_row_m']['moderator_note'], 'Which source?')
        self.assertEqual(changes['row_spacing_m']['moderator_note'], 'Thank you!')

    def test_only_the_contributor_and_project_admins_read_the_note(self) -> None:
        self._reject_spacings()
        self._library_edit(harvest_duration_days=30)
        member = self._member_client(self._user('member'))
        admin = self._member_client(self._user('admin'), role='admin')

        for client, readable in ((member, False), (admin, True), (self.contributor_client, True)):
            with self.subTest(readable=readable):
                update = client.get(f'{API}/crops/{self.crop.pk}/public-update/').data['changes']
                for changes in (
                    self._preview(client), {change['field']: change for change in update},
                ):
                    self.assertTrue(changes['distance_within_row_m']['not_accepted'])
                    self.assertEqual(
                        changes['distance_within_row_m']['moderator_note'],
                        'Which source?' if readable else '',
                    )
                self.assertNotIn('Which source?', str(self._crop_data(client)))

    def test_a_note_on_a_contribution_from_elsewhere_stays_private_to_its_author(self) -> None:
        self._reject_spacings()
        other = Project.objects.create(name='Elsewhere', slug='elsewhere')
        PublicCropChangeProposal.objects.update(source_project=other)
        admin = self._member_client(self._user('admin'), role='admin')

        self.assertEqual(self._preview(admin)['distance_within_row_m']['moderator_note'], '')
        self.assertEqual(
            self._preview()['distance_within_row_m']['moderator_note'], 'Which source?',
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
