from datetime import date
from typing import ClassVar

import pytest
from django.apps.registry import Apps
from django.utils import timezone

from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0206_planning_type')]
TO: list[tuple[str, str]] = [('farm', '0207_backfill_planning_type')]


def _seed(cls: type, apps: Apps) -> None:
    Project = apps.get_model('farm', 'Project')
    Crop = apps.get_model('farm', 'Crop')
    Plan = apps.get_model('farm', 'PlantingPlan')
    Season = apps.get_model('farm', 'Season')
    PublicCrop = apps.get_model('farm', 'PublicCrop')
    Species = apps.get_model('crops', 'CropSpecies')

    project = Project.objects.create(name='Planning types', slug='planning-types-backfill')
    season = Season.objects.create(
        project=project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
    )
    old_season = Season.objects.create(
        project=project, start_date=date(2019, 1, 1), end_date=date(2019, 12, 31),
    )

    def species(name: str):
        return Species.objects.create(name=name, name_normalized=name.lower())

    def crop(name: str, life_cycle: str = '', *, variety: str = '', **fields):
        return Crop.objects.create(
            project=project, name=name, name_normalized=name.lower(), life_cycle=life_cycle,
            variety=variety, variety_normalized=variety.lower(), **fields,
        )

    def plan(crop_row, **fields) -> int:
        fields.setdefault('planting_date', date(2026, 4, 1))
        return Plan.objects.create(
            project=project, season=fields.pop('season', season), crop=crop_row, **fields,
        ).pk

    asparagus = species('Backfill asparagus')
    apple = species('Backfill apple')

    cls.crops = {
        'annual': crop('Backfill lettuce', 'annual'),
        'biennial': crop('Backfill parsley', 'biennial'),
        'perennial': crop('Backfill rhubarb', 'perennial', standing_time_years=8),
        'blank': crop('Backfill beans'),
        'general': crop('Backfill asparagus', 'perennial', crop_species=asparagus),
        # A second varietyless row with a higher primary key is not the Kultur.
        'later_general': crop('Backfill asparagus green', 'annual', crop_species=asparagus),
        'inherited': crop('Backfill asparagus', variety='Purple', crop_species=asparagus),
        'own_annual': crop('Backfill asparagus', 'annual', variety='Early', crop_species=asparagus),
        'archived_general': crop(
            'Backfill apple', 'perennial', crop_species=apple, deleted_at=timezone.now(),
        ),
        'orphan': crop('Backfill apple', variety='Topaz', crop_species=apple),
        'no_species': crop('Backfill loose', variety='Loose'),
        'archived_perennial': crop(
            'Backfill currant', 'perennial', deleted_at=timezone.now(),
        ),
    }
    cls.plans = {
        'annual': plan(cls.crops['annual']),
        'biennial': plan(cls.crops['biennial']),
        'perennial': plan(cls.crops['perennial'], clearing_date=date(2034, 4, 1)),
        'blank': plan(cls.crops['blank']),
        'general': plan(cls.crops['general'], clearing_date=date(2036, 4, 1)),
        'inherited': plan(cls.crops['inherited'], clearing_date=date(2036, 4, 1)),
        'own_annual': plan(cls.crops['own_annual']),
        # Removal date set while the crop was perennial, crop later made annual.
        'hybrid': plan(cls.crops['annual'], clearing_date=date(2031, 4, 1)),
        'orphan': plan(cls.crops['orphan']),
        'no_species': plan(cls.crops['no_species']),
        'archived_perennial': plan(cls.crops['archived_perennial']),
        # #2700: established before its first season, with only an actual start.
        'actual_only': plan(
            cls.crops['perennial'], planting_date=None,
            actual_transplanting_date=date(2006, 1, 1), cultivation_type='purchased_transplant',
            clearing_date=date(2026, 1, 1),
        ),
        'historical': plan(
            cls.crops['perennial'], season=old_season, planting_date=date(2019, 3, 1),
            clearing_date=date(2027, 3, 1),
        ),
    }

    def public(name: str, life_cycle: str):
        return PublicCrop.objects.create(
            name=name, name_normalized=name.lower(), variety='', variety_normalized='',
            status='published', life_cycle=life_cycle,
        ).pk

    cls.public = {
        'perennial': public('Backfill public rhubarb', 'perennial'),
        'annual': public('Backfill public lettuce', 'annual'),
        'biennial': public('Backfill public parsley', 'biennial'),
        'blank': public('Backfill public beans', ''),
    }


