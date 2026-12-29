"""DRF serializers for the projects domain (projects, memberships, invitations)."""

import math
from typing import Any

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from farm.common.serializer_fields import KeepStoredValuesMixin, text_length_kwargs
from farm.models import Project, ProjectInvitation, ProjectMembership, SeasonPattern
from farm.services.bed_capacity import MAX_SUCCESSION_MIN_DAYS


class ProjectSerializer(KeepStoredValuesMixin, serializers.ModelSerializer):
    stored_value_fields = ('description',)
    succession_min_days_after_harvest_start = serializers.IntegerField(
        min_value=0,
        max_value=MAX_SUCCESSION_MIN_DAYS,
        required=False,
        help_text=(
            'Days after the harvest start of a crop before a follow-up crop may take over '
            'its bed (harvest, clearing and bed preparation).'
        ),
    )

    class Meta:
        model = Project
        fields = [
            'id', 'name', 'slug', 'description', 'region', 'default_currency',
            'unit_system', 'is_active', 'deleted_at',
            'created_at', 'updated_at',
            'allow_succession_during_harvest', 'succession_min_days_after_harvest_start',
            'default_bed_length_m', 'default_bed_width_m',
            'confirm_crop_library_changes',
        ]
        read_only_fields = ['id', 'slug', 'is_active', 'deleted_at', 'created_at', 'updated_at']
        extra_kwargs = text_length_kwargs(texts=('description',))

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        for field in ('default_bed_length_m', 'default_bed_width_m'):
            value = attrs.get(field)
            if value is not None and (not math.isfinite(value) or value <= 0):
                raise serializers.ValidationError({
                    field: 'The dimension must be finite and greater than 0.',
                })
        return super().validate(attrs)

    def update(self, instance: Project, validated_data: dict[str, Any]) -> Project:
        # A stale project instance must not restore a default cleared by another save.
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save(update_fields=[*validated_data, 'updated_at'])
        instance.refresh_from_db()
        return instance


class SeasonPatternSettingsSerializer(serializers.Serializer):
    """When a season of the project starts; every season spans 12 months."""

    start_day = serializers.IntegerField(help_text='Day of month a season starts on (1-31).')
    start_month = serializers.IntegerField(help_text='Month a season starts on (1-12).')


class ProjectPlanningSettingsSerializer(serializers.Serializer):
    """Planning settings of the active project, read-only for tokens and MCP (#2752).

    Members, invitations and account data are deliberately not part of it.
    Expects the project's season pattern (saved or default) as ``season_pattern``
    in the context.
    """

    project_id = serializers.IntegerField(source='id')
    project_name = serializers.CharField(source='name')
    region = serializers.ChoiceField(choices=Project.REGION_CHOICES)
    default_currency = serializers.CharField(
        help_text=(
            'ISO 4217 currency prefilled for new supplier offers; empty uses the '
            'currency of the region.'
        ),
    )
    default_bed_length_m = serializers.FloatField(
        allow_null=True, help_text='Bed length in meters prefilled for new beds.',
    )
    default_bed_width_m = serializers.FloatField(
        allow_null=True, help_text='Bed width in meters prefilled for new beds.',
    )
    season_pattern = serializers.SerializerMethodField()
    allow_succession_during_harvest = serializers.BooleanField(
        help_text=(
            'Whether a follow-up crop may take over a bed during the harvest phase of '
            'the previous crop.'
        ),
    )
    succession_min_days_after_harvest_start = serializers.IntegerField(
        help_text=(
            'Days after the harvest start of a crop before a follow-up crop may take '
            'over its bed; only used while allow_succession_during_harvest is true.'
        ),
    )

    @extend_schema_field(SeasonPatternSettingsSerializer)
    def get_season_pattern(self, project: Project) -> dict[str, Any]:
        pattern: SeasonPattern = self.context['season_pattern']
        return SeasonPatternSettingsSerializer(pattern).data


class ProjectMembershipSerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source='user.email', read_only=True)
    user_display_name = serializers.SerializerMethodField()

    class Meta:
        model = ProjectMembership
        fields = ['id', 'user', 'user_email', 'user_display_name', 'project', 'role', 'created_at']
        read_only_fields = ['id', 'created_at', 'project']

    def get_user_display_name(self, obj: ProjectMembership) -> str:
        """Return the member's account display name."""
        return obj.user.get_full_name()


class ProjectInvitationSerializer(serializers.ModelSerializer):
    resolved_status = serializers.CharField(read_only=True)

    class Meta:
        model = ProjectInvitation
        fields = [
            'id',
            'project',
            'email',
            'email_normalized',
            'role',
            'token',
            'status',
            'resolved_status',
            'invited_by',
            'accepted_by',
            'accepted_at',
            'expires_at',
            'revoked_at',
            'revoked_by',
            'message',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'token',
            'status',
            'email_normalized',
            'accepted_by',
            'accepted_at',
            'expires_at',
            'revoked_at',
            'revoked_by',
            'created_at',
            'updated_at',
            'project',
            'invited_by',
        ]


class InvitationTokenSerializer(serializers.Serializer):
    token = serializers.CharField()
