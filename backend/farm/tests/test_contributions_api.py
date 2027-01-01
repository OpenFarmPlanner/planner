"""Tests for contributor-facing crop-library contribution endpoints and MCP tools (#2502).

Covers:
- Own contributions list (newest first, all kinds & statuses, header status counts, filters)
- Detail view (field diff against base revision for pending AND decided proposals,
  per-field outcomes, moderator comments, merged target, privacy guarantees)
- Withdrawal of pending edit & new-publish proposals (removes from moderation queue,
  clears pending chip, preserves in history, forbids withdrawing decided/foreign proposals)
- Project-admin read-only view with strict cross-project isolation (members only see own,
  project admins only see contributions made from THAT project, never from other projects)
- Session auth, project API token scoping, and MCP tools/list & tools/call parity (#952)
"""

from __future__ import annotations

import json
from typing import Any

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.models import AccountTrustProfile, PublicProfile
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
from farm.services import public_crop_proposals
from farm.services.public_crops import (
    NOTES_LANGUAGE_KEY,
    queue_public_crop_version_restore,
    set_public_crop_note_translation,
)

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

User = get_user_model()

MY_LIST_URL = '/openfarmplanner/api/public-crops/my-contributions/'
PROJECT_LIST_URL = '/openfarmplanner/api/public-crops/project-contributions/'
MODERATION_QUEUE_URL = '/openfarmplanner/api/public-crops/moderation-queue/'
MCP_URL = '/openfarmplanner/api/mcp/'


def _my_detail_url(proposal_id: int) -> str:
    return f'{MY_LIST_URL}{proposal_id}/'


def _my_withdraw_url(proposal_id: int) -> str:
    return f'{MY_LIST_URL}{proposal_id}/withdraw/'


def _project_detail_url(proposal_id: int) -> str:
    return f'{PROJECT_LIST_URL}{proposal_id}/'


