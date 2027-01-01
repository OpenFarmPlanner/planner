"""Give open automatic harvest tasks the harvest start of their plan (#3455).

A changed growth duration of the crop used to move the plan, but not its task.
"""

from typing import Any

from django.db import migrations
from django.db.models import F, OuterRef, Subquery


def move_outdated_harvest_tasks(apps: Any, schema_editor: Any) -> None:
    """Only one-time plans; completed tasks and dates set by hand stay as they are."""
    Task = apps.get_model('farm', 'Task')
    PlantingPlan = apps.get_model('farm', 'PlantingPlan')
    harvest_start = Subquery(
        PlantingPlan.objects.filter(pk=OuterRef('planting_plan_id')).values('harvest_date')[:1],
    )
    Task.objects.filter(
        origin='automatic', source_key__endswith=':event:harvest_start', occurrence_index=0,
        status__in=('pending', 'in_progress'), deleted_at__isnull=True,
        due_date_overridden=False, suppressed_by_harvest_configuration=False,
        planting_plan__harvest_date__isnull=False,
    ).exclude(
        planting_plan__planning_type='perennial',
    ).exclude(
        due_date=F('planting_plan__harvest_date'),
    ).update(due_date=harvest_start, calculated_due_date=harvest_start)


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0239_assign_crop_growth_durations'),
    ]

    operations = [
        migrations.RunPython(move_outdated_harvest_tasks, migrations.RunPython.noop),
    ]
