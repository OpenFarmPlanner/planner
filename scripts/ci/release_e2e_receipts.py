"""Check a risky PR's full release E2E run, counting shard re-runs within that run.

Owner decision 2026-12-23 (#2984): a risky PR may merge when every shard of the
newest manual dispatch of ``release-e2e.yml`` for the PR's exact head passed in
some attempt of that one run, so "Re-run failed jobs" for a flaked shard is
enough. Production evidence stays single-attempt: the workflow is unchanged, its
**Full release E2E result** job still requires all receipts from the current
attempt and stays red after a cross-attempt pass. Such a run therefore never
counts for the ops preflight or the scheduled skip (``release_e2e_gate.py``).

Bindings: the run belongs to this repository and workflow, was dispatched for
the PR head SHA and is the newest dispatch for it. A receipt is an artifact
``release-shard-<k>-attempt-<a>`` of that run and SHA (the shard uploads it only
after ``run_e2e_shard.cjs k/N --verify-full`` passed); the partition is a pure
function of the tree at that SHA, and the shard count of the run's own job
names must equal the one in the workflow of the trusted ``main`` checkout this
script runs from. For each shard the newest receipt counts, and its shard job in
that attempt and every later attempt must have passed: a later failure of the
same shard rejects the run. A shard may have failed in at most one real
execution (one re-run, never rerun-until-green); carried-over copies of a job
keep its start time and runner and are counted once. Reads the GitHub API
through the authenticated ``gh`` CLI; artifact contents are not downloaded
(their storage host may be unreachable). Run it from a trusted checkout of
``main``, never from the PR's tree, which could change this script.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from scripts.ci.release_e2e_gate import (
    PAGE_SIZE,
    REPOSITORY,
    RESULT_JOB,
    SHA,
    WORKFLOW_FILE,
    WORKFLOW_PATH,
)

SHARD_JOB = re.compile(r'Full Chromium \(shard ([1-9][0-9]*)/([1-9][0-9]*)\)')
RECEIPT = re.compile(r'release-shard-([1-9][0-9]*)-attempt-([1-9][0-9]*)')
# The workflow of the checkout this script runs from: trusted main, never the PR's tree.
TRUSTED_WORKFLOW = Path(__file__).resolve().parents[2] / WORKFLOW_PATH
TRUSTED_SHARD_NAME = re.compile(r'name: Full Chromium \(shard \$\{\{ matrix\.shard \}\}/([1-9][0-9]*)\)')
TRUSTED_SHARD_MATRIX = re.compile(r'^ +shard: \[([0-9, ]+)\]$', re.MULTILINE)
# Real failed executions a shard may have in one run: one re-run, never rerun-until-green.
MAX_FAILURES = 1
# Steps of the shard job that must have passed in the attempt that uploaded the receipt.
RECEIPT_STEPS = ('Verify checked-out SHA', 'Run and verify full Playwright partition', 'Upload passing checkout')

Fetch = Callable[[str], Any]
# Shard jobs of a run keyed by (shard, attempt).
ShardJobs = dict[tuple[int, int], dict[str, Any]]


class Rejected(Exception):
    """The run is not risky-PR merge evidence."""


@dataclass
class Verdict:
    run_id: int
    run_attempt: int
    sha: str
    shards: int
    # Shard index -> attempt whose receipt counts.
    sources: dict[int, int] = field(default_factory=dict)
    # Shard index -> attempts in which the shard really ran and did not pass.
    failures: dict[int, list[int]] = field(default_factory=dict)
    single_attempt: bool = False


def _passed(item: dict[str, Any]) -> bool:
    return (item.get('status'), item.get('conclusion')) == ('completed', 'success')


def trusted_shard_count(workflow: Path = TRUSTED_WORKFLOW) -> int:
    """Return the shard count of the trusted checkout's release E2E workflow."""
    text = workflow.read_text(encoding='utf-8')
    names = TRUSTED_SHARD_NAME.findall(text)
    matrices = TRUSTED_SHARD_MATRIX.findall(text)
    if len(names) != 1 or len(matrices) != 1:
        raise ValueError(f'{workflow} has no single shard matrix.')
    count = int(names[0])
    if [int(item) for item in matrices[0].split(',')] != list(range(1, count + 1)):
        raise ValueError(f'{workflow} does not run shards 1 to {count}.')
    return count


def failed_executions(jobs: list[dict[str, Any]]) -> list[int]:
    """Return the attempts in which a shard really ran and did not pass.

    A carried-over job keeps the start time and runner of the execution it
    copies, so the same (started_at, runner_id) is counted once.
    """
    executions: dict[tuple[Any, ...], int] = {}
    for job in sorted(jobs, key=lambda job: job['run_attempt']):
        if job.get('conclusion') in ('success', 'skipped'):
            continue
        started, runner = job.get('started_at'), job.get('runner_id')
        key = (started, runner) if started and runner is not None else ('attempt', job['run_attempt'])
        executions.setdefault(key, job['run_attempt'])
    return sorted(executions.values())


