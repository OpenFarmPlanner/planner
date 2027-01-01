"""The project review of a committed crop species change: apply, change or keep (#2762).

Builds on the split fixture of ``test_crop_species_changes``: the owner's farm
published "Salat" plus three varieties of three lettuce types, and another
farm imported the general entry and one variety. After the moderator commits
the split, both projects review their crops themselves.
"""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from django.db import transaction
from django.test import override_settings
from rest_framework import status

from crops.models import CropSpecies
from farm.models import (
    BatchOperation,
    Crop,
    CropSpeciesChange,
    EntityRevision,
    Project,
    PublicCrop,
)
from farm.services.crop_species_changes import (
    commit_species_change,
    create_species_change,
    revert_species_change,
    set_species_change_entries,
)
from farm.services.crop_species_review import review_items
from farm.tests.test_crop_species_changes import SpeciesChangeFixture
from notifications.models import Notification

REVIEW = '/openfarmplanner/api/crops/library-species-review/'


class SpeciesReviewFixture(SpeciesChangeFixture):
    def setUp(self) -> None:
        super().setUp()
        self.change = self.commit_split()
        self.client.force_authenticate(self.member)

    def commit_split(self) -> CropSpeciesChange:
        change = create_species_change(
            user=self.moderator, change_type='split',
            input_species_ids=[self.salat.pk],
            output_species_ids=[species.pk for species in self.outputs],
        )
        set_species_change_entries(change=change, user=self.moderator, mappings=[
            {
                'public_crop': entry.pk,
                'action': 'move' if not isinstance(value, str) else value,
                'target_species': value.pk if not isinstance(value, str) else None,
            }
            for entry, value in self.full_split_mapping().items()
        ])
        return commit_species_change(change=change, user=self.moderator)

    def headers(self, project: Any = None) -> dict[str, str]:
        return {
            'HTTP_X_PROJECT_ID': str((project or self.farm).pk),
            'HTTP_ACCEPT_LANGUAGE': 'de',
        }

    def keep_varieties(self, *crops: Crop) -> list[dict[str, Any]]:
        """Keep decisions for the reviewed Salat varieties a general crop would leave behind."""
        crops = crops or (self.bijella_crop, self.grazer_crop, self.little_gem_crop)
        return [{'crop_id': crop.pk, 'action': 'keep'} for crop in crops]

    def review(self, project: Any = None) -> dict[int, dict[str, Any]]:
        response = self.client.get(REVIEW, **self.headers(project))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return {item['crop_id']: item for item in response.data['items']}

    def apply(self, decisions: list[dict[str, Any]], project: Any = None, **extra: Any) -> Any:
        """Post decisions; each one sends the entry species its crop currently shows."""
        project = project or self.farm
        decisions = [
            {
                'expected_entry_species_id': Crop.objects.select_related('source_public_crop')
                .get(pk=decision['crop_id']).source_public_crop.crop_species_id,
                **decision,
            }
            for decision in decisions
        ]
        return self.client.post(
            f'{REVIEW}apply/',
            {
                'expected_project_id': project.pk,
                'request_id': str(extra.pop('request_id', uuid4())),
                'decisions': decisions,
            },
            format='json',
            **self.headers(project),
        )


class SpeciesReviewListTests(SpeciesReviewFixture):
    def test_every_linked_crop_of_the_publishing_project_waits_for_a_decision(self) -> None:
        items = self.review()

        self.assertCountEqual(items, [
            self.general_crop.pk, self.bijella_crop.pk, self.grazer_crop.pk,
            self.little_gem_crop.pk,
        ])
        bijella = items[self.bijella_crop.pk]
        self.assertEqual(bijella['kind'], 'moved')
        self.assertEqual(bijella['suggested_species_id'], self.pfluecksalat.pk)
        self.assertEqual(bijella['change_id'], self.change.pk)
        self.assertEqual(bijella['change_type'], 'split')
        self.assertEqual(
            [option['species']['id'] for option in bijella['options']][0], self.pfluecksalat.pk,
        )
        self.assertCountEqual(
            [option['species']['id'] for option in bijella['options']],
            [species.pk for species in self.outputs],
        )
        suggested = bijella['options'][0]
        self.assertEqual(suggested['new_display_name'], 'QaPflück (Bijella)')
        self.assertEqual(suggested['general_crop'], {'name': 'QaPflück', 'source': 'library'})
        self.assertIsNone(suggested['blocked_reason'])

    def test_a_crop_from_the_withdrawn_general_entry_has_no_suggestion(self) -> None:
        general = self.review()[self.general_crop.pk]

        self.assertEqual(general['kind'], 'withdrawn')
        self.assertIsNone(general['suggested_species_id'])
        self.assertCountEqual(
            [option['species']['id'] for option in general['options']],
            [species.pk for species in self.outputs],
        )
        self.assertFalse(general['is_variety'])

    def test_an_importing_project_reviews_its_own_crops_only(self) -> None:
        self.client.force_authenticate(self.importer)

        items = self.review(self.other_farm)

        self.assertCountEqual(items, [self.imported_general.pk, self.imported_bijella.pk])

    def test_a_variety_shows_the_values_it_would_inherit_differently(self) -> None:
        self.general_crop.growth_duration_days = 60
        self.general_crop.save()
        library_general = self.output_generals[self.pfluecksalat.pk]
        library_general.growth_duration_days = 45
        library_general.save()

        option = self.review()[self.bijella_crop.pk]['options'][0]

        self.assertIn(
            {'field': 'growth_duration_pre_cultivation_days', 'old_value': 60, 'new_value': 45},
            option['changed_values'],
        )

    def test_the_crop_list_flags_crops_waiting_for_review(self) -> None:
        response = self.client.get('/openfarmplanner/api/crops/', **self.headers())

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        rows = response.data['results'] if isinstance(response.data, dict) else response.data
        flags = {row['id']: row['library_species_review'] for row in rows}
        self.assertTrue(flags[self.bijella_crop.pk])
        self.assertTrue(flags[self.general_crop.pk])

    def test_a_crop_the_project_moved_itself_is_no_review_item(self) -> None:
        relinked = PublicCrop.objects.create(
            name='QaKopf', variety='Own', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.kopfsalat,
        )
        own = Crop.objects.create(
            name='Salat', variety='Own', crop_species=self.salat, project=self.farm,
            source_public_crop=relinked, source_public_version=relinked.version,
        )

        self.assertNotIn(own.pk, self.review())

    def test_only_members_of_the_active_project_can_read_its_review(self) -> None:
        self.client.force_authenticate(self.outsider)

        response = self.client.get(REVIEW, **self.headers())

        self.assertIn(response.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))


