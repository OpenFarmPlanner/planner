"""Crop-library changes that a moderator's API token prepares as a package (#2931).

A moderator's token never writes to the library. With ``library_prepare_changes``
(or a moderator's legacy ``library_direct_edit`` flag from #2761) its entry
edits and crop species corrections join the token's open package in the
moderation queue, and a moderator confirms them in the app, all at once or one
by one. Only a superuser's direct-edit token (#1650) still writes live.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from unittest import mock

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.data_export import build_personal_data_export
from accounts.models import AccountDeletionRequest, DocumentConsent, PublicProfile
from accounts.services import finalize_account_deletion
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.mcp.registry import MCP_TOOLS_BY_NAME, credential_allows_tool
from farm.models import (
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services import change_packages
from farm.services.public_crop_proposals import edit_proposal_base
from farm.services.public_crops import ensure_public_crop_revision, update_public_crop_directly
from notifications.models import Notification

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

User = get_user_model()

API = '/openfarmplanner/api'
PUBLIC_CROPS = f'{API}/public-crops/'
TOKENS = f'{API}/api-tokens/'
PACKAGES = f'{PUBLIC_CROPS}change-packages/'
BULK_REVIEW = f'{PUBLIC_CROPS}pending-change-proposals/bulk-review/'
BULK_APPROVE = f'{PUBLIC_CROPS}pending-change-proposals/bulk-approve/'
SOURCE = {
    'url': 'https://example-seeds.org/lettuce',
    'title': 'Example Seeds - Lettuce',
    'kind': 'seed_supplier',
    'note': '',
}


def _in_days(days: float) -> str:
    return (timezone.now() + timedelta(days=days)).isoformat()


class CommittingClient(APIClient):
    """Runs a request's on-commit callbacks, as the committed request transaction does.

    The test case's transaction never commits, so package settling, which
    runs after the decision commits, would otherwise not run at all.
    """

    def __init__(self, test_case: APITestCase) -> None:
        super().__init__()
        self.test_case = test_case

    def request(self, **kwargs: Any) -> Any:
        # Robust callbacks only log their errors; a failing settle must fail the test.
        with (
            self.test_case.assertNoLogs('django.test', 'ERROR'),
            self.test_case.captureOnCommitCallbacks(execute=True),
        ):
            return super().request(**kwargs)


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class PreparedChangesTestCase(APITestCase):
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
        self.entry = self._entry('Little Gem')

    def _entry(self, variety: str, **values: Any) -> PublicCrop:
        entry = PublicCrop.objects.create(
            name='Lettuce', variety=variety, status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.lettuce, created_by=self.member, original_language_code='en',
            growth_duration_days=55, notes='Compact heads', **values,
        )
        ensure_public_crop_revision(entry)
        return entry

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
        prepare: bool = True,
        direct: bool = False,
        scope: str = ProjectApiToken.SCOPE_WRITE,
        expires_in_days: float | None = 7,
        name: str = 'Lettuce split',
    ) -> tuple[ProjectApiToken, APIClient]:
        expires_at = (
            timezone.now() + timedelta(days=expires_in_days)
            if expires_in_days is not None else None
        )
        token, raw = ProjectApiToken.create_token(
            user=user, project=self.project, name=name, scope=scope,
            expires_at=expires_at, library_direct_edit=direct,
            library_prepare_changes=prepare,
        )
        client = CommittingClient(self)
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return token, client

    def _legacy_token(self, user: Any) -> tuple[ProjectApiToken, APIClient]:
        """A moderator's direct-edit token created under #2761."""
        return self._token(user, prepare=False, direct=True)

    def _session(self, user: Any) -> APIClient:
        client = CommittingClient(self)
        client.force_authenticate(user=user)
        return client

    def _patch(self, client: APIClient, data: dict[str, Any], entry: PublicCrop | None = None):
        target = entry or self.entry
        target.refresh_from_db()
        return client.patch(
            f'{PUBLIC_CROPS}{target.id}/', {'base_version': target.version, **data}, format='json',
        )

    def _relink(self, client: APIClient, data: dict[str, Any]):
        self.entry.refresh_from_db()
        return client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/relink-species/',
            {'base_version': self.entry.version, **data}, format='json',
        )

    @staticmethod
    def _item(proposal: PublicCropChangeProposal) -> dict[str, Any]:
        proposal.refresh_from_db()
        return {
            'proposal': proposal.pk,
            'expected_version': proposal.public_crop.version,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
            'expected_proposal_revision': proposal.revision or 1,
        }

    def _confirm_all(
        self, client: APIClient, package: PublicCropChangePackage, batch: int = 50,
    ) -> list[Any]:
        """What "Confirm all" does: every pending change, in batches, closing the package."""
        pending = list(
            package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING)
            .order_by('created_at', 'id'),
        )
        responses = []
        for start in range(0, len(pending), batch):
            chunk = pending[start:start + batch]
            body: dict[str, Any] = {'items': [self._item(proposal) for proposal in chunk]}
            if start + batch >= len(pending):
                body['complete_package'] = package.pk
            responses.append(client.post(BULK_APPROVE, body, format='json'))
        return responses

    @staticmethod
    def _outcomes(response: Any) -> dict[int, tuple[str, str | None]]:
        return {
            row['proposal']: (row['outcome'], row['reason']) for row in response.data['results']
        }


