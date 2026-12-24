"""One MCP connection, several projects, one scope per project (#2752).

Covers project selection on every tool call, the cross-project ID contract over
the whole tool registry, editing a connection from the account settings, adding
created projects automatically, and the consent decision with several projects.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from farm.mcp.registry import MCP_TOOL_SPECS, MCP_TOOLS_BY_NAME, PROJECT_ID_ARG
from farm.models import (
    Bed,
    Crop,
    CropImportDraft,
    Field,
    Location,
    McpOAuthAccessToken,
    McpOAuthGrantProject,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectInvitation,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    Season,
    Supplier,
)
from farm.services.project_invitations import accept_invitation
from farm.tests.mcp_helpers import create_mcp_grant

User = get_user_model()
READ = ProjectApiToken.SCOPE_READ
WRITE = ProjectApiToken.SCOPE_WRITE
DELETE = ProjectApiToken.SCOPE_DELETE
MCP_URL = '/api/mcp/'
CONNECTIONS_URL = '/api/mcp/oauth/connections/'


@dataclass
class ProjectData:
    """The records of one project that tool arguments refer to."""

    project: Project
    season: Season
    bed: Bed
    crop: Crop
    deleted_crop: Crop
    supplier: Supplier
    plan: PlantingPlan
    draft: CropImportDraft | None = None
    plan_updated_at: str = ''


def _create_project_data(name: str, slug: str, user) -> ProjectData:
    project = Project.objects.create(name=name, slug=slug)
    ProjectMembership.objects.create(user=user, project=project, role='admin')
    season = Season.objects.create(
        project=project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
    )
    location = Location.objects.create(project=project, name=f'{name} Standort')
    field = Field.objects.create(project=project, location=location, name=f'{name} Feld')
    bed = Bed.objects.create(
        project=project, field=field, name=f'{name} Beet', length_m=20, width_m=1,
    )
    crop = Crop.objects.create(
        project=project, name='Kopfsalat', cultivation_types=['direct_sowing'],
        growth_duration_days=50, harvest_duration_days=14,
    )
    deleted_crop = Crop.objects.create(
        project=project, name=f'{name} archived', deleted_at=timezone.now(),
    )
    supplier = Supplier.objects.create(project=project, name=f'{name} Saatgut')
    plan = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, bed=bed,
        planting_date=date(2031, 5, 1), area_usage_sqm=2, cultivation_type='direct_sowing',
    )
    return ProjectData(
        project=project, season=season, bed=bed, crop=crop, deleted_crop=deleted_crop,
        supplier=supplier, plan=plan,
    )


class McpMultiProjectTestBase(APITestCase):
    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(
            username='multi-mcp', email='multi-mcp@example.com', password='pw',
        )
        self.alpha = _create_project_data('Alphahof', 'alphahof', self.user)
        self.beta = _create_project_data('Betahof', 'betahof', self.user)
        # A project of the same user that is never selected for the connection.
        self.hidden = _create_project_data('Geheimhof', 'geheimhof', self.user)

    def _connect(
        self,
        projects: dict[Project, str],
        *,
        auto_add: bool = False,
    ) -> tuple[APIClient, McpOAuthAccessToken]:
        grant = create_mcp_grant(
            user=self.user, projects=projects, auto_add_new_projects=auto_add,
        )
        token, raw = McpOAuthAccessToken.create_token(grant=grant)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client, token

    def _pat(self, project: Project, scope: str = WRITE, **flags: Any) -> APIClient:
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=project, name='pat', scope=scope, **flags,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def _call(self, client: APIClient, name: str, arguments: dict | None = None) -> dict:
        response = client.post(
            MCP_URL,
            {
                'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                'params': {'name': name, 'arguments': arguments or {}},
            },
            format='json',
        )
        self.assertEqual(response.status_code, 200, response.content)
        return response.data['result']

    def _ok(self, result: dict) -> dict:
        self.assertFalse(result['isError'], result)
        return result['structuredContent']

    def _error(self, result: dict) -> dict:
        self.assertTrue(result['isError'], result)
        return result['structuredContent']


class McpProjectSelectionTests(McpMultiProjectTestBase):
    def test_read_in_both_projects_write_only_where_granted(self) -> None:
        client, _token = self._connect({self.alpha.project: READ, self.beta.project: WRITE})

        for data in (self.alpha, self.beta):
            listed = self._ok(self._call(
                client, 'list_crops', {PROJECT_ID_ARG: data.project.id},
            ))
            self.assertEqual({row['id'] for row in listed['results']}, {data.crop.id})
            self.assertEqual(listed['selected_project'], {
                'id': data.project.id,
                'name': data.project.name,
                'scope': READ if data is self.alpha else WRITE,
            })

        refused = self._error(self._call(client, 'update_crop', {
            PROJECT_ID_ARG: self.alpha.project.id, 'id': self.alpha.crop.id, 'notes': 'no',
        }))
        self.assertEqual(refused['status'], 403)
        updated = self._ok(self._call(client, 'update_crop', {
            PROJECT_ID_ARG: self.beta.project.id, 'id': self.beta.crop.id, 'notes': 'yes',
        }))
        self.assertEqual(updated['notes'], 'yes')
        self.alpha.crop.refresh_from_db()
        self.assertEqual(self.alpha.crop.notes, '')

    def test_missing_project_id_with_several_projects_lists_them_and_changes_nothing(
        self,
    ) -> None:
        client, _token = self._connect({self.alpha.project: WRITE, self.beta.project: WRITE})
        crops_before = Crop.objects.count()

        for name, arguments in (
            ('list_crops', {}),
            ('get_agent_context', {}),
            ('create_crop', {'name': 'Ohne Projekt'}),
            ('update_crop', {'id': self.alpha.crop.id, 'notes': 'x'}),
        ):
            with self.subTest(tool=name):
                error = self._error(self._call(client, name, arguments))
                self.assertEqual(error['status'], 400)
                self.assertEqual(error['error']['code'], 'project_id_required')
                self.assertEqual(
                    {item['id'] for item in error['error']['connected_projects']},
                    {self.alpha.project.id, self.beta.project.id},
                )
                self.assertNotIn('selected_project', error)
        self.assertEqual(Crop.objects.count(), crops_before)
        self.alpha.crop.refresh_from_db()
        self.assertEqual(self.alpha.crop.notes, '')

    def test_a_single_project_needs_no_project_id(self) -> None:
        client, _token = self._connect({self.alpha.project: WRITE})

        context = self._ok(self._call(client, 'get_agent_context'))
        created = self._ok(self._call(client, 'create_crop', {'name': 'Einzelprojekt'}))

        self.assertEqual(context['project_id'], self.alpha.project.id)
        self.assertEqual(context['token_scope'], WRITE)
        self.assertTrue(
            Crop.objects.filter(project=self.alpha.project, pk=created['id']).exists(),
        )

    def test_an_unselected_project_is_never_visible(self) -> None:
        client, _token = self._connect({self.alpha.project: READ, self.beta.project: READ})
        hidden_name = self.hidden.project.name

        connected = self._ok(self._call(client, 'list_connected_projects'))
        refused = self._error(self._call(
            client, 'list_crops', {PROJECT_ID_ARG: self.hidden.project.id},
        ))
        foreign_crop = self._error(self._call(client, 'get_crop', {
            PROJECT_ID_ARG: self.alpha.project.id, 'id': self.hidden.crop.id,
        }))
        missing = self._error(self._call(client, 'list_crops'))

        self.assertEqual(
            [item['id'] for item in connected['projects']],
            [self.alpha.project.id, self.beta.project.id],
        )
        self.assertEqual(refused['status'], 403)
        self.assertEqual(refused['error']['code'], 'project_not_connected')
        self.assertEqual(foreign_crop['status'], 404)
        for payload in (connected, refused, foreign_crop, missing):
            self.assertNotIn(hidden_name, json.dumps(payload, ensure_ascii=False))

    def test_tools_without_project_data_need_no_project_id(self) -> None:
        client, _token = self._connect({self.alpha.project: READ, self.beta.project: READ})
        PublicCrop.objects.create(
            name='Tomate', status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
        )
        non_project = {spec.name for spec in MCP_TOOL_SPECS if not spec.project_scoped}

        self.assertEqual(non_project, {
            'list_connected_projects', 'list_public_crops', 'get_public_crop',
            'list_plant_families', 'get_plant_family', 'list_moderation_queue',
            'get_moderation_queue_item', 'suggest_moderation_decision',
        })
        for name in ('list_connected_projects', 'list_public_crops', 'list_plant_families'):
            with self.subTest(tool=name):
                result = self._ok(self._call(client, name))
                self.assertNotIn('selected_project', result)

    def test_every_tool_offers_project_id(self) -> None:
        client, _token = self._connect({self.alpha.project: DELETE, self.beta.project: READ})
        response = client.post(
            MCP_URL, {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, format='json',
        )
        tools = {tool['name']: tool for tool in response.data['result']['tools']}

        # The broadest project scope decides which tools are listed.
        self.assertIn('delete_crop', tools)
        for name, tool in tools.items():
            with self.subTest(tool=name):
                self.assertEqual(
                    tool['inputSchema']['properties'][PROJECT_ID_ARG]['type'], 'integer',
                )
                self.assertNotIn(PROJECT_ID_ARG, tool['inputSchema'].get('required', []))

    def test_api_token_stays_bound_to_its_project(self) -> None:
        client = self._pat(self.alpha.project, READ)

        own = self._ok(self._call(client, 'list_crops', {PROJECT_ID_ARG: self.alpha.project.id}))
        other = self._error(self._call(
            client, 'list_crops', {PROJECT_ID_ARG: self.beta.project.id},
        ))
        connected = self._ok(self._call(client, 'list_connected_projects'))
        rest = client.get('/api/agent/projects/')

        self.assertEqual(own['selected_project']['id'], self.alpha.project.id)
        self.assertEqual(other['status'], 403)
        self.assertEqual(other['error']['code'], 'project_not_connected')
        self.assertEqual(
            connected['projects'],
            [{'id': self.alpha.project.id, 'name': 'Alphahof', 'scope': READ}],
        )
        self.assertEqual(rest.status_code, 200)
        self.assertEqual(rest.data, {'projects': connected['projects']})

    def test_invalid_project_id_is_a_parameter_error(self) -> None:
        client, _token = self._connect({self.alpha.project: READ})
        for value in ('1', True, 0, -3):
            with self.subTest(value=value):
                response = client.post(MCP_URL, {
                    'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                    'params': {'name': 'list_crops', 'arguments': {PROJECT_ID_ARG: value}},
                }, format='json')
                self.assertEqual(response.data['error']['code'], -32602)

    def test_losing_one_project_keeps_the_others_usable(self) -> None:
        client, _token = self._connect({self.alpha.project: READ, self.beta.project: READ})

        self.beta.project.deleted_at = timezone.now()
        self.beta.project.save(update_fields=['deleted_at'])
        deleted = self._error(self._call(
            client, 'list_crops', {PROJECT_ID_ARG: self.beta.project.id},
        ))
        still_alpha = self._ok(self._call(client, 'list_crops'))

        ProjectMembership.objects.filter(user=self.user, project=self.alpha.project).delete()
        self.beta.project.deleted_at = None
        self.beta.project.save(update_fields=['deleted_at'])
        left = self._error(self._call(
            client, 'list_crops', {PROJECT_ID_ARG: self.alpha.project.id},
        ))
        beta_again = self._ok(self._call(client, 'list_crops'))

        self.assertEqual(deleted['error']['code'], 'project_not_connected')
        self.assertEqual(still_alpha['selected_project']['id'], self.alpha.project.id)
        self.assertEqual(left['error']['code'], 'project_not_connected')
        self.assertEqual(beta_again['selected_project']['id'], self.beta.project.id)


ArgumentBuilder = Callable[['McpCrossProjectContractTests', ProjectData, ProjectData], dict]


def _plan_row(data: ProjectData) -> dict:
    return {
        'crop': 'Kopfsalat', 'bed_id': data.bed.id, 'planned_planting_date': '2031-04-01',
        'area_usage_sqm': 1,
    }


# Every write tool with the arguments that point it at records of a project. A
# call selects the first project and passes records of the second: it must be
# refused without changing anything. With records of its own project the same
# call is accepted (``positive``), so the refusal is the project rule, not a
# malformed call. A write tool without such arguments names its reason instead.
CROSS_PROJECT_CASES: dict[str, list[tuple[ArgumentBuilder, bool]] | str] = {
    'create_crop': [
        (lambda case, own, other: {'name': 'Mix', 'supplier_id': other.supplier.id}, True),
    ],
    'replace_crop': [
        (lambda case, own, other: {'id': other.crop.id, 'name': 'Kopfsalat'}, True),
    ],
    'update_crop': [
        (lambda case, own, other: {'id': other.crop.id, 'notes': 'mixed'}, True),
        (
            lambda case, own, other: {'id': own.crop.id, 'supplier_id': other.supplier.id},
            True,
        ),
    ],
    'delete_crop': [(lambda case, own, other: {'id': other.crop.id}, True)],
    'undelete_crop': [(lambda case, own, other: {'id': other.deleted_crop.id}, True)],
    'map_crop_plant_health': [
        (
            lambda case, own, other: {
                'id': other.crop.id,
                'mappings': [],
                'expected_updated_at': other.crop.updated_at.isoformat(),
            },
            False,
        ),
    ],
    'publish_crop_to_public_library': [
        (
            lambda case, own, other: {
                'id': other.crop.id, 'accepted_public_library_terms': True,
            },
            False,
        ),
    ],
    'preview_crop_import': 'Takes crop rows by name and value; no record IDs.',
    'apply_crop_import': [
        (
            lambda case, own, other: {
                'draft_id': str(other.draft.id), 'checksum': other.draft.checksum,
                'confirm': True,
            },
            True,
        ),
    ],
    'replace_public_crop': 'Edits the shared library entry; no project record IDs.',
    'update_public_crop': 'Edits the shared library entry; no project record IDs.',
    'import_public_crop': [
        (
            lambda case, own, other: {
                'id': case.library_entry.id, 'expected_project_id': other.project.id,
            },
            True,
        ),
    ],
    'create_planting_plans': [
        (
            lambda case, own, other: {
                'season_id': own.season.id, 'request_id': str(uuid4()),
                'plans': [_plan_row(other)],
            },
            True,
        ),
        (
            lambda case, own, other: {
                'season_id': other.season.id, 'request_id': str(uuid4()),
                'plans': [_plan_row(own)],
            },
            True,
        ),
        (
            lambda case, own, other: {
                'season_id': own.season.id, 'request_id': str(uuid4()),
                'plans': [_plan_row(own)], 'expected_project_id': other.project.id,
            },
            True,
        ),
    ],
    'update_planting_plan': [
        (
            lambda case, own, other: {
                'id': other.plan.id, 'expected_updated_at': other.plan_updated_at,
                'notes': 'mixed',
            },
            True,
        ),
        (
            lambda case, own, other: {
                'id': own.plan.id, 'expected_updated_at': own.plan_updated_at,
                'bed': other.bed.id,
            },
            True,
        ),
    ],
    'sync_crop_with_public_library': [
        (
            lambda case, own, other: {
                'id': other.crop.id, 'accepted_public_library_terms': True,
            },
            False,
        ),
    ],
    'relink_public_crop_species': 'Edits the shared library entry; no project record IDs.',
    'create_crop_species_change': (
        'Drafts a library crop species change; no project record IDs.'
    ),
    'update_crop_species_change': (
        'Edits a library crop species change draft; no project record IDs.'
    ),
    'map_crop_species_change_entries': (
        'Maps library entries of a crop species change draft; no project record IDs.'
    ),
    'suggest_moderation_decision': (
        'Stores a suggestion on a library contribution; no project record IDs.'
    ),
}


class McpCrossProjectContractTests(McpMultiProjectTestBase):
    """A write tool never acts on records of another project, even a connected one."""

    def setUp(self) -> None:
        super().setUp()
        self.user.is_superuser = True
        self.user.save(update_fields=['is_superuser'])
        self.library_entry = PublicCrop.objects.create(
            name='Pastinake', status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
        )
        self.client_mcp, _token = self._connect({
            self.alpha.project: DELETE, self.beta.project: DELETE,
        })
        self.client_admin = self._pat(self.alpha.project, DELETE, library_direct_edit=True)
        for data in (self.alpha, self.beta):
            preview = self._ok(self._call(self.client_mcp, 'preview_crop_import', {
                PROJECT_ID_ARG: data.project.id, 'items': [{'name': f'{data.project.name} neu'}],
            }))
            data.draft = CropImportDraft.objects.get(pk=preview['draft_id'])
            plan = self._ok(self._call(self.client_mcp, 'get_planting_plan', {
                PROJECT_ID_ARG: data.project.id, 'id': data.plan.id,
            }))
            data.plan_updated_at = plan['updated_at']

    def _snapshot(self) -> dict[str, list[dict]]:
        return {
            model.__name__: list(model.objects.order_by('pk').values())
            for model in (Crop, PlantingPlan, CropImportDraft, PublicCropChangeProposal)
        }

    def _client_for(self, tool: str) -> APIClient:
        spec = MCP_TOOLS_BY_NAME[tool]
        return self.client_admin if spec.requires_library_direct_edit else self.client_mcp

    def test_every_write_tool_is_covered(self) -> None:
        write_tools = {spec.name for spec in MCP_TOOL_SPECS if not spec.read_only}
        self.assertEqual(set(CROSS_PROJECT_CASES), write_tools)

    def test_ids_of_another_connected_project_are_refused(self) -> None:
        for tool, cases in CROSS_PROJECT_CASES.items():
            if isinstance(cases, str):
                continue
            for index, (build, _positive) in enumerate(cases):
                with self.subTest(tool=tool, case=index):
                    before = self._snapshot()
                    arguments = {
                        PROJECT_ID_ARG: self.alpha.project.id,
                        **build(self, self.alpha, self.beta),
                    }
                    error = self._error(self._call(self._client_for(tool), tool, arguments))
                    self.assertIn(error['status'], {400, 403, 404, 409}, error)
                    self.assertEqual(self._snapshot(), before)

    def test_the_same_calls_with_own_ids_are_accepted(self) -> None:
        for tool, cases in CROSS_PROJECT_CASES.items():
            if isinstance(cases, str):
                continue
            for index, (build, positive) in enumerate(cases):
                if not positive:
                    continue
                with self.subTest(tool=tool, case=index), transaction.atomic():
                    arguments = {
                        PROJECT_ID_ARG: self.alpha.project.id,
                        **build(self, self.alpha, self.alpha),
                    }
                    self._ok(self._call(self._client_for(tool), tool, arguments))
                    transaction.set_rollback(True)


class McpConnectionEditTests(McpMultiProjectTestBase):
    def setUp(self) -> None:
        super().setUp()
        self.browser = APIClient()
        self.browser.force_authenticate(user=self.user)

    def _edit(self, client: APIClient, grant_id: int, payload: dict):
        return client.patch(f'{CONNECTIONS_URL}{grant_id}/', payload, format='json')

    def test_list_shows_projects_and_permissions(self) -> None:
        _client, token = self._connect(
            {self.alpha.project: READ, self.beta.project: WRITE}, auto_add=True,
        )
        listed = self.browser.get(CONNECTIONS_URL)

        self.assertEqual(listed.status_code, 200)
        row = next(item for item in listed.data if item['id'] == token.grant_id)
        self.assertEqual(row['projects'], [
            {'id': self.alpha.project.id, 'name': 'Alphahof', 'scope': READ},
            {'id': self.beta.project.id, 'name': 'Betahof', 'scope': WRITE},
        ])
        self.assertTrue(row['auto_add_new_projects'])

    def test_edit_applies_to_an_access_token_already_issued(self) -> None:
        client, token = self._connect({self.alpha.project: READ})

        edited = self._edit(self.browser, token.grant_id, {
            'projects': [
                {'project_id': self.alpha.project.id, 'scope': READ},
                {'project_id': self.beta.project.id, 'scope': WRITE},
            ],
            'auto_add_new_projects': False,
        })
        written = self._ok(self._call(client, 'update_crop', {
            PROJECT_ID_ARG: self.beta.project.id, 'id': self.beta.crop.id, 'notes': 'neu',
        }))

        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual([item['id'] for item in edited.data['projects']], [
            self.alpha.project.id, self.beta.project.id,
        ])
        self.assertEqual(written['notes'], 'neu')

        removed = self._edit(self.browser, token.grant_id, {
            'projects': [{'project_id': self.beta.project.id, 'scope': READ}],
            'auto_add_new_projects': False,
        })
        gone = self._error(self._call(
            client, 'list_crops', {PROJECT_ID_ARG: self.alpha.project.id},
        ))
        lowered = self._error(self._call(client, 'update_crop', {
            'id': self.beta.crop.id, 'notes': 'nochmal',
        }))

        self.assertEqual(removed.status_code, 200)
        self.assertEqual(gone['error']['code'], 'project_not_connected')
        self.assertEqual(lowered['status'], 403)

    def test_empty_selection_is_refused(self) -> None:
        _client, token = self._connect({self.alpha.project: READ})

        response = self._edit(self.browser, token.grant_id, {
            'projects': [], 'auto_add_new_projects': False,
        })

        self.assertEqual(response.status_code, 400)
        self.assertIn('projects', response.data)
        self.assertEqual(
            list(McpOAuthGrantProject.objects.filter(grant_id=token.grant_id).values_list(
                'project_id', flat=True,
            )),
            [self.alpha.project.id],
        )

    def test_invalid_selections_are_refused(self) -> None:
        _client, token = self._connect({self.alpha.project: READ})
        stranger_project = Project.objects.create(name='Fremd', slug='fremd-edit')
        for projects in (
            [{'project_id': stranger_project.id, 'scope': READ}],
            [{'project_id': self.alpha.project.id, 'scope': 'admin'}],
            [{'project_id': self.alpha.project.id}, {'project_id': self.alpha.project.id}],
            'all',
        ):
            with self.subTest(projects=projects):
                response = self._edit(self.browser, token.grant_id, {
                    'projects': projects, 'auto_add_new_projects': False,
                })
                self.assertEqual(response.status_code, 400)

    def test_revoked_connections_cannot_be_edited(self) -> None:
        _client, token = self._connect({self.alpha.project: READ})
        token.grant.revoke()

        response = self._edit(self.browser, token.grant_id, {
            'projects': [{'project_id': self.beta.project.id, 'scope': READ}],
            'auto_add_new_projects': False,
        })

        self.assertEqual(response.status_code, 409)
        self.assertFalse(McpOAuthGrantProject.objects.filter(
            grant_id=token.grant_id, project=self.beta.project,
        ).exists())

    def test_only_the_owner_in_a_browser_session_can_edit(self) -> None:
        mcp_client, token = self._connect({self.alpha.project: READ})
        payload = {
            'projects': [{'project_id': self.beta.project.id, 'scope': DELETE}],
            'auto_add_new_projects': True,
        }
        outsider = User.objects.create_user(username='outsider', password='pw')
        ProjectMembership.objects.create(user=outsider, project=self.beta.project)
        outsider_browser = APIClient()
        outsider_browser.force_authenticate(user=outsider)
        # A session left over from the retired browser agent login (#1191)
        # is rejected before authentication, never treated as the owner's.
        agent_session = APIClient()
        agent_session.force_login(self.user)
        session = agent_session.session
        session['agent_mode'] = True
        session['agent_project_id'] = self.alpha.project.id
        session.save()

        attempts = {
            'other user': self._edit(outsider_browser, token.grant_id, payload).status_code,
            'agent session': self._edit(agent_session, token.grant_id, payload).status_code,
            'mcp token': self._edit(mcp_client, token.grant_id, payload).status_code,
            'api token': self._edit(
                self._pat(self.alpha.project, DELETE), token.grant_id, payload,
            ).status_code,
            'anonymous': self._edit(APIClient(), token.grant_id, payload).status_code,
        }

        self.assertEqual(attempts['other user'], 404)
        self.assertIn(attempts['agent session'], {401, 403})
        self.assertIn(attempts['mcp token'], {401, 403})
        self.assertIn(attempts['api token'], {401, 403})
        self.assertIn(attempts['anonymous'], {401, 403})
        self.assertIn(agent_session.get('/api/mcp/oauth/connections/').status_code, {401, 403})
        self.assertIn(
            agent_session.delete(f'/api/mcp/oauth/connections/{token.grant_id}/').status_code,
            {401, 403},
        )
        self.assertEqual(
            list(McpOAuthGrantProject.objects.filter(grant_id=token.grant_id).values_list(
                'project_id', 'scope',
            )),
            [(self.alpha.project.id, READ)],
        )

    def test_a_connection_cannot_reach_connection_management_through_tools(self) -> None:
        names = {spec.path for spec in MCP_TOOL_SPECS}
        self.assertFalse(any(path.startswith('/api/mcp/') for path in names))


class McpAutoAddProjectTests(McpMultiProjectTestBase):
    def _create_project(self, name: str) -> Project:
        browser = APIClient()
        browser.force_authenticate(user=self.user)
        response = browser.post('/api/projects/', {'name': name}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return Project.objects.get(pk=response.data['id'])

    def _join_by_invitation(self) -> Project:
        inviter = User.objects.create_user(username='inviter', password='pw')
        project = Project.objects.create(name='Eingeladen', slug='eingeladen')
        ProjectMembership.objects.create(user=inviter, project=project, role='admin')
        invitation = ProjectInvitation.objects.create(
            project=project, email=self.user.email, role='member', token='multi-invite',
            invited_by=inviter, expires_at=timezone.now() + timedelta(days=14),
        )
        accept_invitation(invitation=invitation, user=self.user)
        return project

    def test_created_projects_join_with_read_access_invited_ones_do_not(self) -> None:
        client, token = self._connect({self.alpha.project: WRITE}, auto_add=True)
        _other_client, other_token = self._connect({self.alpha.project: READ})

        created = self._create_project('Neuhof')
        invited = self._join_by_invitation()
        connected = self._ok(self._call(client, 'list_connected_projects'))['projects']

        self.assertIn({'id': created.id, 'name': 'Neuhof', 'scope': READ}, connected)
        self.assertNotIn(invited.id, {item['id'] for item in connected})
        self.assertFalse(McpOAuthGrantProject.objects.filter(
            grant_id=other_token.grant_id, project__in=[created, invited],
        ).exists())
        self.assertTrue(McpOAuthGrantProject.objects.filter(
            grant_id=token.grant_id, project=created, scope=READ,
        ).exists())

    def test_revoked_connections_get_no_new_projects(self) -> None:
        _client, token = self._connect({self.alpha.project: READ}, auto_add=True)
        token.grant.revoke()

        created = self._create_project('Spaethof')

        self.assertFalse(McpOAuthGrantProject.objects.filter(project=created).exists())


class McpConsentDecisionTests(APITestCase):
    redirect_uri = 'https://claude.ai/api/mcp/auth_callback'

    def setUp(self) -> None:
        cache.clear()
        self.user = User.objects.create_user(username='consent', password='pw')
        self.alpha = Project.objects.create(name='Alpha', slug='alpha-consent')
        self.beta = Project.objects.create(name='Beta', slug='beta-consent')
        self.stranger = Project.objects.create(name='Fremd', slug='fremd-consent')
        for project in (self.alpha, self.beta):
            ProjectMembership.objects.create(user=self.user, project=project, role='admin')
        self.browser = APIClient()
        self.browser.force_authenticate(user=self.user)
        registered = self.client.post('/api/mcp/oauth/register/', {
            'client_name': 'Consent Client', 'redirect_uris': [self.redirect_uri],
        }, format='json')
        self.client_id = registered.data['client_id']

    def _decision(self, scope: str, **body: Any):
        return self.browser.post('/api/mcp/oauth/authorize/decision/', {
            'client_id': self.client_id,
            'redirect_uri': self.redirect_uri,
            'response_type': 'code',
            'code_challenge': 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
            'code_challenge_method': 'S256',
            'scope': scope,
            'state': 'xyz',
            'decision': 'approve',
            **body,
        }, format='json')

    def test_approval_stores_every_selected_project_with_its_scope(self) -> None:
        response = self._decision('read write delete', projects=[
            {'project_id': self.alpha.id, 'scope': READ},
            {'project_id': self.beta.id, 'scope': DELETE},
        ], auto_add_new_projects=True)

        self.assertEqual(response.status_code, 200, response.data)
        rows = McpOAuthGrantProject.objects.order_by('project__name')
        self.assertEqual(
            [(row.project_id, row.scope) for row in rows],
            [(self.alpha.id, READ), (self.beta.id, DELETE)],
        )
        self.assertTrue(rows[0].grant.auto_add_new_projects)

    def test_refusals(self) -> None:
        cases = {
            'empty': ({'projects': []}, 'invalid_request'),
            'scope above the request': (
                {'projects': [{'project_id': self.alpha.id, 'scope': WRITE}]}, 'invalid_scope',
            ),
            'not a member': (
                {'projects': [{'project_id': self.stranger.id, 'scope': READ}]},
                'access_denied',
            ),
            'auto add not a boolean': (
                {
                    'projects': [{'project_id': self.alpha.id, 'scope': READ}],
                    'auto_add_new_projects': 'yes',
                },
                'invalid_request',
            ),
        }
        for label, (body, error) in cases.items():
            with self.subTest(case=label):
                response = self._decision('read', **body)
                self.assertEqual(response.status_code, 400, response.data)
                self.assertEqual(response.data['error'], error)
        self.assertFalse(McpOAuthGrantProject.objects.exists())

    def test_deprecated_single_project_decision_still_works(self) -> None:
        response = self._decision('read write', project_id=self.beta.id, granted_scope=WRITE)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            list(McpOAuthGrantProject.objects.values_list('project_id', 'scope')),
            [(self.beta.id, WRITE)],
        )
