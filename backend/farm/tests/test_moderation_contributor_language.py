"""Contributor language setting in moderation session and queue API/MCP responses (#3163).

Verifies that:
- Moderator browser sessions receive ``contributor_language`` (the explicit
  ``UserProjectSettings.ui_language`` or ``None`` for ``auto``, missing row or
  deleted account) on ``pending-change-proposals/``, ``change-packages/``, and
  ``contribution-messages/<id>/``.
- Opt-in ``library_moderation_read`` project tokens and MCP connections receive
  ``contributor: {'label': 'contributor_N', 'language': <code> | None}`` on queue
  list, detail and merge candidates — still without display name, account ID,
  trust level or email address.
- Normal users, contributors, visitors, project admins and tokens without
  ``library_moderation_read`` never receive another person's language setting.
- Query counts stay constant as rows grow for both the session queue and the
  token queue.
"""

from __future__ import annotations

import json

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.models import PublicProfile, UserProjectSettings
from crops.models import CropLibraryApiToken, CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    McpOAuthAccessToken,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
)
from farm.services.public_crop_proposal_dedupe import edit_dedupe_key
from farm.tests.mcp_helpers import create_mcp_client, create_mcp_grant

User = get_user_model()

API = '/api'
PUBLIC_CROPS_URL = f'{API}/public-crops/'
QUEUE_URL = f'{PUBLIC_CROPS_URL}moderation-queue/'
PENDING_URL = f'{PUBLIC_CROPS_URL}pending-change-proposals/'
PACKAGES_URL = f'{PUBLIC_CROPS_URL}change-packages/'
MESSAGES_URL = f'{PUBLIC_CROPS_URL}contribution-messages/'
MCP_URL = f'{API}/mcp/'


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class ModerationContributorLanguageTests(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.moderator = User.objects.create_user(
            username='mod_3163', email='mod3163@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)

        self.dutch = User.objects.create_user(
            username='dutch_3163', email='dutch3163@example.com', password='pw', is_active=True,
        )
        PublicProfile.objects.create(user=self.dutch, public_display_name='Tuin Noord')
        UserProjectSettings.objects.create(user=self.dutch, ui_language='nl')

        self.french = User.objects.create_user(
            username='french_3163', email='french3163@example.com', password='pw', is_active=True,
        )
        UserProjectSettings.objects.create(user=self.french, ui_language='fr')

        self.auto_user = User.objects.create_user(
            username='auto_3163', email='auto3163@example.com', password='pw', is_active=True,
        )
        UserProjectSettings.objects.create(user=self.auto_user, ui_language='auto')

        self.no_settings = User.objects.create_user(
            username='noset_3163', email='noset3163@example.com', password='pw', is_active=True,
        )
        # Deliberately no UserProjectSettings row for self.no_settings.

        self.project_admin = User.objects.create_user(
            username='padmin_3163', email='padmin3163@example.com', password='pw', is_active=True,
        )
        self.project = Project.objects.create(name='Farm 3163', slug='farm-3163')
        ProjectMembership.objects.create(
            user=self.moderator, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            user=self.project_admin, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )

        self.species = CropSpecies.objects.create(name='Tomato')
        self.entry = PublicCrop.objects.create(
            name='Tomate',
            variety='Matina',
            crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED,
            version=1,
            created_by=self.dutch,
        )

        self.proposal_nl = self._create_edit(self.dutch, 'nl note')
        self.proposal_fr = self._create_edit(self.french, 'fr note')
        self.proposal_auto = self._create_edit(self.auto_user, 'auto note')
        self.proposal_missing = self._create_edit(self.no_settings, 'missing note')
        self.proposal_deleted = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=None,
            proposed_data={'row_spacing_cm': 60},
            base_version=1,
            summary='Update awaiting moderation: Tomate (Matina) — deleted',
        )

        self.package = PublicCropChangePackage.objects.create(
            prepared_by=self.moderator, token_name='Prep Token', token_prefix='ofp_3163',
        )
        self.proposal_pkg = PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=self.dutch,
            package=self.package,
            proposed_data={'notes': 'pkg note'},
            base_version=1,
            summary='Update awaiting moderation: Tomate (Matina) — pkg',
        )

        self.mod_session = APIClient()
        self.mod_session.force_login(self.moderator)

    def _create_edit(self, user: User, text: str) -> PublicCropChangeProposal:
        return PublicCropChangeProposal.objects.create(
            public_crop=self.entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=user,
            proposed_data={'notes': text},
            base_version=1,
            summary=f'Update awaiting moderation: Tomate (Matina) — {text}',
            active_dedupe_key=edit_dedupe_key(user.pk, self.entry.pk),
        )

    def _project_token_client(self, *, moderation_read: bool) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator,
            project=self.project,
            name=f'Token read={moderation_read}',
            scope=ProjectApiToken.SCOPE_READ,
            library_moderation_read=moderation_read,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _mcp_client(self, *, moderation_read: bool = True) -> APIClient:
        oauth_client = create_mcp_client(f'MCP 3163 {moderation_read}')
        grant = create_mcp_grant(
            user=self.moderator,
            client=oauth_client,
            projects={self.project: ProjectApiToken.SCOPE_READ},
            library_moderation_read=moderation_read,
        )
        _tok, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def test_moderator_session_receives_contributor_language_only_when_explicit(self) -> None:
        pending = self.mod_session.get(PENDING_URL)
        self.assertEqual(pending.status_code, status.HTTP_200_OK)
        rows = {row['id']: row for row in pending.data['results']}
        self.assertEqual(rows[self.proposal_nl.pk]['contributor_language'], 'nl')
        self.assertEqual(rows[self.proposal_fr.pk]['contributor_language'], 'fr')
        self.assertIsNone(rows[self.proposal_auto.pk]['contributor_language'])
        self.assertIsNone(rows[self.proposal_missing.pk]['contributor_language'])
        self.assertIsNone(rows[self.proposal_deleted.pk]['contributor_language'])

        packages = self.mod_session.get(PACKAGES_URL)
        self.assertEqual(packages.status_code, status.HTTP_200_OK)
        pkg_proposal = packages.data['results'][0]['proposals'][0]
        self.assertEqual(pkg_proposal['contributor_language'], 'nl')

        thread = self.mod_session.get(f'{MESSAGES_URL}{self.proposal_nl.pk}/')
        self.assertEqual(thread.status_code, status.HTTP_200_OK)
        self.assertEqual(thread.data['proposal']['contributor_language'], 'nl')

        thread_auto = self.mod_session.get(f'{MESSAGES_URL}{self.proposal_auto.pk}/')
        self.assertEqual(thread_auto.status_code, status.HTTP_200_OK)
        self.assertIsNone(thread_auto.data['proposal']['contributor_language'])

        thread_deleted = self.mod_session.get(f'{MESSAGES_URL}{self.proposal_deleted.pk}/')
        self.assertEqual(thread_deleted.status_code, status.HTTP_200_OK)
        self.assertIsNone(thread_deleted.data['proposal']['contributor_language'])

    def test_opt_in_token_and_mcp_receive_language_without_pii(self) -> None:
        token_client = self._project_token_client(moderation_read=True)

        list_res = token_client.get(QUEUE_URL)
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        by_id = {row['id']: row for row in list_res.data['results']}
        self.assertEqual(by_id[self.proposal_nl.pk]['contributor']['language'], 'nl')
        self.assertEqual(by_id[self.proposal_fr.pk]['contributor']['language'], 'fr')
        self.assertIsNone(by_id[self.proposal_auto.pk]['contributor']['language'])
        self.assertIsNone(by_id[self.proposal_missing.pk]['contributor']['language'])
        self.assertIsNone(by_id[self.proposal_deleted.pk]['contributor']['label'])
        self.assertIsNone(by_id[self.proposal_deleted.pk]['contributor']['language'])

        detail_res = token_client.get(f'{QUEUE_URL}{self.proposal_nl.pk}/')
        self.assertEqual(detail_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            detail_res.data['contributor'], {'label': 'contributor_1', 'language': 'nl'},
        )
        candidates = {
            c['proposal_id']: c['contributor'] for c in detail_res.data['merge_candidates']
        }
        self.assertEqual(candidates[self.proposal_fr.pk]['language'], 'fr')
        self.assertIsNone(candidates[self.proposal_auto.pk]['language'])
        self.assertIsNone(candidates[self.proposal_missing.pk]['language'])
        self.assertIsNone(candidates[self.proposal_deleted.pk]['label'])
        self.assertIsNone(candidates[self.proposal_deleted.pk]['language'])

        for secret in (
            'Tuin Noord', 'dutch3163@example.com', 'dutch_3163',
            f'"{self.dutch.pk}"', 'trust_level',
        ):
            self.assertNotIn(secret, json.dumps(list_res.data))
            self.assertNotIn(secret, json.dumps(detail_res.data))

        # MCP list and detail return the same minimized contributor object.
        mcp = self._mcp_client(moderation_read=True)
        mcp_list = mcp.post(
            MCP_URL,
            {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {
                'name': 'list_moderation_queue', 'arguments': {},
            }},
            format='json',
        )
        self.assertEqual(mcp_list.status_code, status.HTTP_200_OK)
        mcp_list_data = json.loads(mcp_list.data['result']['content'][0]['text'])
        mcp_rows = {row['id']: row for row in mcp_list_data['results']}
        self.assertEqual(mcp_rows[self.proposal_nl.pk]['contributor']['language'], 'nl')
        self.assertIsNone(mcp_rows[self.proposal_auto.pk]['contributor']['language'])

        mcp_detail = mcp.post(
            MCP_URL,
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {
                'name': 'get_moderation_queue_item',
                'arguments': {'id': self.proposal_nl.pk},
            }},
            format='json',
        )
        self.assertEqual(mcp_detail.status_code, status.HTTP_200_OK)
        mcp_detail_data = json.loads(mcp_detail.data['result']['content'][0]['text'])
        self.assertEqual(
            mcp_detail_data['contributor'], {'label': 'contributor_1', 'language': 'nl'},
        )
        for secret in ('Tuin Noord', 'dutch3163@example.com', 'dutch_3163', 'trust_level'):
            self.assertNotIn(secret, json.dumps(mcp_detail_data))

    def test_non_moderators_and_tokens_without_opt_in_never_receive_language(self) -> None:
        # Anonymous visitor
        self.assertIn(
            APIClient().get(PENDING_URL).status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )
        self.assertIn(
            APIClient().get(QUEUE_URL).status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

        # Normal user / contributor / project admin (not library moderator)
        for user in (self.dutch, self.french, self.project_admin):
            client = APIClient()
            client.force_login(user)
            self.assertEqual(client.get(PENDING_URL).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(client.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(
                client.get(f'{MESSAGES_URL}{self.proposal_nl.pk}/').status_code,
                status.HTTP_403_FORBIDDEN,
            )

        # Contributor reading their own proposals on the entry endpoint gets None.
        own_client = APIClient()
        own_client.force_login(self.dutch)
        own_proposals = own_client.get(f'{PUBLIC_CROPS_URL}{self.entry.pk}/change-proposals/')
        self.assertEqual(own_proposals.status_code, status.HTTP_200_OK)
        for item in own_proposals.data:
            self.assertIsNone(item['contributor_language'])

        # Project API token WITHOUT library_moderation_read
        no_opt_in = self._project_token_client(moderation_read=False)
        self.assertEqual(no_opt_in.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            no_opt_in.get(f'{QUEUE_URL}{self.proposal_nl.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Crop library API token (even belonging to a moderator)
        _tok, raw = CropLibraryApiToken.create_token(
            user=self.moderator, name='Lib Token 3163', scope=CropLibraryApiToken.SCOPE_READ,
        )
        lib_client = APIClient()
        lib_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        self.assertEqual(lib_client.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)

        # Moderator token WITH library_moderation_read cannot reach pending-change-proposals.
        with_opt_in = self._project_token_client(moderation_read=True)
        self.assertEqual(with_opt_in.get(PENDING_URL).status_code, status.HTTP_403_FORBIDDEN)

        # MCP connection without library_moderation_read
        mcp_no_opt = self._mcp_client(moderation_read=False)
        mcp_denied = mcp_no_opt.post(
            MCP_URL,
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {
                'name': 'list_moderation_queue', 'arguments': {},
            }},
            format='json',
        )
        self.assertEqual(mcp_denied.status_code, status.HTTP_200_OK)
        self.assertTrue(mcp_denied.data['result'].get('isError'))

    def test_queue_query_count_does_not_grow_with_rows(self) -> None:
        token_client = self._project_token_client(moderation_read=True)
        # Warm up first-request caches / token last_used write.
        self.mod_session.get(PENDING_URL)
        token_client.get(QUEUE_URL)

        def measure() -> tuple[int, int]:
            with CaptureQueriesContext(connection) as session_q:
                res_s = self.mod_session.get(PENDING_URL)
            with CaptureQueriesContext(connection) as token_q:
                res_t = token_client.get(QUEUE_URL)
            self.assertEqual(res_s.status_code, status.HTTP_200_OK)
            self.assertEqual(res_t.status_code, status.HTTP_200_OK)
            return len(session_q), len(token_q)

        before_s, before_t = measure()
        for idx in range(6):
            user = User.objects.create_user(
                username=f'extra_3163_{idx}', email=f'extra3163_{idx}@example.com', password='pw',
            )
            UserProjectSettings.objects.create(user=user, ui_language='es' if idx % 2 else 'auto')
            self._create_edit(user, f'extra {idx}')
        after_s, after_t = measure()

        self.assertEqual(after_s, before_s)
        self.assertEqual(after_t, before_t)