def check_run(run: dict[str, Any], repository: str, sha: str) -> None:
    if not isinstance(run.get('id'), int) or not isinstance(run.get('run_attempt'), int) or run['run_attempt'] < 1:
        raise Rejected('the run has no valid id or attempt.')
    expected = {
        'head_sha': sha, 'event': 'workflow_dispatch', 'path': WORKFLOW_PATH,
        'repository': repository, 'head_repository': repository,
    }
    actual = {
        'head_sha': run.get('head_sha'), 'event': run.get('event'),
        'path': str(run.get('path', '')).partition('@')[0],
        'repository': (run.get('repository') or {}).get('full_name'),
        'head_repository': (run.get('head_repository') or {}).get('full_name'),
    }
    for key, value in expected.items():
        if actual[key] != value:
            raise Rejected(f'run {run["id"]} has {key} {actual[key]!r}, expected {value!r}.')
    if run.get('status') != 'completed':
        raise Rejected(f'run {run["id"]} is still {run.get("status")}; wait for its latest attempt.')


def shard_jobs(jobs: list[dict[str, Any]], run: dict[str, Any], sha: str) -> tuple[int, ShardJobs]:
    """Return the shard count and the shard jobs keyed by (shard, attempt)."""
    found: ShardJobs = {}
    counts: set[int] = set()
    for job in jobs:
        match = SHARD_JOB.fullmatch(str(job.get('name', '')))
        if not match:
            continue
        shard, count, attempt = int(match[1]), int(match[2]), job.get('run_attempt')
        if job.get('run_id') != run['id'] or job.get('head_sha') != sha:
            raise Rejected(f'job {job.get("id")} does not belong to run {run["id"]} at {sha}.')
        if not isinstance(attempt, int) or not 1 <= attempt <= run['run_attempt'] or (shard, attempt) in found:
            raise Rejected(f'unexpected or duplicate shard job {job.get("name")!r} (attempt {attempt!r}).')
        counts.add(count)
        found[(shard, attempt)] = job
    if len(counts) != 1:
        raise Rejected(f'the run has no consistent shard count ({sorted(counts)}).')
    count = counts.pop()
    if {shard for shard, _ in found} != set(range(1, count + 1)):
        raise Rejected(f'the shard jobs do not cover partitions 1 to {count}.')
    return count, found


def receipts(artifacts: list[dict[str, Any]], run: dict[str, Any], sha: str, count: int) -> dict[int, list[int]]:
    """Return the usable receipt attempts per shard."""
    found: dict[int, list[int]] = {}
    names: set[str] = set()
    for artifact in artifacts:
        name = str(artifact.get('name', ''))
        match = RECEIPT.fullmatch(name)
        if not match:
            continue
        source = artifact.get('workflow_run') or {}
        if source.get('id') != run['id'] or source.get('head_sha') != sha:
            raise Rejected(f'receipt {name} does not belong to run {run["id"]} at {sha}.')
        shard, attempt = int(match[1]), int(match[2])
        if shard > count or attempt > run['run_attempt'] or name in names:
            raise Rejected(f'receipt {name} does not match the run\'s {count} partitions or attempts.')
        names.add(name)
        if artifact.get('expired') is not False:
            continue
        found.setdefault(shard, []).append(attempt)
    return found


def evaluate(run: dict[str, Any], jobs: list[dict[str, Any]], artifacts: list[dict[str, Any]],
             repository: str, sha: str, expected_shards: int) -> Verdict:
    """Return the verdict, or raise Rejected when the run is not merge evidence."""
    check_run(run, repository, sha)
    latest = run['run_attempt']
    count, by_attempt = shard_jobs(jobs, run, sha)
    if count != expected_shards:
        raise Rejected(f'the run has {count} shards, but trusted main\'s {WORKFLOW_FILE} has {expected_shards}.')
    available = receipts(artifacts, run, sha, count)
    verdict = Verdict(run['id'], latest, sha, count)
    for shard in range(1, count + 1):
        failures = failed_executions([job for (index, _), job in by_attempt.items() if index == shard])
        if len(failures) > MAX_FAILURES:
            attempts = ', '.join(map(str, failures))
            raise Rejected(f'shard {shard}/{count} failed in attempts {attempts}; at most one re-run per shard '
                           'counts. Diagnose it; after a fix or a head change, dispatch a fresh run.')
        verdict.failures[shard] = failures
        if shard not in available:
            raise Rejected(f'shard {shard}/{count} has no unexpired passing receipt.')
        source = max(available[shard])
        job = by_attempt.get((shard, source))
        steps = {step.get('name'): step for step in (job or {}).get('steps') or []}
        if job is None or not _passed(job) or not all(_passed(steps.get(name, {})) for name in RECEIPT_STEPS):
            raise Rejected(f'shard {shard}/{count} did not pass its verification in attempt {source}.')
        # A later attempt either carried the pass over or ran the shard again; a
        # second run that passed would have uploaded a newer receipt.
        for attempt in range(source + 1, latest + 1):
            later = by_attempt.get((shard, attempt))
            if later is None or not _passed(later):
                raise Rejected(f'shard {shard}/{count} did not pass in attempt {attempt} after passing in {source}.')
        verdict.sources[shard] = source
    results = [job for job in jobs if job.get('name') == RESULT_JOB and job.get('run_attempt') == latest]
    verdict.single_attempt = (
        set(verdict.sources.values()) == {latest} and run.get('conclusion') == 'success'
        and len(results) == 1 and _passed(results[0])
    )
    return verdict