class SpeciesReviewApplyTests(SpeciesReviewFixture):
    def test_applying_a_suggestion_moves_renames_and_imports_the_general_crop(self) -> None:
        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'apply',
            'species_id': self.pfluecksalat.pk, 'rename': True,
        }])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.pfluecksalat.pk)
        self.assertEqual(self.bijella_crop.name, 'QaPflück')
        self.assertEqual(self.bijella_crop.variety, 'Bijella')
        self.assertFalse(self.bijella_crop.is_modified_from_source)
        general = Crop.objects.get(
            project=self.farm, crop_species=self.pfluecksalat, variety_normalized__isnull=True,
        )
        self.assertEqual(
            general.source_public_crop_id, self.output_generals[self.pfluecksalat.pk].pk,
        )
        self.assertEqual(response.data['applied_count'], 1)
        self.assertEqual(response.data['created_general_count'], 1)
        batch = BatchOperation.objects.get(pk=response.data['batch_id'])
        self.assertEqual(batch.context['source'], 'library_species_review')
        self.assertNotIn(self.bijella_crop.pk, self.review())
        # Nothing else in the project moved.
        for crop in (self.general_crop, self.grazer_crop, self.little_gem_crop):
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, self.salat.pk)

    def test_apply_without_rename_keeps_the_name(self) -> None:
        response = self.apply([{
            'crop_id': self.grazer_crop.pk, 'action': 'apply',
            'species_id': self.eisbergsalat.pk, 'rename': False,
        }])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.grazer_crop.refresh_from_db()
        self.assertEqual(self.grazer_crop.crop_species_id, self.eisbergsalat.pk)
        self.assertEqual(self.grazer_crop.name, 'Salat')

    def test_another_output_can_be_chosen(self) -> None:
        response = self.apply([{
            'crop_id': self.little_gem_crop.pk, 'action': 'apply',
            'species_id': self.kopfsalat.pk, 'rename': True,
        }])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.little_gem_crop.refresh_from_db()
        self.assertEqual(self.little_gem_crop.crop_species_id, self.kopfsalat.pk)

    def test_keeping_a_crop_hides_it_until_the_entry_moves_again(self) -> None:
        response = self.apply([{'crop_id': self.general_crop.pk, 'action': 'keep'}])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)
        self.assertEqual(self.general_crop.library_species_kept_id, self.salat.pk)
        self.assertNotIn(self.general_crop.pk, self.review())
        self.assertEqual(response.data['kept_count'], 1)

    def test_a_kept_variety_comes_back_when_its_entry_moves_again(self) -> None:
        self.apply([{'crop_id': self.bijella_crop.pk, 'action': 'keep'}])
        self.assertNotIn(self.bijella_crop.pk, self.review())

        revert_species_change(change=self.change, user=self.moderator)
        swap = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.salat.pk], output_species_ids=[self.roemersalat.pk],
        )
        # A swap retires its input, so nothing may be kept on it (#2762).
        set_species_change_entries(change=swap, user=self.moderator, mappings=[
            *(
                {
                    'public_crop': entry.pk, 'action': 'move',
                    'target_species': self.roemersalat.pk,
                }
                for entry in (self.bijella, self.grazer, self.little_gem, self.draft)
            ),
            {'public_crop': self.general.pk, 'action': 'withdraw'},
        ])
        commit_species_change(change=swap, user=self.moderator)

        item = self.review()[self.bijella_crop.pk]
        self.assertEqual(item['suggested_species_id'], self.roemersalat.pk)
        self.assertEqual(item['change_type'], 'swap')

    def test_applying_a_general_crop_takes_the_shown_varieties_along(self) -> None:
        private = Crop.objects.create(
            name='Salat', variety='Eigene', crop_species=self.salat, project=self.farm,
        )
        item = self.review()[self.general_crop.pk]
        self.assertEqual(
            [variety['crop_id'] for variety in item['group_varieties']], [private.pk],
        )

        response = self.apply([{
            'crop_id': self.general_crop.pk, 'action': 'apply',
            'species_id': self.kopfsalat.pk, 'rename': True, 'variety_ids': [private.pk],
        }, *self.keep_varieties()])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general_crop.refresh_from_db()
        private.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.kopfsalat.pk)
        self.assertEqual(self.general_crop.name, 'QaKopf')
        self.assertEqual(private.crop_species_id, self.kopfsalat.pk)
        self.assertEqual(private.name, 'QaKopf')
        # The reviewed varieties are never moved along without their own decision.
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.salat.pk)
        self.assertEqual(response.data['moved_variety_count'], 1)

    def test_a_variety_not_shown_with_the_general_crop_is_refused(self) -> None:
        response = self.apply([{
            'crop_id': self.general_crop.pk, 'action': 'apply',
            'species_id': self.kopfsalat.pk, 'variety_ids': [self.bijella_crop.pk],
        }, *self.keep_varieties(self.grazer_crop, self.little_gem_crop)])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_stale')
        self.general_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)

    def test_apply_all_suggestions_leaves_each_variety_under_its_own_general_crop(self) -> None:
        response = self.apply([
            {'crop_id': crop.pk, 'action': 'apply', 'species_id': species.pk, 'rename': True}
            for crop, species in (
                (self.bijella_crop, self.pfluecksalat),
                (self.grazer_crop, self.eisbergsalat),
                (self.little_gem_crop, self.roemersalat),
            )
        ])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        for crop, species in (
            (self.bijella_crop, self.pfluecksalat),
            (self.grazer_crop, self.eisbergsalat),
            (self.little_gem_crop, self.roemersalat),
        ):
            crop.refresh_from_db()
            self.assertEqual(crop.crop_species_id, species.pk)
            self.assertTrue(Crop.objects.filter(
                project=self.farm, crop_species=species, variety_normalized__isnull=True,
            ).exists())
        self.assertEqual(response.data['created_general_count'], 3)

    def test_a_general_crop_lists_the_reviewed_varieties_it_would_leave_behind(self) -> None:
        Crop.objects.filter(pk=self.general_crop.pk).update(growth_duration_pre_cultivation_days=60)
        Crop.objects.filter(pk=self.grazer_crop.pk).update(
            growth_duration_pre_cultivation_days=None,
        )

        item = self.review()[self.general_crop.pk]

        self.assertEqual(item['library_entry']['crop_species_id'], self.salat.pk)
        for option in item['options']:
            left = {variety['crop_id']: variety for variety in option['left_behind_varieties']}
            self.assertCountEqual(
                left, [self.bijella_crop.pk, self.grazer_crop.pk, self.little_gem_crop.pk],
            )
            self.assertIn(
                {
                    'field': 'growth_duration_pre_cultivation_days',
                    'old_value': 60, 'new_value': None,
                },
                left[self.grazer_crop.pk]['changed_values'],
            )
        variety_options = self.review()[self.bijella_crop.pk]['options']
        self.assertTrue(all(option['left_behind_varieties'] == [] for option in variety_options))

    def test_a_general_crop_is_not_applied_while_its_reviewed_varieties_wait(self) -> None:
        response = self.apply([
            {'crop_id': self.general_crop.pk, 'action': 'apply', 'species_id': self.kopfsalat.pk},
            # "Later" for Little Gem: no decision of its own.
            *self.keep_varieties(self.bijella_crop, self.grazer_crop),
        ])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_group_undecided')
        self.assertEqual(response.data['crop_id'], self.general_crop.pk)
        self.general_crop.refresh_from_db()
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)
        self.assertIsNone(self.bijella_crop.library_species_kept_id)

    def test_keep_and_another_species_count_as_decisions_for_left_varieties(self) -> None:
        response = self.apply([
            {'crop_id': self.general_crop.pk, 'action': 'apply', 'species_id': self.kopfsalat.pk},
            {'crop_id': self.bijella_crop.pk, 'action': 'apply', 'species_id': self.roemersalat.pk},
            *self.keep_varieties(self.grazer_crop, self.little_gem_crop),
        ])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.grazer_crop.refresh_from_db()
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.grazer_crop.crop_species_id, self.salat.pk)
        self.assertEqual(self.bijella_crop.crop_species_id, self.roemersalat.pk)

    def test_a_decision_on_an_entry_species_the_user_did_not_see_is_stale(self) -> None:
        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'keep',
            'expected_entry_species_id': self.roemersalat.pk,
        }])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_stale')
        self.bijella_crop.refresh_from_db()
        self.assertIsNone(self.bijella_crop.library_species_kept_id)
        self.assertIn(self.bijella_crop.pk, self.review())

    def test_keep_stores_the_entry_species_the_user_saw(self) -> None:
        seen = self.review()[self.bijella_crop.pk]['library_entry']['crop_species_id']

        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'keep', 'expected_entry_species_id': seen,
        }])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.library_species_kept_id, seen)

    def test_the_spreadsheet_import_diff_does_not_build_the_review(self) -> None:
        from unittest import mock

        from farm.services.crop_import.spreadsheet import compute_crop_diff

        with mock.patch('farm.crops.serializers.crops.species_review_crop_ids') as review:
            compute_crop_diff(self.bijella_crop, {'notes': 'Neu'}, {})

        review.assert_not_called()

    def test_a_general_crop_cannot_move_onto_a_species_with_its_own_general_crop(self) -> None:
        Crop.objects.create(name='Kopf', variety='', crop_species=self.kopfsalat, project=self.farm)
        option = next(
            option for option in self.review()[self.general_crop.pk]['options']
            if option['species']['id'] == self.kopfsalat.pk
        )
        self.assertEqual(option['blocked_reason'], 'general_crop_exists')

        response = self.apply([{
            'crop_id': self.general_crop.pk, 'action': 'apply', 'species_id': self.kopfsalat.pk,
        }, *self.keep_varieties()])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_identity_conflict')
        self.assertEqual(response.data['crop_id'], self.general_crop.pk)

    def test_a_failed_decision_rolls_back_the_whole_review(self) -> None:
        Crop.objects.create(name='Kopf', variety='', crop_species=self.kopfsalat, project=self.farm)

        response = self.apply([
            {
                'crop_id': self.bijella_crop.pk, 'action': 'apply',
                'species_id': self.pfluecksalat.pk,
            },
            {'crop_id': self.general_crop.pk, 'action': 'apply', 'species_id': self.kopfsalat.pk},
            *self.keep_varieties(self.grazer_crop, self.little_gem_crop),
        ])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_identity_conflict')
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.salat.pk)

    def test_a_crop_of_another_project_cannot_be_decided(self) -> None:
        response = self.apply([{
            'crop_id': self.imported_bijella.pk, 'action': 'apply',
            'species_id': self.pfluecksalat.pk,
        }])

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_stale')
        self.imported_bijella.refresh_from_db()
        self.assertEqual(self.imported_bijella.crop_species_id, self.salat.pk)

    def test_the_expected_project_must_be_the_active_one(self) -> None:
        response = self.client.post(
            f'{REVIEW}apply/',
            {
                'expected_project_id': self.other_farm.pk, 'request_id': str(uuid4()),
                'decisions': [{
                    'crop_id': self.bijella_crop.pk, 'action': 'keep',
                    'expected_entry_species_id': self.pfluecksalat.pk,
                }],
            },
            format='json', **self.headers(),
        )

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(response.data['code'], 'species_review_project_changed')

    def test_a_proposed_species_cannot_be_chosen(self) -> None:
        proposed = self.species('QaNeu', '')
        proposed.status = 'proposed'
        proposed.save(update_fields=['status'])

        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'apply', 'species_id': proposed.pk,
        }])

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['code'], 'species_review_species_unavailable')

    def test_an_exact_retry_returns_the_same_receipt(self) -> None:
        request_id = uuid4()
        decisions = [{'crop_id': self.general_crop.pk, 'action': 'keep'}]
        first = self.apply(decisions, request_id=request_id)
        second = self.apply(decisions, request_id=request_id)

        self.assertEqual(first.status_code, status.HTTP_200_OK)
        self.assertEqual(second.status_code, status.HTTP_200_OK)
        self.assertEqual(first.data['batch_id'], second.data['batch_id'])

    def test_other_species_option_previews_any_published_species(self) -> None:
        response = self.client.get(
            f'{REVIEW}option/',
            {'crop_id': self.bijella_crop.pk, 'species_id': self.kopfsalat.pk},
            **self.headers(),
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['species']['id'], self.kopfsalat.pk)
        self.assertEqual(response.data['general_crop'], {'name': 'QaKopf', 'source': 'library'})


