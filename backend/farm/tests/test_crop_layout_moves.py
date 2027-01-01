"""The checked Graphic layout move, occupancy, and inverse contract."""

from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    CropLoss,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    ProjectMembership,
    Season,
    Task,
)
from farm.planning.crop_layout_moves import move_crop_layouts

from .api_base import ProjectApiTestCase


class CropLayoutFixture(ProjectApiTestCase):
    url = '/openfarmplanner/api/planting-plans/layout-move/'

    def setUp(self):
        super().setUp()
        self.today = timezone.localdate()
        self.season = Season.objects.create(
            project=self.project, start_date=self.today, end_date=self.today + timedelta(days=180),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        self.bed.width_m, self.bed.length_m = 4, 8
        self.bed.save()
        self.area = self.plan(x=0, y=0)
        self.rows = self.plan(x=0, y=0.5, kind='rows')
        self.members = [self.area, self.rows]

    def plan(self, *, x, y, kind='area', bed=None, after=0):
        layout = {'kind': kind, 'x_m': x, 'y_m': y, 'width_m': 0.5, 'length_m': 0.5}
        shape = {}
        if kind == 'rows':
            layout.update(direction='across_width', margin_m=0.05)
            shape.update(row_count=3, row_length_m='0.400', row_spacing_m='0.15')
        return PlantingPlan.objects.create(
            crop=self.crop, project=self.project, bed=bed or self.bed, season=self.season,
            planting_date=self.today + timedelta(days=after), area_usage_sqm='0.25',
            layout=layout, notes='Keep the plan unchanged', **shape,
        )

    def move(self, dx=0, dy=0.5, **changes):
        members = [
            {'id': plan.pk, 'updated_at': plan.updated_at.isoformat()} for plan in self.members
        ]
        return self.client.post(self.url, {
            'bed': self.bed.pk, 'members': members, 'dx_m': dx, 'dy_m': dy, **changes,
        }, format='json')

    def revert(self, batch_id):
        return self.client.post(f'/openfarmplanner/api/history/batch/{batch_id}/revert/')

    def snapshots(self):
        return list(PlantingPlan.objects.filter(
            pk__in=[plan.pk for plan in self.members],
        ).order_by('pk').values())



class CropLayoutMovesTest(CropLayoutFixture):
    def test_a_move_in_feet_keeps_the_exact_offset(self):
        self.members = [self.area]
        saved = self.move(dx='0.6096', dy='0.003048')
        self.assertEqual(saved.status_code, 200, saved.data)
        layout = saved.json()['members'][0]['layout']
        self.assertEqual((layout['x_m'], layout['y_m']), (0.6096, 0.003048))

    def test_group_can_enter_each_others_old_footprint_and_undo_exactly(self):
        before = self.snapshots()
        saved = self.move()
        self.assertEqual(saved.status_code, 200, saved.data)
        receipt = saved.json()
        self.assertEqual(
            [item['layout']['y_m'] for item in receipt['members']], [0.5, 1],
        )
        batch = BatchOperation.objects.get(pk=receipt['batch_id'])
        self.assertEqual(batch.operation_type, BatchOperation.TYPE_CROP_LAYOUT_CHANGE)
        self.assertEqual(batch.initiated_by_id, self.user.pk)
        self.assertTrue(batch.completed_at)
        self.assertEqual(
            set(batch.revisions.values_list('object_id', flat=True)), {self.area.pk, self.rows.pk},
        )
        self.assertEqual(
            set(batch.revisions.values_list('actor_account_id', flat=True)), {self.user.pk},
        )
        after = self.snapshots()
        fields = set(before[0]) - {'layout', 'updated_at', 'updated_by_id'}
        for index, (old, new) in enumerate(zip(before, after, strict=True)):
            self.assertEqual({field: old[field] for field in fields},
                             {field: new[field] for field in fields})
            self.assertEqual(new['layout'], {**old['layout'], 'y_m': 0.5 + index * 0.5})

        undone = self.revert(batch.pk)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(
            [row['layout'] for row in self.snapshots()], [row['layout'] for row in before],
        )
        self.assertEqual(self.revert(batch.pk).data['code'], 'crop_layout_undo_done')
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(
            [row['layout'] for row in self.snapshots()], [row['layout'] for row in after],
        )

    def test_checked_layout_conflicts_name_only_the_matching_plan_revision(self):
        self.user.first_name = 'Placement editor'
        self.user.save(update_fields=['first_name'])
        area_version = self.area.updated_at.isoformat()
        saved = self.move(dx=1, dy=0, members=[{'id': self.area.pk, 'updated_at': area_version}])
        self.assertEqual(saved.status_code, 200, saved.data)
        initial = self.snapshots()
        stale = self.move()
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(stale.data['conflict']['subject'], 'crop_layout')
        self.assertEqual(stale.data['conflict']['actor'], 'self')
        endpoint = f'/openfarmplanner/api/planting-plans/{self.area.pk}/layout-placement/'
        draft = self.client.post(endpoint, {
            'expected_updated_at': area_version, 'layout': self.area.layout,
        }, format='json')
        self.assertEqual(draft.status_code, 409, draft.data)
        self.assertEqual(draft.data['code'], 'layout_preview_stale')
        self.assertEqual(draft.data['conflict'], stale.data['conflict'])
        self.assertEqual(self.snapshots(), initial)

    def test_stale_invalid_cross_bed_and_occupied_destinations_leave_every_row_untouched(self):
        other_bed = Bed.objects.create(
            project=self.project, field=self.field, name='Other bed', width_m=4, length_m=8,
        )
        other = self.plan(x=0, y=0, bed=other_bed)
        self.plan(x=0, y=1.25)
        initial = self.snapshots()
        stale = self.rows.updated_at - timedelta(seconds=1)
        for response, code in (
            (self.move(dy=7.2), 'crop_layout_move_outside'),
            (self.move(dy=-0.1), 'crop_layout_move_outside'),
            (self.move(), 'crop_layout_move_overlap'),
            (self.move(members=[
                {'id': self.area.pk, 'updated_at': self.area.updated_at.isoformat()},
                {'id': self.rows.pk, 'updated_at': stale.isoformat()},
            ]), 'crop_layout_move_changed'),
            (self.move(members=[
                {'id': self.area.pk, 'updated_at': self.area.updated_at.isoformat()},
                {'id': other.pk, 'updated_at': other.updated_at.isoformat()},
            ]), 'crop_layout_move_changed'),
        ):
            self.assertEqual(response.status_code, 409, response.data)
            self.assertEqual(response.data['code'], code)
        self.assertEqual(self.snapshots(), initial)
        self.assertFalse(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        ).exists())

    def test_successive_checked_moves_revert_and_reapply_in_order(self):
        # The spatially overlapping succession does not occupy the bed at the same time.
        self.plan(x=0, y=1.5, after=45)
        first = self.move()
        self.assertEqual(first.status_code, 200, first.data)
        for plan in self.members:
            plan.refresh_from_db()
        second = self.move()
        self.assertEqual(second.status_code, 200, second.data)
        undo_second = self.revert(second.data['batch_id'])
        self.assertEqual(undo_second.status_code, 200, undo_second.data)
        undo_first = self.revert(first.data['batch_id'])
        self.assertEqual(undo_first.status_code, 200, undo_first.data)
        redo_first = self.revert(undo_first.data['batch_id'])
        self.assertEqual(redo_first.status_code, 200, redo_first.data)
        redo_second = self.revert(undo_second.data['batch_id'])
        self.assertEqual(redo_second.status_code, 200, redo_second.data)
        self.assertEqual([row['layout']['y_m'] for row in self.snapshots()], [1, 1.5])

    def test_undo_rejects_later_layout_occupancy_and_member_revision(self):
        moved = self.move()
        self.assertEqual(moved.status_code, 200, moved.data)
        confirmed = self.snapshots()
        blocker = self.plan(x=0, y=0)
        self.assertEqual(
            self.revert(moved.data['batch_id']).data['code'], 'crop_layout_undo_changed',
        )
        self.assertEqual(self.snapshots(), confirmed)
        blocker.delete()
        self.rows.notes = 'Changed after the move'
        self.rows.save(update_fields=['notes', 'updated_at'])
        self.assertEqual(
            self.revert(moved.data['batch_id']).data['code'], 'crop_layout_undo_changed',
        )
        self.assertEqual(
            [row['layout'] for row in self.snapshots()], [row['layout'] for row in confirmed],
        )

    def test_query_count_does_not_grow_with_selection(self):
        def translate():
            members = [{'id': plan.pk, 'updated_at': plan.updated_at} for plan in self.members]
            return move_crop_layouts(self.project, self.season.pk, {
                'bed': self.bed.pk, 'members': members, 'dx_m': Decimal(0), 'dy_m': Decimal('0.25'),
            }, user=self.user, actor_label='Test user')

        with CaptureQueriesContext(connection) as baseline:
            _, self.members = translate()
        self.members.extend(self.plan(x=index * 0.5, y=4) for index in range(1, 7))
        with self.assertNumQueries(len(baseline)):
            _, saved = translate()
        self.assertEqual(len(saved), 8)

    def test_project_membership_required(self):
        ProjectMembership.objects.filter(user=self.user, project=self.project).delete()
        blocked = self.move()
        self.assertEqual(blocked.status_code, 403, blocked.data)

    def test_member_can_revert_their_own_move(self):
        ProjectMembership.objects.filter(user=self.user, project=self.project).update(
            role=ProjectMembership.ROLE_MEMBER,
        )
        moved = self.move()
        self.assertEqual(moved.status_code, 200, moved.data)
        undone = self.revert(moved.data['batch_id'])
        self.assertEqual(undone.status_code, 200, undone.data)

    def test_move_and_inverses_use_the_selected_seasons_bed_dimensions(self):
        self.season.start_date += timedelta(days=210)
        self.season.end_date += timedelta(days=210)
        self.season.save(update_fields=['start_date', 'end_date'])
        for plan in self.members:
            plan.planting_date = self.season.start_date
            plan.save()
        version = GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=self.bed, parent_field=self.field,
            effective_from=self.season.start_date, length_m=8, width_m=6,
            confirmed_area_sqm=Decimal(48),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
        )
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.width_m, 4)
        moved = self.move(dx=4.25, dy=0)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual([row['layout']['x_m'] for row in self.snapshots()], [4.25, 4.25])
        undone = self.revert(moved.data['batch_id'])
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual([row['layout']['x_m'] for row in self.snapshots()], [0, 0])
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        undone = self.revert(redone.data['batch_id'])
        self.assertEqual(undone.status_code, 200, undone.data)
        version.width_m = 4
        version.confirmed_area_sqm = Decimal(32)
        version.save(update_fields=['width_m', 'confirmed_area_sqm'])
        rejected = self.revert(undone.data['batch_id'])
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual(rejected.data['code'], 'crop_layout_undo_changed')
        self.assertEqual([row['layout']['x_m'] for row in self.snapshots()], [0, 0])


