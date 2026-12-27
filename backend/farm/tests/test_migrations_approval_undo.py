"""Migration test for 0228_approval_undo (#3164)."""

from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestApprovalUndoMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0227_backfill_crop_notes_language_code')]
    migrate_to: ClassVar = [('farm', '0228_approval_undo')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        PublicCrop = apps.get_model('farm', 'PublicCrop')
        PublicCropChangeProposal = apps.get_model('farm', 'PublicCropChangeProposal')
        PublicCropRevision = apps.get_model('farm', 'PublicCropRevision')

        entry = PublicCrop.objects.create(
            name='Tomate',
            name_normalized='tomate',
            variety='Matina',
            variety_normalized='matina',
            status='published',
            version=1,
        )
        cls.proposal_id = PublicCropChangeProposal.objects.create(
            public_crop=entry,
            summary='Existing proposal',
            kind='edit',
            status='pending',
        ).pk
        cls.revision_id = PublicCropRevision.objects.create(
            public_crop=entry,
            version=1,
            action='created',
            snapshot={'name': 'Tomate'},
        ).pk

    def test_new_fields_default_cleanly_and_revision_action_supported(self) -> None:
        PublicCropChangeProposal = self.new_apps.get_model('farm', 'PublicCropChangeProposal')
        PublicCropRevision = self.new_apps.get_model('farm', 'PublicCropRevision')

        proposal = PublicCropChangeProposal.objects.get(pk=self.proposal_id)
        assert proposal.approval_undo_token is None
        assert proposal.approval_undo_expires_at is None
        assert proposal.approval_notification_id is None
        assert proposal.approval_undo_snapshot == {}

        revision = PublicCropRevision.objects.get(pk=self.revision_id)
        assert revision.action == 'created'
        undone = PublicCropRevision.objects.create(
            public_crop_id=revision.public_crop_id,
            version=2,
            action='approval_undone',
            snapshot={'name': 'Tomate'},
            restored_from_version=1,
        )
        assert undone.action == 'approval_undone'
