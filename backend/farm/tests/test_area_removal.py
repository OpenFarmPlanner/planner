"""Checked removal of one or several growing areas from Graphic (#1637)."""
from datetime import date, timedelta
from decimal import Decimal
from tempfile import TemporaryDirectory
from typing import Any
from unittest.mock import patch
from uuid import uuid4

from django.core import signing
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.response import Response

from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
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
from farm.services.area_removal import TOKEN_SALT
from farm.services.crop_inheritance import GeneralCropIdentityConflict, lock_crop_project
from farm.services.growing_area_geometry import geometry_creation_season, resolve_geometry
from farm.tests.api_base import ProjectApiTestCase

Version = GrowingAreaGeometryVersion
PREVIEW_URL = '/openfarmplanner/api/growing-area-removal/preview/'
CONFIRM_URL = '/openfarmplanner/api/growing-area-removal/confirm/'
CONFIRM_GROUP_URL = '/openfarmplanner/api/growing-area-removal/confirm-group/'
HISTORY_BATCH_URL = '/openfarmplanner/api/history/batch/'
NEXT_YEAR = date.today().year + 1


class AreaRemovalTestCase(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.next_season = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR, 1, 1),
            end_date=date(NEXT_YEAR, 12, 31),
        )
        self.crop_ = Crop.objects.create(
            name='Salat', project=self.project, growth_duration_days=60, harvest_duration_days=10,
        )
        self.other = Bed.objects.create(
            name='Zweitbeet', field=self.field, project=self.project, length_m=4, width_m=1,
        )

    def plan(self, bed: Bed, start: date, end: date) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project, crop=self.crop_, bed=bed, planting_date=start,
            harvest_date=end - timedelta(days=5), harvest_end_date=end,
            area_usage_sqm=Decimal('2'),
        )

    def preview(self, kind: str, ids: list[int], season: Season | None = None, **extra):
        body = {'kind': kind, 'ids': ids, 'season': (season or self.next_season).pk, **extra}
        return self.client.post(PREVIEW_URL, body, format='json')

    def confirm(self, preview, request_id=None, **extra):
        return self.client.post(CONFIRM_URL, {
            'token': preview.data['token'], 'request_id': str(request_id or uuid4()), **extra,
        }, format='json')

    def undo(self):
        batch = BatchOperation.objects.get(
            project=self.project, operation_type=BatchOperation.TYPE_AREA_REMOVAL,
        )
        return self.client.post(f'/openfarmplanner/api/history/batch/{batch.pk}/revert/')


class UnusedAreaRemovalTest(AreaRemovalTestCase):
    def test_unplaced_direct_plans_require_relocation_from_retired_parcels_and_sites(self):
        Location.objects.create(project=self.project, name='Spare site')
        for kind, parent, lookup in (
            ('field', self.field, 'parcel'), ('location', self.location, 'site'),
        ):
            with self.subTest(kind=kind):
                plan = PlantingPlan.objects.create(
                    project=self.project, crop=self.crop_, season=self.next_season,
                    planting_date=self.next_season.start_date + timedelta(days=20),
                    direct_area=True, area_usage_sqm=5, **{lookup: parent},
                )
                preview = self.preview(kind, [parent.pk], resolution='keep')
                self.assertEqual(preview.status_code, 200, preview.data)
                self.assertFalse(preview.data['can_confirm'])
                self.assertIn('area_removal_move_entries', [
                    conflict['code'] for conflict in preview.data['conflicts']
                ])
                self.assertIsNone(preview.data['token'])
                plan.refresh_from_db()
                self.assertEqual(getattr(plan, f'{lookup}_id'), parent.pk)
                plan.delete()

    def test_setup_in_an_earlier_non_calendar_season_keeps_its_area_and_geometry(self):
        earlier = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 3, 10),
            end_date=date(NEXT_YEAR - 1, 11, 12),
        )
        with geometry_creation_season(earlier):
            bed = Bed.objects.create(
                project=self.project, field=self.field, name='Frühes Beet', length_m=4, width_m=1,
            )
        version_facts = Version.objects.filter(bed=bed).values_list(
            'id', 'revision', 'effective_from', 'state',
        )
        versions = list(version_facts)

        removal = self.preview('bed', [bed.pk], self.next_season)
        self.assertTrue(removal.data['can_confirm'])
        self.assertEqual(removal.data['targets'][0]['outcome'], 'retire')
        saved = self.confirm(removal)
        self.assertEqual((saved.status_code, saved.data['season']), (200, self.next_season.pk))
        self.assertEqual(resolve_geometry(
            self.project, earlier.start_date, beds=[bed.pk],
        ).get('bed', bed.pk).status, 'active')
        self.assertEqual(resolve_geometry(
            self.project, self.next_season.start_date, beds=[bed.pk],
        ).get('bed', bed.pk).status, 'retired')
        self.assertEqual(self.undo().status_code, 200)
        self.assertEqual(list(version_facts.all()), versions)

    def test_unused_future_setup_cannot_be_removed_or_edited_in_an_earlier_season(self):
        earlier = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 2, 1),
            end_date=date(NEXT_YEAR - 1, 11, 20),
        )
        with geometry_creation_season(self.next_season):
            bed = Bed.objects.create(project=self.project, field=self.field, name='Zukunftsbeet')

        preview = self.preview('bed', [bed.pk], earlier)
        self.assertEqual(preview.status_code, 200)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['token'])
        self.assertEqual(
            preview.data['conflicts'][0]['code'], 'geometry_retirement_before_creation',
        )
        self.assertEqual(preview.data['suggested_season']['id'], self.next_season.pk)

        url = f'/openfarmplanner/api/beds/{bed.pk}/'
        earlier_scope = {'HTTP_X_SEASON_ID': str(earlier.pk)}
        self.assertEqual(self.client.delete(url, **earlier_scope).status_code, 409)
        edited = self.client.patch(url, {'name': 'Zu früh'}, format='json', **earlier_scope)
        self.assertEqual(
            (edited.status_code, edited.data['code']), (409, 'geometry_area_unavailable'),
        )
        bed.refresh_from_db()
        self.assertEqual(bed.name, 'Zukunftsbeet')

        eligible = self.preview('bed', [bed.pk], self.next_season)
        self.assertTrue(eligible.data['can_confirm'])
        self.assertEqual(eligible.data['targets'][0]['outcome'], 'delete')

    def test_several_unused_beds_are_deleted_and_undo_restores_ids_layouts_and_geometry(self):
        BedLayout.objects.create(
            bed=self.bed, location=self.location, project=self.project, x=12, y=34,
        )
        versions_before = sorted(Version.objects.filter(
            project=self.project, bed__in=[self.bed, self.other],
        ).values_list('pk', 'bed_id', 'effective_from'))
        preview = self.preview('bed', [self.bed.pk, self.other.pk])
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertTrue(preview.data['can_confirm'])
        outcomes = [item['outcome'] for item in preview.data['targets']]
        self.assertEqual(outcomes, ['delete', 'delete'])

        response = self.confirm(preview)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(Bed.objects.filter(pk__in=[self.bed.pk, self.other.pk]).exists())
        self.assertEqual(response.data['count'], 2)
        self.assertEqual([target['id'] for target in response.data['targets']], [
            self.bed.pk, self.other.pk,
        ])
        self.assertEqual(
            response.data['batch_id'],
            BatchOperation.objects.get(operation_type=BatchOperation.TYPE_AREA_REMOVAL).pk,
        )

        undo = self.undo()
        self.assertEqual(undo.status_code, 200, undo.data)
        self.assertNotIn('batch_id', undo.data)
        self.assertEqual(Bed.objects.filter(pk__in=[self.bed.pk, self.other.pk]).count(), 2)
        layout = BedLayout.objects.get(bed_id=self.bed.pk)
        self.assertEqual((layout.x, layout.y), (12, 34))
        versions_after = sorted(Version.objects.filter(
            project=self.project, bed_id__in=[self.bed.pk, self.other.pk],
        ).values_list('pk', 'bed_id', 'effective_from'))
        self.assertEqual(versions_after, versions_before)

    def test_an_unused_parcel_takes_its_beds_and_comes_back_with_them(self):
        preview = self.preview('field', [self.field.pk])
        target = preview.data['targets'][0]
        self.assertEqual(target['outcome'], 'delete')
        self.assertEqual(target['descendants'], {'field': 0, 'bed': 2})
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertFalse(Field.objects.filter(pk=self.field.pk).exists())
        self.assertEqual(self.undo().status_code, 200)
        self.assertEqual(Bed.objects.filter(field_id=self.field.pk).count(), 2)
        self.assertEqual(self.undo().status_code, 409)

    def test_the_last_location_is_never_removed(self):
        Location.objects.filter(project=self.project).exclude(pk=self.location.pk).delete()
        preview = self.preview('location', [self.location.pk])
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['token'])
        self.assertIn('area_last_location', [item['code'] for item in preview.data['conflicts']])
        with patch(
            'farm.structure.views.lock_crop_project', wraps=lock_crop_project,
        ) as project_lock:
            deleted = self.client.delete(f'/openfarmplanner/api/locations/{self.location.pk}/')
        project_lock.assert_called_once_with(self.project.pk)
        self.assertEqual((deleted.status_code, deleted.data['code']), (409, 'area_last_location'))
        self.assertTrue(Location.objects.filter(pk=self.location.pk).exists())


