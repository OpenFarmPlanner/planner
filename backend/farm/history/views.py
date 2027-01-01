"""API endpoints for project-wide and crop history listing and restore."""

from collections.abc import Callable
from datetime import timedelta

from django.db import transaction
from django.db.models import BooleanField, Case, Q, When
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from config.responses import api_error_response
from farm.crops.serializers import CropSerializer
from farm.crops.views.bulk_deletion import bulk_crop_deletion_error
from farm.models import BatchOperation, Crop, EntityRevision
from farm.planning.crop_layout_moves import revert_crop_layout_move
from farm.planning.crop_layout_writes import undo_crop_layout
from farm.planning.individual_move_undo import (
    MOVE_RECEIPT,
    REDO_RECEIPT,
    redo_individual_move,
    undo_individual_move,
)
from farm.planning.individual_placement_undo import (
    PLACEMENT_REDO,
    redo_individual_placement,
    undo_individual_placement,
)
from farm.planning.individual_placement_undo import (
    redo_individual_move as redo_legacy_individual_move,
)
from farm.planning.individual_removal import (
    REMOVAL_REDO,
    redo_individual_removal,
    undo_individual_removal,
)
from farm.planning.individual_translation import undo_individual_translation
from farm.project_context import get_active_project_or_400, require_project_admin
from farm.services.area_removal import AREA_REMOVAL_REDO, redo_area_removal, undo_area_removal
from farm.services.crop_deletion import BulkCropDeletionConflict, recover_crop_deletion
from farm.services.geometry_changes import (
    BEDS_RESET_REDO,
    GRAPHIC_REDO,
    PLAN_SHORTENING_REDO,
    GeometryChangeConflict,
    redo_beds_reset,
    redo_checked_measurement,
    undo_geometry_change,
)
from farm.services.graphic_area_moves import revert_graphic_area_move

from .actors import ProjectHistoryActorMixin, history_origin
from .import_operations import (
    ImportOperationConflict,
    ImportUndoNeedsConfirmation,
    import_undo_preview,
    undo_crop_import,
)
from .linked_batches import LinkedBatchUnavailable, link_batches, linked_members
from .payloads import (
    ACTOR_KIND_CROP_LIBRARY,
    build_crop_history_payload,
    is_crop_library_batch,
)
from .project_restore import (
    AUTOMATIC_BACKUP_KEY,
    CHECKPOINT_KEY,
    ProjectRestoreConflict,
    ProjectRestoreGeometryConflict,
    ProjectRestorePreviewChanged,
    ProjectRestorePreviewTooLarge,
    ensure_project_checkpoint,
    preview_project_restore,
    project_restore_revisions,
    restore_project_version,
)
from .records import _current_actor_label
from .restore import (
    BatchRevertError,
    is_latest_project_revision,
    restore_crop_from_revision,
    revert_batch_operation,
)
from .serializers import (
    CropHistoryEntrySerializer,
    CropRestoreSerializer,
    ImportUndoSerializer,
    ProjectRestoreSerializer,
)
from .throttling import ProjectRestorePreviewIpThrottle, ProjectRestorePreviewUserThrottle


def _crop_library_actor_fields(batch: BatchOperation) -> dict:
    """Name the crop library as the actor of a group no member made (#2762)."""
    return {"actor_kind": ACTOR_KIND_CROP_LIBRARY} if is_crop_library_batch(batch) else {}


def _origin_fields(batch: BatchOperation) -> dict:
    """``actor_origin`` of a change made through an API token or MCP connection (#2695)."""
    origin = history_origin(batch.context)
    return {} if origin is None else {"actor_origin": origin}


