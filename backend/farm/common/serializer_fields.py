"""Shared DRF serializer fields and helpers used across farm domain serializers."""

from __future__ import annotations

import copy
from collections.abc import Callable, Iterable, Mapping
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from django.core.exceptions import ValidationError
from django.core.validators import (
    MaxLengthValidator,
    MaxValueValidator,
    MinLengthValidator,
    MinValueValidator,
)
from django.db import models
from django.db.models import QuerySet
from drf_spectacular.extensions import OpenApiSerializerFieldExtension
from drf_spectacular.utils import extend_schema_serializer
from rest_framework import serializers

from farm.agent_api.permissions import get_request_api_token
from farm.crop_light import CROP_LIGHT_VALUES, normalize_crop_light, validate_crop_light
from farm.measurements import is_area_notation, trim_measurement
from farm.models import Project, PublicCrop
from farm.models.measurement_fields import MeasurementDecimalField

if TYPE_CHECKING:
    from drf_spectacular.openapi import AutoSchema


NEUTRAL_MEMBER_LABEL = 'Member'


class CropLightField(serializers.Field):
    """Light tolerances, always answered as a list (#2393).

    Responses are an array in every case: `[]`, one value or several. Writes
    take the canonical array and, for older clients, a single value or `''`.
    """

    def to_internal_value(self, data: object) -> list[str]:
        try:
            validate_crop_light(data)
        except ValidationError as error:
            raise serializers.ValidationError(error.messages) from error
        return normalize_crop_light(data)

    def to_representation(self, value: object) -> list[str]:
        return normalize_crop_light(value)


_CROP_LIGHT_ARRAY_SCHEMA = {
    'type': 'array',
    'items': {'type': 'string', 'enum': list(CROP_LIGHT_VALUES)},
    'uniqueItems': True,
    'maxItems': len(CROP_LIGHT_VALUES),
}


class CropLightFieldSchema(OpenApiSerializerFieldExtension):
    """Array-only responses; requests also document the legacy scalar input."""

    target_class = CropLightField

    def map_serializer_field(self, auto_schema: AutoSchema, direction: str) -> dict:
        if direction == 'response':
            return copy.deepcopy(_CROP_LIGHT_ARRAY_SCHEMA)
        return {'oneOf': [
            copy.deepcopy(_CROP_LIGHT_ARRAY_SCHEMA),
            {
                'type': 'string',
                'enum': ['', *CROP_LIGHT_VALUES],
                'description': 'Legacy single value, still accepted; send an array instead.',
                'deprecated': True,
            },
        ]}


def _resolve_active_project_from_serializer(serializer) -> Project | None:
    """Resolve active project from serializer context or bound instance.

    Services that run a serializer outside a request cycle (imports, seeders)
    have no `request` to pass, so `context={'project': project}` is the
    supported way for them to supply the project the cross-project validators
    check against. Without it those validators cannot resolve a project on a
    create, and callers that need them must not be left silently unguarded —
    see `CropSerializer._validate_supplier_consistency`.
    """
    context_project = serializer.context.get('project')
    if context_project is not None:
        return context_project
    request = serializer.context.get('request')
    if request is not None:
        active_project = getattr(request, 'active_project', None)
        if active_project is not None:
            return active_project
    instance = getattr(serializer, 'instance', None)
    if instance is not None and hasattr(instance, 'project'):
        return instance.project
    return None


_LIMIT_VALIDATORS = (MaxLengthValidator, MaxValueValidator, MinLengthValidator, MinValueValidator)
_NOT_STORED = object()


def repeats_stored_value(
    serializer: serializers.BaseSerializer | None, attribute: str, value: object,
) -> bool:
    """Whether an update sends the value its record already stores.

    A limit added later refuses a changed value but lets an existing record
    repeat its stored one, so records saved before the limit stay editable
    (#1252, see the security decisions in docs/security-automation.md).
    """
    instance = getattr(serializer, 'instance', None)
    if instance is None or isinstance(instance, list | tuple | QuerySet):
        return False
    return getattr(instance, attribute, _NOT_STORED) == value


