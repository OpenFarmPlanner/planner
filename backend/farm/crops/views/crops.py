"""API endpoints for crops (CRUD, history, publish, undelete)."""

import json
from collections import ChainMap
from collections.abc import Mapping
from datetime import timedelta
from hashlib import sha256
from typing import Any

from django.core.exceptions import ValidationError as ModelValidationError
from django.core.signing import BadSignature, Signer
from django.db import transaction
from django.db.models import BooleanField, Exists, OuterRef, Prefetch, Q, QuerySet, Value
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.crypto import constant_time_compare
from django.utils.dateparse import parse_datetime
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import (
    OpenApiParameter,
    OpenApiResponse,
    extend_schema,
    extend_schema_view,
)
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.consent import has_accepted_current, record_acceptance
from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from accounts.models import DocumentConsent
from accounts.trust import contributor_trust_enabled
from config.languages import (
    explicit_ui_language,
    normalize_language_tag,
    parse_accept_language,
    resolve_request_language,
)
from config.responses import api_error_response
from farm.agent_api.permissions import get_request_api_token
from farm.agent_api.schema_serializers import (
    ApiErrorSerializer,
    CoPublishedVarietySerializer,
    CropDeletePreviewSerializer,
    CropDuplicateCheckSerializer,
    PublishFieldUpdatesSerializer,
    PublishPublicRequestSerializer,
    PublishPublicResponseSerializer,
    SeedRateConstraintsSerializer,
    VarietyParentPublicationSerializer,
)
from farm.common.compact import COMPACT_PARAMETER, is_compact_list_request
from farm.common.mixins import ProjectScopedMixin
from farm.common.validation_codes import SaveValidationMixin
from farm.companion_notes import note_language, validate_notes
from farm.crops.moderation import (
    ContributionOriginMixin,
    base_version_required_response,
    describe_contribution_origin,
    library_contributions_disabled_response,
)
from farm.history import (
    _current_actor_label,
    build_crop_history_payload,
    restore_crop_from_revision,
)
from farm.history.records import revision_actor
from farm.history.serializers import CropHistoryEntrySerializer, CropRestoreSerializer
from farm.models import (
    BatchOperation,
    Crop,
    EntityRevision,
    PlantingPlan,
    PublicCrop,
    PublicCropChangeProposal,
    format_crop_display_name,
)
from farm.services import public_crop_proposals
from farm.services.crop_colors import (
    CropColorResetConflict,
    reset_variety_colors,
    undo_variety_color_reset,
)
from farm.services.crop_companions import KINDS, link_free_text_companions
from farm.services.crop_deletion import (
    MAX_BULK_CROPS,
    crop_group_query,
    crops_affected_by_delete,
    inherited_values_change,
    successor_general_crop,
)
from farm.services.crop_display import format_public_crop_label, resolve_crop_display_name
from farm.services.crop_import.field_specs import seed_rate_unit_constraints_payload
from farm.services.crop_import.limits import (
    ImportInProgress,
    import_in_progress_response,
    project_import_slot,
    too_many_rows_response,
)
from farm.services.crop_import.spreadsheet import (
    apply_crop_import,
    apply_crop_import_companions,
    preview_crop_import,
)
from farm.services.crop_inheritance import (
    crop_identity_write,
    is_variety_crop,
    validate_crop_identity,
)
from farm.services.crop_plant_health import map_crop_plant_health
from farm.services.crop_search import matching_crop_ids
from farm.services.data_ceilings import crop_capacity
from farm.services.live_contributions import record_contribution_routing
from farm.services.planning_type import PERENNIAL, resolve_crop_planning_type
from farm.services.public_crop_contribution_policy import (
    ContributionOutcome,
    ContributionPolicy,
    resolve_contribution_policy,
)
from farm.services.public_crop_name_suggestions import serialize_name_suggestion
from farm.services.public_crop_proposal_dedupe import (
    OUTCOME_NO_OP,
    OUTCOME_WITHDRAWN,
    PendingProposalLimitExceededError,
    pending_limit_exceeded_for_user,
    privacy_safe_pending_preview_matches,
    submit_edit_proposal,
)
from farm.services.public_crop_trade_names import matched_trade_name
from farm.services.public_crops import (
    NOTES_LANGUAGE_KEY,
    VARIETY_ONLY_COPY_FIELDS,
    CropLinkConflictError,
    DuplicatePublicCropError,
    LibraryPinnedFieldsError,
    PublicCropEditConflictError,
    PublicCropIdentityConflictError,
    PublicCropLinkUnavailableError,
    PublicCropPermissionError,
    PublicCropPublishingValidationError,
    PublicCropSyncFieldsError,
    PublicCropUnlinkError,
    PublicCropUpdateBlockedError,
    VarietyPublicationParentConflict,
    build_public_crop_payload,
    build_public_crop_sync_preview,
    build_public_crop_update_status,
    build_publishing_check_result,
    find_owned_public_crop_for_update,
    find_variety_publication_parent,
    is_species_level_entry,
    link_project_crop_to_public_reference,
    normalize_identity_value,
    normalize_language_code,
    publish_crop_to_public_library,
    reject_public_crop_update,
    sync_crop_with_public_entry,
    unlink_crop_from_public_entry,
    unpublished_reason_for_status,
)

from ..serializers import (
    CompactCropSerializer,
    CropSerializer,
    PublicCropSerializer,
)
from ..serializers.crops import CropNameConflict
from ..serializers.plant_health import CropPlantHealthMappingSerializer
from ..serializers.public import (
    PUBLIC_CROP_PROPOSABLE_FIELDS,
    PublicCropChangeProposalSerializer,
)
from .plant_health_publication import with_staged_health_mappings


def _request_field_list(value: object) -> list[str] | None:
    """A JSON list of field names from the request, or None when it is malformed."""
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return None
    return list(dict.fromkeys(value))


def _invalid_sync_fields_response(
    fields: list[str] | None = None, *, code: str = 'invalid_public_crop_sync_fields',
) -> Response:
    return api_error_response(
        code=code,
        detail='The selected sync fields are not valid for this crop.',
        status_code=status.HTTP_400_BAD_REQUEST,
        fields=fields or [],
    )


def _public_reference_fields(
    data: Mapping[str, Any], *, establish_link: bool,
) -> tuple[list[str] | None, list[str], list[str]] | None:
    """``(pull, pin, push)`` field lists of a link or copy request, or None when malformed.

    ``pull`` stays None when the request leaves it out; only a link may share values.
    """
    pull_fields: list[str] | None = None
    if 'pull_fields' in data:
        pull_fields = _request_field_list(data.get('pull_fields'))
        if pull_fields is None:
            return None
    pin_fields = _request_field_list(data.get('pin_fields', []))
    push_fields = _request_field_list(data.get('push_fields', []))
    if pin_fields is None or push_fields is None or (push_fields and not establish_link):
        return None
    return pull_fields, pin_fields, push_fields


def _request_boolean(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {'1', 'true', 'yes', 'on'}
    return False


def _optional_integer(value: object) -> int | None:
    """Return an integer query value, or ``None`` when it is absent or invalid."""
    if value in (None, ''):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


_INCLUDE_DELETED_PARAMETER = OpenApiParameter(
    'include_deleted',
    OpenApiTypes.BOOL,
    description='Also return soft-deleted crops (`1` or `true`).',
)
_CROP_SEARCH_PARAMETER = OpenApiParameter(
    'q',
    OpenApiTypes.STR,
    description=(
        'Search the crop name, variety and every name of the linked crop species in every '
        'language. Every term must occur somewhere (docs/search.md).'
    ),
)
_CROP_WRITE_ERROR_RESPONSES = {
    400: OpenApiResponse(description='Validation error, keyed by field.'),
    409: OpenApiResponse(
        ApiErrorSerializer,
        description=(
            '`crop_name_conflict`: a general crop (empty variety) with this name '
            'already exists in the project.'
        ),
    ),
}


class CropColorResetEntrySerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1)
    updated_at = serializers.DateTimeField()


class CropColorResetSerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    crops = CropColorResetEntrySerializer(
        many=True, allow_empty=False, max_length=MAX_BULK_CROPS,
    )

    def validate_crops(self, crops):
        expected_versions = {crop['id']: crop['updated_at'] for crop in crops}
        if len(expected_versions) != len(crops):
            raise serializers.ValidationError('Each variety must appear only once.')
        return expected_versions


class CropColorUndoSerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    undo_token = serializers.CharField(max_length=1_000_000)


def _crop_color_reset_conflict():
    return api_error_response(
        code='crop_color_reset_conflict',
        detail='The project or selected varieties have changed. Reload the crops and try again.',
        status_code=status.HTTP_409_CONFLICT,
    )


