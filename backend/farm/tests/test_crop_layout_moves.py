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
    GrowingAreaGeometryVersion,
    PlantingPlan,
    ProjectMembership,
    Season,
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