class MultiPartLayoutMoveTest(CropLayoutFixture):
    """A plan drawn as several layouts (#2299) moves as a whole and stays in its bed."""

    def setUp(self):
        super().setUp()
        self.location.width_m = self.location.length_m = 30
        self.location.save()
        self.field.width_m = self.field.length_m = 20
        self.field.save()
        self.target = Bed.objects.create(
            project=self.project, field=self.field, name='Destination', width_m=4, length_m=8,
        )
        self.rows.layout = {
            'kind': 'rows', 'procedural': True, 'direction': 'along_length', 'x_m': 1, 'y_m': 2,
            'width_m': 1.25, 'length_m': 1, 'plant_limit': 9, 'parts': [
                {'kind': 'rows', 'direction': 'along_length', 'angle_deg': 0, 'x_m': 1, 'y_m': 2,
                 'width_m': 0.25, 'length_m': 1},
                {'kind': 'rows', 'direction': 'along_length', 'x_m': 1.75, 'y_m': 2,
                 'width_m': 0.5, 'length_m': 0.5},
            ],
        }
        self.rows.save()
        self.members = [self.rows]

    def test_a_move_translates_every_part_and_undoes_exactly(self):
        original = self.rows.layout
        moved = self.move(dx=0.5, dy=1)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.rows.refresh_from_db()
        self.assertEqual((self.rows.layout['x_m'], self.rows.layout['y_m']), (1.5, 3))
        self.assertEqual([(part['x_m'], part['y_m']) for part in self.rows.layout['parts']],
                         [(1.5, 3), (2.25, 3)])
        self.assertEqual(self.revert(moved.data['batch_id']).status_code, 200)
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.layout, original)

    def test_a_transfer_to_another_bed_is_blocked_with_an_explanation(self):
        scene = {'location': self.location.pk, 'origin_x': 0, 'origin_y': 0, 'footprints': [
            {'kind': 'field', 'id': self.field.pk, 'x': 0, 'y': 0, 'width': 20, 'height': 20},
            {'kind': 'bed', 'id': self.bed.pk, 'x': 0, 'y': 0, 'width': 4, 'height': 8},
            {'kind': 'bed', 'id': self.target.pk, 'x': 5, 'y': 0, 'width': 4, 'height': 8},
        ]}
        initial = self.snapshots()
        response = self.move(dx=5, dy=0, destination_bed=self.target.pk, graphic_scene=scene)
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'crop_layout_move_multi_part')
        self.assertEqual(self.snapshots(), initial)