@extend_schema_view(
    list=extend_schema(
        parameters=[_INCLUDE_DELETED_PARAMETER, _CROP_SEARCH_PARAMETER, COMPACT_PARAMETER],
    ),
    create=extend_schema(responses={201: CropSerializer, **_CROP_WRITE_ERROR_RESPONSES}),
    update=extend_schema(responses={200: CropSerializer, **_CROP_WRITE_ERROR_RESPONSES}),
    partial_update=extend_schema(responses={200: CropSerializer, **_CROP_WRITE_ERROR_RESPONSES}),
)
class CropViewSet(
    SaveValidationMixin, ContributionOriginMixin, ProjectScopedMixin, viewsets.ModelViewSet,
):
    """ViewSet for Crop model providing CRUD operations.
    
    Provides list, create, retrieve, update, and delete operations
    for crops and varieties.
    
    Attributes:
        queryset: All Crop objects ordered by name and variety
        serializer_class: CropSerializer for serialization
    """
    queryset = (
        Crop.objects
        .select_related('supplier', 'image_file', 'source_public_crop', 'crop_species')
        .prefetch_related('crop_species__translations')
    )
    serializer_class = CropSerializer
    save_resource = 'crop'
    include_field_errors = True

    # Actions reachable with a project-bound API token (see
    # farm/agent_api/permissions.py). `destroy` and `undelete` additionally
    # require the dedicated delete scope.
    api_token_actions = {
        'list',
        'retrieve',
        'create',
        'update',
        'partial_update',
        'map_plant_health',
        'destroy',
        'delete_preview',
        'duplicate_check',
        'seed_rate_constraints',
        'history',
        # Safe to opt in: the contribution policy reviews every group of an
        # ordinary token-authenticated publish, whatever the owner's trust,
        # so it is queued and never live (farm/services/
        # public_crop_contribution_policy.py). Only a superuser's opted-in
        # direct-edit token publishes live (#1650).
        'publish_public',
        'undelete',
    }
    api_token_delete_actions = {'destroy', 'undelete'}
    # Library sync for a token whose superuser owner opted it into direct
    # library edits (#1650); ordinary tokens keep using publish_public.
    api_token_library_admin_actions = {'public_sync', 'public_update', 'publish_public_preview'}

    @extend_schema(request=CropPlantHealthMappingSerializer, responses={200: CropSerializer})
    @action(detail=True, methods=['post'], url_path='plant-health/mappings')
    def map_plant_health(self, request: Request, pk=None) -> Response:
        crop = self.get_object()
        serializer = CropPlantHealthMappingSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            try:
                map_crop_plant_health(crop, **serializer.validated_data)
            except ModelValidationError as error:
                return api_error_response(
                    code='plant_health_mapping_invalid',
                    detail='Review the selected catalogue mapping.',
                    status_code=status.HTTP_400_BAD_REQUEST, errors={'mappings': error.messages},
                )
            self._set_latest_revision_actor(crop)
            return Response(self.get_serializer(self.get_queryset().get(pk=crop.pk)).data)

    def _set_latest_revision_actor(self, crop: Crop) -> None:
        actor_label = _current_actor_label(self.request)
        if not actor_label:
            return
        latest_revision = (
            EntityRevision.objects
            .filter(project_id=crop.project_id, entity_type='crop', object_id=crop.pk)
            .order_by('-id')
            .first()
        )
        if latest_revision and not latest_revision.user_name:
            latest_revision.user_name = actor_label[:150]
            latest_revision.save(update_fields=['user_name'])

    def _crop_group_q(self, crop: Crop) -> Q:
        return crop_group_query(crop)

    def _active_crop_group(self, crop: Crop):
        return (
            Crop.objects
            .filter(self._crop_group_q(crop))
            .select_related('crop_species')
            .order_by('id')
        )

    def _crops_affected_by_delete(self, crop: Crop) -> list[Crop]:
        return crops_affected_by_delete(crop, list(self._active_crop_group(crop)))

    _SINGLE_DELETE_TOKEN_SALT = 'farm.crop_single_delete.preview'

    @classmethod
    def _single_delete_preview_token(
        cls,
        project_id: int,
        actor_id: int,
        crop_id: int,
        affected_ids: list[int],
    ) -> str:
        payload = [project_id, actor_id, crop_id, sorted(affected_ids)]
        digest = sha256(
            json.dumps(payload, separators=(',', ':')).encode(),
        ).hexdigest()
        return Signer(salt=cls._SINGLE_DELETE_TOKEN_SALT).sign(digest)

    def _delete_preview_actor_id(self, request: Request) -> int:
        user = getattr(request, 'user', None)
        return int(user.pk) if user is not None and getattr(user, 'pk', None) else 0

    def _delete_preview_payload(self, crop: Crop) -> dict[str, object]:
        group = list(self._active_crop_group(crop))
        affected_crops = crops_affected_by_delete(crop, group)
        affected_ids = [affected.id for affected in affected_crops]
        varieties = [
            {
                'id': affected.id,
                'name': affected.variety or affected.name,
            }
            for affected in affected_crops
            if affected.variety_normalized is not None
        ]
        general_count = sum(candidate.variety_normalized is None for candidate in group)
        kept_varieties = [
            candidate for candidate in group
            if candidate.variety_normalized is not None and candidate.id not in affected_ids
        ]
        successor = successor_general_crop(crop, group) if kept_varieties else None
        planning_data_count = (
            PlantingPlan.objects
            .filter(project_id=crop.project_id, crop_id__in=affected_ids)
            .count()
        )
        actor_id = self._delete_preview_actor_id(self.request)
        return {
            'crop_ids': affected_ids,
            'ambiguous_general_group': general_count > 1,
            'varieties': varieties,
            'variety_count': len(varieties),
            'kept_variety_count': len(kept_varieties) if crop.variety_normalized is None else 0,
            'inheritance_source': (
                {'id': successor.id, 'name': successor.name} if successor is not None else None
            ),
            'inherited_values_change': successor is not None and inherited_values_change(
                crop, successor, kept_varieties,
            ),
            'planning_data_count': planning_data_count,
            'deletes_general_crop': crop.variety_normalized is None,
            'group_without_general': crop.variety_normalized is not None and not general_count,
            'preview_token': self._single_delete_preview_token(
                crop.project_id, actor_id, crop.id, affected_ids,
            ),
        }

    def is_library_write(self, request: Request) -> bool:
        """Publishing and every push draw on the library write scope (#2376).

        The push while linking counts too once it can publish live (#2419).
        """
        if self.action == 'publish_public':
            return True
        data = request.data if isinstance(request.data, Mapping) else {}
        push_actions = (
            {'public_sync', 'link_public_crop'} if contributor_trust_enabled() else {'public_sync'}
        )
        if self.action not in push_actions or data.get('preview_only') is True:
            return False
        return bool(_request_field_list(data.get('push_fields', [])))

    def perform_create(self, serializer):
        with revision_actor(self.request.user):
            instance = serializer.save(project=self.request.active_project)
        self._set_latest_revision_actor(instance)
        auto_general_crop = getattr(instance, '_auto_general_crop', None)
        if auto_general_crop is not None:
            self._set_latest_revision_actor(auto_general_crop)

    def get_serializer_class(self):
        if is_compact_list_request(self.request, self.action):
            return CompactCropSerializer
        return super().get_serializer_class()

    def _project_crops(self, include_deleted: bool) -> QuerySet[Crop]:
        manager = Crop.all_objects if include_deleted else Crop.objects
        return manager.filter(project=self.request.active_project)

    def _compact_list_queryset(self, include_deleted: bool) -> QuerySet[Crop]:
        """The rows of a compact list: only the relations its serializer reads."""
        return (
            self._project_crops(include_deleted)
            .select_related('crop_species')
            .prefetch_related('crop_species__translations')
        )

    def get_queryset(self):
        include_deleted = self.request.query_params.get('include_deleted') in {'1', 'true', 'True'}
        if is_compact_list_request(self.request, self.action):
            return self._filter_by_search(
                self._compact_list_queryset(include_deleted), include_deleted,
            )
        owned_public_crops_prefetch = Prefetch(
            'published_public_crops',
            # `crop_species` is read per row by the serializer's
            # `public_crop_species_pending` flag; without it every owned entry
            # costs one extra query.
            queryset=PublicCrop.objects.filter(
                status=PublicCrop.STATUS_PUBLISHED,
                created_by=self.request.user,
            ).select_related('crop_species').order_by('-updated_at', '-id'),
            to_attr='_prefetched_owned_public_crops',
        )
        user = getattr(self.request, 'user', None)
        if user is not None and user.is_authenticated:
            pending_new_publish_expr = Exists(PublicCropChangeProposal.objects.filter(
                proposed_by=user,
                status=PublicCropChangeProposal.STATUS_PENDING,
                kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
                source_crop_id=OuterRef('pk'),
            ))
        else:
            pending_new_publish_expr = Value(False, output_field=BooleanField())
        queryset = (
            self._project_crops(include_deleted)
            .annotate(
                _recorded_file_import=Exists(EntityRevision.objects.filter(
                    project_id=OuterRef('project_id'), object_id=OuterRef('pk'), entity_type='crop',
                    action=EntityRevision.ACTION_CREATED,
                    batch_operation__operation_type=BatchOperation.TYPE_CROP_IMPORT,
                )),
                _has_pending_new_publish=pending_new_publish_expr,
            )
            .select_related(
                'supplier', 'image_file', 'source_public_crop',
                'source_public_crop__crop_species', 'crop_species', 'derived_from_public_crop',
            )
            .prefetch_related(
                'supplier_data__supplier',
                'seed_packages',
                'crop_species__translations',
                'source_public_crop__crop_species__translations',
                'source_public_crop__translations',
                owned_public_crops_prefetch,
            )
        )
        return self._filter_by_search(queryset, include_deleted)

    def _filter_by_search(
        self, queryset: QuerySet[Crop], include_deleted: bool,
    ) -> QuerySet[Crop]:
        """Apply the list's ``q`` search; detail and write actions are never narrowed."""
        query = (self.request.query_params.get('q') or '').strip()
        if self.action != 'list' or not query:
            return queryset
        matching_ids = matching_crop_ids(self._project_crops(include_deleted), query)
        return queryset.filter(pk__in=matching_ids)

    @extend_schema(
        parameters=[
            OpenApiParameter('name', OpenApiTypes.STR, description='Crop (Kultur) name to check.'),
            OpenApiParameter(
                'variety',
                OpenApiTypes.STR,
                description='Sorte; omit or leave empty for a general crop.',
            ),
            OpenApiParameter(
                'exclude_id',
                OpenApiTypes.INT,
                description='Crop id to ignore (the row being edited).',
            ),
        ],
        responses=CropDuplicateCheckSerializer,
    )
    @action(detail=False, methods=['get'], url_path='duplicate-check')
    def duplicate_check(self, request):
        """Check whether a crop identity already exists in the active project."""
        from farm.utils import normalize_text

        normalized_name = normalize_text(request.query_params.get('name'))
        normalized_variety = normalize_text(request.query_params.get('variety'))
        if not normalized_name:
            return Response({'exists': False})

        queryset = self.get_queryset()
        exclude_id = _optional_integer(request.query_params.get('exclude_id'))
        if exclude_id is not None:
            queryset = queryset.exclude(pk=exclude_id)

        name_queryset = queryset.filter(name_normalized=normalized_name)
        identity_queryset = name_queryset.filter(variety_normalized=normalized_variety)
        # `name_exists` drives the "a general crop with this name already
        # exists" warning for crop creation, which mirrors what
        # `unique_general_crop_name_per_project` actually forbids — a
        # varietyless row with this name. It must not fire just because
        # variety-only rows (no general entry) happen to share the name, or
        # creating a general crop over an existing variety-only group
        # (see the cascade-delete "group without general" case) would be
        # blocked even though the backend allows it.
        general_name_queryset = name_queryset.filter(
            Q(variety_normalized__isnull=True) | Q(variety_normalized='')
        )

        return Response({
            'exists': identity_queryset.exists(),
            'name_exists': general_name_queryset.exists(),
        })

    @extend_schema(responses=SeedRateConstraintsSerializer)
    @action(detail=False, methods=['get'], url_path='seed-rate-constraints')
    def seed_rate_constraints(self, request):
        """Return backend-owned seed-rate value constraints for crop forms."""
        return Response({'units': seed_rate_unit_constraints_payload()})

    @action(detail=False, methods=['post'], url_path='import/preview')
    def import_preview(self, request: Request) -> Response:
        """Report per row whether importing it would create or update a crop."""
        project_error = self._import_project_error(request)
        if project_error is not None:
            return project_error
        rows = request.data
        known_names = []
        prior_companion_plan = {}
        if isinstance(rows, dict) and 'items' in rows:
            known_names = rows.get('known_crop_names', [])
            prior_companion_plan = rows.get('prior_companion_plan', {})
            rows = rows['items']
        if not isinstance(rows, list):
            return api_error_response(
                code='invalid_crop_import_payload',
                detail='Request body must be an array of crop objects.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if (refusal := too_many_rows_response(rows)) is not None:
            return refusal

        if not isinstance(known_names, list) or any(
            not isinstance(name, str) for name in known_names
        ):
            return api_error_response(
                code='invalid_crop_import_context',
                detail='Known crop names must be an array of strings.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        language = note_language(
            {'request': request}, request.query_params.get('companion_note_language'),
        )
        if not isinstance(prior_companion_plan, dict) or any(
            not isinstance(pair, list) or len(pair) != 2 or pair[0] not in KINDS
            for pair in prior_companion_plan.values()
        ):
            raise serializers.ValidationError({
                'prior_companion_plan': 'Invalid prior companion plan.',
            })
        # This context is for display only. Apply derives its own plan.
        prior_companion_plan = {
            key: (kind, validate_notes(notes))
            for key, (kind, notes) in prior_companion_plan.items()
        }
        companion_plan = {}
        try:
            with project_import_slot(request.active_project.pk):
                results = preview_crop_import(
                    request.active_project, rows, known_names=known_names,
                    companion_note_language=language,
                    companion_plan=ChainMap(companion_plan, prior_companion_plan),
                )
        except ImportInProgress:
            return import_in_progress_response()
        return Response(
            {
                'results': results,
                'companion_plan': companion_plan,
                'crop_capacity': crop_capacity(request.active_project.pk),
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=['post'], url_path='import/apply')
    def import_apply(self, request: Request) -> Response:
        """Create the new crops and, when confirmed, update the matching ones."""
        project_error = self._import_project_error(request)
        if project_error is not None:
            return project_error
        if not isinstance(request.data, dict):
            return api_error_response(
                code='invalid_crop_import_payload',
                detail='Request body must be an object.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        items = request.data.get('items', [])
        if not isinstance(items, list):
            return api_error_response(
                code='invalid_crop_import_items',
                detail='Items must be an array of crop objects.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if (refusal := too_many_rows_response(items)) is not None:
            return refusal

        phase = request.data.get('phase')
        if phase not in (None, 'crops', 'companions', 'finalize'):
            return api_error_response(
                code='invalid_crop_import_phase',
                detail='Unknown import phase.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        language = note_language({'request': request}, request.data.get('companion_note_language'))
        if phase == 'finalize' and items:
            return api_error_response(
                code="invalid_crop_import_items",
                detail="Finalization does not accept crop rows.",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        from farm.history.import_operations import ImportOperationConflict, execute_import_request

        try:
            with project_import_slot(request.active_project.pk), revision_actor(request.user):
                summary = execute_import_request(
                    request.active_project,
                    request_id=request.data.get("import_operation_id"),
                    actor_id=request.user.pk,
                    actor_label=_current_actor_label(request),
                    phase=phase,
                    run=lambda: self._apply_import_phase(request, items, phase, language),
                )
        except ImportInProgress:
            return import_in_progress_response()
        except ImportOperationConflict:
            return api_error_response(
                code="crop_import_operation_unavailable",
                detail=(
                    "This import operation is unavailable. "
                    "Inspect the saved crops before starting another import."
                ),
                status_code=status.HTTP_409_CONFLICT,
            )
        return Response(summary, status=status.HTTP_200_OK)

    @staticmethod
    def _apply_import_phase(
        request: Request, items: list, phase: str | None, language: str
    ) -> dict:
        from farm.history.import_operations import current_import_pair_plan

        if phase == "companions":
            summary = apply_crop_import_companions(
                request.active_project,
                items,
                language=language,
                replace_notes=request.data.get("replace_companion_notes") is True,
            )
            return summary
        if phase == "finalize":
            link_free_text_companions(request.active_project.pk)
            return {
                "created_count": 0,
                "updated_count": 0,
                "skipped_count": 0,
                "duplicate_count": 0,
                "errors": [],
                "results": [],
            }
        summary = apply_crop_import(
            request.active_project,
            items,
            confirm_updates=request.data.get("confirm_updates", False),
            companion_note_language=language,
            replace_companion_notes=request.data.get("replace_companion_notes") is True,
            defer_companions=phase == "crops",
            planned_companion_pairs=current_import_pair_plan() if phase == "crops" else None,
        )
        return summary

    @staticmethod
    def _import_project_error(request: Request) -> Response | None:
        if isinstance(request.data, dict) and 'expected_project_id' in request.data:
            expected = request.data['expected_project_id']
            if type(expected) is not int or expected != request.active_project.pk:
                return api_error_response(
                    code='crop_import_project_changed',
                    detail=(
                        'The active project changed. Restart the import in the intended project.'
                    ),
                    status_code=status.HTTP_409_CONFLICT,
                )
        return None

    def _single_delete_guard_error(
        self,
        request: Request,
        crop: Crop,
        affected_ids: list[int],
    ) -> Response | None:
        raw_token = request.query_params.get('preview_token')
        if raw_token is not None:
            try:
                Signer(salt=self._SINGLE_DELETE_TOKEN_SALT).unsign(raw_token)
            except BadSignature:
                return self._delete_preview_changed_response(crop)
            actor_id = self._delete_preview_actor_id(request)
            expected_token = self._single_delete_preview_token(
                crop.project_id, actor_id, crop.id, affected_ids,
            )
            if not constant_time_compare(expected_token, raw_token):
                return self._delete_preview_changed_response(crop)
            return None

        raw_expected_ids = request.query_params.get('expected_crop_ids')
        if raw_expected_ids is None:
            return None
        try:
            expected_ids = {
                int(part.strip())
                for part in raw_expected_ids.split(',')
                if part.strip()
            }
        except ValueError:
            return self._delete_preview_changed_response(crop)
        if not expected_ids or not set(affected_ids).issubset(expected_ids):
            return self._delete_preview_changed_response(crop)
        return None

    def _delete_preview_changed_response(self, crop: Crop) -> Response:
        return api_error_response(
            code='crop_delete_preview_changed',
            detail=(
                'The crops affected by this deletion changed since the preview. '
                'Review the updated preview before confirming.'
            ),
            status_code=status.HTTP_409_CONFLICT,
            preview=self._delete_preview_payload(crop),
        )

    def destroy(self, request, *args, **kwargs):
        with crop_identity_write(request.active_project.pk):
            crop = self.get_object()
            if crop.deleted_at is not None:
                return Response(status=status.HTTP_204_NO_CONTENT)
            affected_crops = self._crops_affected_by_delete(crop)
            affected_ids = [affected.id for affected in affected_crops]
            if (guard_error := self._single_delete_guard_error(
                request, crop, affected_ids,
            )) is not None:
                return guard_error
            deleted_at = timezone.now()
            for affected_crop in affected_crops:
                affected_crop.deleted_at = deleted_at
                affected_crop._history_action = EntityRevision.ACTION_DELETED
                affected_crop.save(update_fields=['deleted_at', 'updated_at'])
                self._set_latest_revision_actor(affected_crop)

        return Response(status=status.HTTP_204_NO_CONTENT)

    @extend_schema(responses=CropDeletePreviewSerializer)
    @action(detail=True, methods=['get'], url_path='delete-preview')
    def delete_preview(self, request, pk=None):
        crop = self.get_object()
        return Response(self._delete_preview_payload(crop), status=status.HTTP_200_OK)

    @extend_schema(request=None)
    @action(detail=True, methods=['post'], url_path='undelete')
    def undelete(self, request, pk=None):
        with crop_identity_write(request.active_project.pk):
            crop = get_object_or_404(
                Crop.all_objects.filter(project=request.active_project),
                pk=pk,
            )
            deleted_at = crop.deleted_at
            crops_to_restore = [crop]
            if deleted_at is not None:
                crops_to_restore = list(
                    Crop.all_objects
                    .filter(self._crop_group_q(crop), deleted_at=deleted_at)
                    .order_by('id')
                )
            crops_to_restore.sort(key=lambda item: (bool(item.variety_normalized), item.id))
            for restored_crop in crops_to_restore:
                restored_crop.deleted_at = None
                validate_crop_identity(restored_crop, restored_from=deleted_at)
                restored_crop._history_action = EntityRevision.ACTION_RESTORED
                update_fields = ['deleted_at', 'updated_at']
                if restored_crop.variety_normalized and restored_crop.general_crop_id is None:
                    from farm.services.crop_inheritance import find_general_crop_for_variety

                    general = find_general_crop_for_variety(
                        restored_crop.project_id,
                        crop_species_id=restored_crop.crop_species_id,
                        name_normalized=restored_crop.name_normalized,
                        exclude_pk=restored_crop.pk,
                    )
                    if general is not None:
                        restored_crop.general_crop_id = general.pk
                        update_fields.append('general_crop')
                restored_crop.save(update_fields=update_fields)
                self._set_latest_revision_actor(restored_crop)
        crop.refresh_from_db()
        return Response(self.get_serializer(crop).data, status=status.HTTP_200_OK)

    def perform_update(self, serializer):
        with crop_identity_write(serializer.instance.project_id):
            # Another rename can commit between DRF loading the crop and this lock.
            instance = self.get_object()
            serializer.instance = instance
            old_name = instance.name
            source_group = self._crop_group_q(instance)
            requested_name = serializer.validated_data.get('name', old_name)
            self._validate_crop_group_rename(instance, requested_name)
            updated = serializer.save()
            self._set_latest_revision_actor(updated)
            auto_general_crop = getattr(updated, '_auto_general_crop', None)
            if auto_general_crop is not None:
                self._set_latest_revision_actor(auto_general_crop)
            if updated.name != old_name:
                self._rename_sibling_crops(updated, source_group)

    def _has_ambiguous_general_group(self, crop: Crop) -> bool:
        return self._active_crop_group(crop).filter(variety_normalized__isnull=True).count() > 1

    def _validate_crop_group_rename(self, instance: Crop, name: str) -> None:
        from farm.utils import normalize_text

        normalized_name = normalize_text(name)
        if normalized_name == instance.name_normalized:
            return
        if self._has_ambiguous_general_group(instance):
            raise CropNameConflict()
        conflict = (
            Crop.objects.filter(project_id=instance.project_id, name_normalized=normalized_name)
            .filter(Q(variety_normalized__isnull=True) | Q(variety_normalized=''))
            .exclude(self._crop_group_q(instance))
            .exists()
        )
        if conflict:
            raise CropNameConflict()

    def _rename_sibling_crops(self, updated: Crop, source_group: Q) -> None:
        """Cascade a Crop's name change to its crop siblings.

        A "crop" has no dedicated table - it's just every Crop row that
        shares a name (or crop_species), grouped the same way the frontend's
        `getCropSpeciesKey` does. Without this, renaming one variety's own
        row leaves its siblings behind under the old name, which visually
        looks like a brand new crop was created instead of a rename.
        """
        for sibling in Crop.objects.filter(source_group).exclude(pk=updated.pk):
            sibling.name = updated.name
            validate_crop_identity(sibling)
            sibling.save(update_fields=['name', 'name_normalized', 'updated_at'])

    @extend_schema(request=CropColorResetSerializer, responses={200: OpenApiTypes.OBJECT})
    @action(detail=False, methods=['post'], url_path='reset-colors')
    def reset_colors(self, request):
        serializer = CropColorResetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        project_id = request.active_project.pk
        if data['expected_project_id'] != project_id:
            return _crop_color_reset_conflict()
        try:
            return Response(reset_variety_colors(project_id, data['crops'], request.user))
        except CropColorResetConflict:
            return _crop_color_reset_conflict()

    @extend_schema(request=CropColorUndoSerializer, responses={200: OpenApiTypes.OBJECT})
    @action(detail=False, methods=['post'], url_path='undo-color-reset')
    def undo_color_reset(self, request):
        serializer = CropColorUndoSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        project_id = request.active_project.pk
        if data['expected_project_id'] != project_id:
            return _crop_color_reset_conflict()
        try:
            count = undo_variety_color_reset(project_id, data['undo_token'], request.user)
        except CropColorResetConflict:
            return _crop_color_reset_conflict()
        return Response({'updated_count': count})

    @extend_schema(responses=CropHistoryEntrySerializer(many=True))
    @action(detail=True, methods=['get'], url_path='history')
    def history(self, request, pk=None):
        crop = self.get_object()
        since = timezone.now() - timedelta(days=30)
        rows = list(
            EntityRevision.objects
            .filter(project_id=crop.project_id, entity_type='crop', object_id=crop.pk, created_at__gte=since)
            .order_by('-created_at')
        )
        payload = build_crop_history_payload(
            rows, hide_member_emails=get_request_api_token(request) is not None,
        )
        return Response(CropHistoryEntrySerializer(payload, many=True).data)

    @action(detail=True, methods=['post'], url_path='restore')
    def restore(self, request, pk=None):
        lookup_value = self.kwargs.get(self.lookup_field, pk)
        crop = get_object_or_404(
            Crop.all_objects.filter(project=request.active_project),
            pk=lookup_value,
        )
        serializer = CropRestoreSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        revision_id = serializer.validated_data['history_id']

        revision = get_object_or_404(
            EntityRevision.objects.filter(project_id=crop.project_id, entity_type='crop', object_id=crop.pk),
            id=revision_id,
        )
        restore_crop_from_revision(crop, revision)
        self._set_latest_revision_actor(crop)

        return Response(self.get_serializer(crop).data, status=status.HTTP_200_OK)

    @staticmethod
    def _parse_publish_field_updates(raw_updates: object, crop: Crop) -> dict[str, Any]:
        if raw_updates is None:
            return {}
        if not isinstance(raw_updates, Mapping):
            raise serializers.ValidationError({'field_updates': 'Must be an object.'})
        serializer = PublishFieldUpdatesSerializer(data=raw_updates)
        serializer.is_valid(raise_exception=True)
        updates = dict(serializer.validated_data)
        if not updates:
            return {}
        is_perennial = resolve_crop_planning_type(crop) == PERENNIAL
        if not is_perennial and (
            updates.get('annual_harvest_window')
            or updates.get('standing_time_years') is not None
        ):
            raise serializers.ValidationError({
                'field_updates': (
                    'Perennial timing fields apply only to crops planned as perennial plantings.'
                ),
            })
        return updates

    def _apply_publish_field_updates(
        self,
        request: Request,
        crop: Crop,
        field_updates: dict[str, Any],
    ) -> Response | None:
        if not field_updates:
            return None
        expected_raw = request.data.get('expected_updated_at')
        with crop_identity_write(crop.project_id):
            locked = (
                Crop.objects.select_for_update()
                .filter(pk=crop.pk, project_id=crop.project_id)
                .first()
            )
            if locked is None:
                return api_error_response(
                    code='crop_changed',
                    detail=(
                        'This crop changed since the dialog opened. '
                        'Review it again before publishing.'
                    ),
                    status_code=status.HTTP_409_CONFLICT,
                )
            if expected_raw:
                expected = (
                    parse_datetime(expected_raw) if isinstance(expected_raw, str) else None
                )
                if expected != locked.updated_at:
                    return api_error_response(
                        code='crop_changed',
                        detail=(
                            'This crop changed since the dialog opened. '
                            'Review it again before publishing.'
                        ),
                        status_code=status.HTTP_409_CONFLICT,
                    )
            crop_serializer = self.get_serializer(locked, data=field_updates, partial=True)
            crop_serializer.is_valid(raise_exception=True)
            crop_serializer.save()
            self._set_latest_revision_actor(locked)
        crop.refresh_from_db()
        return None

    def _resolve_variety_parent_decision(self, request: Request) -> dict[str, Any] | None:
        if 'variety_parent' not in request.data:
            return None
        parent_serializer = VarietyParentPublicationSerializer(
            data=request.data['variety_parent'],
        )
        parent_serializer.is_valid(raise_exception=True)
        parent_decision = parent_serializer.validated_data
        parent_id = parent_decision['crop_id']
        staged_versions = getattr(request, '_staged_crop_versions', {})
        if staged_versions.get(parent_id) == parent_decision['expected_updated_at']:
            mapped_parent = get_object_or_404(self.get_queryset(), pk=parent_id)
            parent_decision['expected_updated_at'] = mapped_parent.updated_at.isoformat()
        return parent_decision

    @extend_schema(
        request=PublishPublicRequestSerializer,
        responses={
            200: PublishPublicResponseSerializer,
            201: PublishPublicResponseSerializer,
            202: OpenApiResponse(
                PublishPublicResponseSerializer,
                description='Queued for moderation. Always the outcome for API tokens.',
            ),
            400: ApiErrorSerializer,
            409: ApiErrorSerializer,
            429: ApiErrorSerializer,
        },
    )
    @action(detail=True, methods=['post'], url_path='publish-public')
    @with_staged_health_mappings()
    def publish_public(self, request, pk=None):
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        crop = self.get_object()
        publish_as_general = _request_boolean(request.data.get('publish_as_general'))
        field_updates = self._parse_publish_field_updates(request.data.get('field_updates'), crop)
        parent_decision = self._resolve_variety_parent_decision(request)
        selection_serializer = CoPublishedVarietySerializer(
            data=request.data.get('varieties', []), many=True,
        )
        selection_serializer.is_valid(raise_exception=True)
        selection = selection_serializer.validated_data
        crop_species_id = _optional_integer(request.data.get('crop_species_id'))
        if not selection:
            with transaction.atomic():
                if (conflict := self._apply_publish_field_updates(request, crop, field_updates)):
                    return conflict
                response = self._publish_crop_response(
                    request, crop, crop_species_id, publish_as_general,
                    parent_decision=parent_decision,
                )
                if response.status_code >= 400:
                    transaction.set_rollback(True)
                return response
        if (
            not publish_as_general or is_variety_crop(crop)
            or len({row['crop_id'] for row in selection}) != len(selection)
        ):
            return api_error_response(
                code='invalid_copublished_varieties',
                detail='Choose distinct varieties of the general crop being published.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        with crop_identity_write(crop.project_id):
            if (conflict := self._apply_publish_field_updates(request, crop, field_updates)):
                return conflict
            selected_varieties = self._resolve_copublished_varieties(request, crop, selection)
            response = self._publish_crop_response(
                request, crop, crop_species_id, publish_as_general, parent_decision=parent_decision,
            )
            if response.status_code >= 400:
                transaction.set_rollback(True)
                return response
            entry = response.data.get('public_crop')
            pending_parent_id = None
            if entry is None:
                pending_parent_id = response.data['change_proposal']['public_crop']
                entry = PublicCrop.objects.values('crop_species').get(pk=pending_parent_id)
            batches = self._publish_selected_varieties(
                request, selected_varieties, entry['crop_species'], pending_parent_id,
            )
            if isinstance(batches, Response):
                transaction.set_rollback(True)
                return batches
            response.data['varieties'] = batches
            return response

    def _resolve_copublished_varieties(self, request, general, selection):
        selected = []
        staged_versions = getattr(request, '_staged_crop_versions', {})
        for item in selection:
            variety = get_object_or_404(self.get_queryset(), pk=item['crop_id'])
            self.check_object_permissions(request, variety)
            parent = find_variety_publication_parent(variety)
            original_updated_at = (
                parse_datetime(staged_versions[variety.pk])
                if variety.pk in staged_versions else variety.updated_at
            )
            if (
                parent is None or parent.pk != general.pk or variety.source_public_crop_id
                or original_updated_at != item['expected_updated_at']
            ):
                raise VarietyPublicationParentConflict(
                    'copublished_variety_changed',
                    'A selected variety changed. Review the selections again.',
                )
            selected.append((variety, item))
        return selected

    def _publish_selected_varieties(self, request, selection, species_id, pending_parent_id):
        result = {'published': 0, 'linked': 0, 'pending_moderation': 0}
        for variety, item in selection:
            variety.refresh_from_db()
            if item['public_crop_id'] is not None:
                entry = PublicCrop.objects.select_for_update().filter(
                    pk=item['public_crop_id'], crop_species_id=species_id,
                    status=PublicCrop.STATUS_PUBLISHED,
                ).first()
                if (
                    entry is None or not entry.variety_normalized
                    or entry.version != item['base_version']
                    or not (
                        entry.variety_normalized == normalize_identity_value(variety.variety)
                        or matched_trade_name(entry, variety.variety)
                    )
                ):
                    raise VarietyPublicationParentConflict(
                        'copublished_variety_changed',
                        'A selected library variety changed. Review the selections again.',
                    )
                link_project_crop_to_public_reference(
                    crop=variety, public_crop=entry, base_version=item['base_version'],
                    user=request.user,
                )
                result['linked'] += 1
                continue
            response = self._publish_crop_response(
                request, variety, species_id, False, pending_parent_id=pending_parent_id,
            )
            if response.status_code >= 400:
                response.data['variety'] = variety.variety
                return response
            key = (
                'pending_moderation' if response.status_code == status.HTTP_202_ACCEPTED
                else 'published'
            )
            result[key] += 1
        return result

    @staticmethod
    def _pending_queue_limit_response() -> Response:
        return api_error_response(
            code='pending_proposal_limit_exceeded',
            detail='Too many contributions are already awaiting moderation for this account.',
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )

    @staticmethod
    def _has_active_pending_proposal_for_crop(user, crop: Crop) -> bool:
        pending_filter = Q(
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            source_crop=crop,
        )
        if crop.source_public_crop_id:
            pending_filter |= Q(
                kind=PublicCropChangeProposal.KIND_EDIT,
                public_crop_id=crop.source_public_crop_id,
            )
        return PublicCropChangeProposal.objects.filter(
            proposed_by=user,
            status=PublicCropChangeProposal.STATUS_PENDING,
        ).filter(pending_filter).exists()

    @classmethod
    def _pending_limit_error_for_publish(
        cls, user, crop: Crop, *, moderated: bool,
    ) -> Response | None:
        if (
            not moderated
            or not pending_limit_exceeded_for_user(user)
            or cls._has_active_pending_proposal_for_crop(user, crop)
        ):
            return None
        return cls._pending_queue_limit_response()

    def _publish_crop_response(
        self, request, crop, crop_species_id, publish_as_general, *,
        parent_decision=None, pending_parent_id=None,
    ):
        has_library_consent = has_accepted_current(
            request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
        )
        policy = resolve_contribution_policy(request)
        if (disabled := library_contributions_disabled_response(policy)) is not None:
            return disabled
        moderated = policy.reviews_everything
        # A full pending queue (#2376) blocks every reviewable contribution
        # early, before a mixed submission could publish its live part.
        if (error := self._crop_publication_precondition_error(
            request, crop, has_library_consent, moderated=not policy.publishes_everything,
        )) is not None:
            return error
        origin_api, origin_declared_agent = describe_contribution_origin(request)
        proposal_reason = str(request.data.get('proposal_reason') or '').strip()[:200]
        proposed_provenance = request.data.get('proposed_provenance')
        try:
            public_crop, duplicates, operation = publish_crop_to_public_library(
                crop=crop,
                user=request.user,
                crop_species_id=crop_species_id,
                original_language_code=request.data.get('original_language_code'),
                publish_as_general=publish_as_general,
                require_moderation=moderated,
                companion_note_language=note_language({'request': request}),
                parent_decision=parent_decision,
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                pending_parent_id=pending_parent_id,
                proposal_reason=proposal_reason,
                proposed_provenance=proposed_provenance,
                contribution_policy=policy,
            )
        except (
            PendingProposalLimitExceededError,
            PublicCropPublishingValidationError,
            PublicCropLinkUnavailableError,
            PublicCropUpdateBlockedError,
            PublicCropEditConflictError,
            LibraryPinnedFieldsError,
            PublicCropPermissionError,
            PublicCropSyncFieldsError,
            DuplicatePublicCropError,
        ) as error:
            return self._publish_crop_error_response(error)
        if not has_library_consent:
            record_acceptance(request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)

        if operation in ('pending_moderation', 'pending_moderation_edit'):
            return self._pending_crop_publication_response(
                request, crop, public_crop, duplicates, operation,
                publish_as_general=publish_as_general,
                proposal_reason=proposal_reason,
                proposed_provenance=proposed_provenance,
            )

        serializer = PublicCropSerializer(public_crop, context={'request': request})
        response_status = (
            status.HTTP_201_CREATED
            if operation == 'created'
            else status.HTTP_200_OK
        )
        # A new variety published live can carry the reviewed half of its values (#2419).
        submission = getattr(public_crop, '_pending_proposal_result', None)
        proposal = submission.proposal if submission is not None else None
        outcome = getattr(public_crop, '_contribution_outcome', None)
        return Response({
            'operation': operation,
            'public_crop': serializer.data,
            'duplicates': self._serialize_duplicates(duplicates),
            'proposal_outcome': submission.outcome if submission is not None else None,
            'change_proposal': (
                PublicCropChangeProposalSerializer(proposal).data if proposal else None
            ),
            'contribution': outcome.as_payload(proposal) if outcome is not None else None,
        }, status=response_status)

    def _publish_crop_error_response(self, error: Exception) -> Response:
        if isinstance(error, PendingProposalLimitExceededError):
            return self._pending_queue_limit_response()
        if isinstance(error, PublicCropPublishingValidationError):
            return api_error_response(
                code='public_crop_publishing_checks_failed',
                detail='Public crop publishing checks failed.',
                status_code=status.HTTP_400_BAD_REQUEST,
                checks=self._serialize_publishing_check_result(error.check_result),
            )
        if isinstance(error, PublicCropLinkUnavailableError):
            return self._link_unavailable_response(error)
        if isinstance(error, PublicCropUpdateBlockedError):
            return api_error_response(
                code='public_crop_update_blocked',
                detail='The public entry has a newer version this copy has not taken over.',
                status_code=status.HTTP_409_CONFLICT,
                reason=error.reason,
            )
        if isinstance(error, PublicCropSyncFieldsError):
            return _invalid_sync_fields_response(error.fields, code=error.code)
        if isinstance(error, DuplicatePublicCropError):
            return api_error_response(
                code='duplicate_public_crop',
                detail='A similar public crop already exists.',
                status_code=status.HTTP_409_CONFLICT,
                duplicates=self._serialize_duplicates(error.duplicates),
                normalized_identity=error.normalized_identity,
            )
        return self._public_sync_error_response(error)

    @classmethod
    def _crop_publication_precondition_error(
        cls, request, crop, has_library_consent, *, moderated: bool = False,
    ):
        if not crop.name.strip():
            return api_error_response(
                code='crop_name_required',
                detail='Name is required for publishing.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        accepted_library_terms = request.data.get('accepted_public_library_terms') is True
        if not has_library_consent and not accepted_library_terms:
            return api_error_response(
                code='public_library_terms_required',
                detail='Public library contribution terms must be accepted before publishing.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return cls._pending_limit_error_for_publish(request.user, crop, moderated=moderated)

    def _pending_crop_publication_response(
        self, request, crop, public_crop, duplicates, operation, *,
        publish_as_general,
        proposal_reason: str = '',
        proposed_provenance: Any = None,
    ):
        origin_api, origin_declared_agent = describe_contribution_origin(request)
        is_edit = operation == 'pending_moderation_edit'
        if is_edit:
            label = format_crop_display_name(public_crop.name, public_crop.variety)
            payload = build_public_crop_payload(
                crop, public_variety=None if publish_as_general else crop.variety,
                companion_note_language=note_language({'request': request}),
                retained_public_crop=public_crop,
            )
            proposed_data = {
                field: value for field, value in payload.items()
                if field in PUBLIC_CROP_PROPOSABLE_FIELDS
                and not (
                    is_species_level_entry(public_crop)
                    and field in VARIETY_ONLY_COPY_FIELDS
                )
            }
            review_fields = getattr(public_crop, '_review_fields', None)
            if review_fields is not None:
                # The policy already published the other groups live (#2419).
                proposed_data = {
                    field: value for field, value in proposed_data.items()
                    if field in review_fields
                }
            if 'notes' in proposed_data:
                review_notes_lang = (
                    normalize_language_code(
                        getattr(public_crop, '_review_notes_language_code', None),
                    )
                    or normalize_language_code(crop.notes_language_code)
                    or normalize_language_code(public_crop.original_language_code)
                )
                if review_notes_lang:
                    proposed_data[NOTES_LANGUAGE_KEY] = review_notes_lang
            synced_version = (
                crop.source_public_version
                if crop.source_public_crop_id == public_crop.id else None
            )
            base_revision = public_crop_proposals.proposal_base_revision(
                public_crop, synced_version,
            )
            summary_text = (
                f'Update awaiting moderation: {label} — {proposal_reason}'
                if proposal_reason else f'Update awaiting moderation: {label}'
            )
            from farm.services.public_crop_provenance import (
                validate_contributor_proposed_provenance,
            )
            from farm.services.public_crops import _provenance_for_fields

            queued_provenance = (
                _provenance_for_fields(
                    validate_contributor_proposed_provenance(proposed_provenance, crop),
                    proposed_data,
                )
                if proposed_provenance else None
            )
            try:
                submission = submit_edit_proposal(
                    public_crop=public_crop,
                    user=request.user,
                    data=proposed_data,
                    summary=summary_text,
                    origin_api=origin_api,
                    origin_declared_agent=origin_declared_agent,
                    source_project=crop.project,
                    source_crop=crop,
                    base_revision=base_revision,
                    proposed_provenance=queued_provenance,
                )
            except PendingProposalLimitExceededError:
                return self._pending_queue_limit_response()
            outcome = getattr(public_crop, '_contribution_outcome', None)
            if submission.outcome == OUTCOME_NO_OP:
                live_only = outcome is not None and outcome.live_contribution is not None
                return Response({
                    'operation': 'updated' if live_only else OUTCOME_NO_OP,
                    'proposal_outcome': OUTCOME_NO_OP,
                    'change_proposal': None,
                    'duplicates': self._serialize_duplicates(duplicates),
                    'contribution': outcome.as_payload(None) if outcome is not None else None,
                }, status=status.HTTP_200_OK)
            if submission.outcome == OUTCOME_WITHDRAWN:
                return Response({
                    'operation': OUTCOME_WITHDRAWN,
                    'proposal_outcome': OUTCOME_WITHDRAWN,
                    'change_proposal': PublicCropChangeProposalSerializer(submission.proposal).data,
                    'duplicates': self._serialize_duplicates(duplicates),
                }, status=status.HTTP_200_OK)
            proposal = submission.proposal
            proposal_outcome = submission.outcome
        else:
            submission = getattr(public_crop, '_pending_proposal_result', None)
            proposal = submission.proposal
            proposal_outcome = submission.outcome
            outcome = getattr(public_crop, '_contribution_outcome', None)
        if outcome is None:
            outcome = ContributionOutcome()
        record_contribution_routing(proposal, outcome.routing, paired=outcome.live_contribution)

        return Response({
            # One operation on the wire: the client's concern is "queued,
            # not live", and it already has `change_proposal.kind`.
            'operation': 'pending_moderation',
            'proposal_outcome': proposal_outcome,
            'change_proposal': PublicCropChangeProposalSerializer(proposal).data,
            'duplicates': self._serialize_duplicates(duplicates),
            'contribution': outcome.as_payload(proposal),
        }, status=status.HTTP_202_ACCEPTED)

    @action(detail=True, methods=['post'], url_path='link-public-crop')
    @with_staged_health_mappings()
    def link_public_crop(self, request: Request, pk: str | None = None) -> Response:
        """Link with explicit pull/share/pin decisions in a single transaction.

        Only explicit `push_fields` publish values, under the same direct-edit
        permission and contribution consent rules as ordinary library sync.
        Omitted decisions preserve legacy private linking behavior.
        """
        return self._apply_public_reference(request, establish_link=True)

    @action(detail=True, methods=['post'], url_path='copy-public-crop')
    def copy_public_crop(self, request: Request, pk: str | None = None) -> Response:
        """Copy confirmed library fields without starting synchronization."""
        if not isinstance(request.data, dict):
            return api_error_response(
                code='invalid_public_crop_confirmation', detail='Request body must be an object.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return self._apply_public_reference(request, establish_link=False)

    def _apply_public_reference(self, request: Request, *, establish_link: bool) -> Response:
        if not isinstance(request.data, dict):
            return api_error_response(
                code='invalid_public_crop_confirmation', detail='Request body must be an object.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        crop = self.get_object()
        public_crop_id = request.data.get('public_crop_id')
        try:
            public_crop_id = int(public_crop_id)
        except (TypeError, ValueError):
            return api_error_response(
                code='public_crop_required',
                detail='A valid public crop ID is required.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        base_version = request.data.get('base_version')
        if base_version is not None and type(base_version) is not int:
            return api_error_response(code='invalid_base_version',
                                      detail='base_version must be an integer.', status_code=400)
        fields = _public_reference_fields(request.data, establish_link=establish_link)
        if fields is None:
            return _invalid_sync_fields_response()
        pull_fields, pin_fields, push_fields = fields
        public_crop = get_object_or_404(
            PublicCrop.objects.filter(status=PublicCrop.STATUS_PUBLISHED),
            pk=public_crop_id,
        )
        has_library_consent = not push_fields or has_accepted_current(
            request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
        )
        policy, error = self._link_push_preconditions(
            request, public_crop, push_fields=push_fields, has_library_consent=has_library_consent,
        )
        if error is not None:
            return error
        proposed_provenance = request.data.get('proposed_provenance') if push_fields else None
        try:
            with transaction.atomic():
                linked = link_project_crop_to_public_reference(
                    crop=crop, public_crop=public_crop, pull_fields=pull_fields,
                    base_version=base_version,
                    expected_updated_at=request.data.get('expected_updated_at'),
                    pin_fields=pin_fields, push_fields=push_fields,
                    establish_link=establish_link, user=request.user,
                    companion_note_language=note_language({'request': request}),
                    contribution_policy=policy,
                    proposed_provenance=proposed_provenance,
                    language_code=resolve_request_language(request),
                )
                if not has_library_consent:
                    record_acceptance(request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        except CropLinkConflictError as error:
            return api_error_response(code=error.code, detail=str(error), status_code=409)
        except PublicCropSyncFieldsError as error:
            return _invalid_sync_fields_response(error.fields, code=error.code)
        except (
            PublicCropEditConflictError,
            LibraryPinnedFieldsError,
            PublicCropPermissionError,
            PublicCropIdentityConflictError,
        ) as error:
            return self._public_sync_error_response(error)
        serializer = self.get_serializer(linked)
        return Response(serializer.data)

    def _link_push_preconditions(
        self, request: Request, public_crop: PublicCrop, *, push_fields: list[str],
        has_library_consent: bool,
    ) -> tuple[ContributionPolicy | None, Response | None]:
        """The policy for the values shared while linking, or why they may not be shared."""
        if not push_fields:
            return None, None
        policy, error = self._link_push_policy(request)
        if error is None:
            error = self._public_sync_push_precondition_error(
                request, public_crop, has_library_consent=has_library_consent, moderated=False,
            )
        return policy, error

    @staticmethod
    def _link_push_policy(request: Request) -> tuple[ContributionPolicy, Response | None]:
        """The caller's policy for sharing while linking, or why it may not share now."""
        policy = resolve_contribution_policy(request)
        if is_active_guest_demo_user(request.user):
            return policy, guest_demo_forbidden_response()
        if (disabled := library_contributions_disabled_response(policy)) is not None:
            return policy, disabled
        if policy.reviews_everything:
            return policy, api_error_response(
                code='public_library_direct_edit_required',
                detail='This account cannot share values directly while establishing a link.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        return policy, None

    @action(detail=True, methods=['post'], url_path='unlink-public-crop')
    def unlink_public_crop(self, request: Request, pk: str | None = None) -> Response:
        """Remove the library sync link to somebody else's public entry.

        Same permission as editing the crop. Keeps every value, the provenance
        (`derived_from_public_crop`) and `origin_type`; changes nothing in the
        public library. Recorded as a normal crop revision.
        """
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        crop = self.get_object()
        try:
            unlink_crop_from_public_entry(crop=crop, user=request.user)
        except PublicCropUnlinkError as error:
            return api_error_response(
                code=error.code, detail=error.message, status_code=status.HTTP_400_BAD_REQUEST,
            )
        self._set_latest_revision_actor(crop)
        return Response(self.get_serializer(self.get_queryset().get(pk=crop.pk)).data)

    def _resolve_public_sync_target(
        self, request: Request, crop: Crop, raw_id: object, *, require_link: bool = True,
    ) -> PublicCrop | Response:
        """The published entry named by `raw_id` — one `crop` is linked to or owns
        unless `require_link` is off (the link confirmation's preview)."""
        try:
            public_crop_id = int(raw_id)
        except (TypeError, ValueError):
            return api_error_response(
                code='public_crop_required',
                detail='A valid public crop ID is required.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        # One lookup over what the caller may learn about, so a missing id and
        # a hidden entry get the same 404 (#3000): published entries, plus the
        # crop's own kept link once withdrawn or removed.
        public_crop = get_object_or_404(
            PublicCrop.objects.select_related('crop_species').filter(
                Q(status=PublicCrop.STATUS_PUBLISHED)
                | Q(
                    pk=crop.source_public_crop_id,
                    status__in=(PublicCrop.STATUS_WITHDRAWN, PublicCrop.STATUS_REMOVED),
                ),
            ),
            pk=public_crop_id,
        )
        if public_crop.status != PublicCrop.STATUS_PUBLISHED:
            # The kept link of a withdrawn/removed entry gets a stable code.
            # The reason comes from `public_crop` itself (just fetched above),
            # not from `crop.source_public_crop` (possibly loaded earlier in
            # this request, via `get_object()`'s `select_related`) — reading
            # the stale copy could report the wrong reason for the narrow
            # window where the entry's status changed between the two fetches.
            reason = unpublished_reason_for_status(public_crop.status)
            return self._link_unavailable_response(PublicCropLinkUnavailableError(reason=reason))
        if not require_link:
            return public_crop
        owned = find_owned_public_crop_for_update(crop=crop, user=request.user)
        if public_crop.id not in {crop.source_public_crop_id, owned.id if owned else None}:
            return api_error_response(
                code='public_crop_not_linked',
                detail='The crop is not linked to this public entry.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return public_crop

    @staticmethod
    def _link_unavailable_response(error: PublicCropLinkUnavailableError) -> Response:
        return api_error_response(
            code=error.code,
            detail='The linked public entry is no longer published.',
            status_code=status.HTTP_409_CONFLICT,
            reason=error.reason,
        )

    @staticmethod
    def _public_sync_push_precondition_error(
        request: Request, target: PublicCrop, *, has_library_consent: bool, moderated: bool,
    ) -> Response | None:
        """Why pushing values into `target` may not happen right now, if it may not."""
        _ = moderated
        if target.crop_species is not None and target.crop_species.is_pending:
            return api_error_response(
                code='crop_species_pending',
                detail='The crop species of this entry is still awaiting moderation.',
                status_code=status.HTTP_409_CONFLICT,
            )
        accepted_terms = request.data.get('accepted_public_library_terms') is True
        if not has_library_consent and not accepted_terms:
            return api_error_response(
                code='public_library_terms_required',
                detail='Public library contribution terms must be accepted before publishing.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return None

    @staticmethod
    def _public_sync_error_response(error: Exception) -> Response:
        if isinstance(error, PublicCropSyncFieldsError):
            return _invalid_sync_fields_response(error.fields, code=error.code)
        if isinstance(error, LibraryPinnedFieldsError):
            return api_error_response(
                code=error.code,
                detail=error.message,
                status_code=status.HTTP_400_BAD_REQUEST,
                fields=error.fields,
            )
        if isinstance(error, PublicCropEditConflictError):
            return api_error_response(
                code=error.code,
                detail=str(error),
                status_code=status.HTTP_409_CONFLICT,
                current_version=error.current_version,
            )
        if isinstance(error, PublicCropPermissionError):
            extra = (
                {'protected_groups': error.protected_groups}
                if getattr(error, 'protected_groups', None) is not None else {}
            )
            return api_error_response(
                code=error.code, detail=error.message, status_code=status.HTTP_403_FORBIDDEN,
                **extra,
            )
        assert isinstance(error, PublicCropIdentityConflictError)
        return api_error_response(
            code=error.code,
            detail=str(error),
            status_code=status.HTTP_409_CONFLICT,
            conflicting_public_crop_id=error.conflicting_public_crop.id,
        )

    @action(detail=True, methods=['get', 'post'], url_path='public-sync')
    @with_staged_health_mappings()
    def public_sync(self, request: Request, pk: str | None = None) -> Response:
        """Field-by-field sync of a linked crop with its public entry.

        GET lists every differing field (with whether this user may push it)
        against any published entry, so the link confirmation can show it
        before the link exists.
        POST applies the user's decision: `pull_fields` take the entry's
        values locally, `push_fields` write the crop's values into the entry —
        live through the direct-edit path, or as one consolidated edit proposal
        when the contribution is moderated — and `pin_fields` keep the crop's
        values locally (`library_pinned_fields`). A pinned field named under
        `pull_fields`/`push_fields` is released. Nothing to push creates no
        public version.
        """
        crop = self.get_object()
        if request.method == 'GET' or request.data.get('preview_only') is True:
            return self._public_sync_preview(request, crop)
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        return self._apply_public_sync(request, crop)

    def _public_sync_preview(self, request: Request, crop: Crop) -> Response:
        params = request.data if request.method == 'POST' else request.query_params
        target = self._resolve_public_sync_target(
            request, crop, params.get('public_crop_id'), require_link=False,
        )
        if isinstance(target, Response):
            return target
        policy = resolve_contribution_policy(request)
        moderated = policy.reviews_everything
        preview = build_public_crop_sync_preview(
            crop=crop, public_crop=target, user=request.user, require_moderation=moderated,
            contribution_policy=policy,
        )
        return Response({
            'public_crop_id': target.id,
            'public_version': target.version,
            'crop_updated_at': crop.updated_at.isoformat(),
            'requires_moderation': moderated,
            'contribution_policy': policy.as_payload(),
            'notes_language_code': crop.notes_language_code,
            'public_original_language_code': target.original_language_code,
            'moderator_notes': [
                {'note': item.note, 'fields': list(item.fields)}
                for item in preview.moderator_notes
            ],
            'changes': [
                {
                    'field': change.field,
                    'local_value': change.local_value,
                    'public_value': change.public_value,
                    'pushable': change.pushable,
                    'push_blocked_reason': change.push_blocked_reason,
                    'pinned': change.pinned,
                    'pinnable': change.pinnable,
                    'pin_blocked_reason': change.pin_blocked_reason,
                    'pull_blocked_reason': change.pull_blocked_reason,
                    'local_inherited': change.local_inherited,
                    'protected': change.protected,
                    'protected_inherited': change.protected_inherited,
                    'requires_review_for_push': change.requires_review_for_push,
                    'push_review_reason': change.push_review_reason,
                    'push_live_reason': change.push_live_reason,
                    'provenance': change.provenance,
                    'not_accepted': change.not_accepted,
                    'moderator_note': change.moderator_note,
                }
                for change in preview.changes
            ],
        })

    @staticmethod
    def _resolve_sync_notes_language(
        request: Request,
        crop: Crop,
        target: PublicCrop,
        raw_explicit: object,
    ) -> tuple[str | None, Response | None]:
        """Resolve the target language for a pushed ``notes`` value (#3069).

        Precedence:
        1. Explicit ``notes_language_code`` in request body (400 if unsupported).
        2. The crop's stored ``notes_language_code`` (never relabel known notes).
        3. Explicit ``?language=``, the user's explicit UI language, or ``Accept-Language``.
        4. The entry's ``original_language_code`` when the client sends no language signal.
        """
        if raw_explicit is not None:
            normalized = normalize_language_code(
                raw_explicit if isinstance(raw_explicit, str) else None,
            )
            if not normalized:
                return None, api_error_response(
                    code='invalid_notes_language_code',
                    detail='notes_language_code must be a supported language code.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            return normalized, None
        if crop.notes_language_code:
            return crop.notes_language_code, None
        explicit_query = normalize_language_tag(request.query_params.get('language'))
        if explicit_query:
            return explicit_query, None
        user = getattr(request, 'user', None)
        if user is not None and getattr(user, 'is_authenticated', False):
            preference = explicit_ui_language(user)
            if preference:
                return preference, None
        accept = parse_accept_language(request.headers.get('Accept-Language', ''))
        if accept:
            return accept, None
        return normalize_language_code(target.original_language_code) or None, None

    def _validate_sync_notes_language(
        self,
        request: Request,
        crop: Crop,
        target: PublicCrop,
        push_fields: list[str],
    ) -> tuple[str | None, Response | None]:
        if 'notes' not in push_fields and 'notes_language_code' not in request.data:
            return None, None
        return self._resolve_sync_notes_language(
            request, crop, target, request.data.get('notes_language_code'),
        )

    def _push_precondition_error(
        self,
        request: Request,
        target: PublicCrop,
        *,
        push_fields: list[str],
        policy: Any,
        has_library_consent: bool,
        moderated: bool,
    ) -> Response | None:
        if not push_fields:
            return None
        return library_contributions_disabled_response(
            policy,
        ) or self._public_sync_push_precondition_error(
            request, target, has_library_consent=has_library_consent, moderated=moderated,
        )

    def _apply_public_sync(self, request: Request, crop: Crop) -> Response:
        target = self._resolve_public_sync_target(request, crop, request.data.get('public_crop_id'))
        if isinstance(target, Response):
            return target
        pull_fields = _request_field_list(request.data.get('pull_fields', []))
        push_fields = _request_field_list(request.data.get('push_fields', []))
        pin_fields = _request_field_list(request.data.get('pin_fields', []))
        if pull_fields is None or push_fields is None or pin_fields is None:
            return _invalid_sync_fields_response()
        base_version = request.data.get('base_version')
        if base_version is not None and not isinstance(base_version, int):
            return api_error_response(
                code='invalid_base_version',
                detail='base_version must be an integer.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if push_fields and base_version is None and get_request_api_token(request) is not None:
            return base_version_required_response()

        notes_language_code, notes_lang_error = self._validate_sync_notes_language(
            request, crop, target, push_fields,
        )
        if notes_lang_error is not None:
            return notes_lang_error

        policy = resolve_contribution_policy(request)
        moderated = policy.reviews_everything
        has_library_consent = not push_fields or has_accepted_current(
            request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY,
        )
        precondition_error = self._push_precondition_error(
            request, target, push_fields=push_fields, policy=policy,
            has_library_consent=has_library_consent, moderated=moderated,
        )
        if precondition_error is not None:
            return precondition_error

        origin_api, origin_declared_agent = describe_contribution_origin(request)
        proposal_reason = str(request.data.get('proposal_reason') or '').strip()[:200]
        proposed_provenance = request.data.get('proposed_provenance')
        try:
            result = sync_crop_with_public_entry(
                crop=crop,
                public_crop=target,
                user=request.user,
                pull_fields=pull_fields,
                push_fields=push_fields,
                pin_fields=pin_fields,
                base_version=base_version,
                require_moderation=moderated,
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                companion_note_language=note_language({'request': request}),
                proposal_reason=proposal_reason,
                proposed_provenance=proposed_provenance,
                contribution_policy=policy,
                language_code=resolve_request_language(request),
                notes_language_code=notes_language_code if 'notes' in push_fields else None,
            )
        except PendingProposalLimitExceededError:
            return self._pending_queue_limit_response()
        except (
            PublicCropSyncFieldsError,
            LibraryPinnedFieldsError,
            PublicCropEditConflictError,
            PublicCropPermissionError,
            PublicCropIdentityConflictError,
        ) as error:
            return self._public_sync_error_response(error)
        if not has_library_consent:
            record_acceptance(request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)

        refreshed = self.get_queryset().get(pk=crop.pk)
        proposal = result.proposal
        return Response({
            'operation': result.operation,
            'proposal_outcome': result.proposal_outcome,
            'crop': self.get_serializer(refreshed).data,
            'change_proposal': (
                PublicCropChangeProposalSerializer(proposal).data if proposal else None
            ),
            'contribution': (
                result.contribution.as_payload(proposal) if result.contribution else None
            ),
        })

    @action(detail=True, methods=['get'], url_path='public-update')
    def public_update(self, request: Request, pk: str | None = None) -> Response:
        """Preview the pending library update for an imported crop.

        Read-only on purpose: nothing is copied into the project until the user
        confirms, at which point the frontend calls the existing
        `public-crops/<id>/import/` action with `mode=update` — the same
        entry point the library page uses, so both surfaces go through one
        import/update model.
        """
        crop = self.get_object()
        update_status = build_public_crop_update_status(crop, user=request.user)
        if update_status is None:
            return Response({'available': False})
        public_crop = update_status.public_crop
        language, region = self._request_language_and_region()
        return Response({
            'available': True,
            'public_crop_id': public_crop.id,
            'public_crop_name': format_public_crop_label(public_crop, language, region) or None,
            'public_version': update_status.public_version,
            'local_version': update_status.local_version,
            'has_local_changes': update_status.has_local_changes,
            'is_rejected': update_status.is_rejected,
            'moderator_notes': [
                {'note': item.note, 'fields': list(item.fields)}
                for item in update_status.moderator_notes
            ],
            'changes': [
                {
                    'field': change.field,
                    'local_value': change.local_value,
                    'public_value': change.public_value,
                    'locally_changed': change.locally_changed,
                    'can_keep_local': change.can_keep_local,
                    'pinnable': change.pinnable,
                    'pin_blocked_reason': change.pin_blocked_reason,
                    'pull_blocked_reason': change.pull_blocked_reason,
                    'not_accepted': change.not_accepted,
                    'moderator_note': change.moderator_note,
                }
                for change in update_status.changes
            ],
            'pinned_changes': [
                {
                    'field': change.field,
                    'local_value': change.local_value,
                    'previous_public_value': change.previous_public_value,
                    'public_value': change.public_value,
                }
                for change in update_status.pinned_changes
            ],
        })

    @action(detail=True, methods=['post'], url_path='public-update/reject')
    def reject_public_update(self, request: Request, pk: str | None = None) -> Response:
        """Record that the user declined the pending library version.

        The counterpart to confirming in the diff dialog: no library-sourced
        field is copied, only the decision is stored, so the notice disappears
        for exactly this public version. The diff itself stays reachable and a
        later public edit surfaces the notice again on its own.
        """
        crop = self.get_object()
        update_status = build_public_crop_update_status(crop)
        if update_status is None:
            return api_error_response(
                code='no_pending_public_update',
                detail='There is no pending public update for this crop.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        reject_public_crop_update(crop, user=request.user)
        serializer = self.get_serializer(crop)
        return Response(serializer.data)

    @action(detail=True, methods=['get', 'post'], url_path='publish-public/preview')
    @with_staged_health_mappings(preview=True)
    def publish_public_preview(self, request, pk=None):
        crop = self.get_object()
        params = request.data if request.method == 'POST' else request.query_params
        if request.method == 'POST' and params.get('field_updates') is not None:
            field_updates = self._parse_publish_field_updates(params.get('field_updates'), crop)
            for field_name, value in field_updates.items():
                setattr(crop, field_name, value)
        crop_species_id = params.get('crop_species_id')
        try:
            crop_species_id = int(crop_species_id) if crop_species_id else None
        except (TypeError, ValueError):
            crop_species_id = None
        publish_as_general = _request_boolean(params.get('publish_as_general'))
        result = build_publishing_check_result(
            crop=crop,
            crop_species_id=crop_species_id,
            original_language_code=params.get('original_language_code'),
            user=request.user,
            publish_as_general=publish_as_general,
        )
        payload = self._serialize_publishing_check_result(result)
        policy = resolve_contribution_policy(request)
        payload['requires_moderation'] = not policy.publishes_everything
        payload['contribution_policy'] = policy.as_payload()
        resolved_species_id = result.crop_species.id if result.crop_species else crop_species_id
        own_draft, pending_duplicates = privacy_safe_pending_preview_matches(
            crop=crop,
            crop_species_id=resolved_species_id,
            publish_as_general=publish_as_general,
            user=request.user,
        )
        payload['pending_draft_proposal'] = own_draft
        payload['pending_duplicates'] = pending_duplicates
        return Response(payload)

    def _request_language_and_region(self) -> tuple[str, str]:
        language = resolve_request_language(self.request)
        active_project = getattr(self.request, 'active_project', None)
        region = getattr(active_project, 'region', '') if active_project is not None else ''
        return language, region

    def _serialize_duplicates(self, duplicates):
        language, region = self._request_language_and_region()
        return [
            {
                'id': item.id,
                'name': item.name,
                'display_name': (
                    item.public_crop.display_name(language, region)[0]
                    if item.public_crop is not None
                    else item.name
                ),
                'variety': item.variety,
                'version': item.version,
                'published_at': item.published_at,
                'created_by_label': item.created_by_label,
                'is_mine': item.is_mine,
                'matched_trade_name': item.matched_trade_name,
            }
            for item in duplicates
        ]

    def _serialize_publishing_check_result(self, result):
        language, region = self._request_language_and_region()
        species = result.crop_species
        species_display_name = (
            species.localized_name(language, region)[0] if species is not None else None
        )
        parent = result.variety_parent
        entry = parent.entry if parent else None
        return {
            'crop_species': (
                {
                    'id': species.id,
                    'name': species.name,
                    'display_name': species_display_name,
                }
                if species
                else None
            ),
            'original_language_code': result.original_language_code,
            'available_language_codes': result.available_language_codes,
            'missing_required_fields': [
                {'field': item.field, 'label_key': item.label_key}
                for item in result.missing_required_fields
            ],
            'duplicates': self._serialize_duplicates(result.duplicates),
            'name_suggestions': [
                serialize_name_suggestion(item, display_name=species_display_name)
                for item in result.name_suggestions
            ],
            'type_name_match': (
                result.type_name_match.as_dict() if result.type_name_match else None
            ),
            'unpublishable_companion_count': result.unpublishable_companion_count,
            'unpublishable_plant_health_count': result.unpublishable_plant_health_count,
            'contributed_provenance_groups': result.contributed_provenance_groups,
            'can_publish': result.can_publish,
            'blocking_reasons': result.blocking_reasons,
            'variety_parent': ({
                'id': parent.crop.pk,
                'name': parent.crop.name,
                'display_name': (
                    resolve_crop_display_name(parent.crop, language, region)[0]
                    or parent.crop.name
                ),
                'updated_at': parent.crop.updated_at.isoformat(),
                'already_linked': bool(parent.crop.source_public_crop_id),
                'library_entry': ({
                    'id': entry.pk,
                    'name': entry.name,
                    'display_name': entry.display_name(language, region)[0],
                    'crop_species': entry.crop_species_id,
                    'version': entry.version,
                    'available': (
                        entry.status == PublicCrop.STATUS_PUBLISHED
                        and is_species_level_entry(entry)
                    ),
                } if entry else None),
            } if parent else None),
            'general_crop_notice': (
                {
                    'public_crop_id': result.general_crop_notice.public_crop_id,
                    'updated_at': result.general_crop_notice.updated_at,
                    'is_stale': result.general_crop_notice.is_stale,
                    'is_incomplete': result.general_crop_notice.is_incomplete,
                }
                if result.general_crop_notice
                else None
            ),
        }
