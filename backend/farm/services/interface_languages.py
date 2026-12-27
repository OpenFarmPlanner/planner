"""Aggregated interface-language counts for the superuser usage dashboard (#3157)."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime

from django.db.models import Count, Value
from django.db.models.functions import Coalesce
from django.utils import translation
from django.utils.translation import gettext as _

from config.languages import SUPPORTED_LANGUAGE_CODES, UI_LANGUAGE_AUTO, normalize_language_tag
from farm.services.activity_trends import active_user_days_in_window
from farm.services.engagement_dashboard import Share, usage_users


@dataclass(frozen=True)
class LanguageUsageRow:
    """One row in the interface-language breakdown table."""

    code: str
    label: str
    users: Share
    active_users: int | None


@dataclass(frozen=True)
class InterfaceLanguageUsage:
    """Aggregated interface-language breakdown across registered and active users."""

    days: int
    rows: tuple[LanguageUsageRow, ...]
    automatic: LanguageUsageRow
    total: LanguageUsageRow
    summary: str


def _bucket_key(raw: str | None) -> str:
    """Map a stored UI language preference to a supported code or ``auto``."""
    return normalize_language_tag(raw) or UI_LANGUAGE_AUTO


def _language_label(code: str) -> str:
    """Return the language name localized to the active Django admin language."""
    try:
        return str(translation.get_language_info(code)['name_translated'])
    except KeyError:
        return code


def _count_users_by_language(*, include_hidden: bool) -> Counter[str]:
    counts: Counter[str] = Counter()
    grouped = (
        usage_users(include_hidden=include_hidden)
        .order_by()
        .annotate(lang_key=Coalesce('project_settings__ui_language', Value(UI_LANGUAGE_AUTO)))
        .values('lang_key')
        .annotate(total=Count('pk'))
    )
    for entry in grouped:
        counts[_bucket_key(entry['lang_key'])] += entry['total']
    return counts


def _count_active_users_by_language(
    now: datetime,
    *,
    days: int,
    excluded_project_ids: set[int],
    coverage_started_at: datetime | None,
) -> Counter[str] | None:
    activity = active_user_days_in_window(
        now,
        days=days,
        excluded_project_ids=excluded_project_ids,
        coverage_started_at=coverage_started_at,
    )
    if activity is None:
        return None
    counts: Counter[str] = Counter()
    grouped = (
        activity.order_by()
        .annotate(
            lang_key=Coalesce('user__project_settings__ui_language', Value(UI_LANGUAGE_AUTO)),
        )
        .values('lang_key')
        .annotate(users=Count('user_id', distinct=True))
    )
    for entry in grouped:
        counts[_bucket_key(entry['lang_key'])] += entry['users']
    return counts


def build_interface_language_usage(
    now: datetime,
    *,
    days: int,
    include_hidden: bool,
    excluded_project_ids: set[int],
    coverage_started_at: datetime | None,
) -> InterfaceLanguageUsage:
    """Build aggregated user and active-user counts per configured interface language."""
    user_counts = _count_users_by_language(include_hidden=include_hidden)
    active_counts = _count_active_users_by_language(
        now,
        days=days,
        excluded_project_ids=excluded_project_ids,
        coverage_started_at=coverage_started_at,
    )
    total_users = sum(user_counts.values())

    language_rows = tuple(
        sorted(
            (
                LanguageUsageRow(
                    code=code,
                    label=_language_label(code),
                    users=Share(count=user_counts.get(code, 0), total=total_users),
                    active_users=active_counts.get(code, 0) if active_counts is not None else None,
                )
                for code in SUPPORTED_LANGUAGE_CODES
            ),
            key=lambda row: (-row.users.count, row.label.casefold()),
        ),
    )
    automatic = LanguageUsageRow(
        code=UI_LANGUAGE_AUTO,
        label=_('Automatisch (Browsersprache)'),
        users=Share(count=user_counts.get(UI_LANGUAGE_AUTO, 0), total=total_users),
        active_users=active_counts.get(UI_LANGUAGE_AUTO, 0) if active_counts is not None else None,
    )
    total = LanguageUsageRow(
        code='total',
        label=_('Gesamt'),
        users=Share(count=total_users, total=total_users),
        active_users=sum(active_counts.values()) if active_counts is not None else None,
    )

    summary_parts = [
        f'{row.label} {row.users.count}' for row in language_rows if row.users.count > 0
    ][:3]
    summary_parts.append(f"{_('Automatisch')} {automatic.users.count}")
    return InterfaceLanguageUsage(
        days=days,
        rows=language_rows,
        automatic=automatic,
        total=total,
        summary=' · '.join(summary_parts),
    )