class ProjectHistoryListView(APIView):
    """List recent per-entity revisions across the whole project.

    Revisions produced by the same cascading action (see `BatchOperation`) are
    folded into one `is_batch` entry; ungrouped revisions remain flat. The
    newest entry carries `is_current_version`. Snapshots and per-row copies
    of the operation's private context are not needed by this list.
    """

    def get(self, request):
        active_project = get_active_project_or_400(request)
        since = timezone.now() - timedelta(days=30)
        rows = list(
            EntityRevision.objects
            .filter(project=active_project, created_at__gte=since)
            .exclude(
                batch_operation_id__isnull=True, snapshot__has_key="_project_version_internal"
            )
            .annotate(is_automatic_backup=Case(
                When(
                    Q(entity_type='project', action=EntityRevision.ACTION_UPDATED,
                      snapshot__has_key=CHECKPOINT_KEY)
                    & (Q(snapshot__has_key=AUTOMATIC_BACKUP_KEY) | Q(
                        batch_operation__operation_type=BatchOperation.TYPE_REVERTED,
                        batch_operation__context__reverted_operation_type=BatchOperation.TYPE_CROP_IMPORT,
                    )),
                    then=True,
                ),
                default=False, output_field=BooleanField(),
            ))
            .defer('snapshot')
            .order_by('-created_at', '-id')
        )
        batches = BatchOperation.objects.in_bulk({
            row.batch_operation_id for row in rows if row.batch_operation_id
        })
        current_revision_id = rows[0].id if rows else None

        def revision_payload(row):
            entry = {
                'history_id': row.id,
                'history_date': row.created_at,
                'history_type': 'project_snapshot',
                'history_user': row.user_name or None,
                'summary': f'{row.entity_type} {row.action} #{row.object_id}',
                'object_type': row.entity_type,
                'object_id': row.object_id,
                'object_display_name': row.display_name or None,
                'action': row.action,
                'actor_label': row.user_name or None,
                'is_current_version': row.id == current_revision_id,
            }
            if row.is_automatic_backup:
                entry['is_automatic_backup'] = True
            return entry

        payload = []
        groups_by_batch = {}
        for row in rows:
            batch = batches.get(row.batch_operation_id)
            if batch is None or row.is_automatic_backup:
                payload.append(revision_payload(row))
                continue
            group = groups_by_batch.get(batch.id)
            if group is None:
                group = {
                    "is_batch": True,
                    "batch_id": batch.id,
                    "history_id": row.id,
                    "batch_operation_type": batch.operation_type,
                    "batch_context": {
                        key: value
                        for key, value in (batch.context or {}).items()
                        if not key.startswith("_")
                    },
                    "history_date": row.created_at,
                    "is_current_version": row.id == current_revision_id,
                    "history_type": "batch",
                    "history_user": batch.user_name or None,
                    "actor_label": batch.user_name or None,
                    "summary": f"{batch.operation_type} #{batch.id}",
                    "children": [],
                }
                if batch.operation_type in (
                    BatchOperation.TYPE_CROP_BULK_DELETE, BatchOperation.TYPE_INDIVIDUAL_REMOVAL,
                    BatchOperation.TYPE_CROP_LAYOUT_CHANGE, BatchOperation.TYPE_AREA_MOVE,
                ) or batch.context.keys() & {'_placement_undo', MOVE_RECEIPT} or batch.context.get(
                    'position_only'
                ):
                    group["batch_context"]["is_reverted"] = batch.reverted_at is not None
                group.update(_origin_fields(batch))
                group.update(_crop_library_actor_fields(batch))
                groups_by_batch[batch.id] = group
                payload.append(group)
            if row.entity_type != "project":
                group["children"].append({
                    **revision_payload(row),
                    **_origin_fields(batch),
                    **({} if row.user_name else _crop_library_actor_fields(batch)),
                })

        for group in groups_by_batch.values():
            group['children'] = CropHistoryEntrySerializer(group['children'], many=True).data

        return Response(CropHistoryEntrySerializer(payload, many=True).data)


def _project_restore_revision(project, history_id):
    revision = get_object_or_404(project_restore_revisions(project), id=history_id)
    if revision.is_internal:
        return api_error_response(
            code="project_restore_conflict",
            detail="Select the completed crop action instead of an internal derived revision.",
            status_code=status.HTTP_409_CONFLICT,
        )
    if is_latest_project_revision(project, revision):
        return api_error_response(
            code="already_current_version",
            detail="This version is already the current state of the project.",
            status_code=status.HTTP_409_CONFLICT,
        )
    return revision


