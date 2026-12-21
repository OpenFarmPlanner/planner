"""Token and MCP responses never carry member email addresses (#2746).

A project API token or an MCP connection hands project data to an external
client, and from there to an AI provider. The person who connected the client
agreed to that, the other project members did not, so responses to such
credentials identify members by display name only. The browser session keeps
the full user object.
"""

from __future__ import annotations

import json
from datetime import date
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.files.base import ContentFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from accounts.models import AccountTrustProfile
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.common.serializer_fields import AuditUserSerializer
from farm.mcp.registry import MCP_TOOL_SPECS, McpToolSpec
from farm.models import (
    Bed,
    Crop,
    CropCompanion,
    CropImportDraft,
    CropSpeciesChange,
    CropSupplierData,
    CropTaskTemplate,
    EntityRevision,
    Field,
    Location,
    McpOAuthAccessToken,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    Season,
    SeedPackage,
    Supplier,
    Task,
)
from farm.services import public_crop_proposals
from farm.services.crop_species_changes import sync_change_entries
from farm.tests.mcp_helpers import create_mcp_client, create_mcp_grant

User = get_user_model()

API = '/openfarmplanner/api'
MCP_URL = f'{API}/mcp/'

QUIET_EMAIL = 'quiet.member@members-privacy.example'
NAMED_EMAIL = 'hanna.named@members-privacy.example'
OWNER_EMAIL = 'token.owner@members-privacy.example'
MODERATOR_EMAIL = 'library.moderator@members-privacy.example'
ADMIN_EMAIL = 'library.superuser@members-privacy.example'
MEMBER_EMAILS = (QUIET_EMAIL, NAMED_EMAIL, OWNER_EMAIL, MODERATOR_EMAIL, ADMIN_EMAIL)
# Usernames are derived from the address local part, so they count as leaks too.
QUIET_USERNAME = 'quiet_member_a1b2c3d4'
# The sync preview reads `public_crop_id` from the query string, which its MCP tool
# schema does not declare, so over MCP it answers 400; REST passes it and is populated.
TOOLS_NEEDING_UNDECLARED_QUERY_ARGUMENT = frozenset({'preview_crop_public_sync'})


def _assert_no_member_identity(testcase: APITestCase, payload: str, where: str) -> None:
    lowered = payload.lower()
    for email in MEMBER_EMAILS:
        testcase.assertNotIn(email, lowered, f'{where} exposes {email}')
    testcase.assertNotIn('members-privacy.example', lowered, f'{where} exposes an address domain')
    testcase.assertNotIn(QUIET_USERNAME, lowered, f'{where} exposes a member username')


