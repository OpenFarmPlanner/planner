"""Scoping Supplier.slug uniqueness to each project keeps existing slugs intact (#3396)."""

from typing import ClassVar

import pytest
from django.apps.registry import Apps
from django.db import IntegrityError, transaction

from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0232_measurement_precision')]
TO: list[tuple[str, str]] = [('farm', '0233_project_scoped_supplier_slug')]


def _seed(cls: type, apps: Apps) -> None:
    Project = apps.get_model('farm', 'Project')
    Supplier = apps.get_model('farm', 'Supplier')
    first_project = Project.objects.create(name='Slug migration A', slug='slug-migration-a')
    second_project = Project.objects.create(name='Slug migration B', slug='slug-migration-b')
    first_supplier = Supplier.objects.create(
        project=first_project,
        name='Reinsaat',
        name_normalized='reinsaat',
        homepage_url='https://www.reinsaat.at',
        slug='reinsaat',
    )
    second_supplier = Supplier.objects.create(
        project=second_project,
        name='Reinsaat',
        name_normalized='reinsaat',
        homepage_url='https://www.reinsaat.at',
        slug='reinsaat-2',
    )
    cls.first_project_id = first_project.pk
    cls.second_project_id = second_project.pk
    cls.first_supplier_id = first_supplier.pk
    cls.second_supplier_id = second_supplier.pk


@pytest.mark.django_db
class TestProjectScopedSupplierSlugMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_existing_slugs_stay_unchanged(self) -> None:
        Supplier = self.new_apps.get_model('farm', 'Supplier')
        assert Supplier.objects.get(pk=self.first_supplier_id).slug == 'reinsaat'
        assert Supplier.objects.get(pk=self.second_supplier_id).slug == 'reinsaat-2'

    def test_slug_uniqueness_is_scoped_per_project(self) -> None:
        Supplier = self.new_apps.get_model('farm', 'Supplier')
        same_slug_other_project = Supplier.objects.create(
            project_id=self.second_project_id,
            name='Reinsaat Neu',
            name_normalized='reinsaat neu',
            homepage_url='https://www.reinsaat.at',
            slug='reinsaat',
        )
        assert same_slug_other_project.slug == 'reinsaat'

        with pytest.raises(IntegrityError), transaction.atomic():
            Supplier.objects.create(
                project_id=self.first_project_id,
                name='Reinsaat Duplikat',
                name_normalized='reinsaat duplikat',
                homepage_url='https://www.reinsaat.at',
                slug='reinsaat',
            )


@pytest.mark.django_db(transaction=True)
class TestProjectScopedSupplierSlugMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_reversing_keeps_existing_slugs(self) -> None:
        old_apps = self.migrate_to_state(FROM)
        Supplier = old_apps.get_model('farm', 'Supplier')
        assert Supplier.objects.get(pk=self.first_supplier_id).slug == 'reinsaat'
        assert Supplier.objects.get(pk=self.second_supplier_id).slug == 'reinsaat-2'
