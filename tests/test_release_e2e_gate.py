"""A scheduled full release E2E run is skipped only for a commit that already passed."""

from __future__ import annotations

import io
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.ci import release_e2e_gate as gate

REPO = 'OpenFarmPlanner/planner'
SHA = 'a' * 40
OTHER = 'b' * 40
WORKFLOW = Path(__file__).resolve().parents[1] / '.github/workflows/release-e2e.yml'


def run(**overrides):
    base = {
        'id': 11, 'run_attempt': 2, 'head_sha': SHA, 'status': 'completed', 'conclusion': 'success',
        'event': 'schedule', 'path': '.github/workflows/release-e2e.yml',
        'repository': {'full_name': REPO}, 'head_repository': {'full_name': REPO},
    }
    return {**base, **overrides}


def result_job(**overrides):
    step = {'name': gate.RECEIPT_STEP, 'status': 'completed', 'conclusion': 'success'}
    job = {'name': gate.RESULT_JOB, 'head_sha': SHA, 'status': 'completed', 'conclusion': 'success',
           'steps': [step]}
    return {**job, **overrides}


def jobs(*items):
    return {'total_count': len(items), 'jobs': list(items)}


def fetcher(runs, jobs_response):
    calls = []

    def fetch(endpoint):
        calls.append(endpoint)
        if '/jobs' in endpoint:
            if isinstance(jobs_response, Exception):
                raise jobs_response
            return jobs_response
        if isinstance(runs, Exception):
            raise runs
        return {'workflow_runs': runs}

    fetch.calls = calls
    return fetch


def decide(fetch, event='schedule', ref='refs/heads/main', repository=REPO, sha=SHA):
    return gate.decide(event, ref, repository, sha, fetch)


class ScheduledSkipTests(unittest.TestCase):
    def test_a_commit_with_a_verified_pass_is_skipped_and_looked_up_by_exact_sha_and_attempt(self):
        fetch = fetcher([run()], jobs(result_job()))
        needed, reason = decide(fetch)
        self.assertFalse(needed)
        self.assertIn('run 11', reason)
        self.assertIn(f'head_sha={SHA}', fetch.calls[0])
        self.assertIn('/workflows/release-e2e.yml/runs?', fetch.calls[0])
        self.assertIn('/actions/runs/11/attempts/2/jobs', fetch.calls[1])

    def test_a_passing_manual_dispatch_for_the_same_commit_also_counts(self):
        needed, _ = decide(fetcher([run(event='workflow_dispatch')], jobs(result_job())))
        self.assertFalse(needed)

    def test_no_earlier_run_means_the_suite_runs(self):
        self.assertTrue(decide(fetcher([], jobs(result_job())))[0])

    def test_runs_that_do_not_prove_a_full_pass_are_ignored(self):
        for change in (
            {'head_sha': OTHER}, {'conclusion': 'failure'}, {'status': 'in_progress', 'conclusion': None},
            {'event': 'pull_request'}, {'path': '.github/workflows/e2e.yml'},
            {'repository': {'full_name': 'someone/else'}}, {'head_repository': {'full_name': 'fork/planner'}},
            {'id': '11'}, {'run_attempt': None},
        ):
            with self.subTest(change=change):
                fetch = fetcher([run(**change)], jobs(result_job()))
                self.assertTrue(decide(fetch)[0])

    def test_a_skipped_scheduled_run_is_not_evidence(self):
        # A run that skipped its shards has a green aggregate job but a skipped receipt step.
        skipped = result_job(steps=[{'name': gate.RECEIPT_STEP, 'status': 'completed', 'conclusion': 'skipped'}])
        self.assertTrue(decide(fetcher([run()], jobs(skipped)))[0])

    def test_the_aggregate_job_must_be_unique_successful_and_for_the_same_commit(self):
        for response in (
            jobs(), jobs(result_job(), result_job()), jobs(result_job(conclusion='failure')),
            jobs(result_job(head_sha=OTHER)), jobs(result_job(steps=[])),
            jobs(result_job(name='Full Chromium (shard 1/4)')),
            {'total_count': 2, 'jobs': [result_job()]}, {'total_count': 1}, {'jobs': 'x'},
        ):
            with self.subTest(response=response):
                self.assertTrue(decide(fetcher([run()], response))[0])

    def test_any_failure_to_read_the_evidence_runs_the_suite(self):
        broken = (
            fetcher(OSError('network down'), jobs(result_job())),
            fetcher([run()], OSError('network down')),
            fetcher(ValueError('bad json'), None),
            lambda endpoint: {'workflow_runs': 'not a list'},
            lambda endpoint: {},
            lambda endpoint: None,
        )
        for fetch in broken:
            with self.subTest(fetch=fetch):
                needed, reason = decide(fetch)
                self.assertTrue(needed)
                self.assertIn('running the suite', reason)

    def test_dispatch_and_other_refs_never_skip_and_do_not_query_github(self):
        for kwargs in ({'event': 'workflow_dispatch'}, {'event': ''}, {'event': 'schedule', 'ref': 'refs/heads/x'},
                       {'ref': ''}, {'sha': 'main'}, {'sha': ''}, {'repository': 'not a repo'}):
            with self.subTest(kwargs=kwargs):
                fetch = fetcher([run()], jobs(result_job()))
                self.assertTrue(decide(fetch, **kwargs)[0])
                self.assertEqual(fetch.calls, [])

    def test_main_writes_the_output_and_summary_and_fails_closed_without_a_token(self):
        env = {'GITHUB_EVENT_NAME': 'schedule', 'GITHUB_REF': 'refs/heads/main', 'GITHUB_REPOSITORY': REPO,
               'GITHUB_SHA': SHA, 'GITHUB_TOKEN': ''}
        opened = {}

        def fake_open(path, mode, encoding=None):
            opened[path] = io.StringIO()
            opened[path].close = lambda: None
            return opened[path]

        with patch.dict('os.environ', {**env, 'GITHUB_OUTPUT': 'out', 'GITHUB_STEP_SUMMARY': 'sum'}, clear=True), \
                patch.object(gate, 'github_fetch', return_value=lambda endpoint: (_ for _ in ()).throw(OSError())), \
                patch('builtins.open', fake_open):
            self.assertEqual(gate.main(), 0)
        self.assertEqual(opened['out'].getvalue(), 'run=true\n')
        self.assertIn('needed', opened['sum'].getvalue())


