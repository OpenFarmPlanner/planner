# Architecture Overview

OpenFarmPlanner is a Django REST Framework backend plus a React/TypeScript
single-page frontend, in one repository. This doc gives a developer or AI
agent enough of a mental model to navigate the codebase and reason about
where a change belongs. For setup/commands see the root
[`README.md`](../README.md); for the data model see
[data-model.md](./data-model.md).

## Tech stack

**Backend** (`backend/`)
- Python 3.13+, Django 5.2, Django REST Framework
- SQLite by default in development, PostgreSQL supported via env config
- PDM for dependency/script management (no `pip`/`requirements.txt`)

**Frontend** (`frontend/`)
- React 19 + TypeScript, built with Vite (installable PWA — see [pwa.md](./pwa.md))
- Material UI (MUI + MUI X DataGrid)
- React Router (data router API, `createBrowserRouter`)
- Plain `async`/`await` + component-local `useState`/`useEffect` for data
  fetching — there is no React Query/SWR/RTK-Query layer
- Vitest + Testing Library (unit/integration), Playwright (E2E)

## Repository layout

```text
backend/
  accounts/     # User account lifecycle: activation, password reset, deletion, consent
  farm/         # The core domain app: locations/fields/beds, crops, planting plans, seed demand, history
  crops/        # Public Crop Library boundary: official species list, translations, moderation (see crop-library-architecture.md)
  notifications/ # Generic per-user in-app notifications (see notifications.md)
  config/       # Django settings, URL roots
frontend/
  src/
    pages/            # One file (or small cluster) per route/screen
    components/       # Shared UI, including the custom data-grid layer
    api/               # httpClient (axios) + per-domain API modules + shared types
    auth/              # Session/auth context, CSRF handling, ProtectedRoute
    focus/, commands/  # Keyboard focus regions and the command/shortcut system
    crops/, crop-library/  # Project crop UI vs. the (not yet public) Crop Library UI
    notifications/     # Topbar bell (full layout) / "Mehr"-menu entries (compact) + API client
    i18n/              # Translation resources + language resolution/switcher (German, English)
    gantt-chart/       # Vendored third-party Gantt component (MIT, see its own README)
  e2e/                 # Playwright end-to-end tests
docs/                  # This documentation
```

## Backend structure

- **`farm`** is the main domain app: nearly every model and viewset for
  locations, fields, beds, crops, suppliers, planting plans, tasks, seed
  demand, and history/versioning lives here. Models live in the
  `backend/farm/models/` package (one module per domain: `base.py`,
  `projects.py`, `structure.py`, `crops.py`, `planning.py`, `notes.py`,
  `history.py`, `feedback.py`, all re-exported from `models/__init__.py`); views and
  serializers are organized into matching domain packages inside the app:
  - `farm/common/` — shared API plumbing: `ProjectScopedMixin`/
    `ProjectRevisionMixin` (`mixins.py`), shared serializer fields
    (`serializer_fields.py`), and the version endpoint (`views.py`).
  - `farm/history/` — the entity-revision engine (`records.py`,
    `restore.py`) plus the project/global history API endpoints.
  - `farm/projects/` — projects, memberships, invitations, and
    invitation email delivery (`emails.py`).
  - `farm/structure/` — locations, fields, beds, and bed/field layouts.
  - `farm/crops/` — crops, suppliers, seed packages, seed demand,
    and the public crop library endpoints.
  - `farm/planning/` — planting plans, tasks, and the yield calendar.
  - `farm/notes/` — media uploads and note image attachments.
  - `farm/feedback/` — the in-app feedback endpoint (`POST /api/feedback/`):
    it stores one `Feedback` row and emails it to `SUPPORT_CONTACT_EMAIL`
    with an `[Feedback] <category> – <project>` subject. When the user allowed
    contact, the account email becomes the mail's `reply_to`; without that
    consent no email address is attached to the feedback at all. A failed
    delivery is reported as `email_delivered: false` and never loses the
    stored row.
- **`accounts`** owns the Django `User` lifecycle: registration/activation,
  password reset, per-user project settings (`UserProjectSettings`:
  default/last project, UI language, account-wide discovery hints),
  account deletion with a grace period, self-service
  personal data export, and document-consent tracking. There is no custom
  `AUTH_USER_MODEL`. Sign-in with Google/Microsoft is layered on top via
  django-allauth, which contributes only the provider handshake and the
  external-identity records — the session, the account state, and the
  account-linking rules stay in `accounts`; see
  [social-login.md](./social-login.md).
- **`crops`** is the public Crop Library boundary. It owns `CropSpecies`
  (the official, language-independent species list), `CropSpeciesTranslation`,
  and `PublicLibraryModeratorRequest`, and serves three mounts:
  `/api/crop-library/` (a read-only view over `farm.PublicCrop`),
  `/api/crop-species/` (species list, proposals, moderator approve/reject) and
  `/api/public-library/moderator-requests/`. `PublicCrop` itself
  deliberately stays in `farm.models`. The dependency direction is meant to be
  one-way (crops must not depend on farm planning) and mostly is, with two
  documented exceptions noted in
  [crop-library-architecture.md](./crop-library-architecture.md) §3.
  `/api/crop-library/` exists *alongside* the older `/api/public-crops/` endpoint,
  which is still the one the frontend actually uses.
- **`notifications`** is a small, domain-agnostic app: one `Notification`
  model plus `/api/notifications/`. It knows nothing about crops or projects —
  producers pass a type, a context payload and an optional target reference,
  and the frontend decides what to render and where to link. See
  [notifications.md](./notifications.md).
- Views follow a thin-view convention (CLAUDE.md): business logic goes into
  `backend/farm/services/*.py` (e.g. `bed_capacity.py` for bed-area
  math, `services/seed_packages.py` for the seed-package optimizer,
  `services/crop_companions.py` for companion planting,
  `services/public_crops.py` for the publish/import bridge) rather than
  living in view methods.
- Physical measurements (area, spacing, seed rates) are stored in SI units
  internally (m², m, g) and converted only at API/serializer boundaries —
  see [seed-demand-calculation.md](./seed-demand-calculation.md) for the
  seed-amount/package-unit conversion specifically.

## Frontend structure

- **Routing** (`App.tsx`) and the navigation shell
  (`navigation/RootLayout.tsx`, with the shared topbar-action types in
  `navigation/topbarTypes.ts`): a single data router. Public routes
  (`pages/public/` — landing/imprint/privacy, `pages/auth/` —
  login/register/activation/password reset) render outside any auth check.
  Everything under `/app/*` is nested inside a single `<ProtectedRoute />`
  element, which gates on auth-loading state, redirects unauthenticated
  users to `/login`, and — before rendering the app — forces acceptance of
  any pending legal consents via `<ConsentGate />`.
