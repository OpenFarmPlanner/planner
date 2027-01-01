"""Preview/confirm geometry writes, the dated structure contract and checked Undo (#1634)."""

from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model

from farm.history.project_restore import (
    capture_project_state,
    record_project_checkpoint,
    restore_project_version,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
    CropLoss,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.bed_capacity import calculate_bed_capacity
from farm.services.growing_area_geometry import GeometryFacts, correct_version, resolve_geometry
from farm.tests.api_base import ProjectApiTestCase

Version = GrowingAreaGeometryVersion
PREVIEW_URL = '/openfarmplanner/api/growing-area-geometry/preview/'
CONFIRM_URL = '/openfarmplanner/api/growing-area-geometry/confirm/'
NEXT_YEAR = date.today().year + 1
NOVEMBER_END = date(NEXT_YEAR - 1, 11, 30)
DECEMBER_MID = date(NEXT_YEAR - 1, 12, 10)


class NovemberEnd(date):
    """Pins the day geometry is viewed on, so the season's late observation is in effect."""

    @classmethod
    def today(cls) -> date:
        return NOVEMBER_END


viewed_in_november = patch('farm.services.growing_area_geometry.date', NovemberEnd)


class GeometryChangeTestCase(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.bed.length_m, self.bed.width_m = 10, 1
        self.bed.save()
        self.next_season = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR, 1, 1),
            end_date=date(NEXT_YEAR, 12, 31),
        )
        self.crop_ = Crop.objects.create(
            name='Salat', project=self.project, growth_duration_days=60, harvest_duration_days=10,
        )

    def plan(self, start: date, end: date, area: str, bed: Bed | None = None) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project, crop=self.crop_, bed=bed or self.bed, planting_date=start,
            harvest_date=end - timedelta(days=5), harvest_end_date=end,
            harvest_date_is_explicit=True, harvest_end_date_is_explicit=True,
            area_usage_sqm=Decimal(area),
        )

    def preview(self, **body):
        payload = {'kind': 'bed', 'id': self.bed.pk, 'action': 'physical_change',
                   'season': self.next_season.pk, **body}
        return self.client.post(PREVIEW_URL, payload, format='json')

    def confirm(self, preview, request_id=None):
        return self.client.post(CONFIRM_URL, {
            'token': preview.data['token'], 'request_id': str(request_id or uuid4()),
        }, format='json')

    def undo(self, receipt):
        batch_id = receipt.data['batch_id']
        return self.client.post(f'/openfarmplanner/api/history/batch/{batch_id}/revert/')

    def bed_at(self, day: date):
        return resolve_geometry(self.project, day, beds=[self.bed.pk]).get('bed', self.bed.pk)

    def measurement_match(self, url, *, with_position=False, **headers):
        current = self.client.get(url, **headers).json()
        keys = ('as_of', 'version_id', 'revision', 'timeline_revision')
        match = {key: current['geometry'][key] for key in keys}
        match['updated_at'] = current['updated_at']
        if with_position:
            layouts_url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
            scene = self.client.get(layouts_url)
            match['scene_revision'] = scene.data['move_revision']
        return match


class GraphicMeasurementMatchTest(GeometryChangeTestCase):
    def test_expanding_a_parcel_or_undoing_its_shrink_preserves_site_plantings(self):
        self.location.width_m, self.location.length_m = 20, 20
        self.location.boundary_x, self.location.boundary_y = 0, 0
        self.location.save()
        self.field.width_m, self.field.length_m = 3, 2
        self.field.save()
        self.bed.length_m, self.bed.width_m = 1, 1
        self.bed.save()
        FieldLayout.objects.create(
            project=self.project, location=self.location, field=self.field, x=0, y=0,
        )
        url = f'/openfarmplanner/api/fields/{self.field.pk}/'
        version = self.measurement_match(url)['version_id']
        values = {
            'kind': 'field', 'id': self.field.pk, 'action': 'correction', 'season': None,
            'version_id': version,
        }
        shrink = self.preview(**values, width_m=2)
        self.assertEqual(shrink.status_code, 200, shrink.data)
        self.assertTrue(shrink.data['can_confirm'], shrink.data)
        shrunk = self.confirm(shrink)
        self.assertEqual(shrunk.status_code, 200, shrunk.data)
        PlantingPlan.objects.create(
            project=self.project, crop=self.crop, planting_date=date.today(),
            site=self.location, direct_area=True, area_usage_sqm=1,
            layout={'kind': 'area', 'x_m': 2.5, 'y_m': 0, 'width_m': 1, 'length_m': 1},
        )
        blocked = self.preview(**values, width_m=3)
        self.assertFalse(blocked.data['can_confirm'])
        self.assertIn({'code': 'graphic_area_move_layout_overlap'}, blocked.data['conflicts'])
        for edit in ({'width_m': 3, 'layout': {'x': 0, 'y': 0}}, {'layout': {'x': 54, 'y': 0}}):
            direct = self.client.patch(url, edit, format='json')
            self.assertEqual(direct.status_code, 409)
            self.assertEqual(direct.data['code'], 'graphic_area_move_layout_overlap')
        layouts_url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
        for edit in (
            {'field_layouts': [{'field': self.field.pk, 'x': 54, 'y': 0}]},
            {'location_boundary': {'x': -54, 'y': 0}},
        ):
            payload = {'bed_layouts': [], 'field_layouts': [], **edit}
            legacy = self.client.put(layouts_url, payload, format='json')
            self.assertEqual(legacy.status_code, 409, legacy.data)
            self.assertEqual(legacy.data['code'], 'graphic_area_move_layout_overlap')
        undo = self.undo(shrunk)
        self.assertEqual(undo.status_code, 409)
        self.assertEqual(undo.data['code'], 'geometry_undo_blocked')
        self.field.refresh_from_db()
        self.assertEqual(self.field.width_m, 2)

    def test_seasonless_setup_resize_is_reversible_until_it_has_recorded_use(self):
        url = f'/openfarmplanner/api/beds/{self.bed.pk}/'

        def resize(width):
            match = self.measurement_match(url)
            requested = self.client.patch(f'{url}?graphic_measurement=checked', {
                'width_m': width, 'expected_geometry': match,
            }, format='json')
            self.assertEqual(requested.status_code, 409, requested.data)
            self.assertTrue(requested.data['graphic_resize']['initial_setup'])
            return self.preview(
                action='correction', season=None, version_id=requested.data['version_id'],
                revision=requested.data['revision'], width_m=width,
                graphic_resize=requested.data['graphic_resize'],
            )

        applied = self.confirm(resize(1.5))
        self.assertEqual(applied.status_code, 200, applied.data)
        inverse = self.undo(applied)
        self.assertEqual(inverse.status_code, 200, inverse.data)
        self.assertEqual(self.bed_at(date.today()).width_m, 1)
        other_admin = get_user_model().objects.create_user(
            username='geometry-redo', email='redo@example.com',
        )
        ProjectMembership.objects.create(user=other_admin, project=self.project, role='admin')
        self.client.force_authenticate(user=other_admin)
        reapplied = self.undo(inverse)
        self.assertEqual(reapplied.status_code, 200, reapplied.data)
        batch = BatchOperation.objects.get(pk=reapplied.data['batch_id'])
        self.assertEqual(batch.initiated_by_id, other_admin.pk)
        self.assertEqual(batch.revisions.get(entity_type='bed').actor_account_id, other_admin.pk)
        self.assertEqual(self.bed_at(date.today()).width_m, 1.5)

        stale = resize(2)
        self.plan(date.today(), date.today() + timedelta(days=30), '2')
        self.assertEqual(self.confirm(stale).data['code'], 'geometry_edit_stale')
        self.assertEqual(self.undo(reapplied).data['code'], 'geometry_edit_stale')
        self.assertEqual(self.bed_at(date.today()).width_m, 1.5)

    def test_graphic_resize_and_typing_replay_between_checked_moves(self):
        self.field.length_m, self.field.width_m = 30, 20
        self.field.save()
        field_layout = FieldLayout.objects.create(
            project=self.project, location=self.location, field=self.field, x=36, y=18,
        )
        bed_layout = BedLayout.objects.create(
            project=self.project, location=self.location, bed=self.bed, x=9, y=9,
        )
        other = Bed.objects.create(
            project=self.project, field=self.field, name='Unplaced', length_m=3, width_m=1,
        )
        retirement = Season.objects.create(
            project=self.project, start_date=self.next_season.end_date + timedelta(days=1),
            end_date=self.next_season.end_date.replace(year=self.next_season.end_date.year + 1),
        )
        scene_url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
        moved = self.client.patch(scene_url, {
            'kind': 'field', 'parent': self.location.pk, 'ids': [self.field.pk], 'inferred': [],
            'dx': 18, 'dy': 0, 'revision': self.client.get(scene_url).data['move_revision'],
        }, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        url = f'/openfarmplanner/api/beds/{self.bed.pk}/'
        headers = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}

        def resize(width, placement=None, pins=None):
            match = self.measurement_match(url, with_position=True, **headers)
            if pins:
                match['inferred_positions'] = pins
            requested = self.client.patch(f'{url}?graphic_measurement=checked', {
                'width_m': width, 'expected_geometry': match,
                **({'layout': placement} if placement else {}),
            }, format='json', **headers)
            self.assertEqual(requested.status_code, 409, requested.data)
            self.assertTrue(requested.data['graphic_resize']['automatic'])
            preview = self.preview(width_m=width, graphic_resize=requested.data['graphic_resize'])
            self.assertTrue(preview.data['can_confirm'], preview.data)
            receipt = self.confirm(preview)
            self.assertEqual(receipt.status_code, 200, receipt.data)
            return receipt

        def state():
            field_layout.refresh_from_db()
            bed_layout.refresh_from_db()
            return (field_layout.x, bed_layout.x, self.bed_at(self.next_season.start_date).width_m,
                    BedLayout.objects.filter(bed=other).exists())

        handle = resize(1.4, {'x': 18, 'y': 9})
        typed = resize(1.8, pins=[{'id': other.pk, 'x': 18, 'y': 162}])
        self.assertEqual(state(), (54, 18, 1.8, True))
        self.assertEqual(self.bed_at(date.today()).width_m, 1)
        self.assertEqual(self.undo(moved).data['code'], 'graphic_area_move_changed')

        proposal = self.client.post('/openfarmplanner/api/growing-area-removal/preview/', {
            'kind': 'bed', 'ids': [self.bed.pk], 'season': retirement.pk, 'resolution': 'keep',
        }, format='json')
        self.assertTrue(proposal.data['can_confirm'], proposal.data)
        removal = self.client.post('/openfarmplanner/api/growing-area-removal/confirm/', {
            'token': proposal.data['token'], 'request_id': str(uuid4()), 'graphic_history': True,
        }, format='json')
        self.assertEqual(removal.status_code, 200, removal.data)
        self.assertEqual(self.bed_at(retirement.start_date).status, 'retired')
        restored = self.undo(removal)
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(state(), (54, 18, 1.8, True))

        inverse = []
        for receipt, expected in (
            (typed, (54, 18, 1.4, False)), (handle, (54, 9, 1, False)),
            (moved, (36, 9, 1, False)),
        ):
            result = self.undo(receipt)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertIn('batch_id', result.data)
            inverse.append(result)
            self.assertEqual(state(), expected)
        for receipt, expected in zip(reversed(inverse), (
            (54, 9, 1, False), (54, 18, 1.4, False), (54, 18, 1.8, True),
        ), strict=True):
            result = self.undo(receipt)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(state(), expected)
        reapplied = self.undo(restored)
        self.assertEqual(reapplied.status_code, 200, reapplied.data)
        self.assertEqual(self.bed_at(retirement.start_date).status, 'retired')
        self.assertEqual(self.undo(reapplied).status_code, 200)
        self.assertEqual(state(), (54, 18, 1.8, True))
        version = Version.objects.get(bed=self.bed, effective_from=self.next_season.start_date)
        correct_version(version, GeometryFacts.from_version(version))
        self.assertEqual(self.undo(result).data['code'], 'geometry_undo_changed')
        self.assertEqual(state(), (54, 18, 1.8, True))

    def test_stale_dimensions_and_handle_positions_are_atomic_for_each_area_kind(self):
        # Children first, so that every resize still fits the parent measured afterwards.
        areas = (('beds', self.bed), ('fields', self.field), ('locations', self.location))
        for (name, area), kind in zip(areas, ('bed', 'field', 'location'), strict=True):
            with self.subTest(area=name):
                url = f'/openfarmplanner/api/{name}/{area.pk}/'
                position_key = 'location_boundary' if name == 'locations' else 'layout'
                start = self.client.patch(url, {'length_m': 18, 'width_m': 15}, format='json')
                self.assertEqual(start.status_code, 200, start.data)
                expected = self.measurement_match(url, with_position=True)
                first = self.client.patch(url, {
                    'length_m': 17.5, 'width_m': 15, 'notes': 'Saved in the first editor',
                    'expected_geometry': expected, position_key: {'x': 18, 'y': 36},
                }, format='json')
                self.assertEqual(first.status_code, 200, first.data)
                scene_url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
                saved_scene = self.client.get(scene_url).json()
                revisions = EntityRevision.objects.filter(project=self.project)
                revision_count = revisions.count()
                stale = self.client.patch(url, {
                    'length_m': 18, 'width_m': 14.5, 'notes': 'An older note',
                    'expected_geometry': expected, position_key: {'x': 54, 'y': 72},
                }, format='json')
                self.assertEqual(stale.status_code, 409, stale.data)
                self.assertEqual(stale.data['code'], 'geometry_edit_stale')
                self.assertEqual(stale.data['conflict']['subject'], kind)
                self.assertEqual(stale.data['conflict']['actor'], 'self')
                saved = self.client.get(url).json()
                self.assertEqual((saved['length_m'], saved['width_m']), (17.5, 15))
                self.assertEqual(float(saved['area_sqm']), 262.5)
                self.assertEqual(saved['notes'], 'Saved in the first editor')
                self.assertEqual(self.client.get(scene_url).json(), saved_scene)
                self.assertEqual(revisions.count(), revision_count)

    def test_an_intervening_layout_move_blocks_a_handle_edit_with_the_same_measurements(self):
        url = f'/openfarmplanner/api/beds/{self.bed.pk}/'
        expected = self.measurement_match(url, with_position=True)
        BedLayout.objects.create(
            bed=self.bed, location=self.location, project=self.project, x=9, y=18,
        )
        stale = self.client.patch(url, {
            'length_m': 10, 'width_m': 2, 'layout': {'x': 18, 'y': 36},
            'expected_geometry': expected,
        }, format='json')
        self.assertEqual((stale.status_code, stale.data['code']), (409, 'geometry_edit_stale'))
        self.assertEqual(stale.data['conflict'], {'subject': 'area_layout', 'actor': 'unknown'})
        self.assertEqual(self.bed_at(date.today()).width_m, 1)
        self.assertEqual(BedLayout.objects.get(bed=self.bed).x, 9)


