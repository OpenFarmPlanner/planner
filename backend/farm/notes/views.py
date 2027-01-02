"""API endpoints for media uploads and note image attachments."""

from django.core.files.storage import default_storage
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import parsers, status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from config.responses import api_error_response
from farm.history import _current_actor_label, _serialize_instance, record_entity_revision
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.project_restore import ensure_project_checkpoint, retain_upload_paths
from farm.image_processing import (
    ImageProcessingBackendUnavailableError,
    ImageProcessingError,
    process_note_image,
    validate_image_upload,
)
from farm.models import (
    EntityRevision,
    MediaFile,
    NoteAttachment,
    PlantingPlan,
    crop_media_upload_path,
)
from farm.project_context import get_active_project_or_400, resolve_season_id_from_request
from farm.services.note_attachment_restore import (
    MAX_ATTACHMENTS_PER_NOTE,
    NoteAttachmentLimitReached,
    NoteAttachmentNotRestorable,
    restore_note_attachment,
)
from farm.services.seasonal_harvest import scope_plans_for_documentation

from .serializers import NoteAttachmentSerializer, NoteAttachmentUploadSerializer

MAX_MEDIA_UPLOAD_BYTES = 10 * 1024 * 1024
ALLOWED_MEDIA_UPLOAD_CONTENT_TYPES = {
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
}


def _attachment_limit_error() -> Response:
    return api_error_response(
        code='note_attachment_limit_reached',
        detail=f'Attachment limit per note reached ({MAX_ATTACHMENTS_PER_NOTE}).',
        status_code=status.HTTP_400_BAD_REQUEST,
        limit=MAX_ATTACHMENTS_PER_NOTE,
    )


def _upload_field_error(*, code: str, field: str, detail: str) -> Response:
    """Return a structured upload error while retaining DRF's field array."""
    return api_error_response(
        code=code,
        detail=detail,
        status_code=status.HTTP_400_BAD_REQUEST,
        **{field: [detail]},
    )


