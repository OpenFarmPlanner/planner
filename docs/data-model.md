# Data Model Overview

This is a conceptual map of OpenFarmPlanner's core Django models
(`backend/farm/models/`, `backend/accounts/models.py`) and how they relate.
It is **not** a full field reference — see the model source for exact fields,
`help_text`, and validation. The goal here is to help you reason about which
objects exist, how they're connected, and which relationships matter for
typical features (a new column on the planting-plan grid, a new report, a
permission check, ...).

For the frontend/backend split and general architecture, start at
[architecture-overview.md](./architecture-overview.md).

## 1. Projects, users, and access

Every piece of farm data belongs to exactly one `Project` — projects are the
tenant boundary. A `User` (Django's built-in auth `User`, no custom user
model) gets access to a project only via a `ProjectMembership` row.

```mermaid
erDiagram
    User ||--o{ ProjectMembership : "has memberships"
    Project ||--o{ ProjectMembership : "has members"
    User ||--o{ ProjectInvitation : "invited_by / accepted_by / revoked_by"
    Project ||--o{ ProjectInvitation : "has invitations"
    User ||--o| UserProjectSettings : "1:1"
    Project ||--o{ UserProjectSettings : "default_project / last_project"
    User ||--o| PendingActivation : "1:1 (email activation)"
    User ||--o| AccountDeletionRequest : "1:1 (deletion grace period)"
    User ||--o{ ProjectApiToken : "owns (external tool tokens)"
    Project ||--o{ ProjectApiToken : "bound to exactly one"
    User ||--o{ CropImportDraft : "created_by"
    Project ||--o{ CropImportDraft : "scoped to"
```

- **`ProjectMembership.role`** is either `admin` or `member` — this is the
  *entire* permission model. There is no per-object or field-level
  permission system, no "read-only" role. Ordinary CRUD on farm data
  (locations, fields, beds, crops, planting plans, tasks, ...) only
  requires *any* membership; a short list of destructive/irreversible or
  membership-changing actions (delete/restore project, change a member's
  role, remove a member, send invitations, restore-from-history) requires
  the `admin` role — enforced in view code (`require_project_admin()` in
  `backend/farm/project_context.py`), not a DB constraint.
- `Project.unit_system` (`metric` by default, `us_customary`) says in which units
  clients show and accept measurements, set in Project settings > General. The
  create dialog sends `us_customary` when English (US) is active; every other
  way to create a project is metric unless the request states it. Stored values, calculations and API
  answers are SI in both cases. Areas, plan rows, canopy and harvest quantities
  are stored finer than they read (`MeasurementDecimalField`), so US amounts are
  exact: [units of measurement](units.md).
- `UserProjectSettings.ui_language` is an account preference (`auto`, de/en/fr/es/it/pt/nl),
  independent of project membership and project content. The Italian (0017),
  Portuguese (0018) and Dutch (0019) migrations extend choices only; forward and reverse SQL are
  no-ops. They do not rewrite preferences or crop data.
