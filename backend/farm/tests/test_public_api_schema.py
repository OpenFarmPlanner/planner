"""Tests for the published drf-spectacular reference (/api/schema/, /api/docs/)."""

import re
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from drf_spectacular.generators import SchemaGenerator
from rest_framework.test import APIClient, APITestCase

from farm.agent_api.schema_views import REDOC_DIST_VERSION, SWAGGER_UI_DIST_VERSION
from farm.models import API_TOKEN_PREFIX, Project, ProjectApiToken, ProjectMembership

User = get_user_model()

# The published surface, pinned on purpose: opting a view into the API-token
# allowlist also publishes it, so a change here must be a deliberate one.
EXPECTED_OPERATIONS = {
    ('/api/agent/context/', 'get'),
    ('/api/agent/openapi.json', 'get'),
    ('/api/agent/projects/', 'get'),
    ('/api/beds/', 'get'),
    ('/api/beds/{id}/', 'get'),
    ('/api/crop-companions/', 'get'),
    ('/api/crop-companions/{id}/', 'get'),
    ('/api/crop-imports/{draft_id}/', 'get'),
    ('/api/crop-imports/{draft_id}/apply/', 'post'),
    ('/api/crop-imports/preview/', 'post'),
    ('/api/crop-supplier-data/', 'get'),
    ('/api/crop-supplier-data/{id}/', 'get'),
    ('/api/crop-task-templates/', 'get'),
    ('/api/crop-task-templates/{id}/', 'get'),
    ('/api/crops/', 'get'),
    ('/api/crops/', 'post'),
    ('/api/crops/{id}/', 'get'),
    ('/api/crops/{id}/', 'put'),
    ('/api/crops/{id}/', 'patch'),
    ('/api/crops/{id}/', 'delete'),
    ('/api/crops/{id}/delete-preview/', 'get'),
    ('/api/crops/{id}/history/', 'get'),
    ('/api/crops/{id}/plant-health/mappings/', 'post'),
    ('/api/crops/{id}/publish-public/', 'post'),
    ('/api/crops/{id}/undelete/', 'post'),
    ('/api/crops/duplicate-check/', 'get'),
    ('/api/crops/seed-rate-constraints/', 'get'),
    ('/api/fields/', 'get'),
    ('/api/fields/{id}/', 'get'),
    ('/api/locations/', 'get'),
    ('/api/locations/{id}/', 'get'),
    ('/api/planting-plan-imports/apply/', 'post'),
    ('/api/planting-plan-imports/preview/', 'post'),
    ('/api/planting-plans/', 'get'),
    ('/api/planting-plans/{id}/', 'get'),
    ('/api/planting-plans/{id}/', 'patch'),
    ('/api/planting-plans/bed-suggestions/', 'get'),
    ('/api/planting-plans/rotation-check/', 'get'),
    ('/api/planting-plans/timing-window-check/', 'get'),
    ('/api/plant-families/', 'get'),
    ('/api/plant-families/{id}/', 'get'),
    ('/api/project-settings/', 'get'),
    ('/api/public-crops/', 'get'),
    ('/api/public-crops/my-contributions/', 'get'),
    ('/api/public-crops/my-contributions/{id}/', 'get'),
    ('/api/public-crops/project-contributions/', 'get'),
    ('/api/public-crops/project-contributions/{id}/', 'get'),
    ('/api/public-crops/{id}/', 'get'),
    ('/api/public-crops/{id}/', 'put'),
    ('/api/public-crops/{id}/', 'patch'),
    ('/api/public-crops/{id}/import-preview/', 'get'),
    ('/api/public-crops/{id}/import/', 'post'),
    ('/api/seasons/', 'get'),
    ('/api/seasons/{id}/', 'get'),
    ('/api/seed-packages/', 'get'),
    ('/api/seed-packages/{id}/', 'get'),
    ('/api/suppliers/', 'get'),
    ('/api/suppliers/{id}/', 'get'),
    ('/api/tasks/', 'get'),
    ('/api/tasks/{id}/', 'get'),
}

HTTP_METHODS = {'get', 'post', 'put', 'patch', 'delete'}


def _header_names(operation: dict) -> set[str]:
    return {
        parameter['name']
        for parameter in operation.get('parameters', [])
        if parameter['in'] == 'header'
    }


