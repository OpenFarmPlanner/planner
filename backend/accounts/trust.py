from __future__ import annotations

from datetime import datetime

from django.conf import settings
from django.contrib.auth import get_user_model
from django.utils import timezone

from .models import AccountTrustProfile

User = get_user_model()


def _plausible_usage_count(user: User) -> int:
    """Count the user's own crops/planting plans across projects they belong to.

    Used only as a coarse "this looks like a real gardener, not a bulk-write
    bot" signal for lifting the new-account write cap — not an ownership or
    permission check, and never a reason to trust crop-library contributions.
    """
    from farm.models import Crop, PlantingPlan

    crop_count = Crop.objects.filter(
        project__memberships__user=user, deleted_at__isnull=True,
    ).count()
    plan_count = PlantingPlan.objects.filter(project__memberships__user=user).count()
    return crop_count + plan_count


def _meets_write_limit_rule(user: User, *, now: datetime) -> bool:
    min_age_days = int(getattr(settings, 'TRUST_ESTABLISHED_MIN_AGE_DAYS', 7))
    min_activity = int(getattr(settings, 'TRUST_ESTABLISHED_MIN_ACTIVITY', 3))
    account_age = now - user.date_joined
    if account_age.days < min_age_days:
        return False
    return _plausible_usage_count(user) >= min_activity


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


def write_limit_lifted(user: User, *, now: datetime | None = None) -> bool:
    """Whether the new-account write cap no longer applies to this account.

    An established account is never capped. Any other account is released
    from the cap once it is `TRUST_ESTABLISHED_MIN_AGE_DAYS` old with
    `TRUST_ESTABLISHED_MIN_ACTIVITY` crops and planting plans; that is
    recorded lazily in `write_limit_lifted_at` and grants no crop-library
    trust. Runs on write requests only, through the throttle.
    """
    profile, _created = AccountTrustProfile.objects.get_or_create(user=user)
    if profile.trust_level == AccountTrustProfile.TRUST_ESTABLISHED:
        return True
    if profile.write_limit_lifted_at:
        return True
    resolved_now = now or timezone.now()
    if not _meets_write_limit_rule(user, now=resolved_now):
        return False
    profile.write_limit_lifted_at = resolved_now
    profile.save(update_fields=['write_limit_lifted_at', 'updated_at'])
    return True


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
