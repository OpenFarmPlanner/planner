"""Stable project-history attribution for authenticated writes and exact conflicts."""

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from django.contrib.auth import get_user_model
from django.http import Http404
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from farm.models import BatchOperation, EntityRevision, ProjectMembership


@dataclass(frozen=True)
class ProjectRevisionAccount:
    project_id: int
    account_id: int | None


_revision_account: ContextVar[ProjectRevisionAccount | None] = ContextVar(
    'history_revision_account', default=None,
)
_WRITE_METHODS = {'POST', 'PUT', 'PATCH', 'DELETE'}


@contextmanager
def _isolated_revision_account():
    token = _revision_account.set(None)
    try:
        yield
    finally:
        _revision_account.reset(token)


def _lock_active_account(user) -> int | None:
    if not getattr(user, 'is_authenticated', False) or not user.pk:
        return None
    # Lock before taking project locks, in the same order as account finalization.
    return get_user_model().objects.select_for_update(no_key=True).filter(
        pk=user.pk, is_active=True,
    ).values_list('pk', flat=True).first()


class ProjectHistoryActorMixin:
    """Scope attribution to the authorized project, after DRF authenticates the request."""

    def dispatch(self, request, *args, **kwargs):
        with _isolated_revision_account():
            return super().dispatch(request, *args, **kwargs)

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if request.method in _WRITE_METHODS:
            self._history_account_id = _lock_active_account(request.user)

    def bind_project_history_actor(self, project) -> None:
        if self.request.method in _WRITE_METHODS:
            _revision_account.set(ProjectRevisionAccount(project.pk, self._history_account_id))


def batch_initiator_id(project_id: int, proposed: int | None) -> int | None:
    account = _revision_account.get()
    if account is not None and account.project_id == project_id:
        return account.account_id
    return proposed


def revision_account_id(project_id: int, batch: BatchOperation | None) -> int | None:
    initiator = (
        batch.initiated_by_id if batch is not None and batch.project_id == project_id else None
    )
    return batch_initiator_id(project_id, initiator)


@dataclass(frozen=True)
class ConflictAttribution:
    actor: Literal['self', 'other', 'unknown'] = 'unknown'
    occurred_at: datetime | None = None
    historical_name: str | None = None


def confirmed_conflict_attribution(
    request, *, revision_id: int, entity_type: str, object_id: int,
) -> ConflictAttribution:
    """Resolve one exact conflicting revision within the authorized project."""
    from farm.project_context import get_active_project_or_400

    viewer = request.user
    if not viewer.is_authenticated:
        return ConflictAttribution()
    try:
        project = get_active_project_or_400(request)
    except (Http404, NotFound, PermissionDenied, ValidationError):
        return ConflictAttribution()
    members = ProjectMembership.objects.filter(
        project=project, project__is_active=True, project__deleted_at__isnull=True,
        user__is_active=True,
    )
    if not members.filter(user_id=viewer.pk).exists():
        return ConflictAttribution()

    revision = EntityRevision.objects.filter(
        pk=revision_id, project=project, entity_type=entity_type, object_id=object_id,
    ).values(
        'created_at', 'actor_account_id', 'user_name',
    ).first()
    if revision is None:
        return ConflictAttribution()
    occurred_at = revision['created_at']
    actor_id = revision['actor_account_id']
    if actor_id is None or not members.filter(user_id=actor_id).exists():
        return ConflictAttribution(occurred_at=occurred_at)
    return ConflictAttribution(
        actor='self' if actor_id == viewer.pk else 'other',
        occurred_at=occurred_at,
        historical_name=revision['user_name'] or None,
    )
