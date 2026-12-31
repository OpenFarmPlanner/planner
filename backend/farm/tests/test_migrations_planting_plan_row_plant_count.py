"""Migration test for 0234_planting_plan_row_plant_count (#3407)."""

from datetime import date
from decimal import Decimal
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestPlantingPlanRowPlantCountMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0233_project_scoped_supplier_slug')]
    migrate_to: ClassVar = [('farm', '0234_planting_plan_row_plant_count')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Season = apps.get_model('farm', 'Season')
        Crop = apps.get_model('farm', 'Crop')
        PlantingPlan = apps.get_model('farm', 'PlantingPlan')

        project = Project.objects.create(name='Row Count Migration Farm')
        season = Season.objects.create(
            project=project,
            start_date=date(2026, 1, 1),
            end_date=date(2026, 12, 31),
        )
        crop = Crop.objects.create(
            project=project,
            name='Salat',
            row_spacing_m=0.30,
            distance_within_row_m=0.15,
        )
        cls.plan_id = PlantingPlan.objects.create(
            project=project,
            season=season,
            crop=crop,
            planting_date=date(2026, 4, 1),
            quantity=500,
            area_usage_sqm=Decimal('22.50'),
            row_count=3,
            row_length_m=Decimal('30.000'),
        ).pk

    def test_existing_row_plan_gets_null_row_plant_count_and_keeps_legacy_quantity(self) -> None:
        PlantingPlan = self.new_apps.get_model('farm', 'PlantingPlan')
        plan = PlantingPlan.objects.get(pk=self.plan_id)
        assert plan.row_plant_count is None
        assert plan.quantity == 500
        assert plan.row_count == 3
        assert plan.row_length_m == Decimal('30.000')
