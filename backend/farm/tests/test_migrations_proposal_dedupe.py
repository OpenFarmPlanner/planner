"""Migration tests for 0201_public_crop_change_proposal_dedupe (#2416)."""

from __future__ import annotations

from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestPublicCropProposalDedupeMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0200_public_crop_change_proposal_contributions')]
    migrate_to: ClassVar = [('farm', '0201_public_crop_change_proposal_dedupe')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        User = apps.get_model('auth', 'User')
        CropSpecies = apps.get_model('crops', 'CropSpecies')
        PublicCrop = apps.get_model('farm', 'PublicCrop')
        PublicCropChangeProposal = apps.get_model('farm', 'PublicCropChangeProposal')

        cls.author = User.objects.create_user(
            username='dedupe-mig-author', password='pw', is_active=True,
        )
        cls.other_author = User.objects.create_user(
            username='dedupe-mig-other', password='pw', is_active=True,
        )
        species = CropSpecies.objects.create(
            name='Dedupe Lettuce',
            name_normalized='dedupe lettuce',
            status='published',
        )

        # Reliable same-contributor edit duplicates with matching base_version & base_state.
        cls.reliable_entry = PublicCrop.objects.create(
            name='Dedupe Lettuce',
            name_normalized='dedupe lettuce',
            variety='Bijella',
            variety_normalized='bijella',
            status='published',
            crop_species=species,
            created_by=cls.author,
            version=1,
            growth_duration_days=50,
            harvest_duration_days=20,
        )
        reliable_base = {
            'version': 1,
            'status': 'published',
            'crop_species': species.pk,
            'fields': {
                'growth_duration_days': {'value': 50, 'effective': 50, 'inherited_from': None},
                'harvest_duration_days': {'value': 20, 'effective': 20, 'inherited_from': None},
            },
        }
        p1 = PublicCropChangeProposal.objects.create(
            public_crop=cls.reliable_entry,
            proposed_by=cls.author,
            kind='edit',
            status='pending',
            summary='First spacing tweak',
            proposed_data={'growth_duration_days': 55},
            base_version=1,
            base_state=reliable_base,
        )
        p2 = PublicCropChangeProposal.objects.create(
            public_crop=cls.reliable_entry,
            proposed_by=cls.author,
            kind='edit',
            status='pending',
            summary='Second tweak + harvest',
            proposed_data={'growth_duration_days': 60, 'harvest_duration_days': 25},
            base_version=1,
            base_state=reliable_base,
        )
        # Different contributor on the same entry MUST stay separate.
        p_other = PublicCropChangeProposal.objects.create(
            public_crop=cls.reliable_entry,
            proposed_by=cls.other_author,
            kind='edit',
            status='pending',
            summary='Other contributor edit',
            proposed_data={'growth_duration_days': 48},
            base_version=1,
            base_state=reliable_base,
        )
        cls.reliable_ids = (p1.pk, p2.pk, p_other.pk)

        # Ambiguous legacy duplicates (no base_state / mismatched base) MUST NOT be discarded.
        cls.ambiguous_entry = PublicCrop.objects.create(
            name='Dedupe Lettuce',
            name_normalized='dedupe lettuce',
            variety='Little Gem',
            variety_normalized='little gem',
            status='published',
            crop_species=species,
            created_by=cls.author,
            version=2,
            growth_duration_days=45,
        )
        a1 = PublicCropChangeProposal.objects.create(
            public_crop=cls.ambiguous_entry,
            proposed_by=cls.author,
            kind='edit',
            status='pending',
            summary='Legacy without base_state',
            proposed_data={'growth_duration_days': 47},
            base_version=None,
            base_state={},
        )
        a2 = PublicCropChangeProposal.objects.create(
            public_crop=cls.ambiguous_entry,
            proposed_by=cls.author,
            kind='edit',
            status='pending',
            summary='Later edit on v2',
            proposed_data={'growth_duration_days': 49},
            base_version=2,
            base_state={
                'version': 2,
                'status': 'published',
                'crop_species': species.pk,
                'fields': {
                    'growth_duration_days': {'value': 45, 'effective': 45, 'inherited_from': None},
                },
            },
        )
        cls.ambiguous_ids = (a1.pk, a2.pk)

    def test_reliable_duplicates_merged_and_ambiguous_preserved(self) -> None:
        PublicCropChangeProposal = self.new_apps.get_model('farm', 'PublicCropChangeProposal')
        p1_id, p2_id, p_other_id = self.reliable_ids
        a1_id, a2_id = self.ambiguous_ids

        p1 = PublicCropChangeProposal.objects.get(pk=p1_id)
        p2 = PublicCropChangeProposal.objects.get(pk=p2_id)
        p_other = PublicCropChangeProposal.objects.get(pk=p_other_id)

        assert p1.status == 'pending'
        assert p1.proposed_data == {'growth_duration_days': 60, 'harvest_duration_days': 25}
        assert p1.revision == 2
        assert p1.active_dedupe_key is not None
        assert len(p1.consolidation_events) == 1

        assert p2.status == 'merged'
        assert p2.merged_into_id == p1.pk
        assert p2.active_dedupe_key is None

        # Different contributor stays untouched and pending.
        assert p_other.status == 'pending'
        assert p_other.proposed_data == {'growth_duration_days': 48}
        assert p_other.active_dedupe_key is not None
        assert p_other.active_dedupe_key != p1.active_dedupe_key

        # Ambiguous legacy duplicates both stay pending for moderator review/merge:
        # legacy base-less a1 stays pending with active_dedupe_key=None while
        # recorded-base a2 holds the active dedupe key for future submissions.
        a1 = PublicCropChangeProposal.objects.get(pk=a1_id)
        a2 = PublicCropChangeProposal.objects.get(pk=a2_id)
        assert a1.status == 'pending'
        assert a2.status == 'pending'
        assert a1.active_dedupe_key is None
        assert a2.active_dedupe_key == f'edit:{self.author.pk}:{self.ambiguous_entry.pk}'


@pytest.mark.django_db
@pytest.mark.postgres
class TestProposalDedupeMigrationWithSourceCropBackfill(MigrationTestBase):
    """Backfilling ``source_crop`` must not block the unique constraint on PostgreSQL.

    The backfill leaves deferred foreign-key checks pending in the migration's
    transaction, and PostgreSQL refuses CREATE INDEX while checks are pending.
    Production hit this on 2026-12-16 with legacy proposals that carried
    ``_source_crop_id``; the earlier fixture had none.
    """

    migrate_from: ClassVar = [('farm', '0200_public_crop_change_proposal_contributions')]
    migrate_to: ClassVar = [('farm', '0201_public_crop_change_proposal_dedupe')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        User = apps.get_model('auth', 'User')
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        CropSpecies = apps.get_model('crops', 'CropSpecies')
        PublicCrop = apps.get_model('farm', 'PublicCrop')
        PublicCropChangeProposal = apps.get_model('farm', 'PublicCropChangeProposal')

        author = User.objects.create_user(
            username='backfill-mig-author', password='pw', is_active=True,
        )
        species = CropSpecies.objects.create(
            name='Backfill Carrot', name_normalized='backfill carrot', status='published',
        )
        project = Project.objects.create(name='Backfill project', slug='backfill-project')
        crop = Crop.objects.create(
            project=project, name='Carrot', name_normalized='carrot',
            growth_duration_days=70, harvest_duration_days=14,
        )
        entry = PublicCrop.objects.create(
            name='Backfill Carrot', name_normalized='backfill carrot',
            variety='Nantaise', variety_normalized='nantaise', status='published',
            crop_species=species, created_by=author, version=1, growth_duration_days=70,
        )
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry, proposed_by=author, kind='edit', status='pending',
            summary='Legacy edit with a source crop',
            proposed_data={'growth_duration_days': 72, '_source_crop_id': crop.pk},
            base_version=1, base_state={},
        )
        cls.crop_id = crop.pk
        cls.proposal_id = proposal.pk

    def test_source_crop_backfilled_and_constraint_created(self) -> None:
        PublicCropChangeProposal = self.new_apps.get_model('farm', 'PublicCropChangeProposal')
        proposal = PublicCropChangeProposal.objects.get(pk=self.proposal_id)
        assert proposal.source_crop_id == self.crop_id
        assert proposal.status == 'pending'