class WholeLayoutTransferTest(CropLayoutFixture):
    def setUp(self):
        super().setUp()
        self.location.width_m = self.location.length_m = 30
        self.location.save()
        self.field.width_m = self.field.length_m = 20
        self.field.save()
        self.target = Bed.objects.create(
            project=self.project, field=self.field, name='Destination', width_m=4, length_m=8,
        )
        self.members = [self.rows]
        self.scene = {'location': self.location.pk, 'origin_x': 0, 'origin_y': 0, 'footprints': [
            {'kind': 'field', 'id': self.field.pk, 'x': 0, 'y': 0, 'width': 20, 'height': 20},
            {'kind': 'bed', 'id': self.bed.pk, 'x': 0, 'y': 0, 'width': 4, 'height': 8},
            {'kind': 'bed', 'id': self.target.pk, 'x': 5, 'y': 0, 'width': 4, 'height': 8},
        ]}

    def transfer(self, dx=5, **changes):
        return self.move(
            dx=dx, dy=0, destination_bed=self.target.pk, graphic_scene=self.scene, **changes,
        )

    def test_a_transfer_in_feet_keeps_the_exact_offset(self):
        for dx, expected in (('5.3048', 0.3048), ('5.01', 0.01)):
            with self.subTest(dx=dx):
                moved = self.transfer(dx=dx)
                self.assertEqual(moved.status_code, 200, moved.data)
                self.assertEqual(moved.json()['members'][0]['layout']['x_m'], expected)
                self.revert(moved.json()['batch_id'])
                self.rows.refresh_from_db()

    def test_move_rotated_rows_and_reverse_the_original_plan_with_its_task(self):
        self.rows.layout.update(width_m=0.5, length_m=1)
        self.rows.save()
        BedLayout.objects.create(bed=self.target, project=self.project, location=self.location,
                                 x=85, y=0, runs_across_parcel=True)
        self.scene['footprints'][-1].update(width=8, height=4)
        task = Task.objects.create(
            project=self.project, season=self.season, planting_plan=self.rows, title='Field check',
        )
        original = self.rows.layout.copy()
        quantities = self.rows.area_usage_sqm, self.rows.row_count, self.rows.row_length_m
        moved = self.transfer()
        self.assertEqual(moved.status_code, 200, moved.data)
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.bed_id, self.target.pk)
        self.assertEqual(self.rows.layout, {**original, 'direction': 'along_length', 'width_m': 1,
                                           'length_m': 0.5, 'x_m': 0.5, 'y_m': 7.5})
        self.assertEqual(tuple(map(Decimal, quantities)),
                         (self.rows.area_usage_sqm, self.rows.row_count, self.rows.row_length_m))
        task.refresh_from_db()
        self.assertEqual(task.planting_plan_id, self.rows.pk)
        undo = self.revert(moved.data['batch_id'])
        self.assertEqual(undo.status_code, 200, undo.data)
        self.rows.refresh_from_db()
        self.assertEqual((self.rows.bed_id, self.rows.layout), (self.bed.pk, original))
        redo = self.revert(undo.data['batch_id'])
        self.assertEqual(redo.status_code, 200, redo.data)
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.bed_id, self.target.pk)

    def test_partial_occupied_ambiguous_and_over_capacity_drops_are_atomic(self):
        initial = self.snapshots()
        self.assertEqual(self.transfer(4.8).status_code, 409)
        self.scene['footprints'][-1]['x'] = 1
        self.assertEqual(self.transfer(1).status_code, 409)
        self.scene['footprints'][-1]['x'] = 5
        occupied = self.plan(x=0, y=0.5, bed=self.target)
        self.assertEqual(self.transfer().data['code'], 'crop_layout_move_overlap')
        occupied.layout = {}
        occupied.area_usage_sqm = 32
        occupied.save()
        self.assertEqual(self.transfer().data['code'], 'crop_layout_move_capacity')
        self.assertEqual(self.snapshots(), initial)
        occupied.planting_date = self.today + timedelta(days=120)
        occupied.save()
        response = self.transfer()
        self.assertEqual(response.status_code, 200, response.data)

    def test_season_scene_uses_the_dated_field_and_bed_parents(self):
        later_site = Location.objects.create(project=self.project, name='New site')
        later_field = Field.objects.create(
            project=self.project, location=later_site, name='New field',
        )
        self.season.start_date += timedelta(days=210)
        self.season.end_date += timedelta(days=210)
        self.season.save()
        self.rows.planting_date = self.season.start_date
        self.rows.save()
        for owner, current_parent, season_parent, size in [
            ({'field': self.field}, {'parent_location': later_site},
             {'parent_location': self.location}, (20, 20)),
            ({'bed': self.target}, {'parent_field': later_field},
             {'parent_field': self.field}, (4, 8)),
        ]:
            width, length = size
            timeline = [(self.today, current_parent), (self.season.start_date, season_parent)]
            for day, parent in timeline:
                GrowingAreaGeometryVersion.objects.update_or_create(
                    project=self.project, effective_from=day, **owner,
                    defaults={**parent, 'length_m': length, 'width_m': width,
                              'confirmed_area_sqm': Decimal(length * width),
                              'measurement_basis': GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
                              'origin': GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE},
                )
        Field.objects.filter(pk=self.field.pk).update(location=later_site)
        Bed.objects.filter(pk=self.target.pk).update(field=later_field)
        moved = self.transfer()
        self.assertEqual(moved.status_code, 200, moved.data)
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.bed_id, self.target.pk)
        self.assertEqual(self.revert(moved.data['batch_id']).status_code, 200)
        self.target.refresh_from_db()
        self.field.refresh_from_db()
        self.assertEqual((self.target.field_id, self.field.location_id),
                         (later_field.pk, later_site.pk))

    def test_plan_date_availability_is_checked_on_transfer_undo_and_redo(self):
        self.rows.planting_date = self.today + timedelta(days=30)
        self.rows.save()

        def retire(bed):
            return GrowingAreaGeometryVersion.objects.create(
                project=self.project, bed=bed, parent_field=self.field,
                effective_from=self.rows.planting_date,
                state=GrowingAreaGeometryVersion.STATE_RETIRED,
                origin=GrowingAreaGeometryVersion.ORIGIN_RETIREMENT,
            )

        retired = retire(self.target)
        self.assertEqual(self.transfer().data['code'], 'crop_layout_move_unavailable')
        retired.delete()
        moved = self.transfer()
        self.assertEqual(moved.status_code, 200, moved.data)
        retired = retire(self.bed)
        rejected = self.revert(moved.data['batch_id'])
        self.assertEqual(rejected.data['code'], 'crop_layout_undo_changed')
        retired.delete()
        undo = self.revert(moved.data['batch_id'])
        self.assertEqual(undo.status_code, 200, undo.data)
        retire(self.target)
        rejected = self.revert(undo.data['batch_id'])
        self.assertEqual(rejected.data['code'], 'crop_layout_undo_changed')
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.bed_id, self.bed.pk)

    def test_equal_width_area_reaches_bed_with_a_fractional_centimetre_origin(self):
        self.scene['footprints'][-1]['x'] = 5.003
        self.area.layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 4, 'length_m': 0.5}
        self.area.save()
        self.members = [self.area]
        self.assertEqual(self.transfer(4.99).status_code, 409)
        moved = self.transfer(5)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.area.refresh_from_db()
        self.assertEqual((self.area.bed_id, self.area.layout['x_m'], self.area.layout['width_m']),
                         (self.target.pk, 0, 4))

    def test_loss_record_survives_transfer_and_later_edit_blocks_undo(self):
        loss = CropLoss.objects.create(
            project=self.project, planting_plan=self.rows, date=self.today,
            loss_type='partial', cause='frost', note='Keep the observation',
        )
        moved = self.transfer()
        self.assertEqual(moved.status_code, 200, moved.data)
        loss.refresh_from_db()
        self.assertEqual((loss.planting_plan_id, loss.note), (self.rows.pk, 'Keep the observation'))
        loss.note = 'Updated after moving'
        loss.save()
        self.assertEqual(self.revert(moved.data['batch_id']).status_code, 409)
        self.rows.refresh_from_db()
        self.assertEqual(self.rows.bed_id, self.target.pk)

    def test_undo_rechecks_unpositioned_allocations_in_the_source_bed(self):
        self.rows.delete()
        self.area.layout = {}
        self.area.area_usage_sqm = Decimal('2.00')
        self.area.save()
        self.members = [self.area]
        moved = self.transfer(proposed_y_m=1)
        self.assertEqual(moved.status_code, 200, moved.data)
        commitment = self.plan(x=0, y=0)
        commitment.layout = {}
        commitment.area_usage_sqm = Decimal('31.00')
        commitment.save()
        self.assertEqual(self.revert(moved.data['batch_id']).status_code, 409)
        self.area.refresh_from_db()
        self.assertEqual((self.area.bed_id, self.area.layout['kind']), (self.target.pk, 'area'))

    def test_unpositioned_area_promotion_and_undo_preserve_estimate(self):
        self.area.layout = {}
        self.area.area_usage_sqm = Decimal('2.00')
        self.area.save()
        self.members = [self.area]
        moved = self.transfer(proposed_y_m=1)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.area.refresh_from_db()
        self.assertEqual(self.area.layout, {
            'kind': 'area', 'width_m': 4, 'length_m': 0.5, 'x_m': 0, 'y_m': 1,
        })
        undo = self.revert(moved.data['batch_id'])
        self.assertEqual(undo.status_code, 200, undo.data)
        self.area.refresh_from_db()
        self.assertEqual((self.area.bed_id, self.area.layout, self.area.area_usage_sqm),
                         (self.bed.pk, {}, Decimal('2.00')))
        redo = self.revert(undo.data['batch_id'])
        self.assertEqual(redo.status_code, 200, redo.data)
        self.area.refresh_from_db()
        self.assertEqual(self.area.bed_id, self.target.pk)


