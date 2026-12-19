"""Creation and bulk-update helpers for in-app notifications.

Producers call :func:`create_notification` instead of writing ``Notification``
rows directly, so the "never notify an inactive/missing recipient" rule and the
context/target shape stay in one place.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from datetime import datetime
from typing import Any

from django.contrib.auth.models import AbstractBaseUser
from django.db.models import Q
from django.utils import timezone

from .models import Notification
from .realtime import schedule_delayed_notification_update, schedule_notification_update

NotificationContextEnricher = Callable[
    [Sequence[Notification], str],
    Mapping[int, dict[str, Any]],
]
_CONTEXT_ENRICHERS: list[NotificationContextEnricher] = []


def register_notification_context_enricher(enricher: NotificationContextEnricher) -> None:
    """Register a domain callback that enriches notification ``context`` at read time."""
    if enricher not in _CONTEXT_ENRICHERS:
        _CONTEXT_ENRICHERS.append(enricher)


def resolve_notification_contexts(
    notifications: Sequence[Notification],
    language_code: str,
) -> dict[int, dict[str, Any]]:
    """Return per-notification context overrides localized for ``language_code``."""
    if not notifications or not _CONTEXT_ENRICHERS:
        return {}
    resolved: dict[int, dict[str, Any]] = {}
    for enricher in _CONTEXT_ENRICHERS:
        for notification_id, updates in enricher(notifications, language_code).items():
            existing = resolved.get(notification_id)
            resolved[notification_id] = (
                {**existing, **updates} if existing is not None else dict(updates)
            )
    return resolved


def visible_notifications_query(now: datetime | None = None) -> Q:
    """Filter to notifications that are already visible to their recipient (#2380)."""
    cutoff = now or timezone.now()
    return Q(visible_at__isnull=True) | Q(visible_at__lte=cutoff)


def create_notification(
    *,
    recipient: AbstractBaseUser | None,
    notification_type: str,
    message: str,
    context: dict[str, Any] | None = None,
    target_type: str = '',
    target_id: int | None = None,
    visible_at: datetime | None = None,
) -> Notification | None:
    """Store one notification, or return ``None`` when there is nobody to notify.

    ``message`` is the English fallback text (admin/API); the UI renders
    ``notification_type`` + ``context`` through its own translations.
    ``visible_at`` optionally holds a notification until a future time (for
    example, while a moderation rejection can still be undone).
    """
    if recipient is None or not getattr(recipient, 'is_active', True):
        return None
    notification = Notification.objects.create(
        recipient=recipient,
        notification_type=notification_type,
        message=message,
        context=context or {},
        target_type=target_type,
        target_id=target_id,
        visible_at=visible_at,
    )
    if visible_at is not None and visible_at > timezone.now():
        schedule_delayed_notification_update(recipient.pk, notification.pk, visible_at)
    return notification


def mark_all_notifications_read(recipient: AbstractBaseUser) -> int:
    """Mark every currently visible unread notification of ``recipient`` as read in one UPDATE.

    Covers exactly the rows the unread badge counts, so the badge drops to zero
    afterwards without touching delayed notifications that are not yet visible.
    Idempotent: a second call finds nothing left and returns ``0``.
    A queryset ``update()`` fires no ``post_save``, so the recipient's other
    open tabs are invalidated here — once, and only when something changed.
    """
    updated = (
        Notification.objects
        .filter(recipient=recipient, is_read=False)
        .filter(visible_notifications_query())
        .update(is_read=True)
    )
    if updated:
        schedule_notification_update(recipient.pk, None)
    return updated
