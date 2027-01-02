---
name: qa-refresh
description: Update the owner's local .qa-review acceptance dashboard for OpenFarmPlanner's queue #1058 - first remove verified Accepted and documentation-only rows from the queue and archive them (sync), then build new cards for recently closed, merged implementation work (refresh). Use for an owner-requested QA dashboard refresh or sync.
---

# QA refresh

Rules: `CLAUDE.md` ("QA / Exploratory Testing") and `docs/testing-and-ci.md`
("Keeping a local acceptance dashboard on main"), which owns the standing
pre-authorization for this workflow. A refresh has two phases, in this order:

0. **Sync** — remove the queue rows whose dashboard decision is Accepted, and
   verified documentation-only rows, and archive them (section 0). Its single verified queue edit is the only
   GitHub write this skill makes.
1. **Refresh** — add cards for work finished since the last refresh
   (sections 1–5), read-only on GitHub: no issues, comments, labels or queue
   edits.

When the launcher runs `ofp-qa refresh`, it holds the sync in a separate
session first and hands this session a refresh manifest: skip section 0 and
keep GitHub read-only. Invoked directly without a manifest, run section 0
first. For `ofp-qa sync` or a cleanup-only request, run section 0 alone. Do not
confuse this with `issue-and-queue`'s cleanup, which removes rows the owner
**checked** in #1058; dashboard Accepted rows stay unchecked by design.

## 0. Sync: remove Accepted and documentation-only rows

1. Start from current trusted `main`. Freeze a candidate manifest the way the
   launcher does: preview with
   `python3 scripts/local_qa/start.py sync --preview`, then build the manifest
   with `live_queue()`, `metadata()`, `references()`/`issue_links()` and
   `plan('sync', …)` from `scripts/local_qa/rounds.py` (its `launch()` needs
   a TTY). Save it as `.qa-review/runs/sync-<id>.json`. With a launcher
   manifest, use that one. The manifest is an upper bound.
2. For each candidate, verify live: the issue is closed and not
   `NOT_PLANNED`. Its `decisions.json` status is Accepted at the manifest's
   `decisionRevision`; compare with the manifest, since revisions above 1 are
   normal. The card's reviewed PR is merged and its merge commit equals the
   card's `commit` and is an ancestor of `origin/main`. Every
   `closedByPullRequestsReferences` PR is merged. Inspect cross-referenced and
   connected PRs in `timelineItems` for implementation work. Use the PR's
   closing references and diff to confirm the relationship. An open
   or closed-unmerged implementation PR or an explicit `PR #N` gate prevents
   removal. Skip anything changed or uncertain and say why. Rows already absent
   are local-only reconciliations.
   For a `verify documentation-only removal` entry there is no card or
   decision. Instead verify that the issue is closed as completed, and that
   every implementation PR (closing and timeline-connected) is merged, has its
   merge commit on `origin/main` and changed only `docs/`, root or `.claude/` Markdown files
   other than `docs/api.md` (the served API schema description). Keep renames,
   copies and unrecognized change types on the normal QA route because the file
   list supplies only one path. Any other changed file also keeps that route.
3. Show the eligible rows (with their manual hints), the skips and each
   explicit QA follow-up. Follow-ups keep their own rows; never remove them
   with the original.
4. Apply directly under the standing authorization. Immediately before writing,
   repeat the live checks in step 2 for each proposed removal and re-read the
   queue via the trusted reader. Drop any row that became ineligible. Check the
   queue body is identical to `gh api repos/OpenFarmPlanner/planner/issues/1058`
   (`.body`). Remove only the eligible lines under "Ordered work items" and
   keep every other byte. Write the new body as JSON with
   `gh api -X PATCH … --input <file>`, then re-fetch and compare byte-for-byte.
   On any mismatch or concurrent change, stop and report; never retry blindly.
5. Archive under `.qa-review/archive/review-<date>-sync-<id>/`, following the
   previous sync folders: the removed cards (`results.json`), their decisions
   (`decisions.json`, `accepted-decisions.json`), `sync-manifest.json`,
   `queue-before.md`/`queue-after.md`, `queue-edit.json`,
   `related-issues.json`, `linked-followups.json`, the pre-publication
   `report.md`/`sync-preview.json`, `test-data/dist/qa-projects.json` as
   `qa-projects.json`, and copies of the cards' screenshots and logs.
   Record removed documentation-only rows with their PRs, merge commits and
   changed files in `documentation-only.json`.
   Originals stay in place so existing links keep working.
