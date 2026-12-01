"""Identity of a checked planting-plan position, including after an inverse."""

from hashlib import sha256
from json import dumps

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
    if last and last.batch_operation:
        context = last.batch_operation.context
        after = context.get('_position_after')
        if after and context.get('plan') == plan.pk:
            saved = {key: value for key, value in last.snapshot.items() if not key.startswith('_')}
            if saved == current:
                return after
    return position_fingerprint(current)
