"""The xdist dispatch order set in backend/conftest.py (#2979)."""

from dataclasses import dataclass

import pytest

from conftest import dispatch_order
from farm.tests.migration_base import MigrationTestBase


@dataclass
class FakeItem:
    nodeid: str
    migration: bool = False
    cls: type | None = None

    def get_closest_marker(self, name: str) -> object | None:
        return name if self.migration and name == 'data_migration' else None


def test_migration_scopes_come_first_then_largest_scopes() -> None:
    small = FakeItem('a.py::Small::test_one')
    large = [FakeItem('a.py::Large::test_one'), FakeItem('a.py::Large::test_two')]
    function = FakeItem('b.py::test_function')
    migration = FakeItem('c.py::Migration::test_one', migration=True)

    ordered = dispatch_order([small, *large, function, migration])

    assert ordered == [migration, *large, small, function]


class UsesMigrationBase(MigrationTestBase):
    pass


class DrivesMigrationExecutor:
    def test_one(self) -> None:
        MigrationExecutor(None)  # noqa: F821 - only the reference matters, never run


@pytest.mark.parametrize('cls', [UsesMigrationBase, DrivesMigrationExecutor])
def test_migration_classes_outside_migration_files_come_first(cls: type) -> None:
    large = [FakeItem('a.py::Large::test_one'), FakeItem('a.py::Large::test_two')]
    misnamed = FakeItem('test_other.py::Misnamed::test_one', cls=cls)

    assert dispatch_order([*large, misnamed]) == [misnamed, *large]


def test_xdist_keeps_the_dispatch_order(pytestconfig: pytest.Config) -> None:
    """xdist's own reorder would send the small migration scopes to the end."""
    assert pytestconfig.option.loadscopereorder is False


def test_workers_run_the_dispatch_order(request: pytest.FixtureRequest) -> None:
    if not hasattr(request.config, 'workerinput'):
        pytest.skip('the dispatch order is applied in xdist workers only')
    items = request.session.items
    assert items == dispatch_order(items)
