"""What's New: the activated release notes as seen by one signed-in account.

An entry is *new* for an account when its environment activated it after the
account was created and the activation was not a historical baseline. The
full history's seen IDs and the automatic overview's presented IDs are kept
apart, so an overview never acknowledges the entries it left out. Every entry
and release summary is attributed to the publication that first activated it,
with that publication's identity, application version and activation date.
Entries for crop-library moderators are hidden from every other account.
Rules: docs/user-release-notes.md, "What's New in the app".
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from crops.permissions import is_public_library_moderator

from .account_hints import locked_hint_settings
from .models import (
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
    ReleaseNoteSummary,
    UserProjectSettings,
)
from .release_note_manifest import CATEGORIES, LANGUAGES, is_entry_id

SUMMARY_COOLDOWN = timedelta(days=7)
SUMMARY_LIMIT = 3
MAX_ACKNOWLEDGED_IDS = 1000


class WhatsNewAccountSerializer(serializers.Serializer):
    account = serializers.IntegerField(min_value=1)


class WhatsNewFeedQuerySerializer(WhatsNewAccountSerializer):
    language = serializers.ChoiceField(choices=LANGUAGES)


class WhatsNewEventSerializer(WhatsNewAccountSerializer):
    event = serializers.ChoiceField(choices=('seen', 'auto_show'))
    entries = serializers.ListField(
        child=serializers.CharField(max_length=80),
        required=False,
        max_length=MAX_ACKNOWLEDGED_IDS,
    )
    enabled = serializers.BooleanField(required=False)

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        if attrs['event'] == 'seen' and not attrs.get('entries'):
            raise serializers.ValidationError({'entries': 'List the entries that were displayed.'})
        if attrs['event'] == 'auto_show' and 'enabled' not in attrs:
            raise serializers.ValidationError(
                {'enabled': 'Choose whether updates are shown automatically.'}
            )
        if any(not is_entry_id(entry) for entry in attrs.get('entries', [])):
            raise serializers.ValidationError({'entries': 'Use release-note entry IDs only.'})
        return attrs


def require_account(user: AbstractBaseUser, account: int) -> None:
    if user.pk != account:
        raise PermissionDenied('This request belongs to a different account.')


@dataclass(frozen=True)
class AccountView:
    joined: datetime
    row: UserProjectSettings | None

    @property
    def acknowledged(self) -> set[str]:
        return (
            set(self.row.whats_new_seen) | set(self.row.whats_new_summarized) if self.row else set()
        )

    @property
    def auto_show(self) -> bool:
        return self.row.whats_new_auto_show if self.row else True

    @property
    def last_overview(self) -> datetime | None:
        return self.row.whats_new_summary_at if self.row else None

    def summary_presented(self, summary: ReleaseNoteSummary) -> bool:
        """True once the summary, or one it replaces, was shown in an automatic overview."""
        shown = set(self.row.whats_new_summaries_shown) if self.row else set()
        return bool({summary.summary_id, *summary.replaces} & shown)

    def is_new_publication(self, publication: ReleaseNotePublication) -> bool:
        return not publication.historical and publication.activated_at > self.joined

    def is_new(self, entry: ReleaseNoteEntry) -> bool:
        return entry.available and self.is_new_publication(entry.introduced_by)

    def is_unread(self, entry: ReleaseNoteEntry, acknowledged: set[str]) -> bool:
        return self.is_new(entry) and entry.entry_id not in acknowledged


def _environment() -> str:
    return settings.DEPLOYMENT_ENVIRONMENT


def _published() -> bool:
    return ReleaseNoteFeed.objects.filter(environment=_environment(), active__isnull=False).exists()


@dataclass(frozen=True)
class Content:
    """The release notes one account may see in this environment."""

    entries: list[ReleaseNoteEntry]
    summaries: list[ReleaseNoteSummary]


def _content(user: AbstractBaseUser) -> Content:
    rows = list(
        ReleaseNoteEntry.objects.filter(environment=_environment()).select_related(
            'introduced_by'
        )
    )
    if any(row.audience for row in rows) and not is_public_library_moderator(user):
        rows = [row for row in rows if not row.audience]
    summaries = ReleaseNoteSummary.objects.filter(
        environment=_environment(), available=True
    ).select_related('introduced_by')
    return Content(
        entries=[row for row in rows if row.available or not row.superseded_by],
        summaries=list(summaries),
    )


def _account_view(user: AbstractBaseUser, row: UserProjectSettings | None) -> AccountView:
    return AccountView(joined=user.date_joined, row=row)


def _natural_key(value: str) -> tuple[str | int, ...]:
    """Digit runs compare as numbers, so ``release-1-100-0`` sorts after ``release-1-99-0``."""
    return tuple(
        int(part) if index % 2 else part
        for index, part in enumerate(re.split(r'(\d+)', value))
    )


def _summary_order(summary: ReleaseNoteSummary) -> tuple[datetime, tuple[str | int, ...]]:
    return summary.introduced_by.activated_at, _natural_key(summary.summary_id)


def _sort_key(entry: ReleaseNoteEntry) -> tuple[float, int, str]:
    return (
        -entry.introduced_by.activated_at.timestamp(),
        CATEGORIES.index(entry.category),
        entry.entry_id,
    )


def _overview_allowed(view: AccountView, now: datetime) -> bool:
    last = view.last_overview
    return view.auto_show and (last is None or now - last >= SUMMARY_COOLDOWN)


def _activated_since_last_overview(view: AccountView, publication: ReleaseNotePublication) -> bool:
    last = view.last_overview
    return last is None or publication.activated_at > last


def summary_candidates(
    view: AccountView,
    entries: list[ReleaseNoteEntry],
    now: datetime,
    excluded: frozenset[str] = frozenset(),
) -> list[ReleaseNoteEntry]:
    """Return up to three highlights for an automatic overview, or none when it is not due.

    ``excluded`` holds entries a presented release summary already covered.
    """
    if not _overview_allowed(view, now):
        return []
    acknowledged = view.acknowledged
    pending = sorted(
        (
            entry
            for entry in entries
            if entry.highlight
            and entry.entry_id not in excluded
            and view.is_unread(entry, acknowledged)
        ),
        key=_sort_key,
    )
    if not any(_activated_since_last_overview(view, entry.introduced_by) for entry in pending):
        return []
    return pending[:SUMMARY_LIMIT]


def pending_summary(view: AccountView, content: Content) -> ReleaseNoteSummary | None:
    """The newest summary that may open an overview: new, unannounced, with unread entries."""
    acknowledged = view.acknowledged
    unread = {entry.entry_id for entry in content.entries if view.is_unread(entry, acknowledged)}
    candidates = [
        summary
        for summary in content.summaries
        if view.is_new_publication(summary.introduced_by)
        and _activated_since_last_overview(view, summary.introduced_by)
        and not view.summary_presented(summary)
        and unread.intersection(summary.covers)
    ]
    return max(candidates, key=_summary_order, default=None)


@dataclass(frozen=True)
class Overview:
    """What an automatic overview presents: a release summary or up to three highlights."""

    summary: ReleaseNoteSummary | None
    highlights: list[ReleaseNoteEntry]


def plan_overview(view: AccountView, content: Content, now: datetime) -> Overview | None:
    """Decide the overview; the summary wins when its publication is the newest one due."""
    if not _overview_allowed(view, now):
        return None
    covered = frozenset(
        entry_id
        for summary in content.summaries
        if view.summary_presented(summary)
        for entry_id in summary.covers
    )
    highlights = summary_candidates(view, content.entries, now, covered)
    summary = pending_summary(view, content)
    if summary is not None and (
        not highlights
        or summary.introduced_by.activated_at >= highlights[0].introduced_by.activated_at
    ):
        return Overview(summary, [])
    return Overview(None, highlights) if highlights else None


def _status(
    user: AbstractBaseUser,
    view: AccountView,
    content: Content,
    published: bool,
    now: datetime,
) -> dict[str, Any]:
    acknowledged = view.acknowledged
    return {
        'account': user.pk,
        'published': published,
        'auto_show': view.auto_show,
        'unread': sum(1 for entry in content.entries if view.is_unread(entry, acknowledged)),
        'summary_due': plan_overview(view, content, now) is not None,
    }


def stored_settings(user: AbstractBaseUser) -> UserProjectSettings | None:
    return UserProjectSettings.objects.filter(user=user).first()


def serialize_status(user: AbstractBaseUser, row: UserProjectSettings | None) -> dict[str, Any]:
    return _status(user, _account_view(user, row), _content(user), _published(), timezone.now())


def _release_payload(publication: ReleaseNotePublication) -> dict[str, Any]:
    """The activated publication as users see it.

    ``id`` stays distinct when a hotfix keeps the version or two publications
    share a day; ``version`` is the manifest's application version and
    ``date`` the activation in this environment, never a build or tag time.
    """
    return {
        'id': publication.pk,
        'version': publication.app_version,
        'date': publication.activated_at.isoformat(),
    }


def _represented_releases(entries: list[ReleaseNoteEntry]) -> list[dict[str, Any]]:
    """The publications that first activated the given entries, in the entries' order."""
    publications = {entry.introduced_by_id: entry.introduced_by for entry in entries}
    return [_release_payload(publication) for publication in publications.values()]


