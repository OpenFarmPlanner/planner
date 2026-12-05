"""Checked batches committed together in Graphic and reversed as one step (#2152).

A group action on a mixed or cross-parent selection reuses the existing checked
operations. Each keeps its own batch, history entry and inverse, and records the
same members in commit order. Undoing any member reverses the entire group in
one transaction.
"""

from collections.abc import Sequence

from farm.models import BatchOperation

LINKED_BATCHES = '_linked_batches'


class LinkedBatchUnavailable(Exception):
    """The group is missing history required to restore it as a whole."""


def link_batches(batches: Sequence[BatchOperation]) -> BatchOperation:
    """Record the group on every member and return its last batch as the receipt."""
    receipt = batches[-1]
    if len(batches) > 1:
        ids = [batch.pk for batch in batches]
        for batch in batches:
            batch.context = {**batch.context, LINKED_BATCHES: ids}
        BatchOperation.objects.bulk_update(batches, ['context'])
    return receipt


def linked_members(batch: BatchOperation) -> list[BatchOperation] | None:
    """The members of a group receipt in commit order, or None for a single batch."""
    if LINKED_BATCHES not in batch.context:
        return None
    ids = batch.context[LINKED_BATCHES]
    if (not isinstance(ids, list) or len(ids) < 2 or batch.pk not in ids
            or any(type(pk) is not int for pk in ids) or len(set(ids)) != len(ids)):
        raise LinkedBatchUnavailable()
    rows = BatchOperation.objects.filter(project_id=batch.project_id).in_bulk(ids)
    if rows.keys() != set(ids) or any(
        row.context.get(LINKED_BATCHES) != ids for row in rows.values()
    ):
        raise LinkedBatchUnavailable()
    return [rows[pk] for pk in ids]
