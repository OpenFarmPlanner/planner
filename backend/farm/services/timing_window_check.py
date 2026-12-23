"""Planting-plan hints for dates outside a crop's timing windows.

Never blocks saving. A date is only checked when the crop has effective
windows of the matching kind; without them there is no hint:

- direct sowing: the planting date (which is the sowing date) against the
  Direktsaat windows;
- transplanting from own propagation: the planting date against the
  Pflanzung windows. Only when the crop has no effective Pflanzung windows is
  the sowing date checked against the Anzucht windows instead. This uses
  the planned nursery sowing date, the planned propagation start, or the
  planting date minus the effective propagation duration;
- transplanting bought-in plants: the planting date against the Pflanzung windows.

The windows are those that apply in the plan's growing environment, the
cultivation environment of its parcel (or its bed's parcel): per kind the
windows limited to that environment, otherwise the general ones. A location
plan, or a parcel without an environment, uses only the general windows.

A plan with a growing method (#2912) uses, per kind, the method's windows
when it has any of that kind, otherwise the crop's; its propagation duration
is the method's when set. Two methods of the same cultivation type therefore
never share their windows.

General harvest periods are shown on the crop. Plan dates follow the plan's
explicit dates or its planting date and durations.

Each date is resolved in its own year (see ``farm/services/timing_windows.py``).
Details: ``docs/timing-windows.md``.
"""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

from farm.models import Bed, Crop, Field, PlantingPlan
from farm.services.crop_inheritance import (
    GeneralCropIndex,
    build_general_crop_index,
    resolve_crop_field,
    resolve_effective_timing_window_list,
)
from farm.services.growing_methods import plan_growing_method, resolve_plan_crop_field
from farm.services.planning_type import PERENNIAL
from farm.services.timing_windows import (
    KIND_DIRECT_SOWING,
    KIND_HARVEST,
    KIND_PLANTING,
    KIND_PRE_CULTIVATION,
    MethodTimingWindowIndex,
    TimingWindow,
    TimingWindowIndex,
    any_window_contains,
    applicable_windows,
    load_method_timing_window_index,
    load_timing_window_index,
    method_timing_windows,
    normalize_environment,
    windows_by_kind,
)

PRE_CULTIVATION = 'pre_cultivation'


@dataclass(frozen=True)
class TimingWindowFinding:
    """A plan date outside every applicable window of one kind.

    ``environment`` is the growing environment the windows are limited to, or
    ``None`` when the general windows applied.
    """

    kind: str
    checked_date: date
    windows: tuple[TimingWindow, ...]

    @property
    def environment(self) -> str | None:
        return self.windows[0].environment if self.windows else None

    def as_dict(self) -> dict[str, Any]:
        return {
            'kind': self.kind,
            'date': self.checked_date.isoformat(),
            'environment': self.environment,
            'windows': [window.as_dict() for window in self.windows],
        }


def plan_environment(plan: PlantingPlan) -> str | None:
    """The plan's final growing environment: its parcel's, or its bed's parcel's.

    ``None`` for a location plan, a plan without an area and a parcel without
    a recorded environment. Reads the related rows the plan list already
    selects (``bed__field``, ``parcel``).
    """
    area: Bed | Field | None = None
    if plan.bed_id:
        area = plan.bed.field
    elif plan.parcel_id:
        area = plan.parcel
    return normalize_environment(area.cultivation_environment if area else None)


def plan_uses_own_propagation(
    plan: PlantingPlan,
    crop: Crop,
    index: GeneralCropIndex | None,
) -> bool:
    """Whether the plan is transplanted from own Anzucht (same rule as the sowing-date column)."""
    if plan.cultivation_type:
        return plan.cultivation_type == PRE_CULTIVATION
    crop_type = resolve_crop_field(crop, 'cultivation_type', index)
    crop_types = resolve_crop_field(crop, 'cultivation_types', index) or []
    return crop_type == PRE_CULTIVATION or PRE_CULTIVATION in crop_types


