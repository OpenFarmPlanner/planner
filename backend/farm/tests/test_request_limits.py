"""Tests for raised batch/import limits and structured limit error codes (#2595)."""

from __future__ import annotations

from datetime import date

from django.conf import settings
from django.core import signing
from rest_framework import status

from farm.models import (
    Bed,
    BedLayout,
    Crop,
    EntityRevision,
    Location,
    PlantingPlan,
    PublicCrop,
    Season,
)
from farm.services.area_removal import MAX_TARGETS
from farm.services.graphic_area_moves import MAX_AREA_MOVE_GROUPS, MAX_AREA_MOVE_IDS
from farm.services.growing_area_import.limits import MAX_IMPORT_AREAS
from farm.structure.views import BULK_BED_UNDO_SALT
from farm.tests.api_base import ProjectApiTestCase


class RaisedBulkAndImportLimitsTest(ProjectApiTestCase):
    """Verify raised limits for bulk bed creation (1,000) and growing-area import (5,000)."""

    def test_upload_memory_limit_supports_large_import_payloads(self) -> None:
        self.assertGreaterEqual(settings.DATA_UPLOAD_MAX_MEMORY_SIZE, 10 * 1024 * 1024)

    def test_bulk_create_900_beds_in_large_parcel_and_undo_with_compact_header(self) -> None:
        self.field.length_m = 140
        self.field.width_m = 80
        self.field.area_sqm = 11200
        self.field.save(update_fields=['length_m', 'width_m', 'area_sqm'])

        payload = {
            'field': self.field.id,
            'beds': [
                {
                    'name': f'B {index + 1}',
                    'length_m': 10,
                    'width_m': 0.75,
                    'layout': {
                        'x': float((index % 67) * 12),
                        'y': float((index // 67) * 105),
                        'runs_across_parcel': False,
                    },
                }
                for index in range(900)
            ],
        }
        response = self.client.post(
            '/openfarmplanner/api/beds/bulk-create/', payload, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(len(response.data), 900)
        self.assertEqual(Bed.objects.filter(field=self.field, name__startswith='B ').count(), 900)
        self.assertEqual(BedLayout.objects.filter(project=self.project).count(), 900)

        undo_token = response['X-Bulk-Bed-Undo']
        self.assertLess(len(undo_token), 1024)

        undo = self.client.post(
            '/openfarmplanner/api/beds/undo-bulk-create/',
            {'token': undo_token},
            format='json',
        )
        self.assertEqual(undo.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(Bed.objects.filter(field=self.field, name__startswith='B ').count(), 0)
        self.assertEqual(BedLayout.objects.filter(project=self.project).count(), 0)

    def test_bulk_create_accepts_1000_beds_and_rejects_1001(self) -> None:
        self.field.length_m = 200
        self.field.width_m = 100
        self.field.area_sqm = 20000
        self.field.save(update_fields=['length_m', 'width_m', 'area_sqm'])

        payload_1000 = {
            'field': self.field.id,
            'beds': [
                {'name': f'K {index + 1}', 'length_m': 10, 'width_m': 0.75}
                for index in range(1000)
            ],
        }
        created = self.client.post(
            '/openfarmplanner/api/beds/bulk-create/', payload_1000, format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED)
        self.assertEqual(len(created.data), 1000)

        payload_1001 = {
            'field': self.field.id,
            'beds': [
                {'name': f'Over {index + 1}', 'length_m': 10, 'width_m': 0.75}
                for index in range(1001)
            ],
        }
        rejected = self.client.post(
            '/openfarmplanner/api/beds/bulk-create/', payload_1001, format='json',
        )
        self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)

    def test_undo_bulk_create_still_accepts_legacy_v1_token(self) -> None:
        bed = Bed.objects.create(
            project=self.project, field=self.field, name='Legacy Undo 1', length_m=10, width_m=1,
        )
        legacy_token = signing.dumps(
            {
                'project': self.project.pk,
                'user': self.user.pk,
                'beds': {str(bed.pk): [bed.updated_at.isoformat(), None]},
            },
            salt=BULK_BED_UNDO_SALT,
        )
        response = self.client.post(
            '/openfarmplanner/api/beds/undo-bulk-create/',
            {'token': legacy_token},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(Bed.objects.filter(pk=bed.pk).exists())
        self.assertTrue(
            EntityRevision.objects.filter(
                project=self.project,
                entity_type='bed',
                object_id=bed.pk,
                action=EntityRevision.ACTION_DELETED,
            ).exists()
        )

    def test_undo_bulk_create_preserves_later_dated_geometry_history(self) -> None:
        from farm.models import GrowingAreaGeometryVersion

        year = date.today().year
        Season.objects.create(
            project=self.project,
            start_date=date(year, 1, 1),
            end_date=date(year, 12, 31),
        )
        future_season = Season.objects.create(
            project=self.project,
            start_date=date(year + 1, 1, 1),
            end_date=date(year + 1, 12, 31),
        )
        created = self.client.post(
            '/openfarmplanner/api/beds/bulk-create/',
            {
                'field': self.field.id,
                'beds': [
                    {'name': 'Undo Geo 1', 'length_m': 10, 'width_m': 1},
                    {'name': 'Undo Geo 2', 'length_m': 10, 'width_m': 1},
                ],
            },
            format='json',
        )
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        undo_token = created['X-Bulk-Bed-Undo']
        first_bed = Bed.objects.get(pk=created.data[0]['id'])

        # Simulate a confirmed future-season physical change that does not alter bed.updated_at.
        future_version = GrowingAreaGeometryVersion.objects.create(
            project=self.project,
            bed=first_bed,
            parent_field=self.field,
            effective_from=future_season.start_date,
            state=GrowingAreaGeometryVersion.STATE_ACTIVE,
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            length_m=12,
            width_m=1,
        )

        undo = self.client.post(
            '/openfarmplanner/api/beds/undo-bulk-create/',
            {'token': undo_token},
            format='json',
        )
        self.assertEqual(undo.status_code, status.HTTP_409_CONFLICT, undo.data)
        self.assertEqual(undo.data['code'], 'bulk_bed_undo_conflict')
        self.assertTrue(Bed.objects.filter(pk=first_bed.pk).exists())
        self.assertTrue(GrowingAreaGeometryVersion.objects.filter(pk=future_version.pk).exists())

    def test_growing_area_import_allows_5000_areas_and_rejects_5001(self) -> None:
        self.assertEqual(MAX_IMPORT_AREAS, 5000)
        areas = [{'type': 'location', 'name': 'Bulk Loc'}]
        areas.append({'type': 'field', 'location': 'Bulk Loc', 'name': 'Bulk Field'})
        for index in range(MAX_IMPORT_AREAS - 2):
            areas.append({
                'type': 'bed',
                'location': 'Bulk Loc',
                'field': 'Bulk Field',
                'name': f'Bed {index + 1}',
                'length_m': 10,
                'width_m': 1,
            })

        preview = self.client.post(
            '/openfarmplanner/api/growing-area-imports/preview/',
            {'areas': areas},
            format='json',
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['summary']['total'], MAX_IMPORT_AREAS)
        self.assertTrue(preview.data['can_apply'])

        too_many = self.client.post(
            '/openfarmplanner/api/growing-area-imports/preview/',
            {'areas': [*areas, {'type': 'location', 'name': 'Extra Loc'}]},
            format='json',
        )
        self.assertEqual(too_many.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(too_many.data['code'], 'growing_area_import_too_large')


class StructuredUnchangedLimitErrorsTest(ProjectApiTestCase):
    """Verify every unchanged backend cap returns a structured error code."""

    def test_planting_plan_import_limit_code(self) -> None:
        rows = [{'crop': 'Carrot', 'bed': 'Bed 1'} for _ in range(5001)]
        response = self.client.post(
            '/openfarmplanner/api/planting-plan-imports/preview/',
            {'plans': rows},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'planting_plan_import_too_large')

    def test_area_removal_limit_code(self) -> None:
        ids = list(range(1, MAX_TARGETS + 2))
        preview = self.client.post(
            '/openfarmplanner/api/growing-area-removal/preview/',
            {'kind': 'bed', 'ids': ids},
            format='json',
        )
        self.assertEqual(preview.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(preview.data['code'], 'area_removal_limit')

    def test_graphic_area_move_limit_codes(self) -> None:
        too_many_flat_ids = self.client.patch(
            f'/openfarmplanner/api/locations/{self.location.id}/layouts/',
            {
                'kind': 'bed',
                'parent': self.field.id,
                'ids': list(range(1, MAX_AREA_MOVE_IDS + 2)),
                'inferred': [],
                'dx': 10,
                'dy': 0,
            },
            format='json',
        )
        self.assertEqual(too_many_flat_ids.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(too_many_flat_ids.data['code'], 'graphic_area_move_limit')

        too_many_ids = self.client.patch(
            f'/openfarmplanner/api/locations/{self.location.id}/layouts/',
            {
                'groups': [{
                    'kind': 'bed',
                    'parent': self.field.id,
                    'ids': list(range(1, MAX_AREA_MOVE_IDS + 2)),
                    'inferred': [],
                    'dx': 10,
                    'dy': 0,
                }],
            },
            format='json',
        )
        self.assertEqual(too_many_ids.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(too_many_ids.data['code'], 'graphic_area_move_limit')

        too_many_groups = self.client.patch(
            f'/openfarmplanner/api/locations/{self.location.id}/layouts/',
            {
                'groups': [
                    {
                        'kind': 'bed',
                        'parent': self.field.id,
                        'ids': [self.bed.id],
                        'inferred': [],
                        'dx': 1,
                        'dy': 0,
                    }
                    for _ in range(MAX_AREA_MOVE_GROUPS + 1)
                ],
            },
            format='json',
        )
        self.assertEqual(too_many_groups.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(too_many_groups.data['code'], 'graphic_area_move_limit')

    def test_graphic_group_limit_code(self) -> None:
        response = self.client.post(
            '/openfarmplanner/api/planting-plans/graphic-group/',
            {'operations': [{'action': 'update'} for _ in range(201)]},
            format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'graphic_group_limit')

    def test_individual_position_limit_code_distinct_from_count_exhausted(self) -> None:
        season = Season.objects.create(
            project=self.project,
            start_date=date(2026, 1, 1),
            end_date=date(2026, 12, 31),
        )
        location = Location.objects.create(
            project=self.project, name='Orchard', length_m=500, width_m=500,
        )
        crop = Crop.objects.create(project=self.project, name='Apple')
        plan = PlantingPlan.objects.create(
            project=self.project,
            season=season,
            crop=crop,
            site=location,
            cultivation_type='pre_cultivation',
            planting_date=date(2026, 4, 1),
            individual_positions=[
                {'id': f'p-{i}', 'x_m': float((i % 50) * 2), 'y_m': float((i // 50) * 2)}
                for i in range(1000)
            ],
        )
        patch_over = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{plan.id}/individual-placement/',
            {
                'individual_positions': [
                    {'x_m': float((i % 50) * 2), 'y_m': float((i // 50) * 2)}
                    for i in range(1001)
                ],
                'placement_updated_at': plan.updated_at.isoformat(),
            },
            format='json',
            HTTP_X_SEASON_ID=str(season.id),
        )
        self.assertEqual(patch_over.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(patch_over.data['code'], 'individual_position_limit')

        graphic_over = self.client.post(
            '/openfarmplanner/api/planting-plans/graphic-placement/',
            {'points': [{'x_m': 1.0, 'y_m': 1.0} for _ in range(1001)]},
            format='json',
        )
        self.assertEqual(graphic_over.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(graphic_over.data['code'], 'individual_position_limit')

    def test_crop_bulk_library_update_and_bulk_delete_limit_codes(self) -> None:
        update_preview = self.client.post(
            '/openfarmplanner/api/crops/bulk-library-update/preview/',
            {'crop_ids': list(range(1, 502))},
            format='json',
        )
        self.assertEqual(update_preview.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(update_preview.data['code'], 'bulk_library_update_limit')

        update_apply = self.client.post(
            '/openfarmplanner/api/crops/bulk-library-update/',
            {'crop_ids': list(range(1, 502))},
            format='json',
        )
        self.assertEqual(update_apply.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(update_apply.data['code'], 'bulk_library_update_limit')

        delete_preview = self.client.post(
            '/openfarmplanner/api/crops/bulk-delete/preview/',
            {'crop_ids': list(range(1, 5002))},
            format='json',
        )
        self.assertEqual(delete_preview.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(delete_preview.data['code'], 'crop_bulk_delete_limit')

        delete_apply = self.client.post(
            '/openfarmplanner/api/crops/bulk-delete/',
            {'crop_ids': list(range(1, 5002))},
            format='json',
        )
        self.assertEqual(delete_apply.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(delete_apply.data['code'], 'crop_bulk_delete_limit')

    def test_public_crop_variety_and_batch_import_limit_codes(self) -> None:
        public_crop = PublicCrop.objects.create(name='Tomato', status='published')
        variety_limit = self.client.post(
            f'/openfarmplanner/api/public-crops/{public_crop.id}/import-selection/',
            {
                'expected_project_id': self.project.id,
                'decisions': [{'public_crop_id': i} for i in range(502)],
            },
            format='json',
        )
        self.assertEqual(variety_limit.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(variety_limit.data['code'], 'public_crop_variety_import_limit')

        batch_total_limit = self.client.post(
            '/openfarmplanner/api/public-crops/import-batch/',
            {
                'expected_project_id': self.project.id,
                'groups': [
                    {'parent_id': i, 'decisions': [{'public_crop_id': i}]}
                    for i in range(2001)
                ],
            },
            format='json',
        )
        self.assertEqual(batch_total_limit.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(batch_total_limit.data['code'], 'public_crop_batch_import_limit')

        batch_group_limit = self.client.post(
            '/openfarmplanner/api/public-crops/import-batch/',
            {
                'expected_project_id': self.project.id,
                'groups': [{
                    'parent_id': public_crop.id,
                    'decisions': [{'public_crop_id': i} for i in range(502)],
                }],
            },
            format='json',
        )
        self.assertEqual(batch_group_limit.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(batch_group_limit.data['code'], 'public_crop_batch_import_limit')
