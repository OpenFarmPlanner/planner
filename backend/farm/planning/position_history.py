"""Identity of a checked planting-plan position, including after an inverse."""

from hashlib import sha256
from json import dumps

from django.db.models import F, Window
from django.db.models.functions import RowNumber

from farm.history import _serialize_instance
from farm.models import EntityRevision


def position_fingerprint(snapshot):
    return sha256(dumps(snapshot, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def current_position_revision(plan, *, snapshot=None):
    """Follow an inverse only when its receipt still describes the current plan."""
    current = snapshot if snapshot is not None else _serialize_instance(plan)
    last = EntityRevision.objects.filter(
        project_id=plan.project_id, entity_type='planting_plan', object_id=plan.pk,
    ).select_related('batch_operation').order_by('-pk').first()
    return _position_revision(plan.pk, current, last)


def current_position_revisions(project_id, snapshots):
    """Read the latest position receipt of every member of a checked move."""
    revisions = EntityRevision.objects.filter(
        project_id=project_id, entity_type='planting_plan', object_id__in=snapshots,
    ).annotate(position_order=Window(
        expression=RowNumber(), partition_by=[F('object_id')], order_by=F('pk').desc(),
    )).filter(position_order=1).select_related('batch_operation').order_by()
    latest = {revision.object_id: revision for revision in revisions}
    return {
        str(plan_id): _position_revision(plan_id, snapshot, latest.get(plan_id))
        for plan_id, snapshot in snapshots.items()
    }


def _position_revision(plan_id, current, last):
    if last and last.batch_operation:
        context = last.batch_operation.context
        after = context.get('_layout_move', {}).get('after', {}).get(str(plan_id))
        if not after and context.get('plan') == plan_id:
            after = context.get('_position_after')
        if after:
            saved = {key: value for key, value in last.snapshot.items() if not key.startswith('_')}
            if saved == current:
                return after
    return position_fingerprint(current)
