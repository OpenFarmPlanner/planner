"""Atomic plan updates for stems assigned by their position in Graphic."""

from hashlib import sha256
from json import dumps
from typing import Any
from uuid import uuid4

from django.core.serializers.json import DjangoJSONEncoder
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import serializers

from farm.common.serializer_fields import MeasurementField
from farm.history import _current_actor_label, _serialize_instance
from farm.history.project_restore import (
    capture_project_state,
    ensure_project_checkpoint,
    record_project_checkpoint,
)
from farm.history.records import revision_batch, start_batch_operation
from farm.measurements import LENGTH_PLACES
from farm.models import BatchOperation, EntityRevision, PlantingPlan
from farm.services.crop_inheritance import lock_crop_project

from .individual_append import (
    append_candidates,
    describe_append_candidates,
    verified_append_targets,
)
from .individual_graphic import (
    METRIC_COORDINATE_PLACES,
    GraphicParentSerializer,
    GraphicPointSerializer,
    GraphicSceneSerializer,
    IndividualGraphicConflict,
    coordinate_places_field,
    lock_graphic_scene,
    plan_parent_key,
)
from .individual_moves import MoveResult, reassign_plants
from .individual_planting import (
    MAX_INDIVIDUAL_POSITIONS,
    IndividualPlantPositionSerializer,
    PlacementConflict,
    _normalize_positions,
    check_placement_version,
)
from .individual_translation import translate_individual_stems


class GraphicPlacementPointSerializer(GraphicPointSerializer):
    id = serializers.UUIDField(required=False)


class GraphicAppendDecisionSerializer(serializers.Serializer):
    parent = GraphicParentSerializer()
    plan = serializers.IntegerField(min_value=1, allow_null=True)
    match_token = serializers.RegexField(r'^[0-9a-f]{64}$')


class MoveResolutionSerializer(serializers.Serializer):
    """Deprecated (#2126): accepted and ignored for tabs opened before moves stopped asking.

    Remove once no client sends `resolution`, i.e. one release after #2126 is deployed.
    """

    token = serializers.CharField(max_length=180)
    records = serializers.ListField(child=serializers.CharField(max_length=100))


def consolidate_field() -> serializers.BooleanField:
    """Deprecated shim (#2126): a request without `consolidate` never retires its source plan.

    Tabs opened before #2126 only add or update the plans a move returns, so a plan
    retired into a matching plan would stay visible there. Remove the field and treat
    its absence as true one release after #2126 is deployed.
    """
    return serializers.BooleanField(required=False)


class GraphicPlacementRequestSerializer(serializers.Serializer):
    resolution = MoveResolutionSerializer(required=False)
    consolidate = consolidate_field()
    request_id = serializers.UUIDField()
    coordinate_places = coordinate_places_field()
    scene = GraphicSceneSerializer()
    points = GraphicPlacementPointSerializer(
        many=True, allow_empty=False, max_length=MAX_INDIVIDUAL_POSITIONS
    )
    plan = serializers.IntegerField(min_value=1, required=False)
    placement_updated_at = serializers.DateTimeField(required=False)
    individual_count = serializers.IntegerField(
        min_value=1, max_value=2_147_483_647, allow_null=True, required=False,
    )
    pending_parent = GraphicParentSerializer(required=False)
    existing_positions = IndividualPlantPositionSerializer(
        many=True, required=False, max_length=MAX_INDIVIDUAL_POSITIONS
    )
    crop = serializers.IntegerField(min_value=1, required=False)
    planting_date = serializers.DateField(required=False)
    cultivation_type = serializers.ChoiceField(
        choices=PlantingPlan.CULTIVATION_TYPE_CHOICES, required=False
    )
    estimated_canopy_diameter_m = MeasurementField(
        max_digits=11,
        decimal_places=LENGTH_PLACES,
        metric_places=2,
        allow_null=True,
        required=False,
    )

    append_choices = GraphicAppendDecisionSerializer(
        many=True, required=False, allow_empty=False, max_length=MAX_INDIVIDUAL_POSITIONS,
    )

    def validate(self, attrs):
        crop_inputs = {'crop', 'planting_date', 'cultivation_type'}
        if 'plan' in attrs:
            unexpected = (crop_inputs | {'pending_parent', 'append_choices'}) & attrs.keys()
            if 'placement_updated_at' not in attrs or unexpected:
                raise serializers.ValidationError(
                    'Supply the current plan version when filling its positions.'
                )
        else:
            if not crop_inputs <= attrs.keys() or 'existing_positions' in attrs:
                raise serializers.ValidationError(
                    'Choose a crop, planting date and cultivation type.'
                )
            if any('id' in point for point in attrs['points']):
                raise serializers.ValidationError({
                    'points': 'New positions cannot specify a plant ID.',
                })
            if ('pending_parent' in attrs) != (attrs.get('individual_count') is not None):
                raise serializers.ValidationError(
                    'Choose which parent keeps the unpositioned plants.'
                )
        canopy = attrs.get('estimated_canopy_diameter_m')
        if canopy is not None and canopy <= 0:
            raise serializers.ValidationError(
                {'estimated_canopy_diameter_m': 'Enter a positive canopy diameter.'}
            )
        return attrs