def _project_restore_conflict_response():
    return api_error_response(
        code="project_restore_conflict",
        detail=(
            "This historical state is incomplete or conflicts with dependent data. "
            "No changes were made."
        ),
        status_code=status.HTTP_409_CONFLICT,
    )


def _project_restore_geometry_conflict_response() -> Response:
    return api_error_response(
        code="project_restore_geometry_conflict",
        detail="This version would change protected growing area measurements.",
        status_code=status.HTTP_409_CONFLICT,
    )


def _project_restore_preview_limit_response():
    return api_error_response(
        code="project_restore_preview_too_large",
        detail="This project exceeds the size limit for a restore preview.",
        status_code=status.HTTP_409_CONFLICT,
    )


class ProjectHistoryRestorePreviewView(APIView):
    """Read the changes the selected whole-project restore would make."""

    throttle_classes = [ProjectRestorePreviewUserThrottle, ProjectRestorePreviewIpThrottle]

    @method_decorator(never_cache)
    def get(self, request):
        project = get_active_project_or_400(request)
        require_project_admin(request.user, project.pk, request=request)
        serializer = CropRestoreSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        revision_id = serializer.validated_data['history_id']
        get_object_or_404(EntityRevision.objects.filter(project=project).only('id'), id=revision_id)
        try:
            return Response(preview_project_restore(project, revision_id))
        except ProjectRestorePreviewTooLarge:
            return _project_restore_preview_limit_response()
        except ProjectRestoreGeometryConflict:
            return _project_restore_geometry_conflict_response()
        except ProjectRestoreConflict:
            return _project_restore_conflict_response()


class ProjectHistoryRestoreView(ProjectHistoryActorMixin, APIView):
    """Restore whole project state to a past point in time."""

    def post(self, request):
        project = get_active_project_or_400(request)
        require_project_admin(request.user, project.pk, request=request)
        serializer = ProjectRestoreSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        revision = _project_restore_revision(project, serializer.validated_data['history_id'])
        if isinstance(revision, Response):
            return revision
        self.bind_project_history_actor(project)
        try:
            restore_project_version(
                project, revision, user_name=_current_actor_label(request),
                preview_token=serializer.validated_data.get('preview_token'),
            )
        except ProjectRestorePreviewChanged:
            return api_error_response(
                code="project_restore_preview_changed",
                detail="The project or version changed. Preview the restore again to confirm it.",
                status_code=status.HTTP_409_CONFLICT,
            )
        except ProjectRestorePreviewTooLarge:
            return _project_restore_preview_limit_response()
        except ProjectRestoreGeometryConflict:
            return _project_restore_geometry_conflict_response()
        except ProjectRestoreConflict:
            return _project_restore_conflict_response()

        return Response({"detail": "Project restored successfully."}, status=status.HTTP_200_OK)


# These operations validate the inverse against current data before writing.
_CHECKED_UNDO = {
    BatchOperation.TYPE_GEOMETRY_CHANGE: undo_geometry_change,
    BatchOperation.TYPE_AREA_REMOVAL: undo_area_removal,
    BatchOperation.TYPE_INDIVIDUAL_REMOVAL: undo_individual_removal,
}


