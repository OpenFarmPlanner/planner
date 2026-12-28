"""Serializers for API-token self-service and crop-import drafts."""

from __future__ import annotations

from django.utils import timezone
from rest_framework import serializers

from crops.permissions import is_public_library_moderator
from farm.common.validation_codes import coded
from farm.models import ProjectApiToken, ProjectMembership
from farm.models.agent_api import (
    LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS,
    MAX_TOKEN_LIFETIME_DAYS,
)

# Stable codes of a rejected expiry date (#2766). The browser localizes them and
# fills in the day limit; `crops.agent_api.serializers` sends the first two as well.
EXPIRY_IN_PAST = 'expiry_in_past'
EXPIRY_TOO_FAR = 'expiry_too_far'
DIRECT_EDIT_EXPIRY_REQUIRED = 'direct_edit_expiry_required'
DIRECT_EDIT_EXPIRY_TOO_FAR = 'direct_edit_expiry_too_far'


def validate_token_expiry(value, max_days: int):
    """Keep an expiry date in the future and at most ``max_days`` days ahead."""
    if value is None:
        return None
    now = timezone.now()
    if value <= now:
        raise serializers.ValidationError(
            coded('The expiry date must be in the future.', EXPIRY_IN_PAST)
        )
    if (value - now).days > max_days:
        raise serializers.ValidationError(
            coded(f'The expiry date must be within {max_days} days.', EXPIRY_TOO_FAR)
        )
    return value


class ProjectApiTokenSerializer(serializers.ModelSerializer):
    """Read representation of a token. Never contains the secret."""

    project_name = serializers.CharField(source='project.name', read_only=True)
    status = serializers.CharField(read_only=True)
    # How the token writes to the crop library (#2931): ``prepare`` collects
    # its changes for a moderator's confirmation, ``direct`` writes live (a
    # superuser's direct-edit token), ``None`` otherwise. A moderator's #2761
    # direct-edit token reads ``prepare``, because that is what it does now.
    library_changes = serializers.SerializerMethodField()

    class Meta:
        model = ProjectApiToken
        fields = [
            'id',
            'name',
            'project',
            'project_name',
            'scope',
            'library_direct_edit',
            'library_prepare_changes',
            'library_changes',
            'library_moderation_read',
            'library_moderation_suggest',
            'token_prefix',
            'status',
            'created_at',
            'expires_at',
            'last_used_at',
            'revoked_at',
        ]
        read_only_fields = fields

    def get_library_changes(self, obj: ProjectApiToken) -> str | None:
        if obj.library_prepare_changes:
            return 'prepare'
        if not obj.library_direct_edit:
            return None
        return 'direct' if obj.user.is_superuser else 'prepare'