@pytest.mark.django_db
class TestBackfillPlanningTypeMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_plans_store_the_effective_pre_change_life_cycle(self) -> None:
        Plan = self.new_apps.get_model('farm', 'PlantingPlan')
        stored = dict(
            Plan.objects.filter(pk__in=self.plans.values()).values_list('pk', 'planning_type'),
        )
        expected = {
            'annual': 'single_cycle',
            'biennial': 'single_cycle',
            'perennial': 'perennial',
            'blank': 'single_cycle',
            'general': 'perennial',
            # A Sorte without its own life cycle used its Kultur's (lowest pk).
            'inherited': 'perennial',
            'own_annual': 'single_cycle',
            'hybrid': 'single_cycle',
            # An archived Kultur was never inherited from.
            'orphan': 'single_cycle',
            'no_species': 'single_cycle',
            # Plans keep pointing at an archived crop and keep its value.
            'archived_perennial': 'perennial',
            'actual_only': 'perennial',
            'historical': 'perennial',
        }
        assert {key: stored[pk] for key, pk in self.plans.items()} == expected

    def test_a_non_perennial_plan_keeps_its_removal_date(self) -> None:
        Plan = self.new_apps.get_model('farm', 'PlantingPlan')
        hybrid = Plan.objects.get(pk=self.plans['hybrid'])
        assert (hybrid.planning_type, hybrid.clearing_date) == ('single_cycle', date(2031, 4, 1))

    def test_crop_defaults_copy_each_rows_own_life_cycle(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')
        stored = dict(
            Crop.objects.filter(pk__in=[crop.pk for crop in self.crops.values()])
            .values_list('pk', 'planning_type'),
        )
        result = {key: stored[crop.pk] for key, crop in self.crops.items()}
        assert result == {
            'annual': 'single_cycle',
            'biennial': 'single_cycle',
            'perennial': 'perennial',
            'blank': '',
            'general': 'perennial',
            'later_general': 'single_cycle',
            # Blank keeps inheriting the Kultur's default, as the life cycle did.
            'inherited': '',
            'own_annual': 'single_cycle',
            'archived_general': 'perennial',
            'orphan': '',
            'no_species': '',
            'archived_perennial': 'perennial',
        }
        life_cycles = dict(Crop.objects.filter(
            pk__in=[crop.pk for crop in self.crops.values()],
        ).values_list('pk', 'life_cycle'))
        assert life_cycles[self.crops['biennial'].pk] == 'biennial'

    def test_library_recommendations_copy_the_entry_life_cycle(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        stored = dict(PublicCrop.objects.filter(
            pk__in=self.public.values(),
        ).values_list('pk', 'recommended_planning_type'))
        assert {key: stored[pk] for key, pk in self.public.items()} == {
            'perennial': 'perennial',
            'annual': 'single_cycle',
            'biennial': 'single_cycle',
            'blank': '',
        }


@pytest.mark.django_db(transaction=True)
class TestBackfillPlanningTypeReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_reverse_resets_the_stored_types(self) -> None:
        apps = self.migrate_to_state(FROM)
        Plan = apps.get_model('farm', 'PlantingPlan')
        Crop = apps.get_model('farm', 'Crop')
        plan_types = Plan.objects.filter(pk__in=self.plans.values()).values_list(
            'planning_type', flat=True,
        )
        assert set(plan_types) == {'single_cycle'}
        crop_ids = [crop.pk for crop in self.crops.values()]
        crop_types = Crop._base_manager.filter(pk__in=crop_ids).values_list(
            'planning_type', flat=True,
        )
        assert set(crop_types) == {''}
