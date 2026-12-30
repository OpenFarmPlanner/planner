import time
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.core.mail.backends.locmem import EmailBackend
from django.test import override_settings
from django.utils.crypto import salted_hmac
from rest_framework.exceptions import ErrorDetail
from rest_framework.request import ForcedAuthentication
from rest_framework.test import APIClient, APITestCase

from accounts.models import AccountEmailChangeRequest
from accounts.operator_alerts import (
    COOLDOWN,
    I18N_NAMESPACES,
    Incident,
    report_rejected_save,
    reported_by_api,
)
from farm.common.save_diagnostics import LOCALIZED_MESSAGES
from farm.common.validation_codes import unexplained_rejection
from farm.models import (
    Crop,
    CropSupplierData,
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Supplier,
)


class CapturedTransport(EmailBackend):
    """Exercise the delivery-capable branch while retaining every message in memory."""


URL = '/openfarmplanner/api/client-errors/application/'
CAPTURE = 'accounts.tests.test_operator_alerts.CapturedTransport'
RECIPIENT = 'incident@example.test'
REPORT = {
    'category': 'unknown_message',
    'operation': 'crop_save',
    'field': 'rotation_break_years',
    'code': 'invalid_integer',
    'status': 400,
    'locale': 'de',
}
ROUTE_REPORT = {
    **REPORT,
    'operation': 'app_runtime',
    'category': 'route_render',
    'field': 'unknown',
    'code': 'unknown',
    'status': 0,
}
MISSING_TRANSLATION_REPORT = {
    **ROUTE_REPORT,
    'category': 'missing_translation',
    'locale': 'en',
    'namespace': 'crops',
    'translation_key': 'library.publishWizard.comparison.fields.light_requirement',
}


