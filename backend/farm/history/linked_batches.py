"""Checked batches committed together in Graphic and reversed as one step (#2152).

A group action on a mixed or cross-parent selection reuses the existing checked
operations. Each keeps its own batch, history entry and inverse; the last batch
of the group lists every member in commit order. Undoing that batch reverses the
members in the opposite order inside one transaction, so either all of them are
restored or none is.
"""

from collections.abc import Sequence

from farm.models import BatchOperation

LINKED_BATCHES = '_linked_batches'


def link_batches(batches: Sequence[BatchOperation]) -> BatchOperation:
    """Return the receipt of the group: its last batch, listing all members."""
    receipt = batches[-1]
    if len(batches) > 1:
        receipt.context = {**receipt.context, LINKED_BATCHES: [batch.pk for batch in batches]}
        receipt.save(update_fields=['context'])
    return receipt


def linked_members(batch: BatchOperation) -> list[BatchOperation] | None:
    """The members of a group receipt in commit order, or None for a single batch."""
    ids = batch.context.get(LINKED_BATCHES)
    if not ids or batch.pk not in ids:
        return None
    rows = BatchOperation.objects.filter(project_id=batch.project_id).in_bulk(ids)
    if rows.keys() != set(ids):
        return None
    return [rows[pk] for pk in ids]
