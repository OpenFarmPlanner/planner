"""A risky PR's full release E2E run counts shard re-runs; production evidence stays single-attempt."""

from __future__ import annotations

import io
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from scripts.ci import release_e2e_receipts as receipts

REPO = 'OpenFarmPlanner/planner'
SHA = 'a' * 40
OTHER = 'b' * 40
RUN_ID = 51288641006
WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/release-e2e.yml'


def run(**overrides):
    base = {
        'id': RUN_ID, 'run_attempt': 1, 'head_sha': SHA, 'status': 'completed', 'conclusion': 'success',
        'event': 'workflow_dispatch', 'path': '.github/workflows/release-e2e.yml',
        'repository': {'full_name': REPO}, 'head_repository': {'full_name': REPO},
    }
    return {**base, **overrides}


def shard(index, attempt, conclusion='success', count=4, **overrides):
    steps = [{'name': name, 'status': 'completed', 'conclusion': conclusion} for name in receipts.RECEIPT_STEPS]
    job = {'id': attempt * 100 + index, 'name': f'Full Chromium (shard {index}/{count})', 'run_id': RUN_ID,
           'run_attempt': attempt, 'head_sha': SHA, 'status': 'completed', 'conclusion': conclusion, 'steps': steps,
           'started_at': f'2026-12-23T0{attempt}:00:0{index}Z', 'runner_id': attempt * 1000 + index}
    return {**job, **overrides}


def carried_over(job, attempt):
    """GitHub's copy of a job that a later attempt did not run again."""
    return {**job, 'id': attempt * 100 + job['id'] % 100, 'run_attempt': attempt}


def result(attempt, conclusion='success'):
    return {'id': attempt * 100 + 99, 'name': receipts.RESULT_JOB, 'run_id': RUN_ID, 'run_attempt': attempt,
            'head_sha': SHA, 'status': 'completed', 'conclusion': conclusion, 'steps': []}


def receipt(index, attempt, **overrides):
    artifact = {'name': f'release-shard-{index}-attempt-{attempt}', 'expired': False,
                'workflow_run': {'id': RUN_ID, 'head_sha': SHA}}
    return {**artifact, **overrides}


def single_attempt():
    jobs = [shard(index, 1) for index in range(1, 5)] + [result(1)]
    return run(), jobs, [receipt(index, 1) for index in range(1, 5)]


def rerun_failed_shard():
    """The shape of run 51288641006: shard 1 failed, then "Re-run failed jobs" passed it.

    GitHub lists the carried-over passing shards again in attempt 2 with the
    same outcome; their receipts keep the attempt that really ran them.
    """
    first = [shard(index, 1) for index in (2, 3, 4)]
    jobs = [shard(1, 1, 'failure'), *first, result(1, 'failure'),
            shard(1, 2), *(carried_over(job, 2) for job in first), result(2, 'failure')]
    diagnostics = {'name': 'release-results-1-attempt-1', 'expired': False,
                   'workflow_run': {'id': RUN_ID, 'head_sha': SHA}}
    artifacts = [receipt(1, 2), receipt(2, 1), receipt(3, 1), receipt(4, 1), diagnostics]
    return run(run_attempt=2, conclusion='failure'), jobs, artifacts


def evaluate(evidence):
    current, jobs, artifacts = evidence
    return receipts.evaluate(current, jobs, artifacts, REPO, SHA, 4)


