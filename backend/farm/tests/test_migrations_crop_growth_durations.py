from datetime import date
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

FROM = [('farm', '0237_planting_plan_row_area_is_explicit')]
TO = [('farm', '0239_assign_crop_growth_durations')]
BOTH_SOWN_FIRST = (['direct_sowing', 'pre_cultivation'], 'direct_sowing')
BOTH_PLANTED_FIRST = (['pre_cultivation', 'direct_sowing'], 'pre_cultivation')


def _types(value: tuple[list[str], str]) -> dict[str, object]:
    return {'cultivation_types': value[0], 'cultivation_type': value[1]}


@pytest.mark.django_db
class TestCropGrowthDurationsMigration(MigrationTestBase):
    """The one duration goes to the type it was meant for (#3500); plans keep their dates."""

    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        Plan = apps.get_model('farm', 'PlantingPlan')
        project = Project.objects.create(name='Durations', slug='durations')

        def crop(name: str, types: tuple[list[str], str], **values: object) -> int:
            variety = values.pop('variety', '')
            return Crop.objects.create(
                project=project, name=name, name_normalized=name.lower(), variety=variety,
                variety_normalized=variety.lower() or None, **_types(types), **values,
            ).pk

        sown = crop('Sown', (['direct_sowing'], 'direct_sowing'), growth_duration_days=66)
        general = crop('General', BOTH_SOWN_FIRST)
        cls.expected = {
            sown: (None, 66),
            crop('Planted', (['pre_cultivation'], 'pre_cultivation'), growth_duration_days=52):
                (52, None),
            crop('Planted first', BOTH_PLANTED_FIRST, growth_duration_days=52): (52, None),
            crop('Sown first', BOTH_SOWN_FIRST, growth_duration_days=66): (None, 66),
            crop('Without types', ([], ''), growth_duration_days=40): (40, None),
            crop('Zero', (['direct_sowing'], 'direct_sowing'), growth_duration_days=0): (None, 0),
            general: (None, None),
            crop(
                'General', ([], ''), variety='Inheriting', general_crop_id=general,
                growth_duration_days=70,
            ): (None, 70),
            crop(
                'Trashed', (['direct_sowing'], 'direct_sowing'), growth_duration_days=61,
                deleted_at='2026-05-01T00:00:00Z',
            ): (None, 61),
        }
        cls.plan_id = Plan.objects.create(
            project=project, crop_id=sown, planting_date=date(2026, 4, 1),
            cultivation_type='pre_cultivation', harvest_date=date(2026, 6, 6),
        ).pk

    def test_each_duration_belongs_to_one_type_and_plans_keep_their_dates(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')
        Plan = self.new_apps.get_model('farm', 'PlantingPlan')

        stored = {
            pk: durations for pk, *durations in Crop.objects.values_list(
                'pk', 'growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days',
            )
        }

        assert {pk: tuple(stored[pk]) for pk in self.expected} == self.expected
        assert Plan.objects.get(pk=self.plan_id).harvest_date == date(2026, 6, 6)


@pytest.mark.django_db(transaction=True)
class TestCropGrowthDurationsMigrationReverse(MigrationTestBase):
    """Going back keeps the default type's duration, else the only one there is."""

    migrate_from: ClassVar = TO
    migrate_to: ClassVar = FROM

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        project = Project.objects.create(name='Durations back', slug='durations-back')
        rows = (
            (BOTH_SOWN_FIRST, 52, 66, 66),
            (BOTH_PLANTED_FIRST, 52, 66, 52),
            (BOTH_PLANTED_FIRST, None, 66, 66),
            (BOTH_SOWN_FIRST, 52, None, 52),
        )
        cls.expected = {
            Crop.objects.create(
                project=project, name=f'Crop {number}', name_normalized=f'crop {number}',
                growth_duration_pre_cultivation_days=planted,
                growth_duration_direct_sowing_days=sown, **_types(types),
            ).pk: single
            for number, (types, planted, sown, single) in enumerate(rows)
        }

    def test_one_duration_per_crop_remains(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')

        stored = dict(Crop.objects.values_list('pk', 'growth_duration_days'))

        assert {pk: stored[pk] for pk in self.expected} == self.expected