class SpeciesReviewUndoTests(SpeciesReviewFixture):
    def test_the_member_who_applied_can_undo_the_whole_review(self) -> None:
        response = self.apply([
            {
                'crop_id': self.bijella_crop.pk, 'action': 'apply',
                'species_id': self.pfluecksalat.pk, 'rename': True,
            },
            {'crop_id': self.general_crop.pk, 'action': 'keep'},
        ])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{response.data["batch_id"]}/revert/',
            {}, format='json', **self.headers(),
        )

        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        self.bijella_crop.refresh_from_db()
        self.general_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.salat.pk)
        self.assertEqual(self.bijella_crop.name, 'Salat')
        self.assertIsNone(self.general_crop.library_species_kept_id)
        self.assertFalse(Crop.objects.filter(
            project=self.farm, crop_species=self.pfluecksalat,
        ).exists())
        self.assertCountEqual(self.review(), [
            self.general_crop.pk, self.bijella_crop.pk, self.grazer_crop.pk,
            self.little_gem_crop.pk,
        ])

    def test_the_undo_is_the_newest_entry_of_each_crop_history(self) -> None:
        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'apply',
            'species_id': self.pfluecksalat.pk, 'rename': True,
        }])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{response.data["batch_id"]}/revert/',
            {}, format='json', **self.headers(),
        )
        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        history = self.client.get(
            f'/openfarmplanner/api/crops/{self.bijella_crop.pk}/history/', **self.headers(),
        )

        self.assertEqual(history.status_code, status.HTTP_200_OK, history.data)
        newest = history.data[0]
        self.assertTrue(newest['is_current_version'])
        self.assertNotIn('actor_kind', newest)
        self.assertIn(
            {
                'field': 'crop_species_id', 'old_value': self.pfluecksalat.pk,
                'new_value': self.salat.pk,
            },
            newest['changes'],
        )
        revision = EntityRevision.objects.get(pk=newest['history_id'])
        self.bijella_crop.refresh_from_db()
        self.assertEqual(revision.snapshot['name'], self.bijella_crop.name)
        self.assertEqual(revision.batch_operation.operation_type, BatchOperation.TYPE_REVERTED)
        self.assertEqual(revision.actor_account_id, self.member.pk)

    def test_the_immediate_undo_of_a_keep_only_review_needs_no_confirmation(self) -> None:
        """Keeping a crop changes nothing its varieties inherit (#2904)."""
        response = self.apply([{'crop_id': self.general_crop.pk, 'action': 'keep'}])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.bijella_crop.notes = 'Edited after the review'
        self.bijella_crop.save()

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{response.data["batch_id"]}/revert/',
            {}, format='json', **self.headers(),
        )

        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        self.general_crop.refresh_from_db()
        self.assertIsNone(self.general_crop.library_species_kept_id)

    def test_a_member_confirms_a_variety_whose_inherited_values_the_undo_changes(self) -> None:
        """Without the admin-only preview the refusal itself names the crops (#2904)."""
        response = self.apply([
            {
                'crop_id': self.general_crop.pk, 'action': 'apply',
                'species_id': self.pfluecksalat.pk,
            },
            *self.keep_varieties(),
        ])
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        added = Crop.objects.create(
            name='Salat', variety='Neu', crop_species=self.pfluecksalat, project=self.farm,
        )
        # Another project's crop on the same species is never named.
        Crop.objects.create(
            name='Salat', variety='Fremd', crop_species=self.pfluecksalat, project=self.other_farm,
        )
        url = f'/openfarmplanner/api/history/batch/{response.data["batch_id"]}/revert/'

        refused = self.client.post(url, {}, format='json', **self.headers())

        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT, refused.data)
        self.assertEqual(refused.data['code'], 'crop_import_undo_unconfirmed')
        self.assertEqual(refused.data['warnings'], [{
            'code': 'inherited_values', 'object_type': 'crop', 'object_id': added.pk,
            'object_display_name': 'Salat (Neu)',
        }])
        undone = self.client.post(
            url, {'confirmed_inheritance_crop_ids': [added.pk]}, format='json',
            **self.headers(),
        )
        self.assertEqual(undone.status_code, status.HTTP_200_OK, undone.data)
        self.general_crop.refresh_from_db()
        self.assertEqual(self.general_crop.crop_species_id, self.salat.pk)

    def test_another_member_needs_admin_rights_to_undo_it(self) -> None:
        response = self.apply([{'crop_id': self.general_crop.pk, 'action': 'keep'}])
        other = self.importer
        other_membership = self.farm.memberships.create(user=other, role='member')
        self.client.force_authenticate(other)

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{response.data["batch_id"]}/revert/',
            {}, format='json', **self.headers(),
        )

        self.assertEqual(undo.status_code, status.HTTP_403_FORBIDDEN)
        other_membership.delete()

    def test_the_applied_state_is_a_history_group_with_a_restore_point(self) -> None:
        response = self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'apply',
            'species_id': self.pfluecksalat.pk,
        }])

        batch = BatchOperation.objects.get(pk=response.data['batch_id'])
        checkpoints = batch.revisions.filter(entity_type='project')
        self.assertEqual(checkpoints.count(), 2)
        self.assertTrue(batch.revisions.filter(
            entity_type='crop', object_id=self.bijella_crop.pk,
            action=EntityRevision.ACTION_UPDATED,
        ).exists())


