# QA Coverage — 2026-12-03

Full browser-rendered UX sweep (#1232) of main
`000dcf777c3ec1272e52f3e09a4796832c1a4c2d` (v1.321.0). Findings and
reproductions: [QA report](qa-archive/qa-report-2026-12-03.md). The previous
full sweep at `bae8f26c5` and the targeted Graphic follow-ups of 1 and
2 December are in [the archived coverage](qa-archive/qa-coverage-2026-11-26.md);
their Graphic, history and restore evidence still applies where this sweep
did not repeat it.

## Targeted follow-up on 2026-12-04 — What's New release metadata (#2138)

The sweep checked What's New at 1440 and 375 in German only. For #2138 (based
on main `39004d8f1`), the production bundle was captured in Chromium in these
states:

- the overview with one publication and with highlights from two
  publications;
- the history with an unchanged-version hotfix on the same day as its
  release, an unavailable entry and an earlier version, scrolled to its end.

Viewports and locales: 1440×900 (de, fr, en), 375×800 with touch (de, fr,
nl, pt) and 800×375 phone landscape with touch (de, fr). Results:

- Title, metadata line, per-release headings and actions stay readable,
  inside the dialog and free of horizontal overflow.
- In landscape the content scrolls between the visible title and the
  actions.
- "Mehr lesen" holds the initial focus and Escape closes both dialogs.

Screenshots and the throwaway capture script stayed local.

## Baseline for the next sweep

Start the next pass with:

```bash
git log 000dcf777c3ec1272e52f3e09a4796832c1a4c2d..HEAD --stat
```

This sweep took in the work merged since the last full sweep, including the
crop workbooks and localized exports (#2085, #2092, #2098), the What's New
release history (#2096), localized decimals (#2093), the seed-demand table
and phone cards (#2084), the Graphic sidebar (#2082), growing-area removal
with history (#2059, #1997), compact calendar filters (#2064) and touch image
cropping (#2037).

## Scope and environment

- Isolated worktree and production bundle (`vite preview`), daphne, fresh
  disposable SQLite and compiled gettext catalogs. Synthetic E2E fixtures
  only. The database and servers were removed after the run.
- Headless Chromium at device scale factor 1. Phone viewports used touch.
- Screenshots and throwaway scripts stayed local and were not committed.

## Confirmed coverage

| Area | Viewports | Locales | Result |
| --- | --- | --- | --- |
| Route crawl of 16 app routes: page errors, failed API calls, horizontal overflow, raw i18n keys, screenshots inspected | 375×800, 800×375, 768×900, 1024×900, 1440×900 | de | Pass, except mobile inset [#2105](https://github.com/OpenFarmPlanner/planner/issues/2105) and tablet topbar overlap [#930](https://github.com/OpenFarmPlanner/planner/issues/930) |
| Same crawl | 375, 1440 | en | Pass |
| Long-label crawl of 11 routes | 375, 800×375, 1024 | fr, es, it, pt, nl | Pass (only scrollable tabs truncate) |
| Planting-plan details shell (title, sidebar, tab title) | 1440, 375 | de | **Fail** [#2106](https://github.com/OpenFarmPlanner/planner/issues/2106) |
| Table export dialogs (Planting plans, Harvests, Seed demand, Young-plant demand, Dashboard tasks), focus return | 1440, 375 | de | Pass; focus return now asserted in E2E |
| Crop export (ODS/XLSX/CSV zip/JSON), crop workbook round-trip import preview and result | 1440, 375 | de | Preview heading **fails** [#2109](https://github.com/OpenFarmPlanner/planner/issues/2109); result truthful |
| Project export from project settings | 1440, 375 | de | Pass |
| Crop library: publish wizard with consent, library list and detail, moderation queues, import into a second project | 1440, 375 | de | Pass; phone back path **fails** [#2107](https://github.com/OpenFarmPlanner/planner/issues/2107), terminology [#2110](https://github.com/OpenFarmPlanner/planner/issues/2110) |
| Notes and photos on a planting plan (gallery upload, crop dialog, save, render) | 375 | de | Pass |
| What's New overview and history, menu badge | 1440, 375 | de | Pass |
| Account settings sections, wrong current password, delete-account dialog (cancelled), live language switch to French | 1440, 375 | de, fr | Pass; formal address on sign-in [#2111](https://github.com/OpenFarmPlanner/planner/issues/2111) |
| Seed demand: supplier link, context menu (right-click, long-press) | 1440, 375 | de | Pass |
| Young-plant demand: reserve recalculation, phone cards | 1440, 375 | de | Pass |
| Task board drag and drop between columns (mouse) | 1440 | de | Pass |
| Growing-area removal confirmation | 1440 | de | **Fail** [#2108](https://github.com/OpenFarmPlanner/planner/issues/2108) |
| Graphic after the sidebar change, calendar compact filters | 375, 800×375, 1440 | de, fr | Location selector **fails** [#2112](https://github.com/OpenFarmPlanner/planner/issues/2112) |
| Keyboard Tab order in the shell | 1440, 375 | de | Region trap by design (F6), see report; replaced by natural Tab order in #2155 |

## Not covered in this sweep

- Version restore and import partial-result restores (covered on
  2026-12-02 for Graphic and project history; not repeated).
- Crop library sync of a linked crop after an upstream edit, translation
  dialogs, moderation decisions on a pending contribution (fixture users
  publish directly), and pest and disease catalog editing.
- Touch drag on the task board, Gantt bar drags and Graphic moves (Graphic
  covered on 1 and 2 December).
- Growing-area location, parcel and bed create/edit/delete end to end,
  planting-plan grid inline editing, season copy, crop rotation and companion
  conflicts.
- API token creation, email change confirmation, completed account deletion,
  registration submit and activation emails.
- Browser zoom (only narrow CSS viewports were used), empty and error states
  outside the dialogs listed above, and spreadsheet files from third parties.
- PostgreSQL-specific behavior, Firefox and WebKit.

## Known patterns that look like bugs but are by design

- Switching or creating the active season reloads the whole app.
- The command palette lists commands for the current page, not page navigation.
- Bed labels in the graphical view appear only when the bed is drawn tall
  enough (0.75 m beds stay unlabelled at default zoom).
- Tapping a location/bed in the mobile list opens its edit sheet; other
  actions sit in the sheet's ⋮ menu.
- Tab and Shift+Tab follow the page order across sidebar, topbar and main
  content (since #2155); F6 and Shift+F6 still jump between regions
  ([keyboard architecture](keyboard-architecture.md)).
- Visually hidden screen-reader navigation links precede the topbar; they are
  out of the Tab order (since #2155) but still show up as off-screen links in
  naive DOM scans.
- The `<main>` element has no horizontal padding at the `xs` breakpoint;
  pages provide their own phone inset.
