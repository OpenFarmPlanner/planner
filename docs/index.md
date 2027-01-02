# OpenFarmPlanner Technical Documentation

This is the technical documentation for OpenFarmPlanner, aimed at
developers and AI coding agents working in this repository. For setup
instructions and quick start, see the root [`README.md`](../README.md).
For contribution/commit conventions, see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
For the logo's licensing and trademark terms, see [`TRADEMARKS.md`](../TRADEMARKS.md).
For rules AI agents must follow when changing code, see [`CLAUDE.md`](../CLAUDE.md);
for step-by-step procedures of recurring tasks, see the skills in
[`.claude/skills/`](../.claude/skills/).

## Start here

- **[Architecture Overview](./architecture-overview.md)** — tech stack,
  backend/frontend structure, the project/user/permission model, and the
  main architecture/UX decisions worth knowing before changing things.
- **[Data Model](./data-model.md)** — the core domain objects and how they
  relate, with Mermaid diagrams. Not a full field reference.
- **[Backend guide](../backend/README.md)** and **[frontend guide](../frontend/README.md)**
  cover local development, authentication and API details, and deployment checks.

- **[Application incident email](./application-incidents.md)** — operator triage for unresolved validation, runtime recovery and transactional email, with privacy, rate limits and captured-mail verification.

## Complex features

- **[Tasks](./tasks.md)** — task ownership, REST filters, date overrides, stable
  occurrence identity, dashboard, generation, synchronization, templates and recurrence.
- **[Task workflow verification](./task-test-coverage.md)** — integration coverage
  and edge-case policies for tasks, templates and supplier editing.

- **[DataGrid Architecture](./datagrid-architecture.md)** — the custom
  layer OpenFarmPlanner built on top of MUI X DataGrid: inline editing,
  autosave-on-blur (`useAutosaveDraft`, `useNavigationBlocker`), row
  actions, notes/markdown cells, copy/paste, column visibility.
- **[Demo Project Template](./demo-project.md)** — the reusable realistic
  demo dataset used by first-project onboarding and local demo seeding.
- **[SEO & Search-Engine Indexing](./seo-and-indexing.md)** — the bilingual
  public page registry (German at the root, English under `/en`), slashless
  canonical and hreflang rules, the build-time SEO guard, robots.txt/sitemap
  generation, build-time prerendering of the public pages, the `www`/
  trailing-slash serving rules, and what keeps the landing page's hero image
  fast (LCP). It opens with the binding checklist for adding or changing a
  public page.
- **[Hint Test Project](./hint-test-project.md)** — reproducible developer
  fixture for hints, warnings, empty states, incomplete calculations, and
  related manual QA paths.
- **[User Manual](./user-manual.md)** — the public, searchable manual in all
  seven languages: Markdown chapters, the four help levels, the generated
  shortcut reference, release-aware publication and the rule that keeps it
  current with every user-visible change.
- **[Search and Filter Rules](./search.md)** — the binding normalization,
  AND/OR, searched-field, synonym and filter rules of the planting-plan page
  search, which a later app-wide (backend) search must follow too, and why
  page search stays out of the topbar.
- **[Keyboard Navigation Architecture](./keyboard-architecture.md)** — the
  focus-region model and the shortcut/command system.
- **[Design System](./design-system.md)** — where a style belongs (theme vs.
  `sx` vs. shared style module), the spacing/colour/breakpoint conventions,
  the two remaining stylesheets, the RTL rules, and the responsive/mobile
  regression rules with the required UI change review.
- **[Product UX Principles](./ux-principles.md)** — product-level defaults,
  avoiding redundant decisions, progressive disclosure, consistent interactions,
  and a lightweight backlog issue-review procedure.
- **[Form Layout](./form-layout.md)** — responsive field-width roles and the
  exceptions for grid editors, narrow popovers, and search controls.
- **[Growing-area site conditions](./growing-area-site-conditions.md)** —
  inherited light/soil moisture/irrigation/soil type of locations, fields and
  beds, the Growing Areas Search/Filter/Columns toolbar, and the location,
  field and bed detail pages.