class GraphicMoveRequestSerializer(serializers.Serializer):
    scene = GraphicSceneSerializer()
    coordinate_places = coordinate_places_field()
    point = GraphicPointSerializer(required=False)
    stem = serializers.UUIDField(required=False)
    points = GraphicPlacementPointSerializer(many=True, required=False, allow_empty=False,
                                           max_length=MAX_INDIVIDUAL_POSITIONS)
    placement_updated_at = serializers.DateTimeField()
    resolution = MoveResolutionSerializer(required=False)
    consolidate = consolidate_field()

    def validate(self, attrs):
        if 'points' in attrs:
            if 'point' in attrs or 'stem' in attrs or any('id' not in p for p in attrs['points']):
                raise serializers.ValidationError('Include one ID for each selected plant.')
        elif 'point' in attrs and 'stem' in attrs:
            attrs['points'] = [{**attrs.pop('point'), 'id': attrs.pop('stem')}]
        else:
            raise serializers.ValidationError('Select the plants and their target positions.')
        return attrs


def _group_points(scene, points, data):
    groups = {}
    places = data.get('coordinate_places', METRIC_COORDINATE_PLACES)
    for point in points:
        area, stem = scene.resolve(point, places)
        if 'id' in point:
            stem['id'] = str(point['id'])
        key = area.parent['kind'], area.entity.pk
        groups.setdefault(key, []).append(stem)
    return groups


def _parent_options(key):
    kind, pk = key
    mode = {
        'bed': PlantingPlan.PLACEMENT_BED,
        'field': PlantingPlan.PLACEMENT_PARCEL,
        'location': PlantingPlan.PLACEMENT_SITE,
    }[kind]
    return {
        'placement_mode': mode,
        'bed': pk if kind == 'bed' else None,
        'parcel': pk if kind == 'field' else None,
        'site': pk if kind == 'location' else None,
    }


def _update_plan(view, plan, **values):
    before = _serialize_instance(plan)
    for name, value in values.items():
        setattr(plan, name, value)
    plan.updated_by = view.request.user
    plan.save(update_fields=[*values, 'updated_by', 'updated_at'])
    view.record_revision(plan, EntityRevision.ACTION_UPDATED, previous_snapshot=before)
    return plan


