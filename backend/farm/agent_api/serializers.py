"""Serializers for API-token self-service and crop-import drafts."""

from __future__ import annotations

from django.utils import timezone
from rest_framework import serializers

from crops.permissions import is_public_library_moderator
from farm.models import ProjectApiToken, ProjectMembership
from farm.models.agent_api import LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS

# Upper bound on how far into the future a token may be valid. An unbounded
# credential is a credential nobody ever rotates.
MAX_TOKEN_LIFETIME_DAYS = 365


class ProjectApiTokenSerializer(serializers.ModelSerializer):
    """Read representation of a token. Never contains the secret."""

    project_name = serializers.CharField(source='project.name', read_only=True)
    status = serializers.CharField(read_only=True)

    class Meta:
        model = ProjectApiToken
        fields = [
            'id',
            'name',
            'project',
            'project_name',
            'scope',
            'library_direct_edit',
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


class ProjectApiTokenCreateSerializer(serializers.Serializer):
    """Validate a token-creation request against the caller's memberships."""

    name = serializers.CharField(max_length=120)
    project = serializers.IntegerField()
    scope = serializers.ChoiceField(
        choices=ProjectApiToken.SCOPE_CHOICES,
        default=ProjectApiToken.SCOPE_READ,
    )
    expires_at = serializers.DateTimeField(required=False, allow_null=True)
    library_direct_edit = serializers.BooleanField(default=False)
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
        if value is None:
            return None
        now = timezone.now()
        if value <= now:
            raise serializers.ValidationError('The expiry date must be in the future.')
        if (value - now).days > MAX_TOKEN_LIFETIME_DAYS:
            raise serializers.ValidationError(
                f'The expiry date must be within {MAX_TOKEN_LIFETIME_DAYS} days.'
            )
        return value

    def validate(self, attrs: dict) -> dict:
        """Validate the direct-edit (#1650, #2761) and moderator queue opt-ins (#2503, #2751)."""
        user = self.context['request'].user
        if attrs.get('library_direct_edit'):
            self._validate_library_direct_edit(user, attrs)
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
    def _validate_library_direct_edit(user, attrs: dict) -> None:
        """Moderators and superusers only, on a writing token with a short expiry (#2761).

        Every new direct-edit token needs an expiry within
        ``LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS``, a superuser's too; existing
        superuser tokens keep working as created (#1650).
        """
        if not is_public_library_moderator(user):
            raise serializers.ValidationError({
                'library_direct_edit': (
                    'Only crop-library moderators and platform administrators can enable '
                    'direct library edits.'
                ),
            })
        if attrs.get('scope') == ProjectApiToken.SCOPE_READ:
            raise serializers.ValidationError({
                'library_direct_edit': 'Direct library edits need a token that can write.',
            })
        expires_at = attrs.get('expires_at')
        if expires_at is None:
            raise serializers.ValidationError({
                'expires_at': 'Tokens that edit the crop library directly need an expiry date.',
            })
        if (expires_at - timezone.now()).days > LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS:
            raise serializers.ValidationError({
                'expires_at': (
                    'Tokens that edit the crop library directly must expire by the end '
                    f'of day {LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS} from now.'
                ),
            })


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
