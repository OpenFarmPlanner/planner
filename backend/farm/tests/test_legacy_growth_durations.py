"""Library history from when an entry had one ``growth_duration_days`` (#3500)."""

from typing import Any

from django.utils import timezone

from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropModerationSuggestion,
    PublicCropRevision,
)
from farm.services.moderation_suggestions import suggestion_of
from farm.services.public_crop_proposals import (
    approve_change_proposal,
    edit_proposal_base,
    review_change_proposal,
)
from farm.services.public_crops import build_public_crop_snapshot, restore_public_crop_version
from farm.tests.api_base import ProjectApiTestCase

API = '/openfarmplanner/api'
ALIAS = 'growth_duration_days'
PRE = 'growth_duration_pre_cultivation_days'
DIRECT = 'growth_duration_direct_sowing_days'
SOWN = {'cultivation_types': ['direct_sowing'], 'cultivation_type': 'direct_sowing'}
TRANSPLANTED = {'cultivation_types': ['pre_cultivation'], 'cultivation_type': 'pre_cultivation'}


class LegacyGrowthDurationTest(ProjectApiTestCase):
    """Stored JSON keeps the old name; every reader meets the type's own field."""

    def setUp(self) -> None:
        super().setUp()
        grant_established_trust(self.user)
        grant_public_library_moderator_access(self.user)
        self.species = CropSpecies.objects.create(
            name='Chard', status=CropSpecies.STATUS_PUBLISHED,
        )
        self.entry = PublicCrop.objects.create(
            name='Chard', status=PublicCrop.STATUS_PUBLISHED, crop_species=self.species,
            created_by=self.user, version=3, harvest_duration_days=30,
            **SOWN, **{DIRECT: 66},
        )
        before = {
            field: value for field, value in build_public_crop_snapshot(self.entry).items()
            if field not in (PRE, DIRECT)
        }
        self._revision(1, {**before, **TRANSPLANTED, ALIAS: 52}, [])
        self._revision(2, {**before, **SOWN, ALIAS: 60}, [
            {'field': 'cultivation_types', 'old_value': ['pre_cultivation'],
             'new_value': ['direct_sowing']},
            {'field': 'cultivation_type', 'old_value': 'pre_cultivation',
             'new_value': 'direct_sowing'},
            {'field': ALIAS, 'old_value': 52, 'new_value': 60},
        ])
        self._revision(3, {**before, **SOWN, ALIAS: 66}, [
            {'field': ALIAS, 'old_value': 60, 'new_value': 66},
        ])

    def _revision(self, version: int, snapshot: dict[str, Any], changes: list[Any]) -> None:
        PublicCropRevision.objects.create(
            public_crop=self.entry, version=version, snapshot=snapshot, changed_fields=changes,
            field_provenance={ALIAS: {'status': 'community', 'sources': [{'title': 'Trial'}]}},
        )

    def _proposal(self, data: dict[str, Any], **values: Any) -> PublicCropChangeProposal:
        """A proposal as it was stored then: with the old name in its JSON."""
        renamed = {DIRECT if field == ALIAS else field: value for field, value in data.items()}
        base = edit_proposal_base(self.entry, renamed)
        fields = base['base_state']['fields']
        fields.pop(PRE, None)
        fields[ALIAS] = fields.pop(DIRECT)
        return PublicCropChangeProposal.objects.create(
            public_crop=self.entry, proposed_by=self.user, proposed_data=data,
            kind=PublicCropChangeProposal.KIND_EDIT, **{**base, **values},
        )

    def _durations(self) -> tuple[int | None, int | None]:
        self.entry.refresh_from_db()
        return (getattr(self.entry, PRE), getattr(self.entry, DIRECT))

    def test_the_version_history_names_the_type_each_value_was_for(self) -> None:
        rows = {
            row['version']: {
                change['field']: (change['old_value'], change['new_value'])
                for change in row['changed_fields'] if change['field'].startswith('growth')
            }
            for row in self.client.get(f'{API}/public-crops/{self.entry.pk}/versions/').data
        }

        self.assertEqual(rows, {
            1: {}, 2: {PRE: (52, None), DIRECT: (None, 60)}, 3: {DIRECT: (60, 66)},
        })
        stored = PublicCropRevision._base_manager.get(public_crop=self.entry, version=3)
        self.assertEqual(stored.snapshot[ALIAS], 66)

    def test_restoring_an_old_version_brings_its_duration_back(self) -> None:
        restore_public_crop_version(public_crop=self.entry, user=self.user, version=1)

        self.assertEqual(self._durations(), (52, None))
        self.assertEqual(self.entry.cultivation_types, ['pre_cultivation'])
        self.assertEqual(self.entry.growth_duration_days, 52)

    def test_an_open_restore_request_can_still_be_approved(self) -> None:
        proposal = self._proposal({
            ALIAS: 60, '_restore_version': 2, '_restore_base_version': 3,
        })

        self._approve(proposal)

        self.assertEqual(self._durations(), (None, 60))

    def _approve(self, proposal: PublicCropChangeProposal) -> None:
        proposal = PublicCropChangeProposal.objects.get(pk=proposal.pk)
        approve_change_proposal(
            public_crop=self.entry, proposal_id=proposal.pk, user=self.user,
            expected_version=self.entry.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
        )

    def test_an_open_proposal_is_reviewed_and_approved_for_its_type(self) -> None:
        proposal = PublicCropChangeProposal.objects.get(pk=self._proposal({ALIAS: 70}).pk)

        review = review_change_proposal(proposal)

        self.assertEqual(review.base_status, 'recorded')
        self.assertEqual([group.key for group in review.groups], [DIRECT])
        self._approve(proposal)
        self.assertEqual(self._durations(), (None, 70))

    def test_a_suggestion_names_the_group_of_its_proposal(self) -> None:
        proposal = self._proposal({ALIAS: 70, 'notes': 'Sow in rows'})
        PublicCropModerationSuggestion.objects.create(
            proposal=proposal, proposal_revision=1, entry_version=3,
            recommendation=PublicCropModerationSuggestion.RECOMMENDATION_APPROVE,
            group_decisions=[{'group': ALIAS, 'decision': 'reject'}],
            submitted_at=timezone.now(),
        )

        suggestion = suggestion_of(PublicCropChangeProposal.objects.get(pk=proposal.pk))

        self.assertEqual(suggestion.group_decisions, [{'group': DIRECT, 'decision': 'reject'}])

    def test_a_value_that_was_not_accepted_stays_marked(self) -> None:
        crop = self._linked(synced_with=3, **{DIRECT: 70})
        self._proposal(
            {ALIAS: 70}, source_crop=crop, source_project=self.project,
            status=PublicCropChangeProposal.STATUS_REJECTED,
            reviewed_at=self.entry.updated_at, reviewed_by=self.user,
        )

        [change] = self._sync_changes(crop)

        self.assertEqual((change['field'], change['not_accepted']), (DIRECT, True))

    def _linked(self, *, synced_with: int, **values: Any) -> Crop:
        return Crop.objects.create(
            project=self.project, name='Chard', crop_species=self.species,
            source_public_crop=self.entry, source_public_version=synced_with,
            harvest_duration_days=30, is_modified_from_source=True, **SOWN, **values,
        )

    def _sync_changes(self, crop: Crop) -> list[dict[str, Any]]:
        response = self.client.get(
            f'{API}/crops/{crop.pk}/public-sync/', {'public_crop_id': self.entry.pk},
        )
        self.assertEqual(response.status_code, 200, response.data)
        return response.data['changes']

    def test_the_synced_baseline_tells_who_changed_the_duration(self) -> None:
        for own, changed_by_library in ((60, True), (66, False)):
            with self.subTest(own=own):
                Crop.objects.filter(project=self.project).delete()
                crop = self._linked(synced_with=2, **{DIRECT: own})
                response = self.client.get(f'{API}/crops/{crop.pk}/public-update/')
                fields = [row['field'] for row in response.data.get('changes', [])]
                self.assertEqual(fields, [DIRECT] if changed_by_library else [])

    def test_an_old_crop_version_keeps_its_pin(self) -> None:
        from farm.history.restore import _with_legacy_snapshot_fields

        restored = _with_legacy_snapshot_fields(Crop, {
            'name': 'Chard', ALIAS: 70, 'library_pinned_fields': [ALIAS, 'notes'], **SOWN,
        })

        self.assertEqual((restored[PRE], restored[DIRECT]), (None, 70))
        self.assertEqual(restored['library_pinned_fields'], [DIRECT, 'notes'])
