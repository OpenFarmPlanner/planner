"""Row-lock regressions that only PostgreSQL can reproduce.

SQLite ignores `select_for_update()`, so these tests only prove something when
the suite runs with `TEST_DB_ENGINE=postgres` (the `backend-postgres-tests` CI
job runs them on every PR). PostgreSQL rejects `FOR UPDATE` on the
nullable side of an outer join, which `select_related()` on a nullable foreign
key produces unless the lock is limited with `of=('self',)`.
"""

from datetime import date

import pytest

from farm.models import CropTaskTemplate, Task
from farm.services.tasks import synchronize_plan_tasks
from farm.tests.test_task_generation import TaskTimingFixture

pytestmark = pytest.mark.postgres


@pytest.mark.django_db(transaction=True)
def test_history_writes_do_not_reattach_an_account_locked_for_deletion():
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction

    from farm.history.records import record_entity_revision, start_batch_operation
    from farm.models import BatchOperation, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL account finalization lock regression')
    actor = User.objects.create_user(username='deletion-lock-actor')
    project = Project.objects.create(name='Attribution lock', slug='attribution-lock')
    ProjectMembership.objects.create(project=project, user=actor, role='admin')
    prior_batch = start_batch_operation(
        project=project, operation_type=BatchOperation.TYPE_AREA_MOVE, initiated_by_id=actor.pk,
    )
    assert prior_batch.initiated_by_id == actor.pk

    def record_after_authorization():
        close_old_connections()
        try:
            batch = start_batch_operation(
                project=project, operation_type=BatchOperation.TYPE_AREA_MOVE,
                initiated_by_id=actor.pk,
            )
            revision = record_entity_revision(
                project=project, entity_type='bed', object_id=1, action='updated',
                snapshot={'id': 1}, batch_operation=prior_batch, measure_usage=False,
            )
            return batch.initiated_by_id, revision.actor_account_id
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=1) as executor, transaction.atomic():
        User.objects.select_for_update().get(pk=actor.pk)
        assert executor.submit(record_after_authorization).result(timeout=10) == (None, None)


@pytest.mark.django_db(transaction=True)
def test_concurrent_first_season_requests_create_one_period_and_its_pattern():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.models import Project, ProjectMembership, Season, SeasonPattern
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='concurrent-first-season')
    project = Project.objects.create(name='Concurrent first season', slug='concurrent-first-season')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    barrier = Barrier(2)

    def create_season(year, month):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user)
            barrier.wait(timeout=10)
            return client.post(
                '/openfarmplanner/api/seasons/create-first/',
                {'start_year': year, 'start_month': month}, format='json',
                HTTP_X_PROJECT_ID=str(project.pk),
            )
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(create_season, 2027, 1)
        second = executor.submit(create_season, 2028, 10)
        accepted, rejected = sorted(
            (first.result(timeout=30), second.result(timeout=30)),
            key=lambda response: response.status_code,
        )
    assert accepted.status_code == 201, accepted.data
    assert rejected.status_code == 409, rejected.data
    assert rejected.data['code'] == 'first_season_unavailable'
    season = Season.objects.get(project=project)
    pattern = SeasonPattern.objects.get(project=project)
    assert season.pk == accepted.data['id']
    assert (pattern.start_day, pattern.start_month) == (1, season.start_date.month)


@pytest.mark.django_db(transaction=True)
def test_two_projects_cannot_claim_the_same_import_uuid_concurrently():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from unittest.mock import patch
    from uuid import uuid4

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.history.records import start_batch_operation
    from farm.models import BatchOperation, Crop, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != "postgresql":
        pytest.skip("PostgreSQL unique-key race regression")
    user = User.objects.create_user(username="import-uuid-race-owner")
    projects = [
        Project.objects.create(name=f"Import race {n}", slug=f"import-race-{n}") for n in range(2)
    ]
    for project in projects:
        ProjectMembership.objects.create(project=project, user=user, role="admin")
    identifier = str(uuid4())
    barrier = Barrier(2)

    def synchronized_start(**kwargs):
        barrier.wait(timeout=10)
        return start_batch_operation(**kwargs)

    def import_once(project_id):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(User.objects.get(pk=user.pk))
            client.credentials(HTTP_X_PROJECT_ID=str(project_id))
            return client.post(
                "/openfarmplanner/api/crops/import/apply/",
                {
                    "items": [{"name": "UUID race crop"}],
                    "phase": "crops",
                    "import_operation_id": identifier,
                },
                format="json",
            ).status_code
        finally:
            close_old_connections()

    with patch(
        "farm.history.import_operations.start_batch_operation", side_effect=synchronized_start
    ):
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(import_once, project.pk) for project in projects]
            outcomes = [future.result(timeout=30) for future in futures]
    assert sorted(outcomes) == [200, 409]
    assert BatchOperation.objects.filter(request_id=identifier).count() == 1
    assert Crop.objects.filter(project__in=projects).count() == 1


