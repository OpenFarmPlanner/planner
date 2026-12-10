"""Tests for read-only crop-library moderation queue REST API and MCP tools (#2503)."""

from __future__ import annotations

import json
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.models import Group
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.settings import api_settings
from rest_framework.test import APIClient, APITestCase
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from accounts.models import AccountTrustProfile, PublicProfile
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import (
    PUBLIC_LIBRARY_MODERATOR_GROUP,
    grant_public_library_moderator_access,
)
from farm.agent_api.throttling import ApiTokenReadRateThrottle
from farm.models import (
    Crop,
    McpOAuthAccessToken,
    McpOAuthClient,
    McpOAuthGrant,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropStatusEvent,
)
from farm.services.public_crop_proposals import (
    approve_change_proposal,
    edit_proposal_base,
    reject_change_proposal,
)
from farm.services.public_crops import (
    ensure_public_crop_revision,
    queue_public_crop_version_restore,
    sync_crop_with_public_entry,
    update_public_crop_directly,
)
from farm.tests.api_base import User

QUEUE_URL = '/api/public-crops/moderation-queue/'
PUBLIC_CROPS_URL = '/api/public-crops/'
TOKENS_URL = '/api/api-tokens/'
MCP_URL = '/api/mcp/'


class ModerationQueueTestBase(APITestCase):
    """Shared fixtures for moderation queue REST and MCP tests."""

    def setUp(self) -> None:
        cache.clear()
        self.moderator = User.objects.create_user(
            username='mod_secret_login',
            email='moderator-private@example.com',
            first_name='ModFirst',
            last_name='ModLast',
            password='pw',
            is_active=True,
        )
        PublicProfile.objects.create(
            user=self.moderator,
            public_display_name='Clara Reviewer',
        )
        grant_public_library_moderator_access(self.moderator)

        self.normal_user = User.objects.create_user(
            username='normal_secret_login',
            email='normal-private@example.com',
            first_name='NormalFirst',
            last_name='NormalLast',
            password='pw',
            is_active=True,
        )
        PublicProfile.objects.create(
            user=self.normal_user,
            public_display_name='Anna Grower',
        )

        self.anonymous_contributor = User.objects.create_user(
            username='anon_secret_login',
            email='anon-private@example.com',
            first_name='SecretFirst',
            last_name='SecretLast',
            password='pw',
            is_active=True,
        )
        grant_established_trust(self.anonymous_contributor)

        self.project = Project.objects.create(name='Pilot Farm', slug='pilot-farm')
        ProjectMembership.objects.create(
            user=self.moderator, project=self.project, role=ProjectMembership.ROLE_ADMIN,
        )
        ProjectMembership.objects.create(
            user=self.normal_user, project=self.project, role=ProjectMembership.ROLE_MEMBER,
        )

        self.tomato_species = CropSpecies.objects.create(name='Tomato')
        self.spinach_species = CropSpecies.objects.create(name='Spinach')

        self.tomato_entry = PublicCrop.objects.create(
            name='Tomate',
            variety='Harzfeuer',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.tomato_species,
            created_by=self.moderator,
            growth_duration_days=75,
            harvest_duration_days=45,
            notes='Initial notes',
        )
        ensure_public_crop_revision(self.tomato_entry)

        self.spinach_entry = PublicCrop.objects.create(
            name='Spinat',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.spinach_species,
            created_by=self.moderator,
            growth_duration_days=45,
            harvest_duration_days=20,
            notes='Spinach notes',
        )
        ensure_public_crop_revision(self.spinach_entry)

    def _session_client(self, user: User) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def _token_client(
        self,
        *,
        user: User | None = None,
        scope: str = ProjectApiToken.SCOPE_READ,
        library_moderation_read: bool = False,
        library_direct_edit: bool = False,
    ) -> tuple[APIClient, ProjectApiToken, str]:
        token, raw = ProjectApiToken.create_token(
            user=user or self.moderator,
            project=self.project,
            name='Moderation review',
            scope=scope,
            library_moderation_read=library_moderation_read,
            library_direct_edit=library_direct_edit,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client, token, raw

    def _create_edit_proposal(
        self,
        *,
        entry: PublicCrop | None = None,
        proposed_by: User | None = None,
        data: dict | None = None,
        summary: str = 'Direct edit awaiting moderation (1 field(s) changed)',
    ) -> PublicCropChangeProposal:
        target = entry or self.tomato_entry
        target.refresh_from_db()
        payload = data or {'notes': 'Updated notes'}
        return PublicCropChangeProposal.objects.create(
            public_crop=target,
            kind=PublicCropChangeProposal.KIND_EDIT,
            summary=summary,
            proposed_data=payload,
            proposed_by=proposed_by or self.normal_user,
            origin_api=True,
            **edit_proposal_base(target, payload),
        )

    def _create_new_publish_proposal(
        self,
        *,
        species: CropSpecies | None = None,
        variety: str = 'San Marzano',
        proposed_by: User | None = None,
        extra_fields: dict | None = None,
    ) -> PublicCropChangeProposal:
        draft = PublicCrop.objects.create(
            name='Tomate' if (species or self.tomato_species) == self.tomato_species else 'Spinat',
            variety=variety,
            status=PublicCrop.STATUS_DRAFT,
            crop_species=species or self.tomato_species,
            created_by=proposed_by or self.normal_user,
            growth_duration_days=80,
            harvest_duration_days=30,
            **(extra_fields or {}),
        )
        return PublicCropChangeProposal.objects.create(
            public_crop=draft,
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            summary=f'New publish awaiting moderation: {draft.name} ({draft.variety})',
            proposed_data={'_source_crop_id': 999999, '_publish_as_general': False},
            proposed_by=proposed_by or self.normal_user,
        )


class ModerationTokenOptInCreationTests(ModerationQueueTestBase):
    """Only public-library moderators may opt a ProjectApiToken into moderation queue reads."""

    def test_moderator_can_create_read_token_with_moderation_opt_in(self) -> None:
        client = self._session_client(self.moderator)
        response = client.post(
            TOKENS_URL,
            {
                'name': 'Triage reader',
                'project': self.project.id,
                'scope': ProjectApiToken.SCOPE_READ,
                'library_moderation_read': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['library_moderation_read'])
        self.assertFalse(response.data['library_direct_edit'])
        token = ProjectApiToken.objects.get(pk=response.data['id'])
        self.assertTrue(token.reads_library_moderation())

    def test_default_token_has_library_moderation_read_false(self) -> None:
        client = self._session_client(self.moderator)
        response = client.post(
            TOKENS_URL,
            {'name': 'Ordinary token', 'project': self.project.id, 'scope': 'read'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(response.data['library_moderation_read'])

    def test_non_moderator_cannot_enable_library_moderation_read(self) -> None:
        client = self._session_client(self.normal_user)
        response = client.post(
            TOKENS_URL,
            {
                'name': 'Unauthorized opt-in',
                'project': self.project.id,
                'scope': 'read',
                'library_moderation_read': True,
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('library_moderation_read', response.data)
        self.assertFalse(ProjectApiToken.objects.exists())


class ModerationQueueAccessControlTests(ModerationQueueTestBase):
    """Strict read-only, moderator-only access control across sessions and tokens."""

    def setUp(self) -> None:
        super().setUp()
        self.proposal = self._create_edit_proposal()

    def test_anonymous_and_normal_user_get_denied(self) -> None:
        anon = APIClient()
        self.assertIn(
            anon.get(QUEUE_URL).status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )
        self.assertIn(
            anon.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

        normal = self._session_client(self.normal_user)
        self.assertEqual(normal.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            normal.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_ordinary_token_and_direct_edit_only_token_get_403(self) -> None:
        ordinary, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_WRITE, library_moderation_read=False,
        )
        self.assertEqual(ordinary.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            ordinary.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        self.moderator.is_superuser = True
        self.moderator.save(update_fields=['is_superuser'])
        direct_only, _, _ = self._token_client(
            user=self.moderator,
            scope=ProjectApiToken.SCOPE_WRITE,
            library_direct_edit=True,
            library_moderation_read=False,
        )
        self.assertEqual(direct_only.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            direct_only.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_moderator_session_and_opted_in_read_token_succeed_read_only(self) -> None:
        session = self._session_client(self.moderator)
        self.assertEqual(session.get(QUEUE_URL).status_code, status.HTTP_200_OK)
        self.assertEqual(
            session.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_200_OK,
        )

        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_200_OK)
        self.assertEqual(
            token_client.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_200_OK,
        )

    def test_all_write_methods_and_decision_endpoints_are_rejected(self) -> None:
        token_client, _, _ = self._token_client(
            user=self.moderator,
            scope=ProjectApiToken.SCOPE_DELETE,
            library_moderation_read=True,
        )
        session = self._session_client(self.moderator)

        for url in (QUEUE_URL, f'{QUEUE_URL}{self.proposal.pk}/'):
            for method in ('post', 'put', 'patch', 'delete'):
                with self.subTest(client='token', method=method, url=url):
                    res = getattr(token_client, method)(url, {}, format='json')
                    self.assertIn(
                        res.status_code,
                        (status.HTTP_403_FORBIDDEN, status.HTTP_405_METHOD_NOT_ALLOWED),
                    )
                with self.subTest(client='session', method=method, url=url):
                    res = getattr(session, method)(url, {}, format='json')
                    self.assertEqual(res.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

        # Existing web UI approve/reject endpoints stay unreachable for API tokens.
        approve_url = (
            f'{PUBLIC_CROPS_URL}{self.tomato_entry.pk}/change-proposals/{self.proposal.pk}/approve/'
        )
        reject_url = (
            f'{PUBLIC_CROPS_URL}{self.tomato_entry.pk}/change-proposals/{self.proposal.pk}/reject/'
        )
        self.assertEqual(
            token_client.post(approve_url, {}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            token_client.post(reject_url, {}, format='json').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.proposal.refresh_from_db()
        self.assertEqual(self.proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_revoking_moderator_role_immediately_denies_opted_in_token(self) -> None:
        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_200_OK)

        group = Group.objects.get(name=PUBLIC_LIBRARY_MODERATOR_GROUP)
        self.moderator.groups.remove(group)

        self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            token_client.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
            status.HTTP_403_FORBIDDEN,
        )


class ModerationQueueFiltersAndPaginationTests(ModerationQueueTestBase):
    """Filter coverage (status, kind, crop_species, contributor, age) and pagination."""

    def setUp(self) -> None:
        super().setUp()
        self.client_mod, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )

        # 1. Pending direct edit on tomato (by Anna Grower, 10 days old)
        self.p_edit = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.normal_user,
            data={'notes': 'Fresh notes'},
        )
        PublicCropChangeProposal.objects.filter(pk=self.p_edit.pk).update(
            created_at=timezone.now() - timedelta(days=10),
        )

        # 2. Pending new publish on spinach (by anonymous contributor, 2 days old)
        self.p_new = self._create_new_publish_proposal(
            species=self.spinach_species,
            variety='Matador',
            proposed_by=self.anonymous_contributor,
            extra_fields={'notes': 'Great winter spinach'},
        )
        PublicCropChangeProposal.objects.filter(pk=self.p_new.pk).update(
            created_at=timezone.now() - timedelta(days=2),
        )

        # 3. Pending sync push on spinach (created through real sync_crop_with_public_entry)
        linked_crop = Crop.objects.create(
            project=self.project,
            name='Spinat',
            variety='',
            crop_species=self.spinach_species,
            source_public_crop=self.spinach_entry,
            source_public_version=self.spinach_entry.version,
            growth_duration_days=45,
            harvest_duration_days=20,
            notes='Synced notes from pilot farm',
        )
        sync_crop_with_public_entry(
            crop=linked_crop,
            public_crop=self.spinach_entry,
            user=self.normal_user,
            pull_fields=[],
            push_fields=['notes'],
            base_version=self.spinach_entry.version,
            require_moderation=True,
            origin_api=True,
        )
        self.p_sync = PublicCropChangeProposal.objects.get(
            public_crop=self.spinach_entry,
            summary__startswith='Update awaiting moderation:',
        )

        # 4. Pending version restore on tomato
        update_public_crop_directly(
            public_crop=self.tomato_entry, user=self.moderator, data={'notes': 'Version 2 notes'},
        )
        self.tomato_entry.refresh_from_db()
        self.p_restore = queue_public_crop_version_restore(
            public_crop=self.tomato_entry,
            user=self.normal_user,
            version=1,
            base_version=self.tomato_entry.version,
            origin_api=False,
            origin_declared_agent=False,
        )
        assert isinstance(self.p_restore, PublicCropChangeProposal)

        # 5. Decided (rejected) proposal on tomato
        self.p_rejected = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.normal_user,
            data={'notes': 'Rejected text'},
        )
        reject_change_proposal(
            public_crop=self.tomato_entry,
            proposal_id=self.p_rejected.pk,
            user=self.moderator,
            review_note='Not verifiable.',
        )

        # 6. Decided (approved) proposal on spinach
        self.p_approved = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.normal_user,
            data={'notes': 'Approved spinach note'},
        )
        self.p_approved.refresh_from_db()
        approve_change_proposal(
            public_crop=self.spinach_entry,
            proposal_id=self.p_approved.pk,
            user=self.moderator,
            review_note='Looks good.',
            expected_version=self.spinach_entry.version,
            expected_proposal_updated_at=self.p_approved.updated_at.isoformat(),
        )

    def _ids(self, params: dict | None = None) -> list[int]:
        res = self.client_mod.get(QUEUE_URL, params or {})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        return [row['id'] for row in res.data['results']]

    def test_status_filters(self) -> None:
        self.assertEqual(
            set(self._ids()),
            {self.p_edit.pk, self.p_new.pk, self.p_sync.pk, self.p_restore.pk},
        )
        self.assertEqual(
            set(self._ids({'status': 'decided'})),
            {self.p_rejected.pk, self.p_approved.pk},
        )
        self.assertEqual(self._ids({'status': 'rejected'}), [self.p_rejected.pk])
        self.assertEqual(self._ids({'status': 'approved'}), [self.p_approved.pk])
        self.assertEqual(len(self._ids({'status': 'all'})), 6)

    def test_kind_filters(self) -> None:
        self.assertEqual(self._ids({'kind': 'edit'}), [self.p_edit.pk])
        self.assertEqual(self._ids({'kind': 'new_publish'}), [self.p_new.pk])
        self.assertEqual(self._ids({'kind': 'sync_push'}), [self.p_sync.pk])
        self.assertEqual(self._ids({'kind': 'restore'}), [self.p_restore.pk])

    def test_crop_species_filter(self) -> None:
        self.assertEqual(
            set(self._ids({'crop_species': self.tomato_species.pk})),
            {self.p_edit.pk, self.p_restore.pk},
        )
        self.assertEqual(
            set(self._ids({'crop_species': self.spinach_species.pk})),
            {self.p_new.pk, self.p_sync.pk},
        )

    def test_contributor_filter_matches_display_name_and_never_email_or_username(self) -> None:
        self.assertEqual(
            set(self._ids({'contributor': 'anna'})),
            {self.p_edit.pk, self.p_sync.pk, self.p_restore.pk},
        )
        # Never leaks or probes private email or username.
        self.assertEqual(self._ids({'contributor': 'normal-private@example.com'}), [])
        self.assertEqual(self._ids({'contributor': 'normal_secret_login'}), [])
        self.assertEqual(self._ids({'contributor': 'anon-private@example.com'}), [])

    def test_age_filters(self) -> None:
        self.assertEqual(self._ids({'min_age_days': 5}), [self.p_edit.pk])
        self.assertEqual(set(self._ids({'min_age_days': 1, 'max_age_days': 5})), {self.p_new.pk})
        self.assertEqual(
            set(self._ids({'max_age_days': 1})),
            {self.p_sync.pk, self.p_restore.pk},
        )

    def test_pagination_and_invalid_params(self) -> None:
        page1 = self.client_mod.get(QUEUE_URL, {'page': 1, 'page_size': 2})
        page2 = self.client_mod.get(QUEUE_URL, {'page': 2, 'page_size': 2})
        self.assertEqual(page1.status_code, status.HTTP_200_OK)
        self.assertEqual(page1.data['count'], 4)
        self.assertEqual(len(page1.data['results']), 2)
        self.assertIsNotNone(page1.data['next'])
        self.assertEqual(len(page2.data['results']), 2)
        self.assertIsNone(page2.data['next'])

        for bad_params in (
            {'status': 'bogus'},
            {'kind': 'bogus'},
            {'crop_species': 'abc'},
            {'min_age_days': -1},
            {'min_age_days': 5, 'max_age_days': 2},
        ):
            with self.subTest(params=bad_params):
                res = self.client_mod.get(QUEUE_URL, bad_params)
                self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)


class ModerationQueueDetailPrivacyAndActionsTests(ModerationQueueTestBase):
    """Verify UI diff parity, available_actions, decision history, comments, and strict privacy."""

    def test_detail_matches_moderation_ui_review_and_available_actions(self) -> None:
        session = self._session_client(self.moderator)
        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )

        # Two-group edit where one group later conflicts -> approve_fields + reject only.
        conflict_prop = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.normal_user,
            data={'notes': 'Proposed notes', 'growth_duration_days': 90},
        )
        update_public_crop_directly(
            public_crop=self.tomato_entry,
            user=self.moderator,
            data={'notes': 'Concurrent live edit'},
        )

        ui_review = session.get(
            f'{PUBLIC_CROPS_URL}{self.tomato_entry.pk}/change-proposals/{conflict_prop.pk}/review/',
        )
        self.assertEqual(ui_review.status_code, status.HTTP_200_OK)

        detail = token_client.get(f'{QUEUE_URL}{conflict_prop.pk}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.data['review'], ui_review.data)
        self.assertEqual(detail.data['available_actions'], ['approve_fields', 'reject'])
        self.assertIsNone(detail.data['curation_status'])
        self.assertEqual(detail.data['field_provenance'], {})
        self.assertEqual(detail.data['merge_candidates'], [])

        # List item's available_actions agrees with detail.
        listed = token_client.get(QUEUE_URL)
        list_row = next(row for row in listed.data['results'] if row['id'] == conflict_prop.pk)
        self.assertEqual(list_row['available_actions'], ['approve_fields', 'reject'])

        # Single-group clean edit -> approve + reject (no approve_fields).
        single_prop = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.normal_user,
            data={'notes': 'One clean change'},
        )
        single_detail = token_client.get(f'{QUEUE_URL}{single_prop.pk}/')
        self.assertEqual(single_detail.data['available_actions'], ['approve', 'reject'])

        # Two-group clean edit -> approve + approve_fields + reject.
        two_group_prop = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.normal_user,
            data={'notes': 'Two clean changes', 'growth_duration_days': 55},
        )
        two_detail = token_client.get(f'{QUEUE_URL}{two_group_prop.pk}/')
        self.assertEqual(
            two_detail.data['available_actions'],
            ['approve', 'approve_fields', 'reject'],
        )

        # Partially approve it and verify decision history, moderator comments, and empty actions.
        two_group_prop.refresh_from_db()
        approve_change_proposal(
            public_crop=self.spinach_entry,
            proposal_id=two_group_prop.pk,
            user=self.moderator,
            review_note='Accepted growth duration.',
            expected_version=self.spinach_entry.version,
            expected_proposal_updated_at=two_group_prop.updated_at.isoformat(),
            group_decisions=[
                {'group': 'notes', 'decision': 'reject', 'note': 'Too brief.'},
                {'group': 'growth_duration_days', 'decision': 'accept', 'note': 'Confirmed.'},
            ],
        )
        PublicCropStatusEvent.objects.create(
            public_crop=self.spinach_entry,
            from_status=PublicCrop.STATUS_DRAFT,
            to_status=PublicCrop.STATUS_PUBLISHED,
            reason='published',
            note='Initial publish',
            created_by=self.moderator,
        )

        decided_detail = token_client.get(f'{QUEUE_URL}{two_group_prop.pk}/')
        self.assertEqual(
            decided_detail.data['status'],
            PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
        )
        self.assertEqual(decided_detail.data['available_actions'], [])
        self.assertEqual(len(decided_detail.data['moderator_comments']), 3)
        self.assertEqual(
            [c['comment'] for c in decided_detail.data['moderator_comments']],
            ['Accepted growth duration.', 'Too brief.', 'Confirmed.'],
        )
        event_types = {e['event_type'] for e in decided_detail.data['decision_history']}
        self.assertEqual(event_types, {'proposal_decision', 'status_change'})

    def test_new_publish_strips_internal_keys_and_reports_duplicate_identity(self) -> None:
        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        dup_proposal = self._create_new_publish_proposal(
            species=self.tomato_species,
            variety='Harzfeuer',
            proposed_by=self.normal_user,
        )

        detail = token_client.get(f'{QUEUE_URL}{dup_proposal.pk}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertNotIn('_source_crop_id', detail.data['proposed_data'])
        self.assertEqual(detail.data['available_actions'], ['reject'])
        self.assertEqual(
            [item['id'] for item in detail.data['possible_duplicates']],
            [self.tomato_entry.pk],
        )

    def test_zero_email_or_private_account_data_in_any_response(self) -> None:
        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        p_named = self._create_edit_proposal(
            entry=self.tomato_entry, proposed_by=self.normal_user, data={'notes': 'Named note'},
        )
        p_anon = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.anonymous_contributor,
            data={'notes': 'Anon note'},
        )
        reject_change_proposal(
            public_crop=self.tomato_entry,
            proposal_id=p_named.pk,
            user=self.moderator,
            review_note='Checked.',
        )

        list_res = token_client.get(QUEUE_URL, {'status': 'all'})
        detail_named = token_client.get(f'{QUEUE_URL}{p_named.pk}/')
        detail_anon = token_client.get(f'{QUEUE_URL}{p_anon.pk}/')

        forbidden_strings = [
            'moderator-private@example.com',
            'mod_secret_login',
            'ModFirst',
            'ModLast',
            'normal-private@example.com',
            'normal_secret_login',
            'NormalFirst',
            'NormalLast',
            'anon-private@example.com',
            'anon_secret_login',
            'SecretFirst',
            'SecretLast',
        ]
        for label, payload in (
            ('list', list_res.data),
            ('detail_named', detail_named.data),
            ('detail_anon', detail_anon.data),
        ):
            serialized = json.dumps(payload, ensure_ascii=False)
            for secret in forbidden_strings:
                self.assertNotIn(secret, serialized, f'Leaked {secret!r} in {label}')

        self.assertEqual(
            detail_named.data['contributor'],
            {'display_name': 'Anna Grower', 'trust_level': AccountTrustProfile.TRUST_NEW},
        )
        self.assertEqual(
            detail_anon.data['contributor'],
            {'display_name': None, 'trust_level': AccountTrustProfile.TRUST_ESTABLISHED},
        )
        self.assertEqual(detail_named.data['reviewer'], {'display_name': 'Clara Reviewer'})


class ModerationQueueThrottleAndAuditTests(ModerationQueueTestBase):
    """Normal read throttles and privileged token audit logging."""

    def setUp(self) -> None:
        super().setUp()
        self.proposal = self._create_edit_proposal()

    def test_token_reads_emit_audit_log_without_leaking_secret_or_email(self) -> None:
        token_client, token, raw_token = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )

        with self.assertLogs('farm.crops.views.moderation_queue', level='INFO') as captured:
            list_res = token_client.get(QUEUE_URL)
            detail_res = token_client.get(f'{QUEUE_URL}{self.proposal.pk}/')

        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(detail_res.status_code, status.HTTP_200_OK)
        joined = '\n'.join(captured.output)
        self.assertIn(f'token_id={token.pk}', joined)
        self.assertIn(f'token_prefix={token.token_prefix}', joined)
        self.assertIn('action=list', joined)
        self.assertIn(f'proposal_id={self.proposal.pk}', joined)
        self.assertNotIn(raw_token, joined)
        self.assertNotIn(self.moderator.email, joined)

    def test_read_throttle_applies_to_moderation_queue_token_reads(self) -> None:
        token_client, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        rates = {**api_settings.DEFAULT_THROTTLE_RATES, 'api_token_read': '2/hour'}
        with (
            override_settings(REST_FRAMEWORK={
                **api_settings.user_settings,
                'DEFAULT_THROTTLE_CLASSES': ['farm.agent_api.throttling.ApiTokenReadRateThrottle'],
                'DEFAULT_THROTTLE_RATES': rates,
            }),
            patch.object(APIView, 'throttle_classes', [ApiTokenReadRateThrottle]),
            patch.object(SimpleRateThrottle, 'THROTTLE_RATES', rates),
        ):
            self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_200_OK)
            self.assertEqual(
                token_client.get(f'{QUEUE_URL}{self.proposal.pk}/').status_code,
                status.HTTP_200_OK,
            )
            throttled = token_client.get(QUEUE_URL)
            self.assertEqual(throttled.status_code, status.HTTP_429_TOO_MANY_REQUESTS)