class PhysicalChangeTest(GeometryChangeTestCase):
    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_a_resize_from_a_season_keeps_the_earlier_interval(self, _localdate):
        earlier = self.plan(date(NEXT_YEAR - 1, 12, 1), date(NEXT_YEAR, 2, 1), '8')
        preview = self.preview(width_m=1.5)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertTrue(preview.data['can_confirm'])
        self.assertEqual(preview.data['effective_from'], date(NEXT_YEAR, 1, 1))
        self.assertEqual(preview.data['previous']['area_sqm'], 10.0)
        self.assertEqual(preview.data['proposed']['area_sqm'], 15.0)
        self.assertEqual(preview.data['affected_plans']['count'], 1)
        self.assertEqual(preview.data['affected_plans']['results'][0]['id'], earlier.pk)

        confirmed = self.confirm(preview)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(self.bed_at(date(NEXT_YEAR - 1, 12, 31)).area_sqm, Decimal('10.0'))
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 1, 1)).area_sqm, Decimal('15.0'))
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.area_sqm, Decimal('10.0'))  # today's mirror is unchanged
        earlier.refresh_from_db()
        self.assertEqual(earlier.area_usage_sqm, Decimal('8'))
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        self.assertEqual(batch.context['proposed']['area_sqm'], 15.0)
        self.assertNotIn('_request_hash', confirmed.data)
        self.assertTrue(batch.revisions.filter(entity_type='bed', object_id=self.bed.pk).exists())

    def test_a_bed_cannot_shrink_below_a_placed_crop_layout(self):
        # #1582: a placed layout must still lie inside the new measurements.
        placed = self.plan(date(NEXT_YEAR, 1, 1), date(NEXT_YEAR, 3, 1), '1')
        placed.layout = {'kind': 'area', 'x_m': 0.0, 'y_m': 8.0, 'width_m': 0.5, 'length_m': 2.0}
        placed.save(update_fields=['layout'])

        shorter = self.preview(length_m=9.5)
        self.assertFalse(shorter.data['can_confirm'])
        self.assertIn(
            {'code': 'geometry_layouts_outside', 'plans': [placed.pk]}, shorter.data['conflicts'],
        )
        # Wider, or shorter but still holding the layout, stays possible.
        self.assertTrue(self.preview(width_m=1.5).data['can_confirm'])
        narrower = self.preview(length_m=10.0, width_m=0.6)
        codes = [conflict['code'] for conflict in narrower.data['conflicts']]
        self.assertNotIn('geometry_layouts_outside', codes)

    def test_a_smaller_area_conflicts_with_a_future_plan(self):
        self.plan(date(NEXT_YEAR, 1, 1), date(NEXT_YEAR, 3, 1), '8')
        preview = self.preview(width_m=0.5)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['token'])
        conflict = preview.data['conflicts'][0]
        self.assertEqual(conflict['code'], 'geometry_capacity_exceeded')
        self.assertEqual(conflict['used_area_sqm'], 8.0)

    def test_shortening_a_bed_allows_plans_filling_the_new_sides_when_area_rounds_down(self):
        """Shortening a bed after shortening its plan to the same length must succeed (#3303)."""
        bed = Bed.objects.create(
            name='Shortenable', field=self.field, length_m=20.0, width_m=0.75, project=self.project,
        )
        self.assertEqual(bed.area_sqm, Decimal('15.0'))
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.next_season, crop=self.crop_, bed=bed,
            planting_date=date(NEXT_YEAR, 3, 1), area_usage_sqm=Decimal('15.00'),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(
            harvest_end_date=date(NEXT_YEAR, 6, 1),
            operational_harvest_end_date=date(NEXT_YEAR, 6, 1),
        )

        # Each length whose area rounds down (and 18.5 m which rounds up) accepts its exact plan
        # area and still blocks an area 0.01 m² above the effective limit.
        for new_length, plan_area, stored_area, over_area in (
            (18.3, Decimal('13.73'), 13.7, Decimal('13.74')),
            (18.5, Decimal('13.88'), 13.9, Decimal('13.91')),
            (18.7, Decimal('14.03'), 14.0, Decimal('14.04')),
            (19.1, Decimal('14.33'), 14.3, Decimal('14.34')),
        ):
            with self.subTest(length_m=new_length):
                PlantingPlan.objects.filter(pk=plan.pk).update(area_usage_sqm=plan_area)
                allowed = self.preview(id=bed.pk, length_m=new_length)
                self.assertEqual(allowed.status_code, 200, allowed.data)
                self.assertTrue(allowed.data['can_confirm'], allowed.data)
                self.assertEqual(allowed.data['proposed']['area_sqm'], stored_area)

                PlantingPlan.objects.filter(pk=plan.pk).update(area_usage_sqm=over_area)
                blocked = self.preview(id=bed.pk, length_m=new_length)
                self.assertFalse(blocked.data['can_confirm'])
                self.assertIn(
                    {
                        'code': 'geometry_capacity_exceeded',
                        'used_area_sqm': float(over_area),
                        'area_sqm': stored_area,
                    },
                    blocked.data['conflicts'],
                )

        # Area-only shortening (without sides) still enforces the declared 13.7 m² strictly.
        PlantingPlan.objects.filter(pk=plan.pk).update(area_usage_sqm=Decimal('13.73'))
        declared_only = self.preview(id=bed.pk, length_m=None, width_m=None, area_sqm='13.7')
        self.assertFalse(declared_only.data['can_confirm'])
        self.assertEqual(declared_only.data['conflicts'][0]['code'], 'geometry_capacity_exceeded')

        # Confirming the 18.3 m shortening writes 13.7 m², and BedCapacity still fits 13.73 m².
        ready = self.preview(id=bed.pk, length_m=18.3)
        self.assertTrue(ready.data['can_confirm'], ready.data)
        confirmed = self.confirm(ready)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        capacity = calculate_bed_capacity(
            bed, start=date(NEXT_YEAR, 3, 1), end=date(NEXT_YEAR, 6, 1), exclude_plan_id=plan.pk,
        )
        self.assertTrue(capacity.has_room_for(Decimal('13.73')))
        self.assertFalse(capacity.has_room_for(Decimal('13.74')))

    def test_shortening_a_us_customary_bed_keeps_exact_foot_precision(self):
        """Foot-grid beds have exact areas and must still reject even 0.01 ft² over capacity."""
        square_foot = Decimal('0.09290304')
        us_bed = Bed.objects.create(
            name='US bed', field=self.field, length_m=30.48, width_m=0.762, project=self.project,
        )
        plan = PlantingPlan.objects.create(
            project=self.project, season=self.next_season, crop=self.crop_, bed=us_bed,
            planting_date=date(NEXT_YEAR, 3, 1), area_usage_sqm=125 * square_foot,
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(
            harvest_end_date=date(NEXT_YEAR, 6, 1),
            operational_harvest_end_date=date(NEXT_YEAR, 6, 1),
        )
        # Shorten from 100 x 2.5 ft (250 ft²) to 50 x 2.5 ft (125 ft²).
        exact = self.preview(id=us_bed.pk, length_m=15.24)
        self.assertTrue(exact.data['can_confirm'], exact.data)
        PlantingPlan.objects.filter(pk=plan.pk).update(
            area_usage_sqm=125 * square_foot + square_foot / 100,
        )
        over = self.preview(id=us_bed.pk, length_m=15.24)
        self.assertFalse(over.data['can_confirm'])
        self.assertEqual(over.data['conflicts'][0]['code'], 'geometry_capacity_exceeded')

    def test_direct_layouts_and_allocations_still_fit_the_proposed_parent_dimensions(self):
        separate_site = Location.objects.create(name='Separate site', project=self.project)
        for kind, parent, lookup in (
            ('location', separate_site, 'site'),
            ('field', self.field, 'parcel'),
        ):
            with self.subTest(kind=kind):
                parent.width_m = parent.length_m = 10
                parent.save()
                planting = date(NEXT_YEAR, 2, 1)
                base = {
                    'project': self.project, 'crop': self.crop_, 'planting_date': planting,
                    'area_usage_sqm': Decimal('9.00'), 'direct_area': True, lookup: parent,
                }
                placed = PlantingPlan.objects.create(
                    **base,
                    layout={
                        'kind': 'area',
                        'procedural': True,
                        'x_m': 0,
                        'y_m': 0,
                        'width_m': 3,
                        'length_m': 3,
                    },
                )
                PlantingPlan.objects.create(**base)

                outside = self.preview(kind=kind, id=parent.pk, width_m=2)
                self.assertEqual(outside.status_code, 200, outside.data)
                self.assertFalse(outside.data['can_confirm'])
                self.assertIn(
                    {'code': 'geometry_layouts_outside', 'plans': [placed.pk]},
                    outside.data['conflicts'],
                )
                self.assertIsNone(outside.data['token'])

                capacity = self.preview(kind=kind, id=parent.pk, width_m=3, length_m=3)
                self.assertEqual(capacity.status_code, 200, capacity.data)
                self.assertFalse(capacity.data['can_confirm'])
                self.assertIn(
                    {'code': 'geometry_capacity_exceeded', 'used_area_sqm': 18.0, 'area_sqm': 9.0},
                    capacity.data['conflicts'],
                )
                self.assertTrue(
                    self.preview(kind=kind, id=parent.pk, width_m=11).data['can_confirm']
                )

    def test_confirmation_replays_and_rejects_a_reused_request_id(self):
        preview = self.preview(width_m=1.5)
        request_id = uuid4()
        first = self.confirm(preview, request_id)
        replay = self.confirm(preview, request_id)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.data, first.data)
        # Both name the batch, so the client can undo exactly this change (#1780).
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        self.assertEqual(first.data['batch_id'], batch.pk)
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 2)
        other = self.preview(season=None, action='correction', version_id=first.data['version_id'],
                             width_m=1.6)
        reused = self.confirm(other, request_id)
        self.assertEqual(reused.status_code, 409)
        self.assertEqual(reused.data['code'], 'geometry_request_changed')

    def test_a_plan_changed_after_the_preview_makes_it_stale(self):
        plan = self.plan(date(NEXT_YEAR, 2, 1), date(NEXT_YEAR, 4, 1), '5')
        preview = self.preview(width_m=1.5)
        plan.area_usage_sqm = Decimal('6')
        plan.save()
        response = self.confirm(preview)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_preview_stale')
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 1)

    def test_same_boundary_changes_reuse_the_version_and_undo_in_order(self):
        original_preview, request_id = self.preview(width_m=1.5), uuid4()
        first = self.confirm(original_preview, request_id)
        second = self.confirm(self.preview(width_m=2))
        third = self.confirm(self.preview(action='correction', season=None,
                                          version_id=first.data['version_id'], width_m=2.5))
        for revision, receipt in enumerate((first, second, third), start=1):
            self.assertEqual(receipt.status_code, 200, receipt.data)
            self.assertEqual(receipt.data['version_id'], first.data['version_id'])
            self.assertEqual(receipt.data['revision_after'], revision)
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 2.5)
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 2)

        early = self.undo(first)
        self.assertEqual((early.status_code, early.data['code']), (409, 'geometry_undo_changed'))
        stale = self.preview(width_m=3)
        for receipt, width in ((third, 2.0), (second, 1.5)):
            undone = self.undo(receipt)
            self.assertEqual(undone.status_code, 200, undone.data)
            restored = self.bed_at(self.next_season.start_date)
            self.assertEqual(restored.version_id, first.data['version_id'])
            self.assertEqual(restored.width_m, width)
        self.assertGreater(restored.revision, third.data['revision_after'])
        stale_result = self.confirm(stale)
        self.assertEqual(stale_result.status_code, 409)
        self.assertEqual(stale_result.data['code'], 'geometry_preview_stale')
        self.assertEqual(self.confirm(original_preview, request_id).data, first.data)

        latest = self.confirm(self.preview(width_m=3.0))
        self.assertEqual(latest.status_code, 200, latest.data)
        undone = self.undo(latest)
        self.assertEqual(undone.status_code, 200, undone.data)
        undone = self.undo(first)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 1.0)
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 1)

    def test_undo_keeps_a_revision_gap_from_an_independent_correction(self):
        first = self.confirm(self.preview(width_m=1.5))
        version = Version.objects.get(pk=first.data['version_id'])
        correct_version(version, GeometryFacts.from_version(version))
        second = self.confirm(self.preview(width_m=2.0))
        undone = self.undo(second)
        self.assertEqual(undone.status_code, 200, undone.data)
        earlier = self.undo(first)
        self.assertEqual(earlier.status_code, 409)
        self.assertEqual(earlier.data['code'], 'geometry_undo_changed')
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 1.5)

    def test_a_season_before_the_first_observation_is_refused(self):
        past = Season.objects.create(
            project=self.project, start_date=date(2020, 1, 1), end_date=date(2020, 12, 31),
        )
        response = self.preview(season=past.pk, width_m=1.5)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_not_recorded_at_date')

    def test_a_preview_of_another_user_cannot_be_confirmed(self):
        preview = self.preview(width_m=1.5)
        other = type(self.user).objects.create_user(username='other', password='x', is_active=True)
        self.project.memberships.create(user=other, role='admin')
        self.client.force_authenticate(user=other)
        response = self.confirm(preview)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_preview_stale')

    def test_other_projects_areas_are_not_found(self):
        other = Project.objects.create(name='Other', slug='other-geometry-change')
        location = Location.objects.create(project=other, name='Hidden')
        response = self.client.post(PREVIEW_URL, {
            'kind': 'location', 'id': location.pk, 'action': 'physical_change',
            'season': self.next_season.pk, 'length_m': 5,
        }, format='json')
        self.assertEqual(response.status_code, 404)

    def test_invalid_measurements_are_rejected(self):
        for body in ({'width_m': -1}, {'width_m': 0}, {'area_sqm': '0.001'}):
            with self.subTest(body=body):
                self.assertEqual(self.preview(**body).status_code, 400)


