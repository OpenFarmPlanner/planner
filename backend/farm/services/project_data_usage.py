"""Rows and history size per project for the superuser usage dashboard (#2379)."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

from django.apps import apps
from django.db import connection, models
from django.db.models import BigIntegerField, Count, Func, Sum

from farm.models import Crop, EntityRevision, Project, ProjectRevision
from farm.services.data_ceilings import crop_limit

# History is reported in its own columns, from the revision tables.
_HISTORY_MODELS = (EntityRevision, ProjectRevision)
LARGEST_PROJECTS = 10


@dataclass(frozen=True)
class ProjectDataUsage:
    project_id: int
    rows: int
    crops: int
    history_entries: int
    history_bytes: int | None


@dataclass(frozen=True)
class DataUsage:
    crop_limit: int
    projects: list[ProjectDataUsage]


def _project_scoped_models() -> list[type[models.Model]]:
    return [
        model for model in apps.get_app_config('farm').get_models()
        if model not in _HISTORY_MODELS and any(
            field.name == 'project' and field.many_to_one and field.related_model is Project
            for field in model._meta.get_fields()
        )
    ]


def _rows_per_project() -> Counter[int]:
    """One grouped count per project-scoped table, independent of the number of projects."""
    rows: Counter[int] = Counter()
    for model in _project_scoped_models():
        counts = model._base_manager.order_by().values_list('project_id').annotate(n=Count('pk'))
        for project_id, count in counts:
            if project_id is not None:
                rows[project_id] += count
    return rows


def _history(project_ids: list[int]) -> dict[int, tuple[int, int | None]]:
    revisions = EntityRevision.objects.order_by().filter(project_id__in=project_ids)
    annotations: dict[str, models.Aggregate] = {'entries': Count('pk')}
    if connection.vendor == 'postgresql':
        annotations['stored'] = Sum(
            Func('snapshot', function='pg_column_size', output_field=BigIntegerField()),
        )
    return {
        row['project_id']: (row['entries'], row.get('stored'))
        for row in revisions.values('project_id').annotate(**annotations)
    }


def build_data_usage() -> DataUsage:
    """The projects with the most rows, with their crops and history size."""
    largest = _rows_per_project().most_common(LARGEST_PROJECTS)
    project_ids = [project_id for project_id, _ in largest]
    crops = dict(
        Crop.objects.order_by().filter(project_id__in=project_ids)
        .values_list('project_id').annotate(n=Count('pk')),
    )
    history = _history(project_ids)
    return DataUsage(
        crop_limit=crop_limit(),
        projects=[
            ProjectDataUsage(
                project_id=project_id,
                rows=rows,
                crops=crops.get(project_id, 0),
                history_entries=history.get(project_id, (0, None))[0],
                history_bytes=history.get(project_id, (0, None))[1],
            )
            for project_id, rows in largest
        ],
    )