class ReceiptEvaluationTests(unittest.TestCase):
    def assertRejected(self, evidence, message):
        with self.assertRaisesRegex(receipts.Rejected, message):
            evaluate(evidence)

    def test_all_shards_in_one_attempt_are_merge_and_single_attempt_evidence(self):
        verdict = evaluate(single_attempt())
        self.assertEqual(verdict.sources, {1: 1, 2: 1, 3: 1, 4: 1})
        self.assertTrue(verdict.single_attempt)

    def test_single_attempt_also_needs_a_green_result_job_and_run(self):
        current, jobs, artifacts = single_attempt()
        self.assertFalse(evaluate((run(conclusion='failure'), jobs, artifacts)).single_attempt)
        self.assertFalse(evaluate((current, jobs[:4] + [result(1, 'failure')], artifacts)).single_attempt)
        self.assertFalse(evaluate((current, jobs[:4], artifacts)).single_attempt)

    def test_a_rerun_failed_shard_counts_for_a_merge_but_never_as_production_evidence(self):
        verdict = evaluate(rerun_failed_shard())
        self.assertEqual(verdict.sources, {1: 2, 2: 1, 3: 1, 4: 1})
        self.assertFalse(verdict.single_attempt)

    def test_a_shard_that_failed_twice_is_rejected_and_never_rerun_until_green(self):
        first = [shard(index, 1) for index in (2, 3, 4)]
        jobs = [shard(1, 1, 'failure'), *first, result(1, 'failure'),
                shard(1, 2, 'failure'), *(carried_over(job, 2) for job in first), result(2, 'failure'),
                shard(1, 3), *(carried_over(job, 3) for job in first), result(3, 'failure')]
        artifacts = [receipt(1, 3), receipt(2, 1), receipt(3, 1), receipt(4, 1)]
        self.assertRejected((run(run_attempt=3, conclusion='failure'), jobs, artifacts),
                            r'shard 1/4 failed in attempts 1, 2; at most one re-run per shard')

    def test_carried_over_copies_of_a_failed_execution_count_once(self):
        # Failures are not normally copied, but a copy must never count twice.
        failed = shard(2, 1, 'failure')
        self.assertEqual(receipts.failed_executions([failed, carried_over(failed, 2), shard(2, 3)]), [1])
        # Without a start time or runner, each attempt counts as its own execution.
        anonymous = [shard(2, attempt, 'cancelled', started_at=None, runner_id=None) for attempt in (1, 2)]
        self.assertEqual(receipts.failed_executions(anonymous), [1, 2])
        self.assertEqual(receipts.failed_executions([shard(2, 1, 'skipped'), shard(2, 2)]), [])

    def test_the_failed_attempt_of_each_shard_is_reported(self):
        verdict = evaluate(rerun_failed_shard())
        self.assertEqual(verdict.failures, {1: [1], 2: [], 3: [], 4: []})
        text = receipts.report(verdict, REPO, 7)
        self.assertIn('shard 1/4: passed in attempt 2 (failed in attempt 1)', text)
        self.assertIn('shard 2/4: passed in attempt 1\n', text)

    def test_the_shard_count_must_match_trusted_main(self):
        current, jobs, artifacts = single_attempt()
        with self.assertRaisesRegex(receipts.Rejected, r'the run has 4 shards, but trusted main\'s release-e2e.yml has 6'):
            receipts.evaluate(current, jobs, artifacts, REPO, SHA, 6)

    def test_a_green_result_alone_does_not_make_mixed_attempts_single_attempt(self):
        _, jobs, artifacts = rerun_failed_shard()
        jobs = [job if job['name'] != receipts.RESULT_JOB else result(job['run_attempt']) for job in jobs]
        self.assertFalse(evaluate((run(run_attempt=2), jobs, artifacts)).single_attempt)

    def test_a_full_rerun_that_passes_everything_again_is_single_attempt(self):
        _, jobs, artifacts = rerun_failed_shard()
        jobs = [job for job in jobs if job['run_attempt'] == 1] + [shard(index, 2) for index in range(1, 5)]
        jobs.append(result(2))
        artifacts += [receipt(index, 2) for index in (2, 3, 4)]
        verdict = evaluate((run(run_attempt=2), jobs, artifacts))
        self.assertEqual(verdict.sources, {1: 2, 2: 2, 3: 2, 4: 2})
        self.assertTrue(verdict.single_attempt)

    def test_a_later_failure_of_a_shard_that_passed_earlier_rejects_the_run(self):
        # Attempt 2 re-ran all jobs and shard 3 failed: the newest outcome counts.
        _, jobs, artifacts = single_attempt()
        jobs += [shard(1, 2), shard(2, 2), shard(3, 2, 'failure'), shard(4, 2), result(2, 'failure')]
        artifacts += [receipt(index, 2) for index in (1, 2, 4)]
        self.assertRejected((run(run_attempt=2, conclusion='failure'), jobs, artifacts),
                            r'shard 3/4 did not pass in attempt 2 after passing in 1')

    def test_a_cancelled_or_missing_later_attempt_of_a_shard_rejects_the_run(self):
        _, jobs, artifacts = rerun_failed_shard()
        for change in ('cancelled', None):
            later = [job for job in jobs if job['name'] != 'Full Chromium (shard 3/4)' or job['run_attempt'] == 1]
            if change:
                later.append(shard(3, 2, change))
            with self.subTest(change=change):
                self.assertRejected((run(run_attempt=2), later, artifacts), r'shard 3/4 did not pass in attempt 2')

    def test_a_missing_or_expired_receipt_rejects_the_run(self):
        current, jobs, artifacts = rerun_failed_shard()
        self.assertRejected((current, jobs, artifacts[1:]), r'shard 1/4 has no unexpired passing receipt')
        artifacts[0] = receipt(1, 2, expired=True)
        self.assertRejected((current, jobs, artifacts), r'shard 1/4 has no unexpired passing receipt')

    def test_a_receipt_from_another_run_or_commit_rejects_the_run(self):
        for source in ({'id': RUN_ID + 1, 'head_sha': SHA}, {'id': RUN_ID, 'head_sha': OTHER}, {}):
            current, jobs, artifacts = rerun_failed_shard()
            artifacts[0] = receipt(1, 2, workflow_run=source)
            with self.subTest(source=source):
                self.assertRejected((current, jobs, artifacts), r'does not belong to run')

    def test_receipts_outside_the_runs_partitions_or_attempts_reject_the_run(self):
        for extra in (receipt(5, 1), receipt(1, 3), receipt(2, 1)):
            current, jobs, artifacts = rerun_failed_shard()
            with self.subTest(extra=extra['name']):
                self.assertRejected((current, jobs, artifacts + [extra]), r'does not match')

    def test_a_receipt_without_a_passing_verification_in_its_attempt_rejects_the_run(self):
        for evidence, attempt in ((rerun_failed_shard(), 2), (single_attempt(), 1)):
            current, jobs, artifacts = evidence
            rerun = next(job for job in jobs
                         if job['name'] == 'Full Chromium (shard 1/4)' and job['run_attempt'] == attempt)
            for broken in ({'steps': rerun['steps'][:1]},
                           {'steps': [{**step, 'conclusion': 'skipped'} for step in rerun['steps']]},
                           *([{'conclusion': 'failure'}] if attempt == 1 else [])):
                changed = [job if job is not rerun else {**rerun, **broken} for job in jobs]
                with self.subTest(attempt=attempt, broken=broken):
                    self.assertRejected((current, changed, artifacts),
                                        rf'shard 1/4 did not pass its verification in attempt {attempt}')

    def test_jobs_of_another_run_or_commit_reject_the_run(self):
        for change in ({'run_id': RUN_ID + 1}, {'head_sha': OTHER}):
            current, jobs, artifacts = rerun_failed_shard()
            jobs[0] = {**jobs[0], **change}
            with self.subTest(change=change):
                self.assertRejected((current, jobs, artifacts), r'does not belong to run')

    def test_the_partitioning_must_be_consistent_and_complete(self):
        current, jobs, artifacts = single_attempt()
        self.assertRejected((current, jobs + [shard(1, 1, count=3, id=1)], artifacts), r'duplicate|consistent')
        self.assertRejected((current, jobs + [shard(5, 1, count=5)], artifacts), r'no consistent shard count')
        self.assertRejected((current, [job for job in jobs if job['name'] != 'Full Chromium (shard 2/4)'], artifacts),
                            r'do not cover partitions 1 to 4')
        self.assertRejected((current, [result(1)], artifacts), r'no consistent shard count')
        self.assertRejected((current, jobs + [shard(1, 2)], artifacts), r'unexpected or duplicate shard job')
        self.assertRejected((current, jobs + [shard(1, 1)], artifacts), r'unexpected or duplicate shard job')

    def test_only_a_completed_dispatch_of_this_workflow_for_the_exact_commit_counts(self):
        for change, message in (
            ({'head_sha': OTHER}, 'head_sha'), ({'event': 'schedule'}, 'event'),
            ({'path': '.github/workflows/e2e.yml'}, 'path'),
            ({'repository': {'full_name': 'someone/else'}}, 'repository'),
            ({'head_repository': {'full_name': 'fork/planner'}}, 'head_repository'),
            ({'status': 'in_progress', 'conclusion': None}, 'still in_progress'),
            ({'id': str(RUN_ID)}, 'no valid id'), ({'run_attempt': 0}, 'no valid id'),
        ):
            _, jobs, artifacts = single_attempt()
            with self.subTest(change=change):
                self.assertRejected((run(**change), jobs, artifacts), message)


