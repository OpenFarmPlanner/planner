"""How beds follow when the length of their parcel changes (#3358).

The one rule for every change of a parcel's length, for the whole period in
which the new length applies:

- A bed as long as the parcel gets the parcel's new length.
- A shorter bed stays as it is, unless it no longer fits: then it gets the new
  length as well.

Beds without length and width, beds that run across the parcel and beds that
are not available in the period stay as they are. The rule only calculates;
geometry_changes.py checks the result and saves it with the parcel. Design:
docs/growing-area-geometry-history.md.
"""

from __future__ import annotations

from collections.abc import Iterable
from copy import copy
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.utils import timezone

from farm.history.records import (
    _diff_changed_fields,
    _serialize_instances_bulk,
    record_entity_revisions_bulk,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    EntityRevision,
    GrowingAreaGeometryVersion,
    Project,
    Season,
)
from farm.services.area_containment import AREA_COLUMN_MAX, violation_code
from farm.services.growing_area_geometry import (
    GeometryFacts,
    area_in_notation,
    merge_facts,
    replaceable_setup,
)

Version = GrowingAreaGeometryVersion
# Half of 0.01 ft: a length entered from its rounded display in another unit
# (20 m shows as 65.62 ft) is the same length.
SAME_LENGTH_TOLERANCE_M = Decimal('0.001524')


def _metres(value: float) -> Decimal:
    return Decimal(str(round(value, 9)))


def _longer(length_m: float, other_m: float) -> bool:
    return _metres(length_m) - _metres(other_m) > SAME_LENGTH_TOLERANCE_M


def is_same_length(length_m: float, other_m: float) -> bool:
    """Whether two lengths differ by no more than the rounding of their display."""
    return not _longer(length_m, other_m) and not _longer(other_m, length_m)


@dataclass(frozen=True)
class ParcelLengthChange:
    """A parcel whose recorded length changes from one known value to another."""

    previous: GeometryFacts
    proposed: GeometryFacts

    @classmethod
    def between(
        cls, previous: GeometryFacts, proposed: GeometryFacts,
    ) -> ParcelLengthChange | None:
        """The change of length, or None when the length stays or is unknown on one side."""
        if (
            not previous.length_m or not proposed.length_m
            or is_same_length(previous.length_m, proposed.length_m)
        ):
            return None
        return cls(previous, proposed)

    @property
    def shortens(self) -> bool:
        return self.proposed.length_m < self.previous.length_m

    def bed_facts(self, bed: GeometryFacts, *, runs_across: bool) -> GeometryFacts | None:
        """The bed's facts with the parcel's new length, or None when the bed stays."""
        if (
            runs_across or bed.basis != Version.BASIS_DIMENSIONS
            or not self._reaches(bed.length_m)
        ):
            return None
        facts = merge_facts('bed', bed, {'length_m': self.proposed.length_m})
        area = facts.area_sqm
        if area is None or not Bed.MIN_AREA_SQM <= area <= AREA_COLUMN_MAX['bed']:
            return None
        if not self.shortens and violation_code('bed', area, self.proposed.area_sqm):
            return None
        return facts

    def _reaches(self, length_m: float) -> bool:
        if is_same_length(length_m, self.previous.length_m):
            return True
        if not self.shortens or not _longer(length_m, self.proposed.length_m):
            return False
        # Longer than the parcel was, yet within its width: the bed runs across.
        width = self.previous.width_m
        return not (
            _longer(length_m, self.previous.length_m) and width and not _longer(length_m, width)
        )


@dataclass(frozen=True)
class FollowingBed:
    """One recorded interval of a bed and its facts after the parcel's change."""

    bed: Bed
    version: Version
    before: GeometryFacts
    after: GeometryFacts
    # Days the new facts apply to; an open start also covers the dates before a first
    # legacy observation.
    start: date | None
    end: date | None
    # Starts a new version on this day; None corrects ``version`` in place.
    starts_on: date | None = None
    replaces_setup: bool = False
    # The bed is recorded beyond the parcel's period, where its old facts stay.
    resumes_on: date | None = None

    @property
    def shortens(self) -> bool:
        return self.after.length_m < self.before.length_m

    def covers(self, day: date) -> bool:
        return (self.start is None or self.start <= day) and (self.end is None or day <= self.end)


