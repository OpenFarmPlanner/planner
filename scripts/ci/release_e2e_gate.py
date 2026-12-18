"""Decide whether a scheduled full release E2E run is still needed.

A scheduled run is skipped only when the commit it would test already has a
completed, successful full run of this workflow whose aggregate job passed its
checkout-receipt step. Everything else runs: a manual dispatch (risky PRs and
the exact release commit), a run outside ``main``, and any case this script
cannot decide (fail closed). Standard library only, so the workflow can run it
from a sparse checkout without installing anything.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.parse
import urllib.request
from collections.abc import Callable
from typing import Any

WORKFLOW_FILE = 'release-e2e.yml'
WORKFLOW_PATH = f'.github/workflows/{WORKFLOW_FILE}'
RESULT_JOB = 'Full release E2E result'
# Skipped on a run that did not execute the shards, so it proves a real pass.
RECEIPT_STEP = 'Require four passing checkouts at the run SHA'
EVIDENCE_EVENTS = frozenset({'schedule', 'workflow_dispatch'})
SHA = re.compile(r'[0-9a-f]{40}')
REPOSITORY = re.compile(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+')
PAGE_SIZE = 100

Fetch = Callable[[str], Any]


class Undecidable(Exception):
    """The evidence is missing or malformed; the caller runs the suite."""


def passed_run(run: dict[str, Any], repository: str, sha: str) -> bool:
    return (
        isinstance(run.get('id'), int)
        and isinstance(run.get('run_attempt'), int)
        and run.get('head_sha') == sha
        and (run.get('status'), run.get('conclusion')) == ('completed', 'success')
        and run.get('event') in EVIDENCE_EVENTS
        and str(run.get('path', '')).partition('@')[0] == WORKFLOW_PATH
        and (run.get('repository') or {}).get('full_name') == repository
        and (run.get('head_repository') or {}).get('full_name') == repository
    )


def receipt_verified(jobs_response: dict[str, Any], sha: str) -> bool:
    jobs = jobs_response.get('jobs')
    if not isinstance(jobs, list) or jobs_response.get('total_count') != len(jobs):
        raise Undecidable('GitHub returned an incomplete job list.')
    results = [job for job in jobs if job.get('name') == RESULT_JOB]
    if len(results) != 1:
        return False
    result = results[0]
    steps = [step for step in result.get('steps') or [] if step.get('name') == RECEIPT_STEP]
    return (
        result.get('head_sha') == sha
        and (result.get('status'), result.get('conclusion')) == ('completed', 'success')
        and len(steps) == 1
        and (steps[0].get('status'), steps[0].get('conclusion')) == ('completed', 'success')
    )


def passing_run(repository: str, sha: str, fetch: Fetch) -> int | None:
    query = urllib.parse.urlencode({'head_sha': sha, 'status': 'success', 'per_page': PAGE_SIZE})
    runs = fetch(f'repos/{repository}/actions/workflows/{WORKFLOW_FILE}/runs?{query}').get('workflow_runs')
    if not isinstance(runs, list):
        raise Undecidable('GitHub returned an invalid run list.')
    for run in runs:
        if not passed_run(run, repository, sha):
            continue
        jobs = fetch(
            f'repos/{repository}/actions/runs/{run["id"]}/attempts/{run["run_attempt"]}/jobs'
            f'?per_page={PAGE_SIZE}')
        if receipt_verified(jobs, sha):
            return run['id']
    return None


def decide(event: str, ref: str, repository: str, sha: str, fetch: Fetch) -> tuple[bool, str]:
    """Return (run the suite, reason)."""
    if event != 'schedule':
        return True, f'{event or "unknown"} event: a dispatched run always executes the full suite.'
    if ref != 'refs/heads/main':
        return True, f'scheduled run on {ref or "an unknown ref"}, not main: running the suite.'
    if not SHA.fullmatch(sha) or not REPOSITORY.fullmatch(repository):
        return True, 'repository or commit could not be validated: running the suite.'
    try:
        passed = passing_run(repository, sha, fetch)
    except Exception as error:  # noqa: BLE001 - fail closed: any doubt runs the suite
        return True, f'could not determine earlier runs ({type(error).__name__}): running the suite.'
    if passed is None:
        return True, f'no successful full run for {sha} yet: running the suite.'
    return False, f'main at {sha} already passed the full suite in run {passed}: skipping.'


def github_fetch(token: str) -> Fetch:
    def fetch(endpoint: str) -> Any:
        request = urllib.request.Request(
            f'https://api.github.com/{endpoint}',
            headers={'Accept': 'application/vnd.github+json', 'Authorization': f'Bearer {token}',
                     'X-GitHub-Api-Version': '2022-11-28'},
        )
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read(8 * 1024 * 1024))

    return fetch


def main() -> int:
    env = os.environ
    run_needed, reason = decide(
        env.get('GITHUB_EVENT_NAME', ''), env.get('GITHUB_REF', ''), env.get('GITHUB_REPOSITORY', ''),
        env.get('GITHUB_SHA', ''), github_fetch(env.get('GITHUB_TOKEN', '')),
    )
    print(f'Full release E2E {"needed" if run_needed else "skipped"}: {reason}')
    if env.get('GITHUB_OUTPUT'):
        with open(env['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
            output.write(f'run={str(run_needed).lower()}\n')
    if env.get('GITHUB_STEP_SUMMARY'):
        with open(env['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            summary.write(f'Full release E2E {"needed" if run_needed else "skipped"}: {reason}\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
