# Remote MCP Server Integration

OpenFarmPlanner exposes a standards-compliant remote **Model Context Protocol (MCP)**
server over Streamable HTTP (JSON-RPC 2.0) as an optional additional interface to the
public/agent REST API.

There is **no hosted AI model** and **no metered AI provider usage** in OpenFarmPlanner.
The user's own external AI client (such as ChatGPT, Claude, Claude Code, or another
compatible MCP client) supplies the model and calls OpenFarmPlanner strictly within the
permissions the user granted per project.

## Contents

- [Endpoint and transport](#endpoint-and-transport)
- [Authentication (OAuth 2.1 and API tokens)](#authentication-oauth-21-and-api-tokens)
- [Client identification: metadata documents and registration (#2748)](#client-identification-metadata-documents-and-registration-2748)
- [Client setup and verified compatibility](#client-setup-and-verified-compatibility)
- [Several projects per connection (#2752)](#several-projects-per-connection-2752)
- [Supported tools and API parity](#supported-tools-and-api-parity)
- [List responses (#2747)](#list-responses-2747)
- [Ongoing API-to-MCP maintenance workflow](#ongoing-api-to-mcp-maintenance-workflow)
- [Security model and rate limits](#security-model-and-rate-limits)
- [Privacy, external data transfer, and revocation](#privacy-external-data-transfer-and-revocation)
- [Infrastructure and cost implications](#infrastructure-and-cost-implications)

## Endpoint and transport

| Endpoint | Purpose |
| --- | --- |
| `POST /api/mcp` or `POST /api/mcp/` | MCP Streamable HTTP JSON-RPC 2.0 endpoint (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) |
| `GET /api/mcp/.well-known/oauth-protected-resource` | RFC 9728 OAuth 2.0 Protected Resource Metadata (also advertised via `WWW-Authenticate` on HTTP 401) |
| `GET /api/mcp/.well-known/oauth-authorization-server` | RFC 8414 OAuth 2.0 Authorization Server Metadata (also served at `/api/mcp/.well-known/openid-configuration`); advertises `client_id_metadata_document_supported: true` |
| `POST /api/mcp/oauth/register/` | RFC 7591 dynamic client registration for public PKCE clients that do not identify themselves with a client ID metadata document |
| `GET /api/mcp/oauth/authorize/` | OAuth 2.1 authorization entry point (redirects validated requests to `/app/mcp/authorize`) |
| `POST /api/mcp/oauth/token/` | OAuth 2.1 token exchange (`authorization_code` with PKCE `S256` and rotating `refresh_token`) |
| `POST /api/mcp/oauth/revoke/` | RFC 7009 token revocation |
| `GET /api/mcp/oauth/connections/`, `PATCH` / `DELETE /api/mcp/oauth/connections/<id>/` | Session-only self-service listing, editing (projects, permissions, automatic option; #2752) and revocation in **Account settings → API access** |

Root well-known aliases (`/.well-known/oauth-protected-resource`,
`/.well-known/oauth-protected-resource/api/mcp`,
`/.well-known/oauth-authorization-server`, and
`/.well-known/oauth-authorization-server/api/mcp`) are also wired in Django for direct
or reverse-proxy deployments that forward `/.well-known/oauth-*`. Under Uberspace's
default `/api` backend path mapping, RFC 9728 discovery works out of the box via the
`WWW-Authenticate: Bearer resource_metadata="https://<host>/api/mcp/.well-known/oauth-protected-resource"`
header returned on unauthenticated requests. If an external client ignores the
`resource_metadata` header and probes only root `/.well-known/oauth-*`, configure the
Ops reverse proxy to forward those two paths to Django as well.

Supported MCP protocol versions: `2025-11-25`, `2025-06-18`, and `2025-03-26`.
The server is stateless: `GET` and `DELETE` on `/api/mcp/` return `405 Method Not Allowed`
(`Allow: POST, OPTIONS`), JSON-RPC batch arrays are refused (`-32600`), non-JSON content
types return `415`, and payloads larger than `MCP_MAX_REQUEST_BYTES` (default 2 MiB)
return `413`.

## Authentication (OAuth 2.1 and API tokens)

### 1. OAuth 2.1 with PKCE (recommended for interactive external clients)

1. The MCP client calls `/api/mcp`, receives `401` with the RFC 9728 `WWW-Authenticate`
   metadata pointer and discovers the authorization endpoints. It identifies itself
   either with the https URL of its client ID metadata document as `client_id` (Claude,
   Claude Code) or registers as a public PKCE client via `POST /api/mcp/oauth/register/`
   ([client identification](#client-identification-metadata-documents-and-registration-2748)).
2. The browser opens `/api/mcp/oauth/authorize/` with `response_type=code`,
   `code_challenge_method=S256` (mandatory; `plain` is rejected), a registered
   `redirect_uri` (exact match; a loopback `http` redirect matches on any port), and
   optional RFC 8707 `resource`.
3. After signing in to OpenFarmPlanner (and accepting any pending legal consents), the
   user explicitly chooses **one or more active projects** with a **permission per
   project** (`read`, `write`, or `delete`, capped to the requested scope) on
   `/app/mcp/authorize`, reviews the external data-transfer notice, and approves or
   denies. A single project is preselected; among several, none is. Every permission
   starts at `read` even when the client requests every scope (Claude requests all
   advertised scopes); the user chooses more if needed. **Select all** only selects:
   the projects it adds get `read`, so `delete` is never granted to every project in
   one step. The optional **Automatically add new projects I create** is off by default
   (#2752, [details](#several-projects-per-connection-2752)). Moderators also see
   **Read moderation queue**, off by default (#2750), and below it **Add suggested
   decisions**, off by default and only switchable together with the queue access
   (#2751). The decision posts `projects: [{"project_id", "scope"}]`,
   `auto_add_new_projects` and, from moderators, `library_moderation_read` and
   `library_moderation_suggest`. Deprecated shim: a
   consent page loaded before #2752 still posts `project_id` with an optional
   `granted_scope` (default `read`, #2748); it can be removed once no such page can be
   open.
4. The client exchanges the single-use authorization code (60-second TTL) with its PKCE
   `code_verifier` for a short-lived access token (`ofp_mcp_at_…`, 1-hour TTL) and a
   rotating refresh token (`ofp_mcp_rt_…`, 30-day TTL).

OAuth 2.1 tokens are strictly audience-bound to `/api/mcp` and rejected on direct REST
endpoints. OAuth grants **never** enable `library_direct_edit` or
`library_prepare_changes`. A crop-library moderator
may switch on **Read moderation queue** (`library_moderation_read`) for the whole
connection ([moderation queue](#moderation-queue-for-moderators-2750)) and, with it,
**Add suggested decisions** (`library_moderation_suggest`,
[suggested decisions](#suggested-moderation-decisions-2751)).

### Client identification: metadata documents and registration (#2748)

Claude and Claude Code identify themselves with a **client ID metadata document**
(CIMD, draft-ietf-oauth-client-id-metadata-document, MCP authorization 2025-11-25):
their `client_id` is an https URL (`https://claude.ai/oauth/mcp-oauth-client-metadata`,
`https://claude.ai/oauth/claude-code-client-metadata`) that serves their name and
redirect URIs. Claude selects CIMD because the authorization server metadata
advertises `client_id_metadata_document_supported: true` and the auth method `none`.
Without it, Claude would register a new client on every fresh connection from
Anthropic's shared address range, and every Claude user would share the per-IP
registration limit. Dynamic registration stays available for every other client.

`farm/mcp/client_metadata.py` resolves such a `client_id` when the authorize endpoint,
the consent context or the consent decision validates a request:

- **URL:** `https` on the default port, ASCII only (an internationalized host name is
  given in its `xn--` form), a DNS name with a dot (no IP literal, no `localhost`), a
  path other than `/`, no `.`/`..` segments, no user info or fragment, at most 512
  characters.
- **Fetch, guarded against SSRF:** every address the name resolves to must be public
  (`ipaddress.is_global`, no multicast). IPv6 forms that carry an IPv4 address
  (IPv4-mapped, NAT64 `64:ff9b::/96`, SIIT, IPv4-compatible) are judged by that IPv4
  address; 6to4, Teredo and local-use NAT64 are refused. An unknown name and a
  non-public one get the same error; the detail is only logged. The connection is
  pinned to the checked address while TLS verifies the certificate against the original
  host name, so a second DNS answer cannot redirect it. No redirects are followed and no
  environment proxy is used. The request asks for `Accept-Encoding: identity`; the answer
  must be `200` `application/json` without any other `Content-Encoding`, at most 5 KiB as
  sent (the body is never decompressed).
- **Time and concurrency:** one wall-clock deadline of 5 s covers DNS, connect, the TLS
  handshake, the headers and the whole body. A per-fetch watchdog timer shuts the socket
  down when the deadline passes, whatever phase is running, so a host that sends a byte
  at a time cannot stretch any of them. DNS runs in a small thread pool so a request can
  give up on a hanging lookup. At most four fetches run at once per process; another
  cache miss meanwhile gets `429 temporarily_unavailable`. Together these bound how many
  workers slow hosts can hold, however many addresses an attacker uses.
- **Document:** a JSON object whose `client_id` equals the URL exactly, without
  `client_secret`, with `token_endpoint_auth_method` `none` (or absent), allowing
  `authorization_code` and `code` when it lists grant or response types (others such as
  Claude's `jwt-bearer` are ignored), and 1 to 10 `redirect_uris` that are either
  loopback `http` URIs or share the origin of the `client_id` URL. A missing or overlong
  `client_name` falls back to the host.
- **Cache and budget:** a validated document is cached (Django cache) for its
  `Cache-Control` `max-age`, bounded to 5 minutes to 24 hours (1 hour without one).
  Fetches that miss the cache draw on `mcp_oauth_client_metadata` (30 per hour per IP of
  the signing-in browser); a cached document is served regardless.
- **Storage:** validation never writes (the authorize and context endpoints are `GET`).
  The `McpOAuthClient` row, keyed by the URL, is created or refreshed only when a
  signed-in user approves, so all users of one client share one row and grants
  reference it as usual. Setting `is_active=False` on that row blocks the client
  before any fetch.
- **Consent page:** the document's name is self-asserted, so the page names the host of
  the `client_id` URL (`client_id_host`), for example "Claude Code (claude.ai)", and adds
  the loopback redirect host when it differs.

**Loopback redirects (RFC 8252 section 7.3).** Claude Code listens on an ephemeral port
and declares `http://localhost/callback` and `http://127.0.0.1/callback`. A loopback
`http` redirect URI (`localhost`, `127.0.0.1`, `::1`) matches a registered one when only
the port differs; host, path and query must be equal. This applies to dynamically
registered clients too. The code exchange still compares the exact `redirect_uri` of
the authorization request.

### 2. Project API tokens (`ofp_pat_…`)

Existing project-bound API tokens created under **Account settings → API access**
([agent-api.md](./agent-api.md)) work directly on `/api/mcp` via
`Authorization: Bearer ofp_pat_…` for MCP clients that support static bearer headers.
They preserve their exact project binding, scope (`read`/`write`/`delete`),
`library_direct_edit` opt-in of a superuser (#1650, #2404), the
`library_prepare_changes` opt-in of a crop-library moderator or superuser (#2931; a
moderator's legacy #2761 direct-edit token behaves the same), and moderator-only
`library_moderation_read` opt-in (#2503) with its second opt-in
`library_moderation_suggest` (#2751).

The browser agent login (`/agent-login/<token>/`) was removed in #1191 and was
never exposed via MCP.

## Client setup and verified compatibility

| Client | Auth mode | Setup & notes |
| --- | --- | --- |
| **Claude (web / desktop custom remote MCP connector)** | OAuth 2.1 (PKCE + RFC 9728/8414, client ID metadata document) | Add `https://<your-host>/api/mcp` as a remote MCP server. Claude discovers OAuth metadata, identifies itself with its client ID metadata document instead of registering, opens `/app/mcp/authorize` to select projects and a permission per project, and connects over Streamable HTTP. Note: if a deployment does not forward root `/.well-known/oauth-*` to Django and a client version probes only root well-known paths, add proxy routing for `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. |
| **ChatGPT (MCP connector / Developer Mode)** | OAuth 2.1 (PKCE + RFC 9728/8414/7591) | Add `https://<your-host>/api/mcp` as an MCP connector with OAuth authentication. Same RFC 9728/8414 discovery and root-proxy note as above. |
| **Claude Code / generic Streamable HTTP MCP clients & SDKs** | OAuth 2.1 or `ProjectApiToken` Bearer header | Point the client at `https://<your-host>/api/mcp` with either OAuth 2.1 or `Authorization: Bearer $OFP_TOKEN` (`claude mcp add --transport http openfarmplanner https://<your-host>/api/mcp`). Claude Code uses its client ID metadata document; loopback redirect URIs (`http://127.0.0.1:<port>/…`, `http://localhost:<port>/…`) match on any port per RFC 8252. |

Automated integration tests verify protocol interoperability against the Streamable HTTP
JSON-RPC 2.0 contract (`farm/tests/test_mcp_protocol.py` and `farm/tests/test_mcp_oauth.py`).
Live third-party connector behavior depends on each external vendor's current remote MCP
and OAuth discovery rollout; check the well-known proxy note above for your deployment host.

## Several projects per connection (#2752)

An OAuth connection (`McpOAuthGrant`) reaches the projects listed in its
`McpOAuthGrantProject` rows, each with its own permission. A `ProjectApiToken` stays
bound to its one project over REST and MCP.

- **Choosing the project per call.** Every tool that works with project data takes an
  optional `project_id` argument (added to every tool schema by `farm/mcp/registry.py`;
  tools without project data, such as the published crop library and plant families,
  are marked `project_scoped=False`). `farm/mcp/project_selection.py` resolves it before
  dispatch: with several connected projects it is **mandatory** and a call without it
  is refused with `project_id_required`; with exactly one it may be omitted, so
  connections from before #2752 keep working. A project that is not connected (or no
  longer reachable) is refused with `project_not_connected`, a connection without any
  reachable project with `no_connected_project`. Every refusal lists the connected
  projects (`id`, `name`, `scope`) and nothing else. There is no current project and
  no fallback. For an API token, a `project_id` other than its own project is refused.
- **Binding.** The access token stays project-free in the database. Per call the
  dispatcher binds a copy of it to the chosen project and that project's permission
  (`McpOAuthAccessToken.bind_project`) and passes the copy into the inner DRF request,
  so `get_active_project_or_400`, `ApiTokenAccessPermission` and every view see exactly
  one project and one scope. An unbound OAuth token has no project: reading it raises
  `McpProjectNotSelected` and `get_active_project_or_400` refuses, so nothing falls
  back to some project.
- **IDs from another project.** The inner request runs inside the chosen project, and
  every view resolves crop, bed, season, plan and import-draft IDs inside the active
  project. An ID from a different project, connected or not, is not found or rejected.
  `farm/tests/test_mcp_multi_project.py` checks this for every writing tool of the
  registry, with a positive control per tool.
- **Responses** of project tools carry `selected_project` (`id`, `name`, `scope`) in
  `structuredContent` and in the text content.
- **`list_connected_projects`** (`GET /api/agent/projects/`, scope `read`) lists the
  projects of the connection (or the token's one project) with ID, name and permission.
  **`get_agent_context`** describes the selected project.
- **`get_project_settings`** (`GET /api/project-settings/`, scope `read`) reads the
  planning settings of the selected project: region, currency, default bed length and
  width, season pattern and the succession rules (overlap with the harvest phase,
  minimum days after the start of harvest). It is read-only for every token and
  connection: an agent must not loosen a rule that blocks its own change. Members,
  invitations, exports, deletion and account settings stay session-only.
- **Editing a connection.** `PATCH /api/mcp/oauth/connections/<id>/` with `projects`
  and `auto_add_new_projects` replaces the selection; it applies from the next request
  on, also for access tokens already issued, because the token carries no project.
  Session authentication only, so neither an API token nor an MCP connection can reach
  it (a connection can never change itself or another connection), another user's connection is a 404, a revoked
  one a 409 (`connection_revoked`, checked again under a row lock), and an empty
  selection a 400. The edit dialog offers every permission; unlike the consent page it
  does not cap them at the scope the client once requested, because the owner decides
  in their own browser session. The token response's `scope` is the highest
  permission over the connected projects.
- **Automatic option.** With `auto_add_new_projects` on, a project the user creates
  (`POST /api/projects/` or a demo project) is added to the connection with `read`.
  Projects joined by invitation are never added.
- **Losing a project.** Every request checks per project that the project is active,
  not deleted and that the user is still a member; the permission comes from the live
  grant row. Leaving, removal from or deletion of one project ends access to that
  project only. A membership deletion also removes the project from the user's
  connections (`farm/mcp/signals.py`), so joining again later does not restore it.
- **Shared limits.** The read limit stays keyed per connection, the write limits per
  user; more projects do not raise them.

## Moderation queue for moderators (#2750)

A public-library moderator can let a connection read the crop-library moderation
queue, for example to have Claude pre-assess pending contributions. The switch
`McpOAuthGrant.library_moderation_read` belongs to the whole connection, not to a
project.

- **Consent.** The consent context returns `can_read_library_moderation`; only then
  does the page show **Read moderation queue**, off by default. The decision takes
  `library_moderation_read` (boolean, default `false`); from a user who is not a
  moderator, `true` is refused with `access_denied` and no grant is created, so a
  manipulated request cannot enable it.
- **Editing.** `PATCH /api/mcp/oauth/connections/<id>/` takes an optional
  `library_moderation_read`; when omitted the switch stays as it is, and `true` from
  a user who is not a moderator is a 400. The edit dialog shows the switch to
  moderators only and sends it only for them. The change applies from the next
  request on, also to access tokens already issued. The connection list returns the
  access in effect (switch on and the user still a moderator) as
  `library_moderation_read`, shown as a chip in **Account settings → API access**.
- **Live check.** `McpOAuthAccessToken.reads_library_moderation()` requires the
  switch, an active user and live moderator status on every request, like the API
  token opt-in; losing the role hides `list_moderation_queue` and
  `get_moderation_queue_item` from `tools/list` and refuses calls with 403 at once.
- **Any permission, no project.** Queue access is read-only and works with every
  project permission, including `read`. The two tools read no project data
  (`project_scoped=False`), so they need no `project_id` even with several projects.
- **Read only.** No tool approves, rejects or merges, and an OAuth token is refused
  on the REST decision endpoints. `library_direct_edit` and
  `library_prepare_changes` stay unavailable to connections, and no token or
  connection confirms a package of prepared changes (#2931).
- **No personal data.** Connections and API tokens get the minimized responses:
  contributors only as a per-response label such as `contributor_1` with their
  explicit UI language setting (`language`, or `null` when unknown, #3163), no
  reviewer, trust level, user ID, email address or note (flags such as
  `has_review_note` instead), and no `contributor` name filter. Details:
  [agent-api.md](./agent-api.md#moderation-queue-read-access-moderator-opt-in).

## Suggested moderation decisions (#2751)

With a second switch a moderator lets a connection add a **suggested decision** to a
pending contribution; the moderator confirms, changes or ignores it in the moderation
view. `McpOAuthGrant.library_moderation_suggest` (and
`ProjectApiToken.library_moderation_suggest`) is off by default and works only together
with `library_moderation_read`.

- **Consent and editing.** The consent page shows **Add suggested decisions** below
  **Read moderation queue** to moderators only, off and disabled until the queue access
  is on. The decision and `PATCH /api/mcp/oauth/connections/<id>/` take
  `library_moderation_suggest`; `true` without `library_moderation_read` is refused
  (`invalid_request` on the consent decision, 400 in the edit), and from a user who is
  not a moderator with `access_denied` / 400. Switching the queue access off in the
  edit switches suggestions off as well. The change applies to access tokens already
  issued, without reconnecting. The connection list returns the access in effect as
  `library_moderation_suggest`, shown as a second chip.
- **Live check.** `McpOAuthAccessToken.writes_moderation_suggestions()` requires the
  switch and `reads_library_moderation()` (active user, live moderator status) on every
  request; without it `suggest_moderation_decision` is missing from `tools/list` and a
  call is refused with 403.
- **Tool.** `suggest_moderation_decision` (`PUT
  /api/public-crops/moderation-queue/{id}/suggestion/`) takes `proposal_revision` and
  `entry_version` from `get_moderation_queue_item` (`review.proposal_revision`,
  `review.current_version`), `recommendation` (`approve`, `reject`, `unclear`), a
  plain-text `reason` (at most 1000 characters), optional `group_decisions`
  (`{group, decision, note}` per open field group, not with `reject`; a conflicting
  group cannot be suggested as `accept`), at most 10 public
  http(s) `sources` (no credentials, loopback or private-network hosts) and an optional `review_note_draft` (at most 2000 characters). A stale
  revision or version answers 409 `proposal_review_stale` with the current values; a
  decided contribution answers 409 `proposal_not_pending`. A new suggestion replaces the
  earlier one. It needs no project permission beyond `read` and no `project_id`
  (`project_scoped=False`), and it counts against the per-user write limits.
  `destructiveHint` is `true` because it replaces an earlier suggestion.
- **No effect.** A suggestion never changes the contribution, the library entry, its
  status, notifications or bulk-approval eligibility; approving, rejecting and merging
  stay session-only in the app. The response returns the stored suggestion without the
  connection name. Contributors never see suggestions, and the minimized queue responses
  of connections and tokens do not contain them. Moderation view, staleness and
  evaluation: [crop-library-architecture.md](./crop-library-architecture.md#suggested-moderation-decisions-2751).

## Supported tools and API parity

MCP tools dispatch directly through Django's URL resolver and the real DRF views
(`farm/mcp/dispatcher.py`) with zero duplicated agronomic logic, validation, pagination,
idempotency, or moderation code.

- **Versioned inventory:** `farm/mcp/registry.py` (`MCP_INVENTORY_VERSION`) maps **100%**
  of the externally accessible public/agent API surface:
  - **59 ordinary business tools** covering agent context, connected projects
    (`list_connected_projects`), read-only project settings (`get_project_settings`,
    #2752), project crops (list, get,
    create, replace, update, soft-delete, delete preview, undelete, history, duplicate
    check, seed-rate constraints, private plant-health mappings, moderated public library
    publish), read-only crop-library contributor views (`list_my_contributions`,
    `get_my_contribution`, and project-admin-only `list_project_contributions` /
    `get_project_contribution`, #2502), bounded two-step crop & supplier catalogue imports
    (`preview_crop_import`, `get_crop_import_draft`, `apply_crop_import`), moderator
    public-crop edits, and project reads for locations, fields, beds, seasons
    (`list_seasons`, `get_season`, #2693), planting plans (with `season_id`), tasks (with
    `season_id`), suppliers, crop supplier data, seed packages, crop companions, crop task
    templates, and plant families. The `season_id` of the planning tools is an `id` from
    `list_seasons`.
  - **Planting plans (#2695),** six of the ordinary tools: the read-only checks
    `suggest_beds`, `check_crop_rotation` and `check_timing_windows` (scope `read`),
    `preview_planting_plans` / `create_planting_plans` (scope `write`), which create
    planned plans in an existing season (at most 50 per call, `request_id` required so a
    retry never duplicates), and `update_planting_plan` (scope `write`), which changes the
    bed, dates, cultivation type, area or notes of a planned plan from the version last
    read (`expected_updated_at`). Bed capacity blocks; rotation and timing findings are
    warnings. Each call is one undoable history entry marked with the MCP client name.
    Contract: [`planting-plan-import-export.md`](planting-plan-import-export.md#api-tokens-and-mcp-connections-2695).
  - **Published crop library for every connection (#2693),** four of the ordinary tools:
    `list_public_crops` and
    `get_public_crop` (scope `read`; filters `q`, `name`, `variety`, `crop_species`,
    pagination) and `preview_public_crop_import` (scope `read`) show published entries
    only, never drafts, withdrawn or removed ones. `import_public_crop` (scope `write`)
    imports one entry into the selected project as a crop linked to it and never overwrites a
    project crop on its own: a matching crop answers 409 and the preview names it. Updating a
    linked crop (`mode: "update"`) takes `target_crop_id` (omitting it is deprecated and
    refused with 409 `multiple_linked_crops` when several project crops are linked). Agents
    should search the library and import a match before calling `create_crop`.
  - **13 library editor tools** (`preview_crop_public_sync`,
    `sync_crop_with_public_library`, `preview_crop_public_update`,
    `preview_crop_publish_public`, `preview_crop_publish_public_with_mappings`,
    `list_public_crop_versions`, `relink_public_crop_species`, and the crop species
    change drafts `list_crop_species_changes`, `get_crop_species_change`,
    `preview_crop_species_change`, `create_crop_species_change`,
    `update_crop_species_change`, `map_crop_species_change_entries`), visible and callable
    **only** when authenticating with an opted-in project API token. The first five
    need an active superuser's `library_direct_edit` token (`preview_crop_public_sync`
    takes the crop `id` and the required `public_crop_id` of the published entry to
    compare with, for a linked crop its `source_public_crop`); the other eight
    (`includes_moderator_direct_edit`, view attribute `api_token_library_editor_actions`)
    also work for a token that prepares changes (`library_prepare_changes`, or a
    moderator's legacy `library_direct_edit`) of an active crop-library moderator or
    superuser that expires by the end of the seventh day after its creation (#2761,
    #2931). Through such a token `relink_public_crop_species` and `update_public_crop`
    only **prepare** the change: the entry stays as it is, and the response's
    `prepared_change` (`status: "awaiting_confirmation"`, `package`, `package_name`)
    says it waits for a moderator's confirmation in the app
    ([agent-api.md](./agent-api.md#library-changes-through-a-token-prepared-changes-and-direct-edits)). The crop species change tools
    (#2762) draft a split, merge or swap, map its entries and read its preview with the
    same rules as the moderation page; they change only drafts the token's owner
    created; for other projects'
    crops the preview carries only ids and the names of changed fields, never names or
    values.
    A species an earlier committed merge or swap retired is neither an input nor an
    output of a new draft (`input_species_retired`/`output_species_retired`).
    Committing, reverting and cancelling a change have no tool and answer 403 to every
    token: they stay in the app. Such a token also makes `update_public_crop` and
    `replace_public_crop` prepare the change in the token's package instead of queuing
    an ordinary contribution; `base_version` is required, and protected, reviewed or
    curated values are prepared too, each needing its own decision in the app. Only a
    superuser's `library_direct_edit` token writes live.
  - **2 moderator `library_moderation_read` read-only tools** (`list_moderation_queue`,
    `get_moderation_queue_item`), visible and callable **only** for an active
    public-library moderator's opted-in `ProjectApiToken(library_moderation_read=True)`
    (#2503) or OAuth connection with **Read moderation queue** switched on (#2750); they
    work with `read` scope, never permit approvals, rejections, or other writes, and
    return no personal data of contributors or moderators.
  - **1 moderator `library_moderation_suggest` tool** (`suggest_moderation_decision`,
    #2751), visible and callable **only** with both moderator opt-ins on a token or
    connection; it stores a suggestion a moderator confirms in the app and decides
    nothing ([details](#suggested-moderation-decisions-2751)).
- **Explicit documented exclusions (`MCP_EXCLUDED_OPERATIONS`):**
  - `GET /api/agent/openapi.json` — REST OpenAPI discovery is replaced by native MCP
    `tools/list`.
- **Session-only operations stay excluded:** endpoints not opted into `api_token_actions`
  (such as account settings, token/OAuth management, project membership/invitations,
  global history restore, tabular exports, moderation decisions, and currently
  session-only mutations such as deleting planting plans, tasks and structure) are deliberately unreachable
  through MCP. Adding new external capabilities happens on the REST API first
  (`api_token_actions`), never as MCP-only business logic.

Every tool declares a `title` and the MCP annotations (`readOnlyHint`, `destructiveHint`,
`idempotentHint`, `openWorldHint`). **Destructive hint rule (#2748):** every tool that is
not read-only sets `destructiveHint: true`, because it changes, replaces, restores or
removes existing data (for example `replace_crop`, `update_crop`, `undelete_crop`,
`apply_crop_import`, `update_planting_plan`, `sync_crop_with_public_library`,
`relink_public_crop_species`), unless it is listed in `MCP_ADDITIVE_WRITE_TOOLS`: a `POST`
that only adds new records (`create_crop`, `preview_crop_import`, `import_public_crop`,
`create_planting_plans`). `test_mcp_api_parity.py` enforces the rule for every tool, so a
new write tool is destructive unless it is deliberately listed. Annotations are advisory
hints for client confirmation UX, never a security boundary — actual authorization is
enforced server-side by `ApiTokenAccessPermission` and the underlying DRF views on every
`tools/call`.

## List responses (#2747)

A list tool answers an AI client, whose context window is the scarce resource, so
its responses are kept small and carry paging information the client can act on.

**Compact records.** `list_crops`, `list_planting_plans`, `list_tasks` and
`list_public_crops` return compact records: the fields needed to identify, filter
and choose an entry. The tool always sends `compact=true` to the REST list
(new behavior goes to the REST API first, see [agent-api.md](./agent-api.md#compact-lists-and-crop-search-2747));
a client cannot switch it off, and REST responses for tokens and the browser are
unchanged by default. Notes, species translations and search names, supplier
offers, pinned library fields, layouts, findings and other long or nested values
are left out. The matching `get_crop`, `get_planting_plan`, `get_task` and
`get_public_crop` tools return the full record. The tool descriptions say so.
Other list tools (seasons, locations, fields, beds, suppliers, seed packages, ...)
already return small records and are unchanged.

**Search.** `list_crops` takes `q`, a free-text search over the crop name, variety
and every name of the linked crop species in every language (for example
"Tomate", "Tomato" or the regional "Paradeiser"), with the rules of
[search.md](./search.md). `list_public_crops` keeps its `q`, `name`, `variety`
and `crop_species` filters.

**Paging.** A compact list holds 50 records per page unless `page_size` is set
(REST default: 100; maximum 1000 for both). Every paginated list tool replaces
the REST `next` and `previous` URLs, which an MCP credential cannot call, with
`count`, `page`, `page_size`, `total_pages`, `next_page` and `previous_page`; the
client requests `next_page` as `page` until it is `null`.

**Public origin.** The inner request a tool call is dispatched through
(`InternalRequest` in `farm/mcp/dispatcher.py`) reports the scheme and host of the
outer request, which Django derives from `SECURE_PROXY_SSL_HEADER` and
`USE_X_FORWARDED_HOST`. A link built during a tool call therefore names the public
`https://` origin; a bare `HttpRequest` would answer `http://` and the internal
host.

**Size budget.** The tests in `farm/tests/test_mcp_protocol.py`
(`McpCompactListTests`) enforce, on the JSON-RPC response body a client receives
(the result carries the payload as text and as structured content, so the body
counts it twice):

| Budget | Limit | Roughly |
| --- | --- | --- |
| One default page (50 records) of a compact list | 60,000 bytes | 15,000 tokens |
| All 160 records of a project, read page by page | 175,000 bytes | 44,000 tokens |

The fixture is 160 crops with realistic Markdown notes and species names,
synonyms and regional names in seven languages, plus 160 planting plans, 160
tasks (both with notes) and 160 library entries with translations; each of the four
lists is measured against the same limits. For comparison, the full crop records
of the same 161 crops came to about 1.1 MB. Raise a limit only after checking that
a new field is needed to identify, filter or choose an entry.

## Ongoing API-to-MCP maintenance workflow

`farm/tests/test_mcp_api_parity.py` runs in standard backend CI and compares
`farm/mcp/registry.py` against the live OpenAPI schema and Django URLconf
(`collect_live_api_operations()`). Whenever a PR adds, renames, or removes any
`api_token_actions`, `api_token_library_admin_actions`,
`api_token_moderation_read_actions` or `api_token_moderation_suggest_actions` endpoint:

1. Update `farm/mcp/registry.py` (add/update/remove the corresponding `McpToolSpec`, or
   document a protocol-only exclusion in `MCP_EXCLUDED_OPERATIONS`) and bump
   `MCP_INVENTORY_VERSION`.
2. Update `farm/tests/test_public_api_schema.py` (for ordinary public operations) and
   confirm `farm/tests/test_mcp_api_parity.py` passes.
3. Update `docs/mcp.md` if tool categories or user-visible capabilities changed.

## Security model and rate limits

- **Hashed credentials at rest:** authorization codes, access tokens, and refresh tokens
  are stored solely as keyed HMAC-SHA256 digests (`django.utils.crypto.salted_hmac`);
  plaintext values are never stored or logged.
- **Replay & rotation defense:** replaying a single-use authorization code or an already
  rotated refresh token immediately revokes the entire `McpOAuthGrant` and all of its
  tokens.
- **Live authorization re-checks:** every MCP request and refresh re-checks user
  `is_active`, audience (`resource`), active `is_superuser` or, for a moderator's
  token, live moderator status and a bounded expiry (for `library_prepare_changes`
  PATs and a moderator's legacy `library_direct_edit` PATs, #2761, #2931), and live public-library moderator permission (for `library_moderation_read`
  PATs and connections, #2750, and `library_moderation_suggest`, #2751). Every tool call re-checks, for the project it acts on, project active/not-deleted
  status, live `ProjectMembership` and the permission granted for that project (#2752).
- **Transport & origin protection:** incoming `Origin` headers are validated against the
  server origin and `MCP_ALLOWED_ORIGINS` / `CORS_ALLOWED_ORIGINS` (DNS-rebinding
  defense); disallowed origins are rejected with HTTP 403.
- **Shared rate limits and import bounds (#2376, #2378):**
  - Mutating MCP tool calls share the exact same per-user write budget
    (`user_write_burst`, `user_write`, and `library_write` / `library_admin_token_write`)
    with browser sessions and REST API tokens. Exceeding a limit returns HTTP `429` with
    `Retry-After`, `RateLimit`, and `RateLimit-Policy` headers and logs one line to
    `config.throttle_log`.
  - Read MCP tool calls draw on `api_token_read`, keyed per OAuth grant (so refreshing
    an access token never resets the read limit) or per `ProjectApiToken`.
  - Crop imports enforce the exact same 500-row batch ceiling and per-project concurrency
    slot shared with REST and spreadsheet imports.
  - OAuth registration, token exchange, and revocation endpoints carry dedicated IP
    throttles (`mcp_oauth_register`, `mcp_oauth_token`, `mcp_oauth_revoke`); fetches of
    client ID metadata documents that miss the cache carry `mcp_oauth_client_metadata`.
  - **Limits for shared address ranges (#2748).** Code exchanges and refreshes of every
    Claude user arrive from Anthropic's shared egress range, so `mcp_oauth_token` allows
    300 requests per minute per IP (was 60): a burst of 300 connections or refreshes in
    one minute, about 18,000 per hour, behind one address. Abuse protection holds
    because codes and tokens are 256-bit secrets compared as keyed digests (guessing is
    infeasible), a failed request costs one indexed lookup, and replay revokes the
    grant. `mcp_oauth_register` stays at 20 per hour per IP: Claude no longer registers
    (it uses its metadata document), and each registration stores a client row, so a
    higher limit would only let one address create more unused rows. The browser
    endpoints (authorize, consent) are per user; their metadata fetches are per IP of
    the browser. All three limits can be overridden with `THROTTLE_MCP_OAUTH_TOKEN`,
    `THROTTLE_MCP_OAUTH_REGISTER` and `THROTTLE_MCP_OAUTH_CLIENT_METADATA`.

## Privacy, external data transfer, and revocation

Connecting an external AI client sends data from the **selected projects** (crops,
growing areas, planting plans, tasks, suppliers, and non-secret metadata within the
granted scope) to that external client and its AI provider under their terms and privacy
policy. The privacy policy names such connections under "Data sharing" and
"Third-country transfers" (version 2026-12-18, #2748; information only, no renewed
consent). Users find the connection guide in the manual chapter **Connect AI
assistants** (`frontend/src/manual/content/<lang>/ai-assistants.md`), linked from
**Account settings → API access**; it is public and serves as the documentation URL of a
connector directory listing.

- An API token shares one project. An OAuth connection shares only the projects the user
  selected, each within its own permission, and never names any other project.
  Granting more in the edit dialog (another project, a higher permission or the
  automatic option) shows the same data-transfer notice as the consent page.
- **Members appear by name only.** The email address of a project member is never part of
  an MCP or API-token response, because only the person who connected the client agreed to
  share data with its AI provider. Authors (`created_by_user`, `updated_by_user`,
  `rotation_conflict_accepted_by_user`) are reduced to `id`, `display_name` and
  `display_label`; a member without a name is labelled `Member #<id>`, never by username
  (derived from the address). The `actor_label` and `history_user` of crop history entries
  follow the same rule, and contribution, moderation and task responses carry no addresses
  at all. The moderation queue goes further and carries no person at all (#2750,
  [details](#moderation-queue-for-moderators-2750)). Browser sessions are unchanged. `farm/tests/test_token_member_privacy.py` calls
  every read tool and fails if a member address appears (#2746).
- Write actions are recorded in project history under the authorizing user's account.
- **Immediate revocation:** open **Account settings → API access** and click **Revoke**
  next to the MCP connection (or API token). Revocation takes effect immediately and
  invalidates all associated access and refresh tokens. Clients can also call
  `POST /api/mcp/oauth/revoke/`. Removing a user from a project immediately ends access
  to that project for all of that user's API tokens and MCP connections; the other
  projects of a connection stay usable.

## Infrastructure and cost implications

OpenFarmPlanner runs zero model inference and incurs zero external AI API fees for MCP.
All MCP traffic is ordinary Django/DRF JSON-RPC traffic bounded by existing per-user
write/read rate limits, 2 MiB max request size, 500-row import limits, and per-project
import concurrency slots.