def dates_to_check(
    plan: PlantingPlan,
    crop: Crop,
    kinds_with_windows: Collection[str],
    index: GeneralCropIndex | None = None,
) -> list[tuple[str, date]]:
    """The (window kind, date) pairs the plan is checked with.

    ``kinds_with_windows`` are the kinds the crop has effective windows of; it
    decides whether own propagation is checked by planting or by sowing date.
    """
    planting_date = plan.planting_date
    nursery_sowing = plan.planned_sowing_date or plan.planned_propagation_start_date
    if nursery_sowing and plan_uses_own_propagation(plan, crop, index) and (
        planting_date is None or KIND_PLANTING not in kinds_with_windows
    ):
        return [(KIND_PRE_CULTIVATION, nursery_sowing)]
    if planting_date is None:
        return []
    if plan.cultivation_type == PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT:
        return [(KIND_PLANTING, planting_date)]
    if not plan_uses_own_propagation(plan, crop, index):
        return [(KIND_DIRECT_SOWING, planting_date)]
    if KIND_PLANTING in kinds_with_windows:
        return [(KIND_PLANTING, planting_date)]
    propagation_days = resolve_plan_crop_field(plan, 'propagation_duration_days', index)
    if not propagation_days:
        return []
    try:
        return [(KIND_PRE_CULTIVATION, planting_date - timedelta(days=propagation_days))]
    except OverflowError:
        return []


class TimingWindowChecker:
    """Loads one project's windows once and checks any number of its plans.

    A list response therefore costs one extra query, whatever its length, and
    a second one once a plan with a growing method is checked.
    """

    def __init__(self, project_id: int, general_crop_index: GeneralCropIndex | None = None) -> None:
        self.project_id = project_id
        self._general_crop_index = general_crop_index
        self._windows: TimingWindowIndex | None = None
        self._method_windows: MethodTimingWindowIndex | None = None

    @property
    def general_crop_index(self) -> GeneralCropIndex:
        if self._general_crop_index is None:
            self._general_crop_index = build_general_crop_index(self.project_id)
        return self._general_crop_index

    @property
    def windows(self) -> TimingWindowIndex:
        if self._windows is None:
            self._windows = load_timing_window_index(project_id=self.project_id)
        return self._windows

    @property
    def method_windows(self) -> MethodTimingWindowIndex:
        if self._method_windows is None:
            self._method_windows = load_method_timing_window_index(project_id=self.project_id)
        return self._method_windows

    def plan_windows(self, plan: PlantingPlan) -> list[TimingWindow]:
        """The plan's windows before applicability: its method's per kind, else the crop's."""
        if plan.crop is None:
            return []
        crop_windows = resolve_effective_timing_window_list(
            plan.crop, self.windows, self.general_crop_index, plan.planning_type,
        ) if self.windows else []
        method = plan_growing_method(plan, self.general_crop_index)
        if method is None:
            return crop_windows
        own = self.method_windows.get(method.pk, [])
        if plan.planning_type == PERENNIAL:
            own = [window for window in own if window.kind != KIND_HARVEST]
        return method_timing_windows(crop_windows, own)

    def applicable_windows(self, plan: PlantingPlan) -> list[TimingWindow]:
        """The plan's windows (see :meth:`plan_windows`) that apply in its growing environment."""
        windows = self.plan_windows(plan)
        if not windows:
            return []
        return applicable_windows(windows, plan_environment(plan))

    def check_plan(self, plan: PlantingPlan) -> list[TimingWindowFinding]:
        crop = plan.crop
        effective = windows_by_kind(self.applicable_windows(plan))
        if crop is None or not effective:
            return []
        findings: list[TimingWindowFinding] = []
        checks = dates_to_check(plan, crop, effective.keys(), self.general_crop_index)
        for kind, checked_date in checks:
            windows = effective.get(kind)
            if windows and not any_window_contains(windows, checked_date):
                findings.append(TimingWindowFinding(kind, checked_date, tuple(windows)))
        return findings
