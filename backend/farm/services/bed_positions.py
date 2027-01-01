"""Where the beds of a parcel lie after Graphic changed its length (#3364).

A saved bed position is an offset in the padded frame of its parcel, so the
same offset means another place once the parcel has another size. This module
keeps every bed at its place in metres from the parcel's origin and moves the
beds that then stick out along the length:

- A bed that fits moves to the nearest free place inside the parcel, without
  overlapping another bed or a crop placed directly on the parcel. It never
  moves across the width and keeps its length.
- The beds move one after another, the one nearest to the origin first (then
  the lower ID); every other bed counts where it lies at that moment. A bed
  without a free place keeps its position.
- Only beds that stick out move; no bed is pushed aside.

The frontend twin (``pages/graphicalParcelLength.ts``) is pinned to this by
``tests/fixtures/beds_follow_parcel.json``. Design:
docs/growing-area-geometry-history.md.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import date
from typing import Any

from django.db.models import Q
from django.utils import timezone

from farm.history.records import (
    _diff_changed_fields,
    _entity_type_for,
    _serialize_instances_bulk,
    record_entity_revisions_bulk,
)
from farm.models import BedLayout, EntityRevision, Field, PlantingPlan, Project
from farm.services.beds_follow_parcel import SAME_LENGTH_TOLERANCE_M, ParcelLengthChange
from farm.services.graphic_child_placement import (
    area_dimensions,
    area_units_per_meter,
    in_seasons_between,
)
from farm.services.growing_area_geometry import STATUS_ACTIVE, GeometryFacts, resolve_geometry
from farm.services.plant_layouts import layout_bounds, layout_parts

# Shared with the overlap check of a moved area.
POSITION_TOLERANCE_M = 1e-6


@dataclass(frozen=True)
class Footprint:
    """A rectangle in metres from the parcel's origin: x across, y along its length."""

    x: float
    y: float
    width: float
    length: float

    def overlaps_across(self, other: Footprint) -> bool:
        """Whether both take up the same part of the parcel's width."""
        return _overlap(self.x, self.width, other.x, other.width)


def _overlap(start: float, extent: float, other: float, other_extent: float) -> bool:
    """Whether two ranges share more than an edge; a plant without extent lies inside one."""
    return (
        start + extent > other + POSITION_TOLERANCE_M
        and other + other_extent > start + POSITION_TOLERANCE_M
    )


def _nearest_start(bed: Footprint, obstacles: Iterable[Footprint], room: float) -> float | None:
    """The free start between 0 and ``room`` nearest to the bed; the smaller one of two."""
    target = min(max(bed.y, 0), room)
    below = above = target
    # The ranges of starts at which the bed would overlap an obstacle.
    blocked = sorted((item.y - bed.length, item.y + item.length) for item in obstacles)
    for start, end in blocked:
        if start + POSITION_TOLERANCE_M < above < end - POSITION_TOLERANCE_M:
            above = end
    for start, end in sorted(blocked, key=lambda item: item[1], reverse=True):
        if start + POSITION_TOLERANCE_M < below < end - POSITION_TOLERANCE_M:
            below = start
    free = [
        start for start in (below, above)
        if -POSITION_TOLERANCE_M <= start <= room + POSITION_TOLERANCE_M
    ]
    if not free:
        return None
    return min(max(min(free, key=lambda start: (abs(start - bed.y), start)), 0), room)


def starts_inside(
    beds: Mapping[int, Footprint], movable: Collection[int], crops: Collection[Footprint],
    parcel_length_m: float,
) -> dict[int, float]:
    """The new starts along the length of the movable beds that stick out and find a place."""
    def room(bed: Footprint) -> float | None:
        free = parcel_length_m - bed.length
        return max(free, 0) if free >= -float(SAME_LENGTH_TOLERANCE_M) else None

    def sticks_out(bed: Footprint) -> bool:
        space = room(bed)
        return space is not None and not (
            -POSITION_TOLERANCE_M <= bed.y <= space + POSITION_TOLERANCE_M
        )

    current = dict(beds)
    moved: dict[int, float] = {}
    for pk in sorted(filter(lambda pk: sticks_out(beds[pk]), movable),
                     key=lambda pk: (beds[pk].y, pk)):
        bed = beds[pk]
        obstacles = [*crops, *(other for key, other in current.items() if key != pk)]
        start = _nearest_start(
            bed, (item for item in obstacles if bed.overlaps_across(item)), room(bed),
        )
        if start is not None:
            moved[pk] = start
            current[pk] = replace(bed, y=start)
    return moved


def _crop_footprints(
    parcel: Field, *, starts_on: date | None, ends_on: date | None,
) -> list[Footprint]:
    """Everything planted directly on the parcel: drawn layouts and individual plants."""
    plans = in_seasons_between(
        PlantingPlan.objects.filter(
            project_id=parcel.project_id, parcel_id=parcel.pk, season__deleted_at__isnull=True,
        ).exclude(Q(layout={}) & Q(individual_positions=[])),
        starts_on=starts_on, ends_on=ends_on,
    )
    footprints = []
    for layout, stems in plans.values_list('layout', 'individual_positions'):
        for part in layout_parts(layout) if layout else ():
            left, top, right, bottom = map(float, layout_bounds(part))
            footprints.append(Footprint(left, top, right - left, bottom - top))
        footprints.extend(Footprint(stem['x_m'], stem['y_m'], 0, 0) for stem in stems or ())
    return footprints


