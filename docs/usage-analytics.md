# Usage analytics

The superuser-only Django admin includes a **Nutzungsübersicht** (engagement
dashboard) for internal product-development decisions. For superusers, `/admin/`
and default post-login redirects open directly on this overview (with its
normal 7-day default), while the original model index remains accessible via
**Verwaltungsübersicht** (`/admin/overview/`) and the sidebar. Non-superuser
staff retain their normal permitted admin index and cannot access the
dashboard. It derives a project's **Zuletzt aktiv**
timestamp exclusively from reliable human changes:

- `EntityRevision` entries with either an `actor_account` or a legacy non-empty
  `user_name`, excluding restore checkpoints (`project_state_v1`), internal
  bookkeeping snapshots (`_project_version_internal`), and revisions written
  during demo seeding (`created_at <= demo_seeded_at`).
- `Feedback` entries linked to the project with a non-null `user`.
- `NoteAttachment` uploads with a non-null `created_by`.

Automatic writes, migrations (including `updated_at` bumps), and system
revisions without a human actor never count as activity. `cleanup_history`
retains the latest pre-cutoff human `EntityRevision` per project alongside its
entity and checkpoint anchors so retention never erases the last known human
activity timestamp. When no reliable timestamp survives for a project that holds
user-created data beyond initial setup (anything beyond the single default
location, excluding seeded demo content), **Zuletzt aktiv** displays
**unbekannt** and the status is **Inaktiv**. Untouched projects with only
automatic setup records display **noch nie** and **Nur angelegt** (replacing
*Nur registriert*).

All active-project figures on the page (the header-selected KPI card, the
status filter counts, and the **Plattformaktivität** trend summary for the
selected period) share this one human-activity definition. **Gesamtübersicht**
no longer repeats the separate 7- and 30-day active-project rows.

The page follows this order:

1. **Header:** the hidden-project notice with **Alle anzeigen** / **Filter
   wieder aktivieren** and a single period selector (**7 Tage**, **30 Tage**,
   **90 Tage**, default **7 Tage**) controlling both the key figures and the
   activity trend, followed by jump links to **Kennzahlen**, **Projekte**,
   **Aktivierung**, and **Weitere Bereiche**.
2. **Kennzahlen:** **Aktive Projekte**, **Aktive Nutzer**, **Nutzeraktionen**,
   **Neue Registrierungen**, and **Neue Projekte**. Each card shows the
   absolute value of the preceding period as **Vorperiode: N** without
   percentages. When the preceding period is not completely covered by
   collected data or falls outside the 90-day activity-row retention window
   (always true for activity figures at 90 days), the card shows **Vorperiode
   nicht erfasst**. **Aktive Projekte** also shows **Vorperiode nicht erfasst**
   while it uses the human-activity override so it never compares different
   definitions. Registration and new-project totals read permanent timestamps
   and remain covered at 90 days.
3. **Projekte** (`#projects`): search (`?q=`, case-insensitive substring match
   on project name), status filter buttons with colored dots and counts
   matching the current search and visibility scope
   (`?status=active|quiet|inactive|created_only` — **Alle**, **Aktiv**,
   **Ruhig**, **Inaktiv**, **Nur angelegt**; legacy `?activity=7` and
   `?activity=30` links continue to work when no `status` is set), and column
   sorting (`?o=`) across **Projektname**, **Angelegt**, **Parzellenfläche**,
   **Mitglieder**, **Anbaupläne**, **Zuletzt aktiv**, and **Status**. Numeric
   columns are right-aligned. Text columns (**Projektname**, **Status**) sort
   ascending on first click; numeric and date columns start descending.
   **Status** shows a small colored dot beside the text (never color alone) and
   sorts semantically (*Aktiv*, *Ruhig*, *Inaktiv*, *Nur angelegt*) with ties
   broken by planting plans descending (and project name ascending for
   determinism) in both directions. Missing values sort last in both
   directions. **Zuletzt aktiv** renders relatively (**heute**, **gestern**,
   **vor N Tagen**) with the exact date and time in the `<time>` tooltip, or
   **unbekannt** / **noch nie** when missing. Total parcel area adds each
   parcel’s stored `Field.area_sqm` once; it displays a partial sum when only
   some parcels have recorded areas, and an unknown value when none do. A
   recorded zero displays as zero. On narrow phone viewports (≤ 640 px, tested
   at 375 px), the table switches to a compact two-line list with a sort
   dropdown so the page never scrolls sideways.
