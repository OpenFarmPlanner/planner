# Demo Project Template

OpenFarmPlanner defines its reusable demo project data in
`backend/farm/services/demo_project.py`.
Additional feature examples live in `backend/farm/services/demo_features.py`;
both are used by the same population transaction.

The service has two persistent-data entry points:

- `create_personal_demo_project(user=...)` creates one normal, editable
  project for the authenticated user and is used by first-project onboarding
  and the project switcher's explicit "load demo project" action.
- `create_or_reset_demo_project(...)` recreates the local demo fixture used by
  the `seed_demo_project` management command.

The template currently creates the `Solawi Sonnenacker` / `Sunny Acre CSA`
project with three locations, six fields, twenty beds, three suppliers, thirty-four
crop-library rows, seed package data for the planned varieties, and
sixty-nine planting plans across four seasons. The current season contains
twenty-four plans and the preceding season contains twenty-three, with
twenty-one two seasons back and one three seasons back. The following season
starts with no plans of its own and is available as a copy destination.
The season years are derived from today's date
(`demo_current_year()`), never hardcoded, so the history stays inside the
crop rotation check window in every year. `populate_demo_project` takes an
optional `current_year` for time-pinned specs; the E2E fixture endpoint
exposes it as `demo_year` (used by `e2e/germination.spec.ts`). The
cross-browser screenshot suite does not use the demo: it has its own fixed
dataset (see [testing-and-ci.md](./testing-and-ci.md), "Cross-browser
suite"), so enriching the demo never changes its baselines. Each plan's season is assigned during
fixture creation, so demo data never relies on the ordinary planting-plan API
accepting season-less creates. The crop rows deliberately include
selectable species entries plus varieties with different shared and own values
so the species → variety relationship can be reviewed in the UI. All personal
and guest demo records are project-scoped and owned by the receiving user
through a regular admin `ProjectMembership`.

### Graphical workspace walkthrough

Open Growing areas → Graphic in a personal or guest demo. The location
selector exposes the same three locations as the list hierarchy: Acker am Bach,
Hofgarten and Pachtacker Lindenhof (translated in localized demos). One location
fills the available canvas. Select another, zoom/pan/rotate, then switch between
List and Graphic: the selected location and its camera stay intact. The
Graphic toolbar's mode selector switches between Planning and Edit areas for
the selected location; selections open in the sidebar (bottom sheet on
phones). Add location is
available from the topbar in List and in Edit areas. Fullscreen stays optional.
Use the Graphic display dropdown in Pachtacker Lindenhof to compare all four
modes. Crops shows phase colors. Tasks and Crops & tasks use the most urgent
open task to color each bed. Crops & tasks also shows the crop and its phase
when the bed has room for labels. Click or tap the harvest bed, or focus it and
press Enter, to see its open tasks in due-date order. Select a placed layout
or an individual plant to inspect tasks for that planting plan. Each row shows
a completion checkbox for members with permission, the title and the due date.
The preview shows up to three tasks and expands the remaining ones in place.
Open the crop calendar and scrub the season slider to compare phases. Choose a
range spanning the earlier salad and the later crops in the succession bed.
The preview lists their occupation dates in order. Check that the harvest
bed's open tasks stay the same as the crop period changes. Reload after choosing
a different mode to verify that the display choice is remembered.
All three locations carry outer dimensions (Hofgarten 24 × 42 m, Acker am Bach
20 × 50 m, Pachtacker Lindenhof 24 × 55 m), so the graphic draws each location's
dashed boundary with free space around the saved plot positions and the list
shows their gross area (#1190). Each boundary origin is seeded 1 m above and
left of the plots, so in Edit areas every plot can be dragged within its site
but not past the dashed line.

For a parcel drag, choose Hofgarten and drag a parcel from its title strip.
Watch its beds follow while the pointer is still down. Drop it, switch to List
and back to Graphic, then reload to check that each bed kept its position
within its parcel. Escape during another drag restores the whole parcel.

Open the Graphic settings gear at the right end of the toolbar above the canvas. Path spacing shows 30 cm between beds and 75 cm between parcels in
Hofgarten. Acker am Bach demonstrates 45 cm and 100 cm.
Move a bed or parcel near its neighbour and check the gap shown on the canvas.
Hold Shift while dragging to place it freely. Restore defaults and Apply
changes the selected location's settings for later drags.

For layout warnings, choose Hofgarten in the local demo. Its three early beds
start with two clear paths. In Edit areas, hold Shift and move the middle
bed (Salat 2) towards a neighbour. Move a little to narrow the path and move
farther to overlap. The outline changes during the drag, and the Layout checks
button names the affected beds after the drop. To demonstrate a saved overflow,
increase that bed's width beyond the parcel width in List, then return to
Graphic. Reduce it again to restore a valid footprint.

Hofgarten shows shaded room around its three early beds and space outside the
parcels but inside the site boundary. The Graphic page help names both colors.
Open the site's Details from List to find 498 m² of free area outside parcels
under Geometry. The parcel's Details show the area without beds. In the current
demo year's early spring, Salat 1
has a planting scheduled from 18 February and Salat 2 has its first planting
scheduled for 22 March. Both measured footprints appear with the same styling
throughout that period.

Site conditions (#1075) are language-independent choices, so every demo
language shows the same values. Hofgarten is sunny, normal moisture, irrigation
available; Acker am Bach is sunny and moist without irrigation; Lindenhof
specifies nothing (shows "Not specified" in the filters). The polytunnel field
records its environment and overrides the soil moisture with dry, the
Frühbeete field is open field, the cabbage field overrides the soil type with
clay, and the herb bed overrides the inherited light with partial shade. Open
a bed's row menu → "Bed details" to see an inherited value and an override.
For the planting-plan retry, use a bed with plans in the active season. In local
browser developer tools, block the planting-plans list request and reload the
bed details. The rest of the details stay available. Unblock the request and
select Retry to see the plan links return.

The location selector and editing action are absent in List mode. At narrower
widths the shared topbar places graphical controls and the add action in a
wrapping row, and the canvas uses the remaining height. For manual review,
include phone landscape and a short desktop window, reach the final canvas
actions through their own scrolling control panel, and try Fit to contents
before and after resizing/fullscreen. No demo-data migration or new seed is
needed: the existing three-location fixture demonstrates the flow.

### Default bed dimensions

The demo proposes a length of 10 m and a width of 1.2 m when you add a bed or
open the bulk-create dialog. Project settings → General shows both editable
defaults. For example, Salat 1 in Hofgarten has its own dimensions. Open a
new-bed draft beside it to see the project values, then duplicate Salat 1 to
verify its dimensions are copied.

Open the Root Vegetables parcel at Creekside Field (Wurzelgemüse at Acker am
Bach in German) in the Growing Areas List and choose Add multiple beds. The
end of the parcel has room for multiple beds with the 10 × 1.2 m defaults and
the site's 0.45 m gap. Preview a group, save it, then switch to Graphic to see
its positions alongside the existing beds.

### Dated growing-area geometry

Every demo area is recorded from the start of the earliest demo season, three
seasons before the current one (`DEMO_PAST_SEASONS`), so each demo plan on a
bed finds that bed's width on its planting date
([#3228](https://github.com/OpenFarmPlanner/planner/issues/3228)). Demo projects
created before that keep the dates they were seeded with.

Pachtacker Lindenhof → Schlag Nord (North Plot) holds two beds that show dated
geometry ([#1634](https://github.com/OpenFarmPlanner/planner/issues/1634)).
**Erweitertes Beet** (Widened bed) was 10 × 1 m in the previous season and is
10 × 1.5 m from the current season's start under the same ID; its previous
season's peas keep their 8 m² on the 10 m² bed.
**Entferntes Beet** (Removed bed) is removed from the next season and keeps its
previous season's peas. Both beds have previous-season plans only, so the
current season's yield, seed, young-plant and rotation stories are unchanged. Select each season in Growing Areas → List to
compare the 10 and 15 m² sizes. The removed bed shows *Nicht mehr verfügbar*
in German in the next season and stays out of that season's bed picker.
Choose a physical change to apply new measurements from a season boundary.
Use **Correct measurements** to repair the measurements for the displayed interval.
Both carry explanatory notes in every demo language; Italian, Portuguese and
Dutch use the English template as a whole.

### Crop rotation story

The previous seasons rotate the plant families across the beds so the
[crop rotation check](./crop-rotation.md) has real history to read, and the
current season shows every rotation and bed-capacity case on purpose. The
full list, with culture, bed and expected status for a manual check, is the
"Demo cases" table in [crop-rotation.md](./crop-rotation.md#demo-cases).

The farm garden's North–South parcel rotation group connects North Early Beds
and South Polytunnel. Each parcel has three beds with distinct sizes across the
parcels. Open the following year's **Copy season data** action and use the
current season as the source. The preview shows both mappings, partial areas
scaled to the target beds and the plans that are already active in the target
season. The following season starts with no copied plans.

- **Hofgarten / Acker am Bach** keep the original story: most plans "passt",
  the spring and autumn lettuce on "Salat 1" flag each other (two plans of
  the same family in one year), tomato after tomato on "Tomatenreihe 1" is an
  accepted conflict (the plan note gives the justification), "Karotten 2" is
  newly established this season (see its bed note) and has no history, which
  checks as "passt", and
  "Gründüngung Reserve" carries Phacelia (a family without a break) and
  strawberries (no plant family recorded yet).
- **Pachtacker Lindenhof** (leased field, two plots of four beds) holds one
  teaching case per bed: potatoes against their own 4-year break, potatoes
  after zucchini (nutrient hint), broccoli after peas (no hint thanks to the
  legume), broccoli after mustard green manure, bush beans after peas (the
  peas' stricter break), leek after garlic planted last October, sweetcorn
  (no break; copied into next season it becomes the hint of the copy dialog)
  and zucchini back after the Cucurbitaceae break (the one plan three seasons
  back). The leek row's inline bed picker shows a partly occupied bed
  ("Zuckermais") and "Bohnen", where the leek starts on the first day after
  the bush beans' firm stage (harvest overlap, see
  [bed-occupancy.md](./bed-occupancy.md)); with "Folgekultur während der
  Erntephase erlauben" off, "Bohnen" is the bed without enough room.

### Recorded history never lies ahead

Actual dates, harvest records and crop losses are seeded only up to the day the
demo is created (server date, without the time-zone tolerance that
`farm/services/actual_dates.py` grants to user input). A crop that is sown but
not yet harvested keeps its past dates and has no later ones. A demo created
early in the year therefore has few or no records for the current season
([#3250](https://github.com/OpenFarmPlanner/planner/issues/3250)); the earlier
seasons still show recorded sowing, planting, harvests and losses. Task statuses
stay as described here; they are teaching examples, not recorded history.
Existing demo projects are not changed. A time-pinned `current_year` follows the
same cut-off, so its data is stable only once that year's records are past.

### Bought-in young plants

Three current-season plans use the cultivation type "Pflanzung mit gekauften
Pflanzen" (`purchased_transplant`): the tomatoes on "Tomatenreihe 2" and the
broccoli on "Brokkoli" and "Kohlbeet" (Lindenhof). They have no Anzucht and
no seed demand and fill the [young-plant demand](./young-plant-demand.md)
list with computed plant counts (both crops have spacing). The cultivation
type does not affect the crop rotation check, so the rotation cases below
are unchanged. `test_demo_project_lists_bought_in_young_plants` pins them.

The new field crops are plain Kulturen without supplier data; potato and pea
carry their own, stricter `rotation_break_years`. The rotation facts come from
the crops' own families and the seeded family defaults. No bed is overbooked
in any season. `DemoRotationCasesTests` in
`backend/farm/tests/test_demo_project.py` pins every case, so a template
change that breaks one fails the build.

The demo data exists in German, English, French and Spanish. The authenticated
API and guest demo resolve the language from the request/UI language and create new demo
projects with matching project, location, field, bed (name and note), crop,
plan-note text, tags, companion notes, germination instructions, manual tasks
and task templates. Existing demo projects are user-entered project content after
creation and are not translated in place. Demo crops are linked to
`CropSpecies` when a matching species exists, so planning read views can show
localized crop names without rewriting the stored demo records. Catalog-owned
names retain the ordinary API fallback when the shared catalog lacks a translation;
demo creation never seeds or rewrites global species translations. Supplier brands,
cultivar names, botanical names, identifiers, enum codes and agronomic values
are not translated. Automatic task event titles use the existing UI translations.
The demo grows two lettuces instead of the broad species "Salat": a butterhead
lettuce (Kopfsalat, with May King) and a leaf lettuce (Pflücksalat, with Lollo
Bionda). Each links only to a published species that carries that name itself.
A synonym does not count, because "Kopfsalat" is also a synonym of "Salat".
While such a species is missing, the general crop and its variety stay unlinked
and the variety stores its own copy of the general values (including germination
data and timing windows), as it cannot inherit them. If the crops are linked to a
species later, the copied values count as the variety's own, so later edits of the
general crop no longer reach them. "Reset demo data" applies the current template; other existing projects
are not changed.

The management command defaults to German for existing screenshot workflows and accepts
`--language en`, `--language fr` or `--language es` for localized fixtures.

Language resolution uses the shared request order (explicit query, account
preference, browser header), retaining German for missing or unsupported codes.
`resolve_demo_language` validates the full project and feature bundle against
the English shape, including all names and descriptions. A supported language
with missing/blank content falls back to the entire English dataset, rather than
mixing individual fallback strings. Add future content to `DEMO_TEXT`,
`FEATURE_TEXT` and the project name/description maps; population logic and command
choices are shared. A parity test requires a complete bundle for every supported
UI language. Loading an existing personal demo in that language is idempotent;
switching languages creates or returns the corresponding demo without rewriting
the other project's content or edits.

The public landing page also starts an isolated anonymous guest project from
this template. Guest workspaces are editable but session-bound, reset on the
next browser session, and removed after their short server-side retention
period by `cleanup_guest_demo_sessions`. This is separate from the persistent
personal demo project.

## Recent feature coverage

An audit of features added since the previous dataset update (#808) found that
tasks, companion planting, tags, botanical names, timing windows, germination
and supplier seed statuses lacked examples. The template now includes:

| Feature | Demo examples |
| --- | --- |
| Task dashboard and manual work | Seven manual tasks: all four statuses, overdue/today/upcoming dates, an undated unassigned task, crop work and field-only fence maintenance. Dated tasks are assigned to the owner. |
| Automatic plan events | The task service generates them for every plan through `generate_tasks_in_bulk`, sharing the normal inheritance index. Past generated dates start completed; future dates stay pending. One completed current-season event has a manually adjusted date to demonstrate override preservation. |
| Independent task templates | A carrot fleece task two days before sowing; three weekly tomato-tying occurrences; monthly strawberry mulch checks through harvest end. Each occurrence has its own ID and completion state. |
| Explicit rows (#961) | The current-season carrot plan on "Karotten 2" records 4 rows of 10 m: 40 planned row metres and 1,000 plants from the inherited 4 cm in-row spacing. Every other plan without a placement keeps the area estimate. |
| Placed crop layouts (#1582) | In Graphic → Crops or Crops & tasks, "Karotten 1" carries generated rows over 20 m of the bed (3 rows at the inherited 25 cm row and 4 cm in-row spacing, 1,500 plants), and "Rote Bete" a placed 20 m area block after the first 5 m that keeps its area estimate. Select either layout to resize it at its handles or edit its exact values in the inspector. |
| Botanical names and tags | General crops carry botanical names. Fruiting, storage, winter and green-manure tags demonstrate inherited variety values and the crop filters. |
| Companion planting | Good and bad crop pairs, a whole-family relation and a free-text flower strip. These are illustrative farm-entered relationships, not universal agronomic recommendations. |
| Timing windows | Tomato propagation/planting, two lettuce sowing windows, ISO-week planting windows, carrot sowing and a garlic window crossing the year boundary. Varieties inherit their general crop's windows. |
| Germination | Tomato, lettuce, carrot and cucumber carry temperatures, germination days, light/dark requirements and instructions. Their plans can display expected emergence. |
| Seed demand | Every sown crop of the current season has a computed amount: the varieties count with the seed rate inherited from their Kultur, bush beans and sweetcorn are sown by weight or per m², leek per m² of bed. Potatoes (tubers) and strawberries (planted) deliberately have no seed rate and show the "not calculable" reason. Bush beans, leek, sweetcorn and phacelia have no supplier and show the "Lieferant zuordnen" state; the planned varieties carry package sizes, so several rows show a package suggestion. `test_demo_project_shows_a_computed_seed_demand_for_every_sown_crop` pins it. |
| Supplier offers | Organic, in-conversion, conventional and unknown seed statuses; all exemption-note states; two offers with different prices for Roma tomatoes and Nantaise carrots. The existing preferred supplier and package data remain intact. |

The earlier bought-in-young-plant, crop-rotation, harvest-overlap and growing-area
layout stories remain unchanged and retain their existing regression tests.
Spreadsheet editing and import/export use the same populated crop rows; they do
not need separate seed records. Onboarding hints retain the user's preferences;
loading a demo does not reset previously dismissed hints.

Normal demos use today's date for manual task examples and the current season.
For time-pinned callers, `current_year` also fixes the task reference date to
May 15 of that year. This keeps fixture data independent of the day tests run.
Stored example text follows the selected German, English, French or Spanish
demo template.

Open Farm Garden in the graphical Growing areas view. Choose **Graphic display** →
**Tasks**.
Lettuce 1 is overdue, Tomato Row 1 is due soon, Lettuce 2 is due later,
Herbs & Chard has open work without a date, and Cucumber Row is complete.
Tomato Row 2 has no applicable tasks. The fence task on the leased North Plot
stays on the task board. Open a bed's details to complete one of its tasks.

In Farm Garden, open **Individual plants** with the tree button on a wide canvas
or from **More canvas tools** when actions are grouped. Select the North Early
Beds plot. Its three Topaz apple trees share one plan, with
an estimated canopy diameter of 3.8 m. The apple crop and its Topaz variety
are both planned as a perennial planting
([#2395](https://github.com/OpenFarmPlanner/planner/issues/2395)). Their stems retain their IDs as the
planting continues into the following season. Select a stem to inspect its
coordinates. While editing, the panel separates the planting plan from the
placement: **Place plants on the map** is the main action, and exact X/Y
entry stays available under **Enter coordinates manually**
([#1575](https://github.com/OpenFarmPlanner/planner/issues/1575)). In
graphic edit mode a stem can also be dragged directly. The nearby lettuce
beds retain their ordinary capacity.

The explicit command-line public-library fixture also copies botanical names,
germination fields and shareable general-crop companions. Project-only tags,
timing windows, supplier statuses and tasks stay private. Guest and personal
demo creation do not publish entries or fabricate global moderation/sync state;
visitors can explore the actual library through its existing guest permissions.

All examples are created before `demo_seeded_at` is written, so seeding does not
count as user activity. An explicit reset removes tasks (including legacy tasks
without a season), task templates and stale history only in the target project.
Population is atomic: a failure restores the previous dataset. Merely loading
an existing personal demo remains idempotent and preserves user edits.

Migration `0135` adds the seven standalone work examples to older seeded
German/English demos that have no manual tasks and no task revision history.
It uses migration-day dates and the latest non-deleted season (the overview's
default), even when that season's planting plans are already past. It preserves
all existing generated tasks, crops, plans and project metadata. Demos with
manual work or recorded task edits/deletions, inactive/deleted projects and
projects without a season are skipped. Rollback retains the examples because
users may have edited them. No demo is reset.

## Public demo architecture

OpenFarmPlanner can provide a public demo with the current codebase. The
recommended and implemented architecture is an isolated anonymous guest
workspace per visitor:

- The landing page starts the demo through
  `/api/auth/guest-demo/start/` and routes the visitor directly into the app.
- The backend creates a random temporary user, a random temporary project, a
  normal project membership, and demo data from the same reusable template as
  onboarding and screenshots.
- The temporary project is editable so visitors can test real workflows, but
  all records remain separated from production user projects by the normal
  project tenant boundary.
- Guest sessions expire after 8 hours and are deleted, together with their
  user and project data, by the `cleanup_guest_demo_sessions` management
  command. Production cron should run this command regularly; the ops repo
  schedules it every 30 minutes.
- The frontend stores the guest session id in `sessionStorage`. A new browser
  session starts a fresh workspace instead of reusing old demo data.
- Opening `/login` or `/register` during a guest demo ends the demo through
  the same `endGuestDemo` cleanup as "Demo beenden" (falling back to a plain
  logout) and shows the form, instead of the "already signed in → app"
  redirect. The check uses the backend's `is_guest_demo` flag; real accounts
  are still redirected (`useEndGuestDemoOnAuthPage` in `frontend/src/auth/`).
- Because a guest workspace is deleted without a trace, every start and, on
  deletion, whether the guest changed anything is booked to
  `GuestDemoUsageDay`, an anonymous per-day counter read by the admin
  engagement dashboard (see the README section "Aggregated Usage Insight and
  Privacy"). All deletions go through `delete_guest_demo_session`, which books
  the counter before the project's revisions are gone.

Alternatives considered:

- **Public shared demo account:** Low implementation effort, but every visitor
  would see and edit the same data. This creates data-loss, vandalism, privacy,
  and credential-sharing problems.
- **Read-only demo mode:** Safe and cheap to maintain, but it does not let
  visitors try the spreadsheet editing, planning, and project-management flows
  that define the product.
- **Separate periodically reset demo database:** Strong isolation, but it adds
  deployment complexity, data synchronization, and another operational surface
  for a small project.
- **Anonymous per-session guest workspace:** Slightly more backend work, but it
  reuses the existing tenancy model and demo template, gives realistic editable
  behavior, and keeps operations simple through automatic cleanup.

Risk controls:

- Demo start is rate-limited through `GUEST_DEMO_THROTTLE_RATE`
  (`10/hour` by default outside development, `1000/minute` in development).
- Guest users cannot create additional projects, send project invitations,
  accept invitations into real projects, change account email/password,
  request account deletion/export, create public profiles, upload media,
  publish to, edit, revert or unlink from the public crop library (pushing a
  crop's changes to its entry included), write public-library discussions or
  change proposals, create crop-species proposals, or request moderator access.
  The backend rejects these with `403` and code `guest_demo_restricted`
  (`accounts/demo_access.py`).
- The frontend explains these limits instead of surfacing a generic error.
  `useGuestDemoGuard` (`frontend/src/auth/`) is the single entry point:
  actions stay visible so the demo shows what the app can do, and triggering
  one shows an info snackbar (`blockInGuestDemo`). Pages that are mostly
  read-only for guests also show a `GuestDemoNotice` info box: the public crop
  library (edit/translate/revert disabled, discussion read-only), account
  settings, and the invitation card in project settings. Publishing, pushing
  to and unlinking from the library on the crops page, creating projects and
  uploading note photos are gated by the snackbar; importing from and pulling
  updates out of the library stay available. As a fallback,
  `extractApiErrorMessage` and the auth client map `guest_demo_restricted` to
  the same localized message (`common:guestDemo.restricted`). A new
  backend restriction should get a matching frontend gate.
- Demo-created users use `example.invalid` email addresses and unusable
  passwords.
- Data growth is bounded by the start throttle, the 8-hour retention window,
  and the scheduled cleanup command.

Expected implementation effort for this architecture is low to medium because
it reuses existing project scoping, authentication sessions, and demo seeding.
The main ongoing maintenance cost is keeping the demo template realistic and
ensuring the cleanup cron remains deployed.

`/demo` is the shareable public entry point for emails and software
directories. It deliberately does **not** auto-start a guest session on page
load: email clients, link scanners and preview bots may request the URL, and a
GET request must not create temporary projects or consume the guest-demo rate
limit. Visitors explicitly start the demo from the page, which then uses the
same guest-demo API flow as the landing-page button. The route is reachable but
non-indexable (`noindex` at runtime and disallowed in `robots.txt`) because its
purpose is direct sharing rather than search traffic.

The frontend opens the first-project onboarding automatically only while the
authenticated user's project membership list is empty. Loading the demo project
from the project switcher remains a separate action.
The onboarding screen itself stays focused on starting a project. Deleted
projects are restored or permanently deleted through the project switcher's
trash entry, which opens the existing project trash view.

## Speed of a demo start

A visitor waits for `populate_demo_project`
([#3397](https://github.com/OpenFarmPlanner/planner/issues/3397)), so it writes
through the ordinary models and services but avoids repeated work:

- Seasons and crop species are looked up once each.
- Planting plans, layouts, seed packages and supplier data are inserted
  together. For plans, the demo first derives what `PlantingPlan.save()` would.
- Growing areas record their first geometry versions in one batch
  (`batched_initial_versions`).
- `generate_tasks_in_bulk` inserts the tasks and their history of new plans
  together. Plans that already have a task, and recurring harvests, take the
  per-plan path.
- While the crops are seeded, the project has no planting plans.
  `seeding_before_plans` states that, so `Crop.save()` skips looking for plan
  dates and harvest tasks to adjust. It still records its history entry.

`GuestDemoStartQueryTests` in `backend/accounts/tests/test_guest_demo.py` caps
the queries of a demo start. Insert new demo content in bulk rather than raising
the cap.

`populate_demo_project` sets `Project.demo_seeded_at` when it has finished.
Seeding records a "created" revision per crop through `Crop.save()`; the
marker lets usage statistics tell those apart from later user changes.

To adjust the template, update the specs in `demo_project.py` and extend the
focused backend tests in `backend/farm/tests/test_demo_project.py`. A template
change reaches only newly seeded projects; if the old values break a rule
(e.g. fractional seeds per plant, repaired by migration
`farm/0119_repair_demo_fractional_seeds_per_plant`), add a data migration that
matches the exact old values in projects with `demo_seeded_at` set, so nothing
a user typed is rewritten. The project
API behavior is covered in `backend/farm/tests/test_projects_api.py`; the
frontend onboarding choice is covered in
`frontend/src/__tests__/ProjectSelectionPage.test.tsx` and
`frontend/e2e/onboarding-demo-project.spec.ts`.

Local checks:

```bash
cd backend
pdm run test farm/tests/test_demo_project.py farm/tests/test_projects_api.py

cd ../frontend
npx vitest run src/__tests__/ProjectSelectionPage.test.tsx
npx playwright test e2e/onboarding-demo-project.spec.ts
```

For the standalone local demo user/project used outside onboarding:

```bash
cd backend
pdm run python manage.py seed_demo_project
pdm run python manage.py seed_demo_project --project-slug sunny-acre-csa --language en
```

The standalone command also refreshes matching public crop-library demo rows
from the same project data by default, copying only public-safe agronomic
fields and leaving supplier/package data out of the public library. Use
`--skip-public-library` when you only want to reset the project-scoped demo
workspace.

### Numeric row suggestions

To try both row directions with private local data, run the following from
`backend` with an existing active local user and the exact configured local
database path or name. The first run previews the two plans. Add `--apply` to
create the project `Reihenvorschläge testen`. Repeating it keeps the project
and any edits made during testing. The crop belongs only to that project.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_numeric_row_acceptance --username LOCAL_USER --database-name LOCAL_DB
```

Open the carrot plans and choose **Reihen festlegen** in plan details. The
10 m × 1.88 m bed has 16 m² allocated, giving six 10 m rows and 1,500 plants.
The 1.2 m × 3 m bed is fully allocated, giving four 3 m rows and 300 plants.
Switch direction, change a spacing, restore defaults and cancel. Reopen to
check the original allocation and try saving and reloading the draft.

In the same fixture, save the numeric rows on the long bed and choose
**Grafisch platzieren** from the plan details. The Graphic toolbar shows
length, width and **Pflanzabstände** with the inherited 0.04 m and 0.25 m
values. Save the placement and reopen it in Graphic. Move the pattern
sideways across the available bed width by dragging or using an arrow key.
After reload, verify the placement, plant count and row metres. Try Undo
and Redo before reloading. On a phone and in fullscreen, the same spacing
popover and dimension fields remain available.

The demo’s **Karotten 1** has the 20 m pattern ready to inspect. In
**Kulturen** and **Kulturen & Aufgaben**, zoom from the footprint through the
row lines to the planned plant centres. The crop and variety appear once when
space permits. Click a centre to select the whole pattern, change the spacing
in the inspector and press Enter, then undo with Ctrl/⌘+Z and verify the
original pattern after reload. **Aufgaben** shows the task summary.

For a correction after recorded work, open a placed plan in the local fixture
and record an actual sowing date in plan details. Select the pattern in
Graphic and resize it at its handles. Review the date and changed estimates,
cancel once, then confirm and verify that the date is still saved. Record a
plant loss and try a proposed plant count below that amount. The correction
identifies the incident and leaves the existing allocation in place.

### Measurements in two Graphic tabs

Use an existing active local user and the exact configured local database name
or path. From `backend`, preview the project and repeat the command with
`--apply` to create it. Running it again preserves your changes.

```bash
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_graphic_measurement_acceptance --username LOCAL_USER --database-name LOCAL_DB
```

In `Grafikmaße in zwei Tabs`, open **Anbauflächen → Grafik → Maßhof** in two
tabs. Choose **Abmessungen bearbeiten** on `Zwei-Tab-Parzelle` in both tabs.
Set the length to 17.5 m in the first and only the width to 14.5 m in the
second. Save the first tab, then try saving the second. It keeps the proposed
width and offers **Aktuelle Maße prüfen**. The saved parcel is still 17.5 m
× 15 m. Review the saved dimensions and save again to get 17.5 m × 14.5 m.

To check leaving an unsaved draft, enter a new length and click **Liste**, or
press **L** while focus is outside a text input. **Weiter bearbeiten** returns
to the draft and keeps the value. **Verwerfen** opens List and the saved
dimensions remain in place. Reopen Graphic to start from those measurements.

The same project supports exact positions. In **Flächen bearbeiten**, open
**Position bearbeiten** from the menu of `Nordbeet`. Enter X = 2.00 m and
Y = 1.20 m from the parcel's top-left. Verify the values in the dialog after
reloading and rotating. Undo and redo the move. Try coordinates outside the
parcel, and repeat on a phone in fullscreen. In view mode, focus the canvas
and try **0**, **1** with a single area selected, **R**, **Shift+R** and **F**.

For the position-lock upgrade check, prepare a disposable copy using the
previous release. In addition to the measured parcel and bed, use the
fixture's planting-plan flows to place a stem and a crop pattern. Save a
position lock for each of the four objects and record their positions.
Stop the old application, upgrade the same local database through migration
`0186`, and reopen Graphic. Compare the saved geometry first, then move the
objects in their usual editing modes. Check relative child positions after
moving the parcel, then undo, redo and reload.

For the Edit areas check, use a measured bed in the same local project.
Click the bed in Graphic view and press **Entf**. The bed stays in place. In
**Flächen bearbeiten**, click it again and press **Entf** to open the checked
removal. Cancel, then compare the result with **Entfernen** in the context
menu. Repeat with two compatible selected beds, and verify that the dialog
lists those beds. Select an input and use Entf to edit its text. Add location
appears in List and in Edit areas. Planting plans and task actions stay
available in Graphic view.
