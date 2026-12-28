"""Account lifecycle helpers."""
from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from allauth.account.models import EmailAddress
from django.contrib.admin.models import LogEntry
from django.contrib.auth import get_user_model
from django.contrib.contenttypes.models import ContentType
from django.contrib.sessions.models import Session
from django.db import IntegrityError, router, transaction
from django.db.models import CharField, Count, Model, Q
from django.db.models.deletion import Collector
from django.db.models.functions import Cast
from django.utils import timezone, translation
from django.utils.encoding import force_str
from django.utils.http import urlsafe_base64_decode

from accounts.models import AccountDeletionRequest, PendingActivation
from accounts.trust import erase_trust_data_of_account
from crops.models import PublicLibraryModeratorRequest
from farm.history.account_erasure import erase_account_from_project_history
from farm.models import Feedback, Project, ProjectInvitation, ProjectMembership
from farm.services.change_packages import erase_account_from_change_packages
from farm.services.contribution_messages import erase_contributor_messages_of_account
from farm.services.contribution_notes import erase_internal_notes_of_contributor
from farm.services.public_crop_provenance import erase_account_from_provenance
from notifications.models import Notification

from .serializers import normalize_email_lower

User = get_user_model()
ACTIVATION_EXPIRY_DAYS = 7
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FinalizedAccountDeletion:
    """Result of finalizing one scheduled account deletion."""

    user_id: int
    account_deletion_request_id: int
    deleted_project_count: int


def _normalize_email(email: str) -> str:
    return normalize_email_lower(email)


def _activation_deadline() -> timezone.datetime:
    """
    Return the activation deadline for newly registered inactive users.

    :return: Datetime representing now plus the configured activation window.
    """
    return timezone.now() + timedelta(days=ACTIVATION_EXPIRY_DAYS)


def _set_activation_expiry(user: User) -> None:
    """
    Create or refresh the activation expiry record for a user.

    :param user: User awaiting activation.
    :return: None.
    """
    PendingActivation.objects.update_or_create(
        user=user,
        defaults={'activation_expires_at': _activation_deadline()},
    )


def _clear_activation_expiry(user: User) -> None:
    """
    Remove activation expiry metadata after successful activation.

    :param user: Activated user.
    :return: None.
    """
    PendingActivation.objects.filter(user=user).delete()


def _logout_all_user_sessions(user_id: int) -> None:
    """
    Delete all active sessions for a specific user.

    :param user_id: User primary key to invalidate sessions.
    :return: None.
    """
    for session in Session.objects.filter(expire_date__gte=timezone.now()).iterator():
        try:
            session_user_id = session.get_decoded().get('_auth_user_id')
        except Exception:  # noqa: BLE001
            continue
        if str(session_user_id) == str(user_id):
            session.delete()


def record_verified_email(user: User, email: str) -> None:
    """Mark ``email`` as the user's verified address in the allauth registry.

    Called from the flows that prove mailbox ownership through an emailed link
    (activation, confirmed email change). ``accounts.social_linking`` reads
    these records when deciding whether a provider identity may be linked to
    an existing account automatically.

    :param user: Account whose address was verified.
    :param email: The verified address.
    :return: None.
    """
    normalized = normalize_email_lower(email)
    if not normalized:
        return

    EmailAddress.objects.filter(user=user).delete()
    try:
        # Savepoint: requests run in a transaction (ATOMIC_REQUESTS), where an
        # unguarded IntegrityError would poison the whole request.
        with transaction.atomic():
            EmailAddress.objects.create(user=user, email=normalized, verified=True, primary=True)
    except IntegrityError:
        # Another account already claims this address as verified. The account
        # linking policy falls back to the password-based proof, so a missing
        # record only makes it stricter, never more permissive.
        logger.warning('Could not record verified email address', extra={'user_id': user.pk})


def _decode_uid(uid: str) -> int | None:
    try:
        return int(force_str(urlsafe_base64_decode(uid)))
    except (TypeError, ValueError, OverflowError):
        return None


def _validate_serializer_in_german(serializer) -> None:
    """Run DRF serializer validation with German locale activated."""
    with translation.override('de'):
        serializer.is_valid(raise_exception=True)


