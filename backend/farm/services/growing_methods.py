"""Growing methods of a crop and the values a plan takes from its chosen method (#2912).

A crop can describe several named growing methods ("Seed onion", "Winter
onion"), each with a cultivation type, its own timing windows and optional
durations and spacing (``CropGrowingMethod``). Methods belong to a general
Kultur or to a crop without one; a linked Sorte offers its general Kultur's
methods (:func:`offering_crop`).

For a plan, the first value found wins (:func:`resolve_plan_crop_field`):

1. an explicit value on the plan (its own spacing or harvest dates, handled
   by the callers that already read them first);
2. the chosen method's value;
3. the Sorte's own value;
4. the general Kultur's value.

A growth duration belongs to a cultivation type (#3500): steps 3 and 4 look for
the plan's type first and only then, again in this order, for the other type's
(:func:`missing_growth_duration_type` tells so).

Windows follow the same idea per kind (``method_timing_windows`` in
``farm/services/timing_windows.py``). Project data only: never published,
synced or diffed with the crop library. Details: ``docs/growing-methods.md``.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from django.db.models import IntegerField, OuterRef, Q, Subquery
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Cast

from farm.growth_durations import (
    DIRECT_SOWING,
    GROWTH_DURATION_ALIAS,
    PRE_CULTIVATION,
    needed_growth_duration_type,
)
from farm.models import Crop, CropGrowingMethod, PlantingPlan
from farm.services.crop_inheritance import (
    GeneralCropIndex,
    build_general_crop_index,
    compute_plants_per_m2,
    default_cultivation_type,
    get_general_crop,
    inherits_from_general_crop,
    plan_cultivation_type,
    resolve_crop_field,
    resolve_growth_duration,
)
from farm.services.operational_dates import has_recurring_harvest, recorded_field_start
from farm.services.timing_windows import (
    TimingWindow,
    load_method_timing_window_index,
    replace_method_timing_windows,
    sort_windows,
)

# The crop values a growing method can override in this version. Seed rate,
# sowing depth and yield stay crop values (decision on #2912).
GROWING_METHOD_DURATION_FIELDS: tuple[str, ...] = (
    'growth_duration_days',
    'harvest_duration_days',
    'propagation_duration_days',
)
GROWING_METHOD_SPACING_FIELDS: tuple[str, ...] = ('row_spacing_m', 'distance_within_row_m')
GROWING_METHOD_FIELDS: tuple[str, ...] = (
    *GROWING_METHOD_DURATION_FIELDS, *GROWING_METHOD_SPACING_FIELDS,
)
# Changing one of these on a method changes the stored harvest dates of its plans.
_HARVEST_DATE_FIELDS = frozenset({'growth_duration_days', 'harvest_duration_days'})

# Upper bound on one write, so a single crop save cannot create unbounded rows.
MAX_GROWING_METHODS_PER_CROP = 20

GrowingMethodIndex = dict[int, list[CropGrowingMethod]]
# The window kinds a method of each cultivation type plans with; the crop form
# offers only these. The frontend twin is `growingMethodWindowKinds` in
# `crops/growingMethods.ts`; `tests/fixtures/timing_windows.json` pins both.
METHOD_WINDOW_KINDS: dict[str, tuple[str, ...]] = {
    PRE_CULTIVATION: ('pre_cultivation', 'planting', 'harvest'),
    DIRECT_SOWING: ('direct_sowing', 'harvest'),
}


def growing_method_name_key(name: object) -> str:
    """A method name as compared for uniqueness: trimmed, inner spaces collapsed, case folded."""
    return ' '.join(str(name or '').split()).casefold()


def fit_method_to_cultivation_type(values: dict[str, Any]) -> dict[str, Any]:
    """Drop what the method's cultivation type does not use, in place.

    Windows of kinds the type does not plan with, and the propagation duration
    of a method that is not pre-cultivated, would stay invisible in the crop
    form and come back if the type were switched back; the form drops them on
    a type change, and every API or import write drops them here (#2912).
    """
    cultivation_type = values.get('cultivation_type')
    kinds = METHOD_WINDOW_KINDS.get(cultivation_type, ())
    values['timing_windows'] = [
        window for window in values.get('timing_windows') or []
        if _window_kind(window) in kinds
    ]
    if cultivation_type != PRE_CULTIVATION:
        values['propagation_duration_days'] = None
    return values


def _window_kind(window: Any) -> Any:
    return window.get('kind') if isinstance(window, Mapping) else getattr(window, 'kind', None)


def offering_crop(crop: Crop | None, index: GeneralCropIndex | None = None) -> Crop | None:
    """The crop whose growing methods ``crop`` offers.

    A linked Sorte offers its general Kultur's methods; every other crop its
    own. A linked Sorte without a general Kultur offers its own (none, since
    a write never gives a linked Sorte methods).
    """
    if crop is None:
        return None
    if inherits_from_general_crop(crop):
        return get_general_crop(crop, index) or crop
    return crop


def method_offered_by(
    method: CropGrowingMethod, crop: Crop | None, index: GeneralCropIndex | None = None,
) -> bool:
    """Whether ``crop`` offers ``method`` (its own, or its general Kultur's for a Sorte)."""
    owner = offering_crop(crop, index)
    return owner is not None and method.crop_id == owner.pk


def method_allows_cultivation(method: CropGrowingMethod, cultivation_type: str) -> bool:
    """Whether a plan with ``cultivation_type`` can use ``method``.

    Blank means the crop's default and is always allowed (the method fills
    it in). A transplanting method also covers bought-in young plants.
    """
    if not cultivation_type or cultivation_type == method.cultivation_type:
        return True
    return (
        method.cultivation_type == PRE_CULTIVATION
        and cultivation_type == PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT
    )


def plan_growing_method(
    plan: PlantingPlan, index: GeneralCropIndex | None = None,
) -> CropGrowingMethod | None:
    """The plan's growing method if its crop still offers it, else ``None``.

    Reads ``plan.growing_method``; list querysets select it with the plan.
    """
    if plan.growing_method_id is None or plan.crop is None:
        return None
    method = plan.growing_method
    if method is None or not method_offered_by(method, plan.crop, index):
        return None
    return method


def offered_growing_method(
    crop: Crop | None, method_id: int | None, index: GeneralCropIndex | None = None,
) -> CropGrowingMethod | None:
    """The growing method ``method_id`` if ``crop`` offers it, else ``None``."""
    owner = offering_crop(crop, index)
    if owner is None or method_id is None:
        return None
    return CropGrowingMethod.objects.filter(pk=method_id, crop=owner).first()


def plan_method_value(
    plan: PlantingPlan, field: str, index: GeneralCropIndex | None = None,
) -> Any:
    """The plan's growing method's own value of ``field``, or ``None``."""
    if field not in GROWING_METHOD_FIELDS:
        return None
    method = plan_growing_method(plan, index)
    return getattr(method, field) if method is not None else None


def resolve_plan_crop_field(
    plan: PlantingPlan, field: str, index: GeneralCropIndex | None = None,
) -> Any:
    """A crop value as ``plan`` uses it: its method's value, else the crop's effective one.

    Explicit plan values (its own spacing, explicit harvest dates) are read by
    the callers before they fall back to this.
    """
    value = plan_method_value(plan, field, index)
    if value is not None:
        return value
    if field == GROWTH_DURATION_ALIAS:
        return resolve_growth_duration(plan.crop, plan_cultivation_type(plan, index), index)[0]
    return resolve_crop_field(plan.crop, field, index)


def missing_growth_duration_type(
    plan: PlantingPlan, index: GeneralCropIndex | None = None,
) -> str | None:
    """The cultivation type whose growth duration ``plan`` lacks (#3500), else ``None``.

    Set when the expected harvest start is calculated with a crop duration for the other
    cultivation type. Only informs; the dates stay as calculated. The browser
    decides the same in ``missingGrowthDurationType``; ``growth_duration_types.json`` pins both.
    """
    if plan.crop is None or not plan.cultivation_type:
        return None
    if plan.harvest_date_is_explicit or plan.actual_harvest_start_date:
        return None
    if plan_method_value(plan, 'growth_duration_days', index) is not None:
        return None
    if has_recurring_harvest(plan, index):
        return None
    if not (plan.planting_date or recorded_field_start(plan, index)):
        return None
    if not default_cultivation_type(plan.crop, index):
        return None  # Nobody said which type the crop's duration is meant for.
    days, meant_for = resolve_growth_duration(plan.crop, plan.cultivation_type, index)
    needed = needed_growth_duration_type(plan.cultivation_type)
    return needed if days is not None and meant_for != needed else None


def resolve_plan_plants_per_m2(
    plan: PlantingPlan, index: GeneralCropIndex | None = None,
) -> Decimal | None:
    """Plants per m² from the spacing ``plan`` uses: its method's, else the crop's effective one.

    The plan's own row spacings describe explicit rows, not the area estimate,
    so they are not read here (as before methods existed).
    """
    if plan.crop is None:
        return None
    return compute_plants_per_m2(
        resolve_plan_crop_field(plan, 'row_spacing_m', index),
        resolve_plan_crop_field(plan, 'distance_within_row_m', index),
    )


def load_growing_method_index(
    *, project_id: int | None = None, crop_ids: Iterable[int] | None = None,
) -> GrowingMethodIndex:
    """The growing methods of a project's (or the given) crops, keyed by crop id, in one query."""
    queryset = CropGrowingMethod.objects.order_by('crop_id', 'position', 'id')
    if project_id is not None:
        queryset = queryset.filter(crop__project_id=project_id)
    if crop_ids is not None:
        queryset = queryset.filter(crop_id__in=list(crop_ids))
    index: GrowingMethodIndex = defaultdict(list)
    for method in queryset:
        index[method.crop_id].append(method)
    return dict(index)


def method_snapshot(
    method: CropGrowingMethod, windows: Iterable[TimingWindow],
) -> dict[str, Any]:
    """One method as a crop revision snapshot holds it (SI units, windows as snapshot dicts)."""
    return {
        'id': method.pk,
        'name': method.name,
        'cultivation_type': method.cultivation_type,
        **{name: getattr(method, name) for name in GROWING_METHOD_FIELDS},
        'timing_windows': [window.snapshot_dict() for window in windows],
    }


def load_growing_method_snapshots(crop_ids: Iterable[int]) -> dict[int, list[dict[str, Any]]]:
    """Every listed crop's methods as snapshot dicts, in two queries at most."""
    methods = load_growing_method_index(crop_ids=crop_ids)
    windows = load_method_timing_window_index(
        method.pk for crop_methods in methods.values() for method in crop_methods
    )
    return {
        crop_id: [method_snapshot(method, windows.get(method.pk, [])) for method in crop_methods]
        for crop_id, crop_methods in methods.items()
    }


def growing_method_snapshot(crop: Crop) -> list[dict[str, Any]]:
    """The crop's methods as stored in a history snapshot."""
    if not crop.pk:
        return []
    return load_growing_method_snapshots([crop.pk]).get(crop.pk, [])


# A plan revision that cleared a method automatically names the method under
# this key (underscore keys are bookkeeping, never restored or shown), so the
# plan can get it back once its crop offers it again.
CLEARED_METHOD_KEY = '_cleared_growing_method_id'


@dataclass
class MethodLinkChanges:
    """Plans whose method link changed outside a plan save."""

    # Plan id -> the method it lost.
    cleared: dict[int, int] = field(default_factory=dict)
    relinked: set[int] = field(default_factory=set)

    @property
    def plan_ids(self) -> set[int]:
        return set(self.cleared) | self.relinked

    def snapshot_extras(self) -> dict[int, dict[str, Any]]:
        return {
            plan_id: {CLEARED_METHOD_KEY: method_id}
            for plan_id, method_id in self.cleared.items()
        }


@dataclass
class GrowingMethodWrite:
    """What replacing a crop's methods changed."""

    snapshot: list[dict[str, Any]]
    # Plans whose stored harvest dates may have changed: their method was
    # removed, relinked or its growth or harvest duration changed.
    affected_plan_ids: set[int] = field(default_factory=set)
    # Plans whose method link changed; each needs a revision even when its
    # dates stay the same.
    links: MethodLinkChanges = field(default_factory=MethodLinkChanges)


def _windows(items: Sequence[Any]) -> list[TimingWindow]:
    return sort_windows(
        item if isinstance(item, TimingWindow) else TimingWindow.from_dict(item) for item in items
    )


def replace_crop_growing_methods(
    crop: Crop, methods: Sequence[Mapping[str, Any]],
) -> GrowingMethodWrite:
    """Make ``methods`` the crop's growing methods, in the given order.

    Each item holds ``name``, ``cultivation_type``, the values of
    :data:`GROWING_METHOD_FIELDS` (SI units) and ``timing_windows``. An item
    with the ``id`` of one of the crop's methods updates it in place, so the
    plans that chose it keep it. An ``id`` that is free again (a history
    restore of a removed method) recreates the method under it, so restored
    plans find it; any other item becomes a new method. Plans of a removed
    method lose their method and fall back to the crop's values.
    """
    existing = {method.pk: method for method in CropGrowingMethod.objects.filter(crop=crop)}
    previous_snapshot = load_growing_method_snapshots([crop.pk]).get(crop.pk, [])
    previous_values = {item['id']: item for item in previous_snapshot}
    kept: list[tuple[CropGrowingMethod, list[TimingWindow]]] = []
    changed_method_ids: set[int] = set()
    recreated_ids: set[int] = set()
    for position, item in enumerate(methods):
        method = _method_for_item(crop, item, existing)
        if method._state.adding and method.pk is not None:
            recreated_ids.add(method.pk)
        method.name = item['name']
        method.cultivation_type = item['cultivation_type']
        for name in GROWING_METHOD_FIELDS:
            setattr(method, name, item.get(name))
        method.position = position
        before = previous_values.get(method.pk) if method.pk in existing else None
        method.save()
        if before is not None and any(
            before[name] != getattr(method, name) for name in _HARVEST_DATE_FIELDS
        ):
            changed_method_ids.add(method.pk)
        kept.append((method, _windows(item.get('timing_windows') or [])))

    removed_ids = set(existing) - {method.pk for method, _windows_ in kept}
    affected = set(
        PlantingPlan.objects.filter(growing_method_id__in=removed_ids | changed_method_ids)
        .values_list('pk', flat=True)
    )
    cleared = dict(
        PlantingPlan.objects.filter(growing_method_id__in=removed_ids)
        .values_list('pk', 'growing_method_id')
    )
    if removed_ids:
        PlantingPlan.objects.filter(pk__in=cleared).update(growing_method=None)
        CropGrowingMethod.objects.filter(pk__in=removed_ids).delete()
    for method, windows in kept:
        replace_method_timing_windows(method, windows)
    relinked = (
        relink_cleared_growing_methods(crop.project_id, {crop.pk}, method_ids=recreated_ids)
        if recreated_ids else set()
    )
    return GrowingMethodWrite(
        snapshot=[method_snapshot(method, windows) for method, windows in kept],
        affected_plan_ids=affected | relinked,
        links=MethodLinkChanges(cleared=cleared, relinked=relinked),
    )


def clear_unoffered_growing_methods(
    project_id: int, crop_ids: Iterable[int], index: GeneralCropIndex | None = None,
) -> dict[int, int]:
    """Clear the method of plans whose crop no longer offers it; returns plan id -> method.

    Looks at the plans of ``crop_ids`` and at the plans using a method of
    ``crop_ids`` (a Sorte's plans using its general Kultur's method).
    """
    crop_ids = set(crop_ids)
    if index is None:
        index = build_general_crop_index(project_id)
    plans = (
        PlantingPlan.objects.filter(project_id=project_id, growing_method__isnull=False)
        .filter(Q(crop_id__in=crop_ids) | Q(growing_method__crop_id__in=crop_ids))
        .select_related('crop', 'growing_method')
    )
    cleared = {
        plan.pk: plan.growing_method_id for plan in plans
        if plan.crop is not None and plan_growing_method(plan, index) is None
    }
    if cleared:
        PlantingPlan.objects.filter(pk__in=cleared).update(growing_method=None)
    return cleared


def relink_cleared_growing_methods(
    project_id: int,
    crop_ids: Iterable[int],
    method_ids: Iterable[int] | None = None,
    index: GeneralCropIndex | None = None,
) -> set[int]:
    """Give plans back a method cleared automatically once their crop offers it again.

    Only plans of ``crop_ids`` or of a crop of the same species (the Kultur
    and its Sorten) are looked at, and only one whose latest revision is that
    clearing (it names the method under :data:`CLEARED_METHOD_KEY`): a plan
    changed since keeps what it has. ``method_ids`` limits this to those
    methods. The latest revision is picked in SQL, so the cost does not grow
    with the project's history. Returns the relinked plan ids.
    """
    from farm.models import EntityRevision

    crop_ids = set(crop_ids)
    latest_cleared = (
        EntityRevision.objects.filter(
            project_id=project_id, entity_type='planting_plan', object_id=OuterRef('pk'),
        )
        .order_by('-created_at', '-id')
        .annotate(method_id=Cast(KeyTextTransform(CLEARED_METHOD_KEY, 'snapshot'), IntegerField()))
        .values('method_id')[:1]
    )
    related_species = Crop.all_objects.filter(
        pk__in=crop_ids, crop_species__isnull=False,
    ).values('crop_species_id')
    plans = list(
        PlantingPlan.objects.filter(project_id=project_id, growing_method__isnull=True)
        .filter(
            Q(crop_id__in=crop_ids)
            | Q(crop__general_crop_id__in=crop_ids)
            | Q(crop__crop_species_id__in=related_species)
        )
        .annotate(cleared_method_id=Subquery(latest_cleared))
        .filter(cleared_method_id__isnull=False)
        .select_related('crop')
    )
    if method_ids is not None:
        wanted = set(method_ids)
        plans = [plan for plan in plans if plan.cleared_method_id in wanted]
    if not plans:
        return set()
    methods = CropGrowingMethod.objects.in_bulk({plan.cleared_method_id for plan in plans})
    if index is None:
        index = build_general_crop_index(project_id)
    by_method: dict[int, set[int]] = defaultdict(set)
    for plan in plans:
        method = methods.get(plan.cleared_method_id)
        # The method's cultivation type may have changed while the plan was
        # without it (a method edit records no plan revision).
        if (method is not None and method_offered_by(method, plan.crop, index)
                and method_allows_cultivation(method, plan.cultivation_type)):
            by_method[method.pk].add(plan.pk)
    for method_id, plan_ids in by_method.items():
        PlantingPlan.objects.filter(pk__in=plan_ids).update(growing_method_id=method_id)
    return set().union(*by_method.values())


def record_method_link_changes(changes: MethodLinkChanges) -> None:
    """Recalculate the dates of plans whose method link changed and record a revision each."""
    if not changes.plan_ids:
        return
    by_crop: dict[int, list[PlantingPlan]] = defaultdict(list)
    for plan in PlantingPlan.objects.filter(
        pk__in=changes.plan_ids, crop__isnull=False,
    ).select_related('crop', 'growing_method').order_by('pk'):
        by_crop[plan.crop_id].append(plan)
    extras = changes.snapshot_extras()
    for plans in by_crop.values():
        plans[0].crop._recalculate_plan_dates(
            plans, record_plan_ids=[plan.pk for plan in plans], snapshot_extras=extras,
        )


def reconcile_offered_growing_methods(project_id: int, crop_ids: Iterable[int]) -> None:
    """Keep plans' methods in line with what their crops offer after a crop identity change.

    A plan whose crop no longer offers its method (its general Kultur deleted,
    the Sorte or Kultur moved to another species) loses it; a plan that lost
    a method that way gets it back once its crop offers it again (the Kultur
    restored, the Sorte moved back). Each change is recorded on the plan.
    """
    crop_ids = set(crop_ids)
    index = build_general_crop_index(project_id)
    relinked = relink_cleared_growing_methods(project_id, crop_ids, index=index)
    cleared = clear_unoffered_growing_methods(project_id, crop_ids, index)
    record_method_link_changes(MethodLinkChanges(cleared=cleared, relinked=relinked - set(cleared)))


def _method_for_item(
    crop: Crop, item: Mapping[str, Any], existing: Mapping[int, CropGrowingMethod],
) -> CropGrowingMethod:
    method_id = item.get('id')
    if method_id in existing:
        return existing[method_id]
    if method_id is not None and not CropGrowingMethod.objects.filter(pk=method_id).exists():
        return CropGrowingMethod(pk=method_id, crop=crop)
    return CropGrowingMethod(crop=crop)
