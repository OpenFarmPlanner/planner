"""Detect the untouched, automatically created location an import may replace (#2639).

Every new project gets one location named after it (``initial_location_name``). When a
growing-area file brings its own locations, that location would stay behind empty. It is
offered for replacement only when nothing indicates that the grower ever used it. Whenever
the evidence is incomplete the answer is "not replaceable".
"""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from django.db.models.deletion import Collector, ProtectedError, RestrictedError

from farm.models import EntityRevision, Location
from farm.services.geometry_changes import area_removal_preserves_records
from farm.services.growing_area_geometry import removable_with_area

if TYPE_CHECKING:
    from .limits import ResolvedArea
    from .resolution import TargetIndex

# Saving the row again after creation moves ``updated_at`` away from ``created_at``;
# this absorbs only the gap between the two timestamps of the creating save.
_CREATION_SAVE_TOLERANCE = timedelta(seconds=5)
_NOT_CONTENT_FIELDS = frozenset({'id', 'name', 'project', 'created_at', 'updated_at'})


def _has_creation_content(location: Location) -> bool:
    """Whether any stored value differs from what a new location starts with (name excluded)."""
    return any(
        getattr(location, field.attname) != field.get_default()
        for field in Location._meta.concrete_fields
        if field.name not in _NOT_CONTENT_FIELDS
    )


def _edited_since_creation(location: Location) -> bool:
    """Whether history or timestamps show an edit; only creation revisions are harmless."""
    if location.updated_at - location.created_at > _CREATION_SAVE_TOLERANCE:
        return True
    return EntityRevision.objects.filter(
        project_id=location.project_id, entity_type='location', object_id=location.pk,
    ).exclude(action=EntityRevision.ACTION_CREATED).exists()


def _removal_takes_only_the_location(location: Location) -> bool:
    """Whether deleting the location cascades to nothing but its own setup records."""
    collector = Collector(using='default')
    try:
        collector.collect([location])
    except (ProtectedError, RestrictedError):
        return False
    if collector.field_updates:
        return False
    dependents = [*collector.data.items(), *((qs.model, qs) for qs in collector.fast_deletes)]
    for model, objects in dependents:
        rows = list(objects)
        if model is not Location and rows and not removable_with_area(
            model, rows, location.project_id,
        ):
            return False
    return True


def _referenced_by_file(location: Location, items: list[ResolvedArea]) -> bool:
    """Whether a file entry matches, fills or names the location, so it is not replaced."""
    for item in items:
        area_type = item.parsed.area_type
        if area_type == 'location' and item.matched_target_id == location.pk:
            return True
        if area_type == 'field' and item.parent_target_id == location.pk:
            return True
        if location.name in (item.resolved_location_name, item.parsed.location_name):
            return True
    return False


def find_replaceable_default_location(
    target: TargetIndex, items: list[ResolvedArea],
) -> Location | None:
    """Return the untouched default location an applicable import would leave empty."""
    if len(target.locations_by_id) != 1 or target.fields_by_id or target.beds_by_id:
        return None
    if target.field_layouts or target.bed_layouts:
        return None
    if not any(item.status == 'create' and item.parsed.area_type == 'location' for item in items):
        return None
    if any(item.status in ('conflict', 'error') for item in items):
        return None
    (location,) = target.locations_by_id.values()
    if _referenced_by_file(location, items) or _has_creation_content(location):
        return None
    if _edited_since_creation(location):
        return None
    in_use = area_removal_preserves_records(
        target.project, 'location', location.pk, season=target.season,
    )
    if in_use:
        return None
    return location if _removal_takes_only_the_location(location) else None
