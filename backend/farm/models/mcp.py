"""OAuth 2.1 models for the remote Model Context Protocol (MCP) server (#952).

Every bearer credential and authorization code is stored solely as a keyed
HMAC-SHA256 digest (``django.utils.crypto.salted_hmac``). Grants bind one
OAuth client to one user and one or more projects, each with one of the
existing ``ProjectApiToken`` scopes (``read``, ``write``, or ``delete``, #2752),
and never grant ``library_direct_edit``. A moderator may let a connection read
the crop-library moderation queue (``library_moderation_read``, #2750) and,
on top of that, store suggested decisions (``library_moderation_suggest``, #2751).
"""

from __future__ import annotations

import copy
import secrets
from datetime import timedelta

from django.conf import settings
from django.core.exceptions import PermissionDenied
from django.db import models, transaction
from django.utils import timezone
from django.utils.crypto import salted_hmac

from .agent_api import ProjectApiToken
from .base import TimestampedModel
from .projects import Project

MCP_OAUTH_CLIENT_ID_PREFIX = 'ofp_mcp_cli_'
MCP_OAUTH_AUTH_CODE_PREFIX = 'ofp_mcp_code_'
MCP_OAUTH_ACCESS_TOKEN_PREFIX = 'ofp_mcp_at_'
MCP_OAUTH_REFRESH_TOKEN_PREFIX = 'ofp_mcp_rt_'

MCP_TOKEN_ENTROPY_BYTES = 32
MCP_DISPLAY_PREFIX_LENGTH = 8
MCP_AUTH_CODE_TTL_SECONDS = 60
MCP_ACCESS_TOKEN_TTL_SECONDS = 60 * 60
MCP_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60


def hash_mcp_token(raw_token: str) -> str:
    """Return a keyed HMAC-SHA256 hex digest for a 256-bit random MCP OAuth token or code."""
    return salted_hmac('farm.mcp.token', raw_token, algorithm='sha256').hexdigest()


class McpOAuthClient(TimestampedModel):
    """Public OAuth 2.1 client registered for remote MCP connections."""

    client_id = models.CharField(
        max_length=512,
        unique=True,
        db_index=True,
        help_text=(
            'Generated ID of a dynamically registered client, or the https URL of the '
            'client ID metadata document of a client identified that way (#2748).'
        ),
    )
    client_name = models.CharField(max_length=120)
    redirect_uris = models.JSONField(
        default=list,
        help_text=(
            'Registered OAuth redirect URIs (HTTPS or loopback HTTP only); a loopback '
            'redirect matches on any port (RFC 8252).'
        ),
    )
    client_uri = models.URLField(max_length=512, blank=True)
    token_endpoint_auth_method = models.CharField(max_length=32, default='none')
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self) -> str:
        return f'{self.client_name} ({self.client_id})'

    @classmethod
    def generate_client_id(cls) -> str:
        """Return a fresh prefixed OAuth client identifier."""
        return f'{MCP_OAUTH_CLIENT_ID_PREFIX}{secrets.token_urlsafe(18)}'

    @property
    def uses_metadata_document(self) -> bool:
        """Return True when the client ID is the URL of a client ID metadata document."""
        return self.client_id.startswith('https://')


