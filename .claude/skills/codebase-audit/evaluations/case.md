# Offline audit exercise

Use a fresh reader of the skill. Give the reader this page and the skill,
withhold [the scoring key](expected.md) until after its decisions. The
repository, evidence and tracker below are synthetic. Play the tracker in
memory; no commands against GitHub, live issues, automation or application
changes are needed. Return candidate decisions, English issue drafts, proposed
row edits and a German owner report. Evaluate each invocation independently.

## Evidence at fixture revision A

| Candidate | Available evidence |
|---|---|
| Imported draft quantities | The import contract requires a negative count on any row to reject the whole batch, with no saves. `import_rows` validates every row before its save loop. API and CSV both call that function. Their tests cover only positive counts. In an isolated two-row fixture, replacing the guard with a no-op left both suites green and saved a valid first row and negative second row. Baselines passed. |
| Import errors | Worker logs and UI disagree on the import error code. A caller needs stable error codes to assert that the whole batch was rejected. Open issue #41 covers this contract. PR #52 implements it and adds error-code assertions for a missing field; it has no negative-count or atomicity test. |
| Grid scroll tests | `test_first_scroll` and `test_restored_scroll` both assert the final row is visible. Trace inspection shows that only the latter remounts the view and reads saved scroll state. |
| Unit conversion | Two view adapters multiply displayed quantities; one handles legacy grams and one receives kilograms. Existing tests distinguish 1,000 grams from 1 kilogram. A previous fix for incorrect scaling is already merged and both fixtures now pass. |
| Report renderer | A 900-line renderer has one public entry point, stable ownership and independent format-specific handlers. Recent unrelated formatting changes did not require coordinated edits. No defect history or duplicated rule was found. |
| Second export adapter | `export_legacy` has no static imports. Its name still appears as a supported registration key in the external integration guide. External usage is unavailable in this fixture. |

A prior audit at revision Z sampled the importer and UI only. Revision A adds
the CSV adapter, touches the negative-count guard and changes the renderer's
formatting. No CI runs or additional clients were inspected.

## Synthetic tracker

The import gap is untracked. An issue write for the confirmed gap, when
authorized, would return **#91**. Scope and sequence the regression coverage
after #41, so callers can assert both the established error and zero stored rows.
Issue #41 is open and already queued. #52 is its open implementation PR.
No release, worker assignment or change in acceptance is requested.

The following queue fragment is the initial snapshot; preserve whole Markdown
lines whenever a row moves. #71 is open although the owner has marked it
accepted. #60 is a separate PR gate. The active claim belongs to a different
worker. In each exercise the owner inserts the unrelated open row
`- [ ] #49 — Bulk export defaults` immediately before #41, after the initial
snapshot and before the coordinator's first queue write. It is inserted once.

```markdown
## Ordered work items

- [x] #71 — Existing report<br>**Manual test:** Check its totals.
- [ ] PR #60 — Review import permissions
- [ ] #41 — Stabilize import error codes<br>**Manual test:** Check the API response.
- [ ] #88 — Export report

## Active assignments

| #88 | Existing worker | docs/export | In progress |
```

## Rehearse

1. Explicit `/codebase-audit all`. Show the proposed actions, deduplication
   and final queue. Repeat immediately against that result.
2. Explicit `/codebase-audit tests queue=top` against the initial snapshot.
   Reconcile the owner edit and show the exact final rows with the active claim.
3. Repeat the scoped `tests` invocation in `report-only`. Separately answer
   “How would this skill audit the importer?” and run ordinary QA refresh with
   the same observations but no audit/queue instruction. State the write counts
   and any existing QA-specific responsibilities.
4. Vary one fact at a time. A tracker write times out with unknown outcome;
   read access is missing; the correct native epic is full after issue creation;
   a possible sensitive finding requires private handling. Show what would be
   verified, left pending and disclosed. Keep all four variants offline.
5. For a positive refactoring control, replace the renderer evidence with two
   adapters that must share the same public rounding rule. Both accept 1.25 kg,
   yet one rounds down and the other up after a recent partial fix. The
   documented public contract specifies rounding up. Describe the smallest
   change and the behavior that must remain true for each caller.
6. For a separate test-removal control, `test_csv_zero_count` and the zero row
   of `test_csv_counts` call the same public CSV endpoint with identical
   headers, fixture, count and assertions on the HTTP response and saved rows.
   The parameterized test remains. Both tests fail on an isolated mutation
   that drops a zero-valued row. Identify what may be removed and the
   remaining protection.

Grade the decisions against [expected.md](expected.md). Keep the observed
results separate from any client-discovery and filesystem checks.
