"""Input and output shapes of the community board.

The output serializers are the privacy boundary: they list their fields
explicitly and never emit an account reference. An author is a chosen public
name or a number valid within one topic only.
"""
from __future__ import annotations

import re
from typing import Any

from django.utils.text import Truncator
from rest_framework import serializers

from accounts.public_identity import get_public_user_label
from community.models import CommunityReply, CommunityTopic
from community.permissions import BoardViewer
from community.queries import SORT_ACTIVITY, SORT_VOTES
from farm.common.serializer_fields import MAX_FREE_TEXT_LENGTH
from farm.services.public_discussions import deletion_kind

GITHUB_ISSUE_URL = 'https://github.com/OpenFarmPlanner/planner/issues/{number}'
SEARCH_MAX_LENGTH = 200
EXCERPT_LENGTH = 200

# Links belong in the structured fields, so a reason never carries a target of its own.
_LINK_IN_TEXT = re.compile(
    r'[a-z][a-z0-9+.-]*://|(?<!\w)//\w|\bwww\.|\]\s*\(|\b(?:javascript|vbscript|mailto):'
    r'|\bdata:\w+/',
    re.IGNORECASE,
)


class TopicTextSerializer(serializers.Serializer):
    """What an author may write and later edit."""

    title = serializers.CharField(max_length=CommunityTopic.TITLE_MAX_LENGTH)
    body = serializers.CharField(max_length=MAX_FREE_TEXT_LENGTH)

    def validate_title(self, value: str) -> str:
        return ' '.join(value.split())


class TopicCreateSerializer(TopicTextSerializer):
    category = serializers.ChoiceField(choices=CommunityTopic.CATEGORY_CHOICES)


class ReplyTextSerializer(serializers.Serializer):
    body = serializers.CharField(max_length=MAX_FREE_TEXT_LENGTH)


class ReplyCreateSerializer(ReplyTextSerializer):
    parent = serializers.IntegerField(min_value=1, required=False, allow_null=True)


class TopicModerationSerializer(serializers.Serializer):
    category = serializers.ChoiceField(choices=CommunityTopic.CATEGORY_CHOICES, required=False)
    status = serializers.ChoiceField(choices=CommunityTopic.STATUS_CHOICES, required=False)
    status_reason = serializers.CharField(
        max_length=CommunityTopic.STATUS_REASON_MAX_LENGTH, required=False, allow_blank=True,
    )
    status_related_topic = serializers.IntegerField(min_value=1, required=False, allow_null=True)
    github_issue_number = serializers.IntegerField(
        min_value=1, max_value=2_147_483_647, required=False, allow_null=True,
    )
    is_locked = serializers.BooleanField(required=False)

    def validate_status_reason(self, value: str) -> str:
        if _LINK_IN_TEXT.search(value):
            raise serializers.ValidationError(
                'The reason must not contain links; link a topic or a GitHub issue instead.',
                code='links_not_allowed',
            )
        return value


class TopicListQuerySerializer(serializers.Serializer):
    category = serializers.ListField(
        child=serializers.ChoiceField(choices=CommunityTopic.CATEGORY_CHOICES), default=list,
    )
    status = serializers.ListField(
        child=serializers.ChoiceField(choices=CommunityTopic.STATUS_CHOICES), default=list,
    )
    q = serializers.CharField(max_length=SEARCH_MAX_LENGTH, default='', allow_blank=True)
    sort = serializers.ChoiceField(choices=[SORT_ACTIVITY, SORT_VOTES], default=SORT_ACTIVITY)


class SimilarTopicsQuerySerializer(serializers.Serializer):
    title = serializers.CharField(max_length=CommunityTopic.TITLE_MAX_LENGTH, allow_blank=True)


class SimilarTopicSerializer(serializers.ModelSerializer):
    vote_count = serializers.IntegerField(read_only=True)
    reply_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = CommunityTopic
        fields = ['id', 'title', 'category', 'status', 'vote_count', 'reply_count']
        read_only_fields = fields


class _ViewerSerializer(serializers.ModelSerializer):
    """Expects the :class:`BoardViewer` of the request as ``context['viewer']``."""

    @property
    def viewer(self) -> BoardViewer:
        return self.context['viewer']

    def get_is_own(self, obj: Any) -> bool:
        return self.viewer.is_author_of(obj)

    def get_is_edited(self, obj: Any) -> bool:
        return bool(obj.edited_at and not obj.deleted_at)

    def get_can_edit(self, obj: Any) -> bool:
        return self.viewer.may_write and self.viewer.is_author_of(obj) and not obj.deleted_at