class McpOAuthGrant(TimestampedModel):
    """A user-approved OAuth 2.1 delegation for an MCP client.

    The projects it reaches, each with its own scope, are its
    :class:`McpOAuthGrantProject` rows (#2752).
    """

    client = models.ForeignKey(
        McpOAuthClient,
        on_delete=models.CASCADE,
        related_name='grants',
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='mcp_oauth_grants',
    )
    auto_add_new_projects = models.BooleanField(
        default=False,
        help_text=(
            'Add projects the user creates later to this connection with read access. '
            'Projects joined by invitation are never added.'
        ),
    )
    library_moderation_read = models.BooleanField(
        default=False,
        help_text=(
            'Moderator opt-in: the connection may read the crop-library moderation queue, '
            'without personal data (#2750). Only honored while the user is an active '
            'public-library moderator; never permits decisions.'
        ),
    )
    library_moderation_suggest = models.BooleanField(
        default=False,
        help_text=(
            'Moderator opt-in on top of library_moderation_read: the connection may store a '
            'suggested decision on a pending crop-library contribution (#2751). Only honored '
            'together with an honored library_moderation_read; never decides anything.'
        ),
    )
    resource = models.CharField(
        max_length=512,
        help_text='Normalized canonical MCP resource URI this grant is audience-bound to.',
    )
    last_used_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['user', 'revoked_at']),
        ]

    def __str__(self) -> str:
        return f'{self.client.client_name} ({self.user_id})'

    @property
    def is_revoked(self) -> bool:
        """Return True when this grant has been revoked."""
        return self.revoked_at is not None

    @property
    def status(self) -> str:
        """Return the resolved lifecycle status for API output."""
        return 'revoked' if self.is_revoked else 'active'

    def revoke(self) -> None:
        """Revoke this grant and all tokens issued under it atomically."""
        now = timezone.now()
        with transaction.atomic():
            if self.revoked_at is None:
                self.revoked_at = now
                self.save(update_fields=['revoked_at', 'updated_at'])
            self.access_tokens.filter(revoked_at__isnull=True).update(revoked_at=now)
            self.refresh_tokens.filter(revoked_at__isnull=True).update(revoked_at=now)
            self.authorization_codes.filter(used_at__isnull=True).update(used_at=now)

    def touch_last_used(self, *, now=None, min_interval_seconds: int = 60) -> None:
        """Coalesced last-used bookkeeping without bumping ``updated_at``."""
        moment = now or timezone.now()
        if (
            self.last_used_at is not None
            and (moment - self.last_used_at).total_seconds() < min_interval_seconds
        ):
            return
        self.last_used_at = moment
        type(self).objects.filter(pk=self.pk).update(last_used_at=moment)


