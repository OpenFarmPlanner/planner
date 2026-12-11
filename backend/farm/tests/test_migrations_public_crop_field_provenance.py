"""Migration test for 0202_public_crop_field_provenance (#2418)."""

from __future__ import annotations

from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


def _seed_entries(apps: Apps) -> dict[str, int]:
    CropSpecies = apps.get_model('crops', 'CropSpecies')
    CropSpeciesTranslation = apps.get_model('crops', 'CropSpeciesTranslation')
    Crop = apps.get_model('farm', 'Crop')
    Project = apps.get_model('farm', 'Project')
    PublicCrop = apps.get_model('farm', 'PublicCrop')
    PublicCropRevision = apps.get_model('farm', 'PublicCropRevision')

    spinach_species, _ = CropSpecies.objects.get_or_create(
        name_normalized='spinat',
        defaults={'name': 'Spinat', 'status': 'published'},
    )
    CropSpeciesTranslation.objects.get_or_create(
        species=spinach_species,
        language_code='de',
        defaults={'common_name': 'Spinat', 'common_name_normalized': 'spinat'},
    )
    CropSpeciesTranslation.objects.get_or_create(
        species=spinach_species,
        language_code='en',
        defaults={'common_name': 'Spinach', 'common_name_normalized': 'spinach'},
    )
    PublicCrop.objects.filter(crop_species=spinach_species).delete()

    # Published general Spinach matching crop-data researched values + unverified fields.
    spinach_general = PublicCrop.objects.create(
        name='Spinat',
        name_normalized='spinat',
        variety='',
        variety_normalized='',
        status='published',
        crop_species=spinach_species,
        original_language_code='de',
        version=2,
        germination_temperature_optimal_min_c=10.0,
        germination_temperature_optimal_max_c=20.0,
        germination_temperature_min_c=2.0,
        germination_days_min=6,
        germination_days_max=15,
        germination_light_requirement='dark',
        life_cycle='annual',
        water_requirement='medium',
        winter_hardiness='hardy',
        nutrient_demand='medium',
        # Unverified / uncited values must remain unverified.
        growth_duration_days=50,
        row_spacing_m=0.25,
    )
    PublicCropRevision.objects.create(
        public_crop=spinach_general,
        version=1,
        action='created',
        snapshot={
            'germination_temperature_optimal_min_c': 15.0,
            'germination_temperature_optimal_max_c': 25.0,
        },
    )
    PublicCropRevision.objects.create(
        public_crop=spinach_general,
        version=2,
        action='updated',
        snapshot={
            'germination_temperature_optimal_min_c': 10.0,
            'germination_temperature_optimal_max_c': 20.0,
            'germination_temperature_min_c': 2.0,
            'germination_days_min': 6,
            'germination_days_max': 15,
            'germination_light_requirement': 'dark',
            'life_cycle': 'annual',
            'water_requirement': 'medium',
            'winter_hardiness': 'hardy',
            'nutrient_demand': 'medium',
            'growth_duration_days': 50,
            'row_spacing_m': 0.25,
        },
    )

    # Variety entry carrying the same germination values must NOT be auto-marked curated.
    spinach_variety = PublicCrop.objects.create(
        name='Spinat',
        name_normalized='spinat',
        variety='Matador',
        variety_normalized='matador',
        status='published',
        crop_species=spinach_species,
        original_language_code='de',
        version=1,
        germination_temperature_optimal_min_c=10.0,
        germination_temperature_optimal_max_c=20.0,
    )

    # General Carrot with non-matching germination must stay unverified for germination.
    carrot_species, _ = CropSpecies.objects.get_or_create(
        name_normalized='karotte',
        defaults={'name': 'Karotte', 'status': 'published'},
    )
    PublicCrop.objects.filter(crop_species=carrot_species).delete()
    carrot_general = PublicCrop.objects.create(
        name='Karotte',
        name_normalized='karotte',
        variety='',
        variety_normalized='',
        status='published',
        crop_species=carrot_species,
        original_language_code='de',
        version=1,
        germination_temperature_optimal_min_c=9.0,
        germination_temperature_optimal_max_c=15.0,
        water_requirement='high',
    )

    # Private project crop must remain untouched.
    project = Project.objects.create(
        name='Pilot farm migration test',
        slug='pilot-farm-migration-test',
    )
    private_crop = Crop.objects.create(
        project=project,
        name='Spinat',
        variety='',
        crop_species=spinach_species,
        source_public_crop=spinach_general,
        source_public_version=2,
        germination_temperature_optimal_min_c=12.0,
        germination_temperature_optimal_max_c=22.0,
        growth_duration_days=45,
    )
    return {
        'spinach_general_id': spinach_general.pk,
        'spinach_variety_id': spinach_variety.pk,
        'carrot_general_id': carrot_general.pk,
        'private_crop_id': private_crop.pk,
    }


