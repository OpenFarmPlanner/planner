"""Query-count regression tests for the farm list endpoints.

Every assertion here pins the number of SQL statements a list response costs.
The point is not the exact number but that it is *constant*: the fixtures below
create three rows per collection, each with its own related records, so any
relation a serializer resolves per row (a missing `select_related`,
`prefetch_related`, or an accidental extra lookup inside a
`SerializerMethodField`) shows up as a failing count instead of as a slow
production endpoint.

When a count changes, first work out whether the change is per-row. Adding one
constant query (a new prefetch) is normally fine; a count that grows with
`ROW_COUNT` is an N+1 and needs a queryset fix, not a bigger number here.
"""

from collections.abc import Callable
from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.test import APIClient

from accounts.models import AccountTrustProfile, PublicProfile, UserProjectSettings
from community.models import CommunityReply, CommunityTopic, CommunityVote
from crops.models import (
    CropSpecies,
    CropSpeciesTranslation,
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorRequest,
    PublicLibraryModeratorRoleEvent,
)
from crops.permissions import grant_public_library_moderator_access
from crops.plant_health_models import (
    PlantHealthEntry,
    PlantHealthHost,
    PlantHealthRevision,
    PlantHealthTranslation,
)
from farm.models import (
    Bed,
    BedLayout,
    Crop,
    CropCompanion,
    CropGrowingMethod,
    CropLoss,
    CropSupplierData,
    CropTimingWindow,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    ParcelRotationGroup,
    PlantingPlan,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropChangeProposalMessage,
    PublicCropModerationSuggestion,
    PublicCropReport,
    PublicCropRevision,
    PublicCropTradeName,
    Season,
    SeedPackage,
    Supplier,
    Task,
)
from farm.services.public_crop_proposals import edit_proposal_base
from farm.services.timing_windows import TIMING_WINDOW_ENVIRONMENTS
from farm.tests.api_base import ProjectApiTestCase

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

User = get_user_model()

# Three is enough for an N+1 to change the total, and small enough that a
# failure message stays readable.
ROW_COUNT = 3
PLANT_FAMILY_KEYS = ('Brassicaceae', 'Solanaceae', 'Apiaceae')

# DRF's configured page size. The crop species catalogue is seeded by a data
# migration, so that one list serves a full page instead of the fixture rows.
PAGE_SIZE = 100

# These fixtures share the same page-wide lookups. If only some counts change,
# investigate the difference before updating the shared expectation.
PLANTING_PLAN_LIST_QUERIES = 19

# What comparing an import preview's neighbours costs on top of the same rows
# without neighbours: the Kultur index, the project's relations, the flagged
# species-group index, and resolving the three distinct neighbour names.
COMPANION_PREVIEW_QUERIES = 10


