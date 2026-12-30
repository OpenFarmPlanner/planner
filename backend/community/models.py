"""The public community board: topics, replies and votes (#2930).

Everything here is publicly readable. The rows keep the author's account only
for ownership, notifications and the personal data export; no serializer may
expose it. See docs/community-board.md.
"""
from __future__ import annotations

from django.conf import settings
from django.db import models
from django.db.models import Q


class CommunityTopic(models.Model):
    """One public bug report, idea or question."""

    CATEGORY_BUG = 'bug'
    CATEGORY_IDEA = 'idea'
    CATEGORY_QUESTION = 'question'
    CATEGORY_CHOICES = [
        (CATEGORY_BUG, 'Bug'),
        (CATEGORY_IDEA, 'Idea'),
        (CATEGORY_QUESTION, 'Question'),
    ]

    STATUS_REPORTED = 'reported'
    STATUS_CONFIRMED = 'confirmed'
    STATUS_FIXED = 'fixed'
    STATUS_CLOSED = 'closed'
    STATUS_OPEN = 'open'
    STATUS_PLANNED = 'planned'
    STATUS_IMPLEMENTED = 'implemented'
    STATUS_NOT_PLANNED = 'not_planned'
    STATUS_ANSWERED = 'answered'
    STATUS_CHOICES = [
        (STATUS_REPORTED, 'Reported'),
        (STATUS_CONFIRMED, 'Confirmed'),
        (STATUS_FIXED, 'Fixed'),
        (STATUS_CLOSED, 'Closed'),
        (STATUS_OPEN, 'Open'),
        (STATUS_PLANNED, 'Planned'),
        (STATUS_IMPLEMENTED, 'Implemented'),
        (STATUS_NOT_PLANNED, 'Not planned'),
        (STATUS_ANSWERED, 'Answered'),
    ]

    # The first status of each category is the one a new topic starts with.
    CATEGORY_STATUSES: dict[str, tuple[str, ...]] = {
        CATEGORY_BUG: (STATUS_REPORTED, STATUS_CONFIRMED, STATUS_FIXED, STATUS_CLOSED),
        CATEGORY_IDEA: (STATUS_OPEN, STATUS_PLANNED, STATUS_IMPLEMENTED, STATUS_NOT_PLANNED),
        CATEGORY_QUESTION: (STATUS_OPEN, STATUS_ANSWERED),
    }
    VOTING_CATEGORIES = frozenset({CATEGORY_BUG, CATEGORY_IDEA})
    REASON_STATUSES = frozenset({STATUS_CLOSED, STATUS_NOT_PLANNED})

    TITLE_MAX_LENGTH = 240
    STATUS_REASON_MAX_LENGTH = 500

    # Blank only after the author deleted the topic.
    title = models.CharField(max_length=TITLE_MAX_LENGTH, blank=True)
    body = models.TextField(blank=True)
    category = models.CharField(max_length=20, choices=CATEGORY_CHOICES)
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        help_text='"fixed" and "implemented" mean available in production, not merged.',
    )
    status_reason = models.CharField(
        max_length=STATUS_REASON_MAX_LENGTH,
        blank=True,
        help_text='Public plain-text reason; required for "closed" and "not_planned" only.',
    )
    status_related_topic = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text='Topic the public reason links to, for example the original of a duplicate.',
    )
    status_changed_at = models.DateTimeField(null=True, blank=True)
    github_issue_number = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Issue in the public planner repository, linked by hand by a moderator.',
    )
    is_locked = models.BooleanField(default=False, help_text='No new replies while locked.')
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='community_topics',
    )
    # ``title`` and ``body`` folded by ``normalize_search_text`` (docs/search.md).
    search_title = models.TextField(blank=True, editable=False)
    search_body = models.TextField(blank=True, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='deleted_community_topics',
    )

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [models.Index(fields=['category', 'status'])]
        permissions = [('moderate_community', 'Can moderate the community board')]
        constraints = [
            models.CheckConstraint(
                name='community_topic_status_fits_category',
                condition=(
                    Q(category='bug', status__in=['reported', 'confirmed', 'fixed', 'closed'])
                    | Q(
                        category='idea',
                        status__in=['open', 'planned', 'implemented', 'not_planned'],
                    )
                    | Q(category='question', status__in=['open', 'answered'])
                ),
            ),
        ]

    def __str__(self) -> str:
        return f'Community topic {self.pk}'

    @property
    def allows_votes(self) -> bool:
        return self.category in self.VOTING_CATEGORIES


class CommunityReply(models.Model):
    """A reply to a topic, optionally to another reply of the same topic."""

    topic = models.ForeignKey(CommunityTopic, on_delete=models.CASCADE, related_name='replies')
    parent = models.ForeignKey(
        'self', null=True, blank=True, on_delete=models.SET_NULL, related_name='children',
    )
    body = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='community_replies',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='deleted_community_replies',
    )

    class Meta:
        ordering = ['created_at', 'id']
        verbose_name_plural = 'community replies'
        indexes = [models.Index(fields=['topic', 'created_at'])]

    def __str__(self) -> str:
        return f'Community reply {self.pk}'


class CommunityVote(models.Model):
    """One account's vote for one topic. Who voted never leaves the server."""

    topic = models.ForeignKey(CommunityTopic, on_delete=models.CASCADE, related_name='votes')
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='community_votes',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['topic', 'user'], name='unique_community_vote_per_topic_and_user',
            ),
        ]

    def __str__(self) -> str:
        return f'Community vote {self.pk}'
