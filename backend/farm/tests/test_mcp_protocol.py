"""End-to-end tests for the remote MCP Streamable HTTP server (#952).

Covers MCP protocol handshake, transport/origin hardening, full REST parity
for reads/writes/deletes/bounded imports, superuser library_direct_edit opt-in
parity (#1650/#2404), cross-project denial, and shared throttling (#2376).
"""

from __future__ import annotations

import json
from contextlib import ExitStack, contextmanager
from datetime import date, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone
from rest_framework.settings import api_settings
from rest_framework.test import APIClient, APITestCase
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.throttling import (
    LibraryWriteRateThrottle,
    UserWriteBurstRateThrottle,
    UserWriteRateThrottle,
)
from crops.models import CropSpecies, CropSpeciesTranslation
from farm.agent_api.throttling import ApiTokenReadRateThrottle, LibraryAdminTokenWriteRateThrottle
from farm.mcp.dispatcher import DispatchResult, _build_inner_request
from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    CropGrowingMethod,
    EntityRevision,
    Field,
    Location,
    McpOAuthAccessToken,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropTranslation,
    Season,
    Supplier,
    Task,
)
from farm.services.public_crops import ensure_public_crop_revision
from farm.tests.mcp_helpers import create_mcp_grant

User = get_user_model()

PRODUCTION_THROTTLES = [
    UserWriteBurstRateThrottle,
    UserWriteRateThrottle,
    LibraryWriteRateThrottle,
    LibraryAdminTokenWriteRateThrottle,
    ApiTokenReadRateThrottle,
]


class _FakeClock:
    def __init__(self) -> None:
        self.now = 2_000_000.0

    def __call__(self) -> float:
        return self.now


