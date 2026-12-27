"""What's New: the activated release notes as seen by one signed-in account.

An entry is *new* for an account when its environment activated it after the
account was created and the activation was not a historical baseline. The
full history's seen IDs and the automatic overview's presented IDs are kept
apart, so an overview never acknowledges the entries it left out. Every entry
and release summary is attributed to the publication that first activated it,
with that publication's identity, application version and activation date.
Entries for crop-library moderators are hidden from every other account.
A legal notice (privacy policy, terms) is presented in its own block of the
automatic overview until it was shown there, whatever the account's
"Show updates automatically" setting says; opening the history does not
count. A notice of a change that needs renewed consent is the exception: the
consent page explains it, so it is history only and never unread or announced.
Rules: docs/user-release-notes.md, "What's New in the app".
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from config.languages import UI_LANGUAGE_AUTO, normalize_language_tag
from crops.permissions import is_public_library_moderator

from .account_hints import locked_hint_settings
from .consent import is_consent_notice
from .models import (
    ReleaseNoteEntry,
    ReleaseNoteFeed,
    ReleaseNotePublication,
    ReleaseNoteSummary,
    UserProjectSettings,
)
from .release_note_manifest import CATEGORIES, TRANSLATION_LANGUAGES, is_entry_id

SUMMARY_LIMIT = 3
MAX_ACKNOWLEDGED_IDS = 1000


class WhatsNewAccountSerializer(serializers.Serializer):
    account = serializers.IntegerField(min_value=1)


class WhatsNewFeedQuerySerializer(WhatsNewAccountSerializer):
    language = serializers.ChoiceField(choices=TRANSLATION_LANGUAGES)


class WhatsNewClaimSerializer(WhatsNewAccountSerializer):
    legal = serializers.BooleanField(
        required=False,
        default=False,
        help_text=(
            'The client renders the legal-notice block. A client that predates it never '
            'claims legal notices, so a stale browser bundle cannot discard them unseen.'
        ),
    )
    summaries = serializers.BooleanField(
        required=False,
        default=False,
        help_text=(
            'The client renders several release summaries. A client that predates it is '
            'shown, and claims, the newest summary only, so a stale bundle never records '
            'summaries it did not display. Deprecated: remove once no client without it is '
            'served (after the first release that ships this field has been deployed to '
            'production for a full release cycle).'
        ),
    )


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
    languages: frozenset[str] = frozenset()

    @property
    def acknowledged(self) -> set[str]:
        return (
            set(self.row.whats_new_seen) | set(self.row.whats_new_summarized) if self.row else set()
        )

    @property
    def legal_shown(self) -> set[str]:
        return set(self.row.whats_new_legal_shown) if self.row else set()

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

    def is_announced(self, entry: ReleaseNoteEntry) -> bool:
        """New, and not already explained by the consent page."""
        return self.is_new(entry) and not is_consent_notice(
            entry.legal_document, entry.consent_version
        )

    def applies_to(self, entry: ReleaseNoteEntry) -> bool:
        """True unless the entry targets specific languages that do not match this user."""
        if not entry.languages:
            return True
        return bool(self.languages.intersection(entry.languages))

    def is_unread(self, entry: ReleaseNoteEntry, acknowledged: set[str]) -> bool:
        return (
            self.is_announced(entry)
            and self.applies_to(entry)
            and entry.entry_id not in acknowledged
        )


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


def _account_languages(
    row: UserProjectSettings | None, request_languages: frozenset[str]
) -> frozenset[str]:
    stored = (
        normalize_language_tag(row.ui_language)
        if row and row.ui_language != UI_LANGUAGE_AUTO
        else ''
    )
    return request_languages | {stored} if stored else request_languages


def _account_view(
    user: AbstractBaseUser,
    row: UserProjectSettings | None,
    request_languages: frozenset[str] = frozenset(),
) -> AccountView:
    return AccountView(
        joined=user.date_joined,
        row=row,
        languages=_account_languages(row, request_languages),
    )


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


def _activated_since_last_overview(view: AccountView, publication: ReleaseNotePublication) -> bool:
    last = view.last_overview
    return last is None or publication.activated_at > last


def summary_candidates(
    view: AccountView,
    entries: list[ReleaseNoteEntry],
    excluded: frozenset[str] = frozenset(),
    excluded_releases: frozenset[int] = frozenset(),
) -> list[ReleaseNoteEntry]:
    """Return up to three highlights for an automatic overview, or none when it is not due.

    ``excluded`` holds entries a release summary covers; ``excluded_releases`` the publications
    whose summary is shown, whose uncovered entries the closing sentence stands for.
    """
    if not view.auto_show:
        return []
    acknowledged = view.acknowledged
    pending = sorted(
        (
            entry
            for entry in entries
            if entry.highlight
            and not entry.legal_document
            and entry.entry_id not in excluded
            and (entry.languages or entry.introduced_by_id not in excluded_releases)
            and view.is_unread(entry, acknowledged)
        ),
        key=_sort_key,
    )
    if not any(_activated_since_last_overview(view, entry.introduced_by) for entry in pending):
        return []
    return pending[:SUMMARY_LIMIT]


def pending_summaries(view: AccountView, content: Content) -> list[ReleaseNoteSummary]:
    """Every summary that may open an overview, newest first.

    A summary is due when its publication is new and activated since the last overview, neither
    it nor a summary it replaces was presented, and a covered entry is still unread.
    """
    acknowledged = view.acknowledged
    unread = {
        entry.entry_id
        for entry in content.entries
        if not entry.legal_document and view.is_unread(entry, acknowledged)
    }
    candidates = [
        summary
        for summary in content.summaries
        if view.is_new_publication(summary.introduced_by)
        and _activated_since_last_overview(view, summary.introduced_by)
        and not view.summary_presented(summary)
        and unread.intersection(summary.covers)
    ]
    return sorted(candidates, key=_summary_order, reverse=True)


def pending_legal(view: AccountView, entries: list[ReleaseNoteEntry]) -> list[ReleaseNoteEntry]:
    """Available legal notices of newer publications not yet shown in an overview, newest first.

    There is no upper limit and no dependence on the opt-out or on the history's seen IDs.
    """
    shown = view.legal_shown
    return sorted(
        (
            entry
            for entry in entries
            if entry.legal_document and view.is_announced(entry) and entry.entry_id not in shown
        ),
        key=_sort_key,
    )


@dataclass(frozen=True)
class Overview:
    """What an automatic overview presents.

    ``legal`` (own block, always first) is independent of the opt-out; up to three ``summaries``
    (newest first) and up to three ``highlights`` of publications without a shown summary follow
    only for accounts that show updates automatically.
    """

    summaries: list[ReleaseNoteSummary]
    highlights: list[ReleaseNoteEntry]
    legal: list[ReleaseNoteEntry]


def plan_overview(
    view: AccountView,
    content: Content,
    *,
    include_legal: bool = True,
    several_summaries: bool = True,
) -> Overview | None:
    """Decide the overview: the due summaries (newest three) plus the remaining highlights.

    Highlights a presented or due summary covers, and those of a publication with a due summary,
    are left out (a due summary beyond the third stays in the history with its highlights).
    A client without ``several_summaries`` gets the newest summary and, as before, no
    highlights beside it.
    """
    legal = pending_legal(view, content.entries) if include_legal else []
    summaries: list[ReleaseNoteSummary] = []
    highlights: list[ReleaseNoteEntry] = []
    if view.auto_show:
        due = pending_summaries(view, content)
        summaries = due[: SUMMARY_LIMIT if several_summaries else 1]
        covered = frozenset(
            entry_id
            for presented in content.summaries
            if view.summary_presented(presented)
            for entry_id in presented.covers
        ) | frozenset(entry_id for summary in due for entry_id in summary.covers)
        highlights = summary_candidates(
            view,
            content.entries,
            covered,
            frozenset(summary.introduced_by_id for summary in due),
        )
        if summaries and not several_summaries:
            highlights = []
    if not summaries and not highlights and not legal:
        return None
    return Overview(summaries, highlights, legal)


def _status(
    user: AbstractBaseUser,
    view: AccountView,
    content: Content,
    published: bool,
) -> dict[str, Any]:
    acknowledged = view.acknowledged
    return {
        'account': user.pk,
        'published': published,
        'auto_show': view.auto_show,
        'unread': sum(1 for entry in content.entries if view.is_unread(entry, acknowledged)),
        'summary_due': plan_overview(view, content) is not None,
    }


def stored_settings(user: AbstractBaseUser) -> UserProjectSettings | None:
    return UserProjectSettings.objects.filter(user=user).first()


def serialize_status(
    user: AbstractBaseUser,
    row: UserProjectSettings | None,
    *,
    request_languages: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    return _status(
        user, _account_view(user, row, request_languages), _content(user), _published()
    )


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


def _entry_payload(
    entry: ReleaseNoteEntry, view: AccountView, acknowledged: set[str], languages: tuple[str, ...]
) -> dict[str, Any]:
    return {
        'id': entry.entry_id,
        'release': entry.introduced_by_id,
        'category': entry.category,
        'highlight': entry.highlight or bool(entry.legal_document),
        'legal': entry.legal_document or None,
        'link': entry.link or None,
        'available': entry.available,
        'unread': view.is_unread(entry, acknowledged),
        'text': {language: entry.text.get(language, entry.text['en']) for language in languages},
    }


def _summary_payload(summary: ReleaseNoteSummary, languages: tuple[str, ...]) -> dict[str, Any]:
    return {
        'id': summary.summary_id,
        'release': summary.introduced_by_id,
        'areas': [
            {language: area.get(language, area['en']) for language in languages}
            for area in summary.areas
        ],
    }


def serialize_feed(
    user: AbstractBaseUser,
    language: str,
    *,
    request_languages: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Return the history in one language: one section per publication, newest first.

    A section lists its release summaries (newest first) above its entries.
    """
    view = _account_view(user, stored_settings(user), request_languages)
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
        **_status(user, view, content, _published()),
        'language': language,
        'releases': list(releases.values()),
    }