class TokenMemberPrivacyCase(APITestCase):
    """Project with members that have authored data of every token-readable kind."""

    @classmethod
    def setUpTestData(cls) -> None:
        cls.owner = User.objects.create_user(
            username='token_owner_aa11bb22', email=OWNER_EMAIL, password='pw',
            first_name='Olga', last_name='Owner',
        )
        cls.quiet = User.objects.create_user(
            username=QUIET_USERNAME, email=QUIET_EMAIL, password='pw',
        )
        cls.named = User.objects.create_user(
            username='hanna_named_e5f6a7b8', email=NAMED_EMAIL, password='pw',
            first_name='Hanna', last_name='Named',
        )
        cls.moderator = User.objects.create_user(
            username='library_moderator_c1', email=MODERATOR_EMAIL, password='pw',
            first_name='Mona', last_name='Mod',
        )
        grant_public_library_moderator_access(cls.moderator)
        cls.superuser = User.objects.create_user(
            username='library_superuser_d1', email=ADMIN_EMAIL, password='pw',
            first_name='Sven', last_name='Super', is_superuser=True, is_staff=True,
        )
        AccountTrustProfile.objects.update_or_create(
            user=cls.quiet, defaults={'trust_level': AccountTrustProfile.TRUST_NEW},
        )

        cls.project = Project.objects.create(name='Privacy Farm', slug='privacy-farm')
        for user in (cls.owner, cls.quiet, cls.named, cls.moderator, cls.superuser):
            ProjectMembership.objects.create(
                user=user, project=cls.project, role=ProjectMembership.ROLE_ADMIN,
            )

        cls.season = Season.objects.create(
            project=cls.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        cls.location = Location.objects.create(project=cls.project, name='North')
        cls.field = Field.objects.create(project=cls.project, location=cls.location, name='F1')
        cls.bed = Bed.objects.create(
            project=cls.project, field=cls.field, name='Bed 1', length_m=20, width_m=0.75,
        )
        cls.crop = Crop.objects.create(
            project=cls.project, name='Carrot', variety='Nantes', growth_duration_days=90,
        )
        cls.other_crop = Crop.objects.create(
            project=cls.project, name='Leek', variety='Bleu', growth_duration_days=120,
        )
        cls.supplier = Supplier.objects.create(project=cls.project, name='Seeds Inc')
        cls.supplier_data = CropSupplierData.objects.create(
            project=cls.project, crop=cls.crop, supplier=cls.supplier,
        )
        cls.seed_package = SeedPackage.objects.create(
            project=cls.project, crop=cls.crop, size_value=5, size_unit='grams',
        )
        cls.companion = CropCompanion.objects.create(
            project=cls.project, crop=cls.crop, companion_crop=cls.other_crop,
            kind=CropCompanion.KIND_GOOD,
        )
        cls.template = CropTaskTemplate.objects.create(
            project=cls.project, crop=cls.crop, title='Hoe', reference_event='planting',
        )
        cls.plan = PlantingPlan.objects.create(
            project=cls.project, season=cls.season, crop=cls.crop, bed=cls.bed,
            planting_date=date(2026, 4, 15), harvest_date=date(2026, 7, 14),
            created_by=cls.quiet, updated_by=cls.named,
            rotation_conflict_accepted_by=cls.quiet,
            rotation_conflict_accepted_at=timezone.now(),
        )
        cls.task = Task.objects.create(
            project=cls.project, season=cls.season, planting_plan=cls.plan, crop=cls.crop,
            title='Weed', assigned_to=cls.quiet,
        )
        cls.note = NoteAttachment(
            project=cls.project, planting_plan=cls.plan, caption='Photo',
            created_by=cls.quiet, updated_by=cls.named,
        )
        cls.note.image.save('note.png', ContentFile(b'png'), save=False)
        cls.note.save()
        cls.draft = CropImportDraft.objects.create(
            project=cls.project, created_by=cls.quiet, checksum='0' * 64,
            expires_at=timezone.now() + timezone.timedelta(hours=1),
        )

        species, _ = CropSpecies.objects.get_or_create(
            name='Karotte', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        cls.public_crop = PublicCrop.objects.create(
            name='Karotte', variety='Nantaise', crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED, created_by=cls.quiet, version=1,
            published_at=timezone.now(), growth_duration_days=80,
        )
        cls.linked_crop = Crop.objects.create(
            project=cls.project, name='Karotte', variety='Nantaise', growth_duration_days=80,
            source_public_crop=cls.public_crop,
        )
        cls.proposal = PublicCropChangeProposal.objects.create(
            public_crop=cls.public_crop, source_project=cls.project,
            kind=PublicCropChangeProposal.KIND_EDIT, summary='Update',
            proposed_data={'notes': 'More detail'}, proposed_by=cls.quiet,
            **public_crop_proposals.edit_proposal_base(cls.public_crop, ['notes']),
        )
        # A crop species change drafted by a member without a public name (#2762).
        swap_target, _ = CropSpecies.objects.get_or_create(
            name='Möhre', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        cls.species_change = CropSpeciesChange.objects.create(
            change_type=CropSpeciesChange.TYPE_SWAP, created_by=cls.quiet,
        )
        cls.species_change.input_species.set([species])
        cls.species_change.output_species.set([swap_target])
        sync_change_entries(cls.species_change)
        cls.decided_proposal = PublicCropChangeProposal.objects.create(
            public_crop=cls.public_crop, source_project=cls.project,
            kind=PublicCropChangeProposal.KIND_EDIT, summary='Older update',
            proposed_data={'notes': 'Older'}, proposed_by=cls.quiet,
            status=PublicCropChangeProposal.STATUS_REJECTED, review_note='Needs a source',
            reviewed_by=cls.moderator, reviewed_at=timezone.now(),
            **public_crop_proposals.edit_proposal_base(cls.public_crop, ['notes']),
        )

    def setUp(self) -> None:
        cache.clear()
        # Real session requests by the members leave revision rows whose actor
        # label is the address of a member without a display name.
        member = APIClient()
        member.force_authenticate(user=self.quiet)
        member.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        created = member.post(
            f'{API}/crops/',
            {'name': 'Beetroot', 'variety': 'Chioggia', 'growth_duration_days': 60},
            format='json',
        )
        assert created.status_code == 201, created.content
        self.member_crop_id = created.json()['id']
        patched = member.patch(
            f'{API}/crops/{self.member_crop_id}/', {'notes': 'Edited'}, format='json',
        )
        assert patched.status_code == 200, patched.content

    def _token_client(
        self, *, user: Any, scope: str = ProjectApiToken.SCOPE_READ, **options: bool,
    ) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=user, project=self.project, name='privacy', scope=scope, **options,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _oauth_client(self, *, user: Any) -> APIClient:
        grant = create_mcp_grant(
            user=user,
            projects={self.project: ProjectApiToken.SCOPE_READ},
            client=create_mcp_client('Privacy Client'),
        )
        _token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _tool_arguments(self, spec: McpToolSpec) -> dict[str, Any]:
        """Arguments that make ``spec`` return populated data of this fixture."""
        by_name: dict[str, dict[str, Any]] = {
            'get_crop': {'id': self.crop.pk},
            'preview_crop_delete': {'id': self.crop.pk},
            'get_crop_history': {'id': self.member_crop_id},
            'check_crop_duplicate': {'name': 'Carrot'},
            'get_crop_import_draft': {'draft_id': str(self.draft.pk)},
            'get_public_crop': {'id': self.public_crop.pk},
            'preview_public_crop_import': {'id': self.public_crop.pk},
            'get_season': {'id': self.season.pk},
            'get_location': {'id': self.location.pk},
            'get_field': {'id': self.field.pk},
            'get_bed': {'id': self.bed.pk},
            'get_planting_plan': {'id': self.plan.pk},
            'suggest_beds': {
                'crop_id': self.crop.pk, 'planting_date': '2026-05-01', 'end_date': '2026-08-01',
            },
            'check_crop_rotation': {
                'bed_id': self.bed.pk, 'crop_id': self.crop.pk, 'planting_date': '2026-05-01',
                'end_date': '2026-08-01',
            },
            'check_timing_windows': {'crop_id': self.crop.pk, 'planting_date': '2026-05-01'},
            'get_task': {'id': self.task.pk},
            'get_supplier': {'id': self.supplier.pk},
            'get_crop_supplier_data': {'id': self.supplier_data.pk},
            'get_seed_package': {'id': self.seed_package.pk},
            'get_crop_companion': {'id': self.companion.pk},
            'get_crop_task_template': {'id': self.template.pk},
            'get_plant_family': {'id': self._plant_family_id()},
            'preview_crop_public_sync': {
                'id': self.linked_crop.pk, 'public_crop_id': self.public_crop.pk,
            },
            'preview_crop_public_update': {'id': self.linked_crop.pk},
            'preview_crop_publish_public': {'id': self.linked_crop.pk},
            'list_public_crop_versions': {'id': self.public_crop.pk},
            'get_crop_species_change': {'id': self.species_change.pk},
            'preview_crop_species_change': {'id': self.species_change.pk},
            'get_moderation_queue_item': {'id': self.proposal.pk},
            'get_my_contribution': {'id': self.proposal.pk},
            'get_project_contribution': {'id': self.proposal.pk},
        }
        if spec.name in by_name:
            return by_name[spec.name]
        self.assertEqual(spec.path_params, (), f'{spec.name} needs fixture arguments')
        return {}

    def _plant_family_id(self) -> str:
        from crops.models import PlantFamily
        return PlantFamily.objects.order_by('botanical_name').values_list(
            'botanical_name', flat=True,
        ).first()

    def _read_specs(self) -> list[McpToolSpec]:
        return [spec for spec in MCP_TOOL_SPECS if spec.method == 'get']

    def _client_for(self, spec: McpToolSpec, *, oauth: bool = False) -> APIClient:
        if spec.requires_library_direct_edit:
            return self._token_client(
                user=self.superuser, scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=True,
            )
        if spec.requires_library_moderation_read:
            return self._token_client(user=self.moderator, library_moderation_read=True)
        # Contributions are listed for their proposer.
        own_contribution_tools = {'list_my_contributions', 'get_my_contribution'}
        user = self.quiet if spec.name in own_contribution_tools else self.owner
        return self._oauth_client(user=user) if oauth else self._token_client(user=user)

    def _call_tool(self, client: APIClient, spec: McpToolSpec) -> str:
        response = client.post(
            MCP_URL,
            {
                'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                'params': {'name': spec.name, 'arguments': self._tool_arguments(spec)},
            },
            format='json',
        )
        self.assertEqual(response.status_code, 200, spec.name)
        result = response.json()['result']
        if spec.name not in TOOLS_NEEDING_UNDECLARED_QUERY_ARGUMENT:
            self.assertFalse(result['isError'], f'{spec.name}: {result}')
        return response.content.decode()

    def _call_rest(self, client: APIClient, spec: McpToolSpec) -> str:
        arguments = self._tool_arguments(spec)
        path = spec.path
        for name in spec.path_params:
            path = path.replace(f'{{{name}}}', str(arguments[name]))
        query = {key: value for key, value in arguments.items() if key not in spec.path_params}
        response = client.get(f'/openfarmplanner{path}', query)
        self.assertEqual(response.status_code, 200, f'{spec.name}: {response.content!r}')
        return response.content.decode()

    def test_every_mcp_read_tool_keeps_member_identity_out_of_the_response(self) -> None:
        specs = self._read_specs()
        self.assertGreater(len(specs), 40)
        for spec in specs:
            for oauth in (False, True):
                with self.subTest(tool=spec.name, oauth=oauth):
                    body = self._call_tool(self._client_for(spec, oauth=oauth), spec)
                    _assert_no_member_identity(self, body, f'MCP tool {spec.name}')

    def test_every_rest_read_endpoint_keeps_member_identity_out_of_the_response(self) -> None:
        for spec in self._read_specs():
            with self.subTest(endpoint=spec.path):
                body = self._call_rest(self._client_for(spec), spec)
                _assert_no_member_identity(self, body, f'REST {spec.path}')

    def test_planting_plan_names_authors_without_addresses_for_tokens(self) -> None:
        client = self._token_client(user=self.owner)
        plan = client.get(f'{API}/planting-plans/{self.plan.pk}/').json()
        self.assertEqual(plan['created_by_user'], {
            'id': self.quiet.pk, 'display_name': f'Member #{self.quiet.pk}',
            'display_label': f'Member #{self.quiet.pk}',
        })
        self.assertEqual(plan['updated_by_user'], {
            'id': self.named.pk, 'display_name': 'Hanna Named', 'display_label': 'Hanna Named',
        })
        self.assertEqual(plan['rotation_conflict_accepted_by_user']['id'], self.quiet.pk)
        self.assertNotIn('email', plan['rotation_conflict_accepted_by_user'])

    def test_browser_session_keeps_the_full_audit_user(self) -> None:
        client = APIClient()
        client.force_authenticate(user=self.owner)
        client.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        plan = client.get(f'{API}/planting-plans/{self.plan.pk}/').json()
        self.assertEqual(plan['created_by_user'], {
            'id': self.quiet.pk, 'email': QUIET_EMAIL, 'display_name': QUIET_USERNAME,
            'display_label': f'{QUIET_USERNAME} ({QUIET_EMAIL})',
        })
        self.assertEqual(plan['updated_by_user'], {
            'id': self.named.pk, 'email': NAMED_EMAIL, 'display_name': 'Hanna Named',
            'display_label': f'Hanna Named ({NAMED_EMAIL})',
        })

    def test_crop_history_labels_members_without_addresses_for_tokens(self) -> None:
        url = f'{API}/crops/{self.member_crop_id}/history/'
        token_entries = self._token_client(user=self.owner).get(url).json()
        self.assertTrue(token_entries)
        for entry in token_entries:
            self.assertEqual(entry['history_user'], f'Member #{self.quiet.pk}')
            self.assertEqual(entry['actor_label'], f'Member #{self.quiet.pk}')

        browser = APIClient()
        browser.force_authenticate(user=self.owner)
        browser.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        for entry in browser.get(url).json():
            self.assertEqual(entry['actor_label'], QUIET_EMAIL)

    def test_legacy_history_label_that_is_an_address_is_replaced_for_tokens(self) -> None:
        EntityRevision.objects.filter(entity_type='crop', object_id=self.member_crop_id).update(
            actor_account=None, user_name=NAMED_EMAIL,
        )
        entries = self._token_client(user=self.owner).get(
            f'{API}/crops/{self.member_crop_id}/history/',
        ).json()
        self.assertTrue(entries)
        for entry in entries:
            self.assertEqual(entry['actor_label'], 'Member')

    def test_audit_user_without_a_request_never_carries_the_address(self) -> None:
        data = AuditUserSerializer(self.quiet).data
        self.assertEqual(set(data), {'id', 'display_name', 'display_label'})
        _assert_no_member_identity(self, json.dumps(data), 'AuditUserSerializer without request')

    @pytest.mark.history_guard_exempt(reason='Plans are created directly to vary their authors.')
    def test_token_queries_stay_constant_as_authors_and_history_grow(self) -> None:
        client = self._token_client(user=self.owner)
        history_url = f'{API}/crops/{self.member_crop_id}/history/'

        def count_queries(url: str) -> int:
            with CaptureQueriesContext(connection) as captured:
                self.assertEqual(client.get(url).status_code, 200)
            return len(captured)

        count_queries(f'{API}/planting-plans/')  # warm up per-token and per-process caches
        plans_before = count_queries(f'{API}/planting-plans/')
        history_before = count_queries(history_url)
        for index in range(3):
            PlantingPlan.objects.create(
                project=self.project, season=self.season, crop=self.crop, bed=self.bed,
                planting_date=date(2026, 5, 1 + index), harvest_date=date(2026, 8, 1),
                created_by=self.named, updated_by=self.quiet,
            )
        member = APIClient()
        member.force_authenticate(user=self.named)
        member.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        for note in ('a', 'b', 'c'):
            member.patch(f'{API}/crops/{self.member_crop_id}/', {'notes': note}, format='json')

        self.assertEqual(count_queries(f'{API}/planting-plans/'), plans_before)
        self.assertEqual(count_queries(history_url), history_before)
