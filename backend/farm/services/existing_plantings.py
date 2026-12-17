"""Plantings established before the first recorded season (#2700).

A grower who starts with the application records crops already in the ground
with their actual field establishment only. Such an actual-only plan belongs to
the project's first recorded season, keeps its true historical start and has
no planned start. Its occupancy, harvest windows and first-bearing age follow
the operational schedule (:mod:`farm.services.operational_dates`); views clip
it to the selected season.

A perennial's clearing date is proposed from the actual establishment plus the
standing time. When that date lies before the plan's own season, the record
ends before it starts to count there: the grower revises the clearing date if
the crop is still standing, so a known stand is neither hidden nor extended
by an invented lifespan.
"""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, TypedDict

from farm.models import Season
from farm.services.crop_inheritance import GeneralCropIndex, resolve_crop_field

if TYPE_CHECKING:
    from farm.models import PlantingPlan


class ClearingDateReview(TypedDict):
    """Why a perennial established before its season needs a revised clearing date."""

    standing_time_end: date | None


def first_season(project_id: int) -> Season | None:
    """The project's earliest active season, the origin of plantings recorded before it."""
    return Season.objects.filter(project_id=project_id).order_by('start_date').first()


def area_check_day(recorded_start: date, season: Season | None) -> date:
    """The day an actual-only plan claims its growing area in its own season.

    An area set up with the first season did not exist in the application
    before it, so a planting established earlier claims it from that day.
    """
    if season is not None and recorded_start < season.start_date:
        return season.start_date
    return recorded_start


def clearing_date_review(
    plan: PlantingPlan, season: Season | None, crop_index: GeneralCropIndex | None = None,
) -> ClearingDateReview | None:
    """The clearing review of a perennial that was established before its season.

    The plan needs one when its clearing date is missing or does not reach past
    the first day of its own season. ``standing_time_end`` is the proposal from
    the actual establishment and the standing time when that has expired.
    """
    start = plan.operational_start_date
    if season is None or start is None or start >= season.start_date or not plan.crop_id:
        return None
    if resolve_crop_field(plan.crop, 'life_cycle', crop_index) != 'perennial':
        return None
    if plan.clearing_date is not None and plan.clearing_date > season.start_date:
        return None
    suggested = plan.suggested_clearing_date(crop_index)
    expired = suggested if suggested is not None and suggested <= season.start_date else None
    return {'standing_time_end': expired}
