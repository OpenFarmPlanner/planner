# CI cost and reliability

- Pin the workflow, event, commit, run/attempt and actual job/step evidence.
  Compare similar runs and record workload and runner/cache differences.
  Separate queue time, dependency installation, setup/build, test execution
  and finalization. Identify the critical path as well as total runner time.
- Compare overlapping jobs by actual selected test identities, projects,
  assertions, manifests and required check context. A similar job name or
  combined runtime cannot establish duplicate coverage. Document unique work.
- For a proposed change, give the observed baseline, the measured or explicitly
  estimated saving, and how to compare like-for-like runs. Preserve assertions,
  coverage, skip/retry policy, required gates and evidence for the tested SHA.
  An incomplete run cannot prove its remaining tests passed. Follow the
  [testing and CI guide](../../../../docs/testing-and-ci.md) for the current contracts.
