"""Crop-library changes a moderator's API token prepares, collected as a package (#2931).

A token whose owner opted it into ``library_prepare_changes``
(``ProjectApiToken.prepares_library_changes``) never writes to the library: an
entry edit becomes a pending edit proposal and a crop species correction a
pending ``species_correction`` proposal, both in the token's open
``PublicCropChangePackage``. A moderator confirms the package in the app with
the existing bulk approval (#2394), which leaves every change that needs a
decision of its own in the package with its reason. The preparer can discard
what is left. Approval, rejection and confirmation stay in the browser.

See docs/crop-library-architecture.md ("Prepared changes from moderator tokens").
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Exists, OuterRef, Prefetch, Q, QuerySet
from django.utils import timezone

from accounts.public_identity import get_public_user_label
from crops.models import CropSpecies
from crops.permissions import public_library_moderator_users
from farm.models import (
    ProjectApiToken,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    format_crop_display_name,
)
from farm.services.public_crop_proposal_dedupe import (
    OUTCOME_CREATED,
    OUTCOME_UNCHANGED,
    OUTCOME_UPDATED,
    PendingProposalLimitExceededError,
    ProposalSubmissionResult,
    _advance_updated_at,
    _append_consolidation_event,
    submit_edit_proposal,
)

# Prepared changes have their own bound per account, apart from the 20 pending
# contributions of every other path (#2931).
DEFAULT_PREPARED_CHANGE_LIMIT = 200

SPECIES_CORRECTION_KEY = '_species_correction'

# Empty packages (every change of them was deleted with its entry, or a
# request prepared nothing) are kept this long before the cleanup removes them.
EMPTY_PACKAGE_RETENTION = timedelta(days=1)


class PreparedChangeError(Exception):
    """A prepared change that cannot be accepted, with a stable code."""

    def __init__(self, code: str, detail: str, *, status_code: int = 400) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


def prepared_change_limit() -> int:
    """How many prepared changes one account may have waiting for confirmation."""
    return int(getattr(
        settings, 'PUBLIC_CROP_MAX_PREPARED_CHANGES_PER_USER', DEFAULT_PREPARED_CHANGE_LIMIT,
    ))


def prepared_limit_exceeded_for_user(user: Any, *, exclude_proposal_id: int | None = None) -> bool:
    """Whether ``user`` already has the maximum number of prepared changes waiting."""
    if user is None or not getattr(user, 'is_authenticated', False):
        return False
    queryset = PublicCropChangeProposal.objects.filter(
        proposed_by=user,
        status=PublicCropChangeProposal.STATUS_PENDING,
        package__isnull=False,
    )
    if exclude_proposal_id is not None:
        queryset = queryset.exclude(pk=exclude_proposal_id)
    return queryset.count() >= prepared_change_limit()


def species_correction_dedupe_key(user_id: int, public_crop_id: int, package_id: int) -> str:
    """One open species correction per entry within a package; a repeat replaces it."""
    return f'species:{user_id}:{public_crop_id}:pkg:{package_id}'


# --- Package lifecycle ------------------------------------------------------

_CONFIRMED_STATUSES = (
    PublicCropChangeProposal.STATUS_APPROVED,
    PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
)


def _has_pending(package: PublicCropChangePackage) -> bool:
    return package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING).exists()


def _complete(
    package: PublicCropChangePackage, *, reason: str, user: Any = None,
) -> None:
    package.status = PublicCropChangePackage.STATUS_COMPLETED
    package.completed_reason = reason
    package.completed_at = timezone.now()
    package.completed_by = user if getattr(user, 'pk', None) else None
    package.save(update_fields=[
        'status', 'completed_reason', 'completed_at', 'completed_by', 'updated_at',
    ])


def open_package_for_token(token: ProjectApiToken) -> PublicCropChangePackage:
    """The token's open package, locked; a new one once the last was completed.

    Runs inside the caller's transaction. A package whose changes were all
    decided without it being settled is closed now, like a settle would
    (``confirmed`` or ``empty``, notifications read), so the next change
    starts a new package instead of reviving a finished one.
    """
    package = (
        PublicCropChangePackage.objects
        .select_for_update()
        .filter(api_token=token, status=PublicCropChangePackage.STATUS_OPEN)
        .first()
    )
    if package is not None:
        if package.proposals.exists() and not _has_pending(package):
            _close_package(package, user=None)
        else:
            return package
    try:
        with transaction.atomic():
            return PublicCropChangePackage.objects.create(
                prepared_by=token.user,
                api_token=token,
                token_name=token.name,
                token_prefix=token.token_prefix,
            )
    except IntegrityError:
        # A concurrent request of the same token opened it first.
        return (
            PublicCropChangePackage.objects
            .select_for_update()
            .get(api_token=token, status=PublicCropChangePackage.STATUS_OPEN)
        )


class PackageMismatchError(Exception):
    """A bulk approval named a package that not every one of its items belongs to."""


def check_package_batch(package_id: int, proposal_ids: list[int]) -> None:
    """Refuse ``complete_package`` unless every item of the batch is a change of that package."""
    belonging = PublicCropChangeProposal.objects.filter(
        pk__in=proposal_ids, package_id=package_id,
    ).count()
    if belonging != len(set(proposal_ids)):
        raise PackageMismatchError


def settle_packages(package_ids: Any, user: Any) -> None:
    """Complete each package once none of its changes waits; keep it open while one does.

    A package with a waiting change stays open, so a change the token sent
    while a moderator was reviewing joins it and stays signalled: the
    moderators' notification is refreshed with the remaining count instead of
    being dismissed. Only a package without waiting changes is completed
    (``confirmed`` when anything of it went live, else ``empty``) and its
    notifications are marked read; the token's next change starts a new one.
    A completed package whose rejected change was undone or reopened is
    signalled again (unread, with the waiting count).
    """
    ids = sorted({pk for pk in package_ids if pk})
    if not ids:
        return
    # Settled after the decision commits, never under its locks: with
    # ATOMIC_REQUESTS the request still holds the entry and proposal locks,
    # while submitting and discarding lock the package before a proposal.
    # Locking the package here would invert that order and could deadlock.
    # After the commit the settle sees every committed decision, and two
    # concurrent settles serialize on the package lock.
    transaction.on_commit(lambda: _settle_all(ids, user), robust=True)


def _settle_all(package_ids: list[int], user: Any) -> None:
    for package_id in package_ids:
        _settle_package(package_id, user)


def _settle_package(package_id: int, user: Any) -> None:
    # Notifications are written under the package lock, so a concurrent
    # settle never rewrites them after this one closed the package.
    with transaction.atomic():
        package = (
            PublicCropChangePackage.objects.select_for_update().filter(pk=package_id).first()
        )
        if package is None:
            return
        if _has_pending(package):
            notify_moderators_of_package(
                package, signal_again=package.status != PublicCropChangePackage.STATUS_OPEN,
            )
        else:
            _close_package(package, user=user)


def _close_package(package: PublicCropChangePackage, *, user: Any) -> None:
    """Complete a locked package without waiting changes and mark its notifications read."""
    if package.status == PublicCropChangePackage.STATUS_OPEN:
        confirmed = package.proposals.filter(status__in=_CONFIRMED_STATUSES).exists()
        _complete(
            package,
            reason=(
                PublicCropChangePackage.COMPLETED_CONFIRMED if confirmed
                else PublicCropChangePackage.COMPLETED_EMPTY
            ),
            user=user if confirmed else None,
        )
    dismiss_package_notifications(package.pk)


def discard_package(package_id: int, user: Any) -> int:
    """Withdraw the remaining changes of the caller's own package; return how many.

    Only the person who prepared the package may discard it. Changes a
    moderator already confirmed or decided stay as they are.
    """
    from farm.services.public_crops import dismiss_change_proposal_notifications

    with transaction.atomic():
        package = (
            PublicCropChangePackage.objects
            .select_for_update()
            .filter(pk=package_id, prepared_by=user)
            .first()
        )
        if package is None:
            raise PublicCropChangePackage.DoesNotExist()
        pending = list(
            package.proposals
            .select_for_update(of=('self',))
            .filter(status=PublicCropChangeProposal.STATUS_PENDING)
        )
        now = timezone.now()
        for proposal in pending:
            proposal.status = PublicCropChangeProposal.STATUS_WITHDRAWN
            proposal.active_dedupe_key = None
            proposal.withdrawn_at = now
            proposal.save(update_fields=[
                'status', 'active_dedupe_key', 'withdrawn_at', 'updated_at',
            ])
        if package.status == PublicCropChangePackage.STATUS_OPEN:
            _complete(package, reason=PublicCropChangePackage.COMPLETED_DISCARDED, user=user)
    for proposal in pending:
        dismiss_change_proposal_notifications(proposal)
    dismiss_package_notifications(package_id)
    return len(pending)


# --- Submitting prepared changes ------------------------------------------

def submit_prepared_edit(
    *,
    public_crop: PublicCrop,
    token: ProjectApiToken,
    data: Mapping[str, Any],
    summary: str,
    base_revision: Any,
    origin_declared_agent: bool,
    proposed_provenance: Mapping[str, Any] | None,
) -> tuple[ProposalSubmissionResult, PublicCropChangePackage]:
    """Add an entry edit to the token's open package instead of applying it."""
    with transaction.atomic():
        # Entry before package, like the species correction and every
        # decision path, so the two never wait on each other in reverse order.
        PublicCrop.objects.select_for_update().only('pk').get(pk=public_crop.pk)
        package = open_package_for_token(token)
        result = submit_edit_proposal(
            public_crop=public_crop,
            user=token.user,
            data=data,
            summary=summary,
            origin_api=True,
            origin_declared_agent=origin_declared_agent,
            source_project=token.project,
            base_revision=base_revision,
            notify=False,
            proposed_provenance=proposed_provenance,
            package=package,
        )
    _after_prepared_change(package, result)
    return result, package


