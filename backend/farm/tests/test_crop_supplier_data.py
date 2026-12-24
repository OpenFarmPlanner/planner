from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from farm.crops.serializers import CropSupplierDataSerializer
from farm.models import (
    Crop,
    CropSupplierData,
    EntityRevision,
    Project,
    ProjectApiToken,
    ProjectMembership,
    Supplier,
)

User = get_user_model()


class CropSupplierDataApiTest(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='supplierdata', email='supplierdata@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Supplier Data Project', slug='supplier-data-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        self.supplier = Supplier.objects.create(name='Reinsaat', homepage_url='https://reinsaat.example', project=self.project)
        self.crop = Crop.objects.create(name='Karotte', variety='Nantaise', project=self.project)

    def test_create_supplier_data_record(self):
        payload = {
            'crop': self.crop.id,
            'supplier_id': self.supplier.id,
            'supplier_product_name': 'Nantaise fein',
            'supplier_product_url': 'https://reinsaat.example/karotte',
            'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
        }

        response = self.client.post('/openfarmplanner/api/crop-supplier-data/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(CropSupplierData.objects.count(), 1)
        row = CropSupplierData.objects.get()
        self.assertEqual(row.crop_id, self.crop.id)
        self.assertEqual(row.supplier_id, self.supplier.id)

    def test_negative_price_is_rejected_but_a_stored_one_may_be_repeated(self):
        offer = CropSupplierData.objects.create(
            crop=self.crop, supplier=self.supplier, project=self.project, price='2.50',
        )
        url = f'/openfarmplanner/api/crop-supplier-data/{offer.id}/'

        rejected = self.client.patch(url, {'price': '-3.00'}, format='json')

        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('price', rejected.data)
        offer.refresh_from_db()
        self.assertEqual(str(offer.price), '2.50')

        CropSupplierData.objects.filter(pk=offer.pk).update(price='-1.00')
        repeated = self.client.patch(url, {'price': '-1.00', 'notes': 'legacy'}, format='json')

        self.assertEqual(repeated.status_code, status.HTTP_200_OK, repeated.data)
        offer.refresh_from_db()
        self.assertEqual(offer.notes, 'legacy')

    def test_package_prices_distinguish_zero_missing_and_legacy_amounts(self):
        offer = CropSupplierData.objects.create(
            crop=self.crop, supplier=self.supplier, project=self.project, price='2.50',
        )
        url = f'/openfarmplanner/api/crops/{self.crop.id}/'
        small = {'size_value': 100, 'size_unit': 'seeds'}
        large = {'size_value': 500, 'size_unit': 'seeds'}
        response = self.client.patch(url, {'supplier_data_input': [{
            'id': offer.id,
            'supplier_id': self.supplier.id,
            'package_currency': 'GBP',
            'packaging_sizes': [{**small, 'price': 0}, {**large, 'price': '12.75'}],
            'notes': 'Order early',
            'supplier_product_url': 'https://supplier.example/product',
            'source_url': 'https://supplier.example/catalogue',
            'germination_rate': 85,
        }]}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        row = response.data['supplier_data'][0]
        self.assertEqual(row['package_currency'], 'GBP')
        self.assertEqual(row['price'], '2.50')
        self.assertEqual(row['germination_rate'], 85)
        self.assertEqual(row['notes'], 'Order early')
        self.assertEqual(row['supplier_product_url'], 'https://supplier.example/product')
        self.assertEqual(row['source_url'], 'https://supplier.example/catalogue')
        self.assertEqual(row['packaging_sizes'], [
            {**small, 'price': '0.0000'}, {**large, 'price': '12.7500'},
        ])

        # Older clients send package sizes without prices. Clearing is explicit.
        for packages in ([large, small], [large, {**small, 'price': None}]):
            response = self.client.patch(url, {'supplier_data_input': [{
                'id': offer.id, 'supplier_id': self.supplier.id, 'packaging_sizes': packages,
            }]}, format='json')
            self.assertEqual(response.status_code, 200, response.data)
            row = response.data['supplier_data'][0]
            self.assertEqual(row['packaging_sizes'][0]['price'], '12.7500')
            self.assertEqual(row['packaging_sizes'][1]['price'], packages[1].get('price', '0.0000'))
            self.assertEqual(row['package_currency'], 'GBP')
            self.assertEqual(row['price'], '2.50')

    def test_invalid_package_pricing_leaves_saved_offer_unchanged(self):
        offer = CropSupplierData.objects.create(
            crop=self.crop, supplier=self.supplier, project=self.project, notes='Keep this',
        )
        url = f'/openfarmplanner/api/crop-supplier-data/{offer.id}/'
        package = {'size_value': 25, 'size_unit': 'g', 'price': 4}
        for currency, packages, field in (
            ('', [package], 'packaging_sizes'),
            ('XXX', [package], 'package_currency'),
            ('EUR', [{**package, 'price': -1}], 'packaging_sizes'),
            ('EUR', [{**package, 'size_value': 0}], 'packaging_sizes'),
            ('EUR', [package, package], 'packaging_sizes'),
        ):
            with self.subTest(currency=currency, packages=packages):
                response = self.client.patch(url, {
                    'notes': 'Unsaved', 'package_currency': currency, 'packaging_sizes': packages,
                }, format='json')
                self.assertEqual(response.status_code, 400)
                self.assertIn(field, response.data)
                offer.refresh_from_db()
                self.assertEqual(offer.notes, 'Keep this')
                self.assertEqual(offer.packaging_sizes, [])

    def test_crop_detail_includes_supplier_data(self):
        CropSupplierData.objects.create(
            crop=self.crop,
            project=self.project,
            supplier=self.supplier,
            supplier_name='Reinsaat',
            supplier_product_name='Nantaise fein',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}, {'size_value': 25, 'size_unit': 'g'}],
        )

        response = self.client.get(f'/openfarmplanner/api/crops/{self.crop.id}/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn('supplier_data', response.data)
        self.assertEqual(len(response.data['supplier_data']), 1)
        self.assertEqual(response.data['supplier_data'][0]['supplier_product_name'], 'Nantaise fein')
        self.assertEqual(
            response.data['supplier_data'][0]['packaging_sizes'],
            [{'size_value': 5, 'size_unit': 'g'}, {'size_value': 25, 'size_unit': 'g'}],
        )

    def test_supplier_tkg_input_is_rejected(self):
        payload = {
            'crop': self.crop.id,
            'supplier_id': self.supplier.id,
            'supplier_product_name': 'Nantaise fein',
            'packaging_sizes': [{'size_value': 25, 'size_unit': 'g'}],
            'thousand_kernel_weight_g': 3.9,
        }

        response = self.client.post('/openfarmplanner/api/crop-supplier-data/', payload, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('thousand_kernel_weight_g', response.data)

    def test_seed_status_defaults_and_optional_update(self) -> None:
        response = self.client.post('/openfarmplanner/api/crop-supplier-data/', {
            'crop': self.crop.id, 'supplier_id': self.supplier.id,
        }, format='json')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data['seed_status'], 'unknown')
        self.assertEqual(response.data['seed_exemption_status'], 'unknown')
        url = f"/openfarmplanner/api/crop-supplier-data/{response.data['id']}/"
        for seed_status, exemption in zip(
            ['organic', 'in_conversion', 'conventional', 'unknown'],
            ['not_required', 'approved', 'not_approved', 'unknown'], strict=True,
        ):
            response = self.client.patch(url, {
                'seed_status': seed_status, 'seed_exemption_status': exemption,
            }, format='json')
            self.assertEqual(response.status_code, 200)
            row = CropSupplierData.objects.get()
            self.assertEqual(row.seed_status, seed_status)
            self.assertEqual(row.seed_exemption_status, exemption)
        self.client.patch(url, {'seed_status': 'organic'}, format='json')
        response = self.client.put(url, {
            'crop': self.crop.id, 'supplier_id': self.supplier.id, 'notes': 'Legacy client',
        }, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['seed_status'], 'organic')

    def test_invalid_seed_status_values_are_rejected(self) -> None:
        for field in ['seed_status', 'seed_exemption_status']:
            for value in ['invalid', '', None]:
                with self.subTest(field=field, value=value):
                    response = self.client.post('/openfarmplanner/api/crop-supplier-data/', {
                        'crop': self.crop.id, 'supplier_id': self.supplier.id, field: value,
                    }, format='json')
                    self.assertEqual(response.status_code, 400)
                    self.assertIn(field, response.data)
        self.assertFalse(CropSupplierData.objects.exists())

    def test_nested_statuses_are_supplier_specific_and_preserved_by_legacy_updates(self) -> None:
        second = Supplier.objects.create(
            name='Second supplier', project=self.project, homepage_url='https://second.example',
        )
        url = f'/openfarmplanner/api/crops/{self.crop.id}/'
        response = self.client.patch(url, {'supplier_data_input': [
            {'supplier_id': self.supplier.id, 'seed_status': 'organic',
             'seed_exemption_status': 'not_required'},
            {'supplier_id': second.id, 'seed_status': 'conventional',
             'seed_exemption_status': 'approved'},
        ]}, format='json')
        self.assertEqual(response.status_code, 200)
        rows = {row['supplier']['id']: row for row in response.data['supplier_data']}
        self.assertEqual(rows[self.supplier.id]['seed_status'], 'organic')
        self.assertEqual(rows[second.id]['seed_status'], 'conventional')
        response = self.client.patch(
            url, {'notes': 'Old import without supplier rows'}, format='json',
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            CropSupplierData.objects.get(supplier=second).seed_exemption_status, 'approved',
        )
        response = self.client.patch(url, {'supplier_data_input': [
            {'id': rows[self.supplier.id]['id'], 'supplier_id': self.supplier.id},
            {'id': rows[second.id]['id'], 'supplier_id': second.id},
        ]}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(CropSupplierData.objects.get(supplier=second).seed_status, 'conventional')

    def test_status_without_supplier_is_not_silently_discarded(self) -> None:
        for field, value in [('seed_status', 'organic'), ('seed_exemption_status', 'approved')]:
            response = self.client.patch(f'/openfarmplanner/api/crops/{self.crop.id}/', {
                'supplier_data_input': [{field: value}],
            }, format='json')
            self.assertEqual(response.status_code, 400)
            self.assertIn('supplier_data_input', response.data)

    def test_legacy_file_import_preserves_offer_statuses(self) -> None:
        from farm.services.crop_import.spreadsheet import apply_crop_import

        offer = CropSupplierData.objects.create(
            crop=self.crop, supplier=self.supplier, project=self.project,
            seed_status='conventional', seed_exemption_status='approved',
        )
        result = apply_crop_import(self.project, [{
            'name': self.crop.name, 'variety': self.crop.variety, 'notes': 'Imported notes',
        }], confirm_updates=True)
        self.assertEqual(result['errors'], [])
        self.assertEqual(result['updated_count'], 1)
        offer.refresh_from_db()
        self.assertEqual(offer.seed_status, 'conventional')
        self.assertEqual(offer.seed_exemption_status, 'approved')


class CropSupplierDataReadNameWriteTest(APITestCase):
    """Writes that copy the read shape never drop supplier offers silently (#2377)."""

    PACKAGES = [{'size_value': 100, 'size_unit': 'seeds', 'price': '3.20'}]

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='readname', email='readname@example.com', password='pw', is_active=True,
        )
        self.project = Project.objects.create(name='Read Name Project', slug='read-name-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.supplier = Supplier.objects.create(name='Example Seeds', project=self.project)
        self.offer = {
            'supplier_id': self.supplier.id,
            'packaging_sizes': self.PACKAGES,
            'package_currency': 'EUR',
        }

    def _session_client(self) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=self.user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        return client

    def _token_client(self) -> APIClient:
        _token, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Import agent',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        return client

    def _clients(self) -> list[tuple[str, APIClient]]:
        return [('session', self._session_client()), ('token', self._token_client())]

    def _offer_names(self, crop_id: int) -> list[str]:
        return list(
            CropSupplierData.objects.filter(crop_id=crop_id)
            .values_list('supplier__name', flat=True),
        )

    def test_create_stores_offers_sent_as_supplier_data(self) -> None:
        for label, client in self._clients():
            with self.subTest(client=label):
                response = client.post('/api/crops/', {
                    'name': 'Tomato', 'variety': f'Test {label}', 'supplier_data': [self.offer],
                }, format='json')
                self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
                self.assertEqual(len(response.data['supplier_data']), 1)
                offer = response.data['supplier_data'][0]
                self.assertEqual(offer['packaging_sizes'][0]['price'], '3.2000')
                self.assertEqual(self._offer_names(response.data['id']), ['Example Seeds'])

    def test_issue_reproduction_with_a_new_supplier_name(self) -> None:
        offer = {
            'supplier_name_input': 'New Seeds',
            'packaging_sizes': self.PACKAGES,
            'package_currency': 'EUR',
        }
        response = self._session_client().post('/api/crops/', {
            'name': 'Tomato', 'variety': 'Test', 'supplier_data': [offer],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(self._offer_names(response.data['id']), ['New Seeds'])

    def _named_offer(self, name: str) -> dict:
        return {
            'supplier_name_input': name,
            'packaging_sizes': self.PACKAGES,
            'package_currency': 'EUR',
        }

    def _supplier_revisions(self, name: str) -> list[EntityRevision]:
        supplier = Supplier.objects.get(project=self.project, name=name)
        return list(EntityRevision.objects.filter(
            project=self.project, entity_type='supplier', object_id=supplier.id,
        ))

    def _assert_recorded_once(self, name: str) -> None:
        revisions = self._supplier_revisions(name)
        self.assertEqual([revision.action for revision in revisions], ['created'])
        self.assertTrue(revisions[0].snapshot['_project_version_internal'])

    def test_supplier_named_by_an_offer_is_recorded_once_on_crop_writes(self) -> None:
        client = self._session_client()
        created = client.post('/api/crops/', {
            'name': 'Tomato',
            'supplier_name': 'Shared Seeds',
            'supplier_data_input': [self._named_offer('Shared Seeds')],
        }, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        self._assert_recorded_once('Shared Seeds')

        url = f"/api/crops/{created.data['id']}/"
        for method, name in (('patch', 'Patched Seeds'), ('put', 'Put Seeds')):
            with self.subTest(method=method):
                payload = {'supplier_data_input': [self._named_offer(name)]}
                if method == 'put':
                    payload['name'] = 'Tomato'
                response = getattr(client, method)(url, payload, format='json')
                self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
                self._assert_recorded_once(name)
                self.assertEqual(self._offer_names(created.data['id']), [name])

    def test_supplier_named_on_the_offer_endpoint_is_recorded(self) -> None:
        client = self._session_client()
        crop = client.post('/api/crops/', {'name': 'Tomato'}, format='json')
        created = client.post('/api/crop-supplier-data/', {
            'crop': crop.data['id'], **self._named_offer('  Offer   Seeds '),
        }, format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        self.assertEqual(created.data['supplier_name'], 'Offer Seeds')
        self._assert_recorded_once('Offer Seeds')

        updated = client.patch(
            f"/api/crop-supplier-data/{created.data['id']}/",
            {'supplier_name_input': 'Other Seeds'}, format='json',
        )
        self.assertEqual(updated.status_code, status.HTTP_200_OK, updated.data)
        self.assertEqual(updated.data['supplier_name'], 'Other Seeds')
        self._assert_recorded_once('Other Seeds')

    def test_validating_a_new_supplier_name_writes_nothing(self) -> None:
        crop = Crop.objects.create(name='Tomato', project=self.project)
        serializer = CropSupplierDataSerializer(
            data=self._named_offer('New Seeds'),
            context={'project': self.project, 'parent_crop': crop},
        )

        with CaptureQueriesContext(connection) as queries:
            self.assertTrue(serializer.is_valid(), serializer.errors)

        self.assertTrue(all(q['sql'].lstrip().startswith('SELECT') for q in queries))
        self.assertFalse(Supplier.objects.filter(name='New Seeds').exists())

    def test_rejected_crop_write_keeps_no_supplier(self) -> None:
        response = self._session_client().post('/api/crops/', {
            'name': 'Tomato',
            'supplier_data_input': [
                self._named_offer('New Seeds'), self._named_offer('New Seeds'),
            ],
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertFalse(Supplier.objects.filter(name='New Seeds').exists())
        self.assertFalse(EntityRevision.objects.filter(
            project=self.project, entity_type='supplier',
        ).exists())

    def test_put_and_patch_store_offers_sent_as_supplier_data(self) -> None:
        for label, client in self._clients():
            for method in ('put', 'patch'):
                with self.subTest(client=label, method=method):
                    crop = Crop.objects.create(
                        name='Tomato', variety=f'{label} {method}', project=self.project,
                    )
                    payload = {'supplier_data': [self.offer]}
                    if method == 'put':
                        payload.update({'name': crop.name, 'variety': crop.variety})
                    url = f'/api/crops/{crop.id}/'
                    response = getattr(client, method)(url, payload, format='json')
                    self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
                    self.assertEqual(self._offer_names(crop.id), ['Example Seeds'])

    def test_round_trip_of_the_read_shape_keeps_the_offers(self) -> None:
        client = self._token_client()
        created = client.post(
            '/api/crops/', {'name': 'Tomato', 'supplier_data_input': [self.offer]}, format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        read = client.get(f"/api/crops/{created.data['id']}/").data
        read['supplier_data'][0]['notes'] = 'Sow early'

        response = client.put(f"/api/crops/{read['id']}/", read, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        rows = CropSupplierData.objects.filter(crop_id=read['id'])
        self.assertEqual(
            [(row.id, row.notes) for row in rows], [(read['supplier_data'][0]['id'], 'Sow early')],
        )

    def test_supplier_data_input_wins_when_both_names_are_sent(self) -> None:
        crop = Crop.objects.create(name='Tomato', project=self.project)
        ignored = Supplier.objects.create(name='Ignored', project=self.project)
        other = {**self.offer, 'supplier_id': ignored.id}

        response = self._session_client().patch(f'/api/crops/{crop.id}/', {
            'supplier_data_input': [self.offer], 'supplier_data': [other],
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._offer_names(crop.id), ['Example Seeds'])

    def test_supplier_data_input_keeps_working(self) -> None:
        response = self._token_client().post('/api/crops/', {
            'name': 'Tomato', 'supplier_data_input': [self.offer],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(self._offer_names(response.data['id']), ['Example Seeds'])

    def test_invalid_offer_sent_as_supplier_data_is_reported_under_that_name(self) -> None:
        response = self._token_client().post('/api/crops/', {
            'name': 'Tomato', 'supplier_data': [{'supplier_product_name': 'No supplier'}],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('supplier_data', response.data)
        self.assertNotIn('supplier_data_input', response.data)
        self.assertFalse(Crop.objects.filter(project=self.project, name='Tomato').exists())

    def test_read_only_references_reject_a_change_and_ignore_an_echo(self) -> None:
        supplier = Supplier.objects.create(name='Legacy', project=self.project)
        crop = Crop.objects.create(name='Tomato', project=self.project, supplier=supplier)
        client = self._token_client()

        echo = client.patch(f'/api/crops/{crop.id}/', {
            'supplier': {'id': supplier.id, 'name': 'Legacy'},
            'image_file': None,
            'notes': 'Echoed',
        }, format='json')
        self.assertEqual(echo.status_code, status.HTTP_200_OK, echo.data)

        for field, value, write_name in (
            ('image_file', {'id': 999, 'storage_path': 'x.png'}, 'image_file_id'),
            ('supplier', None, 'supplier_id'),
        ):
            with self.subTest(field=field):
                response = client.patch(f'/api/crops/{crop.id}/', {field: value}, format='json')
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn(write_name, str(response.data[field]))
        crop.refresh_from_db()
        self.assertEqual(crop.supplier_id, supplier.id)
        self.assertIsNone(crop.image_file_id)
