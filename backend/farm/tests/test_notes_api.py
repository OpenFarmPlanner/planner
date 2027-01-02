"""API tests for media uploads and note attachments."""

from datetime import date, timedelta
from unittest.mock import patch

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework import status
from rest_framework.response import Response
from rest_framework.test import APITestCase as DRFAPITestCase

from farm.models import (
    Bed,
    Crop,
    EntityRevision,
    Field,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectMembership,
)
from farm.tests.api_base import ProjectApiTestCase, User


class MediaUploadApiTest(ProjectApiTestCase):
    def test_media_upload_requires_file_with_structured_error(self):
        response = self.client.post('/openfarmplanner/api/media-files/upload/', {}, format='multipart')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'media_file_required')
        self.assertIn('file', response.data)

    def test_media_upload_rejects_oversized_file_with_structured_error(self):
        upload = SimpleUploadedFile('large.png', b'x' * (10 * 1024 * 1024 + 1), content_type='image/png')
        response = self.client.post(
            '/openfarmplanner/api/media-files/upload/',
            {'file': upload},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'media_file_too_large')
        self.assertIn('file', response.data)

    def test_media_upload_rejects_non_image_file(self):
        upload = SimpleUploadedFile('payload.txt', b'not-an-image', content_type='text/plain')
        response = self.client.post(
            '/openfarmplanner/api/media-files/upload/',
            {'file': upload},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_media_file_type')
        self.assertIn('file', response.data)

    def test_media_upload_rejects_spoofed_image_content_type(self):
        """A non-image payload sent with an image Content-Type must be rejected.

        The Content-Type header and filename are attacker-controlled, so the
        endpoint must validate the actual bytes rather than trusting them.
        """
        upload = SimpleUploadedFile(
            'payload.html',
            b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            content_type='image/png',
        )
        response = self.client.post(
            '/openfarmplanner/api/media-files/upload/',
            {'file': upload},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_media_file_type')
        self.assertIn('file', response.data)

    def test_media_upload_stores_image_with_format_derived_extension(self):
        """A genuine image is stored under an extension derived from its bytes."""
        from io import BytesIO

        from PIL import Image

        from farm.models import MediaFile

        buffer = BytesIO()
        Image.new('RGB', (8, 8), (10, 20, 30)).save(buffer, format='PNG')
        upload = SimpleUploadedFile(
            'evil.html',
            buffer.getvalue(),
            content_type='image/png',
        )
        response = self.client.post(
            '/openfarmplanner/api/media-files/upload/',
            {'file': upload},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        storage_path = response.data['storage_path']
        self.assertTrue(storage_path.endswith('.png'), storage_path)
        self.assertFalse(storage_path.endswith('.html'), storage_path)
        media = MediaFile.objects.get(id=response.data['id'])
        self.assertEqual(media.project, self.project)
        MediaFile.objects.filter(id=media.id).delete()


class NoteAttachmentApiTest(DRFAPITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='attachapiuser', email='attachapi@example.com', password='testpass', is_active=True)
        self.project = Project.objects.create(name='Attachment API Project', slug='attachment-api-project')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        self.location = Location.objects.create(name="Attachment Location", project=self.project)
        self.field = Field.objects.create(name="Attachment Field", location=self.location, project=self.project)
        self.bed = Bed.objects.create(name="Attachment Bed", field=self.field, project=self.project)
        self.crop = Crop.objects.create(
            name="Attachment Crop",
            growth_duration_days=7,
            harvest_duration_days=2,
            project=self.project,
        )
        self.plan = PlantingPlan.objects.create(
            crop=self.crop,
            bed=self.bed,
            planting_date=date(2024, 3, 1),
            project=self.project,
        )

    def test_attachment_upload_requires_image_with_structured_error(self):
        response = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'note_attachment_image_required')
        self.assertIn('image', response.data)

    @patch('farm.notes.views.process_note_image')
    def test_upload_list_delete_attachment(self, mock_process):
        mock_process.return_value = (
            SimpleUploadedFile('processed.webp', b'processed', content_type='image/webp'),
            {
                'width': 1280,
                'height': 720,
                'size_bytes': 9,
                'mime_type': 'image/webp',
            },
        )
        upload = SimpleUploadedFile('raw.jpg', b'raw', content_type='image/jpeg')

        upload_response = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {'image': upload, 'caption': '  Field edge  '},
            format='multipart',
        )
        self.assertEqual(upload_response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(upload_response.data['caption'], '  Field edge  ')
        self.assertLessEqual(upload_response.data['width'], 1280)

        list_response = self.client.get(f'/openfarmplanner/api/notes/{self.plan.id}/attachments/')
        self.assertEqual(list_response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(list_response.data), 1)

        attachment_id = upload_response.data['id']
        delete_response = self.client.delete(f'/openfarmplanner/api/attachments/{attachment_id}/')
        self.assertEqual(delete_response.status_code, status.HTTP_204_NO_CONTENT)

    @patch('farm.notes.views.process_note_image')
    def test_attachment_upload_rejects_invalid_caption_before_processing(self, mock_process):
        caption_limit = NoteAttachment._meta.get_field('caption').max_length
        invalid_captions = {
            'overlong': 'x' * (caption_limit + 1),
            'overlong after whitespace': f" {'x' * caption_limit}",
            'null character': 'caption\x00suffix',
        }

        for case, caption in invalid_captions.items():
            with self.subTest(case=case):
                upload = SimpleUploadedFile('raw.jpg', b'raw', content_type='image/jpeg')
                response = self.client.post(
                    f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
                    {'image': upload, 'caption': caption},
                    format='multipart',
                )

                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIn('caption', response.data)

        mock_process.assert_not_called()


    @patch(
        'farm.notes.views.process_note_image',
        side_effect=__import__('farm.image_processing', fromlist=['ImageProcessingBackendUnavailableError']).ImageProcessingBackendUnavailableError('Image processing backend is not available. Install Pillow in the backend environment.'),
    )
    def test_attachment_upload_returns_503_when_processing_backend_missing(self, _mock_process):
        upload = SimpleUploadedFile('raw.jpg', b'raw', content_type='image/jpeg')
        response = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {'image': upload},
            format='multipart',
        )
        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(response.data['code'], 'image_processing_unavailable')

    @patch(
        'farm.notes.views.process_note_image',
        side_effect=__import__('farm.image_processing', fromlist=['ImageProcessingError']).ImageProcessingError('bad image'),
    )
    def test_invalid_attachment_upload_returns_400(self, _mock_process):
        upload = SimpleUploadedFile('not-image.txt', b'text', content_type='text/plain')
        response = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {'image': upload},
            format='multipart',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_note_attachment_image')

    def test_attachment_limit_returns_structured_error(self):
        NoteAttachment.objects.bulk_create([
            NoteAttachment(
                planting_plan=self.plan,
                project=self.project,
                image=f'note-attachments/existing-{index}.webp',
            )
            for index in range(10)
        ])
        upload = SimpleUploadedFile('raw.jpg', b'raw', content_type='image/jpeg')

        response = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {'image': upload},
            format='multipart',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'note_attachment_limit_reached')
        self.assertEqual(response.data['limit'], 10)

    def test_list_attachments_for_other_project_is_forbidden(self):
        other_user = User.objects.create_user(username='attachother', email='attachother@example.com', password='testpass', is_active=True)
        other_project = Project.objects.create(name='Other Attachment Project', slug='other-attachment-project')
        ProjectMembership.objects.create(user=other_user, project=other_project, role='admin')

        self.client.force_authenticate(user=other_user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(other_project.id)

        response = self.client.get(f'/openfarmplanner/api/notes/{self.plan.id}/attachments/')
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)