def paginate(fetch: Fetch, endpoint: str, key: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    page = 1
    while True:
        response = fetch(f'{endpoint}{"&" if "?" in endpoint else "?"}per_page={PAGE_SIZE}&page={page}')
        batch, total = response.get(key), response.get('total_count')
        if not isinstance(batch, list) or not isinstance(total, int):
            raise Rejected(f'GitHub returned an invalid {key} list.')
        items.extend(batch)
        if len(items) >= total or not batch:
            break
        page += 1
    if len(items) != total:
        raise Rejected(f'GitHub returned an incomplete {key} list.')
    return items


def newest_dispatch(repository: str, sha: str, fetch: Fetch) -> dict[str, Any]:
    query = urllib.parse.urlencode({'head_sha': sha, 'event': 'workflow_dispatch'})
    runs = paginate(fetch, f'repos/{repository}/actions/workflows/{WORKFLOW_FILE}/runs?{query}', 'workflow_runs')
    runs = [run for run in runs if run.get('head_sha') == sha and run.get('event') == 'workflow_dispatch'
            and isinstance(run.get('id'), int)]
    if not runs:
        raise Rejected(f'no manual dispatch of {WORKFLOW_FILE} exists for {sha}.')
    return max(runs, key=lambda run: run['id'])


def check_pull_request(repository: str, number: int, fetch: Fetch, expected_shards: int) -> Verdict:
    if not REPOSITORY.fullmatch(repository):
        raise Rejected(f'invalid repository {repository!r}.')
    pull = fetch(f'repos/{repository}/pulls/{number}')
    head = pull.get('head') or {}
    sha = head.get('sha')
    if pull.get('state') != 'open' or (head.get('repo') or {}).get('full_name') != repository:
        raise Rejected(f'PR #{number} is not an open pull request from a branch of {repository}.')
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise Rejected(f'PR #{number} has no valid head SHA.')
    run = newest_dispatch(repository, sha, fetch)
    jobs = paginate(fetch, f'repos/{repository}/actions/runs/{run["id"]}/jobs?filter=all', 'jobs')
    artifacts = paginate(fetch, f'repos/{repository}/actions/runs/{run["id"]}/artifacts', 'artifacts')
    return evaluate(run, jobs, artifacts, repository, sha, expected_shards)


def report(verdict: Verdict, repository: str, number: int) -> str:
    url = f'https://github.com/{repository}/actions/runs/{verdict.run_id}'
    lines = [f'PR #{number} head {verdict.sha}: run {url} (latest attempt {verdict.run_attempt})']
    for shard, attempt in sorted(verdict.sources.items()):
        failed = verdict.failures.get(shard)
        note = f' (failed in attempt {", ".join(map(str, failed))})' if failed else ''
        lines.append(f'  shard {shard}/{verdict.shards}: passed in attempt {attempt}{note}')
    lines.append('Risky-PR merge evidence: PASS')
    if verdict.single_attempt:
        lines.append(f'Single attempt: yes (all shards and {RESULT_JOB} passed in attempt {verdict.run_attempt}).')
    else:
        lines.append(f'Single attempt: no. {RESULT_JOB} of this run is not green, so it is never production '
                     'or scheduled-skip evidence.')
    return '\n'.join(lines)


def gh_fetch(endpoint: str) -> Any:
    output = subprocess.run(['gh', 'api', endpoint], check=True, capture_output=True, text=True).stdout
    return json.loads(output)


def main(argv: list[str] | None = None, fetch: Fetch = gh_fetch) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--pr', type=int, required=True, help='pull request number')
    parser.add_argument('--repo', default='OpenFarmPlanner/planner', help='owner/name')
    args = parser.parse_args(argv)
    try:
        verdict = check_pull_request(args.repo, args.pr, fetch, trusted_shard_count())
    except (Rejected, OSError, ValueError, subprocess.CalledProcessError) as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) else error
        print(f'Risky-PR merge evidence: FAIL for PR #{args.pr}: {detail}')
        return 1
    except (TypeError, AttributeError, KeyError) as error:
        print(f'Risky-PR merge evidence: FAIL for PR #{args.pr}: GitHub returned a malformed response '
              f'({type(error).__name__}: {error}).')
        return 1
    print(report(verdict, args.repo, args.pr))
    return 0


if __name__ == '__main__':
    sys.exit(main())
