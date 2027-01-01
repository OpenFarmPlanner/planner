"""Give each entry's growth duration, its sources and the crops' pins to a type (#3500).

Revisions and change proposals keep the old field name; they are upgraded when read.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

from django.db import migrations
from django.db.models import F
from django.db.models.functions import Coalesce

BATCH_SIZE = 500
ALIAS = 'growth_duration_days'
PRE = 'growth_duration_pre_cultivation_days'
DIRECT = 'growth_duration_direct_sowing_days'
FIELDS = {'pre_cultivation': PRE, 'direct_sowing': DIRECT}
Types = tuple[Any, str]


def _offered(types: Types) -> list[str]:
    return [item for item in types[0] or [] if item in FIELDS]


def _default_field(types: Types) -> str:
    """The only cultivation type decides, else the default one."""
    offered = _offered(types)
    if len(offered) == 1:
        return FIELDS[offered[0]]
    return FIELDS.get(types[1], PRE)


def _entry_types(PublicCrop: Any) -> Callable[[int], Types]:
    """Each entry's types; a variety without own ones uses its published general entry's."""
    rows = list(PublicCrop.objects.order_by('updated_at', 'pk').values_list(
        'pk', 'crop_species_id', 'variety_normalized', 'status',
        'cultivation_types', 'cultivation_type',
    ))
    general = {
        species_id: (types, default)
        for _, species_id, variety, status, types, default in rows
        if species_id and not variety and status == 'published'
    }
    by_entry = {
        pk: general.get(species_id, (types, default))
        if variety and not (types or default) else (types, default)
        for pk, species_id, variety, _, types, default in rows
    }
    return lambda pk: by_entry.get(pk, (None, ''))


def _batches(rows: list[Any]) -> Iterator[list[Any]]:
    for start in range(0, len(rows), BATCH_SIZE):
        yield rows[start:start + BATCH_SIZE]


def _direct_sowing_entries(PublicCrop: Any, rows: Any, types_of: Callable[[int], Types]) -> Any:
    ids = [
        pk for pk in rows.values_list('pk', flat=True) if _default_field(types_of(pk)) == DIRECT
    ]
    for batch in _batches(ids):
        yield PublicCrop.objects.filter(pk__in=batch)


def _update_json(Model: Any, field: str, change: Callable[[Any], Any], names: list[str]) -> None:
    """Write ``change(row)`` to ``field`` of every row that names one of ``names``."""
    changed: dict[int, Any] = {}
    for row in Model.objects.exclude(**{field: Model._meta.get_field(field).default()}).only(
        *_JSON_ROW_FIELDS[field],
    ).iterator(chunk_size=BATCH_SIZE):
        if not set(names).isdisjoint(getattr(row, field) or ()):
            changed[row.pk] = change(row)
    for pk, value in changed.items():
        # No save(): neither the timestamps nor the divergence flag may move.
        Model.objects.filter(pk=pk).update(**{field: value})


_JSON_ROW_FIELDS = {
    'field_provenance': ('pk', 'field_provenance'),
    'library_pinned_fields': (
        'pk', 'library_pinned_fields', 'source_public_crop_id', 'general_crop_id',
        'cultivation_types', 'cultivation_type', PRE, DIRECT,
    ),
}


def _pinned_fields(crop: Any, types_of: Callable[[int], Types], general_crops: Any) -> set[str]:
    """What the pin on the single duration kept: the crop's value, or its Kultur's."""
    general = (
        general_crops.filter(pk=crop.general_crop_id).first() if crop.general_crop_id else None
    )
    held = {
        field for field in FIELDS.values()
        if getattr(crop, field) is not None
        or (general is not None and getattr(general, field) is not None)
    }
    if len(held) == 1:
        return held
    types = (crop.cultivation_types, crop.cultivation_type)
    if general is not None and not (types[0] or types[1]):
        types = (general.cultivation_types, general.cultivation_type)
    compared = _default_field(types_of(crop.source_public_crop_id))
    offered = {FIELDS[item] for item in _offered(types)} or {_default_field(types)}
    return {compared if compared in offered else _default_field(types)}


def assign_growth_durations(apps: Any, schema_editor: Any) -> None:
    PublicCrop = apps.get_model('farm', 'PublicCrop')
    Crop = apps.get_model('farm', 'Crop')
    types_of = _entry_types(PublicCrop)
    rows = PublicCrop.objects.filter(**{f'{PRE}__isnull': False})
    for batch in list(_direct_sowing_entries(PublicCrop, rows, types_of)):
        batch.update(**{DIRECT: F(PRE), PRE: None})

    def named_provenance(entry: Any) -> dict[str, Any]:
        field = _default_field(types_of(entry.pk))
        return {
            field if key == ALIAS else key: value
            for key, value in entry.field_provenance.items()
        }

    def named_pins(crop: Any) -> list[str]:
        return sorted(
            (set(crop.library_pinned_fields) - {ALIAS})
            | _pinned_fields(crop, types_of, Crop.objects),
        )

    _update_json(PublicCrop, 'field_provenance', named_provenance, [ALIAS])
    _update_json(Crop, 'library_pinned_fields', named_pins, [ALIAS])


def merge_growth_durations(apps: Any, schema_editor: Any) -> None:
    """Keep the default type's duration and sources, or the other ones where that is empty."""
    PublicCrop = apps.get_model('farm', 'PublicCrop')
    Crop = apps.get_model('farm', 'Crop')
    types_of = _entry_types(PublicCrop)
    rows = PublicCrop.objects.filter(**{f'{DIRECT}__isnull': False})
    for batch in list(_direct_sowing_entries(PublicCrop, rows, types_of)):
        batch.update(**{PRE: F(DIRECT)})
    rows.update(**{PRE: Coalesce(F(PRE), F(DIRECT))})

    def single_provenance(entry: Any) -> dict[str, Any]:
        provenance = dict(entry.field_provenance)
        groups = {field: provenance.pop(field, None) for field in FIELDS.values()}
        default = groups[_default_field(types_of(entry.pk))]
        return {**provenance, ALIAS: default or next(filter(None, groups.values()), {})}

    _update_json(PublicCrop, 'field_provenance', single_provenance, [PRE, DIRECT])
    _update_json(
        Crop, 'library_pinned_fields',
        lambda crop: sorted((set(crop.library_pinned_fields) - {PRE, DIRECT}) | {ALIAS}),
        [PRE, DIRECT],
    )


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0241_public_crop_growth_duration_per_type'),
    ]

    operations = [
        migrations.RunPython(assign_growth_durations, merge_growth_durations),
    ]
