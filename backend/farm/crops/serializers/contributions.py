"""Serializers for contributor-facing crop-library contributions API (#2502).

Strictly allowlisted read-only output:
- Never exposes moderator-internal notes, email addresses, or usernames.
- Reuses the #2415 field-group diff structure (``ProposalReview``) so the
  frontend can render decided and pending contributions with the same diff
  component.
"""

from __future__ import annotations

from typing import Any

from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from config.languages import DEFAULT_LANGUAGE_CODE, resolve_request_language
from farm.crops.serializers.moderation_queue import (
    ModerationQueueEntrySerializer,
    ModerationQueueReviewerSerializer,
)
from farm.models import PublicCropChangeProposal
from farm.services import contributions, moderation_queue, public_crop_proposals
from farm.services.public_crop_proposal_dedupe import values_updated_at
from farm.services.public_crops import public_crop_proposed_restore_version


class ContributionContributorSerializer(serializers.Serializer):
    """Privacy-safe contributor identity for own and project contribution views."""

    display_name = serializers.CharField(allow_null=True, read_only=True)
    is_self = serializers.BooleanField(read_only=True)


class ContributionSourceProjectSerializer(serializers.Serializer):
    """Summary of the farm project from which a contribution was submitted."""

    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)


class ContributionMergedTargetSerializer(serializers.Serializer):
    """Summary of the target proposal when a contribution was merged (#2416)."""

    id = serializers.IntegerField(read_only=True)
    status = serializers.CharField(read_only=True)
    summary = serializers.CharField(read_only=True)
    public_crop_id = serializers.IntegerField(read_only=True)
    public_crop_label = serializers.CharField(read_only=True)


class PairedContributionSerializer(serializers.Serializer):
    """The other half of a submission split into a live and a reviewed part (#2419)."""

    id = serializers.IntegerField(read_only=True)
    status = serializers.CharField(read_only=True)


class ContributionStatusCountsSerializer(serializers.Serializer):
    """Header counts per contribution status."""

    all = serializers.IntegerField(read_only=True)
    pending = serializers.IntegerField(read_only=True)
    approved = serializers.IntegerField(read_only=True)
    partially_approved = serializers.IntegerField(read_only=True)
    rejected = serializers.IntegerField(read_only=True)
    withdrawn = serializers.IntegerField(read_only=True)
    closed = serializers.IntegerField(read_only=True)
    merged = serializers.IntegerField(read_only=True)
    live = serializers.IntegerField(read_only=True)
    reverted = serializers.IntegerField(read_only=True)


class ContributionCommentSerializer(serializers.Serializer):
    """One contributor-visible moderator comment (proposal-level or field-group-level)."""

    scope = serializers.CharField(read_only=True)
    group = serializers.CharField(allow_null=True, read_only=True)
    fields = serializers.ListField(child=serializers.CharField(), read_only=True)
    decision = serializers.CharField(allow_null=True, read_only=True)
    comment = serializers.CharField(read_only=True)
    author = ModerationQueueReviewerSerializer(allow_null=True, read_only=True)
    created_at = serializers.CharField(allow_null=True, read_only=True)


