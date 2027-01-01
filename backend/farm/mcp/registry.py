"""Versioned API-to-MCP tool registry, schema derivation, and parity audit (#952).

Every externally accessible OpenFarmPlanner API operation (ordinary
``api_token_actions``, superuser opt-in ``api_token_library_admin_actions``,
the direct-edit entry editor ``api_token_library_editor_actions`` and
the moderator opt-ins ``api_token_moderation_read_actions`` and
``api_token_moderation_suggest_actions``) is mapped here to a typed MCP tool or
listed in ``MCP_EXCLUDED_OPERATIONS`` with an explicit reason. Automated contract tests in
``farm/tests/test_mcp_api_parity.py`` fail CI whenever the live API surface
diverges from this registry.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

from drf_spectacular.generators import SchemaGenerator

from farm.agent_api.schema import _is_legacy_alias, _public_api_prefix
from farm.models import McpOAuthAccessToken, ProjectApiToken
from farm.services.mcp_connections import SCOPE_RANK, connected_projects, highest_scope

MCP_INVENTORY_VERSION = '2026-12-24.1'
HTTP_METHODS = frozenset({'get', 'post', 'put', 'patch', 'delete'})
MAX_SCHEMA_DEPTH = 12
SEASON_HEADER_ARG = 'season_id'
SEASON_ARG_DESCRIPTION = (
    'Optional season ID (sent as X-Season-Id); use the id of a season returned by '
    'list_seasons. Omit it to apply no season filter.'
)
LANGUAGE_QUERY_ARG = 'language'
# Selects the project a tool acts on (#2752); never forwarded to the REST view.
PROJECT_ID_ARG = 'project_id'
PROJECT_ID_ARG_DESCRIPTION = (
    'ID of the project to work in, from list_connected_projects. Required when the '
    'connection reaches several projects; may be omitted when it reaches exactly one. '
    'IDs of crops, beds, seasons, plans and import drafts must belong to this project.'
)
# REST query parameter that switches a list endpoint to compact records (#2747). The list
# tools of a ``compact_list`` spec always send it; it is not offered to the client.
COMPACT_QUERY_ARG = 'compact'
# Records per page of a compact list tool unless the client passes page_size (REST keeps 100).
COMPACT_LIST_PAGE_SIZE = 50
PAGING_NOTE = (
    f'A page holds {COMPACT_LIST_PAGE_SIZE} records unless page_size is set. The response '
    'carries count, page, page_size, total_pages, next_page and previous_page; request '
    'next_page as page until it is null.'
)

# Hint rule for write tools (#2748): every tool that is not read-only sets destructiveHint,
# because it changes, replaces, restores or removes existing data, unless it is listed here.
# A listed tool only adds new records (a crop, an import draft, planned planting plans) and
# never changes an existing one; it must be a POST. Clients use the hint to ask the user for
# confirmation. test_mcp_api_parity.py enforces the rule for every tool.
MCP_ADDITIVE_WRITE_TOOLS: frozenset[str] = frozenset({
    'create_crop',
    'create_crop_species_change',
    'preview_crop_import',
    'import_public_crop',
    'create_planting_plans',
})

# Protocol/schema meta-operations deliberately excluded from MCP tools.
MCP_EXCLUDED_OPERATIONS: dict[tuple[str, str], str] = {
    (
        '/api/agent/openapi.json',
        'get',
    ): 'REST OpenAPI schema discovery is replaced by native MCP tools/list discovery.',
}


@dataclass(frozen=True)
class McpToolSpec:
    """One MCP tool backed directly by an allowlisted DRF API operation."""

    name: str
    title: str
    description: str
    path: str
    method: str
    required_scope: str
    read_only: bool
    destructive: bool
    idempotent: bool
    open_world: bool = False
    requires_library_direct_edit: bool = False
    # With requires_library_direct_edit: a token that prepares library changes qualifies
    # too, not only a superuser's direct-edit token (entry editor actions, #2761, #2931).
    includes_moderator_direct_edit: bool = False
    requires_library_moderation_read: bool = False
    # The second moderator opt-in: store a suggested decision (#2751).
    requires_library_moderation_suggest: bool = False
    path_params: tuple[str, ...] = ()
    query_params: tuple[str, ...] = ()
    supports_season_header: bool = False
    supports_language_param: bool = True
    compact_list: bool = False
    # False only for tools that read no project data (#2752): they need no project_id.
    project_scoped: bool = True
    fallback_schema: dict[str, Any] | None = None

    @property
    def operation_key(self) -> tuple[str, str]:
        return (self.path, self.method)

    def annotations(self) -> dict[str, Any]:
        return {
            'title': self.title,
            'readOnlyHint': self.read_only,
            'destructiveHint': self.destructive,
            'idempotentHint': self.idempotent,
            'openWorldHint': self.open_world,
        }


def _id_path_schema(
    *,
    param_name: str = 'id',
    param_type: str = 'integer',
    extra_props: dict[str, Any] | None = None,
    required: tuple[str, ...] = (),
) -> dict[str, Any]:
    props: dict[str, Any] = {
        param_name: {'type': param_type, 'description': f'Target {param_name}.'},
    }
    if extra_props:
        props.update(extra_props)
    req = [param_name, *[name for name in required if name != param_name]]
    return {'type': 'object', 'properties': props, 'required': req}


def _list_schema(extra_props: dict[str, Any] | None = None) -> dict[str, Any]:
    props: dict[str, Any] = {
        'page': {'type': 'integer', 'minimum': 1, 'description': 'Page number (1-indexed).'},
        'page_size': {
            'type': 'integer',
            'minimum': 1,
            'maximum': 1000,
            'description': 'Results per page (default 100, max 1000).',
        },
    }
    if extra_props:
        props.update(extra_props)
    return {'type': 'object', 'properties': props}


_READ = ProjectApiToken.SCOPE_READ
_WRITE = ProjectApiToken.SCOPE_WRITE
_DELETE = ProjectApiToken.SCOPE_DELETE

MCP_TOOL_SPECS: tuple[McpToolSpec, ...] = (
    # --- Agent context ---
    McpToolSpec(
        name='list_connected_projects',
        title='List Connected Projects',
        description=(
            'List the projects this MCP connection or API token reaches, each with its ID, '
            'name and granted scope (read, write or delete). Call it first and pass the ID '
            'as project_id to the other tools.'
        ),
        path='/api/agent/projects/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        supports_language_param=False,
        project_scoped=False,
    ),
    McpToolSpec(
        name='get_agent_context',
        title='Get Connected Project Context',
        description=(
            'Return the project ID, project name, and granted scope (read, write, delete) '
            'of one project of the current MCP connection or API token.'
        ),
        path='/api/agent/context/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='get_project_settings',
        title='Get Project Settings',
        description=(
            'Return the planning settings of a project: region, default currency (empty '
            'means the regional currency), default bed length and width in meters, the '
            'season pattern (start day and month) and the succession rules (whether a '
            'follow-up crop may take over a bed during the harvest phase, and the minimum '
            'days after the start of harvest). Read-only for every scope.'
        ),
        path='/api/project-settings/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        supports_language_param=False,
    ),
    # --- Crops ---
    McpToolSpec(
        name='list_crops',
        title='List Project Crops',
        description=(
            'List crops (Kulturen and Sorten) in the selected project as compact records: id, '
            'name, variety, display name, species, family, cultivation and planning type, '
            'growth duration and tags. Notes, translations, supplier offers and library '
            'fields are left out; get_crop returns the full record. Search with q (free text '
            'over names, varieties and species names in every language, for example "Tomate" '
            'or "Paradeiser"; every word must match). Set include_deleted=true to include '
            f'soft-deleted crops. {PAGING_NOTE}'
        ),
        path='/api/crops/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('q', 'include_deleted', 'page', 'page_size'),
        compact_list=True,
    ),
    McpToolSpec(
        name='get_crop',
        title='Get Project Crop',
        description='Retrieve full details, effective values, and supplier offers for one crop.',
        path='/api/crops/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='create_crop',
        title='Create Project Crop',
        description=(
            'Create a new, unlinked crop (Kultur or Sorte) in the selected project. Before '
            'creating '
            'one, search the public crop library with list_public_crops and import a matching '
            'entry with import_public_crop instead of recreating it. Prefer seed_requirements '
            'and supplier_data_input for seed rates and supplier offers.'
        ),
        path='/api/crops/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=False,
        idempotent=False,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='replace_crop',
        title='Replace Project Crop',
        description='Replace a project crop (HTTP PUT) using full validated crop fields.',
        path='/api/crops/{id}/',
        method='put',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='update_crop',
        title='Update Project Crop',
        description='Partially update a project crop (HTTP PATCH); omitted fields stay unchanged.',
        path='/api/crops/{id}/',
        method='patch',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='delete_crop',
        title='Soft-Delete Project Crop',
        description=(
            'Soft-delete a project crop. Requires delete scope; call preview_crop_delete first '
            'to inspect dependent planting plans and records.'
        ),
        path='/api/crops/{id}/',
        method='delete',
        required_scope=_DELETE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='preview_crop_delete',
        title='Preview Crop Deletion Impact',
        description='Preview which records are affected before soft-deleting a crop.',
        path='/api/crops/{id}/delete-preview/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='undelete_crop',
        title='Restore Soft-Deleted Crop',
        description='Restore a previously soft-deleted project crop. Requires delete scope.',
        path='/api/crops/{id}/undelete/',
        method='post',
        required_scope=_DELETE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='get_crop_history',
        title='Get Crop Revision History',
        description='List recorded revision history entries for a project crop.',
        path='/api/crops/{id}/history/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='check_crop_duplicate',
        title='Check Crop Duplicate',
        description=(
            'Check whether a crop name and optional variety already exist in the selected project '
            'without mutating any data.'
        ),
        path='/api/crops/duplicate-check/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('name', 'variety', 'exclude_id'),
    ),
    McpToolSpec(
        name='get_seed_rate_constraints',
        title='Get Seed Rate Constraints',
        description='Return canonical seed-rate units and unit-specific value constraints.',
        path='/api/crops/seed-rate-constraints/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
    ),
    McpToolSpec(
        name='map_crop_plant_health',
        title='Map Crop Plant Health Entries',
        description=(
            'Save explicit private plant-health catalogue mappings for a crop using optimistic '
            'timestamp concurrency control.'
        ),
        path='/api/crops/{id}/plant-health/mappings/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=False,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='publish_crop_to_public_library',
        title='Publish Crop to Public Library',
        description=(
            'Submit a project crop or its local changes to the shared CC BY-SA 4.0 public crop '
            'library. Ordinary connections always queue a moderated change proposal.'
        ),
        path='/api/crops/{id}/publish-public/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=False,
        open_world=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    # --- Bounded two-step crop & supplier catalogue imports ---
    McpToolSpec(
        name='preview_crop_import',
        title='Preview Bounded Crop Import',
        description=(
            'Validate up to 500 crop/supplier rows against the selected project without '
            'writing crop '
            'data. Returns draft_id, checksum, warnings, and per-field analysis for review.'
        ),
        path='/api/crop-imports/preview/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=False,
        idempotent=False,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='get_crop_import_draft',
        title='Get Crop Import Draft',
        description='Retrieve a previously previewed crop import draft by draft_id.',
        path='/api/crop-imports/{draft_id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('draft_id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='apply_crop_import',
        title='Apply Confirmed Crop Import Draft',
        description=(
            'Transactionally apply a reviewed crop import draft. Requires confirm=true and the '
            'exact checksum returned by preview_crop_import (plus acknowledge_warnings=true when '
            'warnings exist). Retrying an applied draft is idempotent.'
        ),
        path='/api/crop-imports/{draft_id}/apply/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('draft_id',),
        supports_language_param=False,
    ),
    # --- Public crops (ordinary moderator surface) ---
    McpToolSpec(
        name='replace_public_crop',
        title='Replace Public Crop Entry',
        description=(
            'Replace a public crop library entry (HTTP PUT). Restricted to library moderators '
            '(ordinary tokens queue a moderated proposal; a library_prepare_changes token needs '
            'base_version and adds the change to its package, which goes live only once a '
            'moderator confirms it in the app (response prepared_change); a superuser\'s '
            'direct-edit token writes live with base_version).'
        ),
        path='/api/public-crops/{id}/',
        method='put',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='update_public_crop',
        title='Update Public Crop Entry',
        description=(
            'Partially update a public crop library entry (HTTP PATCH). Restricted to library '
            'moderators (ordinary tokens queue a moderated proposal; a library_prepare_changes '
            'token needs base_version and adds the change to its package, which goes live only '
            'once a moderator confirms it in the app (response prepared_change); a superuser\'s '
            'direct-edit token writes live with base_version).'
        ),
        path='/api/public-crops/{id}/',
        method='patch',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    # --- Public crop library (published entries, read and import; #2693) ---
    McpToolSpec(
        name='list_public_crops',
        title='List Public Library Crops',
        description=(
            'Search the shared public crop library (published entries only; drafts and removed '
            'entries are never returned). Filter with q (free text over names, varieties and '
            'species names in every language, for example "Tomate" or "Tomato"), name, variety '
            'or crop_species (species ID). Without a filter it returns the whole library page '
            'by page. Records are compact (identity, species, family, cultivation type, growth '
            'duration, version and whether the project already imported it); get_public_crop '
            f'returns the full entry. Import a match with import_public_crop. {PAGING_NOTE}'
        ),
        path='/api/public-crops/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        query_params=('q', 'name', 'variety', 'crop_species', 'page', 'page_size'),
        compact_list=True,
        project_scoped=False,
    ),
    McpToolSpec(
        name='get_public_crop',
        title='Get Public Library Crop',
        description=(
            'Retrieve one published public crop library entry, including its version and, for '
            'the selected project, whether it was already imported (project_import_status).'
        ),
        path='/api/public-crops/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        path_params=('id',),
        project_scoped=False,
    ),
    McpToolSpec(
        name='preview_public_crop_import',
        title='Preview Public Crop Import',
        description=(
            'List the crops of the selected project that importing this library entry would '
            'collide '
            'with (already linked crops and unlinked crops with a matching name). Read-only; use '
            'it to resolve a 409 from import_public_crop.'
        ),
        path='/api/public-crops/{id}/import-preview/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='import_public_crop',
        title='Import Public Library Crop',
        description=(
            'Import one published library entry into the selected project as a crop linked to it, '
            'recorded in the project history. It never overwrites a project crop on its own: '
            'when the project already has a matching crop the call fails with 409 '
            '(existing_crop_requires_link, duplicate_general_crop, import_requires_confirmation '
            'or multiple_linked_crops) and preview_public_crop_import names the crops involved. '
            'mode "update" with target_crop_id then overwrites that linked crop with the current '
            'library version (omitting target_crop_id is deprecated and refused with 409 '
            'multiple_linked_crops when several crops are linked), and mode "new" creates another '
            'crop. Pass expected_project_id (from get_agent_context) to be refused when the '
            'connection is bound to another project.'
        ),
        path='/api/public-crops/{id}/import/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=False,
        idempotent=False,
        open_world=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    # --- Seasons (read-only; #2693) ---
    McpToolSpec(
        name='list_seasons',
        title='List Project Seasons',
        description=(
            'List the seasons of the selected project, newest first, with id, label, start_date, '
            'end_date and planting_plan_count. Pass an id as season_id to list_planting_plans, '
            'get_planting_plan or list_tasks to read one season.'
        ),
        path='/api/seasons/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
        supports_language_param=False,
    ),
    McpToolSpec(
        name='get_season',
        title='Get Project Season',
        description=(
            'Retrieve one season of the selected project: id, label, start_date, end_date and '
            'planting_plan_count.'
        ),
        path='/api/seasons/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
        supports_language_param=False,
    ),
    # --- Growing areas (locations, fields, beds) ---
    McpToolSpec(
        name='list_locations',
        title='List Project Locations',
        description='List farm locations (Standorte) in the selected project.',
        path='/api/locations/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_location',
        title='Get Project Location',
        description='Retrieve details for a single farm location in the selected project.',
        path='/api/locations/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_fields',
        title='List Project Fields',
        description='List fields/parcels (Parzellen) in the selected project.',
        path='/api/fields/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_field',
        title='Get Project Field',
        description='Retrieve details for a single field/parcel in the selected project.',
        path='/api/fields/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_beds',
        title='List Project Beds',
        description='List growing beds (Beete) in the selected project.',
        path='/api/beds/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_bed',
        title='Get Project Bed',
        description='Retrieve details for a single growing bed in the selected project.',
        path='/api/beds/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    # --- Planting plans & tasks ---
    McpToolSpec(
        name='list_planting_plans',
        title='List Planting Plans',
        description=(
            'List planting plans in the selected project. Pass season_id (an id from list_seasons) '
            'to get the plans of that season plus those carried into it from other seasons; an '
            'unknown season_id returns an empty list. Without season_id the list is not '
            'filtered by season and contains the plans of all seasons. Area filters: bed, '
            'field, location, individual_location. Records are compact (crop, cultivation '
            'type, dates, area, plant count); get_planting_plan returns the full plan with '
            f'notes and findings. {PAGING_NOTE}'
        ),
        path='/api/planting-plans/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=(
            'bed',
            'field',
            'location',
            'individual_location',
            'growing_area_hierarchy',
            'page',
            'page_size',
        ),
        supports_season_header=True,
        compact_list=True,
    ),
    McpToolSpec(
        name='get_planting_plan',
        title='Get Planting Plan',
        description=(
            'Retrieve details for one planting plan. With season_id (an id from list_seasons) '
            'only plans of that season or carried into it are found, otherwise the call returns '
            '404; across_seasons=true finds the plan in any season of the project. Without '
            'season_id the plan is found in any season.'
        ),
        path='/api/planting-plans/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
        query_params=('across_seasons',),
        supports_season_header=True,
    ),
    # --- Planting-plan checks (read) and creation (write) (#2695) ---
    McpToolSpec(
        name='suggest_beds',
        title='Suggest Beds for a Crop',
        description=(
            'Rank every bed of the selected project for a crop and period by crop rotation fit, '
            'with each bed\'s free area in m² for the period (free_area_sqm). Pass area_sqm to '
            'flag beds that cannot hold the plan (has_enough_area: false, listed last). Use '
            'the returned bed id as bed_id in preview_planting_plans and '
            'create_planting_plans.'
        ),
        path='/api/planting-plans/bed-suggestions/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=(
            'crop_id', 'planting_date', 'end_date', 'clearing_date', 'planning_type', 'area_sqm',
            'cultivation_type', 'exclude_plan_id', 'growing_method_id',
        ),
    ),
    McpToolSpec(
        name='check_crop_rotation',
        title='Check Crop Rotation',
        description=(
            'Check a crop on one bed for a period against the crop rotation rules, good and '
            'bad neighbours and site suitability, as the planting-plan dialog does. Findings '
            'never block creating a plan; report them to the user.'
        ),
        path='/api/planting-plans/rotation-check/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=(
            'bed_id', 'crop_id', 'planting_date', 'end_date', 'clearing_date', 'planning_type',
            'area_sqm', 'cultivation_type', 'exclude_plan_id', 'growing_method_id',
        ),
    ),
    McpToolSpec(
        name='check_timing_windows',
        title='Check Timing Windows',
        description=(
            'Check whether a planting date fits the crop\'s sowing and planting windows in the '
            'growing environment of the bed, plus germination hints. Findings never block '
            'creating a plan; report them to the user.'
        ),
        path='/api/planting-plans/timing-window-check/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=(
            'crop_id', 'planting_date', 'cultivation_type', 'bed_id', 'parcel_id',
            'growing_method_id', 'planned_sowing_date', 'planned_propagation_start_date',
        ),
    ),
    McpToolSpec(
        name='preview_planting_plans',
        title='Preview Planting Plans',
        description=(
            'Check up to 50 planned planting plans without saving anything. Name crops and '
            'beds as the user does (or pass crop_id and bed_id); unknown or ambiguous names '
            'come back with candidates under unresolved_references and are never guessed. Pass '
            'season_id (from list_seasons) or a season label per row; only existing seasons, '
            'planned dates and an area (area_usage_sqm or bed_share) are accepted. Each row '
            'reports errors (exceeded bed capacity blocks it) and warnings (crop rotation, '
            'timing windows). A row with assignment_open only needs a crop or bed from '
            'unresolved_references. Recommended before create_planting_plans; create checks '
            'everything again.'
        ),
        path='/api/planting-plan-imports/preview/',
        method='post',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        supports_season_header=True,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='create_planting_plans',
        title='Create Planting Plans',
        description=(
            'Create up to 50 planned planting plans in one transaction, with the same rows '
            'and rules as preview_planting_plans, which is recommended first. Every row is '
            'checked again: rows that are blocked or duplicate an existing plan are skipped, '
            'and items names each row with its outcome, the new planting_plan_id and its '
            'rotation and timing warnings, which you should report. Send a request_id (UUID) '
            'and reuse it on a retry; the same request_id never creates the plans twice. The '
            'plans appear as one entry in the project history, named after this connection, '
            'and the user can undo it in the app. Seasons, actual dates and accepting a '
            'rotation conflict are left to the app.'
        ),
        path='/api/planting-plan-imports/apply/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=False,
        idempotent=True,
        supports_season_header=True,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='update_planting_plan',
        title='Update Planting Plan',
        description=(
            'Change a planned planting plan: bed, planting_date, planned harvest dates, '
            'cultivation_type, growing_method (an id from the crop\'s effective_growing_methods, '
            'or null), area_usage_sqm and notes. A growing method sets the cultivation type; a '
            'cultivation_type change alone clears a growing method that does not fit it. Read '
            'the plan first (get_planting_plan) '
            'and send its updated_at as expected_updated_at; if the plan changed since, nothing '
            'is saved and the error carries the current state to retry from. Any other field '
            'is refused, not ignored. The bed\'s free area is always checked (suggest_beds with '
            'exclude_plan_id shows it); crop rotation and timing-window findings come back '
            'with the plan and never block, so report them to the user. A plan with a crop '
            'layout in a bed can only change its bed (and notes): the layout moves along if it '
            'fits at the same position and is free there, otherwise nothing is saved and '
            'placement_code names the reason. Every other change of such a plan, plans with '
            'recorded work or individual plants, crops, seasons, actual dates and accepting a '
            'rotation conflict are left to the app. The change appears in the '
            'project history named after this connection, and the user can undo it there.'
        ),
        path='/api/planting-plans/{id}/',
        method='patch',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        path_params=('id',),
        supports_season_header=True,
        supports_language_param=False,
    ),
    McpToolSpec(
        name='list_tasks',
        title='List Project Tasks',
        description=(
            'List project tasks. Pass season_id (an id from list_seasons) to get only the tasks '
            'of that season; without it tasks of all seasons are returned. Further filters: '
            'status, date range, crop, planting plan, field and origin. Records are compact '
            '(title, status, due date, links); get_task returns the full task with its '
            f'description. {PAGING_NOTE}'
        ),
        path='/api/tasks/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=(
            'across_seasons',
            'assigned_to',
            'crop',
            'due_date__gte',
            'due_date__lte',
            'field',
            'origin',
            'planting_plan',
            'season',
            'status',
            'page',
            'page_size',
        ),
        supports_season_header=True,
        compact_list=True,
    ),
    McpToolSpec(
        name='get_task',
        title='Get Project Task',
        description='Retrieve details for a single task in the selected project.',
        path='/api/tasks/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    # --- Suppliers, seed packages, companions, task templates, plant families ---
    McpToolSpec(
        name='list_suppliers',
        title='List Project Suppliers',
        description='List suppliers in the selected project. Supports optional q name search.',
        path='/api/suppliers/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('q', 'page', 'page_size'),
    ),
    McpToolSpec(
        name='get_supplier',
        title='Get Project Supplier',
        description='Retrieve details for a single supplier in the selected project.',
        path='/api/suppliers/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_crop_supplier_data',
        title='List Crop Supplier Offers',
        description='List supplier offers associated with crops in the selected project.',
        path='/api/crop-supplier-data/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_crop_supplier_data',
        title='Get Crop Supplier Offer',
        description='Retrieve details for a single crop supplier offer.',
        path='/api/crop-supplier-data/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_seed_packages',
        title='List Seed Packages',
        description='List seed packages (stock) in the selected project.',
        path='/api/seed-packages/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_seed_package',
        title='Get Seed Package',
        description='Retrieve details for a single seed package in the selected project.',
        path='/api/seed-packages/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_crop_companions',
        title='List Crop Companions',
        description='List companion planting relationships (good/bad neighbours) in the project.',
        path='/api/crop-companions/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
    ),
    McpToolSpec(
        name='get_crop_companion',
        title='Get Crop Companion',
        description='Retrieve a single companion planting relationship in the project.',
        path='/api/crop-companions/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_crop_task_templates',
        title='List Crop Task Templates',
        description='List crop task templates in the selected project.',
        path='/api/crop-task-templates/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        query_params=('page', 'page_size'),
    ),
    McpToolSpec(
        name='get_crop_task_template',
        title='Get Crop Task Template',
        description='Retrieve a single crop task template in the selected project.',
        path='/api/crop-task-templates/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
    ),
    McpToolSpec(
        name='list_plant_families',
        title='List Curated Plant Families',
        description='List curated botanical plant families and default rotation break years.',
        path='/api/plant-families/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        project_scoped=False,
    ),
    McpToolSpec(
        name='get_plant_family',
        title='Get Plant Family',
        description='Retrieve one curated plant family by its botanical name (id).',
        path='/api/plant-families/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        path_params=('id',),
        project_scoped=False,
    ),
    # --- Opted-in direct library edit tools (#1650, #2404; editor tools for moderators: #2761) ---
    McpToolSpec(
        name='preview_crop_public_sync',
        title='Preview Crop Public Library Sync',
        description=(
            'Superuser library_direct_edit token only: preview field differences between a '
            'project crop and its linked public library entry. Pass that entry as public_crop_id '
            '(source_public_crop from get_crop).'
        ),
        path='/api/crops/{id}/public-sync/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        path_params=('id',),
        query_params=('public_crop_id',),
        fallback_schema=_id_path_schema(
            extra_props={
                'public_crop_id': {
                    'type': 'integer',
                    'description': 'Published public library entry to compare the crop with.',
                },
            },
            required=('id', 'public_crop_id'),
        ),
    ),
    McpToolSpec(
        name='sync_crop_with_public_library',
        title='Sync Crop with Public Library',
        description=(
            'Superuser library_direct_edit token only: pull, push, pin, or unpin fields between '
            'a project crop and its linked public library entry. Push requires base_version.'
        ),
        path='/api/crops/{id}/public-sync/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=False,
        open_world=True,
        requires_library_direct_edit=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'public_crop_id': {'type': 'integer'},
                'base_version': {'type': 'integer'},
                'pull_fields': {'type': 'array', 'items': {'type': 'string'}},
                'push_fields': {'type': 'array', 'items': {'type': 'string'}},
                'pin_fields': {'type': 'array', 'items': {'type': 'string'}},
                'unpin_fields': {'type': 'array', 'items': {'type': 'string'}},
                'accepted_public_library_terms': {'type': 'boolean'},
            },
        ),
    ),
    McpToolSpec(
        name='preview_crop_public_update',
        title='Preview Pending Public Library Update',
        description=(
            'Superuser library_direct_edit token only: inspect a newer public library version '
            'available for a linked project crop.'
        ),
        path='/api/crops/{id}/public-update/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='preview_crop_publish_public',
        title='Preview Crop Public Publish',
        description=(
            'Superuser library_direct_edit token only: run publishing quality checks for a '
            'project crop without writing.'
        ),
        path='/api/crops/{id}/publish-public/preview/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='preview_crop_publish_public_with_mappings',
        title='Preview Crop Publish with Staged Mappings',
        description=(
            'Superuser library_direct_edit token only: run publishing checks with staged '
            'plant-health mappings without writing.'
        ),
        path='/api/crops/{id}/publish-public/preview/',
        method='post',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'plant_health_mappings': {'type': 'array', 'items': {'type': 'object'}},
            },
        ),
    ),
    McpToolSpec(
        name='list_public_crop_versions',
        title='List Public Crop Versions',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: '
            'retrieve the revision history of a public crop library entry. Moderators see which '
            'API token wrote a version (origin_api_token_prefix).'
        ),
        path='/api/public-crops/{id}/versions/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='relink_public_crop_species',
        title='Relink Public Crop Species',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: relink '
            'a public crop entry to a canonical CropSpecies or repair a stale stored name from its '
            'species. Requires base_version. Through a library_prepare_changes token the '
            'correction is only prepared: it joins the token\'s package and applies once a '
            'moderator confirms it in the app (response prepared_change). Changing the variety '
            'needs a platform administrator (403 public_crop_identity_admin_required otherwise).'
        ),
        path='/api/public-crops/{id}/relink-species/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'crop_species': {'type': 'integer', 'description': 'Canonical CropSpecies ID.'},
                'base_version': {'type': 'integer', 'description': 'Expected public crop version.'},
            },
            required=('id', 'crop_species', 'base_version'),
        ),
    ),
    # --- Crop species change drafts (moderator direct-edit token, #2762) ---
    # Commit, revert and cancel stay in the app: no tool maps them.
    McpToolSpec(
        name='list_crop_species_changes',
        title='List Crop Species Changes',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: list '
            'the crop library\'s crop species changes (split, merge or swap of crop species), '
            'newest first, optionally filtered by status (draft, committed, reverted, cancelled). '
            'Committing, reverting and cancelling a change stay in the app.'
        ),
        path='/api/public-crops/species-changes/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        query_params=('page', 'page_size', 'status'),
        fallback_schema=_list_schema({
            'status': {
                'type': 'string',
                'enum': ['draft', 'committed', 'reverted', 'cancelled'],
                'description': 'Only changes with this status.',
            },
        }),
    ),
    McpToolSpec(
        name='get_crop_species_change',
        title='Get Crop Species Change',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: '
            'retrieve one crop species change with its input and output species, entry counts per '
            'action and, once committed, what blocks a revert.'
        ),
        path='/api/public-crops/species-changes/{id}/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='preview_crop_species_change',
        title='Preview Crop Species Change',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: the '
            'read-only impact of committing a crop species change. Per library entry: its mapping, '
            'new name, the general entry a variety inherits from afterwards, imported crops and '
            'projects, the publishing project\'s crop (by id) with the inherited values that would '
            'change, pending proposals; plus totals and the blockers (can_commit). The commit '
            'itself stays in the app.'
        ),
        path='/api/public-crops/species-changes/{id}/preview/',
        method='get',
        required_scope=_WRITE,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='create_crop_species_change',
        title='Create Crop Species Change Draft',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: draft '
            'a crop species change. A split has one input and at least two outputs, a merge at '
            'least two inputs and one output, a swap one and one; inputs must be published '
            'species. Every active library entry of the inputs is listed for mapping (a merge or '
            'swap maps everything to its output, a split suggests where it can). Nothing in the '
            'library changes until a moderator commits the draft in the app.'
        ),
        path='/api/public-crops/species-changes/',
        method='post',
        required_scope=_WRITE,
        read_only=False,
        destructive=False,
        idempotent=False,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        supports_language_param=False,
        fallback_schema={
            'type': 'object',
            'properties': {
                'change_type': {'type': 'string', 'enum': ['split', 'merge', 'swap']},
                'input_species': {
                    'type': 'array', 'items': {'type': 'integer'}, 'minItems': 1,
                    'description': 'Canonical CropSpecies IDs that are split, merged or swapped.',
                },
                'output_species': {
                    'type': 'array', 'items': {'type': 'integer'}, 'minItems': 1,
                    'description': 'Canonical CropSpecies IDs the entries move to.',
                },
                'reason': {'type': 'string', 'description': 'Why the change is needed.'},
            },
            'required': ['change_type', 'input_species', 'output_species'],
        },
    ),
    McpToolSpec(
        name='update_crop_species_change',
        title='Update Crop Species Change Draft',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: change '
            'the reason, input or output species of a draft crop species change. Changing the '
            'species lists the inputs\' entries again; mappings that no longer fit are dropped. '
            'Only drafts the token\'s owner created; others answer 403 '
            'species_change_not_own_draft.'
        ),
        path='/api/public-crops/species-changes/{id}/',
        method='patch',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'input_species': {'type': 'array', 'items': {'type': 'integer'}},
                'output_species': {'type': 'array', 'items': {'type': 'integer'}},
                'reason': {'type': 'string'},
            },
        ),
    ),
    McpToolSpec(
        name='map_crop_species_change_entries',
        title='Map Crop Species Change Entries',
        description=(
            'Superuser library_direct_edit or moderator library_prepare_changes token only: set '
            'where the listed library entries of a draft crop species change go (action move with '
            'a target_species among the outputs, keep, withdraw for published entries, or empty to '
            'unmap); entries not listed keep their mapping. Returns the updated preview. Only '
            'drafts the token\'s owner created; others answer 403 species_change_not_own_draft.'
        ),
        path='/api/public-crops/species-changes/{id}/entries/',
        method='put',
        required_scope=_WRITE,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        requires_library_direct_edit=True,
        includes_moderator_direct_edit=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'entries': {
                    'type': 'array',
                    'maxItems': 1000,
                    'items': {
                        'type': 'object',
                        'properties': {
                            'public_crop': {'type': 'integer', 'description': 'Library entry ID.'},
                            'action': {
                                'type': 'string', 'enum': ['', 'move', 'keep', 'withdraw'],
                            },
                            'target_species': {
                                'type': ['integer', 'null'],
                                'description': 'Output species ID; required for move.',
                            },
                        },
                        'required': ['public_crop', 'action'],
                    },
                },
            },
            required=('id', 'entries'),
        ),
    ),
    # --- Crop-library moderation queue (moderator opt-in, read-only, #2503, #2750) ---
    McpToolSpec(
        name='list_moderation_queue',
        title='List Crop-Library Moderation Queue',
        description=(
            'Moderators only, with moderation queue read access enabled for this connection '
            'or token: list crop-library moderation queue contributions (pending by default, '
            'or decided/all) with filters for status, kind, crop_species and age (read-only). '
            'Contributors appear only as a label valid within one response (contributor_1, '
            '...) with their explicit UI language setting (language, or null when unknown); '
            'names, trust levels and notes are never included, has_review_note says '
            'that a moderator note exists in the app.'
        ),
        path='/api/public-crops/moderation-queue/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_moderation_read=True,
        query_params=(
            'page',
            'page_size',
            'status',
            'kind',
            'crop_species',
            'min_age_days',
            'max_age_days',
        ),
        fallback_schema=_list_schema({
            'status': {
                'type': 'string',
                'enum': [
                    'pending',
                    'decided',
                    'approved',
                    'partially_approved',
                    'rejected',
                    'all',
                ],
                'description': 'Queue status filter (default: pending).',
            },
            'kind': {
                'type': 'string',
                'enum': ['new_publish', 'edit', 'sync_push', 'restore'],
                'description': 'Contribution kind filter.',
            },
            'crop_species': {
                'type': 'integer',
                'minimum': 1,
                'description': 'Filter by canonical CropSpecies ID.',
            },
            'min_age_days': {
                'type': 'integer',
                'minimum': 0,
                'description': 'Include only contributions at least this many days old.',
            },
            'max_age_days': {
                'type': 'integer',
                'minimum': 0,
                'description': 'Include only contributions at most this many days old.',
            },
        }),
        project_scoped=False,
    ),
    McpToolSpec(
        name='get_moderation_queue_item',
        title='Get Crop-Library Moderation Queue Item',
        description=(
            'Moderators only, with moderation queue read access enabled for this connection '
            'or token: retrieve read-only detail of one crop-library contribution for a '
            'technical review: proposed and current values, field-level diff against the base '
            'revision, sources and provenance, possible duplicates, merge candidates, '
            'conflicts, bulk-approval eligibility, past decisions and available UI actions. '
            'Each contributor carries only a per-response label and explicit UI language '
            'setting (language, or null when unknown). No names, trust levels, user IDs or '
            'notes of contributors or moderators; has_review_note, has_note and '
            'has_contributor_note flag notes to read in the app.'
        ),
        path='/api/public-crops/moderation-queue/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        requires_library_moderation_read=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
        project_scoped=False,
    ),
    # --- Suggested moderation decisions (second moderator opt-in, #2751) ---
    McpToolSpec(
        name='suggest_moderation_decision',
        title='Suggest a Crop-Library Moderation Decision',
        description=(
            'Moderators only, with moderation queue read access and suggested decisions '
            'enabled for this connection or token: store a suggested decision on one pending '
            'crop-library contribution for a moderator to confirm in the app. The suggestion '
            'decides nothing: it does not approve, reject or merge, change the contribution '
            'or the library, notify anyone or make the contribution eligible for bulk '
            'approval, and the contributor never sees it. A new suggestion replaces the '
            'earlier one. Send proposal_revision and entry_version as read with '
            'get_moderation_queue_item (revision and public_crop.version); the suggestion is '
            'refused when either changed and is shown as outdated once the contribution or '
            'entry changes. recommendation is approve, reject or unclear; reason is a short '
            'plain-text explanation; group_decisions optionally accepts or rejects open field '
            'groups (review.groups with decidable true, not for a rejection); sources are '
            'http(s) URLs; review_note_draft drafts the note to the contributor (use '
            'contributor.language when set and appropriate, otherwise English). All text is '
            'shown to moderators as plain text.'
        ),
        path='/api/public-crops/moderation-queue/{id}/suggestion/',
        method='put',
        required_scope=_READ,
        read_only=False,
        destructive=True,
        idempotent=True,
        open_world=True,
        requires_library_moderation_suggest=True,
        path_params=('id',),
        supports_language_param=False,
        fallback_schema=_id_path_schema(
            extra_props={
                'proposal_revision': {
                    'type': 'integer',
                    'minimum': 1,
                    'description': 'The contribution revision that was reviewed.',
                },
                'entry_version': {
                    'type': 'integer',
                    'minimum': 1,
                    'description': 'The library entry version (public_crop.version) reviewed.',
                },
                'recommendation': {
                    'type': 'string',
                    'enum': ['approve', 'reject', 'unclear'],
                    'description': 'The suggested decision.',
                },
                'reason': {
                    'type': 'string',
                    'minLength': 1,
                    'maxLength': 1000,
                    'description': 'Short plain-text reason for the moderator.',
                },
                'group_decisions': {
                    'type': 'array',
                    'maxItems': 50,
                    'description': (
                        'Optional decision per open field group; omitted groups keep the '
                        'default (accept, a conflict reject). Not allowed with reject.'
                    ),
                    'items': {
                        'type': 'object',
                        'properties': {
                            'group': {'type': 'string', 'description': 'review.groups[].key'},
                            'decision': {'type': 'string', 'enum': ['accept', 'reject']},
                            'note': {
                                'type': 'string',
                                'maxLength': 2000,
                                'description': 'Optional plain-text note on this group.',
                            },
                        },
                        'required': ['group', 'decision'],
                    },
                },
                'sources': {
                    'type': 'array',
                    'maxItems': 10,
                    'items': {'type': 'string', 'format': 'uri', 'maxLength': 500},
                    'description': 'Optional http(s) source links.',
                },
                'review_note_draft': {
                    'type': 'string',
                    'maxLength': 2000,
                    'description': 'Optional plain-text draft of the note to the contributor.',
                },
            },
            required=('id', 'proposal_revision', 'entry_version', 'recommendation', 'reason'),
        ),
        project_scoped=False,
    ),
    # --- Crop-library contributor views (read-only, #2502) ---
    McpToolSpec(
        name='list_my_contributions',
        title='List My Crop-Library Contributions',
        description=(
            'List all crop-library contributions submitted by the authenticated user '
            '(newest first) with per-status header counts and filters for status, '
            'crop_species, public_crop, and search.'
        ),
        path='/api/public-crops/my-contributions/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        query_params=('page', 'page_size', 'status', 'crop_species', 'public_crop', 'search'),
        fallback_schema=_list_schema({
            'status': {
                'type': 'string',
                'enum': [
                    'all',
                    'pending',
                    'approved',
                    'partially_approved',
                    'rejected',
                    'withdrawn',
                    'closed',
                    'merged',
                ],
                'description': 'Contribution status filter (default: all).',
            },
            'crop_species': {
                'type': 'integer',
                'minimum': 1,
                'description': 'Filter by canonical CropSpecies ID.',
            },
            'public_crop': {
                'type': 'integer',
                'minimum': 1,
                'description': 'Filter by target public crop-library entry ID.',
            },
            'search': {
                'type': 'string',
                'description': 'Filter by crop name, variety, species name, or summary.',
            },
        }),
    ),
    McpToolSpec(
        name='get_my_contribution',
        title='Get My Crop-Library Contribution',
        description=(
            'Retrieve full read-only detail for one of the authenticated user\'s crop-library '
            'contributions including the field diff against base revision, per-field decisions, '
            'and moderator comments.'
        ),
        path='/api/public-crops/my-contributions/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
    McpToolSpec(
        name='list_project_contributions',
        title='List Project Crop-Library Contributions',
        description=(
            'Project admins only (read-only): list crop-library contributions submitted by '
            'members from the selected project, with per-status counts and filters. '
            'Contributions made from other projects are never visible.'
        ),
        path='/api/public-crops/project-contributions/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        query_params=('page', 'page_size', 'status', 'crop_species', 'public_crop', 'search'),
        fallback_schema=_list_schema({
            'status': {
                'type': 'string',
                'enum': [
                    'all',
                    'pending',
                    'approved',
                    'partially_approved',
                    'rejected',
                    'withdrawn',
                    'closed',
                    'merged',
                ],
                'description': 'Contribution status filter (default: all).',
            },
            'crop_species': {
                'type': 'integer',
                'minimum': 1,
                'description': 'Filter by canonical CropSpecies ID.',
            },
            'public_crop': {
                'type': 'integer',
                'minimum': 1,
                'description': 'Filter by target public crop-library entry ID.',
            },
            'search': {
                'type': 'string',
                'description': 'Filter by crop name, variety, species name, or summary.',
            },
        }),
    ),
    McpToolSpec(
        name='get_project_contribution',
        title='Get Project Crop-Library Contribution',
        description=(
            'Project admins only (read-only): retrieve full detail for one crop-library '
            'contribution submitted from the selected project, including field diff, '
            'per-field decisions, and moderator comments.'
        ),
        path='/api/public-crops/project-contributions/{id}/',
        method='get',
        required_scope=_READ,
        read_only=True,
        destructive=False,
        idempotent=True,
        open_world=True,
        path_params=('id',),
        fallback_schema=_id_path_schema(),
    ),
)

MCP_TOOLS_BY_NAME: dict[str, McpToolSpec] = {spec.name: spec for spec in MCP_TOOL_SPECS}


def _resolve_refs(
    node: Any,
    components: dict[str, Any],
    *,
    seen: frozenset[str] = frozenset(),
    depth: int = 0,
) -> Any:
    if depth >= MAX_SCHEMA_DEPTH:
        return {'type': 'object'}
    if isinstance(node, list):
        return [_resolve_refs(item, components, seen=seen, depth=depth + 1) for item in node]
    if not isinstance(node, dict):
        return node
    ref = node.get('$ref')
    if isinstance(ref, str) and ref.startswith('#/components/schemas/'):
        name = ref.rsplit('/', 1)[-1]
        if name in seen or name not in components:
            return {'type': 'object'}
        merged = copy.deepcopy(components[name])
        for key, value in node.items():
            if key != '$ref':
                merged[key] = value
        return _resolve_refs(merged, components, seen=seen | {name}, depth=depth + 1)
    return {
        key: _resolve_refs(value, components, seen=seen, depth=depth + 1)
        for key, value in node.items()
    }


def _extract_openapi_body_schema(
    operation: dict[str, Any],
    components: dict[str, Any],
) -> tuple[dict[str, Any], list[str]]:
    content = operation.get('requestBody', {}).get('content', {})
    json_media = content.get('application/json') or next(iter(content.values()), None)
    if not isinstance(json_media, dict) or 'schema' not in json_media:
        return {}, []
    resolved = _resolve_refs(json_media['schema'], components)
    if not isinstance(resolved, dict):
        return {}, []
    props = resolved.get('properties', {})
    required = list(resolved.get('required', []))
    return (props if isinstance(props, dict) else {}), required


def _apply_openapi_parameters(
    operation: dict[str, Any],
    components: dict[str, Any],
    properties: dict[str, Any],
    required: list[str],
) -> None:
    for param in operation.get('parameters', ()):
        location = param.get('in')
        name = param.get('name')
        if location == 'header':
            if name == 'X-Season-Id':
                properties[SEASON_HEADER_ARG] = {
                    'type': 'integer',
                    'description': SEASON_ARG_DESCRIPTION,
                }
            continue
        if location not in {'path', 'query'} or not name:
            continue
        schema = _resolve_refs(param.get('schema', {'type': 'string'}), components)
        if param.get('description') and isinstance(schema, dict):
            schema = {**schema, 'description': param['description']}
        properties[name] = schema
        if param.get('required') and name not in required:
            required.append(name)


def _add_language_property(spec: McpToolSpec, properties: dict[str, Any]) -> None:
    if spec.supports_language_param and LANGUAGE_QUERY_ARG not in properties:
        properties[LANGUAGE_QUERY_ARG] = {
            'type': 'string',
            'enum': ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'],
            'description': 'Optional response language override for localized display fields.',
        }


def _add_project_property(properties: dict[str, Any]) -> None:
    # Every tool takes it: a project tool needs it with several connected projects,
    # and a tool without project data uses it for project-specific details only.
    properties[PROJECT_ID_ARG] = {
        'type': 'integer',
        'minimum': 1,
        'description': PROJECT_ID_ARG_DESCRIPTION,
    }


def _build_schema_for_spec(
    spec: McpToolSpec,
    openapi_doc: dict[str, Any],
) -> dict[str, Any]:
    operation = openapi_doc.get('paths', {}).get(spec.path, {}).get(spec.method)
    if not isinstance(operation, dict):
        schema = copy.deepcopy(spec.fallback_schema or {'type': 'object', 'properties': {}})
        _add_language_property(spec, schema.setdefault('properties', {}))
        _add_project_property(schema['properties'])
        return schema

    components = openapi_doc.get('components', {}).get('schemas', {})
    properties: dict[str, Any] = {}
    required: list[str] = []
    _apply_openapi_parameters(operation, components, properties, required)
    if spec.compact_list:
        properties.pop(COMPACT_QUERY_ARG, None)
    body_props, body_required = _extract_openapi_body_schema(operation, components)
    for field_name, field_schema in body_props.items():
        if field_name not in properties:
            properties[field_name] = field_schema
    for field_name in body_required:
        if field_name not in required:
            required.append(field_name)
    _add_language_property(spec, properties)
    _add_project_property(properties)
    result: dict[str, Any] = {'type': 'object', 'properties': properties}
    if required:
        result['required'] = required
    return result


@lru_cache(maxsize=1)
def get_compiled_tool_schemas() -> dict[str, dict[str, Any]]:
    """Build and cache standalone JSON Schemas for all registered MCP tools."""
    openapi_doc = SchemaGenerator().get_schema(request=None, public=True) or {}
    return {spec.name: _build_schema_for_spec(spec, openapi_doc) for spec in MCP_TOOL_SPECS}


def credential_allows_tool(
    credential: Any,
    spec: McpToolSpec,
    *,
    scope: str | None = None,
) -> bool:
    """Return True when ``credential`` has scope/opt-in sufficient to see ``spec``.

    ``scope`` overrides the credential's own scope, for a connection whose
    projects carry different scopes.
    """
    if spec.requires_library_direct_edit:
        allowed = (
            credential.reaches_library_entry_editor()
            if spec.includes_moderator_direct_edit
            else credential.edits_library_directly()
        )
        if not allowed:
            return False
    if spec.requires_library_moderation_read and not credential.reads_library_moderation():
        return False
    if spec.requires_library_moderation_suggest:
        # The opt-in is the permission: no project scope applies (#2751).
        return credential.writes_moderation_suggestions()
    effective_scope = scope or credential.scope
    return SCOPE_RANK[effective_scope] >= SCOPE_RANK[spec.required_scope]


def _listing_scope(credential: Any) -> str:
    """The scope tools/list shows tools for: an MCP connection's broadest project scope.

    Each call is still checked against the scope of the project it selects.
    """
    if isinstance(credential, McpOAuthAccessToken):
        return highest_scope(item.scope for item in connected_projects(credential.grant))
    return credential.scope


def list_tools_for_credential(credential: Any) -> list[dict[str, Any]]:
    """Serialize all MCP tools permitted by ``credential`` for ``tools/list``."""
    schemas = get_compiled_tool_schemas()
    listing_scope = _listing_scope(credential)
    tools: list[dict[str, Any]] = []
    for spec in MCP_TOOL_SPECS:
        if not credential_allows_tool(credential, spec, scope=listing_scope):
            continue
        tools.append({
            'name': spec.name,
            'title': spec.title,
            'description': spec.description,
            'inputSchema': schemas[spec.name],
            'annotations': spec.annotations(),
        })
    return tools


def _collect_opt_in_operations(
    attribute_name: str,
) -> set[tuple[str, str]]:
    from rest_framework.schemas.generators import EndpointEnumerator as DrfEndpointEnumerator

    api_prefix = _public_api_prefix()
    operations: set[tuple[str, str]] = set()
    for path, method, callback in DrfEndpointEnumerator().get_api_endpoints():
        lower_method = method.lower()
        if lower_method not in HTTP_METHODS:
            continue
        if not path.startswith(api_prefix) or _is_legacy_alias(path, api_prefix):
            continue
        view_class = getattr(callback, 'cls', None)
        opted_in_actions = getattr(view_class, attribute_name, None)
        if not opted_in_actions:
            continue
        actions_map = getattr(callback, 'actions', None)
        action = actions_map.get(lower_method) if actions_map else lower_method
        if action in opted_in_actions:
            operations.add((path.replace('{pk}', '{id}'), lower_method))
    return operations


def collect_live_api_operations() -> tuple[
    set[tuple[str, str]],
    set[tuple[str, str]],
    set[tuple[str, str]],
    set[tuple[str, str]],
    set[tuple[str, str]],
]:
    """Return ``(ordinary, library_admin, library_editor, moderation_read, moderation_suggest)``.

    Used by automated CI parity tests to detect any added, renamed, or removed
    externally accessible API operation.
    """
    generator = SchemaGenerator()
    schema = generator.get_schema(request=None, public=True) or {}
    ordinary = {
        (path, method)
        for path, ops in schema.get('paths', {}).items()
        for method in ops
        if method in HTTP_METHODS
    }
    library_admin = _collect_opt_in_operations('api_token_library_admin_actions')
    library_editor = _collect_opt_in_operations('api_token_library_editor_actions')
    moderation_read = _collect_opt_in_operations('api_token_moderation_read_actions')
    moderation_suggest = _collect_opt_in_operations('api_token_moderation_suggest_actions')
    return ordinary, library_admin, library_editor, moderation_read, moderation_suggest