class ModerationQueueMcpParityTests(ModerationQueueTestBase):
    """MCP tools/list and tools/call parity and permission enforcement (#952, #2503)."""

    def setUp(self) -> None:
        super().setUp()
        self.proposal = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.normal_user,
            data={'notes': 'MCP check notes'},
        )

    def _rpc(self, client: APIClient, method: str, params: dict | None = None):
        payload: dict = {'jsonrpc': '2.0', 'id': 1, 'method': method}
        if params is not None:
            payload['params'] = params
        return client.post(MCP_URL, payload, format='json')

    def _oauth_client(self, user: User) -> APIClient:
        oauth_app = McpOAuthClient.objects.create(
            client_id=McpOAuthClient.generate_client_id(),
            client_name='MCP OAuth Client',
            redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
        )
        grant = McpOAuthGrant.objects.create(
            client=oauth_app,
            user=user,
            project=self.project,
            scope=ProjectApiToken.SCOPE_WRITE,
            resource='http://testserver/api/mcp',
        )
        _token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def test_mcp_tools_visibility_and_exact_data_parity(self) -> None:
        ordinary, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=False,
        )
        oauth = self._oauth_client(self.moderator)
        opted_in, _, _ = self._token_client(
            user=self.moderator, scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )

        # Ordinary PAT and OAuth token never see or call the moderation tools.
        for unauthorized in (ordinary, oauth):
            listed = self._rpc(unauthorized, 'tools/list')
            names = {tool['name'] for tool in listed.data['result']['tools']}
            self.assertNotIn('list_moderation_queue', names)
            self.assertNotIn('get_moderation_queue_item', names)

            denied_list = self._rpc(
                unauthorized,
                'tools/call',
                {'name': 'list_moderation_queue', 'arguments': {}},
            )
            self.assertTrue(denied_list.data['result']['isError'])
            self.assertEqual(denied_list.data['result']['structuredContent']['status'], 403)

            denied_detail = self._rpc(
                unauthorized,
                'tools/call',
                {'name': 'get_moderation_queue_item', 'arguments': {'id': self.proposal.pk}},
            )
            self.assertTrue(denied_detail.data['result']['isError'])
            self.assertEqual(denied_detail.data['result']['structuredContent']['status'], 403)

        # Opted-in moderator PAT sees both read-only tools and receives exact REST parity.
        listed_mod = self._rpc(opted_in, 'tools/list')
        tools_by_name = {tool['name']: tool for tool in listed_mod.data['result']['tools']}
        self.assertIn('list_moderation_queue', tools_by_name)
        self.assertIn('get_moderation_queue_item', tools_by_name)
        self.assertTrue(tools_by_name['list_moderation_queue']['annotations']['readOnlyHint'])
        self.assertTrue(tools_by_name['get_moderation_queue_item']['annotations']['readOnlyHint'])

        rest_list = opted_in.get(QUEUE_URL, {'crop_species': self.tomato_species.pk})
        rest_detail = opted_in.get(f'{QUEUE_URL}{self.proposal.pk}/')

        with self.assertLogs('farm.crops.views.moderation_queue', level='INFO'):
            mcp_list = self._rpc(
                opted_in,
                'tools/call',
                {
                    'name': 'list_moderation_queue',
                    'arguments': {'crop_species': self.tomato_species.pk},
                },
            )
            mcp_detail = self._rpc(
                opted_in,
                'tools/call',
                {'name': 'get_moderation_queue_item', 'arguments': {'id': self.proposal.pk}},
            )

        self.assertFalse(mcp_list.data['result']['isError'])
        self.assertEqual(
            mcp_list.data['result']['structuredContent']['results'],
            rest_list.data['results'],
        )
        self.assertFalse(mcp_detail.data['result']['isError'])
        self.assertEqual(
            mcp_detail.data['result']['structuredContent'],
            rest_detail.data,
        )

        # Losing moderator privileges immediately removes MCP visibility and blocks calls.
        group = Group.objects.get(name=PUBLIC_LIBRARY_MODERATOR_GROUP)
        self.moderator.groups.remove(group)

        after_list = self._rpc(opted_in, 'tools/list')
        after_names = {tool['name'] for tool in after_list.data['result']['tools']}
        self.assertNotIn('list_moderation_queue', after_names)
        self.assertNotIn('get_moderation_queue_item', after_names)

        after_call = self._rpc(
            opted_in,
            'tools/call',
            {'name': 'list_moderation_queue', 'arguments': {}},
        )
        self.assertTrue(after_call.data['result']['isError'])
        self.assertEqual(after_call.data['result']['structuredContent']['status'], 403)
