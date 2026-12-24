# Security review — write endpoints and direct API calls (2026-12-24, #1252)

A targeted Claude sweep of every endpoint that creates, changes or deletes
data, plus the project- and season-scoped reads, under one assumption: the
frontend cannot be trusted. A signed-in member with a valid session, CSRF
token or API token can send any body, header or id the UI would never send.

- **Reviewed commit:** `aecb342e6cfdc4e46fc73edd0f9666e4632b38b1` (main, 2026-12-24). F1–F6 are fixed in
  #3002, which added this document; O1–O4 were decided by the coordinator on
  2026-12-24 and fixed in the follow-up PR for #1252 (#3006), including the
  findings of its independent review at `c1fb3ad` (M1, L1–L5, recorded under
  O1, O2 and O4 and in "Not covered").
- **Tool:** Claude. The previous full reviews were Codex
  ([2026-09-07](security-review-2026-09-07-codex.md)) and the tenant-boundary
  cross-review in the frozen [log](security-review-log.md) (Claude,
  2026-09-07). This sweep builds on them: it re-checks their tenant fixes
  dynamically and concentrates on what was added since `fec31e5` (crop
  rotation and companions, timing windows, growing methods, harvests and
  crop losses, task templates, parcel rotation, graphical placement, plan and
  growing-area imports, change packages and moderator tokens, MCP).
- **Out of scope:** the removed browser agent login (#1191, gone since
  `aecb342`), Django admin, the `ops` repository and deployed infrastructure.

## Method

1. **Inventory.** A shell script walked `get_resolver()` and listed every
   route with its view, HTTP methods, permission classes, queryset source and
   serializer: 261 distinct write routes (without the legacy `/cultures/`
   and `/openfarmplanner/` duplicates and the admin redirects) on 41
   viewsets and 75 API views. A second script listed, for every serializer,
   the writable relational fields with their querysets and every writable
   field named like a system field (`project`, `owner`, `created_by`,
   `status`, timestamps, publish markers, `deleted_at`, …). WebSocket
   consumers accept only `ping`; MCP tools resolve to the same REST views
   (`farm/mcp/dispatcher.py`), so the REST results apply to them.
2. **Probes.** `APIClient` probes against the test settings, with two
   projects and a full object graph each (location, parcel, bed, crop,
   supplier, season, plan, task, seed package, supplier offer, task template,
   companion, harvest, crop loss, media file, growing method, rotation
   group):
   - every detail route and detail action on the other project's objects
     with the own project header (GET, PATCH, DELETE, POST actions);
   - the other project's id in `X-Project-Id` and `X-Season-Id`;
   - 45 create and update bodies carrying the other project's foreign keys;
   - read-only and system fields in bodies;
   - 75 out-of-range, oversized and rule-violating values;
   - 40 crop-library moderation, species, plant-health and moderator-role
     actions as an ordinary signed-in user;
   - write-scope API tokens against delete-only actions.
3. Every candidate was traced to its code path before it counted as a
   finding; each fix has an `APIClient` regression test that asserts the
   refusal and unchanged data.

## Matrix summary

