# Protected automatic releases

`.github/workflows/release.yml` releases through a checked version PR. It never
pushes version commits directly to `main`. Conventional Commits and the existing
python-semantic-release 10.5.3 configuration in `pyproject.toml` still calculate
the next version; `release:*` labels remain the existing classification hints.
No deployment to staging or production is part of this workflow. Deploys run
from Ops, on a laptop or unattended with its GitHub Actions **Deploy** workflow
(Ops `docs/github-actions-deploy.md`).

## Version and PR classification

The application version is declared in `backend/config/version.py`. The
protected release workflow also updates the package version in
`backend/pyproject.toml` when it prepares a version PR.

For a local version bump, `make bump-version TYPE=fix` uses
`scripts/bump_version.py`. `feat` increments the minor version and resets the
patch to zero, `fix` increments the patch, and `breaking` increments the major
version and resets minor and patch to zero. The script validates the semantic
version and its single `VERSION` definition before replacing the version file
atomically. Do not edit version files by hand when the script applies. The
merge-based release flow below handles repository releases.

The [automatic label workflow](../.github/workflows/auto-release-label.yml)
runs when a PR is opened, edited, or updated with commits. It leaves existing
`release:*` labels in place. Otherwise it ensures the labels exist and assigns
one using the PR title and body, in this order.

1. `release:major` for `breaking` or `BREAKING CHANGE`.
2. `release:minor` for `add`, `feature`, `implement`, or `new`.
3. `release:patch` for `fix`, `bug`, `refactor`, `docs`, `localize`,
   `translation`, or `ui`. `release:patch` is also the fallback.

