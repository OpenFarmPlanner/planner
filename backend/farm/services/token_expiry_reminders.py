"""In-app expiry reminders for project API tokens (#3161).

Called once daily from ``cleanup_history``. Sends at most one notification to
the owner of each active, unrevoked project API token whose expiry is within
seven days, excluding tokens whose total lifetime is seven days or less.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from django.db import transaction
from django.db.models import DateTimeField, ExpressionWrapper, F
from django.utils import timezone

from farm.models.agent_api import TOKEN_EXPIRY_REMINDER_LEAD_DAYS, ProjectApiToken
from notifications.models import Notification
from notifications.services import create_notification


def send_token_expiry_reminders(now: datetime | None = None) -> int:
    """Create one in-app reminder per project API token expiring within seven days.

    Excludes revoked tokens, already-expired tokens, tokens without an expiry,
    inactive owners, tokens already reminded, and short-lived tokens whose total
    lifetime is seven whole days or less (``expires_at - created_at < 8 days``,
    matching the end-of-day date-picker convention in ``farm.models.agent_api``).

    Never places the token value, its hash, or its prefix into the notification
    or logs. Safe to run repeatedly, to catch up after missed runs, and across
    concurrent workers: each token is claimed atomically via
    ``expiry_reminder_sent_at``.

    :param now: Reference timestamp; defaults to ``timezone.now()``.
    :return: Number of reminder notifications created.
    """
    moment = now or timezone.now()
    lead = timedelta(days=TOKEN_EXPIRY_REMINDER_LEAD_DAYS)
    min_lifetime = timedelta(days=TOKEN_EXPIRY_REMINDER_LEAD_DAYS + 1)
    max_created_for_expiry = ExpressionWrapper(
        F('expires_at') - min_lifetime,
        output_field=DateTimeField(),
    )

    candidates = (
        ProjectApiToken.objects
        .filter(
            revoked_at__isnull=True,
            expires_at__isnull=False,
            expires_at__gt=moment,
            expires_at__lte=moment + lead,
            expiry_reminder_sent_at__isnull=True,
            user__is_active=True,
        )
        .exclude(created_at__gt=max_created_for_expiry)
        .select_related('user')
        .order_by('id')
    )

    sent = 0
    for token in candidates.iterator():
        with transaction.atomic():
            claimed = ProjectApiToken.objects.filter(
                pk=token.pk,
                expiry_reminder_sent_at__isnull=True,
                revoked_at__isnull=True,
                expires_at__gt=moment,
                user__is_active=True,
            ).update(expiry_reminder_sent_at=moment)
            if not claimed:
                continue
            expires_date = token.expires_at.astimezone(UTC).date().isoformat()
            notification = create_notification(
                recipient=token.user,
                notification_type=Notification.TYPE_API_TOKEN_EXPIRING,
                message=(
                    f'Your API token "{token.name}" expires on {expires_date}. '
                    'Create a new one in time if you still need it.'
                ),
                context={
                    'name': token.name,
                    'expires_at': token.expires_at.isoformat(),
                },
                target_type=Notification.TARGET_API_TOKENS,
                target_id=token.pk,
            )
            if notification is None:
                transaction.set_rollback(True)
                continue
            sent += 1
    return sent