class GraphicGroupTest(CropLayoutFixture):
    """#2152: one checked step for layouts of several beds and individual plants."""

    group_url = '/openfarmplanner/api/planting-plans/graphic-group/'

    def setUp(self):
        super().setUp()
        self.field.width_m, self.field.length_m = 12, 20
        self.field.save()
        self.other_bed = Bed.objects.create(
            name='Second bed', field=self.field, project=self.project, width_m=4, length_m=8,
        )
        self.other = self.plan(x=1, y=1, bed=self.other_bed)
        self.trees = PlantingPlan.objects.create(
            crop=self.crop, project=self.project, parcel=self.field, season=self.season,
            planting_date=self.today, individual_positions=[
                {'id': str(uuid4()), 'x_m': 2, 'y_m': 4}, {'id': str(uuid4()), 'x_m': 2, 'y_m': 9},
            ],
        )

    @staticmethod
    def member(plan):
        return {'id': plan.pk, 'updated_at': plan.updated_at.isoformat()}

    def stems(self):
        self.trees.refresh_from_db()
        return [(stem['x_m'], stem['y_m']) for stem in self.trees.individual_positions]

    def layouts(self):
        return [PlantingPlan.objects.get(pk=plan.pk).layout for plan in (self.area, self.other)]

    def group(self, *operations):
        return self.client.post(self.group_url, {'operations': list(operations)}, format='json')

    def moves(self, other_dy=0.5):
        stem = self.trees.individual_positions[0]['id']
        return (
            {'type': 'layout_move', 'data': {
                'bed': self.bed.pk, 'members': [self.member(self.area)], 'dx_m': 1, 'dy_m': 0}},
            {'type': 'layout_move', 'data': {
                'bed': self.other_bed.pk, 'members': [self.member(self.other)],
                'dx_m': 0, 'dy_m': other_dy}},
            {'type': 'stem_translation', 'plan': self.trees.pk, 'data': {
                'placement_updated_at': self.trees.updated_at.isoformat(), 'stems': [stem],
                'dx_m': 1, 'dy_m': 0}},
        )

    def test_cross_bed_and_mixed_move_is_one_step_with_one_undo_and_redo(self):
        before = (self.layouts(), self.stems())
        moved = self.group(*self.moves())
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual([(layout['x_m'], layout['y_m']) for layout in self.layouts()],
                         [(1, 0), (1, 1.5)])
        self.assertEqual(self.stems(), [(3, 4), (2, 9)])
        self.assertEqual({plan['id'] for plan in moved.data['plans']},
                         {self.area.pk, self.other.pk, self.trees.pk})
        after = (self.layouts(), self.stems())
        receipt = BatchOperation.objects.get(pk=moved.data['batch_id'])
        undone = self.revert(receipt.context['_linked_batches'][0])
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual((self.layouts(), self.stems()), before)
        self.assertEqual(self.revert(moved.data['batch_id']).status_code, 409)
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual((self.layouts(), self.stems()), after)

    def test_incomplete_group_history_rejects_undo_without_restoring_a_subset(self):
        moved = self.group(*self.moves())
        self.assertEqual(moved.status_code, 200, moved.data)
        after = (self.layouts(), self.stems())
        receipt = BatchOperation.objects.get(pk=moved.data['batch_id'])
        member = BatchOperation.objects.get(pk=receipt.context['_linked_batches'][0])
        member.delete()

        rejected = self.revert(receipt.pk)

        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual((self.layouts(), self.stems()), after)

    def test_one_invalid_member_rejects_the_whole_group(self):
        before = (self.layouts(), self.stems())
        rejected = self.group(*self.moves(other_dy=8))
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual(rejected.data['code'], 'crop_layout_move_outside')
        self.assertEqual((self.layouts(), self.stems()), before)
        self.assertFalse(BatchOperation.objects.exists())
        removal = {'type': 'layout_removal', 'plan': self.other.pk,
                   'data': {'expected_updated_at': self.other.updated_at}}
        mixed = self.group(self.moves()[0], removal)
        self.assertEqual(mixed.status_code, 400, mixed.data)

    def test_removal_unplaces_layouts_and_removes_plants_as_one_reversible_step(self):
        stem = self.trees.individual_positions[0]['id']
        removed = self.group(
            {'type': 'layout_removal', 'plan': self.other.pk,
             'data': {'expected_updated_at': self.other.updated_at.isoformat()}},
            {'type': 'stem_removal', 'data': {
                'request_id': str(uuid4()), 'mode': 'plant', 'plans': [{
                    'plan': self.trees.pk, 'stems': [stem],
                    'placement_updated_at': self.trees.updated_at.isoformat()}]}},
        )
        self.assertEqual(removed.status_code, 200, removed.data)
        self.other.refresh_from_db()
        self.assertEqual((self.other.layout, str(self.other.area_usage_sqm)), ({}, '0.25'))
        self.assertEqual(self.stems(), [(2, 9)])
        stale = self.group({'type': 'layout_removal', 'plan': self.area.pk,
                            'data': {'expected_updated_at': self.other.updated_at.isoformat()}})
        self.assertEqual(stale.data['code'], 'layout_preview_stale')
        undone = self.revert(removed.data['batch_id'])
        self.assertEqual(undone.status_code, 200, undone.data)
        self.other.refresh_from_db()
        self.assertEqual(self.other.layout['x_m'], 1)
        self.assertEqual(self.stems(), [(2, 4), (2, 9)])
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.other.refresh_from_db()
        self.assertEqual(self.other.layout, {})
        self.assertEqual(self.stems(), [(2, 9)])
        self.assertEqual(self.revert(redone.data['batch_id']).status_code, 200)
        self.assertEqual(self.stems(), [(2, 4), (2, 9)])


