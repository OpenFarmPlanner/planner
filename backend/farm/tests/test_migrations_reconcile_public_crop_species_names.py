"""Migration test for 0197_reconcile_public_crop_species_names."""

from __future__ import annotations

from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestReconcilePublicCropSpeciesNamesMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0196_library_direct_edit_token_and_revision_origin')]
    migrate_to: ClassVar = [('farm', '0197_reconcile_public_crop_species_names')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        CropSpecies = apps.get_model('crops', 'CropSpecies')
        CropSpeciesTranslation = apps.get_model('crops', 'CropSpeciesTranslation')
        PublicCrop = apps.get_model('farm', 'PublicCrop')
        PublicCropRevision = apps.get_model('farm', 'PublicCropRevision')
        PublicCropTradeName = apps.get_model('farm', 'PublicCropTradeName')

        beetroot = CropSpecies.objects.create(
            name='Test Rote Rübe',
            name_normalized='test rote rübe',
            status='published',
        )
        CropSpeciesTranslation.objects.create(
            species=beetroot,
            language_code='de',
            common_name='Test Rote Rübe',
            common_name_normalized='test rote rübe',
            synonyms=['Rote Bete'],
            regional_names={'switzerland': 'Rande'},
        )
        CropSpeciesTranslation.objects.create(
            species=beetroot,
            language_code='en',
            common_name='Test Beetroot',
            common_name_normalized='test beetroot',
        )

        # Published German variety carrying a stale synonym name + trade name.
        stale_de = PublicCrop.objects.create(
            name='Rote Bete',
            name_normalized='rote bete',
            variety='Chioggia',
            variety_normalized='chioggia',
            status='published',
            crop_species=beetroot,
            original_language_code='de',
            version=1,
            growth_duration_days=75,
        )
        PublicCropTradeName.objects.create(
            public_crop=stale_de,
            language_code='fr',
            name='Betterave Chioggia',
            name_normalized='betterave chioggia',
        )
        cls.stale_de_id = stale_de.pk

        # Published English entry carrying a stale name + an existing v1 revision.
        stale_en = PublicCrop.objects.create(
            name='Red Beet',
            name_normalized='red beet',
            variety='Detroit',
            variety_normalized='detroit',
            status='published',
            crop_species=beetroot,
            original_language_code='en',
            version=1,
        )
        PublicCropRevision.objects.create(
            public_crop=stale_en,
            version=1,
            action='created',
            snapshot={'name': 'Red Beet', 'variety': 'Detroit', 'crop_species': beetroot.pk},
            changed_fields=[],
        )
        cls.stale_en_id = stale_en.pk

        # Already canonical general entry must stay at version 1 with no new revision.
        clean_general = PublicCrop.objects.create(
            name='Test Rote Rübe',
            name_normalized='test rote rübe',
            variety='',
            variety_normalized='',
            status='published',
            crop_species=beetroot,
            original_language_code='de',
            version=1,
        )
        cls.clean_general_id = clean_general.pk

        # Queued draft entry updates in place without bumping version or writing revisions.
        stale_draft = PublicCrop.objects.create(
            name='Rote Bete',
            name_normalized='rote bete',
            variety='Golden Eye',
            variety_normalized='golden eye',
            status='draft',
            crop_species=beetroot,
            original_language_code='de',
            version=1,
        )
        cls.stale_draft_id = stale_draft.pk

        # Withdrawn and removed entries preserve their historical state untouched.
        withdrawn = PublicCrop.objects.create(
            name='Rote Bete',
            name_normalized='rote bete',
            variety='Old Withdrawn',
            variety_normalized='old withdrawn',
            status='withdrawn',
            crop_species=beetroot,
            original_language_code='de',
            version=1,
        )
        cls.withdrawn_id = withdrawn.pk

        removed = PublicCrop.objects.create(
            name='Rote Bete',
            name_normalized='rote bete',
            variety='Old Removed',
            variety_normalized='old removed',
            status='removed',
            crop_species=beetroot,
            original_language_code='de',
            version=1,
        )
        cls.removed_id = removed.pk

        # Legacy unlinked entry stays untouched (no guessing or deletion).
        legacy_unlinked = PublicCrop.objects.create(
            name='Rote Bete',
            name_normalized='rote bete',
            variety='Legacy Unlinked',
            variety_normalized='legacy unlinked',
            status='published',
            crop_species=None,
            original_language_code='de',
            version=1,
        )
        cls.legacy_unlinked_id = legacy_unlinked.pk

    def test_stale_published_entries_reconcile_with_revisions_and_preserve_data(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        PublicCropRevision = self.new_apps.get_model('farm', 'PublicCropRevision')
        PublicCropTradeName = self.new_apps.get_model('farm', 'PublicCropTradeName')

        stale_de = PublicCrop.objects.get(pk=self.stale_de_id)
        assert stale_de.name == 'Test Rote Rübe'
        assert stale_de.name_normalized == 'test rote rübe'
        assert stale_de.variety == 'Chioggia'
        assert stale_de.growth_duration_days == 75
        assert stale_de.version == 2
        assert PublicCropTradeName.objects.filter(
            public_crop_id=stale_de.pk, language_code='fr', name='Betterave Chioggia',
        ).exists()
        de_revisions = list(
            PublicCropRevision.objects.filter(public_crop_id=stale_de.pk).order_by('version')
        )
        assert [rev.version for rev in de_revisions] == [1, 2]
        assert de_revisions[0].action == 'created'
        assert de_revisions[0].snapshot['name'] == 'Rote Bete'
        assert de_revisions[1].action == 'updated'
        assert de_revisions[1].snapshot['name'] == 'Test Rote Rübe'
        assert de_revisions[1].changed_fields == [
            {'field': 'name', 'old_value': 'Rote Bete', 'new_value': 'Test Rote Rübe'},
        ]

        stale_en = PublicCrop.objects.get(pk=self.stale_en_id)
        assert stale_en.name == 'Test Beetroot'
        assert stale_en.name_normalized == 'test beetroot'
        assert stale_en.version == 2
        en_revisions = list(
            PublicCropRevision.objects.filter(public_crop_id=stale_en.pk).order_by('version')
        )
        assert [rev.version for rev in en_revisions] == [1, 2]
        assert en_revisions[1].changed_fields == [
            {'field': 'name', 'old_value': 'Red Beet', 'new_value': 'Test Beetroot'},
        ]

    def test_clean_draft_historical_and_unlinked_entries_follow_invariants(self) -> None:
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')
        PublicCropRevision = self.new_apps.get_model('farm', 'PublicCropRevision')

        clean_general = PublicCrop.objects.get(pk=self.clean_general_id)
        assert clean_general.name == 'Test Rote Rübe'
        assert clean_general.version == 1
        assert not PublicCropRevision.objects.filter(public_crop_id=clean_general.pk).exists()

        stale_draft = PublicCrop.objects.get(pk=self.stale_draft_id)
        assert stale_draft.name == 'Test Rote Rübe'
        assert stale_draft.name_normalized == 'test rote rübe'
        assert stale_draft.version == 1
        assert not PublicCropRevision.objects.filter(public_crop_id=stale_draft.pk).exists()

        for pk in (self.withdrawn_id, self.removed_id, self.legacy_unlinked_id):
            row = PublicCrop.objects.get(pk=pk)
            assert row.name == 'Rote Bete'
            assert row.version == 1
            assert not PublicCropRevision.objects.filter(public_crop_id=pk).exists()
