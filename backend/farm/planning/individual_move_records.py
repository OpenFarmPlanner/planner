"""Checked attribution of plan-level records when individual stems change parent."""

from pathlib import PurePosixPath

from django.core import signing

from farm.models import PlantingPlan
from farm.services.growing_area_geometry import AvailabilityIndex

from .crop_layout_consequences import _digest, _recorded_events
from .individual_graphic import IndividualGraphicConflict


def check_move_parent(plan, kind, entity):
    day = plan.planting_date or (plan.season and plan.season.start_date)
    if day and not AvailabilityIndex(
        entity.project, **{f'{kind}s': [entity.pk]},
    ).available(kind, entity.pk, day):
        raise IndividualGraphicConflict('individual_parent_unavailable')


def _linked_records(plan):
    """Lock independent records as well as their plan, including the harvest itself."""
    allocations = list(plan.harvest_allocations.select_for_update().select_related('harvest')
                       .order_by('pk'))
    losses = list(plan.crop_losses.select_for_update().order_by('pk'))
    attachments = list(plan.attachments.select_for_update().order_by('pk'))
    tasks = list(plan.tasks.select_for_update().order_by('pk'))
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
    allocations, losses, attachments, tasks = _linked_records(plan)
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


def _split_action(row, *, remaining, source_field, target_fields, retained_source):
    kind = row['kind']
    if not retained_source or kind == 'event':
        return 'planWide'
    if kind == 'loss' and (
        row['loss_type'] == 'total' or row['unit'] != 'plants' or row['quantity'] > remaining
    ):
        return 'lossScope'
    if kind == 'task':
        if row['origin'] == 'automatic':
            return 'planWide'
        if (row['status'] == 'pending' and row['field'] is not None
                and row['field'] == source_field and source_field not in target_fields):
            return 'follows'
    return 'original'


def _whole_plan_action(row, target_fields):
    kind = row['kind']
    if kind in ('attachment', 'note'):
        return 'follows'
    if kind == 'task':
        if row['field'] is not None and row['field'] not in target_fields:
            return 'taskField'
        if row['status'] == 'pending':
            return 'follows'
    return 'correction'


def assess_reassignment(plan, targets, *, split, remaining, retained_source, unchanged_population,
                        proposal, resolution):
    """Accept only a confirmation for these exact facts, plants, counts and destinations."""
    version, records = move_records(plan)
    parent_field = plan.growing_area_parcel
    source_field = parent_field.pk if parent_field else None
    target_fields = {
        area.entity.pk if area.parent['kind'] == 'field' else getattr(area.entity, 'field_id', None)
        for area in targets
    }
    for row in records:
        if not unchanged_population:
            row['action'] = 'separateEdits'
        elif split:
            row['action'] = _split_action(
                row,
                remaining=remaining,
                source_field=source_field,
                target_fields=target_fields,
                retained_source=retained_source,
            )
        else:
            row['action'] = _whole_plan_action(row, target_fields)
        row['key'] = f"{row['kind']}:{row['id']}"
    decisions = [row['key'] for row in records if row['action'] in ('original', 'correction')]
    blocked = any(row['action'] not in ('original', 'correction', 'follows') for row in records)
    source_name = plan.placement_parent.name
    destinations = [area.entity.name for area in targets]
    crop_name = str(plan.crop) if plan.crop else ''
    token = signing.Signer(salt='farm.individual-move.v1').sign(_digest([
        plan.pk, plan.updated_at.isoformat(), version, proposal, remaining, decisions,
        source_name, destinations, crop_name,
    ]))
    if not blocked:
        if not decisions and resolution is None:
            return version
        if resolution == {'token': token, 'records': decisions}:
            return version
    error = IndividualGraphicConflict('individual_split_protected')
    error.detail['assessment'] = {
        'plan': plan.pk,
        'crop': crop_name,
        'source': source_name,
        'destinations': destinations,
        'total': plan.individual_total,
        'moved': plan.individual_total - remaining,
        'records': records,
        'token': None if blocked else token,
    }
    raise error
