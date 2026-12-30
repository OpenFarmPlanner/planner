"""Writes of the community board.

Every write on a topic locks its row first, so a reply, a vote, a deletion and a
moderation decision on the same topic are applied one after the other.
"""
from __future__ import annotations

import logging
from typing import Any

from django.db import transaction
from django.http import Http404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import APIException

from community.models import CommunityReply, CommunityTopic, CommunityVote
from community.notifications import (
    delete_notifications_of_topic,
    notify_author_of_reply,
    notify_moderators_of_topic,
    notify_of_status,
)
from community.permissions import is_community_moderator
from farm.services.public_discussions import (
    delete_comment_by_author,
    remove_comment_by_moderation,
)
from farm.utils import normalize_search_text

logger = logging.getLogger(__name__)


class CommunityBoardError(APIException):
    """A refused write in the API's machine-code plus detail shape."""

    def __init__(
        self, code: str, detail: str, status_code: int = status.HTTP_409_CONFLICT, *,
        field: str | None = None,
    ) -> None:
        super().__init__(detail, code)
        self.status_code = status_code
        self.detail = {
            'code': code, 'detail': detail, **({field: [detail]} if field else {}),
        }


def _invalid(code: str, detail: str, field: str) -> CommunityBoardError:
    return CommunityBoardError(code, detail, status.HTTP_400_BAD_REQUEST, field=field)


def _owner_required() -> CommunityBoardError:
    return CommunityBoardError(
        'post_owner_required', 'You may only change your own posts.', status.HTTP_403_FORBIDDEN,
    )


def _lock_topic(topic_id: int) -> CommunityTopic:
    topic = (
        CommunityTopic.objects.select_for_update()
        .filter(pk=topic_id, deleted_at__isnull=True).first()
    )
    if topic is None:
        raise Http404
    return topic


def _lock_reply(reply_id: int) -> CommunityReply:
    reply = (
        CommunityReply.objects.select_for_update(of=('self',))
        .filter(pk=reply_id, topic__deleted_at__isnull=True).first()
    )
    if reply is None:
        raise Http404
    return reply


def _set_text(topic: CommunityTopic, *, title: str, body: str) -> None:
    topic.title = title
    topic.body = body
    topic.search_title = normalize_search_text(title)
    topic.search_body = normalize_search_text(body)


@transaction.atomic
def create_topic(*, author: Any, title: str, body: str, category: str) -> CommunityTopic:
    topic = CommunityTopic(
        category=category,
        status=CommunityTopic.CATEGORY_STATUSES[category][0],
        created_by=author,
    )
    _set_text(topic, title=title, body=body)
    topic.save()
    notify_moderators_of_topic(topic)
    return topic


@transaction.atomic
def edit_topic(topic_id: int, *, user: Any, changes: dict[str, str]) -> None:
    topic = _lock_topic(topic_id)
    if topic.created_by_id != user.pk:
        raise _owner_required()
    title, body = changes.get('title', topic.title), changes.get('body', topic.body)
    if (title, body) == (topic.title, topic.body):
        return
    _set_text(topic, title=title, body=body)
    topic.edited_at = timezone.now()
    topic.save(update_fields=[
        'title', 'body', 'search_title', 'search_body', 'edited_at', 'updated_at',
    ])


@transaction.atomic
def delete_topic(topic_id: int, *, user: Any) -> None:
    """Take a topic off the board: by its author without visible replies, or by a moderator.

    The author's deletion also erases the text and the votes. A moderation
    removal keeps both in the database for review.
    """
    topic = _lock_topic(topic_id)
    if topic.created_by_id == user.pk:
        if topic.replies.filter(deleted_at__isnull=True).exists():
            raise CommunityBoardError(
                'visible_replies_exist',
                'The topic cannot be deleted while visible replies exist.',
            )
        delete_comment_by_author(
            topic, cleared_fields=('title', 'body', 'search_title', 'search_body'),
        )
        topic.votes.all().delete()
    elif is_community_moderator(user):
        remove_comment_by_moderation(topic, user)
        _log_moderation('removed_topic', topic.pk, user)
    else:
        raise _owner_required()
    delete_notifications_of_topic(topic)


@transaction.atomic
def create_reply(
    topic_id: int, *, author: Any, body: str, parent_id: int | None = None,
) -> CommunityReply:
    topic = _lock_topic(topic_id)
    if topic.is_locked:
        raise CommunityBoardError('topic_locked', 'This topic is locked against new replies.')
    # A reply of another topic is answered like one that does not exist.
    if parent_id is not None and not topic.replies.filter(pk=parent_id).exists():
        raise _invalid('parent_reply_not_found', 'The parent reply does not exist.', 'parent')
    reply = topic.replies.create(parent_id=parent_id, body=body, created_by=author)
    notify_author_of_reply(topic, sender_id=author.pk)
    return reply


