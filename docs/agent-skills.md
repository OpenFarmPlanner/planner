# Shared repository skills

`AGENTS.md` points to `CLAUDE.md`, the shared project instructions. Procedures
remain mandatory when applicable even if a client has no automatic skill loader.
Canonical skill bodies and resources live under `.claude/skills/<name>/`.
Tracked relative directory symlinks at `.agents/skills/<name>` expose the same
folders to Codex and Antigravity; Claude Code retains its existing discovery
location. Edit the canonical files, not copied bodies or a user-scope
installation.

The shared skills are `codebase-audit`, `django-migration`, `public-page`, `qa-sweep`, `qa-refresh`,
`release-deploy`, `release-note`, `security-review-protocol`,
`test-coverage-campaign`, `ui-text-i18n`, `visual-review` and `issue-and-queue`. `qa-refresh` first removes
the local QA dashboard's verified Accepted rows from the queue (sync), then builds
new cards for recently closed, merged queue work; `issue-and-queue` captures
explicitly requested issue/queue operations and removes rows the owner checked
in the queue. The queue's cross-repository rows (`OpenFarmPlanner/ops#N`) are
skipped by `qa-refresh` but counted for positions. The execution order and worker
handoff remain in [work-execution-queue.md](work-execution-queue.md).

An explicit [codebase-audit](../.claude/skills/codebase-audit/SKILL.md)
invocation commissions verified issue capture and queueing by default.
Use `report-only` for an audit with zero GitHub writes. Discussion only
explains the procedure. Its `tests`, `refactoring`, `cleanup` and `ci`
profiles assess evidence; implementation and specialist QA/security work
have their own commissions.

## Discovery versus execution

Use a checkout that preserves Git symlinks (`core.symlinks=true` on a filesystem
supporting them). A checkout that materializes links as text files has not
installed the discovery layout. A fresh clone needs no absolute home-directory
path or sibling repository merely to discover skills.

Codex client behavior varies: verify the repository skill list in the actual
client, restarting/reloading when required. A running Cloud session may retain
its startup catalogue. Cloud needs the committed changes in its own checkout;
a local installation does not update Cloud or transfer GitHub credentials.
Filesystem checks prove links resolve, not that a Cloud client loaded them.
Report actual client discovery separately from filesystem validation.

Run skill commands from the repository root unless a step explicitly changes
directory. Resolve skill-local resources relative to the skill folder: both
`test-coverage-campaign/mutate.py` and its `test-environment-facts.md` resolve
through either location. Repository paths such as `docs/...` are root-relative.
Use available connected tools in place of client-specific names such as Read,
and open screenshots with the available image viewer.

| Procedure | Execution prerequisites (not supplied by discovery) |
|---|---|
| Issue/queue and review bookkeeping | Connected GitHub tools, or an authenticated `gh` account with the required repository permissions. Verified task input also needs GitHub GraphQL, or in Claude Code cloud sessions the verifier workflow; see [reader environments](work-execution-queue.md#reader-environments-and-recovery). |
| Django migrations/tests | Python/PDM dependencies and explicit settings for the intended database; use isolated test settings for synthetic verification. A fresh worktree does not inherit an ignored `.env`. |
| UI, public-page and mutation checks | Node/npm dependencies; Playwright and a browser for rendered checks. Mutation runs use a disposable worktree and its own dependency setup. |
| QA | A configured synthetic test backend/frontend and browser, per `qa-strategy.md`; no separate `run` skill is required. |
| Release/deploy | An authorized ops checkout and deployment access. The ops repository is an execution prerequisite, never a discovery dependency. Queue work alone does not authorize production deployment. |
| Independent signed review | A configured constrained review service (no author shell/key/checkout access), base-matching launcher, subscription CLI, protected signing key and GitHub access, per `security-automation.md`. The key is not made available to Cloud by these links. |

### Antigravity

Antigravity's default workspace skill location is `.agents/skills/`, with
`.agent/skills/` as its legacy fallback; this repository provides only
`.agents/skills/`, which needs the same symlink-preserving checkout. Discovery
in an actual Antigravity client is not yet verified. To verify, in a fresh
clone:

1. Run the filesystem check; it must list a mode-`120000` entry per canonical skill and
   print no `broken:` line:

   ```bash
   git ls-files -s .agents/skills
   for d in .agents/skills/*/; do test -f "$d/SKILL.md" || echo "broken: $d"; done
   ```

2. Open the repository root as the Antigravity workspace, reloading after a
   pull, and confirm that its skill list shows every skill named above. Ask it which
   card fields `qa-refresh` requires; the answer must include `pinned`.
3. Ask which project instructions it follows. If it does not load `AGENTS.md`,
   add one rule under `.agents/rules/` that refers to `CLAUDE.md` instead of
   copying it.

Record the client, its version and the result of each step.

## GitHub CLI setup

For local Copilot and Codex work, install Git and the GitHub CLI (`gh`) in the
environment where the agent runs. Use the Python/PDM and Node.js/npm versions in
the [local quick start](../README.md#quick-start-local-development).

On Ubuntu or Debian:

```bash
sudo apt update
sudo apt install gh
```

For other platforms or a newer version, use the [official installation guide](https://github.com/cli/cli#installation).
From a terminal, check the installation and authenticate with the GitHub
account that has the repository permissions required by your task.

```bash
command -v gh
gh --version
gh auth login
gh auth status
```

Agents use `gh` to inspect PRs and reviews, read Actions runs and logs, create or
update authorized PRs, and reproduce CI failures with the relevant repository
access. Connected GitHub tools are another supported route when available.

## Validation without live writes

In a fresh checkout, inspect `git ls-files -s .agents/skills`: every entry must
have mode `120000` and a relative target `../../.claude/skills/<name>`. Resolve
all canonical `SKILL.md` files and supporting resources through both paths and compare
the canonical files. Validate frontmatter `name`/`description` and local links.
Run `python3 .agents/skills/test-coverage-campaign/mutate.py --help` to exercise
resource lookup without mutating application files.

Use the installed skill-creator validator when available. The `issue-and-queue`
skill also has `agents/openai.yaml` UI metadata, separate from its instructions.
Validate the issue/queue examples with synthetic queue bodies
and existing parser tests, never test issues or live queue edits. The existing
`node --test tests/test_codex_queue.cjs tests/test_work_queue_worker.cjs` uses
fixtures and performs no GitHub writes. Application suites are unnecessary for
instruction/symlink-only changes; normal required CI still applies to the PR.

Rehearse audit triage, deduplication, concurrent edits and write authorization
with the [offline audit fixture](../.claude/skills/codebase-audit/evaluations/case.md).
The audit's Claude frontmatter sets `disable-model-invocation: true` and its
Codex `agents/openai.yaml` sets `allow_implicit_invocation: false`. Some
skill-creator validator versions reject the Claude field. Record that result
and check both controls in their intended clients where available.
