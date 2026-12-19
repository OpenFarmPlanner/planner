import json
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import Any

from django.core.serializers.json import DjangoJSONEncoder

from crops.plant_health_values import plant_health_identities
from farm.crop_light import normalize_crop_light

LEGACY_SEED_RATE_FIELDS = frozenset({'seed_rate_value', 'seed_rate_unit'})
_UNORDERED_STRING_LIST_FIELDS = frozenset({'cultivation_types', 'germination_types'})
_TEXT_FIELDS = frozenset({'name', 'variety', 'notes'})


def comparable_copy_fields(payload: dict[str, Any]) -> dict[str, Any]:
    """Comparison-only normalization; never change the payload used for writes.

    A seed-rate unit without a seed rate carries no information. The crop
    form drops it on save, while a library entry may still hold one.
    """
    if payload.get('seed_rate_value') is None and not payload.get('seed_rate_by_cultivation'):
        return {**payload, 'seed_rate_unit': None}
    return payload


def _has_structured_seed_rate(payload: Mapping[str, Any]) -> bool:
    by_cultivation = payload.get('seed_rate_by_cultivation')
    return isinstance(by_cultivation, Mapping) and bool(by_cultivation)


def _has_legacy_only_seed_rate(payload: Mapping[str, Any]) -> bool:
    if _has_structured_seed_rate(payload):
        return False
    return payload.get('seed_rate_value') is not None or bool(payload.get('seed_rate_unit'))


def skip_legacy_seed_rate_fields(
    local: Mapping[str, Any], remote: Mapping[str, Any],
) -> bool:
    """Whether legacy ``seed_rate_value``/``seed_rate_unit`` are redundant in this comparison.

    When at least one side holds ``seed_rate_by_cultivation`` and neither side
    relies solely on the legacy pair, differences in ``seed_rate_value`` /
    ``seed_rate_unit`` only reflect whether a compatibility mirror was written
    on save rather than an actual seed-demand change.
    """
    return (
        (_has_structured_seed_rate(local) or _has_structured_seed_rate(remote))
        and not _has_legacy_only_seed_rate(local)
        and not _has_legacy_only_seed_rate(remote)
    )


def json_safe(value: Any) -> Any:
    return json.loads(json.dumps(value, cls=DjangoJSONEncoder))


_EMPTY_SNAPSHOT_VALUES: tuple[Any, ...] = (None, '', [], {})


def _is_empty_snapshot_value(value: Any) -> bool:
    if value in _EMPTY_SNAPSHOT_VALUES:
        return True
    return isinstance(value, str) and not value.strip()


def _as_decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value if value.is_finite() else None
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        parsed = Decimal(str(value))
        return parsed if parsed.is_finite() else None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            parsed = Decimal(text)
        except InvalidOperation:
            return None
        return parsed if parsed.is_finite() else None
    return None


def _same_unordered_string_list(left: Any, right: Any) -> bool:
    return (
        isinstance(left, list)
        and isinstance(right, list)
        and sorted(str(item) for item in left) == sorted(str(item) for item in right)
    )


def same_public_field_value(field: str, value: Any, other: Any) -> bool:
    if field == 'plant_health':
        return plant_health_identities(value) == plant_health_identities(other)
    if field == 'light_requirement':
        return normalize_crop_light(value) == normalize_crop_light(other)
    if field in _UNORDERED_STRING_LIST_FIELDS and _same_unordered_string_list(value, other):
        return True
    if field not in _TEXT_FIELDS:
        left_dec = _as_decimal(value)
        right_dec = _as_decimal(other)
        if left_dec is not None and right_dec is not None:
            return left_dec == right_dec
    return value == other


def same_public_field_map(left: Mapping[str, Any], right: Mapping[str, Any]) -> bool:
    """Compare field-to-value maps using field-aware semantic equality."""
    return set(left) == set(right) and all(
        same_public_field_value(field, value, right[field]) for field, value in left.items()
    )


def same_snapshot_value(value: Any, snapshot_value: Any, *, field: str | None = None) -> bool:
    """Legacy empty spellings compare equally; health overrides preserve inheritance intent."""
    if field in {'plant_health', 'light_requirement'}:
        return same_public_field_value(field, value, snapshot_value)
    if _is_empty_snapshot_value(value) and _is_empty_snapshot_value(snapshot_value):
        return True
    if (
        field in _UNORDERED_STRING_LIST_FIELDS
        and _same_unordered_string_list(value, snapshot_value)
    ):
        return True
    if (
        isinstance(value, str)
        and isinstance(snapshot_value, str)
        and value.strip() == snapshot_value.strip()
    ):
        return True
    if field not in _TEXT_FIELDS:
        left_dec = _as_decimal(value)
        right_dec = _as_decimal(snapshot_value)
        if left_dec is not None and right_dec is not None:
            return left_dec == right_dec
    return value == snapshot_value