def deletion_is_due(deletion: AccountDeletionRequest, *, now: datetime) -> bool:
    """Whether a deletion request must now end with the account's permanent deletion.

    True once the recovery window has ended, and for accounts that an earlier
    release only anonymized (``deleted_at`` set, the account row kept).
    """
    if deletion.deleted_at is not None:
        return True
    return (
        deletion.deletion_requested_at is not None
        and deletion.scheduled_deletion_at is not None
        and deletion.scheduled_deletion_at <= now
    )


def finalize_account_deletion(
    *,
    deletion: AccountDeletionRequest,
    finalized_at: datetime | None = None,
) -> FinalizedAccountDeletion | None:
    """Permanently delete an account whose recovery window has ended.

    Runs in one transaction with the deletion request and the account row
    locked, so a retry, a concurrent run or a concurrent restore sees either
    the untouched account or no account at all. Shared projects, public
    library entries and history stay without the account's identity;
    projects left without members are deleted. See docs/account-deletion.md.

    :param deletion: Deletion request to finalize.
    :param finalized_at: Reference time for the due check; defaults to now.
    :return: The finalized account, or None when there was nothing to do
        (already deleted, restored or not yet due).
    """
    finalized_at = finalized_at or timezone.now()

    with transaction.atomic():
        locked_deletion = (
            AccountDeletionRequest.objects.select_for_update(of=('self', 'user'))
            .select_related('user')
            .filter(pk=deletion.pk)
            .first()
        )
        if locked_deletion is None or not deletion_is_due(locked_deletion, now=finalized_at):
            return None

        user: User = locked_deletion.user
        user_id = user.pk
        legacy = locked_deletion.deleted_at is not None
        deletion_requested_at = locked_deletion.deletion_requested_at
        scheduled_deletion_at = locked_deletion.scheduled_deletion_at
        project_ids = list(
            ProjectMembership.objects.filter(user=user).values_list('project_id', flat=True)
        )

        ProjectMembership.objects.filter(user=user).delete()
        _ensure_remaining_projects_have_admin(project_ids=project_ids)
        deleted_project_count = _delete_projects_without_members(project_ids)

        erase_account_from_project_history(user_id)
        erase_account_from_provenance(user_id)
        erase_trust_data_of_account(user_id, email_addresses=_known_email_addresses(user))
        erase_contributor_messages_of_account(user_id)
        erase_internal_notes_of_contributor(user_id)
        erase_account_from_change_packages(user_id)
        _erase_account_references(user)
        _delete_admin_log_entries(_collector([user]))
        _logout_all_user_sessions(user_id)
        user.delete()

    logger.info(
        'Account deletion finalized',
        extra={
            'account_deletion_event': 'finalized',
            'account_deletion_request_id': deletion.pk,
            'user_id': user_id,
            'legacy_anonymized_account': legacy,
            'deletion_requested_at': deletion_requested_at.isoformat()
            if deletion_requested_at
            else None,
            'scheduled_deletion_at': scheduled_deletion_at.isoformat()
            if scheduled_deletion_at
            else None,
            'deleted_at': finalized_at.isoformat(),
            'deleted_project_count': deleted_project_count,
        },
    )

    return FinalizedAccountDeletion(
        user_id=user_id,
        account_deletion_request_id=deletion.pk,
        deleted_project_count=deleted_project_count,
    )


def _delete_projects_without_members(project_ids: list[int]) -> int:
    """Delete the account's projects that no longer have any member."""
    if not project_ids:
        return 0
    orphaned_projects = Project.objects.filter(id__in=project_ids).annotate(
        member_count=Count('memberships'),
    ).filter(member_count=0)
    orphaned = list(orphaned_projects)
    if not orphaned:
        return 0
    collector = _collector(orphaned)
    _delete_admin_log_entries(collector)
    collector.delete()
    return len(orphaned)


