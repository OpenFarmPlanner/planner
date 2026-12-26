"""Project-scoped task template validation."""

from typing import Any

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

from farm.common.serializer_fields import (
    KeepStoredValuesMixin,
    _resolve_active_project_from_serializer,
    text_length_kwargs,
)
from farm.harvest_window import validate_month_day
from farm.models import CropTaskTemplate


class CropTaskTemplateSerializer(KeepStoredValuesMixin, serializers.ModelSerializer):
    stored_value_fields = ('description',)
    day_offset = serializers.IntegerField(min_value=-3650, max_value=3650, required=False)
    repeat_yearly = serializers.BooleanField(required=False)
    calendar_month_day = serializers.CharField(
        max_length=5, required=False, allow_blank=True,
    )

    repeat_interval_days = serializers.IntegerField(
        min_value=1, max_value=3650, required=False, allow_null=True,
    )
    repeat_count = serializers.IntegerField(
        min_value=1, max_value=1000, required=False, allow_null=True,
    )

    class Meta:
        model = CropTaskTemplate
        fields = [
            'id', 'project', 'crop', 'title', 'description', 'reference_event',
            'day_offset', 'repeat_yearly', 'calendar_month_day',
            'repeat_interval_days', 'repeat_until', 'repeat_count',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'project', 'created_at', 'updated_at']
        extra_kwargs = text_length_kwargs(texts=('description',))

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        crop = attrs.get('crop', getattr(self.instance, 'crop', None))
        project = _resolve_active_project_from_serializer(self)
        if crop is not None and (crop.project_id != project.pk or crop.deleted_at is not None):
            raise serializers.ValidationError({'crop': 'Must be an active crop in the project.'})
        if self.instance is not None and crop.pk != self.instance.crop_id:
            raise serializers.ValidationError({
                'crop': 'A template cannot be moved to another crop.',
            })

        repeat_yearly = attrs.get('repeat_yearly', getattr(self.instance, 'repeat_yearly', False))
        reference_event = attrs.get('reference_event', getattr(self.instance, 'reference_event', None))
        month_day = attrs.get(
            'calendar_month_day', getattr(self.instance, 'calendar_month_day', ''),
        )
        day_offset = attrs.get('day_offset', getattr(self.instance, 'day_offset', 0))
        interval = attrs.get(
            'repeat_interval_days', getattr(self.instance, 'repeat_interval_days', None),
        )
        until = attrs.get('repeat_until', getattr(self.instance, 'repeat_until', ''))
        count = attrs.get('repeat_count', getattr(self.instance, 'repeat_count', None))

        if repeat_yearly:
            if interval is not None:
                raise serializers.ValidationError({
                    'repeat_interval_days': 'Cannot combine yearly and interval repetition.',
                })
            if until:
                raise serializers.ValidationError({
                    'repeat_until': 'Not valid with yearly repetition.',
                })
            if count is not None:
                raise serializers.ValidationError({
                    'repeat_count': 'Not valid with yearly repetition.',
                })
            if reference_event == 'calendar_date':
                if not month_day:
                    raise serializers.ValidationError({
                        'calendar_month_day': 'Enter a calendar date as MM-DD.',
                    })
                try:
                    validate_month_day(month_day)
                except DjangoValidationError as exc:
                    raise serializers.ValidationError({
                        'calendar_month_day': exc.messages[0],
                    }) from exc
                if 'day_offset' in attrs and day_offset != 0:
                    raise serializers.ValidationError({
                        'day_offset': 'Calendar date templates do not use a day offset.',
                    })
                attrs['day_offset'] = 0
            else:
                if 'calendar_month_day' in attrs and month_day:
                    raise serializers.ValidationError({
                        'calendar_month_day': 'Only valid for calendar date templates.',
                    })
                attrs['calendar_month_day'] = ''
            return attrs

        if reference_event == 'calendar_date':
            raise serializers.ValidationError({
                'reference_event': 'Calendar date is only valid with yearly repetition.',
            })
        if 'calendar_month_day' in attrs and month_day:
            raise serializers.ValidationError({
                'calendar_month_day': 'Only valid for calendar date templates.',
            })
        attrs['calendar_month_day'] = ''

        if interval is None:
            if until or count is not None:
                raise serializers.ValidationError({
                    'repeat_interval_days': 'Supply a repeat interval.',
                })
        elif not until or (until == 'count' and count is None):
            raise serializers.ValidationError({
                'repeat_until': 'Supply an end condition and count if needed.',
            })
        elif until != 'count' and count is not None:
            raise serializers.ValidationError({
                'repeat_count': 'Only valid with count as end condition.',
            })
        return attrs
