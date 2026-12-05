"""One atomic Graphic action on a mixed or cross-parent planting selection (#2152).

Every member uses the checked operation it already has on its own: crop layout
moves per bed, stem translations or moves per plan, layout unplacement per plan
and one stem removal across plans. They run in one transaction, so a single
rejected member saves nothing, and their batches are linked so that one Graphic
Undo reverses all of them (`farm.history.linked_batches`).
"""

from copy import copy
from typing import Any

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.response import Response

from farm.history.graphic_conflicts import GraphicConflict, GraphicMutationConflict
from farm.history.linked_batches import link_batches
from farm.models import BatchOperation, PlantingPlan
from farm.services.bed_capacity import lock_crop_layout_project
from farm.services.crop_inheritance import lock_crop_project

from .crop_layout_consequences import assess_crop_layout
from .crop_layout_moves import LAYOUT_PARENTS, CropLayoutMoveSerializer, move_crop_layouts
from .crop_layout_writes import commit_crop_layout
from .individual_graphic_writes import (
    GraphicMoveRequestSerializer,
    move_graphic_stem,
    move_response,
)
from .individual_graphic import GraphicSceneSerializer
from .direct_crop_layout import direct_layout_geometry_issue
from .individual_planting import check_placement_version
from .individual_removal import IndividualRemovalRequestSerializer, remove_individual_stems
from .individual_translation import IndividualTranslationSerializer, translate_individual_stems

MAX_GROUP_OPERATIONS = 200


class LayoutRemovalSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField()
    graphic_scene = GraphicSceneSerializer(required=False)


OPERATION_SERIALIZERS: dict[str, type[serializers.Serializer]] = {
    'layout_move': CropLayoutMoveSerializer,
    'layout_removal': LayoutRemovalSerializer,
    'stem_translation': IndividualTranslationSerializer,
    'stem_move': GraphicMoveRequestSerializer,
    'stem_removal': IndividualRemovalRequestSerializer,
}
PLAN_OPERATIONS = {'layout_removal', 'stem_translation', 'stem_move'}
STEM_MOVES = {'stem_translation', 'stem_move'}
MOVES = {'layout_move', *STEM_MOVES}
REMOVALS = {'layout_removal', 'stem_removal'}


class GraphicGroupOperationSerializer(serializers.Serializer):
    type = serializers.ChoiceField(choices=sorted(OPERATION_SERIALIZERS))
    plan = serializers.IntegerField(min_value=1, required=False)
    data = serializers.DictField()

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if (attrs['type'] in PLAN_OPERATIONS) != ('plan' in attrs):
            raise serializers.ValidationError({'plan': 'Name the plan of this operation.'})
        payload = OPERATION_SERIALIZERS[attrs['type']](data=attrs['data'])
        payload.is_valid(raise_exception=True)
        attrs['data'] = payload.validated_data
        return attrs


class GraphicGroupSerializer(serializers.Serializer):
    operations = GraphicGroupOperationSerializer(
        many=True, allow_empty=False, max_length=MAX_GROUP_OPERATIONS,
    )

    def validate_operations(self, operations: list[dict[str, Any]]) -> list[dict[str, Any]]:
        kinds = {operation['type'] for operation in operations}
        if not (kinds <= MOVES or kinds <= REMOVALS):
            raise serializers.ValidationError('Move or remove the selection, not both at once.')
        plans = [operation['plan'] for operation in operations if 'plan' in operation]
        parents = [(key, operation['data'][key]) for operation in operations if operation['type'] == 'layout_move'
                   for key in LAYOUT_PARENTS.keys() & operation['data'].keys()]
        if len(set(plans)) != len(plans) or len(set(parents)) != len(parents) or (
            sum(operation['type'] == 'stem_removal' for operation in operations) > 1
        ):
            raise serializers.ValidationError('Include each selected object only once.')
        return operations


class GraphicGroupConflict(GraphicMutationConflict):
    def __init__(self, code: str, detail: str, *, conflict: GraphicConflict | None = None):
        super().__init__({'code': code, 'detail': detail}, conflict=conflict)


