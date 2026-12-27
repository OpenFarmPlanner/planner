"""Tests for internal moderator-only notes on crop-library contributions (#3166)."""
from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.data_export import build_personal_data_export
from accounts.models import AccountDeletionRequest, PublicProfile
from accounts.services import finalize_account_deletion
from crops.models import CropLibraryApiToken, PublicLibraryModeratorProfile
from crops.permissions import (
    grant_public_library_moderator_access,
    revoke_public_library_moderator_access,
)
from farm.models import (
    McpOAuthAccessToken,
    McpOAuthClient,
    McpOAuthGrant,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropChangeProposalInternalNote,
    PublicCropChangeProposalMessage,
)
from notifications.models import Notification

User = get_user_model()

API = '/openfarmplanner/api/public-crops/'
NOTES_URL = f'{API}contribution-notes/'
MESSAGES_URL = f'{API}contribution-messages/'
PENDING_URL = f'{API}pending-change-proposals/'
MY_CONTRIBUTIONS_URL = f'{API}my-contributions/'
PROJECT_CONTRIBUTIONS_URL = f'{API}project-contributions/'
MODERATION_QUEUE_URL = f'{API}moderation-queue/'


def _user(name: str, **extra: Any) -> Any:
    extra.setdefault('is_active', True)
    return User.objects.create_user(
        username=name, email=f'{name}@example.com', password='pw', **extra,
    )


def _client(user: Any) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=User.objects.get(pk=user.pk))
    return client


def _bearer_client(raw_token: str) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
    return client