class ContributionListSerializer(serializers.ModelSerializer):
    """Summary representation of one contribution in own or project contribution lists."""

    kind = serializers.SerializerMethodField()
    proposal_kind = serializers.CharField(source='kind', read_only=True)
    public_crop = serializers.SerializerMethodField()
    source_project = serializers.SerializerMethodField()
    base_status = serializers.SerializerMethodField()
    restore_version = serializers.SerializerMethodField()
    contributor = serializers.SerializerMethodField()
    reviewer = serializers.SerializerMethodField()
    merged_into = serializers.SerializerMethodField()
    can_withdraw = serializers.SerializerMethodField()
    # A submission split into a live and a reviewed half links both (#2419).
    paired_contribution = serializers.SerializerMethodField()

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
            'source_project',
            'base_version',
            'base_status',
            'revision',
            'restore_version',
            'contributor',
            'reviewer',
            'reviewed_at',
            'review_note',
            'withdrawn_at',
            'merged_into',
            'can_withdraw',
            'paired_contribution',
            'routing',
            'reverted_at',
            'created_at',
            'updated_at',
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

    @extend_schema_field(ContributionSourceProjectSerializer(allow_null=True))
    def get_source_project(self, obj: PublicCropChangeProposal) -> dict[str, Any] | None:
        return contributions.serialize_source_project(
            obj,
            token_project_id=self.context.get('token_project_id'),
        )

    def get_base_status(self, obj: PublicCropChangeProposal) -> str:
        return public_crop_proposals.proposal_base_status(obj)

    def get_restore_version(self, obj: PublicCropChangeProposal) -> int | None:
        return public_crop_proposed_restore_version(obj)

    @extend_schema_field(ContributionContributorSerializer)
    def get_contributor(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        request = self.context.get('request')
        return contributions.serialize_contribution_contributor(
            obj,
            requesting_user=getattr(request, 'user', None),
            include_project_member_name=bool(self.context.get('is_project_view')),
        )

    @extend_schema_field(ModerationQueueReviewerSerializer(allow_null=True))
    def get_reviewer(self, obj: PublicCropChangeProposal) -> dict[str, str | None] | None:
        return moderation_queue.serialize_reviewer(obj.reviewed_by)

    @extend_schema_field(ContributionMergedTargetSerializer(allow_null=True))
    def get_merged_into(self, obj: PublicCropChangeProposal) -> dict[str, Any] | None:
        return contributions.serialize_merged_into(obj, language_code=self._language())

    @extend_schema_field(PairedContributionSerializer(allow_null=True))
    def get_paired_contribution(self, obj: PublicCropChangeProposal) -> dict[str, Any] | None:
        paired = obj.paired_contribution
        if paired is None:
            return None
        return {'id': paired.pk, 'status': paired.status}

    def get_can_withdraw(self, obj: PublicCropChangeProposal) -> bool:
        if self.context.get('is_project_view'):
            return False
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        return (
            obj.status == PublicCropChangeProposal.STATUS_PENDING
            and user is not None
            and obj.proposed_by_id == getattr(user, 'pk', None)
        )


class ContributionDetailSerializer(ContributionListSerializer):
    """Full detail of a contribution including field diff, per-field outcome, and comments."""

    proposed_data = serializers.SerializerMethodField()
    review = serializers.SerializerMethodField()
    moderator_comments = serializers.SerializerMethodField()
    values_updated_at = serializers.SerializerMethodField()

    class Meta(ContributionListSerializer.Meta):
        fields = [
            *ContributionListSerializer.Meta.fields,
            'proposed_data',
            'group_decisions',
            'consolidation_events',
            'values_updated_at',
            'review',
            'moderator_comments',
        ]
        read_only_fields = fields

    @extend_schema_field(serializers.DateTimeField(allow_null=True))
    def get_values_updated_at(self, obj: PublicCropChangeProposal) -> str | None:
        return values_updated_at(obj)

    @extend_schema_field(serializers.DictField(child=serializers.JSONField()))
    def get_proposed_data(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return moderation_queue.strip_internal_proposed_data(obj.proposed_data)

    @extend_schema_field(serializers.DictField(child=serializers.JSONField()))
    def get_review(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        diff = self.context.get('contribution_diff')
        if diff is None:
            diff = public_crop_proposals.build_contribution_diff(obj)
        return diff.as_dict()

    @extend_schema_field(ContributionCommentSerializer(many=True))
    def get_moderator_comments(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue.moderator_comments_for_proposal(obj)


class ContributionListPageSerializer(serializers.Serializer):
    """Paginated contribution list response with header counts per status."""

    count = serializers.IntegerField(read_only=True)
    next = serializers.CharField(allow_null=True, read_only=True)
    previous = serializers.CharField(allow_null=True, read_only=True)
    status_counts = ContributionStatusCountsSerializer(read_only=True)
    results = ContributionListSerializer(many=True, read_only=True)
