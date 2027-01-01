"""Preview/confirm writes of physical growing-area geometry (#1634).

Every write to the measurements or parent of a used area goes through this
one contract, whichever screen starts it:

1. ``preview_geometry_change`` derives the effective date on the server,
   checks the whole affected interval and returns old/new values, affected
   plans, blocking conflicts, warnings and a short-lived signed token.
2. ``confirm_geometry_change`` rechecks everything under the project and row
   locks, rejects a stale preview and writes the version, the present-row
   mirror and one project-history batch in a single transaction. The request
   ID makes a retried confirmation a replay instead of a second write.

``undo_geometry_change`` is the checked inverse behind the history entry's
Undo. Design: docs/growing-area-geometry-history.md.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from collections.abc import Callable
from copy import copy
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import (
    Count,
    Exists,
    F,
    Max,
    Model,
    OuterRef,
    Q,
    QuerySet,
    Window,
    prefetch_related_objects,
)
from django.utils import timezone

from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    _entity_type_for,
    _serialize_instance,
    record_entity_revision,
    revision_batch,
    start_batch_operation,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    CropLoss,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    Season,
    Task,
)
from farm.models.crop_losses import CropLossType
from farm.planning.individual_planting import _positions_fit
from farm.services.area_containment import (
    ROUNDING_TOLERANCE_SQM,
    children_violation_code,
    largest_child_area,
    parent_area_on,
    parent_of,
    violation_code,
)
from farm.services.bed_capacity import (
    ZERO_AREA,
    BedOccupancy,
    SuccessionRule,
    _peak_area,
    planned_occupancies,
)
from farm.services.bed_layouts import move_bed_layouts
from farm.services.bed_positions import (
    BedMove,
    BedPositionsChanged,
    bed_moves,
    recorded_moves,
    save_bed_moves,
)
from farm.services.beds_follow_parcel import (
    FollowingBed,
    FollowingBedsChanged,
    ParcelLengthChange,
    beds_following,
    change_signature,
    length_summary,
    record_signature,
    recorded_beds_inverse,
    save_following_beds,
    save_recorded_inverse,
)
from farm.services.crop_inheritance import (
    GeneralCropIndex,
    build_general_crop_index,
    lock_crop_project,
)
from farm.services.graphic_area_moves import (
    current_graphic_history_revision,
    graphic_history_revision,
    load_graphic_area_scene,
)
from farm.services.graphic_child_placement import child_area_position_issue, placed_direct_layouts
from farm.services.graphic_measurements import (
    apply_measurement_placement,
    check_measurement_match,
    measurement_location,
    measurement_placement,
    restore_measurement_placement,
)
from farm.services.growing_area_geometry import (
    AREA_MODELS,
    STATUS_ACTIVE,
    AreaKind,
    GeometryFacts,
    ResolvedGeometry,
    correct_version,
    mirror_version,
    replaceable_setup,
    resolve_geometry,
    write_present_facts,
)
from farm.services.plan_shortening import (
    SHORTENED_FIELDS,
    BedShortening,
    PlanCannotBeShortened,
    ShortenedPlan,
    shorten_plans,
)
from farm.services.plant_count import compute_plan_plant_count
from farm.services.plant_layouts import layout_inside
from farm.services.seasonal_harvest import recorded_occurrence_dates
from farm.services.tasks import synchronize_plan_tasks

Version = GrowingAreaGeometryVersion
ACTION_CORRECTION = 'correction'
ACTION_PHYSICAL_CHANGE = 'physical_change'
ACTION_RETIREMENT = 'retirement'
# The beds of a lengthened parcel got their earlier length back; only a batch context names it.
ACTION_BEDS_RESET = 'beds_reset'
ACTIONS = (ACTION_CORRECTION, ACTION_PHYSICAL_CHANGE, ACTION_RETIREMENT)
TOKEN_SALT = 'farm.geometry_change.preview'
TOKEN_MAX_AGE_SECONDS = 600
MAX_LISTED_PLANS = 20
_MIRROR_FIELDS: dict[AreaKind, tuple[str, ...]] = {
    'location': ('length_m', 'width_m'),
    'field': ('length_m', 'width_m', 'area_sqm', 'location_id'),
    'bed': ('length_m', 'width_m', 'area_sqm', 'field_id'),
}
_PLAN_PARENT_FIELD: dict[AreaKind, str] = {
    'bed': 'bed_id',
    'field': 'parcel_id',
    'location': 'site_id',
}
USE_CURRENT_POSITION = object()
GRAPHIC_REDO = '_graphic_geometry_redo'
PLAN_SHORTENING_REDO = '_plan_shortening_redo'
BEDS_RESET_REDO = '_beds_reset_redo'


class GeometryChangeConflict(Exception):
    """A geometry change cannot be previewed or confirmed as requested."""

    def __init__(self, code: str, detail: str, **context: Any) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.context = context


@dataclass(frozen=True)
class GeometryChangeRequest:
    """A normalized change request; the server derives every date itself."""

    kind: AreaKind
    area_id: int
    action: str
    facts: GeometryFacts
    season: Season | None = None
    version_id: int | None = None
    revision: int | None = None
    graphic_position_edit: bool = False
    graphic_resize: dict[str, Any] | None = None
    task_dependency_offset: int = 0
    resolve_removal_entries: bool = False
    # Reapplying a change whose beds had been set back to their earlier length.
    beds_stay: bool = False


@dataclass
class GeometryPreview:
    """Everything the confirmation needs to recheck, plus what the user sees."""

    request: GeometryChangeRequest
    area: Model
    effective_from: date
    interval_end: date | None
    target: GrowingAreaGeometryVersion
    following: GrowingAreaGeometryVersion | None
    previous: GeometryFacts
    plans: list[PlantingPlan]
    descendant_count: int
    # First date the checks cover; None also covers the dates before a first
    # legacy observation, which keep using it.
    check_from: date | None = None
    # Retirement: each descendant's timeline, retired together with the area.
    descendants: dict[tuple[AreaKind, int], list[Version]] = field(default_factory=dict)
    # Retirement: the area's own timeline, for the chronology checks.
    timeline: list[Version] = field(default_factory=list)
    # First setup observations preserved as provenance outside the applicable timeline.
    replaced_setup: dict[tuple[AreaKind, int], Version] = field(default_factory=dict)
    # The first later season the same checks allow, if any.
    suggested_season: Season | None = None
    # Details of a physical-use block in the previewed interval, if any.
    physical_use: dict[str, Any] | None = None
    physical_use_result: _PhysicalUseResult | None = None
    # Why no later season passed the checks for a physical change, if any.
    later_season_block: dict[str, Any] | None = None
    # The beds that change with their parcel's length (#3358).
    beds: list[FollowingBed] = field(default_factory=list)
    # The saved bed positions that a change of the length in Graphic adjusts (#3364).
    bed_moves: list[BedMove] = field(default_factory=list)
    conflicts: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[dict[str, Any]] = field(default_factory=list)
    fingerprint: str = ''

    @property
    def can_confirm(self) -> bool:
        """Whether nothing blocks the confirmation."""
        return not self.conflicts

    def as_dict(
        self, token: str | None, plan_shortening: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Serialize the preview for the API."""
        return {
            'kind': self.request.kind,
            'id': self.request.area_id,
            'name': self.area.name,
            'action': self.request.action,
            'season': _season_summary(self.request.season),
            'effective_from': self.effective_from,
            'interval_end': self.interval_end,
            'target_version': {
                'id': self.target.pk, 'revision': self.target.revision,
                'effective_from': self.target.effective_from, 'origin': self.target.origin,
            },
            'continues_after': _version_summary(self.following),
            'previous': facts_as_dict(self.previous),
            'proposed': facts_as_dict(self.request.facts),
            'affected_plans': affected_plan_summary(self.plans),
            'descendant_count': self.descendant_count,
            'bed_lengths': bed_lengths(self.beds),
            'suggested_season': _season_summary(self.suggested_season),
            'physical_use': self.physical_use,
            'later_season_block': self.later_season_block,
            'conflicts': self.conflicts,
            'warnings': self.warnings,
            'can_confirm': self.can_confirm,
            'token': token,
            'plan_shortening': plan_shortening,
        }


def bed_lengths(beds: list[FollowingBed]) -> dict[str, Any] | None:
    """How many beds change with their parcel, and from which to which length."""
    if not beds:
        return None
    return length_summary(
        (item.before for item in beds), (item.after for item in beds),
        (item.bed.pk for item in beds),
    )


@dataclass(frozen=True)
class PlanShorteningOffer:
    """The same change with the plans of the shorter beds shortened, checked again (#3357)."""

    preview: GeometryPreview
    plans: list[ShortenedPlan]
    index: GeneralCropIndex

    @property
    def digest(self) -> str:
        """Identifies the exact new plan values the user agreed to."""
        values = [[item.after.pk, _plan_values(item.after)] for item in self.plans]
        return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()

    def as_dict(self, token: str) -> dict[str, Any]:
        """Serialize the offer for the API; its own token carries the consent."""
        return {
            'plans': [self._plan_summary(item) for item in self.plans],
            'token': token,
        }

    def _plan_summary(self, item: ShortenedPlan) -> dict[str, Any]:
        before, after = item.before, item.after
        season = _dependency_season(before)
        entered = before.row_plant_count if before.row_count else before.quantity
        shown = entered == compute_plan_plant_count(before, self.index).count
        return {
            'id': before.pk,
            'label': _entity_display_name(before),
            'season': season,
            'linkable': before.season_id is None or season is not None,
            'start': before.operational_start_date,
            'area_sqm': _value_change(before.area_usage_sqm, after.area_usage_sqm),
            'row_count': _value_change(before.row_count, after.row_count),
            'row_length_m': _value_change(before.row_length_m, after.row_length_m),
            # Only a plant count the grower entered; the others are estimates.
            'plant_count': _value_change(
                entered, compute_plan_plant_count(after, self.index).count,
            ) if entered and shown else None,
        }


def _value_change(
    old: Decimal | int | None, new: Decimal | int | None,
) -> dict[str, float | int | None] | None:
    if old == new:
        return None
    return {
        key: float(value) if isinstance(value, Decimal) else value
        for key, value in (('old', old), ('new', new))
    }


def facts_as_dict(facts: GeometryFacts) -> dict[str, Any]:
    """JSON-safe recorded facts."""
    return {
        'length_m': facts.length_m,
        'width_m': facts.width_m,
        'area_sqm': float(facts.area_sqm) if facts.area_sqm is not None else None,
        'measurement_basis': facts.basis,
        'parent_id': facts.parent_id,
    }


def _facts_from_dict(data: dict[str, Any]) -> GeometryFacts:
    area = data['area_sqm']
    return GeometryFacts(
        data['length_m'], data['width_m'], Decimal(str(area)) if area is not None else None,
        data['measurement_basis'], data['parent_id'],
    )


def _season_summary(season: Season | None) -> dict[str, Any] | None:
    if season is None:
        return None
    return {'id': season.pk, 'label': season.label, 'start_date': season.start_date}


def _version_summary(version: GrowingAreaGeometryVersion | None) -> dict[str, Any] | None:
    if version is None:
        return None
    return {
        'id': version.pk, 'effective_from': version.effective_from, 'state': version.state,
        'area_sqm': (
            float(version.confirmed_area_sqm) if version.confirmed_area_sqm is not None else None
        ),
    }


def _plan_summary(plan: PlantingPlan) -> dict[str, Any]:
    season = _dependency_season(plan)
    return {
        'id': plan.pk,
        'label': _entity_display_name(plan),
        'season': season,
        'linkable': plan.season_id is None or season is not None,
        'start': plan.operational_start_date,
        'end': plan.occupancy_end_date,
        'area_usage_sqm': float(plan.area_usage_sqm) if plan.area_usage_sqm is not None else None,
        'individual_count': len(plan.individual_positions or []),
    }


def _dependency_season(record: PlantingPlan | Task) -> dict[str, Any] | None:
    season = record.season
    if season is None or season.deleted_at is not None or season.project_id != record.project_id:
        return None
    return _season_summary(season)


def _task_dependency_summary(
    task: Task, *, possible_localized_collision: bool = False,
) -> dict[str, Any]:
    season = _dependency_season(task)
    row: dict[str, Any] = {
        'id': task.pk,
        'title': task.title,
        'origin': task.origin,
        'source_key': task.source_key,
        'season': season,
        'linkable': task.season_id is None or season is not None,
        'due_date': task.due_date,
    }
    if task.same_display_task_count > 1 or possible_localized_collision:
        row['show_task_id'] = True
    return row


def affected_plan_summary(
    plans: list[PlantingPlan], *, offset: int = 0, disambiguate: bool = False,
) -> dict[str, Any]:
    rows = [_plan_summary(plan) for plan in plans[offset:offset + MAX_LISTED_PLANS]]
    if disambiguate and len(plans) > 1:
        keys = {
            plan.pk: (_entity_display_name(plan), plan.season_id, plan.operational_start_date)
            for plan in plans
        }
        by_name = Counter(key[:2] for key in keys.values())
        by_date = Counter(keys.values())
        for row in rows:
            key = keys[row['id']]
            if by_name[key[:2]] > 1:
                row['show_planting_date'] = True
                row['show_plan_id'] = by_date[key] > 1
    return {
        'count': len(plans),
        'results': rows,
    }


# --- Usage -----------------------------------------------------------------

