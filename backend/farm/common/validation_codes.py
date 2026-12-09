"""Stable codes for field validation errors, sent next to the readable messages (#2471).

A rejected write keeps DRF's ``{field: ["message"]}`` body for API clients and
adds ``code: "validation_error"`` plus ``field_errors``, the same tree with each
message replaced by ``{"code": ..., **params}``. The browser localizes from the
codes; a message without a stable code stays its text there, so it still falls
back to the generic error and reports an operator incident.
"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from rest_framework import serializers
from rest_framework.exceptions import ErrorDetail
from rest_framework.fields import Field
from rest_framework.response import Response

VALIDATION_ERROR_CODE = 'validation_error'
LIMIT_ATTRIBUTES = {
    'max_value': 'max_value',
    'min_value': 'min_value',
    'max_decimal_places': 'decimal_places',
    'max_length': 'max_length',
    'min_length': 'min_length',
}
# DRF and Django give every message raised without a code this one.
UNSPECIFIED_CODE = 'invalid'


def coded(message: str, code: str) -> ErrorDetail:
    """A validation message with the stable code the browser localizes."""
    return ErrorDetail(message, code=code)


def field_error_entries(
    detail: Any, field: Field | None, params: Mapping[str, Mapping[str, Any]],
) -> Any:
    """The validation tree of ``detail`` with every coded message as its code entry."""
    if isinstance(detail, Mapping):
        fields = _child_fields(field)
        return {
            name: field_error_entries(value, fields.get(name), params)
            for name, value in detail.items()
        }
    if isinstance(detail, list):
        return [field_error_entries(item, field, params) for item in detail]
    return _entry(detail, field, params)


def _child_fields(field: Field | None) -> Mapping[str, Field]:
    child = getattr(field, 'child', None)
    fields = getattr(field, 'fields', None) or getattr(child, 'fields', None)
    return fields if isinstance(fields, Mapping) else {}


def _entry(
    detail: Any, field: Field | None, params: Mapping[str, Mapping[str, Any]],
) -> str | dict[str, Any]:
    code = getattr(detail, 'code', None)
    uncoded = code == UNSPECIFIED_CODE and not _is_own_message(detail, field)
    if not isinstance(code, str) or uncoded:
        return str(detail)
    entry: dict[str, Any] = {'code': code}
    attribute = LIMIT_ATTRIBUTES.get(code)
    limit = getattr(field, attribute, None) if attribute else None
    if isinstance(limit, int | Decimal) and not isinstance(limit, bool):
        entry['limit'] = str(limit) if isinstance(limit, Decimal) else limit
    entry.update(params.get(code, {}))
    return entry


def _is_own_message(detail: Any, field: Field | None) -> bool:
    """Whether an ``invalid`` message is the field's built-in one, not uncoded prose."""
    template = getattr(field, 'error_messages', {}).get(UNSPECIFIED_CODE)
    return template is not None and str(detail).startswith(str(template).split('{', 1)[0])


class StructuredValidationErrorsMixin:
    """Add ``field_errors`` codes to a write's 400 response, keeping its fields."""

    structured_validation_actions = frozenset({'create', 'update', 'partial_update'})

    def get_serializer(self, *args: Any, **kwargs: Any) -> serializers.BaseSerializer:
        serializer = super().get_serializer(*args, **kwargs)  # type: ignore[misc]
        self._validated_serializer = serializer
        return serializer

    def handle_exception(self, exc: Exception) -> Response:
        response = super().handle_exception(exc)  # type: ignore[misc]
        data = response.data
        if (
            isinstance(exc, serializers.ValidationError)
            and getattr(self, 'action', None) in self.structured_validation_actions
            and isinstance(data, dict)
            and 'code' not in data
            and 'field_errors' not in data
        ):
            serializer = getattr(self, '_validated_serializer', None)
            response.data = {
                **data,
                'code': VALIDATION_ERROR_CODE,
                'field_errors': field_error_entries(
                    exc.detail, serializer, getattr(serializer, 'error_params', {}),
                ),
            }
        return response
