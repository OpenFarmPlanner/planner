"""Planning types: how a crop is planned, separate from its botanical life cycle (#2395).

Three layers, each resolved here so the API, imports and planning agree:

- ``PublicCrop.recommended_planning_type``: the crop library's non-binding
  recommendation. A variety entry without one uses its general (species-level)
  entry's; without any, the suggestion is single-cycle.
- ``Crop.planning_type``: the farm's default for new plans of a crop. A Sorte
  without one inherits its general Kultur's (``CROP_INHERITABLE_FIELDS``);
  otherwise the default is single-cycle.
- ``PlantingPlan.planning_type``: the concrete, stored type every operational
  consumer reads. Initialized from the crop default when a plan is created or
  gets another crop; later crop or library changes never rewrite it.

``life_cycle`` stays botanical information. Legacy writes that only send it
are translated once by :func:`legacy_planning_type` (deprecated, see
``docs/data-model.md``).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from farm.models import Crop, PlantingPlan, PublicCrop

SINGLE_CYCLE = Crop.PLANNING_TYPE_SINGLE_CYCLE
PERENNIAL = Crop.PLANNING_TYPE_PERENNIAL
PLANNING_TYPES: tuple[str, ...] = (SINGLE_CYCLE, PERENNIAL)


def legacy_planning_type(life_cycle: Any) -> str:
    """The planning type an old client meant by writing only ``life_cycle``.

    Deprecated compatibility: before #2395 a perennial life cycle planned a
    perennial planting and every other value a single cycle. Blank stays blank
    (a Sorte keeps inheriting). Remove once no client writes ``life_cycle``
    without ``planning_type`` (open tabs of the previous frontend, agent API
    integrations and spreadsheets exported before #2395).
    """
    value = (life_cycle or '').strip() if isinstance(life_cycle, str) else ''
    if value == PERENNIAL:
        return PERENNIAL
    return SINGLE_CYCLE if value else ''


def apply_legacy_planning_type(
    attrs: dict[str, Any], initial_data: Mapping[str, Any] | Any, *, target: str = 'planning_type',
) -> None:
    """Fill ``target`` from a legacy ``life_cycle``-only write, in place.

    The new field always wins when the payload names it, even blank. Only a
    payload that sets ``life_cycle`` and omits ``target`` is translated.
    """
    if not isinstance(initial_data, Mapping) or target in initial_data:
        return
    if 'life_cycle' in attrs:
        attrs[target] = legacy_planning_type(attrs['life_cycle'])


def resolve_crop_planning_type(crop: Crop | None, index: dict[int, Crop] | None = None) -> str:
    """The crop's effective default planning type, never blank."""
    if crop is None:
        return SINGLE_CYCLE
    from farm.services.crop_inheritance import resolve_crop_field

    value = resolve_crop_field(crop, 'planning_type', index)
    return value if value in PLANNING_TYPES else SINGLE_CYCLE


def is_perennial_plan(plan: PlantingPlan | None) -> bool:
    """Whether ``plan`` is a stored perennial planting with a crop."""
    return bool(plan is not None and plan.crop_id and plan.planning_type == PERENNIAL)


def general_public_entry(public_crop: PublicCrop) -> PublicCrop | None:
    """The published species-level entry a variety entry falls back to, if any.

    Same lookup as ``public_crops.find_general_public_crop``.
    """
    if not (public_crop.variety or '').strip() or not public_crop.crop_species_id:
        return None
    return (
        PublicCrop.objects
        .filter(
            crop_species_id=public_crop.crop_species_id, variety_normalized='',
            status=PublicCrop.STATUS_PUBLISHED,
        )
        .exclude(pk=public_crop.pk)
        .order_by('-updated_at', '-id')
        .first()
    )


def resolve_recommended_planning_type(
    public_crop: PublicCrop, general: PublicCrop | None = None, *, look_up_general: bool = True,
) -> str:
    """The entry's effective recommendation: own, else its general entry's, else single-cycle.

    Pass ``general`` when the caller already holds the general entry (or
    ``look_up_general=False`` when it knows there is none) to avoid a query.
    """
    own = public_crop.recommended_planning_type
    if own in PLANNING_TYPES:
        return own
    if general is None and look_up_general:
        general = general_public_entry(public_crop)
    inherited = getattr(general, 'recommended_planning_type', '')
    return inherited if inherited in PLANNING_TYPES else SINGLE_CYCLE


def initial_crop_planning_type(
    public_crop: PublicCrop, *, inherited_default: str | None,
) -> str:
    """The private default a crop imported from ``public_crop`` starts with.

    ``inherited_default`` is the effective default the new crop would inherit
    from its project Kultur (``None`` for a Kultur or a free-text Sorte). The
    library recommendation is stored only where it differs, so a Sorte does not
    duplicate its Kultur's default.
    """
    recommended = resolve_recommended_planning_type(public_crop)
    if inherited_default is not None and inherited_default == recommended:
        return ''
    return recommended


def published_recommendation(crop: Crop, general_entry: PublicCrop | None) -> str:
    """The recommendation a new library entry published from ``crop`` starts with.

    The default the farm chose for the crop (own or its Kultur's). A crop that
    only falls back to single-cycle publishes none, because the fallback is no
    recommendation. A variety also leaves it blank when its general entry
    already recommends the same, so it keeps inheriting.
    """
    from farm.services.crop_inheritance import resolve_crop_field

    chosen = resolve_crop_field(crop, 'planning_type')
    if chosen not in PLANNING_TYPES:
        return ''
    if general_entry is not None and (crop.variety or '').strip() and (
        resolve_recommended_planning_type(general_entry, look_up_general=False) == chosen
    ):
        return ''
    return chosen
