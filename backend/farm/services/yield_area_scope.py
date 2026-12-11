"""Growing-area scope shared by the yield forecast and the season comparison.

A location filter covers plans assigned directly to the location and every
plan on its parcels and beds; a parcel filter covers the parcel's direct plans
and its beds' plans. A narrower filter never claims a plan that is assigned
only to a broader area or to no area at all (#1417, #2216).
"""

from dataclasses import dataclass
from datetime import date
from typing import Literal

from farm.models import Bed, Field, Location, PlantingPlan, Project
from farm.services.growing_area_geometry import AreaKind, RemovedAreaIndex

AreaExclusion = Literal['unassigned', 'broader_area']


@dataclass(frozen=True)
class GrowingAreaScope:
    location_id: int | None = None
    field_id: int | None = None
    bed_id: int | None = None

    @property
    def has_area_filter(self) -> bool:
        return any((self.location_id, self.field_id, self.bed_id))

    def includes_plan(self, plan: PlantingPlan) -> bool:
        if not self.has_area_filter:
            return True
        if plan.site_id is not None:
            return (self.location_id == plan.site_id and self.field_id is None
                    and self.bed_id is None and plan.site.project_id == plan.project_id)
        parcel = assigned_parcel(plan)
        return bool(parcel and (
            (self.location_id is None or parcel.location_id == self.location_id)
            and (self.field_id is None or parcel.pk == self.field_id)
            and (self.bed_id is None or plan.bed_id == self.bed_id)
        ))


def assigned_parcel(plan: PlantingPlan) -> Field | None:
    """The plan's parcel when the plan, bed, parcel and location share one project."""
    if plan.bed_id is not None and plan.bed.project_id != plan.project_id:
        return None
    parcel = plan.growing_area_parcel
    if parcel is None or parcel.project_id != plan.project_id:
        return None
    return parcel if parcel.location.project_id == plan.project_id else None


def has_assigned_area(plan: PlantingPlan) -> bool:
    """Whether the plan can be attributed to any growing area of its project."""
    if plan.site_id is not None:
        return plan.site.project_id == plan.project_id
    return assigned_parcel(plan) is not None


@dataclass(frozen=True)
class ResolvedAreaScope:
    """An area scope plus the ancestors of a selected parcel or bed."""

    scope: GrowingAreaScope
    parent_location_id: int | None = None
    parent_field_id: int | None = None

    @classmethod
    def resolve(cls, project: Project, scope: GrowingAreaScope) -> 'ResolvedAreaScope':
        if scope.bed_id is not None:
            parents = Bed.objects.filter(project=project, pk=scope.bed_id).values_list(
                'field_id', 'field__location_id',
            ).first()
            if parents is not None:
                return cls(scope, parent_location_id=parents[1], parent_field_id=parents[0])
        elif scope.field_id is not None:
            location_id = Field.objects.filter(project=project, pk=scope.field_id).values_list(
                'location_id', flat=True,
            ).first()
            return cls(scope, parent_location_id=location_id)
        return cls(scope)

    def exclusion(self, plan: PlantingPlan) -> AreaExclusion | None:
        """Why a plan outside the scope could still be part of it, if at all.

        ``unassigned``: the plan has no usable growing area. ``broader_area``:
        the plan is assigned only to the selected parcel's location or the
        selected bed's parcel, so it cannot be attributed to the narrower area.
        """
        if not has_assigned_area(plan):
            return 'unassigned'
        if plan.site_id is not None:
            narrower = self.scope.field_id is not None or self.scope.bed_id is not None
            broader = narrower and plan.site_id == self.parent_location_id
            return 'broader_area' if broader else None
        if (self.scope.bed_id is not None and plan.bed_id is None
                and plan.parcel_id == self.parent_field_id):
            return 'broader_area'
        return None


def growing_area_filter_options(project: Project, view_day: date | None = None) -> dict:
    """Locations, parcels and beds offered by the yield filters.

    With ``view_day``, areas removed from planning on that day (or below a
    removed parent) are left out, as in every other season-scoped filter
    (#2130). Their retained plans still count towards their present parents.
    """
    locations = list(Location.objects.filter(project=project).values('id', 'name'))
    fields = list(Field.objects.filter(
        project=project, location__project=project,
    ).values('id', 'name', 'location_id'))
    beds = list(Bed.objects.filter(
        project=project, field__project=project, field__location__project=project,
    ).values('id', 'name', 'field_id'))
    if view_day is not None:
        removed = RemovedAreaIndex(project.pk)

        def available(kind: AreaKind, row: dict, parent: str | None, parents: set[int]) -> bool:
            in_parent = parent is None or row[parent] in parents
            return in_parent and not removed.removed(kind, row['id'], view_day)

        locations = [row for row in locations if available('location', row, None, set())]
        location_ids = {row['id'] for row in locations}
        fields = [row for row in fields if available('field', row, 'location_id', location_ids)]
        field_ids = {row['id'] for row in fields}
        beds = [row for row in beds if available('bed', row, 'field_id', field_ids)]
    return {'locations': locations, 'fields': fields, 'beds': beds}
