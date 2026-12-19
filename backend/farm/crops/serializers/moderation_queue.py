"""Read-only serializers for the crop-library moderation queue API (#2503).

Every serializer here is strictly read-only and exposes contributors solely via
public display name and trust level — never email addresses, usernames, or
other private account attributes.
"""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

from config.languages import DEFAULT_LANGUAGE_CODE, resolve_request_language
from farm.models import PublicCropChangeProposal
from farm.services import moderation_queue, public_crop_proposals
from farm.services.crop_display import format_public_crop_label
from farm.services.public_crops import public_crop_proposed_restore_version


class ModerationQueueContributorSerializer(serializers.Serializer):
    """Privacy-safe contributor identity: public display name and trust level only."""

    display_name = serializers.CharField(allow_null=True, read_only=True)
    trust_level = serializers.CharField(allow_null=True, read_only=True)


class ModerationQueueReviewerSerializer(serializers.Serializer):
    """Privacy-safe moderator identity: public display name only."""

    display_name = serializers.CharField(allow_null=True, read_only=True)


class ModerationQueueEntrySerializer(serializers.Serializer):
    """Summary of the target public crop-library entry for a queued contribution."""

    id = serializers.IntegerField(read_only=True)
    label = serializers.CharField(read_only=True)
    name = serializers.CharField(read_only=True)
    variety = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    version = serializers.IntegerField(read_only=True)
    crop_species_id = serializers.IntegerField(allow_null=True, read_only=True)
    crop_species_name = serializers.CharField(allow_null=True, read_only=True)


class ModerationQueueListSerializer(serializers.ModelSerializer):
    """Summary representation of one contribution in the moderation queue list."""

    kind = serializers.SerializerMethodField()
    proposal_kind = serializers.CharField(source='kind', read_only=True)
    public_crop = serializers.SerializerMethodField()
    base_status = serializers.SerializerMethodField()
    restore_version = serializers.SerializerMethodField()
    contributor = serializers.SerializerMethodField()
    reviewer = serializers.SerializerMethodField()
    available_actions = serializers.SerializerMethodField()

    class Meta:
        model = PublicCropChangeProposal
        fields = [
            'id',
            'status',
            'kind',
            'proposal_kind',
            'summary',
            'proposed_provenance',
            'origin_api',
            'origin_declared_agent',
            'public_crop',
            'base_version',
            'base_status',
            'revision',
            'restore_version',
            'contributor',
            'reviewer',
            'reviewed_at',
            'review_note',
            'created_at',
            'updated_at',
            'available_actions',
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
        return moderation_queue.classify_contribution_kind(obj)

    def get_public_crop(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        entry = obj.public_crop
        species = entry.crop_species
        language = self._language()
        return {
            'id': entry.pk,
            'label': format_public_crop_label(entry, language),
            'name': entry.name,
            'variety': entry.variety,
            'status': entry.status,
            'version': entry.version,
            'crop_species_id': entry.crop_species_id,
            'crop_species_name': entry.display_name(language)[0] if species is not None else None,
        }

    def get_base_status(self, obj: PublicCropChangeProposal) -> str:
        return public_crop_proposals.proposal_base_status(obj)

    def get_restore_version(self, obj: PublicCropChangeProposal) -> int | None:
        return public_crop_proposed_restore_version(obj)

    def get_contributor(self, obj: PublicCropChangeProposal) -> dict[str, str | None]:
        return moderation_queue.serialize_contributor(obj.proposed_by)

    def get_reviewer(self, obj: PublicCropChangeProposal) -> dict[str, str | None] | None:
        return moderation_queue.serialize_reviewer(obj.reviewed_by)

    def get_available_actions(self, obj: PublicCropChangeProposal) -> list[str]:
        actions_by_id: dict[int, list[str]] | None = self.context.get('available_actions_by_id')
        if actions_by_id is not None:
            return actions_by_id.get(obj.pk, [])
        review: public_crop_proposals.ProposalReview | None = self.context.get('review')
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if review is not None:
            return moderation_queue.available_actions_from_review(obj, review, user)
        return moderation_queue.available_actions_for_list_page([obj], user).get(obj.pk, [])


class ModerationQueueDetailSerializer(ModerationQueueListSerializer):
    """Full read-only detail of a moderation queue contribution, matching the moderation UI."""

    proposed_data = serializers.SerializerMethodField()
    review = serializers.SerializerMethodField()
    decision_history = serializers.SerializerMethodField()
    moderator_comments = serializers.SerializerMethodField()
    curation_status = serializers.SerializerMethodField()
    field_provenance = serializers.SerializerMethodField()
    possible_duplicates = serializers.SerializerMethodField()
    merge_candidates = serializers.SerializerMethodField()

    class Meta(ModerationQueueListSerializer.Meta):
        fields = [
            *ModerationQueueListSerializer.Meta.fields,
            'proposed_data',
            'group_decisions',
            'consolidation_events',
            'review',
            'decision_history',
            'moderator_comments',
            'curation_status',
            'field_provenance',
            'possible_duplicates',
            'merge_candidates',
        ]
        read_only_fields = fields

    def _review_object(self, obj: PublicCropChangeProposal) -> public_crop_proposals.ProposalReview:
        review = self.context.get('review')
        if review is None:
            review = public_crop_proposals.review_change_proposal(
                obj, language_code=self._language(),
            )
        return review

    def get_proposed_data(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return moderation_queue.strip_internal_proposed_data(obj.proposed_data)

    def get_review(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return self._review_object(obj).as_dict()

    def get_decision_history(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue.decision_history_for_proposal(obj)

    def get_moderator_comments(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue.moderator_comments_for_proposal(obj)

    def get_curation_status(self, obj: PublicCropChangeProposal) -> str | None:
        return moderation_queue.curation_status_for_entry(obj.public_crop)

    def get_field_provenance(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return moderation_queue.field_provenance_for_entry(obj.public_crop)

    def get_possible_duplicates(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue.possible_duplicates_for_proposal(
            obj, self._review_object(obj), language_code=self._language(),
        )

    def get_merge_candidates(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        review = self.context.get('review')
        if review is not None:
            return list(review.merge_candidates)
        return moderation_queue.merge_candidates_for_proposal(obj, language_code=self._language())
