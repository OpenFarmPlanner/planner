from datetime import date
from decimal import Decimal
from typing import ClassVar
from unittest.mock import patch

import pytest
from django.apps.registry import Apps
from django.utils import timezone

from farm.tests.migration_base import MigrationTestBase

FROM = [('farm', '0234_planting_plan_row_plant_count')]
TO = [('farm', '0236_backfill_crop_general_crop')]


@pytest.mark.django_db
class TestCropGeneralCropMigration(MigrationTestBase):
    """Backfill Crop.general_crop and refresh newly inheriting plans (#3387)."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        CropSpecies = apps.get_model('crops', 'CropSpecies')
        Crop = apps.get_model('farm', 'Crop')
        Location = apps.get_model('farm', 'Location')
        Field = apps.get_model('farm', 'Field')
        Bed = apps.get_model('farm', 'Bed')
        PlantingPlan = apps.get_model('farm', 'PlantingPlan')

        project = Project.objects.create(name='Backfill Farm', slug='backfill-farm')
        cls.project_id = project.pk

        location = Location.objects.create(project=project, name='Main Site')
        field = Field.objects.create(project=project, location=location, name='Field 1')
        bed = Bed.objects.create(
            project=project, field=field, name='Bed 1',
            length_m=Decimal('10.00'), width_m=Decimal('1.00'),
        )

        # 1. Multiple general crops for the same species (#3013): lowest ID wins.
        species_leek = CropSpecies.objects.create(
            name='MigrationTest Leek', name_normalized='migrationtest leek',
        )
        cls.leek_first_id = Crop.objects.create(
            project=project, name='Lauch', name_normalized='lauch',
            variety='', variety_normalized=None, crop_species=species_leek,
            growth_duration_days=100, harvest_duration_days=20,
        ).pk
        cls.leek_second_id = Crop.objects.create(
            project=project, name='Porree', name_normalized='porree',
            variety='', variety_normalized=None, crop_species=species_leek,
            growth_duration_days=140, harvest_duration_days=30,
        ).pk
        cls.leek_variety_id = Crop.objects.create(
            project=project, name='Porree', name_normalized='porree',
            variety='Avano', variety_normalized='avano', crop_species=species_leek,
        ).pk

        # 2. Species-less general crop and varieties matching by normalized name.
        cls.free_general_id = Crop.objects.create(
            project=project, name='Mangold', name_normalized='mangold',
            variety='', variety_normalized=None,
            growth_duration_days=50, harvest_duration_days=30,
            cultivation_type='direct_sowing', cultivation_types=['direct_sowing'],
        ).pk
        cls.free_variety_id = Crop.objects.create(
            project=project, name='mangold', name_normalized='mangold',
            variety='Bright Lights', variety_normalized='bright lights',
            growth_duration_days=None, harvest_duration_days=None,
        ).pk
        cls.own_duration_variety_id = Crop.objects.create(
            project=project, name='Mangold', name_normalized='mangold',
            variety='Lucullus', variety_normalized='lucullus',
            growth_duration_days=65, harvest_duration_days=None,
        ).pk

        # 3. Orphan variety with no general crop -> migration creates one.
        cls.orphan_variety_id = Crop.objects.create(
            project=project, name='Spezialkohl', name_normalized='spezialkohl',
            variety='Früh', variety_normalized='früh',
        ).pk

        # 4. Name collision: general crop belongs to another species -> stays unlinked.
        species_a = CropSpecies.objects.create(
            name='MigrationTest Species A', name_normalized='migrationtest species a',
        )
        species_b = CropSpecies.objects.create(
            name='MigrationTest Species B', name_normalized='migrationtest species b',
        )
        cls.collision_general_id = Crop.objects.create(
            project=project, name='Salat', name_normalized='salat',
            variety='', variety_normalized=None, crop_species=species_a,
            growth_duration_days=40, harvest_duration_days=10,
        ).pk
        cls.collision_variety_id = Crop.objects.create(
            project=project, name='Salat', name_normalized='salat',
            variety='Endivie Gelb', variety_normalized='endivie gelb',
            crop_species=species_b,
        ).pk

        # 5. Soft-deleted variety with no general crop must NOT create a new general crop.
        cls.deleted_orphan_id = Crop.objects.create(
            project=project, name='Archivkultur', name_normalized='archivkultur',
            variety='Alt', variety_normalized='alt',
            deleted_at=timezone.now(),
        ).pk

        # 6. Plans on the same bed: refreshing the newly inheriting variety's plan
        #    reveals an overlap with an existing plan, must not fail or alter the other plan.
        cls.refreshed_plan_id = PlantingPlan.objects.create(
            project=project, crop_id=cls.free_variety_id, bed=bed,
            planting_date=date(2026, 4, 1), quantity=20,
            area_usage_sqm=Decimal('10.00'),
            harvest_date=None, harvest_end_date=None,
            operational_start_date=date(2026, 4, 1),
            operational_harvest_start_date=None,
            operational_harvest_end_date=None,
        ).pk
        cls.other_overlapping_plan_id = PlantingPlan.objects.create(
            project=project, crop_id=cls.collision_general_id, bed=bed,
            planting_date=date(2026, 5, 1), quantity=20,
            area_usage_sqm=Decimal('10.00'),
            harvest_date=date(2026, 6, 10),
            harvest_end_date=date(2026, 6, 20),
            operational_start_date=date(2026, 5, 1),
            operational_harvest_start_date=date(2026, 6, 10),
            operational_harvest_end_date=date(2026, 6, 20),
        ).pk
        cls.explicit_plan_id = PlantingPlan.objects.create(
            project=project, crop_id=cls.free_variety_id, bed=bed,
            planting_date=date(2026, 4, 1), quantity=10,
            harvest_date=date(2026, 7, 1), harvest_date_is_explicit=True,
            harvest_end_date=date(2026, 7, 15), harvest_end_date_is_explicit=True,
            operational_start_date=date(2026, 4, 1),
            operational_harvest_start_date=date(2026, 7, 1),
            operational_harvest_end_date=date(2026, 7, 15),
        ).pk
        cls.own_duration_plan_id = PlantingPlan.objects.create(
            project=project, crop_id=cls.own_duration_variety_id, bed=bed,
            planting_date=date(2026, 4, 1), quantity=10,
            harvest_date=date(2026, 6, 5), harvest_end_date=None,
            operational_start_date=date(2026, 4, 1),
            operational_harvest_start_date=date(2026, 6, 5),
            operational_harvest_end_date=None,
        ).pk

    def test_backfill_links_varieties_and_refreshes_plans(self):
        Crop = self.new_apps.get_model('farm', 'Crop')
        PlantingPlan = self.new_apps.get_model('farm', 'PlantingPlan')

        # Step 1: lowest-ID general crop for species (#3013) wins over same-name second general.
        leek_variety = Crop.objects.get(pk=self.leek_variety_id)
        assert leek_variety.general_crop_id == self.leek_first_id

        # Step 2: species-less varieties match general crop by normalized name.
        free_variety = Crop.objects.get(pk=self.free_variety_id)
        assert free_variety.general_crop_id == self.free_general_id
        own_variety = Crop.objects.get(pk=self.own_duration_variety_id)
        assert own_variety.general_crop_id == self.free_general_id

        # Step 3: missing general crop is created for active orphan variety.
        orphan = Crop.objects.get(pk=self.orphan_variety_id)
        assert orphan.general_crop_id is not None
        created_general = Crop.objects.get(pk=orphan.general_crop_id)
        assert created_general.name == 'Spezialkohl'
        assert created_general.variety == ''
        assert created_general.variety_normalized is None
        assert created_general.general_crop_id is None

        # Name collision with another species stays unlinked (no duplicate general crop).
        collision_variety = Crop.objects.get(pk=self.collision_variety_id)
        assert collision_variety.general_crop_id is None

        # Soft-deleted orphan does not create a new general crop.
        deleted_orphan = Crop.objects.get(pk=self.deleted_orphan_id)
        assert deleted_orphan.general_crop_id is None
        assert not Crop.objects.filter(
            project_id=self.project_id, name_normalized='archivkultur',
            variety_normalized__isnull=True,
        ).exists()

        # Newly inheriting plan dates are refreshed (50d growth + 30d harvest from 2026-04-01).
        refreshed = PlantingPlan.objects.get(pk=self.refreshed_plan_id)
        assert refreshed.harvest_date == date(2026, 5, 21)
        assert refreshed.harvest_end_date == date(2026, 6, 20)
        assert refreshed.operational_harvest_start_date == date(2026, 5, 21)
        assert refreshed.operational_harvest_end_date == date(2026, 6, 20)

        # Overlapping plan on the same bed is completely untouched.
        other = PlantingPlan.objects.get(pk=self.other_overlapping_plan_id)
        assert other.harvest_date == date(2026, 6, 10)
        assert other.harvest_end_date == date(2026, 6, 20)

        # User-fixed explicit harvest dates stay untouched.
        explicit = PlantingPlan.objects.get(pk=self.explicit_plan_id)
        assert explicit.harvest_date == date(2026, 7, 1)
        assert explicit.harvest_end_date == date(2026, 7, 15)
        assert explicit.operational_harvest_start_date == date(2026, 7, 1)
        assert explicit.operational_harvest_end_date == date(2026, 7, 15)

        # Own growth_duration_days (65d) is kept while missing harvest_duration_days (30d) inherits.
        own_plan = PlantingPlan.objects.get(pk=self.own_duration_plan_id)
        assert own_plan.harvest_date == date(2026, 6, 5)
        assert own_plan.harvest_end_date == date(2026, 7, 5)
        assert own_plan.operational_harvest_start_date == date(2026, 6, 5)
        assert own_plan.operational_harvest_end_date == date(2026, 7, 5)


@pytest.mark.django_db(transaction=True)
class TestCropGeneralCropMigrationReverseAndCollisions(MigrationTestBase):
    """Reverse migration clears links and drops the column; collisions are logged."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = FROM

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        CropSpecies = apps.get_model('crops', 'CropSpecies')
        Crop = apps.get_model('farm', 'Crop')

        project = Project.objects.create(name='Reverse Farm', slug='reverse-farm')
        species_a = CropSpecies.objects.create(
            name='MigrationTest Reverse A', name_normalized='migrationtest reverse a',
        )
        species_b = CropSpecies.objects.create(
            name='MigrationTest Reverse B', name_normalized='migrationtest reverse b',
        )
        Crop.objects.create(
            project=project, name='Kohl', name_normalized='kohl',
            variety='', variety_normalized=None, crop_species=species_a,
        )
        Crop.objects.create(
            project=project, name='Kohl', name_normalized='kohl',
            variety='Rübstiel', variety_normalized='rübstiel', crop_species=species_b,
        )
        cls.orphan_id = Crop.objects.create(
            project=project, name='Neu', name_normalized='neu',
            variety='Test', variety_normalized='test',
        ).pk

    def test_logs_collision_and_reverses_cleanly(self):
        import importlib

        migration_module = importlib.import_module(
            'farm.migrations.0236_backfill_crop_general_crop',
        )
        with patch.object(migration_module.logger, 'warning') as mock_warning:
            apps = self.migrate_to_state(TO)
            Crop = apps.get_model('farm', 'Crop')
            assert Crop.objects.get(pk=self.orphan_id).general_crop_id is not None
            mock_warning.assert_called_once()
            assert mock_warning.call_args[0][1] == 1

        reverted_apps = self.migrate_to_state(FROM)
        RevertedCrop = reverted_apps.get_model('farm', 'Crop')
        assert not hasattr(RevertedCrop, 'general_crop')
        assert RevertedCrop.objects.filter(pk=self.orphan_id).exists()
