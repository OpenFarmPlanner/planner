"""Names-only supplier associations in portable culture files."""

import json

from rest_framework.exceptions import ValidationError
from rest_framework.fields import CharField

from farm.history import (
    _entity_display_name,
    _entity_type_for,
    _serialize_instance,
    record_entity_revision,
)
from farm.models import Crop, CropSupplierData, EntityRevision, Supplier
from farm.utils import normalize_supplier_name

INVALID_SUPPLIER_NAMES = 'invalid_supplier_names'


def parse_supplier_associations(value: object) -> dict[str, str]:
    """Read an array in JSON or the same array encoded in a spreadsheet cell."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return {}
    try:
        names = json.loads(value) if isinstance(value, str) else value
        if not isinstance(names, list):
            raise ValueError('Expected an array.')
        name_field = CharField(max_length=Supplier._meta.get_field('name').max_length)
        normalized_max_length = Supplier._meta.get_field('name_normalized').max_length
        result: dict[str, str] = {}
        for item in names:
            if not isinstance(item, str):
                raise ValueError('Expected a supplier name.')
            name = name_field.run_validation(' '.join(item.split()))
            normalized = normalize_supplier_name(name)
            if normalized:
                if len(normalized) > normalized_max_length:
                    raise ValueError('Normalized supplier name is too long.')
                result.setdefault(normalized, name)
        return result
    except (ValidationError, ValueError, RecursionError) as error:
        raise ValidationError(
            'Enter a JSON array of supplier names.', code=INVALID_SUPPLIER_NAMES,
        ) from error


def supplier_association_diff(crop: Crop, names: dict[str, str]) -> dict | None:
    if not names:
        return None
    existing = dict(crop.supplier_data.filter(project_id=crop.project_id).values_list(
        'supplier__name_normalized', 'supplier__name',
    ))
    additions = {key: name for key, name in names.items() if key not in existing}
    if not additions:
        return None
    known_names = dict(Supplier.objects.filter(
        project_id=crop.project_id, name_normalized__in=additions,
    ).values_list('name_normalized', 'name'))
    new_names = [known_names.get(key, name) for key, name in additions.items()]
    return {
        'field': 'supplier_names',
        'current': list(existing.values()),
        'new': [*existing.values(), *new_names],
    }


def add_supplier_associations(crop: Crop, names: dict[str, str]) -> None:
    """Add missing rows inside the crop import's transaction, leaving existing offers intact."""
    for normalized, name in names.items():
        supplier, supplier_created = Supplier.objects.get_or_create(
            project_id=crop.project_id, name_normalized=normalized,
            defaults={'name': name},
        )
        offer, offer_created = CropSupplierData.objects.get_or_create(
            crop=crop, supplier=supplier,
            defaults={'project_id': crop.project_id, 'supplier_name': supplier.name},
        )
        for instance, created in ((supplier, supplier_created), (offer, offer_created)):
            if created:
                record_entity_revision(
                    project=crop.project, entity_type=_entity_type_for(instance),
                    object_id=instance.pk, action=EntityRevision.ACTION_CREATED,
                    snapshot=_serialize_instance(instance),
                    display_name=_entity_display_name(instance),
                )
