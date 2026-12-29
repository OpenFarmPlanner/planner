"""Store measurements fine enough for US customary input (docs/units.md).

Schema only: every column gains decimal places and keeps its whole digits, so
no stored value changes. PostgreSQL rewrites the tables. The reverse rounds
back to the metric places, which only loses what was entered finer meanwhile.
"""

from decimal import Decimal

from django.core.validators import MinValueValidator
from django.db import migrations

from farm.models.measurement_fields import MeasurementDecimalField


class Migration(migrations.Migration):

    dependencies = [
        ("farm", "0231_project_unit_system"),
    ]

    operations = [
        migrations.AlterField(
            model_name="bed",
            name="area_sqm",
            field=MeasurementDecimalField(
                blank=True, decimal_places=10, max_digits=19, metric_places=1, null=True
            ),
        ),
        migrations.AlterField(
            model_name="crop",
            name="estimated_canopy_diameter_m",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=6,
                help_text="Optional suggested canopy diameter for individual plantings, in metres.",
                max_digits=11,
                metric_places=2,
                null=True,
                validators=[MinValueValidator(Decimal("0.01"))],
            ),
        ),
        migrations.AlterField(
            model_name="croploss",
            name="extent_value",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=10,
                help_text=(
                    "Percentage, number of plants, or square metres, as selected for this "
                    "incident."
                ),
                max_digits=19,
                metric_places=3,
                null=True,
            ),
        ),
        migrations.AlterField(
            model_name="field",
            name="area_sqm",
            field=MeasurementDecimalField(
                blank=True, decimal_places=10, max_digits=19, metric_places=1, null=True
            ),
        ),
        migrations.AlterField(
            model_name="growingareageometryversion",
            name="confirmed_area_sqm",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=10,
                help_text="Recorded area in square metres; null when unknown.",
                max_digits=22,
                metric_places=2,
                null=True,
            ),
        ),
        migrations.AlterField(
            model_name="harvestallocation",
            name="harvested_area_sqm",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=10,
                help_text="Square metres harvested for this allocation, when recorded.",
                max_digits=17,
                metric_places=3,
                null=True,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
        migrations.AlterField(
            model_name="harvestallocation",
            name="quantity",
            field=MeasurementDecimalField(
                decimal_places=12,
                max_digits=21,
                metric_places=3,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
        migrations.AlterField(
            model_name="harvestrecord",
            name="quantity",
            field=MeasurementDecimalField(
                decimal_places=12,
                max_digits=21,
                metric_places=3,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
        migrations.AlterField(
            model_name="plantingplan",
            name="area_usage_sqm",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=10,
                help_text="Area in square meters used by this planting plan",
                max_digits=18,
                metric_places=2,
                null=True,
            ),
        ),
        migrations.AlterField(
            model_name="plantingplan",
            name="estimated_canopy_diameter_m",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=6,
                help_text=(
                    "Optional estimated canopy diameter in metres for each plant in this "
                    "plan."
                ),
                max_digits=11,
                metric_places=2,
                null=True,
                validators=[MinValueValidator(Decimal("0.01"))],
            ),
        ),
        migrations.AlterField(
            model_name="plantingplan",
            name="in_row_spacing_m",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=6,
                help_text=(
                    "Distance between plants within a row in metres for this plan; null uses "
                    "the crop value."
                ),
                max_digits=9,
                metric_places=3,
                null=True,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
        migrations.AlterField(
            model_name="plantingplan",
            name="row_length_m",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=6,
                help_text="Planned length of each row in metres.",
                max_digits=11,
                metric_places=3,
                null=True,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
        migrations.AlterField(
            model_name="plantingplan",
            name="row_spacing_m",
            field=MeasurementDecimalField(
                blank=True,
                decimal_places=6,
                help_text=(
                    "Distance between the rows in metres for this plan; null uses the crop "
                    "value."
                ),
                max_digits=9,
                metric_places=3,
                null=True,
                validators=[MinValueValidator(Decimal("0.001"))],
            ),
        ),
    ]