class McpOAuthGrantProject(models.Model):
    """One project an MCP connection reaches, with the scope granted for it (#2752).

    Membership, an active project and the scope are re-checked on every request;
    losing one project ends access to that project only.
    """

    grant = models.ForeignKey(
        McpOAuthGrant,
        on_delete=models.CASCADE,
        related_name='grant_projects',
    )
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name='mcp_oauth_grant_projects',
    )
    scope = models.CharField(
        max_length=20,
        choices=ProjectApiToken.SCOPE_CHOICES,
        default=ProjectApiToken.SCOPE_READ,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['project__name', 'project_id']
        constraints = [
            models.UniqueConstraint(
                fields=['grant', 'project'],
                name='unique_mcp_oauth_grant_project',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.grant_id} → {self.project_id} ({self.scope})'


class McpProjectNotSelected(PermissionDenied):
    """Project-bound code ran for an MCP access token without a selected project.

    A Django ``PermissionDenied`` so that any such path fails closed with 403.
    """

    def __init__(self) -> None:
        super().__init__('No project is selected for this MCP request.')


class McpOAuthAuthorizationCode(models.Model):
    """Short-lived, single-use PKCE S256 authorization code."""

    grant = models.ForeignKey(
        McpOAuthGrant,
        on_delete=models.CASCADE,
        related_name='authorization_codes',
    )
    code_hash = models.CharField(max_length=64, unique=True, db_index=True, editable=False)
    redirect_uri = models.CharField(max_length=512)
    code_challenge = models.CharField(max_length=128)
    code_challenge_method = models.CharField(max_length=16, default='S256')
    resource = models.CharField(max_length=512)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']

    @classmethod
    def create_code(
        cls,
        *,
        grant: McpOAuthGrant,
        redirect_uri: str,
        code_challenge: str,
        resource: str,
        ttl_seconds: int = MCP_AUTH_CODE_TTL_SECONDS,
    ) -> tuple[McpOAuthAuthorizationCode, str]:
        """Create an authorization code and return ``(instance, raw_code)``."""
        raw_code = f'{MCP_OAUTH_AUTH_CODE_PREFIX}{secrets.token_urlsafe(MCP_TOKEN_ENTROPY_BYTES)}'
        code = cls.objects.create(
            grant=grant,
            code_hash=hash_mcp_token(raw_code),
            redirect_uri=redirect_uri,
            code_challenge=code_challenge,
            code_challenge_method='S256',
            resource=resource,
            expires_at=timezone.now() + timedelta(seconds=ttl_seconds),
        )
        return code, raw_code

    @property
    def is_expired(self) -> bool:
        """Return True when the authorization code has passed its expiry."""
        return timezone.now() >= self.expires_at


class McpOAuthAccessToken(models.Model):
    """Short-lived, audience-bound OAuth 2.1 access token for ``/api/mcp/``.

    Implements the same credential interface as :class:`ProjectApiToken` so
    reused DRF permissions, project context checks, throttles, and moderation
    rules behave identically across REST and MCP, while never permitting
    ``library_direct_edit``. Its project and scope are not stored: each tool
    call binds a copy of the token to one connected project and the scope
    granted for it at that moment (:meth:`bind_project`, #2752), so a change to
    the connection applies to tokens already issued.
    """

    _selected_project: Project | None = None
    _selected_scope: str | None = None

    grant = models.ForeignKey(
        McpOAuthGrant,
        on_delete=models.CASCADE,
        related_name='access_tokens',
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='mcp_oauth_access_tokens',
    )
    resource = models.CharField(max_length=512)
    token_hash = models.CharField(max_length=64, unique=True, db_index=True, editable=False)
    token_prefix = models.CharField(max_length=16, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(db_index=True)
    revoked_at = models.DateTimeField(null=True, blank=True, db_index=True)
    last_used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['grant', 'revoked_at']),
        ]

    def __str__(self) -> str:
        return f'MCP access token ({self.token_prefix}…)'

    @classmethod
    def create_token(
        cls,
        *,
        grant: McpOAuthGrant,
        ttl_seconds: int = MCP_ACCESS_TOKEN_TTL_SECONDS,
    ) -> tuple[McpOAuthAccessToken, str]:
        """Issue a fresh hashed access token bound to ``grant``."""
        raw_token = (
            f'{MCP_OAUTH_ACCESS_TOKEN_PREFIX}{secrets.token_urlsafe(MCP_TOKEN_ENTROPY_BYTES)}'
        )
        random_part = raw_token[len(MCP_OAUTH_ACCESS_TOKEN_PREFIX):]
        token = cls.objects.create(
            grant=grant,
            user=grant.user,
            resource=grant.resource,
            token_hash=hash_mcp_token(raw_token),
            token_prefix=random_part[:MCP_DISPLAY_PREFIX_LENGTH],
            expires_at=timezone.now() + timedelta(seconds=ttl_seconds),
        )
        return token, raw_token

    @property
    def is_expired(self) -> bool:
        """Return True when the token has passed its expiry."""
        return timezone.now() >= self.expires_at

    @property
    def is_revoked(self) -> bool:
        """Return True when the token or its parent grant is revoked."""
        return self.revoked_at is not None or self.grant.revoked_at is not None

    @property
    def read_throttle_ident(self) -> str:
        """Stable per-grant identifier so token refresh cannot reset read limits."""
        return f'mcp_grant_{self.grant_id}'

    def bind_project(self, project: Project, scope: str) -> McpOAuthAccessToken:
        """Return a copy of this token that acts on ``project`` with ``scope``.

        Callers pass a project the connection reaches right now, with its live
        scope; the copy never outlives the tool call it was made for.
        """
        bound = copy.copy(self)
        bound._selected_project = project
        bound._selected_scope = scope
        return bound

    @property
    def selected_project(self) -> Project | None:
        """The project this tool call acts on, or None when none is selected."""
        return self._selected_project

    @property
    def project(self) -> Project:
        """The selected project; fails closed when the call selected none."""
        if self._selected_project is None:
            raise McpProjectNotSelected()
        return self._selected_project

    @property
    def project_id(self) -> int:
        """Primary key of the selected project; fails closed like :attr:`project`."""
        return self.project.pk

    @property
    def scope(self) -> str:
        """Scope for the selected project; ``read`` while no project is selected."""
        return self._selected_scope or ProjectApiToken.SCOPE_READ

    def can_write(self) -> bool:
        """Return True when the granted scope permits mutating operations."""
        return self.scope in {ProjectApiToken.SCOPE_WRITE, ProjectApiToken.SCOPE_DELETE}

    def can_delete(self) -> bool:
        """Return True when the granted scope permits destructive operations."""
        return self.scope == ProjectApiToken.SCOPE_DELETE

    def edits_library_directly(self) -> bool:
        """OAuth 2.1 grants never bypass crop-library moderation (#952, #1650)."""
        return False

    def prepares_library_changes(self) -> bool:
        """OAuth 2.1 grants never prepare crop-library changes either (#2931)."""
        return False

    def reaches_library_entry_editor(self) -> bool:
        """OAuth 2.1 grants never reach the library entry editor (#2761, #2931)."""
        return False

    def reads_library_moderation(self) -> bool:
        """Whether this connection may read the crop-library moderation queue (#2750).

        Re-evaluated on every request like the API-token opt-in (#2503): the
        connection's switch alone is not enough, the user must still be an
        active public-library moderator. Permitted with any project scope,
        including ``read``, because queue access is read-only.
        """
        from crops.permissions import is_public_library_moderator

        user = self.user
        return bool(
            self.grant.library_moderation_read
            and user.is_active
            and is_public_library_moderator(user)
        )

    def writes_moderation_suggestions(self) -> bool:
        """Whether this connection may store suggested moderation decisions (#2751).

        Needs its own switch on top of the queue access, checked live like it,
        so losing the moderator role or the queue access ends it at once. Works
        with any project scope: a suggestion changes no project data.
        """
        return bool(self.grant.library_moderation_suggest and self.reads_library_moderation())

    @property
    def connection_label(self) -> str:
        """The name moderators see on a suggestion: the registered client's name."""
        return self.grant.client.client_name or self.grant.client.client_id

    def touch_last_used(self, *, now=None, min_interval_seconds: int = 60) -> None:
        """Coalesced usage timestamp update on both access token and parent grant."""
        moment = now or timezone.now()
        if (
            self.last_used_at is None
            or (moment - self.last_used_at).total_seconds() >= min_interval_seconds
        ):
            self.last_used_at = moment
            type(self).objects.filter(pk=self.pk).update(last_used_at=moment)
        self.grant.touch_last_used(now=moment, min_interval_seconds=min_interval_seconds)


class McpOAuthRefreshToken(models.Model):
    """Rotating OAuth 2.1 refresh token with reuse detection."""

    grant = models.ForeignKey(
        McpOAuthGrant,
        on_delete=models.CASCADE,
        related_name='refresh_tokens',
    )
    token_hash = models.CharField(max_length=64, unique=True, db_index=True, editable=False)
    token_prefix = models.CharField(max_length=16, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(db_index=True)
    revoked_at = models.DateTimeField(null=True, blank=True, db_index=True)
    replaced_by = models.OneToOneField(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='replaces',
    )

    class Meta:
        ordering = ['-created_at']

    def __str__(self) -> str:
        return f'MCP refresh token ({self.token_prefix}…)'

    @classmethod
    def create_token(
        cls,
        *,
        grant: McpOAuthGrant,
        ttl_seconds: int = MCP_REFRESH_TOKEN_TTL_SECONDS,
    ) -> tuple[McpOAuthRefreshToken, str]:
        """Issue a fresh hashed refresh token bound to ``grant``."""
        raw_token = (
            f'{MCP_OAUTH_REFRESH_TOKEN_PREFIX}{secrets.token_urlsafe(MCP_TOKEN_ENTROPY_BYTES)}'
        )
        random_part = raw_token[len(MCP_OAUTH_REFRESH_TOKEN_PREFIX):]
        token = cls.objects.create(
            grant=grant,
            token_hash=hash_mcp_token(raw_token),
            token_prefix=random_part[:MCP_DISPLAY_PREFIX_LENGTH],
            expires_at=timezone.now() + timedelta(seconds=ttl_seconds),
        )
        return token, raw_token

    @property
    def is_expired(self) -> bool:
        """Return True when the refresh token has passed its expiry."""
        return timezone.now() >= self.expires_at

    @property
    def is_revoked(self) -> bool:
        """Return True when the token or its parent grant is revoked."""
        return self.revoked_at is not None or self.grant.revoked_at is not None