class CropLibraryContributionsApiTests(APITestCase):
    """Comprehensive API, permission, tenancy, and MCP tests for #2502."""

    def setUp(self) -> None:
        self.project_a = Project.objects.create(name='Pilot Farm Alpha', slug='pilot-farm-alpha')
        self.project_b = Project.objects.create(name='Other Farm Beta', slug='other-farm-beta')

        self.admin_a = User.objects.create_user(
            username='admin-alpha',
            email='admin-alpha@example.com',
            password='pw',
            first_name='Alice',
            last_name='Admin',
        )
        self.member_a = User.objects.create_user(
            username='member-alpha',
            email='member-alpha@example.com',
            password='pw',
            first_name='Bob',
            last_name='Grower',
        )
        self.outsider = User.objects.create_user(
            username='outsider-beta',
            email='outsider-beta@example.com',
            password='pw',
            first_name='Cara',
            last_name='Outsider',
        )
        self.moderator = User.objects.create_user(
            username='lib-moderator',
            email='lib-moderator@example.com',
            password='pw',
            first_name='Mona',
            last_name='Mod',
        )
        grant_public_library_moderator_access(self.moderator)

        PublicProfile.objects.update_or_create(
            user=self.member_a, defaults={'public_display_name': 'Bob Public'},
        )
        PublicProfile.objects.update_or_create(
            user=self.moderator, defaults={'public_display_name': 'Mona Reviewer'},
        )
        AccountTrustProfile.objects.update_or_create(
            user=self.member_a,
            defaults={'trust_level': AccountTrustProfile.TRUST_NEW},
        )
        AccountTrustProfile.objects.update_or_create(
            user=self.admin_a,
            defaults={'trust_level': AccountTrustProfile.TRUST_NEW},
        )

        # Admin A is admin of Project A (and also admin of Project B to test token isolation).
        ProjectMembership.objects.create(
            project=self.project_a, user=self.admin_a, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            project=self.project_b, user=self.admin_a, role=ProjectMembership.ROLE_ADMIN,
        )
        # Member A belongs to BOTH Project A and Project B.
        ProjectMembership.objects.create(
            project=self.project_a, user=self.member_a, role=ProjectMembership.ROLE_MEMBER,
        )
        ProjectMembership.objects.create(
            project=self.project_b, user=self.member_a, role=ProjectMembership.ROLE_MEMBER,
        )
        ProjectMembership.objects.create(
            project=self.project_b, user=self.outsider, role=ProjectMembership.ROLE_ADMIN,
        )

        self.tomato_species, _ = CropSpecies.objects.get_or_create(
            name='Tomate', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        self.carrot_species, _ = CropSpecies.objects.get_or_create(
            name='Karotte', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )

        self.published_tomato = PublicCrop.objects.create(
            name='Tomate',
            variety='Roma',
            crop_species=self.tomato_species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            growth_duration_days=75,
            notes='Original tomato note',
            version=1,
            published_at=timezone.now(),
        )
        self.published_carrot = PublicCrop.objects.create(
            name='Karotte',
            variety='Nantes',
            crop_species=self.carrot_species,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.moderator,
            growth_duration_days=90,
            notes='Original carrot note',
            version=1,
            published_at=timezone.now(),
        )

    def _client_for(self, user: Any, project: Project | None = None) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        if project is not None:
            client.credentials(HTTP_X_PROJECT_ID=str(project.pk))
        return client

    def _token_client(
        self,
        user: Any,
        project: Project,
        scope: str = ProjectApiToken.SCOPE_READ,
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> tuple[APIClient, ProjectApiToken, str]:
        token, raw = ProjectApiToken.create_token(
            user=user, project=project, name='contrib-test', scope=scope,
        )
        client = APIClient()
        headers = {'HTTP_AUTHORIZATION': f'Bearer {raw}'}
        if extra_headers:
            headers.update(extra_headers)
        client.credentials(**headers)
        return client, token, raw

    def _mcp_post(
        self,
        client: APIClient,
        method: str,
        params: dict[str, Any] | None = None,
        request_id: int = 1,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {'jsonrpc': '2.0', 'id': request_id, 'method': method}
        if params is not None:
            body['params'] = params
        response = client.post(
            MCP_URL,
            data=json.dumps(body),
            content_type='application/json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.json()

    def _create_edit_proposal(
        self,
        *,
        public_crop: PublicCrop,
        proposed_by: Any,
        source_project: Project | None,
        data: dict[str, Any],
        summary: str = 'Update awaiting moderation: Tomate (Roma)',
        status_value: str = PublicCropChangeProposal.STATUS_PENDING,
        review_note: str = '',
        reviewed_by: Any = None,
        merged_into: PublicCropChangeProposal | None = None,
    ) -> PublicCropChangeProposal:
        return PublicCropChangeProposal.objects.create(
            public_crop=public_crop,
            source_project=source_project,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary=summary,
            proposed_data=data,
            proposed_by=proposed_by,
            status=status_value,
            review_note=review_note,
            reviewed_by=reviewed_by,
            reviewed_at=timezone.now() if reviewed_by else None,
            merged_into=merged_into,
            **public_crop_proposals.edit_proposal_base(public_crop, list(data.keys())),
        )

    def _create_new_publish_proposal(
        self,
        *,
        proposed_by: Any,
        source_project: Project | None,
        name: str = 'Tomate',
        variety: str = 'San Marzano',
        growth_duration_days: int = 80,
        notes: str = 'Rich paste tomato',
    ) -> PublicCropChangeProposal:
        draft = PublicCrop.objects.create(
            name=name,
            variety=variety,
            crop_species=self.tomato_species,
            status=PublicCrop.STATUS_DRAFT,
            created_by=proposed_by,
            source_project=source_project,
            growth_duration_days=growth_duration_days,
            notes=notes,
            version=1,
        )
        return PublicCropChangeProposal.objects.create(
            public_crop=draft,
            source_project=source_project,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            summary=f'New publish awaiting moderation: {name} ({variety})',
            proposed_data={'_source_crop_id': None, '_publish_as_general': False},
            proposed_by=proposed_by,
        )

    def test_own_contributions_list_all_statuses_counts_filters_and_ordering(self) -> None:
        p_pending = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'growth_duration_days': 82},
            summary='Update awaiting moderation: Tomate (Roma)',
        )
        p_approved = self._create_edit_proposal(
            public_crop=self.published_carrot,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'notes': 'Sweet autumn carrot'},
            summary='Direct edit on Karotte',
            status_value=PublicCropChangeProposal.STATUS_APPROVED,
            reviewed_by=self.moderator,
            review_note='Looks accurate.',
        )
        p_rejected = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_b,
            data={'growth_duration_days': 120},
            status_value=PublicCropChangeProposal.STATUS_REJECTED,
            reviewed_by=self.moderator,
            review_note='Too long for Roma.',
        )
        p_withdrawn = self._create_new_publish_proposal(
            proposed_by=self.member_a,
            source_project=self.project_a,
            variety='Draft Withdrawn',
        )
        public_crop_proposals.withdraw_change_proposal(
            proposal_id=p_withdrawn.pk, user=self.member_a,
        )
        p_merged = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'notes': 'Duplicate edit'},
            status_value=PublicCropChangeProposal.STATUS_MERGED,
            merged_into=p_pending,
        )
        # Another user's contribution must NEVER appear in member_a's list.
        foreign = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.outsider,
            source_project=self.project_b,
            data={'notes': 'Foreign secret'},
        )

        client = self._client_for(self.member_a, self.project_a)
        res = client.get(MY_LIST_URL)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        ids = [item['id'] for item in res.data['results']]
        # Newest first, excludes foreign proposal.
        self.assertEqual(
            ids,
            [p_merged.pk, p_withdrawn.pk, p_rejected.pk, p_approved.pk, p_pending.pk],
        )
        self.assertNotIn(foreign.pk, ids)

        self.assertEqual(res.data['status_counts'], {
            'all': 5,
            'pending': 1,
            'approved': 1,
            'partially_approved': 0,
            'rejected': 1,
            'withdrawn': 1,
            'closed': 0,
            'merged': 1,
        })

        by_id = {item['id']: item for item in res.data['results']}
        self.assertEqual(by_id[p_pending.pk]['kind'], 'sync_push')
        self.assertTrue(by_id[p_pending.pk]['can_withdraw'])
        self.assertEqual(by_id[p_approved.pk]['kind'], 'edit')
        self.assertFalse(by_id[p_approved.pk]['can_withdraw'])
        self.assertEqual(by_id[p_withdrawn.pk]['kind'], 'new_publish')
        self.assertIsNotNone(by_id[p_withdrawn.pk]['withdrawn_at'])
        self.assertEqual(by_id[p_merged.pk]['merged_into']['id'], p_pending.pk)
        self.assertEqual(by_id[p_merged.pk]['merged_into']['public_crop_label'], 'Tomato (Roma)')
        # No private PII leaked.
        self.assertNotIn('email', by_id[p_pending.pk]['contributor'])
        self.assertNotIn('username', by_id[p_pending.pk]['contributor'])

        # Status filter preserves header counts across all statuses.
        rejected_only = client.get(f'{MY_LIST_URL}?status=rejected')
        self.assertEqual([item['id'] for item in rejected_only.data['results']], [p_rejected.pk])
        self.assertEqual(rejected_only.data['status_counts']['all'], 5)
        self.assertEqual(rejected_only.data['status_counts']['rejected'], 1)

        # Crop species filter updates both results and header counts.
        carrot_only = client.get(f'{MY_LIST_URL}?crop_species={self.carrot_species.pk}')
        self.assertEqual([item['id'] for item in carrot_only.data['results']], [p_approved.pk])
        self.assertEqual(carrot_only.data['status_counts']['all'], 1)
        self.assertEqual(carrot_only.data['status_counts']['approved'], 1)

        # Search filter by variety.
        search_res = client.get(f'{MY_LIST_URL}?search=Nantes')
        self.assertEqual([item['id'] for item in search_res.data['results']], [p_approved.pk])

        # Foreign detail returns 404 (never reveals existence).
        self.assertEqual(
            client.get(_my_detail_url(foreign.pk)).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Invalid query parameters return 400.
        self.assertEqual(
            client.get(f'{MY_LIST_URL}?status=bogus').status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            client.get(f'{MY_LIST_URL}?crop_species=abc').status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_detail_diff_per_field_decisions_and_comments_after_partial_approval(
        self,
    ) -> None:
        proposal = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'growth_duration_pre_cultivation_days': 85, 'notes': 'Updated tomato notes'},
        )
        public_crop_proposals.approve_change_proposal(
            public_crop=self.published_tomato,
            proposal_id=proposal.pk,
            user=self.moderator,
            review_note='Thanks for the notes.',
            expected_version=self.published_tomato.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            group_decisions=[
                {'group': 'notes', 'decision': 'accept', 'note': ''},
                {'group': GROWTH_FIELD, 'decision': 'reject', 'note': 'Keep 75 days'},
            ],
        )

        client = self._client_for(self.member_a, self.project_a)
        res = client.get(_my_detail_url(proposal.pk))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['status'], PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED)
        self.assertFalse(res.data['can_withdraw'])
        self.assertEqual(res.data['review_note'], 'Thanks for the notes.')
        self.assertEqual(res.data['reviewer'], {'display_name': 'Mona Reviewer'})

        # Diff groups survive decision and show base vs proposed!
        groups_by_key = {group['key']: group for group in res.data['review']['groups']}
        self.assertIn('notes', groups_by_key)
        self.assertIn('growth_duration_pre_cultivation_days', groups_by_key)
        self.assertEqual(groups_by_key['notes']['base']['notes']['value'], 'Original tomato note')
        self.assertEqual(groups_by_key['notes']['proposed']['notes'], 'Updated tomato notes')
        self.assertEqual(
            groups_by_key[GROWTH_FIELD]['base'][GROWTH_FIELD]['value'], 75,
        )
        self.assertEqual(
            groups_by_key[GROWTH_FIELD]['proposed'][GROWTH_FIELD], 85,
        )
        self.assertEqual(len(res.data['group_decisions']), 2)
        self.assertEqual(len(res.data['moderator_comments']), 2)

    def _propose_note(
        self, text: str, language: str | None, *, decide: str | None = 'approve',
    ) -> PublicCropChangeProposal:
        """A notes proposal on the tomato entry (English original), decided unless ``None``."""
        self.published_tomato.original_language_code = 'en'
        self.published_tomato.save(update_fields=['original_language_code'])
        data = {'notes': text}
        if language is not None:
            data[NOTES_LANGUAGE_KEY] = language
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.published_tomato,
            source_project=self.project_a,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Notes',
            proposed_data=data,
            proposed_by=self.member_a,
            **public_crop_proposals.edit_proposal_base(
                self.published_tomato, ['notes'], notes_language_code=language,
            ),
        )
        if decide is not None:
            action = {
                'approve': public_crop_proposals.approve_change_proposal,
                'reject': public_crop_proposals.reject_change_proposal,
            }[decide]
            action(
                public_crop=self.published_tomato,
                proposal_id=proposal.pk,
                user=self.moderator,
                review_note='Decided.',
                expected_version=self.published_tomato.version,
                expected_proposal_updated_at=proposal.updated_at.isoformat(),
            )
            self.published_tomato.refresh_from_db()
        return proposal

    def _notes_group(
        self, proposal: PublicCropChangeProposal, client: APIClient | None = None,
        url: str | None = None,
    ) -> dict[str, Any]:
        client = client or self._client_for(self.member_a, self.project_a)
        res = client.get(url or _my_detail_url(proposal.pk))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return next(group for group in res.data['review']['groups'] if group['key'] == 'notes')

    def test_approved_note_shows_the_entry_note_in_the_proposal_language(self) -> None:
        """The current value is the approved German note, not the English original (#3234)."""
        proposal = self._propose_note('Rotstieliger Mangold', 'de')
        project_admin_group = self._notes_group(
            proposal, self._client_for(self.admin_a, self.project_a),
            _project_detail_url(proposal.pk),
        )

        for group in (self._notes_group(proposal), project_admin_group):
            self.assertEqual(group['current']['notes']['value'], 'Rotstieliger Mangold')
            self.assertEqual(group['notes_language_code'], 'de')
            self.assertIsNone(group['notes_original_reference'])
        self.published_tomato.refresh_from_db()
        self.assertEqual(self.published_tomato.notes, 'Original tomato note')

        set_public_crop_note_translation(self.published_tomato, 'de', 'Später geändert')
        self.assertEqual(
            self._notes_group(proposal)['current']['notes']['value'], 'Später geändert',
        )

    def test_rejected_note_without_an_entry_note_in_its_language_shows_no_other_language(
        self,
    ) -> None:
        proposal = self._propose_note('Rotstieliger Mangold', 'de', decide='reject')

        group = self._notes_group(proposal)
        self.assertEqual(group['current']['notes']['value'], '')
        self.assertEqual(group['current']['notes']['effective'], '')
        self.assertEqual(group['notes_language_code'], 'de')
        self.assertEqual(
            group['notes_original_reference'],
            {'language_code': 'en', 'text': 'Original tomato note'},
        )

    def test_decided_note_in_the_original_language_keeps_its_value_and_names_the_language(
        self,
    ) -> None:
        proposal = self._propose_note('Updated tomato note', 'en')

        group = self._notes_group(proposal)
        self.assertEqual(group['current']['notes']['value'], 'Updated tomato note')
        self.assertEqual(group['notes_language_code'], 'en')
        self.assertIsNone(group['notes_original_reference'])

    def test_decided_note_without_a_stored_language_shows_the_original_note(self) -> None:
        proposal = self._propose_note('Rejected tomato note', None, decide='reject')
        set_public_crop_note_translation(self.published_tomato, 'de', 'Deutsche Notiz')

        group = self._notes_group(proposal)
        self.assertEqual(group['current']['notes']['value'], 'Original tomato note')
        self.assertIsNone(group['notes_language_code'])
        self.assertIsNone(group['notes_original_reference'])

    def test_decided_note_query_count_does_not_grow_with_languages(self) -> None:
        proposal = self._propose_note('Rotstieliger Mangold', 'de')
        client = self._client_for(self.member_a, self.project_a)
        self._notes_group(proposal, client)  # Fills the per-process caches.
        with CaptureQueriesContext(connection) as few_languages:
            self._notes_group(proposal, client)
        for language in ('en', 'fr', 'es', 'it', 'pt', 'nl'):
            set_public_crop_note_translation(self.published_tomato, language, f'Note {language}')

        with self.assertNumQueries(len(few_languages)):
            self._notes_group(proposal, client)

    def test_detail_preserves_omitted_fields_on_partially_approved_new_publish(self) -> None:
        proposal = self._create_new_publish_proposal(
            proposed_by=self.member_a,
            source_project=self.project_a,
            variety='Partial Roma',
            growth_duration_days=88,
            notes='Keep this note',
        )
        public_crop_proposals.approve_change_proposal(
            public_crop=proposal.public_crop,
            proposal_id=proposal.pk,
            user=self.moderator,
            review_note='Published without duration.',
            expected_version=proposal.public_crop.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            group_decisions=[
                {'group': 'variety', 'decision': 'accept', 'note': ''},
                {'group': 'notes', 'decision': 'accept', 'note': ''},
                {'group': GROWTH_FIELD, 'decision': 'reject', 'note': 'Unverified'},
            ],
        )

        client = self._client_for(self.member_a, self.project_a)
        res = client.get(_my_detail_url(proposal.pk))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['status'], PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED)
        # Internal _rejected_new_entry_values key is stripped from proposed_data
        self.assertNotIn('_rejected_new_entry_values', res.data['proposed_data'])
        # Yet the diff group still shows the submitted value (88) for the rejected group!
        groups_by_key = {group['key']: group for group in res.data['review']['groups']}
        self.assertIn('growth_duration_pre_cultivation_days', groups_by_key)
        self.assertEqual(
            groups_by_key[GROWTH_FIELD]['proposed'][GROWTH_FIELD],
            88,
        )

    def test_withdraw_edit_and_new_publish_clears_queue_and_pending_chip(self) -> None:
        # Link a local crop to published_tomato and submit a sync push.
        local_crop = Crop.objects.create(
            project=self.project_a,
            name='Tomate',
            variety='Roma',
            crop_species=self.tomato_species,
            source_public_crop=self.published_tomato,
            source_public_version=1,
            is_modified_from_source=True,
            growth_duration_days=84,
        )
        edit_proposal = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'growth_duration_days': 84},
        )
        new_pub_proposal = self._create_new_publish_proposal(
            proposed_by=self.member_a,
            source_project=self.project_a,
            variety='Withdraw Test',
        )

        member_client = self._client_for(self.member_a, self.project_a)
        mod_client = self._client_for(self.moderator, self.project_a)

        # Before withdraw: crop shows pending chip and moderation queue lists both.
        crop_before = member_client.get(f'/openfarmplanner/api/crops/{local_crop.pk}/')
        self.assertTrue(crop_before.data['public_change_proposal_pending'])
        queue_before = mod_client.get(MODERATION_QUEUE_URL)
        self.assertEqual(
            {item['id'] for item in queue_before.data['results']},
            {edit_proposal.pk, new_pub_proposal.pk},
        )

        # Withdraw edit proposal.
        res_edit = member_client.post(_my_withdraw_url(edit_proposal.pk))
        self.assertEqual(res_edit.status_code, status.HTTP_200_OK)
        self.assertEqual(res_edit.data['status'], PublicCropChangeProposal.STATUS_WITHDRAWN)
        self.assertIsNotNone(res_edit.data['withdrawn_at'])
        self.assertFalse(res_edit.data['can_withdraw'])
        self.published_tomato.refresh_from_db()
        self.assertEqual(self.published_tomato.status, PublicCrop.STATUS_PUBLISHED)

        # Pending chip cleared on linked crop!
        crop_after = member_client.get(f'/openfarmplanner/api/crops/{local_crop.pk}/')
        self.assertFalse(crop_after.data['public_change_proposal_pending'])

        # Withdrawing a second time fails with 400 proposal_not_pending.
        res_again = member_client.post(_my_withdraw_url(edit_proposal.pk))
        self.assertEqual(res_again.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res_again.data['code'], 'proposal_not_pending')

        # Withdraw new_publish proposal retires draft non-destructively.
        res_new = member_client.post(_my_withdraw_url(new_pub_proposal.pk))
        self.assertEqual(res_new.status_code, status.HTTP_200_OK)
        self.assertEqual(res_new.data['status'], PublicCropChangeProposal.STATUS_WITHDRAWN)
        new_pub_proposal.public_crop.refresh_from_db()
        self.assertEqual(new_pub_proposal.public_crop.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(
            new_pub_proposal.public_crop.removal_reason,
            PublicCrop.REMOVAL_REASON_PROPOSAL_WITHDRAWN,
        )

        # Moderation pending queue is now empty!
        queue_after = mod_client.get(MODERATION_QUEUE_URL)
        self.assertEqual(queue_after.data['results'], [])

        # Both remain visible in contributor's history as withdrawn.
        history = member_client.get(f'{MY_LIST_URL}?status=withdrawn')
        self.assertEqual(
            {item['id'] for item in history.data['results']},
            {edit_proposal.pk, new_pub_proposal.pk},
        )

    def test_cannot_withdraw_foreign_or_via_api_token_or_edit_decided(self) -> None:
        proposal = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'notes': 'Pending note'},
        )
        # Project admin cannot withdraw a member's contribution.
        admin_client = self._client_for(self.admin_a, self.project_a)
        self.assertEqual(
            admin_client.post(_my_withdraw_url(proposal.pk)).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        # API token cannot call withdraw (even write/delete token).
        token_client, _, _ = self._token_client(
            self.member_a, self.project_a, ProjectApiToken.SCOPE_DELETE,
        )
        self.assertEqual(
            token_client.post(_my_withdraw_url(proposal.pk)).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        # No PATCH/PUT/DELETE on my-contributions or project-contributions.
        member_client = self._client_for(self.member_a, self.project_a)
        self.assertEqual(
            member_client.patch(_my_detail_url(proposal.pk), {'summary': 'x'}).status_code,
            status.HTTP_405_METHOD_NOT_ALLOWED,
        )
        self.assertEqual(
            admin_client.delete(_project_detail_url(proposal.pk)).status_code,
            status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def test_project_contributions_strict_isolation_and_role_enforcement(self) -> None:
        # Member A contributes from Project A (MUST be visible to Admin A in Project A).
        from_a = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'notes': 'From Project A'},
        )
        # Member A ALSO contributes from Project B (MUST stay strictly private from Project A!).
        from_b = self._create_edit_proposal(
            public_crop=self.published_carrot,
            proposed_by=self.member_a,
            source_project=self.project_b,
            data={'notes': 'Secret from Project B'},
        )
        # Member A contributes outside any project (MUST stay strictly private from Project A!).
        from_none = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=None,
            data={'growth_duration_days': 77},
        )
        # Admin A's own contribution from Project A (visible in Project A, read-only).
        admin_from_a = self._create_edit_proposal(
            public_crop=self.published_carrot,
            proposed_by=self.admin_a,
            source_project=self.project_a,
            data={'growth_duration_days': 95},
        )

        # 1. Project A admin sees ONLY Project A contributions, read-only (`can_withdraw=False`).
        admin_client = self._client_for(self.admin_a, self.project_a)
        res = admin_client.get(PROJECT_LIST_URL)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        ids = [item['id'] for item in res.data['results']]
        self.assertEqual(ids, [admin_from_a.pk, from_a.pk])
        self.assertNotIn(from_b.pk, ids)
        self.assertNotIn(from_none.pk, ids)
        self.assertEqual(res.data['status_counts']['all'], 2)
        for item in res.data['results']:
            self.assertFalse(item['can_withdraw'])
            self.assertNotIn('email', item['contributor'])
            self.assertNotIn('username', item['contributor'])

        # Detail for Project A item works; detail for Project B or None item returns 404.
        detail_a = admin_client.get(_project_detail_url(from_a.pk))
        self.assertEqual(detail_a.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_a.data['contributor']['display_name'], 'Bob Public')
        self.assertFalse(detail_a.data['can_withdraw'])
        self.assertEqual(
            admin_client.get(_project_detail_url(from_b.pk)).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            admin_client.get(_project_detail_url(from_none.pk)).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # 2. Normal member of Project A gets 403 on both list and detail.
        member_client = self._client_for(self.member_a, self.project_a)
        self.assertEqual(member_client.get(PROJECT_LIST_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            member_client.get(_project_detail_url(from_a.pk)).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # 3. Non-member of Project A gets 403.
        outsider_client = self._client_for(self.outsider, self.project_a)
        self.assertEqual(
            outsider_client.get(PROJECT_LIST_URL).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # 4. Missing X-Project-Id header returns 400.
        no_header_client = self._client_for(self.admin_a)
        self.assertEqual(
            no_header_client.get(PROJECT_LIST_URL).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

    def test_source_project_stamped_on_publish_and_sync_push(self) -> None:
        # 1. Publish a new crop from Project A -> source_project = project_a.
        new_crop = Crop.objects.create(
            project=self.project_a,
            name='Tomate',
            variety='Brandenburg Neu',
            crop_species=self.tomato_species,
            growth_duration_days=78,
            harvest_duration_days=30,
        )
        member_client = self._client_for(self.member_a, self.project_a)
        pub_res = member_client.post(
            f'/openfarmplanner/api/crops/{new_crop.pk}/publish-public/',
            {
                'accepted_public_library_terms': True,
                'crop_species_id': self.tomato_species.pk,
                'original_language_code': 'de',
            },
            format='json',
        )
        self.assertEqual(pub_res.status_code, status.HTTP_202_ACCEPTED, pub_res.data)
        pub_proposal = PublicCropChangeProposal.objects.get(
            pk=pub_res.data['change_proposal']['id'],
        )
        self.assertEqual(pub_proposal.source_project_id, self.project_a.pk)

        # 2. Sync push from Project A -> source_project = project_a.
        linked_crop = Crop.objects.create(
            project=self.project_a,
            name='Tomate',
            variety='Roma',
            crop_species=self.tomato_species,
            source_public_crop=self.published_tomato,
            source_public_version=1,
            is_modified_from_source=True,
            growth_duration_days=81,
        )
        sync_res = member_client.post(
            f'/openfarmplanner/api/crops/{linked_crop.pk}/public-sync/',
            {
                'public_crop_id': self.published_tomato.pk,
                'base_version': 1,
                'pull_fields': [],
                'push_fields': ['growth_duration_days'],
            },
            format='json',
        )
        self.assertEqual(sync_res.status_code, status.HTTP_200_OK, sync_res.data)
        self.assertEqual(sync_res.data['operation'], 'pending_moderation')
        sync_proposal = PublicCropChangeProposal.objects.get(
            pk=sync_res.data['change_proposal']['id'],
        )
        self.assertEqual(sync_proposal.source_project_id, self.project_a.pk)

        # 3. Restore proposal from Project A token keeps source_project = project_a.
        restore_proposal = queue_public_crop_version_restore(
            public_crop=self.published_tomato,
            user=self.member_a,
            version=1,
            base_version=1,
            origin_api=True,
            origin_declared_agent=False,
            source_project=self.project_a,
        )
        # Same version is a no-op (returns PublicCrop); verify both proposals appear in Project A.
        self.assertIsInstance(restore_proposal, PublicCrop)
        admin_client = self._client_for(self.admin_a, self.project_a)
        proj_res = admin_client.get(PROJECT_LIST_URL)
        self.assertEqual(
            {item['id'] for item in proj_res.data['results']},
            {pub_proposal.pk, sync_proposal.pk},
        )

    def test_project_api_token_and_mcp_parity_and_scoping(self) -> None:
        p_member_a = self._create_edit_proposal(
            public_crop=self.published_tomato,
            proposed_by=self.member_a,
            source_project=self.project_a,
            data={'notes': 'Member A in Alpha'},
        )
        p_member_b = self._create_edit_proposal(
            public_crop=self.published_carrot,
            proposed_by=self.member_a,
            source_project=self.project_b,
            data={'notes': 'Member A in Beta'},
        )
        p_admin_b = self._create_edit_proposal(
            public_crop=self.published_carrot,
            proposed_by=self.admin_a,
            source_project=self.project_b,
            data={'notes': 'Admin A in Beta'},
        )

        # Project A admin read-only API token.
        admin_a_token_client, _, _ = self._token_client(
            self.admin_a, self.project_a, ProjectApiToken.SCOPE_READ,
        )
        # 1. REST project-contributions via Project A token sees ONLY Project A!
        rest_proj = admin_a_token_client.get(PROJECT_LIST_URL)
        self.assertEqual(rest_proj.status_code, status.HTTP_200_OK)
        self.assertEqual([item['id'] for item in rest_proj.data['results']], [p_member_a.pk])

        # 2. Overriding X-Project-Id to Project B (even as admin of B) fails with 403.
        cross_header_client, _, _ = self._token_client(
            self.admin_a,
            self.project_a,
            ProjectApiToken.SCOPE_READ,
            extra_headers={'HTTP_X_PROJECT_ID': str(self.project_b.pk)},
        )
        self.assertEqual(
            cross_header_client.get(PROJECT_LIST_URL).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # 3. Own contributions via Project A token returns user's own contributions,
        #    hiding foreign source_project metadata (Project B not leaked via Project A token).
        rest_own = admin_a_token_client.get(MY_LIST_URL)
        self.assertEqual(rest_own.status_code, status.HTTP_200_OK)
        self.assertEqual([item['id'] for item in rest_own.data['results']], [p_admin_b.pk])
        self.assertIsNone(rest_own.data['results'][0]['source_project'])

        # 4. MCP tools/list exposes all 4 contribution tools for read-scope tokens.
        tools_payload = self._mcp_post(admin_a_token_client, 'tools/list')
        tool_names = {tool['name'] for tool in tools_payload['result']['tools']}
        self.assertTrue({
            'list_my_contributions',
            'get_my_contribution',
            'list_project_contributions',
            'get_project_contribution',
        }.issubset(tool_names))

        # 5. MCP tools/call returns exact same data as REST for project admin.
        mcp_proj = self._mcp_post(
            admin_a_token_client,
            'tools/call',
            {'name': 'list_project_contributions', 'arguments': {}},
        )
        self.assertFalse(mcp_proj['result'].get('isError'))
        mcp_proj_data = json.loads(mcp_proj['result']['content'][0]['text'])
        self.assertEqual(mcp_proj_data['results'], rest_proj.data['results'])
        self.assertEqual(mcp_proj_data['status_counts'], rest_proj.data['status_counts'])

        mcp_proj_detail = self._mcp_post(
            admin_a_token_client,
            'tools/call',
            {'name': 'get_project_contribution', 'arguments': {'id': p_member_a.pk}},
        )
        self.assertFalse(mcp_proj_detail['result'].get('isError'))
        detail_data = json.loads(mcp_proj_detail['result']['content'][0]['text'])
        self.assertEqual(detail_data['id'], p_member_a.pk)
        self.assertIn('groups', detail_data['review'])

        # Project B contribution is 404 via Project A MCP token.
        mcp_proj_b_detail = self._mcp_post(
            admin_a_token_client,
            'tools/call',
            {'name': 'get_project_contribution', 'arguments': {'id': p_member_b.pk}},
        )
        self.assertTrue(mcp_proj_b_detail['result'].get('isError'))

        # 6. Normal member read-scope token: my-contributions works, project returns 403.
        member_a_token_client, _, _ = self._token_client(
            self.member_a, self.project_a, ProjectApiToken.SCOPE_READ,
        )
        self.assertEqual(
            member_a_token_client.get(PROJECT_LIST_URL).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        mcp_member_proj = self._mcp_post(
            member_a_token_client,
            'tools/call',
            {'name': 'list_project_contributions', 'arguments': {}},
        )
        self.assertTrue(mcp_member_proj['result'].get('isError'))

        mcp_member_own = self._mcp_post(
            member_a_token_client,
            'tools/call',
            {'name': 'list_my_contributions', 'arguments': {}},
        )
        self.assertFalse(mcp_member_own['result'].get('isError'))
        member_own_data = json.loads(mcp_member_own['result']['content'][0]['text'])
        self.assertEqual(
            {item['id'] for item in member_own_data['results']},
            {p_member_a.pk, p_member_b.pk},
        )
        # Demoting admin_a immediately revokes token access to project-contributions.
        ProjectMembership.objects.filter(
            project=self.project_a, user=self.admin_a,
        ).update(role=ProjectMembership.ROLE_MEMBER)
        self.assertEqual(
            admin_a_token_client.get(PROJECT_LIST_URL).status_code,
            status.HTTP_403_FORBIDDEN,
        )
