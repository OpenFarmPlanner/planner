from django.db import migrations, models

PRE_CULTIVATION_HELP = 'Growth duration in days from planting (transplanting) to the first harvest.'
DIRECT_SOWING_HELP = 'Growth duration in days from direct sowing to the first harvest.'


class Migration(migrations.Migration):
    """One growth duration per cultivation type (#3500); 0239 moves direct-sowing values."""

    dependencies = [
        ('farm', '0237_planting_plan_row_area_is_explicit'),
    ]

    operations = [
        migrations.RenameField(
            model_name='crop',
            old_name='growth_duration_days',
            new_name='growth_duration_pre_cultivation_days',
        ),
        migrations.AlterField(
            model_name='crop',
            name='growth_duration_pre_cultivation_days',
            field=models.IntegerField(blank=True, help_text=PRE_CULTIVATION_HELP, null=True),
        ),
        migrations.AddField(
            model_name='crop',
            name='growth_duration_direct_sowing_days',
            field=models.IntegerField(blank=True, help_text=DIRECT_SOWING_HELP, null=True),
        ),
    ]
