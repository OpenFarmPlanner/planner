"""Direct-edit API tokens for crop-library moderators (#2761).

A token's library rights are the intersection of its ``library_direct_edit``
opt-in and its owner's live role: a moderator's token edits entries live,
reads their history and corrects the crop species, each with the owner's
browser rights, and needs an expiry by the end of the seventh day.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent, PublicProfile
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.mcp.registry import MCP_TOOLS_BY_NAME, credential_allows_tool
from farm.models import (
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services.public_crops import ensure_public_crop_revision, update_public_crop_directly

User = get_user_model()

API = '/openfarmplanner/api'
PUBLIC_CROPS = f'{API}/public-crops/'
TOKENS = f'{API}/api-tokens/'
SOURCE = {
    'url': 'https://example-seeds.org/lettuce',
    'title': 'Example Seeds - Lettuce',
    'kind': 'seed_supplier',
    'note': '',
}


def _in_days(days: float) -> str:
    return (timezone.now() + timedelta(days=days)).isoformat()


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class ModeratorDirectEditTokenTestCase(APITestCase):
    """A lettuce variety, its general entry with a protected group, and one account per role."""

    def setUp(self) -> None:
        self.project = Project.objects.create(name='Lettuce split', slug='lettuce-split')
        self.moderator = self._user('lib-mod', 'Library Team')
        grant_public_library_moderator_access(self.moderator)
        grant_established_trust(self.moderator)
        self.second_moderator = self._user('lib-mod-2', 'Second Look')
        grant_public_library_moderator_access(self.second_moderator)
        grant_established_trust(self.second_moderator)
        self.superuser = self._user('lib-admin', 'Platform Admin', is_superuser=True)
        self.member = self._user('lib-member', 'Grower')
        grant_established_trust(self.member)
        self.lettuce = CropSpecies.objects.create(
            name='Lettuce', status=CropSpecies.STATUS_PUBLISHED,
        )
        self.romaine = CropSpecies.objects.create(
            name='Romaine lettuce', status=CropSpecies.STATUS_PUBLISHED,
        )
        general = PublicCrop.objects.create(
            name='Lettuce', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.lettuce, created_by=self.member, original_language_code='en',
            germination_temperature_optimal_min_c=10.0,
            germination_temperature_optimal_max_c=18.0,
        )
        ensure_public_crop_revision(general)
        self.general = update_public_crop_directly(
            public_crop=general, user=self.moderator, data={},
            provenance_updates={'germination_temperature_optimal': {
                'status': 'curated', 'protected': True, 'sources': [SOURCE], 'scope': 'Field',
            }},
        )
        self.entry = PublicCrop.objects.create(
            name='Lettuce', variety='Little Gem', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.lettuce, created_by=self.member, original_language_code='en',
            growth_duration_days=55, notes='Compact heads',
        )
        ensure_public_crop_revision(self.entry)

    def _user(self, username: str, display_name: str, **extra: Any) -> Any:
        user = User.objects.create_user(
            username=username, email=f'{username}@example.com', password='pw', is_active=True,
            **extra,
        )
        PublicProfile.objects.create(user=user, public_display_name=display_name)
        record_acceptance(user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        ProjectMembership.objects.create(
            project=self.project, user=user, role=ProjectMembership.ROLE_ADMIN,
        )
        return user

    def _token(
        self,
        user: Any,
        *,
        direct: bool = True,
        scope: str = ProjectApiToken.SCOPE_WRITE,
        expires_in_days: float | None = 7,
    ) -> tuple[ProjectApiToken, APIClient]:
        expires_at = (
            timezone.now() + timedelta(days=expires_in_days)
            if expires_in_days is not None else None
        )
        token, raw = ProjectApiToken.create_token(
            user=user, project=self.project, name='Lettuce split', scope=scope,
            expires_at=expires_at, library_direct_edit=direct,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return token, client

    def _session(self, user: Any) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def _patch(self, client: APIClient, data: dict[str, Any], entry: PublicCrop | None = None):
        target = entry or self.entry
        return client.patch(f'{PUBLIC_CROPS}{target.id}/', data, format='json')

    def _relink(self, client: APIClient, data: dict[str, Any]):
        return client.post(f'{PUBLIC_CROPS}{self.entry.id}/relink-species/', data, format='json')


class ModeratorDirectEditTokenCreationTests(ModeratorDirectEditTokenTestCase):
    def _create(self, user: Any, **data: Any):
        payload = {'name': 'Lettuce split', 'project': self.project.id, 'scope': 'write', **data}
        return self._session(user).post(TOKENS, payload, format='json')

    def test_moderator_opts_a_writing_token_in_with_an_expiry(self) -> None:
        response = self._create(self.moderator, library_direct_edit=True, expires_at=_in_days(7))

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['library_direct_edit'])
        token = ProjectApiToken.objects.get(pk=response.data['id'])
        self.assertTrue(token.edits_library_entries_directly())
        # The wider superuser surface (#1650) stays out of reach.
        self.assertFalse(token.edits_library_directly())

    def test_direct_edit_needs_an_expiry_within_seven_days_for_everyone(self) -> None:
        for user in (self.moderator, self.superuser):
            for expires_at in (None, _in_days(9), _in_days(30)):
                with self.subTest(user=user.username, expires_at=expires_at):
                    data: dict[str, Any] = {'library_direct_edit': True}
                    if expires_at is not None:
                        data['expires_at'] = expires_at
                    response = self._create(user, **data)
                    self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                    self.assertIn('expires_at', response.data)
        self.assertFalse(ProjectApiToken.objects.exists())

    def test_direct_edit_expiry_rejections_carry_stable_codes(self) -> None:
        """A missing or too distant expiry is localized at the date field (#2766)."""
        cases = [
            (None, {'code': 'direct_edit_expiry_required'}),
            (_in_days(9), {'code': 'direct_edit_expiry_too_far', 'limit': 7}),
            (_in_days(-1), {'code': 'expiry_in_past'}),
            (_in_days(400), {'code': 'expiry_too_far', 'limit': 365}),
        ]
        for expires_at, expected in cases:
            with self.subTest(code=expected['code']):
                data: dict[str, Any] = {'library_direct_edit': True}
                if expires_at is not None:
                    data['expires_at'] = expires_at
                response = self._create(self.moderator, **data)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['field_errors'], {'expires_at': [expected]})

    def test_normal_users_and_read_tokens_cannot_opt_in(self) -> None:
        cases = [
            (self.member, {'scope': 'write'}),
            (self.moderator, {'scope': 'read'}),
        ]
        for user, data in cases:
            with self.subTest(user=user.username, **data):
                response = self._create(
                    user, library_direct_edit=True, expires_at=_in_days(3), **data,
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('library_direct_edit', response.data)
        self.assertFalse(ProjectApiToken.objects.exists())

    def test_tokens_without_the_flag_need_no_expiry(self) -> None:
        response = self._create(self.moderator)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertFalse(response.data['library_direct_edit'])
        self.assertIsNone(response.data['expires_at'])


class ModeratorDirectEditTokenPermissionTests(ModeratorDirectEditTokenTestCase):
    """Who reaches the entry editor through a token, re-checked on every request."""

    def test_permission_matrix(self) -> None:
        cases = [
            ('moderator', self.moderator, {}, True, False),
            ('superuser', self.superuser, {}, True, True),
            ('normal user', self.member, {}, False, False),
            ('missing flag', self.moderator, {'direct': False}, False, False),
            ('missing expiry', self.moderator, {'expires_in_days': None}, False, False),
            ('lifetime too long', self.moderator, {'expires_in_days': 30}, False, False),
            ('read scope', self.moderator, {'scope': ProjectApiToken.SCOPE_READ}, False, False),
        ]
        for label, user, options, entry_editor, admin in cases:
            with self.subTest(label):
                token, _client = self._token(user, **options)
                self.assertEqual(token.edits_library_entries_directly(), entry_editor)
                self.assertEqual(token.edits_library_directly(), admin)

    def test_superuser_tokens_without_expiry_keep_working(self) -> None:
        token, client = self._token(self.superuser, expires_in_days=None)

        self.assertTrue(token.edits_library_entries_directly())
        response = self._patch(client, {'notes': 'Admin', 'base_version': self.entry.version})
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

    def test_moderator_token_reaches_history_and_editor_only(self) -> None:
        _token, client = self._token(self.moderator)

        versions = client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')
        self.assertEqual(versions.status_code, status.HTTP_200_OK)
        # Project-crop sync, publishing previews and the moderator view stay superuser-only.
        self.assertEqual(
            client.get(f'{API}/crops/1/public-sync/').status_code, status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}?status=removed').data['count'],
            PublicCrop.objects.filter(status=PublicCrop.STATUS_PUBLISHED).count(),
        )
        for action in ('approve', 'reject'):
            response = client.post(
                f'{PUBLIC_CROPS}{self.entry.id}/change-proposals/1/{action}/', {}, format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, action)
        for action in ('remove', 'restore', 'hard-delete', 'revert'):
            response = client.post(f'{PUBLIC_CROPS}{self.entry.id}/{action}/', {}, format='json')
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, action)

    def test_read_scope_and_ordinary_tokens_keep_todays_behaviour(self) -> None:
        _read_token, read_client = self._token(
            self.moderator, scope=ProjectApiToken.SCOPE_READ, direct=False,
        )
        _ordinary, ordinary_client = self._token(self.moderator, direct=False)

        self.assertEqual(
            read_client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        queued = self._patch(ordinary_client, {'notes': 'Queued'})
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        proposal = PublicCropChangeProposal.objects.get()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_losing_the_moderator_role_ends_the_exception_on_the_next_request(self) -> None:
        _token, client = self._token(self.moderator)
        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_200_OK,
        )
        self.moderator.groups.clear()
        self.moderator = User.objects.get(pk=self.moderator.pk)

        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        relink = self._relink(
            client, {'crop_species': self.romaine.id, 'base_version': self.entry.version},
        )
        self.assertEqual(relink.status_code, status.HTTP_403_FORBIDDEN)
        edit = self._patch(client, {'notes': 'After demotion', 'base_version': self.entry.version})
        # Normal token behaviour: the entry editor is moderator-only.
        self.assertEqual(edit.status_code, status.HTTP_403_FORBIDDEN)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')

    def test_deactivated_owner_loses_the_token(self) -> None:
        token, _client = self._token(self.moderator)
        self.moderator.is_active = False
        self.moderator.save(update_fields=['is_active'])
        token.refresh_from_db()

        self.assertFalse(token.edits_library_entries_directly())

    def test_mcp_lists_editor_tools_for_moderator_tokens_and_admin_tools_for_superusers(
        self,
    ) -> None:
        moderator_token, _ = self._token(self.moderator)
        superuser_token, _ = self._token(self.superuser)
        ordinary_token, _ = self._token(self.moderator, direct=False)
        editor_tools = ('list_public_crop_versions', 'relink_public_crop_species')
        admin_tools = ('sync_crop_with_public_library', 'preview_crop_public_sync')

        for name in editor_tools:
            spec = MCP_TOOLS_BY_NAME[name]
            self.assertTrue(credential_allows_tool(moderator_token, spec), name)
            self.assertTrue(credential_allows_tool(superuser_token, spec), name)
            self.assertFalse(credential_allows_tool(ordinary_token, spec), name)
        for name in admin_tools:
            spec = MCP_TOOLS_BY_NAME[name]
            self.assertFalse(credential_allows_tool(moderator_token, spec), name)
            self.assertTrue(credential_allows_tool(superuser_token, spec), name)


