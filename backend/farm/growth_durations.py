"""Growth durations per cultivation type (#3500).

A crop stores one duration per cultivation type: direct sowing counts from the
sowing, transplanting from the planting. ``growth_duration_days``, the single
field before them, stays as an alias for the value of the default type.
"""

from collections.abc import Iterable, Mapping
from typing import Any

GROWTH_DURATION_ALIAS = 'growth_duration_days'
DIRECT_SOWING = 'direct_sowing'
PRE_CULTIVATION = 'pre_cultivation'
GROWTH_DURATION_FIELDS: dict[str, str] = {
    PRE_CULTIVATION: 'growth_duration_pre_cultivation_days',
    DIRECT_SOWING: 'growth_duration_direct_sowing_days',
}


def growth_duration_type(types: Iterable[str] | None, default_type: str | None) -> str:
    """The type a single growth duration belongs to: the only one offered, else the default."""
    offered = [item for item in types or () if item in GROWTH_DURATION_FIELDS]
    if len(offered) == 1:
        return offered[0]
    return default_type if default_type in GROWTH_DURATION_FIELDS else PRE_CULTIVATION


def needed_growth_duration_type(cultivation_type: str) -> str:
    """The duration a cultivation type counts with; bought-in plants are transplanted."""
    return DIRECT_SOWING if cultivation_type == DIRECT_SOWING else PRE_CULTIVATION


def other_growth_duration_type(cultivation_type: str) -> str:
    return PRE_CULTIVATION if cultivation_type == DIRECT_SOWING else DIRECT_SOWING


def expand_growth_duration_alias(fields: Iterable[str]) -> set[str]:
    """``fields`` with the alias replaced by the stored columns behind it."""
    names = set(fields)
    if GROWTH_DURATION_ALIAS in names:
        names.remove(GROWTH_DURATION_ALIAS)
        names.update(GROWTH_DURATION_FIELDS.values())
    return names


def upgrade_growth_duration_snapshot(
    snapshot: dict[str, Any], general: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Move the single duration of a crop snapshot from before farm 0238 to its type.

    ``general`` is the general crop's row, for a variety that names no type itself.
    """
    if GROWTH_DURATION_ALIAS not in snapshot:
        return snapshot
    upgraded = {**dict.fromkeys(GROWTH_DURATION_FIELDS.values()), **snapshot}
    value = upgraded.pop(GROWTH_DURATION_ALIAS)
    owner = snapshot
    if not (snapshot.get('cultivation_types') or snapshot.get('cultivation_type')):
        owner = general or snapshot
    belongs_to = growth_duration_type(owner.get('cultivation_types'), owner.get('cultivation_type'))
    upgraded[GROWTH_DURATION_FIELDS[belongs_to]] = value
    return upgraded
