# Changelog

All notable changes to this project will be documented in this file.

The format is based on Conventional Commits and is managed by Python Semantic Release.

## Unreleased

- Remove the browser agent login and retire its sessions (#1191).
  `AgentLoginToken`, its Django admin, `/agent-login/<token>/` (also under
  `/openfarmplanner/`, now `404`), the `AGENT_LOGIN_ENABLED` setting and the
  `agent_login_consume` throttle (`THROTTLE_AGENT_LOGIN_CONSUME`) are gone,
  with every `agent_mode` / `agent_project_id` branch (project context,
  projects bootstrap, project-admin and contribution checks, usage capture,
  MCP connection management). Migration `farm.0224_retire_agent_login` drops
  the table and deletes the database sessions the login created; it is
  reversible (an empty table comes back, deleted rows do not). The deprecated
  `config/legacy_agent_sessions.py` guard flushes any remaining such session
  before authentication on HTTP and WebSocket requests, so it never becomes an
  ordinary superuser session; it can go 14 days (`SESSION_COOKIE_AGE`) after
  the last pre-change worker stopped (in practice: `farm.0224` applied in
  production plus 14 days). API tokens and MCP connections are unchanged.
  Deploy step, before `farm.0224` runs in production: the migration drops the
  only record of used links, so export it first with

  ```sql
  SELECT u.id AS user_id, u.username, u.email, t.project_id, t.created_at,
         t.used_at, t.used_by_ip, t.used_user_agent
  FROM farm_agentlogintoken t JOIN auth_user u ON u.id = t.created_by_id
  WHERE t.used_at IS NOT NULL ORDER BY t.used_at;
  ```

  No rows (or the login was never enabled in production): nothing more to do.
  Otherwise keep the result and audit what those superusers created from each
  `used_at` on (API tokens, crop-library tokens, Django admin changes): the
  admin and the credential endpoints never checked the agent-session markers,
  so retiring the sessions does not revoke credentials created through them.
  No manual session invalidation is needed; `AGENT_LOGIN_ENABLED` and
  `THROTTLE_AGENT_LOGIN_CONSUME` can be removed from the backend `.env` and
  are ignored if left.
- Let moderators read the crop-library moderation queue through an MCP OAuth
  connection, and drop personal data from every token and MCP queue response
  (#2750). New `McpOAuthGrant.library_moderation_read` (migration
  `farm.0216`, default off): the consent context returns
  `can_read_library_moderation`, the consent decision and
  `PATCH /api/mcp/oauth/connections/<id>/` take `library_moderation_read`
  (moderators only; omitted in the PATCH means unchanged), and the connection
  list returns the access in effect. `McpOAuthAccessToken.reads_library_moderation()`
  checks the switch and live moderator status on every request. For API tokens
  and MCP connections, `GET /api/public-crops/moderation-queue/` and its detail
  (tools `list_moderation_queue`, `get_moderation_queue_item`) now return
  `contributor` as `{"label": "contributor_N"}` (per response) instead of
  `display_name` and `trust_level`, leave out `reviewer`, `review_note`,
  `moderator_comments`, `review.contributor_note`, history actors and notes, and
  provenance author/reviewer labels and IDs, and add `has_review_note`,
  `has_note`, `review.has_contributor_note` and `has_contributor_reason`;
  `summary` keeps only its system-composed part. The `contributor` filter is
  refused for tokens and connections (`400 invalid_query_parameter`) and removed
  from the MCP tool schema (`MCP_INVENTORY_VERSION` `2026-12-20.1`). Browser
  sessions are unchanged. Documented in `docs/mcp.md`, `docs/agent-api.md`,
  `docs/crop-library-architecture.md` and `docs/data-model.md`.
- Let one MCP OAuth connection reach several projects with a permission per
  project (#2752). New `McpOAuthGrantProject` (grant, project, scope) and
  `McpOAuthGrant.auto_add_new_projects`; grants and access tokens no longer
  store a project or scope (migrations `farm.0213`-`0215`; `0214` copies every
  existing grant's project and scope, automatic option off). Every project tool
  takes `project_id` (mandatory with several connected projects, optional with
  one, refused when not connected; API tokens stay bound to their project) and
  answers with `selected_project`. New REST endpoints `GET /api/agent/projects/`
  and read-only `GET /api/project-settings/` with MCP tools
  `list_connected_projects` and `get_project_settings`
  (`MCP_INVENTORY_VERSION` `2026-12-18.3`). New session-only
  `PATCH /api/mcp/oauth/connections/<id>/`; the connection list returns
  `projects` and `auto_add_new_projects` instead of `project`, `project_name`
  and `scope`. The consent decision takes `projects` and
  `auto_add_new_projects` (deprecated shim: `project_id` + `granted_scope`).
  Membership removal drops the project from the user's connections. The
  consent page and the new edit dialog share `McpProjectSelectionFields`.
  Documented in `docs/mcp.md`, `docs/agent-api.md`, `docs/api.md` and
  `docs/data-model.md`.
- Keep member email addresses out of API-token and MCP responses (#2746). For
  token and MCP credentials, `created_by_user`, `updated_by_user` and
  `rotation_conflict_accepted_by_user` on planting plans (`AuditUserSerializer`)
  no longer contain `email`, and `display_name` / `display_label` are the
  member's name or `Member #<id>` (no username, no `Name (email)`); `history_user`
  and `actor_label` of `GET /api/crops/{id}/history/` use the same label. Browser
  sessions and the UI are unchanged. The published schema describes the reduced
  object; `farm/tests/test_token_member_privacy.py` calls every read tool and
  REST endpoint and fails on any member address. Documented in `docs/mcp.md`,
  `docs/agent-api.md` and `docs/api.md`.
- Add growing-area import and aligned interchange exports in ODS, XLSX, CSV and
  JSON (`POST /api/growing-area-imports/preview/` and
  `POST /api/growing-area-imports/apply/`, session-only, #2125; documented in
  `docs/growing-area-import-export.md`): creates locations, parcels/fields and
  beds together in any row order, validates optional dimensions/areas without
  applying project bed defaults, preserves own vs. inherited site conditions
  and optional schematic placements, skips unchanged existing records, blocks
  conflicting or ambiguous records atomically, remaps cross-project numeric
  IDs safely, uses season-effective creation, records one undoable
  `BatchOperation` (`source="growing_area_import"`), adds downloadable
  templates (ODS first) and the Growing Areas import dialog on `/app/fields-beds`.
- Add optional non-unique `eppo_code` (5–6 uppercase alphanumeric characters,
  indexed) and matching `eppo_source_url` (`https://gd.eppo.int/taxon/<CODE>`,
  structural validation only) to `crops.CropSpecies` via schema-only migration
  `crops.0022_crop_species_eppo_code` (#2467). Editable only through moderation
  and the `CropSpecies` API (`CropLibraryApiToken`); exposed read-only on
  `CropSpeciesSerializer`, `PublicCropSerializer`, `crops.serializers.CropSerializer`,
  and project `CropSerializer`. Displayed read-only with canonical EPPO links
  in public crop library details, `CropSpeciesPicker`, and moderation tables
  (omitted from project crop details), matched by library and species search
  with `normalize_search_text` folding, included read-only in crop spreadsheet,
  JSON, and project tabular exports, and ignored cleanly by crop import.
- Remote Model Context Protocol (MCP) Streamable HTTP server (`/api/mcp` /
  `/api/mcp/`) with OAuth 2.1 + PKCE S256 (RFC 9728/8414 metadata, RFC 7591
  dynamic client registration, `/app/mcp/authorize` project/scope consent UI,
  single-use codes, rotating refresh tokens with replay revocation, RFC 7009
  revocation, Account settings connection management) and `ProjectApiToken`
  Bearer compatibility (#952). Dispatches all 50 externally accessible public
  and superuser opt-in API operations directly through existing DRF views with
  versioned inventory (`farm/mcp/registry.py`) and CI drift detection
  (`farm/tests/test_mcp_api_parity.py`). Schema-only migration
  `0198_mcp_oauth_models` adds `McpOAuthClient`, `McpOAuthGrant`,
  `McpOAuthAuthorizationCode`, `McpOAuthAccessToken`, and
  `McpOAuthRefreshToken`.
- Add bulk updating of selected project crops from linked public crop-library
  entries (`POST /api/crops/bulk-library-update/preview/` and
  `POST /api/crops/bulk-library-update/`, session-only, #2466): classifies
  logical field groups against trusted `PublicCropRevision` baselines into safe
  updates, safe fills, protected local pins, and unpinned conflicts; updates
  general crops before varieties to preserve live inheritance without frozen
  overrides; supports `keep_local` (default), `take_library`, and per-crop/group
  `individual` resolution with optional pinning; enforces signed preview-token
  concurrency checks, bounded batch limits, savepoint-isolated per-crop
  validation, and one grouped `BatchOperation` (`source="public_library_bulk_update"`)
  with selective undo; adds the multi-selection action and compact confirmation
  dialog on My crops without mutating public library entries or proposals.
- Derive `PublicCrop.name` and `name_normalized` from the linked `CropSpecies`
  in the entry's `original_language_code` (canonical, non-regional name) on
  publication, republish, proposal approval, restore, species relink, and
  species rename/approval (`CropSpecies.canonical_name()`,
  `sync_public_crop_names_for_species()`, #2404). `POST /api/public-crops/{id}/relink-species/`
  also repairs stale stored names when the species link is already correct,
  rejects arbitrary `name` overrides, accepts `base_version` (required for API
  tokens, `400 base_version_required`, `409` on stale version), and is opted
  into `api_token_library_admin_actions` under `library_admin_token_write`
  with revision origin tracking. Data migration
  `0197_reconcile_public_crop_species_names` reconciles existing stale
  published and draft entries safely without altering unlinked or
  withdrawn/removed rows.
- `issue-parent-link.yml` also reconciles the native epic hierarchy (#2399):
  weekly and on dispatch (dry run unless `mode=apply`; scheduled writes need the
  `EPIC_ARCHIVE_APPLY` repository variable) it detaches children closed for 30+
  days once their `Parent epic: #N` declaration is durable, backfills open
  declared children and reports capacity. Reopened issues relink, edits of
  closed issues no longer relink, and a full epic fails with its capacity.
- Project Settings → Members now explains the existing `member` and `admin`
  project roles (`ProjectSettingsMembersSection`,
  `ProjectRolePermissionsOverview`, #2455): compact option descriptions in the
  invitation role selector and member role-change menu, a live role summary
  beneath the invitation selector, and an on-demand responsive
  Popover/Dialog comparison (`Roles and permissions`) reachable by both admins
  and non-admin members across all seven locales and the user manual.
- Project settings → General and global settings search now show the regional
  crop-name selector only for UI languages with regional variants
  (`REGIONAL_CROP_NAME_LANGUAGES` / `supportsRegionalCropNames` in
  `frontend/src/i18n/languages.ts`, currently `de`); non-regional languages omit
  the control and search entry cleanly without resetting or sending
  `Project.region` on unrelated saves (#2461).
- `PublicCropLibraryPage` now deselects withdrawn, removed, or missing entries
  once (dropping `cropId`, `tab`, and `discussionId` via `replace` and clearing
  both `selectedPublicCropId` / legacy `selectedPublicCultureId` and
  `publicCropLibraryViewState`) instead of looping between the spinner and empty
  view, and shows a localized notice with a contributor republish link or
  moderator restore action. `PublicCropSerializer` exposes `is_contributor` so
  own entries open a withdrawal dialog without requiring a moderation reason,
  and `PublicCropViewSet.retrieve` returns structured 404 metadata
  (`public_crop_withdrawn` / `public_crop_removed`) only for the entry's
  contributor or a moderator (#2463).
- The token import (`/api/crop-imports/`) accepts `supplier_offers`,
  `selected_supplier_name`, `supplier_names`, the `*_windows` cells,
  `timing_windows` and `seed_requirements` through the spreadsheet import's
  parsers and merge rules (`crop_import/catalogue_fields.py`); preview fields
  gain an optional `changes` list. Both import paths take at most 500 rows per
  request (`400 crop_import_too_many_rows`) and one import request per project
  at a time (`409 crop_import_in_progress`, `Retry-After`), held in the shared
  cache (`crop_import/limits.py`) (#2378).
- Data-growth guard rails (#2379): `MAX_CROPS_PER_PROJECT` (20,000) and
  `MAX_PROJECTS_PER_USER` (50 administered, active projects) refuse further
  crops or projects with `409 project_crop_limit_reached` /
  `user_project_limit_reached` and a numeric `limit`; the crop check runs in
  `Crop.save()` for every creation path, imports are refused as a whole and
  the spreadsheet preview returns `crop_capacity`. Every `429` writes one
  `config.throttle_log` line with scope and user id. New
  `check_data_growth` command emails `OPERATOR_ALERT_EMAILS` about unusual
  daily row creation or 429 counts and projects or accounts above half a
  ceiling (schedule in Ops). The usage overview lists rows and history size
  for the ten projects with the most rows.
- `light_requirement` on crops and public crop entries is always returned as an
  array (`[]`, `["full_sun"]`, …) instead of a string for one value and `""`
  for none (#2393). Legacy scalar writes are still accepted. The OpenAPI
  response schema is array-only; the request schema lists the array first and
  the legacy string as deprecated (`CropLightFieldSchema`).
- Planting-plan write rejections (`POST`/`PUT`/`PATCH /api/planting-plans/`)
  keep their field messages and add `code: "validation_error"` with
  `field_errors` carrying stable codes (`farm/common/validation_codes.py`).
  The web app shows these reasons localized in the table, detail and mobile
  editors instead of the generic error (#2471). The season-boundary message is
  now English with ISO dates instead of German.

- A superuser can opt their own write/delete `ProjectApiToken` into direct
  crop-library edits (`library_direct_edit`, #1650): it reads
  `/api/public-crops/` (list, detail, versions), reaches `public-sync`,
  `public-update` and `publish-public-preview`, and its entry edits, publishes
  and sync pushes apply live. `PATCH` and sync pushes need `base_version`
  (`400 base_version_required`); writes use the per-token
  `library_admin_token_write` scope (`THROTTLE_LIBRARY_ADMIN_TOKEN_WRITE`,
  600/hour) instead of `library_write`. `PublicCropRevision` gains
  `origin_api`/`origin_declared_agent` (migration 0196), shown in the version
  history. Ordinary tokens stay moderated.
- Crop writes no longer drop values sent under their read name (#2377):
  `supplier_data` is a write alias of `supplier_data_input` (errors reported
  under `supplier_data`); when both are sent `supplier_data_input` applies, a
  deprecated rule for web-app tabs opened before this change. Echoed
  `image_file` and legacy `supplier` values are ignored when unchanged and
  rejected with 400 naming `image_file_id`/`supplier_id` when changed. The
  web app no longer echoes `supplier_data` or `image_file` in crop saves.

- Graphic: Escape on the measurements of a held bed or parcel while its move
  is still saving (for example right after Undo) now ends that selection once
  the move settles; before, `openHeldArea` reopened the measurements (#2468).

- Table cell tooltips follow one policy (#2373): no tooltip that repeats a
  fully visible value; the planting-plan area path previews only while a part
  is clipped (`isTextClipped`); record-specific hints are marked with the shared
  dotted hint underline (`cellHintUnderlineSx`, `CellHint`); passive cell
  tooltips, including overflow previews inside grid cells, open after
  `EXPLANATORY_HOVER_DELAY` (600 ms). Date comparison tooltips no longer repeat
  which field a mode edits (`actualDates.editTargets` keys removed), and the
  Crop Calendar −/+ level buttons show no tooltip (`showTooltips={false}`).

- Keep values a species-linked variety only inherits from the project's
  general crop out of its library entry: `publish-public` leaves them to the
  general entry (required values an existing general entry lacks excepted),
  they no longer count as differences to contribute, and only an explicit
  `push_fields` entry shares one. The `public-sync` preview adds
  `local_inherited` per field (#2417).
- Restrict direct crop-library editing (`PUT`/`PATCH /api/public-crops/{id}/`,
  `POST .../change-proposals/`) to library moderators; everyone else gets
  `403 library_editor_moderator_required` and contributes through
  `publish-public` / `public-sync`. A non-moderator's version restore is always
  queued. The project crop page is labeled "My crops", and the crop's library
  actions read "Take from library" / "Contribute to library" (#2417).

- Replace the new-account write cap and the per-token write ceilings with one
  write budget per user, shared by the browser and all of the user's API tokens
  (`THROTTLE_USER_WRITE_BURST`, default 120/minute; `THROTTLE_USER_WRITE`,
  default 2000/hour), plus a `library_write` scope for public crop library
  contributions at every trust level (`THROTTLE_LIBRARY_WRITE`, default 60/hour).
  `X-Client-Declared-Type: agent` no longer changes a limit. Throttled responses
  carry the IETF `RateLimit` / `RateLimit-Policy` headers. Removed settings:
  `THROTTLE_WRITE_NEW_ACCOUNT`, `THROTTLE_API_TOKEN_WRITE`,
  `THROTTLE_API_TOKEN_WRITE_DECLARED_AGENT`, `TRUST_ESTABLISHED_MIN_AGE_DAYS` and
  `TRUST_ESTABLISHED_MIN_ACTIVITY`; a deployment that still sets them gets the
  new defaults (#2376). `AccountTrustProfile.write_limit_lifted_at` is unused
  and kept for code rollback; a later migration drops it.

- Group a spreadsheet/JSON crop import across HTTP batches into one history entry;
  offer selective import undo with dependency/edit checks and restore whole-project
  historical states with automatic restorable backups.

- Filter project and library crops by structured pest/disease selections, and inspect sourced, qualified host relationships without inferring infestation or resistance.

- Share explicit catalogue pest/disease selections with library crops, including private-name mapping/proposals, local pins, field sync and revision history; unresolved names and existing explanatory notes remain intact.

- Add private structured pest/disease selections with explicit catalogue references, live variety inheritance, history and compatible JSON/CSV/XLSX/ODS exchange while preserving explanatory prose.

- Give each selected growing-area location a full graphical workspace with shared topbar controls and retained per-location cameras.

- Shorten Portuguese, Italian and Spanish planting-plan date headers and allow two-line table headings while preserving explicit form and export labels.

- Select which library varieties to import with a culture, and add missing varieties later with explicit comparisons and atomic rollback.

### Features

- Add the plant-health catalogue foundation (#1011): stable identities, seven-language
  names, sourced and qualified host relationships, auditable moderation, and a
  platform-token maintenance API. Private crop tags and sharing follow separately.
- Platform admins can update plant-family language labels through the
  translation-only API using a write-scoped crop-library token. Existing
  languages, family identities, crop links and rotation defaults are preserved.

- Add Dutch UI, public/legal pages, emails and crop-library translation support,
  with nl-NL formatting for Dutch and Belgian browser variants. Preserve legal
  consent versions, stored project data and required species names.

- Add European Portuguese UI, public/legal pages, emails and crop-library
  translation support, with explicit pt-PT formatting and plural rules.
  Preserve legal consent versions, stored project content and required species names.

- Add Italian UI, public/legal pages, emails and crop-library translation support;
  preserve legal consent versions and existing crop-name approval requirements.

- Crops: the crop and variety form is calmer and easier to scan. Kultur and
  Sorte share one section order: general information, crop rotation, timing
  (cultivation type, then Anzuchtdauer, Wachstumszeit and Erntezeit in one
  row), plant spacing, yield ("Ertrag", formerly "Ernteinformationen", now
  without the harvest duration), seed demand, time windows, germination, site
  and plant health, companion planting, display colour and notes. Fields no
  longer show tooltips on hover: the "inherited"/"own value" tooltip on a
  Sorte's fields is gone (the green highlight and its legend stay), and only
  the three durations and the thousand kernel weight keep their explanation,
  behind an info button inside the field that opens on click, tap or keyboard.
  The help texts under the display colour, the seed rate and the safety margin
  are gone. From/to pairs (sowing depth, optimal germination temperature,
  germination time) are one field each with "Von" and "Bis" inside and an
  inline error when the minimum exceeds the maximum. The companion planting
  section shows a group heading only for neighbours it has, always offers
  "Guten Nachbarn hinzufügen" and "Schlechten Nachbarn hinzufügen" below, and
  says so when no neighbour is recorded yet.
- Crops: **time windows** (Zeiträume) for Anzucht, Direktsaat and Pflanzung,
  any number per kind, in thirds of a month ("Anfang März bis Mitte Mai") or
  calendar weeks ("KW 10 bis 14"), also across the turn of the year. They are
  edited in a new "Zeiträume" section of the crop form, shown with a year bar
  on the crop page (plus a calculated, hatched "Ernte (berechnet)" lane from
  the windows and the growth and harvest durations), and a Sorte without its
  own windows of a kind uses its Kultur's. There are no harvest windows: the
  harvest follows from planting and growth duration. The crop filter "Aussaat
  möglich im Monat" is back and matches the Anzucht and Direktsaat windows.
  Planting plans point out (never block) sowing and planting dates outside
  the windows, one hint per wrong date, with a new filter "Zeiträume" →
  "Außerhalb der Zeiträume". The spreadsheet import and export have one
  column per kind and recognise seed-catalogue column names such as
  "Vorkultur" or "Aussaat Freiland"; the import reads the terms of all four
  app languages and reports cells it cannot read without dropping the row,
  including a harvest window put into the "Erntezeitraum" column. Windows
  stay in the project and are not shared through the crop library.
- Crops: the user's own labels on crops are called **tags** (Tags) instead of
  groups, matching what they are: any number of free labels to filter by.
  The crop import reads them from the key `tags` (or `tag`) and the
  spreadsheet column "Tags" ("Étiquettes" / "Etiquetas" in French and
  Spanish exports). A tag typed in another case than an existing one
  ("kräuter" vs "Kräuter") reuses the existing tag.
- OpenFarmPlanner is now available in French and Spanish as well as German
  and English: the whole app interface, emails to users, the public pages
  (landing, about, imprint, privacy policy, terms) with their own indexable
  URLs under `/fr` and `/es`, and the crop library, which accepts and shows
  French and Spanish names and descriptions (falling back to English until
  they exist). Browsers in French or Spanish (including `fr-CA`, `es-419`,
  `es-MX`) start in their language; the switcher offers "Français" and
  "Español". The language-version clause of the terms and the privacy
  policy now names all four languages (the English version still prevails).
  Dates and numbers that were always formatted the German way now follow the
  active language.
- Editing in the tables (Anbauflächen, Anbaupläne) now works like a
  spreadsheet on desktop: a single click only selects a cell, editing starts
  with a double click, Enter, F2 or by just typing (date and select cells:
  double click, Enter or F2). Editable cells show a text cursor. A single
  click on an editable cell shows a short hint right at that cell, once per
  page visit and at most three times in total, and never again once the user
  edited a cell or closed it, on every device. Touch devices and narrow
  screens keep tap-to-edit.

### Fixes

- Crops: library synchronization returns an actionable name conflict instead of
  HTTP 500, preserves both cultures and their references, and keeps comparison
  decisions open for correction or cancellation (#1145).

- Anbauflächen: clicking a cell in another row while a row was being edited
  no longer makes the focus jump back to the saved row; the clicked cell
  stays selected. In edit mode the name keeps its hierarchy indentation.

- Emails to users (activation, password reset, email change, project
  invitation) are now sent in the recipient's language instead of always in
  German: the account's explicit UI language, otherwise the UI language of the
  triggering request (the inviter's for invitations), otherwise English. Each
  language has its own subject and body templates; registration stores the
  guest's UI language on the new account.

### Refactor

- Crop species: the database (`CropSpecies`, `CropSpeciesTranslation`) is now the
  only source of crop-species names, synonyms, regional names and languages.
  `backend/crops/seed_data.py` was retired; its content survives unchanged as the
  frozen bootstrap snapshot `backend/crops/migrations/data/species_bootstrap_v1.json`,
  read only by the historical migrations of a fresh database. New names are
  maintained through the crop-species API only.
