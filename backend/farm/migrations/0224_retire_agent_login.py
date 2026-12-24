"""Retire the browser agent login (#1191).

Drops ``AgentLoginToken`` and then deletes every stored session that the
removed ``/agent-login/<token>/`` view created. Those sessions belong to a
superuser and were only held to one project and member permissions by the
``agent_mode`` / ``agent_project_id`` markers, which nothing checks any more;
deleting them signs the agent out instead of upgrading it to the superuser's
full access. Other sessions are left alone.

Reversing recreates the empty token table. The deleted tokens and sessions are
not restored: the login they belonged to no longer exists. The runtime guard in
``config/legacy_agent_sessions.py`` rejects any such session this migration
cannot see (another session store, or one written during the deploy).
"""

from django.apps.registry import Apps
from django.contrib.sessions.backends.db import SessionStore
from django.db import migrations
from django.db.backends.base.schema import BaseDatabaseSchemaEditor
from django.utils import timezone

LEGACY_AGENT_SESSION_KEYS = ('agent_mode', 'agent_project_id')
BATCH_SIZE = 500


def delete_legacy_agent_sessions(apps: Apps, schema_editor: BaseDatabaseSchemaEditor) -> None:
    """Delete unexpired database sessions that carry an agent-login marker."""
    Session = apps.get_model('sessions', 'Session')
    sessions = Session.objects.using(schema_editor.connection.alias)
    # Decoding uses the same signing salt and serializer as the database store;
    # data that does not decode yields {} and could not be loaded either.
    store = SessionStore()
    legacy_keys = [
        session_key
        for session_key, session_data in (
            sessions.filter(expire_date__gt=timezone.now())
            .values_list('session_key', 'session_data')
            .iterator(chunk_size=2000)
        )
        if any(key in store.decode(session_data) for key in LEGACY_AGENT_SESSION_KEYS)
    ]
    for start in range(0, len(legacy_keys), BATCH_SIZE):
        sessions.filter(session_key__in=legacy_keys[start:start + BATCH_SIZE]).delete()


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0223_crop_growing_methods'),
        ('sessions', '0001_initial'),
    ]

    operations = [
        migrations.DeleteModel(
            name='AgentLoginToken',
        ),
        migrations.RunPython(delete_legacy_agent_sessions, migrations.RunPython.noop),
    ]
