from datetime import date
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestPlantingPlanOperationalDatesMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0194_public_crop_change_proposal_group_decisions')]
    migrate_to: ClassVar = [('farm', '0195_planting_plan_operational_dates')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        Plan = apps.get_model('farm', 'PlantingPlan')
        species = apps.get_model('crops', 'CropSpecies').objects.create(
            name='Operational migration lettuce', name_normalized='operational migration lettuce',
        )
        project = Project.objects.create(name='Operational dates', slug='operational-dates')
        lettuce = Crop.objects.create(
            project=project, name='Lettuce', name_normalized='lettuce',
            growth_duration_days=60, harvest_duration_days=10,
        )
        Crop.objects.create(
            project=project, name='Kale', name_normalized='kale', crop_species=species,
            variety='', variety_normalized='', cultivation_type='pre_cultivation',
            growth_duration_days=50, harvest_duration_days=20,
        )
        variety = Crop.objects.create(
            project=project, name='Kale', name_normalized='kale', crop_species=species,
            variety='Nero', variety_normalized='nero',
        )

        def plan(crop=lettuce, **fields):
            return Plan.objects.create(project=project, crop=crop, **fields).pk

        planned_harvest = {'harvest_date': date(2026, 6, 1), 'harvest_end_date': date(2026, 6, 20)}
        cls.planned = plan(planting_date=date(2026, 4, 1), **planned_harvest)
        cls.actual_only = plan(
            cultivation_type='direct_sowing', actual_sowing_date=date(2026, 4, 5),
        )
        cls.later = plan(
            cultivation_type='pre_cultivation', planting_date=date(2026, 4, 1),
            actual_transplanting_date=date(2026, 4, 11), **planned_harvest,
        )
        cls.nursery = plan(
            cultivation_type='pre_cultivation', actual_propagation_start_date=date(2026, 3, 1),
            actual_sowing_date=date(2026, 3, 1),
        )
        cls.inherited = plan(crop=variety, actual_transplanting_date=date(2026, 5, 1))
        cls.harvested = plan(
            planting_date=date(2026, 4, 1), actual_harvest_start_date=date(2026, 6, 5),
            recorded_harvest_end_date=date(2026, 6, 25), **planned_harvest,
        )
        cls.undated = plan()

    def operational(self, pk: int) -> tuple[date | None, date | None, date | None]:
        return self.new_apps.get_model('farm', 'PlantingPlan').objects.values_list(
            'operational_start_date', 'operational_harvest_start_date',
            'operational_harvest_end_date',
        ).get(pk=pk)

    def test_planned_plans_copy_their_planned_schedule(self):
        assert self.operational(self.planned) == (
            date(2026, 4, 1), date(2026, 6, 1), date(2026, 6, 20),
        )
        assert self.operational(self.undated) == (None, None, None)

    def test_recorded_field_starts_drive_the_schedule_without_touching_planned_dates(self):
        assert self.operational(self.actual_only) == (
            date(2026, 4, 5), date(2026, 6, 4), date(2026, 6, 14),
        )
        assert self.operational(self.later) == (
            date(2026, 4, 11), date(2026, 6, 11), date(2026, 6, 30),
        )
        planned = self.new_apps.get_model('farm', 'PlantingPlan').objects.values_list(
            'planting_date', 'harvest_date', 'harvest_end_date',
        ).get(pk=self.later)
        assert planned == (date(2026, 4, 1), date(2026, 6, 1), date(2026, 6, 20))

    def test_nursery_sowing_alone_stays_undated(self):
        assert self.operational(self.nursery) == (None, None, None)

    def test_a_variety_inherits_cultivation_and_durations_from_its_general_crop(self):
        assert self.operational(self.inherited) == (
            date(2026, 5, 1), date(2026, 6, 20), date(2026, 7, 10),
        )

    def test_recorded_harvest_dates_replace_the_estimate(self):
        assert self.operational(self.harvested) == (
            date(2026, 4, 1), date(2026, 6, 5), date(2026, 6, 25),
        )