def _subtree_plan_filter(kind: AreaKind, area_id: int) -> Q:
    if kind == 'bed':
        return Q(bed_id=area_id)
    if kind == 'field':
        return Q(parcel_id=area_id) | Q(bed__field_id=area_id)
    return Q(site_id=area_id) | Q(parcel__location_id=area_id) | Q(bed__field__location_id=area_id)


def area_is_used(project: Project, kind: AreaKind, area_id: int) -> bool:
    """Plans, recorded harvests on them or tasks in the subtree make an area used."""
    if PlantingPlan.objects.filter(
        _subtree_plan_filter(kind, area_id), project=project,
    ).exists():
        return True
    if kind == 'bed':
        return False
    task_filter = Q(field_id=area_id) if kind == 'field' else Q(field__location_id=area_id)
    return Task.objects.filter(task_filter, project=project).exists()


def _geometry_subtree(kind: AreaKind, area_id: int) -> tuple[Q, Q]:
    """Versions that would cascade, and versions outside the subtree that reference it."""
    if kind == 'location':
        owners = (
            Q(location_id=area_id) | Q(field__location_id=area_id)
            | Q(bed__field__location_id=area_id)
        )
        parents = Q(parent_location_id=area_id) | Q(parent_field__location_id=area_id)
    elif kind == 'field':
        owners = Q(field_id=area_id) | Q(bed__field_id=area_id)
        parents = Q(parent_field_id=area_id)
    else:
        return Q(bed_id=area_id), Q(pk__in=[])
    return owners, parents & ~owners


def area_removal_preserves_records(
    project: Project, kind: AreaKind, area_id: int, *, season: Season | None = None,
) -> bool:
    """Keep cultivation, dated changes and meaningful earlier or later availability."""
    if area_is_used(project, kind, area_id):
        return True
    owners, former_children = _geometry_subtree(kind, area_id)
    explicit_history = owners & ~Q(origin__in=(
        Version.ORIGIN_LEGACY_OBSERVATION, Version.ORIGIN_NEW_AREA,
    ))
    protected = explicit_history | former_children
    if season is not None:
        prior_seasons = Season.objects.filter(
            project=project, end_date__lt=season.start_date,
            end_date__gte=OuterRef('effective_from'),
        )
        earlier_availability = Q(state=Version.STATE_ACTIVE) & Q(Exists(prior_seasons))
        future_creation = Q(origin=Version.ORIGIN_NEW_AREA, effective_from__gt=season.start_date)
        protected |= owners & Q(superseded=False) & (earlier_availability | future_creation)
    return Version.objects.filter(protected, project=project).exists()


def keeps_location(project: Project, area_ids: list[int]) -> bool:
    return Location.objects.filter(project=project).exclude(pk__in=area_ids).exists()


def _plans_in_interval(
    project: Project, kind: AreaKind, area_id: int, start: date | None, end: date | None,
) -> QuerySet[PlantingPlan]:
    plans = PlantingPlan.objects.annotate(
        occupied_until=PlantingPlan.occupancy_end_expression(),
    ).filter(
        _subtree_plan_filter(kind, area_id), project=project,
        operational_start_date__isnull=False,
    )
    if start is not None:
        plans = plans.filter(occupied_until__gte=start)
    if end is not None:
        plans = plans.filter(operational_start_date__lte=end)
    return plans.select_related('crop', 'bed', 'parcel', 'site', 'season').order_by(
        'operational_start_date', 'pk',
    )


def _undated_removal_plans(
    project: Project, kind: AreaKind, area_id: int, start: date,
) -> QuerySet[PlantingPlan]:
    return PlantingPlan.objects.filter(
        _subtree_plan_filter(kind, area_id), project=project, operational_start_date__isnull=True,
    ).filter(
        Q(season__end_date__gte=start) | Q(season__isnull=True),
    ).select_related('crop', 'bed', 'parcel', 'site', 'season').order_by('season__start_date', 'pk')


def _retirement_plans(
    project: Project, kind: AreaKind, area_id: int, start: date,
) -> list[PlantingPlan]:
    plans = list(_plans_in_interval(project, kind, area_id, start, None))
    plans.extend(_undated_removal_plans(project, kind, area_id, start))
    finished = _finished_plans_before(plans, project.pk, start)
    return [plan for plan in plans if plan.pk not in finished]


def _dateless_positions(project: Project, kind: AreaKind, area_id: int) -> QuerySet:
    """Individual placements without dates still have to fit every interval."""
    return PlantingPlan.objects.filter(
        _own_placements(kind, area_id), project=project, operational_start_date__isnull=True,
    ).exclude(individual_positions=[])


def _own_placements(kind: AreaKind, area_id: int) -> Q:
    if kind == 'bed':
        return Q(bed_id=area_id, individual_bed=True)
    if kind == 'field':
        return Q(parcel_id=area_id)
    return Q(site_id=area_id)


# --- Timeline position of the change ----------------------------------------

def proposed_base(
    project: Project, kind: AreaKind, area_id: int, version_id: int | None,
    season: Season | None,
) -> GeometryFacts:
    """The facts a request starts from when it only names some measurements."""
    if not AREA_MODELS[kind].objects.filter(project=project, pk=area_id).exists():
        raise GeometryChangeConflict('not_found', 'The area does not exist.')
    versions = Version.objects.applicable().filter(project=project, **{f'{kind}_id': area_id})
    version = None
    if version_id is not None:
        version = versions.filter(pk=version_id).first()
    elif season is not None:
        version = versions.filter(effective_from__lte=season.start_date).order_by(
            '-effective_from', '-pk',
        ).first()
        if version is None:
            first = list(versions.order_by('effective_from', 'pk')[:1])
            version = replaceable_setup(first, season)
    if version is None and version_id is None:
        version = mirror_version(kind, area_id)
    if version is None or version.owner_id != area_id or version.project_id != project.pk:
        raise GeometryChangeConflict(
            'geometry_version_changed', 'The geometry changed since it was loaded.',
        )
    return GeometryFacts.from_version(version)


def _timeline(area_kind_: AreaKind, area_id: int, *, lock: bool) -> list[Version]:
    queryset = Version.objects.applicable().filter(**{f'{area_kind_}_id': area_id})
    if lock:
        queryset = queryset.select_for_update()
    return list(queryset.order_by('effective_from', 'pk'))


def _locate(request: GeometryChangeRequest, versions: list[Version]) -> tuple[Version, date]:
    """Return the version the change starts from and the effective date."""
    if request.action == ACTION_CORRECTION:
        target = next((version for version in versions if version.pk == request.version_id), None)
        if target is None:
            raise GeometryChangeConflict(
                'geometry_version_changed', 'The selected geometry version no longer exists.',
            )
        if target.state != Version.STATE_ACTIVE:
            raise GeometryChangeConflict(
                'geometry_version_retired', 'A retirement record cannot be corrected here.',
            )
        return target, target.effective_from
    if request.season is None:
        raise GeometryChangeConflict(
            'geometry_season_required', 'A physical change needs a season.',
        )
    effective_from = request.season.start_date
    if request.action == ACTION_RETIREMENT:
        return _locate_retirement(versions, effective_from), effective_from
    target = _physical_target(versions, request.season)
    if request.version_id is not None and request.version_id != target.pk:
        raise GeometryChangeConflict(
            'geometry_version_changed', 'The geometry changed since it was loaded.',
        )
    return target, effective_from


def _physical_target(versions: list[Version], season: Season) -> Version:
    effective_from = season.start_date
    setup = replaceable_setup(versions, season)
    target = next(
        (version for version in reversed(versions) if version.effective_from <= effective_from),
        setup,
    )
    if target is None:
        raise GeometryChangeConflict(
            'geometry_not_recorded_at_date',
            'No measurements are recorded for this area at the season start.',
            effective_from=effective_from,
        )
    if target.state != Version.STATE_ACTIVE:
        raise GeometryChangeConflict(
            'geometry_area_retired', 'The area is unavailable at the season start.',
            effective_from=effective_from,
        )
    if (
        target.effective_from == effective_from and target != setup
        and target.origin != Version.ORIGIN_PHYSICAL_CHANGE
    ):
        raise GeometryChangeConflict(
            'geometry_version_exists_on_date',
            'A version already starts on this date; correct it instead.',
            version_id=target.pk, revision=target.revision, effective_from=effective_from,
        )
    return target


def _locate_retirement(versions: list[Version], effective_from: date) -> Version:
    """The interval a retirement ends; chronology conflicts are checked later.

    Unlike a physical change, a retirement never asks for a measurement
    correction: a version on or after the date becomes a retirement-specific
    conflict with a later season to choose instead.
    """
    if not versions:
        raise GeometryChangeConflict(
            'geometry_not_recorded_at_date',
            'No measurements are recorded for this area at the season start.',
            effective_from=effective_from,
        )
    in_effect = [version for version in versions if version.effective_from <= effective_from]
    return in_effect[-1] if in_effect else versions[0]


def _following(
    versions: list[Version], effective_from: date, excluded: Version | None = None,
) -> Version | None:
    return next((
        version for version in versions
        if version != excluded and version.effective_from > effective_from
    ), None)


def can_change_from_season(versions: QuerySet[Version], season: Season | None) -> bool:
    """Whether a season can start a physical version on the current timeline."""
    if season is None:
        return False
    try:
        _physical_target(list(versions.order_by('effective_from', 'pk')), season)
    except GeometryChangeConflict:
        return False
    return True


# --- Checks -----------------------------------------------------------------

def _own_area_plans(preview: GeometryPreview) -> list[PlantingPlan]:
    parent_field = _PLAN_PARENT_FIELD[preview.request.kind]
    return [plan for plan in preview.plans
            if getattr(plan, parent_field) == preview.area.pk and not plan.is_individual]


def _area_capacity_conflict(
    project: Project, preview: GeometryPreview, facts: GeometryFacts,
) -> None:
    area_plans = [plan for plan in _own_area_plans(preview) if plan.area_usage_sqm is not None]
    if not area_plans:
        return
    limit = facts.capacity_area_sqm
    if limit is None:
        preview.warnings.append({'code': 'geometry_capacity_unknown'})
        return
    occupancies = planned_occupancies(area_plans, SuccessionRule.for_project(project))
    end = preview.interval_end or max(item.firm_end for item in occupancies)
    start = preview.check_from or min(item.start for item in occupancies)
    peak = _peak_area(occupancies, start, end, BedOccupancy.firmly_covers)
    if peak > limit:
        preview.conflicts.append({
            'code': 'geometry_capacity_exceeded',
            'used_area_sqm': float(peak),
            'area_sqm': float(facts.area_sqm),
        })


def _is_own_placement(plan: PlantingPlan, kind: AreaKind, area_id: int) -> bool:
    if kind == 'bed':
        return plan.individual_bed and plan.bed_id == area_id
    if kind == 'field':
        return plan.parcel_id == area_id
    return plan.site_id == area_id


def _positions_conflict(
    project: Project, preview: GeometryPreview, facts: GeometryFacts,
    dateless: list[PlantingPlan] | None = None,
) -> None:
    kind, area_id = preview.request.kind, preview.area.pk
    dated = [plan for plan in preview.plans
             if plan.individual_positions and _is_own_placement(plan, kind, area_id)]
    if dateless is None:
        dateless = list(_dateless_positions(project, kind, area_id))
    outside = [plan for plan in [*dated, *dateless]
               if not _positions_fit(plan.individual_positions, facts.width_m, facts.length_m)]
    if outside:
        preview.conflicts.append({
            'code': 'geometry_positions_outside',
            'plans': [plan.pk for plan in outside],
        })


def _layouts_conflict(
    project: Project, preview: GeometryPreview, facts: GeometryFacts,
    dateless: list[PlantingPlan] | None = None,
) -> None:
    """Placed crop layouts must still fit their parent's proposed measurements."""
    parent_field = _PLAN_PARENT_FIELD[preview.request.kind]
    dated = [plan for plan in _own_area_plans(preview) if plan.layout]
    if dateless is None:
        dateless = list(PlantingPlan.objects.filter(
            project=project, operational_start_date__isnull=True,
            **{parent_field: preview.area.pk},
        ).exclude(PlantingPlan.individual_placements() | Q(layout={})))
    measured = facts.width_m and facts.length_m
    outside = [plan for plan in [*dated, *dateless]
               if not measured or not layout_inside(plan.layout, facts.width_m, facts.length_m)]
    if outside:
        preview.conflicts.append({
            'code': 'geometry_layouts_outside',
            'plans': [plan.pk for plan in outside],
        })


def child_geometry_layout_issue(project, kind, facts, placement, *, starts_on=None, ends_on=None):
    if kind == 'location' or not facts.parent_id:
        return None
    model = Field if kind == 'bed' else Location
    parent = model.objects.filter(project=project, pk=facts.parent_id).first()
    if parent is None:
        return None
    crops = placed_direct_layouts(parent, starts_on=starts_on, ends_on=ends_on)
    return child_area_position_issue(parent, facts, placement, crops)


def _check_child_geometry_layout(project, preview, *, placement):
    request, facts = preview.request, preview.request.facts
    if request.kind == 'location':
        return
    if placement is USE_CURRENT_POSITION:
        placement = _previewed_resize_placement(request) or measurement_placement(preview.area)
        if placement is None:
            placement = next(
                (pin for pin in _previewed_pins(request) if pin['id'] == preview.area.pk), None,
            )
    issue = child_geometry_layout_issue(
        project, request.kind, facts, placement,
        starts_on=preview.check_from, ends_on=preview.interval_end,
    )
    if issue is not None:
        preview.conflicts.append({'code': issue})


