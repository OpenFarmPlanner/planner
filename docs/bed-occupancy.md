# Bed occupancy (Beetbelegung) and harvest overlaps

How much of a bed a planting plan occupies over time, when a plan no longer
fits on its bed, and when a follow-up crop (Folgekultur) may already take over
the bed during the harvest phase of the previous crop (Vorkultur). Farms often
harvest earlier, clear the bed and prepare it before the planned harvest end;
the check models that instead of rejecting such plans.

One service answers every capacity question:
[`backend/farm/services/bed_capacity.py`](../backend/farm/services/bed_capacity.py).
The planting-plan table's save check, the bed options and suggestions of
the inline bed picker (see [crop-rotation.md](./crop-rotation.md#bed-capacity)),
the live info in the planting-plan dialog and the overlap infos on saved plans
all use it, so a bed that is offered is never rejected on save.

## Automatically arranged bed plans in Graphic

Graphic shows ordinary area allocations as dotted, full-width strips in measured beds.
The strips are calculated in the bed’s local frame, before the date filter, using
the firm occupancy periods below. Successive plans can use the same strip.
Explicit footprints and individual stems stay fixed. A plan that gets no strip
shows one neutral reason in the bed’s planting list: *not arranged automatically*
when firm stages exceed the bed (the bed summary says why), *fragmented* when the
total area suffices but no continuous strip is free, or *missing* when its area,
dates or the bed’s dimensions are unknown. The layout action stays available
except for missing inputs. Selecting a strip or opening the layout from plan
details lets the grower move or resize it, or configure rows. A selected strip is
edited like a saved layout (#2671); selecting it writes nothing, and only a checked
edit, the first completed change, stores a position on the plan.

### Bed capacity status in Graphic (#2313)

`bed_layout_period` carries each plan's `start`, last firm day (`end`) and last
occupied day (`occupied_end`) from `bed_occupancy_period`, so Graphic applies
the save check's own stages instead of re-deriving them.
`frontend/src/planting-plans/bedCapacityStatus.ts` sweeps them per bed against
the area recorded for the dated geometry (`effective_from` up to the day before
`next_effective_from`). Unknown areas and individual stems never count, neither
as zero nor as claimed ground; a bed without a recorded active size has no
status. The window is the crop reference (date, range or season) widened by the
firm periods of the plantings it shows; task-only plans outside it do not widen
it, while hidden layers and carried-over plans still count.

- **Over-allocated** (firm stages exceed the area, e.g. legacy data the save
  check would reject): a small warning triangle in the bed’s lower corner, also
  when unselected, announced with the bed target, and one warning summary in the
  selection sidebar with planned, available and excess m² and the dates.
- **Permitted harvest overlap** (only soft stages exceed it): one neutral info
  summary for the selected bed; no canvas mark.

Both appear only in the crop display modes and never in Edit areas. Nothing is
saved: no allocation, date or layout changes while the status is shown.

To prepare the example locally, use the [local test data procedure](work-execution-queue.md#local-test-data-handoff)
with `seed_graphical_layout_acceptance --automatic-bed-layouts --username USER --database-name LOCAL_DATABASE`.
Preview before adding `--apply`. Open **Automatic bed layouts** in Graphic on today’s date.
The 10 × 1.2 m bed shows 5, 2.5 and 2.5 m strips for carrot, lettuce and radish.
Four 5 × 1.2 m beds in a 10 × 6 m parcel of their own, **Capacity beds**, cover the
capacity cases: **Overfull bed** (two concurrent firm 4 m² plans), **Succession bed**
(a follow-up in the soft harvest stage), **Fragmented bed** (a fixed 1 m layout in
the middle leaves no 3 m strip) and **Incomplete data bed** (a crop without
durations). The separate parcel keeps every bed apart in the Graphic's automatic
arrangement, which stacks four such beds in smaller parcels (#2478). Rerunning the
command on a kept project adds only the beds it lacks, in that parcel, and changes
nothing else.

## Firm and soft occupancy

A plan occupies its bed from its operational start to its explicit removal
date (`clearing_date`) if present. Perennial plans get one suggested; a stored
date bounds the occupancy of every plan type, and switching the plan's
`planning_type` ([data model](data-model.md#planning-type-2395)) never clears
it. "Perennial" always means the plan's stored type, never the crop's
botanical life cycle. The ordinary fallback is the operational harvest end,
then the operational harvest start, then the operational start. Plans without
a bed or operational start never count. Two periods overlap when they share at
least one day (inclusive bounds).

### Operational dates (#2371)

The operational start is the recorded field establishment, otherwise the
planned `planting_date` (the planting date for transplants, the sowing date
for direct sowing). The establishment is the actual direct sowing of a
direct-sown plan and the actual transplanting of a transplanted or bought-in
plan; a nursery sowing alone never occupies the final area. A plan with
neither start stays an incomplete draft.

`farm/services/operational_dates.py` derives `operational_start_date`,
`operational_harvest_start_date` and `operational_harvest_end_date` and stores
them on every write, including `bulk_create`, `bulk_update` and queryset
`update()` (`PlantingPlanQuerySet`), so database filters can use them. A
recorded harvest date replaces the corresponding estimate. When a planned
start exists, an estimated harvest shifts by the distance between the
recorded and the planned start, which keeps explicit harvest overrides;
otherwise it follows the crop's durations from the recorded start. A recorded
harvest start without an end keeps the estimated harvest duration. Derived
dates are estimates; they never become actual dates, and the planned dates
stay unchanged.

The occupancy calendar, Graphic, remaining-area check, bed suggestions,
succession infos, crop rotation, yield forecast and season visibility all
read these dates. A recorded date that reveals a capacity conflict is saved:
the write returns `capacity_warning` (`code`, `detail`) instead of the usual
error, so a grower can record reality without shrinking or moving any plan.
Planned edits, and a later plan that would conflict with the recorded one,
are still checked with the same rules. The Crop Calendar draws one bar from
the operational dates, marks a different planned start with a dashed line,
and locks the bar against shifting when a recorded start anchors it.

When the actual start is later than planned, a ghost segment (a dashed,
unfilled outline in the bar's colour) reaches from the planned start to the
bar (#2597). An earlier actual start keeps only the line inside the bar. Ghost
and line belong to the bar: pointing at, tapping, double-clicking or
right-clicking them does what the bar does. The bar's tooltip gives the planned
start with the deviation in days; the line has an accessible name but no
tooltip of its own. A deviation too small to draw shows the line alone.

### Dates and pixels

Bars, ghosts, planned-start lines, the today line, the capacity band and the
drop position of a dragged bar use one date scale
(`createTimelineDateScale`): a day stands at its share of the column that shows
it, in every view. A bar covers its last day. Do not add a second calculation,
such as spreading the data range evenly over the columns: whole columns are
wider than that range, so bars would leave their dates (#3349). Only the
minimum bar width of the month, quarter and year views may make a short bar
wider than its dates.

A plan recorded before its first season (#2700) keeps its historical start;
its growing area is checked from the first day of its season, and views clip
it to the selected season
([existing plantings](./seasons-architecture.md#existing-plantings-before-the-first-season-2700)).

A perennial with a recurring harvest window can occupy its bed from an
earlier recorded direct sowing or transplant, like any other plan. The
planned planting date continues to identify the original plan and its season.

That occupancy has two stages:

- **Firm (feste Belegung):** from the planting date to the day before
  harvest start + the project's minimum gap, at most to the harvest end.
- **Soft (weiche Belegung):** the rest of the harvest phase, up to the harvest
  end.

With a minimum gap of 14 days and a harvest from 1 May to 1 July, the plan is
firm until 14 May; a follow-up may start on 15 May ("frühestens 14 Tage nach
Erntebeginn"). If the harvest phase is shorter than the gap, the whole harvest
phase is firm. A gap of 0 makes the whole harvest phase soft. Without a
harvest start, or with the project setting off, everything is firm (the
behavior before this feature).

A perennial plan with an explicit removal date occupies its area firmly
through that day. Its first harvest does not release any of the bed's area
for a follow-up planting.

The gap covers harvesting, clearing and bed preparation; there is no separate
bed-preparation parameter.

## Errors and infos

- **Error (blocks saving):** on any day, the firm areas of the plans on the bed
  exceed the bed area. The check compares the plan's area with the bed area
  minus the *peak* firm area other plans use on any day of the plan's own firm
  stage (`used_area_sqm` / `overlapping_used_area_sqm`). Only firm stages
  count, the checked plan's own and the others', so the check is symmetric:
  moving or extending the previous crop until its firm stage reaches the
  follow-up is rejected just like planting the follow-up too early.
- **Info (never blocks):** a follow-up starts in the soft stage of a previous
  crop, and on that day the bed is over-full counting firm and soft areas. The
  previous crop then has to make room early. Partial plans that fit side by
  side are no overlap and show nothing.

A plan without an area skips the check, and so does a bed without an area.
The plan being edited never counts against itself (`exclude_plan_id`).

The bed area is dated ([growing-area geometry](./growing-area-geometry-history.md#implementation-status)).
When a checked period crosses a recorded size change, each slice is compared
with its own size and the slice with the least free room is reported; a slice
without a recorded size does not constrain the plan. Before a bed's first
legacy observation the check keeps using that observation, as it did before
dated geometry existed. Harvest-overlap infos use the size on the day the
follow-up arrives. When both sides of a metric bed or parcel are recorded and
its stored 0.1 m² area rounded down, capacity checks compare against
`length × width` rounded half-up to 0.01 m² (`capacity_area` in
`farm/measurements.py`) so plans that fill the sides exactly still fit; sides
measured in feet stay exact without rounding (#3303).

### The actual harvest end

The actual harvest end of the previous crop is the first day of the earliest
overlapping follow-up. It is calculated on every request, never stored, so it
follows every change of either plan and of the project setting at once.

## Project setting

Projekteinstellungen → "Anbauplanung" (`Project.allow_succession_during_harvest`,
default on, and `Project.succession_min_days_after_harvest_start`, default 14,
0–365 days; existing projects got the defaults by migration):

- "Folgekultur während der Erntephase erlauben" — off makes the whole harvest
  phase firm.
- "Mindestabstand ab Erntebeginn" in days, disabled with an explaining tooltip
  while the switch is off; the help text explains that the time covers
  harvest, clearing and bed preparation.

Only project admins can change it, like the other general project settings.

## API

- `PlantingPlanSerializer` adds two calculated, read-only fields:
  - `harvest_overlaps`: one entry per affected plan, sorted by date:
    `{role, other_plan_id, other_crop_label, date}`. As the `predecessor` the
    plan's harvest ends on `date` at the latest (the follow-up's first day);
    as the `successor` `date` is the previous crop's planned harvest end.
  - `actual_harvest_end_date`: the earliest follow-up's first day, or null.
    This calculated occupancy boundary retains its existing API name. The
    user-recorded harvest end is stored separately in `recorded_harvest_end_date`.

  The serializer builds one `HarvestOverlapIndex` per request: the project's
  bed occupancies (with species translations for the crop labels) are loaded
  with a constant number of queries, pinned in
  `farm/tests/test_api_query_counts.py`.
- `GET /planting-plans/remaining-area/?bed_id&start_date[&end_date][&clearing_date][&harvest_start_date][&crop_id][&growing_method_id][&exclude_plan_id][&area_sqm]`
  is the save check. Without `end_date`/`harvest_start_date` the backend
  derives them from the crop's timing, or from the
  [growing method](growing-methods.md#planting-plans) given as
  `growing_method_id` (omitted, an edited plan keeps its own). Perennials use `clearing_date` for a
  proposed removal date, then the matching plan's saved removal date or the
  date suggested by its lifespan. `end_date` remains the annual harvest
  boundary. The response includes the free area in the plan's
  firm stage (`remaining_area_sqm`), the plan's `harvest_overlaps` (needs
  `area_sqm`) and `succession_limit` — the previous crop's label, harvest
  start, the minimum gap and the earliest follow-up date — for the error
  message; `succession_limit` is null when the project setting is off or the
  previous crop has no harvest start, or the earliest follow-up date would
  fall past the end of the calendar. `occupying_plans` (#3577) lists the other
  plans whose firm stage takes up measured area on the bed in the checked
  period, carried-over plans included: `plan_id`, `crop_label` (empty without a
  crop), `start_date` and `end_date`, ordered by area (largest first), then
  start date. The dates are the ones the plan's card shows, not the occupancy
  interval: the planned planting date, else the recorded field start; the
  planned harvest end, else harvest start, and for a perennial the removal date.
  Either may be null. Individual plants of unknown area are not listed.
- `PUT`/`PATCH /planting-plans/{id}/?check_bed_area=true` (#1519) enforces
  the bed's area on that write. Inside the write's transaction and project
  lock, after the derived harvest dates are recalculated, the plan's full firm
  interval is checked with the same rule as `remaining-area` (the plan itself
  excluded, each other plan counted once, carried-over plans included, soft
  stages ignored, unknown area never treated as free). A shortage answers
  `409` with `code: bed_capacity_exceeded` and a `capacity` object that mirrors
  `remaining-area` (`bed_area_sqm`, `overlapping_used_area_sqm`,
  `remaining_area_sqm`, `unallocated_measured_area_sqm`, the interval,
  `succession_limit`, `occupying_plans`) plus `requested_area_sqm` and
  `reduction_blocker`.
  `reduction_blocker` names why the plan's area must not be reduced on this
  route: `rows`, `layout` (placed in Graphic), `individual` or
  `recorded_work` (recorded dates, harvests, harvest allocations or crop
  losses); otherwise it is null. Reducing the area of such a plan on this
  route answers `409` `bed_capacity_reduction_unsupported`. Enlarging a plan's
  area (for example when editing rows or adjusting a row plan's area in the
  plan details, #3177) is checked against the bed's free area and answers
  `409` `bed_capacity_exceeded` when it does not fit. Nothing is saved on a
  `409`. Without the parameter, writes keep their previous behavior (only
  placed layouts are checked), so the table, imports and agent clients are
  unaffected.
- `bed-suggestions` uses the same interval and capacity rule; its
  `blocking_plan.end_date` is the last day of the blocker's firm stage.

## Explicit rows and occupied area (#3177)

In the plan details row editor (`PlantingPlanRows.tsx`), changing row count,
row length or row spacing updates the occupied area to
`rows × row length × row spacing` (rounded to 0.01 m², exact for
[sides in inches](units.md#calculated-areas-and-comparisons)), capped at the measured
bed area. If the strip left beside the rows is narrower than one row spacing,
the rows count as filling that side of the bed. In-row spacing does not affect
the area; without a known row spacing the area stays unchanged. A manually
entered area wins until one of those three values changes again. Rows and area
are saved together in one request, and enlargements send `check_bed_area=true`
so the bed capacity check rejects over-allocation without saving. Existing
plans are never recalculated automatically; when a saved row plan's stored area
differs from this rule, the plan details offer a neutral one-click suggestion
that saves only the calculated area. The one other place that applies the rule
to saved plans is the offer to
[shorten plans together with their bed](growing-area-geometry-history.md#implementation-status)
(#3357), also when the bed follows its parcel (#3358).

The open editor also gives two neutral hints that never disable saving (#3354):

- **Free area:** when the occupied area exceeds the free area, the helper text
  of the area field names it. The editor asks `remaining-area` once when it
  opens (the plan itself excluded). There is no hint if the free area is unknown
  (no bed, no period, bed without dimensions, individual plants of unknown area)
  or the request fails.
- **Bed length:** when the row length exceeds the bed side the rows run along
  in the editor, the helper text of the row length names that side. In a US
  customary project a length reading the same as the side counts as fitting.
  Without that measured side there is no hint.

## UI

- **Capacity dialog** ("Beetfläche überschritten", from the phone form, the
  planting-plan table and a Crop Calendar move): in the remaining-area modes it
  names up to three of `occupying_plans` with their dates and counts the others
  ("Belegt durch", #3577). The dialog for an area larger than the whole bed
  names none.
- **Planting-plan table:** only previous crops are marked, because only their
  harvest has to end early: the "Ernteende" date gets a dotted underline in
  the theme `info` colour, and the whole cell shows the overlap lines as
  tooltip (`HarvestOverlapDateCell`, a `FullCellTooltip`). Follow-up crops
  stay unmarked in the table, so it stays calm; their line shows in the
  planting-plan dialog and the filter. The mobile cards keep a small info
  icon in the secondary line, for both roles. No chips or badges above the
  table. The filter panel's "Belegung" group offers "Ernteüberlappung", which
  shows previous and follow-up crops of allowed overlaps (kept in memory only,
  like the rotation filter). A table write that changes an occupied interval,
  area, or crop refreshes overlap information for plans on the affected beds.
  Moving a plan refreshes both beds. The refresh uses the current season's
  bed-filtered plan list, including visible carried-over plans, and discards
  responses superseded by another write or a project or season change.
- **Save check error:** the area dialog ("Die angegebene Fläche überschreitet
  die verfügbare Restfläche …") adds "Auf {Kultur} kann frühestens {n} Tage
  nach Erntebeginn ({Datum}) eine Folgekultur folgen." when the project allows
  a follow-up during the harvest phase. The row editor of the plan details does
  not: it has no dates, so its error names needed and free area only (#3354).
- **Save check of the planting-plan dialog:** creating a plan always runs it.
  Editing runs it (and fills a blank or `max` area with the free area) only when
  the form differs from the opened one in crop, bed, cultivation type, growing
  method, planning type, a date, or whichever of area and plant count was
  entered last (`planFormAllocationChanged`). Otherwise no area is sent, so a
  note on a plan of an overbooked bed can still be saved (#3452).
- **Planting-plan dialog** (`MobilePlanFormDialog`): an info Alert below the
  date and area fields, updated live when the dates, the area or the bed
  change (debounced `remaining-area` request).
- **Gantt (Anbaukalender):** the part of the previous crop's harvest bar after
  the actual harvest end is hatched (`Task.fadedTailFraction`, styled from the
  theme in `GanttChart.tsx`), and the tooltip adds "Ernte endet spätestens".
  After a drag the plans are refetched so other bars follow.
  **Shift period** checks the bed's area (#1519): while a bar is dragged,
  the planned position is compared with the other plans' firm occupancy of
  the same bed (`firmAreaShortage` in `bedCapacityStatus.ts`, from the list
  data, no request per pointer event). A shortage outlines the linked bars in
  the theme's error colour and adds "{Fläche} zu wenig verfügbar" to the
  tooltip and a polite live region; the capacity band, when shown, follows
  the dragged position. The drop saves with `check_bed_area=true`. A `409`
  keeps the bar at the dropped position and opens the table's
  `AreaValidationDialog` with the same figures and succession explanation.
  "Restfläche übernehmen" saves the dates and the remaining area in one write
  (the server recalculates the plant count and checks again); with no
  remaining area, or for plans with a `reduction_blocker`, the dialog explains
  and offers only Cancel. Cancel, Escape or closing restores the previous
  dates. Other plans are never changed. Resizing a bar is checked on the drop
  the same way, without the live indication.
  **Show area utilization** adds a capacity band to each visible bed. The band
  estimates free area within the selected season by counting each plan's
  stored area once through its inclusive occupancy end, including carried-over
  plans. An unfilled band means the whole bed is available, hatching indicates
  partial occupation, and solid grey means the bed is full. Band width shows
  how long the state lasts. Unknown area and planned overlaps beyond capacity
  have their own marks and explanations at the affected interval. The normal
  succession rule still governs whether a proposed planting can be saved.
  Hover for one interval, or select a band to inspect all its dated intervals.

Texts: "{Folgekultur} folgt ab {Datum} auf diesem Beet. Die Ernte muss bis
dahin abgeschlossen sein." on the previous crop, "Beginnt vor dem geplanten
Ernteende von {Vorkultur} ({Datum})." on the follow-up crop, one line per
plan. Severity info, not warning: the overlap is deliberate, allowed planning.

## Tests

`backend/farm/tests/test_bed_capacity.py` covers the rules (overlap only in the
soft stage → info, in the firm stage → error, harvest phase shorter than the
gap, switch off, gap 0, partial areas of several plans, several follow-ups on
one previous crop, the symmetric check, `remaining-area` and the list fields)
and, in `CalendarMoveCapacityApiTest`, the checked calendar write (conflict
figures, remaining-area save, revalidation, zero remainder, tightest day,
soft stage, carried-over plans, reduction blockers).
Frontend: `HarvestOverlapInfo.test.tsx`, `AreaValidationDialog.test.tsx`,
`plantingPlanSearch.test.ts`, `ganttChartUtils.test.ts`,
`bedCapacityStatus.test.ts`, `GanttChart.test.tsx`,
`TaskRow.linkedDrag.test.tsx` and `ProjectSettingsPage.test.tsx`; the
Playwright regression `e2e/gantt-move-capacity.spec.ts` drags a plan into a
valid slot, into a shortage (cancel and remaining area) and into a full bed.

### Local date-edit benchmark

Use a local checkout, the [guarded fixture procedure](work-execution-queue.md#local-test-data-handoff)
and a production frontend build served with `npm run preview`. From
`backend/`, preview both fixture sizes against the confirmed local database
and repeat each command with `--apply`.

```sh
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_planting_plan_edit_benchmark --username LOCAL_USER --database-name LOCAL_DATABASE --plans 24
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_planting_plan_edit_benchmark --username LOCAL_USER --database-name LOCAL_DATABASE --plans 640
```

Open the fixture's **Planting Plans** table in season 2026 at a desktop
viewport. In Planned, Actual and Combined, alternate March 8 and March 9 on
the first annual plan's planting date. Use double-click and Enter to open
the editor. For the missing execution date, search for **Benchmark missing
actual** and record its suggested date. Search for **Benchmark perennial
apple** to exercise the occurrence endpoint for an August harvest on a
carried-over plan. Clear search for the regular cases so the full table is
visible.

Warm each path once, then measure at least 12 saves with the same browser,
viewport and network conditions on both revisions. Time edit entry from the
input event to a focused field and the following paint. Time saves from Enter
to pending feedback, the write response, the paint with the confirmed value
and the end of background requests. Browser Performance and Network capture
rendering work, request counts and response sizes. Measure server time and SQL
separately to isolate request latency. Compare p50/p95 without establishing
environment-dependent timing assertions in CI.

### Local Crop Calendar capacity fixture

From `backend/`, preview the private fixture with your confirmed local database
name and an existing local username. After inspecting the target, repeat with
`--apply`.

```sh
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py seed_bed_capacity_acceptance --legend --username martin --database-name LOCAL_DATABASE
```

Open **Crop Calendar capacity legend acceptance** and turn on **Show area utilization**
in **Field occupancy**. Clear **Hide empty beds** to show the empty bed.
In April, check **Unused bed**, **Carrot and lettuce**, and **Full bed** for the
three legend states. The overlapping carrot and lettuce plans leave 2 m² free.
Select **Unmeasured planting** to see the missing-usage explanation. In May,
check **Succession during harvest**, where the plans sum to 12 m² on a 10 m² bed
during a permitted harvest overlap. Tab to a band and press Enter, or tap it on
a phone, to check the dates and amounts.
