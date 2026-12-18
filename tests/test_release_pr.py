"""Release metadata is reviewed in a PR; publication cannot rewrite main or tags."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.ci import dispatch_release_e2e, release_pr as release

REAL_GATE = release.release_note_gate


def subprocess_result(code: int, stdout: str, stderr: str):
    return type('Result', (), {'returncode': code, 'stdout': stdout, 'stderr': stderr})()


class ReleaseE2EDispatchTests(unittest.TestCase):
    def test_lightweight_and_annotated_remote_tags(self):
        sha, other = 'a' * 40, 'b' * 40
        for annotated in (False, True):
            with self.subTest(annotated=annotated):
                refs = [f'{sha}\trefs/heads/main', f'{other}\trefs/tags/v3.0.0',
                        f'{sha}\trefs/tags/v1.2.9',
                        f'{other if annotated else sha}\trefs/tags/v1.2.10']
                if annotated:
                    refs.append(f'{sha}\trefs/tags/v1.2.10^{{}}')
                with patch.object(dispatch_release_e2e, 'git', return_value='\n'.join(refs)), \
                        patch.object(dispatch_release_e2e.subprocess, 'run') as run:
                    dispatch_release_e2e.dispatch()
                    run.assert_called_once_with(['gh', 'workflow', 'run', 'release-e2e.yml', '--repo',
                                                 release.REPO, '--ref', 'v1.2.10'], check=True)

    def test_untagged_main_aborts_before_dispatch(self):
        sha, older = 'a' * 40, 'b' * 40
        refs = f'{sha}\trefs/heads/main\n{older}\trefs/tags/v1.0.0\n{sha}\trefs/tags/vnext'
        with patch.object(dispatch_release_e2e, 'git', return_value=refs), \
                patch.object(dispatch_release_e2e.subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'no release tag.*Release workflow'):
                dispatch_release_e2e.dispatch()
            run.assert_not_called()


class ReleaseValidationTests(unittest.TestCase):
    def test_versions_and_release_plan_reject_ambiguous_metadata(self):
        self.assertEqual(release.versions(b'VERSION = "1.2.3"\n', b'[project]\nversion="1.2.3"'), '1.2.3')
        with self.assertRaises(ValueError):
            release.versions(b'VERSION = "1.2.3"\n', b'[project]\nversion="1.2.4"')
        valid = {'source': 'a' * 40, 'version': '1.2.3',
                 'files': {path: 'b' * 64 for path in release.FILES}}
        body = f'<!-- ofp-release-plan:v1 {json.dumps(valid)} -->'
        self.assertEqual(release.parse_plan(body), valid)
        for plan in [dict(valid, version='1.2.3; echo injected'), dict(valid, source='main'),
                     dict(valid, files={**valid['files'], 'malicious.py': 'c' * 64})]:
            with self.assertRaises(ValueError):
                release.parse_plan(f'<!-- ofp-release-plan:v1 {json.dumps(plan)} -->')
        with self.assertRaises(ValueError):
            release.parse_plan(body + '\n' + body)

    def test_publication_requires_latest_passed_or_skipped_checks_from_the_required_app(self):
        rules = {'strict': True, 'checks': [{'context': 'quality', 'app_id': 10}]}
        success = {'id': 1, 'name': 'quality', 'app': {'id': 10},
                   'status': 'completed', 'conclusion': 'success'}
        skipped = dict(success, conclusion='skipped')
        for checks in [[success], [skipped], [], [dict(success, app={'id': 11})],
                       [success, dict(success, id=2, status='in_progress')],
                       [success, dict(success, id=2, conclusion='failure')],
                       [success, dict(success, id=2, conclusion='neutral')],
                       [success, dict(success, id=2, conclusion='cancelled')]]:
            with patch.object(release, 'api', return_value=rules), \
                 patch.object(release, 'run', return_value='\n'.join(map(json.dumps, checks))):
                if checks in ([success], [skipped]):
                    release.require_checks({'head': {'sha': 'a' * 40}})
                else:
                    with self.assertRaises(ValueError):
                        release.require_checks({'head': {'sha': 'a' * 40}})
        with patch.object(release, 'api', return_value={**rules, 'strict': False}), \
             self.assertRaises(ValueError):
            release.require_checks({'head': {'sha': 'a' * 40}})


@unittest.skipUnless(shutil.which('semantic-release'), 'Install pinned python-semantic-release for integration tests.')
class ReleaseFlowTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        previous = Path.cwd()
        os.chdir(directory.name)
        self.addCleanup(os.chdir, previous)
        self.real_run = release.run
        self.real_run('git', 'init', '-q', '-b', 'main')
        self.real_run('git', 'config', 'user.name', 'Release test')
        self.real_run('git', 'config', 'user.email', 'release-test@example.invalid')
        self.real_run('git', 'remote', 'add', 'origin', 'https://github.com/OpenFarmPlanner/planner.git')
        Path('backend/config').mkdir(parents=True)
        Path('backend/config/version.py').write_text('VERSION = "1.0.0"\n')
        Path('backend/pyproject.toml').write_text('[project]\nname="fixture"\nversion="1.0.0"\n')
        Path('pyproject.toml').write_text('''[tool.semantic_release]
tag_format = "v{version}"
version_variables = ["backend/config/version.py:VERSION"]
version_toml = ["backend/pyproject.toml:project.version"]
[tool.semantic_release.branches.main]
match = "^main$"
''')
        self.real_run('git', 'add', '.')
        self.real_run('git', 'commit', '-qm', 'chore: initialize fixture')
        self.real_run('git', 'tag', 'v1.0.0')
        self.real_run('git', 'commit', '--allow-empty', '-qm', 'fix: actual product change')
        self.source = release.git('rev-parse', 'HEAD')
        self.pr = None
        self.reference = None
        self.tag = None
        self.published = None
        self.calls = []
        self.checks_pass = True

        def api(endpoint, payload=None, *, missing=False):
            self.calls.append(('api', endpoint, payload))
            if endpoint == 'git/ref/heads/main':
                return {'object': {'sha': self.source}}
            if endpoint == f'git/ref/heads/{release.BRANCH}':
                return self.reference
            if endpoint.startswith('pulls?state=open'):
                return [self.pr] if self.pr and self.pr['state'] == 'open' else []
            if endpoint.startswith('pulls?state=closed'):
                return [self.pr] if self.pr and self.pr['state'] == 'closed' else []
            if endpoint == 'pulls/17':
                return copy.deepcopy(self.pr)
            if endpoint == 'pulls':
                self.pr = {**payload, 'number': 17, 'state': 'open', 'merged_at': None,
                           'base': {'ref': 'main'}, 'head': {'ref': release.BRANCH,
                           'repo': {'full_name': release.REPO}, 'sha': self.reference['object']['sha']}}
                return copy.deepcopy(self.pr)
            if endpoint.startswith('git/ref/tags/'):
                return self.tag
            if endpoint == 'git/refs':
                self.tag = {'object': {'type': 'commit', 'sha': payload['sha']}}
                return self.tag
            if endpoint.startswith('releases/tags/'):
                return self.published
            if endpoint.endswith('required_status_checks'):
                return {'strict': True, 'checks': [{'context': 'quality', 'app_id': 10}]}
            self.fail(f'Unexpected API: {endpoint}')

        def run(*args, input_text=None):
            self.calls.append(('run', args))
            if args[0] == 'gh':
                if args[1:] == ('api', 'user'):
                    return json.dumps({'id': 159707412, 'login': 'stipsitzm'})
                if args[1:3] == ('api', '--paginate'):
                    return json.dumps({'id': 1, 'name': 'quality', 'app': {'id': 10},
                                       'status': 'completed', 'conclusion': 'success' if self.checks_pass else 'failure'})
                if args[1:3] == ('api', '--method'):
                    self.pr.update(json.loads(input_text))
                return ''
            if args[0] == 'node':
                return json.dumps({'title': self.pr['title'], 'body': self.pr['body']})
            if args[0] == 'git' and 'push' in args:
                self.reference = {'object': {'sha': self.real_run('git', 'rev-parse', 'HEAD')}}
                if self.pr:
                    self.pr['head']['sha'] = self.reference['object']['sha']
                return ''
            if args[0] == 'git' and 'fetch' in args:
                self.real_run('git', 'tag', 'v1.0.1', self.pr['merge_commit_sha'])
                return ''
            if args[:2] == ('semantic-release', 'changelog'):
                self.assertEqual(self.real_run('git', 'branch', '--show-current'), 'main')
                self.published = {'tag_name': 'v1.0.1', 'draft': False}
                return ''
            return self.real_run(*args, input_text=input_text)

        self.addCleanup(patch.stopall)
        patch.object(release, 'api', side_effect=api).start()
        patch.object(release, 'run', side_effect=run).start()
        self.gate = patch.object(release, 'release_note_gate').start()

    def merge_release(self):
        release.prepare()
        release.git('switch', 'main')
        release.git('merge', '--squash', release.BRANCH)
        release.git('commit', '-m', 'chore(release): v1.0.1 (#17)')
        self.pr.update(state='closed', merged=True, merged_at='2026-11-14T12:00:00Z',
                       merge_commit_sha=release.git('rev-parse', 'HEAD'))
        self.source = self.pr['merge_commit_sha']
        release.git('switch', '--detach', 'HEAD')

    def publish(self):
        candidate = release.verify_release()
        if candidate:
            release.publish(candidate)

    def test_prepare_real_semantic_release_is_repeat_safe_and_never_pushes_main_or_tags(self):
        release.prepare()
        plan = release.parse_plan(self.pr['body'])
        self.assertEqual(plan['version'], '1.0.1')
        first_head = self.pr['head']['sha']
        release.validate_commit(first_head, plan)
        release.git('switch', 'main')
        release.prepare()
        self.assertEqual(self.pr['head']['sha'], first_head)
        pushes = [call[1] for call in self.calls if call[0] == 'run' and 'push' in call[1]]
        self.assertEqual(len(pushes), 1)
        self.assertEqual(pushes[0][-1], 'HEAD:refs/heads/automation/release')
        self.assertIn('--force-with-lease=refs/heads/automation/release:', pushes[0])
        self.assertEqual(release.git('tag'), 'v1.0.0')
        self.assertEqual(release.git('rev-parse', 'main'), self.source)

    def merge_requests(self):
        return [call[1] for call in self.calls if call[0] == 'run' and call[1][1:3] == ('pr', 'merge')]

    def test_pushes_keep_the_version_pr_open_until_a_release_is_requested(self):
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'false'}):
            release.prepare()
        self.assertEqual(self.pr['state'], 'open')
        self.assertIn('merge=true', self.pr['body'])
        self.assertEqual(self.merge_requests(), [])
        release.git('switch', 'main')
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'true'}):
            release.prepare()
        pushes = [call[1] for call in self.calls if call[0] == 'run' and 'push' in call[1]]
        self.assertEqual(len(pushes), 1)
        self.assertEqual(self.merge_requests(), [(
            'gh', 'pr', 'merge', '17', '--repo', release.REPO, '--auto', '--squash',
            '--match-head-commit', self.pr['head']['sha'],
        )])

    def test_release_request_runs_the_release_note_gate_before_auto_merge_is_enabled(self):
        self.gate.side_effect = ValueError('editorial pass missing')
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'true'}):
            with self.assertRaisesRegex(ValueError, 'editorial pass missing'):
                release.prepare()
        self.gate.assert_called_once_with(self.source)
        self.assertEqual(self.merge_requests(), [])
        self.assertIsNone(self.pr)

    def test_pushes_without_a_release_request_are_not_gated(self):
        self.gate.side_effect = ValueError('must not run')
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'false'}):
            release.prepare()
        self.gate.assert_not_called()
        self.assertEqual(self.pr['state'], 'open')

    def test_a_regenerated_head_with_armed_auto_merge_is_gated_and_disarmed_on_failure(self):
        release.prepare()
        self.pr['auto_merge'] = {'merge_method': 'squash'}
        release.git('switch', 'main')
        release.git('commit', '--allow-empty', '-m', 'feat: another actual change')
        self.source = release.git('rev-parse', 'HEAD')
        self.gate.side_effect = ValueError('editorial pass missing')
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'false'}):
            with self.assertRaises(ValueError):
                release.prepare()
        self.gate.assert_called_once_with(self.source)
        self.assertEqual([call for call in self.merge_requests() if '--disable-auto' in call],
                         [('gh', 'pr', 'merge', '17', '--repo', release.REPO, '--disable-auto')])

    def test_a_passing_gate_enables_auto_merge(self):
        with patch.dict(os.environ, {'OFP_RELEASE_MERGE': 'true'}):
            release.prepare()
        self.gate.assert_called_once_with(self.source)
        self.assertEqual(len(self.merge_requests()), 1)

    def test_release_note_gate_reports_the_script_output(self):
        failure = subprocess_result(1, 'Release-note gate: x\n', 'error: missing summary\n')
        with patch.object(release.subprocess, 'run', return_value=failure) as run_script, \
                patch('sys.stdout'), patch('sys.stderr') as stderr:
            with self.assertRaisesRegex(ValueError, 'editorial release-note pass'):
                REAL_GATE('abc')
        self.assertEqual(run_script.call_args.args[0][-3:], ['release-gate', '--revision', 'abc'])
        self.assertIn('missing summary', ''.join(call.args[0] for call in stderr.write.call_args_list))

    def test_advanced_main_regenerates_the_release_branch_and_invalidates_old_head(self):
        release.prepare()
        old_head = self.pr['head']['sha']
        release.git('switch', 'main')
        release.git('commit', '--allow-empty', '-m', 'feat: another actual change')
        self.source = release.git('rev-parse', 'HEAD')
        release.prepare()
        self.assertNotEqual(self.pr['head']['sha'], old_head)
        plan = release.parse_plan(self.pr['body'])
        self.assertEqual(plan['version'], '1.1.0')
        self.assertEqual(plan['source'], self.source)
        release.validate_commit(self.pr['head']['sha'], plan)

    def test_no_semantic_change_never_creates_a_release_pr(self):
        release.git('reset', '--hard', 'HEAD^')
        self.source = release.git('rev-parse', 'HEAD')
        release.prepare()
        self.assertIsNone(self.pr)
        self.assertIsNone(self.reference)
        self.assertIsNone(self.tag)

    def test_publishes_exact_checked_merge_and_recovers_tag_created_before_release_failure(self):
        self.merge_release()
        self.publish()
        self.assertEqual(self.tag['object']['sha'], self.pr['merge_commit_sha'])
        self.assertEqual(self.published['tag_name'], 'v1.0.1')
        mutations = [call for call in self.calls if call[:2] == ('api', 'git/refs')]
        self.assertEqual(len(mutations), 1)
        self.publish()
        self.assertEqual(len([call for call in self.calls if call[:2] == ('api', 'git/refs')]), 1)
        self.checks_pass = False
        self.publish()  # A historical rerun cannot block an already-published release.
        self.checks_pass = True
        self.published = None
        # Simulate another runner recovering the already-created remote tag.
        release.git('tag', '-d', 'v1.0.1')
        self.publish()
        self.assertEqual(self.published['tag_name'], 'v1.0.1')

    def test_failed_checks_and_conflicting_tags_cannot_publish(self):
        self.merge_release()
        self.checks_pass = False
        with self.assertRaisesRegex(ValueError, 'check has not passed'):
            self.publish()
        self.assertIsNone(self.tag)
        self.checks_pass = True
        self.tag = {'object': {'type': 'commit', 'sha': 'a' * 40}}
        with self.assertRaisesRegex(ValueError, 'points elsewhere'):
            self.publish()
        self.assertIsNone(self.published)

    def test_publisher_rechecks_ci_without_needing_admin_protection_access(self):
        self.merge_release()
        candidate = release.verify_release()
        reads = len([call for call in self.calls if call[0] == 'api' and
                     call[1].endswith('required_status_checks')])
        self.checks_pass = False
        with self.assertRaisesRegex(ValueError, 'check has not passed'):
            release.publish(candidate)
        self.assertIsNone(self.tag)
        self.checks_pass = True
        release.publish(candidate)
        self.assertEqual(len([call for call in self.calls if call[0] == 'api' and
                              call[1].endswith('required_status_checks')]), reads)

    def test_candidate_changes_after_verification_are_rejected_before_publication(self):
        self.merge_release()
        candidate = release.verify_release()
        candidate['sha'] = 'a' * 40
        with self.assertRaisesRegex(ValueError, 'changed after verification'):
            release.publish(candidate)
        self.assertIsNone(self.tag)

    def test_tampered_files_stale_source_and_non_squash_merges_are_rejected(self):
        self.merge_release()
        plan = release.parse_plan(self.pr['body'])
        sha = self.pr['merge_commit_sha']
        for mutation in [dict(plan, source='a' * 40),
                         dict(plan, files={**plan['files'], 'malicious.py': 'c' * 64}),
                         dict(plan, files={**plan['files'], 'backend/config/version.py': 'd' * 64})]:
            with self.assertRaises(ValueError):
                release.validate_commit(sha, mutation)
        altered = dict(plan, version='9.9.9')
        with self.assertRaises(ValueError):
            release.validate_commit(sha, altered)
        with patch.object(release, 'git', return_value=f'{sha} {plan["source"]} {"a" * 40}'), \
             self.assertRaises(ValueError):
            release.validate_commit(sha, plan)


    def test_hotfix_prerelease_on_production_backport_does_not_change_main_version(self):
        self.real_run('git', 'switch', '--detach', 'v1.0.0')
        self.real_run('git', 'commit', '--allow-empty', '-qm', 'fix: backport only')
        self.real_run('git', 'tag', 'v1.0.0-hotfix.1')
        self.real_run('git', 'switch', 'main')
        self.assertEqual(self.real_run('semantic-release', 'version', '--print'), '1.0.1')


class HotfixPublicationTests(unittest.TestCase):
    def setUp(self):
        from scripts.ci import hotfix_release

        self.hotfix = hotfix_release
        self.base, self.head, self.source, self.parent = ('a' * 40, 'b' * 40, 'c' * 40, 'd' * 40)
        self.tree = 'e' * 40
        self.frontend_changes = ''
        self.rules = [{'context': 'quality', 'app_id': 15368}]
        self.plan = {'tag': 'v1.2.3-hotfix.1', 'base': self.base, 'head': self.head,
                     'patches': [{'commit': self.source}], 'review_pr': 99}
        repo = {'full_name': release.REPO}
        self.pr = {'number': 99, 'user': {'id': 1}, 'state': 'open', 'draft': False, 'merged': False,
                   'head': {'sha': self.head, 'ref': 'hotfix/fix', 'repo': repo},
                   'base': {'sha': self.base, 'ref': 'hotfix/base', 'repo': repo}}

    def api(self, endpoint, payload=None, *, missing=False):
        if endpoint == 'releases/tags/v1.2.3':
            return {'tag_name': 'v1.2.3', 'draft': False, 'prerelease': False}
        if endpoint == 'branches/main/protection/required_status_checks':
            return {'strict': True, 'checks': self.rules}
        if endpoint == 'pulls/99':
            return self.pr
        raise AssertionError(endpoint)

    def git(self, *args):
        if args[0] in ('fetch', 'merge-base'):
            return ''
        if args == ('rev-parse', 'FETCH_HEAD'):
            return self.head
        if args == ('rev-parse', f'{self.source}^'):
            return self.parent
        if args[:2] == ('diff', '--name-only'):
            return self.frontend_changes
        if args[:2] == ('rev-list', '--first-parent'):
            return self.head
        if args[0] == 'rev-list':
            return f'{args[-1]} {self.base if args[-1] == self.head else self.parent}'
        if args[0] == 'merge-tree' or args == ('rev-parse', f'{self.head}^{{tree}}'):
            return self.tree
        raise AssertionError(args)

    def test_missing_plan_prevents_workflow_publication(self):
        with tempfile.TemporaryDirectory() as directory:
            plan = Path(directory) / 'hotfix_release_plan.json'
            output = Path(directory) / 'output'
            output.touch()
            with (
                patch.object(self.hotfix, 'PLAN', plan),
                patch.dict(os.environ, {'GITHUB_OUTPUT': str(output)}),
                patch.object(self.hotfix, 'verify') as verify,
                patch.object(self.hotfix, 'publish') as publish,
            ):
                self.hotfix.main(['verify'])
                self.assertEqual(output.read_text(encoding='utf-8'), '')
                with self.assertRaisesRegex(SystemExit, 'No reviewed hotfix release plan'):
                    self.hotfix.main(['publish'])
                verify.assert_not_called()
                publish.assert_not_called()

    def test_hotfix_checks_exact_tree_pr_base_and_successful_actions(self):
        with (
            patch.object(self.hotfix, 'tag_commit', return_value=self.base),
            patch.object(self.hotfix, 'api', side_effect=self.api),
            patch.object(self.hotfix, 'git', side_effect=self.git),
            patch.object(self.hotfix, 'blob', return_value=b'fixture'),
            patch.object(self.hotfix, 'versions', return_value='1.2.3'),
            patch.object(self.hotfix, 'validate_release_workflow', return_value=self.head),
            patch.object(self.hotfix, 'require_checks') as required,
            patch.object(self.hotfix, 'require_code_review') as require_code_review,
        ):
            self.assertEqual(self.hotfix.validate(self.plan), (self.plan['tag'], self.head))
            pr, rules = required.call_args.args
            self.assertEqual(pr['head']['sha'], self.head)
            contexts = [rule['context'] for rule in rules]
            self.assertIn('security-review-completion', contexts)
            self.assertIn('Full release E2E result', contexts)
            self.assertIn('backend-postgres-tests (15)', contexts)
            self.assertIn('backend-postgres-tests (16)', contexts)
            self.assertIn('backend-compatibility-tests (3.12)', contexts)
            self.assertIn('backend-compatibility-tests (3.14)', contexts)
            self.assertNotIn('backend-postgres-tests', contexts)
            self.assertNotIn('frontend-build', contexts)
            self.assertNotIn('Review dependency changes', contexts)
            self.frontend_changes = 'frontend/package-lock.json\nbackend/pdm.lock'
            with patch.object(self.hotfix, 'LEGACY_CI_SHA256', hashlib.sha256(b'fixture').hexdigest()):
                self.assertEqual(self.hotfix.validate(self.plan), (self.plan['tag'], self.head))
                legacy_contexts = [rule['context'] for rule in required.call_args.args[1]]
                self.assertIn('backend-postgres-tests', legacy_contexts)
                self.assertIn('frontend-build', legacy_contexts)
                self.assertNotIn('backend-postgres-tests (15)', legacy_contexts)
                self.assertIn('Review dependency changes', legacy_contexts)
                self.assertIn('npm audit (frontend)', legacy_contexts)
                self.assertIn('pip-audit (backend)', legacy_contexts)
            self.assertNotIn('postgres-migration-tests', contexts)
            self.assertTrue(all(rule['app_id'] == 15368 for rule in rules))
            self.assertEqual(required.call_args.kwargs['passing_conclusions'], {'success'})
            require_code_review.assert_called_with(self.pr)
            self.pr['head']['sha'] = 'f' * 40
            with self.assertRaisesRegex(ValueError, 'PR head and production base'):
                self.hotfix.validate(self.plan)

    def test_hotfix_with_the_migration_gate_requires_every_backend_check_to_succeed(self):
        ci_with_gate = b'jobs:\n  backend-postgres-tests:\n    needs: changes\n  postgres-migration-tests:\n    if: always()\n'
        with (
            patch.object(self.hotfix, 'tag_commit', return_value=self.base),
            patch.object(self.hotfix, 'api', side_effect=self.api),
            patch.object(self.hotfix, 'git', side_effect=self.git),
            patch.object(self.hotfix, 'blob', return_value=ci_with_gate),
            patch.object(self.hotfix, 'versions', return_value='1.2.3'),
            patch.object(self.hotfix, 'validate_release_workflow', return_value=self.head),
            patch.object(self.hotfix, 'require_checks') as required,
            patch.object(self.hotfix, 'require_code_review'),
        ):
            self.hotfix.validate(self.plan)
            contexts = [rule['context'] for rule in required.call_args.args[1]]
            # The aggregate gate reports skipped for an irrelevant change, so a hotfix also needs the
            # underlying jobs, which only the success conclusion satisfies.
            for check in ('postgres-migration-tests', 'backend-postgres-migration-tests (15)',
                          'backend-postgres-migration-tests (16)', 'backend-postgres-tests (15)',
                          'backend-postgres-tests (16)', 'backend-compatibility-tests (3.12)',
                          'backend-compatibility-tests (3.14)', 'backend-tests'):
                self.assertIn(check, contexts)
            self.assertEqual(required.call_args.kwargs['passing_conclusions'], {'success'})

    def test_a_skipped_check_is_not_hotfix_evidence(self):
        check = {'id': 1, 'name': 'backend-postgres-migration-tests (16)', 'status': 'completed',
                 'conclusion': 'skipped', 'app': {'id': 15368}}
        rules = [{'context': check['name'], 'app_id': 15368}]
        pr = {'head': {'sha': self.head}}
        with patch.object(release, 'run', return_value=json.dumps(check)):
            release.require_checks(pr, rules)
            with self.assertRaisesRegex(ValueError, 'has not passed'):
                release.require_checks(pr, rules, passing_conclusions=frozenset({'success'}))

    def test_code_review_requires_exact_successful_claude_job_and_clean_summary(self):
        pull = {'number': 99, 'head': {'sha': self.head}, 'base': {'sha': self.base}}
        run = {'id': 123, 'run_attempt': 2, 'head_sha': self.head, 'pull_requests': [pull],
               'path': self.hotfix.CODE_REVIEW_WORKFLOW}
        step = {'name': 'Run Claude code review', 'conclusion': 'success',
                'started_at': '2026-12-03T06:00:00Z', 'completed_at': '2026-12-03T06:02:00Z'}
        job = {'name': 'Claude code review', 'head_sha': self.head, 'conclusion': 'success', 'steps': [step]}
        clean_body = 'Claude code review found no issues.'
        report = {'body': clean_body, 'node_id': 'comment-id', 'created_at': '2026-12-03T06:01:00Z',
                  'user': {'id': self.hotfix.CLAUDE_BOT_ID},
                  'performed_via_github_app': {'id': self.hotfix.CLAUDE_APP_ID}}
        comment = {'body': clean_body, 'lastEditedAt': None, 'editor': None}
        endpoints = {'pulls/99/reviews?per_page=100': [],
                     f'actions/workflows/claude-pr.yml/runs?event=pull_request&head_sha={self.head}&per_page=100':
                         {'workflow_runs': [run]},
                     'actions/runs/123/attempts/2/jobs?per_page=100': {'jobs': [job]},
                     f'issues/99/comments?since={step["started_at"]}&per_page=100': [report]}
        with (
            patch.object(self.hotfix, 'blob', return_value=b'trusted workflow'),
            patch.object(self.hotfix, 'api', side_effect=endpoints.__getitem__),
            patch.object(self.hotfix, 'run', side_effect=lambda *args: json.dumps({'data': {'node': comment}})),
        ):
            self.hotfix.require_code_review(self.pr)
            pull['base']['sha'] = 'f' * 40
            with self.assertRaisesRegex(ValueError, 'completed independent code review'):
                self.hotfix.require_code_review(self.pr)
            pull['base']['sha'] = self.base
            step['conclusion'] = 'skipped'
            with self.assertRaisesRegex(ValueError, 'completed independent code review'):
                self.hotfix.require_code_review(self.pr)
            step['conclusion'] = 'success'
            report['body'] = 'One workflow finding could not be fixed.'
            with self.assertRaisesRegex(ValueError, 'completed independent code review'):
                self.hotfix.require_code_review(self.pr)
            report['body'] = clean_body
            comment['lastEditedAt'] = '2026-12-03T06:01:10Z'
            with self.assertRaisesRegex(ValueError, 'completed independent code review'):
                self.hotfix.require_code_review(self.pr)
            comment['lastEditedAt'] = None
            report['performed_via_github_app']['id'] = 1
            with self.assertRaisesRegex(ValueError, 'completed independent code review'):
                self.hotfix.require_code_review(self.pr)

    def test_owner_code_review_requires_independence_current_head_and_active_approval(self):
        approval = {'user': {'id': 2, 'type': 'User'}, 'author_association': 'OWNER',
                    'commit_id': self.head, 'state': 'APPROVED'}
        reviews = [approval]
        with (
            patch.object(self.hotfix, 'blob', side_effect=[b'candidate', b'trusted'] * 3),
            patch.object(self.hotfix, 'api', return_value=reviews),
        ):
            self.hotfix.require_code_review(self.pr)
            approval['commit_id'] = 'f' * 40
            with self.assertRaisesRegex(ValueError, 'independent owner approval'):
                self.hotfix.require_code_review(self.pr)
            approval['commit_id'] = self.head
            reviews.append({**approval, 'state': 'CHANGES_REQUESTED'})
            with self.assertRaisesRegex(ValueError, 'independent owner approval'):
                self.hotfix.require_code_review(self.pr)
            reviews.pop()
            approval['user']['id'] = self.pr['user']['id']
            with self.assertRaisesRegex(ValueError, 'independent owner approval'):
                self.hotfix.require_code_review(self.pr)

    def test_live_required_checks_keep_their_app_and_require_reviewed_browser_coverage(self):
        rules = [*self.rules, {'context': 'new required check', 'app_id': 12345},
                 {'context': 'e2e (shard 2/3)', 'app_id': 12345},
                 {'context': 'e2e (shard 2/3)', 'app_id': 15368}]
        approved = hashlib.sha256(b'reviewed smoke workflow').hexdigest()
        with (
            patch.object(self.hotfix, 'PR_SMOKE_SHA256', approved),
            patch.object(self.hotfix, 'blob', return_value=b'reviewed smoke workflow') as blob,
            patch.object(self.hotfix, 'require_checks') as required,
        ):
            self.hotfix.require_hotfix_checks(self.pr, rules, ('Full release E2E result',))
            contexts = {(rule['context'], rule['app_id']) for rule in required.call_args.args[1]}
            self.assertIn(('new required check', 12345), contexts)
            self.assertIn(('e2e (shard 2/3)', 12345), contexts)
            self.assertNotIn(('e2e (shard 2/3)', 15368), contexts)
            self.assertEqual({rule for rule in contexts if rule[0].startswith('Full Chromium')},
                             {(f'Full Chromium (shard {i}/4)', 15368) for i in range(1, 5)})
            self.assertIn(('Full release E2E result', 15368), contexts)
            blob.return_value = b'changed smoke workflow'
            with self.assertRaisesRegex(ValueError, 'changed its PR smoke workflow'):
                self.hotfix.require_hotfix_checks(self.pr, rules, ())
        with self.assertRaisesRegex(ValueError, 'app-bound'):
            self.hotfix.require_hotfix_checks(self.pr, [{'context': 'fake', 'app_id': -1}], ())
        with patch.object(self.hotfix, 'api', return_value={'strict': False, 'checks': self.rules}):
            with self.assertRaisesRegex(ValueError, 'Strict main branch protection'):
                self.hotfix.read_protection()

    def test_same_patch_with_extra_changes_is_rejected(self):
        def different_tree(*args):
            return 'f' * 40 if args[0] == 'merge-tree' else self.git(*args)

        with (
            patch.object(self.hotfix, 'tag_commit', return_value=self.base),
            patch.object(self.hotfix, 'api', side_effect=self.api),
            patch.object(self.hotfix, 'git', side_effect=different_tree),
            patch.object(self.hotfix, 'validate_release_workflow', return_value=self.head),
        ):
            with self.assertRaisesRegex(ValueError, 'unchanged cherry-pick'):
                self.hotfix.validate(self.plan)

    def test_release_e2e_pin_allows_only_the_reviewed_action_pins(self):
        path = self.hotfix.RELEASE_WORKFLOW
        original = b'        uses: actions/checkout@v7\n'
        pinned = b'        uses: actions/checkout@' + b'1' * 40 + b' # v7\n'
        with (
            patch.object(self.hotfix, 'blob', side_effect=[pinned, pinned, original]),
            patch.object(self.hotfix, 'git', side_effect=[f'{self.head} {self.parent}', path]),
        ):
            self.assertEqual(self.hotfix.validate_release_workflow(self.head, True), self.parent)
        with (
            patch.object(self.hotfix, 'blob', side_effect=[pinned, pinned]),
            patch.object(self.hotfix, 'git', side_effect=[f'{self.head} {self.parent}', f'{path}\nbackend/sneak.py']),
            self.assertRaisesRegex(ValueError, 'only its workflow'),
        ):
            self.hotfix.validate_release_workflow(self.head, True)
        with (
            patch.object(self.hotfix, 'blob', return_value=original),
            self.assertRaisesRegex(ValueError, 'full commit pins'),
        ):
            self.hotfix.validate_release_workflow(self.head, False)
        changed = pinned + b'        run: new-step\n'
        with (
            patch.object(self.hotfix, 'blob', side_effect=[changed, changed, original]),
            patch.object(self.hotfix, 'git', side_effect=[f'{self.head} {self.parent}', path]),
            self.assertRaisesRegex(ValueError, 'only replace action tags'),
        ):
            self.hotfix.validate_release_workflow(self.head, True)

    def test_selected_paths_must_match_source_and_leave_other_paths_out(self):
        approved = 'frontend/src/tooltip.ts'
        changed = [approved]
        expected_diff = ''

        def selected_git(*args):
            if args[:3] == ('diff', '--name-only', '--no-renames'):
                return '\n'.join(changed)
            if args[:3] == ('--literal-pathspecs', 'diff', '--name-only'):
                self.assertEqual(args[-1], approved)
                return expected_diff
            return self.git(*args)

        patches = [{'commit': self.source, 'paths': [approved]}]
        with patch.object(self.hotfix, 'git', side_effect=selected_git):
            self.hotfix.validate_backports(self.base, self.head, patches)
            changed.append('frontend/src/unapproved.ts')
            with self.assertRaisesRegex(ValueError, 'reviewed source paths'):
                self.hotfix.validate_backports(self.base, self.head, patches)
            changed.pop()
            expected_diff = approved
            with self.assertRaisesRegex(ValueError, 'reviewed source paths'):
                self.hotfix.validate_backports(self.base, self.head, patches)

    def test_publication_creates_only_exact_hotfix_tag_and_prerelease(self):
        tag = self.plan['tag']
        candidate = {'tag': tag, 'head': self.head, 'main': self.parent, 'required_checks': self.rules}
        with (
            patch.object(self.hotfix, 'validate', return_value=(tag, self.head)),
            patch.object(self.hotfix, 'tag_commit', side_effect=[None, self.head]),
            patch.object(self.hotfix, 'git', return_value=self.parent),
            patch.object(self.hotfix, 'api', side_effect=[None, {'object': {'sha': self.parent}}, {}, {}]) as api,
            patch.object(self.hotfix, 'read_protection', return_value=self.rules) as policy,
        ):
            self.hotfix.publish(self.plan, candidate, 'read-only-in-tests')
            policy.assert_called_once_with('read-only-in-tests')
            self.assertEqual(api.call_args_list[2].args, ('git/refs', {'ref': f'refs/tags/{tag}', 'sha': self.head}))
            endpoint, release_fields = api.call_args_list[3].args
            self.assertEqual(endpoint, 'releases')
            self.assertEqual(release_fields['target_commitish'], self.head)
            self.assertTrue(release_fields['prerelease'])
            self.assertEqual(release_fields['make_latest'], 'false')
        with (
            patch.object(self.hotfix, 'validate', return_value=(tag, self.head)),
            patch.object(self.hotfix, 'tag_commit', return_value=self.base),
            patch.object(self.hotfix, 'git', return_value=self.parent),
            patch.object(self.hotfix, 'api') as api,
        ):
            with self.assertRaisesRegex(ValueError, 'it will not be moved'):
                self.hotfix.publish(self.plan, candidate, 'read-only-in-tests')
            api.assert_not_called()
        with (
            patch.object(self.hotfix, 'validate', return_value=(tag, self.head)),
            patch.object(self.hotfix, 'tag_commit', return_value=None),
            patch.object(self.hotfix, 'git', return_value=self.parent),
            patch.object(self.hotfix, 'api', side_effect=[None, {'object': {'sha': self.parent}}]) as api,
            patch.object(self.hotfix, 'read_protection', return_value=[{'context': 'new rule', 'app_id': 15368}]),
        ):
            with self.assertRaisesRegex(ValueError, 'protection changed'):
                self.hotfix.publish(self.plan, candidate, 'read-only-in-tests')
            self.assertEqual(len(api.call_args_list), 2)


if __name__ == '__main__':
    unittest.main()