class PlanTaskSynchronizationLockTest(TaskTimingFixture):
    def setUp(self) -> None:
        super().setUp()
        self.client.defaults["HTTP_X_SEASON_ID"] = str(self.season.pk)

    def test_updating_plan_dates_synchronizes_automatic_and_template_tasks(self) -> None:
        CropTaskTemplate.objects.create(
            project=self.project, crop=self.crop, title='Water',
            reference_event='planting', day_offset=-7,
        )
        plan = self.plan(cultivation_type='pre_cultivation')
        synchronize_plan_tasks(plan)

        response = self.client.patch(f'/api/planting-plans/{plan.pk}/', {
            'planting_date': '2026-06-01',
        }, format='json')

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            Task.objects.get(planting_plan=plan, origin='template').due_date, date(2026, 5, 25),
        )
        self.assertEqual(
            Task.objects.get(planting_plan=plan, source_key__endswith=':planting').due_date,
            date(2026, 6, 1),
        )

    def test_synchronizing_a_draft_plan_without_crop_succeeds(self) -> None:
        plan = self.plan(crop=None)

        synchronize_plan_tasks(plan)

        self.assertFalse(Task.objects.filter(planting_plan=plan, origin='automatic').exists())


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize('establish_link', [True, False])
@pytest.mark.parametrize('variety', ['', 'Concurrent synthetic variety'])
def test_concurrent_library_imports_create_one_project_row(establish_link, variety):
    """The project lock serializes identity checks even before a crop exists."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection

    from crops.models import CropSpecies
    from farm.models import Crop, Project, PublicCrop
    from farm.services.public_crops import CropLinkConflictError, import_public_crop_into_project
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='concurrent-library-user')
    project = Project.objects.create(name='Concurrent library import', slug='concurrent-library')
    species = CropSpecies.objects.create(name='Concurrent synthetic Tomato')
    entry = PublicCrop.objects.create(name=species.name, crop_species=species, variety=variety,
                                     status='published', created_by=user)
    barrier = Barrier(2)

    def import_once():
        close_old_connections()
        try:
            local_project = Project.objects.get(pk=project.pk)
            public_crop = PublicCrop.objects.get(pk=entry.pk)
            barrier.wait(timeout=10)
            try:
                return import_public_crop_into_project(
                    public_crop=public_crop, project=local_project,
                    establish_link=establish_link, base_version=entry.version,
                )[0].pk
            except CropLinkConflictError:
                if establish_link:
                    raise
                return None
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(import_once) for _ in range(2)]
        ids = [future.result(timeout=30) for future in futures]
    if establish_link:
        assert ids[0] == ids[1]
    else:
        assert ids.count(None) == 1
    assert Crop.objects.filter(project=project, crop_species=species, variety=variety).count() == 1


@pytest.mark.django_db(transaction=True)
def test_direct_general_create_cannot_race_a_library_import():
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction

    from crops.models import CropSpecies
    from farm.crops.serializers.crops import CropSerializer
    from farm.models import Crop, Project, PublicCrop
    from farm.services.crop_inheritance import GeneralCropIdentityConflict
    from farm.services.public_crops import import_public_crop_into_project
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='direct-import-race')
    project = Project.objects.create(name='Direct import race', slug='direct-import-race')
    species = CropSpecies.objects.create(name='Direct import race species')
    entry = PublicCrop.objects.create(name=species.name, crop_species=species,
                                     status='published', created_by=user)

    def direct_create():
        close_old_connections()
        try:
            with pytest.raises(GeneralCropIdentityConflict):
                CropSerializer().create({
                    'project': project, 'crop_species': species, 'name': 'Other label',
                })
        finally:
            close_old_connections()

    with transaction.atomic():
        Project.objects.select_for_update().get(pk=project.pk)
        with ThreadPoolExecutor(max_workers=1) as executor:
            executor.submit(direct_create).result(timeout=15)
        imported, _ = import_public_crop_into_project(public_crop=entry, project=project)
    assert Crop.objects.filter(project=project, crop_species=species).get().pk == imported.pk


@pytest.mark.django_db(transaction=True)
def test_companion_write_cannot_interleave_with_a_link_confirmation():
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction
    from rest_framework.test import APIClient

    from farm.models import Crop, CropCompanion, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='companion-link-race', is_active=True)
    project = Project.objects.create(name='Companion link race', slug='companion-link-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    crop = Crop.objects.create(project=project, name='Companion race tomato')
    neighbour = Crop.objects.create(project=project, name='Companion race cabbage')

    def change_companions():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            return client.post('/api/crop-companions/', {
                'crop': crop.pk, 'companion_crop': neighbour.pk, 'kind': 'good',
            }, format='json', HTTP_X_PROJECT_ID=str(project.pk)).status_code
        finally:
            close_old_connections()

    with transaction.atomic():
        Project.objects.select_for_update().get(pk=project.pk)
        with ThreadPoolExecutor(max_workers=1) as executor:
            assert executor.submit(change_companions).result(timeout=15) == 409
    assert not CropCompanion.objects.filter(project=project).exists()


@pytest.mark.django_db(transaction=True)
def test_concurrent_one_time_copies_only_accept_one_preview_confirmation():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection

    from farm.models import Crop, Project, PublicCrop
    from farm.services.public_crops import (
        CropLinkConflictError,
        link_project_crop_to_public_reference,
    )
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='concurrent-library-copy')
    project = Project.objects.create(name='Concurrent copy', slug='concurrent-library-copy')
    crop = Crop.objects.create(project=project, name='Copy crop', growth_duration_days=90)
    entry = PublicCrop.objects.create(name=crop.name, status='published', created_by=user,
                                     growth_duration_days=110)
    expected = crop.updated_at.isoformat()
    barrier = Barrier(2)

    def copy_once():
        close_old_connections()
        try:
            local = Crop.objects.get(pk=crop.pk)
            public = PublicCrop.objects.get(pk=entry.pk)
            barrier.wait(timeout=10)
            try:
                link_project_crop_to_public_reference(
                    crop=local, public_crop=public, pull_fields=['growth_duration_days'],
                    base_version=entry.version, expected_updated_at=expected, establish_link=False,
                )
                return 'copied'
            except CropLinkConflictError:
                return 'stale'
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda _: copy_once(), range(2)))
    assert sorted(results) == ['copied', 'stale']
    crop.refresh_from_db()
    assert crop.growth_duration_days == 110
    assert crop.source_public_crop_id is None
    assert crop.derived_from_public_crop_id == entry.pk
    entry.refresh_from_db()
    assert entry.growth_duration_days == 110
    assert entry.version == 1


@pytest.mark.django_db(transaction=True)
def test_library_sync_refuses_a_concurrent_project_identity_write():
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction
    from rest_framework.test import APIClient

    from farm.models import Crop, Project, ProjectMembership, PublicCrop
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='sync-project-race')
    project = Project.objects.create(name='Sync project race', slug='sync-project-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    entry = PublicCrop.objects.create(name='Synthetic sync', status='published', created_by=user)
    crop = Crop.objects.create(project=project, name='Synthetic local',
                               source_public_crop=entry, source_public_version=entry.version)

    def sync():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            return client.post(f'/api/crops/{crop.pk}/public-sync/', {
                'public_crop_id': entry.pk, 'base_version': entry.version,
                'pull_fields': ['name'], 'push_fields': [],
            }, format='json', HTTP_X_PROJECT_ID=str(project.pk))
        finally:
            close_old_connections()

    with transaction.atomic():
        Project.objects.select_for_update().get(pk=project.pk)
        with ThreadPoolExecutor(max_workers=1) as executor:
            response = executor.submit(sync).result(timeout=15)
    assert response.status_code == 409
    assert response.data['code'] == 'crop_name_conflict'
    crop.refresh_from_db()
    assert crop.name == 'Synthetic local'


@pytest.mark.django_db(transaction=True)
def test_library_sync_translates_a_real_postgres_name_race_after_rollback():
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import patch

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.models import Crop, EntityRevision, Project, ProjectMembership, PublicCrop
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL constraint-race regression')
    user = User.objects.create_user(username='sync-constraint-race')
    project = Project.objects.create(name='Sync constraint race', slug='sync-constraint-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    entry = PublicCrop.objects.create(
        name='Synthetic conflict', status='published', created_by=user,
    )
    target = Crop.objects.create(project=project, name='Synthetic conflict (2)',
                                 source_public_crop=entry, source_public_version=entry.version)
    other = Crop.objects.create(project=project, name='Synthetic unclaimed')
    from farm.history.project_restore import ensure_project_checkpoint

    ensure_project_checkpoint(project)
    before = Crop.objects.filter(pk=target.pk).values().get()
    revisions = list(EntityRevision.objects.filter(object_id=target.pk).values())
    save = Crop.save

    def competing_write():
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET lock_timeout = '5s'")
            # An older writer bypasses the cooperative project lock. Updating an
            # existing row does not need to recheck its unchanged project FK.
            Crop.objects.filter(pk=other.pk).update(
                name='Synthetic conflict', name_normalized='synthetic conflict',
            )
        finally:
            close_old_connections()

    def save_after_race(instance, *args, **kwargs):
        if instance.pk == target.pk:
            with ThreadPoolExecutor(max_workers=1) as executor:
                executor.submit(competing_write).result(timeout=15)
        return save(instance, *args, **kwargs)

    client = APIClient()
    client.force_authenticate(user=user)
    with patch.object(Crop, 'save', new=save_after_race):
        response = client.post(f'/api/crops/{target.pk}/public-sync/', {
            'public_crop_id': entry.pk, 'base_version': entry.version,
            'pull_fields': ['name'], 'push_fields': [],
        }, format='json', HTTP_X_PROJECT_ID=str(project.pk))
    assert response.status_code == 409
    assert response.data['code'] == 'crop_name_conflict'
    assert Crop.objects.filter(pk=target.pk).values().get() == before
    assert list(EntityRevision.objects.filter(object_id=target.pk).values()) == revisions
    other.refresh_from_db()
    assert other.name == 'Synthetic conflict'


@pytest.mark.django_db(transaction=True)
def test_new_library_import_translates_a_real_postgres_general_name_race():
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import patch

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.models import Crop, Project, ProjectMembership, PublicCrop
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL import constraint-race regression')
    user = User.objects.create_user(username='import-constraint-race')
    project = Project.objects.create(name='Import constraint race', slug='import-constraint-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    entry = PublicCrop.objects.create(
        name='Synthetic raced import', status='published', created_by=user,
    )
    other = Crop.objects.create(project=project, name='Synthetic unclaimed import')
    from farm.history.project_restore import ensure_project_checkpoint

    ensure_project_checkpoint(project)
    save = Crop.save

    def competing_write():
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET lock_timeout = '5s'")
            Crop.objects.filter(pk=other.pk).update(
                name=entry.name, name_normalized='synthetic raced import',
            )
        finally:
            close_old_connections()

    def save_after_race(crop, *args, **kwargs):
        if crop.pk is None and crop.project_id == project.pk:
            with ThreadPoolExecutor(max_workers=1) as executor:
                executor.submit(competing_write).result(timeout=15)
        return save(crop, *args, **kwargs)

    client = APIClient()
    client.force_authenticate(user=user)
    with patch.object(Crop, 'save', new=save_after_race):
        response = client.post(f'/api/public-crops/{entry.pk}/import/', {
            'base_version': entry.version, 'expected_project_id': project.pk,
        }, format='json', HTTP_X_PROJECT_ID=str(project.pk))
    assert response.status_code == 409
    assert response.data['code'] == 'crop_name_conflict'
    assert list(Crop.objects.filter(project=project).values_list('pk', flat=True)) == [other.pk]
    other.refresh_from_db()
    assert other.name == entry.name


@pytest.mark.django_db(transaction=True)
def test_concurrent_selected_variety_imports_commit_one_complete_scope():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection

    from crops.models import CropSpecies
    from farm.models import Crop, Project, PublicCrop
    from farm.services.public_crop_import_selection import import_public_crop_selection
    from farm.tests.api_base import User

    if connection.vendor != "postgresql":
        pytest.skip("PostgreSQL row-lock regression")
    user = User.objects.create_user(username="concurrent-selection-user")
    project = Project.objects.create(name="Concurrent selection", slug="concurrent-selection")
    species = CropSpecies.objects.create(name="Concurrent selection carrot")
    entries = [
        PublicCrop.objects.create(
            name=species.name, crop_species=species, variety=variety, status="published"
        )
        for variety in ("", "One", "Two", "Three")
    ]
    decisions = [
        {
            "public_crop_id": entry.pk,
            "base_version": entry.version,
            "link_to_library": True,
            "mode": "auto",
        }
        for entry in entries
    ]
    barrier = Barrier(2)

    def import_once():
        close_old_connections()
        try:
            barrier.wait(timeout=10)
            return import_public_crop_selection(
                parent=entries[0], project=project, decisions=decisions, user=user, language="en"
            )
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(import_once) for _ in range(2)]
        results = [future.result(timeout=30) for future in futures]
    assert {entry["crop_id"] for entry in results[0]} == {entry["crop_id"] for entry in results[1]}
    assert sorted(entry["operation"] for result in results for entry in result) == (
        ["created"] * 4 + ["unchanged"] * 4
    )
    assert Crop.objects.filter(project=project).count() == 4


@pytest.mark.django_db(transaction=True)
def test_existing_baseline_mutations_cannot_enter_an_import_capture_window():
    from concurrent.futures import ThreadPoolExecutor
    from uuid import uuid4

    from django.db import close_old_connections, connection, transaction
    from rest_framework.test import APIClient

    from farm.history.import_operations import execute_import_request
    from farm.history.project_restore import ensure_project_checkpoint
    from farm.models import BatchOperation, Crop, Project, ProjectMembership, Task
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL import capture isolation regression')
    user = User.objects.create_user(username='import-window-user')
    project = Project.objects.create(name='Import window', slug='import-window')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    task = Task.objects.create(project=project, title='Independent original task')
    ensure_project_checkpoint(project)

    def update_task():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            return client.patch(f'/api/tasks/{task.pk}/', {'title': 'Independent later edit'},
                                format='json', HTTP_X_PROJECT_ID=str(project.pk))
        finally:
            close_old_connections()

    def run():
        with ThreadPoolExecutor(max_workers=1) as pool:
            response = pool.submit(update_task).result(timeout=15)
        assert response.status_code == 409
        crop = Crop.objects.create(project=project, name='Import-owned crop')
        return {'results': [{'status': 'created', 'crop_id': crop.pk}]}

    with transaction.atomic():
        execute_import_request(project, request_id=str(uuid4()), actor_id=user.pk,
                               actor_label=user.username, phase='finalize', run=run)
    task.refresh_from_db()
    assert task.title == 'Independent original task'
    batch = BatchOperation.objects.get(project=project, operation_type='crop_import')
    assert 'task' not in batch.context['_import_changes']
    assert update_task().status_code == 200
    client = APIClient()
    client.force_authenticate(user=user)
    response = client.post(f'/api/history/batch/{batch.pk}/revert/',
                           HTTP_X_PROJECT_ID=str(project.pk))
    assert response.status_code == 200
    task.refresh_from_db()
    assert task.title == 'Independent later edit'


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize('operation', ['undelete', 'restore', 'public-sync'])
def test_variety_constraint_race_rolls_back_restore_and_sync(operation):
    from concurrent.futures import ThreadPoolExecutor
    from unittest.mock import patch

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.history.project_restore import ensure_project_checkpoint
    from farm.models import Crop, EntityRevision, Project, ProjectMembership, PublicCrop, Supplier
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL variety constraint-race regression')
    user = User.objects.create_user(username=f'variety-race-{operation}')
    project = Project.objects.create(name='Variety race', slug=f'variety-race-{operation}')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    supplier = Supplier.objects.create(project=project, name='Synthetic supplier')
    entry = PublicCrop.objects.create(
        name='Synthetic', variety='New', status='published', created_by=user,
    )
    target = Crop.objects.create(
        project=project, name='Synthetic', variety='New', supplier=supplier,
        source_public_crop=entry, source_public_version=entry.version,
    )
    revision = EntityRevision.objects.filter(entity_type='crop', object_id=target.pk).latest('pk')
    if operation == 'undelete':
        from django.utils import timezone

        target.deleted_at = timezone.now()
        target.save()
    else:
        target.variety = 'Old'
        target.save()
    other = Crop.objects.create(
        project=project, name='Synthetic', variety='Unclaimed', supplier=supplier,
    )
    ensure_project_checkpoint(project)
    before = Crop.all_objects.filter(pk=target.pk).values().get()
    revisions = list(EntityRevision.objects.filter(project=project).order_by('pk').values())
    save = Crop.save

    def competing_write():
        close_old_connections()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SET lock_timeout = '5s'")
            Crop.objects.filter(pk=other.pk).update(variety='New', variety_normalized='new')
        finally:
            close_old_connections()

    def save_after_race(instance, *args, **kwargs):
        if instance.pk == target.pk:
            with ThreadPoolExecutor(max_workers=1) as executor:
                executor.submit(competing_write).result(timeout=15)
        return save(instance, *args, **kwargs)

    client = APIClient()
    client.force_authenticate(user=user)
    payload = {
        'undelete': {}, 'restore': {'history_id': revision.pk},
        'public-sync': {'public_crop_id': entry.pk, 'base_version': entry.version,
                        'pull_fields': ['variety'], 'push_fields': []},
    }[operation]
    with patch.object(Crop, 'save', new=save_after_race):
        response = client.post(f'/api/crops/{target.pk}/{operation}/', payload,
                               format='json', HTTP_X_PROJECT_ID=str(project.pk))
    assert response.status_code == 409
    assert response.data['code'] == 'crop_variety_conflict'
    assert Crop.all_objects.filter(pk=target.pk).values().get() == before
    assert list(EntityRevision.objects.filter(project=project).order_by('pk').values()) == revisions
    other.refresh_from_db()
    assert other.variety == 'New'


@pytest.mark.django_db(transaction=True)
def test_crop_rename_reads_the_current_sibling_group_after_locking():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from django.contrib.sessions.middleware import SessionMiddleware
    from django.db import close_old_connections, connection
    from rest_framework.test import APIRequestFactory, force_authenticate

    from farm.crops.views.crops import CropViewSet
    from farm.history.project_restore import ensure_project_checkpoint
    from farm.models import Crop, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL crop rename lock regression')
    user = User.objects.create_user(username='crop-rename-lock-owner')
    project = Project.objects.create(name='Rename ordering', slug='rename-ordering')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    general, first, second = [
        Crop.objects.create(project=project, name='Original crop', variety=variety)
        for variety in ('', 'First variety', 'Second variety')
    ]
    ensure_project_checkpoint(project)
    second_at_lock = Event()
    first_finished = Event()
    # Dispatch the normal DRF action without Django's request-wide transaction.
    # The checkpoint's separate lock can then complete before the rename races.
    update_crop = CropViewSet.as_view({'patch': 'partial_update'})

    def rename(pk, name):
        request = APIRequestFactory().patch(
            f'/api/crops/{pk}/', {'name': name}, format='json',
            HTTP_X_PROJECT_ID=str(project.pk),
        )
        SessionMiddleware(update_crop).process_request(request)
        force_authenticate(request, user=user)
        return update_crop(request, pk=pk)

    def rename_second():
        close_old_connections()
        read_crop = False

        def wait_before_project_lock(execute, sql, params, many, context):
            nonlocal read_crop
            if 'FROM "farm_crop"' in sql and sql.startswith('SELECT'):
                read_crop = True
            if (
                read_crop and not second_at_lock.is_set()
                and 'FROM "farm_project"' in sql and 'FOR UPDATE' in sql
            ):
                second_at_lock.set()
                assert first_finished.wait(timeout=15)
            return execute(sql, params, many, context)

        try:
            with connection.execute_wrapper(wait_before_project_lock):
                return rename(second.pk, 'Final crop')
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(rename_second)
        try:
            if not second_at_lock.wait(timeout=15):
                outcome = pending.result(timeout=5)
                pytest.fail(f'The second request did not reach its rename lock: {outcome.data}')
            first_response = rename(first.pk, 'Intermediate crop')
            assert first_response.status_code == 200, first_response.data
            assert Crop.objects.filter(project=project, name='Intermediate crop').count() == 3
        finally:
            first_finished.set()
        second_response = pending.result(timeout=15)

    assert second_response.status_code == 200, second_response.data
    stored = Crop.objects.filter(project=project).values_list('pk', 'name', 'name_normalized')
    assert set(stored) == {
        (crop.pk, 'Final crop', 'final crop') for crop in (general, first, second)
    }


@pytest.mark.django_db(transaction=True)
def test_crop_restore_locks_shared_references_until_save(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    from django.db import OperationalError, close_old_connections, connection, transaction
    from rest_framework.test import APIClient

    from crops.models import CropSpecies, PlantFamily
    from farm.history.records import _serialize_instance
    from farm.models import Crop, EntityRevision, Project, ProjectMembership, PublicCrop
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL crop restore reference locks')
    user = User.objects.create_user(username='crop-restore-reference-owner')
    project = Project.objects.create(name='Restore references', slug='restore-references')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    crop = Crop.objects.create(project=project, name='Restore reference crop')
    species = CropSpecies.objects.create(name='Restore reference species')
    family = PlantFamily.objects.create(botanical_name='Restore-testaceae')
    entry = PublicCrop.objects.create(
        name=species.name, crop_species=species, status='published', created_by=user,
    )
    version = EntityRevision.objects.create(
        project=project, entity_type='crop', object_id=crop.pk,
        action=EntityRevision.ACTION_UPDATED,
        snapshot={
            **_serialize_instance(crop), 'crop_species_id': species.pk, 'crop_family_id': family.pk,
            'source_public_crop_id': entry.pk, 'derived_from_public_crop_id': entry.pk,
        },
    )

    def check_reference_locks():
        close_old_connections()
        try:
            for reference in (species, family, entry):
                with pytest.raises(OperationalError) as locked, transaction.atomic():
                    type(reference).objects.select_for_update(nowait=True).get(pk=reference.pk)
                cause = locked.value.__cause__
                sqlstate = getattr(cause, 'sqlstate', None) or getattr(cause, 'pgcode', None)
                assert sqlstate == '55P03'
        finally:
            close_old_connections()

    original_save = Crop.save

    def save_with_lock_check(instance, *args, **kwargs):
        if instance.pk == crop.pk:
            with ThreadPoolExecutor(max_workers=1) as executor:
                executor.submit(check_reference_locks).result(timeout=15)
        return original_save(instance, *args, **kwargs)

    monkeypatch.setattr(Crop, 'save', save_with_lock_check)
    client = APIClient()
    client.force_authenticate(user=user)
    response = client.post(
        f'/api/crops/{crop.pk}/restore/', {'history_id': version.pk}, format='json',
        HTTP_X_PROJECT_ID=str(project.pk),
    )
    assert response.status_code == 200, response.data
    crop.refresh_from_db()
    assert (crop.crop_species_id, crop.crop_family_id, crop.source_public_crop_id) == (
        species.pk, family.pk, entry.pk,
    )


@pytest.mark.django_db(transaction=True)
def test_crop_delete_reads_image_under_the_restore_project_lock(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    from django.contrib.sessions.middleware import SessionMiddleware
    from django.db import OperationalError, close_old_connections, connection, transaction
    from rest_framework.test import APIRequestFactory, force_authenticate

    from farm.crops.views.crops import CropViewSet
    from farm.models import Crop, MediaFile, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL image deletion and restore serialization')
    user = User.objects.create_user(username='crop-delete-image-owner')
    project = Project.objects.create(name='Crop image deletion', slug='crop-image-deletion')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    image = MediaFile.objects.create(project=project, storage_path='synthetic-delete-image.png')
    crop = Crop.objects.create(project=project, name='Crop with image', image_file=image)

    def check_project_lock():
        close_old_connections()
        try:
            with pytest.raises(OperationalError) as locked, transaction.atomic():
                Project.objects.select_for_update(nowait=True).get(pk=project.pk)
            cause = locked.value.__cause__
            sqlstate = getattr(cause, 'sqlstate', None) or getattr(cause, 'pgcode', None)
            assert sqlstate == '55P03'
        finally:
            close_old_connections()

    get_object = CropViewSet.get_object

    def get_crop_after_lock(view):
        with ThreadPoolExecutor(max_workers=1) as executor:
            executor.submit(check_project_lock).result(timeout=15)
        return get_object(view)

    monkeypatch.setattr(CropViewSet, 'get_object', get_crop_after_lock)
    # The view's own lock matters even without the request-wide transaction.
    delete_crop = CropViewSet.as_view({'delete': 'destroy'})
    request = APIRequestFactory().delete(
        f'/api/crops/{crop.pk}/', HTTP_X_PROJECT_ID=str(project.pk),
    )
    SessionMiddleware(delete_crop).process_request(request)
    force_authenticate(request, user=user)
    response = delete_crop(request, pk=crop.pk)

    assert response.status_code == 204
    image.refresh_from_db()
    assert image.orphaned_at is not None


@pytest.mark.django_db(transaction=True)
def test_supplierless_undeletes_cannot_create_duplicate_varieties_concurrently():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection
    from django.utils import timezone
    from rest_framework.test import APIClient

    from farm.history.project_restore import ensure_project_checkpoint
    from farm.models import Crop, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL supplierless identity lock regression')
    user = User.objects.create_user(username='supplierless-race')
    project = Project.objects.create(name='Supplierless race', slug='supplierless-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    targets = [Crop.objects.create(project=project, name='Carrot', variety='Nantes',
                                   deleted_at=timezone.now()) for _ in range(2)]
    ensure_project_checkpoint(project)
    barrier = Barrier(2)

    def restore(pk):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            barrier.wait(timeout=10)
            return client.post(f'/api/crops/{pk}/undelete/', format='json',
                               HTTP_X_PROJECT_ID=str(project.pk)).status_code
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = list(executor.map(restore, [crop.pk for crop in targets]))
    assert sorted(statuses) == [200, 409]
    assert Crop.objects.filter(project=project, name='Carrot', variety='Nantes').count() == 1


@pytest.mark.django_db(transaction=True)
def test_concurrent_token_plan_creations_cannot_overfill_one_bed():
    from concurrent.futures import ThreadPoolExecutor
    from datetime import date
    from decimal import Decimal
    from threading import Barrier
    from unittest.mock import patch
    from uuid import uuid4

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.models import (
        Bed,
        Crop,
        Field,
        Location,
        PlantingPlan,
        Project,
        ProjectApiToken,
        ProjectMembership,
        Season,
    )
    from farm.planning import import_views
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='token-capacity-race-owner')
    project = Project.objects.create(name='Capacity race', slug='token-capacity-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    season = Season.objects.create(
        project=project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
    )
    location = Location.objects.create(project=project, name='Site')
    field = Field.objects.create(project=project, location=location, name='Parcel A')
    bed = Bed.objects.create(project=project, field=field, name='Bed 1', area_sqm=Decimal('15'))
    Crop.objects.create(
        project=project, name='Kopfsalat', cultivation_types=['direct_sowing'],
        growth_duration_days=50, harvest_duration_days=14,
    )
    raw_keys = [
        ProjectApiToken.create_token(
            project=project, user=user, name=f'Race script {n}',
            scope=ProjectApiToken.SCOPE_WRITE,
        )[1]
        for n in range(2)
    ]
    barrier = Barrier(2)
    original_checkpoint = import_views.ensure_project_checkpoint

    def synchronized_checkpoint(*args, **kwargs):
        barrier.wait(timeout=10)
        return original_checkpoint(*args, **kwargs)

    def create_once(raw):
        close_old_connections()
        try:
            client = APIClient()
            response = client.post(
                '/api/planting-plan-imports/apply/',
                {
                    'plans': [{
                        'bed_id': bed.pk, 'crop': 'Kopfsalat',
                        'planned_planting_date': '2031-04-01', 'area_usage_sqm': 10,
                    }],
                    'request_id': str(uuid4()),
                },
                format='json',
                HTTP_AUTHORIZATION=f'Bearer {raw}',
                HTTP_X_SEASON_ID=str(season.pk),
            )
            return response.status_code, response.data.get('code')
        finally:
            close_old_connections()

    with patch.object(
        import_views, 'ensure_project_checkpoint', side_effect=synchronized_checkpoint,
    ):
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(create_once, raw) for raw in raw_keys]
            outcomes = sorted(future.result(timeout=30) for future in futures)
    # The loser either fails fast on the project lock (retryable) or, if the
    # winner committed first, sees the saved plan and its row no longer fits.
    assert outcomes[0] == (200, None)
    assert outcomes[1] in {
        (409, 'layout_allocation_busy'), (409, 'planting_plan_import_empty'),
    }
    assert PlantingPlan.objects.filter(project=project, bed=bed).count() == 1


@pytest.mark.django_db(transaction=True)
def test_concurrent_token_plan_updates_cannot_overfill_one_bed():
    from concurrent.futures import ThreadPoolExecutor
    from datetime import date
    from decimal import Decimal
    from threading import Barrier
    from unittest.mock import patch

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from farm.history import project_restore
    from farm.models import (
        Bed,
        Crop,
        Field,
        Location,
        PlantingPlan,
        Project,
        ProjectApiToken,
        ProjectMembership,
        Season,
    )
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='token-update-race-owner')
    project = Project.objects.create(name='Update race', slug='token-update-race')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    season = Season.objects.create(
        project=project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
    )
    location = Location.objects.create(project=project, name='Site')
    field = Field.objects.create(project=project, location=location, name='Parcel A')
    target = Bed.objects.create(project=project, field=field, name='Bed 1', area_sqm=Decimal('15'))
    elsewhere = [
        Bed.objects.create(project=project, field=field, name=f'Bed {n}', area_sqm=Decimal('15'))
        for n in (2, 3)
    ]
    lettuce = Crop.objects.create(
        project=project, name='Kopfsalat', cultivation_types=['direct_sowing'],
        growth_duration_days=50, harvest_duration_days=14,
    )
    plans = [
        PlantingPlan.objects.create(
            project=project, season=season, crop=lettuce, bed=bed,
            planting_date=date(2031, 4, 1), area_usage_sqm=Decimal('10'),
            cultivation_type='direct_sowing',
        )
        for bed in elsewhere
    ]
    raw_keys = [
        ProjectApiToken.create_token(
            project=project, user=user, name=f'Race script {n}',
            scope=ProjectApiToken.SCOPE_WRITE,
        )[1]
        for n in range(2)
    ]
    barrier = Barrier(2)
    original_checkpoint = project_restore.ensure_project_checkpoint

    def synchronized_checkpoint(*args, **kwargs):
        barrier.wait(timeout=10)
        return original_checkpoint(*args, **kwargs)

    def move_once(raw, plan):
        close_old_connections()
        try:
            response = APIClient().patch(
                f'/api/planting-plans/{plan.pk}/',
                {'bed': target.pk, 'expected_updated_at': plan.updated_at.isoformat()},
                format='json',
                HTTP_AUTHORIZATION=f'Bearer {raw}',
                HTTP_X_SEASON_ID=str(season.pk),
            )
            return response.status_code, response.data.get('code')
        finally:
            close_old_connections()

    with patch.object(
        project_restore, 'ensure_project_checkpoint', side_effect=synchronized_checkpoint,
    ):
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(move_once, raw, plan) for raw, plan in zip(raw_keys, plans, strict=True)
            ]
            outcomes = sorted(future.result(timeout=30) for future in futures)
    # The loser either fails fast on the project lock (retryable) or, if the
    # winner committed first, no longer fits the bed.
    assert outcomes[0] == (200, None)
    assert outcomes[1] in {(409, 'layout_allocation_busy'), (409, 'bed_capacity_exceeded')}
    assert PlantingPlan.objects.filter(project=project, bed=target).count() == 1


def _contribution_message_race_fixture(slug: str):
    """A pending contribution with a moderator question, for the #2753 races."""
    from django.utils import timezone

    from crops.models import CropSpecies
    from crops.permissions import grant_public_library_moderator_access
    from farm.models import (
        PublicCrop,
        PublicCropChangeProposal,
        PublicCropChangeProposalMessage,
    )
    from farm.services.public_crop_proposals import edit_proposal_base
    from farm.tests.api_base import User

    contributor = User.objects.create_user(username=f'{slug}-contributor')
    moderator = User.objects.create_user(username=f'{slug}-moderator')
    grant_public_library_moderator_access(moderator)
    species = CropSpecies.objects.create(name=f'{slug} species', status='published')
    entry = PublicCrop.objects.create(
        name=f'{slug} crop', crop_species=species, status='published', created_by=moderator,
        growth_duration_pre_cultivation_days=75, version=1, published_at=timezone.now(),
    )
    proposal = PublicCropChangeProposal.objects.create(
        public_crop=entry, proposed_by=contributor, summary='Race',
        proposed_data={'growth_duration_pre_cultivation_days': 80},
        **edit_proposal_base(entry, ['growth_duration_pre_cultivation_days']),
    )
    PublicCropChangeProposalMessage.objects.create(
        proposal=proposal, author=moderator, body='Which source?',
        author_role=PublicCropChangeProposalMessage.ROLE_MODERATOR,
    )
    return contributor, moderator, proposal


