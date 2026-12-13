from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import Enum

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q, QuerySet
from django.utils import timezone

from .models import AccountTrustProfile, AccountTrustTransition, CropLibraryPublicationSwitchEvent

User = get_user_model()


class _Unchecked(Enum):
    """Marks a guard the caller did not ask for (``None`` is a valid expectation)."""

    TOKEN = 0


UNCHECKED = _Unchecked.TOKEN

TRUST_REASON_MAX_LENGTH = 500
# Replaces a deleted account's address in other accounts' moderation reasons.
REDACTED_REFERENCE = '[…]'
VALID_TRUST_LEVELS = frozenset(level for level, _label in AccountTrustProfile.TRUST_LEVEL_CHOICES)


class TrustChangeError(Exception):
    """A moderator's trust decision that cannot be applied, with a stable code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class DirectPublicationSwitchState:
    enabled: bool
    changed_at: datetime | None
    reason: str
    actor_id: int | None


def contributor_trust_enabled() -> bool:
    """Whether risk-based contributions and reversible trust (#2419) are active.

    Off, every contribution is routed as before #2419, moderators cannot
    change trust levels and nothing is recorded for the live feed.
    """
    return bool(getattr(settings, 'CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED', False))


def _require_contributor_trust() -> None:
    if not contributor_trust_enabled():
        raise TrustChangeError(
            'contributor_trust_inactive', 'Contributor trust is not active on this server.',
        )


def resolve_trust_level(user: User) -> str:
    """Return the account's crop-library trust level without changing it.

    Nothing promotes an account automatically (#2413): age and project
    activity are not evidence of contribution quality, and project templates
    satisfy the activity count on their own. Only an explicit decision
    (`set_contributor_trust`, `grant_established_trust`) changes the level.
    See docs/account-trust-levels.md.
    """
    profiles = AccountTrustProfile.objects.filter(user=user)
    level = profiles.values_list('trust_level', flat=True).first()
    return level or AccountTrustProfile.TRUST_NEW


def grant_established_trust(user: User, *, now: datetime | None = None) -> AccountTrustProfile:
    """Make an account a trusted contributor without a moderator decision.

    For tests, E2E fixtures and local development data only; moderators use
    `set_contributor_trust`, which records the decision (#2419).
    """
    resolved_now = now or timezone.now()
    profile, _created = AccountTrustProfile.objects.get_or_create(user=user)
    profile.trust_level = AccountTrustProfile.TRUST_ESTABLISHED
    profile.established_at = resolved_now
    profile.save(update_fields=['trust_level', 'established_at', 'updated_at'])
    return profile


def clean_trust_reason(value: object) -> str:
    """The moderator's reason as stored: plain text, required, bounded."""
    if not isinstance(value, str):
        raise TrustChangeError('trust_reason_required', 'A reason is required.')
    reason = value.strip()
    if not reason:
        raise TrustChangeError('trust_reason_required', 'A reason is required.')
    if len(reason) > TRUST_REASON_MAX_LENGTH:
        raise TrustChangeError('trust_reason_too_long', 'The reason is too long.')
    return reason


@transaction.atomic
def set_contributor_trust(
    *,
    subject: User,
    level: str,
    actor: User,
    reason: object,
    expected_level: str | None = None,
    expected_decision_id: int | None | _Unchecked = UNCHECKED,
) -> AccountTrustTransition:
    """Apply a moderator's trust decision to ``subject`` and record it.

    The level takes effect on the subject's next request; nothing is cached.
    Trust never grants a role: it only decides how the subject's crop-library
    contributions are routed. ``expected_level`` and
    ``expected_decision_id`` (the current decision the moderator saw, ``None``
    for none) guard against two moderators deciding on the same account at
    once; a replaced reason keeps the level, so only the decision shows it.

    Choosing the current level again replaces the reason of the current
    decision, e.g. to remove details it no longer needs (#2531). Either way
    the new decision becomes the account's current justification and the
    previous one is superseded, which starts its retention period
    (``accounts.trust_retention``).
    """
    _require_contributor_trust()
    if level not in VALID_TRUST_LEVELS:
        raise TrustChangeError('invalid_trust_level', 'Unknown trust level.')
    if subject.pk == actor.pk:
        raise TrustChangeError(
            'cannot_change_own_trust', 'Moderators cannot change their own trust.',
        )
    cleaned_reason = clean_trust_reason(reason)
    # Lock the account row so concurrent decisions on it are serialized.
    User.objects.select_for_update().filter(pk=subject.pk).first()
    profile, _created = AccountTrustProfile.objects.get_or_create(user=subject)
    previous = profile.trust_level or AccountTrustProfile.TRUST_NEW
    if expected_level is not None and expected_level != previous:
        raise TrustChangeError('trust_level_changed', 'The trust level changed in the meantime.')
    chain = AccountTrustTransition.objects.filter(subject=subject)
    # Rows from before supersession was recorded keep their own successor's date.
    mark_superseded_chain(chain)
    current = chain.filter(superseded_at__isnull=True)
    current_decision = current.order_by('-created_at', '-id').first()
    if expected_decision_id is not UNCHECKED and expected_decision_id != (
        current_decision.pk if current_decision else None
    ):
        raise TrustChangeError(
            'trust_decision_changed', 'The current decision changed in the meantime.',
        )
    if previous == level:
        _ensure_reason_replaceable(current_decision, cleaned_reason)
    else:
        _apply_trust_level(profile, level)
    current.update(superseded_at=timezone.now())
    return AccountTrustTransition.objects.create(
        subject=subject,
        actor=actor,
        from_level=previous,
        to_level=level,
        reason=cleaned_reason,
    )


def current_trust_decisions() -> QuerySet[AccountTrustTransition]:
    """Decisions that are still their subject's current justification."""
    return AccountTrustTransition.objects.filter(superseded_at__isnull=True)


def mark_superseded_chain(
    queryset: QuerySet[AccountTrustTransition] | QuerySet[CropLibraryPublicationSwitchEvent],
) -> int:
    """Give every record of a chain that has a successor its supersession time.

    A record is superseded when its successor was created. Repairs rows from
    before ``superseded_at`` existed (#2531) without restarting their
    retention period. The caller holds the chain's lock.

    :param queryset: One chain: an account's decisions, or all switch events.
    :return: Number of records that received a supersession time.
    """
    current = queryset.filter(superseded_at__isnull=True)
    oldest_current = current.order_by('created_at', 'id').first()
    if oldest_current is None:
        return 0
    chain = list(
        queryset.filter(created_at__gte=oldest_current.created_at)
        .order_by('created_at', 'id').only('pk', 'created_at', 'superseded_at')
    )
    stale = []
    for record, successor in zip(chain, chain[1:], strict=False):
        if record.superseded_at is None:
            record.superseded_at = successor.created_at
            stale.append(record)
    if stale:
        queryset.model.objects.bulk_update(stale, ['superseded_at'])
    return len(stale)


def _ensure_reason_replaceable(current: AccountTrustTransition | None, reason: str) -> None:
    if current is None:
        raise TrustChangeError('trust_level_unchanged', 'The account already has this trust level.')
    if current.reason == reason:
        raise TrustChangeError('trust_reason_unchanged', 'The reason is unchanged.')


def _apply_trust_level(profile: AccountTrustProfile, level: str) -> None:
    """Store a new level; ``established_at`` is kept only while the account is trusted."""
    profile.trust_level = level
    is_established = level == AccountTrustProfile.TRUST_ESTABLISHED
    profile.established_at = timezone.now() if is_established else None
    profile.save(update_fields=['trust_level', 'established_at', 'updated_at'])


def direct_publication_switch_state() -> DirectPublicationSwitchState:
    """The emergency switch for ordinary direct publication; enabled until first changed."""
    latest = CropLibraryPublicationSwitchEvent.objects.order_by('-created_at', '-id').first()
    if latest is None:
        return DirectPublicationSwitchState(enabled=True, changed_at=None, reason='', actor_id=None)
    return DirectPublicationSwitchState(
        enabled=latest.direct_publication_enabled,
        changed_at=latest.created_at,
        reason=latest.reason,
        actor_id=latest.actor_id,
    )


def is_direct_publication_enabled() -> bool:
    return direct_publication_switch_state().enabled


@transaction.atomic
def set_direct_publication_enabled(
    *, enabled: bool, actor: User, reason: object, expected_enabled: bool | None = None,
) -> CropLibraryPublicationSwitchEvent:
    """Pause or resume ordinary direct publication; takes effect on the next request."""
    _require_contributor_trust()
    cleaned_reason = clean_trust_reason(reason)
    # The newest event is the state; locking it serializes concurrent switches.
    latest = (
        CropLibraryPublicationSwitchEvent.objects.select_for_update()
        .order_by('-created_at', '-id').first()
    )
    current = True if latest is None else latest.direct_publication_enabled
    if expected_enabled is not None and expected_enabled != current:
        raise TrustChangeError('publication_switch_changed', 'The switch changed in the meantime.')
    if current == enabled:
        raise TrustChangeError(
            'publication_switch_unchanged', 'Direct publication already has this state.',
        )
    mark_superseded_chain(CropLibraryPublicationSwitchEvent.objects.all())
    CropLibraryPublicationSwitchEvent.objects.filter(superseded_at__isnull=True).update(
        superseded_at=timezone.now(),
    )
    return CropLibraryPublicationSwitchEvent.objects.create(
        direct_publication_enabled=enabled, actor=actor, reason=cleaned_reason,
    )


def erase_trust_data_of_account(user_id: int, *, email_addresses: Sequence[str] = ()) -> None:
    """Delete an account's trust data and remove it from other moderation records (#2307).

    The account's trust profile and every decision about it, with its reason,
    are deleted. Decisions the account made as a moderator about other
    accounts, and its switch changes, stay for their subjects without the
    reference to it; their reasons justify the other accounts' current state.
    The account's exact email addresses are also removed from the reasons
    that remain (#2531); names are not matched, as elsewhere in #2307.

    :param user_id: Primary key of the account being deleted.
    :param email_addresses: The account's known email addresses.
    :return: None.
    """
    AccountTrustProfile.objects.filter(user_id=user_id).delete()
    AccountTrustTransition.objects.filter(subject_id=user_id).delete()
    AccountTrustTransition.objects.filter(actor_id=user_id).update(actor=None)
    CropLibraryPublicationSwitchEvent.objects.filter(actor_id=user_id).update(actor=None)
    for model in (AccountTrustTransition, CropLibraryPublicationSwitchEvent):
        _redact_addresses_in_reasons(model, email_addresses)


def _redact_addresses_in_reasons(
    model: type[AccountTrustTransition] | type[CropLibraryPublicationSwitchEvent],
    email_addresses: Sequence[str],
) -> None:
    addresses = [address for address in email_addresses if address]
    if not addresses:
        return
    mentioning = Q(pk__in=[])
    for address in addresses:
        mentioning |= Q(reason__icontains=address)
    pattern = _complete_addresses_pattern(addresses)
    changed = []
    for row in model.objects.filter(mentioning).only('pk', 'reason'):
        redacted = _redact_complete_addresses(pattern, row.reason)
        if redacted != row.reason:
            row.reason = redacted
            changed.append(row)
    model.objects.bulk_update(changed, ['reason'])


def _complete_addresses_pattern(addresses: Sequence[str]) -> re.Pattern[str]:
    """Match the addresses only as whole addresses, never inside a longer one."""
    alternatives = '|'.join(re.escape(address) for address in addresses)
    return re.compile(
        rf'''(?<![\w.!#$%&'*+/=?^`{{|}}~-])(?:{alternatives})(?![\w-]|\.\w)''',
        re.IGNORECASE,
    )


def _redact_complete_addresses(pattern: re.Pattern[str], text: str) -> str:
    """Replace every match except one inside the quoted local part of another address."""
    def replace(match: re.Match[str]) -> str:
        return match.group(0) if _inside_quoted_local_part(text, match) else REDACTED_REFERENCE

    return pattern.sub(replace, text)


def _inside_quoted_local_part(text: str, match: re.Match[str]) -> bool:
    """Whether the match lies between an opening quote and a closing ``"@`` on its line.

    ``"x ann@example.com"@example.org`` is another address and stays; a ``"@``
    after an unquoted match (``ann@example.com; see "@admin"``) does not
    protect it.
    """
    line_start = max(text.rfind('\n', 0, match.start()), text.rfind('\r', 0, match.start())) + 1
    if text.count('"', line_start, match.start()) % 2 == 0:
        return False
    closing = text.find('"', match.end())
    if closing == -1 or any(newline in text[match.end():closing] for newline in '\r\n'):
        return False
    return text.startswith('@', closing + 1)


def erase_trust_decisions_without_subject() -> int:
    """Delete decisions whose subject account no longer exists.

    Leftovers of accounts deleted before the subject reference cascaded
    (#2531); earlier finalizations kept them without reference and reason.
    Used by the legacy cleanup and the trust history retention.

    :return: Number of deleted decisions.
    """
    deleted, _ = AccountTrustTransition.objects.filter(subject__isnull=True).delete()
    return deleted