def _revert_other_batch(project, batch: BatchOperation, *, user_name: str) -> None:
    if (batch.operation_type == BatchOperation.TYPE_REVERTED
            and batch.context.get('reverted_operation_type') == BatchOperation.TYPE_AREA_REMOVAL):
        raise BatchRevertError("this checked area undo cannot be reapplied")
    if (batch.operation_type == BatchOperation.TYPE_REVERTED
            and batch.context.get('reverted_operation_type') == BatchOperation.TYPE_CROP_IMPORT):
        # Its crop revisions (#2903) record the undo; replaying them would
        # reapply only part of the import.
        raise BatchRevertError("this checked import undo cannot be reapplied")
    if (
        batch.operation_type == BatchOperation.TYPE_REVERTED
        and batch.context.get('reverted_batch_id')
        and batch.context.get('reverted_operation_type') in {
            BatchOperation.TYPE_INDIVIDUAL_REMOVAL, BatchOperation.TYPE_INDIVIDUAL_PLACEMENT,
            BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        }
    ):
        raise BatchRevertError("this checked undo cannot be reapplied")
    if batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT and (
        MOVE_RECEIPT in batch.context
    ):
        undo_individual_move(project, batch, actor_label=user_name)
    elif (
        batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT
        and '_placement_undo' in batch.context
    ):
        undo_individual_placement(project, batch, actor_label=user_name)
    else:
        revert_batch_operation(project, batch, user_name=user_name)


def _geometry_redo(batch: BatchOperation) -> Callable[..., int] | None:
    if GRAPHIC_REDO in batch.context or PLAN_SHORTENING_REDO in batch.context:
        return redo_checked_measurement
    return redo_beds_reset if BEDS_RESET_REDO in batch.context else None


def _revert_checked_or_other_batch(project, batch, *, actor_id, actor_label):
    if batch.operation_type == BatchOperation.TYPE_REVERTED and AREA_REMOVAL_REDO in batch.context:
        return redo_area_removal(project, batch, user_id=actor_id, actor_label=actor_label)
    if batch.operation_type == BatchOperation.TYPE_REVERTED and REMOVAL_REDO in batch.context:
        return redo_individual_removal(project, batch, actor_label=actor_label)
    if batch.operation_type == BatchOperation.TYPE_REVERTED and REDO_RECEIPT in batch.context:
        return redo_individual_move(project, batch, actor_label=actor_label, actor_id=actor_id)
    if (batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT
            and MOVE_RECEIPT in batch.context):
        return undo_individual_move(project, batch, actor_label=actor_label, actor_id=actor_id)
    # Deprecated: receipts written before #2126; remove once no such batch is within
    # HISTORY_RETENTION_DAYS of the deploy.
    if batch.context.get('_reparent_redo'):
        return redo_legacy_individual_move(
            project, batch, actor_label=actor_label, actor_id=actor_id,
        )
    if batch.operation_type == BatchOperation.TYPE_REVERTED and PLACEMENT_REDO in batch.context:
        return redo_individual_placement(
            project, batch, actor_label=actor_label, actor_id=actor_id,
        )
    if (batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT
            and '_placement_undo' in batch.context):
        return undo_individual_placement(project, batch, actor_label=actor_label, actor_id=actor_id)
    if batch.operation_type == BatchOperation.TYPE_REVERTED and (redo := _geometry_redo(batch)):
        return redo(project, batch, actor_id=actor_id, actor_label=actor_label)
    if handler := _CHECKED_UNDO.get(batch.operation_type):
        return handler(project, batch, actor_label=actor_label)
    _revert_other_batch(project, batch, user_name=actor_label)
    return None


def _can_undo_own_move(batch) -> bool:
    """Members may undo their own committed Graphic moves and their own crop species
    review (#2762); other batches need an admin."""
    context = batch.context
    kind = batch.operation_type
    return bool(
        kind == BatchOperation.TYPE_AREA_MOVE
        or (kind == BatchOperation.TYPE_CROP_IMPORT
            and context.get('source') == 'library_species_review')
        or (kind == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT and context.get('position_only'))
        or context.get('_reparent_redo')
        or (kind == BatchOperation.TYPE_REVERTED and REDO_RECEIPT in context)
        or (kind == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT and MOVE_RECEIPT in context)
        or (kind == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT and '_placement_undo' in context)
        or (kind == BatchOperation.TYPE_REVERTED and PLACEMENT_REDO in context)
        or (kind == BatchOperation.TYPE_CROP_LAYOUT_CHANGE
            and (context.get('_position_after') or context.get('_layout_move')
                 or context.get('_allow_redo') or context.get('_procedural_layout')
                 or context.get('_layout_creation')))
    )


