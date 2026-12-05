"""Atomic removal of saved individual plants or only their positions (#1727)."""

from django.db import IntegrityError, transaction
from django.db.models import QuerySet
from django.utils import timezone
from rest_framework import serializers

from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import (
    _diff_changed_fields,
    _entity_display_name,
    _serialize_instance,
    record_entity_revision,
    revision_batch,
    start_batch_operation,
    unchanged_batch_revision,
)
from farm.models import BatchOperation, EntityRevision, PlantingPlan, Project
from farm.services.crop_inheritance import lock_crop_project
from farm.services.tasks import synchronize_plan_tasks

from .individual_graphic import IndividualGraphicConflict
from .individual_graphic_writes import _request_hash, _update_plan
from .individual_planting import (
    MAX_INDIVIDUAL_POSITIONS,
    PlacementConflict,
    check_placement_version,
    lock_placement_parent,
    positions_fit_parent,
)

MAX_REMOVAL_PLANS = 100
REMOVE_PLANT = 'plant'
REMOVE_POSITION = 'position'
REMOVAL_REDO = '_individual_removal_redo'


class IndividualRemovalPlanSerializer(serializers.Serializer):
    plan = serializers.IntegerField(min_value=1)
    placement_updated_at = serializers.DateTimeField()
    stems = serializers.ListField(
        child=serializers.UUIDField(), allow_empty=False, max_length=MAX_INDIVIDUAL_POSITIONS,
    )


class IndividualRemovalRequestSerializer(serializers.Serializer):
    """One validated removal: either the plants themselves or only their positions."""

    request_id = serializers.UUIDField()
    mode = serializers.ChoiceField(choices=[REMOVE_PLANT, REMOVE_POSITION])
    plans = IndividualRemovalPlanSerializer(
        many=True, allow_empty=False, max_length=MAX_REMOVAL_PLANS,
    )

    def validate_plans(self, plans: list[dict]) -> list[dict]:
        ids = [item['plan'] for item in plans]
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError('Each planting plan may appear only once.')
        for item in plans:
            if len(item['stems']) != len(set(item['stems'])):
                raise serializers.ValidationError('Each stem may appear only once.')
        return plans


def has_recorded_outcomes(plan: PlantingPlan) -> bool:
    """Harvests and losses are actual records: a planned-total correction must not rewrite them."""
    return (
        bool(plan.harvest_occurrence_actuals)
        or plan.harvest_allocations.exists()
        or plan.crop_losses.exists()
    )


def _planned_change(
    plan: PlantingPlan, stems: set[str], mode: str,
) -> tuple[list[dict], int | None]:
    positions = plan.individual_positions or []
    remaining = [stem for stem in positions if str(stem['id']) not in stems]
    removed = len(positions) - len(remaining)
    if not plan.is_individual or removed != len(stems):
        raise PlacementConflict()
    if mode == REMOVE_POSITION:
        # The plant stays planned: the exact total keeps every removed position as pending.
        return remaining, plan.individual_total
    if plan.individual_total - removed < 1:
        raise IndividualGraphicConflict('individual_removal_last_plant')
    if has_recorded_outcomes(plan):
        raise IndividualGraphicConflict('individual_removal_protected')
    return remaining, None if plan.individual_count is None else plan.individual_count - removed


def _completed_removal(
    existing: BatchOperation, project, user, expected_hash: str,
) -> BatchOperation:
    if (
        existing.project_id != project.pk
        or existing.initiated_by_id != user.pk
        or existing.operation_type != BatchOperation.TYPE_INDIVIDUAL_REMOVAL
        or not existing.completed_at
        or existing.context.get('_request_hash') != expected_hash
    ):
        raise IndividualGraphicConflict('individual_request_changed')
    return existing


