"""Lifecycle of the public crop-library moderator role (#2923).

The role is granted through an accepted invitation or an approved
application, and ends by removal or by giving it up. Every transition of one
account runs under a lock on its user row, so double submissions and
concurrent actions are decided one after the other, and each is recorded as a
``PublicLibraryModeratorRoleEvent``.
"""
from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q, QuerySet
from django.utils import timezone

from accounts.demo_access import is_active_guest_demo_user
from notifications.models import Notification
from notifications.services import create_notification

from .models import (
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorRequest,
    PublicLibraryModeratorRoleEvent,
)
from .permissions import (
    grant_public_library_moderator_access,
    has_public_library_moderator_role,
    is_public_library_admin,
    is_public_library_moderator,
    moderator_role_query,
    public_library_admin_users,
    revoke_public_library_moderator_access,
)

User = get_user_model()


class ModeratorRoleError(Exception):
    """A role transition that the current state does not allow."""

    def __init__(self, code: str, detail: str, *, status_code: int = 400) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


def _invitation_not_open() -> ModeratorRoleError:
    return ModeratorRoleError(
        'moderator_invitation_not_open', 'This invitation is no longer open.', status_code=404,
    )


def _lock_user(user_id: int) -> Any:
    """Lock one account for a role transition; ``None`` when it does not exist."""
    return User.objects.select_for_update().filter(pk=user_id).first()


def account_label(user: Any) -> str:
    """How admins see an account in notifications and lists."""
    return (user.get_full_name() or '').strip() or user.email or user.username


def _record(user: Any, actor: Any, action: str) -> None:
    PublicLibraryModeratorRoleEvent.objects.filter(
        user=user, superseded_at__isnull=True,
    ).update(superseded_at=timezone.now())
    PublicLibraryModeratorRoleEvent.objects.create(user=user, actor=actor, action=action)


def _mark_invitation_notifications_read(user: Any) -> None:
    for notification in Notification.objects.filter(
        recipient=user,
        notification_type=Notification.TYPE_MODERATOR_INVITATION,
        is_read=False,
    ):
        notification.is_read = True
        notification.save(update_fields=['is_read'])


def role_holders() -> QuerySet[Any]:
    """Every active account that can moderate, admins included."""
    return (
        User.objects.filter(
            Q(is_staff=True) | Q(is_superuser=True) | moderator_role_query(),
            is_active=True,
        )
        .select_related('public_profile')
        .distinct()
        .order_by('email', 'pk')
    )


def open_invitations() -> QuerySet[PublicLibraryModeratorInvitation]:
    return PublicLibraryModeratorInvitation.objects.select_related(
        'user__public_profile', 'invited_by__public_profile',
    )


def role_events() -> QuerySet[PublicLibraryModeratorRoleEvent]:
    return PublicLibraryModeratorRoleEvent.objects.select_related(
        'user__public_profile', 'actor__public_profile',
    )


def _invitee_error(user: Any) -> ModeratorRoleError | None:
    if not user.is_active:
        return ModeratorRoleError(
            'moderator_invite_inactive_account', 'This account is not active.',
        )
    if is_active_guest_demo_user(user):
        return ModeratorRoleError(
            'moderator_invite_demo_account', 'A demo account cannot be invited.',
        )
    if is_public_library_moderator(user):
        return ModeratorRoleError(
            'moderator_invite_already_moderator', 'This account is already a moderator.',
        )
    if PublicLibraryModeratorRequest.objects.filter(
        user=user, status=PublicLibraryModeratorRequest.STATUS_PENDING,
    ).exists():
        return ModeratorRoleError(
            'moderator_invite_request_pending', 'This account has a pending moderator request.',
        )
    if PublicLibraryModeratorInvitation.objects.filter(user=user).exists():
        return ModeratorRoleError(
            'moderator_invite_already_invited', 'This account is already invited.',
        )
    return None


@transaction.atomic
def invite_moderator(*, admin: Any, email: str) -> PublicLibraryModeratorInvitation:
    matches = User.objects.filter(email__iexact=email.strip()).order_by('-is_active', 'pk')
    candidate_id = matches.values_list('pk', flat=True).first()
    user = None if candidate_id is None else _lock_user(candidate_id)
    if user is None:
        raise ModeratorRoleError(
            'moderator_invite_unknown_email', 'No account uses this email address.',
        )
    error = _invitee_error(user)
    if error is not None:
        raise error
    invitation = PublicLibraryModeratorInvitation.objects.create(user=user, invited_by=admin)
    _record(user, admin, PublicLibraryModeratorRoleEvent.ACTION_INVITED)
    create_notification(
        recipient=user,
        notification_type=Notification.TYPE_MODERATOR_INVITATION,
        message='You have been invited to moderate the crop library.',
    )
    return invitation


@transaction.atomic
def withdraw_invitation(*, admin: Any, invitation_id: int) -> None:
    user_id = (
        PublicLibraryModeratorInvitation.objects.filter(pk=invitation_id)
        .values_list('user_id', flat=True)
        .first()
    )
    user = None if user_id is None else _lock_user(user_id)
    if user is None:
        raise _invitation_not_open()
    deleted, _ = PublicLibraryModeratorInvitation.objects.filter(pk=invitation_id).delete()
    if not deleted:
        raise _invitation_not_open()
    _record(user, admin, PublicLibraryModeratorRoleEvent.ACTION_WITHDRAWN)
    _mark_invitation_notifications_read(user)