class McpProtocolTestBase(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(
            username='farm-mcp', email='farm-mcp@example.com', password='pw', is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='other-mcp', email='other-mcp@example.com', password='pw', is_active=True,
        )
        self.project = Project.objects.create(name='Sonnenhof', slug='sonnenhof')
        self.foreign_project = Project.objects.create(name='Fremdhof', slug='fremdhof')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        ProjectMembership.objects.create(
            user=self.other_user, project=self.foreign_project, role='admin',
        )
        self.season = Season.objects.create(
            project=self.project,
            start_date=date(2026, 1, 1),
            end_date=date(2026, 12, 31),
        )
        self.location = Location.objects.create(project=self.project, name='Nordfeld')
        self.field = Field.objects.create(
            project=self.project, location=self.location, name='Parzelle 1',
        )
        self.bed = Bed.objects.create(
            project=self.project, field=self.field, name='Beet 1', length_m=20, width_m=0.75,
        )
        self.crop = Crop.objects.create(
            project=self.project, name='Karotte', variety='Nantaise', growth_duration_days=90,
        )
        self.foreign_crop = Crop.objects.create(
            project=self.foreign_project, name='Geheimkultur', variety='X',
        )
        self.plan = PlantingPlan.objects.create(
            project=self.project,
            season=self.season,
            crop=self.crop,
            bed=self.bed,
            planting_date=date(2026, 4, 15),
            harvest_date=date(2026, 7, 14),
        )
        self.supplier = Supplier.objects.create(project=self.project, name='Bingenheimer')

    def _oauth_client(
        self,
        *,
        scope: str = ProjectApiToken.SCOPE_WRITE,
        user=None,
        project=None,
    ) -> APIClient:
        grant = create_mcp_grant(
            user=user or self.user,
            projects={project or self.project: scope},
        )
        _token, raw_access = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_access}')
        return client

    def _pat_client(
        self,
        *,
        scope: str = ProjectApiToken.SCOPE_WRITE,
        user=None,
        project=None,
        library_direct_edit: bool = False,
    ) -> tuple[APIClient, str]:
        _token, raw = ProjectApiToken.create_token(
            user=user or self.user,
            project=project or self.project,
            name='MCP PAT',
            scope=scope,
            library_direct_edit=library_direct_edit,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client, raw

    def _rpc(
        self,
        client: APIClient,
        method: str,
        params: dict | None = None,
        *,
        msg_id: int | None = 1,
        path: str = '/api/mcp/',
        **extra,
    ):
        payload: dict = {'jsonrpc': '2.0', 'method': method}
        if msg_id is not None:
            payload['id'] = msg_id
        if params is not None:
            payload['params'] = params
        return client.post(path, payload, format='json', **extra)

    def _call_tool(
        self,
        client: APIClient,
        name: str,
        arguments: dict | None = None,
        **extra,
    ):
        return self._rpc(
            client,
            'tools/call',
            {'name': name, 'arguments': arguments or {}},
            **extra,
        )


class McpTransportAndHandshakeTests(McpProtocolTestBase):
    def test_initialize_notifications_ping_and_tools_list(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        init = self._rpc(
            client,
            'initialize',
            {
                'protocolVersion': '2025-06-18',
                'capabilities': {},
                'clientInfo': {'name': 'pytest-mcp', 'version': '1.0'},
            },
            path='/api/mcp',
        )
        self.assertEqual(init.status_code, 200)
        self.assertEqual(init.data['result']['protocolVersion'], '2025-06-18')
        self.assertEqual(init.data['result']['serverInfo']['name'], 'openfarmplanner')
        self.assertEqual(init['MCP-Protocol-Version'], '2025-06-18')

        notif = self._rpc(client, 'notifications/initialized', msg_id=None)
        self.assertEqual(notif.status_code, 202)

        pong = self._rpc(client, 'ping')
        self.assertEqual(pong.status_code, 200)
        self.assertEqual(pong.data['result'], {})

        listed = self._rpc(client, 'tools/list')
        self.assertEqual(listed.status_code, 200)
        tool_names = {tool['name'] for tool in listed.data['result']['tools']}
        self.assertIn('list_crops', tool_names)
        self.assertIn('list_planting_plans', tool_names)
        self.assertNotIn('create_crop', tool_names)
        self.assertNotIn('delete_crop', tool_names)
        self.assertNotIn('import_public_crop', tool_names)
        self.assertNotIn('list_public_crop_versions', tool_names)
        self.assertIn('list_seasons', tool_names)
        self.assertIn('get_season', tool_names)
        self.assertIn('list_public_crops', tool_names)
        self.assertIn('get_public_crop', tool_names)
        self.assertIn('preview_public_crop_import', tool_names)

    def test_origin_content_type_body_limit_and_method_protections(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        # Disallowed origins rejected with 403 (DNS rebinding protection).
        for bad_origin in ('https://evil.example', 'null', 'javascript:alert(1)'):
            res = self._rpc(client, 'ping', HTTP_ORIGIN=bad_origin)
            self.assertEqual(res.status_code, 403, bad_origin)

        # Same-origin is accepted.
        same = self._rpc(client, 'ping', HTTP_ORIGIN='http://testserver')
        self.assertEqual(same.status_code, 200)

        # Non-JSON Content-Type rejected with 415.
        bad_ct = client.post('/api/mcp/', data='not json', content_type='text/plain')
        self.assertEqual(bad_ct.status_code, 415)

        # Oversized body rejected with 413.
        with override_settings(MCP_MAX_REQUEST_BYTES=64):
            oversized = self._rpc(client, 'ping', {'padding': 'x' * 200})
            self.assertEqual(oversized.status_code, 413)

        # Batch JSON array rejected with -32600.
        batch = client.post(
            '/api/mcp/',
            data=json.dumps([{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}]),
            content_type='application/json',
        )
        self.assertEqual(batch.status_code, 400)
        self.assertEqual(batch.data['error']['code'], -32600)

        # Unsupported MCP-Protocol-Version header rejected.
        bad_ver = self._rpc(client, 'ping', HTTP_MCP_PROTOCOL_VERSION='1999-01-01')
        self.assertEqual(bad_ver.status_code, 400)

        # GET and DELETE return 405 with Allow header.
        for method in ('get', 'delete'):
            resp = getattr(client, method)('/api/mcp/')
            self.assertEqual(resp.status_code, 405)
            self.assertIn('POST', resp['Allow'])

    def test_path_traversal_and_malformed_tool_arguments_are_rejected(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        res = self._call_tool(client, 'get_crop', {'id': '../auth/me'})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['error']['code'], -32602)

        unknown = self._call_tool(client, 'nonexistent_tool', {})
        self.assertEqual(unknown.status_code, 200)
        self.assertEqual(unknown.data['error']['code'], -32602)


class McpEndToEndParityTests(McpProtocolTestBase):
    def test_e2e_reads_writes_deletes_imports_and_rest_readback_parity(self) -> None:
        mcp = self._oauth_client(scope=ProjectApiToken.SCOPE_DELETE)
        rest, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)

        # 1. Context & project reads (crops, beds, fields, locations, planting plans, suppliers)
        ctx = self._call_tool(mcp, 'get_agent_context')
        self.assertFalse(ctx.data['result']['isError'])
        self.assertEqual(ctx.data['result']['structuredContent']['project_id'], self.project.id)
        self.assertEqual(ctx.data['result']['structuredContent']['token_scope'], 'delete')

        for tool_name, expected_name in (
            ('list_crops', 'Karotte'),
            ('list_beds', 'Beet 1'),
            ('list_fields', 'Parzelle 1'),
            ('list_locations', 'Nordfeld'),
            ('list_suppliers', 'Bingenheimer'),
        ):
            res = self._call_tool(mcp, tool_name)
            self.assertFalse(res.data['result']['isError'], tool_name)
            names = {row['name'] for row in res.data['result']['structuredContent']['results']}
            self.assertIn(expected_name, names, tool_name)

        plans = self._call_tool(mcp, 'list_planting_plans', {'season_id': self.season.id})
        self.assertFalse(plans.data['result']['isError'])
        plan_ids = [row['id'] for row in plans.data['result']['structuredContent']['results']]
        self.assertEqual(plan_ids, [self.plan.id])

        # 2. Create, edit, and read back crop via REST confirming exact parity.
        created = self._call_tool(
            mcp,
            'create_crop',
            {
                'name': 'Tomate',
                'variety': 'San Marzano',
                'cultivation_types': ['pre_cultivation'],
                'growth_duration_days': 85,
                'seed_requirements': {
                    'pre_cultivation': {'value': 2, 'unit': 'seeds_per_plant'},
                },
            },
        )
        self.assertFalse(created.data['result']['isError'], created.data)
        crop_id = created.data['result']['structuredContent']['id']

        updated = self._call_tool(
            mcp, 'update_crop', {'id': crop_id, 'growth_duration_days': 92, 'notes': 'MCP edit'},
        )
        self.assertFalse(updated.data['result']['isError'])
        self.assertEqual(updated.data['result']['structuredContent']['growth_duration_days'], 92)

        rest_crop = rest.get(f'/api/crops/{crop_id}/')
        self.assertEqual(rest_crop.status_code, 200)
        self.assertEqual(rest_crop.data['name'], 'Tomate')
        self.assertEqual(rest_crop.data['growth_duration_days'], 92)
        self.assertEqual(rest_crop.data['notes'], 'MCP edit')

        # 3. Soft-delete and restore authorized test record.
        deleted = self._call_tool(mcp, 'delete_crop', {'id': crop_id})
        self.assertFalse(deleted.data['result']['isError'])
        self.assertEqual(rest.get(f'/api/crops/{crop_id}/').status_code, 404)

        restored = self._call_tool(mcp, 'undelete_crop', {'id': crop_id})
        self.assertFalse(restored.data['result']['isError'])
        self.assertEqual(rest.get(f'/api/crops/{crop_id}/').status_code, 200)

        # 4. Preview & apply bounded crop + supplier import, then read back via REST.
        preview = self._call_tool(
            mcp,
            'preview_crop_import',
            {
                'source_label': 'mcp-catalogue.csv',
                'items': [
                    {
                        'name': 'Brokkoli',
                        'variety': 'Calabrese',
                        'row_spacing_cm': 50,
                        'supplier_offers': [
                            {
                                'supplier_name': 'Sativa Rheinau',
                                'package_currency': 'EUR',
                                'packages': [
                                    {'size_value': 10, 'size_unit': 'g', 'price': '4.50'},
                                ],
                            },
                        ],
                    },
                ],
            },
        )
        self.assertFalse(preview.data['result']['isError'], preview.data)
        draft_id = preview.data['result']['structuredContent']['draft_id']
        checksum = preview.data['result']['structuredContent']['checksum']

        applied = self._call_tool(
            mcp,
            'apply_crop_import',
            {
                'draft_id': draft_id,
                'confirm': True,
                'checksum': checksum,
                'acknowledge_warnings': True,
            },
        )
        self.assertFalse(applied.data['result']['isError'], applied.data)

        # Idempotent retry returns already_applied=True without duplicating rows.
        retry = self._call_tool(
            mcp,
            'apply_crop_import',
            {
                'draft_id': draft_id,
                'confirm': True,
                'checksum': checksum,
                'acknowledge_warnings': True,
            },
        )
        self.assertFalse(retry.data['result']['isError'])
        self.assertTrue(retry.data['result']['structuredContent']['already_applied'])

        rest_crops = rest.get('/api/crops/')
        brokkoli = next(
            row
            for row in rest_crops.data['results']
            if row['name'] == 'Brokkoli' and row['variety'] == 'Calabrese'
        )
        self.assertEqual(brokkoli['variety'], 'Calabrese')
        self.assertEqual(len(brokkoli['supplier_data']), 1)
        self.assertEqual(brokkoli['supplier_data'][0]['supplier_name'], 'Sativa Rheinau')

        # 500-row import limit enforced identically through MCP (#2378).
        too_many = self._call_tool(
            mcp,
            'preview_crop_import',
            {'items': [{'name': f'Bulk {i}'} for i in range(501)]},
        )
        self.assertTrue(too_many.data['result']['isError'])
        self.assertEqual(too_many.data['result']['structuredContent']['status'], 400)
        self.assertEqual(
            too_many.data['result']['structuredContent']['error']['code'],
            'crop_import_too_many_rows',
        )

    def test_scope_isolation_read_only_and_cross_project_denial(self) -> None:
        read_mcp = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        write_mcp = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)

        # Read token cannot mutate via tools/call even if it guesses the tool name.
        denied_create = self._call_tool(read_mcp, 'create_crop', {'name': 'Blocked'})
        self.assertTrue(denied_create.data['result']['isError'])
        self.assertEqual(denied_create.data['result']['structuredContent']['status'], 403)
        self.assertFalse(Crop.objects.filter(name='Blocked').exists())

        # Write token cannot delete.
        denied_delete = self._call_tool(write_mcp, 'delete_crop', {'id': self.crop.id})
        self.assertTrue(denied_delete.data['result']['isError'])
        self.assertEqual(denied_delete.data['result']['structuredContent']['status'], 403)
        self.crop.refresh_from_db()
        self.assertIsNone(self.crop.deleted_at)

        # Foreign project object ID returns 404; foreign X-Project-Id header returns 403.
        foreign_get = self._call_tool(read_mcp, 'get_crop', {'id': self.foreign_crop.id})
        self.assertTrue(foreign_get.data['result']['isError'])
        self.assertEqual(foreign_get.data['result']['structuredContent']['status'], 404)

        wrong_project = self._call_tool(
            read_mcp,
            'list_crops',
            {},
            HTTP_X_PROJECT_ID=str(self.foreign_project.id),
        )
        self.assertTrue(wrong_project.data['result']['isError'])
        self.assertEqual(wrong_project.data['result']['structuredContent']['status'], 403)


class McpLibraryModerationAndOptInParityTests(McpProtocolTestBase):
    def setUp(self) -> None:
        super().setUp()
        self.user.is_superuser = True
        self.user.save(update_fields=['is_superuser'])
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.species = CropSpecies.objects.create(name='Carrot')
        self.crop.crop_species = self.species
        self.crop.harvest_duration_days = 30
        self.crop.save(update_fields=['crop_species', 'harvest_duration_days'])
        self.public_crop = PublicCrop.objects.create(
            name='Stale Name',
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species,
            created_by=self.other_user,
            growth_duration_days=90,
            harvest_duration_days=30,
        )
        ensure_public_crop_revision(self.public_crop)

    def test_oauth_never_grants_library_direct_edit_and_ordinary_pat_is_moderated(self) -> None:
        oauth_client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        listed = self._rpc(oauth_client, 'tools/list')
        names = {tool['name'] for tool in listed.data['result']['tools']}
        self.assertIn('list_public_crops', names)
        self.assertIn('import_public_crop', names)
        self.assertNotIn('list_public_crop_versions', names)
        self.assertNotIn('relink_public_crop_species', names)

        blocked = self._call_tool(oauth_client, 'list_public_crop_versions', {'id': 1})
        self.assertTrue(blocked.data['result']['isError'])
        self.assertEqual(blocked.data['result']['structuredContent']['status'], 403)

        # Ordinary PAT without opt-in queues publish_public as moderated proposal.
        pat_client, _ = self._pat_client(
            scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=False,
        )
        pub = self._call_tool(
            pat_client,
            'publish_crop_to_public_library',
            {
                'id': self.crop.id,
                'accepted_public_library_terms': True,
                'original_language_code': 'de',
            },
        )
        self.assertFalse(pub.data['result']['isError'], pub.data)
        self.assertEqual(
            pub.data['result']['structuredContent']['operation'], 'pending_moderation',
        )
        self.assertTrue(PublicCropChangeProposal.objects.filter(proposed_by=self.user).exists())

    def test_superuser_direct_edit_pat_parity_via_mcp(self) -> None:
        direct_client, _ = self._pat_client(
            scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=True,
        )
        listed = self._rpc(direct_client, 'tools/list')
        names = {tool['name'] for tool in listed.data['result']['tools']}
        self.assertIn('list_public_crops', names)
        self.assertIn('relink_public_crop_species', names)

        read_lib = self._call_tool(direct_client, 'list_public_crops')
        self.assertFalse(read_lib.data['result']['isError'])

        relink = self._call_tool(
            direct_client,
            'relink_public_crop_species',
            {
                'id': self.public_crop.id,
                'crop_species': self.species.id,
                'base_version': self.public_crop.version,
            },
        )
        self.assertFalse(relink.data['result']['isError'], relink.data)
        self.public_crop.refresh_from_db()
        self.assertEqual(self.public_crop.name, 'Carrot')

        # Revoking superuser immediately revokes direct-edit access on the same token.
        self.user.is_superuser = False
        self.user.save(update_fields=['is_superuser'])
        denied = self._call_tool(
            direct_client, 'list_public_crop_versions', {'id': self.public_crop.id},
        )
        self.assertTrue(denied.data['result']['isError'])
        self.assertEqual(denied.data['result']['structuredContent']['status'], 403)


class McpSeasonAndLibraryTests(McpProtocolTestBase):
    """Season lookup and the crop library for plain read and write connections (#2693)."""

    def setUp(self) -> None:
        super().setUp()
        self.next_season = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.deleted_season = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
            deleted_at=timezone.now(),
        )
        self.foreign_season = Season.objects.create(
            project=self.foreign_project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.next_plan = PlantingPlan.objects.create(
            project=self.project, season=self.next_season, crop=self.crop, bed=self.bed,
            planting_date=date(2027, 4, 15), harvest_date=date(2027, 7, 14),
        )
        Task.objects.create(
            project=self.project, season=self.season, title='Task 2026',
        )
        Task.objects.create(
            project=self.project, season=self.next_season, title='Task 2027',
        )
        self.tomato = CropSpecies.objects.create(name='Tomato')
        CropSpeciesTranslation.objects.create(
            species=self.tomato, language_code='de', common_name='Tomate',
        )
        self.carrot = CropSpecies.objects.create(name='Carrot')
        self.tomato_entry = PublicCrop.objects.create(
            name='Tomato', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.tomato, created_by=self.other_user, growth_duration_days=80,
        )
        self.carrot_entry = PublicCrop.objects.create(
            name='Carrot', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.carrot, created_by=self.other_user, growth_duration_days=90,
        )
        self.draft_entry = PublicCrop.objects.create(
            name='Tomato draft', status=PublicCrop.STATUS_DRAFT, created_by=self.other_user,
        )
        self.removed_entry = PublicCrop.objects.create(
            name='Tomato removed', status=PublicCrop.STATUS_REMOVED, created_by=self.other_user,
        )

    def _results(self, response) -> list[dict]:
        self.assertFalse(response.data['result']['isError'], response.data)
        return response.data['result']['structuredContent']['results']

    def test_list_seasons_resolves_the_id_the_planning_tools_expect(self) -> None:
        for client in (
            self._oauth_client(scope=ProjectApiToken.SCOPE_READ),
            self._pat_client(scope=ProjectApiToken.SCOPE_READ)[0],
        ):
            seasons = self._results(self._call_tool(client, 'list_seasons'))
            self.assertEqual(
                [row['id'] for row in seasons], [self.next_season.id, self.season.id],
            )
            self.assertEqual(
                {'id', 'label', 'start_date', 'end_date'} - set(seasons[0]), set(),
            )
            chosen = next(row for row in seasons if row['start_date'] == '2027-01-01')

            plans = self._results(
                self._call_tool(client, 'list_planting_plans', {'season_id': chosen['id']}),
            )
            tasks = self._results(
                self._call_tool(client, 'list_tasks', {'season_id': chosen['id']}),
            )
            unfiltered = self._results(self._call_tool(client, 'list_planting_plans'))

            self.assertEqual([row['id'] for row in plans], [self.next_plan.id])
            self.assertEqual([row['title'] for row in tasks], ['Task 2027'])
            self.assertEqual(
                {row['id'] for row in unfiltered}, {self.plan.id, self.next_plan.id},
            )

    def test_season_id_behaves_as_the_tool_descriptions_say(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        unknown = self._results(
            self._call_tool(client, 'list_planting_plans', {'season_id': 999_999}),
        )
        other_season = self._call_tool(
            client, 'get_planting_plan', {'id': self.plan.id, 'season_id': self.next_season.id},
        )
        across = self._call_tool(
            client, 'get_planting_plan',
            {'id': self.plan.id, 'season_id': self.next_season.id, 'across_seasons': True},
        )
        without = self._call_tool(client, 'get_planting_plan', {'id': self.plan.id})
        tasks = self._results(self._call_tool(client, 'list_tasks'))

        self.assertEqual(unknown, [])
        self.assertTrue(other_season.data['result']['isError'])
        self.assertEqual(other_season.data['result']['structuredContent']['status'], 404)
        self.assertFalse(across.data['result']['isError'])
        self.assertFalse(without.data['result']['isError'])
        self.assertEqual({row['title'] for row in tasks}, {'Task 2026', 'Task 2027'})

    def test_get_season_hides_other_projects_and_deleted_seasons(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        found = self._call_tool(client, 'get_season', {'id': self.season.id})
        self.assertFalse(found.data['result']['isError'])
        self.assertEqual(found.data['result']['structuredContent']['end_date'], '2026-12-31')
        self.assertEqual(found.data['result']['structuredContent']['planting_plan_count'], 1)
        for hidden in (self.foreign_season, self.deleted_season):
            response = self._call_tool(client, 'get_season', {'id': hidden.id})
            self.assertTrue(response.data['result']['isError'])
            self.assertEqual(response.data['result']['structuredContent']['status'], 404)
        listed = {row['id'] for row in self._results(self._call_tool(client, 'list_seasons'))}
        self.assertTrue({self.foreign_season.id, self.deleted_season.id}.isdisjoint(listed))

    def test_tool_descriptions_point_season_ids_to_list_seasons(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        tools = {
            tool['name']: tool
            for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }

        for name in ('list_planting_plans', 'get_planting_plan', 'list_tasks'):
            self.assertIn('list_seasons', tools[name]['description'], name)
            season_argument = tools[name]['inputSchema']['properties']['season_id']
            self.assertIn('list_seasons', season_argument['description'], name)

    def test_create_crop_description_sends_agents_to_the_library_first(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        tools = {
            tool['name']: tool
            for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }

        self.assertIn('list_public_crops', tools['create_crop']['description'])
        self.assertIn('import_public_crop', tools['create_crop']['description'])

    def test_library_search_returns_filtered_published_entries(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        for term in ('Tomate', 'Tomato'):
            with self.subTest(term=term):
                found = self._results(self._call_tool(client, 'list_public_crops', {'q': term}))
                self.assertEqual([row['id'] for row in found], [self.tomato_entry.id])
        by_name = self._results(self._call_tool(client, 'list_public_crops', {'name': 'Carrot'}))
        by_species = self._results(
            self._call_tool(client, 'list_public_crops', {'crop_species': self.tomato.id}),
        )
        everything = self._results(self._call_tool(client, 'list_public_crops'))
        paged = self._call_tool(client, 'list_public_crops', {'page': 1, 'page_size': 1})

        self.assertEqual([row['id'] for row in by_name], [self.carrot_entry.id])
        self.assertEqual([row['id'] for row in by_species], [self.tomato_entry.id])
        self.assertEqual(
            {row['id'] for row in everything}, {self.tomato_entry.id, self.carrot_entry.id},
        )
        self.assertEqual(len(self._results(paged)), 1)
        self.assertEqual(paged.data['result']['structuredContent']['count'], 2)

    def test_library_tools_never_expose_unpublished_entries(self) -> None:
        self.user.is_superuser = True
        self.user.save(update_fields=['is_superuser'])
        client, _ = self._pat_client(scope=ProjectApiToken.SCOPE_READ)

        for entry in (self.draft_entry, self.removed_entry):
            response = self._call_tool(client, 'get_public_crop', {'id': entry.id})
            self.assertTrue(response.data['result']['isError'])
            self.assertEqual(response.data['result']['structuredContent']['status'], 404)
        found = self._results(self._call_tool(client, 'list_public_crops', {'q': 'Tomato'}))
        self.assertEqual([row['id'] for row in found], [self.tomato_entry.id])
        detail = self._call_tool(client, 'get_public_crop', {'id': self.tomato_entry.id})
        self.assertFalse(detail.data['result']['isError'])

    def test_versions_and_relinking_stay_hidden_from_plain_connections(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        names = {tool['name'] for tool in self._rpc(client, 'tools/list').data['result']['tools']}

        self.assertTrue(
            {'list_public_crops', 'get_public_crop', 'preview_public_crop_import',
             'import_public_crop'} <= names,
        )
        self.assertTrue(
            {'list_public_crop_versions', 'relink_public_crop_species'}.isdisjoint(names),
        )
        for tool, arguments in (
            ('list_public_crop_versions', {'id': self.tomato_entry.id}),
            ('relink_public_crop_species', {
                'id': self.tomato_entry.id, 'crop_species': self.tomato.id, 'base_version': 1,
            }),
        ):
            response = self._call_tool(client, tool, arguments)
            self.assertTrue(response.data['result']['isError'])
            self.assertEqual(response.data['result']['structuredContent']['status'], 403)

    def test_write_connection_imports_a_linked_crop_recorded_in_history(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)

        imported = self._call_tool(
            client, 'import_public_crop',
            {'id': self.tomato_entry.id, 'expected_project_id': self.project.id},
        )

        self.assertFalse(imported.data['result']['isError'], imported.data)
        payload = imported.data['result']['structuredContent']
        self.assertEqual(payload['operation'], 'created')
        crop = Crop.objects.get(pk=payload['crop']['id'])
        self.assertEqual((crop.project, crop.source_public_crop), (self.project, self.tomato_entry))
        self.assertTrue(
            EntityRevision.objects.filter(
                project=self.project, entity_type='crop', object_id=crop.pk,
            ).exists(),
        )
        again = self._call_tool(client, 'import_public_crop', {'id': self.tomato_entry.id})
        self.assertEqual(again.data['result']['structuredContent']['operation'], 'unchanged')
        self.assertEqual(
            Crop.objects.filter(project=self.project, source_public_crop=self.tomato_entry).count(),
            1,
        )

    def test_read_connection_cannot_import(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        names = {tool['name'] for tool in self._rpc(client, 'tools/list').data['result']['tools']}

        response = self._call_tool(client, 'import_public_crop', {'id': self.tomato_entry.id})

        self.assertNotIn('import_public_crop', names)
        self.assertIn('preview_public_crop_import', names)
        self.assertTrue(response.data['result']['isError'])
        self.assertEqual(response.data['result']['structuredContent']['status'], 403)
        self.assertFalse(Crop.objects.filter(source_public_crop=self.tomato_entry).exists())

    def test_import_conflicts_reach_the_agent_without_changing_the_project(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        own = Crop.objects.create(
            project=self.project, name='Tomato', notes='Own notes', growth_duration_days=11,
        )

        conflict = self._call_tool(client, 'import_public_crop', {'id': self.tomato_entry.id})
        preview = self._call_tool(
            client, 'preview_public_crop_import', {'id': self.tomato_entry.id},
        )
        other_project = self._call_tool(
            client, 'import_public_crop',
            {'id': self.tomato_entry.id, 'expected_project_id': self.foreign_project.id},
        )

        self.assertTrue(conflict.data['result']['isError'])
        self.assertEqual(conflict.data['result']['structuredContent']['status'], 409)
        self.assertEqual(
            conflict.data['result']['structuredContent']['error']['code'],
            'existing_crop_requires_link',
        )
        candidates = preview.data['result']['structuredContent']['candidates']
        self.assertEqual([row['id'] for row in candidates], [own.id])
        self.assertTrue(other_project.data['result']['isError'])
        self.assertEqual(
            other_project.data['result']['structuredContent']['error']['code'],
            'public_crop_import_project_changed',
        )
        own.refresh_from_db()
        self.assertEqual((own.notes, own.growth_duration_days), ('Own notes', 11))
        self.assertIsNone(own.source_public_crop_id)
        self.assertEqual(Crop.objects.filter(project=self.project, name='Tomato').count(), 1)

    def test_import_public_crop_target_crop_id_and_ambiguity_handling(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        tools = {
            tool['name']: tool
            for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }
        target_schema = tools['import_public_crop']['inputSchema']['properties']['target_crop_id']
        self.assertEqual(target_schema['minimum'], 1)
        self.assertEqual(target_schema['maximum'], 2**63 - 1)

        kultur = Crop.objects.create(
            project=self.project,
            name='Tomato',
            variety='',
            source_public_crop=self.tomato_entry,
            source_public_version=1,
            growth_duration_days=60,
        )
        sorte = Crop.objects.create(
            project=self.project,
            name='Tomato',
            variety='Roma',
            source_public_crop=self.tomato_entry,
            source_public_version=1,
            growth_duration_days=60,
        )
        foreign = Crop.objects.create(
            project=self.foreign_project,
            name='Tomato',
            variety='',
            source_public_crop=self.tomato_entry,
            source_public_version=1,
            growth_duration_days=60,
        )
        PublicCrop.objects.filter(pk=self.tomato_entry.pk).update(
            growth_duration_pre_cultivation_days=85, version=self.tomato_entry.version + 1,
        )

        ambiguous = self._call_tool(
            client, 'import_public_crop',
            {'id': self.tomato_entry.id, 'mode': 'update'},
        )
        self.assertTrue(ambiguous.data['result']['isError'])
        self.assertEqual(ambiguous.data['result']['structuredContent']['status'], 409)
        self.assertEqual(
            ambiguous.data['result']['structuredContent']['error']['code'],
            'multiple_linked_crops',
        )

        cross_project = self._call_tool(
            client, 'import_public_crop',
            {'id': self.tomato_entry.id, 'mode': 'update', 'target_crop_id': foreign.id},
        )
        self.assertTrue(cross_project.data['result']['isError'])
        self.assertEqual(cross_project.data['result']['structuredContent']['status'], 400)
        self.assertEqual(
            cross_project.data['result']['structuredContent']['error']['code'],
            'target_crop_not_linked',
        )

        targeted = self._call_tool(
            client, 'import_public_crop',
            {'id': self.tomato_entry.id, 'mode': 'update', 'target_crop_id': kultur.id},
        )
        self.assertFalse(targeted.data['result']['isError'], targeted.data)
        self.assertEqual(targeted.data['result']['structuredContent']['crop']['id'], kultur.id)

        kultur.refresh_from_db()
        sorte.refresh_from_db()
        foreign.refresh_from_db()
        self.assertEqual(kultur.growth_duration_days, 85)
        self.assertEqual(sorte.growth_duration_days, 60)
        self.assertEqual(foreign.growth_duration_days, 60)

    def test_library_tools_use_the_shared_read_and_write_budgets(self) -> None:
        reader = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        writer = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        throttled = McpSharedThrottlingTests._throttled

        with throttled(self, api_token_read='2/hour', user_write='1/hour'):
            self.assertEqual(self._call_tool(reader, 'list_public_crops').status_code, 200)
            self.assertEqual(self._call_tool(reader, 'list_seasons').status_code, 200)
            self.assertEqual(self._call_tool(reader, 'list_public_crops').status_code, 429)
            first = self._call_tool(writer, 'import_public_crop', {'id': self.tomato_entry.id})
            second = self._call_tool(
                writer, 'import_public_crop', {'id': self.carrot_entry.id},
            )
            self.assertEqual(first.status_code, 200)
            self.assertEqual(second.status_code, 429)
        self.assertFalse(Crop.objects.filter(source_public_crop=self.carrot_entry).exists())


class McpSharedThrottlingTests(McpProtocolTestBase):
    @contextmanager
    def _throttled(self, **rates: str):
        clock = _FakeClock()
        with ExitStack() as stack:
            stack.enter_context(patch.object(APIView, 'throttle_classes', PRODUCTION_THROTTLES))
            stack.enter_context(patch.object(SimpleRateThrottle, 'timer', staticmethod(clock)))
            merged = {**api_settings.DEFAULT_THROTTLE_RATES, **rates}
            stack.enter_context(patch.object(SimpleRateThrottle, 'THROTTLE_RATES', merged))
            yield

    def test_mcp_rest_and_browser_share_one_per_user_write_budget(self) -> None:
        browser = APIClient()
        browser.force_authenticate(user=self.user)
        browser.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        rest_pat, _ = self._pat_client(scope=ProjectApiToken.SCOPE_WRITE)
        mcp_oauth = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)

        with self._throttled(user_write='3/hour', user_write_burst='10/minute'):
            # 1: Browser write
            self.assertEqual(
                browser.post('/api/crops/', {'name': 'B1'}, format='json').status_code, 201,
            )
            # 2: REST PAT write
            self.assertEqual(
                rest_pat.post('/api/crops/', {'name': 'R1'}, format='json').status_code, 201,
            )
            # 3: MCP OAuth write
            third = self._call_tool(mcp_oauth, 'create_crop', {'name': 'M1'})
            self.assertEqual(third.status_code, 200)
            self.assertFalse(third.data['result']['isError'])
            self.assertIn('user_write', third['RateLimit-Policy'])

            # 4: MCP write exceeds shared budget -> HTTP 429 + Retry-After + log!
            with self.assertLogs('config.throttle_log', 'INFO') as logs:
                fourth = self._call_tool(mcp_oauth, 'create_crop', {'name': 'M2'})
            self.assertEqual(fourth.status_code, 429)
            self.assertIn('Retry-After', fourth)
            self.assertEqual(fourth.data['error']['code'], -32029)
            self.assertTrue(any(f'user_id={self.user.pk}' in line for line in logs.output))

            # Reads via MCP still succeed and do not touch the exhausted write budget.
            read_ok = self._call_tool(mcp_oauth, 'list_crops')
            self.assertEqual(read_ok.status_code, 200)
            self.assertFalse(read_ok.data['result']['isError'])


class McpPlantingPlanTests(McpProtocolTestBase):
    """Finding beds, checking and creating planned planting plans over MCP (#2695)."""

    def setUp(self) -> None:
        super().setUp()
        self.spring_season = Season.objects.create(
            project=self.project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
        )
        self.lettuce = Crop.objects.create(
            project=self.project, name='Kopfsalat', cultivation_types=['direct_sowing'],
            growth_duration_days=50, harvest_duration_days=14,
        )

    def _payload(self, response) -> dict:
        self.assertFalse(response.data['result']['isError'], response.data)
        return response.data['result']['structuredContent']

    def test_three_lettuce_successions_two_weeks_apart_end_to_end(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)

        seasons = self._payload(self._call_tool(client, 'list_seasons'))['results']
        season_id = next(row['id'] for row in seasons if row['label'] == '2031')
        suggestions = self._payload(self._call_tool(client, 'suggest_beds', {
            'crop_id': self.lettuce.id, 'planting_date': '2031-04-01', 'area_sqm': 5,
        }))
        bed_id = next(row['bed_id'] for row in suggestions['results'] if row['has_enough_area'])
        rows = [
            {'crop': 'Kopfsalat', 'bed_id': bed_id, 'planned_planting_date': day,
             'area_usage_sqm': 5}
            for day in ('2031-04-01', '2031-04-15', '2031-04-29')
        ]
        preview = self._payload(self._call_tool(
            client, 'preview_planting_plans', {'season_id': season_id, 'plans': rows},
        ))
        created = self._payload(self._call_tool(client, 'create_planting_plans', {
            'season_id': season_id, 'plans': rows, 'request_id': str(uuid4()),
            'expected_project_id': self.project.id,
        }))

        self.assertEqual(bed_id, self.bed.id)
        self.assertEqual(preview['summary']['create'], 3)
        self.assertEqual(created['created_count'], 3)
        created_ids = {row['planting_plan_id'] for row in created['items']}
        rest_client, _ = self._pat_client(scope=ProjectApiToken.SCOPE_READ)
        listed = rest_client.get('/api/planting-plans/', HTTP_X_SEASON_ID=str(season_id))
        self.assertEqual(listed.status_code, 200, listed.data)
        read_back = {
            row['id']: (row['crop'], row['bed'], row['planting_date'], row['area_usage_sqm'])
            for row in listed.data['results']
        }
        self.assertEqual(set(read_back), created_ids)
        self.assertEqual(
            sorted(read_back.values(), key=lambda value: value[2]),
            [
                (self.lettuce.id, self.bed.id, day, '5.00')
                for day in ('2031-04-01', '2031-04-15', '2031-04-29')
            ],
        )
        batch = BatchOperation.objects.get(pk=created['batch_id'])
        self.assertEqual(
            batch.context['origin'], {'kind': 'mcp_connection', 'name': 'Test MCP Client'},
        )

    def test_read_connection_runs_checks_but_cannot_create(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        names = {tool['name'] for tool in self._rpc(client, 'tools/list').data['result']['tools']}
        row = {
            'crop': 'Kopfsalat', 'bed_id': self.bed.id, 'planned_planting_date': '2031-04-01',
            'area_usage_sqm': 5,
        }

        checks = [
            self._call_tool(client, 'suggest_beds', {
                'crop_id': self.lettuce.id, 'planting_date': '2031-04-01',
            }),
            self._call_tool(client, 'check_crop_rotation', {
                'crop_id': self.lettuce.id, 'bed_id': self.bed.id, 'planting_date': '2031-04-01',
            }),
            self._call_tool(client, 'check_timing_windows', {
                'crop_id': self.lettuce.id, 'planting_date': '2031-04-01',
            }),
        ]
        writes = [
            self._call_tool(client, 'preview_planting_plans', {
                'season_id': self.spring_season.id, 'plans': [row],
            }),
            self._call_tool(client, 'create_planting_plans', {
                'season_id': self.spring_season.id, 'plans': [row], 'request_id': str(uuid4()),
            }),
        ]

        self.assertTrue(
            {'suggest_beds', 'check_crop_rotation', 'check_timing_windows'} <= names,
        )
        self.assertTrue({'preview_planting_plans', 'create_planting_plans'}.isdisjoint(names))
        for response in checks:
            self._payload(response)
        for response in writes:
            self.assertTrue(response.data['result']['isError'])
            self.assertEqual(response.data['result']['structuredContent']['status'], 403)
        self.assertFalse(
            PlantingPlan.objects.filter(project=self.project, season=self.spring_season).exists(),
        )

    def test_create_tool_tells_agents_how_retries_and_findings_work(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        tools = {
            tool['name']: tool
            for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }

        create = tools['create_planting_plans']
        self.assertEqual(
            set(create['inputSchema']['required']), {'plans', 'request_id'},
        )
        self.assertIn('season_id', create['inputSchema']['properties'])
        self.assertIn('request_id', create['description'])
        self.assertIn('preview_planting_plans', create['description'])
        self.assertFalse(create['annotations']['destructiveHint'])
        self.assertTrue(tools['preview_planting_plans']['annotations']['readOnlyHint'])

    def _lettuce_plan(self) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project, season=self.spring_season, crop=self.lettuce, bed=self.bed,
            planting_date=date(2031, 4, 1), area_usage_sqm=5, cultivation_type='direct_sowing',
        )

    def test_move_lettuce_two_weeks_later_and_retry_from_the_current_state(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        plan = self._lettuce_plan()
        read = self._payload(self._call_tool(client, 'get_planting_plan', {'id': plan.id}))

        moved = self._payload(self._call_tool(client, 'update_planting_plan', {
            'id': plan.id, 'expected_updated_at': read['updated_at'],
            'planting_date': '2031-04-15', 'season_id': self.spring_season.id,
        }))
        stale = self._call_tool(client, 'update_planting_plan', {
            'id': plan.id, 'expected_updated_at': read['updated_at'], 'notes': 'late',
        })

        self.assertEqual(moved['planting_date'], '2031-04-15')
        for key in ('rotation_status', 'rotation_findings', 'timing_window_findings'):
            self.assertIn(key, moved)
        batch = BatchOperation.objects.get(
            project=self.project, context__source='planting_plan_update',
        )
        self.assertEqual(
            batch.context['origin'], {'kind': 'mcp_connection', 'name': 'Test MCP Client'},
        )
        self.assertTrue(stale.data['result']['isError'])
        error = stale.data['result']['structuredContent']
        self.assertEqual(error['status'], 409)
        self.assertEqual(error['error']['code'], 'planting_plan_changed')
        self.assertEqual(error['error']['current']['updated_at'], moved['updated_at'])
        plan.refresh_from_db()
        self.assertEqual((plan.planting_date, plan.notes), (date(2031, 4, 15), ''))

    def test_choose_and_clear_a_growing_method_through_the_connection(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        plan = self._lettuce_plan()
        method = CropGrowingMethod.objects.create(
            crop=self.lettuce, name='Schnittsalat', cultivation_type='direct_sowing',
        )
        read = self._payload(self._call_tool(client, 'get_planting_plan', {'id': plan.id}))

        chosen = self._payload(self._call_tool(client, 'update_planting_plan', {
            'id': plan.id, 'expected_updated_at': read['updated_at'],
            'growing_method': method.id,
        }))
        cleared = self._payload(self._call_tool(client, 'update_planting_plan', {
            'id': plan.id, 'expected_updated_at': chosen['updated_at'], 'growing_method': None,
        }))

        self.assertEqual(
            (chosen['growing_method'], chosen['growing_method_name']), (method.id, 'Schnittsalat'),
        )
        self.assertIsNone(cleared['growing_method'])
        plan.refresh_from_db()
        self.assertIsNone(plan.growing_method_id)

    def test_read_connection_cannot_update_a_plan(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        plan = self._lettuce_plan()
        names = {tool['name'] for tool in self._rpc(client, 'tools/list').data['result']['tools']}

        response = self._call_tool(client, 'update_planting_plan', {
            'id': plan.id, 'expected_updated_at': plan.updated_at.isoformat(), 'notes': 'x',
        })

        self.assertNotIn('update_planting_plan', names)
        self.assertTrue(response.data['result']['isError'])
        self.assertEqual(response.data['result']['structuredContent']['status'], 403)
        plan.refresh_from_db()
        self.assertEqual(plan.notes, '')

    def test_update_tool_lists_only_the_token_fields(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        tools = {
            tool['name']: tool
            for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }

        update = tools['update_planting_plan']
        self.assertEqual(set(update['inputSchema']['required']), {'id', 'expected_updated_at'})
        self.assertEqual(set(update['inputSchema']['properties']), {
            'id', 'season_id', 'expected_updated_at', 'bed', 'planting_date',
            'planned_harvest_start_date', 'planned_harvest_end_date', 'cultivation_type',
            'growing_method', 'area_usage_sqm', 'notes', 'project_id',
        })
        self.assertIn('expected_updated_at', update['description'])
        # A cultivation-type change clears a method that does not fit it (#2912).
        self.assertIn('clears a growing method', update['description'])
        self.assertTrue(update['annotations']['destructiveHint'])
        self.assertFalse(update['annotations']['readOnlyHint'])


# Size budget for MCP list responses (#2747), measured on the JSON-RPC response body a client
# receives; the result carries the payload as text and as structured content, so the body
# counts it twice. A default page (50 records) of a compact list stays below PAGE_BUDGET_BYTES
# (about 15,000 tokens at four bytes per token) and the 160 records of a project below
# LIST_BUDGET_BYTES (about 44,000 tokens), against 2.3 MB for the full crop records. docs/mcp.md
# names the same figures.
LIST_RECORD_COUNT = 160
LIST_BUDGET_BYTES = 175_000
PAGE_BUDGET_BYTES = 60_000
SPECIES_COUNT = 20
REALISTIC_NOTES = (
    '## Anbau\n\n'
    '* Aussaat ab Mitte Maerz im Gewaechshaus, Pflanzung nach den Eisheiligen.\n'
    '* Standort sonnig und windgeschuetzt, humoser, gut durchlaessiger Boden.\n'
    '* Reihenabstand 60 cm, Pflanzabstand 40 cm, gleichmaessig feucht halten.\n\n'
    '## Pflege\n\n'
    'Regelmaessig ausgeizen und aufbinden. Bei anhaltender Naesse auf Krautfaeule achten; '
    'befallene Blaetter sofort entfernen. Mulchen haelt den Boden feucht und verhindert '
    'Spritzwasser auf den Blaettern.\n\n'
    '## Ernte\n\n'
    'Die Fruechte sind erntereif, sobald sie vollstaendig durchgefaerbt sind. Alle zwei bis '
    'drei Tage pfluecken, damit die Pflanze weitertraegt. Reife Fruechte halten sich bei '
    'Zimmertemperatur etwa eine Woche und duerfen nicht im Kuehlschrank gelagert werden.\n'
) * 2
LANGUAGES = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv')


class McpCompactListTests(McpProtocolTestBase):
    """Compact list records, page numbers instead of REST links and the public origin (#2747)."""

    def _species(self) -> list[CropSpecies]:
        """Species with a name, synonyms and a regional name in all eight languages."""
        species_list = []
        for index in range(SPECIES_COUNT):
            species, created = CropSpecies.objects.get_or_create(
                name=f'Solanum species {index:02d}',
                defaults={'scientific_name': f'Solanum speciesus{index:02d} L.'},
            )
            if created:
                for language in LANGUAGES:
                    CropSpeciesTranslation.objects.create(
                        species=species, language_code=language,
                        common_name=f'Species {index:02d} {language}',
                        synonyms=[
                            f'Synonym {index:02d} {language} a',
                            f'Synonym {index:02d} {language} b',
                        ],
                        regional_names={'austria': f'Regional {index:02d} {language}'},
                    )
            species_list.append(species)
        return species_list

    def _make_crops(self) -> list[Crop]:
        """One general Kultur per species plus seven Sorten each: 160 crops with long notes."""
        crops = [
            Crop(
                project=self.project, name=f'Species {index:02d} de',
                name_normalized=f'species {index:02d} de',
                variety='' if number == 0 else f'Sorte S{index:02d}N{number}',
                variety_normalized=None if number == 0 else f'sorte s{index:02d}n{number}',
                crop_species=species, notes=REALISTIC_NOTES, growth_duration_days=80,
                cultivation_types=['direct_sowing', 'pre_cultivation'],
            )
            for index, species in enumerate(self._species())
            for number in range(LIST_RECORD_COUNT // SPECIES_COUNT)
        ]
        return Crop.objects.bulk_create(crops)

    def _make_plans_and_tasks(self, crops: list[Crop]) -> None:
        plans = PlantingPlan.objects.bulk_create([
            PlantingPlan(
                project=self.project, season=self.season, crop=crop, bed=self.bed,
                planting_date=date(2026, 4, 1) + timedelta(days=index % 60),
                harvest_date=date(2026, 8, 1), notes=REALISTIC_NOTES, area_usage_sqm=7.5,
            )
            for index, crop in enumerate(crops)
        ])
        Task.objects.bulk_create([
            Task(
                project=self.project, season=self.season, planting_plan=plan, crop=plan.crop,
                title=f'Pflanzen {plan.crop.name} {plan.crop.variety}',
                description=REALISTIC_NOTES, due_date=date(2026, 4, 1),
            )
            for plan in plans
        ])

    def _make_public_crops(self) -> None:
        owner = User.objects.create_user(
            username='library-author', email='library-author@example.com', password='pw',
        )
        entries = PublicCrop.objects.bulk_create([
            PublicCrop(
                name=f'Species {index:02d} de', name_normalized=f'species {index:02d} de',
                variety='' if number == 0 else f'Sorte S{index:02d}N{number}',
                variety_normalized='' if number == 0 else f'sorte s{index:02d}n{number}',
                status=PublicCrop.STATUS_PUBLISHED, crop_species=species, created_by=owner,
                notes=REALISTIC_NOTES, growth_duration_days=80, original_language_code='de',
                cultivation_types=['direct_sowing'],
            )
            for index, species in enumerate(self._species())
            for number in range(LIST_RECORD_COUNT // SPECIES_COUNT)
        ])
        PublicCropTranslation.objects.bulk_create([
            PublicCropTranslation(
                public_crop=entry, language_code=language, description=REALISTIC_NOTES,
            )
            for entry in entries
            for language in LANGUAGES[1:]
        ])

    def _read_all_pages(self, client: APIClient, tool: str, arguments: dict | None = None):
        """Every page of a list tool: ``(rows, total body bytes, largest page body bytes)``."""
        rows: list[dict] = []
        sizes: list[int] = []
        arguments = dict(arguments or {})
        page = 1
        while page is not None:
            response = self._call_tool(client, tool, {**arguments, 'page': page})
            self.assertEqual(response.status_code, 200)
            result = response.data['result']
            self.assertFalse(result['isError'], result)
            sizes.append(len(response.content))
            rows.extend(result['structuredContent']['results'])
            page = result['structuredContent']['next_page']
        return rows, sum(sizes), max(sizes)

    def test_crop_list_is_compact_and_within_the_size_budget(self) -> None:
        self._make_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        rows, total_bytes, largest_page = self._read_all_pages(client, 'list_crops')

        self.assertEqual(len(rows), LIST_RECORD_COUNT + 1)  # plus the setUp crop
        self.assertLess(total_bytes, LIST_BUDGET_BYTES)
        self.assertLess(largest_page, PAGE_BUDGET_BYTES)
        row = next(row for row in rows if row['variety'] == 'Sorte S03N2')
        self.assertEqual(set(row), {
            'id', 'name', 'variety', 'crop_display_name', 'crop_species',
            'crop_species_scientific_name', 'crop_family', 'cultivation_types',
            'effective_planning_type', 'growth_duration_days',
            'growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days',
            'tags', 'source_public_crop', 'deleted_at',
        })
        self.assertNotIn('notes', row)
        self.assertNotIn('library_pinnable_fields', row)

    def test_the_budget_is_far_below_the_full_records_it_replaces(self) -> None:
        self._make_crops()
        rest, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)

        full = rest.get('/api/crops/?page_size=1000')

        self.assertEqual(full.status_code, 200)
        self.assertEqual(len(full.data['results']), LIST_RECORD_COUNT + 1)
        self.assertIn('notes', full.data['results'][0])
        self.assertGreater(len(full.content), 5 * LIST_BUDGET_BYTES)

    def test_plan_task_and_library_lists_stay_within_the_same_budget(self) -> None:
        crops = self._make_crops()
        self._make_plans_and_tasks(crops)
        self._make_public_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        expected_fields = {
            'list_planting_plans': (
                {'notes', 'layout', 'rotation_findings'}, {'crop_display_name'},
            ),
            'list_tasks': ({'description', 'source_key'}, {'title', 'due_date'}),
            'list_public_crops': ({'notes', 'translations', 'trade_names'}, {'display_name'}),
        }

        for tool, (absent, present) in expected_fields.items():
            with self.subTest(tool=tool):
                rows, total_bytes, largest_page = self._read_all_pages(client, tool)

                self.assertGreaterEqual(len(rows), LIST_RECORD_COUNT)
                self.assertLess(total_bytes, LIST_BUDGET_BYTES)
                self.assertLess(largest_page, PAGE_BUDGET_BYTES)
                self.assertTrue(present <= set(rows[0]), rows[0])
                self.assertFalse(absent & set(rows[0]), rows[0])

    def test_lists_report_page_numbers_instead_of_rest_links(self) -> None:
        self._make_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        first = self._call_tool(client, 'list_crops').data['result']
        second = self._call_tool(client, 'list_crops', {'page': 2})
        last = self._call_tool(client, 'list_crops', {'page': 4})

        paging_keys = ('count', 'page', 'page_size', 'total_pages', 'next_page', 'previous_page')
        first_page = first['structuredContent']
        self.assertEqual(
            {key: first_page[key] for key in paging_keys},
            {'count': 161, 'page': 1, 'page_size': 50, 'total_pages': 4,
             'next_page': 2, 'previous_page': None},
        )
        self.assertNotIn('next', first_page)
        self.assertNotIn('previous', first_page)
        middle_page = second.data['result']['structuredContent']
        self.assertEqual(
            (middle_page['page'], middle_page['next_page'], middle_page['previous_page']),
            (2, 3, 1),
        )
        last_page = last.data['result']['structuredContent']
        self.assertEqual(
            (last_page['page'], last_page['next_page'], last_page['previous_page']), (4, None, 3),
        )
        self.assertEqual(len(last_page['results']), 11)
        self.assertNotIn('http', json.dumps(first_page['results'][0]))

    def test_every_list_tool_answers_with_page_numbers(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        tools = ('list_seasons', 'list_locations', 'list_fields', 'list_beds', 'list_suppliers')
        for tool in tools:
            with self.subTest(tool=tool):
                payload = self._call_tool(client, tool).data['result']['structuredContent']

                self.assertEqual(payload['page'], 1)
                self.assertIsNone(payload['next_page'])
                self.assertNotIn('next', payload)

    def test_crop_search_finds_names_varieties_and_species_names_in_every_language(self) -> None:
        self._make_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        def search(term: str) -> list[dict]:
            response = self._call_tool(client, 'list_crops', {'q': term, 'page_size': 1000})
            self.assertFalse(response.data['result']['isError'], response.data)
            return response.data['result']['structuredContent']['results']

        self.assertEqual(len(search('Sorte S03N2')), 1)
        self.assertEqual(len(search('Species 03 en')), 8)
        self.assertEqual(len(search('Regional 03 fr')), 8)
        self.assertEqual(len(search('Synonym 03 nl b')), 8)
        self.assertEqual(len(search('regional 03 fr s03n2')), 1)
        self.assertEqual([row['name'] for row in search('Karotte')], ['Karotte'])
        self.assertEqual(search('no such crop'), [])

    def test_compact_lists_keep_the_tool_input_schema_free_of_the_compact_switch(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)
        tools = {
            tool['name']: tool for tool in self._rpc(client, 'tools/list').data['result']['tools']
        }

        for name in ('list_crops', 'list_planting_plans', 'list_tasks', 'list_public_crops'):
            with self.subTest(tool=name):
                description = tools[name]['description']
                self.assertIn('compact', description)
                self.assertIn(f'get_{name.removeprefix("list_").removesuffix("s")}', description)
                self.assertIn('next_page', description)
                self.assertNotIn('compact', tools[name]['inputSchema']['properties'])
        self.assertIn('q', tools['list_crops']['inputSchema']['properties'])

    def test_a_client_cannot_switch_a_compact_list_back_to_full_records(self) -> None:
        self._make_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        response = self._call_tool(client, 'list_crops', {'compact': False, 'page_size': 5})

        row = response.data['result']['structuredContent']['results'][0]
        self.assertNotIn('notes', row)

    def test_an_invalid_page_size_falls_back_to_the_compact_default(self) -> None:
        self._make_crops()
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_READ)

        response = self._call_tool(client, 'list_crops', {'page_size': 0})

        content = response.data['result']['structuredContent']
        self.assertEqual(content['page_size'], 50)
        self.assertLessEqual(len(content['results']), 50)

    def test_rest_list_responses_are_unchanged_by_default(self) -> None:
        rest, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)
        plans = rest.get('/api/planting-plans/')
        crops = rest.get('/api/crops/')

        for response in (plans, crops):
            self.assertEqual(response.status_code, 200)
            self.assertEqual(set(response.data), {'count', 'next', 'previous', 'results'})
        self.assertIn('library_pinnable_fields', crops.data['results'][0])
        self.assertIn('rotation_findings', plans.data['results'][0])
        compact = rest.get('/api/crops/?compact=true')
        self.assertNotIn('library_pinnable_fields', compact.data['results'][0])
        self.assertEqual(set(compact.data), {'count', 'next', 'previous', 'results'})


@override_settings(
    DEBUG=False,
    ALLOWED_HOSTS=['planner.example.org'],
    SECURE_SSL_REDIRECT=False,
    SECURE_PROXY_SSL_HEADER=('HTTP_X_FORWARDED_PROTO', 'https'),
    USE_X_FORWARDED_HOST=True,
)
class McpPublicOriginTests(McpProtocolTestBase):
    """With production proxy settings a link built during an MCP call names the public origin."""

    PROXY_HEADERS = {
        'HTTP_X_FORWARDED_PROTO': 'https',
        'HTTP_X_FORWARDED_HOST': 'planner.example.org',
        'HTTP_HOST': 'backend.internal:8000',
    }

    def test_inner_request_builds_https_links_to_the_public_host(self) -> None:
        client, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)
        seen: list[str] = []

        def capture(spec, arguments, *, outer_request, credential=None):  # noqa: ANN001, ARG001
            inner = _build_inner_request(
                outer_request=outer_request, method='get', target_path='/api/crops/',
                query_items=[], body={}, season_header=None,
            )
            seen.append(inner.build_absolute_uri('/api/crops/?page=2'))
            return DispatchResult(status_code=200, data={})

        with patch('farm.mcp.protocol.dispatch_tool_call', capture):
            self._call_tool(client, 'list_crops', **self.PROXY_HEADERS)

        self.assertEqual(seen, ['https://planner.example.org/api/crops/?page=2'])

    def test_a_paged_response_contains_no_http_link_to_the_own_host(self) -> None:
        for index in range(3):
            Crop.objects.create(project=self.project, name=f'Linkcrop {index}')
        client, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)

        response = self._call_tool(client, 'list_crops', {'page_size': 1}, **self.PROXY_HEADERS)

        self.assertEqual(response.status_code, 200)
        body = response.content.decode()
        self.assertNotIn('http://', body)
        self.assertNotIn('backend.internal', body)
        self.assertNotIn('"next":', body)
        self.assertEqual(response.data['result']['structuredContent']['next_page'], 2)

    def test_the_rest_list_behind_the_same_proxy_links_with_https(self) -> None:
        for index in range(3):
            Crop.objects.create(project=self.project, name=f'Linkcrop {index}')
        rest, _raw = self._pat_client(scope=ProjectApiToken.SCOPE_READ)

        response = rest.get('/api/crops/?page_size=1', **self.PROXY_HEADERS)

        self.assertEqual(response.status_code, 200)
        self.assertTrue(
            response.data['next'].startswith('https://planner.example.org/api/crops/'),
            response.data['next'],
        )


class McpUnexpectedFailureAtomicityTests(McpProtocolTestBase):
    """A tool call that crashes is answered with a JSON-RPC error, not an HTTP
    500, so the request transaction must still discard what the view wrote."""

    def test_failure_after_the_first_write_stores_nothing(self) -> None:
        client = self._oauth_client(scope=ProjectApiToken.SCOPE_WRITE)
        crops_before = set(Crop.all_objects.values_list('pk', flat=True))
        revisions_before = set(EntityRevision.objects.values_list('pk', flat=True))

        with (
            patch(
                'farm.crops.views.crops.CropViewSet._set_latest_revision_actor',
                side_effect=RuntimeError('synthetic failure after the crop row was written'),
            ) as failing_step,
            self.assertLogs('farm.mcp.protocol', level='ERROR'),
        ):
            response = self._call_tool(client, 'create_crop', {
                'name': 'Half written crop', 'expected_project_id': self.project.id,
            })

        failing_step.assert_called_once()
        self.assertEqual(response.data['error']['code'], -32603, response.data)
        self.assertEqual(set(Crop.all_objects.values_list('pk', flat=True)), crops_before)
        self.assertEqual(
            set(EntityRevision.objects.values_list('pk', flat=True)), revisions_before,
        )