def _prepare_new_plans(view, data, groups):
    metadata = {
        field: data[field]
        for field in (
            'crop',
            'planting_date',
            'cultivation_type',
            'estimated_canopy_diameter_m',
        )
        if field in data
    }
    pending = 0
    parent = None
    exact = data.get('individual_count')
    if exact is not None:
        pending = exact - sum(map(len, groups.values()))
        if pending < 0:
            raise IndividualGraphicConflict('individual_count_exhausted')
        parent = data['pending_parent']['kind'], data['pending_parent']['id']
        if pending:
            groups.setdefault(parent, [])
    prepared = []
    for key, stems in groups.items():
        count = len(stems) + (pending if key == parent else 0)
        serializer = view.get_serializer(
            data={
                **metadata, **_parent_options(key), 'individual_positions': stems,
                'individual_count': count if exact is not None else None,
            }
        )
        serializer.is_valid(raise_exception=True)
        prepared.append((key, stems, serializer))
    return prepared


def _new_plans(view, prepared, targets):
    plans = []
    for key, stems, serializer in prepared:
        target = targets.get(key)
        if target is None:
            view.perform_create(serializer)
            plans.append(serializer.instance)
            continue
        new_total = serializer.validated_data.get('individual_count')
        count = (
            target.individual_total + (new_total or len(stems))
            if target.individual_count is not None or new_total is not None
            else None
        )
        plans.append(_update_plan(
            view, target, individual_count=count,
            individual_positions=[*target.individual_positions, *_with_ids(stems)],
        ))
    return plans


def _fill_plan(view, source, groups, data, scene, *, excluded_targets=frozenset()) -> MoveResult:
    moved_ids = [stem['id'] for stems in groups.values() for stem in stems if 'id' in stem]
    previous_ids = {stem['id'] for stem in source.individual_positions}
    if len(moved_ids) != len(set(moved_ids)) or not previous_ids.issuperset(moved_ids):
        raise PlacementConflict()
    old_positions = [stem for stem in source.individual_positions if stem['id'] not in moved_ids]
    if 'existing_positions' in data:
        old_positions = _normalize_positions(
            data['existing_positions'], old_positions, source.placement_parent
        )
    within_parent = groups.pop(plan_parent_key(source), [])
    cross_parent_count = sum(len(stems) for stems in groups.values())
    added = len(within_parent) + cross_parent_count
    exact_count = data.get('individual_count', source.individual_count)
    canopy = data.get('estimated_canopy_diameter_m', source.estimated_canopy_diameter_m)
    if exact_count is not None and exact_count < len(old_positions) + added:
        raise IndividualGraphicConflict('individual_count_exhausted')
    if len(old_positions) + len(within_parent) > MAX_INDIVIDUAL_POSITIONS:
        raise IndividualGraphicConflict('individual_position_limit')
    kept = [*old_positions, *_with_ids(within_parent)]
    if not groups:
        return MoveResult(plans=[_update_plan(
            view, source, individual_positions=kept, estimated_canopy_diameter_m=canopy,
            individual_count=exact_count,
        )])
    remaining = exact_count - cross_parent_count if exact_count is not None else len(kept)
    existing = {stem['id'] for stem in old_positions} | set(moved_ids)
    unchanged_population = (
        source.individual_total == remaining + cross_parent_count and previous_ids <= existing
    )
    return reassign_plants(
        view, source, scene, kept=kept, remaining=remaining,
        groups={key: _with_ids(stems) for key, stems in groups.items()},
        explicit=exact_count is not None, canopy=canopy,
        population_changed=not unchanged_population,
        consolidate=data.get('consolidate', False), excluded_targets=excluded_targets,
    )


def _with_ids(stems):
    return [stem if 'id' in stem else {**stem, 'id': str(uuid4())} for stem in stems]


def _request_hash(data):
    return sha256(dumps(data, cls=DjangoJSONEncoder, sort_keys=True).encode()).hexdigest()


def _completed_plans(existing, project, user, expected_hash):
    if (
        existing.project_id != project.pk
        or existing.initiated_by_id != user.pk
        or existing.operation_type != BatchOperation.TYPE_INDIVIDUAL_PLACEMENT
        or not existing.completed_at
        or (existing.reverted_at is not None and (
            '_placement_undo' in existing.context or '_move_state' in existing.context
        ))
        or existing.context.get('_request_hash') != expected_hash
    ):
        raise IndividualGraphicConflict('individual_request_changed')
    return list(PlantingPlan.objects.filter(project=project, pk__in=existing.context['plans']))