# --- Beds that follow their parcel (#3358) --------------------------------------

def _following_beds(
    project: Project, preview: GeometryPreview, *, lock: bool,
) -> list[FollowingBed]:
    """The beds that change with this parcel, wherever its length is edited."""
    request = preview.request
    if request.kind != 'field' or request.action == ACTION_RETIREMENT or request.beds_stay:
        return []
    change = ParcelLengthChange.between(preview.previous, request.facts)
    if change is None:
        return []
    beds = beds_following(
        project, preview.area.pk, change, start=preview.check_from, end=preview.interval_end,
        physical_season=request.season if request.action == ACTION_PHYSICAL_CHANGE else None,
        lock=lock,
    )
    return beds if change.shortens else _beds_with_room(project, preview, beds, lock=lock)


def _shows_placements(request: GeometryChangeRequest) -> bool:
    """Whether positions sent or computed for this change belong to the season shown in Graphic."""
    resize = request.graphic_resize
    return resize is None or request.action == ACTION_CORRECTION or (
        (request.season.pk if request.season else None) == resize['view_season']
    )


def _bed_moves(
    project: Project, preview: GeometryPreview, beds: list[FollowingBed], *, lock: bool,
) -> list[BedMove]:
    """New positions of the beds in a parcel whose length changes in Graphic (#3364)."""
    request = preview.request
    graphic = request.graphic_position_edit or request.graphic_resize
    if request.kind != 'field' or not graphic or not _shows_placements(request):
        return []
    change = ParcelLengthChange.between(preview.previous, request.facts)
    if change is None:
        return []
    return bed_moves(
        preview.area, change, _following_facts(beds, preview.effective_from),
        as_of=preview.effective_from, starts_on=preview.check_from, ends_on=preview.interval_end,
        lock=lock,
    )


def _beds_with_room(
    project: Project, preview: GeometryPreview, beds: list[FollowingBed], *, lock: bool,
) -> list[FollowingBed]:
    """A longer parcel never fails because of its beds: those that cannot grow stay."""
    if not beds:
        return []
    parcel, facts = copy(preview.area), preview.request.facts
    parcel.length_m, parcel.width_m = facts.length_m, facts.width_m
    crops = placed_direct_layouts(
        parcel, starts_on=preview.check_from, ends_on=preview.interval_end,
    )
    if crops:
        placements = {
            layout.bed_id: {'x': layout.x, 'y': layout.y,
                            'runs_across_parcel': layout.runs_across_parcel}
            for layout in BedLayout.objects.filter(bed_id__in=[item.bed.pk for item in beds])
        }
        for move in _bed_moves(project, preview, beds, lock=lock):
            if move.layout.bed_id in placements:
                placements[move.layout.bed_id].update(zip(('x', 'y'), move.after, strict=True))
        beds = [item for item in beds if child_area_position_issue(
            parcel, item.after, placements.get(item.bed.pk), crops,
        ) is None]
    grown = replace(preview, beds=beds)
    if beds and facts.area_sqm is not None and sum(
        _child_areas(grown).values(), ZERO_AREA,
    ) > _unrounded_area(facts):
        return []
    return beds


def _unrounded_area(facts: GeometryFacts | ResolvedGeometry) -> Decimal:
    """Length × width without the rounding to 0.1 m², so beds that fill a parcel still do."""
    if not facts.length_m or not facts.width_m:
        return facts.area_sqm
    product = Decimal(str(facts.length_m)) * Decimal(str(facts.width_m))
    return product if abs(product - facts.area_sqm) <= ROUNDING_TOLERANCE_SQM else facts.area_sqm


def _child_areas(preview: GeometryPreview) -> dict[int, Decimal]:
    """The known areas inside the area on the day of the change, by child."""
    kind = preview.request.kind
    project = preview.area.project
    child_kind: AreaKind = 'bed' if kind == 'field' else 'field'
    model = Bed if kind == 'field' else Field
    parent_lookup = 'field_id' if kind == 'field' else 'location_id'
    child_ids = list(model.objects.filter(
        project=project, **{parent_lookup: preview.area.pk},
    ).values_list('pk', flat=True))
    resolution = resolve_geometry(
        project, preview.effective_from, **{f'{child_kind}s': child_ids}, with_ancestors=False,
    )
    known = [entry for entry in resolution
             if entry.status == STATUS_ACTIVE and entry.area_sqm is not None]
    if not preview.beds:
        return {entry.area_id: entry.area_sqm for entry in known}
    following = _following_facts(preview.beds, preview.effective_from)
    return {
        entry.area_id: _unrounded_area(following.get(entry.area_id, entry)) for entry in known
    }


def _following_facts(beds: list[FollowingBed], day: date) -> dict[int, GeometryFacts]:
    """The new facts of each following bed on the day of the change."""
    ordered = sorted(beds, key=lambda item: item.covers(day))
    return {item.bed.pk: item.after for item in ordered}


def _bed_previews(preview: GeometryPreview) -> list[GeometryPreview]:
    """Each shorter bed as its own change, with the plans of its interval."""
    plans: dict[int, list[PlantingPlan]] = defaultdict(list)
    for plan in preview.plans:
        if plan.bed_id is not None:
            plans[plan.bed_id].append(plan)
    return [
        replace(
            preview, area=item.bed, previous=item.before, beds=[], conflicts=[], warnings=[],
            check_from=item.start, interval_end=item.end,
            request=replace(
                preview.request, kind='bed', area_id=item.bed.pk, facts=item.after,
            ),
            plans=[
                plan for plan in plans[item.bed.pk]
                if (item.start is None or plan.occupied_until >= item.start)
                and (item.end is None or plan.operational_start_date <= item.end)
            ],
        )
        for item in preview.beds if item.shortens
    ]


def _beds_conflict(project: Project, preview: GeometryPreview) -> None:
    """Plans on a bed that gets shorter with its parcel must still fit it."""
    beds = _bed_previews(preview)
    if not beds:
        return
    dateless: dict[int, list[PlantingPlan]] = defaultdict(list)
    for plan in PlantingPlan.objects.filter(
        project=project, operational_start_date__isnull=True,
        bed_id__in=[bed.area.pk for bed in beds],
    ).exclude(individual_positions=[], layout={}):
        dateless[plan.bed_id].append(plan)
    for bed in beds:
        facts, undated = bed.request.facts, dateless[bed.area.pk]
        _area_capacity_conflict(project, bed, facts)
        _positions_conflict(project, bed, facts, [
            plan for plan in undated if plan.individual_bed and plan.individual_positions
        ])
        _layouts_conflict(project, bed, facts, [
            plan for plan in undated if plan.layout and not plan.is_individual
        ])
        preview.conflicts.extend(
            {**conflict, 'bed_id': bed.area.pk, 'bed_name': bed.area.name}
            for conflict in bed.conflicts
        )


def _children_conflict(preview: GeometryPreview, facts: GeometryFacts) -> None:
    kind = preview.request.kind
    if kind == 'bed' or facts.area_sqm is None:
        return
    previous_area = preview.previous.area_sqm
    if previous_area is not None and facts.area_sqm >= previous_area:
        return
    areas = _child_areas(preview)
    limit = _unrounded_area(facts) if preview.beds else facts.area_sqm
    total = sum(areas.values(), ZERO_AREA)
    if total <= limit:
        return
    used_ids = _used_children(
        preview.area.project, 'bed' if kind == 'field' else 'field', list(areas),
    )
    used_total = sum((area for pk, area in areas.items() if pk in used_ids), ZERO_AREA)
    finding = {
        'code': 'geometry_children_exceed_area',
        'children_area_sqm': float(total),
        'area_sqm': float(facts.area_sqm),
    }
    # Only children in use make the smaller area impossible; unused ones are a hint.
    (preview.conflicts if used_total > limit else preview.warnings).append(finding)


def _used_children(project: Project, kind: AreaKind, area_ids: list[int]) -> set[int]:
    if not area_ids:
        return set()
    lookup = 'bed_id' if kind == 'bed' else 'parcel_id'
    used = set(PlantingPlan.objects.filter(
        project=project, **{f'{lookup}__in': area_ids},
    ).values_list(lookup, flat=True))
    if kind == 'field':
        used |= set(PlantingPlan.objects.filter(
            project=project, bed__field_id__in=area_ids,
        ).values_list('bed__field_id', flat=True))
    return used


def _containment_conflict(
    project: Project, preview: GeometryPreview, facts: GeometryFacts,
) -> None:
    """A bed stays within its parcel and a parcel within its location (#2593)."""
    kind, area, previous = preview.request.kind, facts.area_sqm, preview.previous
    if area is None:
        return
    on = preview.effective_from
    if kind != 'location' and (
        area != previous.area_sqm or facts.parent_id != previous.parent_id
    ):
        parent = parent_of(project, kind, facts.parent_id)
        parent_area = parent_area_on(project, parent, on) if parent is not None else None
        code = violation_code(kind, area, parent_area)
        if code is not None:
            preview.conflicts.append({
                'code': code, 'area_sqm': float(area), 'limit': float(parent_area),
            })
            return
    if kind != 'bed' and (previous.area_sqm is None or area < previous.area_sqm):
        following = _following_facts(preview.beds, preview.effective_from)
        largest = largest_child_area(project, kind, preview.area.pk, on, {
            bed_id: item.area_sqm for bed_id, item in following.items()
        })
        code = children_violation_code(kind, area, largest)
        if code is not None:
            preview.conflicts.append({'code': code, 'area_sqm': float(area), 'limit': float(area)})


def _parent_conflict(project: Project, preview: GeometryPreview, facts: GeometryFacts) -> None:
    if facts.parent_id == preview.previous.parent_id:
        return
    if preview.request.action == ACTION_PHYSICAL_CHANGE:
        preview.conflicts.append({'code': 'geometry_relocation_unsupported'})
        return
    parent_kind = {'field': Location, 'bed': Field}.get(preview.request.kind)
    if parent_kind is None or not parent_kind.objects.filter(
        project=project, pk=facts.parent_id,
    ).exists():
        preview.conflicts.append({'code': 'geometry_parent_invalid'})


RETIREMENT_BEFORE_RECORD = 'geometry_retirement_before_record'
RETIREMENT_BEFORE_CREATION = 'geometry_retirement_before_creation'
RETIREMENT_LATER_VERSIONS = 'geometry_retirement_later_versions'
RETIREMENT_RECORDED_PARENT = 'geometry_retirement_recorded_parent'
_CHRONOLOGY_CODES = (
    RETIREMENT_BEFORE_RECORD, RETIREMENT_BEFORE_CREATION, RETIREMENT_LATER_VERSIONS,
)
MAX_SUGGESTED_SEASONS = 12


def _chronology_code(version: Version, timeline: list[Version], day: date) -> str:
    """Why a version on or after the retirement date makes that date invalid."""
    if any(item.effective_from < day for item in timeline):
        return RETIREMENT_LATER_VERSIONS
    if version.origin == Version.ORIGIN_NEW_AREA:
        return RETIREMENT_BEFORE_CREATION
    if version.origin == Version.ORIGIN_LEGACY_OBSERVATION:
        return RETIREMENT_BEFORE_RECORD
    return RETIREMENT_LATER_VERSIONS


def _chronology_conflicts(preview: GeometryPreview) -> list[dict[str, Any]]:
    """A later explicit version or a later season's setup still blocks removal."""
    day = preview.effective_from
    replaced = {version.pk for version in preview.replaced_setup.values()}
    earliest: dict[str, date] = {}
    for timeline in [preview.timeline, *preview.descendants.values()]:
        for version in timeline:
            if version.effective_from < day or version.pk in replaced:
                continue
            code = _chronology_code(version, timeline, day)
            earliest[code] = min(earliest.get(code, version.effective_from), version.effective_from)
    return [{'code': code, 'effective_from': value} for code, value in earliest.items()]


def _during(field: str, start: date, end: date | None) -> Q:
    bounds = {f'{field}__gte': start}
    if end is not None:
        bounds[f'{field}__lte'] = end
    return Q(**bounds)


def _finished_plans_before(
    plans: list[PlantingPlan], project_id: int, boundary: date,
) -> set[int]:
    if not plans:
        return set()
    total_losses = dict(CropLoss.objects.filter(
        project_id=project_id, planting_plan_id__in=[plan.pk for plan in plans],
        loss_type=CropLossType.TOTAL, date__lt=boundary,
    ).order_by().values('planting_plan_id').annotate(
        last_loss=Max('date'),
    ).values_list('planting_plan_id', 'last_loss'))
    finished = set()
    for plan in plans:
        last_planting = max(
            (
                day for day in (
                    plan.actual_sowing_date, plan.actual_transplanting_date,
                    plan.actual_harvest_start_date,
                )
                if day is not None and day < boundary
            ),
            default=plan.planting_date,
        )
        if last_planting is None or last_planting >= boundary:
            continue
        endings = [plan.clearing_date, total_losses.get(plan.pk)]
        if not plan.is_perennial_planting:
            endings.append(plan.recorded_harvest_end_date)
        if any(day is not None and last_planting <= day < boundary for day in endings):
            finished.add(plan.pk)
    return finished


def _tasks_on_area(project: Project, kind: AreaKind, area_id: int) -> QuerySet[Task]:
    plans = PlantingPlan.objects.filter(_subtree_plan_filter(kind, area_id), project=project)
    scope = Q(planting_plan_id__in=plans.order_by().values('pk'))
    if kind == 'field':
        scope |= Q(field_id=area_id)
    elif kind == 'location':
        scope |= Q(field__location_id=area_id)
    return Task.objects.filter(scope, project=project, deleted_at__isnull=True)


