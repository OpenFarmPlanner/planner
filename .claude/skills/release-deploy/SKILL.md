---
name: release-deploy
description: Release a version of OpenFarmPlanner and deploy it to staging and then production with the ops repo (tag check, bump-version, deploy_all.sh, rollback). Use when the user asks to release, tag, deploy, roll back or check what is deployed.
---

# Release and deploy

Binding rules: `CLAUDE.md` ("Release and Production Deploy Workflow") and
[`docs/releases.md`](../../../docs/releases.md).
Deploy scripts live in the sibling `ops` repo; its `README.md` describes every
step and override. Read it before using an override flag. Skill discovery does
not require ops, but deployment requires that authorized checkout and host
access. These are not automatically supplied in Codex Cloud. Queue authorization
alone does not authorize production deployment.

## 1. Find the release tag

Merges to `main` keep one version PR current through
`.github/workflows/release.yml`. It uses the existing Conventional Commit
calculation and stamps version files on `automation/release`, and the PR stays
open, batching merges. To release before a deploy, first do the editorial release-note pass
(next section), then run
`gh workflow run release.yml --repo OpenFarmPlanner/planner --ref main -f merge=true`;
that checks the release-note gate and enables squash auto-merge behind normal CI/review. After that PR merges,
the workflow tags its exact merge SHA and publishes release notes. Never push version commits directly to main, move a release tag or use
an admin bypass. Read [`docs/releases.md`](../../../docs/releases.md) for the
credential split, protection settings and retry behavior. Use the skill-creator
guidance when changing this procedure.

```bash
cd planner
git fetch --tags origin
git checkout main && git pull --ff-only
git describe --tags --exact-match HEAD    # must print the intended vX.Y.Z
```

- `fatal: no tag exactly matches` after an app merge can mean its version PR
  is still passing CI. Check that PR and the Release workflow, then fetch again.
  If main has advanced beyond the release, check out the actual release tag.
- If a merge should have produced a tag but did not, inspect and fix
  `release.yml` (Actions run log); do not bypass the tag check.
- Manual release preparation only: `make bump-version TYPE={feat|fix|breaking}`.
  Never edit version files by hand.

To deploy an older tag: `git checkout vX.Y.Z` (detached HEAD), then verify
with `git describe` as above.

## Editorial release-note pass (before every regular release)