class _LinkedRevertFailed(Exception):
    def __init__(self, response: Response) -> None:
        super().__init__()
        self.response = response


class BatchOperationRevertView(ProjectHistoryActorMixin, APIView):
    """Undo a whole `BatchOperation` — the single revert action behind a
    grouped history entry."""

    def post(self, request, batch_id):
        active_project = get_active_project_or_400(request)
        batch = get_object_or_404(
            BatchOperation.objects.filter(project=active_project),
            id=batch_id,
        )
        try:
            members = linked_members(batch) or [batch]
        except LinkedBatchUnavailable:
            return api_error_response(
                code='batch_not_revertible',
                detail='The complete history of this Graphic action is unavailable.',
                status_code=status.HTTP_409_CONFLICT,
            )
        if not all(
            _can_undo_own_move(member) and member.initiated_by_id == request.user.pk
            for member in members
        ):
            require_project_admin(request.user, active_project.id, request=request)
        self.bind_project_history_actor(active_project)
        if len(members) > 1:
            return self._revert_linked(request, active_project, members)
        return self._revert_one(request, active_project, batch)

    @classmethod
    def _revert_one(cls, request, project, batch):
        is_individual_move = (
            batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT
            and batch.context.get('position_only')
        )
        if is_individual_move or batch.operation_type in (
            BatchOperation.TYPE_AREA_MOVE, BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        ):
            return cls._revert_graphic(request, project, batch)
        return cls._revert(request, project, batch)

    @classmethod
    def _revert_linked(cls, request, project, members):
        """Reverse a Graphic group in the opposite order; one failure restores nothing."""
        inverses = []
        try:
            with transaction.atomic():
                for member in reversed(members):
                    response = cls._revert_one(request, project, member)
                    if response.status_code >= 400:
                        raise _LinkedRevertFailed(response)
                    inverses.append(response.data.get('batch_id'))
                receipt = None
                if all(inverses):
                    rows = BatchOperation.objects.in_bulk(inverses)
                    receipt = link_batches([rows[pk] for pk in inverses])
        except _LinkedRevertFailed as failure:
            return failure.response
        return Response({'detail': 'Reverted.', **({'batch_id': receipt.pk} if receipt else {})})

    @staticmethod
    def _revert_graphic(request, project, batch):
        actor = _current_actor_label(request)
        if batch.operation_type == BatchOperation.TYPE_AREA_MOVE:
            scene, inverse = revert_graphic_area_move(
                project, batch, user=request.user, actor_label=actor,
            )
            return Response({
                'detail': 'Reverted.', 'batch_id': inverse.pk, 'location_id': scene.location.pk,
            })
        if batch.operation_type == BatchOperation.TYPE_INDIVIDUAL_PLACEMENT:
            inverse = undo_individual_translation(
                project, batch, user=request.user, actor_label=actor,
            )
            return Response({'detail': 'Reverted.', 'batch_id': inverse.pk})
        if batch.context.get('_layout_move'):
            inverse = revert_crop_layout_move(project, batch, user=request.user, actor_label=actor)
            return Response({'detail': 'Reverted.', 'batch_id': inverse.pk})
        inverse_id = undo_crop_layout(project, batch, user=request.user, actor_label=actor)
        return Response({'detail': 'Reverted.', **({'batch_id': inverse_id} if inverse_id else {})})

    @staticmethod
    def _revert(request, active_project, batch):
        try:
            if batch.operation_type == BatchOperation.TYPE_CROP_IMPORT:
                refused = _undo_import(request, active_project, batch)
                if refused is not None:
                    return refused
            elif batch.operation_type == BatchOperation.TYPE_CROP_BULK_DELETE:
                restored = recover_crop_deletion(
                    active_project, batch.pk, user=request.user,
                    actor_label=_current_actor_label(request),
                )
                return Response({"detail": "Restored.", "restored_count": restored})
            elif batch.operation_type == BatchOperation.TYPE_CROP_BULK_UNDELETE:
                raise BatchRevertError("crop recovery can be reversed from project history")
            else:
                receipt = _revert_checked_or_other_batch(
                    active_project, batch, actor_id=request.user.pk,
                    actor_label=_current_actor_label(request),
                )
                if receipt:
                    return Response({'detail': 'Reverted.', 'batch_id': receipt})
        except BulkCropDeletionConflict as exc:
            return bulk_crop_deletion_error(exc)
        except GeometryChangeConflict as exc:
            return api_error_response(
                code=exc.code, detail=exc.detail, status_code=status.HTTP_409_CONFLICT,
            )
        except ImportOperationConflict as exc:
            return api_error_response(
                code=exc.code, detail='This import cannot be undone.',
                status_code=status.HTTP_409_CONFLICT,
            )
        except (BatchRevertError, ProjectRestoreConflict):
            return api_error_response(
                code="batch_not_revertible",
                detail="This action cannot be reverted.",
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            )
        return Response({"detail": "Reverted."}, status=status.HTTP_200_OK)


