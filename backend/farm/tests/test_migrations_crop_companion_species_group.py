from typing import ClassVar

import pytest
from django.apps.registry import Apps
from django.db import IntegrityError, transaction

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestCropCompanionSpeciesGroupMigration(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [
        ("farm", "0211_expected_yield_three_decimals"),
    ]
    migrate_to: ClassVar[list[tuple[str, str]]] = [
        ("farm", "0212_crop_companion_species_group"),
    ]
    project_pk: ClassVar[int]
    crop_pk: ClassVar[int]
    family_rel_pk: ClassVar[int]
    text_rel_pk: ClassVar[int]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        project = apps.get_model("farm", "Project").objects.create(
            name="Species Group Migration", slug="species-group-migration",
        )
        crop = apps.get_model("farm", "Crop").objects.create(
            project=project, name="Pflücksalat",
        )
        companion_model = apps.get_model("farm", "CropCompanion")
        cls.project_pk = project.pk
        cls.crop_pk = crop.pk
        cls.family_rel_pk = companion_model.objects.create(
            project=project, crop=crop, companion_family_id="Brassicaceae", kind="good",
        ).pk
        cls.text_rel_pk = companion_model.objects.create(
            project=project, crop=crop, companion_text="Dill", kind="good",
        ).pk

    def test_preserves_existing_relations_and_enforces_species_constraints(self) -> None:
        companion_model = self.new_apps.get_model("farm", "CropCompanion")
        species_model = self.new_apps.get_model("crops", "CropSpecies")

        assert companion_model.objects.get(pk=self.family_rel_pk).companion_species_id is None
        assert companion_model.objects.get(pk=self.text_rel_pk).companion_species_id is None

        group = species_model.objects.create(
            name="Migration Tomate",
            name_normalized="migration tomate",
            scientific_name="Solanum lycopersicum",
            status="published",
            is_species_group=True,
        )
        rel = companion_model.objects.create(
            project_id=self.project_pk,
            crop_id=self.crop_pk,
            companion_species_id=group.pk,
            kind="good",
        )
        assert rel.companion_species_id == group.pk

        with pytest.raises(IntegrityError), transaction.atomic():
            companion_model.objects.create(
                project_id=self.project_pk,
                crop_id=self.crop_pk,
                companion_species_id=group.pk,
                kind="bad",
            )

        with pytest.raises(IntegrityError), transaction.atomic():
            companion_model.objects.create(
                project_id=self.project_pk,
                crop_id=self.crop_pk,
                companion_species_id=group.pk,
                companion_family_id="Solanaceae",
                kind="good",
            )


@pytest.mark.django_db(transaction=True)
class TestCropCompanionSpeciesGroupMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar[list[tuple[str, str]]] = [
        ("farm", "0211_expected_yield_three_decimals"),
    ]
    migrate_to: ClassVar[list[tuple[str, str]]] = [
        ("farm", "0212_crop_companion_species_group"),
    ]
    text_rel_pk: ClassVar[int]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        project = apps.get_model("farm", "Project").objects.create(
            name="Species Group Reverse", slug="species-group-reverse",
        )
        crop = apps.get_model("farm", "Crop").objects.create(
            project=project, name="Salat Reverse",
        )
        cls.text_rel_pk = apps.get_model("farm", "CropCompanion").objects.create(
            project=project, crop=crop, companion_text="Basilikum", kind="good",
        ).pk

    def test_reverses_cleanly_to_0211(self) -> None:
        reverted_apps = self.migrate_to_state([
            ("farm", "0211_expected_yield_three_decimals"),
        ])
        companion_model = reverted_apps.get_model("farm", "CropCompanion")
        rel = companion_model.objects.get(pk=self.text_rel_pk)
        assert rel.companion_text == "Basilikum"
        assert not hasattr(rel, "companion_species_id")
