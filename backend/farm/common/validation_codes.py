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

from .save_diagnostics import SAVE_FIELDS, SAVE_ROUTES, SAVE_RULES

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


def _validation_header(action: str, detail: object, serializer: Field | None) -> str:
    """Keep only unambiguous top-level rules. Never serialize messages or parameters."""
    tokens = [action]
    if not isinstance(detail, Mapping):
        return action
    fields = _child_fields(serializer)
    for name, value in detail.items():
        if name not in SAVE_FIELDS:
            continue
        if isinstance(value, list) and len(value) == 1:
            value = value[0]
        if not isinstance(value, ErrorDetail):
            continue
        entry = _entry(value, fields.get(name), {})
        if isinstance(entry, dict) and entry['code'] in SAVE_RULES:
            tokens.append(f"{name}:{entry['code']}")
            if len(tokens) == 9:  # At most eight field/rule pairs.
                break
    return ' '.join(tokens)


class SaveValidationMixin:
    """Preserve DRF rule IDs before rendering, independently of the response body."""

    save_resource: str
    include_field_errors = False

    def get_serializer(self, *args: Any, **kwargs: Any) -> serializers.BaseSerializer:
        serializer = super().get_serializer(*args, **kwargs)  # type: ignore[misc]
        self._validated_serializer = serializer
        return serializer

    def handle_exception(self, exc: Exception) -> Response:
        response = super().handle_exception(exc)  # type: ignore[misc]
        data = response.data
        action = f"{self.save_resource}_{getattr(self, 'action', '')}"
        if not isinstance(exc, serializers.ValidationError) or action not in SAVE_ROUTES:
            return response
        serializer = getattr(self, '_validated_serializer', None)
        response['X-Save-Validation'] = _validation_header(action, exc.detail, serializer)
        if (
            self.include_field_errors
            and isinstance(data, dict)
            and 'code' not in data
            and 'field_errors' not in data
        ):
            response.data = {
                **data,
                'code': VALIDATION_ERROR_CODE,
                'field_errors': field_error_entries(
                    exc.detail, serializer, getattr(serializer, 'error_params', {}),
                ),
            }
        return response
