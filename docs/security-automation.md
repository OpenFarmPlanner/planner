# Automated security checks

OpenFarmPlanner uses several complementary automated checks. They are kept
separate because each check answers a different security question.

| Check | Trigger | Purpose |
|---|---|---|
| `pip-audit` and `npm audit` | Pull requests, pushes to `main`, weekly, manual | Find known vulnerabilities in the complete locked backend and frontend dependency sets. High and critical npm findings fail the workflow. |
| Dependency Review | Pull requests to `main` | Prevent a pull request from introducing a dependency with a known high or critical vulnerability. |
| CodeQL | Pull requests, pushes to `main`, weekly, manual | Scan Python and JavaScript/TypeScript source for security-relevant data-flow and coding defects. |
| Django deployment checks | The backend CI job | Fail CI when Django reports a deployment security warning for the production-like CI configuration. |
| Dependabot | Weekly | Propose updates for Python, npm, and GitHub Actions dependencies. Alerts can exist without a pull request; the work-queue coordinator then opens a narrow update PR (see [Dependabot alerts without a pull request](work-execution-queue.md#dependabot-alerts-without-a-pull-request)). |
| ZAP passive baseline | Pull requests to `main`, manual | Observe anonymous responses from a disposable local build. Rollout findings are advisory; missing coverage or scanner failure fails the job. |

The scheduled dependency and CodeQL scans are intentional: a vulnerability can
be disclosed after an unchanged commit has passed its pull-request checks.

### An unreachable advisory endpoint is not a finding

`npm audit` exits 1 both when it finds something and when it cannot reach
registry.npmjs.org, so the two have to be told apart by what it printed.
Until 2026-09-04 the workflow did not, and a 503 from the advisories
endpoint turned every push to `main` red under the headline "npm audit
found High/Critical vulnerabilities" — while `npm ci` in the same job had
just reported 0 vulnerabilities.

The step now retries up to three times on a transport error only (a real
finding still fails on the first attempt, without waiting), and if the
endpoint stays unreachable it emits a `::warning` and exits 0. That is
deliberately an inconclusive scan rather than a red build: no advisory data
came back, so there is nothing for a contributor to act on, and the weekly
`schedule` re-scans the unchanged lockfile. A High or Critical finding
still fails the workflow exactly as before.

`pip-audit` has the same shape of exit code and has not been given the same
treatment, because it has not been observed failing this way. If it starts
to, fix it the same way rather than pinning or skipping the scan.

## ZAP passive baseline (#1071)

`.github/workflows/zap-security.yml` runs on PRs to `main` and manual dispatch
with contents-read permission, no stored checkout credential, no secrets and
no configurable target. It builds the same production frontend/prerender used
by E2E and a Python/Daphne target image from the locked backend dependencies.
Only CI imports `scripts/ci/zap/zap_settings.py`: a new SQLite file under
`/tmp`, synthetic private crop/project, in-memory email delivery, no E2E token,
no external credentials and no production settings changes.

The target runs unprivileged with a read-only filesystem and temporary `/tmp`,
on Docker **`--network none`**, with no published ports. ZAP joins that exact
network namespace; the only reachable application is the hardcoded
`http://127.0.0.1:4173/`. Neither canonical links nor PR inputs can give this
namespace external connectivity. Package/image downloads happen before runtime
isolation. No host files, Docker socket, accounts, cookies or credentials are
passed to ZAP: it mounts only its hook and disposable report directory.

The official `ghcr.io/zaproxy/zaproxy:2.17.0` image is pinned to the Linux amd64
digest recorded in `scripts/ci/zap/run.cjs`. Its classic `zap-baseline.py` runs
with `-silent` (no addon updates), no active/Ajax scan, form processing and
POST submission disabled, one minute of spidering and a five-minute passive
wait. The target maps flat prerender files (`en.html`, `en/about.html`) to their
canonical slashless routes. The hook seeds the public landing pages,
`/api/schema/`, an anonymous
`/api/crops/` denial probe and a harmless JavaScript fixture. The CI static
gateway proxies only those two API paths, without forwarding authentication;
other API routes and non-GET/HEAD methods are not proxied. Excluded API paths
receive a CI-generated JSON denial rather than an HTML page that could be
mistaken for application content.

### Completion, reports and rollout policy

`assess.cjs` requires the pinned version, expected origin, ordinary scanner
exit, empty passive queue, actual successful required public responses, the
matching fixed page-path and language markers in each landing page's HTML, an
anonymous 401/403 crop response, and a real rule-10021 finding on the fixture's
deliberately missing `nosniff` header. Stale reports are deleted before each run.
Exit 0 or 2, or HTTP 200 from an SPA fallback, proves nothing. Startup failure,
missing/malformed reports,
wrong origin, missing required response or missing fixture detection produces
**inconclusive** and fails the job. Real isolated unreachable-target and
failed-before-startup invocations test that path on every run.

On all outcomes where the runner can still execute upload steps, the seven-day
`zap-passive-baseline` artifact contains `result.json` and `summary.html`.
Completed scans also provide raw `report.json` / `report.html`, `coverage.json`
with only method/path/status and verified public-page language metadata,
exit/image metadata and scanner logs. Response bodies and headers are not
copied into the coverage artifact.
Negative controls have separate HTML/JSON outcomes and logs under `negative/`.
Missing raw ZAP reports on a startup/crash outcome are explicitly inconclusive,
never fabricated clean reports. No authenticated traffic or sensitive test
credentials are generated. Abrupt runner loss/cancellation can prevent uploads.

All findings remain in raw reports: there are **no suppressed rules**. During
rollout they do not block simply because ZAP calls them WARN; new rules or
unmatched evidence are marked `needs-triage`. Classifications annotate evidence,
not exceptions to other checks. A future policy blocking verified regressions
needs an agreed, reliable baseline; this PR establishes no such blanket policy.

The local 2.17.0 scan observed 71 responses, verified all four landing-page
language/path markers and had zero remaining passive records. It also recorded
11 optional crawler nodes with response status 0;
`coverageGaps` lists these rather than counting them as successful requests.
Required seeds must still respond. The report contains five warning rules and
two informational rules, with bounded representative instances:

| Rule | Initial classification and evidence |
| --- | --- |
| 10020 / 10021 / 10038 | CI static-server anti-framing/nosniff/CSP configuration differences. API paths are excluded from this annotation, so missing API headers require triage. The fixture's 10021 is separately `benign-fixture`. |
| 10036 | CI server version header, matched to the disposable SimpleHTTP/Python version; not the deployed server. |
| 10027 | Informational public build/SEO comment, matched to its observed text. Different comments need triage. |
| 10096 | Four verified false-positive literals in bundled assets: hash/PRNG constants `1640531535`, `1831565813`, `2048144777`, `1540483477`. Annotation matches exact evidence and asset paths; other values require triage. Raw warnings remain. |
| 10109 | SPA detection and missing client-rendered coverage. |

The source annotations live in `scripts/ci/zap/baseline.json`. They do not assert
that similar production findings are safe. The static gateway does not emulate
the deployment reverse proxy/TLS: this HTTP-only scan cannot establish CSP,
anti-framing, HSTS, cookie or TLS behavior in production. The non-JavaScript
spider sees prerendered pages/assets and SPA shells; it does not certify routes
behind login, frontend interactions, API authorization, tenancy, forms, email
or data-changing endpoints. Optional unanswered crawler nodes remain visible
coverage gaps. Existing Claude/Codex review, CodeQL, dependency checks and
Django deployment checks remain separate and unchanged.

Review new evidence before calling it a vulnerability. Reproduce genuine
application defects against the disposable instance, deduplicate open/closed
security issues, and use the shared issue/private-handoff rules. Do not file
production defects solely from this CI transport's headers. Later authenticated
or active API coverage needs its own design, disposable accounts/tenant tests,
bounded request policy and separate authorization; it is excluded here.

Update the official version **and** digest together, verify the upstream
release/architecture, rerun positive/negative controls and review report/schema
and baseline changes in an independently reviewed PR. Do not switch to `stable`,
`weekly`, automatic addon updates or warning suppression to recover a failed scan.

## GitHub repository settings

Workflow files cannot enable repository-level GitHub security features. A
repository administrator should verify that these settings remain enabled:

- Dependabot alerts and Dependabot security updates (the coordinator reads
  open alerts through the REST API and falls back to the scheduled `Dependency
  Scan` run if the token cannot read them);
- secret scanning and push protection;
- code scanning alerts; and
- branch protection or rulesets requiring the security checks used by the
  repository.

Main protection applies to administrators too. Automatic releases prepare a
checked version PR; they no longer require a direct-main-push exception. The
publisher uses a short-lived token without admin privileges. See
[protected releases](releases.md) for the credential split and cutover checks.

GitHub secret scanning is the primary automated secret detector. Do not put
real credentials in CI variables used only to validate configuration; the
Django deployment check deliberately uses an obvious, non-production value.

## Scope and review expectations

Routine checks are deterministic guardrails, not a replacement for review.
Authorization boundaries, project scoping, OAuth account linking, token flows,
and business-logic abuse cases require focused human or AI-assisted security
review. Read the [security review protocol](#security-review-protocol) below
before starting one: each
review is documented in a PR comment with the reviewed commit SHA, unfixed
findings are tracked as `security` issues, and durable decisions go in
[Security decisions](#security-decisions) below. The former
[`security-review-log.md`](./security-review-log.md) is frozen history.
For sensitive, unfixed findings, the
[private handoff](../CLAUDE.md#private-security-findings) takes precedence over
public reporting: the owner receives the full report privately, while public
tracking uses only a safe redacted summary and private report ID. Pending
handoff or tracking remains explicit and does not waive review gates.
Conversely, an ordinary UI-only change normally needs no
additional backend-specific manual security procedure beyond the automated
required checks.

The `Claude PR Review` workflow (`.github/workflows/claude-pr.yml`) runs such
an AI-assisted security review automatically on pull requests whose paths or
added lines hit the security triage rules and fixes the findings on the PR
branch, one commit per finding. It writes no log file: a review without
findings commits nothing, so it neither changes the head SHA, re-triggers CI
nor conflicts with parallel PRs. Unfixed findings get an inline review
comment and a `security` issue, and the job ends with one PR comment stating
the reviewed commit SHA, the changed files and the result. Its trigger criteria and fix
rules are summarized in [Automated Claude PR review](#automated-claude-pr-review)
below; the exact patterns live in the workflow's triage step.

The `Gemini PR Review` workflow (`.github/workflows/gemini-pr.yml`) adds an
automatic code and security review by a third model family. It reports
findings but fixes nothing; see
[Automatic Gemini review](#automatic-gemini-review).

### Security review protocol

Claude and Codex alternate security reviews of this repository, so each tool
has to be able to see what the other already covered. This protocol is
binding; `CLAUDE.md` ("Security Review Protocol") keeps its essentials and the
[private handoff](../CLAUDE.md#private-security-findings), which overrides the
public steps below for sensitive, unfixed findings, and the
`security-review-protocol` skill gives the order of work. Results are recorded
where they can be acted on, never in a log file committed to the PR branch
(fix commits for actual findings are fine; a review without findings
commits nothing):

- **Per-PR reviews** (automated or manual) are documented in a PR comment that
  states the exact reviewed commit SHA, the scope (changed files) and the
  result ("No issues" or the findings). Findings go as inline review comments
  on the affected lines, otherwise in that comment with `path:line`.
- **Findings not fixed within the PR** are tracked as GitHub issues labeled
  `security`.
- **Durable decisions** (accepted risks, deliberate exceptions, recurring
  patterns) live in the [Security decisions](#security-decisions) section
  below.
- **Full sweeps** keep their narrative in a dated `docs/security-review-*.md`.
- `docs/security-review-log.md` is frozen history: read it, never add to it.

When you are about to perform a security review — a full sweep, a targeted
review of a boundary, or the security part of a larger change:

1. Read the [Security decisions](#security-decisions) section below,
   the open `security` issues, and, for older context, the frozen
   `docs/security-review-log.md` (an OPEN finding there that has no issue yet
   is still open).
2. Check who last reviewed your scope (latest security PR comments, issues,
   dated reviews). If it was the other tool, do a real cross-review:
   independently re-derive the findings from the code rather than accepting
   them. If it was the same tool with nothing changed since, verify the prior
   findings still hold instead of re-flagging them. Never-covered scope gets
   reviewed and called out as such.
3. For every open finding in your scope, check whether the code has since
   fixed it; if so, close its issue naming the fixing commit or PR instead of
   reporting it again.
4. Report the result as described above. A review with no findings still
   states that, with the reviewed SHA: "nothing found here, at this commit, by
   this tool" is exactly what the other tool needs.

### Automated Claude PR review

`.github/workflows/claude-pr.yml` runs on `opened`, `synchronize`,
`ready_for_review` and `labeled`. A deterministic triage job decides whether
Claude runs a code review, a security review, or both; the exact path and
content patterns live, commented, in the triage step's `env` block. This
summary is binding; `CLAUDE.md` ("Automated Claude PR Review") keeps its
essentials.

- **Never runs** for drafts, fork PRs, Dependabot PRs, PRs labeled
  `skip-claude`, or pushes whose latest commit is one of Claude's own fix
  commits (detected from the commit's author and `claude-review:`/
  `claude-security:` message prefix, not the GitHub push actor — those
  commits are pushed with the default `GITHUB_TOKEN`, so GitHub always
  reports the actor as `github-actions[bot]`), or pushes that change only
  Playwright screenshot baselines (`frontend/e2e*/<spec>-snapshots/*.png`).
- **Code review** when the PR changes ≥ 300 lines or ≥ 15 files (not counting
  auto-generated migrations, lockfiles, snapshots, locale files, `docs/**`,
  `*.md`), touches core domain logic (`crop_inheritance.py`,
  `public_crops.py`, `services/seasons.py`), adds a hand-written migration
  (`RunPython`/`RunSQL`), changes models, or carries the `claude-review` label.
- **Security review** when it touches security-relevant paths (tenancy
  context, views/serializers/permissions/urls, auth and API tokens, settings,
  moderation/trust levels, personal data, Channels, workflows, Docker), adds a
  new dependency, adds a line matching a risky pattern (`.raw(`,
  `csrf_exempt`, `dangerouslySetInnerHTML`, `X-Project-Id`, …), or carries the
  `claude-security` label. It runs after the code review, never in parallel.
- **Fix rules:** every finding is fixed on the PR branch, one commit per
  finding prefixed `claude-review:` or `claude-security:`, with migrations,
  docs and i18n in the same commit per the rules of `CLAUDE.md`. The affected tests
  (plus `tsc` and ESLint for frontend changes) run before each push; a fix
  that cannot be made to pass is dropped and reported as not fixed. A review
  without findings commits nothing, so it neither moves the head SHA nor
  re-triggers CI. Each job ends with one summary comment listing fixes by
  commit SHA and flagging behavior, API, data or migration changes and
  uncertain fixes.
- **Security review reporting:** no log file. The summary comment states the
  reviewed commit SHA, the changed files and the result; unfixed findings get
  an inline comment and a `security` issue (see the
  [security review protocol](#security-review-protocol)).
- **Completion gate:** an isolated job loads review policy from the immutable
  PR base without running PR code; the required `quality` job explicitly fails
  unless it passes. It requires validated final-head/scope completion
  evidence (Claude, Codex or the Gemini review), an owner-reported
  Antigravity security review, an intentional triage exemption, or an
  explicitly approved human contingency. Gemini security findings for the head
  block it. A skipped
  triage is not a clean scan; authoring-agent self-review is not independent
  approval. Workflow self-change/own-fix guards do not certify
  a required review. First installation needs explicit human bootstrap approval.
  See the [completion gate](#security-review-completion-gate-1045) below for
  exact commands and recovery.
- **Gemini reviewer:** `.github/workflows/gemini-pr.yml` reviews the current
  head only when the coordinator adds the `gemini-review` label because Gemini
  is next in the review order (the same exemptions, plus `skip-gemini`), with
  the `GEMINI_API_KEY` secret and `gemini-4-hydrogen` by default
  (`GEMINI_REVIEW_MODEL` selects another model, such as the paid-only
  `gemini-4-neon`). It loads its code and prompt from the
  base, checks out and runs no PR code, gives the model no tools, posts and
  fixes nothing, and uploads deterministically validated evidence
  (`gemini_completed`). See [Automatic Gemini review](#automatic-gemini-review).
- **Subscription fallback:** if Claude's security review reports an exhausted
  usage allowance, its incomplete job stays failed and a separate job requests
  native Codex Security Review via
  `@codex security review`, using the linked user's GitHub token. Other errors
  still fail the job. The request uses the ChatGPT/Codex allowance, without an
  OpenAI API key. It runs asynchronously and reports findings; it does not
  apply Claude's automatic fixes. A green delivery job confirms delivery only,
  not a completed or clean review. Claude completion also needs a validated
  structured terminal report naming the final SHA and changed files.
  Setup and follow-up expectations are described below.
- **Native completion:** a completed clean native Codex Security Review needs no
  additional human confirmation when the base-policy reader authenticates the
  pinned GitHub app/bot, exact PR/full head, matching recent clean receipt,
  last-editor provenance and trusted event-bound base/scope context. Code-review comments, reactions and request delivery
  remain insufficient. Accepted evidence is described below.
- **Local fallback:** when cloud providers cannot complete a review, prepare a
  signed result with the trusted `scripts/ci/run_codex_review.cjs` launcher.
  Validated fresh independent Codex execution covering the exact head/base and
  all changed files with no findings or coverage gaps satisfies the gate
  automatically, without per-PR human approval. The key and launcher hashes
  are authenticated against the immutable base policy. Never fabricate a
  receipt, reuse an authoring session or substitute unsigned JSON. An
  independent human can still use `scripts/ci/local_security_review.py` when
  all model budgets are exhausted; unsigned reports need explicit approval.
  Installing/changing this trust policy requires one deliberate human approval.
  Setup, key protection and recovery: [Recovery and explicit human
  contingency](#recovery-and-explicit-human-contingency).
- The action refuses to run on a PR that changes `claude-pr.yml` itself until
  that change is on the default branch.

### Security review completion gate (#1045)

The isolated **security-review-completion** job evaluates review evidence on
PRs; the already-required **quality** job explicitly fails unless that job
passes. Quality uses `always()` so a failed dependency cannot merely skip the
required check. The evidence reader has no checkout and never runs PR code;
its runner and API-reading token are separate from PR-owned lint/tests. It loads `.github/scripts/security-review-completion.cjs` from the
immutable PR **base SHA**, with a read-only token. No new branch-protection
context replaces or weakens existing checks. Quality checkout does not persist
Git credentials, and its token has only contents-read permission.
Changes to workflow files still
need careful review: a named check is not a GitHub ruleset requiring an
immutable workflow. Repository administration remains an operator boundary.

Triage publishes a small JSON artifact containing the head, changed-file
scope, PR number, run/attempt, decision and execution guards. Triage reads code
but does not execute PR-owned tests. The tests run in quality instead. A
non-security decision is **triage_skipped**, never a clean security scan.
Draft/fork/Dependabot and deliberate `skip-claude` exemptions remain explicit.
The review-workflow self-change guard and own-fix/baseline guards still stop
provider execution loops; they do not certify a required review. In particular,
a PR editing `claude-pr.yml` requires explicit maintainer review even if its
edited triage says otherwise.

A successful Claude process alone is insufficient. Its terminal execution
record must be successful, contain no error, have performed at least one turn,
and return structured completion evidence with the **final** reviewed SHA,
exact sorted file scope, a completed result and no unresolved findings. After
fixes, Claude re-reviews the final diff. Validation uses the parser from the
immutable base, not its PR-modified copy. Normalized evidence (not raw execution
logs) is published as an artifact bound to the workflow run and attempt.
The gate checks the provider job actually succeeded too. The job uploads its
evidence before it ends, so `claude_completed` evidence whose job is still
queued or running, or an evidence artifact that is listed but not yet
downloadable (404) while the job runs, stays `review_pending` until the job's
own conclusion is known: success completes, failure, cancellation, timeout or skip is
`claude_failed` (#1091). Expired, missing, malformed, wrong-PR, old-attempt
and stale-head evidence never passes.
The gate reads the newest exact-head run whose Triage was not skipped. Runs
are ordered by creation time, then run ID, then attempt, not by the API's
order: label events in the same second can list an older run that concurrency
cancelled before the run that completed. A newer failed, cancelled or still
running run still wins over an older success. A run without a usable creation
time or ID blocks as `evidence_unavailable` (#1179).
The [automatic Gemini review](#automatic-gemini-review) is read the same way
from `gemini-pr.yml` runs.

| State | Meaning and check behavior |
| --- | --- |
| `triage_skipped` | Deliberately exempt; quality may pass, with an explicit **not security reviewed** summary. |
| `claude_completed` | Validated successful execution and exact-head/scope evidence; quality may pass. |
| `codex_local_completed` | Trusted signature and launcher hashes verify fresh independent local Codex completion; no per-PR human approval. |
| `antigravity_owner_reported` | The owner's own unedited report of a clean Antigravity security review of the exact head, base and scope; owner-run, **not automated provider verification**. See [owner-reported Antigravity security review](#owner-reported-antigravity-security-review). |
| `gemini_completed` | The successful `Gemini review` job of the newest meaningful exact-head run published validated evidence for the exact head, base and scope, with no security findings; quality may pass. See [automatic Gemini review](#automatic-gemini-review). |
| `gemini_incomplete` | A Gemini run of this head reports security findings, also when a newer run of the same head is clean; quality fails. |
| `gemini_pending` | The newest Gemini run of this head is still running and no other route has completed; the completion job keeps polling. A pending Gemini review never holds back another completed route. |
| `antigravity_incomplete` / `antigravity_evidence_invalid` | An owner report for this head lists findings, or the latest one fails a format, base, scope, author, edit, permission or age check; quality fails. |
| `codex_local_incomplete` / `codex_evidence_invalid` | Signed result has findings, incomplete coverage or invalid execution/base/scope/freshness; quality fails. |
| `claude_failed` / `claude_allowance_exhausted` | No completed review. Claude's security job fails; only a real allowance error routes to Codex. A `claude_failed` report and the job log name a fixed reason (e.g. `terminal result does not end with a JSON object`, `scope does not match the changed files`), never the reviewer's text. The completion report must end the reviewer's final message: bare, in a closing ```json fence, or after prose; only that object is read. The reported scope must list exactly the changed files, each once; its order does not matter (#1217). |
| Codex request delivered | Delivery job may succeed, explicitly named **not review completion**; this grants no completion. |
| `codex_rejected` | The trusted connector bot rejected the delivered current-head request; quality fails. |
| `codex_pending` / `review_pending` | No verified completion; the completion job waits up to 20 minutes, then fails as `timed_out`. |
| `stale_head` / `stale_review` | A new push or mismatched scope invalidates evidence; never transfer approval to the new head. |
| `manual_review_required` | Provider execution is guarded; an explicit exact-head review/approval is needed. |
| `codex_completed_attested` | A human maintainer verified the native task and Security Report; auditable attestation, **not automated verification**. |
| `manual_review_approved` | A human maintainer explicitly approved a completed manual review; **not an automated scan**. |
| `codex_native_ambiguous` | Current-head history may conceal another running task. A fresh head/context is required; older human or separate signed approvals cannot override this state. |

The GitHub summary records the SHA, state, reason and evidence link. A successful
**quality** job means the required policy was satisfied, possibly by an explicit
exemption or manual decision; it does not always mean an automated scan ran.
CodeQL, dependency gates, other required checks and all review threads remain
separate requirements. A later push always needs fresh checks and evidence.

### Codex delivery, provider rejection and remaining uncertainty

Confirmed evidence: [#1036 request/rejection](https://github.com/OpenFarmPlanner/planner/pull/1036#issuecomment-6817626358),
[#1039 final-head rejection](https://github.com/OpenFarmPlanner/planner/pull/1039#issuecomment-6823549958),
and [#1040 rejection](https://github.com/OpenFarmPlanner/planner/pull/1040#issuecomment-6824802763).
In [run 43226417060](https://github.com/OpenFarmPlanner/planner/actions/runs/43226417060),
`continue-on-error` let the allowance classifier succeed, and the next job
succeeded after posting a request. Nothing checked review completion, so the
workflow could be green despite the rejection. The classifier now reports
routing separately, Claude's incomplete job stays failed, and quality enforces
completion. #1042/#1044 intentionally had security triage false; their skips
are not completed security reviews.

The exact `@codex security review` command is supported by the current
[Security Review documentation](https://learn.chatgpt.com/docs/security/security-review).
Native reviews require eligible workspace access and a connected repository.
A native review is accepted automatically when GitHub attributes both its current
security summary and clean security receipt to the pinned Codex app (`1144995`)
and bot (`199175422`). The summary must name this repository, PR and full current
head, with completed status. The matching recent receipt must explicitly report
no security issues, name the same commit and link its Security Report. Resolve
any provider commit abbreviation through GitHub's commit-object API and compare
the returned full SHA; missing, ambiguous or differently resolved commits fail
closed. A text-prefix match alone is never sufficient. GraphQL
confirms the original author, last editor and unchanged body/version; a human
edit cannot preserve app provenance. The summary does not expose a task ID. To avoid guessing task correspondence,
all observed, authenticated receipts resolving to the current full head must
report clean results. Structured native-summary finding flags also block completion,
including findings published inline rather than in a top-level result receipt. A findings receipt cannot be superseded by a different
clean review of the same unchanged head, regardless of completion order. A
running native review takes precedence over an older contingency approval and
stays pending within the normal bounded CI polling window. A newer review or findings blocks an earlier clean result for the same
head. Unverifiable or unsupported provider evidence still allows the optional
explicit independent-human contingency; a supported nonclean result does not. Ordinary code reviews, reactions,
request delivery, copied comments and unsupported provider formats are not
security completion. No additional human attestation is required for this route.

Native completion also requires `native-security-context.yml` evidence. A
`pull_request_target` requester has `actions: write` solely to dispatch that
fixed recorder on `main`. The recorder itself has read-only permissions, checks
no PR code out, validates its dispatch inputs and main workflow source, and
records the head/base plus the complete changed-file scope after checking the
live PR before and after collection. Neither workflow starts a model call.

The recorder uses `workflow_dispatch`, so GitHub's run metadata independently
pins its `main` branch and immutable workflow source SHA. In contrast, a
`pull_request_target` run's `head_sha` identifies the PR head and cannot prove
the base workflow source. Self-reported JSON from an arbitrary base branch is
insufficient. The recorder also checks `GITHUB_WORKFLOW_SHA` against the event
base. Its artifact name binds the PR/head; the gate verifies the workflow
path/event, repository, protected source SHA, run/attempt and exact current
base/scope, including the actual main ref. A changed main ref cannot be waived
with stale human or signed evidence. Superseded main-base records are ignored; a
current-base record must exist and match the full scope. Older clean receipts
remain checked for findings but do not replace the selected fresh result.
The artifact creation time plus one second (GitHub timestamp precision) must
precede the native task's start. The gate reads
the summary's GitHub edit history, verifies an undeleted Codex-bot-authored
running revision for the full head, and extracts the Security Review row's start
timestamp. It reads the complete history (up to 1,000 revisions), requires the
original revision and no deleted records, and accepts only one running revision
and one receipt task identity for that head. Duplicate running revisions remain
ambiguous even with identical timestamps. Wait for code review completion before
requesting security review to avoid unrelated summary updates during its run.
Every receipt must follow the running revision's edit timestamp by at least one
second, so a same-second older result cannot be rebound to a later task.
An authenticated visible same-head running row with malformed or unsupported
hidden markers is ambiguous evidence, not an ignorable historical record.
The current visible running summary also stays pending when its hidden markers
are missing, malformed or unsupported; older approvals cannot override it.
If an authenticated bot edit changes a body or version between the REST and
GraphQL reads, the gate waits for a consistent fresh snapshot instead of
falling through to older approval. Human-edited evidence remains unverifiable.
Multiple same-head executions are ambiguous
because the summary carries no task ID; even clean repeats require a fresh head
and context. Ambiguity may conceal a pending task, so human and signed
contingencies cannot override it. An edit timestamp alone
cannot establish task start. Missing or unsupported history cannot authorize
native completion. A queued context
workflow's earlier creation time and a later receipt are insufficient. Missing
receipts remain pending during the five-minute publication/correlation window
after an authenticated completed summary, within the gate's existing timeout.
Older completed summaries without receipts remain invalid. Missing
context records stay pending. Unavailable context may use an optional human
contingency only when its approval and independent manual report explicitly
include `Reviewed base: FULL_BASE_SHA` for the current base, in addition to the
existing exact-head/full-scope requirements. Actual context mismatches stay
blocked; a head-only human approval is insufficient. A valid signed review already
binds the current base/scope and remains an independent fallback.

Automatic native eligibility is limited to unchanged `main` targets. Base-ref
changes or force-push history invalidate native evidence, even if the head stays
unchanged. CI reruns its normal named jobs on every PR edit, including title/body
edits, and when drafts become ready; it rejects stale event bases. This preserves
all required contexts in the latest CI check suite. Skipping renamed placeholder
jobs leaves those required contexts expected, even if an earlier suite passed.
Refresh an outdated queue branch from main and obtain fresh
review; do not retarget it or reuse pre-installation native receipts without a
trusted context record. The context producer is not an AI worker,
signer or API queue controller and starts no model calls.

This authenticates the provider's public completion statement using GitHub's
app metadata. CI does not fetch the private Security Report or claim a vendor
signature. Receipts expire after seven days, and a new head needs fresh review.

The owner reports that GitHub is connected, the Connector app has all-repository
read/write access, a Codex Cloud environment exists, and automatic code/security
reviews are enabled. Requests were posted as `stipsitzm`; the connector rejected
them within seconds with an account-connection instruction and a legacy Cloud
settings URL. Current [GitHub review documentation](https://learn.chatgpt.com/docs/third-party/github)
distinguishes legacy setup and current review settings. These historical observations do
**not** establish a wrong installation, missing entitlement or identity mapping.
The provider-side rejection remains unresolved; reinstalling/reconnecting is
not a repository fix and is not recommended without provider diagnosis.
A further read-only check on 2026-11-13 confirmed that the organization has the
`chatgpt-codex-connector` app installed for all repositories, with pull-request
and content write access and no suspension. The connected GitHub plugin and
CLI also report the same GitHub account, `stipsitzm`. This does not expose or
verify the Codex-side workspace/identity mapping, but it rules out a simple
missing organization installation or different GitHub request actor.

For upstream support, provide the PR/run/rejection links above, request actor,
request/head SHA, UTC timestamps, workspace entitlement and repository review
settings, plus whether the request is linked to a native task. Ask support to
trace the mention event through identity-to-workspace/repository authorization
and explain the legacy-connector rejection despite the verified settings.
Never include tokens. A minimal reproduction is one supported request on a
current eligible PR under the linked user; preserve its request and immediate
bot response. This repository cannot repair OpenAI's internal identity routing.

### Recovery and explicit human contingency

#### Verified local Codex completion without per-PR approval

Standing policy: a fresh independent Codex review satisfies the gate without
another human approval when its execution, exact commit/base, complete scope
and clean result are authenticated. Local execution uses the existing Codex CLI
subscription authentication and requires no Claude allowance or API key.
It is a local AI-assisted review, not a native Codex Security cloud scan.

From a trusted checkout matching the PR's base, run:

```bash
node scripts/ci/run_codex_review.cjs 1056 /tmp/signed-review-1056
gh pr comment 1056 --body-file /tmp/signed-review-1056/signed-report.md
gh run rerun CI_RUN_ID --failed
```

After a clean signed result, agents should publish the receipt and rerun the
blocked CI jobs without asking for another approval. Merge only when the user
has authorized merging and all required checks and review threads permit it.
Do not reinterpret this standing policy as permission to manufacture evidence.
The launcher deliberately does not publish, rerun jobs or merge by itself.

The owner-authorized controller `scripts/ci/work_queue_worker.cjs` performs
those orchestration steps for queued work on an isolated GitHub-hosted runner;
see [work-execution-queue.md](work-execution-queue.md#cloud-worker).
The cloud workflow uses bounded API requests and the existing protected signing
identity, with no key access granted to author or reviewer commands. Its main
workflow/runner is the trusted signing host. The receipt provider identifier
`codex-local` is retained for compatibility; it describes launcher-authenticated
CLI execution, not the physical location or a native vendor-signed scan.
Authors have separate clones and no filesystem grant to the key, trusted
checkout or controller state. The controller validates receipts using this
existing base policy, checks live queue/head/base/scope and required CI before
an exact-head merge. This adds no signer and changes no signature trust rule.

The trusted host holds a mode-0600 Ed25519 private key at
`~/.config/openfarmplanner/codex-review-key.pem` (or the launcher's third argument).
The corresponding public key is pinned as `martin-local-2026-11` inside the
immutable base policy. The private key is never committed, printed, given to
the model, included in its environment, or made readable to its sandboxed
commands. The launcher reads it only after the reviewer process exits.
The signing host/operator is an explicit trust boundary: anyone controlling
that key or host can forge an attestation. This is host-authenticated evidence,
not a vendor-signed statement proving the model's reasoning. Protect the key
from other host users and untrusted authoring processes. Rotation/revocation
requires changing the trusted base keys and updating open PR branches from
that main commit so old-base runs cannot keep trusting a retired key.

The installed launcher and preparation helper must match the PR base byte for
byte. The reviewer starts with no implementation-session history, user config,
resume state, inherited GitHub token or SSH agent. It runs from the trusted
bundle rather than a PR directory. Its permission profile denies the root
filesystem, grants read access only to platform tools, its installed runtime,
the review bundle and common Git metadata, disables shell network access, and
forbids approval escalation. A failed/unsupported sandbox never gets retried
with broader permissions. PR code, hooks, tests and build scripts are not run.

The launcher checks a single fresh thread and completed turn, a successful
inspection command, no execution error, no file-change/MCP/web-search events,
and the final structured response. The installed helper rechecks the live PR,
base, scope and clean source tree. The signed payload binds those identities,
the full review, launcher/helper hashes, transcript/prompt hashes, timestamp,
thread, successful exit and restricted sandbox contract. Raw execution logs
remain local; the receipt publishes the analysis and signed provenance only.
Incomplete results are signed as incomplete, never as clean completion.

The isolated CI reader verifies the signature with its base-pinned key, fetches
launcher/helper content from that same immutable base, and rejects stale heads,
wrong repositories/PRs/bases/scopes, duplicate paths, modified launchers,
missing coverage, unresolved findings, signatures older than seven days or
timestamps more than five minutes in the future. Newer signed incomplete
results supersede older clean receipts even if an old comment is replayed.
A copied report, unsigned JSON, delivery acknowledgment or arbitrary key
cannot satisfy this path. Other required CI checks remain unchanged.

Installation is a one-time policy decision: this PR cannot approve itself
using its proposed key or verifier because CI loads the old base policy.
Obtain independent review and deliberate human approval of the policy-change
PR once. After it merges, update older open PR branches from main, prepare a
new signed review, and rerun CI. Old unsigned reviews (including #1056's
original report) do not retroactively become authenticated execution evidence.
If the CLI fails or all model budgets are exhausted, use the human route below;
findings or incomplete coverage must be resolved rather than approved silently.

The permission profile and JSONL protocol follow the official
[permissions](https://learn.chatgpt.com/docs/permissions) and
[non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) docs.

#### Local review when Claude has no allowance

Cloud provider availability is not a prerequisite for an independent manual
review. Use a fresh local reviewer session, or a human reviewer, and the
existing manual approval contract below. A local AI-assisted review is not a
native Codex Security Report. This unsigned/manual route requires a human
maintainer's explicit approval. Prefer the authenticated launcher above for
routine independent Codex reviews; those do not need per-PR approval.

The helper prepares a detached worktree, pins the base and head, includes both
names of renamed files and deleted files, captures open security issues and
prior PR comments for context, and writes a prompt and output schema.
Run it from a trusted checkout, using a new output directory outside the repo:

```bash
python3 scripts/ci/local_security_review.py prepare 1053 --output /tmp/review-1053
timeout 30m codex exec --ignore-user-config --ephemeral --sandbox read-only \
  --cd /tmp/review-1053/source --output-schema /tmp/review-1053/schema.json \
  --output-last-message /tmp/review-1053/review.json - \
  < /tmp/review-1053/prompt.txt > /tmp/review-1053/execution.log 2>&1 &&
python3 scripts/ci/local_security_review.py finish --output /tmp/review-1053
```

This starts a new session without the implementation conversation or user
configuration. It uses the CLI's configured authentication; local execution
does not guarantee available model quota. If the CLI fails, times out, or also
has no allowance, retain its execution log and give `prompt.txt`, the pinned
worktree and `schema.json` to an independent human reviewer. They can write
`review.json` and run `finish` without any model subscription or API budget.
Never reuse the implementation session to fill in a review result. No finding,
candidate, coverage gap or provider failure may be converted into a clean report.

`finish` refuses stale heads, changed bases/scopes or worktrees, missing or duplicate paths,
incomplete reviews, findings and unresolved coverage limitations. Methodology
notes (such as static-only analysis) remain visible in the report's
`review_notes`; they must not conceal a finding or coverage gap. Findings remain in `review.json`
for remediation; after fixes, prepare a new bundle for the new head. It removes
any previously rendered report before validation, so a failed revalidation
cannot leave a clean report behind. Validation checks the report's declared
coverage, not whether the analysis is correct; inspect the execution log and
analysis before approving. The helper never publishes, attests, reruns CI, or
merges anything.

Inspect `report.md`, then publish it on the same PR with an explicit request to
the agent or `gh pr comment 1053 --body-file /tmp/review-1053/report.md`. A human
admin/maintainer then posts the exact-head manual approval below, linking that
comment. This works with the already-installed base policy, including PR #1053;
the helper does not need to merge first. After approval, rerun the failed CI
jobs together. Keep the bundle until the PR merges, then remove its worktree
with `git worktree remove /tmp/review-1053/source` and delete the bundle.

The CLI flags above follow the official
[non-interactive mode documentation](https://learn.chatgpt.com/docs/non-interactive-mode).

#### Owner-reported Antigravity security review

Owner decision 2026-12-13 (see [Security decisions](#2026-12-13--continue-while-any-provider-has-allowance)).
Antigravity runs on the owner's computer and has no GitHub identity of its own,
so its security review reaches the gate as a PR comment the owner posts. One
comment is the whole evidence; no separate approval comment is needed. The
route is optional: the coordinator neither requests it nor waits for it (see
[Review fallback order](work-execution-queue.md#review-fallback-order)), but a
report the owner posts with [the template](templates/antigravity-review-request.md)
format still counts.

The gate accepts it as `antigravity_owner_reported` when all of the following
hold:

- The author is user ID 159707412 (`stipsitzm`), a `User`, confirmed through
  GraphQL, and currently has admin or maintain permission on the repository.
- The first line is `<!-- antigravity-security-review:FULL_HEAD_SHA -->` for the
  current head, and the last non-empty line is exactly
  `Antigravity security review of FULL_HEAD_SHA: No issues`.
- It contains `Reviewed base: FULL_BASE_SHA` for the current base and a
  non-empty `Model: <model name>` line.
- Its list lines of the form ``- `path` `` name exactly the changed-file scope (renamed files
  under both names), each path once and no other path.
- It was never edited: the REST timestamps match, and GraphQL shows no
  `lastEditedAt` and no edit history. The body read through REST and GraphQL is
  identical.
- It is at most seven days old and at most five minutes in the future.
- It does not carry the agents' `Generated by [Claude Code]` footer.

Any owner report for the current head whose last line is
`Antigravity security review of FULL_HEAD_SHA: N findings` blocks the gate as
`antigravity_incomplete`, also against a later clean report of the same head:
findings are fixed in a new head, which needs a new review. Reports for another
head are ignored. If the newest report for the head fails a check, the gate
reports `antigravity_evidence_invalid`; the owner posts a new comment rather
than editing the old one. Comments by other accounts are not evidence.

A verified signed local Codex review takes precedence when both exist;
findings from either source block. A running native Codex review still stays
pending. Like the manual contingency, this route rests on the owner's GitHub
account: agents act with the owner's token, so the marker-first-line and footer
checks only keep agent requests from being read as reports. Agents must never
post such a report themselves.

The policy is loaded from the PR base. The PR that introduced this route
therefore could not use it for itself and needed the existing gate.

#### Automatic Gemini review

Owner decision 2026-12-13 (see [Security decisions](#2026-12-13--automatic-gemini-review-as-a-third-model-family)).
`.github/workflows/gemini-pr.yml` reviews the current head only when the
`gemini-review` label is added. The coordinator adds it when the PR needs a
second code review or a security review and Gemini is next in the
[review fallback order](work-execution-queue.md#review-fallback-order); a push
does not re-run it, so for a new head the coordinator removes and re-adds the
label. It skips the same PRs as the Claude review (drafts, forks, Dependabot,
`skip-claude`) and PRs labeled `skip-gemini`. It needs no other provider's
allowance.

One-time setup: create a Gemini API key in Google AI Studio and store it as the
repository secret `GEMINI_API_KEY`. Optionally set the repository variable
`GEMINI_REVIEW_MODEL`. Without the key the job records `gemini_unavailable` and
succeeds; the gate then ignores Gemini. The key is billed by the Gemini API
(free tier, prepaid credits or pay-as-you-go), not through a Google AI Pro or
Ultra subscription: those apply only when signing in to Gemini CLI with a Google
account ([Gemini CLI quotas and pricing](https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/quota-and-pricing.md)).

The default model is Gemini 4 Hydrogen (`gemini-4-hydrogen`), which third-party
sources list on the Gemini API free tier. To use the paid-only Gemini 4 Neon,
set the repository variable `GEMINI_REVIEW_MODEL` to `gemini-4-neon`; deleting
the variable returns to the default. Any ID must match
`gemini-<version>[-<variant>]` and support `generateContent` with
`responseJsonSchema`. Both IDs were confirmed through the API's model list with
the repository key on 2026-12-13. A project with billing enabled is not on the
free tier: with depleted prepaid credits every request fails with HTTP 402. The
repository key belongs to a project without billing, so it stays on the free
tier and cannot cause costs (owner decision 2026-12-13).

Provider outages are `gemini_unavailable`, not failures: a free-tier limit
(HTTP 429), HTTP 402, a server error that persists after one retry (HTTP 500,
502, 503 or 504) or an API that cannot be reached. The job stays green with a
notice, the gate ignores Gemini, and the coordinator moves to the next step of
the review order without waiting. The check is red (`gemini_failed` or
security findings) only for security findings or a review that is invalid or
incomplete: a rejected request (other 4xx), a malformed or unvalidated answer,
or PR data that cannot be read completely.

A probe on 2026-12-13 with this key confirmed that `gemini-4-hydrogen` serves
`generateContent` with the reviewer's `responseJsonSchema` on the free tier.
The response schema carries no `maxItems`: the API rejects array length limits
as a constraint with "too many states for serving", so the 50-findings limit is
enforced only by the deterministic validation.

What the job does, with `contents: read` and `pull-requests: read` only:

1. Loads `.github/scripts/gemini-review.cjs` from the PR's base commit. There
   is no checkout and no PR code runs. A base without the reviewer runs nothing.
2. The reviewer re-reads the PR and stops if its head or base differs from the
   triggering event. It reads the changed files and their patches through the
   GitHub API, the full content of changed text files at the head as context
   (while the input budget allows), and the prompt
   (`.github/scripts/gemini-review-prompt.md`) and `CLAUDE.md` from the base. A
   text file without a patch, more than 800,000 characters of patches or a head
   that moves while reading ends the review as `gemini_failed`. Image and font
   files without a patch are listed as binary.
3. It sends one `generateContent` request to the Gemini API with no tools. The
   API key is a request header, never part of the URL or a log. The PR text is a
   JSON-encoded user message; the system instruction carries the rules, the
   head SHA and a random per-run nonce that the PR cannot know.
4. It validates the answer deterministically: one normally finished candidate,
   a JSON object with exactly the schema's keys, this run's nonce, the exact
   head, `files_reviewed` equal to the changed-file scope, consistent and
   bounded findings on changed paths, `review_completed` true and no
   limitations. Anything else is `gemini_failed` with a fixed reason; the
   model's text never becomes a reason. Provider outages are
   `gemini_unavailable` (see above).
5. It uploads `gemini-review-completion` (schema 1: provider, state, result,
   PR, run ID and attempt, head, base, scope, model, and the validated security
   and code findings) and lists the findings as JSON lines in the job log. The
   job fails unless the state is `gemini_completed` or `gemini_unavailable`.

The gate reads the newest exact-head `gemini-pr.yml` run whose `Gemini review`
job was not skipped, ordered as for Claude (#1179); a run without a usable
order blocks as `evidence_unavailable`. `gemini_completed` requires evidence
bound to that run, its current attempt and this PR, the exact head, base and
scope, result `no_issues` with no security findings, and a successful job.
Evidence of an unfinished job stays `gemini_pending`, also when its artifact
still answers 404 (#1091). A newer failed, cancelled or running run of the same
head wins over an older success. Security findings in any run of this head block
as `gemini_incomplete`; a clean re-run cannot hide them. Code-review findings are
reported in the evidence and the job log but do not block the security gate.
A PR that changes `gemini-pr.yml` decides what runs with the key and what is
uploaded, so the gate ignores its Gemini evidence. Gemini failures never block
another route; a still-running Gemini review keeps the gate polling only when
the Claude route has failed for good. The blocking reason names the Gemini
state when Gemini did not decide.

Gemini findings cannot be dismissed. Security findings block that head until a
push replaces it; the new head needs a new review (the label again), and the
old head's findings no longer apply.

Like the other provider routes, the gate policy is loaded from the PR base, so
the PR that introduced this route could not use it for itself.

#### Cloud recovery and approval formats

The fallback uses `CODEX_REVIEW_GITHUB_TOKEN`, otherwise `RELEASE_PAT`, from a
personal user linked to the intended Codex account. `GITHUB_TOKEN` is not a
subscription identity. The request job loads base-commit automation, disables
checkout credentials, records the current SHA/run and deduplicates per user/SHA.
Reruns do not spam the same rejected request. After an upstream fix, a maintainer
may manually request another native review with the supported command, then
verify its actual task/report. New heads get new requests and new reviews.

Completed clean native reviews with verified app provenance need no human
confirmation. If provider evidence is unavailable or unsupported, the following
human contingency remains optional. Every contingency must explicitly bind the
current base as well as the head, including when no native evidence is available.
A **human admin or maintainer**, after inspecting the completed task/report for
the exact head and base, can post:

```text
/security-review approve codex FULL_HEAD_SHA https://chatgpt.com/codex/tasks/TASK_ID
I verified the completed Codex Security Report for this exact commit.
Reviewed base: FULL_BASE_SHA
Result: No unresolved findings
Reason: native completion verified in the task and Security Report
```

This is explicitly a maintainer attestation of Codex completion. The gate does
not claim to have fetched or independently verified that private report.

For an independent manual review, first post a PR comment containing
`<!-- manual-security-review:FULL_HEAD_SHA -->`, `Reviewed base: FULL_BASE_SHA`, every changed path in backticks,
the actual review findings/resolution and `Result: No unresolved findings`.
Then a human admin/maintainer approves that report:

```text
/security-review approve manual FULL_HEAD_SHA https://github.com/OpenFarmPlanner/planner/pull/PR_NUMBER#issuecomment-REPORT_ID
I independently reviewed this exact commit and approve its security review.
Reviewed base: FULL_BASE_SHA
Reason: automated providers unavailable; completed manual review linked above
```

The linked report must be on this PR, cover the exact SHA and all changed
files, and predate approval. Authoring-session/self-review reports are rejected.
Bots and users without admin/maintain permission cannot approve. Agents must
never manufacture these attestations or use a broad instruction to continue
as approval of a specific review. Approval is a deliberate human decision.

The first installation has no base policy yet. Its quality check therefore
fails until a human maintainer independently reviews the exact patch and posts:

```text
/security-review bootstrap FULL_HEAD_SHA
I independently reviewed this exact commit and approve installing the security review gate.
```

This auditable first-install decision is displayed as manual approval, not an
automated scan. No branch-protection bypass is used. Once the policy is on main,
normal base-policy loading applies; editing the head cannot edit that policy.

After completion/approval becomes available, rerun both failed CI jobs together
with `gh run rerun RUN_ID --failed`. The completion reader must re-evaluate the
new evidence before quality evaluates its dependency result; rerunning quality
alone does not refresh the failed reader. An approval comment itself does not launch more
provider jobs. Pending checks have a bounded wait; provider failures, rejection
and guarded execution fail clearly. If a new push occurs, repeat the review and
approval for its new SHA. Do not rerun tests repeatedly to mask a provider error.
Artifacts expire after 30 days; expired evidence requires a new review or
explicit human contingency, never silent reuse. No service repair or completed
native review is claimed merely because local regression tests pass.

Local policy regression checks:

```bash
python3 -m unittest discover -s tests -p test_claude_review_fallback.py
python3 -m unittest discover -s tests -p test_local_security_review.py
node --test tests/test_codex_security_request.cjs tests/test_security_review_completion.cjs tests/test_signed_codex_review.cjs tests/test_gemini_review.cjs
```

## Security decisions

### 2026-12-24 — How write endpoints answer values the app never sends (#1252)

Recorded with the write-endpoint review
([security-review-2026-12-24-write-endpoints.md](security-review-2026-12-24-write-endpoints.md)):

- **Another project's content never leaks; its ids may.** An object of
  another project in a path answers `404`, and a body never gets another
  project's data back. A foreign `X-Project-Id` answers a uniform `403`.
  A library entry a project may not see, such as an unpublished entry named
  as a crop's `source_public_crop`, reads as nonexistent (`does_not_exist`).
- **Accepted existence signal: ids only, no content.** Some older answers
  tell a foreign id from a missing one. Those are the `project_mismatch`
  field errors, for example a plan's `crop` in
  `farm/planning/serializers.py`, `image_file_project_mismatch` in
  `farm/crops/serializers/crops.py` and `crop_project_mismatch` on supplier
  offers. They also include the project member and invitation routes in
  `farm/projects/views.py`, which answer `403` for a foreign project and
  `404` for a missing one: `GET`, `PATCH` and `DELETE
  /api/projects/<id>/members/`, `GET /api/projects/<id>/invitations/` and
  `POST /api/projects/<id>/invitations/<invitation_id>/revoke/` (creating an
  invitation answers `403` either way). Another is a discussion reply whose
  `parent` is in another topic (`parent_comment_not_owned_by_topic` versus
  `does_not_exist`, `farm/crops/views/public.py`). They reveal only that an
  id exists, never a name, status or other content; ids are sequential
  anyway. The risk is accepted. New code still answers like a missing
  object. Library-entry existence is the same class and tracked in #3000.
- **Read-only fields in a body are ignored, not refused.** `project`,
  `deleted_at`, timestamps, generated-task relations and similar fields keep
  their stored value and the response shows it, as DRF does by default. A
  client that echoes a whole record back keeps working; nothing it sends
  there changes data.
- **Deleting needs a delete action.** No serializer field may stand in for
  `destroy`/`undelete`, so the `delete` scope of API tokens and MCP
  connections cannot be bypassed by an update.
- **A tightened value range spares stored values.** A new upper bound or sign
  rule refuses a changed value but lets a request repeat the stored one
  unchanged, so existing records stay editable, including through a
  full-record `PUT`. Limit fields use `keep_stored_values` in
  `farm/common/serializer_fields.py`, which keeps the limit in
  `field_errors`; hand-written rules use `repeats_stored_value`.
- **Library link markers are server-owned** (coordinator decision
  2026-12-24). `origin_type`, `source_public_version`,
  `is_modified_from_source` and `rejected_public_version` are read-only for
  clients. A crop write that sets or changes `source_public_crop` gets the
  baseline of a sync link from `derive_written_link_markers`
  (`farm/services/public_crops.py`): the entry's version, modified when the
  sync comparison finds a difference, written after the save so a relink is
  never read as a local edit. Removing the link clears the version like the
  unlink service. Only the sync and link services set
  `rejected_public_version`.
- **Plan rules on the plain edit** (coordinator decision 2026-12-24). A
  recorded harvest start or end before the crop's occupancy start (planting,
  or an earlier recorded sowing or transplanting date, as in the harvest
  action) is refused as `actual_harvest_before_planting`; the invariant
  holds on every write, so a planting, sowing or transplanting date that
  moves the start past a stored recorded harvest is refused on that date as
  `occupancy_after_recorded_harvest`. Plan area is at least 0.01 m² and
  quantity at least 1, as on the token path; null stays allowed. The plan
  and token imports refuse an area or bed share that rounds below 0.01 m²
  with the same code (`min_value`).
- **Text limits** (coordinator decision 2026-12-24). Markdown `notes` stop
  at 50,000 characters, descriptions and short free texts at 10,000
  (`MAX_RICH_NOTES_LENGTH`, `MAX_FREE_TEXT_LENGTH` in
  `farm/common/serializer_fields.py`), as serializer limits without a
  migration. Inputs get no `maxLength`, so a pasted text is never cut
  silently; the refusal names the field and the limit.
- **Library values use the crop ranges** (coordinator decision 2026-12-24).
  `farm/crop_number_ranges.py` holds the ranges for library edits
  (`PublicCropUpdateSerializer`) and for every import, pull and sync that
  copies a library value into a project crop; an out-of-range value is never
  clamped. A new import refuses it. A pull skips such a field and keeps the
  project's value while every other field and crop still pulls; the previews
  report it as `pull_blocked_reason` and the bulk result as `blocked_fields`
  (`library_pull_blocked_reason`). A date beyond the calendar reads as
  unknown instead of failing the request (`PlantingPlan.harvest_dates_from`,
  the task event dates and the plan import's harvest estimate).

### 2026-12-24 — Browser agent login removed, its sessions retired (#1191)

The superuser-only browser agent login (`AgentLoginToken`,
`/agent-login/<token>/`, `AGENT_LOGIN_ENABLED`) is removed; agents use project
API tokens or MCP OAuth connections, both unchanged. Its sessions were a
superuser's session held to one project and member permissions only by the
`agent_mode` / `agent_project_id` markers, so removing the checks alone would
have upgraded a surviving session to the superuser's full access.

- **Old links fail closed.** Both login paths (with and without the legacy
  `/openfarmplanner` prefix) answer `404`; no compatibility shim, because the
  owner retired the login and a shim could only keep a login path alive.
- **Two layers retire the sessions.** Migration `farm.0224_retire_agent_login`
  drops the token table and deletes every unexpired database session carrying
  either marker. `config/legacy_agent_sessions.py` flushes any session with a
  marker before authentication, on HTTP (middleware right after the session
  middleware) and on WebSocket (between Channels' session and auth
  middleware); the request continues anonymously and the cookie is deleted.
  It covers a session store other than the database and a session an old
  worker writes during the deploy. Ordinary sessions are untouched.
- **Removal condition of the guard:** 14 days (`SESSION_COOKIE_AGE`) after
  the last pre-change worker stopped (in practice: `farm.0224` applied in
  production plus 14 days); no session such a worker could have written can
  load after that. Then the module, its middleware entry and the WebSocket
  wrapper in `config/asgi.py` go.

Accepted residual risks:

- The migration only sees the database session store (the configured
  default); a session in another store is caught by the runtime guard instead,
  which stays until the removal condition above.
- Retiring the sessions does not revoke what they created. Before this change
  the Django admin and the account credential endpoints never checked the
  markers, so an agent session could create persistent credentials (API
  tokens, crop-library tokens) or make admin changes as its superuser; this
  predates #1191. `DeleteModel` drops `farm_agentlogintoken`, the only record
  of which links were used (`used_at`, `used_by_ip`). The deploy step in the
  `CHANGELOG.md` entry for #1191 exports that record before `farm.0224` runs
  and, if any link was used, audits the credentials those superusers created
  from then on; nothing more is needed when no row has `used_at` set or the
  login was never enabled in production.

### 2026-12-27 — 365-day lifetime for prepare-only API tokens and expiry reminders (#3161)

Extends the lifetime of `library_prepare_changes` tokens from seven days to the
general project API token maximum (`MAX_TOKEN_LIFETIME_DAYS`, 365 whole days),
with 90 days preselected in the account settings form. `library_direct_edit`
stays at `LIBRARY_DIRECT_EDIT_MAX_LIFETIME_DAYS` (7 whole days) for superusers
and for moderators' legacy tokens created under #2761; no existing token gains
rights or a longer lifetime.

- **Both checks enforce the token's own limit.** Creation
  (`_validate_library_entry_editor`) and every request
  (`prepares_library_changes()` through
  `_has_bounded_direct_edit_lifetime(max_days=...)`) check 365 days for
  prepare-only tokens and 7 days when `library_direct_edit` is set (so even if
  both flags existed in the database, the stricter 7-day limit wins).
- **Unchanged boundaries.** An expiry date stays required. Active owner, live
  moderator role, `write`/`delete` scope, session-only confirmation and the
  200 open prepared changes per account all remain unchanged.
- **Expiry reminder without secrets.** The daily `cleanup_history` command
  creates one `api_token_expiring` in-app notification seven days before
  `expires_at` for any active, unrevoked project API token whose total lifetime
  exceeds seven whole days (`expiry_reminder_sent_at` ensures at-most-once
  delivery). Neither the notification nor its context or logs ever carry the
  token value, its hash or its prefix. No emails are sent.

Accepted residual risks:

- A stolen moderator prepare token can now fill packages (still up to 200 open
  prepared changes per account) for up to 365 days instead of 7, until it
  expires, is revoked or the owner loses the role. It still has no live effect
  on the crop library: nothing applies until a moderator confirms it in a
  browser session, and other moderators are notified of every package.

### 2026-12-22 — Moderator tokens prepare library changes, confirmed in the app (#2931)

Supersedes the live writes of the #2761 decision below. A moderator's token
never writes the crop library live. With `library_prepare_changes` (moderators
and superusers) or a moderator's legacy `library_direct_edit` it only
**prepares** entry edits and crop species corrections in a package
(`PublicCropChangePackage`); a moderator confirms them in the app. Only a
superuser's `library_direct_edit` token without the prepare option still writes
live (#1650, unchanged).

- **Same gate as before, checked on every request**
  (`ProjectApiToken.prepares_library_changes()`): an active owner who is still
  a moderator (or superuser), a `write` or `delete` scope and an expiry less
  than 8 days after the token's creation. Losing the role stops preparing on
  the next request; the token then behaves like an ordinary one. The two
  options exclude each other at creation (`400`), and direct edits are
  superuser-only.
- **Confirmation is session-only.** The package list, the discard action and
  the bulk approval (with `complete_package`) refuse every API token and MCP
  connection (`403 session_required` or the #2394 token refusal) and require
  a live moderator session; any moderator may confirm, the preparer included
  (no second moderator is required, per the owner decision). Discarding is
  limited to the preparer. `complete_package` is bound to its batch: every
  item must be a change of that package (`400 complete_package_mismatch`),
  and a package closes only once none of its changes waits, so a change the
  token sent during the review stays open and signalled. Closing runs after
  the decision commits and a re-signal follows an undone or reopened
  rejection; no lock order between entry, proposal and package can invert.
- **Nothing a token sends bypasses a decision.** Protected, reviewed and
  curated values are queued instead of refused and are bulk-blocked, so each
  needs a moderator's decision of its own; so does a species correction that
  also changes the variety. Review and protection status cannot be changed
  through a token. A prepared species correction is validated with the
  preparer's rights and applied with the confirming moderator's rights through
  `relink_public_crop_species`, after a base check under row locks.
- **Records.** The confirmed version names the confirmer as author and keeps
  the token prefix and the preparer (`prepared_by`), both shown to moderators
  only. Packages keep the token name and prefix after the token is deleted.
- **Volume.** 200 open prepared changes per account (separate from the 20
  ordinary pending contributions) and the per-user `library_write` throttle.
  One notification per package, none for the preparer.

Accepted residual risks:

- A stolen moderator token can fill a package (up to 200 changes) until it
  expires, is revoked or the owner loses the role. Nothing goes live until a
  moderator confirms it in the app, where every change is shown with old and
  new values; the preparer cannot be notified of their own package, so other
  moderators learn of it from the package notification.
- The preparer may confirm their own package. This is the owner's decision
  of 2026-12-22 (a mandatory second moderator is out of scope); the version
  history names the token, the preparer and the confirmer.
- A moderator's legacy `library_direct_edit` token without the prepare option
  writes live again if its owner later becomes a superuser, because it then
  meets the unchanged superuser rule (#1650). Granting superuser status is a
  deliberate platform-admin act; the token keeps its 8-day expiry and can be
  revoked.
- The 200-change limit is counted without a lock, so concurrent requests of
  one account can exceed it by a few changes; the per-user `library_write`
  throttle bounds the overshoot, and nothing goes live without confirmation.

### 2026-12-21 — Crop species change drafts through moderator direct-edit tokens (#2762)

A moderator's direct-edit token (see the #2761 decision below) also reaches
the crop species changes of the library
(`/api/public-crops/species-changes/`), with the same live checks on every
request (`edits_library_entries_directly()` in the token permission, the
moderator permission of the view, and the moderator check of the service):

- It may list and read drafts, create them, change (`PATCH`) and map
  (`entries`) the drafts its owner created, and read the preview, with the rules and error codes of the
  app (`api_token_library_editor_actions`; MCP tools
  `list_/get_/create_/update_crop_species_change`,
  `map_crop_species_change_entries`, `preview_crop_species_change`, all
  `library_direct_edit`).
- Token draft writes (create, `PATCH`, `entries`) count against the per-user
  `library_write` limit, like the token's entry edits; a superuser's
  direct-edit token draws on its per-token `library_admin_token_write` limit
  instead (#1650). Reads and browser moderation do not count.
- `commit`, `revert` and `cancel` answer 403 to every token and have no MCP
  tool. Only a commit changes the library and the projects, so a stolen token
  can at most prepare a draft that a moderator then commits in the app after
  seeing the preview there.
- The preview shows, as in the app, draft and unpublished entries' labels.
  For the crops in other projects that a commit would touch, the token
  response carries only their ids (`crop_id`, `project_id`,
  `crop_species_id`) and the names of the inherited fields that would change:
  the project name, the crop's local name (`display_name`) and every old and
  new value stay out, because the token has no read access to other projects'
  planning data. Member emails are never part of it. Drafts
  record the owner as `created_by`, without the token prefix, and draft edits
  record no editor. A token therefore changes only drafts its owner created;
  another moderator's draft answers `403 species_change_not_own_draft` and is
  edited in the app. A draft changes nothing, and the commit is attributed to
  the moderator who commits it.

Successor pointers of withdrawn entries (`replaced_by`) are added to the
structured 404 of `GET /api/public-crops/<id>/` for every signed-in browser
user, not only the entry's contributor and moderators. The pointer names only
the change type and date, the published output crop species (proposed ones
are left out, and without any published one there is no pointer) and their
published general entries, all of which are public; it reveals only that the id was a library
entry a committed change withdrew. Other unavailable entries keep the
contributor/moderator rule, and ordinary API tokens keep the plain 404.

Accepted residual risks:

- A stolen moderator token can create drafts and edit and map its owner's
  drafts, until it expires or is revoked or the owner loses the role.
  A draft has no effect until a moderator commits it in the app, and the
  preview then shows exactly what the commit would do.
- Through the preview the token learns which crops of other projects are
  linked to the affected entries and which inherited fields of theirs a commit
  would change (ids and field names, no values or names).

### 2026-12-21 — Direct-edit API tokens for crop-library moderators (#2761)

*Superseded by the #2931 decision above before release: these tokens now
prepare changes instead of writing live.*

`library_direct_edit` on a project API token, until now superuser-only (#1650),
may also be set by a crop-library moderator. The token's library rights are the
intersection of the opt-in and the owner's live role, checked on every request
(`ProjectApiToken.edits_library_entries_directly()`): an active owner who is
still a moderator, a `write` or `delete` scope, and an expiry less than 8 days
after the token's creation (creation accepts at most seven whole days ahead,
i.e. up to 7 days 23:59). Token creation refuses the flag without such an
expiry for everyone, superusers included; superuser tokens created before keep
their behaviour (`edits_library_directly()`, unchanged).

A moderator's token reaches only the library entry editor
(`api_token_library_editor_actions`), with the owner's browser rights:

- `PUT`/`PATCH` on an entry write live once the owner's own browser edit would
  (established trust); `base_version` is required. Variety changes stay
  admin-only (`public_crop_identity_admin_required`). Field groups that are
  protected, reviewed or curated (directly or inherited from the species
  entry) and `field_provenance` curation changes are refused through the
  token, stricter than the browser, so reviewed and curated values change only
  in the app.
- `relink-species` corrects the crop species only, `versions` reads history.
- Project-crop sync and publishing, removed entries, the moderator view of
  unpublished entries, decisions on proposals, removing or restoring entries
  and species approval stay unavailable, as for an ordinary token. The writes
  count against the per-user `library_write` limit. Exception since #2762: the
  crop species change preview (see the decision above) shows such a token the
  ids and labels of draft entries of the species it changes.

Every revision written through a project API token records the token's
non-secret display prefix (`origin_api_token_prefix`), shown only to
moderators because it would otherwise link anonymous edits across entries.
Every live entry edit through a direct-edit token is also recorded as an
unseen live contribution, so another moderator sees it in the
live-contributions feed and can revert it.

Accepted residual risks:

- A stolen moderator token can change unreviewed, unprotected values of
  published entries and their crop species until the end of the seventh day
  after its creation, or until it is revoked or the owner loses the role. Each
  change is versioned with the token prefix, listed for a second look and
  revertible; the variety and protected, reviewed or curated values are out of
  its reach.
- Species corrections, and a superuser token's provenance-only changes, are
  not listed in the live-contributions feed; they appear in the entry's
  version history with the token prefix (and the correction note in its relink
  record).

### 2026-12-21 — Suggested moderation decisions with read scope (#2751)

The suggestion write `PUT /api/public-crops/moderation-queue/<id>/suggestion/`
(MCP tool `suggest_moderation_decision`) is a deliberate exception to "a
`read`-scope token or connection writes nothing": project API tokens and MCP
OAuth connections may call it with `read` scope. It is gated on every request
by three conditions together, not by the project scope:

- the `library_moderation_suggest` opt-in of the token or connection,
- the `library_moderation_read` opt-in it depends on (consent, the connection
  edit and token creation refuse the second without the first), and
- a live check that the user behind it is still an active moderator.

The write only stores or replaces the one suggestion of a pending contribution.
It changes no proposal, library entry, status, notification or bulk-approval
eligibility, and decisions (approve, reject, merge) stay session-only.
Browser sessions cannot store suggestions. Every write is audit-logged
(`moderation_suggestion_stored`) and counts against the per-user write limits.
Details: [mcp.md](mcp.md#suggested-moderation-decisions-2751).

Accepted residual risks:

- AI text is untrusted. It is stored and rendered as plain text within length
  limits. Source links are kept only as http(s) URLs without credentials and
  with a public host (no loopback, private-network or `localhost` names; no DNS
  lookup), checked in both `is_http_url` and the frontend's `isPublicHttpUrl`.
  They open with `rel="nofollow ugc noopener noreferrer"`. A public host can
  still serve misleading content; the moderator decides.
- A compromised connection with both opt-ins can replace suggestions on any
  pending contribution until the moderator revokes it. Each replacement is
  audited. "Use suggestion" only fills the form after re-checking the current
  state, and the evaluation compares a decision only with the suggestion the
  moderator saw.

### 2026-12-18 — Client ID metadata documents for MCP OAuth (#2748)

For the Claude connector directory, the MCP authorization server accepts an
https URL as `client_id` and fetches the client's metadata document from it
instead of requiring dynamic registration, which would put every Claude user
behind one per-IP registration limit. The fetch is an outbound request to a URL
an anonymous caller chooses, so it is guarded as described in
[mcp.md](mcp.md#client-identification-metadata-documents-and-registration-2748):
default https port, DNS names only, every resolved address public, the
connection pinned to the checked address with TLS verified against the host
name, no redirects, proxies or compression, a 5 KiB limit, one 5 s wall-clock
deadline for DNS, connect, TLS, headers and body (enforced by a watchdog that
shuts the socket down), at most four concurrent fetches per process, a cache,
and a per-IP budget for cache misses. Validation writes nothing; the client row is stored on
a signed-in user's approval. A loopback redirect matches on any port (RFC 8252),
for every client. The token endpoint limit rose from 60 to 300 requests per
minute per IP, because Claude's code exchanges and refreshes share Anthropic's
egress range; registration stays at 20 per hour per IP.

Accepted residual risks:

- The server can be made to send small GET requests to public https hosts of an
  anonymous caller's choice, at most 30 cache misses per hour per caller address.
  The response is never returned to the caller beyond a generic error.
- A metadata document's `client_name` is self-asserted. The consent page names
  the verified host of the `client_id` URL, and non-loopback redirect URIs must
  share that host's origin, so a document cannot send a code to another site.
- Any local process can listen on a loopback port and receive a code for a
  loopback client; PKCE `S256` keeps the code useless without the verifier, as
  RFC 8252 intends.
- A token-endpoint flood from one address now reaches five requests per second.
  Each is one indexed lookup of a 256-bit secret (codes are single-use and a
  replay revokes the grant), so the limit is about load, not brute force; a
  higher volume is left to the reverse proxy and Cloudflare in front of the
  application.
- Slow metadata hosts can keep up to four workers per process busy for up to
  5 s each; further cache misses get `429` meanwhile, which can briefly delay a
  new client's first sign-in during such an attack. Cached clients are not
  affected. A DNS lookup that hangs keeps a resolver thread (at most four) until
  the system resolver gives up.

### 2026-12-13 — Automatic Gemini review as a third model family

The owner decided to add Gemini as a third reviewer, started by the coordinator
through the `gemini-review` label only when Gemini is next in the review order
(not on every push), with Gemini 4 Hydrogen as the default model and no way to
dismiss findings. Two options were
compared: the Jules API and the official `google-github-actions/run-gemini-cli`
action. Jules is excluded: its API is an alpha, and Google announced on
2026-10-29 that Jules becomes read-only after 2026-11-11 and shuts down on
2026-12-31. The action's authentication (a Gemini API key, or Vertex AI through
Workload Identity Federation) is used, but not its agent runtime: the action
always starts Gemini CLI with `--yolo`, which auto-approves every tool call,
installs the CLI from npm at run time and sends the response through a
heredoc step output. A tool-less `generateContent` call with a response schema
gives the model no way to act, and its answer is validated deterministically
([Automatic Gemini review](#automatic-gemini-review)). The existing routes are
unchanged; a Gemini clean result is one more independent route, and its security
findings block like Antigravity and signed Codex findings do.

Accepted residual risks:

- PR content can still try to talk the model into a clean answer. The model has
  no tools and no secret in its context, and the nonce, exact head/scope and
  schema checks reject prepared or malformed answers, but a persuaded model can
  give a wrong clean verdict. This is the same exposure as every model reviewer;
  the prompt tells Gemini to report such attempts as security findings.
- A same-repository PR that edits `gemini-pr.yml` runs that edit with the
  secret, as with every `pull_request` workflow. The gate ignores Gemini
  evidence from such PRs; a leaked key is revoked in Google AI Studio.
- A security finding the owner considers a false positive blocks the head; the
  fix is a new head and a new review, as for Antigravity findings.
- The PR title, description, patches and changed files go to the Gemini API.
  The repository is public; on the free tier, Google may use the data to
  improve its products (Gemini API terms).
- A Gemini review still running when another route completes does not hold the
  gate; findings it publishes later block the next evaluation of that head.

### 2026-12-13 — Continue while any provider has allowance

The owner decided that queue work continues as long as any review provider has
allowance, without manual steps by the owner. The second code review and the
security evidence follow the
[Review fallback order](work-execution-queue.md#review-fallback-order): another
provider with allowance first, then a fresh session of the implementer's own
provider. Antigravity is optional and never blocks; a result the owner posts
anyway still counts. The security gate gained one
evidence type, the
[owner-reported Antigravity security review](#owner-reported-antigravity-security-review);
all existing routes (Claude CI, native Codex, signed local Codex, manual
approval, triage skip) are unchanged.

Accepted residual risks:

- A same-provider review shares the implementer's model family and its blind
  spots. It is accepted as the last fallback only, in a fresh session; the
  authoring session's own review never counts.
- The owner-reported route trusts the owner's GitHub account like the existing
  manual approval does. Agents post with the owner's token; the format checks
  separate requests from reports but cannot prove who typed a comment.
- The gate does not know the implementer and does not enforce the order; the
  order is a coordinator rule.

### 2026-12-04 — Task-input verifier workflow for Claude cloud sessions (#2070)

The Claude Code cloud proxy refuses GitHub GraphQL, so those sessions cannot run
`agent_task_context.cjs`. The owner approved running the reader in GitHub
Actions instead. `.github/workflows/agent-task-context.yml` is dispatch-only,
runs only on main and executes the unchanged reader with the run's
`GITHUB_TOKEN`, limited to `contents`, `issues` and `pull-requests: read`; it
uses no secret or personal token. Trust rests on GitHub's run metadata, not on
who dispatched the run: `agent_task_context_verifier.cjs` accepts a result only
from the first attempt of that workflow path on main at exactly the commit of
its own current-main checkout, with one successful job, a matching random
request ID, task number, run ID and workflow commit, and a task not updated
since the read. The result travels base64-encoded with a SHA-256 in the job log,
so task text can neither issue workflow commands nor forge result lines. The
logs of this public repository are public, like the task text they carry.

Artifacts were not used because the cloud proxy refuses their storage host; job
logs are served. The session itself sends no GraphQL request, so no proxy rule
is bypassed. Anyone with write access can dispatch the workflow or delete its
logs; that only causes rejections or unavailability. A compromise of the runner,
GitHub or main is outside this boundary, as it is for the reader. Using the
client remains an agent instruction like the reader, not a sandbox. Whether the
run's token may read the owner's repository permission is confirmed by the
first run after merge; if GitHub denies it, the verifier fails closed and a
narrower credential needs a separate owner decision.

### 2026-12-03 — Scoped npm overrides for `glob` and `minimatch` (#1219)

Two frontend build-tool parents pin vulnerable versions, and neither has a
compatible upstream release that fixes it. `frontend/package.json` therefore
overrides only the affected child of each:

- `workbox-build` (7.4.1, the latest release, via `vite-plugin-pwa` 2.0.0)
  requires `glob` `^11.0.1`, affected by GHSA-3g3m-2fjr-6pw4. It gets
  `glob` `^14.0.7`; workbox calls only `globSync` with `cwd`, `follow` and
  `ignore`, which glob 14 keeps. This version also brings a `minimatch` 11
  that the two `minimatch` advisories do not affect, which `glob` 13.0.7
  would not.
- `@stryker-mutator/core` (10.1.1, the latest release) requires `minimatch`
  `~10.2.4`, affected by GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4. It gets
  `minimatch` `^11.0.10`; Stryker uses only `minimatch()` and
  `new Minimatch(...)`.

The `minimatch` 5 copy under `ejs` › `jake` › `filelist` is below both
advisory ranges and stays as it is. `npm audit fix --force` would downgrade
`vite-plugin-pwa` and `@stryker-mutator/core` instead, so it is not used.
Remove each override once a release of its parent allows a patched version:
check the `glob` and `minimatch` ranges of new `workbox-build` and
`@stryker-mutator/core` releases.

### 2026-11-15 — Automatic native Codex completion

The owner explicitly removed mandatory human confirmation of completed native
Codex Security Reviews. Use GitHub-authenticated provider evidence for the exact
current PR/head as specified above; no per-PR attestation or reaction is needed.
This deliberately trusts the pinned Codex app's public clean-result statement,
not agent-authored text or access to the private report. Required CI, fresh
independent review, finding remediation and immutable-base policy loading stay
in place. This policy change must itself pass the existing base policy before
it can govern later runs; it does not self-certify its own merge. Manual and
signed-local contingencies remain available when native evidence cannot verify.


Durable security decisions that outlive a single PR: accepted risks,
deliberate exceptions and recurring patterns reviewers should know about.
Per-PR review results do not belong here; they live in the PR's review
comment. Add an entry with the date, the decision, the reason and the
PR or issue that made it. Reviewers must not re-report an accepted risk or
deliberate exception listed here.

### 2026-11-14 — Isolated passive ZAP rollout (#1071)

The owner requested anonymous passive baseline coverage with advisory initial
findings and failing infrastructure/required-coverage checks. Runtime targets
and scanner share a network-less Docker namespace; no deployed target, active
scan or authentication is authorized. CI transport annotations suppress no
rules and establish no production exception. Introducing regression-blocking
rules or active/authenticated coverage needs a separately agreed policy.
This complements, without changing, the independent security completion gate.
See [the scan contract and initial evidence](#zap-passive-baseline-1071).

### 2026-11-14 — Owner-authorized agent inputs and local fixture handoff

The owner requested task-input filtering while retaining automatic sequential
merges. Task authorization is bound to GitHub user ID `159707412` / `stipsitzm`,
including the last editor and current write permission. Outside implementation
comments are excluded by `agent_task_context.cjs`; interactive clients must use
that reader from trusted main. This is enforced in the optional controller but
remains an instruction for general-purpose interactive clients. Reviewer evidence
is untrusted context; signed receipts and scanner provenance retain independent
verification. No signing keys, verifier policy or review exemptions are changed.

Queue #1058 was locked to external comments. Enforcing classic branch protection
for admins was inspected and deferred: `release.yml` currently uses `RELEASE_PAT`
to push semantic-release version commits directly to main. Enabling enforcement
without first moving those commits through checked release PRs would break the
existing release pipeline. The original setting remains; required CI/review and
automatic merging remain enabled. This residual admin/token bypass risk is not
claimed fixed. Refactoring releases and separating automation credentials is a
prerequisite for closing it, outside this bounded input/fixture change.

Local fixtures require explicit opt-in, exact database target confirmation and
transactional isolated projects. Loopback checks do not establish that a local
port is not forwarding production; the local executor must verify that boundary.

### 2026-11-14 — Replace release main pushes with checked version PRs

The owner authorized replacing direct semantic-release main pushes with a
version PR, checked automatic squash merge and publication at that exact merge
commit. This resolves the release dependency described above: enable admin
enforcement during rollout once the new version PR path is operating, without
changing required checks, review policy or auto-merge. The old exception is no
longer needed by the release flow. The publisher receives only an ephemeral
contents-write/checks-read/PR-read token; the PAT is confined to trusted main
verification reads and release-branch/PR preparation. Its remaining repository
administration powers are not claimed revoked. Workflow outputs come only from
the trusted main verification job, never PR artifacts. Publication revalidates
the candidate and latest app-bound checks, refuses tag conflicts and does not
write main. See `docs/releases.md` for rollout and recovery.

### 2026-11-05 — Verify forwarding chains before using client IPs (#880)

The operator selected chain validation for Cloudflare → Uberspace → Django.
Trust exact immediate peers separately from upstream proxy CIDRs, walk XFF
right-to-left, and stop at the first untrusted hop. All IP abuse controls use
the resulting REMOTE_ADDR; DRF does not independently trust XFF. Single-value
client-IP headers are not evidence of an upstream proxy. Missing or ambiguous
chains retain the peer. This permits direct-origin access with its real caller
identity; restricting origin access is separate infrastructure work. Trusted
ranges require operator maintenance and are empty by default. See
[account-trust-levels.md](account-trust-levels.md#client-ips-behind-reverse-proxies)
for the provider append contract, parser behavior and rollout checks.
