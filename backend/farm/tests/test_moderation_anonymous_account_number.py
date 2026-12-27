"""Moderator browser sessions see stable anonymous account numbers (#3159).

Verifies that:
- Moderator browser sessions receive the stable account ID (or ``None`` for a
  deleted account) across queue rows, merge candidates, bulk preview, crop
  species proposals, moderator message threads, and live contributions.
- Normal users, visitors, project admins, project API tokens, crop-library API
  tokens, and MCP OAuth connections never receive the account ID (#2750).
- Searching live contributions by ``#<id>`` matches only that account and
  handles invalid or oversized numbers cleanly.
"""

from __future__ import annotations

import json

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.models import PublicProfile
from crops.models import CropLibraryApiToken, CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    McpOAuthAccessToken,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropChangeProposalMessage,
)
from farm.services.public_crop_proposal_dedupe import edit_dedupe_key
from farm.tests.mcp_helpers import create_mcp_client, create_mcp_grant

User = get_user_model()

API = '/api'
PUBLIC_CROPS_URL = f'{API}/public-crops/'
QUEUE_URL = f'{PUBLIC_CROPS_URL}moderation-queue/'
PENDING_URL = f'{PUBLIC_CROPS_URL}pending-change-proposals/'
BULK_REVIEW_URL = f'{PENDING_URL}bulk-review/'
LIVE_URL = f'{PUBLIC_CROPS_URL}live-contributions/'
MESSAGES_URL = f'{PUBLIC_CROPS_URL}contribution-messages/'
MY_MESSAGES_URL = f'{PUBLIC_CROPS_URL}my-contributions/'
SPECIES_URL = f'{API}/crop-species/'
MCP_URL = f'{API}/mcp/'


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class ModerationAnonymousAccountNumberTests(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.moderator = User.objects.create_user(
            username='mod_3159', email='mod3159@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)

        self.anon_a = User.objects.create_user(
            username='anon_a_3159', email='anona3159@example.com', password='pw', is_active=True,
        )
        self.anon_b = User.objects.create_user(
            username='anon_b_3159', email='anonb3159@example.com', password='pw', is_active=True,
        )
        self.named = User.objects.create_user(
            username='named_3159', email='named3159@example.com', password='pw', is_active=True,
        )
        PublicProfile.objects.create(user=self.named, public_display_name='Hof Sonnenschein')

        self.project = Project.objects.create(name='Mod Farm 3159', slug='mod-farm-3159')
        ProjectMembership.objects.create(
            user=self.moderator, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            user=self.named, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )

        self.species = CropSpecies.objects.create(name='Tomato')
        self.proposed_species_anon = CropSpecies.objects.create(
            name='AnonSpecies3159', status=CropSpecies.STATUS_PROPOSED, proposed_by=self.anon_a,
        )
        self.proposed_species_deleted = CropSpecies.objects.create(
            name='DeletedSpecies3159', status=CropSpecies.STATUS_PROPOSED, proposed_by=None,
        )

        self.entry = PublicCrop.objects.create(
            name='Tomate',
            variety='Matina',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.named,
        )

        self.proposal_a = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=self.anon_a,
            proposed_data={'notes': 'From A'},
            base_version=1,
            summary='Update awaiting moderation: Tomate (Matina) — note A',
            active_dedupe_key=edit_dedupe_key(self.anon_a.pk, self.entry.pk),
        )
        self.proposal_b = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=self.anon_b,
            proposed_data={'germination_temp_min': 18},
            base_version=1,
            summary='Update awaiting moderation: Tomate (Matina) — note B',
            active_dedupe_key=edit_dedupe_key(self.anon_b.pk, self.entry.pk),
        )
        self.proposal_deleted = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=None,
            proposed_data={'row_spacing_cm': 60},
            base_version=1,
            summary='Update awaiting moderation: Tomate (Matina) — deleted',
        )

        PublicCropChangeProposalMessage.objects.create(
            proposal=self.proposal_a,
            author=self.moderator,
            author_role=PublicCropChangeProposalMessage.ROLE_MODERATOR,
            body='Which soil did you use?',
        )
        PublicCropChangeProposalMessage.objects.create(
            proposal=self.proposal_a,
            author=self.anon_a,
            author_role=PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR,
            body='Sandy loam.',
        )
        PublicCropChangeProposalMessage.objects.create(
            proposal=self.proposal_deleted,
            author=None,
            author_role=PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR,
            body='From deleted account.',
        )

        self.live_a = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_LIVE,
            proposed_by=self.anon_a,
            proposed_data={'notes': 'Live A'},
            base_version=1,
            live_version=2,
            summary='Published directly: Tomate (Matina)',
        )
        self.live_b = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_LIVE,
            proposed_by=self.anon_b,
            proposed_data={'notes': 'Live B'},
            base_version=1,
            live_version=3,
            summary='Published directly: Tomate (Matina)',
        )

        self.mod_session = APIClient()
        self.mod_session.force_login(self.moderator)

    def _project_token_client(self, *, moderation_read: bool = True) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator,
            project=self.project,
            name='Mod Read 3159',
            scope=ProjectApiToken.SCOPE_READ,
            library_moderation_read=moderation_read,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _crop_library_token_client(self) -> APIClient:
        _token, raw = CropLibraryApiToken.create_token(
            user=self.moderator, name='Lib Read 3159', scope=CropLibraryApiToken.SCOPE_READ,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _mcp_client(self) -> APIClient:
        oauth_client = create_mcp_client('MCP 3159')
        grant = create_mcp_grant(
            user=self.moderator,
            client=oauth_client,
            projects={self.project: ProjectApiToken.SCOPE_READ},
            library_moderation_read=True,
        )
        _tok, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def test_moderator_browser_session_receives_stable_account_ids_everywhere(self) -> None:
        # 1. Queue rows
        pending = self.mod_session.get(PENDING_URL)
        self.assertEqual(pending.status_code, status.HTTP_200_OK)
        rows = {row['id']: row for row in pending.data['results']}
        self.assertEqual(rows[self.proposal_a.pk]['contributor_id'], self.anon_a.pk)
        self.assertEqual(rows[self.proposal_b.pk]['contributor_id'], self.anon_b.pk)
        self.assertIsNone(rows[self.proposal_deleted.pk]['contributor_id'])

        # 2. Review merge candidates
        review = self.mod_session.get(
            f'{PUBLIC_CROPS_URL}{self.entry.pk}/change-proposals/{self.proposal_a.pk}/review/',
        )
        self.assertEqual(review.status_code, status.HTTP_200_OK)
        candidates = {c['proposal_id']: c for c in review.data['merge_candidates']}
        self.assertEqual(candidates[self.proposal_b.pk]['contributor']['id'], self.anon_b.pk)
        self.assertIsNone(candidates[self.proposal_deleted.pk]['contributor']['id'])

        # 3. Bulk preview merge candidates
        bulk = self.mod_session.get(
            BULK_REVIEW_URL, {'ids': f'{self.proposal_a.pk},{self.proposal_b.pk}'},
        )
        self.assertEqual(bulk.status_code, status.HTTP_200_OK)
        bulk_a = next(
            item for item in bulk.data['results'] if item['proposal'] == self.proposal_a.pk
        )
        bulk_candidates = {c['proposal_id']: c for c in bulk_a['review']['merge_candidates']}
        self.assertEqual(bulk_candidates[self.proposal_b.pk]['contributor']['id'], self.anon_b.pk)
        self.assertIsNone(bulk_candidates[self.proposal_deleted.pk]['contributor']['id'])

        # 4. Crop species proposals
        species = self.mod_session.get(SPECIES_URL, {'include_proposed': '1'})
        self.assertEqual(species.status_code, status.HTTP_200_OK)
        by_name = {item['name']: item for item in species.data['results']}
        self.assertEqual(by_name['AnonSpecies3159']['proposed_by_id'], self.anon_a.pk)
        self.assertIn('proposed_by_id', by_name['DeletedSpecies3159'])
        self.assertIsNone(by_name['DeletedSpecies3159']['proposed_by_id'])

        # 5. Moderator message thread (contributor entries only; moderator entries omit author_id)
        thread = self.mod_session.get(f'{MESSAGES_URL}{self.proposal_a.pk}/')
        self.assertEqual(thread.status_code, status.HTTP_200_OK)
        self.assertEqual(thread.data['proposal']['contributor_id'], self.anon_a.pk)
        mod_entry = next(e for e in thread.data['entries'] if e['author_role'] == 'moderator')
        contrib_entry = next(e for e in thread.data['entries'] if e['author_role'] == 'contributor')
        self.assertNotIn('author_id', mod_entry)
        self.assertEqual(contrib_entry['author_id'], self.anon_a.pk)

        deleted_thread = self.mod_session.get(f'{MESSAGES_URL}{self.proposal_deleted.pk}/')
        self.assertEqual(deleted_thread.status_code, status.HTTP_200_OK)
        deleted_entry = deleted_thread.data['entries'][0]
        self.assertIn('author_id', deleted_entry)
        self.assertIsNone(deleted_entry['author_id'])

        # 6. Stability across deciding another proposal
        self.proposal_b.refresh_from_db()
        reject_res = self.mod_session.post(
            f'{PUBLIC_CROPS_URL}{self.entry.pk}/change-proposals/{self.proposal_b.pk}/reject/',
            {
                'review_note': 'Duplicate',
                'expected_version': self.entry.version,
                'expected_proposal_updated_at': self.proposal_b.updated_at.isoformat(),
                'expected_proposal_revision': self.proposal_b.revision,
            },
            format='json',
        )
        self.assertEqual(reject_res.status_code, status.HTTP_200_OK)
        self.assertEqual(reject_res.data['contributor_id'], self.anon_b.pk)
        pending_after = self.mod_session.get(PENDING_URL)
        rows_after = {row['id']: row for row in pending_after.data['results']}
        self.assertEqual(rows_after[self.proposal_a.pk]['contributor_id'], self.anon_a.pk)

    def test_live_contributions_filter_by_account_number(self) -> None:
        res_a = self.mod_session.get(LIVE_URL, {'contributor': f'#{self.anon_a.pk}'})
        self.assertEqual(res_a.status_code, status.HTTP_200_OK)
        self.assertEqual([row['id'] for row in res_a.data['results']], [self.live_a.pk])
        self.assertEqual(res_a.data['results'][0]['contributor']['id'], self.anon_a.pk)

        res_b = self.mod_session.get(LIVE_URL, {'contributor': f'#{self.anon_b.pk}'})
        self.assertEqual(res_b.status_code, status.HTTP_200_OK)
        self.assertEqual([row['id'] for row in res_b.data['results']], [self.live_b.pk])

        for bad in ('#0', '#9999999999999999999999999999'):
            res_bad = self.mod_session.get(LIVE_URL, {'contributor': bad})
            self.assertEqual(res_bad.status_code, status.HTTP_200_OK)
            self.assertEqual(res_bad.data['results'], [])

    def test_non_moderators_visitors_and_project_admins_never_receive_account_id(self) -> None:
        # Project admin (non-moderator) on crop species & own messages
        admin_client = APIClient()
        admin_client.force_login(self.named)
        species = admin_client.get(SPECIES_URL)
        self.assertEqual(species.status_code, status.HTTP_200_OK)
        for item in species.data['results']:
            self.assertNotIn('proposed_by_id', item)

        change_list = admin_client.get(f'{PUBLIC_CROPS_URL}{self.entry.pk}/change-proposals/')
        self.assertEqual(change_list.status_code, status.HTTP_200_OK)
        for item in change_list.data:
            self.assertIsNone(item['contributor_id'])

        # Normal anonymous contributor reading their own message thread
        anon_client = APIClient()
        anon_client.force_login(self.anon_a)
        own_thread = anon_client.get(f'{MY_MESSAGES_URL}{self.proposal_a.pk}/messages/')
        self.assertEqual(own_thread.status_code, status.HTTP_200_OK)
        for entry in own_thread.data['entries']:
            self.assertNotIn('author_id', entry)
            self.assertNotIn('contributor_id', entry)

        # Normal user reading crop species
        normal_species = anon_client.get(SPECIES_URL)
        self.assertEqual(normal_species.status_code, status.HTTP_200_OK)
        for item in normal_species.data['results']:
            self.assertNotIn('proposed_by_id', item)

        # Unauthenticated visitor is refused the authenticated list endpoint;
        # a normal user reading the library sees no contributor/proposer account ids.
        visitor = APIClient()
        visitor_list = visitor.get(PUBLIC_CROPS_URL)
        self.assertIn(
            visitor_list.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

        pub_list = anon_client.get(PUBLIC_CROPS_URL)
        self.assertEqual(pub_list.status_code, status.HTTP_200_OK)
        pub_payload = json.dumps(pub_list.data, default=str)
        self.assertNotIn('contributor_id', pub_payload)
        self.assertNotIn('proposed_by_id', pub_payload)

    def test_tokens_and_mcp_never_receive_account_id(self) -> None:
        # 1. Project API token with library_moderation_read=True
        tok_client = self._project_token_client(moderation_read=True)
        pending = tok_client.get(PENDING_URL)
        self.assertEqual(pending.status_code, status.HTTP_403_FORBIDDEN)

        q_list = tok_client.get(QUEUE_URL)
        self.assertEqual(q_list.status_code, status.HTTP_200_OK)
        for row in q_list.data['results']:
            self.assertNotIn('id', row['contributor'])

        q_detail = tok_client.get(f'{QUEUE_URL}{self.proposal_a.pk}/')
        self.assertEqual(q_detail.status_code, status.HTTP_200_OK)
        self.assertNotIn('id', q_detail.data['contributor'])
        for candidate in q_detail.data['merge_candidates']:
            self.assertNotIn('id', candidate['contributor'])
        for candidate in q_detail.data['review']['merge_candidates']:
            self.assertNotIn('id', candidate['contributor'])

        # 2. Crop library API token (even belonging to a moderator)
        lib_tok_client = self._crop_library_token_client()
        lib_species = lib_tok_client.get(SPECIES_URL, {'include_proposed': '1'})
        self.assertEqual(lib_species.status_code, status.HTTP_200_OK)
        for item in lib_species.data['results']:
            self.assertNotIn('proposed_by_id', item)

        # 3. MCP OAuth connection with library_moderation_read=True
        mcp_client = self._mcp_client()
        mcp_res = mcp_client.post(
            MCP_URL,
            {
                'jsonrpc': '2.0',
                'id': 1,
                'method': 'tools/call',
                'params': {
                    'name': 'get_moderation_queue_item',
                    'arguments': {'id': self.proposal_a.pk},
                },
            },
            format='json',
        )
        self.assertEqual(mcp_res.status_code, status.HTTP_200_OK)
        text = mcp_res.data['result']['content'][0]['text']
        detail = json.loads(text)
        self.assertNotIn('id', detail['contributor'])
        for candidate in detail['merge_candidates']:
            self.assertNotIn('id', candidate['contributor'])
        self.assertEqual(
            detail['contributor']['label'],
            'contributor_1',
        )
        # Ensure the raw anon_a account ID never appears as a contributor field.
        self.assertNotIn(f'"contributor_id": {self.anon_a.pk}', text)
        self.assertNotIn(f'"author_id": {self.anon_a.pk}', text)
