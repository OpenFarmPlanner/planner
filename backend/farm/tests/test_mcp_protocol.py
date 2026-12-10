"""End-to-end tests for the remote MCP Streamable HTTP server (#952).

Covers MCP protocol handshake, transport/origin hardening, full REST parity
for reads/writes/deletes/bounded imports, superuser library_direct_edit opt-in
parity (#1650/#2404), cross-project denial, and shared throttling (#2376).
"""

from __future__ import annotations

import json
from contextlib import ExitStack, contextmanager
from datetime import date
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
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
from crops.models import CropSpecies
from farm.agent_api.throttling import ApiTokenReadRateThrottle, LibraryAdminTokenWriteRateThrottle
from farm.models import (
    Bed,
    Crop,
    Field,
    Location,
    McpOAuthAccessToken,
    McpOAuthClient,
    McpOAuthGrant,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    Season,
    Supplier,
)
from farm.services.public_crops import ensure_public_crop_revision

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
        oauth_app = McpOAuthClient.objects.create(
            client_id=McpOAuthClient.generate_client_id(),
            client_name='Test MCP Client',
            redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
        )
        grant = McpOAuthGrant.objects.create(
            client=oauth_app,
            user=user or self.user,
            project=project or self.project,
            scope=scope,
            resource='http://testserver/api/mcp',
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
        self.assertNotIn('list_public_crops', tool_names)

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
        self.assertNotIn('list_public_crops', names)
        self.assertNotIn('relink_public_crop_species', names)

        blocked = self._call_tool(oauth_client, 'list_public_crops')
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
        denied = self._call_tool(direct_client, 'list_public_crops')
        self.assertTrue(denied.data['result']['isError'])
        self.assertEqual(denied.data['result']['structuredContent']['status'], 403)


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