@transaction.atomic
def edit_reply(reply_id: int, *, user: Any, body: str) -> CommunityReply:
    reply = _lock_reply(reply_id)
    if reply.created_by_id != user.pk:
        raise _owner_required()
    if reply.deleted_at:
        raise CommunityBoardError(
            'deleted_post_not_editable', 'Deleted posts cannot be edited.',
        )
    if body != reply.body:
        reply.body = body
        reply.edited_at = timezone.now()
        reply.save(update_fields=['body', 'edited_at', 'updated_at'])
    return reply


@transaction.atomic
def delete_reply(reply_id: int, *, user: Any) -> None:
    reply = _lock_reply(reply_id)
    if reply.created_by_id == user.pk:
        delete_comment_by_author(reply)
    elif is_community_moderator(user):
        remove_comment_by_moderation(reply, user)
        _log_moderation('removed_reply', reply.topic_id, user, reply_id=reply.pk)
    else:
        raise _owner_required()


@transaction.atomic
def add_vote(topic_id: int, *, user: Any) -> None:
    """Idempotent; the unique constraint decides if the lock is ever bypassed."""
    topic = _lock_topic(topic_id)
    if not topic.allows_votes:
        raise CommunityBoardError(
            'voting_not_available', 'Topics in this category cannot be voted for.',
        )
    CommunityVote.objects.get_or_create(topic=topic, user=user)


@transaction.atomic
def withdraw_vote(topic_id: int, *, user: Any) -> None:
    topic = _lock_topic(topic_id)
    topic.votes.filter(user=user).delete()


@transaction.atomic
def moderate_topic(topic_id: int, *, moderator: Any, changes: dict[str, Any]) -> None:
    """Change category, status with its reason, GitHub link and reply lock.

    A new category without an explicit status starts at that category's initial
    status, because the old value usually does not exist there.
    """
    if not is_community_moderator(moderator):
        raise CommunityBoardError(
            'community_moderator_required', 'Community moderator privileges are required.',
            status.HTTP_403_FORBIDDEN,
        )
    topic = _lock_topic(topic_id)
    previous_status = topic.status
    _apply_status(topic, changes)
    for name in ('github_issue_number', 'is_locked'):
        if name in changes:
            setattr(topic, name, changes[name])
    if topic.status != previous_status:
        topic.status_changed_at = timezone.now()
    topic.save()
    _log_moderation('changed_topic', topic.pk, moderator, fields=sorted(changes))
    if topic.status != previous_status:
        notify_of_status(topic, actor_id=moderator.pk)


def _apply_status(topic: CommunityTopic, changes: dict[str, Any]) -> None:
    category = changes.get('category', topic.category)
    allowed = CommunityTopic.CATEGORY_STATUSES[category]
    fallback = topic.status if category == topic.category else allowed[0]
    new_status = changes.get('status', fallback)
    if new_status not in allowed:
        raise _invalid(
            'status_not_in_category', 'This status does not exist in the category.', 'status',
        )
    topic.category, topic.status = category, new_status
    if new_status in CommunityTopic.REASON_STATUSES:
        _apply_reason(topic, changes)
        return
    if changes.get('status_reason') or changes.get('status_related_topic'):
        raise _invalid(
            'status_reason_not_applicable', 'This status takes no reason.', 'status_reason',
        )
    topic.status_reason, topic.status_related_topic = '', None


def _apply_reason(topic: CommunityTopic, changes: dict[str, Any]) -> None:
    topic.status_reason = changes.get('status_reason', topic.status_reason)
    if not topic.status_reason:
        raise _invalid(
            'status_reason_required', 'This status needs a public reason.', 'status_reason',
        )
    if 'status_related_topic' not in changes:
        return
    related_id = changes['status_related_topic']
    related = None
    if related_id is not None:
        related = (
            CommunityTopic.objects.filter(pk=related_id, deleted_at__isnull=True)
            .exclude(pk=topic.pk).first()
        )
        if related is None:
            raise _invalid(
                'related_topic_not_found', 'The linked topic does not exist.',
                'status_related_topic',
            )
    topic.status_related_topic = related


def _log_moderation(action: str, topic_id: int, moderator: Any, **details: Any) -> None:
    logger.info('Community board moderation', extra={
        'community_moderation_event': action,
        'community_topic_id': topic_id,
        'user_id': moderator.pk,
        **details,
    })