The squash commit's Conventional Commit type controls whether semantic release
creates a version. A `docs:` commit can carry a label and leave the version
unchanged. [Commit conventions](../CONTRIBUTING.md#conventional-commits)

## User-facing release notes

`CHANGELOG.md` and the GitHub release notes stay technical. What growers read
comes from per-change fragments in `release-notes/`, which every
release-triggering PR adds (or explicitly declines) and CI validates, plus an
optional per-release summary in `release-summaries/` for the update overview. Neither
this workflow nor the version PR touches them: `make release-notes
REVISION=<tag>` assembles the manifest of an exact release or hotfix tag as a
packaging step, and activation after a verified deploy belongs to Ops
(`manage.py activate_release_notes`). See
[user-release-notes.md](user-release-notes.md).

## Flow and credentials

Each push to main, or manual dispatch on main, serializes through one workflow
concurrency group. Jobs check out trusted main, never execute a PR head, and do
not persist checkout credentials.

1. **Verify:** discover the latest merged `automation/release` PR, including
   after a missed/cancelled push event. Verify the authorized owner/last editor,
   generated plan, single-parent squash merge, exact main base and file hashes.
   Read live strict/app-bound required-check policy with `RELEASE_PAT`, which
   this job uses only for reads. Already-published matching tags/releases are
   no-ops; conflicting tags are errors and are never moved.
2. **Publish:** receive the candidate and policy snapshot as outputs from that
   trusted verification job, and check out its exact trusted main revision.
   Recheck candidate identity, file hashes and the latest check results. Only
   this job creates the tag at the exact release merge SHA and posts release
   notes. It has `contents: write`, `pull-requests: read` and `checks: read` on
   the short-lived `GITHUB_TOKEN`; it receives no PAT or admin permission.
3. **Prepare:** after successful publication (or no pending publication), run
   semantic release with `--no-commit --no-tag --no-push --no-vcs-release
   --skip-build`. Only the backend version declarations and, if generated,
   `CHANGELOG.md` are allowed to change. Commit to `automation/release`, push
   that reserved branch with an explicit lease, open/update one
   `chore(release): vX.Y.Z` PR. Only a manual run with `merge=true` also
   enables squash auto-merge with the expected head (see "Releasing on
   demand"). This step uses the owner's `RELEASE_PAT` so the PR starts normal CI
   without a manual workflow-approval prompt. It never uses `--admin`.

The version PR goes through the existing required CI and review policy. A
small metadata-only change may receive the normal deterministic review
exemption; there is no release-specific exemption or weakened verifier.
Its heavy test jobs (`backend-tests`, `backend-postgres-tests`, …) are skipped
because the PR is metadata-only (see `docs/testing-and-ci.md`); the always-running
`postgres-migration-tests` gate reports `success` for it. Branch protection
counts a skipped required check as passed, and so does publication: each required
check's latest run must have completed with `success` or `skipped`.
New main changes regenerate the version PR from the latest main, invalidating
its previous head/checks rather than releasing stale metadata. A closed,
unmerged version PR stops new preparation until deliberately reopened. Keep
the reserved branch and generated plan under workflow ownership.

## Releasing on demand

Pushes to main keep the one version PR current but leave it open, so several
application merges share one version PR. A version merge moves main like any
other merge: with strict up-to-date checks every open application PR then needs
an update and fresh checks, so merging it after each application PR
doubled that cost (owner decision, 2026-12-09).

Release a batch before a deploy, not after every merge. To release the batch,
for example before a staging deploy, start **Release** on main with
`merge=true`:

```bash
gh workflow run release.yml --repo OpenFarmPlanner/planner --ref main -f merge=true
```

It prepares the version PR from the latest main and enables checked squash
auto-merge for that exact head; after the merge, the push run tags and
publishes as before. If main advances before the version PR merges, the push
run regenerates the PR from the new main. Check that auto-merge is still
enabled on the new head; if it is not, run the dispatch again. An application
merge stays untagged until its batch is released.

### Editorial release-note pass and gate

Before this dispatch, the agent preparing the release runs the editorial
release-note pass (`release-deploy` skill) and merges its PR, which changes only
`release-notes/` and `release-summaries/`: a `docs` PR needs no version of its
own while other releasable changes are pending. With nothing else pending,
open it as `fix(release-notes): ...` so it produces the release itself; a
version that is already tagged keeps its old texts. After the version PR is
prepared and before auto-merge is enabled, `prepare` runs
`python3 scripts/release_notes.py release-gate`: the release fails, naming
the missing step and the uncovered IDs, if more than three user-visible
entries that production does not have lack an unshipped release summary or an
unshipped highlight is not covered by it. The production base is the tag of the
version `https://openfarmplanner.org/api/version/` reports (highest `-hotfix.N`
tag if present); when production cannot be read the run fails with that message
instead of guessing, and a rerun after the outage (or a gate run locally with
`--base <live tag>` to prepare the pass) resolves it. A version PR whose
auto-merge is already enabled is checked again when main advances, and its
auto-merge is disabled if the gate fails. Pushes without `merge=true` and the
protected hotfix workflow are not gated. No secret or permission is added; the
only network access is one unauthenticated GET of the public version
endpoint. See [user-release-notes.md](user-release-notes.md#editorial-pass-and-release-gate).

## Repository protection and rollout

Main requires a PR, strict up-to-date checks and the existing app-bound check
contexts. Enable **Do not allow bypassing the above settings** / classic
`enforce_admins` after the new workflow is installed and has prepared its first
version PR. Keep repository auto-merge enabled (the on-demand release uses it)
and the required contexts unchanged. Check
that no old direct-push release run is still running during the cutover.

The existing PAT can remain the PR-creation credential: enforcing main rules
also applies to its admin identity. This does not remove that credential's
ability to administer repository settings if it is an admin token. A separately
scoped GitHub App or fine-grained non-admin automation credential is a future
credential-hardening step, not a prerequisite for checked automatic merges.

Manual `make bump-version` prepares local version files only; it is not a
publication command and must not be pushed directly to main. Normal releases
use the generated version PR. Do not repair workflow failures by disabling
protection, forcing tags or manually stamping main.

## Verify and recover

Watch the **Release** run, its version PR and the published tag/release. After
the version PR merges, fetch main and tags. `git describe --tags --exact-match
HEAD` should identify the version commit when main has not advanced further;
otherwise check the release PR's exact merge SHA. An application PR merge
remains untagged until its batch is released with `merge=true` (see
"Releasing on demand"); this is expected.

Rerun the Release workflow on main after an API outage or interrupted run.
Tag creation followed by failed notes publication is recoverable: a matching
tag is reused and the missing release notes are published. Different existing
tag targets, stale/tampered plans, unsupported merge shapes or failing checks
stop publication. Never move a published tag as a recovery shortcut.

Tests use temporary Git repositories, the real pinned semantic-release CLI
and mocked GitHub writes; they do not publish real tags or touch main remotely:

```bash
python3 -m pip install python-semantic-release==10.5.3
python3 -m unittest discover -s tests -p test_release_pr.py
```

## Full browser regression evidence

From the planner checkout, run `make release-e2e` to start the full browser
checks for the current tip of main on GitHub. The command looks up main and
its release tags remotely, so your checked-out branch can stay as it is. If
several release tags point to that commit, it uses the highest version.
If main has no exact `vX.Y.Z` tag, it stops before dispatch. Check the **Release**
workflow and its version PR, then retry after publication. The command prints
the selected tag, commit and workflow link. It requires an authenticated
`gh` CLI with workflow dispatch permission.

To select a specific release instead, from a tag containing the workflow, dispatch `release-e2e.yml` at
the tag. Wait for **Full release E2E result** and compare the run's head SHA
with the local tag's peeled commit before using it as production evidence.
Production preflight checks the newest manual dispatch for the exact local
commit, its current attempt and all required job steps. The staging marker and
health checks still apply. See the [ops runbook](https://github.com/OpenFarmPlanner/ops/blob/main/docs/release-tests.md).

```bash
tag=$(git describe --tags --exact-match HEAD)
git rev-parse "$tag^{commit}"
gh workflow run release-e2e.yml --repo OpenFarmPlanner/planner --ref "$tag"
gh run list --repo OpenFarmPlanner/planner --workflow release-e2e.yml \
  --event workflow_dispatch --commit "$(git rev-parse HEAD)" \
  --json databaseId,headSha,status,conclusion,url
```

For a failure, inspect the failing job and download its release-results artifact,
then dispatch a fresh full run for the candidate. Verify all five Chromium jobs
and the aggregate's five checkout receipts from the same run, attempt and SHA.
Production evidence stays single-attempt (owner decision 2026-12-23, #2984):
re-running only the failed jobs of a release run leaves its **Full release E2E
result** red, because that job accepts receipts from its own attempt only. The
cross-attempt check for a re-run shard (`scripts/ci/release_e2e_receipts.py`)
applies to [risky-PR merges](testing-and-ci.md#re-running-a-failed-shard-of-a-risky-pr-run)
only and is never release or protected-hotfix evidence.
For an older tag with a reviewed three- or four-shard workflow, the Ops preflight
requires the original jobs of that workflow and its aggregate. Nightly runs diagnose
regressions on main. Production evidence requires a successful manual dispatch on
the release SHA.

### Backend matrix and migration tests on PostgreSQL

Python 3.14, PostgreSQL 16 and the PostgreSQL migration tests no longer
run on every PR (see [testing and CI](testing-and-ci.md#backend-checks-that-run-only-when-relevant-2768)).
They run nightly on `main` and for the exact release commit in
`.github/workflows/backend-matrix.yml` ("Full backend matrix"), a workflow of its own
so that a dispatch of `release-e2e.yml` starts only the browser suite. Before a
production deploy, dispatch it at the release tag next to the browser run and wait
for **Full backend matrix result**:

```bash
gh workflow run backend-matrix.yml --repo OpenFarmPlanner/planner --ref "$tag"
gh run list --repo OpenFarmPlanner/planner --workflow backend-matrix.yml \
  --event workflow_dispatch --commit "$(git rev-parse HEAD)" \
  --json databaseId,headSha,status,conclusion,url
```

The Ops preflight requires that run, like the browser run, to be a successful
manual dispatch for the exact release commit (`deploy/lib/release_tests_contract.json`;
the contract revision for this workflow must be on ops `main` before the next
production deploy of a planner release that contains `backend-matrix.yml`).
A scheduled run is a diagnosis only. A failed nightly run on `main` blocks new
merges and releases like a failed scheduled E2E run.

The full suite is no longer a condition for every merge: it runs on `main` on
a schedule (skipped for a commit that already passed) and before the merge of
the risky PRs in [testing and CI](testing-and-ci.md#risky-prs-that-still-need-a-full-release-e2e-before-merge).
A failed scheduled run on `main` blocks new merges until fixed or reverted, and no
release or tag is made from that state. Scheduled runs and their green results
are never production evidence; only the manual dispatch on the exact release
commit counts, and it starts the browser suite only. The gate job added to the
workflow is part of the reviewed contract in ops: merge the matching
`deploy/lib/release_tests_contract.json` revision on ops `main` before the next
production deploy of a release that contains the changed workflow.

## Backports from a deployed release

Use this path when a fix has already merged to main and production must stay
on an older release. Branch from the stable release identified by the production
deploy marker. Cherry-pick the approved fix commits with their regression
coverage. Record the exact paths when carrying part of a source commit. For a
second hotfix before the next stable release, extend the currently deployed
hotfix commit and keep all the backports listed in the plan.
Open a review PR against a branch pointing at that stable release, and leave the PR
open. A PR whose base branch is `hotfix/*` runs every backend job (Python 3.14,
PostgreSQL 15 and 16, the PostgreSQL migration tests): the publisher requires
`backend-compatibility-tests (3.14)`, `backend-postgres-tests (15)`, `(16)` and,
when the hotfix's `ci.yml` defines it, `postgres-migration-tests` with both
`backend-postgres-migration-tests` jobs to have **succeeded**; a skipped check is
not evidence. Run CI, CodeQL, independent code and security review and the full
release E2E workflow for its exact head (always, whatever the risky-PR list says). A
base whose `release-e2e.yml` is older than the one on main (for example one with
four shards) must also carry the current `release-e2e.yml` and
`scripts/ci/release_e2e_gate.py` as reviewed patch paths, because the publisher
requires the workflow to equal the one on main. The workflow also runs
`tests/test_e2e_sharding.cjs`, so carry that test and the files it reads: for
v1.366.0 that is `scripts/ci/refresh_e2e_timings.cjs`, for older bases it can be
more. Before opening the PR, `node --test tests/test_e2e_sharding.cjs
tests/test_playwright_timings.cjs` must pass on the hotfix branch. Release E2E and
the configured live staging check remain production gates.

For code-review evidence, use a completed Claude code-review job for the exact
backport PR, base and head with the bot's unedited `Claude code review found
no issues.` summary posted during the review. Add `claude-review` if triage
would otherwise skip the job. Address findings before requesting a fresh
review. An independent repository owner's GitHub approval on the exact head
also qualifies. Security-review completion remains a separate check.

A separately reviewed PR to main adds `scripts/ci/hotfix_release_plan.json`
for the specific release. Record the `tag`, the `base` and `head` commit SHAs,
the `review_pr` number, and the ordered `patches` from main. Each patch has a
`commit` SHA and may specify the approved `paths`. The reviewed plan is the
release authorization. Dispatch **Publish protected hotfix** on main as the
release owner. When the plan file is absent, the workflow skips publication.
The workflow compares the Git tree with a three-way application
of each exact source patch or its approved paths, checks the immutable production
base and PR identity, and requires the live strict, app-bound checks for main
plus hotfix-specific checks. Those include the Python compatibility matrix
and, when dependency files change, dependency review and the applicable audit.
For older deployments, backport the reviewed CI workflows if the base lacks
the applicable checks. The three main-only Chromium smoke contexts are covered
as a set by all five full Chromium jobs and the aggregate on the exact backport.
The publisher
requires a reviewed mapping if the normal smoke workflow changes. A separate
verification job reads live branch protection using the existing release PAT.
The publication job uses the normal GitHub Actions token and revalidates the
reviewed plan and exact-head checks against that policy snapshot. It rereads
branch protection immediately before creating a tag or release. The release
PAT is used for that GET request. The GitHub Actions token performs publication.
The workflow reads candidate Git objects and publishes the planned prerelease.
The reviewed plan can authorize a final CI-only pin commit matching the protected
release E2E workflow exactly. This commit may change only the action references.
A published matching tag can be retried if release notes fail.

The tag is `v<stable version>-hotfix.<sequence>`. The application version remains
the stable version, because the hotfix contains the exact reviewed backport.
The deploy marker identifies the actual commit and hotfix tag. The workflow keeps
the GitHub latest stable release and existing main release automation separate.
Choose a fresh sequence for a new plan. Check out the published tag in a clean
planner checkout next to the approved Ops checkout and run
`./deploy/stage_hotfix.sh deploy` from Ops. This backs up the regular public
staging deployment and rolls out the hotfix on the same host with its own
PostgreSQL database. Test the fix on public staging in a fresh Playwright
session and leave the hotfix live for promotion.

When the release includes migrations, rehearse the upgrade in an isolated
database at the migration state recorded in production. Seed representative
synthetic records there before applying the candidate migrations and check
the resulting data. This also applies to the next regular release when its
staging database already contains those migrations.

After the live Playwright test, the agent preparing the hotfix runs
`./deploy/deploy_all.sh --env production --dry-run` from Ops with the exact
published tag checked out in Planner. Inspect the output for warnings that
a gate would abort the real deploy. Resolve any such blocker and repeat the
dry-run before reporting the tag, commit, test result and readiness to the
release owner. The owner runs `./deploy/deploy_all.sh --env production`, or
dispatches the Ops **Deploy** workflow for the tag (Ops
`docs/github-actions-deploy.md`), which applies the same gates.
Protected hotfixes use zero deployment overrides.
After production verification, run `./deploy/stage_hotfix.sh restore` to bring
back and verify regular staging. The Ops hotfix runbook covers rollback and
interrupted deploys. After the release and staging restoration, remove the
completed plan through a PR to main and close the backport review PR.