def remove_individual_stems(view, data: dict, visible: QuerySet[PlantingPlan]) -> BatchOperation:
    """Validate every plan first, then save all of them as one reversible batch, or none."""
    project, user = view.request.active_project, view.request.user
    lock_crop_project(project.pk)
    expected_hash = _request_hash(data)
    previous = BatchOperation.objects.filter(request_id=data['request_id']).first()
    if previous is not None:
        return _completed_removal(previous, project, user, expected_hash)
    ids = sorted(item['plan'] for item in data['plans'])
    locked = {
        plan.pk: plan for plan in PlantingPlan.objects.select_for_update()
        .filter(project=project, pk__in=ids).order_by('pk')
    }
    visible_ids = set(visible.filter(pk__in=ids).values_list('pk', flat=True))
    if len(locked) != len(ids) or visible_ids != set(ids):
        raise PlacementConflict()
    updates = []
    before = {}
    for item in data['plans']:
        plan = locked[item['plan']]
        check_placement_version(plan, item['placement_updated_at'])
        stems = {str(stem) for stem in item['stems']}
        remaining, count = _planned_change(plan, stems, data['mode'])
        updates.append((plan, remaining, count))
        before[str(plan.pk)] = {
            'individual_count': plan.individual_count,
            'removed': [
                (index, stem) for index, stem in enumerate(plan.individual_positions)
                if str(stem['id']) in stems
            ],
        }
    ensure_project_checkpoint(project)
    try:
        with transaction.atomic():
            batch = start_batch_operation(
                project=project,
                operation_type=BatchOperation.TYPE_INDIVIDUAL_REMOVAL,
                request_id=data['request_id'],
                initiated_by_id=user.pk,
            )
    except IntegrityError as exc:
        raise IndividualGraphicConflict('individual_request_changed') from exc
    with revision_batch(batch):
        for plan, remaining, count in updates:
            _update_plan(view, plan, individual_positions=remaining, individual_count=count)
            synchronize_plan_tasks(plan)
    batch.context = {
        'plans': ids,
        'removed_count': sum(len(item['stems']) for item in data['plans']),
        'mode': data['mode'],
        '_request_hash': expected_hash,
        '_before': before,
        '_versions': {str(plan.pk): plan.updated_at.isoformat() for plan, _, _ in updates},
    }
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return batch


def _before_removal(
    plan: PlantingPlan, batch: BatchOperation,
) -> tuple[list[dict], int | None] | None:
    """Require the removal to still be the plan's latest state."""
    after = unchanged_batch_revision(plan, batch)
    if after is None:
        return None
    versions = batch.context.get('_versions')
    key = str(plan.pk)
    if versions is not None:
        if versions.get(key) != plan.updated_at.isoformat():
            return None
        previous = batch.context['_before'].get(key)
        if previous is None:
            return None
        removed = dict(previous['removed'])
        remaining = iter(plan.individual_positions)
        positions = [
            removed[index] if index in removed else next(remaining)
            for index in range(len(plan.individual_positions) + len(removed))
        ]
        return positions, previous['individual_count']

    # Older batches kept only their revisions. Require a removal-only change.
    prior = EntityRevision.objects.filter(
        project_id=plan.project_id, entity_type='planting_plan', object_id=plan.pk, id__lt=after.id,
    ).order_by('-id').first()
    if prior is None or prior.action == EntityRevision.ACTION_DELETED:
        return None
    fields = {'individual_positions', 'individual_count', 'updated_at', 'updated_by_id'}
    if {key: value for key, value in prior.snapshot.items() if key not in fields} != {
        key: value for key, value in after.snapshot.items() if key not in fields
    }:
        return None
    return prior.snapshot['individual_positions'], prior.snapshot['individual_count']


def _write_removal_positions(project, batch, updates):
    with revision_batch(batch):
        for plan, positions, count in updates:
            previous = _serialize_instance(plan)
            plan.individual_positions = positions
            plan.individual_count = count
            plan.save(update_fields=['individual_positions', 'individual_count', 'updated_at'])
            snapshot = _serialize_instance(plan)
            record_entity_revision(
                project=project, entity_type='planting_plan', object_id=plan.pk,
                action=EntityRevision.ACTION_UPDATED, snapshot=snapshot,
                display_name=_entity_display_name(plan),
                changed_fields=_diff_changed_fields(previous, snapshot),
            )
            synchronize_plan_tasks(plan)


