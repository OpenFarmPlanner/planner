"""Stable project-history attribution for authenticated writes and exact conflicts."""

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from django.contrib.auth import get_user_model
from django.db import connection, transaction
from django.db.models import Q
from django.db.models.fields.json import KeyTransform
from django.http import Http404
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from farm.agent_api.permissions import get_request_api_token
from farm.models import BatchOperation, EntityRevision, McpOAuthAccessToken, ProjectMembership


@dataclass(frozen=True)
class ProjectRevisionAccount:
    project_id: int
    account_id: int | None
    locked: bool


_revision_account: ContextVar[ProjectRevisionAccount | None] = ContextVar(
    'history_revision_account', default=None,
)
_WRITE_METHODS = {'POST', 'PUT', 'PATCH', 'DELETE'}
GEOMETRY_SOURCE_REVISION = '_geometry_source_revision'


ORIGIN_API_TOKEN = 'api_token'
ORIGIN_MCP_CONNECTION = 'mcp_connection'
_ORIGIN_NAME_MAX_LENGTH = 120


def request_history_origin(request) -> dict[str, str] | None:
    """The connection a token request came through, for its project-history entry (#2695).

    ``None`` for a browser session, so manual changes are recorded as before.
    The name is the API token's label or the MCP client's registered name.
    """
    credential = get_request_api_token(request)
    if credential is None:
        return None
    if isinstance(credential, McpOAuthAccessToken):
        kind, name = ORIGIN_MCP_CONNECTION, credential.grant.client.client_name
    else:
        kind, name = ORIGIN_API_TOKEN, credential.name
    return {'kind': kind, 'name': (name or '').strip()[:_ORIGIN_NAME_MAX_LENGTH]}


def history_origin(context: dict | None) -> dict[str, str] | None:
    """A recorded connection origin from a batch context, ignoring anything malformed."""
    origin = (context or {}).get('origin')
    if not isinstance(origin, dict):
        return None
    kind, name = origin.get('kind'), origin.get('name')
    if kind not in (ORIGIN_API_TOKEN, ORIGIN_MCP_CONNECTION) or not isinstance(name, str):
        return None
    return {'kind': kind, 'name': name}


@contextmanager
def _isolated_revision_account():
    token = _revision_account.set(None)
    try:
        yield
    finally:
        _revision_account.reset(token)


def _lock_active_account(account_id: int, *, skip_locked: bool = False) -> int | None:
    model = get_user_model()
    if connection.vendor == 'postgresql':
        quote = connection.ops.quote_name
        table, key = quote(model._meta.db_table), quote(model._meta.pk.column)
        active = quote(model._meta.get_field('is_active').column)
        # Share the row between writes by this user. Account finalization takes
        # FOR UPDATE, so its cleanup and newly recorded links stay ordered.
        statement = f'SELECT {key} FROM {table} WHERE {key} = %s AND {active} FOR KEY SHARE'
        if skip_locked:
            statement += ' SKIP LOCKED'
        with connection.cursor() as cursor:
            cursor.execute(statement, [account_id])
            row = cursor.fetchone()
        return row[0] if row else None
    return model.objects.filter(
        pk=account_id, is_active=True,
    ).values_list('pk', flat=True).first()


class ProjectHistoryActorMixin:
    """Scope attribution to the authorized project, after DRF authenticates the request."""

    history_actor_actions: frozenset[str] | None = None

    def dispatch(self, request, *args, **kwargs):
        with _isolated_revision_account():
            return super().dispatch(request, *args, **kwargs)

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if request.method in _WRITE_METHODS and (
            self.history_actor_actions is None
            or getattr(self, 'action', None) in self.history_actor_actions
        ):
            user = request.user
            account_id = user.pk if user.is_authenticated else None
            self._history_account_locked = connection.in_atomic_block
            self._history_account_id = (
                _lock_active_account(account_id)
                if account_id is not None and self._history_account_locked else account_id
            )

    def bind_project_history_actor(self, project) -> None:
        if self.request.method in _WRITE_METHODS:
            _revision_account.set(ProjectRevisionAccount(
                project.pk, self._history_account_id, self._history_account_locked,
            ))


@contextmanager
def verified_history_account(project_id: int, proposed: int | None = None):
    account = _revision_account.get()
    if account is not None and account.project_id == project_id:
        if account.locked:
            yield account.account_id
            return
        proposed = account.account_id
    if proposed is None:
        yield None
        return
    # Some services manage their own transactions. Lock for the history write
    # only, and leave attribution empty if account finalization already holds
    # the row. Waiting while a service holds project locks could deadlock.
    with transaction.atomic(savepoint=False):
        yield _lock_active_account(proposed, skip_locked=True)


def verified_revision_account(project_id: int, batch: BatchOperation | None):
    initiator = (
        batch.initiated_by_id if batch is not None and batch.project_id == project_id else None
    )
    return verified_history_account(project_id, initiator)


@dataclass(frozen=True)
class ConflictAttribution:
    actor: Literal['self', 'other', 'unknown'] = 'unknown'
    occurred_at: datetime | None = None
    historical_name: str | None = None


def confirmed_geometry_revision_id(project, kind, area_id, version) -> int | None:
    """Find the recorded mutation behind this exact effective version."""
    # Checked Undo can advance the revision while restoring the preceding change.
    current_revision = Q(batch_operation__context___undo_revision=version.revision) | Q(
        batch_operation__context___undo_revision__isnull=True,
        batch_operation__context__revision_after=version.revision,
    )
    matches = list(EntityRevision.objects.filter(
        current_revision,
        project=project, entity_type=kind, object_id=area_id,
        batch_operation__project=project, batch_operation__completed_at__isnull=False,
        batch_operation__reverted_at__isnull=True,
        batch_operation__operation_type=BatchOperation.TYPE_GEOMETRY_CHANGE,
        batch_operation__context__version_id=version.pk,
    ).order_by().values_list('pk', flat=True)[:2])
    return matches[0] if len(matches) == 1 else None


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

    revisions = EntityRevision.objects.filter(
        project=project, entity_type=entity_type, object_id=object_id,
    )
    revision = revisions.filter(pk=revision_id).values(
        'created_at', 'actor_account_id', 'user_name',
        geometry_source=KeyTransform(GEOMETRY_SOURCE_REVISION, 'snapshot'),
    ).first()
    if revision is None:
        return ConflictAttribution()
    if source_id := revision['geometry_source']:
        original = revisions.filter(pk=source_id, pk__lt=revision_id).values(
            'created_at', 'actor_account_id', 'user_name',
        ).first()
        if original is None:
            return ConflictAttribution()
        revision = original
    occurred_at = revision['created_at']
    actor_id = revision['actor_account_id']
    if actor_id is None or not members.filter(user_id=actor_id).exists():
        return ConflictAttribution(occurred_at=occurred_at)
    return ConflictAttribution(
        actor='self' if actor_id == viewer.pk else 'other',
        occurred_at=occurred_at,
        historical_name=revision['user_name'] or None,
    )
