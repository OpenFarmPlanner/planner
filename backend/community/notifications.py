"""In-app notifications of the community board (docs/community-board.md).

They name no person. The topic's title is resolved when the list is read, so an
edited title is current and no copy outlives a deleted topic.
"""
from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from django.contrib.auth import get_user_model
from django.utils import timezone

from community.models import CommunityTopic
from community.permissions import community_moderators
from notifications.models import Notification
from notifications.services import create_notification

# The outcomes a voter is told about; every other status only concerns the author.
VOTER_STATUSES = frozenset({
    CommunityTopic.STATUS_FIXED,
    CommunityTopic.STATUS_IMPLEMENTED,
    CommunityTopic.STATUS_CLOSED,
    CommunityTopic.STATUS_NOT_PLANNED,
})


def resolve_topic_titles(
    notifications: Sequence[Notification], language_code: str,
) -> dict[int, dict[str, Any]]:
    """Context enricher: the current title for each notification about a topic."""
    topic_of = {
        notification.pk: notification.target_id
        for notification in notifications
        if notification.target_type == Notification.TARGET_COMMUNITY_TOPIC
    }
    if not topic_of:
        return {}
    titles = dict(
        CommunityTopic.objects.filter(pk__in=set(topic_of.values()), deleted_at__isnull=True)
        .values_list('pk', 'title')
    )
    return {
        notification_id: {'title': titles.get(topic_id, '')}
        for notification_id, topic_id in topic_of.items()
    }


def _notify(recipient: Any, topic: CommunityTopic, notification_type: str, message: str,
            context: dict[str, str] | None = None) -> None:
    create_notification(
        recipient=recipient,
        notification_type=notification_type,
        message=message,
        context=context,
        target_type=Notification.TARGET_COMMUNITY_TOPIC,
        target_id=topic.pk,
    )


def notify_moderators_of_topic(topic: CommunityTopic) -> None:
    for moderator in community_moderators().exclude(pk=topic.created_by_id):
        _notify(
            moderator, topic, Notification.TYPE_COMMUNITY_TOPIC_CREATED,
            'There is a new topic on the community board.',
        )


def notify_author_of_reply(topic: CommunityTopic, *, sender_id: int) -> None:
    """At most one unread row per topic; a further reply moves it to the top."""
    if topic.created_by_id is None or topic.created_by_id == sender_id:
        return
    unread = Notification.objects.filter(
        recipient_id=topic.created_by_id,
        notification_type=Notification.TYPE_COMMUNITY_TOPIC_REPLY,
        target_type=Notification.TARGET_COMMUNITY_TOPIC,
        target_id=topic.pk,
        is_read=False,
    ).first()
    if unread is not None:
        unread.created_at = timezone.now()
        unread.save(update_fields=['created_at'])
        return
    _notify(
        topic.created_by, topic, Notification.TYPE_COMMUNITY_TOPIC_REPLY,
        'There is a new reply to your topic on the community board.',
    )


def notify_of_status(topic: CommunityTopic, *, actor_id: int) -> None:
    """Tell the author, and for a final outcome the voters; nobody twice, never the actor."""
    label = topic.get_status_display()
    context = {'status': topic.status}
    if topic.created_by_id is not None and topic.created_by_id != actor_id:
        _notify(
            topic.created_by, topic, Notification.TYPE_COMMUNITY_TOPIC_STATUS,
            f'The status of your topic on the community board is now "{label}".', context,
        )
    if topic.status not in VOTER_STATUSES or not topic.allows_votes:
        return
    voters = get_user_model().objects.filter(community_votes__topic=topic).exclude(
        pk__in=[pk for pk in (topic.created_by_id, actor_id) if pk is not None],
    )
    for voter in voters:
        _notify(
            voter, topic, Notification.TYPE_COMMUNITY_VOTED_TOPIC_STATUS,
            f'The status of a topic you voted for is now "{label}".', context,
        )


def delete_notifications_of_topic(topic: CommunityTopic) -> None:
    """A topic that is gone can neither be opened nor named any more."""
    Notification.objects.filter(
        target_type=Notification.TARGET_COMMUNITY_TOPIC, target_id=topic.pk,
    ).delete()
