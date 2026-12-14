"""One-time privacy information notice for existing accounts (#2528).

The notice only informs: closing it never creates a ``DocumentConsent`` and
never limits access to the application. Only the ID of the newest closed
notice is stored on the account's settings row.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction

from .demo_access import is_active_guest_demo_user
from .models import UserProjectSettings

User = get_user_model()

# Identifies the notice about trust and moderation data in the crop library.
# A later, different notice gets its own ID and its own copy.
TRUST_MODERATION_NOTICE_ID = 'trust-moderation-2026-12'


@dataclass(frozen=True)
class PolicyNotice:
    """A privacy information notice and the date its changes apply from."""

    id: str
    effective_date: date


def current_policy_notice() -> PolicyNotice | None:
    """Return the notice to deliver, or ``None`` while no effective date is configured.

    :return: The notice with the configured effective date; ``None`` when
        ``PRIVACY_TRUST_NOTICE_EFFECTIVE_DATE`` is empty or not an ISO date.
    """
    raw = settings.PRIVACY_TRUST_NOTICE_EFFECTIVE_DATE
    if not raw:
        return None
    try:
        return PolicyNotice(id=TRUST_MODERATION_NOTICE_ID, effective_date=date.fromisoformat(raw))
    except ValueError:
        return None


def pending_policy_notice(user: User) -> PolicyNotice | None:
    """Return the notice this account still has to be shown, if any.

    Accounts created on or after the effective date received the information
    when they registered and are not shown the notice again.

    :param user: The signed-in account.
    :return: The unclosed notice for an affected existing account, else ``None``.
    """
    notice = current_policy_notice()
    if notice is None or not user.is_authenticated:
        return None
    if user.date_joined >= datetime.combine(notice.effective_date, time.min, tzinfo=UTC):
        return None
    row = getattr(user, 'project_settings', None)
    if row is not None and row.dismissed_policy_notice == notice.id:
        return None
    return None if is_active_guest_demo_user(user) else notice


@transaction.atomic
def dismiss_policy_notice(user: User, notice_id: str) -> None:
    """Remember that the account closed the notice; idempotent, never a consent.

    :param user: The signed-in account.
    :param notice_id: ID of the notice the user closed.
    """
    row, _created = UserProjectSettings.objects.select_for_update().get_or_create(user=user)
    if row.dismissed_policy_notice != notice_id:
        row.dismissed_policy_notice = notice_id
        row.save(update_fields=['dismissed_policy_notice', 'updated_at'])
