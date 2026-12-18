from django.db import migrations

BATCH_SIZE = 500


def copy_single_project_into_grant_projects(apps, schema_editor) -> None:
    """Give every existing connection its project and scope as its only grant project."""
    Grant = apps.get_model('farm', 'McpOAuthGrant')
    GrantProject = apps.get_model('farm', 'McpOAuthGrantProject')
    batch = []
    grants = Grant.objects.filter(project__isnull=False).only('pk', 'project_id', 'scope')
    for grant in grants.iterator(chunk_size=BATCH_SIZE):
        batch.append(
            GrantProject(grant_id=grant.pk, project_id=grant.project_id, scope=grant.scope),
        )
        if len(batch) >= BATCH_SIZE:
            GrantProject.objects.bulk_create(batch, ignore_conflicts=True)
            batch = []
    if batch:
        GrantProject.objects.bulk_create(batch, ignore_conflicts=True)


def restore_single_project(apps, schema_editor) -> None:
    """Reverse: keep the first project of each connection, delete those without one.

    Before #2752 deleting a project deleted its connections, so a connection that
    reaches no project any more had no equivalent.
    """
    Grant = apps.get_model('farm', 'McpOAuthGrant')
    GrantProject = apps.get_model('farm', 'McpOAuthGrantProject')
    AccessToken = apps.get_model('farm', 'McpOAuthAccessToken')
    first_by_grant: dict[int, tuple[int, str]] = {}
    for row in GrantProject.objects.order_by('grant_id', 'pk').values_list(
        'grant_id', 'project_id', 'scope',
    ).iterator(chunk_size=BATCH_SIZE):
        first_by_grant.setdefault(row[0], (row[1], row[2]))
    Grant.objects.exclude(pk__in=first_by_grant).delete()
    for grant_id, (project_id, scope) in first_by_grant.items():
        Grant.objects.filter(pk=grant_id).update(project_id=project_id, scope=scope)
        AccessToken.objects.filter(grant_id=grant_id).update(project_id=project_id, scope=scope)


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0209_mcp_oauth_grant_projects'),
    ]

    operations = [
        migrations.RunPython(copy_single_project_into_grant_projects, restore_single_project),
    ]