4. **Aktivierung** (`#activation`): a five-step funnel with bars and counts
   (**Projekt angelegt**, **Parzelle angelegt**, **Kultur hinzugefügt**,
   **Erster Anbauplan**, **Davon in den letzten 30 Tagen aktiv**), followed by
   the monthly table (**Monat**, **Neue Projekte**, **Aktiviert** as *X von Y*,
   and **Median Tage bis zum ersten Anbauplan**).
5. **Weitere Bereiche** (`#more-sections`): collapsed `<details>` sections,
   each with a one-line summary: **Gesamtübersicht**, **Sprachen**,
   **Aktivitätsverlauf und Arbeitsbereiche**, **Demo-Nutzung**,
   **Feature-Nutzung**, **Saisonen, Layouts und Kulturen**,
   **Kulturen-Bibliothek**, and **Speicher und Datenmengen**. Changing a
   control inside an open section keeps it open, and jump links automatically
   open their target section.

The **Gesamtübersicht** section (`#section-overview`) shows, directly below
**Registrierte Nutzer**, how many of those users have at least one linked
external login identity (**Nutzer mit SSO-Verknüpfung**, with its share), one
indented distinct-user count per provider (Google and Microsoft are listed even
at zero; any other provider found in the records follows under its stored id),
and **Nutzer ohne SSO-Verknüpfung** (which says nothing about whether a
password is set). The figures come from the existing allauth `SocialAccount`
records over `usage_users(include_hidden=...)`: a user counts once overall and
once per linked provider, so provider counts can overlap. They are current
linked methods, not sign-in events, have no period filter, and only aggregated
counts are queried (a fixed number of queries, no new tracking).

The **Sprachen** section (`#section-languages`) reports how many accounts use
each supported interface language from `backend/config/languages.py` (showing
language names in the admin page language, including zero-count languages,
sorted by user count descending and then by name). Its collapsed summary lists
the top three languages with users and the automatic count, omitting zero-count
languages. **Nutzer** and **Anteil** use `usage_users(include_hidden=...)` and
match **Registrierte Nutzer** (excluding temporary guest demo accounts in both
views). **Automatisch (Browsersprache)** combines `ui_language = 'auto'` and
accounts without a `UserProjectSettings` row; the server does not know or guess
the browser language. **Aktive Nutzer ({{days}} Tage)** shares the exact
`ProjectActiveUserDay` window, project filter, and coverage state as the
**Aktive Nutzer** key figure (a user active in multiple projects counts once,
and missing collection data renders **Keine Daten** instead of `0`). Only
aggregated counts are queried and displayed — no names, emails, or account
links, no new tracking, and a fixed number of queries independent of the user
count.

External static assets (`farm/admin/engagement_dashboard.css` and deferred
`farm/admin/engagement_dashboard.js`) keep the page CSP-safe with no inline
scripts, styles, or event handlers. The script preserves scroll position,
keyboard focus, and open sections across sorting, search, status, period,
series, mobile sort, and visibility controls; without JavaScript, project-table
controls jump to `#projects`. The stylesheet follows both light and dark Django
admin themes.

The project table and aggregate project metrics use the same population.
By default, this excludes temporary guest workspaces, demo/template projects,
and projects whose memberships are all superusers. Demo/template projects
are identified by the seeding timestamp or a known template description.
**Alle anzeigen** (`?show_all=1`) includes those projects and preserves the
table’s sort, search, status filter, period, and series. Registration and login
totals exclude temporary guest accounts in both views and include staff and
superusers in the expanded view. The template-origin figure and **Demo-Nutzung**
have their own populations.

The **Demo-Nutzung** section (inside **Weitere Bereiche**) reports how often
the demo is used and whether it leads to real usage, for the last 7 days, the
last 30 days, and all-time. It separates the two ways into the demo:

- **Gast-Demo gestartet (öffentlicher Link):** public guest demos started
  from the landing page or `/demo` without an account. Guest sessions are
  deleted together with their temporary user and project after 8 hours, so
  they are counted in `GuestDemoUsageDay`, a per-day counter without any
  reference to a user, project, IP address, or session. Guest demos deleted before
  this counter existed are not recoverable and are missing from the totals.
- **Gast-Demo genutzt:** of those, how many had at least one change by the
  guest. This is booked to the counter of the session's start day when the
  session is deleted; live sessions are read from their project's revisions.
- **Demo-Projekt im eigenen Konto angelegt:** demo projects loaded into a
  regular account (first-project onboarding or the project switcher), created
  in the window. Guest demo projects are not included.
