# Planting-plan import and export

Issue [#2497](https://github.com/OpenFarmPlanner/planner/issues/2497) (epic #956).
This document defines the unified interchange schema for planting plans across
**ODS**, **XLSX**, **CSV** and **JSON**, and specifies how export, template
generation, project-scoped reference matching, multi-season creation, history
rows, validation, atomic import and history undo work.

## Supported formats

The Planting Plans page (`/app/planting-plans`) offers both export and import
in the same four formats, with **ODS first**:

1. **OpenDocument (.ods)** — tabular workbook with localized headers and values
2. **Excel (.xlsx)** — tabular workbook with localized headers and values
3. **CSV (.csv)** — UTF-8 single table (comma- or semicolon-delimited on import)
4. **JSON (.json)** — project-scoped interchange document
   (`openfarmplanner.planting_plans`, `schema_version: 1`)

Export supports three scopes:

- **Current view (filtered)** — currently visible rows in the active season
- **All records in this season** — all planting plans of the active season
- **All seasons in this project** — every planting plan across all project seasons

Export and templates use the active UI language (`de`, `en`, `fr`, `es`, `it`,
`pt`, `nl`). Import recognizes canonical English keys as well as localized
headers and cultivation-type labels from all supported UI languages.

## Templates and files from elsewhere

The import dialog offers a template with examples in all four formats as equally
styled text buttons (`ImportTemplateDownloads`, shared with the growing-area and
crop imports). A file that belongs elsewhere is refused before the preview, with
a message naming its content (`export/foreignImportFile.ts`):

- **Growing-area file:** JSON with `format: openfarmplanner.growing_areas`, or a
  spreadsheet with no planting-plan-only column (season, variety, cultivation or
  planning type, dates, bed share, IDs) that has a growing-area column (*Type*,
  parent ID, length or width) and no crop column. With a crop column, it needs
  *Type* together with one of the other three, as a growing-area export has: a
  *Type* column alone does not refuse a list with crops. A file with only shared
  columns such as location, field and bed stays accepted.
- **Whole-project export** (ODS, XLSX or a CSV manifest): recognized by the
  untranslated domain and field keys of its column map, so in any export language.
- **Any other JSON**, including the account data download: reported as not being
  a planting-plan export.

The examples only use what the growing-area and crop templates create: the
template rows read their location, parcel, bed, crop and variety names from
those templates' own translation keys (`hierarchy:import.template.*`,
`crops:import.template.*`), so importing the three templates in the order
growing areas, crops, planting plans gives three importable plans once the
missing seasons are confirmed. The row with a bed share uses a bed with a known
area. `frontend/e2e/import-templates-chain.spec.ts` and
`src/__tests__/plantingPlanTemplateFit.test.ts` guard this.

The file-selection step states that beds and crops must already exist in the
project.

## Interchange schema

### Supported stored columns

