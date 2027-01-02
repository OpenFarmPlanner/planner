# Deploy maintenance mode and write lock

A deploy changes the database schema and restarts the backend, sometimes while
people are signed in. This document is the contract between the planner and the
deploy tooling in the separate `ops` repository (OpenFarmPlanner/ops#68): which
layer answers when, the exact switch `ops` has to call, and what the app
guarantees to the user. Issue #584. The warning that precedes the lock (the
[deploy announcement](#deploy-announcement), issue #2653) uses the same state
directory and command.

The planner part is complete and tested. **The switch only exists once this
release is running**: the deploy that first ships it cannot be protected by it.

## Two states

| State | Refused | Passes |
| --- | --- | --- |
| **Write lock** | every write (any method except GET, HEAD, OPTIONS, TRACE), from every client | reads, the health probe |
| **Maintenance** | every request | only the health probe `GET /api/health/` |

Maintenance implies the write lock while it is on. The two are separate
switches so `ops` can lock writes when the countdown ends, back up, and add
maintenance only for the migration (reads may continue until then; refusing
them earlier is also acceptable).

Refused requests get the same answer regardless of who asks: the gate runs
before CSRF, authentication and every view, so it reveals nothing about
sessions, tokens or projects and cannot be used to bypass them.

## Which ingress answers

| Interval | Who answers | Result |
| --- | --- | --- |
| (a) Django is running, maintenance or write lock on | `MaintenanceMiddleware` in Gunicorn (`/api`, `/admin`, `/.well-known`) and `MaintenanceWebsocketGate` in Daphne (`/ws`) | The 503 contract below. **A live gate.** |
| (a) SPA navigation (`/app/...`, landing, assets) | Apache, through the existing `.maintenance` flag of the ops deploy flow | Static 503 page. Not changed here. |
| (b) Gunicorn/Daphne restarting, crashed or not yet listening | The Uberspace web-backend proxy (and Cloudflare in front of it) | **Not covered by the planner.** No contract: the proxy's own 502/503/504 page, a refused or reset connection. Django cannot answer when it is not running. |

The restart interval is short but real, and a planner-only change cannot close
it. Closing it needs a gate that outlives the backend process, i.e. an
ops-side change (for example Apache answering a 503 for `api`, `admin` and `ws`
while the flag is set, which today bypass Apache through
`uberspace web backend set`). That is an ops decision with its own review and
rollback path; what the proxy does during the restart is not verifiable from
this repository and is deliberately not asserted here. Until it exists:

- **Client fallback** (shipped): outside a known update, a safe read
  (`GET`/`HEAD`) that gets the proxy's 502 or 504, or the gate's 503 with the
  `maintenance` code, is retried at most twice with a bounded delay (the
  `Retry-After` header capped to 1-10 s, otherwise 1 s then 3 s). A bare 503
  without that code is not retried: it can be an ordinary failure of one
  endpoint, which keeps its own error message (for example an unavailable
  restore preview). During a known update (`maintenance_locked` or countdown
  elapsed), safe reads failing with 502, 503 or 504 keep retrying every 2-5 s
  (up to 10 minutes, respecting `AbortSignal`) so views load automatically once
  the backend answers; existing on-screen data stays visible and the app shows
  `common:errors.loadingAfterUpdate` instead of an error. A write is **never
  replayed**: after a lost response it may already be stored. A failed write
  shows a localized message that the input is kept and the outcome is unknown
  (`common:errors.unavailableSave`), a failed read outside a known update one
  that says to try again (`unavailableLoad`). Open WebSockets reconnect with
  their existing exponential backoff.
- The proxy's 502/504 are recognised by status alone (no body is trusted).
  A 503 counts as the gate's refusal only with one of the two gate codes; any
  other 503 keeps its own handling (for example `email_send_failed`, or a bare
  503 of one endpoint). Outside a known update, a proxy 503 during the restart
  therefore shows the caller's ordinary error message.

## The 503 contract

For a request the gate refuses:

- HTTP **503**, `Retry-After: <seconds>` (integer, at least 1, at most 300,
  default 60), `Cache-Control: no-store`.
- API paths (and any request that does not ask for HTML): JSON

  ```json
  { "code": "write_locked", "detail": "OpenFarmPlanner is being updated. Saving is possible again shortly.", "retry_after": 60 }
  ```

  `code` is `write_locked` (writes only) or `maintenance` (everything); the
  codes are stable and machine-readable, `detail` is English developer text
  (the app never shows it).
- Admin and browser navigation outside `/api/` that accepts `text/html`: a
  small self-contained HTML page with the same status and headers.
- WebSocket handshakes during **maintenance**: the connection is accepted and
  closed at once with code **4503** (an application code; Daphne can only send 1000 or 3000-4999, so the standard 1013 "Try Again Later" is not available) and reason `maintenance`;
  if the server supports the ASGI denial-response extension a plain 503 is sent
  instead. A browser cannot read the status of a refused handshake, so the
  close code is the readable signal; the client's reconnect backoff does the
  retrying. The write lock leaves WebSockets alone: they only carry read-only
  invalidations and perform no writes.
- Exempt in every state: `GET /api/health/` (the readiness probe; also under a
  configured `URL_PREFIX`). OPTIONS preflights are answered by the CORS
  middleware before the gate, and every refusal carries CORS headers (the gate
  sits directly behind `CorsMiddleware`), so a cross-origin SPA can read it.
- A refusal is logged at INFO on `django.request`, not as an ERROR, so it does
  not e-mail the admins once per request.
- MCP (`POST /api/mcp`) and API tokens are plain POSTs and are refused like any
  write. Read-only MCP calls are POSTs too and are therefore refused during the
  lock as well; that is the conservative choice, because a tool call cannot be
  told from a write without parsing the body.

## State storage

Two sentinel files in a directory, `MAINTENANCE_STATE_DIR`
(default `backend/var/maintenance`, git-ignored; set it in the backend `.env`
to a stable directory outside the checkout so a deploy cannot remove it):

```text
write-lock     {"since": "2026-12-15T10:00:00+00:00", "retry_after": 60}
maintenance    same format
writers.lock   empty; the drain lock described below
```

Why files and not a database row or the cache:

- **Shared by every worker process**, Gunicorn and Daphne alike (they run on
  the same host), with no new service.
- **Survives a restart**: it is the filesystem, so a freshly started process
  honors it from its first request. A deploy can restart the backend with the
  lock still on and release it only after readiness is confirmed.
- **Needs no database**: the gate must keep working while a migration holds
  locks or the schema is half applied; a database row would fail exactly then.
- **Cheap**: two `stat` calls per request, no file read, no query.
- **Releasable by hand**: after an aborted deploy `rm` of the two files (or the
  command below) clears it without Django. The cache (local memory or Redis)
  would not be shared, persistent or readable by `ops` without Django.

A missing or unreadable state directory means "no maintenance" (fail open): an
unrelated filesystem problem must not take the app down. The `maintenance`
command fails loudly in that case, because it has to create the files.

## Writes already in progress

A write that was accepted before the lock must either be in the backup or be
refused; it must never be confirmed to the user and missing from the backup.

Every write request holds a **shared `flock`** on `writers.lock` from before it
reads the state until its response is complete, i.e. until the request
transaction (`ATOMIC_REQUESTS`) has committed or rolled back. Enabling the lock
**first** creates the sentinel and **then** takes the exclusive lock (polling
without blocking, up to the timeout), which it gets only when no earlier write
is still running. A write that checks the state after the sentinel exists is
refused and leaves immediately; a write that checked before it holds the shared
lock, so the enable command waits for it. A request that cannot get its shared
lock within two seconds is refused.

Consequence for `ops`: when `lock-writes` exits 0, every write that was
confirmed to a user is committed and a backup taken now contains it. When it
exits 2 the lock is on (new writes are refused) but an earlier write is still
running: **do not back up yet**, run it again or release.

Limits, stated plainly:

- The lock is host-local (`flock`). It assumes Gunicorn, Daphne and the
  `maintenance` command run on the same host and filesystem, which is the
  Uberspace setup. A second web host would need a database-level lock instead.
- It covers HTTP writes. Writes that do not come through a web request (cron
  management commands such as cleanup jobs, and the daemon thread of the
  registration alert, which only sends e-mail) are not drained; `ops` has to
  keep scheduled jobs from writing during the backup window. WebSocket
  consumers write nothing.
- Bookkeeping that happens on reads (session expiry, an API token's
  `last_used_at`) is not user data and may land after the backup.
- A write request that is already past the shared-lock acquisition when the
  process is killed is simply lost with its transaction; nothing was
  confirmed.

## The switch ops calls

```text
python manage.py maintenance status [--json]
python manage.py maintenance lock-writes [--retry-after S] [--wait-timeout S]
python manage.py maintenance unlock-writes
python manage.py maintenance start        [--retry-after S] [--wait-timeout S]
python manage.py maintenance stop
python manage.py maintenance clear
python manage.py maintenance announce (--at ISO8601 | --in-minutes N)
python manage.py maintenance withdraw
```

Run it from `backend/` with the same environment (`.env`) as the web
processes, so it sees the same `MAINTENANCE_STATE_DIR`. It touches no
database. `--retry-after` (default `MAINTENANCE_DEFAULT_RETRY_AFTER`, 60) is
the hint sent to clients; `--wait-timeout` (default 120 s) is how long it
waits for running writes.

Exit codes: **0** done (for `lock-writes` and `start`: the lock is on and no
write is running); **2** the lock is on but writes started earlier are still
running after the timeout (not safe to back up; call again to keep waiting);
**1** error (for example the state directory is not writable); `status` always
exits 0. `status --json` prints `mode` (`none`, `write_lock`, `maintenance`),
`write_lock`, `maintenance`, `since`, `retry_after`. All of these are
idempotent.

Deploy sequence. The ops side is implemented in `ops` since
OpenFarmPlanner/ops#68 (`deploy_all.sh --deploy-mode auto|announce|wait`; ops
README "Deploy modes"); the differences from this list are noted after it.

0. Five minutes ahead: `maintenance announce --in-minutes 5` (see
   [Deploy announcement](#deploy-announcement)). Open tabs show the countdown.
1. Countdown ends: `maintenance lock-writes` (users have saved normally until
   now). Continue only on exit 0.
2. Take the database backup.
3. Optional, before migrating: `maintenance start` (refuses reads too).
4. Migrate, restart Gunicorn and Daphne. The state files are untouched by
   both; the new processes start already locked.
5. Poll `GET /api/health/` (exempt) until ready, and check
   `python manage.py migrate --check` (exit 0 = no pending migration). The
   probe only proves that the database answers, not that the schema matches
   the code; the migration check is what validates that.
6. `maintenance stop`, then `maintenance unlock-writes` (or just
   `maintenance clear`, which also withdraws the announcement). Withdrawing
   the announcement after the update is how it ends; it also expires on its own.
7. **Aborted or failed deploy**: `maintenance clear` (or remove
   `write-lock`, `maintenance` and `deploy-announcement` in the state
   directory) releases everything and removes the banner; it works with
   Django down. Rolling back the code does not remove the files,
   so release is always explicit.

Whether to keep the lock on after a failed readiness check, and the Apache
`.maintenance` flag coordination, are ops decisions; the planner offers only
the primitives above. What `ops` does:

- It announces only in the `auto` (after up to 30 minutes of open tabs) and
  `announce` modes, after every gate that can refuse the deploy; without an
  announcement it neither locks nor clears. A live release whose
  `status --json` lacks the announcement fields makes it wait for zero tabs
  instead.
- It skips step 3 (the Apache `.maintenance` flag covers SPA navigation) and
  step 5's checks: readiness is `verify.sh` after the window closes.
- At the end of the window it runs `unlock-writes` and `withdraw`. A run that
  stops before the server changed, or is rolled back, runs `clear`; with the
  window left open the lock stays until the operator recovers.

## Deploy announcement

An announcement warns every open app tab that a deploy is coming, so people
save before the write lock starts. It changes nothing about the lock: `ops`
still calls `lock-writes` when the countdown ends. Issues #2653 and #3155.

```text
python manage.py maintenance announce --in-minutes 5
python manage.py maintenance announce --at 2026-12-15T10:00:00Z
python manage.py maintenance withdraw
```

- **State**: a third sentinel in `MAINTENANCE_STATE_DIR`, `deploy-announcement`
  (`deploy_at`, `announced_at`, `expires_at`, UTC). It has the same properties
  as the lock files: shared by Gunicorn and Daphne, survives their restart,
  needs no database, and `rm` removes it by hand. A second `announce` replaces
  the first. The time must lie in the future and within 24 hours.
- **Self-expiring**: it expires `DEPLOY_ANNOUNCEMENT_GRACE_SECONDS` (default
  600, i.e. 10 minutes) after `deploy_at`, so a deploy runner that vanished
  cannot leave a banner behind. The web processes only read; an expired file
  is ignored, never rewritten.
- **Expected duration**: `DEPLOY_EXPECTED_DURATION_SECONDS` (default 240, i.e.
  4 minutes) tells open tabs how long the update lock is expected to take. The
  server computes `update_remaining_seconds` from the earliest active sentinel's
  `since` timestamp (`write-lock` or `maintenance`), so adding `maintenance`
  after `write-lock` never resets the remaining time and device clocks never
  matter.
- **Only operators set it.** The command is the only writer. The REST read
  (`GET /api/deploy-announcement/`) and the WebSocket event are read-only and
  carry `announcement`, `version`, `maintenance_locked`,
  `expected_duration_seconds`, and `update_remaining_seconds`. The three lock
  fields are additive: older frontends ignore them, and a missing
  `maintenance_locked` (older backend after rollback) counts as unlocked.
- `status` shows `announced_deploy_at` and `announced_remaining_seconds`;
  `clear` withdraws it too; `unlock-writes` and `stop` leave it alone so the
  banner can still announce the finished update.
- **Delivery**: [realtime-updates.md](./realtime-updates.md#deploy-announcement).
  `announce`, `withdraw`, `lock-writes`, `start`, `unlock-writes`, and `stop`
  also notify the open sockets through the channel layer, best effort: without
  `CHANNEL_REDIS_URL` in the command's environment the sockets pick the change
  up on their own within seconds, and the command still succeeds.

How the tab behaves, including how it notices that the update is finished and
brings itself to the new version: [pwa.md](./pwa.md#new-version-after-a-deploy).

**Rollout.** Tabs that stay open through the deploy that ships this still run
the old frontend and ignore the new lock fields. The new behavior is seen from
the deploy after that.

## What the app shows

The SPA reuses `frontend/src/api/errors.ts` (`classifyUnavailableResponse`,
`unavailableMessage`, `extractApiErrorMessage`) and `httpClient.ts`; there is
no second translator. The texts live in `common:errors.*` in all eight
languages:

| Situation | Key | German reference |
| --- | --- | --- |
| Write refused (either gate code) | `maintenanceSave` | OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern. |
| Refused save after the lock ends | `maintenanceSaveRecovered` | Du kannst jetzt speichern. |
| Read refused (maintenance, no known update) | `maintenanceLoad` | OpenFarmPlanner wird gerade aktualisiert. Versuche es gleich noch einmal. |
| Read failing with 502/503/504 during a known update | `loadingAfterUpdate` | Wird geladen, sobald die Aktualisierung fertig ist. |
| Write, proxy 502/503/504, outcome unknown | `unavailableSave` | OpenFarmPlanner ist gerade nicht erreichbar. Deine Eingaben bleiben erhalten. Prüfe gleich, ob die Änderung gespeichert wurde. |
| Read, proxy 502/503/504 (no known update) | `unavailableLoad` | OpenFarmPlanner ist gerade nicht erreichbar. Versuche es gleich noch einmal. |

Rules every writing screen must keep:

- **Nothing is replayed.** The user saves again after the update.
- **A refused change never looks saved.** Typed input stays visible and the row
  or dialog stays in its unsaved state (the data grid keeps the row in edit
  mode with its error and a Discard action). Optimistic changes return to the
  server state: a refused Graphic drag restores the position, a refused task
  completion in the Graphic leaves the checkbox open, a refused Gantt move
  reloads, a refused notification read mark goes back to unread. Tests:
  `EditableDataGrid.test.tsx` (inline cell), `CompactBedTasks.test.tsx`
  (toggle), `GraphicalFields.test.tsx` (drag), `NotificationBell.test.tsx`,
  and `e2e/maintenance-write-lock.spec.ts` against the real backend.
- A caller that shows its own message must route the failure through
  `extractApiErrorMessage` or `unavailableMessage`, not show a fixed
  "could not save" text for a refusal.
- The PWA keeps `NetworkOnly` for everything under `/api`
  ([pwa.md](./pwa.md)); a refusal is `no-store`, so no cached 503 can be
  served to another project. The auth probe (`/api/auth/me`) already treats
  5xx as "auth unavailable", not as a logged-out user.

## Known gaps

- Interval (b) above: no contract while the backend process is down, until an
  ops-side gate exists.
- The ops deploy scripts (OpenFarmPlanner/ops#68) call `announce`,
  `lock-writes`, `unlock-writes`, `withdraw` and `clear`; they live in the `ops`
  repository, and their first announced production deploy needs the staging
  rehearsal named there.
- Non-HTTP writers are not drained (see Limits).
- Optimistic UI was audited by search for the patterns above; any new
  optimistic update must revert on a refusal as described.