def _entry_payload(
    entry: ReleaseNoteEntry, view: AccountView, acknowledged: set[str], languages: tuple[str, ...]
) -> dict[str, Any]:
    return {
        'id': entry.entry_id,
        'release': entry.introduced_by_id,
        'category': entry.category,
        'highlight': entry.highlight,
        'link': entry.link or None,
        'available': entry.available,
        'unread': view.is_unread(entry, acknowledged),
        'text': {language: entry.text[language] for language in languages},
    }


def _summary_payload(summary: ReleaseNoteSummary, languages: tuple[str, ...]) -> dict[str, Any]:
    return {
        'id': summary.summary_id,
        'release': summary.introduced_by_id,
        'areas': [{language: area[language] for language in languages} for area in summary.areas],
    }


def serialize_feed(user: AbstractBaseUser, language: str) -> dict[str, Any]:
    """Return the history in one language: one section per publication, newest first.

    A section lists its release summaries (newest first) above its entries.
    """
    view = _account_view(user, stored_settings(user))
    content = _content(user)
    acknowledged = view.acknowledged
    releases: dict[int, dict[str, Any]] = {}
    for entry in sorted(content.entries, key=_sort_key):
        publication = entry.introduced_by
        release = releases.setdefault(
            publication.pk, {**_release_payload(publication), 'summaries': [], 'entries': []}
        )
        release['entries'].append(_entry_payload(entry, view, acknowledged, (language,)))
    for summary in sorted(content.summaries, key=_summary_order, reverse=True):
        if summary.introduced_by_id in releases:
            releases[summary.introduced_by_id]['summaries'].append(
                _summary_payload(summary, (language,))
            )
    return {
        **_status(user, view, content, _published(), timezone.now()),
        'language': language,
        'releases': list(releases.values()),
    }


