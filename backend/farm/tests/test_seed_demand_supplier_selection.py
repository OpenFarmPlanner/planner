from datetime import date

from django.contrib.auth import get_user_model
from rest_framework import status
from rest_framework.test import APITestCase

from farm.models import (
    Bed,
    Crop,
    CropSupplierData,
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Supplier,
)

User = get_user_model()


class SeedDemandSupplierSelectionApiTest(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='seedselect', email='seedselect@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Seed Select Project', slug='seed-select-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        location = Location.objects.create(name='Loc', project=self.project)
        field = Field.objects.create(name='Field', location=location, project=self.project)
        self.bed = Bed.objects.create(name='Bed', field=field, area_sqm=100, project=self.project)

    def _create_plan(self, crop: Crop, area: float, season: object = None):
        return PlantingPlan.objects.create(
            crop=crop,
            bed=self.bed,
            planting_date=date(2026, 3, 1),
            area_usage_sqm=area,
            cultivation_type='direct_sowing',
            project=self.project,
            season=season,
        )

    def test_supplier_selection_validation_uses_structured_codes(self):
        invalid_crop = self.client.post(
            '/openfarmplanner/api/seed-demand/',
            {'crop_id': 'invalid', 'supplier_id': None},
            format='json',
        )
        self.assertEqual(invalid_crop.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(invalid_crop.data['code'], 'invalid_crop_id')

        crop = Crop.objects.create(name='Karotte', project=self.project)
        invalid_supplier = self.client.post(
            '/openfarmplanner/api/seed-demand/',
            {'crop_id': crop.id, 'supplier_id': 'invalid'},
            format='json',
        )
        self.assertEqual(invalid_supplier.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(invalid_supplier.data['code'], 'invalid_supplier_id')

        supplier = Supplier.objects.create(name='Unavailable', project=self.project)
        unavailable = self.client.post(
            '/openfarmplanner/api/seed-demand/',
            {'crop_id': crop.id, 'supplier_id': supplier.id},
            format='json',
        )
        self.assertEqual(unavailable.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(unavailable.data['code'], 'supplier_not_available_for_crop')

    def test_seed_demand_can_switch_supplier_per_crop(self):
        crop = Crop.objects.create(
            name='Karotte',
            variety='Nantaise',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=11,
            seed_rate_direct_unit='g_per_m2',
            project=self.project,
        )
        supplier_a = Supplier.objects.create(name='Reinsaat', homepage_url='https://reinsaat.example', project=self.project)
        supplier_b = Supplier.objects.create(name='Bingenheimer', homepage_url='https://bingenheimer.example', project=self.project)
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier_a,
            project=self.project,
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}, {'size_value': 50, 'size_unit': 'g'}],
        )
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier_b,
            project=self.project,
            packaging_sizes=[{'size_value': 25, 'size_unit': 'g'}],
        )
        self._create_plan(crop, 5)

        response = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data['results'][0]
        self.assertEqual(len(row['supplier_options']), 2)

        selected_response = self.client.post(
            '/openfarmplanner/api/seed-demand/',
            {'crop_id': crop.id, 'supplier_id': supplier_a.id},
            format='json',
        )
        self.assertEqual(selected_response.status_code, status.HTTP_200_OK)
        self.assertEqual(selected_response.data['selected_supplier_id'], supplier_a.id)

        reloaded = self.client.get('/openfarmplanner/api/seed-demand/')
        selected_row = reloaded.data['results'][0]
        self.assertEqual(selected_row['selected_supplier_id'], supplier_a.id)
        self.assertEqual(selected_row['seed_packages'], [{'size_value': 5.0, 'size_unit': 'g'}, {'size_value': 50.0, 'size_unit': 'g'}])

    def test_seed_demand_shows_warning_without_supplier_data(self):
        crop = Crop.objects.create(
            name='Mangold',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=3,
            seed_rate_direct_unit='g_per_m2',
            project=self.project,
        )
        self._create_plan(crop, 5)

        response = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data['results'][0]
        self.assertEqual(row['warning'], 'Keine Lieferantendaten vorhanden.')
        self.assertEqual(row['supplier_options'], [])

    def test_seed_demand_uses_single_supplier_for_response_without_persisting_selection(self):
        crop = Crop.objects.create(
            name='Petersilie',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=4,
            seed_rate_direct_unit='g_per_m2',
            project=self.project,
        )
        supplier = Supplier.objects.create(name='Only Supplier', homepage_url='https://only.example', project=self.project)
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier,
            project=self.project,
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}],
        )
        self._create_plan(crop, 5)

        response = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data['results'][0]
        self.assertEqual(row['selected_supplier_id'], supplier.id)

        crop.refresh_from_db()
        self.assertIsNone(crop.selected_seed_demand_supplier_id)

    def test_seed_demand_displays_seed_requirement_as_grams_with_selected_supplier_tkg(self):
        crop = Crop.objects.create(
            name='Radieschen',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=1000,
            seed_rate_direct_unit='seeds_per_m2',
            project=self.project,
        )
        supplier = Supplier.objects.create(name='TKG Supplier', homepage_url='https://tkg.example', project=self.project)
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier,
            project=self.project,
            thousand_kernel_weight_g=5,
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}],
        )
        self._create_plan(crop, 2)

        response = self.client.get('/openfarmplanner/api/seed-demand/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data['results'][0]
        self.assertEqual(row['required_amount_value'], 10.0)
        self.assertEqual(row['required_amount_unit'], 'g')
        self.assertEqual(row['total_grams'], 10.0)
        self.assertIsNone(row['required_amount_warning'])

    def test_seed_demand_hides_seed_requirement_when_tkg_is_missing(self):
        crop = Crop.objects.create(
            name='Kresse',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=1000,
            seed_rate_direct_unit='seeds_per_m2',
            project=self.project,
        )
        supplier = Supplier.objects.create(name='No TKG Supplier', homepage_url='https://no-tkg.example', project=self.project)
        CropSupplierData.objects.create(
            crop=crop,
            supplier=supplier,
            project=self.project,
            packaging_sizes=[{'size_value': 1000, 'size_unit': 'seeds'}],
        )
        self._create_plan(crop, 2)

        response = self.client.get('/openfarmplanner/api/seed-demand/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data['results'][0]
        self.assertIsNone(row['required_amount_value'])
        self.assertEqual(row['required_amount_unit'], 'g')
        self.assertIsNone(row['total_grams'])
        self.assertEqual(row['required_amount_warning'], 'missing_tkg')

    def test_scoped_to_the_active_season_when_the_header_is_present(self):
        """Without X-Season-Id, plans from every season still aggregate together
        (backward-compatible); with it, only the active season's plans count."""
        crop_a = Crop.objects.create(
            name='Karotte', cultivation_types=['direct_sowing'],
            seed_rate_direct_value=11, seed_rate_direct_unit='g_per_m2', project=self.project,
        )
        crop_b = Crop.objects.create(
            name='Mangold', cultivation_types=['direct_sowing'],
            seed_rate_direct_value=3, seed_rate_direct_unit='g_per_m2', project=self.project,
        )
        season_a = Season.objects.create(project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
        season_b = Season.objects.create(project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31))
        self._create_plan(crop_a, 5, season=season_a)
        self._create_plan(crop_b, 5, season=season_b)

        unscoped = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual({row['crop_name'] for row in unscoped.data['results']}, {'Karotte', 'Mangold'})

        scoped = self.client.get('/openfarmplanner/api/seed-demand/', HTTP_X_SEASON_ID=str(season_a.id))
        self.assertEqual({row['crop_name'] for row in scoped.data['results']}, {'Karotte'})

    def _rows_by_crop(self) -> dict[int, dict]:
        response = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row['crop_id']: row for row in response.data['results']}

    def test_the_retired_legacy_supplier_never_drives_the_calculation(self):
        """Only the selection counts: legacy values neither select nor block (#1999)."""
        north = Supplier.objects.create(name='North', project=self.project)
        south = Supplier.objects.create(name='South', project=self.project)

        def crop(name: str, legacy: Supplier | None, offers: tuple[Supplier, ...]) -> Crop:
            created = Crop.objects.create(
                name=name, supplier=legacy, cultivation_types=['direct_sowing'],
                seed_rate_direct_value=2, seed_rate_direct_unit='g_per_m2', project=self.project,
            )
            for supplier in offers:
                CropSupplierData.objects.create(
                    crop=created, supplier=supplier, project=self.project,
                    packaging_sizes=[
                        {'size_value': 5 if supplier == north else 25, 'size_unit': 'g'},
                    ],
                )
            self._create_plan(created, 5)
            return created

        several = crop('Several', north, (north, south))
        explicit = crop('Explicit', north, (north, south))
        explicit.selected_seed_demand_supplier = south
        explicit.save(update_fields=['selected_seed_demand_supplier'])
        single = crop('Single', north, (south,))
        legacy_only = crop('Legacy only', north, ())

        rows = self._rows_by_crop()
        self.assertIsNone(rows[several.id]['selected_supplier_id'])
        self.assertEqual(rows[several.id]['package_blocker'], 'supplier_not_selected')
        self.assertEqual(rows[several.id]['supplier'], '')
        self.assertEqual(rows[explicit.id]['selected_supplier_id'], south.id)
        self.assertEqual(rows[explicit.id]['supplier'], 'South')
        self.assertEqual(rows[single.id]['selected_supplier_id'], south.id)
        self.assertEqual(rows[legacy_only.id]['package_blocker'], 'supplier_data_missing')
        self.assertEqual(rows[legacy_only.id]['supplier'], '')

    def test_a_cleared_selection_stays_cleared_even_with_a_legacy_supplier(self):
        north = Supplier.objects.create(name='North', project=self.project)
        south = Supplier.objects.create(name='South', project=self.project)
        crop = Crop.objects.create(
            name='Cleared', supplier=north, selected_seed_demand_supplier=north,
            cultivation_types=['direct_sowing'], seed_rate_direct_value=2,
            seed_rate_direct_unit='g_per_m2', project=self.project,
        )
        for supplier in (north, south):
            CropSupplierData.objects.create(crop=crop, supplier=supplier, project=self.project)
        self._create_plan(crop, 5)

        cleared = self.client.post(
            '/openfarmplanner/api/seed-demand/', {'crop_id': crop.id, 'supplier_id': None},
            format='json',
        )
        self.assertEqual(cleared.status_code, status.HTTP_200_OK)
        edited = self.client.patch(
            f'/openfarmplanner/api/crops/{crop.id}/', {'notes': 'Unrelated edit'}, format='json',
        )
        self.assertEqual(edited.status_code, status.HTTP_200_OK)

        crop.refresh_from_db()
        self.assertIsNone(crop.selected_seed_demand_supplier_id)
        self.assertEqual(crop.supplier_id, north.id)
        self.assertIsNone(self._rows_by_crop()[crop.id]['selected_supplier_id'])
