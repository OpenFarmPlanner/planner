"""Completeness, scoping and query behaviour of the account data export (#2940)."""

import json
from datetime import date
from typing import Any

from django.apps import apps
from django.contrib.auth import get_user_model
from django.core.serializers.json import DjangoJSONEncoder
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from accounts.data_export import (
    PROJECT_EXPORT_DOMAINS,
    PROJECT_EXPORT_EXCLUSIONS,
    build_personal_data_export,
)
from community.models import CommunityReply, CommunityTopic, CommunityVote
from crops.models import CropSpecies, PlantHealthEntry, PublicLibraryModeratorRequest
from farm.models import (
    Bed,
    Crop,
    CropLoss,
    CropTaskTemplate,
    CropTimingWindow,
    Feedback,
    Field,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    MediaFile,
    NoteAttachment,
    ParcelRotationGroup,
    ParcelRotationMember,
    PlantingPlan,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropReport,
    PublicCropSpeciesRelinkRequest,
    Season,
    SeasonPattern,
    Task,
)
from farm.projects.tabular_export import DOMAINS

User = get_user_model()

# Keys added by #2940 and filled by ``_populate``.
NEW_PROJECT_KEYS = (
    'season_patterns', 'seasons', 'parcel_rotation_groups', 'parcel_rotation_members',
    'geometry_versions', 'crop_timing_windows', 'crop_task_templates', 'crop_losses',
    'harvest_records', 'harvest_allocations', 'media_files',
)

# Exported attribute -> list of the same project entry it points into.
PROJECT_REFERENCES = {
    'location_id': 'locations',
    'parent_location_id': 'locations',
    'site_id': 'locations',
    'field_id': 'fields',
    'parent_field_id': 'fields',
    'parcel_id': 'fields',
    'bed_id': 'beds',
    'supplier_id': 'suppliers',
    'selected_seed_demand_supplier_id': 'suppliers',
    'crop_id': 'crops',
    'companion_crop_id': 'crops',
    'planting_plan_id': 'planting_plans',
    'season_id': 'seasons',
    'original_season_id': 'seasons',
    'group_id': 'parcel_rotation_groups',
    'harvest_id': 'harvest_records',
    'template_id': 'crop_task_templates',
    'image_file_id': 'media_files',
}


def _populate(project: Project, tag: str) -> None:
    """Create one record of every domain added by #2940, plus what they point to."""
    location = Location.objects.create(name=f'Location {tag}', project=project)
    field = Field.objects.create(name=f'Field {tag}', location=location, project=project)
    bed = Bed.objects.create(name=f'Bed {tag}', field=field, project=project)
    image = MediaFile.objects.create(project=project, storage_path=f'crop-media/{tag}.png')
    crop = Crop.objects.create(name=f'Crop {tag}', project=project, image_file=image)
    season = Season.objects.create(
        project=project,
        start_date=date(2000 + len(Season.all_objects.filter(project=project)), 1, 1),
        end_date=date(2030, 12, 31),
    )
    SeasonPattern.objects.get_or_create(project=project)
    group = ParcelRotationGroup.objects.create(project=project, name=f'Group {tag}')
    ParcelRotationMember.objects.create(
        project=project, group=group, field=field, position=0,
    )
    GrowingAreaGeometryVersion.objects.create(
        project=project, bed=bed, parent_field=field, effective_from=date(1990, 1, 1),
        origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE, original_season=season,
    )
    CropTimingWindow.objects.create(
        crop=crop, kind=CropTimingWindow.KIND_HARVEST, unit=CropTimingWindow.UNIT_ISO_WEEK,
        start_week=20, end_week=30,
    )
    template = CropTaskTemplate.objects.create(
        project=project, crop=crop, title=f'Template {tag}', reference_event='sowing',
        day_offset=1,
    )
    plan = PlantingPlan.objects.create(
        project=project, crop=crop, bed=bed, season=season, planting_date=date(2026, 4, 1),
    )
    Task.objects.create(
        project=project, title=f'Task {tag}', crop=crop, planting_plan=plan, season=season,
        template=template,
    )
    CropLoss.objects.create(
        project=project, planting_plan=plan, date=date(2026, 5, 1), loss_type='total',
        cause='frost',
    )
    harvest = HarvestRecord.objects.create(
        project=project, crop=crop, date=date(2026, 6, 1), quantity=2, unit='kg',
    )
    HarvestAllocation.objects.create(
        project=project, harvest=harvest, planting_plan=plan, quantity=2,
    )
    NoteAttachment.objects.create(project=project, planting_plan=plan, image=f'notes/{tag}.png')


