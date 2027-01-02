# External Tool API Tokens

How external tools (coding agents such as Codex or Claude Code, scripts, CI
jobs, and other automations) authenticate against OpenFarmPlanner and import
crop data safely.

There is **no separate agent API**. Agents call the same endpoints the browser
calls, backed by the same serializers, the same `Crop.clean()`, and the same
project scoping. What this feature adds is a second credential type for
external, non-browser clients, a set of rules that narrow what that credential
can reach, and a two-step import flow that refuses to guess.

## Contents

- [No browser login for agents](#no-browser-login-for-agents)
- [Security model](#security-model)
- [Permissions](#permissions)
- [Getting a token](#getting-a-token)
- [Using a token (curl)](#using-a-token-curl)
- [Machine-readable schema](#machine-readable-schema)
- [Crop fields, units, and bounds](#crop-fields-units-and-bounds)
- [Validation rules](#validation-rules)
- [The two-step import flow](#the-two-step-import-flow)
- [Idempotency and duplicates](#idempotency-and-duplicates)
- [Known limitations](#known-limitations)

## No browser login for agents

Agents authenticate per request with a `ProjectApiToken` or through an
[MCP connection](./mcp.md); neither starts a browser session. The former
superuser-only browser agent login (`AgentLoginToken`, `/agent-login/<token>/`)
was removed in #1191: the URL answers `404`, and sessions it created are
deleted on upgrade and rejected if one survives (see
[architecture overview](./architecture-overview.md#project-user-and-permission-model)).
Everything below concerns `ProjectApiToken` only.

## Security model

Five independent mechanisms, each of which would have to fail for a token to
exceed its remit.

**1. Storage.** `ProjectApiToken` keeps a SHA-256 digest and a short, non-secret
display prefix. The plaintext exists only in the HTTP response that created it.
A plain digest is appropriate here — unlike a password, the input is 256 bits of
`secrets.token_urlsafe` output, so there is no low-entropy candidate space to
enumerate and no benefit from stretching.

**2. Project binding.** `farm.project_context.get_active_project_or_400` reads
the project from the token row and never from the request when a token is
present. An `X-Project-Id` header naming a different project is *rejected* (403)
rather than ignored, so a misconfigured agent fails loudly instead of quietly
writing into the wrong place. Membership is re-checked on every request:
removing someone from a project immediately kills the tokens they made for it.

**3. Surface allowlist (middleware).** `ApiTokenSurfaceMiddleware` runs before
the view and refuses any token request whose resolved view does not declare
`api_token_actions`. It sits above DRF, so a view that sets its own
`permission_classes` — several account endpoints do — cannot accidentally opt
itself in, and neither can Django admin or any non-DRF view.

> The middleware sees the raw header, the authenticator sees it through DRF.
> Both therefore share one detection helper, `header_carries_api_token()`. This
> matters: HTTP auth schemes are case-insensitive and DRF splits on arbitrary
> whitespace, so `bearer …`, `BEARER …`, and `Bearer  …` all authenticate. A
> narrower check in the middleware would let those spellings authenticate while
> staying invisible to the gate — for views with their own `permission_classes`
> the gate is the only control, so that is a full bypass, not a cosmetic gap. A
> test asserts the invariant that detection is never narrower than
> authentication.

**4. Scope and action check (DRF permission).**
`ApiTokenAccessPermission` additionally verifies the specific action, refuses
`DELETE` unless the token carries the dedicated `delete` scope, and refuses
unsafe methods for `read` tokens.

**5. Queryset scoping.** `ProjectScopedMixin` filters every queryset by the
active project, so a guessed object id from another project returns 404 on read
and on write alike.

Session authentication is untouched by all of this. Both authenticators are
registered; the token authenticator returns `None` unless the request carries an
`Authorization: Bearer ofp_pat_…` header, and every rule above is gated on a
token actually being present.

### Members in token responses (#2746)

A token or MCP response never contains the email address of a project member:
the client passes responses on to an external AI provider, and only the person
who connected it agreed to that. The decision is made by the credential
(`get_request_api_token(request)`), never by the endpoint, so every
token-reachable serializer follows it:

- `created_by_user`, `updated_by_user` (planting plans) and
  `rotation_conflict_accepted_by_user` are the reduced user object
  `{id, display_name, display_label}`. `display_name` and `display_label` are the
  member's first and last name, or `Member #<id>` for a member without a name.
  The username is not used as a fallback, because it is derived from the
  address. The published schema (`/api/schema/`) describes this reduced object.
- `history_user` and `actor_label` of `GET /api/crops/{id}/history/` use the
  same label (resolved from the recorded account). A stored label of an older
  entry that is an address is replaced by `Member`.
- Task `assigned_to` is an id; contributions and `actor_origin` carry public
  display names or connection names only. The moderation queue carries no
  person at all (#2750, see below).

Browser sessions keep the full object, including `email` and
`display_label` of the form `Name (email)`. A serializer used without a request
is treated like a token. A new endpoint that returns a user must reuse
`AuditUserSerializer` or the labels in `farm/common/serializer_fields.py`;
`farm/tests/test_token_member_privacy.py` calls every read tool and REST
endpoint and fails on any member address.

### CSRF

DRF views are CSRF-exempt at the middleware level; only `SessionAuthentication`
re-introduces the check. `ProjectApiTokenAuthentication` does not, so token
clients need no CSRF token. That is correct rather than a shortcut: a bearer
token is not ambiently attached by the browser, so it is not subject to
cross-site request forgery. Browser sessions keep requiring `X-CSRFToken`
exactly as before.

## Permissions

Three scopes:

| Scope | HTTP methods | May do |
|---|---|---|
| `read` | `GET`, `HEAD`, `OPTIONS` | read the bound project's data |
| `write` | `read` + `POST`, `PUT`, `PATCH` | additionally create and update crops, run imports, and create and change planned planting plans |
| `delete` | `write` + allowlisted `DELETE` | additionally soft-delete and restore crops |

Reachable endpoints (everything else returns 403 for tokens):

| Endpoint | `read` | `write` | `delete` |
|---|---|---|---|
| `GET /api/crops/`, `GET /api/crops/{id}/` | ✅ | ✅ | ✅ |
| `POST /api/crops/`, `PATCH`/`PUT /api/crops/{id}/` | ❌ | ✅ | ✅ |
| `POST /api/crops/{id}/plant-health/mappings/` (explicit private mapping, optimistic timestamp) | ❌ | ✅ | ✅ |
| `DELETE /api/crops/{id}/`, `POST /api/crops/{id}/undelete/` | ❌ | ❌ | ✅ |
| `GET /api/crops/duplicate-check/`, `GET /api/crops/{id}/history/` | ✅ | ✅ | ✅ |
| `GET /api/crops/{id}/delete-preview/`, `GET /api/crops/seed-rate-constraints/` | ✅ | ✅ | ✅ |
| `POST /api/crops/{id}/publish-public/` (moderated) | ❌ | ✅ | ✅ |
| `GET /api/public-crops/`, `GET /api/public-crops/{id}/` (published entries only) | ✅ | ✅ | ✅ |
| `GET /api/public-crops/{id}/import-preview/` | ✅ | ✅ | ✅ |
| `POST /api/public-crops/{id}/import/` | ❌ | ✅ | ✅ |
| `PUT`/`PATCH /api/public-crops/{id}/` (library moderators only, moderated) | ❌ | ✅ | ✅ |
| `POST /api/crop-imports/preview/` | ❌ | ✅ | ✅ |
| `GET /api/crop-imports/{draft_id}/` | ✅ | ✅ | ✅ |
| `POST /api/crop-imports/{draft_id}/apply/` | ❌ | ✅ | ✅ |
| `GET /api/agent/context/` | ✅ | ✅ | ✅ |
| `GET /api/agent/projects/` (the token's project; for an MCP connection its connected projects, #2752) | ✅ | ✅ | ✅ |
| `GET /api/project-settings/` (planning settings, read-only, #2752) | ✅ | ✅ | ✅ |
| `GET /api/suppliers/`, `/seed-packages/`, `/crop-supplier-data/`, `/crop-companions/` | ✅ | ✅ | ✅ |
| `GET /api/locations/`, `/fields/`, `/beds/`, `/seasons/`, `/planting-plans/`, `/tasks/` | ✅ | ✅ | ✅ |
| `GET /api/planting-plans/bed-suggestions/`, `/rotation-check/`, `/timing-window-check/` | ✅ | ✅ | ✅ |
| `POST /api/planting-plan-imports/preview/`, `POST /api/planting-plan-imports/apply/` (planned plans, at most 50 per call) | ❌ | ✅ | ✅ |
| `PATCH /api/planting-plans/{id}/` (planned plans, allowlisted fields, `expected_updated_at` required) | ❌ | ✅ | ✅ |
| `GET /api/agent/openapi.json` | ✅ | ✅ | ✅ |

### Project settings and connected projects (#2752)

`GET /api/project-settings/` returns the planning settings of the token's
project: `project_id`, `project_name`, `region`, `default_currency`,
`default_bed_length_m`, `default_bed_width_m` (metres), `season_pattern`
(`start_day`, `start_month`; the project's saved pattern or the default it plans
with, never written by the read), `allow_succession_during_harvest` and
`succession_min_days_after_harvest_start` (days). No members, invitations,
email addresses or account data. Changing the settings stays session-only for
every scope, so an agent cannot loosen a rule that blocks its own change; the
MCP tool `get_project_settings` returns the same data.

`GET /api/agent/projects/` lists the projects the credential reaches as
`{"projects": [{"id", "name", "scope"}]}`: for an API token its one project and
scope. An MCP connection can reach several projects, each with its own
permission ([mcp.md](./mcp.md#several-projects-per-connection-2752)); the MCP
tool `list_connected_projects` lists them. An API token stays bound to one
project over REST and MCP; an MCP `project_id` naming another project is
refused.

### Compact lists and crop search (#2747)

The crop, planting-plan, task and library lists return full records by default,
which can be hundreds of kilobytes for a project with a few hundred crops. Add
`compact=true` to `GET /api/crops/`, `GET /api/planting-plans/`,
`GET /api/tasks/` or `GET /api/public-crops/` to get compact records: the
fields needed to identify, filter and choose an entry, without notes, species
translations and search names, supplier offers, pinned library fields,
layouts, findings and the other long or nested values. Filters, search,
ordering and pagination are unchanged, and `GET /api/<resource>/{id}/` always
returns the full record. The MCP list tools of these four resources always
send `compact=true` (see [mcp.md](./mcp.md#list-responses-2747)).

`GET /api/crops/` also takes `q`, a free-text search over the crop name,
variety and every name of the linked crop species in every language, following
[search.md](./search.md) (whitespace-separated terms combine with AND,
diacritics fold, umlauts are also found as `ae`, `oe`, `ue`). It works with and
without `compact`, and with `include_deleted`.

### Seasons

`GET /api/seasons/` and `GET /api/seasons/{id}/` return the seasons of the
bound project (`id`, `label`, `start_date`, `end_date`, `planting_plan_count`),
newest first. Seasons of other projects and soft-deleted seasons are not
returned. Creating, renaming, deleting, restoring and copying seasons, and the
season pattern and setup endpoints, are session-only for every scope.

Pass a season `id` as the `X-Season-Id` header (MCP: `season_id`) to
`GET /api/planting-plans/`, `GET /api/planting-plans/{id}/` and
`GET /api/tasks/`. With it, planting plans are those of that season plus the
plans carried into it from other seasons (an unknown ID returns an empty list)
and tasks are those of that season. Without it nothing is filtered by season and
the lists cover all seasons; the API never picks a default season.

### Planting plans (#2695)

`write` tokens create **planned** planting plans in existing seasons through
the planting-plan import endpoints: preview first, then apply with a
`request_id` (UUID) so a retry never creates a plan twice. At most 50 rows per
call; each row names a crop, a bed, a planned planting date and an area. Bed
capacity blocks a row and rolls the call back; crop-rotation and timing-window
findings are returned as warnings and never block. A row that only lacks a crop
or bed has `status: "error"` and `assignment_open: true`; pick a candidate from
`unresolved_references` and send it in `resolutions` (`summary.open_assignment_rows`
counts these rows and is part of `summary.error`). Seasons are not created,
actual dates and history rows are refused, and `rotation_conflict_accepted`
cannot be set. The bed suggestions, rotation check and timing-window check the
app uses while planning are readable with every scope; the bed suggestions
and rotation check accept an optional `planning_type` (`single_cycle` /
`perennial`, default: the saved plan's or the crop's default). Each call is one
undoable entry in the project history, marked with the token name.

`write` tokens change a planned plan with `PATCH /api/planting-plans/{id}/`:
bed, planting date, planned harvest dates, cultivation type, growing method
(#2912), area and notes,
plus the plan's last read `updated_at` as `expected_updated_at`. Other fields,
including the plan's `planning_type` (#2395), are refused with a message
naming the next step; an outdated
`expected_updated_at` returns 409 `planting_plan_changed` with the current
state and changes nothing. The bed's free area is always enforced (no
`check_bed_area` needed); rotation and timing findings come back with the plan.
Plans with recorded work, individual plants or a drawn layout are changed in
the app; a crop layout in a bed can only move to another bed with its plan, when
it fits there and is free (`placement_code` otherwise). Each change is one undoable history entry marked with the token name.
`GET /api/planting-plans/{id}/` names in `missing_growth_duration_type` the
cultivation type the crop has no growth duration for when the harvest start is
calculated with the other type's (#3500); the lists leave it out.
`PUT` and deleting plans stay session-only, also with `delete` scope. Full
contract:
[`planting-plan-import-export.md`](./planting-plan-import-export.md#api-tokens-and-mcp-connections-2695).

### Crop library for every token (#2693)

Every token and MCP connection reads the **published** crop library and can
bring an entry into its bound project, so agents take crops from the library
instead of creating duplicates with `POST /api/crops/`. That endpoint and
`PATCH` refuse a crop species a committed merge or swap retired with the field
error `crop_species_retired`, unless the crop already has it or the project
already has a crop group on it (#2762, see
[crop-library-architecture.md §10](./crop-library-architecture.md#10-crop-species-changes-split-merge-swap-2762)).
The library endpoints:

- `GET /api/public-crops/` searches with `q` (free text over names, varieties
  and species names in every language, so "Tomate" and "Tomato" both find the
  tomato entry; accents fold and umlauts are also found as `ae`, `oe`, `ue`,
  see [search.md](./search.md#crop-library)), `name`, `variety` and `crop_species` (species ID), paginated.
  `GET /api/public-crops/{id}/` returns one entry. Drafts, withdrawn and
  removed entries are never returned and answer a plain 404, even when the
  token's owner is a library moderator and sends `status=removed`: the
  moderator view needs a browser session or a superuser's direct-edit token. The publisher's
  `source_project` and `source_project_crop` IDs are `null` for these tokens;
  the authorship label follows the same opt-in rule as in the browser. Where a
  linked entry went after a crop species change withdrew it (its selectable
  successor species only) shows on the project crop instead:
  `source_public_crop_replaced_by` on
  `GET /api/crops/` and `GET /api/crops/{id}/` (#2762, see
  [crop-library-architecture.md §10](./crop-library-architecture.md#10-crop-species-changes-split-merge-swap-2762)).
- `POST /api/public-crops/{id}/import/` (scope `write`) imports one entry into
  the bound project as a crop linked to the entry and records it in the project
  history. It reuses the browser's import and its conflict answers; the project
  always comes from the token. Send `expected_project_id` (from
  `GET /api/agent/context/`) to be refused with `409
  public_crop_import_project_changed` should the binding differ. The import
  never overwrites a project crop on its own: an unlinked crop with the same
  name answers `409 existing_crop_requires_link`, several matching general crops
  `409 duplicate_general_crop`, a linked crop with local changes `409
  import_requires_confirmation`, and several crops linked to the same entry
  without `target_crop_id` `409 multiple_linked_crops` (`linked_crop_ids`).
  An entry left on a crop species a committed merge or swap retired answers
  `409 crop_species_retired` unless the project already grows that species
  (#2762).
  `GET /api/public-crops/{id}/import-preview/` (scope `read`) lists the
  colliding project crops and classifies each candidate's `match_type`:
  `species` (same crop species), `official_name` (unclassified crop matching an
  unambiguous official species name in any supported language), `ambiguous_name`
  (official or legacy name that also resolves to another published species or
  lacks a published species) or `alias` (synonym, regional name or scientific
  name). `species_match` keeps its meaning, and API/MCP single-entry imports
  still require explicit confirmation for every match. Only an explicit
  `mode: "update"` with
  `target_crop_id` (overwrite that linked crop with the library version;
  omitting `target_crop_id` is deprecated and only works when a single crop is
  linked, and a target outside the bound project or not linked to the entry
  answers `400 target_crop_not_linked`) or `mode: "new"` (create another crop)
  acts on a conflict; an unmodified linked crop is synced to a newer library
  version, as in the browser.
- `versions`, `relink-species`, batch and selection imports and every other
  library action stay refused; see the section below for the moderator's
  prepared changes and the superuser's direct edits.

An ordinary token contributes to the public crop library from its project's
own crops: `publish-public` queues a new entry or an edit as a change
proposal, whatever the account's trust level. Editing an entry directly is
reserved for library moderators (#2417), and a moderator's token never edits
the library live: with the opt-in below it prepares changes for a moderator to
confirm in the app.

### Library changes through a token: prepared changes and direct edits

A crop-library moderator or superuser can create a `write` or `delete` token
for themselves that reaches the library entry editor. The account settings
offer two mutually exclusive options:

- `library_prepare_changes: true` (*Prepare changes to the crop library*,
  moderators and superusers, #2931): changes made with the token are only
  **prepared**. They go live once a moderator confirms them in the app.
- `library_direct_edit: true` (*Edit the crop library directly*, superusers
  only, #1650): changes go live at once. A moderator asking for it gets `400`
  on `library_direct_edit`; asking for both gets `400` on
  `library_prepare_changes`.

The list and create responses carry `library_changes`: `"prepare"`,
`"direct"` or `null`. A moderator's token created before #2931 with
`library_direct_edit` (#2761) behaves exactly like a prepare token and lists
as `"prepare"`; it never writes live.

`library_prepare_changes` needs an `expires_at` that lies at most 365 whole
days ahead (`MAX_TOKEN_LIFETIME_DAYS`, #3161; the account settings preselect
today + 90 days when switching it on without overwriting an already entered
date). `library_direct_edit` still needs an `expires_at` that lies at most
seven whole days ahead (`LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS`, the check
counts whole days, so up to 7 days 23:59; the account settings offer today + 7
as the latest date and send the end of that day), for superusers too.
Otherwise `400` on `expires_at` (codes `direct_edit_expiry_required`,
`direct_edit_expiry_too_far` with the matching `limit`, or `expiry_too_far`
with `limit: 365` for prepare tokens beyond the general bound); tokens created
before #2761 keep working as created, and a moderator's legacy
`library_direct_edit` token from #2761 keeps the seven-day check. The token's
rights are the intersection of the option and the owner's live role, re-checked
on every request: once the owner is no longer an active moderator (or
superuser), the token prepares nothing on its next request and behaves like an
ordinary token. Packages it prepared earlier stay in the queue for other
moderators to decide. Owners of any project API token with an expiry longer
than seven days receive one in-app reminder seven days before `expires_at`
(see [notifications.md](./notifications.md)).

**A prepare token** (#2931) reaches only the library entry editor:

- `PATCH`/`PUT /api/public-crops/{id}/` leaves the entry unchanged and creates
  or updates a pending change in the token's **package** (`202`; `200` when
  nothing differs from the published entry or the change cancels the earlier
  prepared one). `base_version` stays required (`400
  base_version_required`). Protected, reviewed and curated values, also
  inherited ones, are prepared too, not refused; each of them needs its own
  decision in the app. The `variety` is not an entry edit (`400`, as for every
  contribution; it moves with `relink-species`), and changing review or
  protection status stays in the app: a prepared change takes only sources and
  scope from `field_provenance`.
- `POST /api/public-crops/{id}/relink-species/` prepares a **species
  correction** (`202`, kind `species_correction`): the entry keeps its crop
  species until a moderator confirms it, which then runs the same relink as the
  browser. The request is validated with the owner's rights first: a `variety`
  change answers `403 public_crop_identity_admin_required` for anyone but a
  superuser, a retired or unknown species `400`, a stale `base_version` `409`.
  Sending a correction for the same entry again replaces the prepared one.
- `GET /api/public-crops/{id}/versions/` reads the entry history.
- Crop species change drafts (#2762): `GET`/`POST /api/public-crops/species-changes/`,
  `GET`/`PATCH /api/public-crops/species-changes/{id}/`,
  `PUT /api/public-crops/species-changes/{id}/entries/` and
  `GET /api/public-crops/species-changes/{id}/preview/`, with the same rules and
  error codes as the moderation page. `PATCH` and `entries` change only drafts the
  token's owner created (`403 species_change_not_own_draft` otherwise), and the
  token's draft writes count against the per-user `library_write` limit (a
  superuser's direct-edit token: its per-token `library_admin_token_write` limit)
  ([crop-library-architecture.md §10](./crop-library-architecture.md#10-crop-species-changes-split-merge-swap-2762)).
  For other projects' crops the token preview carries only `crop_id`,
  `project_id`, `crop_species_id` and the names of the inherited fields that would
  change (`changed_fields: [{"field": …}]`): no project name, no local crop name
  and no values. `commit`, `revert` and `cancel` answer `403` to every token:
  they stay in the app.

Every prepared change answers with the proposal and a `prepared_change`
object, so a script or agent cannot mistake it for a published edit:

```json
"prepared_change": {
  "status": "awaiting_confirmation",
  "package": 5,
  "package_name": "Library sync",
  "pending_changes": 12,
  "detail": "Not published. The change is waiting in package 5 (\"Library sync\") …"
}
```

`status` is `nothing_to_confirm` when the request left nothing pending.

**Packages.** All open changes of one token form one package; further changes
join it while it is open, and after it is completed the token's next change
starts a new one. A token holds at most 200 open prepared changes per account
(`PUBLIC_CROP_MAX_PREPARED_CHANGES_PER_USER`; `429
prepared_change_limit_exceeded` with `limit`), separate from the ordinary
limit of 20 pending contributions. Moderators get one notification per package
(updated in place as it grows); the preparer gets none about their own package.
Confirming happens only in the app, never through an API token or MCP: any
library moderator, the preparer included, reviews the package at the top of
the contributions queue (*Review all*) and applies every change that needs no
decision of its own in one step (*Confirm all*), across as many server batches
of 50 as needed. Conflicts, outdated changes, protected or reviewed values,
possible duplicates, species corrections that also change the variety and
open questions are left in the package with their reason; one left change
never undoes another. The preparer can discard the remaining changes in one
step. The version history records the token prefix, the preparer and the
confirming moderator (the version's author); confirmed changes are not listed
as directly published.

Everything else stays as for an ordinary token: project-crop sync and publishing
(`public-sync`, `public-update`, `publish-public` still queues), removed
entries, the `library_write` rate limit, approving or rejecting proposals,
removing or restoring entries and approving crop species. A token without an
expiry, or with one 8 days or more after its creation, never prepares.

**A superuser's direct-edit token** (`library_direct_edit`, without the
prepare option) keeps the reading rights above and additionally (#1650, #2404):

- reads the history of an entry, `GET /api/public-crops/{id}/versions/`, and
  sees removed entries (`status=removed`) like a moderator's browser session;
- previews and syncs a project crop with its entry:
  `GET`/`POST /api/crops/{id}/public-sync/`, `GET /api/crops/{id}/public-update/`
  and `GET /api/crops/{id}/publish-public-preview/`;
- writes live instead of queuing: entry edits, `publish-public` (new entries
  go live without review), the push part of `public-sync`, and
  `POST /api/public-crops/{id}/relink-species/` (relinking to another species
  or repairing a stale stored `name` from the already-linked species without
  allowing arbitrary `name` overrides).

Guard rails: `PATCH /api/public-crops/{id}/`, `POST /api/public-crops/{id}/relink-species/`,
and a sync push must send `base_version` (missing → `400 base_version_required`,
stale → `409`); only the fields named in the request are written (`name` is
always derived from `crop_species` and rejected as a write field); every
resulting version records `origin_api`, the token's display prefix
(`origin_api_token_prefix`, shown only to moderators in the version history,
#2761) and `origin_declared_agent` when the client sends
`X-Client-Declared-Type: agent`; every live entry edit through a superuser's
direct-edit token is also listed, unseen, in the moderators' live-contributions feed
(`GET /api/public-crops/live-contributions/`, #2419), so another moderator can
take a second look and revert it (species corrections and provenance-only
changes stay in the version history). A superuser token's writes draw on their
own per-token `library_admin_token_write` scope instead of `library_write`. Canonical species renames themselves remain on
`PATCH /api/crop-species/{id}/` via a crop-library token
([crop-library-api-tokens.md](./crop-library-api-tokens.md)) and propagate
automatically to linked public entries. The exception is checked on every
request: once the owner is no longer an active superuser, the token behaves
like any other token. Approving or rejecting proposals, deleting entries and
species approval stay session-only.

### Moderation queue read access (moderator opt-in)

A crop-library moderator can create a project API token (of any scope, including
`read`) with `library_moderation_read: true` — account settings show the switch
only to public-library moderators (#2503). A moderator can also allow an MCP
OAuth connection the same access through the two MCP tools below, with **Read
moderation queue** on the consent page or in the connection's edit dialog
(#2750, [mcp.md](./mcp.md#moderation-queue-for-moderators-2750)). Such a token
gains **read-only** access to the crop-library moderation queue:

- `GET /api/public-crops/moderation-queue/` — paginated list of queued
  contributions (`pending` by default). Supported query parameters:
  - `status`: `pending` (default), `decided`, `approved`, `partially_approved`,
    `rejected`, or `all`
  - `kind`: `new_publish` (new entry), `edit` (direct edit / proposal),
    `sync_push` (project-crop sync push / update), or `restore` (version restore)
  - `crop_species`: integer `CropSpecies` ID
  - `min_age_days` / `max_age_days`: non-negative integer age bounds in days
  - `page` / `page_size`: standard pagination (default 100, max 1000)
  - `contributor` (public display name) is for browser sessions only; a token
    or connection that sends it gets `400 invalid_query_parameter`, because
    looking people up by name is no part of a technical review (#2750).
- `GET /api/public-crops/moderation-queue/{id}/` — read-only detail of one
  contribution: `revision`, `consolidation_events`, field-level `review` diff
  against the base revision (the moderation UI's review, see below),
  `decision_history`, `possible_duplicates`, `review.name_suggestions` /
  `review.type_name_match` (advisory name hints of a new variety within its
  species, #2421), `merge_candidates` (same-contributor duplicates with
  `can_merge: true` and cross-contributor/identity overlaps with
  `can_merge: false`; `blocks_bulk_approval: false` marks an edit of the same
  entry that shares no field group, #2936), `curation_status`, `field_provenance`, and
  `available_actions` (the actions the caller could perform in the web UI, e.g.
  `approve`, `approve_fields`, `reject`; `approve_fields` without `approve` can
  mean the moderator has to choose between a current and a proposed value,
  #2936). `review.bulk_eligible` and
  `review.bulk_blocker` say whether the web UI's bulk approval would take the
  proposal (#2394); the API itself never approves. A conflicting group in
  `review.groups[]` may carry `conflict_token`, a digest of its current values
  that the web UI echoes to take over the proposed value. It is informational
  here: no token can approve.

**No personal data (#2750).** A token or connection passes the responses on to
an external AI provider that neither the contributors nor the other moderators
agreed to, so its responses (built in `farm/services/moderation_queue_privacy.py`
from allowlists) contain no display names, trust levels, user names, user IDs or
email addresses of contributors, reviewers or other actors, in any nested part:

- `contributor` is `{"label": "contributor_1", "language": "nl"}`: a label
  numbered in order of appearance that is meaningful only within one response
  (the same contributor has the same label within a list page or within one
  detail, including its `merge_candidates`; `null` when the account no longer
  exists), plus the contributor's explicit UI language setting (`null` when
  `auto`, missing or deleted). `reviewer`, `moderator_comments` and the
  history's `reviewer` / `actor` are left out.
- Notes become flags that point the moderator to the app: `has_review_note`
  (proposal and each `proposal_decision` in the history), `has_note` (each
  entry of `group_decisions`, `review.decisions` and each `status_change`),
  and `review.has_contributor_note` instead of the contributor's explanation.
  `summary` keeps only its system-composed part (for example
  `Update awaiting moderation: Tomate (Harzfeuer)`); `has_contributor_reason`
  says that the contributor added a reason or wrote the summary themselves.
- Provenance (`field_provenance`, `proposed_provenance`, and the
  `current_provenance` / `proposed_provenance` of each review group) keeps
  status, protection, sources and scope, without `author_label`, `author_id`,
  `reviewed_by_label` and `reviewed_by_id`. `consolidation_events` keep their
  technical keys (`at`, `revision`, `action`, origin flags, changed and
  cancelled fields, `merged_proposal_id`).

Browser sessions of moderators keep the full responses with display names,
trust levels and notes; the moderation UI itself uses other endpoints and is
unchanged.

Guard rails: the queue endpoints accept only `GET`/`HEAD`/`OPTIONS`; approving,
rejecting, or merging through the API is rejected and stays in the web UI.
Normal read throttles (`api_token_read`) apply, reads made with a moderator
token or connection are logged to the application audit log without secrets or
emails, and moderator status is re-checked on every request (losing moderator
access revokes queue reads of every token and connection immediately). The same
two read operations are exposed over MCP as `list_moderation_queue` and
`get_moderation_queue_item` ([mcp.md](./mcp.md)).

### Suggested moderation decisions (second moderator opt-in)

A moderator's token with `library_moderation_read: true` can also carry
`library_moderation_suggest: true` (**Add suggested decisions** in account
settings, below the queue switch, #2751); MCP connections get the same switch
([mcp.md](./mcp.md#suggested-moderation-decisions-2751)). The token creation
refuses it without `library_moderation_read` or from a user who is not a
moderator (400). Such a token may store one suggestion per pending contribution:

- `PUT /api/public-crops/moderation-queue/{id}/suggestion/` with
  `proposal_revision` and `entry_version` (the `review.proposal_revision` and
  `review.current_version` the client assessed), `recommendation` (`approve`,
  `reject` or `unclear`), `reason` (plain text, at most 1000 characters) and
  optionally `group_decisions` (`[{group, decision, note}]` for open field groups;
  `accept` is refused for a conflict (only a moderator in the app can take over a
  conflicting value, #2936), `reject` for a group that cannot be rejected
  on its own; not allowed with `reject`; omitted groups keep the default),
  `sources` (at most 10 `http`/`https` URLs of at most 500 characters) and
  `review_note_draft` (at most 2000 characters). A new suggestion replaces the
  earlier one.
- `409 proposal_review_stale` (with the current `proposal_revision` and
  `entry_version`) when the contribution or its entry changed since; `409
  proposal_not_pending` when it was decided or withdrawn; `400` with a code such
  as `unknown_group`, `group_not_acceptable`, `group_not_rejectable` or
  `no_group_accepted` for group decisions the review does not allow.
- The response returns the stored suggestion with `outdated: false`, without the
  token or connection name. Browser sessions are refused (`403
  credential_required`): moderators decide in the app.

The opt-in is the permission: a `read` token may store suggestions, and the
endpoint needs no project data. Moderator status is re-checked on every request,
the normal per-user write limits apply, and each stored suggestion is logged to
the audit log (`moderation_suggestion_stored`) without secrets or names. A
suggestion has no effect of its own: status, library entry, notifications and
bulk-approval eligibility stay unchanged; the moderator takes it over, changes
it or ignores it in the moderation view. Contributors never see a suggestion,
and the read responses of tokens and connections do not contain it.

### Crop-library contributions (read-only)

Ordinary read-scope project API tokens (and browser sessions) can also read the
caller's own crop-library contributions and, when the token owner is a live
project admin of the bound project, contributions submitted from that project
(#2502):

- `GET /api/public-crops/my-contributions/` — paginated list of the
  authenticated user's own contributions (newest first) with `status_counts`
  header counts and filters `status` (`all`, `pending`, `approved`,
  `partially_approved`, `rejected`, `withdrawn`, `closed`, `merged`), `crop_species`,
  `public_crop`, and `search`. When authenticated with a project API token,
  `source_project` is omitted for contributions made from other projects.
- `GET /api/public-crops/my-contributions/{id}/` — full read-only detail of one
  own contribution: `revision`, `consolidation_events`, field-group `review`
  diff against the base revision, per-field `group_decisions`,
  contributor-visible `moderator_comments` / `review_note`, and `merged_into`
  target when merged. `values_updated_at` is when the values last changed
  after the submission (an update or a merge), `null` if they never did;
  deciding or reopening does not set it (#3495).
- `GET /api/public-crops/project-contributions/` and
  `GET /api/public-crops/project-contributions/{id}/` — strictly read-only
  view for live project admins of the active project (`X-Project-Id` for
  sessions, always locked to `token.project` for project API tokens). Only
  contributions submitted from that project (`source_project`) are visible;
  contributions members made from other projects or outside any project stay
  strictly private, and normal members receive `403`.

Withdrawing a pending contribution (`POST /api/public-crops/my-contributions/{id}/withdraw/`)
stays a session-only web action and is not reachable with an API token. The
four read operations are exposed over MCP as `list_my_contributions`,
`get_my_contribution`, `list_project_contributions`, and
`get_project_contribution` ([mcp.md](./mcp.md)).

Explicitly **not** reachable with any token, in this version:

- every `DELETE` except crop soft-delete with a `delete` token
- project members, invitations, project switching, project create/delete
- account settings, `/api/auth/*`, data export, consent
- API-token management itself — a token cannot mint another token
- Django admin
- history restore endpoints
- public crop-library moderation **decisions** (approve, reject, remove, restore) and contribution withdrawals

Opting a new endpoint in is a deliberate one-line change: add
`api_token_actions = {...}` to the view. It also **publishes** the operation in
the generated reference at `/api/schema/` / `/api/docs/` (see
[api.md](./api.md)), whose preprocessing hook keeps exactly the token-reachable
operations; `farm/tests/test_public_api_schema.py` pins that list and
`farm/tests/test_mcp_api_parity.py` pins the matching remote MCP tool inventory
([mcp.md](./mcp.md)), so both have to be updated in the same change. The
published reference is the authoritative list of token-reachable operations; the
table above is a summary.

## Getting a token

In the app: **Account settings → API tokens for external tools** (the card also
links to the generated API reference at `/api/docs/`). Choose a name,
the project, `read`, `write`, or `delete`, and optionally an expiry date (at
most one year out). The plaintext is shown once, in a dialog, with an explicit
note that it cannot be retrieved again.

The date picker offers tomorrow up to today + 365 days (today + 7 for a
direct-edit token). A date outside that range is explained at the date field
before any request; if one reaches the API anyway, the `400` carries the
stable `field_errors` code on `expires_at` (#2766): `expiry_in_past`,
`expiry_too_far` (with `limit` 365), `direct_edit_expiry_required` or
`direct_edit_expiry_too_far` (with `limit` 7). The same codes apply to the
crop-library token endpoint (`expiry_in_past`, `expiry_too_far`). The browser
localizes them in `frontend/src/api/errors.ts`, so no `unknown_field`
incident is reported.

After creation, tokens are shown in a MUI DataGrid table inside the account
settings card. Active tokens are listed directly with these columns:

| Column | Meaning |
|---|---|
| Name | User-provided token name; hovering exposes the non-secret display prefix |
| Rights | `read`, `write`, or `delete` as a compact rights label |
| Project | The project the token is permanently bound to |
| Created | Creation timestamp |
| Expires | Expiry timestamp, or "no expiry date" |
| Last used | Last successful authentication timestamp, or "never" |
| Action | Revoke button for active tokens |

Expired and revoked tokens stay visible from the same account settings card,
but are grouped behind a collapsed section below the active tokens:
**Abgelaufene und widerrufene Tokens anzeigen (N)** in the German UI. Opening
that section renders the same table shape without the **Action** column,
because inactive tokens cannot be revoked again.

Revoking is immediate and permanent; a revoked token is never reactivated.

> **Never commit a token.** Not to this repository, not to any other, not into
> an agent's configuration file that is tracked by git. Keep it in your agent's
> secret storage or an untracked environment variable. No example in this
> repository contains a real token, and none ever should.

## Using a token (curl)

Put the token in an environment variable — never on the command line, where it
lands in your shell history:

```bash
read -rs OFP_TOKEN && export OFP_TOKEN
export OFP_API="https://your-openfarmplanner-host/api"
```

Read the crops of the bound project. No `X-Project-Id` is needed — the server
derives the project from the token:

```bash
curl -sS "$OFP_API/crops/" \
  -H "Authorization: Bearer $OFP_TOKEN"
```

Fetch the machine-readable schema:

```bash
curl -sS "$OFP_API/agent/openapi.json" \
  -H "Authorization: Bearer $OFP_TOKEN"
```

Check which project the token is bound to before writing:

```bash
curl -sS "$OFP_API/agent/context/" \
  -H "Authorization: Bearer $OFP_TOKEN"
```

The response contains only non-secret token context:

```json
{
  "project_id": 1,
  "project_name": "Market Garden",
  "token_scope": "write"
}
```

Update one crop (requires `write`):

```bash
curl -sS -X PATCH "$OFP_API/crops/42/" \
  -H "Authorization: Bearer $OFP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"growth_duration_pre_cultivation_days": 75}'
```

Preview an import — this writes no crop data:

```bash
curl -sS -X POST "$OFP_API/crop-imports/preview/" \
  -H "Authorization: Bearer $OFP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
        "source_label": "bestellung-2026.csv",
        "items": [
          {"name": "Brokkoli", "variety": "Calabrese", "row_spacing_cm": 50},
          {"name": "Karotte", "variety": "Nantaise", "row_spacing_m": 0.3}
        ]
      }'
```

The response carries `draft_id`, `checksum`, a `summary`, and the per-field
analysis. Review it, then execute exactly that draft:

```bash
curl -sS -X POST "$OFP_API/crop-imports/<draft_id>/apply/" \
  -H "Authorization: Bearer $OFP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirm": true, "checksum": "<checksum from the preview>", "acknowledge_warnings": true}'
```

If a token is wrong, expired, or revoked, the API answers `401` with
`WWW-Authenticate: Bearer realm="api"`. If the token is valid but the endpoint
or scope is not, it answers `403` with a `detail` explaining which rule applied.

## Machine-readable schema

Two schemas exist. The general, drf-spectacular-generated reference at
`/api/schema/` (Redoc at `/api/docs/`, Swagger UI at `/api/docs/swagger/`) is
public and covers every token-reachable operation — see [api.md](./api.md).
The agent-specific document below stays the precise contract for crop data.

`GET /api/agent/openapi.json` returns an OpenAPI 3.1 document covering exactly
the endpoints listed above. It is **generated** from
`farm/services/crop_import/field_specs.py`, the same module the validator
reads, so a documented bound and an enforced bound cannot drift apart. A test
asserts that equivalence.

Beyond standard JSON Schema, the crop schema uses five extensions:

| Extension | Meaning |
|---|---|
| `x-unit` | the canonical unit of the value (`m`, `days`, `g`, `percent`, `kg`) |
| `x-plausible-minimum` / `x-plausible-maximum` | the ordinary range; outside it the value is accepted but warned about |
| `x-requires` | the companion field that must be sent together with this one |
| `x-accepted-input-keys` | alternative input spellings, e.g. `row_spacing_cm` for `row_spacing_m` |
| `x-unit-value-constraints` | unit-dependent value constraints for seed rates, e.g. integer-only `seeds_per_plant` |

`minimum` / `maximum` / `exclusiveMinimum` carry the *hard* bounds — values
outside them are rejected.

## Crop fields, units, and bounds

Distances are stored in SI metres, and the canonical field names say so:
`row_spacing_m`, `distance_within_row_m`, `sowing_depth_m`. An agent never has
to guess a unit from a field name.

The sowing depth is a range: `sowing_depth_m` is the lower bound and
`sowing_depth_max_m` the upper one. Sent alone, `sowing_depth_m` is a single
depth and sets both bounds ([sowing-depth.md](./sowing-depth.md)).

The import endpoints also accept `_cm` and `_mm` spellings and convert them. The
bare spelling (`row_spacing`) carries no unit and is only usable when the value
itself states one (`"50 cm"` or `{"value": 50, "unit": "cm"}`).

| Field | Unit | Hard range | Plausible range |
|---|---|---|---|
| `row_spacing_m` | m | > 0 … 3 | 0.05 … 1.5 |
| `distance_within_row_m` | m | > 0 … 3 | 0.01 … 1.5 |
| `sowing_depth_m` | m | 0 … 0.5 | 0.002 … 0.15 |
| `sowing_depth_max_m` | m | 0 … 0.5 | 0.002 … 0.15 |
| `growth_duration_pre_cultivation_days` (from planting, also bought-in plants) | days | 0 … 1095 | 5 … 400 |
| `growth_duration_direct_sowing_days` (from sowing in the bed) | days | 0 … 1095 | 5 … 400 |
| `growth_duration_days` (alias for the default cultivation type's value, see [below](#growth-durations-and-their-alias-3500)) | days | 0 … 1095 | 5 … 400 |
| `harvest_duration_days` | days | 0 … 730 | … 240 |
| `propagation_duration_days` | days | 0 … 365 | … 120 |
| `expected_yield` | kg per m² or kg per plant, as `harvest_method` says (up to 3 decimal places, 1 g) | 0 … 100000 | … 500 |
| `thousand_kernel_weight_g` | g | > 0 … 2000 | 0.05 … 500 |
| `sowing_calculation_safety_percent_direct` | percent | 0 … (no upper limit) | … 50 |
| `sowing_calculation_safety_percent_pre_cultivation` | percent | 0 … (no upper limit) | … 50 |
| `seed_rate_direct_value` | see its `_unit` | > 0 … 100000 | depends on the unit |
| `seed_rate_pre_cultivation_value` | see its `_unit` | > 0 … 100000 | depends on the unit |

#### Growth durations and their alias (#3500)

A crop has one growth duration per cultivation type, because a direct sowing
counts from the sowing in the bed and a transplant from the planting. Write the
field of the type; `null` clears it. `growth_duration_days` still reads and
writes the value of the default type (the only type, or the first of
`cultivation_types`), so existing clients and files keep working. Do not send it
together with a different value for the same type: the API answers 400 on
`growth_duration_days`. Library entries work the same way, also in contributed
changes, field lists (`pull_fields`, `push_fields`, `pin_fields`,
`library_pinned_fields`) and provenance keys. Responses list the per-type names;
the group decisions of a review or a bulk update must use the names of the
preview they answer. Growing methods have only `growth_duration_days`.

For direct crop create/update, agents should prefer the `seed_requirements`
object over the flat `seed_rate_*` fields:

```json
{
  "cultivation_types": ["pre_cultivation"],
  "seed_requirements": {
    "pre_cultivation": {
      "value": 2,
      "unit": "seeds_per_plant",
      "safety_percent": 10
    }
  }
}
```

`seed_requirements` is a **rate**, not a shopping total. Its keys are cultivation
methods (`pre_cultivation`, `direct_sowing`), and its units say whether the rate
is per square metre, row metre, or target plant. The server stores this into the
existing method-specific fields (`seed_rate_pre_cultivation_*` or
`seed_rate_direct_*`) so browser workflows and seed-demand calculations keep
working. If an agent sends both `seed_requirements` and the flat fields, they
must agree.

Use examples:

```json
{
  "name": "Tomate",
  "variety": "San Marzano",
  "cultivation_types": ["pre_cultivation"],
  "seed_requirements": {
    "pre_cultivation": {"value": 2, "unit": "seeds_per_plant"}
  }
}
```

```json
{
  "name": "Karotte",
  "variety": "Nantaise",
  "cultivation_types": ["direct_sowing"],
  "seed_requirements": {
    "direct_sowing": {"value": 1.5, "unit": "g_per_m2", "safety_percent": 10}
  }
}
```

The older `seeding_requirement` / `seeding_requirement_type` pair is legacy
planning metadata. Do not use it for agent imports or researched variety seed
rates. Total seed demand is calculated later from planting area or plant count.

Seed-rate units are the project's existing vocabulary from `farm/seed_units.py`
and nothing else: `g_per_m2`, `g_per_lfm`, `seeds_per_m2`, `seeds_per_lfm`,
`seeds_per_plant`. Synonyms (`g/m²`, `Korn / Pflanze`, …) are normalized to
those five on the way in; a spelling that normalizes to nothing is rejected, so
no new unit string ever reaches the database.

Plausible seed-rate bands, applied once the unit is known:

| Unit | Plausible |
|---|---|
| `g_per_m2` | 0.01 … 100 |
| `g_per_lfm` | 0.01 … 50 |
| `seeds_per_m2` | 0.1 … 2000 |
| `seeds_per_lfm` | 0.1 … 500 |
| `seeds_per_plant` | 1 … 10 |

Seed-rate units can also impose value-shape constraints. These rules are
defined in `farm/services/crop_import/field_specs.py`, exposed through
`x-unit-value-constraints` in OpenAPI, and served to the browser form at
`GET /api/crops/seed-rate-constraints/`. The API enforces the same rules:
`seeds_per_plant` requires a whole-number value, so `1.1` is rejected rather
than rounded. Gram-based units remain decimal-capable.

Enums: `nutrient_demand` (`low`/`medium`/`high`), `harvest_method`
(`per_plant`/`per_sqm`), `seed_type` (`open_pollinated`/`f1_hybrid`, empty means
unknown, rejected on a row without a variety), `cultivation_types`
(`pre_cultivation`/`direct_sowing`). German spellings (`hoch`, `Anzucht`,
`Direktsaat`) are normalized; anything else is rejected. On a variety linked to
a crop species, omitting `cultivation_types` leaves an empty own list untouched
so it continues inheriting from its general crop, and sending `[]` or `null`
resets it to inherit (restoring `cultivation_type` / `cultivation_types` in
`inherited_fields` and `effective_values`); general and unlinked crops still
default an empty list or `null` to `["pre_cultivation"]`.

## Validation rules

`name` is the only required field. Everything else is optional, and an absent
field is left untouched rather than reset.

Species-level general data uses the same private `Crop` endpoint and fields
as variety-specific data. Send `variety` as an empty string or `null` (or omit
it when creating the row); the API stores all three forms as an empty string.
Duplicate detection treats the resulting `(name, empty variety)` identity like
any other crop identity. On update, omitting `variety` leaves it unchanged.

Rejected (the row becomes `blocked` and the draft cannot be applied):

- a number whose unit is stated nowhere — in the key, the value, or an explicit
  `unit` member. `{"row_spacing": 30}` is **not** read as 30 m.
- an unknown unit. No conversion is invented.
- a value outside the hard range. `{"row_spacing_m": 30}` is refused as a unit
  mistake, while `{"row_spacing_cm": 30}` is accepted as 0.3 m.
- a seed-rate value without its unit, or a unit without its value.
- a seed-rate unit outside the canonical five.
- an enum value that does not normalize to an allowed value.
- a fractional day count, an invalid `#RRGGBB` colour, or an over-long text
  (which is refused, not truncated).
- a missing name.
- two rows in one payload that resolve to the same crop.

Warned about (accepted, but shown in the preview and requiring
`acknowledge_warnings` before execution):

- a value inside the hard range but outside the plausible band — an unusually
  small or large spacing, an extreme seed rate, a very long harvest window.
- a seed rate given for a cultivation type the crop does not list.
- a new crop whose name names a crop species a committed merge or swap
  retired (#2762): it is created with the species that one went to. The row
  carries the warning `crop_species_successor` (on `name`) and
  `species_successor` (`retired_species_id`, `crop_species_id`,
  `display_name`); `species_successor` is `null` on every other row.
  A merge or swap committed between preview and apply still maps such a row
  to the successor at apply time, without a warning in the stored draft.

Ignored and reported, never guessed:

- keys that are not part of the crop schema. An order export's
  `article_no`, `package_size`, `price_eur`, or `order_quantity` land under
  `ignored_fields` with `code: "unknown_field"`. A `product_name` is never
  folded into `variety`, and a package size is never read as a seed rate.
- two input keys mapping to the same API field; the second is reported as
  `duplicate_key` rather than silently overriding the first.

## The two-step import flow

```
POST /api/crop-imports/preview/      →  analysis + draft_id + checksum   (no writes)
                    ↓ human or agent reviews the table
POST /api/crop-imports/{id}/apply/   →  {"confirm": true, "checksum": …}  (writes)
```

**Preview** analyzes the payload against the field specs and the project's
existing crops, then stores the result as a `CropImportDraft` (TTL 2
hours). It touches no crop data at all.

Per row it reports `action` (`create` / `update` / `skip` / `blocked`),
`identity`, `matched_crop_id`, `ignored_fields`, and per field:

| Key | Meaning |
|---|---|
| `source_key` | the key exactly as sent |
| `source_value` | the value exactly as sent |
| `source_unit` | the unit detected in the source, or `null` |
| `api_value` | the normalized value that would be stored, or `null` |
| `api_unit` | the canonical unit |
| `confidence` | `exact` / `converted` / `needs_clarification` / `invalid` |
| `current_value` | what is stored today, when a crop matched |
| `changes_existing` | whether applying would change it |
| `changes` | only for the supplier and window fields below: each offer, package, selection or window change of a matched crop |
| `warnings`, `errors` | machine codes plus human messages |

Rendered as a table, the two cases from the specification look like this:

| Crop | Field | Source value | API value | Status |
|---|---|---:|---:|---|
| Brokkoli | `row_spacing_m` | 50 cm | 0.5 m | `converted` |
| Karotte | `seed_rate_direct_value` | 5, no unit | – | `needs_clarification` |

### Supplier catalogues, windows and seed requirements (#2378)

Besides the crop fields of the specs, a row takes the supplier and planning
values of the crops page's spreadsheet import, with the same parsers and merge
rules (`farm/services/crop_import/catalogue_fields.py` reuses
`supplier_offers.py`, `supplier_associations.py` and `timing_windows.py`):

| Key | Content |
|---|---|
| `supplier_offers` | every offer of the crop: `supplier_name`, `supplier_homepage_url`, product name and links, `notes`, `seed_status`, `seed_exemption_status`, `germination_rate`, `package_currency` and `packages` (`size_value`, `size_unit` `g`/`seeds`, `price`) |
| `selected_supplier_name` | the seed-demand supplier; it needs an offer on the crop. `null` clears it, an omitted key leaves it |
| `supplier_names` | suppliers to associate without offer details |
| `pre_cultivation_windows`, `direct_sowing_windows`, `planting_windows`, `harvest_windows` | windows of one kind as text; each replaces only its kind |
| `timing_windows` | the crop's own windows as the crop endpoints write them |
| `seed_requirements` | the seed-rate object of the crop endpoints, keyed by cultivation method |

A `legacy_price` key in an offer (older exports) is accepted but ignored: it is
neither stored nor listed as a change, and a stored `price` stays as it is.
Offers are added or updated by supplier name. An empty value never clears a
stored one, and offers or packages the row omits stay
([merge rules](supplier-seed-status.md)). The preview shows the normalized
offers in `api_value` and, for a matched crop, each change in `changes`. A
repeated catalogue is `skip`. A currency that conflicts with stored package
prices (`supplier_offer_currency_conflict`), a selection without an offer
(`selected_supplier_without_offer`) or an invalid offer
(`invalid_supplier_offers`) blocks the row. An unreadable window cell is
dropped with a warning, as in the spreadsheet import. `supplier_name` keeps its
role in the identity and is not superseded by `selected_supplier_name`.

### Batches and concurrency

A preview takes **at most 500 rows**; more are refused with
`400 crop_import_too_many_rows` (`max_rows`) before any analysis. A project
runs one import request at a time, on this surface and on the crops page's
spreadsheet import alike. A second request gets
`409 crop_import_in_progress` with `retry_after` seconds and a `Retry-After`
header; imports of other projects are not affected. Import a larger catalogue
as consecutive drafts:

```python
for start in range(0, len(rows), 500):
    batch = {'items': rows[start:start + 500]}
    draft = post('/api/crop-imports/preview/', batch)
    while draft.status_code == 409:  # crop_import_in_progress
        sleep(int(draft.headers['Retry-After']))
        draft = post('/api/crop-imports/preview/', batch)
    post(f"/api/crop-imports/{draft.json()['draft_id']}/apply/",
         {'confirm': True, 'checksum': draft.json()['checksum'], 'acknowledge_warnings': True})
```

The slot lives in the shared cache. Like the rate limits it lapses when the
cache is unavailable: it protects server capacity, while the project row lock
and the idempotency below keep concurrent writes correct.

**Apply** re-reads the stored draft — it never re-analyzes a payload sent with
the apply call — and refuses unless all of the following hold:

| Refusal `code` | Cause |
|---|---|
| `confirmation_required` | `confirm` was not `true` |
| `checksum_mismatch` | the confirmed checksum is not this draft's |
| `draft_expired` | the draft is older than its TTL |
| `draft_has_errors` | at least one row is `blocked` |
| `warnings_not_acknowledged` | the draft has warnings and `acknowledge_warnings` was not `true` |
| `match_disappeared` | a matched crop was deleted between preview and apply |
| `execution_failed` | a serializer rejected a row; everything was rolled back |

The checksum is what turns "the preview I reviewed" into something the server
can verify rather than assume: preview and apply are separate requests, and
without it a client could confirm one analysis while a different one gets
written.

Execution runs inside a single `transaction.atomic()`. A rejection on row 7
leaves rows 1-6 unwritten — the batch was reviewed as a whole, so it is applied
as a whole.

## Idempotency and duplicates

Two layers, both aligned with the existing data model.

**Row identity** is the normalized `(name, variety, supplier)` trio, which is
exactly the `unique_crop_normalized` database constraint. A row that resolves
to an existing crop is an update, not an insert. If nothing would change, the
action is `skip` — so re-previewing and re-applying the same file converges
instead of accumulating rows. Matching is project-scoped, so a row can never
resolve to a crop in someone else's project.

Note the deliberate asymmetry: a row without a supplier only matches a crop
without a supplier. An unspecified row never overwrites a supplier-specific one.

**Draft identity** covers retries. Applying an already-applied draft performs no
writes and returns the original result with `already_applied: true`, so a client
that retries after a dropped response never doubles an import.

Duplicates *within* one payload are caught at preview time: the second row
naming the same crop is blocked with `duplicate_in_payload`.

## Known limitations

- **Deletion is crop-only.** Only `delete` tokens may soft-delete or restore
  crops. Suppliers, locations, fields, beds, planting plans, tasks, projects,
  members, invitations, and account areas still cannot be deleted or restored
  with any token. Global history restore remains session-only.
- **Read-only supporting data.** Suppliers, locations, fields, beds and tasks
  can be read but not changed with a token. Planned planting plans can be
  created in existing seasons and changed (allowlisted fields), not deleted. An import can
  create suppliers indirectly through `supplier_name`, `supplier_offers` and
  `supplier_names`, but there is no supplier write endpoint.
- **Three coarse scopes only.** There is no separate per-field or per-resource
  grant beyond the dedicated crop delete/restore scope.
- **One project per token.** Working across two projects means two tokens. This
  is the point, not an oversight.
- **Drafts expire after two hours** and are not garbage-collected on a schedule;
  expired rows stay in the table until someone prunes them.
- **Seed packages (stock) and images** are not part of the preview/apply
  import schema. Seed packages remain editable through the browser and crop
  endpoints.
- **`last_used_at` is coalesced** to at most one write per minute, so it is
  accurate to the minute rather than the request.
- **Rate limiting is not per-endpoint.** Reads are capped per token
  (`api_token_read`, `farm.agent_api.throttling`); writes draw on the owner's
  per-user budget (`user_write_burst`, `user_write`), shared with the browser
  and the owner's other tokens, plus the `library_write` scope for public
  library contributions (`library_admin_token_write` per token for a direct
  library edit token) — see
  [`account-trust-levels.md`](./account-trust-levels.md#rate-limits). There
  is no per-endpoint budget within those ceilings.

## Where the code lives

| Path | Contents |
|---|---|
| `backend/farm/models/agent_api.py` | `ProjectApiToken`, `CropImportDraft` |
| `backend/farm/agent_api/authentication.py` | bearer authentication |
| `backend/farm/agent_api/permissions.py` | scope/action rules |
| `backend/farm/agent_api/middleware.py` | surface allowlist above DRF |
| `backend/farm/agent_api/views.py` | token self-service, agent context and connected projects, import endpoints |
| `backend/farm/projects/views.py` (`ProjectSettingsView`) | read-only project settings (#2752) |
| `backend/farm/agent_api/openapi.py` | generated schema |
| `backend/farm/common/compact.py` | the `compact` list switch (#2747) |
| `backend/farm/services/crop_search.py` | crop list search `q` (#2747) |
| `backend/farm/services/crop_import/field_specs.py` | units, bounds, enums — single source of truth |
| `backend/farm/services/crop_import/units.py` | value/unit parsing and conversion |
| `backend/farm/services/crop_import/analysis.py` | preview generation |
| `backend/farm/services/crop_import/apply.py` | transactional execution |
| `backend/farm/services/crop_import/catalogue_fields.py` | supplier offers, windows and seed requirements of a draft row |
| `backend/farm/services/crop_import/limits.py` | 500-row cap and the per-project import slot, shared with the spreadsheet import |
| `frontend/src/pages/accountSettingsApiTokensCard.tsx` | token management UI |

`backend/farm/services/crop_import/spreadsheet.py` sits in the same package but
is **not** part of this surface (only its supplier and window helpers are
shared): it backs the crops page's own
`POST /api/crops/import/preview/` and `/import/apply/`, which take spreadsheet
rows directly instead of going through a `CropImportDraft`.
