"""The PostgreSQL migration gate, the lean pull-request backend set and the nightly matrix (#2768)."""

from __future__ import annotations

import re
import subprocess
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CI = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
MATRIX = (ROOT / '.github/workflows/backend-matrix.yml').read_text(encoding='utf-8')
CLASSIFY = (ROOT / '.github/workflows/classify-changes.yml').read_text(encoding='utf-8')
GATE_STEP = 'Require the migration tests when they are relevant'


def job_ids(text: str) -> list[str]:
    jobs = text.split('\njobs:\n', 1)[1]
    return re.findall(r'(?m)^  ([a-z][a-z0-9-]*):\s*$', jobs)


def job_block(text: str, job: str) -> str:
    match = re.search(rf'(?ms)^  {re.escape(job)}:\n(.*?)(?=^  [a-z][a-z0-9-]*:\s*$|\Z)', text)
    assert match, job
    return match[1]


def gate_script() -> str:
    block = job_block(CI, 'postgres-migration-tests')
    after = block.split(f'- name: {GATE_STEP}', 1)[1]
    script = after.split('        run: |\n', 1)[1]
    return textwrap.dedent(script)


def run_gate(*, changes: str = 'success', metadata_only: str = 'false', migration_tests: str = 'true',
             result: str = 'success') -> int:
    env = {'CHANGES_RESULT': changes, 'METADATA_ONLY': metadata_only, 'MIGRATION_TESTS': migration_tests,
           'MIGRATION_RESULT': result, 'PATH': '/usr/bin:/bin'}
    completed = subprocess.run(['bash', '-e', '-c', gate_script()], env=env, capture_output=True, text=True,
                               check=False)
    return completed.returncode


class MigrationGateTests(unittest.TestCase):
    def test_it_always_runs_and_waits_for_the_classification_and_the_conditional_job(self):
        block = job_block(CI, 'postgres-migration-tests')
        self.assertIn('if: ${{ always() }}', block)
        self.assertIn('needs: [changes, backend-postgres-migration-tests]', block)
        # The job id is the check name that the owner adds to the branch protection.
        self.assertNotIn('name:', block.split('steps:', 1)[0])

    def test_a_relevant_change_needs_successful_migration_tests(self):
        for migration_tests in ('true', ''):
            self.assertEqual(run_gate(migration_tests=migration_tests, result='success'), 0)
            for result in ('skipped', 'failure', 'cancelled'):
                self.assertNotEqual(run_gate(migration_tests=migration_tests, result=result), 0, result)

    def test_an_irrelevant_change_passes_only_when_the_tests_were_skipped(self):
        self.assertEqual(run_gate(migration_tests='false', result='skipped'), 0)
        self.assertEqual(run_gate(metadata_only='true', migration_tests='', result='skipped'), 0)
        self.assertNotEqual(run_gate(migration_tests='false', result='success'), 0)
        self.assertNotEqual(run_gate(migration_tests='false', result='failure'), 0)

    def test_a_failed_classification_never_passes(self):
        for changes in ('failure', 'cancelled', 'skipped'):
            self.assertNotEqual(run_gate(changes=changes, migration_tests='false', result='skipped'), 0, changes)

    def test_the_conditional_job_and_the_gate_use_the_same_relevance_rule(self):
        block = job_block(CI, 'backend-postgres-migration-tests')
        self.assertIn("needs.changes.outputs.metadata_only != 'true'", block)
        self.assertIn("needs.changes.outputs.migration_tests != 'false'", block)
        self.assertIn('POSTGRES_TEST_MARKER: data_migration', block)


