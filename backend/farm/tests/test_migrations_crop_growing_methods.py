from datetime import date
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

FROM = [('farm', '0222_library_change_packages')]
TO = [('farm', '0223_crop_growing_methods')]


@pytest.mark.django_db
class TestCropGrowingMethodsMigration(MigrationTestBase):
    """Adding growing methods (#2912) leaves every existing crop, window and plan as it was."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        Window = apps.get_model('farm', 'CropTimingWindow')
        Plan = apps.get_model('farm', 'PlantingPlan')
        project = Project.objects.create(name='Growing methods', slug='growing-methods')
        onion = Crop.objects.create(
            project=project, name='Onion', name_normalized='onion',
            growth_duration_days=120, harvest_duration_days=14, row_spacing_m=0.25,
        )
        Window.objects.create(
            crop=onion, kind='direct_sowing', unit='decade',
            start_month=3, start_decade=1, end_month=4, end_decade=3,
        )
        cls.crop_id = onion.pk
        cls.plan_id = Plan.objects.create(
            project=project, crop=onion, planting_date=date(2026, 3, 20),
            cultivation_type='direct_sowing', harvest_date=date(2026, 7, 18),
            harvest_end_date=date(2026, 8, 1),
        ).pk

    def test_existing_crops_windows_and_plans_are_unchanged(self):
        Crop = self.new_apps.get_model('farm', 'Crop')
        Window = self.new_apps.get_model('farm', 'CropTimingWindow')
        Plan = self.new_apps.get_model('farm', 'PlantingPlan')
        Method = self.new_apps.get_model('farm', 'CropGrowingMethod')
        assert Crop.objects.values_list(
            'growth_duration_days', 'harvest_duration_days', 'row_spacing_m',
        ).get(pk=self.crop_id) == (120, 14, 0.25)
        assert list(Window.objects.filter(crop_id=self.crop_id).values_list(
            'kind', 'start_month', 'end_month', 'method_id',
        )) == [('direct_sowing', 3, 4, None)]
        assert Plan.objects.values_list(
            'planting_date', 'harvest_date', 'harvest_end_date', 'growing_method_id',
        ).get(pk=self.plan_id) == (date(2026, 3, 20), date(2026, 7, 18), date(2026, 8, 1), None)
        assert not Method.objects.exists()


@pytest.mark.django_db(transaction=True)
class TestCropGrowingMethodsMigrationReverse(MigrationTestBase):
    """The schema-only migration rolls back cleanly, dropping only the methods."""

    migrate_from: ClassVar = TO
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        Method = apps.get_model('farm', 'CropGrowingMethod')
        Window = apps.get_model('farm', 'CropTimingWindow')
        project = Project.objects.create(name='Growing methods back', slug='growing-methods-back')
        onion = Crop.objects.create(project=project, name='Onion', name_normalized='onion')
        method = Method.objects.create(
            crop=onion, name='Seed onion', cultivation_type='direct_sowing',
        )
        Window.objects.create(
            crop=onion, kind='direct_sowing', unit='iso_week', start_week=10, end_week=14,
        )
        Window.objects.create(
            crop=onion, method=method, kind='direct_sowing', unit='iso_week',
            start_week=12, end_week=16,
        )
        cls.crop_id = onion.pk

    def test_reverse_keeps_crop_windows(self):
        apps = self.migrate_to_state(FROM)
        Window = apps.get_model('farm', 'CropTimingWindow')
        # Method windows go with their methods (CASCADE); the crop's stay.
        assert list(Window.objects.filter(crop_id=self.crop_id).values_list(
            'start_week', flat=True,
        )) == [10]
