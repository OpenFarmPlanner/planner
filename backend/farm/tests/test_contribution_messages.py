"""Private messages between contributors and moderators on a contribution (#2753)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.data_export import build_personal_data_export
from accounts.models import (
    AccountDeletionRequest,
    AccountTrustProfile,
    GuestDemoSession,
    PublicProfile,
)
from accounts.services import finalize_account_deletion
from crops.models import CropLibraryApiToken, CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    McpOAuthAccessToken,
    McpOAuthClient,
    McpOAuthGrant,
    McpOAuthGrantProject,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropChangeProposalInternalNote,
    PublicCropChangeProposalMessage,
)
from farm.services import contribution_messages
from farm.services.public_crop_proposal_bulk import (
    BulkApprovalItem,
    bulk_approve_change_proposals,
    preview_bulk_approval,
)
from farm.services.public_crop_proposals import edit_proposal_base, withdraw_change_proposal
from farm.services.public_crops import notify_change_proposal_reviewed
from notifications.models import Notification

User = get_user_model()
Message = PublicCropChangeProposalMessage

API = '/openfarmplanner/api/public-crops/'
QUEUE_URL = f'{API}pending-change-proposals/'
MCP_URL = '/openfarmplanner/api/mcp/'


def _finalize_deletion(user: Any) -> None:
    """Request and finish an account deletion whose recovery window has ended."""
    now = timezone.now()
    User.objects.filter(pk=user.pk).update(is_active=False)
    deletion = AccountDeletionRequest.objects.create(
        user=user,
        deletion_requested_at=now - timedelta(days=15),
        scheduled_deletion_at=now - timedelta(days=1),
    )
    assert finalize_account_deletion(deletion=deletion) is not None


def _contributor_url(proposal_id: int) -> str:
    return f'{API}my-contributions/{proposal_id}/messages/'


def _moderator_url(proposal_id: int) -> str:
    return f'{API}contribution-messages/{proposal_id}/'


def _mark_done_url(proposal_id: int) -> str:
    return f'{API}contribution-messages/{proposal_id}/mark-done/'


class ContributionMessagesTestBase(APITestCase):
    def setUp(self) -> None:
        self.project = Project.objects.create(name='Message Farm', slug='message-farm')
        self.contributor = User.objects.create_user(
            username='contributor', email='contributor@example.com', password='pw',
        )
        self.project_admin = User.objects.create_user(
            username='project-admin', email='admin@example.com', password='pw',
        )
        self.other = User.objects.create_user(
            username='other', email='other@example.com', password='pw',
        )
        self.moderator = User.objects.create_user(
            username='moderator', email='moderator@example.com', password='pw',
        )
        self.second_moderator = User.objects.create_user(
            username='moderator-two', email='moderator-two@example.com', password='pw',
        )
        grant_public_library_moderator_access(self.moderator)
        grant_public_library_moderator_access(self.second_moderator)
        PublicProfile.objects.update_or_create(
            user=self.moderator, defaults={'public_display_name': 'Mona Reviewer'},
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.contributor, role=ProjectMembership.ROLE_MEMBER,
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.project_admin, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.moderator, role=ProjectMembership.ROLE_MEMBER,
        )
        species, _ = CropSpecies.objects.get_or_create(
            name='Tomate', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        self.species = species
        self.entry = PublicCrop.objects.create(
            name='Tomate', variety='Roma', crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=self.moderator,
            growth_duration_days=75, version=1, published_at=timezone.now(),
        )

    def _proposal(
        self, *, status_value: str = PublicCropChangeProposal.STATUS_PENDING,
        review_note: str = '', public_crop: PublicCrop | None = None,
        kind: str = PublicCropChangeProposal.KIND_EDIT,
    ) -> PublicCropChangeProposal:
        entry = public_crop or self.entry
        decided = status_value not in (
            PublicCropChangeProposal.STATUS_PENDING, PublicCropChangeProposal.STATUS_LIVE,
        )
        extra: dict[str, Any] = {}
        if kind == PublicCropChangeProposal.KIND_EDIT:
            extra = edit_proposal_base(entry, ['growth_duration_pre_cultivation_days'])
        return PublicCropChangeProposal.objects.create(
            public_crop=entry,
            source_project=self.project,
            kind=kind,
            summary='Update: Tomate (Roma)',
            proposed_data={'growth_duration_pre_cultivation_days': 80},
            proposed_by=self.contributor,
            status=status_value,
            review_note=review_note,
            reviewed_by=self.moderator if decided else None,
            reviewed_at=timezone.now() if decided else None,
            **extra,
        )

    def _session(self, user: Any) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def _ask(self, proposal: PublicCropChangeProposal, body: str = 'Which source?') -> Any:
        return self._session(self.moderator).post(
            _moderator_url(proposal.pk), {'body': body}, format='json',
        )

    def _reply(self, proposal: PublicCropChangeProposal, body: str = 'Seed catalogue') -> Any:
        return self._session(self.contributor).post(
            _contributor_url(proposal.pk), {'body': body}, format='json',
        )

    def _decide_partially(self, proposal: PublicCropChangeProposal, review_note: str) -> None:
        proposal.status = PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED
        proposal.review_note = review_note
        proposal.group_decisions = [
            {'group': 'notes', 'fields': ['notes'], 'decision': 'accept', 'note': ''},
            {
                'group': 'seed_depth_cm', 'fields': ['seed_depth_cm'], 'decision': 'reject',
                'note': 'No source.',
            },
        ]
        proposal.reviewed_by = self.moderator
        proposal.reviewed_at = timezone.now()
        proposal.save()

    def _notifications(self, user: Any, notification_type: str) -> list[Notification]:
        return list(
            Notification.objects.filter(recipient=user, notification_type=notification_type),
        )


class ModeratorQuestionTests(ContributionMessagesTestBase):
    def test_question_keeps_the_contribution_pending_and_notifies_the_contributor(self) -> None:
        proposal = self._proposal()
        before = PublicCropChangeProposal.objects.get(pk=proposal.pk)

        response = self._ask(proposal, 'Which source gives 80 days?')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['state'], contribution_messages.STATE_QUESTION_OPEN)
        after = PublicCropChangeProposal.objects.get(pk=proposal.pk)
        self.assertEqual(after.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(after.revision, before.revision)
        self.assertEqual(after.updated_at, before.updated_at)
        self.assertEqual(after.proposed_data, before.proposed_data)
        self.entry.refresh_from_db()
        self.assertEqual((self.entry.version, self.entry.growth_duration_days), (1, 75))
        notifications = self._notifications(
            self.contributor, Notification.TYPE_CONTRIBUTION_QUESTION,
        )
        self.assertEqual(len(notifications), 1)
        self.assertEqual(notifications[0].context['text'], 'Which source gives 80 days?')
        self.assertEqual(notifications[0].context['proposal'], str(proposal.pk))
        self.assertTrue(notifications[0].context['name'].endswith('(Roma)'))
        self.assertEqual(
            (notifications[0].target_type, notifications[0].target_id),
            (Notification.TARGET_CONTRIBUTION, proposal.pk),
        )

    def test_queue_shows_question_open_then_reply_received(self) -> None:
        proposal = self._proposal()
        moderator = self._session(self.moderator)
        self._ask(proposal)
        row = moderator.get(QUEUE_URL).data['results'][0]
        self.assertEqual(row['message_state'], contribution_messages.STATE_QUESTION_OPEN)

        self.assertEqual(self._reply(proposal).status_code, status.HTTP_201_CREATED)

        row = moderator.get(QUEUE_URL).data['results'][0]
        self.assertEqual(row['message_state'], contribution_messages.STATE_REPLY_RECEIVED)
        self.assertEqual(row['id'], proposal.pk)

    def test_message_after_a_decision_notifies_as_a_message(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_APPROVED)
        self._ask(proposal, 'Thanks, one more thing')
        self.assertEqual(
            len(self._notifications(self.contributor, Notification.TYPE_CONTRIBUTION_MESSAGE)), 1,
        )
        self.assertEqual(
            self._notifications(self.contributor, Notification.TYPE_CONTRIBUTION_QUESTION), [],
        )


class ContributorReplyTests(ContributionMessagesTestBase):
    def test_reply_notifies_each_other_moderator_with_at_most_one_unread_notification(self) -> None:
        proposal = self._proposal()
        self._ask(proposal)
        self._reply(proposal, 'First')
        self._reply(proposal, 'Second')

        for moderator in (self.moderator, self.second_moderator):
            notifications = self._notifications(moderator, Notification.TYPE_CONTRIBUTION_REPLY)
            self.assertEqual(len(notifications), 1)
            self.assertEqual(notifications[0].target_id, proposal.pk)
            self.assertEqual(notifications[0].context['proposal'], str(proposal.pk))
            # The reply text is the contributor's and is never copied into it.
            self.assertNotIn('text', notifications[0].context)
            self.assertNotIn('First', notifications[0].message)
        self.assertEqual(
            self._notifications(self.contributor, Notification.TYPE_CONTRIBUTION_REPLY), [],
        )

    def test_reply_available_after_every_moderator_decision_with_and_without_note(self) -> None:
        statuses = (
            PublicCropChangeProposal.STATUS_APPROVED,
            PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
            PublicCropChangeProposal.STATUS_REJECTED,
            PublicCropChangeProposal.STATUS_REVERTED,
        )
        for status_value in statuses:
            for note in ('', 'Please cite a source.'):
                with self.subTest(status=status_value, note=note):
                    proposal = self._proposal(status_value=status_value, review_note=note)
                    thread = self._session(self.contributor).get(_contributor_url(proposal.pk))
                    self.assertTrue(thread.data['can_reply'])
                    response = self._reply(proposal)
                    self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
                    self.assertEqual(
                        PublicCropChangeProposal.objects.get(pk=proposal.pk).status, status_value,
                    )

    def test_reply_to_a_rejected_new_entry(self) -> None:
        draft = PublicCrop.objects.create(
            name='Tomate', variety='Neu', crop_species=self.species,
            status=PublicCrop.STATUS_REMOVED, created_by=self.contributor, version=1,
        )
        proposal = self._proposal(
            status_value=PublicCropChangeProposal.STATUS_REJECTED, public_crop=draft,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH, review_note='Duplicate',
        )
        self.assertEqual(self._reply(proposal).status_code, status.HTTP_201_CREATED)
        thread = self._session(self.moderator).get(_moderator_url(proposal.pk))
        self.assertEqual(thread.status_code, status.HTTP_200_OK)
        self.assertEqual(thread.data['proposal']['id'], proposal.pk)

    def test_no_reply_before_a_question_or_decision(self) -> None:
        for status_value in (
            PublicCropChangeProposal.STATUS_PENDING, PublicCropChangeProposal.STATUS_LIVE,
        ):
            with self.subTest(status=status_value):
                proposal = self._proposal(status_value=status_value)
                thread = self._session(self.contributor).get(_contributor_url(proposal.pk)).data
                self.assertFalse(thread['can_reply'])
                self.assertEqual(thread['reply_unavailable_reason'], 'not_available')
                response = self._reply(proposal)
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
                self.assertEqual(response.data['code'], 'contribution_reply_not_available')
        self.assertFalse(Message.objects.exists())

    def test_withdrawn_and_merged_threads_are_read_only(self) -> None:
        for status_value in (
            PublicCropChangeProposal.STATUS_WITHDRAWN,
            PublicCropChangeProposal.STATUS_CLOSED,
            PublicCropChangeProposal.STATUS_MERGED,
        ):
            with self.subTest(status=status_value):
                proposal = self._proposal()
                self._ask(proposal)
                PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(status=status_value)
                thread = self._session(self.contributor).get(_contributor_url(proposal.pk)).data
                self.assertEqual(len(thread['entries']), 1)
                self.assertEqual(thread['reply_unavailable_reason'], 'closed')
                self.assertEqual(self._reply(proposal).data['code'], 'contribution_messages_closed')
                self.assertEqual(self._ask(proposal).status_code, status.HTTP_409_CONFLICT)

    def test_streak_limit_until_a_moderator_answers(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        for index in range(contribution_messages.CONTRIBUTOR_STREAK_LIMIT):
            self.assertEqual(self._reply(proposal, f'Reply {index}').status_code, 201)
        refused = self._reply(proposal, 'Sixth')
        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused.data['code'], 'contribution_reply_limit_reached')
        thread = self._session(self.contributor).get(_contributor_url(proposal.pk)).data
        self.assertEqual(thread['reply_unavailable_reason'], 'limit_reached')
        self._ask(proposal, 'Answer')
        self.assertEqual(self._reply(proposal, 'Sixth').status_code, status.HTTP_201_CREATED)

    def test_thread_lists_the_decision_note_at_its_place_in_time(self) -> None:
        proposal = self._proposal()
        self._ask(proposal, 'Question')
        self._reply(proposal, 'Answer')
        PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
            status=PublicCropChangeProposal.STATUS_REJECTED, review_note='No source.',
            reviewed_by=self.moderator, reviewed_at=timezone.now(),
        )
        self._reply(proposal, 'Here is one')
        entries = self._session(self.contributor).get(_contributor_url(proposal.pk)).data['entries']
        self.assertEqual(
            [(entry['kind'], entry['body']) for entry in entries],
            [
                ('message', 'Question'), ('message', 'Answer'),
                ('decision', 'No source.'), ('message', 'Here is one'),
            ],
        )
        self.assertEqual(entries[0]['author_label'], 'Mona Reviewer')
        self.assertTrue(entries[1]['is_self'])
        self.assertNotIn('email', str(entries))

    def test_thread_shows_a_partial_decision_with_and_without_note_at_its_place(self) -> None:
        for note in ('', 'Please cite a source.'):
            with self.subTest(note=note):
                proposal = self._proposal()
                self._ask(proposal, 'Question')
                self._decide_partially(proposal, note)
                self._reply(proposal, 'Here is one')
                thread = self._session(self.contributor).get(_contributor_url(proposal.pk)).data
                entries = thread['entries']
                self.assertEqual(
                    [(entry['kind'], entry['body']) for entry in entries],
                    [('message', 'Question'), ('decision', note), ('message', 'Here is one')],
                )
                self.assertEqual(entries[1]['status'], 'partially_approved')
                self.assertEqual(entries[1]['groups'], [
                    {'fields': ['notes'], 'decision': 'accept'},
                    {'fields': ['seed_depth_cm'], 'decision': 'reject', 'note': 'No source.'},
                ])
                self.assertNotIn('groups', entries[0])

    def test_thread_and_notification_list_the_same_partial_decision(self) -> None:
        proposal = self._proposal()
        self._decide_partially(proposal, '')
        notify_change_proposal_reviewed(proposal)
        notification = self._notifications(
            self.contributor, Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        )[0]
        entries = self._session(self.contributor).get(_contributor_url(proposal.pk)).data['entries']
        self.assertEqual(entries[0]['groups'], notification.context['groups'])

    def test_complete_decisions_add_an_entry_only_with_a_note(self) -> None:
        for status_value in (
            PublicCropChangeProposal.STATUS_APPROVED, PublicCropChangeProposal.STATUS_REJECTED,
        ):
            for note, count in (('', 0), ('Thanks', 1)):
                with self.subTest(status=status_value, note=note):
                    proposal = self._proposal(status_value=status_value, review_note=note)
                    PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
                        group_decisions=[{
                            'group': 'notes', 'fields': ['notes'], 'decision': 'reject',
                            'note': 'No source.',
                        }],
                    )
                    client = self._session(self.contributor)
                    entries = client.get(_contributor_url(proposal.pk)).data['entries']
                    self.assertEqual(len(entries), count)
                    if entries:
                        self.assertEqual(entries[0]['groups'], [])

    def test_partial_decision_thread_never_contains_internal_notes(self) -> None:
        proposal = self._proposal()
        self._decide_partially(proposal, '')
        PublicCropChangeProposalInternalNote.objects.create(
            proposal=proposal, author=self.moderator, body='Internal remark',
        )
        for client, url in (
            (self._session(self.contributor), _contributor_url(proposal.pk)),
            (self._session(self.moderator), _moderator_url(proposal.pk)),
        ):
            response = client.get(url)
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertNotIn('Internal remark', str(response.data['entries']))

    def test_thread_stays_when_a_pending_contribution_gets_a_new_revision(self) -> None:
        from farm.services.public_crop_proposal_dedupe import submit_edit_proposal

        first = submit_edit_proposal(
            public_crop=self.entry, user=self.contributor,
            data={'growth_duration_pre_cultivation_days': 80}, summary='First', notify=False,
        ).proposal
        self._ask(first)
        second = submit_edit_proposal(
            public_crop=self.entry, user=self.contributor,
            data={'growth_duration_pre_cultivation_days': 85}, summary='Second', notify=False,
        ).proposal
        self.assertEqual(second.pk, first.pk)
        self.assertGreater(second.revision, first.revision)
        self.assertEqual(Message.objects.filter(proposal=first).count(), 1)


class MessageValidationTests(ContributionMessagesTestBase):
    def test_empty_too_long_and_non_text_messages_are_refused_at_the_field(self) -> None:
        proposal = self._proposal()
        moderator = self._session(self.moderator)
        cases = (
            ('   ', 'message_required'),
            ('x' * (contribution_messages.MESSAGE_MAX_LENGTH + 1), 'message_too_long'),
            (['list'], 'invalid_message'),
            ('nul\x00byte', 'invalid_message'),
            (None, 'invalid_message'),
        )
        for body, code in cases:
            with self.subTest(code=code):
                response = moderator.post(
                    _moderator_url(proposal.pk), {'body': body}, format='json',
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['code'], code)
                self.assertEqual(response.data['field'], 'body')
        self.assertFalse(Message.objects.exists())

    def test_non_object_payload_is_refused_as_invalid_message(self) -> None:
        proposal = self._proposal()
        response = self._session(self.moderator).post(
            _moderator_url(proposal.pk), ['not', 'an', 'object'], format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_message')

    def test_markup_and_long_words_are_stored_verbatim(self) -> None:
        proposal = self._proposal()
        body = '<b>bold</b> <script>alert(1)</script> https://example.com ' + 'x' * 300
        response = self._ask(proposal, f'  {body}  ')
        self.assertEqual(response.data['entries'][-1]['body'], body)
        self.assertEqual(Message.objects.get().body, body)

    def test_max_length_message_is_accepted(self) -> None:
        proposal = self._proposal()
        body = 'y' * contribution_messages.MESSAGE_MAX_LENGTH
        self.assertEqual(self._ask(proposal, body).status_code, status.HTTP_201_CREATED)


class MessageAccessTests(ContributionMessagesTestBase):
    def _token_client(self, user: Any, scope: str = ProjectApiToken.SCOPE_WRITE, **flags: Any):
        _token, raw = ProjectApiToken.create_token(
            user=user, project=self.project, name='messages', scope=scope, **flags,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _oauth_client(self, user: Any) -> APIClient:
        oauth_app = McpOAuthClient.objects.create(
            client_id=McpOAuthClient.generate_client_id(),
            client_name='MCP client',
            redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
        )
        grant = McpOAuthGrant.objects.create(
            client=oauth_app, user=user, resource='http://testserver/api/mcp',
        )
        McpOAuthGrantProject.objects.create(
            grant=grant, project=self.project, scope=ProjectApiToken.SCOPE_WRITE,
        )
        _token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _crop_library_token_client(self, user: Any) -> APIClient:
        _token, raw = CropLibraryApiToken.create_token(
            user=user, name='library', scope=CropLibraryApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _assert_no_access(self, client: APIClient, url: str) -> None:
        self.assertIn(client.get(url).status_code, (403, 404))
        response = client.post(url, {'body': 'Hello'}, format='json')
        self.assertIn(response.status_code, (403, 404))

    def test_other_users_and_project_admins_can_neither_read_nor_send(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Private question')
        for user in (self.other, self.project_admin):
            with self.subTest(user=user.username):
                client = self._session(user)
                self.assertEqual(client.get(_contributor_url(proposal.pk)).status_code, 404)
                self.assertEqual(
                    client.post(_contributor_url(proposal.pk), {'body': 'x'}).status_code, 404,
                )
                self.assertEqual(client.get(_moderator_url(proposal.pk)).status_code, 403)
                self.assertEqual(
                    client.post(_moderator_url(proposal.pk), {'body': 'x'}).status_code, 403,
                )
                self.assertEqual(client.post(_mark_done_url(proposal.pk)).status_code, 403)
                self.assertEqual(client.get(QUEUE_URL, {'status': 'new_replies'}).status_code, 403)
        detail = self._session(self.project_admin).get(
            f'{API}project-contributions/{proposal.pk}/', HTTP_X_PROJECT_ID=str(self.project.pk),
        )
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertNotIn('Private question', str(detail.data))
        self.assertEqual(Message.objects.count(), 1)

    def test_api_tokens_mcp_clients_and_library_tokens_can_neither_read_nor_send(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Private question')
        clients = {
            'contributor token': self._token_client(self.contributor),
            'moderator token': self._token_client(self.moderator, library_moderation_read=True),
            'contributor oauth': self._oauth_client(self.contributor),
            'moderator oauth': self._oauth_client(self.moderator),
            'library token': self._crop_library_token_client(self.moderator),
        }
        for name, client in clients.items():
            with self.subTest(client=name):
                self._assert_no_access(client, _contributor_url(proposal.pk))
                self._assert_no_access(client, _moderator_url(proposal.pk))
                self.assertIn(client.post(_mark_done_url(proposal.pk)).status_code, (403, 404))
                self.assertIn(
                    client.get(QUEUE_URL, {'status': 'new_replies'}).status_code, (403, 404),
                )
        self.assertEqual(Message.objects.count(), 1)

    def test_token_responses_stay_unchanged(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Private question')
        client = self._token_client(self.contributor, scope=ProjectApiToken.SCOPE_READ)
        detail = client.get(f'{API}my-contributions/{proposal.pk}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertNotIn('Private question', str(detail.data))
        self.assertNotIn('message_state', detail.data)
        tools = client.post(
            MCP_URL, {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, format='json',
        ).json()
        self.assertNotIn('message', str([tool['name'] for tool in tools['result']['tools']]))

    def test_moderator_status_is_checked_on_every_request(self) -> None:
        proposal = self._proposal()
        client = self._session(self.moderator)
        self.assertEqual(client.get(_moderator_url(proposal.pk)).status_code, 200)
        self.moderator.groups.clear()
        self.moderator = User.objects.get(pk=self.moderator.pk)
        client = self._session(self.moderator)
        self.assertEqual(client.get(_moderator_url(proposal.pk)).status_code, 403)
        self.assertEqual(self._ask(proposal).status_code, 403)

    def test_guest_demo_and_disabled_contributors_cannot_send(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        GuestDemoSession.objects.create(
            user=self.contributor, project=self.project, expires_at=timezone.now(),
        )
        self.assertEqual(self._reply(proposal).status_code, status.HTTP_403_FORBIDDEN)
        GuestDemoSession.objects.filter(user=self.contributor).delete()
        AccountTrustProfile.objects.update_or_create(
            user=self.contributor,
            defaults={'trust_level': AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED},
        )
        with override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True):
            response = self._reply(proposal)
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(Message.objects.exists())


class NewRepliesTests(ContributionMessagesTestBase):
    def _new_replies(self) -> Any:
        return self._session(self.moderator).get(QUEUE_URL, {'status': 'new_replies'})

    def test_reply_to_a_decided_contribution_waits_until_a_moderator_answers(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_APPROVED)
        self._reply(proposal)
        response = self._new_replies()
        self.assertEqual([row['id'] for row in response.data['results']], [proposal.pk])
        self.assertEqual(response.data['decided_count'], 1)

        self._session(self.second_moderator).post(
            _moderator_url(proposal.pk), {'body': 'Thanks'}, format='json',
        )

        self.assertEqual(self._new_replies().data['results'], [])
        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CONTRIBUTION_REPLY, is_read=False,
            ).exists(),
        )

    def test_mark_done_removes_it_for_every_moderator(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._reply(proposal)
        response = self._session(self.second_moderator).post(_mark_done_url(proposal.pk))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(response.data['has_unhandled_reply'])
        self.assertEqual(self._new_replies().data['results'], [])
        for moderator in (self.moderator, self.second_moderator):
            self.assertTrue(all(
                notification.is_read
                for notification in self._notifications(
                    moderator, Notification.TYPE_CONTRIBUTION_REPLY,
                )
            ))
        # Idempotent for a second moderator.
        response = self._session(self.moderator).post(_mark_done_url(proposal.pk))
        self.assertEqual(response.status_code, 200)

    def test_reopen_removes_it(self) -> None:
        from farm.services.public_crop_proposals import reopen_rejected_change_proposal

        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._reply(proposal)
        reopen_rejected_change_proposal(
            public_crop=self.entry, proposal_id=proposal.pk, user=self.moderator,
        )
        self.assertEqual(self._new_replies().data['results'], [])
        self.assertTrue(all(
            notification.is_read
            for notification in self._notifications(
                self.moderator, Notification.TYPE_CONTRIBUTION_REPLY,
            )
        ))

    def test_a_decision_alone_does_not_hide_a_reply(self) -> None:
        proposal = self._proposal()
        self._ask(proposal)
        self._reply(proposal)
        PublicCropChangeProposal.objects.filter(pk=proposal.pk).update(
            status=PublicCropChangeProposal.STATUS_APPROVED,
        )
        self.assertEqual([row['id'] for row in self._new_replies().data['results']], [proposal.pk])

    def test_pending_reply_is_listed_but_not_counted_as_decided(self) -> None:
        proposal = self._proposal()
        self._ask(proposal)
        self._reply(proposal)
        response = self._new_replies()
        self.assertEqual([row['id'] for row in response.data['results']], [proposal.pk])
        self.assertEqual(response.data['decided_count'], 0)

    def test_withdrawn_contribution_leaves_new_replies(self) -> None:
        proposal = self._proposal()
        self._ask(proposal)
        self._reply(proposal)
        withdraw_change_proposal(proposal_id=proposal.pk, user=self.contributor)
        self.assertEqual(self._new_replies().data['results'], [])
        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CONTRIBUTION_REPLY, is_read=False,
            ).exists(),
        )
        thread = self._session(self.contributor).get(_contributor_url(proposal.pk)).data
        self.assertEqual(len(thread['entries']), 2)
        self.assertFalse(thread['can_reply'])


class BulkApprovalTests(ContributionMessagesTestBase):
    def test_open_question_and_unread_reply_block_bulk_approval(self) -> None:
        asked = self._proposal()
        self._ask(asked)
        other_entry = PublicCrop.objects.create(
            name='Tomate', variety='Cherry', crop_species=self.species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=self.moderator,
            growth_duration_days=60, version=1, published_at=timezone.now(),
        )
        replied = self._proposal(public_crop=other_entry)
        self._ask(replied)
        self._reply(replied)

        previews = {preview.proposal_id: preview for preview in preview_bulk_approval(
            [asked.pk, replied.pk],
        )}
        self.assertEqual(previews[asked.pk].blocker, 'question_open')
        self.assertEqual(previews[replied.pk].blocker, 'reply_unread')

        outcomes = bulk_approve_change_proposals(
            items=[
                BulkApprovalItem(
                    proposal_id=proposal.pk,
                    expected_version=proposal.public_crop.version,
                    expected_proposal_updated_at=proposal.updated_at.isoformat(),
                    expected_proposal_revision=proposal.revision,
                )
                for proposal in (asked, replied)
            ],
            user=self.moderator,
        )
        self.assertEqual(
            [(outcome.outcome, outcome.reason) for outcome in outcomes],
            [('skipped', 'question_open'), ('skipped', 'reply_unread')],
        )
        self.assertEqual(
            set(PublicCropChangeProposal.objects.values_list('status', flat=True)),
            {PublicCropChangeProposal.STATUS_PENDING},
        )

    def test_handled_reply_no_longer_blocks(self) -> None:
        proposal = self._proposal()
        self._ask(proposal)
        self._reply(proposal)
        self._session(self.moderator).post(_mark_done_url(proposal.pk))
        self.assertIsNone(preview_bulk_approval([proposal.pk])[0].blocker)


class PrivacyTests(ContributionMessagesTestBase):
    def test_account_deletion_deletes_the_contributors_messages_only(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Moderator question')
        self._reply(proposal, 'Contributor reply')

        _finalize_deletion(self.contributor)

        remaining = list(Message.objects.filter(proposal=proposal))
        self.assertEqual([message.body for message in remaining], ['Moderator question'])
        self.assertEqual(remaining[0].author_role, Message.ROLE_MODERATOR)
        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CONTRIBUTION_REPLY, is_read=False,
            ).exists(),
        )

    def test_moderator_account_deletion_keeps_messages_without_the_account(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Moderator question')
        _finalize_deletion(self.moderator)
        message = Message.objects.get()
        self.assertIsNone(message.author_id)
        self.assertEqual(message.body, 'Moderator question')

    def test_data_export_contains_only_the_accounts_own_messages(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal, 'Moderator question')
        self._reply(proposal, 'Contributor reply')

        exported = build_personal_data_export(self.contributor)[
            'public_library_contribution_messages'
        ]
        self.assertEqual(
            [(row['contribution_id'], row['body']) for row in exported],
            [(proposal.pk, 'Contributor reply')],
        )
        self.assertNotIn('handled_by_id', exported[0])

    def test_messages_are_deleted_with_their_contribution(self) -> None:
        proposal = self._proposal(status_value=PublicCropChangeProposal.STATUS_REJECTED)
        self._ask(proposal)
        proposal.delete()
        self.assertFalse(Message.objects.exists())