class ListEndpointQueryCountTest(ProjectApiTestCase):
    """Each list endpoint must cost the same number of queries for every row."""

    def test_project_export_loads_all_domains_with_constant_queries(self):
        url = '/openfarmplanner/api/project-tabular-export/'
        # SQLite probes JSON support once under a savepoint. Keep those three
        # connection-initialization statements outside the per-request budget.
        self.assertTrue(connection.features.has_json_object_function)
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(first.status_code, 200)
        Location.objects.bulk_create([
            Location(project=self.project, name=f'Export location {i}') for i in range(250)
        ])
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        before = len(first.data['domains']['location']['rows'])
        self.assertEqual(len(response.data['domains']['location']['rows']), before + 250)

    def test_location_bed_layouts_load_with_constant_queries(self):
        def create_layout(index):
            parcel = Field.objects.create(
                project=self.project, location=self.location, name=f'Layout parcel {index}',
            )
            bed = Bed.objects.create(project=self.project, field=parcel, name=f'Layout bed {index}')
            BedLayout.objects.create(project=self.project, location=self.location, bed=bed)

        create_layout(0)
        url = f'/openfarmplanner/api/locations/{self.location.pk}/layouts/'
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(len(first.data['bed_layouts']), 1)
        for index in range(1, ROW_COUNT + 1):
            create_layout(index)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['bed_layouts']), ROW_COUNT + 1)

    def test_dated_growing_area_geometry_loads_with_constant_queries(self):
        def create_area(index):
            parcel = Field.objects.create(
                project=self.project, location=self.location, name=f'Geometry parcel {index}',
                length_m=10, width_m=5,
            )
            Bed.objects.create(
                project=self.project, field=parcel, name=f'Geometry bed {index}',
                length_m=10, width_m=1,
            )

        create_area(0)
        url = '/openfarmplanner/api/growing-area-geometry/?include_reference=true&date=2000-01-01'
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(first.status_code, 200)
        for index in range(1, ROW_COUNT + 1):
            create_area(index)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['count'], first.data['count'] + 2 * ROW_COUNT)

    def test_parcel_rotation_orders_load_with_constant_queries(self):
        def create_group(index):
            group = ParcelRotationGroup.objects.create(
                project=self.project, name=f'Rotation {index}',
            )
            for position in (1, 2):
                field = Field.objects.create(
                    project=self.project, location=self.location, name=f'Parcel {index}-{position}',
                )
                bed = Bed.objects.create(project=self.project, field=field, name='First bed')
                group.members.create(
                    project=self.project, field=field, position=position, bed_order=[bed.pk],
                )

        url = '/openfarmplanner/api/parcel-rotation-groups/'
        create_group(0)
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(len(first.data), 1)
        for index in range(1, ROW_COUNT + 1):
            create_group(index)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(len(response.data), ROW_COUNT + 1)
        self.assertTrue(all(len(group['parcels']) == 2 for group in response.data))

    def test_project_bed_defaults_are_loaded_without_per_membership_queries(self) -> None:
        UserProjectSettings.objects.create(
            user=self.user, default_project=self.project, last_project=self.project,
        )
        urls = ('/openfarmplanner/api/projects/', '/openfarmplanner/api/auth/me/')
        counts = {}
        for url in urls:
            self.client.force_authenticate(user=User.objects.get(pk=self.user.pk))
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            counts[url] = len(queries)

        for index in range(ROW_COUNT):
            project = Project.objects.create(
                name=f'Bed defaults {index}', slug=f'bed-defaults-{index}', default_bed_width_m=1.2,
            )
            ProjectMembership.objects.create(user=self.user, project=project)

        self.client.force_authenticate(user=User.objects.get(pk=self.user.pk))
        with self.assertNumQueries(counts[urls[0]]):
            projects = self.client.get(urls[0])
        self.assertEqual(projects.data['count'], 1 + ROW_COUNT)
        self.client.force_authenticate(user=User.objects.get(pk=self.user.pk))
        with self.assertNumQueries(counts[urls[1]]):
            me = self.client.get(urls[1])
        self.assertEqual(len(me.data['memberships']), 1 + ROW_COUNT)
        configured = [
            row for row in me.data['memberships'] if row['project_default_bed_width_m'] == 1.2
        ]
        self.assertEqual(len(configured), ROW_COUNT)

    def test_crop_deletion_preview_returns_all_records_with_constant_queries(self):
        species = [
            CropSpecies.objects.create(
                name=f'Deletion preview species {index}', status=CropSpecies.STATUS_PUBLISHED,
            )
            for index in range(10)
        ]
        for entry in species:
            CropSpeciesTranslation.objects.create(
                species=entry, language_code='en', common_name=f'{entry.name} localized',
            )
        parents = [
            Crop.objects.create(project=self.project, name=entry.name, crop_species=entry)
            for entry in species
        ]
        varieties = [
            Crop.objects.create(
                project=self.project, name=parent.name,
                crop_species=parent.crop_species, variety='Example',
            )
            for parent in parents
        ]
        url = '/openfarmplanner/api/crops/bulk-delete/preview/'
        payload = {
            'scope': 'selected', 'delete_varieties': False,
            'expected_project_id': self.project.pk, 'crop_ids': [parents[0].pk],
        }
        with CaptureQueriesContext(connection) as queries:
            small = self.client.post(url, payload, format='json')
        self.assertEqual(small.status_code, 200, small.json())
        payload['crop_ids'] = [parent.pk for parent in parents]
        with self.assertNumQueries(len(queries)):
            response = self.client.post(url, payload, format='json')
        self.assertEqual(response.status_code, 200, response.json())
        preview = response.json()
        self.assertEqual(len(preview['samples']), 8)
        self.assertEqual([row['id'] for row in preview['affected_records']], payload['crop_ids'])
        required = preview['required_varieties']
        self.assertEqual([row['id'] for row in required], [row.pk for row in varieties])
        self.assertEqual([row['parent_id'] for row in required], payload['crop_ids'])

    def test_bulk_library_update_preview_keeps_constant_query_counts(self):
        from farm.services.public_crops import (
            ensure_public_crop_revision,
            update_public_crop_directly,
        )

        linked_crops = []
        for index in range(6):
            species = CropSpecies.objects.create(
                name=f'Bulk library query species {index}', status=CropSpecies.STATUS_PUBLISHED,
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='en', common_name=f'Bulk species {index}',
            )
            public_crop = PublicCrop.objects.create(
                crop_species=species,
                name=species.name,
                status=PublicCrop.STATUS_PUBLISHED,
                version=1,
                growth_duration_days=50 + index,
                harvest_duration_days=20,
                created_by=self.user,
                original_language_code='en',
            )
            ensure_public_crop_revision(public_crop)
            crop = Crop.objects.create(
                project=self.project,
                crop_species=species,
                name=species.name,
                source_public_crop=public_crop,
                derived_from_public_crop=public_crop,
                source_public_version=1,
                growth_duration_days=50 + index,
                harvest_duration_days=20,
            )
            update_public_crop_directly(
                public_crop=public_crop,
                user=self.user,
                data={'growth_duration_days': 65 + index},
            )
            linked_crops.append(crop)

        url = '/openfarmplanner/api/crops/bulk-library-update/preview/'
        payload = {'expected_project_id': self.project.pk, 'crop_ids': [linked_crops[0].pk]}
        with CaptureQueriesContext(connection) as queries:
            small = self.client.post(url, payload, format='json')
        self.assertEqual(small.status_code, 200, small.json())
        payload['crop_ids'] = [crop.pk for crop in linked_crops]
        with self.assertNumQueries(len(queries)):
            response = self.client.post(url, payload, format='json')
        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(response.json()['summary']['eligible_count'], len(linked_crops))

    def test_yield_comparison_filters_and_results_keep_constant_query_counts(self):
        season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        url = '/openfarmplanner/api/yield-calendar/comparison/'
        scopes = ({'filters': 'true'}, {'season_window': '3', 'location_id': self.location.pk})
        counts = []
        for size in (3, 7):
            for index in range(size):
                species = CropSpecies.objects.create(name=f'Synthetic yield species {size}-{index}')
                crop = Crop.objects.create(
                    name=species.name, project=self.project, crop_species=species,
                )
                plan = PlantingPlan.objects.create(
                    project=self.project, crop=crop, bed=self.bed, season=season,
                    planting_date=date(2026, 4, 1),
                )
                record = HarvestRecord.objects.create(
                    project=self.project, crop=crop, date=date(2026, 7, 1), quantity=2, unit='kg',
                )
                HarvestAllocation.objects.create(
                    project=self.project, harvest=record, planting_plan=plan, quantity=2,
                )
            for position, scope in enumerate(scopes):
                if size == 3:
                    with CaptureQueriesContext(connection) as queries:
                        response = self.client.get(url, scope)
                    counts.append(len(queries))
                else:
                    with self.assertNumQueries(counts[position]):
                        response = self.client.get(url, scope)
                self.assertEqual(response.status_code, 200, response.data)

    def test_project_history_groups_do_not_add_per_row_queries(self):
        from farm.models import BatchOperation

        url = "/openfarmplanner/api/history/project/"
        self.client.get(url)
        for size in (3, 12):
            for _ in range(size):
                batch = BatchOperation.objects.create(
                    project=self.project,
                    operation_type=BatchOperation.TYPE_CROP_IMPORT,
                    context={"created_count": 1, "_import_changes": {"private": "not exposed"}},
                )
                EntityRevision.objects.create(
                    project=self.project,
                    entity_type="crop",
                    object_id=self.crop.pk,
                    action="created",
                    snapshot={},
                    batch_operation=batch,
                )
            with self.assertNumQueries(5):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn("_import_changes", response.content.decode())

    def test_crop_history_actor_kinds_do_not_add_per_row_queries(self):
        from farm.models import BatchOperation

        urls = (
            f"/openfarmplanner/api/crops/{self.crop.pk}/history/",
            "/openfarmplanner/api/history/global/",
        )
        counts: list[int] = []
        for size in (3, 12):
            for index in range(size):
                # Automatic applications and their undo groups both carry crop revisions (#2903).
                batch = BatchOperation.objects.create(
                    project=self.project,
                    operation_type=(
                        BatchOperation.TYPE_CROP_IMPORT if index % 2
                        else BatchOperation.TYPE_REVERTED
                    ),
                    context={"source": "library_species_review", "automatic": True},
                )
                EntityRevision.objects.create(
                    project=self.project,
                    entity_type="crop",
                    object_id=self.crop.pk,
                    action="updated",
                    snapshot={},
                    batch_operation=batch,
                )
            for position, url in enumerate(urls):
                if size == 3:
                    with CaptureQueriesContext(connection) as queries:
                        response = self.client.get(url)
                    counts.append(len(queries))
                else:
                    with self.assertNumQueries(counts[position]):
                        response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertIn("crop_library", response.content.decode())

    def test_project_restore_reference_reads_do_not_grow_for_unchanged_rows(self):
        from farm.history.project_restore import capture_project_state, record_project_checkpoint

        initial_count = None
        for size in (0, 5):
            for index in range(size):
                Crop.objects.create(project=self.project, name=f"Unchanged restore crop {index}")
            record_project_checkpoint(self.project, capture_project_state(self.project))
            target = EntityRevision.objects.filter(project=self.project).latest("id")
            self.crop.notes = f"Changed after checkpoint {size}"
            self.crop.save()
            if initial_count is None:
                with CaptureQueriesContext(connection) as queries:
                    response = self.client.post(
                        "/openfarmplanner/api/history/project/restore/", {"history_id": target.pk}
                    )
                initial_count = len(queries)
            else:
                with self.assertNumQueries(initial_count):
                    response = self.client.post(
                        "/openfarmplanner/api/history/project/restore/", {"history_id": target.pk}
                    )
            self.assertEqual(response.status_code, 200, response.data)

    def test_project_restore_crop_revisions_do_not_add_per_crop_queries(self):
        """A project restore records each changed crop in its own history in bulk (#2911),
        and the crop history lists read those revisions without per-row queries."""
        from farm.history.project_restore import (
            capture_project_state,
            record_project_checkpoint,
            record_restored_crops,
        )

        urls = (
            f"/openfarmplanner/api/crops/{self.crop.pk}/history/",
            "/openfarmplanner/api/history/global/",
        )
        write_counts: list[int] = []
        list_counts: list[int] = []
        for size in (3, 12):
            crops = [
                Crop.objects.create(project=self.project, name=f"Restored crop {size}-{index}")
                for index in range(size)
            ]
            changed = [self.crop.pk, *(crop.pk for crop in crops)]
            before = capture_project_state(self.project)
            Crop.objects.filter(pk__in=changed).update(notes=f"Overwritten {size}")
            after = capture_project_state(self.project)
            with CaptureQueriesContext(connection) as queries:
                record_restored_crops(self.project, before, after, user_name="testuser")
            write_counts.append(len(queries))
            self.assertEqual(
                EntityRevision.objects.filter(
                    entity_type="crop", object_id__in=changed,
                    snapshot__notes=f"Overwritten {size}",
                ).count(),
                len(changed),
            )

            record_project_checkpoint(self.project, capture_project_state(self.project))
            target = EntityRevision.objects.filter(project=self.project).latest("id")
            Crop.objects.filter(pk__in=changed).update(notes="Later")
            record_project_checkpoint(self.project, capture_project_state(self.project))
            response = self.client.post(
                "/openfarmplanner/api/history/project/restore/", {"history_id": target.pk}
            )
            self.assertEqual(response.status_code, 200, response.data)
            for position, url in enumerate(urls):
                if size == 3:
                    with CaptureQueriesContext(connection) as queries:
                        response = self.client.get(url)
                    list_counts.append(len(queries))
                else:
                    with self.assertNumQueries(list_counts[position]):
                        response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
        self.assertEqual(write_counts[0], write_counts[1])

    def test_plant_health_history_actor_queries_do_not_grow_with_rows(self):
        self.user.is_staff = True
        self.user.save(update_fields=["is_staff"])
        entry = PlantHealthEntry.objects.create(name="Synthetic history identity")
        history_url = f"/openfarmplanner/api/plant-health/entries/{entry.pk}/history/"
        PlantHealthRevision.objects.create(
            entry=entry,
            actor=self.user,
            action="create",
            snapshot={},
        )
        self.client.get(history_url)
        with CaptureQueriesContext(connection) as initial:
            self.client.get(history_url)
        for index in range(2):
            actor = User.objects.create_user(username=f"synthetic-history-curator-{index}")
            PlantHealthRevision.objects.bulk_create(
                [
                    PlantHealthRevision(entry=entry, actor=actor, action="update", snapshot={})
                    for _ in range(ROW_COUNT)
                ]
            )
        with self.assertNumQueries(len(initial)):
            response = self.client.get(history_url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), 1 + 2 * ROW_COUNT)
        self.assertEqual({row['actor_anonymous_number'] for row in response.data}, {1, 2, 3})

    def test_plant_health_lists_have_constant_query_counts(self):
        entries_url = '/openfarmplanner/api/plant-health/entries/'
        hosts_url = '/openfarmplanner/api/plant-health/hosts/'
        species = CropSpecies.objects.create(name='Synthetic host', status='published')

        def add_identity(index):
            entry = PlantHealthEntry.objects.create(
                name=f'Synthetic pest {index}', kind='pest', status='published',
                scientific_name=f'Syntheticus pest {index}',
            )
            PlantHealthTranslation.objects.create(
                entry=entry, language_code='de', preferred_name=f'Synthetischer Schädling {index}',
            )
            PlantHealthHost.objects.create(
                entry=entry, species=species, is_confirmed=True,
                sources=[{'url': 'https://example.org/synthetic-host-study'}],
            )

        add_identity(0)
        self.client.get(entries_url)
        self.client.get(hosts_url)
        spelled_out_url = f'{entries_url}?q=schaedling'
        with CaptureQueriesContext(connection) as initial_search:
            self.assertEqual(self.client.get(spelled_out_url).data['count'], 1)
        with CaptureQueriesContext(connection) as initial_entries:
            initial_entry_response = self.client.get(entries_url)
        with CaptureQueriesContext(connection) as initial_hosts:
            initial_host_response = self.client.get(hosts_url)
        for index in range(1, ROW_COUNT + 1):
            add_identity(index)
        with self.assertNumQueries(len(initial_entries)):
            response = self.client.get(entries_url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['count'], initial_entry_response.data['count'] + ROW_COUNT)
        for url in (spelled_out_url, f'{spelled_out_url}+schaed+aedling'):
            with self.subTest(url=url), self.assertNumQueries(len(initial_search)):
                response = self.client.get(url)
            self.assertEqual(response.data['count'], ROW_COUNT + 1)
        with self.assertNumQueries(len(initial_hosts)):
            response = self.client.get(hosts_url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['count'], initial_host_response.data['count'] + ROW_COUNT)
        self.assertTrue(all(
            host['species_status'] == 'published' for host in response.data['results']
        ))

    def setUp(self):
        super().setUp()
        # ProjectApiTestCase already provides one location/field/bed/crop/
        # supplier; top the project up to ROW_COUNT of each and give every row
        # the related records its serializer touches.
        self.locations = [self.location]
        self.fields = [self.field]
        self.beds = [self.bed]
        self.crops = [self.crop]
        self.suppliers = [self.supplier]
        self.public_crops = []
        self.seasons = []

        for index in range(ROW_COUNT):
            if index > 0:
                self.locations.append(Location.objects.create(
                    name=f'Location {index}', project=self.project,
                ))
                self.fields.append(Field.objects.create(
                    name=f'Field {index}', location=self.locations[index], project=self.project,
                ))
                self.beds.append(Bed.objects.create(
                    name=f'Bed {index}', field=self.fields[index],
                    area_sqm=20, project=self.project,
                ))
                self.suppliers.append(Supplier.objects.create(
                    name=f'Supplier {index}', homepage_url='https://supplier.example',
                    project=self.project,
                ))

            # One species stays unreviewed so both list serializers resolve
            # `crop_species_status` / `public_crop_species_pending` against a
            # `proposed` row too, not only against published ones.
            species = CropSpecies.objects.create(
                name=f'Query count species {index}',
                scientific_name=f'Queryus species{index} L.',
                specific_property_profile='solanum_tuberosum',
                status=CropSpecies.STATUS_PROPOSED if index == 0 else CropSpecies.STATUS_PUBLISHED,
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='de', common_name=f'Art {index}',
                synonyms=[f'Synonym {index}'], regional_names={'austria': f'Regional {index}'},
            )
            CropSpeciesTranslation.objects.create(
                species=species, language_code='en', common_name=f'Species {index}',
            )

            crop = self.crops[index] if index == 0 else Crop.objects.create(
                name=f'Crop {index}', variety='Sorte', project=self.project,
                growth_duration_days=30, harvest_duration_days=5,
            )
            if index > 0:
                self.crops.append(crop)
            crop.crop_species = species
            crop.specific_properties = {'cooking_type': 'waxy', 'maturity_group': 'early'}
            crop.supplier = self.suppliers[index]
            # A different plant family per row: `crop_family_display_name`
            # and `effective_rotation_break_years` must not look one up per row.
            crop.crop_family_id = PLANT_FAMILY_KEYS[index]
            crop.save(update_fields=['crop_species', 'supplier', 'crop_family', 'specific_properties'])

            CropSupplierData.objects.create(
                crop=crop, supplier=self.suppliers[index], project=self.project,
            )
            SeedPackage.objects.create(
                crop=crop, size_value=10, size_unit='g', project=self.project,
            )
            # A general timing window per row plus one limited to a growing
            # environment, and parcels in different environments: the crop
            # list loads the windows for the whole page, never per crop, and
            # the windows a plan's parcel selects are resolved in memory.
            CropTimingWindow.objects.create(
                crop=crop, kind='direct_sowing', unit='decade',
                start_month=3, start_decade=1, end_month=5, end_decade=3,
            )
            environments = TIMING_WINDOW_ENVIRONMENTS
            CropTimingWindow.objects.create(
                crop=crop, kind='direct_sowing', unit='decade',
                start_month=2, start_decade=1, end_month=2, end_decade=3,
                environment=environments[index % len(environments)],
            )
            Field.objects.filter(pk=self.fields[index].pk).update(
                cultivation_environment=environments[(index + 1) % len(environments)],
            )
            season = Season.objects.create(
                project=self.project, start_date=date(2020 + index, 1, 1), end_date=date(2020 + index, 12, 31),
            )
            self.seasons.append(season)
            plan = PlantingPlan.objects.create(
                crop=crop, bed=self.beds[index], planting_date=date(2026, 4, 1),
                area_usage_sqm=5, project=self.project, season=season,
                created_by=self.user, updated_by=self.user,
            )
            Task.objects.create(
                title=f'Task {index}', planting_plan=plan, project=self.project,
                season=season, crop=crop, assigned_to=self.user, field=self.fields[index],
            )

            health_entry = PlantHealthEntry.objects.create(
                name=f'Synthetic linked identity {index}', kind='group', status='published',
            )
            public_crop = PublicCrop.objects.create(
                name=f'Public crop {index}', variety='Sorte',
                status=PublicCrop.STATUS_PUBLISHED, crop_species=species, created_by=self.user,
                original_language_code='en', crop_family_id=PLANT_FAMILY_KEYS[index],
                specific_properties={'cooking_type': 'waxy', 'maturity_group': 'early'},
                plant_health={'entries': [{
                    'name': health_entry.name, 'catalogue_identity': str(health_entry.identity_key),
                }]},
            )
            self.public_crops.append(public_crop)
            # Two trade names per entry, so `variety_display`/`trade_names`
            # would cost a query per row without the list's prefetch.
            for language_code in ('fr', 'es'):
                PublicCropTradeName.objects.create(
                    public_crop=public_crop, language_code=language_code,
                    name=f'Sorte {language_code} {index}',
                )
            # An imported copy so the serializer's `project_import_status` has
            # something to resolve for every public row. `notes` is set and the
            # copy is left pristine so `description_language_code` reaches into
            # `source_public_crop.original_language_code` -- the relation read
            # this list's query count must keep guarding against an N+1.
            Crop.objects.create(
                name=f'Imported crop {index}', variety='Sorte', project=self.project,
                source_public_crop=public_crop, notes=f'Imported description {index}',
            )

    def assert_list_query_count(
        self, url: str, expected_queries: int, expected_rows: int = ROW_COUNT,
    ) -> None:
        """GET `url` and pin both its query count and how many rows it served.

        The row assertion matters: a count assertion on an accidentally empty
        list would pass while measuring nothing.
        """
        with self.assertNumQueries(expected_queries):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['results']), expected_rows)

    def test_locations_list_query_count(self):
        self.assert_list_query_count('/openfarmplanner/api/locations/', 9)

    def test_fields_list_query_count(self):
        """`location_name` comes from the serializer's dotted source."""
        self.assert_list_query_count('/openfarmplanner/api/fields/', 6)

    def test_beds_list_query_count(self):
        """`field_name` needs `field`, and the layout code needs `field__location`."""
        self.assert_list_query_count('/openfarmplanner/api/beds/', 6)

    def test_beds_list_width_history_costs_no_query_per_bed_or_version(self):
        for bed in Bed.objects.filter(project=self.project):
            GrowingAreaGeometryVersion.objects.create(
                project=self.project, bed=bed, parent_field=bed.field, width_m=1.2,
                effective_from=date.today() + timedelta(days=30),
                origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
            )

        with self.assertNumQueries(6):
            response = self.client.get('/openfarmplanner/api/beds/')

        histories = [row['geometry']['width_history'] for row in response.data['results']]
        self.assertEqual([len(history) for history in histories], [2] * ROW_COUNT)

    def test_structure_lists_resolve_inherited_site_conditions_without_extra_queries(self):
        """`effective_site_conditions` reads the parent chain already joined by the list."""
        Location.objects.filter(project=self.project).update(light_condition='sunny')
        Field.objects.filter(project=self.project).update(soil_moisture='moist')
        self.assert_list_query_count('/openfarmplanner/api/fields/', 6)
        with self.assertNumQueries(6):
            response = self.client.get('/openfarmplanner/api/beds/')
        effective = response.data['results'][0]['effective_site_conditions']
        self.assertEqual(effective['light_condition']['value'], 'sunny')
        self.assertEqual(effective['light_condition']['source'], 'location')
        self.assertEqual(effective['soil_moisture']['source'], 'field')
        self.assertIsNone(effective['irrigation']['value'])

    def test_suppliers_list_query_count(self):
        self.assert_list_query_count('/openfarmplanner/api/suppliers/', 5)

    def test_crops_list_query_count(self):
        """The heaviest project list: supplier rows, seed packages, species
        translations, the owned-public-crop lookup, that entry's species
        status, the same user's species-level public entry, the general
        Kultur a Sorte inherits from, and the linked public entry's
        translations (used when comparing notes in the crop's stored
        `notes_language_code`) are all per-row data that the viewset resolves
        for the whole page. So is `public_change_proposal_pending`: one lookup
        of the user's pending edit proposals per page. The plant family names
        and default breaks come from the family list, loaded once (two queries:
        families and their translations), and the project's growing methods in
        one more (their windows only when there are any)."""
        url = '/openfarmplanner/api/crops/'
        self.assert_list_query_count(url, 19, expected_rows=ROW_COUNT * 2)
        colors = {}
        for crop in self.crops:
            crop.plant_health = {'entries': [
                {'name': f'Local health selection {crop.pk}'},
            ]}
            crop.save(update_fields=['plant_health'])
            variety = Crop.objects.create(
                project=self.project, name=crop.name, variety='Rename sibling',
                crop_species=crop.crop_species,
            )
            colors[variety.pk] = crop.display_color or '#3b82f6'
        # Imported copies and additional varieties must keep the list budget flat.
        with self.assertNumQueries(19):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), ROW_COUNT * 3)
        shown_colors = {
            row['id']: row['effective_display_color'] for row in rows if row['id'] in colors
        }
        self.assertEqual(shown_colors, colors)

    def test_crops_list_changed_notes_language_query_count_is_flat(self) -> None:
        """Changed notes are labelled against the synced library text (#3389): one
        baseline and one decision lookup for the page, never per crop."""
        from farm.services.public_crops import ensure_public_crop_revision

        def change_copy(public_crop: PublicCrop) -> None:
            public_crop.notes = 'Shared notes'
            public_crop.save(update_fields=['notes'])
            ensure_public_crop_revision(public_crop)
            Crop.objects.filter(source_public_crop=public_crop).update(
                notes='Shared notes', notes_language_code='en',
                source_public_version=public_crop.version, is_modified_from_source=True,
            )

        def count_and_labels() -> tuple[int, int]:
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get('/openfarmplanner/api/crops/')
            labels = [row['description_language_code'] for row in response.data['results']]
            return len(queries), labels.count('en')

        change_copy(self.public_crops[0])
        one_count, one_labels = count_and_labels()
        for public_crop in self.public_crops[1:]:
            change_copy(public_crop)
        all_count, all_labels = count_and_labels()

        self.assertEqual((one_labels, all_labels), (1, ROW_COUNT))
        self.assertEqual(all_count, one_count)
        with self.assertNumQueries(one_count):
            self.client.get('/openfarmplanner/api/crops/')

    def test_crops_list_query_count_stays_flat_after_import_batches(self) -> None:
        for batch in range(2):
            response = self.client.post('/openfarmplanner/api/crops/import/apply/', {
                'phase': 'crops', 'confirm_updates': False,
                'items': [{'name': f'Batch {batch} crop {index}'} for index in range(3)],
            }, format='json')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data['created_count'], 3)
            self.assert_list_query_count(
                '/openfarmplanner/api/crops/', 19,
                expected_rows=ROW_COUNT * 2 + (batch + 1) * 3,
            )

    def assert_compact_list_is_flat(
        self, url: str, expected_queries: int, expected_rows: int, add_rows,
    ) -> None:
        """A compact list costs the same queries after ``add_rows`` makes it longer (#2747)."""
        self.assert_list_query_count(url, expected_queries, expected_rows)
        add_rows()
        self.assert_list_query_count(url, expected_queries, expected_rows + ROW_COUNT)

    def test_compact_crops_list_query_count_is_flat(self) -> None:
        """Only the crop rows, their species translations, the plant families (two), the
        Kultur index behind the effective planning type and the session lookups."""
        def add_rows() -> None:
            for index, crop in enumerate(self.crops):
                Crop.objects.create(
                    project=self.project, name=crop.name, variety=f'Compact sibling {index}',
                    crop_species=crop.crop_species,
                )

        self.assert_compact_list_is_flat(
            '/openfarmplanner/api/crops/?compact=true', 7, ROW_COUNT * 2, add_rows,
        )

    def test_lists_with_a_duration_per_cultivation_type_stay_flat(self) -> None:
        """A variety without types takes the alias's type and the other duration from its
        general crop through the shared index (#3500)."""
        types = ['direct_sowing', 'pre_cultivation']
        for index, sibling in enumerate(self.crops):
            general, _created = Crop.objects.update_or_create(
                project=self.project, name=sibling.name, variety='',
                crop_species=sibling.crop_species,
                defaults={
                    'cultivation_types': types, 'cultivation_type': types[0],
                    'growth_duration_days': 66,
                },
            )
            variety = Crop.objects.create(
                project=self.project, name=sibling.name, variety=f'Duration sibling {index}',
                crop_species=sibling.crop_species, general_crop=general,
                growth_duration_pre_cultivation_days=52,
            )
            PlantingPlan.objects.create(
                crop=variety, bed=self.beds[index], actual_sowing_date=date(2026, 4, 1),
                cultivation_type='direct_sowing', area_usage_sqm=5, project=self.project,
                season=self.seasons[index],
            )

        with self.assertNumQueries(7):
            compact = self.client.get('/openfarmplanner/api/crops/?compact=true').data['results']
        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            plans = self.client.get('/openfarmplanner/api/planting-plans/').data['results']

        siblings = [row for row in compact if row['variety'].startswith('Duration sibling')]
        self.assertEqual(len(siblings), ROW_COUNT)
        for row in siblings:
            self.assertEqual(row['growth_duration_pre_cultivation_days'], 52)
            self.assertIsNone(row['growth_duration_days'])
        self.assertEqual(len(plans), ROW_COUNT * 2)

    def test_compact_crops_search_query_count_is_flat(self) -> None:
        """The ``q`` search adds three queries (its candidates, their species and the species
        translations) to either list, whatever the number of crops."""
        def add_rows() -> None:
            for index in range(ROW_COUNT):
                Crop.objects.create(
                    project=self.project, name=f'Query count species {index}',
                    variety=f'Search sibling {index}', crop_species=self.crops[index].crop_species,
                )

        url = '/openfarmplanner/api/crops/?q=Regional'
        full_url = f'{url}&compact=true'
        self.assert_compact_list_is_flat(full_url, 10, ROW_COUNT, add_rows)
        with self.assertNumQueries(19):
            response = self.client.get(url)
        self.assertEqual(len(response.data['results']), ROW_COUNT * 2)

    def test_public_crops_search_query_count_is_flat(self) -> None:
        """The accented ``q`` is only found by the folded match, which reads the entries,
        their species, family and trade names in a fixed number of queries."""
        url = '/openfarmplanner/api/public-crops/?compact=true&q=públic'
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(len(first.data['results']), ROW_COUNT)

        for index in range(ROW_COUNT):
            entry = PublicCrop.objects.create(
                name=f'Public crop {index}', variety=f'Search sibling {index}',
                status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
                crop_species=self.public_crops[index].crop_species,
                crop_family_id=PLANT_FAMILY_KEYS[index],
            )
            PublicCropTradeName.objects.create(
                public_crop=entry, language_code='fr', name=f'Autre {index}',
            )

        self.assert_list_query_count(url, len(baseline), ROW_COUNT * 2)

    def test_compact_planting_plans_list_query_count_is_flat(self) -> None:
        def add_rows() -> None:
            for index in range(ROW_COUNT):
                PlantingPlan.objects.create(
                    crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 5, 1),
                    area_usage_sqm=5, project=self.project, season=self.seasons[index],
                )

        self.assert_compact_list_is_flat(
            '/openfarmplanner/api/planting-plans/?compact=true', 8, ROW_COUNT, add_rows,
        )

    def test_compact_tasks_list_query_count_is_flat(self) -> None:
        def add_rows() -> None:
            Task.objects.bulk_create([
                Task(title=f'Compact task {index}', planting_plan_id=task.planting_plan_id,
                     project=self.project, season_id=task.season_id, crop_id=task.crop_id)
                for index, task in enumerate(Task.objects.filter(project=self.project))
            ])

        self.assert_compact_list_is_flat(
            '/openfarmplanner/api/tasks/?compact=true', 5, ROW_COUNT, add_rows,
        )

    def test_compact_public_crops_list_query_count_is_flat(self) -> None:
        def add_rows() -> None:
            for index in range(ROW_COUNT):
                PublicCrop.objects.create(
                    name=f'Compact public crop {index}', variety='Sorte',
                    status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
                    crop_species=self.public_crops[index].crop_species,
                )

        self.assert_compact_list_is_flat(
            '/openfarmplanner/api/public-crops/?compact=true', 10, ROW_COUNT, add_rows,
        )

    def test_public_crop_growth_durations_query_count_is_flat(self) -> None:
        """A variety without types takes them from its general entry (#3500): one lookup a page."""
        for index, public_crop in enumerate(self.public_crops):
            PublicCrop.objects.filter(pk=public_crop.pk).update(
                **{GROWTH_FIELD: 52}, growth_duration_direct_sowing_days=66,
            )
            PublicCrop.objects.create(
                name=f'General {index}', status=PublicCrop.STATUS_PUBLISHED,
                created_by=self.user, crop_species=public_crop.crop_species,
                cultivation_types=['direct_sowing'], cultivation_type='direct_sowing',
            )

        def count(url: str, rows: int | None) -> int:
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get(url)
            found = response.data['results'] if rows else [response.data]
            own = [row for row in found if row['variety']]
            self.assertEqual(len(own), rows or 1)
            self.assertEqual({row['growth_duration_days'] for row in own}, {66})
            self.assertEqual({row[GROWTH_FIELD] for row in own}, {52})
            return len(queries)

        entry = self.public_crops[0]
        urls = [('public-crops/', True), ('public-crops/?compact=true', True),
                (f'public-crops/{entry.pk}/', False)]
        before = [count(f'/openfarmplanner/api/{url}', ROW_COUNT if rows else None)
                  for url, rows in urls]
        for index, public_crop in enumerate(self.public_crops):
            PublicCrop.objects.create(
                name=f'Another {index}', variety='Zweite', created_by=self.user,
                status=PublicCrop.STATUS_PUBLISHED, crop_species=public_crop.crop_species,
                **{GROWTH_FIELD: 52}, growth_duration_direct_sowing_days=66,
            )
        after = [count(f'/openfarmplanner/api/{url}', 2 * ROW_COUNT if rows else None)
                 for url, rows in urls]

        self.assertEqual(after, before)

    def test_crops_list_carries_species_search_names(self):
        """Page search resolves crop synonyms from `crop_species_search_names`;
        the names come from the prefetched species translations, so the list
        query count above stays flat."""
        response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, 200)
        rows_by_id = {row['id']: row for row in response.data['results']}
        for index, crop in enumerate(self.crops):
            self.assertEqual(rows_by_id[crop.id]['specific_property_profile'], 'solanum_tuberosum')
            self.assertEqual(rows_by_id[crop.id]['specific_properties'], crop.specific_properties)
            names = rows_by_id[crop.id]['crop_species_search_names']
            self.assertIn(f'Synonym {index}', names)
            self.assertIn(f'Regional {index}', names)
            self.assertIn(f'Species {index}', names)
            self.assertEqual(
                rows_by_id[crop.id]['crop_species_scientific_name'], f'Queryus species{index} L.',
            )
        unlinked = [row for row in response.data['results'] if row['crop_species'] is None]
        self.assertTrue(unlinked)
        for row in unlinked:
            self.assertEqual(row['crop_species_search_names'], [])
            self.assertEqual(row['crop_species_scientific_name'], '')

    def test_crops_list_query_count_is_flat_for_unpublished_links(self):
        """Withdrawn/removed linked entries add the link description
        (`source_public_crop_status`, `..._title`) and the shared unlink
        predicate (`can_unlink_public_crop`) to every row -- all read from the
        already joined entry, so the count must not move."""
        for index, public_crop in enumerate(self.public_crops):
            PublicCrop.objects.filter(pk=public_crop.pk).update(
                status=PublicCrop.STATUS_REMOVED if index % 2 else PublicCrop.STATUS_WITHDRAWN,
            )

        with self.assertNumQueries(19):
            response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, 200)
        linked = [row for row in response.data['results'] if row['source_public_crop']]
        self.assertEqual(len(linked), ROW_COUNT)
        for row in linked:
            self.assertIn(row['source_public_crop_status'], {'withdrawn', 'removed'})
            self.assertTrue(row['source_public_crop_title'])
            self.assertIn('can_unlink_public_crop', row)

    def test_crops_list_carries_library_status_fields(self):
        """The crop list's per-row library status icon resolves its state from
        the list payload alone, so every row must carry the same library fields
        as the detail panel -- and a declined update must not cost a query of
        its own."""
        imported = Crop.objects.filter(project=self.project, source_public_crop__isnull=False)
        declined = imported.first()
        PublicCrop.objects.filter(pk=declined.source_public_crop_id).update(version=2)
        Crop.objects.filter(pk=declined.pk).update(source_public_version=1, rejected_public_version=2)
        # A pending own edit proposal per linked entry: the flag behind the
        # "Vorschlag in Prüfung" chip is resolved once for the page.
        for public_crop in self.public_crops:
            PublicCropChangeProposal.objects.create(
                public_crop=public_crop,
                kind=PublicCropChangeProposal.KIND_EDIT,
                summary='Pending sync',
                proposed_data={'notes': 'Proposed'},
                proposed_by=self.user,
            )

        # +2: the versions the copies were last synced with and the decisions on
        # their contributions, each once for the page (#3232).
        with self.assertNumQueries(21):
            response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), ROW_COUNT * 2)

        library_fields = {
            'source_public_crop',
            'source_public_version',
            'rejected_public_version',
            'owned_public_crop_id',
            'public_update_available',
            'public_update_rejected',
            'public_publish_blocked_reason',
            'public_crop_species_pending',
            'public_change_proposal_pending',
        }
        for row in rows:
            self.assertLessEqual(library_fields, row.keys())

        rows_by_id = {row['id']: row for row in rows}
        self.assertEqual(rows_by_id[declined.pk]['rejected_public_version'], 2)
        self.assertEqual(
            sum(1 for row in rows if row['source_public_crop'] is not None), ROW_COUNT,
        )
        # The fixture's first species is still a proposal.
        self.assertTrue(any(row['public_crop_species_pending'] for row in rows))
        self.assertEqual(
            sum(1 for row in rows if row['public_change_proposal_pending']), ROW_COUNT,
        )

    def test_crops_list_query_count_is_flat_for_pinned_fields(self):
        """`library_pinned_values` reads each pinned field from the linked entry:
        the entry is already joined, so locally pinned fields add no queries."""
        for crop in Crop.objects.filter(project=self.project, source_public_crop__isnull=False):
            crop.library_pinned_fields = ['notes']
            crop.save()

        with self.assertNumQueries(19):
            response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, 200)
        pinned_rows = [row for row in response.data['results'] if row['library_pinned_fields']]
        self.assertTrue(pinned_rows)
        for row in pinned_rows:
            self.assertIn('notes', row['library_pinned_values'])

    def test_crops_list_query_count_is_flat_for_pending_neighbour_updates(self):
        """A Kultur's library comparison includes its neighbours. With an update
        pending on every linked Kultur, the project's relations are loaded once
        for the page (one query), not once per row."""
        imported = list(Crop.objects.filter(project=self.project, source_public_crop__isnull=False))
        for index, crop in enumerate(imported):
            PublicCrop.objects.filter(pk=crop.source_public_crop_id).update(
                variety='', version=2, companions=[{
                    'species': None, 'species_name': '', 'family': 'Brassicaceae',
                    'kind': 'good', 'reason': 'other', 'note': '', 'notes': {'fr': 'Source FR'},
                }],
            )
            Crop.objects.filter(pk=crop.pk).update(variety='', source_public_version=1)
            CropCompanion.objects.create(
                project=self.project, crop_id=crop.pk, companion_text=f'Neighbour {index}', kind='bad',
            )

        # +1: the versions the copies were last synced with, once for the page (#3232).
        with self.assertNumQueries(21):
            response = self.client.get('/openfarmplanner/api/crops/')
        self.assertEqual(response.status_code, 200)
        rows_by_id = {row['id']: row for row in response.data['results']}
        for crop in imported:
            self.assertTrue(rows_by_id[crop.pk]['public_update_available'])

    def test_library_state_of_decided_contributions_costs_constant_queries(self) -> None:
        """Copies behind their entry after a partly accepted contribution (#3232), half of
        them with the accepted value edited since (#3257): the earlier versions and the
        decisions are loaded once per page, in both lists."""
        from farm.services.public_crops import ensure_public_crop_revision

        species = [crop.crop_species for crop in self.crops]

        def add_decided_copies(offset: int) -> None:
            for index, crop_species in enumerate(species):
                name = f'Decided {offset + index}'
                entry = PublicCrop.objects.create(
                    name=name, variety=name, crop_species=crop_species, version=1,
                    status=PublicCrop.STATUS_PUBLISHED, growth_duration_days=40, row_spacing_m=0.3,
                )
                ensure_public_crop_revision(entry)
                PublicCrop.objects.filter(pk=entry.pk).update(
                    version=2, growth_duration_pre_cultivation_days=50,
                )
                crop = Crop.objects.create(
                    project=self.project, name=name, variety=name, crop_species=crop_species,
                    source_public_crop=entry, source_public_version=1,
                    growth_duration_days=55 if index % 2 else 50, row_spacing_m=0.4,
                )
                Crop.objects.filter(pk=crop.pk).update(is_modified_from_source=True)
                PublicCropChangeProposal.objects.create(
                    public_crop=entry, source_crop=crop, source_project=self.project,
                    kind=PublicCropChangeProposal.KIND_EDIT, summary='Decided',
                    proposed_data={GROWTH_FIELD: 50, 'row_spacing_m': 0.4},
                    status=PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
                    proposed_by=self.user, reviewed_at=timezone.now(),
                    group_decisions=[
                        {'group': field, 'fields': [field], 'decision': decision, 'note': ''}
                        for field, decision in (
                            (GROWTH_FIELD, 'accept'), ('row_spacing_m', 'reject'),
                        )
                    ],
                )

        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        urls = ('/openfarmplanner/api/crops/', '/openfarmplanner/api/public-crops/')
        def preview_bulk_update() -> Response:
            ids = Crop.objects.filter(project=self.project, name__startswith='Decided')
            return self.client.post(
                '/openfarmplanner/api/crops/bulk-library-update/preview/',
                {
                    'expected_project_id': self.project.id,
                    'crop_ids': list(ids.values_list('pk', flat=True)),
                },
                format='json',
            )

        add_decided_copies(0)
        with CaptureQueriesContext(connection) as bulk_queries:
            preview_bulk_update()
        counts = {}
        for url in urls:
            self.client.get(url)  # Warm the user's permission cache.
            with CaptureQueriesContext(connection) as baseline:
                self.client.get(url)
            counts[url] = len(baseline)
        add_decided_copies(ROW_COUNT)
        for url in urls:
            with self.subTest(url=url):
                with self.assertNumQueries(counts[url]):
                    response = self.client.get(url)
                rows = [
                    row for row in response.data['results']
                    if (row['variety'] or '').startswith('Decided')
                ]
                self.assertEqual(len(rows), 2 * ROW_COUNT)
                for row in rows:
                    edited = Crop.objects.get(
                        pk=(row.get('project_import_status') or {}).get('crop_id', row['id']),
                    ).growth_duration_days == 55
                    if 'project_import_status' in row:
                        self.assertEqual(row['project_import_status']['is_up_to_date'], not edited)
                    else:
                        self.assertEqual(row['public_not_accepted_count'], 0 if edited else 1)
                        self.assertFalse(row['public_update_available'])
        # The ids of the request are read in one query, as in the first run.
        with self.assertNumQueries(len(bulk_queries)):
            preview = preview_bulk_update()
        self.assertEqual(preview.status_code, 200, preview.json())
        self.assertEqual(preview.json()['summary']['eligible_count'], 0)

    def test_crops_list_query_count_is_flat_with_methods_windows_and_neighbours(self) -> None:
        """The full crop list's timing fields (#3012): Kulturen with growing methods, a
        window limited to one environment across the year end and neighbours cost the
        same queries for twice the rows. Each row's sowing months are its own."""
        url = '/openfarmplanner/api/crops/'

        def add_kulturen(offset: int) -> None:
            for index in range(ROW_COUNT):
                kultur = Crop.objects.create(
                    project=self.project, name=f'Method Kultur {offset + index}',
                )
                self._add_growing_methods([kultur])
                CropTimingWindow.objects.create(
                    crop=kultur, kind='pre_cultivation', unit='iso_week',
                    start_week=50, end_week=6, environment='greenhouse',
                )
                CropCompanion.objects.create(
                    project=self.project, crop=kultur, kind='good',
                    companion_text=f'Neighbour {offset + index}',
                )
                CropCompanion.objects.create(
                    project=self.project, crop=kultur, kind='bad',
                    companion_family_id=PLANT_FAMILY_KEYS[index],
                )

        for size in (ROW_COUNT, 2 * ROW_COUNT):
            add_kulturen(size - ROW_COUNT)
            # One query on top of the list for the growing methods' windows.
            with self.assertNumQueries(20):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            rows = response.data['results']
            method_rows = [row for row in rows if row['name'].startswith('Method Kultur')]
            self.assertEqual(len(method_rows), size)
            for row in method_rows:
                self.assertEqual(len(row['effective_growing_methods']), 2)
                self.assertEqual(row['sowing_months'], [1, 2, 4, 12])
                self.assertEqual(row['sowing_months_by_environment'], {
                    'open_field': [4], 'polytunnel': [4], 'greenhouse': [1, 2, 4, 12],
                })
            fixture_rows = [row for row in rows if row['id'] in {crop.pk for crop in self.crops}]
            self.assertEqual(len(fixture_rows), ROW_COUNT)
            for row in fixture_rows:
                self.assertEqual(row['sowing_months'], [2, 3, 4, 5])
                self.assertEqual(row['effective_growing_methods'], [])

    def test_crops_list_query_count_is_flat_for_pending_updates_of_own_varieties(self) -> None:
        """A Sorte linked to the user's own library entry, which moved past the version the
        Sorte took, resolves its publish block through the page's Kultur index instead of
        looking up its Kultur once per row (#3012). Linked crops with a species add the
        page's crop species review lookup (one query)."""
        url = '/openfarmplanner/api/crops/'
        species = [crop.crop_species for crop in self.crops]
        for index, crop_species in enumerate(species):
            Crop.objects.create(
                project=self.project, name=f'Own Kultur {index}', crop_species=crop_species,
            )

        def add_varieties(offset: int) -> None:
            for index, crop_species in enumerate(species):
                variety = f'Own variety {offset + index}'
                public_crop = PublicCrop.objects.create(
                    name=f'Own Kultur {index}', variety=variety, version=2,
                    status=PublicCrop.STATUS_PUBLISHED, crop_species=crop_species,
                    created_by=self.user, original_language_code='en', growth_duration_days=40,
                )
                Crop.objects.create(
                    project=self.project, name=f'Own Kultur {index}', variety=variety,
                    crop_species=crop_species, source_public_crop=public_crop,
                    source_public_version=1,
                )

        for size in (ROW_COUNT, 2 * ROW_COUNT):
            add_varieties(size - ROW_COUNT)
            # +1: the versions the copies were last synced with (#3232).
            with self.assertNumQueries(21):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            rows = [
                row for row in response.data['results']
                if (row['variety'] or '').startswith('Own variety')
            ]
            self.assertEqual(len(rows), size)
            for row in rows:
                self.assertTrue(row['general_crop'])
                self.assertEqual(row['public_publish_blocked_reason'], 'update_pending')
                self.assertTrue(row['public_update_available'])

    def test_crop_supplier_data_list_query_count(self) -> None:
        """Rows embed a full nested `SupplierSerializer`."""
        CropSupplierData.objects.filter(project=self.project).update(
            seed_status='organic', seed_exemption_status='not_required',
        )
        self.assert_list_query_count('/openfarmplanner/api/crop-supplier-data/', 5)
        for index in range(3):
            supplier = Supplier.objects.create(
                name=f'Extra status supplier {index}', project=self.project,
                homepage_url='https://extra.example',
            )
            CropSupplierData.objects.create(
                crop=self.crop, supplier=supplier, project=self.project,
                seed_status='conventional', seed_exemption_status='approved',
                package_currency='EUR',
                packaging_sizes=[{'size_value': 100, 'size_unit': 'seeds', 'price': '4.0000'}],
            )
        self.assert_list_query_count(
            '/openfarmplanner/api/crop-supplier-data/', 5, expected_rows=ROW_COUNT + 3,
        )

    def test_seed_demand_list_query_count(self):
        """One inheritance index for all rows, not a general-Kultur lookup per Sorte."""
        self.assert_list_query_count('/openfarmplanner/api/seed-demand/', 7)

    def test_seed_demand_counts_explicit_rows_from_the_shared_index(self):
        """Explicit-row plans (#961) count their plants without a lookup per plan.

        Each Sorte inherits its in-row spacing from a general Kultur, so a count
        that ignored the page-wide inheritance index would query one per plan.
        """
        sorten = [crop for crop in self.crops if crop.variety]
        for crop in sorten:
            Crop.objects.create(
                name=crop.name, variety='', crop_species=crop.crop_species, project=self.project,
                growth_duration_days=30, harvest_duration_days=5, distance_within_row_m=0.25,
            )
        Crop.objects.filter(pk__in=[crop.pk for crop in self.crops]).update(
            seed_rate_value=2, seed_rate_unit='seeds_per_plant', distance_within_row_m=0.25,
        )
        Crop.objects.filter(pk__in=[crop.pk for crop in sorten]).update(distance_within_row_m=None)
        PlantingPlan.objects.filter(project=self.project).update(row_count=2, row_length_m=5)
        self.assert_list_query_count('/openfarmplanner/api/seed-demand/', 7)

    def test_seed_demand_names_blocking_plans_without_a_query_per_plan(self) -> None:
        """Correction links name each plan by its bed and date from the plan query."""
        Crop.objects.filter(pk__in=[crop.pk for crop in self.crops]).update(
            seed_rate_value=2, seed_rate_unit='g_per_m2',
        )
        PlantingPlan.objects.filter(project=self.project).update(area_usage_sqm=None)
        with self.assertNumQueries(7):
            response = self.client.get('/openfarmplanner/api/seed-demand/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['results']), ROW_COUNT)
        for row in response.data['results']:
            [target] = row['blocker_inputs']['missing_area']
            self.assertTrue(target['area_name'])
            self.assertEqual(target['planting_date'], '2026-04-01')

    def test_seed_packages_list_query_count(self):
        self.assert_list_query_count('/openfarmplanner/api/seed-packages/', 5)

    def test_planting_plans_list_query_count(self):
        """Crop, species translations, bed and both audit users per row, plus
        one page-wide lookup of the general Kulturen the plans' Sorten inherit
        their timing from, plus the page-wide crop rotation check: the plant
        families and their translations, and the project's bed history with
        its species translations (farm/services/crop_rotation.py), plus the
        page-wide harvest-overlap check: the project's bed occupancies with
        their species translations (farm/services/bed_capacity.py), plus the
        page-wide companion check's relation lookup
        (farm/services/crop_companions.py), which stops there when the
        project lists no neighbours, plus the page-wide timing-window check's
        window lookup (farm/services/timing_window_check.py), plus one query
        for assigned harvest quantities, plus the page-wide lookups of removed
        growing areas and of recorded bed widths for bed metres
        (farm/services/growing_area_geometry.py)."""
        for plan in PlantingPlan.objects.filter(project=self.project):
            record = HarvestRecord.objects.create(
                project=self.project, crop_id=plan.crop_id, date=date(2026, 7, 1),
                unit='kg', quantity=2,
            )
            HarvestAllocation.objects.create(
                project=self.project, harvest=record, planting_plan=plan, quantity=1,
            )
            CropLoss.objects.create(
                project=self.project, planting_plan=plan, date=date(2026, 5, 17),
                loss_type='partial', cause='frost',
            )
        self.assert_list_query_count(
            '/openfarmplanner/api/planting-plans/', PLANTING_PLAN_LIST_QUERIES,
        )
        self.assert_list_query_count('/openfarmplanner/api/harvests/', 7)

    def test_bed_capacity_occupying_plans_cost_no_query_per_plan(self) -> None:
        """`remaining-area` and the calendar move's 409 name the plans on the bed (#3577)."""
        def add_plan(crop: Crop, area: str, start: date) -> PlantingPlan:
            return PlantingPlan.objects.create(
                crop=crop, bed=self.bed, planting_date=start, project=self.project,
                season=self.seasons[0], area_usage_sqm=Decimal(area),
            )

        PlantingPlan.objects.filter(bed=self.bed).delete()
        moved = add_plan(self.crops[0], '20', date(2020, 8, 1))
        add_plan(self.crops[1], '1', date(2020, 4, 1))
        capacity_url = (
            '/openfarmplanner/api/planting-plans/remaining-area/'
            f'?bed_id={self.bed.pk}&start_date=2020-04-01&end_date=2020-04-30'
        )
        move_url = f'/openfarmplanner/api/planting-plans/{moved.pk}/?check_bed_area=true'
        season = {'HTTP_X_SEASON_ID': str(self.seasons[0].pk)}

        def measure() -> tuple[list[int], list[int]]:
            with CaptureQueriesContext(connection) as capacity_queries:
                capacity = self.client.get(capacity_url, **season)
            with CaptureQueriesContext(connection) as move_queries:
                rejected = self.client.patch(
                    move_url, {'planting_date': '2020-04-01'}, format='json', **season,
                )
            self.assertEqual(rejected.status_code, 409, rejected.data)
            return (
                [len(capacity.data['occupying_plans']),
                 len(rejected.data['capacity']['occupying_plans'])],
                [len(capacity_queries), len(move_queries)],
            )

        # Warm up connection setup and caches outside the comparison.
        measure()
        one_plan, baseline = measure()
        for index in range(2, ROW_COUNT + 1):
            add_plan(self.crops[index % ROW_COUNT], '2', date(2020, 4, 1))
        many_plans, grown = measure()

        self.assertEqual((one_plan, many_plans), ([1, 1], [ROW_COUNT, ROW_COUNT]))
        self.assertEqual(grown, baseline)

    def test_planting_plans_expected_harvest_stays_flat(self):
        """Inherited yield rates, default harvest units, weights and recurring
        perennial projections must not add per-row queries."""
        from decimal import Decimal

        for index, crop in enumerate(self.crops):
            crop.harvest_method = 'per_sqm' if index % 2 == 0 else 'per_plant'
            crop.expected_yield = Decimal('4')
            crop.default_harvest_unit = ('kg', 'piece', 'bunch')[index % 3]
            crop.average_harvest_piece_weight_g = Decimal('250')
            crop.average_harvest_bunch_weight_g = Decimal('500')
            crop.distance_within_row_m = Decimal('0.5')
            crop.row_spacing_m = Decimal('0.8')
            if index == 0:
                crop.planning_type = 'perennial'
                crop.life_cycle = 'perennial'
                crop.annual_harvest_window = '06-01/08-31'
            crop.save()
        for index in range(ROW_COUNT):
            variety = Crop.objects.create(
                project=self.project,
                name=self.crops[index].name,
                variety=f'Yield var {index}',
                crop_species=self.crops[index].crop_species,
            )
            PlantingPlan.objects.create(
                crop=variety,
                bed=self.beds[index],
                planting_date=date(2026, 4, 1),
                area_usage_sqm=Decimal('8'),
                project=self.project,
                season=self.seasons[index],
                planning_type='perennial' if index == 0 else 'single_cycle',
            )
        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), ROW_COUNT * 2)
        self.assertTrue(all('expected_harvest' in row for row in rows))
        self.assertTrue(any(row['expected_harvest']['unit'] == 'piece' for row in rows))
        self.assertTrue(any(row['expected_harvest']['unit'] == 'bunch' for row in rows))

    def test_planting_plans_germination_findings_share_timing_indexes(self) -> None:
        Crop.objects.filter(project=self.project).update(
            germination_types=['cold'], germination_days_min=7, germination_days_max=14,
            germination_temperature_requirement='cold_stratification',
            germination_light_requirement='light', stratification_days_min=14,
            stratification_days_max=28, stratification_temperature_min_c=-5,
            stratification_temperature_max_c=5,
        )
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 8, 1),
                cultivation_type='direct_sowing',
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )
        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, 200)
        flagged = [row for row in response.data['results'] if row['germination_findings']]
        self.assertEqual(len(flagged), ROW_COUNT)
        self.assertTrue(all(row['expected_emergence'] for row in flagged))

    def test_planting_plans_list_query_count_with_rotation_findings(self):
        """Conflicts and accepted conflicts (with their accepting user) on every
        bed must cost the same queries as plans without findings."""
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 4, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
                rotation_conflict_accepted_by=self.user if index % 2 else None,
                rotation_conflict_accepted_at=timezone.now() if index % 2 else None,
            )

        self.assert_list_query_count(
            '/openfarmplanner/api/planting-plans/', PLANTING_PLAN_LIST_QUERIES,
            expected_rows=2 * ROW_COUNT,
        )

    def test_planting_plans_list_inherits_variety_colors_without_per_row_queries(self):
        url = '/openfarmplanner/api/planting-plans/'
        parents = {
            crop.pk: Crop.objects.create(
                project=self.project, name=crop.name, crop_species=crop.crop_species,
            ) if crop.variety else crop
            for crop in self.crops
        }
        self.assert_list_query_count(url, PLANTING_PLAN_LIST_QUERIES)
        colors = {}
        for crop, bed in zip(self.crops, self.beds, strict=True):
            variety = Crop.objects.create(
                project=self.project, name=crop.name, variety='Color sibling',
                crop_species=crop.crop_species,
            )
            plan = PlantingPlan.objects.create(
                project=self.project, crop=variety, bed=bed, planting_date=date(2026, 5, 1),
            )
            colors[plan.pk] = parents[crop.pk].display_color
        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), ROW_COUNT * 2)
        self.assertEqual(
            {row['id']: row['crop_display_color'] for row in rows if row['id'] in colors}, colors,
        )

    def test_planting_plans_list_draws_row_layouts_from_the_shared_index(self):
        """Rows layouts resolve their suggested spacing before overrides in a fixed query count."""
        url = '/openfarmplanner/api/planting-plans/'
        sorten = [crop for crop in self.crops if crop.variety]
        for crop in sorten:
            Crop.objects.create(
                name=crop.name, variety='', crop_species=crop.crop_species, project=self.project,
                distance_within_row_m=0.05, row_spacing_m=0.25,
            )
        Crop.objects.filter(pk__in=[crop.pk for crop in self.crops if not crop.variety]).update(
            distance_within_row_m=0.05, row_spacing_m=0.25,
        )
        layout = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 2,
                  'direction': 'along_length', 'margin_m': None}
        PlantingPlan.objects.filter(project=self.project).update(
            layout=layout, row_count=4, row_length_m=2, in_row_spacing_m=0.1, row_spacing_m=0.3,
        )
        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        spacings = {str(row['layout_spacing']) for row in response.data['results']}
        self.assertEqual(spacings, {str({'in_row_m': 0.1, 'row_m': 0.3})})
        recommendations = {
            str(row['layout_recommended_spacing']) for row in response.data['results']
        }
        self.assertEqual(recommendations, {str({'in_row_m': 0.05, 'row_m': 0.25})})

    def test_planting_plans_list_query_count_with_perennial_plans(self):
        """Perennial plans resolve life cycle, standing time and the suggested
        removal date from the shared crop index, never per row."""
        for index in range(ROW_COUNT):
            crop = self.crops[index]
            crop.life_cycle = 'perennial'
            crop.planning_type = 'perennial'
            crop.standing_time_years = 3 + index
            crop.save()
            PlantingPlan.objects.create(
                crop=crop, bed=self.beds[index], planting_date=date(2027, 4, 1),
                clearing_date=date(2030, 4, 1) if index % 2 else None,
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )
        # Plans store their own type (#2395): the fixture's plans of these crops are perennial too.
        PlantingPlan.objects.filter(crop__in=self.crops[:ROW_COUNT]).update(
            planning_type='perennial',
        )

        # Perennial plans get a rotation check too (#2395): the bed history is
        # loaded once per response, as for annual plans.
        self.assert_list_query_count(
            '/openfarmplanner/api/planting-plans/', 19, expected_rows=2 * ROW_COUNT,
        )

    def test_planting_plans_list_reviews_existing_perennials_without_per_row_queries(self):
        """A perennial established before its season (#2700) reads its season from the
        list join and its proposed removal date from the shared crop index."""
        for index in range(ROW_COUNT):
            crop = self.crops[index]
            crop.life_cycle = 'perennial'
            crop.planning_type = 'perennial'
            crop.standing_time_years = 3 + index
            crop.cultivation_types = ['pre_cultivation']
            crop.save()
            PlantingPlan.objects.create(
                crop=crop, bed=self.beds[index], cultivation_type='purchased_transplant',
                actual_transplanting_date=date(2000, 4, 1), clearing_date=date(2003 + index, 4, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )
        PlantingPlan.objects.filter(crop__in=self.crops[:ROW_COUNT]).update(
            planning_type='perennial',
        )

        with self.assertNumQueries(19):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        reviews = [row['clearing_date_review'] for row in response.data['results']]
        self.assertEqual(len(reviews), 2 * ROW_COUNT)
        self.assertEqual(sum(review is not None for review in reviews), ROW_COUNT)

    def test_planting_plans_list_bed_layout_period_has_constant_queries(self):
        """The bed layout period resolves the project's succession rule and crop
        index once, however many dated bed plans the page lists."""
        url = '/openfarmplanner/api/planting-plans/'

        def add(index: int) -> None:
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 4, 1),
                actual_sowing_date=date(2027, 3, 1), clearing_date=date(2027, 8, 1),
                area_usage_sqm=2, project=self.project, season=self.seasons[index],
            )

        add(0)
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertTrue(any(row['bed_layout_period'] for row in first.data['results']))
        for index in range(1, ROW_COUNT):
            add(index)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(len(response.data['results']), 2 * ROW_COUNT)

    def test_individual_plans_use_joined_bed_and_parcel_ancestry(self):
        url = f'/openfarmplanner/api/planting-plans/?individual_location={self.location.pk}'
        layouts_url = f'/openfarmplanner/api/planting-plans/?location={self.location.pk}'
        today = timezone.localdate()
        layout_season = Season.objects.create(
            project=self.project, start_date=today, end_date=today + timedelta(days=180),
        )
        for parent in (self.field, self.location):
            parent.width_m = parent.length_m = 10
            parent.save(update_fields=['width_m', 'length_m'])
        for index in range(ROW_COUNT):
            shared = {
                'project': self.project, 'crop': self.crops[index], 'season': self.seasons[index],
                'planting_date': date(2027, 4, 1),
            }
            PlantingPlan.objects.create(parcel=self.field, **shared)
            PlantingPlan.objects.create(bed=self.bed, individual_bed=True, **shared)
            PlantingPlan.objects.create(site=self.location, **shared)
            direct = {
                **shared, 'direct_area': True, 'area_usage_sqm': 1,
                'season': layout_season, 'planting_date': today,
                'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 1},
            }
            PlantingPlan.objects.create(parcel=self.field, **direct)
            PlantingPlan.objects.create(site=self.location, **direct)
            if index == 0:
                with CaptureQueriesContext(connection) as baseline:
                    response = self.client.get(url)
                self.assertEqual(response.data['count'], 3)
                with CaptureQueriesContext(connection) as layout_queries:
                    self.client.get(layouts_url)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(response.data['count'], 3 * ROW_COUNT)
        self.assertEqual(
            {(plan['placement_mode'], plan['parcel_location_id'])
             for plan in response.data['results']},
            {
                ('individual_parcel', self.location.pk),
                ('individual_bed', self.location.pk),
                ('individual_site', self.location.pk),
            },
        )
        with self.assertNumQueries(len(layout_queries)):
            response = self.client.get(layouts_url, {'page_size': 200})
        layouts = [plan for plan in response.data['results'] if plan['layout']]
        self.assertEqual(len(layouts), 2 * ROW_COUNT)
        self.assertEqual({(plan['placement_mode'], plan['layout_location_id']) for plan in layouts},
                         {('area', self.location.pk)})

    def test_individual_hierarchy_summaries_keep_query_count_constant(self):
        url = '/openfarmplanner/api/planting-plans/?individual_only=true'
        headers = {'HTTP_X_SEASON_ID': str(self.seasons[0].pk)}
        for index in range(ROW_COUNT):
            shared = {
                'project': self.project, 'crop': self.crops[index], 'season': self.seasons[0],
                'planting_date': date(2027, 4, 1),
            }
            PlantingPlan.objects.create(parcel=self.field, **shared)
            PlantingPlan.objects.create(bed=self.bed, individual_bed=True, **shared)
            if index == 0:
                with CaptureQueriesContext(connection) as baseline:
                    response = self.client.get(url, **headers)
                self.assertEqual(response.data['count'], 2)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url, **headers)
        self.assertEqual(response.data['count'], 2 * ROW_COUNT)

    def test_growing_area_plan_summaries_use_canonical_counts_with_constant_queries(self):
        url = '/openfarmplanner/api/planting-plans/?growing_area_hierarchy=true'
        season = self.seasons[0]
        headers = {'HTTP_X_SEASON_ID': str(season.pk)}
        crop = Crop.objects.create(
            project=self.project, name='Abstandstest',
            row_spacing_m=0.25, distance_within_row_m=0.4,
        )
        shared = {
            'project': self.project, 'crop': crop, 'season': season,
            'planting_date': date(2027, 4, 1),
        }
        orchard = PlantingPlan.objects.create(site=self.location, individual_count=176, **shared)
        parcel = PlantingPlan.objects.create(parcel=self.field, individual_count=20, **shared)
        rectangle = PlantingPlan.objects.create(
            bed=self.bed, area_usage_sqm=4,
            layout={'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 4},
            **shared,
        )
        rows = PlantingPlan.objects.create(
            bed=self.bed, row_count=2, row_length_m=2, in_row_spacing_m=0.1, **shared,
        )
        unknown = PlantingPlan.objects.create(bed=self.bed, **shared)
        unassigned = PlantingPlan.objects.create(**shared)
        with CaptureQueriesContext(connection) as baseline:
            response = self.client.get(url, **headers)
        self.assertEqual(response.status_code, 200)
        summaries = {row['id']: row for row in response.data['results']}
        self.assertNotIn(unassigned.pk, summaries)
        self.assertEqual(summaries[orchard.pk]['pending_plants_count'], 176)
        self.assertEqual(summaries[orchard.pk]['site'], self.location.pk)
        self.assertEqual(summaries[parcel.pk]['parcel'], self.field.pk)
        for plan, method, count in (
            (orchard, 'individual', 176), (parcel, 'individual', 20),
            (rectangle, 'area', 40), (rows, 'rows', 40), (unknown, 'area', None),
        ):
            self.assertEqual(summaries[plan.pk]['plants_count'], count)
            self.assertEqual(summaries[plan.pk]['plant_count_method'], method)
            self.assertNotIn('individual_positions', summaries[plan.pk])
        initial = response.data['count']
        for crop in self.crops:
            PlantingPlan.objects.create(**{**shared, 'crop': crop}, bed=self.bed, area_usage_sqm=4)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url, **headers)
        self.assertEqual(response.data['count'], initial + ROW_COUNT)

    def test_planting_plans_list_query_count_with_carried_over_plans(self):
        """Carried-over plans resolve their origin season label from the joined
        `season`, so their count must not grow the queries."""
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        headers = {'HTTP_X_SEASON_ID': str(target.pk)}

        def carried_over_count() -> int:
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get('/openfarmplanner/api/planting-plans/', **headers)
            self.assertEqual(response.status_code, 200)
            self.assertTrue(all(row['carried_over'] for row in response.data['results']))
            self.assertTrue(all(row['origin_season_label'] for row in response.data['results']))
            return len(queries)

        def add_carried_over(index: int) -> None:
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 12, 31),
                area_usage_sqm=5,
                project=self.project, season=self.seasons[index],
            )

        add_carried_over(0)
        single_row_queries = carried_over_count()
        add_carried_over(1)
        add_carried_over(2)
        with CaptureQueriesContext(connection) as queries:
            response = self.client.get('/openfarmplanner/api/planting-plans/', **headers)
        self.assertEqual(len(response.data['results']), ROW_COUNT)
        self.assertEqual(len(queries), single_row_queries)

    def test_planting_plans_list_marks_removed_areas_without_per_row_queries(self) -> None:
        """Retained assignments to areas removed from the selected season are
        marked from one page-wide lookup, for beds, parcels and sites alike."""
        year = date.today().year + 5
        target = Season.objects.create(
            project=self.project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
        )
        headers = {'HTTP_X_SEASON_ID': str(target.pk)}
        plan_fields = {'bed': 'bed', 'field': 'parcel', 'location': 'site'}

        def add_removed(index: int) -> None:
            shared = {
                'project': self.project, 'crop': self.crops[index], 'season': target,
                'planting_date': target.start_date,
            }
            areas = (
                ('bed', self.beds[index]), ('field', self.fields[index]),
                ('location', self.locations[index]),
            )
            for kind, area in areas:
                PlantingPlan.objects.create(**{plan_fields[kind]: area}, **shared)
                GrowingAreaGeometryVersion.objects.create(
                    project=self.project, effective_from=target.start_date,
                    state=GrowingAreaGeometryVersion.STATE_RETIRED,
                    origin=GrowingAreaGeometryVersion.ORIGIN_PLANNING_REMOVAL, **{kind: area},
                )

        def marked() -> tuple[int, list[bool]]:
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get('/openfarmplanner/api/planting-plans/', **headers)
            self.assertEqual(response.status_code, 200)
            return len(queries), [row['historical_area'] for row in response.data['results']]

        active = Bed.objects.create(
            name='Active bed', area_sqm=20, project=self.project,
            field=Field.objects.create(
                name='Active field', project=self.project,
                location=Location.objects.create(name='Active site', project=self.project),
            ),
        )
        PlantingPlan.objects.create(
            project=self.project, crop=self.crops[0], bed=active, season=target,
            planting_date=target.start_date,
        )
        add_removed(0)
        single_row_queries, flags = marked()
        self.assertEqual(sorted(flags), [False, True, True, True])
        add_removed(1)
        add_removed(2)
        queries, flags = marked()
        self.assertEqual(queries, single_row_queries)
        self.assertEqual(sorted(flags), [False] + [True] * 3 * ROW_COUNT)

    def test_carried_perennial_harvests_do_not_cost_queries_per_plan(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        later = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        headers = {'HTTP_X_SEASON_ID': str(target.pk)}
        plan_url = '/openfarmplanner/api/planting-plans/'
        yield_url = '/openfarmplanner/api/yield-calendar/'
        Crop.objects.filter(project=self.project).update(
            life_cycle='perennial', planning_type='perennial',
            annual_harvest_window='09-01/10-15',
            expected_yield=2, harvest_method='per_sqm',
        )
        counts = []
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                planning_type='perennial',
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 12, 31),
                clearing_date=date(2027, 12, 31), area_usage_sqm=5,
                project=self.project, season=self.seasons[index],
            )
            PlantingPlan.objects.create(
                planning_type='perennial',
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2028, 1, 15),
                actual_transplanting_date=date(2027, 8, 1), cultivation_type='purchased_transplant',
                clearing_date=date(2029, 12, 31), area_usage_sqm=5,
                project=self.project, season=later,
            )
            PlantingPlan.objects.create(
                planning_type='perennial',
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 6, 1),
                clearing_date=date(2026, 12, 31), area_usage_sqm=5,
                harvest_occurrence_actuals={'occurrences': {
                    '2027': {'start_date': '2027-09-03', 'end_date': '2027-10-12'},
                }},
                project=self.project, season=self.seasons[index],
            )
            with CaptureQueriesContext(connection) as plan_queries:
                plans = self.client.get(plan_url, **headers)
            with CaptureQueriesContext(connection) as yield_queries:
                weekly_yield = self.client.get(yield_url, **headers)
            self.assertEqual(plans.status_code, 200)
            self.assertEqual(weekly_yield.status_code, 200)
            rows = plans.data['results']
            self.assertEqual(len(rows), 3 * (index + 1))
            self.assertTrue(all(row['carried_over'] for row in rows))
            projected_rows = [row for row in rows if row['seasonal_harvest']['periods']]
            recorded_rows = [row for row in rows if row['seasonal_harvest']['actual_start_date']]
            self.assertEqual(len(projected_rows), 2 * (index + 1))
            self.assertEqual(len(recorded_rows), index + 1)
            self.assertTrue(weekly_yield.data)
            counts.append((len(plan_queries), len(yield_queries)))
        self.assertEqual(counts, [counts[0]] * ROW_COUNT)

    def test_carried_annual_recorded_harvests_do_not_cost_queries_per_plan(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        headers = {'HTTP_X_SEASON_ID': str(target.pk)}
        counts = []
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 6, 1),
                clearing_date=date(2026, 12, 31), area_usage_sqm=5,
                actual_harvest_start_date=date(2027, 1, 5),
                recorded_harvest_end_date=date(2027, 1, 20),
                project=self.project, season=self.seasons[index],
            )
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get('/openfarmplanner/api/planting-plans/', **headers)
            self.assertEqual(response.status_code, 200)
            rows = [row for row in response.data['results'] if row['carried_over']]
            self.assertEqual(len(rows), index + 1)
            self.assertTrue(all(row['harvest_actual_occurrences'] for row in rows))
            counts.append(len(queries))
        self.assertEqual(counts, [counts[0]] * ROW_COUNT)

    def test_calendar_harvest_windows_query_count(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        Crop.objects.filter(project=self.project).update(
            life_cycle='perennial', planning_type='perennial',
            annual_harvest_window='02-01/03-01',
        )
        for index in range(ROW_COUNT):
            plan = PlantingPlan.objects.create(
                planning_type='perennial',
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 12, 31),
                clearing_date=date(2029, 12, 31), area_usage_sqm=5,
                project=self.project, season=self.seasons[index],
            )
            with self.assertNumQueries(6):
                response = self.client.get(
                    '/openfarmplanner/api/planting-plans/calendar-harvest-windows/',
                    {'start_date': '2027-12-01', 'end_date': '2028-02-29'},
                    HTTP_X_SEASON_ID=str(target.pk),
                )
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(len(response.json()['windows_by_plan']), index + 1)
            self.assertEqual(response.json()['windows_by_plan'][str(plan.pk)], [{
                'start_date': '2028-02-01',
                'end_date': '2028-02-29',
                'occurrence_start_date': '2028-02-01',
            }])

    def test_planting_plans_list_query_count_with_timing_window_findings(self):
        """A planting date outside the crop's Direktsaat window on every plan
        must cost the same queries as plans without hints."""
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 8, 1),
                cultivation_type='direct_sowing',
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )

        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, 200)
        flagged = [row for row in response.data['results'] if row['timing_window_findings']]
        self.assertEqual(len(flagged), ROW_COUNT)

    def _add_growing_methods(self, crops: list[Crop]) -> list[CropGrowingMethod]:
        """Two methods with their own Direktsaat window per crop (#2912)."""
        methods = []
        for crop in crops:
            for position, name in enumerate(('Seed onion', 'Pickling onion')):
                method = CropGrowingMethod.objects.create(
                    crop=crop, name=name, cultivation_type='direct_sowing',
                    growth_duration_days=90 + position, row_spacing_m=0.2, position=position,
                )
                CropTimingWindow.objects.create(
                    crop=crop, method=method, kind='direct_sowing', unit='decade',
                    start_month=4, start_decade=1, end_month=4, end_decade=3,
                )
                methods.append(method)
        return methods

    def test_planting_plans_list_query_count_with_growing_methods(self) -> None:
        """Plans with a growing method resolve its values from the joined method and
        load the project's method windows once (one query on top of the list)."""
        url = '/openfarmplanner/api/planting-plans/'
        methods = self._add_growing_methods(self.crops)
        for size in (ROW_COUNT, 2 * ROW_COUNT):
            for index in range(ROW_COUNT):
                PlantingPlan.objects.create(
                    crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 8, 1),
                    cultivation_type='direct_sowing', growing_method=methods[2 * index],
                    area_usage_sqm=1, project=self.project, season=self.seasons[index],
                )
            with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES + 1):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            rows = [row for row in response.data['results'] if row['growing_method']]
            self.assertEqual(len(rows), size)
            self.assertTrue(all(row['timing_window_findings'] for row in rows))
            self.assertEqual({row['growing_method_name'] for row in rows}, {'Seed onion'})

    def test_young_plant_demand_query_count_is_flat_with_growing_methods(self) -> None:
        """The method that supplies a plan's spacing is joined with the plan (#2912)."""
        url = '/openfarmplanner/api/young-plant-demand/'
        methods = self._add_growing_methods(self.crops)
        PlantingPlan.objects.filter(project=self.project).update(
            cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
        )
        for _ in range(2):
            for index in range(ROW_COUNT):
                PlantingPlan.objects.create(
                    crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 5, 1),
                    area_usage_sqm=5, project=self.project, season=self.seasons[index],
                    cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
                    growing_method=methods[2 * index], row_count=2, row_length_m=5,
                )
            # One row per crop and week: the new plans share theirs.
            self.assert_list_query_count(url, 6, expected_rows=2 * ROW_COUNT)

    def test_yield_calendar_query_count_is_flat_with_growing_methods(self) -> None:
        """Plant counts read the joined method's spacing for every plan (#2912)."""
        url = '/openfarmplanner/api/yield-calendar/?year=2026'
        methods = self._add_growing_methods(self.crops)
        # Only the methods have a spacing, so every plant count reads one.
        CropGrowingMethod.objects.update(distance_within_row_m=0.1)
        Crop.objects.filter(project=self.project).update(
            expected_yield=2, harvest_method='per_plant',
        )
        for _ in range(2):
            for index in range(ROW_COUNT):
                PlantingPlan.objects.create(
                    crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 4, 1),
                    area_usage_sqm=1, project=self.project, season=self.seasons[index],
                    cultivation_type='direct_sowing', growing_method=methods[2 * index],
                )
            PlantingPlan.objects.filter(project=self.project).update(
                harvest_date=date(2026, 6, 1), harvest_end_date=date(2026, 6, 21),
            )
            with self.assertNumQueries(6):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertGreater(len(response.data), 0)

    def test_crops_list_query_count_is_flat_with_growing_methods(self) -> None:
        """Own and offered methods and their windows load once per page (#2912)."""
        url = '/openfarmplanner/api/crops/'
        self._add_growing_methods(self.crops[:1])
        self.assert_list_query_count(url, 20, expected_rows=ROW_COUNT * 2)
        self._add_growing_methods(self.crops[1:])
        with self.assertNumQueries(20):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        with_methods = [row for row in response.data['results'] if row['growing_methods']]
        self.assertEqual(len(with_methods), ROW_COUNT)
        self.assertTrue(all(len(row['effective_growing_methods']) == 2 for row in with_methods))

    def test_planting_plan_site_suitability_uses_joined_bed_and_parcel_ancestry(self) -> None:
        Crop.objects.filter(project=self.project).update(light_requirement=['full_sun'])
        Location.objects.filter(project=self.project).update(light_condition='shade')
        url = '/openfarmplanner/api/planting-plans/'
        for size in (ROW_COUNT, 2 * ROW_COUNT):
            with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
                response = self.client.get(url)
            self.assertEqual(response.status_code, 200, response.data)
            found = [row for row in response.data['results'] if row['site_suitability_findings']]
            self.assertEqual(len(found), size)
            if size == ROW_COUNT:
                for index in range(ROW_COUNT):
                    PlantingPlan.objects.create(
                        crop=self.crops[index], parcel=self.beds[index].field,
                        planting_date=date(2027, 8, 1), project=self.project,
                        season=self.seasons[index],
                    )

    def test_planting_plans_list_query_count_with_harvest_overlaps(self):
        """A follow-up crop in the harvest phase of a full-bed plan on every bed
        must cost the same queries as plans without overlaps."""
        for index in range(ROW_COUNT):
            predecessor = PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 3, 1),
                area_usage_sqm=20, project=self.project, season=self.seasons[index],
            )
            PlantingPlan.objects.filter(pk=predecessor.pk).update(
                harvest_date=date(2027, 5, 1), harvest_end_date=date(2027, 7, 1),
            )
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2027, 6, 1),
                area_usage_sqm=10, project=self.project, season=self.seasons[index],
            )

        with self.assertNumQueries(PLANTING_PLAN_LIST_QUERIES):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), 3 * ROW_COUNT)
        predecessors = [row for row in rows if row['actual_harvest_end_date'] == date(2027, 6, 1)]
        self.assertEqual(len(predecessors), ROW_COUNT)

    def _add_bad_neighbours_on_every_bed(self) -> None:
        """Give every fixture crop a Kultur with a bad neighbour family, and put a
        crop of that family next to it on its bed in the same period."""
        for index in range(ROW_COUNT):
            crop = self.crops[index]
            kultur = crop if not crop.variety else Crop.objects.create(
                name=crop.name, project=self.project, crop_species=crop.crop_species,
            )
            neighbour = self.crops[(index + 1) % ROW_COUNT]
            CropCompanion.objects.create(
                project=self.project, crop=kultur, kind=CropCompanion.KIND_BAD,
                companion_family_id=PLANT_FAMILY_KEYS[(index + 1) % ROW_COUNT],
            )
            PlantingPlan.objects.create(
                crop=neighbour, bed=self.beds[index], planting_date=date(2026, 4, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )

    def test_planting_plans_list_query_count_with_companion_findings(self):
        """Bad neighbours on every bed add a constant cost: the Kultur index and
        the project's bed occupancies, each loaded once per page. A linked
        Kultur shares the species and translations already loaded for its Sorte.
        """
        self._add_bad_neighbours_on_every_bed()

        with self.assertNumQueries(21):
            response = self.client.get('/openfarmplanner/api/planting-plans/')
        self.assertEqual(response.status_code, 200)
        rows = response.data['results']
        self.assertEqual(len(rows), 2 * ROW_COUNT)
        self.assertEqual(sum(1 for row in rows if row['companion_findings']), 2 * ROW_COUNT)

    def test_crop_companions_list_query_count(self):
        """Unpaginated; both crops of a pair come from one join, after the
        membership and project lookups every project-scoped request makes."""
        self._add_bad_neighbours_on_every_bed()
        CropCompanion.objects.create(
            project=self.project, crop=self.crop, companion_crop=self.crops[1],
            kind=CropCompanion.KIND_GOOD, notes={'de': 'Quelle DE', 'en': 'Source EN'},
        )

        with self.assertNumQueries(4):
            response = self.client.get('/openfarmplanner/api/crop-companions/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), ROW_COUNT + 1)
        self.assertTrue(any(item['notes'].get('en') == 'Source EN' for item in response.data))

        for index in range(3):
            CropCompanion.objects.create(
                project=self.project, crop=self.crop, companion_text=f'Extra neighbour {index}',
                kind=CropCompanion.KIND_GOOD,
            )
        with self.assertNumQueries(4):
            larger = self.client.get('/openfarmplanner/api/crop-companions/')
        self.assertEqual(larger.status_code, 200)
        self.assertEqual(len(larger.data), ROW_COUNT + 4)

    def test_young_plant_demand_list_query_count(self):
        """Crop, species translations and the bed/field/location of every plan
        come from one queryset; the general Kulturen the Sorten inherit their
        spacing from are looked up once for the whole list."""
        PlantingPlan.objects.filter(project=self.project).update(
            cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
        )
        self.assert_list_query_count('/openfarmplanner/api/young-plant-demand/', 6)

        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 5, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
                cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
            )
        self.assert_list_query_count(
            '/openfarmplanner/api/young-plant-demand/', 6, expected_rows=2 * ROW_COUNT,
        )

    def test_bed_suggestions_query_count_is_constant_in_bed_count(self):
        """Ranking beds checks every bed in memory against one project-wide bed
        history, and their capacity in one query; the blocking plan's culture
        comes from that history. Extra beds in new fields must not add queries."""
        url = '/openfarmplanner/api/planting-plans/bed-suggestions/'
        params = {'crop_id': self.crops[0].id, 'planting_date': '2026-04-01', 'area_sqm': '1000'}
        for index in range(ROW_COUNT):
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=self.beds[index], planting_date=date(2026, 4, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )

        with CaptureQueriesContext(connection) as before:
            response = self.client.get(url, params)
        self.assertEqual(len(response.data['results']), ROW_COUNT)
        self.assertTrue(all(row['blocking_plan'] for row in response.data['results']))

        for index in range(ROW_COUNT):
            extra_field = Field.objects.create(
                name=f'Extra field {index}', location=self.locations[index], project=self.project,
            )
            extra_bed = Bed.objects.create(
                name=f'Extra bed {index}', field=extra_field, area_sqm=20, project=self.project,
            )
            PlantingPlan.objects.create(
                crop=self.crops[index], bed=extra_bed, planting_date=date(2026, 4, 1),
                area_usage_sqm=5, project=self.project, season=self.seasons[index],
            )
        with CaptureQueriesContext(connection) as after:
            response = self.client.get(url, params)
        self.assertEqual(len(response.data['results']), 2 * ROW_COUNT)
        self.assertEqual(len(after), len(before))

    def test_tasks_list_query_count(self):
        """`planting_plan_name` renders `PlantingPlan.__str__`, which reads the
        plan's crop and growing area."""
        self.assert_list_query_count('/openfarmplanner/api/tasks/', 5)
        Task.objects.bulk_create([
            Task(title=f'Extra task {index}', project=self.project,
                 planting_plan_id=task.planting_plan_id, season_id=task.season_id,
                 crop_id=task.crop_id, assigned_to=self.user)
            for index, task in enumerate(Task.objects.filter(project=self.project))
        ])
        self.assert_list_query_count('/openfarmplanner/api/tasks/', 5, 2 * ROW_COUNT)
        for index in range(ROW_COUNT):
            orchard = PlantingPlan.objects.create(
                project=self.project, crop=self.crops[index], parcel=self.field,
                season=self.seasons[index],
            )
            Task.objects.create(
                title=f'Orchard task {index}', project=self.project,
                planting_plan=orchard, season=self.seasons[index],
            )
            direct = PlantingPlan.objects.create(
                project=self.project, crop=self.crops[index], site=self.location,
                season=self.seasons[index], individual_count=1,
            )
            Task.objects.create(
                title=f'Site task {index}', project=self.project,
                planting_plan=direct, season=self.seasons[index],
            )
        self.assert_list_query_count('/openfarmplanner/api/tasks/', 5, 4 * ROW_COUNT)
        from django.utils import timezone

        Task.objects.create(
            project=self.project, title='Hidden generated identity',
            source_key='plan:999:event:sowing', origin='automatic', deleted_at=timezone.now(),
        )
        self.assert_list_query_count('/openfarmplanner/api/tasks/', 5, 4 * ROW_COUNT)


    def test_task_templates_list_query_count(self) -> None:
        from farm.models import CropTaskTemplate

        for index in range(ROW_COUNT):
            CropTaskTemplate.objects.create(
                project=self.project, crop=Crop.objects.filter(project=self.project).first(),
                title=f'Template {index}', reference_event='planting',
            )
        self.assert_list_query_count('/openfarmplanner/api/crop-task-templates/', 5)
        CropTaskTemplate.objects.bulk_create([
            CropTaskTemplate(project=self.project, crop_id=row.crop_id,
                             title=f'Extra {row.pk}', reference_event='sowing')
            for row in CropTaskTemplate.objects.filter(project=self.project)
        ])
        self.assert_list_query_count('/openfarmplanner/api/crop-task-templates/', 5, 2 * ROW_COUNT)

    def test_public_crops_list_query_count(self):
        """Species translations, description translations, the species status
        behind `crop_species_status` and the active project's imported copies
        are all resolved for the whole page rather than per row.

        The last query is the general-crop index `project_import_status.
        is_up_to_date` compares through: one per page, not one per imported
        copy, and only when a copy is actually behind its library entry (which
        every copy in this fixture is). `crop_family_display_name` adds the
        plant-family list once per page (families plus translations), and the
        variety trade names behind `variety_display`/`trade_names` are one
        prefetch per page."""
        # +1: page-wide flagged species-group index.
        self.assert_list_query_count('/openfarmplanner/api/public-crops/', 13)

    def test_public_crops_list_carries_the_species_scientific_name(self):
        """The derived fallback reads the already joined species: no extra query."""
        response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual(response.status_code, 200)
        rows = [row for row in response.data['results'] if row['crop_species']]
        self.assertTrue(rows)
        for row in rows:
            self.assertTrue(row['crop_species_scientific_name'].startswith('Queryus species'))

    def _token_list_query_count(self, url: str) -> int:
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project,
            name='Query count token', scope=ProjectApiToken.SCOPE_READ,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        with CaptureQueriesContext(connection) as queries:
            response = client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data['results']), len(self.seasons))
        return len(queries)

    def test_seasons_list_query_count_is_constant_for_tokens(self):
        """Token reads of `/seasons/` (#2693) cost the same however many seasons exist."""
        before = self._token_list_query_count('/openfarmplanner/api/seasons/')
        for index in range(ROW_COUNT):
            self.seasons.append(Season.objects.create(
                project=self.project,
                start_date=date(2040 + index, 1, 1), end_date=date(2040 + index, 12, 31),
            ))

        self.assertEqual(self._token_list_query_count('/openfarmplanner/api/seasons/'), before)

    def test_public_crops_list_query_count_is_constant_for_tokens(self):
        """Token reads of the library (#2693) keep the session list's per-page cost."""
        url = '/openfarmplanner/api/public-crops/'
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project,
            name='Library token', scope=ProjectApiToken.SCOPE_READ,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        client.get(url)  # the first request of a token also records its last use

        def count() -> tuple[int, int]:
            with CaptureQueriesContext(connection) as queries:
                response = client.get(url)
            self.assertEqual(response.status_code, 200)
            return len(queries), len(response.data['results'])

        before, rows = count()
        for index in range(ROW_COUNT):
            PublicCrop.objects.create(
                name=f'Extra public crop {index}', variety='Sorte',
                status=PublicCrop.STATUS_PUBLISHED, created_by=self.user,
            )
        after, more_rows = count()

        self.assertEqual(more_rows, rows + ROW_COUNT)
        self.assertEqual(after, before)

    def test_projects_list_query_count(self):
        self.assert_list_query_count('/openfarmplanner/api/projects/', 4, expected_rows=1)

    def test_seasons_list_query_count(self):
        """`planting_plan_count` is a page-wide annotation, not a per-row lookup."""
        self.assert_list_query_count('/openfarmplanner/api/seasons/', 5)

    def test_crop_species_list_query_count(self):
        """The strongest N+1 guard here: the official species catalogue is
        seeded by a data migration, so this list serves a *full* page rather
        than the handful of fixture rows above. Every row renders its whole
        `translations` list and resolves `display_name` through
        `localized_name`; without the viewset's `prefetch_related` that is
        three queries per species, so a regression would show up as roughly
        `3 * PAGE_SIZE` here instead of a constant."""
        # +1: page-wide flagged species-group index.
        # +1: the species a committed merge or swap retired, once per request (#2762).
        self.assert_list_query_count(
            '/openfarmplanner/api/crop-species/', 11, expected_rows=PAGE_SIZE,
        )

    def test_crop_species_list_query_count_with_flagged_groups(self):
        """Flagged species groups load member counts and group translations
        once per page rather than per serialized species."""
        CropSpecies.objects.create(
            name='A-Group Tomato',
            scientific_name='Solanum testgroupus',
            status=CropSpecies.STATUS_PUBLISHED,
            is_species_group=True,
        )
        CropSpecies.objects.create(
            name='A-Group Cherry Tomato',
            scientific_name='Solanum testgroupus var. cerasiforme',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        # +4 over the zero-group path: the published binomial members, the group
        # translations, and the member species with their translations for the
        # member names, still O(1) across PAGE_SIZE.
        self.assert_list_query_count(
            '/openfarmplanner/api/crop-species/', 15, expected_rows=PAGE_SIZE,
        )

    def test_species_group_member_names_cost_the_same_for_more_groups_and_members(self):
        def add_group(genus: str) -> None:
            CropSpecies.objects.create(
                name=f'A-Group {genus}', scientific_name=f'{genus} testus', is_species_group=True,
            )
            for index in range(ROW_COUNT):
                member = CropSpecies.objects.create(
                    name=f'A-Member {genus} {index}',
                    scientific_name=f'{genus} testus var. number{index}',
                )
                CropSpeciesTranslation.objects.create(
                    species=member, language_code='de', common_name=f'{genus} Sorte {index}',
                )

        url = '/openfarmplanner/api/crop-species/?is_species_group=true'
        add_group('Alphagenus')
        self.client.get(url)  # Warm the connection's one-off JSON support probe.
        with CaptureQueriesContext(connection) as baseline:
            self.client.get(url)
        add_group('Betagenus')
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        counts = [len(row['species_group']['member_names']) for row in response.data['results']]
        self.assertEqual(counts, [ROW_COUNT, ROW_COUNT])

    def test_crop_species_list_query_count_includes_proposals(self):
        """A moderator sees proposed rows too, which additionally resolve
        `proposed_by` / `reviewed_by` and their public profiles. Those are
        `select_related`, so a full page still costs a constant number.

        It is *lower* than the anonymous count above rather than higher: the
        non-moderator path filters through `public_species_mapping_targets`,
        whose extra lookups the moderator path skips."""
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])

        # +1: page-wide flagged species-group index.
        # +1: the retired species, once per request (#2762).
        self.assert_list_query_count(
            '/openfarmplanner/api/crop-species/?include_proposed=1', 9,
            expected_rows=PAGE_SIZE,
        )

    def _retire_species(self, count: int) -> list[CropSpecies]:
        """Species a committed swap retired (#2762), each into a fresh output."""
        from farm.models import CropSpeciesChange

        offset = CropSpecies.objects.filter(name__startswith='Retired source').count()
        retired = []
        for index in range(offset, offset + count):
            source = CropSpecies.objects.create(name=f'Retired source {index}')
            target = CropSpecies.objects.create(name=f'Retired target {index}')
            change = CropSpeciesChange.objects.create(
                change_type=CropSpeciesChange.TYPE_SWAP,
                status=CropSpeciesChange.STATUS_COMMITTED,
                committed_at=timezone.now(),
            )
            change.input_species.set([source])
            change.output_species.set([target])
            retired.append(source)
        return retired

    def test_crop_species_list_hides_retired_species_at_a_constant_cost(self):
        """Retired species (#2762) are left out with one query per request, however
        many committed merges and swaps exist; a full page stays a full page."""
        url = '/openfarmplanner/api/crop-species/?page_size=1000'
        retired = self._retire_species(ROW_COUNT)
        self.client.get(url)  # Warm the connection's one-off JSON support probe.
        with CaptureQueriesContext(connection) as baseline:
            self.client.get(url)
        retired += self._retire_species(ROW_COUNT)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        listed = {row['id'] for row in response.data['results']}
        self.assertTrue(listed)
        self.assertFalse(listed & {species.pk for species in retired})
        self.assertFalse(any(row['is_retired'] for row in response.data['results']))

    def test_crop_species_list_flags_retired_species_for_moderators(self):
        """A moderator's `include_retired` list flags each retired row from the same
        per-request set: the count does not grow with the retired rows on the page."""
        grant_public_library_moderator_access(self.user)
        url = '/openfarmplanner/api/crop-species/?include_retired=1&q=Retired source'
        self._retire_species(ROW_COUNT)
        self.client.get(url)  # Warm the connection's one-off JSON support probe.
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(sum(row['is_retired'] for row in first.data['results']), ROW_COUNT)
        self._retire_species(ROW_COUNT)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(
            sum(row['is_retired'] for row in response.data['results']), 2 * ROW_COUNT,
        )

    def test_crop_library_list_query_count(self):
        """The public crop library list serves published entries with their
        species translations and variety trade names resolved for the whole page."""
        # +2: the plant-family list behind `crop_family_display_name`, once per page.
        # +1: page-wide flagged species-group index.
        self.assert_list_query_count('/openfarmplanner/api/crop-library/', 12)

    def test_crop_library_list_query_count_is_flat_for_behind_kultur_copies(self):
        """`is_up_to_date` compares a pristine copy that is behind its entry
        field by field, a Kultur's neighbours included: the project's relations
        are loaded once for the page (one query), next to the Kultur index."""
        for index, public_crop in enumerate(self.public_crops):
            PublicCrop.objects.filter(pk=public_crop.pk).update(variety='', version=2, companions=[{
                'species': None, 'species_name': '', 'family': 'Brassicaceae',
                'kind': 'good', 'reason': 'other', 'note': '', 'notes': {'fr': 'Source FR'},
            }])
            copy = Crop.objects.get(project=self.project, source_public_crop=public_crop)
            Crop.objects.filter(pk=copy.pk).update(variety='', source_public_version=1)
            CropCompanion.objects.create(
                project=self.project, crop_id=copy.pk, companion_text=f'Neighbour {index}', kind='bad',
            )
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        # +1: the versions the copies were last synced with (#3232).
        with self.assertNumQueries(15):
            response = self.client.get('/openfarmplanner/api/public-crops/')
        self.assertEqual(response.status_code, 200)
        statuses = [row['project_import_status'] for row in response.data['results']]
        self.assertEqual(len(statuses), ROW_COUNT)
        self.assertTrue(all(status and status['is_up_to_date'] is False for status in statuses))

    def test_moderator_requests_list_query_count(self):
        """Each request resolves the requesting and reviewing user plus both
        public profiles; all four are `select_related`."""
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])
        for index in range(ROW_COUNT):
            requester = User.objects.create_user(
                username=f'moderator-candidate-{index}',
                email=f'moderator-candidate-{index}@example.com',
                password='pw',
            )
            PublicLibraryModeratorRequest.objects.create(
                user=requester, reviewed_by=self.user, motivation=f'Request {index}',
            )

        self.assert_list_query_count(
            '/openfarmplanner/api/public-library/moderator-requests/', 4,
        )

    def test_moderator_and_role_record_list_query_counts(self):
        """Moderators, invitations and records resolve their accounts and public
        profiles with the page, not row by row (#2923)."""
        self.user.is_staff = True
        self.user.save(update_fields=['is_staff'])

        def add_rows(prefix: str) -> None:
            for index in range(ROW_COUNT):
                people = [
                    User.objects.create_user(
                        username=f'{prefix}-{role}-{index}',
                        email=f'{prefix}-{role}-{index}@example.com',
                        password='pw',
                        is_active=True,
                    )
                    for role in ('moderator', 'invitee')
                ]
                grant_public_library_moderator_access(people[0])
                PublicLibraryModeratorInvitation.objects.create(
                    user=people[1], invited_by=self.user,
                )
                PublicLibraryModeratorRoleEvent.objects.create(
                    user=people[1], actor=self.user,
                    action=PublicLibraryModeratorRoleEvent.ACTION_INVITED,
                )

        urls = (
            '/openfarmplanner/api/public-library/moderators/',
            '/openfarmplanner/api/public-library/moderator-role-events/',
        )
        add_rows('first')
        baselines = {}
        for url in urls:
            self.client.get(url)
            with CaptureQueriesContext(connection) as captured:
                self.assertEqual(self.client.get(url).status_code, 200)
            baselines[url] = len(captured)
        add_rows('second')
        for url in urls:
            with self.subTest(url=url), self.assertNumQueries(baselines[url]):
                self.client.get(url)

    def _create_queued_proposals(self, *, status: str = 'pending') -> list:
        """ROW_COUNT proposals, each on its own species with translations and
        with a moderator question answered by its contributor (#2753)."""
        grant_public_library_moderator_access(self.user)
        proposals = []
        for index in range(ROW_COUNT):
            # One species with translations per row: the localized names (#2757)
            # must come from one prefetch, not a query per row.
            species = CropSpecies.objects.create(
                name=f'Queued species {index}', status=CropSpecies.STATUS_PUBLISHED,
            )
            for code in ('de', 'nl', 'en'):
                CropSpeciesTranslation.objects.create(
                    species=species, language_code=code, common_name=f'{code} {index}',
                )
            entry = PublicCrop.objects.create(
                name=f'Queued crop {index}',
                variety=f'Sorte {index}',
                status='published',
                crop_species=species,
                original_language_code='nl',
                created_by=self.user,
                version=1,
            )
            proposer = User.objects.create_user(
                username=f'queue-proposer-{index}',
                email=f'queue-proposer-{index}@example.com',
                password='pw',
            )
            proposal = PublicCropChangeProposal.objects.create(
                public_crop=entry,
                proposed_by=proposer,
                summary=f'Proposal {index}',
                proposed_data={'notes': f'note {index}'},
                status=status,
                **edit_proposal_base(entry, ['notes']),
            )
            # The thread state per row (#2753) must come from annotations.
            for role, author in (
                (PublicCropChangeProposalMessage.ROLE_MODERATOR, self.user),
                (PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR, proposer),
            ):
                PublicCropChangeProposalMessage.objects.create(
                    proposal=proposal, author=author, author_role=role, body=f'{role} {index}',
                )
            # The AI suggestion marker (#2751) is joined into the list query.
            PublicCropModerationSuggestion.objects.create(
                proposal=proposal,
                recommendation='approve',
                reason=f'Reason {index}',
                proposal_revision=proposal.revision,
                entry_version=entry.version,
                connection_kind=PublicCropModerationSuggestion.CONNECTION_MCP,
                connection_name='Claude',
                submitted_at=timezone.now(),
            )
            proposals.append(proposal)
        return proposals

    def test_pending_change_proposals_list_query_count(self):
        """Each pending proposal resolves its public crop plus the proposing
        and reviewing users and their public profiles; all are
        `select_related`, so the count must not grow with ROW_COUNT.

        Two queries above the other list endpoints here: this one gates on
        `is_public_library_moderator`, which reads the user's permissions.
        That pair is per-request, not per-row. The entry version and base
        status a moderator reviews (#2414) read only the selected row. The
        localized names (#2757) add the moderator's language setting
        (per-request) and one species-translations prefetch. The message
        thread state (#2753) is annotated on the list query itself, and the
        AI suggestion marker (#2751) is joined into it.
        """
        self._create_queued_proposals()
        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/pending-change-proposals/', 8,
        )
        response = self.client.get('/openfarmplanner/api/public-crops/pending-change-proposals/')
        self.assertTrue(all(
            item['ai_suggestion'] == {
                'recommendation': 'approve', 'outdated': False, 'partial': False,
            }
            for item in response.data['results']
        ))

    def test_change_packages_list_query_count(self):
        """Packages of prepared changes (#2931) carry their pending changes,
        serialized like the pending list, plus the preparer's label and the
        pending and confirmed counts: one package query, one prefetch of the
        changes with their relations and translations; flat in the number of
        packages and changes."""
        proposals = self._create_queued_proposals()
        for index, proposal in enumerate(proposals):
            package = PublicCropChangePackage.objects.create(
                prepared_by=proposal.proposed_by, token_name=f'Token {index}',
                token_prefix=f'ofp_{index}',
            )
            proposal.package = package
            proposal.save(update_fields=['package'])
        self.assert_list_query_count('/openfarmplanner/api/public-crops/change-packages/', 8)

    def test_new_replies_queue_list_query_count(self):
        """The "New replies" view (#2753) lists contributions of any status
        whose latest message is an unhandled reply. One query above the
        pending list: the per-request count of decided contributions the
        moderation badge adds to the pending count."""
        self._create_queued_proposals(status=PublicCropChangeProposal.STATUS_REJECTED)
        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/pending-change-proposals/?status=new_replies', 9,
        )

    def test_public_crop_moderation_queue_list_query_count(self):
        """Read-only moderation queue list (#2503) resolves entry, species,
        contributor public profile + trust profile, reviewer profile, and
        `available_actions` in a constant number of queries per page."""
        grant_public_library_moderator_access(self.user)
        self._create_moderation_queue_rows(range(ROW_COUNT))

        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/moderation-queue/', 9,
        )

    def _create_moderation_queue_rows(self, indexes: range) -> None:
        species, _created = CropSpecies.objects.get_or_create(
            name='ModQueue species', defaults={'status': CropSpecies.STATUS_PUBLISHED},
        )
        for index in indexes:
            entry = PublicCrop.objects.create(
                name=f'ModQueue crop {index}',
                variety=f'Sorte {index}',
                status='published',
                crop_species=species,
                created_by=self.user,
                version=1,
            )
            proposer = User.objects.create_user(
                username=f'modqueue-proposer-{index}',
                email=f'modqueue-proposer-{index}@example.com',
                password='pw',
            )
            PublicCropChangeProposal.objects.create(
                public_crop=entry,
                proposed_by=proposer,
                summary=f'ModQueue proposal {index}',
                proposed_data={'notes': f'note {index}'},
                **edit_proposal_base(entry, ['notes']),
            )

    def test_moderation_queue_with_old_growth_durations_query_count_is_flat(self) -> None:
        """Contributions from before #3500 are upgraded when read, for the whole page at once."""
        grant_public_library_moderator_access(self.user)
        url = '/openfarmplanner/api/public-crops/moderation-queue/'

        def count(rows: range) -> int:
            self._create_moderation_queue_rows(rows)
            PublicCropChangeProposal.objects.update(proposed_data={'growth_duration_days': 70})
            self.client.get(url)  # one-off lookups of the first request
            with CaptureQueriesContext(connection) as queries:
                response = self.client.get(url)
            self.assertEqual(len(response.data['results']), rows.stop)
            return len(queries)

        self.assertEqual(count(range(1)), count(range(1, ROW_COUNT)))

    def test_several_pending_edits_of_one_entry_keep_constant_query_counts(self):
        """Every other pending edit of the entry is a merge candidate (#2936):
        the detail and the bulk preview cost the same with 2 and with 14."""
        grant_public_library_moderator_access(self.user)
        entry = PublicCrop.objects.create(
            name='Shared entry', status='published', created_by=self.user, version=1,
            crop_species=CropSpecies.objects.create(
                name='Shared species', status=CropSpecies.STATUS_PUBLISHED,
            ),
        )

        def add_edits(indexes: range) -> list[int]:
            return [
                PublicCropChangeProposal.objects.create(
                    public_crop=entry,
                    proposed_by=User.objects.create_user(username=f'shared-{index}', password='pw'),
                    summary=f'Edit {index}',
                    proposed_data={'notes': f'note {index}'},
                    **edit_proposal_base(entry, ['notes']),
                ).pk
                for index in indexes
            ]

        first = add_edits(range(3))[0]
        detail = f'/openfarmplanner/api/public-crops/moderation-queue/{first}/'
        preview = (
            f'/openfarmplanner/api/public-crops/pending-change-proposals/bulk-review/?ids={first}'
        )
        self.client.get(detail)  # one-off lookups of the first request

        def counts() -> tuple[int, int, int, int]:
            with CaptureQueriesContext(connection) as detail_queries:
                detail_response = self.client.get(detail)
            with CaptureQueriesContext(connection) as preview_queries:
                preview_response = self.client.get(preview)
            self.assertEqual(detail_response.status_code, 200)
            self.assertEqual(preview_response.status_code, 200)
            review = preview_response.data['results'][0]['review']
            return (
                len(detail_response.data['merge_candidates']), len(review['merge_candidates']),
                len(detail_queries), len(preview_queries),
            )

        two = counts()
        add_edits(range(3, 15))
        fourteen = counts()

        self.assertEqual((two[:2], fourteen[:2]), ((2, 2), (14, 14)))
        self.assertEqual(fourteen[2:], two[2:])

    def test_public_crop_moderation_queue_token_list_query_count_is_constant(self):
        """The minimized list for a moderator's token (#2750) labels contributors from
        the joined proposal row: no query per contributor however many rows exist."""
        grant_public_library_moderator_access(self.user)
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Moderation token',
            scope=ProjectApiToken.SCOPE_READ, library_moderation_read=True,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        url = '/openfarmplanner/api/public-crops/moderation-queue/'
        self._create_moderation_queue_rows(range(ROW_COUNT))
        client.get(url)  # the first request of a token also records its last use

        def count() -> tuple[int, int]:
            with CaptureQueriesContext(connection) as queries:
                response = client.get(url)
            self.assertEqual(response.status_code, 200)
            return len(queries), len(response.data['results'])

        before, rows = count()
        self._create_moderation_queue_rows(range(ROW_COUNT, 2 * ROW_COUNT))
        after, more_rows = count()

        self.assertEqual((rows, more_rows), (ROW_COUNT, 2 * ROW_COUNT))
        self.assertEqual(after, before)

    def test_crop_species_change_list_query_count(self):
        """Crop species changes (#2762): the page count and rows (acting users
        and their public profiles joined), input and output species with their
        translations (four prefetches), per-action entry counts from one
        aggregate and the moderator's language setting, plus the request's two
        savepoints. Nothing grows with the number of changes."""
        from farm.services.crop_species_changes import create_species_change

        grant_public_library_moderator_access(self.user)
        for index in range(ROW_COUNT):
            source = CropSpecies.objects.create(name=f'Change source {index}')
            targets = [
                CropSpecies.objects.create(name=f'Change target {index}-{part}')
                for part in range(2)
            ]
            for species in (source, *targets):
                CropSpeciesTranslation.objects.create(
                    species=species, language_code='en', common_name=species.name,
                )
            PublicCrop.objects.create(
                name=source.name, variety='', status='published', crop_species=source,
            )
            create_species_change(
                user=self.user, change_type='split',
                input_species_ids=[source.pk], output_species_ids=[t.pk for t in targets],
            )

        self.assert_list_query_count('/openfarmplanner/api/public-crops/species-changes/', 10)

    def _add_species_review_crops(self, offset: int) -> None:
        """Linked crops whose library entry the library moved to another species."""
        for index in range(offset, offset + ROW_COUNT):
            source, target = (
                CropSpecies.objects.create(name=f'Review {part} {index}')
                for part in ('source', 'target')
            )
            CropSpeciesTranslation.objects.create(
                species=target, language_code='en', common_name=target.name,
            )
            PublicCrop.objects.create(
                name=target.name, variety='', status='published', crop_species=target,
            )
            entry = PublicCrop.objects.create(
                name=target.name, variety=f'Moved {index}', status='published',
                crop_species=target,
            )
            PublicCropRevision.objects.create(
                public_crop=entry, version=2, snapshot={},
                action=PublicCropRevision.ACTION_SPECIES_RELINKED,
                changed_fields=[
                    {'field': 'crop_species', 'old_value': source.pk, 'new_value': target.pk},
                ],
            )
            Crop.objects.create(
                project=self.project, name=source.name, variety=f'Moved {index}',
                crop_species=source, source_public_crop=entry, source_public_version=1,
            )

    def test_crop_species_review_query_count_is_flat(self):
        """The project's crop species review (#2762): the review candidates, their entries'
        revisions and committed change rows (with the change outputs), the project's crops,
        its general crop index, the option species with their translations and the
        library's general entries, plus the session lookups. More rows cost nothing."""
        url = '/openfarmplanner/api/crops/library-species-review/'
        self._add_species_review_crops(0)
        self.client.get(url)  # Warm the connection's one-off JSON support probe.
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        self.assertEqual(len(first.data['items']), ROW_COUNT)
        self._add_species_review_crops(ROW_COUNT)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(len(response.data['items']), ROW_COUNT * 2)
        self.assertTrue(all(item['options'] for item in response.data['items']))

    def test_crops_list_query_count_is_flat_for_species_review(self):
        """The crop list's `library_species_review` flag resolves the review once per page:
        three queries on top of the 19 of `test_crops_list_query_count` (the review
        candidates, their entries' revisions and committed change rows)."""
        url = '/openfarmplanner/api/crops/'
        self._add_species_review_crops(0)
        # Warm the connection's one-off JSON support probe outside the budget.
        first = self.client.get(url)
        self.assertTrue(any(row['library_species_review'] for row in first.data['results']))
        rows = len(first.data['results'])
        self.assert_list_query_count(url, 22, expected_rows=rows)
        self._add_species_review_crops(ROW_COUNT)
        self.assert_list_query_count(url, 22, expected_rows=rows + ROW_COUNT)

    def _add_withdrawn_entries(self, offset: int, *, retire_outputs: bool = False) -> None:
        """Entries a committed split withdrew (#2762), each linked from a project crop.

        With ``retire_outputs`` a later committed swap retired each output into a
        species of its own, so every pointer follows a chain.
        """
        from farm.models import CropSpeciesChange, CropSpeciesChangeEntry

        for index in range(offset, offset + ROW_COUNT):
            source = CropSpecies.objects.create(name=f'Pointer source {index}')
            outputs = [
                CropSpecies.objects.create(name=f'Pointer output {index}-{part}')
                for part in range(2)
            ]
            for species in outputs:
                CropSpeciesTranslation.objects.create(
                    species=species, language_code='en', common_name=species.name,
                )
                PublicCrop.objects.create(
                    name=species.name, variety='', status='published', crop_species=species,
                )
            entry = PublicCrop.objects.create(
                name=source.name, variety='', crop_species=source,
                status=PublicCrop.STATUS_REMOVED,
                removal_reason=PublicCrop.REMOVAL_REASON_SPECIES_CHANGE,
            )
            change = CropSpeciesChange.objects.create(
                change_type=CropSpeciesChange.TYPE_SPLIT,
                status=CropSpeciesChange.STATUS_COMMITTED,
                committed_at=timezone.now(),
            )
            change.input_species.set([source])
            change.output_species.set(outputs)
            CropSpeciesChangeEntry.objects.create(
                change=change, public_crop=entry,
                action=CropSpeciesChangeEntry.ACTION_WITHDRAW, before_species=source,
            )
            for species in outputs if retire_outputs else ():
                successor = CropSpecies.objects.create(name=f'{species.name} successor')
                swap = CropSpeciesChange.objects.create(
                    change_type=CropSpeciesChange.TYPE_SWAP,
                    status=CropSpeciesChange.STATUS_COMMITTED,
                    committed_at=timezone.now(),
                )
                swap.input_species.set([species])
                swap.output_species.set([successor])
            Crop.objects.create(
                project=self.project, name=source.name, crop_species=source,
                source_public_crop=entry, source_public_version=1,
            )

    def _assert_flat_with_withdrawn_entries(
        self, url: str, field: str, *, retire_outputs: bool = False,
    ) -> None:
        self._add_withdrawn_entries(0, retire_outputs=retire_outputs)
        self.client.get(url)  # Warm the connection's one-off JSON support probe.
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url)
        pointers = [row[field] for row in first.data['results'] if row[field]]
        self.assertEqual(len(pointers), ROW_COUNT)
        self.assertTrue(all(len(pointer['successors']) == 2 for pointer in pointers))
        self._add_withdrawn_entries(ROW_COUNT, retire_outputs=retire_outputs)
        with self.assertNumQueries(len(baseline)):
            response = self.client.get(url)
        self.assertEqual(
            len([row for row in response.data['results'] if row[field]]), 2 * ROW_COUNT,
        )

    def test_removed_public_crops_list_resolves_successor_pointers_once(self):
        """`replaced_by` (#2762) costs the same few queries per page (withdrawing change
        rows with their changes and outputs, the committed merges and swaps that may
        have retired an output, the successor species with their translations, and
        their general entries), however many removed entries the page holds."""
        grant_public_library_moderator_access(self.user)
        self._assert_flat_with_withdrawn_entries(
            '/openfarmplanner/api/public-crops/?status=removed', 'replaced_by',
        )

    def test_successor_pointers_follow_retired_outputs_at_a_constant_cost(self):
        """Following outputs a later swap retired (#2762) reads every committed merge
        and swap once per page, not per pointer or per chain link."""
        grant_public_library_moderator_access(self.user)
        self._assert_flat_with_withdrawn_entries(
            '/openfarmplanner/api/public-crops/?status=removed', 'replaced_by',
            retire_outputs=True,
        )

    def test_crops_list_resolves_successor_pointers_once(self):
        """`source_public_crop_replaced_by` (#2762) resolves every linked withdrawn
        entry of the page in one go: the count does not grow with the rows."""
        self._assert_flat_with_withdrawn_entries(
            '/openfarmplanner/api/crops/', 'source_public_crop_replaced_by',
        )

    def test_crop_species_change_token_list_query_count_is_constant(self):
        """A moderator's direct-edit token lists crop species changes (#2762) at the
        session list's per-page cost: nothing grows with the number of changes."""
        from farm.services.crop_species_changes import create_species_change

        grant_public_library_moderator_access(self.user)
        _token, raw = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='Species change token',
            scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=True,
            expires_at=timezone.now() + timedelta(days=7),
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        url = '/openfarmplanner/api/public-crops/species-changes/'

        def add_changes(offset: int) -> None:
            for index in range(offset, offset + ROW_COUNT):
                source = CropSpecies.objects.create(name=f'Token change source {index}')
                targets = [
                    CropSpecies.objects.create(name=f'Token change target {index}-{part}')
                    for part in range(2)
                ]
                PublicCrop.objects.create(
                    name=source.name, variety='', status='published', crop_species=source,
                )
                create_species_change(
                    user=self.user, change_type='split',
                    input_species_ids=[source.pk], output_species_ids=[t.pk for t in targets],
                )

        def count() -> tuple[int, int]:
            with CaptureQueriesContext(connection) as queries:
                response = client.get(url)
            self.assertEqual(response.status_code, 200)
            return len(queries), len(response.data['results'])

        add_changes(0)
        client.get(url)  # the first request of a token also records its last use
        before, rows = count()
        add_changes(ROW_COUNT)
        after, more_rows = count()

        self.assertEqual((rows, more_rows), (ROW_COUNT, 2 * ROW_COUNT))
        self.assertEqual(after, before)

    def test_bulk_approval_preview_loads_species_translations_once(self):
        """Type-name matches (#2714) read the species translations of all
        proposals from one prefetch, however many proposals match."""
        from farm.services.public_crop_proposal_bulk import preview_bulk_approval

        species = CropSpecies.objects.create(
            name='TypeName species', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=species, language_code='en', common_name='Typename', synonyms=['Alias'],
        )

        def proposal_ids(count: int) -> list[int]:
            ids = []
            for index in range(count):
                draft = PublicCrop.objects.create(
                    name=species.name, variety='Alias', status=PublicCrop.STATUS_DRAFT,
                    crop_species=species, created_by=self.user, version=1,
                )
                ids.append(PublicCropChangeProposal.objects.create(
                    public_crop=draft, proposed_by=self.user,
                    kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
                    summary=f'TypeName proposal {index}', proposed_data={},
                ).pk)
            return ids

        def translation_queries(ids: list[int]) -> int:
            with CaptureQueriesContext(connection) as queries:
                previews = preview_bulk_approval(ids)
            self.assertTrue(all(
                item.review and item.review.type_name_match['source'] == 'synonym'
                and item.review.type_name_species['translations'] == {'en': 'Typename'}
                for item in previews
            ))
            return sum(
                'crops_cropspeciestranslation' in query['sql'] for query in queries.captured_queries
            )

        two = translation_queries(proposal_ids(2))
        four = translation_queries(proposal_ids(4))
        self.assertEqual(two, four)
        self.assertEqual(four, 1)

    def _create_variety_parent_proposals(self, count: int, *, prefix: str) -> list[int]:
        ids: list[int] = []
        for index in range(count):
            species = CropSpecies.objects.create(
                name=f'{prefix} species {index}', status=CropSpecies.STATUS_PUBLISHED,
            )
            parent_entry = PublicCrop.objects.create(
                name=species.name,
                variety='',
                status=PublicCrop.STATUS_PUBLISHED,
                crop_species=species,
                created_by=self.user,
                version=1,
            )
            parent = Crop.objects.create(
                project=self.project,
                name=species.name,
                crop_species=species,
                source_public_crop=parent_entry,
                source_public_version=parent_entry.version,
                growth_duration_days=50,
                harvest_duration_days=20,
            )
            source_variety = Crop.objects.create(
                project=self.project,
                name=species.name,
                variety=f'{prefix} Sorte {index}',
                crop_species=species,
                growth_duration_days=45,
                harvest_duration_days=15,
            )
            draft = PublicCrop.objects.create(
                name=species.name,
                variety=source_variety.variety,
                status=PublicCrop.STATUS_DRAFT,
                crop_species=species,
                created_by=self.user,
                version=1,
                growth_duration_days=45,
                harvest_duration_days=15,
            )
            proposal = PublicCropChangeProposal.objects.create(
                public_crop=draft,
                proposed_by=self.user,
                kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
                summary=f'{prefix} variety {index}',
                proposed_data={
                    '_source_crop_id': source_variety.pk,
                    '_source_updated_at': source_variety.updated_at.isoformat(),
                    '_publish_as_general': False,
                    '_variety_parent': {
                        'crop_id': parent.pk,
                        'public_crop_id': parent_entry.pk,
                        'already_linked': True,
                        'expected_updated_at': parent.updated_at.isoformat(),
                        'base_version': parent_entry.version,
                        'pull_fields': [],
                        'pin_fields': [],
                    },
                },
            )
            if index % 2 == 1:
                PublicCrop.objects.filter(pk=parent_entry.pk).update(
                    status=PublicCrop.STATUS_WITHDRAWN,
                )
            ids.append(proposal.pk)
        return ids

    def test_pending_change_proposals_list_query_count_with_variety_parents(self):
        """Pending new-variety proposals with linked/stale parents keep the queue list
        at a constant query count."""
        grant_public_library_moderator_access(self.user)
        self._create_variety_parent_proposals(ROW_COUNT, prefix='QueueVar')
        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/pending-change-proposals/', 8,
        )

    def test_bulk_approval_preview_loads_variety_parents_in_constant_queries(self):
        """Bulk preview (#2846) checks variety parents from one batch preload so the
        crop and membership query counts stay constant as pending varieties grow."""
        from farm.services.public_crop_proposal_bulk import preview_bulk_approval

        def parent_check_queries(ids: list[int]) -> tuple[int, int]:
            with CaptureQueriesContext(connection) as queries:
                previews = preview_bulk_approval(ids)
            for idx, item in enumerate(previews):
                expected_status = 'parent_changed' if idx % 2 == 1 else 'approvable'
                expected_blocker = 'parent_changed' if idx % 2 == 1 else None
                self.assertIsNotNone(item.review)
                self.assertEqual(item.review.status, expected_status)
                self.assertEqual(item.blocker, expected_blocker)
            crop_queries = sum(
                '"farm_crop"' in query['sql'] or '`farm_crop`' in query['sql']
                for query in queries.captured_queries
            )
            membership_queries = sum(
                'farm_projectmembership' in query['sql']
                for query in queries.captured_queries
            )
            return crop_queries, membership_queries

        two = parent_check_queries(self._create_variety_parent_proposals(2, prefix='BulkTwo'))
        four = parent_check_queries(self._create_variety_parent_proposals(4, prefix='BulkFour'))
        self.assertEqual(two, four)
        self.assertEqual(four, (2, 1))

    @override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
    def test_live_contribution_feed_list_query_count(self):
        """The recent-live feed (#2419) resolves entry, species, the contributor's
        public and trust profiles, who saw or reverted it, its reviewed half
        and the entry's open reports in constant queries."""
        grant_public_library_moderator_access(self.user)
        species = CropSpecies.objects.create(
            name='LiveFeed species', status=CropSpecies.STATUS_PUBLISHED,
        )
        for index in range(ROW_COUNT):
            entry = PublicCrop.objects.create(
                name=f'LiveFeed crop {index}', variety=f'Sorte {index}', status='published',
                crop_species=species, created_by=self.user, version=2,
            )
            author = User.objects.create_user(
                username=f'livefeed-author-{index}', email=f'livefeed-{index}@example.com',
                password='pw',
            )
            AccountTrustProfile.objects.create(user=author)
            PublicProfile.objects.create(user=author, public_display_name=f'Live author {index}')
            pending = PublicCropChangeProposal.objects.create(
                public_crop=entry, proposed_by=author, summary=f'Pending {index}',
                proposed_data={'notes': f'note {index}'}, **edit_proposal_base(entry, ['notes']),
            )
            PublicCropChangeProposal.objects.create(
                public_crop=entry, proposed_by=author, summary=f'Live {index}',
                status=PublicCropChangeProposal.STATUS_LIVE, live_version=2,
                paired_contribution=pending, moderator_seen_by=self.user,
                moderator_seen_at=timezone.now(),
                proposed_data={'row_spacing_m': 0.3},
                **edit_proposal_base(entry, ['row_spacing_m']),
            )
            PublicCropReport.objects.create(public_crop=entry, reported_by=author, reason='spam')

        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/live-contributions/', 8,
        )

    def test_public_crop_versions_with_token_prefixes_query_count(self):
        """Entry history (#2761): authors and the moderator-only token prefix of
        each version cost no query per revision."""
        grant_public_library_moderator_access(self.user)
        species = CropSpecies.objects.create(
            name='Versions species', status=CropSpecies.STATUS_PUBLISHED,
        )
        entry = PublicCrop.objects.create(
            name='Versions crop', status='published', crop_species=species, created_by=self.user,
        )
        url = f'/openfarmplanner/api/public-crops/{entry.id}/versions/'

        def add_revisions(start: int, count: int) -> None:
            for version in range(start, start + count):
                author = User.objects.create_user(
                    username=f'versions-author-{version}',
                    email=f'versions-{version}@example.com', password='pw',
                )
                PublicProfile.objects.create(user=author, public_display_name=f'Author {version}')
                PublicCropRevision.objects.create(
                    public_crop=entry, version=version, action='updated', snapshot={},
                    created_by=author, origin_api=True, origin_api_token_prefix=f'pfx{version}',
                )

        add_revisions(1, ROW_COUNT)
        self.client.get(url)  # Warm the moderator permission cache of the session user.
        with self.assertNumQueries(8):
            response = self.client.get(url)
        self.assertEqual(len(response.data), ROW_COUNT)
        self.assertEqual(response.data[0]['origin_api_token_prefix'], f'pfx{ROW_COUNT}')
        add_revisions(ROW_COUNT + 1, ROW_COUNT)
        with self.assertNumQueries(8):
            response = self.client.get(url)
        self.assertEqual(len(response.data), 2 * ROW_COUNT)

    def test_my_contributions_list_query_count(self):
        """Own contributions list (#2502) resolves entry, species, profiles,
        source project, merged target, and header status_counts in constant queries."""
        species = CropSpecies.objects.create(
            name='MyContrib species', status=CropSpecies.STATUS_PUBLISHED,
        )
        reviewer = User.objects.create_user(
            username='mycontrib-reviewer',
            email='mycontrib-reviewer@example.com',
            password='pw',
        )
        target_entry = PublicCrop.objects.create(
            name='MyContrib merge target',
            variety='Target',
            status='published',
            crop_species=species,
            created_by=self.user,
            version=1,
        )
        target_proposal = PublicCropChangeProposal.objects.create(
            public_crop=target_entry,
            proposed_by=reviewer,
            source_project=self.project,
            summary='Merge target',
            proposed_data={'notes': 'merged'},
            **edit_proposal_base(target_entry, ['notes']),
        )
        for index in range(ROW_COUNT):
            entry = PublicCrop.objects.create(
                name=f'MyContrib crop {index}',
                variety=f'Sorte {index}',
                status='published',
                crop_species=species,
                created_by=self.user,
                version=1,
            )
            PublicCropChangeProposal.objects.create(
                public_crop=entry,
                proposed_by=self.user,
                reviewed_by=reviewer if index % 2 == 0 else None,
                source_project=self.project,
                merged_into=target_proposal if index == 0 else None,
                status=(
                    PublicCropChangeProposal.STATUS_MERGED if index == 0
                    else PublicCropChangeProposal.STATUS_PENDING
                ),
                summary=f'MyContrib proposal {index}',
                proposed_data={'notes': f'note {index}'},
                **edit_proposal_base(entry, ['notes']),
            )

        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/my-contributions/', 8,
        )

    def test_project_contributions_list_query_count(self):
        """Project-admin contributions list (#2502) resolves membership gate,
        entries, species, profiles, merged targets, and status_counts in constant queries."""
        species = CropSpecies.objects.create(
            name='ProjContrib species', status=CropSpecies.STATUS_PUBLISHED,
        )
        for index in range(ROW_COUNT):
            entry = PublicCrop.objects.create(
                name=f'ProjContrib crop {index}',
                variety=f'Sorte {index}',
                status='published',
                crop_species=species,
                created_by=self.user,
                version=1,
            )
            author = User.objects.create_user(
                username=f'projcontrib-author-{index}',
                email=f'projcontrib-author-{index}@example.com',
                password='pw',
                first_name=f'Member{index}',
            )
            PublicCropChangeProposal.objects.create(
                public_crop=entry,
                proposed_by=author,
                source_project=self.project,
                summary=f'ProjContrib proposal {index}',
                proposed_data={'notes': f'note {index}'},
                **edit_proposal_base(entry, ['notes']),
            )

        self.assert_list_query_count(
            '/openfarmplanner/api/public-crops/project-contributions/', 8,
        )

    def test_public_crop_reports_list_query_count(self):
        """Each open report resolves its entry, the reporter's public profile
        and the entry's current trade names (`current_name`): the first two are
        `select_related`, the trade names one prefetch per page. The moderator
        gate reads permissions once per request, as for the proposal queue."""
        grant_public_library_moderator_access(self.user)
        for index, public_crop in enumerate(self.public_crops):
            reporter = User.objects.create_user(
                username=f'trade-reporter-{index}',
                email=f'trade-reporter-{index}@example.com',
                password='pw',
            )
            PublicCropReport.objects.create(
                public_crop=public_crop, language_code='fr', reason='spam',
                reported_name=f'Sorte fr {index}', reported_by=reporter,
            )

        self.assert_list_query_count('/openfarmplanner/api/public-crops/reports/', 7)

    def test_projects_bootstrap_query_count(self):
        """`/projects-bootstrap/` serialises one entry per membership and reads
        each membership's project, which `select_related` resolves for the
        whole list."""
        for index in range(ROW_COUNT):
            other_project = Project.objects.create(
                name=f'Extra project {index}', slug=f'extra-project-{index}',
            )
            ProjectMembership.objects.create(
                user=self.user, project=other_project,
                role=ProjectMembership.ROLE_ADMIN,
            )

        with self.assertNumQueries(7):
            response = self.client.get('/openfarmplanner/api/projects-bootstrap/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), ROW_COUNT + 1)

    def test_project_members_query_count(self):
        """Every member row renders `user_email` and `get_full_name()`, both
        read off the `user` relation this view selects."""
        for index in range(ROW_COUNT):
            member = User.objects.create_user(
                username=f'member-{index}', email=f'member-{index}@example.com',
                password='pw', first_name='Mit', last_name=f'Glied {index}',
            )
            ProjectMembership.objects.create(
                user=member, project=self.project,
                role=ProjectMembership.ROLE_MEMBER,
            )

        with self.assertNumQueries(5):
            response = self.client.get(
                f'/openfarmplanner/api/projects/{self.project.pk}/members/',
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), ROW_COUNT + 1)

    def test_yield_calendar_query_count(self):
        """The calendar walks every plan in the year and renders each crop's
        localized name, so it needs the crop, its species and that species'
        translations resolved for the whole set rather than per plan.

        The crops need an `expected_yield` and a harvest date to appear at
        all -- without them the endpoint returns an empty list, and a count
        assertion over nothing would pass while measuring nothing."""
        for crop in self.crops:
            if crop.variety:
                Crop.objects.create(
                    name=crop.name, project=self.project, crop_species=crop.crop_species,
                )
            crop.expected_yield = 2
            crop.harvest_method = 'per_sqm'
            crop.save(update_fields=['expected_yield', 'harvest_method'])
        for plan in PlantingPlan.objects.filter(project=self.project):
            plan.harvest_date = date(2026, 6, 1)
            plan.harvest_end_date = date(2026, 6, 21)
            plan.save(update_fields=['harvest_date', 'harvest_end_date'])

        with self.assertNumQueries(6):
            response = self.client.get('/openfarmplanner/api/yield-calendar/?year=2026')
        self.assertEqual(response.status_code, 200)
        self.assertGreater(len(response.data), 0)
        url = '/openfarmplanner/api/yield-calendar/?year=2026&include_incomplete=true'
        # Four more for the growing-area filter options: locations, parcels,
        # beds and the areas removed from planning (#2216).
        with self.assertNumQueries(10):
            forecast = self.client.get(url)
        self.assertEqual(forecast.status_code, 200)
        groups = forecast.data['crop_groups']
        self.assertEqual(len(groups), ROW_COUNT)
        self.assertTrue(any(group['general_crop_id'] != group['crop_id'] for group in groups))
        self.assertEqual(len(forecast.data['forecast_plans']), ROW_COUNT)
        # A bed filter reads the bed's parcel and location once to classify
        # the plans it cannot attribute; the plan walk itself stays joined.
        bed = PlantingPlan.objects.filter(project=self.project).exclude(bed=None).first().bed
        filtered_url = f'{url}&bed_id={bed.pk}&start_date=2026-06-05&end_date=2026-06-15'
        with self.assertNumQueries(11):
            filtered = self.client.get(filtered_url)
        self.assertEqual(filtered.status_code, 200)
        self.assertGreater(len(filtered.data['forecast_plans']), 0)
        self.assertEqual(len(filtered.data['crop_groups']), ROW_COUNT)

    def test_global_history_list_query_count(self):
        """`/history/global/` is unpaginated and covers 30 days of crop
        revisions, so it can serve far more rows than a page.

        It deliberately has no `select_related`, unlike its project-wide
        sibling: the crop payload reads only plain columns off each revision
        (`user_name`, `display_name`), never `batch_operation` or a user
        relation. This pins that. Adding a field here that reaches through a
        relation would turn the count per-row, and the fix would be a
        `select_related` on the view rather than a bigger number here."""
        crop_revisions = EntityRevision.objects.filter(
            project=self.project, entity_type='crop',
        )
        # The fixture's own crop writes already left revisions behind; add
        # more so the list is comfortably longer than one batch of rows.
        already_recorded = crop_revisions.count()
        for index in range(ROW_COUNT):
            EntityRevision.objects.create(
                project=self.project,
                entity_type='crop',
                object_id=self.crops[index].id,
                action=EntityRevision.ACTION_UPDATED,
                display_name=f'Crop {index}',
                snapshot={'name': f'Crop {index}'},
                user_name='testuser',
            )

        with self.assertNumQueries(4):
            response = self.client.get('/openfarmplanner/api/history/global/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), already_recorded + ROW_COUNT)

    def test_api_tokens_list_query_count(self):
        """`/api-tokens/` is unpaginated, so an N+1 here has no page size to
        cap it. Every row's `project_name` reads through the `project`
        relation, which `select_related` resolves for the whole list."""
        for index in range(ROW_COUNT):
            ProjectApiToken.create_token(
                user=self.user, project=self.project,
                name=f'Token {index}', scope=ProjectApiToken.SCOPE_READ,
                expires_at=None,
                library_moderation_read=True,
                library_moderation_suggest=index % 2 == 0,
            )

        with self.assertNumQueries(3):
            response = self.client.get('/openfarmplanner/api/api-tokens/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), ROW_COUNT)

    def test_mcp_oauth_connections_list_query_count(self):
        """`/mcp/oauth/connections/` is unpaginated; `select_related('client')` and one
        prefetch of the live projects keep the query count constant as grants and their
        projects grow (#2752). The user's own and group permissions are read once per
        request for the moderation queue switch (#2750)."""
        from farm.tests.mcp_helpers import create_mcp_client, create_mcp_grant

        client_app = create_mcp_client('Query Count Client')
        extra_projects = []
        for index in range(ROW_COUNT):
            project = Project.objects.create(name=f'MCP project {index}', slug=f'mcp-qc-{index}')
            ProjectMembership.objects.create(user=self.user, project=project, role='admin')
            extra_projects.append(project)
        for index in range(ROW_COUNT):
            projects = {self.project: ProjectApiToken.SCOPE_READ}
            projects.update({
                project: ProjectApiToken.SCOPE_WRITE for project in extra_projects[: index + 1]
            })
            create_mcp_grant(
                user=self.user, projects=projects, client=client_app,
                library_moderation_read=index % 2 == 0,
                # The suggestion switch (#2751) is a column of the grant row.
                library_moderation_suggest=index % 2 == 0,
            )

        with self.assertNumQueries(6):
            response = self.client.get('/openfarmplanner/api/mcp/oauth/connections/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), ROW_COUNT)
        self.assertEqual(
            sorted(len(item['projects']) for item in response.data),
            [index + 2 for index in range(ROW_COUNT)],
        )

    def test_project_history_list_query_count(self):
        """`/history/project/` groups revisions by `batch_operation`; the FK is
        loaded once in bulk, so the cost stays constant no matter how many batches
        (here: three deleted seasons, each cascading to three plans)."""
        for index in range(ROW_COUNT):
            season = Season.objects.create(
                project=self.project,
                start_date=date(2030 + index, 1, 1),
                end_date=date(2030 + index, 12, 31),
            )
            for day in (1, 8, 15):
                PlantingPlan.objects.create(
                    crop=self.crop, bed=self.bed, project=self.project,
                    season=season, planting_date=date(2030 + index, 4, day),
                )
            self.client.delete(f'/openfarmplanner/api/seasons/{season.pk}/')

        with self.assertNumQueries(5):
            response = self.client.get('/openfarmplanner/api/history/project/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(sum(1 for entry in response.data if entry.get('is_batch')), ROW_COUNT)

    def test_one_time_library_provenance_list_query_count(self):
        """Unlinked provenance resolves notes and status in bulk, without update subscriptions."""
        for count in (3, 7):
            for index in range(count):
                entry = PublicCrop.objects.create(
                    name=f'Copied {count}-{index}', status='published', created_by=self.user,
                    original_language_code='en', notes='Library notes',
                )
                Crop.objects.create(
                    project=self.project, name=entry.name, notes=entry.notes,
                    notes_language_code='en',
                    derived_from_public_crop=entry,
                )
            self.assert_list_query_count(
                '/openfarmplanner/api/crops/', 19,
                expected_rows=Crop.objects.filter(project=self.project).count(),
            )
            response = self.client.get('/openfarmplanner/api/crops/')
            copied = [row for row in response.data['results'] if row['derived_from_public_crop']]
            self.assertGreaterEqual(len(copied), count)
            for row in copied:
                if row['source_public_crop'] is None:
                    self.assertFalse(row['public_update_available'])
                    self.assertEqual(row['description_language_code'], 'en')

    def _import_preview_rows(self, count: int, *, neighbours: bool) -> list[dict[str, object]]:
        """``count`` existing Kulturen and Sorten whose rows name the same three neighbours.

        Every Kultur has a stored pair with the crop neighbour; half the rows
        change its note. Shared names keep the per-name resolution constant,
        so only lookups made per row or per neighbour change the count.
        """
        basil, _ = Crop.objects.get_or_create(
            project=self.project, name='Preview basil', variety='',
        )
        rows: list[dict[str, object]] = []
        for index in range(count):
            kultur, _ = Crop.objects.get_or_create(
                project=self.project, name=f'Preview crop {index}', variety='',
            )
            Crop.objects.get_or_create(
                project=self.project, name=kultur.name, variety=f'Sorte {index}',
            )
            first, second = sorted((kultur, basil), key=lambda crop: crop.pk)
            CropCompanion.objects.get_or_create(
                project=self.project, crop=first, companion_crop=second,
                defaults={'kind': CropCompanion.KIND_GOOD, 'notes': {'de': 'Stored'}},
            )
            kultur_row: dict[str, object] = {'name': kultur.name}
            variety_row: dict[str, object] = {'name': kultur.name, 'variety': f'Sorte {index}'}
            if neighbours:
                kultur_row['good_companions'] = [
                    {'name': 'Preview basil', 'note': 'Changed' if index % 2 else 'Stored'},
                    {'name': 'Brassicaceae'}, {'name': 'Blühstreifen'},
                ]
                variety_row['good_companions'] = [
                    {'name': 'Preview basil'}, {'name': 'Brassicaceae'},
                ]
            rows.extend([kultur_row, variety_row])
        return rows

    def test_crop_import_preview_compares_neighbours_with_constant_queries(self) -> None:
        """Comparing every row's neighbours with the stored relations (#2109) adds
        the same queries for 3 crops as for 6: the Kultur index and the
        project's relations load once per preview, and each distinct name is
        resolved once."""
        url = '/openfarmplanner/api/crops/import/preview/?companion_note_language=de'

        def post(rows: list[dict[str, object]]) -> list[dict[str, object]]:
            response = self.client.post(url, rows, format='json')
            self.assertEqual(response.status_code, 200)
            return response.data['results']

        # Plant families and species names are cached per process after first use.
        post(self._import_preview_rows(ROW_COUNT, neighbours=True))
        overheads = []
        for count in (ROW_COUNT, ROW_COUNT * 2):
            plain_rows = self._import_preview_rows(count, neighbours=False)
            rows = self._import_preview_rows(count, neighbours=True)
            with CaptureQueriesContext(connection) as plain:
                post(plain_rows)
            with CaptureQueriesContext(connection) as compared:
                results = post(rows)
            overheads.append(len(compared) - len(plain))
            self.assertEqual({row['status'] for row in results}, {'update_candidate'})
            notes = [
                change for row in results for change in row['diff']
                if change['field'] == 'good_companions'
            ]
            # Two new neighbours per Kultur, one per Sorte; every other Kultur re-notes basil.
            self.assertEqual(len(notes), count * 3 + count // 2)
        self.assertEqual(overheads, [COMPANION_PREVIEW_QUERIES, COMPANION_PREVIEW_QUERIES])

    def test_season_creation_yearly_task_templates_query_count(self):
        """Creating a season with 1 vs 15 yearly task templates executes the
        same number of queries because templates, existing tasks, new tasks and
        their revisions are batched (#3072)."""
        from datetime import date

        from farm.models import Crop, PlantingPlan, Season, Task

        s2026 = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        blackberry = Crop.objects.create(
            project=self.project,
            name='Blackberry QC',
            planning_type='perennial',
            cultivation_type='purchased_transplant',
            cultivation_types=['purchased_transplant'],
            annual_harvest_window='07-01/08-31',
            standing_time_years=10,
        )
        PlantingPlan.objects.create(
            project=self.project,
            season=s2026,
            crop=blackberry,
            planning_type='perennial',
            cultivation_type='purchased_transplant',
            planting_date=date(2026, 1, 1),
            clearing_date=date(2035, 12, 31),
        )

        created = self.client.post('/openfarmplanner/api/crop-task-templates/', {
            'crop': blackberry.pk,
            'title': 'Yearly task 0',
            'reference_event': 'calendar_date',
            'calendar_month_day': '02-15',
            'repeat_yearly': True,
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)

        with CaptureQueriesContext(connection) as first_run:
            resp = self.client.post('/openfarmplanner/api/seasons/', {
                'start_date': '2027-01-01', 'end_date': '2027-12-31',
            }, format='json')
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertEqual(
            Task.objects.filter(season_id=resp.data['id'], origin='template').count(), 1,
        )

        for idx in range(1, 15):
            extra = self.client.post('/openfarmplanner/api/crop-task-templates/', {
                'crop': blackberry.pk,
                'title': f'Yearly task {idx}',
                'reference_event': 'calendar_date',
                'calendar_month_day': f'0{(idx % 9) + 1}-15',
                'repeat_yearly': True,
            }, format='json')
            self.assertEqual(extra.status_code, 201, extra.data)

        with CaptureQueriesContext(connection) as many_run:
            resp2 = self.client.post('/openfarmplanner/api/seasons/', {
                'start_date': '2028-01-01', 'end_date': '2028-12-31',
            }, format='json')
        self.assertEqual(resp2.status_code, 201, resp2.data)
        self.assertEqual(
            Task.objects.filter(season_id=resp2.data['id'], origin='template').count(), 15,
        )
        self.assertEqual(len(many_run), len(first_run))


class CommunityBoardQueryCountTest(TestCase):
    """The public board (#2930): constant for visitors, accounts and moderators."""

    def setUp(self) -> None:
        self.topic = self._add_topic(0)
        self._add_reply(0)
        moderator = User.objects.create_user(username='board-moderator')
        moderator.user_permissions.add(Permission.objects.get(codename='moderate_community'))
        self.readers = {
            'visitor': None, 'author': self.topic.created_by, 'moderator': moderator,
        }

    @staticmethod
    def _add_topic(index: int) -> CommunityTopic:
        author = User.objects.create_user(username=f'topic-author-{index}')
        if index % 2:
            PublicProfile.objects.create(user=author, public_display_name=f'Author {index}')
        topic = CommunityTopic.objects.create(
            title=f'Topic {index}', body='Text', search_title=f'topic {index}', category='bug',
            status='closed', status_reason='Duplicate', created_by=author,
            status_related_topic=CommunityTopic.objects.first(),
        )
        CommunityReply.objects.create(topic=topic, body='Reply', created_by=author)
        CommunityVote.objects.create(topic=topic, user=author)
        return topic

    def _add_reply(self, index: int) -> None:
        author = User.objects.create_user(username=f'reply-author-{index}')
        if index % 2:
            PublicProfile.objects.create(user=author, public_display_name=f'Replier {index}')
        CommunityReply.objects.create(
            topic=self.topic, body='Reply', created_by=author,
            parent=self.topic.replies.order_by('pk').last(),
        )

    def _assert_constant(self, url: str, add_row: Callable[[int], object], rows: int) -> None:
        expected = {}
        for name, user in self.readers.items():
            with CaptureQueriesContext(connection) as baseline:
                self.assertEqual(self._get(url, user).status_code, 200)
            expected[name] = len(baseline)
        for index in range(1, ROW_COUNT + 1):
            add_row(index)
        for name, user in self.readers.items():
            with self.subTest(reader=name), self.assertNumQueries(expected[name]):
                response = self._get(url, user)
            self.assertEqual(len(response.data['results']), rows)

    @staticmethod
    def _get(url: str, user: User | None) -> Response:
        client = APIClient()
        # A fresh instance: permissions are cached on the user object.
        client.force_authenticate(User.objects.get(pk=user.pk) if user else None)
        return client.get(url)

    def test_topic_list(self) -> None:
        self._assert_constant(
            '/openfarmplanner/api/community/topics/?q=topic&sort=votes', self._add_topic,
            ROW_COUNT + 1,
        )

    def test_similar_topics(self) -> None:
        self._assert_constant(
            '/openfarmplanner/api/community/topics/similar/?title=topic', self._add_topic,
            ROW_COUNT + 1,
        )

    def test_search_for_a_spelled_out_umlaut(self) -> None:
        def add(index: int) -> None:
            topic = self._add_topic(100 + index)
            CommunityTopic.objects.filter(pk=topic.pk).update(title='Äpfel', search_title='apfel')

        urls = [
            '/openfarmplanner/api/community/topics/?q=aepfel',
            '/openfarmplanner/api/community/topics/similar/?title=aepfel',
        ]
        add(0)
        expected = {}
        for url in urls:
            with CaptureQueriesContext(connection) as baseline:
                self.assertEqual(len(self._get(url, None).data['results']), 1)
            expected[url] = len(baseline)
        for index in range(1, ROW_COUNT + 1):
            add(index)
        for url in urls:
            with self.subTest(url=url), self.assertNumQueries(expected[url]):
                response = self._get(url, None)
            self.assertEqual(len(response.data['results']), ROW_COUNT + 1)
        # Nor does the count grow with the number of words.
        for url in urls:
            with self.subTest(url=url, words=3), self.assertNumQueries(expected[url]):
                response = self._get(f'{url}+aepfe+aepf', None)
            self.assertEqual(len(response.data['results']), ROW_COUNT + 1)

    def test_reply_list(self) -> None:
        self._assert_constant(
            f'/openfarmplanner/api/community/topics/{self.topic.pk}/replies/', self._add_reply,
            ROW_COUNT + 2,
        )
