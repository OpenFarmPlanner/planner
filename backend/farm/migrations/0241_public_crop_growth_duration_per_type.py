from django.db import migrations, models

PRE_CULTIVATION_HELP = 'Growth duration in days from planting (transplanting) to the first harvest.'
DIRECT_SOWING_HELP = 'Growth duration in days from direct sowing to the first harvest.'


class Migration(migrations.Migration):
    """Library entries get both growth durations too (#3500); 0242 moves the stored values."""

    dependencies = [
        ('farm', '0240_move_outdated_harvest_tasks'),
    ]

    operations = [
        migrations.RenameField(
            model_name='publiccrop',
            old_name='growth_duration_days',
            new_name='growth_duration_pre_cultivation_days',
        ),
        migrations.AlterField(
            model_name='publiccrop',
            name='growth_duration_pre_cultivation_days',
            field=models.IntegerField(blank=True, help_text=PRE_CULTIVATION_HELP, null=True),
        ),
        migrations.AddField(
            model_name='publiccrop',
            name='growth_duration_direct_sowing_days',
            field=models.IntegerField(blank=True, help_text=DIRECT_SOWING_HELP, null=True),
        ),
    ]