def _recorded_use(
    project: Project, kind: AreaKind, area_id: int, start: date, end: date | None = None,
) -> bool:
    if _recorded_interval_plan_ids(project, kind, area_id, start, end):
        return True
    if _unfinished_established_plans(project, kind, area_id, start):
        return True
    return _recorded_tasks_on_area(project, kind, area_id, start, end).exists()


def _recorded_tasks_on_area(
    project: Project, kind: AreaKind, area_id: int, start: date, end: date | None,
) -> QuerySet[Task]:
    timeframe = Q(due_date__isnull=True, season__end_date__gte=start)
    if end is not None:
        timeframe &= Q(season__start_date__lte=end)
    return _tasks_on_area(project, kind, area_id).filter(
        status__in=('in_progress', 'completed'),
    ).filter(
        _during('updated_at__date', start, end) | _during('due_date', start, end) | timeframe,
    )


def _plans_that_may_have_started(plans: list[PlantingPlan]) -> list[PlantingPlan]:
    today = timezone.localdate()
    return [
        plan for plan in plans if any(day is not None and day <= today for day in (
            plan.planting_date, plan.actual_sowing_date, plan.actual_transplanting_date,
        ))
    ]


@dataclass(frozen=True)
class _PhysicalUseResult:
    """Why physical use blocks a change in an interval."""

    in_interval_plans: list[PlantingPlan]
    continuing_plans: list[PlantingPlan]
    has_recorded_tasks: bool

    @property
    def blocking_plans(self) -> list[PlantingPlan]:
        seen: set[int] = set()
        combined: list[PlantingPlan] = []
        for plan in (*self.in_interval_plans, *self.continuing_plans):
            if plan.pk not in seen:
                seen.add(plan.pk)
                combined.append(plan)
        return combined

    @property
    def blocked(self) -> bool:
        return bool(
            self.in_interval_plans or self.continuing_plans or self.has_recorded_tasks,
        )

    @property
    def tasks_only(self) -> bool:
        return (
            not self.in_interval_plans
            and not self.continuing_plans
            and self.has_recorded_tasks
        )


def _plan_started_before(plan: PlantingPlan, boundary: date) -> bool:
    last_planting = max(
        (
            day for day in (
                plan.actual_sowing_date, plan.actual_transplanting_date,
                plan.actual_harvest_start_date,
            )
            if day is not None and day < boundary
        ),
        default=plan.planting_date,
    )
    return last_planting is not None and last_planting < boundary


def _occurrence_plan_ids(
    plans: QuerySet[PlantingPlan], start: date, end: date | None,
) -> set[int]:
    matched: set[int] = set()
    rows = plans.exclude(harvest_occurrence_actuals={}).values_list(
        'pk', 'harvest_occurrence_actuals',
    )
    for plan_id, storage in rows.iterator():
        for actual in recorded_occurrence_dates(storage).values():
            first = actual.start_date or actual.end_date
            last = actual.end_date or actual.start_date
            if first and last and start <= last and (end is None or first <= end):
                matched.add(plan_id)
                break
    return matched


def _recorded_interval_plan_ids(
    project: Project, kind: AreaKind, area_id: int, start: date, end: date | None,
) -> set[int]:
    plans = PlantingPlan.objects.filter(_subtree_plan_filter(kind, area_id), project=project)
    harvest_spans = (
        Q(actual_harvest_start_date__lte=end, recorded_harvest_end_date__gte=start)
        if end is not None else Q()
    )
    direct_ids = set(plans.filter(
        _during('actual_sowing_date', start, end)
        | _during('actual_transplanting_date', start, end)
        | _during('actual_harvest_start_date', start, end)
        | _during('recorded_harvest_end_date', start, end)
        | harvest_spans
        | (_during('harvest_allocations__harvest__date', start, end)
           & Q(harvest_allocations__project=project))
        | (_during('crop_losses__date', start, end) & Q(crop_losses__project=project)),
    ).values_list('pk', flat=True))
    return direct_ids | _occurrence_plan_ids(plans, start, end)


def _recorded_interval_plans(
    project: Project, kind: AreaKind, area_id: int, start: date, end: date | None,
) -> list[PlantingPlan]:
    matched_ids = _recorded_interval_plan_ids(project, kind, area_id, start, end)
    if not matched_ids:
        return []
    plans = PlantingPlan.objects.filter(_subtree_plan_filter(kind, area_id), project=project)
    return list(plans.filter(pk__in=matched_ids).select_related(
        'crop', 'bed', 'parcel', 'site', 'season',
    ).order_by('operational_start_date', 'pk'))


def _unfinished_established_plans(
    project: Project, kind: AreaKind, area_id: int, start: date,
) -> list[PlantingPlan]:
    plans = PlantingPlan.objects.filter(_subtree_plan_filter(kind, area_id), project=project)
    established = list(plans.filter(
        Q(actual_sowing_date__lt=start) | Q(actual_transplanting_date__lt=start)
        | Q(actual_harvest_start_date__lt=start, recorded_harvest_end_date__isnull=True),
    ).select_related('crop', 'bed', 'parcel', 'site', 'season').order_by(
        'operational_start_date', 'pk',
    ))
    finished = _finished_plans_before(established, project.pk, start)
    return [plan for plan in established if plan.pk not in finished]


def _analyze_physical_use(project: Project, preview: GeometryPreview) -> _PhysicalUseResult:
    start, end = preview.effective_from, preview.interval_end
    kind, area_id = preview.request.kind, preview.area.pk
    in_interval = _recorded_interval_plans(project, kind, area_id, start, end)
    in_interval_ids = {plan.pk for plan in in_interval}
    continuing: list[PlantingPlan] = []
    continuing_ids: set[int] = set()

    may_have_started = _plans_that_may_have_started(preview.plans)
    finished = _finished_plans_before(may_have_started, project.pk, start)
    for plan in may_have_started:
        if plan.pk in finished or plan.pk in in_interval_ids:
            continue
        if _plan_started_before(plan, start):
            continuing.append(plan)
            continuing_ids.add(plan.pk)
        else:
            in_interval.append(plan)
            in_interval_ids.add(plan.pk)

    for plan in _unfinished_established_plans(project, kind, area_id, start):
        if plan.pk not in in_interval_ids and plan.pk not in continuing_ids:
            continuing.append(plan)
            continuing_ids.add(plan.pk)

    has_tasks = _recorded_tasks_on_area(project, kind, area_id, start, end).exists()
    return _PhysicalUseResult(
        in_interval_plans=in_interval,
        continuing_plans=continuing,
        has_recorded_tasks=has_tasks,
    )


def _physical_use_summary(use: _PhysicalUseResult) -> dict[str, Any]:
    return {
        'source': 'tasks' if use.tasks_only else 'plans',
        'plans': affected_plan_summary(use.blocking_plans),
    }


def _physical_use_conflict(project: Project, preview: GeometryPreview) -> bool:
    return _analyze_physical_use(project, preview).blocked


def _pending_removal_tasks(
    project: Project, kind: AreaKind, area_id: int, start: date,
) -> QuerySet[Task]:
    return _tasks_on_area(project, kind, area_id).filter(
        status='pending', suppressed_by_harvest_configuration=False,
    ).filter(
        Q(due_date__gte=start) |
        (Q(due_date__isnull=True) & (Q(season__end_date__gte=start) | Q(season__isnull=True))),
    )


def _recorded_parent_in_use(project: Project, kind: AreaKind, area_id: int, boundary: date) -> bool:
    """A former child's active interval may still use the parent on or after the boundary."""
    _, former_children = _geometry_subtree(kind, area_id)
    versions = Version.objects.applicable().filter(project=project)
    superseding = versions.filter(
        effective_from__gt=OuterRef('effective_from'), effective_from__lte=boundary,
    )
    return versions.filter(former_children, state=Version.STATE_ACTIVE).filter(
        ~Exists(superseding.filter(field_id=OuterRef('field_id'))),
        ~Exists(superseding.filter(bed_id=OuterRef('bed_id'))),
    ).exists()


def _retirement_checks(project: Project, preview: GeometryPreview) -> None:
    target = preview.target
    kind, area_id = preview.request.kind, preview.area.pk
    if kind == 'location' and not keeps_location(project, [area_id]):
        preview.conflicts.append({'code': 'area_last_location'})
        return
    if target.effective_from <= preview.effective_from and target.state != Version.STATE_ACTIVE:
        preview.conflicts.append({
            'code': 'geometry_area_retired', 'effective_from': target.effective_from,
        })
        return
    preview.conflicts.extend(_chronology_conflicts(preview))
    if kind != 'bed' and _recorded_parent_in_use(project, kind, area_id, preview.effective_from):
        preview.conflicts.append({'code': RETIREMENT_RECORDED_PARENT})
    if preview.request.resolve_removal_entries:
        return
    offset = preview.request.task_dependency_offset
    if _recorded_use(project, kind, area_id, preview.effective_from):
        recorded_tasks = _recorded_tasks_on_area(
            project, kind, area_id, preview.effective_from, None,
        ).filter(suppressed_by_harvest_configuration=False, season__deleted_at__isnull=True)
        preview.conflicts.append({
            'code': 'geometry_retirement_recorded_use',
            **_task_dependencies(recorded_tasks, offset),
        })
        return
    if _plans_that_may_have_started(preview.plans):
        preview.conflicts.append({'code': 'geometry_retirement_uncertain_use'})
        return
    if preview.plans:
        preview.conflicts.append({
            'code': 'geometry_retirement_plans', 'count': len(preview.plans),
        })
    tasks = _pending_removal_tasks(project, kind, area_id, preview.effective_from).exclude(
        planting_plan_id__in=[plan.pk for plan in preview.plans],
        origin__in=('automatic', 'template'),
    )
    task_count = tasks.count()
    if task_count:
        preview.conflicts.append({
            'code': 'geometry_retirement_pending_tasks', 'count': task_count,
            **_task_dependencies(tasks, offset, task_count),
        })


def _task_dependencies(
    tasks: QuerySet[Task], offset: int, count: int | None = None,
) -> dict[str, Any]:
    total = tasks.count() if count is None else count
    if not total:
        return {}
    ordered = tasks.select_related('season').annotate(
        same_display_task_count=Window(
            Count('pk'), partition_by=[F('title'), F('season_id'), F('due_date')],
        ),
    ).order_by('due_date', 'pk')
    paginated = total > MAX_LISTED_PLANS
    if paginated:
        # A localizable automatic task can match a differently stored title
        # on another page. The remaining details of a conflict-row label are its season and date.
        schedule = [F('season_id'), F('due_date')]
        ordered = ordered.annotate(
            same_schedule_task_count=Window(Count('pk'), partition_by=schedule),
            same_schedule_automatic_count=Window(
                Count('pk', filter=Q(origin='automatic')), partition_by=schedule,
            ),
        )
    page = ordered[offset:offset + MAX_LISTED_PLANS]
    summaries = [
        _task_dependency_summary(task, possible_localized_collision=(
            paginated and task.same_schedule_task_count > 1
            and task.same_schedule_automatic_count > 0
        ))
        for task in page
    ]
    return {'tasks': summaries, 'task_count': total}


def _run_checks(project: Project, preview: GeometryPreview, facts: GeometryFacts) -> None:
    preview.conflicts.clear()
    preview.warnings.clear()
    preview.physical_use = None
    preview.physical_use_result = None
    if preview.request.action == ACTION_RETIREMENT:
        _retirement_checks(project, preview)
        return
    if facts == preview.previous:
        if preview.beds:
            _beds_conflict(project, preview)
        else:
            preview.conflicts.append({'code': 'geometry_unchanged'})
        return
    physical = preview.request.action == ACTION_PHYSICAL_CHANGE
    if physical:
        use = _analyze_physical_use(project, preview)
        if use.blocked:
            preview.physical_use_result = use
            preview.physical_use = _physical_use_summary(use)
            preview.conflicts.append({'code': 'geometry_physical_use'})
            return
    _parent_conflict(project, preview, facts)
    _containment_conflict(project, preview, facts)
    _area_capacity_conflict(project, preview, facts)
    _children_conflict(preview, facts)
    _positions_conflict(project, preview, facts)
    _layouts_conflict(project, preview, facts)
    _beds_conflict(project, preview)
    if preview.following is not None:
        preview.warnings.append({
            'code': 'geometry_later_version_kept',
            'effective_from': preview.following.effective_from,
        })


def _fingerprint(preview: GeometryPreview, versions: list[Version]) -> str:
    state = {
        'versions': [[v.pk, v.revision, v.effective_from.isoformat(), v.state] for v in versions],
        'plans': [
            [plan.pk, plan.updated_at.isoformat()] for plan in preview.plans
        ],
        'descendants': preview.descendant_count,
        **({'replaced_setup': sorted(version.pk for version in preview.replaced_setup.values())}
           if preview.replaced_setup else {}),
        **({'beds': [
            [item.bed.pk, item.version.pk, item.version.revision, item.after.length_m,
             str(item.starts_on), str(item.resumes_on)] for item in preview.beds
        ]} if preview.beds else {}),
        **({'bed_moves': [move.record for move in preview.bed_moves]} if preview.bed_moves else {}),
        'descendant_versions': sorted(
            [kind, area_id, *(v.pk for v in versions), *(v.revision for v in versions)]
            for (kind, area_id), versions in preview.descendants.items()
        ),
    }
    if any(item['code'] in {'geometry_retirement_recorded_use', 'geometry_physical_use'}
           for item in preview.conflicts):
        state['recorded_use'] = True
    if preview.request.action == ACTION_RETIREMENT and preview.conflicts:
        state['retirement_conflicts'] = [item['code'] for item in preview.conflicts]
    return hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()


