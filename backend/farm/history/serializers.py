"""DRF serializers for history/revision API payloads."""

from rest_framework import serializers


class CropHistoryEntrySerializer(serializers.Serializer):
    history_id = serializers.IntegerField(required=False)
    crop_id = serializers.IntegerField(required=False)
    history_date = serializers.DateTimeField()
    history_type = serializers.CharField()
    history_user = serializers.CharField(allow_null=True)
    summary = serializers.CharField()
    object_type = serializers.CharField(required=False, allow_blank=True)
    object_id = serializers.IntegerField(required=False)
    object_display_name = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    action = serializers.CharField(required=False, allow_blank=True)
    actor_label = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    # Present only for changes made through an API token or MCP connection
    # (#2695): {"kind": "api_token" | "mcp_connection", "name": "<connection name>"}.
    actor_origin = serializers.DictField(required=False)
    # Present only for a change no member made: "crop_library" when a project
    # took over a crop library change automatically (#2762).
    actor_kind = serializers.CharField(required=False)
    is_current_version = serializers.BooleanField(required=False)
    is_automatic_backup = serializers.BooleanField(required=False)
    changes = serializers.ListField(child=serializers.DictField(), required=False)
    # Batch-operation grouping (project history only): a `is_batch` entry
    # stands for one cascading action and carries the individual revision
    # entries it grouped in `children`.
    is_batch = serializers.BooleanField(required=False)
    batch_id = serializers.IntegerField(required=False)
    batch_operation_type = serializers.CharField(required=False, allow_blank=True)
    batch_context = serializers.DictField(required=False)
    children = serializers.ListField(child=serializers.DictField(), required=False)


class CropRestoreSerializer(serializers.Serializer):
    history_id = serializers.IntegerField()


class ProjectRestoreSerializer(CropRestoreSerializer):
    preview_token = serializers.CharField(required=False, max_length=256, trim_whitespace=False)


class ImportUndoSerializer(serializers.Serializer):
    """The crops of an import undo preview's warnings the admin confirmed (#2904)."""

    confirmed_inheritance_crop_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), required=False, default=list,
        max_length=10_000,
    )
