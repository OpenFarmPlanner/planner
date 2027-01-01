"""The location, parcel and bed endpoints at the request's view date (#1634).

Reads show the measurements recorded for the selected season's view date
plus a ``geometry`` block, so List, Graphic and the detail pages agree.
Writes compare submitted measurements with that same dated version: unchanged
values never overwrite the present-row mirror. An unused setup from the
selected season can be corrected directly. Other dated changes use
``/api/growing-area-geometry/preview/`` and checked confirmation.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder
from django.db.models import Model
from rest_framework import serializers, status
from rest_framework.exceptions import APIException

from farm.history.records import _current_actor_label
from farm.models import GrowingAreaGeometryVersion, Project
from farm.project_context import resolve_season_id_from_request
from farm.services.area_containment import ensure_changed_area_fits
from farm.services.beds_follow_parcel import ParcelLengthChange, beds_following
from farm.services.geometry_changes import (
    ACTION_CORRECTION,
    ACTION_PHYSICAL_CHANGE,
    GeometryChangeConflict,
    area_is_used,
    area_removal_preserves_records,
    can_change_from_season,
    child_geometry_layout_issue,
    facts_as_dict,
    is_initial_measurement_setup,
    keeps_location,
    save_parcel_with_beds,
)
from farm.services.graphic_area_moves import (
    GraphicAreaMoveConflict,
    GraphicInferredPositionSerializer,
)
from farm.services.graphic_measurements import check_measurement_match, measurement_placement
from farm.services.growing_area_geometry import (
    STATUS_RETIRED,
    AreaKind,
    GeometryFacts,
    GeometryResolution,
    ResolvedGeometry,
    area_in_notation,
    area_kind,
    correct_version,
    geometry_view_date,
    merge_facts,
    mirror_version,
    project_season,
    resolve_geometry,
)

GEOMETRY_CONTEXT_KEY = 'geometry_resolution'
_PARENT_FIELD: dict[AreaKind, str | None] = {'location': None, 'field': 'location', 'bed': 'field'}


class GeometryPreviewRequired(APIException):
    """A structure edit needs a checked geometry preview or cannot proceed."""

    status_code = status.HTTP_409_CONFLICT
    default_code = 'geometry_preview_required'

    def __init__(self, payload: dict[str, Any]) -> None:
        super().__init__()
        # Keep numbers and dates as JSON values instead of DRF's error strings.
        self.detail = json.loads(json.dumps(payload, cls=DjangoJSONEncoder))


class GeometryEditMatchSerializer(serializers.Serializer):
    """The structure row and dated geometry the editor originally displayed."""

    as_of = serializers.DateField()
    version_id = serializers.IntegerField(min_value=1, allow_null=True)
    revision = serializers.IntegerField(min_value=1, allow_null=True)
    timeline_revision = serializers.RegexField(r'^[0-9a-f]{64}$')
    updated_at = serializers.DateTimeField()
    scene_revision = serializers.RegexField(r'^[0-9a-f]{64}$', required=False)
    inferred_positions = GraphicInferredPositionSerializer(
        many=True, max_length=10000, required=False,
    )

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        required = ('as_of', 'version_id', 'revision', 'timeline_revision', 'updated_at')
        missing = {name: 'This field is required.' for name in required if name not in attrs}
        if missing:
            raise serializers.ValidationError(missing)
        if attrs.get('inferred_positions') and not attrs.get('scene_revision'):
            raise serializers.ValidationError({
                'scene_revision': 'Inferred positions need a scene.',
            })
        return {**attrs, 'as_of': attrs['as_of'].isoformat(),
                'updated_at': attrs['updated_at'].isoformat()}


def request_view_date(request: Any) -> tuple[date, Any]:
    """The view date and season of a request, cached on the request."""
    cached = getattr(request, '_geometry_view', None)
    if cached is None:
        season = project_season(request.active_project, resolve_season_id_from_request(request))
        cached = (geometry_view_date(season), season)
        request._geometry_view = cached
    return cached


def resolve_for(request: Any, instances: list[Model]) -> GeometryResolution:
    """Resolve the given areas of one kind at the request's view date."""
    as_of, _season = request_view_date(request)
    if not instances:
        return GeometryResolution(as_of, {})
    return resolve_geometry(
        request.active_project, as_of, loaded=instances, with_ancestors=False,
    )


