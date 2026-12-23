"""Suite-wide pytest fixtures."""

import inspect
from collections import Counter

import pytest
from django.db import DatabaseError, OperationalError, ProgrammingError, transaction


def ensure_seeded_plant_families() -> None:
    """Re-seed the vascular plant-family catalogue if a database flush removed it."""
    from crops.models import PlantFamily, PlantFamilyTranslation
    from crops.plant_families import VASCULAR_PLANT_FAMILY_DATA, sync_vascular_plant_families

    if PlantFamily.objects.count() < len(VASCULAR_PLANT_FAMILY_DATA):
        sync_vascular_plant_families(PlantFamily, PlantFamilyTranslation)


@pytest.fixture(autouse=True, scope='class')
def _restore_seeded_plant_families(django_db_setup, django_db_blocker):
    """Put the seeded plant-family list back before each test class.

    A ``transaction=True`` test (every migration test) flushes all tables on
    teardown, which also removes the families migration ``crops.0019`` seeds.
    A later class on the same xdist worker would fail on a missing family.
    Class scope runs before ``setUpClass``/``setUpTestData``; a transactional
    class that needs the families between its own tests re-seeds itself
    (see ``ensure_seeded_plant_families``).
    """
    with django_db_blocker.unblock():
        try:
            ensure_seeded_plant_families()
        except DatabaseError:
            # Schema left migrated backwards; the next migration test's own
            # teardown migrates forward again.
            pass


def snapshot_seeded_crop_species() -> str:
    """Capture taxonomy from the migrated test database, without another seed source."""
    from itertools import chain

    from django.core import serializers

    from crops.models import CropSpecies, CropSpeciesTranslation

    return serializers.serialize('json', chain(
        CropSpecies.objects.order_by('pk'),
        CropSpeciesTranslation.objects.order_by('pk'),
    ))


def ensure_seeded_crop_species(snapshot: str) -> None:
    """Restore migrated taxonomy only when a transaction-test flush removed it."""
    from django.core import serializers

    from crops.models import CropSpecies

    if CropSpecies.objects.exists():
        return
    with transaction.atomic():
        for record in serializers.deserialize('json', snapshot):
            record.save()


@pytest.fixture(scope='session')
def _migrated_crop_species(django_db_setup, django_db_blocker):
    with django_db_blocker.unblock():
        try:
            return snapshot_seeded_crop_species()
        except DatabaseError:
            # A run that collects no database test gets no test database
            # (pytest-django), so there is no taxonomy to keep either.
            return '[]'


@pytest.fixture(autouse=True, scope='class')
def _restore_seeded_crop_species(
    _migrated_crop_species, _restore_seeded_plant_families, django_db_blocker,
):
    """Give each class the taxonomy its worker's migrations initially provided."""
    with django_db_blocker.unblock():
        try:
            ensure_seeded_crop_species(_migrated_crop_species)
        except (OperationalError, ProgrammingError):
            # Match the family fixture while a migration test has an older schema.
            pass


def _runs_migration_cycle(item: pytest.Item) -> bool:
    """Whether a test migrates the database, wherever its file is.

    True for the ``test_migrations_*.py`` files (marked below), for subclasses of
    ``MigrationTestBase``, and for a test class or function whose own code
    drives ``MigrationExecutor``.
    """
    from farm.tests.migration_base import MigrationTestBase

    if item.get_closest_marker('data_migration'):
        return True
    cls = getattr(item, 'cls', None)
    if cls is not None and issubclass(cls, MigrationTestBase):
        return True
    members = vars(cls).values() if cls is not None else [getattr(item, 'function', None)]
    return any(
        {'MigrationExecutor', 'migrate_to_state'} & set(member.__code__.co_names)
        for member in members
        if inspect.isfunction(member)
    )


def dispatch_order(items: list[pytest.Item]) -> list[pytest.Item]:
    """Order items for xdist: migration scopes first, then the largest scopes.

    A scope is what ``--dist loadscope`` hands to a worker: a test class, or a
    module's plain functions. xdist's own order is largest first, which leaves
    the migration classes (few tests, slowest setup) to the end of the run,
    where most workers sit idle. ``--no-loadscope-reorder`` in pytest.ini makes
    xdist dispatch in the order returned here. The sort is stable, so ties keep
    their collection order.
    """
    def scope(item: pytest.Item) -> str:
        return item.nodeid.rsplit('::', 1)[0]

    sizes = Counter(scope(item) for item in items)
    return sorted(items, key=lambda item: (
        not _runs_migration_cycle(item),
        -sizes[scope(item)],
    ))


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Mark every data-migration test ``postgres`` and ``data_migration``.

    SQLite cannot show PostgreSQL-only migration failures (deferred trigger
    events, locks, type strictness; ``farm.0201``), so CI also runs everything
    this hook marks on PostgreSQL: the ``postgres-migration-tests`` check on a
    PR that touches migrations, and the full matrix nightly and on the release
    commit. ``data_migration`` separates them from the row-lock tests that
    ``backend-postgres-tests`` runs on every PR. New ``test_migrations_*.py``
    files in any app are covered without a per-file marker.
    """
    for item in items:
        if item.path.name.startswith('test_migrations_'):
            item.add_marker(pytest.mark.postgres)
            item.add_marker(pytest.mark.data_migration)


@pytest.hookimpl(specname='pytest_collection_modifyitems', trylast=True)
def pytest_collection_dispatch_order(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Apply ``dispatch_order`` in the xdist workers.

    A second hook because it must run last, after ``-m``/``-k`` deselection and
    pytest-django's own sorting, while the markers above must exist before the
    deselection. A serial run (``-n0``) keeps the usual order.
    """
    if hasattr(config, 'workerinput'):
        items[:] = dispatch_order(items)