| Canonical key | Required | Type / values | Semantics |
| --- | --- | --- | --- |
| `season` | optional | Season label (`2025`, `2025/26`, `2025-2026`, `25/26`) | When omitted, all rows target the active season, except rows of a workbook sheet whose name is a season (see [Multiple seasons](#multiple-seasons)). A year or a label of an existing season matches directly; a span such as `2025/26` is only parsed for projects whose seasons do not start on 1 January. |
| `location` | optional when unique | string (max 200) | Location name. If omitted and the target project has exactly one location, that location is used automatically. |
| `parcel` | optional | string (max 200) | Parcel/field name inside the location. Distinguishes beds with identical names across parcels. Blank parcel resolves a direct/unique bed under the location. |
| `bed` | yes (unless `bed_id` resolves) | string (max 200) | Bed name inside `location / parcel`. |
| `bed_id` | optional | integer | Internal bed ID emitted by exports. Used only when `source_project_id` matches the target project AND the bed belongs to that project. |
| `crop` | yes (unless `crop_id` resolves) | string (max 200) | Visible crop name (localized/common name or crop synonym, case-insensitive). |
| `variety` | optional | string (max 200) | Optional cultivar/variety name, matched case-insensitively together with `crop`. |
| `crop_id` | optional | integer | Internal crop ID emitted by exports. Strictly project-scoped (`source_project_id == target_project.id`). |
| `planning_type` | optional | `single_cycle`, `perennial` (or localized label in spreadsheets) | The plan's stored [planning type](data-model.md#planning-type-2395). Exports write it for every plan. The file reader turns the localized labels (*Satzkultur*, *Single-cycle crop*, ...) into the codes; the backend accepts only the codes and reports anything else as `invalid_planning_type`. Blank takes the matched crop's effective default. API tokens may set it on created rows but never change it on existing plans. |
| `cultivation_type` | optional | `direct_sowing`, `pre_cultivation`, `purchased_transplant` (or localized label) | Defaults to the matched crop's default cultivation type when blank. The accepted values are `CULTIVATION_TYPES` in `farm/services/planting_plan_import/limits.py`. |
| `growing_method` | optional | string (max 200) | Name of one of the matched crop's [growing methods](growing-methods.md#planting-plans) (a Sorte offers its Kultur's), compared ignoring case and spaces. Exports write the plan's method name. An unknown name is `unknown_growing_method`; an explicit `cultivation_type` the method does not fit is `growing_method_cultivation_type_mismatch`. A blank or unfitting cultivation type takes the method's. Durations and windows of the method apply to the estimated harvest dates. Blank plans without a method. |
| `planned_planting_date` | conditional | ISO `YYYY-MM-DD`, `DD.MM.YYYY`, `DD/MM/YYYY` (day first), or spreadsheet date | Planned sowing/planting date. Every row is expected to carry at least one of `planned_planting_date` or `actual_planting_date`; the importer does not reject a row without either (it is stored without dates). |
| `planned_harvest_start` | optional | date | Planned harvest start date. |
| `planned_harvest_end` | optional | date | Planned harvest end date (`>= planned_harvest_start`). |
| `area_usage_sqm` | optional | positive decimal (`m²`) | Allocated bed area. In browser/file imports, defaults to the bed's full area on the plan's date when neither `area_usage_sqm` nor `bed_share` is provided (and the existing bed capacity check applies to that area); if the bed has no known area, the row stays importable without an area and the preview reports `bed_area_unknown`. Rows without a bed keep no area, and API tokens / MCP connections still require `area_usage_sqm` or `bed_share`. |
| `bed_share` | optional | fraction `0 < x <= 1`, percentage (`50%`) or ratio (`1/2`) | Share of the bed area. Used to compute `area_usage_sqm` when it is absent; if both are provided they are checked for consistency against the bed area. |
| `actual_planting_date` | conditional | date | Actual recorded sowing/planting date. JSON rows may also carry `actual_sowing_date` and `actual_transplanting_date`; the one matching the cultivation type is used when `actual_planting_date` is absent. |
| `actual_harvest_start` | optional | date | Actual harvest start date. |
| `actual_harvest_end` | optional | date | Actual harvest end date (`>= actual_harvest_start`). |
| `notes` | optional | free text (multiline preserved) | Plan notes. Formula-like spreadsheet cells starting with `=`, `+`, `-`, `@` are rejected on import. |

Derived values (such as propagation sowing date, estimated yield, plant count,
or harvest forecast) are not imported; the backend recomputes them from crop
parameters and dates.

## Project-scoped reference matching and resolution

All lookups are strictly scoped to the active target project (`request.user`
must hold write access to that project):

- **Crop matching:** matches visible crop name + optional variety
  case-insensitively, then crop synonyms (`CropSpecies.search_names()`).
  Internal `crop_id` is honored only for same-project roundtrips and never
  attaches to another project's crop.
- **Bed matching:** resolves the hierarchy path `location / parcel / bed`,
  keeping identical bed names under different parcels distinct. When `location`
  is blank and the project has exactly one location, that sole location is used
  as fallback.
- **No silent first-match:** when a crop or bed reference is unknown or
  matches multiple candidates, the preview lists the reference with the affected
  row numbers so the user explicitly chooses a target in the preview or skips
  those rows. Each choice is keyed by source value and reused across every row
  sharing that source value.

### Open assignments

A row whose only errors are `unknown_crop`, `ambiguous_crop`, `unknown_bed` or
`ambiguous_bed` is not faulty but open (`assignment_open: true`, #2939). The
preview counts it as "assignment open" in the summary
(`summary.open_assignment_rows`) and per season (`open_assignment_count`), and
leaves it out of the error list, which the dialog resolves above. For API
compatibility such a row keeps `status: "error"`, and `summary.error` and
`error_count` still include it. A row with an open assignment and another error
is an error row, and the list shows only that other error. Messages that only
follow from the missing assignment are not raised: a bed share on a bed still to
be chosen is checked once the bed is assigned. Open rows are never imported.

## Multiple seasons

- When no `season` column is supplied, all rows belong to the active season.
- When `season` values are present, rows are grouped per season in chronological
  (oldest-first) order in the preview.
- In an ODS or XLSX workbook without a season column, a sheet whose name is a
  season (`2025`, `2025/26`, `2025-2026`, `25/26`; see `SEASON_SHEET_NAME_RE` in
  `plantingPlanExchange.ts`) supplies the season of its rows. Sheets with any
  other name go to the active season. CSV and JSON have no sheets and use the
  `season` column.
- Missing seasons are computed from the project's `SeasonPattern` and listed in
  the preview. They are created **only** when the user explicitly confirms
  season creation (`confirm_create_seasons: true`). Without confirmation,
  `apply` refuses with HTTP 409 (`missing_seasons_unconfirmed`).
- The import dialog recommends importing **oldest season first** so crop
  rotation and bed occupancy checks see earlier seasons.

## Actual dates in the future

An `actual_*` date that lies in the future fails its row with
`actual_date_in_future` (`date`) in preview and apply, under the rule in
[existing plantings](./seasons-architecture.md#existing-plantings-before-the-first-season-2700):
later than today at UTC+14.

## History rows vs. current/future plans

A row is classified as a **history row** when any of the following holds
(`_resolve_dates_and_history` in `resolution.py`). The classification is
automatic; there is no per-season or per-row choice:

1. Its target season has already ended (`season.end_date < today`), or
2. The row carries only actual dates (an actual date set,
   `planned_planting_date` empty), or
3. The planting date and the harvest end both lie in the past (`< today`).
   The harvest end is the given actual or planned end, otherwise the end
   estimated from the crop's growth and harvest duration (falling back to the
   harvest start, then the planting date).

History rows follow the same operational contract agreed for perennial
onboarding (#1641):

- Stored as actual-only records (`planting_date = None`, planned harvest dates
  empty, the planned dates converted to the actual date fields: sowing or
  transplanting by cultivation type, harvest start and end) with `operational_start_date` and `operational_harvest_*`
  computed so rotation, bed occupancy, and Gantt views include them.
- A planned harvest date of such a row that still lies in the future is not
  recorded as actual; the preview warns with `future_harvest_date_not_recorded`.
- Generate **zero open tasks**.
- Generate **zero seed demand** and **zero young-plant demand**
  (`actual_only_history_q()` exclusion in `seed_demand.py` and
  `young_plant_demand.py`).
- Crop rotation and bed capacity findings are shown as non-blocking
  **information** (`infos`) in the preview and never block importing history
  rows.
- A perennial gets the clearing date the table proposes: its actual field
  establishment plus the crop's standing time (`_history_clearing_date` in
  `apply.py`). Without a standing time the clearing date stays empty and the
  plan asks for it (see below); the import never invents one.

### Plantings established before the first season (#2700)

An actual-only row whose actual field establishment lies **before its season**
is not rejected with `date_outside_season`. Once every row's season is known,
`_assign_rows_before_first_season` in `resolution.py` places it in the **first
recorded season**: the earliest of the project's seasons and the seasons that
valid rows of the same import create (and the user confirms). The row keeps its
true establishment date and no planned date, so it becomes the same plan as one
entered in the table's Actual or Combined view (see
[existing plantings](./seasons-architecture.md#existing-plantings-before-the-first-season-2700)).
No historical season is proposed or created for such a row; a season named
explicitly in the row that contains the establishment date is still used as
named.

The assignment is never silent: the row carries the info `assigned_first_season`
(`date`, `season`), and the preview's `first_season_assignment` (`season`,
`row_count`, `standing_time_expired_count`) shows an info notice in the import
preview. When the proposed clearing date of a perennial (establishment plus
standing time) does not reach past the start of that season, the row also
carries `standing_time_expired` (`date`): the imported plan keeps that proposal
and asks for a revised clearing date through the existing editing controls.

An actual-only row whose establishment lies after the first season's start but
before its own season, and every row with a **planned** planting date outside
its season, still fail with `date_outside_season`. API tokens and MCP
connections keep refusing actual dates (`credential_rules.py`).

### Where history dates are visible

Because a history row has no planned dates, the Planting Plans table shows its
dates only in the **Actual** and **Combined** ("Actual or planned") date views
(#2371: Planned mode shows planned dates only; no actual date is ever displayed
as a planned one). To avoid a bare empty cell, a date cell in **Planned** mode
that has no planned date but an actual date for the same activity
(`hasOnlyActualDate` in `plantingPlanActualDates.ts`) renders `ActualOnlyPlanDateCell`:
the neutral hint underline of the existing date comparison tooltip, a visually
hidden "Actual date recorded" label for screen readers, and the comparison
tooltip (planned: no date, actual: date) plus one line naming the views that
show the date. It opens on hover, on cell focus and by long press on touch.
Editing targets are unchanged: Planned mode still edits the planned date. A
cell with neither date, or with a planned date, is unchanged. The phone plan
card lists the actual date, labelled as actual, when it has no planned date.
In the import preview, each season row shows how many of its new rows are
history (`history_count`, `plantingPlans:import.seasonRowCountsWithHistory`),
and a tooltip on the history term states that history rows create no open tasks
and no seed or young-plant demand
(`plantingPlans:import.seasonRowHistoryTooltip`).

For current and future seasons, normal save checks apply: bed capacity
overflows and out-of-season dates block only their own row (leaving valid rows
importable), while rotation conflicts surface as non-blocking warnings.

## Create-only duplicate handling

Import is create-only. A row is considered a duplicate when an existing plan
(or an earlier row in the same file) in the same season already has the same
`(season, crop, bed, planting_date)` where `planting_date` is the planned or
actual planting date. Duplicates are skipped and reported in the preview.

## Atomic execution, scale, and history undo

- The endpoints are `POST /api/planting-plan-imports/preview/` and
  `POST /api/planting-plan-imports/apply/`. Browser sessions use them for the
  full file import; `write` API tokens and MCP connections reach them under the
  narrower contract described in
  [API tokens and MCP connections](#api-tokens-and-mcp-connections-2695).
- The backend revalidates the payload immediately before committing inside a
  single atomic transaction (`execute_import_request`,
  `source="planting_plan_import"`).
- One import counts as **one write request** against user write throttles and
  uses bulk prefetching and `bulk_create` (plans, tasks, and `EntityRevision`
  records) so onboarding files of up to 2,000+ rows across four seasons import
  in a single request.
- Every confirmed import creates a single `BatchOperation` in the project
  version history. Reverting that batch removes **all imported planting plans,
  their generated tasks, and any seasons created by the import** in one step,
  while guarding against deleting a created season if external plans or edits
  were added to it afterwards.

## API tokens and MCP connections (#2695)

`write` and `delete` API tokens and MCP connections create **planned**
planting plans through the same preview and apply endpoints (MCP tools
`preview_planting_plans` and `create_planting_plans`). `read` credentials get
403 on both; they can still call the read-only checks the app uses while
planning: `GET /api/planting-plans/bed-suggestions/` (`suggest_beds`),
`GET /api/planting-plans/rotation-check/` (`check_crop_rotation`) and
`GET /api/planting-plans/timing-window-check/` (`check_timing_windows`).
They change a planned plan through `PATCH /api/planting-plans/{id}/`
(`update_planting_plan`, see [Changing a plan](#changing-a-plan) below).
Creating a single plan (`POST /api/planting-plans/`), `PUT`, deleting plans
(also with `delete` scope) and the remaining-area endpoint stay session-only.

The token contract is enforced on the server, in
`farm/services/planting_plan_import/credential_rules.py` and the import views,
and never changes what a browser session may import:

- **At most 50 rows per call** (`CREDENTIAL_MAX_PLANS`), refused as a whole
  with `planting_plan_import_too_large` above that. Writes draw on the owner's
  shared write budget like any other token write.
- **Existing seasons only.** `confirm_create_seasons` is refused with
  `planting_plan_import_seasons_not_allowed`, a row in a date range without a
  season is a `season_not_found` row error, and an `X-Season-Id` (MCP
  `season_id`) of another project is refused. The messages name the next step
  (`list_seasons`, or creating the season in the app).
- **Planned plans only.** Every row needs a crop, a bed (`bed_id` or a bed
  path), a planned planting date and `area_usage_sqm` (or `bed_share`), so the
  bed capacity check always runs. Actual dates, history rows,
  `rotation_conflict_accepted` and any key outside the documented row fields
  are row errors, not silently ignored.
- **Bound project only.** Crop and bed IDs resolve only in the token's
  project; `source_project_id` is ignored and an `expected_project_id` or
  `X-Project-Id` of another project is refused. Unknown or ambiguous names
  return their candidates (`resolution_items`) and the row is created only
  after the caller picks one through `resolutions`.
- **Bed capacity blocks; rotation and timing inform.** Capacity is checked in
  the call and against saved plans, again under the project lock on apply, and
  once more by the planting-plan save rule after writing; a shortage on any
  row rolls the whole call back (`bed_capacity_exceeded`, with `row_index` and
  the free area). Crop-rotation findings (`rotation_conflict`) and timing
  windows the date falls outside of (`timing_window_outside`) are returned as
  row warnings and never block.
- **Retries never duplicate.** `request_id` (a UUID) is required on apply.
  Sending the same `request_id` with the same rows returns the first result
  without writing again; the same `request_id` with other rows is refused
  (`crop_import_operation_unavailable`). A fresh `request_id` for rows that
  were already created reports them as duplicates. When another change holds
  the project lock the call returns the retryable `layout_allocation_busy`;
  nothing was saved, so the same `request_id` can be sent again.
- **Outcome per row.** The apply result lists every row with its status and,
  for created rows, the new `planting_plan_id`, plus any unresolved
  references.

Every successful call is one `BatchOperation` in the project history, undone
in one step like a file import. The batch context records the connection as
`origin` (`{"kind": "api_token" | "mcp_connection", "name": ...}`: the token
name or the MCP client name), and the history list exposes it as
`actor_origin`, so the entry reads "Martin via Planungsskript" in the app. No
model field was added for this.

### Changing a plan

`write` and `delete` tokens and MCP connections change a planned plan with
`PATCH /api/planting-plans/{id}/` (MCP `update_planting_plan`). The rules live in
`farm/planning/credential_updates.py` and `PlantingPlanViewSet`; a browser
session's PATCH is unchanged.

- **Allowlisted fields only:** `bed`, `planting_date`,
  `planned_harvest_start_date`, `planned_harvest_end_date`, `cultivation_type`,
  `growing_method` (an id of one of the crop's methods, or null; validated as in
  the app, see [growing methods](growing-methods.md#cultivation-type-of-a-plan)),
  `area_usage_sqm` and `notes`. Any other key is refused with 400, never
  ignored: `rotation_conflict_accepted_not_allowed`, `actual_dates_not_allowed`
  or `field_not_allowed`, each with `fields` and a message naming the next step.
  The bed, planting date and area cannot be cleared.
- **Optimistic version check.** `expected_updated_at` (the plan's `updated_at`
  as last read) is required. If the plan changed since, the call returns 409
  `planting_plan_changed` with the plan's current state in `current` and saves
  nothing; resending with `current.updated_at` applies the change.
- **Plans decided in the app.** A plan with recorded work (actual dates,
  harvests, crop losses), individual plants, a drawn layout or a direct
  placement on a parcel or location returns 409
  `planting_plan_changed_in_app_only` with `reason` (`recorded_work`,
  `individual`, `layout`). The area of a plan with explicit rows follows its
  rows (`area_follows_rows`); its other fields can change.
- **A layout in a bed moves with its plan (#3505).** A request that changes only
  `bed` (with or without `notes`) is accepted for such a plan without recorded
  work if the unchanged layout fits at the same position in the new bed and is
  free there. Otherwise nothing is saved, and the 409
  `planting_plan_changed_in_app_only` (`reason` `layout`) carries
  `placement_code`: `layout_move_bed_too_small`, `layout_move_bed_unmeasured` or
  `layout_move_position_occupied`. A token cannot confirm removing a placement
  (`allow_placement_removal` is refused with `field_not_allowed`).
- **Bed capacity blocks; rotation and timing inform.** The bed's free area is
  always enforced, as `check_bed_area` does for the Crop Calendar, and checked
  again on the saved row before the commit; a shortage returns 409
  `bed_capacity_exceeded` with `capacity` and saves nothing. The response is
  the plan as `get_planting_plan` returns it, with `rotation_status`,
  `rotation_findings`, `companion_findings` and `timing_window_findings`. A
  move resets an accepted rotation conflict as it does in the app; accepting
  one again is decided in the app.
- **Bound project only.** Plans and beds of other projects are not found or
  refused; a `read` credential gets 403. A busy project lock returns the
  retryable `layout_allocation_busy`. Writes draw on the owner's write budget.

Each successful change is one `crop_import` group with
`source="planting_plan_update"` and the connection `origin`, recorded by
`execute_import_request` like a token create. The app shows it as
"Planting plan changed" by "<actor> via <connection>" and offers "Undo only this
change", the checked selective undo of import groups: it restores the plan and
its generated tasks and is refused if the plan was edited later. Like every
import group it writes a project checkpoint before and after the change, so
each token update costs two snapshots of the project in the history.