@transaction.atomic
def record_whats_new_event(
    user: AbstractBaseUser,
    data: dict[str, Any],
    *,
    request_languages: frozenset[str] = frozenset(),
) -> dict[str, Any]:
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
    return serialize_status(user, row, request_languages=request_languages)


def _has_more_unread(
    summary: ReleaseNoteSummary, view: AccountView, entries: list[ReleaseNoteEntry]
) -> bool:
    """Whether the summary's publication has unread entries the summary does not cover."""
    acknowledged = view.acknowledged
    covered = set(summary.covers)
    return any(
        entry.introduced_by_id == summary.introduced_by_id
        and entry.entry_id not in covered
        and not entry.legal_document
        and view.is_unread(entry, acknowledged)
        for entry in entries
    )


def _record_release_summaries(
    row: UserProjectSettings, shown: list[ReleaseNoteSummary], now: datetime
) -> list[str]:
    """Record every shown summary as presented; covered entries stay unread in the history."""
    row.whats_new_summary_at = now
    row.whats_new_summaries_shown = [
        *row.whats_new_summaries_shown,
        *(
            summary.summary_id
            for summary in shown
            if summary.summary_id not in row.whats_new_summaries_shown
        ),
    ]
    return ['whats_new_summary_at', 'whats_new_summaries_shown']