class NoteAttachmentRestoreApiTest(DRFAPITestCase):
    """Undo of a single photo deletion (#3450)."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='photoundo', email='photoundo@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(name='Photo Undo', slug='photo-undo')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        location = Location.objects.create(name='Undo Location', project=self.project)
        field = Field.objects.create(name='Undo Field', location=location, project=self.project)
        bed = Bed.objects.create(name='Undo Bed', field=field, project=self.project)
        crop = Crop.objects.create(
            name='Undo Crop', growth_duration_days=7, harvest_duration_days=2,
            project=self.project,
        )
        self.plan = PlantingPlan.objects.create(
            crop=crop, bed=bed, planting_date=date(date.today().year, 3, 1), project=self.project,
        )
        self.addCleanup(self._delete_files)

    def _delete_files(self) -> None:
        for name in getattr(self, 'files', []):
            default_storage.delete(name)

    def _photo(self, caption: str) -> NoteAttachment:
        attachment = NoteAttachment(
            planting_plan=self.plan, project=self.project, caption=caption,
            created_by=self.user,
        )
        attachment.image.save('photo.webp', ContentFile(b'image'), save=False)
        attachment.save()
        self.files = [*getattr(self, 'files', []), attachment.image.name]
        # Real uploads are seconds apart; the history keeps milliseconds only.
        NoteAttachment.objects.filter(pk=attachment.pk).update(
            created_at=attachment.created_at + timedelta(seconds=len(self.files)),
        )
        return attachment

    def _delete(self, attachment_id: int) -> None:
        response = self.client.delete(f'/openfarmplanner/api/attachments/{attachment_id}/')
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)

    def _restore(self, attachment_id: int, **headers: str) -> Response:
        return self.client.post(
            f'/openfarmplanner/api/attachments/{attachment_id}/restore/', **headers,
        )

    def _listed(self) -> list[dict]:
        response = self.client.get(f'/openfarmplanner/api/notes/{self.plan.id}/attachments/')
        return [dict(item) for item in response.data]

    def test_restore_brings_back_the_same_photo_in_place_once(self) -> None:
        self._photo('first')
        middle = self._photo('middle')
        self._photo('last')
        before = self._listed()
        self._delete(middle.pk)

        response = self._restore(middle.pk)
        again = self._restore(middle.pk)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(again.status_code, status.HTTP_200_OK)
        after = self._listed()
        self.assertEqual([item['id'] for item in after], [item['id'] for item in before])
        self.assertEqual(
            [(item['caption'], item['image']) for item in after],
            [(item['caption'], item['image']) for item in before],
        )
        self.assertEqual(after[1]['created_by'], self.user.pk)
        actions = list(
            EntityRevision.objects
            .filter(project=self.project, entity_type='note_attachment', object_id=middle.pk)
            .order_by('created_at', 'id')
            .values_list('action', flat=True)
        )
        self.assertEqual(
            actions[-2:], [EntityRevision.ACTION_DELETED, EntityRevision.ACTION_RESTORED],
        )

    def test_restore_is_refused_for_other_projects_and_unknown_photos(self) -> None:
        photo = self._photo('mine')
        self._delete(photo.pk)
        stranger = User.objects.create_user(
            username='stranger', email='stranger@example.com', password='testpass', is_active=True,
        )
        other = Project.objects.create(name='Elsewhere', slug='elsewhere')
        ProjectMembership.objects.create(user=stranger, project=other, role='admin')

        self.client.force_authenticate(user=stranger)
        cross = self._restore(photo.pk, HTTP_X_PROJECT_ID=str(other.pk))
        foreign = self._restore(photo.pk)
        self.client.force_authenticate(user=self.user)
        unknown = self._restore(photo.pk + 1000)

        self.assertEqual(cross.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(foreign.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(unknown.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(unknown.data['code'], 'note_attachment_not_restorable')
        self.assertFalse(NoteAttachment.objects.filter(pk=photo.pk).exists())

    def test_restore_is_refused_when_the_image_is_gone_or_the_note_is_full(self) -> None:
        gone = self._photo('gone')
        full = self._photo('full')
        self._delete(gone.pk)
        self._delete(full.pk)
        default_storage.delete(gone.image.name)
        for index in range(10):
            self._photo(f'other {index}')

        gone_response = self._restore(gone.pk)
        full_response = self._restore(full.pk)

        self.assertEqual(gone_response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(full_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(full_response.data['code'], 'note_attachment_limit_reached')
        self.assertEqual(NoteAttachment.objects.filter(planting_plan=self.plan).count(), 10)


class ContinuingPerennialDocumentationApiTest(DRFAPITestCase):
    """Documentation exception for continuing perennials in later seasons (#2057)."""

    def setUp(self):
        from farm.models import Season

        self.user = User.objects.create_user(
            username='perennialdocs', email='perennialdocs@example.com',
            password='testpass', is_active=True,
        )
        self.project = Project.objects.create(
            name='Perennial Docs Project', slug='perennial-docs-project',
        )
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_authenticate(user=self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        self.season_2023 = Season.objects.create(
            project=self.project, start_date=date(2023, 1, 1), end_date=date(2023, 12, 31),
        )
        self.season_2024 = Season.objects.create(
            project=self.project, start_date=date(2024, 1, 1), end_date=date(2024, 12, 31),
        )
        self.season_2025 = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        self.season_2026 = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.season_2031 = Season.objects.create(
            project=self.project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
        )

        self.location = Location.objects.create(name='Docs Location', project=self.project)
        self.field = Field.objects.create(
            name='Docs Field', location=self.location, project=self.project,
        )
        self.bed = Bed.objects.create(
            name='Docs Bed', field=self.field, project=self.project, area_sqm=20,
        )
        self.other_bed = Bed.objects.create(
            name='Other Docs Bed', field=self.field, project=self.project, area_sqm=20,
        )
        self.perennial_crop = Crop.objects.create(
            name='Asparagus Docs', project=self.project, life_cycle='perennial',
            standing_time_years=6, annual_harvest_window='04-15/06-20',
            cultivation_types=['direct_sowing'],
        )
        self.other_crop = Crop.objects.create(
            name='Rhubarb Docs', project=self.project, life_cycle='perennial',
            standing_time_years=6, annual_harvest_window='04-01/06-01',
            cultivation_types=['direct_sowing'],
        )
        self.annual_crop = Crop.objects.create(
            name='Winter Leek Docs', project=self.project, life_cycle='annual',
            growth_duration_days=180, harvest_duration_days=60,
            cultivation_types=['direct_sowing'],
        )

        self.plan = PlantingPlan.objects.create(
            project=self.project, season=self.season_2024, crop=self.perennial_crop,
            bed=self.bed, planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL,
            planting_date=date(2024, 4, 10), clearing_date=date(2030, 10, 1),
            area_usage_sqm=8, cultivation_type='direct_sowing', notes='',
        )
        self.cleared_plan = PlantingPlan.objects.create(
            project=self.project, season=self.season_2024, crop=self.perennial_crop,
            bed=self.other_bed, planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL,
            planting_date=date(2024, 4, 10), clearing_date=date(2025, 9, 1),
            area_usage_sqm=4, cultivation_type='direct_sowing', notes='Cleared',
        )
        self.annual_carried = PlantingPlan.objects.create(
            project=self.project, season=self.season_2025, crop=self.annual_crop,
            bed=self.other_bed, planning_type=PlantingPlan.PLANNING_TYPE_SINGLE_CYCLE,
            planting_date=date(2025, 9, 1), harvest_date=date(2026, 2, 15),
            harvest_end_date=date(2026, 4, 15), area_usage_sqm=4,
            cultivation_type='direct_sowing', notes='Annual original',
        )

    def _season_headers(self, season_id: int, project_id: int | None = None) -> dict[str, str]:
        return {
            'HTTP_X_PROJECT_ID': str(project_id if project_id is not None else self.project.id),
            'HTTP_X_SEASON_ID': str(season_id),
        }

    def _make_png(self) -> SimpleUploadedFile:
        from io import BytesIO

        from PIL import Image

        buf = BytesIO()
        Image.new('RGB', (16, 16), (30, 120, 60)).save(buf, format='PNG')
        return SimpleUploadedFile('field.png', buf.getvalue(), content_type='image/png')

    def test_list_and_detail_expose_can_edit_documentation_flag(self):
        list_res = self.client.get(
            '/openfarmplanner/api/planting-plans/',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        rows = {row['id']: row for row in list_res.data['results']}
        self.assertTrue(rows[self.plan.id]['carried_over'])
        self.assertTrue(rows[self.plan.id]['can_edit_documentation'])
        self.assertTrue(rows[self.annual_carried.id]['carried_over'])
        self.assertFalse(rows[self.annual_carried.id]['can_edit_documentation'])
        self.assertNotIn(self.cleared_plan.id, rows)

        detail_2026 = self.client.get(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/?across_seasons=true&record_season={self.season_2026.id}',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(detail_2026.status_code, status.HTTP_200_OK)
        self.assertTrue(detail_2026.data['carried_over'])
        self.assertTrue(detail_2026.data['can_edit_documentation'])

        detail_2031 = self.client.get(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/?across_seasons=true&record_season={self.season_2031.id}',
            **self._season_headers(self.season_2031.id),
        )
        self.assertEqual(detail_2031.status_code, status.HTTP_200_OK)
        self.assertFalse(detail_2031.data['carried_over'])
        self.assertFalse(detail_2031.data['can_edit_documentation'])

    def test_first_note_and_first_photo_from_later_season_share_original_plan(self):
        patch_res = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
            {'notes': 'Strong spears in 2026', 'project': self.project.id},
            format='json',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['id'], self.plan.id)
        self.assertEqual(patch_res.data['notes'], 'Strong spears in 2026')
        self.assertTrue(patch_res.data['carried_over'])
        self.assertTrue(patch_res.data['can_edit_documentation'])

        upload_res = self.client.post(
            f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
            {'image': self._make_png(), 'caption': 'May 2026'},
            format='multipart',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(upload_res.status_code, status.HTTP_201_CREATED)
        attachment_id = upload_res.data['id']
        attachment = NoteAttachment.objects.get(pk=attachment_id)
        self.assertEqual(attachment.planting_plan_id, self.plan.id)
        self.assertEqual(attachment.project_id, self.project.id)

        try:
            for season_id in (self.season_2024.id, self.season_2026.id):
                detail = self.client.get(
                    f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
                    **self._season_headers(season_id),
                )
                self.assertEqual(detail.status_code, status.HTTP_200_OK)
                self.assertEqual(detail.data['notes'], 'Strong spears in 2026')
                self.assertEqual(detail.data['note_attachment_count'], 1)
                self.assertEqual(detail.data['season'], self.season_2024.id)
                self.assertEqual(detail.data['clearing_date'], '2030-10-01')

            delete_res = self.client.delete(
                f'/openfarmplanner/api/attachments/{attachment_id}/',
                **self._season_headers(self.season_2026.id),
            )
            self.assertEqual(delete_res.status_code, status.HTTP_204_NO_CONTENT)
            self.assertEqual(NoteAttachment.objects.filter(planting_plan=self.plan).count(), 0)

            restore_url = f'/openfarmplanner/api/attachments/{attachment_id}/restore/'
            # An earlier season does not document this plan, as for deleting.
            denied = self.client.post(restore_url, **self._season_headers(self.season_2023.id))
            self.assertEqual(denied.status_code, status.HTTP_404_NOT_FOUND)
            restored = self.client.post(restore_url, **self._season_headers(self.season_2026.id))
            self.assertEqual(restored.status_code, status.HTTP_200_OK)
            self.assertEqual(restored.data['caption'], 'May 2026')
        finally:
            NoteAttachment.objects.filter(pk=attachment_id).delete()

    def test_mixed_note_and_protected_fields_are_atomically_rejected(self):
        other_project = Project.objects.create(
            name='Other Docs Project', slug='other-docs-project',
        )
        payloads = {
            'bed': {'notes': 'Bypass', 'bed': self.other_bed.id},
            'season': {'notes': 'Bypass', 'season': self.season_2026.id},
            'area': {'notes': 'Bypass', 'area_usage_sqm': '12.00'},
            'clearing_date': {'notes': 'Bypass', 'clearing_date': '2035-01-01'},
            'crop': {'notes': 'Bypass', 'crop': self.other_crop.id},
            'planting_date': {'notes': 'Bypass', 'planting_date': '2024-05-01'},
            'other_project': {'notes': 'Bypass', 'project': other_project.id},
        }
        for label, payload in payloads.items():
            with self.subTest(field=label):
                res = self.client.patch(
                    f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
                    payload,
                    format='json',
                    **self._season_headers(self.season_2026.id),
                )
                self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
                self.plan.refresh_from_db()
                self.assertEqual(self.plan.notes, '')
                self.assertEqual(self.plan.bed_id, self.bed.id)
                self.assertEqual(self.plan.season_id, self.season_2024.id)
                self.assertEqual(self.plan.area_usage_sqm, 8)
                self.assertEqual(self.plan.clearing_date, date(2030, 10, 1))
                self.assertEqual(self.plan.crop_id, self.perennial_crop.id)
                self.assertEqual(self.plan.planting_date, date(2024, 4, 10))

        put_res = self.client.put(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
            {'notes': 'Bypass via PUT'},
            format='json',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(put_res.status_code, status.HTTP_404_NOT_FOUND)
        self.plan.refresh_from_db()
        self.assertEqual(self.plan.notes, '')

        del_res = self.client.delete(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
            **self._season_headers(self.season_2026.id),
        )
        self.assertEqual(del_res.status_code, status.HTTP_404_NOT_FOUND)
        self.assertTrue(PlantingPlan.objects.filter(pk=self.plan.id).exists())

    def test_custom_non_calendar_season_ranges_respect_actual_bounds(self):
        from farm.models import Season

        custom_origin = Season.objects.create(
            project=self.project, start_date=date(2024, 10, 1), end_date=date(2025, 9, 30),
        )
        custom_next = Season.objects.create(
            project=self.project, start_date=date(2025, 10, 1), end_date=date(2026, 9, 30),
        )
        custom_after = Season.objects.create(
            project=self.project, start_date=date(2027, 10, 1), end_date=date(2028, 9, 30),
        )
        custom_plan = PlantingPlan.objects.create(
            project=self.project, season=custom_origin, crop=self.perennial_crop,
            bed=self.bed, planning_type=PlantingPlan.PLANNING_TYPE_PERENNIAL,
            planting_date=date(2024, 11, 1), clearing_date=date(2027, 3, 31),
            area_usage_sqm=5, cultivation_type='direct_sowing', notes='',
        )

        ok_patch = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{custom_plan.id}/',
            {'notes': 'Autumn-to-autumn season note'},
            format='json',
            **self._season_headers(custom_next.id),
        )
        self.assertEqual(ok_patch.status_code, status.HTTP_200_OK)
        self.assertEqual(ok_patch.data['notes'], 'Autumn-to-autumn season note')

        ok_photo = self.client.post(
            f'/openfarmplanner/api/notes/{custom_plan.id}/attachments/',
            {'image': self._make_png()},
            format='multipart',
            **self._season_headers(custom_next.id),
        )
        self.assertEqual(ok_photo.status_code, status.HTTP_201_CREATED)
        NoteAttachment.objects.filter(pk=ok_photo.data['id']).delete()

        denied_patch = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{custom_plan.id}/',
            {'notes': 'After clearing'},
            format='json',
            **self._season_headers(custom_after.id),
        )
        self.assertEqual(denied_patch.status_code, status.HTTP_404_NOT_FOUND)

        denied_photo = self.client.post(
            f'/openfarmplanner/api/notes/{custom_plan.id}/attachments/',
            {'image': self._make_png()},
            format='multipart',
            **self._season_headers(custom_after.id),
        )
        self.assertEqual(denied_photo.status_code, status.HTTP_404_NOT_FOUND)

    def test_denies_annual_cleared_earlier_and_cross_project_plans(self):
        # Annual carried over stays locked.
        self.assertEqual(
            self.client.patch(
                f'/openfarmplanner/api/planting-plans/{self.annual_carried.id}/',
                {'notes': 'No'},
                format='json',
                **self._season_headers(self.season_2026.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.client.post(
                f'/openfarmplanner/api/notes/{self.annual_carried.id}/attachments/',
                {'image': self._make_png()},
                format='multipart',
                **self._season_headers(self.season_2026.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        # Cleared perennial stays locked in later seasons.
        self.assertEqual(
            self.client.patch(
                f'/openfarmplanner/api/planting-plans/{self.cleared_plan.id}/',
                {'notes': 'No'},
                format='json',
                **self._season_headers(self.season_2026.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        # Earlier season stays locked.
        self.assertEqual(
            self.client.patch(
                f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
                {'notes': 'No'},
                format='json',
                **self._season_headers(self.season_2023.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        # Cross-project denial.
        other_user = User.objects.create_user(
            username='otherperennial', email='otherperennial@example.com',
            password='testpass', is_active=True,
        )
        other_project = Project.objects.create(
            name='Other Perennial Project', slug='other-perennial-project',
        )
        ProjectMembership.objects.create(user=other_user, project=other_project, role='admin')
        self.client.force_authenticate(user=other_user)
        self.assertEqual(
            self.client.patch(
                f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
                {'notes': 'Cross project'},
                format='json',
                **self._season_headers(self.season_2026.id, project_id=other_project.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.client.post(
                f'/openfarmplanner/api/notes/{self.plan.id}/attachments/',
                {'image': self._make_png()},
                format='multipart',
                **self._season_headers(self.season_2026.id, project_id=other_project.id),
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_originating_season_remains_fully_editable(self):
        res = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{self.plan.id}/',
            {'notes': 'Origin edit', 'area_usage_sqm': '10.00'},
            format='json',
            **self._season_headers(self.season_2024.id),
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['notes'], 'Origin edit')
        self.assertEqual(str(res.data['area_usage_sqm']), '10.00')
        self.assertFalse(res.data['carried_over'])
        self.assertTrue(res.data['can_edit_documentation'])

