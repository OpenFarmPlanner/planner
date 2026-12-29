# Design System

OpenFarmPlanner styles its UI through **one system: the MUI theme**. There is
no utility-class framework, no CSS modules, and no per-component stylesheet.
This page says where a given style belongs so the question does not have to be
re-decided per change.

| Where | What belongs there |
| --- | --- |
| **`frontend/src/theme.ts`** | decisions that apply to a component *type*: palette, radii, typography weights, and the `components` overrides for Button, Dialog, Alert, Tooltip, DataGrid, focus rings |
| **`sx` on a component** | one instance: spacing, layout, a local colour pulled from the theme |
| **a `*Styles.ts` module** | an `sx` object reused by more than one component |
| **`frontend/src/index.css`** | global element base styles only — currently 70 lines |

**Do not add a `.css` file for a component.** If a style feels like it needs
one, it almost always belongs in `theme.ts` (because it is a decision about a
component type) or in a `*Styles.ts` module (because it is shared).

---

## 1. Why a single system

The app renders essentially all of its UI through MUI components, and
`theme.ts` already carries the component-level design decisions. A second
styling system — utility classes, CSS modules, another framework — would not
remove any of that; it would sit next to it. Every styling change would then
start with a choice between two valid answers, and the answer would drift
depending on which file was read first.

This was evaluated explicitly, including a working Tailwind CSS v4
integration, and rejected for that reason. What the evaluation *did* surface
is what this page and the cleanup around it fix: the problem was never the
absence of a framework, it was **dead CSS and undocumented conventions**.

## 2. The shared style modules

`sx` objects that more than one component needs live in a `*Styles.ts` module
next to their owner, typed as `SxProps<Theme>`:

- `components/layout/pageContainerStyles.ts` — the page shells
- `navigation/navigationStyles.ts`, `navigation/topbarMenuStyles.ts`
- `notifications/notificationStyles.ts`
- `components/data-grid/styles.ts`
- `components/buttons/segmentedControlStyles.ts`
- `components/contextMenu/contextMenuIndicatorStyles.ts`
- `pages/fieldsBedsHierarchyStyles.ts`
- `pages/auth/authPageStyles.ts`

Reach for an existing one before adding another.

## 3. Values

**Spacing** is MUI's 8px unit. `sx={{ p: 2 }}` is 16px, `sx={{ p: 0.5 }}` is
4px. Do not write `sx={{ padding: '10px' }}` — pick the nearest step.

**Colours** come from the theme, never as literals:

```tsx
sx={{ bgcolor: 'surface.surfaceHoverBackground', color: 'primary.dark' }}
```