@dataclass(frozen=True)
class SpeciesCorrectionRequest:
    """The crop species correction a token prepares; ``variety`` ``None`` keeps it."""

    crop_species: CropSpecies
    variety: str | None
    note: str
    base_version: int


def _species_correction_payload(
    request: SpeciesCorrectionRequest, target_name: str,
) -> dict[str, Any]:
    # The target's name lets the queue row show the correction without a query.
    payload: dict[str, Any] = {
        'crop_species': request.crop_species.pk,
        'crop_species_name': target_name,
        'note': request.note,
    }
    if request.variety is not None:
        payload['variety'] = request.variety
    return {SPECIES_CORRECTION_KEY: payload}


def _species_correction_base(locked: PublicCrop, base_version: int) -> dict[str, Any]:
    """The species, variety and name the token saw at ``base_version``."""
    from farm.services.public_crop_proposals import proposal_base_revision
    from farm.services.public_crops import PublicCropEditConflictError

    if base_version == locked.version:
        snapshot = {
            'crop_species': locked.crop_species_id,
            'variety': locked.variety,
            'name': locked.name,
        }
    else:
        revision = proposal_base_revision(locked, base_version)
        if revision is None:
            raise PublicCropEditConflictError(
                'The public crop has changed since it was loaded.',
                current_version=locked.version,
            )
        snapshot = revision.snapshot or {}
    return {
        'crop_species': snapshot.get('crop_species'),
        'variety': snapshot.get('variety') or '',
        'name': snapshot.get('name') or '',
        'status': locked.status,
    }


