"""Decides when a public-crop-library contribution must go through the
moderation queue (`PublicCropChangeProposal`) instead of applying live.

See docs/account-trust-levels.md and the "Legacy reviewed change proposals"
section of docs/crop-library-architecture.md.
"""

from __future__ import annotations

from contextlib import ExitStack
from typing import TYPE_CHECKING, Any

from django.conf import settings
from rest_framework import status
from rest_framework.response import Response

from accounts.models import AccountTrustProfile
from accounts.trust import contributor_trust_enabled, resolve_trust_level
from config.responses import api_error_response
from farm.agent_api.permissions import client_declared_as_agent, get_request_api_token
from farm.services.public_crop_contribution_policy import (
    TIER_CONTRIBUTIONS_DISABLED,
    ContributionPolicy,
)
from farm.services.public_crops import public_crop_revision_origin

if TYPE_CHECKING:
    from rest_framework.request import Request


def requires_moderation_queue(request: Request) -> bool:
    """Whether this request's crop-library contribution must be queued for review.

    Used by the moderator-only library editor and version restores; project
    contributions are routed per field group by
    ``farm.services.public_crop_contribution_policy`` instead (#2419).

    True for any API-token-authenticated write (regardless of scope — a
    project's own established members still queue when writing through a
    token) and for any session user whose account is not explicitly
    established. Age and project activity never make an account established
    (#2413). Established, session-authenticated users keep the existing
    direct-edit/publish behavior. The one token exception is a token whose
    superuser owner opted it into direct library edits
    (`ProjectApiToken.edits_library_directly`, #1650); it never follows from
    trust. The library entry editor additionally lets a moderator's direct-edit
    token write live, see ``entry_editor_requires_moderation_queue`` (#2761).
    """
    token = get_request_api_token(request)
    if token is not None:
        return not token.edits_library_directly()
    return _account_requires_moderation_queue(getattr(request, 'user', None))


def _account_requires_moderation_queue(user: Any) -> bool:
    """Whether a signed-in account's own library edits are queued for review."""
    if user is None or not user.is_authenticated:
        return False
    # Restricted accounts (#2419) are queued like every other non-trusted one.
    return resolve_trust_level(user) != AccountTrustProfile.TRUST_ESTABLISHED


def entry_editor_requires_moderation_queue(request: Request) -> bool:
    """``requires_moderation_queue`` for the library entry editor (``PUT``/``PATCH``).

    A crop-library moderator's direct-edit token (#2761) edits live exactly
    when its owner's own browser edit would: the token's opt-in and the
    owner's live role and trust level must both allow it. A superuser's
    direct-edit token keeps the #1650 exception, which never follows from
    trust; every other token queues.
    """
    token = get_request_api_token(request)
    if token is not None and token.edits_library_entries_directly():
        if token.edits_library_directly():
            return False
        return _account_requires_moderation_queue(getattr(request, 'user', None))
    return requires_moderation_queue(request)


def library_contributions_disabled_response(policy: ContributionPolicy) -> Response | None:
    """Refuse a library contribution of an account a moderator disabled (#2419).

    Private project work, reports and discussions stay available.
    """
    if not policy.contributions_disabled:
        return None
    return api_error_response(
        code='library_contributions_disabled',
        detail='Crop-library contributions are disabled for this account.',
        status_code=status.HTTP_403_FORBIDDEN,
    )


def library_contributions_disabled_for_request(request: Request) -> Response | None:
    """``library_contributions_disabled_response`` for the request's caller."""
    user = getattr(request, 'user', None)
    if user is None or not user.is_authenticated or not contributor_trust_enabled():
        return None
    if resolve_trust_level(user) != AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED:
        return None
    return library_contributions_disabled_response(
        ContributionPolicy(tier=TIER_CONTRIBUTIONS_DISABLED, user=user),
    )


def describe_contribution_origin(request: Request) -> tuple[bool, bool]:
    """Return (origin_api, origin_declared_agent) for a proposal's provenance flags."""
    origin_api = get_request_api_token(request) is not None
    origin_declared_agent = client_declared_as_agent(request)
    return origin_api, origin_declared_agent


def request_api_token_prefix(request: Request) -> str:
    """The display prefix of the project API token behind the request, or ``''``.

    MCP OAuth access tokens rotate within minutes, so their prefix would name
    nothing a moderator could recognize; only project API tokens are named.
    """
    from farm.models import ProjectApiToken

    token = get_request_api_token(request)
    return token.token_prefix if isinstance(token, ProjectApiToken) else ''


class ContributionOriginMixin:
    """Stamp public-crop revisions written by this request with its origin.

    Listed before the DRF view base so the origin is known once the request is
    authenticated and is reset however the request ends.
    """

    _WRITE_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})

    def dispatch(self, request: Any, *args: Any, **kwargs: Any) -> Any:
        with ExitStack() as stack:
            self._origin_stack = stack
            try:
                return super().dispatch(request, *args, **kwargs)
            finally:
                self._origin_stack = None

    def initial(self, request: Request, *args: Any, **kwargs: Any) -> None:
        super().initial(request, *args, **kwargs)
        stack = getattr(self, '_origin_stack', None)
        if stack is None or request.method not in self._WRITE_METHODS:
            return
        origin_api, origin_declared_agent = describe_contribution_origin(request)
        if origin_api or origin_declared_agent:
            stack.enter_context(public_crop_revision_origin(
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                api_token_prefix=request_api_token_prefix(request),
            ))


def base_version_required_response() -> Response:
    """A direct token write names the entry version it is based on (#1650).

    Browser edits may omit it for compatibility; automated writes must not
    overwrite a version they never read.
    """
    return api_error_response(
        code='base_version_required',
        detail='API token writes to the crop library must send base_version.',
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def pending_queue_limit_exceeded(request: Request) -> bool:
    """Whether this request's author already has too many proposals awaiting review.

    Bounds how far a single account (or, more likely in practice, a token
    routed into the queue by `requires_moderation_queue`) can flood the
    moderation queue while contributions are still pending a human decision.
    Rejecting new proposals here is independent of the write-rate throttles
    (`accounts.throttling.UserWriteRateThrottle` and
    `LibraryWriteRateThrottle`): those bound requests per hour, this bounds
    standing backlog regardless of how slowly it was built up.
    """
    from farm.models import PublicCropChangeProposal

    user = getattr(request, 'user', None)
    if user is None or not user.is_authenticated:
        return False
    limit = int(getattr(settings, 'PUBLIC_CROP_MAX_PENDING_PROPOSALS_PER_USER', 20))
    pending_count = PublicCropChangeProposal.objects.filter(
        proposed_by=user,
        status=PublicCropChangeProposal.STATUS_PENDING,
    ).count()
    return pending_count >= limit


def truncate_proposal_summary(summary: str) -> str:
    """Fit a composed summary into `PublicCropChangeProposal.summary`.

    The field is a `CharField(max_length=240)` while a crop's name and variety
    are 200 characters each, so a label built from both can exceed it. Django
    does not truncate on save and PostgreSQL rejects the oversized value, so
    the caller has to clamp it.
    """
    from farm.models import PublicCropChangeProposal

    max_length = PublicCropChangeProposal._meta.get_field('summary').max_length
    if len(summary) <= max_length:
        return summary
    return summary[: max_length - 1] + '…'