class _UnlessStoredValue:
    """Run a limit validator only for a value the record does not already store."""

    requires_context = True

    def __init__(self, validator: Callable[[Any], None]) -> None:
        self.validator = validator

    def __call__(self, value: object, field: serializers.Field) -> None:
        if not repeats_stored_value(field.parent, field.source, value):
            self.validator(value)


# Markdown notes (plans, crops, growing areas) are rich text; comparable tools
# allow 32,767 (Jira) to 65,536 (GitHub issues) characters (#1252).
MAX_RICH_NOTES_LENGTH = 50_000
# Descriptions and other short free texts, like harvest notes.
MAX_FREE_TEXT_LENGTH = 10_000


def text_length_kwargs(
    notes: Iterable[str] = (), texts: Iterable[str] = (),
) -> dict[str, dict[str, int]]:
    """``extra_kwargs`` that cap rich ``notes`` and short free ``texts``."""
    return {
        **{name: {'max_length': MAX_RICH_NOTES_LENGTH} for name in notes},
        **{name: {'max_length': MAX_FREE_TEXT_LENGTH} for name in texts},
    }


def merge_field_kwargs(*parts: Mapping[str, Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    """Combine ``extra_kwargs`` mappings, merging the options of a field named in several."""
    merged: dict[str, dict[str, Any]] = {}
    for part in parts:
        for name, options in part.items():
            merged[name] = {**merged.get(name, {}), **options}
    return merged


def keep_stored_values(fields: Mapping[str, serializers.Field], names: Iterable[str]) -> None:
    """Let the range and length limits of ``names`` pass a stored value (#1252).

    The fields keep their ``min_value``/``max_value``/``max_length``, so a
    refusal still carries its limit in ``field_errors``.
    """
    for name in names:
        field = fields.get(name)
        if field is None or field.read_only:
            continue
        field.validators = [
            _UnlessStoredValue(validator) if isinstance(validator, _LIMIT_VALIDATORS) else validator
            for validator in field.validators
        ]


class KeepStoredValuesMixin:
    """Apply ``keep_stored_values`` to the serializer's ``stored_value_fields``."""

    stored_value_fields: tuple[str, ...] = ()

    def get_fields(self) -> dict[str, serializers.Field]:
        fields = super().get_fields()  # type: ignore[misc]
        keep_stored_values(fields, self.stored_value_fields)
        return fields


class EntryGrowthDurationAliasField(serializers.IntegerField):
    """``PublicCrop.growth_duration_days``; a page looks up its varieties' general entries once."""

    def get_attribute(self, instance: PublicCrop) -> int | None:
        if instance.needs_general_entry_types():
            entries = self.context.setdefault('_general_entries_for_types', {})
            if instance.crop_species_id not in entries:
                entries.update(self._general_entries(instance))
            instance.general_entry_for_types = entries[instance.crop_species_id] or instance
        return instance.growth_duration_days

    def _general_entries(self, instance: PublicCrop) -> dict[int, PublicCrop | None]:
        from farm.services.public_crops import general_public_crops_by_species

        rows = getattr(self.parent.parent, 'instance', None)
        page = rows if isinstance(rows, Iterable) else ()
        species_ids = {
            row.crop_species_id for row in (*page, instance) if row.needs_general_entry_types()
        }
        return {
            **dict.fromkeys(species_ids), **general_public_crops_by_species(species_ids),
        }


def member_full_name(user) -> str:
    """Return the member's first and last name, or an empty string."""
    return f'{user.first_name or ""} {user.last_name or ""}'.strip()


def token_member_label(user) -> str:
    """Label for a member in token and MCP responses: the name, never an address.

    A member without a name gets a neutral label built from the id, because the
    username is derived from the email address and would hand out its local part.
    """
    return member_full_name(user) or f'{NEUTRAL_MEMBER_LABEL} #{user.pk}'


def is_member_privacy_request(serializer: serializers.BaseSerializer) -> bool:
    """Whether responses for this serializer's request must not reveal member addresses.

    True for an API token or MCP connection (the response goes to an external
    client and on to an AI provider) and for a serializer without a request,
    where nobody vouches that the output stays in the browser session.
    """
    request = serializer.context.get('request')
    return request is None or get_request_api_token(request) is not None


@extend_schema_serializer(exclude_fields=['email'])
class AuditUserSerializer(serializers.Serializer):
    """Author of a change. Token and MCP responses omit ``email`` (#2746).

    The published API schema describes the token view (``email`` excluded);
    browser sessions still receive the field.
    """

    id = serializers.IntegerField()
    email = serializers.EmailField()
    display_name = serializers.SerializerMethodField()
    display_label = serializers.SerializerMethodField()

    def get_fields(self) -> dict[str, serializers.Field]:
        fields = super().get_fields()
        if is_member_privacy_request(self):
            fields.pop('email')
        return fields

    def get_display_name(self, obj) -> str:
        if is_member_privacy_request(self):
            return token_member_label(obj)
        return member_full_name(obj) or obj.username

    def get_display_label(self, obj) -> str:
        if is_member_privacy_request(self):
            return token_member_label(obj)
        full_name = self.get_display_name(obj)
        if full_name:
            return f'{full_name} ({obj.email})'
        return obj.email or obj.username


class CentimetersField(serializers.FloatField):
    """Expose meter-based model fields as centimeters in the API."""

    def to_representation(self, value):
        if value is None:
            return None
        # Via Decimal so 0.55 m reads as 55.0 cm, not 55.00000000000001.
        return float(Decimal(str(value)) * 100)

    def to_internal_value(self, data):
        cm_value = super().to_internal_value(data)
        return cm_value / 100.0


class MeasurementField(serializers.DecimalField):
    """A decimal answered in its metric notation, with more places only when it has them.

    Counterpart of the model's ``MeasurementDecimalField``: 12.5 m² reads ``"12.50"``
    although finer values are accepted and stored (docs/units.md).
    """

    def __init__(self, *, metric_places: int, **kwargs: Any) -> None:
        self.metric_places = metric_places
        super().__init__(**kwargs)

    def quantize(self, value: Decimal) -> Decimal:
        return trim_measurement(super().quantize(value), self.metric_places)


class DeclaredAreaField(MeasurementField):
    """An area a user states: metric notation, or an exact area in ft²."""

    def validate_precision(self, value: Decimal) -> Decimal:
        value = super().validate_precision(value)
        if not is_area_notation(value, self.metric_places):
            self.fail('max_decimal_places', max_decimal_places=self.metric_places)
        return value


class MeasurementSerializerMixin:
    """Serialize every ``MeasurementDecimalField`` of the model with ``MeasurementField``."""

    serializer_field_mapping = {
        **serializers.ModelSerializer.serializer_field_mapping,
        MeasurementDecimalField: MeasurementField,
    }

    def build_standard_field(
        self, field_name: str, model_field: models.Field,
    ) -> tuple[type[serializers.Field], dict[str, Any]]:
        field_class, field_kwargs = super().build_standard_field(field_name, model_field)  # type: ignore[misc]
        if isinstance(model_field, MeasurementDecimalField):
            field_kwargs['metric_places'] = model_field.metric_places
        return field_class, field_kwargs


class DeclaredAreaSerializerMixin(MeasurementSerializerMixin):
    """Like ``MeasurementSerializerMixin``, with every measurement a ``DeclaredAreaField``."""

    serializer_field_mapping = {
        **MeasurementSerializerMixin.serializer_field_mapping,
        MeasurementDecimalField: DeclaredAreaField,
    }


class LocalizedDecimalField(serializers.DecimalField):
    """Decimal field that accepts comma decimals and returns float JSON values."""

    default_error_messages = {
        'invalid': 'Please enter a valid numeric value, e.g. 3.9.',
    }

    def to_internal_value(self, data):
        normalized = data
        if isinstance(data, str):
            normalized = data.strip().replace(',', '.')
        return super().to_internal_value(normalized)

    def to_representation(self, value):
        decimal_value = super().to_representation(value)
        if decimal_value is None:
            return None
        return float(decimal_value)
