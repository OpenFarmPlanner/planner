"""What's New: the activated release notes as seen by one signed-in account.

An entry is *new* for an account when its environment activated it after the
account was created and the activation was not a historical baseline. The
full history's seen IDs and the automatic overview's presented IDs are kept
apart, so an overview never acknowledges the entries it left out. Every entry
is attributed to the publication that first activated it, with that
publication's identity, application version and activation date.
Rules: docs/user-release-notes.md, "What's New in the app".
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from .account_hints import locked_hint_settings
from .models import (
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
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

    def is_new(self, entry: ReleaseNoteEntry) -> bool:
        publication = entry.introduced_by
        return (
            entry.available
            and not publication.historical
            and publication.activated_at > self.joined
        )

    def is_unread(self, entry: ReleaseNoteEntry, acknowledged: set[str]) -> bool:
        return self.is_new(entry) and entry.entry_id not in acknowledged


def _environment() -> str:
    return settings.DEPLOYMENT_ENVIRONMENT


def _published() -> bool:
    return ReleaseNoteFeed.objects.filter(environment=_environment(), active__isnull=False).exists()


def _entries() -> list[ReleaseNoteEntry]:
    rows = ReleaseNoteEntry.objects.filter(environment=_environment()).select_related(
        'introduced_by'
    )
    return [row for row in rows if row.available or not row.superseded_by]


def _account_view(user: AbstractBaseUser, row: UserProjectSettings | None) -> AccountView:
    return AccountView(joined=user.date_joined, row=row)


def _sort_key(entry: ReleaseNoteEntry) -> tuple[float, int, str]:
    return (
        -entry.introduced_by.activated_at.timestamp(),
        CATEGORIES.index(entry.category),
        entry.entry_id,
    )


def summary_candidates(
    view: AccountView, entries: list[ReleaseNoteEntry], now: datetime
) -> list[ReleaseNoteEntry]:
    """Return up to three highlights for an automatic overview, or none when it is not due."""
    last = view.row.whats_new_summary_at if view.row else None
    if not view.auto_show or (last is not None and now - last < SUMMARY_COOLDOWN):
        return []
    acknowledged = view.acknowledged
    pending = sorted(
        (entry for entry in entries if entry.highlight and view.is_unread(entry, acknowledged)),
        key=_sort_key,
    )
    if not any(last is None or entry.introduced_by.activated_at > last for entry in pending):
        return []
    return pending[:SUMMARY_LIMIT]


def _status(
    user: AbstractBaseUser,
    view: AccountView,
    entries: list[ReleaseNoteEntry],
    published: bool,
    now: datetime,
) -> dict[str, Any]:
    acknowledged = view.acknowledged
    return {
        'account': user.pk,
        'published': published,
        'auto_show': view.auto_show,
        'unread': sum(1 for entry in entries if view.is_unread(entry, acknowledged)),
        'summary_due': bool(summary_candidates(view, entries, now)),
    }


def stored_settings(user: AbstractBaseUser) -> UserProjectSettings | None:
    return UserProjectSettings.objects.filter(user=user).first()


def serialize_status(user: AbstractBaseUser, row: UserProjectSettings | None) -> dict[str, Any]:
    return _status(user, _account_view(user, row), _entries(), _published(), timezone.now())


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


def serialize_feed(user: AbstractBaseUser, language: str) -> dict[str, Any]:
    """Return the history in one language: one section per publication, newest first."""
    view = _account_view(user, stored_settings(user))
    entries = sorted(_entries(), key=_sort_key)
    acknowledged = view.acknowledged
    releases: dict[int, dict[str, Any]] = {}
    for entry in entries:
        publication = entry.introduced_by
        release = releases.setdefault(
            publication.pk, {**_release_payload(publication), 'entries': []}
        )
        release['entries'].append(_entry_payload(entry, view, acknowledged, (language,)))
    return {
        **_status(user, view, entries, _published(), timezone.now()),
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


@transaction.atomic
def claim_summary(user: AbstractBaseUser, account: int) -> dict[str, Any]:
    """Present the automatic overview at most once per cooldown, across tabs and devices."""
    require_account(user, account)
    row = locked_hint_settings(user)
    view = _account_view(user, row)
    now = timezone.now()
    shown = summary_candidates(view, _entries(), now)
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
        'releases': _represented_releases(shown),
        'status': serialize_status(user, row),
    }