class UsedAreaRemovalTest(AreaRemovalTestCase):
    def test_a_used_bed_is_retired_from_the_season_and_undo_makes_it_available(self):
        self.plan(self.bed, date(NEXT_YEAR - 1, 5, 1), date(NEXT_YEAR - 1, 8, 1))
        preview = self.preview('bed', [self.bed.pk])
        self.assertEqual(preview.data['targets'][0]['outcome'], 'retire')
        self.assertEqual(preview.data['targets'][0]['effective_from'], date(NEXT_YEAR, 1, 1))
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertTrue(Bed.objects.filter(pk=self.bed.pk).exists())
        later = resolve_geometry(self.project, date(NEXT_YEAR, 3, 1), beds=[self.bed.pk])
        self.assertEqual(later.get('bed', self.bed.pk).status, 'retired')

        self.assertEqual(self.undo().status_code, 200)
        later = resolve_geometry(self.project, date(NEXT_YEAR, 3, 1), beds=[self.bed.pk])
        self.assertEqual(later.get('bed', self.bed.pk).status, 'active')

    def test_a_mixed_set_deletes_unused_and_retires_used_beds_in_one_undoable_step(self):
        self.plan(self.bed, date(NEXT_YEAR - 1, 5, 1), date(NEXT_YEAR - 1, 8, 1))
        preview = self.preview('bed', [self.other.pk, self.bed.pk])
        outcomes = [item['outcome'] for item in preview.data['targets']]
        self.assertEqual(outcomes, ['delete', 'retire'])
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
        removals = BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_AREA_REMOVAL,
        )
        self.assertEqual(removals.count(), 1)

        self.assertEqual(self.undo().status_code, 200)
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())
        later = resolve_geometry(
            self.project, date(NEXT_YEAR, 3, 1), beds=[self.bed.pk, self.other.pk],
        )
        self.assertEqual(later.get('bed', self.bed.pk).status, 'active')
        self.assertEqual(later.get('bed', self.other.pk).status, 'active')
        self.assertEqual(self.undo().status_code, 409)

    def test_a_new_task_in_the_retired_season_blocks_undo_of_the_whole_removal(self):
        self.plan(self.bed, date(NEXT_YEAR - 1, 5, 1), date(NEXT_YEAR - 1, 8, 1))
        unused = Field.objects.create(project=self.project, location=self.location, name='Unused')
        preview = self.preview('field', [self.field.pk, unused.pk])
        self.assertEqual(self.confirm(preview).status_code, 200)
        task = Task.objects.create(
            project=self.project, field=self.field, title='Prepare irrigation',
            due_date=self.next_season.start_date, season=self.next_season,
        )
        retired = Version.objects.filter(field=self.field, state=Version.STATE_RETIRED)

        rejected = self.undo()
        self.assertEqual((rejected.status_code, rejected.data['code']), (
            409, 'geometry_undo_changed',
        ))
        self.assertFalse(Field.objects.filter(pk=unused.pk).exists())
        self.assertTrue(retired.exists())
        task.refresh_from_db()
        self.assertEqual(task.field_id, self.field.pk)

        earlier = self.next_season.start_date - timedelta(days=1)
        task.due_date = earlier
        task.save(update_fields=['due_date'])
        self.assertEqual(self.undo().status_code, 200)
        self.assertTrue(Field.objects.filter(pk=unused.pk).exists())
        self.assertFalse(retired.exists())
        task.refresh_from_db()
        self.assertEqual((task.field_id, task.due_date), (self.field.pk, earlier))

    def test_one_blocked_target_blocks_the_whole_set(self):
        self.plan(self.bed, date(NEXT_YEAR, 4, 1), date(NEXT_YEAR, 7, 1))
        preview = self.preview('bed', [self.other.pk, self.bed.pk])
        self.assertFalse(preview.data['can_confirm'])
        self.assertEqual(
            {item['area_id'] for item in preview.data['conflicts']}, {self.bed.pk},
        )
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())


class HistoricalParentRemovalTest(AreaRemovalTestCase):
    def setUp(self):
        super().setUp()
        self.destination = Location.objects.create(project=self.project, name='Neuer Standort')
        self.prior_season = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 1, 1),
            end_date=date(NEXT_YEAR - 1, 12, 31),
        )
        self.move_date = date(NEXT_YEAR - 1, 7, 1)

    def move_bed(self):
        destination = Field.objects.create(
            project=self.project, location=self.destination, name='Neue Parzelle',
        )
        Version.objects.filter(project=self.project).update(
            effective_from=self.prior_season.start_date - timedelta(days=1),
        )
        setup = Version.objects.get(bed=self.bed)
        Version.objects.create(
            project=self.project, bed=self.bed, parent_field=destination,
            effective_from=self.move_date, origin=Version.ORIGIN_PHYSICAL_CHANGE,
        )
        Bed.objects.filter(pk=self.bed.pk).update(field=destination)
        return setup, destination

    def check_removal_keeps_parent(self, kind, parent):
        response = self.client.delete(
            f'/openfarmplanner/api/{kind}s/{parent.pk}/',
            HTTP_X_SEASON_ID=str(self.next_season.pk),
        )
        self.assertEqual((response.status_code, response.data['code']), (409, 'area_in_use'))
        early = self.preview(kind, [parent.pk], self.prior_season)
        self.assertEqual(early.status_code, 200, early.data)
        self.assertFalse(early.data['can_confirm'])
        self.assertEqual(early.data['conflicts'][0]['code'], 'geometry_retirement_recorded_parent')
        self.assertEqual(early.data['suggested_season']['id'], self.next_season.pk)

        later = self.preview(kind, [parent.pk])
        self.assertTrue(later.data['can_confirm'], later.data)
        self.assertEqual(later.data['targets'][0]['outcome'], 'retire')
        confirmed = self.confirm(later)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertTrue(type(parent).objects.filter(pk=parent.pk).exists())

    def test_a_parcel_is_retired_only_after_its_former_bed_moves(self):
        setup, destination = self.move_bed()
        self.check_removal_keeps_parent('field', self.field)
        setup.refresh_from_db()
        self.assertEqual((setup.parent_field_id, setup.superseded), (self.field.pk, False))
        latest = resolve_geometry(self.project, self.next_season.start_date, beds=[self.bed.pk])
        entry = latest.get('bed', self.bed.pk)
        self.assertEqual((entry.parent_id, entry.assignable), (destination.pk, True))
        self.assertEqual(self.undo().status_code, 200)
        self.assertTrue(Version.objects.filter(pk=setup.pk, parent_field=self.field).exists())

    def test_a_location_keeps_a_parcel_referenced_by_a_bed_that_moved(self):
        setup, destination = self.move_bed()
        self.check_removal_keeps_parent('location', self.location)
        self.assertTrue(Version.objects.filter(pk=setup.pk, parent_field=self.field).exists())
        self.assertTrue(Field.objects.filter(pk=destination.pk, location=self.destination).exists())

    def test_a_location_keeps_the_setup_of_a_parcel_that_moved(self):
        Version.objects.filter(project=self.project).update(
            effective_from=self.prior_season.start_date - timedelta(days=1),
        )
        setup = Version.objects.get(field=self.field)
        Version.objects.create(
            project=self.project, field=self.field, parent_location=self.destination,
            effective_from=self.move_date, origin=Version.ORIGIN_PHYSICAL_CHANGE,
        )
        Field.objects.filter(pk=self.field.pk).update(location=self.destination)
        self.check_removal_keeps_parent('location', self.location)
        self.assertTrue(Version.objects.filter(pk=setup.pk, parent_location=self.location).exists())