def _run_while_contribution_is_locked(proposal_id, change, worker):
    """Start `worker` while this transaction holds the contribution's row lock
    and applies `change`; return the worker's result after the commit."""
    import time
    from concurrent.futures import ThreadPoolExecutor

    from django.db import transaction

    from farm.models import PublicCropChangeProposal

    with ThreadPoolExecutor(max_workers=1) as executor:
        with transaction.atomic():
            locked = (
                PublicCropChangeProposal.objects.select_for_update(of=('self',))
                .get(pk=proposal_id)
            )
            future = executor.submit(worker)
            time.sleep(0.5)
            assert not future.done(), 'the message must wait for the contribution lock'
            change(locked)
        return future.result(timeout=15)


@pytest.mark.django_db(transaction=True)
def test_contribution_reply_waits_for_a_concurrent_withdrawal():
    from django.db import close_old_connections, connection
    from django.utils import timezone

    from farm.models import PublicCropChangeProposal, PublicCropChangeProposalMessage
    from farm.services.contribution_messages import (
        ContributionMessageError,
        send_contributor_message,
    )

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    contributor, _moderator, proposal = _contribution_message_race_fixture('reply-withdraw')

    def reply():
        close_old_connections()
        try:
            send_contributor_message(proposal_id=proposal.pk, user=contributor, body='Catalogue')
        except ContributionMessageError as error:
            return error.code
        finally:
            close_old_connections()
        return 'sent'

    def withdraw(locked):
        locked.status = PublicCropChangeProposal.STATUS_WITHDRAWN
        locked.active_dedupe_key = None
        locked.withdrawn_at = timezone.now()
        locked.save(update_fields=['status', 'active_dedupe_key', 'withdrawn_at', 'updated_at'])

    assert _run_while_contribution_is_locked(proposal.pk, withdraw, reply) == (
        'contribution_messages_closed'
    )
    assert not PublicCropChangeProposalMessage.objects.filter(
        proposal=proposal, author_role=PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR,
    ).exists()


