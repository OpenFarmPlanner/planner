# Refactoring

- Trace a real change, defect or divergent domain decision across callers and
  history. Identify code that must change together, duplicate rules that have
  drifted, or a boundary with conflicting responsibilities.
- Look for reasons the implementations differ: permissions, persisted formats,
  public inputs, effects, error handling and timing. A large, cohesive module
  can be the simplest owner of a behavior. File length supplies no issue.
- Compare the cost of leaving the code alone with the smallest improvement.
  State who owns the rule, which callers keep which observable behavior, the
  regression check for each and any compatibility rollout. Avoid proposing a
  rewrite on style grounds. Record test deletion as a separately verifiable
  change with concrete remaining protection.