@dataclass(frozen=True)
class BedMove:
    """The saved offset of one bed before and after its parcel's change."""

    layout: BedLayout
    after: tuple[float, float]

    @property
    def record(self) -> dict[str, Any]:
        """JSON for the batch and its checked inverse."""
        return {
            'bed': self.layout.bed_id, 'before': [self.layout.x, self.layout.y],
            'after': list(self.after),
        }


def _locked_layouts(
    project: Project, *, lock: bool, **filters: Any,
) -> list[BedLayout]:
    layouts = BedLayout.objects.filter(project=project, **filters).order_by('bed_id')
    return list(layouts.select_for_update(no_key=True) if lock else layouts)


def bed_moves(
    parcel: Field, change: ParcelLengthChange, following: Mapping[int, GeometryFacts], *,
    as_of: date, starts_on: date | None, ends_on: date | None, lock: bool,
) -> list[BedMove]:
    """New offsets of the parcel's beds with a saved position.

    ``following`` holds the new facts of the beds that change with the parcel.
    A longer parcel moves only those; a shorter one every bed that sticks out.
    """
    project = parcel.project
    previous_size, size = (
        area_dimensions(facts) for facts in (change.previous, change.proposed)
    )
    if previous_size is None or size is None:
        return []
    layouts = _locked_layouts(project, lock=lock, bed__field_id=parcel.pk)
    if not layouts:
        return []
    old_x, old_y = area_units_per_meter('bed', previous_size)
    new_x, new_y = area_units_per_meter('bed', size)
    geometry = resolve_geometry(
        project, as_of, beds=[layout.bed_id for layout in layouts], with_ancestors=False,
    )
    places: dict[int, tuple[float, float]] = {}
    beds: dict[int, Footprint] = {}
    movable: set[int] = set()
    for layout in layouts:
        pk = layout.bed_id
        entry = geometry.get('bed', pk)
        if entry is None or entry.status != STATUS_ACTIVE or entry.parent_id != parcel.pk:
            continue
        places[pk] = layout.x / old_x, layout.y / old_y
        across = layout.runs_across_parcel
        bed_size = area_dimensions(following.get(pk, entry), across=across)
        if bed_size is None:
            continue
        beds[pk] = Footprint(*places[pk], *bed_size)
        if not across and (change.shortens or pk in following):
            movable.add(pk)
    starts = starts_inside(
        beds, movable, _crop_footprints(parcel, starts_on=starts_on, ends_on=ends_on), size[1],
    )
    return [
        BedMove(layout, (places[pk][0] * new_x, starts.get(pk, places[pk][1]) * new_y))
        for layout in layouts if (pk := layout.bed_id) in places
    ]


class BedPositionsChanged(Exception):
    """A bed moved after it was placed with its parcel."""


def recorded_moves(
    project: Project, records: list[dict[str, Any]], *, source: str, target: str,
) -> list[BedMove]:
    """Saved moves from ``source`` to ``target``, locked and still at ``source``."""
    layouts = {
        layout.bed_id: layout for layout in _locked_layouts(
            project, lock=True, bed_id__in=[record['bed'] for record in records],
        )
    }
    moves = []
    for record in records:
        layout = layouts.get(record['bed'])
        if layout is None or [layout.x, layout.y] != record[source]:
            raise BedPositionsChanged
        moves.append(BedMove(layout, tuple(record[target])))
    return moves


def save_bed_moves(project: Project, moves: list[BedMove], *, actor_label: str) -> None:
    """Write the new offsets with their internal history records, in a fixed number of queries."""
    changed = [move for move in moves if (move.layout.x, move.layout.y) != move.after]
    if not changed:
        return
    ids = [move.layout.pk for move in changed]
    previous = _serialize_instances_bulk(BedLayout, ids, project=project)
    now = timezone.now()
    for move in changed:
        move.layout.x, move.layout.y = move.after
        move.layout.updated_at = now
    BedLayout.objects.bulk_update(
        [move.layout for move in changed], ['x', 'y', 'updated_at'], batch_size=500,
    )
    snapshots = _serialize_instances_bulk(BedLayout, ids, project=project)
    record_entity_revisions_bulk(project=project, user_name=actor_label, entries=[
        {
            'entity_type': _entity_type_for(move.layout), 'object_id': move.layout.pk,
            'action': EntityRevision.ACTION_UPDATED,
            'snapshot': {**snapshots[move.layout.pk], '_project_version_internal': True},
            'changed_fields': _diff_changed_fields(
                previous[move.layout.pk], snapshots[move.layout.pk],
            ),
        }
        for move in changed
    ])