def _descendant_count(project: Project, kind: AreaKind, area_id: int) -> int:
    if kind == 'field':
        return Bed.objects.filter(project=project, field_id=area_id).count()
    if kind == 'location':
        return (
            Field.objects.filter(project=project, location_id=area_id).count()
            + Bed.objects.filter(project=project, field__location_id=area_id).count()
        )
    return 0


def _load_area(project: Project, kind: AreaKind, area_id: int, *, lock: bool) -> Model:
    queryset = AREA_MODELS[kind].objects.filter(project=project, pk=area_id)
    if lock:
        queryset = queryset.select_for_update(no_key=True)
    area = queryset.first()
    if area is None:
        raise GeometryChangeConflict('not_found', 'The area does not exist.')
    return area


def _descendant_timelines(
    project: Project, kind: AreaKind, area_id: int, *, lock: bool,
) -> dict[tuple[AreaKind, int], list[Version]]:
    if kind == 'bed':
        return {}
    beds = Bed.objects.filter(project=project).filter(
        Q(field_id=area_id) if kind == 'field' else Q(field__location_id=area_id),
    ).values_list('pk', flat=True)
    keys: list[tuple[AreaKind, int]] = [('bed', pk) for pk in beds]
    if kind == 'location':
        parcels = Field.objects.filter(project=project, location_id=area_id)
        keys += [('field', pk) for pk in parcels.values_list('pk', flat=True)]
    timelines: dict[tuple[AreaKind, int], list[Version]] = {key: [] for key in keys}
    versions = Version.objects.applicable().filter(project=project).filter(
        Q(bed_id__in=[pk for child_kind, pk in keys if child_kind == 'bed'])
        | Q(field_id__in=[pk for child_kind, pk in keys if child_kind == 'field']),
    ).order_by('effective_from', 'pk')
    if lock:
        versions = versions.select_for_update()
    for version in versions:
        timelines[(version.kind, version.owner_id)].append(version)
    return timelines


def _replaced_setups(
    request: GeometryChangeRequest,
    versions: list[Version],
    descendants: dict[tuple[AreaKind, int], list[Version]],
) -> dict[tuple[AreaKind, int], Version]:
    season = request.season
    if season is None or request.action == ACTION_CORRECTION:
        return {}
    timelines = {(request.kind, request.area_id): versions, **descendants}
    return {
        key: setup for key, timeline in timelines.items()
        if (setup := replaceable_setup(timeline, season)) is not None
    }


def _pinned_siblings(area, pins):
    if not pins:
        return []
    kind = _entity_type_for(area)
    location = measurement_location(area)
    scene = load_graphic_area_scene(location)
    if kind == 'location':
        raise GeometryChangeConflict('geometry_edit_stale', 'A site has no sibling placements.')
    siblings, layouts, _ = scene.siblings(kind, area.field_id if kind == 'bed' else location.pk)
    missing = siblings.keys() - layouts.keys()
    ids = {pin['id'] for pin in pins}
    if not ids <= missing or len(ids) != len(pins):
        raise GeometryChangeConflict('geometry_edit_stale', 'The inferred positions changed.')
    return [(siblings[pin['id']], pin) for pin in pins]


def is_initial_measurement_setup(versions: list[Version]) -> bool:
    return len(versions) == 1 and versions[0].origin in (
        Version.ORIGIN_NEW_AREA, Version.ORIGIN_LEGACY_OBSERVATION,
    )


def _check_initial_measurement_setup(project, kind, area_id, versions):
    if not is_initial_measurement_setup(versions) or area_is_used(project, kind, area_id):
        raise GeometryChangeConflict(
            'geometry_edit_stale', 'This area is no longer an unused measurement setup.',
        )


def _build_preview(
    project: Project, request: GeometryChangeRequest, *, lock: bool,
    child_placement=USE_CURRENT_POSITION,
    recorded_beds: Callable[[GeometryPreview], list[FollowingBed]] | None = None,
    recorded_bed_moves: list[BedMove] | None = None,
) -> GeometryPreview:
    """Locate and check a change.

    Undo and redo pass the beds and positions they recorded instead of the rule.
    """
    area = _load_area(project, request.kind, request.area_id, lock=lock)
    versions = _timeline(request.kind, area.pk, lock=lock)
    if resize := request.graphic_resize:
        expected = resize['expected_geometry']
        as_of = date.fromisoformat(expected['as_of'])
        check_measurement_match(area, versions, as_of, expected)
        if resize.get('initial_setup'):
            if request.action != ACTION_CORRECTION or request.season is not None:
                raise GeometryChangeConflict('geometry_edit_stale', 'This is not a setup edit.')
            _check_initial_measurement_setup(project, request.kind, area.pk, versions)
        pins = expected.get('inferred_positions', [])
        if resize['placement'] is not None and any(pin['id'] == area.pk for pin in pins):
            raise GeometryChangeConflict(
                'geometry_edit_stale', 'The resized area has two positions.',
            )
        _pinned_siblings(area, pins)
    target, effective_from = _locate(request, versions)
    previous = GeometryFacts.from_version(target)
    if request.graphic_resize and request.facts.parent_id != previous.parent_id:
        raise GeometryChangeConflict(
            'geometry_resize_parent', 'Review measurements within their saved area.',
        )
    if (
        request.action == ACTION_CORRECTION and request.revision is not None
        and request.revision != target.revision
    ):
        raise GeometryChangeConflict(
            'geometry_version_changed', 'The geometry changed since it was loaded.',
        )
    retiring = request.action == ACTION_RETIREMENT
    descendants = (
        _descendant_timelines(project, request.kind, area.pk, lock=lock) if retiring else {}
    )
    setups = _replaced_setups(request, versions, descendants)
    following = _following(versions, effective_from, setups.get((request.kind, area.pk)))
    interval_end = following.effective_from - timedelta(days=1) if following else None
    # Dates before a first legacy observation keep using it (as capacity does),
    # so correcting that observation also checks the earlier plans.
    compat_start = (
        None if target is versions[0] and target.origin == Version.ORIGIN_LEGACY_OBSERVATION
        and request.action == ACTION_CORRECTION else effective_from
    )
    if retiring:
        plans = _retirement_plans(project, request.kind, area.pk, effective_from)
    else:
        plans = list(_plans_in_interval(project, request.kind, area.pk, compat_start, interval_end))
    preview = GeometryPreview(
        request=request, area=area, effective_from=effective_from, interval_end=interval_end,
        target=target, following=following, previous=previous,
        plans=plans, descendant_count=_descendant_count(project, request.kind, area.pk),
        check_from=compat_start,
        descendants=descendants, timeline=versions if retiring else [], replaced_setup=setups,
    )
    preview.beds = (
        recorded_beds(preview) if recorded_beds
        else _following_beds(project, preview, lock=lock)
    )
    preview.bed_moves = (
        _bed_moves(project, preview, preview.beds, lock=lock) if recorded_bed_moves is None
        else recorded_bed_moves
    )
    _run_checks(project, preview, request.facts)
    if not retiring and not preview.conflicts:
        _check_child_geometry_layout(project, preview, placement=child_placement)
    preview.fingerprint = _fingerprint(preview, versions)
    return preview


_SUGGESTIBLE_CODES = (
    *_CHRONOLOGY_CODES, RETIREMENT_RECORDED_PARENT, 'geometry_retirement_plans',
    'geometry_retirement_recorded_use',
    'geometry_retirement_uncertain_use', 'geometry_retirement_pending_tasks',
)


def _continuing_plan_summary(plan: PlantingPlan) -> dict[str, Any]:
    season = _dependency_season(plan)
    return {
        'id': plan.pk,
        'label': _entity_display_name(plan),
        'season': season,
        'linkable': plan.season_id is None or season is not None,
        'is_perennial': plan.is_perennial_planting,
    }


def _later_season_failure(
    season: Season, candidate: GeometryPreview,
) -> tuple[int, dict[str, Any]]:
    """Classify why a later season failed (lower priority wins when none passes)."""
    season_data = _season_summary(season)
    use = candidate.physical_use_result
    if use is not None and use.continuing_plans and not use.in_interval_plans:
        listed = [
            _continuing_plan_summary(plan)
            for plan in use.continuing_plans[:MAX_LISTED_PLANS]
        ]
        return (1, {
            'reason': 'continuing_cultivation',
            'season': season_data,
            'plans': listed,
            'plan_count': len(use.continuing_plans),
        })
    non_use = [item for item in candidate.conflicts if item['code'] != 'geometry_physical_use']
    if non_use:
        return (2, {
            'reason': 'conflict',
            'season': season_data,
            'conflicts': non_use,
        })
    return (3, {
        'reason': 'later_season_used',
        'season': season_data,
        'source': 'tasks' if use is not None and use.tasks_only else 'plans',
    })


def _later_season_exception(
    season: Season, error: GeometryChangeConflict,
) -> tuple[int, dict[str, Any]]:
    conflict: dict[str, Any] = {'code': error.code}
    if 'effective_from' in error.context:
        conflict['effective_from'] = error.context['effective_from']
    return (2, {
        'reason': 'conflict',
        'season': _season_summary(season),
        'conflicts': [conflict],
    })


def _find_later_season(
    project: Project, request: GeometryChangeRequest, effective_from: date,
) -> tuple[Season | None, dict[str, Any] | None]:
    later = list(Season.objects.filter(
        project=project, start_date__gt=effective_from,
    ).order_by('start_date', 'pk')[:MAX_SUGGESTED_SEASONS])
    if not later:
        return None, {'reason': 'no_later_season'}
    best: tuple[int, dict[str, Any]] | None = None
    for season in later:
        try:
            choice = replace(request, season=season, version_id=None, revision=None)
            candidate = _build_preview(project, choice, lock=False)
        except GeometryChangeConflict as error:
            failure = _later_season_exception(season, error)
            if best is None or failure[0] < best[0]:
                best = failure
            continue
        if candidate.can_confirm:
            return season, None
        failure = _later_season_failure(season, candidate)
        if best is None or failure[0] < best[0]:
            best = failure
    return None, best[1] if best is not None else {'reason': 'no_later_season'}


def _first_safe_later_season(
    project: Project, request: GeometryChangeRequest, effective_from: date,
) -> Season | None:
    season, _block = _find_later_season(project, request, effective_from)
    return season


def suggest_change_season(project: Project, preview: GeometryPreview) -> None:
    """Name the first later season from which the same checks allow a change."""
    request = preview.request
    suggestible = (
        _SUGGESTIBLE_CODES if request.action == ACTION_RETIREMENT else (
            'geometry_physical_use', 'geometry_capacity_exceeded', 'geometry_positions_outside',
            'geometry_layouts_outside', 'geometry_children_exceed_area',
        ) if request.action == ACTION_PHYSICAL_CHANGE else ()
    )
    if preview.conflicts and all(conflict['code'] in suggestible for conflict in preview.conflicts):
        suggested, block = _find_later_season(project, request, preview.effective_from)
        preview.suggested_season = suggested
        if request.action == ACTION_PHYSICAL_CHANGE and suggested is None:
            preview.later_season_block = block


def preview_geometry_change(
    project: Project, request: GeometryChangeRequest, *, user_id: int,
) -> dict[str, Any]:
    """Dry run: what the change would do, and a token to confirm exactly that."""
    try:
        preview = _build_preview(project, request, lock=False)
    except GeometryChangeConflict as error:
        chronology_blocked = error.code in {
            'geometry_not_recorded_at_date',
            'geometry_area_retired',
            'geometry_version_exists_on_date',
        }
        if (
            request.action == ACTION_PHYSICAL_CHANGE
            and request.season is not None
            and chronology_blocked
        ):
            season = _first_safe_later_season(project, request, request.season.start_date)
            if season is not None:
                error.context['suggested_season'] = _season_summary(season)
        raise
    suggest_change_season(project, preview)
    token = _token(project, request, preview, user_id) if preview.can_confirm else None
    offer = _plan_shortening(project, preview)
    return preview.as_dict(token, offer and offer.as_dict(
        _token(project, request, preview, user_id, offer),
    ))


def _rechecked_with_plans(
    project: Project, preview: GeometryPreview, plans: list[PlantingPlan],
) -> GeometryPreview:
    """The same change checked against changed copies of its plans."""
    checked = replace(preview, plans=plans, conflicts=[], warnings=[])
    _run_checks(project, checked, checked.request.facts)
    if not checked.conflicts:
        _check_child_geometry_layout(project, checked, placement=USE_CURRENT_POSITION)
    return checked