def _interval(
    versions: list[Version], index: int, start: date | None, end: date | None,
) -> tuple[date | None, date | None] | None:
    """The part of a version's interval inside the period, or None outside of it."""
    version = versions[index]
    open_start = index == 0 and version.origin == Version.ORIGIN_LEGACY_OBSERVATION
    first = None if open_start else version.effective_from
    last = (
        versions[index + 1].effective_from - timedelta(days=1)
        if index + 1 < len(versions) else None
    )
    if start is not None:
        first = start if first is None else max(first, start)
    if end is not None:
        last = end if last is None else min(last, end)
    return None if first is not None and last is not None and first > last else (first, last)


def _bed_timelines(
    project: Project, beds: Iterable[int], *, lock: bool,
) -> dict[int, list[Version]]:
    timelines: dict[int, list[Version]] = {bed_id: [] for bed_id in beds}
    versions = Version.objects.applicable().filter(
        project=project, bed_id__in=timelines,
    ).order_by('effective_from', 'pk')
    if lock:
        versions = versions.select_for_update()
    for version in versions:
        timelines[version.bed_id].append(version)
    return timelines


def _beds_across(beds: Iterable[int]) -> set[int]:
    return set(BedLayout.objects.filter(
        bed_id__in=beds, runs_across_parcel=True,
    ).values_list('bed_id', flat=True))


def beds_following(
    project: Project, parcel_id: int, change: ParcelLengthChange, *,
    start: date | None, end: date | None, physical_season: Season | None = None,
    lock: bool = False,
) -> list[FollowingBed]:
    """The beds that change with their parcel in the period of its new length.

    ``start`` is open for a parcel's first legacy observation. A physical change
    from ``physical_season`` replaces a bed's first setup like the parcel's own.
    """
    rows = Bed.objects.filter(project=project, field_id=parcel_id).order_by('pk')
    if lock:
        rows = rows.select_for_update(no_key=True)
    beds = {bed.pk: bed for bed in rows}
    if not beds:
        return []
    across = _beds_across(beds)
    following: list[FollowingBed] = []
    for bed_id, versions in _bed_timelines(project, beds, lock=lock).items():
        setup = replaceable_setup(versions, physical_season) if physical_season else None
        for index, version in enumerate(versions):
            if version.state != Version.STATE_ACTIVE or version.parent_field_id != parcel_id:
                continue
            before = GeometryFacts.from_version(version)
            after = change.bed_facts(before, runs_across=bed_id in across)
            interval = _interval(versions, index, start, end)
            if after is None or interval is None:
                continue
            replaces = version is setup
            first = start if replaces else interval[0]
            following.append(FollowingBed(
                bed=beds[bed_id], version=version, before=before, after=after,
                start=first, end=interval[1],
                starts_on=first if replaces or (
                    start is not None and version.effective_from < start
                ) else None,
                replaces_setup=replaces,
                resumes_on=_resume_day(versions, index, end),
            ))
    return following


def _resume_day(versions: list[Version], index: int, end: date | None) -> date | None:
    if end is None:
        return None
    day = end + timedelta(days=1)
    is_last = index + 1 == len(versions)
    return day if is_last or versions[index + 1].effective_from > day else None


def length_summary(
    before: Iterable[GeometryFacts], after: Iterable[GeometryFacts], bed_ids: Iterable[int],
) -> dict[str, Any]:
    """Number of beds and lengths for the message; no old length when the beds differed."""
    old, new = list(before), list(after)
    same = all(is_same_length(facts.length_m, old[0].length_m) for facts in old)
    return {
        'count': len(set(bed_ids)),
        'previous_length_m': old[0].length_m if same else None,
        'length_m': new[0].length_m,
    }