def _erase_account_references(user: User) -> None:
    """Remove copies of the account's identity that would outlive its row.

    Only exact references to this account are used, never a name match.
    """
    # Admins' notifications about a request name the requester, but link only to the
    # request. One whose request no longer exists cannot be attributed to an account
    # any more, so those go too.
    own_requests = PublicLibraryModeratorRequest.objects.filter(user=user).values('id')
    all_requests = PublicLibraryModeratorRequest.objects.values('id')
    Notification.objects.filter(
        Q(target_id__in=own_requests) | ~Q(target_id__in=all_requests),
        notification_type=Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
        target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
    ).delete()
    # Admins' notifications about the account's answer to an invitation name it (#2923).
    Notification.objects.filter(
        notification_type__in=[
            Notification.TYPE_MODERATOR_INVITATION_ACCEPTED,
            Notification.TYPE_MODERATOR_INVITATION_DECLINED,
        ],
        target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
        target_id=user.pk,
    ).delete()
    addresses = _known_email_addresses(user)
    # Invitations store the address they were sent to. Ones the account accepted,
    # and never-accepted ones (pending, expired, revoked) to one of its addresses,
    # have no purpose without the account.
    ProjectInvitation.objects.filter(
        Q(accepted_by=user)
        | Q(accepted_by__isnull=True, email_normalized__in=addresses)
        | (Q(accepted_by__isnull=True) & _iexact_any('email', addresses))
    ).delete()
    Feedback.objects.filter(Q(user=user) | _iexact_any('contact_email', addresses)).update(
        contact_email='', contact_consent=False,
    )


def _known_email_addresses(user: User) -> list[str]:
    """The account's own addresses, normalized the way invitations store them.

    An address an earlier anonymization already replaced is no longer known and
    is not guessed.
    """
    raw = [user.email, *EmailAddress.objects.filter(user=user).values_list('email', flat=True)]
    return sorted({ProjectInvitation.normalize_email(email) for email in raw} - {''})


def _iexact_any(field: str, values: list[str]) -> Q:
    condition = Q(pk__in=[])
    for value in values:
        condition |= Q(**{f'{field}__iexact': value})
    return condition


def _collector(instances: Sequence[Model]) -> Collector:
    collector = Collector(using=router.db_for_write(type(instances[0]), instance=instances[0]))
    collector.collect(instances)
    return collector


def _delete_admin_log_entries(collector: Collector) -> None:
    """Delete admin log entries about every row ``collector`` would delete.

    ``LogEntry`` points at its object generically, so it does not cascade, and
    its ``object_repr`` copies the account's email or username or a project's
    name. Call before the rows are deleted.
    """
    targets: dict[type[Model], list[Any]] = {}
    for model, collected in collector.data.items():
        targets.setdefault(model, []).append([str(instance.pk) for instance in collected])
    for queryset in collector.fast_deletes:
        targets.setdefault(queryset.model, []).append(
            queryset.annotate(log_object_id=Cast('pk', CharField())).values('log_object_id')
        )
    content_types = ContentType.objects.get_for_models(*targets, for_concrete_models=False)
    for model, object_id_sources in targets.items():
        condition = Q(pk__in=[])
        for object_ids in object_id_sources:
            condition |= Q(object_id__in=object_ids)
        LogEntry.objects.filter(condition, content_type=content_types[model]).delete()


def _ensure_remaining_projects_have_admin(*, project_ids: list[int]) -> None:
    """Promote one remaining member when account deletion removed the last admin."""
    if not project_ids:
        return

    remaining_project_ids = set(
        ProjectMembership.objects.filter(project_id__in=project_ids)
        .values_list('project_id', flat=True)
        .distinct()
    )
    admin_project_ids = set(
        ProjectMembership.objects.filter(
            project_id__in=remaining_project_ids,
            role=ProjectMembership.ROLE_ADMIN,
        ).values_list('project_id', flat=True)
    )

    for project_id in sorted(remaining_project_ids - admin_project_ids):
        membership = (
            ProjectMembership.objects.filter(project_id=project_id)
            .order_by('created_at', 'id')
            .first()
        )
        if membership is None:
            continue
        membership.role = ProjectMembership.ROLE_ADMIN
        membership.save(update_fields=['role'])
