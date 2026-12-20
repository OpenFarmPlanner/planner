from __future__ import annotations

from typing import Any

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from .models import Notification


class NotificationSerializer(serializers.ModelSerializer):
    """One notification as the bell dropdown renders it.

    ``message`` is the English fallback; ``notification_type`` + ``context``
    are what the UI actually localizes.
    """

    context = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = [
            'id',
            'notification_type',
            'message',
            'context',
            'target_type',
            'target_id',
            'is_read',
            'created_at',
        ]
        read_only_fields = fields

    @extend_schema_field(serializers.DictField(child=serializers.JSONField()))
    def get_context(self, obj: Notification) -> dict[str, Any]:
        base = obj.context if isinstance(obj.context, dict) else {}
        overrides = self.context.get('localized_contexts') or {}
        override = overrides.get(obj.pk)
        return {**base, **override} if override else base
