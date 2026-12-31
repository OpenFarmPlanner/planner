"""Match free-placement groups to plans whose commitments permit adding plants."""

from hashlib import sha256
from json import dumps

from django.db.models import Exists, OuterRef, Q
from django.utils.timezone import localdate

from farm.models import CropLoss, HarvestAllocation, PlantingPlan, Task
from farm.project_context import resolve_season_id_from_request

from .individual_graphic import IndividualGraphicConflict, plan_parent_key
from .individual_planting import MAX_INDIVIDUAL_POSITIONS, positions_fit_parent

# Compare resolved defaults as well as direct inputs. A plan with a manual date,
# rotation acceptance, notes or a source from another season remains separate.
PLAN_SETTINGS = (
    'estimated_canopy_diameter_m', 'clearing_date', 'harvest_date', 'harvest_end_date',
    'planned_sowing_date', 'planned_propagation_start_date', 'harvest_date_is_explicit',
    'harvest_end_date_is_explicit', 'harvest_window_overrides', 'harvest_occurrence_actuals',
    'quantity', 'area_usage_sqm', 'row_count', 'row_length_m', 'row_spacing_m',
    'in_row_spacing_m', 'row_plant_count', 'row_area_is_explicit', 'layout',
    'parcel_rotation_basis',
    'rotation_conflict_accepted_at', 'rotation_conflict_accepted_by_id',
    'copied_from_plan_id', 'notes', 'growing_method_id',
    *sorted(PlantingPlan.ACTUAL_DATE_FIELDS),
)


def _parent_filter(prepared):
    ids = {'bed': [], 'field': [], 'location': []}
    for (kind, area), _, _ in prepared:
        ids[kind].append(area)
    return (
        Q(individual_bed=True, bed_id__in=ids['bed'])
        | Q(parcel_id__in=ids['field']) | Q(site_id__in=ids['location'])
    )


def append_candidates(request, prepared, *, lock=False):
    """Use one eligibility predicate for the preview and the locked save."""
    first = prepared[0][2].validated_data
    protected_tasks = Task.objects.filter(
        planting_plan_id=OuterRef('pk'), deleted_at__isnull=True,
    ).exclude(
        origin='automatic', status='pending', assigned_to__isnull=True, due_date_overridden=False,
    )
    candidates = PlantingPlan.objects.filter(
        _parent_filter(prepared), project=request.active_project,
        season_id=resolve_season_id_from_request(request),
        season__deleted_at__isnull=True, season__end_date__gte=localdate(),
        crop=first['crop'], planting_date=first['planting_date'],
        cultivation_type=first['cultivation_type'],
    ).order_by('pk')
    if lock:
        ids = list(candidates.select_for_update(of=('self',)).values_list('pk', flat=True))
        # Plan locks protect new references. Lock current commitments as well before
        # reading eligibility so a concurrent edit cannot change their status.
        for model in (Task, HarvestAllocation, CropLoss):
            list(model.objects.select_for_update().filter(
                planting_plan_id__in=ids,
            ).order_by('pk').values_list('pk', flat=True))
        candidates = candidates.filter(pk__in=ids)
    candidates = candidates.filter(
        ~Exists(protected_tasks),
        ~Exists(HarvestAllocation.objects.filter(planting_plan_id=OuterRef('pk'))),
        ~Exists(CropLoss.objects.filter(planting_plan_id=OuterRef('pk'))),
        attachments__isnull=True,
    )
    by_parent = {}
    for plan in candidates:
        by_parent.setdefault(plan_parent_key(plan), []).append(plan)

    matches = {}
    for key, stems, serializer in prepared:
        proposed = PlantingPlan(project=request.active_project, **serializer.validated_data)
        proposed.recalculate_harvest_dates()
        candidates_for_parent = by_parent.get(key, []) if stems else []
        matches[key] = [
            plan for plan in candidates_for_parent
            if len(plan.individual_positions) + len(stems) <= MAX_INDIVIDUAL_POSITIONS
            and plan.individual_total + proposed.individual_total <= 2_147_483_647
            and all(getattr(plan, name) == getattr(proposed, name) for name in PLAN_SETTINGS)
            and positions_fit_parent(proposed.placement_parent, plan.individual_positions)
        ]
    return matches


def _candidate_token(matches):
    versions = [(plan.pk, plan.updated_at.isoformat()) for plan in matches]
    return sha256(dumps(versions).encode()).hexdigest()


def describe_append_candidates(prepared, matches):
    return [
        {
            'parent': {'kind': key[0], 'id': key[1]},
            'match_token': _candidate_token(matches[key]),
            'added': serializer.validated_data.get('individual_count') or len(stems),
            'candidates': [
                {
                    'plan': plan.pk, 'total': plan.individual_total,
                    'positioned': len(plan.individual_positions),
                }
                for plan in matches[key]
            ],
        }
        for key, stems, serializer in prepared
    ]


def verified_append_targets(choices, matches):
    """Reject the entire write if any of the displayed choices changed."""
    chosen = {(choice['parent']['kind'], choice['parent']['id']): choice for choice in choices}
    if set(chosen) != set(matches) or len(chosen) != len(choices):
        raise IndividualGraphicConflict('individual_append_changed')
    targets = {}
    for key, candidates in matches.items():
        choice = chosen[key]
        if choice['match_token'] != _candidate_token(candidates):
            raise IndividualGraphicConflict('individual_append_changed')
        plan_id = choice['plan']
        if plan_id is not None:
            plan = next((candidate for candidate in candidates if candidate.pk == plan_id), None)
            if plan is None:
                raise IndividualGraphicConflict('individual_append_changed')
            targets[key] = plan
    return targets
