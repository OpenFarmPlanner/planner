# Tasks: model and API

Issue #890 extends the existing `Task` and `/api/tasks/` endpoint. IDs, status
values (`pending`, `in_progress`, `completed`, `cancelled`), pagination, revision
history and the legacy `/openfarmplanner/api/tasks/` mount remain compatible.
The dashboard added in #891 consumes these persisted tasks; #893 generates
known planting-plan events automatically.

## Verification

[Task workflow verification](task-test-coverage.md) maps the integration contracts
to automated tests and records the deliberate edge-case policies for the epic.

## Ownership and relations

Tasks belong to a project and season. New API tasks require a season: pass
`season`, send `X-Season-Id`, or inherit the linked planting plan's season.
Legacy standalone tasks may retain a null season and remain accessible without
a season filter. Linked legacy tasks inherit their plan's season and crop in
migration `0127`; titles, descriptions, dates, statuses and IDs are preserved.
A legacy plan without a season leaves its task unassigned too.

`planting_plan`, `crop`, `field` and `assigned_to` are optional. A direct
field supports tasks such as fence repairs without a crop or planting plan. All relations must belong
to the active project; the assignee must have a project membership. A linked
plan and task must have the same season and, when a task crop is set, the same
crop. An explicit field must match the plan’s bed parent or its directly
assigned parcel. Creating a linked task defaults its crop from the plan. Explicit nulls
clear optional relations on updates. A removed user clears the assignee FK.
Tasks in soft-deleted seasons are hidden from list and detail reads, including
standalone tasks; restoring the season makes retained tasks visible again.
Deleting a plan keeps its tasks as standalone history: open, non-overridden
automatic work is cancelled, while manual, completed and overridden work is
preserved. Season deletion still records and removes linked plans/tasks as one
batch; restoring the season restores the original task IDs and states.

Any project member can perform CRUD through a session. Project comes from the
validated request context and cannot be reassigned by clients. Project-bound
API tokens retain their existing read-only task surface. Listing and detail
lookups are project-scoped; `X-Season-Id` additionally scopes both when present.

## Dates and generated identity

- `due_date` is the effective date exposed to existing clients.
- `calculated_due_date` stores the generator's baseline independently.
- `due_date_overridden` records whether a generated task's effective date was
  manually overridden. It distinguishes an explicitly cleared date from an
  absent override. Sending `due_date` on a generated task sets this flag, even
  when the date equals the baseline. Sending `due_date_overridden: false`
  without `due_date` restores the baseline. Editing status leaves both dates
  and the override unchanged. Manual tasks have no calculated baseline.
- `origin` is `manual`, `automatic` or `template`. API creation is manual;
  origin, calculated date and generator identity are server-owned read-only
  fields. Generators create the other origins internally.
- `(project, source_key, occurrence_index)` is unique when `source_key` is
  nonempty. A generator must include the plan and event/template identity in
  `source_key`; a repetition uses an index independent of its date. This keeps
  identity stable when dates move and gives each occurrence its own task ID
  and status. Empty source keys permit unrelated manual/legacy tasks.

