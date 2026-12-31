"""Backfill Crop.general_crop and refresh newly inheriting variety plans (#3387)."""

from __future__ import annotations

import logging
from datetime import date, timedelta

from django.db import migrations
from django.db.models import Max, Q
from django.utils import timezone

logger = logging.getLogger(__name__)

BATCH_SIZE = 500
GENERAL_ROW_Q = Q(variety_normalized__isnull=True) | Q(variety_normalized='')
TRANSPLANTED_TYPES = frozenset({'pre_cultivation', 'purchased_transplant'})
PLAN_UPDATE_FIELDS = [
    'harvest_date',
    'harvest_end_date',
    'operational_start_date',
    'operational_harvest_start_date',
    'operational_harvest_end_date',
    'updated_at',
]


def _hsl_to_rgb(h: float, s: float, lightness: float) -> tuple[int, int, int]:
    h_norm = h / 360.0

    def hue_to_rgb(p: float, q: float, t: float) -> float:
        if t < 0:
            t += 1
        if t > 1:
            t -= 1
        if t < 1 / 6:
            return p + (q - p) * 6 * t
        if t < 1 / 2:
            return q
        if t < 2 / 3:
            return p + (q - p) * (2 / 3 - t) * 6
        return p

    if s == 0:
        r = g = b = lightness
    else:
        q = lightness * (1 + s) if lightness < 0.5 else lightness + s - lightness * s
        p = 2 * lightness - q
        r = hue_to_rgb(p, q, h_norm + 1 / 3)
        g = hue_to_rgb(p, q, h_norm)
        b = hue_to_rgb(p, q, h_norm - 1 / 3)
    return int(r * 255), int(g * 255), int(b * 255)


def _display_color_for_index(index: int) -> str:
    hue = (index * 137.508) % 360
    r, g, b = _hsl_to_rgb(hue, 0.65, 0.55)
    return f'#{r:02x}{g:02x}{b:02x}'


def _shifted(day: date | None, shift: timedelta) -> date | None:
    if day is None:
        return None
    try:
        return day + shift
    except OverflowError:
        return None


def _plan_cultivation_type(plan, variety, general) -> str:
    cultivation = (
        plan.cultivation_type
        or variety.cultivation_type
        or (general.cultivation_type if general is not None else '')
    )
    if not cultivation:
        types = (
            variety.cultivation_types
            or (general.cultivation_types if general is not None else None)
            or []
        )
        if 'pre_cultivation' in types:
            cultivation = 'pre_cultivation'
        elif 'direct_sowing' in types:
            cultivation = 'direct_sowing'
    return cultivation or ''


def _compute_plan_dates(plan, variety, general, method) -> tuple[
    date | None, date | None, date | None, date | None, date | None,
]:
    offered_method = (
        method
        if method is not None and general is not None and method.crop_id == general.pk
        else None
    )
    eff_growth = (
        offered_method.growth_duration_days
        if offered_method is not None and offered_method.growth_duration_days is not None
        else (
            variety.growth_duration_days
            if variety.growth_duration_days is not None
            else (general.growth_duration_days if general is not None else None)
        )
    )
    eff_harvest = (
        offered_method.harvest_duration_days
        if offered_method is not None and offered_method.harvest_duration_days is not None
        else (
            variety.harvest_duration_days
            if variety.harvest_duration_days is not None
            else (general.harvest_duration_days if general is not None else None)
        )
    )

    def harvest_end_from(start_day: date | None) -> date | None:
        if start_day is None or eff_harvest is None:
            return None
        try:
            return start_day + timedelta(days=eff_harvest)
        except OverflowError:
            return None

    def harvest_dates_from(start_day: date | None) -> tuple[date | None, date | None]:
        if start_day is None or eff_growth is None:
            return None, None
        try:
            h_start = start_day + timedelta(days=eff_growth)
        except OverflowError:
            return None, None
        return h_start, harvest_end_from(h_start)

    is_perennial = plan.planning_type == 'perennial'
    calc_start, calc_end = harvest_dates_from(plan.planting_date)
    new_harvest = plan.harvest_date if plan.harvest_date_is_explicit else calc_start
    if plan.harvest_date_is_explicit and not is_perennial:
        calc_end = harvest_end_from(new_harvest)
    new_harvest_end = plan.harvest_end_date if plan.harvest_end_date_is_explicit else calc_end

    has_actual = bool(
        plan.actual_sowing_date
        or plan.actual_transplanting_date
        or plan.actual_harvest_start_date
        or plan.recorded_harvest_end_date
    )
    planned = plan.planting_date
    if not has_actual:
        if planned is None:
            return new_harvest, new_harvest_end, None, None, None
        return new_harvest, new_harvest_end, planned, new_harvest, new_harvest_end

    rec_start: date | None = None
    if plan.actual_sowing_date or plan.actual_transplanting_date:
        cultivation = _plan_cultivation_type(plan, variety, general)
        if cultivation == 'direct_sowing':
            rec_start = plan.actual_sowing_date
        elif cultivation in TRANSPLANTED_TYPES:
            rec_start = plan.actual_transplanting_date
        else:
            rec_start = plan.actual_sowing_date or plan.actual_transplanting_date

    op_start = rec_start or planned
    if op_start is None:
        return new_harvest, new_harvest_end, None, None, None

    if op_start == planned:
        op_h_start, op_h_end = new_harvest, new_harvest_end
    elif planned is not None:
        shift = op_start - planned
        op_h_start = _shifted(new_harvest, shift)
        op_h_end = _shifted(new_harvest_end, shift)
    else:
        est_start, est_end = harvest_dates_from(op_start)
        op_h_start = new_harvest if plan.harvest_date_is_explicit else est_start
        if plan.harvest_end_date_is_explicit:
            op_h_end = new_harvest_end
        elif plan.harvest_date_is_explicit and not is_perennial:
            op_h_end = harvest_end_from(op_h_start)
        else:
            op_h_end = est_end

    annual_window = (
        (variety.annual_harvest_window or '').strip()
        or ((general.annual_harvest_window or '').strip() if general is not None else '')
    )
    has_recurring = is_perennial and bool(annual_window)
    if (plan.actual_harvest_start_date or plan.recorded_harvest_end_date) and not has_recurring:
        recorded_start = plan.actual_harvest_start_date
        recorded_end = plan.recorded_harvest_end_date
        if recorded_start:
            if recorded_end is None and op_h_start and op_h_end:
                op_h_end = _shifted(op_h_end, recorded_start - op_h_start)
            op_h_start = recorded_start
        if recorded_end:
            op_h_end = recorded_end
            if not recorded_start and op_h_start and op_h_start > recorded_end:
                op_h_start = max(op_start, recorded_end)

    if op_h_end is not None and op_h_start is not None and op_h_end < op_h_start:
        op_h_end = op_h_start
    return new_harvest, new_harvest_end, op_start, op_h_start, op_h_end