class WorkflowContractTests(unittest.TestCase):
    """The workflow keeps the job and step names the production gate pins."""

    def setUp(self):
        self.text = WORKFLOW.read_text(encoding='utf-8')

    def test_scheduled_slots_and_dispatch(self):
        crons = [line.split("'")[1] for line in self.text.splitlines() if line.strip().startswith('- cron:')]
        self.assertEqual(len(crons), 3)
        self.assertEqual(crons[0], '17 2 * * *')
        self.assertIn('workflow_dispatch:', self.text)

    def test_gate_job_is_read_only_and_feeds_the_matrix_and_the_aggregate(self):
        self.assertIn('    name: Decide whether this run is needed', self.text)
        self.assertIn('actions: read', self.text)
        self.assertIn("if: needs.plan.outputs.run == 'true'", self.text)
        self.assertIn('needs: [plan, regression]', self.text)
        self.assertIn('run: python3 scripts/ci/release_e2e_gate.py', self.text)

    def test_names_pinned_by_the_gate_and_the_gate_script_agree(self):
        self.assertIn(f'name: {gate.RESULT_JOB}', self.text)
        self.assertIn(f'- name: {gate.RECEIPT_STEP}', self.text)
        self.assertEqual(WORKFLOW.relative_to(WORKFLOW.parents[2]).as_posix(), gate.WORKFLOW_PATH)

    def test_only_the_reviewed_jobs_exist(self):
        jobs = [line.strip()[:-1] for line in self.text.splitlines()
                if line.startswith('  ') and not line.startswith('   ') and line.strip().endswith(':')
                and line.strip() not in ('schedule:', 'workflow_dispatch:')]
        self.assertEqual(jobs, ['plan', 'regression', 'result'])


if __name__ == '__main__':
    unittest.main()