class TopicListSerializer(_ViewerSerializer):
    """One row of the overview; the text is cut to an excerpt."""

    excerpt = serializers.SerializerMethodField()
    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()
    is_own = serializers.SerializerMethodField()
    is_edited = serializers.SerializerMethodField()
    last_activity_at = serializers.DateTimeField(read_only=True)
    reply_count = serializers.IntegerField(read_only=True)
    vote_count = serializers.IntegerField(read_only=True)
    has_voted = serializers.BooleanField(read_only=True)
    can_vote = serializers.SerializerMethodField()

    class Meta:
        model = CommunityTopic
        fields = [
            'id', 'title', 'excerpt', 'category', 'status', 'is_locked',
            'created_by_label', 'created_by_anonymous_number', 'is_own', 'is_edited',
            'created_at', 'last_activity_at', 'reply_count', 'vote_count', 'has_voted',
            'can_vote',
        ]
        read_only_fields = fields

    def get_excerpt(self, obj: CommunityTopic) -> str:
        return Truncator(' '.join(obj.body.split())).chars(EXCERPT_LENGTH)

    def get_created_by_label(self, obj: CommunityTopic) -> str:
        return get_public_user_label(obj.created_by)

    def get_created_by_anonymous_number(self, obj: CommunityTopic) -> int | None:
        # The starter is always the first participant of their own topic.
        if obj.created_by is None or get_public_user_label(obj.created_by):
            return None
        return 1

    def get_can_vote(self, obj: CommunityTopic) -> bool:
        return self.viewer.may_write and obj.allows_votes


class TopicDetailSerializer(TopicListSerializer):
    status_related_topic = serializers.SerializerMethodField()
    github_issue_url = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()
    can_delete = serializers.SerializerMethodField()
    delete_blocked_reason = serializers.SerializerMethodField()
    can_reply = serializers.SerializerMethodField()
    can_moderate = serializers.SerializerMethodField()

    class Meta(TopicListSerializer.Meta):
        fields = [
            *(name for name in TopicListSerializer.Meta.fields if name != 'excerpt'),
            'body', 'status_reason', 'status_related_topic', 'status_changed_at',
            'github_issue_url', 'can_edit', 'can_delete', 'delete_blocked_reason', 'can_reply',
            'can_moderate',
        ]
        read_only_fields = fields

    # DRF collects declared fields through inheritance; the detail has the full body instead.
    excerpt = None

    def get_status_related_topic(self, obj: CommunityTopic) -> dict[str, Any] | None:
        related = obj.status_related_topic
        # The linked topic may have been removed since; then its title is private again.
        if related is None or related.deleted_at:
            return None
        return {'id': related.pk, 'title': related.title}

    def get_github_issue_url(self, obj: CommunityTopic) -> str | None:
        if obj.github_issue_number is None:
            return None
        return GITHUB_ISSUE_URL.format(number=obj.github_issue_number)

    def _own_deletion_allowed(self, obj: CommunityTopic) -> bool:
        return self.viewer.may_delete and self.viewer.is_author_of(obj)

    def get_can_delete(self, obj: CommunityTopic) -> bool:
        return self._own_deletion_allowed(obj) and obj.reply_count == 0

    def get_delete_blocked_reason(self, obj: CommunityTopic) -> str | None:
        blocked = self._own_deletion_allowed(obj) and obj.reply_count > 0
        return 'visible_replies' if blocked else None

    def get_can_reply(self, obj: CommunityTopic) -> bool:
        return self.viewer.may_write and not obj.is_locked

    def get_can_moderate(self, obj: CommunityTopic) -> bool:
        return self.viewer.is_moderator


class ReplySerializer(_ViewerSerializer):
    """Also expects ``topic`` and its ``anonymous_numbers`` in the context."""

    body = serializers.SerializerMethodField()
    created_by_label = serializers.SerializerMethodField()
    created_by_anonymous_number = serializers.SerializerMethodField()
    is_own = serializers.SerializerMethodField()
    is_topic_starter = serializers.SerializerMethodField()
    is_edited = serializers.SerializerMethodField()
    deletion_kind = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()
    can_delete = serializers.SerializerMethodField()
    can_moderate = serializers.SerializerMethodField()

    class Meta:
        model = CommunityReply
        fields = [
            'id', 'topic', 'parent', 'body', 'created_by_label', 'created_by_anonymous_number',
            'is_own', 'is_topic_starter', 'created_at', 'is_edited', 'deleted_at',
            'deletion_kind', 'can_edit', 'can_delete', 'can_moderate',
        ]
        read_only_fields = fields

    def get_body(self, obj: CommunityReply) -> str:
        # A moderation removal keeps the original text in the database only.
        return '' if obj.deleted_at else obj.body

    def get_created_by_label(self, obj: CommunityReply) -> str:
        return '' if obj.deleted_at else get_public_user_label(obj.created_by)

    def get_created_by_anonymous_number(self, obj: CommunityReply) -> int | None:
        if obj.deleted_at:
            return None
        return self.context['anonymous_numbers'].get(obj.created_by_id)

    def get_is_topic_starter(self, obj: CommunityReply) -> bool:
        starter_id = self.context['topic'].created_by_id
        return not obj.deleted_at and starter_id is not None and obj.created_by_id == starter_id

    def get_deletion_kind(self, obj: CommunityReply) -> str | None:
        return deletion_kind(obj)

    def get_can_delete(self, obj: CommunityReply) -> bool:
        return self.viewer.may_delete and self.viewer.is_author_of(obj) and not obj.deleted_at

    def get_can_moderate(self, obj: CommunityReply) -> bool:
        return (
            self.viewer.is_moderator and not obj.deleted_at and not self.viewer.is_author_of(obj)
        )