def _refresh_plans_for_varieties(
    varieties_by_id: dict[int, object],
    generals_by_id: dict[int, object],
    *,
    plan_model,
    method_model,
) -> int:
    if not varieties_by_id:
        return 0
    plans = list(
        plan_model.objects.filter(crop_id__in=varieties_by_id.keys()).order_by('id'),
    )
    if not plans:
        return 0
    method_ids = {plan.growing_method_id for plan in plans if plan.growing_method_id is not None}
    methods_by_id = (
        method_model.objects.in_bulk(method_ids) if method_ids else {}
    )
    now = timezone.now()
    changed_plans = []
    for plan in plans:
        variety = varieties_by_id[plan.crop_id]
        general = generals_by_id.get(variety.general_crop_id)
        if general is None:
            continue
        method = methods_by_id.get(plan.growing_method_id)
        new_h, new_h_end, new_op_start, new_op_h, new_op_h_end = _compute_plan_dates(
            plan, variety, general, method,
        )
        if (
            plan.harvest_date != new_h
            or plan.harvest_end_date != new_h_end
            or plan.operational_start_date != new_op_start
            or plan.operational_harvest_start_date != new_op_h
            or plan.operational_harvest_end_date != new_op_h_end
        ):
            plan.harvest_date = new_h
            plan.harvest_end_date = new_h_end
            plan.operational_start_date = new_op_start
            plan.operational_harvest_start_date = new_op_h
            plan.operational_harvest_end_date = new_op_h_end
            plan.updated_at = now
            changed_plans.append(plan)

    if changed_plans:
        plan_model.objects.bulk_update(
            changed_plans, PLAN_UPDATE_FIELDS, batch_size=BATCH_SIZE,
        )
    return len(changed_plans)


def _match_general(
    variety,
    by_species: dict[int, object],
    by_name: dict[str, object],
) -> tuple[object | None, bool, bool]:
    """Return ``(general, matched_by_species, name_collision_with_other_species)``."""
    species_id = variety.crop_species_id
    if species_id is not None and species_id in by_species:
        return by_species[species_id], True, False
    name_norm = variety.name_normalized or ''
    if name_norm and name_norm in by_name:
        candidate = by_name[name_norm]
        if (
            species_id is not None
            and candidate.crop_species_id is not None
            and candidate.crop_species_id != species_id
        ):
            return None, False, True
        return candidate, False, False
    return None, False, False


