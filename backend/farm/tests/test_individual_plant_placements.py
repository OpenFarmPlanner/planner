from datetime import date
from decimal import Decimal
from unittest.mock import patch
from uuid import UUID, uuid4

from django.contrib.auth import get_user_model
from django.utils import timezone

from accounts.models import AccountDeletionRequest
from accounts.services import finalize_account_deletion
from crops.models import CropSpecies
from farm.history.project_restore import (
    apply_project_state,
    capture_project_state,
    record_project_checkpoint,
)
from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    CropLoss,
    CropTaskTemplate,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.bed_capacity import calculate_bed_capacity
from farm.services.harvests import eligible_harvest_plans
from farm.services.parcel_rotation_copy import preview_parcel_rotation
from farm.services.seasons import build_planting_plan_copies, copy_planting_plans
from farm.services.seed_demand import compute_plan_requirement
from farm.tests.api_base import ProjectApiTestCase

URL = '/openfarmplanner/api/planting-plans/'
GEOMETRY_PREVIEW_URL = '/openfarmplanner/api/growing-area-geometry/preview/'
GEOMETRY_CONFIRM_URL = '/openfarmplanner/api/growing-area-geometry/confirm/'
CROP_URL = '/openfarmplanner/api/crops/'
HISTORY_BATCH_URL = '/openfarmplanner/api/history/batch/'
BOUGHT_IN = PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT


class IndividualPlantPlacementTests(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.field.width_m, self.field.length_m = 12, 20
        self.field.save()
        self.origin = self.make_season(2026)
        self.later = self.make_season(2027)
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.origin.id)
        self.apple = Crop.objects.create(
            project=self.project, name='Apple', life_cycle='perennial', planning_type='perennial',
            standing_time_years=12,
            cultivation_types=['pre_cultivation'], estimated_canopy_diameter_m=Decimal('3.50'),
            distance_within_row_m=4, annual_harvest_window='08-10/09-10',
        )

    def make_season(self, year):
        return Season.objects.create(
            project=self.project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
        )

    def payload(self, **changes):
        return {
            'crop': self.apple.id, 'parcel': self.field.id, 'planting_date': '2026-04-18',
            'cultivation_type': BOUGHT_IN,
            'individual_positions': [{'x_m': 2, 'y_m': 4}, {'x_m': 2, 'y_m': 9}],
            **changes,
        }

    def correct_geometry(self, kind, area, **facts):
        """Preview a correction of the area's present version; a used area needs one."""
        version = area.geometry_versions.order_by('-effective_from').first()
        return self.client.post(GEOMETRY_PREVIEW_URL, {
            'kind': kind, 'id': area.pk, 'action': 'correction',
            'version_id': version.pk, 'revision': version.revision, **facts,
        }, format='json')

    def confirm_geometry(self, preview):
        self.assertTrue(preview.data['can_confirm'], preview.data)
        return self.client.post(GEOMETRY_CONFIRM_URL, {
            'token': preview.data['token'], 'request_id': str(uuid4()),
        }, format='json')

    def create_plan(self, **changes):
        response = self.client.post(URL, self.payload(**changes), format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return response

    def graphic_scene(self):
        self.location.width_m, self.location.length_m = 30, 30
        self.location.save()
        self.bed.width_m, self.bed.length_m = 2, 4
        self.bed.save()
        return {
            'location': self.location.id, 'origin_x': 100, 'origin_y': 100,
            'footprints': [
                {'kind': 'field', 'id': self.field.id, 'x': 0, 'y': 0, 'width': 12, 'height': 20},
                {'kind': 'bed', 'id': self.bed.id, 'x': 1, 'y': 1, 'width': 2, 'height': 4},
            ],
        }

    def graphic_point(self, parent, x, y):
        kind = {Location: 'location', Field: 'field', Bed: 'bed'}[type(parent)]
        return {'x_m': x, 'y_m': y, 'parent': {'kind': kind, 'id': parent.pk}}

    def test_checked_stale_plant_writes_report_the_confirmed_actor(self):
        self.user.first_name = 'Julia'
        self.user.save(update_fields=['first_name'])
        users = get_user_model().objects
        editor = users.create_user(username='other-editor', first_name='Julia')
        ProjectMembership.objects.create(project=self.project, user=editor, role='member')
        scene = self.graphic_scene()
        original = self.create_plan(individual_positions=[
            {'x_m': 4, 'y_m': 4}, {'x_m': 4, 'y_m': 9},
        ]).json()
        plan_id = original['id']
        detail = f'{URL}{plan_id}/'
        stem = original['individual_positions'][0]
        expected = {'placement_updated_at': original['updated_at']}
        translation = {**expected, 'scene': scene, 'stems': [stem['id']], 'dx_m': 0.5, 'dy_m': 0}
        self.client.force_authenticate(editor)
        saved = self.client.post(f'{detail}graphic-translation/', translation, format='json')
        self.assertEqual(saved.status_code, 200, saved.data)
        revision = EntityRevision.objects.get(
            batch_operation_id=saved.data['batch_id'],
            entity_type='planting_plan', object_id=plan_id,
        )
        own = self.client.post(f'{detail}graphic-translation/', translation, format='json')
        self.assertEqual(own.status_code, 409, own.data)
        self.assertEqual(own.data['conflict'], {
            'subject': 'planting_plan',
            'actor': 'self',
            'occurred_at': revision.created_at.isoformat(),
        })

        editor.first_name = 'Changed name'
        editor.save(update_fields=['first_name'])
        self.client.force_authenticate(self.user)
        self.assertEqual(self.client.post('/openfarmplanner/api/locations/', {
            'name': 'Unrelated area',
        }, format='json').status_code, 201)
        for method, endpoint, payload in (
            (self.client.post, f'{detail}graphic-translation/', translation),
            (self.client.post, f'{detail}graphic-move/', {
                **expected, 'scene': scene, 'stem': stem['id'],
                'point': self.graphic_point(self.field, 3, 4),
            }),
            (self.client.patch, f'{detail}individual-placement/', {
                **expected, 'estimated_canopy_diameter_m': '4.00',
            }),
            (self.client.post, f'{URL}individual-removal/', {
                'mode': 'position', 'request_id': str(uuid4()),
                'plans': [{**expected, 'plan': plan_id, 'stems': [stem['id']]}],
            }),
        ):
            with self.subTest(endpoint=endpoint):
                conflict = method(endpoint, payload, format='json')
                self.assertEqual(conflict.status_code, 409, conflict.data)
                self.assertEqual(conflict.data['code'], 'individual_placement_changed')
                self.assertEqual(conflict.data['conflict'], {
                    **own.data['conflict'], 'actor': 'other', 'name': 'Julia',
                })
        confirmed = self.client.get(detail).json()
        for key in ('updated_at', 'individual_positions', 'individual_count'):
            self.assertEqual(confirmed[key], saved.json()['plan'][key])

        self.client.force_authenticate(users.create_user(username='not-in-this-project'))
        unauthorized = self.client.post(f'{detail}graphic-translation/', translation, format='json')
        self.assertIn(unauthorized.status_code, (403, 404), unauthorized.data)
        self.assertNotIn('conflict', unauthorized.data)

        self.client.force_authenticate(self.user)
        now = timezone.now()
        finalize_account_deletion(deletion=AccountDeletionRequest.objects.create(
            user=editor, deletion_requested_at=now, scheduled_deletion_at=now,
        ))
        deleted = self.client.post(f'{detail}graphic-translation/', translation, format='json')
        self.assertEqual(deleted.data['conflict'], {**own.data['conflict'], 'actor': 'unknown'})
        PlantingPlan.objects.filter(pk=plan_id).update(updated_at=timezone.now())
        unrecorded = self.client.post(f'{detail}graphic-translation/', translation, format='json')
        self.assertEqual(unrecorded.data['conflict'], {
            'subject': 'planting_plan', 'actor': 'unknown',
        })

    def test_graphic_translation_is_atomic_and_undoes_one_selection_as_a_member(self):
        scene = self.graphic_scene()
        original = self.create_plan(individual_count=5, individual_positions=[
            {'x_m': 4, 'y_m': 4}, {'x_m': 4, 'y_m': 9}, {'x_m': 6, 'y_m': 6},
        ]).json()
        original_positions = original['individual_positions']
        first, second, third = original_positions
        detail = f"{URL}{original['id']}/"
        endpoint = f'{detail}graphic-translation/'
        membership = ProjectMembership.objects.filter(project=self.project, user=self.user)
        membership.update(role=ProjectMembership.ROLE_MEMBER)
        data = {'placement_updated_at': original['updated_at'], 'scene': scene,
                'stems': [first['id'], second['id']], 'dx_m': -2, 'dy_m': 0.4}

        # The first stem would enter the bed while the second would remain in the parcel.
        crossing = self.client.post(endpoint, data, format='json')
        self.assertEqual(crossing.status_code, 409, crossing.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], original_positions)
        self.assertFalse(BatchOperation.objects.filter(context__position_only=True).exists())

        data['dx_m'] = 0.3
        moved = self.client.post(endpoint, data, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        result = moved.json()
        expected = [{**first, 'x_m': 4.3, 'y_m': 4.4}, {**second, 'x_m': 4.3, 'y_m': 9.4}, third]
        self.assertEqual(result['plan']['individual_positions'], expected)
        for field in ('id', 'parcel', 'plants_count', 'individual_count', 'pending_plants_count'):
            self.assertEqual(result['plan'][field], original[field])
        self.assertEqual(self.client.post(endpoint, data, format='json').status_code, 409)
        self.assertEqual(BatchOperation.objects.filter(context__position_only=True).count(), 1)

        undo_url = f"{HISTORY_BATCH_URL}{result['batch_id']}/revert/"
        undone = self.client.post(undo_url)
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], original_positions)
        redo_url = f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/"
        redone = self.client.post(redo_url)
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], expected)

    def test_positions_in_feet_keep_finer_decimals_only_when_requested(self):
        """Stems keep distances in inches; other requests round to centimetres (#3231)."""
        scene = self.graphic_scene()
        original = self.create_plan(individual_positions=[
            {'x_m': 4, 'y_m': 4}, {'x_m': 4.1016, 'y_m': 9.144},
        ]).json()
        first, second = original['individual_positions']
        self.assertEqual((second['x_m'], second['y_m']), (4.1016, 9.144))
        detail = f"{URL}{original['id']}/"
        data = {'placement_updated_at': original['updated_at'], 'scene': scene,
                'stems': [second['id']], 'dx_m': 0.3048, 'dy_m': 0}
        exact = self.client.post(
            f'{detail}graphic-translation/', {**data, 'coordinate_places': 6}, format='json',
        ).json()['plan']
        self.assertEqual(exact['individual_positions'][1]['x_m'], 4.4064)
        data['placement_updated_at'] = exact['updated_at']
        metric = self.client.post(f'{detail}graphic-translation/', data, format='json')
        self.assertEqual(metric.json()['plan']['individual_positions'][1]['x_m'], 4.7064)

        move = {'scene': scene, 'stem': first['id'],
                'point': self.graphic_point(self.field, 4.1016, 4),
                'placement_updated_at': metric.json()['plan']['updated_at']}
        for places, expected in ((6, 4.1016), (None, 4.1)):
            with self.subTest(places=places):
                moved = self.client.post(f'{detail}graphic-move/', {
                    **move, **({'coordinate_places': places} if places else {}),
                }, format='json')
                self.assertEqual(moved.status_code, 200, moved.data)
                plan = self.client.get(detail).json()
                self.assertEqual(plan['individual_positions'][0]['x_m'], expected)
                move['placement_updated_at'] = plan['updated_at']

    def test_graphic_group_does_not_merge_into_another_selected_source(self):
        scene = self.graphic_scene()
        first = self.create_plan(individual_positions=[{'x_m': 0.5, 'y_m': 3}]).json()
        second = self.create_plan(
            parcel=None, bed=self.bed.pk, placement_mode=PlantingPlan.PLACEMENT_BED,
            individual_positions=[{'x_m': 1.5, 'y_m': 2}],
        ).json()
        stable = self.create_plan(individual_positions=[{'x_m': 7, 'y_m': 3}]).json()

        def move(plan, parent, x):
            return {'type': 'stem_move', 'plan': plan['id'], 'data': {
                'scene': scene, 'placement_updated_at': plan['updated_at'], 'consolidate': True,
                'stem': plan['individual_positions'][0]['id'],
                'point': self.graphic_point(parent, x, 3),
            }}

        moved = self.client.post(f'{URL}graphic-group/', {'operations': [
            move(first, self.bed, 1.5), move(second, self.field, 3.5),
        ]}, format='json')

        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data['retired_plans'], [second['id']])
        self.assertEqual(moved.data['reassignment'], {
            'split': False, 'merged': True, 'harvest_shares': False,
        })
        plans = {plan['id']: plan for plan in moved.data['plans']}
        self.assertEqual(plans[first['id']]['bed'], self.bed.pk)
        self.assertEqual(plans[first['id']]['individual_positions'], [
            {**first['individual_positions'][0], 'y_m': 2},
        ])
        self.assertEqual(plans[stable['id']]['individual_positions'], [
            *stable['individual_positions'],
            {**second['individual_positions'][0], 'x_m': 3.5, 'y_m': 3},
        ])
        undone = self.client.post(f"{HISTORY_BATCH_URL}{moved.data['batch_id']}/revert/")
        self.assertEqual(undone.status_code, 200, undone.data)
        for previous in (first, second, stable):
            restored = self.client.get(f"{URL}{previous['id']}/").json()
            self.assertEqual(restored['individual_positions'], previous['individual_positions'])
            self.assertEqual(restored['placement_mode'], previous['placement_mode'])

    @patch('farm.planning.serializers.timezone.localdate', return_value=date(2026, 5, 15))
    def test_graphic_group_keeps_same_parent_point_move_in_undo_and_redo(self, _localdate):
        scene = self.graphic_scene()
        original = self.create_plan(individual_positions=[{'x_m': 4, 'y_m': 8}]).json()
        stem, = original['individual_positions']
        layout = PlantingPlan.objects.create(
            project=self.project, crop=self.apple, bed=self.bed, season=self.origin,
            planting_date=date(2026, 4, 18), area_usage_sqm=Decimal('0.25'),
            layout={'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 0.5},
        )
        operations = [
            {'type': 'layout_move', 'data': {
                'bed': self.bed.pk, 'dx_m': 1, 'dy_m': 0.5,
                'members': [{'id': layout.pk, 'updated_at': layout.updated_at.isoformat()}],
            }},
            {'type': 'stem_move', 'plan': original['id'], 'data': {
                'scene': scene, 'placement_updated_at': original['updated_at'], 'stem': stem['id'],
                'point': self.graphic_point(self.field, 5, 8.5),
            }},
        ]

        moved = self.client.post(f'{URL}graphic-group/', {'operations': operations}, format='json')

        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data['retired_plans'], [])
        detail = f"{URL}{original['id']}/"
        expected = [{**stem, 'x_m': 5, 'y_m': 8.5}]
        self.assertEqual(self.client.get(detail).json()['individual_positions'], expected)
        layout.refresh_from_db()
        self.assertEqual((layout.layout['x_m'], layout.layout['y_m']), (1, 0.5))
        undone = self.client.post(f"{HISTORY_BATCH_URL}{moved.data['batch_id']}/revert/")
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], [stem])
        layout.refresh_from_db()
        self.assertEqual((layout.layout['x_m'], layout.layout['y_m']), (0, 0))
        redone = self.client.post(f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/")
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], expected)
        layout.refresh_from_db()
        self.assertEqual((layout.layout['x_m'], layout.layout['y_m']), (1, 0.5))

    def test_legacy_same_parent_translation_rejects_stale_undo_without_moving_any_stem(self):
        original = self.create_plan().json()
        first, second = original['individual_positions']
        detail = f"{URL}{original['id']}/"
        moved = self.client.post(f'{detail}graphic-translation/', {
            'placement_updated_at': original['updated_at'],
            'stems': [first['id']], 'dx_m': 0.25, 'dy_m': 0,
        }, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        expected = [{**first, 'x_m': 2.25}, second]
        self.assertEqual(moved.json()['plan']['individual_positions'], expected)
        changed = self.client.patch(detail, {'notes': 'A later edit'}, format='json')
        self.assertEqual(changed.status_code, 200, changed.data)
        undone = self.client.post(f"{HISTORY_BATCH_URL}{moved.data['batch_id']}/revert/")
        self.assertEqual(undone.status_code, 409, undone.data)
        self.assertEqual(self.client.get(detail).json()['individual_positions'], expected)

    def test_full_plan_save_with_unchanged_stems_keeps_their_ids_and_coordinates(self):
        plan = self.create_plan().json()
        url = f"{URL}{plan['id']}/"
        saved = self.client.put(url, self.payload(
            individual_positions=plan['individual_positions'],
            notes='A note about the same plants', placement_updated_at=plan['updated_at'],
        ), format='json')
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(saved.json()['individual_positions'], plan['individual_positions'])
        self.assertEqual(saved.data['notes'], 'A note about the same plants')

    def test_project_restore_recovers_the_historical_stem_positions(self):
        plan = self.create_plan(individual_count=4).json()
        snapshot = capture_project_state(self.project)
        url = f"{URL}{plan['id']}/individual-placement/"
        appended = self.client.patch(url, {
            'individual_positions': [*plan['individual_positions'], {'x_m': 6, 'y_m': 4}],
            'placement_updated_at': plan['updated_at'],
        }, format='json')
        self.assertEqual(appended.status_code, 200, appended.data)
        apply_project_state(self.project, snapshot, capture_project_state(self.project))
        restored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(restored['individual_positions'], plan['individual_positions'])
    def test_graphic_atomically_groups_distinct_parents_and_replays_without_duplicates(self):
        data = {
            'request_id': str(uuid4()), 'scene': self.graphic_scene(), 'crop': self.apple.id,
            'cultivation_type': BOUGHT_IN, 'planting_date': '2026-04-18',
            'individual_count': 5, 'pending_parent': {'kind': 'location', 'id': self.location.pk},
            'points': [
                self.graphic_point(self.location, 21, 3), self.graphic_point(self.field, 6, 8),
                self.graphic_point(self.bed, 2, 3), self.graphic_point(self.bed, 2.5, 3),
            ],
        }
        url = f'{URL}graphic-placement/'
        incorrect = {**data, 'points': [*data['points'], self.graphic_point(self.field, 2, 3)]}
        self.assertEqual(self.client.post(url, incorrect, format='json').status_code, 409)
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists())
        response = self.client.post(url, data, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        members = {plan['placement_mode']: plan for plan in response.json()['plans']}
        self.assertEqual(members['individual_site']['site'], self.location.pk)
        self.assertEqual(members['individual_site']['pending_plants_count'], 1)
        self.assertEqual(members['individual_parcel']['parcel'], self.field.pk)
        self.assertEqual(members['individual_bed']['bed'], self.bed.pk)
        positions = members['individual_bed']['individual_positions']
        self.assertEqual([(point['x_m'], point['y_m']) for point in positions], [(1, 2), (1.5, 2)])
        again = self.client.post(url, data, format='json')
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual({plan['id'] for plan in again.json()['plans']},
                         {plan['id'] for plan in members.values()})
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 3)

    def append_preview(self, data):
        response = self.client.post(f'{URL}graphic-placement-preview/', data, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.json()['groups']

    def append_data(self, *points):
        return {
            'request_id': str(uuid4()), 'scene': self.graphic_scene(), 'crop': self.apple.id,
            'cultivation_type': BOUGHT_IN, 'planting_date': '2026-04-18', 'points': points,
        }

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_graphic_appends_three_plants_and_keeps_two_pending_in_a_mixed_batch(self, _today):
        plan = self.create_plan(individual_count=5, individual_positions=[
            {'x_m': 6, 'y_m': 6}, {'x_m': 6, 'y_m': 7}, {'x_m': 6, 'y_m': 8},
        ]).json()
        data = self.append_data(
            *(self.graphic_point(self.field, 7, y) for y in (6, 7, 8)),
            self.graphic_point(self.bed, 2, 3),
        )
        field, bed = self.append_preview(data)
        self.assertEqual(field['candidates'], [{'plan': plan['id'], 'total': 5, 'positioned': 3}])
        self.assertEqual(bed['candidates'], [])
        data['append_choices'] = [
            {'parent': group['parent'], 'match_token': group['match_token'], 'plan': selected}
            for group, selected in ((field, plan['id']), (bed, None))
        ]
        for _ in range(2):
            response = self.client.post(f'{URL}graphic-placement/', data, format='json')
            self.assertEqual(response.status_code, 200, response.data)
            saved, created = response.json()['plans']
            self.assertEqual(saved['id'], plan['id'])
            self.assertEqual(saved['individual_positions'][:3], plan['individual_positions'])
            self.assertEqual(
                (
                    saved['plants_count'], saved['positioned_plants_count'],
                    saved['pending_plants_count'],
                ),
                (8, 6, 2),
            )
            self.assertEqual(created['bed'], self.bed.pk)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 2)
        self.assertEqual(BatchOperation.objects.filter(request_id=data['request_id']).count(), 1)

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_undo_restores_a_mixed_placement_and_removes_its_new_plan_tasks(self, _today):
        plan = self.create_plan(individual_count=5).json()
        data = self.append_data(
            self.graphic_point(self.field, 7, 7), self.graphic_point(self.bed, 2, 3),
        )
        field, bed = self.append_preview(data)
        data['append_choices'] = [
            {'parent': group['parent'], 'match_token': group['match_token'], 'plan': selected}
            for group, selected in ((field, plan['id']), (bed, None))
        ]
        saved = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(saved.status_code, 200, saved.data)
        created = saved.json()['plans'][1]
        generated = list(
            Task.objects.filter(planting_plan_id=created['id']).values_list('pk', flat=True)
        )
        self.assertTrue(generated)
        receipt = saved.json()['undo_batch_id']
        undo_url = f'{HISTORY_BATCH_URL}{receipt}/revert/'
        undone = self.client.post(undo_url)
        self.assertEqual(undone.status_code, 200, undone.data)
        current = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(current['individual_positions'], plan['individual_positions'])
        self.assertEqual(current['individual_count'], 5)
        self.assertEqual(current['pending_plants_count'], plan['pending_plants_count'])
        self.assertFalse(PlantingPlan.objects.filter(pk=created['id']).exists())
        self.assertFalse(Task.objects.filter(pk__in=generated).exists())

        repeat = self.client.post(undo_url)
        self.assertEqual(repeat.status_code, 409)
        self.assertEqual(repeat.data['code'], 'individual_placement_undo_done')
        replay = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(replay.status_code, 409, replay.data)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_placement_undo_preserves_later_task_edits_and_the_entire_batch(self, _today):
        plan = self.create_plan(individual_count=5).json()
        data = self.append_data(
            self.graphic_point(self.field, 7, 7), self.graphic_point(self.bed, 2, 3),
        )
        field, bed = self.append_preview(data)
        data['append_choices'] = [
            {'parent': group['parent'], 'match_token': group['match_token'], 'plan': selected}
            for group, selected in ((field, plan['id']), (bed, None))
        ]
        saved = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(saved.status_code, 200, saved.data)
        created = saved.json()['plans'][1]
        task = Task.objects.filter(planting_plan_id=created['id']).first()
        self.assertIsNotNone(task)
        Task.objects.filter(pk=task.pk).update(title='Updated after placement')
        receipt = saved.json()['undo_batch_id']
        response = self.client.post(f'{HISTORY_BATCH_URL}{receipt}/revert/')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'individual_placement_undo_changed')
        self.assertEqual(PlantingPlan.objects.get(pk=plan['id']).individual_count, 6)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 2)
        task.refresh_from_db()
        self.assertEqual(task.title, 'Updated after placement')

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_graphic_rejects_stale_append_instead_of_creating_any_of_the_groups(self, _today):
        plan = self.create_plan(individual_count=5).json()
        data = self.append_data(
            self.graphic_point(self.field, 7, 7), self.graphic_point(self.bed, 2, 3),
        )
        field, bed = self.append_preview(data)
        self.assertEqual([item['plan'] for item in field['candidates']], [plan['id']])
        data['append_choices'] = [
            {'parent': group['parent'], 'match_token': group['match_token'], 'plan': selected}
            for group, selected in ((field, plan['id']), (bed, None))
        ]
        updated = self.client.patch(f"{URL}{plan['id']}/", {'notes': 'Manual plan'}, format='json')
        self.assertEqual(updated.status_code, 200, updated.data)
        response = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'individual_append_changed')
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)
        self.assertFalse(BatchOperation.objects.filter(request_id=data['request_id']).exists())

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_graphic_offers_ambiguous_matches_and_a_separate_plan(self, _today):
        first = self.create_plan().json()
        second = self.create_plan().json()
        self.create_plan(estimated_canopy_diameter_m='7.50')
        self.create_plan(planting_date='2026-04-19')
        self.create_plan(cultivation_type='pre_cultivation')
        self.create_plan(notes='Manual commitment')
        protected = self.create_plan().json()
        loss = self.client.post('/openfarmplanner/api/crop-losses/', {
            'planting_plan': protected['id'], 'date': '2026-05-01',
            'loss_type': 'partial', 'cause': 'frost',
        }, format='json')
        self.assertEqual(loss.status_code, 201, loss.data)
        data = self.append_data(self.graphic_point(self.field, 7, 7))
        group, = self.append_preview(data)
        self.assertEqual(
            [match['plan'] for match in group['candidates']], [first['id'], second['id']],
        )
        data['append_choices'] = [{
            'parent': group['parent'], 'match_token': group['match_token'], 'plan': None,
        }]
        response = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        created, = response.json()['plans']
        self.assertNotIn(created['id'], (first['id'], second['id'], protected['id']))
        self.assertEqual(created['plants_count'], 1)

    def place_one(self, point, plan=None):
        """One plant of a direct session: the first creates or joins, later ones go by plan."""
        data = self.append_data(point)
        if plan is None:
            group, = self.append_preview(data)
            candidate = group['candidates'][0]['plan'] if group['candidates'] else None
            data['append_choices'] = [{
                'parent': group['parent'], 'match_token': group['match_token'], 'plan': candidate,
            }]
        else:
            for name in ('crop', 'cultivation_type', 'planting_date'):
                del data[name]
            data.update({'plan': plan['id'], 'placement_updated_at': plan['updated_at']})
        response = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.json()

    def take_back(self, batch_id):
        response = self.client.post(f'{HISTORY_BATCH_URL}{batch_id}/revert/')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data['batch_id']

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_a_plan_with_a_growth_duration_is_recreated_by_redo(self, _today):
        Crop.objects.filter(pk=self.apple.pk).update(growth_duration_pre_cultivation_days=60)
        plan = self.place_one(self.graphic_point(self.field, 7, 6))
        undo = plan['undo_batch_id']
        before = self.client.get(f"{URL}{plan['plans'][0]['id']}/").json()
        redo = self.take_back(undo)
        self.assertFalse(PlantingPlan.objects.filter(project=self.project).exists())
        self.take_back(redo)
        after = self.client.get(f"{URL}{plan['plans'][0]['id']}/").json()
        for name in ('id', 'planting_date', 'harvest_end_date', 'individual_positions'):
            self.assertEqual(after[name], before[name], name)

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_single_plants_join_one_plan_and_are_taken_back_and_redone_one_at_a_time(self, _today):
        ProjectMembership.objects.filter(project=self.project, user=self.user).update(
            role=ProjectMembership.ROLE_MEMBER)
        first = self.place_one(self.graphic_point(self.field, 7, 6))
        plan = first['plans'][0]
        second = self.place_one(self.graphic_point(self.field, 7, 7), plan)
        plan = second['plans'][0]
        third = self.place_one(self.graphic_point(self.field, 7, 8), plan)
        plan = third['plans'][0]
        self.assertEqual(plan['id'], first['plans'][0]['id'])
        self.assertEqual(len(plan['individual_positions']), 3)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)
        receipts = [item['undo_batch_id'] for item in (first, second, third)]
        self.assertTrue(all(receipts))
        tasks = set(Task.objects.filter(planting_plan_id=plan['id']).values_list('pk', flat=True))
        self.assertTrue(tasks)

        redo = []
        for expected in (2, 1):
            redo.append(self.take_back(receipts.pop()))
            positions = self.client.get(f"{URL}{plan['id']}/").json()['individual_positions']
            self.assertEqual(len(positions), expected)
        # The last plant also removes the plan with the tasks created for it.
        redo.append(self.take_back(receipts.pop()))
        self.assertFalse(PlantingPlan.objects.filter(pk=plan['id']).exists())
        self.assertFalse(Task.objects.filter(pk__in=tasks).exists())

        for expected in (1, 2, 3):
            receipt = self.take_back(redo.pop())
            self.assertTrue(receipt)
            positions = self.client.get(f"{URL}{plan['id']}/").json()['individual_positions']
            self.assertEqual(len(positions), expected)
        self.assertEqual(
            self.client.get(f"{URL}{plan['id']}/").json()['individual_positions'],
            plan['individual_positions'],
        )
        self.assertEqual(Task.objects.filter(planting_plan_id=plan['id']).count(), len(tasks))
        # A redone step is taken back like the original one, newest first.
        self.take_back(receipt)
        stored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(len(stored['individual_positions']), 2)

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_a_plant_added_to_a_saved_plan_is_taken_back_alone_and_checks_later_edits(self, _today):
        plan = self.create_plan(individual_count=5).json()
        added = self.place_one(self.graphic_point(self.field, 7, 7), plan)
        saved = added['plans'][0]
        self.assertEqual((saved['positioned_plants_count'], saved['pending_plants_count']), (3, 2))
        later = self.place_one(self.graphic_point(self.field, 7, 8), saved)
        # The newer plant is not taken back out of order.
        stale = self.client.post(f"{HISTORY_BATCH_URL}{added['undo_batch_id']}/revert/")
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertEqual(stale.data['code'], 'individual_placement_undo_changed')
        redo = self.take_back(later['undo_batch_id'])
        self.take_back(added['undo_batch_id'])
        current = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(current['individual_positions'], plan['individual_positions'])
        self.assertEqual(current['individual_count'], 5)
        # Redo of the newer plant waits for the older one.
        blocked = self.client.post(f'{HISTORY_BATCH_URL}{redo}/revert/')
        self.assertEqual(blocked.status_code, 409, blocked.data)
        self.assertEqual(blocked.data['code'], 'individual_placement_undo_changed')

    @patch('farm.planning.individual_append.localdate', return_value=date(2026, 5, 15))
    def test_single_plant_write_after_the_plan_changed_is_rejected_without_writing(self, _today):
        plan = self.place_one(self.graphic_point(self.field, 7, 6))['plans'][0]
        data = self.append_data(self.graphic_point(self.field, 7, 7))
        for name in ('crop', 'cultivation_type', 'planting_date'):
            del data[name]
        data.update({'plan': plan['id'], 'placement_updated_at': '2020-01-01T00:00:00Z'})
        response = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        stored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(len(stored['individual_positions']), 1)
        self.assertFalse(BatchOperation.objects.filter(request_id=data['request_id']).exists())

    def test_graphic_placement_preview_keeps_ended_season_plans_out_of_automatic_append(self):
        plan = self.create_plan().json()
        data = self.append_data(self.graphic_point(self.field, 7, 7))
        with patch('farm.planning.individual_append.localdate', return_value=date(2026, 12, 31)):
            initial, = self.append_preview(data)
        self.assertEqual([item['plan'] for item in initial['candidates']], [plan['id']])

        data['append_choices'] = [{
            'parent': initial['parent'], 'match_token': initial['match_token'], 'plan': plan['id'],
        }]
        with patch('farm.planning.individual_append.localdate', return_value=date(2027, 1, 1)):
            rejected = self.client.post(f'{URL}graphic-placement/', data, format='json')
            self.assertEqual(rejected.status_code, 409, rejected.data)
            data.pop('append_choices')
            ended, = self.append_preview(data)
            self.assertEqual(ended['candidates'], [])
            data['append_choices'] = [{
                'parent': ended['parent'], 'match_token': ended['match_token'], 'plan': None,
            }]
            created = self.client.post(f'{URL}graphic-placement/', data, format='json')
        self.assertEqual(created.status_code, 200, created.data)
        self.assertNotEqual(created.json()['plans'][0]['id'], plan['id'])

    def removal(self, plans, mode='plant', request_id=None):
        return self.client.post(f'{URL}individual-removal/', {
            'request_id': request_id or str(uuid4()), 'mode': mode,
            'plans': [
                {'plan': plan['id'], 'placement_updated_at': plan['updated_at'], 'stems': stems}
                for plan, stems in plans
            ],
        }, format='json')

    def test_removal_saves_several_plans_as_one_reversible_batch_and_replays(self):
        exact = self.create_plan(individual_count=5).json()
        derived = self.create_plan(individual_positions=[
            {'x_m': 5, 'y_m': 1}, {'x_m': 6, 'y_m': 2}, {'x_m': 7, 'y_m': 3},
        ]).json()
        request_id = str(uuid4())
        selection = [(exact, [exact['individual_positions'][0]['id']]),
                     (derived, [stem['id'] for stem in derived['individual_positions'][:2]])]
        response = self.removal(selection, request_id=request_id)
        self.assertEqual(response.status_code, 200, response.data)
        saved = {plan['id']: plan for plan in response.json()['plans']}
        first, second = saved[exact['id']], saved[derived['id']]
        self.assertEqual(
            (first['individual_count'], first['plants_count'], len(first['individual_positions'])),
            (4, 4, 1),
        )
        self.assertEqual((second['individual_count'], second['plants_count']), (None, 1))
        self.assertEqual(second['individual_positions'], derived['individual_positions'][2:])
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_INDIVIDUAL_REMOVAL)
        self.assertEqual(batch.context['removed_count'], 3)
        self.assertEqual(EntityRevision.objects.filter(batch_operation=batch).count(), 2)
        again = self.removal(selection, request_id=request_id)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(PlantingPlan.objects.get(pk=exact['id']).individual_count, 4)
        self.assertEqual(BatchOperation.objects.filter(request_id=request_id).count(), 1)

    def test_placement_preserves_existing_stems_and_allows_later_batch_removal(self):
        scene = self.graphic_scene()
        plan = self.create_plan(individual_count=4, individual_positions=[
            {'x_m': 2.15, 'y_m': 4.12}, {'x_m': 2, 'y_m': 9},
        ]).json()
        other = self.create_plan(planting_date='2026-05-18').json()
        first, second = plan['individual_positions']
        placement = {
            'request_id': str(uuid4()), 'plan': plan['id'], 'scene': scene,
            'placement_updated_at': plan['updated_at'],
            'points': [self.graphic_point(self.field, 5, 6)],
        }
        appended = self.client.post(f'{URL}graphic-placement/', {
            **placement, 'existing_positions': [first, second],
        }, format='json')
        self.assertEqual(appended.status_code, 200, appended.data)
        updated = appended.json()['plans'][0]
        self.assertEqual(updated['individual_positions'][:2], [first, second])
        self.assertEqual(len(updated['individual_positions']), 3)

        selection = [(other, [other['individual_positions'][0]['id']]), (updated, [first['id']])]
        removed = self.removal(selection, mode='position')
        self.assertEqual(removed.status_code, 200, removed.data)

    def test_checked_undo_and_redo_preserve_removal_history_and_idempotency(self):
        exact = self.create_plan(individual_count=5).json()
        derived = self.create_plan(individual_positions=[
            {'x_m': 5, 'y_m': 1}, {'x_m': 6, 'y_m': 2}, {'x_m': 7, 'y_m': 3},
        ]).json()
        request_id = str(uuid4())
        selected = [
            (exact, [exact['individual_positions'][0]['id']]),
            (derived, [derived['individual_positions'][index]['id'] for index in (0, 2)]),
        ]
        removal = self.removal(selected, request_id=request_id)
        self.assertEqual(removal.status_code, 200, removal.data)
        receipt = removal.json()
        undo_url = f"{HISTORY_BATCH_URL}{receipt['batch_id']}/revert/"
        batch = BatchOperation.objects.get(pk=receipt['batch_id'])
        self.assertEqual(batch.context['_before'][str(derived['id'])]['removed'], [
            [0, derived['individual_positions'][0]], [2, derived['individual_positions'][2]],
        ])
        undone = self.client.post(undo_url)
        self.assertEqual(undone.status_code, 200)
        for previous, removed in zip((exact, derived), receipt['plans'], strict=True):
            stored = self.client.get(f"{URL}{previous['id']}/").json()
            for field in (
                'individual_count', 'plants_count', 'pending_plants_count', 'individual_positions',
            ):
                self.assertEqual(stored[field], previous[field])
            self.assertNotEqual(stored['updated_at'], removed['updated_at'])

        repeat = self.client.post(undo_url)
        self.assertEqual(repeat.status_code, 409)
        self.assertEqual(repeat.data['code'], 'individual_removal_undo_done')
        replay = self.removal(selected, request_id=request_id)
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.json()['batch_id'], receipt['batch_id'])
        self.assertEqual(
            replay.json()['plans'][0]['individual_positions'], exact['individual_positions'],
        )
        redo_url = f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/"
        redone = self.client.post(redo_url)
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertEqual(self.client.post(redo_url).status_code, 409)
        for removed in receipt['plans']:
            stored = self.client.get(f"{URL}{removed['id']}/").json()
            self.assertEqual(stored['individual_positions'], removed['individual_positions'])
            self.assertEqual(stored['individual_count'], removed['individual_count'])

    def test_undo_position_removal_checks_permission_and_later_edits_for_the_whole_batch(self):
        first = self.create_plan(individual_count=5).json()
        second = self.create_plan().json()
        selection = [(plan, [plan['individual_positions'][0]['id']]) for plan in (first, second)]
        receipt = self.removal(selection, mode='position').json()
        undo_url = f"{HISTORY_BATCH_URL}{receipt['batch_id']}/revert/"
        membership = ProjectMembership.objects.filter(project=self.project, user=self.user)
        membership.update(role=ProjectMembership.ROLE_MEMBER)
        self.assertEqual(self.client.post(undo_url).status_code, 403)
        membership.update(role=ProjectMembership.ROLE_ADMIN)

        update = self.client.patch(
            f"{URL}{second['id']}/", {'notes': 'A later edit'}, format='json',
        )
        self.assertEqual(update.status_code, 200, update.data)
        response = self.client.post(undo_url)
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'individual_removal_undo_changed')
        self.assertEqual(
            self.client.get(f"{URL}{first['id']}/").json()['individual_positions'],
            receipt['plans'][0]['individual_positions'],
        )
        self.assertEqual(self.client.get(f"{URL}{second['id']}/").json()['notes'], 'A later edit')

    def test_older_removal_uses_its_plan_revisions_to_restore_positions(self):
        plan = self.create_plan().json()
        selected = [(plan, [plan['individual_positions'][0]['id']])]
        receipt = self.removal(selected, mode='position').json()
        batch = BatchOperation.objects.get(pk=receipt['batch_id'])
        batch.context.pop('_before')
        batch.context.pop('_versions')
        batch.save(update_fields=['context'])

        response = self.client.post(f"{HISTORY_BATCH_URL}{batch.pk}/revert/")
        self.assertEqual(response.status_code, 200, response.data)
        stored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(stored['individual_positions'], plan['individual_positions'])
        self.assertIsNone(stored['individual_count'])

    def test_undo_rejects_restoring_a_position_outside_new_measurements(self):
        plan = self.create_plan().json()
        selected = [(plan, [plan['individual_positions'][1]['id']])]
        receipt = self.removal(selected, mode='position').json()
        self.confirm_geometry(self.correct_geometry('field', self.field, length_m=6))

        response = self.client.post(f"{HISTORY_BATCH_URL}{receipt['batch_id']}/revert/")
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'individual_removal_undo_changed')
        stored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(stored['individual_positions'], plan['individual_positions'][:1])

    def test_removing_only_positions_keeps_the_planned_plants_pending(self):
        plan = self.create_plan().json()
        stems = [stem['id'] for stem in plan['individual_positions']]
        response = self.removal([(plan, stems)], mode='position')
        self.assertEqual(response.status_code, 200, response.data)
        saved = response.json()['plans'][0]
        self.assertEqual(
            (saved['individual_positions'], saved['plants_count'], saved['pending_plants_count']),
            ([], 2, 2),
        )

    def test_removal_blocks_the_whole_batch_when_any_plan_is_unsafe(self):
        valid = self.create_plan().json()
        single = self.create_plan(individual_positions=[{'x_m': 6, 'y_m': 6}]).json()
        protected = self.create_plan(
            individual_positions=[{'x_m': 8, 'y_m': 8}, {'x_m': 9, 'y_m': 9}],
        ).json()
        loss = self.client.post('/openfarmplanner/api/crop-losses/', {
            'planting_plan': protected['id'], 'date': '2026-06-01',
            'loss_type': 'partial', 'cause': 'frost',
        }, format='json')
        self.assertEqual(loss.status_code, 201, loss.data)
        protected = self.client.get(f'{URL}{protected["id"]}/').json()
        protected_stem = protected['individual_positions'][0]['id']
        first = [(valid, [valid['individual_positions'][0]['id']])]
        for other, code in [
            ((single, [single['individual_positions'][0]['id']]), 'individual_removal_last_plant'),
            ((protected, [protected_stem]), 'individual_removal_protected'),
            (({**protected, 'updated_at': '2020-01-01T00:00:00Z'}, [protected_stem]),
             'individual_placement_changed'),
            ((protected, [str(uuid4())]), 'individual_placement_changed'),
        ]:
            response = self.removal([*first, other])
            self.assertEqual(response.status_code, 409, response.data)
            self.assertEqual(response.json()['code'], code)
        self.assertEqual(
            PlantingPlan.objects.get(pk=valid['id']).individual_positions,
            valid['individual_positions'],
        )
        self.assertFalse(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_INDIVIDUAL_REMOVAL,
        ).exists())
        # A recorded loss still allows clearing only the position of the plant.
        cleared = self.removal([(protected, [protected_stem])], mode='position')
        self.assertEqual(cleared.status_code, 200, cleared.data)
        self.assertEqual(cleared.json()['plans'][0]['plants_count'], 2)

    def test_removal_rejects_duplicates_and_plans_of_another_project(self):
        plan = self.create_plan().json()
        stem = plan['individual_positions'][0]['id']
        duplicate = self.removal([(plan, [stem]), (plan, [stem])])
        self.assertEqual(duplicate.status_code, 400)
        other_project = Project.objects.create(name='Other farm')
        foreign = PlantingPlan.objects.filter(pk=plan['id'])
        foreign.update(project=other_project)
        self.assertEqual(self.removal([(plan, [stem])]).status_code, 409)
        foreign.update(project=self.project)

    def test_location_plan_revision_display_name_uses_the_location(self):
        plan = self.create_plan(
            parcel=None, site=self.location.pk, individual_positions=[], individual_count=2,
        ).json()
        revision = EntityRevision.objects.get(
            project=self.project, entity_type='planting_plan', object_id=plan['id'],
            action=EntityRevision.ACTION_CREATED,
        )
        self.assertEqual(revision.display_name, f'{self.apple.name} / {self.location.name}')

    def test_count_only_location_keeps_pending_and_moves_the_split_count_with_a_stem(self):
        scene = self.graphic_scene()
        original = self.create_plan(
            parcel=None, site=self.location.pk, individual_positions=[], individual_count=3,
        ).json()
        counts = ('plants_count', 'positioned_plants_count', 'pending_plants_count')
        self.assertEqual(tuple(original[key] for key in counts), (3, 0, 3))
        for key in ('individual_location', 'location'):
            by_location = self.client.get(URL, {key: self.location.pk}).json()
            self.assertEqual([plan['id'] for plan in by_location['results']], [original['id']])
        demand = self.client.get('/openfarmplanner/api/young-plant-demand/').json()['results'][0]
        self.assertEqual(demand['plant_count'], 3)
        response = self.client.post(f'{URL}graphic-placement/', {
            'request_id': str(uuid4()), 'scene': scene, 'plan': original['id'],
            'placement_updated_at': original['updated_at'], 'individual_count': 4,
            'points': [
                self.graphic_point(self.location, 21, 3), self.graphic_point(self.location, 22, 3),
            ],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        plan, = response.json()['plans']
        self.assertEqual((plan['plants_count'], plan['pending_plants_count']), (4, 2))
        stem = plan['individual_positions'][0]['id']
        move = {'scene': scene, 'stem': stem, 'placement_updated_at': plan['updated_at'],
                'point': self.graphic_point(self.bed, 2, 3)}
        url = f'{URL}{plan["id"]}/graphic-move/'
        moved = self.client.post(url, move, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        source, target = moved.json()['plans']
        self.assertEqual(source['id'], original['id'])
        self.assertEqual(tuple(source[key] for key in counts), (3, 1, 2))
        self.assertEqual(target['individual_positions'], [{'id': stem, 'x_m': 1, 'y_m': 2}])
        self.assertEqual(target['bed'], self.bed.pk)
        self.assertEqual(tuple(target[key] for key in counts), (1, 1, 0))
        self.assertTrue(PlantingPlan.objects.get(pk=target['id']).tasks.filter(
            origin='automatic', status='pending',
        ).exists())
        self.assertEqual(self.client.post(url, move, format='json').status_code, 409)
        undo_url = f"{HISTORY_BATCH_URL}{moved.json()['undo_batch_id']}/revert/"
        ProjectMembership.objects.filter(project=self.project, user=self.user).update(
            role=ProjectMembership.ROLE_MEMBER,
        )
        undone = self.client.post(undo_url)
        self.assertEqual(undone.status_code, 200, undone.data)
        restored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(restored['individual_positions'], plan['individual_positions'])
        self.assertEqual(tuple(restored[key] for key in counts), (4, 2, 2))
        self.assertFalse(PlantingPlan.objects.filter(pk=target['id']).exists())
        self.assertFalse(Task.objects.filter(planting_plan_id=target['id']).exists())

    def test_reparented_single_stem_undo_checks_geometry_and_preserves_the_plan(self):
        scene = self.graphic_scene()
        plan = self.create_plan(individual_positions=[{'x_m': 4, 'y_m': 3}]).json()
        stem, = plan['individual_positions']
        move = self.client.post(f"{URL}{plan['id']}/graphic-move/", {
            'scene': scene, 'stem': stem['id'], 'placement_updated_at': plan['updated_at'],
            'point': self.graphic_point(self.bed, 2, 3),
        }, format='json')
        self.assertEqual(move.status_code, 200, move.data)
        reparented, = move.data['plans']
        self.assertEqual((reparented['id'], reparented['bed']), (plan['id'], self.bed.pk))
        undo_url = f"{HISTORY_BATCH_URL}{move.data['undo_batch_id']}/revert/"
        self.bed.length_m = 5
        self.bed.save()
        refused = self.client.post(undo_url)
        self.assertEqual(refused.status_code, 409, refused.data)
        self.assertEqual(refused.data['code'], 'individual_placement_undo_changed')
        self.bed.length_m = 4
        self.bed.save()
        undone = self.client.post(undo_url)
        self.assertEqual(undone.status_code, 200, undone.data)
        restored = self.client.get(f"{URL}{plan['id']}/").json()
        self.assertEqual(restored['parcel'], self.field.pk)
        self.assertEqual(restored['individual_positions'], [stem])

    def test_whole_plan_round_trip_restores_original_bed_rotation_acceptance(self):
        scene = self.graphic_scene()
        original = self.create_plan(
            parcel=None, bed=self.bed.pk, placement_mode='individual_bed',
            individual_positions=[{'x_m': 1, 'y_m': 2}],
        ).json()
        plan = PlantingPlan.objects.get(pk=original['id'])
        actor = get_user_model().objects.create_user(username='rotation-reviewer')
        accepted_at = timezone.now()
        plan.rotation_conflict_accepted_at = accepted_at
        plan.rotation_conflict_accepted_by = actor
        plan.save(update_fields=['rotation_conflict_accepted_at', 'rotation_conflict_accepted_by'])
        move = self.client.post(f'{URL}{plan.pk}/graphic-move/', {
            'scene': scene, 'stem': plan.individual_positions[0]['id'],
            'placement_updated_at': original['updated_at'],
            'point': self.graphic_point(self.field, 5, 6),
        }, format='json')
        self.assertEqual(move.status_code, 200, move.data)

        def check(bed, timestamp, actor_id):
            plan.refresh_from_db()
            self.assertEqual((plan.bed_id, plan.rotation_conflict_accepted_at,
                              plan.rotation_conflict_accepted_by_id), (bed, timestamp, actor_id))

        def revert(batch_id):
            response = self.client.post(f'{HISTORY_BATCH_URL}{batch_id}/revert/')
            self.assertEqual(response.status_code, 200, response.data)
            return response.data['batch_id']

        check(None, None, None)
        undo = revert(move.data['undo_batch_id'])
        check(self.bed.pk, accepted_at, actor.pk)
        redo = revert(undo)
        check(None, None, None)
        actor.delete()
        revert(redo)
        check(self.bed.pk, accepted_at, None)

    def move(self, plan, points, *, version=None, status=200, consolidate=True):
        legacy = {} if consolidate is None else {'consolidate': consolidate}
        response = self.client.post(f"{URL}{plan['id']}/graphic-move/", {
            'scene': self.graphic_scene(), 'placement_updated_at': version or plan['updated_at'],
            'points': points, **legacy,
        }, format='json')
        self.assertEqual(response.status_code, status, response.data)
        return response

    def stem_point(self, stem, parent, x, y):
        return {**self.graphic_point(parent, x, y), 'id': stem['id']}

    def allocate(self, plan, quantity, *, total=None, day=date(2026, 9, 2), area=None):
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.apple, date=day, quantity=total or quantity, unit='kg',
        )
        return HarvestAllocation.objects.create(
            project=self.project, harvest=harvest, planting_plan_id=plan['id'],
            quantity=quantity, harvested_area_sqm=area,
        )

    def checkpoint(self):
        # Fixture rows bypass the REST write paths; record them as a project version.
        record_project_checkpoint(self.project, capture_project_state(self.project))

    def revert(self, batch_id, status=200):
        response = self.client.post(f'{HISTORY_BATCH_URL}{batch_id}/revert/')
        self.assertEqual(response.status_code, status, response.data)
        return response

    def allocation_rows(self, harvest):
        return list(harvest.allocations.order_by('pk').values_list(
            'pk', 'planting_plan_id', 'quantity', 'harvested_area_sqm',
        ))

    def three_plants(self, **changes):
        positions = [{'x_m': 2, 'y_m': y} for y in (4, 9, 14)]
        return self.create_plan(individual_positions=positions, **changes).json()

    def test_subset_move_splits_and_divides_the_harvest_by_plant_count(self):
        original = self.three_plants(
            actual_transplanting_date='2026-04-18', notes='Staked in spring',
        )
        other = self.create_plan(individual_positions=[{'x_m': 8, 'y_m': 4}]).json()
        allocation = self.allocate(original, Decimal('5'), total=Decimal('7'))
        harvest = allocation.harvest
        other_share = HarvestAllocation.objects.create(
            project=self.project, harvest=harvest, planting_plan_id=other['id'], quantity=1,
        )
        plan = PlantingPlan.objects.get(pk=original['id'])
        task = Task.objects.create(project=self.project, planting_plan=plan, season=self.origin,
                                   title='Inspect orchard stakes', due_date=date(2026, 5, 8))
        attachment = NoteAttachment.objects.create(
            project=self.project, planting_plan=plan, image='notes/photo.jpg', caption='Stakes',
        )
        self.checkpoint()
        stem = original['individual_positions'][0]
        moved = self.move(original, [self.stem_point(stem, self.bed, 2, 3)])
        source, split = moved.json()['plans']
        self.assertEqual(moved.data['reassignment'],
                         {'split': True, 'merged': False, 'harvest_shares': True})
        self.assertEqual(moved.data['retired_plans'], [])
        self.assertEqual((source['id'], source['plants_count'], split['plants_count']),
                         (original['id'], 2, 1))
        self.assertEqual(split['individual_positions'], [{'id': stem['id'], 'x_m': 1, 'y_m': 2}])
        self.assertEqual((split['actual_transplanting_date'], split['notes'], split['season']),
                         ('2026-04-18', 'Staked in spring', self.origin.pk))
        before_rows = self.allocation_rows(harvest)
        self.assertEqual([row[1:3] for row in before_rows], [
            (original['id'], Decimal('3.333')), (other['id'], Decimal('1')),
            (split['id'], Decimal('1.667')),
        ])
        self.assertEqual(before_rows[0][0], allocation.pk)
        harvest.refresh_from_db()
        self.assertEqual(harvest.quantity, Decimal('7'))
        other_share.refresh_from_db()
        self.assertEqual(other_share.quantity, Decimal('1'))
        for item in (task, attachment):
            item.refresh_from_db()
            self.assertEqual(item.planting_plan_id, original['id'])
        generated = set(
            Task.objects.filter(planting_plan_id=split['id']).values_list('pk', flat=True)
        )
        self.assertTrue(generated)
        batch = BatchOperation.objects.get(pk=moved.data['undo_batch_id'])
        self.assertEqual(batch.context['harvest_allocation'], 'plant_count')
        self.assertEqual(self.client.get(f"{URL}{split['id']}/").json()['plants_count'], 1)
        demand = self.client.get('/openfarmplanner/api/young-plant-demand/').json()['results']
        self.assertEqual(sum(row['plant_count'] for row in demand), 4)
        detail = self.client.get(f'/openfarmplanner/api/harvests/{harvest.pk}/').json()
        self.assertEqual(sum(Decimal(row['quantity']) for row in detail['allocations']),
                         Decimal('6'))

        undo = self.revert(moved.data['undo_batch_id'])
        self.assertFalse(PlantingPlan.objects.filter(pk=split['id']).exists())
        self.assertEqual(self.allocation_rows(harvest), [
            (allocation.pk, original['id'], Decimal('5'), None),
            (other_share.pk, other['id'], Decimal('1'), None),
        ])
        plan.refresh_from_db()
        self.assertEqual(plan.individual_positions, original['individual_positions'])
        redo = self.revert(undo.data['batch_id'])
        self.assertEqual(self.allocation_rows(harvest), before_rows)
        self.assertEqual(PlantingPlan.objects.get(pk=split['id']).individual_positions,
                         split['individual_positions'])
        self.assertEqual(
            set(Task.objects.filter(planting_plan_id=split['id']).values_list('pk', flat=True)),
            generated,
        )
        task.title = 'New work after redo'
        task.save()
        conflict = self.revert(redo.data['batch_id'], status=409)
        self.assertEqual(conflict.data['code'], 'individual_move_records_changed')
        self.assertTrue(PlantingPlan.objects.filter(pk=split['id']).exists())

    def test_pending_plants_receive_their_share_and_stay_with_the_source(self):
        original = self.create_plan(individual_count=4).json()
        allocation = self.allocate(original, Decimal('4'), area=Decimal('2'))
        self.checkpoint()
        stem = original['individual_positions'][0]
        moved = self.move(original, [self.stem_point(stem, self.bed, 2, 3)])
        source, split = moved.json()['plans']
        self.assertEqual((source['plants_count'], source['pending_plants_count']), (3, 2))
        rows = self.allocation_rows(allocation.harvest)
        self.assertEqual(rows[0], (allocation.pk, source['id'], Decimal('3'), Decimal('1.5')))
        self.assertEqual(rows[1][1:], (split['id'], Decimal('1'), Decimal('0.5')))

    def test_moving_back_merges_into_the_matching_plan_and_undo_restores_both(self):
        original = self.three_plants(actual_transplanting_date='2026-04-18')
        allocation = self.allocate(original, Decimal('5'))
        self.checkpoint()
        stem = original['individual_positions'][0]
        _, split = self.move(original, [self.stem_point(stem, self.bed, 2, 3)]).json()['plans']
        split_tasks = set(
            Task.objects.filter(planting_plan_id=split['id']).values_list('pk', flat=True)
        )
        back = self.move(split, [self.stem_point(stem, self.field, 6, 4)])
        merged, = back.json()['plans']
        self.assertEqual(back.data['reassignment'],
                         {'split': False, 'merged': True, 'harvest_shares': False})
        self.assertEqual(back.data['retired_plans'], [split['id']])
        self.assertEqual((merged['id'], merged['plants_count']), (original['id'], 3))
        self.assertEqual(merged['individual_positions'][-1],
                         {'id': stem['id'], 'x_m': 6, 'y_m': 4})
        self.assertFalse(PlantingPlan.objects.filter(pk=split['id']).exists())
        self.assertFalse(Task.objects.filter(pk__in=split_tasks).exists())
        self.assertEqual(self.allocation_rows(allocation.harvest),
                         [(allocation.pk, original['id'], Decimal('5'), None)])

        undo = self.revert(back.data['undo_batch_id'])
        restored = PlantingPlan.objects.get(pk=split['id'])
        self.assertEqual(restored.individual_positions, split['individual_positions'])
        self.assertEqual(set(restored.tasks.values_list('pk', flat=True)), split_tasks)
        self.assertEqual(
            [row[1:3] for row in self.allocation_rows(allocation.harvest)],
            [(original['id'], Decimal('3.333')), (split['id'], Decimal('1.667'))],
        )
        self.revert(undo.data['batch_id'])
        self.assertFalse(PlantingPlan.objects.filter(pk=split['id']).exists())
        self.assertEqual(PlantingPlan.objects.get(pk=original['id']).individual_total, 3)

    def test_merge_keeps_distinct_harvest_events_and_retires_the_empty_source(self):
        self.graphic_scene()
        target = self.create_plan(
            individual_positions=[{'x_m': 0.5, 'y_m': 0.5}],
            parcel=None, bed=self.bed.pk, placement_mode='individual_bed',
        ).json()
        source = self.create_plan(individual_positions=[{'x_m': 6, 'y_m': 4}]).json()
        own = self.allocate(target, Decimal('2'), day=date(2026, 9, 1))
        moved_share = self.allocate(source, Decimal('3'), day=date(2026, 9, 3))
        self.checkpoint()
        stem, = source['individual_positions']
        response = self.move(source, [self.stem_point(stem, self.bed, 2, 3)])
        merged, = response.json()['plans']
        self.assertEqual((merged['id'], merged['plants_count']), (target['id'], 2))
        self.assertEqual(response.data['retired_plans'], [source['id']])
        self.assertEqual(self.allocation_rows(own.harvest),
                         [(own.pk, target['id'], Decimal('2'), None)])
        rows = self.allocation_rows(moved_share.harvest)
        self.assertEqual([row[1:3] for row in rows], [(target['id'], Decimal('3'))])
        self.revert(response.data['undo_batch_id'])
        self.assertEqual(self.allocation_rows(moved_share.harvest),
                         [(moved_share.pk, source['id'], Decimal('3'), None)])
        self.assertEqual(PlantingPlan.objects.get(pk=target['id']).individual_total, 1)

    def test_user_edited_generated_tasks_are_kept_when_consolidating(self):
        self.graphic_scene()
        CropTaskTemplate.objects.create(
            project=self.project, crop=self.apple, title='Stake the trees',
            description='Two stakes per tree', reference_event='planting', day_offset=0,
        )
        target = self.create_plan(
            individual_positions=[{'x_m': 0.5, 'y_m': 0.5}],
            parcel=None, bed=self.bed.pk, placement_mode='individual_bed',
        ).json()
        source = self.create_plan(individual_positions=[{'x_m': 6, 'y_m': 4}]).json()
        self.checkpoint()
        stem, = source['individual_positions']
        destination = [self.stem_point(stem, self.bed, 2, 3)]
        tasks_url = '/openfarmplanner/api/tasks/'

        def generated(plan, **lookup):
            return Task.objects.get(planting_plan_id=plan['id'], **lookup)

        automatic = generated(source, source_key__endswith=':event:planting')
        from_template = generated(source, origin='template')
        target_task = generated(target, source_key__endswith=':event:planting')
        for task, edit in (
            (automatic, {'description': 'Use the long stakes'}),
            (automatic, {'title': 'Transplant along the fence'}),
            (from_template, {'description': 'Three stakes per tree'}),
            (target_task, {'description': 'Water in well'}),
        ):
            with self.subTest(origin=task.origin, edit=edit, plan=task.planting_plan_id):
                generated_values = {name: getattr(task, name) for name in edit}
                patched = self.client.patch(f'{tasks_url}{task.pk}/', edit, format='json')
                self.assertEqual(patched.status_code, 200, patched.data)
                moved = self.move(self.client.get(f"{URL}{source['id']}/").json(), destination)
                plan, = moved.json()['plans']
                self.assertEqual(moved.data['retired_plans'], [])
                self.assertFalse(moved.data['reassignment']['merged'])
                self.assertEqual((plan['id'], plan['bed']), (source['id'], self.bed.pk))
                task.refresh_from_db()
                self.assertIsNone(task.deleted_at)
                self.assertEqual(PlantingPlan.objects.get(pk=target['id']).individual_total, 1)
                self.revert(moved.data['undo_batch_id'])
                restored = self.client.patch(f'{tasks_url}{task.pk}/', generated_values,
                                             format='json')
                self.assertEqual(restored.status_code, 200, restored.data)

        moved = self.move(self.client.get(f"{URL}{source['id']}/").json(), destination)
        self.assertEqual(moved.data['retired_plans'], [source['id']])
        self.assertEqual(moved.json()['plans'][0]['id'], target['id'])
        self.assertFalse(Task.objects.filter(pk__in=(automatic.pk, from_template.pk)).exists())

    def test_requests_without_consolidate_keep_the_source_plan_for_open_tabs(self):
        """Deprecated shim (#2126): tabs opened before the update never see a plan retired."""
        scene = self.graphic_scene()
        target = self.create_plan(
            individual_positions=[{'x_m': 0.5, 'y_m': 0.5}],
            parcel=None, bed=self.bed.pk, placement_mode='individual_bed',
        ).json()
        source = self.create_plan(individual_positions=[{'x_m': 6, 'y_m': 4}]).json()
        share = self.allocate(source, Decimal('3'))
        self.checkpoint()
        stem, = source['individual_positions']
        point = self.stem_point(stem, self.bed, 2, 3)
        unmoved = [(share.pk, source['id'], Decimal('3'), None)]

        def post(endpoint, plan, flag):
            data = {'scene': scene, 'placement_updated_at': plan['updated_at'],
                    'points': [point], **flag}
            if endpoint == 'graphic-placement':
                data.update(request_id=str(uuid4()), plan=plan['id'])
            response = self.client.post(
                f"{URL}{plan['id']}/graphic-move/" if endpoint == 'graphic-move'
                else f'{URL}graphic-placement/', data, format='json',
            )
            self.assertEqual(response.status_code, 200, response.data)
            return response

        def current():
            return self.client.get(f"{URL}{source['id']}/").json()

        for endpoint in ('graphic-move', 'graphic-placement'):
            with self.subTest(endpoint=endpoint):
                legacy = post(endpoint, current(), {})
                moved, = legacy.json()['plans']
                self.assertEqual(legacy.data['retired_plans'], [])
                self.assertEqual(legacy.data['reassignment'],
                                 {'split': False, 'merged': False, 'harvest_shares': False})
                self.assertEqual((moved['id'], moved['bed'], moved['plants_count']),
                                 (source['id'], self.bed.pk, 1))
                self.assertEqual(PlantingPlan.objects.get(pk=target['id']).individual_total, 1)
                self.assertEqual(self.allocation_rows(share.harvest), unmoved)
                batch = BatchOperation.objects.get(pk=legacy.data['undo_batch_id'])
                self.assertTrue(batch.context['individual_move'])
                undo = self.revert(legacy.data['undo_batch_id'])
                self.assertEqual((current()['parcel'], current()['bed']), (self.field.pk, None))
                redo = self.revert(undo.data['batch_id'])
                self.assertEqual(current()['bed'], self.bed.pk)
                self.revert(redo.data['batch_id'])

                merged = post(endpoint, current(), {'consolidate': True})
                self.assertEqual(merged.data['retired_plans'], [source['id']])
                self.assertEqual(merged.json()['plans'][0]['id'], target['id'])
                self.revert(merged.data['undo_batch_id'])
                self.assertEqual(self.allocation_rows(share.harvest), unmoved)
                self.assertEqual(current()['individual_positions'], source['individual_positions'])

    def test_whole_plan_without_a_compatible_target_keeps_its_id_and_records(self):
        original = self.create_plan(
            individual_positions=[{'x_m': 6, 'y_m': 7}, {'x_m': 7, 'y_m': 8}],
            actual_transplanting_date='2026-04-18',
        ).json()
        plan = PlantingPlan.objects.get(pk=original['id'])
        plan.harvest_occurrence_actuals = {'occurrences': {'2026': {'start_date': '2026-08-11'}}}
        plan.save(update_fields=['harvest_occurrence_actuals', 'updated_at'])
        allocation = self.allocate(original, Decimal('2'))
        loss = CropLoss.objects.create(project=self.project, planting_plan=plan,
                                       date=date(2026, 5, 1), cause='frost', loss_type='total')
        self.checkpoint()
        points = [
            self.stem_point(stem, self.bed, x, y)
            for stem, (x, y) in zip(original['individual_positions'], [(1.5, 2), (2.5, 3)],
                                    strict=True)
        ]
        moved = self.move(original, points, version=plan.updated_at.isoformat())
        target, = moved.json()['plans']
        self.assertEqual(moved.data['reassignment'],
                         {'split': False, 'merged': False, 'harvest_shares': False})
        self.assertEqual((target['id'], target['bed']), (plan.pk, self.bed.pk))
        self.assertEqual(target['actual_transplanting_date'], '2026-04-18')
        for item in (allocation, loss):
            item.refresh_from_db()
            self.assertEqual(item.planting_plan_id, plan.pk)
        self.assertEqual(allocation.quantity, Decimal('2'))
        undone = self.revert(moved.data['undo_batch_id'])
        plan.refresh_from_db()
        self.assertEqual(plan.individual_positions, original['individual_positions'])
        Task.objects.create(project=self.project, planting_plan=plan, title='Inspect stakes')
        stale = self.revert(undone.data['batch_id'], status=409)
        self.assertEqual(stale.data['code'], 'individual_move_records_changed')
        plan.refresh_from_db()
        self.assertEqual(plan.parcel_id, self.field.pk)
        self.assertEqual(
            plan.harvest_occurrence_actuals['occurrences']['2026']['start_date'], '2026-08-11'
        )

    def test_merge_needs_exactly_one_target_without_differing_settings_or_user_records(self):
        self.graphic_scene()
        source = self.create_plan(individual_positions=[{'x_m': 6, 'y_m': 4}]).json()
        bed_plan = {'parcel': None, 'bed': self.bed.pk, 'placement_mode': 'individual_bed'}
        self.create_plan(individual_positions=[{'x_m': 0.5, 'y_m': 0.5}],
                         notes='Different note', **bed_plan)
        self.create_plan(individual_positions=[{'x_m': 1.5, 'y_m': 0.5}],
                         actual_transplanting_date='2026-04-20', **bed_plan)
        stem, = source['individual_positions']
        destination = [self.stem_point(stem, self.bed, 2, 3)]
        separate = self.move(source, destination)
        self.assertFalse(separate.data['reassignment']['merged'])
        self.assertEqual(separate.json()['plans'][0]['id'], source['id'])
        self.revert(separate.data['undo_batch_id'])
        source = self.client.get(f"{URL}{source['id']}/").json()
        matching = [
            self.create_plan(individual_positions=[{'x_m': 0.5, 'y_m': y}], **bed_plan).json()
            for y in (2.5, 3.5)
        ]
        ambiguous = self.move(source, destination)
        self.assertEqual(ambiguous.json()['plans'][0]['id'], source['id'])
        self.revert(ambiguous.data['undo_batch_id'])
        source = self.client.get(f"{URL}{source['id']}/").json()
        Task.objects.create(project=self.project, planting_plan_id=matching[1]['id'],
                            title='Prune these trees', season=self.origin)
        self.checkpoint()
        merged = self.move(source, destination)
        self.assertEqual(merged.json()['plans'][0]['id'], matching[0]['id'])
        self.assertEqual(merged.data['retired_plans'], [source['id']])

    def test_records_that_cannot_follow_a_split_stop_the_move_with_the_record(self):
        original = self.three_plants()
        plan = PlantingPlan.objects.get(pk=original['id'])
        loss = CropLoss.objects.create(project=self.project, planting_plan=plan,
                                       date=date(2026, 5, 1), cause='frost', loss_type='partial',
                                       extent_unit='percent', extent_value=50)
        stem = original['individual_positions'][0]
        destination = [self.stem_point(stem, self.bed, 2, 3)]
        for loss_type, unit, value, status in (
            ('partial', 'percent', 50, 409), ('total', '', None, 409),
            ('partial', 'plants', 3, 409), ('partial', 'plants', 2, 200),
        ):
            with self.subTest(loss_type=loss_type, unit=unit, value=value):
                loss.loss_type, loss.extent_unit, loss.extent_value = loss_type, unit, value
                loss.save()
                self.checkpoint()
                current = self.client.get(f'{URL}{plan.pk}/').json()
                response = self.move(current, destination, status=status)
                if status == 409:
                    self.assertEqual(response.json()['code'], 'individual_split_protected')
                    assessment = response.json()['assessment']
                    self.assertIsNone(assessment['token'])
                    record, = assessment['records']
                    self.assertEqual((record['kind'], record['id'], record['action']),
                                     ('loss', loss.pk, 'lossScope'))
                    self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

    def test_harvest_shares_below_the_stored_precision_stop_the_split(self):
        original = self.three_plants()
        allocation = self.allocate(original, Decimal('0.001'))
        self.checkpoint()
        stem = original['individual_positions'][0]
        response = self.move(original, [self.stem_point(stem, self.bed, 2, 3)], status=409)
        record, = response.json()['assessment']['records']
        self.assertEqual((record['kind'], record['record_id'], record['action']),
                         ('harvest', allocation.harvest_id, 'harvestPrecision'))
        self.assertEqual(self.allocation_rows(allocation.harvest),
                         [(allocation.pk, original['id'], Decimal('0.001'), None)])

    def test_actual_dates_and_manual_tasks_alone_do_not_block_a_split(self):
        data = self.create_plan(actual_transplanting_date='2026-04-18').json()
        plan = PlantingPlan.objects.get(pk=data['id'])
        task = Task.objects.create(project=self.project, planting_plan=plan, field=self.field,
                                   title='Inspect the parcel', season=self.origin)
        self.checkpoint()
        stem = data['individual_positions'][0]
        response = self.move(data, [self.stem_point(stem, self.location, 21, 12)])
        _, split = response.json()['plans']
        self.assertEqual((split['actual_transplanting_date'], split['site']),
                         ('2026-04-18', self.location.pk))
        task.refresh_from_db()
        self.assertEqual((task.planting_plan_id, task.field_id), (plan.pk, self.field.pk))
        self.assertFalse(
            Task.objects.filter(planting_plan_id=split['id'], origin='manual').exists()
        )

    def test_draft_population_changes_with_harvest_shares_need_a_separate_save(self):
        original = self.create_plan(individual_count=4).json()
        self.allocate(original, Decimal('4'))
        self.checkpoint()
        moved, retained = original['individual_positions']
        response = self.client.post(f'{URL}graphic-placement/', {
            'request_id': str(uuid4()), 'scene': self.graphic_scene(), 'plan': original['id'],
            'placement_updated_at': original['updated_at'], 'individual_count': 5,
            'points': [self.stem_point(moved, self.bed, 2, 3)], 'existing_positions': [retained],
        }, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        record, = response.json()['assessment']['records']
        self.assertEqual(record['action'], 'separateEdits')

    def test_move_undo_rejects_a_changed_plan_and_a_changed_harvest(self):
        original = self.create_plan(
            individual_positions=[{'x_m': 2, 'y_m': 4}, {'x_m': 2, 'y_m': 9}],
        ).json()
        allocation = self.allocate(original, Decimal('2'))
        self.checkpoint()
        stem = original['individual_positions'][0]
        moved = self.move(original, [self.stem_point(stem, self.bed, 2, 3)])
        source, split = moved.json()['plans']
        harvest = allocation.harvest
        harvest.note = 'Corrected later'
        harvest.save()
        self.checkpoint()
        refused = self.revert(moved.data['undo_batch_id'], status=409)
        self.assertEqual(refused.data['code'], 'individual_move_records_changed')
        update = self.client.patch(f"{URL}{split['id']}/", {'notes': 'Later'}, format='json')
        self.assertEqual(update.status_code, 200, update.data)
        refused = self.revert(moved.data['undo_batch_id'], status=409)
        self.assertEqual(refused.data['code'], 'individual_placement_undo_changed')
        self.assertEqual(
            [row[1:3] for row in self.allocation_rows(harvest)],
            [(source['id'], Decimal('1')), (split['id'], Decimal('1'))],
        )

    def test_move_rechecks_access_and_destination_availability_before_writing(self):
        scene = self.graphic_scene()
        original = self.create_plan().json()
        plan = PlantingPlan.objects.get(pk=original['id'])
        version = GrowingAreaGeometryVersion
        version.objects.create(project=self.project, bed=self.bed, parent_field=self.field,
                               effective_from=date(2026, 1, 1), state=version.STATE_RETIRED,
                               origin=version.ORIGIN_RETIREMENT)
        payload = {'scene': scene, 'placement_updated_at': original['updated_at'],
                   'stem': original['individual_positions'][0]['id'],
                   'point': self.graphic_point(self.bed, 2, 3)}
        url = f'{URL}{plan.pk}/graphic-move/'
        response = self.client.post(url, payload, format='json')
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'individual_parent_unavailable')
        self.client.force_authenticate(get_user_model().objects.create_user(username='other-farm'))
        self.assertIn(self.client.post(url, payload, format='json').status_code, (403, 404))
        plan.refresh_from_db()
        self.assertEqual(plan.individual_positions, original['individual_positions'])

    def test_count_only_bed_has_unmeasured_capacity_during_occupancy(self):
        self.graphic_scene()
        self.create_plan(
            bed=self.bed.pk, parcel=None, placement_mode='individual_bed',
            individual_positions=[], individual_count=5,
        )
        capacity = calculate_bed_capacity(self.bed, start=date(2026, 5, 1), end=date(2026, 6, 1))
        self.assertTrue(capacity.has_unmeasured_placement)

    def test_graphic_draft_move_preserves_stem_ids_counts_and_retries(self):
        scene = self.graphic_scene()
        original = self.create_plan(individual_count=4).json()
        moved, retained = original['individual_positions']
        destination = {**self.graphic_point(self.bed, 2, 3), 'id': moved['id']}
        data = {
            'request_id': str(uuid4()), 'scene': scene, 'plan': original['id'],
            'placement_updated_at': original['updated_at'],
        }
        url = f'{URL}graphic-placement/'
        for changes in (
            {'points': [destination, destination]},
            {'points': [{**destination, 'id': str(uuid4())}]},
            {'points': [destination], 'existing_positions': [moved, retained]},
        ):
            with self.subTest(changes=changes):
                response = self.client.post(url, {**data, **changes}, format='json')
                self.assertIn(response.status_code, (400, 409), response.data)
                current = self.client.get(f'{URL}{original["id"]}/').json()
                self.assertEqual(current['individual_positions'], [moved, retained])
                self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

        data.update(points=[destination], existing_positions=[retained])
        response = self.client.post(url, data, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        source, target = response.json()['plans']
        self.assertEqual(source['id'], original['id'])
        self.assertEqual(source['individual_positions'], [retained])
        self.assertEqual((source['plants_count'], source['pending_plants_count']), (3, 2))
        self.assertEqual(target['bed'], self.bed.pk)
        self.assertEqual(target['individual_positions'], [{'id': moved['id'], 'x_m': 1, 'y_m': 2}])
        self.assertEqual(target['plants_count'], 1)
        retried = self.client.post(url, data, format='json')
        self.assertEqual(retried.status_code, 200, retried.data)
        keys = ('id', 'individual_positions', 'plants_count', 'pending_plants_count')
        self.assertCountEqual(
            [tuple(plan[key] for key in keys) for plan in retried.json()['plans']],
            [tuple(plan[key] for key in keys) for plan in (source, target)],
        )

    def test_harvest_suggestion_names_the_direct_site(self):
        self.graphic_scene()
        plan = self.create_plan(
            parcel=None, site=self.location.pk, individual_positions=[], individual_count=2,
        ).json()
        response = self.client.get('/openfarmplanner/api/harvests/suggestions/', {
            'crop': self.apple.pk, 'date': '2026-09-01',
        })
        self.assertEqual(response.status_code, 200, response.data)
        suggestion, = response.json()
        self.assertEqual(suggestion['id'], plan['id'])
        self.assertEqual(suggestion['site_name'], self.location.name)

    def test_graphic_rejects_overlapping_geometry_without_writing(self):
        scene = self.graphic_scene()
        other = Field.objects.create(project=self.project, location=self.location,
                                     name='Overlapping parcel', width_m=4, length_m=8)
        scene['footprints'].append({
            'kind': 'field', 'id': other.pk, 'x': 1, 'y': 1, 'width': 4, 'height': 8,
        })
        plan = self.create_plan(actual_transplanting_date='2026-04-18').json()
        stem = plan['individual_positions'][0]
        url = f'{URL}{plan["id"]}/graphic-move/'
        base = {'scene': scene, 'stem': stem['id'], 'placement_updated_at': plan['updated_at']}
        ambiguous = self.client.post(url, {**base, 'point': self.graphic_point(self.bed, 2, 3)},
                                     format='json')
        self.assertEqual(ambiguous.status_code, 409)
        self.assertEqual(ambiguous.json()['code'], 'individual_parent_ambiguous')
        plan_after = self.client.get(f'{URL}{plan["id"]}/').json()
        self.assertEqual(plan_after['individual_positions'], plan['individual_positions'])
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)

    def test_create_and_edit_positions_preserves_ids_and_updates_demand(self):
        created = self.create_plan().json()
        plan_id = created['id']
        old_stems = created['individual_positions']
        self.assertEqual(len({UUID(stem['id']) for stem in old_stems}), 2)
        self.assertIsNone(created['bed'])
        self.assertIsNone(created['area_usage_sqm'])
        self.assertEqual(created['plants_count'], 2)
        self.assertEqual(created['recommended_plant_spacing_m'], 4)
        self.assertEqual(created['recommended_within_row_spacing_m'], 4)
        self.assertEqual(Decimal(created['estimated_canopy_diameter_m']), Decimal('3.50'))
        self.assertEqual(created['clearing_date'], '2038-04-18')

        placement_url = f'{URL}{plan_id}/individual-placement/'
        payload = {
            'individual_positions': [
                {**old_stems[0], 'x_m': 2.75}, {'x_m': 0, 'y_m': 0},
                {'x_m': 12, 'y_m': 20},
            ],
            'estimated_canopy_diameter_m': None, 'placement_updated_at': created['updated_at'],
        }
        response = self.client.patch(placement_url, payload, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        changed = response.json()
        self.assertEqual(changed['plants_count'], 3)
        self.assertIsNone(changed['estimated_canopy_diameter_m'])
        self.assertEqual(changed['individual_positions'][0], {**old_stems[0], 'x_m': 2.75})
        new_ids = [stem['id'] for stem in changed['individual_positions']]
        self.assertNotIn(old_stems[1]['id'], new_ids)
        self.assertEqual(self.client.patch(placement_url, payload, format='json').status_code, 409)

        demand = self.client.get('/openfarmplanner/api/young-plant-demand/').json()['results'][0]
        self.assertEqual(demand['plant_count'], 3)
        self.assertEqual(demand['plans'][0]['field_name'], self.field.name)
        self.assertEqual(demand['plans'][0]['location_name'], self.location.name)

        response = self.client.patch(placement_url, {
            'individual_positions': [], 'placement_updated_at': changed['updated_at'],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.json()['plants_count'], 0)
        empty = self.client.get('/openfarmplanner/api/young-plant-demand/').json()['results'][0]
        self.assertEqual(empty['plant_count'], 0)
        self.assertEqual(PlantingPlan.objects.filter(parcel=self.field).count(), 1)

    def test_within_row_recommendation_does_not_use_row_or_canopy_spacing(self):
        self.apple.distance_within_row_m = None
        self.apple.row_spacing_m = 3
        self.apple.save()
        plan = self.create_plan().json()
        self.assertEqual(plan['recommended_plant_spacing_m'], 3)
        self.assertIsNone(plan['recommended_within_row_spacing_m'])

    def test_within_row_recommendation_applies_variety_inheritance_and_override(self):
        variety = self.variety_inheriting_from_apple()
        inherited = self.create_plan(crop=variety.pk).json()
        self.assertEqual(inherited['recommended_within_row_spacing_m'], 4)
        variety.distance_within_row_m = 1.5
        variety.save()
        overridden = self.client.get(f'{URL}{inherited["id"]}/').json()
        self.assertEqual(overridden['recommended_within_row_spacing_m'], 1.5)

    def test_rejects_foreign_parcel_and_malformed_placement_without_writes(self):
        other = Project.objects.create(name='Other project', slug='other-placements')
        location = Location.objects.create(project=other, name='Other location')
        parcel = Field.objects.create(project=other, location=location, name='Other plot')
        for invalid in (
            {'parcel': parcel.id}, {'bed': self.bed.id}, {'quantity': 12}, {'area_usage_sqm': 10},
            {'placement_mode': 'area'}, {'planting_date': None}, {'individual_positions': []},
            {'individual_positions': [{'x_m': -1, 'y_m': 0}]},
            {'individual_positions': [{'x_m': 12.01, 'y_m': 4}]},
            {'individual_positions': [{'x_m': 'NaN', 'y_m': 5}]},
            {'individual_positions': [{'x_m': 2.1234567, 'y_m': 4}]},
            {'individual_positions': [{'id': str(uuid4()), 'x_m': 2, 'y_m': 4}]},
        ):
            with self.subTest(invalid=invalid):
                result = self.client.post(URL, self.payload(**invalid), format='json')
                self.assertEqual(result.status_code, 400, result.data)
        self.assertFalse(PlantingPlan.objects.exists())

        created = self.create_plan().json()
        for positions in (
            [created['individual_positions'][0]] * 2,
            [{'id': created['individual_positions'][0]['id'], 'x_m': 3}],
        ):
            result = self.client.patch(f"{URL}{created['id']}/individual-placement/", {
                'individual_positions': positions, 'placement_updated_at': created['updated_at'],
            }, format='json')
            self.assertEqual(result.status_code, 400, result.data)
        self.assertEqual(
            PlantingPlan.objects.get(pk=created['id']).individual_positions,
            created['individual_positions'],
        )

    def test_annual_individual_plans_share_a_bed_with_area_plans(self):
        self.bed.width_m, self.bed.length_m = 2, 10
        self.bed.save()
        beans = Crop.objects.create(
            project=self.project, name='Climbing beans', life_cycle='annual',
            growth_duration_days=12, harvest_duration_days=5,
        )
        carrots = self.client.post(URL, {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'planting_date': '2026-04-18',
            'area_usage_sqm': 8,
        }, format='json')
        self.assertEqual(carrots.status_code, 201, carrots.data)
        self.assertEqual(carrots.data['placement_mode'], 'area')
        bed_payload = {
            'crop': beans.pk, 'parcel': None, 'bed': self.bed.pk,
            'placement_mode': 'individual_bed',
        }
        placed = self.create_plan(**bed_payload).json()
        second = self.create_plan(**bed_payload).json()
        direct = self.create_plan(crop=beans.pk, placement_mode='individual_parcel').json()
        self.assertEqual(placed['bed'], self.bed.pk)
        self.assertIsNone(placed['parcel'])
        self.assertIsNone(placed['area_usage_sqm'])
        self.assertIsNone(placed['quantity'])
        self.assertIsNone(placed['clearing_date'])
        self.assertEqual(placed['plants_count'], 2)
        self.assertEqual(placed['parcel_location_id'], self.location.pk)
        self.assertEqual(direct['placement_mode'], 'individual_parcel')
        self.assertIsNone(direct['clearing_date'])
        self.assertTrue(
            {stem['id'] for stem in placed['individual_positions']}.isdisjoint(
                stem['id'] for stem in second['individual_positions']
            )
        )
        results = self.client.get(URL, {'individual_location': self.location.pk}).json()['results']
        self.assertEqual(
            {plan['id'] for plan in results}, {placed['id'], second['id'], direct['id']},
        )
        summaries = self.client.get(URL, {'individual_only': 'true'}).json()['results']
        self.assertEqual(
            {plan['id'] for plan in summaries}, {placed['id'], second['id'], direct['id']},
        )
        self.assertTrue(all('individual_positions' not in plan for plan in summaries))
        detail = self.client.get(f"{URL}{placed['id']}/").json()
        self.assertEqual(detail['field_name'], self.field.name)
        self.assertEqual(detail['location_name'], self.location.name)
        self.assertEqual(detail['bed_name'], self.bed.name)
        demand = self.client.get('/openfarmplanner/api/young-plant-demand/').json()['results']
        beans_demand = next(item for item in demand if item['crop_id'] == beans.pk)
        self.assertEqual(beans_demand['plant_count'], 6)

        capacity = self.client.get(f'{URL}remaining-area/', {
            'bed_id': self.bed.pk, 'start_date': '2026-04-18', 'end_date': '2026-04-22',
        }).json()
        self.assertFalse(capacity['area_capacity_known'])
        self.assertIsNone(capacity['remaining_area_sqm'])
        self.assertEqual(capacity['overlapping_used_area_sqm'], 8.0)
        self.assertEqual(capacity['unallocated_measured_area_sqm'], 12.0)
        fits = self.client.post(URL, {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'planting_date': '2026-04-18',
            'area_usage_sqm': 12,
        }, format='json')
        self.assertEqual(fits.status_code, 201, fits.data)

    def test_undated_existing_placement_stays_editable_but_date_cannot_be_cleared_or_omitted(self):
        created = self.create_plan().json()
        PlantingPlan.objects.filter(pk=created['id']).update(planting_date=None)
        detail = f"{URL}{created['id']}/"
        stems = [{'id': created['individual_positions'][0]['id'], 'x_m': 3, 'y_m': 4}]
        edited = self.client.patch(detail, {
            'individual_positions': stems,
            'placement_updated_at': self.client.get(detail).json()['updated_at'],
        }, format='json')
        self.assertEqual(edited.status_code, 200, edited.data)
        cleared = self.client.patch(detail, {'planting_date': None}, format='json')
        self.assertEqual(cleared.status_code, 400)
        undated_payload = self.payload()
        del undated_payload['planting_date']
        omitted = self.client.post(URL, undated_payload, format='json')
        self.assertEqual(omitted.status_code, 400)

    def test_bed_placement_checks_dimensions_and_preserves_parent_on_updates(self):
        self.bed.width_m, self.bed.length_m = 3, 10
        self.bed.save()
        base = {
            'crop': self.crop.pk, 'parcel': None, 'bed': self.bed.pk,
            'placement_mode': 'individual_bed',
        }
        other_bed = Bed.objects.create(
            project=self.project, field=self.field, name='Unmeasured bed',
        )
        for invalid in (
            {'parcel': self.field.pk}, {'bed': None}, {'bed': other_bed.pk},
            {'placement_mode': 'individual_parcel'},
            {'individual_positions': [{'x_m': 3.01, 'y_m': 4}]},
        ):
            with self.subTest(invalid=invalid):
                result = self.client.post(URL, self.payload(**(base | invalid)), format='json')
                self.assertEqual(result.status_code, 400, result.data)
        self.assertFalse(PlantingPlan.objects.exists())

        placed = self.create_plan(**base).json()
        url = f"{URL}{placed['id']}/"
        for invalid in (
            {'bed': other_bed.pk}, {'placement_mode': 'area'}, {'parcel': self.field.pk},
        ):
            result = self.client.patch(url, invalid, format='json')
            self.assertEqual(result.status_code, 400, result.data)
        dimensions = f'/openfarmplanner/api/beds/{self.bed.pk}/'
        changed = self.client.patch(dimensions, {'length_m': 8.9}, format='json')
        self.assertEqual(changed.status_code, 409, changed.data)
        self.assertEqual(changed.data['code'], 'geometry_preview_required')
        preview = self.correct_geometry('bed', self.bed, length_m=8.9)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertFalse(preview.data['can_confirm'])
        self.assertEqual(
            [conflict['code'] for conflict in preview.data['conflicts']],
            ['geometry_positions_outside'],
        )
        self.bed.refresh_from_db()
        self.assertEqual(self.bed.length_m, 10)
        after = PlantingPlan.objects.get(pk=placed['id'])
        self.assertEqual(after.bed_id, self.bed.pk)
        self.assertEqual(after.individual_positions, placed['individual_positions'])

    def test_parcel_dimension_changes_keep_all_saved_positions_inside(self):
        # The parcel shrinks to 18 m2, so the bed inside it must fit (#2593).
        self.bed.width_m, self.bed.length_m = 1, 1
        self.bed.save()
        created = self.create_plan().json()
        parcel_url = f'/openfarmplanner/api/fields/{self.field.pk}/'
        for dimensions in ({'width_m': 1.99}, {'length_m': 8.99}, {'width_m': None}):
            with self.subTest(dimensions=dimensions):
                result = self.client.patch(parcel_url, dimensions, format='json')
                self.assertEqual(result.status_code, 409, result.data)
                self.assertEqual(result.data['code'], 'geometry_preview_required')
                preview = self.correct_geometry('field', self.field, **dimensions)
                self.assertIn(
                    'geometry_positions_outside',
                    [conflict['code'] for conflict in preview.data['conflicts']],
                )
        self.field.refresh_from_db()
        self.assertEqual((self.field.width_m, self.field.length_m), (12, 20))

        exact_fit = self.confirm_geometry(
            self.correct_geometry('field', self.field, width_m=2, length_m=9),
        )
        self.assertEqual(exact_fit.status_code, 200, exact_fit.data)
        self.field.refresh_from_db()
        self.assertEqual((self.field.width_m, self.field.length_m), (2, 9))
        plan_url = f"{URL}{created['id']}/individual-placement/"
        unchanged = self.client.patch(plan_url, {
            'placement_updated_at': created['updated_at'],
            'individual_positions': created['individual_positions'],
        }, format='json')
        self.assertEqual(unchanged.status_code, 200, unchanged.data)
        self.assertEqual(unchanged.data['individual_positions'], created['individual_positions'])

        removed = self.client.patch(plan_url, {
            'placement_updated_at': unchanged.data['updated_at'], 'individual_positions': [],
        }, format='json')
        self.assertEqual(removed.status_code, 200, removed.data)
        now_unmeasured = self.confirm_geometry(
            self.correct_geometry('field', self.field, width_m=None),
        )
        self.assertEqual(now_unmeasured.status_code, 200, now_unmeasured.data)

    def test_plot_filter_keeps_bed_plans_and_canopy_does_not_reserve_the_bed(self):
        orchard = self.create_plan(estimated_canopy_diameter_m=10).json()
        vegetable = self.client.post(URL, {
            'crop': self.crop.id, 'bed': self.bed.id, 'planting_date': '2026-04-18',
            'area_usage_sqm': 20,
        }, format='json')
        self.assertEqual(vegetable.status_code, 201, vegetable.data)
        self.assertEqual(vegetable.data['harvest_overlaps'], [])
        for query, expected in (
            (f'individual_location={self.location.id}', {orchard['id']}),
            (f'location={self.location.id}', {vegetable.data['id']}),
            (f'field={self.field.id}', {orchard['id'], vegetable.data['id']}),
            (f'bed={self.bed.id}', {vegetable.data['id']}),
        ):
            with self.subTest(query=query):
                result = self.client.get(f'{URL}?{query}').json()['results']
                self.assertEqual({plan['id'] for plan in result}, expected)
        detail = self.client.get(f"{URL}{orchard['id']}/").json()
        self.assertEqual(detail['field_name'], self.field.name)
        self.assertEqual(detail['location_name'], self.location.name)

    def test_plot_suitability_uses_parcel_conditions_and_inherits_from_location(self):
        self.apple.light_requirement, self.apple.water_requirement = ['full_sun'], 'high'
        self.apple.save()
        self.field.light_condition, self.field.soil_moisture = 'shade', 'dry'
        self.field.save()
        self.location.irrigation = 'unavailable'
        self.location.save()

        created = self.create_plan().json()
        detail = self.client.get(f"{URL}{created['id']}/").json()
        [listed] = self.client.get(URL, {'individual_location': self.location.pk}).json()['results']
        light, water = detail['site_suitability_findings']
        self.assertEqual((light['code'], light['light']['source']), ('light_mismatch', 'field'))
        self.assertEqual(
            (water['code'], water['irrigation']['source']), ('water_mismatch', 'location'),
        )
        self.assertEqual(water['soil_moisture']['source'], 'field')
        self.assertEqual(detail['site_suitability_findings'], listed['site_suitability_findings'])

    def test_site_suitability_uses_location_conditions(self):
        self.graphic_scene()
        self.apple.light_requirement, self.apple.water_requirement = ['full_sun'], 'high'
        self.apple.save()
        self.location.light_condition, self.location.soil_moisture = 'shade', 'dry'
        self.location.irrigation = 'unavailable'
        self.location.save()
        plan = self.create_plan(
            parcel=None, site=self.location.pk, individual_positions=[], individual_count=2,
        ).json()
        light, water = plan['site_suitability_findings']
        self.assertEqual((light['code'], light['light']['source']), ('light_mismatch', 'location'))
        self.assertEqual(
            (water['code'], water['irrigation']['source']), ('water_mismatch', 'location'),
        )

    def test_botanical_edit_keeps_an_individual_plan_perennial(self):
        # #2395: the life cycle is information; the plan keeps its stored type.
        created = self.create_plan().json()
        self.assertEqual(created['planning_type'], 'perennial')
        response = self.client.patch(
            f'{CROP_URL}{self.apple.pk}/',
            {'life_cycle': 'annual', 'planning_type': 'single_cycle'}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        detail = self.client.get(f"{URL}{created['id']}/").json()
        self.assertEqual(detail['planning_type'], 'perennial')
        self.assertEqual(detail['individual_positions'], created['individual_positions'])
        self.assertEqual(detail['clearing_date'], created['clearing_date'])

    def test_botanical_edit_keeps_a_location_plan_perennial(self):
        created = self.create_plan(
            parcel=None, site=self.location.pk,
            individual_positions=[], individual_count=2,
        ).json()
        response = self.client.patch(
            f'{CROP_URL}{self.apple.pk}/', {'life_cycle': 'annual'}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.apple.refresh_from_db()
        self.assertEqual(self.apple.planning_type, 'single_cycle')
        plan = PlantingPlan.objects.get(pk=created['id'])
        self.assertEqual(plan.planning_type, 'perennial')
        self.assertIsNotNone(plan.clearing_date)

    def variety_inheriting_from_apple(self):
        species = CropSpecies.objects.create(name='Orchard apple')
        self.apple.crop_species = species
        self.apple.save()
        return Crop.objects.create(
            project=self.project, name=self.apple.name, crop_species=species, variety='Topaz',
        )

    def test_general_crop_edit_does_not_rewrite_the_plans_of_its_varieties(self):
        variety = self.variety_inheriting_from_apple()
        created = self.create_plan(crop=variety.pk).json()
        self.assertEqual(created['planning_type'], 'perennial')
        result = self.client.patch(
            f'{CROP_URL}{self.apple.pk}/', {'planning_type': 'single_cycle'}, format='json',
        )
        self.assertEqual(result.status_code, 200, result.data)
        plan = PlantingPlan.objects.get(pk=created['id'])
        self.assertEqual(plan.planning_type, 'perennial')
        self.assertEqual(plan.clearing_date.isoformat(), created['clearing_date'])

    def test_archiving_the_parent_of_an_individual_plan_keeps_the_plan_perennial(self):
        variety = self.variety_inheriting_from_apple()
        created = self.create_plan(crop=variety.pk).json()
        archived = self.client.delete(f'{CROP_URL}{self.apple.pk}/')
        self.assertEqual(archived.status_code, 204, archived.data)
        plan = PlantingPlan.objects.get(pk=created['id'])
        self.assertEqual(plan.planning_type, 'perennial')
        self.assertEqual(plan.clearing_date.isoformat(), created['clearing_date'])

    def test_carryover_is_the_same_planting_and_can_be_edited_in_the_visible_season(self):
        created = self.create_plan().json()
        plan_id = created['id']
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.later.id)
        visible = self.client.get(f'{URL}?individual_location={self.location.id}').json()['results']
        self.assertEqual([plan['id'] for plan in visible], [plan_id])
        self.assertTrue(visible[0]['carried_over'])
        self.assertEqual(visible[0]['individual_positions'], created['individual_positions'])
        projected = self.client.get(URL, {'individual_only': 'true'}).json()['results']
        self.assertEqual(
            [(plan['id'], plan['plants_count'], plan['carried_over']) for plan in projected],
            [(plan_id, 2, True)],
        )
        unscoped = self.client.get(URL, {'individual_only': 'true'}, HTTP_X_SEASON_ID='')
        self.assertEqual(unscoped.json()['results'], [])
        self.assertTrue(eligible_harvest_plans(
            self.project.id, self.apple.id, date(2027, 8, 29),
        ).filter(id=plan_id).exists())

        response = self.client.patch(f'{URL}{plan_id}/individual-placement/', {
            'estimated_canopy_diameter_m': 4, 'placement_updated_at': created['updated_at'],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.json()['carried_over'])
        result = copy_planting_plans(source_season=self.origin, target_season=self.later)
        self.assertEqual(result, ([], 0, 1, 0))
        self.assertEqual(PlantingPlan.objects.get(id=plan_id).season_id, self.origin.id)

        after_removal = self.make_season(2039)
        self.client.defaults['HTTP_X_SEASON_ID'] = str(after_removal.id)
        after = self.client.get(f'{URL}?individual_location={self.location.id}')
        self.assertEqual(after.json()['results'], [])
        self.assertEqual(self.client.get(URL, {'individual_only': 'true'}).json()['results'], [])
        denied = self.client.patch(f'{URL}{plan_id}/individual-placement/', {
            'estimated_canopy_diameter_m': 5, 'placement_updated_at': response.json()['updated_at'],
        }, format='json')
        self.assertEqual(denied.status_code, 404, denied.data)

    def test_harvest_suggestions_distinguish_two_direct_parcels(self):
        second = Field.objects.create(
            project=self.project, location=self.location, name='South orchard',
            width_m=12, length_m=20,
        )
        first_plan = self.create_plan().json()
        second_plan = self.create_plan(parcel=second.pk).json()
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.later.id)
        response = self.client.get('/openfarmplanner/api/harvests/suggestions/', {
            'crop': self.apple.pk, 'date': '2027-08-29',
        })
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            {(item['id'], item['field_name'], item['bed_name']) for item in response.data},
            {(first_plan['id'], self.field.name, ''), (second_plan['id'], second.name, '')},
        )
        harvests_url = '/openfarmplanner/api/harvests/'
        saved = self.client.post(harvests_url, {
            'crop': self.apple.pk, 'date': '2027-08-29', 'unit': 'kg', 'quantity': 5,
            'allocations': [
                {'planting_plan': first_plan['id'], 'quantity': 2},
                {'planting_plan': second_plan['id'], 'quantity': 3},
            ],
        }, format='json')
        self.assertEqual(saved.status_code, 201, saved.data)
        reopened = self.client.get(f"{harvests_url}{saved.data['id']}/")
        self.assertEqual(reopened.status_code, 200, reopened.data)
        self.assertEqual(
            {item['parcel_name'] for item in reopened.data['allocations']},
            {self.field.name, second.name},
        )

    def test_carried_over_parcel_plan_accepts_tasks_and_matches_field_filter(self):
        plan = self.create_plan().json()
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.later.id)
        url = '/openfarmplanner/api/tasks/'
        created = self.client.post(url, {
            'title': 'Check stems', 'planting_plan': plan['id'], 'due_date': '2027-04-18',
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['season'], self.later.id)
        self.assertIn(self.field.name, created.data['planting_plan_name'])
        filtered = self.client.get(url, {
            'planting_plan': plan['id'], 'field': self.field.id,
        }).json()['results']
        self.assertIn(created.data['id'], {task['id'] for task in filtered})
        explicitly_scoped = self.client.patch(f"{url}{created.data['id']}/", {
            'field': self.field.id,
        }, format='json')
        self.assertEqual(explicitly_scoped.status_code, 200, explicitly_scoped.data)

    def test_rotation_keeps_the_plot_and_renewal_coordinates(self):
        opposite = Field.objects.create(
            project=self.project, location=self.location, name='Other plot',
            width_m=12, length_m=20,
        )
        opposite_bed = Bed.objects.create(
            project=self.project, field=opposite, name='Other bed', width_m=4, length_m=10,
        )
        created = self.client.post('/openfarmplanner/api/parcel-rotation-groups/', {
            'name': 'Rotation', 'parcels': [
                {'id': self.field.id, 'bed_ids': [self.bed.id]},
                {'id': opposite.id, 'bed_ids': [opposite_bed.id]},
            ],
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        self.bed.width_m, self.bed.length_m = 3, 10
        self.bed.save()
        orchard = self.create_plan(clearing_date='2026-12-31').json()
        plants = self.create_plan(
            crop=self.crop.pk, parcel=None, bed=self.bed.pk, placement_mode='individual_bed',
        ).json()
        annual = PlantingPlan.objects.create(
            project=self.project, season=self.origin, crop=self.crop, bed=self.bed,
            planting_date=date(2026, 5, 1), area_usage_sqm=5,
        )
        pairs, _, continuing, _ = build_planting_plan_copies(
            source_season=self.origin, target_season=self.later,
        )
        preview = preview_parcel_rotation(
            self.origin, self.later, pairs, preceding=True, requested=True,
            continuing_count=continuing,
        ).summary
        self.assertTrue(preview['enabled'])
        self.assertEqual(len(preview['moves']), 2)
        position_move = next(
            move for move in preview['moves'] if move['source_plan_id'] == plants['id']
        )
        self.assertIsNone(position_move['new_area_sqm'])
        self.assertEqual(position_move['new_plant_count'], 2)

        opposite_bed.width_m = 1
        opposite_bed.save()
        incompatible = preview_parcel_rotation(
            self.origin, self.later, pairs, preceding=True, requested=True,
            continuing_count=continuing,
        ).summary
        self.assertFalse(incompatible['available'])
        issue_codes = {issue['code'] for issue in incompatible['issues']}
        self.assertIn('bed_placement_incompatible', issue_codes)
        api = f'/openfarmplanner/api/seasons/{self.later.pk}/copy-from/'
        rejected = self.client.post(api, {
            'source_season_id': self.origin.pk, 'rotate_parcels': True,
            'parcel_rotation_fingerprint': preview['fingerprint'],
        }, format='json')
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertFalse(PlantingPlan.objects.filter(season=self.later).exists())
        opposite_bed.width_m = 4
        opposite_bed.save()

        # A direct parcel bypasses rotation but is still copied into the target season.
        PlantingPlan.objects.filter(pk=orchard['id']).update(individual_count=4)
        rejected = self.client.post(api, {
            'source_season_id': self.origin.pk, 'rotate_parcels': True,
            'parcel_rotation_fingerprint': preview['fingerprint'],
        }, format='json')
        self.assertEqual(rejected.status_code, 409, rejected.data)
        pairs, _, continuing, _ = build_planting_plan_copies(
            source_season=self.origin, target_season=self.later,
        )
        current = preview_parcel_rotation(
            self.origin, self.later, pairs, preceding=True, requested=True,
            continuing_count=continuing,
        ).summary

        copies, _, _, _ = copy_planting_plans(
            source_season=self.origin, target_season=self.later,
            parcel_rotation_fingerprint=current['fingerprint'],
        )
        by_source = {plan.copied_from_plan_id: plan for plan in copies}
        self.assertEqual(by_source[annual.id].bed_id, opposite_bed.id)
        copied_bed_placement = by_source[plants['id']]
        self.assertEqual(copied_bed_placement.placement_mode, 'individual_bed')
        self.assertEqual(copied_bed_placement.bed_id, opposite_bed.pk)
        self.assertIsNone(copied_bed_placement.area_usage_sqm)
        self.assertEqual(
            PlantingPlan.objects.get(pk=plants['id']).individual_positions,
            plants['individual_positions'],
        )
        for before, after in zip(
            plants['individual_positions'], copied_bed_placement.individual_positions, strict=True,
        ):
            self.assertNotEqual(before['id'], after['id'])
            self.assertEqual((before['x_m'], before['y_m']), (after['x_m'], after['y_m']))
        trees = by_source[orchard['id']]
        self.assertEqual(trees.parcel_id, self.field.id)
        self.assertIsNone(trees.bed_id)
        self.assertEqual(trees.individual_total, 4)
        compared = zip(orchard['individual_positions'], trees.individual_positions, strict=True)
        for before, after in compared:
            self.assertNotEqual(before['id'], after['id'])
            self.assertEqual((before['x_m'], before['y_m']), (after['x_m'], after['y_m']))

    def test_seed_rate_per_plant_uses_confirmed_positions(self):
        self.apple.cultivation_types = ['pre_cultivation']
        self.apple.seed_rate_pre_cultivation_value = 2
        self.apple.seed_rate_pre_cultivation_unit = 'seeds_per_plant'
        plan = PlantingPlan(
            crop=self.apple, parcel=self.field, cultivation_type='pre_cultivation', quantity=999,
            individual_positions=[{'x_m': 1, 'y_m': 1}, {'x_m': 2, 'y_m': 2}],
        )
        self.assertEqual(compute_plan_requirement(plan).value, Decimal(4))
        plan.individual_positions = []
        self.assertEqual(compute_plan_requirement(plan).value, Decimal(0))