# --- Saving and its inverse ---------------------------------------------------

def _facts_json(facts: GeometryFacts) -> dict[str, Any]:
    return {
        'length_m': facts.length_m, 'width_m': facts.width_m,
        'area_sqm': f'{facts.area_sqm.normalize():f}', 'basis': facts.basis,
        'parent_id': facts.parent_id,
    }


def _facts_from_json(data: dict[str, Any]) -> GeometryFacts:
    return GeometryFacts(
        data['length_m'], data['width_m'], Decimal(data['area_sqm']), data['basis'],
        data['parent_id'],
    )


def change_signature(beds: Iterable[FollowingBed]) -> list[list[Any]]:
    """What the beds change, independent of the versions that carry it."""
    return sorted(
        ([item.bed.pk, _facts_json(item.before), _facts_json(item.after)] for item in beds),
        key=str,
    )


def record_signature(records: list[dict[str, Any]]) -> list[list[Any]]:
    """The signature of saved records, see ``change_signature``."""
    return sorted(([item['bed'], item['before'], item['after']] for item in records), key=str)


def _new_version(
    item: FollowingBed, day: date, facts: GeometryFacts, season_id: int | None,
) -> Version:
    version = Version(
        project_id=item.bed.project_id, bed_id=item.bed.pk, effective_from=day,
        origin=Version.ORIGIN_PHYSICAL_CHANGE, original_season_id=season_id,
    )
    facts.apply_to(version, 'bed')
    return version


def _correct_versions(corrections: list[tuple[Version, GeometryFacts]]) -> None:
    now = timezone.now()
    for version, facts in corrections:
        facts.apply_to(version, 'bed')
        version.revision += 1
        version.updated_at = now
    Version.objects.bulk_update([version for version, _facts in corrections], [
        'length_m', 'width_m', 'confirmed_area_sqm', 'measurement_basis', 'parent_field',
        'revision', 'updated_at',
    ])


def save_following_beds(
    project: Project, beds: list[FollowingBed], *, season_id: int | None,
    resume_season_id: int | None, actor_label: str, batch: BatchOperation,
) -> list[dict[str, Any]]:
    """Write the beds' new facts and return the records their inverse needs."""
    setups = [item.version.pk for item in beds if item.replaces_setup]
    if setups:
        Version.objects.filter(pk__in=setups).update(superseded=True)
    started = {
        index: _new_version(item, item.starts_on, item.after, season_id)
        for index, item in enumerate(beds) if item.starts_on is not None
    }
    resumed = {
        index: _new_version(item, item.resumes_on, item.before, resume_season_id)
        for index, item in enumerate(beds) if item.resumes_on is not None
    }
    Version.objects.bulk_create([*started.values(), *resumed.values()], batch_size=500)
    _correct_versions([
        (item.version, item.after) for item in beds if item.starts_on is None
    ])
    _refresh_beds(project, [item.bed for item in beds], actor_label=actor_label, batch=batch)
    return [
        {
            'bed': item.bed.pk,
            'version': started[index].pk if index in started else item.version.pk,
            'created': index in started,
            'setup': item.version.pk if item.replaces_setup else None,
            'resumed': resumed[index].pk if index in resumed else None,
            'before': _facts_json(item.before), 'after': _facts_json(item.after),
        }
        for index, item in enumerate(beds)
    ]


class FollowingBedsChanged(Exception):
    """A bed changed after it followed its parcel."""


