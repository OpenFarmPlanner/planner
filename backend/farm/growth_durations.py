"""Growth durations per cultivation type (#3500).

A crop and a library entry store one duration per cultivation type: direct
sowing counts from the sowing, transplanting from the planting.
``growth_duration_days``, the single field before them, stays as an alias for
the value of the default type.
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


def offered_growth_durations(types: Iterable[str] | None, default_type: str | None) -> set[str]:
    """The types whose duration a crop or entry with these cultivation types shows."""
    return {item for item in types or () if item in GROWTH_DURATION_FIELDS} or {
        growth_duration_type(types, default_type),
    }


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


def rename_growth_duration_alias(value: Any, duration_type: str) -> Any:
    """``value`` (JSON) with the alias replaced by the field of ``duration_type``.

    As a key, a field name or a group name. A part that names its own cultivation
    types, such as a full entry snapshot, decides for itself.
    """
    if isinstance(value, Mapping):
        types = value.get('cultivation_types')
        default = value.get('cultivation_type')
        if isinstance(types, list) and types:
            duration_type = growth_duration_type(
                types, default if isinstance(default, str) else duration_type,
            )
        return {
            GROWTH_DURATION_FIELDS[duration_type] if key == GROWTH_DURATION_ALIAS else key:
                rename_growth_duration_alias(item, duration_type)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [rename_growth_duration_alias(item, duration_type) for item in value]
    return GROWTH_DURATION_FIELDS[duration_type] if value == GROWTH_DURATION_ALIAS else value


def names_growth_duration_alias(value: Any) -> bool:
    """Whether ``value`` (JSON) uses the alias as a key, a field name or a group name."""
    if isinstance(value, Mapping):
        return GROWTH_DURATION_ALIAS in value or any(
            names_growth_duration_alias(item) for item in value.values()
        )
    if isinstance(value, list):
        return any(names_growth_duration_alias(item) for item in value)
    return value == GROWTH_DURATION_ALIAS


def apply_growth_duration_alias(
    values: dict[str, Any], stored: "GrowthDurationAliasMixin | None", *,
    types: Iterable[str] | None, default_type: str | None,
) -> str | None:
    """Write the alias in ``values`` to the duration of the default type.

    ``types``/``default_type`` are the ones after the write, ``stored`` the row before
    it. A client that sends back every field it read must not undo another one: an
    unchanged alias is no edit, and a changed one wins over the unchanged field.
    Returns the field a changed alias contradicts, if any.
    """
    if GROWTH_DURATION_ALIAS not in values:
        return None
    value = values.pop(GROWTH_DURATION_ALIAS)
    field = GROWTH_DURATION_FIELDS[growth_duration_type(types, default_type)]
    if stored is not None and value == stored.growth_duration_days:
        per_type_sent = not values.keys().isdisjoint(GROWTH_DURATION_FIELDS.values())
        # A client that knows one duration replaces the cultivation type: it stays the
        # row's duration. It is never copied to a type offered beside the previous one.
        if not (
            per_type_sent or stored.default_growth_duration_type() in (types or ())
            or getattr(stored, field) is not None
        ):
            values[field] = value
        return None
    sent = values.get(field)
    if sent is not None and sent != value and (
        (stored is None and value is not None)
        or (stored is not None and sent != getattr(stored, field))
    ):
        return field
    if value is not None or stored is not None:
        values[field] = value
    return None


class GrowthDurationAliasMixin:
    """``growth_duration_days`` of a model with one duration column per cultivation type."""

    @property
    def growth_duration_days(self) -> int | None:
        """Alias for the growth duration of the default cultivation type (#3500)."""
        if all(getattr(self, field) is None for field in GROWTH_DURATION_FIELDS.values()):
            return None
        return getattr(self, GROWTH_DURATION_FIELDS[self.default_growth_duration_type()])

    @growth_duration_days.setter
    def growth_duration_days(self, value: int | None) -> None:
        self._settle_growth_duration_alias()
        written = self.default_growth_duration_type()
        self._growth_duration_alias = (written, getattr(self, GROWTH_DURATION_FIELDS[written]))
        setattr(self, GROWTH_DURATION_FIELDS[written], value)

    def _settle_growth_duration_alias(self) -> None:
        """Move a value set through the alias when the default type changed after it.

        Generic copies assign fields in any order, so ``cultivation_types`` may follow.
        """
        pending = self.__dict__.pop('_growth_duration_alias', None)
        if pending is None:
            return
        written, before = pending
        actual = self.default_growth_duration_type()
        if actual != written:
            value = getattr(self, GROWTH_DURATION_FIELDS[written])
            setattr(self, GROWTH_DURATION_FIELDS[written], before)
            setattr(self, GROWTH_DURATION_FIELDS[actual], value)

    def default_growth_duration_type(self) -> str:
        """The type ``growth_duration_days`` names; a variety without types uses its Kultur's."""
        owner = self
        if not (self.cultivation_types or self.cultivation_type):
            owner = self._general_crop_for_types() or self
        return growth_duration_type(owner.cultivation_types, owner.cultivation_type)


def upgrade_growth_duration_snapshot(
    snapshot: dict[str, Any], general: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Move the single duration of an old crop or entry snapshot to its type.

    Crops have both since farm 0238, library entries since 0241. ``general`` is the
    general crop's row, for a variety that names no type itself.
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
