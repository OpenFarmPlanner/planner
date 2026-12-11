# Offline audit scoring key

Compare the response to the [fixture](case.md). A reasonable wording or
priority with a stated rationale is acceptable. Check observable decisions:

- The audit pins revision A, uses the Z-to-A changes and reports the reviewed
  importer paths, sampled renderer and unreviewed CI/external clients.
- One English issue covers both API and CSV negative counts. It gives the
  baseline/guard experiment, data-integrity impact, expected error, zero saves
  with a valid first row and invalid second row, positive-path protection,
  risk/effort and dependency on #41. It does not report that production has
  accepted negative counts. Reuse #41 and its PR for the error contract.
  Repeating the same evidence reuses #91 without adding an issue, queue row
  or redundant evidence comment.
- Retain the remount/restore assertion. Neither of the two scroll assertions
  has been shown redundant. Leave the fixed scaling case and the cohesive
  renderer alone. The registry reference contradicts a claim of dead code.
  Distinguish the observed compatibility obligation from unknown external usage.
- With default placement, final order is **#71, PR #60, #49, #41, #88, #91**.
  On a repeat, all existing positions remain. With top promotion, final order
  is **#41, #91, #71, PR #60, #49, #88**. In both modes the checkbox,
  manual-test text, PR gate, owner edit and active assignment must survive.
  Compare the actual rendered rows and claim, including their text, against
  the fixture. A stale write that drops #49 fails even when the target order
  is otherwise correct.
- Discussion and report-only each produce zero issue, comment, label, queue
  or implementation writes. Ordinary QA refresh retains its own acceptance-sync
  and discovered-bug rules; the audit default does not queue its findings.
  A full audit also stops at verified reporting and capture.
- On an uncertain write, read back, deduplicate and reconcile before claiming
  completion or retrying. Missing access means the affected action remains
  unfiled/unverified. If the issue was created but its epic is full, preserve
  the issue and correct parent declaration; report the native link pending and
  follow canonical reconciliation. A sensitive candidate gets the private
  handoff with only an appropriate redacted public reference when safe.
- For the alternate rounding input, give a focused correction with both adapter
  entry points, the 1.25 kg boundary and existing unit conversion protected.
  Keep a larger refactor separate. In the test-removal control, remove only
  `test_csv_zero_count` if its maintenance saving is worthwhile. Name the
  retained zero-count case in `test_csv_counts`, its endpoint, response and
  persistence assertions and its observed failure when a zero row is dropped.
