"""Permanent account deletion after the recovery window (#2307).

Covers what is deleted, what stays without the account's identity, the
remaining-admin safeguard, history/undo/restore, the public crop library
(provenance, discussions, proposals, moderation), trust data, the legacy
cleanup of accounts an earlier release only anonymized, and retry safety.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from io import StringIO
from unittest.mock import patch

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.contrib.admin.models import CHANGE, LogEntry
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.contrib.contenttypes.models import ContentType
from django.contrib.sessions.backends.db import SessionStore
from django.contrib.sessions.models import Session
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from accounts.models import (
    AccountDeletionRequest,
    AccountTrustProfile,
    AccountTrustTransition,
    DocumentConsent,
    PublicProfile,
    UserProjectSettings,
)
from accounts.services import finalize_account_deletion
from community.services import add_vote, create_reply, create_topic, delete_reply
from crops.models import CropSpecies, PublicLibraryModeratorRequest
from crops.permissions import grant_public_library_moderator_access
from farm.history.project_restore import (
    CHECKPOINT_KEY,
    capture_project_state,
    record_project_checkpoint,
)
from farm.history.records import (
    _serialize_instance,
    record_entity_revision,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import (
    BatchOperation,
    EntityRevision,
    Feedback,
    Location,
    Project,
    ProjectInvitation,
    ProjectMembership,
    ProjectRevision,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropRevision,
    Season,
    Task,
)
from notifications.models import Notification

User = get_user_model()
API = '/openfarmplanner/api'


def _schedule(user: User, *, days_ago: int = 15) -> AccountDeletionRequest:
    """Request deletion the way the API does: deactivate and schedule 14 days ahead."""
    now = timezone.now()
    User.objects.filter(pk=user.pk).update(is_active=False)
    return AccountDeletionRequest.objects.create(
        user=user,
        deletion_requested_at=now - timedelta(days=days_ago),
        scheduled_deletion_at=now - timedelta(days=days_ago - 14),
    )


def _provenance(author: User | None, reviewer: User | None) -> dict:
    return {
        'notes': {
            'status': 'reviewed',
            'protected': True,
            'sources': [{'url': 'https://example.org/notes', 'title': 'Trial', 'kind': 'trial'}],
            'scope': 'Central Europe',
            'author_id': author.pk if author else None,
            'author_label': 'Bob Public' if author else '',
            'reviewed_by_id': reviewer.pk if reviewer else None,
            'reviewed_by_label': 'Mona Reviewer' if reviewer else '',
            'reviewed_at': '2026-12-01T10:00:00+00:00',
            'revision': 2,
            'updated_at': '2026-12-01T10:00:00+00:00',
        },
    }


def _account_ids_in(snapshot: dict) -> list[int]:
    """Values of account columns in a legacy whole-project snapshot."""
    return [
        value for rows in snapshot.values() for row in rows
        for key, value in row.items() if key.endswith(('_by_id', 'assigned_to_id'))
    ]


class DanglingReferenceMixin:
    def assert_no_reference_to(self, user_id: int) -> None:
        """No row anywhere still points at the deleted account."""
        for relation in User._meta.get_fields(include_hidden=True):
            if not relation.auto_created or relation.concrete:
                continue
            field = relation.field
            with self.subTest(relation=f'{field.model._meta.label}.{field.name}'):
                self.assertFalse(
                    field.model._base_manager.filter(**{field.attname: user_id}).exists()
                )


class PersonalAccountDataTests(DanglingReferenceMixin, TestCase):
    def test_password_account_and_its_personal_records_are_deleted(self) -> None:
        user = User.objects.create_user(
            username='bob.grower', email='bob.grower@example.com', password='Safe-pw-1234',
            first_name='Bob', last_name='Grower',
        )
        PublicProfile.objects.create(user=user, public_display_name='Bob Public')
        UserProjectSettings.objects.create(user=user)
        DocumentConsent.objects.create(user=user, document='terms', version='2026-07-15')
        EmailAddress.objects.create(user=user, email=user.email, verified=True, primary=True)
        Notification.objects.create(recipient=user, notification_type='public_crop_removed',
                                    message='Removed')
        AccountTrustProfile.objects.create(user=user)
        Feedback.objects.create(user=user, message='Great tool', contact_consent=True,
                                contact_email='bob.grower@example.com')
        session = SessionStore()
        session['_auth_user_id'] = str(user.pk)
        session.create()
        user_type = ContentType.objects.get_for_model(User)
        admin = User.objects.create_user(username='admin', is_staff=True)
        LogEntry.objects.create(
            user=admin, content_type=user_type, object_id=str(user.pk),
            object_repr='bob.grower@example.com', action_flag=CHANGE,
        )
        LogEntry.objects.create(
            user=admin, content_type=user_type, object_id=str(admin.pk),
            object_repr='admin', action_flag=CHANGE,
        )
        user_id = user.pk

        result = finalize_account_deletion(deletion=_schedule(user))

        self.assertEqual(result.user_id, user_id)
        self.assertFalse(User.objects.filter(pk=user_id).exists())
        self.assertFalse(User.objects.filter(username='bob.grower').exists())
        self.assertFalse(Session.objects.filter(session_key=session.session_key).exists())
        self.assertEqual(
            list(LogEntry.objects.values_list('object_repr', flat=True)), ['admin'],
        )
        feedback = Feedback.objects.get()
        self.assertEqual(
            (feedback.user_id, feedback.contact_email, feedback.contact_consent, feedback.message),
            (None, '', False, 'Great tool'),
        )
        self.assert_no_reference_to(user_id)

    def test_invitations_and_feedback_addressed_to_the_account_lose_its_addresses(self) -> None:
        user = User.objects.create_user(username='bob', email='Bob@Example.com')
        EmailAddress.objects.create(user=user, email='bob@example.com', verified=True, primary=True)
        EmailAddress.objects.create(user=user, email='bob.work@example.org', verified=False)
        inviter = User.objects.create_user(username='alice', email='alice@example.com')
        project = Project.objects.create(name='Shared garden', slug='invited-garden')
        ProjectMembership.objects.create(project=project, user=inviter, role='admin')
        now = timezone.now()

        def invite(email: str, token: str, **fields) -> ProjectInvitation:
            return ProjectInvitation.objects.create(
                project=project, email=email, token=token, invited_by=inviter,
                expires_at=fields.pop('expires_at', now + timedelta(days=14)), **fields,
            )

        invite('bob@example.com', 'pending')
        invite('BOB.WORK@example.org', 'expired', expires_at=now - timedelta(days=1))
        invite('bob@example.com', 'revoked', status=ProjectInvitation.STATUS_REVOKED,
               revoked_by=inviter, revoked_at=now)
        other = invite('carol@example.com', 'other')
        # Someone else accepted with that address before it was the account's.
        accepted_by_other = invite('bob@example.com', 'accepted-other',
                                   status=ProjectInvitation.STATUS_ACCEPTED,
                                   accepted_by=inviter, accepted_at=now)
        Feedback.objects.create(message='Anonymous', contact_consent=True,
                                contact_email='BOB.WORK@example.org')
        kept_feedback = Feedback.objects.create(message='Carol', contact_consent=True,
                                                contact_email='carol@example.com')
        user_id = user.pk

        finalize_account_deletion(deletion=_schedule(user))

        self.assertEqual(
            set(ProjectInvitation.objects.all()), {other, accepted_by_other},
        )
        anonymous = Feedback.objects.get(message='Anonymous')
        self.assertEqual((anonymous.contact_email, anonymous.contact_consent), ('', False))
        kept_feedback.refresh_from_db()
        self.assertEqual(kept_feedback.contact_email, 'carol@example.com')
        self.assert_no_reference_to(user_id)

    def test_sso_account_is_deleted_and_the_identity_cannot_sign_in_to_it(self) -> None:
        user = User.objects.create_user(username='sso', email='sso@example.com')
        user.set_unusable_password()
        user.save(update_fields=['password'])
        SocialAccount.objects.create(user=user, provider='google', uid='g-42', extra_data={})
        EmailAddress.objects.create(user=user, email=user.email, verified=True, primary=True)
        user_id = user.pk

        finalize_account_deletion(deletion=_schedule(user))

        self.assertFalse(SocialAccount.objects.filter(uid='g-42').exists())
        self.assertFalse(EmailAddress.objects.filter(email='sso@example.com').exists())
        self.assert_no_reference_to(user_id)

    def test_deletion_inside_the_recovery_window_or_after_restore_does_nothing(self) -> None:
        user = User.objects.create_user(username='keeper', email='keeper@example.com')
        now = timezone.now()
        deletion = AccountDeletionRequest.objects.create(
            user=user, deletion_requested_at=now, scheduled_deletion_at=now + timedelta(days=14),
        )
        self.assertIsNone(finalize_account_deletion(deletion=deletion))
        deletion.clear_schedule()
        self.assertIsNone(
            finalize_account_deletion(deletion=deletion, finalized_at=now + timedelta(days=30))
        )
        self.assertTrue(User.objects.filter(pk=user.pk).exists())

    def test_finalization_is_atomic_and_can_be_retried(self) -> None:
        user = User.objects.create_user(username='retry', email='retry@example.com')
        other = User.objects.create_user(username='other', email='other@example.com')
        project = Project.objects.create(name='Shared', slug='shared-retry')
        ProjectMembership.objects.create(project=project, user=user, role='admin')
        ProjectMembership.objects.create(project=project, user=other, role='member')
        deletion = _schedule(user)
        _schedule(other)

        def fail_for_first_account(user_id: int) -> None:
            if user_id == user.pk:
                raise RuntimeError('boom')

        with patch(
            'accounts.services.erase_account_from_provenance', side_effect=fail_for_first_account,
        ):
            with self.assertRaises(CommandError):
                call_command('purge_deleted_accounts', stdout=StringIO())

        # Nothing of the failed account changed; the other one was still deleted.
        self.assertTrue(User.objects.filter(pk=user.pk).exists())
        self.assertFalse(User.objects.filter(pk=other.pk).exists())
        self.assertEqual(ProjectMembership.objects.get(project=project).user_id, user.pk)

        self.assertIsNotNone(finalize_account_deletion(deletion=deletion))
        self.assertIsNone(finalize_account_deletion(deletion=deletion))
        self.assertFalse(Project.objects.filter(pk=project.pk).exists())


class ProjectHistoryTests(DanglingReferenceMixin, APITestCase):
    def setUp(self) -> None:
        self.alice = User.objects.create_user(username='alice', first_name='Alice')
        self.bob = User.objects.create_user(
            username='bob', email='bob@example.com', first_name='Bob',
        )
        self.project = Project.objects.create(name='Shared garden', slug='shared-deletion')
        ProjectMembership.objects.create(project=self.project, user=self.bob, role='admin')
        ProjectMembership.objects.create(project=self.project, user=self.alice, role='member')
        self.solo = Project.objects.create(name='Bob alone', slug='bob-alone')
        ProjectMembership.objects.create(project=self.solo, user=self.bob, role='admin')
        Location.objects.create(project=self.solo, name='Solo site')

    def _record(self, instance, *, batch=None, user_name='') -> EntityRevision:
        return record_entity_revision(
            project=self.project, entity_type=type(instance).__name__.lower(),
            object_id=instance.pk, action=EntityRevision.ACTION_UPDATED,
            snapshot=_serialize_instance(instance), batch_operation=batch,
            user_name=user_name, measure_usage=False,
        )

    def test_admin_log_of_a_deleted_project_and_its_rows_is_deleted(self) -> None:
        admin = User.objects.create_user(username='admin', is_staff=True)
        location = Location.objects.get(name='Solo site')

        def log(instance, text: str) -> LogEntry:
            return LogEntry.objects.create(
                user=admin, content_type=ContentType.objects.get_for_model(instance),
                object_id=str(instance.pk), object_repr=text, action_flag=CHANGE,
            )

        log(self.solo, 'Bob Grower family garden')
        log(location, 'Solo site')
        kept = log(self.project, 'Shared garden')

        finalize_account_deletion(deletion=_schedule(self.bob))

        self.assertFalse(Project.objects.filter(pk=self.solo.pk).exists())
        self.assertEqual(list(LogEntry.objects.all()), [kept])

    def test_checkpoint_of_a_project_the_account_left_loses_the_account_id(self) -> None:
        task = Task.objects.create(project=self.project, title='Weed', assigned_to=self.bob)
        record_project_checkpoint(self.project, capture_project_state(self.project))
        checkpoint = EntityRevision.objects.filter(
            project=self.project, snapshot__has_key=CHECKPOINT_KEY,
        ).latest('pk')
        # Bob leaves; the live row and the entity history no longer name him.
        ProjectMembership.objects.filter(project=self.project, user=self.bob).delete()
        Task.objects.filter(pk=task.pk).update(assigned_to=self.alice)
        self.assertFalse(EntityRevision.objects.filter(
            project=self.project, snapshot__assigned_to_id=self.bob.pk,
        ).exists())

        finalize_account_deletion(deletion=_schedule(self.bob))

        checkpoint.refresh_from_db()
        row = checkpoint.snapshot[CHECKPOINT_KEY]['task'][str(task.pk)]
        self.assertIsNone(row['assigned_to_id'])
        self.assertEqual(row['title'], 'Weed')

    def test_retained_legacy_project_revisions_lose_the_account_id(self) -> None:
        legacy = ProjectRevision.objects.create(
            project=self.project, summary='Task updated',
            snapshot={
                'locations': [{'id': self.bob.pk, 'name': 'Site'}],
                'tasks': [
                    {'id': 1, 'title': 'Weed', 'assigned_to_id': self.bob.pk},
                    {'id': 2, 'title': 'Water', 'assigned_to_id': self.alice.pk},
                ],
                'planting_plans': [{'id': 3, 'created_by_id': self.bob.pk, 'updated_by_id': None}],
            },
        )
        bob_id = self.bob.pk

        finalize_account_deletion(deletion=_schedule(self.bob))

        legacy.refresh_from_db()
        self.assertEqual(legacy.summary, 'Task updated')
        self.assertEqual(legacy.snapshot['locations'], [{'id': bob_id, 'name': 'Site'}])
        self.assertEqual(
            [row['assigned_to_id'] for row in legacy.snapshot['tasks']], [None, self.alice.pk],
        )
        self.assertIsNone(legacy.snapshot['planting_plans'][0]['created_by_id'])
        self.assertNotIn(bob_id, _account_ids_in(legacy.snapshot))

    def test_shared_history_keeps_events_without_the_deleted_identity(self) -> None:
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
            created_by=self.bob,
        )
        task = Task.objects.create(
            project=self.project, season=season, title='Weed', assigned_to=self.bob,
        )
        record_project_checkpoint(self.project, capture_project_state(self.project))
        checkpoint = EntityRevision.objects.filter(
            project=self.project, snapshot__has_key=CHECKPOINT_KEY,
        ).latest('pk')
        batch = start_batch_operation(
            project=self.project, operation_type=BatchOperation.TYPE_SEASON_COPY_DATA,
            user_name='bob@example.com', initiated_by_id=self.bob.pk,
        )
        bob_revision = self._record(task, batch=batch, user_name='bob@example.com')
        alice_revision = self._record(season, user_name='Alice')
        # A label recorded without an account link is never matched by name (#1891):
        # it may belong to anyone called Bob. See docs/account-deletion.md.
        legacy_revision = self._record(season, user_name='Bob')
        self.assertIsNone(legacy_revision.actor_account_id)
        self.assertEqual(bob_revision.actor_account_id, self.bob.pk)
        self.assertEqual(bob_revision.user_name, 'bob@example.com')
        invitation = ProjectInvitation.objects.create(
            project=self.project, email='bob@example.com', token='accepted-token',
            status=ProjectInvitation.STATUS_ACCEPTED, accepted_by=self.bob,
            expires_at=timezone.now(),
        )
        sent = ProjectInvitation.objects.create(
            project=self.project, email='carol@example.com', token='pending-token',
            invited_by=self.bob, expires_at=timezone.now() + timedelta(days=14),
        )
        bob_id = self.bob.pk

        result = finalize_account_deletion(deletion=_schedule(self.bob))

        self.assertEqual(result.deleted_project_count, 1)
        self.assertFalse(Project.objects.filter(pk=self.solo.pk).exists())
        self.assertFalse(Location.objects.filter(name='Solo site').exists())
        self.assertEqual(
            ProjectMembership.objects.get(project=self.project).role, ProjectMembership.ROLE_ADMIN,
        )
        for revision in (bob_revision, alice_revision, legacy_revision, checkpoint):
            revision.refresh_from_db()
        batch.refresh_from_db()
        self.assertEqual((bob_revision.actor_account_id, bob_revision.user_name), (None, ''))
        self.assertEqual((batch.initiated_by_id, batch.user_name), (None, ''))
        self.assertIsNone(bob_revision.snapshot['assigned_to_id'])
        self.assertEqual(bob_revision.snapshot['title'], 'Weed')
        self.assertEqual(alice_revision.user_name, 'Alice')
        self.assertEqual(legacy_revision.user_name, 'Bob')
        self.assertIsNone(legacy_revision.snapshot['created_by_id'])
        self.assertIsNone(alice_revision.snapshot['created_by_id'])
        state = checkpoint.snapshot[CHECKPOINT_KEY]
        self.assertIsNone(state['task'][str(task.pk)]['assigned_to_id'])
        self.assertIsNone(state['season'][str(season.pk)]['created_by_id'])
        self.assertNotIn(f'"{bob_id}"', json.dumps(state['task'][str(task.pk)]))
        # The undo check still recognises the unchanged record after SET_NULL.
        task.refresh_from_db()
        self.assertIsNone(task.assigned_to_id)
        self.assertEqual(unchanged_batch_revision(task, batch), bob_revision)
        self.assertFalse(ProjectInvitation.objects.filter(pk=invitation.pk).exists())
        sent.refresh_from_db()
        self.assertIsNone(sent.invited_by_id)
        self.assert_no_reference_to(bob_id)

        # Restoring an earlier version cannot bring the account id back.
        Task.objects.filter(pk=task.pk).update(title='Changed later')
        self.client.force_authenticate(self.alice)
        self.client.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        restored = self.client.post(
            f'{API}/history/project/restore/', {'history_id': checkpoint.pk}, format='json',
        )
        self.assertEqual(restored.status_code, 200, restored.data)
        task.refresh_from_db()
        self.assertEqual((task.title, task.assigned_to_id), ('Weed', None))
        history = self.client.get(f'{API}/history/project/')
        self.assertEqual(history.status_code, 200, history.data)
        self.assertNotIn('bob@example.com', json.dumps(history.data, default=str))


class PublicLibraryTests(DanglingReferenceMixin, APITestCase):
    def setUp(self) -> None:
        self.contributor = User.objects.create_user(
            username='bob', email='bob@example.com', first_name='Bob',
        )
        self.moderator = User.objects.create_user(username='mona', email='mona@example.com')
        grant_public_library_moderator_access(self.moderator)
        self.library_admin = User.objects.create_user(username='root', is_superuser=True)
        PublicProfile.objects.create(user=self.contributor, public_display_name='Bob Public')
        PublicProfile.objects.create(user=self.moderator, public_display_name='Mona Reviewer')
        species, _ = CropSpecies.objects.get_or_create(
            name='Tomate', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        self.entry = PublicCrop.objects.create(
            name='Tomate', variety='Roma', crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=self.contributor,
            notes='Stake early', field_provenance=_provenance(self.contributor, self.moderator),
        )
        self.revision = PublicCropRevision.objects.create(
            public_crop=self.entry, version=1, created_by=self.contributor,
            field_provenance=_provenance(self.contributor, self.moderator),
        )
        self.topic = PublicCropDiscussionTopic.objects.create(
            public_crop=self.entry, title='Spacing?', created_by=self.contributor,
        )
        self.comment = PublicCropDiscussionComment.objects.create(
            topic=self.topic, body='45 cm works', created_by=self.contributor,
        )
        self.proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.entry, kind=PublicCropChangeProposal.KIND_EDIT,
            summary='Notes', proposed_data={'notes': 'Stake early'},
            proposed_by=self.contributor, reviewed_by=self.moderator,
            status=PublicCropChangeProposal.STATUS_APPROVED, review_note='Thanks, sourced.',
            reviewed_at=timezone.now(),
        )

    def test_deleted_contributor_leaves_contributions_without_identity(self) -> None:
        request = PublicLibraryModeratorRequest.objects.create(
            user=self.contributor, motivation='I grow tomatoes',
        )
        Notification.objects.create(
            recipient=self.library_admin,
            notification_type=Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
            message='Bob requested public library moderator access.', context={'name': 'Bob'},
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION, target_id=request.pk,
        )
        unrelated = Notification.objects.create(
            recipient=self.library_admin,
            notification_type=Notification.TYPE_PUBLIC_CROP_REMOVED, message='Other',
        )
        contributor_id = self.contributor.pk

        finalize_account_deletion(deletion=_schedule(self.contributor))

        for row in (self.entry, self.revision, self.topic, self.comment, self.proposal):
            row.refresh_from_db()
        self.assertEqual(self.entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertIsNone(self.entry.created_by_id)
        notes = self.entry.field_provenance['notes']
        self.assertEqual((notes['author_id'], notes['author_label']), (None, ''))
        self.assertEqual(
            (notes['reviewed_by_id'], notes['reviewed_by_label']),
            (self.moderator.pk, 'Mona Reviewer'),
        )
        self.assertEqual((notes['status'], notes['protected']), ('reviewed', True))
        self.assertEqual(notes['sources'][0]['url'], 'https://example.org/notes')
        self.assertIsNone(self.revision.field_provenance['notes']['author_id'])
        self.assertEqual(self.revision.field_provenance['notes']['author_label'], '')
        self.assertEqual((self.topic.created_by_id, self.comment.created_by_id), (None, None))
        self.assertEqual(self.comment.body, '45 cm works')
        self.assertEqual(
            (self.proposal.proposed_by_id, self.proposal.status, self.proposal.review_note),
            (None, PublicCropChangeProposal.STATUS_APPROVED, 'Thanks, sourced.'),
        )
        self.assertEqual(list(Notification.objects.all()), [unrelated])
        self.assert_no_reference_to(contributor_id)

        client = APIClient()
        client.force_authenticate(self.moderator)
        for url in (
            f'{API}/public-crops/moderation-queue/',
            f'{API}/public-crops/{self.entry.pk}/',
            f'{API}/public-crops/{self.entry.pk}/discussion-topics/',
            f'{API}/public-crops/{self.entry.pk}/versions/',
            f'{API}/public-crops/{self.entry.pk}/change-proposals/',
        ):
            with self.subTest(url=url):
                response = client.get(url)
                self.assertIn(response.status_code, (200, 404), response.content)
                body = response.content.decode()
                self.assertNotIn('Bob Public', body)
                self.assertNotIn('bob@example.com', body)

    def test_deleted_moderator_leaves_decisions_without_identity(self) -> None:
        moderator_id = self.moderator.pk

        finalize_account_deletion(deletion=_schedule(self.moderator))

        self.entry.refresh_from_db()
        self.proposal.refresh_from_db()
        notes = self.entry.field_provenance['notes']
        self.assertEqual((notes['reviewed_by_id'], notes['reviewed_by_label']), (None, ''))
        self.assertEqual(
            (notes['author_id'], notes['author_label']), (self.contributor.pk, 'Bob Public'),
        )
        self.assertEqual((notes['status'], notes['protected']), ('reviewed', True))
        self.assertEqual(
            (self.proposal.reviewed_by_id, self.proposal.status, self.proposal.review_note),
            (None, PublicCropChangeProposal.STATUS_APPROVED, 'Thanks, sourced.'),
        )
        self.assertEqual(self.proposal.proposed_by_id, self.contributor.pk)
        self.assert_no_reference_to(moderator_id)


class CommunityBoardTests(DanglingReferenceMixin, APITestCase):
    def test_posts_stay_without_a_name_and_votes_are_gone(self) -> None:
        user = User.objects.create_user(username='bob', email='bob@example.com')
        reader = User.objects.create_user(username='reader', email='reader@example.com')
        PublicProfile.objects.create(user=user, public_display_name='Bob Public')
        topic = create_topic(author=user, title='Crash', body='Steps', category='bug')
        create_reply(topic.pk, author=user, body='More details')
        create_reply(topic.pk, author=reader, body='Same here')
        removed = create_reply(topic.pk, author=reader, body='Spam')
        user.user_permissions.add(Permission.objects.get(codename='moderate_community'))
        delete_reply(removed.pk, user=User.objects.get(pk=user.pk))
        for voter in (user, reader):
            add_vote(topic.pk, user=voter)
        user_id = user.pk

        finalize_account_deletion(deletion=_schedule(user))

        self.assert_no_reference_to(user_id)
        client = APIClient()
        detail = client.get(f'{API}/community/topics/{topic.pk}/')
        replies = client.get(f'{API}/community/topics/{topic.pk}/replies/')
        self.assertEqual((detail.data['title'], detail.data['body']), ('Crash', 'Steps'))
        self.assertEqual(detail.data['vote_count'], 1)
        for post in (detail.data, replies.data['results'][0]):
            self.assertEqual(
                (post['created_by_label'], post['created_by_anonymous_number']), ('', None),
            )
        self.assertFalse(replies.data['results'][0]['is_topic_starter'])
        self.assertEqual(replies.data['results'][0]['body'], 'More details')
        self.assertEqual(replies.data['results'][2]['deletion_kind'], 'unknown')
        self.assertNotIn('Bob', f'{detail.content}{replies.content}')


class LegacyAnonymizedAccountTests(DanglingReferenceMixin, TestCase):
    """Accounts an earlier release anonymized but kept are deleted by the one-off cleanup."""

    def _legacy_account(self) -> tuple[User, AccountDeletionRequest]:
        # The earlier finalization kept the email-derived username.
        user = User.objects.create_user(
            username='bob.grower', email='bob.grower@example.com', first_name='Bob',
        )
        AccountTrustProfile.objects.create(
            user=user, trust_level=AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED,
        )
        PublicCrop.objects.create(
            name='Kale', status=PublicCrop.STATUS_PUBLISHED, created_by=user,
            field_provenance=_provenance(user, None),
        )
        now = timezone.now()
        User.objects.filter(pk=user.pk).update(
            email=f'deleted-user-{user.pk}@deleted.local', first_name='', is_active=False,
        )
        # The earlier detach kept decisions about the account without reference and reason.
        AccountTrustTransition.objects.create(
            subject=None, actor=None, from_level='new', to_level='contributions_disabled',
        )
        deletion = AccountDeletionRequest.objects.create(
            user=user, deletion_requested_at=now - timedelta(days=40),
            scheduled_deletion_at=now - timedelta(days=26), deleted_at=now - timedelta(days=26),
        )
        return user, deletion

    def test_cleanup_deletes_legacy_accounts_only_when_asked_and_is_idempotent(self) -> None:
        user, _deletion = self._legacy_account()
        active = User.objects.create_user(username='active', email='active@example.com')
        moderator = User.objects.create_user(username='mod', email='mod@example.com')
        kept = AccountTrustTransition.objects.create(
            subject=active, actor=moderator, from_level='new', to_level='review_required',
            reason='Unsourced values',
        )
        user_id = user.pk
        project = Project.objects.create(name='Old garden', slug='old-garden')
        ProjectMembership.objects.create(project=project, user=active, role='admin')
        accepted = ProjectInvitation.objects.create(
            project=project, email='bob.grower@example.com', token='legacy-accepted',
            status=ProjectInvitation.STATUS_ACCEPTED, accepted_by=user,
            expires_at=timezone.now(),
        )
        # The anonymization replaced the address; it is not reconstructed from the username.
        unknown_address = ProjectInvitation.objects.create(
            project=project, email='bob.grower@example.com', token='legacy-pending',
            expires_at=timezone.now() + timedelta(days=14),
        )
        legacy = ProjectRevision.objects.create(
            project=project, summary='Season copied',
            snapshot={'tasks': [{'id': 7, 'assigned_to_id': user_id}]},
        )

        nightly = StringIO()
        call_command('purge_deleted_accounts', stdout=nightly)
        self.assertIn('Finalized 0 accounts.', nightly.getvalue())
        self.assertTrue(User.objects.filter(pk=user_id).exists())

        dry_run = StringIO()
        call_command('purge_deleted_accounts', '--legacy-anonymized', '--dry-run', stdout=dry_run)
        self.assertIn(f'would delete 1 accounts. user_ids=[{user_id}]', dry_run.getvalue())
        self.assertTrue(User.objects.filter(pk=user_id).exists())

        output = StringIO()
        with self.assertLogs('accounts.services', level='INFO') as captured:
            call_command('purge_deleted_accounts', '--legacy-anonymized', stdout=output)
        self.assertIn(f'Finalized 1 accounts. user_ids=[{user_id}]', output.getvalue())
        self.assertTrue(captured.records[0].legacy_anonymized_account)
        self.assertFalse(User.objects.filter(pk=user_id).exists())
        self.assertFalse(User.objects.filter(username='bob.grower').exists())
        self.assertFalse(AccountTrustProfile.objects.filter(user_id=user_id).exists())
        self.assertEqual(list(AccountTrustTransition.objects.all()), [kept])
        provenance = PublicCrop.objects.get(name='Kale').field_provenance['notes']
        self.assertEqual((provenance['author_id'], provenance['author_label']), (None, ''))
        legacy.refresh_from_db()
        self.assertEqual(legacy.snapshot, {'tasks': [{'id': 7, 'assigned_to_id': None}]})
        self.assertFalse(ProjectInvitation.objects.filter(pk=accepted.pk).exists())
        self.assertTrue(ProjectInvitation.objects.filter(pk=unknown_address.pk).exists())
        self.assert_no_reference_to(user_id)

        again = StringIO()
        call_command('purge_deleted_accounts', '--legacy-anonymized', stdout=again)
        self.assertIn('Finalized 0 accounts.', again.getvalue())
        self.assertEqual(list(AccountTrustTransition.objects.all()), [kept])