class SeasonalPhysicalChangeTest(GeometryChangeTestCase):
    def setUp(self):
        super().setUp()
        self.start = date(NEXT_YEAR - 1, 10, 1)
        self.season = Season.objects.create(
            project=self.project, start_date=self.start, end_date=date(NEXT_YEAR - 1, 12, 31),
        )
        self.observed = self.start + timedelta(days=40)
        self.setup = Version.objects.get(bed=self.bed)
        Version.objects.filter(pk=self.setup.pk).update(effective_from=self.observed)
        self.url = f'/openfarmplanner/api/beds/{self.bed.pk}/'

    def test_an_unused_late_observation_also_changes_from_the_selected_season(self):
        edited = self.client.patch(self.url, {'width_m': 1.5}, format='json',
                                   HTTP_X_SEASON_ID=str(self.season.pk))
        self.assertEqual(
            (edited.status_code, edited.data['code']), (409, 'geometry_preview_required'),
        )
        self.assertTrue(edited.data['physical_change_available'])
        self.assertEqual(self.bed_at(self.start).status, 'unknown')
        confirmed = self.confirm(self.preview(season=self.season.pk, width_m=1.5))
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(self.bed_at(self.start).width_m, 1.5)

    def test_project_restore_keeps_the_original_observation_and_applicable_resize(self):
        original_name = self.bed.name
        receipt = self.confirm(self.preview(season=self.season.pk, width_m=1.5))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        record_project_checkpoint(self.project, capture_project_state(self.project))
        checkpoint = EntityRevision.objects.filter(project=self.project).latest('created_at')
        renamed = self.client.patch(self.url, {'name': 'Different name'}, format='json')
        self.assertEqual(renamed.status_code, 200, renamed.data)
        restore_project_version(self.project, checkpoint, user_name='tester')
        self.bed.refresh_from_db()
        self.setup.refresh_from_db()
        self.assertEqual(self.bed.name, original_name)
        self.assertTrue(self.setup.superseded)
        self.assertEqual((self.setup.effective_from, self.setup.width_m), (self.observed, 1.0))
        self.assertEqual(self.bed_at(self.start).version_id, receipt.data['version_id'])
        self.assertEqual(self.bed_at(self.start - timedelta(days=1)).status, 'unknown')

    @viewed_in_november
    def test_explicit_correction_previews_even_an_unused_existing_version(self):
        before = self.client.get(self.url).data['geometry']
        response = self.client.patch(
            self.url + '?geometry_action=correction', {'width_m': 1.5}, format='json',
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['measurement_action'], 'correction')
        self.assertEqual(response.data['version_id'], before['version_id'])
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.width_m, 1)
        preview = self.preview(
            action='correction', season=None, version_id=response.data['version_id'],
            revision=response.data['revision'], width_m=1.5,
        )
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertEqual(Version.objects.get(bed=self.bed).width_m, 1.5)

    def test_default_resize_preserves_compatible_future_plan_allocation(self):
        planting_day = self.next_season.start_date + timedelta(days=30)
        plan = self.plan(planting_day, planting_day + timedelta(days=80), '8')
        response = self.client.patch(
            self.url, {'width_m': 1.2}, format='json', HTTP_X_SEASON_ID=str(self.next_season.pk),
        )
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['measurement_action'], 'physical_change')
        preview = self.preview(width_m=1.2)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(self.confirm(preview).status_code, 200)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('8'))
        self.assertEqual(plan.bed_id, self.bed.pk)
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 1.2)

    def test_a_new_unused_setup_can_be_adjusted_directly_in_its_own_season(self):
        selected = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}
        created = self.client.post('/openfarmplanner/api/beds/', {
            'name': 'New bed', 'field': self.field.pk, 'length_m': 5, 'width_m': 1,
        }, format='json', **selected)
        self.assertEqual(created.status_code, 201, created.data)
        bed_id = created.data['id']
        setup = Version.objects.get(bed_id=bed_id)
        edited = self.client.patch(
            f'/openfarmplanner/api/beds/{bed_id}/', {'width_m': 1.5}, format='json', **selected,
        )
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(edited.data['geometry']['version_id'], setup.pk)
        setup.refresh_from_db()
        self.assertEqual((setup.effective_from, setup.width_m), (self.next_season.start_date, 1.5))

    def test_first_late_observation_is_kept_with_a_subsequent_explicit_version(self):
        # A previous season's plan still has its original capacity and no dated measurements.
        earlier = self.plan(self.start - timedelta(days=60), self.start - timedelta(days=1), '8')
        following = self.confirm(self.preview(width_m=2))
        self.assertEqual(following.status_code, 200, following.data)
        edit = self.client.patch(self.url, {'width_m': 1.5}, format='json',
                                 HTTP_X_SEASON_ID=str(self.season.pk))
        self.assertEqual(edit.status_code, 409, edit.data)
        self.assertTrue(edit.data['physical_change_available'])
        preview = self.preview(season=self.season.pk, width_m=1.5)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(preview.data['previous']['width_m'], 1.0)
        self.assertEqual(preview.data['continues_after']['id'], following.data['version_id'])
        receipt = self.confirm(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.setup.refresh_from_db()
        self.assertTrue(self.setup.superseded)
        self.assertEqual((self.setup.effective_from, self.setup.width_m), (self.observed, 1.0))
        previous_day = self.start - timedelta(days=1)
        self.assertEqual(self.bed_at(previous_day).status, 'unknown')
        self.assertEqual(calculate_bed_capacity(self.bed, start=previous_day, end=previous_day)
                         .bed_area_sqm, Decimal('10.0'))
        self.assertEqual(self.bed_at(self.start).width_m, 1.5)
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 2.0)
        earlier.refresh_from_db()
        self.assertEqual((earlier.bed_id, earlier.area_usage_sqm), (self.bed.pk, Decimal('8')))

        undo_url = f"/openfarmplanner/api/history/batch/{receipt.data['batch_id']}/revert/"
        undo = self.client.post(undo_url)
        self.assertEqual(undo.status_code, 200, undo.data)
        self.setup.refresh_from_db()
        self.assertFalse(self.setup.superseded)
        self.assertEqual(self.bed_at(self.start).status, 'unknown')
        self.assertEqual(self.bed_at(self.observed).version_id, self.setup.pk)
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 2.0)

    def test_new_setup_can_change_on_its_boundary_but_keeps_earlier_unavailability(self):
        created = self.client.post('/openfarmplanner/api/beds/', {
            'name': 'New bed', 'field': self.field.pk, 'length_m': 5, 'width_m': 1,
        }, format='json', HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(created.status_code, 201, created.data)
        self.bed = Bed.objects.get(pk=created.data['id'])
        setup = Version.objects.get(bed=self.bed)
        early = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(early.data['code'], 'geometry_not_recorded_at_date')
        receipt = self.confirm(self.preview(width_m=1.5))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        setup.refresh_from_db()
        self.assertTrue(setup.superseded)
        self.assertEqual(self.bed_at(self.start).status, 'not_yet_available')
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 1.5)

    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_a_continuing_plan_without_actuals_is_protected(self, _localdate):
        plan = self.plan(self.start - timedelta(days=10), self.start + timedelta(days=60), '2')
        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertEqual(blocked.data['affected_plans']['results'][0]['id'], plan.pk)
        self.assertEqual(blocked.data['suggested_season']['id'], self.next_season.pk)
        self.assertIsNone(blocked.data['token'])

    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_a_later_season_save_invalidates_an_open_graphic_resize(self, _localdate):
        self.plan(self.start - timedelta(days=10), self.start + timedelta(days=60), '2')
        record_project_checkpoint(self.project, capture_project_state(self.project))
        headers = {'HTTP_X_SEASON_ID': str(self.season.pk)}
        original = self.measurement_match(self.url, **headers)
        current = self.client.get(self.url, **headers).json()
        drafts = []
        for width in (1.5, 2):
            edit = self.client.patch(self.url, {'width_m': width, 'expected_geometry': original},
                                     format='json', **headers)
            self.assertEqual(edit.status_code, 409, edit.data)
            resize = edit.data['graphic_resize']
            earlier = self.preview(season=self.season.pk, width_m=width, graphic_resize=resize)
            self.assertEqual(earlier.data['suggested_season']['id'], self.next_season.pk)
            drafts.append(resize)

        first_preview = self.preview(width_m=1.5, graphic_resize=drafts[0])
        receipt = self.confirm(first_preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        # A future version changes neither the displayed version nor the present row.
        after = self.client.get(self.url, **headers).json()
        self.assertEqual(after['geometry']['version_id'], current['geometry']['version_id'])
        self.assertEqual(after['updated_at'], current['updated_at'])
        self.assertNotEqual(after['geometry']['timeline_revision'], original['timeline_revision'])
        stale = self.preview(width_m=2, graphic_resize=drafts[1])
        self.assertEqual((stale.status_code, stale.data['code']), (409, 'geometry_edit_stale'))
        self.assertEqual(self.bed_at(self.next_season.start_date).width_m, 1.5)

    def test_late_harvest_on_a_descendant_protects_the_season_and_correction_preserves_it(self):
        self.field.length_m, self.field.width_m = 20, 10
        self.field.save()
        Version.objects.filter(field=self.field).update(effective_from=self.observed)
        plan = self.plan(self.start - timedelta(days=60), self.start - timedelta(days=1), '8')
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.crop_, date=self.start + timedelta(days=1),
            quantity=Decimal('2'), unit='kg',
        )
        allocation = HarvestAllocation.objects.create(
            project=self.project, harvest=harvest, planting_plan=plan, quantity=Decimal('2'),
        )
        blocked = self.preview(kind='field', id=self.field.pk, season=self.season.pk, width_m=12)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertEqual(blocked.data['suggested_season']['id'], self.next_season.pk)
        setup = Version.objects.get(field=self.field)
        correction = self.preview(kind='field', id=self.field.pk, action='correction', season=None,
                                  version_id=setup.pk, revision=setup.revision, width_m=12)
        self.assertEqual(self.confirm(correction).status_code, 200)
        allocation.refresh_from_db()
        plan.refresh_from_db()
        self.assertEqual(allocation.quantity, Decimal('2'))
        self.assertEqual(allocation.planting_plan_id, plan.pk)
        self.assertEqual((plan.bed_id, plan.area_usage_sqm), (self.bed.pk, Decimal('8')))
        receipt = self.confirm(self.preview(kind='field', id=self.field.pk, width_m=14))
        self.assertEqual(receipt.status_code, 200, receipt.data)

    def test_suggested_season_must_also_pass_the_capacity_check(self):
        plant = self.plan(self.start, self.start + timedelta(days=40), '2')
        PlantingPlan.objects.filter(pk=plant.pk).update(
            actual_sowing_date=self.start,
            recorded_harvest_end_date=self.start + timedelta(days=40),
        )
        next_start = self.next_season.start_date
        self.plan(next_start, next_start + timedelta(days=60), '8')
        later = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR + 1, 1, 1),
            end_date=date(NEXT_YEAR + 1, 12, 31),
        )
        blocked = self.preview(season=self.season.pk, width_m=0.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertEqual(blocked.data['suggested_season']['id'], later.pk)

    def test_expired_scheduled_harvest_does_not_finish_a_recorded_planting(self):
        plan = self.plan(self.start - timedelta(days=90), self.start - timedelta(days=10), '2')
        planting = self.start - timedelta(days=80)
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_transplanting_date=planting)
        CropLoss.objects.create(
            project=self.project, planting_plan=plan, date=self.start - timedelta(days=5),
            loss_type='partial', cause='frost', extent_value=10, extent_unit='percent',
        )

        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertIsNone(blocked.data['suggested_season'])
        self.assertIsNone(blocked.data['token'])

        PlantingPlan.objects.filter(pk=plan.pk).update(
            recorded_harvest_end_date=self.start - timedelta(days=1),
        )
        completed = self.preview(season=self.season.pk, width_m=1.5)
        self.assertTrue(completed.data['can_confirm'], completed.data)

    def test_perennial_harvest_does_not_finish_the_planting_but_total_loss_does(self):
        self.crop_.life_cycle = 'perennial'
        self.crop_.planning_type = 'perennial'
        self.crop_.save(update_fields=['life_cycle', 'planning_type'])
        plan = self.plan(self.start - timedelta(days=90), self.start - timedelta(days=10), '2')
        planting = self.start - timedelta(days=80)
        PlantingPlan.objects.filter(pk=plan.pk).update(
            actual_sowing_date=planting, recorded_harvest_end_date=self.start - timedelta(days=7),
        )
        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        CropLoss.objects.create(
            project=self.project, planting_plan=plan, date=self.start - timedelta(days=5),
            loss_type='total', cause='frost',
        )
        completed = self.preview(season=self.season.pk, width_m=1.5)
        self.assertTrue(completed.data['can_confirm'], completed.data)

    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_recorded_completion_overrides_a_nominally_continuing_schedule(self, _localdate):
        planting = self.start - timedelta(days=30)
        plan = self.plan(planting, self.start + timedelta(days=35), '2')
        PlantingPlan.objects.filter(pk=plan.pk).update(
            actual_sowing_date=planting, recorded_harvest_end_date=self.start - timedelta(days=5),
        )
        preview = self.preview(season=self.season.pk, width_m=1.5)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        # Its operational occupancy ends with the recorded harvest (#2371).
        self.assertNotIn(
            plan.pk, [row['id'] for row in preview.data['affected_plans']['results']],
        )

    def test_recorded_harvests_spanning_the_entire_interval_protect_its_geometry(self):
        plan = self.plan(self.start - timedelta(days=90), self.start - timedelta(days=30), '2')
        following = self.confirm(self.preview(width_m=2))
        self.assertEqual(following.status_code, 200, following.data)
        harvest_start = self.start - timedelta(days=5)
        harvest_end = self.next_season.start_date + timedelta(days=5)
        for recorded in (
            {'actual_harvest_start_date': harvest_start, 'recorded_harvest_end_date': harvest_end},
            {'harvest_occurrence_actuals': {'occurrences': {str(harvest_start.year): {
                'start_date': harvest_start.isoformat(), 'end_date': harvest_end.isoformat(),
            }}}},
        ):
            with self.subTest(recorded=recorded):
                PlantingPlan.objects.filter(pk=plan.pk).update(
                    **{'actual_harvest_start_date': None, 'recorded_harvest_end_date': None,
                       'harvest_occurrence_actuals': {}, **recorded},
                )
                blocked = self.preview(season=self.season.pk, width_m=1.5)
                self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
                self.assertIsNone(blocked.data['token'])
                self.assertEqual(
                    blocked.data['continues_after']['id'], following.data['version_id'],
                )

    def test_executed_task_protects_its_interval_but_leaves_earlier_changes_possible(self):
        self.field.length_m, self.field.width_m = 20, 10
        self.field.save()
        Version.objects.filter(field=self.field).update(effective_from=self.observed)
        task = Task.objects.create(
            project=self.project, field=self.field, status='pending', title='Hoeing',
            due_date=self.next_season.start_date + timedelta(days=4),
        )
        self.assertEqual(self.confirm(self.preview(kind='field', id=self.field.pk, width_m=12))
                         .status_code, 200)
        Task.objects.filter(pk=task.pk).update(
            status='completed',
            updated_at=datetime.combine(task.due_date, time(hour=12), tzinfo=UTC),
        )
        earlier = self.preview(kind='field', id=self.field.pk, season=self.season.pk, width_m=11)
        self.assertTrue(earlier.data['can_confirm'], earlier.data)
        self.assertEqual(
            earlier.data['interval_end'], self.next_season.start_date - timedelta(days=1),
        )
        later = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR + 1, 1, 1),
            end_date=date(NEXT_YEAR + 1, 12, 31),
        )
        later_preview = self.preview(kind='field', id=self.field.pk, season=later.pk, width_m=15)
        self.assertTrue(later_preview.data['can_confirm'], later_preview.data)

    def test_actual_added_after_preview_blocks_confirmation_or_a_later_undo(self):
        start = self.next_season.start_date
        plan = self.plan(start + timedelta(days=30), start + timedelta(days=60), '2')
        preview = self.preview(width_m=1.5)
        self.assertTrue(preview.data['can_confirm'])
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=start)
        stale = self.confirm(preview)
        self.assertEqual((stale.status_code, stale.data['code']), (409, 'geometry_preview_stale'))
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=None)
        receipt = self.confirm(self.preview(width_m=1.5))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=start)
        undo_url = f"/openfarmplanner/api/history/batch/{receipt.data['batch_id']}/revert/"
        undo = self.client.post(undo_url)
        self.assertEqual((undo.status_code, undo.data['code']), (409, 'geometry_undo_blocked'))
        self.assertEqual(self.bed_at(start).width_m, 1.5)

    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_physical_use_preview_reports_no_later_season_when_none_exists(self, _localdate):
        self.next_season.delete()
        plan = self.plan(self.start + timedelta(days=10), self.start + timedelta(days=50), '2')
        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertEqual(blocked.data['season']['id'], self.season.pk)
        self.assertEqual(blocked.data['season']['label'], self.season.label)
        self.assertEqual(blocked.data['physical_use']['source'], 'plans')
        self.assertEqual(blocked.data['physical_use']['plans']['results'][0]['id'], plan.pk)
        self.assertIsNone(blocked.data['suggested_season'])
        self.assertEqual(blocked.data['later_season_block'], {'reason': 'no_later_season'})

    def test_physical_use_preview_reports_continuing_cultivation_and_unlocks_on_recheck(self):
        plan = self.plan(self.start, self.start + timedelta(days=40), '2')
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=self.start)

        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertIsNone(blocked.data['suggested_season'])
        block = blocked.data['later_season_block']
        self.assertEqual(block['reason'], 'continuing_cultivation')
        self.assertEqual(block['season']['id'], self.next_season.pk)
        self.assertEqual(block['plan_count'], 1)
        self.assertEqual(block['plans'][0]['id'], plan.pk)
        self.assertFalse(block['plans'][0]['is_perennial'])
        self.assertTrue(block['plans'][0]['linkable'])

        PlantingPlan.objects.filter(pk=plan.pk).update(
            recorded_harvest_end_date=self.start + timedelta(days=40),
        )
        rechecked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(rechecked.data['suggested_season']['id'], self.next_season.pk)
        self.assertIsNone(rechecked.data['later_season_block'])

    def test_physical_use_preview_marks_perennial_continuing_cultivation(self):
        self.crop_.life_cycle = 'perennial'
        self.crop_.planning_type = 'perennial'
        self.crop_.save(update_fields=['life_cycle', 'planning_type'])
        plan = self.plan(self.start, self.start + timedelta(days=40), '2')
        PlantingPlan.objects.filter(pk=plan.pk).update(
            actual_sowing_date=self.start,
            recorded_harvest_end_date=self.start + timedelta(days=40),
        )

        blocked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertIsNone(blocked.data['suggested_season'])
        block = blocked.data['later_season_block']
        self.assertEqual(block['reason'], 'continuing_cultivation')
        self.assertEqual(block['plans'][0]['id'], plan.pk)
        self.assertTrue(block['plans'][0]['is_perennial'])

        PlantingPlan.objects.filter(pk=plan.pk).update(
            clearing_date=self.start + timedelta(days=60),
        )
        rechecked = self.preview(season=self.season.pk, width_m=1.5)
        self.assertEqual(rechecked.data['suggested_season']['id'], self.next_season.pk)
        self.assertIsNone(rechecked.data['later_season_block'])

    def test_physical_use_preview_reports_other_conflict_in_later_season(self):
        plant = self.plan(self.start, self.start + timedelta(days=40), '2')
        PlantingPlan.objects.filter(pk=plant.pk).update(
            actual_sowing_date=self.start,
            recorded_harvest_end_date=self.start + timedelta(days=40),
        )
        next_start = self.next_season.start_date
        self.plan(next_start, next_start + timedelta(days=60), '8')

        blocked = self.preview(season=self.season.pk, width_m=0.5)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertIsNone(blocked.data['suggested_season'])
        block = blocked.data['later_season_block']
        self.assertEqual(block['reason'], 'conflict')
        self.assertEqual(block['season']['id'], self.next_season.pk)
        self.assertEqual(block['conflicts'][0]['code'], 'geometry_capacity_exceeded')

    @patch(
        'farm.services.geometry_changes.timezone.localdate',
        return_value=date(NEXT_YEAR - 1, 1, 2),
    )
    def test_physical_use_preview_reports_task_only_source(self, _localdate):
        self.field.length_m, self.field.width_m = 20, 10
        self.field.save()
        Version.objects.filter(field=self.field).update(effective_from=self.observed)
        # An unstarted future plan on a bed does not make a task-only block look like a plan block.
        self.plan(self.start + timedelta(days=120), self.start + timedelta(days=150), '2')
        task = Task.objects.create(
            project=self.project, field=self.field, status='pending', title='Hoeing',
            due_date=self.start + timedelta(days=2),
        )
        Task.objects.filter(pk=task.pk).update(
            status='completed',
            updated_at=datetime.combine(task.due_date, time(hour=12), tzinfo=UTC),
        )

        blocked = self.preview(kind='field', id=self.field.pk, season=self.season.pk, width_m=12)
        self.assertEqual(blocked.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertEqual(
            blocked.data['physical_use'],
            {'source': 'tasks', 'plans': {'count': 0, 'results': []}},
        )

    @viewed_in_november
    def test_dated_geometry_reports_correction_available_only_for_recorded_active_version(self):
        self.plan(self.start, self.start + timedelta(days=30), '2')
        headers = {'HTTP_X_SEASON_ID': str(self.season.pk)}
        active_edit = self.client.patch(self.url, {'width_m': 1.5}, format='json', **headers)
        self.assertEqual(active_edit.status_code, 409, active_edit.data)
        self.assertTrue(active_edit.data['correction_available'])

        earlier = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 2, 1, 1),
            end_date=date(NEXT_YEAR - 2, 12, 31),
        )
        unknown_edit = self.client.patch(
            self.url, {'width_m': 1.5}, format='json',
            HTTP_X_SEASON_ID=str(earlier.pk),
        )
        self.assertEqual(unknown_edit.status_code, 409, unknown_edit.data)
        self.assertFalse(unknown_edit.data['correction_available'])

    @viewed_in_november
    @patch('farm.services.geometry_changes.timezone.localdate', return_value=NOVEMBER_END)
    def test_graphic_resize_switched_to_correction_supports_undo(self, _localdate):
        plan = self.plan(self.start + timedelta(days=10), self.start + timedelta(days=50), '2')
        record_project_checkpoint(self.project, capture_project_state(self.project))
        headers = {'HTTP_X_SEASON_ID': str(self.season.pk)}
        match = self.measurement_match(self.url, **headers)
        edit = self.client.patch(
            f'{self.url}?graphic_measurement=checked',
            {'width_m': 1.5, 'expected_geometry': match},
            format='json', **headers,
        )
        self.assertEqual(edit.status_code, 409, edit.data)
        self.assertTrue(edit.data['correction_available'])

        correction = self.preview(
            action='correction', season=None,
            version_id=edit.data['version_id'], revision=edit.data['revision'],
            width_m=1.5, graphic_resize=edit.data['graphic_resize'],
        )
        self.assertTrue(correction.data['can_confirm'], correction.data)
        receipt = self.confirm(correction)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertEqual(self.bed_at(self.observed).width_m, 1.5)
        plan.refresh_from_db()
        self.assertEqual(plan.area_usage_sqm, Decimal('2'))

        undo = self.client.post(
            f"/openfarmplanner/api/history/batch/{receipt.data['batch_id']}/revert/",
        )
        self.assertEqual(undo.status_code, 200, undo.data)
        self.assertEqual(self.bed_at(self.observed).width_m, 1.0)


