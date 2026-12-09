"""Tests for the generated OpenAPI document of the agent API surface."""

from django.contrib.auth import get_user_model
from rest_framework.test import APIClient, APITestCase

from farm.agent_api.openapi import build_openapi_document
from farm.models import Project, ProjectApiToken, ProjectMembership
from farm.services.crop_import.field_specs import (
    CROP_FIELD_SPECS_BY_NAME,
    SEED_RATE_UNIT_VALUES,
)

User = get_user_model()


class OpenApiDocumentTests(APITestCase):
    """The document must describe units, bounds, and enums without guesswork."""

    def setUp(self):
        self.document = build_openapi_document()
        self.crop_schema = self.document['components']['schemas']['CropImportItem']
        self.crop_write_schema = self.document['components']['schemas']['CropWriteItem']

    def test_document_declares_bearer_security(self):
        scheme = self.document['components']['securitySchemes']['bearerAuth']

        self.assertEqual(scheme['type'], 'http')
        self.assertEqual(scheme['scheme'], 'bearer')
        self.assertEqual(self.document['security'], [{'bearerAuth': []}])

    def test_import_paths_are_documented(self):
        for path in (
            '/agent/context/',
            '/crop-imports/preview/',
            '/crop-imports/{draft_id}/',
            '/crop-imports/{draft_id}/apply/',
            '/crops/',
            '/crops/{id}/',
            '/crops/{id}/undelete/',
        ):
            self.assertIn(path, self.document['paths'])

    def test_agent_context_schema_is_documented(self):
        schema = self.document['components']['schemas']['AgentContext']
        operation = self.document['paths']['/agent/context/']['get']

        self.assertEqual(
            set(schema['required']),
            {'project_id', 'project_name', 'token_scope'},
        )
        self.assertEqual(
            set(schema['properties']['token_scope']['enum']),
            {'read', 'write', 'delete'},
        )
        self.assertIn('project context', operation['summary'])

    def test_only_crop_soft_delete_is_documented_as_delete(self):
        delete_paths = [
            path
            for path, path_item in self.document['paths'].items()
            if 'delete' in path_item
        ]
        self.assertEqual(delete_paths, ['/crops/{id}/'])
        self.assertIn(
            'scope `delete`',
            self.document['paths']['/crops/{id}/']['delete']['description'],
        )

    def test_crop_undelete_requires_delete_scope(self):
        operation = self.document['paths']['/crops/{id}/undelete/']['post']
        self.assertIn('scope `delete`', operation['description'])

    def test_only_the_name_field_is_required(self):
        self.assertEqual(self.crop_schema['required'], ['name'])

    def test_length_fields_keep_their_unit_in_the_name(self):
        for field_name in ('row_spacing_m', 'distance_within_row_m', 'sowing_depth_m'):
            schema = self.crop_schema['properties'][field_name]
            self.assertEqual(schema['x-unit'], 'm')
            self.assertIn('metres', schema['description'])

    def test_length_fields_document_their_accepted_input_spellings(self):
        accepted = self.crop_schema['properties']['row_spacing_m']['x-accepted-input-keys']

        self.assertIn('row_spacing_cm', accepted)
        self.assertIn('row_spacing_mm', accepted)

    def test_hard_bounds_are_exposed_as_json_schema_limits(self):
        schema = self.crop_schema['properties']['row_spacing_m']
        spec = CROP_FIELD_SPECS_BY_NAME['row_spacing_m']

        self.assertEqual(schema['exclusiveMinimum'], spec.hard_min)
        self.assertEqual(schema['maximum'], spec.hard_max)

    def test_plausible_bounds_are_exposed_separately_from_hard_bounds(self):
        schema = self.crop_schema['properties']['row_spacing_m']

        self.assertEqual(schema['x-plausible-minimum'], 0.05)
        self.assertEqual(schema['x-plausible-maximum'], 1.5)
        self.assertLess(schema['x-plausible-maximum'], schema['maximum'])

    def test_seed_rate_units_list_only_the_canonical_project_vocabulary(self):
        schema = self.crop_schema['properties']['seed_rate_direct_unit']
        self.assertEqual(set(schema['enum']), set(SEED_RATE_UNIT_VALUES))

    def test_crop_write_schema_prefers_seed_requirements_object(self):
        schema = self.crop_write_schema['properties']['seed_requirements']

        self.assertIn('Total seed demand is calculated later', schema['description'])
        self.assertEqual(
            set(schema['properties']),
            {'direct_sowing', 'pre_cultivation'},
        )
        entry = schema['properties']['pre_cultivation']
        self.assertEqual(entry['required'], ['value', 'unit'])
        self.assertEqual(
            set(entry['properties']['unit']['enum']),
            set(SEED_RATE_UNIT_VALUES),
        )
        self.assertEqual(
            entry['x-unit-value-constraints']['seeds_per_plant'],
            {'value_type': 'integer', 'step': 1, 'minimum': 1},
        )
        self.assertEqual(entry['x-unit-value-constraints']['g_per_m2']['value_type'], 'number')

    def test_crop_write_schema_names_both_supplier_offer_fields(self):
        properties = self.crop_write_schema['properties']
        self.assertEqual(properties['supplier_data_input']['type'], 'array')
        self.assertEqual(properties['supplier_data']['type'], 'array')
        self.assertIn('Alias of supplier_data_input', properties['supplier_data']['description'])

    def test_flat_seed_rate_value_fields_document_unit_value_constraints(self):
        schema = self.crop_schema['properties']['seed_rate_pre_cultivation_value']

        self.assertEqual(
            schema['x-unit-value-constraints']['seeds_per_plant']['value_type'],
            'integer',
        )

    def test_crop_create_documents_seed_requirements_example(self):
        request_body = self.document['paths']['/crops/']['post']['requestBody']
        examples = request_body['content']['application/json']['examples']

        tomato = examples['preCultivatedTomato']['value']
        self.assertEqual(
            tomato['seed_requirements']['pre_cultivation'],
            {'value': 2, 'unit': 'seeds_per_plant'},
        )

    def test_crop_create_documents_general_crop_identity(self):
        variety_schema = self.crop_write_schema['properties']['variety']
        request_body = self.document['paths']['/crops/']['post']['requestBody']
        examples = request_body['content']['application/json']['examples']

        self.assertEqual(variety_schema['type'], ['string', 'null'])
        self.assertEqual(examples['generalCrop']['value']['variety'], '')

    def test_coupled_fields_declare_their_companion(self):
        properties = self.crop_schema['properties']

        value_field = properties['seed_rate_direct_value']
        unit_field = properties['seed_rate_direct_unit']
        self.assertEqual(value_field['x-requires'], 'seed_rate_direct_unit')
        self.assertEqual(unit_field['x-requires'], 'seed_rate_direct_value')

    def test_enum_fields_list_their_allowed_values(self):
        properties = self.crop_schema['properties']

        self.assertEqual(set(properties['nutrient_demand']['enum']), {'low', 'medium', 'high'})
        self.assertEqual(
            set(properties['cultivation_types']['items']['enum']),
            {'pre_cultivation', 'direct_sowing'},
        )

    def test_every_field_carries_a_description_and_an_example(self):
        for field_name, schema in self.crop_schema['properties'].items():
            self.assertTrue(schema['description'], f'{field_name} has no description')
            self.assertTrue(schema['examples'], f'{field_name} has no example')

    def test_schema_bounds_match_the_enforced_specs(self):
        # Guards the reason the document is generated rather than hand-written:
        # a bound may not be documented differently from how it is enforced.
        for spec in CROP_FIELD_SPECS_BY_NAME.values():
            schema = self.crop_schema['properties'][spec.name]
            if spec.hard_max is not None:
                self.assertEqual(schema['maximum'], spec.hard_max)
            if spec.hard_min is not None and not spec.exclusive_min:
                self.assertEqual(schema['minimum'], spec.hard_min)


class OpenApiEndpointTests(APITestCase):
    """The document is served to token and session clients alike."""

    def setUp(self):
        self.user = User.objects.create_user(
            username='schema-reader', email='schema@example.com', password='pw', is_active=True
        )
        self.project = Project.objects.create(name='Schema Farm', slug='schema-farm')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='member')

    def test_read_token_can_fetch_the_schema(self):
        _, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Reader', scope=ProjectApiToken.SCOPE_READ
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')

        response = client.get('/api/agent/openapi.json')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['openapi'], '3.1.0')

    def test_server_url_points_at_the_api_root(self):
        client = APIClient()
        client.force_authenticate(user=self.user)

        response = client.get('/api/agent/openapi.json')

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data['servers'][0]['url'].endswith('/api'))

    def test_document_contains_no_secret_material(self):
        client = APIClient()
        client.force_authenticate(user=self.user)

        response = client.get('/api/agent/openapi.json')

        self.assertNotIn('ofp_pat_', str(response.data).replace('`ofp_pat_`', ''))