class SchemaGenerationTests(APITestCase):
    """The schema must build cleanly — this is the CI gate for warnings."""

    def test_schema_generates_without_warnings_and_validates(self):
        with TemporaryDirectory() as directory:
            output = StringIO()
            call_command(
                'spectacular',
                '--fail-on-warn',
                '--validate',
                '--file',
                str(Path(directory) / 'schema.yaml'),
                stdout=output,
                stderr=output,
            )


class PublishedSurfaceTests(APITestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.schema = SchemaGenerator().get_schema(request=None, public=True)

    def _operations(self) -> set[tuple[str, str]]:
        return {
            (path, method)
            for path, operations in self.schema['paths'].items()
            for method in operations
            if method in HTTP_METHODS
        }

    def test_publishes_exactly_the_token_allowlist(self):
        self.assertEqual(self._operations(), EXPECTED_OPERATIONS)

    def test_audit_user_component_describes_the_token_view_without_email(self):
        """Token and MCP responses never carry a member's address (#2746)."""
        audit_user = self.schema['components']['schemas']['AuditUser']
        self.assertEqual(
            set(audit_user['properties']), {'id', 'display_name', 'display_label'},
        )

    def test_legacy_prefix_and_aliases_are_not_published(self):
        for path in self.schema['paths']:
            self.assertFalse(path.startswith('/openfarmplanner/'), path)
            self.assertNotIn('/cultures/', path)
            self.assertNotIn('culture-', path)

    def test_bearer_token_is_the_only_security_scheme(self):
        schemes = self.schema['components']['securitySchemes']

        self.assertEqual(set(schemes), {'ApiToken'})
        self.assertEqual(schemes['ApiToken']['type'], 'http')
        self.assertEqual(schemes['ApiToken']['scheme'], 'bearer')

    def test_project_header_is_documented_on_project_scoped_operations(self):
        paths = self.schema['paths']

        self.assertIn('X-Project-Id', _header_names(paths['/api/crops/']['get']))
        self.assertIn(
            'X-Project-Id',
            _header_names(paths['/api/crops/{id}/plant-health/mappings/']['post']),
        )
        self.assertIn('X-Project-Id', _header_names(paths['/api/crop-imports/preview/']['post']))
        self.assertNotIn('X-Project-Id', _header_names(paths['/api/agent/context/']['get']))
        self.assertNotIn('X-Project-Id', _header_names(paths['/api/agent/projects/']['get']))
        self.assertIn('X-Project-Id', _header_names(paths['/api/project-settings/']['get']))

    def test_season_header_is_documented_where_it_is_read(self):
        paths = self.schema['paths']

        self.assertIn('X-Season-Id', _header_names(paths['/api/planting-plans/']['get']))
        self.assertNotIn('X-Season-Id', _header_names(paths['/api/crops/']['get']))

    def test_planting_plan_area_filters_are_documented(self):
        parameters = self.schema['paths']['/api/planting-plans/']['get']['parameters']
        filters = {
            parameter['name']: parameter['schema']['type']
            for parameter in parameters
            if parameter['in'] == 'query'
        }

        for name in ('bed', 'field', 'location', 'individual_location'):
            self.assertEqual(filters[name], 'integer', name)

    def test_library_search_filters_are_documented(self):
        parameters = self.schema['paths']['/api/public-crops/']['get']['parameters']
        names = {parameter['name'] for parameter in parameters if parameter['in'] == 'query'}

        self.assertTrue({'q', 'name', 'variety', 'crop_species', 'page', 'page_size'} <= names)
        self.assertNotIn('search', names)

    def test_library_import_documents_its_body_and_conflict(self):
        operation = self.schema['paths']['/api/public-crops/{id}/import/']['post']
        body = operation['requestBody']['content']['application/json']['schema']
        request = self.schema['components']['schemas'][body['$ref'].rsplit('/', 1)[-1]]

        self.assertTrue(
            {'mode', 'expected_project_id', 'link_to_library', 'base_version'}
            <= set(request['properties'])
        )
        self.assertTrue({'200', '201', '409', '429'} <= set(operation['responses']))

    def test_planting_plan_update_documents_only_the_token_fields(self):
        operation = self.schema['paths']['/api/planting-plans/{id}/']['patch']
        body = operation['requestBody']['content']['application/json']['schema']
        request = self.schema['components']['schemas'][body['$ref'].rsplit('/', 1)[-1]]

        self.assertEqual(set(request['properties']), {
            'expected_updated_at', 'bed', 'planting_date', 'planned_harvest_start_date',
            'planned_harvest_end_date', 'cultivation_type', 'growing_method', 'area_usage_sqm',
            'notes',
        })
        self.assertEqual(request['required'], ['expected_updated_at'])
        self.assertIn('X-Season-Id', _header_names(operation))
        self.assertTrue({'200', '400', '404', '409'} <= set(operation['responses']))

    def test_inherited_crop_fields_are_marked_as_raw_values(self):
        crop = self.schema['components']['schemas']['Crop']['properties']

        self.assertIn('effective_values', crop['row_spacing_cm']['description'])
        self.assertIn('not overridable', crop['crop_family']['description'])
        self.assertNotIn('effective_values', crop['name'].get('description', ''))

    def test_light_requirement_responses_are_array_only(self):
        schemas = self.schema['components']['schemas']
        response = schemas['Crop']['properties']['light_requirement']
        request = schemas['CropRequest']['properties']['light_requirement']

        def enum_of(items: dict) -> list[str]:
            if '$ref' in items:
                items = schemas[items['$ref'].rsplit('/', 1)[-1]]
            return items['enum']

        values = ['full_sun', 'partial_shade', 'shade']
        self.assertEqual(response['type'], 'array')
        self.assertTrue(response['uniqueItems'])
        self.assertEqual(enum_of(response['items']), values)
        self.assertNotIn('oneOf', response)
        # Writes document the array first and the deprecated legacy scalar.
        array_request, legacy_request = request['oneOf']
        self.assertEqual(array_request['type'], 'array')
        self.assertTrue(array_request['uniqueItems'])
        self.assertEqual(enum_of(array_request['items']), values)
        self.assertEqual(legacy_request['type'], 'string')
        self.assertTrue(legacy_request['deprecated'])
        public = schemas['PublicCrop']['properties']['light_requirement']
        self.assertEqual(public['type'], 'array')
        self.assertEqual(enum_of(public['items']), values)

    def test_description_embeds_the_api_guide(self):
        description = self.schema['info']['description']

        self.assertIn('## Authentication and token lifecycle', description)
        self.assertFalse(description.startswith('# '))


class PublicDocsAccessTests(APITestCase):
    """The reference is readable anonymously and with a token alike."""

    def setUp(self):
        self.client = APIClient()

    def test_schema_and_ui_are_public(self):
        for url in ('/api/schema/', '/api/schema/?format=json', '/api/docs/', '/api/docs/swagger/'):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, url)

    def test_schema_is_reachable_when_a_token_is_sent(self):
        user = User.objects.create_user(username='schema', email='schema@example.com', password='x')
        project = Project.objects.create(name='Schema')
        ProjectMembership.objects.create(
            user=user, project=project, role=ProjectMembership.ROLE_ADMIN,
        )
        _, raw_token = ProjectApiToken.create_token(user=user, project=project, name='t')

        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        self.assertEqual(self.client.get('/api/schema/').status_code, 200)

        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {API_TOKEN_PREFIX}not-issued')
        self.assertEqual(self.client.get('/api/schema/').status_code, 200)

    def test_swagger_try_it_out_uses_bearer_only(self):
        body = self.client.get('/api/docs/swagger/').content.decode()

        self.assertIn('request.credentials = "omit"', body)
        self.assertIn('persistAuthorization: false', body)
        self.assertNotIn('X-CSRFToken', body)
        self.assertNotIn('csrfmiddlewaretoken', body)
        self.assertNotIn('localStorage', body)

    def test_cdn_assets_carry_subresource_integrity(self):
        for url in ('/api/docs/', '/api/docs/swagger/'):
            body = self.client.get(url).content.decode()
            external_tags = re.findall(r'<(?:script|link)[^>]+(?:src|href)="https://[^>]*>', body)

            self.assertTrue(external_tags, url)
            for tag in external_tags:
                self.assertRegex(tag, r'integrity="sha384-[A-Za-z0-9+/=]{64}"', tag)
                self.assertIn('crossorigin="anonymous"', tag)
            self.assertNotIn('fonts.googleapis.com', body)

    def test_pinned_cdn_versions_match_the_integrity_hashes(self):
        spectacular = settings.SPECTACULAR_SETTINGS

        self.assertTrue(spectacular['SWAGGER_UI_DIST'].endswith(f'@{SWAGGER_UI_DIST_VERSION}'))
        self.assertTrue(spectacular['REDOC_DIST'].endswith(f'@{REDOC_DIST_VERSION}'))

    def test_api_guide_file_exists(self):
        self.assertTrue(Path(settings.API_GUIDE_PATH).is_file())