class ProjectApiTokenCreateSerializer(serializers.Serializer):
    """Validate a token-creation request against the caller's memberships."""

    name = serializers.CharField(max_length=120)
    project = serializers.IntegerField()
    scope = serializers.ChoiceField(
        choices=ProjectApiToken.SCOPE_CHOICES,
        default=ProjectApiToken.SCOPE_READ,
    )
    expires_at = serializers.DateTimeField(required=False, allow_null=True)
    # Day limits the browser shows for the expiry codes (`validation_codes.with_field_errors`).
    error_params = {
        EXPIRY_TOO_FAR: {'limit': MAX_TOKEN_LIFETIME_DAYS},
        DIRECT_EDIT_EXPIRY_TOO_FAR: {'limit': LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS},
    }
    library_direct_edit = serializers.BooleanField(default=False)
    library_prepare_changes = serializers.BooleanField(default=False)
    library_moderation_read = serializers.BooleanField(default=False)
    library_moderation_suggest = serializers.BooleanField(default=False)

    def validate_name(self, value: str) -> str:
        """Require a non-empty label so tokens stay distinguishable in the UI."""
        name = value.strip()
        if not name:
            raise serializers.ValidationError('A token name is required.')
        return name

    def validate_project(self, value: int) -> int:
        """Confirm the caller is a member of the project the token would bind to."""
        user = self.context['request'].user
        membership_exists = ProjectMembership.objects.filter(
            user=user,
            project_id=value,
            project__is_active=True,
            project__deleted_at__isnull=True,
        ).exists()
        if not membership_exists:
            # Deliberately identical to a nonexistent project: token creation
            # must not double as a probe for which project ids exist.
            raise serializers.ValidationError('You are not a member of this project.')
        return value

    def validate_expires_at(self, value):
        """Keep expiry in the future and within the maximum lifetime."""
        return validate_token_expiry(value, MAX_TOKEN_LIFETIME_DAYS)

    def validate(self, attrs: dict) -> dict:
        """Validate the library (#1650, #2931) and moderation queue (#2503, #2751) opt-ins."""
        user = self.context['request'].user
        if attrs.get('library_direct_edit') and attrs.get('library_prepare_changes'):
            raise serializers.ValidationError({
                'library_prepare_changes': (
                    'Choose either direct library edits or prepared changes, not both.'
                ),
            })
        if attrs.get('library_direct_edit'):
            if not user.is_superuser:
                raise serializers.ValidationError({
                    'library_direct_edit': (
                        'Only platform administrators can enable direct library edits. '
                        'Moderators prepare changes for confirmation instead.'
                    ),
                })
            self._validate_library_entry_editor(user, attrs, 'library_direct_edit')
        if attrs.get('library_prepare_changes'):
            self._validate_library_entry_editor(user, attrs, 'library_prepare_changes')
        if attrs.get('library_moderation_read'):
            if not is_public_library_moderator(user):
                raise serializers.ValidationError({
                    'library_moderation_read': (
                        'Only crop-library moderators can enable moderation queue read access.'
                    ),
                })
        if attrs.get('library_moderation_suggest'):
            if not is_public_library_moderator(user):
                raise serializers.ValidationError({
                    'library_moderation_suggest': (
                        'Only crop-library moderators can enable suggested decisions.'
                    ),
                })
            if not attrs.get('library_moderation_read'):
                raise serializers.ValidationError({
                    'library_moderation_suggest': (
                        'Suggested decisions need moderation queue read access.'
                    ),
                })
        return attrs

    @staticmethod
    def _validate_library_entry_editor(user, attrs: dict, field: str) -> None:
        """Moderators and superusers only, on a writing token with an expiry (#2761, #2931, #3161).

        Direct-edit tokens must expire within ``LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS``
        (7 days), superuser tokens included; prepare-only tokens must expire within
        ``MAX_TOKEN_LIFETIME_DAYS`` (365 days). Existing superuser tokens keep working
        as created (#1650).
        """
        if not is_public_library_moderator(user):
            raise serializers.ValidationError({
                field: (
                    'Only crop-library moderators and platform administrators can enable '
                    'crop-library changes.'
                ),
            })
        if attrs.get('scope') == ProjectApiToken.SCOPE_READ:
            raise serializers.ValidationError({
                field: 'Crop-library changes need a token that can write.',
            })
        expires_at = attrs.get('expires_at')
        if expires_at is None:
            raise serializers.ValidationError({
                'expires_at': coded(
                    'Tokens that change the crop library need an expiry date.',
                    DIRECT_EDIT_EXPIRY_REQUIRED,
                ),
            })
        limit = (
            LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS
            if field == 'library_direct_edit'
            else MAX_TOKEN_LIFETIME_DAYS
        )
        if (expires_at - timezone.now()).days > limit:
            exc = serializers.ValidationError({
                'expires_at': coded(
                    'Tokens that change the crop library must expire by the end '
                    f'of day {limit} from now.',
                    DIRECT_EDIT_EXPIRY_TOO_FAR,
                ),
            })
            exc.error_params = {DIRECT_EDIT_EXPIRY_TOO_FAR: {'limit': limit}}  # type: ignore[attr-defined]
            raise exc


class CropImportPreviewRequestSerializer(serializers.Serializer):
    """Input for the preview step."""

    items = serializers.ListField(child=serializers.JSONField(), allow_empty=False)
    source_label = serializers.CharField(
        max_length=200, required=False, allow_blank=True, default=''
    )


class CropImportApplyRequestSerializer(serializers.Serializer):
    """Input for the apply step.

    ``checksum`` binds the confirmation to a specific preview, and ``confirm``
    makes the write an explicit act rather than a side effect of calling the
    endpoint.
    """

    confirm = serializers.BooleanField(default=False)
    checksum = serializers.CharField(max_length=64)
    acknowledge_warnings = serializers.BooleanField(default=False)