def _area_number(value: Decimal | None, kind: AreaKind) -> Any:
    if value is None:
        return None
    if kind == 'location':
        return float(area_in_notation(kind, value))
    return str(area_in_notation(kind, value))


class DatedGeometrySerializerMixin:
    """Swap the present measurements for those recorded at the view date."""

    def validate_expected_geometry(self, match: dict[str, Any]) -> dict[str, Any]:
        if self.instance is None:
            raise serializers.ValidationError('A geometry match applies only when editing an area.')
        return match

    def to_representation(self, instance: Model) -> dict[str, Any]:
        data = super().to_representation(instance)
        request = self.context.get('request')
        if request is None or not hasattr(request, 'active_project'):
            return data
        resolution = self.context.get(GEOMETRY_CONTEXT_KEY)
        kind = area_kind(instance)
        entry = resolution.get(kind, instance.pk) if resolution else None
        if entry is None:
            entry = resolve_for(request, [instance]).get(kind, instance.pk)
        if entry is None:
            return data
        recorded = entry.version_id is not None
        if recorded:
            data['length_m'] = entry.length_m
            data['width_m'] = entry.width_m
            data['area_sqm'] = _area_number(entry.area_sqm, kind)
        data['geometry'] = _geometry_block(entry, request_view_date(request)[0], recorded)
        return data


def _geometry_block(entry: ResolvedGeometry, as_of: date, recorded: bool) -> dict[str, Any]:
    block = {
        'as_of': as_of,
        'status': entry.status,
        'assignable': entry.assignable,
        'version_id': entry.version_id,
        'revision': entry.revision,
        'timeline_revision': entry.timeline_revision,
        'effective_from': entry.effective_from,
        'next_effective_from': entry.next_effective_from,
        'parent_id': entry.parent_id,
        'measurement_basis': entry.measurement_basis,
        'origin': entry.origin,
        # Present measurements shown for a date without recorded geometry.
        'reference': not recorded,
    }
    if entry.kind == 'bed':
        # Widths by date for plans on other days than ``as_of`` (bed metres, #2362).
        block['width_history'] = [
            {'effective_from': day, 'width_m': width} for day, width in entry.width_history
        ]
    return block


_GEOMETRY_KEYS = ('length_m', 'width_m', 'area_sqm')


def _proposed_facts(
    kind: AreaKind, base: GeometryFacts, validated_data: dict[str, Any],
) -> GeometryFacts:
    values = {key: validated_data[key] for key in _GEOMETRY_KEYS if key in validated_data}
    parent_field = _PARENT_FIELD[kind]
    if parent_field and parent_field in validated_data:
        values['parent_id'] = validated_data[parent_field].pk
    return merge_facts(kind, base, values)


def _strip(kind: AreaKind, validated_data: dict[str, Any]) -> None:
    for key in (*_GEOMETRY_KEYS, _PARENT_FIELD[kind]):
        if key:
            validated_data.pop(key, None)


def _require_assignable_geometry(
    request: Any, instance: Model, kind: AreaKind, as_of: date,
) -> None:
    entry = resolve_geometry(request.active_project, as_of, loaded=[instance]).get(
        kind, instance.pk,
    )
    if entry is not None and not entry.assignable:
        raise GeometryPreviewRequired({
            'code': 'geometry_area_retired' if entry.status == STATUS_RETIRED
            else 'geometry_area_unavailable',
            'detail': 'The area is unavailable in the selected season.',
        })


def _validate_direct_child_geometry(
    project, instance, kind, proposed, placement, versions, target, *, measurements_changed=True,
):
    if kind == 'location' or (not measurements_changed and placement is None):
        return
    starts_on = ends_on = None
    if target is not None:
        if target.origin != GrowingAreaGeometryVersion.ORIGIN_LEGACY_OBSERVATION:
            starts_on = target.effective_from
        following = versions.filter(effective_from__gt=target.effective_from).order_by(
            'effective_from', 'pk',
        ).first()
        if following is not None:
            ends_on = following.effective_from - timedelta(days=1)
    issue = child_geometry_layout_issue(
        project, kind, proposed, placement or measurement_placement(instance),
        starts_on=starts_on, ends_on=ends_on,
    )
    if issue is not None:
        raise GraphicAreaMoveConflict(issue)


