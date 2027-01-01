"""Dated growing-area geometry: facts, bulk resolution and timeline upkeep (#1634).

One server-side resolver answers "what is known about these areas on this
business date" for locations, parcels and beds. Saves of the present rows keep
the timeline in step (see ``sync_saved_area``) until physical changes go
through their own preview/confirm workflow. Design:
docs/growing-area-geometry-history.md.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from typing import Any, Literal

from django.db.models import Case, F, Model, Q, When, Window
from django.db.models.functions import RowNumber

from farm.measurements import area_from_sides, capacity_area, is_area_notation, trim_measurement
from farm.models import (
    Bed,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    Project,
    Season,
)
from farm.models.structure import AREA_METRIC_PLACES

AreaKind = Literal['location', 'field', 'bed']
AREA_KINDS: tuple[AreaKind, ...] = ('location', 'field', 'bed')
AREA_MODELS: dict[AreaKind, type[Model]] = {'location': Location, 'field': Field, 'bed': Bed}
_PARENT_KIND: dict[AreaKind, AreaKind | None] = {
    'location': None, 'field': 'location', 'bed': 'field',
}
_PARENT_ATTNAME: dict[AreaKind, str | None] = {
    'location': None, 'field': 'location_id', 'bed': 'field_id',
}
_VERSION_PARENT_ATTNAME: dict[AreaKind, str | None] = {
    'location': None, 'field': 'parent_location_id', 'bed': 'parent_field_id',
}
# Locations derive their area at two decimals; parcels and beds store one.
# Finer areas come from feet and stay exact (docs/units.md).
_AREA_METRIC_PLACES: dict[AreaKind, int] = {
    'location': 2, 'field': AREA_METRIC_PLACES, 'bed': AREA_METRIC_PLACES,
}

STATUS_ACTIVE = 'active'
STATUS_RETIRED = 'retired'
STATUS_NOT_YET_AVAILABLE = 'not_yet_available'
STATUS_UNKNOWN = 'unknown'
# Unknown history is no proof of unavailability: legacy areas stay assignable,
# only their capacity is unknown.
_ASSIGNABLE_STATUSES = frozenset({STATUS_ACTIVE, STATUS_UNKNOWN})

Version = GrowingAreaGeometryVersion


def area_kind(instance: Model) -> AreaKind:
    """Return the geometry kind of a Location, Field or Bed instance."""
    for kind, model in AREA_MODELS.items():
        if isinstance(instance, model):
            return kind
    raise TypeError(f'{type(instance).__name__} has no growing-area geometry')


@dataclass(frozen=True)
class GeometryFacts:
    """Recorded physical facts of one version; unknown values stay ``None``."""

    length_m: float | None
    width_m: float | None
    area_sqm: Decimal | None
    basis: str
    parent_id: int | None

    @classmethod
    def from_measurements(
        cls,
        kind: AreaKind,
        length_m: Any,
        width_m: Any,
        stored_area: Any,
        parent_id: int | None,
    ) -> GeometryFacts:
        """Normalize present measurements without guessing contradictory evidence.

        Both positive sides derive the area with the present rounding. A
        declared area counts only without both sides. A stored area that
        contradicts its own sides is recorded as unknown instead of picking one.
        """
        length = _positive_float(length_m)
        width = _positive_float(width_m)
        declared = _positive_decimal(stored_area)
        if length is not None and width is not None:
            derived = derive_area(kind, length, width)
            if declared is not None:
                quantum = Decimal(1).scaleb(-_AREA_METRIC_PLACES[kind])
                rounded = derived.quantize(quantum)
                if declared.quantize(quantum) != rounded:
                    return cls(None, None, None, Version.BASIS_UNKNOWN, parent_id)
                # An area recorded before exact ones were stored keeps its rounding.
                if derived != rounded:
                    derived = declared
            return cls(length, width, derived, Version.BASIS_DIMENSIONS, parent_id)
        if declared is not None:
            return cls(length, width, declared, Version.BASIS_DECLARED_AREA, parent_id)
        return cls(length, width, None, Version.BASIS_UNKNOWN, parent_id)

    @classmethod
    def from_area(cls, instance: Model) -> GeometryFacts:
        """Read the facts of a saved Location, Field or Bed row."""
        kind = area_kind(instance)
        stored_area = None if kind == 'location' else instance.area_sqm
        parent_attname = _PARENT_ATTNAME[kind]
        parent_id = getattr(instance, parent_attname) if parent_attname else None
        return cls.from_measurements(
            kind, instance.length_m, instance.width_m, stored_area, parent_id,
        )

    @classmethod
    def from_version(cls, version: GrowingAreaGeometryVersion) -> GeometryFacts:
        """Read the facts recorded on a version."""
        return cls(
            version.length_m, version.width_m, version.confirmed_area_sqm,
            version.measurement_basis, version.parent_id,
        )

    @property
    def capacity_area_sqm(self) -> Decimal | None:
        """Upper bound for plan-area capacity checks on these recorded facts."""
        return capacity_area(self.area_sqm, self.length_m, self.width_m)

    def apply_to(self, version: GrowingAreaGeometryVersion, kind: AreaKind) -> None:
        """Write these facts onto an unsaved or locked version."""
        version.length_m = self.length_m
        version.width_m = self.width_m
        version.confirmed_area_sqm = self.area_sqm
        version.measurement_basis = self.basis
        parent_attname = _VERSION_PARENT_ATTNAME[kind]
        if parent_attname:
            setattr(version, parent_attname, self.parent_id)


def merge_facts(kind: AreaKind, base: GeometryFacts, values: dict[str, Any]) -> GeometryFacts:
    """Facts after changing only the submitted measurements or parent.

    Two sides decide the area, so a client's rounded area never contradicts
    them; clearing a side keeps the recorded area as a declared one, as the
    present-row save always has.
    """
    length = values['length_m'] if 'length_m' in values else base.length_m
    width = values['width_m'] if 'width_m' in values else base.width_m
    area = values['area_sqm'] if 'area_sqm' in values else base.area_sqm
    if kind == 'location' or (length and width):
        area = None
    parent = values['parent_id'] if 'parent_id' in values else base.parent_id
    return GeometryFacts.from_measurements(kind, length, width, area, parent)


def derive_area(kind: AreaKind, length_m: float, width_m: float) -> Decimal:
    """Area from two sides with the same rounding as the present model saves."""
    return area_from_sides(length_m, width_m, _AREA_METRIC_PLACES[kind])


def area_in_notation(kind: AreaKind, area_sqm: Decimal) -> Decimal:
    """A recorded area rounded to the notation of its kind; exact when measured in feet."""
    places = _AREA_METRIC_PLACES[kind]
    if is_area_notation(area_sqm, places):
        return trim_measurement(area_sqm, places)
    return area_sqm.quantize(Decimal(1).scaleb(-places))


def _positive_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def _positive_decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return number if number.is_finite() and number > 0 else None


@dataclass(frozen=True)
class ResolvedGeometry:
    """What is known about one area on a business date."""

    kind: AreaKind
    area_id: int
    status: str
    version_id: int | None
    effective_from: date | None
    next_effective_from: date | None
    parent_id: int | None
    length_m: float | None
    width_m: float | None
    area_sqm: Decimal | None
    measurement_basis: str
    origin: str | None
    revision: int | None
    assignable: bool
    timeline_revision: str
    # Beds only: the recorded width from each observation on (see ``width_history``).
    width_history: tuple[tuple[date, float | None], ...] = ()

    @property
    def capacity_known(self) -> bool:
        """Whether a positive area is known for capacity checks on this date."""
        return self.status == STATUS_ACTIVE and self.area_sqm is not None

    def as_dict(self) -> dict[str, Any]:
        """Serialize for the dated geometry API."""
        return {
            'kind': self.kind,
            'id': self.area_id,
            'status': self.status,
            'assignable': self.assignable,
            'version_id': self.version_id,
            'effective_from': self.effective_from,
            'next_effective_from': self.next_effective_from,
            'parent_id': self.parent_id,
            'length_m': self.length_m,
            'width_m': self.width_m,
            'area_sqm': float(self.area_sqm) if self.area_sqm is not None else None,
            'measurement_basis': self.measurement_basis,
            'origin': self.origin,
            'revision': self.revision,
        }


class GeometryResolution:
    """Resolved geometry of several areas on one date, keyed by ``(kind, id)``."""

    def __init__(self, as_of: date, entries: dict[tuple[AreaKind, int], ResolvedGeometry]) -> None:
        self.as_of = as_of
        self._entries = entries

    def get(self, kind: AreaKind, area_id: int) -> ResolvedGeometry | None:
        """Return the resolved entry, or None when it was not requested."""
        return self._entries.get((kind, area_id))

    def __iter__(self) -> Iterator[ResolvedGeometry]:
        return iter(self._entries.values())


def _status_before_first(first: GrowingAreaGeometryVersion) -> str:
    if first.origin == Version.ORIGIN_NEW_AREA:
        return STATUS_NOT_YET_AVAILABLE
    return STATUS_UNKNOWN


def geometry_timeline_revision(versions: Iterable[Version]) -> str:
    """The revisions and order of the applicable versions, including scheduled changes."""
    basis = '|'.join(
        f'{row.pk}:{row.revision}:{row.effective_from.isoformat()}:{row.state}'
        for row in versions if not row.superseded
    )
    return sha256(basis.encode()).hexdigest()


def _resolve_one(
    kind: AreaKind,
    area_id: int,
    versions: list[GrowingAreaGeometryVersion],
    as_of: date,
    current_parent_id: int | None,
) -> ResolvedGeometry:
    current = None
    upcoming = None
    for version in versions:  # ordered by effective_from
        if version.superseded:
            continue
        if version.effective_from <= as_of:
            current = version
        else:
            upcoming = version
            break
    next_from = upcoming.effective_from if upcoming else None
    timeline_revision = geometry_timeline_revision(versions)
    widths = width_history(versions) if kind == 'bed' else ()
    if current is None:
        status = _status_before_first(versions[0]) if versions else STATUS_UNKNOWN
        return ResolvedGeometry(
            kind, area_id, status, None, None, next_from, current_parent_id,
            None, None, None, Version.BASIS_UNKNOWN, None, None, False, timeline_revision,
            widths,
        )
    status = STATUS_ACTIVE if current.state == Version.STATE_ACTIVE else STATUS_RETIRED
    evidence = (
        _physical_at(versions, as_of)
        if current.origin == Version.ORIGIN_PLANNING_REMOVAL
        else current
    )
    return ResolvedGeometry(
        kind,
        area_id,
        status,
        current.pk,
        current.effective_from,
        next_from,
        current.parent_id if kind != 'location' else None,
        evidence.length_m if evidence else None,
        evidence.width_m if evidence else None,
        evidence.confirmed_area_sqm if evidence else None,
        evidence.measurement_basis if evidence else Version.BASIS_UNKNOWN,
        current.origin,
        current.revision,
        False,
        timeline_revision,
        widths,
    )


def _versions_by_owner(
    project: Project, kind: AreaKind, area_ids: Iterable[int],
) -> dict[int, list[GrowingAreaGeometryVersion]]:
    ids = set(area_ids)
    grouped: dict[int, list[GrowingAreaGeometryVersion]] = {area_id: [] for area_id in ids}
    if not ids:
        return grouped
    queryset = Version.objects.filter(project=project, **{f'{kind}_id__in': ids}).order_by(
        'effective_from', 'pk',
    )
    for version in queryset:
        grouped[version.owner_id].append(version)
    return grouped


def attribution_geometry(area: Model, day: date, view_day: date) -> tuple[bool, Version | None]:
    """Physical evidence at the work date and planning availability at the view date.

    A planning marker can replace an initial setup in its season. That setup keeps
    its own observation date and geometry when explaining a recorded cultivation.
    """
    versions = list(Version.objects.filter(
        project_id=area.project_id, **{f'{area_kind(area)}_id': area.pk},
    ).order_by('effective_from', 'pk'))
    return _removed_from_planning(versions, view_day), _physical_at(versions, day)


def _removed_from_planning(versions: list[Version], view_day: date) -> bool:
    """Whether the applicable version in effect on ``view_day`` retires the area."""
    marker = next(
        (v for v in reversed(versions) if not v.superseded and v.effective_from <= view_day), None
    )
    return marker is not None and marker.state == Version.STATE_RETIRED


class RemovedAreaIndex:
    """Plans' assigned areas removed from planning on a view date, for a whole page.

    Answers ``attribution_geometry``'s removal question for many plans in one
    query: only the timelines of areas with a retirement are loaded, so a
    project without removals reads nothing else (#2130).
    """

    def __init__(self, project_id: int) -> None:
        retired = Version.objects.applicable().filter(
            project_id=project_id, state=Version.STATE_RETIRED,
        )
        owners = Q()
        for kind in AREA_KINDS:
            owners |= Q(**{f'{kind}_id__in': retired.filter(
                **{f'{kind}_id__isnull': False},
            ).values(f'{kind}_id')})
        self._timelines: dict[tuple[AreaKind, int], list[Version]] = {}
        versions = Version.objects.applicable().filter(owners, project_id=project_id).order_by(
            'effective_from', 'pk',
        ).only('location_id', 'field_id', 'bed_id', 'effective_from', 'state', 'superseded')
        for version in versions:
            self._timelines.setdefault((version.kind, version.owner_id), []).append(version)

    def removed(self, kind: AreaKind, area_id: int, view_day: date) -> bool:
        """Whether the area is removed from planning on ``view_day``."""
        return _removed_from_planning(self._timelines.get((kind, area_id), []), view_day)


class BedWidthIndex:
    """Recorded bed widths on plan dates for a whole page, in one query (#2362).

    Answers ``attribution_geometry``'s physical question for the width alone:
    the observation in effect on the work date, so a past plan never reads a
    later or present width.
    """

    def __init__(self, project_id: int) -> None:
        self._timelines: dict[int, list[Version]] = {}
        versions = Version.objects.filter(project_id=project_id, bed__isnull=False).order_by(
            'effective_from', 'pk',
        ).only('bed', 'effective_from', 'origin', 'superseded', 'state', 'width_m')
        for version in versions:
            self._timelines.setdefault(version.bed_id, []).append(version)

    def width(self, bed_id: int, day: date) -> float | None:
        """The bed's recorded positive width in metres on ``day``, or None when unknown."""
        return _recorded_width(_physical_at(self._timelines.get(bed_id, []), day))


def width_history(versions: list[Version]) -> tuple[tuple[date, float | None], ...]:
    """``BedWidthIndex.width`` for every day: each entry holds from its date to the next.

    ``versions`` are one bed's, ordered by ``(effective_from, pk)``. Before the
    first entry the width is unknown; of two entries on one day the later wins.
    """
    return tuple(
        (version.effective_from, _recorded_width(version))
        for version in _physical_versions(versions)
    )


def _recorded_width(version: Version | None) -> float | None:
    if version is None or version.state != Version.STATE_ACTIVE:
        return None
    width = version.width_m
    return float(width) if width and width > 0 else None


def _physical_versions(versions: list[Version]) -> list[Version]:
    """The versions that count as observations of the area itself."""
    removals = [v for v in versions if v.origin == Version.ORIGIN_PLANNING_REMOVAL]
    return [
        v for v in versions
        if v.origin != Version.ORIGIN_PLANNING_REMOVAL and (
            not v.superseded or any(r.effective_from <= v.effective_from for r in removals)
        )
    ]


def _physical_at(versions: list[Version], day: date) -> Version | None:
    physical = next(
        (v for v in reversed(_physical_versions(versions)) if v.effective_from <= day), None,
    )
    return physical if physical and physical.state == Version.STATE_ACTIVE else None


def _current_parents(
    project: Project, kind: AreaKind, area_ids: Iterable[int],
) -> dict[int, int | None]:
    ids = set(area_ids)
    if not ids:
        return {}
    parent_attname = _PARENT_ATTNAME[kind]
    model = AREA_MODELS[kind]
    if parent_attname is None:
        return dict.fromkeys(
            model.objects.filter(project=project, pk__in=ids).values_list('pk', flat=True),
        )
    return dict(
        model.objects.filter(project=project, pk__in=ids).values_list('pk', parent_attname),
    )


def resolve_geometry(
    project: Project,
    as_of: date,
    *,
    locations: Iterable[int] = (),
    fields: Iterable[int] = (),
    beds: Iterable[int] = (),
    loaded: Iterable[Model] = (),
    with_ancestors: bool = True,
) -> GeometryResolution:
    """Resolve the requested areas and their ancestors on ``as_of`` in bulk.

    Foreign-project IDs are ignored. Each kind costs two queries regardless of
    the number of areas: present parents and the sparse version timeline.
    ``loaded`` rows of the project skip the first query. A child is assignable
    only when its own and every ancestor's status is active or unknown;
    without ``with_ancestors`` only the requested kinds are read and
    ``assignable`` reflects the area's own status.
    """
    requested: dict[AreaKind, set[int]] = {
        'location': set(locations), 'field': set(fields), 'bed': set(beds),
    }
    known: dict[AreaKind, dict[int, int | None]] = {kind: {} for kind in AREA_KINDS}
    for row in loaded:
        kind = area_kind(row)
        if row.project_id == project.pk:
            parent_attname = _PARENT_ATTNAME[kind]
            known[kind][row.pk] = getattr(row, parent_attname) if parent_attname else None
            requested[kind].add(row.pk)
    entries: dict[tuple[AreaKind, int], ResolvedGeometry] = {}
    pending: dict[AreaKind, set[int]] = {kind: set(ids) for kind, ids in requested.items()}
    for kind in reversed(AREA_KINDS):  # beds, then their parcels, then locations
        if not with_ancestors and not requested[kind]:
            continue
        missing = pending[kind] - known[kind].keys()
        parents = {
            **{key: value for key, value in known[kind].items() if key in pending[kind]},
            **_current_parents(project, kind, missing),
        }
        versions = _versions_by_owner(project, kind, parents)
        for area_id, current_parent in parents.items():
            entry = _resolve_one(kind, area_id, versions[area_id], as_of, current_parent)
            entries[(kind, area_id)] = entry
            parent_kind = _PARENT_KIND[kind]
            if parent_kind and entry.parent_id is not None:
                pending[parent_kind].add(entry.parent_id)
    resolved: dict[tuple[AreaKind, int], ResolvedGeometry] = {}
    for kind in AREA_KINDS:  # parents first, so a child reads its parent's result
        for (entry_kind, area_id), entry in entries.items():
            if entry_kind != kind:
                continue
            parent_kind = _PARENT_KIND[kind]
            parent = resolved.get((parent_kind, entry.parent_id)) if parent_kind else None
            parent_ok = parent_kind is None or not with_ancestors or (
                parent is not None and parent.assignable
            )
            assignable = entry.status in _ASSIGNABLE_STATUSES and parent_ok
            resolved[(kind, area_id)] = _replace_assignable(entry, assignable)
    return GeometryResolution(
        as_of,
        {key: value for key, value in resolved.items() if key[1] in requested[key[0]]},
    )


def _replace_assignable(entry: ResolvedGeometry, assignable: bool) -> ResolvedGeometry:
    if entry.assignable == assignable:
        return entry
    values = {name: getattr(entry, name) for name in entry.__dataclass_fields__}
    values['assignable'] = assignable
    return ResolvedGeometry(**values)


_SETUP_ORIGINS = frozenset({Version.ORIGIN_LEGACY_OBSERVATION, Version.ORIGIN_NEW_AREA})
SETUP_ORIGINS = _SETUP_ORIGINS


def removable_with_area(model: type[Model], objects: Iterable[Model], project_id: int) -> bool:
    """Whether a cascade may take these geometry rows along with their area.

    Only an area's own setup records go with it. A recorded physical change
    or retirement is relied-on history and keeps blocking the removal.
    """
    if model is not Version:
        return False
    return all(
        version.project_id == project_id and version.origin in _SETUP_ORIGINS
        for version in objects
    )


@dataclass(frozen=True)
class AreaSlice:
    """One stretch of dates with a constant recorded area; open ends are None."""

    start: date | None
    end: date | None
    area_sqm: Decimal | None
    capacity_area_sqm: Decimal | None = None

    def __post_init__(self) -> None:
        if self.capacity_area_sqm is None and self.area_sqm is not None:
            object.__setattr__(self, 'capacity_area_sqm', self.area_sqm)


class AreaTimeline:
    """An area's recorded size over time, for date-sliced capacity checks."""

    def __init__(self, slices: list[AreaSlice]) -> None:
        self.slices = slices

    @classmethod
    def constant(
        cls, area_sqm: Decimal | None, capacity_area_sqm: Decimal | None = None,
    ) -> AreaTimeline:
        """A timeline without versions keeps the present area everywhere."""
        return cls([AreaSlice(None, None, area_sqm, capacity_area_sqm)])

    def _slice_at(self, day: date) -> AreaSlice | None:
        for item in self.slices:
            if (item.start is None or item.start <= day) and (item.end is None or day <= item.end):
                return item
        return None

    def at(self, day: date) -> Decimal | None:
        """The recorded area on ``day``, or None when it is unknown or unavailable."""
        item = self._slice_at(day)
        return item.area_sqm if item is not None else None

    def capacity_at(self, day: date) -> Decimal | None:
        """The capacity limit on ``day``, or None when it is unknown or unavailable."""
        item = self._slice_at(day)
        return item.capacity_area_sqm if item is not None else None

    def between(self, start: date, end: date) -> list[AreaSlice]:
        """The slices overlapping ``[start, end]``, clipped to it."""
        return [
            AreaSlice(
                max(item.start or start, start),
                min(item.end or end, end),
                item.area_sqm,
                item.capacity_area_sqm,
            )
            for item in self.slices
            if (item.start is None or item.start <= end) and (item.end is None or start <= item.end)
        ]


def _timeline_slices(versions: list[GrowingAreaGeometryVersion]) -> list[AreaSlice]:
    applicable = [version for version in versions if not version.superseded]
    if not applicable:
        return []
    first = applicable[0]
    # Before an area's first observation its recorded size is unknown. Capacity
    # keeps using that observation there, as every check did before the
    # timeline existed; the dated reads still report those dates as unknown.
    observation = next(
        (
            version for version in versions
            if version.origin == Version.ORIGIN_LEGACY_OBSERVATION
            and (version is first or version.superseded)
        ),
        None,
    )
    before = observation.confirmed_area_sqm if observation else None
    before_capacity = (
        capacity_area(before, observation.length_m, observation.width_m)
        if observation else None
    )
    slices = [AreaSlice(None, first.effective_from - timedelta(days=1), before, before_capacity)]
    for index, version in enumerate(applicable):
        following = applicable[index + 1] if index + 1 < len(applicable) else None
        active = version.state == Version.STATE_ACTIVE
        area = version.confirmed_area_sqm if active else None
        limit = capacity_area(area, version.length_m, version.width_m) if active else None
        end = following.effective_from - timedelta(days=1) if following else None
        slices.append(AreaSlice(version.effective_from, end, area, limit))
    return slices


def bed_area_timelines(beds: Iterable[Bed]) -> dict[int, AreaTimeline]:
    """Recorded bed sizes over time, in one query for all beds."""
    beds = list(beds)
    grouped: dict[int, list[GrowingAreaGeometryVersion]] = {bed.pk: [] for bed in beds}
    if beds:
        for version in Version.objects.filter(bed_id__in=grouped).order_by('effective_from', 'pk'):
            grouped[version.bed_id].append(version)
    return {
        bed.pk: AreaTimeline(_timeline_slices(grouped[bed.pk])) if grouped[bed.pk]
        else AreaTimeline.constant(
            bed.area_sqm, capacity_area(bed.area_sqm, bed.length_m, bed.width_m),
        )
        for bed in beds
    }


class AvailabilityIndex:
    """Whether areas can take new assignments on given dates, loaded in bulk.

    An area is available on a day when its own version and every ancestor's
    (at that same day) is active, or unknown before the first observation.
    Retired and not-yet-available intervals are unavailable.
    """

    def __init__(
        self, project: Project, *, beds: Iterable[int] = (), fields: Iterable[int] = (),
        locations: Iterable[int] = (),
    ) -> None:
        self._timelines: dict[tuple[AreaKind, int], list[GrowingAreaGeometryVersion]] = {}
        self._present_parent: dict[tuple[AreaKind, int], int | None] = {}
        pending: dict[AreaKind, set[int]] = {
            'bed': set(beds), 'field': set(fields), 'location': set(locations),
        }
        for kind in reversed(AREA_KINDS):
            parents = _current_parents(project, kind, pending[kind])
            versions = _versions_by_owner(project, kind, parents)
            parent_kind = _PARENT_KIND[kind]
            for area_id, present_parent in parents.items():
                self._timelines[(kind, area_id)] = versions[area_id]
                self._present_parent[(kind, area_id)] = present_parent
                if parent_kind is None:
                    continue
                if present_parent:
                    pending[parent_kind].add(present_parent)
                pending[parent_kind].update(
                    version.parent_id for version in versions[area_id] if version.parent_id
                )

    def available(self, kind: AreaKind, area_id: int, day: date) -> bool:
        """Whether the area and its ancestors can take an assignment on ``day``."""
        key = (kind, area_id)
        if key not in self._timelines:
            return False
        versions = self._timelines[key]
        in_effect = [
            version for version in versions
            if not version.superseded and version.effective_from <= day
        ]
        if in_effect:
            current = in_effect[-1]
            if current.state != Version.STATE_ACTIVE:
                return False
            parent_id = current.parent_id
        else:
            if versions and versions[0].origin == Version.ORIGIN_NEW_AREA:
                return False
            parent_id = self._present_parent[key]
        parent_kind = _PARENT_KIND[kind]
        if parent_kind is None:
            return True
        return parent_id is not None and self.available(parent_kind, parent_id, day)

    def dimensions(self, kind: AreaKind, area_id: int, day: date) -> tuple[float, float] | None:
        """The recorded ``(width_m, length_m)`` in effect on ``day``, or None when unknown.

        Before the first observation the size is unknown; present values are
        never read back onto earlier dates (#916).
        """
        in_effect = [
            version for version in self._timelines.get((kind, area_id), [])
            if not version.superseded and version.effective_from <= day
        ]
        if not in_effect or in_effect[-1].state != Version.STATE_ACTIVE:
            return None
        current = in_effect[-1]
        if not current.width_m or not current.length_m:
            return None
        return current.width_m, current.length_m


def geometry_view_date(season: Season | None, today: date | None = None) -> date:
    """The date List, Graphic and Map resolve for a season view.

    A past or future season resolves at its start; the current season at the
    business date (today), so an observation within it is shown accurately.
    """
    today = today or date.today()
    if season is None:
        return today
    if season.start_date <= today <= season.end_date:
        return today
    return season.start_date


def area_timeline(
    project: Project, kind: AreaKind, area_id: int, *, limit: int,
) -> list[GrowingAreaGeometryVersion]:
    """Return one area's versions in chronological order, bounded by ``limit``."""
    return list(
        Version.objects.applicable().filter(project=project, **{f'{kind}_id': area_id})
        .select_related('original_season')
        .order_by('effective_from', 'pk')[:limit]
    )


# --- Keeping the timeline in step with saves of the present rows -----------

_creation_season: ContextVar[Season | None] = ContextVar('geometry_creation_season', default=None)


def project_season(project: Project, season_id: int | None) -> Season | None:
    """Return the project's active (not deleted) season with this ID, if any."""
    if season_id is None:
        return None
    return Season.objects.filter(project=project, pk=season_id).first()


@contextmanager
def geometry_creation_season(season: Season | None) -> Iterator[None]:
    """Date areas created inside this block from the season the user selected."""
    token = _creation_season.set(season)
    try:
        yield
    finally:
        _creation_season.reset(token)


def _initial_version(instance: Model, kind: AreaKind, facts: GeometryFacts) -> Version:
    season = _creation_season.get()
    if season is not None and season.project_id == instance.project_id:
        effective_from, origin = season.start_date, Version.ORIGIN_NEW_AREA
    else:
        # Without a chosen season nothing proves when the area began, so
        # earlier dates stay unknown rather than not yet available.
        season = None
        effective_from, origin = date.today(), Version.ORIGIN_LEGACY_OBSERVATION
    version = Version(
        project_id=instance.project_id, effective_from=effective_from, origin=origin,
        original_season=season, **{f'{kind}_id': instance.pk},
    )
    facts.apply_to(version, kind)
    return version


_deferred_initial: ContextVar[list[Version] | None] = ContextVar(
    'geometry_deferred_initial_versions', default=None,
)


@contextmanager
def batched_initial_versions() -> Iterator[None]:
    """Insert the first versions of areas created in this block with one query."""
    pending: list[Version] = []
    token = _deferred_initial.set(pending)
    try:
        yield
    finally:
        _deferred_initial.reset(token)
    Version.objects.bulk_create(pending, batch_size=500)


def mirror_version(
    kind: AreaKind, area_id: int, *, today: date | None = None, lock: bool = False,
) -> GrowingAreaGeometryVersion | None:
    """The version the present row mirrors: in effect today, else the first one."""
    today = today or date.today()
    queryset = Version.objects.applicable().filter(**{f'{kind}_id': area_id})
    if lock:
        queryset = queryset.select_for_update()
    current = queryset.filter(effective_from__lte=today).order_by('-effective_from', '-pk').first()
    return current or queryset.order_by('effective_from', 'pk').first()


def replaceable_setup(versions: list[Version], season: Season) -> Version | None:
    """The setup record a physical change from this season replaces, if any."""
    if not versions or versions[0].state != Version.STATE_ACTIVE:
        return None
    first = versions[0]
    if (
        first.origin == Version.ORIGIN_LEGACY_OBSERVATION
        and season.start_date <= first.effective_from <= season.end_date
    ):
        return first
    if first.origin == Version.ORIGIN_NEW_AREA and first.effective_from == season.start_date:
        return first
    return None


def sync_saved_area(instance: Model, *, created: bool) -> None:
    """Keep the dated timeline consistent with a saved Location, Field or Bed.

    Creation records the first version. A later save that changes the recorded
    measurements or parent corrects the version the present row mirrors; names,
    notes, conditions and layout writes leave the timeline untouched.
    """
    kind = area_kind(instance)
    facts = GeometryFacts.from_area(instance)
    if created:
        initial = _initial_version(instance, kind, facts)
        pending = _deferred_initial.get()
        if pending is None:
            initial.save()
        else:
            pending.append(initial)
        return
    version = mirror_version(kind, instance.pk, lock=True)
    if version is None:
        _initial_version(instance, kind, facts).save()
        return
    if GeometryFacts.from_version(version) == facts:
        return
    correct_version(version, facts)


def correct_version(version: GrowingAreaGeometryVersion, facts: GeometryFacts) -> None:
    """Correct the facts of one version in place, keeping its interval."""
    facts.apply_to(version, version.kind)
    version.revision += 1
    version.save()


class GeometryHistoryConflict(Exception):
    """A bulk write would rewrite a recorded physical change or retirement."""


def reconcile_project_geometry(project: Project) -> None:
    """Bring the timeline in step after bulk writes such as a project restore.

    An area without any version gets an observation from today. An area whose
    present facts differ from its mirrored setup record corrects that record.
    A recorded physical change or retirement is never rewritten this way;
    the write is refused instead. Later scheduled versions are never removed.
    """
    today = date.today()
    for kind, model in AREA_MODELS.items():
        rows = list(model.objects.filter(project=project).order_by('pk'))
        created: list[Version] = []
        for row, facts, mirrored in _geometry_reconciliation(project, kind, rows, today):
            if mirrored is None:
                created.append(_initial_version(row, kind, facts))
            else:
                correct_version(mirrored, facts)
        Version.objects.bulk_create(created)


def validate_project_geometry_target(
    project: Project, target_rows: dict[type, list[Model]],
) -> None:
    """Check proposed area rows against the same timelines as reconciliation."""
    today = date.today()
    for kind, model in AREA_MODELS.items():
        for _ in _geometry_reconciliation(project, kind, target_rows[model], today):
            pass


def _row_kind(row: dict[str, Any]) -> AreaKind | None:
    owners = [kind for kind in AREA_KINDS if row.get(f'{kind}_id') is not None]
    return owners[0] if len(owners) == 1 else None


def _row_facts(row: dict[str, Any]) -> GeometryFacts:
    area = row.get('confirmed_area_sqm')
    parent = row.get('parent_field_id') or row.get('parent_location_id')
    return GeometryFacts(
        row.get('length_m'), row.get('width_m'), Decimal(str(area)) if area is not None else None,
        row.get('measurement_basis'), parent,
    )


def _applicable_rows_by_owner(
    versions: Iterable[dict[str, Any]],
) -> dict[tuple[AreaKind, int], list[dict[str, Any]]]:
    grouped: dict[tuple[AreaKind, int], list[dict[str, Any]]] = {}
    for row in versions:
        kind = _row_kind(row)
        if kind is not None and not row.get('superseded'):
            grouped.setdefault((kind, row[f'{kind}_id']), []).append(row)
    for rows in grouped.values():
        rows.sort(key=lambda row: (str(row['effective_from']), row['id']))
    return grouped


def validate_geometry_timeline_rows(versions: Iterable[dict[str, Any]]) -> None:
    """Refuse a reconstructed timeline the database constraints would reject.

    A full project restore checks this before writing, in preview and in
    execution alike, so both report the same inconsistent target (#1981).
    """
    versions = list(versions)
    for row in versions:
        kind = _row_kind(row)
        parents = {row.get('parent_location_id'), row.get('parent_field_id')} - {None}
        if (
            kind is None
            or (kind == 'location' and parents)
            or (kind == 'field' and row.get('parent_field_id') is not None)
            or (kind == 'bed' and row.get('parent_location_id') is not None)
            or row.get('state') not in (Version.STATE_ACTIVE, Version.STATE_RETIRED)
            or (row.get('superseded') and row.get('origin') not in _SETUP_ORIGINS)
            or any(
                row.get(name) is not None and float(row[name]) <= 0
                for name in ('length_m', 'width_m', 'confirmed_area_sqm')
            )
        ):
            raise GeometryHistoryConflict(f'invalid geometry version {row.get("id")}')
    for (kind, owner), rows in _applicable_rows_by_owner(versions).items():
        dates = [str(row['effective_from']) for row in rows]
        if len(set(dates)) != len(dates):
            raise GeometryHistoryConflict(f'{kind} {owner} has two versions on one date')


def align_area_rows_to_timeline(
    areas: dict[AreaKind, dict[str, dict[str, Any]]],
    versions: Iterable[dict[str, Any]],
    today: date | None = None,
) -> None:
    """Make present measurements mirror the restored version in effect today.

    The timeline is the authority: a historical snapshot may predate a
    physical change that has since come into effect.
    """
    today_iso = (today or date.today()).isoformat()
    for (kind, owner), rows in _applicable_rows_by_owner(versions).items():
        area = areas[kind].get(str(owner))
        if area is None:
            continue
        in_effect = [row for row in rows if str(row['effective_from']) <= today_iso]
        facts = _row_facts(in_effect[-1] if in_effect else rows[0])
        parent_attname = _PARENT_ATTNAME[kind]
        present = GeometryFacts.from_measurements(
            kind, area.get('length_m'), area.get('width_m'),
            None if kind == 'location' else area.get('area_sqm'),
            area.get(parent_attname) if parent_attname else None,
        )
        if present == facts:
            continue
        area['length_m'], area['width_m'] = facts.length_m, facts.width_m
        if kind != 'location':
            area['area_sqm'] = (
                str(area_in_notation(kind, facts.area_sqm)) if facts.area_sqm is not None
                else None
            )
            area[parent_attname] = facts.parent_id


def _geometry_reconciliation(
    project: Project, kind: AreaKind, rows: list[Model], today: date,
) -> Iterator[tuple[Model, GeometryFacts, Version | None]]:
    owner = f'{kind}_id'
    # Read one applicable mirror per area: the latest in effect today, or
    # the earliest future version if none is in effect.
    versions = {
        version.owner_id: version
        for version in Version.objects.applicable()
        .filter(project=project, **{f'{owner}__in': [row.pk for row in rows]})
        .annotate(mirror_rank=Window(
            expression=RowNumber(),
            partition_by=F(owner),
            order_by=[
                Case(When(effective_from__lte=today, then=F('effective_from')))
                .desc(nulls_last=True),
                Case(When(effective_from__lte=today, then=F('pk'))).desc(nulls_last=True),
                F('effective_from').asc(),
                F('pk').asc(),
            ],
        ))
        .filter(mirror_rank=1)
        .order_by()
    }
    for row in rows:
        facts = GeometryFacts.from_area(row)
        mirrored = versions.get(row.pk)
        if mirrored is None:
            yield row, facts, None
            continue
        if GeometryFacts.from_version(mirrored) == facts:
            continue
        if mirrored.origin not in _SETUP_ORIGINS:
            raise GeometryHistoryConflict(f'{kind} {row.pk} has dated geometry history')
        yield row, facts, mirrored


def refresh_present_mirrors(project: Project, *, actor_label: str = '') -> None:
    """Copy a dated change that has come into effect onto its present row.

    Only physical changes and retirements can make the present measurements
    fall behind; without any in effect this costs one query. Each refreshed
    row records an internal revision so project history stays complete.
    """
    from farm.history.actors import GEOMETRY_SOURCE_REVISION, confirmed_geometry_revision_id
    from farm.history.records import _serialize_instance, record_entity_revision
    from farm.models import EntityRevision

    today = date.today()
    owners = set(
        Version.objects.applicable().filter(project=project, effective_from__lte=today)
        .exclude(origin__in=_SETUP_ORIGINS)
        .values_list('location_id', 'field_id', 'bed_id'),
    )
    for location_id, field_id, bed_id in owners:
        kind: AreaKind = 'bed' if bed_id else 'field' if field_id else 'location'
        area_id = bed_id or field_id or location_id
        row = AREA_MODELS[kind].objects.select_for_update().filter(pk=area_id).first()
        mirrored = mirror_version(kind, area_id, today=today)
        if row is None or mirrored is None:
            continue
        facts = GeometryFacts.from_version(mirrored)
        if GeometryFacts.from_area(row) == facts:
            continue
        write_present_facts(row, facts)
        snapshot = {**_serialize_instance(row), '_project_version_internal': True}
        source_revision = confirmed_geometry_revision_id(project, kind, row.pk, mirrored)
        if source_revision is not None:
            snapshot[GEOMETRY_SOURCE_REVISION] = source_revision
        record_entity_revision(
            project=project, entity_type=kind, object_id=row.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
            display_name=row.name, changed_fields=['geometry'], user_name=actor_label,
            attribute_actor=False,
        )


def write_present_facts(area: Model, facts: GeometryFacts) -> list[str]:
    """Copy facts onto the present row without re-entering the save hook."""
    kind = area_kind(area)
    values: dict[str, Any] = {'length_m': facts.length_m, 'width_m': facts.width_m}
    if kind != 'location':
        values['area_sqm'] = (
            area_in_notation(kind, facts.area_sqm) if facts.area_sqm is not None else None
        )
        values['location_id' if kind == 'field' else 'field_id'] = facts.parent_id
    changed = [name for name, value in values.items() if getattr(area, name) != value]
    if changed:
        for name, value in values.items():
            setattr(area, name, value)
        area._skip_geometry_sync = True
        try:
            area.save(update_fields=[*values, 'updated_at'])
        finally:
            area._skip_geometry_sync = False
    return changed


def scheduled_dimensions(area: Model) -> list[tuple[float | None, float | None]]:
    """Width and length of the area's active versions that start after today."""
    kind = area_kind(area)
    return list(
        Version.objects.applicable().filter(
            **{f'{kind}_id': area.pk}, effective_from__gt=date.today(),
            state=Version.STATE_ACTIVE,
        ).values_list('width_m', 'length_m'),
    )