def recorded_beds_inverse(
    project: Project, records: list[dict[str, Any]], batch: BatchOperation, *,
    start: date | None, end: date | None,
) -> list[FollowingBed]:
    """The saved changes the other way round, locked and unchanged since.

    Raises ``FollowingBedsChanged`` when a bed no longer has the saved facts or
    a later version relies on them.
    """
    ids = sorted({record['bed'] for record in records})
    beds = Bed.objects.select_for_update(no_key=True).filter(
        project=project, pk__in=ids,
    ).order_by('pk').in_bulk()
    timelines = _bed_timelines(project, ids, lock=True)
    own = {record[key] for record in records for key in ('version', 'resumed')}
    if any(
        version.created_at > batch.created_at and version.pk not in own
        for versions in timelines.values() for version in versions
    ):
        raise FollowingBedsChanged
    inverse = []
    for record in records:
        versions = timelines[record['bed']]
        by_id = {version.pk: index for index, version in enumerate(versions)}
        index = by_id.get(record['version'])
        before, after = _facts_from_json(record['before']), _facts_from_json(record['after'])
        resumed = by_id.get(record['resumed'])
        if (
            record['bed'] not in beds or index is None
            or GeometryFacts.from_version(versions[index]) != after
            or (record['resumed'] is not None and (
                resumed is None or GeometryFacts.from_version(versions[resumed]) != before
            ))
        ):
            raise FollowingBedsChanged
        first, last = _interval(versions, index, start, end) or (start, end)
        inverse.append(FollowingBed(
            bed=beds[record['bed']], version=versions[index], before=after, after=before,
            start=first, end=last,
        ))
    return inverse


def save_recorded_inverse(
    project: Project, records: list[dict[str, Any]], inverse: list[FollowingBed], *,
    actor_label: str, batch: BatchOperation,
) -> None:
    """Restore the beds' earlier facts exactly as they were recorded."""
    by_version = {item.version.pk: item for item in inverse}
    removed = [record['version'] for record in records if record['created']]
    removed += [record['resumed'] for record in records if record['resumed'] is not None]
    if removed:
        Version.objects.filter(project=project, pk__in=removed).delete()
    setups = [record['setup'] for record in records if record['setup'] is not None]
    if setups and Version.objects.filter(
        project=project, pk__in=setups, superseded=True,
    ).update(superseded=False) != len(setups):
        raise FollowingBedsChanged
    _correct_versions([
        (by_version[record['version']].version, by_version[record['version']].after)
        for record in records if not record['created']
    ])
    _refresh_beds(project, [item.bed for item in inverse], actor_label=actor_label, batch=batch)


def _refresh_beds(
    project: Project, beds: Iterable[Bed], *, actor_label: str, batch: BatchOperation,
) -> None:
    """Mirror the versions in effect today on the bed rows and record their revisions."""
    rows = {bed.pk: copy(bed) for bed in beds}
    previous = _serialize_instances_bulk(Bed, list(rows), project=project)
    today, now = date.today(), timezone.now()
    changed: list[Bed] = []
    for bed_id, versions in _bed_timelines(project, rows, lock=False).items():
        current = [version for version in versions if version.effective_from <= today]
        facts = GeometryFacts.from_version(current[-1] if current else versions[0])
        bed = rows[bed_id]
        area = area_in_notation('bed', facts.area_sqm) if facts.area_sqm is not None else None
        if (bed.length_m, bed.width_m, bed.area_sqm) != (facts.length_m, facts.width_m, area):
            bed.length_m, bed.width_m, bed.area_sqm = facts.length_m, facts.width_m, area
            bed.updated_at = now
            changed.append(bed)
    Bed.objects.bulk_update(changed, ['length_m', 'width_m', 'area_sqm', 'updated_at'])
    snapshots = _serialize_instances_bulk(Bed, list(rows), project=project)
    record_entity_revisions_bulk(
        project=project, user_name=actor_label, batch_operation=batch, entries=[
            {
                'entity_type': 'bed', 'object_id': bed_id, 'action': EntityRevision.ACTION_UPDATED,
                'snapshot': snapshots[bed_id], 'display_name': rows[bed_id].name,
                'changed_fields': (
                    _diff_changed_fields(previous[bed_id], snapshots[bed_id]) or ['geometry']
                ),
            }
            for bed_id in rows
        ],
    )