def _record_highlights(
    row: UserProjectSettings, shown: list[ReleaseNoteEntry], now: datetime
) -> list[str]:
    row.whats_new_summary_at = now
    row.whats_new_summarized = [
        *row.whats_new_summarized,
        *(entry.entry_id for entry in shown if entry.entry_id not in row.whats_new_summarized),
    ]
    return ['whats_new_summary_at', 'whats_new_summarized']


def _record_legal(row: UserProjectSettings, shown: list[ReleaseNoteEntry]) -> list[str]:
    """Remember the legal notices the overview presented, apart from the history's seen IDs."""
    row.whats_new_legal_shown = [
        *row.whats_new_legal_shown,
        *(entry.entry_id for entry in shown if entry.entry_id not in row.whats_new_legal_shown),
    ]
    return ['whats_new_legal_shown']


def _record_overview(row: UserProjectSettings, overview: Overview, now: datetime) -> None:
    fields: list[str] = []
    if overview.summaries:
        fields += _record_release_summaries(row, overview.summaries, now)
    if overview.highlights:
        fields += _record_highlights(row, overview.highlights, now)
    if overview.legal:
        fields += _record_legal(row, overview.legal)
    if fields:
        row.save(update_fields=[*dict.fromkeys(fields), 'updated_at'])


def _overview_payload(
    overview: Overview | None, view: AccountView, content: Content
) -> dict[str, Any]:
    if overview is None:
        return {
            'shown': False,
            'entries': [],
            'summary': None,
            'summaries': [],
            'legal': [],
            'releases': [],
        }
    acknowledged = view.acknowledged
    summaries = [
        {
            **_summary_payload(summary, TRANSLATION_LANGUAGES),
            'more': _has_more_unread(summary, view, content.entries),
        }
        for summary in overview.summaries
    ]
    publications = {
        item.introduced_by_id: item.introduced_by
        for item in sorted(
            [*overview.summaries, *overview.highlights],
            key=lambda item: item.introduced_by.activated_at,
            reverse=True,
        )
    }
    releases = [_release_payload(publication) for publication in publications.values()]
    return {
        'shown': True,
        'entries': [
            _entry_payload(entry, view, acknowledged, TRANSLATION_LANGUAGES)
            for entry in overview.highlights
        ],
        'summaries': summaries,
        # Deprecated alias of the newest summary for clients that predate ``summaries``;
        # remove together with the claim's ``summaries`` request flag.
        'summary': summaries[0] if summaries else None,
        'legal': [
            _entry_payload(entry, view, acknowledged, TRANSLATION_LANGUAGES)
            for entry in overview.legal
        ],
        'releases': releases,
    }


@transaction.atomic
def claim_summary(
    user: AbstractBaseUser,
    account: int,
    *,
    include_legal: bool = False,
    several_summaries: bool = False,
    request_languages: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Present the automatic overview at most once per publication, across tabs and devices.

    ``include_legal`` is sent by clients that render the legal-notice block; the others leave the
    notices pending for the next opening with an up-to-date client. ``several_summaries`` is sent
    by clients that render a list of release summaries; the others get the newest one only.
    """
    require_account(user, account)
    row = locked_hint_settings(user)
    view = _account_view(user, row, request_languages)
    content = _content(user)
    overview = plan_overview(
        view,
        content,
        include_legal=include_legal,
        several_summaries=several_summaries,
    )
    if overview is not None:
        _record_overview(row, overview, timezone.now())
    payload = _overview_payload(overview, view, content)
    return {**payload, 'status': _status(user, view, content, _published())}