| Check (#1252) | Result |
|---|---|
| Tenant isolation: project header, season header, querysets | Holds. Foreign project header: `403`; foreign season header: empty list; every foreign detail object and detail action: `404`. `ProjectScopedMixin` filters every model viewset; API views resolve `get_active_project_or_400` and filter by it; token and MCP projects come from the credential. |
| Tenant isolation: foreign keys in bodies | Holds for all 45 probes (fields, beds, bulk beds, plans with crop/bed/parcel/site/season/growing method, tasks with plan/field/assignee, seed packages, supplier offers, task templates, companions, harvests and allocations, crop losses, rotation groups, crop media and suppliers, season copy sources, bulk and id-list actions). Refused as `project_mismatch` or `does_not_exist`; no foreign content comes back. `project_mismatch` tells a foreign id from a missing one, an accepted existence signal (see below). |
| Field-level trust, mass assignment | `project`, `created_by`, `status` of library objects and timestamps are read-only everywhere. **Fixed:** crop `deleted_at` and `source_public_crop`, discussion comment `parent` (F1, F2, F6), crop link-state markers (O1). |
| Value validation and business rules | Season dates and overlap, plan date within season, harvest before planting, spacing, choices, URL schemes, crop numbers: hold. **Fixed:** negative plan area and quantity, non-positive seed package size, negative offer price, unbounded crop durations (F3–F5), recorded harvest before planting, zero plan amounts, text length limits, library value ranges (O2–O4). |
| Crop library object permissions | Holds. All 40 moderator-only actions refuse an ordinary user (`403`/`404`); entry edits by such a user queue as change proposals. Trust levels, moderator tokens and packages were reviewed per PR (decisions #2751, #2761, #2762, #2931) and not re-derived here. |
| No reliance on the frontend | Holds apart from the fixed findings; F1, F2 and F6 were reachable only by sending values the UI never sends. |

## Findings

### F1 — `FIXED` — Write-scope token soft-deleted crops through PATCH (medium)

`CropSerializer` left `deleted_at` writable. `PATCH /api/crops/<id>/` with
`deleted_at` soft-deleted a crop without the delete flow, and a project API
token or MCP connection with `write` scope reached it through
`partial_update`/`update` (`update_crop`, `replace_crop`), although `destroy`
and `undelete` require the `delete` scope. Spreadsheet and agent crop
imports passed it through the same serializer.

Fix: `deleted_at` is read-only (`farm/crops/serializers/crops.py:687`);
delete and undelete stay the only ways to change it. Tests:
`ApiTokenScopeTests.test_write_token_cannot_soft_delete_through_a_patch`,
`CropWriteBoundaryTest.test_deleted_at_is_read_only`.

### F2 — `FIXED` — Crop source link exposed unpublished library entries (low)

`source_public_crop` accepted any library entry id. Linking a crop to a draft
(a pending first publication), withdrawn or removed entry of another user
returned that entry's title and status in the crop response, and the link
could be stored. Related to #3000, which reports an existence oracle in the
public-sync preview.

Fix: the field accepts published entries, the crop's current link and
entries the project already links to (a first variety's general crop copies
its link); any other id reads as nonexistent (`does_not_exist`, the same
answer as for a missing id) (`farm/crops/serializers/crops.py:697`). The
library picker offers only published entries, so the form is unchanged.
Tests: three `CropWriteBoundaryTest` cases.

### F3 — `FIXED` — Negative planting-plan area and quantity (low)

`area_usage_sqm` and `quantity` accepted negative values on the browser
path (the token contract already required `≥ 0.01` m²). A negative area
frees bed capacity it never used. Fix: both have a minimum of 0, raised to
the token contract by O2 (`farm/planning/serializers.py:1043`); a stored
value the request repeats unchanged still passes, because the plan form saves
the whole record with `PUT`. Tests:
`PlantingPlanApiTest.test_negative_or_zero_area_and_quantity_are_rejected`,
`…test_a_stored_negative_area_or_quantity_may_be_repeated`.

### F4 — `FIXED` — Seed package size ≤ 0 and negative offer price (low)

`POST`/`PATCH /api/seed-packages/` accepted a size of `0` or below, although
the same packages nested in a crop write are refused (`size_value must be >
0`); `price` on supplier offers accepted negative amounts, although package
prices are non-negative (`farm/common/offer_pricing.py`). Fix:
`farm/crops/serializers/seed_packages.py:33`,
`farm/crops/serializers/suppliers.py:222`; a stored legacy size or price the
request repeats unchanged still passes. Tests:
`CropWriteBoundaryTest.test_seed_package_size_must_be_positive`,
`…test_a_stored_seed_package_size_may_be_repeated`,
`CropSupplierDataApiTest.test_negative_price_is_rejected_but_a_stored_one_may_be_repeated`.

### F5 — `FIXED` — Unbounded crop durations caused a server error (low)

A crop duration of a billion days passed validation and the plan date
calculation then raised `OverflowError` (HTTP 500). Fix: growth,
harvest and propagation durations are capped at 3650 days, the existing
limit of growing methods (`MAX_GROWING_METHOD_DAYS`); a stored larger value
the request repeats unchanged still passes
(`farm/crops/serializers/crops.py:693`, shared rule `keep_stored_values` in
`farm/common/serializer_fields.py`). Tests:
`CropWriteBoundaryTest.test_durations_beyond_ten_years_are_rejected` and
`…test_a_stored_duration_beyond_the_limit_may_be_repeated`.

### F6 — `FIXED` — Editing a discussion comment could move it (low)

The comment edit (`PATCH …/discussion-comments/<id>/`) checked the author
but accepted `parent`, so a comment could be hung under a comment of
another topic or entry, or into a two-comment cycle that hides both from
the thread. Creating a reply already checks that the parent belongs to the
topic. Fix: `parent` is read-only on edit
(`farm/crops/serializers/public.py:1122`). Test:
`test_comment_edit_cannot_move_the_reply_under_another_comment`.

### O1 — `FIXED` — Crop link-state markers were client-writable (low)

`source_public_version`, `rejected_public_version`, `is_modified_from_source`
and `origin_type` were writable on crops. The create-from-library form sent
them, and they changed only the own project's update and sync state; the
library itself was not affected.

Coordinator decision 2026-12-24: the server derives them. All four are
read-only for clients. When a crop create or update sets or changes
`source_public_crop`, `derive_written_link_markers`
(`farm/services/public_crops.py:2428`) applies the baseline of a sync link:
`origin_type` imported, `source_public_version` the entry's version,
`is_modified_from_source` from the sync comparison
(`_public_crop_sync_changes`) and no rejected version. It runs after the
row is saved and writes the markers past `Crop._flag_source_divergence`,
as the link service does, so a relink whose values equal the new entry is
not "modified" (review finding L1), then records the revision. Removing the
link clears the version and the rejected version like the unlink service;
provenance stays.
`rejected_public_version` is otherwise set only by the sync and link
services. Accepted consequence: a library draft edited before saving now
shows as "modified" (release note `1252-library-draft-local-changes`).
Tests: `CropLibraryMarkerDerivationTest` (five cases, including
`test_relinking_to_an_equal_entry_is_not_modified`).

### O2 — `FIXED` — Planting-plan date order and zero amounts

The browser path stored a recorded harvest start (`actual_harvest_start_date`)
before the planting date, and an area or quantity of `0`. A clearing date was
already checked: perennial plans and plans with a stored clearing date refuse
one before planting (`clearing_before_planting`), and a single-cycle plan
without one drops the value (`200`, nothing stored).

Coordinator decision 2026-12-24:

- A recorded harvest start or end before the crop is on its bed is refused
  as the field error `actual_harvest_before_planting`
  (`farm/planning/serializers.py:1163`). "On its bed" is the occupancy start
  the harvest action already uses (`harvest_occupancy_start` in
  `farm/services/actual_harvest.py`): the earliest of planting, recorded
  sowing and recorded transplanting date, so the plain edit and the harvest
  action agree. The frontend shows it at the date as "Enter a date while the
  crop occupies the bed."
- The rule holds on every write (review finding L3): a `PATCH` or `PUT` that
  changes the planting, recorded sowing or recorded transplanting date so
  that a stored recorded harvest falls before the occupancy start is refused
  on each changed date as `occupancy_after_recorded_harvest` ("Enter a date
  on or before the recorded harvest."). The recorded-dates edit is the same
  serializer path; the harvest action uses the same `harvest_occupancy_start`.
- Area and quantity of `0` are refused, as on the token path: area at least
  0.01 m², quantity at least 1; null stays allowed
  (`farm/planning/serializers.py:1047`). The plan table already refuses a
  zero area input (`area_input_positive`), and individual-plant plans send
  null. The plan import and the token import refuse an area or bed share
  that rounds below 0.01 m² with the same rule and code (`min_value`, limit
  `0.01`, `MIN_AREA_USAGE_SQM` in `planting_plan_import/limits.py`) instead
  of storing `0.00` (review finding L2).
- A stored value the request repeats unchanged still passes, so a row that is
  already inconsistent stays editable while its dates stay as they are.

Tests: `PlantingPlanApiTest.test_negative_or_zero_area_and_quantity_are_rejected`,
`…test_a_stored_zero_area_or_quantity_may_be_repeated`,
`…test_a_recorded_harvest_before_planting_is_rejected`,
`…test_a_stored_harvest_before_planting_may_be_repeated`,
`…test_a_date_moved_past_a_stored_recorded_harvest_is_rejected`,
`…test_an_already_inconsistent_row_stays_editable_without_moving_its_dates`,
`PlantingPlanImportTests.test_area_that_rounds_below_the_smallest_stored_area_is_refused`
and `…test_bed_share_that_rounds_below_the_smallest_stored_area_is_refused`.

### O3 — `FIXED` — Long free texts had no length limit (low)

Notes and descriptions of locations, parcels, beds, plans, crops, tasks and
projects accepted 300 KB and more (`TextField` without `max_length`); only
the 10 MB request limit (`DATA_UPLOAD_MAX_MEMORY_SIZE`) bounded them, while
harvest notes stop at 10,000 characters.

Coordinator decision 2026-12-24: Markdown `notes` stop at 50,000 characters
(`MAX_RICH_NOTES_LENGTH`), descriptions and short free texts at 10,000
(`MAX_FREE_TEXT_LENGTH`), both in `farm/common/serializer_fields.py:136`.
They apply as serializer `max_length`, so no migration: notes of locations,
parcels, beds, plans, crops and library entries; site texts (soil, wind,
water), location address and description, crop and library germination
pretreatment and pest notes, task, task template and project descriptions. A
stored longer text the request repeats unchanged still passes
(`KeepStoredValuesMixin`). Inputs get no `maxLength`, which would cut a
pasted text silently. The refusal names the field and the limit ("Please
enter at most 10000 characters."): in the notes drawer of the plan table,
the mobile plan list and the growing-area hierarchy, in the crop and
growing-area forms, and, checked before sending, in the task and task
template forms. Tests: `FreeTextLimitApiTest` (12 fields on 7 endpoints),
`PlantingPlanApiTest.test_notes_over_the_limit_are_rejected_and_stored_ones_may_be_repeated`.

### O4 — `FIXED` — Library entry edits had no value ranges (low)

`PublicCropUpdateSerializer` did not range-check durations, yields or
spacings: an edit with negative or out-of-range values was accepted as a
change proposal (`202`), and a project that imported or pulled such an entry
copied the value into its crop without the crop serializer's limits.

Coordinator decision 2026-12-24: the library uses the crop ranges
(`farm/crop_number_ranges.py`): durations 0–3650 days, yield and spacings at
least 0, and the O3 text limits. Library edits check them in
`PublicCropUpdateSerializer` (`farm/crops/serializers/public.py:672`), with
the repeat-unchanged rule. A new import (`_create_crop_from_public`) of an
older entry that still holds such a value is refused with a field error.

A field that holds an out-of-range library value is not pullable (review
finding M1, coordinator decision 2026-12-24): every pull — the single
update, the field-by-field sync and the bulk library update — skips that
field and keeps the project's value, while all other fields and crops still
pull (`library_pull_blocked_reason`, `farm/services/public_crops.py:2873`).
The copy stays "modified", because the field still differs. The previews
report it per field as `pull_blocked_reason: "library_value_out_of_range"`
(single update and sync preview `changes`, bulk preview group `changes`),
and the bulk result lists it per crop in `blocked_fields`. Before, one such
entry made the whole bulk preview answer `400` without naming the crop.

As a defensive guard, a date beyond the calendar reads as unknown instead of
raising `OverflowError`: the planned harvest dates
(`farm/models/planning.py:382`), the task event dates' propagation start
(`plan_event_dates` in `farm/services/tasks.py`) and the plan import's
harvest estimate (`_estimate_harvest_dates`), like the timing-window check
(review finding L4); nothing is clamped or stored. Tests:
`test_library_edit_refuses_out_of_range_values_and_keeps_the_entry`,
`test_library_edit_may_repeat_a_stored_out_of_range_value`,
`test_importing_an_out_of_range_entry_is_refused`,
`test_pulling_an_out_of_range_value_keeps_the_project_value_and_pulls_the_rest`,
`test_a_field_by_field_pull_skips_an_out_of_range_value`,
`BulkLibraryUpdateTests.test_one_out_of_range_entry_blocks_only_its_field`,
`PlantingPlanApiTest.test_an_unreachable_planned_harvest_date_is_unknown_not_an_error`,
`…test_a_propagation_start_before_the_calendar_is_unknown_not_an_error`,
`PlantingPlanImportTests.test_a_harvest_estimate_beyond_the_calendar_is_unknown_not_a_server_error`.

### Accepted — existence signal through ids (pre-existing)

Some answers tell an id of another project from a missing one, all predating
this review:

- the `project_mismatch` field errors, for example a plan's `crop`
  (`farm/planning/serializers.py`), `image_file_project_mismatch`
  (`farm/crops/serializers/crops.py`) and `crop_project_mismatch` on supplier
  offers (`farm/crops/serializers/suppliers.py`);
- the project member and invitation routes in `farm/projects/views.py`
  answer `403` for a foreign project and `404` for a missing one:
  `GET`, `PATCH` and `DELETE /api/projects/<id>/members/`,
  `GET /api/projects/<id>/invitations/` and
  `POST /api/projects/<id>/invitations/<invitation_id>/revoke/`. Creating an
  invitation answers `403` either way;
- a discussion reply whose `parent` belongs to another topic:
  `parent_comment_not_owned_by_topic`, versus `does_not_exist` for a missing
  comment (`farm/crops/views/public.py:1510-1518`). This is the same class as
  #3000.

They reveal that an id exists, never a name, status or other content, and
ids are sequential. A foreign `X-Project-Id` answers a uniform `403`.
Recorded as an accepted risk in the security decisions; new code answers
like a missing object.

### Not a finding

- Read-only fields in a body (`project`, `template`, timestamps, …) are
  ignored and the response shows the stored value, as DRF does; see the
  decision of 2026-12-24 in
  [security-automation.md](security-automation.md#security-decisions).
- A width or length of `0` on beds and parcels is deliberately allowed
  (`farm/structure/serializers.py`, "greater than or equal to 0").
- `rotation_break_years` has no upper bound; the rotation check uses plain
  integers and does not overflow.

## Not covered

- Crop library internals beyond the ordinary-user probe: the 4-case update
  model, `public_publish_blocked_reason`, trust-level transitions, moderator
  tokens and packages (reviewed per PR; decisions above).
- Spreadsheet, planting-plan and growing-area import payloads beyond their
  project filters, and the graphical-placement actions beyond their scoped
  lookups (`_lock_plan`, `_locked_scene`).
- Account endpoints (registration, login, e-mail change, deletion), MCP
  OAuth and project selection: covered by earlier reviews and #2748/#2752.
- The deferred operational scope of the earlier reviews (penetration test on
  a deployed stack, `ops`, CSP rollout).
- Two free texts outside the O3 limits, a follow-up candidate (review finding
  L5): `CropSupplierData.notes` (supplier offers of a crop) and
  `CropLoss.note` (recorded crop losses). Both are own-project texts.
  `CropSupplierData.notes` is bounded only by the request size limit;
  `CropLoss.note` already stops at 4,000 characters through its model
  `max_length`, outside the O3 limits and their repeat-unchanged rule.