def _plan_shortening(project: Project, preview: GeometryPreview) -> PlanShorteningOffer | None:
    """The offer to shorten the plans with their bed, when that alone makes the change possible.

    A parcel offers it for all beds that get shorter with it, also in Graphic; a
    bed resized there does not. Plans placed in Graphic and plans with recorded or
    possibly started cultivation never change; when one of them would have to,
    nothing is offered.
    """
    request = preview.request
    if (
        request.kind == 'location' or request.action == ACTION_RETIREMENT
        or (request.kind == 'bed' and (request.graphic_position_edit or request.graphic_resize))
        or not preview.conflicts
        or any(item['code'] != 'geometry_capacity_exceeded'
               or ('bed_id' in item) != (request.kind == 'field') for item in preview.conflicts)
    ):
        return None
    beds = [preview] if request.kind == 'bed' else _bed_previews(preview)
    if any(BedShortening.between(bed.previous, bed.request.facts) is None for bed in beds):
        return None
    index = build_general_crop_index(project.pk)
    prefetch_related_objects(
        [plan for bed in beds for plan in _own_area_plans(bed)], 'growing_method',
    )
    recorded = _recorded_interval_plan_ids(
        project, request.kind, preview.area.pk, date.min, None,
    )
    changed: dict[int, PlantingPlan] = {}
    blocked: set[int] = set()
    for bed in beds:
        shortened = _shortened_plans(project, bed, changed, recorded, index)
        if shortened is None:
            blocked.add(bed.area.pk)
        else:
            changed.update(shortened)
    if blocked:
        if request.kind == 'field':
            # Only the beds that stand in the way, not those whose plans could follow.
            preview.conflicts[:] = [
                item for item in preview.conflicts if item['bed_id'] in blocked
            ]
        return None
    checked = _rechecked_with_plans(
        project, preview, [changed.get(plan.pk, plan) for plan in preview.plans],
    )
    if not checked.can_confirm:
        return None
    return PlanShorteningOffer(checked, [
        ShortenedPlan(plan, changed[plan.pk]) for plan in preview.plans if plan.pk in changed
    ], index)


def _shortened_plans(
    project: Project, bed: GeometryPreview, changed: dict[int, PlantingPlan],
    recorded: set[int], index: GeneralCropIndex,
) -> dict[int, PlantingPlan] | None:
    """New values of the plans that no longer fit a shorter bed; None when one must not change."""
    checked = replace(
        bed, plans=[changed.get(plan.pk, plan) for plan in bed.plans], conflicts=[], warnings=[],
    )
    _area_capacity_conflict(project, checked, bed.request.facts)
    if not checked.conflicts:
        return {}
    shortening = BedShortening.between(bed.previous, bed.request.facts)
    try:
        shortened = shorten_plans(
            _own_area_plans(checked), shortening, rule=SuccessionRule.for_project(project),
            start=bed.check_from, end=bed.interval_end, index=index,
        )
    except PlanCannotBeShortened:
        return None
    plans = [item.before for item in shortened]
    if _plans_that_may_have_started(plans) or any(plan.pk in recorded for plan in plans):
        return None
    return {item.after.pk: item.after for item in shortened}


def _token_payload(
    project: Project, request: GeometryChangeRequest, preview: GeometryPreview, user_id: int,
    offer: PlanShorteningOffer | None = None,
) -> dict[str, Any]:
    return {
        'project': project.pk, 'user': user_id, 'kind': request.kind, 'id': request.area_id,
        'action': request.action, 'season': request.season.pk if request.season else None,
        'version': preview.target.pk, 'revision': preview.target.revision,
        'effective_from': preview.effective_from.isoformat(),
        'facts': json.loads(json.dumps(facts_as_dict(request.facts))),
        'fingerprint': preview.fingerprint,
        **({'graphic_position_edit': True} if request.graphic_position_edit else {}),
        **({'graphic_resize': request.graphic_resize} if request.graphic_resize else {}),
        **({'plan_shortening': offer.digest} if offer else {}),
    }


def _token(
    project: Project, request: GeometryChangeRequest, preview: GeometryPreview, user_id: int,
    offer: PlanShorteningOffer | None = None,
) -> str:
    return signing.dumps(
        _token_payload(project, request, preview, user_id, offer), salt=TOKEN_SALT, compress=True,
    )


# --- Confirmation -------------------------------------------------------------

def _read_token(token: str, project: Project, user_id: int) -> dict[str, Any]:
    try:
        payload = signing.loads(token, salt=TOKEN_SALT, max_age=TOKEN_MAX_AGE_SECONDS)
    except signing.BadSignature as exc:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The preview expired; check the change again.',
        ) from exc
    if payload.get('project') != project.pk or payload.get('user') != user_id:
        raise GeometryChangeConflict(
            'geometry_preview_stale', 'The preview belongs to another project or user.',
        )
    return payload


def _request_from_token(project: Project, payload: dict[str, Any]) -> GeometryChangeRequest:
    season = None
    if payload['season'] is not None:
        season = Season.objects.filter(project=project, pk=payload['season']).first()
        if season is None:
            raise GeometryChangeConflict(
                'geometry_preview_stale', 'The season changed since the preview.',
            )
    return GeometryChangeRequest(
        kind=payload['kind'], area_id=payload['id'], action=payload['action'],
        facts=_facts_from_dict(payload['facts']), season=season,
        version_id=payload['version'], revision=payload['revision'],
        graphic_position_edit=payload.get('graphic_position_edit', False),
        graphic_resize=payload.get('graphic_resize'),
    )


def _request_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _replayed(existing: BatchOperation, project: Project, user_id: int, token: str) -> dict:
    if (
        existing.project_id != project.pk or existing.initiated_by_id != user_id
        or existing.operation_type != BatchOperation.TYPE_GEOMETRY_CHANGE
        or not existing.completed_at
        or existing.context.get('_request_hash') != _request_hash(token)
    ):
        raise GeometryChangeConflict(
            'geometry_request_changed', 'This request ID belongs to another change.',
        )
    return {**_public_context(existing.context), 'batch_id': existing.pk}


def _public_context(context: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in context.items() if not key.startswith('_')}


def _retire(preview: GeometryPreview) -> list[Version]:
    """Retire the area and its descendants that are active at the date.

    Each retirement record keeps the facts and parent of the interval it ends.
    """
    request = preview.request
    _supersede_setup(preview)
    owners: list[tuple[AreaKind, int, Version | None]] = [
        (request.kind, preview.area.pk, preview.target),
    ]
    for (kind, area_id), versions in preview.descendants.items():
        in_effect = [item for item in versions if item.effective_from <= preview.effective_from]
        current = in_effect[-1] if in_effect else preview.replaced_setup.get((kind, area_id))
        if current is None or current.state == Version.STATE_ACTIVE:
            owners.append((kind, area_id, current))
    created = []
    for kind, area_id, current in owners:
        version = Version(
            project_id=preview.area.project_id,
            effective_from=preview.effective_from,
            origin=(
                Version.ORIGIN_PLANNING_REMOVAL
                if request.resolve_removal_entries
                else Version.ORIGIN_RETIREMENT
            ),
            state=Version.STATE_RETIRED,
            original_season=request.season,
            **{f'{kind}_id': area_id},
        )
        if current is not None:
            GeometryFacts.from_version(current).apply_to(version, kind)
        else:
            row = AREA_MODELS[kind].objects.get(pk=area_id)
            GeometryFacts.from_area(row).apply_to(version, kind)
        version.save()
        created.append(version)
    return created


def _supersede_setup(preview: GeometryPreview) -> None:
    Version.objects.filter(pk__in=[
        setup.pk for setup in preview.replaced_setup.values()
    ]).update(superseded=True)


def _apply(preview: GeometryPreview, facts: GeometryFacts) -> Version:
    request = preview.request
    if request.action == ACTION_RETIREMENT:
        return _retire(preview)[0]
    target = preview.target
    if request.action == ACTION_PHYSICAL_CHANGE and (
        target.origin != Version.ORIGIN_PHYSICAL_CHANGE
        or target.effective_from != preview.effective_from
    ):
        _supersede_setup(preview)
        version = Version(
            project_id=preview.area.project_id, effective_from=preview.effective_from,
            origin=Version.ORIGIN_PHYSICAL_CHANGE, original_season=request.season,
            **{f'{request.kind}_id': preview.area.pk},
        )
        facts.apply_to(version, request.kind)
        version.save()
        return version
    correct_version(target, facts)
    return target


def _sync_mirror_after(area: Model, kind: AreaKind, *, actor_label: str) -> list[str]:
    mirrored = mirror_version(kind, area.pk)
    if mirrored is None:
        return []
    changed = write_present_facts(area, GeometryFacts.from_version(mirrored))
    _follow_parent_change(area, kind, changed, actor_label=actor_label)
    return changed


def _follow_parent_change(
    area: Model, kind: AreaKind, changed: list[str], *, actor_label: str,
) -> None:
    """Keep schematic bed layouts with their location, as a direct move does."""
    if kind == 'bed' and 'field_id' in changed:
        parcel = Field.objects.get(pk=area.field_id)
        layouts = BedLayout.objects.filter(project_id=area.project_id, bed=area)
        move_bed_layouts(layouts, parcel.location_id, user_name=actor_label)
    elif kind == 'field' and 'location_id' in changed:
        layouts = BedLayout.objects.filter(project_id=area.project_id, bed__field=area)
        move_bed_layouts(layouts, area.location_id, user_name=actor_label)


def _record(
    project: Project, area: Model, changed: list[str], *, actor_label: str,
    batch: BatchOperation,
) -> None:
    record_entity_revision(
        project=project, entity_type=_entity_type_for(area), object_id=area.pk,
        action=EntityRevision.ACTION_UPDATED, snapshot=_serialize_instance(area),
        display_name=_entity_display_name(area), changed_fields=changed or ['geometry'],
        user_name=actor_label, batch_operation=batch,
    )


def confirm_geometry_change(
    project: Project, token: str, request_id: UUID, *, user_id: int, actor_label: str,
) -> dict[str, Any]:
    """Recheck and apply a previewed change atomically, or replay its receipt."""
    payload = _read_token(token, project, user_id)
    previous = BatchOperation.objects.filter(request_id=request_id).first()
    if previous is not None:
        return _replayed(previous, project, user_id, token)
    request = _request_from_token(project, payload)
    with transaction.atomic():
        lock_crop_project(project.pk)
        preview = _build_preview(project, request, lock=True)
        offer = _plan_shortening(project, preview) if 'plan_shortening' in payload else None
        if _token_payload(project, request, preview, user_id, offer) != payload:
            raise GeometryChangeConflict(
                'geometry_preview_stale', 'The area or its plans changed; check the change again.',
            )
        if offer is not None:
            preview = offer.preview
        if not preview.can_confirm:
            raise GeometryChangeConflict(
                'geometry_change_blocked', 'The change conflicts with existing plans.',
                conflicts=preview.conflicts,
            )
        try:
            with transaction.atomic():
                batch = start_batch_operation(
                    project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
                    request_id=request_id, initiated_by_id=user_id, user_name=actor_label,
                )
        except IntegrityError as exc:
            raise GeometryChangeConflict(
                'geometry_request_changed', 'This request ID belongs to another change.',
            ) from exc
        resize = request.graphic_resize or {}
        _apply_geometry_batch(
            project, batch, preview, actor_label=actor_label, request_hash=_request_hash(token),
            graphic=bool(resize.get('automatic')), initial_setup=bool(resize.get('initial_setup')),
            placement=_previewed_resize_placement(request),
            pins=_previewed_pins(request),
            plan_changes=_plan_changes(offer.plans) if offer else (),
        )
    # The batch ID lets the client undo exactly this change through the checked revert (#1780).
    return {**_public_context(batch.context), 'batch_id': batch.pk}


def _previewed_resize_placement(request: GeometryChangeRequest) -> dict | None:
    resize = request.graphic_resize
    if not resize or not resize['placement'] or not _shows_placements(request):
        return None
    return resize['placement']


def _previewed_pins(request: GeometryChangeRequest) -> list[dict[str, Any]]:
    resize = request.graphic_resize
    if resize and _shows_placements(request):
        return resize['expected_geometry'].get('inferred_positions', [])
    return []


# --- Plans saved together with their bed (#3357) ------------------------------

def _plan_values(plan: PlantingPlan) -> dict[str, Any]:
    """The shortened fields as JSON; decimals stay exact strings."""
    values = {name: getattr(plan, name) for name in SHORTENED_FIELDS}
    return {
        name: str(value) if isinstance(value, Decimal) else value for name, value in values.items()
    }


def _python_plan_values(values: dict[str, Any]) -> dict[str, Any]:
    return {
        name: PlantingPlan._meta.get_field(name).to_python(value) for name, value in values.items()
    }


def _plan_changes(shortened: list[ShortenedPlan]) -> list[dict[str, Any]]:
    return [
        {'id': item.before.pk, 'before': _plan_values(item.before),
         'after': _plan_values(item.after)}
        for item in shortened
    ]


def _with_plan_changes(
    preview: GeometryPreview, changes: list[dict[str, Any]], *, source: str, target: str,
) -> list[PlantingPlan]:
    """Copies of the preview's plans with their ``target`` values.

    Refused when a plan left the bed or its shortened values changed meanwhile.
    """
    plans = {plan.pk: plan for plan in preview.plans}
    for change in changes:
        plan = plans.get(change['id'])
        current = plan and {name: getattr(plan, name) for name in change[source]}
        if current != _python_plan_values(change[source]):
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'A planting plan changed after this action.',
            )
        restored = copy(plan)
        for name, value in _python_plan_values(change[target]).items():
            setattr(restored, name, value)
        plans[plan.pk] = restored
    return list(plans.values())


