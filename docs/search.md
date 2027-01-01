# Search and Filter Rules

This page is the **binding specification** for how OpenFarmPlanner searches
and filters records. It is implemented today by the page search on
**Anbaupläne** (planting plans), with variants for the [crop library](#crop-library),
[Growing Areas](#growing-areas) and [Seed demand](#seed-demand). Any later search — in particular an
**app-wide search served by the backend** — must implement exactly these
rules, so that the same query finds the same records wherever it is typed.
Change this page first, then every implementation, in the same change.

The [user manual](user-manual.md) search follows the normalization and AND
rules below; its searched fields are the chapter title, section heading and
section text, and it has no filters or synonyms.

The **global search** (`Ctrl`/`Alt` + `K`, the topbar magnifier) follows the
same normalization and AND rules on actions, pages, settings and manual
sections; its searched fields are a result's label, subtitle and aliases.
It finds no farm records. See
[keyboard-architecture.md](keyboard-architecture.md#global-search-2369).

## Where the code lives

| Piece | File |
| --- | --- |
| Normalization, tokenizing, hit ranges | `frontend/src/search/searchText.ts` |
| Planting-plan match, filters, sort, filter options | `frontend/src/pages/plantingPlanSearch.ts` |
| The one state hook both views use | `frontend/src/pages/usePlantingPlanSearch.ts` |
| Highlighting (`<mark>`) | `frontend/src/search/SearchHighlightedText.tsx` |
| Search field (clear button, Esc, `/` hint) | `frontend/src/search/PageSearchField.tsx` |
| Toolbar, filter popover/sheet, chips, empty state | `frontend/src/components/planting-plans/search/` |
| Crop synonyms for search | `crop_species_search_names` on `GET /api/crops/` |
| Backend crop search (`q` on `GET /api/crops/`, MCP `list_crops`) | `backend/farm/services/crop_search.py` |
| Crop library match (import dialog and library page) | `frontend/src/crops/publicCropSearchMatch.ts` |
| Backend crop library search (`q` on `GET /api/public-crops/`, MCP `list_public_crops`) | `backend/farm/services/public_crop_search.py`, `backend/crops/services.py` |
| Tests | `frontend/src/__tests__/searchText.test.ts`, `plantingPlanSearch.test.ts`, `PlantingPlans.search.test.tsx`, `frontend/e2e/planting-plans-search.spec.ts` |

## Normalization

Query and record text are compared in a normalized form:

1. Lower case.
2. `ß` (and `ẞ`) becomes `ss`: "Straße" matches "strasse".
3. Unicode NFD decomposition, then every combining mark is removed, so
   diacritics do not matter: "rube" finds "Rübe", "creme" finds "Crème".
   Umlauts fold to their base letter (`ü` → `u`).
4. A record text with `ä`, `ö` or `ü` (composed or decomposed) is searched in a
   second form too, with each spelled out as `ae`, `oe`, `ue`: "Moehre",
   "Möhre" and "mohre" all find "Möhre". Only record texts are spelled out,
   never the query, and only real umlauts: "coeur" does not find "cour", "neue"
   does not find "neu", and "Citroën" is not "Citroeen". All umlauts of a text
   are spelled out together, so one term cannot mix "ue" for one umlaut with a
   bare "u" for another of the same text.
5. The ligatures `œ` and `æ`, which NFD leaves intact, become `oe` and `ae`:
   "coeur de boeuf" finds "Cœur de bœuf".

Searches use `buildSearchText` (`farm.utils.build_search_text`) on record texts;
both sides run the examples of `tests/fixtures/search_text.json`. Identity and
duplicate comparisons use `normalizeSearchText` / `normalize_search_text`, which
covers rules 1–3 and 5 only; the crop library's variety trade names are stored
in that form ([RFC](./rfc-variety-trade-names.md)).

Community topics and the plant-health catalogue store only the normalized text,
which has no umlauts left. For a term that could hit a spelled-out umlaut, the
backend narrows by the stored text and checks the candidates' original text;
nothing stored is rewritten.

## Terms and AND

The query is split on whitespace into terms (empty and duplicate terms are
dropped). **Every term must occur somewhere in the record** (AND). A term may
occur anywhere inside a word ("rott" finds "Karotte"). A single term never
spans two fields.

## Searched fields

For a planting plan, the searched texts are:

- Kultur and Sorte (the visible crop label "Kultur (Sorte)")
- Anbauart (the localized long and short label, e.g. "Pflanzung mit
  gekauften Pflanzen" and "Pfl. Zukauf"; the filter options use the long
  label)
- Standort, Parzelle, Beet (names)
- Notizen (markdown stripped to plain text)
- Pflanztermin, Aussaattermin, Erntebeginn and Ernteende, each as the table
  and the date editor show it in the UI language ([notation](./i18n.md#formatting):
  "18/02/2026" in English, "18-2-2026" in Dutch), and in every language also as
  `d.M.yyyy` ("18.2.2026"), zero-padded `dd.MM.yyyy` ("18.02.2026") and ISO
  `yyyy-MM-dd` ("2026-02-18"). Any part matches like any other text, so
  "18.2.", "18.02." and "2026-02" all find 18 February 2026, and "2026" finds
  every dated plan of that year. Aussaattermin is
  derived (Pflanztermin minus the crop's propagation duration), so it isn't
  searched for a plan where it isn't computable (direct sowing re-uses
  Pflanztermin itself; see [DataGrid Architecture](./datagrid-architecture.md#coupled-field-pairs)).

**Not searched:** other numbers (area, plant count), including the area shown
in the Beet label.

## Synonyms

A crop is also found under every name of its linked **crop species** in the
crop library: the canonical and scientific name, the common names in all
languages, the structured `synonyms`, and the regional names
(`CropSpecies.search_names()`). "Paradeiser" (the Austrian regional name)
finds Tomate. The frontend receives these names as
`crop_species_search_names` with the crop list it already loads — there is no
request per row.

The backend search of the crop list (`q`, #2747) applies the same rules: the
normalization above, every term in the crop's "Kultur (Sorte)" label or in
one of its species names (AND), and no plural or alias expansion. It matches in
Python on the project's crops rather than in SQL, because the stored
`name_normalized` columns only casefold and would not fold diacritics. Notes are
not searched.

A term that matches no visible text and no note, but a synonym, still counts
as a hit; the record then reports the synonym that matched. A name equal to
the visible crop name is not reported as a synonym hit.

## Filters

- Filters: **Standort, Parzelle, Anbauart, Kultur, Fruchtfolge, Belegung,
  Zeiträume** (each
  multi-select) and **Pflanzzeitraum, Erntebeginn, Ernteende** (each month
  from / month to).
- Values selected **within** one filter combine with **OR**; different
  filters combine with **AND**; search and filters combine with **AND**.
  These are the planting-plan filters. The crop list's own-tag filter uses
  **AND within its tag selection**, as specified in [crop-tags.md](./crop-tags.md).
- The **Kultur** filter groups by the Kultur name, so it covers every Sorte
  of that Kultur.
- **Pflanzzeitraum, Erntebeginn, Ernteende** match the month of the planting
  date, harvest start and harvest end respectively. Only "from" means that
  month or later, only "to" means that month or earlier; a range whose "from"
  is after its "to" wraps across the year end (Nov–Feb). A plan without that
  date (e.g. no harvest start because the crop has no growth duration) never
  matches an active range on it. The three ranges combine with AND like all
  filters.
- **Zeiträume** has one option, "Außerhalb der Zeiträume": plans with a date
  outside the crop's timing windows (see
  [timing-windows.md](./timing-windows.md#planning-hints)). Like Fruchtfolge
  and Belegung it stays in memory only and is never handed over on a season
  switch.
- **Fruchtfolge** matches the plan's crop rotation status: "Konflikt",
  "Akzeptiert" (accepted conflicts, which the table shows no icon for) and
  "Nicht prüfbar" (missing culture data). Its three options are fixed, not
  derived, and drafts without a status never match an active selection.
  Unlike the other filters it is never handed over on a season switch: it
  stays in memory only. See [crop-rotation.md](./crop-rotation.md#ui).
- **Pflanzmuster** matches the plan's planting pattern: "Flächenanbau",
  "Rechteck", "Reihen" or "Einzelpflanzen". Its options are fixed, plans
  without a pattern never match an active selection, and like Fruchtfolge it
  stays in memory only and is never handed over on a season switch.
- Other options are **derived from the records being searched** (the plans of the
  active season), so a filter never offers a value that matches nothing.
- **Parzelle depends on Standort:** with Standorte selected, only their
  Parzellen are offered, and deselecting a Standort drops its Parzellen from
  the selection. With no Standort selected, every Parzelle is offered; names
  that repeat across Standorte get the Standort in brackets.

## Scope and state

- Search and filters apply **within the active season** — the rows they run
  over are the season-scoped planting-plan list.
- The state is session UI state only: no `localStorage`, no URL parameters.
  A project switch resets it. A season switch keeps it; because switching
  seasons reloads the app, the state is handed over through a one-shot
  `sessionStorage` entry keyed by project (`seasons/seasonSwitchState.ts`) that
  is written only by the season switch and removed as soon as the page reads
  it — a manual reload or returning to the page later starts empty.
- There is exactly **one** filter state. On the planting-plan grid, MUI's
  built-in filter model is not used (and a stored one is ignored); the column
  menu's "Filter" entry opens the page's filter panel
  (`EditableDataGrid`'s `externalFilter`, see
  [datagrid-architecture.md](./datagrid-architecture.md#page-owned-filtering-externalfilter)).
- The desktop grid and the mobile card list read the same hook, so the same
  input yields the same hits. Sorting differs by design: the grid sorts by
  column header (default planting date ascending), the card list by the sort
  option in the filter sheet (same default).

## Presentation rules

- Live filtering while typing, debounced by about 150 ms; clearing is instant.
- Hits are marked in the visible texts with a yellow `<mark>`
  (`palette.searchHighlight`), also mid-word. Screen readers get the text in
  one piece from a visually hidden copy.
- A synonym hit underlines the crop name with a dotted yellow line and shows a
  small "Synonym: …" chip. The planting plans and the crop library do this; the
  library's rows use `search/SynonymHintedName.tsx`.
- A notes hit gives the desktop notes icon a yellow background (the hover
  preview shows the note); on mobile, the card shows a line with the notes
  icon and the marked note excerpt.
- The hit count sits in an `aria-live="polite"` region.
- On mobile the search row sticks under the app bar. The app bar only sticks
  because the page sets the `sticky-app-bar` body class (see
  [design-system.md](./design-system.md#5-the-two-remaining-stylesheets)); by
  default the app-wide `overflow-x` clamp disables `position: sticky`.

## Crop library

The import dialog and the crop library page load the published entries and match
them in the browser with the same code, so a search text gives the same hits in
both places:

- Searched texts of an entry: its name, the variety name, every name of its crop
  species (see [Synonyms](#synonyms)), the plant family (botanical and in the UI
  language) and the EPPO code.
- A hit shows the whole crop with all its varieties.
- Hits in the visible names are marked in the list; accents do not matter.
- A crop row says which species name matched ([Synonyms](#synonyms), as in the
  planting plans) when a term occurs neither in the crop name nor in one of its
  variety names: "Möhre" shows "Synonym: Möhre" at Karotte, "Spinat" shows
  nothing at Spinat. Family and EPPO hits get no hint. The hint is part of the
  row's accessible name, and in a narrow row it wraps below the crop name.
- **Kulturbibliothek öffnen** in the dialog hands the search text to the page
  (`?q=`), where it replaces the remembered search. Without a search text the
  page opens with its remembered state.

The server search (`q`) serves API and MCP clients and the name suggestions of
the publishing flow. It returns the matching entries only, not their whole crop,
and matches the union of:

- the rules above over name, variety, trade names (all languages), species
  names, plant family (all languages) and EPPO code, folded in Python because no
  stored column and no database function folds accents on both PostgreSQL and
  SQLite;
- the older column lookup (`build_public_crop_search_query`), which also matches
  any single word of an EPPO code and a few plural and regional forms, so nothing
  a client found before is lost.

## Growing areas

The Growing Areas list (`frontend/src/components/hierarchy/utils/growingAreaSearch.ts`,
state in `hooks/useGrowingAreaSearch.ts`, tests in `growingAreaSearch.test.ts`)
follows the same normalization, AND/OR rules, debounce and toolbar
(`components/data-grid/DataGridSearchToolbar.tsx`). Differences:

- Searched texts of a row: its own name, the names of its parent field and
  location, and its notes (plain text). A term in a location name therefore
  finds the whole location.
- Each assigned planting plan contributes one row under its growing area.
  The crop and variety are searchable, and the row shares the search texts
  and site conditions of its parent. The optional **Pflanzen** column sums
  the selected season, including successive plans. Collapsing and filtering
  rows leave those totals intact. Estimates carry `≈`; incomplete totals
  identify the known subtotal when available.
- Filters: **Standort, Parzelle, Licht, Feuchtigkeit, Bewässerung verfügbar**
  (multi-select). Parzelle depends on Standort as above. The condition filters
  match the **effective (inherited) value**, also while the columns are hidden,
  and offer **"Nicht angegeben"**, which is distinct from "Nicht verfügbar".
  Their options are the fixed choices, not derived from the records.
- A match keeps its parent rows visible (the tree needs them for context);
  unsaved draft rows are never hidden. The count is the number of matching
  rows of all levels.
- The state is kept in `sessionStorage` per project (`growingAreaSearch.<id>`)
  for the tab's session, so returning from a location/field/bed detail page
  restores it. It is never put into the URL or `localStorage`, and it never
  filters the graphical view.

## Seed demand

The Seed demand table and its phone cards (#3134; rules in
`frontend/src/pages/seedDemandSearch.ts`, state in `useSeedDemandSearch.ts`,
UI in `SeedDemandSearchControls.tsx`, tests in `seedDemandSearch.test.ts` and
`SeedDemand.test.tsx`) follow the same normalization, AND/OR rules, debounce,
highlighting, synonym hint, toolbar, chips and state scope. Differences:

- Searched texts of a row: the visible crop label "Kultur (Sorte)", and as
  [synonyms](#synonyms) the crop's own name and its species names
  (`search/synonymMatch.ts`).
- The table keeps the width of the full list while search or filters hide rows,
  so the search field does not move while typing (`useHeldTableWidth.ts`).
- Filters: **Lieferant** (multi-select) and **Nur unvollständige**. The
  supplier filter offers the effective suppliers of the shown season (the
  selected supplier, or the only one a crop has) and **Ohne Lieferant**: crops
  without supplier data, and crops with several suppliers but no selection.
  **Nur unvollständige** keeps rows whose demand cannot be calculated, that
  have no effective supplier, or that have no package suggestion.
- Sorting by crop (default, ascending) or supplier, in the active locale. Rows
  without an effective supplier come last in both directions; ties go by crop
  and variety. The table sorts by its column headers, phones in the filter
  sheet. The sort order is handed over on a season switch like the search.
- After an edit (supplier choice or supplier editor) the shown rows stay where
  they are, even if they no longer match, until the search, a filter or the
  sorting changes or the page is loaded again.
- The export scope "Current view" and **Copy table** follow the shown rows;
  "All records" ignores search, filters and sorting.

## Why page search is not in the topbar

The topbar is **reserved for a future app-wide search** across all record
types, which will run on the backend and has to follow the rules above. Page
search therefore lives on the page itself — directly above the grid on
desktop, under the app bar on mobile — so the two never compete for the same
place or get confused with each other.
