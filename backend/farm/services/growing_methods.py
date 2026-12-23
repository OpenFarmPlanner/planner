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

from farm.models import Crop, CropGrowingMethod, PlantingPlan
from farm.services.crop_inheritance import (
    GeneralCropIndex,
    compute_plants_per_m2,
    get_general_crop,
    inherits_from_general_crop,
    resolve_crop_field,
)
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
PRE_CULTIVATION = 'pre_cultivation'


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
    return resolve_crop_field(plan.crop, field, index)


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


@dataclass
class GrowingMethodWrite:
    """What replacing a crop's methods changed."""

    snapshot: list[dict[str, Any]]
    # Plans whose stored harvest dates may have changed: their method was
    # removed, relinked or its growth or harvest duration changed.
    affected_plan_ids: set[int] = field(default_factory=set)
    # Plans whose method link itself changed (cleared or relinked); each needs
    # a revision even when its dates stay the same.
    relinked_plan_ids: set[int] = field(default_factory=set)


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
    cleared = set(
        PlantingPlan.objects.filter(growing_method_id__in=removed_ids).values_list('pk', flat=True)
    )
    if removed_ids:
        PlantingPlan.objects.filter(pk__in=cleared).update(growing_method=None)
        CropGrowingMethod.objects.filter(pk__in=removed_ids).delete()
    for method, windows in kept:
        replace_method_timing_windows(method, windows)
    relinked = relink_restored_method_plans(crop, recreated_ids)
    return GrowingMethodWrite(
        snapshot=[method_snapshot(method, windows) for method, windows in kept],
        affected_plan_ids=affected | relinked,
        relinked_plan_ids=cleared | relinked,
    )


def relink_restored_method_plans(crop: Crop, method_ids: set[int]) -> set[int]:
    """Give plans back a method that a restore recreated under its old id.

    A plan is relinked only when its latest revision is the one that cleared
    exactly that method (the method went away while the plan kept it) and its
    crop still offers the method. Returns the relinked plan ids.
    """
    from farm.models import EntityRevision

    relinked: set[int] = set()
    for method_id in method_ids:
        candidates = EntityRevision.objects.filter(
            project_id=crop.project_id, entity_type='planting_plan',
            snapshot__growing_method_id=method_id,
        ).values_list('object_id', flat=True)
        plan_ids = {
            plan.pk
            for plan in PlantingPlan.objects.filter(
                project_id=crop.project_id, pk__in=set(candidates), growing_method__isnull=True,
            ).select_related('crop')
            if getattr(offering_crop(plan.crop), 'pk', None) == crop.pk
            and _lost_method_last(plan, method_id)
        }
        PlantingPlan.objects.filter(pk__in=plan_ids).update(growing_method_id=method_id)
        relinked |= plan_ids
    return relinked


def _lost_method_last(plan: PlantingPlan, method_id: int) -> bool:
    from farm.models import EntityRevision

    latest = list(
        EntityRevision.objects.filter(
            project_id=plan.project_id, entity_type='planting_plan', object_id=plan.pk,
        ).order_by('-created_at', '-id').values('snapshot', 'changed_fields')[:2]
    )
    if len(latest) < 2:
        return False
    newest, previous = latest
    return (
        'growing_method_id' in (newest['changed_fields'] or [])
        and (newest['snapshot'] or {}).get('growing_method_id') is None
        and (previous['snapshot'] or {}).get('growing_method_id') == method_id
    )


def _method_for_item(
    crop: Crop, item: Mapping[str, Any], existing: Mapping[int, CropGrowingMethod],
) -> CropGrowingMethod:
    method_id = item.get('id')
    if method_id in existing:
        return existing[method_id]
    if method_id is not None and not CropGrowingMethod.objects.filter(pk=method_id).exists():
        return CropGrowingMethod(pk=method_id, crop=crop)
    return CropGrowingMethod(crop=crop)
