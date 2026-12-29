from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch
from uuid import uuid4

import pytest
from allauth.socialaccount.models import SocialAccount
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection, transaction
from django.http import HttpRequest, HttpResponse
from django.test import RequestFactory, TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone, translation
from django.utils.translation import gettext

from accounts.models import (
    AccountDeletionRequest,
    GuestDemoSession,
    GuestDemoUsageDay,
    UserProjectSettings,
)
from config.languages import SUPPORTED_LANGUAGE_CODES, UI_LANGUAGE_AUTO
from farm.history.project_restore import CHECKPOINT_KEY
from farm.history.records import HISTORY_RETENTION_DAYS, revision_batch
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    CountedActionOperation,
    Crop,
    EntityRevision,
    Feedback,
    Field,
    FieldLayout,
    HarvestAllocation,
    HarvestRecord,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectActionDay,
    ProjectActiveUserDay,
    ProjectChangeDay,
    ProjectMembership,
    PublicCrop,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropRevision,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
)
from farm.services.activity_trends import ActivityTrends, build_activity_trends
from farm.services.demo_project import DEMO_PROJECT_DESCRIPTION, create_personal_demo_project
from farm.services.engagement_dashboard import (
    ENGAGEMENT_MODELS,
    PROJECT_SORT_FIELDS,
    ProjectEngagement,
    Share,
    build_demo_usage_summary,
    build_engagement_dashboard,
    sort_project_rows,
)
from farm.services.history_storage import build_history_storage
from farm.services.interface_languages import build_interface_language_usage
from farm.services.usage_capture import ACTIVITY_RETENTION_DAYS, ProjectUsageMiddleware


