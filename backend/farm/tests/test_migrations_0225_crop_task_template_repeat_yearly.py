"""Migration 0225: yearly task template fields and constraints."""

from typing import ClassVar

import pytest
from django.apps.registry import Apps
from django.db import IntegrityError, transaction

from farm.tests.migration_base import MigrationTestBase, migrate_to_leaf_nodes, migrate_to_state

FROM: list[tuple[str, str]] = [('farm', '0224_retire_agent_login')]
TO: list[tuple[str, str]] = [('farm', '0225_crop_task_template_repeat_yearly')]


@pytest.mark.django_db
class TestCropTaskTemplateRepeatYearlyMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        CropTaskTemplate = apps.get_model('farm', 'CropTaskTemplate')
        project = Project.objects.create(name='Yearly migration', slug='yearly-migration')
        crop = Crop.objects.create(project=project, name='Blackberry')
        cls.existing_id = CropTaskTemplate.objects.create(
            project=project,
            crop=crop,
            title='Legacy pruning',
            reference_event='planting',
            day_offset=14,
        ).pk
        cls.project_id = project.pk
        cls.crop_id = crop.pk

    def test_existing_templates_default_and_constraints_hold(self) -> None:
        CropTaskTemplate = self.new_apps.get_model('farm', 'CropTaskTemplate')
        existing = CropTaskTemplate.objects.get(pk=self.existing_id)
        assert not existing.repeat_yearly
        assert existing.calendar_month_day == ''

        yearly = CropTaskTemplate.objects.create(
            project_id=self.project_id,
            crop_id=self.crop_id,
            title='Winter pruning',
            reference_event='calendar_date',
            day_offset=0,
            repeat_yearly=True,
            calendar_month_day='02-15',
        )
        assert yearly.repeat_yearly is True
        assert yearly.calendar_month_day == '02-15'

        with pytest.raises(IntegrityError), transaction.atomic():
            CropTaskTemplate.objects.create(
                project_id=self.project_id,
                crop_id=self.crop_id,
                title='Invalid both modes',
                reference_event='planting',
                repeat_yearly=True,
                repeat_interval_days=7,
            )

        with pytest.raises(IntegrityError), transaction.atomic():
            CropTaskTemplate.objects.create(
                project_id=self.project_id,
                crop_id=self.crop_id,
                title='Invalid calendar date without yearly',
                reference_event='calendar_date',
                repeat_yearly=False,
                calendar_month_day='02-15',
            )


@pytest.mark.django_db(transaction=True)
class TestCropTaskTemplateRepeatYearlyRollback:
    def test_reverse_drops_new_fields_and_preserves_existing_templates(self) -> None:
        old_apps = migrate_to_state(FROM)
        try:
            Project = old_apps.get_model('farm', 'Project')
            Crop = old_apps.get_model('farm', 'Crop')
            OldTemplate = old_apps.get_model('farm', 'CropTaskTemplate')
            project = Project.objects.create(name='Yearly rollback', slug='yearly-rollback')
            crop = Crop.objects.create(project=project, name='Raspberry')
            legacy = OldTemplate.objects.create(
                project=project, crop=crop, title='Keep me',
                reference_event='planting', day_offset=3,
            )
            new_apps = migrate_to_state(TO)
            NewTemplate = new_apps.get_model('farm', 'CropTaskTemplate')
            migrated = NewTemplate.objects.get(pk=legacy.pk)
            assert migrated.repeat_yearly is False
            assert migrated.calendar_month_day == ''

            rolled_back_apps = migrate_to_state(FROM)
            RolledBackTemplate = rolled_back_apps.get_model('farm', 'CropTaskTemplate')
            assert RolledBackTemplate.objects.filter(pk=legacy.pk).exists()
            assert not hasattr(RolledBackTemplate, 'repeat_yearly')
        finally:
            migrate_to_leaf_nodes()