def submit_prepared_species_correction(
    *,
    public_crop: PublicCrop,
    token: ProjectApiToken,
    correction: SpeciesCorrectionRequest,
    origin_declared_agent: bool,
) -> tuple[ProposalSubmissionResult, PublicCropChangePackage]:
    """Add a crop species correction to the token's open package instead of applying it.

    The correction is checked now with the token owner's browser rights (a
    variety change needs an administrator); the confirming moderator's
    approval runs the browser's relink service and all its checks again.
    """
    from farm.crops.moderation import truncate_proposal_summary
    from farm.services.public_crops import validate_public_crop_species_relink

    user = token.user
    with transaction.atomic():
        locked = PublicCrop.objects.select_for_update().get(pk=public_crop.pk)
        base_state = _species_correction_base(locked, correction.base_version)
        target = CropSpecies.objects.prefetch_related('translations').get(
            pk=correction.crop_species.pk,
        )
        validate_public_crop_species_relink(
            public_crop=locked, user=user, crop_species=target, variety=correction.variety,
        )
        package = open_package_for_token(token)
        dedupe_key = species_correction_dedupe_key(user.pk, locked.pk, package.pk)
        payload = _species_correction_payload(
            correction, target.canonical_name(locked.original_language_code),
        )
        existing = (
            PublicCropChangeProposal.objects
            .select_for_update()
            .filter(active_dedupe_key=dedupe_key, status=PublicCropChangeProposal.STATUS_PENDING)
            .first()
        )
        if existing is not None:
            result = _update_species_correction(existing, payload, origin_declared_agent)
        else:
            if prepared_limit_exceeded_for_user(user):
                raise PendingProposalLimitExceededError()
            label = format_crop_display_name(target.name, locked.variety)
            proposal = PublicCropChangeProposal.objects.create(
                public_crop=locked,
                source_project=token.project,
                kind=PublicCropChangeProposal.KIND_SPECIES_CORRECTION,
                summary=truncate_proposal_summary(f'Crop species correction to {label}'),
                proposed_data=payload,
                proposed_by=user,
                origin_api=True,
                origin_declared_agent=origin_declared_agent,
                base_version=correction.base_version,
                base_state=base_state,
                revision=1,
                active_dedupe_key=dedupe_key,
                package=package,
                consolidation_events=_append_consolidation_event(
                    [], revision=1, action='created', origin_api=True,
                    origin_declared_agent=origin_declared_agent,
                ),
            )
            result = ProposalSubmissionResult(proposal=proposal, outcome=OUTCOME_CREATED)
    _after_prepared_change(package, result)
    return result, package