class PullRequestLookupTests(unittest.TestCase):
    def fetcher(self, pull=None, runs=None, evidence=None):
        current, jobs, artifacts = evidence or rerun_failed_shard()
        pull = pull or {'state': 'open', 'head': {'sha': SHA, 'repo': {'full_name': REPO}}}
        runs = runs if runs is not None else [run(id=RUN_ID - 5, conclusion='failure'), current]
        calls = []

        def fetch(endpoint):
            calls.append(endpoint)
            if endpoint == f'repos/{REPO}/pulls/7':
                return pull
            if '/workflows/release-e2e.yml/runs?' in endpoint:
                return {'total_count': len(runs), 'workflow_runs': runs}
            if f'/runs/{RUN_ID}/jobs?filter=all' in endpoint:
                return {'total_count': len(jobs), 'jobs': jobs}
            if f'/runs/{RUN_ID}/artifacts' in endpoint:
                return {'total_count': len(artifacts), 'artifacts': artifacts}
            raise AssertionError(endpoint)

        fetch.calls = calls
        return fetch

    def test_the_newest_dispatch_for_the_pr_head_is_checked(self):
        fetch = self.fetcher()
        verdict = receipts.check_pull_request(REPO, 7, fetch, 4)
        self.assertEqual(verdict.run_id, RUN_ID)
        self.assertIn(f'head_sha={SHA}', fetch.calls[1])
        self.assertIn('event=workflow_dispatch', fetch.calls[1])

    def test_an_older_passing_run_does_not_hide_a_newer_failing_one(self):
        _, jobs, artifacts = single_attempt()
        newer = run(id=RUN_ID, conclusion='failure')
        fetch = self.fetcher(runs=[run(id=RUN_ID - 5), newer],
                             evidence=(newer, jobs, artifacts[1:]))
        with self.assertRaisesRegex(receipts.Rejected, 'shard 1/4 has no unexpired passing receipt'):
            receipts.check_pull_request(REPO, 7, fetch, 4)

    def test_closed_fork_or_undispatched_pull_requests_are_rejected(self):
        for pull, runs, message in (
            ({'state': 'closed', 'head': {'sha': SHA, 'repo': {'full_name': REPO}}}, None, 'not an open'),
            ({'state': 'open', 'head': {'sha': SHA, 'repo': {'full_name': 'fork/planner'}}}, None, 'not an open'),
            ({'state': 'open', 'head': {'sha': 'main', 'repo': {'full_name': REPO}}}, None, 'no valid head SHA'),
            (None, [], 'no manual dispatch'),
            (None, [run(event='schedule')], 'no manual dispatch'),
        ):
            with self.subTest(message=message, runs=runs), self.assertRaisesRegex(receipts.Rejected, message):
                receipts.check_pull_request(REPO, 7, self.fetcher(pull=pull, runs=runs), 4)

    def test_an_incomplete_listing_is_rejected(self):
        def fetch(endpoint):
            if 'pulls' in endpoint:
                return {'state': 'open', 'head': {'sha': SHA, 'repo': {'full_name': REPO}}}
            return {'total_count': 3, 'workflow_runs': []}

        with self.assertRaisesRegex(receipts.Rejected, 'incomplete'):
            receipts.check_pull_request(REPO, 7, fetch, 4)

    def test_listings_are_paginated(self):
        pages = {1: [run(id=1)] * 100, 2: [run()]}
        requested = []

        def fetch(endpoint):
            page = int(endpoint.rsplit('page=', 1)[1])
            requested.append(page)
            return {'total_count': 101, 'workflow_runs': pages[page]}

        self.assertEqual(receipts.newest_dispatch(REPO, SHA, fetch)['id'], RUN_ID)
        self.assertEqual(requested, [1, 2])

    def test_main_reports_the_source_attempts_and_that_the_run_is_not_production_evidence(self):
        output = io.StringIO()
        with patch.object(receipts, 'trusted_shard_count', return_value=4), redirect_stdout(output):
            self.assertEqual(receipts.main(['--pr', '7'], self.fetcher()), 0)
        text = output.getvalue()
        self.assertIn('shard 1/4: passed in attempt 2', text)
        self.assertIn('shard 2/4: passed in attempt 1', text)
        self.assertIn('Risky-PR merge evidence: PASS', text)
        self.assertIn('Single attempt: no', text)
        self.assertIn('never production', text)

    def test_runs_without_an_integer_id_are_ignored(self):
        runs = [run(id=str(RUN_ID + 1)), run(), run(id=None)]
        self.assertEqual(receipts.newest_dispatch(REPO, SHA, lambda endpoint: {
            'total_count': len(runs), 'workflow_runs': runs})['id'], RUN_ID)
        with self.assertRaisesRegex(receipts.Rejected, 'no manual dispatch'):
            receipts.newest_dispatch(REPO, SHA, lambda endpoint: {
                'total_count': 1, 'workflow_runs': [run(id=str(RUN_ID))]})

    def test_main_fails_clearly_for_a_malformed_response(self):
        for pull in ([], {'state': 'open', 'head': 'not an object'}):
            output = io.StringIO()
            with self.subTest(pull=pull), redirect_stdout(output):
                self.assertEqual(receipts.main(['--pr', '7'], lambda endpoint, pull=pull: pull), 1)
            self.assertIn('FAIL for PR #7: GitHub returned a malformed response', output.getvalue())

    def test_main_compares_the_run_with_the_trusted_shard_count(self):
        output = io.StringIO()
        with patch.object(receipts, 'trusted_shard_count', return_value=6), redirect_stdout(output):
            self.assertEqual(receipts.main(['--pr', '7'], self.fetcher()), 1)
        self.assertIn("trusted main's release-e2e.yml has 6", output.getvalue())

    def test_main_fails_for_a_rejected_run(self):
        current, jobs, artifacts = rerun_failed_shard()
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(receipts.main(['--pr', '7'], self.fetcher(evidence=(current, jobs, artifacts[1:]))), 1)
        self.assertIn('Risky-PR merge evidence: FAIL for PR #7', output.getvalue())


