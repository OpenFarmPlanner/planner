"""Give each stored growth duration to the cultivation type it was meant for (#3500)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from django.db import migrations
from django.db.models import F, Q
from django.db.models.functions import Coalesce

BATCH_SIZE = 500
PRE = 'growth_duration_pre_cultivation_days'
DIRECT = 'growth_duration_direct_sowing_days'


def _belongs_to_direct_sowing(types: Any, default_type: str) -> bool:
    offered = [item for item in types or [] if item in {'direct_sowing', 'pre_cultivation'}]
    if len(offered) == 1:
        return offered[0] == 'direct_sowing'
    return default_type == 'direct_sowing'


def _direct_sowing_crop_batches(Crop: Any, rows: Any) -> Iterator[list[int]]:
    """The ids among ``rows`` whose single duration counts from direct sowing.

    The only cultivation type decides, else the default one; a variety without
    types uses its active general crop's.
    """
    general_rows = list(
        Crop.objects.filter(Q(variety_normalized__isnull=True) | Q(variety_normalized=''))
        .filter(deleted_at__isnull=True).order_by('-pk')
        .values_list('pk', 'project_id', 'crop_species_id', 'cultivation_types', 'cultivation_type')
    )
    by_id = {pk: (types, default) for pk, _, _, types, default in general_rows}
    by_species = {
        (project_id, species_id): (types, default)
        for _, project_id, species_id, types, default in general_rows if species_id
    }
    batch: list[int] = []
    for pk, project_id, species_id, general_id, variety, types, default in rows.values_list(
        'pk', 'project_id', 'crop_species_id', 'general_crop_id', 'variety_normalized',
        'cultivation_types', 'cultivation_type',
    ).iterator(chunk_size=BATCH_SIZE):
        if variety and not (types or default):
            types, default = (
                by_id.get(general_id) or by_species.get((project_id, species_id)) or (None, '')
            )
        if _belongs_to_direct_sowing(types, default):
            batch.append(pk)
        if len(batch) >= BATCH_SIZE:
            yield batch
            batch = []
    if batch:
        yield batch


def assign_growth_durations(apps: Any, schema_editor: Any) -> None:
    Crop = apps.get_model('farm', 'Crop')
    rows = Crop.objects.filter(**{f'{PRE}__isnull': False})
    for batch in list(_direct_sowing_crop_batches(Crop, rows)):
        Crop.objects.filter(pk__in=batch).update(**{DIRECT: F(PRE), PRE: None})


def merge_growth_durations(apps: Any, schema_editor: Any) -> None:
    """Keep the default type's duration, or the other one where that is empty."""
    Crop = apps.get_model('farm', 'Crop')
    rows = Crop.objects.filter(**{f'{DIRECT}__isnull': False})
    for batch in list(_direct_sowing_crop_batches(Crop, rows)):
        Crop.objects.filter(pk__in=batch).update(**{PRE: F(DIRECT)})
    rows.update(**{PRE: Coalesce(F(PRE), F(DIRECT))})


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0238_crop_growth_duration_per_type'),
    ]

    operations = [
        migrations.RunPython(assign_growth_durations, merge_growth_durations),
    ]
