"""Tests for read-only crop-library moderation queue REST API and MCP tools (#2503, #2750)."""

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
from farm.mcp.registry import MCP_TOOL_SPECS
from farm.models import (
    Crop,
    McpOAuthAccessToken,
    McpOAuthGrant,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropStatusEvent,
)
from farm.services.moderation_queue_privacy import minimal_review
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
from farm.tests.mcp_helpers import create_mcp_client, create_mcp_grant

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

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
        session = self._session_client(self.moderator)

        def session_ids(contributor: str) -> set[int]:
            res = session.get(QUEUE_URL, {'contributor': contributor})
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
            return {row['id'] for row in res.data['results']}

        self.assertEqual(
            session_ids('anna'),
            {self.p_edit.pk, self.p_sync.pk, self.p_restore.pk},
        )
        # Never leaks or probes private email or username.
        self.assertEqual(session_ids('normal-private@example.com'), set())
        self.assertEqual(session_ids('normal_secret_login'), set())
        self.assertEqual(session_ids('anon-private@example.com'), set())

    def test_tokens_cannot_look_contributors_up_by_name(self) -> None:
        """The name filter is session-only: tokens pass results to an AI provider (#2750)."""
        res = self.client_mod.get(QUEUE_URL, {'contributor': 'anna'})

        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.data['code'], 'invalid_query_parameter')
        self.assertNotIn('Anna', json.dumps(res.data))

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
            data={'notes': 'Proposed notes', 'growth_duration_pre_cultivation_days': 90},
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
        session_detail = session.get(f'{QUEUE_URL}{conflict_prop.pk}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        # The browser gets the moderation UI's review; a token the same without people.
        self.assertEqual(session_detail.data['review'], ui_review.data)
        self.assertEqual(detail.data['review'], minimal_review(ui_review.data, []))
        self.assertEqual(detail.data['available_actions'], ['approve_fields', 'reject'])
        self.assertIsNone(detail.data['curation_status'])
        self.assertEqual(detail.data['field_provenance'], {})
        self.assertEqual(detail.data['merge_candidates'], [])

        # List item's available_actions agrees with detail.
        listed = token_client.get(QUEUE_URL)
        list_row = next(row for row in listed.data['results'] if row['id'] == conflict_prop.pk)
        self.assertEqual(list_row['available_actions'], ['approve_fields', 'reject'])

        # A single conflicting group can still be taken over field by field (#2936).
        lone_conflict = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.normal_user,
            data={'growth_duration_pre_cultivation_days': 48},
        )
        update_public_crop_directly(
            public_crop=self.spinach_entry,
            user=self.moderator,
            data={'growth_duration_pre_cultivation_days': 49},
        )
        lone_detail = session.get(f'{QUEUE_URL}{lone_conflict.pk}/')
        lone_row = next(
            row for row in session.get(QUEUE_URL).data['results'] if row['id'] == lone_conflict.pk
        )
        self.assertEqual(lone_detail.data['available_actions'], ['approve_fields', 'reject'])
        self.assertEqual(lone_row['available_actions'], ['approve_fields', 'reject'])
        # A changed status leaves only rejecting.
        PublicCrop.objects.filter(pk=self.spinach_entry.pk).update(
            status=PublicCrop.STATUS_WITHDRAWN,
        )
        withdrawn_detail = session.get(f'{QUEUE_URL}{lone_conflict.pk}/')
        withdrawn_row = next(
            row for row in session.get(QUEUE_URL).data['results'] if row['id'] == lone_conflict.pk
        )
        self.assertEqual(withdrawn_detail.data['available_actions'], ['reject'])
        self.assertEqual(withdrawn_row['available_actions'], ['reject'])
        PublicCrop.objects.filter(pk=self.spinach_entry.pk).update(
            status=PublicCrop.STATUS_PUBLISHED,
        )
        lone_conflict.delete()
        self.spinach_entry.refresh_from_db()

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
            data={'notes': 'Two clean changes', 'growth_duration_pre_cultivation_days': 55},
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
                {'group': GROWTH_FIELD, 'decision': 'accept', 'note': 'Confirmed.'},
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
        session_decided = session.get(f'{QUEUE_URL}{two_group_prop.pk}/')
        self.assertEqual(
            decided_detail.data['status'],
            PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
        )
        self.assertEqual(decided_detail.data['available_actions'], [])
        self.assertEqual(
            [c['comment'] for c in session_decided.data['moderator_comments']],
            ['Accepted growth duration.', 'Too brief.', 'Confirmed.'],
        )
        # A token learns only that the notes exist (#2750).
        self.assertNotIn('moderator_comments', decided_detail.data)
        self.assertTrue(decided_detail.data['has_review_note'])
        self.assertEqual(
            [
                (item['group'], item['decision'], item['has_note'])
                for item in decided_detail.data['group_decisions']
            ],
            [('notes', 'reject', True), ('growth_duration_pre_cultivation_days', 'accept', True)],
        )
        for detail_data in (decided_detail.data, session_decided.data):
            event_types = {e['event_type'] for e in detail_data['decision_history']}
            self.assertEqual(event_types, {'proposal_decision', 'status_change'})
        status_change = next(
            event for event in decided_detail.data['decision_history']
            if event['event_type'] == 'status_change'
        )
        self.assertEqual(status_change['reason'], 'published')
        self.assertTrue(status_change['has_note'])
        self.assertNotIn('actor', status_change)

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

        # Tokens see a label and explicit UI language only (#2750, #3163);
        # the browser keeps the public name and trust level.
        self.assertEqual(
            detail_named.data['contributor'], {'label': 'contributor_1', 'language': None},
        )
        self.assertNotIn('reviewer', detail_named.data)
        session = self._session_client(self.moderator)
        session_named = session.get(f'{QUEUE_URL}{p_named.pk}/')
        session_anon = session.get(f'{QUEUE_URL}{p_anon.pk}/')
        self.assertEqual(
            session_named.data['contributor'],
            {'display_name': 'Anna Grower', 'trust_level': AccountTrustProfile.TRUST_NEW},
        )
        self.assertEqual(
            session_anon.data['contributor'],
            {'display_name': None, 'trust_level': AccountTrustProfile.TRUST_ESTABLISHED},
        )
        self.assertEqual(session_named.data['reviewer'], {'display_name': 'Clara Reviewer'})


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
        grant = create_mcp_grant(
            user=user,
            projects={self.project: ProjectApiToken.SCOPE_WRITE},
            client=create_mcp_client('MCP OAuth Client'),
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


def _json_keys(value: object) -> set[str]:
    """Every key of every object nested in ``value``."""
    if isinstance(value, dict):
        keys = set(value)
        for item in value.values():
            keys |= _json_keys(item)
        return keys
    if isinstance(value, list):
        return set().union(*(_json_keys(item) for item in value)) if value else set()
    return set()


class ModerationQueuePersonalDataTests(ModerationQueueTestBase):
    """Tokens and MCP connections get no personal data of contributors or moderators (#2750)."""

    REASON = 'REASON-MARKER Ada explains her change'
    CONTRIBUTOR_NOTE = 'CONTRIBUTOR-NOTE-MARKER about the name'
    REVIEW_NOTE = 'REVIEW-NOTE-MARKER for Ada'
    GROUP_NOTE = 'GROUP-NOTE-MARKER too brief'
    STATUS_NOTE = 'STATUS-NOTE-MARKER published by Rita'
    FORBIDDEN_KEYS = frozenset({
        'trust_level', 'display_name', 'reviewer', 'actor', 'author', 'author_label',
        'author_id', 'reviewed_by_label', 'reviewed_by_id', 'review_note', 'comment',
        'contributor_note', 'moderator_comments', 'email', 'username', 'user_id',
        'proposed_by', 'reviewed_by', 'created_by',
    })

    def setUp(self) -> None:
        super().setUp()
        self.contributor_a = self._person(4_242_001, 'ada', 'Ada', 'Lovelacesecret', 'Ada Gardener')
        grant_established_trust(self.contributor_a)
        self.contributor_b = self._person(4_242_002, 'bert', 'Bert', 'Bauersecret', 'Bert Grower')
        self.reviewer = self._person(4_242_003, 'rita', 'Rita', 'Richtersecret', 'Rita Moderatorin')
        grant_public_library_moderator_access(self.reviewer)
        people = (self.contributor_a, self.contributor_b, self.reviewer, self.moderator)
        self.forbidden_strings = [
            *(str(user.pk) for user in people[:3]),
            *(value for user in people for value in (
                user.username, user.email, user.first_name, user.last_name,
                user.public_profile.public_display_name,
            )),
            AccountTrustProfile.TRUST_ESTABLISHED,
            self.REASON, self.CONTRIBUTOR_NOTE, self.REVIEW_NOTE, self.GROUP_NOTE,
            self.STATUS_NOTE,
        ]

        self.p_edit_a = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.contributor_a,
            data={'notes': 'Catalogue notes'},
            summary=f'Update awaiting moderation: Tomate (Harzfeuer) — {self.REASON}',
        )
        PublicCropChangeProposal.objects.filter(pk=self.p_edit_a.pk).update(
            consolidation_events=[{
                'at': timezone.now().isoformat(), 'revision': 1, 'action': 'created',
                'origin_api': True, 'origin_declared_agent': False,
                'changed_fields': ['notes'], 'actor_label': 'Ada Gardener',
            }],
            proposed_provenance={'notes': {
                'sources': [{'url': 'https://example.org/seed', 'title': 'Catalogue'}],
                'scope': 'general', 'author_label': 'Ada Gardener',
            }},
        )
        self.p_edit_a2 = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.contributor_a,
            data={'growth_duration_pre_cultivation_days': 77},
        )
        self.p_edit_b = self._create_edit_proposal(
            entry=self.tomato_entry,
            proposed_by=self.contributor_b,
            data={'harvest_duration_days': 50},
        )
        self.p_new_a = self._create_new_publish_proposal(
            variety='Ochsenherz', proposed_by=self.contributor_a,
        )
        self.p_new_a.proposed_data = {
            **self.p_new_a.proposed_data, '_contributor_note': self.CONTRIBUTOR_NOTE,
        }
        self.p_new_a.save(update_fields=['proposed_data'])

        self.p_decided = self._create_edit_proposal(
            entry=self.spinach_entry,
            proposed_by=self.contributor_b,
            data={'notes': 'Field notes', 'growth_duration_pre_cultivation_days': 50},
        )
        self.p_decided.refresh_from_db()
        approve_change_proposal(
            public_crop=self.spinach_entry,
            proposal_id=self.p_decided.pk,
            user=self.reviewer,
            review_note=self.REVIEW_NOTE,
            expected_version=self.spinach_entry.version,
            expected_proposal_updated_at=self.p_decided.updated_at.isoformat(),
            group_decisions=[
                {'group': 'notes', 'decision': 'reject', 'note': self.GROUP_NOTE},
                {'group': 'growth_duration_pre_cultivation_days', 'decision': 'accept', 'note': ''},
            ],
        )
        for entry in (self.tomato_entry, self.spinach_entry):
            PublicCropStatusEvent.objects.create(
                public_crop=entry,
                from_status=PublicCrop.STATUS_DRAFT,
                to_status=PublicCrop.STATUS_PUBLISHED,
                reason='published',
                note=self.STATUS_NOTE,
                created_by=self.reviewer,
            )
        provenance = {
            'status': 'reviewed', 'protected': False, 'sources': [], 'scope': 'general',
            'author_label': 'Ada Gardener', 'author_id': self.contributor_a.pk,
            'reviewed_by_label': 'Rita Moderatorin', 'reviewed_by_id': self.reviewer.pk,
            'reviewed_at': timezone.now().isoformat(), 'revision': 1,
        }
        PublicCrop.objects.filter(pk__in=[self.tomato_entry.pk, self.spinach_entry.pk]).update(
            field_provenance={'notes': provenance, GROWTH_FIELD: provenance},
        )
        self.proposal_ids = [
            self.p_edit_a.pk, self.p_edit_a2.pk, self.p_edit_b.pk, self.p_new_a.pk,
            self.p_decided.pk,
        ]

    def _person(
        self, pk: int, login: str, first: str, last: str, display_name: str,
    ) -> User:
        user = User.objects.create_user(
            id=pk,
            username=f'{login}_secret_login',
            email=f'{login}-private@example.com',
            first_name=first,
            last_name=last,
            password='pw',
        )
        PublicProfile.objects.create(user=user, public_display_name=display_name)
        return user

    def _rpc(self, client: APIClient, name: str, arguments: dict) -> dict:
        response = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': name, 'arguments': arguments},
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        result = response.json()['result']
        self.assertFalse(result['isError'], result)
        return result

    def _oauth_client(self, **grant_options: object) -> APIClient:
        grant = create_mcp_grant(
            user=self.moderator,
            projects={self.project: ProjectApiToken.SCOPE_READ},
            library_moderation_read=True,
            **grant_options,
        )
        _token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _responses(self) -> dict[str, object]:
        token_client, _, _ = self._token_client(library_moderation_read=True)
        responses: dict[str, object] = {
            'rest list': token_client.get(QUEUE_URL, {'status': 'all'}).json(),
        }
        mcp_clients = {'api token': token_client, 'oauth': self._oauth_client()}
        for label, client in mcp_clients.items():
            responses[f'{label} mcp list'] = self._rpc(
                client, 'list_moderation_queue', {'status': 'all'},
            )
        for proposal_id in self.proposal_ids:
            responses[f'rest detail {proposal_id}'] = token_client.get(
                f'{QUEUE_URL}{proposal_id}/',
            ).json()
            for label, client in mcp_clients.items():
                responses[f'{label} mcp detail {proposal_id}'] = self._rpc(
                    client, 'get_moderation_queue_item', {'id': proposal_id},
                )
        return responses

    def test_no_personal_data_in_any_list_or_detail_response(self) -> None:
        responses = self._responses()

        self.assertEqual(len(responses), 3 + 3 * len(self.proposal_ids))
        for label, payload in responses.items():
            serialized = json.dumps(payload, ensure_ascii=False)
            with self.subTest(response=label):
                for secret in self.forbidden_strings:
                    self.assertNotIn(secret, serialized)
                self.assertEqual(_json_keys(payload) & self.FORBIDDEN_KEYS, set())

    def test_the_browser_moderation_view_still_shows_everything(self) -> None:
        session = self._session_client(self.moderator)

        listed = json.dumps(session.get(QUEUE_URL, {'status': 'all'}).json(), ensure_ascii=False)
        decided = session.get(f'{QUEUE_URL}{self.p_decided.pk}/').json()

        for expected in ('Ada Gardener', 'Bert Grower', self.REASON, 'established'):
            self.assertIn(expected, listed)
        self.assertEqual(decided['reviewer'], {'display_name': 'Rita Moderatorin'})
        self.assertEqual(decided['review_note'], self.REVIEW_NOTE)
        self.assertIn(self.GROUP_NOTE, [item['comment'] for item in decided['moderator_comments']])

    def test_contributors_are_labelled_within_one_response(self) -> None:
        token_client, _, _ = self._token_client(library_moderation_read=True)

        detail = token_client.get(f'{QUEUE_URL}{self.p_edit_a.pk}/').json()
        listed = token_client.get(QUEUE_URL).json()['results']

        self.assertEqual(detail['contributor'], {'label': 'contributor_1', 'language': None})
        self.assertEqual(detail['summary'], 'Update awaiting moderation: Tomate (Harzfeuer)')
        self.assertTrue(detail['has_contributor_reason'])
        candidates = {
            item['proposal_id']: (item['contributor'], item['match_reason'], item['can_merge'])
            for item in detail['merge_candidates']
        }
        self.assertEqual(candidates, {
            self.p_edit_a2.pk: (
                {'label': 'contributor_1', 'language': None}, 'same_contributor_duplicate', True,
            ),
            self.p_edit_b.pk: (
                {'label': 'contributor_2', 'language': None}, 'same_entry_other_contributor', False,
            ),
        })
        self.assertEqual(detail['review']['merge_candidates'], detail['merge_candidates'])
        self.assertEqual(
            detail['consolidation_events'][0]['changed_fields'], ['notes'],
        )
        self.assertEqual(
            detail['proposed_provenance']['notes']['sources'][0]['url'],
            'https://example.org/seed',
        )
        self.assertEqual(detail['field_provenance']['notes']['status'], 'reviewed')

        by_id = {row['id']: row['contributor']['label'] for row in listed}
        self.assertEqual(by_id[self.p_edit_a.pk], by_id[self.p_edit_a2.pk])
        self.assertEqual(by_id[self.p_edit_a.pk], by_id[self.p_new_a.pk])
        self.assertNotEqual(by_id[self.p_edit_a.pk], by_id[self.p_edit_b.pk])
        self.assertEqual(set(by_id.values()), {'contributor_1', 'contributor_2'})

    def test_notes_are_replaced_by_flags(self) -> None:
        token_client, _, _ = self._token_client(library_moderation_read=True)

        new_publish = token_client.get(f'{QUEUE_URL}{self.p_new_a.pk}/').json()
        decided = token_client.get(f'{QUEUE_URL}{self.p_decided.pk}/').json()

        self.assertTrue(new_publish['review']['has_contributor_note'])
        self.assertFalse(new_publish['has_review_note'])
        self.assertTrue(decided['has_review_note'])
        self.assertEqual(
            [(item['group'], item['has_note']) for item in decided['group_decisions']],
            [('notes', True), ('growth_duration_pre_cultivation_days', False)],
        )
        self.assertEqual(decided['review']['decisions'], decided['group_decisions'])
        decision = next(
            event for event in decided['decision_history']
            if event['event_type'] == 'proposal_decision'
        )
        self.assertTrue(decision['has_review_note'])
        self.assertEqual(decision['status'], PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED)
        status_change = next(
            event for event in decided['decision_history']
            if event['event_type'] == 'status_change'
        )
        self.assertEqual(
            {key: status_change[key] for key in ('to_status', 'reason', 'has_note')},
            {'to_status': PublicCrop.STATUS_PUBLISHED, 'reason': 'published', 'has_note': True},
        )