def _undo_import(request, project, batch: BatchOperation) -> Response | None:
    """Selective undo of an import group; a response only when it is refused."""
    confirmation = ImportUndoSerializer(data=request.data)
    confirmation.is_valid(raise_exception=True)
    try:
        preview = undo_crop_import(
            project, batch, user_name=_current_actor_label(request),
            confirmed_crop_ids=confirmation.validated_data['confirmed_inheritance_crop_ids'],
        )
    except ImportUndoNeedsConfirmation as exc:
        return api_error_response(
            code=exc.code,
            detail='Undoing this import changes inherited values of other crops. '
            'Confirm the crops in the warnings first.',
            status_code=status.HTTP_409_CONFLICT,
            **exc.preview,
        )
    if preview["conflicts"]:
        return api_error_response(
            code="crop_import_undo_conflict",
            detail="Later edits or dependent records prevent undoing this import.",
            status_code=status.HTTP_409_CONFLICT,
            **preview,
        )
    return None


class ImportUndoPreviewView(APIView):
    """Preview the same checks used by the atomic selective undo."""

    def post(self, request, batch_id):
        project = get_active_project_or_400(request)
        require_project_admin(request.user, project.pk, request=request)
        batch = get_object_or_404(BatchOperation.objects.filter(project=project), pk=batch_id)
        try:
            return Response(import_undo_preview(project, batch))
        except ImportOperationConflict as exc:
            return api_error_response(
                code=exc.code,
                detail="This import cannot be undone.",
                status_code=status.HTTP_409_CONFLICT,
            )


class GlobalHistoryListView(APIView):
    """List recent history entries across all crops."""

    def get(self, request):
        active_project = get_active_project_or_400(request)
        since = timezone.now() - timedelta(days=30)
        rows = list(
            EntityRevision.objects.filter(
                project=active_project, entity_type="crop", created_at__gte=since
            ).order_by("-created_at")
        )
        payload = build_crop_history_payload(rows, label_crop_in_summary=True)
        return Response(CropHistoryEntrySerializer(payload, many=True).data)


class GlobalHistoryRestoreView(ProjectHistoryActorMixin, APIView):
    """Restore a crop from a global history entry (supports soft-deleted crops)."""

    def post(self, request):
        active_project = get_active_project_or_400(request)
        require_project_admin(request.user, active_project.id, request=request)
        serializer = CropRestoreSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        revision_id = serializer.validated_data['history_id']

        revision = get_object_or_404(
            EntityRevision.objects.filter(project=active_project, entity_type='crop'),
            id=revision_id,
        )
        crop = get_object_or_404(
            Crop.all_objects.filter(project=active_project), pk=revision.object_id,
        )
        self.bind_project_history_actor(active_project)
        ensure_project_checkpoint(active_project, user_name=_current_actor_label(request))
        restore_crop_from_revision(crop, revision)

        return Response(CropSerializer(crop).data, status=status.HTTP_200_OK)