@override_settings(
    OPERATOR_ALERT_EMAILS=[RECIPIENT],
    REGISTRATION_ALERT_SEND_ASYNC=False,
    EMAIL_BACKEND=CAPTURE,
    DEPLOYMENT_ENVIRONMENT='test',
)
class OperatorAlertsTest(APITestCase):
    def setUp(self):
        cache.clear()
        self.user = get_user_model().objects.create_user(
            username='synthetic', email='grower@example.test', password='synthetic'
        )
        self.client.force_authenticate(self.user)

    def report(self, **changes):
        return self.client.post(URL, {**REPORT, **changes}, format='json')

    def test_safe_first_event_and_cross_client_counts_after_cooldown(self):
        self.assertEqual(self.report().status_code, 204)
        other = APIClient()
        other.force_authenticate(get_user_model().objects.create_user(username='second'))
        self.assertEqual(
            other.post(
                URL, {**REPORT, 'locale': 'en'}, format='json', REMOTE_ADDR='192.0.2.3'
            ).status_code,
            204,
        )
        self.report()
        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.to, [RECIPIENT])
        self.assertEqual(message.subject, '[OpenFarmPlanner] Application incident')
        for allowed in (
            'Occurrences: 1',
            'Timestamp (UTC):',
            'Environment: test',
            'HTTP status: 400',
            'invalid_integer',
            'rotation_break_years',
            'Triage:',
            'UI locale: de',
        ):
            self.assertIn(allowed, message.body)
        self.assertNotIn(self.user.email, message.body)
        self.assertNotIn('192.0.2', message.body)
        with (
            patch('time.time', return_value=time.time() + COOLDOWN + 1),
            self.settings(APP_VERSION='2.0.1'),
        ):
            self.assertEqual(len(mail.outbox), 1)
            self.report()
        self.assertEqual(len(mail.outbox), 2)
        self.assertIn('Occurrences: 3', mail.outbox[1].body)
        self.assertIn('API release: 2.0.1', mail.outbox[1].body)

    def test_rejects_bad_schema_and_oversize_without_mail(self):
        for changes in [
            {'field': 'customer-note'},
            {'code': ['private']},
            {'category': 'mail_delivery'},
            {'operation': 'project_invitation'},
            {'status': True},
            {'locale': 'email@example.test'},
            {'release': 'injected'},
            {'status': 503},
        ]:
            self.assertEqual(self.report(**changes).status_code, 400)
        self.assertEqual(
            self.client.generic(
                'POST', URL, b' ' * 769, content_type='application/json'
            ).status_code,
            413,
        )
        self.assertEqual(
            self.client.generic('POST', URL, b'{', content_type='application/json').status_code, 400
        )
        self.assertEqual(
            self.client.post(
                URL, REPORT, format='json', HTTP_SEC_FETCH_SITE='cross-site'
            ).status_code,
            415,
        )
        self.assertFalse(mail.outbox)

    def test_session_csrf_and_public_runtime_scope(self):
        client = APIClient(enforce_csrf_checks=True)
        self.assertEqual(client.post(URL, REPORT, format='json').status_code, 403)
        self.assertEqual(client.post(URL, ROUTE_REPORT, format='json').status_code, 204)
        client.force_login(self.user)
        self.assertEqual(client.post(URL, REPORT, format='json').status_code, 403)
        self.assertEqual(len(mail.outbox), 1)

    @override_settings(APP_VERSION='1.10.0')
    def test_only_the_sampled_route_area_and_release_comparison_reach_mail(self) -> None:
        self.assertEqual(
            self.report(**ROUTE_REPORT, area='library', client_release='1.9.9').status_code, 204
        )
        self.assertIn('Sampled route area: library', mail.outbox[0].body)
        self.assertIn('Sampled frontend release vs API: older', mail.outbox[0].body)
        self.assertNotIn('1.9.9', mail.outbox[0].body)
        self.assertEqual(
            self.report(**ROUTE_REPORT, area='planting_plans', client_release='1.10.0').status_code,
            204,
        )
        self.assertEqual(self.report(**ROUTE_REPORT).status_code, 204)
        self.assertEqual(len(mail.outbox), 1)
        with patch('time.time', return_value=time.time() + COOLDOWN + 1):
            self.report(**ROUTE_REPORT, area='calendar', client_release='1.10.1')
        self.assertEqual(len(mail.outbox), 2)
        self.assertIn('Occurrences: 3', mail.outbox[1].body)
        self.assertIn('Sampled route area: calendar', mail.outbox[1].body)
        self.assertIn('Sampled frontend release vs API: newer', mail.outbox[1].body)
        self.assertNotIn('planting_plans', mail.outbox[1].body)

    def test_route_metadata_is_optional_and_limited_to_route_failures(self) -> None:
        self.assertEqual(self.report(**ROUTE_REPORT).status_code, 204)
        self.assertIn('Sampled route area: unknown', mail.outbox[0].body)
        self.assertIn('Sampled frontend release vs API: unknown', mail.outbox[0].body)
        cache.clear()
        same = self.report(**ROUTE_REPORT, area='unknown', client_release=settings.APP_VERSION)
        self.assertEqual(same.status_code, 204)
        self.assertIn('Sampled frontend release vs API: same', mail.outbox[1].body)
        for changes in (
            {'area': '/app/secret/42'},
            {'area': ['library']},
            {'area': 'unregistered'},
            {'client_release': '1.2.3\nprivate'},
            {'client_release': '1.2.3-private'},
            {'client_release': '1.234567890.0'},
            {'client_release': 3},
            {'client_build': 'same'},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.report(**ROUTE_REPORT, **changes).status_code, 400)
        self.assertEqual(self.report(area='library').status_code, 400)
        chunk = {**ROUTE_REPORT, 'category': 'chunk_recovery', 'client_release': '1.0.0'}
        self.assertEqual(self.report(**chunk).status_code, 400)
        self.assertEqual(len(mail.outbox), 2)

    def test_route_failure_samples_only_an_allowlisted_error_class(self) -> None:
        response = self.report(**ROUTE_REPORT, error_class='NotFoundError')
        self.assertEqual(response.status_code, 204)
        self.assertIn('Sampled error class: NotFoundError', mail.outbox[0].body)
        # Not part of the grouping key: another class stays within the same cooldown.
        self.assertEqual(self.report(**ROUTE_REPORT, error_class='TypeError').status_code, 204)
        self.assertEqual(len(mail.outbox), 1)
        cache.clear()
        self.assertEqual(self.report(**ROUTE_REPORT, error_class='Error').status_code, 204)
        self.assertIn('Sampled error class: Error', mail.outbox[1].body)
        cache.clear()
        # Old clients send no class.
        self.assertEqual(self.report(**ROUTE_REPORT).status_code, 204)
        self.assertIn('Sampled error class: unknown', mail.outbox[2].body)
        for value in ('private text /app/42', 'CustomError', 'typeerror', ['TypeError']):
            with self.subTest(value=value):
                self.assertEqual(self.report(**ROUTE_REPORT, error_class=value).status_code, 400)
        self.assertEqual(self.report(error_class='TypeError').status_code, 400)
        chunk = {**ROUTE_REPORT, 'category': 'chunk_recovery', 'error_class': 'TypeError'}
        self.assertEqual(self.report(**chunk).status_code, 400)
        self.assertEqual(len(mail.outbox), 3)

    def test_session_report_needs_the_site_origin_not_an_opaque_one(self):
        client = APIClient(enforce_csrf_checks=True)
        client.force_login(self.user)
        token = 'a' * 32
        client.cookies['csrftoken'] = token

        def deliver(origin: str) -> int:
            return client.post(
                URL, REPORT, format='json', HTTP_X_CSRFTOKEN=token, HTTP_ORIGIN=origin
            ).status_code

        # Firefox and WebKit send `Origin: null` for a no-referrer POST; it stays untrusted.
        self.assertEqual(deliver('null'), 403)
        self.assertFalse(mail.outbox)
        self.assertEqual(deliver('http://testserver'), 204)
        self.assertEqual(len(mail.outbox), 1)

    @override_settings(CORS_ALLOWED_ORIGINS=['https://ui.example.test'])
    def test_real_puts_keep_the_body_and_expose_only_registered_diagnostics(self) -> None:
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        crop = Crop.objects.create(project=project, name='Synthetic', pk=918273456)
        plan = PlantingPlan.objects.create(project=project, crop=crop, pk=817263945)
        args = {
            'format': 'json',
            'HTTP_X_PROJECT_ID': str(project.id),
            'HTTP_ORIGIN': 'https://ui.example.test',
        }
        crop_error = self.client.put(
            f'/openfarmplanner/api/crops/{crop.id}/',
            {'name': crop.name, 'thousand_kernel_weight_g': 4.234}, **args,
        )
        self.assertEqual(crop_error.status_code, 400)
        self.assertEqual(
            list(crop_error.json()), ['thousand_kernel_weight_g', 'code', 'field_errors'],
        )
        self.assertEqual(crop_error.json()['field_errors'], {
            'thousand_kernel_weight_g': [{'code': 'max_decimal_places', 'limit': 2}],
        })
        self.assertIn('X-Save-Validation', crop_error['Access-Control-Expose-Headers'])
        self.assertEqual(
            crop_error['X-Save-Validation'],
            'crop_update thousand_kernel_weight_g:max_decimal_places',
        )
        plan_error = self.client.put(
            f'/openfarmplanner/api/planting-plans/{plan.id}/',
            {'crop': crop.id, 'cultivation_type': 'private-option'}, **args,
        )
        self.assertEqual(plan_error.status_code, 400)
        self.assertEqual(plan_error.json()['field_errors'], {
            'cultivation_type': [{'code': 'invalid_choice'}],
        })
        self.assertEqual(
            plan_error['X-Save-Validation'], 'plan_update cultivation_type:invalid_choice'
        )
        self.assertFalse(mail.outbox)
        for response, category, operation, endpoint in (
            (crop_error, 'unknown_field', 'crop_save', 'PUT /api/crops/{id}/'),
            (plan_error, 'unknown_code', 'grid_save', 'PUT /api/planting-plans/{id}/'),
        ):
            action, source = response['X-Save-Validation'].split()
            field, rule = source.split(':')
            with self.assertNoLogs('accounts.operator_alerts', level='DEBUG'):
                received = self.report(
                    category=category, operation=operation, field='unknown', code='unknown',
                    action=action, source_field=field, rule=rule,
                )
            self.assertEqual(received.status_code, 204)
            # Exclude fractional UTC seconds when checking for the numeric input.
            body = mail.outbox[-1].body.partition('\n')[2]
            self.assertIn(f'Sampled action: {action}', body)
            self.assertIn(f'Sampled endpoint: {endpoint}', body)
            self.assertIn(f'Sampled backend field: {field}', body)
            self.assertIn(f'Sampled backend rule: {rule}', body)
            for private in ('private-option', '4.234', '918273456', '817263945', 'Synthetic'):
                self.assertNotIn(private, body)
        self.assertEqual(len(mail.outbox), 2)

    def test_save_samples_are_optional_bounded_and_do_not_split_cooldowns(self) -> None:
        sample = dict(action='crop_update', source_field='botanical_name', rule='max_length')
        old = dict(field='unknown', code='unknown')
        self.assertEqual(self.report(**old).status_code, 204)
        self.assertNotIn('Sampled action:', mail.outbox[0].body)
        self.assertEqual(self.report(**old, **sample).status_code, 204)
        self.assertEqual(len(mail.outbox), 1)
        with patch('time.time', return_value=time.time() + COOLDOWN + 1):
            self.report(
                **old, action='crop_partial_update', source_field='name', rule='unavailable'
            )
        self.assertIn('Occurrences: 2', mail.outbox[1].body)
        self.assertIn('Sampled endpoint: PATCH /api/crops/{id}/', mail.outbox[1].body)
        self.assertIn('Sampled backend rule: unavailable', mail.outbox[1].body)
        self.assertNotIn('botanical_name', mail.outbox[1].body)

        with self.assertNoLogs('accounts.operator_alerts', level='DEBUG'):
            for bad in (
                {'action': '/api/crops/918273/'}, {'action': ['crop_update']},
                {'source_field': 'private field'}, {'source_field': 'unmapped'},
                {'rule': 'private value'}, {'category': 'save_failure', 'status': 405},
                {'category': 'missing_translation', 'status': 409},
            ):
                self.assertEqual(self.report(**{**sample, **bad}).status_code, 400)
            self.assertEqual(self.report(action='crop_update').status_code, 400)
            self.assertEqual(self.report(**ROUTE_REPORT, **sample).status_code, 400)
        self.assertEqual(len(mail.outbox), 2)

    def _area_project(self) -> tuple[dict[str, str], Field]:
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        location = Location.objects.create(project=project, name='Synthetic site')
        parcel = Field.objects.create(
            project=project, location=location, name='Synthetic parcel', pk=736251948,
        )
        return {'format': 'json', 'HTTP_X_PROJECT_ID': str(project.id)}, parcel

    def reject_bed(self, args: dict[str, str], parcel: Field):
        # An uncoded serializer message: the browser has no localization for it.
        return self.client.post(
            '/openfarmplanner/api/beds/',
            {'name': 'Private bed 7351', 'field': parcel.id, 'length_m': -1}, **args,
        )

    def test_unexplained_area_rejection_reaches_operator_without_the_browser(self) -> None:
        args, parcel = self._area_project()
        response = self.reject_bed(args, parcel)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(list(response.json()), ['length_m', 'code', 'field_errors'])
        self.assertEqual(response['X-Save-Validation'], 'bed_create')
        self.assertEqual(len(mail.outbox), 1)
        body = mail.outbox[0].body.partition('\n')[2]
        for line in (
            'Category: unknown_message',
            'Operation: area_save',
            'HTTP status: 400',
            'Detected by: api',
            'Sampled action: bed_create',
            'Sampled endpoint: POST /api/beds/',
            'Sampled backend field: length_m',
            'Sampled backend rule: unavailable',
            'Occurrences: 1',
        ):
            self.assertIn(line, body)
        for private in ('Private bed', '7351', str(parcel.id), 'Synthetic', '-1', '@'):
            self.assertNotIn(private, body)

    def test_browser_report_of_an_api_reported_save_is_absorbed_once(self) -> None:
        args, parcel = self._area_project()
        sample = {
            'category': 'unknown_message', 'operation': 'area_save', 'field': 'unknown',
            'code': 'unknown', 'action': 'bed_create', 'source_field': 'length_m',
            'rule': 'unavailable',
        }
        self.reject_bed(args, parcel)
        self.assertEqual(self.report(**sample).status_code, 204)
        self.assertEqual(len(mail.outbox), 1)
        # The same rejection within the cooldown sends nothing more, from either side.
        self.reject_bed(args, parcel)
        self.assertEqual(self.report(**sample).status_code, 204)
        self.assertEqual(len(mail.outbox), 1)
        # Without a matching API report the browser's report still counts.
        self.assertEqual(self.report(**sample).status_code, 204)
        with patch('time.time', return_value=time.time() + COOLDOWN + 1):
            self.reject_bed(args, parcel)
        self.assertEqual(len(mail.outbox), 2)
        # The suppressed API event and unpaired browser report, plus this one.
        self.assertIn('Occurrences: 3', mail.outbox[1].body)
        self.assertIn('Detected by: api', mail.outbox[1].body)

    def test_an_api_report_absorbs_only_the_same_accounts_browser_report(self) -> None:
        # An account whose salted hash starts like this one's: a coarse bucket would merge them.
        prefix = salted_hmac('incident:user', str(self.user.pk)).hexdigest()[:2]
        other_pk = next(
            pk for pk in range(self.user.pk + 1, self.user.pk + 100_000)
            if salted_hmac('incident:user', str(pk)).hexdigest()[:2] == prefix
        )
        other = get_user_model().objects.create_user(
            pk=other_pk, username='synthetic-other', email='other@example.test',
            password='synthetic',
        )
        event = Incident(
            'unknown_message', 'area_save', status=400, action='bed_create',
            source_field='length_m', detected_by='browser',
        )
        report_rejected_save('bed_create', 'unknown_message', 'length_m', user=self.user)
        self.assertFalse(reported_by_api(event, other))
        self.assertTrue(reported_by_api(event, self.user))
        self.assertFalse(reported_by_api(event, self.user))

    def test_localized_and_agent_rejections_stay_quiet(self) -> None:
        args, parcel = self._area_project()
        missing = self.client.post(
            '/openfarmplanner/api/beds/', {'field': parcel.id}, **args,
        )
        self.assertEqual(missing.status_code, 400)
        self.assertEqual(missing['X-Save-Validation'], 'bed_create name:required')
        for detail in (
            {'name': ErrorDetail(
                'A crop with this name and variety already exists.', 'crop_variety_conflict',
            )},
            {'end_date': [ErrorDetail('The harvest end must be on or after the harvest start.')]},
            {'cultivation_type': [ErrorDetail('"x" is not a valid choice.', 'invalid_choice')]},
            {'code': ErrorDetail('layout_bed_capacity'), 'detail': ErrorDetail('Capacity.')},
        ):
            with self.subTest(detail=detail):
                self.assertIsNone(unexplained_rejection(detail, None))
        self.assertEqual(
            unexplained_rejection({'seed_rate_by_cultivation': {'direct': [
                ErrorDetail('Unregistered.', 'private_rule')]}}, None),
            ('unknown_code', 'seed_rate_by_cultivation'),
        )
        self.assertEqual(
            unexplained_rejection([ErrorDetail('Uncoded prose.', 'invalid')], None),
            ('unknown_message', ''),
        )
        # Treat the forced test authentication as an agent's project API token.
        with patch(
            'farm.common.validation_codes.ProjectApiTokenAuthentication', ForcedAuthentication,
        ):
            self.assertEqual(self.reject_bed(args, parcel).status_code, 400)
        self.assertFalse(mail.outbox)

    def test_shared_localized_messages_and_supplier_rejections_stay_quiet(self) -> None:
        self.assertTrue(LOCALIZED_MESSAGES)
        for message in LOCALIZED_MESSAGES:
            self.assertEqual(message, message.strip().lower())
        for token in (
            'supplier_data_duplicate',
            'supplier_data_missing_supplier',
            'supplier_project_mismatch',
            'selected_supplier_project_mismatch',
        ):
            self.assertIsNone(
                unexplained_rejection({'supplier_id': [ErrorDetail(token)]}, None),
            )

        project = Project.objects.create(name='Synthetic', slug='synthetic')
        other_project = Project.objects.create(name='Other', slug='other')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        crop = Crop.objects.create(project=project, name='Synthetic crop')
        supplier = Supplier.objects.create(project=project, name='Local Supplier')
        foreign_supplier = Supplier.objects.create(project=other_project, name='Foreign Supplier')
        CropSupplierData.objects.create(crop=crop, supplier=supplier, project=project)
        args = {'format': 'json', 'HTTP_X_PROJECT_ID': str(project.id)}

        cases = (
            (
                {'supplier_data_input': [
                    {'supplier_id': supplier.id}, {'supplier_id': supplier.id},
                ]},
                'supplier_id',
                'supplier_data_duplicate',
            ),
            (
                {'supplier_data_input': [{'notes': 'missing supplier'}]},
                'supplier_data_input',
                'supplier_data_missing_supplier',
            ),
            (
                {'supplier_data_input': [{'supplier_id': foreign_supplier.id}]},
                'supplier_id',
                'supplier_project_mismatch',
            ),
        )
        with patch('farm.common.validation_codes.report_rejected_save') as report:
            for payload, expected_field, expected_token in cases:
                with self.subTest(expected_token=expected_token):
                    response = self.client.patch(
                        f'/openfarmplanner/api/crops/{crop.id}/', payload, **args,
                    )
                    self.assertEqual(response.status_code, 400)
                    self.assertIn(expected_token, str(response.data.get(expected_field, '')))
            report.assert_not_called()
        self.assertFalse(mail.outbox)

    def test_localized_seed_rate_rejections_emit_codes_and_send_no_incident(self) -> None:
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        crop = Crop.objects.create(
            project=project,
            name='Synthetic crop',
            cultivation_types=['direct_sowing', 'pre_cultivation'],
        )
        args = {'format': 'json', 'HTTP_X_PROJECT_ID': str(project.id)}
        cases = (
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['pre_cultivation'],
                    'seed_rate_pre_cultivation_value': 2,
                    'seed_rate_pre_cultivation_unit': None,
                },
                'seed_rate_pre_cultivation_unit',
                'seed_rate_unit_required',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['direct_sowing'],
                    'seed_rate_direct_value': 2,
                    'seed_rate_direct_unit': None,
                },
                'seed_rate_direct_unit',
                'seed_rate_unit_required',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['pre_cultivation'],
                    'seed_rate_pre_cultivation_value': 0,
                    'seed_rate_pre_cultivation_unit': 'seeds_per_plant',
                },
                'seed_rate_pre_cultivation_value',
                'seed_rate_value_positive',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['direct_sowing'],
                    'seed_rate_direct_value': 0,
                    'seed_rate_direct_unit': 'g_per_m2',
                },
                'seed_rate_direct_value',
                'seed_rate_value_positive',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['pre_cultivation'],
                    'seed_rate_pre_cultivation_value': 2,
                    'seed_rate_pre_cultivation_unit': 'bushels',
                },
                'seed_rate_pre_cultivation_unit',
                'seed_rate_unit_unsupported',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['direct_sowing'],
                    'seed_rate_direct_value': 2,
                    'seed_rate_direct_unit': 'bushels',
                },
                'seed_rate_direct_unit',
                'seed_rate_unit_unsupported',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['pre_cultivation'],
                    'seed_rate_pre_cultivation_value': 1.5,
                    'seed_rate_pre_cultivation_unit': 'seeds_per_plant',
                },
                'seed_rate_pre_cultivation_value',
                'seed_rate_whole_number_required',
            ),
            (
                {
                    'name': crop.name,
                    'cultivation_types': ['direct_sowing'],
                    'seed_rate_direct_value': 0.0001,
                    'seed_rate_direct_unit': 'g_per_m2',
                },
                'seed_rate_direct_value',
                'seed_rate_below_unit_minimum',
            ),
        )
        for payload, field, code in cases:
            with self.subTest(field=field, code=code):
                response = self.client.put(
                    f'/openfarmplanner/api/crops/{crop.id}/', payload, **args,
                )
                self.assertEqual(response.status_code, 400)
                body = response.json()
                self.assertEqual(body['code'], 'validation_error')
                self.assertEqual(body['field_errors'], {field: [{'code': code}]})
                self.assertEqual(response['X-Save-Validation'], f'crop_update {field}:{code}')
        self.assertFalse(mail.outbox)

    def test_species_invariant_conflict_is_coded_and_stays_quiet(self) -> None:
        from crops.models import CropSpecies, PlantFamily

        PlantFamily.objects.get_or_create(botanical_name='Apiaceae')
        PlantFamily.objects.get_or_create(botanical_name='Poaceae')
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        species = CropSpecies.objects.create(name='Daucus carota')
        Crop.objects.create(
            project=project,
            name='Carrot',
            variety='',
            crop_species=species,
            crop_family_id='Apiaceae',
            nutrient_demand='medium',
            rotation_break_years=3,
        )
        variety = Crop.objects.create(
            project=project,
            name='Carrot',
            variety='Nantaise',
            crop_family_id='Poaceae',
            nutrient_demand='high',
            rotation_break_years=5,
        )
        args = {'format': 'json', 'HTTP_X_PROJECT_ID': str(project.id)}
        for field, value in (
            ('crop_family', 'Poaceae'),
            ('nutrient_demand', 'high'),
            ('rotation_break_years', 5),
        ):
            with self.subTest(field=field):
                response = self.client.put(
                    f'/openfarmplanner/api/crops/{variety.id}/',
                    {
                        'name': 'Carrot',
                        'variety': 'Nantaise',
                        'crop_species': species.id,
                        field: value,
                    },
                    **args,
                )
                self.assertEqual(response.status_code, 400)
                body = response.json()
                self.assertEqual(body['code'], 'validation_error')
                self.assertEqual(
                    body['field_errors'],
                    {field: [{'code': 'species_invariant_conflict'}]},
                )
                self.assertEqual(
                    response['X-Save-Validation'],
                    f'crop_update {field}:species_invariant_conflict',
                )
        self.assertFalse(mail.outbox)

    def test_crop_supplier_data_rejections_preserve_child_codes_and_limits(self) -> None:
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        supplier = Supplier.objects.create(project=project, name='Link supplier')
        crop = Crop.objects.create(project=project, name='Link crop')
        args = {'format': 'json', 'HTTP_X_PROJECT_ID': str(project.id)}
        cases = (
            (
                {'supplier_product_url': 'seeds.example/carrot'},
                {'supplier_product_url': [{'code': 'invalid'}]},
            ),
            (
                {'source_url': 'seeds.example/source'},
                {'source_url': [{'code': 'invalid'}]},
            ),
            (
                {'supplier_product_name': 'A' * 256},
                {'supplier_product_name': [{'code': 'max_length', 'limit': 255}]},
            ),
        )
        for row_fields, expected in cases:
            with self.subTest(method='PATCH', fields=list(row_fields)):
                response = self.client.patch(
                    f'/openfarmplanner/api/crops/{crop.id}/',
                    {'supplier_data_input': [{'supplier_id': supplier.id, **row_fields}]},
                    **args,
                )
                self.assertEqual(response.status_code, 400)
                body = response.json()
                self.assertEqual(body['code'], 'validation_error')
                self.assertEqual(body['field_errors'], expected)
        created = self.client.post(
            '/openfarmplanner/api/crops/',
            {
                'name': 'New link crop',
                'supplier_data_input': [
                    {'supplier_id': supplier.id, 'supplier_product_name': 'B' * 256},
                ],
            },
            **args,
        )
        self.assertEqual(created.status_code, 400)
        self.assertEqual(created.json()['code'], 'validation_error')
        self.assertEqual(
            created.json()['field_errors'],
            {'supplier_product_name': [{'code': 'max_length', 'limit': 255}]},
        )
        self.assertFalse(mail.outbox)

    def test_api_report_failure_keeps_the_rejection_response(self) -> None:
        args, parcel = self._area_project()
        with patch('accounts.operator_alerts.cache.incr', side_effect=ConnectionError):
            response = self.reject_bed(args, parcel)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(list(response.json()), ['length_m', 'code', 'field_errors'])
        self.assertFalse(mail.outbox)

    def test_trusted_peer_and_global_limits(self) -> None:
        sampled = {
            **REPORT, 'field': 'unknown', 'code': 'unknown', 'action': 'crop_update',
            'source_field': 'unmapped', 'rule': 'unavailable',
        }
        for i in range(12):
            self.assertEqual(
                self.client.post(
                    URL, sampled, format='json', HTTP_X_FORWARDED_FOR=f'192.0.2.{i}'
                ).status_code,
                204,
            )
        self.assertIn('Sampled backend field: unmapped', mail.outbox[0].body)
        self.assertIn('Sampled backend rule: unavailable', mail.outbox[0].body)
        self.assertEqual(self.report().status_code, 429)
        cache.set('incident:requests:global', 120, timeout=3600)
        self.assertEqual(
            self.client.post(URL, REPORT, format='json', REMOTE_ADDR='192.0.2.7').status_code, 429
        )
        self.assertEqual(len(mail.outbox), 1)

    def test_mail_cap_and_cache_failure_close_the_alert_path(self):
        cache.set('incident:mail:quota:browser', 12, timeout=3600)
        self.assertEqual(self.report().status_code, 204)
        for failure in (ValueError, ConnectionError, TimeoutError):
            with patch('accounts.operator_alerts.cache.incr', side_effect=failure):
                self.assertEqual(self.report().status_code, 204)
        self.assertFalse(mail.outbox)

    def test_failed_transport_never_changes_report_response(self):
        with patch(
            'accounts.operator_alerts._deliver', side_effect=OSError('private transport detail')
        ):
            self.assertEqual(self.report().status_code, 204)
        self.assertFalse(mail.outbox)

    def test_transactional_failures_have_safe_recovery_and_only_one_alert(self):
        project = Project.objects.create(name='Synthetic')
        ProjectMembership.objects.create(project=project, user=self.user, role='admin')
        cases = [
            (
                'password_reset',
                '/openfarmplanner/api/auth/password-reset/',
                {'email': self.user.email},
                'accounts.emails.send_mail',
                200,
            ),
            (
                'email_change',
                '/openfarmplanner/api/auth/account/change-email/',
                {'current_password': 'synthetic', 'new_email': 'change@example.test'},
                'accounts.emails.send_mail',
                503,
            ),
            (
                'project_invitation',
                f'/openfarmplanner/api/projects/{project.pk}/invitations/',
                {'email': 'invitee@example.test', 'role': 'member'},
                'farm.projects.emails.send_mail',
                201,
            ),
        ]
        for operation, url, payload, target, status in cases:
            for outcome in (0, OSError('private transport detail')):
                with self.subTest(operation=operation, outcome=outcome):
                    cache.clear()
                    mail.outbox.clear()
                    with patch(target, side_effect=[outcome]):
                        response = self.client.post(url, payload, format='json')
                    expected = (
                        200
                        if operation == 'project_invitation' and isinstance(outcome, OSError)
                        else status
                    )
                    self.assertEqual(response.status_code, expected)
                    if operation == 'password_reset':
                        unknown = self.client.post(
                            url, {'email': 'unknown@example.test'}, format='json'
                        )
                        self.assertEqual(
                            (response.status_code, response.data),
                            (unknown.status_code, unknown.data),
                        )
                    if operation == 'email_change':
                        self.assertFalse(AccountEmailChangeRequest.objects.exists())
                    if operation == 'project_invitation':
                        self.assertFalse(response.data['mail_sent'])
                        self.assertIn('invite_link', response.data)
                    self.assertEqual([msg.to for msg in mail.outbox], [[RECIPIENT]])
                    self.assertIn(f'Operation: {operation}', mail.outbox[0].body)
                    self.assertNotIn('@', mail.outbox[0].body)
                    self.assertNotIn('private transport detail', mail.outbox[0].body)
            cache.clear()
            mail.outbox.clear()
            with patch(target, return_value=1):
                self.client.post(url, payload, format='json')
            self.assertFalse(mail.outbox)
            with (
                self.settings(EMAIL_BACKEND='django.core.mail.backends.dummy.EmailBackend'),
                patch(target, return_value=0),
            ):
                self.client.post(url, payload, format='json')
            self.assertFalse(mail.outbox)

    def test_runtime_missing_translation_groups_cooldown_by_namespace_and_isolates_quota(
        self,
    ) -> None:
        anonymous = APIClient(enforce_csrf_checks=True)
        self.assertEqual(
            anonymous.post(URL, MISSING_TRANSLATION_REPORT, format='json').status_code,
            204,
        )
        # Repeating the same key OR a distinct key in the same namespace shares the 15m cooldown.
        self.assertEqual(self.report(**MISSING_TRANSLATION_REPORT).status_code, 204)
        self.assertEqual(
            self.report(
                **{**MISSING_TRANSLATION_REPORT, 'translation_key': 'form.other_missing_key'}
            ).status_code,
            204,
        )
        self.assertEqual(len(mail.outbox), 1)
        body = mail.outbox[0].body
        for line in (
            'Category: missing_translation',
            'Operation: app_runtime',
            'UI locale: en',
            'Translation namespace: crops',
            'Translation key: library.publishWizard.comparison.fields.light_requirement',
            'Occurrences: 1',
            (
                'Triage: Check the referenced namespace bundle, dynamic key mapping '
                'and i18n key tests.'
            ),
        ):
            self.assertIn(line, body)
        self.assertNotIn(self.user.email, body)

        # After cooldown expires, the namespace reports all accumulated occurrences.
        with patch('time.time', return_value=time.time() + COOLDOWN + 1):
            self.assertEqual(
                self.report(
                    **{**MISSING_TRANSLATION_REPORT, 'translation_key': 'form.later_missing_key'}
                ).status_code,
                204,
            )
        self.assertEqual(len(mail.outbox), 2)
        self.assertIn('Occurrences: 3', mail.outbox[1].body)
        self.assertIn('Translation key: form.later_missing_key', mail.outbox[1].body)

        # Exhaust the dedicated missing_translation hourly sub-quota (3/hr) across namespaces.
        cache.clear()
        mail.outbox.clear()
        for namespace in ('crops', 'common', 'navigation', 'fields'):
            self.assertEqual(
                anonymous.post(
                    URL,
                    {**MISSING_TRANSLATION_REPORT, 'namespace': namespace},
                    format='json',
                ).status_code,
                204,
            )
        self.assertEqual(len(mail.outbox), 3)

        # Exhausting missing_translation must not starve authenticated browser or API-save alerts.
        self.assertEqual(self.report().status_code, 204)
        self.assertEqual(len(mail.outbox), 4)
        self.assertIn('Operation: crop_save', mail.outbox[3].body)

        report_rejected_save('bed_create', 'unknown_message', 'length_m', user=self.user)
        self.assertEqual(len(mail.outbox), 5)
        self.assertIn('Detected by: api', mail.outbox[4].body)

    def test_runtime_missing_translation_rejects_invalid_payloads_and_extra_fields(self) -> None:
        invalid_cases = [
            {**ROUTE_REPORT, 'category': 'missing_translation'},  # missing namespace & key
            {**MISSING_TRANSLATION_REPORT, 'namespace': 'unregistered'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': ''},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'key with spaces'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'key\nHeader: injected'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'form.name\n'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'user@example.test'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'https://openfarmplanner.org/app'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'crops:actions.retry'},
            {**MISSING_TRANSLATION_REPORT, 'translation_key': 'a' * 161},
            {**MISSING_TRANSLATION_REPORT, 'status': 400},
            {**MISSING_TRANSLATION_REPORT, 'field': 'name'},
            {**MISSING_TRANSLATION_REPORT, 'code': 'required'},
            {**MISSING_TRANSLATION_REPORT, 'extra': 'not-allowed'},
            # API missing_translation must not carry runtime namespace/key fields.
            {
                **REPORT,
                'category': 'missing_translation',
                'namespace': 'crops',
                'translation_key': 'form.name',
            },
            # Other runtime categories must not carry namespace/key fields.
            {**ROUTE_REPORT, 'namespace': 'crops', 'translation_key': 'form.name'},
        ]
        for payload in invalid_cases:
            with self.subTest(payload=payload):
                cache.clear()
                self.assertEqual(self.client.post(URL, payload, format='json').status_code, 400)
        self.assertFalse(mail.outbox)

    def test_i18n_namespaces_match_frontend_reference_bundle(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]
        de_dir = repo_root / 'frontend' / 'src' / 'i18n' / 'locales' / 'de'
        if not de_dir.is_dir():
            self.skipTest('frontend locale directory not present')
        expected = {path.stem for path in de_dir.glob('*.json')}
        self.assertEqual(set(I18N_NAMESPACES), expected)

