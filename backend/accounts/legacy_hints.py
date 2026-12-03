"""Temporary import of old per-account browser hint dismissals (#1888)."""

from django.db import transaction
from rest_framework import serializers

from .account_hints import (
    DISMISSIBLE_HINTS,
    AccountHintScopeSerializer,
    locked_hint_settings,
    require_hint_account,
    serialize_account_hints,
)

# Hints introduced after the browser-key era have no legacy dismissal to import.
_HINTS_WITHOUT_LEGACY_KEY = ('shortcut-discovery', 'graphic-plant-placement')
LEGACY_HINTS = tuple(hint for hint in DISMISSIBLE_HINTS if hint not in _HINTS_WITHOUT_LEGACY_KEY)


class LegacyHintImportSerializer(AccountHintScopeSerializer):
    hints = serializers.ListField(
        child=serializers.ChoiceField(choices=LEGACY_HINTS),
        allow_empty=False, max_length=len(LEGACY_HINTS),
    )


@transaction.atomic
def import_legacy_hints(user, data):
    require_hint_account(user, data)
    row = locked_hint_settings(user)
    # A reset ends legacy import eligibility on every browser for this account.
    allowed = row.hint_generation == data['generation'] == 0
    if allowed:
        retired = sorted(set(row.retired_hints) | set(data['hints']))
        if retired != sorted(row.retired_hints):
            row.retired_hints = retired
            row.save(update_fields=['retired_hints', 'updated_at'])
    return {'imported': allowed, 'state': serialize_account_hints(row)}