class RemovalChronologyTest(AreaRemovalTestCase):
    """Removal never asks for a measurement correction (#1774)."""

    def setUp(self):
        super().setUp()
        today = date.today()
        # The areas were created without a season: first recorded today.
        self.this_season = Season.objects.create(
            project=self.project, start_date=date(today.year, 1, 1),
            end_date=date(today.year, 12, 31),
        )

    def codes(self, preview):
        return [item['code'] for item in preview.data['conflicts']]

    def test_an_unused_bed_first_recorded_after_the_season_start_is_deleted(self):
        preview = self.preview('bed', [self.other.pk], self.this_season)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(preview.data['targets'][0]['outcome'], 'delete')
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.undo().status_code, 200)
        self.assertTrue(Version.objects.filter(bed_id=self.other.pk).exists())

    def test_a_late_observation_in_the_same_season_does_not_block_safe_removal(self):
        plan = self.plan(self.bed, date(NEXT_YEAR - 2, 5, 1), date(NEXT_YEAR - 2, 8, 1))
        season = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 2, 10, 1),
            end_date=date(NEXT_YEAR - 1, 9, 30),
        )
        observed = date(NEXT_YEAR - 2, 11, 6)
        Version.objects.filter(bed=self.bed).update(effective_from=observed)
        versions_before = list(Version.objects.filter(bed=self.bed).values())
        preview = self.preview('bed', [self.bed.pk], season)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(list(Version.objects.filter(bed=self.bed).values()), versions_before)
        confirmed = self.confirm(preview)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        preserved = Version.objects.values().get(pk=versions_before[0]['id'])
        self.assertEqual(preserved, {**versions_before[0], 'superseded': True})
        for day, expected in (
            (season.start_date - timedelta(days=1), 'unknown'),
            (season.start_date, 'retired'), (observed + timedelta(days=1), 'retired'),
        ):
            state = resolve_geometry(self.project, day, beds=[self.bed.pk]).get('bed', self.bed.pk)
            self.assertEqual(state.status, expected)
        plan.refresh_from_db()
        self.assertEqual(plan.bed_id, self.bed.pk)
        self.assertEqual(plan.area_usage_sqm, Decimal('2'))
        self.assertEqual(self.undo().status_code, 200)
        self.assertEqual(list(Version.objects.filter(bed=self.bed).values()), versions_before)

    def test_a_parcel_removal_keeps_its_beds_late_observations(self):
        self.plan(self.bed, date(NEXT_YEAR - 2, 5, 1), date(NEXT_YEAR - 2, 8, 1))
        preview = self.preview('field', [self.field.pk], self.this_season)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertEqual(Version.objects.filter(
            bed__in=[self.bed.pk, self.other.pk], superseded=True,
        ).count(), 2)
        self.assertEqual(self.undo().status_code, 200)
        self.assertFalse(Version.objects.filter(
            bed__in=[self.bed.pk, self.other.pk], superseded=True,
        ).exists())

    def test_a_recorded_harvest_after_the_planned_interval_protects_the_season(self):
        plan = self.plan(self.bed, date(NEXT_YEAR - 2, 5, 1), date(NEXT_YEAR - 2, 8, 1))
        stale = self.preview('field', [self.field.pk], self.this_season)
        self.assertTrue(stale.data['can_confirm'], stale.data)
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.crop_, date=date.today(),
            quantity=Decimal('2'), unit='kg',
        )
        HarvestAllocation.objects.create(
            project=self.project, planting_plan=plan, harvest=harvest, quantity=Decimal('2'),
        )
        preview = self.preview('field', [self.field.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_recorded_use'])
        self.assertEqual(preview.data['suggested_season']['id'], self.next_season.pk)
        self.assertIsNone(preview.data['token'])
        rejected = self.confirm(stale)
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual(rejected.data['code'], 'geometry_preview_stale')
        self.assertFalse(Version.objects.filter(superseded=True).exists())
        self.assertEqual(HarvestAllocation.objects.get(harvest=harvest).planting_plan_id, plan.pk)

    def test_a_completed_parcel_task_also_protects_the_season(self):
        task = Task.objects.create(
            project=self.project, field=self.field, title='Hoeing completed',
            due_date=self.this_season.start_date - timedelta(days=1), status='pending',
        )
        before = self.preview('field', [self.field.pk], self.this_season)
        self.assertTrue(before.data['can_confirm'], before.data)
        task.status = 'completed'
        task.save(update_fields=['status', 'updated_at'])
        preview = self.preview('field', [self.field.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_recorded_use'])
        self.assertEqual(preview.data['suggested_season']['id'], self.next_season.pk)
        self.assertEqual(preview.data['conflicts'][0]['tasks'][0]['id'], task.pk)
        self.assertTrue(preview.data['conflicts'][0]['tasks'][0]['linkable'])

    def test_recorded_plan_preview_keeps_the_exact_plan_and_its_source_season(self):
        plan = self.plan(
            self.bed, date.today() - timedelta(days=1), date.today() + timedelta(days=70),
        )
        PlantingPlan.objects.filter(pk=plan.pk).update(
            season=self.this_season, actual_sowing_date=date.today(),
        )
        preview = self.preview('bed', [self.bed.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_recorded_use'])
        self.assertFalse(preview.data['can_confirm'])
        affected = preview.data['targets'][0]['affected_plans']['results'][0]
        self.assertEqual(affected['id'], plan.pk)
        self.assertTrue(affected['linkable'])
        self.assertEqual(affected['season']['id'], self.this_season.pk)
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk, bed=self.bed).exists())

    def test_a_continuing_plan_moves_the_suggestion_past_it(self):
        after_next = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR + 1, 1, 1),
            end_date=date(NEXT_YEAR + 1, 12, 31),
        )
        plan = self.plan(self.bed, date(NEXT_YEAR, 4, 1), date(NEXT_YEAR, 7, 1))
        preview = self.preview('bed', [self.bed.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_plans'])
        self.assertEqual(preview.data['suggested_season']['id'], after_next.pk)
        affected = preview.data['targets'][0]['affected_plans']
        self.assertEqual(affected['count'], 1)
        self.assertEqual(affected['results'][0]['id'], plan.pk)
        self.assertIn(self.crop_.name, affected['results'][0]['label'])

    def test_an_undated_future_draft_is_named_without_detaching_it(self):
        plan = PlantingPlan.objects.create(
            project=self.project, bed=self.bed, crop=self.crop_, season=self.next_season,
        )
        preview = self.preview('bed', [self.bed.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_plans'])
        affected = preview.data['targets'][0]['affected_plans']['results'][0]
        self.assertEqual(affected['id'], plan.pk)
        self.assertTrue(affected['linkable'])
        self.assertEqual(affected['season']['id'], self.next_season.pk)
        self.assertIsNone(preview.data['token'])
        plan.refresh_from_db()
        self.assertEqual(plan.bed_id, self.bed.pk)

    def test_explicit_origin_can_be_used_only_for_a_plan_in_the_active_project(self):
        plan = PlantingPlan.objects.create(
            project=self.project, bed=self.bed, crop=self.crop_, season=self.next_season,
        )
        other_project = Project.objects.create(name='Restricted', slug='restricted-memberless')
        path = f'/openfarmplanner/api/planting-plans/{plan.pk}/'
        origin = str(self.next_season.pk)
        wrong_season = self.client.delete(path, HTTP_X_SEASON_ID=str(self.this_season.pk))
        self.assertEqual(wrong_season.status_code, 404)
        self.assertEqual(self.client.delete(
            path, HTTP_X_PROJECT_ID=str(other_project.pk), HTTP_X_SEASON_ID=origin,
        ).status_code, 403)
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk).exists())
        self.assertEqual(self.client.delete(path, HTTP_X_SEASON_ID=origin).status_code, 204)
        self.assertTrue(EntityRevision.objects.filter(
            project=self.project, entity_type='planting_plan', object_id=plan.pk,
            action=EntityRevision.ACTION_DELETED,
        ).exists())

    def test_a_completed_earlier_plan_is_not_offered_for_removal_or_reassignment(self):
        start = self.this_season.start_date
        plan = self.plan(self.bed, start - timedelta(days=10), start + timedelta(days=30))
        PlantingPlan.objects.filter(pk=plan.pk).update(
            actual_sowing_date=start - timedelta(days=10),
            recorded_harvest_end_date=start - timedelta(days=1),
        )
        preview = self.preview('bed', [self.bed.pk], self.this_season)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(preview.data['targets'][0]['affected_plans']['count'], 0)
        self.assertEqual(self.confirm(preview).status_code, 200)
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk, bed=self.bed).exists())

    def test_a_scheduled_task_is_named_and_cannot_be_removed_implicitly(self):
        task = Task.objects.create(
            project=self.project, field=self.field, title='Prepare the north beds',
            due_date=self.this_season.start_date + timedelta(days=2),
        )
        preview = self.preview('field', [self.field.pk], self.this_season)
        self.assertEqual(self.codes(preview), ['geometry_retirement_pending_tasks'])
        self.assertEqual(
            preview.data['conflicts'][0]['tasks'], [{
                'id': task.pk, 'title': task.title, 'linkable': True, 'season': None,
                'due_date': task.due_date, 'origin': task.origin, 'source_key': task.source_key,
            }],
        )
        self.assertEqual(preview.data['suggested_season']['id'], self.next_season.pk)
        self.assertIsNone(preview.data['token'])
        task.refresh_from_db()
        self.assertEqual((task.status, task.field_id), ('pending', self.field.pk))

    def test_work_generated_from_a_blocking_plan_is_not_listed_again(self):
        planting = date(NEXT_YEAR, 4, 1)
        plan = self.plan(self.bed, planting, planting + timedelta(days=70))
        Task.objects.create(
            project=self.project, planting_plan=plan, title='Generated sowing', due_date=planting,
            origin='automatic',
        )
        task = Task.objects.create(
            project=self.project, field=self.field, title='Prepare irrigation', due_date=planting,
            season=self.next_season,
        )
        preview = self.preview('field', [self.field.pk], self.this_season)
        self.assertEqual(self.codes(preview),
                         ['geometry_retirement_plans', 'geometry_retirement_pending_tasks'])
        self.assertEqual(
            preview.data['conflicts'][1]['tasks'], [{
                'id': task.pk, 'title': task.title, 'linkable': True, 'due_date': planting,
                'origin': task.origin, 'source_key': task.source_key,
                'season': {'id': self.next_season.pk, 'label': self.next_season.label,
                           'start_date': self.next_season.start_date},
            }],
        )
        self.assertIsNone(preview.data['token'])

    def test_removal_dependency_titles_have_task_context_without_per_task_queries(self):
        planting = date(NEXT_YEAR, 4, 1)
        plan = self.plan(self.bed, planting, planting + timedelta(days=70))

        def create_event(event, title):
            return Task.objects.create(
                project=self.project, planting_plan=plan, season=self.next_season,
                title=title, origin='automatic', source_key=f'plan:{plan.pk}:event:{event}',
                due_date=planting,
            )

        sowing = create_event('sowing', 'Direct sowing')
        self.preview('bed', [self.bed.pk], resolution='keep')
        with CaptureQueriesContext(connection) as initial_queries:
            single = self.preview('bed', [self.bed.pk], resolution='keep')
        self.assertEqual(single.status_code, 200, single.data)
        self.assertEqual(single.data['targets'][0]['entries']['task_count'], 1)

        transplant = create_event('planting', 'Transplant')
        harvest = create_event('harvest_start', 'Start harvesting')
        with self.assertNumQueries(len(initial_queries)):
            several = self.preview('bed', [self.bed.pk], resolution='keep')
        self.assertEqual(several.status_code, 200, several.data)
        tasks = several.data['targets'][0]['entries']['tasks']
        self.assertEqual(
            [(row['id'], row['title'], row['origin'], row['source_key']) for row in tasks],
            [
                (task.pk, task.title, task.origin, task.source_key)
                for task in (sowing, transplant, harvest)
            ],
        )

    def test_paginated_dependencies_show_ids_for_possible_localized_title_collisions(self):
        planting = date(NEXT_YEAR, 4, 1)
        plan = self.plan(self.bed, planting, planting + timedelta(days=70))
        facts = {
            'project': self.project, 'planting_plan': plan, 'season': self.next_season,
            'status': 'completed',
        }
        automatic = Task.objects.create(
            title='Direct sowing', origin='automatic', source_key=f'plan:{plan.pk}:event:sowing',
            due_date=planting, **facts,
        )
        Task.objects.bulk_create([
            Task(title=f'Other task {index}', due_date=planting - timedelta(days=1), **facts)
            for index in range(19)
        ])
        manual = Task.objects.create(title='Direktsaat', due_date=planting, **facts)

        dependency_page = {'area': self.bed.pk, 'kind': 'tasks', 'offset': 20}
        for options in ({'resolution': 'keep'}, {}):
            with self.subTest(options=options):
                first = self.preview('bed', [self.bed.pk], **options)
                later = self.preview(
                    'bed', [self.bed.pk], dependency_page=dependency_page, **options,
                )
                self.assertEqual((first.status_code, later.status_code), (200, 200))
                pages = [
                    result.data['targets'][0]['entries']['tasks'] if options else next(
                        issue['tasks'] for issue in result.data['conflicts'] if 'tasks' in issue
                    ) for result in (first, later)
                ]
                automatic_row = next(row for row in pages[0] if row['id'] == automatic.pk)
                self.assertTrue(automatic_row['show_task_id'])
                self.assertEqual([row['id'] for row in pages[1]], [manual.pk])
                self.assertTrue(pages[1][0]['show_task_id'])

    def test_list_more_uses_the_same_removal_and_exact_same_name_blockers(self):
        planting = date(NEXT_YEAR, 4, 1)
        plans = [self.plan(self.bed, planting, planting + timedelta(days=70)) for _ in range(21)]
        tasks = [Task.objects.create(
            project=self.project, field=self.field, title='Prepare irrigation', due_date=planting,
            season=self.next_season,
        ) for _ in range(21)]
        first = self.preview('field', [self.field.pk], self.this_season)
        self.assertEqual([task['id'] for task in first.data['conflicts'][1]['tasks']],
                         [task.pk for task in tasks[:20]])
        self.assertEqual(first.data['conflicts'][1]['task_count'], 21)
        self.assertEqual(first.data['targets'][0]['affected_plans']['count'], 21)

        for kind, expected in (('plans', plans[-1]), ('tasks', tasks[-1])):
            page = self.preview('field', [self.field.pk], self.this_season, dependency_page={
                'area': self.field.pk, 'kind': kind, 'offset': 20,
            })
            self.assertEqual(page.status_code, 200, page.data)
            self.assertEqual(page.data['season'], self.this_season.pk)
            self.assertIsNone(page.data['token'])
            rows = (page.data['targets'][0]['affected_plans']['results'] if kind == 'plans'
                    else page.data['conflicts'][1]['tasks'])
            self.assertEqual([row['id'] for row in rows], [expected.pk])
            if kind == 'plans':
                self.assertTrue(rows[0]['show_planting_date'])
                self.assertTrue(rows[0]['show_plan_id'])
            else:
                self.assertTrue(rows[0]['show_task_id'])
        outside = self.preview('field', [self.field.pk], self.this_season, dependency_page={
            'area': self.field.pk + 100, 'kind': 'tasks', 'offset': 20,
        })
        self.assertEqual(outside.status_code, 400)

    def test_geometry_history_on_a_descendant_prevents_parent_hard_deletion(self):
        explicit = Version.objects.create(
            project=self.project, bed=self.bed, parent_field=self.field,
            effective_from=self.this_season.start_date - timedelta(days=1),
            origin=Version.ORIGIN_PHYSICAL_CHANGE,
        )
        url = f'/openfarmplanner/api/fields/{self.field.pk}/'
        deleted = self.client.delete(url, HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertEqual((deleted.status_code, deleted.data['code']), (409, 'area_in_use'))
        preview = self.preview('field', [self.field.pk], self.next_season)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(preview.data['targets'][0]['outcome'], 'retire')
        receipt = self.confirm(preview)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertTrue(Version.objects.filter(pk=explicit.pk, bed=self.bed).exists())
        self.assertTrue(Field.objects.filter(pk=self.field.pk).exists())

    def test_no_suggestion_without_a_valid_later_season(self):
        self.plan(self.bed, date(NEXT_YEAR, 4, 1), date(NEXT_YEAR, 7, 1))
        preview = self.preview('bed', [self.bed.pk], self.this_season)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['suggested_season'])
        self.assertIsNone(preview.data['targets'][0]['suggested_season'])

    def test_a_set_is_suggested_only_when_every_target_fits_the_same_season(self):
        self.plan(self.bed, date(NEXT_YEAR - 2, 5, 1), date(NEXT_YEAR - 2, 8, 1))
        self.plan(self.other, date(NEXT_YEAR, 4, 1), date(NEXT_YEAR, 7, 1))
        preview = self.preview('bed', [self.bed.pk, self.other.pk], self.this_season)
        self.assertFalse(preview.data['can_confirm'])
        self.assertIsNone(preview.data['suggested_season'])
        self.assertTrue(Bed.objects.filter(pk__in=[self.bed.pk, self.other.pk]).count() == 2)


class RemovalContractTest(AreaRemovalTestCase):
    def test_preview_uses_the_selected_season_when_the_body_has_no_season(self):
        self.plan(self.bed, date(NEXT_YEAR - 1, 4, 1), date(NEXT_YEAR - 1, 8, 1))
        body = {'kind': 'bed', 'ids': [self.bed.pk]}
        selected = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}
        preview = self.client.post(PREVIEW_URL, body, format='json', **selected)
        self.assertEqual(preview.data['season'], self.next_season.pk)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertEqual(preview.data['targets'][0]['outcome'], 'retire')
        no_season = self.client.post(
            PREVIEW_URL, {**body, 'season': None}, format='json', **selected,
        )
        self.assertFalse(no_season.data['can_confirm'])
        self.assertEqual(no_season.data['conflicts'][0]['code'], 'geometry_season_required')

    def test_a_change_after_the_preview_needs_a_fresh_check(self):
        preview = self.preview('bed', [self.other.pk])
        self.plan(self.other, date(NEXT_YEAR - 1, 5, 1), date(NEXT_YEAR - 1, 8, 1))
        response = self.confirm(preview)
        self.assertEqual(response.status_code, 409, response.data)
        self.assertEqual(response.data['code'], 'geometry_preview_stale')
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())

    def test_the_same_request_id_replays_the_receipt(self):
        preview = self.preview('bed', [self.other.pk])
        request_id = uuid4()
        first = self.confirm(preview, request_id)
        again = self.confirm(preview, request_id)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data['targets'][0]['id'], self.other.pk)
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data, first.data)

    def test_targets_are_validated_and_project_scoped(self):
        foreign = Project.objects.create(name='Fremd', slug='fremd')
        foreign_location = Location.objects.create(name='Fremd', project=foreign)
        foreign_bed = Bed.objects.create(
            name='Fremdbeet', project=foreign,
            field=Field.objects.create(name='Fremd', location=foreign_location, project=foreign),
        )
        self.assertEqual(self.preview('bed', [foreign_bed.pk]).status_code, 404)
        self.assertEqual(self.preview('bed', [self.bed.pk, self.bed.pk]).status_code, 409)
        self.assertEqual(self.preview('plant', [self.bed.pk]).status_code, 400)