- **[Season-effective growing-area geometry](./growing-area-geometry-history.md)** —
  dated geometry versions of locations, parcels and beds, the resolver,
  preview/confirm corrections, physical changes and retirement, the enabled
  operations and the remaining blockers.
- **[Occupancy Tree / Gantt Hierarchy](./occupancy-tree-hierarchy.md)** —
  the Standort → Parzelle → Beet tree in the bed-occupancy calendar, plus
  the Gantt calendar's context menu, drag-and-drop, and row-height model.
- **[Social Login](./social-login.md)** — Google/Microsoft sign-in via
  django-allauth: the OAuth flow, the account-linking rules, and the
  Google/Microsoft setup steps.
- **[API Guide](./api.md)** — the public API contract for external token
  users: authentication, context headers, error codes, pagination, library
  write rules, rate limits and versioning. Rendered on top of the generated
  reference at `/api/docs/`; the published schema is filtered to the API-token
  allowlist (`farm/agent_api/schema.py`).
- **[External Tool API Tokens](./agent-api.md)** — project-bound API tokens for
  external tools, scripts, and coding agents: the security model, the available
  permissions, the crop validation and plausibility rules, and the two-step
  preview/apply import flow.
- **[Remote MCP Server Integration](./mcp.md)** — Streamable HTTP remote Model
  Context Protocol server (`/api/mcp`), OAuth 2.1 + PKCE S256 consent and token
  rotation, API-token compatibility, versioned API-to-MCP parity with CI drift
  detection, security model, external data transfer, and revocation.
- **[Crop Library API Tokens](./crop-library-api-tokens.md)** — the separate,
  platform-scoped bearer token that lets a platform admin's own moderator
  account propose and edit official crop species, synonyms, and regional
  names without a browser session. Not project-bound, and not the same
  credential as the one above.
- **[Account Deletion](./account-deletion.md)** — the 14-day recovery window,
  permanent deletion of the account afterwards, what stays without the
  account's identity (shared projects, history, crop library, trust records),
  the one-off cleanup of earlier anonymized accounts, and rollout, rollback
  and backup handling.
