# Remote MCP Server Integration

OpenFarmPlanner exposes a standards-compliant remote **Model Context Protocol (MCP)**
server over Streamable HTTP (JSON-RPC 2.0) as an optional additional interface to the
public/agent REST API.

There is **no hosted AI model** and **no metered AI provider usage** in OpenFarmPlanner.
The user's own external AI client (such as ChatGPT, Claude, Claude Code, or another
compatible MCP client) supplies the model and calls OpenFarmPlanner strictly within the
user's project-bound permissions.

## Contents

- [Endpoint and transport](#endpoint-and-transport)
- [Authentication (OAuth 2.1 and API tokens)](#authentication-oauth-21-and-api-tokens)
- [Client setup and verified compatibility](#client-setup-and-verified-compatibility)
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
| `GET /api/mcp/.well-known/oauth-authorization-server` | RFC 8414 OAuth 2.0 Authorization Server Metadata (also served at `/api/mcp/.well-known/openid-configuration`) |
| `POST /api/mcp/oauth/register/` | RFC 7591 dynamic client registration for public PKCE clients |
| `GET /api/mcp/oauth/authorize/` | OAuth 2.1 authorization entry point (redirects validated requests to `/app/mcp/authorize`) |
| `POST /api/mcp/oauth/token/` | OAuth 2.1 token exchange (`authorization_code` with PKCE `S256` and rotating `refresh_token`) |
| `POST /api/mcp/oauth/revoke/` | RFC 7009 token revocation |
| `GET` / `DELETE /api/mcp/oauth/connections/` | Session-only self-service listing and revocation in **Account settings → API access** |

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
   metadata pointer, discovers authorization endpoints, and optionally registers as a
   public PKCE client via `POST /api/mcp/oauth/register/`.
2. The browser opens `/api/mcp/oauth/authorize/` with `response_type=code`,
   `code_challenge_method=S256` (mandatory; `plain` is rejected), exact registered
   `redirect_uri`, and optional RFC 8707 `resource`.
3. After signing in to OpenFarmPlanner (and accepting any pending legal consents), the
   user explicitly chooses **one active project** and a **permission scope** (`read`,
   `write`, or `delete`, capped to the requested scope) on `/app/mcp/authorize`, reviews
   the external data-transfer notice, and approves or denies.
4. The client exchanges the single-use authorization code (60-second TTL) with its PKCE
   `code_verifier` for a short-lived access token (`ofp_mcp_at_…`, 1-hour TTL) and a
   rotating refresh token (`ofp_mcp_rt_…`, 30-day TTL).

OAuth 2.1 tokens are strictly audience-bound to `/api/mcp` and rejected on direct REST
endpoints. OAuth grants **never** enable `library_direct_edit` or
`library_moderation_read`.

### 2. Project API tokens (`ofp_pat_…`)

Existing project-bound API tokens created under **Account settings → API access**
([agent-api.md](./agent-api.md)) work directly on `/api/mcp` via
`Authorization: Bearer ofp_pat_…` for MCP clients that support static bearer headers.
They preserve their exact project binding, scope (`read`/`write`/`delete`),
superuser-only `library_direct_edit` opt-in (#1650, #2404), and moderator-only
`library_moderation_read` opt-in (#2503).

The retired browser `agent-login` flow is not used and never exposed via MCP.

## Client setup and verified compatibility

| Client | Auth mode | Setup & notes |
| --- | --- | --- |
| **Claude (web / desktop custom remote MCP connector)** | OAuth 2.1 (PKCE + RFC 9728/8414/7591) | Add `https://<your-host>/api/mcp` as a remote MCP server. Claude discovers OAuth metadata, opens `/app/mcp/authorize` to select one project and scope, and connects over Streamable HTTP. Note: if a deployment does not forward root `/.well-known/oauth-*` to Django and a client version probes only root well-known paths, add proxy routing for `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`. |
| **ChatGPT (MCP connector / Developer Mode)** | OAuth 2.1 (PKCE + RFC 9728/8414/7591) | Add `https://<your-host>/api/mcp` as an MCP connector with OAuth authentication. Same RFC 9728/8414 discovery and root-proxy note as above. |
| **Claude Code / generic Streamable HTTP MCP clients & SDKs** | OAuth 2.1 or `ProjectApiToken` Bearer header | Point the client at `https://<your-host>/api/mcp` with either OAuth 2.1 or `Authorization: Bearer $OFP_TOKEN`. Loopback redirect URIs (`http://127.0.0.1:<port>/…`, `http://localhost:<port>/…`) are permitted for local OAuth clients per RFC 8252. |

Automated integration tests verify protocol interoperability against the Streamable HTTP
JSON-RPC 2.0 contract (`farm/tests/test_mcp_protocol.py` and `farm/tests/test_mcp_oauth.py`).
Live third-party connector behavior depends on each external vendor's current remote MCP
and OAuth discovery rollout; check the well-known proxy note above for your deployment host.

## Supported tools and API parity

MCP tools dispatch directly through Django's URL resolver and the real DRF views
(`farm/mcp/dispatcher.py`) with zero duplicated agronomic logic, validation, pagination,
idempotency, or moderation code.

- **Versioned inventory:** `farm/mcp/registry.py` (`MCP_INVENTORY_VERSION`) maps **100%**
  of the externally accessible public/agent API surface:
  - **57 ordinary business tools** covering agent context, project crops (list, get,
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
    imports one entry into the bound project as a crop linked to it and never overwrites a
    project crop on its own: a matching crop answers 409 and the preview names it. Agents
    should search the library and import a match before calling `create_crop`.
  - **7 superuser `library_direct_edit` tools** (`preview_crop_public_sync`,
    `sync_crop_with_public_library`, `preview_crop_public_update`,
    `preview_crop_publish_public`, `preview_crop_publish_public_with_mappings`,
    `list_public_crop_versions`, `relink_public_crop_species`), visible and callable
    **only** when authenticating with an active superuser's opted-in
    `ProjectApiToken(library_direct_edit=True)`.
  - **2 moderator `library_moderation_read` read-only tools** (`list_moderation_queue`,
    `get_moderation_queue_item`), visible and callable **only** when authenticating with
    an active public-library moderator's opted-in
    `ProjectApiToken(library_moderation_read=True)` (works with `read` scope; never
    permits approvals, rejections, or other writes; #2503).
- **Explicit documented exclusions (`MCP_EXCLUDED_OPERATIONS`):**
  - `GET /api/agent/openapi.json` — REST OpenAPI discovery is replaced by native MCP
    `tools/list`.
- **Session-only operations stay excluded:** endpoints not opted into `api_token_actions`
  (such as account settings, token/OAuth management, project membership/invitations,
  global history restore, tabular exports, moderation decisions, and currently
  session-only mutations such as deleting planting plans, tasks and structure) are deliberately unreachable
  through MCP. Adding new external capabilities happens on the REST API first
  (`api_token_actions`), never as MCP-only business logic.

Every tool declares MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
`openWorldHint`). Annotations are advisory hints for client confirmation UX, never a
security boundary — actual authorization is enforced server-side by
`ApiTokenAccessPermission` and the underlying DRF views on every `tools/call`.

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
`api_token_actions`, `api_token_library_admin_actions`, or
`api_token_moderation_read_actions` endpoint:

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
  `is_active`, project active/not-deleted status, live `ProjectMembership`, audience
  (`resource`), scope, active `is_superuser` (for `library_direct_edit` PATs), and live
  public-library moderator permission (for `library_moderation_read` PATs).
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
    throttles (`mcp_oauth_register`, `mcp_oauth_token`, `mcp_oauth_revoke`).

## Privacy, external data transfer, and revocation

Connecting an external AI client sends data from the **selected project** (crops,
growing areas, planting plans, tasks, suppliers, and non-secret metadata within the
granted scope) to that external client and its AI provider under their terms and privacy
policy.

- Only one project is shared per OAuth connection or API token.
- **Members appear by name only.** The email address of a project member is never part of
  an MCP or API-token response, because only the person who connected the client agreed to
  share data with its AI provider. Authors (`created_by_user`, `updated_by_user`,
  `rotation_conflict_accepted_by_user`) are reduced to `id`, `display_name` and
  `display_label`; a member without a name is labelled `Member #<id>`, never by username
  (derived from the address). The `actor_label` and `history_user` of crop history entries
  follow the same rule, and contribution, moderation and task responses carry no addresses
  at all. Browser sessions are unchanged. `farm/tests/test_token_member_privacy.py` calls
  every read tool and fails if a member address appears (#2746).
- Write actions are recorded in project history under the authorizing user's account.
- **Immediate revocation:** open **Account settings → API access** and click **Revoke**
  next to the MCP connection (or API token). Revocation takes effect immediately and
  invalidates all associated access and refresh tokens. Clients can also call
  `POST /api/mcp/oauth/revoke/`. Removing a user from a project also terminates all of
  that user's MCP connections and tokens for that project immediately.

## Infrastructure and cost implications

OpenFarmPlanner runs zero model inference and incurs zero external AI API fees for MCP.
All MCP traffic is ordinary Django/DRF JSON-RPC traffic bounded by existing per-user
write/read rate limits, 2 MiB max request size, 500-row import limits, and per-project
import concurrency slots.