class WorkflowContractTests(unittest.TestCase):
    """The checker reads names the unchanged workflow writes; its own result stays single-attempt."""

    def setUp(self):
        self.text = WORKFLOW.read_text(encoding='utf-8')

    def test_shard_job_and_receipt_names_match_the_workflow(self):
        self.assertIn('name: Full Chromium (shard ${{ matrix.shard }}/5)', self.text)
        self.assertRegex('Full Chromium (shard 3/4)', receipts.SHARD_JOB)
        self.assertIn('name: release-shard-${{ matrix.shard }}-attempt-${{ github.run_attempt }}', self.text)
        self.assertRegex('release-shard-3-attempt-2', receipts.RECEIPT)
        for step in receipts.RECEIPT_STEPS:
            self.assertIn(f'- name: {step}\n', self.text)

    def test_the_receipt_is_uploaded_only_after_the_verified_partition(self):
        order = [self.text.index(f'- name: {step}\n') for step in receipts.RECEIPT_STEPS]
        self.assertEqual(order, sorted(order))
        self.assertIn('--verify-full', self.text[order[1]:order[2]])

    def test_the_trusted_shard_count_is_read_from_this_checkouts_workflow(self):
        self.assertEqual(receipts.TRUSTED_WORKFLOW, WORKFLOW)
        self.assertEqual(receipts.trusted_shard_count(), 5)
        name = 'name: Full Chromium (shard ${{ matrix.shard }}/%d)'
        with tempfile.TemporaryDirectory() as root:
            workflow = Path(root) / 'release-e2e.yml'
            for text, count in ((f'{name % 6}\n        shard: [1, 2, 3, 4, 5, 6]\n', 6),
                                (f'{name % 4}\n        shard: [1, 2, 3]\n', None),
                                (f'{name % 4}\n        shard: [1, 2, 4, 3]\n', None),
                                ('        shard: [1, 2, 3, 4]\n', None),
                                (f'{name % 4}\n', None),
                                (f'{name % 4}\n{name % 4}\n        shard: [1, 2, 3, 4]\n', None)):
                workflow.write_text(text, encoding='utf-8')
                with self.subTest(text=text):
                    if count is None:
                        self.assertRaises(ValueError, receipts.trusted_shard_count, workflow)
                    else:
                        self.assertEqual(receipts.trusted_shard_count(workflow), count)

    def test_the_result_job_still_requires_receipts_from_its_own_attempt(self):
        self.assertIn('pattern: release-shard-*-attempt-${{ github.run_attempt }}', self.text)
        self.assertIn('receipts/release-shard-${shard}-attempt-${GITHUB_RUN_ATTEMPT}/', self.text)


if __name__ == '__main__':
    unittest.main()
