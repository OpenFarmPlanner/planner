"""Crop species changes: draft, preview, commit and revert a split, merge or swap (#2762).

The fixture is the issue's hard case: a library "Salat" (general entry plus
varieties that belong to three different lettuce types, and a pending draft)
published from one project and imported into another.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from unittest.mock import patch

from django.core.cache import cache
from django.utils import timezone
from rest_framework import status
from rest_framework.settings import api_settings
from rest_framework.test import APIClient, APIRequestFactory, APITestCase, force_authenticate
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from accounts.throttling import (
    LibraryWriteRateThrottle,
    UserWriteBurstRateThrottle,
    UserWriteRateThrottle,
)
from crops.models import CropSpecies, CropSpeciesTranslation
from crops.permissions import grant_public_library_moderator_access
from crops.plant_health_models import PlantHealthEntry, PlantHealthHost
from crops.species_groups import SpeciesGroupIndex
from farm.agent_api.throttling import LibraryAdminTokenWriteRateThrottle
from farm.crops.serializers.public import PublicCropSerializer
from farm.mcp.registry import MCP_TOOLS_BY_NAME, credential_allows_tool
from farm.models import (
    Crop,
    CropSpeciesChange,
    CropSpeciesChangeEntry,
    EntityRevision,
    McpOAuthAccessToken,
    McpOAuthClient,
    McpOAuthGrant,
    McpOAuthGrantProject,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
    PublicCropSpeciesRelinkRequest,
)
from farm.services.crop_companions import TARGET_SPECIES, CompanionNameResolver
from farm.services.crop_species_changes import (
    build_species_change_preview,
    commit_species_change,
    create_species_change,
)
from farm.tests.api_base import User
from notifications.models import Notification

API = '/openfarmplanner/api/public-crops/species-changes/'
PUBLIC_CROPS = '/openfarmplanner/api/public-crops/'
CROPS = '/openfarmplanner/api/crops/'
MCP_URL = '/openfarmplanner/api/mcp/'


class SpeciesChangeFixture(APITestCase):
    def setUp(self) -> None:
        self.moderator = User.objects.create_user(
            username='change-moderator', email='change-moderator@example.com',
            password='pw', is_active=True,
        )
        grant_public_library_moderator_access(self.moderator)
        self.owner = User.objects.create_user(
            username='change-owner', email='change-owner@example.com', password='pw',
        )
        self.member = User.objects.create_user(
            username='change-member', email='change-member@example.com', password='pw',
        )
        self.importer = User.objects.create_user(
            username='change-importer', email='change-importer@example.com', password='pw',
        )
        self.outsider = User.objects.create_user(
            username='change-outsider', email='change-outsider@example.com', password='pw',
        )
        self.farm = Project.objects.create(name='Owner farm', slug='owner-farm')
        ProjectMembership.objects.create(user=self.owner, project=self.farm, role='admin')
        ProjectMembership.objects.create(user=self.member, project=self.farm, role='member')
        self.other_farm = Project.objects.create(name='Other farm', slug='other-farm')
        ProjectMembership.objects.create(user=self.importer, project=self.other_farm, role='admin')

        self.salat = self.species('QaSalat', 'Lactuca sativa')
        self.kopfsalat = self.species('QaKopf', 'Lactuca sativa var. capitata')
        self.eisbergsalat = self.species('QaEisberg', '')
        self.roemersalat = self.species('QaRömer', 'Lactuca sativa var. longifolia')
        self.pfluecksalat = self.species('QaPflück', 'Lactuca sativa var. crispa')
        self.outputs = [self.kopfsalat, self.eisbergsalat, self.roemersalat, self.pfluecksalat]

        self.general_crop = self.crop(self.farm, '')
        self.bijella_crop = self.crop(self.farm, 'Bijella')
        self.grazer_crop = self.crop(self.farm, 'Grazer Krauthäuptel 2')
        self.little_gem_crop = self.crop(self.farm, 'Little Gem')
        self.general = self.entry('', self.general_crop)
        self.bijella = self.entry('Bijella', self.bijella_crop, notes='Ein QaPflück.')
        self.grazer = self.entry('Grazer Krauthäuptel 2', self.grazer_crop)
        self.little_gem = self.entry(
            'Little Gem', self.little_gem_crop, botanical_name='Lactuca sativa var. longifolia',
        )
        self.draft = self.entry('Maikönig', None, status=PublicCrop.STATUS_DRAFT)
        self.draft_proposal = PublicCropChangeProposal.objects.create(
            public_crop=self.draft, proposed_by=self.owner, summary='New variety',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
        )
        for crop, entry in (
            (self.general_crop, self.general), (self.bijella_crop, self.bijella),
            (self.grazer_crop, self.grazer), (self.little_gem_crop, self.little_gem),
        ):
            crop.source_public_crop = entry
            crop.source_public_version = entry.version
            crop.save(update_fields=['source_public_crop', 'source_public_version'])
        self.imported_general = self.crop(self.other_farm, '', linked=self.general)
        self.imported_bijella = self.crop(self.other_farm, 'Bijella', linked=self.bijella)

        self.output_generals = {
            species.pk: PublicCrop.objects.create(
                name=species.name, variety='', status=PublicCrop.STATUS_PUBLISHED,
                crop_species=species,
            )
            for species in self.outputs
        }
        self.client.force_authenticate(self.moderator)

    def species(self, name: str, scientific_name: str) -> CropSpecies:
        species = CropSpecies.objects.create(name=name, scientific_name=scientific_name)
        CropSpeciesTranslation.objects.create(species=species, language_code='de', common_name=name)
        return species

    def crop(self, project: Project, variety: str, linked: PublicCrop | None = None) -> Crop:
        return Crop.objects.create(
            name='Salat', variety=variety, crop_species=self.salat, project=project,
            source_public_crop=linked,
            source_public_version=linked.version if linked else None,
        )

    def entry(
        self, variety: str, source_crop: Crop | None, *, status: str = PublicCrop.STATUS_PUBLISHED,
        notes: str = '', botanical_name: str = '',
    ) -> PublicCrop:
        return PublicCrop.objects.create(
            name='QaSalat', variety=variety, status=status, crop_species=self.salat,
            source_project_crop=source_crop, source_project=self.farm if source_crop else None,
            notes=notes, botanical_name=botanical_name, original_language_code='de',
            created_by=self.owner,
        )

    def create_split(self) -> dict[str, Any]:
        response = self.client.post(API, {
            'change_type': 'split',
            'input_species': [self.salat.pk],
            'output_species': [species.pk for species in self.outputs],
            'reason': 'Lettuce types differ in spacing, growing time and yield.',
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return response.data

    def map_entries(self, change_id: int, mapping: dict[PublicCrop, Any]) -> Any:
        entries = []
        for entry, value in mapping.items():
            if isinstance(value, CropSpecies):
                entries.append(
                    {'public_crop': entry.pk, 'action': 'move', 'target_species': value.pk},
                )
            else:
                entries.append({'public_crop': entry.pk, 'action': value})
        return self.client.put(f'{API}{change_id}/entries/', {'entries': entries}, format='json')

    def full_split_mapping(self) -> dict[PublicCrop, Any]:
        return {
            self.general: 'withdraw',
            self.bijella: self.pfluecksalat,
            self.grazer: self.eisbergsalat,
            self.little_gem: self.roemersalat,
            self.draft: self.kopfsalat,
        }

    def blocker_codes(self, preview: dict[str, Any]) -> set[str]:
        return {blocker['code'] for blocker in preview['blockers']}

    def project_crops(self) -> list[Crop]:
        return [
            self.general_crop, self.bijella_crop, self.grazer_crop, self.little_gem_crop,
            self.imported_general, self.imported_bijella,
        ]

    def assert_project_crops_unchanged(self) -> None:
        for crop in self.project_crops():
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.salat.pk, crop)
            self.assertEqual(crop.name, 'Salat')


class SpeciesChangeDraftTests(SpeciesChangeFixture):
    def test_a_split_draft_lists_every_entry_of_the_input_including_drafts(self) -> None:
        change = self.create_split()

        entries = CropSpeciesChangeEntry.objects.filter(change_id=change['id'])
        self.assertCountEqual(
            entries.values_list('public_crop_id', flat=True),
            [self.general.pk, self.bijella.pk, self.grazer.pk, self.little_gem.pk, self.draft.pk],
        )
        self.assertEqual(change['status'], 'draft')
        self.assertEqual(change['entry_counts'], {'move': 2, 'unmapped': 3})

    def test_suggestions_come_from_notes_and_the_botanical_name(self) -> None:
        change = self.create_split()

        entries = {
            entry.public_crop_id: entry
            for entry in CropSpeciesChangeEntry.objects.filter(change_id=change['id'])
        }
        self.assertEqual(entries[self.bijella.pk].suggested_species_id, self.pfluecksalat.pk)
        self.assertEqual(entries[self.bijella.pk].target_species_id, self.pfluecksalat.pk)
        self.assertEqual(entries[self.little_gem.pk].suggested_species_id, self.roemersalat.pk)
        # "Lactuca sativa" names every lettuce type, so it suggests none of them.
        self.assertIsNone(entries[self.general.pk].suggested_species_id)
        self.assertEqual(entries[self.grazer.pk].action, '')

    def test_the_species_must_fit_the_change_type(self) -> None:
        response = self.client.post(API, {
            'change_type': 'split',
            'input_species': [self.salat.pk],
            'output_species': [self.kopfsalat.pk],
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_species_sets')
        self.assertFalse(CropSpeciesChange.objects.exists())

    def test_only_moderators_reach_the_endpoints(self) -> None:
        self.client.force_authenticate(self.owner)

        self.assertEqual(self.client.get(API).status_code, status.HTTP_403_FORBIDDEN)
        response = self.client.post(API, {
            'change_type': 'swap',
            'input_species': [self.salat.pk],
            'output_species': [self.kopfsalat.pk],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_a_mapping_cannot_target_a_species_outside_the_outputs(self) -> None:
        change = self.create_split()

        response = self.map_entries(change['id'], {self.grazer: self.salat})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'invalid_species_change_target')

    def test_a_draft_entry_cannot_be_withdrawn(self) -> None:
        change = self.create_split()

        response = self.map_entries(change['id'], {self.draft: 'withdraw'})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'withdraw_requires_published_entry')

    def test_an_entry_published_after_drafting_joins_the_mapping(self) -> None:
        change = self.create_split()
        late = self.entry('Lollo Rosso', None)

        preview = self.client.get(f'{API}{change["id"]}/preview/').data
        self.assertIn(
            {'code': 'unlisted_entry', 'public_crop_id': late.pk}, preview['blockers'],
        )

        response = self.map_entries(change['id'], {late: self.pfluecksalat})

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIn(late.pk, [row['public_crop_id'] for row in response.data['entries']])

    def test_saving_a_mapping_drops_an_entry_that_left_the_inputs(self) -> None:
        change = self.create_split()
        elsewhere = self.species('QaElsewhere', '')
        PublicCrop.objects.filter(pk=self.grazer.pk).update(crop_species=elsewhere)

        response = self.map_entries(change['id'], self.full_split_mapping())

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertNotIn(
            self.grazer.pk, [row['public_crop_id'] for row in response.data['entries']],
        )

    def test_a_mapping_for_an_entry_never_in_the_change_is_refused(self) -> None:
        change = self.create_split()
        stranger = PublicCrop.objects.create(
            name='QaElsewhere', variety='Fremd', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species('QaElsewhere', ''),
        )

        response = self.map_entries(change['id'], {stranger: self.kopfsalat})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'unknown_species_change_entry')

    def test_a_cancelled_draft_cannot_be_committed(self) -> None:
        change = self.create_split()
        self.assertEqual(
            self.client.post(f'{API}{change["id"]}/cancel/').status_code, status.HTTP_200_OK,
        )

        response = self.client.post(f'{API}{change["id"]}/commit/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_change_not_draft')


class SpeciesChangePreviewTests(SpeciesChangeFixture):
    def test_the_preview_reports_the_impact_without_changing_anything(self) -> None:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        response = self.client.get(f'{API}{change["id"]}/preview/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        preview = response.data
        self.assertTrue(preview['can_commit'], preview['blockers'])
        self.assertEqual(preview['totals'], {
            'entries': 5, 'moved': 4, 'withdrawn': 1, 'kept': 0, 'unmapped': 0, 'drafts': 1,
            'imported_crops': 2, 'source_crops': 4, 'projects': 2, 'pending_proposals': 1,
        })
        rows = {row['public_crop_id']: row for row in preview['entries']}
        self.assertEqual(rows[self.bijella.pk]['new_display_name'], 'QaPflück (Bijella)')
        self.assertEqual(
            rows[self.bijella.pk]['general_entry_after']['id'],
            self.output_generals[self.pfluecksalat.pk].pk,
        )
        self.assertEqual(rows[self.general.pk]['imported_crop_count'], 1)
        self.assertEqual(rows[self.general.pk]['imported_project_count'], 1)
        self.assertEqual(rows[self.bijella.pk]['source_crop']['crop_id'], self.bijella_crop.pk)
        self.assertEqual(rows[self.draft.pk]['pending_proposal_count'], 1)
        self.assert_project_crops_unchanged()
        self.bijella.refresh_from_db()
        self.assertEqual(self.bijella.crop_species_id, self.salat.pk)

    def test_unmapped_entries_block_the_commit(self) -> None:
        change = self.create_split()

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertFalse(preview['can_commit'])
        self.assertIn('unmapped_entry', self.blocker_codes(preview))

    def test_a_still_proposed_output_species_blocks_the_commit(self) -> None:
        self.pfluecksalat.status = CropSpecies.STATUS_PROPOSED
        self.pfluecksalat.save(update_fields=['status'])
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertIn(
            {'code': 'output_species_proposed', 'species_id': self.pfluecksalat.pk},
            preview['blockers'],
        )

    def test_a_variety_whose_target_has_no_general_entry_blocks_the_commit(self) -> None:
        self.output_generals[self.eisbergsalat.pk].delete()
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertIn({
            'code': 'missing_general_entry',
            'public_crop_id': self.grazer.pk,
            'species_id': self.eisbergsalat.pk,
        }, preview['blockers'])

    def test_kept_varieties_lose_their_general_entry_only_through_the_change(self) -> None:
        change = self.create_split()
        mapping = self.full_split_mapping()
        mapping[self.grazer] = 'keep'
        self.map_entries(change['id'], mapping)

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertIn({
            'code': 'missing_general_entry',
            'public_crop_id': self.grazer.pk,
            'species_id': self.salat.pk,
        }, preview['blockers'])

    def test_an_existing_identity_on_the_target_is_a_conflict(self) -> None:
        existing = PublicCrop.objects.create(
            name='QaEisberg', variety='Grazer Krauthäuptel 2',
            status=PublicCrop.STATUS_PUBLISHED, crop_species=self.eisbergsalat,
        )
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertIn({
            'code': 'identity_conflict',
            'public_crop_id': self.grazer.pk,
            'conflicting_public_crop_id': existing.pk,
        }, preview['blockers'])

    def test_two_entries_moving_onto_one_identity_conflict(self) -> None:
        change = self.create_split()
        mapping = self.full_split_mapping()
        mapping[self.general] = self.kopfsalat
        self.map_entries(change['id'], mapping)

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        self.assertIn({
            'code': 'identity_conflict',
            'public_crop_id': self.general.pk,
            'conflicting_public_crop_id': self.output_generals[self.kopfsalat.pk].pk,
        }, preview['blockers'])

    def test_the_source_crop_shows_the_values_it_would_inherit_differently(self) -> None:
        Crop.objects.create(
            name='QaPflück', variety='', crop_species=self.pfluecksalat, project=self.farm,
            growth_duration_days=45,
        )
        self.general_crop.growth_duration_days = 60
        self.general_crop.save(update_fields=['growth_duration_days'])
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        preview = self.client.get(f'{API}{change["id"]}/preview/').data

        row = next(r for r in preview['entries'] if r['public_crop_id'] == self.bijella.pk)
        self.assertIn(
            {'field': 'growth_duration_pre_cultivation_days', 'old_value': 60, 'new_value': 45},
            row['source_crop']['changed_fields'],
        )
        # A value that is not set on either side is no change, whether it reads '' or None
        # (a target species without a general Kultur in the project leaves the crop's own blanks).
        unset = (None, '', [])
        self.assertEqual([
            (entry['public_crop_id'], change['field'])
            for entry in preview['entries'] if entry['source_crop']
            for change in entry['source_crop']['changed_fields']
            if change['old_value'] in unset and change['new_value'] in unset
        ], [])


class SpeciesChangeCommitTests(SpeciesChangeFixture):
    def commit_full_split(self) -> dict[str, Any]:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())
        response = self.client.post(f'{API}{change["id"]}/commit/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def test_commit_moves_entries_and_drafts_and_withdraws_the_old_general(self) -> None:
        change = self.commit_full_split()

        self.assertEqual(change['status'], 'committed')
        for entry, species, name in (
            (self.bijella, self.pfluecksalat, 'QaPflück'),
            (self.grazer, self.eisbergsalat, 'QaEisberg'),
            (self.little_gem, self.roemersalat, 'QaRömer'),
            (self.draft, self.kopfsalat, 'QaKopf'),
        ):
            entry.refresh_from_db()
            self.assertEqual(entry.crop_species_id, species.pk)
            self.assertEqual(entry.name, name)
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.status, PublicCrop.STATUS_DRAFT)
        self.draft_proposal.refresh_from_db()
        self.assertEqual(self.draft_proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(self.general.removal_reason, PublicCrop.REMOVAL_REASON_SPECIES_CHANGE)
        self.assertIn('QaPflück', self.general.status_note)

    def test_every_moved_entry_gets_a_revision_referencing_the_change(self) -> None:
        change = self.commit_full_split()

        revisions = PublicCropRevision.objects.filter(species_change_id=change['id'])
        self.assertCountEqual(
            revisions.values_list('public_crop_id', flat=True),
            [self.bijella.pk, self.grazer.pk, self.little_gem.pk, self.draft.pk],
        )
        self.assertTrue(all(
            revision.action == PublicCropRevision.ACTION_SPECIES_RELINKED for revision in revisions
        ))

    def test_committing_changes_no_project_crop(self) -> None:
        previous_revisions = EntityRevision.objects.count()

        self.commit_full_split()

        self.assert_project_crops_unchanged()
        self.assertEqual(EntityRevision.objects.count(), previous_revisions)

    def test_every_affected_project_member_gets_one_notification(self) -> None:
        change = self.commit_full_split()

        notifications = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
        )
        self.assertCountEqual(
            notifications.values_list('recipient_id', flat=True),
            [self.owner.pk, self.member.pk, self.importer.pk],
        )
        owner_notification = notifications.get(recipient=self.owner)
        self.assertEqual(owner_notification.context['change_id'], change['id'])
        self.assertEqual(owner_notification.context['change_kind'], 'split')
        self.assertEqual(owner_notification.context['count'], 4)
        self.assertEqual(
            owner_notification.context['to_names'],
            'QaKopf, QaEisberg, QaRömer, QaPflück',
        )
        self.assertEqual(notifications.get(recipient=self.importer).context['count'], 2)
        self.assertEqual(
            owner_notification.context['to_species_ids'], sorted(s.pk for s in self.outputs),
        )
        self.assertEqual(owner_notification.context['from_species_ids'], [self.salat.pk])

    def test_a_deleted_project_is_neither_counted_nor_notified(self) -> None:
        from django.utils import timezone

        Project.objects.filter(pk=self.other_farm.pk).update(deleted_at=timezone.now())
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())

        preview = self.client.get(f'{API}{change["id"]}/preview/').data
        self.client.post(f'{API}{change["id"]}/commit/')

        self.assertEqual(preview['totals']['projects'], 1)
        self.assertEqual(preview['totals']['imported_crops'], 0)
        self.assertCountEqual(
            Notification.objects.values_list('recipient_id', flat=True),
            [self.owner.pk, self.member.pk],
        )

    def test_a_blocked_change_commits_nothing(self) -> None:
        change = self.create_split()

        response = self.client.post(f'{API}{change["id"]}/commit/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_change_blocked')
        self.assertIn('unmapped_entry', {b['code'] for b in response.data['blockers']})
        self.bijella.refresh_from_db()
        self.assertEqual(self.bijella.crop_species_id, self.salat.pk)
        self.assertFalse(Notification.objects.exists())

    def test_an_overlapping_draft_cannot_commit_after_the_other(self) -> None:
        first = self.create_split()
        second = self.create_split()
        for change in (first, second):
            self.map_entries(change['id'], self.full_split_mapping())
        self.client.post(f'{API}{first["id"]}/commit/')

        response = self.client.post(f'{API}{second["id"]}/commit/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertIn('stale_entry', {b['code'] for b in response.data['blockers']})
        self.assertEqual(
            CropSpeciesChange.objects.get(pk=second['id']).status, CropSpeciesChange.STATUS_DRAFT,
        )

    def test_the_commit_rechecks_each_entry_under_its_lock(self) -> None:
        from unittest import mock

        first = self.create_split()
        second = self.create_split()
        for change in (first, second):
            self.map_entries(change['id'], self.full_split_mapping())
        # The second commit read its preview before the first one moved the entries.
        stale_preview = self.client.get(f'{API}{second["id"]}/preview/').data
        self.client.post(f'{API}{first["id"]}/commit/')
        moved_to = {
            entry.pk: PublicCrop.objects.get(pk=entry.pk).crop_species_id
            for entry in (self.bijella, self.grazer, self.little_gem)
        }

        with mock.patch(
            'farm.services.crop_species_changes.build_species_change_preview',
            return_value=stale_preview,
        ):
            response = self.client.post(f'{API}{second["id"]}/commit/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_change_blocked')
        for public_crop_id, species_id in moved_to.items():
            self.assertEqual(PublicCrop.objects.get(pk=public_crop_id).crop_species_id, species_id)
        self.assertFalse(PublicCropRevision.objects.filter(species_change_id=second['id']).exists())

    def commit_with_draft_source(self, general_action: str) -> Crop:
        maikoenig_crop = self.crop(self.farm, 'Maikönig')
        PublicCrop.objects.filter(pk=self.draft.pk).update(
            source_project_crop=maikoenig_crop, source_project=self.farm,
        )
        change = self.create_split()
        self.map_entries(change['id'], {**self.full_split_mapping(), self.general: general_action})
        committed = self.client.post(f'{API}{change["id"]}/commit/')
        self.assertEqual(committed.status_code, status.HTTP_200_OK, committed.data)
        self.draft.refresh_from_db()
        return maikoenig_crop

    def test_a_moved_draft_is_not_approved_without_a_general_entry(self) -> None:
        from farm.services.public_crops import (
            VarietyPublicationParentConflict,
            approve_new_publish_proposal,
        )

        maikoenig_crop = self.commit_with_draft_source('withdraw')
        PublicCrop.objects.filter(pk=self.output_generals[self.kopfsalat.pk].pk).update(
            status=PublicCrop.STATUS_REMOVED,
        )

        with self.assertRaises(VarietyPublicationParentConflict) as raised:
            approve_new_publish_proposal(
                public_crop=self.draft, source_crop=maikoenig_crop,
                publish_as_general=False, user=self.moderator,
            )

        self.assertEqual(raised.exception.detail['code'], 'linked_parent_entry_unavailable')
        self.draft.refresh_from_db()
        self.assertEqual(self.draft.status, PublicCrop.STATUS_DRAFT)
        self.assertFalse(
            PublicCrop.objects.filter(
                crop_species=self.kopfsalat, variety='', status=PublicCrop.STATUS_PUBLISHED,
            ).exists(),
        )

    def approve_moved_draft(self, general_action: str) -> None:
        from farm.services.public_crops import approve_new_publish_proposal

        maikoenig_crop = self.commit_with_draft_source(general_action)

        approved = approve_new_publish_proposal(
            public_crop=self.draft, source_crop=maikoenig_crop,
            publish_as_general=False, user=self.moderator,
        )

        self.assertEqual(approved.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(approved.crop_species_id, self.kopfsalat.pk)
        maikoenig_crop.refresh_from_db()
        self.assertEqual(maikoenig_crop.crop_species_id, self.salat.pk)
        self.assertEqual(maikoenig_crop.source_public_crop_id, self.draft.pk)

    def test_a_moved_draft_can_be_approved_after_its_general_entry_was_withdrawn(self) -> None:
        self.approve_moved_draft('withdraw')

    def test_a_moved_draft_can_be_approved_while_its_general_entry_stays(self) -> None:
        self.approve_moved_draft('keep')

    def test_a_parked_single_correction_is_superseded_by_the_commit(self) -> None:
        parked = PublicCropSpeciesRelinkRequest.objects.create(
            public_crop=self.grazer, from_crop_species=self.salat,
            to_crop_species=self.kopfsalat, requested_by=self.moderator,
        )

        self.commit_full_split()

        parked.refresh_from_db()
        self.assertEqual(parked.status, PublicCropSpeciesRelinkRequest.STATUS_CANCELLED)

    def test_the_update_notice_offers_no_name_only_update_after_a_split(self) -> None:
        from farm.services.public_crops import public_crop_update_changes

        self.commit_full_split()

        for crop in (self.imported_bijella, self.bijella_crop):
            crop.refresh_from_db()
            fields = {field for field, _local, _remote in public_crop_update_changes(crop)}
            self.assertNotIn('name', fields)

    def relink_grazer(self) -> None:
        from farm.services.public_crops import relink_public_crop_species

        Crop.objects.filter(pk=self.grazer_crop.pk).update(growth_duration_pre_cultivation_days=60)
        PublicCrop.objects.filter(pk=self.grazer.pk).update(growth_duration_pre_cultivation_days=60)
        self.grazer_crop.refresh_from_db()
        self.grazer.refresh_from_db()

        relink_public_crop_species(
            public_crop=self.grazer, user=self.moderator, crop_species=self.eisbergsalat,
        )
        self.grazer.refresh_from_db()
        self.assertEqual(self.grazer.crop_species_id, self.eisbergsalat.pk)

    def test_a_republish_from_the_publishing_project_keeps_the_new_species(self) -> None:
        from farm.services.public_crops import publish_crop_to_public_library

        self.relink_grazer()

        for crop_species_id in (None, self.salat.pk):
            publish_crop_to_public_library(
                crop=self.grazer_crop, user=self.owner, crop_species_id=crop_species_id,
                original_language_code='de',
            )
            self.grazer.refresh_from_db()
            self.assertEqual(self.grazer.crop_species_id, self.eisbergsalat.pk)
            self.assertEqual(self.grazer.name, 'QaEisberg')
            self.grazer_crop.refresh_from_db()
            self.assertEqual(self.grazer_crop.crop_species_id, self.salat.pk)

    def prepare_republish(self) -> None:
        Crop.objects.filter(pk=self.grazer_crop.pk).update(growth_duration_pre_cultivation_days=60)
        PublicCrop.objects.filter(pk=self.grazer.pk).update(growth_duration_pre_cultivation_days=60)
        self.grazer_crop.refresh_from_db()
        self.grazer.refresh_from_db()

    def test_a_republish_after_a_local_species_correction_publishes_it(self) -> None:
        from farm.services.public_crops import publish_crop_to_public_library

        self.prepare_republish()
        Crop.objects.filter(pk=self.grazer_crop.pk).update(crop_species=self.kopfsalat)
        self.grazer_crop.refresh_from_db()

        for crop_species_id in (None, self.kopfsalat.pk):
            PublicCrop.objects.filter(pk=self.grazer.pk).update(crop_species=self.salat)
            publish_crop_to_public_library(
                crop=self.grazer_crop, user=self.owner, crop_species_id=crop_species_id,
                original_language_code='de',
            )
            self.grazer.refresh_from_db()
            self.assertEqual(self.grazer.crop_species_id, self.kopfsalat.pk)
            self.assertEqual(self.grazer.name, 'QaKopf')

    def test_a_variety_republish_does_not_follow_a_relinked_general_entry(self) -> None:
        from farm.services.public_crops import (
            build_publishing_check_result,
            publish_crop_to_public_library,
            relink_public_crop_species,
        )

        self.prepare_republish()
        runner = self.species('QaRunner', '')
        relink_public_crop_species(
            public_crop=self.general, user=self.moderator, crop_species=runner,
        )
        self.general.refresh_from_db()
        self.assertEqual(self.general.crop_species_id, runner.pk)

        for crop_species_id in (None, self.salat.pk):
            check = build_publishing_check_result(
                crop=self.grazer_crop, crop_species_id=crop_species_id,
                original_language_code='de', user=self.owner,
            )
            self.assertEqual(check.blocking_reasons, [])
            publish_crop_to_public_library(
                crop=self.grazer_crop, user=self.owner, crop_species_id=crop_species_id,
                original_language_code='de',
            )
            self.grazer.refresh_from_db()
            self.assertEqual(self.grazer.crop_species_id, self.salat.pk)
            self.grazer_crop.refresh_from_db()
            self.assertEqual(self.grazer_crop.crop_species_id, self.salat.pk)
        self.general_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)

    def test_a_republish_after_two_library_moves_keeps_the_last_species(self) -> None:
        from farm.services.public_crops import (
            publish_crop_to_public_library,
            relink_public_crop_species,
        )

        self.relink_grazer()
        relink_public_crop_species(
            public_crop=self.grazer, user=self.moderator, crop_species=self.kopfsalat,
        )

        publish_crop_to_public_library(
            crop=self.grazer_crop, user=self.owner, original_language_code='de',
        )

        self.grazer.refresh_from_db()
        self.assertEqual(self.grazer.crop_species_id, self.kopfsalat.pk)
        self.grazer_crop.refresh_from_db()
        self.assertEqual(self.grazer_crop.crop_species_id, self.salat.pk)

    def test_a_new_variety_follows_a_relinked_general_entry_in_the_library_only(self) -> None:
        from farm.services.public_crops import (
            publish_crop_to_public_library,
            relink_public_crop_species,
        )

        runner = self.species('QaRunner', '')
        relink_public_crop_species(
            public_crop=self.general, user=self.moderator, crop_species=runner,
        )

        for variety, crop_species_id in (('Tokio', None), ('Kyoto', self.salat.pk)):
            crop = self.crop(self.farm, variety)
            Crop.objects.filter(pk=crop.pk).update(growth_duration_pre_cultivation_days=60)
            crop.refresh_from_db()

            entry, _duplicates, outcome = publish_crop_to_public_library(
                crop=crop, user=self.owner, crop_species_id=crop_species_id,
                original_language_code='de',
            )

            self.assertEqual(outcome, 'created')
            self.assertEqual(entry.crop_species_id, runner.pk)
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.salat.pk)
            self.assertEqual(crop.source_public_crop_id, entry.pk)
            # A republish keeps the entry with its parent entry.
            publish_crop_to_public_library(
                crop=crop, user=self.owner, original_language_code='de',
            )
            entry.refresh_from_db()
            self.assertEqual(entry.crop_species_id, runner.pk)
        self.general_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)

    def test_a_group_the_project_moved_itself_keeps_the_parent_checks(self) -> None:
        from farm.services.public_crops import (
            PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH,
            VarietyPublicationParentConflict,
            build_publishing_check_result,
            publish_crop_to_public_library,
        )

        runner = self.species('QaRunner', '')
        tokio = self.crop(self.farm, 'Tokio')
        Crop.objects.filter(pk__in=[self.general_crop.pk, tokio.pk]).update(crop_species=runner)
        Crop.objects.filter(pk=tokio.pk).update(growth_duration_pre_cultivation_days=60)
        tokio.refresh_from_db()

        check = build_publishing_check_result(
            crop=tokio, crop_species_id=runner.pk, original_language_code='de', user=self.owner,
        )
        self.assertIn(PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH, check.blocking_reasons)
        with self.assertRaises(VarietyPublicationParentConflict) as raised:
            publish_crop_to_public_library(
                crop=tokio, user=self.owner, crop_species_id=runner.pk,
                original_language_code='de',
            )

        self.assertEqual(raised.exception.detail['code'], PUBLISH_BLOCKER_PARENT_SPECIES_MISMATCH)
        self.assertFalse(PublicCrop.objects.filter(variety='Tokio').exists())

    def test_a_republish_may_still_choose_another_species_explicitly(self) -> None:
        from farm.services.public_crops import publish_crop_to_public_library

        self.relink_grazer()
        self.general_crop.source_public_crop = None
        self.general_crop.save(update_fields=['source_public_crop'])

        publish_crop_to_public_library(
            crop=self.grazer_crop, user=self.owner, crop_species_id=self.kopfsalat.pk,
            original_language_code='de',
        )

        self.grazer.refresh_from_db()
        self.assertEqual(self.grazer.crop_species_id, self.kopfsalat.pk)
        self.assertEqual(self.grazer.name, 'QaKopf')


class SpeciesChangeRevertTests(SpeciesChangeFixture):
    def committed_change(self) -> int:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())
        self.client.post(f'{API}{change["id"]}/commit/')
        Notification.objects.all().delete()
        return change['id']

    def test_a_revert_restores_species_names_and_statuses(self) -> None:
        change_id = self.committed_change()
        self.assertEqual(self.client.get(f'{API}{change_id}/').data['revert_blockers'], [])

        response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['status'], 'reverted')
        for entry in (self.bijella, self.grazer, self.little_gem, self.draft):
            entry.refresh_from_db()
            self.assertEqual(entry.crop_species_id, self.salat.pk)
            self.assertEqual(entry.name, 'QaSalat')
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(self.general.removal_reason, '')
        self.assert_project_crops_unchanged()
        self.assertEqual(
            Notification.objects.filter(
                notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
                context__status='reverted',
            ).count(),
            3,
        )

    def test_a_later_edit_of_a_moved_entry_blocks_the_revert(self) -> None:
        change_id = self.committed_change()
        self.grazer.refresh_from_db()
        self.grazer.version += 1
        self.grazer.save(update_fields=['version'])

        response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_change_not_revertible')
        self.assertIn(
            {'code': 'entry_edited_since', 'public_crop_id': self.grazer.pk},
            response.data['blockers'],
        )
        self.bijella.refresh_from_db()
        self.assertEqual(self.bijella.crop_species_id, self.pfluecksalat.pk)

    def test_a_restored_withdrawn_entry_blocks_the_revert(self) -> None:
        change_id = self.committed_change()
        PublicCrop.objects.filter(pk=self.general.pk).update(status=PublicCrop.STATUS_PUBLISHED)

        blockers = self.client.get(f'{API}{change_id}/').data['revert_blockers']

        self.assertIn({'code': 'entry_edited_since', 'public_crop_id': self.general.pk}, blockers)

    def remove_general_again(self, reason: str) -> None:
        from farm.services.public_crops import _set_public_crop_status

        self.general.refresh_from_db()
        restored = _set_public_crop_status(
            public_crop=self.general, status=PublicCrop.STATUS_PUBLISHED, user=self.moderator,
        )
        _set_public_crop_status(
            public_crop=restored, status=PublicCrop.STATUS_REMOVED, user=self.moderator,
            reason=reason, note='',
        )

    def test_a_withdrawn_entry_removed_again_for_another_reason_blocks_the_revert(self) -> None:
        change_id = self.committed_change()
        self.remove_general_again(PublicCrop.REMOVAL_REASON_DUPLICATE)

        response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertIn(
            {'code': 'entry_edited_since', 'public_crop_id': self.general.pk},
            response.data['blockers'],
        )
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_REMOVED)

    def test_a_withdrawn_entry_reinstated_and_withdrawn_again_blocks_the_revert(self) -> None:
        change_id = self.committed_change()
        self.remove_general_again(PublicCrop.REMOVAL_REASON_SPECIES_CHANGE)

        blockers = self.client.get(f'{API}{change_id}/').data['revert_blockers']

        self.assertIn({'code': 'entry_edited_since', 'public_crop_id': self.general.pk}, blockers)

    def test_the_revert_locks_its_entries_in_order_before_checking_them(self) -> None:
        from unittest import mock

        from farm.services import crop_species_changes as service

        change_id = self.committed_change()
        calls = mock.Mock()
        with (
            mock.patch.object(
                service, '_lock_public_crops', wraps=service._lock_public_crops,
            ) as lock,
            mock.patch.object(
                service, 'species_change_revert_blockers',
                wraps=service.species_change_revert_blockers,
            ) as blockers,
        ):
            calls.attach_mock(lock, 'lock')
            calls.attach_mock(blockers, 'blockers')
            response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual([name for name, _args, _kwargs in calls.mock_calls], ['lock', 'blockers'])

    def test_a_deleted_entry_keeps_its_row_and_the_rest_can_be_reverted(self) -> None:
        change_id = self.committed_change()
        PublicCrop.objects.filter(pk=self.draft.pk).delete()

        row = CropSpeciesChangeEntry.objects.get(
            change_id=change_id, target_species=self.kopfsalat,
        )
        self.assertIsNone(row.public_crop_id)
        self.assertEqual(row.before_species_id, self.salat.pk)
        detail = self.client.get(f'{API}{change_id}/')
        self.assertEqual(detail.status_code, status.HTTP_200_OK)
        self.assertEqual(detail.data['revert_blockers'], [])
        response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.grazer.refresh_from_db()
        self.assertEqual(self.grazer.crop_species_id, self.salat.pk)

    def test_a_new_general_entry_on_the_old_species_blocks_the_revert(self) -> None:
        change_id = self.committed_change()
        newcomer = PublicCrop.objects.create(
            name='QaSalat', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.salat,
        )

        response = self.client.post(f'{API}{change_id}/revert/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertIn(
            {
                'code': 'identity_conflict', 'public_crop_id': self.general.pk,
                'conflicting_public_crop_id': newcomer.pk,
            },
            response.data['blockers'],
        )

    def test_a_new_entry_with_a_withdrawn_varietys_identity_blocks_the_revert(self) -> None:
        change = self.create_split()
        self.map_entries(change['id'], {**self.full_split_mapping(), self.bijella: 'withdraw'})
        self.assertEqual(
            self.client.post(f'{API}{change["id"]}/commit/').status_code, status.HTTP_200_OK,
        )
        newcomer = PublicCrop.objects.create(
            name='QaSalat', variety='Bijella', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.salat,
        )

        blockers = self.client.get(f'{API}{change["id"]}/').data['revert_blockers']

        self.assertIn(
            {
                'code': 'identity_conflict', 'public_crop_id': self.bijella.pk,
                'conflicting_public_crop_id': newcomer.pk,
            },
            blockers,
        )


class SpeciesChangeMergeAndSwapTests(SpeciesChangeFixture):
    def test_a_merge_moves_both_inputs_and_needs_one_general_entry(self) -> None:
        karfiol = self.species('QaKarfiol', '')
        karfiol_general = PublicCrop.objects.create(
            name='QaKarfiol', variety='', status=PublicCrop.STATUS_PUBLISHED, crop_species=karfiol,
        )
        karfiol_variety = PublicCrop.objects.create(
            name='QaKarfiol', variety='Neckarperle', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=karfiol,
        )
        target = self.species('QaBlumenkohl', '')
        change = create_species_change(
            user=self.moderator, change_type='merge',
            input_species_ids=[self.salat.pk, karfiol.pk], output_species_ids=[target.pk],
        )

        preview = build_species_change_preview(change)
        self.assertIn('identity_conflict', self.blocker_codes(preview))
        self.map_entries(change.pk, {karfiol_general: 'withdraw'})
        preview = build_species_change_preview(change)
        self.assertTrue(preview['can_commit'], preview['blockers'])

        commit_species_change(change=change, user=self.moderator)

        karfiol_variety.refresh_from_db()
        self.general.refresh_from_db()
        self.assertEqual(karfiol_variety.crop_species_id, target.pk)
        self.assertEqual(self.general.crop_species_id, target.pk)
        self.assertEqual(self.general.name, 'QaBlumenkohl')
        karfiol_general.refresh_from_db()
        self.assertEqual(karfiol_general.status, PublicCrop.STATUS_REMOVED)

    def test_a_merge_into_one_of_its_inputs_leaves_that_inputs_entries_alone(self) -> None:
        change = create_species_change(
            user=self.moderator, change_type='merge',
            input_species_ids=[self.salat.pk, self.kopfsalat.pk],
            output_species_ids=[self.kopfsalat.pk],
        )

        listed = set(change.entries.values_list('public_crop_id', flat=True))

        self.assertNotIn(self.output_generals[self.kopfsalat.pk].pk, listed)
        self.assertIn(self.bijella.pk, listed)

    def test_a_swap_maps_every_entry_to_its_output_by_default(self) -> None:
        # Projects that confirm library changes first keep their crops (automatic
        # application: test_crop_species_review.SpeciesSwapAutomaticTests).
        Project.objects.update(confirm_crop_library_changes=True)
        target = self.species('QaGarten', '')
        PublicCrop.objects.create(
            name='QaGarten', variety='Old', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=target,
        )
        change = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.salat.pk], output_species_ids=[target.pk],
        )

        preview = build_species_change_preview(change)
        self.assertEqual(preview['totals']['moved'], 5)
        self.assertTrue(preview['can_commit'], preview['blockers'])
        commit_species_change(change=change, user=self.moderator)

        for entry in (self.general, self.bijella, self.draft):
            entry.refresh_from_db()
            self.assertEqual(entry.crop_species_id, target.pk)
        self.assert_project_crops_unchanged()

    def test_a_swap_onto_an_existing_general_entry_is_a_conflict(self) -> None:
        change = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.salat.pk], output_species_ids=[self.kopfsalat.pk],
        )

        preview = build_species_change_preview(change)

        self.assertIn({
            'code': 'identity_conflict',
            'public_crop_id': self.general.pk,
            'conflicting_public_crop_id': self.output_generals[self.kopfsalat.pk].pk,
        }, preview['blockers'])


class SpeciesChangeTokenTests(SpeciesChangeFixture):
    """Drafts and the preview through a moderator's direct-edit token (#2762, #2761)."""

    def setUp(self) -> None:
        super().setUp()
        self.desk = Project.objects.create(name='Moderator desk', slug='moderator-desk')
        ProjectMembership.objects.create(user=self.moderator, project=self.desk, role='admin')

    def token(
        self, user: Any = None, *, direct: bool = True,
        scope: str = ProjectApiToken.SCOPE_WRITE, expires_in_days: float | None = 7,
    ) -> tuple[ProjectApiToken, APIClient]:
        user = user or self.moderator
        if not ProjectMembership.objects.filter(user=user, project=self.desk).exists():
            ProjectMembership.objects.create(user=user, project=self.desk, role='admin')
        token, raw = ProjectApiToken.create_token(
            project=self.desk, user=user, name='species changes', scope=scope,
            library_direct_edit=direct,
            expires_at=(
                timezone.now() + timedelta(days=expires_in_days)
                if expires_in_days is not None else None
            ),
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return token, client

    def split_payload(self) -> dict[str, Any]:
        return {
            'change_type': 'split',
            'input_species': [self.salat.pk],
            'output_species': [species.pk for species in self.outputs],
            'reason': 'Drafted by an agent.',
        }

    def test_a_moderator_token_drafts_maps_and_previews_a_change(self) -> None:
        _, client = self.token()

        created = client.post(API, self.split_payload(), format='json')
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        change_id = created.data['id']
        change = CropSpeciesChange.objects.get(pk=change_id)
        self.assertEqual(change.created_by, self.moderator)
        self.assertEqual(change.status, CropSpeciesChange.STATUS_DRAFT)

        listed = client.get(API)
        self.assertEqual(listed.status_code, status.HTTP_200_OK, listed.data)
        self.assertIn(change_id, [row['id'] for row in listed.data['results']])
        self.assertEqual(client.get(f'{API}{change_id}/').data['id'], change_id)

        patched = client.patch(f'{API}{change_id}/', {'reason': 'Lettuce types'}, format='json')
        self.assertEqual(patched.status_code, status.HTTP_200_OK, patched.data)
        self.assertEqual(patched.data['reason'], 'Lettuce types')

        mapped = client.put(f'{API}{change_id}/entries/', {'entries': [
            {'public_crop': self.general.pk, 'action': 'withdraw'},
            {'public_crop': self.grazer.pk, 'action': 'move',
             'target_species': self.eisbergsalat.pk},
            {'public_crop': self.draft.pk, 'action': 'move',
             'target_species': self.kopfsalat.pk},
        ]}, format='json')
        self.assertEqual(mapped.status_code, status.HTTP_200_OK, mapped.data)
        self.assertTrue(mapped.data['can_commit'], mapped.data['blockers'])

        preview = client.get(f'{API}{change_id}/preview/')
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertTrue(preview.data['can_commit'])
        self.assert_project_crops_unchanged()
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_PUBLISHED)

    def test_the_token_preview_names_no_other_project(self) -> None:
        change = self.create_split()
        _, client = self.token()

        token_rows = client.get(f'{API}{change["id"]}/preview/').data['entries']
        session_rows = self.client.get(f'{API}{change["id"]}/preview/').data['entries']

        token_source = next(
            row['source_crop'] for row in token_rows if row['public_crop_id'] == self.bijella.pk
        )
        session_source = next(
            row['source_crop'] for row in session_rows
            if row['public_crop_id'] == self.bijella.pk
        )
        self.assertEqual(session_source['project_name'], 'Owner farm')
        self.assertNotIn('project_name', token_source)
        self.assertEqual(token_source['project_id'], self.farm.pk)
        self.assertEqual(token_source['crop_id'], self.bijella_crop.pk)

    def map_bijella_with_private_values(self) -> int:
        """A draft whose preview shows the publishing project's private values for Bijella."""
        Crop.objects.filter(pk=self.general_crop.pk).update(
            row_spacing_m=0.3, pests_diseases='Private notes of the owner farm',
        )
        change = self.create_split()
        self.map_entries(change['id'], {self.bijella: self.pfluecksalat})
        return change['id']

    def source_crop_of(self, preview: dict[str, Any], entry: PublicCrop) -> dict[str, Any]:
        return next(
            row['source_crop'] for row in preview['entries'] if row['public_crop_id'] == entry.pk
        )

    def test_the_token_preview_names_changed_fields_without_values_or_crop_names(self) -> None:
        change_id = self.map_bijella_with_private_values()
        _, client = self.token()

        session_preview = self.client.get(f'{API}{change_id}/preview/').data
        session = self.source_crop_of(session_preview, self.bijella)
        changed = [item['field'] for item in session['changed_fields']]
        self.assertIn('row_spacing_m', changed)
        self.assertIn('pests_diseases', changed)
        self.assertEqual(session['display_name'], 'Salat (Bijella)')
        self.assertIn('old_value', session['changed_fields'][0])

        mapped = client.put(f'{API}{change_id}/entries/', {'entries': [
            {'public_crop': self.bijella.pk, 'action': 'move',
             'target_species': self.pfluecksalat.pk},
        ]}, format='json')
        self.assertEqual(mapped.status_code, status.HTTP_200_OK, mapped.data)
        responses = {
            'preview': client.get(f'{API}{change_id}/preview/').data,
            'entries': mapped.data,
        }
        for label, preview in responses.items():
            with self.subTest(label):
                source = self.source_crop_of(preview, self.bijella)
                self.assertEqual(source['changed_fields'], [{'field': name} for name in changed])
                self.assertNotIn('display_name', source)
                self.assertNotIn('project_name', source)
                self.assertEqual(source['crop_id'], self.bijella_crop.pk)
                self.assertEqual(source['project_id'], self.farm.pk)
                self.assertNotIn('Private notes', str(preview))
        self.assertNotIn('Private notes', str(client.get(f'{API}{change_id}/').data))

    def test_the_mcp_preview_carries_no_private_values(self) -> None:
        change_id = self.map_bijella_with_private_values()
        _, client = self.token()

        response = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'preview_crop_species_change', 'arguments': {'id': change_id}},
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        result = response.json()['result']
        self.assertFalse(result['isError'], result)
        source = self.source_crop_of(result['structuredContent'], self.bijella)
        self.assertIn({'field': 'pests_diseases'}, source['changed_fields'])
        self.assertNotIn('display_name', source)
        self.assertNotIn('Private notes', response.content.decode())

    def test_a_token_changes_only_the_drafts_of_its_owner(self) -> None:
        colleague = User.objects.create_user(
            username='change-colleague', email='change-colleague@example.com', password='pw',
            is_active=True,
        )
        grant_public_library_moderator_access(colleague)
        session = APIClient()
        session.force_authenticate(colleague)
        theirs = session.post(API, self.split_payload(), format='json').data
        _, client = self.token()

        patched = client.patch(f'{API}{theirs["id"]}/', {'reason': 'Rewritten'}, format='json')
        mapped = client.put(f'{API}{theirs["id"]}/entries/', {'entries': [
            {'public_crop': self.general.pk, 'action': 'withdraw'},
        ]}, format='json')

        for response in (patched, mapped):
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
            self.assertEqual(response.data['code'], 'species_change_not_own_draft')
        change = CropSpeciesChange.objects.get(pk=theirs['id'])
        self.assertEqual(change.reason, 'Drafted by an agent.')
        self.assertFalse(change.entries.filter(action='withdraw').exists())
        preview = client.get(f'{API}{theirs["id"]}/preview/')
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.patch(f'{API}{theirs["id"]}/', {'reason': 'Moderators edit in the app'},
                              format='json').status_code,
            status.HTTP_200_OK,
        )

    def test_token_draft_writes_count_as_library_writes(self) -> None:
        _, client = self.token()
        throttles = [
            UserWriteBurstRateThrottle, UserWriteRateThrottle, LibraryWriteRateThrottle,
            LibraryAdminTokenWriteRateThrottle,
        ]
        rates = {**api_settings.DEFAULT_THROTTLE_RATES, 'library_write': '3/hour'}
        cache.clear()
        with patch.object(APIView, 'throttle_classes', throttles), \
                patch.object(SimpleRateThrottle, 'THROTTLE_RATES', rates):
            created = client.post(API, self.split_payload(), format='json')
            change_id = created.data['id']
            patched = client.patch(f'{API}{change_id}/', {'reason': 'Again'}, format='json')
            mapped = client.put(f'{API}{change_id}/entries/', {'entries': [
                {'public_crop': self.general.pk, 'action': 'withdraw'},
            ]}, format='json')
            refused = client.post(API, self.split_payload(), format='json')
            read = client.get(f'{API}{change_id}/preview/')
            in_the_app = self.client.post(API, self.split_payload(), format='json')
        cache.clear()

        for response in (created, patched, mapped):
            self.assertLess(response.status_code, 300, response.data)
            self.assertIn('"library_write";q=3;w=3600', response['RateLimit-Policy'])
        self.assertEqual(refused.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(read.status_code, status.HTTP_200_OK)
        self.assertEqual(in_the_app.status_code, status.HTTP_201_CREATED)
        self.assertNotIn('library_write', in_the_app.get('RateLimit-Policy', ''))

    def test_commit_revert_and_cancel_stay_in_the_app(self) -> None:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())
        _, client = self.token()

        for action in ('commit', 'cancel', 'revert'):
            with self.subTest(action=action):
                response = client.post(f'{API}{change["id"]}/{action}/')
                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(
            CropSpeciesChange.objects.get(pk=change['id']).status,
            CropSpeciesChange.STATUS_DRAFT,
        )

        committed = self.client.post(f'{API}{change["id"]}/commit/')
        self.assertEqual(committed.status_code, status.HTTP_200_OK, committed.data)
        self.assertEqual(
            client.post(f'{API}{change["id"]}/revert/').status_code, status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            CropSpeciesChange.objects.get(pk=change['id']).status,
            CropSpeciesChange.STATUS_COMMITTED,
        )

    def test_the_rules_of_the_app_apply_to_tokens(self) -> None:
        _, client = self.token()

        one_output = client.post(API, {
            'change_type': 'split', 'input_species': [self.salat.pk],
            'output_species': [self.kopfsalat.pk],
        }, format='json')
        self.assertEqual(one_output.status_code, status.HTTP_400_BAD_REQUEST)
        session = self.client.post(API, {
            'change_type': 'split', 'input_species': [self.salat.pk],
            'output_species': [self.kopfsalat.pk],
        }, format='json')
        self.assertEqual(one_output.data['code'], session.data['code'])

        change = client.post(API, self.split_payload(), format='json').data
        withdraw_draft = client.put(f'{API}{change["id"]}/entries/', {'entries': [
            {'public_crop': self.draft.pk, 'action': 'withdraw'},
        ]}, format='json')
        self.assertEqual(withdraw_draft.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(withdraw_draft.data['code'], 'withdraw_requires_published_entry')

        self.client.post(f'{API}{change["id"]}/cancel/')
        stale = client.patch(f'{API}{change["id"]}/', {'reason': 'late'}, format='json')
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(stale.data['code'], 'species_change_not_draft')

    def test_only_a_live_moderators_bounded_direct_edit_token_gets_in(self) -> None:
        refused = {
            'ordinary write token': self.token(direct=False)[1],
            'read token': self.token(direct=True, scope=ProjectApiToken.SCOPE_READ)[1],
            'token without expiry': self.token(expires_in_days=None)[1],
            'token of a member': self.token(self.owner)[1],
        }
        for label, client in refused.items():
            with self.subTest(label):
                self.assertEqual(client.get(API).status_code, status.HTTP_403_FORBIDDEN)
                response = client.post(API, self.split_payload(), format='json')
                self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(CropSpeciesChange.objects.exists())

        superuser = User.objects.create_user(
            username='change-admin', email='change-admin@example.com', password='pw',
            is_superuser=True,
        )
        self.assertEqual(
            self.token(superuser, expires_in_days=None)[1].get(API).status_code,
            status.HTTP_200_OK,
        )

    def test_losing_the_moderator_role_ends_access_on_the_next_request(self) -> None:
        _, client = self.token()
        self.assertEqual(client.get(API).status_code, status.HTTP_200_OK)

        self.moderator.groups.clear()
        self.moderator = User.objects.get(pk=self.moderator.pk)

        self.assertEqual(client.get(API).status_code, status.HTTP_403_FORBIDDEN)
        response = client.post(API, self.split_payload(), format='json')
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_mcp_lists_the_draft_tools_for_moderator_tokens_only(self) -> None:
        moderator_token, _ = self.token()
        ordinary_token, _ = self.token(direct=False)
        tools = (
            'list_crop_species_changes', 'get_crop_species_change', 'preview_crop_species_change',
            'create_crop_species_change', 'update_crop_species_change',
            'map_crop_species_change_entries',
        )
        for name in tools:
            with self.subTest(tool=name):
                spec = MCP_TOOLS_BY_NAME[name]
                self.assertTrue(credential_allows_tool(moderator_token, spec))
                self.assertFalse(credential_allows_tool(ordinary_token, spec))

    def test_mcp_drafts_and_previews_through_the_tools(self) -> None:
        _, client = self.token()

        def call(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
            response = client.post(MCP_URL, {
                'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                'params': {'name': name, 'arguments': arguments},
            }, format='json')
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            result = response.json()['result']
            self.assertFalse(result['isError'], result)
            return result['structuredContent']

        created = call('create_crop_species_change', self.split_payload())
        preview = call('preview_crop_species_change', {'id': created['id']})

        self.assertEqual(preview['change_id'], created['id'])
        self.assertEqual(len(preview['entries']), 5)
        self.assertFalse(preview['can_commit'])
        self.assertEqual(
            CropSpeciesChange.objects.get(pk=created['id']).status,
            CropSpeciesChange.STATUS_DRAFT,
        )


class SpeciesChangePointerTests(SpeciesChangeFixture):
    """A withdrawn entry points to the change's outputs until the change is reverted."""

    def commit_split(self) -> int:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())
        response = self.client.post(f'{API}{change["id"]}/commit/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return change['id']

    def expected_successors(self) -> list[dict[str, Any]]:
        return sorted(
            (
                {
                    'crop_species_id': species.pk,
                    'display_name': species.name,
                    'public_crop_id': self.output_generals[species.pk].pk,
                }
                for species in self.outputs
            ),
            key=lambda item: item['display_name'].casefold(),
        )

    def removed_list(self) -> dict[int, dict[str, Any]]:
        response = self.client.get(PUBLIC_CROPS, {'status': 'removed'})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row['id']: row for row in response.data['results']}

    def project_crop(self, crop: Crop, user: Any = None) -> dict[str, Any]:
        client = APIClient()
        client.force_authenticate(user or self.owner)
        response = client.get(
            f'{CROPS}{crop.pk}/', HTTP_X_PROJECT_ID=str(crop.project_id),
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data

    def test_the_withdrawn_general_entry_points_to_the_split_outputs(self) -> None:
        change_id = self.commit_split()

        pointer = self.removed_list()[self.general.pk]['replaced_by']

        self.assertEqual(pointer['change_id'], change_id)
        self.assertEqual(pointer['change_type'], 'split')
        self.assertIsNotNone(pointer['committed_at'])
        self.assertEqual(pointer['successors'], self.expected_successors())

    def test_every_signed_in_reader_of_the_removed_entry_sees_where_it_went(self) -> None:
        self.commit_split()
        self.client.force_authenticate(self.outsider)

        response = self.client.get(f'{PUBLIC_CROPS}{self.general.pk}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(response.data['code'], 'public_crop_removed')
        self.assertFalse(response.data['can_restore'])
        self.assertIsNone(response.data['source_crop_id'])
        self.assertEqual(response.data['replaced_by']['successors'], self.expected_successors())

    def test_other_removed_entries_stay_a_plain_404_for_outsiders(self) -> None:
        PublicCrop.objects.filter(pk=self.grazer.pk).update(
            status=PublicCrop.STATUS_REMOVED,
            removal_reason=PublicCrop.REMOVAL_REASON_DUPLICATE,
        )
        self.client.force_authenticate(self.outsider)

        response = self.client.get(f'{PUBLIC_CROPS}{self.grazer.pk}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('code', response.data)
        self.assertNotIn('replaced_by', response.data)

    def test_api_tokens_keep_the_plain_404(self) -> None:
        self.commit_split()
        ProjectMembership.objects.create(user=self.outsider, project=self.other_farm, role='admin')
        _, raw = ProjectApiToken.create_token(
            project=self.other_farm, user=self.outsider, name='agent',
            scope=ProjectApiToken.SCOPE_READ,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        response = client.get(f'{PUBLIC_CROPS}{self.general.pk}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('replaced_by', response.data)

    def test_the_replaced_entry_is_named_only_to_moderators(self) -> None:
        self.commit_split()
        url = f'{PUBLIC_CROPS}{self.general.pk}/'

        moderator = self.client.get(url).data
        self.assertEqual(moderator['display_name'], 'QaSalat')
        self.assertEqual(moderator['variety'], '')
        self.assertEqual(moderator['removal_reason'], PublicCrop.REMOVAL_REASON_SPECIES_CHANGE)

        for user in (self.owner, self.outsider):
            with self.subTest(user=user.username):
                self.client.force_authenticate(user)
                data = self.client.get(url).data
                self.assertIsNotNone(data['replaced_by'])
                for field in ('display_name', 'variety', 'removal_reason'):
                    self.assertIsNone(data[field], field)

        self.client.force_authenticate(None)
        anonymous = self.client.get(url)
        self.assertIn(anonymous.status_code, (401, 403))
        self.assertNotIn('QaSalat', str(anonymous.data))

    def test_linked_project_crops_show_the_pointer_of_their_entry(self) -> None:
        self.commit_split()

        for crop, user in ((self.general_crop, self.owner), (self.imported_general, self.importer)):
            with self.subTest(crop=crop.pk):
                data = self.project_crop(crop, user)
                self.assertEqual(
                    data['source_public_crop_replaced_by']['successors'],
                    self.expected_successors(),
                )
                self.assertEqual(data['source_public_crop_status'], PublicCrop.STATUS_REMOVED)
        self.assertIsNone(self.project_crop(self.bijella_crop)['source_public_crop_replaced_by'])

    def test_a_revert_clears_the_pointer_everywhere(self) -> None:
        change_id = self.commit_split()
        response = self.client.post(f'{API}{change_id}/revert/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        self.assertNotIn(self.general.pk, self.removed_list())
        retrieved = self.client.get(f'{PUBLIC_CROPS}{self.general.pk}/')
        self.assertEqual(retrieved.status_code, status.HTTP_200_OK)
        self.assertIsNone(retrieved.data['replaced_by'])
        self.assertIsNone(self.project_crop(self.general_crop)['source_public_crop_replaced_by'])

    def test_an_entry_restored_and_removed_again_points_nowhere(self) -> None:
        from farm.services.public_crops import _set_public_crop_status

        self.commit_split()
        self.general.refresh_from_db()
        restored = _set_public_crop_status(
            public_crop=self.general, status=PublicCrop.STATUS_PUBLISHED, user=self.moderator,
        )
        _set_public_crop_status(
            public_crop=restored, status=PublicCrop.STATUS_REMOVED, user=self.moderator,
            reason=PublicCrop.REMOVAL_REASON_SPECIES_CHANGE, note='',
        )

        self.assertIsNone(self.removed_list()[self.general.pk]['replaced_by'])
        self.assertIsNone(self.project_crop(self.general_crop)['source_public_crop_replaced_by'])

    def test_a_list_serializer_given_a_manager_resolves_the_pointers(self) -> None:
        self.commit_split()
        request = APIRequestFactory().get(PUBLIC_CROPS)
        request.session = {}
        force_authenticate(request, user=self.moderator)
        context = {'request': APIView().initialize_request(request)}

        rows = PublicCropSerializer(PublicCrop.objects, many=True, context=context).data

        pointer = next(row for row in rows if row['id'] == self.general.pk)['replaced_by']
        self.assertEqual(pointer['change_type'], 'split')

    def test_pointer_never_names_an_output_species_that_is_not_published(self) -> None:
        self.commit_split()
        CropSpecies.objects.filter(pk=self.kopfsalat.pk).update(
            status=CropSpecies.STATUS_PROPOSED,
        )
        self.client.force_authenticate(self.outsider)

        response = self.client.get(f'{PUBLIC_CROPS}{self.general.pk}/')

        ids = [item['crop_species_id'] for item in response.data['replaced_by']['successors']]
        self.assertNotIn(self.kopfsalat.pk, ids)
        self.assertIn(self.roemersalat.pk, ids)

    def test_no_pointer_remains_when_no_output_species_is_published(self) -> None:
        self.commit_split()
        CropSpecies.objects.filter(pk__in=[species.pk for species in self.outputs]).update(
            status=CropSpecies.STATUS_PROPOSED,
        )
        self.client.force_authenticate(self.outsider)

        response = self.client.get(f'{PUBLIC_CROPS}{self.general.pk}/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertNotIn('replaced_by', response.data)
        self.assertIsNone(self.project_crop(self.general_crop)['source_public_crop_replaced_by'])

    def test_successors_link_only_published_general_entries(self) -> None:
        self.commit_split()
        PublicCrop.objects.filter(pk=self.output_generals[self.kopfsalat.pk].pk).update(
            status=PublicCrop.STATUS_WITHDRAWN,
        )

        successors = {
            item['crop_species_id']: item
            for item in self.removed_list()[self.general.pk]['replaced_by']['successors']
        }

        self.assertIsNone(successors[self.kopfsalat.pk]['public_crop_id'])
        self.assertEqual(
            successors[self.roemersalat.pk]['public_crop_id'],
            self.output_generals[self.roemersalat.pk].pk,
        )

    def retire_kopfsalat(self) -> CropSpecies:
        """Swap the split output QaKopf into QaButter, which moves QaKopf's general entry."""
        Project.objects.update(confirm_crop_library_changes=True)
        butter = self.species('QaButter', '')
        change = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.kopfsalat.pk], output_species_ids=[butter.pk],
        )
        commit_species_change(change=change, user=self.moderator)
        return butter

    def test_pointer_follows_a_successor_that_a_later_swap_retired(self) -> None:
        self.commit_split()
        butter = self.retire_kopfsalat()

        successors = {
            item['crop_species_id']: item
            for item in self.removed_list()[self.general.pk]['replaced_by']['successors']
        }

        self.assertNotIn(self.kopfsalat.pk, successors)
        self.assertEqual(successors[butter.pk], {
            'crop_species_id': butter.pk,
            'display_name': 'QaButter',
            'public_crop_id': self.output_generals[self.kopfsalat.pk].pk,
        })
        self.assertCountEqual(successors, [
            butter.pk, self.eisbergsalat.pk, self.roemersalat.pk, self.pfluecksalat.pk,
        ])

    def test_pointer_drops_a_successor_whose_chain_ends_in_no_selectable_species(self) -> None:
        self.commit_split()
        butter = self.retire_kopfsalat()
        CropSpecies.objects.filter(pk=butter.pk).update(status=CropSpecies.STATUS_REJECTED)

        ids = [
            item['crop_species_id']
            for item in self.removed_list()[self.general.pk]['replaced_by']['successors']
        ]
        self.assertNotIn(butter.pk, ids)
        self.assertNotIn(self.kopfsalat.pk, ids)

        CropSpecies.objects.filter(
            pk__in=[self.eisbergsalat.pk, self.roemersalat.pk, self.pfluecksalat.pk],
        ).update(status=CropSpecies.STATUS_PROPOSED)
        self.assertIsNone(self.removed_list()[self.general.pk]['replaced_by'])


class UnavailableEntryIdentityTests(SpeciesChangeFixture):
    """Who the 404 of an unpublished entry names, without a successor pointer (#3474)."""

    FIELDS = ('display_name', 'variety', 'removal_reason')

    def setUp(self) -> None:
        super().setUp()
        CropSpeciesTranslation.objects.create(
            species=self.salat, language_code='en', common_name='QaLettuce',
        )
        self.remove(PublicCrop.STATUS_REMOVED, PublicCrop.REMOVAL_REASON_DUPLICATE)

    def remove(self, entry_status: str, reason: str) -> None:
        PublicCrop.objects.filter(pk=self.grazer.pk).update(
            status=entry_status, removal_reason=reason,
        )

    def get_entry(self, user: Any, query: str = '') -> Any:
        self.client.force_authenticate(user)
        return self.client.get(f'{PUBLIC_CROPS}{self.grazer.pk}/{query}')

    def identity(self, response: Any) -> dict[str, Any]:
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        return {field: response.data[field] for field in self.FIELDS}

    def bearer(self, raw: str) -> APIClient:
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        return client

    def test_a_moderator_gets_the_name_in_their_language_and_the_reason(self) -> None:
        expected = {'variety': 'Grazer Krauthäuptel 2', 'removal_reason': 'duplicate'}
        for language, name in (('de', 'QaSalat'), ('en', 'QaLettuce')):
            with self.subTest(language=language):
                response = self.get_entry(self.moderator, f'?language={language}')
                self.assertEqual(self.identity(response), {'display_name': name, **expected})

    def test_the_contributor_is_told_neither_name_nor_reason_of_a_removed_entry(self) -> None:
        response = self.get_entry(self.owner)

        self.assertEqual(response.data['code'], 'public_crop_removed')
        self.assertEqual(self.identity(response), dict.fromkeys(self.FIELDS))

    def test_the_contributor_and_a_moderator_get_the_name_of_a_withdrawn_entry(self) -> None:
        self.remove(PublicCrop.STATUS_WITHDRAWN, '')

        for user in (self.owner, self.moderator):
            with self.subTest(user=user.username):
                response = self.get_entry(user, '?language=de')
                self.assertEqual(self.identity(response), {
                    'display_name': 'QaSalat', 'variety': 'Grazer Krauthäuptel 2',
                    'removal_reason': None,
                })

    def test_other_users_and_anonymous_callers_learn_nothing(self) -> None:
        for entry_status in (PublicCrop.STATUS_REMOVED, PublicCrop.STATUS_WITHDRAWN):
            with self.subTest(status=entry_status):
                self.remove(entry_status, '')
                for user in (self.outsider, self.importer, None):
                    response = self.get_entry(user)
                    self.assertGreaterEqual(response.status_code, 401)
                    for field in self.FIELDS:
                        self.assertNotIn(field, response.data)

    def test_api_tokens_are_never_told_the_name_or_reason(self) -> None:
        url = f'{PUBLIC_CROPS}{self.grazer.pk}/'
        ProjectMembership.objects.create(user=self.moderator, project=self.farm, role='member')
        superuser = User.objects.create_user(
            username='change-admin', email='change-admin@example.com', password='pw',
            is_superuser=True,
        )
        ProjectMembership.objects.create(user=superuser, project=self.farm, role='admin')
        for user, direct in (
            (self.moderator, False), (self.owner, False), (superuser, True),
        ):
            with self.subTest(user=user.username, direct=direct):
                _, raw = ProjectApiToken.create_token(
                    project=self.farm, user=user, name='agent',
                    scope=ProjectApiToken.SCOPE_WRITE, library_direct_edit=direct,
                )
                response = self.bearer(raw).get(url)

                self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
                for field in self.FIELDS:
                    self.assertIsNone(response.data.get(field), field)

    def test_mcp_connections_are_never_told_the_name_or_reason(self) -> None:
        ProjectMembership.objects.create(user=self.moderator, project=self.farm, role='member')
        oauth_app = McpOAuthClient.objects.create(
            client_id=McpOAuthClient.generate_client_id(),
            client_name='MCP client',
            redirect_uris=['https://claude.ai/api/mcp/auth_callback'],
        )
        grant = McpOAuthGrant.objects.create(
            client=oauth_app, user=self.moderator, resource='http://testserver/api/mcp',
        )
        McpOAuthGrantProject.objects.create(
            grant=grant, project=self.farm, scope=ProjectApiToken.SCOPE_READ,
        )
        client = self.bearer(McpOAuthAccessToken.create_token(grant=grant)[1])

        response = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {
                'name': 'get_public_crop',
                'arguments': {'id': self.grazer.pk, 'project_id': self.farm.pk},
            },
        }, format='json')

        result = response.json()['result']
        self.assertTrue(result['isError'], result)
        self.assertIn('No PublicCrop matches', str(result))
        for secret in ('Grazer', 'QaSalat', 'duplicate', 'removal_reason'):
            self.assertNotIn(secret, str(result))


SPECIES = '/openfarmplanner/api/crop-species/'
PLANT_HEALTH_HOSTS = '/openfarmplanner/api/plant-health/hosts/'


class SpeciesRetirementTests(SpeciesChangeFixture):
    """A committed merge or swap hides its input species from new choices (#2762, part 2d)."""

    def setUp(self) -> None:
        super().setUp()
        # Keep the projects' crops where they are, so they show the retired species.
        Project.objects.update(confirm_crop_library_changes=True)
        self.garten = self.species('QaGarten', '')

    def commit_swap(self, source: CropSpecies | None = None, target: CropSpecies | None = None):
        change = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[(source or self.salat).pk],
            output_species_ids=[(target or self.garten).pk],
        )
        return commit_species_change(change=change, user=self.moderator)

    def listed_ids(self, user: Any, **params: Any) -> set[int]:
        client = APIClient()
        client.force_authenticate(user)
        response = client.get(SPECIES, {'page_size': 1000, **params})
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return {row['id'] for row in response.data['results']}

    def crop_client(self, user: Any, project: Project) -> APIClient:
        client = APIClient()
        client.force_authenticate(user)
        client.credentials(HTTP_X_PROJECT_ID=str(project.pk))
        return client

    def test_a_swap_hides_its_input_from_species_lists_and_search(self) -> None:
        self.commit_swap()

        for user in (self.owner, self.moderator):
            with self.subTest(user=user.username):
                self.assertNotIn(self.salat.pk, self.listed_ids(user))
                self.assertNotIn(self.salat.pk, self.listed_ids(user, q='QaSalat'))
                self.assertNotIn(self.salat.pk, self.listed_ids(user, q='Lactuca sativa'))
                self.assertIn(self.garten.pk, self.listed_ids(user))

    def test_only_moderators_can_list_retired_species_on_request(self) -> None:
        self.commit_swap()

        self.assertNotIn(self.salat.pk, self.listed_ids(self.owner, include_retired='1'))
        client = APIClient()
        client.force_authenticate(self.moderator)
        response = client.get(SPECIES, {'q': 'QaSalat', 'include_retired': '1'})
        rows = {row['id']: row for row in response.data['results']}
        self.assertTrue(rows[self.salat.pk]['is_retired'])
        self.assertFalse(
            client.get(f'{SPECIES}{self.garten.pk}/').data['is_retired'],
        )
        # Retrieve keeps finding it, so existing references keep showing it.
        retrieved = client.get(f'{SPECIES}{self.salat.pk}/')
        self.assertEqual(retrieved.status_code, status.HTTP_200_OK)
        self.assertTrue(retrieved.data['is_retired'])

    def test_a_split_keeps_its_input_selectable(self) -> None:
        change = self.create_split()
        self.map_entries(change['id'], self.full_split_mapping())
        self.client.post(f'{API}{change["id"]}/commit/')

        self.assertIn(self.salat.pk, self.listed_ids(self.owner))

    def test_a_merge_retires_only_the_inputs_that_are_not_its_output(self) -> None:
        karfiol = self.species('QaKarfiol', '')
        PublicCrop.objects.create(
            name='QaKarfiol', variety='Neckarperle', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=karfiol,
        )
        change = create_species_change(
            user=self.moderator, change_type='merge',
            input_species_ids=[karfiol.pk, self.kopfsalat.pk],
            output_species_ids=[self.kopfsalat.pk],
        )
        commit_species_change(change=change, user=self.moderator)

        listed = self.listed_ids(self.owner)
        self.assertNotIn(karfiol.pk, listed)
        self.assertIn(self.kopfsalat.pk, listed)

    def test_a_revert_makes_the_species_selectable_again(self) -> None:
        change = self.commit_swap()
        response = self.client.post(f'{API}{change.pk}/revert/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        self.assertIn(self.salat.pk, self.listed_ids(self.owner))
        fresh = Project.objects.create(name='Fresh farm', slug='fresh-farm')
        ProjectMembership.objects.create(user=self.outsider, project=fresh, role='admin')
        response = self.crop_client(self.outsider, fresh).post(
            CROPS, {'name': 'Salat', 'crop_species': self.salat.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_existing_crops_keep_and_show_the_retired_species(self) -> None:
        self.commit_swap()
        client = self.crop_client(self.member, self.farm)

        shown = client.get(f'{CROPS}{self.bijella_crop.pk}/')
        self.assertEqual(shown.data['crop_species'], self.salat.pk)
        response = client.patch(
            f'{CROPS}{self.bijella_crop.pk}/',
            {'notes': 'Still lettuce', 'crop_species': self.salat.pk},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.salat.pk)

    def test_a_new_variety_may_join_the_projects_crop_group_on_the_retired_species(self) -> None:
        self.commit_swap()

        response = self.crop_client(self.member, self.farm).post(
            CROPS, {'name': 'Salat', 'variety': 'Neu', 'crop_species': self.salat.pk},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_a_retired_species_is_no_new_choice_for_a_crop(self) -> None:
        self.commit_swap()
        fresh = Project.objects.create(name='Fresh farm', slug='fresh-farm')
        ProjectMembership.objects.create(user=self.outsider, project=fresh, role='admin')
        fresh_crop = Crop.objects.create(name='Kohl', project=fresh)
        client = self.crop_client(self.outsider, fresh)

        created = client.post(
            CROPS, {'name': 'Salat', 'crop_species': self.salat.pk}, format='json',
        )
        moved = client.patch(
            f'{CROPS}{fresh_crop.pk}/', {'crop_species': self.salat.pk}, format='json',
        )

        for response in (created, moved):
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
            self.assertEqual(response.data['crop_species'][0].code, 'crop_species_retired')
            # A registered save rule, so the crop form localizes it at the field.
            body = response.json()
            self.assertEqual(
                body['field_errors'], {'crop_species': [{'code': 'crop_species_retired'}]},
            )
            self.assertIn('crop_species:crop_species_retired', response['X-Save-Validation'])
        fresh_crop.refresh_from_db()
        self.assertIsNone(fresh_crop.crop_species_id)

    def test_names_of_a_retired_species_resolve_to_its_successor(self) -> None:
        from crops.services import find_species_by_common_name

        self.commit_swap()
        fresh = Project.objects.create(name='Fresh farm', slug='fresh-farm')

        self.assertEqual(find_species_by_common_name('QaSalat'), self.garten)
        self.assertEqual(find_species_by_common_name('QaSalat', project_id=fresh.pk), self.garten)
        self.assertEqual(
            find_species_by_common_name('QaSalat', project_id=self.farm.pk), self.salat,
        )
        self.assertEqual(
            find_species_by_common_name('QaSalat', include_retired=True), self.salat,
        )
        CropSpecies.objects.filter(pk=self.garten.pk).update(status=CropSpecies.STATUS_REJECTED)
        self.assertIsNone(find_species_by_common_name('QaSalat'))

    def test_a_chain_of_swaps_resolves_to_its_last_selectable_species(self) -> None:
        from crops.services import find_species_by_common_name

        self.commit_swap()
        beet = self.species('QaBeet', '')
        self.commit_swap(self.garten, beet)

        self.assertEqual(find_species_by_common_name('QaSalat'), beet)
        self.assertEqual(find_species_by_common_name('QaGarten'), beet)

    def test_a_retired_species_is_no_relink_target(self) -> None:
        self.commit_swap()

        response = self.client.post(
            f'{PUBLIC_CROPS}{self.output_generals[self.kopfsalat.pk].pk}/relink-species/',
            {'crop_species': self.salat.pk}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], 'crop_species_retired')

    def test_a_retired_species_takes_no_new_library_entries_but_keeps_its_own(self) -> None:
        from farm.services.public_crops import resolve_publishing_crop_species

        self.commit_swap()
        crop = Crop.objects.get(pk=self.bijella_crop.pk)

        self.assertIsNone(resolve_publishing_crop_species(crop=crop, crop_species_id=None))
        self.assertIsNone(
            resolve_publishing_crop_species(crop=crop, crop_species_id=self.salat.pk),
        )
        self.assertEqual(
            resolve_publishing_crop_species(
                crop=crop, crop_species_id=None, keep_species_id=self.salat.pk,
            ),
            self.salat,
        )

    def test_a_retired_species_cannot_be_part_of_a_new_change(self) -> None:
        self.commit_swap()

        for payload, code in (
            ({'change_type': 'swap', 'input_species': [self.salat.pk],
              'output_species': [self.kopfsalat.pk]}, 'input_species_retired'),
            ({'change_type': 'swap', 'input_species': [self.kopfsalat.pk],
              'output_species': [self.salat.pk]}, 'output_species_retired'),
        ):
            with self.subTest(code=code):
                response = self.client.post(API, payload, format='json')
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['code'], code)
                self.assertEqual(response.data['species_ids'], [self.salat.pk])

    def test_a_draft_that_predates_the_retirement_is_blocked(self) -> None:
        draft = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.kopfsalat.pk], output_species_ids=[self.salat.pk],
        )
        self.commit_swap()

        preview = build_species_change_preview(draft)

        self.assertIn(
            {'code': 'output_species_retired', 'species_id': self.salat.pk}, preview['blockers'],
        )
        self.assertFalse(preview['can_commit'])

    def test_agents_cannot_choose_a_retired_species_through_mcp(self) -> None:
        self.commit_swap()
        fresh = Project.objects.create(name='Agent farm', slug='agent-farm')
        ProjectMembership.objects.create(user=self.outsider, project=fresh, role='admin')
        _, raw = ProjectApiToken.create_token(
            project=fresh, user=self.outsider, name='agent', scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        response = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'create_crop', 'arguments': {
                'name': 'Salat', 'crop_species': self.salat.pk,
            }},
        }, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        result = response.json()['result']
        self.assertTrue(result['isError'], result)
        self.assertIn('crop_species_retired', response.content.decode())
        self.assertFalse(Crop.objects.filter(project=fresh).exists())

    def draft_swap(self) -> dict[str, Any]:
        response = self.client.post(API, {
            'change_type': 'swap',
            'input_species': [self.salat.pk],
            'output_species': [self.garten.pk],
        }, format='json')
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        return response.data

    def fresh_project(self, slug: str) -> Project:
        project = Project.objects.create(name=slug, slug=slug)
        ProjectMembership.objects.create(user=self.outsider, project=project, role='admin')
        return project

    def test_a_swap_cannot_keep_an_entry_on_the_species_it_retires(self) -> None:
        change = self.draft_swap()

        response = self.map_entries(change['id'], {self.general: 'keep'})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'keep_on_retired_species')
        self.assertEqual(
            CropSpeciesChangeEntry.objects.get(public_crop=self.general).action, 'move',
        )

    def test_a_keep_mapped_before_the_rule_blocks_the_commit(self) -> None:
        change = self.draft_swap()
        CropSpeciesChangeEntry.objects.filter(public_crop=self.general).update(
            action='keep', target_species=None,
        )

        preview = self.client.get(f'{API}{change["id"]}/preview/').data
        self.assertIn({
            'code': 'kept_on_retired_species',
            'public_crop_id': self.general.pk,
            'species_id': self.salat.pk,
        }, preview['blockers'])
        self.assertFalse(preview['can_commit'])
        response = self.client.post(f'{API}{change["id"]}/commit/')

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(CropSpeciesChange.objects.get(pk=change['id']).status, 'draft')
        self.general.refresh_from_db()
        self.assertEqual(self.general.crop_species_id, self.salat.pk)

    def test_an_entry_withdrawn_by_a_swap_cannot_be_restored_on_the_retired_species(self) -> None:
        PublicCrop.objects.create(
            name='QaGarten', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.garten,
        )
        change = self.draft_swap()
        self.assertEqual(
            self.map_entries(change['id'], {self.general: 'withdraw'}).status_code,
            status.HTTP_200_OK,
        )
        response = self.client.post(f'{API}{change["id"]}/commit/')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_REMOVED)

        response = self.client.post(f'/openfarmplanner/api/public-crops/{self.general.pk}/restore/')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], 'crop_species_retired')
        self.general.refresh_from_db()
        self.assertEqual(self.general.status, PublicCrop.STATUS_REMOVED)

    def legacy_entry_on_retired_species(self, variety: str = 'Legacy Butterhead') -> PublicCrop:
        """An entry left published on a retired species, as before keeping was refused."""
        if not CropSpeciesChange.objects.filter(status=CropSpeciesChange.STATUS_COMMITTED).exists():
            self.commit_swap()
        return PublicCrop.objects.create(
            name='QaSalat', variety=variety, status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.salat, created_by=self.owner, original_language_code='de',
        )

    def test_an_entry_on_a_retired_species_is_not_imported_into_a_project_without_it(
        self,
    ) -> None:
        entry = self.legacy_entry_on_retired_species()
        general = self.legacy_entry_on_retired_species(variety='')
        fresh = self.fresh_project('fresh-import')
        client = self.crop_client(self.outsider, fresh)

        responses = {
            'import': client.post(
                f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {}, format='json',
            ),
            'import-selection': client.post(
                f'/openfarmplanner/api/public-crops/{general.pk}/import-selection/', {
                    'expected_project_id': fresh.pk,
                    'decisions': [
                        {'public_crop_id': general.pk, 'base_version': general.version},
                        {'public_crop_id': entry.pk, 'base_version': entry.version},
                    ],
                }, format='json',
            ),
        }
        for name, response in responses.items():
            with self.subTest(path=name):
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'crop_species_retired')
        batch = client.post('/openfarmplanner/api/public-crops/import-batch/', {
            'expected_project_id': fresh.pk,
            'request_id': '7c1f4a52-3a1e-4d8b-9a59-2762d0000001',
            'groups': [{'parent_id': general.pk, 'decisions': [
                {'public_crop_id': general.pk, 'base_version': general.version},
            ]}],
        }, format='json')
        self.assertEqual(batch.status_code, status.HTTP_200_OK, batch.data)
        self.assertEqual(batch.data['groups'][0]['error_code'], 'crop_species_retired')
        self.assertFalse(Crop.objects.filter(project=fresh).exists())

    def test_an_entry_on_a_retired_species_is_not_linked_to_a_crop_of_another_species(
        self,
    ) -> None:
        entry = self.legacy_entry_on_retired_species()
        fresh = self.fresh_project('fresh-link')
        crop = Crop.objects.create(
            project=fresh, name='Gartensalat', variety='Legacy Butterhead',
            crop_species=self.garten,
        )
        client = self.crop_client(self.outsider, fresh)

        for path in ('link-public-crop', 'copy-public-crop'):
            with self.subTest(path=path):
                response = client.post(f'{CROPS}{crop.pk}/{path}/', {
                    'public_crop_id': entry.pk, 'base_version': entry.version,
                    'pull_fields': [], 'expected_updated_at': crop.updated_at.isoformat(),
                }, format='json')
                self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
                self.assertEqual(response.data['code'], 'crop_species_retired')
                crop.refresh_from_db()
                self.assertEqual(crop.crop_species_id, self.garten.pk)
                self.assertIsNone(crop.source_public_crop_id)

    def test_a_project_that_grows_the_retired_species_may_still_import_its_entries(self) -> None:
        entry = self.legacy_entry_on_retired_species()

        response = self.crop_client(self.owner, self.farm).post(
            f'/openfarmplanner/api/public-crops/{entry.pk}/import/', {}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['crop']['crop_species'], self.salat.pk)

    def test_the_sheet_import_preview_names_the_successor_of_a_retired_name(self) -> None:
        self.commit_swap()
        fresh = self.fresh_project('fresh-sheet')
        url = f'{CROPS}import/preview/?companion_note_language=de'

        fresh_rows = self.crop_client(self.outsider, fresh).post(
            url, [{'name': 'QaSalat'}, {'name': 'QaGarten'}], format='json',
        ).data['results']
        own_rows = self.crop_client(self.owner, self.farm).post(
            url, [{'name': 'QaSalat', 'variety': 'Neu'}], format='json',
        ).data['results']

        self.assertEqual(fresh_rows[0]['status'], 'create')
        self.assertEqual(fresh_rows[0]['species_successor'], {
            'retired_species_id': self.salat.pk,
            'crop_species_id': self.garten.pk,
            'display_name': 'QaGarten',
        })
        # Not a hint for a name of a selectable species, nor where the project grows it.
        self.assertNotIn('species_successor', fresh_rows[1])
        self.assertEqual(own_rows[0]['status'], 'create')
        self.assertNotIn('species_successor', own_rows[0])

    def test_proposing_the_name_of_a_retired_species_names_its_successor(self) -> None:
        self.commit_swap()
        client = APIClient()
        client.force_authenticate(self.owner)

        response = client.post(SPECIES, {
            'name': 'qasalat',
            'translations': [{'language_code': 'de', 'common_name': 'qasalat'}],
        }, format='json', HTTP_ACCEPT_LANGUAGE='de')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertEqual(response.data['code'], 'crop_species_name_retired')
        self.assertEqual(response.data['successor'], {
            'id': self.garten.pk, 'name': 'QaGarten', 'display_name': 'QaGarten',
        })
        self.assertFalse(CropSpecies.objects.filter(name='qasalat').exists())

    def test_proposing_a_name_that_still_names_a_selectable_species_is_refused_as_before(
        self,
    ) -> None:
        self.commit_swap()
        client = APIClient()
        client.force_authenticate(self.owner)

        response = client.post(SPECIES, {'name': 'QaGarten'}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertIn('name', response.data)
        self.assertNotEqual(response.data.get('code'), 'crop_species_name_retired')

    def test_a_retired_species_gets_no_new_plant_health_host_link(self) -> None:
        entry = PlantHealthEntry.objects.create(
            name='Synthetic leaf spot', kind='pest', scientific_name='Syntheticus folii',
            status=PlantHealthEntry.STATUS_PUBLISHED,
        )
        archived = PlantHealthHost.objects.create(
            entry=entry, species=self.salat, variety_name='', is_active=False,
        )
        self.commit_swap()
        client = APIClient()
        client.force_authenticate(self.moderator)
        source = {'url': 'https://example.org/synthetic-host', 'title': 'Synthetic host evidence'}

        def link(variety: str) -> Any:
            return client.post(PLANT_HEALTH_HOSTS, {
                'entry': entry.pk, 'species': self.salat.pk,
                'variety_name': variety, 'sources': [source],
            }, format='json')

        refused = link('Maikönig')
        self.assertEqual(refused.status_code, status.HTTP_400_BAD_REQUEST, refused.data)
        self.assertEqual(refused.data['species'][0].code, 'crop_species_retired')
        self.assertFalse(PlantHealthHost.objects.filter(variety_name='Maikönig').exists())

        restored = link('')
        self.assertEqual(restored.status_code, status.HTTP_201_CREATED, restored.data)
        self.assertEqual(restored.data['id'], archived.pk)

        successor = client.post(PLANT_HEALTH_HOSTS, {
            'entry': entry.pk, 'species': self.garten.pk, 'sources': [source],
        }, format='json')
        self.assertEqual(successor.status_code, status.HTTP_201_CREATED, successor.data)

    def test_a_retired_species_group_is_no_companion_target_by_name(self) -> None:
        CropSpecies.objects.filter(pk=self.salat.pk).update(is_species_group=True)
        self.commit_swap()
        groups = SpeciesGroupIndex()

        for name in ('QaSalat', 'Lactuca sativa', 'QaSalat (alle Kulturarten)'):
            with self.subTest(name=name):
                self.assertIsNone(groups.find_group_by_name(name))
                self.assertIsNone(groups.find_group_by_name(name, strip_suffix=True))
        self.assertEqual(groups.group_by_id(self.salat.pk), self.salat)
        target = CompanionNameResolver(self.farm.pk).resolve('QaSalat', create=False)
        self.assertNotEqual(target.type, TARGET_SPECIES)

    def test_the_agent_import_preview_names_the_successor_of_a_retired_name(self) -> None:
        self.commit_swap()
        fresh = self.fresh_project('agent-import-farm')
        _, raw = ProjectApiToken.create_token(
            project=fresh, user=self.outsider, name='agent', scope=ProjectApiToken.SCOPE_WRITE,
        )
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        expected = {
            'retired_species_id': self.salat.pk,
            'crop_species_id': self.garten.pk,
            'display_name': 'QaGarten',
        }

        rest = client.post(
            '/openfarmplanner/api/crop-imports/preview/',
            {'items': [{'name': 'QaSalat'}, {'name': 'QaGarten'}]}, format='json',
        )
        self.assertEqual(rest.status_code, status.HTTP_200_OK, rest.data)
        retired_row, plain_row = rest.data['items']
        self.assertEqual(retired_row['action'], 'create')
        self.assertEqual(retired_row['species_successor'], expected)
        self.assertEqual(
            [(w['code'], w['field']) for w in retired_row['warnings']],
            [('crop_species_successor', 'name')],
        )
        self.assertIn('QaGarten', retired_row['warnings'][0]['message'])
        self.assertIsNone(plain_row['species_successor'])
        self.assertEqual(plain_row['warnings'], [])
        self.assertTrue(rest.data['has_warnings'])

        mcp = client.post(MCP_URL, {
            'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
            'params': {'name': 'preview_crop_import', 'arguments': {
                'items': [{'name': 'QaSalat'}],
            }},
        }, format='json')
        result = mcp.json()['result']
        self.assertFalse(result.get('isError'), result)
        draft = result['structuredContent']
        self.assertEqual(draft['items'][0]['species_successor'], expected)

        applied = client.post(
            f"/openfarmplanner/api/crop-imports/{draft['draft_id']}/apply/",
            {'checksum': draft['checksum'], 'acknowledge_warnings': True, 'confirm': True},
            format='json',
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK, applied.data)
        self.assertEqual(
            Crop.objects.get(project=fresh, name='QaSalat').crop_species_id, self.garten.pk,
        )