class CorrectionAndUndoTest(GeometryChangeTestCase):
    def test_a_correction_needs_the_current_revision(self):
        version = Version.objects.get(bed=self.bed)
        stale = self.preview(action='correction', season=None, version_id=version.pk,
                             revision=version.revision + 1, width_m=1.2)
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(stale.data['code'], 'geometry_version_changed')
        confirmed = self.confirm(self.preview(
            action='correction', season=None, version_id=version.pk,
            revision=version.revision, width_m=1.2,
        ))
        self.assertEqual(confirmed.status_code, 200)
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.area_sqm, Decimal('12.0'))  # the mirrored version changed

    def test_a_parent_correction_moves_the_schematic_layout_along(self):
        other_site = Location.objects.create(project=self.project, name='Pachtacker')
        other_parcel = Field.objects.create(project=self.project, location=other_site, name='Süd')
        layout = BedLayout.objects.create(
            project=self.project, location=self.location, bed=self.bed, x=4, y=2,
        )
        placed = self.plan(date.today(), date.today() + timedelta(days=10), '1')
        placed.layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2}
        placed.save(update_fields=['layout'])
        version = Version.objects.get(bed=self.bed)
        preview = self.preview(
            action='correction', season=None, version_id=version.pk, parent_id=other_parcel.pk,
        )
        moved = self.confirm(preview)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.bed.refresh_from_db()
        layout.refresh_from_db()
        self.assertEqual(self.bed.field_id, other_parcel.pk)
        self.assertEqual((layout.location_id, layout.x, layout.y), (other_site.pk, 4, 2))
        placed.refresh_from_db()
        self.assertEqual(placed.bed_id, self.bed.pk)
        self.assertEqual(placed.layout['width_m'], 0.5)

    def test_undo_removes_an_unused_scheduled_change(self):
        self.confirm(self.preview(width_m=1.5))
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        url = f'/openfarmplanner/api/history/batch/{batch.pk}/revert/'
        self.assertEqual(self.client.post(url).status_code, 200)
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 1)
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 6, 1)).area_sqm, Decimal('10.0'))
        again = self.client.post(url)
        self.assertEqual(again.status_code, 409)
        self.assertEqual(again.data['code'], 'geometry_undo_done')

    def test_undo_is_blocked_when_a_plan_relies_on_the_new_size(self):
        self.confirm(self.preview(width_m=1.5))
        self.plan(date(NEXT_YEAR, 3, 1), date(NEXT_YEAR, 6, 1), '14')
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        response = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_undo_blocked')
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 2)

    def test_project_restore_removes_a_later_scheduled_version(self):
        record_project_checkpoint(self.project, capture_project_state(self.project))
        checkpoint = EntityRevision.objects.filter(project=self.project).latest('created_at')
        self.confirm(self.preview(width_m=1.5))
        restore_project_version(self.project, checkpoint, user_name='tester')
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 6, 1)).area_sqm, Decimal('10.00'))
        self.assertEqual(Version.objects.filter(bed=self.bed).count(), 1)

    def test_legacy_project_restore_keeps_a_later_scheduled_version(self):
        state = capture_project_state(self.project)
        state.pop('growing_area_geometry_version')
        record_project_checkpoint(self.project, state)
        checkpoint = EntityRevision.objects.filter(project=self.project).latest('created_at')
        self.confirm(self.preview(width_m=1.5))
        restore_project_version(self.project, checkpoint, user_name='tester')
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 6, 1)).area_sqm, Decimal('15.0'))