- **Demo-Projekt im eigenen Konto genutzt:** of those, how many have at
  least one `EntityRevision` written after the demo template finished seeding
  (`Project.demo_seeded_at`). Seeding itself records a "created" revision per
  crop through `Crop.save()`, so "has any revision" would count every demo
  project as used.
- **Eigenes Projekt danach angelegt:** how many of the users who loaded a
  demo project into their account in the window later created or joined a
  project of their own (a `ProjectMembership` on a non-demo project, dated
  after the demo project was created), shown as a count and as a percentage
  of that window's distinct demo users. Guest demos cannot be linked to a
  later registration, so they are not part of this metric.

The account demo metrics apply a viewer-specific exclusion. A demo project where the logged-in superuser is the sole member is left out
of the account demo-project rows, and the superuser is never counted as a
demo user for the conversion metric, even when sharing a demo project with
someone else. Like the "Projekte" table and the Gesamtübersicht totals, the
`?show_all=1` toggle lifts this exclusion here too, so it also surfaces the
superuser's own demo activity.

Beyond that activity view it reads the following existing data, always as
per-project counts or aggregates over all projects, never as per-user
behavior:

- **Feature adoption:** the share of projects that have more than one location,
  at least one uploaded planting-plan photo, seed packages, suppliers, tasks, or
  submitted in-app feedback (feedback rows, counted per project; message texts
  are not shown).
- **Growth and activation:** new projects per calendar month derived from the
  project `created_at` timestamp, and how many of them later created their first
  planting plan (the automatically created default location does not count),
  including the median number of days that took.
- **Seasons:** the average number of seasons per project and the share of
  projects with a configured Saison-Muster (`SeasonPattern`).
- **Layouts:** the share of projects with at least one bed layout or field
  layout.
- **Crop diversity:** the average number of distinct crop names per project.
- **Tasks:** created and completed task totals in aggregate.
- **Template origin:** the share of projects created from the demo template,
  identified by the seeding timestamp or template description.
- **Crop library:** published `PublicCrop` entries per contributing project,
  project crops imported from the library (`source_public_crop`) versus
  self-entered ones, crops whose linked library entry has a newer version than
  the imported copy, and the aggregate number of public-library discussion
  comments and revisions.

The crop-library operations table covers the current UTC day and the previous
29. A public-library batch receipt with committed changes counts once, including
a partially successful batch. An older receipt retained in project history can
contribute to this total. Multi-item selections without a batch receipt and
actual pulls of library values into linked crops increment daily project
counters. An undo counts from its own committed receipt, even when the original
import falls outside the window. Coverage for these additional outcomes starts
with the crop-library usage migration. The existing history cleanup command
expires daily counters outside the 30-day window.

The activity trends use the latest 7, 30 or 90 UTC calendar days, including
today. The chart groups those days into days, Monday-based weeks or calendar
months, respectively. A user or project counts at most once per bucket and
once for the period summary. A session-authenticated write contributes when
it commits a recorded creation, edit, deletion or restore in a listed
workflow. Direct deletions also count dependent rows that Django removes in
the same operation. Failed, unchanged or replayed writes and automated, staff, guest
and external-token actions contribute no platform activity. The project
population filter also applies to these trends. Registrations and project
creations come from the existing `date_joined` and `created_at` fields.

Platform activity collection starts with migration
`0165_platform_usage_activity`. Earlier activity is unknown. On the first
day of collection, activity totals cover the portion after rollout. The
dashboard stores only daily project/category totals and one account/project
key per active UTC day for distinct-user counts. Daily records expire through
`cleanup_history` after the 90-day window. Final account deletion
removes its active-day keys. There are no page visit, click, navigation or
record-content analytics. The activity charts show aggregate totals. The
superuser project table shows the project-level details described above.

## Rows per project

Below the history storage figures, **Projekte mit den meisten Datensätzen**
lists the ten projects with the most rows (#2379): every record a project
holds outside its version history, summed over all project-scoped farm
tables with one grouped count per table, so the page does not slow down as
projects grow. Each row shows the project ID, its rows, its active crops
(next to the crop ceiling named in the note) and its history entries and
stored history size (PostgreSQL only). Like the history overview it shows
project IDs and counts, never names or content. The ceilings and the daily
growth check are described in
[data-growth guard rails](./account-trust-levels.md#data-growth-guard-rails).

See also the [public privacy policy](https://openfarmplanner.org/en/privacy).
