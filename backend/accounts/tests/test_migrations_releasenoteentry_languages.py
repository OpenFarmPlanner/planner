from datetime import UTC, datetime
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

TARGETS = list[tuple[str, str]]
PUBLISHED_AT = datetime(2026, 12, 20, 8, 0, tzinfo=UTC)


@pytest.mark.django_db
class TestReleaseNoteEntryLanguagesMigration(MigrationTestBase):
    migrate_from: ClassVar[TARGETS] = [('accounts', '0031_add_swedish_ui_language')]
    migrate_to: ClassVar[TARGETS] = [('accounts', '0032_releasenoteentry_languages')]
    entry_pk: ClassVar[int]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        publication_model = apps.get_model('accounts', 'ReleaseNotePublication')
        entry_model = apps.get_model('accounts', 'ReleaseNoteEntry')
        publication = publication_model.objects.create(
            environment='production',
            deployment_id='languages-migration-test',
            deployed_at=PUBLISHED_AT,
            activated_at=PUBLISHED_AT,
            source_commit='a' * 40,
            source_tree='b' * 40,
            app_version='1.365.0',
            content_sha256='c' * 64,
        )
        cls.entry_pk = entry_model.objects.create(
            environment='production',
            entry_id='existing-entry',
            category='improved',
            highlight=False,
            link='',
            text={'de': {'summary': 'Alt', 'details': None}},
            introduced_by=publication,
        ).pk

    def test_existing_entries_default_to_unrestricted_empty_languages_list(self) -> None:
        entry_model = self.new_apps.get_model('accounts', 'ReleaseNoteEntry')
        row = entry_model.objects.get(pk=self.entry_pk)
        assert row.languages == []
