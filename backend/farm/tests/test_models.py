import json
from datetime import date, timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase

from accounts.models import PublicProfile
from config.languages import SUPPORTED_LANGUAGE_CODES
from crops.models import CropSpecies
from farm.models import (
    Bed,
    Crop,
    Field,
    Location,
    PlantingPlan,
    Project,
    PublicCrop,
    Supplier,
    Task,
    is_supplier_domain,
)

User = get_user_model()

class SupplierModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Supplier Test Project', slug='supplier-test-project')

    def _create_supplier(self, **kwargs) -> Supplier:
        defaults = {'project': self.project}
        defaults.update(kwargs)
        return Supplier.objects.create(**defaults)

    def test_supplier_creation(self):
        """Test creating a supplier"""
        supplier = self._create_supplier(name="Green Seeds Co.", homepage_url="https://green.example")
        self.assertEqual(str(supplier), "Green Seeds Co.")
        self.assertEqual(supplier.name, "Green Seeds Co.")

    def test_supplier_name_normalization(self):
        """Test that supplier names are normalized (lowercased, stripped)"""
        supplier = self._create_supplier(name="  ACME Seeds  ", homepage_url="https://acme.example")
        self.assertEqual(supplier.name_normalized, "acme seeds")

    def test_supplier_normalization_removes_legal_suffixes(self):
        """Test that legal suffixes are removed from normalized names"""
        supplier1 = self._create_supplier(name="Green Inc.", homepage_url="https://green-inc.example")
        self.assertEqual(supplier1.name_normalized, "green")
        
        supplier2 = self._create_supplier(name="Farm Ltd", homepage_url="https://farm.example")
        self.assertEqual(supplier2.name_normalized, "farm")
        
        supplier3 = self._create_supplier(name="Seeds GmbH", homepage_url="https://seeds.example")
        self.assertEqual(supplier3.name_normalized, "seeds")

    def test_supplier_normalization_deduplication(self):
        """Test that suppliers with same normalized name cannot be created"""
        from django.db import IntegrityError
        
        self._create_supplier(name="ACME Seeds", homepage_url="https://acme.example")
        
        # Try to create another with same normalized name
        with self.assertRaises(IntegrityError):
            self._create_supplier(name="acme seeds", homepage_url="https://acme-2.example")


    def test_supplier_slug_and_allowed_domains_derived_from_homepage(self):
        supplier = self._create_supplier(name="ReinSaat GmbH", homepage_url="https://www.reinsaat.at")
        self.assertEqual(supplier.slug, 'reinsaat')
        self.assertEqual(supplier.allowed_domains, ['reinsaat.at', 'www.reinsaat.at'])

    def test_two_projects_get_unsuffixed_slug_for_same_homepage_host(self):
        other_project = Project.objects.create(
            name='Other Supplier Project', slug='other-supplier-project',
        )
        first = self._create_supplier(name="ReinSaat GmbH", homepage_url="https://www.reinsaat.at")
        second = Supplier.objects.create(
            project=other_project, name="ReinSaat GmbH", homepage_url="https://www.reinsaat.at",
        )
        self.assertEqual(first.slug, 'reinsaat')
        self.assertEqual(second.slug, 'reinsaat')

    def test_same_project_same_host_assigns_distinct_slugs_and_enforces_uniqueness(self):
        from django.db import IntegrityError

        first = self._create_supplier(name="ReinSaat", homepage_url="https://www.reinsaat.at")
        second = self._create_supplier(name="ReinSaat Bio", homepage_url="https://www.reinsaat.at/shop")
        self.assertEqual(first.slug, 'reinsaat')
        self.assertEqual(second.slug, 'reinsaat-2')

        with self.assertRaises(IntegrityError):
            self._create_supplier(name="ReinSaat Explicit", slug='reinsaat')

    def test_supplier_allowed_domains_can_be_set_and_normalized(self):
        supplier = self._create_supplier(
            name="Domain Supplier",
            homepage_url="https://example.org",
            allowed_domains=['HTTP://Shop.Example.ORG/path']
        )
        self.assertEqual(supplier.allowed_domains, ['shop.example.org', 'www.shop.example.org'])

    def test_is_supplier_domain_helper(self):
        supplier = self._create_supplier(name="Demo Supplier", homepage_url="https://www.reinsaat.at")
        self.assertTrue(is_supplier_domain('https://shop.reinsaat.at/product', supplier))
        self.assertFalse(is_supplier_domain('https://other.example/product', supplier))

class LocationModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Location Test Project', slug='location-test-project')

    def test_location_creation(self):
        location = Location.objects.create(
            name="Main Farm",
            address="123 Farm Road",
            description="Acker hinter Hof",
            soil_type=Location.SOIL_TYPE_LOAM,
            exposure=Location.EXPOSURE_SOUTH,
            project=self.project,
        )
        self.assertEqual(str(location), "Main Farm")
        self.assertEqual(location.name, "Main Farm")
        self.assertEqual(location.soil_type, Location.SOIL_TYPE_LOAM)
        self.assertEqual(location.exposure, Location.EXPOSURE_SOUTH)


class FieldModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Field Test Project', slug='field-test-project')
        self.location = Location.objects.create(name="Test Location", project=self.project)

    def test_field_creation(self):
        field = Field.objects.create(
            name="North Field",
            location=self.location,
            area_sqm=1000.50,
            project=self.project,
        )
        self.assertEqual(str(field), "Test Location - North Field")
    
    def test_field_area_validation_too_small(self):
        from django.core.exceptions import ValidationError
        field = Field(
            name="Tiny Field",
            location=self.location,
            area_sqm=0.001  # Less than MIN_AREA_SQM (0.01)
        )
        with self.assertRaises(ValidationError) as cm:
            field.full_clean()
        self.assertIn('area_sqm', cm.exception.message_dict)
    
    def test_field_area_has_no_fixed_upper_limit(self):
        from django.core.exceptions import ValidationError
        field = Field(name="Huge Field", location=self.location, area_sqm=2000000)
        field.clean()
        too_wide = Field(name="Beyond Column", location=self.location, area_sqm=10 ** 9)
        with self.assertRaises(ValidationError) as cm:
            too_wide.full_clean()
        self.assertIn('area_sqm', cm.exception.message_dict)
    
    def test_field_area_validation_valid_range(self):
        # Test minimum valid value
        field_min = Field.objects.create(
            name="Min Field",
            location=self.location,
            area_sqm=0.01,
            project=self.project,
        )
        self.assertEqual(field_min.area_sqm, 0.01)
        
        # Test a large valid value (max_digits=10, decimal_places=2 means max 8 digits before decimal)
        field_large = Field.objects.create(
            name="Large Field",
            location=self.location,
            area_sqm=12345678.90,
            project=self.project,
        )
        self.assertEqual(field_large.area_sqm, 12345678.90)


class BedModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Bed Test Project', slug='bed-test-project')
        self.location = Location.objects.create(name="Test Location", project=self.project)
        self.field = Field.objects.create(name="Test Field", location=self.location, project=self.project)

    def test_bed_creation(self):
        bed = Bed.objects.create(
            name="Bed A",
            field=self.field,
            area_sqm=12.0,
            project=self.project,
        )
        self.assertEqual(str(bed), "Test Field - Bed A")
    
    def test_bed_area_validation_too_small(self):
        from django.core.exceptions import ValidationError
        bed = Bed(
            name="Tiny Bed",
            field=self.field,
            area_sqm=0.001  # Less than MIN_AREA_SQM (0.01)
        )
        with self.assertRaises(ValidationError):
            bed.full_clean()
    
    def test_bed_area_has_no_fixed_upper_limit(self):
        from django.core.exceptions import ValidationError
        bed = Bed(name="Huge Bed", field=self.field, area_sqm=20000)
        bed.clean()
        too_wide = Bed(name="Beyond Column", field=self.field, area_sqm=10 ** 9)
        with self.assertRaises(ValidationError) as cm:
            too_wide.full_clean()
        self.assertIn('area_sqm', cm.exception.message_dict)
    
    def test_bed_area_validation_valid_range(self):
        # Test minimum valid value
        bed_min = Bed.objects.create(
            name="Min Bed",
            field=self.field,
            area_sqm=0.01,
            project=self.project,
        )
        self.assertEqual(bed_min.area_sqm, 0.01)
        
        # Test a large valid value
        bed_large = Bed.objects.create(
            name="Large Bed",
            field=self.field,
            area_sqm=9999.99,
            project=self.project,
        )
        self.assertEqual(bed_large.area_sqm, 9999.99)

    def test_bed_get_total_area(self):
        bed = Bed.objects.create(
            name="Bed B",
            field=self.field,
            area_sqm=15.0,
            project=self.project,
        )
        self.assertEqual(bed.get_total_area(), 15.0)

    def test_bed_get_total_area_no_dimensions(self):
        bed = Bed.objects.create(
            name="Bed C",
            field=self.field,
            project=self.project,
        )
        self.assertIsNone(bed.get_total_area())




class CropModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Crop Test Project', slug='crop-test-project')

    def test_crop_creation_with_variety(self):
        crop = Crop.objects.create(
            name="Tomato",
            variety="Cherry",
            growth_duration_days=8,
            harvest_duration_days=4,
            project=self.project,
        )
        self.assertEqual(str(crop), "Tomato (Cherry)")
    
    def test_crop_creation_without_variety(self):
        """Test creating a crop without a variety"""
        crop = Crop.objects.create(
            name="Lettuce",
            growth_duration_days=4,
            harvest_duration_days=2,
            project=self.project,
        )
        self.assertEqual(str(crop), "Lettuce")
    
    def test_crop_with_manual_planning_fields(self):
        """Test creating a crop with all manual planning fields"""
        crop = Crop.objects.create(
            name="Broccoli",
            variety="Calabrese",
            notes="Great for winter growing",
            crop_family_id="Brassicaceae",
            nutrient_demand="high",
            rotation_break_years=4,
            cultivation_type="pre_cultivation",
            growth_duration_days=10,
            harvest_duration_days=3,
            propagation_duration_days=4,
            harvest_method="per_plant",
            expected_yield=500.0,
            distance_within_row_m=0.40,  # 40 cm = 0.40 m
            row_spacing_m=0.60,  # 60 cm = 0.60 m
            sowing_depth_m=0.015,  # 1.5 cm = 0.015 m
            project=self.project,
        )
        self.assertEqual(crop.name, "Broccoli")
        self.assertEqual(crop.crop_family_id, "Brassicaceae")
        self.assertEqual(crop.nutrient_demand, "high")
        self.assertEqual(crop.rotation_break_years, 4)
        self.assertEqual(crop.cultivation_type, "pre_cultivation")
        self.assertEqual(crop.growth_duration_days, 10)
        self.assertEqual(crop.harvest_duration_days, 3)
        self.assertEqual(crop.propagation_duration_days, 4)
        self.assertEqual(crop.harvest_method, "per_plant")
        self.assertEqual(float(crop.expected_yield), 500.0)
        self.assertAlmostEqual(crop.distance_within_row_m, 0.40, places=4)
        self.assertAlmostEqual(crop.row_spacing_m, 0.60, places=4)
        self.assertAlmostEqual(crop.sowing_depth_m, 0.015, places=4)
    
    def test_display_color_auto_generation(self):
        """Test that display color is automatically generated on creation"""
        crop = Crop.objects.create(
            name="Carrot",
            growth_duration_days=10,
            harvest_duration_days=3,
            project=self.project,
        )
        self.assertIsNotNone(crop.display_color)
        self.assertTrue(crop.display_color.startswith('#'))
        self.assertEqual(len(crop.display_color), 7)
    
    def test_display_color_custom_preserved(self):
        """Test that custom display color is preserved"""
        custom_color = "#FF5733"
        crop = Crop.objects.create(
            name="Lettuce",
            growth_duration_days=4,
            harvest_duration_days=2,
            display_color=custom_color,
            project=self.project,
        )
        self.assertEqual(crop.display_color, custom_color)
    
    def test_display_color_distinct_for_multiple_crops(self):
        """Test that generated colors are distinct"""
        colors = set()
        for i in range(10):
            crop = Crop.objects.create(
                name=f"Crop {i}",
                growth_duration_days=4,
                harvest_duration_days=2,
                project=self.project,
            )
            colors.add(crop.display_color)
        
        # All colors should be unique
        self.assertEqual(len(colors), 10)
    
    def test_negative_numeric_fields_validation(self):
        """Test that negative values for numeric fields are rejected"""
        from django.core.exceptions import ValidationError
        
        crop = Crop(
            name="Lettuce",
            growth_duration_days=-1,
            harvest_duration_days=2
        )
        with self.assertRaises(ValidationError) as context:
            crop.clean()
        self.assertIn('growth_duration_pre_cultivation_days', context.exception.message_dict)

    def test_negative_rotation_break_years_validation(self):
        """Test that a negative rotation break in years is rejected"""
        from django.core.exceptions import ValidationError

        crop = Crop(
            name="Lettuce",
            growth_duration_days=4,
            harvest_duration_days=2,
            rotation_break_years=-1,
        )
        with self.assertRaises(ValidationError) as context:
            crop.clean()
        self.assertIn('rotation_break_years', context.exception.message_dict)


    def test_display_color_format_validation(self):
        """Test that display color must be in hex format"""
        from django.core.exceptions import ValidationError
        
        # Invalid color format
        crop = Crop(
            name="Tomato",
            growth_duration_days=8,
            harvest_duration_days=4,
            display_color="invalid"
        )
        with self.assertRaises(ValidationError) as context:
            crop.clean()
        self.assertIn('display_color', context.exception.message_dict)
        
        # Valid color format
        crop2 = Crop(
            name="Tomato",
            growth_duration_days=8,
            harvest_duration_days=4,
            harvest_method='per_sqm',
            display_color="#FF5733"
        )
        crop2.clean()  # Should not raise


    def test_harvest_duration_does_not_require_harvest_method(self):
        crop = Crop(
            name='Kohl',
            variety='Türkis',
            growth_duration_days=90,
            harvest_duration_days=21,
        )

        crop.clean()



class PlantingPlanModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Planting Plan Test Project', slug='planting-plan-test-project')
        self.location = Location.objects.create(name="Test Location", project=self.project)
        self.field = Field.objects.create(name="Test Field", location=self.location, project=self.project)
        self.bed = Bed.objects.create(
            name="Test Bed",
            field=self.field,
            area_sqm=20.0,  # Total area: 20 sqm
            project=self.project,
        )
        self.crop = Crop.objects.create(
            name="Carrot",
            growth_duration_days=70,
            harvest_duration_days=3,
            project=self.project,
        )

    def test_auto_harvest_date(self):
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        expected_harvest = planting_date + timedelta(days=70)
        self.assertEqual(plan.harvest_date, expected_harvest)

    def test_harvest_date_recalculates_when_planting_date_changes(self):
        """Test that harvest dates recalculate when planting_date changes"""
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        expected_harvest = planting_date + timedelta(days=70)
        self.assertEqual(plan.harvest_date, expected_harvest)
        
        # Change planting date
        new_planting_date = date(2024, 4, 1)
        plan.planting_date = new_planting_date
        plan.save()
        
        # Harvest date should recalculate
        new_expected_harvest = new_planting_date + timedelta(days=70)
        self.assertEqual(plan.harvest_date, new_expected_harvest)
    
    def test_harvest_date_recalculates_when_crop_changes(self):
        """Test that harvest dates recalculate when crop changes"""
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        expected_harvest = planting_date + timedelta(days=70)
        self.assertEqual(plan.harvest_date, expected_harvest)
        
        # Create new crop with different harvest days
        new_crop = Crop.objects.create(
            name="Tomato",
            growth_duration_days=90,
            harvest_duration_days=2,
            project=self.project,
        )
        plan.crop = new_crop
        plan.save()
        
        # Harvest date should recalculate with new crop's timing
        new_expected_harvest = planting_date + timedelta(days=90)
        self.assertEqual(plan.harvest_date, new_expected_harvest)

    def test_harvest_dates_recalculate_when_crop_timing_changes(self):
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )

        self.crop.growth_duration_days = 80
        self.crop.harvest_duration_days = 5
        self.crop.save(update_fields=['growth_duration_days', 'harvest_duration_days'])

        plan.refresh_from_db()
        expected_harvest_start = planting_date + timedelta(days=80)
        self.assertEqual(plan.harvest_date, expected_harvest_start)
        self.assertEqual(plan.harvest_end_date, expected_harvest_start + timedelta(days=5))

    def test_inheriting_sorte_harvest_dates_recalculate_when_general_crop_timing_changes(self):
        species = CropSpecies.objects.create(name='Parsnip')
        general_crop = Crop.objects.create(
            name='Parsnip',
            variety='',
            crop_species=species,
            growth_duration_days=70,
            harvest_duration_days=21,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Parsnip',
            variety='Nantaise',
            crop_species=species,
            project=self.project,
        )
        own_harvest_sorte = Crop.objects.create(
            name='Parsnip',
            variety='Nantaise Early',
            crop_species=species,
            harvest_duration_days=5,
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        inherited_plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        own_harvest_plan = PlantingPlan.objects.create(
            crop=own_harvest_sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )

        general_crop.harvest_duration_days = 30
        general_crop.save(update_fields=['harvest_duration_days'])

        inherited_plan.refresh_from_db()
        own_harvest_plan.refresh_from_db()
        self.assertEqual(inherited_plan.harvest_end_date, planting_date + timedelta(days=100))
        self.assertEqual(own_harvest_plan.harvest_end_date, planting_date + timedelta(days=75))

    def test_variety_plan_recalculates_when_general_crop_is_created_later(self):
        from farm.models import EntityRevision

        species = CropSpecies.objects.create(name='Pastinaca sativa')
        sorte = Crop.objects.create(
            name='Parsnip',
            variety='Halblange',
            crop_species=species,
            project=self.project,
        )
        own_sorte = Crop.objects.create(
            name='Parsnip',
            variety='Own Timing',
            crop_species=species,
            growth_duration_days=40,
            harvest_duration_days=10,
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        inherited_plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        fixed_plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            harvest_date=date(2024, 6, 1),
            harvest_end_date=date(2024, 6, 15),
            harvest_date_is_explicit=True,
            harvest_end_date_is_explicit=True,
            quantity=100,
            project=self.project,
        )
        own_plan = PlantingPlan.objects.create(
            crop=own_sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        self.assertIsNone(inherited_plan.harvest_date)
        self.assertIsNone(inherited_plan.harvest_end_date)
        self.assertIsNone(inherited_plan.operational_harvest_start_date)
        self.assertIsNone(inherited_plan.operational_harvest_end_date)
        self.assertEqual(inherited_plan.occupancy_end_date, planting_date)
        fixed_updated_at = fixed_plan.updated_at
        own_updated_at = own_plan.updated_at

        Crop.objects.create(
            name='Parsnip',
            variety='',
            crop_species=species,
            growth_duration_days=70,
            harvest_duration_days=21,
            project=self.project,
        )

        inherited_plan.refresh_from_db()
        fixed_plan.refresh_from_db()
        own_plan.refresh_from_db()
        expected_start = planting_date + timedelta(days=70)
        expected_end = expected_start + timedelta(days=21)
        self.assertEqual(inherited_plan.harvest_date, expected_start)
        self.assertEqual(inherited_plan.harvest_end_date, expected_end)
        self.assertEqual(inherited_plan.operational_harvest_start_date, expected_start)
        self.assertEqual(inherited_plan.operational_harvest_end_date, expected_end)
        self.assertEqual(inherited_plan.occupancy_end_date, expected_end)
        revisions = list(
            EntityRevision.objects.filter(
                project=self.project,
                entity_type='planting_plan',
                object_id=inherited_plan.pk,
            )
        )
        self.assertEqual(len(revisions), 1)
        self.assertEqual(revisions[0].changed_fields, ['harvest_date', 'harvest_end_date'])

        self.assertEqual(fixed_plan.harvest_date, date(2024, 6, 1))
        self.assertEqual(fixed_plan.harvest_end_date, date(2024, 6, 15))
        self.assertEqual(fixed_plan.updated_at, fixed_updated_at)
        self.assertEqual(own_plan.harvest_date, planting_date + timedelta(days=40))
        self.assertEqual(own_plan.harvest_end_date, planting_date + timedelta(days=50))
        self.assertEqual(own_plan.updated_at, own_updated_at)
        self.assertFalse(
            EntityRevision.objects.filter(
                project=self.project,
                entity_type='planting_plan',
                object_id__in=[fixed_plan.pk, own_plan.pk],
            ).exists()
        )

    def test_variety_plan_recalculates_when_species_link_added_in_either_order(self):
        planting_date = date(2024, 3, 1)

        # Order 1: general crop is linked first, then a variety of another group is linked.
        species_a = CropSpecies.objects.create(name='Beta vulgaris')
        Crop.objects.create(
            name='Beetroot',
            variety='',
            crop_species=species_a,
            growth_duration_days=60,
            harvest_duration_days=14,
            project=self.project,
        )
        sorte_a = Crop.objects.create(
            name='Rote Bete',
            variety='Chioggia',
            project=self.project,
        )
        plan_a = PlantingPlan.objects.create(
            crop=sorte_a,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )
        self.assertEqual(plan_a.occupancy_end_date, planting_date)

        sorte_a.crop_species = species_a
        sorte_a.save(update_fields=['crop_species'])

        plan_a.refresh_from_db()
        self.assertEqual(plan_a.harvest_date, planting_date + timedelta(days=60))
        self.assertEqual(plan_a.harvest_end_date, planting_date + timedelta(days=74))
        self.assertEqual(plan_a.operational_harvest_start_date, plan_a.harvest_date)
        self.assertEqual(plan_a.operational_harvest_end_date, plan_a.harvest_end_date)
        self.assertEqual(plan_a.occupancy_end_date, plan_a.harvest_end_date)

        # Order 2: planned variety is linked first, then a differently named general crop is linked.
        species_b = CropSpecies.objects.create(name='Raphanus sativus')
        sorte_b = Crop.objects.create(
            name='Radish',
            variety='French Breakfast',
            crop_species=species_b,
            project=self.project,
        )
        general_b = Crop.objects.create(
            name='Radieschen',
            variety='',
            growth_duration_days=28,
            harvest_duration_days=7,
            project=self.project,
        )
        plan_b = PlantingPlan.objects.create(
            crop=sorte_b,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )
        self.assertEqual(plan_b.occupancy_end_date, planting_date)

        general_b.crop_species = species_b
        general_b.save(update_fields=['crop_species'])

        plan_b.refresh_from_db()
        self.assertEqual(plan_b.harvest_date, planting_date + timedelta(days=28))
        self.assertEqual(plan_b.harvest_end_date, planting_date + timedelta(days=35))
        self.assertEqual(plan_b.operational_harvest_start_date, plan_b.harvest_date)
        self.assertEqual(plan_b.operational_harvest_end_date, plan_b.harvest_end_date)
        self.assertEqual(plan_b.occupancy_end_date, plan_b.harvest_end_date)

    def test_variety_plan_recalculates_on_unlink_and_species_move(self):
        from farm.models import EntityRevision

        species_a = CropSpecies.objects.create(name='Lactuca sativa')
        species_same = CropSpecies.objects.create(name='Lactuca sativa var. capitata')
        species_b = CropSpecies.objects.create(name='Cichorium endivia')
        general_a = Crop.objects.create(
            name='Lettuce',
            variety='',
            crop_species=species_a,
            growth_duration_days=50,
            harvest_duration_days=10,
            project=self.project,
        )
        Crop.objects.create(
            name='Butterhead',
            variety='',
            crop_species=species_same,
            growth_duration_days=50,
            harvest_duration_days=10,
            project=self.project,
        )
        Crop.objects.create(
            name='Endive',
            variety='',
            crop_species=species_b,
            growth_duration_days=80,
            harvest_duration_days=20,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Lettuce',
            variety='Maikoenig',
            crop_species=species_a,
            project=self.project,
        )
        planting_date = date(2024, 4, 1)
        plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )
        initial_updated_at = plan.updated_at

        # Moving to a species with identical effective durations does not rewrite the plan.
        sorte.crop_species = species_same
        sorte.save(update_fields=['crop_species'])
        plan.refresh_from_db()
        self.assertEqual(plan.updated_at, initial_updated_at)
        self.assertFalse(
            EntityRevision.objects.filter(
                project=self.project, entity_type='planting_plan', object_id=plan.pk,
            ).exists()
        )

        # Moving to a species with different durations updates stored and operational dates.
        sorte.crop_species = species_b
        sorte.save(update_fields=['crop_species'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=80))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=100))
        self.assertEqual(plan.operational_harvest_start_date, plan.harvest_date)
        self.assertEqual(plan.operational_harvest_end_date, plan.harvest_end_date)
        self.assertEqual(plan.occupancy_end_date, plan.harvest_end_date)

        # Removing crop_species keeps general_crop and preserves inherited harvest dates (#3387).
        sorte.crop_species = None
        sorte.save(update_fields=['crop_species'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=80))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=100))

        # Detaching general_crop explicitly clears stored dates and returns occupancy to planting.
        sorte.general_crop = None
        sorte.save(update_fields=['general_crop'])
        plan.refresh_from_db()
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(plan.harvest_end_date)
        self.assertIsNone(plan.operational_harvest_start_date)
        self.assertIsNone(plan.operational_harvest_end_date)
        self.assertEqual(plan.occupancy_end_date, planting_date)

        # Re-linking to species_a and then removing crop_species on general_a keeps inheritance.
        sorte.crop_species = species_a
        sorte.save(update_fields=['crop_species'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=50))

        general_a.crop_species = None
        general_a.save(update_fields=['crop_species'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=50))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=60))

    def test_variety_plan_recalculates_when_variety_name_toggles_general_role(self):
        from farm.models import EntityRevision

        species = CropSpecies.objects.create(name='Spinacia oleracea')
        general = Crop.objects.create(
            name='Spinach',
            variety='',
            crop_species=species,
            growth_duration_days=45,
            harvest_duration_days=14,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Spinach',
            variety='Matador',
            crop_species=species,
            project=self.project,
        )
        planting_date = date(2024, 3, 15)
        plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=45))

        # Renaming a variety to another non-empty variety does not rewrite its plans.
        before_rename_updated_at = plan.updated_at
        sorte.variety = 'Matador Improved'
        sorte.save(update_fields=['variety'])
        plan.refresh_from_db()
        self.assertEqual(plan.updated_at, before_rename_updated_at)
        self.assertFalse(
            EntityRevision.objects.filter(
                project=self.project, entity_type='planting_plan', object_id=plan.pk,
            ).exists()
        )

        # Giving the general crop a variety name removes it as the species' general crop.
        general.variety = 'Legacy'
        general.save(update_fields=['variety'])
        plan.refresh_from_db()
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(plan.harvest_end_date)
        self.assertIsNone(plan.operational_harvest_start_date)
        self.assertEqual(plan.occupancy_end_date, planting_date)

        # Clearing its variety name restores it as the general crop and updates the variety plan.
        general.variety = ''
        general.save(update_fields=['variety'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=45))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=59))
        self.assertEqual(plan.operational_harvest_start_date, plan.harvest_date)
        self.assertEqual(plan.operational_harvest_end_date, plan.harvest_end_date)

    def test_variety_plan_recalculates_on_general_crop_soft_delete_and_restore(self):
        from django.utils import timezone

        species = CropSpecies.objects.create(name='Allium porrum')
        general = Crop.objects.create(
            name='Leek',
            variety='',
            crop_species=species,
            growth_duration_days=120,
            harvest_duration_days=30,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Leek',
            variety='Blaugrüner Winter',
            crop_species=species,
            project=self.project,
        )
        planting_date = date(2024, 5, 1)
        plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=120))

        general.deleted_at = timezone.now()
        general.save(update_fields=['deleted_at', 'updated_at'])
        plan.refresh_from_db()
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(plan.harvest_end_date)
        self.assertIsNone(plan.operational_harvest_start_date)
        self.assertEqual(plan.occupancy_end_date, planting_date)

        general.deleted_at = None
        general.save(update_fields=['deleted_at', 'updated_at'])
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=120))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=150))
        self.assertEqual(plan.operational_harvest_start_date, plan.harvest_date)
        self.assertEqual(plan.operational_harvest_end_date, plan.harvest_end_date)

    def test_variety_plan_recalculates_on_crop_history_restore(self):
        from farm.history.restore import restore_crop_from_revision
        from farm.models import EntityRevision

        species = CropSpecies.objects.create(name='Brassica oleracea')
        Crop.objects.create(
            name='Kohlrabi',
            variety='',
            crop_species=species,
            growth_duration_days=55,
            harvest_duration_days=14,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Kohlrabi',
            variety='Superschmelz',
            crop_species=species,
            project=self.project,
        )
        linked_revision = EntityRevision.objects.filter(
            project=self.project, entity_type='crop', object_id=sorte.pk,
        ).latest('id')
        planting_date = date(2024, 4, 10)
        plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=50,
            project=self.project,
        )

        sorte.crop_species = None
        sorte.general_crop = None
        sorte.save(update_fields=['crop_species', 'general_crop'])
        plan.refresh_from_db()
        self.assertIsNone(plan.harvest_date)

        restore_crop_from_revision(sorte, linked_revision)
        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=55))
        self.assertEqual(plan.harvest_end_date, planting_date + timedelta(days=69))
        self.assertEqual(plan.operational_harvest_start_date, plan.harvest_date)
        self.assertEqual(plan.operational_harvest_end_date, plan.harvest_end_date)

    def test_variety_plan_recalculates_on_library_link_group_species_sync(self):
        from farm.services.public_crops import link_project_crop_to_public_reference

        species = CropSpecies.objects.create(name='Foeniculum vulgare')
        public_variety = PublicCrop.objects.create(
            name='Fennel',
            variety='Zefa Fino',
            crop_species=species,
            status=PublicCrop.STATUS_PUBLISHED,
            original_language_code='en',
        )
        general = Crop.objects.create(
            name='Fennel',
            variety='',
            growth_duration_days=None,
            harvest_duration_days=None,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Fennel',
            variety='Zefa Fino',
            project=self.project,
        )
        sibling_sorte = Crop.objects.create(
            name='Fennel',
            variety='Perfektion',
            project=self.project,
        )
        planting_date = date(2024, 4, 1)
        plan = PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        sibling_plan = PlantingPlan.objects.create(
            crop=sibling_sorte,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(sibling_plan.harvest_date)

        # Updating durations on the species-less general crop immediately updates both plans.
        general.growth_duration_days = 75
        general.harvest_duration_days = 20
        general.save(update_fields=['growth_duration_days', 'harvest_duration_days'])

        expected_start = planting_date + timedelta(days=75)
        expected_end = expected_start + timedelta(days=20)
        for item in (plan, sibling_plan):
            item.refresh_from_db()
            self.assertEqual(item.harvest_date, expected_start)
            self.assertEqual(item.harvest_end_date, expected_end)
            self.assertEqual(item.operational_harvest_start_date, expected_start)
            self.assertEqual(item.operational_harvest_end_date, expected_end)
            self.assertEqual(item.occupancy_end_date, expected_end)

        # Linking one variety to the library syncs the species across the whole group
        # and keeps all inherited plan dates intact.
        link_project_crop_to_public_reference(
            crop=sorte,
            public_crop=public_variety,
            pull_fields=[],
        )
        general.refresh_from_db()
        sibling_sorte.refresh_from_db()
        self.assertEqual(general.crop_species_id, species.pk)
        self.assertEqual(sibling_sorte.crop_species_id, species.pk)
        for item in (plan, sibling_plan):
            item.refresh_from_db()
            self.assertEqual(item.harvest_date, expected_start)
            self.assertEqual(item.harvest_end_date, expected_end)

    def test_variety_plan_recalculation_checks_bed_layout_conflicts(self):
        from decimal import Decimal

        from farm.models import Season
        from farm.services.bed_capacity import CropLayoutCapacityConflict

        season = Season.objects.create(
            project=self.project,
            start_date=date(2024, 1, 1),
            end_date=date(2024, 12, 31),
        )
        species = CropSpecies.objects.create(name='Solanum lycopersicum')
        Crop.objects.create(
            name='Tomato',
            variety='',
            crop_species=species,
            growth_duration_days=70,
            harvest_duration_days=30,
            project=self.project,
        )
        sorte = Crop.objects.create(
            name='Nightshade',
            variety='Harzfeuer',
            project=self.project,
        )
        other_crop = Crop.objects.create(
            name='Lettuce',
            growth_duration_days=40,
            harvest_duration_days=10,
            project=self.project,
        )
        footprint = {
            'x_m': 0.0,
            'y_m': 0.0,
            'width_m': 1.0,
            'length_m': 1.0,
        }
        PlantingPlan.objects.create(
            crop=sorte,
            bed=self.bed,
            season=season,
            planting_date=date(2024, 5, 1),
            area_usage_sqm=Decimal('1.00'),
            layout=footprint,
            project=self.project,
        )
        PlantingPlan.objects.create(
            crop=other_crop,
            bed=self.bed,
            season=season,
            planting_date=date(2024, 6, 1),
            area_usage_sqm=Decimal('1.00'),
            layout=footprint,
            project=self.project,
        )

        sorte.crop_species = species
        with self.assertRaises(CropLayoutCapacityConflict):
            sorte.save(update_fields=['crop_species'])

        sorte.refresh_from_db()
        self.assertIsNone(sorte.crop_species_id)

    def test_variety_plan_recalculation_query_count_does_not_grow_per_plan(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        species_small = CropSpecies.objects.create(name='Allium cepa')
        species_large = CropSpecies.objects.create(name='Allium sativum')
        sorte_small = Crop.objects.create(
            name='Onion', variety='Stuttgarter', crop_species=species_small, project=self.project,
        )
        sorte_large_a = Crop.objects.create(
            name='Garlic', variety='Thermidrome', crop_species=species_large, project=self.project,
        )
        sorte_large_b = Crop.objects.create(
            name='Garlic', variety='Germidour', crop_species=species_large, project=self.project,
        )
        for day in (1, 10):
            PlantingPlan.objects.create(
                crop=sorte_small,
                bed=self.bed,
                planting_date=date(2024, 3, day),
                quantity=100,
                project=self.project,
            )
        for day in (1, 5, 10):
            PlantingPlan.objects.create(
                crop=sorte_large_a,
                bed=self.bed,
                planting_date=date(2024, 3, day),
                quantity=100,
                project=self.project,
            )
            PlantingPlan.objects.create(
                crop=sorte_large_b,
                bed=self.bed,
                planting_date=date(2024, 4, day),
                quantity=100,
                project=self.project,
            )

        with CaptureQueriesContext(connection) as small_queries:
            Crop.objects.create(
                name='Onion',
                variety='',
                crop_species=species_small,
                growth_duration_days=90,
                harvest_duration_days=20,
                project=self.project,
            )

        with self.assertNumQueries(len(small_queries)):
            Crop.objects.create(
                name='Garlic',
                variety='',
                crop_species=species_large,
                growth_duration_days=90,
                harvest_duration_days=20,
                project=self.project,
            )

        self.assertEqual(
            PlantingPlan.objects.filter(
                crop__crop_species=species_large,
                harvest_date__isnull=False,
                operational_harvest_start_date__isnull=False,
            ).count(),
            6,
        )

        # Linking an unlinked variety also runs in constant queries regardless of plan count.
        unlinked_small = Crop.objects.create(
            name='Onion', variety='Unlinked Small', project=self.project,
        )
        unlinked_large = Crop.objects.create(
            name='Garlic', variety='Unlinked Large', project=self.project,
        )
        for day in (1, 10):
            PlantingPlan.objects.create(
                crop=unlinked_small, bed=self.bed, planting_date=date(2024, 5, day),
                quantity=50, project=self.project,
            )
        for day in (1, 5, 10, 15, 20, 25):
            PlantingPlan.objects.create(
                crop=unlinked_large, bed=self.bed, planting_date=date(2024, 5, day),
                quantity=50, project=self.project,
            )

        unlinked_small.crop_species = species_small
        with CaptureQueriesContext(connection) as link_small_queries:
            unlinked_small.save(update_fields=['crop_species'])

        unlinked_large.crop_species = species_large
        with self.assertNumQueries(len(link_small_queries)):
            unlinked_large.save(update_fields=['crop_species'])

        self.assertEqual(
            PlantingPlan.objects.filter(
                crop=unlinked_large,
                harvest_date__isnull=False,
                operational_harvest_start_date__isnull=False,
            ).count(),
            6,
        )
    
    def test_harvest_end_date_with_growth_and_harvest_duration(self):
        """Test that harvest_end_date is calculated from growth + harvest duration."""
        crop_with_median = Crop.objects.create(
            name="Broccoli",
            growth_duration_days=65,
            harvest_duration_days=25,
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=crop_with_median,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        
        expected_harvest_start = planting_date + timedelta(days=65)
        self.assertEqual(plan.harvest_date, expected_harvest_start)
        
        expected_harvest_end = expected_harvest_start + timedelta(days=25)
        self.assertEqual(plan.harvest_end_date, expected_harvest_end)
    
    def test_harvest_end_date_defaults_to_harvest_date(self):
        """Test harvest_end_date calculation when both crop durations exist."""
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )
        
        self.assertEqual(plan.harvest_end_date, plan.harvest_date + timedelta(days=3))

    def test_harvest_dates_are_null_without_crop_timing(self):
        crop_without_timing = Crop.objects.create(
            name="Unknown timing",
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=crop_without_timing,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )

        self.assertEqual(plan.planting_date, planting_date)
        self.assertIsNone(plan.harvest_date)
        self.assertIsNone(plan.harvest_end_date)
        self.assertIsNone(plan._get_active_period())

    def test_partial_crop_timing_calculates_only_available_harvest_date(self):
        crop_without_harvest_duration = Crop.objects.create(
            name="Partial timing",
            growth_duration_days=30,
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=crop_without_harvest_duration,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )

        self.assertEqual(plan.harvest_date, planting_date + timedelta(days=30))
        self.assertIsNone(plan.harvest_end_date)
        self.assertIsNone(plan._get_active_period())

    def test_explicit_zero_durations_are_valid_harvest_periods(self):
        crop_with_zero_timing = Crop.objects.create(
            name="Zero timing",
            growth_duration_days=0,
            harvest_duration_days=0,
            project=self.project,
        )
        planting_date = date(2024, 3, 1)
        plan = PlantingPlan.objects.create(
            crop=crop_with_zero_timing,
            bed=self.bed,
            planting_date=planting_date,
            quantity=100,
            project=self.project,
        )

        self.assertEqual(plan.harvest_date, planting_date)
        self.assertEqual(plan.harvest_end_date, planting_date)
        self.assertEqual(plan._get_active_period(), (planting_date, planting_date))

    def test_area_usage_no_bed_dimensions(self):
        """Test that validation is skipped when bed has no dimensions"""
        from django.core.exceptions import ValidationError
        
        bed_no_dims = Bed.objects.create(name="No Dims Bed", field=self.field, project=self.project)
        plan = PlantingPlan(
            crop=self.crop,
            bed=bed_no_dims,
            planting_date=date(2024, 3, 1),
            area_usage_sqm=100.0,  # Large value, but should be allowed
            project=self.project,
        )
        # Should not raise ValidationError since bed has no dimensions
        plan.clean()
        plan.save()



class TaskModelTest(TestCase):
    def setUp(self):
        self.project = Project.objects.create(name='Task Test Project', slug='task-test-project')

    def test_task_creation(self):
        task = Task.objects.create(
            title="Water plants",
            description="Water all beds in field A",
            status="pending",
            project=self.project,
        )
        self.assertEqual(str(task), "Water plants (pending)")
        self.assertEqual(task.status, "pending")


class PublicCropAttributionTest(TestCase):
    """created_by_label must never surface an email, username, or private name (privacy-sensitive);
    it only ever shows the user's explicitly-set public display name, or nothing (anonymous)."""

    def test_label_is_empty_when_no_public_display_name_is_set(self):
        user = User.objects.create_user(
            username='market_gardener_ab12cd34',
            email='real.person@example.com',
            first_name='Real',
            last_name='Person',
        )
        crop = PublicCrop.objects.create(name='Lettuce', created_by=user)

        self.assertEqual(crop.created_by_label, '')

    def test_label_is_the_public_display_name_when_set(self):
        user = User.objects.create_user(username='market_gardener_ab12cd34', email='real.person@example.com')
        PublicProfile.objects.create(user=user, public_display_name='Grüner Hof')
        crop = PublicCrop.objects.create(name='Lettuce', created_by=user)

        self.assertEqual(crop.created_by_label, 'Grüner Hof')
        self.assertNotIn('@', crop.created_by_label)

    def test_label_is_empty_when_no_creator_is_set(self):
        crop = PublicCrop.objects.create(name='Carrot', created_by=None)

        self.assertEqual(crop.created_by_label, '')

    def test_label_is_empty_after_account_deletion(self):
        """A deleted account's public library entries stay without attribution,
        even if a public display name had been set previously (#2307)."""
        user = User.objects.create_user(username='former_user', email='former@example.com')
        PublicProfile.objects.create(user=user, public_display_name='Grüner Hof')
        crop = PublicCrop.objects.create(name='Kale', created_by=user)

        user.delete()
        crop = PublicCrop.objects.get(pk=crop.pk)

        self.assertIsNone(crop.created_by_id)
        self.assertEqual(crop.created_by_label, '')


class CropNormalizedFieldsTest(TestCase):
    """Tests for Crop model normalized fields."""
    def setUp(self):
        self.project = Project.objects.create(name='Crop Normalization Project', slug='crop-normalization-project')
    
    def test_crop_normalized_fields_populated(self):
        """Test that normalized fields are populated on save."""
        crop = Crop.objects.create(
            name="  Tomato  ",
            variety="  Cherry  ",
            growth_duration_days=60,
            harvest_duration_days=30,
            project=self.project,
        )
        
        self.assertEqual(crop.name_normalized, "tomato")
        self.assertEqual(crop.variety_normalized, "cherry")
    
    def test_crop_normalized_empty_variety(self):
        """Test normalized fields with empty variety."""
        crop = Crop.objects.create(
            name="Carrot",
            variety="",
            growth_duration_days=60,
            harvest_duration_days=30,
            project=self.project,
        )
        
        self.assertEqual(crop.name_normalized, "carrot")
        self.assertIsNone(crop.variety_normalized)
    
    def test_crop_unique_constraint(self):
        """Test unique constraint on normalized fields."""
        from django.db import IntegrityError
        
        supplier = Supplier.objects.create(name="Test Supplier", project=self.project)
        
        Crop.objects.create(
            name="Tomato",
            variety="Cherry",
            supplier=supplier,
            growth_duration_days=60,
            harvest_duration_days=30,
            project=self.project,
        )
        
        # Try to create duplicate with same normalized values
        with self.assertRaises(IntegrityError):
            Crop.objects.create(
                name="TOMATO",  # Different case
                variety="cherry",  # Different case
                supplier=supplier,
                growth_duration_days=60,
                harvest_duration_days=30,
                project=self.project,
            )
    
    def test_crop_unique_constraint_different_supplier(self):
        """Test that same crop with different supplier is allowed."""
        supplier1 = Supplier.objects.create(name="Supplier 1", project=self.project)
        supplier2 = Supplier.objects.create(name="Supplier 2", project=self.project)
        
        crop1 = Crop.objects.create(
            name="Tomato",
            variety="Cherry",
            supplier=supplier1,
            growth_duration_days=60,
            harvest_duration_days=30,
            project=self.project,
        )
        
        crop2 = Crop.objects.create(
            name="Tomato",
            variety="Cherry",
            supplier=supplier2,
            growth_duration_days=60,
            harvest_duration_days=30,
            project=self.project,
        )
        
        self.assertNotEqual(crop1.id, crop2.id)


class PublicCropRemovalReasonI18nTest(SimpleTestCase):
    """Every PublicCrop.REMOVAL_REASON_CHOICES value must have a localized UI label (#2529)."""

    def test_all_removal_reasons_have_localized_labels_in_all_languages(self) -> None:
        expected_reasons = {choice[0] for choice in PublicCrop.REMOVAL_REASON_CHOICES}
        locales_dir = settings.BASE_DIR.parent / 'frontend' / 'src' / 'i18n' / 'locales'

        for lang in SUPPORTED_LANGUAGE_CODES:
            bundle_path = locales_dir / lang / 'crops.json'
            bundle = json.loads(bundle_path.read_text(encoding='utf-8'))
            labels = bundle['library']['removeReasons']
            self.assertEqual(
                set(labels.keys()),
                expected_reasons,
                f'library.removeReasons keys mismatch in {lang}/crops.json',
            )
            blank = sorted(
                reason for reason, label in labels.items()
                if not isinstance(label, str) or not label.strip()
            )
            self.assertEqual(
                blank,
                [],
                f'Blank library.removeReasons labels in {lang}/crops.json: {blank}',
            )
