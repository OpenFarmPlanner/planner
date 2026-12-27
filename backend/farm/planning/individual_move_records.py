"""Parent availability and linked-record versions for individual-plant moves."""

from pathlib import PurePosixPath

from farm.models import PlantingPlan
from farm.services.existing_plantings import area_check_day
from farm.services.growing_area_geometry import AvailabilityIndex
from farm.services.operational_dates import recorded_field_start

from .crop_layout_consequences import _digest, _recorded_events
from .individual_graphic import IndividualGraphicConflict


def check_move_parent(plan, kind, entity):
    day = plan.planting_date
    if day is None:
        recorded = recorded_field_start(plan)
        day = area_check_day(recorded, plan.season) if recorded is not None else (
            plan.season and plan.season.start_date
        )
    if day and not AvailabilityIndex(
        entity.project, **{f'{kind}s': [entity.pk]},
    ).available(kind, entity.pk, day):
        raise IndividualGraphicConflict('individual_parent_unavailable')


def linked_records(plan):
    """Lock independent records as well as their plan, including the harvest itself."""
    allocations = list(plan.harvest_allocations.select_for_update().select_related('harvest')
                       .order_by('pk'))
    losses = list(plan.crop_losses.select_for_update().order_by('pk'))
    attachments = list(plan.attachments.select_for_update().order_by('pk'))
    # `of=('self',)`: the template relation is nullable (outer join).
    tasks = list(plan.tasks.select_for_update(of=('self',)).select_related('template')
                 .order_by('pk'))
    rows = (row for group in (allocations, losses, attachments, tasks) for row in group)
    if any(row.project_id != plan.project_id for row in rows) or any(
        row.harvest.project_id != plan.project_id for row in allocations
    ):
        raise IndividualGraphicConflict('individual_placement_changed')
    return allocations, losses, attachments, tasks


def _version(row):
    # Some synchronizers use queryset updates. Include the values as well as the timestamp.
    return [field.value_to_string(row) for field in row._meta.concrete_fields]


def move_records(plan):
    """Version and facts of a plan's linked records, read by pre-#2126 undo receipts."""
    allocations, losses, attachments, tasks = linked_records(plan)
    events = _recorded_events(plan)
    token = _digest([
        [getattr(plan, field) for field in sorted(PlantingPlan.ACTUAL_DATE_FIELDS)],
        plan.harvest_occurrence_actuals,
        [[_version(item), _version(item.harvest)] for item in allocations],
        *[[_version(item) for item in rows] for rows in (losses, attachments, tasks)],
    ])
    protected_tasks = [task for task in tasks if task.deleted_at is None and (
        task.origin != 'automatic' or task.status != 'pending' or task.due_date_overridden
        or task.assigned_to_id is not None
    )]
    return token, [
        *(
            [{'kind': 'note', 'id': plan.pk, 'date': None, 'name': plan.notes[:120]}]
            if plan.notes.strip()
            else []
        ),
        *[
            {
                'kind': 'event',
                'id': f"{item['kind']}-{item['year']}",
                **{
                    'event': item['kind'],
                    'date': item['date'],
                    'year': item['year'],
                },
            }
            for item in events
        ],
        *[
            {
                'kind': 'harvest',
                'id': item.pk,
                'record_id': item.harvest_id,
                'date': item.harvest.date,
                'quantity': item.quantity,
                'unit': item.harvest.unit,
                'area_sqm': item.harvested_area_sqm,
            }
            for item in allocations
        ],
        *[
            {
                'kind': 'loss',
                'id': item.pk,
                'date': item.date,
                'loss_type': item.loss_type,
                'unit': item.extent_unit,
                'quantity': item.extent_value,
                'cause': item.cause,
            }
            for item in losses
        ],
        *[
            {
                'kind': 'attachment',
                'id': item.pk,
                'date': item.created_at.date(),
                'name': item.caption or PurePosixPath(item.image.name).name,
            }
            for item in attachments
        ],
        *[
            {
                'kind': 'task',
                'id': item.pk,
                'date': item.due_date,
                'name': item.title,
                'status': item.status,
                'field': item.field_id,
                'origin': item.origin,
                'season': item.season_id,
            }
            for item in protected_tasks
        ],
    ]