def _remove_layout(view, plan_id: int, data: dict[str, Any]) -> int | None:
    """Unplace one crop layout like Remove placement; the plan keeps its area and rows."""
    lock_crop_layout_project(view.request.active_project.pk)
    view._lock_plan(plan_id)
    plan = get_object_or_404(view.get_queryset(), pk=plan_id)
    expected = data['expected_updated_at']
    if plan.updated_at != expected:
        raise GraphicGroupConflict(
            'layout_preview_stale', 'The plan changed. Reload it and review the selection.',
            conflict=GraphicConflict.from_updated_record('crop_layout', plan, expected),
        )
    scene = data.get('graphic_scene')
    if plan.direct_area and plan.layout and direct_layout_geometry_issue(plan, scene):
        raise GraphicGroupConflict('layout_scene_changed', 'Reload the growing areas before removing this placement.')
    proposal = view._validated_layout_placement(plan, {'layout': None, **data}, layout_input=None)
    if isinstance(proposal, Response):
        raise GraphicGroupConflict('layout_placement_unavailable', 'This plan cannot be placed.')
    serializer, values = proposal
    proposed = copy(plan)
    for name, value in values.items():
        setattr(proposed, name, value)
    if assess_crop_layout(
        plan, proposed, serializer.crop_layout_allocation(plan),
        serializer.crop_layout_allocation(proposed),
    ).conflict:
        raise GraphicGroupConflict(
            'layout_allocation_conflict', 'A recorded quantity exceeds the proposed allocation.',
        )
    return commit_crop_layout(view, plan, proposed, values, allow_redo=True, graphic_scene=scene) if values else None


def _locked_plan(view, plan_id: int) -> PlantingPlan:
    lock_crop_project(view.request.active_project.pk)
    view._lock_plan(plan_id)
    return get_object_or_404(view.get_queryset(), pk=plan_id)


def _run(view, operation: dict[str, Any], season_id: int | None, actor_label: str,
         sources: dict[int, PlantingPlan], excluded_targets: frozenset[int]):
    """Run one member with its own checks; returns its batch and touched plan IDs."""
    request = view.request
    kind, data = operation['type'], operation['data']
    if kind == 'layout_move':
        batch, plans = move_crop_layouts(
            request.active_project, season_id, data, user=request.user, actor_label=actor_label,
        )
        return batch, [plan.pk for plan in plans]
    if kind == 'stem_removal':
        batch = remove_individual_stems(view, data, view.get_queryset())
        return batch, list(batch.context['plans'])
    plan_id = operation['plan']
    if kind == 'layout_removal':
        batch_id = _remove_layout(view, plan_id, data)
        return (BatchOperation.objects.get(pk=batch_id) if batch_id else None), [plan_id]
    plan = sources[plan_id]
    if kind == 'stem_translation':
        batch = translate_individual_stems(
            request.active_project, plan, data, user=request.user, actor_label=actor_label,
        )
        return batch, [plan_id]
    plans, batch = move_graphic_stem(
        view, plan, data, require_receipt=True, excluded_targets=excluded_targets,
    )
    return batch, [plan_id, *(row.pk for row in plans)]


@transaction.atomic
def commit_graphic_group(
    view, operations: list[dict[str, Any]], season_id: int | None, actor_label: str,
) -> tuple[BatchOperation | None, set[int], dict[str, bool]]:
    """Commit every member or none; the receipt is the linked batch of the whole group."""
    stem_moves = {op['plan']: op['data'] for op in operations if op['type'] in STEM_MOVES}
    sources: dict[int, PlantingPlan] = {}
    for plan_id in sorted(stem_moves):
        plan = _locked_plan(view, plan_id)
        check_placement_version(plan, stem_moves[plan_id]['placement_updated_at'])
        sources[plan_id] = plan
    # Another selected source can be moving out of the destination. Keeping it
    # out of merge-target searches also leaves every source version intact.
    excluded_targets = frozenset(sources)
    batches: list[BatchOperation] = []
    touched: set[int] = set()
    reassignment = {'split': False, 'merged': False, 'harvest_shares': False}
    for operation in operations:
        batch, plan_ids = _run(view, operation, season_id, actor_label, sources, excluded_targets)
        touched.update(plan_ids)
        if batch is not None:
            batches.append(batch)
        if operation['type'] == 'stem_move':
            response = move_response(batch)
            touched.update(response['retired_plans'])
            for key, changed in (response['reassignment'] or {}).items():
                reassignment[key] |= changed
    return (link_batches(batches) if batches else None), touched, reassignment