class AccountDataExportTest(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(username='owner', email='owner@example.com')
        self.other = User.objects.create_user(
            username='colleague', email='colleague@example.com',
            first_name='Colleague', last_name='Surname',
        )
        self.project = Project.objects.create(name='Mine', slug='mine')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        ProjectMembership.objects.create(user=self.other, project=self.project)

    def _export(self) -> dict[str, Any]:
        return json.loads(
            json.dumps(build_personal_data_export(self.user), cls=DjangoJSONEncoder)
        )

    def test_contains_every_project_domain_with_resolvable_references(self) -> None:
        _populate(self.project, 'a')
        Season.all_objects.filter(project=self.project).update(deleted_at='2026-01-01T00:00Z')

        entry = self._export()['projects'][0]

        for key in NEW_PROJECT_KEYS:
            self.assertTrue(entry[key], key)
        ids = {
            key: {row['id'] for row in rows}
            for key, rows in entry.items() if key != 'project'
        }
        for key, rows in entry.items():
            if key in ('project', 'history'):
                continue
            for row in rows:
                for attribute, target in PROJECT_REFERENCES.items():
                    if row.get(attribute) is not None:
                        self.assertIn(row[attribute], ids[target], f'{key}.{attribute}')
        self.assertEqual(
            set(entry['media_files'][0]), {'id', 'project_id', 'uploaded_at'},
        )

    def test_new_domains_carry_no_member_names_or_addresses(self) -> None:
        _populate(self.project, 'a')
        Season.all_objects.filter(project=self.project).update(created_by=self.other)

        entry = self._export()['projects'][0]

        added = json.dumps({key: entry[key] for key in NEW_PROJECT_KEYS})
        for value in ('colleague', 'Colleague', 'Surname'):
            self.assertNotIn(value, added)

    def test_excludes_projects_without_membership_and_inactive_projects(self) -> None:
        foreign = Project.objects.create(name='Foreign', slug='foreign')
        ProjectMembership.objects.create(user=self.other, project=foreign)
        _populate(foreign, 'foreign')
        inactive = Project.objects.create(name='Inactive', slug='inactive', is_active=False)
        ProjectMembership.objects.create(user=self.user, project=inactive)
        _populate(inactive, 'inactive')

        projects = self._export()['projects']

        self.assertEqual([entry['project']['id'] for entry in projects], [self.project.pk])
        for key in NEW_PROJECT_KEYS:
            self.assertEqual(projects[0][key], [], key)

    def test_account_level_records_are_limited_to_the_user(self) -> None:
        species = CropSpecies.objects.create(name='Export species')
        for author, tag in ((self.user, 'mine'), (self.other, 'theirs')):
            entry = PublicCrop.objects.create(name=f'Entry {tag}', crop_species=species)
            Feedback.objects.create(user=author, message=tag)
            PublicCropChangeProposal.objects.create(
                public_crop=entry, proposed_by=author, summary=tag, reviewed_by=self.other,
                proposed_data={
                    'notes': tag,
                    '_contributor_note': f'note {tag}',
                    '_rejected_new_entry_values': {'notes': tag},
                    '_internal': 'x',
                },
            )
            PublicCropReport.objects.create(
                public_crop=entry, reported_by=author, reason=PublicCropReport.REASON_OTHER,
                note=tag, resolved_by=self.other,
            )
            topic = PublicCropDiscussionTopic.objects.create(
                public_crop=entry, title=tag, created_by=author,
            )
            PublicCropDiscussionComment.objects.create(
                topic=topic, body=tag, created_by=author, deleted_by=self.other,
            )
            PublicCropSpeciesRelinkRequest.objects.create(
                public_crop=entry, to_crop_species=species, note=tag, requested_by=author,
            )
            CropSpecies.objects.create(
                name=f'Proposed {tag}', proposed_by=author, reviewed_by=self.other,
            )
            PlantHealthEntry.objects.create(
                name=f'Pest {tag}', proposed_by=author, reviewed_by=self.other,
            )
            PublicLibraryModeratorRequest.objects.create(
                user=author, motivation=tag, reviewed_by=self.other,
            )

        export = self._export()

        for key in (
            'feedback', 'public_library_change_proposals', 'public_library_discussion_topics',
            'public_library_discussion_comments', 'public_library_species_relink_requests',
            'crop_species_proposals', 'plant_health_proposals', 'moderator_requests',
            'public_library_reports',
        ):
            with self.subTest(key=key):
                self.assertEqual(len(export[key]), 1)
                self.assertIn('mine', json.dumps(export[key]))
                for account_field in (
                    'user_id', 'reviewed_by_id', 'deleted_by_id', 'resolved_by_id',
                ):
                    self.assertNotIn(account_field, export[key][0])
        proposal = export['public_library_change_proposals'][0]
        self.assertEqual(proposal['proposed_data'], {'notes': 'mine'})
        self.assertEqual(proposal['contributor_note'], 'note mine')
        self.assertEqual(proposal['rejected_new_entry_values'], {'notes': 'mine'})
        self.assertNotIn('_internal', json.dumps(proposal))

    def test_community_posts_and_votes_are_limited_to_the_user(self) -> None:
        for author, tag in ((self.user, 'mine'), (self.other, 'theirs')):
            topic = CommunityTopic.objects.create(
                title=tag, body=tag, search_title=tag, category='bug', status='reported',
                created_by=author, deleted_at=timezone.now(), deleted_by=self.other,
            )
            CommunityReply.objects.create(
                topic=topic, body=tag, created_by=author, deleted_by=self.other,
            )
            CommunityVote.objects.create(topic=topic, user=author)

        export = self._export()

        topic, reply, vote = (
            export[key][0] for key in ('community_topics', 'community_replies', 'community_votes')
        )
        self.assertEqual((topic['title'], topic['body'], reply['body']), ('mine',) * 3)
        self.assertEqual(set(vote), {'id', 'topic_id', 'created_at'})
        self.assertEqual(vote['topic_id'], topic['id'])
        for key in ('community_topics', 'community_replies', 'community_votes'):
            self.assertEqual(len(export[key]), 1, key)
            self.assertFalse(
                {'created_by_id', 'deleted_by_id', 'user_id', 'search_title'} & set(export[key][0]),
            )

    def test_prepared_changes_are_exported_and_tolerate_malformed_data(self) -> None:
        package = PublicCropChangePackage.objects.create(prepared_by=self.user)
        for tag, data in (
            ('a', {'_species_correction': {'note': 'mine'}}),
            ('b', ['malformed']),
        ):
            entry = PublicCrop.objects.create(name=f'Entry {tag}')
            PublicCropChangeProposal.objects.create(
                public_crop=entry, proposed_by=self.user, summary=tag, package=package,
                proposed_data=data,
            )

        export = self._export()

        proposals = export['public_library_change_proposals']
        self.assertEqual(proposals[0]['species_correction'], {'note': 'mine'})
        self.assertEqual(proposals[1]['species_correction'], {})
        self.assertEqual(
            export['public_library_change_packages'][0]['change_ids'],
            [proposal['id'] for proposal in proposals],
        )
        self.assertEqual({proposal['package_id'] for proposal in proposals}, {package.pk})

    def test_queries_do_not_grow_with_the_number_of_records(self) -> None:
        _populate(self.project, 'a')
        Feedback.objects.create(user=self.user, message='a')
        PublicCropChangePackage.objects.create(prepared_by=self.user)
        with CaptureQueriesContext(connection) as baseline:
            build_personal_data_export(self.user)
        for tag in ('b', 'c', 'd'):
            _populate(self.project, tag)
            Feedback.objects.create(user=self.user, message=tag)
            PublicCropChangePackage.objects.create(prepared_by=self.user)

        with self.assertNumQueries(len(baseline)):
            build_personal_data_export(self.user)


class AccountDataExportCoverageTest(TestCase):
    """A new project-scoped model must be exported or deliberately excluded."""

    def test_every_model_related_to_project_data_is_listed(self) -> None:
        exported = {domain.model for domain in PROJECT_EXPORT_DOMAINS}
        targets = exported | {Project}
        unlisted = [
            model._meta.label
            for model in apps.get_models(include_auto_created=True)
            if model not in targets
            and model not in PROJECT_EXPORT_EXCLUSIONS
            and any(
                field.is_relation and not field.auto_created and field.related_model in targets
                for field in model._meta.get_fields()
            )
        ]

        self.assertEqual(
            unlisted, [],
            'Add the model to PROJECT_EXPORT_DOMAINS or PROJECT_EXPORT_EXCLUSIONS '
            '(accounts/data_export.py).',
        )
        self.assertFalse(exported & set(PROJECT_EXPORT_EXCLUSIONS))
        self.assertTrue(all(PROJECT_EXPORT_EXCLUSIONS.values()))

    def test_covers_every_domain_of_the_whole_project_export(self) -> None:
        exported = {domain.model for domain in PROJECT_EXPORT_DOMAINS} | {Project}

        self.assertEqual([key for key, model, _ in DOMAINS if model not in exported], [])
