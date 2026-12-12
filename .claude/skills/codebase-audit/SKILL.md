---
name: codebase-audit
description: On explicit owner invocation, inspect a repository revision for actionable test, refactoring, cleanup or CI improvements. Verify candidates, deduplicate against tracked work, and capture and queue confirmed issues. Use report-only for a read-only review.
disable-model-invocation: true
---

# Codebase audit

An explicit owner request to run this skill commissions the audit and, by
default, issue capture and queueing. Apply this boundary in every client.
A question about the skill authorizes discussion only. `report-only` allows
inspection and reporting with zero GitHub writes, including queue maintenance.
Claude's frontmatter controls invocation in Claude Code only.

Choose the requested profile and optional path or module scope. Examples:

```text
/codebase-audit tests queue=top
/codebase-audit refactoring queue=top
/codebase-audit all queue=top
/codebase-audit refactoring report-only
/codebase-audit tests frontend/src/crops report-only
```

## Inspect the revision

1. Read the project instructions, [technical index](../../../docs/index.md),
   relevant architecture, testing docs, prior audit reports and accepted
   decisions. Pin the inspected Git SHA. Identify the workflow or boundary
   at risk and the callers and tests that exercise it. On a repeat audit,
   start with the diff since the previous reviewed SHA and affected dependencies.
2. Load only the requested checklists: [tests](references/tests.md),
   [refactoring](references/refactoring.md), [cleanup](references/cleanup.md),
   [CI](references/ci.md). For `all`, inventory the requested scope across
   all four, then investigate the candidates with material impact. Record
   which parts received detailed review, a sample, or no review.
   Future performance, consistency/robustness or documentation/agent-instruction
   profiles can add a checklist here using the same verification and capture steps.
3. Counter-check every candidate against intended behavior, callers (including
   external consumers), existing assertions, accepted exceptions, open and
   closed issues, and in-flight PRs. Compare likely benefit with change risk.
   Seek an independent check of substantial or uncertain candidates when available.
   An inconclusive check remains a hypothesis. Record intentional behavior and
   low-benefit changes separately. A review can finish with zero actionable findings.
4. For each confirmed finding, retain the SHA, scope and file/line evidence,
   observed behavior or reproduction, impact, smallest proposed change,
   effort/risk, behavior to preserve, verification and related work. Identify
   assumptions and environment limits. Use disposable fixtures or worktrees
   for targeted diagnostics. Leave the application, tests and CI unchanged.

## Capture findings

Use [issue-and-queue](../issue-and-queue/SKILL.md) for trusted task input,
issue/PR deduplication, English issue text, P0–P3, parent selection and native
link verification. Reuse a matching open issue and add only new evidence. An
existing fix or covering PR can resolve the candidate. Group related symptoms
under one actionable change.
Keep test removal independently reviewable from structural refactoring.
Use `needs-decision` only for a concrete unresolved question.

In normal capture mode the authorized coordinator performs the serialized
GitHub writes without per-finding confirmation. Delegates deliver evidence to
that coordinator. An audit does not take over an active queue. Without a queue
position, retain existing rows and append absent ones in dependency order.
`queue=top` explicitly moves or inserts the relevant rows at the top, with
prerequisites before dependents. Preserve each entire moved row including
acceptance and test hints, unrelated rows and their order, PR gates and active
assignments. Re-read immediately before writing, apply the delta to the latest
body and verify the live result. After an uncertain issue or queue write,
read back and deduplicate before retrying. If an intervening edit cannot be
reconciled, leave it pending. Report missing access, failed writes or a full
epic with the actual issue/parent/queue state.

Use the [private handoff](../../../CLAUDE.md#private-security-findings) for
sensitive evidence. If safe delivery or redacted tracking is unavailable,
record the pending action privately. Specialist security or browser QA work
requires its own commission. Ordinary [QA refresh](../qa-refresh/SKILL.md) retains its own
authorization for queue edits.

## Report and stop

Give the owner a short German report with the reviewed revision, profile,
checked/sampled/unreviewed scope, confirmed findings, hypotheses and
decisions. Link created or reused issues and PRs. Give the priority, verified
queue order and outstanding parent, access or decision dependencies. Preserve the reviewed
revision and scope in the existing audit report or commissioned task report
for the next run (see the [prior coverage audit](../../../docs/test-coverage-audit-2026-11-23.md)).
Keep one tracking location. End after reporting or capture. An audit never
starts implementation workers, opens implementation PRs, changes gates,
deploys or enables a metered model API.

For an offline rehearsal, use the [synthetic evaluation](evaluations/case.md).