class ModerationQueueOAuthAccessTests(ModerationQueueTestBase):
    """Moderators let an MCP connection read the queue: consent, edit and live checks (#2750)."""

    REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback'
    CONNECTIONS_URL = '/api/mcp/oauth/connections/'
    TOOLS = ('list_moderation_queue', 'get_moderation_queue_item')

    def setUp(self) -> None:
        super().setUp()
        self.proposal = self._create_edit_proposal()
        ProjectMembership.objects.filter(user=self.normal_user).update(
            role=ProjectMembership.ROLE_ADMIN,
        )

    def _connect(
        self, user: User, *, enabled: bool, projects: dict | None = None,
    ) -> tuple[APIClient, McpOAuthAccessToken]:
        grant = create_mcp_grant(
            user=user,
            projects=projects or {self.project: ProjectApiToken.SCOPE_READ},
            library_moderation_read=enabled,
        )
        token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client, token

    def _rpc(self, client: APIClient, method: str, params: dict | None = None) -> dict:
        payload: dict = {'jsonrpc': '2.0', 'id': 1, 'method': method}
        if params is not None:
            payload['params'] = params
        response = client.post(MCP_URL, payload, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        return response.json()['result']

    def _listed(self, client: APIClient) -> set[str]:
        tools = self._rpc(client, 'tools/list')['tools']
        return {tool['name'] for tool in tools} & set(self.TOOLS)

    def _calls(self, client: APIClient) -> dict[str, dict]:
        return {
            'list': self._rpc(client, 'tools/call', {
                'name': 'list_moderation_queue', 'arguments': {},
            }),
            'detail': self._rpc(client, 'tools/call', {
                'name': 'get_moderation_queue_item', 'arguments': {'id': self.proposal.pk},
            }),
        }

    def _assert_allowed(self, client: APIClient) -> None:
        self.assertEqual(self._listed(client), set(self.TOOLS))
        calls = self._calls(client)
        self.assertFalse(calls['list']['isError'], calls['list'])
        self.assertEqual(
            [row['id'] for row in calls['list']['structuredContent']['results']],
            [self.proposal.pk],
        )
        self.assertFalse(calls['detail']['isError'], calls['detail'])
        self.assertEqual(calls['detail']['structuredContent']['id'], self.proposal.pk)

    def _assert_refused(self, client: APIClient) -> None:
        self.assertEqual(self._listed(client), set())
        for name, result in self._calls(client).items():
            with self.subTest(call=name):
                self.assertTrue(result['isError'], result)
                self.assertEqual(result['structuredContent']['status'], 403)

    def test_switch_on_allows_reading_with_read_permission_switch_off_refuses(self) -> None:
        enabled, _token = self._connect(self.moderator, enabled=True)
        disabled, _token = self._connect(self.moderator, enabled=False)

        self._assert_allowed(enabled)
        self._assert_refused(disabled)

    def test_works_without_project_id_on_a_connection_with_several_projects(self) -> None:
        other = Project.objects.create(name='Second Farm', slug='second-farm')
        ProjectMembership.objects.create(
            user=self.moderator, project=other, role=ProjectMembership.ROLE_ADMIN,
        )
        client, token = self._connect(self.moderator, enabled=True, projects={
            self.project: ProjectApiToken.SCOPE_READ, other: ProjectApiToken.SCOPE_READ,
        })

        with self.assertLogs('farm.crops.views.moderation_queue', level='INFO') as captured:
            self._assert_allowed(client)

        joined = '\n'.join(captured.output)
        self.assertIn(f'grant_id={token.grant_id}', joined)
        self.assertNotIn(self.moderator.email, joined)

    def test_a_non_moderator_connection_never_reads_the_queue(self) -> None:
        # Even a switch forced on in the database is not honoured.
        client, _token = self._connect(self.normal_user, enabled=True)

        self._assert_refused(client)

    def test_losing_the_moderator_role_ends_access_at_once(self) -> None:
        connection, _token = self._connect(self.moderator, enabled=True)
        token_client, _, _ = self._token_client(library_moderation_read=True)
        self._assert_allowed(connection)

        self.moderator.groups.remove(Group.objects.get(name=PUBLIC_LIBRARY_MODERATOR_GROUP))

        self._assert_refused(connection)
        self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)
        listed = self._session_client(self.moderator).get(self.CONNECTIONS_URL).json()
        self.assertEqual([row['library_moderation_read'] for row in listed], [False])

    def test_an_admin_removing_the_role_ends_token_and_connection_access(self) -> None:
        connection, _token = self._connect(self.moderator, enabled=True)
        token_client, _, _ = self._token_client(library_moderation_read=True)
        self._assert_allowed(connection)
        admin = User.objects.create_user(
            username='role_admin', email='role-admin@example.com', password='pw',
            is_active=True, is_staff=True,
        )
        # A token reaches none of the role endpoints, whoever owns it (#2923).
        self.assertEqual(
            token_client.get('/api/public-library/moderators/').status_code,
            status.HTTP_403_FORBIDDEN,
        )

        removed = self._session_client(admin).post(
            f'/api/public-library/moderators/{self.moderator.pk}/remove/',
        )

        self.assertEqual(removed.status_code, status.HTTP_204_NO_CONTENT)
        self._assert_refused(connection)
        self.assertEqual(token_client.get(QUEUE_URL).status_code, status.HTTP_403_FORBIDDEN)

    def test_no_approval_rejection_or_merge_through_a_connection(self) -> None:
        client, _token = self._connect(self.moderator, enabled=True)
        self.assertFalse([
            spec.name for spec in MCP_TOOL_SPECS
            if spec.method != 'get' and 'proposal' in spec.path
        ])

        for action in ('approve', 'reject', 'merge'):
            with self.subTest(action=action):
                url = (
                    f'{PUBLIC_CROPS_URL}{self.tomato_entry.pk}/change-proposals/'
                    f'{self.proposal.pk}/{action}/'
                )
                response = client.post(url, {}, format='json')
                self.assertIn(
                    response.status_code,
                    (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
                )
        unknown = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'approve_change_proposal', 'arguments': {}},
        }, format='json').json()
        self.assertIn('error', unknown)
        self.proposal.refresh_from_db()
        self.assertEqual(self.proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_edit_dialog_switches_access_for_an_existing_connection(self) -> None:
        client, token = self._connect(self.moderator, enabled=False)
        browser = self._session_client(self.moderator)
        url = f'{self.CONNECTIONS_URL}{token.grant_id}/'
        base = {
            'projects': [{'project_id': self.project.pk, 'scope': ProjectApiToken.SCOPE_READ}],
            'auto_add_new_projects': False,
        }
        self._assert_refused(client)

        enabled = browser.patch(url, {**base, 'library_moderation_read': True}, format='json')
        self.assertEqual(enabled.status_code, status.HTTP_200_OK, enabled.data)
        self.assertTrue(enabled.data['library_moderation_read'])
        self._assert_allowed(client)

        # A client that does not send the switch leaves it unchanged.
        unchanged = browser.patch(url, base, format='json')
        self.assertTrue(unchanged.data['library_moderation_read'])
        self._assert_allowed(client)

        disabled = browser.patch(url, {**base, 'library_moderation_read': False}, format='json')
        self.assertFalse(disabled.data['library_moderation_read'])
        self._assert_refused(client)

    def test_a_non_moderator_cannot_switch_access_on(self) -> None:
        _client, token = self._connect(self.normal_user, enabled=False)
        browser = self._session_client(self.normal_user)

        response = browser.patch(f'{self.CONNECTIONS_URL}{token.grant_id}/', {
            'projects': [{'project_id': self.project.pk, 'scope': ProjectApiToken.SCOPE_READ}],
            'auto_add_new_projects': False,
            'library_moderation_read': True,
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('library_moderation_read', response.data)
        token.grant.refresh_from_db()
        self.assertFalse(token.grant.library_moderation_read)

    def _register_client(self) -> str:
        registered = APIClient().post('/api/mcp/oauth/register/', {
            'client_name': 'Moderation Client', 'redirect_uris': [self.REDIRECT_URI],
        }, format='json')
        return registered.data['client_id']

    def _authorize_params(self, client_id: str) -> dict:
        return {
            'client_id': client_id,
            'redirect_uri': self.REDIRECT_URI,
            'response_type': 'code',
            'code_challenge': 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            'code_challenge_method': 'S256',
            'scope': 'read',
            'state': 'xyz',
        }

    def test_consent_offers_the_switch_to_moderators_only(self) -> None:
        params = self._authorize_params(self._register_client())

        for user, expected in ((self.moderator, True), (self.normal_user, False)):
            with self.subTest(user=user.username):
                context = self._session_client(user).get(
                    '/api/mcp/oauth/authorize/context/', params,
                )
                self.assertEqual(context.status_code, status.HTTP_200_OK, context.data)
                self.assertIs(context.data['can_read_library_moderation'], expected)

    def test_consent_decision_stores_the_switch_for_moderators_only(self) -> None:
        params = self._authorize_params(self._register_client())
        decision = {
            **params,
            'decision': 'approve',
            'projects': [{'project_id': self.project.pk, 'scope': ProjectApiToken.SCOPE_READ}],
        }

        default = self._session_client(self.moderator).post(
            '/api/mcp/oauth/authorize/decision/', decision, format='json',
        )
        approved = self._session_client(self.moderator).post(
            '/api/mcp/oauth/authorize/decision/',
            {**decision, 'library_moderation_read': True},
            format='json',
        )
        manipulated = self._session_client(self.normal_user).post(
            '/api/mcp/oauth/authorize/decision/',
            {**decision, 'library_moderation_read': True},
            format='json',
        )
        malformed = self._session_client(self.moderator).post(
            '/api/mcp/oauth/authorize/decision/',
            {**decision, 'library_moderation_read': 'yes'},
            format='json',
        )

        self.assertEqual(default.status_code, status.HTTP_200_OK, default.data)
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        self.assertEqual(
            list(McpOAuthGrant.objects.filter(user=self.moderator).order_by('pk').values_list(
                'library_moderation_read', flat=True,
            )),
            [False, True],
        )
        self.assertEqual(manipulated.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(manipulated.data['error'], 'access_denied')
        self.assertFalse(McpOAuthGrant.objects.filter(user=self.normal_user).exists())
        self.assertEqual(malformed.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(malformed.data['error'], 'invalid_request')
        self.assertEqual(McpOAuthGrant.objects.filter(user=self.moderator).count(), 2)
