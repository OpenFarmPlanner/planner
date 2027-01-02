# DataGrid Architecture

OpenFarmPlanner builds most editable tables on `EditableDataGrid`
(`frontend/src/components/data-grid/DataGrid.tsx`), a wrapper around MUI X
`<DataGrid>`. This doc covers what OpenFarmPlanner *added* on top of the
stock grid. It intentionally does not repeat:

- keyboard focus regions and the global shortcut system —
  [keyboard-architecture.md](./keyboard-architecture.md)
- the Standort/Parzelle/Beet tree view (a *different*, raw `<DataGrid>`
  page, not `EditableDataGrid`) — [occupancy-tree-hierarchy.md](./occupancy-tree-hierarchy.md)

Autosave-on-blur used to live in a separate root-level
`AUTOSAVE_IMPLEMENTATION.md`. **This document is now the single source for
it** — see "[Autosave on blur](#autosave-on-blur-useautosavedraft)" below.
The original file is kept unchanged for history at
[`archive/AUTOSAVE_IMPLEMENTATION.md`](./archive/AUTOSAVE_IMPLEMENTATION.md);
its "Applied To" section is outdated and must not be used as a reference.

**Not every table uses `EditableDataGrid`.** `FieldsBedsHierarchy.tsx`
renders a raw MUI `<DataGrid>` with its own row-data wiring and keyboard
navigation (`useHierarchyContextMenu.ts`). It shares the generic context
menu state/shell pieces with `EditableDataGrid`, but still has separate
trigger conditions and hierarchy-specific actions — when you change one,
check whether the other needs the same fix, but don't assume every layer is
shared.

New Parzelle and Beet rows in that hierarchy begin with temporary negative
IDs. The first blur save replaces the temporary row with the server row, so a
same-row cell click made while that save starts must migrate both the row edit
mode and `fieldToFocus` to the returned ID. The hierarchy captures the target
cell during the primary pointer-down capture phase, before the edited input can
blur, and its save handler reconciles that target with the returned ID.
Otherwise the replacement discards the click and touch users have to tap the
target cell twice. This does not delay or replay the pointer event.