class DatedStructureContractTest(GeometryChangeTestCase):
    def setUp(self):
        super().setUp()
        self.confirm(self.preview(width_m=1.5))
        self.url = f'/openfarmplanner/api/beds/{self.bed.pk}/'

    def test_reads_follow_the_selected_season(self):
        today = self.client.get(self.url)
        self.assertEqual(today.data['area_sqm'], '10.0')
        self.assertEqual(today.data['geometry']['status'], 'active')
        later = self.client.get(self.url, HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(later.data['area_sqm'], '15.0')
        self.assertEqual(later.data['width_m'], 1.5)
        self.assertEqual(later.data['geometry']['effective_from'], date(NEXT_YEAR, 1, 1))
        listed = self.client.get('/openfarmplanner/api/beds/',
                                 HTTP_X_SEASON_ID=str(self.next_season.pk))
        row = next(item for item in listed.data['results'] if item['id'] == self.bed.pk)
        self.assertEqual(row['area_sqm'], '15.0')

    def test_saving_unchanged_dated_values_never_touches_the_mirror(self):
        later = self.client.get(self.url, HTTP_X_SEASON_ID=str(self.next_season.pk)).data
        response = self.client.put(self.url, {
            'name': 'Renamed', 'field': self.field.pk, 'length_m': later['length_m'],
            'width_m': later['width_m'], 'area_sqm': later['area_sqm'],
        }, format='json', HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(response.status_code, 200, response.data)
        self.bed.refresh_from_db()
        self.assertEqual((self.bed.name, self.bed.width_m), ('Renamed', 1))

    def test_a_used_area_needs_a_preview_for_new_measurements(self):
        self.plan(date.today(), date.today() + timedelta(days=30), '2')
        response = self.client.patch(self.url, {'width_m': 2}, format='json')
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data['code'], 'geometry_preview_required')
        self.assertEqual(response.data['proposed']['area_sqm'], 20.0)
        self.assertIsInstance(response.data['version_id'], int)

    def test_a_used_area_resize_moves_only_after_the_preview(self):
        # A resize in Graphic sends the new position with the measurements (#1636).
        self.plan(date.today(), date.today() + timedelta(days=30), '2')
        record_project_checkpoint(self.project, capture_project_state(self.project))
        body = {'width_m': 2, 'layout': {'x': 18, 'y': 36, 'runs_across_parcel': False},
                'expected_geometry': self.measurement_match(self.url, with_position=True)}
        refused = self.client.patch(self.url, body, format='json')
        self.assertEqual(refused.status_code, 409)
        self.assertTrue(refused.data['graphic_position_edit'])
        self.assertFalse(BedLayout.objects.filter(bed=self.bed).exists())
        preview = self.client.post(PREVIEW_URL, {
            'kind': 'bed', 'id': self.bed.pk, 'action': 'correction', 'width_m': 2,
            'version_id': refused.data['version_id'], 'revision': refused.data['revision'],
            'graphic_position_edit': refused.data['graphic_position_edit'],
            'graphic_resize': refused.data['graphic_resize'],
        }, format='json')
        self.assertEqual(preview.status_code, 200, preview.data)
        confirmed = self.confirm(preview)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        layout = BedLayout.objects.get(bed=self.bed)
        self.assertEqual((layout.x, self.bed_at(date.today()).width_m), (18, 2))

    def test_two_used_area_editors_cannot_confirm_over_one_another(self):
        self.plan(date.today(), date.today() + timedelta(days=30), '2')
        record_project_checkpoint(self.project, capture_project_state(self.project))
        expected = self.measurement_match(self.url, with_position=True)
        changes = self.client.patch(self.url, {
            'length_m': 10, 'width_m': 2, 'layout': {'x': 18, 'y': 36, 'runs_across_parcel': True},
            'expected_geometry': expected,
        }, format='json')
        options = {'action': 'correction', 'season': None, 'version_id': changes.data['version_id'],
                   'revision': changes.data['revision']}
        later = self.preview(**options, width_m=2, graphic_resize=changes.data['graphic_resize'])
        self.assertEqual(later.status_code, 200, later.data)
        first = self.confirm(self.preview(**options, length_m=11))
        self.assertEqual(first.status_code, 200, first.data)
        batches = BatchOperation.objects.filter(project=self.project).count()
        refused = self.confirm(later)
        self.assertEqual((refused.status_code, refused.data['code']), (409, 'geometry_edit_stale'))
        current = self.bed_at(date.today())
        self.assertEqual((current.length_m, current.width_m), (11, 1))
        self.assertFalse(BedLayout.objects.filter(bed=self.bed).exists())
        self.assertEqual(BatchOperation.objects.filter(project=self.project).count(), batches)

    def test_an_unused_area_needs_a_preview_to_correct_a_scheduled_change(self):
        response = self.client.patch(self.url, {'width_m': 1.8}, format='json',
                                     HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual((response.status_code, response.data['code']),
                         (409, 'geometry_preview_required'))
        self.assertTrue(response.data['physical_change_available'])
        updated = self.confirm(self.preview(
            action='correction', season=None, version_id=response.data['version_id'],
            revision=response.data['revision'], width_m=1.8,
        ))
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 6, 1)).area_sqm, Decimal('18.0'))
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.width_m, 1)

    def test_capacity_checks_each_date_slice_against_its_own_size(self):
        self.plan(date(NEXT_YEAR - 1, 12, 1), date(NEXT_YEAR, 3, 1), '9')
        before = calculate_bed_capacity(self.bed, start=date(NEXT_YEAR - 1, 12, 1),
                                        end=date(NEXT_YEAR - 1, 12, 20))
        self.assertEqual(before.free_area_sqm, Decimal('1.0'))
        after = calculate_bed_capacity(self.bed, start=date(NEXT_YEAR, 4, 1),
                                       end=date(NEXT_YEAR, 5, 1))
        self.assertEqual(after.bed_area_sqm, Decimal('15.0'))
        crossing = calculate_bed_capacity(self.bed, start=date(NEXT_YEAR - 1, 12, 25),
                                          end=date(NEXT_YEAR, 1, 10))
        self.assertEqual(crossing.bed_area_sqm, Decimal('10.0'))

    def test_a_later_smaller_size_limits_new_stem_positions(self):
        parcel = Field.objects.create(project=self.project, location=self.location, name='Orchard',
                                      length_m=10, width_m=10)
        Version.objects.create(
            project=self.project, field=parcel, parent_location=self.location,
            effective_from=date(NEXT_YEAR, 1, 1), origin=Version.ORIGIN_PHYSICAL_CHANGE,
            length_m=10, width_m=5, confirmed_area_sqm=Decimal('50.0'),
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        from farm.planning.individual_planting import positions_fit_parent

        self.assertTrue(positions_fit_parent(parcel, [{'id': 'a', 'x_m': 4, 'y_m': 4}]))
        self.assertFalse(positions_fit_parent(parcel, [{'id': 'a', 'x_m': 7, 'y_m': 4}]))


class MirrorRefreshTest(GeometryChangeTestCase):
    def test_a_change_that_came_into_effect_updates_the_present_row(self):
        earlier = date.today() - timedelta(days=30)
        Version.objects.filter(bed=self.bed).update(effective_from=earlier)
        Version.objects.create(
            project=self.project, bed=self.bed, parent_field=self.field,
            effective_from=date.today(), origin=Version.ORIGIN_PHYSICAL_CHANGE,
            length_m=10, width_m=2, confirmed_area_sqm=Decimal('20.0'),
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        response = self.client.post('/openfarmplanner/api/locations/', {'name': 'Trigger'},
                                    format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.bed.refresh_from_db()
        self.assertEqual((self.bed.width_m, self.bed.area_sqm), (2, Decimal('20.0')))
        revision = EntityRevision.objects.filter(entity_type='bed', object_id=self.bed.pk).latest(
            'created_at',
        )
        self.assertTrue(revision.snapshot['_project_version_internal'])


class ChildAreaTest(GeometryChangeTestCase):
    def test_used_children_block_and_unused_children_warn(self):
        self.bed.length_m, self.bed.width_m = 8, 1
        self.bed.save()
        second = Bed.objects.create(
            project=self.project, field=self.field, name='Second', length_m=8, width_m=1,
        )
        self.field.length_m, self.field.width_m = 10, 5
        self.field.save()
        version = Version.objects.get(field=self.field)
        body = {'kind': 'field', 'id': self.field.pk, 'action': 'correction',
                'version_id': version.pk, 'length_m': 10, 'width_m': 1}
        unused = self.client.post(PREVIEW_URL, body, format='json')
        self.assertTrue(unused.data['can_confirm'])
        self.assertEqual(unused.data['warnings'][0]['code'], 'geometry_children_exceed_area')
        for bed in (self.bed, second):
            self.plan(date.today(), date.today() + timedelta(days=20), '5', bed)
        used = self.client.post(PREVIEW_URL, body, format='json')
        self.assertFalse(used.data['can_confirm'])
        self.assertEqual(used.data['conflicts'][0]['code'], 'geometry_children_exceed_area')


class ContainmentTest(GeometryChangeTestCase):
    """A checked change keeps a bed within its parcel and a parcel within its location (#2593)."""

    def setUp(self):
        super().setUp()
        self.field.length_m, self.field.width_m = 10, 5
        self.field.save()

    def correction(self, kind, area, **values):
        version = Version.objects.get(**{kind: area})
        body = {'kind': kind, 'id': area.pk, 'action': 'correction', 'version_id': version.pk,
                **values}
        return self.client.post(PREVIEW_URL, body, format='json')

    def codes(self, preview):
        return [conflict['code'] for conflict in preview.data['conflicts']]

    def test_a_bed_cannot_grow_beyond_its_parcel(self):
        too_large = self.correction('bed', self.bed, length_m=20, width_m=5)
        fits = self.correction('bed', self.bed, length_m=10, width_m=5)

        self.assertEqual(self.codes(too_large), ['bed_larger_than_parcel'])
        self.assertEqual(too_large.data['conflicts'][0]['limit'], 50.0)
        self.assertFalse(too_large.data['can_confirm'])
        self.assertTrue(fits.data['can_confirm'], fits.data)

    def test_a_parcel_cannot_shrink_below_one_of_its_beds(self):
        shrunk = self.correction('field', self.field, length_m=10, width_m=0.9)
        fits = self.correction('field', self.field, length_m=5, width_m=5)

        self.assertEqual(self.codes(shrunk), ['bed_larger_than_parcel'])
        self.assertTrue(fits.data['can_confirm'], fits.data)

    def test_a_dated_change_compares_against_the_parent_in_effect_on_its_date(self):
        grown = self.preview(length_m=10, width_m=10)
        self.assertEqual(self.codes(grown), ['bed_larger_than_parcel'])

        Version.objects.create(
            project=self.project, field=self.field, parent_location=self.location,
            effective_from=self.next_season.start_date, origin=Version.ORIGIN_PHYSICAL_CHANGE,
            length_m=10, width_m=10, confirmed_area_sqm=Decimal('100.0'),
            measurement_basis=Version.BASIS_DIMENSIONS,
        )
        fits = self.preview(length_m=10, width_m=10)

        self.assertTrue(fits.data['can_confirm'], fits.data)

    def test_a_parcel_cannot_outgrow_its_location_and_a_location_not_shrink_below_it(self):
        self.location.length_m, self.location.width_m = 10, 5
        self.location.save()

        parcel = self.correction('field', self.field, length_m=11, width_m=5)
        site = self.correction('location', self.location, length_m=5, width_m=5)

        self.assertEqual(self.codes(parcel), ['parcel_larger_than_location'])
        self.assertEqual(self.codes(site), ['parcel_larger_than_location'])


class RetirementTest(GeometryChangeTestCase):
    def retire(self, kind='bed', area_id=None, season=None):
        return self.client.post(PREVIEW_URL, {
            'kind': kind, 'id': area_id or self.bed.pk, 'action': 'retirement',
            'season': (season or self.next_season).pk,
        }, format='json')

    def test_a_retired_bed_takes_no_new_plans_but_keeps_its_history(self):
        earlier = self.plan(date(NEXT_YEAR - 1, 3, 1), date(NEXT_YEAR - 1, 6, 1), '5')
        preview = self.retire()
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 1, 1)).status, 'retired')
        self.assertEqual(self.bed_at(date(NEXT_YEAR - 1, 12, 31)).status, 'active')
        earlier.refresh_from_db()
        self.assertEqual(earlier.bed_id, self.bed.pk)
        created = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop_.pk, 'bed': self.bed.pk, 'season': self.next_season.pk,
            'planting_date': f'{NEXT_YEAR}-04-01',
        }, format='json')
        self.assertEqual(created.status_code, 400, created.data)
        self.assertIn('bed', created.data)
        edit = self.client.patch(f'/openfarmplanner/api/beds/{self.bed.pk}/', {'width_m': 2},
                                 format='json', HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(edit.status_code, 409)
        self.assertEqual(edit.data['code'], 'geometry_area_retired')

    @patch('farm.services.geometry_changes.timezone.localdate', return_value=DECEMBER_MID)
    def test_plans_continuing_into_the_season_block_retirement(self, _localdate):
        self.plan(date(NEXT_YEAR - 1, 12, 1), date(NEXT_YEAR, 2, 1), '5')
        preview = self.retire()
        self.assertFalse(preview.data['can_confirm'])
        self.assertEqual(preview.data['conflicts'][0]['code'], 'geometry_retirement_uncertain_use')

    def test_a_parcel_retires_with_its_beds_and_undo_brings_all_back(self):
        preview = self.retire('field', self.field.pk)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 2, 1)).status, 'retired')
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        self.assertEqual(len(batch.context['version_ids']), 2)
        undo = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual(undo.status_code, 200, undo.data)
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 2, 1)).status, 'active')

    def test_an_existing_plan_extended_into_the_retired_season_blocks_undo(self):
        plan = self.plan(date(NEXT_YEAR - 1, 3, 1), date(NEXT_YEAR - 1, 6, 1), '5')
        self.assertEqual(self.confirm(self.retire()).status_code, 200)
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE)
        PlantingPlan.objects.filter(pk=plan.pk).update(harvest_end_date=date(NEXT_YEAR, 2, 1))

        undo = self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')
        self.assertEqual((undo.status_code, undo.data['code']), (409, 'geometry_undo_changed'))
        self.assertEqual(self.bed_at(date(NEXT_YEAR, 1, 1)).status, 'retired')
        batch.refresh_from_db()
        self.assertIsNone(batch.reverted_at)

    def test_a_later_scheduled_version_blocks_retirement(self):
        self.confirm(self.preview(width_m=1.5))
        # The first record is observed on the test day; in December the earlier season would start
        # on that day and the retirement would precede the record instead of a later version.
        Version.objects.filter(bed=self.bed, origin=Version.ORIGIN_LEGACY_OBSERVATION).update(
            effective_from=date(NEXT_YEAR - 2, 1, 1),
        )
        earlier = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 12, 1),
            end_date=date(NEXT_YEAR - 1, 12, 31),
        )
        preview = self.retire(season=earlier)
        self.assertEqual(preview.data['conflicts'][0]['code'], 'geometry_retirement_later_versions')


