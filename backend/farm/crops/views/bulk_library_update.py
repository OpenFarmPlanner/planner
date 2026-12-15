"""Session-authenticated endpoints for bulk-updating project crops from the public library."""

from rest_framework import serializers, status
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from config.languages import resolve_request_language
from config.rate_limit_headers import RateLimitHeadersMixin
from config.responses import api_error_response
from farm.history import _current_actor_label
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.import_operations import ImportOperationConflict
from farm.project_context import get_active_project_or_400
from farm.services.public_crop_bulk_update import (
    CONFLICT_STRATEGIES,
    GROUP_DECISIONS,
    MAX_BULK_LIBRARY_UPDATE_CROPS,
    STRATEGY_KEEP_LOCAL,
    BulkLibraryUpdateConflict,
    apply_bulk_library_update,
    preview_bulk_library_update,
)


class BulkLibraryUpdateSelectionSerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    crop_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        min_length=1,
        max_length=MAX_BULK_LIBRARY_UPDATE_CROPS,
    )


class BulkLibraryCropDecisionSerializer(serializers.Serializer):
    crop_id = serializers.IntegerField(min_value=1)
    groups = serializers.DictField(
        child=serializers.ChoiceField(choices=GROUP_DECISIONS),
        allow_empty=True,
    )


class BulkLibraryUpdateApplySerializer(BulkLibraryUpdateSelectionSerializer):
    request_id = serializers.UUIDField()
    preview_token = serializers.CharField(max_length=256)
    conflict_strategy = serializers.ChoiceField(
        choices=CONFLICT_STRATEGIES,
        default=STRATEGY_KEEP_LOCAL,
    )
    decisions = BulkLibraryCropDecisionSerializer(many=True, required=False, default=list)


class BulkLibraryUpdateIpThrottle(RateLimitHeadersMixin, SimpleRateThrottle):
    scope = 'crop_bulk_library_update_ip'

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}


def _bulk_library_update_error(exc: BulkLibraryUpdateConflict) -> Response:
    return api_error_response(
        code=exc.code,
        detail=exc.detail,
        status_code=exc.status_code,
        **exc.extra,
    )


class BulkCropLibraryUpdateViewBase(APIView):
    throttle_scope = 'crop_bulk_library_update_user'
    throttle_classes = [*APIView.throttle_classes, BulkLibraryUpdateIpThrottle]

    @staticmethod
    def project_changed(project, data: dict) -> Response | None:
        if project.pk != data['expected_project_id']:
            return api_error_response(
                code='bulk_library_update_project_changed',
                detail='The active project changed. Return to the intended project.',
                status_code=status.HTTP_409_CONFLICT,
            )
        return None

    @staticmethod
    def crop_limit_exceeded(request) -> Response | None:
        raw_ids = request.data.get('crop_ids') if isinstance(request.data, dict) else None
        if isinstance(raw_ids, list) and len(raw_ids) > MAX_BULK_LIBRARY_UPDATE_CROPS:
            return api_error_response(
                code='bulk_library_update_limit',
                detail=f'Select at most {MAX_BULK_LIBRARY_UPDATE_CROPS} crops at once.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return None


class BulkCropLibraryUpdatePreviewView(BulkCropLibraryUpdateViewBase):
    """Read-only preview classifying selected project crops for bulk library pull."""

    def post(self, request) -> Response:
        project = get_active_project_or_400(request)
        if (limit_error := self.crop_limit_exceeded(request)) is not None:
            return limit_error
        serializer = BulkLibraryUpdateSelectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        changed = self.project_changed(project, data)
        if changed is not None:
            return changed
        try:
            payload = preview_bulk_library_update(
                project=project,
                actor_id=request.user.pk,
                crop_ids=data['crop_ids'],
                language_code=resolve_request_language(request),
            )
        except BulkLibraryUpdateConflict as exc:
            return _bulk_library_update_error(exc)
        return Response(payload)


class BulkCropLibraryUpdateApplyView(ProjectHistoryActorMixin, BulkCropLibraryUpdateViewBase):
    """Apply confirmed bulk library pulls for selected project crops in one history batch."""

    def post(self, request) -> Response:
        project = get_active_project_or_400(request)
        if (limit_error := self.crop_limit_exceeded(request)) is not None:
            return limit_error
        serializer = BulkLibraryUpdateApplySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        changed = self.project_changed(project, data)
        if changed is not None:
            return changed
        self.bind_project_history_actor(project)
        try:
            result = apply_bulk_library_update(
                project=project,
                user=request.user,
                actor_label=_current_actor_label(request),
                crop_ids=data['crop_ids'],
                preview_token=data['preview_token'],
                request_id=data['request_id'],
                conflict_strategy=data['conflict_strategy'],
                decisions=data['decisions'],
                language_code=resolve_request_language(request),
            )
        except BulkLibraryUpdateConflict as exc:
            return _bulk_library_update_error(exc)
        except ImportOperationConflict:
            return api_error_response(
                code='bulk_library_update_request_conflict',
                detail='This update request is unavailable. Refresh the preview before retrying.',
                status_code=status.HTTP_409_CONFLICT,
            )
        return Response(result)