class GraphicLayoutRemovalTest(AreaRemovalTestCase):
    """A removal from Graphic keeps the positions it showed (#2128)."""

    def setUp(self) -> None:
        super().setUp()
        self.third = Bed.objects.create(
            name='Drittbeet', field=self.field, project=self.project, length_m=4, width_m=1,
        )
        self.saved = BedLayout.objects.create(
            bed=self.third, location=self.location, project=self.project, x=90, y=12,
        )

    def scene_revision(self) -> str:
        return self.client.get(
            f'/openfarmplanner/api/locations/{self.location.pk}/layouts/',
        ).data['move_revision']

    def shown(self, *beds: Bed, revision: str | None = None) -> dict[str, Any]:
        return {
            'scene_revision': revision or self.scene_revision(),
            'inferred_positions': [
                {'id': bed.pk, 'x': 10.5 + 30 * index, 'y': 12} for index, bed in enumerate(beds)
            ],
        }

    def positions(self) -> dict[int, tuple[float, float]]:
        return {
            layout.bed_id: (layout.x, layout.y)
            for layout in BedLayout.objects.filter(project=self.project)
        }

    def mixed_removal(self, field):
        field_layout = {
            'scene_revision': self.scene_revision(),
            'inferred_positions': [{'id': field.pk, 'x': 10, 'y': 12}],
        }
        bed_layout = self.shown(self.bed, self.other)
        removals = []
        targets = [('field', field.pk, field_layout), ('bed', self.other.pk, bed_layout)]
        for kind, pk, layout in targets:
            response = self.preview(kind, [pk], graphic_layout=layout)
            self.assertTrue(response.data.get('token'), response.data)
            removals.append({
                'token': response.data['token'], 'request_id': str(uuid4()),
                'graphic_layout': layout,
            })
        return {'removals': removals}

    def test_graphic_bed_removal_repeats_checked_undo_and_redo_without_moving_survivors(self):
        layout = self.shown(self.bed, self.other)
        removed = self.confirm(
            self.preview('bed', [self.other.pk], graphic_layout=layout),
            graphic_layout=layout, graphic_history=True,
        )
        self.assertEqual(removed.status_code, 200, removed.data)
        survivors = {self.bed.pk: (10.5, 12), self.third.pk: (90, 12)}
        self.assertEqual(self.positions(), survivors)
        for _ in range(2):
            undone = self.client.post(f"{HISTORY_BATCH_URL}{removed.data['batch_id']}/revert/")
            self.assertEqual(undone.status_code, 200, undone.data)
            self.assertEqual(self.positions(), {**survivors, self.other.pk: (40.5, 12)})
            inverse_url = f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/"
            with patch(
                'farm.services.area_removal.lock_crop_project',
                side_effect=GeneralCropIdentityConflict,
            ):
                busy = self.client.post(inverse_url)
                self.assertEqual((busy.status_code, busy.data['code']), (409, 'geometry_undo_busy'))
            self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())
            removed = self.client.post(inverse_url)
            self.assertEqual(removed.status_code, 200, removed.data)
            self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
            self.assertEqual(self.positions(), survivors)
            duplicate = self.client.post(inverse_url)
            self.assertEqual(
                (duplicate.status_code, duplicate.data['code']), (409, 'geometry_undo_done'),
            )

    def test_redo_checks_current_admin_role_and_does_not_remove_new_records_or_other_targets(self):
        removed = self.confirm(
            self.preview('bed', [self.bed.pk, self.other.pk]), graphic_history=True,
        )
        self.assertEqual(removed.status_code, 200, removed.data)
        undone = self.client.post(f"{HISTORY_BATCH_URL}{removed.data['batch_id']}/revert/")
        self.assertEqual(undone.status_code, 200, undone.data)
        inverse_url = f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/"
        membership = ProjectMembership.objects.get(project=self.project, user=self.user)
        membership.role = ProjectMembership.ROLE_MEMBER
        membership.save(update_fields=['role'])
        self.assertEqual(self.client.post(inverse_url).status_code, 403)
        membership.role = ProjectMembership.ROLE_ADMIN
        membership.save(update_fields=['role'])
        planting = self.next_season.start_date + timedelta(days=30)
        plan = self.plan(self.other, planting, planting + timedelta(days=60))
        refused = self.client.post(inverse_url)
        self.assertEqual(
            (refused.status_code, refused.data['code']), (409, 'geometry_undo_changed'),
        )
        self.assertTrue(Bed.objects.filter(pk=self.bed.pk).exists())
        self.assertTrue(PlantingPlan.objects.filter(pk=plan.pk, bed=self.other).exists())
        self.assertIsNone(BatchOperation.objects.get(pk=undone.data['batch_id']).reverted_at)

    def test_undo_restores_the_area_without_redo_if_the_original_scene_is_unavailable(self):
        removed = self.confirm(self.preview('bed', [self.other.pk]), graphic_history=True)
        self.assertEqual(removed.status_code, 200, removed.data)
        batch = BatchOperation.objects.get(pk=removed.data['batch_id'])
        batch.context['location_id'] = Location.objects.latest('pk').pk + 1
        batch.context.pop('_after_logical')
        batch.context.pop('_after_history_revision')
        batch.save(update_fields=['context'])

        undone = self.client.post(f'{HISTORY_BATCH_URL}{batch.pk}/revert/')
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertNotIn('batch_id', undone.data)
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())
        restoration = BatchOperation.objects.get(
            project=self.project, operation_type=BatchOperation.TYPE_REVERTED,
        )
        refused = self.client.post(f'{HISTORY_BATCH_URL}{restoration.pk}/revert/')
        self.assertEqual((refused.status_code, refused.data['code']), (422, 'batch_not_revertible'))

    def test_mixed_removal_undo_and_redo_preserve_other_positions(self):
        field = Field.objects.create(
            project=self.project, location=self.location, name='Empty parcel',
        )
        payload = self.mixed_removal(field)

        removed = self.client.post(CONFIRM_GROUP_URL, payload, format='json')
        self.assertEqual(removed.status_code, 200, removed.data)
        replay = self.client.post(CONFIRM_GROUP_URL, payload, format='json')
        self.assertEqual(replay.data, removed.data)
        self.assertFalse(Field.objects.filter(pk=field.pk).exists())
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.positions(), {self.bed.pk: (10.5, 12), self.third.pk: (90, 12)})

        undone = self.client.post(f"{HISTORY_BATCH_URL}{removed.data['batch_id']}/revert/")
        self.assertEqual(undone.status_code, 200, undone.data)
        self.assertTrue(Field.objects.filter(pk=field.pk).exists())
        self.assertEqual(self.positions()[self.other.pk], (40.5, 12))

        redone = self.client.post(f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/")
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertFalse(Field.objects.filter(pk=field.pk).exists())
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.positions(), {self.bed.pk: (10.5, 12), self.third.pk: (90, 12)})

    def test_mixed_removal_refuses_a_stale_check_before_either_area_changes(self):
        field = Field.objects.create(
            project=self.project, location=self.location, name='Empty parcel',
        )
        payload = self.mixed_removal(field)
        self.other.name = 'Edited after preview'
        self.other.save()

        removed = self.client.post(CONFIRM_GROUP_URL, payload, format='json')

        self.assertEqual(removed.status_code, 409, removed.data)
        self.assertTrue(Field.objects.filter(pk=field.pk).exists())
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.positions(), {self.third.pk: (90, 12)})

    def test_deletion_saves_the_shown_positions_in_its_batch_and_undo_restores_the_arrangement(
        self,
    ) -> None:
        layout = self.shown(self.bed, self.other)
        preview = self.preview('bed', [self.other.pk], graphic_layout=layout)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(self.positions(), {self.third.pk: (90, 12)})
        request_id = uuid4()

        response = self.confirm(preview, request_id, graphic_layout=layout)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['graphic_layout'], {
            'location': self.location.pk, 'inferred_positions': layout['inferred_positions'],
            'location_boundary': None,
        })
        self.assertEqual(self.confirm(preview, request_id).data, response.data)
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.positions(), {self.bed.pk: (10.5, 12), self.third.pk: (90, 12)})
        batch = BatchOperation.objects.get(operation_type=BatchOperation.TYPE_AREA_REMOVAL)
        self.assertEqual(batch.initiated_by_id, self.user.pk)
        layouts = EntityRevision.objects.filter(batch_operation=batch, entity_type='bed_layout')
        deleted = set(layouts.filter(action=EntityRevision.ACTION_DELETED).values_list(
            'object_id', flat=True,
        ))
        self.assertEqual(len(deleted), 1)
        self.assertEqual(set(layouts.filter(action=EntityRevision.ACTION_CREATED).values_list(
            'object_id', flat=True,
        )), {BedLayout.objects.get(bed_id=self.bed.pk).pk, *deleted})

        undo = self.undo()
        self.assertEqual(undo.status_code, 200, undo.data)
        self.assertNotIn('batch_id', undo.data)
        self.assertEqual(self.positions(), {
            self.bed.pk: (10.5, 12), self.other.pk: (40.5, 12), self.third.pk: (90, 12),
        })
        self.assertIn(BedLayout.objects.get(bed_id=self.other.pk).pk, deleted)

    def test_retirement_keeps_every_shown_position_through_undo(self) -> None:
        self.plan(self.bed, date(NEXT_YEAR - 1, 5, 1), date(NEXT_YEAR - 1, 8, 1))
        layout = self.shown(self.bed, self.other)
        preview = self.preview('bed', [self.bed.pk], graphic_layout=layout)
        response = self.confirm(preview, graphic_layout=layout)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['targets'][0]['outcome'], 'retire')
        expected = {self.bed.pk: (10.5, 12), self.other.pk: (40.5, 12), self.third.pk: (90, 12)}
        self.assertEqual(self.positions(), expected)
        self.assertEqual(self.undo().status_code, 200)
        later = resolve_geometry(self.project, date(NEXT_YEAR, 3, 1), beds=[self.bed.pk])
        self.assertEqual(later.get('bed', self.bed.pk).status, 'active')
        self.assertEqual(self.positions(), expected)

    def test_parcel_removal_keeps_unsaved_parcels_and_the_boundary_origin(self) -> None:
        sibling = Field.objects.create(project=self.project, location=self.location, name='Ost')
        unused = Field.objects.create(project=self.project, location=self.location, name='West')
        layout = {
            'scene_revision': self.scene_revision(),
            'inferred_positions': [{'id': self.field.pk, 'x': 20, 'y': 30},
                                   {'id': sibling.pk, 'x': 400, 'y': 30}],
            'location_boundary': {'x': 15, 'y': 25},
        }
        preview = self.preview('field', [unused.pk], graphic_layout=layout)
        self.assertEqual(self.confirm(preview, graphic_layout=layout).status_code, 200)
        self.assertEqual(dict(FieldLayout.objects.filter(project=self.project).values_list(
            'field_id', 'x',
        )), {self.field.pk: 20, sibling.pk: 400})
        self.location.refresh_from_db()
        self.assertEqual((self.location.boundary_x, self.location.boundary_y), (15, 25))
        self.assertEqual(self.undo().status_code, 200)
        self.assertTrue(Field.objects.filter(pk=unused.pk).exists())
        self.location.refresh_from_db()
        self.assertEqual((self.location.boundary_x, self.location.boundary_y), (15, 25))

    def test_a_layout_change_after_the_check_refuses_the_removal_without_writes(self) -> None:
        stale = self.preview('bed', [self.other.pk], graphic_layout=self.shown(
            self.bed, revision='0' * 64,
        ))
        self.assertEqual((stale.status_code, stale.data['code']), (409, 'geometry_preview_stale'))
        layout = self.shown(self.bed)
        preview = self.preview('bed', [self.other.pk], graphic_layout=layout)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.saved.x = 120
        self.saved.save(update_fields=['x', 'updated_at'])

        response = self.confirm(preview, graphic_layout=layout)
        self.assertEqual((response.status_code, response.data['code']), (
            409, 'geometry_preview_stale',
        ))
        self.assertTrue(Bed.objects.filter(pk=self.other.pk).exists())
        self.assertEqual(self.positions(), {self.third.pk: (120, 12)})
        self.assertFalse(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_AREA_REMOVAL,
        ).exists())

    def test_only_unsaved_siblings_of_one_site_can_keep_a_shown_position(self) -> None:
        saved = self.preview('bed', [self.other.pk], graphic_layout=self.shown(self.third))
        self.assertEqual((saved.status_code, saved.data['code']), (409, 'area_removal_invalid'))
        twice = self.shown(self.bed)
        twice['inferred_positions'] *= 2
        with_boundary = {**self.shown(self.bed), 'location_boundary': {'x': 0, 'y': 0}}
        for kind, ids, layout in (
            ('bed', [self.other.pk], twice),
            ('location', [self.location.pk], self.shown()),
            ('bed', [self.other.pk], with_boundary),
        ):
            rejected = self.preview(kind, ids, graphic_layout=layout)
            self.assertEqual(rejected.status_code, 400, rejected.data)
        self.assertEqual(self.positions(), {self.third.pk: (90, 12)})

    def test_a_large_layout_keeps_the_token_small_and_must_be_sent_again_unchanged(self) -> None:
        Bed.objects.bulk_create([
            Bed(name=f'Beet {index}', field=self.field, project=self.project, length_m=1, width_m=1)
            for index in range(1000)
        ])
        beds = list(Bed.objects.filter(field=self.field).exclude(pk=self.third.pk).order_by('pk'))
        layout = {
            'scene_revision': self.scene_revision(),
            'inferred_positions': [
                {'id': bed.pk, 'x': 10.5 + 3.7 * index, 'y': 12.25 + (index % 7) * 1.3}
                for index, bed in enumerate(beds)
            ],
        }
        whole = signing.dumps({'graphic_layout': layout}, salt=TOKEN_SALT, compress=True)
        self.assertGreater(len(whole), 4096)
        preview = self.preview('bed', [self.other.pk], graphic_layout=layout)
        self.assertTrue(preview.data['can_confirm'], preview.data)
        self.assertLess(len(preview.data['token']), 1024)

        changed = {**layout, 'inferred_positions': [
            {**layout['inferred_positions'][0], 'x': 11}, *layout['inferred_positions'][1:],
        ]}
        for resent in ({}, {'graphic_layout': changed}):
            refused = self.confirm(preview, **resent)
            self.assertEqual((refused.status_code, refused.data['code']), (
                409, 'geometry_preview_stale',
            ))
        self.assertEqual(self.positions(), {self.third.pk: (90, 12)})
        self.assertFalse(BatchOperation.objects.filter(
            operation_type=BatchOperation.TYPE_AREA_REMOVAL,
        ).exists())

        response = self.confirm(preview, graphic_layout=layout)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(self.positions()), len(beds))
        self.assertFalse(Bed.objects.filter(pk=self.other.pk).exists())


