"""An actual date records what happened, so it cannot lie in the future (#3205)."""

from datetime import date, timedelta, timezone

from django.utils import timezone as django_timezone

FUTURE_ACTUAL_DATE_CODE = 'actual_date_in_future'
FUTURE_ACTUAL_DATE_MESSAGE = 'An actual date cannot lie in the future.'

# The user's calendar day can be ahead of the server's, at most by the offset of
# the furthest time zone, so only a date nobody has reached yet is refused.
_FURTHEST_TIME_ZONE = timezone(timedelta(hours=14))


def latest_actual_date() -> date:
    """The current date in the time zone furthest ahead (UTC+14)."""
    return django_timezone.now().astimezone(_FURTHEST_TIME_ZONE).date()


def is_future_actual_date(value: date | None) -> bool:
    """Whether ``value`` is later than every user's today.

    Callers let a stored value repeated unchanged pass.
    """
    return value is not None and value > latest_actual_date()