def _update_species_correction(
    existing: PublicCropChangeProposal,
    payload: dict[str, Any],
    origin_declared_agent: bool,
) -> ProposalSubmissionResult:
    """A repeated correction of the same entry replaces the open one; its base stays."""
    if existing.proposed_data == payload:
        return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UNCHANGED)
    previous_updated_at = existing.updated_at
    existing.proposed_data = payload
    existing.revision = (existing.revision or 1) + 1
    existing.origin_declared_agent = bool(existing.origin_declared_agent or origin_declared_agent)
    existing.consolidation_events = _append_consolidation_event(
        existing.consolidation_events, revision=existing.revision, action='updated',
        origin_api=True, origin_declared_agent=origin_declared_agent,
    )
    existing.save(update_fields=[
        'proposed_data', 'revision', 'origin_declared_agent', 'consolidation_events',
        'updated_at',
    ])
    _advance_updated_at(existing, previous_updated_at)
    return ProposalSubmissionResult(proposal=existing, outcome=OUTCOME_UPDATED)


def _after_prepared_change(
    package: PublicCropChangePackage, result: ProposalSubmissionResult,
) -> None:
    from farm.services.live_contributions import refresh_moderation_summary
    from farm.services.public_crop_proposal_dedupe import OUTCOME_WITHDRAWN
    from farm.services.public_crops import dismiss_change_proposal_notifications

    if result.proposal is None or result.outcome == OUTCOME_UNCHANGED:
        return
    PublicCropChangePackage.objects.filter(pk=package.pk).update(updated_at=timezone.now())
    if result.outcome == OUTCOME_WITHDRAWN:
        dismiss_change_proposal_notifications(result.proposal)
    notify_moderators_of_package(package)
    # The summary counts the waiting changes too, but only the package notifies.
    refresh_moderation_summary(bump=False)


