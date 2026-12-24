# Security review — write endpoints and direct API calls (2026-12-24, #1252)

A targeted Claude sweep of every endpoint that creates, changes or deletes
data, plus the project- and season-scoped reads, under one assumption: the
frontend cannot be trusted. A signed-in member with a valid session, CSRF
token or API token can send any body, header or id the UI would never send.

- **Reviewed commit:** `aecb342e6cfdc4e46fc73edd0f9666e4632b38b1` (main, 2026-12-24). The fixes are in the PR
  that adds this document.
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
| Field-level trust, mass assignment | `project`, `created_by`, `status` of library objects and timestamps are read-only everywhere. **Fixed:** crop `deleted_at` and `source_public_crop`, discussion comment `parent` (F1, F2, F6). **Open:** crop link-state markers (O1). |
| Value validation and business rules | Season dates and overlap, plan date within season, harvest before planting, spacing, choices, URL schemes, crop numbers: hold. **Fixed:** negative plan area and quantity, non-positive seed package size, negative offer price, unbounded crop durations (F3–F5). **Open:** recorded harvest start before planting, zero areas, text length limits, library value ranges (O2–O4). |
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

Fix: `deleted_at` is read-only (`farm/crops/serializers/crops.py:680`);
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
answer as for a missing id) (`farm/crops/serializers/crops.py:696`). The
library picker offers only published entries, so the form is unchanged.
Tests: three `CropWriteBoundaryTest` cases.

### F3 — `FIXED` — Negative planting-plan area and quantity (low)

`area_usage_sqm` and `quantity` accepted negative values on the browser
path (the token contract already required `≥ 0.01` m²). A negative area
frees bed capacity it never used. Fix: both have a minimum of 0
(`farm/planning/serializers.py:1034`); a stored negative value the request
repeats unchanged still passes, because the plan form saves the whole record
with `PUT`. Tests:
`PlantingPlanApiTest.test_negative_area_and_quantity_are_rejected`,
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
(`farm/crops/serializers/crops.py:685`, shared rule `keep_stored_values` in
`farm/common/serializer_fields.py`). Tests:
`CropWriteBoundaryTest.test_durations_beyond_ten_years_are_rejected` and
`…test_a_stored_duration_beyond_the_limit_may_be_repeated`.

### F6 — `FIXED` — Editing a discussion comment could move it (low)

The comment edit (`PATCH …/discussion-comments/<id>/`) checked the author
but accepted `parent`, so a comment could be hung under a comment of
another topic or entry, or into a two-comment cycle that hides both from
the thread. Creating a reply already checks that the parent belongs to the
topic. Fix: `parent` is read-only on edit
(`farm/crops/serializers/public.py:1105`). Test:
`test_comment_edit_cannot_move_the_reply_under_another_comment`.

### O1 — `OPEN` — Crop link-state markers are client-writable (low)

`source_public_version`, `rejected_public_version`, `is_modified_from_source`
and `origin_type` stay writable on crops. The create-from-library form sends
them, and they change only the own project's update and sync state; the
library itself is not affected (publishing an edit still queues a change
proposal). Whether the server should derive them is a design decision.

### O2 — `OPEN` — Planting-plan date order and zero amounts (unclear rules)

The browser path stores a recorded harvest start (`actual_harvest_start_date`)
before the planting date, and an area or quantity of `0`. Recorded actual
dates may legitimately deviate from the plan; the rules are not documented,
so they were not guessed. A clearing date is already checked: perennial plans
and plans with a stored clearing date refuse one before planting
(`clearing_before_planting`), and a single-cycle plan without one drops the
value (`200`, nothing stored).

### O3 — `OPEN` — Long free texts have no length limit (low)

Notes and descriptions of locations, parcels, beds, plans, crops, tasks and
projects accept 300 KB and more (`TextField` without `max_length`); only the
10 MB request limit (`DATA_UPLOAD_MAX_MEMORY_SIZE`) bounds them, while
harvest notes stop at 10,000 characters. The limit to choose is a product
decision.

### O4 — `OPEN` — Library entry edits have no value ranges (low)

`PublicCropUpdateSerializer` does not range-check durations, yields or
spacings: an edit with negative or out-of-range values is accepted as a
change proposal (`202`). Going live needs a moderator's approval or a
contributor whose edits apply directly. The finding also covers the library
import and sync path: a project that imports or pulls such an entry copies
the value into its crop without the crop serializer's limits, and an extreme
duration would then hit the F5 overflow in that project's planning. The
approval path was not exercised.

### Accepted — existence signal through ids (pre-existing)

Some answers tell an id of another project from a missing one, all predating
this review:

- the `project_mismatch` field errors, for example a plan's `crop`
  (`farm/planning/serializers.py`), `image_file_project_mismatch`
  (`farm/crops/serializers/crops.py`) and `crop_project_mismatch` on supplier
  offers (`farm/crops/serializers/suppliers.py`);
- `GET /api/projects/<id>/members/`: `403` for a foreign project, `404` for a
  missing one (`farm/projects/views.py`);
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