`theme.ts` defines, beyond MUI's own palette, a `surface` group (app, sidebar,
topbar, content and surface backgrounds, borders), a `navigation` group
(inactive/hover/active text, icon, background and border for nav items), and a
`brandDark` group (background, eyebrow and body-text tones for a dark
forest-green marketing section set apart from the app chrome, e.g. the public
landing page's Open Source section; AA-checked against `brandDark.background`
— headings on it use plain white instead), and `libraryLocal` (a full palette
colour, violet, for a crop-library value kept locally against the library —
the pin in the sync and pull dialogs and on pinned crop-form fields; it stays apart
from pull `info`, push `warning` and in-sync `success`, and `main` is ≥ 4.5:1
against white), and `cropActivity` (the four seasonal crop activities, see
[Crop activity colours](#crop-activity-colours)), and `taskStatus` (the task
board's column `background` and status `accent` for pending, in progress and
completed; each accent is ≥ 3:1 and body text ≥ 4.5:1 on its background). Read it before introducing a
colour — there is very likely already a token for what you need.

**Main navigation sections** (#2337): Overview stands alone, the other
destinations sit under four always-expanded sections whose order and
membership come from `group` in `MAIN_NAV_ITEMS` (`navigation/mainNavigation.ts`).
`NavigationSections` renders each section as a list named by its heading, in the
desktop sidebar and the phone drawer alike. All headings share
`getNavigationGroupHeadingSx` (14 px, weight 600, `text.primary`); leaves keep
their own style, a common inset and the green active treatment. In the collapsed
sidebar the headings are visually hidden and only a small gap separates the
sections.

**Stage label** (#2341, #2365): a destination with `stage` in `MAIN_NAV_ITEMS`
shows a one-word label after its leaf text in the expanded sidebar and the
phone drawer, as a compact filled pill (`navigationStageBadgeSx`): fully
rounded, `primary.main` with `primary.contrastText` (about 6:1; `primary.light`
would fall below WCAG AA for 12 px text), 12 px, weight 600, 2 px × 8 px
padding, no icon or border, 8 px after the label and vertically centred. It is
part of the link, not a focus stop, and the link's accessible name and the
collapsed sidebar's tooltip name it too; the collapsed icon row is unchanged.
While the label is visible, the leaf has a delayed explanatory tooltip
(`navigation:stage.<stage>Help`) that describes the link without renaming it.
Remove the flag once the destination is finished.

**Breakpoints** are MUI's defaults: `sm` 600, `md` 900, `lg` 1200, `xl` 1536.
Use the responsive object form (`px: { xs: 0, sm: 2 }`) or
`theme.breakpoints.down('sm')`, not a hand-written media query.

**Page gutter on phones:** below `sm` the page shells in
`components/layout/pageContainerStyles.ts` run edge to edge (only the device
safe-area insets apply), which suits full-bleed lists and grids. A page whose
content is free-standing headings, buttons, fields and cards (the task board,
harvests, yield overview, young-plant demand, crop-library moderation) passes
`mobileInset` to `PageContainer` for a 16px inset instead — never a
per-component margin. It uses whichever is larger, 16px or the safe-area inset.

**Radii** come from `shape.borderRadius` (4px). `sx={{ borderRadius: 2 }}` is
8px.

**Detail-page actions** (`components/layout/DetailPageActions.tsx`) show their
text label only from `ACTION_LABEL_BREAKPOINT` (`lg`, 1200px) up; below that
they stay icon-only and surface the label as a tooltip, the same way a disabled
button explains itself. That keeps the actions beside the title of a detail
header on tablet and small-desktop widths, where a multi-word title wraps
between its words next to them. The switch is plain responsive `sx`, not a
measured width, so the header renders at its final size on the first paint;
the media query in the component only picks the tooltip text.

The header rows in `CropDetail` and `PublicCropLibraryPage` share
`components/layout/detailHeaderStyles.ts`: the actions move to a row of their
own below the title only when a single word of it does not fit beside them, so
a name like "Buschbohne" is never broken mid-word. The title column's flex
basis is its `min-content` width, which is why the title must not use
`overflowWrap: 'anywhere'`. Phone headers keep their single non-wrapping row.
The shared app topbar follows the same rule with measured widths: its page
actions move into a left-aligned second row only when they do not fit beside
the title, help and global controls (see
[the topbar section of the architecture overview](architecture-overview.md)).

**Form fields** are compact app-wide: `theme.ts` makes `size="small"` the
default for `TextField`, `FormControl`, `Select` and `Autocomplete`, so every
form shares the 40px field height. Pass `size="medium"` only where a taller
field is deliberate. A button sitting beside a field in one row matches that
height on desktop. Use `helperText` for validation errors only. When a field
needs explaining, put an info button at its end (`crops/FieldInfoButton.tsx`,
combined with a library pin by `crops/fieldEndAdornment.tsx`), named
"Info zu {Feldname}". Every info button of the crop and library forms, also in
a label or heading (`inline`), behaves the same (#1342): hovering the icon or
focusing it with the keyboard shows the help while the pointer or focus stays;
a click, tap, Enter or Space pins it; activating it again, Escape (which does
not close the dialog), a click elsewhere or moving focus away closes it, and a
dismissal holds until the pointer leaves the icon. Hovering or focusing the
field itself shows nothing, so a long form stays quiet under the pointer. The
crop form keeps such help for the few fields whose meaning is not obvious
(propagation, growth and harvest duration, rotation break, thousand kernel
weight). Older forms may still attach an
`AppTooltip` to the field itself; there use a placement that keeps an
Autocomplete's options list visible (`top-start` or `right`).

**Form grids** (`components/forms/formLayout.ts`): `formGridSx` is one column
on a phone and three equal columns from `sm` up. The tracks are fixed: a short
field keeps its column width instead of stretching, so all rows and sections of
a form line up even when a row has fewer than three fields. Fields inside it
use `formGridFieldSx`, or `formGridDoubleColumnSx` / `formGridFullRowSx` to span
columns. The crop form uses it for every section, and each section has at most
three fields per row. Two inputs that form one value (a from/to range) are one
field, `components/inputs/RangeField.tsx`: a single outlined field with its
label in the border ("Saattiefe (cm)"), the "Von" and "Bis" inputs side by
side behind a thin divider, and the same height, border, focus and error
state as any other field, so it sits in one grid cell on the line of its
neighbours. The label names the group; each input has its own accessible name
("Saattiefe von (cm)"). From greater than To shows an inline error below the
field.

### Crop activity colours

`palette.cropActivity` holds one colour per seasonal crop activity, kept apart
from the generic `primary`/`success`/`warning`/`info` state colours so that a
theme change to those never recolours an activity (#2132):

| Token | Activity | Colour | Contrast on the track (`surface.surfaceSubtleBackground`) |
| --- | --- | --- | --- |
| `propagation` | Anzucht | blue `#0288d1` | 3.67:1 |
| `directSowing` | Direktsaat | violet `#8e44ad` | 5.58:1 |
| `transplanting` | Pflanzung | orange `#eb6b02` | 3.01:1 |
| `harvest` | Ernte | green `#2e7d32` | 4.88:1 |

The agreed orange `#ed6c02` reaches only 2.96:1 on the track, below the 3:1
for graphical objects, so `transplanting` is the smallest darker step of the
same hue and saturation that reaches 3:1. A unit test pins the four values and
the 3:1 floor.

Today the timing-window year bar in the crop details
([timing-windows.md](timing-windows.md#crop-form-and-detail-view)) is the only
view that colours these activities; it maps each kind through
`crops/timingWindowStyles.ts`. Its lanes are labelled, so the colour is never
the only cue, and the calculated harvest adds a hatch, a dashed border and an
italic label. In a colour-vision simulation (Machado 2009) the closest pairs
remain apart by lightness: blue and violet with deuteranopia (CIEDE2000 8.2),
orange and green with protanopia (7.7); with deuteranopia the orange becomes a
mustard yellow at about 2.6:1 on the track, still clearly visible beside its
label.

Reuse these tokens wherever one of the four activities gets a colour of its
own. Colours with another meaning stay as they are: the planting calendar and
the graphical bed view draw growth, harvest and propagation in shades of the
crop's display colour (crop identity, `getGanttPhaseColors`), and task urgency
and status, bed capacity, recorded versus planned dates and planning hints keep
their status colours. A unit test pins that the calendar keeps crop shades.

### Loading buttons

A button that shows a spinner while saving uses MUI's `loading` with
`loadingPosition="start"`, never a conditional `CircularProgress` in `startIcon`
or `endIcon` (ESLint rejects it; it
[crashes on translated pages](i18n.md#browser-translation), #2946). `loading`
also disables the button. The button keeps its size while saving:

- Without a start icon, `theme.ts` puts the 16px spinner into the side padding
  next to the label. This needs at least 20px side padding.
- A button with less padding (the Graphic dimension toolbar) omits
  `loadingPosition`: the spinner is centered and the label hidden meanwhile.
- With a start icon, pass the icon unconditionally; the spinner covers its place.
  Pass `loadingIndicator` when the spinner is not 16px.

## 4. Text that can overflow

Any single-line label that can be longer than its container — a table cell,
a topbar title, a button label — uses
`components/TruncatedTextWithTooltip.tsx` rather than a hand-written
`overflow: hidden; text-overflow: ellipsis; white-space: nowrap`. It pairs
those styles with an `OverflowTooltip`, so the full text is reachable on
hover — and on keyboard focus where the text is `focusable` — and only while
the text is actually cut off.
Truncating is not always the right answer: a surface with room to wrap, such
as the project menu, stays wrapping so the full name is readable without a
pointer at all. See
["Text overflow tooltips"](./datagrid-architecture.md#text-overflow-tooltips)
for the component's API, its two deliberate limits, and the case that still
wraps `OverflowTooltip` by hand.

Text that wraps inside a narrow card or table cell uses `wholeWordWrapSx`
(`components/text/wholeWordWrapStyles.ts`): word-boundary wrapping, language-aware
`hyphens: 'auto'` and `overflowWrap: 'break-word'` as the last resort for URLs.
Do not use `overflowWrap: 'anywhere'` there: it shrinks the container's
min-content width and splits a single word at an arbitrary character.

## 5. The two remaining stylesheets

Only two `.css` files are left in the app, and both are deliberate:

**`src/index.css`** — non-theme global element base styles: the root font
rendering settings, the body reset, the `overflow-x` clamp (whose comment explains a
non-obvious interaction with MUI's modal scroll lock — read it before touching
it), link decoration, and `h1`. The `overflow-x: hidden` clamp on `#root` (and on
RootLayout's outer wrapper) makes both scroll containers, which disables
`position: sticky` inside them — so the app bar's `position="sticky"` does not
actually stick. A page that needs a sticky app bar sets the
`sticky-app-bar` body class, which swaps the clamp to `overflow-x: clip`
(same clipping, no scroll container); today only the planting-plan page does,
on mobile, for its sticky search row. Global colours, link states, and the minimum
body width live in `MuiCssBaseline` so they can consume theme tokens.

**`src/pages/GanttChart.css`** — overrides for the vendored Gantt library in
`src/gantt-chart/`. Every rule targets `.rmg-*` DOM that this app does not
render itself, so it cannot be expressed as `sx`; the wrapper's own box model
lives on `<Box>` in `GanttChart.tsx`. `.gantt-container-wrapper` survives
purely as the scoping hook for these rules and as the selector the Gantt e2e
specs use. The exception is a rule that needs a theme colour: those go into
that `<Box>`'s `sx` as a descendant selector (e.g. the clickable tree row's
`action.hover` background and `primary.main` focus ring), so they still read
the palette instead of adding another hand-synced literal here.

This file also sets the library's `--rmg-primary-color`, `--rmg-task-color`
and `--rmg-hover-color`. Those three are the only colour literals that are
*allowed to stay* outside `theme.ts` — the library consumes them as CSS custom
properties and plain CSS has no access to the MUI theme, so keep them in sync
by hand.

A third stylesheet exists but is not the app's: `src/gantt-chart/src/styles/gantt.css`
ships with the vendored Gantt library. Treat it as third-party code — changes
there are library patches, not app styling (see
[occupancy-tree-hierarchy.md](./occupancy-tree-hierarchy.md)).

**Enforcement status:** ESLint's local
`theme-tokens/no-hardcoded-style-values` rule rejects application-owned
colour literals, pixel spacing, and pixel-based border radii (including
individual-corner radius properties) in style
properties. Use numeric MUI radius factors or derive compound corner values
with `theme.spacing()`. The theme and vendored
Gantt package are deliberately excluded; user/domain colour data (for example
crop swatches) also remains valid outside the theme. The maintained UI has no
remaining rule findings, so new violations fail lint rather than accumulating
as warnings.

## 6. i18n and writing direction

The UI ships German and English (see [i18n.md](./i18n.md)), both
left-to-right. Nothing in the styling encodes a direction today, and a future
RTL locale should stay a layout concern rather than a styling one:

- **Prefer the logical properties** where a style follows the reading
  direction: `paddingInline`, `marginInline`, `insetInlineStart`,
  `textAlign: 'start'`. MUI's `px`/`mx` shorthands already compile to the
  logical `padding-inline`/`margin-inline`, so the common cases are
  direction-safe by default.
- **Use physical properties only for physically-defined values.** The page
  gutter in `pageContainerStyles.ts` applies `env(safe-area-inset-left)` with
  `paddingLeft`, not `paddingInlineStart`: the inset describes the physical
  left edge of the device, so a logical property would move it to the wrong
  side in RTL.

## 7. Verifying a visual change

`frontend/e2e/responsive-layouts.spec.ts` checks eight main routes at four
viewports (375 / 768 / 1024 / 1440) for horizontal overflow and visible
headings, attaching screenshots for human visual review. Focused responsive
and cross-browser specs guard dialog bounds, reachable actions, field widths
and intentional mobile/desktop variants.

Per [`CLAUDE.md`](../CLAUDE.md), inspect captures for clipping, overlap and
unintended reflow. Screenshot pixels are not a CI gate and require no
rebaseline approval.

## 8. When data fails to load

A failed request is never shown as "no data". The app runs behind a proxy that
can answer with an HTML 5xx page, so every load path has to survive that:

- A failed first load shows an error `Alert` with `LoadRetryButton`
  (`components/LoadRetryButton.tsx`) as its action, and **no** empty state, empty
  table or "add" call to action below it. `EditableDataGrid` does this itself
  through `loadErrorMessage`; pages with their own fetch track a load-failed
  state (`Locations`, `Crops`, `FieldsBedsPage`, `Suppliers`, `SeedDemand`,
  `YoungPlantDemand`, `YieldOverview`, `Dashboard`, and the crop library).
  Dashboard setup checklists and yield filters also stay hidden on load failure.
  Retry reloads the page data without reloading the browser or resetting filters.
  The library shows one page-level error instead of repeating it in narrow
  panels. Retry alerts use `loadRetryAlertSx` so long translated words wrap
  beside the action on narrow screens.
- A failed session check (`/auth/me/`) says nothing about the session:
  `ProtectedRoute` shows `RuntimeErrorState` with a retry instead of sending a
  signed-in user to the login page. Only a 401 or 403 ends the session.
- Auth forms get `auth:error.serverUnavailable` for a 5xx without a structured
  body and for a timeout.
- Both API clients give up after `API_REQUEST_TIMEOUT_MS`
  (`api/requestTimeout.ts`), so a spinner cannot run forever. Uploads are exempt,
  because their duration depends on the file and the connection.

## 9. Notifications over open dialogs

`AlertSnackbar` (`components/feedback/AlertSnackbar.tsx`) portals into
`document.body` (or the fullscreen element) and is layered above open dialogs,
so a message raised while a dialog is open stays readable and announced. An
error raised while a modal dialog is open stays until it is closed with ×
instead of hiding after five seconds; clicks inside the dialog do not dismiss
it.

While a dialog is open, a bottom-anchored snackbar must not cover the
dialog's actions: `useDialogActionsClearance`
(`components/feedback/openDialogLayering.ts`) measures the topmost open
dialog's `DialogActions` and, when its default position would overlap them,
lifts the snackbar to one spacing unit above them (never above the viewport
top). It keeps that position until its exit transition has finished: touching a
dialog button dismisses the snackbar, and one that dropped back while fading out
would take the click meant for the button. With no dialog, or with a footer that already sits above the snackbar,
the position is unchanged. Dialogs therefore keep their footer buttons in
`DialogActions` rather than a custom footer.

## 10. Responsive UI and mobile regression protection

These rules and the review checklist apply to every UI component or style
change. They are binding; `CLAUDE.md` ("Responsive UI and Mobile Regression
Protection") keeps their essentials and the `visual-review` skill gives the
order of capture and inspection.

- Treat desktop, tablet, and mobile layouts as separate UI states that must be
  considered deliberately.
- Do not interpret a desktop change as an intended mobile change unless the
  task explicitly says so or the mobile impact is functionally necessary.
- Preserve existing mobile behavior and layout by default when the task does
  not ask for mobile changes.
- Check changes to shared components, styles, buttons, action menus, headers,
  toolbars, breakpoints, or layout containers for mobile impact before treating
  them as safe.
- Avoid broad style or component changes that accidentally alter mobile
  variants. Use explicit responsive props, breakpoint-specific styles,
  separated layout branches, or scoped component variants when needed.
- Avoid technical duplication, but never at the cost of distinct desktop and
  mobile requirements.
- Preserve intentional differences between desktop and mobile. Do not align a
  working mobile view to desktop purely for consistency.
- When a change also affects mobile for product reasons, design the mobile
  interaction intentionally instead of deriving it mechanically from the
  desktop solution.
- Account for mobile constraints: narrow width, touch target size, absent hover
  states, long-press instead of right-click, browser Back behavior, fullscreen
  dialogs or drawers instead of popovers, text truncation, portrait and
  landscape orientation, and the position and priority of primary and secondary
  actions.
- Use width as the primary responsive signal, but verify short-height phone
  landscape separately. A compact portrait mobile UI must not silently switch
  to tablet or desktop controls only because the device is rotated.

### Required UI change review

For every UI component or style change, check:

1. Which views and breakpoints use the changed component or style?
2. Is the task intended for desktop, mobile, or both?
3. Does behavior on unaffected breakpoints remain unchanged?
4. Are there existing intentional desktop/mobile variants?
5. Do action buttons, menus, and title areas still work at narrow widths?
6. Are there overlaps, clipped text, hidden controls, or displaced actions?
7. Does the view work in mobile portrait and landscape orientation?
8. Are hover-based interactions excluded from mobile or replaced appropriately?
9. Were relevant automated tests, visual checks, or screenshots added or run
   where the project workflow calls for them?

Decision rule:
- If the task asks only for a desktop change, treat mobile as regression
  protection and keep it as unchanged as possible.
- If a mobile change is not clearly required, do not redesign mobile silently.
  Keep the existing mobile version, or explicitly call out the uncertainty in
  the final summary.
- Redesign mobile only when it is explicitly requested or functionally
  necessary.

Final summaries for UI changes must briefly state which breakpoints were
checked, whether mobile stayed unchanged or was intentionally changed, how
responsive regressions were avoided for shared components, and which relevant
tests, screenshots, or manual checks were performed.
