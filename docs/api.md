# OpenFarmPlanner API

This guide explains the rules that apply across the OpenFarmPlanner REST API for
external clients: scripts, integrations and coding agents that authenticate with
a personal API token. Endpoints, fields and response shapes are not repeated
here. They are in the generated reference:

| What | Where |
|---|---|
| Reference (Redoc, this page) | [`/api/docs/`](/api/docs/) |
| Interactive reference (Swagger UI, "Try it out") | [`/api/docs/swagger/`](/api/docs/swagger/) |
| OpenAPI 3.1 document | [`/api/schema/`](/api/schema/) (YAML; `?format=json` for JSON) |
| Agent-specific crop schema | [`/api/agent/openapi.json`](/api/agent/openapi.json) (token required) |
| Remote MCP server (Streamable HTTP) | `/api/mcp` ([MCP Guide](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md)) |

All four schema endpoints are generated from the running server. The reference is public, but
every documented operation requires a token (or an OAuth 2.1 grant through `/api/mcp`). The agent-specific schema is
generated from the same field specifications the crop validator enforces. It
adds units, plausible ranges and accepted input spellings (`x-unit`,
`x-plausible-minimum`, …) and is the better source when importing crop data.
See [External Tool API Tokens](https://github.com/OpenFarmPlanner/planner/blob/main/docs/agent-api.md)
for the full import workflow and [Remote MCP Server Integration](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md)
for connecting ChatGPT, Claude and other external MCP clients via OAuth 2.1 or project API tokens.

The reference lists **exactly the operations an API token can reach**. Other
endpoints of the web app (admin, moderation, account management and
frontend-only helpers) exist but are not part of the external API and may
change without notice.

## Authentication and token lifecycle

Send a project API token as a Bearer credential:

```http
Authorization: Bearer ofp_pat_…
```

- **Creating a token.** In the app go to *Account settings → API tokens for
  external tools* and choose a name, a project, a scope, and an optional expiry
  date (at most one year out). The token is shown **once**. Only a hash is
  stored, so a lost token cannot be recovered; create a new one instead.
- **One project per token.** A token is bound to the project it was created
  for. It cannot reach other projects, even ones its owner belongs to.
  Removing the owner from the project disables the token immediately.
- **Scopes.**

  | Scope | Allows |
  |---|---|
  | `read` | `GET` requests |
  | `write` | `read` plus `POST`, `PUT` and `PATCH` |
  | `delete` | `write` plus crop soft-delete (`DELETE`) and `undelete` |

- **Expiry and revocation.** Tokens stop working at their expiry date or when
  revoked in the account settings. Revocation is immediate and permanent.
- **Failures.** An unknown, expired or revoked token gets `401` with
  `WWW-Authenticate: Bearer realm="api"`. A request without any credentials
  gets `403` with `"Authentication credentials were not provided."`. A valid token outside its scope or
  allowlist gets `403` with a `detail` naming the rule. Tokens cannot manage
  tokens, accounts, members, invitations or other projects.
- **No CSRF.** Bearer requests need no CSRF token. Never commit a token to a
  repository or put it on a command line; keep it in a secret store or an
  untracked environment variable.

`GET /api/agent/context/` returns the project id, project name and scope of
the calling token. Call it first to confirm where writes will land.
`GET /api/agent/projects/` lists the projects the credential reaches with ID,
name and scope (for an API token, its one project). `GET /api/project-settings/`
reads the planning settings of the token's project (region, currency, default
bed size, season pattern, succession rules); they cannot be changed with a token
(#2752, [agent-api.md](./agent-api.md#project-settings-and-connected-projects-2752)).

## Project and season context headers

| Header | With an API token | Without a token (browser session) |
|---|---|---|
| `X-Project-Id` | Optional. The project always comes from the token; a header naming a *different* project is rejected with `403`. | Required on project-scoped endpoints: `400` when missing or not an integer, `403` when not a member. |
| `X-Season-Id` | Optional. | Optional. |

`X-Season-Id` never causes an error. A missing or non-integer value means "no
season context", and planting-plan lists then return all seasons. The
reference shows each header only on the operations that read it. The value is
the `id` of a season from `GET /api/seasons/` (read-only for tokens: `id`,
`label`, `start_date`, `end_date`, `planting_plan_count`; other projects' and
soft-deleted seasons are not listed). With a season, planting plans are those of
that season plus plans carried into it, and tasks are those of that season; an
unknown ID returns an empty planting-plan list. See
[agent-api.md](./agent-api.md#seasons).

## Error format

Errors use JSON in one of these shapes:

- **Domain errors** carry a stable machine code plus an English explanation,
  and sometimes extra context fields:

  ```json
  {"code": "crop_name_conflict", "detail": "A general crop with this name already exists in this project."}
  ```

- **Validation errors** (`400`) map field names to lists of messages, e.g.
  `{"name": ["This field is required."]}`. Errors not tied to a field appear
  under `non_field_errors`. Nested serializer lists retain input positions,
  including empty objects for valid items, e.g.
  `{"beds": [{}, {"length_m": ["Ensure this value is greater than or equal to 0."]}]}`.
  DRF 3.18's `LIST_SERIALIZER_ERRORS_AS_DICT=False` compatibility setting
  preserves this format; plan a client contract migration before DRF 3.20
  removes it.

  Planting-plan writes (create, update, partial update) add two keys next to
  the field messages: `"code": "validation_error"` and `field_errors`, the
  same tree with each message as its stable code and parameters, e.g.
  `{"planting_date": ["The planting date must fall within the season (2026-03-01 – 2026-10-31)."], "code": "validation_error", "field_errors": {"planting_date": [{"code": "planting_date_outside_season", "start": "2026-03-01", "end": "2026-10-31"}]}}`.
  Number limits carry `limit` (`{"code": "min_value", "limit": 1}`). A message
  without a stable code stays its text in `field_errors`. The web app
  localizes from these codes (`farm/common/validation_codes.py`, #2471).
- **Authentication, permission and not-found errors** use
  `{"detail": "…"}`. A `404` is also returned for objects in other projects,
  so their existence is not revealed.
- **Rate limits** (`429`) add `retry_after` (seconds) to the body; see
  [Rate limits](#rate-limits).

Branch on `code`, never on `detail`. Messages may be reworded; codes are stable
(see [Versioning and deprecation](#versioning-and-deprecation)).

### Error codes on the token surface

| Code | Status | Where | Meaning |
|---|---|---|---|
| `crop_name_conflict` | 409 | `POST`/`PUT`/`PATCH /api/crops/` | A general crop (empty Sorte) with this name already exists. See [Duplicate rule](#duplicate-rule). |
| `confirmation_required` | 400 | crop import apply | `confirm` was not `true`. |
| `checksum_mismatch` | 400 | crop import apply | The checksum does not belong to this draft. |
| `draft_expired` | 400 | crop import apply | Re-run the preview. |
| `draft_has_errors` | 400 | crop import apply | Blocked rows; the draft cannot be applied. |
| `warnings_not_acknowledged` | 400 | crop import apply | Send `acknowledge_warnings: true`. |
| `match_disappeared` | 400 | crop import apply | A matched crop was deleted after the preview. |
| `execution_failed` | 400 | crop import apply | A row failed to save; the whole import was rolled back. |
| `crop_import_too_many_rows` | 400 | crop import preview/apply, spreadsheet import | More than 500 rows in one request (`max_rows`); split the batch. |
| `crop_import_in_progress` | 409 | crop import preview/apply, spreadsheet import | Another import request of the project is running; retry after `retry_after` seconds (`Retry-After` header). |
| `planting_plan_import_too_large` | 400 | planting-plan import preview/apply | More than 50 rows for a token or MCP connection (`max_plans`); split the call. |
| `planting_plan_import_seasons_not_allowed` | 400 | planting-plan import apply | Tokens cannot create seasons; create the season in the app first. |
| `season_not_found` | 400 | planting-plan import preview/apply | `X-Season-Id` is not a season of the bound project; use `list_seasons`. |
| `request_id_required` | 400 | planting-plan import apply | Send a `request_id` (UUID); a retry with the same id never duplicates. |
| `planting_plan_import_project_changed` | 409 | planting-plan import preview/apply | `expected_project_id` differs from the project of the token. |
| `planting_plan_import_empty` | 409 | planting-plan import apply | No row can be created; `preview` lists every row and why. |
| `bed_capacity_exceeded` | 409 | planting-plan import apply, planting-plan PATCH (token) | A row or the changed plan does not fit its bed by the save rule (`row_index` on import, `capacity`); nothing was saved. |
| `crop_import_operation_unavailable` | 409 | planting-plan import apply | The `request_id` was already used for different rows; use a new one. |
| `layout_allocation_busy` | 409 | planting-plan import apply, planting-plan PATCH (token) | Another change is being saved in the project; nothing was saved, retry (with the same `request_id` on import). |
| `planting_plan_changed` | 409 | planting-plan PATCH (token) | `expected_updated_at` is outdated; nothing was saved, `current` holds the plan to retry from. |
| `planting_plan_changed_in_app_only` | 409 | planting-plan PATCH (token) | The plan has recorded work, individual plants or a drawn layout (`reason`); change it in the app. A bed change that cannot take a bed layout along adds `placement_code` (one of the three codes below). |
| `layout_move_bed_too_small`, `layout_move_bed_unmeasured`, `layout_move_position_occupied` | 409 | planting-plan PUT/PATCH (session) | The crop layout cannot move unchanged to the new bed; nothing was saved. Resend with `allow_placement_removal: true` to move without the placement. `POST /api/planting-plans/{id}/bed-change-check/` with the values to be saved answers the question without saving (`code`, or null). |
| `area_follows_rows` | 409 | planting-plan PATCH (token) | The area of a plan with explicit rows follows its rows; leave `area_usage_sqm` out. |
| `field_not_allowed`, `actual_dates_not_allowed`, `rotation_conflict_accepted_not_allowed` | 400 | planting-plan PATCH (token) | A field outside the token allowlist (`fields`); nothing was saved. |
| `crop_name_required` | 400 | `publish-public` | The crop has no name. |
| `existing_crop_requires_link` | 409 | `POST /api/public-crops/{id}/import/` | The project already has an unlinked crop that matches the entry; `import-preview` lists it. Nothing was imported. |
| `duplicate_general_crop` | 409 | `POST /api/public-crops/{id}/import/` | Several general crops of the project match the entry's species; nothing was imported. |
| `import_requires_confirmation` | 409 | `POST /api/public-crops/{id}/import/` | The linked crop has local changes; `existing_crop_id` names it. Send `mode: "update"` with `target_crop_id` to overwrite it on purpose. |
| `multiple_linked_crops` | 409 | `POST /api/public-crops/{id}/import/` | Several crops in the project are linked to this entry (`linked_crop_ids` lists them). Specify `target_crop_id` instead of relying on the deprecated targetless update. |
| `target_crop_not_linked` | 400 | `POST /api/public-crops/{id}/import/` | `target_crop_id` is not an active crop in the bound project linked to this library entry. |
| `invalid_target_crop_id` | 400 | `POST /api/public-crops/{id}/import/` | `target_crop_id` is not a positive integer, or was combined with `mode: "new"`. |
| `public_crop_import_project_changed` | 409 | `POST /api/public-crops/{id}/import/` | `expected_project_id` differs from the project of the token. |
| `public_library_terms_required` | 400 | `publish-public` | Send `accepted_public_library_terms: true` once. |
| `public_crop_publishing_checks_failed` | 400 | `publish-public` | Data-quality checks failed; `checks.blocking_reasons` names every failed check (`missing_crop_species`, `crop_species_unavailable`, `missing_original_language`, `missing_required_fields`, `duplicates`). |
| `duplicate_public_crop` | 409 | `publish-public` | A similar library entry exists; see `duplicates`. |
| `public_crop_update_blocked` | 409 | `publish-public` | The library entry has a newer version this crop has not taken over. |
| `public_crop_link_unavailable` | 409 | `publish-public` | The linked entry was withdrawn or removed; see `reason`. |
| `crop_species_pending` | 409 | public crop update | The entry's species is awaiting moderation. |
| `library_pin_requires_link` | 400 | `PATCH /api/crops/` | `library_pinned_fields` was set on a crop without a library link. |
| `library_pin_field_not_allowed` | 400 | `PATCH /api/crops/` | A named field cannot be pinned on this crop (see `library_pinnable_fields`); `fields` lists them. |
| `library_pin_field_empty` | 400 | `PATCH /api/crops/`, `POST /api/crops/{id}/public-sync/` | A newly pinned field has no value; `fields` lists them. |
| `public_crop_sync_field_empty` | 400 | `POST /api/crops/{id}/public-sync/` | `push_fields` names a field without a local value (it would clear the library's value); `fields` lists them. |
| `library_pin_field_not_in_update` | 400 | `POST /api/public-crops/{id}/import/` | `pin_fields` names a field that is not a differing, pinnable field of the pending update (`pinnable` in `public-update`), or is used outside `mode=update`; `fields` lists them. Renamed from `library_pin_field_not_local_change`, which only accepted locally changed fields. |
| `pending_proposal_limit_exceeded` | 429 | library writes | Too many of your contributions are awaiting moderation. |
| `project_crop_limit_reached` | 409 | every crop creation, crop imports | The project is at its crop ceiling; `limit` gives it. An import is refused as a whole. See [data-growth guard rails](./account-trust-levels.md#data-growth-guard-rails). |
| `user_project_limit_reached` | 409 | `POST /api/projects/`, `create-demo`, `restore` | The account administers the maximum number of projects; `limit` gives it. |
| `library_editor_moderator_required` | 403 | `PUT`/`PATCH /api/public-crops/{id}/`, `POST /api/public-crops/{id}/change-proposals/` | Only library moderators edit entries directly. Contribute from your own crop with `publish-public` or the push part of `public-sync`. |
| `bulk_approval_limit_exceeded` | 400 | `GET /api/public-crops/pending-change-proposals/bulk-review/`, `POST .../bulk-approve/` | More proposals than `limit` (50) in one request; select fewer. |
| `invalid_payload` | 400 | public crop update | The body must be a JSON object. |
| `api_token_required` | 403 | `/api/agent/context/`, `/api/agent/projects/` | Called without a token. |

## Pagination and filtering

List endpoints use page-number pagination:

```json
{"count": 240, "next": "https://…/api/crops/?page=2", "previous": null, "results": [ … ]}
```

- `?page=N` selects a page, and `?page_size=N` sets its size: 100 by default,
  at most 1000. Follow `next` until it is `null`.
- Filters are per endpoint and listed as query parameters in the reference,
  e.g. `include_deleted` on crops and `q` on suppliers (the supplier list is
  capped at 20 matches). There is no generic filter or ordering syntax.

## Multilingual fields

The UI languages are German (`de`) and English (`en`). Localized response
fields use the first match from:

1. the `?language=de|en` query parameter,
2. the token owner's stored language preference (unless "automatic"),
3. the `Accept-Language` header,
4. English.

Fields such as `crop_display_name` return the resolved text, and a matching
`*_language_code` field names the language actually used; it can differ when a
translation is missing. `crop_species_translations` returns every available
species name keyed by language code. User-entered text (names, varieties,
notes) is stored and returned as written, without translation.

## Crop values: Kultur, Sorte and inheritance

A crop row with an empty `variety` is the general **Kultur**. A row with a
`variety` is a **Sorte**. A Sorte linked to a `crop_species` inherits unset
planning fields (spacings, durations, seed rates, …) from its project's general
Kultur of the same species. Nothing is copied:

- Plain fields such as `row_spacing_cm` are the **raw** values stored on that
  row. A raw `null` on a Sorte means "inherited".
- `effective_values` carries the values actually in effect, and
  `inherited_fields` lists which of them came from the Kultur. Calculations
  in the app always use the effective values.
- Writing a value sets an override; clearing it restores inheritance.
- `crop_family`, `nutrient_demand` and `rotation_break_years` describe the
  species and cannot be overridden on a linked Sorte. A value sent for one is
  stored on the Kultur when it fills a gap there and rejected when it
  contradicts it.

`seed_type` (`open_pollinated`, `f1_hybrid`, or `''` for unknown) is a Sorte-only
field: it is rejected on a general crop and never inherited, so it does not
appear in `effective_values`.

### Read and write names on crops

A few crop values are returned under a different name than the one that
writes them. Sending back the shape a `GET` returned never succeeds while
silently dropping a value (#2377):

| Returned as | Written as | Sending the returned name |
| --- | --- | --- |
| `supplier_data` | `supplier_data_input` | Accepted as an alias with the same validation; errors are reported under `supplier_data`. When both are sent, `supplier_data_input` applies (see below). |
| `image_file` (`{id, storage_path}`) | `image_file_id` | An unchanged value is ignored, so a read-modify-write round trip works; a different value is rejected with `400` naming `image_file_id`. |
| `supplier` (legacy) | `supplier_id` (deprecated) | Same as `image_file`. |

Supplier offers are a complete list: a row with an `id` updates that offer,
a row without one adds an offer, and offers not listed are deleted.

**Deprecated:** when a write carries both `supplier_data` and
`supplier_data_input`, `supplier_data` is ignored. The web app sent the
returned offers alongside its edits until this change, and tabs opened before
that deploy still do. Once no such client remains, sending both will be
rejected with `400`.

## Light requirement

`light_requirement` (crops and public crop entries) is always answered as an
array of `full_sun`, `partial_shade` and `shade`: `[]` when unset,
`["full_sun"]` for one value, several values in that order. Send an array as
well. A single string (`"full_sun"`) or `""` is still accepted on writes for
older clients, but responses never return a string since #2393; a client that
read a string for one value has to read the array instead.

## Plant families

`crop_family` is the **botanical name** of a family from the curated list at
`GET /api/plant-families/` (e.g. `"Brassicaceae"`); the list returns each
family's `display_name` in the request language, its `translations` and its
`default_rotation_break_years`. Matching on write ignores case and surrounding
whitespace; `""` or `null` clears the family; any other name is rejected with
`400` and a message naming the list endpoint. Crop responses also carry
`crop_family_display_name` and the read-only `effective_rotation_break_years`.

`rotation_break_years` counts the calendar years **without** the family on the
same bed in between: a family grown last in year Y may return from year
Y + break + 1, so "every 4 years" is a break of 3. The effective break is the
crop's own value, otherwise its family's default, otherwise `null`. The crop
import (`/api/crop-imports/preview/`) also accepts common German/English names
and synonyms such as `"Kreuzblütler"` and converts them.

`tags` is a list of the user's own tag names on a crop (project data, never
published to the crop library). Names are cleaned up on write, and a name the
project already uses in another case takes that spelling, so `"kräuter"`
reuses `"Kräuter"`. A Sorte with an empty list uses its Kultur's tags
(`effective_values.tags`). The crop import accepts the keys `tags` and `tag`;
the former `groups`/`gruppen`/`gruppe` are deprecated aliases that still work. Details:
[crop-tags.md](./crop-tags.md).

Each affected field is marked accordingly in the reference.

## Duplicate rule

Crop identity is the normalized name plus normalized Sorte (`variety`) within a
project:

- **Empty Sorte:** creating or renaming a general crop to a name that already
  has a general crop returns **`409 crop_name_conflict`**, but only when the
  name is the only problem. If other fields also fail validation, you get a
  `400` listing all fields, including `name`.
- **Non-empty Sorte:** a duplicate name + Sorte pair is a plain `400`
  validation error on `name`. Several Sorten of the same Kultur are normal.
- `GET /api/crops/duplicate-check/?name=…&variety=…` checks both conditions
  without writing anything (`exists`, `name_exists`).
- Updating a row without changing its identity never trips the rule, so
  legacy duplicates stay editable.

## Public crop library read and import

Every token reads the published library: `GET /api/public-crops/` filters with
`q`, `name`, `variety` and `crop_species` (there is no `search` parameter) and
never returns drafts, withdrawn or removed entries, whoever owns the token.
`POST /api/public-crops/{id}/import/` (scope `write`) imports one entry into the
token's project as a linked crop; `GET /api/public-crops/{id}/import-preview/`
lists the project crops it would collide with. A matching crop answers `409`
(`existing_crop_requires_link`, `duplicate_general_crop`,
`import_requires_confirmation`, `multiple_linked_crops`,
`public_crop_import_project_changed`), never an overwrite. Details and the
refused actions:
[agent-api.md](./agent-api.md#crop-library-for-every-token-2693).

## Public crop library write rules

The public crop library (Kulturbibliothek) is shared across all users and
licensed under CC BY-SA 4.0. Project crops relate to library entries in four
cases:

1. **Not linked:** `POST /api/crops/{id}/publish-public/` offers the crop
   to the library.
2. **Library has a newer version:** the project copy must take it over in the
   app first. A publish answers `409 public_crop_update_blocked` until then.
3. **Linked, with local changes:** `publish-public` proposes the changes as an
   update of the linked entry.
4. **Linked and in sync:** nothing to publish.

**Locally pinned fields.** A linked crop can keep single values locally on
purpose, e.g. a harvest duration that differs because of the local climate:
`PATCH /api/crops/{id}/` with `library_pinned_fields` (model field names such
as `harvest_duration_days` or `distance_within_row_m`, only from the crop's
`library_pinnable_fields`; never `name` or `variety`, and the
plant-family / nutrient-demand fields never on a variety linked to its general
crop). `GET /api/crops/{id}/public-sync/` reports per differing field whether it
can be pinned (`pinnable`) and otherwise why (`pin_blocked_reason`: `identity`,
`species_invariant`, `empty` or `own_names`), and likewise whether it can be shared
(`pushable`, `push_blocked_reason`: `identity`, `empty` or `own_names`, a
selection of only own pest names). A field without a
local value only takes the library's value: `POST` rejects it under
`push_fields` (`public_crop_sync_field_empty`) and `pin_fields`
(`library_pin_field_empty`). A pinned field
is never published or overwritten by a library update, and a crop that differs
from its entry only in pinned fields counts as in sync (case 4).
`library_pinned_values` returns the entry's current value for each pinned
field. Clearing a pinned field releases its pin; removing the library link
clears all pins. When a library update is pending, `GET
/api/crops/{id}/public-update/` marks each change with `locally_changed`,
`pinnable` and `pin_blocked_reason` (as in `public-sync`; `can_keep_local` is
deprecated and equals `locally_changed` and `pinnable`); `POST
/api/public-crops/{id}/import/` with `mode: "update"` takes `target_crop_id`
(the reviewed project crop to update; must belong to the active project and be
linked to the entry, otherwise `400 target_crop_not_linked`; omitting it is
deprecated and refused with `409 multiple_linked_crops` when several crops are
linked), `pin_fields` (keep
those values of the update pinned instead of taking the library value: any
change with `pinnable: true`, whether a local edit, a library-only change or
both; anything else is `library_pin_field_not_in_update`), `unpin_fields`
(release pins so they take the library value) and `base_version` (409
`stale_public_crop_version` when the entry changed since). A decision that
keeps `cultivation_types` and takes `cultivation_type` (or the other way
round) never stores a contradicting pair: the list is authoritative and the
single type follows it.

**Every library write made with an API token is moderated,** regardless of
the token's scope or the owner's trust level:

- `publish-public` answers `202` with `operation: "pending_moderation"` and a
  `change_proposal`; nothing goes live.
- `PUT`/`PATCH /api/public-crops/{id}/` is for library moderators only (see
  below); a moderator's token gets `202` with the created change proposal
  instead of editing the entry.
- A moderator approves or rejects the proposal in the app. The number of
  pending proposals per account is capped (`429
  pending_proposal_limit_exceeded`).
- Send `X-Client-Declared-Type: agent` if your client is automated. It labels
  the proposal for moderators. It is a self-declaration and changes neither
  permissions nor rate limits.

**Direct library edits are moderator-only.** Since #2417, `PUT`/`PATCH
/api/public-crops/{id}/` and `POST /api/public-crops/{id}/change-proposals/`
answer `403 library_editor_moderator_required` unless the account is a
library moderator, whatever its trust level and whether it uses a session or
a token. To change library values, change your own project crop and
contribute the chosen fields: `POST /api/crops/{id}/public-sync/` with
`push_fields` for a linked crop, or `POST /api/crops/{id}/publish-public/`
for a new entry. Both keep the moderation rules above, and only the fields you
name are sent. `revert/` stays available, but a non-moderator's restore is
always queued for review.

**Public crop names come from the linked species.** When you publish or update
a species-linked crop in the library, its stored public `name` is derived from
the linked `CropSpecies`'s canonical (non-regional) name in the entry's
`original_language_code`, and stays synced if that species is renamed or
relinked. Your private project crop keeps its own `name`.

**Values a variety only inherits are not published.** A species-linked
variety that takes a value from your general crop (`inherited_fields` on
`GET /api/crops/{id}/`) does not send it to the library: `publish-public`
leaves it to the library's general entry, and such fields do not count as a
difference to contribute. Exception: a required duration, harvest window or
standing time that an existing general library entry lacks stays on the
variety. To share an inherited value on purpose, name it in `push_fields`.
The `public-sync` preview marks a differing inherited value with
`local_inherited: true`.

Publishing requires accepting the library contribution terms once
(`accepted_public_library_terms: true`). Published data is licensed
irrevocably under CC BY-SA 4.0.

## Rate limits

Limits are counted on rolling windows. Writes draw on one budget per user,
shared by the browser and all of that user's tokens, so a second token does
not double it. Account age and `X-Client-Declared-Type` do not change any
limit.

| Requests | Counted per | Default limit |
|---|---|---|
| Reads (`GET`, `HEAD`, `OPTIONS`) | token | 2000 / hour |
| Writes (every other method, invalid requests included) | user | 120 / minute and 2000 / hour |
| Public crop library writes: `publish-public`, the push part of `public-sync`, public-crop edits and change proposals | user | 60 / hour, on top of the write budget |

Operators can change these per deployment. Every response that counted
against a limit says where you stand, in the
[IETF RateLimit header format](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/),
with one item per limit:

```http
RateLimit-Policy: "user_write_burst";q=120;w=60, "user_write";q=2000;w=3600
RateLimit: "user_write_burst";r=118;t=60, "user_write";r=1998;t=3600
```

`q` is the quota and `w` the window in seconds; `r` is the number of requests
left and `t` the number of seconds until the oldest counted request leaves
the window. Pace your client so that `r` does not reach 0. When a limit is
hit the API answers `429` with a `Retry-After` header and `retry_after` in
the body; wait that many seconds. Moderated library contributions are
additionally capped by pending proposals, as above.

## Versioning and deprecation

- The API is currently unversioned and served under `/api/`. The schema's
  `info.version` is the OpenFarmPlanner release version, not an API version.
- **Additive changes** (new endpoints, new response fields, new optional
  parameters, new error codes) ship without notice. Ignore unknown fields.
- **Breaking changes** to documented operations (renamed paths or fields,
  removed fields, changed types or status codes) keep the old spelling working
  as a deprecated alias for a transition period. They are announced in
  [`CHANGELOG.md`](https://github.com/OpenFarmPlanner/planner/blob/main/CHANGELOG.md) before the alias is removed. Deprecated aliases
  are not listed in the reference.
- If a breaking change cannot be made compatible, it will be released under a
  new version prefix (`/api/v2/`) alongside the current API.
- Endpoints not in this reference carry no compatibility promise.

## Data licensing and privacy

- **Your project data** (crops, locations, beds, plans, tasks, suppliers) belongs
  to your project and is only reachable with that project's tokens. Using the
  API does not publish anything.
- **Public crop library contributions** are licensed under
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Reuse of
  library data requires attribution and share-alike.
- **Personal data.** Tokens act on behalf of the account that created them.
  Writes are recorded in the project history under that account's name.
  Responses can contain personal data of other
  project members (e.g. history actor names), but never their email addresses:
  members are identified by `display_name` / `display_label` only, and a member
  without a name is labelled `Member #<id>`. Process it only as your use case
  requires, in line with the GDPR (DSGVO), and do not copy it into other
  systems unnecessarily. Your own account data can be exported and deleted in
  the app's account settings; these functions are not available with a token.
- The privacy policy and terms of use shown in the app apply to API use.


### Conflicts during crop identity changes

Undelete, per-crop revision restore, sibling rename cascades and library
link/update/sync validate prospective active identities under the project lock.
A nonempty variety is identified by normalized name plus variety within its
project, regardless of supplier. Conflicting direct writes return HTTP 409 with
`code: crop_variety_conflict`; ordinary serializer validation retains its HTTP
400 field error. Unchanged legacy variety duplicates remain editable.

The complete operation rolls back on conflict, including earlier sibling saves,
revisions, companion changes, library proposals, pins and source metadata.
Only recognized identity database constraints are translated after rollback;
unrelated integrity failures remain errors. A full project restore and selective
import undo also reject newly introduced variety duplicates in their projected
final state, while preserving unchanged legacy duplicates.

For local acceptance, preview `seed_variety_conflict_acceptance --username <local-user>
--database-name <exact-local-database>` with `OFP_LOCAL_TEST_DATA=1` and
`DJANGO_ENV=development`; inspect the printed database target, then repeat with
`--apply`. The command requires this checkout's migrations, a local database and
an existing active user. It creates one private synthetic project and never
resets existing fixtures or touches the public library. In that project, rename
general Source to Target, restore Beet/Boltardy's creation revision, and undelete
the old Carrot/Nantes (with/without supplier). Each action must keep correction
or cancel available and leave all rows unchanged after its conflict. Repeating
the command preserves manual edits. No production execution is permitted.