The hierarchy ends a row edit on any pointer down outside its table wrapper
(`useHierarchyKeyboard.ts`). A select edit cell renders its options in a portal
outside that wrapper, so a pointer down on an option of a menu whose opener in
the table controls it (`aria-controls`, `findListboxPopupOpener` in
`domEventTargets.ts`) counts as inside; otherwise the row edit ends before the
picked option is applied (#1237). A pointer down on that menu's backdrop over
the edited row only closes the menu and keeps the row in edit mode; one outside
the row ends the edit — the same as `EditableDataGrid`'s
`handleSelectEditMenuClose`. As in `EditableDataGrid`, Enter on a
closed select editor only opens its menu and does not save the row
(`useHierarchyGridKeyboard.ts`); Enter in the open menu picks the option.

Ctrl/Cmd+Enter saves the edited row from whichever editor has focus, a select
(closed or with its option list open) included, in both grids (#1343). The key
matcher is `isRowSaveEnterShortcut` / `isRowSaveShortcut` in
`data-grid/rowSaveShortcut.ts`; Ctrl/Cmd+S stays in `EditableDataGrid` only.
Both grids set `defaultMuiPrevented`, because MUI would otherwise treat
Ctrl+Enter as a plain Enter and move on to the cell below. `EditableDataGrid`
saves through `saveRowFromShortcut` (the same `saveRow` path as Ctrl+S, one
save in flight per row, auto-repeat ignored, focus behavior as before); the hierarchy goes through `stopEditingRow`, the click-away path,
so incomplete drafts keep their dialog and a rejected save keeps the row in
edit mode. An open option list is portaled, but React still bubbles its keydown
through the cell: MUI's `MenuItem` first picks the focused option (Enter on a
non-native button), then the cell handler saves, so the latest choice is in the
draft before `prepareRowForSave` / MUI's `stopRowEditMode` read it. Plain Enter
in the open list is unchanged (`useSelectMenuEnterCommit.ts` ignores modified
Enter). Two details keep the open-list case reliable in the hierarchy (#2649):
MUI's `stopRowEditMode` ignores a row while a changed cell is still
pre-processed (`isProcessingProps`), and the option has just been committed in
the same keystroke, so `saveRowFromShortcut` in `useHierarchyGridKeyboard.ts`
runs the save through `runWhenRowEditSettled` (`rowSaveShortcut.ts`), at once
when nothing is pending, otherwise as soon as the pending cell has settled
(`EditableDataGrid` gets the same from `waitForPendingEditCellUpdates`). And a
bare Ctrl/Cmd keydown inside the open list is marked `defaultMuiPrevented`:
MUI would otherwise move the grid focus to that cell, which pulls the focus out
of the list and drops the highlighted option when edit mode was entered from
another cell.

## File map

```text
frontend/src/components/data-grid/
  DataGrid.tsx            EditableDataGrid<T> — the main wrapper component
  index.ts                Public barrel export
  hooks/
    useDataGridCommandApi.ts     builds the imperative EditableDataGridCommandApi
    useDataGridRowCommands.ts    addRow/editSelectedRow/openRowById/focusTable
    useDataGridDelete.ts         immediate delete + optional undo-snackbar flow
    useDataGridRowActionMenu.ts  right-click / long-press / keyboard row menu
  StableScrollbarTrack.tsx       shared track/thumb overlay for useStableDataGridScrollbar
  keyboardEditing.ts       spreadsheet edit entry points: typing, F2, Enter,
                           double click
  useSpreadsheetCellEditing.ts  the desktop spreadsheet edit model shared by
                           EditableDataGrid and the Anbauflächen hierarchy
                           (see "Spreadsheet edit model"); also attaches a
                           bubble-phase Escape listener while a row is editing
                           so Escape cancels an active row edit even after
                           focus left the row (yielding first to open popups,
                           dialogs, context menus and unrelated editors via
                           shouldCancelActiveRowEditOnEscape in
                           domEventTargets.ts)
  GridEditErrorAlert.tsx   shared error banner with the localized Discard
                           changes action (marked data-grid-view-control so
                           pointer-down does not trigger a competing blur save)
  GridEditErrorContext.tsx,
  GridCellWithEditError.tsx  per-cell save-error state (aria-invalid,
                           aria-describedby and .ofp-cell-save-error styling)
  useEditHint.ts, EditHintPopper.tsx  the shared "double-click, Enter or
                           just start typing" hint and its server-side state
  keyboardNavigation.ts    Tab/Arrow cell navigation rules, grid-API-agnostic
  AreaM2EditCell.tsx, DateEditCell.tsx, PlantsCountEditCell.tsx,
  SearchableSelectEditCell.tsx                            custom edit cells
  SelectEditCellContext.tsx, selectEditMenuClose.ts        select dropdown open/close bridge
  FullCellTooltip.tsx     full-cell hover/focus target for unavailable values
  dateEditCellUtils.ts     shared localized date parse/format helpers only
                           (its edit-cell component was removed as dead code)
  NotesCell.tsx, NotesDrawer.tsx, NotesPreviewPopover.tsx,
  useNotesEditor.ts, useNotesPreview.ts, markdown.ts,
  noteAttachmentsCache.ts               rich markdown notes + photo attachments
  useEditCellAutoFocus.ts               focus an edit cell's input once MUI
                                        reports the cell has focus
  useEditCellTabNavigation.ts           Tab forwarding out of the custom
                                        numeric/date edit cells
  useSingleSelectEditCell.ts,
  useSelectMenuEnterCommit.ts           shared wiring for the single-select
                                        edit cells: menu open/close, closed
                                        typeahead, Enter commits the focused
                                        option (MUI's Select does not while
                                        the grid is editing)
  useRowEditTracking.ts                 which rows are dirty and which of
                                        their fields failed validation; the
                                        two are cleared together
  useContinuousScrollSizing.ts,
  continuousScrollLayout.ts             how tall the grid may be in
                                        scrollMode="continuous" (see below)
  ../TruncatedTextWithTooltip.tsx       ellipsised single-line text + its
                                        overflow tooltip, in one element
  ../OverflowTooltip.tsx                overflow-only desktop tooltip wrapper
  ../AppTooltip.tsx                     the app's Tooltip (context-menu aware)
  tableClipboard.ts, TableCopyMenuItems.tsx   copy row/table as TSV
  columns.tsx, calculatedColumns.tsx    column builders (select, computed)
  dataGridUtils.tsx, handlers.ts, styles.ts, localeText.ts   shared helpers
  types.ts                              the grid's public contracts
                                        (EditableRow, DataGridAPI,
                                        EditableDataGridCommandApi)
  rowValidation.ts, draftRowReaders.ts  pure row validation, and the readers
                                        that reconstruct a row's current draft
  areaM2EditCellValue.ts                initial string shown in the m² edit cell
  StandardSingleSelectEditCell.tsx      the plain single-select edit cell
                                        (see useSingleSelectEditCell.ts above)
  EditCellNavigationContext.tsx         context an edit cell uses to hand a Tab
                                        keystroke back to the grid
  domEventTargets.ts                    which DOM target a key event landed on
                                        (combobox, Enter-to-save input, …)
  RichTextEditor.tsx, RichTextViewer.tsx,
  richText.ts, markdownComponents.tsx   the rich-text field and its rendering
  DeleteUndoSnackbar.tsx                the shared undo snackbar after a delete

frontend/src/components/contextMenu/
  CustomContextMenu.tsx          shared MUI Menu shell for app context menus
  ContextMenuActionItem.tsx      one menu row: label, optional icon, colour,
                                 emphasis and shortcut hint
  contextMenuGroups.tsx          renders grouped actions with a divider wherever
                                 the group changes; callers keep their own item
                                 markup, since the menus differ in what an item
                                 looks like, not in where the separators go
  ContextMenuIndicator.tsx,
  contextMenuIndicatorStyles.ts  the shared "actions available here" affordance
                                 and its styles, used by every host that
                                 supports right-click or long-press
  contextMenuFocus.ts            Arrow/Home/End/Enter/Esc navigation *inside* an
                                 open menu, plus focus restoration on close
  useContextMenuPositionState.ts generic open/close/reposition state
  useRowContextMenuState.ts      row-menu state plus focus restoration
  useLongPressTimer.ts           touch long-press helper
  contextMenuOpenState.ts        global "a context menu is open" signal
```

## Imperative API (`EditableDataGridCommandApi`)

A page passes a `commandApiRef` into `EditableDataGrid`; the grid populates
it on mount (`hooks/useDataGridCommandApi.ts`):

```ts
interface EditableDataGridCommandApi {
  addRow, editSelectedRow, deleteSelectedRow, deleteRow(rowId),
  getSelectedRowId, setDraftValues(rowId, values), commitDraftValues(rowId, values),
  applyDialogEditValues(rowId, values),
  reload, focusTable, openRowById(rowId, { startEdit? }),
}
```

`openRowById(rowId, { startEdit })` is the deep-link entry point: it scrolls
to and selects a row, optionally opening edit mode. Today only
`PlantingPlans.tsx` uses it — the Gantt calendar's context menu
("Anbauplan öffnen" / "bearbeiten") navigates to
`/app/planting-plans?planId=<id>&edit=true`, and `PlantingPlans.tsx` resolves
that param to `openRowById(planId, { startEdit: true })`. This deliberately
replaced an earlier `initialRow`-based approach, which always prefilled a
**new draft row** — clicking "open" on an existing task used to silently
create a duplicate-looking blank plan instead of opening the one clicked.
If you add deep-linking into another grid page, this is the reference
pattern to follow.

`/app/planting-plans/:id` and the `/app/anbauplaene/:id` alias are shareable plan
detail routes. Like Growing Areas detail routes, both keep the Planting plans
topbar title, active sidebar entry and browser tab title through the nav item's
`activePathPrefixes` in `navigation/mainNavigation.ts`. The table's row menu
keeps its grid mounted while the detail route is open. On desktop, the details
appear in a drawer with an expand action. A mobile or direct visit uses the same detail component as a full page.
Returning to the table restores focus to the invoking row action. The mounted
grid retains its search, sorting, filters, selection and scroll position. The
grid saves dirty rows before opening details. Failed saves leave the table
visible, and the detail view owns the notes guard while open. Browser history
carries the originating table's search, filters and sort so a return from a
linked crop or growing area can reconstruct the drawer and its table. The
window can resize while an open notes editor keeps its draft.

The calendar has separate actions to show details, select the grid row, and
edit the row. Growing Areas links also distinguish the existing grid selection
link from the detail route. The existing `?planId=<id>`,
`?planId=<id>&edit=true` and `?bedId=<id>&create=true` paths retain their behavior.
Detail reads can use `across_seasons=true` for one plan in the active project.
The table and edit endpoints continue to use the active season, and the detail
page offers an explicit switch to the plan's originating season.

The planting-plans date selector is an outlined toolbar button beside Columns
where the table is shown. Planned is the default. An explicit selection is saved
in browser storage per signed-in user and applies across projects and seasons.
The menu describes what each mode displays and edits. The trigger and menu are
both grid view controls,
so opening and using the menu preserves the active row draft. The existing
page help explains the modes. The date mode controls display, ordering, filter
input and clipboard export. Combined shows recorded dates first and falls back
to the plan. Actual shows a dash for unrecorded dates. The sowing column uses the
start of propagation for a home-raised crop. The planting-date column is the
start on the bed; a direct sowing has only that one date, shown once (see
[Direct sowing](#direct-sowing-one-date-one-column-3208)). In Planned, a date cell
without a planned date but with an actual date for the same activity (imported
history rows, #2659) renders the marked empty cell `ActualOnlyPlanDateCell`: the
existing comparison tooltip, reachable by focus and long press, names the actual
date and the views that show it. The cell still edits the planned date.

Planting Plans header explanations use the
[explanatory tooltip role](ux-principles.md#tooltip-roles). A header exposes
its explanation on keyboard focus and keeps its existing grid tab stop.
Page help covers the date and area rules. The central keyboard help lists
the Add planting plan shortcut.

The planned mode uses the existing row editor for editable planned dates.
Actual and combined open the shared inline date control for the actual field.
An empty actual editor suggests the plan date. Enter confirms that suggestion,
while Tab leaves it unrecorded unless the input was edited. Escape cancels the
draft. Switching between Actual and Combined keeps the draft. Planned hides it
while the planned cell is shown. The editor hands its text to the row on Enter,
Tab or when focus moves to another cell. Focus that leaves through the date-view
menu does none of these, so saving a new plan reads the pending text itself
(`readPendingActualStart`): a valid date is saved, also from the Planned view,
and an invalid or future one blocks the save with its message at the cell
(#3252). Actual date saves patch the selected field.
Only a genuine deviation is bold. The comparison tooltip shows both dates and
their difference when available, but only when it tells more than the cell:
a recorded date that differs from the plan, an expected harvest, or a locked
cell's reason. A plan without a recorded date, or equal dates, get no tooltip;
a comparison that is neither bold nor locked carries the dotted hint
underline (#2373). In Planned mode, harvest cells without a recorded actual
harvest date use `PlannedHarvestTooltipText` (#2770): the heading stays, empty
Plan/Actual lines are omitted, and at most two short statements appear below
it — the missing-date reason (missing planned planting date or missing crop
duration) when no planned harvest date exists, the expected harvest date with
its single recorded basis (actual planting date, actual sowing date for direct
sowing, or actual harvest start for an expected harvest end matching backend
`_with_recorded_harvest`; or only the expected date when no single recorded
date explains it), and the read-only reason (calculated, fixed, or start already
recorded) only when a planned harvest date exists. Perennial plans with several planned harvest periods keep their
full planned-date list in the tooltip, and harvest cells with a recorded actual
harvest date keep their comparison and #2659 hint while omitting the
read-only reason when no planned harvest date exists. In Planned mode the
harvest end is read-only (grey background, `aria-readonly="true"`, focus and
touch tooltip); the harvest start can be entered unless one of its
[locks](#planning-from-the-harvest-start-3212) applies. Which field a mode
edits is explained by the date-mode menu
and page help, not per cell. Touch users
can press and hold a comparison cell for the preview and use the rest of the row
to open its actions. Each date cell reflects whether the active mode can edit
that field. Locked cells have a grey background, also while their row is
hovered, selected or edited (translucent grey over the row's own background,
`data-grid/styles.ts`, #3225), the gridcell’s `aria-readonly` attribute and a specific explanation string from `getCellReadOnlyReason`
(boolean `true` without a message is no longer permitted). Arrow keys can reach
them. Tab and Shift+Tab during editing skip them. An unsaved new row uses the
planned date controls until the plan exists.
Phone cards keep a labelled planned date. Open the plan from the card to record
or clear actual dates in its detail page.

For large editable flat tables, `EditableDataGrid` also supports
`scrollMode="continuous"`. This keeps the free MUI DataGrid's internal page
size at 100 rows, hides the pager UI, and advances the internal row window
from wheel/touch scrolling so the table behaves like a continuous virtualized
scroll area. The full row array remains in component state, so sorting,
filtering, copy operations, and page-level mobile mirrors still operate on
the complete loaded dataset.

Continuous scroll uses `hooks/useScrollDrivenRowWindow.ts` for the internal
100-row window, `useContinuousScrollSizing.ts` for how tall the grid may be
(it measures the header, footer and any banner above the grid, since those
shift the grid's top without resizing it), and
`hooks/useStableDataGridScrollbar.ts` for the visible thumb. The same stable-scrollbar hook is re-exported for the raw
Standort/Parzelle/Beet hierarchy so both large table styles keep matching
scrollbar behavior without parallel implementations; both also render the
track/thumb overlay itself through the shared `StableScrollbarTrack.tsx`
rather than each page hand-rolling the same absolutely-positioned Boxes.

Two rules keep that thumb where it belongs. Its vertical position is written
directly to the thumb element's inline style (via the `thumbRef` both callers
pass in) instead of being returned as a rendered value — it changes on every
scroll frame, and putting it through React state re-rendered the entire grid,
rows and cells included, once per frame. And the `headerHeight` argument must
match the track's own `top` offset: MUI renders the column headers *inside*
`.MuiDataGrid-virtualScroller`, so that container's `clientHeight` covers them
too, and a thumb travelling the full `clientHeight` inside a track that starts
below the header overflows past the track's bottom edge on the last internal
page. `EditableDataGrid` therefore passes the *measured* header height rather
than `CONTINUOUS_SCROLL_HEADER_HEIGHT_PX`: it renders at compact density,
which scales that requested height down (56px becomes ~39px), and the track
follows the same measurement. The hierarchy grid passes its own
`HEADER_ROW_HEIGHT`, which is likewise the offset its track is drawn at.

The hierarchy hides MUI's own vertical scrollbar with `visibility: hidden`,
never `display: none`: MUI measures the scrollbar size on that element, and a
collapsed one measures 0, so MUI's bottom filler would reserve no room and the
horizontal scrollbar would cover the last row whenever the columns overflow.
The grid's desktop height (`getHierarchyGridHeight` in
`fieldsBedsHierarchyStyles.ts`) adds that scrollbar's height through MUI's own
`--DataGrid-hasScrollX` and `--DataGrid-scrollbarSize` variables. Headless
Chrome hides scrollbars, so the regression test lives in
`e2e/scrollbar-layout.spec.ts` (the `chromium-scrollbars` project).

`useScrollDrivenRowWindow` exports `getBalancedPageSize`, which both grids use
to size that internal window: it searches down from the 100-row cap for a page
size whose last page is full or holds at least 60 rows (209 rows become
74/74/61, not 100/100/9), so the page the user lands on at the end of the list
is never a stub. Both grids additionally size themselves for a *full* page
while the dataset spans more than one, rather than for the rows the current
page holds — see [large-dataset-rendering.md](./large-dataset-rendering.md)
for why both halves are needed.

`StableScrollbarTrack` must be rendered as a sibling of whatever wrapper Box
scrolls the table horizontally, not nested inside it — its `right: 0` is
relative to the nearest positioned ancestor, so nesting it inside content
that can be wider than the visible viewport (e.g. `surfaceSizing="contentFit"`)
pins it to the *content's* right edge instead of the *viewport's*, letting it
scroll out of view as the user scrolls the table horizontally.

`setDraftValues`/`commitDraftValues` let external code push field values
into a row that's already mid-edit (e.g. a calculated side-effect from
another field), either staying in edit mode or committing immediately.
`applyDialogEditValues` is the entry point for cells that have no edit
session at all — see "Cells edited in a popover/dialog" below.

## Autosave on blur (`useAutosaveDraft`)

Editing anywhere in `EditableDataGrid` is draft-first: input is held in local
state, nothing is sent per keystroke, and a save is attempted when the user
leaves the row (click outside, Tab away, click another row). Invalid data is
never sent — the row stays in edit mode with its errors visible. In-flight
saves are superseded by newer drafts, so the latest draft always wins.

Who uses this today: `useAutosaveDraft` is consumed only from
`components/data-grid/DataGrid.tsx` (`EditableDataGrid`), whose current sole
page user is `PlantingPlans.tsx`. `CropForm.tsx` and `Locations.tsx` moved
to explicit dialog Save/Cancel forms, and `FieldsBedsHierarchy.tsx` renders a
raw `<DataGrid>` — none of them get this behavior. The hooks remain the right
building blocks if a *form* needs blur-based autosave again.

### The hooks

`frontend/src/hooks/autosave.ts` exports both hooks and `ValidationResult`:

```typescript
const {
  draft,              // Current draft state
  setField,           // Update single field
  updateDraft,        // Update multiple fields
  errors,             // Current validation errors
  isDirty,            // Has unsaved changes
  isValid,            // Current validation state
  isSaving,           // Save in progress
  saveIfValid,        // Manually trigger save, e.g. saveIfValid('blur')
  resetDraft,         // Reset to saved state
  commitSavedState,   // Update saved state after server response
} = useAutosaveDraft({
  initialData,
  validate,   // (draft) => ValidationResult
  save,       // async (draft) => savedDraft
  onSaveSuccess,
  onSaveError,
});

useNavigationBlocker(
  isDirty && !isValid,  // Block condition
  'You have unsaved changes. Are you sure you want to leave?',
  saveBeforeLeaving,    // optional callback run before navigation proceeds
  false,                // skip the confirm dialog for in-app navigation
);
```

Wiring a field is `onChange={(e) => setField('name', e.target.value)}` plus
`onBlur={() => saveIfValid('blur')}`, with `error`/`helperText` driven by
`errors.name`. A new validation rule goes into `src/hooks/validation.ts` as a
`Validator<unknown>` returning a message string or `null`.

### Validation utilities

`src/hooks/validation.ts` provides `required`, `min(n)`, `max(n)`,
`hexColor`, `isoDate`, `email`, `positive`, `nonNegative`, `oneOf(values)`,
`maxLength(n)`, `minLength(n)`, and `validateFields` — the latter runs a list
of `{ field, validators }` entries over an object and returns
`{ isValid, errors }`. Unit tests live in `src/__tests__/validation.test.ts`
and `src/__tests__/useAutosaveDraft.test.ts`.

### Navigation protection

Two layers, and they are deliberately different:

- **Browser navigation** (tab close, reload, typing a new URL) — both
  `useAutosaveDraft` and `useNavigationBlocker` register a `beforeunload`
  listener while there are unsaved changes. The browser shows its own native
  prompt; the message string cannot be customized.
- **In-app navigation** — `useNavigationBlocker` uses React Router's
  `useBlocker`, which requires the data router API (`createBrowserRouter`,
  as set up in `App.tsx`). When blocked it optionally confirms, then awaits
  `onProceed()` before calling `blocker.proceed()`. `EditableDataGrid` passes
  `confirmBeforeProceed: false` and uses the callback to save dirty/editing
  rows *silently* before the route change continues — a route change must not
  pop a confirmation dialog for data the grid can just persist.

### MUI DataGrid integration

Autosave on the grid works by *not* preventing MUI's default `rowFocusOut`
edit stop: `handlers.ts`'s `handleRowEditStop` only sets
`event.defaultMuiPrevented = true` for `escapeKeyDown`, so Escape reliably
means "cancel" while every other exit reason falls through to
`processRowUpdate` and saves. Save failures keep the row editable with its
inline errors intact. For planting plans specifically, incomplete rows may be
saved as drafts as long as either a crop or a bed is selected.

A page can attach a fix-it action to the grid's save error alert through
`getSaveErrorAction(error, row)`. The action is shown only while that exact
message is on screen, and any later error or a successful save drops it.
Planting plans use this for the missing-spacing rejection: the alert gets a
"Kultur bearbeiten" link (`CropSpacingEditAction`). The mobile form dialog
renders the same component, so both breakpoints offer the same fix. The link
opens the general Kultur when a Sorte inherits its spacing, and opens the
Sorte only when its own stored spacing overrides the Kultur with an unusable
value (`resolveSpacingEditCropId`).

A page can also reword the alert for an error it can fix (`getSaveErrorMessage`)
and later resolve it through the command API's `resolveSaveError(rowId, values,
focusField)`: it clears the alert, applies the values to the draft, keeps the
row in edit mode and returns keyboard focus to the cell (the alert, and the
button that was pressed, unmount with it). Planting plans use both for #2772:
a planned planting or sowing date before the season that is not in the future
is rejected by the API as `planting_date_outside_season`; the alert then asks
whether the crop is already in the bed and offers "Als Ist-Termin übernehmen"
(`RecordPlannedStartAction`) before "Änderungen verwerfen". Pressing it switches
the date view to "Plan mit Ist", empties the planned date, enters the typed date
as the actual start (`actual_field_start_draft` on a new row, the actual date of
the activity on a saved plan, saved in one `PUT` and so one history step) and
leaves saving to the user. A date after the season, or a future date before it,
keeps the plain season message. Entering an actual start next to a planned date
that the season rejects drops that planned date when the row is saved; a valid
planned date is never dropped. The mobile form offers the same button
(`records_actual_start` in the form state), relabels the date field as the
actual date and sends `planting_date: null` with the actual date.

Editing a saved plan with only actual dates (`isActualOnlyPlan`), the phone
form leaves the planned date empty and optional, and sends no `planting_date`
while it stays empty (#3486). An entered date is checked as usual and becomes
the planned one.

The reverse direction (#3205) refuses an actual date that lies in the future.
The actual date editor compares with the user's local day, keeps the editor
open, saves nothing and shows the refusal through the grid's error alert
(`showEditError` / `clearEditError` on the command API), with the message at
the cell as well. Where the Planned view can edit the date (propagation start,
sowing, transplanting) the alert offers "Als Plandatum übernehmen"
(`UseAsPlannedDateAction`); Tab moves to that button, in a new row too: the
editor marks itself (`data-grid-editor-owns-tab`) so the grid's own Tab handling
of an open row leaves the key to it (#3276). Pressing it switches to
the Planned view, moves the typed date there with the linked sowing or planting
date (`plannedDatesFromColumn`) and the end of harvest that follows from it
(#3346), keeps the row in edit mode, returns focus to
the date and leaves saving to the user. Harvest dates are calculated in the
table, so their refusal has no button. A stored actual date that is still in
the future shows the same alert when its editor opens, and the button then
empties it with the same save. A past actual date stays. A row already in edit
mode has no editor for cells that only the new view makes editable, so
`resolveSaveError` starts its edit session again with the current values.
Changing the view by hand does the same (#3251), through
`restartRowEdits(..., { onlyMissingEditors: true })`, which leaves a row alone
while every editable cell has its editor; focus stays on the view menu. The
phone form offers the button when a date it took over as actual is in the
future; the plan details show the refusal at the field.

## Coupled field pairs

Two columns can present the same underlying value from two directions. Both
get an `AppTooltip` header explaining the relationship, and both carry a
`headerClassName` built from `components/data-grid/coupledFieldHeader.ts`'s
`getCoupledFieldHeaderClassName(position, isPartnerColumnVisible)` — `"start"`
on the first column of the pair, `"end"` on the second, each passed whether
*the other* column is currently visible via the page's own
`columnVisibilityModel`. This is a reusable convention, not Anbaupläne-specific:
any table that wants the same marking for its own coupled pair calls the same
helper with its own two columns.

- **Fläche (`area_m2`) / Pflanzen (`plants_count`)** — both real, persisted
  fields; which one the user last touched decides which unit
  (`area_input_unit: "M2" | "PLANTS"`) the backend recomputes the other from
  (`lastEditedFieldRef` in `PlantingPlans.tsx`, read in `mapToApiData`).
  The optional **Beetmeter (`bed_metres`)** column (#2362, hidden by default)
  is a third view of the same area and never persisted: area ÷ bed width,
  the full-width bed-equivalent length — not the occupied length of a partly
  used bed and not the row metres. Typing it sets the Fläche edit value to
  length × width (rounded to two decimals) and marks Fläche as last edited,
  so the plant count, capacity check, unchanged detection and `M2` save run
  unchanged. `planting-plans/bedMetres.ts` resolves the width for open and saved
  rows by one rule, the server's `BedWidthIndex`: the width recorded on the
  planting date the row is saved with (`getPlantingDateToSave`), without a date
  on the season's view date, and never a later width (#2362, #3228). While a
  date editor holds text that is no date, the last readable date stays in force
  (#3376): the row's planting date, or, when that cell itself is unreadable, the
  date its editor reported through `onUnreadable`. The
  unchanged saved bed and date use the plan's `bed_width_m`; any other
  combination reads the season bed list's `geometry.width_history`. Without a
  bed the project default bed width is an explicit assumption (≈). An assigned
  bed without a width on that date makes the cell read-only rather than falling
  back to the default; the tooltip says whether the bed has no width or names
  the date it is recorded from.
  In an open row the width depends on the bed and the dates and the value on the
  area, so `BedMetresEditCell` derives both from the edited row instead of being
  written to; `keepsEditorWhileLocked` leaves a width-locked cell in the edit
  session so that a new date or bed can unlock it. Only the assumed
  default-width (`≈`) and unavailable-width (`—`) cells carry the dotted hint
  underline and explanatory tooltip; values computed from a recorded bed width
  render as ordinary cells (#2596).
  The optional, read-only **Reihen (`row_count`)** column (#3210, hidden by
  default) shows the stored row count. Row count, row length, row spacing and
  area belong together (#3177), so it has no editor: `getRowCountLockReason`
  says where the rows are set, or why the cell shows "—". It joins the copied
  row only while it is shown.
- **Aussaattermin (`sowing_date`) / Pflanztermin (`planting_date`)** —
  Direct sowing has one date, shown once (see below). For standard Anzucht,
  the sowing date is the planting date minus the crop's propagation duration
  and the two editors update each other. When a plan has a separate
  `planned_propagation_start_date`, the sowing cell edits that date and the
  planting date stays independent. `frontend/src/pages/planSowingDate.ts`
  resolves the schedule shared by the grid and Anbaukalender. If neither a
  separate date nor a usable duration exists, the Planned-mode sowing cell
  shows "—" and explains the missing timing.

### Planning from the harvest start (#3212)

In the Planned view of a non-perennial plan, **Erntebeginn (`harvest_date`)** joins
the sowing/planting pair: any of the three editors moves the other two
(`plannedDatesFromColumn`). An entered harvest start gives the planting date
(minus the growth duration), which gives the sowing date as above. The growing
method's durations win over the crop's. An explicit propagation start stays where
it is. The harvest end has no editor; while the row is edited it follows the draft
(`withLinkedHarvestDates`, including deriving an unfixed harvest end from a fixed
harvest start), and so do the capacity check and the bed suggestions.

The plan stores only the resulting `planting_date`. Neither the table nor the plan
form sends `planned_harvest_start_date`, which would fix the harvest date. The
server calculates the harvest again (`PlantingPlan.harvest_dates_from` /
`PlantingPlan.harvest_end_from`), and
`tests/fixtures/plan_harvest_dates.json` pins both sides to the same cases.
Season, capacity, rotation and timing-window checks run on the planting date.

`getHarvestStartLock` locks the start, with a reason, when the row has no crop,
the growth duration is missing, the plan has a fixed harvest date
(`harvest_date_is_explicit`, released as below), or its propagation,
sowing or transplanting is recorded. Perennials keep their calculated annual
harvest. A recorded harvest alone does not lock the planned start.

**Fixed harvest dates (#3371).** An entered harvest start or end
(`isFixedHarvestDate`; not for perennials or unsaved copies) carries a lock icon
in the table and the plan details. Its locked cell names the reason and offers
**Calculate again** (`releaseField` of the lock, like the originating-season
action; not for a carried-over plan). The table saves at once: it patches
`planned_harvest_start_date` or `planned_harvest_end_date` to `null`, and the
undo message patches the old date back (`useHarvestDateRelease`). The phone form
offers it for the harvest start only, as part of the draft
(`releases_harvest_date`): it is saved with the form, and the same button takes
it back before that. The server refuses a release that would put the start after
a fixed end; its message is shown and nothing changes.

A harvest start calculated with the growth duration of the other cultivation type
carries a note ([growing methods](growing-methods.md#a-growth-duration-meant-for-the-other-cultivation-type-3500)).

The plan form follows the same rules in `planFormRules.ts`
(`planFormHarvestStart`); it leaves the field out for perennials and does not
list the harvest end.

### Another crop, cultivation type or growing method (#3227)

A change in the open row can lock or unlock date cells, and brings other
durations and, with the crop or growing method, another spacing.
`syncDependentEditCells` updates the row before it is saved:

- **Dates:** the date entered last stays and the linked ones follow
  (`setEditCellValues`); with none entered, the planting date stays. The edit
  session restarts (see below) only when a lock changed.
- **Area and plants** (crop or method, not planning type): the value entered last
  in this edit stays, otherwise the area; the other follows
  (`getLinkedAreaOrPlants` in `planting-plans/planAreaPlants.ts`). Where the
  spacing is missing it is left empty, except a plant count the plan already
  stores. A count entered last without spacing is saved as entered, so the server
  reports the missing spacing instead of the save taking the largest free area.
  Individual placements, explicit rows and a direct area layout are not touched.
- **Rounding:** every area/plants conversion of the table and the plan form goes
  through `planPlantDensity` (`planting-plans/plantDensity.ts`), which repeats
  the server's decimal arithmetic (28 significant digits, half to even for the
  area, half up for the plant count). Binary floats differ in exact half cases.
- **Highlight:** every cell whose shown value was recalculated gets
  `ofp-cell-linked-highlight`, including the harvest end, which has no editor.
- **Planning type:** another crop resets the editor to "no type of its own", which
  shows that crop's default and lets the server apply it. A type picked
  afterwards stays until the crop changes again. Back on the saved plan's crop,
  the saved type returns (`saved_crop`/`saved_planning_type` on the row,
  `planFormSavedPlanningType` in the form), because the server keeps it for an
  unchanged crop and refuses a change of it once harvests are recorded.

The grid calls a cell's `preProcessEditCellProps` and `renderEditCell` with the
row as it was before the edit session. Anything that depends on the chosen crop
or method reads the draft instead (`getRowWithUpdatedValues`, or
`otherFieldsProps` in a validation). `AreaM2EditCell` and `PlantsCountEditCell`
keep typed text only while focused, so a calculated value replaces it.

The plan form recalculates area and plants through the same function
(`planFormAreaAndPlants`). `tests/fixtures/plan_method_change.json` pins the
browser preview and the saved result to the same cases.

### Preselected cultivation type of a new plan (#3311)

The phone form for a new plan takes the cultivation type from the chosen crop,
also when it is opened from a crop: `cultivationForNewPlan()` in
`frontend/src/pages/plantingPlansUtils.ts` gives the crop's effective default
(a Sorte its Kultur's), never bought-in plants. A type the user picked (kept as
`picked_cultivation_type` in the form state; a duplicate counts as picked)
stays while the new crop allows it (`getAllowedCultivationTypesForCrop()`):
bought-in plants only with a crop that can be transplanted. Without a crop the
type is empty and the sowing date is disabled without a message. Editing a plan
never changes its type by itself, and the table does not fill in a type.
The form lists only the types the crop allows, as the table does (#3512); the
current type stays listed until changed. A crop with growing methods and a form
without a crop list every type.

### Direct sowing: one date, one column (#3208)

A direct sowing stores its date as `planting_date` (actual:
`actual_sowing_date`), and `sowing_date` reads the same value. The plan's own
`cultivation_type` decides (`isDirectSowingPlan`); a row without one keeps both
cells. Stored data, sorting, filters, search and export use both columns as
before. Only the table cells and the plan form differ:

- **Both columns visible:** Sowing shows and edits the date. Planting shows "—"
  with an explanation and is locked (`directSowingUnderSowing` in
  `getPlanDateReadOnlyReason`), so Tab skips it while editing. A carried-over
  plan keeps naming its originating season as the lock reason.
- **One column visible:** that column shows the date and stays editable, so
  hiding Sowing never hides the date.
- **Errors and warnings** follow the visible cell: backend errors on
  `planting_date` are moved to `sowing_date` while Sowing is visible, and the
  messages name the sowing date. The timing-window warning appears once.
- **Plan form:** only the sowing date field; it writes `planting_date`.
- **Phone cards** list the date once.

MUI creates a row's editors only when its edit starts. A column-visibility
change, or a change of cultivation type that turns a row into or out of a direct
sowing, therefore restarts the edit session with the current values
(`restartRowEdits` on the command API), so the newly editable cell has an editor.
The restart is synchronous, so a quick Tab keeps its target, and giving the focus
back does not open the crop list again.

### Marking the pair in the header

`components/data-grid/styles.ts`'s `dataGridSx` paints a subtle primary-colour
tint across each half's own header cell — never the cells below — using
`alpha(theme.palette.primary.main, …)` at a different opacity per colour mode
(7% light / 10% dark), the same "tint the header, not the body" pattern the
calculated harvest columns use with grey
(`CALCULATED_COLUMN_HEADER_CLASS`/`CALCULATED_COLUMN_CELL_CLASS`). Each half's
tint leaves a `theme.spacing(1)` gap on its own *outer* edge (away from its
partner) and reaches the full column boundary on its *inner* edge, so the two
halves' tints meet with no seam between them while a small gap still
separates the pair from its neighbours and from a different coupled pair.

This is a plain `backgroundImage` hard-edge `linear-gradient`
(`getCoupledFieldHeaderTintBackground`), not an absolutely-positioned
pseudo-element — that was the first implementation, and it visibly
destabilized MUI's column auto-sizing: the `ResizeObserver` that measures
header content picked up the extra generated box and the header (and the
toolbar's "Spalten" button, sharing the same layout pass) jittered by a pixel
on every render. A gradient is a paint-only background layer with no box of
its own, so it can't feed back into that measurement; `theme.direction`
decides which physical side the gradient's gap lands on, matching what
`insetInlineStart`/`insetInlineEnd` would have picked. The header's bold
label text is untouched by this. If either column of a pair is hidden (the
page's own `columnVisibilityModel`), `getCoupledFieldHeaderClassName` drops
the `start`/`end` class on the remaining one, so a lone visible half shows no
tint.

### Default header labels stay bold too

`dataGridUtils.tsx`'s `applyDefaultHeaderOverflowTooltip` (part of
`prepareDataGridColumn`, applied to every column in `EditableDataGrid`)
replaces MUI's own `.MuiDataGrid-columnHeaderTitle` element — where the
theme's `MuiDataGrid.columnHeaderTitle` bold override normally applies —
with a plain `TruncatedTextWithTooltip` for any column that doesn't supply
its own `renderHeader`. That swap has to re-apply the bold weight itself
(`dataGridHeaderLabelSx`, `components/data-grid/dataGridHeaderLabelSx.ts`) or
that column's header silently renders at normal weight while its neighbours
with a custom `renderHeader` stay bold — this is what made Anbaupläne's
"Kultur (Sorte)"/"Anbauart"/"Standort | Parzelle | Beet"/"Notizen" headers
look lighter than "Aussaattermin"/"Pflanztermin"/"Fläche"/"Pflanzen" before
it was fixed. `calculatedColumns.tsx`'s `getCalculatedColumnProps` and
`hierarchy/HierarchyColumns.tsx`'s own custom headers import the same
constant rather than redefining `{ fontWeight: 600 }` locally — it lives in
its own tiny module, not `styles.ts`, specifically so `calculatedColumns.tsx`
and `dataGridUtils.tsx` (which `styles.ts` itself imports class names from)
can use it without a circular import.

### Live-carrying the partner value while editing

Editing one field of a pair recomputes and writes the other field's edit
value immediately, using the exact same calculation helpers the save path
uses (`buildAreaAndPlantsDraft`'s plants-per-m² math for Fläche/Pflanzen;
`getPlanSowingSchedule`/`getPlantingDateFromSowingDate`/`getPlantingDateFromHarvestStart`
for the dates) —
there is deliberately no second implementation of either formula.
`PlantingPlans.tsx`'s `applyLinkedAreaPlantsValue`/`applyLinkedDateValue` call
`params.api.setEditCellValue` directly on the partner field (not
`setDraftValues`/row state — `sowing_date` has no real row field to merge
into, and the area/plants pair doesn't need the extra `setRows`/validation
work `setDraftValues` does, since `readDraftRow` already reads every
editable column's live edit value at save time regardless).

Three things make this safe rather than merely functional:

- **Skip silently when nothing is computable.** The "max" keyword (resolved
  only at save), an empty/unparsable value, a crop with no plant spacing, or
  — for the dates — no resolvable propagation or growth duration (the same
  conditions that make `sowing_date` and `harvest_date` non-editable) all
  leave the partner and the highlight untouched.
- **`linkedPartnerUpdateInProgressRef` guards `lastEditedFieldRef`/
  `lastEditedDateFieldRef`.** `setEditCellValue` re-runs the target field's
  own `preProcessEditCellProps` exactly like a real keystroke would (that's
  the same MUI replay behaviour the `lastEditedDateFieldRef` comment below
  already warns about), so without the guard a live-carried update would
  look like the user edited the partner and steal "which field wins at save"
  away from the field they're actually typing into. The guard only skips the
  `lastEditedFieldRef`/`lastEditedDateFieldRef` assignment — season/error
  validation in `preProcessEditCellProps` still runs unconditionally, so a
  planting date carried in from the sowing date still gets the season-bounds
  error marking.
- **A field's own `setEditCellValue` is awaited *before* calling the
  live-link callback.** Both are independent async calls against the same
  per-row edit-state snapshot; kicking off the partner's write while the
  field's own write is still in flight is a lost-update race (whichever
  settles last wins and silently reverts the other field written in the
  meantime). `AreaM2EditCell`/`PlantsCountEditCell`/`DateEditCell` all await
  their own `setEditCellValue` first and only then call their
  `onLastEditedFieldChange`/`onCommitted` prop.

The partner cell that was just carried along shows `ofp-cell-linked-highlight`
(`styles.ts`): a `secondary`-coloured background/border, deliberately a
different theme colour from the `primary`-based focus ring on the cell the
user is actually typing into. `PlantingPlans.tsx` tracks this as one
`{ rowId, fields }` value (`linkedPartnerHighlight`), and the `cellClassName`
also requires `api.getCellMode(id, field) === 'edit'` — so the highlight
disappears once the row is saved or the edit is cancelled; saving and discarding
also reset the value, so the next edit starts without it. It's cleared immediately on any further real
edit to a coupled field (including editing the highlighted cell itself), and
re-set to whichever field the computation just wrote.

Escape needs no special handling for linked fields: `DataGrid.tsx`'s row cancel
already restores the *entire* row from the snapshot taken when edit mode
started, which reverts all of them together since the live-carried
write only ever touched the in-progress edit session, never the saved row.

## Custom edit cells

MUI's stock edit cells didn't fit a few OpenFarmPlanner-specific needs:

- **`AreaM2EditCell` / `PlantsCountEditCell`** — both preserve the raw text
  the user is typing (including a mid-typed decimal separator or a
  temporarily invalid/partial value) instead of coercing on every
  keystroke like MUI's built-in number editor does; normalization happens
  at save time, not on each keypress. In a project with US customary units
  `AreaM2EditCell` (also the editor of bed metres, `kind="length"`) shows and
  takes ft² or ft and writes the metric number, so the draft, the linked cells
  and the save stay metric ([units](units.md#calculated-areas-and-comparisons)).
- **`DateEditCell`** (the default for any `type: 'date'` column, applied
  automatically by `dataGridUtils.tsx`'s `applyDefaultDateEditCell`) — a
  from-scratch segmented editor in the date notation of the UI language
  ([i18n](i18n.md#formatting)): per-segment cursor tracking,
  Up/Down arrows increment/decrement the active day/month/year segment
  (with correct month-length/rollover handling), Left/Right move between
  segments in the order of the text (`getDateTextSegments`: year first in
  Swedish), segment-wise typing (below), plus a hidden native `<input type="date">` behind a calendar
  icon as a picker fallback. An optional `hint` (the recommended period of a
  planned date, [timing windows](timing-windows.md#recommended-period-at-the-date))
  is shown by `DateEditHint.tsx` below the input while it has DOM focus. It is
  a `Popper` without pointer or keyboard handling rather than a tooltip, so
  it shifts no row, blocks no click and is not dismissed by scrolling; it
  describes the input through `aria-describedby`.
- **`dateEditCellUtils.ts`** no longer exports an edit-cell component —
  the component itself was confirmed unused as a `renderEditCell` anywhere
  and removed. The file now only holds the shared
  `parseEditableDateText`/`formatEditableDate`/`getDateTextSegments` helpers
  that `DateEditCell` imports; order and separator come from
  `utils/dateFormat.ts`. The parser takes day-month-year with `.`, `-` or `/`
  in every language, and year-month-day in a year-first language.
- **Typing a date into `DateEditCell`** (#3376) follows the segments of the
  notation, month first in English (US) and year first in Swedish. The rules
  are pure functions in `data-grid/dateTyping.ts`:
  - A segment is complete with all its digits, or when no further digit could
    be valid (a day starting with 4–9, a month starting with 2–9). It is padded
    to two digits and the next segment is selected; where the text ends, the
    separator is written first, so an empty cell takes `02042026`.
  - A typed `.`, `-` or `/` also moves on. Right after an automatic move it is
    ignored once, and it does nothing on an empty or the last segment.
  - A selection across segments (Ctrl+A) is replaced as a whole. Pasted text is
    inserted as it is.
  - The typed character is read from the text and caret the `input` event left
    (`findTypedCharacter`), not from `keydown`: Android on-screen keyboards
    report the key as `Unidentified`. Keep it that way.
  - An ignored separator is stopped in the native `beforeinput`, because
    rewriting the input's text costs it the browser's Ctrl+Z history (padding a
    single digit still does). React's `onBeforeInput` is `textInput`; cancelling
    that one moves the caret for on-screen keyboards.
- **`SearchableSelectEditCell`** wraps an MUI Autocomplete for single-select
  columns with large option lists (crops, suppliers) that a plain
  `singleSelect` dropdown wouldn't make browsable; `columns.tsx` also
  exposes a `createSingleSelectColumn` builder (plain dropdown) for
  short option lists — pick whichever builder matches the option-list size,
  don't default to the searchable one everywhere. The plain editor renders
  through `StandardSingleSelectEditCell`, which reuses the shared closed
  Select typeahead hook from `components/inputs/selectTypeahead.ts` so typing
  on a focused closed editor selects by the localized visible label just like
  form-level Selects. A double click on an inline `singleSelect` cell (a tap
  on touch layouts) opens row edit mode and immediately requests the mounted
  select editor to open its dropdown via `SelectEditCellContext`; keyboard
  entry into the same cell (Enter, F2) only focuses the editor. When a
  controlled select menu closes from a pointer click outside the edited row,
  `selectEditMenuClose.ts` routes that close back through the grid's normal
  save-and-exit-row path. Escape closes reuse the row cancel path. If keyboard
  navigation moves from an inline select editor into a dialog-owned cell on an
  existing row, the grid commits the select draft into local row state and exits
  inline row edit mode before the dialog opens; new draft rows keep their row
  edit session so the final create save can still validate the full row.
  Closes caused by choosing an option stay inside the current row edit session.

## Spreadsheet edit model

Both inline-editing tables — Anbaupläne (`EditableDataGrid`) and
Anbauflächen (`FieldsBedsHierarchy.tsx`) — edit like a spreadsheet on
desktop, through one shared hook, `useSpreadsheetCellEditing.ts`:

- **A single click only selects the cell.** It never starts edit mode.
- The optional Actual harvest and Crop losses summaries accept click and
  keyboard focus. Their records are edited from Planting plan details.
- **Editing starts** with a double click, Enter, F2, or by typing a
  printable character, which replaces the value. All four go through
  `useSpreadsheetEditStarter` (`keyboardEditing.ts`), so every start takes
  the same snapshot/selection path (`onBeforeEdit`) and is reported through
  `onEditStarted`. The double click is handled by us rather than by MUI's
  default (`defaultMuiPrevented`) for exactly that reason; a double click on
  a control inside the cell (expand toggle, row actions) starts nothing.
- **The browser types the first key, not the grid.** Within the `keydown`
  handler the hook opens the row (`flushSync`; MUI applies the edit state in
  layout effects, so the editor is mounted right away), focuses the editor and
  selects its text, and does *not* prevent the default action. The browser
  then types the key into that editor, replacing the value, and every later
  key (space, Backspace, caret moves, Enter, Tab, Escape) reaches the editor
  natively, at any speed. The editor's own change handling runs from the first
  character on, which unit conversion and coupled fields (area, plants, bed
  metres) depend on. Do not write the typed text with `setEditCellValue` and
  do not collect keys for later: a delayed write overwrites newer input, and
  custom editors with local text state never show it (#3504). The default is
  only prevented when the cell has no text field.
- **Select cells do not start by typing** (`acceptsTypedStartValue`): a single
  typed character is no option. They open with double click, Enter or F2, and
  their editors then take typed input themselves (typeahead). A double click on
  an inline select also opens its dropdown, as the single click did before.
- **Date cells start by typing a digit**, which is the first one of the new
  date (#3376); other characters are not part of the starter.
- **Clicking another cell while a row is edited** saves the row (MUI's
  `rowFocusOut`) and only selects the clicked cell. Clicking another cell of
  the *same* row keeps the row in edit mode and moves the editor there — this
  is row editing, so the row is saved once, when it is left.
- Enter saves and selects the cell below, Escape discards, Tab moves to the
  next editable cell — unchanged.
- **Editable cells** get the `ofp-cell-editable` class
  (`getEditableCellClassName`) and with it `cursor: text` from `dataGridSx`.
  Read-only and calculated cells, and notes/dialog cells, don't.
- **Touch and narrow layouts keep tap-to-edit.** `spreadsheetMode` is
  `!(max-width:900px) && !(pointer: coarse)`; outside it a tap still starts
  editing through `handleEditableCellClick`, and the hint is never shown.
  The mobile Anbauflächen view has its own edit sheet anyway.

**Focus after a cross-row click (Anbauflächen).** The hierarchy restores
focus after a save (`useHierarchyGridFocus`: a queued post-edit target, a
layout effect on the Edit→View transition, and a re-apply once the async
save resolves). That restore was written for Enter and Escape but also ran
after a click into another row: focus jumped back to the saved row, which
blurred and closed the edit the click had just started in the new row.
`isFocusOnOtherRowCell` now leaves focus alone when DOM focus already sits
on a cell of another row — the mouse press put it there before the save ran.
`EditableDataGrid` never moved focus after a blur save, so the Anbaupläne
table did not have the bug.

**Focus after saving a new row (Anbauflächen).** Enter on an existing row
hands the focus on to the row below. A new parcel or bed stays selected
instead: the save replaces its temporary id, so `followSavedRow` releases the
draft row before it disappears (otherwise MUI and the hidden-row fallback move
focus to a neighbour, often the location, where typing renames it) and the page
focuses the saved row. While the create request runs, the new row takes no
edit, delete or typing keys: an edit started then would be lost or create the
row a second time. A row the user moves to during the save keeps the focus, and
focus that left the table stays out. That also needs MUI's own move after Enter
or Tab (to the neighbouring cell, once the save resolves) off for new rows: the
`rowEditStop` handler drops `params.field`, without which MUI only ends the edit.

### Account-wide discovery hints

Tables and hierarchy lists share one mouse context-menu lesson and one
independent touch lesson. Opening the menu keeps its hint and anchor in place
until the menu closes. Explicit dismissal removes the hint immediately.
Graphic keeps separate mouse and touch lessons and its optional planning note.
The command palette explains its keyboard shortcut inline when opened with
the pointer. Using the shortcut or closing the hint retires that lesson.

Account bootstrap includes saved hint progress in `/api/auth/me/`. One
account store coordinates the visible hints and records meaningful events
with `POST /api/auth/account/hints/`. It refreshes on focus and reconnect
and retries unacknowledged events in memory. Show hints again in Account
settings resets all these tips along with the edit and task-drag hints.
Each write checks the account and reset generation, so a delayed request
from an earlier generation cannot undo a reset.

The temporary import reads only recognized old browser keys for the current
account during initialization. It adds the mapped lessons to saved progress
and deletes only keys the server acknowledged. Reset makes old browser keys
ineligible on every device. The removal scope and production-based schedule
are tracked in [#1888](https://github.com/OpenFarmPlanner/planner/issues/1888).

### The edit hint

A single mouse click on an editable cell (not a keyboard-generated click,
not the second click of a double click) shows `EditHintPopper`
("Doppelklick, Enter oder einfach lostippen zum Bearbeiten") through
`useEditHint`. It is a small bubble right below the clicked cell (above it
when there is no room), with an arrow pointing at the cell, styled like the
right-click tip above the tables (`ContextMenuHint`, on an opaque surface
because it floats over cells), with `role="status"`/`aria-live="polite"` and
a close button. It is a popper anchored to the cell, not a snackbar at the
page bottom: a snackbar is feedback about an action, while this explains the
element the user is looking at, so it belongs where the attention already
is. It leaves after 6 s, on the next click, on scrolling and on Escape, and
it shows at most once per page visit (per table mount), so moving on to
other cells neither brings it back nor uses up its displays.
`useSpreadsheetCellEditing` waits `EDIT_HINT_DELAY_MS` (500 ms, about the
usual double-click interval) before showing it and cancels the wait on a
double click, a key press or the next click, since a double click begins
with a lone click: without the wait the hint would flash up and use up one
of its displays right before the double click starts the edit. Group rows
(Standort, Parzelle) never trigger it.

An earlier version showed the hint only on a second single click on the same
cell. Users who clicked twice quickly produced a double click instead, which
started the edit and retired the hint before they ever saw it.

The hint is retired across tables and devices once
the user started an edit by double click, Enter, F2 or typing, closed the
hint with its button, or saw it three times. The existing flag and counter
on `accounts.UserProjectSettings` keep these rules
(`accounts/table_edit_hint.py`). Each display has a receipt so a retry counts
once. The timeout, the next click, scrolling and Escape only hide the bubble.

### Locked-cell explanation bubbles

When a user tries to edit a locked cell in Planting Plans or Growing Areas
(double click on mouse, single tap on tablet/touch, Enter, F2 or typing a
printable character — including on date and select cells),
`useSpreadsheetCellEditing` opens `LockedCellReasonPopper` with that cell's
specific reason instead of starting an edit. Unlike `useEditHint`, its state
(`useLockedCellReason`) is local and never retired per account: every attempt
explains why the cell is locked. Single mouse clicks never open it, and
controls inside a cell (expand chevrons, row actions, links) keep working
without triggering it.

`LockedCellReasonPopper` shares its popper, arrow and `ContextMenuHint`
presentation with `EditHintPopper`. Escape closes it in capture phase and
returns focus to the cell without discarding an active row edit. Opening it
sets `setReasonBubbleOpen(true)` on `GridTooltipScope`, immediately dismissing
and suppressing passive cell tooltips so the two never overlap. Bubbles without
an action button close after 6 s, on click elsewhere, on scroll or on Escape;
bubbles with an action button (such as a continued plan's "Open in original
season") stay open until click elsewhere or Escape, and `Tab` from the anchored
cell moves directly to the button (`Shift+Tab` returns to the cell).

Each table resolves reasons from one module —
`planting-plans/plantingPlanLockedCells.ts` (Planting Plans) and
`components/hierarchy/utils/hierarchyLockedCells.ts` (Growing Areas) — with no
generic fallback and no boolean `true` return value. Completeness tests fail
if any locked column or cell state lacks a specific reason. In Growing Areas,
view-mode focus and arrow keys can reach locked cells so keyboard users can
trigger their explanation, while Tab during row editing still skips them.

## Keyboard editing/navigation inside the grid

`docs/keyboard-architecture.md` still lists "applying the region-shortcut
pattern to DataGrid" as future work for the *page-level* keyboard model —
that's still true. But cell-level Tab/Arrow/Enter/F2 navigation
(`keyboardEditing.ts` + `keyboardNavigation.ts`) is fully implemented:

- **`keyboardNavigation.ts`** — pure helpers (grid-API-agnostic, easy to
  unit test) for stepping Tab/Shift+Tab/Left/Right across visible, editable
  columns, and Up/Down across rows — falling back to the nearest navigable
  cell in the target row if the same column isn't editable there (so Enter
  after editing one column doesn't get stuck on a read-only next-row cell).
  When navigation lands inside a row that is already in edit mode, the shared
  focus helper focuses the target cell's actual editor input instead of only
  the DataGrid cell wrapper; otherwise the cell can look focused while
  printable keystrokes are ignored.
- Scrolling a navigation target into view goes through
  `keyboardNavigation.ts`'s `scrollCellIntoView` / `getVisibleColumnIndex`,
  never through MUI's `getColumnIndexRelativeToVisibleColumns`. That API is
  misnamed: it resolves the field against *all* columns, hidden ones
  included, while `scrollToIndexes` indexes into the visible column
  definitions. Mixing the two is off by however many columns are hidden to
  the left and throws (`visibleColumns[colIndex].computedWidth` on
  `undefined`) once the index passes the visible column count — and because
  the throw escapes the Tab handler, keyboard navigation stops dead. That was
  the planting plans bug below the `lg` breakpoint, where both harvest-date
  columns are hidden by default: Tab out of "Pflanztermin" reached "Fläche"
  and never arrived at "Pflanzen".
- While a row is in edit mode, `EditableDataGrid` owns Tab/Shift+Tab
  navigation even when focus is inside a custom editor input. MUI's own
  native capture handlers can otherwise move to the next row before React
  editor handlers run, so the wrapper uses one grid-scoped capture listener
  that only handles Tab events originating inside the edited grid surface and
  then routes them through the same pure navigation helpers.
- **`keyboardEditing.ts`**'s `useSpreadsheetEditStarter` implements
  Excel-like "just start typing" (a printable keydown on a non-editing
  cell immediately opens edit mode and *replaces* the cell's value, see "The
  browser types the first key") and F2, Enter and double click (open
  edit mode *without* altering the value — the standard spreadsheet
  distinction between the two). Date and select cells are left out of "just
  start typing"; see "Spreadsheet edit model". The same starter also handles the row-edit edge case where Tab or
  Shift+Tab has visibly focused another editable cell but DOM focus is still
  on the cell container rather than the mounted editor input: the first
  printable key selects that target editor's text the same way, so it is typed
  there instead of being lost. If the editor input itself already owns DOM
  focus, its native input event is left untouched; restarting row edit mode
  there would discard other unsynchronized values in a newly created row. The
  hierarchy's name and dimension editors disable MUI's default input debounce
  because row-level validation across rapidly edited fields can otherwise
  complete out of order and restore an older value after a focus change.
- Notes cells and `dialogEditFields` cells (both below) are deliberately
  excluded from spreadsheet auto-edit-start, the F2/Enter flow, and
  double-click/tap-to-edit —
  Enter/Space opens their own editor instead. They remain Tab/arrow stops via
  the `isActionCell` hook, since `editable: false` alone would skip them.

### Tab at the dataset boundary

Tab inside a table belongs to the table, but it must not trap the user
(owner decision in #2155; the page-level rule is in
[keyboard-architecture.md](./keyboard-architecture.md#leaving-a-table-with-tab-or-f6)):

- **View mode.** At the dataset's last cell (Shift+Tab: first) there is no
  navigation target, so the handlers leave the key to the browser and focus
  continues to the control after (before) the table.
- **Row edit mode in `EditableDataGrid`.** Tab never leaves mid-row: inside a
  row it moves cell to cell, across rows it saves and moves on, as before. On
  the dataset's last navigable cell (Shift+Tab: first)
  `handleEditedCellTabNavigation` saves the row, and only a successful save
  requests the exit. `useBoundaryTabExit` waits until the row has left edit
  mode and checks that focus is still on the cell the Tab came from (a click
  or key elsewhere during the save wins, even on another cell of the same
  row), then focuses `getTabbableBeyond`: the control after
  (before) the table, wrapping inside a modal. At the page's edge — nothing
  follows the planting-plans table, whose notes column is the last stop —
  focus stays on the committed cell; the next Tab is a view-mode Tab and goes
  to the browser. A new row is re-keyed by its save, so the exit is requested
  with the saved row's server id. A failed save (validation, the area-limit
  dialog, a server error) keeps the row in edit mode and focus where it was.
  Once a save has been rejected with a `GridEditErrorAlert`, Tab between cells
  of that row keeps the alert visible while nothing in the row has changed; Tab
  on the row's last cell or Shift+Tab on its first cell (even when further rows
  exist above or below in edit order) then moves focus directly to the alert's
  first focusable button (`focusFirstGridEditErrorAction`) without re-sending
  the rejected row (#2844). The row stays in edit mode with its entered values,
  Enter still retries explicitly, and once any editable or dialog-edited field
  changes (`areRowDraftValuesEqual`), Tab past the row edge saves normally
  again. From the alert's buttons, Tab and Shift+Tab continue in normal page
  order.
- **The save never compares a draft with itself.** Tab into a cell with its
  own editor (notes, `dialogEditFields`) and a dialog edit copy the draft into
  `rows`; `onBeforeSaveRow`'s unchanged check then saw no difference, and the
  planting plan kept showing the edit without ever sending it. Before the
  first such copy the grid keeps the row as last loaded or saved
  (`rowBeforeDraftSyncRef`) and hands that to the check; a save, a cancel,
  removing the row or a reload drops it. `rowSnapshotRef` is not used for
  this: it is taken on selection too and can be older than a reload. Fixed
  alongside #2155.
- **`FieldsBedsHierarchy`.** Row edit mode is unchanged for valid rows: Tab
  does not wrap rows, and on a row's last cell MUI commits the row while the
  cell keeps focus; the following view-mode Tab leaves the table at the
  dataset's last cell. After a rejected save with `GridEditErrorAlert`, Tab on
  the row's last cell or Shift+Tab on its first cell while the draft is
  unchanged moves focus to the alert's first button (`onRejectedRowEdgeTab`),
  and `handleHierarchyRowEditStop` ignores `rowFocusOut` onto
  `[data-grid-view-control]` so the row stays in edit mode without re-sending
  the rejected save (#2844).

## Hover actions / row actions / context menu

Triggers: right-click, the `ContextMenu` keyboard key / `Shift+F10`, and a
550ms touch long-press (with a `.ofp-row-long-press` visual affordance
during the hold). All three funnel into the same
`hooks/useDataGridRowActionMenu.ts` state machine, positioned either at the
mouse coordinates or the focused cell's bounding rect. Menu contents:
caller-supplied row actions (duplicate/delete by default) plus
"copy row"/"copy table" (see below). Closing the menu restores keyboard
focus to whatever opened it.

Growing areas define their actions once in
`components/hierarchy/growingAreaActions.tsx` (#1637): details, creation
(add parcel or bed, several beds, individual plants, duplicate, planting
plan) and deletion last, each present only when the surface passes a handler.
The List, the mobile list and Graphic's object menus build from it, so order,
labels, icons and groups match; Graphic adds its own "Zoom to selection" after
details. "Add parcel" on a location and "Add bed" on a parcel open a compact
form in Graphic (#1635): name and exact length and width put a measured,
dashed draft rectangle into the layout at a free spot, where it gets the same
overlap and boundary warnings as a saved area; it is dragged or moved with the
arrow keys and saved together with its position in one request. Beds need a
measured parcel. "Draw parcel" / "Draw bed" (also in the "⋮" of the area
preview) starts a temporary drawing mode with an instruction and Cancel: a drag,
or two clicks or taps, pulls a Konva rectangle inside the parent with its live
metric size; while drawing, one finger draws instead of panning and a second
finger zooms and restarts the rectangle. Release opens the same form, prefilled; a changed length or width
keeps the visible top-left corner. Parcels and beds without a saved position
are packed around saved ones, so while a draft is open they keep the place
shown, and saving first stores exactly those positions. Escape or Cancel
leaves without a write and returns focus to the parent. "Edit dimensions"
on a location, parcel or bed (#1636) opens the same form without the name: the
canvas previews the new length and width from the area's stored corner, the
camera stays put, and Save sends the List's update request. A used area
therefore goes through the season preview/confirm dialog; cancelling it keeps
the form open with "The measurements were not changed". In Edit areas a click
or tap without a drag on a parcel, bed or site boundary (or the same menu
action) selects it for resizing: a Konva Transformer on a proxy of its
footprint shows corner and edge handles, larger on touch, with the live size
beside it. The handles and the inputs edit one draft in 10 cm steps; children,
stems and labels are never scaled, and keep their positions relative to the
parent. Dragging a left or top edge moves the stored position, which the save
sends with the measurements in the same request (`layout` for a parcel or bed,
`location_boundary` for a site), so the season preview applies to both at
once. Unsaved changes stay selected until saved or cancelled. Duplicating a bed or parcel keeps
the List's options (site conditions; parcel name, beds and renaming) and
places the copy in a free spot beside the existing areas, never over them;
Graphic then selects the copy so its preview shows where it went.
"Add plants" on a bed opens Graphic's planting editor on that bed (#2117); an
area of a vegetable becomes a bed-bound crop layout, and area-only planning
stays in the planting plans page's form, whose validation, area input and date
rules live in `pages/planFormRules.ts`. Clipboard actions stay List-only. In Graphic, deleting runs the checked
removal (`AreaRemovalDialog`): the server previews per area whether it is
deleted or removed from active planning in the selected season. Affected entries
are kept by default, with a separate checked deletion choice. Confirmation applies the
whole set or nothing. Like creation and resizing, it saves the shown positions of
parcels and beds that had none in the same batch, so the remaining areas stay
where they were and a gap is left (#2128). The success message offers Undo to project admins,
the only role the history revert allows. The trash button
of the selected area, its menu and the Delete key on a focused area start it.

The hierarchy table removes several parcels or several beds through the same
dialog (#3330). It selects like Graphic, not like My Crops: no mode or checkbox
column, but Ctrl/⌘/Shift+click (`isAdditiveClick`), which takes along the row
picked just before, and "Select several" in the row menu, after which taps add
and drop rows. `useHierarchyAreaSelection` keeps one kind at one location, as
Graphic's one canvas does, counts only shown rows and ends with a plain cell
click or Escape. `HierarchySelectionBar` lies over the header row, so selecting
never moves a row. The bar, the remove action in the menu of a selected row
(labelled "Remove areas") and the remove command send one request for all of them, hence one confirmation, one batch and
one Undo; shown Graphic positions are read once per affected parcel. Delete on
an editable cell still edits that cell (spreadsheet model). Where a single click
starts editing (up to 900 px), a selecting click on another row ends that edit
like a click outside the grid. Mixed parcels and beds stay Graphic-only.

Use `components/contextMenu/CustomContextMenu.tsx` for the shared menu shell,
anchor positioning and focus behavior. Keyboard navigation is enabled by
default. The shell handles arrows, Home, End, Enter, Escape and Tab during
event capture, before MUI can move focus. Where a menu starts depends on how
it was opened (#2350):
- **Keyboard opening** (the `ContextMenu` key, Shift+F10, Enter on a menu
  button): the first enabled action gets visible focus at once.
- **Pointer opening** (right-click, long press, a click on a menu button):
  the menu itself takes the focus, so no action is preselected. The first
  ArrowDown then focuses the first enabled action, the first ArrowUp the
  last one.

`contextMenuFocus.ts` tells the two apart by the last `keydown` or
`pointerdown`, not by `:focus-visible`. Chrome keeps its keyboard state when a
right-click hits an element that already has focus. Each opening renders a
fresh menu, so a menu reopened while it is still closing does not return to
the action that was active last time. A stationary pointer leaves the
keyboard-focused action highlighted. Moving the pointer over an enabled
action gives it focus. Set `keyboardNavigation={false}` for a pointer-only
menu or one that supplies its own list keyboard handler.
Use
`useContextMenuPositionState.ts` for positioned chart-style menus, and
`useRowContextMenuState.ts` when the menu should restore focus to the row or
cell that opened it.

`useContextMenuPositionState.ts` is also the app-wide exclusivity gate: when a
new app context menu opens, any previously open app context menu is closed
first. The shared DOM listeners in `utils/contextMenu.ts` guard the event
sequence around those menus. Secondary-button `pointerdown`/`mousedown`/
`pointerup`/`mouseup` events on custom-menu targets are stopped before MUI
DataGrid, chart bars, links, or buttons can treat the right-click as a normal
activation. While any custom context menu is open, the first primary-button
click/tap outside the menu is a dismiss-only gesture: it closes the menu and
suppresses the matching pointer/mouse/click sequence, so the element under the
cursor does not open a dialog, enter edit mode, navigate, or change selection.
`EditableDataGrid` also checks the same dismiss-gesture flag before accepting
a `rowFocusOut` edit stop, so a dismiss-only click cannot commit a row and
open save-time validation dialogs. The next separate click works normally.
Clicks inside the menu are excluded so menu items can run their actions.

### Tooltips never cover an open context menu

`components/contextMenu/contextMenuOpenState.ts` is a module-level store
holding "is any context menu open right now?". `useContextMenuPositionState`
registers there for as long as its menu is open, so *every* app context menu
— row menus, the hierarchy menu, the Gantt task/group menu, the yield
segment menu — reports the same signal without each page wiring anything up.

Tooltip surfaces subscribe to it and suppress themselves while it is set:

- `components/AppTooltip.tsx` is the app's tooltip and the only place allowed
  to import MUI's `Tooltip` (enforced by `no-restricted-imports` in
  `eslint.config.js`). `OverflowTooltip` (and through it
  `TruncatedTextWithTooltip`), `FullCellTooltip`, `DropdownAwareTooltip` and
  `ContextMenuIndicator` all build on it.
- the Gantt task tooltip (`gantt-chart/src/components/ui/Tooltip.tsx`)
- the notes preview popover (`useNotesPreview.ts`)

Suppression is real, not a z-index fight: an open tooltip closes, MUI's
hover/focus/touch listeners are disabled, and a tooltip whose enter delay (or
the preview's 250ms hover delay) elapses while the menu is open never opens
at all. `AppTooltip` remembers the `openSequence` it was opened in, so a
tooltip opened *before* the menu is invalidated for good — closing the menu
leaves no stale tooltip behind, and the next hover/focus/long press works
normally. This covers mouse, keyboard (`ContextMenu`/`Shift+F10`) and touch
long-press alike, because all three go through the same open state.

### Tooltip ownership in editable grids

`EditableDataGrid` and the Growing Areas list give their `AppTooltip` triggers
a `GridTooltipScope`. The most recent eligible hover, keyboard focus or touch
owns the pending opening and the popup. A later trigger replaces that request,
so an old enter delay or exit transition cannot produce a second visible popup.

Row editing and dedicated inline editors revoke the previous request. View-cell
previews stay closed while editing, and focus restoration after save or cancel
leaves them closed until a fresh interaction. Editor validation and row save or
cancel actions still have access to their tooltips. Scroll, overlay visibility,
and removal or reuse of the anchor also clear the current request. Only the
active or pending trigger needs those DOM listeners.

Truly native browser context menus — the ones the app deliberately does not
intercept over inputs/`contenteditable` (`shouldOpenCustomContextMenu`) — are
out of this mechanism's reach by definition; there is no event that says when
the browser closed its own menu.

A first-run **discovery hint** (`ContextMenuHint.tsx` /
`useContextMenuHint.ts`) shows a small "right-click a row" banner once,
only on fine-pointer desktop viewports, persisted per-user in
`localStorage` and synced across tabs — this is UX polish, not
functionality; don't remove the dismissal persistence when touching it.

Separately, `renderInlineActionCell` overlays icon buttons directly inside
one cell on row hover — this is the "hover actions" surface distinct from
the right-click menu.

**`FieldsBedsHierarchy.tsx`'s `useHierarchyContextMenu.ts` is a separate
implementation of the same right-click/long-press pattern**, because that
page uses a raw `<DataGrid>`, not `EditableDataGrid`, and needs different
data shapes (three row types/APIs, whole-row-object state) that
`EditableDataGrid` has no concept of. It shares its open/close/reposition
state machine, focus restoration, menu shell, and long-press timer with
`useDataGridRowActionMenu.ts` via small, tree-agnostic helpers
(`components/contextMenu/useRowContextMenuState.ts`,
`CustomContextMenu.tsx`, `useLongPressTimer.ts`), but the trigger conditions
and row-data wiring around that shared core are deliberately separate —
treat a UX fix to
*when/how* the menu opens (or the row-type-specific actions inside it) as
*not* automatically fixing the other; only a fix to the shared
open/close/reposition/focus-restore mechanics itself applies to both.

The hierarchy grid also coordinates its notes drawer with row editing
directly: saving notes for a new or still-editing Standort/Parzelle/Beet row
first persists the current row draft with the note value, then closes the
drawer. Users should never need to click outside the grid to make a new row
exist before saving its notes.

### Creating many similar beds

Four entries in the hierarchy's ⋮/context menu speed up laying out a
field. All of them name beds through one helper,
`components/hierarchy/utils/bedNaming.ts`: `incrementName` raises the
*last* number in a name and keeps everything around it ("E 2 8" → "E 2 9",
"Beet 09" → "Beet 10", "B-3" → "B-4"; no number → " 2" appended), and
`nextFreeName` keeps counting until the name is free in the field (bed
names are unique per field in the backend).

- **"Beet hinzufügen" (field row, `Einfg`)** prefills the new draft row
  from the field's *last* bed in the current table order: its length and
  width, and its name counted up. The values are visible and editable in
  the draft row; a field without beds still starts empty. A prefilled
  draft has a name, so clicking away saves it like any other filled draft.
- **"Beet duplizieren" (bed row, `Ctrl+D` / `⌘D`)** creates the copy right
  away (`useBedOperations.duplicateBed`): only length and width are copied
  — no notes, planting plans or layout. Beds have no explicit order, so
  the copy lands where every new row lands (top of its field, see the order
  snapshot above) and becomes the active row. The shortcut only fires and
  only calls `preventDefault` for an active, persisted bed row with no row
  in edit mode; a held key does not repeat, and a second duplicate is
  ignored while the first is still saving (both would compute the same
  name).
- **"Mehrere Beete anlegen" (field row, desktop and mobile)** opens
  `BulkBedCreateDialog` (full screen below `sm`), laid
  out to be filled top to bottom like a spreadsheet row.
  - *Maße*: the beds run along the field length (default) or width; the
    choice is shown when the field has both dimensions. Project bed defaults
    take precedence over suggestions from the field sides and the last bed.
    The path starts at the location's recommendation. Edits apply to the batch.
  - *Anzahl*: `regularBedPlacement.ts` fills rows in the measured usable area
    and skips existing footprints. The fitting-count hint updates when the
    dimensions, gap or orientation change and can be applied with a button.
    An untouched count follows the same calculation: everything that fits
    around existing beds, or one row in a parcel without beds. A typed count
    stays; an emptied one follows again from the next change of the
    arrangement, and applying the hint resumes following when both numbers
    agree. Fields with only one measured side still offer an approximate
    width-based count where available.
  - *Namen*: one "first bed" name, defaulting to `nextFreeName` after the
    last bed (otherwise the localized "Beet 1"); `buildBedNameSeries`
    applies `incrementName` to each previous name ("E 2 1", "E 2 2", …;
    "Nordbeet", "Nordbeet 2", …). Taken names are not skipped — they block
    the submit with the list of conflicts.
  - *Vorschau*: abbreviated names, per-bed and total area, and a schematic
    showing existing and proposed beds. The shared geometry reports clipped
    ground coverage and free physical space. Beds outside the parcel and
    spacing below the recommendation have distinct warnings. Incomplete
    dimensions leave the corresponding physical geometry unavailable.

  Confirmation sends the bed dimensions and optional layout positions to
  `POST /api/beds/bulk-create/` (`BedViewSet.bulk_create`). The session-only
  endpoint saves up to 1,000 beds with their `BedLayout` rows in one transaction
  and records their revisions. `runs_across_parcel` tells the Graphic how to
  orient the stored dimensions. Optional per-bed site conditions
  (`light_condition`, `soil_moisture`, `irrigation`, `soil_type`) let Graphic's
  Ctrl/⌘+D duplicate several beds in one batch. Undo uses the compact signed response
  token (`X-Bulk-Bed-Undo`) and removes the batch in one transaction if its beds
  and layouts are unchanged and none of the beds has a planting plan.
- **"Parzelle duplizieren" (field row, desktop and mobile)** opens
  `DuplicateFieldDialog`, wired through the shared
  `hooks/useFieldDuplication.tsx` so both layouts behave the same. The new
  name defaults to the source name counted up past every field name in the
  location. "Beete mitkopieren" (hidden for a field without beds) copies
  the beds with an optional find-and-replace in their names (first
  case-sensitive occurrence, `utils/fieldDuplicatePlan.ts`; the backend
  applies the same rule). An empty or taken field name, or a replacement
  that would make bed names empty or equal, blocks the action.
  `POST /api/fields/{id}/duplicate/` (`FieldViewSet.duplicate`,
  `services/field_duplication.py`) copies the location and dimensions of
  the field and the name and dimensions of each bed in one transaction —
  never notes, layouts, planting plans or crop-rotation data. A taken
  field name answers 409 `field_name_taken`, colliding bed names 409
  `bed_names_conflict` with `names`. On desktop the copy is inserted
  right below its source in the order snapshot
  (`placeDuplicatedFieldInSnapshot`) and expanded. Session-only like the
  bulk create.

Rows without an explicit sort follow their names in natural order
(`compareHierarchyNames`: "E 2" before "E 10", "E 1 9" before "E 1 10");
the name-column sort uses the same comparison. The mobile list offers
"Mehrere Beete anlegen", "Parzelle duplizieren" and "Beet duplizieren" in
the sheet's ⋮ menu (choosing any closes the sheet first; when the sheet has
unsaved edits it asks the usual discard confirmation first, like Cancel)
but keeps its own add flow for single beds. Its bed duplicate calls the
same `useBedOperations.duplicateBed` as the desktop shortcut under the next
free name, and shows the created name in a snackbar, because the mobile
list has no active row to focus.

## Mobile layout (< sm)

Below the MUI `sm` breakpoint (600px), or below a 500px viewport height,
`FieldsBedsPage.tsx` switches which component it renders for the
`effectiveViewMode !== 'graphical'` branch: the shared
`components/hierarchy/hooks/useIsMobileHierarchyLayout.ts` hook (`useTheme()`
+ `useMediaQuery(theme.breakpoints.down('sm'))` OR'd with a `max-height`
media query) picks between `FieldsBedsHierarchy.tsx` (the `<DataGrid>`
described above) and `FieldsBedsHierarchyMobile.tsx`. **The DataGrid is never
mounted below that width/height** — there is no lazy/deferred mount, the two
components are simply alternatives rendered by the same `? :` in
`FieldsBedsPage.tsx`. The height leg of the check exists for phones in
landscape: wider than `sm`, so a width-only check would render the DataGrid,
but too short for its header/row chrome, which otherwise clips the notes
column and leaves no room once the on-screen keyboard opens. In that
orientation the list keeps its normal row design but is capped to
`theme.breakpoints.values.sm` and centered, so rows don't stretch across the
full landscape width.

The mobile page reuses the same data layer as desktop:

- `useExpandedState(projectViewStateKey('fieldsBedsHierarchy', projectId))` —
  the identical per-project `localStorage` key, so expand/collapse state
  survives a resize across the breakpoint as well as new tabs and restarts.
- `usePersistentSortModel({ tableKey: 'fieldsBedsHierarchy', projectId, ... })` —
  same per-project table key; sorting persists permanently in `localStorage`
  (URL still wins on load), while `filterModel` stays in `sessionStorage`.
  Rule: **view state is permanent per project, search and filters are not.**
- `buildHierarchyIndex`/`buildHierarchyRowsFromIndex` from
  `components/hierarchy/utils/hierarchyUtils.ts` (via
  `components/hierarchy/hooks/useMobileHierarchyRows.ts`, which adds a
  `childCount` per row for the list's secondary line).

New components, all under `components/hierarchy/mobile/` unless noted:

- `HierarchyMobileList.tsx` — a flat, indentation-aware list (not a card
  list like `components/mobile/MobileCardList.tsx` — the interaction model
  differs: the chevron only toggles children, tapping the row body always
  opens the edit sheet).
- `HierarchyEditSheet.tsx` — a `SwipeableDrawer` bottom sheet for
  viewing/editing a Standort/Parzelle/Beet, or creating a new Parzelle/Beet.
  Its "⋮" menu reuses `CustomContextMenu`/`ContextMenuActionItem` anchored to
  the button (`anchorEl`, not mouse position).
- `hierarchyMobileFormatting.ts` — builds the list's secondary line.
- `../hooks/useMobileHierarchyRowOperations.tsx` — mobile's equivalent of
  desktop's `useBedOperations`/`useHierarchyDelete` wiring and
  `getHierarchyRowActions`, with "add field"/"add bed" opening the create
  sheet instead of a DataGrid draft row.
- `../hooks/useMobileHierarchyRows.ts` — see above.
- `pages/FieldsBedsHierarchyMobile.tsx` — the page-level component, analogous
  to `FieldsBedsHierarchy.tsx`.

The grid's `processRowUpdate` (`components/hierarchy/hooks/useHierarchyRowUpdate.ts`)
and the sheet's `validateAndSaveHierarchyRow` (`components/hierarchy/utils/hierarchyRowSave.ts`)
share `parseRowMeasurements` in `components/hierarchy/utils/hierarchyAreaParsing.ts`
for parcels and beds. It checks both dimensions for invalid input before
checking for negative values. Two dimensions, including zero, take precedence
over an entered area. The product or fallback area is rounded to one decimal.
The caller translates the first error and assigns it to the relevant input.

In the grid an invalid length or width also sets the edit cell's `error` flag
(`preProcessEditCellProps`), and MUI then never calls `processRowUpdate`. So
`FieldsBedsHierarchy.tsx` checks the draft with `findInvalidDimension` before
every way out of the cell (Enter, Ctrl+Enter, Tab, Shift+Tab, clicks inside and
outside the table) and reports it like an empty name: marked cell, message and
focus in the cell. Within the row the focus is held once per rejected value.

The sheet still parses localized input before saving on explicit confirmation.
The grid handles blur and draft preservation or discard. Each editor owns its
capacity checks, API calls and state updates. When changing a rule outside the
shared parser, check both save paths and mirror it wherever it applies. Location
dimensions have separate validation.

## Delete with undo — app-wide semantics

Every "Löschen" flow that shows a `DeleteUndoSnackbar` follows the same
contract, and new ones must too:

1. **The delete hits the backend immediately.** The row disappears from the
   list optimistically, but the DELETE request is sent in the same user
   action — it is never deferred until the undo window has elapsed. A browser
   reload right after deleting must never bring the record back.
2. **"Rückgängig" restores, it never cancels.** By the time the snackbar is
   visible the record is already gone server-side, so undo means calling a
   restore/recreate endpoint.
3. **A failed DELETE rolls the row back** into the list and reports the error;
   no snackbar is shown, because there is nothing to undo.
4. **Dismissing the snackbar does nothing** but drop the pending entry — it is
   not a commit point.

Where this lives:

| Entity | Delete | Undo |
| --- | --- | --- |
| Anbaupläne (`useDataGridDelete.ts`, `deleteUndoOptions`) | `api.delete` | `api.create(mapToApiData(row))` + reload |
| Kulturen (`pages/useCropDelete.ts`) | `cropAPI.delete` (soft delete) | `cropAPI.undelete` |
| Standorte/Parzellen/Beete (`hooks/useHierarchyDelete.ts`) | `locationAPI`/`fieldAPI`/`bedAPI.delete` | recreate location → field → bed, remapping parent ids |
| Lieferanten (`pages/Suppliers.tsx`) | `supplierAPI.delete` (409 when still referenced) | `supplierAPI.restoreUnlinkedDelete` with the payload the delete/unlink response returned |
| Projekte (`projects/projectDeletionFeedback.ts`) | `projectAPI.delete` (soft delete) | `projectAPI.restore` |

Entities that are recreated rather than undeleted come back with a **new id**
— the grid reloads from the backend after a restore instead of re-inserting
the old row, so sorting decides the position, not the previous id.

The supplier delete endpoint returns the same `undo_payload` shape as
`unlink-and-delete` (instead of an empty `204`) so that both supplier delete
paths share one restore endpoint.

## Notes / markdown cells

Any column listed in `EditableDataGrid`'s `notes` prop renders through
`NotesCell.tsx` instead of a normal edit cell: an icon, a plain-text
excerpt, and (unless `compactIndicator`) a hover/focus/touch-triggered
preview popover (`NotesPreviewPopover.tsx` — one shared popover instance
per grid, not one per row, opened after a 250ms hover delay). The preview is a
non-modal `Popper`: a MUI `Popover` marks the whole app `aria-hidden` while it is
open, so the cell reached next would count as covered and show no reason on
focus (#3235). Notes are
*not* edited inline — clicking opens `NotesDrawer.tsx`, a full markdown
editor (Edit/Preview tabs, a formatting toolbar) that additionally supports
photo attachments when the column has an `attachmentNoteIdField`: capture
or pick a photo, crop it by dragging a corner or side (resize), the center (move), or outside the selection (draw), and
downscale/re-encode to WebP (falling back to JPEG) client-side before
upload. On touch screens a small selection also gets a magnified control with nine separate 44-pixel drag targets. The full image stays visible while moving or resizing the selected area. `noteAttachmentsCache.ts` caches attachment fetches per note id so
re-hovering a row doesn't refetch; the drawer explicitly invalidates that
cache after upload/delete.

Deleting a photo needs no confirmation (#3450): `usePhotoDeletion` removes it at
once and offers `DeleteUndoSnackbar`, inside the open drawer (so its focus trap
reaches **Undo**) and outside it after closing. Undo calls
`POST /attachments/<id>/restore/`, which recreates the photo from its deletion
revision with the same ID, caption, image file and timestamps, so it returns to
its place. It follows the project and season rules of deleting, never duplicates
a photo, keeps the limit of 10 per note and records a `restored` history entry.
The image file is available for this because deletion retains it
(`RetainedUpload`).

The editor itself (Tiptap, the largest frontend dependency) is loaded on demand
through `LazyRichTextEditor.tsx`. Import that, never `RichTextEditor.tsx`
directly, or the editor returns to the initial bundle of every page.

`useNotesEditor.ts` holds the drawer's state — which row and field are open,
the draft, the saving flag, and the focus token that re-focuses the
attachments section on each open. It is not grid-only: any view that mounts
`NotesDrawer` uses it, including the two that render their own rows rather
than a grid (`FieldsBedsHierarchy.tsx` and the Anbaupläne mobile card list in
`PlantingPlans.tsx`). Give it the rows currently on screen, an `onSave` that
persists the value, and an `onError`; a rejected `onSave` keeps the drawer
open with the draft intact and hands its message to `onError`.

## Cells with their own editor (`dialogEditFields`)

The planting-plans bed column renders its value and inline autocomplete from
`renderCell`. It is declared `editable: false` and listed in the grid's
`dialogEditFields` so the picker can open independently of the row-edit session.

In a row that is not being edited, a single mouse click, Tab or an arrow key
focuses the cell, and double-click, Enter, F2 or typing opens the picker. While
a row is being edited, a single click on an unlocked `dialogEditFields` cell
opens the picker directly (matching the inline editors in the same row), and
the cell shows the same edit frame and dropdown arrow (`DIALOG_EDIT_ACTIVE_CELL_CLASS`)
while locked cells and rows not being edited stay unchanged. A touch tap also
opens it. When opening from a typed character, the grid includes that character
in the initial search. The picker returns focus to the cell after selection or
Esc. A plan's own retained bed, parcel or site that was removed in the selected
season is passed as `historical`: the picker pins it as a marked, non-selectable
current value and opens with no result highlighted, so Enter, a click or a tap
on it writes nothing ([#2130](./growing-area-geometry-history.md#implementation-status)).

`DialogEditCellContext.tsx` carries each explicit edit request with the cell
identity, a new token and the optional initial search. The cell consumes the
token when it opens. This keeps focus events and virtualized remounts from
replaying a previous request.

The picker writes its result back through the command API's
`applyDialogEditValues(rowId, values)`, **not** `setEditCellValue` (there is
no edit session to write into) and **not** a column `valueSetter` (which
only runs in edit mode — any side effects it had must move into the caller;
see `applyBedSelection` in `PlantingPlans.tsx`). It branches on the row's
current mode: a row already in inline edit mode — typically a new draft row
— only gets the values merged into its draft, so its own save cycle
persists everything at once; a row in view mode is saved immediately
through the normal `processRowUpdate` path, including the
`onBeforeSaveRow` gate. A failed server save keeps the saved value visible and
returns control to the picker. If the validation gate opens the row editor,
the proposed values stay in its draft so the user can correct the area.

`values` must carry **only the fields the picker changed**, never a
whole row. On a row that is mid-edit those values are pushed into the open
edit session, so a whole-row write-back would both undo newer draft edits and
re-seed every cell from a render-time snapshot. Dates make that fatal rather
than merely wrong: row state keeps them as ISO strings, but MUI stores `Date`
objects in the edit state of a `type: 'date'` column and formats them
*without* going through `valueGetter`, so a string reaching the edit state
throws while the cell renders and the error boundary takes the page down.
`applyDraftValues` therefore runs every value for a date column through
`toGridDateValue` (`dateEditCellUtils.ts`) before handing it to
`setEditCellValue`, and the date columns use the same helper as their
`valueGetter` — it maps unparseable input to `null`, so a bad value renders as
an empty cell instead of an `Invalid Date` or a crash.

`FieldsBedsHierarchy.tsx` needs no equivalent: its only
non-inline-edited column is `notes`, whose cell already opens the drawer on
a single click.

## Text overflow tooltips

Plain text headers and cells should not use tooltips that simply repeat
visible content. Shared table code uses `OverflowTooltip` for this: it
measures the hovered/focused element only on fine-pointer desktop
interaction (and while the active element resizes) and shows the full text
only when the element actually overflows. This keeps desktop truncation
recoverable without adding hover-equivalent popovers or tap targets on
mobile/touch surfaces. Inside a grid cell the preview waits the same
~600 ms as other passive cell tooltips (`EXPLANATORY_HOVER_DELAY`), so moving
the pointer across the table opens nothing; headers keep their timing.

A cell whose text is split into parts that clip on their own, such as the
planting-plan area path with an ellipsised location/field prefix, measures the
parts with `isTextClipped` (`components/textClipping.ts`) as the
tooltip's `isEligible` check, so the full path appears only while some part
is cut off. Record-specific cell hints that are not overflow previews follow
the [table cell tooltip rules](ux-principles.md#tooltip-roles): they are
marked with the shared dotted hint underline (`cellHintUnderlineSx` in
`data-grid/styles.ts`, or `data-grid/CellHint.tsx`) unless bold, grey or an
icon already marks the cell (#2373).

**Reach for `components/TruncatedTextWithTooltip.tsx` first.** The two
halves — `overflow/textOverflow/whiteSpace` and the overflow tooltip — are
one decision, and splitting them is how a cell ends up ellipsised with no
way to read the hidden text. The component renders a `Box` carrying the
truncation styles wrapped in `OverflowTooltip`, takes the full string as
`text`, and merges any extra `sx`, so a call site only states what is
specific to it:

```tsx
<TruncatedTextWithTooltip text={name} sx={{ width: '100%' }} />
```

It is used by the shared column builders (`columns.tsx`), the default
column header (`dataGridUtils.tsx`), the inline-row-action cell
(`DataGrid.tsx`) and the Anbauflächen name cell
(`hierarchy/hierarchyNameCell.tsx`), and outside tables by the topbar
project switcher, the season switcher and the varieties comparison table.

Two limits are deliberate, not oversights:

- **The inline-row-action cell only wraps plain text.** When a column
  supplies its own `renderCell`, that cell may already render a
  `TruncatedTextWithTooltip` of its own — the select column builders do —
  and two tooltips on the same text is worse than one. So the outer wrapper
  passes an empty title there and the column owns its own affordance.
- **The tooltip opens on hover, and on focus only where the text is
  focusable.** `OverflowTooltip` binds focus to the element it wraps, and a
  focus event on an enclosing button, `MenuItem` or grid cell does not reach
  a `span` inside it. Pass `focusable` to put the text in the tab order and
  get the keyboard reveal; it is off by default because turning it on
  everywhere would add a tab stop per label rather than fix that. On touch
  there is no reveal at all, by design (see above).

Where the truncated element must stay a specific MUI component — a
`Typography`, whose `variant` carries theme typography the wrapper's plain
`Box` would drop, and which already truncates via `noWrap` — wrap that
element in `OverflowTooltip` directly instead. That is the only reason to
use the wrapper by hand; the topbar page title, the Anbaukalender title,
the graphical-fields location title and the crop title selector do exactly
that.

Explanatory tooltips remain separate: icon labels,
calculated-column explanations, unavailable-value reasons, note previews,
and package/blocker diagnostics should still use their dedicated tooltip or
popover components — all of which render through `AppTooltip`, so they hide
themselves while a context menu is open (see "Tooltips never cover an open
context menu" above).

`markdown.ts`'s `stripCitationMarkers` strips AI-citation markers of the
form `【digits†identifier】` from note text. **Unclear/needs check**: trace
where such markers actually get inserted (an LLM-assisted import/enrichment
path elsewhere in the app, presumably) before documenting the "why" further
— it wasn't found in the files reviewed for this doc.

## Copy/paste

Copy-only today (no paste-in). `tableClipboard.ts` formats selected rows as
tab/newline-delimited text (dates localized `de-DE`, arrays joined with
`, `); `TableCopyMenuItems.tsx` adds "Copy row" (header + the right-clicked
row) and "Copy table" (header + every currently loaded/filtered/sorted row)
to the row-action menu — both paste directly into Excel/Sheets.

## Column visibility

Column show/hide is handled entirely by **MUI's native columns panel**
today. A custom show/hide menu and a separate ResizeObserver-driven
"autofit" responsive-hiding feature both existed earlier and were
deliberately removed in favor of it (see the git history around
`Replace custom column show/hide menu with MUI's native columns panel` and
`Fold responsive column hiding into the native visibility model`) — do not
reintroduce a bespoke visibility UI. `EditableDataGrid` only passes
`columnVisibilityModel`/`onColumnVisibilityModelChange` straight through to
the underlying MUI grid; the actual state lives in the page via
`useColumnVisibility(...)` (`frontend/src/hooks/useColumnVisibility.ts`),
which persists to `localStorage` under `tableColumns.<tableKey>` and
supports a `defaultHiddenFieldsOnSmallScreen` list that only applies until
the user makes their *first* explicit visibility choice — after that, the
user's choice always wins regardless of screen size.

`FieldsBedsHierarchy.tsx` (raw `<DataGrid>`) uses the same hook and native
panel since #1075, for its optional site-condition columns. They are listed
in `defaultHiddenFields`, which, unlike the small-screen defaults, keeps a
column hidden under a saved model that predates it. The grid wires the panel
itself (the same `showPreferences`/`preferencePanelClose` pair as
`EditableDataGrid`), and the "Name" column is `hideable: false`. See
[growing-area-site-conditions.md](./growing-area-site-conditions.md).

A table's toolbar can additionally offer a dedicated "Spalten"/"Columns"
button (today: the shared `DataGridSearchToolbar`, used by Anbaupläne and
Anbauflächen, next to "Filter")
that opens the same native panel from outside the grid. This still isn't a
bespoke visibility UI — it only drives the real `GridColumnsManagement`
panel via two new generic `EditableDataGrid` props,
`columnsPanelOpen`/`onColumnsPanelOpenChange`, which call
`apiRef.showPreferences`/`hidePreferences(GridPreferencePanelsValue.columns)`
internally and sync back via the grid's `preferencePanelClose` event (both
are opt-in: a table that doesn't pass them is unaffected). The shared
`ColumnsPanelButton` (`frontend/src/components/data-grid/ColumnsPanelButton.tsx`)
is styled like the Filter button and can be wired into any table's toolbar
the same way. `slotProps={{ columnsManagement: { disableResetButton: true } }}`
on the inner `<DataGrid>` hides the panel's Reset button while keeping
"Show/hide all"; a column can also be locked on with `hideable: false` on its
`GridColDef` — it stays listed in the columns panel, checked and disabled, so
it cannot be hidden. `hideable: false` is set on Anbaupläne's Kultur (Sorte)
column, on the "Name" column in Growing Areas (`HierarchyColumns.tsx`), and on
the generated `rowEditActions` column in `DataGrid.tsx` (a row cannot be
identified without its crop or name).

## Column sizing

Planting Plans, Growing Areas List, and the varieties comparison in Cultures
and the public Crop Library share `useGridColumnSizing`. Defaults fit localized
headings, controls and formatted cell text up to each column's automatic limit.
The table leaves extra space to the right. Growing Areas measures each full
name with its own indentation and icons. Hover and focus actions overlay the
trailing end of the name without contributing to column width (#1712). Where the
⋮ button is permanent instead (coarse pointer, or a viewport up to 900px), the
default and auto-fit widths include its 40px (`HIERARCHY_TOUCH_ACTION_PX`) and
the name ends before it with an ellipsis (#3472). A width the user set stays
as it is.

Drag a divider to set a width or double-click it to fit that column to its full
loaded content and heading. Manual widths and explicit auto-fit may exceed
the automatic limit. **Auto-fit column width** is also available in each
resizable grid column's header menu. In the varieties comparison, focus the
divider and press Enter to auto-fit or an arrow key to resize. The variety
name stays pinned while there is enough room to reach the other columns.

Planting-plan date columns are never fitted narrower than their editor needs
for the date placeholder of the UI language (`ColumnMeasurement.editor`; more
in the views that record actual dates). A width the user set wins, even when it
is narrower.

Widths are stored by stable field ID under
`tableColumnWidths.<user>.<project>.<table>`, independently of column
visibility. The key is shared across seasons in the same project. **Reset
column widths** restores content-based defaults and preserves other preferences.
When visible columns exceed the available space, the table scrolls horizontally.

Defaults are measured after fonts and the active dataset load, independently
of scrolling, search, sort order, and hierarchy expansion. Measurement includes
all rows already loaded for the active data scope, including collapsed
descendants. Paginated or remote records beyond the loaded dataset require
loading through the table's ordinary data path before auto-fit can include them.

The Cultures and public Crop Library sidebar lists and compact phone cards
have their own layouts. Account-token controls and HTML reports such as Seed
Demand, Young Plant Demand, and Yield Comparison use their dedicated layouts.

## Page-owned filtering (`externalFilter`)

A page that owns its search and filter state (today: Anbaupläne, see
[search.md](./search.md)) passes `externalFilter` to `EditableDataGrid`
instead of relying on MUI's filter model. There must never be two filter
states — one visible, one hidden in MUI — so with `externalFilter` set:

- MUI's `filterModel` is pinned to an empty model and a filter model stored in
  the URL/`sessionStorage` by `usePersistentSortModel` is ignored.
- `isRowVisible(row)` filters `rowsForGrid`, so windowing, keyboard
  navigation and "Copy table" all see the same rows. Unsaved new rows and rows
  in edit mode always stay visible, so an edit never makes its own row vanish
  (a saved row that no longer matches drops out afterwards).
- The column menu's "Filter" entry (`ExternalFilterColumnMenu.tsx`) calls
  `onOpenFilterPanel` instead of opening MUI's filter panel.
- `highlightedNoteRowIds` marks those rows' notes icons as search hits.

The callbacks reach the column menu and notes cells through
`ExternalFilterContext`, not through column props, so a new query never
rebuilds the column definitions or `slots`. Cell text highlighting works the
same way: cells read the active terms from `SearchHighlightContext`.

## Newly created rows on top (`pinCreatedRowsToTop`)

Opt-in (today: Anbaupläne). When a new row is saved, `EditableDataGrid` moves
it to the front of `stableRowOrder` instead of leaving it where the draft was
typed, keeps it visible even when `externalFilter` would hide it (the filter
itself is untouched), scrolls up to it and flashes it (`ofp-row-created`, the
shared `components/feedback/highlightFlashStyles.ts`, 2.5 s; reduced motion
holds the tint without fading). The scroll is skipped when the save was
triggered by moving into another row, which would otherwise be pulled out from
under the user. The pin never expires on a timer: it ends with the next
`refreshStableRowOrder` (sort change, MUI filter change, reload), so the row
does not jump away when the flash ends. `useCreatedRowPinning` holds the state.

The page's mobile card list does the same for a plan created through the
dialog (`pages/useCreatedPlanPin.ts`, `MobileCardList`'s `flashingId`), and
also moves focus to the new card's actions menu so it can be edited at once.

## Row history / versioning — not a grid feature

Crop version history (backed by the generic `EntityRevision` model, see
[versioning-and-history.md](./versioning-and-history.md)) is shown in a
**standalone MUI `Dialog`** on `Crops.tsx`, populated via
`cropAPI.history(...)`. It does not surface inside any grid cell,
row-action menu, or notes drawer — if you're asked to "show history in the
grid," that's new work, not exposing something that already half-exists.

## Cross-cutting utilities

- `dataGridUtils.tsx` — `isUnsavedDraftRow` (heuristic for local-only,
  not-yet-saved rows), `SaveBlockedError` (lets `onBeforeSaveRow` silently
  keep a row in edit mode without surfacing an error), `prepareDataGridColumn`
  (applies the default date edit cell and makes unsaved draft rows immune
  to active column filters), `getSortedRowIds`/`orderRowsByStableIds`
  (rows are kept in a stable client-side order rather than trusting the
  grid's own post-edit row order). `DataGrid.tsx`'s `stableRowOrder` state is
  only refreshed via `refreshStableRowOrder` on data fetch, an explicit sort
  change, or a filter change — never as a side effect of a row being
  created/saved (except `pinCreatedRowsToTop`, above) — which is what stops a create/rename in a sorted table from
  immediately jumping the row to its freshly-sorted position. Loaded rows are
  ordered by the sort, sort values and language active when the response
  arrives, not when the request started, so a header clicked during loading
  applies (#3016).
  `FieldsBedsHierarchy.tsx` (see below) is not `EditableDataGrid` and doesn't
  share this state, but `hierarchyUtils.ts`'s `computeHierarchyOrderSnapshot`/
  `applyHierarchyOrderSnapshot` implement the same pattern independently for
  its raw `<DataGrid>`, refreshed via `useHierarchyData`'s `fetchGeneration`
  (foreground fetches only) and an explicit sort-model-change handler.
  Entities absent from the snapshot (new/unsaved rows) are placed *first*
  within their entity list rather than appended last — once grouped by
  parent, that puts a newly created Standort/Parzelle/Beet as the first
  child right next to the "add" action that created it, instead of
  potentially many screens below the bottom of a long group.
  `FieldsBedsPage.tsx`'s "Standort hinzufügen" flow follows the same
  principle: it merges the created location into state directly
  (`setLocations` prepend) instead of triggering a full `fetchData()`
  reload, which would otherwise immediately re-sort the table and could
  place the new location far from the topbar action that created it.
- `handlers.ts` — `handleRowEditStop` deliberately suppresses MUI's default
  Escape-triggers-save-attempt behavior so Escape reliably means "cancel";
  see "[Autosave on blur](#autosave-on-blur-useautosavedraft)" above for how
  the blur-triggered save itself works.
- `styles.ts` — the single `dataGridSx` object defining every `ofp-*` CSS
  class referenced above (`.ofp-row-editing`, `.ofp-cell-dirty`,
  `.ofp-cell-error`, `.ofp-row-long-press`, ...). Cells that render
  `FullCellTooltip` must also use `FULL_CELL_TOOLTIP_CELL_CLASS` so its
  absolute trigger covers the cell and follows the grid's keyboard focus.
  DataGrid renderers pass `cellHasFocus`; plain read-only table cells can use
  `focusable` when the tooltip trigger itself needs a keyboard stop. Do not
  use `focusable` inside DataGrid cells or around an already focusable link.

## Growing Areas edit and save measurements

Growing Areas uses MUI row editing directly. It shares the pending row
indicator with `EditableDataGrid`. The indicator tracks its own row's save
promise. An unchanged row exits edit mode without sending a write. New
parcels use the saved row returned by the server, which keeps the existing
folder expansion and order while avoiding a full reload. The row projector
reuses unaffected entities. A changed location or parcel refreshes the
descendant rows that depend on its inherited conditions.

Measurements and parents are dated. The rows show the values recorded for the
selected season, and a save compares them with that season's version. Saving
new measurements or a new parent for a used area opens the shared
preview/confirm dialog: physical change from the season or correction. The
row's save repeats after confirmation, so its pending indicator covers the
whole flow; cancelling keeps the row's previous values. See
[growing-area geometry](./growing-area-geometry-history.md#implementation-status).

Use the [guarded local fixture procedure](work-execution-queue.md#local-test-data-handoff)
and serve a production build with `npm run preview`. From `backend/`, preview
the 24- and 640-bed fixtures before repeating each command with `--apply`.

```sh
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_growing_area_edit_benchmark --username LOCAL_USER --database-name LOCAL_DATABASE --beds 24
DJANGO_ENV=development OFP_LOCAL_TEST_DATA=1 pdm run python manage.py \
  seed_growing_area_edit_benchmark --username LOCAL_USER --database-name LOCAL_DATABASE --beds 640
```

Open **Growing Areas → List** and expand the hierarchy. Measure the first
location, parcel and bed name with a double-click or Enter. Alternate two
names, change bed length and parcel width, and verify the calculated area.
Enable the **Light** column and change the location and bed values, checking
that the children pick up the location's value when they inherit it. Use
Enter and click-away to save, Tab to move between inputs, and Escape to
discard a draft. Try moving to another row while the previous one saves.

Record the same browser, viewport, network settings and dataset size on both
revisions. Warm each path once, then collect at least 12 timings. Measure
the open action to a focused editor and the following paint. Measure the
save action to pending feedback, server response, confirmed paint and the
end of background requests. Capture the browser render profile, API
request counts, server time and SQL metrics separately. Keep timing
comparisons in the PR and deterministic behavior checks in CI.

## What to check before changing this layer

- If you change *when/how* the row-action menu opens or keyboard-navigation
  behavior, check whether `FieldsBedsHierarchy.tsx`'s implementation needs
  the same change (see above) — only the shared
  `useRowContextMenuState`/`useLongPressTimer` mechanics are common; a fix
  to trigger conditions or row-type wiring in one does not apply to the
  other automatically.
- Keep new edit cells consistent with the "preserve raw input text, defer
  normalization to save time" pattern used by the existing custom edit
  cells, rather than coercing on every keystroke.
- Don't reintroduce a custom column-visibility UI; extend
  `useColumnVisibility`/the native panel instead.
- Notes columns must stay `editable: false` and excluded from the
  spreadsheet auto-edit-start/F2 flow — they have their own editor.
- A new column whose value is only ever picked in a popover/dialog belongs
  in `dialogEditFields`, not in a `renderEditCell`. Don't reintroduce a
  cell-level edit mode whose only purpose is to reveal a button that opens
  the real editor — that costs the user a click for nothing.

### Planting-plan date headings

The planting-plan table displays the context-specific
`plantingPlans.tableHeaders` date labels and measures date columns from those
visible labels. `GridColDef.headerName` stays explicit for the column chooser,
filter controls and sort/menu accessible names; form, mobile-card and export labels also
retain `plantingPlans.columns` wording. The plant count column uses its own
`plantingPlans.tableHeaders` label without the estimate symbol. Portuguese,
Italian and Spanish short forms are recorded in the
[glossary](i18n-glossary.md#planting-plan-table-date-headings).

`plantingPlanHeaderStyles.ts` keeps labels single-line beside the sort and
menu controls. When space runs out, labels use ellipses and retain the full
text in the DOM. Overflow tooltips disclose clipped labels without adding
tab stops. Sowing and Planting use overflow help only. The Area header explains
blank and “max” entries, and the plant count header explains the estimate symbol.
The planting plans page help describes coupled fields and count calculations.
The grid uses the shared compact header height and measures the rendered
height for scroll sizing.