class EngagementDashboardTests(TestCase):
    def setUp(self) -> None:
        self.superuser = get_user_model().objects.create_superuser(
            username='admin',
            email='admin@example.com',
            password='test-password',
        )
        self.member = get_user_model().objects.create_user(
            username='member',
            password='test-password',
            last_login=timezone.now(),
        )
        self.active_project = Project.objects.create(name='Active', slug='active')
        self.empty_project = Project.objects.create(name='Empty', slug='empty')
        ProjectMembership.objects.create(user=self.member, project=self.active_project)
        self.location = Location.objects.create(name='Farm', project=self.active_project)

    def _record_human_revision(
        self, project: Project, created_at: datetime, *, user=None, user_name: str = '',
    ) -> EntityRevision:
        revision = EntityRevision.objects.create(
            project=project,
            entity_type='location',
            object_id=self.location.pk,
            action=EntityRevision.ACTION_UPDATED,
            snapshot={},
            actor_account=user,
            user_name=user_name,
        )
        EntityRevision.objects.filter(pk=revision.pk).update(created_at=created_at)
        return revision

    def test_service_aggregates_activity_without_project_query_growth(self) -> None:
        old_time = timezone.now() - timedelta(days=40)
        Location.objects.filter(pk=self.location.pk).update(created_at=old_time)
        recent_time = timezone.now() - timedelta(days=2)
        Location.objects.filter(pk=self.location.pk).update(updated_at=recent_time)
        self._record_human_revision(self.active_project, recent_time, user=self.member)

        with self.assertNumQueries(len(ENGAGEMENT_MODELS) + 20):
            dashboard = build_engagement_dashboard()
        for index in range(5):
            project = Project.objects.create(name=f'Farm {index}', slug=f'count-{index}')
            location = Location.objects.create(name='Farm', project=project)
            Field.objects.create(name='Parcel', location=location, project=project, area_sqm=50)
        with self.assertNumQueries(len(ENGAGEMENT_MODELS) + 20):
            build_engagement_dashboard()

        projects_by_slug = {row.project.slug: row for row in dashboard.projects}
        active = projects_by_slug['active']
        empty = projects_by_slug['empty']
        self.assertEqual(active.project, self.active_project)
        self.assertEqual(active.last_active, recent_time)
        self.assertEqual(active.created_last_7_days, 0)
        self.assertEqual(active.created_last_30_days, 0)
        self.assertEqual(active.active_users_last_30_days, 1)
        self.assertEqual(active.status, 'Aktiv')
        self.assertEqual(empty.status, 'Nur angelegt')
        self.assertEqual(dashboard.active_projects_7_days, 1)
        self.assertGreaterEqual(dashboard.total_projects, 2)
        self.assertEqual(dashboard.total_users, 1)

    def test_dashboard_is_available_to_superusers(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'Nutzungsübersicht')
        self.assertContains(response, 'Angelegt')
        self.assertContains(response, 'Parzellenfläche')
        self.assertContains(response, 'Anbaupläne')
        self.assertContains(response, 'Alle (')
        self.assertContains(response, 'Nur angelegt (')
        self.assertContains(response, self.active_project.name)
        self.assertContains(response, 'engagement_dashboard.js')
        self.assertContains(response, 'engagement_dashboard.css')
        self.assertContains(
            response,
            'Zuletzt aktiv: letzte Änderung durch eine Person. '
            'Updates der Software und automatische Vorgänge zählen nicht.',
        )
        self.assertContains(
            response,
            'Aktiviert heißt: Das Projekt hat mindestens einen Anbauplan. '
            'Der automatisch angelegte erste Standort zählt nicht.',
        )
        self.assertNotContains(response, '<script>')
        self.assertNotContains(response, '<style>')
        self.assertNotContains(response, ' style="')

    def test_the_rendered_page_shows_every_metric_block(self) -> None:
        """The template reads the dashboard through many nested attributes, and
        Django templates swallow a wrong path silently — so pin the captions."""
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'))

        for caption in (
            'Gesamtübersicht',
            'Feature-Nutzung',
            'Wachstum und Aktivierung',
            'Saisonen, Layouts und Kulturen',
            'Kulturen-Bibliothek',
        ):
            self.assertContains(response, caption)

    def test_dashboard_link_is_on_project_list_for_superusers(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_changelist'))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, reverse('admin:farm_project_engagement'))
        self.assertContains(response, 'Nutzungsübersicht')

    def test_dashboard_rejects_non_superusers(self) -> None:
        staff_user = get_user_model().objects.create_user(
            username='staff',
            password='test-password',
            is_staff=True,
        )
        self.client.force_login(staff_user)

        response = self.client.get(reverse('admin:farm_project_engagement'))

        self.assertEqual(response.status_code, 403)
        self.assertNotContains(response, 'id="history-storage"', status_code=403)

    def test_history_storage_renders_without_query_growth_or_snapshot_content(self) -> None:
        self.client.force_login(self.superuser)
        EntityRevision.objects.create(
            project=self.active_project, entity_type='project', object_id=self.active_project.pk,
            action='updated', snapshot={CHECKPOINT_KEY: {'private-note': 'fixture snapshot text'}},
        )
        url = reverse('admin:farm_project_engagement')
        with CaptureQueriesContext(connection) as original_queries:
            response = self.client.get(url)

        self.assertContains(response, gettext('Speicherbedarf des Versionsverlaufs'))
        if connection.vendor == 'sqlite':
            self.assertContains(response, gettext('Nicht verfügbar'))
        section = response.content.decode().split('id="history-storage"', 1)[1]
        section = section.split('</div>', 1)[0]
        project_url = reverse('admin:farm_project_change', args=[self.active_project.pk])
        self.assertIn(f'href="{project_url}">{self.active_project.pk}</a>', section)
        self.assertNotIn(self.active_project.name, section)
        self.assertNotContains(response, 'fixture snapshot text')

        for index in range(12):
            project = Project.objects.create(name=f'History {index}', slug=f'history-{index}')
            EntityRevision.objects.bulk_create([
                EntityRevision(project=project, entity_type='crop', object_id=index,
                               action='updated', snapshot={})
                for _ in range(index + 1)
            ])
        with self.assertNumQueries(len(original_queries)):
            self.assertEqual(self.client.get(url).status_code, 200)

    def test_data_usage_lists_rows_and_history_per_project_without_query_growth(self) -> None:
        """#2379: rows and history size per project, by id only."""
        self.client.force_login(self.superuser)
        for index in range(3):
            Crop.objects.create(project=self.active_project, name=f'Usage {index}')
        url = reverse('admin:farm_project_engagement')
        with CaptureQueriesContext(connection) as original_queries:
            response = self.client.get(url)

        section = response.content.decode().split('id="project-data-usage"', 1)[1]
        section = section.split('</div>', 1)[0]
        project_url = reverse('admin:farm_project_change', args=[self.active_project.pk])
        self.assertIn(f'href="{project_url}">{self.active_project.pk}</a>', section)
        self.assertNotIn(self.active_project.name, section)
        self.assertIn(gettext('Datensätze'), section)

        for index in range(12):
            project = Project.objects.create(name=f'Usage {index}', slug=f'usage-{index}')
            Crop.objects.create(project=project, name='Kale')
        with self.assertNumQueries(len(original_queries)):
            self.assertEqual(self.client.get(url).status_code, 200)

    def test_the_projects_table_can_be_sorted_by_column(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'), {'o': 'name'})

        self.assertEqual(response.status_code, 200)
        content = response.content.decode()
        self.assertLess(content.index('Active'), content.index('Empty'))

    def test_sorting_is_reversed_with_a_leading_minus(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'), {'o': '-name'})

        content = response.content.decode()
        self.assertLess(
            content.index(f'">{self.empty_project.name}</a>'),
            content.index(f'">{self.active_project.name}</a>'),
        )

    def test_an_unknown_sort_key_falls_back_to_the_default_order(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(
            reverse('admin:farm_project_engagement'), {'o': 'not-a-real-column'},
        )

        self.assertEqual(response.status_code, 200)


class HistoryStorageTests(TestCase):
    def _add_revision(self, project: Project, *, entity_type='crop', snapshot=None,
                      created_at=None) -> EntityRevision:
        revision = EntityRevision.objects.create(
            project=project, entity_type=entity_type, object_id=project.pk,
            action='updated', snapshot={} if snapshot is None else snapshot,
        )
        if created_at is not None:
            EntityRevision.objects.filter(pk=revision.pk).update(created_at=created_at)
        return revision

    def test_counts_cutoff_and_top_ten_without_materializing_revisions(self) -> None:
        now = timezone.now()
        cutoff = now - timedelta(days=HISTORY_RETENTION_DAYS)
        first_project = Project.objects.create(name='First', slug='first-history')
        oldest = cutoff - timedelta(microseconds=1)
        self._add_revision(first_project, created_at=oldest)
        self._add_revision(first_project, entity_type='project', created_at=cutoff)
        self._add_revision(first_project, entity_type='project', snapshot={CHECKPOINT_KEY: {}})
        self._add_revision(first_project, snapshot={CHECKPOINT_KEY: {}})
        for index in range(11):
            project = Project.objects.create(name=f'Farm {index}', slug=f'history-storage-{index}')
            self._add_revision(project)
        Project.objects.create(name='No history', slug='no-history-storage')

        query_count = 3 if connection.vendor == 'postgresql' else 2
        with self.assertNumQueries(query_count), patch.object(EntityRevision, 'from_db') as read:
            report = build_history_storage(now)
        read.assert_not_called()
        self.assertEqual(report.oldest, oldest)
        self.assertEqual(report.anchor_count, 1)
        self.assertEqual(report.entry_count, 15)
        self.assertEqual(report.checkpoint_count, 1)
        self.assertEqual(len(report.projects), 10)
        self.assertEqual(report.projects[0].project_id, first_project.pk)
        self.assertEqual(report.projects[0].entry_count, 4)
        self.assertEqual(report.projects[0].checkpoint_count, 1)
        self.assertEqual([row.project_id for row in report.projects[1:]],
                         list(range(first_project.pk + 1, first_project.pk + 10)))
        if connection.vendor == 'sqlite':
            self.assertIsNone(report.database_bytes)
            self.assertIsNone(report.table_bytes)
            self.assertIsNone(report.stored_bytes)
            self.assertIsNone(report.checkpoint_bytes)
            self.assertIsNone(report.projects[0].stored_bytes)

    @pytest.mark.postgres
    def test_postgres_sizes_match_native_storage_functions_and_rank_by_bytes(self) -> None:
        if connection.vendor != 'postgresql':
            self.skipTest('PostgreSQL storage functions are required')
        large = Project.objects.create(name='Large payload', slug='large-history')
        small = Project.objects.create(name='More rows', slug='small-history')
        self._add_revision(large, entity_type='project', snapshot={CHECKPOINT_KEY: 'text' * 12000})
        for _ in range(3):
            self._add_revision(small)

        with connection.cursor() as cursor:
            cursor.execute('SELECT pg_database_size(current_database())')
            size_before = cursor.fetchone()[0]
        with self.assertNumQueries(3):
            report = build_history_storage(timezone.now())
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_database_size(current_database()), "
                           "pg_total_relation_size('farm_entityrevision')")
            size_after, table_bytes = cursor.fetchone()
            # Background PostgreSQL page allocations/truncations (e.g. FSM/VM) can
            # shift pg_database_size() by a page between the two queries.
            self.assertIsNotNone(report.database_bytes)
            assert report.database_bytes is not None
            self.assertGreaterEqual(report.database_bytes, min(size_before, size_after))
            self.assertLessEqual(report.database_bytes, max(size_before, size_after))
            self.assertEqual(report.table_bytes, table_bytes)
            cursor.execute('SELECT SUM(pg_column_size(snapshot)), '
                           'SUM(pg_column_size(snapshot)) FILTER (WHERE project_id = %s) '
                           'FROM farm_entityrevision', [large.pk])
            self.assertEqual((report.stored_bytes, report.checkpoint_bytes), cursor.fetchone())
        self.assertEqual([row.project_id for row in report.projects], [large.pk, small.pk])
        self.assertEqual(report.projects[0].stored_bytes, report.checkpoint_bytes)

    @override_settings(DJANGO_ENV='development')
    @patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'})
    def test_local_fixture_previews_isolated_retained_history_and_preserves_edits(self) -> None:
        user = get_user_model().objects.create_superuser(username='history-storage-admin')
        command = 'seed_history_storage_acceptance'
        args = {'username': user.username, 'database_name': str(connection.settings_dict['NAME']),
                'stdout': StringIO()}
        projects = Project.objects.filter(slug=f'ofp-local-history-storage-{user.pk}')
        call_command(command, **args)
        self.assertFalse(projects.exists())
        with self.assertRaisesMessage(CommandError, 'does not match'):
            call_command(command, **{**args, 'database_name': 'wrong-target'}, apply=True)
        self.assertFalse(projects.exists())

        call_command(command, **args, apply=True)
        project = projects.get()
        self.assertEqual(project.entity_revisions.count(), 3)
        report = build_history_storage(timezone.now())
        self.assertEqual(report.checkpoint_count, 1)
        self.assertEqual(report.anchor_count, 1)
        crop = Crop.objects.get(project=project)
        crop.notes = 'Keep manual edit'
        crop.save()
        call_command(command, **args, apply=True)
        crop.refresh_from_db()
        self.assertEqual(crop.notes, 'Keep manual edit')
        self.assertEqual(project.entity_revisions.count(), 4)


class EngagementDashboardSortingTests(TestCase):
    """`sort_project_rows` backs the sortable headers on the "Projekte" table."""

    def _row(self, name: str, **kwargs) -> ProjectEngagement:
        project = Project.objects.create(name=name, slug=name.lower())
        return ProjectEngagement(project=project, **kwargs)

    def test_every_rendered_column_has_a_registered_sort_key(self) -> None:
        for key in (
            'name',
            'created_at',
            'last_active',
            'parcel_area',
            'planting_plan_count',
            'member_count',
            'status',
        ):
            self.assertIn(key, PROJECT_SORT_FIELDS)

    def test_sorting_by_name_is_case_insensitive(self) -> None:
        rows = [self._row('beta'), self._row('Alpha')]

        sorted_rows = sort_project_rows(rows, 'name', descending=False)

        self.assertEqual([row.project.name for row in sorted_rows], ['Alpha', 'beta'])

    def test_projects_that_were_never_active_sort_to_the_end_both_directions(self) -> None:
        older = self._row('Older', last_active=timezone.now() - timedelta(days=5))
        newer = self._row('Newer', last_active=timezone.now() - timedelta(days=1))
        never_active = self._row('Never', last_active=None)

        asc = sort_project_rows([never_active, newer, older], 'last_active', descending=False)
        desc = sort_project_rows([never_active, older, newer], 'last_active', descending=True)

        self.assertEqual([row.project.name for row in asc], ['Older', 'Newer', 'Never'])
        self.assertEqual([row.project.name for row in desc], ['Newer', 'Older', 'Never'])

    def test_status_sorts_by_meaning_with_planting_plan_ties_descending(self) -> None:
        now = timezone.now()
        active_few = self._row('Alpha Active', last_active=now, object_counts={'plantingplan': 1})
        active_many = self._row('Zeta Active', last_active=now, object_counts={'plantingplan': 5})
        active_tie_b = self._row('Beta Tie', last_active=now, object_counts={'plantingplan': 5})
        quiet = self._row(
            'Quiet', last_active=now - timedelta(days=10), object_counts={'plantingplan': 2},
        )
        inactive = self._row(
            'Inactive', last_active=None, last_active_unknown=True,
            object_counts={'plantingplan': 3},
        )
        created_only = self._row('Created', last_active=None, last_active_unknown=False)
        rows = [created_only, inactive, active_few, quiet, active_many, active_tie_b]

        asc = sort_project_rows(rows, 'status', descending=False)
        desc = sort_project_rows(rows, 'status', descending=True)

        self.assertEqual(
            [row.project.name for row in asc],
            ['Beta Tie', 'Zeta Active', 'Alpha Active', 'Quiet', 'Inactive', 'Created'],
        )
        self.assertEqual(
            [row.project.name for row in desc],
            ['Created', 'Inactive', 'Quiet', 'Beta Tie', 'Zeta Active', 'Alpha Active'],
        )

    def test_area_sort_is_numeric_and_puts_unknown_after_zero(self) -> None:
        zero = self._row('Zero', parcel_area=Decimal(0), parcels_with_area=1)
        small = self._row('Small', parcel_area=Decimal(9))
        big = self._row('Big', parcel_area=Decimal(11000))
        unknown = self._row('Unknown')
        rows = [small, unknown, big, zero]

        self.assertEqual(sort_project_rows(rows, 'parcel_area', descending=False),
                         [zero, small, big, unknown])
        self.assertEqual(sort_project_rows(rows, 'parcel_area', descending=True),
                         [big, small, zero, unknown])

    def test_an_unregistered_sort_key_leaves_the_order_unchanged(self) -> None:
        rows = [self._row('beta'), self._row('Alpha')]

        sorted_rows = sort_project_rows(rows, 'not-a-real-column', descending=False)

        self.assertEqual(sorted_rows, rows)


class EngagementStatusTests(TestCase):
    """`ProjectEngagement.status` is the label the admin table sorts attention by."""

    def _row(self, days_ago: float | None, *, unknown: bool = False) -> ProjectEngagement:
        project = Project.objects.create(
            name=f'P{days_ago}-{unknown}', slug=f'status-{days_ago}-{unknown}',
        )
        last_active = None if days_ago is None else timezone.now() - timedelta(days=days_ago)
        return ProjectEngagement(
            project=project, last_active=last_active, last_active_unknown=unknown,
        )

    def test_a_project_with_no_activity_at_all_is_created_only(self):
        self.assertEqual(self._row(None).status, 'Nur angelegt')

    def test_a_project_with_unknown_last_active_is_inactive(self):
        self.assertEqual(self._row(None, unknown=True).status, 'Inaktiv')

    def test_activity_within_seven_days_is_active(self):
        self.assertEqual(self._row(0).status, 'Aktiv')
        self.assertEqual(self._row(6.9).status, 'Aktiv')

    def test_activity_between_seven_and_thirty_days_is_quiet(self):
        self.assertEqual(self._row(7.1).status, 'Ruhig')
        self.assertEqual(self._row(29.9).status, 'Ruhig')

    def test_activity_older_than_thirty_days_is_inactive(self):
        self.assertEqual(self._row(30.1).status, 'Inaktiv')
        self.assertEqual(self._row(365).status, 'Inaktiv')


class EngagementAggregationTests(TestCase):
    """The dashboard rolls a dozen models into counts per project and uses only
    reliable human changes for `last_active` and status."""

    def setUp(self) -> None:
        self.now = timezone.now()
        self.user = get_user_model().objects.create_user(
            username='agg-user', password='test-password',
        )
        self.project = Project.objects.create(name='Aggregation', slug='aggregation')
        self.other = Project.objects.create(name='Other', slug='aggregation-other')

    def _dashboard(self):
        return build_engagement_dashboard(now=self.now)

    def _row_for(self, project: Project) -> ProjectEngagement:
        return next(
            row for row in self._dashboard().projects if row.project.pk == project.pk
        )

    def _age(self, model, pk: int, days: float) -> None:
        stamp = self.now - timedelta(days=days)
        model.objects.filter(pk=pk).update(created_at=stamp, updated_at=stamp)

    def _human_rev(
        self,
        project: Project,
        days_ago: float,
        *,
        user=None,
        user_name: str = '',
        snapshot: dict | None = None,
    ) -> EntityRevision:
        revision = EntityRevision.objects.create(
            project=project,
            entity_type='crop',
            object_id=1,
            action=EntityRevision.ACTION_UPDATED,
            snapshot={} if snapshot is None else snapshot,
            actor_account=user,
            user_name=user_name,
        )
        EntityRevision.objects.filter(pk=revision.pk).update(
            created_at=self.now - timedelta(days=days_ago),
        )
        return revision

    def test_creation_counts_sum_across_every_model(self):
        location = Location.objects.create(name='Feldrand', project=self.project)
        supplier = Supplier.objects.create(
            name='Lieferant', homepage_url='https://s.example', project=self.project,
        )
        crop = Crop.objects.create(name='Tomate', project=self.project)
        for model, pk in ((Location, location.pk), (Supplier, supplier.pk), (Crop, crop.pk)):
            self._age(model, pk, 1)

        row = self._row_for(self.project)

        self.assertEqual(row.created_last_7_days, 3)
        self.assertEqual(row.created_last_30_days, 3)

    def test_the_two_windows_are_nested_not_exclusive(self):
        recent = Location.objects.create(name='Neu', project=self.project)
        older = Location.objects.create(name='Alt', project=self.project)
        ancient = Location.objects.create(name='Uralt', project=self.project)
        self._age(Location, recent.pk, 1)
        self._age(Location, older.pk, 20)
        self._age(Location, ancient.pk, 200)

        row = self._row_for(self.project)

        self.assertEqual(row.created_last_7_days, 1)
        self.assertEqual(row.created_last_30_days, 2)

    def test_last_active_uses_newest_human_source_and_ignores_farm_timestamps(self):
        old_location = Location.objects.create(name='Alt', project=self.project)
        self._age(Location, old_location.pk, 40)
        Location.objects.filter(pk=old_location.pk).update(updated_at=self.now)
        self._human_rev(self.project, 20, user=self.user)
        feedback = Feedback.objects.create(
            message='Hilfe', project=self.project, user=self.user,
        )
        self._age(Feedback, feedback.pk, 5)
        plan = PlantingPlan.objects.create(project=self.project)
        attachment = NoteAttachment.objects.create(
            planting_plan=plan, project=self.project, image='notes/a.jpg', created_by=self.user,
        )
        self._age(NoteAttachment, attachment.pk, 3)

        row = self._row_for(self.project)

        self.assertEqual(row.last_active, self.now - timedelta(days=3))
        self.assertFalse(row.last_active_unknown)

    def test_migration_updated_at_and_system_revisions_do_not_count_as_activity(self):
        location = Location.objects.create(name='Standard', project=self.project)
        Location.objects.filter(pk=location.pk).update(
            created_at=self.now - timedelta(days=90),
            updated_at=self.now,
        )
        self._human_rev(self.project, 0, user=None, user_name='')
        self._human_rev(self.project, 0, user=self.user, snapshot={CHECKPOINT_KEY: {}})
        self._human_rev(
            self.project, 0, user=self.user, snapshot={'_project_version_internal': True},
        )

        dashboard = self._dashboard()
        row = next(r for r in dashboard.projects if r.project.pk == self.project.pk)

        self.assertIsNone(row.last_active)
        self.assertFalse(row.last_active_unknown)
        self.assertEqual(row.status, 'Nur angelegt')
        self.assertEqual(dashboard.active_projects_7_days, 0)
        self.assertEqual(dashboard.active_projects_30_days, 0)

    def test_demo_seeding_revisions_and_data_do_not_count_as_human_activity_or_unknown(self):
        seeded_at = self.now - timedelta(days=2)
        demo = Project.objects.create(name='Demo Seeded', slug='demo-seeded-check')
        Project.objects.filter(pk=demo.pk).update(demo_seeded_at=seeded_at)
        crop = Crop.objects.create(name='Demo Crop', project=demo)
        Crop.objects.filter(pk=crop.pk).update(created_at=seeded_at - timedelta(seconds=1))
        self._human_rev(demo, 2, user=self.user)  # created_at == seeded_at, excluded

        dashboard = build_engagement_dashboard(now=self.now, include_hidden=True)
        row = next(r for r in dashboard.projects if r.project.pk == demo.pk)

        self.assertIsNone(row.last_active)
        self.assertFalse(row.last_active_unknown)
        self.assertEqual(row.status, 'Nur angelegt')

    def test_legacy_human_user_name_revision_counts_as_activity(self):
        self._human_rev(self.project, 4, user=None, user_name='alice')

        row = self._row_for(self.project)

        self.assertEqual(row.last_active, self.now - timedelta(days=4))
        self.assertEqual(row.status, 'Aktiv')

    def test_data_without_surviving_human_revision_marks_last_active_unknown(self):
        Crop.objects.create(name='Tomate', project=self.project)
        self._human_rev(self.project, 0, user=None, user_name='')

        row = self._row_for(self.project)

        self.assertIsNone(row.last_active)
        self.assertTrue(row.last_active_unknown)
        self.assertEqual(row.status, 'Inaktiv')

    def test_multiple_locations_without_human_revision_marks_last_active_unknown(self):
        Location.objects.create(name='Eins', project=self.project)
        Location.objects.create(name='Zwei', project=self.project)

        row = self._row_for(self.project)

        self.assertIsNone(row.last_active)
        self.assertTrue(row.last_active_unknown)
        self.assertEqual(row.status, 'Inaktiv')

    def test_a_human_edit_counts_as_activity_without_counting_as_a_creation(self):
        """A human revision feeds recency while `created_at` feeds creation counts."""
        location = Location.objects.create(name='Alt', project=self.project)
        Location.objects.filter(pk=location.pk).update(
            created_at=self.now - timedelta(days=200),
            updated_at=self.now - timedelta(days=2),
        )
        self._human_rev(self.project, 2, user=self.user)

        row = self._row_for(self.project)

        self.assertEqual(row.last_active, self.now - timedelta(days=2))
        self.assertEqual(row.created_last_30_days, 0)

    def test_rows_from_one_project_never_land_on_another(self):
        Location.objects.create(name='Meins', project=self.project)
        self._human_rev(self.project, 1, user=self.user)

        self.assertEqual(self._row_for(self.other).created_last_30_days, 0)
        self.assertIsNone(self._row_for(self.other).last_active)

    def test_projects_are_ordered_by_recency_with_the_untouched_ones_last(self):
        busy = Project.objects.create(name='Busy', slug='order-busy')
        stale = Project.objects.create(name='Stale', slug='order-stale')
        busy_location = Location.objects.create(name='B', project=busy)
        stale_location = Location.objects.create(name='S', project=stale)
        self._age(Location, busy_location.pk, 1)
        self._age(Location, stale_location.pk, 100)
        self._human_rev(busy, 1, user=self.user)
        self._human_rev(stale, 100, user=self.user)

        slugs = [row.project.slug for row in self._dashboard().projects]

        self.assertLess(slugs.index('order-busy'), slugs.index('order-stale'))
        self.assertLess(slugs.index('order-stale'), slugs.index('aggregation'))

    def test_active_users_counts_each_member_once_and_only_recent_logins(self):
        # Note: `ProjectMembership` is unique per (user, project), so the
        # `distinct=True` on the count can never change the result — dropping it
        # breaks nothing. The `last_login` filter is the load-bearing half.
        recent = get_user_model().objects.create_user(
            username='recent-login', password='pass12345',
            last_login=self.now - timedelta(days=3),
        )
        stale = get_user_model().objects.create_user(
            username='stale-login', password='pass12345',
            last_login=self.now - timedelta(days=90),
        )
        never = get_user_model().objects.create_user(username='never-login', password='pass12345')
        for user in (recent, stale, never):
            ProjectMembership.objects.create(user=user, project=self.project)

        self.assertEqual(self._row_for(self.project).active_users_last_30_days, 1)

    def test_the_totals_count_projects_by_window_and_users_by_login(self):
        recent = Project.objects.create(name='R', slug='totals-recent')
        quiet = Project.objects.create(name='Q', slug='totals-quiet')
        recent_location = Location.objects.create(name='R', project=recent)
        quiet_location = Location.objects.create(name='Q', project=quiet)
        self._age(Location, recent_location.pk, 2)
        self._age(Location, quiet_location.pk, 15)
        self._human_rev(recent, 2, user=self.user)
        self._human_rev(quiet, 15, user=self.user)
        get_user_model().objects.create_user(
            username='totals-recent-user', password='pass12345',
            last_login=self.now - timedelta(days=1),
        )
        get_user_model().objects.create_user(username='totals-never-user', password='pass12345')

        dashboard = self._dashboard()

        self.assertEqual(dashboard.active_projects_7_days, 1)
        self.assertEqual(dashboard.active_projects_30_days, 2)
        self.assertEqual(dashboard.total_projects, len(dashboard.projects))
        # Includes `self.user` from setUp plus the two users created above.
        self.assertEqual(dashboard.total_users, 3)
        self.assertEqual(dashboard.users_logged_in_30_days, 1)

    def test_the_injected_clock_moves_both_windows(self):
        location = Location.objects.create(name='Grenzfall', project=self.project)
        self._age(Location, location.pk, 3)
        self._human_rev(self.project, 3, user=self.user)

        as_of_now = build_engagement_dashboard(now=self.now)
        much_later = build_engagement_dashboard(now=self.now + timedelta(days=60))

        row_now = next(r for r in as_of_now.projects if r.project.pk == self.project.pk)
        row_later = next(r for r in much_later.projects if r.project.pk == self.project.pk)
        self.assertEqual(row_now.created_last_7_days, 1)
        self.assertEqual(row_later.created_last_7_days, 0)
        self.assertEqual(row_later.created_last_30_days, 0)
        self.assertEqual(as_of_now.active_projects_7_days, 1)
        self.assertEqual(much_later.active_projects_7_days, 0)


class EngagementSidebarReachabilityTests(TestCase):
    """The dashboard has to be reachable from anywhere in the admin, not only
    from the projects changelist it used to hang off."""

    def setUp(self) -> None:
        self.superuser = get_user_model().objects.create_superuser(
            username='sidebar-admin',
            email='sidebar-admin@example.com',
            password='test-password',
        )

    def test_the_farm_app_list_carries_the_dashboard_entry(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:app_list', kwargs={'app_label': 'farm'}))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, reverse('admin:farm_project_engagement'))

    def test_an_unrelated_admin_page_still_links_the_dashboard(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:model_index'))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, reverse('admin:farm_project_engagement'))

        changelist = self.client.get(reverse('admin:auth_group_changelist'))
        self.assertEqual(changelist.status_code, 200)
        self.assertContains(changelist, reverse('admin:farm_project_engagement'))

    def test_staff_users_never_see_the_superuser_only_entry(self) -> None:
        staff_user = get_user_model().objects.create_user(
            username='sidebar-staff',
            password='test-password',
            is_staff=True,
            is_superuser=False,
        )
        staff_user.user_permissions.add(
            *Permission.objects.filter(content_type__app_label='farm'),
        )
        self.client.force_login(staff_user)

        response = self.client.get(reverse('admin:index'))

        self.assertNotContains(response, reverse('admin:farm_project_engagement'))


class AdminDefaultLandingTests(TestCase):
    """Superusers land on the usage overview; staff keep their normal model index."""

    def setUp(self) -> None:
        user_model = get_user_model()
        self.superuser = user_model.objects.create_superuser(
            username='landing-admin',
            email='landing-admin@example.com',
            password='test-password',
        )
        self.staff_user = user_model.objects.create_user(
            username='landing-staff',
            email='landing-staff@example.com',
            password='test-password',
            is_staff=True,
            is_superuser=False,
        )
        self.staff_user.user_permissions.add(
            *Permission.objects.filter(content_type__app_label='farm'),
        )
        self.regular_user = user_model.objects.create_user(
            username='landing-user',
            email='landing-user@example.com',
            password='test-password',
        )
        self.project = Project.objects.create(name='Landing Test Farm', slug='landing-test-farm')
        self.index_url = reverse('admin:index')
        self.model_index_url = reverse('admin:model_index')
        self.login_url = reverse('admin:login')
        self.dashboard_url = reverse('admin:farm_project_engagement')

    def test_superuser_index_redirects_to_usage_overview_with_7_day_default(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(self.index_url)
        self.assertRedirects(response, self.dashboard_url)

        landing = self.client.get(self.index_url, follow=True)
        self.assertEqual(landing.status_code, 200)
        self.assertEqual(landing.context['trend_period'], 7)
        self.assertContains(landing, 'data-usage-control="trend-period-7"')
        self.assertContains(
            landing,
            f'href="{self.model_index_url}" class="usage-model-index-link"',
        )

    def test_direct_dashboard_url_with_explicit_filters_still_works(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(
            self.dashboard_url, {'period': '30', 'status': 'active', 'show_all': '1'},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.context['trend_period'], 30)
        self.assertTrue(response.context['dashboard'].show_all)

    def test_superuser_login_without_next_lands_on_usage_overview(self) -> None:
        response = self.client.post(
            self.login_url,
            {'username': 'landing-admin', 'password': 'test-password'},
        )
        self.assertRedirects(response, self.dashboard_url)

    def test_superuser_login_with_index_next_lands_on_usage_overview(self) -> None:
        response = self.client.post(
            self.login_url,
            {
                'username': 'landing-admin',
                'password': 'test-password',
                'next': self.index_url,
            },
        )
        self.assertRedirects(response, self.dashboard_url)

    def test_already_authenticated_get_login_uses_role_default_landing(self) -> None:
        self.client.force_login(self.superuser)
        self.assertRedirects(self.client.get(self.login_url), self.dashboard_url)

        self.client.force_login(self.staff_user)
        self.assertRedirects(self.client.get(self.login_url), self.index_url)

    def test_superuser_login_preserves_authorized_deep_links(self) -> None:
        deep_links = (
            reverse('admin:farm_project_changelist'),
            self.model_index_url,
            f'{self.dashboard_url}?period=90',
        )
        for target in deep_links:
            with self.subTest(target=target):
                self.client.logout()
                response = self.client.post(
                    self.login_url,
                    {
                        'username': 'landing-admin',
                        'password': 'test-password',
                        'next': target,
                    },
                )
                self.assertRedirects(response, target)

    def test_login_ignores_unsafe_external_next_urls(self) -> None:
        for unsafe_next in ('https://evil.example/phish', '//evil.example/phish'):
            with self.subTest(role='superuser', next=unsafe_next):
                self.client.logout()
                response = self.client.post(
                    self.login_url,
                    {
                        'username': 'landing-admin',
                        'password': 'test-password',
                        'next': unsafe_next,
                    },
                )
                self.assertRedirects(response, self.dashboard_url)

            with self.subTest(role='staff', next=unsafe_next):
                self.client.logout()
                response = self.client.post(
                    self.login_url,
                    {
                        'username': 'landing-staff',
                        'password': 'test-password',
                        'next': unsafe_next,
                    },
                )
                self.assertRedirects(response, self.index_url)

    def test_model_index_and_direct_model_pages_have_no_redirect_loops(self) -> None:
        self.client.force_login(self.superuser)

        overview = self.client.get(self.model_index_url)
        self.assertEqual(overview.status_code, 200)
        self.assertContains(overview, self.dashboard_url)
        self.assertContains(overview, reverse('admin:farm_project_changelist'))

        project_list = self.client.get(reverse('admin:farm_project_changelist'))
        self.assertEqual(project_list.status_code, 200)
        self.assertContains(project_list, 'id="nav-sidebar"')
        self.assertContains(project_list, self.dashboard_url)

        project_change = self.client.get(
            reverse('admin:farm_project_change', args=[self.project.pk]),
        )
        self.assertEqual(project_change.status_code, 200)
        self.assertContains(project_change, 'id="nav-sidebar"')

    def test_staff_keeps_normal_index_and_cannot_access_usage_stats(self) -> None:
        self.client.force_login(self.staff_user)

        index_resp = self.client.get(self.index_url)
        self.assertEqual(index_resp.status_code, 200)
        self.assertNotContains(index_resp, self.dashboard_url)
        self.assertContains(index_resp, reverse('admin:farm_project_changelist'))

        overview_resp = self.client.get(self.model_index_url)
        self.assertEqual(overview_resp.status_code, 200)
        self.assertNotContains(overview_resp, self.dashboard_url)

        dashboard_resp = self.client.get(self.dashboard_url)
        self.assertEqual(dashboard_resp.status_code, 403)
        self.assertNotContains(dashboard_resp, 'id="key-figures"', status_code=403)

    def test_staff_login_defaults_to_index_and_blocks_dashboard_deep_link(self) -> None:
        login_resp = self.client.post(
            self.login_url,
            {'username': 'landing-staff', 'password': 'test-password'},
        )
        self.assertRedirects(login_resp, self.index_url)

        self.client.logout()
        deep_link_resp = self.client.post(
            self.login_url,
            {
                'username': 'landing-staff',
                'password': 'test-password',
                'next': self.dashboard_url,
            },
        )
        self.assertRedirects(deep_link_resp, self.dashboard_url, target_status_code=403)

    def test_anonymous_and_non_staff_users_redirect_to_login(self) -> None:
        for url in (self.index_url, self.model_index_url, self.dashboard_url):
            with self.subTest(user='anonymous', url=url):
                self.client.logout()
                self.assertRedirects(
                    self.client.get(url),
                    f'{self.login_url}?next={url}',
                )

            with self.subTest(user='non_staff', url=url):
                self.client.force_login(self.regular_user)
                self.assertRedirects(
                    self.client.get(url),
                    f'{self.login_url}?next={url}',
                )

    def test_model_index_link_is_localized_in_english_and_german(self) -> None:
        self.client.force_login(self.superuser)

        with translation.override('en'):
            en_response = self.client.get(self.dashboard_url)
        self.assertEqual(en_response.status_code, 200)
        self.assertContains(
            en_response,
            f'<a href="{self.model_index_url}" class="usage-model-index-link">'
            'Administration overview</a>',
        )
        self.assertContains(
            en_response,
            f'<a href="{self.model_index_url}">Administration overview</a>',
        )

        with translation.override('de'):
            de_response = self.client.get(self.dashboard_url)
        self.assertEqual(de_response.status_code, 200)
        self.assertContains(
            de_response,
            f'<a href="{self.model_index_url}" class="usage-model-index-link">'
            'Verwaltungsübersicht</a>',
        )
        self.assertContains(
            de_response,
            f'<a href="{self.model_index_url}">Verwaltungsübersicht</a>',
        )


class ShareTests(TestCase):
    """`Share` is the only place a percentage is computed for the dashboard."""

    def test_an_empty_population_is_zero_percent_rather_than_a_crash(self):
        self.assertEqual(Share(count=0, total=0).percent, 0.0)

    def test_the_percentage_is_rounded_to_one_decimal(self):
        self.assertEqual(Share(count=1, total=3).percent, 33.3)
        self.assertEqual(Share(count=3, total=4).percent, 75.0)


class EngagementProjectTotalsTests(TestCase):
    """Per-project object counts, their ranking, and the active-project averages."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # shares and averages below are only readable with a known population.
        Project.objects.all().delete()
        self.rich = Project.objects.create(name='Rich', slug='rich')
        self.sparse = Project.objects.create(name='Sparse', slug='sparse')

    def _dashboard(self):
        return build_engagement_dashboard(now=self.now)

    def _fill(self, project: Project, *, beds: int = 1, crops: int = 1, plans: int = 1) -> None:
        location = Location.objects.create(name=f'{project.slug}-loc', project=project)
        field = Field.objects.create(
            name=f'{project.slug}-field', location=location, project=project,
        )
        bed = None
        for index in range(beds):
            bed = Bed.objects.create(
                name=f'{project.slug}-bed-{index}', field=field, project=project,
            )
        for index in range(crops):
            Crop.objects.create(name=f'{project.slug}-crop-{index}', project=project)
        for _ in range(plans):
            PlantingPlan.objects.create(project=project, bed=bed)

    def test_counts_are_reported_per_model(self):
        self._fill(self.rich, beds=3, crops=2, plans=4)

        row = next(r for r in self._dashboard().projects if r.project.pk == self.rich.pk)

        self.assertEqual(row.location_count, 1)
        self.assertEqual(row.field_count, 1)
        self.assertEqual(row.bed_count, 3)
        self.assertEqual(row.crop_count, 2)
        self.assertEqual(row.planting_plan_count, 4)
        self.assertEqual(row.image_count, 0)

    def test_note_photos_count_as_images(self):
        self._fill(self.rich)
        plan = PlantingPlan.objects.filter(project=self.rich).first()
        NoteAttachment.objects.create(planting_plan=plan, project=self.rich, image='notes/a.jpg')

        row = next(r for r in self._dashboard().projects if r.project.pk == self.rich.pk)

        self.assertEqual(row.image_count, 1)

    def test_the_member_count_comes_from_the_project_memberships(self):
        for index in range(3):
            user = get_user_model().objects.create_user(
                username=f'member-{index}', password='pass12345',
            )
            ProjectMembership.objects.create(user=user, project=self.rich)

        row = next(r for r in self._dashboard().projects if r.project.pk == self.rich.pk)

        self.assertEqual(row.member_count, 3)
        self.assertEqual(row.active_users_last_30_days, 0)

    def test_parcel_area_counts_each_parcel_once_and_marks_missing_areas(self) -> None:
        north = Location.objects.create(
            name='North', project=self.rich, length_m=200, width_m=200,
        )
        south = Location.objects.create(name='South', project=self.rich)
        first = Field.objects.create(
            name='First', project=self.rich, location=north, area_sqm=6500,
        )
        Field.objects.create(name='Same size', project=self.rich, location=south, area_sqm=6500)
        Field.objects.create(name='Unknown', project=self.rich, location=south)
        for index in range(3):
            Bed.objects.create(name=f'Bed {index}', project=self.rich, field=first, area_sqm=50)
        sparse_location = Location.objects.create(name='East', project=self.sparse)
        Field.objects.create(name='Unknown', project=self.sparse, location=sparse_location)
        rows = {row.project.pk: row for row in self._dashboard().projects}

        self.assertEqual(rows[self.rich.pk].parcel_area, Decimal('13000'))
        self.assertEqual(rows[self.rich.pk].parcel_area_display, Decimal('1.3'))
        self.assertEqual(rows[self.rich.pk].parcel_area_unit, 'ha')
        self.assertTrue(rows[self.rich.pk].parcel_area_is_partial)
        self.assertIsNone(rows[self.sparse.pk].parcel_area)
        self.assertFalse(rows[self.sparse.pk].parcel_area_is_partial)


class EngagementFeatureAdoptionTests(TestCase):
    """The adoption block answers "how many projects ever used X at all"."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # shares and averages below are only readable with a known population.
        Project.objects.all().delete()
        self.project = Project.objects.create(name='Adopter', slug='adopter')
        self.other = Project.objects.create(name='Abstainer', slug='abstainer')

    def _adoption(self):
        return build_engagement_dashboard(now=self.now).adoption

    def test_a_single_location_is_not_yet_multi_location_usage(self):
        Location.objects.create(name='Eins', project=self.project)

        self.assertEqual(self._adoption().multiple_locations.count, 0)

    def test_a_second_location_counts_the_project_once(self):
        Location.objects.create(name='Eins', project=self.project)
        Location.objects.create(name='Zwei', project=self.project)

        adoption = self._adoption()

        self.assertEqual(adoption.multiple_locations.count, 1)
        self.assertEqual(adoption.multiple_locations.total, 2)
        self.assertEqual(adoption.multiple_locations.percent, 50.0)

    def test_suppliers_seed_packages_and_tasks_are_each_their_own_share(self):
        Supplier.objects.create(
            name='Lieferant', homepage_url='https://s.example', project=self.project,
        )
        crop = Crop.objects.create(name='Tomate', project=self.project)
        SeedPackage.objects.create(crop=crop, project=self.project, size_value=10)
        Task.objects.create(title='Gießen', project=self.project)

        adoption = self._adoption()

        self.assertEqual(adoption.suppliers.count, 1)
        self.assertEqual(adoption.seed_packages.count, 1)
        self.assertEqual(adoption.tasks.count, 1)

    def test_an_uploaded_note_photo_marks_the_project_as_a_photo_user(self):
        plan = PlantingPlan.objects.create(project=self.project)
        NoteAttachment.objects.create(planting_plan=plan, project=self.project, image='notes/a.jpg')

        self.assertEqual(self._adoption().planting_plan_photos.count, 1)

    def test_feedback_without_a_project_never_counts_towards_a_project(self):
        Feedback.objects.create(message='Mit Projekt', project=self.project)
        Feedback.objects.create(message='Ohne Projekt', project=None)

        adoption = self._adoption()

        self.assertEqual(adoption.feedback.count, 1)
        self.assertEqual(adoption.feedback.total, 2)


class EngagementGrowthTests(TestCase):
    """New projects per month, and how many of them got past an empty workspace."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # shares and averages below are only readable with a known population.
        Project.objects.all().delete()

    def _project(self, slug: str, days_ago: float) -> Project:
        project = Project.objects.create(name=slug, slug=slug)
        Project.objects.filter(pk=project.pk).update(created_at=self.now - timedelta(days=days_ago))
        project.refresh_from_db()
        return project

    def _growth(self):
        return build_engagement_dashboard(now=self.now).monthly_growth

    def test_projects_are_grouped_into_the_month_they_were_created_in(self):
        self._project('growth-new', 1)
        self._project('growth-old', 400)

        months = self._growth()

        self.assertEqual(len(months), 2)
        self.assertEqual(sum(month.new_projects for month in months), 2)

    def test_months_are_listed_newest_first(self):
        self._project('growth-new', 1)
        self._project('growth-old', 400)

        months = self._growth()

        self.assertGreater(months[0].month, months[-1].month)

    def test_a_project_without_a_location_or_plan_is_not_activated(self):
        project = self._project('growth-empty', 1)
        Crop.objects.create(name='Nur Kultur', project=project)

        month = self._growth()[0]

        self.assertEqual(month.new_projects, 1)
        self.assertEqual(month.activated_projects, 0)
        self.assertIsNone(month.median_days_to_activation)

    def test_a_default_location_alone_does_not_activate_a_project(self):
        project = self._project('growth-located', 10)
        location = Location.objects.create(name='Hof', project=project)
        Location.objects.filter(pk=location.pk).update(created_at=self.now - timedelta(days=7))

        month = self._growth()[0]

        self.assertEqual(month.activated_projects, 0)
        self.assertEqual(month.activation.percent, 0.0)
        self.assertIsNone(month.median_days_to_activation)

    def test_the_first_planting_plan_activates_a_project_and_times_it(self):
        project = self._project('growth-planned', 5)
        plan = PlantingPlan.objects.create(project=project)
        PlantingPlan.objects.filter(pk=plan.pk).update(created_at=self.now - timedelta(days=2))

        month = self._growth()[0]

        self.assertEqual(month.activated_projects, 1)
        self.assertEqual(month.activation.percent, 100.0)
        self.assertEqual(month.median_days_to_activation, 3.0)

    def test_same_day_activation_is_zero_days_and_not_a_missing_value(self):
        """Zero and "never activated" render differently in the admin table, so
        the service has to keep them apart instead of collapsing both to falsy."""
        project = self._project('growth-instant', 2)
        plan = PlantingPlan.objects.create(project=project)
        PlantingPlan.objects.filter(pk=plan.pk).update(created_at=project.created_at)

        month = self._growth()[0]

        self.assertEqual(month.median_days_to_activation, 0.0)
        self.assertIsNotNone(month.median_days_to_activation)

    def test_activation_time_ignores_earlier_location_and_uses_planting_plan(self):
        project = self._project('growth-both', 20)
        location = Location.objects.create(name='Hof', project=project)
        plan = PlantingPlan.objects.create(project=project)
        Location.objects.filter(pk=location.pk).update(created_at=self.now - timedelta(days=18))
        PlantingPlan.objects.filter(pk=plan.pk).update(created_at=self.now - timedelta(days=12))

        self.assertEqual(self._growth()[0].median_days_to_activation, 8.0)

    def test_median_days_to_activation_handles_odd_even_and_outliers(self):
        self.now = datetime(2026, 11, 25, 12, tzinfo=UTC)
        created = datetime(2026, 11, 1, 12, tzinfo=UTC)
        for index, offset_days in enumerate((1, 2, 20)):
            project = Project.objects.create(name=f'Odd {index}', slug=f'growth-odd-{index}')
            Project.objects.filter(pk=project.pk).update(created_at=created)
            plan = PlantingPlan.objects.create(project=project)
            PlantingPlan.objects.filter(pk=plan.pk).update(
                created_at=created + timedelta(days=offset_days),
            )

        self.assertEqual(self._growth()[0].median_days_to_activation, 2.0)

        fourth = Project.objects.create(name='Even 3', slug='growth-even-3')
        Project.objects.filter(pk=fourth.pk).update(created_at=created)
        plan = PlantingPlan.objects.create(project=fourth)
        PlantingPlan.objects.filter(pk=plan.pk).update(created_at=created + timedelta(days=3))

        # Median of [1, 2, 3, 20] is 2.5 (mean would be 6.5).
        self.assertEqual(self._growth()[0].median_days_to_activation, 2.5)


class EngagementUsageDepthTests(TestCase):
    """Seasons, layouts, crop diversity, tasks, and where a project came from."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # shares and averages below are only readable with a known population.
        Project.objects.all().delete()
        self.project = Project.objects.create(name='Tief', slug='tief')
        self.other = Project.objects.create(name='Flach', slug='flach')

    def _dashboard(self):
        return build_engagement_dashboard(now=self.now)

    def _season(self, project: Project, year: int) -> Season:
        return Season.objects.create(
            project=project,
            start_date=timezone.datetime(year, 1, 1).date(),
            end_date=timezone.datetime(year, 12, 31).date(),
        )

    def test_seasons_are_averaged_over_every_project_not_only_the_using_ones(self):
        self._season(self.project, 2025)
        self._season(self.project, 2026)

        self.assertEqual(self._dashboard().season_usage.average_seasons_per_project, 1.0)

    def test_the_season_pattern_share_counts_projects_that_configured_one(self):
        SeasonPattern.objects.create(project=self.project, start_day=1, start_month=3)

        usage = self._dashboard().season_usage

        self.assertEqual(usage.projects_with_pattern.count, 1)
        self.assertEqual(usage.projects_with_pattern.percent, 50.0)

    def test_bed_and_field_layouts_are_reported_separately_and_combined(self):
        location = Location.objects.create(name='Hof', project=self.project)
        field = Field.objects.create(name='Acker', location=location, project=self.project)
        bed = Bed.objects.create(name='Beet', field=field, project=self.project)
        BedLayout.objects.create(bed=bed, location=location, project=self.project)
        other_location = Location.objects.create(name='Hof 2', project=self.other)
        other_field = Field.objects.create(
            name='Acker 2', location=other_location, project=self.other,
        )
        FieldLayout.objects.create(field=other_field, location=other_location, project=self.other)

        usage = self._dashboard().layout_usage

        self.assertEqual(usage.projects_with_bed_layout.count, 1)
        self.assertEqual(usage.projects_with_field_layout.count, 1)
        self.assertEqual(usage.projects_with_any_layout.count, 2)

    def test_crop_diversity_counts_distinct_names_not_duplicate_rows(self):
        Crop.objects.create(name='Tomate', project=self.project)
        Crop.objects.create(name='Tomate', project=self.project, variety='Ochsenherz')
        Crop.objects.create(name='Möhre', project=self.project)

        self.assertEqual(self._dashboard().average_distinct_crops_per_project, 1.0)

    def test_tasks_are_reported_as_created_against_completed(self):
        Task.objects.create(title='Offen', project=self.project)
        Task.objects.create(title='Erledigt', project=self.project, status='completed')
        Task.objects.create(title='Abgebrochen', project=self.project, status='cancelled')

        usage = self._dashboard().task_usage

        self.assertEqual(usage.created, 3)
        self.assertEqual(usage.completed, 1)
        self.assertEqual(usage.completion.percent, 33.3)

    def test_projects_from_the_demo_template_are_told_apart_from_empty_ones(self):
        Project.objects.filter(pk=self.project.pk).update(
            description=DEMO_PROJECT_DESCRIPTION,
        )

        share = self._dashboard().projects_from_template

        self.assertEqual(share.count, 1)
        self.assertEqual(share.total, 2)
        self.assertEqual(share.percent, 50.0)


class EngagementCropLibraryTests(TestCase):
    """Contribution to, and consumption of, the shared public crop library."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # shares and averages below are only readable with a known population.
        Project.objects.all().delete()
        self.project = Project.objects.create(name='Bibliothek', slug='bibliothek')
        self.published = PublicCrop.objects.create(
            name='Tomate',
            status=PublicCrop.STATUS_PUBLISHED,
            source_project=self.project,
            version=2,
        )

    def _library(self):
        return build_engagement_dashboard(now=self.now).crop_library

    def test_published_entries_are_counted_per_contributing_project(self):
        PublicCrop.objects.create(
            name='Möhre', status=PublicCrop.STATUS_PUBLISHED, source_project=self.project,
        )

        library = self._library()

        self.assertEqual(library.published_entries, 2)
        self.assertEqual(library.contributions[0].project_name, 'Bibliothek')
        self.assertEqual(library.contributions[0].published_count, 2)

    def test_unpublished_entries_never_count_as_a_contribution(self):
        PublicCrop.objects.create(name='Entwurf', status=PublicCrop.STATUS_DRAFT)

        self.assertEqual(self._library().published_entries, 1)

    def test_imported_and_self_entered_crops_are_told_apart(self):
        Crop.objects.create(
            name='Übernommen',
            project=self.project,
            source_public_crop=self.published,
            source_public_version=2,
        )
        Crop.objects.create(name='Selbst', project=self.project)

        library = self._library()

        self.assertEqual(library.imported_crops, 1)
        self.assertEqual(library.self_entered_crops, 1)

    def test_a_crop_on_the_current_library_version_has_no_pending_update(self):
        Crop.objects.create(
            name='Aktuell',
            project=self.project,
            source_public_crop=self.published,
            source_public_version=2,
        )

        self.assertEqual(self._library().crops_with_pending_update, 0)

    def test_a_crop_behind_the_library_version_is_a_pending_update(self):
        Crop.objects.create(
            name='Veraltet',
            project=self.project,
            source_public_crop=self.published,
            source_public_version=1,
        )

        self.assertEqual(self._library().crops_with_pending_update, 1)

    def test_discussion_comments_and_revisions_measure_collaboration(self):
        topic = PublicCropDiscussionTopic.objects.create(
            public_crop=self.published, title='Frage zur Sorte',
        )
        PublicCropDiscussionComment.objects.create(topic=topic, body='Antwort')
        deleted = PublicCropDiscussionComment.objects.create(topic=topic, body='Gelöscht')
        PublicCropDiscussionComment.objects.filter(pk=deleted.pk).update(deleted_at=self.now)
        PublicCropRevision.objects.create(public_crop=self.published, version=1)
        PublicCropRevision.objects.create(public_crop=self.published, version=2)

        library = self._library()

        self.assertEqual(library.discussion_comments, 1)
        self.assertEqual(library.revisions, 2)


class EngagementDashboardExclusionTests(TestCase):
    """All project metrics share the same default population."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # counts below are only readable with a known population.
        Project.objects.all().delete()
        self.superuser = get_user_model().objects.create_superuser(
            username='exclusion-admin',
            email='exclusion-admin@example.com',
            password='test-password',
            last_login=self.now,
        )
        self.other_user = get_user_model().objects.create_user(
            username='exclusion-other', password='test-password',
        )

        self.external_project = Project.objects.create(name='Extern', slug='exclusion-extern')
        ProjectMembership.objects.create(user=self.other_user, project=self.external_project)

        self.own_solo_project = Project.objects.create(
            name='Meine Spielwiese', slug='exclusion-own-solo',
        )
        ProjectMembership.objects.create(user=self.superuser, project=self.own_solo_project)

        self.shared_project = Project.objects.create(name='Gemeinsam', slug='exclusion-shared')
        ProjectMembership.objects.create(user=self.superuser, project=self.shared_project)
        ProjectMembership.objects.create(user=self.other_user, project=self.shared_project)

        self.demo_project = Project.objects.create(
            name='Solawi Sonnenacker', slug='exclusion-demo', description=DEMO_PROJECT_DESCRIPTION,
        )
        ProjectMembership.objects.create(user=self.other_user, project=self.demo_project)

    def _dashboard(self, **kwargs):
        return build_engagement_dashboard(now=self.now, **kwargs)

    def test_a_project_where_the_superuser_is_the_sole_member_is_hidden(self) -> None:
        dashboard = self._dashboard()

        slugs = {row.project.slug for row in dashboard.projects}
        self.assertNotIn('exclusion-own-solo', slugs)

    def test_a_project_shared_with_others_stays_visible_even_as_a_member(self) -> None:
        dashboard = self._dashboard()

        slugs = {row.project.slug for row in dashboard.projects}
        self.assertIn('exclusion-shared', slugs)

    def test_demo_projects_are_hidden_regardless_of_who_is_a_member(self) -> None:
        dashboard = self._dashboard()

        slugs = {row.project.slug for row in dashboard.projects}
        self.assertNotIn('exclusion-demo', slugs)

    def test_external_projects_the_superuser_is_not_part_of_stay_visible(self) -> None:
        dashboard = self._dashboard()

        slugs = {row.project.slug for row in dashboard.projects}
        self.assertIn('exclusion-extern', slugs)

    def test_include_hidden_shows_every_project_again(self) -> None:
        dashboard = self._dashboard(include_hidden=True)

        slugs = {row.project.slug for row in dashboard.projects}
        self.assertEqual(
            slugs,
            {'exclusion-extern', 'exclusion-own-solo', 'exclusion-shared', 'exclusion-demo'},
        )
        self.assertTrue(dashboard.show_all)

    def test_hidden_projects_count_reports_how_many_are_excluded(self) -> None:
        dashboard = self._dashboard()

        self.assertEqual(dashboard.hidden_projects_count, 2)

    def test_hidden_projects_count_stays_the_same_when_showing_all(self) -> None:
        dashboard = self._dashboard(include_hidden=True)

        self.assertEqual(dashboard.hidden_projects_count, 2)

    def test_gesamtuebersicht_project_totals_match_the_filtered_table(self) -> None:
        dashboard = self._dashboard()

        self.assertEqual(dashboard.total_projects, len(dashboard.projects))
        self.assertEqual(dashboard.total_projects, 2)

    def test_user_totals_exclude_superusers_staff_and_guests(self) -> None:
        dashboard = self._dashboard()

        self.assertEqual(dashboard.total_users, 1)
        self.assertEqual(dashboard.users_logged_in_30_days, 0)

    def test_user_totals_include_the_superuser_again_when_showing_all(self) -> None:
        dashboard = self._dashboard(include_hidden=True)

        self.assertEqual(dashboard.total_users, 2)
        self.assertEqual(dashboard.users_logged_in_30_days, 1)

    def test_scratch_demo_and_guest_projects_are_excluded_from_every_breakdown(self) -> None:
        self._seed_demo_project_data()
        Task.objects.create(title='Test task', project=self.own_solo_project)
        guest = get_user_model().objects.create_user(username='guest')
        guest_project = Project.objects.create(name='Guest', slug='exclusion-guest')
        GuestDemoSession.objects.create(
            user=guest, project=guest_project, expires_at=self.now + timedelta(hours=1),
        )
        Task.objects.create(title='Guest task', project=guest_project)

        dashboard = self._dashboard()

        self.assertEqual(
            {row.project.pk for row in dashboard.projects},
            {self.external_project.pk, self.shared_project.pk},
        )
        self.assertEqual(dashboard.adoption.tasks, Share(count=0, total=2))
        self.assertEqual(sum(month.new_projects for month in dashboard.monthly_growth), 2)
        self.assertEqual(dashboard.season_usage.average_seasons_per_project, 0.0)
        self.assertEqual(dashboard.season_usage.projects_with_pattern.count, 0)
        self.assertEqual(dashboard.layout_usage.projects_with_any_layout.total, 2)
        self.assertEqual(dashboard.average_distinct_crops_per_project, 0.0)
        self.assertEqual(dashboard.task_usage.created, 0)
        self.assertEqual(dashboard.crop_library.published_entries, 0)
        self.assertEqual(dashboard.crop_library.self_entered_crops, 0)
        self.assertEqual(dashboard.total_users, 1)

    def test_the_demo_template_share_still_counts_every_project(self) -> None:
        share = self._dashboard().projects_from_template

        self.assertEqual(share, Share(count=1, total=4))

    def test_include_hidden_brings_demo_projects_back_into_the_breakdowns(self) -> None:
        self._seed_demo_project_data()

        dashboard = self._dashboard(include_hidden=True)

        self.assertIn(
            'exclusion-demo', {row.project.slug for row in dashboard.projects},
        )
        self.assertEqual(dashboard.adoption.tasks, Share(count=1, total=4))
        self.assertEqual(dashboard.season_usage.projects_with_pattern.count, 1)
        self.assertEqual(dashboard.average_distinct_crops_per_project, 0.2)
        self.assertEqual(dashboard.task_usage.created, 1)
        self.assertEqual(dashboard.crop_library.published_entries, 1)
        self.assertEqual(dashboard.crop_library.self_entered_crops, 1)

    def _seed_demo_project_data(self) -> None:
        Task.objects.create(title='Demo-Aufgabe', project=self.demo_project)
        Crop.objects.create(name='Demo-Tomate', project=self.demo_project)
        Season.objects.create(
            project=self.demo_project,
            start_date=timezone.datetime(2026, 1, 1).date(),
            end_date=timezone.datetime(2026, 12, 31).date(),
        )
        SeasonPattern.objects.create(project=self.demo_project, start_day=1, start_month=3)
        PublicCrop.objects.create(
            name='Demo-Eintrag',
            status=PublicCrop.STATUS_PUBLISHED,
            source_project=self.demo_project,
        )


class EngagementDashboardShowAllViewTests(TestCase):
    """The admin view's `show_all` query parameter and the banner it drives."""

    def setUp(self) -> None:
        self.superuser = get_user_model().objects.create_superuser(
            username='show-all-admin',
            email='show-all-admin@example.com',
            password='test-password',
        )
        self.solo_project = Project.objects.create(name='Nur ich', slug='show-all-solo')
        ProjectMembership.objects.create(user=self.superuser, project=self.solo_project)
        self.shared_project = Project.objects.create(name='Team', slug='show-all-shared')
        other = get_user_model().objects.create_user(
            username='show-all-other', password='test-password',
        )
        ProjectMembership.objects.create(user=self.superuser, project=self.shared_project)
        ProjectMembership.objects.create(user=other, project=self.shared_project)

    @staticmethod
    def _projects_table_html(response) -> str:
        """Return the project table without the other dashboard sections."""
        content = response.content.decode()
        start = content.index('<caption>Projekte</caption>')
        end = content.index('</table>', start)
        return content[start:end]

    @classmethod
    def _projects_table_rows(cls, response) -> str:
        """Return only the `<tbody>` of the "Projekte" table (row order, no headers)."""
        table = cls._projects_table_html(response)
        start = table.index('<tbody>')
        end = table.index('</tbody>') + len('</tbody>')
        return table[start:end]

    def test_the_default_view_hides_the_superusers_own_project_and_shows_a_count(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'))

        table = self._projects_table_html(response)
        self.assertNotIn('Nur ich', table)
        self.assertIn('Team', table)
        self.assertContains(response, 'Superuser-Projekt aus den Projektkennzahlen ausgeblendet')
        self.assertContains(response, 'Alle anzeigen')

    def test_show_all_reveals_every_project_and_the_reset_link(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'), {'show_all': '1'})

        table = self._projects_table_html(response)
        self.assertIn('Nur ich', table)
        self.assertIn('Team', table)
        self.assertContains(response, 'Alle Projekte werden in den Projektkennzahlen')
        self.assertContains(response, 'Filter wieder aktivieren')

    def test_show_all_survives_column_sorting(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(
            reverse('admin:farm_project_engagement'), {'o': 'name', 'show_all': '1'},
        )

        self.assertEqual(response.status_code, 200)
        table = self._projects_table_html(response)
        self.assertLess(table.index('Nur ich'), table.index('Team'))
        self.assertIn('show_all=1', response.content.decode())

    def test_sorting_survives_the_show_all_toggle_link(self) -> None:
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'), {'o': 'name'})

        self.assertContains(response, 'href="?o=name&amp;show_all=1"')

    def test_activity_filter_preserves_sort_and_population_toggle(self) -> None:
        self.client.force_login(self.superuser)
        url = reverse('admin:farm_project_engagement')
        location = Location.objects.create(name='Recent', project=self.shared_project)
        Location.objects.filter(pk=location.pk).update(
            created_at=timezone.now() - timedelta(days=10),
            updated_at=timezone.now() - timedelta(days=10),
        )
        revision = EntityRevision.objects.create(
            project=self.shared_project,
            entity_type='location',
            object_id=location.pk,
            action=EntityRevision.ACTION_CREATED,
            snapshot={},
            actor_account=self.superuser,
        )
        EntityRevision.objects.filter(pk=revision.pk).update(
            created_at=timezone.now() - timedelta(days=10),
        )

        seven = self.client.get(url, {'activity': '7', 'show_all': '1'})
        thirty = self.client.get(url, {'activity': '30', 'o': '-parcel_area'})
        self.assertNotIn('Team', self._projects_table_rows(seven))
        self.assertIn('Team', self._projects_table_rows(thirty))
        self.assertNotIn('Nur ich', self._projects_table_rows(thirty))
        self.assertContains(thirty, 'href="?o=-parcel_area&amp;activity=30&amp;show_all=1"')
        self.assertContains(
            seven, 'href="?o=-parcel_area&amp;status=active&amp;show_all=1#projects"',
        )
        self.assertNotContains(thirty, 'Datenreichtum je Projekt')
        self.assertNotContains(thirty, 'Aktive Projekte im Detail')

    def test_search_status_filter_counts_first_click_sort_and_anchors(self) -> None:
        self.client.force_login(self.superuser)
        url = reverse('admin:farm_project_engagement')
        now = timezone.now()
        other_user = get_user_model().objects.create_user(username='filter-user')
        alpha_active = Project.objects.create(name='Alpha Hof', slug='alpha-hof')
        alpha_quiet = Project.objects.create(name='Alpha Wiese', slug='alpha-wiese')
        beta_unknown = Project.objects.create(name='Beta Acker', slug='beta-acker')
        beta_fresh = Project.objects.create(name='Beta Neu', slug='beta-neu')
        for project in (alpha_active, alpha_quiet, beta_unknown, beta_fresh):
            ProjectMembership.objects.create(user=other_user, project=project)
        Crop.objects.create(name='Karotte', project=beta_unknown)
        Location.objects.create(name='Standard', project=beta_fresh)
        for project, days in ((alpha_active, 2), (alpha_quiet, 14)):
            rev = EntityRevision.objects.create(
                project=project, entity_type='crop', object_id=1,
                action=EntityRevision.ACTION_UPDATED, snapshot={}, actor_account=other_user,
            )
            EntityRevision.objects.filter(pk=rev.pk).update(created_at=now - timedelta(days=days))

        response = self.client.get(url, {'q': 'alpha', 'period': '7', 'series': 'registrations'})
        self.assertEqual(response.status_code, 200)
        body = response.content.decode()
        self.assertIn('Alle (2)', body)
        self.assertIn('Aktiv (1)', body)
        self.assertIn('Ruhig (1)', body)
        self.assertIn('Inaktiv (0)', body)
        self.assertIn('Nur angelegt (0)', body)
        self.assertIn('action="#projects"', body)
        self.assertIn('name="period" value="7"', body)
        self.assertIn('name="series" value="registrations"', body)
        # First-click defaults: name & status ascending; numeric & date descending.
        self.assertIn(
            'href="?o=name&amp;q=alpha&amp;period=7&amp;series=registrations#projects"', body,
        )
        self.assertIn(
            'href="?o=status&amp;q=alpha&amp;period=7&amp;series=registrations#projects"', body,
        )
        for key in (
            'created_at', 'parcel_area', 'member_count', 'planting_plan_count', 'last_active',
        ):
            self.assertIn(
                f'href="?o=-{key}&amp;q=alpha&amp;period=7&amp;series=registrations#projects"',
                body,
            )
        # Every interactive control carries a stable data-usage-control attribute.
        for control_id in (
            'show-all-toggle',
            'search-form',
            'search-input',
            'search-submit',
            'search-clear',
            'status-filter-all',
            'status-filter-active',
            'status-filter-quiet',
            'status-filter-inactive',
            'status-filter-created_only',
            'sort-primary-name',
            'sort-primary-created_at',
            'sort-primary-status',
            'trend-period-7',
            'trend-series-registrations',
        ):
            self.assertIn(f'data-usage-control="{control_id}"', body)

        filtered = self.client.get(url, {'status': 'inactive'})
        rows_html = self._projects_table_rows(filtered)
        self.assertIn('Beta Acker', rows_html)
        self.assertIn('unbekannt', rows_html)
        self.assertNotIn('Beta Neu', rows_html)

        fresh = self.client.get(url, {'status': 'created_only'})
        fresh_html = self._projects_table_rows(fresh)
        self.assertIn('Beta Neu', fresh_html)
        self.assertIn('noch nie', fresh_html)
        self.assertNotIn('Beta Acker', fresh_html)

        # Unified active project figures agree across dashboard, status counts, and trends.
        full_7 = self.client.get(url, {'period': '7'})
        self.assertEqual(
            full_7.context['trends'].active_projects,
            full_7.context['dashboard'].active_projects_7_days,
        )
        full_30 = self.client.get(url, {'period': '30'})
        self.assertEqual(
            full_30.context['trends'].active_projects,
            full_30.context['dashboard'].active_projects_30_days,
        )
        full_90 = self.client.get(url, {'period': '90'})
        self.assertEqual(
            full_90.context['trends'].active_projects,
            full_90.context['dashboard'].active_projects_in_days(90),
        )

    def test_sort_controls_render_toggle_and_remove_with_fallbacks(self) -> None:
        self.client.force_login(self.superuser)
        response = self.client.get(
            reverse('admin:farm_project_engagement'), {'o': '-planting_plan_count'},
        )
        body = response.content.decode()
        self.assertIn('data-usage-control="sort-toggle-planting_plan_count"', body)
        self.assertIn('data-usage-control="sort-remove-planting_plan_count"', body)
        self.assertIn('data-usage-fallback="sort-primary-planting_plan_count"', body)
        self.assertIn('href="?o=planting_plan_count#projects"', body)
        self.assertIn('href="?#projects"', body)

    def test_sorted_column_title_reverses_order_in_both_directions(self) -> None:
        self.client.force_login(self.superuser)
        url = reverse('admin:farm_project_engagement')
        base_params = {'q': 'alpha', 'status': 'active', 'period': '30'}
        suffix = 'q=alpha&status=active&period=30#projects'
        suffix_html = 'q=alpha&amp;status=active&amp;period=30#projects'

        cases = [
            ('planting_plan_count', '-planting_plan_count', 'planting_plan_count', 'name', 'name'),
            ('planting_plan_count', 'planting_plan_count', '-planting_plan_count', 'name', 'name'),
            ('name', 'name', '-name', 'planting_plan_count', '-planting_plan_count'),
            ('name', '-name', 'name', 'planting_plan_count', '-planting_plan_count'),
            ('status', 'status', '-status', 'created_at', '-created_at'),
            ('status', '-status', 'status', 'created_at', '-created_at'),
        ]
        for sorted_key, current_order, expected_next, other_key, expected_other in cases:
            with self.subTest(sorted_key=sorted_key, current_order=current_order):
                response = self.client.get(url, {**base_params, 'o': current_order})
                self.assertEqual(response.status_code, 200)
                columns = {col['key']: col for col in response.context['project_columns']}
                sorted_col = columns[sorted_key]
                expected_url = f'?o={expected_next}&{suffix}'
                self.assertTrue(sorted_col['is_sorted'])
                self.assertEqual(sorted_col['url_primary'], expected_url)
                self.assertEqual(sorted_col['url_toggle'], expected_url)

                other_col = columns[other_key]
                self.assertFalse(other_col['is_sorted'])
                self.assertEqual(other_col['url_primary'], f'?o={expected_other}&{suffix}')

                body = response.content.decode()
                self.assertIn(
                    f'href="?o={expected_next}&amp;{suffix_html}" '
                    f'data-usage-control="sort-primary-{sorted_key}"',
                    body,
                )

    def test_the_default_order_without_an_o_param_matches_sorting_by_last_active_desc(self) -> None:
        self.client.force_login(self.superuser)

        default_response = self.client.get(
            reverse('admin:farm_project_engagement'), {'show_all': '1'},
        )
        explicit_response = self.client.get(
            reverse('admin:farm_project_engagement'), {'show_all': '1', 'o': '-last_active'},
        )

        self.assertEqual(
            self._projects_table_rows(default_response),
            self._projects_table_rows(explicit_response),
        )

    def test_cleanup_history_retains_latest_human_revision_despite_newer_system_revision(
        self,
    ) -> None:
        now = timezone.now()
        old_human = EntityRevision.objects.create(
            project=self.shared_project,
            entity_type='crop',
            object_id=42,
            action=EntityRevision.ACTION_UPDATED,
            snapshot={},
            actor_account=self.superuser,
        )
        older_human = EntityRevision.objects.create(
            project=self.shared_project,
            entity_type='crop',
            object_id=42,
            action=EntityRevision.ACTION_CREATED,
            snapshot={},
            actor_account=self.superuser,
        )
        pre_cutoff_system = EntityRevision.objects.create(
            project=self.shared_project,
            entity_type='crop',
            object_id=42,
            action=EntityRevision.ACTION_UPDATED,
            snapshot={},
            actor_account=None,
            user_name='',
        )
        EntityRevision.objects.filter(pk=older_human.pk).update(
            created_at=now - timedelta(days=HISTORY_RETENTION_DAYS + 30),
        )
        EntityRevision.objects.filter(pk=old_human.pk).update(
            created_at=now - timedelta(days=HISTORY_RETENTION_DAYS + 10),
        )
        EntityRevision.objects.filter(pk=pre_cutoff_system.pk).update(
            created_at=now - timedelta(days=HISTORY_RETENTION_DAYS + 1),
        )

        call_command('cleanup_history', stdout=StringIO())

        self.assertFalse(EntityRevision.objects.filter(pk=older_human.pk).exists())
        self.assertTrue(EntityRevision.objects.filter(pk=old_human.pk).exists())
        self.assertTrue(EntityRevision.objects.filter(pk=pre_cutoff_system.pk).exists())

    def test_static_dashboard_script_is_resolvable(self) -> None:
        from django.contrib.staticfiles import finders

        self.assertIsNotNone(finders.find('farm/admin/engagement_dashboard.js'))
        self.assertIsNotNone(finders.find('farm/admin/engagement_dashboard.css'))

    def test_part3_layout_order_header_period_default_and_collapsed_sections(self) -> None:
        self.client.force_login(self.superuser)
        url = reverse('admin:farm_project_engagement')

        response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.context['trend_period'], 7)
        body = response.content.decode()

        # Single period selector in header, no duplicate selector inside activity trends.
        self.assertEqual(body.count('data-usage-control="trend-period-7"'), 1)
        self.assertEqual(body.count('data-usage-control="trend-period-30"'), 1)
        self.assertEqual(body.count('data-usage-control="trend-period-90"'), 1)

        # Jump links precede key figures, which precede projects, activation, and more sections.
        self.assertLess(body.index('id="key-figures"'), body.index('id="projects"'))
        self.assertLess(body.index('id="projects"'), body.index('id="activation"'))
        self.assertLess(body.index('id="activation"'), body.index('id="more-sections"'))
        for target in ('#key-figures', '#projects', '#activation', '#more-sections'):
            self.assertIn(f'href="{target}" data-usage-jump', body)

        # All 5 key figures appear in the exact required order.
        kpi_html = body.split('id="key-figures"', 1)[1].split('</section>', 1)[0]
        labels = [
            'Aktive Projekte',
            'Aktive Nutzer',
            'Nutzeraktionen',
            'Neue Registrierungen',
            'Neue Projekte',
        ]
        positions = [kpi_html.index(f'<dt>{label}</dt>') for label in labels]
        self.assertEqual(positions, sorted(positions))
        self.assertNotIn('%', kpi_html)

        # Duplicate active-project rows are removed from Gesamtübersicht.
        overview_html = body.split('id="section-overview"', 1)[1].split('</details>', 1)[0]
        self.assertNotIn('Aktive Projekte (letzte 7 Tage)', overview_html)
        self.assertNotIn('Aktive Projekte (letzte 30 Tage)', overview_html)
        self.assertIn('Projekte gesamt', overview_html)
        self.assertIn('Registrierte Nutzer', overview_html)
        self.assertIn('Nutzer mit Login (letzte 30 Tage)', overview_html)

        # All 7 Weitere Bereiche sections exist and are collapsed by default.
        for section_id in (
            'section-overview',
            'activity-trends',
            'section-demo-usage',
            'section-feature-usage',
            'section-seasons-layouts',
            'section-crop-library',
            'section-storage',
        ):
            self.assertIn(f'<details class="usage-section" id="{section_id}">', body)
            self.assertNotIn(f'<details class="usage-section" id="{section_id}" open', body)

        # Compact mobile list and sort dropdown preserve active query params.
        filtered = self.client.get(
            url, {'q': 'Team', 'status': 'active', 'period': '30', 'series': 'registrations'},
        )
        filtered_body = filtered.content.decode()
        self.assertIn('id="mobile-project-sort"', filtered_body)
        self.assertIn('data-usage-control="mobile-sort"', filtered_body)
        self.assertIn('class="usage-projects-mobile"', filtered_body)
        mobile_sort_html = filtered_body.split('class="usage-mobile-sort"', 1)[1].split(
            '</form>', 1,
        )[0]
        self.assertIn('action="#projects"', mobile_sort_html)
        self.assertIn('name="q" value="Team"', mobile_sort_html)
        self.assertIn('name="status" value="active"', mobile_sort_html)
        self.assertIn('name="period" value="30"', mobile_sort_html)
        self.assertIn('name="series" value="registrations"', mobile_sort_html)

    def test_relative_last_active_tooltips_and_status_dots(self) -> None:
        now = timezone.now()
        today_dt = now
        yesterday_dt = now - timedelta(days=1)
        five_days_dt = now - timedelta(days=5)

        other = get_user_model().objects.create_user(username='rel-user')
        for slug, stamp in (
            ('rel-today', today_dt),
            ('rel-yesterday', yesterday_dt),
            ('rel-five', five_days_dt),
        ):
            project = Project.objects.create(name=slug, slug=slug)
            ProjectMembership.objects.create(user=other, project=project)
            rev = EntityRevision.objects.create(
                project=project, entity_type='crop', object_id=1,
                action=EntityRevision.ACTION_UPDATED, snapshot={}, actor_account=other,
            )
            EntityRevision.objects.filter(pk=rev.pk).update(created_at=stamp)

        self.client.force_login(self.superuser)
        response = self.client.get(reverse('admin:farm_project_engagement'))
        table = self._projects_table_rows(response)
        self.assertIn('>heute</time>', table)
        self.assertIn('>gestern</time>', table)
        self.assertIn('>vor 5 Tagen</time>', table)
        self.assertIn('title="', table)
        self.assertIn('class="usage-status-dot"', table)

    def test_activation_funnel_and_monthly_table_format(self) -> None:
        # Remove the seeded migration project so funnel counts are strictly 3.
        Project.objects.exclude(pk__in=[self.shared_project.pk, self.solo_project.pk]).delete()
        now = timezone.now()
        user = get_user_model().objects.create_user(username='funnel-user')
        # 1) Active with parcel, crop, and planting plan
        p_full = Project.objects.create(name='Full', slug='funnel-full')
        ProjectMembership.objects.create(user=user, project=p_full)
        loc = Location.objects.create(name='Hof', project=p_full)
        Field.objects.create(name='Parzelle', location=loc, project=p_full, area_sqm=100)
        Crop.objects.create(name='Tomate', project=p_full)
        PlantingPlan.objects.create(project=p_full)
        rev = EntityRevision.objects.create(
            project=p_full, entity_type='crop', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={}, actor_account=user,
        )
        EntityRevision.objects.filter(pk=rev.pk).update(created_at=now - timedelta(days=3))

        # 2) Has planting plan and crop, but inactive >30 days (no parcel)
        p_stale = Project.objects.create(name='Stale', slug='funnel-stale')
        ProjectMembership.objects.create(user=user, project=p_stale)
        Crop.objects.create(name='Salat', project=p_stale)
        PlantingPlan.objects.create(project=p_stale)
        stale_rev = EntityRevision.objects.create(
            project=p_stale, entity_type='crop', object_id=2,
            action=EntityRevision.ACTION_CREATED, snapshot={}, actor_account=user,
        )
        EntityRevision.objects.filter(pk=stale_rev.pk).update(created_at=now - timedelta(days=45))

        # Align all 3 projects to the same month so the monthly row shows "2 von 3".
        this_month_start = datetime(now.year, now.month, 1, 12, 0, tzinfo=UTC)
        for proj in (self.shared_project, p_full, p_stale):
            Project.objects.filter(pk=proj.pk).update(created_at=this_month_start)

        dashboard = build_engagement_dashboard(now=now)
        counts = {step.key: step.share.count for step in dashboard.activation_funnel}
        self.assertEqual(
            counts,
            {'created': 3, 'parcel': 1, 'crop': 2, 'planting_plan': 2, 'active_30_days': 1},
        )
        self.assertEqual(
            [step.label for step in dashboard.activation_funnel],
            [
                'Projekt angelegt',
                'Parzelle angelegt',
                'Kultur hinzugefügt',
                'Erster Anbauplan',
                'Davon in den letzten 30 Tagen aktiv',
            ],
        )

        self.client.force_login(self.superuser)
        response = self.client.get(reverse('admin:farm_project_engagement'))
        activation_html = response.content.decode().split('id="activation"', 1)[1].split(
            '</section>', 1,
        )[0]
        self.assertIn('<progress class="usage-bar"', activation_html)
        self.assertIn('>2 von 3</td>', activation_html)
        self.assertIn('Median Tage bis zum ersten Anbauplan', activation_html)
        self.assertNotIn('Anteil aktiviert', activation_html)

    def test_previous_period_coverage_and_90_day_retention_rule(self) -> None:
        now = datetime(2026, 12, 26, 12, tzinfo=UTC)
        today = now.date()
        user = get_user_model().objects.create_user(username='prev-user')
        ProjectMembership.objects.create(user=user, project=self.shared_project)
        # Current 7-day window: Dec 20..Dec 26; previous 7-day window: Dec 13..Dec 19.
        ProjectChangeDay.objects.create(
            project=self.shared_project, day=today - timedelta(days=10), category='crop', created=1,
        )
        ProjectActiveUserDay.objects.create(
            project=self.shared_project, user=user, day=today - timedelta(days=10),
        )
        ProjectActionDay.objects.create(
            project=self.shared_project, day=today - timedelta(days=10), category='crop', count=5,
        )
        prev_user = get_user_model().objects.create_user(username='prev-reg')
        get_user_model().objects.filter(pk=prev_user.pk).update(
            date_joined=datetime(2026, 12, 15, 10, tzinfo=UTC),
        )
        prev_proj = Project.objects.create(name='Prev Proj', slug='prev-proj')
        Project.objects.filter(pk=prev_proj.pk).update(
            created_at=datetime(2026, 12, 15, 10, tzinfo=UTC),
        )

        # Fully covered previous 7-day window.
        early = datetime(2026, 1, 1, 0, tzinfo=UTC)
        with patch('farm.services.activity_trends.migration_applied_at', return_value=early):
            trends_7 = build_activity_trends(
                now, days=7, series='user_actions', include_hidden=False,
                excluded_project_ids=set(),
            )
            self.assertEqual(trends_7.previous_active_projects, 1)
            self.assertEqual(trends_7.previous_active_users, 1)
            self.assertEqual(trends_7.previous_user_actions, 5)
            self.assertEqual(trends_7.previous_registrations, 1)
            self.assertEqual(trends_7.previous_new_projects, 1)

            trends_7_override = build_activity_trends(
                now, days=7, series='user_actions', include_hidden=False,
                excluded_project_ids=set(), active_projects_override=2,
            )
            self.assertIsNone(trends_7_override.previous_active_projects)
            self.assertEqual(trends_7_override.previous_active_users, 1)

            # At 90 days, activity rows are retained for 90 days so previous activity is unknown.
            trends_90 = build_activity_trends(
                now, days=90, series='user_actions', include_hidden=False,
                excluded_project_ids=set(),
            )
            self.assertIsNone(trends_90.previous_active_projects)
            self.assertIsNone(trends_90.previous_active_users)
            self.assertIsNone(trends_90.previous_user_actions)
            self.assertEqual(trends_90.previous_registrations, 0)
            self.assertEqual(trends_90.previous_new_projects, 0)

        # Partial coverage on first day of previous 7-day window counts as not covered.
        mid_first_day = datetime(2026, 12, 13, 8, tzinfo=UTC)
        with patch(
            'farm.services.activity_trends.migration_applied_at', return_value=mid_first_day,
        ):
            trends_partial = build_activity_trends(
                now, days=7, series='user_actions', include_hidden=False,
                excluded_project_ids=set(),
            )
            self.assertIsNone(trends_partial.previous_active_projects)
            self.assertIsNone(trends_partial.previous_active_users)
            self.assertIsNone(trends_partial.previous_user_actions)

        # Rendered page displays "Vorperiode: N" or "Vorperiode nicht erfasst" without %.
        self.client.force_login(self.superuser)
        with patch('farm.services.activity_trends.migration_applied_at', return_value=early):
            resp_7 = self.client.get(reverse('admin:farm_project_engagement'), {'period': '7'})
            resp_90 = self.client.get(reverse('admin:farm_project_engagement'), {'period': '90'})
        kpi_7 = resp_7.content.decode().split('id="key-figures"', 1)[1].split('</section>', 1)[0]
        active_card_7 = kpi_7.split('Aktive Projekte', 1)[1].split('</div>', 1)[0]
        self.assertIn('Vorperiode nicht erfasst', active_card_7)
        self.assertNotIn('%', kpi_7)
        kpi_90 = resp_90.content.decode().split('id="key-figures"', 1)[1].split('</section>', 1)[0]
        self.assertEqual(kpi_90.count('Vorperiode nicht erfasst'), 3)
        self.assertEqual(kpi_90.count('Vorperiode: '), 2)
        self.assertNotIn('%', kpi_90)


class DemoUsageSummaryTests(TestCase):
    """The "Demo-Nutzung" block: how often the demo is created, used, and
    leads to a real (non-demo) project afterwards."""

    def setUp(self) -> None:
        self.now = timezone.now()
        # A data migration seeds one project into every fresh database; the
        # counts below are only readable with a known population.
        Project.objects.all().delete()
        self.superuser = get_user_model().objects.create_superuser(
            username='demo-usage-admin',
            email='demo-usage-admin@example.com',
            password='test-password',
        )

    def _demo_project(self, *, days_ago: float, slug: str):
        user = get_user_model().objects.create_user(
            username=f'demo-user-{slug}', password='test-password',
        )
        project = Project.objects.create(
            name=f'Demo {slug}', slug=slug, description=DEMO_PROJECT_DESCRIPTION,
        )
        Project.objects.filter(pk=project.pk).update(created_at=self.now - timedelta(days=days_ago))
        project.refresh_from_db()
        ProjectMembership.objects.create(user=user, project=project)
        return project, user

    def _summary(self, **kwargs):
        return build_demo_usage_summary(now=self.now, **kwargs)

    def test_created_counts_demo_projects_within_each_window(self) -> None:
        self._demo_project(days_ago=1, slug='du-recent')
        self._demo_project(days_ago=15, slug='du-mid')
        self._demo_project(days_ago=100, slug='du-old')

        summary = self._summary()

        self.assertEqual(summary.last_7_days.created, 1)
        self.assertEqual(summary.last_30_days.created, 2)
        self.assertEqual(summary.all_time.created, 3)

    def test_seed_data_alone_does_not_count_as_used(self) -> None:
        """Seeding writes objects with the plain ORM and never records a
        revision, so a demo project with only seeded data is not "used"."""
        project, _user = self._demo_project(days_ago=1, slug='du-seed-only')
        Location.objects.create(name='Seed-Standort', project=project)

        summary = self._summary()

        self.assertEqual(summary.last_7_days.used, 0)
        self.assertEqual(summary.all_time.used, 0)

    def test_a_freshly_loaded_demo_project_is_not_used(self) -> None:
        """Regression: seeding writes a "created" revision per crop through
        `Crop.save()`, which used to mark every demo project as used."""
        user = get_user_model().objects.create_user(
            username='du-real-seed', password='test-password',
        )
        project = create_personal_demo_project(user=user).project
        self.assertTrue(EntityRevision.objects.filter(project=project).exists())

        summary = build_demo_usage_summary()

        self.assertEqual(summary.last_7_days.created, 1)
        self.assertEqual(summary.last_7_days.used, 0)

    def test_a_change_after_seeding_marks_a_loaded_demo_project_as_used(self) -> None:
        user = get_user_model().objects.create_user(
            username='du-real-seed-used', password='test-password',
        )
        project = create_personal_demo_project(user=user).project
        EntityRevision.objects.create(
            project=project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        summary = build_demo_usage_summary()

        self.assertEqual(summary.last_7_days.used, 1)

    def test_a_real_entity_revision_marks_the_project_as_used(self) -> None:
        project, _user = self._demo_project(days_ago=1, slug='du-used')
        EntityRevision.objects.create(
            project=project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        summary = self._summary()

        self.assertEqual(summary.last_7_days.used, 1)
        self.assertEqual(summary.all_time.used, 1)

    def test_seeded_demos_with_edited_descriptions_still_count_as_demos(self) -> None:
        _original, user = self._demo_project(days_ago=3, slug='du-original-demo')
        edited = Project.objects.create(name='Edited demo', slug='du-edited-demo')
        Project.objects.filter(pk=edited.pk).update(
            description='Edited project description',
            created_at=self.now - timedelta(days=1),
            demo_seeded_at=self.now - timedelta(hours=23),
        )
        ProjectMembership.objects.create(user=user, project=edited)
        EntityRevision.objects.create(
            project=edited, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        dashboard = build_engagement_dashboard(self.now)
        summary = self._summary()
        self.assertEqual(dashboard.projects, [])
        self.assertEqual(dashboard.projects_from_template, Share(count=2, total=2))
        self.assertEqual(summary.last_7_days.created, 2)
        self.assertEqual(summary.last_7_days.used, 1)
        self.assertEqual(summary.last_7_days.converted_to_own_project, Share(count=0, total=1))

    def test_a_user_who_later_joins_a_real_project_counts_as_converted(self) -> None:
        _project, user = self._demo_project(days_ago=1, slug='du-converted')
        real_project = Project.objects.create(name='Echt', slug='du-real')
        ProjectMembership.objects.create(user=user, project=real_project)

        summary = self._summary()

        self.assertEqual(summary.last_7_days.converted_to_own_project.count, 1)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 1)
        self.assertEqual(summary.last_7_days.converted_to_own_project.percent, 100.0)

    def test_a_user_without_a_later_real_project_is_not_converted(self) -> None:
        self._demo_project(days_ago=1, slug='du-not-converted')

        summary = self._summary()

        self.assertEqual(summary.last_7_days.converted_to_own_project.count, 0)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 1)

    def test_joining_a_real_project_before_the_demo_does_not_count_as_conversion(self) -> None:
        """Only a project joined *after* the demo counts — a membership that
        predates trying the demo was not caused by it."""
        user = get_user_model().objects.create_user(
            username='du-preexisting', password='test-password',
        )
        real_project = Project.objects.create(name='Vorher', slug='du-preexisting-real')
        ProjectMembership.objects.create(user=user, project=real_project)
        ProjectMembership.objects.filter(user=user, project=real_project).update(
            created_at=self.now - timedelta(days=10),
        )
        demo_project = Project.objects.create(
            name='Demo danach', slug='du-preexisting-demo', description=DEMO_PROJECT_DESCRIPTION,
        )
        Project.objects.filter(pk=demo_project.pk).update(created_at=self.now - timedelta(days=1))
        ProjectMembership.objects.create(user=user, project=demo_project)

        summary = self._summary()

        self.assertEqual(summary.last_7_days.converted_to_own_project.count, 0)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 1)

    def test_the_superusers_own_solo_demo_project_is_excluded_from_created_and_used(self) -> None:
        project = Project.objects.create(
            name='Superuser-Test', slug='du-superuser-solo', description=DEMO_PROJECT_DESCRIPTION,
        )
        Project.objects.filter(pk=project.pk).update(created_at=self.now - timedelta(days=1))
        ProjectMembership.objects.create(user=self.superuser, project=project)
        EntityRevision.objects.create(
            project=project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        summary = self._summary(current_user_id=self.superuser.pk)

        self.assertEqual(summary.last_7_days.created, 0)
        self.assertEqual(summary.last_7_days.used, 0)

    def test_the_superuser_is_never_counted_as_a_demo_user_even_on_a_shared_project(self) -> None:
        project, _other_user = self._demo_project(days_ago=1, slug='du-shared')
        ProjectMembership.objects.create(user=self.superuser, project=project)

        summary = self._summary(current_user_id=self.superuser.pk)

        # The project stays visible (shared, not solely the superuser's), but
        # only the other member counts towards the demo-user population.
        self.assertEqual(summary.last_7_days.created, 1)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 1)

    def test_include_hidden_surfaces_the_superusers_own_solo_demo_project(self) -> None:
        """`include_hidden` mirrors the main dashboard's `?show_all=1`: it must
        lift the exclusion here too, not just on the "Projekte" table."""
        project = Project.objects.create(
            name='Superuser-Test', slug='du-show-all-solo', description=DEMO_PROJECT_DESCRIPTION,
        )
        Project.objects.filter(pk=project.pk).update(created_at=self.now - timedelta(days=1))
        ProjectMembership.objects.create(user=self.superuser, project=project)
        EntityRevision.objects.create(
            project=project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        summary = self._summary(current_user_id=self.superuser.pk, include_hidden=True)

        self.assertEqual(summary.last_7_days.created, 1)
        self.assertEqual(summary.last_7_days.used, 1)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 1)

    def test_without_a_current_user_no_project_is_excluded(self) -> None:
        self._demo_project(days_ago=1, slug='du-no-current-user')

        summary = self._summary()

        self.assertEqual(summary.last_7_days.created, 1)

    def _guest_demo_session(self, *, days_ago: float, slug: str):
        project, user = self._demo_project(days_ago=days_ago, slug=slug)
        demo_session = GuestDemoSession.objects.create(
            user=user, project=project, expires_at=self.now + timedelta(hours=8),
        )
        GuestDemoSession.objects.filter(pk=demo_session.pk).update(
            created_at=self.now - timedelta(days=days_ago),
        )
        return project

    def test_finished_guest_demos_are_read_from_the_daily_counters(self) -> None:
        """Guest sessions are deleted after a few hours, so the anonymous daily
        counters are the only record of them."""
        GuestDemoUsageDay.objects.create(
            date=timezone.localdate(self.now - timedelta(days=2)), started=3, used=1,
        )
        GuestDemoUsageDay.objects.create(
            date=timezone.localdate(self.now - timedelta(days=20)), started=5, used=2,
        )
        GuestDemoUsageDay.objects.create(
            date=timezone.localdate(self.now - timedelta(days=100)), started=7, used=4,
        )

        summary = self._summary()

        self.assertEqual(summary.last_7_days.guest_started, 3)
        self.assertEqual(summary.last_7_days.guest_used, 1)
        self.assertEqual(summary.last_30_days.guest_started, 8)
        self.assertEqual(summary.last_30_days.guest_used, 3)
        self.assertEqual(summary.all_time.guest_started, 15)
        self.assertEqual(summary.all_time.guest_used, 7)

    def test_a_live_guest_demo_with_changes_counts_as_used_before_it_is_deleted(self) -> None:
        """A live session's start is already in the counter, but its "used"
        state is only booked on deletion — until then it comes from its
        project's revisions, without double counting the start."""
        GuestDemoUsageDay.objects.create(
            date=timezone.localdate(self.now - timedelta(days=1)), started=2,
        )
        used_project = self._guest_demo_session(days_ago=1, slug='du-guest-used')
        self._guest_demo_session(days_ago=1, slug='du-guest-untouched')
        EntityRevision.objects.create(
            project=used_project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )

        summary = self._summary()

        self.assertEqual(summary.last_7_days.guest_started, 2)
        self.assertEqual(summary.last_7_days.guest_used, 1)

    def test_guest_demo_projects_are_not_counted_as_account_demo_projects(self) -> None:
        self._guest_demo_session(days_ago=1, slug='du-guest-only')

        summary = self._summary()

        self.assertEqual(summary.last_7_days.created, 0)
        self.assertEqual(summary.last_7_days.converted_to_own_project.total, 0)

    def test_the_view_renders_the_demo_usage_block(self) -> None:
        self._demo_project(days_ago=1, slug='du-view')
        self.client.force_login(self.superuser)

        response = self.client.get(reverse('admin:farm_project_engagement'))

        self.assertContains(response, 'Demo-Nutzung')
        self.assertContains(response, 'Gast-Demo gestartet (öffentlicher Link)')
        self.assertContains(response, 'Gast-Demo genutzt')
        self.assertContains(response, 'Demo-Projekt im eigenen Konto angelegt')
        self.assertContains(response, 'Demo-Projekt im eigenen Konto genutzt')
        self.assertContains(response, 'Eigenes Projekt danach angelegt')

    @staticmethod
    def _account_demo_rows_html(response) -> str:
        """The account demo-project rows of the "Demo-Nutzung" table; the
        guest-demo rows above them are unaffected by `show_all`."""
        content = response.content.decode()
        start = content.index('Demo-Projekt im eigenen Konto angelegt')
        end = content.index('</table>', start)
        return content[start:end]

    def test_show_all_reveals_the_superusers_own_demo_project_in_the_view(self) -> None:
        """The admin view must thread `show_all` into the service call, not
        only into the main dashboard, or toggling "Alle anzeigen" would leave
        this block silently stuck on the filtered numbers."""
        project = Project.objects.create(
            name='Superuser-Test', slug='du-view-show-all', description=DEMO_PROJECT_DESCRIPTION,
        )
        Project.objects.filter(pk=project.pk).update(created_at=self.now - timedelta(days=1))
        ProjectMembership.objects.create(user=self.superuser, project=project)
        EntityRevision.objects.create(
            project=project, entity_type='location', object_id=1,
            action=EntityRevision.ACTION_CREATED, snapshot={},
        )
        real_project = Project.objects.create(name='Echt', slug='du-view-show-all-real')
        ProjectMembership.objects.create(user=self.superuser, project=real_project)
        self.client.force_login(self.superuser)

        default_response = self.client.get(reverse('admin:farm_project_engagement'))
        show_all_response = self.client.get(
            reverse('admin:farm_project_engagement'), {'show_all': '1'},
        )

        default_table = self._account_demo_rows_html(default_response)
        show_all_table = self._account_demo_rows_html(show_all_response)
        self.assertIn('>0</td>', default_table)
        self.assertNotIn('>0</td>', show_all_table)


class PlatformActivityTests(TestCase):
    def setUp(self) -> None:
        self.now = timezone.now()
        self.user = get_user_model().objects.create_user(username='activity-member')
        self.project = Project.objects.create(name='Activity test', slug='activity-test')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.client.force_login(self.user)
        self.headers = {'HTTP_X_PROJECT_ID': str(self.project.pk)}
        self.endpoint = '/openfarmplanner/api/crops/'

    def _totals(self, *, days: int = 7, series: str = 'active_users') -> ActivityTrends:
        return build_activity_trends(
            self.now, days=days, series=series, include_hidden=False,
            excluded_project_ids=build_engagement_dashboard(self.now).excluded_project_ids,
        )

    def test_authenticated_changes_deduplicate_retries_and_distinguish_lifecycle(self) -> None:
        created = self.client.post(
            self.endpoint, {'name': 'Usage crop'}, content_type='application/json', **self.headers,
        )
        self.assertEqual(created.status_code, 201, created.content)
        crop_url = f'{self.endpoint}{created.json()["id"]}/'
        payload = {'notes': 'A changed crop'}
        for _ in range(2):
            updated = self.client.patch(
                crop_url, payload, content_type='application/json', **self.headers,
            )
            self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(self.client.get(crop_url, **self.headers).status_code, 200)
        self.assertEqual(self.client.delete(crop_url, **self.headers).status_code, 204)
        restored = self.client.post(f'{crop_url}undelete/', **self.headers)
        self.assertEqual(restored.status_code, 200, restored.content)
        row = ProjectChangeDay.objects.get(project=self.project, category='crop')
        self.assertEqual((row.created, row.updated, row.deleted, row.restored), (1, 1, 1, 1))
        self.assertEqual(ProjectActiveUserDay.objects.filter(user=self.user).count(), 1)

    def _actions(self) -> dict[str, int]:
        return dict(ProjectActionDay.objects.filter(project=self.project).values_list(
            'category', 'count',
        ))

    def test_each_independent_write_counts_as_one_user_action(self) -> None:
        created = self.client.post(
            self.endpoint, {'name': 'Action crop'}, content_type='application/json', **self.headers,
        )
        self.assertEqual(created.status_code, 201, created.content)
        crop_url = f'{self.endpoint}{created.json()["id"]}/'
        for notes in ('First note', 'First note', 'Second note'):
            response = self.client.patch(
                crop_url, {'notes': notes}, content_type='application/json', **self.headers,
            )
            self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(self.client.get(crop_url, **self.headers).status_code, 200)
        self.assertEqual(self.client.delete(crop_url, **self.headers).status_code, 204)
        self.assertEqual(self.client.delete(crop_url, **self.headers).status_code, 404)

        # Create, two real edits and the delete count; no-op edit, read and failed delete do not.
        self.assertEqual(self._actions(), {'crop': 4})

    def test_a_batched_spreadsheet_import_is_one_action_with_its_full_object_count(self) -> None:
        url = '/openfarmplanner/api/crops/import/apply/'

        def apply(import_id: str, rows: list[dict], phase: str) -> None:
            response = self.client.post(url, {
                'items': rows, 'phase': phase, 'import_operation_id': import_id,
                'confirm_updates': True,
            }, content_type='application/json', **self.headers)
            self.assertEqual(response.status_code, 200, response.content)

        preview = self.client.post(
            '/openfarmplanner/api/crops/import/preview/', [{'name': 'Preview only'}],
            content_type='application/json', **self.headers,
        )
        self.assertEqual(preview.status_code, 200, preview.content)
        first = str(uuid4())
        batches = [[{'name': f'Imported crop {row}'} for row in range(start, start + 4)]
                   for start in (0, 4, 8)]
        for rows in batches:
            apply(first, rows, 'crops')
        apply(first, batches[-1], 'crops')  # A retried batch is no new action.
        apply(first, [], 'finalize')
        self.assertEqual(self._actions(), {'crop': 1})
        self.assertEqual(ProjectChangeDay.objects.get(project=self.project).created, 12)

        second = str(uuid4())
        apply(second, [{'name': 'Second import'}], 'crops')
        apply(second, [], 'finalize')
        self.assertEqual(self._actions(), {'crop': 2})
        self.assertEqual(CountedActionOperation.objects.count(), 2)

    def test_a_cascading_growing_area_deletion_counts_once(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Cascading crop')
        Location.objects.create(project=self.project, name='Location staying in the project')
        location = Location.objects.create(project=self.project, name='Action location')
        field = Field.objects.create(project=self.project, location=location, name='Field')
        bed = Bed.objects.create(project=self.project, field=field, name='Bed')
        plans = [PlantingPlan.objects.create(project=self.project, bed=bed, crop=crop)
                 for _ in range(2)]
        url = f'/openfarmplanner/api/locations/{location.pk}/'
        # A used area is retired, never deleted with its plans (#1634).
        self.assertEqual(self.client.delete(url, **self.headers).status_code, 409)
        self.assertEqual(self._actions(), {})
        PlantingPlan.objects.filter(pk__in=[plan.pk for plan in plans]).delete()
        self.assertEqual(self.client.delete(url, **self.headers).status_code, 204)

        # Location, field and bed count as one growing-area action.
        self.assertEqual(self._actions(), {'growing_area': 1})
        self.assertEqual(sum(ProjectChangeDay.objects.values_list('deleted', flat=True)), 3)

    def test_rolled_back_and_background_writes_never_count_as_actions(self) -> None:
        def synthetic_view(request: HttpRequest) -> HttpResponse:
            with transaction.atomic():
                Crop.objects.create(project=self.project, name='Rolled-back crop')
                transaction.set_rollback(True)
            return HttpResponse()

        request = RequestFactory().post(self.endpoint)
        request.user = self.user
        request.session = {}
        self.assertEqual(ProjectUsageMiddleware(synthetic_view)(request).status_code, 200)
        Crop.objects.create(project=self.project, name='Background crop')
        self.assertFalse(ProjectActionDay.objects.exists())
        self.assertFalse(CountedActionOperation.objects.exists())

    def test_user_action_trend_reconciles_categories_and_marks_unknown_history(self) -> None:
        today = self.now.astimezone(UTC).date()
        scratch = Project.objects.create(name='Scratch actions', slug='activity-scratch-actions')
        ProjectActionDay.objects.bulk_create([
            ProjectActionDay(project=self.project, day=today, category='crop', count=3),
            ProjectActionDay(project=self.project, day=today, category='planting', count=2),
            ProjectActionDay(project=scratch, day=today, category='crop', count=50),
            ProjectActionDay(
                project=self.project, day=today - timedelta(days=10), category='task', count=7,
            ),
        ])
        coverage = self.now - timedelta(days=2)
        with patch('farm.services.activity_trends.migration_applied_at', return_value=coverage):
            trends = build_activity_trends(
                self.now, days=30, series='user_actions', include_hidden=False,
                excluded_project_ids={scratch.pk},
            )
        self.assertEqual(trends.user_actions, 5)
        self.assertEqual(sum(row.actions for row in trends.action_categories), 5)
        self.assertTrue(trends.action_partial_coverage)
        self.assertIsNone(trends.trend[0].count)
        self.assertEqual(trends.trend[-1].count, 5)


    def test_session_writes_count_with_unrelated_authorization_headers(self) -> None:
        for index, header in enumerate(('Basic irrelevant', 'Bearer unrelated')):
            with self.subTest(header=header):
                response = self.client.post(
                    self.endpoint, {'name': f'Session crop {index}'},
                    content_type='application/json', HTTP_AUTHORIZATION=header, **self.headers,
                )
                self.assertEqual(response.status_code, 201, response.content)

        self.assertEqual(ProjectChangeDay.objects.get(project=self.project).created, 2)
        self.assertEqual(ProjectActiveUserDay.objects.get(project=self.project).user, self.user)

    def test_bulk_import_receipt_and_undo_count_the_changed_objects_once(self) -> None:
        request_id = str(uuid4())
        public = [
            PublicCrop.objects.create(name=f'Usage library {i}', status='published')
            for i in range(3)
        ]
        payload = {
            'expected_project_id': self.project.pk,
            'request_id': request_id,
            'groups': [{
                'parent_id': entry.pk,
                'decisions': [{'public_crop_id': entry.pk, 'base_version': entry.version}],
            } for entry in public],
        }
        for _ in range(2):
            response = self.client.post(
                '/openfarmplanner/api/public-crops/import-batch/',
                payload, content_type='application/json', **self.headers,
            )
            self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(ProjectChangeDay.objects.get(project=self.project).created, 3)
        batch = BatchOperation.objects.get(request_id=request_id)
        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{batch.pk}/revert/', **self.headers,
        )
        self.assertEqual(undo.status_code, 200, undo.content)
        row = ProjectChangeDay.objects.get(project=self.project, category='crop')
        self.assertEqual((row.created, row.updated, row.deleted, row.restored), (3, 0, 3, 0))

    def test_update_only_batch_revert_counts_only_changed_objects(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Edited crop', notes='Original notes')
        batch = BatchOperation.objects.create(
            project=self.project, operation_type=BatchOperation.TYPE_REVERTED,
        )
        with revision_batch(batch):
            crop.notes = 'Edited notes'
            crop.save()

        url = f'/openfarmplanner/api/history/batch/{batch.pk}/revert/'
        for _ in range(2):
            response = self.client.post(url, **self.headers)
            self.assertEqual(response.status_code, 200, response.content)

        crop.refresh_from_db()
        self.assertEqual(crop.notes, 'Original notes')
        changes = ProjectChangeDay.objects.get(project=self.project, category='crop')
        self.assertEqual((changes.created, changes.updated, changes.deleted, changes.restored),
                         (0, 1, 0, 0))
        self.assertEqual(ProjectActiveUserDay.objects.get(project=self.project).user, self.user)

    def test_deleting_a_harvest_counts_each_cascaded_allocation_once(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Harvested crop')
        day = self.now.date()
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=crop, date=day, quantity=5, unit='kg',
        )
        for offset in (1, 2):
            plan = PlantingPlan.objects.create(
                project=self.project, crop=crop, planting_date=day - timedelta(days=offset),
            )
            HarvestAllocation.objects.create(
                project=self.project, planting_plan=plan, harvest=harvest, quantity=2,
            )

        url = f'/openfarmplanner/api/harvests/{harvest.pk}/'
        self.assertEqual(self.client.delete(url, **self.headers).status_code, 204)
        self.assertEqual(self.client.delete(url, **self.headers).status_code, 404)
        self.assertFalse(HarvestAllocation.objects.filter(harvest=harvest).exists())
        changes = ProjectChangeDay.objects.get(project=self.project, category='harvest')
        self.assertEqual(changes.deleted, 3)

    def test_deleting_structure_counts_dependent_rows_by_workflow(self) -> None:
        for endpoint, growing_area_count in (('locations', 5), ('fields', 4), ('beds', 2)):
            with self.subTest(endpoint=endpoint), transaction.atomic():
                if endpoint == 'locations':
                    Location.objects.create(project=self.project, name='Another location')
                location = Location.objects.create(project=self.project, name='Test location')
                field = Field.objects.create(project=self.project, location=location, name='Field')
                bed = Bed.objects.create(project=self.project, field=field, name='Bed')
                FieldLayout.objects.create(project=self.project, location=location, field=field)
                BedLayout.objects.create(project=self.project, location=location, bed=bed)
                crop = Crop.objects.create(project=self.project, name='Planted crop')
                plan = PlantingPlan.objects.create(project=self.project, bed=bed, crop=crop)
                harvest = HarvestRecord.objects.create(
                    project=self.project, crop=crop, date=self.now.date(), quantity=2, unit='kg',
                )
                allocation = HarvestAllocation.objects.create(
                    project=self.project, planting_plan=plan, harvest=harvest, quantity=2,
                )
                target = {'locations': location, 'fields': field, 'beds': bed}[endpoint]
                url = f'/openfarmplanner/api/{endpoint}/{target.pk}/'
                # A used area is retired, never deleted with its plans and harvests (#1634).
                self.assertEqual(self.client.delete(url, **self.headers).status_code, 409)
                self.assertTrue(HarvestAllocation.objects.filter(pk=allocation.pk).exists())
                self.assertFalse(ProjectChangeDay.objects.filter(project=self.project).exists())
                allocation.delete()
                plan.delete()
                self.assertEqual(self.client.delete(url, **self.headers).status_code, 204)
                self.assertEqual(self.client.delete(url, **self.headers).status_code, 404)
                self.assertTrue(HarvestRecord.objects.filter(pk=harvest.pk).exists())
                counts = dict(ProjectChangeDay.objects.filter(project=self.project).values_list(
                    'category', 'deleted',
                ))
                self.assertEqual(counts, {'growing_area': growing_area_count})
                transaction.set_rollback(True)

    def test_rolled_back_savepoints_and_background_operations_leave_no_signals(self) -> None:
        def synthetic_view(request: HttpRequest) -> HttpResponse:
            with transaction.atomic():
                Crop.objects.create(project=self.project, name='Rolled-back crop')
                transaction.set_rollback(True)
            return HttpResponse()

        request = RequestFactory().post(self.endpoint)
        request.user = self.user
        request.session = {}
        self.assertEqual(ProjectUsageMiddleware(synthetic_view)(request).status_code, 200)
        Crop.objects.create(project=self.project, name='Background crop')
        self.assertFalse(ProjectActiveUserDay.objects.exists())
        self.assertFalse(ProjectChangeDay.objects.exists())

    def test_guest_account_never_contributes_platform_activity(self) -> None:
        guest_workspace = Project.objects.create(name='Guest workspace', slug='usage-guest')
        GuestDemoSession.objects.create(
            user=self.user, project=guest_workspace, expires_at=self.now + timedelta(hours=1),
        )

        def synthetic_view(request: HttpRequest) -> HttpResponse:
            Crop.objects.create(project=self.project, name='Guest test crop')
            return HttpResponse()

        request = RequestFactory().post(self.endpoint)
        request.user = self.user
        request.session = {}
        self.assertEqual(ProjectUsageMiddleware(synthetic_view)(request).status_code, 200)
        self.assertFalse(ProjectActiveUserDay.objects.exists())
        self.assertFalse(ProjectChangeDay.objects.exists())

    def test_distinct_users_across_projects_and_days_with_constant_dashboard_queries(self) -> None:
        today = self.now.astimezone(UTC).date()
        other = Project.objects.create(name='Second farm', slug='activity-second')
        scratch = Project.objects.create(name='Scratch', slug='activity-scratch')
        admin = get_user_model().objects.create_superuser('activity-admin')
        ProjectMembership.objects.create(user=admin, project=scratch, role='admin')
        ProjectActiveUserDay.objects.bulk_create([
            ProjectActiveUserDay(user=self.user, project=project, day=day)
            for project in (self.project, other, scratch)
            for day in (today, today - timedelta(days=1))
        ])
        ProjectChangeDay.objects.bulk_create([
            ProjectChangeDay(project=project, day=today, category='crop', created=count)
            for project, count in ((self.project, 2), (other, 1), (scratch, 25))
        ])
        coverage = self.now - timedelta(days=20)
        with patch('farm.services.activity_trends.migration_applied_at', return_value=coverage):
            totals = self._totals(days=30)
            self.assertEqual((totals.active_users, totals.active_projects, totals.object_changes),
                             (1, 2, 3))
            self.assertTrue(totals.partial_coverage)
            self.assertEqual(totals.trend[-1].count, 1)
            self.assertIsNone(totals.trend[0].count)
            crop = next(category for category in totals.categories if category.created)
            self.assertEqual((crop.projects, crop.created), (2, 3))
            # Constant: one more for the user-action categories (#1591).
            with self.assertNumQueries(7):
                build_activity_trends(
                    self.now, days=90, series='active_users', include_hidden=False,
                    excluded_project_ids={scratch.pk},
                )
            for extra in range(5):
                extra_user = get_user_model().objects.create_user(username=f'extra-{extra}')
                ProjectActiveUserDay.objects.create(
                    user=extra_user, project=self.project, day=today,
                )
            with self.assertNumQueries(7):
                monthly = build_activity_trends(
                    self.now, days=90, series='active_users', include_hidden=False,
                    excluded_project_ids={scratch.pk},
                )
            self.assertEqual(monthly.trend[-1].count, 6)

    def test_unknown_history_differs_from_zero_and_registration_buckets_use_utc(self) -> None:
        now = datetime(2026, 11, 23, 1, tzinfo=UTC)
        start = now.replace(hour=0) - timedelta(days=6)
        get_user_model().objects.filter(pk=self.user.pk).update(date_joined=start)
        get_user_model().objects.create_user(
            username='before-cutoff', date_joined=start - timedelta(microseconds=1),
        )
        with patch('farm.services.activity_trends.migration_applied_at', return_value=now):
            self.now = now
            trends = self._totals(series='active_projects')
            self.assertIsNone(trends.trend[0].count)
            self.assertEqual(trends.trend[-1].count, 0)
            registrations = self._totals(series='registrations')
            self.assertEqual(registrations.registrations, 1)
            self.assertEqual(registrations.trend[0].count, 1)
            self.assertEqual(registrations.trend[-1].count, 0)

    def test_dashboard_renders_trends_and_preserves_series_period_and_population(self) -> None:
        admin = get_user_model().objects.create_superuser('activity-view-admin')
        self.client.force_login(admin)

        response = self.client.get(reverse('admin:farm_project_engagement'), {
            'show_all': '1', 'period': '90', 'series': 'registrations', 'o': '-parcel_area',
        })

        self.assertContains(response, 'Plattformaktivität')
        self.assertContains(response, 'Objektänderungen nach Arbeitsbereich')
        self.assertContains(response, 'period=7&amp;series=registrations"')
        self.assertContains(response, 'o=-parcel_area&amp;period=90&amp;series=registrations')
        self.assertContains(response, 'Die Erfassung der Aktivität begann')

        default = self.client.get(reverse('admin:farm_project_engagement'))
        self.assertContains(default, '<figcaption>Nutzeraktionen</figcaption>', html=True)
        self.assertContains(default, 'Nutzeraktionen nach Arbeitsbereich')
        self.assertContains(default, 'Die Erfassung der Nutzeraktionen begann')

    def test_cleanup_expires_only_days_outside_the_retention_window(self) -> None:
        today = self.now.astimezone(UTC).date()
        oldest = today - timedelta(days=ACTIVITY_RETENTION_DAYS - 1)
        for day in (oldest, oldest - timedelta(days=1)):
            ProjectActiveUserDay.objects.create(user=self.user, project=self.project, day=day)
            ProjectChangeDay.objects.create(
                project=self.project, day=day, category='crop', created=1,
            )

        call_command('cleanup_history', stdout=StringIO())

        self.assertEqual(ProjectChangeDay.objects.get().day, oldest)
        self.assertEqual(ProjectActiveUserDay.objects.get().day, oldest)

    def test_finalizing_account_deletion_removes_active_keys_from_shared_projects(self) -> None:
        today = self.now.astimezone(UTC).date()
        remaining = get_user_model().objects.create_user(username='remaining-activity-member')
        ProjectMembership.objects.create(user=remaining, project=self.project, role='member')
        for user in (self.user, remaining):
            ProjectActiveUserDay.objects.create(project=self.project, user=user, day=today)
        ProjectChangeDay.objects.create(
            project=self.project, category='crop', day=today, created=2,
        )
        AccountDeletionRequest.objects.create(
            user=self.user,
            deletion_requested_at=self.now - timedelta(days=20),
            scheduled_deletion_at=self.now - timedelta(days=1),
        )

        call_command('purge_deleted_accounts', stdout=StringIO())

        self.assertEqual(ProjectActiveUserDay.objects.get(project=self.project).user, remaining)
        self.assertEqual(ProjectChangeDay.objects.get(project=self.project).created, 2)

    def test_deactivated_accounts_cannot_recreate_active_keys_from_stale_requests(self) -> None:
        get_user_model().objects.filter(pk=self.user.pk).update(is_active=False)

        def synthetic_view(request: HttpRequest) -> HttpResponse:
            Crop.objects.create(project=self.project, name='In-flight crop edit')
            return HttpResponse()

        request = RequestFactory().post(self.endpoint)
        request.user = self.user
        request.session = {}
        self.assertEqual(ProjectUsageMiddleware(synthetic_view)(request).status_code, 200)
        self.assertFalse(ProjectActiveUserDay.objects.exists())
        self.assertFalse(ProjectChangeDay.objects.exists())


class InterfaceLanguageUsageTests(TestCase):
    """Tests for the superuser-only interface-language breakdown (#3157)."""

    def setUp(self) -> None:
        self.now = datetime(2026, 12, 27, 12, 0, tzinfo=UTC)
        self.today = self.now.date()
        self.coverage_started_at = self.now - timedelta(days=120)
        user_model = get_user_model()
        self.superuser = user_model.objects.create_superuser(
            username='lang-admin',
            email='lang-admin@example.com',
            password='test-password',
        )
        UserProjectSettings.objects.create(user=self.superuser, ui_language='en')
        self.staff_user = user_model.objects.create_user(
            username='lang-staff',
            email='lang-staff@example.com',
            is_staff=True,
        )
        UserProjectSettings.objects.create(user=self.staff_user, ui_language='fr')
        self.project_a = Project.objects.create(name='Alpha Farm', slug='alpha-farm')
        self.project_b = Project.objects.create(name='Beta Farm', slug='beta-farm')
        self.hidden_project = Project.objects.create(
            name='Hidden Demo', slug='hidden-demo', demo_seeded_at=self.now - timedelta(days=2),
        )
        self.guest_project = Project.objects.create(name='Guest Farm', slug='guest-farm')
        self.guest_user = user_model.objects.create_user(
            username='guest-lang', email='guest-lang@example.com',
        )
        UserProjectSettings.objects.create(user=self.guest_user, ui_language='it')
        GuestDemoSession.objects.create(
            user=self.guest_user,
            project=self.guest_project,
            expires_at=self.now + timedelta(hours=8),
        )

    def _create_user(self, username: str, ui_language: str | None) -> object:
        user = get_user_model().objects.create_user(
            username=username, email=f'{username}@example.com',
        )
        if ui_language is not None:
            UserProjectSettings.objects.create(user=user, ui_language=ui_language)
        return user

    def test_counts_languages_auto_missing_settings_and_zero_user_languages(self) -> None:
        de_1 = self._create_user('de1', 'de')
        de_2 = self._create_user('de2', 'de')
        en_1 = self._create_user('en1', 'en')
        self._create_user('sv1', 'sv')
        auto_user = self._create_user('auto1', UI_LANGUAGE_AUTO)
        self._create_user('nosettings1', None)
        ProjectActiveUserDay.objects.bulk_create([
            ProjectActiveUserDay(user=de_1, project=self.project_a, day=self.today),
            ProjectActiveUserDay(user=de_1, project=self.project_b, day=self.today),
            ProjectActiveUserDay(
                user=de_1, project=self.project_b, day=self.today - timedelta(days=2),
            ),
            ProjectActiveUserDay(
                user=de_2, project=self.project_a, day=self.today - timedelta(days=15),
            ),
            ProjectActiveUserDay(
                user=en_1, project=self.project_a, day=self.today - timedelta(days=45),
            ),
            ProjectActiveUserDay(user=auto_user, project=self.project_a, day=self.today),
            ProjectActiveUserDay(user=de_2, project=self.hidden_project, day=self.today),
        ])

        with translation.override('de'):
            dashboard_default = build_engagement_dashboard(self.now, include_hidden=False)
            for days, expected_active in ((7, 2), (30, 3), (90, 4)):
                with patch(
                    'farm.services.activity_trends.migration_applied_at',
                    return_value=self.coverage_started_at,
                ):
                    trends = build_activity_trends(
                        self.now, days=days, series='active_users',
                        include_hidden=False,
                        excluded_project_ids=dashboard_default.excluded_project_ids,
                    )
                usage = build_interface_language_usage(
                    self.now, days=days, include_hidden=False,
                    excluded_project_ids=dashboard_default.excluded_project_ids,
                    coverage_started_at=trends.coverage_started_at,
                )
                self.assertEqual(len(usage.rows), len(SUPPORTED_LANGUAGE_CODES))
                self.assertEqual(usage.total.users.count, dashboard_default.total_users)
                self.assertEqual(usage.total.users.count, 6)
                self.assertEqual(usage.total.users.percent, 100.0)
                self.assertEqual(
                    sum(r.users.count for r in usage.rows) + usage.automatic.users.count,
                    usage.total.users.count,
                )
                self.assertEqual(usage.automatic.users.count, 2)
                self.assertEqual(usage.total.active_users, trends.active_users)
                self.assertEqual(usage.total.active_users, expected_active)
                by_code = {row.code: row for row in usage.rows}
                # Active in two projects and two days still counts once.
                self.assertEqual(by_code['de'].active_users, 1 if days == 7 else 2)
                self.assertEqual(by_code['en'].active_users, 1 if days == 90 else 0)
                self.assertEqual(by_code['fr'].users.count, 0)
                self.assertEqual(by_code['it'].users.count, 0)  # guest demo excluded
                self.assertEqual(usage.automatic.active_users, 1)
                self.assertEqual(
                    usage.summary,
                    'Deutsch 2 · Englisch 1 · Schwedisch 1 · Automatisch 2',
                )
                # Sorted by user count desc, then localized name asc.
                self.assertEqual([r.code for r in usage.rows[:3]], ['de', 'en', 'sv'])
                zero_labels = [r.label for r in usage.rows[3:]]
                self.assertEqual(zero_labels, sorted(zero_labels, key=str.casefold))

            # show_all=True includes staff and superuser, still excludes guest demo accounts.
            dashboard_all = build_engagement_dashboard(self.now, include_hidden=True)
            with patch(
                'farm.services.activity_trends.migration_applied_at',
                return_value=self.coverage_started_at,
            ):
                trends_all = build_activity_trends(
                    self.now, days=7, series='active_users',
                    include_hidden=True,
                    excluded_project_ids=dashboard_all.excluded_project_ids,
                )
            usage_all = build_interface_language_usage(
                self.now, days=7, include_hidden=True,
                excluded_project_ids=dashboard_all.excluded_project_ids,
                coverage_started_at=trends_all.coverage_started_at,
            )
            self.assertEqual(usage_all.total.users.count, dashboard_all.total_users)
            self.assertEqual(usage_all.total.users.count, 8)
            by_code_all = {row.code: row for row in usage_all.rows}
            self.assertEqual(by_code_all['en'].users.count, 2)
            self.assertEqual(by_code_all['fr'].users.count, 1)
            self.assertEqual(by_code_all['it'].users.count, 0)  # guest still excluded
            self.assertEqual(usage_all.total.active_users, trends_all.active_users)
            self.assertEqual(by_code_all['de'].active_users, 2)  # hidden demo activity included

    def test_us_english_counts_as_english(self) -> None:
        def english_users() -> int:
            usage = build_interface_language_usage(
                timezone.now(), days=30, include_hidden=True,
                excluded_project_ids=set(), coverage_started_at=None,
            )
            return next(row for row in usage.rows if row.code == 'en').users.count

        before = english_users()
        self._create_user('us-english', 'en-US')

        self.assertEqual(english_users(), before + 1)

    def test_language_names_follow_active_admin_language(self) -> None:
        self._create_user('de1', 'de')
        with translation.override('en'):
            usage_en = build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(), coverage_started_at=None,
            )
        with translation.override('fr'):
            usage_fr = build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(), coverage_started_at=None,
            )
        self.assertEqual(usage_en.rows[0].label, 'German')
        self.assertEqual(usage_fr.rows[0].label, 'Allemand')

    def test_handles_zero_users_and_missing_activity_data(self) -> None:
        get_user_model().objects.all().delete()
        with translation.override('de'):
            usage = build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(), coverage_started_at=None,
            )
        self.assertEqual(usage.total.users.count, 0)
        self.assertEqual(usage.total.users.percent, 0.0)
        self.assertIsNone(usage.total.active_users)
        self.assertTrue(all(row.active_users is None for row in usage.rows))
        self.assertIsNone(usage.automatic.active_users)
        self.assertEqual(usage.summary, 'Automatisch 0')

    def test_rendered_section_order_privacy_and_missing_activity_state(self) -> None:
        self._create_user('private_de', 'de')
        self.client.force_login(self.superuser)
        with patch('farm.services.activity_trends.migration_applied_at', return_value=None):
            response = self.client.get(reverse('admin:farm_project_engagement'), {'period': '30'})
        self.assertEqual(response.status_code, 200)
        html = response.content.decode()
        overview_pos = html.index('id="section-overview"')
        languages_pos = html.index('id="section-languages"')
        trends_pos = html.index('id="activity-trends"')
        self.assertLess(overview_pos, languages_pos)
        self.assertLess(languages_pos, trends_pos)
        section = html[languages_pos:trends_pos]
        self.assertNotIn('<details class="usage-section" id="section-languages" open', html)
        self.assertIn(gettext('Sprachen'), section)
        self.assertIn('30', section)
        self.assertIn(gettext('Keine Daten'), section)
        self.assertIn(
            gettext(
                'Gezählt wird die in den Kontoeinstellungen gespeicherte Sprache, nicht das Land. '
                'Bei „Automatisch“ richtet sich die Anzeige nach dem Browser, '
                'die tatsächliche Sprache ist hier nicht bekannt.',
            ),
            section,
        )
        self.assertNotIn('private_de', section)
        self.assertNotIn('private_de@example.com', section)
        self.assertNotIn('<a ', section)

    def test_non_superuser_cannot_see_languages_section(self) -> None:
        self.client.force_login(self.staff_user)
        response = self.client.get(reverse('admin:farm_project_engagement'))
        self.assertEqual(response.status_code, 403)
        self.assertNotContains(response, 'id="section-languages"', status_code=403)

    def test_constant_query_count_independent_of_user_count(self) -> None:
        self._create_user('q1', 'de')
        ProjectActiveUserDay.objects.create(
            user=get_user_model().objects.get(username='q1'),
            project=self.project_a,
            day=self.today,
        )
        with self.assertNumQueries(2):
            build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(),
                coverage_started_at=self.coverage_started_at,
            )
        for index in range(10):
            code = SUPPORTED_LANGUAGE_CODES[index % len(SUPPORTED_LANGUAGE_CODES)]
            user = self._create_user(f'bulk-{index}', code if index % 3 else None)
            ProjectActiveUserDay.objects.create(user=user, project=self.project_a, day=self.today)
        with self.assertNumQueries(2):
            build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(),
                coverage_started_at=self.coverage_started_at,
            )
        with self.assertNumQueries(1):
            build_interface_language_usage(
                self.now, days=7, include_hidden=False,
                excluded_project_ids=set(),
                coverage_started_at=None,
            )


class SsoAdoptionTests(TestCase):
    """Tests for the linked-login figures in the usage overview (#1563)."""

    def setUp(self) -> None:
        self.superuser = get_user_model().objects.create_superuser(
            username='sso-admin', email='sso-admin@example.com', password='test-password',
        )

    def _create_user(self, username: str, *providers: str, **fields: object) -> object:
        user = get_user_model().objects.create_user(
            username=username, email=f'{username}@example.com', **fields,
        )
        for index, provider in enumerate(providers):
            SocialAccount.objects.create(
                user=user, provider=provider, uid=f'uid-{username}-{index}',
            )
        return user

    def _figures(self, *, include_hidden: bool = False) -> tuple[int, int, int, dict[str, int]]:
        """Return (total, linked, unlinked, per-provider) figures."""
        dashboard = build_engagement_dashboard(include_hidden=include_hidden)
        return (
            dashboard.total_users,
            dashboard.sso.linked.count,
            dashboard.sso.unlinked,
            {row.label: row.users for row in dashboard.sso.providers},
        )

    def test_users_count_once_overall_and_once_per_provider(self) -> None:
        self._create_user('both', 'google', 'microsoft')
        self._create_user('twice', 'google', 'google')
        self._create_user('password-and-sso', 'microsoft', password='test-password')
        self._create_user('unlinked')

        self.assertEqual(self._figures(), (4, 3, 1, {'Google': 2, 'Microsoft': 2}))
        self.assertEqual(build_engagement_dashboard().sso.linked.percent, 75.0)

    def test_empty_population_lists_supported_providers_at_zero(self) -> None:
        self.assertEqual(self._figures(), (0, 0, 0, {'Google': 0, 'Microsoft': 0}))
        self.assertEqual(build_engagement_dashboard().sso.linked.percent, 0.0)

    def test_additional_provider_is_listed_after_the_supported_ones(self) -> None:
        self._create_user('other', 'example-idp')
        self._create_user('mixed', 'example-idp', 'google')

        total, linked, unlinked, providers = self._figures()

        self.assertEqual((total, linked, unlinked), (2, 2, 0))
        self.assertEqual(
            list(providers.items()), [('Google', 1), ('Microsoft', 0), ('example-idp', 2)],
        )

    def test_follows_the_user_population_filter(self) -> None:
        self._create_user('regular', 'google')
        self._create_user('staff', 'microsoft', is_staff=True)
        guest = self._create_user('guest', 'google')
        GuestDemoSession.objects.create(
            user=guest,
            project=Project.objects.create(name='Guest', slug='guest'),
            expires_at=timezone.now() + timedelta(hours=8),
        )
        SocialAccount.objects.create(user=self.superuser, provider='google', uid='uid-admin')

        self.assertEqual(self._figures(), (1, 1, 0, {'Google': 1, 'Microsoft': 0}))
        self.assertEqual(
            self._figures(include_hidden=True), (3, 3, 0, {'Google': 2, 'Microsoft': 1}),
        )

    def test_link_changes_show_up_without_query_growth(self) -> None:
        user = self._create_user('changing')
        with CaptureQueriesContext(connection) as original_queries:
            self.assertEqual(self._figures()[1:3], (0, 1))

        account = SocialAccount.objects.create(user=user, provider='google', uid='uid-changing')
        for index in range(5):
            self._create_user(f'bulk-{index}', 'google', 'microsoft')
        with self.assertNumQueries(len(original_queries)):
            self.assertEqual(self._figures()[1:3], (6, 0))

        account.delete()
        self.assertEqual(self._figures()[1:3], (5, 1))

    def test_overview_renders_the_rows_below_registered_users_without_identities(self) -> None:
        self._create_user('private-person', 'google')
        self.client.force_login(self.superuser)

        with translation.override('de'):
            body = self.client.get(reverse('admin:farm_project_engagement')).content.decode()

        overview = body.split('id="section-overview"', 1)[1].split('</details>', 1)[0]
        labels = [
            'Registrierte Nutzer',
            'Nutzer mit SSO-Verknüpfung',
            '>Google</th>',
            '>Microsoft</th>',
            'Nutzer ohne SSO-Verknüpfung',
            'Nutzer mit Login (letzte 30 Tage)',
        ]
        positions = [overview.index(label) for label in labels]
        self.assertEqual(positions, sorted(positions))
        self.assertIn('nicht tatsächliche Anmeldungen', overview)
        self.assertNotIn('private-person', overview)
        self.assertNotIn('uid-private-person', overview)

    def test_staff_users_cannot_see_the_figures(self) -> None:
        self.client.force_login(self._create_user('plain-staff', is_staff=True))

        response = self.client.get(reverse('admin:farm_project_engagement'))

        self.assertNotContains(response, 'SSO', status_code=403)