@transaction.atomic
def record_whats_new_event(user: AbstractBaseUser, data: dict[str, Any]) -> dict[str, Any]:
    require_account(user, data['account'])
    row = locked_hint_settings(user)
    if data['event'] == 'auto_show':
        row.whats_new_auto_show = data['enabled']
        row.save(update_fields=['whats_new_auto_show', 'updated_at'])
    else:
        known = set(
            ReleaseNoteEntry.objects.filter(
                environment=_environment(),
                entry_id__in=data['entries'],
            ).values_list('entry_id', flat=True)
        )
        added = [
            entry
            for entry in dict.fromkeys(data['entries'])
            if entry in known and entry not in row.whats_new_seen
        ]
        if added:
            row.whats_new_seen = [*row.whats_new_seen, *added]
            row.save(update_fields=['whats_new_seen', 'updated_at'])
    return serialize_status(user, row)


def _has_more_unread(
    summary: ReleaseNoteSummary, view: AccountView, entries: list[ReleaseNoteEntry]
) -> bool:
    """Whether the summary's publication has unread entries the summary does not cover."""
    acknowledged = view.acknowledged
    covered = set(summary.covers)
    return any(
        entry.introduced_by_id == summary.introduced_by_id
        and entry.entry_id not in covered
        and view.is_unread(entry, acknowledged)
        for entry in entries
    )


def _claim_release_summary(
    row: UserProjectSettings,
    view: AccountView,
    summary: ReleaseNoteSummary,
    content: Content,
    now: datetime,
) -> dict[str, Any]:
    """Record the summary as presented; its covered entries stay unread until the history opens."""
    row.whats_new_summary_at = now
    row.whats_new_summaries_shown = [*row.whats_new_summaries_shown, summary.summary_id]
    row.save(update_fields=['whats_new_summary_at', 'whats_new_summaries_shown', 'updated_at'])
    return {
        'shown': True,
        'entries': [],
        'summary': {
            **_summary_payload(summary, LANGUAGES),
            'more': _has_more_unread(summary, view, content.entries),
        },
        'releases': [_release_payload(summary.introduced_by)],
    }


def _claim_highlights(
    row: UserProjectSettings, view: AccountView, shown: list[ReleaseNoteEntry], now: datetime
) -> dict[str, Any]:
    if shown:
        row.whats_new_summary_at = now
        row.whats_new_summarized = [
            *row.whats_new_summarized,
            *(entry.entry_id for entry in shown if entry.entry_id not in row.whats_new_summarized),
        ]
        row.save(update_fields=['whats_new_summary_at', 'whats_new_summarized', 'updated_at'])
    acknowledged = view.acknowledged
    return {
        'shown': bool(shown),
        'entries': [_entry_payload(entry, view, acknowledged, LANGUAGES) for entry in shown],
        'summary': None,
        'releases': _represented_releases(shown),
    }


@transaction.atomic
def claim_summary(user: AbstractBaseUser, account: int) -> dict[str, Any]:
    """Present the automatic overview at most once per cooldown, across tabs and devices."""
    require_account(user, account)
    row = locked_hint_settings(user)
    view = _account_view(user, row)
    now = timezone.now()
    content = _content(user)
    overview = plan_overview(view, content, now)
    if overview is not None and overview.summary is not None:
        claimed = _claim_release_summary(row, view, overview.summary, content, now)
    else:
        claimed = _claim_highlights(row, view, overview.highlights if overview else [], now)
    return {**claimed, 'status': _status(user, view, content, _published(), now)}
