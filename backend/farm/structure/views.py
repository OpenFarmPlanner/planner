"""API endpoints for the farm structure domain (locations, fields, beds, layouts)."""

import hashlib
import hmac
import logging
from contextlib import contextmanager
from datetime import date
from typing import Any

from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q
from django.shortcuts import get_object_or_404
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.responses import api_error_response
from farm.common.mixins import ProjectRevisionMixin, ProjectScopedMixin
from farm.common.validation_codes import SaveValidationMixin
from farm.history import (
    _current_actor_label,
    _diff_changed_fields,
    _entity_display_name,
    _entity_type_for,
    _serialize_instance,
    _serialize_instances_bulk,
    record_entity_revision,
    record_entity_revisions_bulk,
)
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import internal_project_versions
from farm.models import (
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Season,
)
from farm.planning.individual_planting import (
    lock_individual_parcel,
    lock_placement_parent,
    validate_individual_bed_dimensions,
    validate_individual_parcel_dimensions,
    validate_individual_site_dimensions,
)
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.area_containment import ensure_new_areas_fit, saved_area
from farm.services.bed_capacity import lock_crop_layout_project
from farm.services.bed_layouts import (
    create_bed_layout,
    create_field_layout,
    extract_layout_payloads,
    lock_layout_parcels,
    move_bed_layouts,
    parse_location_boundary,
    place_area_layout,
    preserve_relocated_bed_layouts,
    save_location_boundary,
    save_location_layouts,
    serialize_location_boundary,
)
from farm.services.crop_inheritance import lock_crop_project
from farm.services.field_duplication import (
    BedNameConflictError,
    FieldNameTakenError,
    InvalidBedNameError,
    duplicate_field,
)
from farm.services.graphic_area_moves import (
    MAX_AREA_MOVE_GROUPS,
    MAX_AREA_MOVE_IDS,
    GraphicAreaMoveSerializer,
    GraphicAreaScene,
    load_graphic_area_scene,
    move_graphic_areas,
)
from farm.services.graphic_child_placement import (
    automatic_child_position,
    check_child_area_position,
    placed_direct_layouts,
)
from farm.services.growing_area_geometry import (
    AreaKind,
    batched_initial_versions,
    derive_area,
    geometry_creation_season,
    project_season,
    sync_saved_area,
)
from farm.services.usage_capture import observe_cascaded_deletions

from .dated_geometry import (
    DatedGeometryViewMixin,
    dated_context,
    guard_area_deletion,
    guard_geometry_update,
)
from .serializers import (
    BED_NAME_DUPLICATE_MESSAGE,
    FIELD_NAME_DUPLICATE_MESSAGE,
    BedLayoutSerializer,
    BedSerializer,
    BulkBedCreateSerializer,
    FieldDuplicateSerializer,
    FieldLayoutSerializer,
    FieldSerializer,
    LocationSerializer,
)

logger = logging.getLogger(__name__)


@contextmanager
def creation_season(request):
    """New areas start in the season the user has selected (X-Season-Id)."""
    season = project_season(request.active_project, resolve_season_id_from_request(request))
    with geometry_creation_season(season):
        yield season


def _ensure_new_area_fits(project, kind: AreaKind, attrs: dict, parent, season) -> None:
    """Containment of an area created from ``attrs``, dated like its first geometry version."""
    area = saved_area(
        kind, attrs.get('length_m'), attrs.get('width_m'), attrs.get('area_sqm'),
    )
    created_on = season.start_date if season is not None else date.today()
    ensure_new_areas_fit(project, kind, [area], parent, created_on)


BULK_BED_UNDO_SALT = 'farm.bulk_bed_create.undo'
BULK_BED_UNDO_HEADER = 'X-Bulk-Bed-Undo'

def _layout_scene_payload(scene: GraphicAreaScene) -> dict:
    return {
        'bed_layouts': BedLayoutSerializer(scene.bed_layouts.values(), many=True).data,
        'field_layouts': FieldLayoutSerializer(scene.field_layouts.values(), many=True).data,
        'location_boundary': serialize_location_boundary(scene.location),
        'move_revision': scene.revision,
    }