def _validated_groups(scene, data):
    pending = data.get('pending_parent')
    if pending and not any(
        area.parent == pending for area in (
            scene.site, *scene.parcels.values(),
            *(bed for beds in scene.beds_by_field.values() for bed in beds),
        )
    ):
        raise IndividualGraphicConflict('individual_geometry_changed')
    return _group_points(scene, data['points'], data)


def preview_graphic_placement(view, data):
    if 'plan' in data or 'append_choices' in data:
        raise serializers.ValidationError('Preview a new free placement before choosing any plans.')
    project = view.request.active_project
    lock_crop_project(project.pk)
    scene = lock_graphic_scene(project, data['scene'])
    prepared = _prepare_new_plans(view, data, _validated_groups(scene, data))
    return describe_append_candidates(prepared, append_candidates(view.request, prepared))


def _record_move(batch, result: MoveResult, scene) -> None:
    """Store the checked Undo receipt and the public summary of a cross-parent move."""
    batch.context.update({
        **result.public_context,
        '_move_summary': {'retired_plans': result.retired, 'reassignment': result.summary},
        '_move_state': {'scene': scene, **result.state},
    })


def move_response(batch) -> dict:
    """Response fields shared by both Graphic write endpoints, including idempotent replays."""
    context = batch.context if batch is not None else {}
    summary = context.get('_move_summary', {})
    return {
        'undo_batch_id': batch.pk if batch is not None and (
            '_placement_undo' in context or '_move_state' in context
        ) else None,
        'retired_plans': summary.get('retired_plans', []),
        'reassignment': summary.get('reassignment'),
    }


def save_graphic_placement(view, data, source):
    project, user = view.request.active_project, view.request.user
    lock_crop_project(project.pk)
    expected_hash = _request_hash(data)
    previous = BatchOperation.objects.filter(request_id=data['request_id']).first()
    if previous is not None:
        return _completed_plans(previous, project, user, expected_hash), previous
    scene = lock_graphic_scene(project, data['scene'])
    if source is not None:
        _check_source(source, scene, data['placement_updated_at'])
    groups = _validated_groups(scene, data)
    prepared = _prepare_new_plans(view, data, groups) if source is None else None
    targets = {}
    if prepared and 'append_choices' in data:
        matches = append_candidates(view.request, prepared, lock=True)
        targets = verified_append_targets(data['append_choices'], matches)
    appended_before = {
        str(plan.pk): [len(plan.individual_positions), plan.individual_count]
        for plan in targets.values()
    }
    saved_positions = None if source is None else (
        [dict(stem) for stem in source.individual_positions], source.individual_count
    )
    ensure_project_checkpoint(project)
    try:
        with transaction.atomic():
            batch = start_batch_operation(
                project=project,
                operation_type=BatchOperation.TYPE_INDIVIDUAL_PLACEMENT,
                request_id=data['request_id'],
                initiated_by_id=user.pk,
            )
    except IntegrityError as exc:
        raise IndividualGraphicConflict('individual_request_changed') from exc
    with revision_batch(batch):
        result = (
            MoveResult(plans=_new_plans(view, prepared, targets))
            if prepared is not None
            else _fill_plan(view, source, groups, data, scene)
        )
        _checkpoint_retirement(view, batch, result)
    plans = result.plans
    batch.context = {'plans': [plan.pk for plan in plans], '_request_hash': expected_hash}
    if prepared is not None:
        batch.context['_placement_undo'] = {
            'appended': appended_before,
            'versions': {str(plan.pk): plan.updated_at.isoformat() for plan in plans},
        }
    elif result.state is not None:
        _record_move(batch, result, data['scene'])
    elif saved_positions is not None and _only_appended(data, plans, saved_positions[0]):
        # A plant added to a saved plan is taken back on its own, like a new placement (#2716).
        plan, = plans
        batch.context['_placement_undo'] = {
            'appended': {str(plan.pk): [len(saved_positions[0]), saved_positions[1]]},
            'versions': {str(plan.pk): plan.updated_at.isoformat()},
        }
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return plans, batch


