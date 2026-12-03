"""Internal revisions of dated growing-area geometry for full project restore (#1981).

Every write to a ``GrowingAreaGeometryVersion`` records an internal revision of
that version row, so a project version reconstructs the complete timeline that
applied at the time. The revisions carry no batch: checked Undo keeps working
through the geometry service, and the history list never shows them. The
operation that wrote the geometry records its visible revision afterwards, so
selecting that version includes the geometry and selecting an earlier one
excludes it.
"""

import json
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder

GEOMETRY_ENTITY_TYPE = 'growing_area_geometry_version'
INTERNAL_KEY = '_project_version_internal'

_suppressed: ContextVar[bool] = ContextVar('geometry_revisions_suppressed', default=False)


@contextmanager
def geometry_revisions_suppressed() -> Iterator[None]:
    """A full restore records its result as one checkpoint instead."""
    token = _suppressed.set(True)
    try:
        yield
    finally:
        _suppressed.reset(token)


def _snapshot(row: dict[str, Any]) -> dict[str, Any]:
    return {**json.loads(json.dumps(row, cls=DjangoJSONEncoder)), INTERNAL_KEY: True}


def record_geometry_rows(rows: Iterable[dict[str, Any]], action: str) -> None:
    """Record one internal revision per version row given as ``values()``."""
    from farm.models import EntityRevision

    if _suppressed.get():
        return
    revisions = [
        EntityRevision(
            project_id=row['project_id'], entity_type=GEOMETRY_ENTITY_TYPE,
            object_id=row['id'], action=action, snapshot=_snapshot(row),
            changed_fields=[EntityRevision.ACTION_CREATED]
            if action == EntityRevision.ACTION_CREATED else [],
        )
        for row in rows
    ]
    if revisions:
        EntityRevision.objects.bulk_create(revisions)


def record_geometry_ids(model: type, ids: Iterable[int], action: str) -> None:
    """Record the stored rows of these version IDs after a write."""
    if _suppressed.get():
        return
    ids = list(ids)
    if ids:
        record_geometry_rows(model._base_manager.filter(pk__in=ids).order_by('pk').values(), action)