@pytest.mark.django_db(transaction=True)
def test_moderator_question_racing_a_decision_is_sent_as_a_message_after_it():
    from django.db import close_old_connections, connection
    from django.utils import timezone

    from farm.models import PublicCropChangeProposal, PublicCropChangeProposalMessage
    from farm.services.contribution_messages import send_moderator_message
    from notifications.models import Notification

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    contributor, moderator, proposal = _contribution_message_race_fixture('question-decide')

    def ask():
        close_old_connections()
        try:
            return send_moderator_message(
                proposal_id=proposal.pk, user=moderator, body='One more thing',
            )['status']
        finally:
            close_old_connections()

    def reject(locked):
        locked.status = PublicCropChangeProposal.STATUS_REJECTED
        locked.reviewed_by = moderator
        locked.reviewed_at = timezone.now()
        locked.active_dedupe_key = None
        locked.save(update_fields=[
            'status', 'reviewed_by', 'reviewed_at', 'active_dedupe_key', 'updated_at',
        ])

    assert _run_while_contribution_is_locked(proposal.pk, reject, ask) == (
        PublicCropChangeProposal.STATUS_REJECTED
    )
    assert PublicCropChangeProposalMessage.objects.filter(proposal=proposal).count() == 2
    notification = Notification.objects.get(recipient=contributor)
    assert notification.notification_type == Notification.TYPE_CONTRIBUTION_MESSAGE


