"""Who may do what on the community board (docs/community-board.md)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework import permissions
from rest_framework.exceptions import PermissionDenied

from accounts.demo_access import (
    GUEST_DEMO_FORBIDDEN_CODE,
    GUEST_DEMO_FORBIDDEN_DETAIL,
    is_active_guest_demo_user,
)

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractBaseUser
    from django.db.models import QuerySet
    from rest_framework.request import Request
    from rest_framework.views import APIView

MODERATE_COMMUNITY_PERMISSION = 'community.moderate_community'


def writing_enabled() -> bool:
    return bool(settings.COMMUNITY_BOARD_WRITING_ENABLED)


def is_community_moderator(user: Any) -> bool:
    """Only the board's own permission counts.

    Neither ``is_staff`` nor the crop-library moderator role is enough; a
    superuser holds every permission.
    """
    return bool(user and user.is_authenticated and user.has_perm(MODERATE_COMMUNITY_PERMISSION))


def community_moderators() -> QuerySet[AbstractBaseUser]:
    """Every active account for which :func:`is_community_moderator` holds."""
    return get_user_model().objects.with_perm(
        MODERATE_COMMUNITY_PERMISSION, backend='django.contrib.auth.backends.ModelBackend',
    )


class CommunityBoardPermission(permissions.BasePermission):
    """Public reading; writing for signed-in browser sessions while it is enabled.

    ``DELETE`` only ever takes something away (an own post, an own vote, a
    post a moderator removes), so it keeps working while writing is off.
    """

    message = 'The community board is not available for API tokens.'

    def has_permission(self, request: Request, view: APIView) -> bool:
        if request.auth is not None:
            # Only session requests carry no credential object. This refuses every
            # token and MCP connection, reading included, whatever its type.
            return False
        if request.method in permissions.SAFE_METHODS:
            return True
        if not request.user.is_authenticated:
            return False
        if is_active_guest_demo_user(request.user):
            raise PermissionDenied(
                {'code': GUEST_DEMO_FORBIDDEN_CODE, 'detail': GUEST_DEMO_FORBIDDEN_DETAIL},
            )
        if request.method != 'DELETE' and not writing_enabled():
            raise PermissionDenied({
                'code': 'community_writing_disabled',
                'detail': 'Writing on the community board is currently switched off.',
            })
        return True


@dataclass(frozen=True)
class BoardViewer:
    """What the requesting account may do; resolved once per response."""

    user_id: int | None = None
    may_write: bool = False
    may_delete: bool = False
    is_moderator: bool = False

    @classmethod
    def of(cls, request: Request) -> BoardViewer:
        user = request.user
        if not user.is_authenticated:
            return cls()
        may_delete = not is_active_guest_demo_user(user)
        return cls(
            user_id=user.pk,
            may_write=may_delete and writing_enabled(),
            may_delete=may_delete,
            is_moderator=may_delete and is_community_moderator(user),
        )

    def is_author_of(self, post: Any) -> bool:
        return self.user_id is not None and post.created_by_id == self.user_id
