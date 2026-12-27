"""Migration test for 0226_crop_notes_language_code and
0227_backfill_crop_notes_language_code (#3069)."""

from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestCropNotesLanguageCodeMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0225_crop_task_template_repeat_yearly')]
    migrate_to: ClassVar = [('farm', '0227_backfill_crop_notes_language_code')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        Project = apps.get_model('farm', 'Project')
        Crop = apps.get_model('farm', 'Crop')
        PublicCrop = apps.get_model('farm', 'PublicCrop')
        PublicCropTranslation = apps.get_model('farm', 'PublicCropTranslation')
        PublicCropRevision = apps.get_model('farm', 'PublicCropRevision')

        project = Project.objects.create(name='Migration Notes Lang', slug='migration-notes-lang')

        entry = PublicCrop.objects.create(
            name='Tomate',
            name_normalized='tomate',
            variety='Moneymaker',
            variety_normalized='moneymaker',
            notes='Deutsche Beschreibung',
            original_language_code='de',
            status='published',
            version=2,
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='de', description='Deutsche Beschreibung',
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='nl', description='Nederlandse beschrijving',
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='fr', description='Texte partagé',
        )
        PublicCropTranslation.objects.create(
            public_crop=entry, language_code='it', description='Texte partagé',
        )
        PublicCropRevision.objects.create(
            public_crop=entry,
            version=1,
            action='created',
            snapshot={
                'notes': 'Alte deutsche Fassung',
                'original_language_code': 'de',
            },
        )

        # 1. Exact match with original language text.
        cls.exact_original = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='Original', variety_normalized='original',
            notes='Deutsche Beschreibung',
            source_public_crop=entry, derived_from_public_crop=entry,
            source_public_version=2, is_modified_from_source=False,
        )
        # 2. Exact match with non-original translation.
        cls.exact_translation = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='Dutch', variety_normalized='dutch',
            notes='Nederlandse beschrijving',
            source_public_crop=entry, derived_from_public_crop=entry,
            source_public_version=2, is_modified_from_source=False,
        )
        # 3. API 1.364.0 case: user's own notes wrongly stored with is_modified_from_source=False.
        cls.user_own_wrongly_unmodified = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='OwnNotes', variety_normalized='ownnotes',
            notes='Mijn eigen teeltnotities',
            source_public_crop=entry, derived_from_public_crop=entry,
            source_public_version=2, is_modified_from_source=False,
        )
        # 4. Ambiguous identical text in two languages (fr & it).
        cls.ambiguous = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='Ambiguous', variety_normalized='ambiguous',
            notes='Texte partagé',
            source_public_crop=entry, derived_from_public_crop=entry,
            source_public_version=2, is_modified_from_source=False,
        )
        # 5. Match against older revision at source_public_version=1.
        cls.older_revision_match = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='OldRev', variety_normalized='oldrev',
            notes='Alte deutsche Fassung',
            source_public_crop=entry, derived_from_public_crop=entry,
            source_public_version=1, is_modified_from_source=False,
        )
        # 6. Unlinked crop whose notes still match library text.
        cls.unlinked_match = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='UnlinkedMatch', variety_normalized='unlinkedmatch',
            notes='Deutsche Beschreibung',
            source_public_crop=None, derived_from_public_crop=entry,
            is_modified_from_source=False,
        )
        # 7. Private crop with blank notes.
        cls.blank_notes = Crop.objects.create(
            project=project, name='Tomate', name_normalized='tomate',
            variety='Blank', variety_normalized='blank',
            notes='',
            source_public_crop=entry, derived_from_public_crop=entry,
            is_modified_from_source=False,
        )

    def test_backfills_only_unambiguous_library_notes_without_mutating_text(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')
        rows = {
            row.pk: row for row in Crop.objects.filter(
                pk__in=[
                    self.exact_original.pk,
                    self.exact_translation.pk,
                    self.user_own_wrongly_unmodified.pk,
                    self.ambiguous.pk,
                    self.older_revision_match.pk,
                    self.unlinked_match.pk,
                    self.blank_notes.pk,
                ],
            )
        }

        assert rows[self.exact_original.pk].notes_language_code == 'de'
        assert rows[self.exact_original.pk].notes == 'Deutsche Beschreibung'

        assert rows[self.exact_translation.pk].notes_language_code == 'nl'
        assert rows[self.exact_translation.pk].notes == 'Nederlandse beschrijving'

        # Must never label user's own notes, even when wrongly stored as unmodified.
        assert rows[self.user_own_wrongly_unmodified.pk].notes_language_code == ''
        assert rows[self.user_own_wrongly_unmodified.pk].notes == 'Mijn eigen teeltnotities'

        assert rows[self.ambiguous.pk].notes_language_code == ''
        assert rows[self.ambiguous.pk].notes == 'Texte partagé'

        assert rows[self.older_revision_match.pk].notes_language_code == 'de'
        assert rows[self.older_revision_match.pk].notes == 'Alte deutsche Fassung'

        assert rows[self.unlinked_match.pk].notes_language_code == 'de'
        assert rows[self.blank_notes.pk].notes_language_code == ''
