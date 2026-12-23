"""The xdist dispatch order set in backend/conftest.py (#2979)."""

from dataclasses import dataclass

import pytest

from conftest import dispatch_order


@dataclass
class FakeItem:
    nodeid: str
    migration: bool = False

    def get_closest_marker(self, name: str) -> object | None:
        return name if self.migration and name == 'data_migration' else None


def test_migration_scopes_come_first_then_largest_scopes() -> None:
    small = FakeItem('a.py::Small::test_one')
    large = [FakeItem('a.py::Large::test_one'), FakeItem('a.py::Large::test_two')]
    function = FakeItem('b.py::test_function')
    migration = FakeItem('c.py::Migration::test_one', migration=True)

    ordered = dispatch_order([small, *large, function, migration])

    assert ordered == [migration, *large, small, function]


def test_xdist_keeps_the_dispatch_order(pytestconfig: pytest.Config) -> None:
    """xdist's own reorder would send the small migration scopes to the end."""
    assert pytestconfig.option.loadscopereorder is False