def _save_plan_changes(
    project: Project, changes: list[dict[str, Any]], *, source: str, target: str,
    actor_label: str, batch: BatchOperation,
) -> None:
    """Save the new values like an edit in the plan table, in the batch's history entry."""
    plans = PlantingPlan.objects.select_for_update().filter(
        project=project, pk__in=[change['id'] for change in changes],
    ).in_bulk()
    for change in changes:
        plan = plans.get(change['id'])
        current = plan and {name: getattr(plan, name) for name in change[source]}
        if current != _python_plan_values(change[source]):
            raise GeometryChangeConflict(
                'geometry_preview_stale', 'A planting plan changed; check the change again.',
            )
        before = _serialize_instance(plan)
        for name, value in _python_plan_values(change[target]).items():
            setattr(plan, name, value)
        if batch.initiated_by_id:
            plan.updated_by_id = batch.initiated_by_id
        plan.save()
        synchronize_plan_tasks(plan)
        plan.refresh_from_db()
        snapshot = _serialize_instance(plan)
        record_entity_revision(
            project=project, entity_type='planting_plan', object_id=plan.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
            display_name=_entity_display_name(plan),
            changed_fields=_diff_changed_fields(before, snapshot),
            user_name=actor_label, batch_operation=batch,
        )


def _save_bed_changes(
    project: Project, preview: GeometryPreview, *, actor_label: str, batch: BatchOperation,
) -> list[dict[str, Any]]:
    if not preview.beds:
        return []
    season, following = preview.request.season, preview.following
    return save_following_beds(
        project, preview.beds,
        season_id=season.pk if season else preview.target.original_season_id,
        resume_season_id=following.original_season_id if following else None,
        actor_label=actor_label, batch=batch,
    )


def _apply_geometry_batch(
    project, batch, preview, *, actor_label, request_hash=None, graphic=False, placement=None,
    pins=(), prior_inverse=None, initial_setup=False, plan_changes=(),
):
    request, area = preview.request, preview.area
    graphic_context = {}
    pinned = _pinned_siblings(area, pins)
    if graphic:
        scene = load_graphic_area_scene(measurement_location(area))
        history_revision = graphic_history_revision(scene)
        graphic_context = {
            'location_id': scene.location.pk,
            '_before_logical': current_graphic_history_revision(scene, history_revision),
            '_geometry_season': request.season.pk if request.season else None,
            **({'_initial_setup': True} if initial_setup else {}),
        }
        if pins:
            graphic_context['_placements_inferred'] = pins
    if placement is not None and (graphic or preview.bed_moves):
        graphic_context['_placement_before'] = measurement_placement(area)
        graphic_context['_placement_after'] = placement
    move_records = [move.record for move in preview.bed_moves]
    created = (_retire(preview) if request.action == ACTION_RETIREMENT
               else [_apply(preview, request.facts)])
    version = created[0]
    with revision_batch(batch):
        changed = _sync_mirror_after(area, request.kind, actor_label=actor_label)
        if placement is not None:
            apply_measurement_placement(area, placement, actor_label=actor_label)
        for sibling, pin in pinned:
            apply_measurement_placement(sibling, {**pin, 'runs_across_parcel': False},
                                        actor_label=actor_label)
        _record(project, area, changed, actor_label=actor_label, batch=batch)
        bed_changes = _save_bed_changes(project, preview, actor_label=actor_label, batch=batch)
        save_bed_moves(project, preview.bed_moves, actor_label=actor_label)
        _save_plan_changes(project, plan_changes, source='before', target='after',
                           actor_label=actor_label, batch=batch)
    if graphic:
        revision = graphic_history_revision(load_graphic_area_scene(measurement_location(area)))
        graphic_context['_after_history_revision'] = revision
        graphic_context['_after_logical'] = (
            prior_inverse.context['_before_logical'] if prior_inverse else revision
        )
    batch.context = {
        'kind': request.kind, 'id': area.pk, 'name': area.name,
        'action': request.action, 'version_id': version.pk,
        'effective_from': preview.effective_from.isoformat(),
        'season_label': request.season.label if request.season else '',
        'previous': facts_as_dict(preview.previous),
        'proposed': facts_as_dict(request.facts),
        'revision_after': version.revision,
        'version_ids': [item.pk for item in created],
        '_superseded_setup_ids': [setup.pk for setup in preview.replaced_setup.values()],
        '_updated_existing_physical_version': (
            request.action == ACTION_PHYSICAL_CHANGE and version.pk == preview.target.pk
        ),
        **({'_request_hash': request_hash} if request_hash is not None else {}),
        **({'_plan_changes': list(plan_changes)} if plan_changes else {}),
        **({'bed_lengths': bed_lengths(preview.beds), '_bed_changes': bed_changes}
           if bed_changes else {}),
        **({'_bed_moves': move_records} if move_records else {}),
        **({'_geometry_season': request.season.pk if request.season else None}
           if plan_changes or bed_changes or move_records else {}),
        **graphic_context,
    }
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])


# --- Checked inverse ----------------------------------------------------------

def restore_superseded_setup(project: Project, batch: BatchOperation) -> None:
    ids = batch.context.get('_superseded_setup_ids', [])
    updated = Version.objects.filter(project=project, pk__in=ids, superseded=True).update(
        superseded=False,
    )
    if updated != len(ids):
        raise GeometryChangeConflict('geometry_undo_changed', 'The original setup changed.')


def _continue_checked_undo(project: Project, batch: BatchOperation, version: Version) -> None:
    """Rebase the preceding batch only if it owned the revision we restored."""
    preceding = BatchOperation.objects.filter(
        project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        pk__lt=batch.pk, completed_at__isnull=False, reverted_at__isnull=True,
        context__version_id=version.pk,
    ).order_by('-pk').first()
    if preceding is None:
        return
    context = preceding.context
    previous_revision = batch.context['revision_after'] - 1
    if (
        context.get('_undo_revision', context['revision_after']) == previous_revision
        and context['proposed'] == batch.context['previous']
    ):
        context['_undo_revision'] = version.revision
        preceding.save(update_fields=['context'])


def _check_graphic_history(area, context):
    scene = load_graphic_area_scene(measurement_location(area))
    revision = current_graphic_history_revision(scene, graphic_history_revision(scene))
    if scene.location.pk != context['location_id'] or revision != context['_after_logical']:
        raise GeometryChangeConflict('geometry_undo_changed', 'The graphical area changed.')


def _check_saved_placement(area: Model, context: dict[str, Any], side: str) -> None:
    """Outside the Graphic history nothing else notices that the area moved meanwhile."""
    if side not in context:
        return
    saved, current = context[side], measurement_placement(area)
    if (saved is None) != (current is None) or (
        saved and any(saved[axis] != current[axis] for axis in ('x', 'y'))
    ):
        raise GeometryChangeConflict('geometry_undo_changed', 'The area moved after this action.')


def _checked_measurement_inverse(project, batch, kind, area):
    context = batch.context
    versions = _timeline(kind, area.pk, lock=True)
    if context.get('_initial_setup'):
        _check_initial_measurement_setup(project, kind, area.pk, versions)
    version = next((item for item in versions if item.pk == context['version_id']), None)
    expected_revision = context.get('_undo_revision', context['revision_after'])
    if version is None or version.revision != expected_revision:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'The geometry changed after this action.',
        )
    if any(item.created_at > batch.created_at and item.pk != version.pk for item in versions):
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A later geometry change relies on this one.',
        )
    previous = _facts_from_dict(context['previous'])
    inverse = GeometryChangeRequest(
        kind=kind, area_id=area.pk, action=ACTION_CORRECTION, facts=previous,
        version_id=version.pk, revision=version.revision,
    )
    preview = _build_preview(
        project, inverse, lock=True,
        child_placement=context.get('_placement_before', USE_CURRENT_POSITION),
        recorded_beds=_recorded_beds(project, batch),
        recorded_bed_moves=_recorded_bed_moves(project, context, source='after', target='before'),
    )
    if changes := context.get('_plan_changes'):
        preview = _rechecked_with_plans(
            project, preview,
            _with_plan_changes(preview, changes, source='after', target='before'),
        )
    if context['action'] == ACTION_PHYSICAL_CHANGE and _physical_use_conflict(project, preview):
        preview.conflicts.append({'code': 'geometry_physical_use'})
    if not preview.can_confirm:
        raise GeometryChangeConflict(
            'geometry_undo_blocked', 'Current plans no longer fit the previous measurements.',
            conflicts=preview.conflicts,
        )
    return version, previous, preview


def _active_bed_changes(context: dict[str, Any]) -> list[dict[str, Any]]:
    """The beds a batch still holds at their new length."""
    return [] if '_beds_reset' in context else context.get('_bed_changes', [])


def _recorded_beds(
    project: Project, batch: BatchOperation,
) -> Callable[[GeometryPreview], list[FollowingBed]]:
    """The inverse of a batch's bed changes, refused once a bed changed again."""
    def inverse(preview: GeometryPreview) -> list[FollowingBed]:
        records = _active_bed_changes(batch.context)
        if not records:
            return []
        try:
            return recorded_beds_inverse(
                project, records, batch, start=preview.check_from, end=preview.interval_end,
            )
        except FollowingBedsChanged as exc:
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'A bed changed after this action.',
            ) from exc
    return inverse


def _recorded_bed_moves(
    project: Project, context: dict[str, Any], *, source: str, target: str,
) -> list[BedMove]:
    """The positions a batch saved with its parcel, refused once a bed moved again."""
    try:
        return recorded_moves(
            project, context.get('_bed_moves', []), source=source, target=target,
        )
    except BedPositionsChanged as exc:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A bed moved after this action.',
        ) from exc


def _save_beds_inverse(
    project: Project, source: BatchOperation, beds: list[FollowingBed], *,
    actor_label: str, batch: BatchOperation,
) -> None:
    if not beds:
        return
    try:
        save_recorded_inverse(
            project, source.context['_bed_changes'], beds, actor_label=actor_label, batch=batch,
        )
    except FollowingBedsChanged as exc:
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A bed changed after this action.',
        ) from exc


def _undo_measurement_placements(project, kind, area, context, *, actor_label):
    if '_placement_before' in context:
        restore_measurement_placement(area, context['_placement_before'], actor_label=actor_label)
    pins = context.get('_placements_inferred', [])
    for pin in pins:
        sibling = _load_area(project, kind, pin['id'], lock=True)
        restore_measurement_placement(sibling, None, actor_label=actor_label)


def undo_geometry_change(
    project: Project, batch: BatchOperation, *, actor_label: str,
) -> int | None:
    """Undo one confirmed change when nothing since then relies on it.

    The inverse goes through the same checks as a forward change: a later
    version, a further correction or plans that no longer fit the previous
    measurements block it instead of being changed silently.
    """
    if batch.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This change was already undone.')
    context = batch.context
    kind: AreaKind = context['kind']
    if context['action'] == ACTION_RETIREMENT:
        _undo_retirement(project, batch, actor_label=actor_label)
        return None
    if context['action'] == ACTION_BEDS_RESET:
        _undo_beds_reset(project, batch, actor_label=actor_label)
        return None
    with transaction.atomic():
        lock_crop_project(project.pk)
        batch.refresh_from_db(fields=['context', 'reverted_at'])
        if batch.reverted_at is not None:
            raise GeometryChangeConflict('geometry_undo_done', 'This change was already undone.')
        context = batch.context
        area = _load_area(project, kind, context['id'], lock=True)
        graphic = '_after_history_revision' in context
        if graphic:
            _check_graphic_history(area, context)
        else:
            _check_saved_placement(area, context, '_placement_after')
        version, previous, preview = _checked_measurement_inverse(project, batch, kind, area)
        revert = start_batch_operation(
            project=project, operation_type=BatchOperation.TYPE_REVERTED,
            context={'reverted_operation_type': batch.operation_type,
                     **_public_context(context)},
            user_name=actor_label,
        )
        if context['action'] == ACTION_PHYSICAL_CHANGE and not context.get(
            '_updated_existing_physical_version',
        ):
            version.delete()
            restore_superseded_setup(project, batch)
        else:
            correct_version(version, previous)
            _continue_checked_undo(project, batch, version)
        with revision_batch(revert):
            changed = _sync_mirror_after(area, kind, actor_label=actor_label)
            _undo_measurement_placements(project, kind, area, context, actor_label=actor_label)
            _record(project, area, changed, actor_label=actor_label, batch=revert)
            _save_beds_inverse(
                project, batch, preview.beds, actor_label=actor_label, batch=revert,
            )
            save_bed_moves(project, preview.bed_moves, actor_label=actor_label)
            _save_plan_changes(project, context.get('_plan_changes', []), source='after',
                               target='before', actor_label=actor_label, batch=revert)
        if context.keys() & {'_plan_changes', '_bed_changes', '_bed_moves'}:
            revert.context[PLAN_SHORTENING_REDO] = batch.pk
        if graphic:
            scene = load_graphic_area_scene(measurement_location(area))
            revert.context.update({
                'location_id': scene.location.pk,
                '_before_logical': context['_after_logical'],
                '_after_logical': context['_before_logical'],
                '_after_history_revision': graphic_history_revision(scene),
                GRAPHIC_REDO: batch.pk,
            })
        batch.reverted_at = timezone.now()
        batch.save(update_fields=['reverted_at'])
        revert.completed_at = timezone.now()
        revert.save(update_fields=['context', 'completed_at'])
        return revert.pk if graphic else None


def _redone_version_id(
    project: Project, kind: AreaKind, area_id: int, effective: date, context: dict[str, Any],
) -> int | None:
    versions = _timeline(kind, area_id, lock=True)
    if context.get('_initial_setup'):
        _check_initial_measurement_setup(project, kind, area_id, versions)
    return next((item.pk for item in versions if item.effective_from == effective), None)