@transaction.atomic
def answer_invitation(*, user: Any, invitation_id: int, accept: bool) -> None:
    """Accept or decline the caller's own open invitation."""
    locked = _lock_user(user.pk)
    invitation = (
        PublicLibraryModeratorInvitation.objects.filter(pk=invitation_id, user=locked)
        .select_related('invited_by')
        .first()
    )
    if invitation is None:
        raise _invitation_not_open()
    inviter = invitation.invited_by
    invitation.delete()
    if accept:
        grant_public_library_moderator_access(locked)
        _record(locked, locked, PublicLibraryModeratorRoleEvent.ACTION_ACCEPTED)
    else:
        _record(locked, locked, PublicLibraryModeratorRoleEvent.ACTION_DECLINED)
    _mark_invitation_notifications_read(locked)
    _notify_answer(invitee=locked, inviter=inviter, accept=accept)


def _notify_answer(*, invitee: Any, inviter: Any, accept: bool) -> None:
    """Tell the inviting admin, or every admin when that account no longer is one."""
    still_admin = inviter is not None and inviter.is_active and is_public_library_admin(inviter)
    label = account_label(invitee)
    for recipient in [inviter] if still_admin else public_library_admin_users():
        create_notification(
            recipient=recipient,
            notification_type=(
                Notification.TYPE_MODERATOR_INVITATION_ACCEPTED if accept
                else Notification.TYPE_MODERATOR_INVITATION_DECLINED
            ),
            message=f'{label} {"accepted" if accept else "declined"} the invitation to moderate.',
            context={'name': label},
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            # The invited account, so account deletion can find these rows.
            target_id=invitee.pk,
        )


def _end_role(user: Any) -> None:
    if user.is_staff or user.is_superuser:
        raise ModeratorRoleError(
            'moderator_role_of_admin', 'Administrators moderate through their account.',
        )
    if not has_public_library_moderator_role(user):
        raise ModeratorRoleError(
            'not_a_moderator', 'This account is not a moderator.', status_code=404,
        )
    revoke_public_library_moderator_access(user)


@transaction.atomic
def remove_moderator(*, admin: Any, user_id: int) -> None:
    user = _lock_user(user_id)
    if user is None:
        raise ModeratorRoleError(
            'not_a_moderator', 'This account is not a moderator.', status_code=404,
        )
    _end_role(user)
    _record(user, admin, PublicLibraryModeratorRoleEvent.ACTION_REMOVED)
    create_notification(
        recipient=user,
        notification_type=Notification.TYPE_MODERATOR_ROLE_REMOVED,
        message='Your moderator role for the crop library has been removed.',
    )


@transaction.atomic
def give_up_role(*, user: Any) -> None:
    locked = _lock_user(user.pk)
    _end_role(locked)
    _record(locked, locked, PublicLibraryModeratorRoleEvent.ACTION_GIVEN_UP)


def ensure_may_apply(user: Any) -> None:
    """Refuse an application while one is pending or an invitation is open."""
    _lock_user(user.pk)
    if is_public_library_moderator(user):
        raise ModeratorRoleError(
            'already_moderator', 'This account already has moderator privileges.',
        )
    if PublicLibraryModeratorRequest.objects.filter(
        user=user, status=PublicLibraryModeratorRequest.STATUS_PENDING,
    ).exists():
        raise ModeratorRoleError(
            'moderator_request_pending', 'A moderator request is already pending.',
        )
    if PublicLibraryModeratorInvitation.objects.filter(user=user).exists():
        raise ModeratorRoleError(
            'moderator_invitation_pending', 'An invitation to moderate is waiting for your answer.',
        )


@transaction.atomic
def review_request(
    *, admin: Any, request_id: int, approve: bool, review_note: str,
) -> PublicLibraryModeratorRequest:
    """Approve or reject a pending application and tell the applicant."""
    requests = PublicLibraryModeratorRequest.objects
    user_id = requests.filter(pk=request_id).values_list('user_id', flat=True).first()
    if user_id is None:
        raise ModeratorRoleError(
            'moderator_request_not_found', 'Request not found.', status_code=404,
        )
    user = _lock_user(user_id)
    application = requests.select_for_update().get(pk=request_id)
    if application.status != PublicLibraryModeratorRequest.STATUS_PENDING:
        raise ModeratorRoleError(
            'moderator_request_not_pending', 'Only pending moderator requests can be reviewed.',
        )
    application.status = (
        PublicLibraryModeratorRequest.STATUS_APPROVED if approve
        else PublicLibraryModeratorRequest.STATUS_REJECTED
    )
    application.reviewed_by = admin
    application.reviewed_at = timezone.now()
    application.review_note = review_note
    application.save(update_fields=[
        'status', 'reviewed_by', 'reviewed_at', 'review_note', 'updated_at',
    ])
    if approve:
        grant_public_library_moderator_access(user)
        PublicLibraryModeratorInvitation.objects.filter(user=user).delete()
        _record(user, admin, PublicLibraryModeratorRoleEvent.ACTION_APPROVED)
    create_notification(
        recipient=user,
        notification_type=(
            Notification.TYPE_MODERATOR_REQUEST_APPROVED if approve
            else Notification.TYPE_MODERATOR_REQUEST_REJECTED
        ),
        message=(
            'Your moderator request was approved.' if approve
            else 'Your moderator request was rejected.'
        ),
        context={'review_note': review_note} if review_note else {},
    )
    return application