class PreparedChangesTokenCreationTests(PreparedChangesTestCase):
    def _create(self, user: Any, **data: Any):
        payload = {'name': 'Lettuce split', 'project': self.project.id, 'scope': 'write', **data}
        return self._session(user).post(TOKENS, payload, format='json')

    def test_moderator_opts_a_writing_token_in_to_prepared_changes(self) -> None:
        response = self._create(
            self.moderator, library_prepare_changes=True, expires_at=_in_days(7),
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertTrue(response.data['library_prepare_changes'])
        self.assertEqual(response.data['library_changes'], 'prepare')
        token = ProjectApiToken.objects.get(pk=response.data['id'])
        self.assertTrue(token.prepares_library_changes())
        self.assertFalse(token.edits_library_directly())

    def test_direct_edit_is_superuser_only_and_excludes_preparing(self) -> None:
        moderator_direct = self._create(
            self.moderator, library_direct_edit=True, expires_at=_in_days(3),
        )
        both = self._create(
            self.superuser, library_direct_edit=True, library_prepare_changes=True,
            expires_at=_in_days(3),
        )
        superuser_direct = self._create(
            self.superuser, library_direct_edit=True, expires_at=_in_days(3),
        )

        self.assertEqual(moderator_direct.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('library_direct_edit', moderator_direct.data)
        self.assertEqual(both.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('library_prepare_changes', both.data)
        self.assertEqual(superuser_direct.status_code, status.HTTP_201_CREATED)
        self.assertEqual(superuser_direct.data['library_changes'], 'direct')
        self.assertEqual(ProjectApiToken.objects.count(), 1)

    def test_preparing_needs_an_expiry_within_365_days_with_stable_codes(self) -> None:
        ok = self._create(
            self.moderator, library_prepare_changes=True, expires_at=_in_days(365),
        )
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED, ok.data)
        self.assertTrue(ProjectApiToken.objects.get(pk=ok.data['id']).prepares_library_changes())

        cases = [
            (None, {'code': 'direct_edit_expiry_required'}),
            (_in_days(366.5), {'code': 'expiry_too_far', 'limit': 365}),
            (_in_days(-1), {'code': 'expiry_in_past'}),
        ]
        for expires_at, expected in cases:
            with self.subTest(code=expected['code']):
                data: dict[str, Any] = {'library_prepare_changes': True}
                if expires_at is not None:
                    data['expires_at'] = expires_at
                response = self._create(self.moderator, **data)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['field_errors'], {'expires_at': [expected]})

        direct_too_far = self._create(
            self.superuser, library_direct_edit=True, expires_at=_in_days(9),
        )
        self.assertEqual(direct_too_far.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(
            direct_too_far.data['field_errors'],
            {'expires_at': [{'code': 'direct_edit_expiry_too_far', 'limit': 7}]},
        )

        # Direct call to _validate_library_entry_editor also carries limit=365 for prepare.
        from rest_framework import serializers as drf_serializers

        from farm.agent_api.serializers import ProjectApiTokenCreateSerializer

        with self.assertRaises(drf_serializers.ValidationError) as ctx:
            ProjectApiTokenCreateSerializer._validate_library_entry_editor(
                self.moderator,
                {
                    'scope': ProjectApiToken.SCOPE_WRITE,
                    'expires_at': timezone.now() + timedelta(days=367),
                },
                'library_prepare_changes',
            )
        self.assertEqual(
            getattr(ctx.exception, 'error_params', None),
            {'direct_edit_expiry_too_far': {'limit': 365}},
        )
        self.assertEqual(ProjectApiToken.objects.count(), 1)

    def test_normal_users_and_read_tokens_cannot_opt_in(self) -> None:
        for user, scope in ((self.member, 'write'), (self.moderator, 'read')):
            with self.subTest(user=user.username, scope=scope):
                response = self._create(
                    user, scope=scope, library_prepare_changes=True, expires_at=_in_days(3),
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('library_prepare_changes', response.data)
        self.assertFalse(ProjectApiToken.objects.exists())

    def test_legacy_moderator_direct_edit_tokens_are_listed_as_preparing(self) -> None:
        self._legacy_token(self.moderator)

        listing = self._session(self.moderator).get(TOKENS)

        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        row = listing.data[0] if isinstance(listing.data, list) else listing.data['results'][0]
        self.assertTrue(row['library_direct_edit'])
        self.assertEqual(row['library_changes'], 'prepare')


class PreparedChangesPermissionTests(PreparedChangesTestCase):
    """Who prepares and who writes live, re-checked on every request."""

    def test_permission_matrix(self) -> None:
        cases = [
            ('moderator prepares', self.moderator, {}, True, False),
            ('moderator prepares 365 days', self.moderator, {'expires_in_days': 365}, True, False),
            ('moderator legacy direct', self.moderator, {'prepare': False, 'direct': True},
             True, False),
            ('legacy direct 30 days', self.moderator,
             {'prepare': False, 'direct': True, 'expires_in_days': 30}, False, False),
            ('superuser prepares', self.superuser, {}, True, False),
            ('superuser direct', self.superuser, {'prepare': False, 'direct': True}, False, True),
            ('both flags prepare', self.superuser, {'direct': True}, True, False),
            ('normal user', self.member, {}, False, False),
            ('missing flag', self.moderator, {'prepare': False}, False, False),
            ('missing expiry', self.moderator, {'expires_in_days': None}, False, False),
            ('lifetime too long', self.moderator, {'expires_in_days': 367}, False, False),
            ('read scope', self.moderator, {'scope': ProjectApiToken.SCOPE_READ}, False, False),
        ]
        for label, user, options, prepares, direct in cases:
            with self.subTest(label):
                token, _client = self._token(user, **options)
                self.assertEqual(token.prepares_library_changes(), prepares)
                self.assertEqual(token.edits_library_directly(), direct)
                self.assertEqual(token.reaches_library_entry_editor(), prepares or direct)

    def test_prepare_token_works_after_day_8_until_expiry_and_stops_on_demotion(self) -> None:
        base = timezone.now()
        token, client = self._token(self.moderator, expires_in_days=365)
        ProjectApiToken.objects.filter(pk=token.pk).update(
            created_at=base, expires_at=base + timedelta(days=365),
        )

        # Day 10: still prepares changes.
        with mock.patch('django.utils.timezone.now', return_value=base + timedelta(days=10)):
            day10 = self._patch(client, {'notes': 'Day 10'})
        self.assertEqual(day10.status_code, status.HTTP_202_ACCEPTED, day10.data)

        # Day 364: still prepares changes.
        with mock.patch('django.utils.timezone.now', return_value=base + timedelta(days=364)):
            day364 = self._patch(client, {'notes': 'Day 364'})
        self.assertEqual(day364.status_code, status.HTTP_202_ACCEPTED, day364.data)

        # Losing the moderator role stops a 365-day token on the next request.
        self.moderator.groups.clear()
        with mock.patch('django.utils.timezone.now', return_value=base + timedelta(days=364)):
            demoted = self._patch(client, {'notes': 'Demoted'})
        self.assertEqual(demoted.status_code, status.HTTP_403_FORBIDDEN, demoted.data)

        # Restore moderator role; after expiry it must fail authentication.
        grant_public_library_moderator_access(self.moderator)
        with mock.patch(
            'django.utils.timezone.now',
            return_value=base + timedelta(days=365, minutes=1),
        ):
            expired = self._patch(client, {'notes': 'Expired'})
        self.assertEqual(expired.status_code, status.HTTP_401_UNAUTHORIZED, expired.data)

    def test_superuser_direct_token_still_writes_live(self) -> None:
        _token, client = self._token(
            self.superuser, prepare=False, direct=True, expires_in_days=None,
        )

        response = self._patch(client, {'notes': 'Admin'})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Admin')
        self.assertFalse(PublicCropChangePackage.objects.exists())

    def test_superuser_token_with_the_prepare_option_does_not_write_live(self) -> None:
        _token, client = self._token(self.superuser)

        response = self._patch(client, {'notes': 'Prepared by an admin'})

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')
        self.assertEqual(PublicCropChangePackage.objects.get().prepared_by, self.superuser)

    def test_token_reaches_history_and_editor_but_no_decision(self) -> None:
        _token, client = self._token(self.moderator)

        self.assertEqual(
            client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/').status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            client.get(f'{API}/crops/1/public-sync/').status_code, status.HTTP_403_FORBIDDEN,
        )
        for action in ('approve', 'reject'):
            response = client.post(
                f'{PUBLIC_CROPS}{self.entry.id}/change-proposals/1/{action}/', {}, format='json',
            )
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, action)
        for action in ('remove', 'restore', 'hard-delete', 'revert'):
            response = client.post(f'{PUBLIC_CROPS}{self.entry.id}/{action}/', {}, format='json')
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, action)

    def test_no_token_confirms_or_lists_packages(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Prepared'})
        proposal = PublicCropChangeProposal.objects.get()
        package = PublicCropChangePackage.objects.get()
        _reader, reader_client = self._token(self.moderator, prepare=False, name='Reader')
        reader = ProjectApiToken.objects.get(name='Reader')
        reader.library_moderation_read = True
        reader.save(update_fields=['library_moderation_read'])

        for any_client in (client, reader_client):
            self.assertEqual(any_client.get(PACKAGES).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(
                any_client.post(
                    BULK_APPROVE, {'items': [self._item(proposal)]}, format='json',
                ).status_code,
                status.HTTP_403_FORBIDDEN,
            )
            self.assertEqual(
                any_client.post(f'{PACKAGES}{package.pk}/discard/').status_code,
                status.HTTP_403_FORBIDDEN,
            )
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_normal_users_cannot_confirm(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Prepared'})
        proposal = PublicCropChangeProposal.objects.get()
        member = self._session(self.member)

        self.assertEqual(member.get(PACKAGES).status_code, status.HTTP_403_FORBIDDEN)
        response = member.post(BULK_APPROVE, {'items': [self._item(proposal)]}, format='json')

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        proposal.refresh_from_db()
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)

    def test_losing_the_moderator_role_stops_preparing_but_not_the_decision(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Prepared before demotion'})
        package = PublicCropChangePackage.objects.get()
        self.moderator.groups.clear()

        edit = self._patch(client, {'notes': 'After demotion'})
        relink = self._relink(client, {'crop_species': self.romaine.id})
        versions = client.get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')

        self.assertEqual(edit.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(relink.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(versions.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(package.proposals.count(), 1)
        [response] = self._confirm_all(self._session(self.second_moderator), package)
        self.assertEqual(response.data['approved'], 1, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Prepared before demotion')

    def test_mcp_lists_editor_tools_for_preparing_tokens(self) -> None:
        preparing, _ = self._token(self.moderator)
        legacy, _ = self._legacy_token(self.moderator)
        superuser_direct, _ = self._token(self.superuser, prepare=False, direct=True)
        ordinary, _ = self._token(self.moderator, prepare=False)
        editor_tools = ('list_public_crop_versions', 'relink_public_crop_species')
        admin_tools = ('sync_crop_with_public_library', 'preview_crop_public_sync')

        for name in editor_tools:
            spec = MCP_TOOLS_BY_NAME[name]
            for token in (preparing, legacy, superuser_direct):
                self.assertTrue(credential_allows_tool(token, spec), name)
            self.assertFalse(credential_allows_tool(ordinary, spec), name)
        for name in admin_tools:
            spec = MCP_TOOLS_BY_NAME[name]
            self.assertFalse(credential_allows_tool(preparing, spec), name)
            self.assertTrue(credential_allows_tool(superuser_direct, spec), name)


class PreparedEditTests(PreparedChangesTestCase):
    def test_patch_through_new_and_legacy_tokens_leaves_the_entry_and_joins_the_package(
        self,
    ) -> None:
        for label, (token, client) in (
            ('prepare', self._token(self.moderator, name='New')),
            ('legacy', self._legacy_token(self.moderator)),
        ):
            with self.subTest(label):
                response = self._patch(client, {'notes': f'Prepared via {label}'})

                self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
                prepared = response.data['prepared_change']
                package = PublicCropChangePackage.objects.get(api_token=token)
                self.assertEqual(prepared['status'], 'awaiting_confirmation')
                self.assertEqual(prepared['package'], package.pk)
                self.assertEqual(prepared['package_name'], token.name)
                self.assertIn('Not published', prepared['detail'])
                self.entry.refresh_from_db()
                self.assertEqual(self.entry.notes, 'Compact heads')
                proposal = package.proposals.get()
                self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
                self.assertEqual(proposal.proposed_data, {'notes': f'Prepared via {label}'})
                self.assertEqual(package.token_prefix, token.token_prefix)

    def test_put_is_prepared_too(self) -> None:
        _token, client = self._token(self.moderator)

        response = client.put(
            f'{PUBLIC_CROPS}{self.entry.id}/',
            {'notes': 'Replaced', 'base_version': self.entry.version}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertIn('prepared_change', response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.notes, 'Compact heads')

    def test_base_version_stays_required(self) -> None:
        _token, client = self._token(self.moderator)

        response = client.patch(
            f'{PUBLIC_CROPS}{self.entry.id}/', {'notes': 'No version'}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'base_version_required')
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_further_changes_join_the_open_package_and_consolidate_per_entry(self) -> None:
        _token, client = self._token(self.moderator)
        other = self._entry('Romana')

        self._patch(client, {'notes': 'First'})
        self._patch(client, {'notes': 'Second', 'growth_duration_pre_cultivation_days': 60})
        self._patch(client, {'notes': 'Other entry'}, entry=other)

        package = PublicCropChangePackage.objects.get()
        self.assertEqual(package.proposals.count(), 2)
        entry_change = package.proposals.get(public_crop=self.entry)
        self.assertEqual(
            entry_change.proposed_data, {'notes': 'Second', GROWTH_FIELD: 60},
        )

    def test_a_prepared_change_never_absorbs_an_ordinary_contribution(self) -> None:
        _ordinary, ordinary_client = self._token(self.moderator, prepare=False, name='Ordinary')
        _token, client = self._token(self.moderator)

        self._patch(ordinary_client, {'notes': 'Ordinary contribution'})
        self._patch(client, {'notes': 'Prepared'})

        self.assertEqual(
            PublicCropChangeProposal.objects.filter(
                status=PublicCropChangeProposal.STATUS_PENDING,
            ).count(),
            2,
        )
        self.assertEqual(
            PublicCropChangeProposal.objects.get(package__isnull=True).proposed_data,
            {'notes': 'Ordinary contribution'},
        )

    def test_protected_reviewed_and_curated_values_are_queued_not_refused(self) -> None:
        reviewed = update_public_crop_directly(
            public_crop=self.entry, user=self.moderator, data={},
            provenance_updates={'notes': {
                'status': 'reviewed', 'protected': False, 'sources': [SOURCE], 'scope': 'Field',
            }},
        )
        _token, client = self._token(self.moderator)

        protected = self._patch(
            client, {'germination_temperature_optimal_min_c': 12.0}, entry=self.general,
        )
        reviewed_change = self._patch(client, {'notes': 'Overwritten'}, entry=reviewed)
        curation = self._patch(
            client, {'field_provenance': {'growth_duration_days': {
                'status': 'curated', 'protected': True,
            }}, 'growth_duration_days': 58},
        )

        for response in (protected, reviewed_change, curation):
            self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.germination_temperature_optimal_min_c, 10.0)
        # Review and protection status are never taken from the token.
        change = PublicCropChangeProposal.objects.get(public_crop=self.entry)
        status_values = {
            meta.get('status') for meta in (change.proposed_provenance or {}).values()
        }
        self.assertNotIn('curated', status_values)
        previews = self._session(self.second_moderator).get(
            BULK_REVIEW,
            {'ids': ','.join(str(pk) for pk in PublicCropChangeProposal.objects.values_list(
                'pk', flat=True,
            ))},
        )
        blockers = {row['proposal']: row['blocker'] for row in previews.data['results']}
        self.assertEqual(set(blockers.values()), {'protected'})

    def test_prepared_changes_have_their_own_limit(self) -> None:
        _token, client = self._token(self.moderator)
        entries = [self._entry(f'Variety {index}') for index in range(3)]

        with override_settings(
            PUBLIC_CROP_MAX_PREPARED_CHANGES_PER_USER=2,
            PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER=1,
        ):
            responses = [self._patch(client, {'notes': 'Batch'}, entry=entry) for entry in entries]
            _ordinary, ordinary_client = self._token(
                self.moderator, prepare=False, name='Ordinary',
            )
            ordinary = self._patch(ordinary_client, {'notes': 'Ordinary'})

        self.assertEqual(
            [response.status_code for response in responses],
            [status.HTTP_202_ACCEPTED, status.HTTP_202_ACCEPTED,
             status.HTTP_429_TOO_MANY_REQUESTS],
        )
        self.assertEqual(responses[2].data['code'], 'prepared_change_limit_exceeded')
        # Prepared changes never use up the ordinary contribution limit.
        self.assertEqual(ordinary.status_code, status.HTTP_202_ACCEPTED, ordinary.data)

    def test_default_prepared_limit_is_200(self) -> None:
        self.assertEqual(change_packages.prepared_change_limit(), 200)

    def test_unchanged_values_prepare_nothing(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._patch(client, {'notes': 'Compact heads'})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'no_op')
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_variety_is_not_an_entry_edit(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._patch(client, {'variety': 'Little Gem Pearl'})

        # As for every contribution: a variety moves with relink-species only.
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertFalse(PublicCropChangeProposal.objects.exists())


class PreparedSpeciesCorrectionTests(PreparedChangesTestCase):
    def test_correction_waits_and_confirming_matches_the_browser(self) -> None:
        token, client = self._token(self.moderator)

        response = self._relink(client, {'crop_species': self.romaine.id, 'note': 'Cos type'})

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertEqual(response.data['kind'], 'species_correction')
        self.assertEqual(response.data['prepared_change']['status'], 'awaiting_confirmation')
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.lettuce.id)
        proposal = PublicCropChangeProposal.objects.get()

        session = self._session(self.second_moderator)
        review = session.get(
            f'{PUBLIC_CROPS}{self.entry.id}/change-proposals/{proposal.pk}/review/',
        )
        self.assertEqual(review.status_code, status.HTTP_200_OK, review.data)
        correction = review.data['species_correction']
        self.assertEqual(correction['from_species']['id'], self.lettuce.id)
        self.assertEqual(correction['to_species']['id'], self.romaine.id)
        self.assertEqual(correction['resulting_name'], 'Romaine lettuce (Little Gem)')
        self.assertEqual(review.data['status'], 'approvable')

        [approved] = self._confirm_all(session, proposal.package)
        self.assertEqual(approved.data['approved'], 1, approved.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.romaine.id)
        self.assertEqual(self.entry.name, 'Romaine lettuce')
        self.assertEqual(self.entry.variety, 'Little Gem')
        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.action, PublicCropRevision.ACTION_SPECIES_RELINKED)
        self.assertEqual(revision.created_by, self.second_moderator)
        self.assertEqual(revision.prepared_by, self.moderator)
        self.assertEqual(revision.origin_api_token_prefix, token.token_prefix)

    def test_variety_move_still_answers_403_for_moderators(self) -> None:
        _token, client = self._token(self.moderator)

        response = self._relink(
            client, {'crop_species': self.romaine.id, 'variety': 'Little Gem Pearl'},
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(response.data['code'], 'public_crop_identity_admin_required')
        self.assertFalse(PublicCropChangeProposal.objects.exists())

    def test_superuser_variety_move_is_prepared_and_needs_its_own_decision(self) -> None:
        _token, client = self._token(self.superuser)

        response = self._relink(
            client, {'crop_species': self.romaine.id, 'variety': 'Little Gem Pearl'},
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        proposal = PublicCropChangeProposal.objects.get()
        [result] = self._confirm_all(self._session(self.moderator), proposal.package)
        self.assertEqual(
            self._outcomes(result)[proposal.pk], ('skipped', 'identity_change'),
        )
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.variety, 'Little Gem')

    def test_entry_changed_since_preparing_is_left_with_a_conflict(self) -> None:
        _token, client = self._token(self.moderator)
        self._relink(client, {'crop_species': self.romaine.id})
        proposal = PublicCropChangeProposal.objects.get()
        update_public_crop_directly(
            public_crop=self.entry, user=self.superuser, data={'variety': 'Little Gem Cos'},
        )

        [result] = self._confirm_all(self._session(self.second_moderator), proposal.package)

        self.assertEqual(self._outcomes(result)[proposal.pk], ('skipped', 'conflict'))
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.lettuce.id)

    def test_relink_requires_base_version(self) -> None:
        _token, client = self._token(self.moderator)

        response = client.post(
            f'{PUBLIC_CROPS}{self.entry.id}/relink-species/',
            {'crop_species': self.romaine.id}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'base_version_required')

    def test_superuser_direct_token_still_relinks_live(self) -> None:
        _token, client = self._token(self.superuser, prepare=False, direct=True)

        response = self._relink(client, {'crop_species': self.romaine.id})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.crop_species_id, self.romaine.id)


class PackageConfirmationTests(PreparedChangesTestCase):
    def test_package_of_more_than_fifty_changes_is_confirmed_in_one_step(self) -> None:
        _token, client = self._token(self.moderator)
        entries = [self._entry(f'Batch {index}') for index in range(55)]
        for entry in entries:
            self._patch(client, {'notes': 'Sow in rows'}, entry=entry)
        package = PublicCropChangePackage.objects.get()
        self.assertEqual(package.proposals.count(), 55)

        responses = self._confirm_all(self._session(self.moderator), package)

        self.assertEqual(sum(response.data['approved'] for response in responses), 55)
        self.assertEqual(
            PublicCrop.objects.filter(pk__in=[e.pk for e in entries], notes='Sow in rows').count(),
            55,
        )
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_CONFIRMED)
        self.assertEqual(package.completed_by, self.moderator)
        # The next change starts a new package.
        self._patch(client, {'notes': 'Next round'})
        self.assertEqual(PublicCropChangePackage.objects.count(), 2)

    def test_mixed_package_applies_the_valid_changes_and_leaves_the_others(self) -> None:
        _token, client = self._token(self.moderator)
        valid_entry = self._entry('Valid')
        stale_entry = self._entry('Stale')
        self._patch(client, {'notes': 'Valid change'}, entry=valid_entry)
        self._patch(client, {'growth_duration_days': 60}, entry=stale_entry)
        self._patch(client, {'germination_temperature_optimal_min_c': 12.0}, entry=self.general)
        update_public_crop_directly(
            public_crop=stale_entry, user=self.second_moderator,
            data={'growth_duration_days': 48},
        )
        package = PublicCropChangePackage.objects.get()
        by_entry = {proposal.public_crop_id: proposal.pk for proposal in package.proposals.all()}

        [result] = self._confirm_all(self._session(self.second_moderator), package)

        outcomes = self._outcomes(result)
        self.assertEqual(outcomes[by_entry[valid_entry.pk]], ('approved', None))
        self.assertEqual(outcomes[by_entry[stale_entry.pk]], ('skipped', 'conflict'))
        self.assertEqual(outcomes[by_entry[self.general.pk]], ('skipped', 'protected'))
        self.assertEqual((result.data['approved'], result.data['skipped']), (1, 2))
        valid_entry.refresh_from_db()
        self.assertEqual(valid_entry.notes, 'Valid change')
        # Left changes stay listed in their package for a decision of their own.
        listing = self._session(self.second_moderator).get(PACKAGES)
        [row] = listing.data['results']
        self.assertEqual(row['pending_count'], 2)
        self.assertEqual(row['confirmed_count'], 1)

    def test_a_deselected_change_stays_pending(self) -> None:
        _token, client = self._token(self.moderator)
        first, second = self._entry('First'), self._entry('Second')
        self._patch(client, {'notes': 'Take'}, entry=first)
        self._patch(client, {'notes': 'Leave'}, entry=second)
        package = PublicCropChangePackage.objects.get()
        take = package.proposals.get(public_crop=first)

        response = self._session(self.moderator).post(
            BULK_APPROVE,
            {'items': [self._item(take)], 'complete_package': package.pk}, format='json',
        )

        self.assertEqual(response.data['approved'], 1, response.data)
        self.assertEqual(
            package.proposals.get(public_crop=second).status,
            PublicCropChangeProposal.STATUS_PENDING,
        )
        # The package stays open with the change that was left.
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_OPEN)
        listed = self._session(self.second_moderator).get(PACKAGES).data
        self.assertEqual([row['id'] for row in listed['results']], [package.pk])

    def test_preparer_may_confirm_own_package_and_hears_nothing(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Own package'})
        package = PublicCropChangePackage.objects.get()

        [result] = self._confirm_all(self._session(self.moderator), package)

        self.assertEqual(result.data['approved'], 1, result.data)
        self.assertFalse(
            Notification.objects.filter(recipient=self.moderator).exists(),
        )

    def test_version_history_names_token_preparer_and_confirmer(self) -> None:
        token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Named change'})
        package = PublicCropChangePackage.objects.get()
        self._confirm_all(self._session(self.second_moderator), package)
        self.entry.refresh_from_db()

        revision = self.entry.revisions.get(version=self.entry.version)
        self.assertEqual(revision.created_by, self.second_moderator)
        self.assertEqual(revision.prepared_by, self.moderator)
        self.assertEqual(revision.origin_api_token_prefix, token.token_prefix)
        self.assertTrue(revision.origin_api)
        history = self._session(self.second_moderator).get(
            f'{PUBLIC_CROPS}{self.entry.id}/versions/',
        )
        latest = next(row for row in history.data if row['version'] == self.entry.version)
        self.assertEqual(latest['created_by_label'], 'Second Look')
        self.assertEqual(latest['prepared_by_label'], 'Library Team')
        self.assertEqual(latest['origin_api_token_prefix'], token.token_prefix)
        public = self._session(self.member).get(f'{PUBLIC_CROPS}{self.entry.id}/versions/')
        public_latest = next(row for row in public.data if row['version'] == self.entry.version)
        self.assertIsNone(public_latest['prepared_by_label'])
        self.assertIsNone(public_latest['origin_api_token_prefix'])
        # Confirmed changes are no direct publications.
        self.assertFalse(
            PublicCropChangeProposal.objects.filter(
                status=PublicCropChangeProposal.STATUS_LIVE,
            ).exists(),
        )

    def test_preparer_discards_the_remaining_changes_only(self) -> None:
        _token, client = self._token(self.moderator)
        first, second = self._entry('First'), self._entry('Second')
        self._patch(client, {'notes': 'Confirmed'}, entry=first)
        self._patch(client, {'notes': 'Discarded'}, entry=second)
        package = PublicCropChangePackage.objects.get()
        confirmed = package.proposals.get(public_crop=first)
        self._session(self.second_moderator).post(
            BULK_APPROVE, {'items': [self._item(confirmed)]}, format='json',
        )

        other = self._session(self.second_moderator).post(f'{PACKAGES}{package.pk}/discard/')
        own = self._session(self.moderator).post(f'{PACKAGES}{package.pk}/discard/')

        self.assertEqual(other.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(own.status_code, status.HTTP_200_OK, own.data)
        self.assertEqual(own.data['withdrawn'], 1)
        confirmed.refresh_from_db()
        self.assertEqual(confirmed.status, PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(
            package.proposals.get(public_crop=second).status,
            PublicCropChangeProposal.STATUS_WITHDRAWN,
        )
        first.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual((first.notes, second.notes), ('Confirmed', 'Compact heads'))
        package.refresh_from_db()
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_DISCARDED)
        self.assertEqual(self._session(self.moderator).get(PACKAGES).data['results'], [])

    def test_pending_queue_lists_packaged_changes_only_in_their_package(self) -> None:
        _token, client = self._token(self.moderator)
        _ordinary, ordinary_client = self._token(self.moderator, prepare=False, name='Ordinary')
        self._patch(client, {'notes': 'Prepared'})
        self._patch(ordinary_client, {'notes': 'Ordinary'}, entry=self._entry('Other'))
        session = self._session(self.second_moderator)
        url = f'{PUBLIC_CROPS}pending-change-proposals/'

        everything = session.get(url)
        without = session.get(url, {'without_packages': '1'})
        packages = session.get(PACKAGES)

        self.assertEqual(everything.data['count'], 2)
        self.assertEqual(without.data['count'], 1)
        self.assertIsNone(without.data['results'][0]['package'])
        [row] = packages.data['results']
        self.assertEqual(row['token_name'], 'Lettuce split')
        self.assertEqual(row['prepared_by_label'], 'Library Team')
        self.assertFalse(row['is_mine'])
        self.assertEqual(len(row['proposals']), 1)
        self.assertTrue(self._session(self.moderator).get(PACKAGES).data['results'][0]['is_mine'])


class PackageCompletionTests(PreparedChangesTestCase):
    """``complete_package`` is bound to its batch; a package closes once nothing waits."""

    def _notification(self) -> Notification:
        return Notification.objects.get(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
            recipient=self.second_moderator,
        )

    def test_complete_package_is_refused_for_items_of_another_package(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Mine'})
        package = PublicCropChangePackage.objects.get()
        _other_token, other_client = self._token(self.second_moderator)
        self._patch(other_client, {'notes': 'Theirs'}, entry=self._entry('Theirs'))
        foreign = PublicCropChangeProposal.objects.exclude(package=package).get()
        ordinary_entry = self._entry('Ordinary')
        ordinary = PublicCropChangeProposal.objects.create(
            public_crop=ordinary_entry,
            kind=PublicCropChangeProposal.KIND_EDIT,
            proposed_data={'notes': 'Ordinary'},
            proposed_by=self.member,
            **edit_proposal_base(ordinary_entry, {'notes': 'Ordinary'}),
        )

        for proposal in (foreign, ordinary):
            with self.subTest(proposal=proposal.pk):
                response = self._session(self.superuser).post(
                    BULK_APPROVE,
                    {'items': [self._item(proposal)], 'complete_package': package.pk},
                    format='json',
                )
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['code'], 'complete_package_mismatch')
                proposal.refresh_from_db()
                self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_OPEN)

    def test_a_change_sent_during_the_review_keeps_the_package_open_and_signalled(self) -> None:
        _token, client = self._token(self.moderator)
        reviewed_entry = self._entry('Reviewed')
        self._patch(client, {'notes': 'Reviewed'}, entry=reviewed_entry)
        package = PublicCropChangePackage.objects.get()
        reviewed = package.proposals.get()
        item = self._item(reviewed)
        # The token sends another change after the moderator opened "Review all".
        late_entry = self._entry('Late')
        self._patch(client, {'notes': 'Late'}, entry=late_entry)
        late = package.proposals.get(public_crop=late_entry)

        response = self._session(self.second_moderator).post(
            BULK_APPROVE, {'items': [item], 'complete_package': package.pk}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['approved'], 1)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_OPEN)
        notification = self._notification()
        self.assertFalse(notification.is_read)
        self.assertEqual(notification.context['count'], 1)
        # The token's next change joins the same package.
        self._patch(client, {'notes': 'Later still'}, entry=self._entry('Later'))
        self.assertEqual(PublicCropChangePackage.objects.count(), 1)

        # Deciding the last waiting changes one by one closes the package.
        for proposal in package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING):
            proposal.refresh_from_db()
            self._session(self.second_moderator).post(
                f'{PUBLIC_CROPS}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
                {}, format='json',
            )
        late.refresh_from_db()
        self.assertEqual(late.status, PublicCropChangeProposal.STATUS_REJECTED)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_CONFIRMED)
        self.assertTrue(self._notification().is_read)

    def test_a_fully_confirmed_package_closes_and_its_notification_is_read(self) -> None:
        token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Only'})
        package = PublicCropChangePackage.objects.get()

        self._confirm_all(self._session(self.second_moderator), package)

        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_by, self.second_moderator)
        self.assertTrue(self._notification().is_read)
        self._patch(client, {'notes': 'Next'}, entry=self._entry('Next'))
        self.assertEqual(
            PublicCropChangePackage.objects.filter(
                api_token=token, status=PublicCropChangePackage.STATUS_OPEN,
            ).count(),
            1,
        )
        self.assertEqual(PublicCropChangePackage.objects.count(), 2)

    def _reject(self, proposal: PublicCropChangeProposal) -> Any:
        return self._session(self.second_moderator).post(
            f'{PUBLIC_CROPS}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reject/',
            {}, format='json',
        )

    def _closed_by_rejection(self) -> tuple[PublicCropChangePackage, Any, Any]:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Rejected'})
        package = PublicCropChangePackage.objects.get()
        proposal = package.proposals.get()
        rejected = self._reject(proposal)
        self.assertEqual(rejected.status_code, status.HTTP_200_OK, rejected.data)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_EMPTY)
        self.assertTrue(self._notification().is_read)
        proposal.refresh_from_db()
        return package, proposal, rejected

    def _assert_signalled_again(self, package: PublicCropChangePackage) -> None:
        notification = self._notification()
        self.assertFalse(notification.is_read)
        self.assertEqual(notification.context['count'], 1)
        listed = self._session(self.second_moderator).get(PACKAGES).data
        self.assertEqual([row['id'] for row in listed['results']], [package.pk])

    def test_undoing_the_rejection_that_closed_a_package_signals_it_again(self) -> None:
        package, proposal, rejected = self._closed_by_rejection()

        undone = self._session(self.second_moderator).post(
            f'{PUBLIC_CROPS}{proposal.public_crop_id}/change-proposals/{proposal.pk}/undo-reject/',
            {'undo_token': rejected.data['rejection_undo']['token']}, format='json',
        )

        self.assertEqual(undone.status_code, status.HTTP_200_OK, undone.data)
        self._assert_signalled_again(package)
        # Deciding it again closes the signal again.
        proposal.refresh_from_db()
        self._reject(proposal)
        self.assertTrue(self._notification().is_read)

    def test_reopening_the_rejection_that_closed_a_package_signals_it_again(self) -> None:
        package, proposal, _rejected = self._closed_by_rejection()

        reopened = self._session(self.second_moderator).post(
            f'{PUBLIC_CROPS}{proposal.public_crop_id}/change-proposals/{proposal.pk}/reopen/',
            {}, format='json',
        )

        self.assertEqual(reopened.status_code, status.HTTP_200_OK, reopened.data)
        self._assert_signalled_again(package)

    def test_withdrawing_the_last_change_completes_the_package_as_empty(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Withdrawn'})
        package = PublicCropChangePackage.objects.get()
        proposal = package.proposals.get()

        response = self._session(self.moderator).post(
            f'{API}/public-crops/my-contributions/{proposal.pk}/withdraw/', {}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_EMPTY)
        self.assertIsNone(package.completed_by)
        self.assertTrue(self._notification().is_read)

    def test_no_notification_is_rebuilt_for_a_deleted_preparer(self) -> None:
        _token, client = self._token(self.moderator)
        for variety in ('One', 'Two'):
            self._patch(client, {'notes': 'Batch'}, entry=self._entry(variety))
        package = PublicCropChangePackage.objects.get()
        now = timezone.now()
        User.objects.filter(pk=self.moderator.pk).update(is_active=False)
        finalize_account_deletion(deletion=AccountDeletionRequest.objects.create(
            user=self.moderator,
            deletion_requested_at=now - timedelta(days=15),
            scheduled_deletion_at=now - timedelta(days=1),
        ))
        package_notifications = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE, target_id=package.pk,
        )
        self.assertFalse(package_notifications.exists())

        rejected = self._reject(package.proposals.order_by('pk').first())

        self.assertEqual(rejected.status_code, status.HTTP_200_OK, rejected.data)
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_OPEN)
        self.assertFalse(package_notifications.exists())

    def test_a_stale_package_with_a_confirmed_change_closes_as_confirmed(self) -> None:
        token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Decided unsettled'})
        stale = PublicCropChangePackage.objects.get()
        # A decision whose settle never ran (e.g. it failed after the commit).
        stale.proposals.update(status=PublicCropChangeProposal.STATUS_APPROVED)

        self._patch(client, {'notes': 'Next'}, entry=self._entry('Next'))

        stale.refresh_from_db()
        self.assertEqual(stale.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(stale.completed_reason, PublicCropChangePackage.COMPLETED_CONFIRMED)
        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
                target_id=stale.pk, is_read=False,
            ).exists(),
        )
        fresh = PublicCropChangePackage.objects.get(
            api_token=token, status=PublicCropChangePackage.STATUS_OPEN,
        )
        self.assertNotEqual(fresh.pk, stale.pk)

    def test_withdrawing_the_entry_settles_the_package_of_its_prepared_change(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'On a withdrawn entry'})
        package = PublicCropChangePackage.objects.get()

        response = self._session(self.member).post(
            f'{PUBLIC_CROPS}{self.entry.id}/remove/', {}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            package.proposals.get().status, PublicCropChangeProposal.STATUS_CLOSED,
        )
        package.refresh_from_db()
        self.assertEqual(package.status, PublicCropChangePackage.STATUS_COMPLETED)
        self.assertEqual(package.completed_reason, PublicCropChangePackage.COMPLETED_EMPTY)
        self.assertTrue(self._notification().is_read)

    def test_session_only_check_refuses_every_token(self) -> None:
        from rest_framework.request import Request
        from rest_framework.test import APIRequestFactory, force_authenticate

        from farm.crops.views.public import PublicCropViewSet

        token, _client = self._token(self.moderator)
        request = APIRequestFactory().get(PACKAGES)
        force_authenticate(request, user=self.moderator, token=token)
        drf_request = Request(request)

        refused = PublicCropViewSet._session_moderator_required_response(drf_request)
        session = APIRequestFactory().get(PACKAGES)
        force_authenticate(session, user=self.moderator)
        self.assertIsNone(
            PublicCropViewSet._session_moderator_required_response(
                Request(session),
            ),
        )

        self.assertIsNotNone(refused)
        self.assertEqual(refused.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(refused.data['code'], 'session_required')


class PackageNotificationTests(PreparedChangesTestCase):
    def test_one_notification_per_package_and_none_for_the_preparer(self) -> None:
        _token, client = self._token(self.moderator)

        for variety in ('One', 'Two', 'Three'):
            self._patch(client, {'notes': 'Batch'}, entry=self._entry(variety))

        package = PublicCropChangePackage.objects.get()
        rows = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
        )
        self.assertEqual(
            sorted(rows.values_list('recipient__username', flat=True)),
            ['lib-admin', 'lib-mod-2'],
        )
        self.assertEqual(rows.get(recipient=self.second_moderator).context['count'], 3)
        self.assertEqual(rows.get(recipient=self.second_moderator).target_id, package.pk)
        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED,
            ).exists(),
        )

    def test_confirming_marks_the_package_notification_read_and_tells_nobody(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Batch'})
        package = PublicCropChangePackage.objects.get()

        self._confirm_all(self._session(self.second_moderator), package)

        self.assertFalse(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE, is_read=False,
            ).exists(),
        )
        self.assertFalse(Notification.objects.filter(recipient=self.moderator).exists())


