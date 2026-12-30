"""Read-only serializers for the crop-library moderation queue API (#2503, #2750).

Every serializer here is strictly read-only. Browser sessions of moderators see
contributors by public display name and trust level — never email addresses,
usernames, or other private account attributes. API tokens and MCP connections
get the ``Minimal*`` variants without any personal data
(``farm/services/moderation_queue_privacy.py``).
"""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

from config.languages import (
    DEFAULT_LANGUAGE_CODE,
    explicit_ui_language,
    resolve_request_language,
)
from farm.models import PublicCropChangeProposal
from farm.services import (
    moderation_queue,
    moderation_queue_privacy,
    moderation_suggestions,
    public_crop_proposals,
    public_crop_sync_state,
)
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
        # The browser's review equals the moderation UI's, suggestion included (#2751, #3360).
        review = self._review_object(obj)
        return {
            **review.as_dict(),
            'ai_suggestion': moderation_suggestions.moderator_detail(obj),
            'earlier_declined_values': public_crop_sync_state.earlier_declined_for_review(
                obj, review,
            ),
        }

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


def _contributor_labels(context: dict[str, Any]) -> moderation_queue_privacy.ContributorLabels:
    """The labels shared by every item of one response."""
    labels = context.get('contributor_labels')
    if labels is None:
        labels = moderation_queue_privacy.ContributorLabels()
        context['contributor_labels'] = labels
    return labels


class _MinimalProposalFieldsMixin:
    """Methods of the fields both minimized serializers replace or add (#2750)."""

    context: dict[str, Any]

    def get_contributor(self, obj: PublicCropChangeProposal) -> dict[str, str | None]:
        return _contributor_labels(self.context).contributor(
            obj.proposed_by_id,
            language=explicit_ui_language(obj.proposed_by) or None,
        )

    def get_summary(self, obj: PublicCropChangeProposal) -> str:
        return moderation_queue_privacy.minimal_summary(obj.summary)[0]

    def get_has_contributor_reason(self, obj: PublicCropChangeProposal) -> bool:
        return moderation_queue_privacy.minimal_summary(obj.summary)[1]

    def get_has_review_note(self, obj: PublicCropChangeProposal) -> bool:
        return bool((obj.review_note or '').strip())

    def get_proposed_provenance(self, obj: PublicCropChangeProposal) -> Any:
        return moderation_queue_privacy.without_people(obj.proposed_provenance)


class MinimalModerationQueueListSerializer(
    _MinimalProposalFieldsMixin, ModerationQueueListSerializer,
):
    """List item for API tokens and MCP connections: no personal data (#2750).

    No reviewer, no trust level, no name; ``summary`` keeps only its
    system-composed part, and flags say that a note or a contributor's reason
    exists in the app.
    """

    contributor = serializers.SerializerMethodField()
    summary = serializers.SerializerMethodField()
    has_contributor_reason = serializers.SerializerMethodField()
    has_review_note = serializers.SerializerMethodField()
    proposed_provenance = serializers.SerializerMethodField()

    class Meta(ModerationQueueListSerializer.Meta):
        fields = [
            *(
                name for name in ModerationQueueListSerializer.Meta.fields
                if name not in {'reviewer', 'review_note'}
            ),
            'has_contributor_reason',
            'has_review_note',
        ]
        read_only_fields = fields