class PullRequestBackendSetTests(unittest.TestCase):
    def test_other_python_versions_and_postgres_16_need_the_matrix_flag(self):
        compat = job_block(CI, 'backend-compatibility-tests')
        self.assertIn("needs.changes.outputs.backend_matrix != 'false'", compat)
        self.assertIn("python: ['3.12', '3.14']", compat)
        for job in ('backend-postgres-tests', 'backend-postgres-migration-tests'):
            self.assertIn("fromJSON(needs.changes.outputs.backend_matrix != 'false' && '[15, 16]' || '[15]')",
                          job_block(CI, job), job)

    def test_row_lock_tests_run_on_every_application_pull_request(self):
        block = job_block(CI, 'backend-postgres-tests')
        self.assertIn("needs.changes.outputs.metadata_only != 'true'", block)
        self.assertNotIn('migration_tests', block)
        self.assertIn('POSTGRES_TEST_MARKER: postgres and not data_migration', block)

    def test_the_hotfix_check_names_are_unchanged(self):
        for job in ('backend-tests', 'backend-compatibility-tests', 'backend-postgres-tests'):
            self.assertIn(job, job_ids(CI))
            self.assertNotIn('name:', job_block(CI, job).split('runs-on:', 1)[0])

    def test_a_push_gets_the_lean_set_and_a_failed_classification_runs_everything(self):
        self.assertIn("github.event_name != 'pull_request'", CLASSIFY)
        self.assertIn('migration_tests: ${{ steps.classify.outputs.migration_tests || steps.push.outputs.migration_tests }}',
                      CLASSIFY)
        for fail_closed in ('Not a PR merge commit; running everything.', 'The base has no classifier yet; running everything.'):
            self.assertIn(fail_closed, CLASSIFY)


class NightlyMatrixTests(unittest.TestCase):
    def test_it_has_only_the_reviewed_jobs_and_triggers(self):
        self.assertEqual(job_ids(MATRIX), ['python', 'postgres', 'result'])
        self.assertIn('  workflow_dispatch:', MATRIX)
        self.assertEqual(re.findall(r"- cron: '([^']+)'", MATRIX), ['31 3 * * *'])
        self.assertNotIn('pull_request', MATRIX)

    def test_every_action_is_pinned_to_a_commit(self):
        uses = re.findall(r'(?m)^\s*(?:-\s*)?uses:\s*(\S+)', MATRIX)
        self.assertTrue(uses)
        for action in uses:
            self.assertRegex(action, r'^[^@]+@[0-9a-f]{40}$')

    def test_it_runs_every_version_and_all_migration_tests(self):
        self.assertIn("python: ['3.12', '3.14']", MATRIX)
        self.assertIn('postgres: [15, 16]', MATRIX)
        self.assertIn('pdm run test -m postgres -v -n auto --no-cov --create-db', MATRIX)
        self.assertNotIn('data_migration', MATRIX)

    def test_the_result_job_fails_unless_both_matrices_succeed(self):
        block = job_block(MATRIX, 'result')
        self.assertIn('if: always()', block)
        self.assertIn('test "$PYTHON_RESULT" = success', block)
        self.assertIn('test "$POSTGRES_RESULT" = success', block)

    def test_it_mirrors_the_toolchain_and_database_setup_of_ci(self):
        for pin in re.findall(r'"(?:pdm|hishel)==[0-9.]+"', CI):
            self.assertIn(pin, MATRIX)
        for common in ("python-version: '3.13.18'", 'POSTGRES_USER: farmplanner', '--health-cmd "pg_isready -U farmplanner"',
                       'pdm lock --check', 'pdm sync -G test', 'bash scripts/ci/install-gettext.sh',
                       'pdm run python manage.py check --deploy --fail-level WARNING', 'pdm run compilemessages'):
            self.assertIn(common, CI)
            self.assertIn(common, MATRIX)

    def test_release_e2e_stays_free_of_backend_jobs(self):
        release = (ROOT / '.github/workflows/release-e2e.yml').read_text(encoding='utf-8')
        self.assertEqual(job_ids(release), ['plan', 'regression', 'result'])
        self.assertNotIn('postgres', release)


if __name__ == '__main__':
    unittest.main()