- **[Account Trust Levels](./account-trust-levels.md)** — the anti-abuse
  `new`/`established` split: why only an explicit grant establishes an
  account (no automatic promotion since #2413), the narrowed write throttle, which crop-library contributions get queued for moderation
  instead of applying live, the registration hardening layers
  (including the Cloudflare Turnstile bot check), and the operator alerts
  for registration failures that are not the visitor's fault.
- **[Crop Library Architecture](./crop-library-architecture.md)** — the
  project-owned `Crop` vs. shared `PublicCrop` split, and the `crops`
  Django app that prepares (but doesn't yet expose) a public Crop Library.
- **[Plant-health Catalogue](./plant-health-catalogue.md)** — global identities,
  multilingual names, sourced host relationships, moderation and API boundaries.
- **[Vascular Plant Families](./plant-families.md)** — pinned CC0 World Flora
  Online (WFO 2026-06) catalogue of all 496 accepted vascular plant families,
  filtering rules, multilingual fallback, rotation defaults and idempotent sync.
- **[Crop Library Boundary Audit](./crop-library-boundaries.md)** — current
  import/ownership inventory, shared UI facts, deliberate workflow differences
  and small model-free extractions with compatibility and rollback guidance.
- **[Account data export](./account-data-export.md)** — what the self-service JSON download contains, what it deliberately leaves out and how new models are covered.
- **[Tabular exports](./tabular-exports.md)** — project scope, column and sheet order, workbook types and CSV conventions.
- **[Exporting a table](./table-export-actions.md)** — supported pages, filters, columns and how to add another table.
- **[Growing-area import and export](./growing-area-import-export.md)** — unified ODS, XLSX, CSV and JSON interchange schema for locations, parcels and beds, order-independent hierarchy resolution, own vs. inherited site conditions, season-effective atomic import and history undo.
- **[Planting-plan import and export](./planting-plan-import-export.md)** — unified ODS, XLSX, CSV and JSON interchange schema for planting plans across seasons, project-scoped crop/bed matching and ambiguity resolution, explicit multi-season creation, history rows without tasks or demand, actual-only rows established before the first season placed in it, atomic bulk import and single-step history undo.
- **[Crop spreadsheet and JSON import](./crop-spreadsheet-import.md)** — bounded
  preview/apply batches, cross-batch identity and neighbours, source rows,
  truthful partial results after an interrupted import, the multi-table
  supplier-offer format with its merge rules, and the navigable ODS/XLSX
  workbook (links, dropdowns, grouped keys, editing help).
- **[Crop Library State Matrix](./crop-library-state-matrix.md)** — every
  state a private crop and its public library link can be in, what each
  action must do there, and the fixtures/tests that pin it.
- **[Crop Taxonomy Guidelines](./crop-taxonomy-guidelines.md)** — when a name
  is a crop species of its own, an alias, or a variety; how regional AT/DE/CH
  terms are stored; and the audit command that finds gaps in the official
  suggestion list.
- **[RFC: Variety trade names and cross-language recognition](./rfc-variety-trade-names.md)**
  — per-language trade names of public-library varieties (`Gelbe Birne` /
  `Poire jaune`, backend built), and the proposal for recognising a variety
  across languages: trait catalogue and variety list, a similarity-based
  suggestion when publishing or linking, and merging duplicates.
- **[Community Board](./community-board.md)** — the public community board
  backend (bug reports, ideas, questions, replies, votes, moderation
  permission, `COMMUNITY_BOARD_WRITING_ENABLED` feature flag, privacy
  boundaries, notifications, account deletion and data export).
- **[In-App Notifications](./notifications.md)** — the generic
  `Notification` model and topbar bell: why the stored text is English while
  the UI is German, how a new notification kind is added, and the two
  behaviours (no mark-read on open, platform-formatted relative times) that
  are load-bearing.
- **[Real-time Updates](./realtime-updates.md)** — Channels/WebSocket
  invalidations, discussion authorization, resilient frontend connections,
  local configuration, the deploy announcement event, and the infrastructure
  work deferred to Part B.
- **[Units of measurement](./units.md)** — metric and US customary units as a
  project setting: conversion rules, stored precision, what is never converted,
  and the screens still to convert.
- **[Internationalization (i18n)](./i18n.md)** — supported languages (de, en,
  fr, es), how the UI language is resolved and stored, plural forms and
  formatting, the crop-library translation model and its fallback rules,
  cross-language search and duplicate detection, the language of emails to
  users, and the data-migration assumptions.
- **[Translation glossary](./i18n-glossary.md)** — binding DE/EN/FR/ES
  terminology, forms of address and typography for every translation.
- **[International Public Crop Library Data Model](./public-crop-library-data-model.md)** — the
  language-independent species/variety architecture, translation
  strategy, attribute inheritance, and incremental migration plan.
- **[Crop Rotation (Fruchtfolge)](./crop-rotation.md)** — the bed-level
  rotation check: the definition of the break, year occupancy, why the
  stricter break wins, the `conflict`/`accepted`/`hint`/`info`/`ok` statuses,
  accepting a conflict, bed suggestions, and the check when copying a season.
- **[Companion Planting (Mischkultur)](./crop-companions.md)** — good and bad
  neighbours of a Kultur (shared pairs, plant families, free text), the
  same-bed planning warning, the spreadsheet columns and how neighbours go
  through the crop library.
- **[Germination](./germination.md)** — germination temperatures and time ranges,
  seed requirements, inheritance, library/spreadsheet exchange and planning hints.
- **[Crop-specific properties](./crop-specific-properties.md)** — the versioned
  typed registry, species profiles, record-local values, and localized spreadsheet exchange.
- **[Sowing depth](./sowing-depth.md)** — the sowing depth as a range (lower and
  upper bound), the single-depth rule for old clients, form, import and export.
- **[Timing Windows (Saisonale Zeiträume)](./timing-windows.md)** — Anzucht,
  Direktsaat, Pflanzung and Ernte windows of a crop in thirds of a month or
  calendar weeks, plus the calculated harvest lane: their terms versus the
  day-based durations, resolution per year and across New Year, the canonical
  text, inheritance by Sorten, the spreadsheet parser, the sowing-month
  filter, the planting hints, and why they stay out of the crop library.
- **[Growing methods (Anbauverfahren)](./growing-methods.md)** — several named
  methods per crop, each with its own windows, durations and spacing: who
  offers them, the plan > method > Sorte > Kultur value order, the plan's
  cultivation type, history, restore and exports.
- **[Crop Detail](./crop-detail.md)** — the read views of a crop on the
  crops page and in the crop library: section order, which values and sections
  are hidden while empty, and which sections of the edit form start closed.
- **[Crop Tags](./crop-tags.md)** — the user's own tags on
  crops for filtering: normalization, inheritance by Sorten, the spreadsheet
  column, and why they stay out of the crop library.
- **[Bed Occupancy (Beetbelegung)](./bed-occupancy.md)** — the planting-plan
  area check: firm and soft occupancy, when a follow-up crop may take over a
  bed during the previous crop's harvest phase (project setting
  "Anbauplanung"), errors vs. harvest-overlap infos, and where the UI shows
  them.
- **[Supplier Seed Status](./supplier-seed-status.md)** — offer-level seed
  status, manual exemption notes, and how offers travel through import/export.
- **[Seed Demand Calculation](./seed-demand-calculation.md)** — how
  required seed amounts and package suggestions are computed, with worked
  examples.
- **[Bought-in Young Plants](./young-plant-demand.md)** — the plan-only
  cultivation type `purchased_transplant`, its short/long labels, and the
  Jungpflanzenbedarf list (shared plant count, planting-week grouping,
  reserve for losses).
- **[Versioning and History](./versioning-and-history.md)** — the
  `EntityRevision` audit trail and how crop/project restore works.
- **[Large-Dataset Rendering](./large-dataset-rendering.md)** — pagination,
  bulk-read limits, and scroll-driven windowing for large projects.
- **[Progressive Web App](./pwa.md)** — the build tooling (Vite, npm, Node
  22, TypeScript 7 beside the TypeScript 6 API for lint tooling), what the
  service worker caches (build assets only) and what it must never cache
  (API responses, because of the `X-Project-Id`/`X-Season-Id` multi-tenancy
  headers), the manifest and icons, how open tabs move to a new
  version after a deploy, and the topbar connection indicator.
- **[Deploy maintenance mode and write lock](./maintenance-mode.md)** — the
  503 contract during a deploy (Retry-After, no-store, stable codes, admin
  HTML, WebSocket close 4503, exempt health probe), which ingress answers in
  Django maintenance and which does not during a backend restart, the shared
  sentinel-file state, how running writes are drained before the backup, the
  `manage.py maintenance` switch ops calls, the deploy announcement (countdown
  banner before the lock) and how the app keeps a refused save from looking
  saved.
- **[Seasons](./seasons-architecture.md)** — the project-scoped `Season` and
  `SeasonPattern` models, the season switcher and its "copy data" action, the
  first-run setup that migrates a project's pre-existing planting plans,
  plantings established before the first season, and how `PlantingPlan` list
  requests get season-scoped via `X-Season-Id`.

## Geplant / in Arbeit — noch nicht implementiert

The features in this section are **planned**. A linked decision record gives
the approved design for future work. An explicitly labeled prototype only
demonstrates the behavior described in its test evidence.

| Planned feature | Current state in the code |
|---|---|
| **Fruchtfolge at Parzelle (`Field`) level** — rotation planning across a whole Parzelle rather than per bed | Nothing. The implemented rotation check works per bed only — see [crop-rotation.md](./crop-rotation.md). |
| **[Season-effective growing-area geometry](./growing-area-geometry-history.md)** | Dated versions, corrections, physical changes from a season and retirement work in the List. Relocation, split, merge and the Map remain unavailable. |
| **[Growing Areas Map](./growing-area-map-design.md)** | The standalone OpenLayers prototype demonstrates geometry editing on synthetic data. The app view, regional provider adapters and history-aware writes are planned. |

Seasons and the bed-level crop rotation check were in this table until they
were implemented — see [seasons-architecture.md](./seasons-architecture.md)
and [crop-rotation.md](./crop-rotation.md) now instead.

Partially built features live with their own docs instead of here — the public
Crop Library is the main one, and
[crop-library-architecture.md](./crop-library-architecture.md) opens with a
table of what is and isn't implemented.

## Process / QA

- [`releases.md`](./releases.md) — protected version PRs, automatic merge,
  exact-commit tags, release credentials and recovery without bypassing main.
- [`user-release-notes.md`](./user-release-notes.md) — per-change localized
  release-note fragments, the no-note rule, CI validation, exact-revision
  manifest contract for the app and Ops, legal notices for privacy-policy and
  terms changes, reverts and backports, the operator-only activation command
  and the in-app What's New history, overview and account state.
- [`agent-skills.md`](./agent-skills.md) — canonical shared skills, Codex/Claude
  discovery, GitHub CLI setup, execution prerequisites and checkout validation.
- [`usage-analytics.md`](./usage-analytics.md) — admin dashboard populations,
  demo and activity metrics, stored identifiers, and retention windows.
- [`work-execution-queue.md`](./work-execution-queue.md) — agent-independent
  issue/PR ordering, queue labels, native epic links and AI cost controls.
- [`testing-and-ci.md`](./testing-and-ci.md) — how the frontend, backend and
  E2E suites are split across CI jobs, why the frontend is sharded and the
  backend runs under xdist, and where the runtime actually goes, plus the
  Docker-based cross-browser suite (Chromium/Firefox/WebKit, desktop and
  mobile) with deterministic layout assertions and failure artifacts, and how
  to test several open PRs together in a throwaway local integration branch.
- [`test-coverage-audit-2026-11-23.md`](./test-coverage-audit-2026-11-23.md) —
  revision-pinned assertions for critical write workflows, required CI checks
  and confirmed regression-test gaps.
- [`frontend-hotspots.md`](./frontend-hotspots.md) — measured responsibilities
  and coupling of large React components, the pure crop-form draft extraction
  and deliberate state/Compiler boundaries.
- [`security-automation.md`](./security-automation.md) — automated dependency,
  SAST, Django deployment, and GitHub-native security coverage, the shared
  security review protocol, the Claude PR review triggers and fix rules,
  exact-head review completion gates, verified signed local Codex execution, pinned review bundles and
  explicit human contingencies when cloud providers have no allowance.
- [`security-review-log.md`](./security-review-log.md) — frozen history of
  security reviews up to 2026-10-17; no new entries. Reviews are now
  documented in PR comments with the reviewed SHA, open findings as
  `security` issues; see the
  [security review protocol](./security-automation.md#security-review-protocol).
- [`security-review-2026-09-07-codex.md`](./security-review-2026-09-07-codex.md) — latest
  manual security-review baseline, confirmed findings, reviewed surfaces, and
  the areas that still require a future dedicated assessment.
- [`security-review-2026-12-24-write-endpoints.md`](./security-review-2026-12-24-write-endpoints.md) —
  targeted review of all write endpoints against direct API calls (#1252):
  method, matrix summary, fixed and open findings, uncovered scope.
- [`qa-strategy.md`](./qa-strategy.md) — when to do a full vs. targeted
  exploratory QA sweep.
- [`qa-coverage-2026-12-03.md`](./qa-coverage-2026-12-03.md) (or a later
  `qa-coverage-*.md`, if one exists — use the most recent date; older ones are
  in [`qa-archive/`](./qa-archive/)) — what was last tested, at which commit,
  the full-sweep baseline and the areas it did not cover.
- [`qa-excluded-issues.md`](./qa-excluded-issues.md) — known, intentional
  behavior that looks like a bug but isn't; don't re-report these.
- [`keyboard-shortcuts-audit.md`](./keyboard-shortcuts-audit.md) — shortcut
  inventory audit.

## Archives

Nothing in these folders is maintained — they exist so the original reasoning
stays retrievable:

- [`archive/`](./archive/) — completed implementation notes and point-in-time
  reports that were superseded by the docs above.
- [`qa-archive/`](./qa-archive/) — dated QA reports, fix logs, and superseded
  coverage snapshots.

## Conventions used across these docs

- Mermaid diagrams for relationships/flows where they help; plain prose
  otherwise.
- A point marked **"unclear / needs check"** means the author could not
  verify it from the code alone — treat it as a question, not a fact.
- These docs describe *why* things are the way they are, not just *what*
  the code does — the code itself, plus inline comments at the specific
  non-obvious spots, is the source of truth for exact behavior.
