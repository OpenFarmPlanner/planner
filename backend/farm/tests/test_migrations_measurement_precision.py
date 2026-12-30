"""Raising the stored precision of measurements changes no recorded value (#3231)."""

from datetime import date
from decimal import Decimal
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0230_contribution_internal_notes')]
TO: list[tuple[str, str]] = [('farm', '0232_measurement_precision')]

# The smallest, typical and largest values of the old columns, as they read before.
PLAN_VALUES: tuple[dict[str, str | None], ...] = (
    {'area_usage_sqm': '0.01', 'row_length_m': '0.001', 'row_spacing_m': '0.001'},
    {'area_usage_sqm': '12.50', 'row_length_m': '25.000', 'row_spacing_m': '0.255'},
    {'area_usage_sqm': '99999999.99', 'row_length_m': '99999.999', 'row_spacing_m': '999.999'},
    {'area_usage_sqm': None, 'row_length_m': None, 'row_spacing_m': None},
)
BED_AREAS: tuple[str | None, ...] = ('0.1', '19.2', '999999999.9', None)


def _seed(cls: type, apps: Apps) -> None:
    project = apps.get_model('farm', 'Project').objects.create(
        name='Precision migration', slug='measurement-precision-migration',
    )
    location = apps.get_model('farm', 'Location').objects.create(project=project, name='Location')
    field = apps.get_model('farm', 'Field').objects.create(
        project=project, location=location, name='Parcel', area_sqm=Decimal('100.5'),
    )
    Bed = apps.get_model('farm', 'Bed')
    beds = [
        Bed.objects.create(project=project, field=field, name=f'Bed {index}', area_sqm=area)
        for index, area in enumerate(BED_AREAS)
    ]
    crop = apps.get_model('farm', 'Crop').objects.create(
        project=project, name='Crop', name_normalized='crop', variety='',
        estimated_canopy_diameter_m=Decimal('3.80'),
    )
    season = apps.get_model('farm', 'Season').objects.create(
        project=project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
    )
    Plan = apps.get_model('farm', 'PlantingPlan')
    plans = [
        Plan.objects.create(
            project=project, season=season, crop=crop, bed=beds[1],
            planting_date=date(2026, 5, 1), **values,
        )
        for values in PLAN_VALUES
    ]
    harvest = apps.get_model('farm', 'HarvestRecord').objects.create(
        project=project, crop=crop, date=date(2026, 7, 1),
        quantity=Decimal('999999999.999'), unit='kg',
    )
    cls.project_id, cls.harvest_id = project.pk, harvest.pk
    cls.bed_ids, cls.plan_ids = [bed.pk for bed in beds], [plan.pk for plan in plans]


def _assert_unchanged(cls: type, apps: Apps) -> None:
    Bed, Plan = apps.get_model('farm', 'Bed'), apps.get_model('farm', 'PlantingPlan')
    for pk, area in zip(cls.bed_ids, BED_AREAS, strict=True):
        stored = Bed.objects.get(pk=pk).area_sqm
        assert (stored if stored is None else str(stored)) == area
    for pk, values in zip(cls.plan_ids, PLAN_VALUES, strict=True):
        row = Plan.objects.values(*values).get(pk=pk)
        assert {key: value if value is None else str(value) for key, value in row.items()} == values
    harvest = apps.get_model('farm', 'HarvestRecord').objects.get(pk=cls.harvest_id)
    assert str(harvest.quantity) == '999999999.999'


@pytest.mark.django_db
class TestMeasurementPrecisionMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_existing_values_read_as_before(self) -> None:
        _assert_unchanged(type(self), self.new_apps)

    def test_existing_projects_stay_metric(self) -> None:
        project = self.new_apps.get_model('farm', 'Project').objects.get(pk=self.project_id)
        assert project.unit_system == 'metric'


@pytest.mark.django_db(transaction=True)
class TestMeasurementPrecisionMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_reversing_keeps_the_values(self) -> None:
        _assert_unchanged(type(self), self.migrate_to_state(FROM))
