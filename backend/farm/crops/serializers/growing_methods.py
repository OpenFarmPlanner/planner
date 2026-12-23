"""Serializers for a crop's growing methods (#2912)."""

from typing import Any

from rest_framework import serializers

from farm.common.serializer_fields import CentimetersField
from farm.models import Crop, CropGrowingMethod
from farm.services.growing_methods import (
    MAX_GROWING_METHODS_PER_CROP,
    fit_method_to_cultivation_type,
)
from farm.services.timing_windows import TimingWindow

from .timing_windows import MAX_TIMING_WINDOWS_PER_CROP, TimingWindowSerializer

# Ten years: longer durations are typing errors, and plan dates must stay in range.
MAX_GROWING_METHOD_DAYS = 3650


def _days_field(help_text: str) -> serializers.IntegerField:
    return serializers.IntegerField(
        min_value=0, max_value=MAX_GROWING_METHOD_DAYS, required=False, allow_null=True,
        help_text=help_text,
    )


class GrowingMethodSerializer(serializers.Serializer):
    """One growing method: a name, a cultivation type, its windows and optional values.

    Empty values use the crop's. Distances are written and read in centimeters
    and stored in meters.
    """

    id = serializers.IntegerField(
        required=False, allow_null=True,
        help_text=(
            "Id of one of the crop's methods to update it in place; plans that chose it keep "
            'it. Omit for a new method.'
        ),
    )
    name = serializers.CharField(max_length=CropGrowingMethod.MAX_NAME_LENGTH, trim_whitespace=True)
    cultivation_type = serializers.ChoiceField(
        choices=Crop.CULTIVATION_TYPE_CHOICES,
        help_text=(
            'pre_cultivation (transplanted; plans may also use bought-in young plants) or '
            "direct_sowing; one of the crop's cultivation types."
        ),
    )
    growth_duration_days = _days_field(
        'Days from planting to first harvest; null uses the crop value.',
    )
    harvest_duration_days = _days_field(
        'Days from first to last harvest; null uses the crop value.',
    )
    propagation_duration_days = _days_field('Propagation days; null uses the crop value.')
    row_spacing_cm = CentimetersField(
        source='row_spacing_m', min_value=0, required=False, allow_null=True,
        help_text='Row spacing in centimeters; null uses the crop value.',
    )
    distance_within_row_cm = CentimetersField(
        source='distance_within_row_m', min_value=0, required=False, allow_null=True,
        help_text='Distance within the row in centimeters; null uses the crop value.',
    )
    timing_windows = serializers.ListField(
        child=TimingWindowSerializer(), max_length=MAX_TIMING_WINDOWS_PER_CROP, required=False,
        help_text=(
            "The method's Anzucht, Direktsaat, Pflanzung and Ernte windows. A plan with this "
            "method uses them per kind instead of the crop's; a kind without any uses the crop's. "
            'Windows of kinds the cultivation type does not use (Anzucht and Pflanzung for '
            'direct_sowing, Direktsaat for pre_cultivation) are dropped, and so is '
            'propagation_duration_days of a direct_sowing method.'
        ),
    )

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        # A PATCH marks nested serializers partial too; a method still needs both.
        missing = {
            name: serializers.ErrorDetail('This field is required.', code='required')
            for name in ('name', 'cultivation_type') if not attrs.get(name)
        }
        if missing:
            raise serializers.ValidationError(missing)
        attrs.setdefault('timing_windows', [])
        for name in (
            'growth_duration_days', 'harvest_duration_days', 'propagation_duration_days',
            'row_spacing_m', 'distance_within_row_m',
        ):
            attrs.setdefault(name, None)
        return fit_method_to_cultivation_type(attrs)


class EffectiveGrowingMethodSerializer(GrowingMethodSerializer):
    """A growing method a crop offers, flagged when it is its general Kultur's."""

    inherited = serializers.BooleanField(
        help_text="True when the method is the general Kultur's (the crop is a linked Sorte).",
    )


class GrowingMethodListField(serializers.ListField):
    """The crop's own methods: written as a whole list, read from the parent's per-request index."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(
            child=GrowingMethodSerializer(), max_length=MAX_GROWING_METHODS_PER_CROP, **kwargs,
        )

    def get_attribute(self, instance: Any) -> list[dict[str, Any]]:
        return self.parent.own_growing_methods(instance)

    def to_representation(self, data: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return data


def growing_method_representation(
    method: CropGrowingMethod, windows: list[TimingWindow],
) -> dict[str, Any]:
    """The API form of one method (centimeters, windows as in ``timing_windows``)."""
    return {
        'id': method.pk,
        'name': method.name,
        'cultivation_type': method.cultivation_type,
        'growth_duration_days': method.growth_duration_days,
        'harvest_duration_days': method.harvest_duration_days,
        'propagation_duration_days': method.propagation_duration_days,
        'row_spacing_cm': CentimetersField().to_representation(method.row_spacing_m),
        'distance_within_row_cm': CentimetersField().to_representation(
            method.distance_within_row_m,
        ),
        'timing_windows': [window.as_dict() for window in windows],
    }
