from typing import ClassVar

import pytest
from django.apps.registry import Apps

from crops.plant_families import LEGACY_PLANT_FAMILY_NAMES, VASCULAR_PLANT_FAMILY_DATA
from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestVascularPlantFamiliesMigration(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [('crops', '0022_crop_species_eppo_code')]
    migrate_to: ClassVar[list[tuple[str, str]]] = [
        ('crops', '0023_expand_vascular_plant_families'),
    ]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        PlantFamily = apps.get_model('crops', 'PlantFamily')
        PlantFamilyTranslation = apps.get_model('crops', 'PlantFamilyTranslation')

        # Simulate an upgraded pre-2359 database with the original 16 families,
        # only de/en labels, and admin-customized rotation default + label.
        PlantFamily.objects.exclude(botanical_name__in=LEGACY_PLANT_FAMILY_NAMES).delete()
        PlantFamilyTranslation.objects.exclude(language_code__in=('de', 'en')).delete()

        brassicaceae = PlantFamily.objects.get(pk='Brassicaceae')
        brassicaceae.default_rotation_break_years = 5
        brassicaceae.save(update_fields=['default_rotation_break_years'])

        PlantFamilyTranslation.objects.filter(
            family_id='Solanaceae', language_code='de'
        ).update(name='Eigene Nachtschatten')

    def test_populates_all_vascular_families_and_preserves_existing_metadata(self) -> None:
        PlantFamily = self.new_apps.get_model('crops', 'PlantFamily')
        PlantFamilyTranslation = self.new_apps.get_model('crops', 'PlantFamilyTranslation')

        assert PlantFamily.objects.count() == len(VASCULAR_PLANT_FAMILY_DATA)
        for required in (
            'Aizoaceae',
            'Portulacaceae',
            'Rosaceae',
            'Polypodiaceae',
            'Pteridaceae',
            'Dryopteridaceae',
            'Equisetaceae',
            'Lycopodiaceae',
            'Pinaceae',
            'Ginkgoaceae',
            'Cycadaceae',
        ):
            family = PlantFamily.objects.get(pk=required)
            assert family.default_rotation_break_years is None

        # Existing customized rotation default and translation were preserved.
        assert PlantFamily.objects.get(pk='Brassicaceae').default_rotation_break_years == 5
        assert (
            PlantFamilyTranslation.objects.get(family_id='Solanaceae', language_code='de').name
            == 'Eigene Nachtschatten'
        )
        # Missing locales on legacy and new families were populated.
        assert (
            PlantFamilyTranslation.objects.get(family_id='Brassicaceae', language_code='nl').name
            == 'Kruisbloemenfamilie'
        )
        assert (
            PlantFamilyTranslation.objects.get(family_id='Aizoaceae', language_code='nl').name
            == 'IJskruidfamilie'
        )


@pytest.mark.django_db(transaction=True)
class TestVascularPlantFamiliesMigrationReversibility(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [('crops', '0022_crop_species_eppo_code')]
    migrate_to: ClassVar[list[tuple[str, str]] | None] = None

    def test_reverse_keeps_referenced_new_families_and_migrates_forward_again(self) -> None:
        Project = self.new_apps.get_model('farm', 'Project')
        Crop = self.new_apps.get_model('farm', 'Crop')
        project = Project.objects.create(name='Migration Farm', slug='migration-farm-2359')
        spinach = Crop.objects.create(
            project=project,
            name='Neuseeländer Spinat',
            name_normalized='neuseeländer spinat',
            crop_family_id='Aizoaceae',
        )
        cabbage = Crop.objects.create(
            project=project,
            name='Kohl',
            name_normalized='kohl',
            crop_family_id='Brassicaceae',
        )

        reverted_apps = self.migrate_to_state([('crops', '0022_crop_species_eppo_code')])
        RevertedFamily = reverted_apps.get_model('crops', 'PlantFamily')
        assert RevertedFamily.objects.filter(pk='Aizoaceae').exists()
        assert RevertedFamily.objects.filter(pk='Brassicaceae').exists()
        assert not RevertedFamily.objects.filter(pk='Portulacaceae').exists()

        restored_apps = self.migrate_to_state([('crops', '0023_expand_vascular_plant_families')])
        RestoredFamily = restored_apps.get_model('crops', 'PlantFamily')
        assert RestoredFamily.objects.count() == len(VASCULAR_PLANT_FAMILY_DATA)
        assert RestoredFamily.objects.filter(pk='Portulacaceae').exists()

        # Verify crop links stayed intact across reverse + forward.
        leaf_apps = self.migrate_to_state(None)
        LeafCrop = leaf_apps.get_model('farm', 'Crop')
        assert LeafCrop.objects.get(pk=spinach.pk).crop_family_id == 'Aizoaceae'
        assert LeafCrop.objects.get(pk=cabbage.pk).crop_family_id == 'Brassicaceae'