class RemovalResolutionTest(AreaRemovalTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.start = self.next_season.start_date
        self.recorded = self.plan(self.bed, self.start, self.start + timedelta(days=70))
        self.recorded.season = self.next_season
        self.recorded.actual_sowing_date = self.start
        self.recorded.save()
        self.future = self.plan(
            self.bed, self.start + timedelta(days=140), self.start + timedelta(days=210)
        )
        self.future.season = self.next_season
        self.future.quantity = 22
        self.future.notes = 'Autumn plan'
        self.future.save()
        self.harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.crop_, date=self.start + timedelta(days=60),
            quantity=Decimal('2'), unit='kg',
        )
        self.allocation = HarvestAllocation.objects.create(
            project=self.project, planting_plan=self.recorded, harvest=self.harvest, quantity=2,
        )
        self.done = Task.objects.create(
            project=self.project, field=self.field, planting_plan=self.recorded,
            season=self.next_season, title='Harvest in spring', status='completed',
            due_date=self.harvest.date,
        )
        self.pending = Task.objects.create(
            project=self.project,
            field=self.field,
            planting_plan=self.future,
            season=self.next_season,
            title='Prepare autumn sowing',
            due_date=self.future.planting_date,
        )

    def retained(self) -> Response:
        return self.preview('field', [self.field.pk], resolution='keep')

    def test_retains_facts_unassigns_only_future_work_and_repeats_the_checked_removal(self) -> None:
        proposed = self.retained()
        self.assertTrue(proposed.data['can_confirm'], proposed.data)
        scope = proposed.data['targets'][0]['entries']
        self.assertEqual(
            (scope['plan_count'], scope['allocations'], scope['completed_tasks']), (2, 1, 1)
        )
        self.assertEqual(self.confirm(proposed, graphic_history=True).status_code, 200)
        for row in (self.future, self.recorded, self.done, self.pending):
            row.refresh_from_db()
        self.assertEqual(self.recorded.bed_id, self.bed.pk)
        self.assertEqual(self.recorded.actual_sowing_date, self.start)
        self.assertEqual(
            (self.done.field_id, self.done.planting_plan_id), (self.field.pk, self.recorded.pk)
        )
        self.assertEqual(
            (self.future.bed_id, self.future.quantity, self.future.notes), (None, 22, 'Autumn plan')
        )
        self.assertEqual(self.future.area_usage_sqm, Decimal('2'))
        self.assertEqual(
            (self.pending.field_id, self.pending.planting_plan_id), (None, self.future.pk)
        )
        self.assertFalse(
            resolve_geometry(self.project, self.start, beds=[self.bed.pk])
            .get('bed', self.bed.pk)
            .assignable
        )
        detail = self.client.get(f'/openfarmplanner/api/planting-plans/{self.recorded.pk}/',
                                 HTTP_X_SEASON_ID=str(self.next_season.pk))
        self.assertTrue(detail.data['historical_area'])
        undone = self.undo()
        self.assertEqual(undone.status_code, 200, undone.data)
        self.future.refresh_from_db()
        self.pending.refresh_from_db()
        self.assertEqual((self.future.bed_id, self.pending.field_id), (self.bed.pk, self.field.pk))
        self.assertEqual(
            HarvestAllocation.objects.get(pk=self.allocation.pk).planting_plan_id, self.recorded.pk
        )
        redone = self.client.post(f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/")
        self.assertEqual(redone.status_code, 200, redone.data)
        for row in (self.future, self.recorded, self.done, self.pending):
            row.refresh_from_db()
        self.assertEqual(
            (self.recorded.bed_id, self.recorded.actual_sowing_date), (self.bed.pk, self.start),
        )
        self.assertEqual(
            (self.done.field_id, self.done.planting_plan_id), (self.field.pk, self.recorded.pk),
        )
        self.assertEqual((self.future.bed_id, self.pending.field_id), (None, None))
        self.assertFalse(
            resolve_geometry(self.project, self.start, beds=[self.bed.pk]).get('bed', self.bed.pk)
            .assignable
        )
        self.assertEqual(
            HarvestAllocation.objects.get(pk=self.allocation.pk).planting_plan_id, self.recorded.pk,
        )

    def test_deletion_discloses_attribution_preserves_unallocated_harvest_and_undo_links(
        self,
    ) -> None:
        from farm.models import CropLoss

        loss = CropLoss.objects.create(project=self.project, planting_plan=self.recorded,
                                      date=self.harvest.date, loss_type='partial', cause='drought')
        self.pending.source_key = 'plan-sow-test'
        self.pending.save(update_fields=['source_key'])
        created_at = self.recorded.created_at
        updated_at = self.done.updated_at
        proposed = self.preview('field', [self.field.pk], resolution='delete')
        self.assertTrue(proposed.data['can_confirm'], proposed.data)
        scope = proposed.data['targets'][0]['entries']
        self.assertEqual(
            (scope['losses'], scope['allocations'], scope['completed_tasks']), (1, 1, 1)
        )
        receipt = self.confirm(proposed, graphic_history=True)
        self.assertEqual(receipt.status_code, 200, receipt.data)
        self.assertFalse(PlantingPlan.objects.filter(pk=self.recorded.pk).exists())
        self.assertFalse(CropLoss.objects.filter(pk=loss.pk).exists())
        self.assertFalse(Task.objects.filter(pk=self.done.pk).exists())
        self.assertTrue(HarvestRecord.objects.filter(pk=self.harvest.pk).exists())
        self.pending.refresh_from_db()
        self.assertIsNotNone(self.pending.deleted_at)
        undone = self.undo()
        self.assertEqual(undone.status_code, 200, undone.data)
        for row in (self.pending, self.done, self.recorded, self.future, self.allocation, loss):
            row.refresh_from_db()
        self.assertEqual(self.recorded.created_at, created_at)
        self.assertEqual(self.done.updated_at, updated_at)
        self.assertIsNone(self.pending.deleted_at)
        self.assertEqual(self.pending.planting_plan_id, self.future.pk)
        self.assertEqual(self.done.planting_plan_id, self.recorded.pk)
        self.assertEqual((loss.planting_plan_id, self.allocation.harvest_id),
                         (self.recorded.pk, self.harvest.pk))
        redone = self.client.post(f"{HISTORY_BATCH_URL}{undone.data['batch_id']}/revert/")
        self.assertEqual(redone.status_code, 200, redone.data)
        self.assertFalse(PlantingPlan.objects.filter(pk=self.recorded.pk).exists())
        self.assertFalse(CropLoss.objects.filter(pk=loss.pk).exists())
        self.assertFalse(HarvestAllocation.objects.filter(pk=self.allocation.pk).exists())
        self.assertTrue(HarvestRecord.objects.filter(pk=self.harvest.pk).exists())

    def test_stale_preview_and_inverse_reject_entire_set(self) -> None:
        unused = Field.objects.create(project=self.project, location=self.location, name='Empty')
        proposed = self.preview('field', [self.field.pk, unused.pk], resolution='keep')
        Task.objects.create(
            project=self.project, field=self.field, title='New task', due_date=self.start
        )
        self.assertEqual(self.confirm(proposed).status_code, 409)
        self.assertTrue(Field.objects.filter(pk=unused.pk).exists())
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        self.future.refresh_from_db()
        self.future.notes = 'Concurrent update'
        self.future.save(update_fields=['notes'])
        self.assertEqual(self.undo().status_code, 409)
        self.pending.refresh_from_db()
        self.assertIsNone(self.pending.field_id)

    def test_positioned_plan_needs_a_move_and_past_work_prevents_deletion(self) -> None:
        self.future.individual_bed = True
        self.future.individual_count = 2
        self.future.quantity = self.future.area_usage_sqm = None
        self.future.save(
            update_fields=['individual_bed', 'individual_count', 'quantity', 'area_usage_sqm']
        )
        self.assertIn(
            'area_removal_move_entries', [c['code'] for c in self.retained().data['conflicts']]
        )
        self.assertTrue(
            self.preview('field', [self.field.pk], resolution='delete').data['can_confirm']
        )
        self.future.actual_sowing_date = self.start
        self.future.save(update_fields=['actual_sowing_date'])
        self.done.due_date = self.start - timedelta(days=1)
        self.done.save(update_fields=['due_date'])
        self.assertTrue(self.retained().data['can_confirm'])
        deleted = self.preview('field', [self.field.pk], resolution='delete')
        self.assertIn(
            'area_removal_protected_entries', [c['code'] for c in deleted.data['conflicts']]
        )

    def test_removed_geometry_keeps_unknown_dates_unknown_and_protects_restore(self) -> None:
        from copy import deepcopy

        from farm.history.geometry_evidence import GEOMETRY_ENTITY_TYPE
        from farm.history.project_restore import (
            ProjectRestoreConflict,
            _validated_target,
            capture_project_state,
        )
        from farm.services.growing_area_geometry import attribution_geometry

        before = capture_project_state(self.project)
        observation = self.start + timedelta(days=100)
        Version.objects.filter(bed=self.bed).update(
            effective_from=observation, origin=Version.ORIGIN_LEGACY_OBSERVATION,
        )
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        self.assertEqual(attribution_geometry(self.bed, self.start, observation), (True, None))
        _, known = attribution_geometry(self.bed, observation, observation)
        self.assertEqual(known.effective_from, observation)
        self.assertEqual(known.state, Version.STATE_ACTIVE)
        entry = resolve_geometry(self.project, self.start, beds=[self.bed.pk]).get(
            'bed', self.bed.pk
        )
        self.assertEqual((entry.assignable, entry.area_sqm), (False, None))
        current = capture_project_state(self.project)
        _validated_target(self.project, current, current)
        # A complete historical target reverts the removal with its records (#1981).
        _validated_target(self.project, deepcopy(before), current)
        legacy = {label: rows for label, rows in before.items() if label != GEOMETRY_ENTITY_TYPE}
        with self.assertRaises(ProjectRestoreConflict):
            _validated_target(self.project, legacy, current)

    def test_harvest_reallocation_after_combined_delete_protects_inverse(self) -> None:
        proposed = self.preview('field', [self.field.pk], resolution='delete')
        self.assertEqual(self.confirm(proposed).status_code, 200)
        self.harvest.quantity = Decimal('1.5')
        self.harvest.save(update_fields=['quantity'])
        self.assertEqual(self.undo().status_code, 409)
        self.assertFalse(PlantingPlan.objects.filter(pk=self.recorded.pk).exists())
        self.assertFalse(HarvestAllocation.objects.filter(pk=self.allocation.pk).exists())

    def test_planned_only_bed_task_keeps_plan_and_no_incompatible_parcel(self) -> None:
        self.assertEqual(
            self.confirm(self.preview('bed', [self.bed.pk], resolution='keep')).status_code, 200
        )
        self.pending.refresh_from_db()
        self.assertEqual(
            (self.pending.planting_plan_id, self.pending.field_id), (self.future.pk, None)
        )
        self.done.refresh_from_db()
        self.assertEqual((self.done.status, self.done.field_id), ('completed', self.field.pk))
        self.assertEqual(self.undo().status_code, 200)
        self.pending.refresh_from_db()
        self.assertEqual(self.pending.field_id, self.field.pk)

    def test_retention_keeps_reporting_demand_and_allows_later_reassignment(self) -> None:
        from farm.services.crop_rotation import RotationService

        api = '/openfarmplanner/api/'
        headers = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}
        self.crop_.expected_yield = Decimal('3')
        self.crop_.save(update_fields=['expected_yield'])

        def report() -> dict[str, Any]:
            response = self.client.get(
                api + 'yield-calendar/comparison/', {'crop_id': self.crop_.pk}, **headers
            )
            self.assertEqual(response.status_code, 200, response.data)
            return next(row for row in response.data['seasons'] if row['id'] == self.next_season.pk)

        def demand() -> dict[str, Any]:
            response = self.client.get(api + 'seed-demand/', **headers)
            self.assertEqual(response.status_code, 200, response.data)
            return response.data

        original = report()
        original_demand = demand()
        proposed = self.preview('bed', [self.bed.pk], resolution='keep')
        self.assertEqual(self.confirm(proposed).status_code, 200)
        actual = report()
        self.assertEqual(actual['recorded'], original['recorded'])
        self.assertEqual(actual['recorded']['measured_kg'], '2')
        self.assertEqual(actual['forecast_kg'], original['forecast_kg'])
        self.assertEqual(demand(), original_demand)
        history = RotationService(self.project.pk, language_code='en').bed_history(self.bed.pk)
        self.assertEqual([row['plan_id'] for row in history], [self.recorded.pk])
        plan_url = api + f'planting-plans/{self.future.pk}/'
        rejected = self.client.patch(plan_url, {'bed': self.bed.pk}, format='json', **headers)
        self.assertGreaterEqual(rejected.status_code, 400)
        moved = self.client.patch(plan_url, {'bed': self.other.pk}, format='json', **headers)
        self.assertEqual(moved.status_code, 200, moved.data)
        self.future.refresh_from_db()
        self.assertEqual((self.future.bed_id, self.future.quantity), (self.other.pk, 22))

    def test_plan_lists_mark_only_retained_assignments_of_the_selected_season(self) -> None:
        current = Season.objects.create(
            project=self.project, start_date=date(NEXT_YEAR - 1, 1, 1),
            end_date=date(NEXT_YEAR - 1, 12, 31),
        )
        grown = self.plan(self.bed, date(NEXT_YEAR - 1, 4, 1), date(NEXT_YEAR - 1, 6, 1))
        grown.season = current
        grown.save(update_fields=['season'])
        destination = Bed.objects.create(
            project=self.project, name='Neues Beet', length_m=4, width_m=2,
            field=Field.objects.create(project=self.project, location=self.location, name='Neu'),
        )
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        api = '/openfarmplanner/api/planting-plans/'
        later = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}

        def listed(season: Season) -> dict[int, dict[str, Any]]:
            response = self.client.get(api, HTTP_X_SEASON_ID=str(season.pk))
            self.assertEqual(response.status_code, 200, response.data)
            return {row['id']: row for row in response.data['results']}

        rows = listed(self.next_season)
        self.assertEqual(
            (rows[self.recorded.pk]['bed'], rows[self.recorded.pk]['historical_area']),
            (self.bed.pk, True),
        )
        self.assertEqual(
            (rows[self.future.pk]['bed'], rows[self.future.pk]['historical_area']), (None, False),
        )
        self.assertFalse(listed(current)[grown.pk]['historical_area'])
        self.assertFalse(self.client.get(
            f'{api}{grown.pk}/', HTTP_X_SEASON_ID=str(current.pk),
        ).data['historical_area'])

        edited = self.client.patch(
            f'{api}{self.recorded.pk}/', {'notes': 'Weighed', 'bed': self.bed.pk},
            format='json', **later,
        )
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual((edited.data['bed'], edited.data['historical_area']), (self.bed.pk, True))
        moved = self.client.patch(
            f'{api}{self.recorded.pk}/', {'bed': destination.pk}, format='json', **later,
        )
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(
            (moved.data['bed'], moved.data['historical_area']), (destination.pk, False),
        )
        self.assertEqual(
            HarvestAllocation.objects.get(pk=self.allocation.pk).planting_plan_id, self.recorded.pk,
        )
        rejected = self.client.patch(
            f'{api}{self.recorded.pk}/', {'bed': self.bed.pk}, format='json', **later,
        )
        self.assertEqual(rejected.status_code, 400, rejected.data)
        self.assertIn('bed', rejected.data)

    def test_earlier_task_link_is_protected_on_planned_bed(self) -> None:
        earlier = Task.objects.create(
            project=self.project, planting_plan=self.future, field=self.field, title='Earlier note',
            due_date=self.start - timedelta(days=1),
        )
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        earlier.refresh_from_db()
        self.assertEqual(
            (earlier.field_id, earlier.planting_plan_id), (self.field.pk, self.future.pk)
        )

    def test_future_plan_with_only_a_note_photo_retains_its_original_bed(self) -> None:
        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.test import override_settings

        from farm.models import NoteAttachment

        with override_settings(MEDIA_ROOT=self.enterContext(TemporaryDirectory())):
            photo = NoteAttachment.objects.create(
                project=self.project, planting_plan=self.future,
                image=SimpleUploadedFile('field.jpg', b'field observation'),
                caption='Autumn field observation',
            )
            original = photo.image.name
            self.assertEqual(self.confirm(self.retained()).status_code, 200)
            self.future.refresh_from_db()
            photo.refresh_from_db()
            self.assertEqual(self.future.bed_id, self.bed.pk)
            self.assertEqual((photo.planting_plan_id, photo.image.name), (self.future.pk, original))
            self.assertTrue(photo.image.storage.exists(original))

    def test_project_restore_rejects_rescheduling_with_unchanged_historical_area(self) -> None:
        from copy import deepcopy

        from farm.history.project_restore import (
            ProjectRestoreGeometryConflict,
            _validated_target,
            capture_project_state,
        )

        earlier = self.start - timedelta(days=1)
        self.recorded.planting_date = earlier
        self.recorded.save(update_fields=['planting_date'])
        self.done.due_date = earlier
        self.done.save(update_fields=['due_date'])
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        current = capture_project_state(self.project)
        _validated_target(self.project, current, current)
        for group, row, attr in (
            ('planting_plan', self.recorded, 'planting_date'), ('task', self.done, 'due_date'),
        ):
            with self.subTest(group=group):
                target = deepcopy(current)
                target[group][str(row.pk)][attr] = self.start.isoformat()
                with self.assertRaises(ProjectRestoreGeometryConflict):
                    _validated_target(self.project, target, current)

    def test_resetting_generated_task_override_checks_the_calculated_date(self) -> None:
        previous_day = self.start - timedelta(days=1)
        self.pending.origin = 'automatic'
        self.pending.source_key = 'plan:checked-event'
        self.pending.calculated_due_date = self.start
        self.pending.due_date = previous_day
        self.pending.due_date_overridden = True
        self.pending.save()
        self.assertEqual(self.confirm(self.retained()).status_code, 200)
        url = f'/openfarmplanner/api/tasks/{self.pending.pk}/'
        headers = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}
        reset = self.client.patch(url, {'due_date_overridden': False}, format='json', **headers)
        self.assertEqual(reset.status_code, 400, reset.data)
        self.assertIn('field', reset.data)
        self.pending.refresh_from_db()
        self.assertEqual(
            (self.pending.field_id, self.pending.due_date), (self.field.pk, previous_day)
        )
        self.assertTrue(self.pending.due_date_overridden)
        # Releasing the field makes the same date change valid.
        accepted = self.client.patch(
            url, {'due_date_overridden': False, 'field': None}, format='json', **headers,
        )
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.pending.refresh_from_db()
        self.assertEqual((self.pending.field_id, self.pending.due_date), (None, self.start))
        self.assertFalse(self.pending.due_date_overridden)

    def test_assignment_uses_final_season_or_today_for_an_undated_legacy_plan(self) -> None:
        current = Season.objects.create(
            project=self.project, start_date=date.today().replace(month=1, day=1),
            end_date=date.today().replace(month=12, day=31),
        )
        draft = PlantingPlan.objects.create(project=self.project, crop=self.crop_)
        url = f'/openfarmplanner/api/planting-plans/{draft.pk}/'
        receipt = self.confirm(self.preview('bed', [self.bed.pk], current, resolution='keep'))
        self.assertEqual(receipt.status_code, 200, receipt.data)
        blocked = self.client.patch(url, {'bed': self.bed.pk}, format='json')
        self.assertEqual(blocked.status_code, 400, blocked.data)
        self.assertIn('bed', blocked.data)
        blocked = self.client.post('/openfarmplanner/api/planting-plans/', {
            'crop': self.crop_.pk, 'bed': self.bed.pk,
        }, format='json', HTTP_X_SEASON_ID=str(current.pk))
        self.assertEqual(blocked.status_code, 400, blocked.data)
        draft.refresh_from_db()
        self.assertIsNone(draft.bed_id)

    def test_completed_work_keeps_its_original_parcel_on_an_unrelated_edit(self) -> None:
        old = Field.objects.create(
            project=self.project, location=self.location, name='Former parcel'
        )
        self.done.field = old
        self.done.save(update_fields=['field'])
        proposal = self.preview('field', [old.pk], resolution='keep')
        self.assertEqual(self.confirm(proposal).status_code, 200)
        headers = {'HTTP_X_SEASON_ID': str(self.next_season.pk)}
        updated = self.client.patch(f'/openfarmplanner/api/tasks/{self.done.pk}/', {
            'field': old.pk, 'planting_plan': self.recorded.pk, 'description': 'Field observation',
        }, format='json', **headers)
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(updated.data['field'], old.pk)
        reopened = self.client.patch(
            f'/openfarmplanner/api/tasks/{self.done.pk}/', {'status': 'pending'}, **headers,
        )
        self.assertEqual(reopened.status_code, 400, reopened.data)
        self.done.refresh_from_db()
        self.assertEqual((self.done.status, self.done.field_id), ('completed', old.pk))
        for field_id, included in ((old.pk, True), (self.field.pk, False)):
            response = self.client.get(
                '/openfarmplanner/api/tasks/', {'field': field_id}, **headers
            )
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(
                self.done.pk in {row['id'] for row in response.data['results']}, included
            )