class BedChangeWithPlacementTest(CropLayoutFixture):
    """A bed changed in the table or plan form takes a fitting, free layout along (#3505)."""

    def setUp(self):
        super().setUp()
        self.target = Bed.objects.create(
            project=self.project, field=self.field, name='Destination', width_m=4, length_m=8,
        )
        self.rows.layout = {**self.rows.layout, 'x_m': 1, 'y_m': 2}
        self.rows.save()
        self.members = [self.rows]
        self.plan_url = f'/openfarmplanner/api/planting-plans/{self.rows.pk}/'

    def change_bed(self, bed=None, **extra):
        return self.client.patch(
            self.plan_url, {'bed': (bed or self.target).pk, **extra}, format='json',
        )

    def check(self, **values):
        return self.client.post(
            f'{self.plan_url}bed-change-check/', {'bed': self.target.pk, **values}, format='json',
        )

    def test_a_fitting_free_layout_moves_along_and_one_undo_restores_both(self):
        before = self.snapshots()
        self.assertEqual(self.check().data, {'code': None})
        self.assertEqual(self.snapshots(), before)

        saved = self.change_bed()
        self.assertEqual(saved.status_code, 200, saved.data)
        after = self.snapshots()
        kept = ('id', 'layout', 'area_usage_sqm', 'row_count', 'row_length_m', 'row_plant_count')
        self.assertEqual([after[0][name] for name in kept], [before[0][name] for name in kept])
        self.assertEqual(after[0]['bed_id'], self.target.pk)

        batch = BatchOperation.objects.get(
            operation_type=BatchOperation.TYPE_CROP_LAYOUT_CHANGE,
        )
        self.assertEqual(batch.revisions.count(), 1)
        undone = self.revert(batch.pk)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.snapshots()[0]['bed_id'], self.bed.pk)
        self.assertEqual(self.snapshots()[0]['layout'], before[0]['layout'])
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.snapshots()[0]['bed_id'], self.target.pk)

    def assert_refused(self, code):
        before = self.snapshots()
        self.assertEqual(self.check().data, {'code': code})
        refused = self.change_bed()
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual(refused.data['code'], code)
        self.assertEqual(self.snapshots(), before)
        self.assertFalse(BatchOperation.objects.exists())

    def assert_removed_and_restorable(self):
        before = self.snapshots()[0]
        saved = self.change_bed(allow_placement_removal=True)
        self.assertEqual(saved.status_code, 200, saved.data)
        after = self.snapshots()[0]
        self.assertEqual((after['bed_id'], after['layout']), (self.target.pk, {}))
        for name in ('id', 'area_usage_sqm', 'row_count', 'row_length_m', 'row_spacing_m'):
            self.assertEqual(after[name], before[name], name)
        batch = BatchOperation.objects.get()
        undone = self.revert(batch.pk)
        self.assertEqual(undone.status_code, 200, undone.data)
        restored = self.snapshots()[0]
        for name in ('bed_id', 'layout', 'row_plant_count'):
            self.assertEqual(restored[name], before[name], name)
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.snapshots()[0]['layout'], {})

    def test_a_too_small_bed_needs_the_confirmation(self):
        self.target.length_m = 2
        self.target.save()
        self.assert_refused('layout_move_bed_too_small')
        self.assert_removed_and_restorable()

    def test_an_unmeasured_bed_needs_the_confirmation(self):
        self.target.width_m = None
        self.target.save()
        self.assert_refused('layout_move_bed_unmeasured')
        self.assert_removed_and_restorable()

    def test_an_occupied_position_needs_the_confirmation(self):
        self.plan(x=1, y=2, bed=self.target)
        self.assert_refused('layout_move_position_occupied')
        self.assert_removed_and_restorable()

    def test_a_position_occupied_only_in_another_period_is_free(self):
        later = self.plan(x=1, y=2, bed=self.target, after=100)
        self.assertEqual(self.check().data, {'code': None})
        # The dates sent along decide, as the save uses them.
        self.assertEqual(
            self.check(planting_date=later.planting_date.isoformat()).data,
            {'code': 'layout_move_position_occupied'},
        )

    def test_the_confirmation_keeps_a_placement_that_fits(self):
        layout = self.rows.layout
        saved = self.change_bed(allow_placement_removal=True)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(self.snapshots()[0]['layout'], layout)

    def test_a_capped_row_count_survives_removal_and_undo(self):
        self.rows.layout = {**self.rows.layout, 'plant_limit': 4}
        self.rows.in_row_spacing_m = Decimal('0.1')
        self.rows.save()
        self.target.length_m = 2
        self.target.save()
        saved = self.change_bed(allow_placement_removal=True)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.data['row_plant_count'], 4)
        self.assertEqual(self.revert(BatchOperation.objects.get().pk).status_code, 200)
        self.rows.refresh_from_db()
        self.assertIsNone(self.rows.row_plant_count)

    def test_one_undo_restores_an_area_shrunk_with_the_removal(self):
        before = self.snapshots()[0]
        self.target.length_m = Decimal('0.25')
        self.target.save()
        saved = self.change_bed(allow_placement_removal=True, area_usage_sqm='0.25')
        self.assertEqual(saved.status_code, 200, saved.data)

        undone = self.revert(BatchOperation.objects.get().pk)

        self.assertEqual(undone.status_code, 200, undone.data)
        restored = self.snapshots()[0]
        for name in ('bed_id', 'layout', 'area_usage_sqm'):
            self.assertEqual(restored[name], before[name], name)
        redone = self.revert(undone.data['batch_id'])
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.snapshots()[0]['area_usage_sqm'], Decimal('0.25'))

    def test_the_selected_seasons_bed_dimensions_decide(self):
        self.season.start_date += timedelta(days=210)
        self.season.end_date += timedelta(days=210)
        self.season.save(update_fields=['start_date', 'end_date'])
        self.rows.planting_date = self.season.start_date
        self.rows.save()
        GrowingAreaGeometryVersion.objects.create(
            project=self.project, bed=self.target, parent_field=self.field,
            effective_from=self.season.start_date, length_m=2, width_m=4,
            confirmed_area_sqm=Decimal(8),
            measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS,
            origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
        )
        self.target.refresh_from_db()
        self.assertEqual(self.target.length_m, 8)
        self.assertEqual(self.change_bed().data['code'], 'layout_move_bed_too_small')

    def test_a_plan_with_recorded_work_keeps_or_loses_only_its_placement(self):
        self.rows.actual_sowing_date = self.today
        self.rows.save()
        self.target.length_m = 2
        self.target.save()
        saved = self.change_bed(allow_placement_removal=True)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(self.snapshots()[0]['layout'], {})
        self.assertEqual(saved.data['actual_sowing_date'], self.today.isoformat())
