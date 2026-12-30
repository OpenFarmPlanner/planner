"""Soft deletion of public posts: crop discussions and the community board.

An author deletion clears the text. A moderation removal keeps the original
text in the database for later review; no serializer exposes the text of a
deleted post.
"""

from collections.abc import Iterable
from datetime import datetime
from typing import Any, Protocol

from django.utils import timezone


class DiscussionPost(Protocol):
    """The soft-deletion columns every public post model shares."""

    created_by_id: int | None
    deleted_at: datetime | None
    deleted_by_id: int | None

    def save(self, *, update_fields: Iterable[str]) -> None: ...


def delete_comment_by_author(
    comment: DiscussionPost, *, cleared_fields: tuple[str, ...] = ('body',),
) -> None:
    if comment.deleted_at:
        return
    for name in cleared_fields:
        setattr(comment, name, '')
    comment.deleted_at = timezone.now()
    comment.deleted_by_id = comment.created_by_id
    comment.save(update_fields=[*cleared_fields, 'deleted_at', 'deleted_by', 'updated_at'])


def remove_comment_by_moderation(comment: DiscussionPost, moderator: Any) -> None:
    if comment.deleted_at:
        return
    comment.deleted_at = timezone.now()
    comment.deleted_by_id = moderator.pk
    comment.save(update_fields=['deleted_at', 'deleted_by', 'updated_at'])


def deletion_kind(comment: DiscussionPost) -> str | None:
    """Who took the post down; ``unknown`` once that account no longer exists."""
    if not comment.deleted_at:
        return None
    if comment.deleted_by_id is None:
        return 'unknown'
    return 'author' if comment.deleted_by_id == comment.created_by_id else 'moderator'
