# Keyboard Navigation Architecture

Date: 2026-07-03
Scope: `frontend/src`

Goal: OpenFarmPlanner should be operable almost entirely without a mouse, the
way VS Code, Figma, or Excel are — via a small number of general rules
applied consistently, not a growing pile of page-specific shortcuts.

This doc describes the architecture that makes that possible: a **focus
model** (which area of the screen is "active") and a **shortcut model**
(what a keypress does while that area is active). Both already existed in
part before this pass (`commands/`); this pass adds the focus half and wires
the two together.

## 1. Focus model — `frontend/src/focus/FocusManager.tsx`

The screen is divided into **focus regions**: the sidebar, the topbar, a
page's main content, and (optionally) more specific regions nested inside
that — a chart, a table, a calendar. Each region is registered with a
`FocusManagerProvider` (mounted once, in `main.tsx`, above `CommandProvider`):

```tsx
const containerRef = useRef<HTMLElement | null>(null);
useFocusRegion('yield-chart', containerRef, { label: 'Ertragsverteilung', order: 3 });

return <Box ref={containerRef} sx={{ ... }}>...</Box>;
```

- **F6** moves to the next region, **Shift+F6** to the previous one, cycling
  by each region's `order`. Landing in a region focuses its first focusable
  element (or the region container itself, which `useFocusRegion` makes
  focusable automatically).