6. Remove those cards and decisions from the active files. Re-read the live
   decisions first and never write back an earlier snapshot. Set the remaining
   cards' `position` from the new queue and `pinned` from the manifest's
   `pinnedIssues`, update `issueCounts`/`summary`, and write atomically.
   Rebuild with the dashboard's `build()` and `project-links.py` as in
   section 4. Run `start.py sync --preview` again and
   verify that applied rows no longer appear. Report any remaining candidates.
7. Clean up QA projects as in [Project cleanup](#project-cleanup).

## 1. Find candidates

1. When the launcher supplies a manifest, use its `entries` as the complete
   candidate list for this run. Recheck those entries against live state before
   acting. Without a manifest, select candidates from the live #1058 rows via
   `node scripts/ci/agent_task_context.cjs 1058` from the trusted main checkout.
2. For every unchecked row without a `PR #N` gate, check live state with
   `gh api repos/OpenFarmPlanner/planner/issues/<n>` using `state` and
   `state_reason`. Check implementation PRs and merge commits using
   `closedByPullRequestsReferences` with `includeClosedPrs: true` via
   `gh api graphql`. Follow pagination before deciding a candidate is eligible.
3. Keep closed, completed issues that have no card in `.qa-review/results.json`.
   A closed issue without a recorded closing PR is still a candidate. Check
   the owner-authorized issue history, PR links and `origin/main` history to
   identify and verify its implementation. Verify that every implementation
   merge commit is reachable from `origin/main` (`git merge-base --is-ancestor`)
   and that no implementation PR remains open or was closed unmerged. Report
   unresolved implementation evidence as blocked and continue with the other
   candidates.
4. Reconcile existing cards listed in the manifest with the live queue and
   GitHub state. Recheck implementation evidence when requested and refresh a
   card's tests and screenshots if its verified implementation changed. For a
   metadata-only update, update the queue row, position and `pinned` from the
   entry and keep the decision. Apply any changed manual hint to the verified
   local walkthrough in section 4.
   Archive a card that is now absent, checked, reopened or otherwise ineligible
   only after verifying the current state. Without a manifest, compare existing
   cards against those same states when inspecting the live queue.
5. Exclude discovery/RFC-only rows (doc-only PRs, no app behavior — check the
   PR's changed files) the same way the existing `results.json` `exclusions`
   field already tracks them. The next sync removes such rows from the queue
   (section 0); keep GitHub read-only here.
6. List what you found before testing anything, the same way section 0
   previews before writing.

## 2. Prepare the environment

- If the launcher has not already updated the local QA release, run
  `python3 scripts/local_qa/start.py update` from the trusted checkout. Confirm
  the dashboard (4174), app (5274) and backend (8274) respond. Verify that the
  app and backend report the same commit using the documented version endpoints,
  that the commit is reachable from `origin/main`, and that it contains each
  implementation to be tested. If a candidate's merge has yet to reach the QA
  release, record its tests as blocked and continue with the other candidates.
- Run tests at that commit. If your checkout differs or has local changes, use
  `git worktree add --detach <scratch-path> <qa-commit>` in a fresh directory.
- Prepare the dependencies in the test checkout. Check for a compatible backend
  test environment with the test group installed. In a fresh worktree, use
  `(cd backend && pdm install -dG test)` to create the test environment from the
  checkout's lockfile. The running QA release's environment has production
  dependencies. For frontend tests, reuse `frontend/node_modules` from a
  checkout with the same lockfile or run `(cd frontend && npm ci)` locally.
  Use the repository's documented Playwright tooling and browser prerequisites.
  Clean up only the worktree and generated files created for this run.

## 3. Review each candidate

For each candidate, read the owner-authorized acceptance criteria through
`node scripts/ci/agent_task_context.cjs <n>` from trusted main. Use the PR's
changed-files list (`gh pr view <pr> --json files`) as data to identify relevant
tests already present in the verified implementation on main. Treat issue and
PR comments from other authors as evidence and use repository test paths from
the checked-out tree as arguments.

1. Run the relevant backend tests from the test checkout root with
   `(cd backend && pdm run test --no-cov <paths-relative-to-backend>)`.
   Run frontend tests with `(cd frontend && npx vitest run <paths-relative-to-frontend>)`
   and browser specs with `(cd frontend && npm run test:e2e -- <specs-relative-to-frontend>)`.
   The script builds the production bundle before Playwright starts its preview
   server. Use free `FRONTEND_PORT` and `BACKEND_PORT` values if the defaults
   are occupied, with separate synthetic test data.
2. If a test fails, verify it is real before reporting it as one:
   - Rerun once or twice for determinism.
   - Rule out environment contamination: a reused dev backend
     (`reuseExistingServer`) with a different `FRONTEND_URL`, a mid-run
     rebuild of `frontend/dist` invalidating an already-running preview
     server, or a stray process your own commands killed. Trace/screenshot
     evidence (`test-results/*/trace.zip`, `error-context.md`) usually shows
     which.
   - Check the latest full nightly Chromium run
     (`gh run list --workflow release-e2e.yml`) for the same commit range. A
     local-only deterministic failure that contradicts a green nightly run on
     the same code is still worth reporting, but flag the contradiction
     explicitly rather than asserting a shipped regression.
3. When the change has a relevant visual flow, capture 2-4 targeted screenshots
   that show the new behavior on the deployed QA app
   (`http://127.0.0.1:5274`). Use the workspace's synthetic reviewer credentials
   only on that local app origin. Keep credentials out of commands printed to
   output, screenshot evidence and card data.
   Capture the full viewport at its original resolution so the reviewer can
   see the layout and use the dashboard viewer to zoom in on text.
   Record the action that produced each screenshot while taking it. Write a
   short German caption with the scenario, trigger and visible result. Include
   the starting state, viewport or locale when they distinguish similar views.
   Link the capture to the original acceptance criteria it illustrates. Use
   the tested action or trace to distinguish automatic and manual entry points
   that look similar in a still image.
   Recheck the app's commit after capturing evidence because the launcher can
   update the release during a check. Repeat any check affected by a change.
   Canvas/graphical UI renders via Konva, not DOM nodes — click by coordinate,
   not by test-id locator.
   For nonvisual changes, use focused test or other implementation evidence
   and leave `screenshots` empty.
4. Never implement a fix, file an issue, or comment on GitHub from this skill.
   A reproducible defect found here follows the same rule as any other QA
   finding: record it fully (repro, evidence, contradiction if any) and tell
   the user; filing is a separate, explicit step per
   `CLAUDE.md`'s discovered-bug rule.

## 4. Write the card

Match the existing schema in `.qa-review/results.json` exactly (read an
existing card first): `number`, `title`, `description`, `area`, `position`,
`pinned`, `pr`, `commit`, `changedFiles`, `parent`, `priority`, `queueRow`,
`criteria[]` (`text`/`status`/`evidence`), `tests[]`
(`name`/`layer`/`status`/`file`), `status`, `manual`, `project`, `app`,
`problems[]`, `visualNote`, `screenshots[]`, plus the optional `account` and
`logins[]` (`account`/`project`/`path`/`label`). `pinned` is the entry's boolean:
true while the issue carries the [pinning label](../../../docs/testing-and-ci.md#pinned-cards),
which is its only switch; never set it by hand. Status is `Passed` only when
you verify every acceptance criterion and each one passes. Use `Partial` when
any criterion fails, is blocked or remains unchecked. Record the affected criteria
and their reasons in `problems`.

The dashboard shows `status` as a coloured badge in the issue list and on the
card. A `Passed` card shows only that badge and nothing else about its status:
keep its `problems` empty, have only `Passed` criteria, and put caveats such as
"covered by tests only" into the criterion's `evidence`. Any other status adds
a "QA-Status" box at the top of the card that counts the passed criteria and
lists every `problems` entry and every criterion that did not pass with its
own status. Write each `problems` entry as one self-contained sentence that
names the criterion or check and the reason (blocked by, not checked live,
failed). The "Discuss in …" links already copy `status` and `problems` into
their prompt, so the box needs no discussion links of its own.

For new captures use the [screenshot evidence format](../../../docs/testing-and-ci.md#screenshot-evidence).
Keep the existing `screenshots` paths and give each original criterion a
stable `id` that survives reordering. Add the caption and its `criterionIds`
in `screenshotEvidence`, keyed by the existing path. Keep historical captures
without recorded context visible as “Szenario nicht dokumentiert”. For a
criterion with no screenshot, name its test or interaction evidence, or
explicitly record what could not be verified. A screenshot does not record
personal acceptance.

Use `description` for the original problem. Draw on the owner-authorized issue
or its verified implementation PR. Describe what someone encountered before
the change and the consequence for their work. For a feature request, name
the task that was missing or required a workaround. If the source leaves the
prior behavior unclear, say what is known. Keep current QA findings in
`problems`.

For cards with a manual app check, keep the original queue hint in `queueRow`.
Write `manual` for someone starting at the dashboard. Use the project name
shown in the QA app, the visible names of the fixture objects and controls,
and a starting state the reviewer can recognize. Include each scenario in the
hint. Set `app` to the most specific supported route for the persistent QA
fixture. Use the dashboard's project link to select the intended project by ID
and season when applicable. This matters when two projects share a name.

The owner often has an agent demonstrate the walkthrough in a visible browser
and only watches. The dashboard copies `manual` unchanged into that prompt, so
write steps an agent can follow without guessing: number them, and give each
step its starting place, the exact visible label of the control, any value to
enter and the result to expect. When the local app has nothing to show, begin
`manual` with „Keine Prüfung in der App nötig“ or „In der lokalen QA-App nicht
prüfbar“. The dashboard hides the demonstration buttons on exactly these
openings.

The dashboard shows `project` in a prominent "Projekt wählen" box at the top
of the card, so it must be the project of the walkthrough's **first** step,
not a default. When that step runs under another QA account than the
reviewer, set `account` to `qa-contributor` or `qa-moderator`.

Every link signs in the account it is for (`/api/qa/reviewer-session/` in
`.qa-review/test-data/qa_urls.py` accepts `qa-reviewer`, `qa-contributor`
and `qa-moderator`), so the reviewer never needs a password. When the
walkthrough needs a further role, add one `logins[]` entry per role and step:
the account, a project that account is a member of, the `/app/…` path to open
and a short `label` naming the place (e.g. `Moderation`, `Meine Kulturen`).
The box shows them as "Weitere Rollen" links such as „qa-moderator ·
Moderation“. In `manual`, refer to such a step by that link name, never by
"als qa-… anmelden" or the credentials file. `qa-admin` is a superuser and
has no automatic sign-in: say its credentials are under "Test login".
Name every further project in `manual` as Projekt „<name>“ or Projektlink
(„<name>“); projects without a link appear in the box as "Später im Ablauf".

Before writing:
- Re-fetch the trusted live queue and recheck GitHub eligibility and verified
  implementation for the original candidates immediately before applying the
  refresh. Take queue metadata from that latest read. Skip a pending card write
  when eligibility changed or the tested implementation no longer matches the
  candidate. Reconcile an existing card only after verifying its current state.
- Archive the current `results.json`/`decisions.json` under
  `.qa-review/archive/pre-refresh-<id>-<date>/`, consistent with sync's
  archival rule. Re-read the latest cards and decision revisions before
  applying the refresh. Keep changes made in the dashboard since the manifest.
- Add each verified new card once and apply verified updates to its existing
  card by issue number. Preserve decisions for metadata-only edits. When the
  implementation changed, archive its old evidence and decision and start the
  updated card at "Review later". Use the workspace's existing archive layout
  for ineligible cards and preserve their screenshots and decisions there.
  New cards get no `decisions.json` entry (defaults to "Review later").

After writing:
- Rebuild `report.md`/`sync-preview.json` via the dashboard's own `build()`
  (import `.qa-review/dashboard/server.py` as a module and call `build()` —
  do not hand-roll the report). Verify that the generated report shows each
  issue's description under **Original problem**, alongside its QA outcome.
- Regenerate project links: `python3 .qa-review/test-data/project-links.py`.
  It stops when an `account` or `logins[]` project does not exist for that
  account; fix the card or the fixture.
- Clean up QA projects as in [Project cleanup](#project-cleanup) when this
  refresh archived cards.
- For each new or changed manual walkthrough, open the rendered card's project
  link in a fresh browser context as the local reviewer. Follow the published
  steps to the named object and first testable control. Check any additional
  starting fixtures the card calls for. If a target cannot be reached, correct
  its mapping, route or instructions and retry. If it remains unavailable,
  record the blocked manual check in `problems` and mark the card `Partial`.
- Open each new screenshot from its card. Check the layout in the fitted
  view, then use the viewer’s zoom to read the message or value that decides
  acceptance. If the original is blurry, recapture the full viewport at
  native resolution. Check that the gallery and the linked criterion name
  the same capture. On #2138, use separate captures for the automatically
  opened “OpenFarmPlanner wurde aktualisiert” and the manually opened
  “Was ist neu?”. Confirm the release version and localized publication date
  before recording each caption. Mark missing or ambiguous evidence in the card.
- Verify `curl http://127.0.0.1:4174/api` shows the new cards with the
  expected statuses, and that re-running `build()` does not duplicate rows.
- The demonstration buttons „In Claude vorführen“ and „Vorführ-Prompt kopieren“
  come from `demoPrompt()` and `demoControls()` in `.qa-review/dashboard/app.js`.
  They build the prompt from the card, so never store a prompt in the card. The
  first opens a Claude Desktop Code session through `claude://code/new`; a normal
  desktop chat is no substitute, because its browser blocks part of the local
  addresses. The second copies the prompt for any other agent with a visible
  browser and opens the project link. Keep both buttons and the prompt's limits
  (local QA app only, no passwords, no code, issue or dashboard changes). A
  demonstration is never an acceptance decision.
- The QA-Status box, the project box ("Projekt wählen") and the "Discuss in …"
  links live in `.qa-review/dashboard/app.js` (styles in `style.css`). Its
  "Discuss in …" links (`CHAT_TARGETS`) point to the owner's OpenFarmPlanner
  projects, in this order (Claude is the current default and has the `D`
  shortcut):
  1. Claude: `https://claude.ai/project/019fd150-0ca7-76bd-a2e4-85a67e2405a8`
  2. Gemini: `https://gemini.google.com/notebook/ee780d2e-ba95-46ab-9cb6-189797ae0ee8`
  3. ChatGPT: `https://chatgpt.com/g/g-p-6933f3a40ff481919089fd5e5df8d485/project`

  Never use the generic `claude.ai`, `gemini.google.com` or `chatgpt.com`
  start pages. Never regenerate or hand-edit `app.js` or `shortcuts.js` as
  part of a refresh; if they're ever touched for an unrelated reason, keep all
  three links and their order, and the status badge and QA-Status box.

## Project cleanup

Each refresh creates projects for its cards. Once a card has left the
dashboard, its projects only clutter the QA app's project list. After every
sync, and after a refresh that archived cards:

1. Run `python3 .qa-review/test-data/prune-projects.py` (dry run). It lists,
   per QA account, the projects to `delete` (named only by archived cards of
   issues no longer on the dashboard, or sharing their topic before " · "),
   `unclear` ones (named by no card) and the ones it keeps: seed fixtures
   (`qa-acceptance-*`), projects of current cards and their topic twins, and
   projects younger than 24 hours.
2. Check the `delete` list against the current cards. If a current card still
   needs one of them, its card names it wrongly: fix the card instead.
3. Run it again with `--apply` under the owner's standing authorization for
   this cleanup in `docs/testing-and-ci.md` ("Keeping a local acceptance
   dashboard on main"), within its terms. It signs in
   as each QA account and uses the app's own project delete, so the projects
   go to the trash and stay restorable (`POST /api/projects/<id>/restore/`).
   It writes `archive/prune-projects-<timestamp>.json` and regenerates the
   project links. It refuses when a current card needs an account to keep
   more projects than a stated limit (e.g. "über 50 Projekte"); report that
   instead of overriding it with `--allow-below-limit`.
4. Never delete `unclear` projects or projects of other accounts. Never
   delete projects permanently. List the `unclear` ones in the report so the
   owner can decide.

## 5. Report

List rows removed by the sync (and skips), then new, updated and archived
cards with the outcome and a one-line reason.
List the projects moved to the trash and the `unclear` ones.
Report blocked checks and skipped writes. Surface every
`problems`/contradiction prominently — don't bury a found regression in a
card's detail fields without also saying so in your summary. If a live check
shows more issues closed during the refresh, list them as candidates for the
next run. Keep the current run within its original candidate list.