class SpeciesReviewAfterRevertTests(SpeciesReviewFixture):
    def test_a_crop_that_followed_a_reverted_change_is_offered_the_way_back(self) -> None:
        self.apply([{
            'crop_id': self.bijella_crop.pk, 'action': 'apply',
            'species_id': self.pfluecksalat.pk, 'rename': True,
        }])

        revert_species_change(change=self.change, user=self.moderator)

        item = self.review()[self.bijella_crop.pk]
        self.assertEqual(item['kind'], 'moved')
        self.assertEqual(item['suggested_species_id'], self.salat.pk)
        self.assertIsNone(item['change_id'])
        self.assertNotIn(self.general_crop.pk, self.review())

    def test_review_items_service_matches_the_endpoint(self) -> None:
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.farm.pk)], self.review(),
        )



class SpeciesReviewRetiredSpeciesTests(SpeciesReviewFixture):
    """A species a later merge or swap retired is no review choice any more (#2762, part 2d)."""

    def setUp(self) -> None:
        super().setUp()
        Project.objects.update(confirm_crop_library_changes=True)
        self.butter = self.species('QaButter', '')
        swap = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.kopfsalat.pk], output_species_ids=[self.butter.pk],
        )
        commit_species_change(change=swap, user=self.moderator)

    def test_the_review_offers_the_successor_of_an_output_a_later_swap_retired(self) -> None:
        # The split offered QaKopf; the swap QaKopf -> QaButter retired it since.
        options = [
            option['species']['id'] for option in self.review()[self.bijella_crop.pk]['options']
        ]

        self.assertNotIn(self.kopfsalat.pk, options)
        self.assertCountEqual(options, [
            self.pfluecksalat.pk, self.eisbergsalat.pk, self.roemersalat.pk, self.butter.pk,
        ])

    def test_the_review_follows_a_chain_and_drops_a_successor_that_is_not_selectable(
        self,
    ) -> None:
        garten = self.species('QaGarten', '')
        swap = create_species_change(
            user=self.moderator, change_type='swap',
            input_species_ids=[self.butter.pk], output_species_ids=[garten.pk],
        )
        commit_species_change(change=swap, user=self.moderator)

        options = [
            option['species']['id'] for option in self.review()[self.bijella_crop.pk]['options']
        ]
        self.assertIn(garten.pk, options)
        self.assertNotIn(self.butter.pk, options)

        CropSpecies.objects.filter(pk=garten.pk).update(status=CropSpecies.STATUS_REJECTED)
        options = [
            option['species']['id'] for option in self.review()[self.bijella_crop.pk]['options']
        ]
        self.assertCountEqual(
            options, [self.pfluecksalat.pk, self.eisbergsalat.pk, self.roemersalat.pk],
        )

    def test_a_retired_species_cannot_be_previewed_or_applied(self) -> None:
        option = self.client.get(
            f'{REVIEW}option/',
            {'crop_id': self.bijella_crop.pk, 'species_id': self.kopfsalat.pk},
            **self.headers(),
        )
        applied = self.apply([
            {'crop_id': self.bijella_crop.pk, 'action': 'apply', 'species_id': self.kopfsalat.pk},
        ])

        for response in (option, applied):
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
            self.assertEqual(response.data['code'], 'species_review_species_unavailable')
        self.bijella_crop.refresh_from_db()
        self.assertEqual(self.bijella_crop.crop_species_id, self.salat.pk)


