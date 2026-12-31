"""Migration test for 0237_planting_plan_row_area_is_explicit (#3355)."""

from datetime import date
from decimal import Decimal
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestPlantingPlanRowAreaIsExplicitMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0236_backfill_crop_general_crop')]
    migrate_to: ClassVar = [('farm', '0237_planting_plan_row_area_is_explicit')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Season = apps.get_model('farm', 'Season')
        Crop = apps.get_model('farm', 'Crop')
        PlantingPlan = apps.get_model('farm', 'PlantingPlan')

        project = Project.objects.create(name='Row Area Explicit Migration Farm')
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
            area_usage_sqm=Decimal('24.00'),
            row_count=2,
            row_length_m=Decimal('20.000'),
        ).pk

    def test_existing_row_plan_starts_unmarked_and_keeps_stored_area(self) -> None:
        PlantingPlan = self.new_apps.get_model('farm', 'PlantingPlan')
        plan = PlantingPlan.objects.get(pk=self.plan_id)
        assert not plan.row_area_is_explicit
        assert plan.area_usage_sqm == Decimal('24.00')
        assert plan.row_count == 2
        assert plan.row_length_m == Decimal('20.000')
