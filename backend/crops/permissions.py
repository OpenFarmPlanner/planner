from __future__ import annotations

from typing import TYPE_CHECKING, Any

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.db.models import Q

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractBaseUser
    from django.db.models import QuerySet

PUBLIC_LIBRARY_MODERATOR_GROUP = 'Public Library Moderators'
MODERATE_CROP_SPECIES_PERMISSION = 'crops.moderate_crop_species'


def is_public_library_moderator(user: Any) -> bool:
    """Return whether a user may review community moderation queues."""
    return bool(
        user
        and user.is_authenticated
        and (
            getattr(user, 'is_staff', False)
            or getattr(user, 'is_superuser', False)
            or user.has_perm(MODERATE_CROP_SPECIES_PERMISSION)
        )
    )


def is_moderator_browser_session(request: Any) -> bool:
    """Return whether ``request`` is an authenticated moderator's browser session.

    Refuses API tokens, MCP OAuth tokens, crop-library tokens and any other
    non-session DRF authentication (``request.auth is not None``) so stable
    contributor account numbers never reach external clients (#2750, #3159).
    """
    if request is None or getattr(request, 'auth', None) is not None:
        return False
    from crops.agent_api.permissions import get_request_crop_library_token
    from farm.agent_api.permissions import get_request_api_token

    if get_request_api_token(request) is not None:
        return False
    if get_request_crop_library_token(request) is not None:
        return False
    return is_public_library_moderator(getattr(request, 'user', None))


def is_public_library_admin(user: Any) -> bool:
    """Return whether a user may grant or reject public library moderator access."""
    return bool(
        user
        and user.is_authenticated
        and (getattr(user, 'is_staff', False) or getattr(user, 'is_superuser', False))
    )


def ensure_public_library_moderator_group() -> Group:
    """Create the moderator group and attach only public-library moderation rights."""
    group, _ = Group.objects.get_or_create(name=PUBLIC_LIBRARY_MODERATOR_GROUP)
    permission = Permission.objects.get(
        codename='moderate_crop_species',
        content_type__app_label='crops',
    )
    group.permissions.add(permission)
    return group


def grant_public_library_moderator_access(user: Any) -> None:
    group = ensure_public_library_moderator_group()
    user.groups.add(group)


def moderator_role_query() -> Q:
    """Accounts holding the revocable moderator role, not the admin capability.

    The role is the moderator group; a permission granted directly (Django
    admin) counts too, so it is listed, notified and removable like the group.
    """
    app_label, codename = MODERATE_CROP_SPECIES_PERMISSION.split('.')
    return Q(groups__name=PUBLIC_LIBRARY_MODERATOR_GROUP) | Q(
        user_permissions__content_type__app_label=app_label,
        user_permissions__codename=codename,
    )


def has_public_library_moderator_role(user: Any) -> bool:
    return get_user_model().objects.filter(moderator_role_query(), pk=user.pk).exists()


def revoke_public_library_moderator_access(user: Any) -> None:
    group = ensure_public_library_moderator_group()
    user.groups.remove(group)
    user.user_permissions.remove(*group.permissions.all())


def public_library_moderator_users() -> QuerySet[AbstractBaseUser]:
    """Every active user who may review crop species proposals.

    Mirrors :func:`is_public_library_moderator`'s three ways in (staff,
    superuser, or the moderator role) so notification fan-out
    never misses a moderator granted access outside the group, e.g. directly
    via `is_staff`.
    """
    User = get_user_model()
    return User.objects.filter(
        Q(is_staff=True) | Q(is_superuser=True) | moderator_role_query(),
        is_active=True,
    ).distinct()


def public_library_admin_users() -> QuerySet[AbstractBaseUser]:
    """Every active user who may review public library moderator requests."""
    User = get_user_model()
    return User.objects.filter(Q(is_staff=True) | Q(is_superuser=True), is_active=True).distinct()
