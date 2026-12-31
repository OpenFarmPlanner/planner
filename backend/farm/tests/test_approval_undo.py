"""Tests for undoing a single crop-library approval within its 12-second window (#3164)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from typing import Any
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.db import connection, connections
from django.test import TransactionTestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    Project,
    ProjectApiToken,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropChangeProposalMessage,
    PublicCropModerationSuggestion,
    PublicCropModerationSuggestionOutcome,
    PublicCropRevision,
    PublicCropTradeName,
    PublicCropTradeNameEvent,
)
from farm.services import moderation_suggestions, public_crop_proposals
from farm.services.public_crop_proposal_dedupe import edit_dedupe_key
from farm.services.public_crops import (
    create_public_crop_revision,
    queue_public_crop_version_restore,
)
from farm.tests.test_public_crop_proposal_review import API, ProposalReviewCase

User = get_user_model()


class PublicCropProposalApprovalUndoTest(ProposalReviewCase):
    """Single whole/partial approval undo within the 12-second grace window (#3164)."""

    def setUp(self) -> None:
        super().setUp()
        self.contributor_client = APIClient()
        self.contributor_client.force_authenticate(user=self.contributor)
        self.other_moderator = User.objects.create_user(
            username='other-approve-undo-mod',
            email='other-approve-undo-mod@example.com',
            password='pw',
            is_active=True,
        )
        grant_public_library_moderator_access(self.other_moderator)
        self.other_moderator_client = APIClient()
        self.other_moderator_client.force_authenticate(user=self.other_moderator)

    BULK_APPROVE = f'{API}pending-change-proposals/bulk-approve/'

    def _undo(
        self,
        proposal: PublicCropChangeProposal,
        body: dict[str, Any],
        *,
        client: APIClient | None = None,
    ):
        return (client or self.client).post(
            f'{API}{proposal.public_crop_id}/change-proposals/{proposal.pk}/undo-approve/',
            body,
            format='json',
        )

    def _bulk_approve(self, items: list[dict[str, Any]], client: APIClient | None = None):
        return (client or self.client).post(self.BULK_APPROVE, {'items': items}, format='json')

    def _item(self, proposal: PublicCropChangeProposal) -> dict[str, Any]:
        proposal.public_crop.refresh_from_db()
        proposal.refresh_from_db()
        return {
            'public_crop': proposal.public_crop_id,
            'proposal': proposal.pk,
            'expected_version': proposal.public_crop.version,
            'expected_proposal_updated_at': proposal.updated_at.isoformat(),
            'expected_proposal_revision': proposal.revision,
        }

    def _notifications(
        self,
        *,
        after_undo_window: bool = False,
        client: APIClient | None = None,
    ) -> list[dict[str, Any]]:
        if after_undo_window:
            future = timezone.now() + timedelta(
                seconds=public_crop_proposals.APPROVAL_UNDO_ACCEPTED_SECONDS + 2,
            )
            with mock.patch('django.utils.timezone.now', return_value=future):
                response = (client or self.contributor_client).get(
                    '/openfarmplanner/api/notifications/',
                )
        else:
            response = (client or self.contributor_client).get(
                '/openfarmplanner/api/notifications/',
            )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['results']

    def _create_project_for(self, owner, name: str = 'Garden', slug: str = 'garden') -> Project:
        project = Project.objects.create(name=name, slug=slug)
        return project

    def _new_entry_proposal(
        self,
        *,
        variety: str = 'Matador',
        source_crop: Crop | None = None,
        publish_as_general: bool = False,
        species: CropSpecies | None = None,
        **draft_fields: Any,
    ) -> tuple[PublicCrop, PublicCropChangeProposal]:
        target_species = species or self.species
        draft = PublicCrop.objects.create(
            name=target_species.canonical_name('de') or 'Spinat',
            variety=variety,
            status=PublicCrop.STATUS_DRAFT,
            crop_species=target_species,
            created_by=self.contributor,
            original_language_code='de',
            source_project_crop=source_crop,
            row_spacing_m=draft_fields.pop('row_spacing_m', 0.25),
            notes=draft_fields.pop('notes', 'Frisch aussäen.'),
            **draft_fields,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=draft,
            proposed_by=self.contributor,
            source_project=source_crop.project if source_crop is not None else None,
            source_crop=source_crop,
            summary='New publish',
            kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            proposed_data={
                '_source_crop_id': source_crop.pk if source_crop is not None else None,
                '_publish_as_general': publish_as_general,
            },
        )
        return draft, proposal

    def test_undo_whole_edit_approval_restores_entry_history_proposal_and_suppresses_notice(self):
        entry = self._entry(notes='Original notes', row_spacing_m=0.25)
        initial_version = entry.version
        proposal = self._submit(entry, {'notes': 'Updated notes', 'row_spacing_m': 0.35})
        expected_dedupe_key = edit_dedupe_key(self.contributor.pk, entry.pk)
        proposal.active_dedupe_key = expected_dedupe_key
        proposal.save(update_fields=['active_dedupe_key'])

        message = PublicCropChangeProposalMessage.objects.create(
            proposal=proposal,
            author=self.contributor,
            author_role=PublicCropChangeProposalMessage.ROLE_CONTRIBUTOR,
            body='Measured in my beds.',
        )
        suggestion = PublicCropModerationSuggestion.objects.create(
            proposal=proposal,
            recommendation=PublicCropModerationSuggestion.RECOMMENDATION_APPROVE,
            reason='Looks fine.',
            group_decisions=[],
            entry_version=entry.version,
            proposal_revision=proposal.revision,
            connection_kind=PublicCropModerationSuggestion.CONNECTION_MCP,
            connection_name='Test AI',
            submitted_at=timezone.now(),
        )

        approve_response = self._approve(
            proposal,
            review_note='Thanks!',
            ai_suggestion_submitted_at=suggestion.submitted_at.isoformat(),
        )
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        undo_meta = approve_response.data['approval_undo']
        self.assertTrue(undo_meta['token'])
        self.assertEqual(
            undo_meta['window_seconds'],
            public_crop_proposals.APPROVAL_UNDO_WINDOW_SECONDS,
        )
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Updated notes')
        self.assertEqual(entry.row_spacing_m, 0.35)
        self.assertEqual(entry.version, initial_version + 1)
        # Held notification is NOT visible during the undo window.
        self.assertEqual(self._notifications(), [])
        self.assertEqual(
            PublicCropModerationSuggestionOutcome.objects.filter(proposal=proposal).count(), 1,
        )

        undo_response = self._undo(proposal, {
            'undo_token': undo_meta['token'],
            'expected_proposal_updated_at': approve_response.data['updated_at'],
            'expected_proposal_revision': approve_response.data['revision'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        self.assertEqual(undo_response.data['status'], PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(undo_response.data['review_note'], '')
        self.assertIsNone(undo_response.data['reviewed_at'])

        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(entry.notes, 'Original notes')
        self.assertEqual(entry.row_spacing_m, 0.25)
        # Append-only history: new version marked approval_undone.
        self.assertEqual(entry.version, initial_version + 2)
        revisions = list(entry.revisions.order_by('version'))
        self.assertEqual(revisions[-1].action, PublicCropRevision.ACTION_APPROVAL_UNDONE)
        self.assertEqual(revisions[-1].restored_from_version, initial_version)
        self.assertEqual(revisions[-1].version, entry.version)
        self.assertGreaterEqual(len(revisions), 3)

        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.active_dedupe_key, expected_dedupe_key)
        self.assertEqual(proposal.review_note, '')
        self.assertEqual(proposal.group_decisions, [])
        self.assertIsNone(proposal.reviewed_by)
        self.assertIsNone(proposal.reviewed_at)
        self.assertIsNone(proposal.approval_undo_token)
        self.assertIsNone(proposal.approval_undo_expires_at)
        self.assertIsNone(proposal.approval_notification_id)
        self.assertEqual(proposal.approval_undo_snapshot, {})
        # Messages and AI suggestion stay intact, while the outcome row is removed.
        self.assertTrue(PublicCropChangeProposalMessage.objects.filter(pk=message.pk).exists())
        self.assertTrue(PublicCropModerationSuggestion.objects.filter(pk=suggestion.pk).exists())
        self.assertEqual(
            PublicCropModerationSuggestionOutcome.objects.filter(proposal=proposal).count(), 0,
        )
        # Contributor receives NO notification even after the window passes.
        self.assertEqual(self._notifications(after_undo_window=True), [])

    def test_kept_approval_delivers_exactly_one_notification_after_window(self):
        entry = self._entry(notes='Before')
        proposal = self._submit(entry, {'notes': 'After'})
        response = self._approve(proposal, review_note='Approved note.')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._notifications(), [])

        notices = self._notifications(after_undo_window=True)
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]['context']['status'], PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(notices[0]['context']['review_note'], 'Approved note.')

    def test_undo_just_after_the_offered_time_succeeds_with_the_notice_still_held(self):
        entry = self._entry(notes='Before')
        proposal = self._submit(entry, {'notes': 'After'})
        response = self._approve(proposal, review_note='Approved by mistake.')
        proposal.refresh_from_db()
        late = proposal.reviewed_at + timedelta(
            seconds=public_crop_proposals.APPROVAL_UNDO_WINDOW_SECONDS + 1,
        )

        with mock.patch('django.utils.timezone.now', return_value=late):
            self.assertEqual(self._notifications(), [])
            undo_response = self._undo(proposal, {
                'undo_token': response.data['approval_undo']['token'],
            })

        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        self.assertEqual(undo_response.data['status'], PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(self._notifications(after_undo_window=True), [])

    def test_undo_partial_edit_approval_restores_values_and_proposal(self):
        entry = self._entry('PartialUndo', notes='Old note', row_spacing_m=0.2)
        proposal = self._submit(entry, {'notes': 'New note', 'row_spacing_m': 0.35})

        approve_response = self._approve(
            proposal,
            review_note='Half approved',
            group_decisions=[
                {'group': 'notes', 'decision': 'accept', 'note': ''},
                {'group': 'row_spacing_m', 'decision': 'reject', 'note': 'Keep 0.2'},
            ],
        )
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        self.assertEqual(
            approve_response.data['status'], PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
        )
        undo_meta = approve_response.data['approval_undo']

        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'New note')
        self.assertEqual(entry.row_spacing_m, 0.2)

        undo_response = self._undo(proposal, {'undo_token': undo_meta['token']})
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(entry.notes, 'Old note')
        self.assertEqual(entry.row_spacing_m, 0.2)
        self.assertEqual(entry.revisions.first().action, PublicCropRevision.ACTION_APPROVAL_UNDONE)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(proposal.group_decisions, [])
        self.assertEqual(self._notifications(after_undo_window=True), [])

    def test_undo_edit_approval_restores_pruned_trade_name_on_variety_rename(self):
        grant_public_library_moderator_access(self.moderator)
        self.moderator.is_superuser = True
        self.moderator.save(update_fields=['is_superuser'])
        entry = self._entry('Gelbe Birne')
        PublicCropTradeName.objects.create(
            public_crop=entry,
            language_code='fr',
            name='Poire jaune',
            source_url='https://example.org/poire-jaune',
            created_by=self.contributor,
            updated_by=self.contributor,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=self.contributor,
            summary='Rename variety',
            kind=PublicCropChangeProposal.KIND_EDIT,
            base_version=entry.version,
            proposed_data={'variety': 'Poire jaune'},
        )
        approve_response = self._approve(proposal, review_against_current=True)
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.variety, 'Poire jaune')
        self.assertFalse(PublicCropTradeName.objects.filter(public_crop=entry).exists())

        undo_response = self._undo(proposal, {
            'undo_token': approve_response.data['approval_undo']['token'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)
        entry.refresh_from_db()
        self.assertEqual(entry.variety, 'Gelbe Birne')
        restored = PublicCropTradeName.objects.get(public_crop=entry, language_code='fr')
        self.assertEqual(restored.name, 'Poire jaune')
        self.assertEqual(restored.source_url, 'https://example.org/poire-jaune')
        self.assertTrue(
            PublicCropTradeNameEvent.objects.filter(
                public_crop=entry, action=PublicCropTradeNameEvent.ACTION_REVERTED,
            ).exists(),
        )

    def test_undo_new_entry_approval_reverts_general_entry_and_project_crop_links(self):
        fresh_species = CropSpecies.objects.create(name='Testart')
        fresh_species.translations.create(language_code='de', common_name='Testart')
        project = self._create_project_for(self.contributor, 'Undo Farm', 'undo-farm')
        general_crop = Crop.objects.create(
            project=project,
            name='Testart',
            variety='',
            crop_species=fresh_species,
            row_spacing_m=0.3,
        )
        variety_crop = Crop.objects.create(
            project=project,
            name='Testart',
            variety='Gold',
            crop_species=fresh_species,
            row_spacing_m=0.25,
        )
        draft, proposal = self._new_entry_proposal(
            variety='Gold',
            source_crop=variety_crop,
            species=fresh_species,
            notes='Original draft note',
        )

        approve_response = self._approve(
            proposal,
            review_note='Welcome!',
            group_decisions=[
                {'group': 'variety', 'decision': 'accept', 'note': ''},
                {'group': 'notes', 'decision': 'reject', 'note': 'Too brief'},
                {'group': 'row_spacing_m', 'decision': 'accept', 'note': ''},
            ],
        )
        self.assertEqual(approve_response.status_code, status.HTTP_200_OK, approve_response.data)
        draft.refresh_from_db()
        general_crop.refresh_from_db()
        variety_crop.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(draft.notes, '')
        self.assertEqual(variety_crop.source_public_crop_id, draft.pk)
        created_general_id = general_crop.source_public_crop_id
        self.assertIsNotNone(created_general_id)
        self.assertTrue(PublicCrop.objects.filter(pk=created_general_id).exists())
        self.assertEqual(self._notifications(), [])

        undo_response = self._undo(proposal, {
            'undo_token': approve_response.data['approval_undo']['token'],
            'expected_proposal_updated_at': approve_response.data['updated_at'],
            'expected_proposal_revision': approve_response.data['revision'],
        })
        self.assertEqual(undo_response.status_code, status.HTTP_200_OK, undo_response.data)

        draft.refresh_from_db()
        general_crop.refresh_from_db()
        variety_crop.refresh_from_db()
        proposal.refresh_from_db()
        # Draft is back to draft with original notes; created general entry is gone.
        self.assertEqual(draft.status, PublicCrop.STATUS_DRAFT)
        self.assertEqual(draft.notes, 'Original draft note')
        self.assertIsNone(draft.published_at)
        self.assertFalse(PublicCrop.objects.filter(pk=created_general_id).exists())
        # Contributor's project crops have the exact same links as before.
        self.assertIsNone(variety_crop.source_public_crop_id)
        self.assertIsNone(variety_crop.derived_from_public_crop_id)
        self.assertIsNone(variety_crop.source_public_version)
        self.assertIsNone(general_crop.source_public_crop_id)
        self.assertIsNone(general_crop.derived_from_public_crop_id)
        self.assertIsNone(general_crop.source_public_version)
        # Proposal is pending again with _rejected_new_entry_values cleaned up.
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertNotIn('_rejected_new_entry_values', proposal.proposed_data)
        self.assertEqual(self._notifications(after_undo_window=True), [])

    def test_undo_new_entry_kept_delivers_exactly_one_notification(self):
        draft, proposal = self._new_entry_proposal(variety='Solis')
        response = self._approve(proposal, review_note='Published!')
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(self._notifications(), [])

        notices = self._notifications(after_undo_window=True)
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]['context']['status'], PublicCropChangeProposal.STATUS_APPROVED)
        self.assertEqual(notices[0]['context']['review_note'], 'Published!')

    def test_undo_refused_after_window_for_other_moderator_and_on_replay(self):
        entry = self._entry(notes='Old')
        proposal = self._submit(entry, {'notes': 'New'})
        approve_response = self._approve(proposal)
        token = approve_response.data['approval_undo']['token']

        # Listing proposals never exposes approval undo metadata.
        for client in (self.client, self.contributor_client):
            listed = client.get(f'{API}{entry.pk}/change-proposals/')
            self.assertEqual(listed.status_code, status.HTTP_200_OK)
            for item in listed.data:
                self.assertNotIn('approval_undo', item)
                self.assertNotIn('approval_undo_token', item)
                self.assertNotIn('approval_undo_snapshot', item)

        # Missing token -> 400.
        missing = self._undo(proposal, {})
        self.assertEqual(missing.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(missing.data['code'], 'undo_token_required')

        # Non-moderator -> 403.
        forbidden = self._undo(proposal, {'undo_token': token}, client=self.contributor_client)
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Another moderator -> 409 conflict.
        other_mod = self._undo(proposal, {'undo_token': token}, client=self.other_moderator_client)
        self.assertEqual(other_mod.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(other_mod.data['code'], 'approval_undo_conflict')

        # After 12 seconds -> 409 expired.
        future = timezone.now() + timedelta(
            seconds=public_crop_proposals.APPROVAL_UNDO_ACCEPTED_SECONDS + 1,
        )
        with mock.patch('django.utils.timezone.now', return_value=future):
            expired = self._undo(proposal, {'undo_token': token})
        self.assertEqual(expired.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(expired.data['code'], 'approval_undo_expired')
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'New')

        # Within window succeeds once; replay is refused.
        ok = self._undo(proposal, {'undo_token': token})
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        replay = self._undo(proposal, {'undo_token': token})
        self.assertEqual(replay.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(replay.data['code'], 'approval_undo_conflict')

    def test_undo_refused_for_api_token_and_mcp_auth(self):
        entry = self._entry(notes='Old')
        proposal = self._submit(entry, {'notes': 'New'})
        approve_response = self._approve(proposal)
        token = approve_response.data['approval_undo']['token']

        project = self._create_project_for(self.moderator, 'Token Proj', 'token-proj')
        api_token, _raw = ProjectApiToken.create_token(
            user=self.moderator,
            project=project,
            name='Mod token',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.force_authenticate(user=self.moderator, token=api_token)
        refused = self._undo(proposal, {'undo_token': token}, client=token_client)
        self.assertEqual(refused.status_code, status.HTTP_403_FORBIDDEN)

        # Also test non-session auth (e.g. MCP OAuth) hitting the view directly.
        from types import SimpleNamespace

        mcp_client = APIClient()
        mcp_client.force_authenticate(user=self.moderator, token=SimpleNamespace(kind='mcp'))
        mcp_refused = self._undo(proposal, {'undo_token': token}, client=mcp_client)
        self.assertEqual(mcp_refused.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(mcp_refused.data['code'], 'session_required')
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'New')

    def test_undo_refused_when_entry_or_proposal_changed_in_meantime(self):
        # 1. Entry changed after approval.
        entry = self._entry('ChangedEntry', notes='Before')
        proposal = self._submit(entry, {'notes': 'After'})
        resp = self._approve(proposal)
        token = resp.data['approval_undo']['token']

        entry.refresh_from_db()
        entry.notes = 'Later edit'
        entry.version += 1
        entry.save(update_fields=['notes', 'version', 'updated_at'])

        refused = self._undo(proposal, {'undo_token': token})
        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused.data['code'], 'approval_undo_conflict')
        entry.refresh_from_db()
        self.assertEqual(entry.notes, 'Later edit')

        # 2. Proposal changed after approval.
        entry2 = self._entry('ChangedProposal', notes='Before')
        proposal2 = self._submit(entry2, {'notes': 'After'})
        resp2 = self._approve(proposal2)
        token2 = resp2.data['approval_undo']['token']
        PublicCropChangeProposal.objects.filter(pk=proposal2.pk).update(
            review_note='Amended by script',
            revision=proposal2.revision + 1,
        )
        refused2 = self._undo(proposal2, {'undo_token': token2})
        self.assertEqual(refused2.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused2.data['code'], 'approval_undo_conflict')
        entry2.refresh_from_db()
        self.assertEqual(entry2.notes, 'After')

    def test_undo_new_entry_refused_when_imported_or_linked_crop_modified(self):
        # 1. Another grower imported the new entry.
        draft, proposal = self._new_entry_proposal(variety='ImportedOne')
        resp = self._approve(proposal)
        token = resp.data['approval_undo']['token']
        other_project = self._create_project_for(self.other_moderator, 'Other', 'other-imp')
        Crop.objects.create(
            project=other_project,
            name='Spinat',
            variety='ImportedOne',
            crop_species=self.species,
            source_public_crop=draft,
            derived_from_public_crop=draft,
            origin_type=Crop.ORIGIN_IMPORTED,
        )
        refused = self._undo(proposal, {'undo_token': token})
        self.assertEqual(refused.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused.data['code'], 'approval_undo_conflict')
        draft.refresh_from_db()
        self.assertEqual(draft.status, PublicCrop.STATUS_PUBLISHED)

        # 2. Contributor's linked project crop was modified afterwards.
        owner_project = self._create_project_for(self.contributor, 'Owner', 'owner-mod')
        source_crop = Crop.objects.create(
            project=owner_project,
            name='Spinat',
            variety='EditedAfter',
            crop_species=self.species,
        )
        draft2, proposal2 = self._new_entry_proposal(
            variety='EditedAfter', source_crop=source_crop,
        )
        resp2 = self._approve(proposal2)
        token2 = resp2.data['approval_undo']['token']
        source_crop.refresh_from_db()
        source_crop.notes = 'Changed right after approval'
        source_crop.save(update_fields=['notes', 'updated_at'])

        refused2 = self._undo(proposal2, {'undo_token': token2})
        self.assertEqual(refused2.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(refused2.data['code'], 'approval_undo_conflict')
        draft2.refresh_from_db()
        self.assertEqual(draft2.status, PublicCrop.STATUS_PUBLISHED)

    def test_bulk_package_and_restore_approvals_do_not_get_approval_undo(self):
        # Bulk approval.
        bulk_entry = self._entry('BulkNoUndo', notes='Old')
        bulk_proposal = self._submit(bulk_entry, {'notes': 'New'})
        bulk_resp = self._bulk_approve([self._item(bulk_proposal)])
        self.assertEqual(bulk_resp.status_code, status.HTTP_200_OK, bulk_resp.data)
        bulk_proposal.refresh_from_db()
        self.assertIsNone(bulk_proposal.approval_undo_token)
        # Immediate notification (not held).
        self.assertEqual(len(self._notifications()), 1)

        # Package proposal.
        pkg_entry = self._entry('PkgNoUndo', notes='Old')
        pkg = PublicCropChangePackage.objects.create()
        pkg_proposal = self._submit(pkg_entry, {'notes': 'New'})
        pkg_proposal.package = pkg
        pkg_proposal.save(update_fields=['package'])
        pkg_resp = self._approve(pkg_proposal)
        self.assertEqual(pkg_resp.status_code, status.HTTP_200_OK, pkg_resp.data)
        self.assertNotIn('approval_undo', pkg_resp.data)

        # Version restore proposal.
        restore_entry = self._entry('RestoreNoUndo', notes='v1')
        create_public_crop_revision(
            public_crop=restore_entry,
            user=self.moderator,
            action=PublicCropRevision.ACTION_CREATED,
        )
        restore_entry.notes = 'v2'
        restore_entry.version = 2
        restore_entry.save(update_fields=['notes', 'version'])
        create_public_crop_revision(
            public_crop=restore_entry,
            user=self.moderator,
            action=PublicCropRevision.ACTION_UPDATED,
        )
        restore_proposal = queue_public_crop_version_restore(
            public_crop=restore_entry,
            user=self.contributor,
            version=1,
            base_version=2,
            origin_api=False,
            origin_declared_agent=False,
        )
        self.assertIsInstance(restore_proposal, PublicCropChangeProposal)
        restore_resp = self._approve(restore_proposal)
        self.assertEqual(restore_resp.status_code, status.HTTP_200_OK, restore_resp.data)
        self.assertNotIn('approval_undo', restore_resp.data)

    def test_evaluation_totals_drop_undone_approval_and_keep_others(self):
        # 1. Matched approval (stays).
        e1 = self._entry('Eval1', notes='A')
        p1 = self._submit(e1, {'notes': 'B'})
        s1 = PublicCropModerationSuggestion.objects.create(
            proposal=p1,
            recommendation=PublicCropModerationSuggestion.RECOMMENDATION_APPROVE,
            reason='Approve',
            group_decisions=[],
            entry_version=e1.version,
            proposal_revision=p1.revision,
            connection_kind=PublicCropModerationSuggestion.CONNECTION_MCP,
            connection_name='Test AI',
            submitted_at=timezone.now(),
        )
        self._approve(p1, ai_suggestion_submitted_at=s1.submitted_at.isoformat())

        # 2. Opposite approval (undone -> dropped!).
        e2 = self._entry('Eval2', notes='A')
        p2 = self._submit(e2, {'notes': 'B'})
        s2 = PublicCropModerationSuggestion.objects.create(
            proposal=p2,
            recommendation=PublicCropModerationSuggestion.RECOMMENDATION_REJECT,
            reason='Reject',
            group_decisions=[],
            entry_version=e2.version,
            proposal_revision=p2.revision,
            connection_kind=PublicCropModerationSuggestion.CONNECTION_MCP,
            connection_name='Test AI',
            submitted_at=timezone.now(),
        )
        r2 = self._approve(p2, ai_suggestion_submitted_at=s2.submitted_at.isoformat())
        totals_before = moderation_suggestions.evaluation_totals()
        self.assertEqual(totals_before['matched'], 1)
        self.assertEqual(totals_before['opposite'], 1)

        undo_r2 = self._undo(p2, {'undo_token': r2.data['approval_undo']['token']})
        self.assertEqual(undo_r2.status_code, status.HTTP_200_OK, undo_r2.data)
        totals_after = moderation_suggestions.evaluation_totals()
        self.assertEqual(totals_after['matched'], 1)
        self.assertEqual(totals_after['opposite'], 0)
        self.assertEqual(totals_after['changed'], 0)
        self.assertEqual(totals_after['total'], 1)


@pytest.mark.postgres
class PublicCropProposalApprovalUndoConcurrencyTest(TransactionTestCase):
    """Two concurrent undo-approve requests on PostgreSQL: only one wins, the other gets 409."""

    def test_concurrent_undo_requests_allow_only_one_winner(self):
        if connection.vendor != 'postgresql':
            pytest.skip('PostgreSQL row-lock concurrency regression for undo-approve')
        moderator = User.objects.create_user(
            username='conc-mod', email='conc-mod@example.com', password='pw', is_active=True,
        )
        grant_public_library_moderator_access(moderator)
        contributor = User.objects.create_user(
            username='conc-contrib',
            email='conc-contrib@example.com',
            password='pw',
            is_active=True,
        )
        species = CropSpecies.objects.create(name='Spinat concurrency test')
        species.translations.create(language_code='de', common_name='Spinat')
        entry = PublicCrop.objects.create(
            name='Spinat',
            variety='Race',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            created_by=contributor,
            notes='Before race',
            version=1,
        )
        create_public_crop_revision(
            public_crop=entry, user=contributor, action=PublicCropRevision.ACTION_CREATED,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            proposed_by=contributor,
            summary='Race edit',
            kind=PublicCropChangeProposal.KIND_EDIT,
            base_version=1,
            proposed_data={'notes': 'After race'},
        )
        client = APIClient()
        client.force_authenticate(user=moderator)
        approve_resp = client.post(
            f'{API}{entry.pk}/change-proposals/{proposal.pk}/approve/',
            {
                'expected_version': 1,
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
                'expected_proposal_revision': proposal.revision,
                'review_against_current': True,
            },
            format='json',
        )
        self.assertEqual(approve_resp.status_code, status.HTTP_200_OK, approve_resp.data)
        token = approve_resp.data['approval_undo']['token']

        barrier = Barrier(2)

        def _worker(_: int) -> tuple[int, str | None]:
            connections.close_all()
            worker_client = APIClient()
            worker_client.force_authenticate(user=moderator)
            barrier.wait(timeout=5)
            try:
                response = worker_client.post(
                    f'{API}{entry.pk}/change-proposals/{proposal.pk}/undo-approve/',
                    {'undo_token': token},
                    format='json',
                )
                return response.status_code, response.data.get('code')
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(_worker, range(2)))

        statuses = sorted(code for code, _ in results)
        self.assertEqual(statuses, [status.HTTP_200_OK, status.HTTP_409_CONFLICT], results)
        error_codes = [err for code, err in results if code == status.HTTP_409_CONFLICT]
        self.assertEqual(error_codes, ['approval_undo_conflict'])

        entry.refresh_from_db()
        proposal.refresh_from_db()
        self.assertEqual(entry.notes, 'Before race')
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertEqual(
            entry.revisions.filter(action=PublicCropRevision.ACTION_APPROVAL_UNDONE).count(), 1,
        )
