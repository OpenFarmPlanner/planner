# Season-effective growing-area geometry

Decision record for [#916](https://github.com/OpenFarmPlanner/planner/issues/916), 2026-11-25. Location, parcel and bed IDs continue to identify physical growing areas. A durable geometry record describes what is known about an area from an effective date. A different physical area uses a new identity. Presentation coordinates stay global. Both List and the [Map design](growing-area-map-design.md) use the same history foundation before they write physical changes to a used area.

## Implementation status

Delivery of [#1634](https://github.com/OpenFarmPlanner/planner/issues/1634) follows the order below. This section records what is enabled now; the rest of this record remains the binding design.

**Phase 1: durable timeline and dated reads (implemented).**

- `GrowingAreaGeometryVersion` ([model](../backend/farm/models/geometry.py)) has exactly one owning location, parcel or bed and the project. It also stores `effective_from`, `state`, and the interval's parent: a location for parcel versions and a parcel for bed versions. Recorded `length_m`, `width_m` and `confirmed_area_sqm` are positive or null, with `measurement_basis` (`dimensions`, `declared_area` or `unknown`). The record also keeps `origin`, an optional `original_season` and a `revision` counter. Database constraints enforce one owner, the parent kind, positive measurements and one version per identity and date. Owner foreign keys cascade so that a permitted removal of an unused area takes its setup record with it. Parent foreign keys use `RESTRICT`, so an older parent of a moved child cannot be deleted while that history refers to it. Geographic boundaries, shape provenance, anchors and lineage edges arrive with the Map ([#1247](https://github.com/OpenFarmPlanner/planner/issues/1247)) and with split/merge work. Neither is enabled.
- Migration `0175_growing_area_geometry_version` records one `legacy_observation` per existing area, dated on the day the migration runs. It uses only the stored dimensions, area and parent. Both positive sides derive the area with the present rounding. A declared area counts only without both sides. Zero, absent or contradictory evidence is stored as `unknown` with null values, and the present rows stay unchanged. Earlier dates resolve as unknown, never as the current shape. Reversing the migration drops the table.
- A location, parcel or bed created while a season is selected (`X-Season-Id`) gets a `new_area` version from that season's start. Before it, the area is `not_yet_available`. Without a selected season nothing dates the creation, so the area starts as an observation from today and earlier dates stay unknown. Bulk bed creation and parcel duplication insert their first versions with one query.
- Writes outside the API (seeds, the demo, the Django admin) keep the timeline in step through the model save. A save that changes the present measurements or parent corrects the version the row mirrors; API writes follow phase 2 below. That version is the one in effect today, or the first scheduled one. The correction increments `revision` and keeps the interval. This matches the earlier present-measurement behavior. Names, notes, site conditions and schematic layout writes leave the timeline untouched and cost no query. Later scheduled versions are never changed by such a save. A full project restore writes the reconstructed timeline itself; see **Project restore** below.
- An import undo or a restore of a legacy version (below) may remove an area together with its own setup records (`legacy_observation`, `new_area`). A recorded `physical_change` or `retirement` blocks such a removal as protected history.
- `resolve_geometry(project, as_of, locations=…, fields=…, beds=…)` ([service](../backend/farm/services/growing_area_geometry.py)) resolves areas and their ancestors at one date in two queries per kind. It returns `status` (`active`, `retired`, `not_yet_available`, `unknown`), version ID, interval start, next boundary, parent and recorded measurements. `assignable` is true only when the area and every ancestor are active or unknown. Unknown history is not proof of unavailability, but its capacity is unknown, not zero. `geometry_view_date(season)` is the shared view date: today within the current season, otherwise the season's start.
- `GET /api/growing-area-geometry/` lists the project's areas at `?date=` or `?season=`. Without either it uses the selected season's view date or today. It is paginated and can be narrowed with `kind` and `ids`. `include_reference=true` adds the present measurements of unknown entries as a labeled display reference that is never used for calculations. `GET /api/growing-area-geometry/timeline/?kind=bed&id=42` lists one area's versions. Both endpoints only read, are project-scoped and are not published to API tokens yet. The existing location, parcel and bed endpoints keep returning the present measurements.

**Phase 2: shared preview/confirm writes (implemented).**

- `farm/services/geometry_changes.py` checks dated edits to measurements and parent. An area is used when a planting plan references it or one of its descendants, or when a task references a parcel or location. The normal measurement editor saves from the selected season. A separate **Correct measurements** action opens the editor for an existing version.
  - **Physical change from season** creates a `physical_change` version of the same identity at the selected season's start. The parent stays the same. A first legacy observation within that season or a first setup on its boundary can be superseded, preserving the original row's date and facts. An existing physical change on this boundary can be adjusted through the same checks and keeps its ID. Earlier unknown or unavailable intervals keep their status and a subsequent explicit version stays in effect from its own date. A genuinely later setup or a removal still blocks the change.
  - **Correction**: the named version and revision get new facts in place, keeping their interval. A parcel or location move of a used child is such a correction of its parent.
- **Checks.** The preview checks the affected interval up to the next version. Correcting a first legacy observation also checks the earlier plans, which keep using it. Blocking conflicts:
  - firm occupancy above the new area for plans assigned directly to it (the existing succession rules);
  - stem positions outside the new dimensions;
  - crop layouts placed on this bed, parcel or location outside its new width or length (`geometry_layouts_outside`);
  - used children whose dated areas no longer fit;
  - a missing parent;
  - for a physical change, actual sowing, transplanting, harvests, losses, executed tasks and plans that may already have started within the affected interval. Recorded use on descendants counts, even when scheduled dates put the plan in an earlier season. An earlier recorded planting can still occupy the area until a recorded harvest end for a non-perennial, a clearing date, or a total crop loss. The preview reports whether the block comes from planting plans or only from started/completed tasks (`physical_use`), and offers the first later season that passes the same checks, including capacity and layout, when there is one. When no later season passes, `later_season_block` distinguishes between no later season existing (`no_later_season`), continuing cultivation missing an end date (`continuing_cultivation`, flagging perennials so only the clearing date is requested), another check failing in a later season (`conflict`), or cultivation/tasks already started inside every later season (`later_season_used`).
  Warnings report unknown capacity, unused children that no longer fit and a later version that stays in force. Harvests, losses, actual dates and references are never changed. Areas and rows of plans change only when the grower accepts the offer below.
- **Shortening plans with their bed (#3357).** When a bed gets shorter and `geometry_capacity_exceeded` is the only conflict, the preview offers to shorten the plans in the same step. The rule lives in `farm/services/plan_shortening.py` (`shorten_plans`), the only place that may decide it. It looks at the checked interval:
  1. Numeric rows that no longer fit are shortened. Rows along the bed that are longer than the new bed get its length, with the same count and spacings; of rows across the bed the last ones are dropped. The occupied area follows the rows rule (#3177).
  2. If the plans still exceed the bed on some day, every plan that firmly occupies the bed on such a day keeps its share: area × new capacity ÷ old capacity. Rows shrink in the same proportion.
  All other plans stay as they are, for example a plan that covers half the bed alone later in the season. Shares are rounded down to 0.01 m² (0.01 ft² in beds measured in feet) against the exact `capacity_area` (#3303), so plans that filled the bed fill the shorter one without exceeding it, such as three plans of a third each in 0.75 × 18.3 m.
  An area entered on purpose (#3355) shrinks in proportion to its rows and stays marked. A plan whose rows would round up past its share stores the share and gets the same mark. An entered `quantity` is cleared with the changed area as in the plan table; `row_plant_count` drops to the number that still fits.
  - **No offer** when another conflict remains, the width or parent of the bed also changes, a plan placed in Graphic or without room for one plant would have to change, a plan that would change has started or has recorded work, or the shortened plans fail any of the normal checks. The conflict is then shown as before. Resizing a parcel in Graphic offers it for the beds that follow (#3364); resizing a bed there does not.
  - **Contract.** The preview's `plan_shortening` is null or `{plans, token}`. Each plan names its `area_sqm`, `row_count`, `row_length_m` and `plant_count` as `{old, new}`, or null when unchanged. The ordinary `token` stays null. Confirming with the offer's token recalculates the plans under the locks; if a new value differs from the signed ones, the answer is `geometry_preview_stale`. Plan values sent by a client are never read.
  - **History.** The bed and its plans are saved in one `geometry_change` batch, and the plans' task dates are synchronized as after a grower's edit. Undo restores both and keeps later edits to other fields, such as notes. It reports `geometry_undo_changed` when a shortened value, the bed or the period of a plan changed afterwards, and `geometry_undo_blocked` when the old areas no longer fit. Undoing the undo applies the shortening again through the same checks.
- **Beds follow the length of their parcel (#3358).** The rule lives in `farm/services/beds_follow_parcel.py` (`beds_following`, `ParcelLengthChange`), the only place that decides it. Graphic uses the same rule and also moves beds, [see below](#beds-in-graphic).

  | Bed | Parcel gets shorter | Parcel gets longer |
  | --- | --- | --- |
  | As long as the parcel | Gets the new length | Gets the new length |
  | Shorter than the parcel | Stays; gets the new length if it no longer fits | Stays |

  - **Same length** means a difference of at most 0.001524 m, half of 0.01 ft: a bed entered as 65.62 ft is as long as a parcel of 20 m. Only a change between two known, different lengths moves beds; entering a first length, clearing it or changing only the width does not.
  - **Period.** The rule applies to every active bed version inside the period in which the parcel's new length applies, so a length that a bed gets later within it follows as well. A bed version that started earlier is continued by a new one; where the parcel has a later version of its own, the beds return to their recorded facts.
  - **Beds that stay:** without both length and width, across the parcel (`runs_across_parcel`, or longer than the parcel was and within its width), retired or not yet available. When the parcel gets longer, a bed also stays if it would reach a crop placed on the parcel itself, and all beds stay if together they would exceed the parcel. Beds never block a longer parcel.
  - **Plans** follow through `shorten_plans` (#3357) for all shorter beds in one offer. If a plan on one bed cannot be shortened (started, recorded or placed in Graphic), or a layout would lie outside, the whole change is blocked, nothing is saved, and the conflicts name that bed (`bed_id`, `bed_name`). A parcel is never shortened around a longer bed. Recorded cultivation that still fits does not stop a correction; a change from a season keeps its `geometry_physical_use` protection.
  - **Total.** The containment and total-area checks use the new bed sizes, unrounded, so beds that fill a parcel still do at any length.
  - **Contract.** The preview and the receipt carry `bed_lengths`: null or `{count, previous_length_m, length_m}`, with `previous_length_m` null when the beds had different lengths. The signed token covers the beds. A PATCH or PUT of an unused parcel that needs no preview saves parcel and beds in one batch and adds `bed_lengths` with its `batch_id` to the response. No endpoint reads bed values from the client.
  - **History.** Parcel, beds and plans are one `geometry_change` batch with one undo and redo. Undo answers `geometry_undo_changed` or `geometry_undo_blocked` when a bed or its plans changed afterwards.
  - **Only the beds back.** After a longer parcel, `POST /api/growing-area-geometry/reset-beds/` with `{batch_id, request_id}` returns the beds to their earlier length and keeps the parcel. It needs the same permission as the confirmation, is its own batch (`action: beds_reset`) with its own undo, replays the same request ID and is refused when the parcel, a bed or its plans no longer match. Undoing the original change afterwards restores only the parcel.
  - **Unchanged writers:** the growing-area import, duplicating a parcel and project restore write exactly the sizes they are given.
- <a id="beds-in-graphic"></a>**Beds in Graphic when the length of their parcel changes (#3364).** Handles, the sidebar and a correction give the same result. The lengths follow the rule above; `farm/services/bed_positions.py` (`bed_moves`) decides the positions.
  - **Place.** A saved position is an offset in the padded frame of the parcel, which depends on the parcel's size. Every bed with a saved position keeps its place in metres from the parcel's origin, so its offset is rewritten. When the edge or corner at the origin is dragged, the origin moves and the beds move with it, as before; direct crop placements do the same.
  - **Move before shortening.** In a shorter parcel, a bed that sticks out but is no longer than the parcel moves along the length, never across the width, to the nearest free place inside; of two equally near ones to the one closer to the origin. Free means no overlap with another bed at its new length, a crop layout or an individual plant placed directly on the parcel in the affected period. In a longer parcel only beds that get longer can move.
  - **Order.** Beds move one after another, the one nearest to the origin first, then by ID. Every other bed counts where it lies at that moment. No bed is pushed aside. Without a free place a bed keeps its position and length, and the existing layout notice names it.
  - **Not moved:** beds without both sides, beds across the parcel and beds without a saved position, which Graphic keeps arranging itself. A change of the width alone writes no bed and no position; a bed that then sticks out is named by the same notice. Saving in the list or details leaves positions alone, and so does a physical change for another season than the one shown.
  - **One position for all seasons.** Dated geometry holds lengths, not positions. An earlier season shown later therefore uses the moved position, as it does for the parcel itself.
  - **Preview.** `frontend/src/pages/graphicalParcelLength.ts` mirrors the rule to draw the result while dragging or typing, always from the saved state and without a request. `tests/fixtures/beds_follow_parcel.json` pins both sides. The preview knows the crops of the loaded season only; after saving, the server's result is shown.
  - **Contract.** The client sends no bed values. The positions are part of the preview's fingerprint, so a bed or crop placed in between makes the token stale. The batch stores them next to the parcel's own position. Undo and redo restore parcel, beds, positions and plans in one step, and answer `geometry_undo_changed` when the parcel or a bed moved afterwards.
  - **Message.** Graphic shows one message with the number of beds and the lengths. Its Undo is the same step as Ctrl/⌘ + Z, so the two never both apply. *Only the beds back* is not offered there: the change is one step of the Graphic history, which a separate reset of the beds would break.
- **Confirmation.** `POST /api/growing-area-geometry/preview/` returns old and new facts, the selected season summary, the effective date, affected plans (count and the first 20), descendants, `physical_use`, `later_season_block`, conflicts, warnings, `plan_shortening` and a ten-minute signed token. The token is bound to project, user, action, target version and revision, the proposed facts and a fingerprint of the timeline and the affected plans. `POST /api/growing-area-geometry/confirm/` with the token and a request ID rechecks everything under the project lock and row locks. A changed state returns `geometry_preview_stale`. The version, the present-row mirror (when the change is in effect today) and one `geometry_change` history batch are written in one transaction. The same request ID replays the receipt instead of writing twice. The receipt names its `batch_id`, so Graphic can offer exactly that change to Ctrl/⌘+Z through the checked revert (#1780).
- **Structure endpoints at the view date.** The location, parcel and bed endpoints return the measurements recorded for the selected season's view date plus a `geometry` block (`status`, `version_id`, `revision`, `effective_from`, `next_effective_from`, `measurement_basis`, `origin`, `reference`). Without recorded geometry for that date they keep the present values and set `reference: true`. A PATCH or PUT compares submitted measurements and parent with that dated version:
  - unchanged values are dropped, so a save in another season never overwrites the present row;
  - a new unused setup can be adjusted directly in its own season. Without a selected season, an unused area can be corrected directly as before.
  - other dated changes and all changes to used areas get `409 geometry_preview_required` with the previous and proposed facts and `correction_available` (true when an active recorded version exists at the view date).
  The frontend submits the checked preview and confirms it when the selected
  season is safe. Actual or uncertain cultivation, capacity and placement
  conflicts, and timeline conflicts explain what blocks the change. When
  started cultivation or executed tasks block an ordinary resize
  (`geometry_physical_use`, #2743), the dialog names the season and blocking
  plans (or tasks, without pointing to a plan), hides the save button in favor
  of **Close**, keeps **Check again**, explains the next step for a real change
  (choosing a valid later season, creating the next season, recording a missing
  harvest end or clearing date, or resolving a later-season conflict), and
  offers **Correct measurements** directly whenever a recorded active version
  and write permission are available—carrying the entered dimensions into the
  checked correction preview without auto-confirming and restoring the previous
  size in Graphic on cancel. When the same checks find a suitable later season,
  the grower can explicitly choose and confirm it. The page keeps its selected
  season, and a handle position from that season is discarded when measurements
  are saved for a later one.
  **Correct measurements** is also available in area menus and previews the
  retroactive interval before confirmation. A recorded area without dimensions
  can be corrected as an area. List, detail pages and Graphic share this
  workflow. Cancelling the dialog keeps the measurements and is not a failed
  save (#3459): the table says so at the row and returns the focus to the
  edited cell, and the phone sheet shows the same sentence as a notice.
  `isGeometryChangeCancelled` tells such a rejection from a real failure. The future Map uses the same semantics for measurements.
- **Undo.** The history entry's Undo calls `undo_geometry_change`. It removes a physical change, including restoring the applicability of its original setup, or restores corrected facts when current plans still fit the previous facts and no later edit relies on the change. Newly recorded or uncertain cultivation also protects a physical change from Undo. Otherwise the server reports `geometry_undo_changed` or `geometry_undo_blocked`.
- **Mirror and project restore.**
  - **Mirror refresh:** the present-row mirror always reflects the version in effect today. A physical change that comes into effect is copied onto the row at the project's next write request, with an internal revision.
  - **Project restore (#1981):** every version is part of the restorable project state (`growing_area_geometry_version`, ordered after seasons). Each write to a version, including bulk inserts, queryset updates and deletes, records an internal revision of that row before the operation's visible version, and complete checkpoints include the timeline. Restoring a version therefore reconstructs every season's geometry of every area, removes later versions, retirements and planning removals, and reinstates superseded setups, together with the plans, actual records and tasks that are reverted at the same time. The complete target is validated as a whole (owners, parents, one applicable version per area and date, positive measurements, assignments into areas the target removes); preview and execution share that check, and the present measurements follow the restored version in effect today. Ordinary measurement edits, removals and checked Undo keep their protections.
  - **Legacy versions:** a version whose baseline checkpoint predates #1981 has no complete geometry evidence. Its restore keeps the live timeline, may remove an area only with its own setup records and still refuses to rewrite a recorded physical change or retirement with `project_restore_geometry_conflict`. Before its next write, such a project records one hidden checkpoint with its timeline, so later versions restore completely.
- **Dated consumers.** Bed capacity and harvest-overlap checks read dated sizes ([bed occupancy](./bed-occupancy.md#errors-and-infos)). New stem positions must fit the present size and every scheduled later size.

**Phase 3: retirement, protection and dated consumers (implemented).**

- **Season-effective removal.** List, details and Graphic use the shared checked
  command. A dated `planning_removal` marker excludes the area and affected
  descendants from active planning. Cultivation details can still resolve the
  original geometry at the date of work, including a superseded setup at its
  actual observation date. Earlier unmeasured geometry stays unknown. A later
  explicit change, future creation or a former child's still-active parent
  relationship remains a chronology conflict.
- **Reviewing affected entries.** Keep entries is selected initially. Future
  ordinary plans keep their ID, crop, dates, quantity and area requirement
  when their bed is cleared. Pending tasks keep their plan link. Recorded or
  possibly established cultivation keeps its historical area. Positioned
  future plans and bed-only drafts need an explicit destination. Open the
  exact plan or task in its own season to make that change. A separate radio
  choice deletes displayed eligible plans and tasks, including the listed
  actuals, crop losses, harvest allocations and attachments. Harvest records
  keep their quantities. Earlier and inaccessible records prevent combined
  deletion. A conflict-free removal with no choices can still run immediately
  for a grower with checked Undo.
- Returning from an edit or changing the choice refreshes the preview. Commit
  checks the signed scope under the project lock and applies all changes in
  one batch. Undo checks the surviving assignments, records and geometry,
  restores original identities and rejects a conflicting later change.
- **Deletion.** Unused areas without recorded physical changes can be deleted. Direct removal of a protected area answers `409 area_in_use` and opens the same checked dialog as a removal in Graphic. The project keeps at least one location. Planting plans `RESTRICT` their bed, parcel and site (migration `0177_protect_used_growing_areas`). Deleting a whole project still cascades. In historical reconstruction, an older area deletion still removes its plans and a restore that removes a later parent replaces the plans beneath it from the target state.
- **Availability.** A plan's new or changed bed, parcel, site, date or season must be available on its planting date, or the season start for undated plans. Active and previously unmeasured areas are assignable when their ancestors are also assignable. Unavailable areas stay out of the selected season's bed picker. The List shows *No longer available* or *Not set up yet*, on the phone in the secondary line. List, detail and Graphic label present measurements as a reference when measurements for the chosen season are unknown.
- **Retained assignments of removed areas ([#2130](https://github.com/OpenFarmPlanner/planner/issues/2130)).** Planting-plan list and detail responses carry `historical_area`: the plan keeps its bed, parcel or site as recorded history while that area is removed from planning at the selected season's view date. The list answers it for a whole page with one extra query (`RemovedAreaIndex`, the same marker rule as `attribution_geometry`). The planting-plan List, its tooltip, the plan details and the phone card and form show the area's name with a localized *(removed)* suffix; a season in which the area is still available shows it normally. Only the plan's own retained area appears in its bed picker (a retained bed also in the phone form's bed list), once, marked as the current value and not selectable, above the active destinations. Removed areas never appear in results, search, filters or the pickers of other or new plans, and a duplicate starts without the removed bed. Opening, searching or cancelling the picker and unrelated edits keep the reference: the same bed is saved, never null. A reassignment that the existing checks allow ends the mark. Purely planned assignments cleared by the removal stay unassigned. Export and clipboard keep the plain area path.
- **Bed width on the plan date ([#2362](https://github.com/OpenFarmPlanner/planner/issues/2362)).** Planting-plan list and detail responses carry `bed_width_m`: the width of the plan's bed recorded on its planting date (the season's view date for undated plans), or null without a bed, for individual placements and for an unmeasured bed. The list answers it for a whole page with one extra query (`BedWidthIndex`, the same physical-version rule as `attribution_geometry`). A bed's `geometry` block on the location, parcel and bed endpoints also carries `width_history` (`effective_from`, `width_m` or null, under the same rule), so an open row can follow a changed bed or date before saving ([#3228](https://github.com/OpenFarmPlanner/planner/issues/3228)); it adds no query. The planting-plan List's optional *Beetmeter* column divides the plan's area by that width; see [coupled field pairs](./datagrid-architecture.md#coupled-field-pairs).
- **Season copy and parcel rotation.**
  - **Season copy:** a copied area plan whose bed is retired or not yet available on the copy's date keeps no bed and becomes a draft to assign; an individual placement on such a parent is not copied.
  - **Crop layouts (#1582, #3154):** a copy keeps its bed-relative layout unchanged when it stays in the source bed or rotates to another bed whose recorded width and length on the copy's date hold the whole layout (including all parts) without conflicting with other placed plans on that bed. A kept rotated layout also keeps its unscaled occupied area, rows and plant count, and bed capacity checks use that unscaled area. Otherwise (smaller or unmeasured target bed, conflicting layout, or no bed) it is copied unplaced and, when rotated, scaled as usual; a layout is never scaled or moved. The copy dialog's preview (`unplaced_layout_count`) counts placed plans copied without their placement; plans copied without a bed because parcel rotation has no target bed are reported separately.
  - **Parcel rotation:** sizes come from each side's own date (the source bed when the plan grew there, the target bed when the copy occupies it). An unavailable target bed is reported as `bed_unavailable`. Groups with unequal bed counts map beds in configured order; excess source beds copy area plans without a bed (unscaled) and skip individual bed placements.
- **Demo.** Pachtacker Lindenhof → Schlag Nord holds two examples. One bed grew from 10 to 15 m² at the current season's start and keeps the previous season's plan. The other is removed from the next season with its earlier plan kept. [Demo project](./demo-project.md#dated-growing-area-geometry)

**Enabled operations.** List, details, Locations and Graphic use the dated
structure endpoints. **Edit dimensions** in Graphic sends a measurement-only
PATCH with the view date, the geometry and timeline revisions, and the structure
row timestamp captured when the editor opened. A resize with handles also sends
the scene revision and proposed position. The server checks the baseline under
lock, including versions scheduled for a later season. A stale editor keeps its
draft and can review the saved measurements before applying its intended changes
again. For used areas the shared preview
and confirmation carry the same baseline. A handle position is saved with the
confirmed measurements when the change applies to the displayed season. Beds
follow the [length of their parcel](#beds-in-graphic) (#3364); this replaces the
#1636 decision that contained beds always keep their size. Resizing a location
or a bed changes no other area.
Automatic sibling positions are pinned only after a successful resize and only
where a position is still missing. [#1636](https://github.com/OpenFarmPlanner/planner/issues/1636) · [#1877](https://github.com/OpenFarmPlanner/planner/issues/1877)

| Operation | Area | Write path |
| --- | --- | --- |
| Create | any | Ordinary create; dated from the selected season. |
| Adjust an unused new setup | any | Ordinary save in the setup's season. |
| Correct measurements or parent | any existing dated area | Preview/confirm `correction`. |
| Physical change from season | any existing dated area | Preview/confirm `physical_change`. |
| Remove from season | areas with protected records | Shared removal preview/confirm. |
| Delete immediately | unused areas without protected records | Ordinary delete removes the setup record. |
| Remove in Graphic | one or several of one kind | `/api/growing-area-removal/` checks the whole set and writes one batch. Unused areas can be deleted together with their subtree. Protected areas are removed from the season. A blocked set can name a common `suggested_season`. Graphic also sends `graphic_layout`: the scene revision and the shown positions of the parcels or beds without a saved one in the targets' parents (targets included), plus an unsaved site boundary origin for parcels. The same batch saves them before it removes anything, so the remaining areas keep their place instead of being packed again ([#2128](https://github.com/OpenFarmPlanner/planner/issues/2128)). The token holds only a digest of that layout, and the confirmation sends the same layout again. A changed scene or a different layout makes the check stale; nothing is written. After a stale check or confirmation, the next check waits until Graphic shows the refreshed areas, so it carries their current revision and layout. |
| Undo | geometry change, retirement or removal | Checked inverse from version history, once per operation. A removal restores deleted rows with their IDs, layouts and dated geometry. Graphic resizes also restore their layout origin and return a checked redo receipt. The positions a Graphic removal saved stay, so Undo brings the area back to its shown place without a separate step. |

Moving or resizing a parcel or bed checks the resulting footprint against
planting layouts placed directly in its parent. The same check applies when an
edit is undone or redone. Changing a site boundary origin checks the new
relative positions of its parcels.
Saving a direct planting fixes the existing child positions in its frame so
the automatic packing cannot move them into the planting. When creating or
copying a child, the server validates a supplied position or finds free space
in the measured parent. A batch that would cover a planting layout is rolled
back in full.

### Local removal dependency acceptance

Preview the private fixture from `backend/` against the exact local database.
Check the printed target before repeating with `--apply`.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_removal_dependencies_acceptance --username LOCAL_ACCOUNT \
  --database-name EXACT_LOCAL_DATABASE
```

Open **Entfernungsabhängigkeiten testen** in the current season. In List or
Graphic, remove **Beet mit erfasster Arbeit** and open its plan and completed
task. On returning, check that removal stays blocked. Open **Beet mit späterer
Planung**, follow either Salat plan into the next season and use the plan
header's action menu. Cancel once, then delete only that plan. Back in the
original dialog, recheck and verify that the other plan still blocks removal.

**Remaining blockers.** These stay unavailable:

- Relocation onto different soil, split, merge and their lineage edges; a parent change is only a correction.
- Geographic boundaries and the Map (#1247, #1248).
- An explicit effective date within a season; changes take the season start.
- Historical parent filters in yield reports, which still group by present parents.
- Versions recorded before a project's first geometry checkpoint (#1981) restore with the live timeline and refuse to rewrite protected history.
- Django admin edits correct the mirrored version like other non-API saves.

## Current behavior and gaps

| Existing path | Relevant behavior |
| --- | --- |
| [Location, Field and Bed models](../backend/farm/models/structure.py) and [structure serializers](../backend/farm/structure/serializers.py) | Each owns current measurements. Location computes area from its dimensions. Field and Bed derive `area_sqm` on save when both dimensions are set. Location latitude/longitude and address are hints for finding a place. There is no season dimension or geographic footprint on these rows. |
| [Structure views](../backend/farm/structure/views.py) and [Growing Areas inline edits](datagrid-architecture.md#growing-areas-edit-and-save-measurements) | List and details submit ordinary CRUD. Field dimension changes already lock the parcel against concurrent individual stem writes and reject sizes excluding stems. Bed edits, bulk creation and duplication can create or replace present measurements. Parent foreign keys are ordinary fields. The same change's behavior must be consistent across all mutation paths. |
| [Schematic layout service](../backend/farm/services/bed_layouts.py) and [Graphic](../frontend/src/pages/GraphicalFields.tsx) | Location's schematic boundary origin and separate FieldLayout/BedLayout offsets are presentation coordinates. Neither a drag nor a view change provides evidence of physical geometry. |
| [Planning model](../backend/farm/models/planning.py) and [history mixins](../backend/farm/common/mixins.py) | Plans refer to stable bed or parcel IDs. Before #1634 both references, as well as hierarchy foreign keys, used cascade deletion, so deleting a used parent deleted historical plans or descendants. Plan references now use `RESTRICT`, and the API offers retirement instead of deleting a used area; hierarchy foreign keys still cascade for unused subtrees. Existing revision writes record changes. |
| [Bed capacity](../backend/farm/services/bed_capacity.py), [season copy](../backend/farm/services/seasons.py) and [parcel rotation](../backend/farm/services/parcel_rotation_copy.py) | Capacity reads the current bed area while comparing dated occupancy. Rotation scales the copied allocation against current sizes on both sides and stores a quantity/bed-area basis to avoid cumulative drift. A historical or future preview needs date-effective sizes and availability on each side. |
| [Yield comparison](../backend/farm/services/yield_comparison.py) | Historical yield rates already distinguish recorded harvested area and planned allocation. Location/parcel grouping follows current foreign keys. Preserve those denominators and resolve the historical parent when filtering or labeling a past result. |
| [Project history and retention](versioning-and-history.md#retention-anchors) | EntityRevision records snapshots and supports Undo and project restore. Cleanup keeps a rolling 30-day window and retention anchors. The surviving snapshots neither guarantee a full seasonal geometry timeline nor prove when a historical measurement applied. |

Heirloom documents bed dimension changes that begin in the selected season and carry forward while earlier seasons keep their figures. It also documents a block's first season. It may unassign affected plantings when beds are removed. OpenFarmPlanner takes the effective-season behavior and preserves planted references until an explicit safe resolution is available. [Heirloom dimension changes](https://heirloom.ag/faq/if-i-change-a-blocks-beds-does-it-change-my-past-seasons) · [Heirloom first season](https://heirloom.ag/faq/why-doesnt-my-new-block-show-in-last-season) · [Heirloom removal](https://heirloom.ag/faq/what-happens-to-my-plantings-if-i-delete-a-block).

farmOS treats minor changes to fixed land assets as corrections and recommends a new asset with the old one archived for substantial physical change. OpenFarmPlanner uses that identity distinction for changes to different soil. A resize of substantially the same growing area keeps its identity with a new dated version, as approved in #916. [farmOS location and fixed assets](https://farmos.org/model/logic/location/).

## Identity and ground history

| Grower's intent | Stored result and example |
| --- | --- |
| Arrange the schematic | Drag a parcel and its beds for a clearer diagram. Update only the existing schematic layout. |
| Initially find the area or correct a measurement | A GPS point is six metres off, or the entered width should be 1.2 m. Select the affected version and correct that record after a preview when already used. Initial georeferencing of the existing place is a correction with provenance. The timeline, ID and recorded plan facts stay intact. |
| Resize the same area | Bed 42 grows from 10 to 15 m² from the autumn-start season. Add a 15 m² version for ID 42. The old interval retains 10 m² and the planting on it. |
| Relocate onto different soil | Retire ID 42 from the chosen boundary and create ID 73 at the new location. Existing plans stay attached to 42. A continuing planting that conflicts blocks the operation until it has an explicit supported resolution. |
| Split or merge | Splitting 42 creates new IDs 73 and 74. Merging them later creates another new ID. Retire the inputs, keep their plans, and record the source/destination relationship for the affected ground. |
| Retire an area | Retire Bed 12 from the selected season. Show it where it was historically available. Exclude it from new assignments from the effective date. |
| Add a new area | A new unused bed starts in the selected season and can be set up directly. Correct that unused version through the normal form. Preserve a separately scheduled later version if one exists. |
| Earlier history is unknown | A legacy bed first has trusted measurements at migration. Earlier plans remain linked and visible. Earlier geometry and capacity show as unknown, even if the current shape is optionally displayed as a clearly labeled reference. |

### Durable model

Add one project-scoped `GrowingAreaGeometryVersion` model, with a stable version ID and the following fields. Prefer typed foreign keys and database constraints on both PostgreSQL and SQLite.

| Fields | Contract |
| --- | --- |
| `project_id`, one of `location_id`, `field_id`, `bed_id` | Exactly one owning identity. Each lookup and write scopes owner and parent to the same project. Partial unique indexes enforce one applicable record per owning identity and `effective_from`; the same indexes support efficient latest/prior lookup. |
| `effective_from` (date), `state` (`active` or `retired`) | The next explicit entry ends the interval immediately before its effective date. Store no overlapping end date. A durable marker on the identity distinguishes `not_yet_available` before a reliably dated creation from `unknown` before the first legacy evidence, including after backfill. A retirement record keeps the immediately preceding physical facts for display and audit while making the identity unavailable. |
| Parent location or field FK on the version | Parcel versions point to a location identity and bed versions to a parcel identity. Location versions have no parent. Resolve each parent at the same date. Persist a changed parent only for a deliberate correction of the selected interval or a supported grouped transition. New identities use deliberate relationships. An inactive or unknown parent makes the child unavailable or unresolved for new assignments without deleting its own historical geometry. |
| `length_m`, `width_m`, `confirmed_area_sqm`, `measurement_basis` | Dimensions, declared area, confirmed boundary, or unknown. Positive finite recorded measurements only, using existing public units and rounding conventions. A boundary-derived area may have genuine rectangle dimensions or no dimensions. Never derive apparent measured sides for arbitrary polygons. State and provenance distinguish genuinely measured values from legacy observations. |
| Optional `boundary_wgs84`, `shape_kind`, `source`, `precision`, `anchor` | Use the validated GeoJSON Polygon and measurement rules in the [Map design](growing-area-map-design.md#geographic-and-schematic-geometry). The optional metric anchor describes the origin and bearing for parcel-relative positions. Without it, positions remain relative and are not fabricated on a geographic map. |
| `origin` (`legacy_observation`, `new_area`, `physical_change`, `retirement`), optional original season reference, revision token | Freeze the effective date when the user chooses the season. The optional reference explains the decision and is never the chronology key. Existing actor, revision, batch and project checkpoint functionality records writes. The row survives audit cleanup. |
| `superseded` | A replaced setup row preserves its measurements, original date and identity outside the applicable timeline. Checked Undo reactivates it with the original effective date. |

Prefer sparse versions. A name, note, color, layout move or unchanged save writes no physical version. A correction targets one specific version ID and token and updates its selected facts atomically. Its interval is unchanged. Other versions keep their existing facts. A real change writes a new entry. An entry for the same effective date normally yields a conflict and offers deliberate correction of that existing entry. A safe season-effective removal can replace the initial setup on that date while preserving its original row. Inserting a new boundary before a scheduled entry affects only the intervening interval.

A minimal recorded transition has a project, effective date, existing batch reference and one or more source-to-destination edges, each with a relation such as split, merge or relocation and an evidence flag. Store only real transitions. A split or merge requires predecessor links even without geodata. A relocation to confirmed disjoint soil has no transfer of rotation history. Protect edges against foreign-project links, self references, nonchronological edges and cycles. Retain them with the geometry records.

## Resolution and API

Use one server-side resolver for a project, area identities and a business date. Bulk-select the latest version with `effective_from <= as_of` for each identity, plus its next boundary, and resolve historical ancestors at that date. Return availability separately from known measures. Include `version_id`, `effective_from`, `next_effective_from`, `status`, `parent_id`, measurements, optional geometry and a source/basis flag. A current display fallback may be requested for unknown legacy entries and is clearly labeled, excluded from calculations and never written as historical fact. Unknown geometry is neither zero area nor proof of free capacity.

Use the same view date in List, Graphic and Map. For a past or future season use its start date. For the current season use the same project business date the season selector uses, constrained to that season. This permits a legacy observation within the current season to be shown accurately. For dates in a gap, a date-based read still resolves the existing interval, but a new physical version requires choosing a real project season in the first release. Editing season labels or dates later does not silently move a committed geometry boundary. If a view's season now contains multiple physical intervals, show the view date and interval and allow an explicit date within that season when needed. Report consumers use the relevant operation dates instead of the view date.

A season beginning 2025-10-01 and ending 2026-09-30 resolves 10 m² for Bed 42. The season beginning 2026-10-01 resolves 15 m² after its physical change. A plan occupying September 25 through October 15 crosses both intervals under the same references and allocation. Allocation is checked against 10 then 15 m². A further 18 m² effective 2028-10-01 stays intact if an intermediate 16 m² version is inserted effective 2027-10-01. Lookup follows the dates even if the IDs or season names are in a different order.

Expose scoped, paginated geometry reads through a separate season/date-aware contract. Keep existing current-geometry reads compatible while consumers migrate. Use a separate write operation with a dry-run preview and explicit confirm:

1. Preview receives an area or creation parent, selected season, action, version precondition and proposed measurement/boundary. Derive the date on the server. Return old/new values, affected intervals and descendant/plan counts with paginated details, blocking conflicts, warnings and a short-lived bound proposal token. A correction explicitly identifies the target version.
2. Confirm rechecks membership and write access, validates the full proposal again under a transaction, and rejects changed version, occupancy, layout anchor or topology with a stale-preview conflict. Bind the token to actor, project, normalized inputs, involved versions and affected dependency state. Never trust affected IDs or permission results supplied by a client.
3. Serialize relevant concurrent updates with one stable lock order across the structure, plan writers and season-copy path, then update the domain record and project history in the same transaction. Use an idempotency key bound to project, actor and proposal. A failed group write leaves no partial versions, reassignments or audit events.

Anchor all identities, seasons, ancestors, plans and lineage edges to the active project. Use the existing project membership and guest/share restrictions. Reuse the project-history authority where an operation is itself an Undo or project restore. Read-only API tokens remain read-only. Bound vertices, areas, result size and timeline queries. Use revalidation tests with both SQLite and PostgreSQL instead of relying on a preview as permission to write.

## Conflict, rotation and reporting rules

- **Size rules (#2593).** There is no fixed upper size for a location, parcel or bed, so a farm of any size can be modelled. The only size rule is containment: a bed is not larger than its parcel and a parcel is not larger than its location, whenever the parent's area is known (a parent without an area is not checked, and the sum of sibling areas is not limited by the backend). It lives in `farm/services/area_containment.py` and applies to every write path: create, update and partial update including dimension-only payloads, bulk bed creation, bed duplication, Graphic create/resize, geometry preview and confirm, and the growing-area import. Shrinking a parent below its largest child is rejected the same way. With dated geometry the child is compared with the parent's geometry in effect on the same date. Areas are compared with a 0.05 m² rounding tolerance. Rejections carry the stable codes `bed_larger_than_parcel` and `parcel_larger_than_location` (with the parent's area as `limit`) under `area_sqm`; a value beyond what the stored column holds is `area_too_large`, never a server error. Existing rows that already violate the rule stay editable until the size or parent is changed. The parcel duplicate copies identical geometry into the same location and is not re-checked.
- **Already used and continuing areas.** Treat an area as used if it has linked plans, recorded harvest or other agronomic history, or descendants that do. When membership or occupancy spans the boundary, check each affected date slice using the existing firm-occupancy and succession rules plus the version's capacity. Include perennials and overwintering annuals by actual/projected occupancy, including earlier actual field establishment. A smaller footprint that no longer contains a used child or required position, or cannot hold planned area, blocks commit. Unknown required capacity or child geometry prevents a positive clearance. The preview names the affected plans, versions and dates. A future edit can be selected where the conflict ends.
- **Retirement, relocation, split and merge.** Reject a retiring parent with affected continuing or future plans, active children left without an available parent, or incompatible pending target assignments. A deferred transfer needs its own explicit workflow. Do not clear the plan's references or move it implicitly. Check explicit future versions that would become unreachable and require a supported resolution. Historical plans, tasks and harvest remain connected to their original IDs.
- **Individual plants.** Keep the #1015 stable stem IDs, authoritative counts and relative metres. Project them through the selected version's agreed origin/bearing when the anchor exists. Check actual stem points against the new measured or geographic footprint including boundary changes, under the same parcel locks as stem writes. A translated/rotated GPS correction can adjust the georeferencing frame only as explicitly previewed. Physical shape edits must not rescale or move a stem automatically. Never treat an estimated canopy as exclusive occupation. Parcel-direct plans keep their original parcel and are excluded from rotation remapping.
- **Season copying and parcel rotation.** Resolve source membership/area at the original occupancy start or origin-season start for an undated draft. Resolve target availability and size at the proposed occupancy date or destination-season start for a draft. Check all target slices the plan occupies, including later explicit geometry changes. Carryovers keep references and counts. Reject an unavailable or unresolved proposed bed, and do not use the current row as a historical substitute. Store source/target version IDs alongside the existing undrifted copy basis. On a changed basis, re-preview rather than silently rescale recorded source facts.
- **Crop-family history after split or merge.** Follow lineage onto physically shared ground. If validated old and new polygons support an overlap test, treat source history as relevant only for overlapping ground. If geometry or occupancy precision is insufficient, report that the crop-family clearance is unverified and retain source histories as conservative context. Use the existing confirmation path only for known conflicts where allowed. No automatic green assessment for unresolved overlap. A whole spatial attribution engine and editing the lineage itself can remain future work.
- **Occupancy and yield.** Use effective area and availability for each date slice when presenting space used or free. Plan `area_usage_sqm`, `quantity`, recorded harvested-area allocations and actual harvest remain immutable by a geometry write. Compute existing historical yield-per-area from its recorded plan allocation or harvested-area denominator. Without a suitable denominator show unavailable. Avoid substituting historical or current whole-bed area for a missing planting fact. Use historical parent relationships for report filters and labels. Show partial results explicitly where lineage or historical geometry is unknown.

## Migration, history and import

1. Add the schema and measure a single legacy observation per available identity at a fixed project cutover date. Use current stored dimensions, consistent current derived/declared area, and existing parent IDs at that date. Do not create geographic boundaries from canvas positions or address hints. Preserve layout rows, current public IDs, every plan/harvest association, and original measurement fields during the cutover. Record an explicit unknown measurement on a version when the currently stored evidence is absent or contradictory.
2. Allow historical backfill only in a separate, reviewed data path with credible evidence of both effective date and values. Existing revision snapshots can support a targeted backfill where the interval is proven, but absence of entries is no proof. Do not infer old geometry from today's fields. Verify migration forward/back on synthetic data, including legacy areas, mixed nulls and older plan history. Once geometry versions have been written, a destructive downgrade is a restore procedure with an export/backup, not an app toggle.
3. Move List, Graphic, Map, direct-plant position checks, reports and copy/rotation to the resolver before exposing physical mutation. Route present-dimension CRUD, bulk-create, duplicate/import and restore through the same invariant. Legacy physical PATCH on a used area should require a preview/confirm rather than bypass the timeline. Protect references at the database/model deletion boundary too, including descendants and plans. Normal removal is retirement. Restricted hard removal may remain for a demonstrably unused erroneous identity with only its initial setup record, no scheduled changes, lineage, references or dependents. Treat whole-project destruction under its existing authorized explicit lifecycle and migration tests.
4. Register geometry versions and lineage with the existing history/checkpoint model in parent-first restore order. Store version IDs, dates and previous/new facts in the same batch as each operation. Undo is a checked inverse through the domain service with current dependencies and token validation. Reverting an unused accidental future insert may cancel it as an explicit audited schedule change. Once relied on by dates/plans or a later explicit version, the inverse needs a scoped correction/compensating change or must report a conflict. Whole-project restore reconstructs the complete historical timeline together with its dependent records, previews its impact and applies the same validation in preview and execution (#1981). Keep historical data reachable, including when generic audit cleanup removes an earlier action. Do not extend the generic audit retention period.
5. Export a selected dated snapshot with status, measurement basis, date and version provenance. Offer full version timelines only through an explicitly scoped project export. GeoJSON is a geographic exchange, not authority to rewrite identities or intervals. Import into a draft, validate geometry, source rights, parent hierarchy and permissions, and show an explicit version/season mapping and conflict preview. Replays of the same confirmed operation are idempotent. Existing versions stay intact unless an authorized correction named its target.

## UX and delivery

List, detail and Graphic share a compact preview showing the proposed measurements,
season or correction interval, later versions and affected plans. The choices
are **Physical change from season** and **Correct measurements**. Use **Remove**
for a growing area that should end at a season boundary. Preserve earlier
availability and records. If a scheduled plan blocks a change, name it and let
the grower resolve it and recheck. If recorded or uncertain cultivation protects
the season, offer the first later season that passes the checks. Names and
schematic-only edits keep their ordinary workflows. Unavailable areas stay out
of new assignment pickers.

| Order | Implementation and test gate |
| --- | --- |
| 1 | Build durable schema, migration, bulk resolver, availability and safe deletion. Test one authoritative measurement basis, no false history, idempotent migration/backfill, retaining plan and harvest references under archive, absence of a query-count increase per area, and audit cleanup. |
| 2 | Wire List and common write preview/confirm, revision batching and checked Undo/restore. Test project scope and read-only roles/tokens, stale preview, retry, concurrent plan and geometry writes, rollback of nested changes, exact boundary dates, gap/non-calendar seasons, already-scheduled versions, and preservation of later version IDs. |
| 3 | Move occupancy, rotation, copying, individual stems and report filters onto dated geometry. Test an overwintering plan and a perennial on both sides of a resize and a retirement. Check no silent allocation, count or yield changes. Test scaled rotation against different source/target versions and missing/retired target. Verify known shared versus disjoint soil and conservative handling of unknown lineage. |
| 4 | Enable the geometry operations in [#1247](https://github.com/OpenFarmPlanner/planner/issues/1247) only after the required safe paths work. Include genuine geographic correction versus physical reshape, unknown legacy geometry and historically correct restored reads across List, Graphic and Map. Validate GeoJSON round trips, metric area and accessibility. Unsupported physical operations remain unavailable. |
| 5 | Extend with existing-area proposal placement and reconciliation in [#1248](https://github.com/OpenFarmPlanner/planner/issues/1248). Exercise bulk existing-area placement, locks and stale proposals with 50+ beds, missing dimensions, historical assignment checks and geometry/confirmed-area consistency across the three views. Leave automated GIS recognition to [#955](https://github.com/OpenFarmPlanner/planner/issues/955). |

The localized demo has one bed with 10 m² in the earlier season and 15 m² in the
following one under the same ID, with its earlier planting intact. A second bed
is removed from the following season and retains its earlier plans. The demo
uses the existing language policy, including whole-template fallback. [Demo project](demo-project.md)

### Local acceptance for season-effective changes

Use the development backend and an existing local test account. The fixture
command requires explicit local opt-in and the exact database name from local
settings. It prints the target during preview and leaves an existing fixture
as it is. Run it from the backend directory, first as shown and then with
`--apply` after reviewing the target.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 uv run python manage.py \
  seed_season_geometry_acceptance --username LOCAL_TEST_USER --database-name /exact/local/database
```

If your existing **Saisonflächen testen** project predates the mixed example,
you can test removal of its spring-harvest bed in place. To get the additional
autumn plan and open/completed tasks, create another local test account and
run the preview and apply commands with that username. Each account owns its
own fixture project, so the earlier project's edits are preserved.

In **Saisonflächen testen**, select the season containing the November
observation. Use **Spät erfasstes Beet** in List and Graphic to test a change
from the season start. Save in List, or release a resize handle or press Enter
in Edit areas in Graphic. Undo the measurement change, then select **Entfernen**
or press Delete with the bed selected in Edit areas. An administrator sees the
bed disappear immediately and can use **Rückgängig** (or Ctrl/Cmd+Z in Graphic)
to restore the same bed and its geometry. Check List, Graphic, and a reload
before and after undo. In the preceding season, verify the earlier plan and the
bed's labeled reference measurements. **Ungenutztes neues Beet** exercises
immediate deletion and restoration of the original ID.

On **Beet mit Frühlingsernte**, open the removal dialog in the current season.
Follow the link to the next season's autumn plan and check its season selector.
Return to the original tab and confirm **Einträge behalten**. Verify that the bed
is absent in List, Graphic and new assignments after reload. The spring plan,
harvest allocation and completed weighing task keep their bed. The autumn plan
keeps its 4 m² and pending task, and can be assigned a new bed. Undo before
reassigning to verify the original IDs and assignments. Repeat with explicit
combined deletion and review all displayed consequences before confirming.

After removing it with **Einträge behalten**, open **Anbaupläne** in the
current season (#2130). The spring plan shows **Beet mit Frühlingsernte
(entfernt)** in List, tooltip, details and the phone card and form. Its bed
picker lists that bed once, marked and not selectable, above the active beds.
Remove **Spät erfasstes Beet** as well: it appears neither in this picker nor
for another or a new plan. Save an unrelated change, reload and check the
harvest allocation. The preceding season's Salat plan (note *Vorjahressatz
auf demselben Beet*) shows the bed without the suffix, and the next season's autumn plan
stays unassigned. Assign an active bed to the spring plan: the marked entry
disappears. A fixture created before #2130 has no previous-season plan.

A physical resize of this bed still offers a later season. **Falsche Maße
berichtigen** explains a correction's historical effect before saving.
**Beet mit Dauerkultur** exercises continuing cultivation. In the current
season, **Planbeet 4** and **Beet der nächsten Saison** are absent from List
and Graphic. Copy a detail link in the following season and open it in the
current season to see the upcoming availability.

To check project restore, first save a recognizable name change on **Spät
erfasstes Beet**. In the current season, use Graphic to increase the width
and confirm a physical change from the season start. Add a plan that needs the
larger area. Open **Version history** and select the name-change entry. The
preview lists the bed, its seasonal measurements and the later plan. Confirm,
then check after a reload that the bed has its earlier size in both seasons,
the previous-season plan is intact and the later plan is gone. Restore the
automatic backup to get the resize and plan back.

In a newly created fixture, select the following season and open
**Planungsgarten → Wurzelgemüse** in Graphic. Change 45 × 6 m to 45.4 × 7.7 m
and save. All four compatible future allocations keep their original areas,
beds and planting dates. Resize again in the same season and check Undo.