class SpeciesSwapAutomaticTests(SpeciesChangeFixture):
    """A committed swap is applied to whole crop groups automatically, and announced."""

    def setUp(self) -> None:
        super().setUp()
        self.garten = self.species('QaGarten', '')

    def commit(self, change_type: str = 'swap', **kwargs: Any) -> CropSpeciesChange:
        change = create_species_change(
            user=self.moderator, change_type=change_type,
            input_species_ids=kwargs.get('inputs', [self.salat.pk]),
            output_species_ids=kwargs.get('outputs', [self.garten.pk]),
        )
        return commit_species_change(change=change, user=self.moderator)

    def farm_crops(self) -> list[Crop]:
        return [self.general_crop, self.bijella_crop, self.grazer_crop, self.little_gem_crop]

    def species_of(self, *crops: Crop) -> set[int]:
        for crop in crops:
            crop.refresh_from_db()
        return {crop.crop_species_id for crop in crops}

    def notification(self, user: Any) -> Notification:
        return Notification.objects.get(
            recipient=user, notification_type=Notification.TYPE_CROP_LIBRARY_SPECIES_CHANGED,
        )

    def automatic_batch(self, project: Any) -> BatchOperation:
        return BatchOperation.objects.get(
            project=project, operation_type=BatchOperation.TYPE_CROP_IMPORT,
            context__source='library_species_review',
        )

    def test_a_swap_moves_whole_crop_groups_and_keeps_their_names(self) -> None:
        change = self.commit()

        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})
        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.garten.pk},
        )
        self.assertEqual({crop.name for crop in self.farm_crops()}, {'Salat'})
        self.assertEqual(review_items(self.farm.pk), [])
        self.assertEqual(review_items(self.other_farm.pk), [])
        batch = self.automatic_batch(self.farm)
        self.assertTrue(batch.context['automatic'])
        self.assertEqual(batch.context['change_id'], change.pk)
        self.assertEqual(batch.context['applied_count'], 4)
        self.assertIsNone(batch.initiated_by_id)
        self.assertEqual(batch.user_name, '')
        self.assertFalse(
            batch.revisions.exclude(user_name='').exists(),
            'the moderator must not appear in the project history',
        )
        self.assertEqual(batch.revisions.filter(entity_type='project').count(), 2)

    def test_the_announcement_says_what_was_applied(self) -> None:
        change = self.commit()

        owner = self.notification(self.owner)
        self.assertEqual(owner.context['status'], 'applied')
        self.assertEqual(owner.context['applied_count'], 4)
        self.assertEqual(owner.context['count'], 4)
        self.assertEqual(owner.context['change_id'], change.pk)
        self.assertCountEqual(
            owner.context['applied_crop_ids'], [crop.pk for crop in self.farm_crops()],
        )
        self.assertIn('moved along automatically', owner.message)
        self.assertEqual(self.notification(self.importer).context['status'], 'applied')

    def test_a_linked_crop_outside_the_review_does_not_make_the_application_partial(self) -> None:
        Crop.objects.filter(pk=self.little_gem_crop.pk).update(crop_species=self.kopfsalat)

        self.commit()

        self.assertEqual(review_items(self.farm.pk), [])
        owner = self.notification(self.owner)
        self.assertEqual(owner.context['status'], 'applied')
        self.assertEqual(owner.context['applied_count'], 3)
        self.assertEqual(owner.context['count'], 4)

    def test_a_project_that_confirms_library_changes_first_only_reviews_them(self) -> None:
        Project.objects.filter(pk=self.other_farm.pk).update(confirm_crop_library_changes=True)

        self.commit()

        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.other_farm.pk)],
            [self.imported_general.pk, self.imported_bijella.pk],
        )
        importer = self.notification(self.importer)
        self.assertEqual(importer.context['status'], 'committed')
        self.assertNotIn('applied_count', importer.context)
        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})

    def test_a_group_with_an_unlinked_variety_stays_in_the_review(self) -> None:
        own = Crop.objects.create(
            name='Salat', variety='Eigene', crop_species=self.salat, project=self.other_farm,
        )

        self.commit()

        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella, own), {self.salat.pk},
        )
        self.assertEqual(self.notification(self.importer).context['status'], 'committed')
        self.assertFalse(BatchOperation.objects.filter(
            project=self.other_farm, context__source='library_species_review',
        ).exists())

    def test_a_blocked_crop_keeps_its_whole_group_in_the_review(self) -> None:
        Crop.objects.create(name='Gartensalat', crop_species=self.garten, project=self.other_farm)

        self.commit()

        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )
        general = next(
            item for item in review_items(self.other_farm.pk)
            if item.crop.pk == self.imported_general.pk
        )
        self.assertEqual(general.suggested_species_id, self.garten.pk)

    def test_a_crop_already_on_the_target_species_keeps_the_group_in_the_review(self) -> None:
        from farm.services.crop_inheritance import (
            build_effective_crop_values,
            build_general_crop_index,
        )

        Crop.objects.filter(pk=self.imported_general.pk).update(
            growth_duration_pre_cultivation_days=50,
        )
        alt = Crop.objects.create(
            name='Gartensalat', variety='Alt', crop_species=self.garten, project=self.other_farm,
        )

        def alt_growth() -> Any:
            alt.refresh_from_db()
            index = build_general_crop_index(self.other_farm.pk)
            return build_effective_crop_values(alt, index).get('growth_duration_days')

        before = alt_growth()

        self.commit()

        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.other_farm.pk)],
            [self.imported_general.pk, self.imported_bijella.pk],
        )
        self.assertFalse(BatchOperation.objects.filter(
            project=self.other_farm, context__source='library_species_review',
        ).exists())
        self.assertEqual(self.notification(self.importer).context['status'], 'committed')
        self.assertEqual(alt_growth(), before)
        self.assertNotEqual(before, 50)

    def test_a_variety_that_would_inherit_other_values_stays_in_the_review(self) -> None:
        self.imported_general.delete()
        self.general.growth_duration_days = 50
        self.general.save(update_fields=['growth_duration_days'])

        self.commit()

        self.assertEqual(self.species_of(self.imported_bijella), {self.salat.pk})
        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})

    def test_a_variety_that_would_need_a_library_general_crop_stays_in_the_review(self) -> None:
        self.imported_general.delete()

        self.commit()

        self.assertEqual(self.species_of(self.imported_bijella), {self.salat.pk})
        self.assertEqual(Crop.objects.filter(project=self.other_farm).count(), 1)
        self.assertEqual(
            [item.crop.pk for item in review_items(self.other_farm.pk)],
            [self.imported_bijella.pk],
        )
        self.assertFalse(BatchOperation.objects.filter(
            project=self.other_farm, context__source='library_species_review',
        ).exists())

    def test_the_automatic_path_refuses_to_import_a_general_crop(self) -> None:
        from farm.services.crop_species_review import (
            SpeciesReviewConflict,
            _ensure_general_crop,
        )

        Project.objects.update(confirm_crop_library_changes=True)
        self.imported_general.delete()
        self.commit()

        with self.assertRaises(SpeciesReviewConflict):
            _ensure_general_crop(
                self.other_farm, self.imported_bijella, self.garten, import_generals=False,
            )
        self.assertEqual(Crop.objects.filter(project=self.other_farm).count(), 1)

    def test_the_setting_is_read_again_under_the_project_lock(self) -> None:
        from farm.services.crop_species_review import apply_species_change_automatically

        Project.objects.update(confirm_crop_library_changes=True)
        change = self.commit()
        stale = Project.objects.get(pk=self.farm.pk)
        stale.confirm_crop_library_changes = False

        self.assertEqual(apply_species_change_automatically(stale, change), [])
        self.assertEqual(self.species_of(*self.farm_crops()), {self.salat.pk})

    def test_a_project_changed_meanwhile_is_left_to_the_review(self) -> None:
        from unittest import mock

        from farm.services import crop_species_review
        from farm.services.crop_species_review import SpeciesReviewConflict

        real = crop_species_review.apply_species_change_automatically

        def busy_other_farm(project: Any, change: Any) -> list[int]:
            if project.pk == self.other_farm.pk:
                raise SpeciesReviewConflict('species_review_stale', 'Changed meanwhile.')
            return real(project, change)

        with mock.patch.object(
            crop_species_review, 'apply_species_change_automatically', busy_other_farm,
        ):
            change = self.commit()

        self.assertEqual(change.status, CropSpeciesChange.STATUS_COMMITTED)
        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )
        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})
        self.assertEqual(self.notification(self.importer).context['status'], 'committed')

    def test_a_project_over_its_crop_ceiling_does_not_abort_the_library_commit(self) -> None:
        self.imported_general.delete()

        with override_settings(MAX_CROPS_PER_PROJECT=1):
            change = self.commit()

        self.assertEqual(change.status, CropSpeciesChange.STATUS_COMMITTED)
        self.bijella.refresh_from_db()
        self.assertEqual(self.bijella.crop_species_id, self.garten.pk)
        self.assertEqual(self.species_of(self.imported_bijella), {self.salat.pk})
        self.assertEqual(Crop.objects.filter(project=self.other_farm).count(), 1)
        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})

    def test_a_database_error_in_one_project_does_not_abort_the_library_commit(self) -> None:
        from unittest import mock

        from django.core.exceptions import ValidationError
        from django.db import OperationalError

        from farm.services import crop_species_review

        real = crop_species_review.apply_species_change_automatically
        for error in (OperationalError('deadlock detected'), ValidationError('invalid')):
            with self.subTest(error=type(error).__name__):
                def failing_other_farm(project: Any, change: Any, error: Exception = error) -> Any:
                    if project.pk == self.other_farm.pk:
                        raise error
                    return real(project, change)

                with mock.patch.object(
                    crop_species_review, 'apply_species_change_automatically', failing_other_farm,
                ), transaction.atomic():
                    change = self.commit()
                    self.assertEqual(change.status, CropSpeciesChange.STATUS_COMMITTED)
                    self.assertEqual(
                        self.species_of(self.imported_general, self.imported_bijella),
                        {self.salat.pk},
                    )
                    self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})
                    transaction.set_rollback(True)

    def test_splits_and_merges_are_never_applied_automatically(self) -> None:
        empty = self.species('QaLeer', '')
        self.commit('merge', inputs=[self.salat.pk, empty.pk], outputs=[self.garten.pk])

        self.assertEqual(
            self.species_of(*self.farm_crops(), self.imported_general, self.imported_bijella),
            {self.salat.pk},
        )
        self.assertFalse(BatchOperation.objects.filter(
            context__source='library_species_review',
        ).exists())

    def test_reverting_the_swap_undoes_its_automatic_applications(self) -> None:
        change = self.commit()
        Notification.objects.all().delete()

        revert_species_change(change=change, user=self.moderator)

        self.assertEqual(
            self.species_of(*self.farm_crops(), self.imported_general, self.imported_bijella),
            {self.salat.pk},
        )
        self.assertEqual(review_items(self.farm.pk), [])
        self.assertEqual(review_items(self.other_farm.pk), [])
        for project in (self.farm, self.other_farm):
            self.assertIsNotNone(self.automatic_batch(project).reverted_at)
            revert = BatchOperation.objects.get(
                project=project, operation_type=BatchOperation.TYPE_REVERTED,
            )
            self.assertTrue(revert.context['automatic'])
            self.assertEqual(revert.user_name, '')
            self.assertFalse(revert.revisions.exclude(user_name='').exists())
        owner = self.notification(self.owner)
        self.assertEqual(owner.context['status'], 'undone')
        self.assertEqual(owner.context['undone_count'], 4)
        self.assertIn('switched back automatically', owner.message)
        self.assertEqual(self.notification(self.importer).context['status'], 'undone')

    def test_a_reverted_swap_leaves_crops_edited_since_to_the_review(self) -> None:
        change = self.commit()
        self.imported_bijella.refresh_from_db()
        self.imported_bijella.notes = 'Edited after the swap'
        self.imported_bijella.save()
        Notification.objects.all().delete()

        revert_species_change(change=change, user=self.moderator)

        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.garten.pk},
        )
        self.assertIsNone(self.automatic_batch(self.other_farm).reverted_at)
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.other_farm.pk)],
            [self.imported_general.pk, self.imported_bijella.pk],
        )
        importer = self.notification(self.importer)
        self.assertEqual(importer.context['status'], 'reverted')
        self.assertNotIn('undone_count', importer.context)
        self.assertEqual(self.species_of(*self.farm_crops()), {self.salat.pk})
        self.assertEqual(self.notification(self.owner).context['status'], 'undone')

    def test_a_revert_keeps_the_group_when_a_crop_added_since_would_lose_its_values(self) -> None:
        Crop.objects.filter(pk=self.general_crop.pk).update(growth_duration_pre_cultivation_days=50)
        change = self.commit()
        added = Crop.objects.create(
            name='Salat', variety='Neu', crop_species=self.garten, project=self.farm,
        )
        Notification.objects.all().delete()

        revert_species_change(change=change, user=self.moderator)

        self.assertEqual(self.species_of(*self.farm_crops(), added), {self.garten.pk})
        self.assertIsNone(self.automatic_batch(self.farm).reverted_at)
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.farm.pk)],
            [crop.pk for crop in self.farm_crops()],
        )
        self.assertEqual(self.notification(self.owner).context['status'], 'reverted')
        self.assertEqual(self.notification(self.importer).context['status'], 'undone')

    def test_an_admin_undo_names_a_crop_added_since_and_needs_its_confirmation(self) -> None:
        """The manual undo of the same group warns instead of refusing (#2904)."""
        Crop.objects.filter(pk=self.general_crop.pk).update(growth_duration_pre_cultivation_days=50)
        self.commit()
        added = Crop.objects.create(
            name='Salat', variety='Neu', crop_species=self.garten, project=self.farm,
        )
        batch = self.automatic_batch(self.farm)
        self.client.force_authenticate(self.owner)
        url = f'/openfarmplanner/api/history/batch/{batch.pk}'
        headers = {'HTTP_X_PROJECT_ID': str(self.farm.pk)}

        preview = self.client.post(f'{url}/undo-preview/', {}, format='json', **headers)

        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        self.assertEqual(preview.data['conflicts'], [])
        self.assertEqual(preview.data['warnings'], [{
            'code': 'inherited_values', 'object_type': 'crop', 'object_id': added.pk,
            'object_display_name': 'Salat (Neu)',
        }])

        refused = self.client.post(f'{url}/revert/', {}, format='json', **headers)

        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT, refused.data)
        self.assertEqual(refused.data['code'], 'crop_import_undo_unconfirmed')
        self.assertEqual(self.species_of(*self.farm_crops(), added), {self.garten.pk})

        undone = self.client.post(
            f'{url}/revert/', {'confirmed_inheritance_crop_ids': [added.pk]}, format='json',
            **headers,
        )

        self.assertEqual(undone.status_code, status.HTTP_200_OK, undone.data)
        self.assertEqual(self.species_of(*self.farm_crops()), {self.salat.pk})
        self.assertEqual(self.species_of(added), {self.garten.pk})
        batch.refresh_from_db()
        self.assertIsNotNone(batch.reverted_at)

    def test_a_project_that_confirms_first_by_now_reviews_the_revert(self) -> None:
        change = self.commit()
        Project.objects.filter(pk=self.farm.pk).update(confirm_crop_library_changes=True)
        Notification.objects.all().delete()

        revert_species_change(change=change, user=self.moderator)

        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})
        self.assertIsNone(self.automatic_batch(self.farm).reverted_at)
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.farm.pk)],
            [crop.pk for crop in self.farm_crops()],
        )
        self.assertEqual(self.notification(self.owner).context['status'], 'reverted')
        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )

    def test_a_revert_says_what_it_undid_while_other_crops_wait_in_the_review(self) -> None:
        from farm.services.public_crops import _apply_public_crop_species_relink

        PublicCrop.objects.filter(pk=self.little_gem.pk).update(crop_species=self.kopfsalat)
        Crop.objects.filter(pk=self.little_gem_crop.pk).update(crop_species=self.kopfsalat)
        self.little_gem.refresh_from_db()
        _apply_public_crop_species_relink(
            public_crop=self.little_gem, user=self.moderator, crop_species=self.salat,
        )
        self.assertIn(
            self.little_gem_crop.pk, [item.crop.pk for item in review_items(self.farm.pk)],
        )
        change = self.commit()
        Notification.objects.all().delete()

        revert_species_change(change=change, user=self.moderator)

        moved = [self.general_crop, self.bijella_crop, self.grazer_crop]
        self.assertEqual(self.species_of(*moved), {self.salat.pk})
        self.assertIsNotNone(self.automatic_batch(self.farm).reverted_at)
        self.assertEqual(
            [item.crop.pk for item in review_items(self.farm.pk)], [self.little_gem_crop.pk],
        )
        owner = self.notification(self.owner)
        self.assertEqual(owner.context['status'], 'undone_partly')
        self.assertEqual(owner.context['undone_count'], 3)
        self.assertIn('The other crops wait for your review.', owner.message)

    def test_a_failing_undo_does_not_abort_the_library_revert(self) -> None:
        from unittest import mock

        from django.db import OperationalError

        change = self.commit()

        with mock.patch(
            'farm.history.import_operations.undo_crop_import',
            side_effect=OperationalError('deadlock detected'),
        ):
            reverted = revert_species_change(change=change, user=self.moderator)

        self.assertEqual(reverted.status, CropSpeciesChange.STATUS_REVERTED)
        self.assertEqual(self.species_of(*self.farm_crops()), {self.garten.pk})
        self.bijella.refresh_from_db()
        self.assertEqual(self.bijella.crop_species_id, self.salat.pk)

    def test_a_project_admin_can_undo_the_automatic_application(self) -> None:
        self.commit()
        batch = self.automatic_batch(self.other_farm)
        self.client.force_authenticate(self.importer)

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{batch.pk}/revert/', {}, format='json',
            HTTP_X_PROJECT_ID=str(self.other_farm.pk),
        )

        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        self.assertEqual(
            self.species_of(self.imported_general, self.imported_bijella), {self.salat.pk},
        )
        revert = BatchOperation.objects.get(
            project=self.other_farm, operation_type=BatchOperation.TYPE_REVERTED,
        )
        self.assertTrue(revert.context['automatic'])
        self.assertCountEqual(
            [item.crop.pk for item in review_items(self.other_farm.pk)],
            [self.imported_general.pk, self.imported_bijella.pk],
        )

    def test_the_crop_history_names_the_crop_library_for_the_automatic_change(self) -> None:
        self.commit()
        self.client.force_authenticate(self.importer)
        headers = {'HTTP_X_PROJECT_ID': str(self.other_farm.pk)}

        crop_history = self.client.get(
            f'/openfarmplanner/api/crops/{self.imported_bijella.pk}/history/', **headers,
        )
        global_history = self.client.get('/openfarmplanner/api/history/global/', **headers)

        for response in (crop_history, global_history):
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
            automatic = [
                entry for entry in response.data
                if entry['crop_id'] == self.imported_bijella.pk
                and any(change['field'] == 'crop_species_id' for change in entry['changes'])
            ]
            self.assertTrue(automatic)
            self.assertEqual({entry.get('actor_kind') for entry in automatic}, {'crop_library'})
        manual = Crop.objects.get(pk=self.imported_bijella.pk)
        manual.notes = 'Edited by the importer'
        manual.save()
        latest = self.client.get(
            f'/openfarmplanner/api/crops/{self.imported_bijella.pk}/history/', **headers,
        ).data[0]
        self.assertNotIn('actor_kind', latest)

    def test_the_project_history_names_the_crop_library_for_the_application_and_its_undo(
        self,
    ) -> None:
        change = self.commit()
        revert_species_change(change=change, user=self.moderator)
        self.client.force_authenticate(self.importer)

        response = self.client.get(
            '/openfarmplanner/api/history/project/', HTTP_X_PROJECT_ID=str(self.other_farm.pk),
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        groups = {
            entry['batch_operation_type']: entry for entry in response.data if entry.get('is_batch')
        }
        for operation_type in (BatchOperation.TYPE_CROP_IMPORT, BatchOperation.TYPE_REVERTED):
            group = groups[operation_type]
            self.assertIsNone(group['actor_label'])
            self.assertEqual(group.get('actor_kind'), 'crop_library', operation_type)
        # The application and its undo both record crop revisions (#2903).
        for operation_type in (BatchOperation.TYPE_CROP_IMPORT, BatchOperation.TYPE_REVERTED):
            children = groups[operation_type]['children']
            self.assertTrue(children, operation_type)
            self.assertEqual({child.get('actor_kind') for child in children}, {'crop_library'})

    def test_the_crop_history_names_the_crop_library_for_the_automatic_undo(self) -> None:
        """Reverting the swap writes the switched-back crop into its own history (#2903)."""
        change = self.commit()
        revert_species_change(change=change, user=self.moderator)
        self.client.force_authenticate(self.importer)

        response = self.client.get(
            f'/openfarmplanner/api/crops/{self.imported_bijella.pk}/history/',
            HTTP_X_PROJECT_ID=str(self.other_farm.pk),
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        newest = response.data[0]
        self.assertTrue(newest['is_current_version'])
        self.assertIsNone(newest['actor_label'])
        self.assertEqual(newest.get('actor_kind'), 'crop_library')
        self.assertIn(
            {
                'field': 'crop_species_id', 'old_value': self.garten.pk,
                'new_value': self.salat.pk,
            },
            newest['changes'],
        )
        revision = EntityRevision.objects.get(pk=newest['history_id'])
        self.assertIsNone(revision.actor_account_id)
        self.assertEqual(revision.batch_operation.operation_type, BatchOperation.TYPE_REVERTED)
        self.imported_bijella.refresh_from_db()
        self.assertEqual(
            revision.snapshot['crop_species_id'], self.imported_bijella.crop_species_id,
        )
        self.assertEqual(
            EntityRevision.objects.filter(
                batch_operation=revision.batch_operation, entity_type='crop',
                object_id=self.imported_bijella.pk,
            ).count(),
            1,
        )

    def test_an_admin_undo_of_the_automatic_application_names_the_admin(self) -> None:
        self.commit()
        batch = self.automatic_batch(self.other_farm)
        self.client.force_authenticate(self.importer)
        headers = {'HTTP_X_PROJECT_ID': str(self.other_farm.pk)}

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{batch.pk}/revert/', {}, format='json', **headers,
        )
        self.assertEqual(undo.status_code, status.HTTP_200_OK, undo.data)
        newest = self.client.get(
            f'/openfarmplanner/api/crops/{self.imported_bijella.pk}/history/', **headers,
        ).data[0]

        self.assertTrue(newest['is_current_version'])
        self.assertNotIn('actor_kind', newest)
        self.assertTrue(newest['actor_label'])
        revision = EntityRevision.objects.get(pk=newest['history_id'])
        self.assertEqual(revision.actor_account_id, self.importer.pk)
        self.assertEqual(revision.snapshot['crop_species_id'], self.salat.pk)

    def test_a_member_cannot_undo_the_automatic_application(self) -> None:
        self.commit()
        batch = self.automatic_batch(self.farm)
        self.client.force_authenticate(self.member)

        undo = self.client.post(
            f'/openfarmplanner/api/history/batch/{batch.pk}/revert/', {}, format='json',
            HTTP_X_PROJECT_ID=str(self.farm.pk),
        )

        self.assertEqual(undo.status_code, status.HTTP_403_FORBIDDEN)