@pytest.mark.django_db
class TestPublicCropFieldProvenanceMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0201_public_crop_change_proposal_dedupe')]
    migrate_to: ClassVar = [('farm', '0202_public_crop_field_provenance')]
    ids: ClassVar[dict[str, int]] = {}

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        cls.ids = _seed_entries(apps)

    def test_conservative_backfill_marks_only_matching_researched_general_fields(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        PublicCropRevision = self.new_apps.get_model('farm', 'PublicCropRevision')
        Crop = self.new_apps.get_model('farm', 'Crop')

        spinach = PublicCrop.objects.get(pk=self.ids['spinach_general_id'])
        # Version and typed values remain completely unchanged.
        assert spinach.version == 2
        assert spinach.germination_temperature_optimal_min_c == 10.0
        assert spinach.germination_temperature_optimal_max_c == 20.0
        assert spinach.growth_duration_days == 50
        assert spinach.row_spacing_m == 0.25

        prov = spinach.field_provenance
        for expected_group in (
            'germination_temperature_optimal',
            'germination_temperature_min_c',
            'germination_days',
            'germination_requirements',
            'life_cycle',
            'water_requirement',
            'winter_hardiness',
            'nutrient_demand',
        ):
            assert expected_group in prov
            assert prov[expected_group]['status'] == 'curated'
            assert prov[expected_group]['protected'] is True
            assert prov[expected_group]['sources']
            assert prov[expected_group]['revision'] == 2

        # Unverified / uncited fields are preserved as unverified.
        assert 'growth_duration_days' not in prov
        assert 'row_spacing_m' not in prov

        # Latest matching revision gets provenance backfilled; older mismatched revision does not.
        rev1 = PublicCropRevision.objects.get(
            public_crop_id=self.ids['spinach_general_id'], version=1,
        )
        rev2 = PublicCropRevision.objects.get(
            public_crop_id=self.ids['spinach_general_id'], version=2,
        )
        assert rev1.field_provenance == {}
        assert 'germination_temperature_optimal' in rev2.field_provenance
        assert rev2.snapshot['germination_temperature_optimal_min_c'] == 10.0

        # Variety and non-matching general entry stay unverified.
        variety = PublicCrop.objects.get(pk=self.ids['spinach_variety_id'])
        assert variety.field_provenance == {}
        carrot = PublicCrop.objects.get(pk=self.ids['carrot_general_id'])
        assert carrot.field_provenance == {}

        # Private crop values and baseline stay completely intact.
        private_crop = Crop.objects.get(pk=self.ids['private_crop_id'])
        assert private_crop.germination_temperature_optimal_min_c == 12.0
        assert private_crop.germination_temperature_optimal_max_c == 22.0
        assert private_crop.growth_duration_days == 45
        assert private_crop.source_public_version == 2


@pytest.mark.django_db(transaction=True)
class TestPublicCropFieldProvenanceMigrationReversible(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0201_public_crop_change_proposal_dedupe')]
    migrate_to: ClassVar = [('farm', '0202_public_crop_field_provenance')]
    ids: ClassVar[dict[str, int]] = {}

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        cls.ids = _seed_entries(apps)

    def test_migration_is_reversible_and_reproducible(self) -> None:
        self.migrate_to_state(self.migrate_from)
        apps_after = self.migrate_to_state(self.migrate_to)
        PublicCrop = apps_after.get_model('farm', 'PublicCrop')
        spinach = PublicCrop.objects.get(pk=self.ids['spinach_general_id'])
        assert 'germination_temperature_optimal' in spinach.field_provenance
        assert spinach.field_provenance['germination_temperature_optimal']['protected'] is True
