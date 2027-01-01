"""Serializers for the moderator-only live-contribution and trust endpoints (#2419).

Session moderators only; API tokens never reach these views. Contributors are
named by their public display name and an account id the trust dialog needs,
never by email or username.
"""

from __future__ import annotations

from typing import Any

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from accounts.public_identity import get_public_user_label
from config.languages import DEFAULT_LANGUAGE_CODE, resolve_request_language
from farm.crops.serializers.contributions import PairedContributionSerializer
from farm.crops.serializers.moderation_queue import (
    ModerationQueueEntrySerializer,
    ModerationQueueReviewerSerializer,
)
from farm.models import PublicCropChangeProposal
from farm.services import contributions, moderation_queue
from farm.services.public_crop_proposals import proposed_fields, shown_growth_duration_types


class LiveContributionContributorSerializer(serializers.Serializer):
    id = serializers.IntegerField(allow_null=True, read_only=True)
    display_name = serializers.CharField(allow_null=True, read_only=True)
    trust_level = serializers.CharField(allow_null=True, read_only=True)


def serialize_moderated_contributor(user: Any) -> dict[str, Any]:
    """The contributor as a moderator sees them: id, public name and trust level."""
    if user is None:
        return {'id': None, 'display_name': None, 'trust_level': None}
    profile = getattr(user, 'trust_profile', None)
    return {
        'id': user.pk,
        'display_name': get_public_user_label(user) or None,
        'trust_level': getattr(profile, 'trust_level', None) or 'new',
    }


class LiveContributionSerializer(serializers.ModelSerializer):
    """One row of the recent-live feed; seeing a row is not reviewing it."""

    kind = serializers.SerializerMethodField()
    proposal_kind = serializers.CharField(source='kind', read_only=True)
    public_crop = serializers.SerializerMethodField()
    contributor = serializers.SerializerMethodField()
    changed_fields = serializers.SerializerMethodField()
    growth_duration_types = serializers.SerializerMethodField()
    seen_by = serializers.SerializerMethodField()
    reverted_by = serializers.SerializerMethodField()
    paired_contribution = serializers.SerializerMethodField()
    open_report_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = PublicCropChangeProposal
        fields = [
            'id',
            'status',
            'kind',
            'proposal_kind',
            'summary',
            'origin_api',
            'origin_declared_agent',
            'public_crop',
            'contributor',
            'changed_fields',
            'growth_duration_types',
            'proposed_provenance',
            'base_version',
            'live_version',
            'routing',
            'paired_contribution',
            'open_report_count',
            'moderator_seen_at',
            'seen_by',
            'reverted_at',
            'reverted_by',
            'revert_result',
            'created_at',
        ]
        read_only_fields = fields

    def _language(self) -> str:
        cached = getattr(self, '_cached_language', None)
        if cached is None:
            request = self.context.get('request')
            cached = (
                resolve_request_language(request)
                if request is not None else DEFAULT_LANGUAGE_CODE
            )
            self._cached_language = cached
        return cached

    def get_kind(self, obj: PublicCropChangeProposal) -> str:
        return contributions.classify_contribution_kind(obj)

    @extend_schema_field(ModerationQueueEntrySerializer)
    def get_public_crop(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return contributions.serialize_public_crop_summary(obj, language_code=self._language())

    @extend_schema_field(LiveContributionContributorSerializer)
    def get_contributor(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return serialize_moderated_contributor(obj.proposed_by)

    @extend_schema_field(serializers.ListField(child=serializers.CharField()))
    def get_changed_fields(self, obj: PublicCropChangeProposal) -> list[str]:
        return proposed_fields(obj.proposed_data or {})

    @extend_schema_field(serializers.ListField(child=serializers.CharField()))
    def get_growth_duration_types(self, obj: PublicCropChangeProposal) -> list[str]:
        return list(shown_growth_duration_types(obj, obj.public_crop))

    @extend_schema_field(ModerationQueueReviewerSerializer(allow_null=True))
    def get_seen_by(self, obj: PublicCropChangeProposal) -> dict[str, str | None] | None:
        return moderation_queue.serialize_reviewer(obj.moderator_seen_by)

    @extend_schema_field(ModerationQueueReviewerSerializer(allow_null=True))
    def get_reverted_by(self, obj: PublicCropChangeProposal) -> dict[str, str | None] | None:
        return moderation_queue.serialize_reviewer(obj.reverted_by)

    @extend_schema_field(PairedContributionSerializer(allow_null=True))
    def get_paired_contribution(self, obj: PublicCropChangeProposal) -> dict[str, Any] | None:
        paired = obj.paired_contribution
        if paired is None:
            return None
        return {'id': paired.pk, 'status': paired.status}


class LiveContributionMarkSeenSerializer(serializers.Serializer):
    ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=100,
    )


class LiveContributionRevertSerializer(serializers.Serializer):
    expected_version = serializers.IntegerField(min_value=1)


class ContributorTrustChangeSerializer(serializers.Serializer):
    level = serializers.CharField()
    reason = serializers.CharField(allow_blank=True, trim_whitespace=False)
    expected_level = serializers.CharField(required=False, allow_null=True)
    expected_decision_id = serializers.IntegerField(required=False, allow_null=True, min_value=1)


class DirectPublicationSwitchChangeSerializer(serializers.Serializer):
    direct_publication_enabled = serializers.BooleanField()
    reason = serializers.CharField(allow_blank=True, trim_whitespace=False)
    expected_enabled = serializers.BooleanField(required=False, allow_null=True)
