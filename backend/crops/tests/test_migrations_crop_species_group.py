from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestCropSpeciesGroupMigration(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [
        ("crops", "0023_expand_vascular_plant_families"),
    ]
    migrate_to: ClassVar[list[tuple[str, str]]] = [
        ("crops", "0024_crop_species_group_and_revisions"),
    ]
    species_pk: ClassVar[int]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        species = apps.get_model("crops", "CropSpecies")
        cls.species_pk = species.objects.create(
            name="Test Sammelart Forward",
            name_normalized="test sammelart forward",
            scientific_name="Solanum lycopersicum",
            status="published",
        ).pk

    def test_defaults_is_species_group_false_without_mutating_species_data(self) -> None:
        species_model = self.new_apps.get_model("crops", "CropSpecies")
        row = species_model.objects.get(pk=self.species_pk)
        assert row.is_species_group is False
        assert row.scientific_name == "Solanum lycopersicum"
        assert not species_model.objects.filter(is_species_group=True).exists()

    def test_revision_table_accepts_flag_audit_rows(self) -> None:
        species_model = self.new_apps.get_model("crops", "CropSpecies")
        revision_model = self.new_apps.get_model("crops", "CropSpeciesRevision")
        row = species_model.objects.get(pk=self.species_pk)
        revision = revision_model.objects.create(
            species=row,
            action="species_group_flagged",
            snapshot={"id": row.pk, "is_species_group": True},
            changes={"is_species_group": {"before": False, "after": True}},
        )
        assert revision.pk is not None
        assert revision.origin_api is False


@pytest.mark.django_db(transaction=True)
class TestCropSpeciesGroupMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [
        ("crops", "0023_expand_vascular_plant_families"),
    ]
    migrate_to: ClassVar[list[tuple[str, str]]] = [
        ("crops", "0024_crop_species_group_and_revisions"),
    ]
    species_pk: ClassVar[int]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        species = apps.get_model("crops", "CropSpecies")
        cls.species_pk = species.objects.create(
            name="Test Sammelart Reverse",
            name_normalized="test sammelart reverse",
            scientific_name="Cucumis sativus",
            status="published",
        ).pk

    def test_reverses_cleanly_to_0023(self) -> None:
        reverted_apps = self.migrate_to_state([
            ("farm", "0211_expected_yield_three_decimals"),
            ("crops", "0023_expand_vascular_plant_families"),
        ])
        species_model = reverted_apps.get_model("crops", "CropSpecies")
        row = species_model.objects.get(pk=self.species_pk)
        assert row.name == "Test Sammelart Reverse"
        assert not hasattr(row, "is_species_group")
