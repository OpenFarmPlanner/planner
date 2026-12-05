"""Checked Graphic translations and their inverse HTTP contract."""

from uuid import uuid4

from django.contrib.auth import get_user_model
from django.utils import timezone

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Field,
    FieldLayout,
    PlantingPlan,
    ProjectMembership,
)

from .api_base import ProjectApiTestCase


class GraphicAreaMoveTest(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.location.width_m, self.location.length_m = 30, 30
        self.location.boundary_x, self.location.boundary_y = 0, 0
        self.location.save()
        self.field.width_m, self.field.length_m = 4, 6
        self.field.save()
        self.url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
        self.first = self.create_layout(self.field, 0)
        self.second = self.other_field('Second plot', 120)
        self.third = self.other_field('Third plot', 280)

    def create_layout(self, field, x):
        return FieldLayout.objects.create(
            field=field, location=self.location, project=self.project, x=x,
        )

    def other_field(self, name, x=None):
        field = Field.objects.create(
            name=name, location=self.location, project=self.project, width_m=4, length_m=6,
        )
        return self.create_layout(field, x) if x is not None else field

    def positions(self):
        return tuple(FieldLayout.objects.get(pk=layout.pk).x
                     for layout in (self.first, self.second, self.third))

    def move(self, dx, dy=0, **changes):
        revision = self.client.get(self.url).data.get('move_revision')
        return self.client.patch(self.url, {
            'kind': 'field', 'parent': self.location.pk, 'revision': revision,
            'ids': [self.first.field_id, self.second.field_id], 'inferred': [],
            'dx': dx, 'dy': dy, **changes,
        }, format='json')

    def revert(self, receipt):
        url = f'/openfarmplanner/api/history/batch/{receipt.data["batch_id"]}/revert/'
        return self.client.post(url, {}, format='json')

    def test_group_move_and_checked_undo_redo_chain_preserve_geometry(self):
        child = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=4, y=2,
            runs_across_parcel=True,
        )
        first = self.move(30)
        self.assertEqual(first.status_code, 200, first.data)
        second = self.move(15)
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(self.positions(), (45, 165, 280))
        self.assertEqual(self.revert(first).data['code'], 'graphic_area_move_changed')
        undo_second = self.revert(second)
        self.assertEqual(undo_second.status_code, 200, undo_second.data)
        undo_first = self.revert(first)
        self.assertEqual(undo_first.status_code, 200, undo_first.data)
        self.assertEqual(self.positions(), (0, 120, 280))
        redo_first = self.revert(undo_first)
        self.assertEqual(redo_first.status_code, 200, redo_first.data)
        redo_second = self.revert(undo_second)
        self.assertEqual(redo_second.status_code, 200, redo_second.data)
        self.assertEqual(self.positions(), (45, 165, 280))
        self.assertEqual(self.revert(first).data['code'], 'graphic_area_move_undo_done')
        child.refresh_from_db()
        self.field.refresh_from_db()
        self.assertEqual((child.x, child.y, child.runs_across_parcel), (4, 2, True))
        self.assertEqual((self.field.width_m, self.field.length_m), (4, 6))
        batches = BatchOperation.objects.filter(operation_type=BatchOperation.TYPE_AREA_MOVE)
        self.assertEqual(batches.count(), 6)
        self.assertTrue(all(batch.initiated_by_id == self.user.pk for batch in batches))

    def test_move_and_removal_of_the_same_parcel_share_checked_undo_and_redo(self):
        moved = self.move(30)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(self.positions(), (30, 150, 280))
        target = self.second.field_id
        preview = self.client.post('/openfarmplanner/api/growing-area-removal/preview/', {
            'kind': 'field', 'ids': [target],
        }, format='json')
        self.assertTrue(preview.data['can_confirm'], preview.data)
        removed = self.client.post('/openfarmplanner/api/growing-area-removal/confirm/', {
            'token': preview.data['token'], 'request_id': str(uuid4()), 'graphic_history': True,
        }, format='json')
        self.assertEqual(removed.status_code, 200, removed.data)
        self.assertFalse(Field.objects.filter(pk=target).exists())
        restored = self.revert(removed)
        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(self.positions(), (30, 150, 280))
        unmoved = self.revert(moved)
        self.assertEqual(unmoved.status_code, 200, unmoved.data)
        self.assertEqual(self.positions(), (0, 120, 280))
        self.assertEqual(self.revert(unmoved).status_code, 200)
        self.assertEqual(self.positions(), (30, 150, 280))
        reapplied = self.revert(restored)
        self.assertEqual(reapplied.status_code, 200, reapplied.data)
        self.assertFalse(Field.objects.filter(pk=target).exists())
        self.assertEqual(FieldLayout.objects.get(field=self.field).x, 30)
        self.assertEqual(FieldLayout.objects.get(field_id=self.third.field_id).x, 280)

    def test_removal_cannot_be_undone_before_a_later_move_into_its_place(self):
        target = self.second.field_id
        preview = self.client.post('/openfarmplanner/api/growing-area-removal/preview/', {
            'kind': 'field', 'ids': [target],
        }, format='json')
        self.assertTrue(preview.data['can_confirm'], preview.data)
        removed = self.client.post('/openfarmplanner/api/growing-area-removal/confirm/', {
            'token': preview.data['token'], 'request_id': str(uuid4()), 'graphic_history': True,
        }, format='json')
        self.assertEqual(removed.status_code, 200, removed.data)
        moved = self.move(120, ids=[self.first.field_id])
        self.assertEqual(moved.status_code, 200, moved.data)

        refused = self.revert(removed)
        self.assertEqual(
            (refused.status_code, refused.data['code']), (409, 'geometry_undo_changed'),
        )
        self.assertFalse(Field.objects.filter(pk=target).exists())
        self.assertEqual(FieldLayout.objects.get(field=self.field).x, 120)
        self.assertEqual(self.revert(moved).status_code, 200)
        self.assertEqual(self.revert(removed).status_code, 200)
        self.assertEqual(self.positions(), (0, 120, 280))

    def test_stale_scene_only_attributes_the_exact_confirmed_transition(self):
        previous = self.client.get(self.url).data['move_revision']
        self.assertEqual(self.move(15).status_code, 200)
        stale = self.move(15, revision=previous)
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(stale.data['conflict']['subject'], 'area_layout')
        self.assertEqual(stale.data['conflict']['actor'], 'self')
        self.assertEqual(self.positions(), (15, 135, 280))

        self.assertEqual(self.move(15).status_code, 200)
        ambiguous = self.move(15, revision=previous)
        self.assertEqual(ambiguous.status_code, 409, ambiguous.data)
        self.assertEqual(ambiguous.data['conflict'], {'subject': 'area_layout', 'actor': 'unknown'})
        self.assertEqual(self.positions(), (30, 150, 280))

    def test_overlap_rejects_full_group_and_edge_contact_is_valid(self):
        conflict = self.move(90)
        self.assertEqual(conflict.status_code, 409, conflict.data)
        self.assertEqual(conflict.data['code'], 'graphic_area_move_overlap')
        self.assertNotIn('conflict', conflict.data)
        self.assertEqual(self.positions(), (0, 120, 280))
        self.assertFalse(BatchOperation.objects.filter(operation_type=BatchOperation.TYPE_AREA_MOVE).exists())
        contact = self.move(88)
        self.assertEqual(contact.status_code, 200, contact.data)
        self.assertEqual(self.positions(), (88, 208, 280))

    def test_reducing_overlap_is_allowed_and_restorable(self):
        FieldLayout.objects.filter(pk=self.third.pk).update(x=160)
        moved = self.move(-20, ids=[self.second.field_id])
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(self.positions(), (0, 100, 160))
        self.assertEqual(self.revert(moved).status_code, 200)
        self.assertEqual(self.positions(), (0, 120, 160))

    def test_unsaved_siblings_are_pinned_to_the_shown_coordinates(self):
        first = self.other_field('First inferred')
        second = self.other_field('Second inferred')
        data = self.move(36, ids=[first.pk], inferred=[
            {'id': first.pk, 'x': 0, 'y': 150}, {'id': second.pk, 'x': 108, 'y': 150},
        ])
        self.assertEqual(data.status_code, 200, data.data)
        self.assertEqual(FieldLayout.objects.get(field=first).x, 36)
        self.assertEqual(FieldLayout.objects.get(field=second).x, 108)
        self.assertEqual(self.revert(data).status_code, 200)
        self.assertEqual(FieldLayout.objects.get(field=first).x, 0)
        self.assertEqual(FieldLayout.objects.get(field=second).x, 108)

    def test_newer_edit_blocks_move_and_inverse_even_if_coordinates_return(self):
        revision = self.client.get(self.url).data['move_revision']
        changed = self.move(30)
        self.assertEqual(changed.status_code, 200, changed.data)
        self.assertEqual(self.move(10, revision=revision).data['code'], 'graphic_area_move_changed')
        layout = FieldLayout.objects.get(pk=self.first.pk)
        for x in (layout.x + 1, layout.x):
            layout.x = x
            layout.save()
        self.assertEqual(self.revert(changed).data['code'], 'graphic_area_move_changed')
        self.assertEqual(self.positions(), (30, 150, 280))

    def test_larger_legacy_parcel_can_slide_while_covering_its_site(self):
        self.location.width_m, self.location.boundary_x = 3, 100
        self.location.save()
        FieldLayout.objects.filter(pk=self.first.pk).update(x=100)
        selection = {'ids': [self.first.field_id]}
        allowed = self.move(-10, **selection)
        self.assertEqual(allowed.status_code, 200, allowed.data)
        self.assertEqual(self.positions(), (90, 120, 280))
        outside = self.move(-10, **selection)
        self.assertEqual(outside.data['code'], 'graphic_area_move_outside')
        self.assertEqual(self.positions(), (90, 120, 280))

    def test_bed_move_checks_scaled_footprints_and_parent(self):
        self.bed.width_m, self.bed.length_m = 0.8, 1.8
        self.bed.save()
        other = Bed.objects.create(
            field=self.field, project=self.project, name='Sibling bed', width_m=0.8, length_m=1.8,
        )
        original = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=0, y=0,
            runs_across_parcel=True,
        )
        BedLayout.objects.create(
            bed=other, project=self.project, location=self.location, x=32, y=0,
        )
        payload = {'kind': 'bed', 'parent': self.field.pk, 'ids': [self.bed.pk]}
        conflict = self.move(12, **payload)
        self.assertEqual(conflict.data['code'], 'graphic_area_move_overlap')
        wrong_parent = self.move(1, kind='bed', parent=self.second.field_id, ids=[self.bed.pk])
        self.assertEqual(wrong_parent.data['code'], 'graphic_area_move_changed')
        moved = self.move(6, **payload)
        self.assertEqual(moved.status_code, 200, moved.data)
        original.refresh_from_db()
        self.assertEqual((original.x, original.y, original.runs_across_parcel), (6, 0, True))
        self.assertEqual(self.positions(), (0, 120, 280))

    def test_move_and_inverse_keep_parcels_clear_of_site_layouts(self):
        layout = {'kind': 'area', 'x_m': 4.5, 'y_m': 1, 'width_m': .5, 'length_m': 2}
        plan = PlantingPlan.objects.create(
            project=self.project, crop=self.crop, planting_date=timezone.localdate(),
            site=self.location, direct_area=True, area_usage_sqm=1, layout=layout,
        )
        selected = {'ids': [self.first.field_id]}
        blocked = self.move(18, **selected)
        self.assertEqual(
            (blocked.status_code, blocked.data['code']), (409, 'graphic_area_move_layout_overlap'),
        )
        self.assertEqual(self.positions(), (0, 120, 280))
        plan.layout = {**layout, 'x_m': 0.1}
        plan.save(update_fields=['layout'])

        moved = self.move(18, **selected)
        self.assertEqual(moved.status_code, 200, moved.data)
        undo = self.revert(moved)
        self.assertEqual(
            (undo.status_code, undo.data['code']), (409, 'graphic_area_move_layout_overlap'),
        )
        self.assertEqual(self.positions(), (18, 120, 280))
        self.assertIsNone(BatchOperation.objects.get(pk=moved.data['batch_id']).reverted_at)

    def test_bed_move_keeps_scaled_footprint_clear_of_a_parcel_layout(self):
        self.bed.width_m, self.bed.length_m = .8, 1.8
        self.bed.save()
        original = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=0, y=0,
        )
        PlantingPlan.objects.create(
            project=self.project, crop=self.crop, planting_date=timezone.localdate(),
            parcel=self.field, direct_area=True, area_usage_sqm=1,
            layout={'kind': 'area', 'x_m': 1.1, 'y_m': 0, 'width_m': .5, 'length_m': 2},
        )
        blocked = self.move(13, kind='bed', parent=self.field.pk, ids=[self.bed.pk])
        self.assertEqual(
            (blocked.status_code, blocked.data['code']), (409, 'graphic_area_move_layout_overlap'),
        )
        original.refresh_from_db()
        self.assertEqual((original.x, original.y), (0, 0))

    def test_member_can_undo_own_move_but_cannot_undo_another_users_move(self):
        owner_move = self.move(30)
        member = get_user_model().objects.create_user(username='move-member')
        ProjectMembership.objects.create(user=member, project=self.project, role='member')
        self.client.force_authenticate(user=member)
        self.assertEqual(self.revert(owner_move).status_code, 403)
        member_move = self.move(15)
        self.assertEqual(member_move.status_code, 200, member_move.data)
        self.assertEqual(self.revert(member_move).status_code, 200)
        self.assertEqual(self.positions(), (30, 150, 280))
        stranger = get_user_model().objects.create_user(username='move-stranger')
        self.client.force_authenticate(user=stranger)
        self.assertEqual(self.move(5, revision=owner_move.data['move_revision']).status_code, 403)

    def _bed_in(self, field, name, x):
        bed = Bed.objects.create(
            field=field, project=self.project, name=name, width_m=0.8, length_m=1.8,
        )
        return BedLayout.objects.create(
            bed=bed, project=self.project, location=self.location, x=x, y=0,
        )

    def group_move(self, groups):
        revision = self.client.get(self.url).data.get('move_revision')
        return self.client.patch(self.url, {'revision': revision, 'groups': groups}, format='json')

    def test_cross_parent_and_mixed_level_groups_move_atomically_with_one_undo(self):
        """#2152: parcels and beds of other parcels move as one step and one Undo."""
        self.bed.width_m, self.bed.length_m = 0.8, 1.8
        self.bed.save()
        own = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=0, y=0,
        )
        other = self._bed_in(self.second.field, 'Other parcel bed', 0)
        moved = self.group_move([
            {'kind': 'field', 'parent': self.location.pk, 'ids': [self.third.field_id],
             'inferred': [], 'dx': 15, 'dy': 0},
            {'kind': 'bed', 'parent': self.field.pk, 'ids': [self.bed.pk], 'inferred': [],
             'dx': 6, 'dy': 0},
            {'kind': 'bed', 'parent': self.second.field_id, 'ids': [other.bed_id],
             'inferred': [], 'dx': 6, 'dy': 0},
        ])
        self.assertEqual(moved.status_code, 200, moved.data)
        own.refresh_from_db()
        other.refresh_from_db()
        self.assertEqual((self.positions(), own.x, other.x), ((0, 120, 295), 6, 6))
        self.assertEqual(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_AREA_MOVE).count(), 3)
        undo = self.revert(moved)
        self.assertEqual(undo.status_code, 200, undo.data)
        own.refresh_from_db()
        other.refresh_from_db()
        self.assertEqual((self.positions(), own.x, other.x), ((0, 120, 280), 0, 0))
        redo = self.revert(undo)
        self.assertEqual(redo.status_code, 200, redo.data)
        other.refresh_from_db()
        self.assertEqual((self.positions(), other.x), ((0, 120, 295), 6))
        self.assertEqual(self.revert(moved).data['code'], 'graphic_area_move_undo_done')

    def test_invalid_member_or_parent_with_its_child_rejects_the_whole_group(self):
        other = self._bed_in(self.second.field, 'Other parcel bed', 0)
        parcel = {'kind': 'field', 'parent': self.location.pk, 'ids': [self.third.field_id],
                  'inferred': [], 'dx': 15, 'dy': 0}
        child = {'kind': 'bed', 'parent': self.second.field_id, 'ids': [other.bed_id],
                 'inferred': [], 'dx': 6, 'dy': 0}
        outside = self.group_move([parcel, {**child, 'dx': -30}])
        self.assertEqual(outside.data['code'], 'graphic_area_move_outside')
        twice = self.group_move([{**parcel, 'ids': [self.second.field_id]}, child])
        self.assertEqual(twice.data['code'], 'graphic_area_move_changed')
        self.assertEqual(self.group_move([parcel, parcel]).status_code, 400)
        other.refresh_from_db()
        self.assertEqual((self.positions(), other.x), ((0, 120, 280), 0))
        self.assertFalse(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_AREA_MOVE).exists())