- **Pages** (`frontend/src/pages/`), one per main route:

  | Page | Route | Purpose |
  |---|---|---|
  | `Dashboard.tsx` | `/app/dashboard` | Task dashboard with status board, compact mobile list and setup checklist |
  | `Locations.tsx` | `/app/locations` | Manage farm locations (Standorte). **Not linked in the navbar** — route and component still exist, kept for potential future use, but there is currently no in-app way to reach this page. |
  | `FieldsBedsPage.tsx` / `FieldsBedsHierarchy.tsx` / `GraphicalFields.tsx` | `/app/fields-beds` | Fields & beds: hierarchy (tree) view and graphical (map) view |
  | `Crops.tsx` | `/app/crops` | Manage the project crop library; Public Crop Library import/export and version history |
  | `crop-library/pages/PublicCropLibraryPage.tsx` | `/app/crop-library` | Full public Crop Library workspace: browse, import, discuss, edit, version history |
  | `crop-library/pages/PublicLibraryModerationPage.tsx` | `/app/public-library-moderation` | Moderation queues: species proposals, moderator-access requests, removed entries |
  | `PlantingPlans.tsx` | `/app/anbauplaene` (alias `/app/planting-plans`) | Spreadsheet-like editable grid of planting schedules |
  | `GanttChart.tsx` | `/app/gantt-chart` | Bed-occupancy timeline / seedling calendar |
  | `YieldOverview.tsx` | `/app/yield-overview` | Aggregated harvest/yield overview |
  | `SeedDemand.tsx` | `/app/seed-demand` | Seed quantity/package requirement per crop |
  | `Suppliers.tsx` | `/app/suppliers` | Manage seed/plant suppliers |
  | `ProjectSelectionPage.tsx` | `/app/project-selection` | Pick/create/restore a project |
  | `ProjectSettingsPage.tsx` | `/app/project-settings` | Name/region, season pattern, members & invitations, delete project |
  | `AccountSettingsPage.tsx` | `/app/account-settings` | Account details, login methods, API tokens for external tools, language, data export, deletion |

  (`pages/InvitationPage.tsx`, an earlier, unrouted invitation-accept
  implementation superseded by `InvitationAcceptPage.tsx`, was confirmed
  dead — nothing in `App.tsx`'s router referenced it — and removed.)

- **Page sub-components**: the largest pages are being decomposed by
  extracting purely presentational blocks (dialogs, menus, filter bars)
  into per-domain component folders — `components/planting-plans/` for
  `PlantingPlans.tsx`, `components/gantt/` for `GanttChart.tsx`. The
  pattern is deliberate: all state and handlers stay in the page; the
  extracted components only render props. Stateful-hook extraction from
  these pages is avoided because it breaks React Compiler analysis.
  Pure calculations can also live in focused modules: `crops/cropFormDraft.ts`
  owns form draft construction while `CropForm` keeps every hook, handler and
  rendered element. The [frontend hotspot audit](frontend-hotspots.md)
  records measured coupling, the selected boundary and deferred extractions.
- **API layer** (`frontend/src/api/`): `httpClient.ts` is the one shared
  axios instance; a single request interceptor attaches `X-Project-Id`
  (read fresh from `localStorage` per request) and `X-CSRFToken`.
  `api.ts` groups REST calls into per-domain objects (`cropAPI`,
  `plantingPlanAPI`, `seedDemandAPI`, ...) on top of that client.
  `auth/authApi.ts` is a **separate**, hand-rolled `fetch`-based client used
  only for auth endpoints (login/register/session), independent of the
  project-header interceptor. This means there are two independent
  error-message-normalization implementations (`api/errors.ts` for the
  axios client, `authApi.ts`'s own for the auth client) — a known
  duplication, not a bug, if you're looking for "the" error handler.
- **i18n**: one JSON namespace per feature area under
  `frontend/src/i18n/locales/{de,en,fr,es}/`, with key parity between the
  bundles enforced by a test. Each language is one lazy chunk; only the
  active language is downloaded. Users pick a language in account settings or the
  public-page switcher, the choice is stored per account (`ui_language`) and
  in `localStorage`, and the backend resolves content language from
  `Accept-Language`. The full rules — resolution order, the crop-library
  translation model, fallback labelling — are in [i18n.md](./i18n.md).
- **Keyboard navigation & commands**: a focus-region model plus a
  shortcut/command system — see
  [keyboard-architecture.md](./keyboard-architecture.md).
- **The custom DataGrid layer**: most editable tables use a shared
  `EditableDataGrid` wrapper around MUI X DataGrid with inline editing,
  autosave-on-blur, row actions, and notes — see
  [datagrid-architecture.md](./datagrid-architecture.md). Not every grid
  page uses it — `FieldsBedsHierarchy.tsx` renders a raw MUI `DataGrid`
  directly with its own, independently-implemented context-menu and
  keyboard-navigation logic; treat the two as parallel, not shared,
  implementations when changing either one.

### Growing-area graphical workspace

`FieldsBedsPage` keys its workspace by the active project, so hierarchy data,
selection, edit mode and camera state cannot carry over to another project.
View state across the app follows one rule: **view state is permanent per
project (in `localStorage` via `frontend/src/utils/viewStateStorage.ts`),
search and filters are not** (they stay in `sessionStorage` or memory so
returning to a view never silently hides data). The one filter exception is
the calendar's unchecked "Hide empty beds": the default hides rows and the
remembered choice shows more (see
[occupancy tree](occupancy-tree-hierarchy.md#default-expansion)). Browser-wide UI chrome such as
the public crop library tree and the Graphic sidebar is stored once per browser.
So is the collapsed state of the main navigation, which applies only from the
`lg` breakpoint: narrower screens start collapsed and never overwrite it.
The selected Graphic location is remembered in `localStorage` under
`graphicalLocation.<projectId>` and per-location schematic rotations under
`graphicalRotation.<projectId>`; pixel-based camera viewports remain in
`sessionStorage` under `graphicalCamera.<projectId>`. Missing or removed
locations fall back to the first available persisted location and leave edit
mode, and `removedLocationState.ts` cleans both `localStorage` and
`sessionStorage` references when a location is removed. The page owns
per-location viewport and rotation maps, retaining them when the graphical
component unmounts for List mode. The Length and Width column arrows in List
follow the selected location's schematic rotation. Camera changes never write
geometry to the backend. The backend normally creates a default location. A
frontend fixture covers an unexpected empty location response.
`GraphicalFields` renders only the selected location and loads its layout;
existing drag/layout APIs and geometry/orientation rules remain in place. The
canvas waits for its saved layout before displaying a remembered camera; failed
layout reads show a retry action rather than editable fallback geometry.
A location with both outer dimensions gets a dashed boundary with a persisted
origin. Plot drags clamp to that boundary, and the outline and free site area
provide pointer targets for the location preview in view mode
(`getLocationBoundaryRect` / `clampInsideBoundary` / `isRectOutsideBoundary` in
`graphicalLayoutUtils.ts`), see [`data-model.md`](./data-model.md).

The shared topbar keeps navigation, the page title with its help and the
global controls (season, project, notifications, More) in its first row.
Title controls sit beside the title: view switches registered as title actions
(the calendar's Feldbelegung/Anzucht) and labelled controls registered through
`setTopbarWorkspaceControls` and `useTopbarWorkspaceControls`. Page actions
(Import/Export, the primary add action, other context actions) sit before the
global controls. `useResponsiveTopbarControls` measures the natural widths of
these groups against the toolbar. When they do not fit, the title controls and
page actions move together, in their order, into a left-aligned second row
(#930), so keyboard focus follows the visual order: first row, then second
row. The measurement does not depend on the row the groups are in, so the
layout cannot flip back and forth; a page-action menu that is open when its
button moves closes, and focus goes to the moved button (also when that button,
or a title control, itself had focus). Views without such controls stay single-row. The compact
phone and short-height touch topbar keeps its own icon actions and moves only
workspace controls into the second row. Route resets clear the slot before
the next page's registration.

Growing Areas keeps List and Graphic in the shared title row and never uses
the second row (#1884). Add location uses the same row in List and in
Graphic → Edit areas (#1963). The Graphic has
one content toolbar above the canvas (#1993): the location selector and the
two-option mode selector `GraphicalModeSelector` (Planning, the default, and
Edit areas) on the left, followed on wide layouts by the Undo/Redo/selection
rectangle group; the crop date, the save status (`GraphicalSaveStatus`,
derived in `graphicalSaveStatus.ts`) and Graphic settings on the right. The
selector appears only when there are multiple locations; a single location is
selected automatically and has no toolbar control, as the canvas names it
(#2352). The mode options become
icons with tooltips as space tightens. Edit areas hides plant creation and the
crop date. While a plant draft is open, Edit areas stays visible but disabled
with the reason in its tooltip. The remaining controls keep their positions.
A location without parcels shows an `EmptyStateCard` above the toolbar
(#2358). *Add field* switches to Edit areas and opens the parcel draft through
the `requestedParcelDraft` request of `GraphicalFields`, which waits only for
the layout and drops a request that cannot start then; *Go to growing areas*
opens the list with the location's row highlighted. The canvas stays below, so
planting directly at the location remains possible.

Selection-specific content lives in one contextual sidebar (`GraphicalSidebar`,
#1993) instead of floating popups and bars over the drawing. From the `md`
breakpoint it is docked to the right of the canvas inside the workspace (and
therefore also in fullscreen), expanded by default, and collapses to a rail
that keeps the mode's creation actions as icon buttons. The collapse state is
kept permanently per browser (`graphicalSidebar` in `localStorage`); selections and
mode switches keep an explicit collapse, while explicitly starting an editor
(dimensions command, area draft, crop layout, plant placement) temporarily
reveals it. It has no generic title: the creation actions come first (Add
plants in Planning; Add parcel, and Add bed when the target parcel is known, in
Edit areas), then the inspector of the selection: the object preview with its
details and tasks, the multi-selection bars, the area draft, the crop layout
editor or the dimension editor with duplicate and position actions. Narrow
layouts show the same content as a non-modal bottom sheet below the canvas,
compact until expanded; editors that already have a compact placement (#1979)
keep it and hide the sheet meanwhile.
What the inspector shows follows only the selected identities and their number
(#2336, `resolveGraphicalSelectionInspector` in `graphicalSelectionInspector.ts`),
never the gesture that made the selection: no selection shows the ordinary
sidebar; exactly one object, whether clicked, boxed, added with Shift or
Ctrl/⌘, by Shift+Enter, by touch ("Select multiple") or left over after
removing others, shows what a click on it shows (the object preview with facts,
tasks and actions in Planning; the dimension editor with its duplicate,
position and remove actions in Edit areas); two or more show the group toolbar
or multi-selection bar with its checked group actions. It is derived on every
render from the clicked object and the held move, plant and area selections;
held members win over a stale clicked object, and nothing is stored or written
when a selection changes. Closing that single inspector (its close button,
Escape, or a click on empty canvas) ends the whole selection behind it. In Edit
areas the dimension editor of one held bed or parcel opens only while no
unsaved measurements, draft, position entry, removal or move is pending, and
Escape closes both in one step. Escape during a pending move, such as right
after an undo, ends that selection as soon as the move settles instead of
letting the editor reopen (#2468). A touch selection stays on while it holds one
object, so further taps still add to it; only its hint bar remains while it is
empty.
The inspector has the same hierarchy for areas, crop layouts and individual
plants (#2124): the actual name as its heading, then compact secondary lines
for kind and parent ("Bed · North"), size and area ("3 × 6 m · 18 m²") and,
for plantings, rows, counts, phase and planting date. One action row follows
with the edit command where one applies and one specific navigation ("Open bed
details", "Open planting plan"). Object commands stay in the ⋮ menu; Add
plants exists only once, among the sidebar's creation actions, and starts on
the selected bed (#2117). A bed lists its Plantings as compact rows, crop or
variety first and the phase and occupation dates below; a placed layout's row
selects that layout, and the plan number is added only when two plantings
would read alike. Tasks are a checklist: the checkbox on the left for members
who can complete them, the title, then the due date with its non-colour
urgency mark on the right. On a bed with several plantings each task names
its planting. The first three open tasks show and "+N more" expands the rest
in the same sidebar; completed tasks sit below them in a collapsible group that
starts collapsed on each selection, opens when a task is ticked (listing the
just-completed task first, struck through), and lets members untick a completed
task to reopen it (#2710). Completion, reopening, load errors and a new selection
keep the count and rows in step. The Path spacing section in Graphic settings shows the Shift hint
for keyboard interaction. The canvas Layers button offers Crops, Crops & tasks (the default)
and Tasks. A saved `areas` preference migrates to Crops. Both crop views use
the toolbar's crop-date navigator and show the footprint of a saved layout.
Zooming in reveals its rows and then its planned plant centres at their actual
spacing. Each layout has one crop and variety label wherever space permits.
Tasks shows urgency. Edit areas has its own geometry legend. The first visit to Graphic shows a one-time
note that graphical planning is optional, in a row above the drawing area
(#1778): the canvas is shorter by that row for layout and fit until the note
is closed (short phone landscape defers the unread note to a taller view), and the context-menu gesture hint only follows afterwards, so the
two appear in sequence. Graphic keeps its gesture lessons separate from the
shared table lesson for each input mode. Show hints again in Account settings
restores both Graphic lessons and the optional planning note across devices.
Selecting a location, parcel or bed in Edit areas, or using the *Edit
dimensions* command, opens the dimension editor (`GraphicalContextToolbar`,
#1776) with its name, length, width and area in the sidebar; on narrow layouts
it stays a contextual toolbar above the drawing area. Canvas selection keeps
keyboard focus in Graphic and writes nothing. The command focuses the inputs.
On narrow layouts the toolbar shortens the drawn stage instead of the page,
and the camera follows so the picture stays put, except that a selection near
the top moves down just enough to stay uncovered. Escape first drops unsaved
values, then clears the selection. Releasing a handle or pressing Enter or
leaving the two numeric inputs commits one checked physical change from the
selected season. Tab between the inputs keeps both values in the same edit.
While the length of a parcel changes, its beds are drawn with the lengths and
positions they will get
([rule](growing-area-geometry-history.md#beds-in-graphic), #3364).
An invalid value stays editable with an error. When plans or history prevent
the change, the dialog shows the consequence at that point. Explicit
measurement correction still has Save/Cancel and its confirmation.
Without a season, an unused initial setup can be edited directly and reversed
while it remains unused. Other seasonless changes require explicit review.

Graphic view supports inspection, navigation, planting plans and tasks. Edit
areas enables creating, duplicating, moving, resizing and removing physical
areas. The context menu, selection toolbar and Delete key use the same checked
removal for the selected area or compatible group.

Both modes use the committed history for saved area and plant changes,
independent of selection; unsaved drafts keep their own draft undo in their
editor. Undo and Redo sit in the toolbar's icon group on wide layouts and inside
the canvas tools disclosure on compact layouts. Ctrl/⌘+Z, Ctrl/⌘+Y and
Ctrl/⌘+Shift+Z use the same checked history. An input keeps native text undo,
except an area's size field after a typed size was saved (see below).
A plan link (`cropLayoutPlan` or `individualPlan` with `locationId`) names no
project. When the loaded areas of the active project lack that location,
`FieldsBedsPage` says once that the plan is not available here and may belong to
another project (#3441); Graphic stays on a location of the active project.
In either crop view, clicking a placed crop layout (#1582)
selects it. A saved layout of an editable plan, and an automatically arranged
(`proposed`) one, is edited directly (#2349, #2671): the
inspector embeds the layout fields (`GraphicalCropLayoutToolbar` with
`onCommit`, `useCropLayoutEdit.startDirect`) and the canvas shows its handles.
Dragging the layout uses the committed region move; resizing saves once on
release, a typed value on Enter or when the focus leaves the fields, and a
choice (direction, rows, reuse, part removal) at once, each through the same
layout-placement write and committed history, without draft history, Save or
Cancel. Rows switched on in the selection keep the offer to reuse earlier row
settings although they are already saved. Escape restores typed values that are
not saved yet. Values typed while
a save runs stay in the fields, and a value confirmed meanwhile is saved after
it; values waiting for a recorded-work decision are not sent again. Leaving the layout (another selection or none) saves a valid unsaved value
first. A rejected or declined write restores the saved layout. Plain arrow keys
nudge the selected layout and save on release. A layout too small on screen for
its handles (less than three handle widths) can still be dragged as a whole;
zooming in shows them. Fullscreen, like zoom and fit, keeps the selection, and
so do the Undo and Redo buttons, like their shortcuts. A
link to a layout outside the shown crop date opens the layout toolbar instead.
An automatically arranged planting is selected and edited like a saved layout
(#2671): there is no explicit draft, Save or Cancel, selection follows clicks,
and selecting, deselecting, zooming, the date and a reload write nothing. The
inspector says that it is arranged automatically and that the first change fixes
its position. That first completed change (move, resize, typed value, rows,
direction) saves the layout of the same plan through the one checked
layout-placement write and the rules above; no second plan is created and the
automatic status disappears. `startDirect(…, proposed)` marks the edit, and an
unchanged one restarts when the arrangement changes (`showsPlanVersion`). A
rejected or declined write restores the automatic arrangement, an invalid typed
value is never saved, and Undo returns the plan to its arrangement with its
earlier area and quantities, Redo restores the layout.
New layouts and layouts that cannot be edited directly
keep *Edit planting pattern*, which opens the layout toolbar with length, width,
planting spacing and a live draft. Dragging or arrow keys move the pattern. *Remove
placement* preserves the plan's area and rows. Rows run along the bed's
length by default. Creation and editing can preview the across-width direction
using the same row and in-row spacings. *Switch row direction* opens the same
draft with the other direction selected. The Row tool snaps the pointer's
dominant displacement in the target's local metres. The longer side breaks
ties, with the length axis winning on square targets. The same snapped end
feeds the preview and the saved footprint. Camera rotation leaves the local
direction alone. Existing angled rows retain their angle until a user chooses
an axis. `schematicRowDirection.ts` holds this policy so georeferenced Map
tools can use bearings without changing the saved angle format. The server
regenerates and saves the rows on confirmation.
An explicit layout draft has the same local undo history (#1780): a whole drag or resize
with the handles, each field's typed value and each direction change are one
step each. Ctrl/⌘+Z,
Ctrl/⌘+Y or Ctrl/⌘+Shift+Z and the toolbar's Undo/Redo step through them, and
Escape drops the values with their history.
In the crop views, twelve or more genuine plants of one plan that are closer
than about 6 screen pixels on average share a count marker. Zoom in to see
individual stems. Selecting a stem keeps it visible. The Tasks view groups
annual individual plants by plan and shows their task count once.
*Plan bed* zooms the canvas to that bed. *Fit to view* or Escape returns to the
whole location. Adding plants or editing a layout keeps the active crop view.
Starting from Tasks temporarily shows Crops. The edited layout stays visible
outside the selected crop date. Saving or canceling restores the browsing view
and date. A failed save keeps the draft and its preview.
The bed's context menu offers the same per layout (*Edit layout of …*), which
focuses the length input, so the route also works by keyboard and touch; for a
directly editable layout it selects the layout instead.
While an explicit draft is open, the layout can also be dragged and resized on the canvas: a proxy
without an object key (so a drag never pans) and a Transformer report the
rectangle in bed metres, clamped to the bed on a 1 cm grid, into the toolbar.
A direct edit uses the same Transformer; its proxy does not listen, so the
layout moves with the selection. Handles carry `GRAPHICAL_HANDLE_NAME`, so
pressing one never closes the selection.
The location's spacing toggle and Shift bypass also apply to individual stems.
Plant snapping projects eligible neighbours into the metric layout and uses the
moving crop's effective within-row distance. Eligibility uses intersecting
occupation periods. Capture and release tolerances stay constant on screen at
different zoom levels, and a temporary guide reports the live centre distance.
The snapped position goes through the same deepest-parent resolution and atomic
save as free placement. Moving a draft stem between parents retains its ID.

Crops renders phase colors from the selected crop date. The calendar popover
provides Today, a specific date with an inclusive season slider, a custom date
range, and Entire season. Without a usable choice of the user (none yet, or a
date or range outside the season) it shows Today when today is inside the
season and Entire season otherwise (#3329). The default is never stored, so it
follows the season that is shown. New plantings do not take their date from
this view: they use today, clamped to the season. A multi-day projection shows intersecting crops in
planting order with neutral styling and occupation dates in the details. A
one-day range uses the same projection as a specific date. The canvas projects
the already loaded location plans, including individual placements.

Tasks and Crops & tasks share urgency fills and symbols for outstanding tasks
using the actual date. Task-bearing individual markers stay reachable
throughout the crop period changes. The combined mode keeps crop names and
phases as text. The bottom-left legend explains the active mode's colors,
symbols and free areas. Select a bed or individual plant for its task list,
completion actions and details.

The location, parcel and bed detail routes share the same header and in-place
editor. The back action returns to the originating workspace entry, including
its Graphic camera or List state. Direct links return to List. Location and
parcel coverage bars use the same clipped geometric union as Graphic.
Each area's active-season task list includes that area's related planting
plans, including directly assigned individual plans and plans on descendants.
Direct parcel tasks appear at the parcel and location levels.

The floating canvas tools use the measured canvas width, including in
fullscreen and when the add-plants or position editor panel narrows the canvas. Zoom, fit,
fullscreen, and layout warnings stay directly reachable. Pan and rotation move
into More canvas tools below the `lg` breakpoint, alongside the secondary tools.
The overflow slot shows a tool's own button when only one action remains.
It groups multiple actions in More canvas tools and disappears when there
are none.

Individual plants are canvas-first (#1727). Add plants is the Planning
mode's creation action in the Graphic sidebar, or its bottom sheet on narrow
layouts (#1993). It opens the planting editor directly, without a setup dialog
(#2117): crop, date and cultivation once, then three tools. *Single* places a
plant per click or tap. *Row* and *Area* take two points, a mouse drag or two
clicks, taps or Enter presses on the keyboard preview point; Escape first drops
an unfinished second point, then leaves the tool. The working target is the
selected bed, else the selected parcel, else the location (camera unchanged
on wide layouts; compact layouts fit every target above the sheet, see below);
the editor names it, and drawn end points are clamped to it and snapped to
centimetres. A new Row or Area started from the location, with no narrower
target selected, joins the deepest measured area at its start, bed before
parcel before location, as Single does per plant (#2351,
`resolveDrawingTarget`): the canvas outlines that area at the hovered start
and while drawing, the editor names it, and the tools work in its frame,
bounds and exclusions. An unmeasured or overlapping start is named instead of
falling back to a larger parent. A start outside a chosen area (a selected
parcel or bed) is refused with the layout-outside message rather than clamped
into it; a start outside the location is still clamped, as before. A selected
parcel or bed stays the target over its children, which keep their
exclusion. Before #2351 the tools always drew into the editor's target, so a
row on a parcel or bed drawn after Add plants on the location ran into the
location's child exclusion; the browser tests had always selected the target
first or drawn in free location space, which hid this. 

Row and Area drawing saves on release (#2670). `useCropLayoutEdit` owns the
session: `draw()` queues the released layout, a serialized queue creates the
plan of the layout's growing area with one checked `POST /planting-plans/`,
and every further layout of that area joins the plan through the edit's
existing direct-commit path (#2349: `addPart` + `commit`, one
`layout-placement` write each, recorded in the workspace Undo/Redo like any
saved edit). A layout released while the plan is still created is added to the
open edit and saved right after, so a quick second row never creates a second
plan. Starting in another eligible area opens that area's plan (created, or
loaded fresh when the session already drew in it, at most one plan per area per
session) with the same crop, date and settings; no Save or Cancel exists.
A failed write keeps the layout visible as unsaved with Retry and Discard
and keeps leave-page protection. Done, or Escape after a started row or area was
dropped, ends the session; saved layouts stay. "Draw another row/area" on a
saved plan (`drawMoreFor`) resumes the same session on that plan. Placing an
existing unplaced plan and parcel or bed creation keep Save and Cancel.

The Single tool saves every plant when it is placed (#2716; `Draft.direct` in
`useIndividualPlants`, started for a new placement and for "add" on a saved
plan). The first plant of a growing area uses the checked placement write with
the append preview: no matching plan creates a plan, exactly one is joined, and
several are asked once (`Editor.question`, the plant stays visible as unsaved
and nothing is written until the grower answers; the answer is kept per growing
area in `areaChoices` for the session). Every further plant of that area is one
`graphic-placement` write onto the session plan (`areaPlans`), with the plan
version as precondition. The writes run one at a time, so plants placed while
the plan is still created or saved wait their turn and join the same plan. The
draft then holds the saved positions of its plan plus the plants not saved yet;
saved plants are moved, removed and re-sized through the same checked writes as
the plants of a saved plan (a diameter change is debounced). Rows, areas and
fills used afterwards add individual plants, one write and one Undo step each.
A failed write keeps the plant visible as not saved with the error box,
Retry and Discard (`discardUnsaved`). Undo and Redo are the workspace's:
`save_graphic_placement` records the same `_placement_undo` receipt for a plant
appended to a plan as for a new placement, the history view reverts it plant by
plant (newest first, through the revision restored by the previous undo) and
`redo_individual_placement` re-applies it, recreating a plan the undo removed
with its original id. Undoing the first plant of a new plan removes the plan
and the tasks created with it; a plant that joined an existing plan only
removes the plant. When a plan changes or is undone, the draft rebuilds itself
from the loaded plans and returns to the "creating" state if its plan is gone.
Direct sessions show no area handles for the placed plants.

The placement write needs location-wide points, and the backend accepts them
only for a location with length and width. Without both, `addStems` refuses
a direct plant and names the missing size instead of keeping an unwritable
draft plant (#3304); rows and areas that become a planting pattern, and
position edits of saved plans, still work inside their measured area.

The drawing session's header lives in the docked sidebar (#2715):
`GraphicalSidebar` exposes a header slot (`onHeaderTarget`) beside the leading
collapse arrow, outside the scrolling content, and `GraphicalPlantingEditor`
portals its title and one action into it (`headerTarget`; the phone sheet
keeps them in the editor's own header row). The title is "Add plants" until a
plan exists, then the crop name. The action is Cancel, a text button, from the
Add plants panel while the session has drawn nothing, and Done, an outlined
button, from `GraphicalCropLayoutToolbar` once a layout exists; Undo of the
last layout returns to the panel and so to Cancel, and resuming a saved plan
starts with Done. Saving is confirmed by a quiet "Saved" or "Saving" beside the
summary line (`GraphicalSaveStatus` with `labelled`, no live region of its
own; the toolbar status announces). A failed write replaces it with the error
box with Retry and Discard. Before a crop is chosen the panel shows a neutral
hint instead of the warning, which remains for real problems.

In an existing individual draft, a row places stems from start to
end and an area fills the available part of the rectangle at the effective
spacing (`areaPlants`). These tools skip excluded child areas (#1669) and
occupied positions. New layout drawings must fit clear of excluded growing
areas. Fills and rows keep edge clearance
(#2140, `defaultEdgeMargins`): per axis half the spacing, or half the plant
diameter when larger, so canopies stay inside and neighbouring areas keep the
full spacing; an axis too narrow for that but wide enough for the canopy gets
one centred row. The margins under More options show this value and override it
once entered (0 places plants on the edge again); a crop change makes them
automatic again. List's generation dialog uses the same default. In Graphic,
Row and Area create an editable layout on the selected measured growing area.
Handles and numeric dimensions edit that footprint, and the renderer derives its
row lines and plant centres from the stored spacings. Its generated points share
one selection, crop label and set of task indicators. Single adds an individual
position. When editing an existing individual plan, the generation tools can still
fill or resize an area as one draft step (`DraftArea` tags).
Missing spacing needs an explicit value; a full grid or the position cap is
explained instead of truncated. The main canvas is the only preview: it draws the
line or rectangle, its plant points and a size and count label in the canvas
rotation (`createTargetFrame`). The former automatic placement dialog remains only
in the List planting-plan flow. Every stem is still classified into its deepest
measured parent. The preview
checks each parent for compatible plans in the originating season. Past
seasons keep their existing plans out of automatic append. Each group with
no eligible match shows that Save creates a new plan. A unique match is
selected by default, with a choice to create a separate plan. Multiple
matches require an explicit choice before saving. The
preview shows the existing and new planned counts, and adding stems preserves
the number already pending. Save checks the displayed matches again and
applies every parent group in one transaction. A request while a draft is open
only reveals that draft. Plans that still have
unpositioned plants are listed in the panel and open the same plan's
position editor without changing its total. Selecting a saved marker opens
the existing object preview as the plant inspector: positioned, total and
pending counts, canopy, spacing, site hints, tasks, "Edit positions",
"Open planting plan" and a trash action. Deep links to a plan open that inspector, or
the position editor when no plant is positioned yet. The editor keeps the
per-plant list, localized metric coordinates and keyboard preview action in
one Plants disclosure. The placement lesson retires account-wide after dismissal
or use and returns with the other account hints after reset. While placing,
Pause releases the canvas for stem selection and movement without saving.
Save and Cancel finalize the draft (a direct Single session ends with Done or
Cancel instead, see above). The optional plant diameter field is
always visible (#2116). A deliberate crop choice for a new individual plan
prefills it with the crop or general crop's explicit diameter, otherwise with
the effective within-row plant spacing as a rough estimate
(`individualCanopyDefault`); row spacing is never used, and without either
value the field stays empty. A grower can override or clear it; a reset
action appears only when a default exists and the value differs. Rerenders,
edits and reloads never overwrite the value, and nothing is written back to
crop data. The diameter stays an advisory visual spread, not an occupancy
footprint or spacing rule.

On compact screens, all three graphical planting editors share a non-modal
bottom sheet. Existing layouts open collapsed with their crop, count and
applicable actions. New placements expose their setup fields. The drawing,
scale and canvas tools occupy the remaining height, including in fullscreen.
While the plant editor's sheet is open, the camera fits the editor's target
(bed, parcel, else the location) into that remaining canvas once the sheet is
measured, and again when the sheet changes height or the viewport rotates
(#2145, `fitTargetToStage`). It keeps the usual fit padding unless the canvas
is too short: then top and bottom shrink so the target keeps three quarters of
the height, up to 112 px, instead of shrinking to a dot in short landscape.
After the grower pans or zooms, only a new canvas width (rotation) fits the
target again (`shouldFitTarget`). The fit writes nothing.
The optional graphical planning notice returns after editing unless the account
has already dismissed it.

Dragging a stem updates the draft, with the canopy following the stem and the
destination resolved from measured areas. Saving applies the new positions, while Cancel
discards them. Edit areas handles area geometry and leaves the saved
plant markers visible as references.

Without a draft, a saved plant moves directly in Planning as in Edit areas
(#2126). A mouse drag moves one plant, or the selected compatible group, and
commits on release; such a press neither pans nor starts a selection box. On
touch in Planning a drag pans unless it starts on the selected plant or group,
so a tap selects first; arrow keys move a selected compatible group. A move
within one area saves through `graphic-translation`, one into another area
through `graphic-move`, which splits, merges and divides harvest allocations by
plant count in one transaction (rules in `docs/data-model.md`,
`farm/planning/individual_moves.py`). A merge may drop only regenerable tasks of
a retired plan: generated, pending, unassigned, without a date override and with
the content generation wrote (`generated_task_untouched` in
`farm/services/tasks.py`). A generated task whose title, description or growing
area the grower edited counts as user work like a manual task, so its plan is
neither retired nor a merge target. The client sends `consolidate: true` with
`graphic-move` and `graphic-placement`; without it the server never retires a
plan, because tabs opened before #2126 cannot drop one (deprecated shim, removed
one release after #2126 is deployed). When a plan was split or merged, or
allocations were divided, one short info snackbar says so. A record that
cannot follow a split opens a read-only dialog naming it, with a link to the
plan; nothing is saved. Undo and Redo restore the exact plans, allocations
and tasks from the batch's before/after state (`individual_move_undo.py`).
Snackbars render inside the fullscreen element while one is shown
(`AlertSnackbar`), so the notice also appears in fullscreen.

Shift+click, or Ctrl/⌘+click on the canvas (#1779), adds or removes a plant
or growing area from a multi-selection; "Select
several" in the context menu (long press, the keyboard menu key or
Shift+F10, and an area inspector's ⋮ menu) starts the same selection for
touch and keyboard, where taps and Enter then toggle plants. The inspector
itself no longer repeats it (#2124). Selected markers stay highlighted; with
two or more selected objects a compact on-canvas bar shows the count with remove
and clear actions, while one selected object shows its own inspector (#2336).
Escape clears it. The selection never broadens through the hierarchy and
drops plants that are no longer shown. Every outlined bed or parcel (single
selection or context menu, multi-selection, Edit areas move selection,
dimension edit) is drawn above its unselected peers as a whole group with its
fill, labels, crop layouts and plants (`raiseSelected` in
`graphicalDrawOrder.ts`, #2127); a selected bed also raises its parcel among
the parcels. Selected peers keep their saved relative order, and clearing the
selection restores the normal order. Konva hit testing follows the drawing
order, so clicks and drags target what is visible. This is display-only: it
changes no saved order or geometry, writes nothing and adds no history entry.
Only explicitly selected objects get a selection outline and `aria-pressed`
(`graphicalOverlayTarget`, #2305). A selected crop layout or its context menu
keeps its bed, parcel or location as context: that area still rises with it and
names it in the inspector, but is neither outlined nor pressed. Selecting the
area itself outlines the area. Shift keeps its snapping-bypass
meaning while placing or dragging, where no selection is possible.
Ctrl/⌘+A, with the focus on the canvas, selects the growing areas of one kind at
the active location: the kind of the current selection, else of the selected
growing area, else beds (also when a plant is selected). In text fields and dialogs the browser's own select-all stays.
In Edit areas, Shift or Ctrl/⌘+click adds beds of one parcel, or parcels of
one location, to a move selection (`useGraphicalMoveSelection`). Dragging any
member translates the group by the same delta. Arrow keys move the selection
in the drawn direction, 10 cm per repeat or 1 m with Shift. Pointer release or
release of the last held arrow key commits the move. For a measured bed or
parcel in a measured parent, Edit position in the object's menu accepts
centimetre-precision X and Y in metres from the parent's top-left in the
unrotated Graphic. It applies the same checked translation and undo. Exact
entry skips drag snapping and rejects positions outside the allowed geometry.
Escape cancels a gesture before release. Dimension changes keep their Save and Cancel actions and their
local draft history. Text fields keep native undo.

The exception is the length and width of the automatically saving dimension
editor (#3600): the cursor stays there after Enter, where native undo would only
bring back the old text and leaving the field would save it again. Once a size
typed there is saved and nothing is left unsaved, Ctrl/⌘+Z, Ctrl/⌘+Y and
Ctrl/⌘+Shift+Z step through the committed history like the toolbar arrows, and
the cursor stays in the field (without a saved change to redo, the field keeps
its own redo). Typed text that is not saved yet keeps native undo, as does a
field nothing was typed into, and the keys wait while a save runs.

The `PATCH` to the location's layouts endpoint checks the loaded geometry and
layout revision under locks. It saves the selected offsets and preserves
previously inferred sibling positions in a single transaction. Beds stay in
their parcel, and parcels stay inside the location boundary where one is
measured. Edge and path-gap snapping uses the existing spacing setting and
Shift bypass. A new or worsened sibling overlap cancels the drop. The updated
positions stay on screen while the commit is pending. A rejected write restores
the last confirmed positions and refreshes the layout.

Without an open draft, Ctrl/⌘+Z in Graphic undoes the newest checked change
saved in this session through the same server operation as its Undo snackbar
(`useCommittedGraphicUndo`). It and redo need no selection: they work wherever
the Graphic key guard accepts the focus in the workspace, also on the workspace
region that a click on an area, Escape, a removal or a history button leaves
focused (#2129). Text fields, menus and dialogs keep their own keys. Area
removals, geometry changes, retirements and
removals of individual plants or positions return a batch receipt. New
individual placements return a receipt that covers every created and
appended plan. The geometry
dialogs announce it with the `ofp:geometry-change-committed` window event.
Project admins can undo history batches. Members can also undo their own
committed moves of growing areas, positioned stems and crop layouts. The server
returns a checked inverse receipt for these moves, so Ctrl/⌘+Y or Ctrl/⌘+Shift+Z
can redo them. The toolbar also offers
Undo on touch. Successful Graphic undo and redo update the canvas and history
controls quietly. Undo also dismisses the original action snackbar for that
batch if it is still visible. A conflicting later edit leaves the data in place and ends the
session's undo and redo chain. Plant removals restore the planned count and exact stem IDs and
coordinates. Position-only removals restore the positions an existing plan
was already counting. Undoing newly placed plants restores appended plans
and removes the plans and generated tasks created by that batch. The batch
also remains available in project history.
A selection box picks areas the same way (#2115). With a mouse, a primary drag
from free space draws it without a modifier or tool: the canvas, the free area
inside the location boundary, and areas or objects that are not themselves a
drag target, such as a parcel outside Edit areas. An object that drags (an
area in Edit areas, a selected group, a placement tool's surface) keeps its own
gesture, with one exception in Edit areas (#2353): a primary drag from the free
interior of an unselected parcel draws the box too (`boxesInsideParcel`), so
several beds can be boxed without a modifier. That parcel still drags by its
edge (`PARCEL_EDGE_GRIP_PX` inside its outline), by its name label (drawn on a
layer that does not listen, so the label area is excluded) and from anywhere
once it was selected before the press; its beds and resize handles keep their own drags,
and explicit pan wins as before. The cursor shows a crosshair over such box
space and the move cursor over what drags. A press shorter than the drag
distance stays a click. Only fully
contained footprints count; whole parcels win over their beds, and beds of
several parcels are refused with a notice instead of being split. A plain box
replaces an unmoved selection and an empty one clears it like a click on empty
space; Shift or Ctrl/⌘ adds to it, keeping a clicked layout, plant or area
whose measurements are open, and unsaved measurements block it like a click.
A box leaves a move gesture in progress alone and writes nothing (`pickBoxedAreas`).
Outside Edit areas the same box serves the existing multi-selections. It picks fully contained placed layouts in one bed, then plants whose stem point lies inside it, else the
fully contained parcels, else beds, and adds to a selection of the same kind.
Touch keeps one-finger pan and pinch. Its one-shot "Select with a box" tool
(next to Undo and Redo on wide layouts, among the compact canvas tools
otherwise) appears only where the device reports a touch pointer
(`any-pointer: coarse`), so a mouse-only desktop has no box icon and hybrid
devices offer both routes.
Ctrl/⌘+D, with the focus on the canvas, duplicates the move selection, else the
multi-selection, else the selected area, with the existing operations: one bed
in place, one parcel through its duplicate dialog, and several beds of one
parcel in one undoable `beds/bulk-create` batch that copies dimensions and
site conditions and selects the copies. Several parcels, beds of several
parcels and beds without both dimensions are refused with a notice; a moved
draft and a held key duplicate nothing.
On touch, long-press an object and choose “Select multiple”. The initiating object
is selected immediately and shows its own details until a second one joins
(#2336). Tap other compatible objects to toggle them, drag
a selected member to translate the group, or clear the selection in its controls.
The same action is available from the keyboard context menu.
In Edit positions, Shift or Ctrl/⌘+click adds stems to the selection. Dragging or
using the arrow keys applies one metric delta to all selected stems (10 cm per
key repeat, 1 m with Shift). Pointer release or release of the final held arrow
key saves clean same-parent moves through `graphic-translation`. The server
checks the plan revision, parent geometry and every selected stem in one write.
Changes to plant count, parent, or other plan details keep explicit Save and
Cancel and use local draft history.

In Planning, drag a single crop layout to reposition it. On touch, select
the layout first. A whole layout that fits in one other measured bed in the
same location moves to that bed on release. The server checks its geometry,
overlapping plantings and available area for the planting period. Dragging
an automatic area strip establishes its first explicit position. Both moves
keep the plan ID and allocation. Undo and redo recheck and restore the bed
and geometry together. The layout editor also supports resizing and unplacing.

In Planning, select visible crop layouts and saved individual plants across
beds and parcels. Edit areas selects the physical areas. A marquee selects
contained footprints and saved stem points. Shift or Ctrl/⌘ extends the
selection, and Ctrl/⌘+A selects eligible objects in the current mode. An area
can still be inspected in Planning. Dragging a selected member or holding the
arrow keys previews a common world displacement, projected into each parent
frame. The command normalizes selected descendants of moving parcels and
validates every target on release. Escape cancels before release.

Removing the selected plant or plants (trash, the last context-menu action,
the bar, or Delete) opens one confirmation that groups them by plan with
the resulting totals and two explicit outcomes: "Remove plant(s)" lowers
each exact total, and "Remove position(s) only" keeps the plants planned
and pending. `POST /planting-plans/individual-removal/` validates every
plan first (version, stems, at least one remaining plant, and no recorded
harvests or losses for a total correction) and saves all of them as one
`individual_removal` batch operation with checked Undo and Redo, or
saves nothing. Request IDs make retries idempotent. The client checks the
same rules for the active season; the server also sees losses and harvests
from other seasons and rejects the batch with a clear message.

A mixed or cross-parent selection (#2152) commits through
`POST /planting-plans/graphic-group/` (`farm/planning/graphic_group.py`): a
list of typed operations (`layout_move`, `layout_removal`, `stem_translation`,
`stem_move`, `stem_removal`; either all moves or all removals), each running its
existing checked operation in one transaction, so one rejected member saves
nothing. Removing a selected layout clears its placement and preserves its
planting plan. Area moves of several parents use `groups` on the layout PATCH.
Mixed physical removals send both preview tokens to
`POST /growing-area-removal/confirm-group/`. The service validates them against
the original scene before committing either member. The member batches each
record the whole group (`farm/history/linked_batches.py`), so Undo and Redo
reverse the whole group in one transaction. If a checked member changed or
its history is incomplete, the reversal saves nothing.

The schematic camera caps measured geometry at 500 CSS pixels per metre and
allows zooming back to the fitted overview of a large site. Something is
measured when the location has a boundary, or at least one parcel or bed has
length and width (a measured bed is drawn to scale even inside an unmeasured
parcel). Only then does the lower canvas edge show the scale indicator (the
distance and the bar, no text) and only then does the camera get the metric
zoom limit; otherwise the indicator is hidden and navigation stays approximate.
On a canvas too short to hold it below the layers button and the collapsed
canvas tools (`SCALE_INDICATOR_MIN_CANVAS_HEIGHT`, e.g. phone landscape with the
selection sheet open) the indicator gives way: it moves beside the legend button
and the canvas tools take the freed height.
The parcel and bed menus offer Zoom to area using the current footprint and
the same camera limits. Wheel and pinch zoom use the pointer or touch centre.
The canvas buttons and the `+` and `-` keys zoom around the centre.
Mice and trackpads pan with a middle-button drag or Space + primary drag, also
over objects, in every mode (`useGraphicalExplicitPan`). The pan claims the press in the
capture phase on the stage container, so no click, selection, context action
or object drag starts, and it prevents middle-click autoscroll. Space arms only
under the workspace focus guard and never inside text fields, menus, dialogs or
controls that use Space themselves. Pointer or Space release, Escape, window
blur and a hidden tab end it. Camera changes write nothing.
With a fine pointer the canvas tools also offer Select and the hand tool
(`H`, #2345) as one exclusive pointer choice. Wide strips show it as their
first row; compact strips place it in More canvas tools and show the hand on
the collapsed trigger while the tool is active. While it is active, a primary
drag pans through the same capture path, also over a selection, a draft or an
active editor. Escape ends a running pan but keeps the tool; Select or `H`
returns to selecting. Touch layouts never show it. Plain arrow keys move a
selected object that may move and pan the view when nothing selected can
move. Ctrl/⌘ + arrow always pans, also during selection and editing. An arrow
press that the selected object refuses neither pans nor scrolls the page.

Graphic shades reliable unoccupied location and parcel geometry by default.
The footprint sweep clips children to the parent and counts their union once.
It supplies the same calculation to the location and parcel details, which
read saved layouts and show measured coverage and the remaining percentage.
An exact location total requires reliable parcel positions. Measured empty
areas have zero coverage. The Graphic page help explains the two colors.

`GraphicalAreaAnnotations` renders location and parcel names in a separate,
non-listening Konva layer at a constant screen font size. The layout projects
the live footprints and measured free rectangles into the viewport. It uses
bounded, deterministic candidate positions in clear interiors, measured gaps
and just outside boundaries with short leaders. Bed footprints reserve their
crop labels and task indicators. Plant markers, stem labels and measured
workspace controls also reserve screen space. The layer follows camera
changes and drag previews without saving positions or changing the geometry.
When a full name cannot fit, the canvas hides that annotation. The existing
hover, selection, keyboard focus and detail routes expose the full name.
Bed crop labels and individual-plant labels show only the compact crop and
variety name. The crop phase, occupancy and dates stay in the hover tooltip
and the preview, and the phase colors are explained by the legend. Label
sizes and collision bounds are measured from that visible name alone.
Crop-layout and individual-plant labels use progressive disclosure (#2347):
the crop and variety, else the crop alone, else no label. A name is never cut
or ellipsized. A layout label also needs a visible footprint at least as large
as the label in CSS pixels, so the overview keeps only the colored geometry.
Site and parcel names are placed before crop labels, and each drawn bed
reserves its name, task badge and own rows (`getBedLabelGeometry`, shared with
`GraphicalBedLabels`). `graphicalLabelFonts.ts` holds the shared typography
helpers used both to measure and to draw: task-count markers keep a readable,
screen-stable size (`TASK_MARKER_FONT` 13 px bold, 21–22 px pill height,
measured width for multi-digit counts) whose bounds are reserved against crop
and area labels, while crop-layout and individual-plant labels scale gently
with zoom from compact overview sizes (11–12 px) to a firm 14 px detail cap
(#2562). Selected labels receive placement priority within their kind without
forcing overlap or clipping. The markers the individual-plants layer draws are
computed once in `graphicalTaskMarkers.ts` (one per plan: at the first visible
plant, or at the group centre in the Tasks view) so every label reserves exactly
what is drawn. A bed's own label (name, task badge, crop and task rows) keeps
clear of them in `getBedLabelGeometry` by showing less (fewer rows, the badge
symbol alone, a dot), moving the name to the top or bottom, and finally hiding
a part, never by moving the marker (#2665).
The location also keeps a fixed preview button when its boundary is unmeasured
or outside the viewport. The canvas has no numeric zoom readout; the metric
scale is the size reference (#1993).

The layout check (`GraphicalGeometryWarnings`) appears in the canvas tools only
when there are real issues (#1993): overlaps and areas outside their boundary
are problems (error colour), short path gaps and parcels without path space are
warnings. Missing location dimensions alone show nothing; notes about imprecise
parcel or bed checks are only listed alongside real issues.

`useGraphicalStageSize` measures the selected canvas width and its actual top
edge below the rendered header, leaving the main content's bottom gutter.
ResizeObserver follows the header, container and canvas, so wrapping controls,
layout errors and viewport changes update the available height. There is no
45%-of-window height or desktop maximum. Fullscreen measures its own canvas.
Automatic fit follows the complete field bounds until a user explicitly changes
the camera; stored manual cameras survive ordinary UI rerenders and resizing.
Fit to contents remains the explicit way to refit a manually adjusted camera.
See [the demo walkthrough](demo-project.md#graphical-workspace-walkthrough) and
`e2e/fields-beds-graphical-layout.spec.ts` for verification.

## Project, user, and permission model

A `Project` is the tenant boundary. A [`ProjectMembership`](./data-model.md#1-projects-users-and-access)
assigns the user a role (`admin` or `member`) in that project.
[`ProjectScopedMixin`](../backend/farm/common/mixins.py) calls
[`get_active_project_or_400`](../backend/farm/project_context.py) once per
request, filters project-owned rows and supplies the project on create.
The [API contract](./api.md#project-and-season-context-headers) and
[request tests](../backend/farm/tests/test_agent_api_tokens.py) distinguish
how callers select the project.

- **Ordinary browser sessions** send `X-Project-Id` on project-scoped requests.
  A missing or non-integer ID returns `400`. A user without membership in
  the requested active project gets `403`.
- **[Project API tokens](./agent-api.md)** let members authorize external
  tools from account settings. Each request uses `Authorization: Bearer …`.
  The `ProjectApiToken` row determines the project. `X-Project-Id` is optional,
  and a conflicting value returns `403`. The
  [permission check](../backend/farm/agent_api/permissions.py) enforces the
  token's scope (`read`, `write` or `delete`) and the view's `api_token_actions`.

The browser agent login (`AgentLoginToken`, `/agent-login/<token>/`) was
removed in [#1191](https://github.com/OpenFarmPlanner/planner/issues/1191);
agents use project API tokens or MCP connections. Sessions it created are
deleted by migration `farm.0224` and, until 14 days after the last pre-change
worker stopped (in practice: `farm.0224` applied in production plus 14 days),
flushed before authentication by
[`config/legacy_agent_sessions.py`](../backend/config/legacy_agent_sessions.py)
on HTTP and WebSocket requests, so they
[never become ordinary sessions](../backend/farm/tests/test_agent_login.py).

### Switching projects in the browser

[`AuthContext`](../frontend/src/auth/AuthContext.tsx) applies the server's
`resolved_project_id` on login and refresh. Its `switchActiveProject` helper
[posts to `/api/projects-switch/`](../frontend/src/auth/authApi.ts), where
[`ProjectSwitchView`](../backend/farm/projects/views.py) checks membership
and saves the last project. The helper updates React state and
`localStorage['activeProjectId']`, then calls `refreshUser()`.

The caller controls navigation. [`RootLayout`](../frontend/src/navigation/RootLayout.tsx)
reloads the document if the target URL matches the current one and assigns
`window.location.href` otherwise. [`ProjectSelectionPage`](../frontend/src/pages/ProjectSelectionPage.tsx)
uses router navigation to replace the current entry with `/app/fields-beds`.

The [Axios interceptor](../frontend/src/api/httpClient.ts) reads the shared
ID on each request. In other tabs a `storage` listener reloads the document
when the ID changes so the displayed data matches subsequent requests.
Guest demo tabs skip this listener to avoid reload loops. See the
[AuthContext tests](../frontend/src/__tests__/AuthContext.test.tsx).

## Account Settings UI

`/app/account-settings` uses the normal app topbar title (`Kontoeinstellungen`
in the German UI) as its `h1`. The project sidebar is hidden on this page
(desktop; the mobile drawer is unchanged) because account settings are not
project-scoped; instead a **"← Zurück zu <Projekt>"** link
(`navigation/BackToProjectLink.tsx`) leads to the last project page visited in
this tab. `RootLayout` records every project-scoped route in session storage
(`navigation/lastProjectRoute.ts`, key `ofp.lastProjectRoute`); without one the
link falls back to the overview (`/app/dashboard`).

Account and project settings share one shell, `components/settings/`:

- `SettingsLayout` takes `sections` (`{ id, label, tone?: 'danger' }`) and a
  `navPlacement` of `side` (account settings: a ~232px link column beside a
  max-1200px content column) or `top` (a tab bar above the content). Below `md`
  both become a horizontally scrolling tab bar. Links are real `<a href="#id">`
  anchors; the active one (`aria-current="true"`) follows the section in view
  via IntersectionObserver, and a `#id` deep link scrolls to its section on
  load. The navigation is deliberately not sticky.
- `SettingsSection` is the card for one section: always an `h2` heading and an
  `id`, optional footer `actions` (Cancel/Save, right-aligned, full-width on
  phones), and a `danger` tone (red border and heading). `SettingsSubsection`
  is an `h3` group inside a card. Disabled buttons inside a section keep a
  readable label colour, and info hints use a flat alert (`settingsFlatAlertSx`).

The account settings sections are, in this order and never collapsed:
**Profil**, **Sprache** (`#language`), **Anmeldung & Sicherheit**,
**API-Zugriff** (external-tool tokens and, for platform admins, the crop-library
token as `h3` subsections), **Datenschutz & Datenexport**, **Entwickler**
(development builds only) and **Konto löschen** (danger tone, opens the
existing confirmation dialog). Successful saves are confirmed through the
global snackbar; errors stay at the form. The sections appear once the
moderator status for the *Profil* card has loaded, with the common loading text
until then. Its form would otherwise grow the card by about 120 px after the
first render, moving every section below it, including one a `#id` link has
just scrolled to (#2375).

The **API tokens for external tools** subsection renders active tokens in a MUI
DataGrid table with columns for name, rights, project, creation time, expiry,
last use, and action. Expired and revoked tokens are grouped below the active
table behind the collapsed toggle **Abgelaufene und widerrufene Tokens anzeigen
(N)** and render in a separate table without the action column.

## Project Settings UI

`/app/project-settings` keeps the project sidebar and uses the same
`SettingsLayout` with `navPlacement="top"` (a tab bar above a centred 1200px
column). Sections:

- **Allgemein** (`#general`) — project name and regional terms in one form with
  one Cancel/Save footer; both are sent in a single `PATCH`. Enter submits,
  Escape restores the stored name.
- **Saison-Muster** (`#season-pattern`, deep-linked from the season dialogs) —
  `SeasonPatternCard`, see [seasons-architecture.md](./seasons-architecture.md).
- **Mitglieder** (`#members`) — one card with three `h3` parts: *Person
  einladen* (admins only; the button stays enabled and an empty or invalid
  email is reported at the field), *Mitglieder (n)* (avatar initials, name,
  email, role as text, and a ⋮ menu with role change and removal for other
  members; the own row gets an "Ich" badge and no menu, because the backend
  allows neither changing your own role nor leaving the project), and *Offene
  Einladungen* (pending invitations only; empty state is plain grey text).
- **Projekt löschen** (`#delete-project`, admins only, danger tone) — opens the
  existing name-confirmation dialog.

Successful saves are confirmed through the global snackbar; errors (and the
"invitation created but mail not delivered" link) stay inside their section.

## Notable architecture & UX decisions worth knowing before changing things

These are decisions already made deliberately — see CLAUDE.md's
"Engineering Safety Rules": don't change established UX behavior without
an explicit request, and search for the existing pattern before introducing
a new one.

- **History is snapshot-based, not event-sourced.** `EntityRevision`
  stores full JSON snapshots per mutation, not deltas to replay. See
  [versioning-and-history.md](./versioning-and-history.md).
- **The Crop Library split already exists in the data model** (`Crop` is
  project-owned, `PublicCrop` is shared) and has a full authenticated
  workspace at `/app/crop-library`, but it is **not public yet** and the
  frontend still talks to the legacy `/api/public-crops/` rather than
  `/api/crop-library/` — see
  [crop-library-architecture.md](./crop-library-architecture.md) before
  assuming `/api/public-crops/` can be renamed or removed.
- **Large datasets use windowed rendering, not virtualization inside the
  vendored Gantt library** (which doesn't virtualize on its own) — see
  [large-dataset-rendering.md](./large-dataset-rendering.md).
- **Column visibility is now handled entirely by MUI's native columns
  panel**, not a custom show/hide menu — a custom implementation was
  deliberately removed in favor of it (see
  [datagrid-architecture.md](./datagrid-architecture.md#column-visibility)).
  Don't reintroduce a bespoke column-visibility UI on `EditableDataGrid`.
- **Deployment/infrastructure live in a separate repository**
  (`ops`) — this repo intentionally has no Dockerfile,
  deploy scripts, or cron config for production use.
- **`overflow-x: hidden` belongs on `<body>`/`#root`, never on `<html>`**
  (`frontend/src/index.css`). The viewport takes its overflow from the root
  element and only falls back to `<body>` when the root's own overflow is
  `visible`. Setting it on `<html>` makes `<html>` the scrolling box, which
  silently disables MUI's modal scroll lock — `Modal`/`Menu`/`Popover`/
  `Dialog` set `overflow: hidden` on `<body>` and add the scrollbar width as
  `padding-right` to compensate. With the compensation applied but the
  scrollbar still there, every menu shrank the page sideways. Guarded by
  `frontend/e2e/scrollbar-layout.spec.ts`.
- **A viewport-fixed backdrop and its overlay must share one containing
  block** (`components/HeroImage.tsx`'s `position` prop applies to the image
  *and* the dimming overlay). Pinning the image to the viewport while the
  overlay stays bound to a container lets the raw image show through
  wherever the two disagree in width.
- **A 401 mid-session logs the user out globally.** `httpClient`'s response
  interceptor turns an authentication-expired error into a window event
  (`openfarmplanner:authentication-expired`); `AuthContext` listens for it and
  clears the authenticated user, which drops the app back through
  `<ProtectedRoute />` to `/login`. The event carries the request's start
  timestamp so a slow request that started *before* a successful
  re-authentication cannot log the user back out — don't "simplify" that
  timestamp away. `AuthContext.refreshUser` (the `/auth/me/` probe) follows
  the same rule: only `{ authenticated: false }` or a 401/403 clears the user.
  A network error, a 5xx or an unreadable response keeps the signed-in user,
  since it says nothing about the session.
- **Public pages skip the startup `/auth/me/` probe**, so a signed-in visitor
  looks signed out there and `AuthContext.isSessionUnchecked` is `true`. The
  login page checks the session on demand (`retryAuthCheck`) and shows a
  loading state, never the form, until it knows: a signed-in visitor who
  clicks "Anmelden" goes straight to `/app` (or to an explicit `next`), and a
  direct visit to `/login` no longer flashes the form while the probe runs.
- **The marketing pages show who is signed in without signing the app in**
  (#2929). `usePublicSession` reads `/auth/me/` after the home, about or manual
  page is shown and keeps the answer to itself. It must not put the user into
  `AuthContext`: that writes the shared `activeProjectId` (other tabs reload),
  lets `LanguageSynchronizer` cache or save a language preference and starts
  the account hint and What's New stores. A guest demo, a failed or an
  unanswered check count as signed out, and the prerendered HTML is the
  signed-out page. "Zur App" links to `/login`, which checks the session and
  forwards as above; "Sign out" is the regular `AuthContext.logout`. The
  switch must not move page content: the signed-in hero card drops the demo
  button and shrinks, and invisible height keepers outside the card hold the
  hero section's height. The topbar button is as wide as the longer of "Sign
  in" and "Go to app" in both states, so no topbar control moves, and the
  closing section swaps its demo title for one that fits "Go to app" (#3447).
- **A stale request must not end a newer login.** Logging in rotates the
  session key and deletes the old session. Django's `SessionMiddleware`
  deletes the cookie on any response whose request's session came back
  empty, so an anonymous request sent just before the login but handled
  after it used to delete the browser's *new* session cookie and silently
  sign the user out. `config.session_middleware.ConcurrentLoginSafeSessionMiddleware`
  replaces it and leaves the cookie alone in that case; a logout still
  flushes the session and deletes the cookie. Covered by
  `config/tests/test_session_middleware.py` and the late-anonymous-request
  case in `frontend/e2e/invitation-flow.spec.ts`.
- **Project roles guide the UI.** Each view decides which controls to show
  or enable. The server independently authorizes each operation.
  - In [Project settings](../frontend/src/pages/ProjectSettingsPage.tsx),
    only admins can rename or delete the project and
    [manage members](../frontend/src/__tests__/ProjectSettingsPage.test.tsx).
    The [project views](../backend/farm/projects/views.py) call
    `require_project_admin()` for those actions.
  - [My contributions](../frontend/src/crop-library/components/MyContributionsView.tsx)
    shows admins a read-only project view alongside their own contributions.
    The [contribution views](../backend/farm/crops/views/contributions.py)
    check current admin membership for project-wide reads, including reads
    with a project token. See the [UI tests](../frontend/src/__tests__/MyContributionsView.test.tsx)
    and [API tests](../backend/farm/tests/test_contributions_api.py).
  - [Growing Areas](../frontend/src/pages/FieldsBedsPage.tsx) enables
    `canRevertHistory` in the [Graphic](../frontend/src/pages/GraphicalFields.tsx)
    for admins. The [batch revert endpoint](../backend/farm/history/views.py)
    also lets members [undo their own eligible moves](../backend/farm/tests/test_graphic_area_moves.py).
    Every operation in a linked group must qualify for that exception.

### In-memory API response cache

`frontend/src/api/responseCache.ts` wraps the axios adapter of `httpClient`, so
page navigation reuses recent list responses without any page code changing.

- **What:** only an explicit allowlist of list endpoints shared between pages.
  Auth, notifications and anything clock-dependent are never cached.
- **Key:** URL, query, `X-Project-Id`, `X-Season-Id`, `Accept-Language`. The
  cache is cleared whenever the signed-in user changes.
- **Age:** served as is for 10 s, refreshed in the background up to 60 s, never
  served older. A background refresh only updates the cache, never what is on
  screen, so it cannot disturb a row being edited.
- **Writes:** any non-GET request, failed or not, and any write through
  `authApi` clears the whole cache in this tab and the user's other tabs. A
  response requested before a write is never stored after it.
- **Memory only.** Nothing reaches `localStorage`, IndexedDB or the service
  worker (`docs/pwa.md`). A reload starts empty.

Adding an endpoint to the allowlist: check that every change to its data goes
through `httpClient` or `authApi`; data that changes without a write of the
user's own may be up to 60 s old.

## Unclear / needs check

- Whether every admin-only backend action has a matching frontend affordance
  (or a sensible error path when a member triggers it anyway) — the two lists
  were not reconciled endpoint by endpoint while writing this doc.
