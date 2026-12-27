"""CI drift contract tests pinning 100% API-to-MCP coverage parity (#952).

This test fails whenever an externally accessible API operation (ordinary
``api_token_actions``, superuser ``api_token_library_admin_actions`` or the
direct-edit entry editor ``api_token_library_editor_actions``) is added,
renamed, or removed without updating ``farm.mcp.registry``.
"""

from __future__ import annotations

from typing import Any

from rest_framework.test import APITestCase

from farm.mcp.registry import (
    MCP_ADDITIVE_WRITE_TOOLS,
    MCP_EXCLUDED_OPERATIONS,
    MCP_INVENTORY_VERSION,
    MCP_TOOL_SPECS,
    collect_live_api_operations,
    get_compiled_tool_schemas,
)
from farm.models import ProjectApiToken


def _contains_unresolved_ref(node: Any) -> bool:
    if isinstance(node, dict):
        if '$ref' in node:
            return True
        return any(_contains_unresolved_ref(value) for value in node.values())
    if isinstance(node, list):
        return any(_contains_unresolved_ref(item) for item in node)
    return False


class McpApiParityContractTests(APITestCase):
    """Ensure every allowlisted API operation has a typed MCP tool or explicit exclusion."""

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        (
            cls.live_ordinary,
            cls.live_library_admin,
            cls.live_library_editor,
            cls.live_moderation_read,
            cls.live_moderation_suggest,
        ) = collect_live_api_operations()
        cls.compiled_schemas = get_compiled_tool_schemas()

    def test_inventory_version_is_non_empty(self) -> None:
        self.assertTrue(MCP_INVENTORY_VERSION.strip())

    def test_ordinary_public_api_operations_have_exact_mcp_parity(self) -> None:
        ordinary_specs = [
            spec
            for spec in MCP_TOOL_SPECS
            if not spec.requires_library_direct_edit
            and not spec.requires_library_moderation_read
            and not spec.requires_library_moderation_suggest
        ]
        mapped_ops = {spec.operation_key for spec in ordinary_specs}
        excluded_ops = set(MCP_EXCLUDED_OPERATIONS)

        self.assertEqual(
            mapped_ops & excluded_ops,
            set(),
            'An operation cannot be both mapped and excluded.',
        )
        self.assertEqual(
            mapped_ops | excluded_ops,
            self.live_ordinary,
            'Ordinary public/agent API surface drifted from farm.mcp.registry.',
        )

    def test_library_admin_operations_have_exact_mcp_parity(self) -> None:
        admin_specs = [
            spec for spec in MCP_TOOL_SPECS
            if spec.requires_library_direct_edit and not spec.includes_moderator_direct_edit
        ]
        mapped_admin_ops = {spec.operation_key for spec in admin_specs}

        self.assertEqual(
            mapped_admin_ops,
            self.live_library_admin,
            'Superuser library_direct_edit API surface drifted from farm.mcp.registry.',
        )

    def test_library_editor_operations_have_exact_mcp_parity(self) -> None:
        """Entry history, species correction (#2761) and crop species change drafts (#2762)
        for moderators' direct-edit tokens."""
        editor_specs = [spec for spec in MCP_TOOL_SPECS if spec.includes_moderator_direct_edit]
        self.assertEqual(
            {spec.operation_key for spec in editor_specs},
            self.live_library_editor,
            'Moderator library_direct_edit API surface drifted from farm.mcp.registry.',
        )
        self.assertEqual(
            sorted(spec.name for spec in editor_specs),
            [
                'create_crop_species_change',
                'get_crop_species_change',
                'list_crop_species_changes',
                'list_public_crop_versions',
                'map_crop_species_change_entries',
                'preview_crop_species_change',
                'relink_public_crop_species',
                'update_crop_species_change',
            ],
        )
        for spec in editor_specs:
            self.assertTrue(spec.requires_library_direct_edit, spec.name)

    def test_moderation_read_operations_have_exact_mcp_parity(self) -> None:
        moderation_specs = [
            spec for spec in MCP_TOOL_SPECS if spec.requires_library_moderation_read
        ]
        mapped_moderation_ops = {spec.operation_key for spec in moderation_specs}

        self.assertEqual(
            mapped_moderation_ops,
            self.live_moderation_read,
            'Moderator library_moderation_read API surface drifted from farm.mcp.registry.',
        )
        for spec in moderation_specs:
            self.assertEqual(spec.method, 'get', f'{spec.name} must be read-only GET.')
            self.assertTrue(spec.read_only, f'{spec.name} must declare read_only=True.')
            self.assertEqual(
                spec.required_scope,
                ProjectApiToken.SCOPE_READ,
                f'{spec.name} must require only read scope.',
            )

    def test_moderation_suggest_operations_have_exact_mcp_parity(self) -> None:
        """The one suggestion write is mapped, needs its opt-in and decides nothing (#2751)."""
        suggest_specs = [
            spec for spec in MCP_TOOL_SPECS if spec.requires_library_moderation_suggest
        ]
        self.assertEqual(
            {spec.operation_key for spec in suggest_specs},
            self.live_moderation_suggest,
            'Moderator library_moderation_suggest API surface drifted from farm.mcp.registry.',
        )
        self.assertEqual([spec.name for spec in suggest_specs], ['suggest_moderation_decision'])
        for spec in suggest_specs:
            self.assertEqual(spec.method, 'put')
            self.assertTrue(spec.path.endswith('/suggestion/'))
            self.assertFalse(spec.project_scoped)

    def test_no_tool_approves_rejects_or_merges_proposals(self) -> None:
        """Decisions stay in the app (#2503, #2750, #2751)."""
        for spec in MCP_TOOL_SPECS:
            with self.subTest(tool=spec.name):
                for verb in ('approve', 'reject', 'merge', 'reopen', 'undo-reject', 'undo-approve'):
                    self.assertNotIn(f'/{verb}', spec.path)

    def test_no_tool_commits_reverts_or_cancels_a_crop_species_change(self) -> None:
        """A crop species change is committed, reverted or cancelled in the app only (#2762)."""
        for spec in MCP_TOOL_SPECS:
            with self.subTest(tool=spec.name):
                if '/species-changes/' not in spec.path:
                    continue
                for verb in ('commit', 'revert', 'cancel'):
                    self.assertNotIn(f'/{verb}', spec.path)
        for operation in self.live_library_editor | self.live_ordinary | self.live_library_admin:
            with self.subTest(operation=operation):
                path = operation[0]
                if '/species-changes/' in path:
                    self.assertFalse(path.endswith(('/commit/', '/revert/', '/cancel/')), path)

    def test_tool_names_and_operation_keys_are_unique(self) -> None:
        names = [spec.name for spec in MCP_TOOL_SPECS]
        op_keys = [spec.operation_key for spec in MCP_TOOL_SPECS]
        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(len(op_keys), len(set(op_keys)))

    def test_excluded_operations_carry_documented_reasons(self) -> None:
        for op_key, reason in MCP_EXCLUDED_OPERATIONS.items():
            self.assertTrue(reason.strip(), f'Missing exclusion reason for {op_key}')

    def test_every_tool_has_valid_standalone_json_schema_and_annotations(self) -> None:
        for spec in MCP_TOOL_SPECS:
            with self.subTest(tool=spec.name):
                self.assertIn(spec.required_scope, ProjectApiToken.SCOPE_VALUES)
                self.assertTrue(spec.title.strip())
                self.assertTrue(spec.description.strip())

                schema = self.compiled_schemas[spec.name]
                self.assertEqual(schema.get('type'), 'object')
                self.assertIsInstance(schema.get('properties'), dict)
                self.assertFalse(
                    _contains_unresolved_ref(schema),
                    f'Tool {spec.name} schema contains unresolved $ref',
                )
                for path_param in spec.path_params:
                    self.assertIn(path_param, schema['properties'])
                self.assertNotIn('X-Project-Id', schema['properties'])

                annotations = spec.annotations()
                for key in ('readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'):
                    self.assertIsInstance(annotations[key], bool)
                if spec.method == 'delete':
                    self.assertTrue(annotations['destructiveHint'])
                    self.assertEqual(spec.required_scope, ProjectApiToken.SCOPE_DELETE)
                if spec.method == 'get':
                    self.assertTrue(annotations['readOnlyHint'])

    def test_every_write_tool_follows_the_destructive_hint_rule(self) -> None:
        """A write tool is destructive unless it is a purely additive POST (#2748)."""
        tool_names = {spec.name for spec in MCP_TOOL_SPECS}
        self.assertLessEqual(MCP_ADDITIVE_WRITE_TOOLS, tool_names)
        for spec in MCP_TOOL_SPECS:
            with self.subTest(tool=spec.name):
                annotations = spec.annotations()
                if spec.read_only:
                    self.assertFalse(annotations['destructiveHint'])
                    self.assertNotIn(spec.name, MCP_ADDITIVE_WRITE_TOOLS)
                    continue
                additive = spec.name in MCP_ADDITIVE_WRITE_TOOLS
                self.assertIs(annotations['destructiveHint'], not additive)
                if additive:
                    self.assertEqual(spec.method, 'post')

    def test_modifying_write_tools_are_marked_destructive(self) -> None:
        specs = {spec.name: spec for spec in MCP_TOOL_SPECS}
        for name in (
            'replace_crop',
            'update_crop',
            'delete_crop',
            'undelete_crop',
            'apply_crop_import',
            'update_planting_plan',
            'sync_crop_with_public_library',
            'relink_public_crop_species',
        ):
            with self.subTest(tool=name):
                self.assertTrue(specs[name].annotations()['destructiveHint'])

    def test_forbidden_session_and_credential_endpoints_are_never_registered(self) -> None:
        forbidden_prefixes = (
            '/api/auth/',
            '/api/api-tokens/',
            '/api/projects/',
            '/api/projects-switch/',
            '/api/history/',
            '/api/mcp/',
            '/admin/',
            '/agent-login/',
        )
        for spec in MCP_TOOL_SPECS:
            for prefix in forbidden_prefixes:
                self.assertFalse(
                    spec.path.startswith(prefix),
                    f'Forbidden internal endpoint registered as MCP tool: {spec.path}',
                )
