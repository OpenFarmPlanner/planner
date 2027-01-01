from datetime import date
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

OLD = date(2027, 7, 14)
HARVEST = date(2027, 7, 24)


@pytest.mark.django_db
class TestOutdatedHarvestTasksMigration(MigrationTestBase):
    """Open automatic harvest tasks get the harvest start of their plan (#3455)."""

    migrate_from: ClassVar = [('farm', '0239_assign_crop_growth_durations')]
    migrate_to: ClassVar = [('farm', '0240_move_outdated_harvest_tasks')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Plan = apps.get_model('farm', 'PlantingPlan')
        Task = apps.get_model('farm', 'Task')
        project = apps.get_model('farm', 'Project').objects.create(name='Tasks', slug='tasks')
        crop = apps.get_model('farm', 'Crop').objects.create(
            project=project, name='Beet', name_normalized='beet',
        )

        def task(
            *, planning_type: str = 'single_cycle', harvest: date | None = HARVEST,
            event: str = 'harvest_start', **values: object,
        ) -> int:
            plan = Plan.objects.create(
                project=project, crop=crop, planting_date=date(2027, 4, 15),
                planning_type=planning_type, harvest_date=harvest,
            )
            return Task.objects.create(**{
                'project': project, 'planting_plan': plan, 'title': 'Start', 'origin': 'automatic',
                'source_key': f'plan:{plan.pk}:event:{event}',
                'due_date': OLD, 'calculated_due_date': OLD, **values,
            }).pk

        cls.moved = [task(), task(status='in_progress')]
        cls.kept = [
            task(status='completed'), task(status='cancelled'),
            task(due_date_overridden=True), task(deleted_at='2026-05-01T00:00:00Z'),
            task(suppressed_by_harvest_configuration=True), task(occurrence_index=1),
            task(planning_type='perennial'), task(harvest=None), task(event='sowing'),
            task(origin='template'),
        ]

    def test_only_open_automatic_tasks_of_one_time_plans_move(self) -> None:
        Task = self.new_apps.get_model('farm', 'Task')

        dates = {
            pk: due for pk, *due in Task.objects.values_list(
                'pk', 'due_date', 'calculated_due_date',
            )
        }

        assert [dates[pk] for pk in self.moved] == [[HARVEST, HARVEST]] * len(self.moved)
        assert [dates[pk] for pk in self.kept] == [[OLD, OLD]] * len(self.kept)
