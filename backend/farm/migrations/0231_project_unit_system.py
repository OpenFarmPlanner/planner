from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("farm", "0230_contribution_internal_notes"),
    ]

    operations = [
        migrations.AddField(
            model_name="project",
            name="unit_system",
            field=models.CharField(
                choices=[("metric", "Metric"), ("us_customary", "US customary")],
                default="metric",
                help_text=(
                    "Units in which measurements are shown and entered; stored values and the API "
                    "always use SI units."
                ),
                max_length=20,
            ),
        ),
    ]