class RetirementChronologyTest(RetirementTest):
    """Retirement-specific conflicts instead of measurement corrections (#1774)."""

    def setUp(self):
        super().setUp()
        self.plan(date(NEXT_YEAR - 2, 3, 1), date(NEXT_YEAR - 2, 6, 1), '5')

    def season(self, start: date, end: date) -> Season:
        return Season.objects.create(project=self.project, start_date=start, end_date=end)

    def codes(self, preview):
        return [item['code'] for item in preview.data['conflicts']]

    def test_a_season_before_the_first_legacy_observation_explains_the_record(self):
        earlier = self.season(date(NEXT_YEAR - 2, 10, 1), date(NEXT_YEAR - 1, 9, 30))
        Version.objects.filter(bed=self.bed).update(effective_from=date(NEXT_YEAR, 1, 1))
        preview = self.retire(season=earlier)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(self.codes(preview), ['geometry_retirement_before_record'])
        self.assertEqual(preview.data['conflicts'][0]['effective_from'], date(NEXT_YEAR, 1, 1))
        # A first observation on the proposed start date can be retained as evidence.
        self.assertEqual(preview.data['suggested_season']['id'], self.next_season.pk)

    def test_removal_preserves_setup_evidence_set_on_the_same_boundary(self):
        created = self.client.post('/openfarmplanner/api/beds/', {
            'name': 'New bed', 'field': self.field.pk, 'length_m': 5, 'width_m': 1,
        }, format='json', HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(created.status_code, 201, created.data)
        bed_id = created.data['id']
        setup = Version.objects.get(bed_id=bed_id)
        start = self.next_season.start_date

        def status_at(day):
            return resolve_geometry(self.project, day, beds=[bed_id]).get('bed', bed_id).status

        preview = self.retire(area_id=bed_id)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        confirmed = self.confirm(preview)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        setup.refresh_from_db()
        self.assertTrue(setup.superseded)
        self.assertEqual((setup.effective_from, setup.origin), (start, Version.ORIGIN_NEW_AREA))
        self.assertEqual(status_at(start - timedelta(days=1)), 'not_yet_available')
        self.assertEqual(status_at(start), 'retired')
        undo_url = f"/openfarmplanner/api/history/batch/{confirmed.data['batch_id']}/revert/"
        undo = self.client.post(undo_url)
        self.assertEqual(undo.status_code, 200, undo.data)
        setup.refresh_from_db()
        self.assertFalse(setup.superseded)
        self.assertEqual(status_at(start), 'active')

    def after(self, year: int) -> Season:
        return self.season(date(year, 10, 1), date(year + 1, 9, 30))

    def test_a_version_starting_on_the_season_boundary_is_a_retirement_conflict(self):
        self.confirm(self.preview(width_m=1.5))
        preview = self.retire()
        self.assertEqual(self.codes(preview), ['geometry_retirement_later_versions'])
        self.assertEqual(preview.data['conflicts'][0]['effective_from'], date(NEXT_YEAR, 1, 1))
        self.assertIsNone(preview.data['suggested_season'])
        later = self.after(NEXT_YEAR)
        self.assertEqual(self.retire().data['suggested_season']['id'], later.pk)

    def test_a_genuinely_new_area_explains_when_it_was_set_up(self):
        created = self.client.post('/openfarmplanner/api/beds/', {
            'name': 'Neu', 'field': self.field.pk, 'length_m': 5, 'width_m': 1,
        }, format='json', HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual(created.status_code, 201, created.data)
        bed = Bed.objects.get(pk=created.data['id'])
        self.plan(date(NEXT_YEAR, 3, 1), date(NEXT_YEAR, 5, 1), '1', bed=bed)
        earlier = self.season(date(NEXT_YEAR - 1, 1, 1), date(NEXT_YEAR - 1, 12, 31))
        preview = self.retire(area_id=bed.pk, season=earlier)
        self.assertEqual(
            sorted(self.codes(preview)),
            ['geometry_retirement_before_creation', 'geometry_retirement_plans'],
        )

    def test_an_already_retired_area_offers_no_other_season(self):
        self.confirm(self.retire())
        self.after(NEXT_YEAR)
        preview = self.retire()
        self.assertEqual(self.codes(preview), ['geometry_area_retired'])
        self.assertIsNone(preview.data['suggested_season'])
        self.assertIsNone(preview.data['token'])

    def test_a_valid_retirement_is_unchanged(self):
        preview = self.retire()
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertIsNone(preview.data['suggested_season'])

    def test_physical_changes_keep_their_measurement_conflicts(self):
        self.confirm(self.preview(width_m=1.5))
        start = self.next_season.start_date
        plan = self.plan(start, start + timedelta(days=30), '2')
        PlantingPlan.objects.filter(pk=plan.pk).update(actual_sowing_date=start)
        again = self.preview(width_m=2)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data['conflicts'], [{'code': 'geometry_physical_use'}])
        self.assertIsNone(again.data['token'])


class DeletionProtectionTest(GeometryChangeTestCase):
    def test_used_areas_answer_with_the_retirement_context(self):
        Location.objects.create(project=self.project, name='Other location')
        self.plan(date.today(), date.today() + timedelta(days=20), '1')
        for kind, area in (('bed', self.bed), ('field', self.field), ('location', self.location)):
            with self.subTest(kind=kind):
                response = self.client.delete(
                    f'/openfarmplanner/api/{kind}s/{area.pk}/',
                    HTTP_X_SEASON_ID=str(self.next_season.pk),
                )
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.data['code'], 'area_in_use')
                self.assertEqual(response.data['season'], self.next_season.pk)
        self.assertTrue(Bed.objects.filter(pk=self.bed.pk).exists())

    def test_an_unused_bed_is_still_deleted(self):
        spare = Bed.objects.create(project=self.project, field=self.field, name='Spare')
        response = self.client.delete(f'/openfarmplanner/api/beds/{spare.pk}/')
        self.assertEqual(response.status_code, 204)

    def test_the_model_never_deletes_plans_with_their_area(self):
        from django.db.models import RestrictedError

        self.plan(date.today(), date.today() + timedelta(days=20), '1')
        with self.assertRaises(RestrictedError):
            Bed.objects.filter(pk=self.bed.pk).delete()
        self.project.delete()
        self.assertFalse(PlantingPlan.objects.filter(project_id=self.project.pk).exists())


class SeasonCopyAvailabilityTest(GeometryChangeTestCase):
    def test_a_copy_onto_a_retired_bed_keeps_no_bed(self):
        from farm.services.seasons import build_planting_plan_copies

        source = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 1, 1),
            end_date=date(NEXT_YEAR - 1, 12, 31),
        )
        plan = self.plan(date(NEXT_YEAR - 1, 4, 1), date(NEXT_YEAR - 1, 7, 1), '5')
        PlantingPlan.objects.filter(pk=plan.pk).update(season=source)
        self.confirm(self.client.post(PREVIEW_URL, {
            'kind': 'bed', 'id': self.bed.pk, 'action': 'retirement',
            'season': self.next_season.pk,
        }, format='json'))
        pairs, _skipped, _continuing, _unconfigured = build_planting_plan_copies(
            source_season=source, target_season=self.next_season,
        )
        self.assertEqual(len(pairs), 1)
        self.assertIsNone(pairs[0][1].bed)