- **Tab / Shift+Tab follow the page's native focus order and cross region
  boundaries freely** — sidebar → topbar → main content and back, without
  wrapping inside a region. Nobody has to know F6 to leave a region; F6 is the
  shortcut that skips a region's controls in one step. Regions do not trap
  Tab (they did until #2155). Focus is contained only where a surface is
  modal: MUI's `Dialog`/`Popover` keep their own trap and return focus on
  close. Specialized widgets own Tab inside themselves — an editable table
  moves cell to cell and hands Tab back at its dataset edge (see §4 and
  [datagrid-architecture.md](./datagrid-architecture.md#tab-at-the-dataset-boundary)).
- Hidden helper links stay out of the Tab order: the screen-reader navigation
  links in `RootLayout` are `tabIndex={-1}`, so Tab runs from the sidebar
  straight into the topbar instead of stopping on an invisible element.
- The sidebar's section headings (#2337) only name their lists: they are no
  links, toggles or Tab stops. Tab runs from Overview through the leaves, and
  the Ctrl+Shift+↑/↓ page cycle (`KEYBOARD_NAV_ROUTES`) follows the same order.
- The **active region** is tracked automatically: a single `focusin`
  listener on `document` finds which registered region contains
  `event.target`, picking the most deeply nested match when regions are
  nested (e.g. a chart region inside the page's main-content region).
- Regions get a visible focus ring for free (`.ofp-focus-region:focus` in
  `theme.ts`'s `MuiCssBaseline` override) — the container is focusable even
  with no children, so F6 always lands somewhere visible.

Registered app-wide regions (`navigation/RootLayout.tsx`): `sidebar` (order 0),
`topbar` (order 1), `main-content` (order 2, wraps the routed page). Pages
add more specific regions nested inside `main-content` as needed — see §4.

## 2. Shortcut model — `frontend/src/commands/` + `frontend/src/hooks/useKeyboardShortcuts.ts`

This already existed and is the app's shortcut manager; this pass extended
it rather than building a second one (see CLAUDE.md: avoid parallel
implementations).

- `useKeyboardShortcuts(specs, enabled, { currentContexts })` is the single
  engine that matches `keydown` against a list of `{ keys, action, when }`
  specs. It always ignores keys while the user is typing in an editable
  field (`isTypingInEditableElement`), unless a spec opts in.
- **Global commands** (`commands/commands.ts`, `commands/CommandProvider.tsx`)
  are registered by scope (`useRegisterCommands('scope-name', specs)`) and
  gated by `contextTags` (`'crops' | 'calendar' | 'plans' | ...`), which a
  page activates for as long as it's mounted (`useCommandContextTag('crops')`).
  This is *page-level* scoping — "this shortcut only applies on this page."
- **Region shortcuts** (`frontend/src/focus/useRegionShortcuts.ts`) are the
  new, finer-grained layer: single-key shortcuts (`N`, `E`, `D`, `L`, `G`, …)
  that only fire while a specific *focus region* is active, reusing the same
  `useKeyboardShortcuts` engine underneath (no second listener, no second
  matching logic):

  ```tsx
  useRegionShortcuts('crops-table', [
    { key: 'n', label: 'Neu anlegen', action: createCrop },
    { key: 'e', label: 'Bearbeiten', action: editSelected },
  ]);
  ```

  Because these are single letters gated on "region is active AND not
  typing," they can't collide with anything — different regions (and
  different pages, via context tags) can reuse the same letter for a
  different, locally obvious action.
- A binding can list more than one key combination
  (`keys: [{ ctrl: true, key: 'k' }, { alt: true, key: 'k' }]`) — used for
  the global search (the command palette), which now opens on **Ctrl+K** (the
  convention used by VS Code, Slack, Linear, GitHub) as well as the app's
  original **Alt+K**. The magnifying glass in the topbar
  (`navigation/GlobalSearchButton.tsx`, immediately left of the bell on
  desktop, before the "Mehr" menu on the compact topbar) opens the same
  palette; it has no tooltip by owner decision (#2369) and names both
  shortcuts in `aria-keyshortcuts`.
  The one-time shortcut notification appears only when the available input can
  hover or the layout is otherwise keyboard-oriented. A touch-only layout keeps
  the notification eligible for later and leaves both shortcuts available.
- Punctuation keys (`?`, `/`) match regardless of the Shift key's actual
  state, since whether they need Shift depends on keyboard layout (e.g. `/`
  is Shift+7 on a German keyboard) — see `isShiftInsensitiveKey` in
  `useKeyboardShortcuts.ts`.

### Migrated/removed shortcuts

- **Alt+S is gone.** It was used inconsistently as a page-local "focus
  search" shortcut (the project Crop Library, the calendar). It's replaced by **`/`**
  (focus the page's filter/search field) — chosen over `F` because `F`
  already means "show Feldbelegung" in the calendar; picking a shortcut that
  collides with an existing one just to match a suggestion literally would
  have been worse than picking a different, equally standard key. `/` is
  also the more universally recognized "jump to search" key (GitHub, etc.).
- **`?`, Ctrl+B (sidebar toggle)** used to be raw `window.addEventListener('keydown', ...)`
  listeners in the root layout (now `navigation/RootLayout.tsx`), duplicated a second time for `?` in
  `pages/Crops.tsx` (which meant pressing `?` on the project Crop Library page could
  open two different dialogs at once). Both are now regular commands
  registered through the same system as everything else — one listener,
  one source of truth.

In the Growing Areas Graphic, focused workspace keys use the registered camera
commands. `0` fits all, `1` zooms to a single selected parcel or bed, `R` turns
the view right, `Shift+R` turns it left, and `F` toggles fullscreen. The action
search and shortcut help show the same commands. Arrows pan the camera unless
an eligible object selection owns them; a selected saved crop layout owns them
and is nudged (#2349). Holding Space under the same focus
guard turns a primary mouse drag into a pan (#2115); controls that use Space
themselves keep it. Input and menu focus keeps its own keys, and Calendar
retains its separate bindings. Camera moves (wheel, pinch, pan, the zoom keys
and buttons, fit, the fullscreen button) keep the current selection and close only a context menu
anchored to the old view; Escape, a click on empty canvas or another object
changes it (#2300). The Undo and Redo buttons keep it as well, like their
shortcuts, and the selection shows the restored version (#2349).

In **Edit areas**, clicking or tapping a location, parcel or bed gives Graphic
focus. `Delete` starts the same checked removal as the area menu or selection
toolbar. A compatible group sends the selected IDs together. In Graphic view,
`Delete` leaves physical areas in place. Plant, layout and task interactions use
their own targets. `Ctrl`/`⌘`+`D` and checked area undo/redo also require Edit areas.

### Global search (#2369)

The palette is the app's only global search; there is no second search
system and no search of farm records (plans, crops, beds, tasks). It lists:

- **Actions and navigation**: every runnable command of the current context,
  as before, also without a query.
- **Settings** (`group: 'settings'`, query only): one result per individual
  account or project setting, from the canonical list in
  `components/settings/settingsSearchEntries.ts`. Each entry names its page
  section (the section ids are typed against the settings pages) and when it
  exists: project settings need an active project, deleting a project needs
  the project admin role, the crop-library token a platform admin, the
  developer section a development build; the guest demo offers no account
  changes. Selecting a result navigates to `<page>#<section>` with the router
  state `focusSettingsSection`, so `SettingsLayout` scrolls to the section and
  focuses its heading. It never changes a value.
- **Documentation** (`group: 'documentation'`, query only): up to five
  sections from the shared manual index (`manual/useManualContent.ts`,
  #2346) in the UI language, and the API entry points in `api/apiDocsUrl.ts`
  (API reference, the crop and variety import guide, and for platform admins
  the crop-library token docs). They open in a new tab.

Matching follows the normalization and AND rules of [search.md](search.md)
on the label, subtitle, group and aliases (`keywordList`: the UI language's
aliases plus the English ones under `navigation:globalSearch.keywords`).
Settings and documentation follow the actions, in that order. Page search
fields keep `/`, and `?` keeps the shortcut overview.

## 3. Shortcuts help (`?`)

`?` opens a single dialog (`CommandProvider`'s `helpOpen` state, previously
built but never wired to anything) showing:
1. The global search as the primary shortcut (`Ctrl+K` / `Alt+K`), because it
   lets users discover commands, page navigation, settings and the manual
   without memorizing the rest of the shortcut inventory.
2. Universal keys (F6, Shift+F6, Tab/Shift+Tab, Esc) — always relevant. The
   Tab row reads "next or previous control" (`universalShortcuts.nextControl`);
   it no longer claims Tab stays within a region.
3. The **current focus region's** single-key shortcuts (from
   `useRegionShortcuts`'s registry, filtered by `activeRegionId`).
4. All commands active for the current page (grouped by context tag, same
   list the global search searches).
5. A compact all-pages reference for page-specific shortcuts, so users can
   discover e.g. the Crops page shortcuts even while they opened help from
   account settings or another page without local commands.

This replaced three separate, drifting implementations (a static, hand
maintained list in `App.tsx`, a near-duplicate in `pages/Crops.tsx`, and
dead code in `CommandProvider.tsx` that built the right data but was never
opened) with one dynamic one that can't go stale relative to what's actually
registered.

## 4. Component model for interactive widgets (tables, charts, calendars)

There's no single shared base class for "an interactive widget" — MUI
context menus (`<Menu>`) already give Arrow/Home/End/Enter/Esc for free, and
DataGrid has its own working cell-navigation layer
(`components/data-grid/keyboardNavigation.ts`). What's shared going forward
is the *pattern*, demonstrated end-to-end on the yield distribution chart
(`pages/YieldOverview.tsx`):

1. Register the widget's container as a focus region (`useFocusRegion`).
2. Track "the current item" in state (roving tabindex): every item gets
   `tabIndex={-1}` except the current one (`tabIndex={0}`), and moving
   focus calls `.focus()` on the new current item's DOM node directly
   (`focusSegment` in `YieldOverview.tsx`) rather than relying on the
   browser to figure out where Tab should go next.
3. Arrow keys move "current item" within the widget; **Enter** activates
   the item's primary action; **Space** toggles a secondary
   view (a tooltip, in the chart's case); the `ContextMenu` key and
   **Shift+F10** open the same context menu a right-click would, positioned
   from the focused element's bounding rect instead of a mouse event.
4. A tooltip or popover driven by keyboard state must be a *fully controlled*
   `AppTooltip` (`open` always a real boolean, never `undefined`) — MUI
   locks a `Tooltip` into "uncontrolled" mode forever if its first render has
   `open={undefined}`, so a later prop flip to `true` is silently ignored.
   Hiding it while the widget's context menu is open is not the caller's job:
   `AppTooltip` force-closes every tooltip for as long as any context menu is
   open (see [datagrid-architecture.md](./datagrid-architecture.md),
   "Tooltips never cover an open context menu").

Applying this same pattern to the Gantt calendar's bars (2D, collision-based
layout) is future work — the reference implementation and this write-up are
meant to make that a mechanical port rather than a fresh design exercise
each time.

### Leaving a table with Tab or F6

Tables own Tab while focus is inside them and give it back at their edges:

- **View mode.** Tab/Shift+Tab move cell to cell (wrapping rows) through the
  complete dataset. On the dataset's first or last cell the key is left to the
  browser, so focus continues to the control before or after the table.
- **Row edit mode.** The grid keeps its cell-to-cell and row-to-row editing;
  at the dataset's edge it commits the row first and only moves out once the
  commit succeeded. After a rejected save whose error banner
  (`GridEditErrorAlert`) is shown, Tab on the row's last cell or Shift+Tab on
  its first cell moves focus directly to the banner's first button while the
  row stays unchanged and in edit mode, without re-sending the save; from the
  banner, Tab and Shift+Tab follow normal page order — details in
  [datagrid-architecture.md](./datagrid-architecture.md#tab-at-the-dataset-boundary).
- **Column header controls.** MUI redirects focus that lands on a column
  header back to the header's first control, so Shift+Tab from a header
  button (the hierarchy's expand/collapse toggles) used to loop and Tab
  could not reach the cells. `handleHeaderControlTab`
  (`useHierarchyGridKeyboard.ts`) sends Shift+Tab to the control before the
  table and Tab into the first cell of the dataset.
- **Window-level table keys.** The hierarchy's arrow keys, `Insert`,
  `Ctrl`/`⌘`+`D` and the `ContextMenu` key act only while focus is inside the
  table (or nowhere): once Tab or F6 moved focus to another control, that
  control owns the keys, even though the table stays selected until the next
  pointer press elsewhere.

`getTabbableBeyond` (`focus/focusableElements.ts`) resolves "the control
before/after the table": document order, never wrapping on the page, wrapping
inside a modal surface, and skipping other overlays such as a preview popover
the table opened in a portal.

### Continuous-scroll paging (Home/End/PageUp/PageDown)

`EditableDataGrid` and `FieldsBedsHierarchy` (see
[datagrid-architecture.md](./datagrid-architecture.md) and
[large-dataset-rendering.md](./large-dataset-rendering.md)) both load their
*complete* dataset up front but only mount one internal ~100-row page at a
time via `useScrollDrivenRowWindow`, advancing it as the user scrolls near an
edge. MUI's own keyboard handling for Ctrl/Shift+Home, Ctrl/Shift+End, and
PageUp/PageDown resolves against `getCurrentPageRows()` — the *mounted*
page only — so those keys used to jump to the edge of whatever page happened
to be loaded, not the actual start/end of the dataset. Tab and the arrow keys
were unaffected because OpenFarmPlanner already routes them through its own
navigation, resolved against the complete row array (`api.getAllRowIds()`,
which returns every id in the underlying `rows` prop regardless of
pagination) rather than MUI's page-scoped list.

`getDatasetEdgeKeyboardNavigationTarget` and
`getPagingKeyboardNavigationTarget` (`components/data-grid/keyboardNavigation.ts`)
extend the same approach to Ctrl/Shift+Home, Ctrl/Shift+End, and
PageUp/PageDown: both resolve their target against the complete dataset, then
the caller pages the row window into place (`ensureRowIndexVisible` /
`runAfterRowVisible` in `DataGrid.tsx`, `runAfterRowVisibleOnPage` in
`FieldsBedsHierarchy.tsx`) before focusing, using the same
"page-then-focus-after-the-next-paint" pattern the arrow-key navigation and
the deep-link/new-row focus flows already use. Bare Home/End are left to
MUI's default handling: they only move to the first/last column of the
*current* row, which is always already mounted, so there is nothing to fix
there.

Like the arrow keys, these are **view-mode keys**: a row that is in edit mode
keeps its own Tab/arrow/editor handling, so the paging handler bails out for
it. On desktop a single click only selects a cell (see "Spreadsheet edit
model" in `datagrid-architecture.md`), so a clicked cell already is a
view-mode focused cell for Ctrl+End or PageDown. Some e2e coverage still
presses Escape after the click; that dates from single-click editing and is
harmless on a cell that is only selected.

**Focusing a cell whose page is still mounting.** `setCellFocus` only updates
the grid's own focus state; the cell element takes DOM focus when MUI renders
it. A paging key that swaps the row window targets a row that doesn't exist in
the DOM yet, and if the element is still missing when the focus state lands,
the browser leaves focus on `<body>` while the cell keeps the roving
`tabindex="0"` that claims it is focused — the grid then looks focused but
swallows every following keypress. Two things keep that from happening:

- `runAfterRowVisible` (`DataGrid.tsx`) and `runAfterRowVisibleOnPage`
  (`FieldsBedsHierarchy.tsx`) park the focus move and run it from an effect
  keyed on the row window's page, so it happens once React has committed the
  new page. Timing it by a fixed number of animation frames instead raced
  MUI's own page-change handler, which resets focus to the first cell of the
  freshly mounted page: whichever landed last won, and when MUI won the
  browser was left with no focused cell at all.
- `focusKeyboardNavigableCell` then re-asserts the scroll and the focus state
  each frame until DOM focus has actually landed on the cell (virtualization
  can still need a scroll pass first), and keeps watching briefly afterwards
  to take focus back if it is dropped — left on `<body>` by MUI's page-change
  reset. Focus that moved to another control (Tab past the table's edge, F6,
  a click outside the grid) is a deliberate move and is left alone. A newer
  focus request — a fresh keypress or a click — supersedes an older one
  immediately.

**At the dataset edge the keys are still consumed.** `PageDown` on the last
row (and the mirrored cases) resolves to no target, but the handler still
marks the event handled instead of letting it fall through: MUI's default
would resolve the key against its mounted page and move focus to a row this
grid doesn't have rendered, losing focus entirely. Standing still is also what
a spreadsheet does there.

**PageUp/PageDown's step size is measured from the DOM, not from MUI's
`apiRef.getViewportPageSize()`.** That internal helper
(`@mui/x-virtualizer/features/keyboard.mjs`) returns `0` whenever its
dimensions state isn't marked "ready" yet, which is common here since these
grids' height is driven by `useContinuousScrollSizing`/hierarchy-specific
sizing rather than MUI's own resize observer. A `0` step size silently
collapsed to a 1-row jump once `Math.floor(0) || 1` was applied downstream —
PageUp/PageDown looked like they only moved a single row. `getViewportRowPageSize`
(`components/data-grid/keyboardNavigation.ts`) sidesteps that internal
readiness gate entirely by measuring the actual scroll container's
`clientHeight` against the grid's row height, the same
DOM-over-internal-state approach `useScrollDrivenRowWindow` already uses for
its own edge detection. Both `DataGrid.tsx` and `useHierarchyGridKeyboard.ts`
fall back to the row window's internal page size only if the container isn't
mounted yet (e.g. before first paint) — the hierarchy, whose rows vary in
height by type, deliberately measures against the *shortest* row height
(`BED_ROW_HEIGHT`) so the estimate undershoots rather than overshoots the
actually-visible row count.

Crop master-detail lists use the same local-widget approach through
`crops/useCropListKeyboardNavigation.ts`: the visible list rows are a
`listbox`/`option` set with roving tabindex, ArrowUp/ArrowDown/Home/End move
selection within the currently rendered rows, the selected row scrolls into
view, and focus stays in the list. The hook is shared by the project
project Crop Library page, the public Crop Library page, and the quick import dialog, so
filter/search state continues to define what "visible rows" means in each
surface without adding global arrow-key handlers.

### Closed Select typeahead

Plain MUI `<Select>` menus already provide text typeahead while their menu is
open, because the menu's listbox is mounted and owns the option focus. The
closed trigger, however, only exposes the current display value, so typing on
a focused but closed Select did not consistently search all options across
forms.

OpenFarmPlanner routes normal closed Select controls through
`components/inputs/TypeaheadSelect.tsx`, backed by
`useClosedSelectTypeahead`. The hook derives searchable text from the visible
MenuItem labels, uses a short multi-character buffer, ignores case, skips
disabled/hidden options, and only runs while the Select is closed. Navigation
keys, Enter, Space, Escape, Alt+ArrowDown, opened-menu typeahead, editable text
fields, and Autocomplete inputs remain owned by their native/MUI handlers.
Autocomplete-based `SearchableSelect` stays separate because it is an editable
combobox with its own input-value search behavior.

### Tab out of an open Select dropdown

MUI's `Menu` reacts to Tab by closing the dropdown and swallowing the browser's
default focus move. That is what keeps focus inside a surrounding `Dialog` or
`Popover`, but on its own it drops the highlighted option and parks focus back
on the trigger, so Tab reads as "nothing happened".

`components/inputs/selectDropdownTabNavigation.ts`
(`useOpenSelectTabNavigation`, wired into `TypeaheadSelect` for every Select in
the app) adds the two missing halves:

1. **Take over the highlighted option.** The focused `[role="option"]` carries
   MUI's `data-value`; it is matched back to the typed option list and applied
   through the same synthesized `SelectChangeEvent` the closed-Select typeahead
   uses. Multi-selects are skipped — their menu survives selections, and
   toggling an option on the way out would be surprising.
2. **Continue to the neighbouring field.** The focus scope is the Select's
   nearest modal surface (`[role="dialog"]`, `[role="alertdialog"]`,
   `.MuiPopover-paper`), where Tab wraps at the edges, or its `<form>`, where it
   does not — a page form must stay leavable. Outside both, focus is left alone.

The focus move deliberately runs from an effect: MUI restores focus to the
trigger while committing the close, so anything scheduled earlier is overwritten
again. Arrow keys, Enter, and Escape stay entirely with MUI.

**Modal dialogs must not add a second focus trap.** MUI's `Dialog` already
contains Tab, `aria-hidden`s the page behind it, and restores focus to the
element that opened it. `AreaAssignmentDialog` and `CropForm` used to run
their own `document`-level Tab traps on top of that; both had to opt out while a
dropdown was open — precisely the gap focus escaped through — and both fought
MUI's restore with `requestAnimationFrame(() => …focus())` calls. They are gone;
new dialogs should rely on MUI and, if a field needs special Tab handling, add
it at the input level the way `TypeaheadSelect` does.

## 5. Adding this to a new page

```tsx
// 1. Register the page's own region(s), nested under 'main-content'.
const tableRef = useRef<HTMLElement | null>(null);
useFocusRegion('my-page-table', tableRef, { label: 'Meine Tabelle', order: 10 });

// 2. Register single-key shortcuts, scoped to that region.
useRegionShortcuts('my-page-table', [
  { key: 'n', label: 'Neu anlegen', action: handleCreate },
  { key: 'e', label: 'Bearbeiten', action: handleEdit, when: () => Boolean(selectedRow) },
]);

// 3. If the widget has a list of items, use roving tabindex + arrow keys
//    (see YieldOverview.tsx's segments for the reference pattern).
```

No new provider, no new listener, no page-specific keydown plumbing — the
existing `FocusManagerProvider` and `CommandProvider` (already mounted once
in `main.tsx`) pick it up automatically, and it shows up in the `?` dialog
without any extra wiring.

## 6. Testing

- `frontend/src/__tests__/focus/FocusManager.test.tsx` — region
  registration/cycling/active-region-tracking, Tab leaving a region to the
  browser in both directions, and `useRegionShortcuts` scoping.
- `frontend/src/__tests__/focusableElements.test.ts` — `getTabbableBeyond`
  (where Tab lands after a widget, modal wrap, overlays skipped).
- `frontend/e2e/focus-region-outline.spec.ts` — real-browser traversal across
  sidebar, topbar and main content (1440 px and 375 px), F6/Shift+F6, the
  account form, the shortcuts dialog's trap and focus return, and the Kulturen
  list, all with visible focus in both directions.
- `frontend/e2e/planting-plans-tab-navigation.spec.ts` and
  `frontend/e2e/fields-beds-keyboard-focus.spec.ts` — Tab at the tables'
  dataset edges, failed saves keeping the edit, the hierarchy header and
  arrow keys after F6.
- `frontend/src/__tests__/commandProvider.test.tsx` — Ctrl+K/Alt+K palette
  alias, `?` shortcuts-help dialog, Ctrl+B sidebar toggle as a command.
- `frontend/src/__tests__/globalSearch.test.tsx` and
  `frontend/e2e/global-search.spec.ts` — global search matching, settings
  visibility, documentation and manual results, the topbar magnifier, deep
  links into settings sections and focus restoration.
- `frontend/src/__tests__/YieldOverview.test.tsx` — chart arrow-key/Enter/
  Space/ContextMenu-key navigation (`describe('keyboard navigation on the
  chart bars')`).
