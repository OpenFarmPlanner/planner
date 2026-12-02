"""Checked Graphic translations and their inverse HTTP contract."""

from django.contrib.auth import get_user_model

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    EntityRevision,
    Field,
    FieldLayout,
    Location,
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

    def test_position_lock_blocks_the_whole_selection_but_preserves_child_offsets(self):
        child = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=4, y=2,
        )
        url = f'/openfarmplanner/api/locations/{self.location.pk}/position-locks/'
        parcel_key, bed_key = f'field:{self.field.pk}', f'bed:{self.bed.pk}'
        untouched = EntityRevision.objects.count()
        revision = self.client.get(self.url).data['move_revision']
        for key in (parcel_key, bed_key, parcel_key):
            changed = self.client.patch(url, {'target': key, 'locked': True}, format='json')
            self.assertEqual(changed.status_code, 200, changed.data)
        self.assertEqual(changed.data['position_locks'], [bed_key, parcel_key])
        scene = self.client.get(self.url).data
        self.assertEqual(scene['move_revision'], revision)
        self.assertEqual(scene['position_locks'], [bed_key, parcel_key])
        self.assertEqual(EntityRevision.objects.count(), untouched)

        blocked = self.move(30)
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.assertEqual(blocked.data['code'], 'graphic_position_locked')
        self.assertEqual(self.positions(), (0, 120, 280))
        self.assertFalse(BatchOperation.objects.filter(operation_type=BatchOperation.TYPE_AREA_MOVE).exists())
        unlocked = self.client.patch(url, {'target': parcel_key, 'locked': False}, format='json')
        self.assertEqual(unlocked.data['position_locks'], [bed_key])
        moved = self.move(30)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(self.positions(), (30, 150, 280))
        child.refresh_from_db()
        self.assertEqual((child.x, child.y), (4, 2))
        parcel_lock = {'target': parcel_key, 'locked': True}
        self.assertEqual(self.client.patch(url, parcel_lock, format='json').status_code, 200)
        blocked = self.revert(moved)
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.assertEqual(blocked.data['code'], 'graphic_position_locked')
        self.assertEqual(self.positions(), (30, 150, 280))
        self.client.patch(url, {**parcel_lock, 'locked': False}, format='json')
        undone = self.revert(moved)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.positions(), (0, 120, 280))
        self.assertEqual(self.client.patch(url, parcel_lock, format='json').status_code, 200)
        self.assertEqual(self.revert(undone).data['code'], 'graphic_position_locked')
        self.assertEqual(self.positions(), (0, 120, 280))
        self.client.patch(url, {**parcel_lock, 'locked': False}, format='json')
        self.assertEqual(self.revert(undone).status_code, 200)
        self.assertEqual(self.positions(), (30, 150, 280))
        self.assertEqual(self.client.get(self.url).data['position_locks'], [bed_key])

    def test_position_lock_rejects_targets_from_another_location(self):
        other = Location.objects.create(project=self.project, name='Other location')
        url = f'/openfarmplanner/api/locations/{other.pk}/position-locks/'
        data = {'target': f'bed:{self.bed.pk}', 'locked': True}
        response = self.client.patch(url, data, format='json')
        self.assertEqual(response.status_code, 404, response.data)
        self.assertEqual(self.client.get(self.url).data['position_locks'], [])

    def test_deleting_a_bed_or_parcel_removes_only_its_position_lock(self):
        locks = self.url.replace('layouts/', 'position-locks/')
        bed, field = f'bed:{self.bed.pk}', f'field:{self.field.pk}'
        for key in (bed, field):
            locked = self.client.patch(locks, {'target': key, 'locked': True}, format='json')
            self.assertEqual(locked.status_code, 200, locked.data)
        removed = self.client.delete(f'/openfarmplanner/api/beds/{self.bed.pk}/')
        self.assertEqual(removed.status_code, 204, removed.data)
        self.assertEqual(self.client.get(self.url).data['position_locks'], [field])
        removed = self.client.delete(f'/openfarmplanner/api/fields/{self.field.pk}/')
        self.assertEqual(removed.status_code, 204, removed.data)
        self.assertEqual(self.client.get(self.url).data['position_locks'], [])

    def test_legacy_layout_put_cannot_move_a_locked_bed_or_parcel(self):
        child = BedLayout.objects.create(
            bed=self.bed, project=self.project, location=self.location, x=4, y=2, scale=1,
        )
        locks = self.url.replace('layouts/', 'position-locks/')
        bed, field = f'bed:{self.bed.pk}', f'field:{self.field.pk}'
        for target in (bed, field):
            result = self.client.patch(locks, {'target': target, 'locked': True}, format='json')
            self.assertEqual(result.status_code, 200, result.data)
        payload = {
            'bed_layouts': [{'bed': self.bed.pk, 'x': '4', 'y': '2', 'scale': '1'}],
            'field_layouts': [
                {'field': self.field.pk, 'x': 0}, {'field': self.second.field_id, 'x': 140},
            ],
        }
        unrelated = self.client.put(self.url, payload, format='json')
        self.assertEqual(unrelated.status_code, 200, unrelated.data)
        for collection in ('bed_layouts', 'field_layouts'):
            with self.subTest(collection=collection):
                attempted = {
                    **payload, collection: [
                        {**payload[collection][0], 'x': 20}, *payload[collection][1:],
                    ],
                    'location_boundary': {'x': 10, 'y': 5},
                }
                attempted['field_layouts'] = [
                    {'field': self.third.field_id, 'x': 300}, *attempted['field_layouts'],
                ]
                rejected = self.client.put(self.url, attempted, format='json')
                self.assertEqual(rejected.status_code, 409, rejected.data)
                self.assertEqual(rejected.data['code'], 'graphic_position_locked')
                child.refresh_from_db()
                self.location.refresh_from_db()
                self.assertEqual((child.x, child.y), (4, 2))
                self.assertEqual(self.positions(), (0, 140, 280))
                self.assertEqual((self.location.boundary_x, self.location.boundary_y), (0, 0))

    def test_position_lock_blocks_stale_graphic_resizes_and_keeps_list_edits(self):
        locks = f'/openfarmplanner/api/locations/{self.location.pk}/position-locks/'
        for kind, plural, area in (('bed', 'beds', self.bed), ('field', 'fields', self.field)):
            with self.subTest(kind=kind):
                original_width = area.width_m
                lock = {'target': f'{kind}:{area.pk}', 'locked': True}
                self.assertEqual(self.client.patch(locks, lock, format='json').status_code, 200)
                url = f'/openfarmplanner/api/{plural}/{area.pk}/'
                for data in ({'graphic_position_edit': True}, {'layout': {'x': 10, 'y': 10}}):
                    rejected = self.client.patch(url, {'width_m': 5, **data}, format='json')
                    self.assertEqual(rejected.status_code, 409, rejected.data)
                    self.assertEqual(rejected.data['code'], 'graphic_position_locked')
                area.refresh_from_db()
                self.assertEqual(area.width_m, original_width)
                self.assertEqual(self.positions(), (0, 120, 280))
                renamed = self.client.patch(url, {'name': f'Renamed {kind}'}, format='json')
                self.assertEqual(renamed.status_code, 200, renamed.data)

    def test_position_lock_blocks_reparenting_without_blocking_unchanged_parent_fields(self):
        destination = Location.objects.create(project=self.project, name='New location')
        bed_url = f'/openfarmplanner/api/beds/{self.bed.pk}/'
        field_url = f'/openfarmplanner/api/fields/{self.field.pk}/'
        locks = self.url.replace('layouts/', 'position-locks/')
        bed_lock = {'target': f'bed:{self.bed.pk}', 'locked': True}
        field_lock = {'target': f'field:{self.field.pk}', 'locked': True}
        for lock in (bed_lock, field_lock):
            self.assertEqual(self.client.patch(locks, lock, format='json').status_code, 200)

        renamed = self.client.patch(
            bed_url, {'name': 'Updated bed', 'field': self.field.pk}, format='json',
        )
        self.assertEqual(renamed.status_code, 200, renamed.data)
        for url, data in (
            (bed_url, {'field': self.second.field_id}), (field_url, {'location': destination.pk}),
        ):
            result = self.client.patch(url, data, format='json')
            self.assertEqual(result.status_code, 409, result.data)
            self.assertEqual(result.data['code'], 'graphic_position_locked')

        self.client.patch(locks, {**field_lock, 'locked': False}, format='json')
        blocked = self.client.patch(field_url, {'location': destination.pk}, format='json')
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.assertEqual(blocked.data['code'], 'graphic_descendant_position_locked')
        self.field.refresh_from_db()
        self.bed.refresh_from_db()
        self.assertEqual(self.field.location_id, self.location.pk)
        self.assertEqual(self.bed.field_id, self.field.pk)
        self.client.patch(locks, {**bed_lock, 'locked': False}, format='json')
        moved = self.client.patch(field_url, {'location': destination.pk}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)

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
