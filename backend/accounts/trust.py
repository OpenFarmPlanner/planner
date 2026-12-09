from __future__ import annotations

from datetime import datetime

from django.contrib.auth import get_user_model
from django.utils import timezone

from .models import AccountTrustProfile

User = get_user_model()


def resolve_trust_level(user: User) -> str:
    """Return the account's crop-library trust level without changing it.

    Nothing promotes an account automatically any more (#2413): age and
    project activity are not evidence of contribution quality, and project
    templates satisfy the activity count on their own. Only an explicit grant
    (`grant_established_trust`) makes an account established. See
    docs/account-trust-levels.md.
    """
    profiles = AccountTrustProfile.objects.filter(user=user)
    level = profiles.values_list('trust_level', flat=True).first()
    return level or AccountTrustProfile.TRUST_NEW


def grant_established_trust(user: User, *, now: datetime | None = None) -> AccountTrustProfile:
    """Explicitly make an account established, so its library contributions apply live.

    The only way an account becomes established. Used by tests, E2E fixtures
    and local development data; there is no grant UI yet (#2413).
    """
    resolved_now = now or timezone.now()
    profile, _created = AccountTrustProfile.objects.get_or_create(user=user)
    profile.trust_level = AccountTrustProfile.TRUST_ESTABLISHED
    profile.established_at = resolved_now
    profile.save(update_fields=['trust_level', 'established_at', 'updated_at'])
    return profile
