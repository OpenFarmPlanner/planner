import django.db.models.deletion
from django.db import migrations, models

SCOPE_CHOICES = [
    ('read', 'Read only'),
    ('write', 'Read and write'),
    ('delete', 'Read, write, and delete'),
]


class Migration(migrations.Migration):
    """Several projects per MCP connection, each with its own scope (#2752).

    The single project and scope of a grant and an access token become nullable
    here; 0212 copies them into ``McpOAuthGrantProject`` and 0213 removes them.
    """

    dependencies = [
        ('farm', '0210_public_crop_change_proposal_closed_status'),
    ]

    operations = [
        migrations.CreateModel(
            name='McpOAuthGrantProject',
            fields=[
                (
                    'id',
                    models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name='ID',
                    ),
                ),
                (
                    'scope',
                    models.CharField(choices=SCOPE_CHOICES, default='read', max_length=20),
                ),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                (
                    'grant',
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name='grant_projects',
                        to='farm.mcpoauthgrant',
                    ),
                ),
                (
                    'project',
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name='mcp_oauth_grant_projects',
                        to='farm.project',
                    ),
                ),
            ],
            options={
                'ordering': ['project__name', 'project_id'],
                'constraints': [
                    models.UniqueConstraint(
                        fields=('grant', 'project'), name='unique_mcp_oauth_grant_project',
                    ),
                ],
            },
        ),
        migrations.AddField(
            model_name='mcpoauthgrant',
            name='auto_add_new_projects',
            field=models.BooleanField(
                default=False,
                help_text=(
                    'Add projects the user creates later to this connection with read access. '
                    'Projects joined by invitation are never added.'
                ),
            ),
        ),
        migrations.AlterField(
            model_name='mcpoauthgrant',
            name='project',
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                related_name='mcp_oauth_grants',
                to='farm.project',
            ),
        ),
        migrations.AlterField(
            model_name='mcpoauthaccesstoken',
            name='project',
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                related_name='mcp_oauth_access_tokens',
                to='farm.project',
            ),
        ),
    ]