@pytest.mark.django_db(transaction=True)
def test_entry_withdrawal_racing_moderator_approval_leads_to_one_consistent_result():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import close_old_connections, connection
    from django.utils import timezone

    from crops.models import CropSpecies
    from crops.permissions import grant_public_library_moderator_access
    from farm.models import PublicCrop, PublicCropChangeProposal
    from farm.services.public_crop_proposals import (
        ChangeProposalReviewError,
        approve_change_proposal,
        edit_proposal_base,
    )
    from farm.services.public_crops import remove_public_crop
    from farm.tests.api_base import User
    from notifications.models import Notification

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')

    owner = User.objects.create_user(username='withdraw-race-owner')
    proposer = User.objects.create_user(username='withdraw-race-proposer')
    moderator = User.objects.create_user(username='withdraw-race-mod')
    grant_public_library_moderator_access(moderator)
    species = CropSpecies.objects.create(name='Withdraw race species', status='published')
    entry = PublicCrop.objects.create(
        name='Withdraw race crop',
        crop_species=species,
        status=PublicCrop.STATUS_PUBLISHED,
        created_by=owner,
        growth_duration_pre_cultivation_days=70,
        version=1,
        published_at=timezone.now(),
    )
    proposal = PublicCropChangeProposal.objects.create(
        public_crop=entry,
        proposed_by=proposer,
        summary='Concurrent approval race',
        proposed_data={'growth_duration_pre_cultivation_days': 85},
        **edit_proposal_base(entry, ['growth_duration_pre_cultivation_days']),
    )
    expected_updated_at = proposal.updated_at.isoformat()
    barrier = Barrier(2)

    def withdraw_entry():
        close_old_connections()
        try:
            target = PublicCrop.objects.get(pk=entry.pk)
            actor = User.objects.get(pk=owner.pk)
            barrier.wait(timeout=10)
            remove_public_crop(public_crop=target, user=actor)
            return 'withdrawn'
        finally:
            close_old_connections()

    def approve_proposal():
        close_old_connections()
        try:
            target = PublicCrop.objects.get(pk=entry.pk)
            actor = User.objects.get(pk=moderator.pk)
            barrier.wait(timeout=10)
            try:
                approve_change_proposal(
                    public_crop=target,
                    proposal_id=proposal.pk,
                    user=actor,
                    expected_version=1,
                    expected_proposal_updated_at=expected_updated_at,
                )
                return 'approved'
            except ChangeProposalReviewError as error:
                return error.code
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        withdraw_future = executor.submit(withdraw_entry)
        approve_future = executor.submit(approve_proposal)
        withdraw_result = withdraw_future.result(timeout=30)
        approve_result = approve_future.result(timeout=30)

    assert withdraw_result == 'withdrawn'
    entry.refresh_from_db()
    proposal.refresh_from_db()
    assert entry.status == PublicCrop.STATUS_WITHDRAWN
    notifs = list(Notification.objects.filter(recipient=proposer))
    assert len(notifs) == 1

    if approve_result == 'approved':
        assert proposal.status == PublicCropChangeProposal.STATUS_APPROVED
        assert entry.version == 2
        assert entry.growth_duration_pre_cultivation_days == 85
        assert notifs[0].notification_type == Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED
    else:
        assert approve_result == 'proposal_not_pending'
        assert proposal.status == PublicCropChangeProposal.STATUS_CLOSED
        assert entry.version == 1
        assert entry.growth_duration_pre_cultivation_days == 70
        assert notifs[0].notification_type == Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED


@pytest.mark.django_db(transaction=True)
def test_moderator_decision_waits_for_concurrent_entry_withdrawal_and_sees_closed_status():
    import time
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction
    from django.utils import timezone

    from crops.models import CropSpecies
    from crops.permissions import grant_public_library_moderator_access
    from farm.models import PublicCrop, PublicCropChangeProposal
    from farm.services.public_crop_proposals import (
        ChangeProposalReviewError,
        edit_proposal_base,
        reject_change_proposal,
    )
    from farm.services.public_crops import remove_public_crop
    from farm.tests.api_base import User
    from notifications.models import Notification

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')

    owner = User.objects.create_user(username='withdraw-wait-owner')
    proposer = User.objects.create_user(username='withdraw-wait-proposer')
    moderator = User.objects.create_user(username='withdraw-wait-mod')
    grant_public_library_moderator_access(moderator)
    species = CropSpecies.objects.create(name='Withdraw wait species', status='published')
    entry = PublicCrop.objects.create(
        name='Withdraw wait crop',
        crop_species=species,
        status=PublicCrop.STATUS_PUBLISHED,
        created_by=owner,
        growth_duration_pre_cultivation_days=70,
        version=1,
        published_at=timezone.now(),
    )
    proposal = PublicCropChangeProposal.objects.create(
        public_crop=entry,
        proposed_by=proposer,
        summary='Wait for withdrawal',
        proposed_data={'growth_duration_pre_cultivation_days': 85},
        **edit_proposal_base(entry, ['growth_duration_pre_cultivation_days']),
    )

    def reject_in_worker():
        close_old_connections()
        try:
            reject_change_proposal(
                public_crop=PublicCrop.objects.get(pk=entry.pk),
                proposal_id=proposal.pk,
                user=User.objects.get(pk=moderator.pk),
                review_note='Too late',
            )
            return 'rejected'
        except ChangeProposalReviewError as error:
            return error.code
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=1) as executor:
        with transaction.atomic():
            PublicCrop.objects.select_for_update().get(pk=entry.pk)
            future = executor.submit(reject_in_worker)
            time.sleep(0.5)
            assert not future.done(), 'moderator decision must wait for the entry lock'
            remove_public_crop(public_crop=entry, user=owner)
        assert future.result(timeout=15) == 'proposal_not_pending'

    proposal.refresh_from_db()
    assert proposal.status == PublicCropChangeProposal.STATUS_CLOSED
    notifs = list(Notification.objects.filter(recipient=proposer))
    assert len(notifs) == 1
    assert notifs[0].notification_type == Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED



@pytest.mark.django_db(transaction=True)
def test_accepting_a_moderator_invitation_waits_for_its_withdrawal():
    """Both lock the invited account, so a withdrawn invitation grants nothing (#2923)."""
    import time
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections, connection, transaction

    from crops.models import PublicLibraryModeratorInvitation
    from crops.moderator_services import ModeratorRoleError, answer_invitation, withdraw_invitation
    from crops.permissions import is_public_library_moderator
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    admin = User.objects.create_user(username='withdrawing-admin', is_staff=True)
    invitee = User.objects.create_user(username='accepting-invitee')
    invitation = PublicLibraryModeratorInvitation.objects.create(user=invitee, invited_by=admin)

    def accept_in_worker():
        close_old_connections()
        try:
            answer_invitation(
                user=User.objects.get(pk=invitee.pk), invitation_id=invitation.pk, accept=True,
            )
            return 'accepted'
        except ModeratorRoleError as error:
            return error.code
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=1) as executor:
        with transaction.atomic():
            User.objects.select_for_update().get(pk=invitee.pk)
            future = executor.submit(accept_in_worker)
            time.sleep(0.5)
            assert not future.done(), 'accepting must wait for the account lock'
            withdraw_invitation(admin=admin, invitation_id=invitation.pk)
        assert future.result(timeout=15) == 'moderator_invitation_not_open'

    assert not is_public_library_moderator(User.objects.get(pk=invitee.pk))


def _post_as(user, project_id: int, url: str, payload: dict):
    """One API request from a worker thread, on that thread's own connection."""
    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    close_old_connections()
    try:
        # A request that waits for a lock the test itself holds must fail, not hang.
        with connection.cursor() as cursor:
            cursor.execute("SET lock_timeout = '5s'")
        client = APIClient()
        client.force_authenticate(user)
        return client.post(url, payload, format='json', HTTP_X_PROJECT_ID=str(project_id))
    finally:
        close_old_connections()