class PackagePrivacyTests(PreparedChangesTestCase):
    def test_export_lists_own_packages_and_deletion_clears_the_label(self) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Exported'})
        package = PublicCropChangePackage.objects.get()

        exported = build_personal_data_export(self.moderator)['public_library_change_packages']
        self.assertEqual([row['id'] for row in exported], [package.pk])
        self.assertEqual(exported[0]['token_name'], 'Lettuce split')
        self.assertEqual(
            build_personal_data_export(self.second_moderator)['public_library_change_packages'],
            [],
        )

        change_packages.erase_account_from_change_packages(self.moderator.pk)
        package.refresh_from_db()
        self.assertEqual(package.token_name, '')

    def test_account_deletion_removes_the_package_notifications_naming_the_preparer(
        self,
    ) -> None:
        _token, client = self._token(self.moderator)
        self._patch(client, {'notes': 'Deleted later'})
        package = PublicCropChangePackage.objects.get()
        notifications = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
        )
        self.assertTrue(notifications.exists())
        # Another preparer's package notification is not touched.
        _other_token, other_client = self._token(self.second_moderator)
        self._patch(other_client, {'notes': 'Kept'}, entry=self._entry('Kept'))
        other_package = PublicCropChangePackage.objects.exclude(pk=package.pk).get()

        now = timezone.now()
        User.objects.filter(pk=self.moderator.pk).update(is_active=False)
        deletion = AccountDeletionRequest.objects.create(
            user=self.moderator,
            deletion_requested_at=now - timedelta(days=15),
            scheduled_deletion_at=now - timedelta(days=1),
        )
        self.assertIsNotNone(finalize_account_deletion(deletion=deletion))

        package.refresh_from_db()
        self.assertEqual(package.token_name, '')
        self.assertIsNone(package.prepared_by_id)
        self.assertFalse(notifications.filter(target_id=package.pk).exists())
        self.assertTrue(notifications.filter(target_id=other_package.pk).exists())
        # The prepared change itself stays in the queue for a decision.
        self.assertTrue(
            package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING).exists(),
        )

    def test_empty_packages_are_purged(self) -> None:
        token, _client = self._token(self.moderator)
        empty = PublicCropChangePackage.objects.create(
            prepared_by=self.moderator, api_token=token, token_name='Empty',
        )
        PublicCropChangePackage.objects.filter(pk=empty.pk).update(
            updated_at=timezone.now() - timedelta(days=2),
        )

        self.assertEqual(change_packages.purge_empty_packages(), 1)
        self.assertFalse(PublicCropChangePackage.objects.exists())
