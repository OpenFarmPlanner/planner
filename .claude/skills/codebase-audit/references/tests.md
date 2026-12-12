# Test strength

- Name the user-visible or contract behavior, its entry points, inputs and
  observables. Find tests by usage and workflow as well as filename, including
  integration and browser coverage. Check fixtures, pending/error states and
  mocks that return exactly what the assertion expects.
- Run the smallest relevant existing test as a baseline. Where useful, use the
  [coverage campaign's measurement steps](../../test-coverage-campaign/SKILL.md)
  on a disposable checkout: alter one observable behavior and see which
  assertion catches it. Record the command and result. An invalid mutation,
  unavailable environment or an unchanged path supplies no test-strength evidence.
  In an audit, stop at the assessment, before writing or shipping tests.
- For duplication or removal, name the test to retain and the exact behavior,
  boundary and failure it still detects. Compare roles, real dependencies,
  browser/projects, timing and failure paths. Equal line coverage alone does
  not establish equivalence. For flakiness, inspect failure evidence and sample
  against a pinned baseline before attributing a cause.
- Describe the missing protection, cost or risk and a precise verification
  criterion. Treat a family of failures with one cause as one candidate.