def backfill_crop_general_crop(apps, schema_editor) -> None:
    crop_model = apps.get_model('farm', 'Crop')
    plan_model = apps.get_model('farm', 'PlantingPlan')
    method_model = apps.get_model('farm', 'CropGrowingMethod')

    project_ids = list(
        crop_model.objects.exclude(GENERAL_ROW_Q)
        .values_list('project_id', flat=True)
        .distinct()
        .order_by('project_id')
    )
    if not project_ids:
        return

    color_index = crop_model.objects.aggregate(max_id=Max('id'))['max_id'] or 0
    linked_count = 0
    created_count = 0
    collision_count = 0
    refreshed_plan_count = 0

    for project_id in project_ids:
        project_crops = list(
            crop_model.objects.filter(project_id=project_id).order_by('id'),
        )
        active_by_species: dict[int, object] = {}
        active_by_name: dict[str, object] = {}
        active_generals_by_id: dict[int, object] = {}
        deleted_by_ts_species: dict[tuple[object, int], object] = {}
        deleted_by_ts_name: dict[tuple[object, str], object] = {}
        active_varieties = []
        deleted_varieties = []

        for crop in project_crops:
            is_general = not crop.variety_normalized
            if crop.deleted_at is None:
                if is_general:
                    active_generals_by_id[crop.pk] = crop
                    if (
                        crop.crop_species_id is not None
                        and crop.crop_species_id not in active_by_species
                    ):
                        active_by_species[crop.crop_species_id] = crop
                    if crop.name_normalized and crop.name_normalized not in active_by_name:
                        active_by_name[crop.name_normalized] = crop
                else:
                    active_varieties.append(crop)
            else:
                if is_general:
                    if crop.crop_species_id is not None:
                        deleted_by_ts_species.setdefault(
                            (crop.deleted_at, crop.crop_species_id), crop,
                        )
                    if crop.name_normalized:
                        deleted_by_ts_name.setdefault(
                            (crop.deleted_at, crop.name_normalized), crop,
                        )
                else:
                    deleted_varieties.append(crop)

        initial_species_ids = set(active_by_species.keys())
        varieties_to_update = []
        newly_inheriting: dict[int, object] = {}

        for variety in active_varieties:
            if variety.general_crop_id is not None:
                continue
            general, matched_by_species, collision = _match_general(
                variety, active_by_species, active_by_name,
            )
            if collision:
                collision_count += 1
                continue
            created_here = False
            if general is None:
                color_index += 1
                general = crop_model.objects.create(
                    project_id=project_id,
                    name=variety.name,
                    name_normalized=variety.name_normalized,
                    variety='',
                    variety_normalized=None,
                    crop_species_id=variety.crop_species_id,
                    cultivation_type='pre_cultivation',
                    cultivation_types=['pre_cultivation'],
                    display_color=_display_color_for_index(color_index),
                )
                created_count += 1
                created_here = True
                active_generals_by_id[general.pk] = general
                if (
                    general.crop_species_id is not None
                    and general.crop_species_id not in active_by_species
                ):
                    active_by_species[general.crop_species_id] = general
                if general.name_normalized and general.name_normalized not in active_by_name:
                    active_by_name[general.name_normalized] = general

            variety.general_crop_id = general.pk
            varieties_to_update.append(variety)
            linked_count += 1

            inherited_before = (
                matched_by_species
                and variety.crop_species_id in initial_species_ids
            )
            if not inherited_before and not created_here:
                newly_inheriting[variety.pk] = variety

        # Link soft-deleted varieties when a matching general crop exists (never create new rows).
        for variety in deleted_varieties:
            if variety.general_crop_id is not None:
                continue
            general, _by_sp, collision = _match_general(
                variety, active_by_species, active_by_name,
            )
            if general is None and not collision:
                if variety.crop_species_id is not None:
                    general = deleted_by_ts_species.get(
                        (variety.deleted_at, variety.crop_species_id),
                    )
                if general is None and variety.name_normalized:
                    candidate = deleted_by_ts_name.get(
                        (variety.deleted_at, variety.name_normalized),
                    )
                    if candidate is not None and not (
                        variety.crop_species_id is not None
                        and candidate.crop_species_id is not None
                        and candidate.crop_species_id != variety.crop_species_id
                    ):
                        general = candidate
            if general is not None:
                variety.general_crop_id = general.pk
                varieties_to_update.append(variety)

        if varieties_to_update:
            crop_model.objects.bulk_update(
                varieties_to_update, ['general_crop'], batch_size=BATCH_SIZE,
            )

        refreshed_plan_count += _refresh_plans_for_varieties(
            newly_inheriting,
            active_generals_by_id,
            plan_model=plan_model,
            method_model=method_model,
        )

    if collision_count:
        logger.warning(
            'Crop.general_crop backfill skipped %d variety(ies) whose name collides '
            'with a general crop of another crop species.',
            collision_count,
        )
    logger.info(
        'Backfilled Crop.general_crop: %d linked, %d general crops created, '
        '%d skipped due to name collision with another species, %d plans refreshed.',
        linked_count,
        created_count,
        collision_count,
        refreshed_plan_count,
    )


def reverse_backfill_crop_general_crop(apps, schema_editor) -> None:
    crop_model = apps.get_model('farm', 'Crop')
    crop_model.objects.filter(general_crop__isnull=False).update(general_crop=None)


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0235_crop_general_crop'),
    ]

    operations = [
        migrations.RunPython(
            backfill_crop_general_crop,
            reverse_code=reverse_backfill_crop_general_crop,
        ),
    ]
