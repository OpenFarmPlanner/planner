"""Complete supplier offers and the seed-demand selection in portable crop imports (#2000)."""

from copy import deepcopy
from decimal import Decimal
from typing import Any
from uuid import uuid4

from rest_framework.test import APITestCase

from farm.models import (
    BatchOperation,
    Crop,
    CropSupplierData,
    EntityRevision,
    Project,
    ProjectMembership,
    Supplier,
)
from farm.tests.api_base import User

NORTH = 'Saatgut, Nord; "Bio"'
SOUTH = 'Sementes Coração'


def _offers() -> list[dict[str, Any]]:
    return [
        {
            'supplier_name': NORTH, 'supplier_homepage_url': 'https://nord.example.invalid',
            'supplier_product_name': 'Möhre „Früh“', 'notes': 'Line one\nLine two; "quoted"',
            'supplier_product_url': 'https://nord.example.invalid/moehre',
            'source_url': 'https://nord.example.invalid/catalogue', 'germination_rate': 0,
            'seed_status': 'organic', 'seed_exemption_status': 'approved',
            'package_currency': 'EUR', 'legacy_price': None,
            'packages': [
                {'size_value': 100, 'size_unit': 'seeds', 'price': 4},
                {'size_value': 5, 'size_unit': 'g', 'price': 0},
                {'size_value': 25, 'size_unit': 'g', 'price': None},
            ],
        },
        {
            'supplier_name': SOUTH, 'supplier_url': 'https://sul.example.invalid',
            'seed_status': 'conventional', 'package_currency': 'CHF', 'legacy_price': '9.90',
            'germination_rate': 87.5,
            'packages': [{'size_value': 1000, 'size_unit': 'seeds', 'price': '12.5'}],
        },
    ]