The synchronizer (#894) updates only open, non-overridden effective dates and
preserves completed tasks. Templates (#895) and recurrence expansion/limits
(#896) use the same stable identity and preservation rules, described below.
Generation runs on
explicit write paths; no GET requests create tasks.

## Filters

`GET /api/tasks/` accepts exact `status`, `origin`, `season`, `crop`,
`planting_plan`, `assigned_to`, `field` and inclusive `due_date__gte` / `due_date__lte`
(ISO dates). Filters combine with AND and with the project/season context.
Invalid known filters and reversed date ranges return HTTP 400. Null dates do
not match date bounds. Without date bounds, undated tasks remain visible.

## Migration and rollback

`0127_extend_task_metadata` adds nullable relations and metadata, then backfills
only the new season/crop columns from same-project plans in batches. It does
not reinterpret existing tasks as generated or recreate records. Reversing the
migration removes the added fields, index and constraint while preserving the
original task rows and original columns; new metadata is lost on rollback.
The data reverse is a no-op because its columns are removed by the schema
reverse. Migration tests cover forward and backward preservation.


## Task dashboard (#891)

`/app/dashboard` keeps the existing project setup checklist and replaces its
read-only derived event preview with a persisted-task board. The legacy location-specific event preview remains a derived read-only view;
the board uses persisted generated events from #893.

The board loads all task pages through `taskAPI.listAll()` and uses the existing
project and active-season request headers. Crops, fields, beds, planting plans
and project members supply filter labels and card context. The frontend does not generate or synchronize tasks. Manual task forms are described below.

There are three columns: pending, in progress and completed. Cancelled tasks
remain stored and are omitted from this three-column work view. The page
heading is "Aufgaben" (en "Tasks"). Cards stay compact: title (plain text),
crop and field as links (crop → `/app/crops?cropId=…`, field →
`/app/fields-beds?highlight=field:…`), due date (or no date), optional assignee
and the manual date override marker. The origin (manual/automatic/template) is
not shown on the card (#948); it stays stored and appears read-only in the edit
dialog. Status PATCH requests send only `status`, leaving dates,
overrides and generator identity untouched. Moves are optimistic; a failed
request restores that task without reverting other tasks' concurrent changes.
An in-flight task cannot be moved again until its request settles.

Filters combine period, crop, field and
assignee, including unassigned. Date periods use local calendar dates, inclusive
custom bounds and Monday–Sunday for this week. Undated work remains visible
under all dates. Metrics reflect the filtered subset and count only unfinished
work. All filtering uses the complete fetched collection, not just visible
cards. Each column initially renders 30 cards and exposes a show-more control.

Each column is tinted by status (`palette.taskStatus`, #974); cards stay white.
"Reset filters" belongs to the filter area: beside the filter fields from `md`
(its place is kept while no filter is active, so the fields do not resize), and
beside the disclosure of the collapsed filter panel below `md`, so it works
without opening the panel. The board tells three empty outcomes apart: an
inverted custom date range (named as invalid, with counts shown as "–" and the
entered dates kept), no match for the active filters, and a season without
board tasks.

From the MUI `md` breakpoint (900px), the whole card is the dnd-kit drag
activator (there is no separate handle, #948): a mouse drag starts after 8px of
movement, a touch drag after a 250 ms long press, so quick swipes still scroll
the page. Presses that start on a link or button of the card (crop/field links,
card menu) or inside a portal opened from it never start a drag
(`components/tasks/taskDragSensors.ts`). Empty columns are valid drop targets. Below that width, including phone
landscape, the view is a single-column compact list with collapsible filters.
Every card has a keyboard-accessible status menu at every breakpoint. Visible
and screen-reader text is translated in every supported UI language. Load failures hide the
board and retain the shared retry flow; filters survive retry.


## Optional task-moving introduction (#897)

A dismissible, localized hint names one action the current layout offers: from
`md`, dragging between columns (worded as a long press when the primary pointer
is coarse); below `md`, where dragging is disabled, the card's status menu
(#974). The authenticated user's
`UserProjectSettings.task_drag_hint_done` flag persists through
`/auth/account/task-drag-hint/` and is included in `/auth/me/`. GET never creates
settings. POST accepts `moved` or `dismissed`, sets only that user's flag and is
idempotent. Migration accounts/0016 defaults existing users to an unseen hint;
rollback removes only the new preference.

Only a successfully saved drag retires the hint automatically; failed drops,
no-op moves and menu changes do not. Failed preference writes leave the hint
visible with a localized retry message. Session state is keyed by user, and
server state persists across devices/projects. Mouse/touch dragging remains
optional: every card's status menu works with keyboard and touch. Touch drags
keep their hold delay to allow normal scrolling over cards; live announcements
name tasks and destination columns, while failed saves announce rollback.

## Manual tasks (#892)

An incomplete project without a season or tasks keeps the existing focused setup
checklist. Once a season exists, manual tasks are available even without crops
or planting plans. The board's add button opens a task form when a season is active; without one
it opens the shared season-creation flow. Tasks may be saved without a date,
crop, plan, field or assignee. The form captures title (required, up to 200
characters), description, due date, status and optional relations. Selecting a
plan fills its crop and field; those controls are fixed until the plan is
cleared. Standalone field tasks use the new nullable `Task.field` relation.
The field filter uses the explicit field for standalone tasks. For a linked
task it uses the plan’s bed parent or directly assigned parcel. A continuing
individual planting can have tasks in the seasons where it is visible.
Migration `0129_add_task_field` is schema-only and reversible; rolling it back
removes field assignments while preserving tasks.

The card menu shows a non-interactive **Move to** heading above the two other
board columns (each with a decorative dot matching its column heading color;
the current column is omitted), followed by a divider and the edit and delete
actions.
Successful creates appear on the board (filters reset so the new task is not
hidden); edits retain active filters. Save failures leave the draft open.
Editing a generated task sends `due_date` only when it changed, preserving an
existing override/baseline when merely editing its text. Deletion requires the
shared explicit confirmation dialog, initially focused on Cancel; a failed
delete preserves the task and dialog. The editor uses a fullscreen layout below
900px, including phone landscape, with scrollable content and visible actions.


## Planting-plan events (#893)

`farm/services/tasks.py` resolves propagation start, direct sowing, transplanting
and harvest start from known plan dates. Plan cultivation type takes precedence;
otherwise effective crop cultivation/timing values apply, including inheritance
from a general crop to a variety. Own propagation needs a positive propagation
duration and never applies to bought-in transplants. Stored harvest dates take
precedence over computed fallbacks. Unknown dates or cultivation events are
omitted. Harvest end is available to the service as an explicit optional event.

Creation runs after planting-plan API creation, season copies, first-season
assignment and demo/hint seeding. Existing open-season plans are backfilled by
`0130_generate_plan_event_tasks`, using historical models and frozen timing
rules. The former overview tasks were computed in the browser, with no stored
rows to re-identify. Existing manual tasks are never reclassified or overwritten.
Backfilled events start pending, including past dates: a past deadline does not
prove the work was completed.

One-time events use `plan:<id>:event:<kind>` plus occurrence index zero. Creation
uses that unique identity and never replaces an existing task, status, title,
manual override or date. The synchronizer below reconciles subsequent changes.
Tasks in plans without an assigned season wait until first-season setup; legacy
linked manual tasks with a null season are assigned in place at that point.

Canonical generated titles are English API data. The UI translates recognized,
unchanged generated titles in de/en/fr/es; user-edited titles remain user text.
The editor preserves the canonical title when its localized display text was
not changed, just as it preserves an unchanged due date.

The data migration has an intentionally non-destructive reverse: the preceding
Task schema already supports all generated rows, so rollback retains work,
including any completion/override recorded after deployment. Reapplying the
migration preserves IDs through the unique constraint instead of duplicating
rows. Forward/backward/replay and inherited timing are covered by migration tests.

### Perennial harvest starts (#1459)

A plan stored as a perennial planting (`planning_type`, #2395) with an
effective annual harvest window has one harvest-start task
per eligible occurrence whose first day falls inside a configured season. The
task stays linked to the source plan and belongs to the season containing that
first day. A November–January occurrence keeps its November year as its task
index even when its eligible start moves into January. It shares the calendar's
eligibility, clearing date and effective yearly override. A perennial without
an annual window continues to use a one-time harvest event.

`0162_recurring_harvest_start_tasks` backfills the configured seasons and adopts
a matching legacy task in place. It preserves protected dates, status, deletion
markers and manual overrides while assigning the stable occurrence index.
Newly generated work starts pending. Saving a clearing date, actual planting
date, crop harvest default or yearly window recalculates only future open tasks
without a manual date override. Creating a season adds the tasks due in its
period. Deleting a season hides cross-season tasks for that period. Restoring
it brings back eligible work and fills tasks for its restored plans in periods
added while those plans were absent. Removing the recurring
window restores the one-time harvest start if the source plan has a future
harvest date that still needs a task. Editable tasks paused when switching
between one-time and annual schedules keep their IDs and statuses.
Propagation, sowing, transplanting and crop-template recurrences keep their
existing identities and schedules.


## Synchronization (#894)

Plan API updates reconcile event tasks under a transaction and a plan row lock.
Stable source keys and occurrence indices prevent duplicates across repeated saves.
Open automatic tasks receive the new calculated baseline; their effective date
moves only without a manual override. Completed and cancelled tasks retain dates
and status. Text edits, completion and overrides are never reset by synchronization.
Removed events cancel open non-overridden tasks; overridden dates and completed
work survive. Cancelled events are never implicitly reopened if they return.
Each actual automatic change records a task revision; no-op saves add no task history.

Deleting a generated task records a deletion and retains a hidden `deleted_at`
identity, preventing regeneration on later plan saves. The field is server-owned;
list/detail APIs exclude these rows. Manual tasks retain normal hard deletion.
Plan deletion detaches tasks, preserving completed/manual/overridden history and
cancelling other unfinished generated work. Planless historical source keys cannot
attach to a newly created plan. When a season and its plans are deleted, generated
tasks keep their identities as detached tombstones in the completed history batch.
Season recovery restores each task's original plan link and deletion state, including
an occurrence the user had already deleted. Linked manual tasks retain their
normal hard-deletion and recovery behavior. Recurrence expansion uses the
same per-occurrence identity policy. Schema migration 0131 adds the tombstone and
changes the plan FK to SET_NULL; rollback loses tombstone suppression metadata
and reinstates cascade deletion, so retained tasks should be reviewed before rollback.

### Crop changes (#3455)

A crop change that moves a plan's stored harvest dates synchronizes its harvest
tasks too: either growth duration, the harvest duration, the default cultivation
type, a growing method's durations, inherited values of the general crop, species
syncs, library updates and restoring a crop version. Open automatic one-time
harvest tasks follow the same rule as a plan change: the calculated baseline
always moves, the effective date only without a manual override, past tasks
included. Completed, cancelled and deleted tasks and fixed starts of harvest stay.
If the harvest becomes unknown (duration cleared), the task keeps its last date;
it is not cancelled, because a cancelled task never reopens. Template tasks follow
their existing rules above. Rows of the one-time tasks and of templates are loaded
and written per batch of 100 plans, so queries do not grow with each plan (plans
with an annual harvest window are still reconciled one by one). Tasks that were
already stale before this change are corrected by the next planning change of the
plan or the next timing change of its crop.

## Supplier details (#898)

Supplier-specific crop data is edited from its own crop-details section, outside
the general crop editor. See [Supplier seed status](supplier-seed-status.md#independent-editing-898)
for the independent PATCH contract and preservation of packaging/status data.

## Crop task templates (#895)

Crop details contain an independently saved Task templates section after the
scheduling windows, outside the crop editor. Its compact card follows the
Varieties section, with help, empty/loading/error states, an Add button and
per-template Edit/Delete actions. Rows display the reference event, signed day
offset, recurrence interval and ending condition. CRUD uses the existing
`/api/crop-task-templates/`, scoped to the active project,
with an optional exact crop filter. Templates belong to one active crop and cannot
be reassigned. Titles are required; descriptions are optional. Reference events
are propagation start, sowing, planting, harvest start or harvest end. Signed
calendar-day offsets range from −3650 to 3650; unknown/out-of-range dates produce
no task. Rules apply to that exact crop, not implicitly to related varieties.

Template creation/update reconciles existing assigned plans; new plans instantiate
their crop's templates. Tasks retain a nullable template FK and stable identity
`plan:<id>:template:<id>` with occurrence zero. Existing titles and descriptions
remain snapshots so custom edits survive; offsets/references update open dates
through the same override/completion policy as automatic events. Deleted templates
remain hidden tombstones: open non-overridden tasks are cancelled, completed and
manually dated work survives. Deleted task identities suppress regeneration.
Migration 0132 adds the template model and nullable task FK. Reverse removes
template rules and provenance, retaining task rows. Recurrence is described below.

Project-bound API tokens can list/read crop task templates; session-only CRUD
remains enforced and the public schema publishes only those two GET operations.

## Recurring tasks (#896)

Templates optionally repeat every 1–3650 calendar days. The existing signed day
offset sets the first occurrence. An inclusive harvest-start/harvest-end cutoff or
a count of 1–1000 ends the sequence; a missing required date creates no occurrences.
A rule may produce at most 1000 tasks per plan; larger expansions are rejected
transactionally instead of silently truncating. Plan creation is atomic with task
generation. Dates beyond the representable calendar are omitted.

Each row keeps its own completion/override and stable zero-based occurrence index.
Rescheduling moves open dates, and shortening a rule cancels surplus unprotected
rows. Completed/overridden/deleted/cancelled occurrences retain the same policy as
single events; cancelled occurrences do not implicitly reopen when a rule expands.
Disabling recurrence retains index zero and cancels surplus open rows. Migration
0133 defaults existing rules to a single occurrence; rollback drops rule settings
while preserving task occurrences and their history. Migration 0134 also enforces
positive bounded intervals and counts at database level.

### Yearly perennial task templates (#3072)

`CropTaskTemplate` adds `repeat_yearly` (boolean, default `False`),
`calendar_month_day` (`MM-DD`, validated against a leap year) and the
`calendar_date` reference event. The Repeat selector in crop details replaces the
checkbox with **Once**, **Every year** and **Every … days**. **Every year** is
offered when the crop's effective `planning_type` is `perennial` or it carries
effective perennial values (annual harvest window, standing time or first-harvest
delay, including inherited values), preselected for perennial-by-default crops,
and preserved when editing a saved yearly template after a crop changes to
single-cycle only.

- **Harvest events** (`harvest_start` / `harvest_end`) use each eligible annual
  window's start or end plus the signed day offset, including yearly overrides,
  first-harvest delay and clearing date. One-time and interval templates on plans
  with an annual harvest window also resolve against the first eligible window and
  belong to the season containing the due date.
- **Establishment events** (`propagation_start`, `sowing`, `planting`) repeat on
  the anniversary of the first due date (Feb 29 clamps to Feb 28 in non-leap
  years).
- **Date in the year** (`calendar_date`) uses the chosen `MM-DD` without an
  offset, valid only with `repeat_yearly=True`.

Yearly occurrences store the occurrence year in `Task.occurrence_index` (separate
from interval indices `0..999`) and belong to the active season containing the due
date; missing seasons skip generation until created. Single-cycle plans create at
most one occurrence for a yearly template. Creating, editing or deleting a template—and later plan updates such as editing `notes`—never
generates overdue tasks for past dates for yearly templates or one-time templates on
the annual harvest window (non-annual one-time and interval templates keep their prior
behavior; deleting a template still cancels its own open, non-overridden tasks, including past dates). Creating a season adds its yearly occurrences in bulk with a constant
query count independent of template count. Switching between `once`, `yearly` and
`interval` adopts matching rows in place without duplicating completed, overridden,
cancelled or deleted tasks. Migration `0225_crop_task_template_repeat_yearly` is
schema-only and reversible.

## Completing and reopening tasks in Graphic and growing-area details (#2710)

The Graphic selection sidebar (for beds, planting layouts and individual plants)
and the growing-area detail pages share `BedTaskList` and update status through
`PATCH /api/tasks/<id>/` with `status` only, leaving due dates, manual overrides
and other fields untouched.

In the Graphic sidebar, completed tasks appear below the open tasks (and below
`+N more`) in a collapsible group labeled with the existing completed-task count;
the group is omitted when no completed tasks exist and starts collapsed whenever
a selection opens or changes. Ticking an open task moves it to the top of the
completed group (ticked and struck through), opens the group and updates the open
count; when all tasks are done, the “no open tasks” text remains above the
completed group. Unticking a completed task (or choosing **Reopen** on a
growing-area detail page) restores `in_progress` if the task was completed from
`in_progress` in the current view, and `pending` otherwise. Cancelled tasks on
growing-area detail pages cannot be reopened, and users without completion
permissions see the completed group read-only without checkboxes or reopen
actions.

Checkbox controls in the Graphic sidebar carry accessible names for completing
and reopening without a visible tooltip so nearby headings and rows are never
obscured. If reopening fails because a directly assigned parcel is unavailable
on the task date (`_validate_task_field`), the task stays completed and the UI
shows a localized explanation without offering a retry; transient save failures
keep a retry action.