@pytest.mark.django_db(transaction=True)
def test_concurrent_create_and_copy_requests_create_one_season_and_one_set_of_copies():
    """One season and one set of copies, whichever request reaches the project first."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from unittest.mock import patch

    from django.db import connection

    from farm.models import (
        Bed,
        Crop,
        Field,
        Location,
        PlantingPlan,
        Project,
        ProjectMembership,
        Season,
    )
    from farm.seasons import views
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='concurrent-season-copy')
    project = Project.objects.create(name='Concurrent copy season', slug='concurrent-season-copy')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    source = Season.objects.create(
        project=project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
    )
    location = Location.objects.create(project=project, name='Site')
    field = Field.objects.create(project=project, location=location, name='Parcel A')
    bed = Bed.objects.create(project=project, field=field, name='Bed 1', area_sqm=20)
    crop = Crop.objects.create(project=project, name='Leek', growth_duration_days=90)
    PlantingPlan.objects.create(
        project=project, season=source, crop=crop, bed=bed, planting_date=date(2030, 4, 1),
    )
    barrier = Barrier(2)
    lock = views.lock_crop_project

    def lock_together(project_id):
        barrier.wait(timeout=10)
        lock(project_id)

    payload = {
        'start_date': '2031-01-01', 'end_date': '2031-12-31', 'source_season_id': source.pk,
    }
    with patch.object(views, 'lock_crop_project', side_effect=lock_together):
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(
                    _post_as, user, project.pk,
                    '/openfarmplanner/api/seasons/create-and-copy/', payload,
                )
                for _ in range(2)
            ]
            statuses = sorted(future.result(timeout=30).status_code for future in futures)

    # The loser fails fast on the held lock (409), or, if the winner committed
    # first, is refused because the period is now taken (400).
    assert statuses[0] == 201 and statuses[1] in {400, 409}, statuses
    season = Season.objects.get(project=project, start_date=date(2031, 1, 1))
    assert PlantingPlan.objects.filter(season=season).count() == 1
    assert Season.all_objects.filter(project=project).count() == 2


@pytest.mark.django_db(transaction=True)
def test_project_restore_is_refused_while_another_write_holds_the_project():
    from concurrent.futures import ThreadPoolExecutor

    from django.db import connection, transaction

    from farm.history.project_restore import ensure_project_checkpoint
    from farm.models import EntityRevision, Location, Project, ProjectMembership
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    user = User.objects.create_user(username='restore-during-write')
    project = Project.objects.create(name='Restore during write', slug='restore-during-write')
    ProjectMembership.objects.create(project=project, user=user, role='admin')
    ensure_project_checkpoint(project)
    target = EntityRevision.objects.filter(project=project, entity_type='project').latest('pk')
    Location.objects.create(project=project, name='Added later')
    revisions = list(EntityRevision.objects.filter(project=project).values_list('pk', flat=True))

    with transaction.atomic():
        Project.objects.select_for_update().get(pk=project.pk)
        with ThreadPoolExecutor(max_workers=1) as executor:
            response = executor.submit(
                _post_as, user, project.pk, '/openfarmplanner/api/history/project/restore/',
                {'history_id': target.pk},
            ).result(timeout=15)

    assert response.status_code == 409, response.data
    assert Location.objects.filter(project=project, name='Added later').exists()
    assert list(
        EntityRevision.objects.filter(project=project).values_list('pk', flat=True)
    ) == revisions


@pytest.mark.django_db(transaction=True)
def test_two_projects_publishing_one_species_at_once_create_one_library_entry():
    """The library has no unique constraint on species and variety: the lock on
    the species row is what keeps the duplicate check and the insert together."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from unittest.mock import patch

    from django.db import close_old_connections, connection

    from crops.models import CropSpecies
    from farm.models import Crop, Project, PublicCrop
    from farm.services import public_crops
    from farm.tests.api_base import User

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL row-lock regression')
    species = CropSpecies.objects.create(name='Concurrent publication kale')
    crops = []
    for number in range(2):
        user = User.objects.create_user(username=f'concurrent-publisher-{number}')
        project = Project.objects.create(name=f'Publisher {number}', slug=f'publisher-{number}')
        crops.append((user, Crop.objects.create(
            project=project, name=species.name, crop_species=species, growth_duration_days=90,
            harvest_duration_days=30,
        )))
    barrier = Barrier(2)
    lock_parent = public_crops._lock_variety_publication_parent

    def lock_together(*args, **kwargs):
        barrier.wait(timeout=10)
        return lock_parent(*args, **kwargs)

    def publish(user, crop):
        close_old_connections()
        try:
            try:
                public_crops.publish_crop_to_public_library(
                    crop=Crop.objects.get(pk=crop.pk), user=User.objects.get(pk=user.pk),
                    original_language_code='en', publish_as_general=True,
                )
            except public_crops.DuplicatePublicCropError:
                return 'duplicate'
            return 'published'
        finally:
            close_old_connections()

    with patch.object(public_crops, '_lock_variety_publication_parent', side_effect=lock_together):
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(publish, user, crop) for user, crop in crops]
            outcomes = sorted(future.result(timeout=30) for future in futures)

    assert outcomes == ['duplicate', 'published']
    assert PublicCrop.objects.filter(crop_species=species).count() == 1


@pytest.mark.django_db(transaction=True)
def test_concurrent_guest_demo_starts_do_not_collide_on_supplier_slugs():
    """Two overlapping demo starts both succeed and keep clean supplier slugs (#3396)."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from unittest.mock import patch

    from django.db import close_old_connections, connection
    from rest_framework.test import APIClient

    from accounts.models import GuestDemoSession, GuestDemoUsageDay
    from farm.models import Supplier

    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL concurrent transaction regression')

    barrier = Barrier(2)
    assign_slug = Supplier._assign_unique_slug

    def assign_slug_together(self):
        assign_slug(self)
        if self.slug.startswith('bingenheimersaatgut'):
            barrier.wait(timeout=10)

    def start_demo():
        close_old_connections()
        try:
            return APIClient().post(
                '/openfarmplanner/api/auth/guest-demo/start/', {}, format='json',
            )
        finally:
            close_old_connections()

    with patch.object(Supplier, '_assign_unique_slug', assign_slug_together):
        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(start_demo)
            second = executor.submit(start_demo)
            responses = [first.result(timeout=30), second.result(timeout=30)]

    assert [response.status_code for response in responses] == [201, 201]
    project_ids = [response.data['resolved_project_id'] for response in responses]
    assert len(set(project_ids)) == 2
    assert GuestDemoSession.objects.filter(project_id__in=project_ids).count() == 2
    for project_id in project_ids:
        assert set(
            Supplier.objects.filter(project_id=project_id).values_list('slug', flat=True)
        ) == {'bingenheimersaatgut', 'sativa', 'reinsaat'}
    assert GuestDemoUsageDay.objects.count() == 1
    assert GuestDemoUsageDay.objects.get().started == 2

