"""Crop write handling of fields the API returns under a different name.

`GET /api/crops/{id}/` returns some values under a read name whose write
counterpart is spelled differently. A client that sends back the shape it read
must not get a 2xx while the value is silently dropped (#2377).
"""
from collections.abc import Mapping
from typing import Any

from rest_framework import serializers

from farm.models import Crop

SUPPLIER_DATA_READ_NAME = 'supplier_data'
SUPPLIER_DATA_WRITE_NAME = 'supplier_data_input'

# Read name -> (write name, model attribute holding the current id).
# An unchanged echo of these read-only references is ignored; a change is
# rejected and names the write field, so a round trip (GET, edit, PUT) keeps
# working without writing anything a client did not mean to change.
READ_ONLY_REFERENCES: dict[str, tuple[str, str]] = {
    'image_file': ('image_file_id', 'image_file_id'),
    'supplier': ('supplier_id', 'supplier_id'),
}


def _reference_id(value: Any) -> int | None | str:
    """The id an echoed reference carries, or 'invalid' for an unreadable shape."""
    if value is None:
        return None
    if isinstance(value, Mapping):
        value = value.get('id')
        if value is None:
            return None
    if isinstance(value, bool):
        return 'invalid'
    try:
        return int(value)
    except (TypeError, ValueError):
        return 'invalid'


def _take(payload: Any, name: str) -> Any:
    """Remove one field from a dict or QueryDict payload and return its value."""
    value = payload.get(name)
    del payload[name]
    return value


def apply_crop_read_names(
    data: Mapping[str, Any], instance: Crop | None,
) -> tuple[Mapping[str, Any], bool]:
    """Map read names in a crop write payload to their write names.

    Returns the payload to validate and whether `supplier_data` was used as the
    write field. `supplier_data` is a write alias of `supplier_data_input`.
    When both are sent, `supplier_data_input` applies and `supplier_data` is
    ignored. That is a deprecated compatibility rule: the web app sent the
    read value alongside `supplier_data_input` until #2377, and tabs opened
    before that deploy still do. Once no client sends both, both can be
    rejected with a 400.
    """
    payload = data.copy() if hasattr(data, 'copy') else dict(data)
    errors: dict[str, list[str]] = {}

    supplier_data_aliased = False
    if SUPPLIER_DATA_READ_NAME in payload:
        offers = _take(payload, SUPPLIER_DATA_READ_NAME)
        if SUPPLIER_DATA_WRITE_NAME not in payload:
            payload[SUPPLIER_DATA_WRITE_NAME] = offers
            supplier_data_aliased = True

    for read_name, (write_name, attribute) in READ_ONLY_REFERENCES.items():
        if read_name not in payload:
            continue
        echoed = _reference_id(_take(payload, read_name))
        if write_name in payload:
            continue
        current = getattr(instance, attribute, None) if instance is not None else None
        if echoed != current:
            errors[read_name] = [f'{read_name} is read-only; send {write_name} to change it.']

    if errors:
        raise serializers.ValidationError(errors)
    return payload, supplier_data_aliased


def rename_supplier_data_errors(exc: serializers.ValidationError) -> serializers.ValidationError:
    """Report supplier offer errors under `supplier_data` when the client sent that name."""
    detail = exc.detail
    if isinstance(detail, dict) and SUPPLIER_DATA_WRITE_NAME in detail:
        detail = dict(detail)
        detail[SUPPLIER_DATA_READ_NAME] = detail.pop(SUPPLIER_DATA_WRITE_NAME)
        return serializers.ValidationError(detail)
    return exc