def _following_bed_areas(
    project: Project, parcel: Model, change: ParcelLengthChange | None, as_of: date,
) -> dict[int, Decimal]:
    """New areas of the beds that follow a shorter parcel, for the containment check."""
    if change is None or not change.shortens:
        return {}
    return {
        item.bed.pk: item.after.area_sqm
        for item in beds_following(project, parcel.pk, change, start=as_of, end=as_of)
    }


def _save_unused_directly(
    request: Any, instance: Model, kind: AreaKind, validated_data: dict[str, Any],
    target: GrowingAreaGeometryVersion | None, proposed: GeometryFacts,
    length_change: ParcelLengthChange | None, *, graphic: bool, placement: dict[str, Any] | None,
) -> bool:
    """Save an unused area without a preview; False when its beds cannot follow it."""
    if length_change is not None and target is not None:
        try:
            receipt = save_parcel_with_beds(
                request.active_project, instance, target, proposed,
                user_id=request.user.pk, actor_label=_current_actor_label(request),
                graphic=graphic, placement=placement,
            )
        except GeometryChangeConflict:
            return False
        if receipt is not None:
            request.parcel_bed_receipt = receipt
            _strip(kind, validated_data)
            return True
    mirrored = mirror_version(kind, instance.pk)
    if target is None or mirrored is None or target.pk == mirrored.pk:
        return True  # the save corrects the mirrored version
    correct_version(target, proposed)
    _strip(kind, validated_data)
    return True


def guard_geometry_update(
    request: Any, instance: Model, validated_data: dict[str, Any], *,
    graphic_position_edit=False, placement: dict[str, Any] | None = None,
) -> None:
    """Route a structure PATCH/PUT through the dated geometry contract.

    Call it inside the update transaction, after locking ``instance``.
    """
    kind = area_kind(instance)
    as_of, season = request_view_date(request)
    if season is not None:
        _require_assignable_geometry(request, instance, kind, as_of)
    versions = GrowingAreaGeometryVersion.objects.applicable().filter(**{f'{kind}_id': instance.pk})
    match = validated_data.pop('expected_geometry', None)
    if match is not None:
        if placement is not None and not match.get('scene_revision'):
            raise serializers.ValidationError({
                'expected_geometry': 'A handle edit needs its scene revision.',
            })
        recorded = check_measurement_match(
            instance, list(versions.order_by('effective_from', 'pk')), as_of, match,
        )
    else:
        recorded = (
            versions.filter(effective_from__lte=as_of).order_by('-effective_from', '-pk').first()
        )
    is_correction = request.query_params.get('geometry_action') == ACTION_CORRECTION
    if is_correction and recorded is None:
        raise GeometryPreviewRequired({
            'code': 'geometry_version_changed',
            'detail': 'No measurement version is selected for correction.',
        })
    target = recorded or mirror_version(kind, instance.pk)
    base = GeometryFacts.from_version(target) if target else GeometryFacts.from_area(instance)
    proposed = _proposed_facts(kind, base, validated_data)
    if proposed == base:
        _validate_direct_child_geometry(
            request.active_project, instance, kind, proposed, placement, versions, target,
            measurements_changed=False,
        )
        _strip(kind, validated_data)
        return
    length_change = ParcelLengthChange.between(base, proposed) if kind == 'field' else None
    ensure_changed_area_fits(
        request.active_project, instance, kind, base, proposed, as_of,
        _following_bed_areas(request.active_project, instance, length_change, as_of),
    )
    if target is not None and target.state != GrowingAreaGeometryVersion.STATE_ACTIVE:
        raise GeometryPreviewRequired({
            'code': 'geometry_area_retired',
            'detail': 'A retired area keeps its last measurements.',
        })
    new_setup = (
        target is not None and season is not None
        and target.origin == GrowingAreaGeometryVersion.ORIGIN_NEW_AREA
        and target.effective_from == season.start_date
    )
    direct_edit = not is_correction and (season is None or target is None or new_setup)
    checked_graphic = (
        match is not None and request.query_params.get('graphic_measurement') == 'checked'
    )
    initial_setup = False
    if direct_edit and not area_is_used(request.active_project, kind, instance.pk):
        if checked_graphic:
            initial_setup = season is None and is_initial_measurement_setup(list(versions[:2]))
        else:
            _validate_direct_child_geometry(
                request.active_project, instance, kind, proposed, placement, versions, target,
            )
            if _save_unused_directly(
                request, instance, kind, validated_data, target, proposed, length_change,
                graphic=graphic_position_edit, placement=placement,
            ):
                return
    physical_change = (
        not is_correction and season is not None and proposed.parent_id == base.parent_id
    )
    carry_graphic_resize = match and (
        not is_correction or graphic_position_edit or placement is not None
    )
    raise GeometryPreviewRequired({
        'code': 'geometry_preview_required',
        'detail': 'Changing these measurements needs a preview.',
        'kind': kind,
        'id': instance.pk,
        'name': instance.name,
        'version_id': target.pk if target else None,
        'revision': target.revision if target else None,
        'version_effective_from': target.effective_from if target else None,
        'season': season.pk if season else None,
        'season_start': season.start_date if season else None,
        'season_label': season.label if season else None,
        'measurement_action': ACTION_PHYSICAL_CHANGE if physical_change else ACTION_CORRECTION,
        'physical_change_available': (
            proposed.parent_id == base.parent_id and can_change_from_season(versions, season)
        ),
        'correction_available': (
            recorded is not None and recorded.state == GrowingAreaGeometryVersion.STATE_ACTIVE
        ),
        'previous': facts_as_dict(base),
        'proposed': facts_as_dict(proposed),
        **({'graphic_position_edit': True} if graphic_position_edit else {}),
        **({'graphic_resize': {'expected_geometry': match, 'placement': placement,
                             'view_season': season.pk if season else None,
                             **({'automatic': True} if checked_graphic else {}),
                             **({'initial_setup': True} if initial_setup else {})}}
           if carry_graphic_resize else {}),
    })