class ModeratorDirectEditTokenEditTests(ModeratorDirectEditTokenTestCase):
    def test_patch_goes_live_and_records_the_token_origin(self) -> None:
        token, client = self._token(self.moderator)
        previous_version = self.entry.version

        response = self._patch(
            client, {'notes': 'Small romaine type', 'base_version': previous_version},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Small romaine type')
        self.assertEqual(self.entry.version, previous_version + 1)
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.created_by, self.moderator)
        self.assertTrue(revision.origin_api)
        self.assertEqual(revision.origin_api_token_prefix, token.token_prefix)
        self.assertEqual(
            self.entry.revisions.get(version=previous_version).origin_api_token_prefix, '',
        )

    def test_patch_requires_a_current_base_version(self) -> None:
        _token, client = self._token(self.moderator)

        missing = self._patch(client, {'notes': 'No version'})
        stale = self._patch(client, {'notes': 'Stale', 'base_version': self.entry.version + 1})

        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'base_version_required')
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_protected_values_and_curation_stay_in_the_app(self) -> None:
        _token, client = self._token(self.moderator)
        general_version = self.general.version

        protected = self._patch(
            client,
            {'germination_temperature_optimal_min_c': 12.0, 'base_version': general_version},
            entry=self.general,
        )
        curation = self._patch(
            client,
            {
                'base_version': self.entry.version,
                'field_provenance': {'notes': {'status': 'curated', 'protected': True}},
            },
        )

        self.assertEqual(protected.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(protected.data['code'], 'public_crop_protected_field_requires_review')
        self.assertEqual(protected.data['protected_groups'], ['germination_temperature_optimal'])
        self.assertEqual(curation.status_code, status.HTTP_403_FORBIDDEN)
        self.general.refresh_from_db()
        self.assertEqual(self.general.germination_temperature_optimal_min_c, 10.0)
        self.assertEqual(self.general.version, general_version)

    def _mark_group(
        self, entry: PublicCrop, group: str, provenance_status: str, **extra: Any,
    ) -> PublicCrop:
        meta: dict[str, Any] = {'status': provenance_status, 'protected': False}
        if provenance_status != 'community':
            meta |= {'sources': [SOURCE], 'scope': 'Field'}
        return update_public_crop_directly(
            public_crop=entry, user=self.moderator, data={},
            provenance_updates={group: meta | extra},
        )

    def _assert_refused(self, response: Any, groups: list[str]) -> None:
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertEqual(response.data['code'], 'public_crop_protected_field_requires_review')
        self.assertEqual(response.data['protected_groups'], groups)

    def test_curated_unprotected_group_stays_in_the_app(self) -> None:
        self.entry = self._mark_group(self.entry, 'growth_duration_days', 'curated')
        _token, client = self._token(self.moderator)

        response = self._patch(
            client, {'growth_duration_days': 60, 'base_version': self.entry.version},
        )

        self._assert_refused(response, ['growth_duration_days'])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.growth_duration_days, 55)
        self.assertEqual(
            self.entry.field_provenance['growth_duration_days']['status'], 'curated',
        )
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_reviewed_unprotected_group_stays_in_the_app(self) -> None:
        self.entry = self._mark_group(self.entry, 'notes', 'reviewed')
        _token, client = self._token(self.moderator)

        response = self._patch(client, {'notes': 'Overwritten', 'base_version': self.entry.version})

        self._assert_refused(response, ['notes'])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')

    def test_status_inherited_from_the_species_entry_stays_in_the_app(self) -> None:
        self.general.growth_duration_days = 50
        self.general.save(update_fields=['growth_duration_days'])
        self.general = self._mark_group(self.general, 'growth_duration_days', 'reviewed')
        _token, client = self._token(self.moderator)

        response = self._patch(
            client, {'growth_duration_days': 60, 'base_version': self.entry.version},
        )

        self._assert_refused(response, ['growth_duration_days'])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.growth_duration_days, 55)

    def test_unreviewed_group_still_goes_live(self) -> None:
        self.entry = self._mark_group(self.entry, 'growth_duration_days', 'community')
        _token, client = self._token(self.moderator)

        response = self._patch(
            client, {'growth_duration_days': 60, 'base_version': self.entry.version},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.growth_duration_days, 60)

    def test_superuser_token_and_browser_may_still_edit_a_curated_group(self) -> None:
        self.entry = self._mark_group(self.entry, 'growth_duration_days', 'curated')
        _token, client = self._token(self.superuser)

        by_token = self._patch(
            client, {'growth_duration_days': 60, 'base_version': self.entry.version},
        )
        self.assertEqual(by_token.status_code, status.HTTP_200_OK, by_token.data)

        self.entry.refresh_from_db()
        self.entry = self._mark_group(self.entry, 'growth_duration_days', 'curated')
        in_browser = self._patch(
            self._session(self.moderator),
            {'growth_duration_days': 65, 'base_version': self.entry.version},
        )
        self.assertEqual(in_browser.status_code, status.HTTP_200_OK, in_browser.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.growth_duration_days, 65)

    def test_variety_change_is_admin_only_as_in_the_browser(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._patch(
            client, {'variety': 'Little Gem Pearl', 'base_version': self.entry.version},
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.variety, 'Little Gem')

    def test_owner_without_established_trust_still_queues(self) -> None:
        self.moderator.trust_profile.delete()
        _token, client = self._token(self.moderator)

        response = self._patch(client, {'notes': 'Queued', 'base_version': self.entry.version})

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')

    def test_edit_appears_in_the_live_contributions_list(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Small romaine type', 'base_version': self.entry.version})

        contribution = PublicCropChangeProposal.objects.get()
        self.assertEqual(contribution.status, PublicCropChangeProposal.STATUS_LIVE)
        self.assertEqual(contribution.proposed_by, self.moderator)
        self.assertTrue(contribution.origin_api)
        self.assertEqual(contribution.proposed_data, {'notes': 'Small romaine type'})
        self.assertIsNone(contribution.moderator_seen_at)

        feed = self._session(self.second_moderator).get(
            f'{PUBLIC_CROPS}live-contributions/', {'seen': 'unseen'},
        )
        self.assertEqual(feed.status_code, status.HTTP_200_OK, feed.data)
        rows = feed.data['results']
        self.assertEqual([row['id'] for row in rows], [contribution.id])
        self.assertTrue(rows[0]['origin_api'])
        self.assertEqual(rows[0]['changed_fields'], ['notes'])

    def test_unchanged_values_record_nothing(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._patch(
            client, {'notes': 'Compact heads', 'base_version': self.entry.version},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertFalse(PublicCropChangeProposal.objects.exists())


class ModeratorDirectEditTokenRelinkTests(ModeratorDirectEditTokenTestCase):
    def test_species_correction_works_and_names_the_token(self) -> None:
        token, client = self._token(self.moderator)

        response = self._relink(
            client, {'crop_species': self.romaine.id, 'base_version': self.entry.version},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['relink_status'], 'relinked')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.romaine.id)
        self.assertEqual(self.entry.variety, 'Little Gem')
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_SPECIES_RELINKED)
        self.assertEqual(revision.origin_api_token_prefix, token.token_prefix)

    def test_variety_move_answers_403_for_moderators(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._relink(client, {
            'crop_species': self.romaine.id,
            'variety': 'Little Gem Pearl',
            'base_version': self.entry.version,
        })

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.lettuce.id)
        self.assertEqual(self.entry.variety, 'Little Gem')

    def test_superuser_token_may_move_the_variety(self) -> None:
        _token, client = self._token(self.superuser)

        response = self._relink(client, {
            'crop_species': self.romaine.id,
            'variety': 'Little Gem Pearl',
            'base_version': self.entry.version,
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.variety, 'Little Gem Pearl')

    def test_relink_requires_base_version(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._relink(client, {'crop_species': self.romaine.id})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'base_version_required')


class RevisionTokenPrefixVisibilityTests(ModeratorDirectEditTokenTestCase):
    def test_only_moderators_see_which_token_wrote_a_version(self) -> None:
        token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Scripted', 'base_version': self.entry.version})
        url = f'{PUBLIC_CROPS}{self.entry.id}/versions/'

        for user, expected in (
            (self.second_moderator, token.token_prefix),
            (self.member, None),
        ):
            with self.subTest(user=user.username):
                response = self._session(user).get(url)
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertEqual(response.data[0]['origin_api_token_prefix'], expected)
                self.assertTrue(response.data[0]['origin_api'])
        through_token = client.get(url)
        self.assertEqual(through_token.data[0]['origin_api_token_prefix'], token.token_prefix)