Every PR writes its fragment without seeing the others, so before the release
tag the preparing agent reads the whole set that production does not have yet and
turns it into a short, correct list plus a release summary. The texts cannot
change after the tag (the manifest is built from the exact tag, production needs
the commit verified on staging), so the pass comes first and runs under the
agent's own subscription: no AI in build, deploy or app, no metered API, no
secret. The owner sees the result on staging; there is no approval of the texts
before. Rules and contract: [`docs/user-release-notes.md`](../../../docs/user-release-notes.md#editorial-pass-and-release-gate).
Protected hotfixes are not gated and need no pass (without a summary the app falls back to
their entries).

1. **Branch and list the unshipped entries.**

   ```bash
   git fetch --tags origin
   git checkout -B claude/editorial-release-note-pass origin/main
   python3 scripts/release_notes.py unshipped           # base: tag of the version https://openfarmplanner.org/api/version/ reports
   python3 scripts/release_notes.py unshipped --json    # the same with every text, link, audience and replaces
   ```

   The base is the production release tag, or its highest `-hotfix.N` tag when
   one exists (a hotfix keeps the app version), never the previous release:
   several releases can lie between two production deploys. If the live version
   cannot be read or its tag is missing, the command stops with a message. Do
   not guess: fetch the tags, or pass the verified live tag with `--base vX.Y.Z`
   (the Ops deploy marker names it). The list is the only thing you may edit;
   everything else already reached production and stays unchanged.
2. **Count.** `unshipped` prints how many entries are visible to everyone
   (entries with `audience = "moderators"`, legal notices and language-specific
   entries with `languages` do not count and need no summary coverage). Up to
   three need no summary: still do steps 3 and 4, skip step 5.
3. **Merge, fold and drop (entries).** Read the German summaries and the
   `details` of every listed entry, and the code or routes when a claim is unclear.
   - Entries that describe one feature or repeat each other: keep one (the one
     that states the final behaviour best, edit its text in all seven languages if
     needed) and list every other ID in its `replaces`. Never delete a fragment
     and never reuse an ID: staging may already have shown the old entry, and only
     `replaces` hides it there. A replaced entry must not itself carry `replaces`
     (chains are rejected): move its IDs to the surviving entry.
   - An entry that only describes an intermediate state users never saw (it
     moves, renames or refines something that is new in this same release) is
     folded into the feature's entry: the feature entry describes the final state
     and lists the intermediate entry in `replaces`.
   - Never put an ID that reached production (not in the list) into `replaces`.
   - **Legal notices** (`legal = true`, `legal_document`): leave them alone.
     The overview announces every one automatically in its own block (also for
     accounts that turned the automatic overview off), so the summary needs no
     privacy or terms area and does not have to cover them, and the gate neither
     counts them nor asks for coverage. Never fold a legal entry into an
     ordinary one, never put one into `replaces` of an ordinary entry (a legal
     entry can only be replaced by another legal entry) and never edit one that
     reached production. A hand-written "Datenschutzerklärung" area from an
     earlier pass can go: keep it only if it says something the entry does not.
4. **Check each remaining entry.** `link` leads to the screen the text
   describes (look up the real route in `frontend/src/App.tsx` and the page, fix
   or remove the link; a Graphic note must not point at the bed list);
   `audience` is `moderators` only for crop-library moderation tools;
   `highlight = true` only when growers will care (the overview shows at most
   three highlights without a summary). Correct wrong wording in all seven
   languages, German first, with the terms of `docs/i18n-glossary.md`; do not
   rewrite correct text.
5. **Write the release summary** (more than three visible entries). **One
   summary per release, covering only the entries of this release**: the overview
   shows the summaries of every deploy an account missed, so never write a
   combined summary across releases that already shipped (no "unseen" text that
   repeats entries of an earlier release, even when that release had no summary),
   and never put an entry that reached production into `covers`.
   `release-summaries/release-<next version with hyphens>.toml`; the next
   version is the title of the open `chore(release): vX.Y.Z` PR (the ID is a
   stable name, it need not change if the version later advances). `covers`
   lists the surviving entries (never a replaced one): every `highlight = true`
   entry except legal notices, and every entry worth naming; small ones may stay
   uncovered. One to five
   `[[areas]]`, ordered by relevance for growers, each with a `label` (at most 40
   characters) and one `text` sentence (at most 160) in de, en, fr, es, it, pt, nl,
   German first. If an unshipped summary exists, write the new one under a new ID
   with `replaces = ["<old id>"]` and delete the old file; never reuse an ID.
6. **Validate** and keep the change to release-note sources:

   ```bash
   python3 scripts/release_notes.py check
   python3 scripts/release_notes.py unshipped          # the surviving list reads short and correct
   python3 scripts/release_notes.py release-gate       # the same gate release.yml applies; must print "passed"
   git diff --stat origin/main                          # only release-notes/*.toml and release-summaries/*.toml
   ```

7. **Open the PR** titled `docs(release-notes): editorial pass for the next
   production release`, with `Release note: none - edits release-note sources only`
   and `Manual: unchanged - release notes only`. List in the description which
   entries were merged, folded and changed and why. It passes the normal checks
   and merges before the version PR. A `docs` PR needs no version bump of its own
   while other releasable changes are pending. If **nothing else is pending**
   (the version PR is already merged and tagged, or no feat/fix/perf has merged
   since), the old tag keeps its old texts: do not deploy it. Open the PR as
   `fix(release-notes): editorial pass for the next production release` instead
   (same `Release note: none` line) so that semantic release creates a new patch
   release carrying the corrected sources, then release as usual.
8. **Release.** After the PR merged and `git fetch origin` shows it on main, run
   `gh workflow run release.yml --repo OpenFarmPlanner/planner --ref main -f merge=true`.
   It fails before enabling auto-merge, naming the missing step and the
   uncovered IDs, when more than three visible entries have no unshipped summary
   or a highlighted entry is not covered. Entries without highlight that merged
   after the pass are only listed as a notice. The check also runs again for a
   regenerated version PR whose auto-merge is already enabled, and disables that
   auto-merge when it fails.

## Hotfixes based on the live production release

Use the [protected backport workflow](../../../docs/releases.md#backports-from-a-deployed-release).
Identify the deployed stable base from the production marker, backport the
approved changes and regression tests, then run CI, CodeQL, independent reviews
and the full release E2E on the exact candidate (always for a hotfix, unlike
ordinary PRs, which need it only when risky). A PR on a `hotfix/*` base runs every
backend job (Python 3.12 and 3.14, PostgreSQL 15 and 16, the PostgreSQL migration
tests), and each must have succeeded: a skipped check is not evidence. Check the merge tree with
current main and rehearse migrations if either environment has a newer schema.
The release owner publishes `vX.Y.Z-hotfix.N` from a reviewed plan on main.

Check out that exact tag in the sibling planner checkout. From Ops, use
`./deploy/stage_hotfix.sh deploy` to back up regular staging and deploy the
hotfix on public staging against an isolated database. Verify the bug fix in
Playwright there. With the same tag still live, run the production dry-run
in section 3. Check its output for gates that would abort, even on exit 0.
Report the tag, SHA, Playwright result and dry-run outcome to the owner, who
runs the production deploy with zero overrides. After production verifies,
run `./deploy/stage_hotfix.sh restore` from Ops and confirm regular staging is
healthy. Restore also aborts a staging hotfix that will not be promoted.

## 2. Deploy to staging

```bash
cd ../ops
./deploy/deploy_all.sh --env staging --dry-run   # preview every gate
./deploy/deploy_all.sh --env staging
```

The same deploy runs unattended in GitHub Actions, without a local planner
checkout: `gh workflow run deploy.yml -R OpenFarmPlanner/ops -f environment=staging -f tag=vX.Y.Z`
(ops `docs/github-actions-deploy.md`).

`deploy_all.sh` runs backup → services → backend → frontend → cron → verify.
The backup is mandatory; a failed backup aborts with the server untouched.
Have the user test the change on `staging.openfarmplanner.org`.

## 3. Deploy to production

Only the same commit that passed staging. Production requires an exact tag, a
clean checkout, a successful staging deploy marker for that commit, and waits
until no app tabs are open (`./deploy/open_tabs.sh --env production`).
It also requires a passing manual dispatch of the full release E2E on that exact
commit (`make release-e2e`; see `docs/releases.md`). The full suite no longer
runs before every merge, so scheduled runs are only a diagnosis: never release
from a `main` whose latest scheduled full run failed, and never count a
scheduled run as production evidence. A release containing a changed
`release-e2e.yml` also needs the matching ops contract revision on ops `main`.
Python 3.12 and 3.14, PostgreSQL 16 and the PostgreSQL migration tests also no
longer run on every PR: dispatch `backend-matrix.yml` at the release tag next to
the E2E run (`gh workflow run backend-matrix.yml --repo OpenFarmPlanner/planner --ref vX.Y.Z`),
wait for **Full backend matrix result**, and never release from a `main` whose
latest nightly run of it failed. The ops gate requires that dispatch once its
contract revision is merged (`docs/releases.md`, "Backend matrix and migration
tests on PostgreSQL").

```bash
./deploy/deploy_all.sh --env production --dry-run
./deploy/deploy_all.sh --env production
```

Production is outward-facing: confirm with the user before running it. Use
`--allow-untagged`, `--skip-staging-check`, `--ignore-open-tabs` or
`--allow-dirty-tree` only when the user explicitly asks; the final summary
then names the exact commit and every override used.

### Unattended production deploy (GitHub Actions)

The ops **Deploy** workflow runs the same `deploy_all.sh` on a GitHub-hosted
runner, so nobody has to keep a machine on. It checks out the exact tag itself,
applies every gate, offers no overrides, waits for open tabs (up to 4 h), and
mails one result to `alerts@openfarmplanner.org`. Production runs only from ops
`main`. Dispatching it for production is a production deploy: only after the
user's explicit go-ahead for that tag.

```bash
gh workflow run deploy.yml -R OpenFarmPlanner/ops -f environment=production -f tag=vX.Y.Z -f dry_run=true   # read-only preview, no mail
gh workflow run deploy.yml -R OpenFarmPlanner/ops -f environment=production -f tag=vX.Y.Z
gh run list -R OpenFarmPlanner/ops --workflow deploy.yml --limit 1   # then: gh run watch <id> -R OpenFarmPlanner/ops
```

Every deploy, rollback and staged hotfix holds a lock on the target host, so a
laptop run and a workflow run of the same environment cannot overlap; the
second one stops and names the holder (`./deploy/deploy_lock.sh --env <env> status`).

## 4. When it fails

- The maintenance window stays open after an abort:
  `./deploy/maintenance.sh --env <env> off`.
- If migrations had already started, restore the step-1 dump with the
  command the deploy prints:
  `./deploy/rollback.sh <tag> --env <env> --restore-db <dump>`.
- A workflow run reports its stage, maintenance and verify state in the result
  mail and on the run page. A failed step can usually be repeated with
  **Re-run all jobs** (the deploy is idempotent). Its pre-deploy backup is
  archived on the target host (and, for production, encrypted on staging):
  restore it as in ops README "Restore a pre-deploy backup".
- Report what ran, what failed (with the output) and the current state of the
  environment; never claim a deploy succeeded without `verify.sh` passing.