class SupplierOfferImportCase(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='offer-importer', password='x', is_active=True,
        )
        self.project = Project.objects.create(name='Offer target', slug='offer-target')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.other_project = Project.objects.create(name='Other', slug='offer-other')
        self.foreign_north = Supplier.objects.create(project=self.other_project, name=NORTH)
        self.client.force_authenticate(self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)

    def rows(self) -> list[dict[str, Any]]:
        return [
            {'name': 'Synthetic carrot'},
            {'name': 'Synthetic carrot', 'variety': 'Early', 'supplier_offers': _offers(),
             'selected_supplier_name': NORTH, 'supplier_name': NORTH},
            {'name': 'Synthetic carrot', 'variety': 'Late', 'selected_supplier_name': None,
             'supplier_offers': [{'supplier_name': SOUTH, 'packages': []}]},
        ]

    def preview(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        response = self.client.post('/api/crops/import/preview/', deepcopy(rows), format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data['results']

    def apply(self, rows: list[dict[str, Any]], **options: Any) -> dict[str, Any]:
        response = self.client.post('/api/crops/import/apply/', {
            'items': deepcopy(rows), 'confirm_updates': True, **options,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def patch_offer(self, offer: CropSupplierData, values: dict[str, Any]) -> None:
        response = self.client.patch(f'/api/crop-supplier-data/{offer.pk}/', values, format='json')
        self.assertEqual(response.status_code, 200, response.data)

    def offer(self, variety: str, supplier: str) -> CropSupplierData:
        return CropSupplierData.objects.get(
            project=self.project, crop__variety=variety, supplier__name=supplier,
        )



class SupplierOfferImportTest(SupplierOfferImportCase):
    def test_a_supplier_homepage_at_the_directory_limit_survives_import(self) -> None:
        rows = self.rows()
        homepage = 'https://example.com/' + 'a' * 2028
        self.assertEqual(len(homepage), 2048)
        rows[1]['supplier_offers'][0]['supplier_homepage_url'] = homepage.removeprefix('https://')

        self.assertEqual([row['status'] for row in self.preview(rows)], ['create'] * 3)
        self.assertEqual(self.apply(rows)['errors'], [])
        self.assertEqual(self.offer('Early', NORTH).supplier.homepage_url, homepage)

    def test_a_fresh_project_receives_every_offer_value_and_the_selection(self) -> None:
        self.assertEqual([row['status'] for row in self.preview(self.rows())], ['create'] * 3)
        self.assertFalse(Supplier.objects.filter(project=self.project).exists())

        result = self.apply(self.rows())

        self.assertEqual(result['errors'], [])
        north = self.offer('Early', NORTH)
        self.assertEqual(north.supplier.homepage_url, 'https://nord.example.invalid')
        self.assertNotEqual(north.supplier_id, self.foreign_north.pk)
        self.assertEqual(north.supplier_product_name, 'Möhre „Früh“')
        self.assertEqual(north.notes, 'Line one\nLine two; "quoted"')
        self.assertEqual(north.germination_rate, 0)
        self.assertEqual((north.seed_status, north.seed_exemption_status), ('organic', 'approved'))
        self.assertIsNone(north.price)
        self.assertEqual(north.package_currency, 'EUR')
        self.assertEqual(north.packaging_sizes, [
            {'size_value': 100, 'size_unit': 'seeds', 'price': '4.0000'},
            {'size_value': 5, 'size_unit': 'g', 'price': '0.0000'},
            {'size_value': 25, 'size_unit': 'g', 'price': None},
        ])
        south = self.offer('Early', SOUTH)
        self.assertEqual(south.package_currency, 'CHF')
        self.assertIsNone(south.price, 'the legacy price of an old file is ignored')
        self.assertEqual(south.germination_rate, 87.5)
        self.assertEqual(south.supplier_url, 'https://sul.example.invalid')
        self.assertEqual(south.packaging_sizes[0]['price'], '12.5000')
        early = Crop.objects.get(project=self.project, variety='Early')
        late = Crop.objects.get(project=self.project, variety='Late')
        self.assertEqual(early.selected_seed_demand_supplier, north.supplier)
        self.assertIsNone(early.supplier_id, 'the selection supersedes the legacy reference')
        self.assertIsNone(late.selected_seed_demand_supplier_id)
        self.assertEqual(late.supplier_data.get().supplier, south.supplier)
        self.assertEqual(Supplier.objects.filter(project=self.project).count(), 2)

    def test_importing_a_legacy_price_keeps_a_stored_one_and_lists_no_change(self) -> None:
        self.apply(self.rows())
        south = self.offer('Early', SOUTH)
        CropSupplierData.objects.filter(pk=south.pk).update(price=Decimal('1.25'))
        rows = self.rows()
        rows[1]['supplier_offers'][1]['legacy_price'] = '77'

        previews = self.preview(rows)

        self.assertEqual([row['diff'] for row in previews], [[], [], []])
        self.assertEqual(self.apply(rows)['errors'], [])
        south.refresh_from_db()
        self.assertEqual(south.price, Decimal('1.25'))

    def test_reimporting_the_same_file_changes_nothing(self) -> None:
        self.apply(self.rows())
        before = list(CropSupplierData.objects.filter(project=self.project).values())
        revisions = EntityRevision.objects.filter(entity_type='crop_supplier_data').count()

        preview = self.preview(self.rows())
        self.apply(self.rows())

        self.assertEqual([row['diff'] for row in preview], [[], [], []])
        stored = CropSupplierData.objects.filter(project=self.project).values()
        self.assertEqual(list(stored), before)
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop_supplier_data').count(), revisions,
        )

    def test_reimport_updates_explicit_values_and_keeps_target_only_data(self) -> None:
        self.apply(self.rows())
        north = self.offer('Early', NORTH)
        self.patch_offer(north, {
            'supplier_product_url': 'https://nord.example.invalid/edited',
            'packaging_sizes': [*north.packaging_sizes, {'size_value': 2, 'size_unit': 'g'}],
        })
        early = Crop.objects.get(project=self.project, variety='Early')
        local = self.client.post('/api/suppliers/', {'name': 'Local only'}, format='json')
        self.assertEqual(local.status_code, 201, local.data)
        created = self.client.post('/api/crop-supplier-data/', {
            'crop': early.pk, 'supplier_id': local.data['id'], 'notes': 'Mine',
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        sparse = self.rows()
        sparse_offer = sparse[1]['supplier_offers'][0]
        sparse_offer.update({'notes': '', 'seed_status': 'unknown'})
        sparse_offer['packages'] = [{'size_value': 100, 'size_unit': 'seeds', 'price': 5}]

        diff = self.preview(sparse)[1]['diff']

        self.assertCountEqual([(entry['action'], entry.get('offer_field')) for entry in diff], [
            ('update', 'supplier_product_url'), ('update_package', None),
        ])
        skipped = self.client.post('/api/crops/import/apply/', {'items': sparse}, format='json')
        self.assertEqual(skipped.data['results'][1]['status'], 'skipped')
        north.refresh_from_db()
        self.assertTrue(north.supplier_product_url.endswith('/edited'))

        self.apply(sparse)

        north.refresh_from_db()
        self.assertEqual(north.supplier_product_url, 'https://nord.example.invalid/moehre')
        self.assertEqual(north.notes, 'Line one\nLine two; "quoted"')
        self.assertEqual(north.seed_status, 'organic')
        self.assertEqual([package.get('price') for package in north.packaging_sizes],
                         ['5.0000', '0.0000', None, None])
        self.assertEqual(early.supplier_data.get(supplier__name='Local only').notes, 'Mine')

    def test_selection_is_explicit_null_or_omitted(self) -> None:
        self.apply(self.rows())
        early = Crop.objects.get(project=self.project, variety='Early')
        omitted = self.rows()
        del omitted[1]['selected_supplier_name']
        self.apply(omitted)
        early.refresh_from_db()
        self.assertEqual(early.selected_seed_demand_supplier.name, NORTH)

        cleared = self.rows()
        cleared[1]['selected_supplier_name'] = None
        self.assertEqual(self.preview(cleared)[1]['diff'], [
            {'field': 'selected_seed_demand_supplier', 'current': NORTH, 'new': None},
        ])
        self.apply(cleared)
        early.refresh_from_db()
        self.assertIsNone(early.selected_seed_demand_supplier_id)

    def test_conflicts_and_invalid_offers_write_nothing(self) -> None:
        self.apply(self.rows())
        currency = self.rows()
        currency[1]['supplier_offers'][0].update({'package_currency': 'USD', 'packages': []})
        cases = [
            (currency, 1, 'supplier_offer_currency_conflict'),
            ([{'name': 'New crop', 'selected_supplier_name': 'Nobody'}], 0,
             'selected_supplier_without_offer'),
        ]
        for invalid in (
            'not a list', [{'packages': []}], [{'supplier_name': 'A'}, {'supplier_name': ' a '}],
            [{'supplier_name': 'A', 'germination_rate': 101}],
            [{'supplier_name': 'A', 'packages': [{'size_value': 1, 'size_unit': 'g', 'price': 2}]}],
            [{'supplier_name': 'A', 'package_currency': 'EUR',
              'packages': [{'size_value': 0, 'size_unit': 'g'}]}],
            [{'supplier_name': 'A', 'supplier_product_url': 'javascript:alert(1)'}],
        ):
            cases.append((
                [{'name': 'New crop', 'supplier_offers': invalid}], 0, 'invalid_supplier_offers',
            ))
        before = CropSupplierData.objects.filter(project=self.project).count()
        for rows, index, code in cases:
            with self.subTest(code=code, rows=rows):
                self.assertEqual(self.preview(rows)[index]['error_code'], code)
                errors = self.apply(rows)['errors']
                self.assertEqual([(error['index'], error['error_code']) for error in errors],
                                 [(index, code)])
        self.assertFalse(Crop.objects.filter(project=self.project, name='New crop').exists())
        self.assertFalse(Supplier.objects.filter(project=self.project, name='A').exists())
        self.assertEqual(CropSupplierData.objects.filter(project=self.project).count(), before)
        self.assertEqual(self.offer('Early', NORTH).package_currency, 'EUR')

    def test_grouped_undo_restores_offers_and_selection(self) -> None:
        self.apply(self.rows())
        early = Crop.objects.get(project=self.project, variety='Early')
        north = self.offer('Early', NORTH)
        self.patch_offer(north, {'notes': 'Before import'})
        changed = self.rows()
        changed[1]['supplier_offers'][0]['notes'] = 'After import'
        changed[1]['supplier_offers'].append({'supplier_name': 'Imported later'})
        changed[1]['selected_supplier_name'] = SOUTH
        import_id = str(uuid4())
        self.apply(changed, import_operation_id=import_id)
        early.refresh_from_db()
        self.assertEqual(early.selected_seed_demand_supplier.name, SOUTH)

        batch = BatchOperation.objects.get(project=self.project, request_id=import_id)
        undone = self.client.post(f'/api/history/batch/{batch.pk}/revert/')

        self.assertEqual(undone.status_code, 200, undone.data)
        north.refresh_from_db()
        early.refresh_from_db()
        self.assertEqual(north.notes, 'Before import')
        self.assertEqual(early.selected_seed_demand_supplier.name, NORTH)
        self.assertFalse(
            Supplier.objects.filter(project=self.project, name='Imported later').exists(),
        )


TOKEN_PREVIEW_URL = '/api/crop-imports/preview/'
# Offers, selection candidates and the selection diff of a matched crop.
OFFER_PREVIEW_QUERIES_PER_ROW = 4
_OFFER_STATE_EXCLUDED = {'id', 'crop_id', 'project_id', 'supplier_id', 'created_at', 'updated_at'}


def _catalogue_state(project: Project) -> dict[str, Any]:
    """Offers, packages, prices and selections of a project, without ids and timestamps."""
    offers = {
        (offer.crop.name, offer.crop.variety, offer.supplier.name): (
            offer.supplier.homepage_url,
            {key: value for key, value in CropSupplierData.objects.filter(pk=offer.pk)
             .values().get().items() if key not in _OFFER_STATE_EXCLUDED},
        )
        for offer in CropSupplierData.objects.filter(project=project)
        .select_related('crop', 'supplier')
    }
    selections = {
        (crop.name, crop.variety): (
            crop.selected_seed_demand_supplier.name if crop.selected_seed_demand_supplier else None
        )
        for crop in Crop.objects.filter(project=project)
        .select_related('selected_seed_demand_supplier')
    }
    return {'offers': offers, 'selections': selections}


class TokenSupplierOfferImportTest(SupplierOfferImportCase):
    """The draft import takes a supplier catalogue like the spreadsheet import (#2378)."""

    def setUp(self) -> None:
        super().setUp()
        from farm.models import ProjectApiToken

        _, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Catalogue agent',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.token_client = self.client_class()
        self.token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')

    def token_rows(self) -> list[dict[str, Any]]:
        rows = self.rows()
        del rows[1]['supplier_name']
        return rows

    def token_preview(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        response = self.token_client.post(
            TOKEN_PREVIEW_URL, {'items': deepcopy(rows)}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def token_apply(self, draft: dict[str, Any]) -> Any:
        return self.token_client.post(f'/api/crop-imports/{draft["draft_id"]}/apply/', {
            'confirm': True, 'checksum': draft['checksum'], 'acknowledge_warnings': True,
        }, format='json')

    @staticmethod
    def field(item: dict[str, Any], name: str) -> dict[str, Any]:
        return next(entry for entry in item['fields'] if entry['field'] == name)

    def test_token_import_writes_the_catalogue_like_the_spreadsheet_import(self) -> None:
        spreadsheet_project = Project.objects.create(name='Spreadsheet', slug='offer-sheet')
        ProjectMembership.objects.create(
            user=self.user, project=spreadsheet_project, role='admin',
        )
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(spreadsheet_project.pk)
        self.apply(self.token_rows())

        draft = self.token_preview(self.token_rows())
        applied = self.token_apply(draft)

        self.assertEqual(applied.status_code, 200, applied.data)
        self.assertEqual(applied.data['created_count'], 3)
        self.assertEqual(_catalogue_state(self.project), _catalogue_state(spreadsheet_project))
        self.assertEqual(len(_catalogue_state(self.project)['offers']), 3)

    def test_preview_lists_the_normalized_offer_fields(self) -> None:
        draft = self.token_preview(self.token_rows())

        item = draft['items'][1]
        self.assertEqual(item['action'], 'create')
        self.assertEqual(item['ignored_fields'], [])
        offers = self.field(item, 'supplier_offers')
        self.assertEqual(offers['errors'], [])
        self.assertEqual([offer['supplier_name'] for offer in offers['api_value']], [NORTH, SOUTH])
        south = offers['api_value'][1]
        self.assertNotIn('legacy_price', south)
        self.assertEqual(south['germination_rate'], '87.5')
        self.assertEqual(south['packages'], [
            {'size_value': 1000, 'size_unit': 'seeds', 'price': '12.5000'},
        ])
        self.assertEqual(self.field(item, 'selected_supplier_name')['api_value'], NORTH)
        self.assertIsNone(self.field(draft['items'][2], 'selected_supplier_name')['api_value'])

    def test_a_repeated_catalogue_is_skipped_and_a_changed_offer_updates(self) -> None:
        self.assertEqual(self.token_apply(self.token_preview(self.token_rows())).status_code, 200)
        revisions = EntityRevision.objects.filter(entity_type='crop_supplier_data').count()

        repeated = self.token_preview(self.token_rows())
        self.assertEqual([item['action'] for item in repeated['items']], ['skip'] * 3)

        changed = self.token_rows()
        changed[1]['supplier_offers'][1]['packages'][0]['price'] = '13'
        draft = self.token_preview(changed)
        offers = self.field(draft['items'][1], 'supplier_offers')
        self.assertEqual(draft['items'][1]['action'], 'update')
        self.assertEqual([entry['action'] for entry in offers['changes']], ['update_package'])
        self.assertEqual(self.token_apply(draft).status_code, 200)

        self.assertEqual(
            self.offer('Early', SOUTH).packaging_sizes[0]['price'], '13.0000',
        )
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop_supplier_data').count(),
            revisions + 1,
        )

    def test_offer_conflicts_block_the_row(self) -> None:
        cases = [
            ([{'name': 'New crop', 'selected_supplier_name': 'Nobody'}],
             'selected_supplier_name', 'selected_supplier_without_offer'),
            ([{'name': 'New crop', 'supplier_offers': [{'supplier_name': 'A'}] * 2}],
             'supplier_offers', 'invalid_supplier_offers'),
            ([{'name': 'New crop', 'supplier_names': 'not json'}],
             'supplier_names', 'invalid_supplier_names'),
        ]
        for rows, field_name, code in cases:
            with self.subTest(code=code):
                draft = self.token_preview(rows)
                self.assertEqual(draft['items'][0]['action'], 'blocked')
                errors = self.field(draft['items'][0], field_name)['errors']
                self.assertEqual([error['code'] for error in errors], [code])
                self.assertEqual(self.token_apply(draft).data['code'], 'draft_has_errors')
        self.assertFalse(Crop.objects.filter(project=self.project, name='New crop').exists())

    def test_supplier_names_timing_windows_and_seed_requirements(self) -> None:
        row = {
            'name': 'Synthetic leek', 'cultivation_types': ['pre_cultivation'],
            'supplier_names': ['Hof Ost', NORTH],
            'pre_cultivation_windows': 'early March to late April',
            'planting_windows': 'not a season',
            'seed_requirements': {'pre_cultivation': {'value': 2, 'unit': 'seeds_per_plant'}},
        }
        draft = self.token_preview([row])
        item = draft['items'][0]
        self.assertEqual(item['action'], 'create')
        self.assertEqual(
            [warning['field'] for warning in item['warnings']], ['planting_windows'],
        )
        windows = self.field(item, 'pre_cultivation_windows')['api_value']
        self.assertEqual([window['kind'] for window in windows], ['pre_cultivation'])

        self.assertEqual(self.token_apply(draft).status_code, 200)

        crop = Crop.objects.get(project=self.project, name='Synthetic leek')
        self.assertCountEqual(
            crop.supplier_data.values_list('supplier__name', flat=True), ['Hof Ost', NORTH],
        )
        self.assertEqual(crop.seed_rate_pre_cultivation_value, 2)
        self.assertEqual(crop.seed_rate_pre_cultivation_unit, 'seeds_per_plant')
        crop_response = self.client.get(f'/api/crops/{crop.pk}/')
        self.assertEqual(
            [window['kind'] for window in crop_response.data['timing_windows']],
            ['pre_cultivation'],
        )
        repeated = self.token_preview([row])
        self.assertEqual(repeated['items'][0]['action'], 'skip')

    def test_offer_preview_queries_grow_per_row_only(self) -> None:
        """The catalogue fields add a fixed number of queries per matched row,
        whatever the number of offers and packages in it."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        def rows(count: int, offers: int) -> list[dict[str, Any]]:
            return [{
                'name': 'Synthetic bean', 'variety': f'V{index}',
                'supplier_offers': [
                    {'supplier_name': f'Supplier {number}', 'package_currency': 'EUR',
                     'packages': [{'size_value': 10 * (package + 1), 'size_unit': 'g',
                                   'price': '1.5'} for package in range(offers)]}
                    for number in range(offers)
                ],
                'selected_supplier_name': 'Supplier 0',
            } for index in range(count)]

        def overhead(catalogue_rows: list[dict[str, Any]]) -> int:
            plain_rows = [{'name': row['name'], 'variety': row['variety']}
                          for row in catalogue_rows]
            with CaptureQueriesContext(connection) as plain:
                self.token_preview(plain_rows)
            with CaptureQueriesContext(connection) as catalogue:
                preview = self.token_preview(catalogue_rows)
            self.assertEqual({item['action'] for item in preview['items']}, {'skip'})
            return len(catalogue) - len(plain)

        self.assertEqual(self.token_apply(self.token_preview(rows(6, 4))).status_code, 200)
        per_row = [overhead(rows(3, 2)) / 3, overhead(rows(6, 2)) / 6, overhead(rows(3, 4)) / 3]
        self.assertEqual(len(set(per_row)), 1, per_row)
        self.assertEqual(per_row[0], OFFER_PREVIEW_QUERIES_PER_ROW)

    def test_an_explicit_window_list_is_merged_with_window_cells(self) -> None:
        windows = [
            {'kind': 'direct_sowing', 'unit': 'iso_week', 'start_week': 14, 'end_week': 22},
            {'kind': 'harvest', 'unit': 'iso_week', 'start_week': 30, 'end_week': 40},
        ]
        row = {'name': 'Synthetic radish', 'cultivation_types': ['direct_sowing'],
               'timing_windows': windows, 'harvest_windows': 'week 31 to 35'}
        draft = self.token_preview([row])
        self.assertEqual(draft['items'][0]['action'], 'create')
        self.assertEqual(self.token_apply(draft).status_code, 200)

        crop = Crop.objects.get(project=self.project, name='Synthetic radish')
        stored = self.client.get(f'/api/crops/{crop.pk}/').data['timing_windows']
        self.assertEqual(
            [(window['kind'], window['start_week'], window['end_week']) for window in stored],
            [('direct_sowing', 14, 22), ('harvest', 31, 35)],
        )

        invalid = self.token_preview([{**row, 'timing_windows': [{'kind': 'nonsense'}]}])
        self.assertEqual(invalid['items'][0]['action'], 'blocked')
        errors = self.field(invalid['items'][0], 'timing_windows')['errors']
        self.assertEqual([error['code'] for error in errors], ['invalid_timing_windows'])