# --- Responses --------------------------------------------------------------

def prepared_change_payload(
    package: PublicCropChangePackage, result: ProposalSubmissionResult,
) -> dict[str, Any]:
    """What an API or MCP client learns about a prepared change: it is not live yet."""
    pending = package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING).count()
    awaiting = result.proposal is not None and (
        result.proposal.status == PublicCropChangeProposal.STATUS_PENDING
    )
    return {
        'status': 'awaiting_confirmation' if awaiting else 'nothing_to_confirm',
        'package': package.pk,
        'package_name': package.token_name,
        'pending_changes': pending,
        'detail': (
            f'Not published. The change is waiting in package {package.pk} '
            f'("{package.token_name}") of the crop-library moderation queue and goes live '
            'only once a moderator confirms it in the app.'
            if awaiting else
            'Nothing is waiting for confirmation: the change matches the published entry '
            'or cancelled the earlier prepared change.'
        ),
    }


# --- Moderation queue -------------------------------------------------------

def packages_with_pending_changes(
    proposals: QuerySet[PublicCropChangeProposal],
) -> QuerySet[PublicCropChangePackage]:
    """Packages that hold pending changes, each with them in ``pending_proposals``.

    ``proposals`` is the queue's pending queryset with every relation its rows
    read, so a package row costs no query per change.
    """
    waiting = PublicCropChangeProposal.objects.filter(
        package=OuterRef('pk'), status=PublicCropChangeProposal.STATUS_PENDING,
    )
    return (
        PublicCropChangePackage.objects
        # Exists, not a join filter: a join would restrict the counts below.
        .filter(Exists(waiting))
        .annotate(
            pending_count=Count(
                'proposals', filter=Q(proposals__status=PublicCropChangeProposal.STATUS_PENDING),
            ),
            confirmed_count=Count(
                'proposals',
                filter=Q(proposals__status__in=(
                    PublicCropChangeProposal.STATUS_APPROVED,
                    PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
                )),
            ),
        )
        .select_related('prepared_by__public_profile')
        .prefetch_related(Prefetch('proposals', queryset=proposals, to_attr='pending_proposals'))
        .order_by('created_at', 'id')
    )


# --- Notifications ----------------------------------------------------------

def _package_notification_context(package: PublicCropChangePackage, count: int) -> dict[str, Any]:
    return {
        'package': package.pk,
        'count': count,
        'token_name': package.token_name,
        'prepared_by': get_public_user_label(package.prepared_by),
    }


def notify_moderators_of_package(
    package: PublicCropChangePackage, *, signal_again: bool = False,
) -> None:
    """One notification per package and moderator, kept up to date; none for the preparer.

    A change joining the package updates the count in place without marking
    the notification unread again, so a script's hundred changes notify once.
    ``signal_again`` marks it unread (a closed package has a waiting change
    again). A package whose preparer's account was deleted gets none: the
    deletion removed its notifications, and its token label is gone.
    """
    if package.prepared_by_id is None:
        return
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update
    from notifications.services import create_notification

    count = package.proposals.filter(status=PublicCropChangeProposal.STATUS_PENDING).count()
    context = _package_notification_context(package, count)
    message = (
        f'{count} crop-library changes prepared with the API token "{package.token_name}" '
        'are waiting for confirmation.'
    )
    existing = {
        row.recipient_id: row
        for row in Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=package.pk,
        )
    }
    for moderator in public_library_moderator_users().exclude(pk=package.prepared_by_id):
        row = existing.get(moderator.pk)
        if row is not None:
            row.context = context
            row.message = message
            fields = ['context', 'message']
            if signal_again:
                row.is_read = False
                fields.append('is_read')
            row.save(update_fields=fields)
            schedule_notification_update(moderator.pk, row.pk)
            continue
        create_notification(
            recipient=moderator,
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
            message=message,
            context=context,
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id=package.pk,
        )