class MinimalModerationQueueDetailSerializer(
    _MinimalProposalFieldsMixin, ModerationQueueDetailSerializer,
):
    """Detail for API tokens and MCP connections: the technical review without people (#2750).

    Keeps proposed and current values, the field-level diff, sources, provenance
    without authors and reviewers, duplicates, merge candidates, conflicts,
    bulk-approval eligibility and past decisions without names and notes.
    ``moderator_comments`` is left out: ``has_review_note`` and the
    ``has_note`` of each group decision say that a note exists.
    """

    contributor = serializers.SerializerMethodField()
    summary = serializers.SerializerMethodField()
    has_contributor_reason = serializers.SerializerMethodField()
    has_review_note = serializers.SerializerMethodField()
    proposed_provenance = serializers.SerializerMethodField()
    group_decisions = serializers.SerializerMethodField()
    consolidation_events = serializers.SerializerMethodField()

    class Meta(ModerationQueueDetailSerializer.Meta):
        fields = [
            *(
                name for name in ModerationQueueDetailSerializer.Meta.fields
                if name not in {'reviewer', 'review_note', 'moderator_comments'}
            ),
            'has_contributor_reason',
            'has_review_note',
        ]
        read_only_fields = fields

    def get_group_decisions(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue_privacy.minimal_group_decisions(obj.group_decisions)

    def get_consolidation_events(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue_privacy.minimal_consolidation_events(obj.consolidation_events)

    def _minimal_merge_candidates(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        """Labelled once per contribution: ``review`` and ``merge_candidates`` repeat them."""
        cache: dict[int, list[dict[str, Any]]] = self.__dict__.setdefault(
            '_minimal_merge_candidates_by_id', {},
        )
        if obj.pk not in cache:
            labels = _contributor_labels(self.context)
            # The contribution's own contributor is always the first label.
            labels.label(obj.proposed_by_id)
            cache[obj.pk] = moderation_queue_privacy.minimal_merge_candidates(
                super().get_merge_candidates(obj), labels,
            )
        return cache[obj.pk]

    def get_review(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return moderation_queue_privacy.minimal_review(
            self._review_object(obj).as_dict(), self._minimal_merge_candidates(obj),
        )

    def get_decision_history(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return moderation_queue_privacy.minimal_decision_history(
            super().get_decision_history(obj),
        )

    def get_field_provenance(self, obj: PublicCropChangeProposal) -> dict[str, Any]:
        return moderation_queue_privacy.without_people(super().get_field_provenance(obj))

    def get_merge_candidates(self, obj: PublicCropChangeProposal) -> list[dict[str, Any]]:
        return self._minimal_merge_candidates(obj)


class ModerationSuggestionGroupDecisionSerializer(serializers.Serializer):
    """One suggested field-group decision (#2751)."""

    group = serializers.CharField(max_length=60)
    decision = serializers.ChoiceField(choices=['accept', 'reject'])
    note = serializers.CharField(
        max_length=moderation_suggestions.NOTE_MAX_LENGTH,
        required=False,
        allow_blank=True,
        default='',
    )


class ModerationSuggestionWriteSerializer(serializers.Serializer):
    """A suggested decision on one pending contribution, from an AI client (#2751).

    ``proposal_revision`` and ``entry_version`` are the ``revision`` and
    ``public_crop.version`` of the contribution as read; the suggestion is
    refused when either changed since. Every text is stored as plain text and
    shown to moderators as such; DRF trims outer whitespace and rejects NUL
    characters.
    """

    proposal_revision = serializers.IntegerField(min_value=1)
    entry_version = serializers.IntegerField(min_value=1)
    recommendation = serializers.ChoiceField(choices=list(moderation_suggestions.RECOMMENDATIONS))
    reason = serializers.CharField(max_length=moderation_suggestions.REASON_MAX_LENGTH)
    group_decisions = ModerationSuggestionGroupDecisionSerializer(
        many=True,
        required=False,
        max_length=moderation_suggestions.GROUP_DECISION_MAX_COUNT,
    )
    sources = serializers.ListField(
        child=serializers.CharField(max_length=moderation_suggestions.SOURCE_MAX_LENGTH),
        required=False,
        max_length=moderation_suggestions.SOURCE_MAX_COUNT,
    )
    review_note_draft = serializers.CharField(
        max_length=moderation_suggestions.NOTE_MAX_LENGTH,
        required=False,
        allow_blank=True,
        default='',
    )

    def validate_sources(self, value: list[str]) -> list[str]:
        invalid = [item for item in value if not moderation_suggestions.is_http_url(item)]
        if invalid:
            raise serializers.ValidationError('Each source must be an absolute http or https URL.')
        return list(dict.fromkeys(value))
