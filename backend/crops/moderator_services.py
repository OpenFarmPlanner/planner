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
from accounts.public_identity import get_public_user_label
from config.languages import normalize_language_tag
from notifications.models import Notification
from notifications.services import create_notification

from .models import (
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorProfile,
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

TEAM_NAME_MAX_LENGTH = 255


class ModeratorRoleError(Exception):
    """A role transition that the current state does not allow."""

    def __init__(
        self, code: str, detail: str, *, status_code: int = 400, field: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code
        self.field = field


def _invitation_not_open() -> ModeratorRoleError:
    return ModeratorRoleError(
        'moderator_invitation_not_open', 'This invitation is no longer open.', status_code=404,
    )


def _lock_user(user_id: int) -> Any:
    """Lock one account for a role transition; ``None`` when it does not exist."""
    return User.objects.select_for_update().filter(pk=user_id).first()


def _profile_of(user: Any) -> PublicLibraryModeratorProfile | None:
    if user is None:
        return None
    try:
        return user.public_library_moderator_profile
    except PublicLibraryModeratorProfile.DoesNotExist:
        return None


def clean_team_name(value: Any) -> str:
    """Validate and trim the moderator's team display name."""
    if not isinstance(value, str) or '\x00' in value:
        raise ModeratorRoleError(
            'moderator_team_name_invalid',
            'Team name must be text.',
            status_code=400,
            field='team_name',
        )
    cleaned = value.strip()
    if not cleaned:
        raise ModeratorRoleError(
            'moderator_team_name_required',
            'Enter a name for the moderation team.',
            status_code=400,
            field='team_name',
        )
    if len(cleaned) > TEAM_NAME_MAX_LENGTH:
        raise ModeratorRoleError(
            'moderator_team_name_too_long',
            f'Team name may have at most {TEAM_NAME_MAX_LENGTH} characters.',
            status_code=400,
            field='team_name',
        )
    return cleaned


def clean_moderation_languages(value: Any) -> list[str]:
    """Validate at least one supported app language code, deduplicated in order."""
    if not isinstance(value, list):
        raise ModeratorRoleError(
            'moderator_languages_invalid',
            'Select at least one supported language.',
            status_code=400,
            field='languages',
        )
    cleaned: list[str] = []
    for entry in value:
        if not isinstance(entry, str):
            raise ModeratorRoleError(
                'moderator_languages_invalid',
                'Languages must be supported language codes.',
                status_code=400,
                field='languages',
            )
        normalized = normalize_language_tag(entry)
        if not normalized:
            raise ModeratorRoleError(
                'moderator_languages_invalid',
                f'Unsupported language code: {entry}.',
                status_code=400,
                field='languages',
            )
        if normalized not in cleaned:
            cleaned.append(normalized)
    if not cleaned:
        raise ModeratorRoleError(
            'moderator_languages_required',
            'Select at least one language you can moderate in.',
            status_code=400,
            field='languages',
        )
    return cleaned


def clean_team_details(*, team_name: Any, languages: Any) -> tuple[str, list[str]]:
    return clean_team_name(team_name), clean_moderation_languages(languages)


def moderator_team_name(user: Any) -> str:
    """Team name if set, else public display name, else '' (never email/username)."""
    profile = _profile_of(user)
    if profile is not None and (profile.team_name or '').strip():
        return profile.team_name.strip()
    if user is None:
        return ''
    return (get_public_user_label(user) or '').strip()


def moderator_languages(user: Any) -> list[str]:
    profile = _profile_of(user)
    if profile is None or not isinstance(profile.languages, list):
        return []
    return [code for code in profile.languages if isinstance(code, str) and code]


def moderator_profile_dict(user: Any) -> dict[str, Any]:
    profile = _profile_of(user)
    return {
        'team_name': (profile.team_name or '').strip() if profile is not None else '',
        'languages': moderator_languages(user),
    }


def save_moderator_profile(
    *, user: Any, team_name: str, languages: list[str],
) -> PublicLibraryModeratorProfile:
    profile, _ = PublicLibraryModeratorProfile.objects.update_or_create(
        user=user,
        defaults={'team_name': team_name, 'languages': list(languages)},
    )
    return profile


def clear_moderator_profile(user: Any) -> None:
    PublicLibraryModeratorProfile.objects.filter(user=user).delete()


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
        .select_related('public_profile', 'public_library_moderator_profile')
        .distinct()
        .order_by('email', 'pk')
    )


def team_members() -> list[Any]:
    """Active moderators and admins for the team card, never ordered by email."""
    members = list(
        User.objects.filter(
            Q(is_staff=True) | Q(is_superuser=True) | moderator_role_query(),
            is_active=True,
        )
        .select_related('public_profile', 'public_library_moderator_profile')
        .distinct()
        .order_by('pk')
    )
    members.sort(
        key=lambda member: (
            not (member.is_staff or member.is_superuser),
            (moderator_team_name(member) or f'moderator #{member.pk}').casefold(),
            member.pk,
        ),
    )
    return members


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
def answer_invitation(
    *,
    user: Any,
    invitation_id: int,
    accept: bool,
    team_name: Any = None,
    languages: Any = None,
) -> None:
    """Accept or decline the caller's own open invitation."""
    locked = _lock_user(user.pk)
    invitation = (
        PublicLibraryModeratorInvitation.objects.filter(pk=invitation_id, user=locked)
        .select_related('invited_by')
        .first()
    )
    if invitation is None:
        raise _invitation_not_open()
    cleaned_name = ''
    cleaned_languages: list[str] = []
    if accept:
        cleaned_name, cleaned_languages = clean_team_details(
            team_name=team_name, languages=languages,
        )
    inviter = invitation.invited_by
    invitation.delete()
    if accept:
        grant_public_library_moderator_access(locked)
        save_moderator_profile(
            user=locked, team_name=cleaned_name, languages=cleaned_languages,
        )
        _record(locked, locked, PublicLibraryModeratorRoleEvent.ACTION_ACCEPTED)
    else:
        _record(locked, locked, PublicLibraryModeratorRoleEvent.ACTION_DECLINED)
    _mark_invitation_notifications_read(locked)
    _notify_answer(invitee=locked, inviter=inviter, accept=accept)


@transaction.atomic
def update_own_profile(
    *, user: Any, team_name: Any, languages: Any,
) -> PublicLibraryModeratorProfile:
    """Update the signed-in moderator's (or admin's) own team name and languages."""
    locked = _lock_user(user.pk)
    if locked is None or not is_public_library_moderator(locked):
        raise ModeratorRoleError(
            'moderator_required', 'Moderator privileges are required.', status_code=403,
        )
    cleaned_name, cleaned_languages = clean_team_details(
        team_name=team_name, languages=languages,
    )
    return save_moderator_profile(
        user=locked, team_name=cleaned_name, languages=cleaned_languages,
    )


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
    clear_moderator_profile(user)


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


def _apply_request_review_profile(
    *, user: Any, application: PublicLibraryModeratorRequest, approve: bool,
) -> list[str]:
    if approve:
        grant_public_library_moderator_access(user)
        if (application.team_name or '').strip() or application.languages:
            save_moderator_profile(
                user=user,
                team_name=(application.team_name or '').strip(),
                languages=list(application.languages or []),
            )
        PublicLibraryModeratorInvitation.objects.filter(user=user).delete()
        return []
    application.team_name = ''
    application.languages = []
    if not is_public_library_moderator(user):
        clear_moderator_profile(user)
    return ['team_name', 'languages']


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
    extra_fields = _apply_request_review_profile(
        user=user, application=application, approve=approve,
    )
    if approve:
        _record(user, admin, PublicLibraryModeratorRoleEvent.ACTION_APPROVED)
    application.save(update_fields=[
        'status', 'reviewed_by', 'reviewed_at', 'review_note', 'updated_at', *extra_fields,
    ])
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