def _only_appended(
    data: dict[str, Any], plans: list[PlantingPlan], previous_positions: list[dict[str, Any]],
) -> bool:
    """Whether the write only appended new plants to the plan, leaving every saved one as it was."""
    new_points = not any('id' in point for point in data['points'])
    if len(plans) != 1 or 'existing_positions' in data or not new_points:
        return False
    positions = plans[0].individual_positions
    return (
        len(positions) == len(previous_positions) + len(data['points'])
        and positions[:len(previous_positions)] == previous_positions
    )


def _checkpoint_retirement(view, batch, result: MoveResult) -> None:
    if result.retired:
        # Hard-deleted generated tasks: record the resulting complete project version too.
        project = view.request.active_project
        record_project_checkpoint(
            project, capture_project_state(project),
            user_name=_current_actor_label(view.request), batch_operation=batch,
        )


def _check_source(plan, scene, expected):
    if not plan.is_individual or plan.growing_area_location != scene.site.entity:
        raise PlacementConflict()
    check_placement_version(plan, expected)


def move_graphic_stem(view, plan, data, *, require_receipt=False, excluded_targets=frozenset()):
    project = view.request.active_project
    scene = lock_graphic_scene(project, data['scene'])
    _check_source(plan, scene, data['placement_updated_at'])
    positions = {item['id']: item for item in plan.individual_positions}
    points = data['points']
    ids = {str(point['id']) for point in points}
    if not ids <= positions.keys() or len(ids) != len(points):
        raise PlacementConflict()
    groups = _group_points(scene, points, data)
    source_key = plan_parent_key(plan)
    if set(groups) == {source_key}:
        if len(points) > 1:
            raise serializers.ValidationError('Use graphic-translation for a same-area group move.')
        if require_receipt:
            target, = groups[source_key]
            old = positions[target['id']]
            dx, dy = target['x_m'] - old['x_m'], target['y_m'] - old['y_m']
            if scene.area(source_key).across:
                dx, dy = -dy, dx
            batch = translate_individual_stems(
                project, plan, {**data, 'stems': [target['id']], 'dx_m': dx, 'dy_m': dy},
                user=view.request.user, actor_label=_current_actor_label(view.request),
            )
            return [plan], batch
        changed = {item['id']: item for item in groups[source_key]}
        return [_update_plan(view, plan, individual_positions=[
            changed.get(item['id'], item) for item in plan.individual_positions
        ])], None
    if len(points) > 1:
        # All members of a drag or nudge must have the same world displacement.
        frame = scene.area(source_key)
        deltas = []
        for point in points:
            old = positions[str(point['id'])]
            x, y = old['x_m'], old['y_m']
            if frame.across:
                x, y = frame.footprint.width - y, x
            deltas.append((point['x_m'] - x, point['y_m'] - y))
        if any(abs(x - deltas[0][0]) > 0.011 or abs(y - deltas[0][1]) > 0.011 for x, y in deltas):
            raise PlacementConflict()
    ensure_project_checkpoint(project)
    batch = start_batch_operation(
        project=project,
        operation_type=BatchOperation.TYPE_INDIVIDUAL_PLACEMENT,
        user_name=_current_actor_label(view.request),
        initiated_by_id=view.request.user.pk,
    )
    with revision_batch(batch):
        result = _fill_plan(view, plan, groups, data, scene, excluded_targets=excluded_targets)
        _checkpoint_retirement(view, batch, result)
    batch.context = {'plans': [item.pk for item in result.plans]}
    _record_move(batch, result, data['scene'])
    batch.completed_at = timezone.now()
    batch.save(update_fields=['context', 'completed_at'])
    return result.plans, batch