@transaction.atomic
def redo_checked_measurement(
    project: Project, inverse: BatchOperation, *, actor_id: int, actor_label: str,
) -> int:
    """Reapply an undone Graphic measurement, or one saved with beds or plans, checked again."""
    lock_crop_project(project.pk)
    inverse.refresh_from_db(fields=['context', 'reverted_at'])
    if inverse.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This change was already reapplied.')
    inverse_context = inverse.context
    graphic = GRAPHIC_REDO in inverse_context
    original = BatchOperation.objects.filter(
        project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        pk=inverse_context[GRAPHIC_REDO if graphic else PLAN_SHORTENING_REDO],
        reverted_at__isnull=False,
    ).first()
    if original is None:
        raise GeometryChangeConflict('geometry_undo_changed', 'The original measurement changed.')
    context = original.context
    kind, area_id, action = context['kind'], context['id'], context['action']
    area = _load_area(project, kind, area_id, lock=True)
    if graphic:
        _check_graphic_history(area, inverse_context)
    else:
        _check_saved_placement(area, context, '_placement_before')
    previous = _facts_from_dict(context['previous'])
    season = Season.objects.filter(project=project, pk=context['_geometry_season']).first()
    effective = date.fromisoformat(context['effective_from'])
    version_id = None
    if action == ACTION_CORRECTION:
        version_id = _redone_version_id(project, kind, area_id, effective, context)
    request = GeometryChangeRequest(
        kind=kind, area_id=area_id, action=action, season=season, version_id=version_id,
        facts=_facts_from_dict(context['proposed']), graphic_position_edit=graphic,
        beds_stay=not _active_bed_changes(context),
    )
    preview = _build_preview(
        project, request, lock=True,
        child_placement=context.get('_placement_after', USE_CURRENT_POSITION),
        recorded_bed_moves=_recorded_bed_moves(project, context, source='before', target='after'),
    )
    if preview.previous != previous or preview.effective_from != effective:
        raise GeometryChangeConflict('geometry_undo_changed', 'The original measurements changed.')
    if change_signature(preview.beds) != record_signature(_active_bed_changes(context)):
        raise GeometryChangeConflict('geometry_undo_changed', 'The beds of this parcel changed.')
    plan_changes = context.get('_plan_changes', [])
    if plan_changes:
        preview = _rechecked_with_plans(
            project, preview,
            _with_plan_changes(preview, plan_changes, source='before', target='after'),
        )
    if not preview.can_confirm:
        raise GeometryChangeConflict(
            'geometry_undo_blocked', 'Current plans no longer fit these measurements.',
        )
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        initiated_by_id=actor_id, user_name=actor_label,
    )
    _apply_geometry_batch(
        project, batch, preview, actor_label=actor_label, graphic=graphic,
        placement=context.get('_placement_after'), pins=context.get('_placements_inferred', []),
        prior_inverse=inverse, initial_setup=bool(context.get('_initial_setup')),
        plan_changes=plan_changes,
    )
    inverse.reverted_at = timezone.now()
    inverse.save(update_fields=['reverted_at'])
    return batch.pk


# --- Earlier length for the beds of a lengthened parcel (#3358) ------------------

def _beds_reset_source(project: Project, batch_id: int) -> BatchOperation:
    source = BatchOperation.objects.filter(
        project=project, pk=batch_id, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        completed_at__isnull=False,
    ).first()
    lengths = source and source.context.get('bed_lengths')
    if not lengths or not source.context.get('_bed_changes'):
        raise GeometryChangeConflict('not_found', 'No beds changed with this parcel.')
    if source.context['proposed']['length_m'] < source.context['previous']['length_m']:
        raise GeometryChangeConflict(
            'geometry_change_blocked', 'The earlier bed length no longer fits the parcel.',
        )
    if source.reverted_at is not None or '_beds_reset' in source.context:
        raise GeometryChangeConflict('geometry_undo_done', 'This change was already undone.')
    return source


def _parcel_of(
    project: Project, source: BatchOperation,
) -> tuple[Model, Version, GeometryFacts]:
    """The locked parcel, still with the length its beds followed."""
    context = source.context
    area = _load_area(project, 'field', context['id'], lock=True)
    versions = _timeline('field', area.pk, lock=True)
    version = next((item for item in versions if item.pk == context['version_id']), None)
    facts = version and GeometryFacts.from_version(version)
    if facts != _facts_from_dict(context['proposed']):
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'The parcel changed after this action.',
        )
    return area, version, facts


def _require_confirmable(preview: GeometryPreview) -> None:
    if not preview.can_confirm:
        raise GeometryChangeConflict(
            'geometry_undo_blocked', 'Current plans no longer fit the previous measurements.',
            conflicts=preview.conflicts,
        )


def reset_following_beds(
    project: Project, batch_id: int, request_id: UUID, *, user_id: int, actor_label: str,
) -> dict[str, Any]:
    """Give the beds of a lengthened parcel their earlier length; the parcel keeps its own.

    Refused when the parcel, a bed or a plan changed so that the earlier length
    no longer applies. The batch is its own history entry with its own Undo.
    """
    request_key = f'beds-reset:{batch_id}'
    existing = BatchOperation.objects.filter(request_id=request_id).first()
    if existing is not None:
        return _replayed(existing, project, user_id, request_key)
    with transaction.atomic():
        lock_crop_project(project.pk)
        source = _beds_reset_source(project, batch_id)
        batch = _reset_beds(
            project, source, actor_id=user_id, actor_label=actor_label,
            request_id=request_id, request_hash=_request_hash(request_key),
        )
    return {**_public_context(batch.context), 'batch_id': batch.pk}


def _reset_beds(
    project: Project, source: BatchOperation, *, actor_id: int, actor_label: str,
    request_id: UUID | None = None, request_hash: str | None = None,
) -> BatchOperation:
    area, version, facts = _parcel_of(project, source)
    preview = _build_preview(
        project, GeometryChangeRequest(
            kind='field', area_id=area.pk, action=ACTION_CORRECTION, facts=facts,
            version_id=version.pk,
        ), lock=True, recorded_beds=_recorded_beds(project, source),
    )
    if source.context['action'] == ACTION_PHYSICAL_CHANGE and _physical_use_conflict(
        project, preview,
    ):
        preview.conflicts.append({'code': 'geometry_physical_use'})
    _require_confirmable(preview)
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        request_id=request_id, initiated_by_id=actor_id, user_name=actor_label,
    )
    _save_beds_inverse(project, source, preview.beds, actor_label=actor_label, batch=batch)
    context = source.context
    batch.context = {
        **{key: context[key] for key in ('kind', 'id', 'name', 'effective_from', 'season_label')},
        'action': ACTION_BEDS_RESET, 'bed_lengths': bed_lengths(preview.beds),
        '_source_batch': source.pk,
        **({'_request_hash': request_hash} if request_hash else {}),
    }
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    context['_beds_reset'] = batch.pk
    source.save(update_fields=['context'])
    return batch


def _undo_beds_reset(project: Project, batch: BatchOperation, *, actor_label: str) -> None:
    """Let the beds follow their parcel again, as long as nothing changed since."""
    with transaction.atomic():
        lock_crop_project(project.pk)
        batch.refresh_from_db(fields=['context', 'reverted_at'])
        if batch.reverted_at is not None:
            raise GeometryChangeConflict('geometry_undo_done', 'This change was already undone.')
        source = BatchOperation.objects.filter(
            project=project, pk=batch.context['_source_batch'], reverted_at__isnull=True,
        ).first()
        if source is None or source.context.get('_beds_reset') != batch.pk:
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'The parcel changed after this action.',
            )
        context = source.context
        area, version, facts = _parcel_of(project, source)
        season = Season.objects.filter(project=project, pk=context['_geometry_season']).first()

        def follow_again(preview: GeometryPreview) -> list[FollowingBed]:
            request = replace(
                preview.request, action=context['action'], season=season, facts=facts,
            )
            return _following_beds(project, replace(
                preview, request=request, previous=_facts_from_dict(context['previous']),
            ), lock=True)

        preview = _build_preview(
            project, GeometryChangeRequest(
                kind='field', area_id=area.pk, action=ACTION_CORRECTION, facts=facts,
                version_id=version.pk,
            ), lock=True, recorded_beds=follow_again,
        )
        if change_signature(preview.beds) != record_signature(context['_bed_changes']):
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'The beds of this parcel changed.',
            )
        _require_confirmable(preview)
        revert = start_batch_operation(
            project=project, operation_type=BatchOperation.TYPE_REVERTED,
            context={'reverted_operation_type': batch.operation_type,
                     **_public_context(batch.context), BEDS_RESET_REDO: source.pk},
            user_name=actor_label,
        )
        with revision_batch(revert):
            context['_bed_changes'] = _save_bed_changes(
                project, replace(preview, request=replace(preview.request, season=season)),
                actor_label=actor_label, batch=revert,
            )
        del context['_beds_reset']
        source.save(update_fields=['context'])
        batch.reverted_at = revert.completed_at = timezone.now()
        batch.save(update_fields=['reverted_at'])
        revert.save(update_fields=['completed_at'])


@transaction.atomic
def redo_beds_reset(
    project: Project, inverse: BatchOperation, *, actor_id: int, actor_label: str,
) -> int:
    """Set the beds back once more after that was undone."""
    lock_crop_project(project.pk)
    inverse.refresh_from_db(fields=['context', 'reverted_at'])
    if inverse.reverted_at is not None:
        raise GeometryChangeConflict('geometry_undo_done', 'This change was already reapplied.')
    source = _beds_reset_source(project, inverse.context[BEDS_RESET_REDO])
    batch = _reset_beds(project, source, actor_id=actor_id, actor_label=actor_label)
    inverse.reverted_at = timezone.now()
    inverse.save(update_fields=['reverted_at'])
    return batch.pk


def save_parcel_with_beds(
    project: Project, parcel: Field, target: Version, facts: GeometryFacts, *,
    user_id: int, actor_label: str, graphic: bool = False,
    placement: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Correct an unused parcel in place together with the beds that follow its length.

    From Graphic it also saves the parcel's own ``placement`` and its beds' positions.
    Returns the receipt, or None without a change when no bed is affected. Raises
    ``GeometryChangeConflict`` when the beds cannot follow a shorter parcel. Call
    it under the project lock.
    """
    preview = _build_preview(project, GeometryChangeRequest(
        kind='field', area_id=parcel.pk, action=ACTION_CORRECTION, facts=facts,
        version_id=target.pk, revision=target.revision, graphic_position_edit=graphic,
    ), lock=True, child_placement=placement or USE_CURRENT_POSITION)
    if not preview.beds and not preview.bed_moves:
        return None
    if not preview.can_confirm:
        if facts.length_m > preview.previous.length_m:
            return None
        raise GeometryChangeConflict('geometry_change_blocked', 'The beds cannot follow.')
    batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        initiated_by_id=user_id, user_name=actor_label,
    )
    _apply_geometry_batch(project, batch, preview, actor_label=actor_label, placement=placement)
    return {**_public_context(batch.context), 'batch_id': batch.pk}


def check_retirement_inverse(
    project: Project, batch: BatchOperation, kind: AreaKind, target_ids: set[int],
) -> None:
    """Check retired versions and current dependencies under the project lock."""
    ids = batch.context['version_ids']
    if not ids and not target_ids:
        return
    retired = list(Version.objects.select_for_update().filter(project=project, pk__in=ids))
    if len(retired) != len(ids) or any(version.revision != 1 for version in retired):
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'The retirement changed after this action.',
        )
    later = Version.objects.filter(project=project, created_at__gt=batch.created_at).filter(
        Q(location_id__in=[v.location_id for v in retired if v.location_id])
        | Q(field_id__in=[v.field_id for v in retired if v.field_id])
        | Q(bed_id__in=[v.bed_id for v in retired if v.bed_id]),
    ).exclude(pk__in=ids)
    if later.exists():
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'A later geometry change relies on this retirement.',
        )
    boundaries = {
        version.owner_id: version.effective_from for version in retired if version.kind == kind
    }
    if target_ids - boundaries.keys():
        raise GeometryChangeConflict(
            'geometry_undo_changed', 'The retirement changed after this action.',
        )
    if "_entry_guards" in batch.context:
        # The checked removal compares the complete retained and detached record sets itself.
        return
    for area_id in sorted(target_ids):
        start = boundaries[area_id]
        if (
            _retirement_plans(project, kind, area_id, start)
            or _recorded_use(project, kind, area_id, start)
            or _pending_removal_tasks(project, kind, area_id, start).exists()
        ):
            raise GeometryChangeConflict(
                'geometry_undo_changed', 'Plans or tasks changed after the area was retired.',
            )


def _undo_retirement(project: Project, batch: BatchOperation, *, actor_label: str) -> None:
    """Make retired areas available again while no later record relies on it."""
    context = batch.context
    with transaction.atomic():
        lock_crop_project(project.pk)
        area = _load_area(project, context['kind'], context['id'], lock=True)
        check_retirement_inverse(project, batch, context['kind'], {area.pk})
        revert = start_batch_operation(
            project=project, operation_type=BatchOperation.TYPE_REVERTED,
            context={'reverted_operation_type': batch.operation_type,
                     **_public_context(context)},
            user_name=actor_label,
        )
        Version.objects.filter(pk__in=context['version_ids']).delete()
        restore_superseded_setup(project, batch)
        with revision_batch(revert):
            changed = _sync_mirror_after(area, context['kind'], actor_label=actor_label)
            _record(project, area, changed, actor_label=actor_label, batch=revert)
        batch.reverted_at = timezone.now()
        batch.save(update_fields=['reverted_at'])
        revert.completed_at = timezone.now()
        revert.save(update_fields=['completed_at'])