def _begin_area_position_edit(serializer, placement, parent_field):
    graphic = serializer.validated_data.pop('graphic_position_edit', False) or placement is not None
    geometry_keys = {parent_field, 'width_m', 'length_m', 'area_sqm'}
    if graphic or geometry_keys.intersection(serializer.validated_data):
        lock_crop_layout_project(serializer.instance.project_id)
    return graphic


def _place_new_child(parent, area, placement, crops, *, user_name, boundary=None):
    if placement is None:
        placement = automatic_child_position(parent, area, crops)
    if placement is None:
        return None
    check_child_area_position(parent, area, placement, crops, boundary=boundary)
    if isinstance(area, Bed):
        return create_bed_layout(area, placement, user_name=user_name)
    return create_field_layout(area, placement, user_name=user_name, boundary=boundary)


class BedLayoutByLocationView(ProjectHistoryActorMixin, APIView):
    """List layouts, write legacy placements, or commit a checked Graphic move."""

    def get(self, request, location_id: int):
        active_project = get_active_project_or_400(request)
        location = get_object_or_404(Location, pk=location_id, project=active_project)
        return Response(_layout_scene_payload(load_graphic_area_scene(location)))

    def patch(self, request, location_id: int):
        project = get_active_project_or_400(request)
        if isinstance(request.data, dict):
            raw_groups = request.data.get('groups')
            if isinstance(raw_groups, list):
                if len(raw_groups) > MAX_AREA_MOVE_GROUPS or any(
                    isinstance(group, dict)
                    and isinstance(group.get('ids'), list)
                    and len(group['ids']) > MAX_AREA_MOVE_IDS
                    for group in raw_groups
                ):
                    return api_error_response(
                        code='graphic_area_move_limit',
                        detail=f'At most {MAX_AREA_MOVE_IDS} areas can be moved at once.',
                        status_code=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                raw_ids = request.data.get('ids')
                if isinstance(raw_ids, list) and len(raw_ids) > MAX_AREA_MOVE_IDS:
                    return api_error_response(
                        code='graphic_area_move_limit',
                        detail=f'At most {MAX_AREA_MOVE_IDS} areas can be moved at once.',
                        status_code=status.HTTP_400_BAD_REQUEST,
                    )
        payload = GraphicAreaMoveSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        self.bind_project_history_actor(project)
        scene, batch = move_graphic_areas(
            project, location_id, payload.validated_data,
            user=request.user, actor_label=_current_actor_label(request),
        )
        return Response({**_layout_scene_payload(scene), 'batch_id': batch.pk})

    @transaction.atomic
    def put(self, request, location_id: int):
        active_project = get_active_project_or_400(request)
        location = get_object_or_404(Location, pk=location_id, project=active_project)
        bed_payload, field_payload = extract_layout_payloads(request.data)

        if not isinstance(bed_payload, list) or not isinstance(field_payload, list):
            return api_error_response(
                code='invalid_layout_collections',
                detail='Expected lists under "bed_layouts" and "field_layouts".',
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        boundary_present, boundary_origin, boundary_error = parse_location_boundary(request.data)
        if boundary_error:
            return api_error_response(
                code='invalid_location_boundary',
                detail=boundary_error,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        self.bind_project_history_actor(active_project)
        lock_crop_layout_project(active_project.pk)
        location.refresh_from_db()
        ensure_project_checkpoint(active_project)
        pin_missing_only = (
            isinstance(request.data, dict) and request.data.get('pin_missing_only') is True
        )
        if pin_missing_only and boundary_present:
            raise DRFValidationError({
                'location_boundary': 'Only missing placements can be pinned.',
            })
        boundary_changed = (
            boundary_present and boundary_origin != serialize_location_boundary(location)
        )
        site_crops = placed_direct_layouts(location) if field_payload or boundary_changed else ()
        outcome = save_location_layouts(
            location, bed_payload, field_payload, user_name=_current_actor_label(request),
            pin_missing_only=pin_missing_only, site_crops=site_crops,
            proposed_boundary=boundary_origin,
        )
        if (pin_missing_only or (boundary_changed and site_crops)) and outcome.error_detail:
            raise DRFValidationError({'layout': outcome.error_detail})
        if boundary_changed and not outcome.error_detail and save_location_boundary(
            location, boundary_origin, user_name=_current_actor_label(request),
        ):
            outcome.changed_count += 1
        if outcome.changed_count:
            record_entity_revision(
                project=active_project, entity_type='project', object_id=active_project.pk,
                action=EntityRevision.ACTION_UPDATED, snapshot={},
                display_name=active_project.name, user_name=_current_actor_label(request),
            )
        if outcome.error_detail:
            return api_error_response(
                code='invalid_location_layout',
                detail=outcome.error_detail,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {
                'bed_layouts': BedLayoutSerializer(outcome.bed_layouts, many=True).data,
                'field_layouts': FieldLayoutSerializer(outcome.field_layouts, many=True).data,
                'location_boundary': serialize_location_boundary(location),
            },
            status=status.HTTP_200_OK,
        )


class LocationViewSet(
    SaveValidationMixin, DatedGeometryViewMixin, ProjectScopedMixin, ProjectRevisionMixin,
    viewsets.ModelViewSet,
):
    """ViewSet for Location model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for farm locations. All locations are returned without filtering.
    
    Attributes:
        queryset: All Location objects ordered by name
        serializer_class: LocationSerializer for serialization
    """

    # Read-only for project-bound API tokens: agents may look these up to
    # resolve references, but changing them stays session-only in this
    # version (see farm/agent_api/permissions.py).
    api_token_actions = {'list', 'retrieve'}
    save_resource = 'location'
    include_field_errors = True
    field_errors_outside_save_routes = True
    queryset = Location.objects.all()
    serializer_class = LocationSerializer
    ensure_default_location = True

    def perform_create(self, serializer):
        boundary = serializer.validated_data.pop('location_boundary', None)
        with creation_season(self.request):
            instance = serializer.save(project=self.request.active_project)
        if boundary is not None:
            save_location_boundary(instance, boundary, user_name=_current_actor_label(self.request))
        self.record_revision(instance, EntityRevision.ACTION_CREATED)

    @transaction.atomic
    def perform_update(self, serializer):
        boundary = serializer.validated_data.pop('location_boundary', None)
        if boundary is not None or 'expected_geometry' in serializer.validated_data:
            lock_crop_layout_project(serializer.instance.project_id)
        serializer.instance = lock_placement_parent(serializer.instance)
        guard_geometry_update(
            self.request, serializer.instance, serializer.validated_data, placement=boundary,
        )
        validate_individual_site_dimensions(serializer.instance, serializer.validated_data)
        previous_snapshot = _serialize_instance(serializer.instance)
        instance = serializer.save()
        if boundary is not None:
            # A resize in Graphic moves the origin with the measurements, in one request (#1636).
            save_location_boundary(instance, boundary, user_name=_current_actor_label(self.request))
        self.record_revision(instance, EntityRevision.ACTION_UPDATED, previous_snapshot=previous_snapshot)

    @transaction.atomic
    def perform_destroy(self, instance):
        lock_crop_project(instance.project_id)
        guard_area_deletion(self.request, instance)
        preserve_relocated_bed_layouts(instance, user_name=_current_actor_label(self.request))
        super().perform_destroy(instance)


class FieldViewSet(
    SaveValidationMixin, DatedGeometryViewMixin, ProjectScopedMixin, ProjectRevisionMixin,
    viewsets.ModelViewSet,
):
    """ViewSet for Field model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for fields within locations.
    
    Attributes:
        queryset: All Field objects ordered by location and name
        serializer_class: FieldSerializer for serialization
    """

    # Read-only for project-bound API tokens: agents may look these up to
    # resolve references, but changing them stays session-only in this
    # version (see farm/agent_api/permissions.py).
    api_token_actions = {'list', 'retrieve'}
    save_resource = 'field'
    include_field_errors = True
    field_errors_outside_save_routes = True
    queryset = Field.objects.select_related('location').all()
    serializer_class = FieldSerializer

    @transaction.atomic
    def perform_destroy(self, instance):
        lock_crop_project(instance.project_id)
        guard_area_deletion(self.request, instance)
        super().perform_destroy(instance)

    @transaction.atomic
    def perform_create(self, serializer):
        placement = serializer.validated_data.pop('layout', None)
        boundary = serializer.validated_data.pop('location_boundary', None)
        serializer.validated_data.pop('graphic_position_edit', None)
        project = self.request.active_project
        lock_crop_layout_project(project.pk)
        parent = lock_placement_parent(serializer.validated_data['location'])
        if parent.boundary_x is not None or parent.boundary_y is not None:
            boundary = None
        try:
            with creation_season(self.request) as season:
                _ensure_new_area_fits(project, 'field', serializer.validated_data, parent, season)
                instance = serializer.save(project=project, location=parent)
        except IntegrityError as exc:
            raise DRFValidationError({'name': [FIELD_NAME_DUPLICATE_MESSAGE]}) from exc
        _place_new_child(
            parent, instance, placement, placed_direct_layouts(
                parent, starts_on=season.start_date if season else None,
            ),
            user_name=_current_actor_label(self.request), boundary=boundary,
        )
        self.record_revision(instance, EntityRevision.ACTION_CREATED)

    @transaction.atomic
    def perform_update(self, serializer):
        placement = serializer.validated_data.pop('layout', None)
        graphic = _begin_area_position_edit(serializer, placement, 'location')
        serializer.instance = lock_individual_parcel(serializer.instance)
        guard_geometry_update(
            self.request, serializer.instance, serializer.validated_data,
            graphic_position_edit=graphic, placement=placement,
        )
        saved_with_beds = hasattr(self.request, 'parcel_bed_receipt')
        if saved_with_beds:
            serializer.instance = lock_individual_parcel(serializer.instance)
        validate_individual_parcel_dimensions(serializer.instance, serializer.validated_data)
        previous_snapshot = _serialize_instance(serializer.instance)
        previous_location_id = serializer.instance.location_id
        try:
            instance = serializer.save()
        except IntegrityError as exc:
            raise DRFValidationError({'name': [FIELD_NAME_DUPLICATE_MESSAGE]}) from exc
        if instance.location_id != previous_location_id:
            move_bed_layouts(
                BedLayout.objects.filter(project_id=instance.project_id, bed__field=instance),
                instance.location_id, user_name=_current_actor_label(self.request),
            )
        if placement is not None and not saved_with_beds:
            # A resize in Graphic moves the parcel with its measurements, in one request (#1636).
            place_area_layout(instance, placement, user_name=_current_actor_label(self.request))
        if saved_with_beds and not _diff_changed_fields(
            previous_snapshot, _serialize_instance(instance),
        ):
            return  # the measurements have their own history entry with the beds
        self.record_revision(instance, EntityRevision.ACTION_UPDATED, previous_snapshot=previous_snapshot)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        """Report the beds that changed with the parcel's length (#3358)."""
        response = super().update(request, *args, **kwargs)
        receipt = getattr(request, 'parcel_bed_receipt', None)
        if receipt is not None and 'bed_lengths' in receipt:
            response.data['bed_lengths'] = {
                **receipt['bed_lengths'], 'batch_id': receipt['batch_id'],
            }
        return response

    @action(detail=True, methods=['post'], url_path='duplicate')
    def duplicate(self, request, pk: str | None = None) -> Response:
        """Copy a field and, on request, its beds in one transaction ("Parzelle duplizieren").

        Returns 409 when the new field name is taken in the location
        (`field_name_taken`) or when the find-and-replace would give two
        copied beds the same name (`bed_names_conflict`, with `names`).
        """
        source = self.get_object()
        serializer = FieldDuplicateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            with transaction.atomic():
                # The dated setup records precede the completed version (#1981).
                lock_crop_layout_project(source.project_id)
                source.refresh_from_db(fields=['location'])
                with creation_season(request) as season, batched_initial_versions():
                    parent = lock_placement_parent(source.location)
                    result = duplicate_field(
                        source,
                        name=data['name'],
                        copy_beds=data['copy_beds'],
                        search=data['replace_search'],
                        replacement=data['replace_with'],
                    )
                _place_new_child(
                    parent, result.field, None, placed_direct_layouts(
                        parent, starts_on=season.start_date if season else None,
                    ),
                    user_name=_current_actor_label(request),
                )
                with internal_project_versions():
                    for bed in result.beds:
                        self.record_revision(bed, EntityRevision.ACTION_CREATED)
                self.record_revision(result.field, EntityRevision.ACTION_CREATED)
        except FieldNameTakenError:
            return api_error_response(
                code='field_name_taken',
                detail=FIELD_NAME_DUPLICATE_MESSAGE,
                status_code=status.HTTP_409_CONFLICT,
            )
        except BedNameConflictError as exc:
            return api_error_response(
                code='bed_names_conflict',
                detail='The renamed beds would share a name in the new field.',
                status_code=status.HTTP_409_CONFLICT,
                names=exc.names,
            )
        except InvalidBedNameError as exc:
            return api_error_response(
                code='invalid_bed_names',
                detail='The renamed bed names must not be empty or longer than 200 characters.',
                status_code=status.HTTP_400_BAD_REQUEST,
                names=exc.names,
            )
        return Response(
            {
                'field': FieldSerializer(result.field, context=self.get_serializer_context()).data,
                'beds': BedSerializer(
                    result.beds, many=True, context=dated_context(self, result.beds),
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )


class BedViewSet(
    SaveValidationMixin, DatedGeometryViewMixin, ProjectScopedMixin, ProjectRevisionMixin,
    viewsets.ModelViewSet,
):
    """ViewSet for Bed model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for beds within fields.
    
    Attributes:
        queryset: All Bed objects ordered by field and name
        serializer_class: BedSerializer for serialization
    """

    # Read-only for project-bound API tokens: agents may look these up to
    # resolve references, but changing them stays session-only in this
    # version (see farm/agent_api/permissions.py).
    api_token_actions = {'list', 'retrieve'}
    save_resource = 'bed'
    include_field_errors = True
    field_errors_outside_save_routes = True
    queryset = Bed.objects.select_related('field', 'field__location').all()
    serializer_class = BedSerializer

    @transaction.atomic
    def perform_destroy(self, instance):
        lock_crop_project(instance.project_id)
        guard_area_deletion(self.request, instance)
        super().perform_destroy(instance)

    @transaction.atomic
    def perform_create(self, serializer):
        placement = serializer.validated_data.pop('layout', None)
        serializer.validated_data.pop('graphic_position_edit', None)
        project = self.request.active_project
        lock_crop_layout_project(project.pk)
        parent = lock_individual_parcel(serializer.validated_data['field'])
        try:
            with creation_season(self.request) as season:
                _ensure_new_area_fits(project, 'bed', serializer.validated_data, parent, season)
                instance = serializer.save(project=project, field=parent)
        except IntegrityError as exc:
            raise DRFValidationError({'name': [BED_NAME_DUPLICATE_MESSAGE]}) from exc
        _place_new_child(
            parent, instance, placement, placed_direct_layouts(
                parent, starts_on=season.start_date if season else None,
            ),
            user_name=_current_actor_label(self.request),
        )
        self.record_revision(instance, EntityRevision.ACTION_CREATED)

    @transaction.atomic
    def perform_update(self, serializer):
        placement = serializer.validated_data.pop('layout', None)
        graphic = _begin_area_position_edit(serializer, placement, 'field')
        bed = get_object_or_404(
            Bed.objects.select_for_update(no_key=True),
            pk=serializer.instance.pk, project_id=self.request.active_project.pk,
        )
        serializer.instance = bed
        guard_geometry_update(
            self.request, bed, serializer.validated_data,
            graphic_position_edit=graphic, placement=placement,
        )
        validate_individual_bed_dimensions(bed, serializer.validated_data)
        previous_snapshot = _serialize_instance(bed)
        destination = serializer.validated_data.get('field')
        if destination is not None and destination.pk != bed.field_id:
            parcels = {parcel.pk: parcel for parcel in lock_layout_parcels(
                bed.project_id, {bed.field_id, destination.pk},
            )}
            destination = parcels.get(destination.pk)
            if destination is None:
                raise DRFValidationError({
                    'field': ['The destination parcel is no longer available.'],
                })
            serializer.validated_data['field'] = destination
        else:
            destination = None
        try:
            instance = serializer.save()
        except IntegrityError as exc:
            raise DRFValidationError({'name': [BED_NAME_DUPLICATE_MESSAGE]}) from exc
        if destination is not None:
            move_bed_layouts(
                BedLayout.objects.filter(project_id=instance.project_id, bed=instance),
                destination.location_id, user_name=_current_actor_label(self.request),
            )
        if placement is not None:
            # A resize in Graphic moves the bed with its measurements, in one request (#1636).
            place_area_layout(instance, placement, user_name=_current_actor_label(self.request))
        self.record_revision(
            instance, EntityRevision.ACTION_UPDATED, previous_snapshot=previous_snapshot,
        )

    @staticmethod
    def _bulk_undo_digest(
        entries: list[tuple[int, str, str | None]],
    ) -> str:
        payload = '|'.join(
            f'{bed_id}:{bed_ts}:{layout_ts or ""}'
            for bed_id, bed_ts, layout_ts in sorted(entries)
        )
        return hashlib.sha256(payload.encode('utf-8')).hexdigest()

    @classmethod
    def _encode_bulk_undo_token(
        cls, project_id: int, user_id: int, undo_snapshot: dict[int, list[str | None]],
    ) -> str:
        """Encode bulk-undo metadata compactly so 1,000 beds stay well below proxy header caps."""
        ordered_ids = sorted(undo_snapshot)
        deltas: list[int] = []
        prev_id = 0
        for bed_id in ordered_ids:
            deltas.append(bed_id - prev_id)
            prev_id = bed_id
        digest = cls._bulk_undo_digest([
            (bed_id, undo_snapshot[bed_id][0] or '', undo_snapshot[bed_id][1])
            for bed_id in ordered_ids
        ])
        return signing.dumps({
            'v': 2, 'project': project_id, 'user': user_id, 'ids': deltas, 'sig': digest,
        }, salt=BULK_BED_UNDO_SALT, compress=True)

    @staticmethod
    def _decode_bulk_undo_ids(snapshot: dict) -> list[int]:
        if snapshot.get('v') == 2:
            ids: list[int] = []
            bed_id = 0
            for delta in snapshot['ids']:
                bed_id += int(delta)
                ids.append(bed_id)
            return ids
        return sorted(int(bed_id) for bed_id in snapshot['beds'])

    @action(detail=False, methods=['post'], url_path='bulk-create')
    def bulk_create(self, request) -> Response:
        """Create a series of beds in one field atomically ("Mehrere Beete anlegen").

        All-or-nothing, so a failed name never leaves half a series behind,
        and one request instead of one per bed keeps a large series inside
        the per-account write throttle.
        """
        serializer = BulkBedCreateSerializer(
            data=request.data, context=self.get_serializer_context()
        )
        serializer.is_valid(raise_exception=True)
        field = serializer.validated_data['field']
        created: list[Bed] = []
        undo_snapshot: dict[int, list[str | None]] = {}
        user_name = _current_actor_label(request)
        try:
            with transaction.atomic(), creation_season(request) as season:
                with batched_initial_versions():
                    lock_crop_layout_project(request.active_project.pk)
                    field = lock_individual_parcel(field)
                    ensure_new_areas_fit(
                        request.active_project, 'bed',
                        [saved_area('bed', bed['length_m'], bed['width_m'], None)
                         for bed in serializer.validated_data['beds']],
                        field, season.start_date if season else date.today(),
                    )
                    created_layouts = self._create_bulk_beds(
                        request, field, serializer.validated_data['beds'], user_name,
                        placed_direct_layouts(
                            field, starts_on=season.start_date if season else None,
                        ),
                    )
                # The dated setup records precede the completed versions (#1981).
                beds_only = [bed for bed, _ in created_layouts]
                bed_snapshots = _serialize_instances_bulk(Bed, [bed.pk for bed in beds_only])
                record_entity_revisions_bulk(
                    project=request.active_project,
                    user_name=user_name,
                    entries=[
                        {
                            'entity_type': _entity_type_for(bed),
                            'object_id': bed.pk,
                            'action': EntityRevision.ACTION_CREATED,
                            'snapshot': bed_snapshots[bed.pk],
                            'display_name': _entity_display_name(bed),
                            'changed_fields': [EntityRevision.ACTION_CREATED],
                        }
                        for bed in beds_only
                    ],
                )
                for bed, layout in created_layouts:
                    undo_snapshot[bed.pk] = [
                        bed.updated_at.isoformat(),
                        layout.updated_at.isoformat() if layout else None,
                    ]
                    created.append(bed)
        except IntegrityError as exc:
            raise DRFValidationError({'beds': [BED_NAME_DUPLICATE_MESSAGE]}) from exc
        token = self._encode_bulk_undo_token(
            request.active_project.pk, request.user.pk, undo_snapshot,
        )
        data = BedSerializer(created, many=True, context=dated_context(self, created)).data
        return Response(data, status=status.HTTP_201_CREATED,
                        headers={BULK_BED_UNDO_HEADER: token})

    @staticmethod
    def _create_bulk_beds(
        request, field: Field, entries: list[dict], user_name: str, direct_layouts: list[dict],
    ) -> list[tuple[Bed, BedLayout | None]]:
        project = request.active_project
        bed_objs = [
            Bed(
                project=project,
                field=field,
                name=entry['name'],
                length_m=entry['length_m'],
                width_m=entry['width_m'],
                area_sqm=derive_area('bed', entry['length_m'], entry['width_m']),
                light_condition=entry.get('light_condition'),
                soil_moisture=entry.get('soil_moisture'),
                irrigation=entry.get('irrigation'),
                soil_type=entry.get('soil_type'),
            )
            for entry in entries
        ]
        beds = Bed.objects.bulk_create(bed_objs, batch_size=500)
        for bed in beds:
            sync_saved_area(bed, created=True)

        has_explicit_layouts = bool(entries) and 'layout' in entries[0]
        if not has_explicit_layouts and not direct_layouts:
            return [(bed, None) for bed in beds]
        if not has_explicit_layouts:
            return [
                (
                    bed,
                    _place_new_child(field, bed, None, direct_layouts, user_name=user_name),
                )
                for bed in beds
            ]

        layout_objs: list[BedLayout] = []
        for bed, entry in zip(beds, entries, strict=True):
            placement = entry['layout']
            check_child_area_position(field, bed, placement, direct_layouts)
            layout_objs.append(BedLayout(
                bed=bed, project=project, location_id=field.location_id, **placement,
            ))
        layouts = BedLayout.objects.bulk_create(layout_objs, batch_size=500)
        layout_snapshots = _serialize_instances_bulk(BedLayout, [layout.pk for layout in layouts])
        layout_revision_entries: list[dict] = []
        for layout in layouts:
            snapshot = layout_snapshots[layout.pk]
            changed = _diff_changed_fields({}, snapshot)
            if not changed:
                continue
            snapshot['_project_version_internal'] = True
            layout_revision_entries.append({
                'entity_type': _entity_type_for(layout),
                'object_id': layout.pk,
                'action': EntityRevision.ACTION_CREATED,
                'snapshot': snapshot,
                'changed_fields': changed,
            })
        record_entity_revisions_bulk(
            project=project, entries=layout_revision_entries, user_name=user_name,
        )
        return list(zip(beds, layouts, strict=True))

    @staticmethod
    def _has_protected_bulk_undo_geometry(
        project,
        bed_pks: list[int],
        request,
    ) -> bool:
        """Mirror guard_area_deletion for bulk bed undo in a single batched query."""
        protected = (
            ~Q(
                origin__in=(
                    GrowingAreaGeometryVersion.ORIGIN_LEGACY_OBSERVATION,
                    GrowingAreaGeometryVersion.ORIGIN_NEW_AREA,
                ),
            )
            | Q(superseded=True)
            | Q(revision__gt=1)
        )
        season = project_season(project, resolve_season_id_from_request(request))
        if season is not None:
            prior_seasons = Season.objects.filter(
                project=project,
                end_date__lt=season.start_date,
                end_date__gte=OuterRef('effective_from'),
            )
            earlier_availability = (
                Q(state=GrowingAreaGeometryVersion.STATE_ACTIVE) & Q(Exists(prior_seasons))
            )
            future_creation = Q(
                origin=GrowingAreaGeometryVersion.ORIGIN_NEW_AREA,
                effective_from__gt=season.start_date,
            )
            protected |= Q(superseded=False) & (earlier_availability | future_creation)
        return GrowingAreaGeometryVersion.objects.filter(
            protected,
            project=project,
            bed_id__in=bed_pks,
        ).exists()

    @action(detail=False, methods=['post'], url_path='undo-bulk-create')
    def undo_bulk_create(self, request) -> Response:
        """Remove a still unchanged batch, including its layouts, in one transaction."""
        token = request.data.get('token') if isinstance(request.data, dict) else None
        if not isinstance(token, str):
            raise DRFValidationError({'token': 'An undo token is required.'})
        try:
            snapshot = signing.loads(token, salt=BULK_BED_UNDO_SALT, max_age=600)
        except signing.BadSignature as exc:
            raise DRFValidationError({'token': 'The undo token is invalid or expired.'}) from exc
        project = request.active_project
        if snapshot['project'] != project.pk or snapshot['user'] != request.user.pk:
            raise DRFValidationError({'token': 'The undo token is invalid for this project.'})
        expected_ids = self._decode_bulk_undo_ids(snapshot)
        user_name = _current_actor_label(request)
        with transaction.atomic():
            lock_crop_project(project.pk)
            beds = list(Bed.objects.select_for_update().filter(
                project=project, pk__in=expected_ids,
            ).order_by('pk'))
            if not beds:
                return Response(status=status.HTTP_204_NO_CONTENT)
            layouts = dict(BedLayout.objects.select_for_update().filter(
                project=project, bed_id__in=expected_ids,
            ).order_by('bed_id').values_list('bed_id', 'updated_at'))
            if snapshot.get('v') == 2:
                current_digest = self._bulk_undo_digest([
                    (
                        bed.pk,
                        bed.updated_at.isoformat(),
                        layouts[bed.pk].isoformat() if bed.pk in layouts else None,
                    )
                    for bed in beds
                ])
                unchanged = (
                    len(beds) == len(expected_ids)
                    and hmac.compare_digest(current_digest, str(snapshot.get('sig', '')))
                )
            else:
                original = {int(bed_id): times for bed_id, times in snapshot['beds'].items()}
                unchanged = len(beds) == len(original) and all(
                    original[bed.pk] == [
                        bed.updated_at.isoformat(),
                        layouts[bed.pk].isoformat() if bed.pk in layouts else None,
                    ] for bed in beds
                )
            bed_pks = [bed.pk for bed in beds]
            if (
                not unchanged
                or PlantingPlan.objects.filter(bed_id__in=bed_pks).exists()
                or self._has_protected_bulk_undo_geometry(project, bed_pks, request)
            ):
                return api_error_response(
                    code='bulk_bed_undo_conflict',
                    detail='The batch has changed or beds have planting plans.',
                    status_code=status.HTTP_409_CONFLICT,
                )
            bed_snapshots = _serialize_instances_bulk(Bed, bed_pks)
            display_names = {bed.pk: _entity_display_name(bed) for bed in beds}
            _, deleted_models = Bed.objects.filter(project=project, pk__in=bed_pks).delete()
            revisions = record_entity_revisions_bulk(
                project=project,
                user_name=user_name,
                measure_usage=deleted_models.get(Bed._meta.label, 0) > 0,
                entries=[
                    {
                        'entity_type': _entity_type_for(bed),
                        'object_id': bed.pk,
                        'action': EntityRevision.ACTION_DELETED,
                        'snapshot': bed_snapshots[bed.pk],
                        'display_name': display_names[bed.pk],
                        'changed_fields': [],
                    }
                    for bed in beds
                ],
            )
            cascaded = {k: v for k, v in deleted_models.items() if k != Bed._meta.label}
            if revisions and cascaded:
                observe_cascaded_deletions(revisions[0], cascaded, root_model=Bed._meta.label)
        return Response(status=status.HTTP_204_NO_CONTENT)
