from datetime import timedelta
from typing import ClassVar

import pytest
from django.apps.registry import Apps
from django.contrib.sessions.backends.db import SessionStore
from django.contrib.sessions.models import Session
from django.db import connection
from django.utils import timezone

from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0223_crop_growing_methods')]
TO: list[tuple[str, str]] = [('farm', '0224_retire_agent_login')]
TOKEN_TABLE = 'farm_agentlogintoken'


def _table_names() -> set[str]:
    with connection.cursor() as cursor:
        return set(connection.introspection.table_names(cursor))


@pytest.mark.django_db
class TestRetireAgentLoginMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        user_model = apps.get_model('auth', 'User')
        Project = apps.get_model('farm', 'Project')
        Token = apps.get_model('farm', 'AgentLoginToken')
        # farm.0223 does not depend on the sessions app, so its state lacks it:
        # the seed writes through the current Session model.
        superuser = user_model.objects.create(
            username='agent-login-admin', is_superuser=True, is_staff=True,
        )
        project = Project.objects.create(name='Agent login', slug='agent-login')
        Token.objects.create(created_by=superuser, project=project, token_hash='a' * 64)

        store = SessionStore()
        later = timezone.now() + timedelta(days=7)
        auth = {'_auth_user_id': str(superuser.pk)}
        sessions = {
            'agent': ({**auth, 'agent_mode': True, 'agent_project_id': project.pk}, later),
            'agent_project_only': ({**auth, 'agent_project_id': project.pk}, later),
            'ordinary': (auth, later),
            'anonymous': ({'django_language': 'de'}, later),
        }
        for key, (data, expire_date) in sessions.items():
            Session.objects.create(
                session_key=f'{key}-session', session_data=store.encode(data),
                expire_date=expire_date,
            )
        Session.objects.create(
            session_key='corrupt-session', session_data='not-signed', expire_date=later,
        )

    def test_drops_the_token_table(self) -> None:
        assert TOKEN_TABLE not in _table_names()
        with pytest.raises(LookupError):
            self.new_apps.get_model('farm', 'AgentLoginToken')

    def test_deletes_agent_login_sessions_only(self) -> None:
        Session = self.new_apps.get_model('sessions', 'Session')
        remaining = set(Session.objects.values_list('session_key', flat=True))

        assert remaining == {'ordinary-session', 'anonymous-session', 'corrupt-session'}


@pytest.mark.django_db(transaction=True)
class TestRetireAgentLoginMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    def test_reverse_recreates_an_empty_token_table(self) -> None:
        apps = self.migrate_to_state(FROM)

        assert TOKEN_TABLE in _table_names()
        assert not apps.get_model('farm', 'AgentLoginToken').objects.exists()