class MediaFileUploadView(ProjectHistoryActorMixin, APIView):
    parser_classes = [parsers.MultiPartParser, parsers.FormParser]

    def post(self, request):
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        active_project = get_active_project_or_400(request)
        upload = request.FILES.get('file')
        if upload is None:
            return _upload_field_error(code='media_file_required', field='file', detail='This field is required.')
        if upload.size > MAX_MEDIA_UPLOAD_BYTES:
            return _upload_field_error(
                code='media_file_too_large',
                field='file',
                detail='File is too large. Maximum allowed size is 10 MB.',
            )
        content_type = (getattr(upload, 'content_type', '') or '').lower()
        if content_type not in ALLOWED_MEDIA_UPLOAD_CONTENT_TYPES:
            return _upload_field_error(
                code='invalid_media_file_type',
                field='file',
                detail='Unsupported file type. Only image uploads are allowed.',
            )

        # The client-supplied Content-Type header and filename are both
        # attacker-controlled, so validate the actual bytes and derive the
        # stored extension from the decoded image format. Without this a member
        # could upload HTML/SVG/script content under an image/* header and have
        # it persisted with a dangerous extension (stored-XSS vector).
        try:
            extension, _mime_type = validate_image_upload(upload)
        except ImageProcessingBackendUnavailableError as exc:
            return api_error_response(
                code='image_processing_unavailable',
                detail=str(exc),
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except ImageProcessingError:
            return _upload_field_error(
                code='invalid_media_file_type',
                field='file',
                detail='Unsupported file type. Only image uploads are allowed.',
            )

        self.bind_project_history_actor(active_project)
        ensure_project_checkpoint(active_project, user_name=_current_actor_label(request))
        rel_path = crop_media_upload_path(None, f'image.{extension}')
        saved_path = default_storage.save(rel_path, upload)
        media = MediaFile.objects.create(
            project=active_project, storage_path=saved_path, orphaned_at=timezone.now(),
        )
        record_entity_revision(
            project=active_project,
            entity_type='media_file',
            object_id=media.pk,
            action=EntityRevision.ACTION_CREATED,
            snapshot=_serialize_instance(media),
            user_name=_current_actor_label(request),
        )
        return Response({'id': media.id, 'storage_path': media.storage_path, 'uploaded_at': media.uploaded_at}, status=status.HTTP_201_CREATED)


class NoteAttachmentListCreateView(ProjectHistoryActorMixin, APIView):
    """List and upload image attachments for a planting plan note."""

    parser_classes = [parsers.MultiPartParser, parsers.FormParser]

    def get(self, request, note_id: int):
        active_project = get_active_project_or_400(request)
        plan = get_object_or_404(PlantingPlan, pk=note_id, project=active_project)
        attachments = plan.attachments.all()
        serializer = NoteAttachmentSerializer(attachments, many=True, context={'request': request})
        return Response(serializer.data)

    def post(self, request, note_id: int):
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        active_project = get_active_project_or_400(request)
        season_id = resolve_season_id_from_request(request)
        plans = scope_plans_for_documentation(active_project.pk, season_id)
        plan = get_object_or_404(plans, pk=note_id)

        if plan.attachments.count() >= MAX_ATTACHMENTS_PER_NOTE:
            return _attachment_limit_error()

        upload = request.FILES.get('image')
        if upload is None:
            return _upload_field_error(
                code='note_attachment_image_required',
                field='image',
                detail='This field is required.',
            )

        upload_serializer = NoteAttachmentUploadSerializer(data={
            'caption': request.data.get('caption', ''),
        })
        upload_serializer.is_valid(raise_exception=True)
        caption = upload_serializer.validated_data['caption']

        try:
            content, metadata = process_note_image(upload)
        except ImageProcessingBackendUnavailableError as exc:
            return api_error_response(
                code='image_processing_unavailable',
                detail=str(exc),
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except ImageProcessingError as exc:
            return api_error_response(
                code='invalid_note_attachment_image',
                detail=str(exc),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        self.bind_project_history_actor(active_project)
        ensure_project_checkpoint(active_project, user_name=_current_actor_label(request))
        attachment = NoteAttachment(
            planting_plan=plan,
            caption=caption,
            created_by=request.user if request.user.is_authenticated else None,
            updated_by=request.user if request.user.is_authenticated else None,
            project=plan.project,
            width=metadata['width'],
            height=metadata['height'],
            size_bytes=metadata['size_bytes'],
            mime_type=metadata['mime_type'],
        )
        attachment.image.save(str(metadata.get('filename', 'processed.webp')), content, save=False)
        attachment.save()

        serializer = NoteAttachmentSerializer(attachment, context={'request': request})
        record_entity_revision(
            project=attachment.project,
            entity_type='note_attachment',
            object_id=attachment.pk,
            action=EntityRevision.ACTION_CREATED,
            snapshot=_serialize_instance(attachment),
            user_name=_current_actor_label(request),
        )
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class NoteAttachmentDeleteView(ProjectHistoryActorMixin, APIView):
    """Delete a note attachment."""

    def delete(self, request, attachment_id: int):
        active_project = get_active_project_or_400(request)
        attachments = NoteAttachment.objects.filter(project=active_project)
        season_id = resolve_season_id_from_request(request)
        if season_id is not None:
            attachments = attachments.filter(
                planting_plan__in=scope_plans_for_documentation(active_project.pk, season_id),
            )
        attachment = get_object_or_404(attachments, pk=attachment_id)
        self.bind_project_history_actor(active_project)
        ensure_project_checkpoint(active_project, user_name=_current_actor_label(request))
        attachment_id = attachment.pk
        attachment_project = attachment.project
        snapshot = _serialize_instance(attachment)
        paths = {attachment.image.name} if attachment.image.name else set()
        retain_upload_paths(active_project, paths)
        attachment.delete()
        record_entity_revision(
            project=attachment_project,
            entity_type='note_attachment',
            object_id=attachment_id,
            action=EntityRevision.ACTION_DELETED,
            snapshot=snapshot,
            changed_fields=[],
            user_name=_current_actor_label(request),
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class NoteAttachmentRestoreView(ProjectHistoryActorMixin, APIView):
    """Undo the deletion of one note attachment."""

    def post(self, request: Request, attachment_id: int) -> Response:
        active_project = get_active_project_or_400(request)
        season_id = resolve_season_id_from_request(request)
        self.bind_project_history_actor(active_project)
        try:
            attachment = restore_note_attachment(
                active_project, attachment_id,
                season_id=season_id, user_name=_current_actor_label(request),
            )
        except NoteAttachmentNotRestorable:
            return api_error_response(
                code='note_attachment_not_restorable',
                detail='This photo can no longer be restored.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        except NoteAttachmentLimitReached:
            return _attachment_limit_error()
        serializer = NoteAttachmentSerializer(attachment, context={'request': request})
        return Response(serializer.data)