def dismiss_package_notifications(package_id: int) -> None:
    """Mark a confirmed or discarded package's notifications read."""
    from notifications.models import Notification
    from notifications.realtime import schedule_notification_update

    unread = Notification.objects.filter(
        notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
        target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
        target_id=package_id,
        is_read=False,
    )
    recipient_ids = list(unread.values_list('recipient_id', flat=True))
    if not recipient_ids:
        return
    unread.update(is_read=True)
    for recipient_id in recipient_ids:
        schedule_notification_update(recipient_id, None)


def should_notify_contributor(
    proposal: PublicCropChangeProposal, user: Any, *, bulk: bool,
) -> bool:
    """Whether the decision on ``proposal`` is announced to its contributor.

    Nobody hears about their own package or its confirmation: a decision on a
    prepared change notifies its preparer only when another moderator decided
    it on its own, with a note the preparer may need.
    """
    if proposal.package_id is None:
        return True
    if getattr(user, 'pk', None) == proposal.proposed_by_id:
        return False
    return not bulk


# --- Version history --------------------------------------------------------

@contextmanager
def prepared_change_origin(proposal: PublicCropChangeProposal) -> Iterator[None]:
    """Name the token and its owner on the revisions a confirmation writes (#2931)."""
    from farm.services.public_crops import (
        public_crop_revision_origin,
        public_crop_revision_preparer,
    )

    with ExitStack() as stack:
        if proposal.package_id is not None:
            package = proposal.package
            stack.enter_context(public_crop_revision_origin(
                origin_api=True,
                origin_declared_agent=proposal.origin_declared_agent,
                api_token_prefix=package.token_prefix if package is not None else '',
            ))
            stack.enter_context(public_crop_revision_preparer(proposal.proposed_by))
        yield


# --- Account deletion, export and retention --------------------------------

def erase_account_from_change_packages(user_id: int) -> None:
    """Drop the token label an account chose and the notifications naming it.

    The moderators' package notifications carry the preparer's public name and
    the token label in their context and message, so they are deleted, as
    ``_erase_account_references`` does for moderator requests. The packages
    stay listed in the queue; the deletion then clears their references.
    """
    from notifications.models import Notification

    with transaction.atomic():
        # Packages before their notifications, the order a settle locks them
        # in, so an erasure and a concurrent settle never wait on each other.
        package_ids = list(
            PublicCropChangePackage.objects.select_for_update()
            .filter(prepared_by_id=user_id).order_by('pk').values_list('pk', flat=True)
        )
        PublicCropChangePackage.objects.filter(pk__in=package_ids).update(token_name='')
        Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_CHANGE_PACKAGE,
            target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
            target_id__in=package_ids,
        ).delete()


def exported_change_packages_of_account(user: Any) -> list[dict[str, Any]]:
    """The account's own packages for the self-service data export."""
    packages = (
        PublicCropChangePackage.objects
        .filter(prepared_by=user)
        .prefetch_related(Prefetch(
            'proposals',
            queryset=PublicCropChangeProposal.objects.only('id', 'package_id').order_by('id'),
        ))
        .order_by('created_at', 'id')
    )
    return [
        {
            'id': package.pk,
            'token_name': package.token_name,
            'token_prefix': package.token_prefix,
            'status': package.status,
            'completed_reason': package.completed_reason,
            'created_at': package.created_at,
            'completed_at': package.completed_at,
            'change_count': len(package.proposals.all()),
            'change_ids': [proposal.pk for proposal in package.proposals.all()],
        }
        for package in packages
    ]


def purge_empty_packages(now: Any = None) -> int:
    """Delete packages left without any change; return how many were deleted."""
    cutoff = (now or timezone.now()) - EMPTY_PACKAGE_RETENTION
    deleted, _ = (
        PublicCropChangePackage.objects
        .filter(updated_at__lt=cutoff, proposals__isnull=True)
        .delete()
    )
    return deleted
