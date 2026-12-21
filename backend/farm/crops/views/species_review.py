"""Session endpoints for a project's review of crop library species changes (#2762)."""

from rest_framework import serializers, status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.languages import resolve_request_language
from config.responses import api_error_response
from farm.history import _current_actor_label
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.import_operations import ImportOperationConflict
from farm.project_context import get_active_project_or_400
from farm.services.crop_species_review import (
    ACTIONS,
    MAX_SPECIES_REVIEW_DECISIONS,
    SpeciesReviewConflict,
    apply_species_review,
    build_species_review,
    species_review_option,
)


class SpeciesReviewDecisionSerializer(serializers.Serializer):
    crop_id = serializers.IntegerField(min_value=1)
    action = serializers.ChoiceField(choices=ACTIONS)
    species_id = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    rename = serializers.BooleanField(required=False, default=False)
    expected_entry_species_id = serializers.IntegerField(
        min_value=1, allow_null=True,
        help_text="The library entry's crop species as the review showed it (`library_entry."
                  "crop_species_id`); a different current species answers `species_review_stale`.",
    )
    variety_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, default=list,
        max_length=MAX_SPECIES_REVIEW_DECISIONS,
    )


class SpeciesReviewApplySerializer(serializers.Serializer):
    expected_project_id = serializers.IntegerField(min_value=1)
    request_id = serializers.UUIDField()
    decisions = SpeciesReviewDecisionSerializer(
        many=True, min_length=1, max_length=MAX_SPECIES_REVIEW_DECISIONS,
    )


class SpeciesReviewOptionQuerySerializer(serializers.Serializer):
    crop_id = serializers.IntegerField(min_value=1)
    species_id = serializers.IntegerField(min_value=1)


def _conflict_response(exc: SpeciesReviewConflict) -> Response:
    extra = {'crop_id': exc.crop_id} if exc.crop_id is not None else {}
    return api_error_response(
        code=exc.code, detail=exc.detail, status_code=exc.status_code, **extra,
    )


class CropSpeciesReviewView(APIView):
    """The active project's crops waiting for a decision on a library species change."""

    def get(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        return Response(
            build_species_review(project, language_code=resolve_request_language(request)),
        )


class CropSpeciesReviewOptionView(APIView):
    """What moving one review crop to any other crop species would change."""

    def get(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        query = SpeciesReviewOptionQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        try:
            option = species_review_option(
                project,
                query.validated_data['crop_id'],
                query.validated_data['species_id'],
                language_code=resolve_request_language(request),
            )
        except SpeciesReviewConflict as exc:
            return _conflict_response(exc)
        return Response(option)


class CropSpeciesReviewApplyView(ProjectHistoryActorMixin, APIView):
    """Apply or keep the decided crops as one grouped history operation with an undo."""

    def post(self, request: Request) -> Response:
        project = get_active_project_or_400(request)
        serializer = SpeciesReviewApplySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if project.pk != data['expected_project_id']:
            return api_error_response(
                code='species_review_project_changed',
                detail='The active project changed. Return to the intended project.',
                status_code=status.HTTP_409_CONFLICT,
            )
        self.bind_project_history_actor(project)
        try:
            result = apply_species_review(
                project=project,
                user=request.user,
                actor_label=_current_actor_label(request),
                request_id=data['request_id'],
                decisions=data['decisions'],
                language_code=resolve_request_language(request),
            )
        except SpeciesReviewConflict as exc:
            return _conflict_response(exc)
        except ImportOperationConflict:
            return api_error_response(
                code='species_review_request_conflict',
                detail='This review request is unavailable. Reload the review before retrying.',
                status_code=status.HTTP_409_CONFLICT,
            )
        return Response(result)
