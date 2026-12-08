from datetime import UTC, datetime
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

PROMOTED_AT = datetime(2026, 11, 20, 8, 0, tzinfo=UTC)
# The seed also uses the current auth and contenttypes models, not the ones accounts 0001 needed.
CURRENT_AUTH = [
    ('auth', '0012_alter_user_first_name_max_length'),
    ('contenttypes', '0002_remove_content_type_name'),
]
Targets = list[tuple[str, str]]


@pytest.mark.django_db
class TestNoAutomaticLibraryTrustMigration(MigrationTestBase):
    migrate_from: ClassVar[Targets] = [('accounts', '0021_whats_new_release_notes'), *CURRENT_AUTH]
    migrate_to: ClassVar[Targets] = [('accounts', '0022_no_automatic_library_trust'), *CURRENT_AUTH]
    profiles: ClassVar[dict[str, int]]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        user_model = apps.get_model('auth', 'User')
        group_model = apps.get_model('auth', 'Group')
        permission_model = apps.get_model('auth', 'Permission')
        content_type_model = apps.get_model('contenttypes', 'ContentType')
        profile_model = apps.get_model('accounts', 'AccountTrustProfile')
        content_type, _ = content_type_model.objects.get_or_create(
            app_label='crops', model='cropspecies',
        )
        moderation, _ = permission_model.objects.get_or_create(
            content_type=content_type, codename='moderate_crop_species',
            defaults={'name': 'Can moderate crop species'},
        )
        moderators = group_model.objects.create(name='Synthetic library moderators')
        moderators.permissions.add(moderation)

        def profile(
            name: str, level: str, established_at: datetime | None = PROMOTED_AT, **flags: bool,
        ) -> int:
            user = user_model.objects.create(username=f'trust-migration-{name}', **flags)
            return profile_model.objects.create(
                user=user, trust_level=level, established_at=established_at,
            ).pk

        cls.profiles = {
            'promoted': profile('promoted', 'established'),
            'promoted_without_date': profile('promoted-without-date', 'established', None),
            'new': profile('new', 'new', None),
            'staff': profile('staff', 'established', is_staff=True),
            'superuser': profile('superuser', 'established', is_superuser=True),
            'permission': profile('permission', 'established'),
            'group': profile('group', 'established'),
        }
        user_model.objects.get(username='trust-migration-permission').user_permissions.add(moderation)
        user_model.objects.get(username='trust-migration-group').groups.add(moderators)

    def _profile(self, name: str):
        profile_model = self.new_apps.get_model('accounts', 'AccountTrustProfile')
        return profile_model.objects.get(pk=self.profiles[name])

    def test_revokes_an_automatic_promotion_and_keeps_the_write_cap_exemption(self) -> None:
        promoted = self._profile('promoted')
        assert promoted.trust_level == 'new'
        assert promoted.automatic_trust_revoked_at is not None
        assert promoted.write_limit_lifted_at == PROMOTED_AT
        assert promoted.established_at == PROMOTED_AT

        undated = self._profile('promoted_without_date')
        assert undated.trust_level == 'new'
        assert undated.write_limit_lifted_at == undated.automatic_trust_revoked_at

    def test_keeps_admins_and_moderators_established(self) -> None:
        for name in ('staff', 'superuser', 'permission', 'group'):
            profile = self._profile(name)
            assert profile.trust_level == 'established', name
            assert profile.automatic_trust_revoked_at is None, name

    def test_leaves_accounts_that_were_never_established_alone(self) -> None:
        profile = self._profile('new')
        assert profile.trust_level == 'new'
        assert profile.automatic_trust_revoked_at is None
        assert profile.write_limit_lifted_at is None
