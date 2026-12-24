"""Scope and surface enforcement for project-bound API tokens.

The rule set is deliberately deny-by-default: a view is unreachable with an API
token unless it explicitly declares ``api_token_actions``. New endpoints are
therefore invisible to agents until someone consciously opts them in, rather
than being exposed by the mere act of existing.

Three independent checks apply to every token-authenticated request:

1. **Surface** — the view/action must be on the allowlist.
2. **Delete actions** — destructive or restorative actions require a dedicated
   delete scope and an allowlist marker, so write tokens cannot destroy data.
3. **Scope** — ``read`` tokens may only use safe (non-mutating) HTTP methods.

A view may additionally list ``api_token_library_admin_actions``: crop-library
reads and syncs reachable only by a token whose superuser owner opted it into
direct library edits (``ProjectApiToken.edits_library_directly``, #1650), or
``api_token_library_editor_actions``: library entry editor actions (history,
crop species correction) that a token preparing library changes reaches as
well (``ProjectApiToken.reaches_library_entry_editor``, #2761, #2931), or
``api_token_moderation_read_actions``: strictly read-only moderation-queue
endpoints reachable only by a token whose moderator owner opted it into
moderation queue reads (``ProjectApiToken.reads_library_moderation``, #2503),
or ``api_token_moderation_suggest_actions``: the write that stores a suggested
moderation decision, reachable only by a token or connection with the second
moderator opt-in (``writes_moderation_suggestions``, #2751). That write needs
no project write scope, because it changes no project data and decides
nothing; the opt-in is its permission.
"""

from __future__ import annotations

from rest_framework import permissions

from farm.models import McpOAuthAccessToken, ProjectApiToken

# Verbs that never change data. Anything outside this set requires a `write`
# token; DELETE and marked restorative actions additionally require the
# dedicated delete scope.
SAFE_METHODS = frozenset(permissions.SAFE_METHODS)
# The only verbs a suggestion action may use without a write scope (#2751).
SUGGESTION_METHODS = frozenset({'PUT'})

ProjectScopedCredential = ProjectApiToken | McpOAuthAccessToken


def get_request_api_token(request) -> ProjectScopedCredential | None:
    """Return the project-scoped token backing this request, or None.

    Accepts both :class:`ProjectApiToken` and :class:`McpOAuthAccessToken` so
    permissions, project binding, rate limits, and crop-library moderation
    behave identically across REST and internal MCP dispatch.

    :param request: DRF request.
    :return: The authenticating project-scoped credential, or None.
    """
    auth = getattr(request, 'auth', None)
    return auth if isinstance(auth, ProjectApiToken | McpOAuthAccessToken) else None


def is_ordinary_api_credential(request) -> bool:
    """Whether the request is authenticated by a token without library direct edit.

    Ordinary tokens and MCP connections read only the published crop library:
    drafts, withdrawn and removed entries, and the extra context a moderator or
    contributor sees about them, stay hidden even when the token owner is a
    library moderator. A superuser's direct-edit token keeps its wider view.

    :param request: DRF request.
    :return: True for a token that has not opted into direct library edits.
    """
    token = get_request_api_token(request)
    return token is not None and not token.edits_library_directly()


DECLARED_CLIENT_TYPE_HEADER = 'HTTP_X_CLIENT_DECLARED_TYPE'
DECLARED_AGENT_CLIENT_TYPE = 'agent'


def client_declared_as_agent(request) -> bool:
    """Whether this request opted into declaring itself an automated/agent client.

    Purely a self-declaration, never trusted for anything security-relevant
    — any client can send or omit the header at will. It only flags a
    crop-library submission for moderators as `origin_declared_agent`; it no
    longer changes any rate limit (#2376). See docs/account-trust-levels.md.
    """
    header_value = request.META.get(DECLARED_CLIENT_TYPE_HEADER, '')
    return header_value.strip().lower() == DECLARED_AGENT_CLIENT_TYPE


def _resolve_action(request, view) -> str:
    """Return the allowlist key for this request.

    ViewSets are keyed by their action name (``list``, ``partial_update``, a
    custom ``@action`` method name, …); plain ``APIView`` subclasses have no
    action, so their lowercase HTTP method is used instead.
    """
    action = getattr(view, 'action', None)
    if action:
        return action
    return request.method.lower()


def _opted_in_actions(token: ProjectScopedCredential, view) -> set[str]:
    """The view's actions this credential reaches, apart from the suggestion write."""
    allowed_actions = set(getattr(view, 'api_token_actions', None) or ())
    if token.edits_library_directly():
        allowed_actions |= set(getattr(view, 'api_token_library_admin_actions', ()))
    if token.reaches_library_entry_editor():
        allowed_actions |= set(getattr(view, 'api_token_library_editor_actions', ()))
    if token.reads_library_moderation():
        allowed_actions |= set(getattr(view, 'api_token_moderation_read_actions', ()))
    return allowed_actions


class ApiTokenAccessPermission(permissions.BasePermission):
    """Restrict token-authenticated requests to explicitly allowlisted surfaces.

    Session-authenticated requests pass through untouched — this class only
    ever narrows what an API token can reach, never what a signed-in user can.
    """

    def has_permission(self, request, view) -> bool:
        """Apply the surface, verb, and scope rules to token-authenticated requests."""
        token = get_request_api_token(request)
        if token is None:
            return True

        allowed_actions = _opted_in_actions(token, view)
        suggest_actions: set[str] = set()
        if token.writes_moderation_suggestions():
            suggest_actions = set(getattr(view, 'api_token_moderation_suggest_actions', ()))
        allowed_actions |= suggest_actions
        if not allowed_actions:
            self.message = 'This endpoint is not available for API tokens.'
            return False

        action = _resolve_action(request, view)
        if action not in allowed_actions:
            self.message = f"The action '{action}' is not available for API tokens."
            return False
        if action in suggest_actions and request.method in SUGGESTION_METHODS:
            # The suggestion opt-in is the permission; no project scope applies (#2751).
            return True

        delete_actions = getattr(view, 'api_token_delete_actions', set())
        if (request.method == 'DELETE' or action in delete_actions) and not token.can_delete():
            self.message = "This API token cannot delete data; 'delete' scope is required."
            return False

        if request.method not in SAFE_METHODS and not token.can_write():
            self.message = "This API token has read-only scope; 'write' is required."
            return False

        return True
