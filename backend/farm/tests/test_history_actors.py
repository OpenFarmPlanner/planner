"""Stable actor evidence stays internal and follows the actual project writer."""

from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import AccountDeletionRequest
from accounts.services import finalize_account_deletion
from farm.history.actors import (
    GEOMETRY_SOURCE_REVISION,
    confirmed_conflict_attribution,
    confirmed_geometry_revision_id,
)
from farm.history.project_restore import CHECKPOINT_KEY
from farm.history.records import record_entity_revision, start_batch_operation
from farm.models import (
    BatchOperation,
    EntityRevision,
    GrowingAreaGeometryVersion,
    Project,
    ProjectMembership,
)

API = '/openfarmplanner/api'


class HistoryActorTests(APITestCase):
    def setUp(self):
        users = get_user_model().objects
        self.alice = users.create_user(username='writer-one', first_name='Same name')
        self.bob = users.create_user(username='writer-two', first_name='Same name')
        self.project = Project.objects.create(name='Shared garden', slug='shared-actor-garden')
        for user in (self.alice, self.bob):
            ProjectMembership.objects.create(project=self.project, user=user, role='admin')
        self.client.credentials(HTTP_X_PROJECT_ID=str(self.project.pk))
        self.client.force_authenticate(self.alice)

    def _create(self, endpoint, payload):
        response = self.client.post(f'{API}/{endpoint}/', payload, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return response.data['id']

    def _attribution(self, viewer, revision, *, project=None, object_id=None):
        request = SimpleNamespace(user=viewer, active_project=project or self.project)
        return confirmed_conflict_attribution(
            request, revision_id=revision.pk, entity_type=revision.entity_type,
            object_id=revision.object_id if object_id is None else object_id,
        )

    def test_exact_revision_distinguishes_equal_names_and_ignores_client_actor(self):
        location = self._create('locations', {
            'name': 'First area', 'actor_account': self.bob.pk, 'actor_account_id': self.bob.pk,
        })
        created = EntityRevision.objects.get(project=self.project, entity_type='location',
                                             object_id=location, action='created')
        self.client.force_authenticate(self.bob)
        response = self.client.patch(f'{API}/locations/{location}/', {'name': 'Updated area'},
                                     format='json')
        self.assertEqual(response.status_code, 200, response.data)
        changed = EntityRevision.objects.filter(project=self.project, entity_type='location',
                                                 object_id=location).latest('pk')
        self._create('locations', {'name': 'Unrelated area'})
        self.assertEqual((created.actor_account_id, changed.actor_account_id),
                         (self.alice.pk, self.bob.pk))
        self.assertEqual((created.user_name, changed.user_name), ('Same name', 'Same name'))

        self.bob.first_name = 'Renamed'
        self.bob.save(update_fields=['first_name'])
        self.assertEqual(self._attribution(self.bob, changed).actor, 'self')
        other = self._attribution(self.alice, changed)
        self.assertEqual((other.actor, other.historical_name, other.occurred_at),
                         ('other', 'Same name', changed.created_at))
        self.assertEqual(self._attribution(self.alice, created).actor, 'self')
        wrong_target = self._attribution(self.alice, changed, object_id=location + 1)
        self.assertIsNone(wrong_target.occurred_at)

        other_project = Project.objects.create(name='Other garden', slug='other-actor-garden')
        ProjectMembership.objects.create(project=other_project, user=self.alice, role='admin')
        foreign = self._attribution(self.alice, changed, project=other_project)
        self.assertEqual((foreign.actor, foreign.historical_name, foreign.occurred_at),
                         ('unknown', None, None))
        outsider = get_user_model().objects.create_user(username='not-a-member')
        self.assertIsNone(self._attribution(outsider, changed).occurred_at)
        self.client.force_authenticate(outsider)
        response = self.client.get(f'{API}/history/project/')
        self.assertIn(response.status_code, (403, 404))

        self.client.force_authenticate(self.alice)
        history = self.client.get(f'{API}/history/project/')
        self.assertEqual(history.status_code, 200, history.data)
        self.assertNotIn('actor_account', str(history.data))
        self.assertIn('Same name', str(history.data))
        system = record_entity_revision(
            project=self.project, entity_type='location', object_id=location,
            action='updated', snapshot={'id': location}, user_name='Same name',
            measure_usage=False,
        )
        self.assertIsNone(system.actor_account_id)
        self.assertEqual(self._attribution(self.alice, system).actor, 'unknown')
        baseline = EntityRevision.objects.get(
            project=self.project, entity_type='project', snapshot__has_key=CHECKPOINT_KEY,
        )
        self.assertIsNone(baseline.actor_account_id)

    def test_checked_graphic_batch_and_undo_keep_separate_actors_after_deletion(self):
        location = self._create('locations', {'name': 'Site', 'length_m': 24, 'width_m': 24})
        parcel = self._create('fields', {
            'location': location, 'name': 'Parcel', 'length_m': 12, 'width_m': 12,
        })
        bed = self._create('beds', {'field': parcel, 'name': 'Bed', 'length_m': 4, 'width_m': 2})
        path = f'{API}/locations/{location}/layouts/'
        placed = self.client.put(path, {
            'location_boundary': {'x': 0, 'y': 0},
            'field_layouts': [{'field': parcel, 'x': 100, 'y': 100}],
            'bed_layouts': [{'bed': bed, 'x': 36, 'y': 36}],
        }, format='json')
        self.assertEqual(placed.status_code, 200, placed.data)
        scene = self.client.get(path)
        self.assertEqual(scene.status_code, 200, scene.data)
        self.client.force_authenticate(self.bob)
        moved = self.client.patch(path, {
            'kind': 'bed', 'parent': parcel, 'revision': scene.data['move_revision'],
            'ids': [bed], 'inferred': [], 'dx': 12, 'dy': 0,
        }, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        original = BatchOperation.objects.get(pk=moved.data['batch_id'])
        affected = original.revisions.get(entity_type='bed_layout')
        self.assertEqual((original.initiated_by_id, affected.actor_account_id),
                         (self.bob.pk, self.bob.pk))
        self.assertEqual(self._attribution(self.bob, affected).actor, 'self')
        self.assertEqual(self._attribution(self.alice, affected).actor, 'other')

        self.client.force_authenticate(self.alice)
        undone = self.client.post(f'{API}/history/batch/{original.pk}/revert/')
        self.assertEqual(undone.status_code, 200, undone.data)
        inverse = BatchOperation.objects.get(pk=undone.data['batch_id'])
        restored = inverse.revisions.get(entity_type='bed_layout')
        self.assertEqual((inverse.initiated_by_id, restored.actor_account_id),
                         (self.alice.pk, self.alice.pk))
        historical_name, occurred_at = affected.user_name, affected.created_at
        stale_batch = BatchOperation.objects.get(pk=original.pk)
        deletion = AccountDeletionRequest.objects.create(
            user=self.bob, deletion_requested_at=timezone.now(),
            scheduled_deletion_at=timezone.now(),
        )
        finalize_account_deletion(deletion=deletion)
        affected.refresh_from_db()
        original.refresh_from_db()
        self.assertIsNone(affected.actor_account_id)
        self.assertIsNone(original.initiated_by_id)
        # The deleted account's label goes with it; the event and its time stay (#2307).
        self.assertNotEqual(historical_name, '')
        self.assertEqual((affected.user_name, affected.created_at), ('', occurred_at))
        self.assertEqual(original.user_name, '')
        inverse.refresh_from_db()
        restored.refresh_from_db()
        self.assertEqual(
            (inverse.initiated_by_id, restored.actor_account_id), (self.alice.pk, self.alice.pk),
        )
        self.assertNotEqual(restored.user_name, '')
        unknown = self._attribution(self.alice, affected)
        self.assertEqual((unknown.actor, unknown.historical_name, unknown.occurred_at),
                         ('unknown', None, occurred_at))
        self.assertTrue(Project.objects.filter(pk=self.project.pk).exists())
        stale_reference = record_entity_revision(
            project=self.project, entity_type='bed_layout', object_id=affected.object_id,
            action='updated', snapshot=affected.snapshot, batch_operation=stale_batch,
            measure_usage=False,
        )
        stale_attempt = start_batch_operation(
            project=self.project, operation_type=BatchOperation.TYPE_REVERTED,
            initiated_by_id=self.bob.pk,
        )
        self.assertIsNone(stale_reference.actor_account_id)
        self.assertIsNone(stale_attempt.initiated_by_id)

    def test_season_pattern_attributes_the_edit_but_not_automatic_initialization(self):
        path = f'{API}/season-pattern/'
        defaults = self.client.get(path)
        self.assertEqual(defaults.status_code, 200, defaults.data)
        revisions = EntityRevision.objects.filter(
            project=self.project, entity_type='season_pattern',
        )
        self.assertIsNone(revisions.get(action='created').actor_account_id)
        self.client.force_authenticate(self.bob)
        changed = self.client.patch(path, {'start_day': 3, 'start_month': 2}, format='json')
        self.assertEqual(changed.status_code, 200, changed.data)
        self.assertEqual(revisions.latest('pk').actor_account_id, self.bob.pk)

    def test_mirror_refresh_uses_the_confirmed_geometry_actor_after_correction_undo(self):
        site = self._create('locations', {'name': 'Site', 'length_m': 24, 'width_m': 24})
        parcel = self._create('fields', {
            'location': site, 'name': 'Parcel', 'length_m': 12, 'width_m': 12,
        })
        bed = self._create('beds', {'field': parcel, 'name': 'Bed', 'length_m': 4, 'width_m': 2})
        future = date.today() + timedelta(days=14)
        season = self._create('seasons', {
            'start_date': future.isoformat(),
            'end_date': (future + timedelta(days=120)).isoformat(),
        })
        self.client.force_authenticate(self.bob)
        preview = self.client.post(f'{API}/growing-area-geometry/preview/', {
            'kind': 'bed', 'id': bed, 'action': 'physical_change', 'season': season,
            'length_m': 5, 'width_m': 2,
        }, format='json')
        self.assertEqual(preview.status_code, 200, preview.data)
        receipt = self.client.post(f'{API}/growing-area-geometry/confirm/', {
            'token': preview.data['token'], 'request_id': str(uuid4()),
        }, format='json')
        self.assertEqual(receipt.status_code, 200, receipt.data)
        change = BatchOperation.objects.get(pk=receipt.data['batch_id'])
        recorded = change.revisions.get(entity_type='bed', object_id=bed)
        self.assertEqual(recorded.actor_account_id, self.bob.pk)
        version = GrowingAreaGeometryVersion.objects.get(pk=receipt.data['version_id'])
        self.assertEqual(confirmed_geometry_revision_id(self.project, 'bed', bed, version),
                         recorded.pk)

        self.client.force_authenticate(self.alice)
        correction = self.client.post(f'{API}/growing-area-geometry/preview/', {
            'kind': 'bed', 'id': bed, 'action': 'correction',
            'version_id': receipt.data['version_id'], 'length_m': 6, 'width_m': 2,
        }, format='json')
        self.assertEqual(correction.status_code, 200, correction.data)
        corrected = self.client.post(f'{API}/growing-area-geometry/confirm/', {
            'token': correction.data['token'], 'request_id': str(uuid4()),
        }, format='json')
        self.assertEqual(corrected.status_code, 200, corrected.data)
        undo = self.client.post(f"{API}/history/batch/{corrected.data['batch_id']}/revert/")
        self.assertEqual(undo.status_code, 200, undo.data)
        change.refresh_from_db()
        self.assertGreater(change.context['_undo_revision'], change.context['revision_after'])
        self.assertIsNone(confirmed_geometry_revision_id(self.project, 'bed', bed, version))

        class EffectiveDate(date):
            @classmethod
            def today(cls):
                return future

        with patch('farm.services.growing_area_geometry.date', EffectiveDate):
            other_write = self.client.patch(f'{API}/locations/{site}/', {'name': 'Renamed site'},
                                            format='json')
        self.assertEqual(other_write.status_code, 200, other_write.data)
        mirrored = EntityRevision.objects.filter(
            project=self.project, entity_type='bed', object_id=bed,
        ).latest('pk')
        self.assertEqual(mirrored.snapshot[GEOMETRY_SOURCE_REVISION], recorded.pk)
        self.assertIsNone(mirrored.actor_account_id)
        attribution = self._attribution(self.alice, mirrored)
        self.assertEqual((attribution.actor, attribution.occurred_at),
                         ('other', recorded.created_at))


class HistoryActorMigrationTests(TransactionTestCase):
    def test_legacy_labels_and_timestamps_survive_without_an_inferred_actor(self):
        before = ('farm', '0184_preserve_superseded_geometry_setup')
        after = ('farm', '0185_entity_revision_actor_account')
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(latest))
        executor.migrate([before])
        apps = executor.loader.project_state([before]).apps
        user = apps.get_model('auth', 'User').objects.create(username='a-coinciding-name')
        project = apps.get_model('farm', 'Project').objects.create(name='Old garden')
        revision = apps.get_model('farm', 'EntityRevision').objects.create(
            project=project, entity_type='field', object_id=42, action='updated',
            snapshot={'id': 42, 'name': 'Old field'}, user_name=user.username,
        )
        executor = MigrationExecutor(connection)
        executor.migrate([after])
        migrated_apps = executor.loader.project_state([after]).apps
        revision_type = migrated_apps.get_model('farm', 'EntityRevision')
        migrated = revision_type.objects.get(pk=revision.pk)
        self.assertIsNone(migrated.actor_account_id)
        self.assertEqual((migrated.user_name, migrated.created_at, migrated.snapshot),
                         (revision.user_name, revision.created_at, revision.snapshot))