- Migration 0026 drops `UserProjectSettings.dismissed_policy_notice` (added in 0025 for the privacy notice dialog of #2528, removed unreleased in #2669).
- Account hints also belong to `UserProjectSettings`. Migration 0020 adds
  `retired_hints` for the bounded lesson IDs, `hint_generation` for the reset
  revision, and `table_edit_hint_display_ids` for up to three display receipts
  in that generation. It preserves the existing table-edit flag and count and
  the `task_drag_hint_done` flag. Reset clears the retirement flags, counter,
  lesson IDs and display receipts as it advances `hint_generation` in one
  transaction. Earlier writes leave the new state intact. A stale explicit
  reset returns a conflict so the client can refresh
  and apply the reset to the latest revision.
- Final account deletion removes the user's `ProjectMembership` rows and
  then the `User` row itself. Any
  project that is left with zero memberships is hard-deleted together with
  its project-scoped data. If members remain but the deleted account was the
  last admin, one remaining member is promoted to admin so the project stays
  manageable. What happens to every other reference to the account is listed
  in [account-deletion.md](./account-deletion.md). Shared `PublicCrop` entries are not owned by a project and
  use nullable provenance links (`on_delete=SET_NULL`), so they remain part
  of the public knowledge base even when the source project is deleted.
- **`ProjectApiToken`** is the credential external tools use for API access
  outside the browser session (for example coding agents, scripts, or CI jobs).
  It is bound to one user *and* one project at creation time and stores only a
  SHA-256 digest of the token plus a short display prefix; the plaintext is
  returned once and never again. Its `scope` (`read` / `write` / `delete`) is a
  second, narrower permission axis on top of `ProjectMembership.role` — it can
  only ever *reduce* what the owning member may do, never widen it, and it
  grants no administrative access at all. The `delete` scope is limited to
  crop soft-delete/restore. `library_direct_edit` lets a superuser's own
  token write the public crop library live, as their session could, while
  they remain an active superuser (#1650). A crop-library moderator may set it
  too (#2761): their token then reaches only the library entry editor (live
  field edits without protected, reviewed or curated groups, the crop species
  correction and entry history, and the drafts and preview of crop species
  changes but not their commit, revert or cancel, #2762), with their browser
  rights, while they remain
  an active moderator and only if the token expires by the end of the seventh
  day after its creation; every new token with the flag needs that expiry. `library_moderation_read`
  (migration `0199_projectapitoken_library_moderation_read`) lets a
  public-library moderator opt a token (of any scope, including `read`) into
  strictly read-only access to the crop-library moderation queue over REST
  and MCP while they remain an active moderator (#2503).
  `library_moderation_suggest` (migration `0218_moderation_suggestions`,
  default off, #2751) additionally lets such a token add suggested decisions
  to pending contributions; it is honoured only together with
  `library_moderation_read`. **`CropImportDraft`**
  stores a validated import awaiting confirmation, which is what makes the
  preview/apply split tamper-evident. See [agent-api.md](./agent-api.md).
- **`McpOAuthClient`**, **`McpOAuthGrant`**, **`McpOAuthAuthorizationCode`**,
  **`McpOAuthAccessToken`** and **`McpOAuthRefreshToken`** (`farm/models/mcp.py`,
  migration `0198_mcp_oauth_models`) back OAuth 2.1 + PKCE S256 connections to
  the remote MCP endpoint (`/api/mcp`). Every code and token is stored solely
  as a keyed HMAC-SHA256 digest (`salted_hmac`), bound to one user and the
  canonical MCP resource URI. Replaying a single-use authorization code or
  rotated refresh token revokes the entire grant. A client's `client_id` is
  either a generated ID (dynamic registration) or, since migration
  `0208_mcp_oauth_client_metadata_document` (#2748), the https URL of its
  client ID metadata document (up to 512 characters). Since #2752 a grant
  reaches several projects: **`McpOAuthGrantProject`** (grant, project, scope
  `read`/`write`/`delete`, never `library_direct_edit`; unique per grant and
  project) holds one row per connected project, and
  `McpOAuthGrant.auto_add_new_projects` adds projects the user creates later
  with `read`. Grants and access tokens no longer store a project or scope; a
  tool call binds the token to the project it names. Migrations
  `0213_mcp_oauth_grant_projects` (new table and flag),
  `0214_backfill_mcp_oauth_grant_projects` (each existing grant keeps its
  project and scope, automatic option off) and
  `0215_remove_mcp_oauth_single_project` (drops the old columns). See
  [mcp.md](./mcp.md#several-projects-per-connection-2752).
  `McpOAuthGrant.library_moderation_read` (migration
  `0216_mcp_oauth_grant_library_moderation_read`, default off, #2750) lets a
  public-library moderator allow a connection to read the crop-library
  moderation queue without personal data, honoured only while the user is a
  moderator. `McpOAuthGrant.library_moderation_suggest` (migration
  `0218_moderation_suggestions`, default off, #2751) adds suggested decisions
  and is honoured only together with `library_moderation_read`.
- Every API request that touches project-scoped data must send an
  `X-Project-Id` header (token-authenticated requests are the exception —
  their project comes from the token row); `ProjectScopedMixin` (`backend/farm/common/mixins.py`)
  resolves and validates it once per request (`initial()`), then
  auto-filters `get_queryset()` by `project=request.active_project` for any
  model that has a `project` field, and auto-injects `project` on create.
  This is the actual multi-tenancy enforcement point — see
  [architecture-overview.md](./architecture-overview.md#project-user-and-permission-model)
  for the full request-time flow.
- **`Project.deleted_at`** is the project trash marker. Soft-deleted projects
  are hidden from normal project selection, can be restored by an admin while
  `deleted_at` is set, and are permanently deleted by the scheduled
  `cleanup_deleted_projects` command once they have been in the trash for
  more than 30 days. Manual permanent deletion uses the same database cascade
  as the cleanup command.
- **`Project.default_bed_length_m`** and **`Project.default_bed_width_m`**
  are independently optional positive values in metres. Project admins can
  update them in project settings. The membership summary exposes them to
  members so new-bed forms can prefill them without another request.
- **`Project.demo_seeded_at`** marks when the demo template finished filling
  a project (empty for every other project). Seeding records crop revisions
  of its own, so the engagement dashboard only counts revisions after this
  point as user changes. Projects created before the field were backfilled
  from their seed revisions.
- **`Project.confirm_crop_library_changes`** (#2762, off by default) makes a
  committed crop species swap wait for the project's crop species review
  instead of being applied to the project's linked crops automatically.
  Project admins change it in project settings ("Anbauplanung", group "Kulturbibliothek").
- **Unclear / needs check**: the invariant "a project always has at least
  one admin" is enforced only in `ProjectMembersView` view logic, not at the
  database level.

## 2. Farm structure: locations → fields → beds

```mermaid
erDiagram
    Project ||--o{ Location : has
    Location ||--o{ Field : "has (Parzelle)"
    Field ||--o{ Bed : "has (Beet)"
    Bed ||--o| BedLayout : "1:1 map position"
    Field ||--o| FieldLayout : "1:1 map position"
    Location ||--o{ GrowingAreaGeometryVersion : "dated geometry"
    Field ||--o{ GrowingAreaGeometryVersion : "dated geometry"
    Bed ||--o{ GrowingAreaGeometryVersion : "dated geometry"
```

- `Location` → `Field` → `Bed` is a strict three-level physical hierarchy
  ("Standort" → "Parzelle" → "Beet" in the UI). Fields/beds store area (`area_sqm`) and optional length/width
  (`length_m`, `width_m`), without polygon geometry — see
  [`archive/FIELD_BED_AREA_IMPLEMENTATION.md`](./archive/FIELD_BED_AREA_IMPLEMENTATION.md)
  for the historical rationale and the intended future geometry extension
- `GrowingAreaGeometryVersion` is the dated physical timeline of a location,
  parcel or bed (#1634). Each identity has at most one applicable row per
  `effective_from` date, with the interval's parent, measurements, basis,
  state and origin. Superseded setup rows preserve their original date and
  measurements outside the applicable timeline. Checked Undo reactivates them.
  The present measurement fields on `Location`/`Field`/`Bed` stay a
  compatibility mirror. A `planning_removal` version ends active availability.
  The original dated measurements and links from recorded cultivation remain
  available for historical attribution. Dated reads go through `resolve_geometry` and
  `/api/growing-area-geometry/`. Contract, migration and enabled operations:
  [growing-area-geometry-history.md](./growing-area-geometry-history.md#implementation-status)
  path.
- Locations, fields and beds carry optional site conditions (#1075): light,
  soil moisture, irrigation availability and soil type are inherited
  location → field → bed (nearest explicit value, `null` = not specified
  here); soil description, wind exposure and water supply are per-entity
  texts, and a field also records its cultivation environment. See
  [growing-area-site-conditions.md](./growing-area-site-conditions.md).
- Every project gets one location when it is created (or, for a legacy
  project without one, on the first request to the locations API). It is named
  after the project (`farm/services/default_location.py`, #1190). The name is
  user content: never translated, and renaming the project does not rename the
  location. Before #1190 the name was generated in the request's language
  ("Hauptstandort", "Main location", ...); migration
  `0146_name_single_default_locations_after_project` renamed a project's only
  location from one of those exact names to the project name and recorded a
  location revision. It cannot tell a generated name from the same name typed
  by hand, so such a manually named single location was renamed as well.
  Imports, project copies and the demo create their own locations and get no
  extra one.
- The Growing Areas list always shows a row for every location, including the
  only one of a single-location project and one without plots, so its name,
  dimensions and row actions stay reachable; the graphic view names the
  location as well (#1190). Plots are added from the location row's add action
  (or context menu); the topbar only offers "Add location".
- Each location stores recommended path gaps in metres (`bed_path_spacing_m`,
  0.30 by default, and `parcel_path_spacing_m`, 0.75 by default) and a
  `snap_to_path_spacing` preference (on by default). The location API and the
  Graphic → Graphic settings → Path spacing use centimetres. These values affect subsequent
  drags between measured siblings. Applying them leaves dimensions, area and
  saved positions intact.
  Metric parcel gaps require both parcels to be drawn at the location scale.
  Alignment guides also work on parcels enlarged for legibility.
  Hold Shift while dragging for free positioning, or turn off snapping in
  the popover. A gap of zero snaps opposing edges together.
- A location may carry optional outer dimensions (`length_m`, `width_m`, in
  metres, both > 0). Its `area_sqm` is read-only: their product when both are
  set, otherwise none; there is no stored location area and the dimensions are
  not checked against the fields inside (#1190). The list view edits them on
  the location row. The graphical view draws them as a dashed, labelled outer
  boundary (width horizontal, length vertical, like a field) and includes it
  when fitting the view. Its top-left corner is `Location.boundary_x/y`, in the
  same unrotated canvas units as `FieldLayout.x/y`; these are written only by
  the `locations/<id>/layouts/` endpoint (`location_boundary: {x, y}`, null
  clears) and are read-only in the location API. While unset, the boundary
  starts at the top-left corner of the plots' bounding box; the first plot drop
  saves that corner together with the plot position, so from then on the site
  stays fixed while plots move.
  Dragging a plot clamps it inside the boundary (`clampInsideBoundary`) during
  the drag and on drop; a plot larger than the site can only slide while it
  still covers the site on that axis. Overlap between plots stays allowed and
  beds keep their field-relative positions. Nothing is moved automatically: a
  plot that lies outside (e.g. after the dimensions shrank) keeps its position,
  gets a warning-coloured outline and the canvas shows a hint until it is moved
  in. Without both dimensions nothing is drawn or clamped.
- A `ParcelRotationGroup` belongs to a project. Its `ParcelRotationMember`
  rows assign each `Field` to at most one group and store its position and
  ordered bed IDs. Parcels in one group may have different numbers of beds
  ([#3154](https://github.com/OpenFarmPlanner/planner/issues/3154)): beds are
  mapped position by position in the saved bed order; extra beds in the target
  parcel receive no rotated plans, and plans from excess source beds are copied
  without a bed (individual bed placements on excess beds are not copied).
  Existing beds keep the saved order after renaming or
  sorting. Newly added beds join at the end until the grower reorders them.
  Groups are managed in one project-level dialog, opened from **Manage
  rotation groups** in the Growing Areas List toolbar or from a parcel's
  details, which also show its group and position. The List shows membership
  only in the optional, initially hidden **Rotation group** column; parcel
  row menus and names carry no rotation entry or badge
  ([#1576](https://github.com/OpenFarmPlanner/planner/issues/1576)).
- `BedLayout`/`FieldLayout` hold persisted x/y coordinates for the
  schematic layout view (`GraphicalFields.tsx`) — they're optional,
  separate rows from `Bed`/`Field` themselves, not embedded fields.
  `BedLayout.runs_across_parcel` defaults to `false`, which places the bed's
  length along the parcel's length. When `true`, the rendered footprint runs
  across the parcel's width with a clockwise quarter-turn of its own coordinate
  system. The bed's physical `length_m` and `width_m` stay as entered. Bed
  positions are stored relative to the legacy unrotated inner
  canvas. Graphic converts them to the physical parcel footprint on read and
  converts them back on drag save. A field
  without a `FieldLayout` (e.g. just added in the list view) is drawn next to
  the location's positioned fields (`placeFieldRects`); only when none has a
  position do fields use compact schematic rows fitted to the viewport.
  Graphic draws measured sites, parcels and beds at the same metric scale on
  both axes. Area-only records use approximate rectangles. The schematic is
  independent of georeferencing.
  The default display turns the stored layout 90° so length runs horizontally
  and width vertically. Each location has left/right 90° view controls; rotating
  refits the view and does not write layouts or change physical dimensions.
  The angle is local to the mounted view. Area names use screen-space labels
  without taking up space inside the physical footprint.
  Dragging a plot moves its canvas group, including the usable area, title and
  all beds. Snapping and the site boundary constrain the plot as a whole.
  A drop writes the plot position only, plus the site origin on the first drop
  when needed. Escape, a canceled touch, or a failed save restores the group.
  Beds remain visible in the overview. Their single-line labels always stay
  horizontal, use an ellipsis within the bed and hide only when there is
  insufficient horizontal screen space; clicking opens the full details.
  **Show tasks** optionally shades the beds by the highest urgency among
  their open tasks. It combines the active season's task list with its visible
  planting plans, including eligible carry-over plans. A task belongs to a bed
  through its planting plan. Parcel-wide and cancelled tasks are excluded.
  Due dates before today count as overdue, and the upcoming window includes
  today and the next seven days. Undated work has its own category and count.
  The legend provides a keyboard-accessible bed picker and status description.
  The bed detail route lists its tasks in due date order and uses the existing
  task status update to mark them complete.
  Migration `0186_remove_graphic_position_lock` drops only the retired position
  preference table. Layouts, dated geometry and version history retain their
  existing rows. The migration and backend are deployed together after stopping
  processes that still query the old table. Reversing the schema change
  recreates an empty preference table. An older client tab can reload to use
  the current editing controls.
  For local acceptance, `seed_graphical_layout_acceptance --username USER
  --database-name LOCAL_DATABASE` previews an isolated project with three plots
  and long bed names (from `backend/` via `pdm run python manage.py`). After
  verifying the local target, use `DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1`
  for preview and repeat with `--apply` to create it. The command reuses the
  local fixture safeguards from `seed_library_import_acceptance`, preserves an
  existing fixture and manual edits, and never resets accounts or other projects.
  Add `--include-plant-moves` to prepare **Graphic plant moves** with an annual
  bed plan and parcel-direct fruit trees. One apple plan has a 5 kg harvest
  allocation and a pending plant, another an actual transplanting date; both
  split when one tree moves and merge again when it moves back. A cherry plan
  with a manual task and a one-plant loss keeps a returning tree separate, and
  a pear plan's percentage loss stops a split of its trees.
  Inside a field, beds can only be placed in its usable area
  (`getFieldUsableArea` in `graphicalFieldsGeometry.ts`): a border and the
  label strip at the top stay free. The view paints that margin light grey
  and the usable area white, from the same helper the placement clamp uses,
  so drawing and placement rules cannot drift apart.
  Layout checks distinguish a footprint outside its parent, intersecting
  siblings and a gap smaller than the location recommendation. They apply to
  the drag preview and to saved geometry. Existing beds that extend outside
  the usable area after a resize are drawn at their saved position. Growing
  Areas shades metric free areas by default. Site shading covers space outside
  parcels, and parcel shading shows the usable area outside bed footprints.
  The page help explains both colors. Location and parcel Geometry sections
  show gross area, the union of child footprints clipped to the parent, and
  the remaining area and percentage. The remaining parcel area includes paths,
  margins, and other uses. Exact figures require measured outlines and
  unambiguous positioning. Moving a parcel or reassigning a bed updates the
  affected bed layout locations in the same transaction and keeps their relative
  offsets. Reads resolve the bed's current parcel so they can also use layouts
  saved before this change. Deleting a location through the API repoints those
  older layouts when their beds already belong to another location.
- `Field`, `Bed`, and most other project-scoped models below also carry a
  **direct, denormalized `project` FK** in addition to their natural parent
  (e.g. `Bed.project` in addition to `Bed.field`). This is deliberate — it's
  what lets `ProjectScopedMixin` filter *any* scoped model uniformly by
  `project`, without walking the parent chain. Don't treat it as redundant
  data to clean up.

## 3. Crop / crop domain and the seed supply chain

```mermaid
erDiagram
    Project ||--o{ Crop : owns
    Crop ||--o{ Crop : "general_crop (nullable, SET_NULL)"
    Project ||--o{ Supplier : has
    Crop ||--o{ CropSupplierData : "per-supplier seed data"
    Supplier ||--o{ CropSupplierData : supplies
    Crop ||--o{ SeedPackage : "package sizes (supplier-agnostic)"
    Crop ||--o{ CropTimingWindow : "Anzucht/Direktsaat/Pflanzung/Ernte windows"
    Crop ||--o{ CropGrowingMethod : "named growing methods"
    CropGrowingMethod ||--o{ CropTimingWindow : "method windows"
    Supplier ||--o{ Crop : "selected supplier of (nullable)"
    Supplier ||--o{ Crop : "retired legacy reference of (nullable)"
    PublicCrop ||--o{ Crop : "import lineage (optional, nullable)"
    Crop ||--o{ PublicCrop : "publish lineage (optional, nullable)"
```

- **`Crop`** is project-owned: every project has its own private copy of
  every variety it grows, including growing parameters and history. It's
  soft-deletable (`deleted_at`); the default manager (`objects`) hides
  soft-deleted rows, `all_objects` doesn't (used by restore flows).
  Each variety stores its owning same-project general crop directly on
  `general_crop` (`null=True`, `on_delete=SET_NULL`, `related_name='varieties'`,
  migrations `farm.0235_crop_general_crop` and
  `farm.0236_backfill_crop_general_crop`, #3387), so inheritance does not
  depend on `crop_species`.
  Renaming a crop group is atomic; a conflicting active general name in the
  same project returns 409 `crop_name_conflict` without partial saves. See
  [crop-library-architecture.md](./crop-library-architecture.md#sorte--kultur-value-inheritance).
  The stored `display_color` is a base color on general crops and an optional
  project-local override on varieties. An unset variety color resolves through
  its same-project general crop. The project API returns the resolved color as
  `effective_display_color`. The existing `display_color` field still reads
  and writes the stored base or override, including the empty string for an
  inherited variety. Clients can also write a hex color or `null` using
  `display_color_override` on a variety. An explicit `null` restores
  inheritance. A variety without a canonical parent uses the default planning color.
  Past revisions contain the stored value, with no provenance distinguishing
  automatically generated colors from manually chosen ones. Existing values
  are preserved, including values that match the general crop color.
  `planning_type` is the default for new plans ([planning type](#planning-type-2395)).
  Crops planned as perennial plantings have a positive whole-year
  `standing_time_years`. Varieties
  can inherit the value from their general crop. Existing perennial crops
  keep an unknown value until it is explicitly configured.
  Perennials can also record `annual_harvest_window` and
  `first_harvest_delay_years`. The whole window is inherited as one value
  and the delay is inherited separately. See [perennial harvest planning](crop-detail.md#perennial-harvest-planning).
  `creation_origin` is set by the server for a new manual, file-imported,
  or library-imported crop. It stays separate from the library link and
  licensing provenance. Rows without recorded creation evidence retain an
  unknown origin. The API can also recognize retained creation revisions
  that belong to a file-import group.
  `expected_yield` is stored as `Decimal(11, 3)` in kg (up to 8 whole digits and
  3 decimal places, 1 g resolution) per m² or per plant as indicated by
  `harvest_method`.
- **`PublicCrop`** is the shared, cross-project "crop library" — it has
  no owning `Project`, only optional *provenance* links back to the project
  and crop it was published from. Published rows are intended to be
  durable open-data knowledge-base entries under the public-library
  contribution terms, not ordinary user-owned records with self-service
  deletion. Its own satellite records (translations, revisions, discussions,
  status events) are in [§5](#5-public-crop-library); see
  [crop-library-architecture.md](./crop-library-architecture.md) for the
  full story of how this split is formalized into the `crops` Django app.
  Published perennial entries carry the productive lifespan along with
  the life-cycle category and any configured harvest window and delay. Its
  optional `recommended_planning_type` is described under
  [planning type](#planning-type-2395). Like `Crop`, `PublicCrop.expected_yield`
  uses `Decimal(11, 3)` in kg (up to 3 decimal places).
- **`Supplier`** stores a project supplier's name (up to 200 characters)
  and an optional homepage (up to 2,048 characters after trimming and adding
  the HTTPS scheme when omitted). Its project-unique comparison name allows up
  to 600 characters for Unicode case-folding expansion. Project-unique slugs
  stay within 200 characters including any collision suffix.
- **`CropSupplierData`** is the join between one `Crop` and one
  `Supplier`: supplier-specific product data (price, packaging sizes,
  germination rate, thousand-kernel-weight, `seed_status` and
  `seed_exemption_status`). Both status fields are optional on API writes,
  default to `unknown` for new and pre-existing rows, and remain unchanged
  when an update omits them. They belong to the supplier row, never to the
  crop/variety or shared library (the variety's own open-pollinated/F1 trait is
  `seed_type`, see [Seed type](crop-library-architecture.md#seed-type-saatguttyp)).
  See [supplier seed status](supplier-seed-status.md)
  for the exemption limitations and import/export contract. `SeedPackage` is a simpler,
  supplier-agnostic "this crop comes in these package sizes" record.
  The offer's `packaging_sizes` entries can carry a decimal string `price`
  for the whole package, with one explicit `package_currency` per offer.
  `Project.default_currency` supplies the editor's default for new offers.
  The original offer-level `price` column retains legacy amounts of unknown basis;
  it is no longer shown, exported or imported, and stays only until a production check allows its removal (#2677).
  `Crop.selected_seed_demand_supplier` is the crop's single authoritative
  supplier choice (#1999). Users set it in Seed demand; it drives the
  calculation, the offer order on crop details and the exported supplier
  name. See [seed-demand-calculation.md](./seed-demand-calculation.md) for
  how these pieces combine into an actual quantity.
  `Crop.supplier` is the retired legacy "preferred supplier". It is kept as
  a transitional compatibility field because the `unique_crop_normalized`
  constraint, import matching of legacy duplicates, the crop-level product
  URL domain check, old files and API clients, history snapshots and
  supplier delete/undo still reference it. The app never edits it and no
  feature reads it as a preference; the supplier filter and the delete
  usage count still list it as an association. Migration `farm.0189` copied
  it into an empty selection only where the crop had an offer from that same
  supplier in its own project; every other value stays untouched and
  recoverable. It can be dropped once portable files carry the explicit
  selection and the identity constraint no longer includes it.
- **`CropTimingWindow`** holds a crop's propagation, sowing, transplanting
  and general harvest windows, each in thirds of a month or ISO weeks.
  Non-perennial crops use the harvest kind as a reference. Exact dates are
  stored or calculated per planting plan.
  Project data only (not in the crop library); a Sorte inherits them per kind
  from its Kultur. See [timing-windows.md](./timing-windows.md).
- **`CropGrowingMethod`** is a named growing method of a crop (#2912) with a
  cultivation type, optional durations and spacing (SI) and its own windows
  (`CropTimingWindow.method`; crop windows have none). A linked Sorte offers its
  Kultur's methods; `PlantingPlan.growing_method` (nullable, `SET_NULL`) picks
  one. Project data only. See [growing-methods.md](./growing-methods.md).

#### Growth durations per cultivation type (#3500)

`Crop.growth_duration_pre_cultivation_days` (days from planting to the first
harvest, also for bought-in plants) and `Crop.growth_duration_direct_sowing_days`
(days from sowing in the bed) are the stored values. `growth_duration_days` is a
Python property, not a column: the alias for the value of the crop's **default
type**, which is the only type the crop offers, otherwise `cultivation_type`. A
Sorte without own types uses its Kultur's. `PublicCrop` has the same two columns
and the same alias. Rules: `farm/growth_durations.py`;
which value a plan uses:
[growing-methods.md](growing-methods.md#growth-duration-per-cultivation-type-3500).

Two columns named after their type are the truth because a value then keeps its
meaning when the default type changes, including under a Sorte that inherits its
types from a Kultur. With a "default" and an "other" column, every such change
would have to swap the values of all affected crops. A third stored column for
the alias could go stale, and as a property the alias fails loudly in a queryset
filter or update instead of addressing the wrong type. Only `CropGrowingMethod`
keeps a real `growth_duration_days`, because a method has one type.

The alias stays readable and writable for the API, MCP clients, import files and
history snapshots from before migration `0238` (crops) or `0241` (entries):

- **Written** alone, it sets the default type's value, after the types of the
  same request; the other value stays. Together with a contradicting value for
  that type it is refused on `growth_duration_days`.
- **Echoed unchanged** by a client that loaded the crop earlier, it is no edit
  when the request also names a value per type, when the previous default type is
  still offered, or when the new default type already has a value. Only a client
  that replaces the one type by the other keeps its number for the new type too.
- **Default type changed**: each value stays with its type, so the alias reads
  the other value, or nothing when there is none.
- **Two types, then one, then two**: the value of the deselected type stays
  stored and comes back with it.
- **Old snapshots and project versions**: the single value goes to the default
  type of the snapshot (`upgrade_growth_duration_snapshot`), the other stays empty.

Migration `0238` renames the old column and adds the second, `0239` moves the
value of crops whose default type is direct sowing; they are separate because
PostgreSQL does not mix data and schema changes on one table. No stored plan date
is recalculated. Reversing keeps the default type's value, or the only one there
is; where a crop has both, the other value is lost. `0241` and `0242` do the same
for library entries, see
[growth durations of an entry](crop-library-architecture.md#growth-durations-of-an-entry-3500).

## 4. Planning and operations

```mermaid
erDiagram
    Crop ||--o{ PlantingPlan : "planted as"
    Crop ||--o{ HarvestRecord : "picked as"
    HarvestRecord ||--o{ HarvestAllocation : "quantity split"
    PlantingPlan ||--o{ HarvestAllocation : "assigned share"
    PlantingPlan ||--o{ CropLoss : "dated incident"
    Bed |o--o{ PlantingPlan : "area or individual placement"
    Field |o--o{ PlantingPlan : "direct individual placement"
    Season ||--o{ PlantingPlan : "scoped to (nullable)"
    PlantingPlan |o--o{ PlantingPlan : "copied from plan"
    Project ||--o| SeasonPattern : "1:1 start day/month"
    Project ||--o{ Season : has
    PlantingPlan ||--o{ Task : "optional related task"
    Season ||--o{ Task : "scoped to (legacy nullable)"
    Crop ||--o{ Task : "optional crop"
    Field ||--o{ Task : "optional direct field"
    User ||--o{ Task : "optional assignee"
    PlantingPlan ||--o{ NoteAttachment : "photo notes"
```

- **`PlantingPlan`** is the operational record for one crop or variety.
  The API exposes four placement modes. `area` describes an ordinary bed
  allocation. `individual_bed` stores the parent in `bed` and sets the
  `individual_bed` flag. `individual_parcel` stores the parent in `parcel`.
  `individual_site` stores a direct location in `site`. All individual modes
  require a crop, a planting date and exactly one parent. Stem coordinates
  require measured dimensions. A bed can hold both kinds of plan.
  Each `individual_positions` entry has a stable UUID and two coordinates in
  metres from the assigned area's unrotated origin, to centimetre precision, or
  finer for [feet and inches](units.md#graphic).
  A nullable `individual_count` stores the exact recorded total when supplied.
  Otherwise the total follows the stored stems. The pending count is the total
  minus the positioned count. Demand and per-plant yield use the exact total.
  Individual plans leave exclusive area unset. A confirmed
  bed placement makes exact free area unknown while measured allocations still
  count. Estimated canopy diameter is an optional value in metres. A project
  crop's **Plant spacing** section holds the optional estimate for any life
  cycle. A new individual plan takes the variety's own estimate or falls back
  to its general crop's estimate. Growers can override or clear the plan's
  value, and later crop edits leave existing plans unchanged.
  Graphic assigns a moved stem to the deepest measured area containing its centre.
  A move corrects the recorded position; it is not a transplanting event (#2126).
  Within one area it changes positions only. Moving an entire plan to one area
  preserves its ID and records. A subset creates a plan at each destination with
  the source's planned values, notes and recorded actual dates; the new plans get
  their automatic tasks from the task generator. Pending plants and their count
  stay at the source. Each existing harvest allocation of the source is divided
  among the resulting plans in proportion to their plant counts, pending plants
  included (largest remainder at 0.001, exact sum, optional harvested area
  divided the same way); its harvest record, other allocations and the
  unallocated rest stay unchanged, and the batch context records
  `harvest_allocation: "plant_count"`. Exactly one matching individual plan at
  the destination takes the moved plants: same season, crop, dates, cultivation
  and plan settings, no losses, attachments or user work in tasks, and matching
  harvested-area entries. Only untouched generated tasks count as regenerable:
  pending, unassigned, no date override and the content generation wrote
  (`generated_task_untouched` in `farm/services/tasks.py`: the event's title,
  or the template's title and description, and no growing area); every other
  task, including an edited generated one, is user work. Its ID stays,
  allocations of the same harvest record add up and a fully consumed source
  without user work is retired after its allocations moved, dropping its
  regenerable tasks. Only requests with `consolidate: true` may retire a source:
  tabs opened before #2126 omit it and only add or update returned plans, so for
  them a whole plan keeps its ID instead (deprecated shim; drop the flag and
  treat it as always true one release after #2126 is deployed). Otherwise the
  plants form their own plan. Notes, tasks with user work, attachments and
  losses stay with the plan that keeps the source ID; a total, percentage or larger plant-count loss and a share below
  0.001 stop a split and name the record (`individual_split_protected`).
  Undo and redo restore the exact plans, allocations and tasks and refuse when
  any of them changed since.
  Geometry edits use the plan's `updated_at` to reject a stale replacement.
  An area plan may instead record explicit rows (#961): `row_count`, the
  common `row_length_m` and optional plan-local `row_spacing_m` and
  `in_row_spacing_m` (null takes the crop's effective value). The
  representation decides the quantity: individual plans count exactly, row
  plans count `rows × floor(row length / in-row spacing)` and every other plan
  estimates from its area (`plant_count_method` in the API). Rows and
  individual plants never combine (`explicit_rows_are_not_individual_plants`).
  Rows are set only in the plan details, never in inline table entry: count,
  common length in metres, spacings in centimetres and the editable occupied
  area, with a live result.
  The draft uses plan overrides or the crop's effective spacings
  (`crop_row_spacing_m`, `crop_in_row_spacing_m`). Without an override, the
  spacing continues to follow the crop. The detail API provides measured
  `bed_dimensions` as of planting, or the plan's season when undated. The row
  suggestion starts along the longer measured side (named length on a tie).
  A partial allocation is treated as a full-width section of the bed length,
  i.e. its bed metres (allocated area ÷ bed width, #2863). Along the length the
  suggested row length is min(bed length, bed metres) and the count is the
  number of rows that fit across the bed width at the row spacing; across the
  width the rows are as long as the bed width and fill the bed metres. A full
  allocation suggests the whole bed. For 16 m² in a 10 m × 1.88 m bed and
  spacings of 4 cm and 25 cm, this gives seven 8.51 m rows and 1,484 plants.
  Without a measured width or area the length falls back to the measured
  side and no count is suggested. Saved rows are never changed by this rule.
  Their direction is not stored: the editor opens saved rows in the direction the
  area notice and the server infer from rows and bed (#3546).
  In the row editor (#3177), changing the row count, row length or row spacing
  updates the occupied area to `rows × row length × row spacing`, rounded to
  0.01 m², or exact for [sides in inches](units.md#calculated-areas-and-comparisons) (spacings entered only in the plan count the same as crop or method
  spacings; in-row spacing does not affect the area). When the strip left
  beside the rows is narrower than one row spacing, the rows count as filling
  that side of the bed, and the result never exceeds the measured bed area.
  Without a known row spacing the area stays unchanged. A manually entered area
  wins until row count, row length or row spacing changes again, and is stored
  with `row_area_is_explicit = True` (#3355; nullable boolean column, default
  `False`) so the plan details do not question it with a mismatch notice after
  saving or reloading. Typing an occupied area for an explicit row plan in the
  planting-plan table, mobile form or API without changing row count, row
  length or row spacing sets the same mark. Changing only in-row spacing,
  `row_plant_count` (without changing row length) or unrelated fields preserves
  both the area and the mark; changing row count, row length or row spacing
  clears the mark unless a new custom area is entered in the same save;
  removing rows or placing the plan in Graphic clears it as well. Opening the
  editor, cancelling, saving only a new in-row spacing, or accepting an
  unchanged suggestion leaves the area alone. Rows and area are saved together
  in one request; an enlargement runs the bed capacity check
  (`check_bed_area=true`). In the editor a calculated area carries the `auto`
  marker (not a typed one, and not a saved one marked explicit); emptying the
  field restores the calculation, or the plan's area when nothing can be
  calculated (#3545). Saving a restored calculation sends
  `row_area_is_explicit: false` when the stored mark or unchanged rows would
  otherwise make the server keep it as typed. For saved plans without the mark whose stored area
  differs from the rows rule (legacy plans from before #3177/#3355), the plan
  details keep the neutral suggestion with a one-click button to save the
  calculated area and clear the mark (leaving rows, spacings and plant count
  unchanged). Existing plans are never recalculated automatically; shortening
  a bed offers to shorten its plans in the same step
  ([rule](growing-area-geometry-history.md#implementation-status), #3357).
  The table shows a row plan's count exactly and read-only (`≈` marks only the
  area estimate) and still lets the grower edit the area directly; duplicated
  plans and copied seasons keep `row_area_is_explicit` together with the rows
  and area. Removing the rows (`row_count: null`) first previews
  the area estimate (`area_estimate_plants_count`).
  The editor warns, without blocking Save (#3547), when the rows do not fit
  side by side (`fitRowCount` with no edge margin on the bed side across them;
  one row always fits) or a row is shorter than the in-row spacing. Counts may
  be typed with the locale's thousands separator.
  An explicit row plan may additionally store a fixed total plant count in the
  optional `row_plant_count` column (#3407; null calculates from
  `rows × floor(row length / in-row spacing)` as before, so saved plans never
  change on their own). In the row editor, the editable **Plants** field follows
  the #2662 rule ("the value entered last stays fixed") and marks the currently
  calculated field with `auto`: entering a plant count adapts row length first
  (`ceil(plant_count / row_count) × in_row_spacing_m`) and updates occupied area;
  entering a row length afterwards adapts in-row spacing rounded down to 1 mm
  (0.01 in in US projects) so all plants fit; entering an in-row spacing or row
  count adapts row length again; clearing the plant count returns to automatic
  counting (`row_plant_count: null`). Clearing also undoes the adaptation
  (#3467): row length and in-row spacing go back to the last value entered in
  the open editor, else to the value from opening it (a deleted row length is no
  entry), so an inherited spacing
  stays inherited; switching the row direction and restoring the defaults set
  new starting values. The occupied area goes back with them, including a
  deliberate one (#3355), unless rows, row length or row spacing were changed in
  between; then it follows the rows rule. Adapted fields show their previous
  value while they differ. Choosing **Specify rows** on an area plan whose plant count
  was entered in the table (`quantity`) keeps that count and suggests the
  smallest row count fitting on the bed length (outer rows may lie closer to the
  bed edge than half a row spacing as long as all rows lie within the bed width)
  with the row length adapted. Saving rejects a fixed count whose rows would
  exceed the measured bed length (`row_plant_count_exceeds_bed`) or the row
  length (`row_plant_count_exceeds_rows`) without reducing spacing automatically;
  beds without dimensions impose no limit. All consumers (table, seed demand,
  young-plant demand, yield forecast, plan/season copy, tabular project export)
  use the exact `row_plant_count`; placing such a plan in Graphic preserves the
  count via `layout.plant_limit` (and removing a capped placement carries
  `plant_limit` back into `row_plant_count`). The frontend preview and
  calculation rules (`planting-plans/explicitRows.ts`), including the occupied
  area, are pinned to the service (`farm/services/plant_count.py`) by `tests/fixtures/explicit_rows.json`.
  An area plan in a measured bed, parcel or location may carry a graphical
  `layout` (#1582, #2159). Direct plans use the `parcel` or `site` relation and
  the internal `direct_area` flag. Their API placement mode is `area`.
  The layout has `kind` `area` (a placed sub-area) or `rows` (generated rows),
  with `x_m`, `y_m`, `width_m` and `length_m` in the parent's metric frame,
  and for rows their `direction` (`along_length` or `across_width`) and
  `margin_m`. Graphic suggests the longer measured side of a new footprint
  until the grower chooses a direction. The API fallback for an omitted
  direction remains `along_length`. The footprint sets `area_usage_sqm`
  ([to 0.01 m² or exactly](units.md#graphic)); a
  placed area keeps the area estimate. Generated rows put the outer plant
  centres at least the margin from the edge, without a margin half a spacing
  (#961's rule), and store `row_count` and `row_length_m` = plants per row ×
  in-row spacing, so the plant count still comes from `plants_in_rows()`
  (`farm/services/plant_layouts.py`, frontend twin
  `planting-plans/plantLayouts.ts`, pinned by `tests/fixtures/plant_layouts.json`).
  `row_length_m` is therefore as precise as the spacing (six decimals). While placed, a plan's
  bed, area and numeric rows follow the layout and changed spacings regenerate its
  rows; `layout: null` removes the placement and keeps the numeric rows and
  area. Remove the placement before editing numeric rows in the plan details.
  Changing the bed of a plan with a bed layout (table, plan form, API) keeps
  the layout unchanged at the same position if it fits the new bed (sized as
  Graphic shows it in the plan's season) and no placed crop occupies it during
  the plan's period (#3505); all parts of a multi-part plan move together.
  Otherwise the save is refused (`409 layout_move_bed_too_small`,
  `layout_move_bed_unmeasured` or `layout_move_position_occupied`) unless
  `allow_placement_removal` confirms moving without the placement, which keeps
  area, rows and plant count. The bed's free area is checked as usual, and the
  app records the change like a Graphic transfer, so one undo restores bed and
  placement. Direct parcel or location footprints and individual plants keep
  their parent.
  New layouts drawn with the Graphic tools use `procedural: true` and can
  store separate `margin_width_m` and `margin_length_m`. An explicit
  `angle_deg` gives one row with a fixed-width strip. The angle runs from the
  parent's length axis toward its width axis, and `x_m` and `y_m` are the
  top-left coordinates of the strip's bounding box.
  Row spacing and row count of a rows layout follow "the value entered last
  stays fixed" (#2662). An entered row spacing is kept exactly and the count
  is whatever fits. An entered row count is stored as the layout's
  `plant_limit` (count × plants per row), so it identifies a fixed count
  without a model field: the Graphic draft then spreads that many rows evenly
  across the unchanged rectangle (`spreadRowSpacing` in `plantLayouts.ts`, the
  largest whole-millimetre spacing, 0.005 in in Graphic with US units, at which the rows fit, the outer rows at the
  entered margin or the automatic one) and stores the result as the plan's own
  `row_spacing_m`; a single row is centred at the unchanged spacing. The
  spread runs in the frontend only; the backend fits the stored count and
  spacing like any other, and `tests/fixtures/plant_layouts.json`
  (`spreadRowSpacing`) pins both. A saved plan is never respread by opening or
  moving it, only when its count, spacing, direction, margin or size is edited.
  Rows or areas drawn one after another in the same Graphic session (#2299)
  form one plan whose procedural `rows` layout carries 2–50 `parts`. Each part
  is an ordinary rows layout with its own rectangle, `direction`, `angle_deg`
  and optional `plant_limit`; spacing, margins and plant diameter are the
  plan's. The parts must not overlap each other (`layout_parts_overlap`). The
  layout's own rectangle is their bounding box, rounded outwards to whole
  centimetres across (only with an angled part) and nanometres along; the server recomputes it, moves all
  parts when only its position differs (a whole-plan move) and rejects a
  changed size (`layout_parts_resized`). The plan stores `row_count` = all
  rows, `row_length_m` = the longest part's rows and the summed plant count as
  the layout's `plant_limit`, so `plants_in_rows()` keeps the exact count and
  row metres; `area_usage_sqm` is the sum of the parts' footprints. Occupancy,
  capacity and placement checks use each part's own footprint. A whole-plan
  move stays in its growing area; a transfer to another one returns
  `409 crop_layout_move_multi_part`. Conversion to individual plants
  generates each part's positions. Graphic saves every row or area on release
  (#2670): the first creates the plan with `POST /planting-plans/`, each further
  one in the same growing area is one `layout-placement` write with the plan's
  full `parts` list, so every drawn layout is one checked history batch and
  `generate_plan_tasks` never reruns (tasks follow the dates, not the layout).
  Undoing the last layout restores the previous `parts`; undoing the first
  deletes the created plan with its tasks, and redoing it restores the same plan
  id and creation time (`restored_batch_revision` then accepts the redo of each
  later layout). A layout released in another growing area creates its own
  plan with the same crop, date and settings; Graphic keeps one plan per area
  for the session. The part limit and overlap are refused by the server and
  pre-checked in the browser.
  Rejections answer `{code, detail}` with a `layout_*` code.
  New or moved footprints and changed occupancy periods use the existing bed
  succession calendar. Exclusive rectangles may touch or share a footprint in
  successive periods. During the same firm occupancy period their interiors
  must be disjoint, and the sum of located and unlocated area allocations must
  fit the measured bed. The same check applies when an unlocated plan changes
  its allocation or occupancy period alongside a placed plan. Crop timing and
  recurring schedule edits that extend occupancy, and season copies, check all
  affected allocations before saving. Concurrent safe writes can retry after
  the other change finishes saving. Checked undo also checks space occupied
  since the edit.
  An earlier recorded perennial planting is checked when it advances effective
  bed occupancy under the recurring-harvest rules.
  For an existing plan, Graphic and planting-plan details use
  `POST /planting-plans/{id}/layout-placement/` with `expected_updated_at` and
  the draft `layout`. The first request returns the current and proposed area,
  row count, row metres and plant count. Saving submits `confirmed_allocation`
  with those proposed values. The editor already shows the draft's planting
  values against the saved ones while it changes, computed like the canvas, so
  an ordinary change saves without a second confirmation; only recorded work or
  a refreshed preview asks for a decision (#2348). A selected saved layout
  edited directly in Graphic runs the same preview and save on release, Enter
  or a choice, without a Save button (#2349). A graphical rows draft can also
  submit plan-local row spacing and in-row spacing. The server checks the plan version, originating
  season, measured bed and allocation again. A null draft removes the layout
  while retaining the exact plan, allocation, linked tasks and recorded work.
  For a correction that changes allocation or effective spacing after recorded
  work, the preview includes the changed plan values, summaries of actual dates,
  linked harvest allocations and loss incidents, and a signed
  `confirmation_token`. Send that token together with `confirmed_allocation`
  and the preview's `expected_updated_at`. The save recomputes planned demand
  and forecast from the corrected layout and preserves the recorded facts.
  A comparable recorded quantity above the proposed allocation returns
  `409 layout_allocation_conflict` with the record and both values. Missing or
  outdated confirmation returns `409 layout_work_changed` with a refreshed
  preview when the same proposal still applies. A change to the underlying
  plan can require reloading it. A saved change returns an `undo_batch_id` for
  [checked undo](versioning-and-history.md#graphical-planting-layouts), which also
  checks the recorded facts before applying an inverse allocation.
  Season copies keep a bed layout where it still fits the same bed
  ([details](growing-area-geometry-history.md)). Direct parcel and location
  copies keep their parent and numerical allocation. Replacing their
  footprint in Graphic checks the current nested growing areas.
  Graphic's workspace toolbar and growing-area menus use one *Add plants*
  editor (#1582, #2117) with *Single*, *Row* and *Area* tools. A new drawing with
  Row or Area opens a graphical layout draft with a count preview; without a
  selected parcel or bed, it belongs to the deepest measured area at its start
  (#2351). An Area
  uses a row pattern with both spacings, or retains the area estimate when the
  spacings are unavailable. Single creates individual positions. A grower can
  explicitly convert a generated layout after seeing the count and removed
  area allocation. Protected quantities and recorded work block conversion.
  The draft can change crop spacing
  and edge margins; by default, individual positions keep half a spacing or half
  the plant diameter from the edges, whichever is larger (#2140, like #961's rows). A shorter spacing than the crop recommendation is advisory.
  A saved rows layout requires measured geometry, both spacings and at least one
  whole row.
  Graphic placement resolves the deepest containing measured area from the
  stem centre. One placement operation groups compatible stems by parent and
  records their plans atomically. A deliberate cross-parent drag transfers the
  stable stem UUID and its share of the count. Splits that would separate
  protected records are rejected with the original plan intact. Parent drags
  carry their own descendants and preserve earlier explicit assignments.
  Its internal `parcel_rotation_basis` retains the original occupied area and
  bed area as decimal strings after a rotating copy. Subsequent copies derive
  areas from that fraction while the current bed and area match the last
  rotation. This preserves the original areas after a complete circuit even
  though saved areas are in hundredths of a square metre.
  Its planned planting date and computed harvest dates drive the Gantt and
  bed occupancy calendar, seed demand, young plant demand, and the yield
  overview. `planting_date` anchors the main field activity, either direct
  sowing or transplanting. The nullable `planned_propagation_start_date`
  and `planned_sowing_date` preserve nursery activities independent of
  that anchor for own propagation, including dates created by an
  actual-date season copy. Ordinary propagation timing still falls back to
  the crop's duration. Changing the crop or cultivation method discards the
  old supplemental dates. Replacing the crop restores harvest calculation
  from the new crop's timing. Saving another planting date, crop, cultivation
  type, growing method or planning type recalculates the calculated harvest
  dates and keeps the fixed ones. `harvest_date_is_explicit` and
  `harvest_end_date_is_explicit` mark independently planned harvest dates
  that remain valid without a crop timing estimate. The nullable fields
  `actual_propagation_start_date`, `actual_sowing_date`,
  `actual_transplanting_date`, `actual_harvest_start_date`, and
  `recorded_harvest_end_date` capture execution independently of that schedule.
  These fields start unset for existing plans. A recorded field establishment
  alone (actual direct sowing, or actual transplanting for transplanted and
  bought-in plans) makes a plan operational without a planned date. The
  read-only `operational_start_date`, `operational_harvest_start_date` and
  `operational_harvest_end_date` are derived from both and stored on every
  write; occupancy, rotation, forecasts and season visibility use them. See
  [bed occupancy](./bed-occupancy.md#operational-dates-2371).
  The API's read-only `actual_harvest_end_date` is the calculated bed
  succession boundary. See [bed occupancy](./bed-occupancy.md).
  Each plan stores its own `planning_type` ([planning type](#planning-type-2395)).
  A perennial plan stores its own `clearing_date`. The first save suggests
  the planting anniversary from the effective productive lifespan. The
  editable stored date controls bed occupancy, regardless of later changes
  to the crop's typical lifespan or to its first harvest window. Existing
  plans without a clearing date retain their original occupancy dates.
  `harvest_window_overrides` maps an occurrence's start year to an absolute
  planned start and end date. It is stored on the original plan, independently
  of crop defaults, the plan's stored harvest snapshot, and actual harvests.
  `harvest_occurrence_actuals` keeps the optional actual start and end for each
  recurring occurrence on the same plan, keyed by that occurrence's start year.
  A scoped edit takes precedence over the legacy plan-level harvest dates for
  that year, including when it clears them. Older recurring plans retain their
  original recorded dates. The first scoped edit binds those legacy dates to
  their occurrence so that later changes to the forecast do not move them.
  Legacy plan PATCH requests still update the corresponding occurrence when
  it has a saved record.
  One-off harvests continue to use the plan-level actual start and end fields.
  Project history includes the map. A snapshot made before overrides
  or occurrence-specific actuals existed restores the corresponding empty map.
  Its `cultivation_type` is `direct_sowing`,
  `pre_cultivation` or the plan-only `purchased_transplant` (bought-in
  plants: no Anzucht, no seed demand — see
  [young-plant-demand.md](./young-plant-demand.md)).
  Its crop rotation status is computed on read from the bed's other plans;
  only a consciously accepted conflict is stored on the plan
  (`rotation_conflict_accepted_by`/`_at`) — see
  [crop-rotation.md](./crop-rotation.md).
  Season copy stores the direct source in the optional `copied_from_plan_id`
  field. The identity follows the copy through bed changes and stays available
  for lookup if the original season is restored. The detail API resolves the
  source within the same project. Project history captures the source identity.
- **`HarvestRecord`** stores one project's crop, picking date, positive
  quantity, unit and optional note. Pieces and bunches can carry a saved
  grams-per-unit factor and its source. Reference weights can come from the
  library and can be overridden on the project crop. The preferred recording
  unit belongs to the project crop. Editing either crop setting leaves
  conversion factors on historical records intact.
- **`HarvestAllocation`** links part of a record to one planting plan in
  the same project. Optional harvested area belongs to the allocation. The
  API validates the crop, date and area against the selected plans and saves
  the record and its assignments in one transaction. The assigned sum must
  fit within the record total. Deleting a plan leaves the original harvest
  and frees its former share for reassignment. Moving individual plants into
  another plan divides or combines allocations by plant count (see Graphic
  moves above). Whole-project history includes both harvests and allocations.
- **`CropLoss`** records a dated total or partial loss on one planting plan in
  the project. The incident has a cause and an optional note. Partial extent
  may be recorded as a percentage from 0 to 100, a whole plant count or square
  metres. The amount and unit are stored together, including an explicit zero.
  The plan details give each incident its own row. The optional table column
  counts incidents by date in the active season. Incident writes affect the
  loss log and its project history. Deleting the plan removes its incidents,
  and restoring the plan through project history restores its incident rows.
- **`Season`**/**`SeasonPattern`** scope planting plans into successive
  ~12-month periods; the crop library and bed/field structure stay
  season-independent. `PlantingPlan.season` is nullable only until a
  project's first-run season setup assigns one to its pre-existing plans.
  See [seasons-architecture.md](./seasons-architecture.md) for the full
  model, the `X-Season-Id` scoping mechanism, and the copy-data/setup flows.
- **`Task`** stores manual and generated work with project/season,
  optional plan/crop/field/assignee, status and effective due date. Generator baseline
  dates and manual overrides are separate; a project/source/occurrence identity
  keeps repetitions stable across date changes. See [tasks.md](./tasks.md)
  for the CRUD/filter contract, migration and the deferred generator scope.
- There is no separate `Note` model. Free-text notes are plain `notes` text
  fields directly on `Location`, `Field`, `Bed`, `Crop`,
  `CropSupplierData`, `PublicCrop`, and `PlantingPlan`.
  `NoteAttachment` only stores *photo attachments*, and only for
  `PlantingPlan` — see
  [datagrid-architecture.md](./datagrid-architecture.md#notes--markdown-cells)
  for how these render as rich markdown+photo notes in the grid.

The Harvests overview reads `/harvests/` and `/harvests/summary/`. Both use
the record date to scope totals to the selected season. Planting-plan details
list the records assigned to that plan across its lifetime. A plan's optional
table column groups its assigned quantities in the selected season and
combines equivalent mass units. Piece and bunch quantities retain their
units. The forecast comparison uses the existing plan-scaled kilograms,
requires the full planned harvest window in the reporting period, and
disappears when a recorded quantity cannot be converted. Estimated mass
appears separately and is identified in detail comparisons. The plan's yield
per m² uses its full area. Yield per harvested m² uses only the area recorded
for an individual allocation.

## 5. Public crop library

These are the shared, cross-project records behind the public Crop Library.
None of them has a `project` FK. `CropSpecies`, `CropSpeciesTranslation`,
`PlantFamily` and `PlantFamilyTranslation` live in the `crops` app
(`backend/crops/models.py`); everything else lives in
`backend/farm/models/crops.py` alongside `PublicCrop` itself.

`PlantFamily` is the curated, admin-only plant-family list keyed by botanical
name; both `Crop.crop_family` and `PublicCrop.crop_family` reference it (see
[crop-library-architecture.md](./crop-library-architecture.md#plant-families-pflanzenfamilien)).

```mermaid
erDiagram
    CropSpecies ||--o{ CropSpeciesTranslation : "localized common names"
    PlantFamily ||--o{ PlantFamilyTranslation : "localized family names"
    PlantFamily ||--o{ Crop : "crop_family (nullable)"
    PlantFamily ||--o{ PublicCrop : "crop_family (nullable)"
    CropSpecies ||--o{ PublicCrop : "official species of (nullable)"
    CropSpecies ||--o{ Crop : "optional private species link (nullable)"
    PublicCrop ||--o{ PublicCropTranslation : "localized description"
    PublicCrop ||--o{ PublicCropRevision : "immutable version history"
    PublicCrop ||--o{ PublicCropStatusEvent : "lifecycle audit trail"
    PublicCrop ||--o{ PublicCropDiscussionTopic : "discussion threads"
    PublicCropDiscussionTopic ||--o{ PublicCropDiscussionComment : "posts and replies"
    PublicCropDiscussionComment ||--o{ PublicCropDiscussionComment : "parent / reply"
    PublicCropRevision ||--o{ PublicCropDiscussionTopic : "optionally discusses a version"
    PublicCrop ||--o{ PublicCropChangeProposal : "moderation queue for new/API-token writes"
    PublicCropChangeProposal ||--o{ PublicCropChangeProposalMessage : "messages with the contributor"
    PublicCropChangeProposal ||--o| PublicCropModerationSuggestion : "AI client's suggested decision"
    PublicCropChangeProposal ||--o| PublicCropModerationSuggestionOutcome : "how it was decided vs. the suggestion"
    CropSpeciesChange ||--o{ CropSpeciesChangeEntry : "one mapped entry each"
    CropSpeciesChangeEntry }o--|| PublicCrop : "moves, keeps or removes"
    CropSpeciesChange ||--o{ PublicCropRevision : "revisions it wrote (nullable)"
    User ||--o{ PublicLibraryModeratorRequest : "requests moderator access"
    User ||--o| PublicLibraryModeratorInvitation : "open moderator invitation"
    User ||--o{ PublicLibraryModeratorRoleEvent : "moderator role record"
```

- **`CropSpecies`** is the language-independent identity ("tomato" is one
  row, not one row per language). Its `status` is `published` / `proposed` /
  `rejected`: a user can propose a species from the publishing wizard and
  publish against it immediately, while it stays hidden from every other
  surface until a moderator approves or rejects it. Short-lived rejection-undo
  fields (`rejection_undo_token`, `rejection_undo_expires_at`,
  `rejection_undo_snapshot`; schema-only migration
  `crops.0027_crop_species_rejection_undo`, #3400) capture the pre-/post-rejection
  state for the undo window. It is **nullable** on private `Crop` rows —
  free-text project crops stay valid — but required at the publishing boundary.
- **Translations** are separate rows, never columns: `CropSpeciesTranslation`
  holds `(species, language_code) → common_name`, `PublicCropTranslation`
  holds `(entry, language_code) → description`. Varieties are proper names and
  are never translated. See [i18n.md](./i18n.md) for the fallback rules.
- **`PublicCropRevision`** is the library's own immutable version history —
  a *different* mechanism from `EntityRevision` in §6, which only covers
  project-scoped data. Editing a public entry always appends a revision;
  reverting appends another one rather than deleting any. `field_provenance`
  snapshots the revision-bound provenance map alongside `snapshot` (#2418) so
  reverts restore revision-accurate citations without carrying newer badges
  back to unverified revisions. `origin_api` /
  `origin_declared_agent` record whether the change came through an API token
  and whether the client declared itself an agent (#1650);
  `origin_api_token_prefix` (migration `0220_library_direct_edit_moderator_tokens`) names the project API token by
  its non-secret display prefix, shown to moderators only (#2761).
- **`PublicCrop.field_provenance`** (#2418) stores field-group provenance and
  curation metadata (`status`: `community` | `reviewed` | `curated`, explicit
  `protected` boolean allowed only on `reviewed`/`curated`, list of `sources`,
  optional `scope`, `revision`, and audit IDs stripped from public read
  serializers). Effective protection and provenance for a variety entry
  inherit from its general species entry while the variety leaves a group
  unset; non-moderators cannot directly overwrite, clear, or bypass protected
  groups via direct edits, sync pushes, publishes, relinks, or new-variety
  overrides, and instead submit a `PublicCropChangeProposal` with optional
  unreviewed `proposed_provenance`.
- **`PublicCropStatusEvent`** records every `draft`/`published`/
  `withdrawn`/`removed` transition, which is what makes contributor withdrawal
  and moderator removal auditable instead of destructive.
- **`CropSpeciesChange`** (#2762) is a moderator's reviewed split, merge or
  swap of crop species (`input_species`, `output_species`, `status`
  `draft`/`committed`/`reverted`/`cancelled`). Each `CropSpeciesChangeEntry`
  maps one library entry (`move` to an output, `keep`, `withdraw`) and, once
  committed, stores its previous species and status and the version and status
  timestamp the commit produced, which is what makes a revert safe to check. A
  hard-deleted entry clears the row's `public_crop` and the row stays. Project
  crops are written only when a committed swap is applied automatically,
  through the project's crop species review (see
  `Project.confirm_crop_library_changes`). The successor pointer of a withdrawn
  entry ("split into …") is derived from the newest committed withdrawing row
  and is not stored. Neither is "retired": the input species of a committed
  merge or swap that is not also its output is hidden from new choices
  (`farm/services/crop_species_retirement.py`; no `CropSpecies` field), and
  a revert makes it selectable again. See
  [crop-library-architecture.md §10](./crop-library-architecture.md#10-crop-species-changes-split-merge-swap-2762).
- **`PublicCropChangeProposal`** is the moderation queue for crop-library
  contributions that may not apply live, and since #2419 (once
  [activated](./account-trust-levels.md#activation)) also the record of
  those that did. The contribution policy routes each field group: reviewed
  groups (changes to existing values, protected groups (#2418), removals,
  everything from a `ProjectApiToken` except a superuser's token with
  `library_direct_edit` (#1650), restricted accounts; see
  [account-trust-levels.md](./account-trust-levels.md#risk-based-contributions))
  become a `pending` row, while the groups that went live are recorded as a
  `live` row with `live_version` and `routing`; a mixed submission links its
  two rows through `paired_contribution`. A moderator's "seen" sets
  `moderator_seen_at`/`moderator_seen_by` (not a review), and a
  conflict-aware revert sets `status='reverted'`, `reverted_at`,
  `reverted_by` and `revert_result`. `live`/`reverted` rows never appear in
  the moderation queue. `kind`
  distinguishes an edit from a new publish, the latter pointing at a
  still-`draft` `PublicCrop`. An edit records the entry version it was
  submitted against (`base_version`), the base of its field groups
  (`base_state`), and optional unreviewed contributor source metadata
  (`proposed_provenance`), so approval detects values that changed since and
  never carries stale citations onto changed values. A
  field-group review stores the moderator's decision on each group in
  `group_decisions`; a proposal with rejected groups ends as
  `partially_approved`. Contributors can withdraw pending proposals
  (`status='withdrawn'`, `withdrawn_at`), withdrawing a published library entry
  marks the contributor's own pending proposals `withdrawn` and closes other
  users' pending proposals (`status='closed'`, #2598), and `merged_into` /
  `status='merged'` records merges into another proposal (#2416, displayed in
  #2502). Pending
  deduplication (#2416) tracks `source_crop` (originating project crop for
  `new_publish` drafts), monotonic `revision` (incremented on every effective
  update to invalidate stale moderator reviews), `consolidation_events` (audit
  trail of updates and merges; the last `updated` or `merged` entry is the
  serialized `values_updated_at` shown in both contribution dialogs, #3495), and a nullable `active_dedupe_key` guarded by
  a partial `UniqueConstraint` on pending rows
  (`unique_pending_crop_proposal_dedupe_key`) so at most one active edit per
  `(contributor, public_crop)` and one active new-publish draft per
  `(contributor, source_crop, publish_as_general)` can be created concurrently.
  `source_project` records which farm project a contribution originated from
  (when submitted from a project crop or project API token) so project admins
  can inspect contributions made from their own project without seeing
  contributions members made elsewhere. See
  [account-trust-levels.md](./account-trust-levels.md). Moderators review
  them in the contributions queue on the moderation page; contributors follow
  their outcomes under "My contributions" in the crop library.
- **`PublicCropChangeProposalMessage`** (#2753) is one message between the
  moderators and the contributor about a contribution: `author_role`
  (`contributor`/`moderator`), the plain-text `body` (at most 2000
  characters), `created_at` and, for a contributor reply, `handled_at` /
  `handled_by` once a moderator answered, marked it as done or reopened the
  contribution (a partial index covers the unhandled ones the "New replies"
  view and the bulk check read). Messages cascade with their contribution and
  never touch its status, revision or `updated_at`. `author` is `SET_NULL`:
  account deletion first erases the account's contributor-role messages, so
  only moderator messages stay without their author. See
  [account-trust-levels.md](./account-trust-levels.md#messages-on-a-contribution-2753).
- **`PublicCropChangeProposalInternalNote`** (#3166, migration
  `0230_contribution_internal_notes`) stores internal moderator-only notes on a
  contribution in a separate table from `PublicCropChangeProposalMessage` so
  contributor-facing thread queries can never leak them. Plain text (max 2000
  characters), never translated, never edited; authors may delete their own
  note while the contribution is not withdrawn, merged or closed. Cascades with
  the contribution; account deletion deletes notes on the contributor's own
  contributions and clears `author` (`SET_NULL`) on notes a deleted moderator
  wrote on others' contributions.
- **`PublicCropModerationSuggestion`** (#2751, migration
  `0218_moderation_suggestions`) is the one suggested decision an AI client
  stored for a contribution (`OneToOne`, cascades with it): `recommendation`
  (`approve`/`reject`/`unclear`), plain-text `reason`, `group_decisions`,
  `sources` (http/https only), `review_note_draft`, the `proposal_revision` and
  `entry_version` it was made for, `connection_kind` and `connection_name` (the
  OAuth client or token name, no account reference) and `submitted_at`. It
  never changes the contribution and is never shown to contributors.
  **`PublicCropModerationSuggestionOutcome`** (`OneToOne`, cascades) records for
  each decided contribution with a current suggestion whether the decision
  `matched`, `changed` or went `opposite` to it (`unclear` for an unclear
  suggestion), with `decided_at` and no person. `cleanup_history` deletes
  suggestions 30 days after the decision and outcomes after 90 days. See
  [crop-library-architecture.md](./crop-library-architecture.md#suggested-moderation-decisions-2751).
- **`AccountTrustTransition`** (accounts app, #2419) is the audit trail of a
  moderator's contributor-trust decisions: subject (`CASCADE` since #2531),
  actor (`SET_NULL`, so deleting a moderator keeps the decisions about others
  without it), `from_level`, `to_level` (equal when only the reason was
  replaced), `reason`, time and `superseded_at`. The newest decision per
  subject is current (`superseded_at` empty); superseded ones are deleted at
  the latest six calendar months after `superseded_at`; a current reset to
  `new` is deleted six calendar months after the reset (#2638)
  ([retention](./account-trust-levels.md#retention-of-trust-and-moderation-data)).
  `AccountTrustProfile.trust_level` now also takes `review_required` and
  `contributions_disabled`.
  **`CropLibraryPublicationSwitchEvent`** records each toggle of the emergency
  switch for ordinary direct publication; the newest row is the current
  state (on when there is none), older rows carry `superseded_at` and expire
  the same way.
- **`PublicLibraryModeratorRequest`** backs the "request moderator access"
  flow. Approval only adds the user to the `Public Library Moderators` group
  (permission `crops.moderate_crop_species`) — it never grants staff or Django
  admin rights. Since #3166 it also collects `team_name` and `languages`
  (copied to `PublicLibraryModeratorProfile` on approval, cleared on rejection).
- **`PublicLibraryModeratorProfile`** (#3166, migration
  `0026_moderator_team_profile`) stores a moderator's `team_name` (max 255) and
  `languages` (supported app language codes), separate from
  `accounts.PublicProfile`. Visible only to fellow moderators in a signed-in
  browser session (never in public, to contributors, or via API tokens / MCP).
  Deleted when the moderator role ends or the account is deleted.
- **`PublicLibraryModeratorInvitation`** (#2923) is an *open* invitation of an
  existing account: at most one per user (`user` one-to-one, `CASCADE`),
  `invited_by` (`SET_NULL`), `created_at`. It is deleted when accepted,
  declined or withdrawn, or when the user's application is approved, so a
  stale id can never grant anything.
- **`PublicLibraryModeratorRoleEvent`** records `invited`, `accepted`,
  `declined`, `withdrawn`, `approved`, `removed` and `given_up` with the
  affected account (`CASCADE`), the acting account (`SET_NULL`) and the time.
  Library admins only. A newer event sets `superseded_at` on the previous one;
  superseded rows expire like contributor trust history.
- **`CropLibraryUsageDay`** stores a count of successful selection imports or
  applied linked updates for each project, UTC date and outcome. The unique key
  is `(project, day, kind)` and the day is indexed for the dashboard and expiry.
  Each counter belongs to a `Project` and is deleted with it. `cleanup_history`
  retains 30 UTC dates of these counters. Bulk import and undo metrics use
  existing `BatchOperation` receipts.

Full behaviour, including the publishing wizard and the moderation surfaces:
[crop-library-architecture.md](./crop-library-architecture.md).

## 6. History and versioning

```mermaid
erDiagram
    Project ||--o{ EntityRevision : "generic audit trail"
```

`EntityRevision` is the current, generic history mechanism: one row per
mutation of *any* trackable entity (`entity_type` + `object_id`, a full
JSON `snapshot`, and a diff-style `changed_fields` list). Project writes
can retain the authenticated `actor_account` alongside the historical
`user_name`. The account reference is nullable and stays internal.
Final account deletion clears both that reference and the batch initiator,
together with the label recorded with them, while preserving the event and
its timestamp; account ids inside the snapshots are cleared as well
([account-deletion.md](./account-deletion.md)). `EntityRevision` superseded two
now-deprecated, drain-only models, `CropRevision` and `ProjectRevision`
(crop-only and whole-project-JSON-blob designs that didn't scale). See
[versioning-and-history.md](./versioning-and-history.md) for how this
powers project history and restore.

### Platform activity trends

- **`ProjectActiveUserDay`** stores one row per UTC day, project and user
  with a counted change. The unique key `(day, project, user)` supports date
  filtering and distinct-user counts across projects. The row is deleted
  with its project or user.
- **`ProjectChangeDay`** stores counts of creations, updates, deletions and
  restores by UTC day, project and workflow category. The unique key is
  `(day, project, category)`. Project deletion removes its totals.
- **`ProjectActionDay`** counts completed user actions by UTC day, project and
  primary workflow category ([#1591](https://github.com/OpenFarmPlanner/planner/issues/1591)).
  A user action is one successful signed-in write request that commits at
  least one counted object change; it counts once per changed project, in the
  category with the most changed objects (ties follow the category order).
  Previews, reads, no-op, failed or rolled-back writes and background, agent,
  staff and guest-demo writes never count, the same exclusions as above.
- **`CountedActionOperation`** marks a history `BatchOperation` that already
  counted as an action. Multi-request workflows (the batched crop spreadsheet
  import, library imports) share one batch across all their requests and
  retries, so they count once on the UTC day of their first committed change;
  a request with any change outside a batch always counts. Deleted with its
  batch or after the activity window.

The admin dashboard shows user actions as the first KPI and default trend,
with their own collection start (migration `0171_user_action_activity`);
earlier periods are unknown, not zero. Object changes remain the separate
data-volume measure.

The records support Django admin aggregates. They contain day-level activity
metadata and counts. `cleanup_history` retains 90 UTC dates of activity.

Next to those trends, the superuser usage overview shows database-wide
**History storage** across `EntityRevision`, independent of the activity filters.
PostgreSQL supplies the database and relation sizes via `pg_database_size` and
`pg_total_relation_size`, including indexes and TOAST in the relation total.
Stored snapshot sizes sum `pg_column_size(snapshot)` and reflect compression.
The overview lists the ten largest projects by stored snapshot size, using
project IDs and counts only, and the ten projects with the most rows
outside history, with their crops and history size
([rows per project](./usage-analytics.md#rows-per-project)). SQLite shows the same history counts and the ten
projects with the most entries, with byte sizes unavailable. Both backends
aggregate in SQL without loading snapshots into the dashboard.

## Unclear / needs check

- Whether any code path other than `require_project_admin()` gates
  behavior by role — a full audit of every view wasn't performed.

## Crop-specific properties

`CropSpecies.specific_property_profile` is curated metadata referencing the
versioned property registry. `Crop.specific_properties` and
`PublicCrop.specific_properties` are independent JSON dictionaries validated
against that profile. Values do not implicitly inherit between species and
variety records. See [Crop-specific properties](./crop-specific-properties.md)
for ownership, replacement semantics, migration and exchange details.

## Crop species EPPO codes

`CropSpecies.eppo_code` (optional, 5–6 uppercase alphanumeric characters,
indexed, non-unique) and `CropSpecies.eppo_source_url` (matching
`https://gd.eppo.int/taxon/<CODE>`, structure-validated without external
requests) live on `CropSpecies` next to `scientific_name` (schema-only
migration `crops.0022_crop_species_eppo_code`, #2467). Because crop species
model use forms rather than strict botanical taxa, multiple species may share
one EPPO code and the code is never an identity or merge key. Only moderators
and the `CropSpecies` API may edit it; project crops inherit it read-only
through `crop_species` for library display, search and exports, while crop
import ignores the exported column.

## Germination data

`Crop` and `PublicCrop` store optional germination temperatures (°C), day
ranges, independent temperature/light requirement enums, optional stratification
duration/temperature ranges, and pre-treatment text. Explicit `none` differs
from blank/unknown; the deprecated `germination_types` list remains compatible
with older clients and preserves conflicting historical flags. These are
regular inheritable fields on project varieties and participate in library
sync and local pinning. Planning emergence dates and hints are calculated,
never stored. See [Germination](./germination.md) for the field contract.

## Site, life cycle and plant health

`Crop` and `PublicCrop` store optional `light_requirement` as a list of suitable
conditions. An empty list leaves the value unspecified and allows a variety to
inherit. `water_requirement`, `life_cycle` and `winter_hardiness` retain their
single choices, and `pests_diseases` is text. These fields take part in library
sync. Planning checks compare light and water with effective bed conditions. See
[crop-library-architecture.md](./crop-library-architecture.md#site-life-cycle-and-plant-health).
`life_cycle` (`annual` / `biennial` / `perennial`) is botanical information only:
it never drives dates, validation, rotation or occupancy. How a crop is planned
is its [planning type](#planning-type-2395).

## Planning type (#2395)

Three fields, each with the choices `single_cycle` (*Satzkultur*, single-cycle
crop) and `perennial` (*Dauerkultur*, perennial planting). The resolver for all
of them is `farm/services/planning_type.py`.

- **`PublicCrop.recommended_planning_type`** is the library's optional,
  non-binding recommendation. Blank on a variety entry uses its general
  entry's; without any, the recommendation is single-cycle, never inferred
  from the life cycle. It is edited through contributions and moderation
  (`PUBLIC_CROP_EDITABLE_FIELDS`, provenance group `life_cycle`) and stored in
  revisions. A new entry is seeded with the publishing crop's chosen default
  (blank when the crop only falls back to single-cycle). It is not part of
  `CROP_COPY_FIELDS`: sync, pull, push and pins never touch it, because a
  project's default is farm-specific.
- **`Crop.planning_type`** is the project's default for new plans of the crop.
  Blank on a variety inherits its general crop's
  (`CROP_INHERITABLE_FIELDS`); otherwise blank means single-cycle. A crop
  imported from the library starts with the entry's effective recommendation
  (a variety stores it only when it differs from what it would inherit). A
  later library re-sync never overwrites it, and changing it never rewrites
  existing plans. The read-only `effective_planning_type` returns the resolved
  default. A perennial default requires a productive lifespan
  (`standing_time_years`), which is no longer cleared for single-cycle crops.
- **`PlantingPlan.planning_type`** is the stored type every operational
  consumer reads: occupancy and capacity, calendar and Graphic, season
  scoping and copies, recurring harvests, tasks, demand, crop rotation and the
  timing hints. A new plan without an explicit type takes the crop's effective
  default (also through `bulk_create` and the plan import); a crop change
  without an explicit type takes the new crop's default. There is no dynamic
  "use crop default" state. A type change on an existing plan is rejected with
  `planning_type_change_recorded_harvest` once harvest work is recorded and
  with `planning_type_origin_season_required` outside the plan's own season;
  it recalculates the prospective harvest projection. `clearing_date` stays
  an explicit removal date for every plan type, as before: switching the type
  never clears it, and a stored date keeps bounding occupancy, capacity,
  rotation and geometry changes. Switching to perennial without a stored date
  suggests one from the lifespan (an explicit `clearing_date` makes the
  lifespan unnecessary). Migration 0207 types plans whose crop was not
  perennial as single-cycle and keeps any removal date they carry.

In the interface (#2797), *Zeitplanung* in the crop and library forms shows
*Anbauart* and *Anzuchtdauer* above two tabs: *Satzkultur* (*Wachstumsdauer*, in the project form one per
cultivation type,
*Erntedauer*, and in the project form the seasonal *Ernte* windows) and
*Dauerkultur* (*Standzeit*, *Jahre bis zur ersten Ernte*, *Jährlicher
Erntebeginn*, *Jährliches Ernteende*). Switching tabs is view-only and does not
change `planning_type` or mark the form dirty; the active default tab carries
*Standard* (library: *Empfohlen*) and the other tab offers *Als Standard
verwenden* (library: *Als Empfehlung verwenden*). Varieties show inherited
defaults and can return to the crop's default; library entries can clear a
recommendation. Saving preserves both tabs' values regardless of which tab is
open or which type is the default, and validation errors on the closed tab open
it and move focus there. For annual and biennial crops without a perennial
default/recommendation or any own/inherited/draft perennial values, *Zeitplanung*
hides the tabs and shows only the single-cycle fields; *Lebensdauer* remains
display-only and never alters `planning_type` or stored values. The planting-plan
table has an optional *Planungsart* column (hidden by default, shown through
Columns, filterable) whose cell edits the plan's type; the mobile plan form has
the same choice and the plan details show it. A form shows the crop's default
until a type is chosen, and choosing another crop returns to that crop's
default. The crop spreadsheet, the planting-plan exchange and the project
tabular export carry the field with localized labels.

Migrations 0206 (schema) and 0207 (data) backfill all three from the
effective pre-#2395 life cycle: a plan is perennial exactly when its crop's
effective `life_cycle` was `perennial` (own value, else the general crop's for
a linked variety); crop and library rows copy their own value (`perennial` ->
`perennial`, `annual`/`biennial` -> `single_cycle`, blank stays blank, so
inheritance is preserved). `life_cycle` is left untouched.

**Deprecated compatibility** (remove once the previous frontend's open tabs,
agent integrations and spreadsheets exported before #2395 no longer send the
old shape):

- A crop or library write that sets `life_cycle` but omits `planning_type`
  (`recommended_planning_type` for the library) derives it: `perennial` ->
  `perennial`, `annual`/`biennial` -> `single_cycle`, blank -> blank. A
  payload that names the new field always wins, even when blank.
- A plan write that omits `planning_type` takes the crop default as above.
- `crop_life_cycle` on plan reads is `perennial` for perennial plans and
  otherwise the effective botanical value with `perennial` blanked;
  `crop_planning_type` is its replacement.
- Library revision snapshots and history snapshots from before #2395 derive
  the missing field from the snapshot's `life_cycle`; a plan snapshot without
  a type restores with its crop's current default.

`Crop.plant_health` separately holds private structured selections as a nullable
JSON object with an `entries` array (no fixed count limit). Entries distinguish a local
name from an explicit stable catalogue UUID; names never imply identity or
confirmed host evidence. Null inherits on a linked variety, while
`{"entries": []}` is an explicit empty override. Omission preserves stored
values. Migration 0142 adds the nullable column without parsing existing prose;
history and legacy snapshots preserve that distinction.
`PublicCrop.plant_health` uses the same nullable wrapper but permits only explicit
catalogue UUID references. Schema-only migration 0143 adds its column; reversing
it drops public selections while preserving private selections and all prose.
Library comparisons use official UUID sets rather than labels or private names;
pull/update replaces only references, retaining unresolved private names and
unchanged variety inheritance. Private choices do not create official host evidence. See
[private crop selections](plant-health-catalogue.md#private-crop-selections) for
validation, portable files, rollback behavior and the guarded local fixture.

Task synchronization (#894) retains generated deletion identities in server-owned
`deleted_at` (hidden from task API reads), and uses SET_NULL for the planting-plan
relation to preserve completed and manually managed work after plan removal.

The task-moving introduction uses the per-user `task_drag_hint_done` flag.
Show hints again resets this flag along with the other account hints.

CropTaskTemplate stores project/crop ownership, title, description, reference event,
signed calendar-day offset and a deletion tombstone. Task.template is nullable
with SET_NULL so task history survives template removal.

CropTaskTemplate optionally stores repeat_interval_days, repeat_until
(count/harvest_start/harvest_end), and repeat_count, or repeat_yearly (#3072)
with the optional `calendar_date` reference event and `calendar_month_day`
(`MM-DD`, validated against a leap year). Check constraints enforce mutual
exclusion between yearly and interval modes and restrict `calendar_date` /
`calendar_month_day` to yearly templates. Task.occurrence_index identifies each
independently completable row regardless of its calculated date; yearly template
occurrences store their occurrence year.
Perennial harvest starts store the canonical harvest-window year in
`Task.occurrence_index`. The task links to the source planting plan, and its
season is assigned by the start date of its effective annual window.
`Task.suppressed_by_harvest_configuration` hides editable work that is paused
when a plan switches between one-time and recurring harvest starts. The task
keeps its ID and status while it is hidden.

## Companion note languages and species groups

`CropCompanion.notes` stores note/source prose by language; public companions
carry the same `notes` map in their existing JSON list. Identity, kind and reason
remain shared and language independent. The compatibility `note` field is
resolved to the requested language in API responses, without fallback. See
[Companion planting](./crop-companions.md) for locale patches, migration,
reciprocal pairs, species-group targets and reversible ordinary spreadsheet cells.

`CropSpecies.is_species_group` (schema-only migration
`crops.0024_crop_species_group_and_revisions`, default `False`) marks a
published plain-binomial species as a **species group** (*Sammelart*) whose
membership is derived from matching `genus + epithet` (preserving hybrid `×`)
across published species. Changes to species group flags and scientific names
are audited in `CropSpeciesRevision`. `CropCompanion.companion_species`
(schema-only migration `farm.0212_crop_companion_species_group`, `PROTECT`)
adds a fourth companion target alongside `companion_crop`, `companion_family`,
and `companion_text` under `crop_companion_exactly_one_target`.

## Plant-health identities and evidence

The global catalogue is independent of project crops and their legacy plant-health
notes. No farm row or public crop is modified by the catalogue schema migration.
See [Plant-health catalogue](./plant-health-catalogue.md) for moderation and API contracts.

```mermaid
erDiagram
    PlantHealthEntry ||--o{ PlantHealthTranslation : names
    PlantHealthEntry ||--o{ PlantHealthHost : evidence
    CropSpecies ||--o{ PlantHealthHost : official_species
    PlantHealthEntry ||--o{ PlantHealthRevision : snapshots
    User o|--o{ PlantHealthEntry : proposes_reviews
    User o|--o{ PlantHealthRevision : actor
```

`PlantHealthEntry` has an immutable UUID, kind, status, scientific identity and
source metadata. Each language has one `PlantHealthTranslation` with preferred
name, synonyms, regional names and explicit documented scientific fallback.
`PlantHealthHost` records sourced, optionally variety-qualified relationships;
confirmation requires a specific pest/pathogen identity. `PlantHealthRevision`
retains complete snapshots, including archived host links. Protected entry/species
references and API archival prevent deletion of historical evidence.

### Import operation identity

`BatchOperation` now includes nullable unique `request_id`, nullable
`initiated_by` and `completed_at` for multi-request crop import groups. These
schema-only additions preserve existing season operations and old revisions.
Private context keeps first before-images/latest after-images; public history
excludes those keys. Project-state checkpoints live in `EntityRevision`, not
the deprecated `ProjectRevision` model. See
[Versioning and History](./versioning-and-history.md).

`RetainedUpload` stores unique storage paths and removal times for uploads
removed by a project restore or import undo. Its nullable project reference
uses `SET_NULL`, so deleting the project does not orphan storage cleanup work.
It is excluded from restored domain snapshots. The existing media cleanup
command removes expired unreferenced bytes after 30 days, while protecting
live media and note attachments across projects. Migration 0145 only creates
this metadata table; existing rows and files are unchanged.