class InternalNotesTestCase(APITestCase):
    def setUp(self) -> None:
        self.contributor = _user('contributor')
        self.project_admin = _user('project-admin')
        self.other_user = _user('other-user')
        self.mod_a = _user('mod-a')
        self.mod_b = _user('mod-b')
        self.admin = _user('admin', is_staff=True)
        for mod, team_name in ((self.mod_a, 'Team Alpha'), (self.mod_b, 'Team Beta')):
            grant_public_library_moderator_access(mod)
            PublicLibraryModeratorProfile.objects.create(
                user=mod, team_name=team_name, languages=['de', 'en'],
            )
        self.project = Project.objects.create(name='Farm')
        ProjectMembership.objects.create(
            project=self.project, user=self.project_admin, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.contributor, role=ProjectMembership.ROLE_MEMBER,
        )
        self.crop = PublicCrop.objects.create(
            name='Tomate', variety='Harzfeuer', status=PublicCrop.STATUS_PUBLISHED,
        )
        self.proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.crop,
            source_project=self.project,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=self.contributor,
            summary='Update spacing',
            proposed_data={'row_spacing_m': 0.8},
        )

    def _add_note(self, user: Any, body: str, proposal: PublicCropChangeProposal | None = None):
        target = proposal or self.proposal
        return _client(user).post(f'{NOTES_URL}{target.pk}/', {'body': body}, format='json')

    def test_write_notify_dedupe_read_and_never_leak_note_text(self) -> None:
        secret = 'Check source brochure page 42 — internal only.'
        created = self._add_note(self.mod_a, f'  {secret}  ')

        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        # Stored in separate table, never in PublicCropChangeProposalMessage.
        self.assertEqual(PublicCropChangeProposalMessage.objects.count(), 0)
        self.assertEqual(PublicCropChangeProposalInternalNote.objects.count(), 1)
        note = created.data['notes'][0]
        self.assertEqual(note['body'], secret)
        self.assertEqual(note['author_state'], 'active')
        self.assertEqual(note['author_label'], 'Team Alpha')
        self.assertTrue(note['is_self'])
        self.assertTrue(note['can_delete'])

        # Proposal metadata untouched.
        self.proposal.refresh_from_db()
        self.assertEqual(self.proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(self.proposal.revision, 1)

        # Contributor receives NO notification.
        self.assertFalse(Notification.objects.filter(recipient=self.contributor).exists())
        # Author receives NO notification for own note.
        self.assertFalse(Notification.objects.filter(recipient=self.mod_a).exists())
        # Other moderators get ONE notification WITHOUT the note text.
        mod_b_notifs = Notification.objects.filter(
            recipient=self.mod_b,
            notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
        )
        self.assertEqual(mod_b_notifs.count(), 1)
        notif = mod_b_notifs.first()
        assert notif is not None
        self.assertNotIn(secret, notif.message)
        self.assertNotIn(secret, str(notif.context))
        self.assertEqual(notif.target_id, self.proposal.pk)

        # Second note updates the existing unread notification instead of duplicating.
        self._add_note(self.mod_a, 'Second note')
        self.assertEqual(mod_b_notifs.filter(is_read=False).count(), 1)

        # Admin also got one unread notification.
        admin_notifs = Notification.objects.filter(
            recipient=self.admin,
            notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
            is_read=False,
        )
        self.assertEqual(admin_notifs.count(), 1)

        # mod_b opens notes -> only mod_b's unread notification becomes read.
        listed = _client(self.mod_b).get(f'{NOTES_URL}{self.proposal.pk}/')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        self.assertEqual(len(listed.data['notes']), 2)
        self.assertFalse(listed.data['notes'][0]['can_delete'])
        self.assertFalse(listed.data['notes'][0]['is_self'])
        self.assertEqual(mod_b_notifs.filter(is_read=False).count(), 0)
        self.assertEqual(admin_notifs.filter(is_read=False).count(), 1)

        # Opening contribution-messages also marks unread internal-note notification read.
        msg_get = _client(self.admin).get(f'{MESSAGES_URL}{self.proposal.pk}/')
        self.assertEqual(msg_get.status_code, status.HTTP_200_OK)
        self.assertEqual(admin_notifs.filter(is_read=False).count(), 0)

    def test_access_denied_and_no_count_leak_for_non_moderators_tokens_and_mcp(self) -> None:
        self._add_note(self.mod_a, 'Confidential note text')
        # Make mod_a a member of self.project so their ProjectApiToken authenticates cleanly.
        ProjectMembership.objects.create(
            project=self.project, user=self.mod_a, role=ProjectMembership.ROLE_MEMBER,
        )
        # Project API token belonging to moderator.
        _pat, pat_raw = ProjectApiToken.create_token(
            project=self.project,
            user=self.mod_a,
            name='Mod PAT',
            scope=ProjectApiToken.SCOPE_WRITE,
            library_moderation_read=True,
        )
        # Crop-library token belonging to admin.
        _clt, clt_raw = CropLibraryApiToken.create_token(
            user=self.admin, name='Admin CLT', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        # MCP OAuth access token belonging to moderator.
        oauth_client = McpOAuthClient.objects.create(
            client_name='MCP Test', redirect_uris=['http://localhost/cb'],
        )
        grant = McpOAuthGrant.objects.create(
            user=self.mod_a,
            client=oauth_client,
            library_moderation_read=True,
        )
        _mcp, mcp_raw = McpOAuthAccessToken.create_token(grant=grant)

        # Direct note endpoint refused for every non-moderator and every token/MCP client.
        for label, client in (
            ('contributor', _client(self.contributor)),
            ('project_admin', _client(self.project_admin)),
            ('other_user', _client(self.other_user)),
            ('pat', _bearer_client(pat_raw)),
            ('clt', _bearer_client(clt_raw)),
            ('mcp', _bearer_client(mcp_raw)),
        ):
            with self.subTest(caller=label):
                self.assertEqual(
                    client.get(f'{NOTES_URL}{self.proposal.pk}/').status_code,
                    status.HTTP_403_FORBIDDEN,
                )
                self.assertEqual(
                    client.post(
                        f'{NOTES_URL}{self.proposal.pk}/', {'body': 'nope'}, format='json',
                    ).status_code,
                    status.HTTP_403_FORBIDDEN,
                )

        # Contributor views show neither notes nor internal_note_count.
        own_list = _client(self.contributor).get(MY_CONTRIBUTIONS_URL)
        self.assertEqual(own_list.status_code, status.HTTP_200_OK)
        self.assertNotIn('internal_note_count', str(own_list.data))
        own_detail = _client(self.contributor).get(f'{MY_CONTRIBUTIONS_URL}{self.proposal.pk}/')
        self.assertEqual(own_detail.status_code, status.HTTP_200_OK)
        self.assertNotIn('internal_note_count', str(own_detail.data))
        own_msgs = _client(self.contributor).get(
            f'{MY_CONTRIBUTIONS_URL}{self.proposal.pk}/messages/',
        )
        self.assertEqual(own_msgs.status_code, status.HTTP_200_OK)
        self.assertNotIn('Confidential', str(own_msgs.data))
        self.assertNotIn('internal_note', str(own_msgs.data))

        proj_list = _client(self.project_admin).get(
            PROJECT_CONTRIBUTIONS_URL, HTTP_X_PROJECT_ID=str(self.project.pk),
        )
        self.assertEqual(proj_list.status_code, status.HTTP_200_OK)
        self.assertNotIn('internal_note_count', str(proj_list.data))

        # PAT & MCP queue views never expose internal_note_count or note content.
        for label, raw in (('pat', pat_raw), ('mcp', mcp_raw)):
            with self.subTest(token=label):
                pending = _bearer_client(raw).get(PENDING_URL)
                pending_text = pending.content.decode()
                self.assertNotIn('internal_note_count', pending_text)
                self.assertNotIn('Confidential', pending_text)
                queue = _bearer_client(raw).get(MODERATION_QUEUE_URL)
                if label == 'pat':
                    self.assertEqual(queue.status_code, status.HTTP_200_OK)
                else:
                    self.assertIn(
                        queue.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN),
                    )
                queue_text = queue.content.decode()
                self.assertNotIn('internal_note_count', queue_text)
                self.assertNotIn('Confidential', queue_text)
                queue_detail = _bearer_client(raw).get(
                    f'{MODERATION_QUEUE_URL}{self.proposal.pk}/',
                )
                if label == 'pat':
                    self.assertEqual(queue_detail.status_code, status.HTTP_200_OK)
                else:
                    self.assertIn(
                        queue_detail.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN),
                    )
                self.assertNotIn('internal_note_count', queue_detail.content.decode())
                self.assertNotIn('Confidential', queue_detail.content.decode())

        # Moderator browser session DOES see internal_note_count.
        mod_pending = _client(self.mod_b).get(PENDING_URL)
        self.assertEqual(mod_pending.status_code, status.HTTP_200_OK)
        rows = mod_pending.data['results'] if 'results' in mod_pending.data else mod_pending.data
        row = next(item for item in rows if item['id'] == self.proposal.pk)
        self.assertEqual(row['internal_note_count'], 1)

    def test_former_moderator_loses_access_and_author_label_updates(self) -> None:
        self._add_note(self.mod_a, 'Written while moderating')
        revoke_public_library_moderator_access(self.mod_a)
        PublicLibraryModeratorProfile.objects.filter(user=self.mod_a).delete()

        # Very next request loses access.
        self.assertEqual(
            _client(self.mod_a).get(f'{NOTES_URL}{self.proposal.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        # Remaining moderator sees former_moderator without author_id.
        listed = _client(self.mod_b).get(f'{NOTES_URL}{self.proposal.pk}/')
        note = listed.data['notes'][0]
        self.assertEqual(note['author_state'], 'former_moderator')
        self.assertIsNone(note['author_id'])
        self.assertEqual(note['author_label'], '')

    def test_fallback_author_label_without_profile_or_public_name(self) -> None:
        plain_mod = _user('plain-mod')
        grant_public_library_moderator_access(plain_mod)
        created = self._add_note(plain_mod, 'No profile note')
        note = created.data['notes'][0]
        self.assertEqual(note['author_state'], 'active')
        self.assertEqual(note['author_id'], plain_mod.pk)
        self.assertEqual(note['author_label'], '')

        PublicProfile.objects.create(user=plain_mod, public_display_name='Public Mod')
        listed = _client(self.mod_b).get(f'{NOTES_URL}{self.proposal.pk}/')
        self.assertEqual(listed.data['notes'][0]['author_label'], 'Public Mod')

    def test_delete_own_only_and_closed_statuses_are_read_only(self) -> None:
        note_id = self._add_note(self.mod_a, 'Mine').data['notes'][0]['id']
        # Another moderator cannot delete.
        forbidden = _client(self.mod_b).delete(f'{NOTES_URL}{self.proposal.pk}/{note_id}/')
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(forbidden.data['code'], 'not_note_author')

        # Author can delete.
        deleted = _client(self.mod_a).delete(f'{NOTES_URL}{self.proposal.pk}/{note_id}/')
        self.assertEqual(deleted.status_code, status.HTTP_200_OK)
        self.assertEqual(deleted.data['notes'], [])

        # Validation errors.
        self.assertEqual(self._add_note(self.mod_a, '   ').status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            self._add_note(self.mod_a, 'x' * 2001).status_code, status.HTTP_400_BAD_REQUEST,
        )

        # Read-only when withdrawn, merged or closed.
        for closed_status in (
            PublicCropChangeProposal.STATUS_WITHDRAWN,
            PublicCropChangeProposal.STATUS_MERGED,
            PublicCropChangeProposal.STATUS_CLOSED,
        ):
            with self.subTest(status=closed_status):
                prop = PublicCropChangeProposal.objects.create(
                    public_crop=self.crop,
                    kind=PublicCropChangeProposal.KIND_EDIT,
                    status=closed_status,
                    proposed_by=self.contributor,
                    summary=closed_status,
                    proposed_data={'row_spacing_m': 0.9},
                )
                existing = PublicCropChangeProposalInternalNote.objects.create(
                    proposal=prop, author=self.mod_a, body='Old note',
                )
                listed = _client(self.mod_a).get(f'{NOTES_URL}{prop.pk}/')
                self.assertFalse(listed.data['can_write'])
                self.assertFalse(listed.data['notes'][0]['can_delete'])
                self.assertEqual(
                    self._add_note(self.mod_a, 'Blocked', prop).status_code,
                    status.HTTP_409_CONFLICT,
                )
                self.assertEqual(
                    _client(self.mod_a).delete(f'{NOTES_URL}{prop.pk}/{existing.pk}/').status_code,
                    status.HTTP_409_CONFLICT,
                )

    def test_account_deletion_contributor_vs_moderator_and_data_export(self) -> None:
        other_contributor = _user('other-contrib')
        other_proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.crop,
            kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_PENDING,
            proposed_by=other_contributor,
            summary='Other',
            proposed_data={'row_spacing_m': 0.7},
        )
        self._add_note(self.mod_a, 'Note about contributor', self.proposal)
        self._add_note(self.mod_a, 'Note about other', other_proposal)

        # Data export: contributor does NOT get notes written about their contribution.
        contrib_export = build_personal_data_export(self.contributor)
        self.assertEqual(contrib_export['public_library_internal_notes'], [])
        # Moderator DOES get their own written notes and own team profile.
        mod_export = build_personal_data_export(self.mod_a)
        self.assertEqual(len(mod_export['public_library_internal_notes']), 2)
        self.assertEqual(mod_export['moderator_profile']['team_name'], 'Team Alpha')
        self.assertEqual(mod_export['moderator_profile']['languages'], ['de', 'en'])

        # Deleting contributor deletes notes on their contribution + clears unread note notifs.
        req_c = AccountDeletionRequest.objects.create(
            user=self.contributor,
            deletion_requested_at=timezone.now(),
            scheduled_deletion_at=timezone.now(),
        )
        finalize_account_deletion(deletion=req_c)
        self.assertFalse(
            PublicCropChangeProposalInternalNote.objects.filter(proposal=self.proposal).exists(),
        )
        self.assertFalse(
            Notification.objects.filter(
                recipient=self.mod_b,
                notification_type=Notification.TYPE_CONTRIBUTION_INTERNAL_NOTE,
                target_id=self.proposal.pk,
                is_read=False,
            ).exists(),
        )
        self.assertTrue(
            PublicCropChangeProposalInternalNote.objects.filter(proposal=other_proposal).exists(),
        )

        # Deleting moderator keeps their note on other_proposal with author=None.
        req_m = AccountDeletionRequest.objects.create(
            user=self.mod_a,
            deletion_requested_at=timezone.now(),
            scheduled_deletion_at=timezone.now(),
        )
        finalize_account_deletion(deletion=req_m)
        kept = PublicCropChangeProposalInternalNote.objects.get(proposal=other_proposal)
        self.assertIsNone(kept.author_id)
        listed = _client(self.mod_b).get(f'{NOTES_URL}{other_proposal.pk}/')
        self.assertEqual(listed.data['notes'][0]['author_state'], 'deleted')
        self.assertEqual(listed.data['notes'][0]['author_label'], '')

    def test_queue_query_count_is_constant_with_internal_notes(self) -> None:
        self._add_note(self.mod_a, 'N1', self.proposal)
        client = _client(self.mod_b)
        client.get(PENDING_URL)
        with CaptureQueriesContext(connection) as small:
            res_small = client.get(PENDING_URL)
        self.assertEqual(res_small.status_code, status.HTTP_200_OK)

        for idx in range(6):
            crop = PublicCrop.objects.create(
                name=f'Crop {idx}', status=PublicCrop.STATUS_PUBLISHED,
            )
            prop = PublicCropChangeProposal.objects.create(
                public_crop=crop,
                kind=PublicCropChangeProposal.KIND_EDIT,
                status=PublicCropChangeProposal.STATUS_PENDING,
                proposed_by=self.contributor,
                summary=f'Change {idx}',
                proposed_data={'row_spacing_m': 0.5},
            )
            PublicCropChangeProposalInternalNote.objects.create(
                proposal=prop, author=self.mod_a, body=f'Note A {idx}',
            )
            PublicCropChangeProposalInternalNote.objects.create(
                proposal=prop, author=self.mod_b, body=f'Note B {idx}',
            )

        with CaptureQueriesContext(connection) as large:
            res_large = client.get(PENDING_URL)
        self.assertEqual(res_large.status_code, status.HTTP_200_OK)
        self.assertEqual(len(small), len(large))