@transaction.atomic
def undo_individual_removal(
    project: Project, batch: BatchOperation, *, actor_label: str,
) -> int | None:
    """Restore the selected plants or positions from one committed removal."""
    lock_crop_project(project.pk)
    batch = BatchOperation.objects.select_for_update().get(pk=batch.pk, project=project)
    if batch.reverted_at is not None:
        raise IndividualGraphicConflict('individual_removal_undo_done')
    ids = batch.context.get('plans', [])
    if not ids or batch.completed_at is None:
        raise IndividualGraphicConflict('individual_removal_undo_changed')
    plans = list(
        PlantingPlan.objects.select_for_update().filter(project=project, pk__in=ids).order_by('pk')
    )
    if len(plans) != len(ids):
        raise IndividualGraphicConflict('individual_removal_undo_changed')

    updates = []
    for plan in plans:
        previous = _before_removal(plan, batch)
        if (
            previous is None
            or not plan.is_individual
            or not plan.season_id or plan.season.deleted_at is not None
            or plan.harvest_allocations.filter(updated_at__gt=batch.completed_at).exists()
            or plan.crop_losses.filter(updated_at__gt=batch.completed_at).exists()
        ):
            raise IndividualGraphicConflict('individual_removal_undo_changed')
        positions, count = previous
        parent = lock_placement_parent(plan.placement_parent)
        if not positions_fit_parent(parent, positions):
            raise IndividualGraphicConflict('individual_removal_undo_changed')
        updates.append((plan, positions, count))

    ensure_project_checkpoint(project)
    can_redo = bool(batch.context.get('_before'))
    revert = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_REVERTED, user_name=actor_label,
        context={
            **{name: value for name, value in batch.context.items() if not name.startswith('_')},
            'reverted_operation_type': batch.operation_type,
            'reverted_batch_id': batch.pk,
            **({REMOVAL_REDO: batch.pk} if can_redo else {}),
        },
    )
    _write_removal_positions(project, revert, updates)
    revert.completed_at = batch.reverted_at = timezone.now()
    revert.save(update_fields=['completed_at'])
    batch.save(update_fields=['reverted_at'])
    return revert.pk if can_redo else None


@transaction.atomic
def redo_individual_removal(project: Project, undo: BatchOperation, *, actor_label: str) -> int:
    """Remove the same stems again only while the checked restoration still matches."""
    lock_crop_project(project.pk)
    undo = BatchOperation.objects.select_for_update().get(pk=undo.pk, project=project)
    if undo.reverted_at is not None:
        raise IndividualGraphicConflict('individual_removal_undo_done')
    original = BatchOperation.objects.filter(
        pk=undo.context.get(REMOVAL_REDO), project=project,
        operation_type=BatchOperation.TYPE_INDIVIDUAL_REMOVAL, reverted_at__isnull=False,
    ).first()
    if original is None or not undo.completed_at or not original.context.get('_before'):
        raise IndividualGraphicConflict('individual_removal_undo_changed')
    before = original.context['_before']
    plans = list(PlantingPlan.objects.select_for_update().filter(
        project=project, pk__in=original.context['plans'],
    ).order_by('pk'))
    if len(plans) != len(before):
        raise IndividualGraphicConflict('individual_removal_undo_changed')

    updates = []
    for plan in plans:
        if (unchanged_batch_revision(plan, undo) is None or not plan.season_id
                or plan.season.deleted_at is not None
                or plan.harvest_allocations.filter(updated_at__gt=undo.completed_at).exists()
                or plan.crop_losses.filter(updated_at__gt=undo.completed_at).exists()):
            raise IndividualGraphicConflict('individual_removal_undo_changed')
        stems = {str(stem['id']) for _, stem in before[str(plan.pk)]['removed']}
        positions, count = _planned_change(plan, stems, original.context['mode'])
        updates.append((plan, positions, count))

    ensure_project_checkpoint(project)
    context = {
        name: original.context[name] for name in ('plans', 'removed_count', 'mode', '_before')
    }
    reapplied = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_INDIVIDUAL_REMOVAL,
        user_name=actor_label, context=context,
    )
    _write_removal_positions(project, reapplied, updates)
    reapplied.context['_versions'] = {str(plan.pk): plan.updated_at.isoformat() for plan in plans}
    reapplied.completed_at = undo.reverted_at = timezone.now()
    reapplied.save(update_fields=['context', 'completed_at'])
    undo.save(update_fields=['reverted_at'])
    return reapplied.pk
