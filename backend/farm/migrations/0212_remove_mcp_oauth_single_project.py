from django.db import migrations


class Migration(migrations.Migration):
    """Drop the single project and scope of grants and access tokens (#2752).

    0211 copied them into ``McpOAuthGrantProject``; an access token now reads its
    project and scope from its grant on every tool call.
    """

    dependencies = [
        ('farm', '0211_backfill_mcp_oauth_grant_projects'),
    ]

    operations = [
        migrations.RemoveIndex(
            model_name='mcpoauthgrant',
            name='farm_mcpoau_user_id_b701f5_idx',
        ),
        migrations.RemoveField(
            model_name='mcpoauthaccesstoken',
            name='project',
        ),
        migrations.RemoveField(
            model_name='mcpoauthaccesstoken',
            name='scope',
        ),
        migrations.RemoveField(
            model_name='mcpoauthgrant',
            name='project',
        ),
        migrations.RemoveField(
            model_name='mcpoauthgrant',
            name='scope',
        ),
    ]