class DatedGeometryViewMixin:
    """Resolve a whole page at once so lists stay at a constant query count."""

    def get_serializer(self, *args: Any, **kwargs: Any) -> Any:
        if kwargs.get('many') and args:
            instances = list(args[0])
            context = kwargs.pop('context', None) or self.get_serializer_context()
            context[GEOMETRY_CONTEXT_KEY] = resolve_for(self.request, instances)
            kwargs['context'] = context
            args = (instances, *args[1:])
        return super().get_serializer(*args, **kwargs)


def dated_context(view: Any, instances: list[Model]) -> dict[str, Any]:
    """Serializer context for an explicitly serialized group of areas."""
    resolution = resolve_for(view.request, instances)
    return {**view.get_serializer_context(), GEOMETRY_CONTEXT_KEY: resolution}


def guard_area_deletion(request: Any, instance: Model) -> None:
    """Keep the last location and protect records linked to the removed identity."""
    kind = area_kind(instance)
    project = request.active_project
    if kind == 'location' and not keeps_location(project, [instance.pk]):
        raise GeometryPreviewRequired({
            'code': 'area_last_location',
            'detail': 'The project keeps at least one location.',
        })
    as_of, season = request_view_date(request)
    if season is not None:
        entry = resolve_geometry(project, as_of, loaded=[instance]).get(kind, instance.pk)
        if entry is not None and not entry.assignable and entry.status != STATUS_RETIRED:
            raise GeometryPreviewRequired({
                'code': 'geometry_area_unavailable',
                'detail': 'The area is unavailable in the selected season.',
            })
    if not area_removal_preserves_records(project, kind, instance.pk, season=season):
        return
    versions = GrowingAreaGeometryVersion.objects.applicable().filter(**{f'{kind}_id': instance.pk})
    start = season.start_date if season else None
    target = (
        versions.filter(effective_from__lte=start).order_by('-effective_from', '-pk').first()
        if start else None
    ) or mirror_version(kind, instance.pk)
    raise GeometryPreviewRequired({
        'code': 'area_in_use',
        'detail': 'This area has records that need to be kept when it is removed.',
        'kind': kind,
        'id': instance.pk,
        'name': instance.name,
        'version_id': target.pk if target else None,
        'revision': target.revision if target else None,
        'version_effective_from': target.effective_from if target else None,
        'season': season.pk if season else None,
        'season_start': start,
        'season_label': season.label if season else None,
    })
