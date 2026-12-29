"""Tests for growing-area import preview, atomic apply, conflicts, seasons and undo (#2125)."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from farm.history.project_restore import (
    AUTOMATIC_BACKUP_KEY,
    CHECKPOINT_KEY,
    restore_project_version,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    Season,
)
from farm.services.growing_area_geometry import (
    STATUS_ACTIVE,
    STATUS_NOT_YET_AVAILABLE,
    resolve_geometry,
)

User = get_user_model()

PREVIEW_URL = '/api/growing-area-imports/preview/'
APPLY_URL = '/api/growing-area-imports/apply/'


class GrowingAreaImportTests(APITestCase):
    """Verify growing-area import hierarchy resolution, safety, seasons and history."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower', password='pw', email='g@example.org',
        )
        self.other_user = User.objects.create_user(
            username='outsider', password='pw', email='o@example.org',
        )
        self.project = Project.objects.create(
            name='Target Farm',
            slug='target-farm',
            default_bed_length_m=20.0,
            default_bed_width_m=1.25,
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.source_project = Project.objects.create(name='Source Farm', slug='source-farm')
        ProjectMembership.objects.create(
            project=self.source_project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.season_2025 = Season.objects.create(
            project=self.project,
            start_date=date(2025, 1, 1),
            end_date=date(2025, 12, 31),
        )
        self.season_2026 = Season.objects.create(
            project=self.project,
            start_date=date(2026, 1, 1),
            end_date=date(2026, 12, 31),
        )
        self.client.force_authenticate(self.user)

    def _headers(
        self, project: Project | None = None, season: Season | None = None,
    ) -> dict[str, str]:
        headers = {'HTTP_X_PROJECT_ID': str((project or self.project).pk)}
        if season is not None:
            headers['HTTP_X_SEASON_ID'] = str(season.pk)
        return headers

    def _sample_hierarchy_children_first(self) -> list[dict]:
        """Beds before fields before locations, repeated bed names, rich fields."""
        return [
            {
                'type': 'bed',
                'id': 'b1',
                'parent_id': 'f1',
                'location': 'Nordhof · Süd',
                'field': 'Schlag A',
                'name': 'Beet 1',
                'length_m': 12.5,
                'width_m': 1.2,
                'area_sqm': 15.0,
                'light_condition': None,
                'soil_moisture': 'moist',
                'irrigation': None,
                'soil_type': None,
                'notes': 'Line 1; with, comma & "quotes"\nLine 2',
                'layout': {'x': 12.5, 'y': 24.0, 'runs_across_parcel': True},
            },
            {
                'type': 'bed',
                'id': 'b2',
                'parent_id': 'f2',
                'location': 'Nordhof · Süd',
                'field': 'Schlag B',
                'name': 'Beet 1',
                'length_m': None,
                'width_m': None,
                'area_sqm': None,
                'light_condition': 'partial_shade',
                'soil_moisture': None,
                'irrigation': 'unavailable',
                'soil_type': None,
                'notes': '',
                'layout': None,
            },
            {
                'type': 'bed',
                'id': 'b3',
                'parent_id': 'f2',
                'location': 'Nordhof · Süd',
                'field': 'Schlag B',
                'name': 'Beet 2 (Fläche)',
                'length_m': None,
                'width_m': None,
                'area_sqm': 18.5,
                'light_condition': None,
                'soil_moisture': None,
                'irrigation': None,
                'soil_type': None,
                'notes': '',
                'layout': None,
            },
            {
                'type': 'field',
                'id': 'f1',
                'parent_id': 'l1',
                'location': 'Nordhof · Süd',
                'name': 'Schlag A',
                'length_m': 40.5,
                'width_m': 15.2,
                'cultivation_environment': 'polytunnel',
                'light_condition': None,
                'soil_moisture': None,
                'irrigation': 'available',
                'soil_type': None,
                'soil_description': 'Humusreich',
                'wind_exposure': 'Geschützt',
                'water_supply': 'Tropfschlauch',
                'notes': 'Folientunnel Ost',
                'layout': {'x': 30.0, 'y': 45.0},
            },
            {
                'type': 'field',
                'id': 'f2',
                'parent_id': 'l1',
                'location': 'Nordhof · Süd',
                'name': 'Schlag B',
                'length_m': None,
                'width_m': None,
                'area_sqm': 120.5,
                'cultivation_environment': 'open_field',
                'light_condition': None,
                'soil_moisture': None,
                'irrigation': None,
                'soil_type': 'sand',
                'notes': '',
                'layout': None,
            },
            {
                'type': 'location',
                'id': 'l1',
                'name': 'Nordhof · Süd',
                'length_m': 120.5,
                'width_m': 80.25,
                'light_condition': 'sunny',
                'soil_moisture': 'normal',
                'irrigation': None,
                'soil_type': 'loam',
                'exposure': 'south',
                'address': 'Gartenweg 7\n80331 München',
                'description': 'Hauptfläche mit Hecke',
                'latitude': 48.137154,
                'longitude': 11.576124,
                'soil_description': 'Tiefgründig',
                'wind_exposure': 'Westwind',
                'water_supply': 'Brunnen',
                'notes': 'Standortnotiz\nZeile 2',
                'layout': {'x': 15.0, 'y': 25.0},
            },
        ]

    def test_children_before_parents_full_fidelity_and_no_default_fill(self) -> None:
        areas = self._sample_hierarchy_children_first()
        headers = self._headers(season=self.season_2026)
        preview = self.client.post(
            PREVIEW_URL,
            {
                'expected_project_id': self.project.pk,
                'expected_season_id': self.season_2026.pk,
                'areas': areas,
            },
            format='json',
            **headers,
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertTrue(preview.data['can_apply'])
        self.assertEqual(preview.data['summary']['create'], 6)
        self.assertEqual(preview.data['summary']['locations_to_create'], 1)
        self.assertEqual(preview.data['summary']['fields_to_create'], 2)
        self.assertEqual(preview.data['summary']['beds_to_create'], 3)
        self.assertEqual(preview.data['season']['label'], '2026')
        self.assertEqual(Location.objects.filter(project=self.project).count(), 0)

        req_id = str(uuid4())
        apply_resp = self.client.post(
            APPLY_URL,
            {
                'request_id': req_id,
                'expected_project_id': self.project.pk,
                'expected_season_id': self.season_2026.pk,
                'areas': areas,
            },
            format='json',
            **headers,
        )
        self.assertEqual(apply_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(apply_resp.data['created_count'], 6)
        self.assertEqual(apply_resp.data['skipped_count'], 0)
        self.assertIsNotNone(apply_resp.data['batch_id'])

        loc = Location.objects.get(project=self.project, name='Nordhof · Süd')
        self.assertAlmostEqual(loc.length_m, 120.5)
        self.assertAlmostEqual(loc.width_m, 80.25)
        self.assertEqual(loc.exposure, 'south')
        self.assertEqual(loc.light_condition, 'sunny')
        self.assertEqual(loc.soil_type, 'loam')
        self.assertEqual(loc.boundary_x, 15.0)
        self.assertEqual(loc.boundary_y, 25.0)
        self.assertIn('Zeile 2', loc.notes)

        field_a = Field.objects.get(project=self.project, location=loc, name='Schlag A')
        field_b = Field.objects.get(project=self.project, location=loc, name='Schlag B')
        # Inherited values MUST stay None on the child, never flattened into overrides.
        self.assertIsNone(field_a.light_condition)
        self.assertIsNone(field_a.soil_type)
        self.assertEqual(field_a.irrigation, 'available')
        self.assertEqual(field_a.cultivation_environment, 'polytunnel')
        self.assertEqual(field_b.area_sqm, Decimal('120.5'))
        self.assertIsNone(field_b.length_m)
        self.assertIsNone(field_b.width_m)

        bed_a1 = Bed.objects.get(project=self.project, field=field_a, name='Beet 1')
        bed_b1 = Bed.objects.get(project=self.project, field=field_b, name='Beet 1')
        bed_b2 = Bed.objects.get(project=self.project, field=field_b, name='Beet 2 (Fläche)')
        # Repeated bed names under different parcels preserved independently.
        self.assertEqual(bed_a1.length_m, 12.5)
        self.assertEqual(bed_a1.width_m, 1.2)
        self.assertEqual(bed_a1.area_sqm, Decimal('15.0'))
        self.assertIsNone(bed_a1.light_condition)
        self.assertEqual(bed_a1.soil_moisture, 'moist')
        self.assertEqual(bed_a1.notes, 'Line 1; with, comma & "quotes"\nLine 2')
        # Missing dimensions stay None — NEVER filled from project.default_bed_length_m!
        self.assertIsNone(bed_b1.length_m)
        self.assertIsNone(bed_b1.width_m)
        self.assertIsNone(bed_b1.area_sqm)
        self.assertEqual(bed_b1.light_condition, 'partial_shade')
        self.assertEqual(bed_b1.irrigation, 'unavailable')
        self.assertEqual(bed_b2.area_sqm, Decimal('18.5'))

        fld_layout = FieldLayout.objects.get(field=field_a)
        self.assertEqual((fld_layout.x, fld_layout.y), (30.0, 45.0))
        bed_layout = BedLayout.objects.get(bed=bed_a1)
        self.assertEqual((bed_layout.x, bed_layout.y, bed_layout.runs_across_parcel),
                         (12.5, 24.0, True))
        self.assertFalse(FieldLayout.objects.filter(field=field_b).exists())
        self.assertFalse(BedLayout.objects.filter(bed=bed_b1).exists())

        # Replaying same request_id returns idempotent receipt without duplicating.
        replay = self.client.post(
            APPLY_URL,
            {
                'request_id': req_id,
                'expected_project_id': self.project.pk,
                'expected_season_id': self.season_2026.pk,
                'areas': areas,
            },
            format='json',
            **headers,
        )
        self.assertEqual(replay.status_code, status.HTTP_200_OK)
        self.assertEqual(replay.data['created_count'], 6)
        self.assertEqual(Bed.objects.filter(project=self.project).count(), 3)

        # Reimporting same payload with a NEW request_id skips all unchanged rows cleanly.
        reimport_preview = self.client.post(
            PREVIEW_URL, {'areas': areas}, format='json', **headers,
        )
        self.assertEqual(reimport_preview.status_code, status.HTTP_200_OK)
        self.assertEqual(reimport_preview.data['summary']['skip'], 6)
        self.assertEqual(reimport_preview.data['summary']['create'], 0)
        self.assertEqual(reimport_preview.data['summary']['conflict'], 0)
        self.assertFalse(reimport_preview.data['can_apply'])

        reimport_apply = self.client.post(
            APPLY_URL, {'request_id': str(uuid4()), 'areas': areas}, format='json', **headers,
        )
        self.assertEqual(reimport_apply.status_code, status.HTTP_200_OK)
        self.assertEqual(reimport_apply.data['created_count'], 0)
        self.assertEqual(reimport_apply.data['skipped_count'], 6)
        self.assertEqual(Bed.objects.filter(project=self.project).count(), 3)

    def test_colliding_numeric_ids_remap_safely_without_attaching_to_unrelated_target(self) -> None:
        existing_loc = Location.objects.create(project=self.project, name='Südhof')
        existing_fld = Field.objects.create(
            project=self.project, location=existing_loc, name='Anderes Feld',
        )
        # File uses numeric IDs that collide directly with target's existing PKs!
        colliding_areas = [
            {'type': 'location', 'id': str(existing_loc.pk), 'name': 'Nordhof'},
            {
                'type': 'field',
                'id': str(existing_fld.pk),
                'parent_id': str(existing_loc.pk),
                'location': 'Nordhof',
                'name': 'Schlag Nord',
            },
            {
                'type': 'bed',
                'id': '999',
                'parent_id': str(existing_fld.pk),
                'location': 'Nordhof',
                'field': 'Schlag Nord',
                'name': 'Beet 1',
            },
        ]
        headers = self._headers(season=self.season_2026)
        resp = self.client.post(
            APPLY_URL,
            {'source_project_id': self.source_project.pk, 'areas': colliding_areas},
            format='json',
            **headers,
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.data['created_count'], 3)

        new_loc = Location.objects.get(project=self.project, name='Nordhof')
        new_fld = Field.objects.get(project=self.project, name='Schlag Nord')
        new_bed = Bed.objects.get(project=self.project, name='Beet 1')
        self.assertNotEqual(new_loc.pk, existing_loc.pk)
        self.assertEqual(new_fld.location_id, new_loc.pk)
        self.assertEqual(new_bed.field_id, new_fld.pk)
        # Original unrelated target records stay completely untouched.
        existing_loc.refresh_from_db()
        existing_fld.refresh_from_db()
        self.assertEqual(existing_loc.name, 'Südhof')
        self.assertEqual(existing_fld.beds.count(), 0)

        # Partial file referencing colliding parent_id + non-matching location name must fail.
        orphan = [{
            'type': 'field',
            'parent_id': str(existing_loc.pk),
            'location': 'Missing Location',
            'name': 'Orphan Field',
        }]
        preview = self.client.post(PREVIEW_URL, {'areas': orphan}, format='json', **headers)
        self.assertEqual(preview.data['items'][0]['status'], 'error')
        self.assertEqual(preview.data['items'][0]['errors'][0]['code'], 'parent_not_found')

    def test_conflicts_validation_errors_and_atomic_rollback(self) -> None:
        loc = Location.objects.create(project=self.project, name='Hof', notes='Original')
        fld_a = Field.objects.create(project=self.project, location=loc, name='Parzelle')
        loc2 = Location.objects.create(project=self.project, name='Hof 2')
        Field.objects.create(project=self.project, location=loc2, name='Parzelle')
        Bed.objects.create(
            project=self.project, field=fld_a, name='Beet 1', length_m=10.0, width_m=1.0,
        )

        # Conflicting edit + valid new bed + invalid dimension + ambiguous parent + missing parent
        areas = [
            {'type': 'location', 'name': 'Neu-Standort'},
            {'type': 'location', 'name': 'Hof', 'notes': 'Changed note'},
            {
                'type': 'bed', 'location': 'Hof', 'field': 'Parzelle', 'name': 'Beet 1',
                'length_m': 12.0, 'width_m': 1.0,
            },
            {'type': 'bed', 'field': 'Parzelle', 'name': 'Ambiguous Bed'},
            {'type': 'bed', 'location': 'Hof', 'field': 'Nope', 'name': 'Missing Parent Bed'},
            {
                'type': 'bed', 'location': 'Hof', 'field': 'Parzelle', 'name': 'Bad Dim',
                'length_m': -2.0, 'width_m': 1.0, 'exposure': 'north',
            },
        ]
        headers = self._headers(season=self.season_2026)
        preview = self.client.post(PREVIEW_URL, {'areas': areas}, format='json', **headers)
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['can_apply'])
        statuses = [item['status'] for item in preview.data['items']]
        self.assertEqual(statuses, ['create', 'conflict', 'conflict', 'error', 'error', 'error'])
        self.assertEqual(preview.data['items'][3]['errors'][0]['code'], 'ambiguous_parent')
        self.assertEqual(preview.data['items'][4]['errors'][0]['code'], 'parent_not_found')
        err_codes = {err['code'] for err in preview.data['items'][5]['errors']}
        self.assertIn('dimension_not_positive', err_codes)
        self.assertIn('field_not_allowed', err_codes)

        # Atomic apply must reject with 409 and leave Neu-Standort uncreated!
        blocked = self.client.post(APPLY_URL, {'areas': areas}, format='json', **headers)
        self.assertEqual(blocked.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(blocked.data['code'], 'growing_area_import_blocked')
        self.assertFalse(
            Location.objects.filter(project=self.project, name='Neu-Standort').exists(),
        )
        loc.refresh_from_db()
        self.assertEqual(loc.notes, 'Original')

    def _preview_items(self, areas: list[dict]) -> list[dict]:
        preview = self.client.post(
            PREVIEW_URL, {'areas': areas}, format='json', **self._headers(),
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        return preview.data['items']

    @staticmethod
    def _error_codes(item: dict) -> list[str]:
        return [error['code'] for error in item['errors']]

    def test_areas_measured_in_feet_import_exactly_and_others_keep_one_decimal(self) -> None:
        areas = [
            {'type': 'location', 'name': 'US'},
            {'type': 'field', 'location': 'US', 'name': 'Declared', 'area_sqm': 23.22576},
            {'type': 'bed', 'location': 'US', 'field': 'Declared', 'bed': 'Sides', 'name': 'Sides',
             'length_m': 30.48, 'width_m': 0.762, 'area_sqm': 23.22576},
        ]
        self.assertEqual([item['errors'] for item in self._preview_items(areas)], [[], [], []])
        applied = self.client.post(
            APPLY_URL, {'request_id': str(uuid4()), 'areas': areas}, format='json',
            **self._headers(),
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        for model, name in ((Field, 'Declared'), (Bed, 'Sides')):
            area = model.objects.get(project=self.project, name=name).area_sqm
            self.assertEqual(area, Decimal('23.22576'))
        rejected = self._preview_items(
            [areas[0], {**areas[1], 'name': 'Metric', 'area_sqm': 23.25}],
        )
        self.assertEqual(self._error_codes(rejected[1]), ['area_precision'])

    def test_sizes_have_no_fixed_limit_but_children_must_fit_their_parent(self) -> None:
        areas = [
            {'type': 'location', 'name': 'Unmeasured'},
            {'type': 'field', 'location': 'Unmeasured', 'name': 'Wide',
             'length_m': 2000.0, 'width_m': 1000.0},
            {'type': 'bed', 'location': 'Unmeasured', 'field': 'Wide', 'name': 'Whole',
             'length_m': 2000.0, 'width_m': 1000.0},
            {'type': 'location', 'name': 'Square', 'length_m': 100.0, 'width_m': 100.0},
            {'type': 'field', 'location': 'Square', 'name': 'Too wide',
             'length_m': 200.0, 'width_m': 100.0},
            {'type': 'field', 'location': 'Square', 'name': 'Fits',
             'length_m': 100.0, 'width_m': 100.0},
            {'type': 'bed', 'location': 'Square', 'field': 'Fits', 'name': 'Too long',
             'length_m': 100.0, 'width_m': 101.0},
            {'type': 'bed', 'location': 'Square', 'field': 'Fits', 'name': 'Declared',
             'area_sqm': 10001.0},
        ]

        items = self._preview_items(areas)

        self.assertEqual(
            [item['status'] for item in items],
            ['create', 'create', 'create', 'create', 'error', 'create', 'error', 'error'],
        )
        self.assertEqual(self._error_codes(items[4]), ['parcel_larger_than_location'])
        self.assertEqual(self._error_codes(items[6]), ['bed_larger_than_parcel'])
        self.assertEqual(self._error_codes(items[7]), ['bed_larger_than_parcel'])

    def test_new_areas_are_checked_against_existing_parents_of_the_project(self) -> None:
        location = Location.objects.create(
            project=self.project, name='Hof', length_m=100.0, width_m=100.0,
        )
        Field.objects.create(
            project=self.project, location=location, name='Parzelle', length_m=50.0, width_m=50.0,
        )

        items = self._preview_items([
            {'type': 'field', 'location': 'Hof', 'name': 'Zu groß',
             'length_m': 101.0, 'width_m': 100.0},
            {'type': 'bed', 'location': 'Hof', 'field': 'Parzelle', 'name': 'Zu groß',
             'length_m': 50.0, 'width_m': 51.0},
            {'type': 'bed', 'location': 'Hof', 'field': 'Parzelle', 'name': 'Passt',
             'length_m': 50.0, 'width_m': 50.0},
        ])

        self.assertEqual(self._error_codes(items[0]), ['parcel_larger_than_location'])
        self.assertEqual(self._error_codes(items[1]), ['bed_larger_than_parcel'])
        self.assertEqual(items[2]['status'], 'create')

    def test_areas_beyond_the_column_are_reported_instead_of_stored(self) -> None:
        items = self._preview_items([
            {'type': 'field', 'location': 'Hof', 'name': 'Derived',
             'length_m': 100000.0, 'width_m': 100000.0},
            {'type': 'bed', 'location': 'Hof', 'field': 'Derived', 'name': 'Declared',
             'area_sqm': 10000000000},
        ])

        self.assertIn('area_too_large', self._error_codes(items[0]))
        self.assertIn('area_too_large', self._error_codes(items[1]))

    def test_season_effective_creation_preserves_earlier_season_history(self) -> None:
        loc = Location.objects.create(project=self.project, name='Alt-Hof')
        fld = Field.objects.create(project=self.project, location=loc, name='Alt-Schlag')
        old_bed = Bed.objects.create(
            project=self.project, field=fld, name='Alt-Beet', length_m=10.0, width_m=1.0,
        )
        GrowingAreaGeometryVersion.objects.filter(bed=old_bed).update(
            effective_from=date(2025, 1, 1),
        )
        GrowingAreaGeometryVersion.objects.create(
            project=self.project,
            bed=old_bed,
            parent_field=fld,
            effective_from=date(2026, 1, 1),
            state=GrowingAreaGeometryVersion.STATE_ACTIVE,
            length_m=15.0,
            width_m=1.0,
            confirmed_area_sqm=Decimal('15.0'),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            original_season=self.season_2026,
        )

        # Import new bed in 2026 while referencing existing Alt-Hof / Alt-Schlag
        resp = self.client.post(
            APPLY_URL,
            {
                'expected_season_id': self.season_2026.pk,
                'areas': [
                    {
                        'type': 'bed',
                        'location': 'Alt-Hof',
                        'field': 'Alt-Schlag',
                        'name': 'Neu-Beet-2026',
                        'length_m': 8.0,
                        'width_m': 1.2,
                    },
                ],
            },
            format='json',
            **self._headers(season=self.season_2026),
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        new_bed = Bed.objects.get(project=self.project, name='Neu-Beet-2026')
        res_2025 = resolve_geometry(
            self.project, date(2025, 6, 1), loaded=[old_bed, new_bed], with_ancestors=False,
        )
        res_2026 = resolve_geometry(
            self.project, date(2026, 6, 1), loaded=[old_bed, new_bed], with_ancestors=False,
        )
        self.assertEqual(res_2025.get('bed', old_bed.pk).area_sqm, Decimal('10.0'))
        self.assertEqual(res_2026.get('bed', old_bed.pk).area_sqm, Decimal('15.0'))
        self.assertEqual(res_2025.get('bed', new_bed.pk).status, STATUS_NOT_YET_AVAILABLE)
        self.assertEqual(res_2026.get('bed', new_bed.pk).status, STATUS_ACTIVE)

    def test_placement_validation_rejects_overlap_with_direct_planting(self) -> None:
        loc = Location.objects.create(project=self.project, name='Hof')
        fld = Field.objects.create(
            project=self.project, location=loc, name='Schlag', length_m=10.0, width_m=10.0,
        )
        crop = Crop.objects.create(project=self.project, name='Kürbis')
        PlantingPlan.objects.create(
            project=self.project,
            crop=crop,
            parcel=fld,
            season=self.season_2026,
            direct_area=True,
            layout={'x_m': 0.0, 'y_m': 0.0, 'width_m': 4.0, 'length_m': 4.0},
        )
        preview = self.client.post(
            PREVIEW_URL,
            {
                'areas': [{
                    'type': 'bed',
                    'location': 'Hof',
                    'field': 'Schlag',
                    'name': 'Overlapping Bed',
                    'length_m': 3.0,
                    'width_m': 1.2,
                    'layout': {'x': 10.0, 'y': 10.0, 'runs_across_parcel': False},
                }],
            },
            format='json',
            **self._headers(season=self.season_2026),
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(preview.data['items'][0]['status'], 'error')
        self.assertEqual(
            preview.data['items'][0]['errors'][0]['code'], 'graphic_area_move_layout_overlap',
        )

    def test_history_batch_undo_and_dependency_protection(self) -> None:
        headers = self._headers(season=self.season_2026)
        areas = [
            {'type': 'location', 'name': 'Undo-Hof'},
            {'type': 'field', 'location': 'Undo-Hof', 'name': 'Undo-Parzelle'},
            {
                'type': 'bed', 'location': 'Undo-Hof', 'field': 'Undo-Parzelle',
                'name': 'Undo-Beet', 'length_m': 10.0, 'width_m': 1.0,
            },
        ]
        apply_resp = self.client.post(APPLY_URL, {'areas': areas}, format='json', **headers)
        self.assertEqual(apply_resp.status_code, status.HTTP_200_OK)
        batch_id = apply_resp.data['batch_id']
        batch = BatchOperation.objects.get(pk=batch_id)
        self.assertEqual(batch.context['source'], 'growing_area_import')
        self.assertEqual(batch.context['created_count'], 3)

        # History endpoint exposes the single batch group.
        history = self.client.get('/api/history/project/', **headers)
        self.assertEqual(history.status_code, status.HTTP_200_OK)
        batch_entries = [entry for entry in history.data if entry.get('batch_id') == batch_id]
        self.assertEqual(len(batch_entries), 1)

        # Undo preview reports 3 created areas and 0 conflicts.
        undo_preview = self.client.post(f'/api/history/batch/{batch_id}/undo-preview/', **headers)
        self.assertEqual(undo_preview.status_code, status.HTTP_200_OK)
        self.assertEqual(undo_preview.data['created_count'], 3)
        self.assertEqual(undo_preview.data['conflicts'], [])

        # Undo removes all 3 imported areas atomically.
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK)
        self.assertFalse(Location.objects.filter(project=self.project, name='Undo-Hof').exists())
        self.assertFalse(Field.objects.filter(project=self.project, name='Undo-Parzelle').exists())
        self.assertFalse(Bed.objects.filter(project=self.project, name='Undo-Beet').exists())

        # Re-import, then add a planting plan -> undo must be blocked by dependent_data.
        apply_again = self.client.post(APPLY_URL, {'areas': areas}, format='json', **headers)
        batch_id_2 = apply_again.data['batch_id']
        bed = Bed.objects.get(project=self.project, name='Undo-Beet')
        crop = Crop.objects.create(project=self.project, name='Salat')
        PlantingPlan.objects.create(
            project=self.project, crop=crop, bed=bed, season=self.season_2026,
        )
        blocked_preview = self.client.post(
            f'/api/history/batch/{batch_id_2}/undo-preview/', **headers,
        )
        self.assertTrue(
            any(c['code'] == 'dependent_data' for c in blocked_preview.data['conflicts']),
        )
        blocked_revert = self.client.post(f'/api/history/batch/{batch_id_2}/revert/', **headers)
        self.assertEqual(blocked_revert.status_code, status.HTTP_409_CONFLICT)
        self.assertTrue(Bed.objects.filter(pk=bed.pk).exists())

    def test_project_isolation_permissions_and_session_only_access(self) -> None:
        headers = self._headers(season=self.season_2026)
        # Context mismatch rejected.
        mismatch = self.client.post(
            PREVIEW_URL,
            {
                'expected_project_id': self.source_project.pk,
                'areas': [{'type': 'location', 'name': 'X'}],
            },
            format='json',
            **headers,
        )
        self.assertEqual(mismatch.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(mismatch.data['code'], 'growing_area_import_project_changed')

        # Non-member denied.
        self.client.force_authenticate(self.other_user)
        denied = self.client.post(
            PREVIEW_URL, {'areas': [{'type': 'location', 'name': 'X'}]}, format='json', **headers,
        )
        self.assertEqual(denied.status_code, status.HTTP_403_FORBIDDEN)

        # API token denied (session-only endpoint).
        _token, raw_key = ProjectApiToken.create_token(
            project=self.project,
            user=self.user,
            name='Agent',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.client.force_authenticate(user=None)
        token_resp = self.client.post(
            PREVIEW_URL,
            {'areas': [{'type': 'location', 'name': 'X'}]},
            format='json',
            HTTP_AUTHORIZATION=f'Bearer {raw_key}',
            **headers,
        )
        self.assertIn(
            token_resp.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )


class ReplaceDefaultLocationTests(APITestCase):
    """The untouched, automatically created location is replaced by the file's own (#2639)."""

    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='onboarding', password='pw', email='on@example.org',
        )
        self.client.force_authenticate(self.user)
        response = self.client.post('/api/projects/', {'name': 'Neuer Hof'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.project = Project.objects.get(pk=response.data['id'])
        self.default_location = Location.objects.get(project=self.project)
        self.headers = {'HTTP_X_PROJECT_ID': str(self.project.pk)}
        self.areas = [
            {'type': 'location', 'name': 'Nordhof'},
            {'type': 'location', 'name': 'Südhof'},
            {'type': 'field', 'location': 'Nordhof', 'name': 'Schlag A'},
        ]

    def _preview(self, areas: list[dict] | None = None) -> dict:
        response = self.client.post(
            PREVIEW_URL, {'areas': areas or self.areas}, format='json', **self.headers,
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def _apply(self, replace: bool, areas: list[dict] | None = None):
        payload: dict = {'areas': areas or self.areas, 'request_id': str(uuid4())}
        if replace:
            payload['replace_default_location_id'] = self.default_location.pk
        return self.client.post(APPLY_URL, payload, format='json', **self.headers)

    def _location_names(self) -> list[str]:
        return sorted(Location.objects.filter(project=self.project).values_list('name', flat=True))

    def _listed_location_names(self) -> list[str]:
        listing = self.client.get('/api/locations/', **self.headers)
        self.assertEqual(listing.status_code, status.HTTP_200_OK)
        rows = listing.data['results'] if isinstance(listing.data, dict) else listing.data
        return sorted(row['name'] for row in rows)

    def _assert_not_offered(self, areas: list[dict] | None = None) -> None:
        self.assertIsNone(self._preview(areas)['replaceable_default_location'])
        applied = self._apply(True, areas)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertIsNone(applied.data['replaced_default_location'])
        self.assertTrue(Location.objects.filter(pk=self.default_location.pk).exists())

    def test_preview_offers_the_untouched_default_location(self) -> None:
        offered = self._preview()['replaceable_default_location']
        self.assertEqual(offered, {'id': self.default_location.pk, 'name': 'Neuer Hof'})

    def test_apply_with_the_box_checked_replaces_it_atomically_in_the_import_batch(self) -> None:
        applied = self._apply(True)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(
            applied.data['replaced_default_location'],
            {'id': self.default_location.pk, 'name': 'Neuer Hof'},
        )
        self.assertEqual(self._location_names(), ['Nordhof', 'Südhof'])
        revision = EntityRevision.objects.get(
            project=self.project, entity_type='location', object_id=self.default_location.pk,
            action=EntityRevision.ACTION_DELETED,
        )
        self.assertEqual(revision.batch_operation_id, applied.data['batch_id'])
        self.assertEqual(self._listed_location_names(), ['Nordhof', 'Südhof'])

    def test_undo_restores_the_default_location_and_removes_the_imported_ones(self) -> None:
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        undo = self.client.post(f'/api/history/batch/{batch_id}/undo-preview/', **self.headers)
        self.assertEqual(undo.data['conflicts'], [])
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        self.assertEqual(self._location_names(), ['Neuer Hof'])
        self.assertEqual(Location.objects.get(project=self.project).pk, self.default_location.pk)

    def test_apply_with_the_box_unchecked_keeps_the_default_location(self) -> None:
        applied = self._apply(False)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertIsNone(applied.data['replaced_default_location'])
        self.assertEqual(self._location_names(), ['Neuer Hof', 'Nordhof', 'Südhof'])

    def test_a_failed_import_keeps_the_default_location(self) -> None:
        areas = [
            {'type': 'location', 'name': 'Nordhof'},
            {'type': 'location', 'name': 'Falsch', 'length_m': -3.0, 'width_m': 2.0},
        ]
        self.assertIsNone(self._preview(areas)['replaceable_default_location'])
        blocked = self._apply(True, areas)
        self.assertEqual(blocked.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(self._location_names(), ['Neuer Hof'])

    def test_importing_the_same_file_again_creates_no_duplicates_and_offers_nothing(self) -> None:
        self._apply(True)
        self.assertIsNone(self._preview()['replaceable_default_location'])
        again = self._apply(True)
        self.assertEqual(again.status_code, status.HTTP_200_OK, again.data)
        self.assertEqual(again.data['created_count'], 0)
        self.assertEqual(self._location_names(), ['Nordhof', 'Südhof'])

    def test_the_location_list_does_not_recreate_the_removed_location(self) -> None:
        self._apply(True)
        self.assertEqual(self._listed_location_names(), ['Nordhof', 'Südhof'])
        self.assertEqual(self._listed_location_names(), ['Nordhof', 'Südhof'])
        self.assertEqual(self._location_names(), ['Nordhof', 'Südhof'])

    def test_no_change_when_a_file_location_has_the_default_name(self) -> None:
        areas = [{'type': 'location', 'name': 'Neuer Hof'}, *self.areas]
        self._assert_not_offered(areas)
        self.assertEqual(self._location_names(), ['Neuer Hof', 'Nordhof', 'Südhof'])

    def test_no_change_when_the_file_adds_parcels_to_the_existing_location(self) -> None:
        areas = [
            {'type': 'location', 'name': 'Nordhof'},
            {'type': 'field', 'location': 'Neuer Hof', 'name': 'Schlag A'},
        ]
        self._assert_not_offered(areas)
        self.assertTrue(Field.objects.filter(location=self.default_location).exists())

    def test_no_change_when_the_file_only_adds_beds_to_the_existing_location(self) -> None:
        areas = [
            {'type': 'location', 'name': 'Nordhof'},
            {'type': 'bed', 'location': 'Neuer Hof', 'field': 'Schlag A', 'name': 'Beet 1'},
            {'type': 'field', 'location': 'Neuer Hof', 'name': 'Schlag A'},
        ]
        self._assert_not_offered(areas)

    def test_no_change_without_a_new_location_in_the_file(self) -> None:
        areas = [
            {'type': 'field', 'location': 'Neuer Hof', 'name': 'Schlag A'},
        ]
        self._assert_not_offered(areas)

    def test_no_change_when_the_project_has_more_than_one_location(self) -> None:
        Location.objects.create(project=self.project, name='Zweiter Standort')
        self._assert_not_offered()
        self.assertEqual(
            self._location_names(), ['Neuer Hof', 'Nordhof', 'Südhof', 'Zweiter Standort'],
        )

    def test_no_change_when_the_default_location_has_a_parcel(self) -> None:
        Field.objects.create(project=self.project, location=self.default_location, name='Alt')
        self._assert_not_offered()

    def test_no_change_when_the_default_location_has_a_bed(self) -> None:
        field = Field.objects.create(
            project=self.project, location=self.default_location, name='Alt',
        )
        Bed.objects.create(project=self.project, field=field, name='Beet')
        self._assert_not_offered()

    def test_no_change_when_the_default_location_has_geometry_or_a_boundary(self) -> None:
        reset = {
            'length_m': None, 'width_m': None, 'boundary_x': None, 'boundary_y': None,
            'latitude': None, 'longitude': None,
        }
        for values in (
            {'length_m': 40.0, 'width_m': 20.0},
            {'boundary_x': 3.0, 'boundary_y': 4.0},
            {'latitude': 48.1, 'longitude': 11.5},
        ):
            with self.subTest(values=values):
                Location.objects.filter(pk=self.default_location.pk).update(**values)
                self.assertIsNone(self._preview()['replaceable_default_location'])
                Location.objects.filter(pk=self.default_location.pk).update(**reset)
        self.assertIsNotNone(self._preview()['replaceable_default_location'])

    def test_no_change_when_the_default_location_has_other_content(self) -> None:
        for values in (
            {'notes': 'Wichtig'}, {'address': 'Dorfstraße 1'}, {'light_condition': 'sunny'},
            {'snap_to_path_spacing': False}, {'bed_path_spacing_m': 0.5},
        ):
            with self.subTest(values=values):
                Location.objects.filter(pk=self.default_location.pk).update(**values)
                self.assertIsNone(self._preview()['replaceable_default_location'])
                Location.objects.filter(pk=self.default_location.pk).update(
                    notes='', address='', light_condition=None,
                    snap_to_path_spacing=True, bed_path_spacing_m=0.3,
                )
        self.assertIsNotNone(self._preview()['replaceable_default_location'])

    def test_no_change_when_the_default_location_was_edited_through_the_api(self) -> None:
        renamed = self.client.patch(
            f'/api/locations/{self.default_location.pk}/', {'name': 'Mein Hof'},
            format='json', **self.headers,
        )
        self.assertEqual(renamed.status_code, status.HTTP_200_OK, renamed.data)
        self._assert_not_offered()

    def test_no_change_when_an_update_revision_exists(self) -> None:
        EntityRevision.objects.create(
            project=self.project, entity_type='location', object_id=self.default_location.pk,
            action=EntityRevision.ACTION_UPDATED, snapshot={}, display_name='Neuer Hof',
        )
        self._assert_not_offered()

    def test_no_change_when_the_row_was_saved_long_after_creation(self) -> None:
        Location.objects.filter(pk=self.default_location.pk).update(
            updated_at=self.default_location.created_at + timedelta(minutes=5),
        )
        self._assert_not_offered()

    def test_no_change_when_a_planting_plan_uses_the_default_location(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Salat')
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        PlantingPlan.objects.create(
            project=self.project, crop=crop, site=self.default_location, season=season,
        )
        self._assert_not_offered()

    def test_a_stale_location_id_never_removes_another_location(self) -> None:
        payload = {
            'areas': self.areas, 'request_id': str(uuid4()),
            'replace_default_location_id': self.default_location.pk + 999,
        }
        applied = self.client.post(APPLY_URL, payload, format='json', **self.headers)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertIsNone(applied.data['replaced_default_location'])
        self.assertTrue(Location.objects.filter(pk=self.default_location.pk).exists())

    def test_preview_query_count_does_not_grow_with_the_file(self) -> None:
        small = [{'type': 'location', 'name': 'L0'}]
        large = [{'type': 'location', 'name': f'L{i}'} for i in range(12)]
        with CaptureQueriesContext(connection) as small_queries:
            self._preview(small)
        with CaptureQueriesContext(connection) as large_queries:
            self._preview(large)
        self.assertEqual(len(small_queries), len(large_queries))

    def test_preview_offers_default_location_again_after_replacing_import_is_undone(self) -> None:
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        self.assertEqual(
            self._preview()['replaceable_default_location'],
            {'id': self.default_location.pk, 'name': 'Neuer Hof'},
        )
        reapplied = self._apply(True)
        self.assertEqual(reapplied.status_code, status.HTTP_200_OK, reapplied.data)
        self.assertEqual(
            reapplied.data['replaced_default_location'],
            {'id': self.default_location.pk, 'name': 'Neuer Hof'},
        )
        self.assertEqual(self._location_names(), ['Nordhof', 'Südhof'])

    def test_preview_offers_default_location_after_undo_when_project_is_older_than_tolerance(
        self,
    ) -> None:
        earlier = timezone.now() - timedelta(minutes=10)
        Location.objects.filter(pk=self.default_location.pk).update(
            created_at=earlier, updated_at=earlier,
        )
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        self.assertEqual(
            self._preview()['replaceable_default_location'],
            {'id': self.default_location.pk, 'name': 'Neuer Hof'},
        )
        restored = Location.objects.get(pk=self.default_location.pk)
        Location.objects.filter(pk=restored.pk).update(
            updated_at=restored.updated_at + timedelta(minutes=5),
        )
        self._assert_not_offered()

    def test_no_change_when_restored_default_location_is_renamed_after_undo(self) -> None:
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        renamed = self.client.patch(
            f'/api/locations/{self.default_location.pk}/', {'name': 'Mein Hof'},
            format='json', **self.headers,
        )
        self.assertEqual(renamed.status_code, status.HTTP_200_OK, renamed.data)
        self._assert_not_offered()

    def test_no_change_after_undo_redo_and_second_undo(self) -> None:
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        pre_import = EntityRevision.objects.filter(
            project=self.project, entity_type='project',
            snapshot__has_key=CHECKPOINT_KEY,
        ).exclude(snapshot__has_key=AUTOMATIC_BACKUP_KEY).order_by('id').first()
        self.assertIsNotNone(pre_import)
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        pre_undo_backup = EntityRevision.objects.filter(
            project=self.project, entity_type='project',
            snapshot__has_key=AUTOMATIC_BACKUP_KEY,
        ).order_by('id').last()
        self.assertIsNotNone(pre_undo_backup)
        restore_project_version(self.project, pre_undo_backup, user_name='tester')
        self.assertEqual(self._location_names(), ['Nordhof', 'Südhof'])
        restore_project_version(self.project, pre_import, user_name='tester')
        self.assertEqual(self._location_names(), ['Neuer Hof'])
        self._assert_not_offered()

    def test_no_change_when_import_revert_batch_was_reverted(self) -> None:
        applied = self._apply(True)
        batch_id = applied.data['batch_id']
        revert = self.client.post(f'/api/history/batch/{batch_id}/revert/', **self.headers)
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        BatchOperation.objects.filter(
            project=self.project,
            operation_type=BatchOperation.TYPE_REVERTED,
            context__reverted_operation_type=BatchOperation.TYPE_CROP_IMPORT,
            context__source='growing_area_import',
        ).update(reverted_at=timezone.now())
        self._assert_not_offered()

    def test_preview_offers_default_location_after_single_point_in_time_project_restore(
        self,
    ) -> None:
        applied = self._apply(True)
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        pre_import = EntityRevision.objects.filter(
            project=self.project, entity_type='project',
            snapshot__has_key=CHECKPOINT_KEY,
        ).exclude(snapshot__has_key=AUTOMATIC_BACKUP_KEY).order_by('id').first()
        self.assertIsNotNone(pre_import)
        restore_project_version(self.project, pre_import, user_name='tester')
        self.assertEqual(self._location_names(), ['Neuer Hof'])
        self.assertEqual(
            self._preview()['replaceable_default_location'],
            {'id': self.default_location.pk, 'name': 'Neuer Hof'},
        )
        # A redo + second restore via project restore is ambiguous and must refuse.
        post_import = EntityRevision.objects.filter(
            project=self.project, entity_type='project',
            snapshot__has_key=AUTOMATIC_BACKUP_KEY,
        ).order_by('id').last()
        self.assertIsNotNone(post_import)
        restore_project_version(self.project, post_import, user_name='tester')
        restore_project_version(self.project, pre_import, user_name='tester')
        self.assertEqual(self._location_names(), ['Neuer Hof'])
        self._assert_not_offered()

    def test_no_change_when_location_was_deleted_by_non_import_batch_and_restored(self) -> None:
        batch = BatchOperation.objects.create(
            project=self.project,
            operation_type=BatchOperation.TYPE_AREA_REMOVAL,
            reverted_at=timezone.now(),
        )
        EntityRevision.objects.create(
            project=self.project, entity_type='location', object_id=self.default_location.pk,
            action=EntityRevision.ACTION_DELETED, snapshot={}, display_name='Neuer Hof',
            batch_operation=batch,
        )
        self._assert_not_offered()
