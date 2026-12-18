"""Publish the exact backport named by a protected main-branch release plan."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import re
from pathlib import Path

from scripts.ci.release_pr import REPO, VERSION, api, blob, git, require_checks, run, versions

PLAN = Path('scripts/ci/hotfix_release_plan.json')
RELEASE_WORKFLOW = '.github/workflows/release-e2e.yml'
CODE_REVIEW_WORKFLOW = '.github/workflows/claude-pr.yml'
CLAUDE_BOT_ID = 209825114
CLAUDE_APP_ID = 1236702
CHECKS = ('quality', 'security-review-completion', 'backend-tests',
          'backend-compatibility-tests (3.12)', 'backend-compatibility-tests (3.14)',
          'frontend-tests (1)', 'frontend-tests (2)', 'frontend-tests (3)',
          'Analyze (python)', 'Analyze (javascript-typescript)', 'Full release E2E result')
# This reviewed CI workflow predates the required PostgreSQL matrix.
LEGACY_CI_SHA256 = '876ceb8522d49df2bf01a8bf7f787f371bc710353fac5c67ed88436937dca92c'
# A CI workflow that defines this job (#2768) runs the PostgreSQL migration tests
# only when relevant and reports one check for them on every PR. A protected
# hotfix PR (base `hotfix/*`) runs every backend job, and each must have succeeded.
MIGRATION_GATE_JOB = re.compile(rb'(?m)^  postgres-migration-tests:\s*$')
MIGRATION_CHECKS = ('postgres-migration-tests',
                    'backend-postgres-migration-tests (15)', 'backend-postgres-migration-tests (16)')
GITHUB_ACTIONS_APP = 15368
# The three main-only smoke journeys are covered by the entire full matrix.
PR_SMOKE_CHECKS = frozenset(f'e2e (shard {i}/3)' for i in range(1, 4))
FULL_RELEASE_SHARDS = tuple(f'Full Chromium (shard {i}/4)' for i in range(1, 5))
PR_SMOKE_SHA256 = 'b0fed6978d540746db2544f5298648c01f8f43fdebb53aac2d81e9722410dfde'
SHA = re.compile(r'[0-9a-f]{40}')
TAG = re.compile(rf'v({VERSION})-hotfix\.([1-9][0-9]*)')


def tag_commit(tag: str) -> str | None:
    ref = api(f'git/ref/tags/{tag}', missing=True)
    if ref is None:
        return None
    target = ref['object']
    if target['type'] == 'tag':
        target = api(f'git/tags/{target["sha"]}')['object']
    if target['type'] != 'commit' or not SHA.fullmatch(target['sha']):
        raise ValueError('Tag does not point to a commit.')
    return target['sha']


def validate_backports(base: str, head: str, patches: list[dict]) -> None:
    commits = git('rev-list', '--first-parent', '--reverse', f'{base}..{head}').splitlines()
    if len(commits) != len(patches):
        raise ValueError('Hotfix commit count must match the reviewed patches.')
    previous = base
    for backport, patch in zip(commits, patches, strict=True):
        source = patch['commit']
        git('merge-base', '--is-ancestor', source, 'HEAD')
        source_parent = git('rev-parse', f'{source}^')
        for commit, parent in ((backport, previous), (source, source_parent)):
            if git('rev-list', '--parents', '-n', '1', commit).split() != [commit, parent]:
                raise ValueError('Expected a single-parent backport and source commit.')
        expected_tree = git('merge-tree', '--write-tree', f'--merge-base={source_parent}', previous, source)
        if 'paths' in patch:
            paths = patch['paths']
            changed = git('diff', '--name-only', '--no-renames', previous, backport).splitlines()
            if set(changed) != set(paths) or git(
                '--literal-pathspecs', 'diff', '--name-only', expected_tree, backport, '--', *paths,
            ):
                raise ValueError('Hotfix must exactly match the reviewed source paths.')
        elif expected_tree != git('rev-parse', f'{backport}^{{tree}}'):
            raise ValueError('Hotfix must be an unchanged cherry-pick of its source on main.')
        previous = backport


def validate_release_workflow(head: str, pin_update: bool) -> str:
    workflow = blob(head, RELEASE_WORKFLOW)
    if workflow != blob('HEAD', RELEASE_WORKFLOW):
        raise ValueError('Hotfix must carry the currently reviewed release E2E workflow.')
    actions = re.findall(rb'(?m)^\s*(?:-\s*)?uses:\s*(\S+)', workflow)
    if not actions or any(not re.fullmatch(rb'[^@]+@[0-9a-f]{40}', action) for action in actions):
        raise ValueError('Release E2E actions must use full commit pins.')
    if not pin_update:
        return head

    commits = git('rev-list', '--parents', '-n', '1', head).split()
    if len(commits) != 2 or commits[0] != head:
        raise ValueError('Expected a single-parent release E2E pin commit.')
    parent = commits[1]
    if git('diff', '--name-only', '--no-renames', parent, head) != RELEASE_WORKFLOW:
        raise ValueError('The release E2E pin commit may change only its workflow.')
    original = re.sub(rb'(?m)(uses:[ \t]+[^\s@]+)@[0-9a-f]{40} # (v[0-9]+)$', rb'\1@\2', workflow)
    if original != blob(parent, RELEASE_WORKFLOW):
        raise ValueError('The release E2E change must only replace action tags with commit pins.')
    return parent


def read_protection(read_token: str | None = None) -> list[dict]:
    endpoint = 'branches/main/protection/required_status_checks'
    protection = api(endpoint) if read_token is None else api(endpoint, read_token=read_token)
    if protection.get('strict') is not True:
        raise ValueError('Strict main branch protection is required.')
    return protection.get('checks', [])


def require_hotfix_checks(pr: dict, rules: list[dict], supplemental: tuple[str, ...]) -> None:
    if not rules or any(not rule.get('context') or type(rule.get('app_id')) is not int
                        or rule['app_id'] <= 0 for rule in rules):
        raise ValueError('Main must have app-bound required checks.')
    contexts = {(rule['context'], rule['app_id']) for rule in rules}
    smoke_contexts = {(name, GITHUB_ACTIONS_APP) for name in PR_SMOKE_CHECKS}
    if contexts & smoke_contexts:
        smoke = blob('HEAD', '.github/workflows/e2e.yml')
        if hashlib.sha256(smoke).hexdigest() != PR_SMOKE_SHA256:
            raise ValueError('Main changed its PR smoke workflow. Review the full Chromium check mapping.')
        contexts.difference_update(smoke_contexts)
    contexts.update((name, GITHUB_ACTIONS_APP) for name in (*FULL_RELEASE_SHARDS, *supplemental))
    require_checks(pr, [{'context': context, 'app_id': app_id} for context, app_id in sorted(contexts)],
                   passing_conclusions=frozenset({'success'}))


def clean_claude_review(number: int, step: dict, head: str) -> bool:
    comments = api(f'issues/{number}/comments?since={step["started_at"]}&per_page=100')
    reports = [comment for comment in comments if
               (comment.get('user') or {}).get('id') == CLAUDE_BOT_ID
               and (comment.get('performed_via_github_app') or {}).get('id') == CLAUDE_APP_ID
               and step['started_at'] <= comment['created_at'] <= step['completed_at']]
    if len(comments) >= 100 or len(reports) != 1:
        return False
    report = reports[0]
    message = re.fullmatch(r'Claude code review found no issues(?: \(reviewed head ([0-9a-f]{7,40})\))?\.',
                           report['body'].strip())
    if message is None or (message[1] and not head.startswith(message[1])):
        return False
    result = json.loads(run(
        'gh', 'api', 'graphql', '-f', 'query=query($id: ID!) { node(id: $id) { '
        '... on IssueComment { body lastEditedAt editor { __typename } } } }',
        '-f', f'id={report["node_id"]}',
    ))['data']['node']
    return result == {'body': report['body'], 'lastEditedAt': None, 'editor': None}


def require_code_review(pr: dict) -> None:
    number, head, base = pr['number'], pr['head']['sha'], pr['base']['sha']
    reviews = api(f'pulls/{number}/reviews?per_page=100')
    if len(reviews) < 100:
        decisions = {review['user']['id']: review for review in reviews
                     if review['state'] in {'APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'}
                     and review['user']['type'] == 'User' and review['user']['id'] != pr['user']['id']
                     and review['author_association'] == 'OWNER'}
        if (not any(review['state'] == 'CHANGES_REQUESTED' for review in decisions.values())
                and any(review['state'] == 'APPROVED' and review['commit_id'] == head
                        for review in decisions.values())):
            return

    if blob(head, CODE_REVIEW_WORKFLOW) != blob('HEAD', CODE_REVIEW_WORKFLOW):
        raise ValueError('The backport needs the trusted code review workflow or independent owner approval.')
    runs = api(f'actions/workflows/claude-pr.yml/runs?event=pull_request&head_sha={head}&per_page=100')
    for review_run in runs['workflow_runs']:
        if (review_run['head_sha'] != head or review_run['path'] != CODE_REVIEW_WORKFLOW
                or not any(pull['number'] == number and pull['head']['sha'] == head
                           and pull['base']['sha'] == base for pull in review_run['pull_requests'])):
            continue
        jobs = api(f'actions/runs/{review_run["id"]}/attempts/{review_run["run_attempt"]}/jobs?per_page=100')
        if any(job['name'] == 'Claude code review' and job['head_sha'] == head
               and job['conclusion'] == 'success'
               and any(step['name'] == 'Run Claude code review' and step['conclusion'] == 'success'
                       and clean_claude_review(number, step, head)
                       for step in job['steps']) for job in jobs['jobs']):
            return
    raise ValueError('The exact hotfix head needs a clean, completed independent code review.')


def postgres_check_names(ci_workflow: bytes, ci_digest: str) -> tuple[str, ...]:
    """The PostgreSQL checks that the hotfix's own CI workflow reports."""
    if ci_digest == LEGACY_CI_SHA256:
        return ('backend-postgres-tests',)
    checks = ('backend-postgres-tests (15)', 'backend-postgres-tests (16)')
    return (*checks, *MIGRATION_CHECKS) if MIGRATION_GATE_JOB.search(ci_workflow) else checks


def validate(plan: dict, *, required_checks: list[dict] | None = None) -> tuple[str, str]:
    fields = {'tag', 'base', 'head', 'patches', 'review_pr'}
    if set(plan) not in (fields, fields | {'pin_release_e2e'}) or type(plan.get('pin_release_e2e', False)) is not bool:
        raise ValueError('Invalid hotfix release plan.')
    tag, base, head, patches, number = (plan[key] for key in ('tag', 'base', 'head', 'patches', 'review_pr'))
    if (not all(isinstance(value, str) and SHA.fullmatch(value) for value in (base, head))
            or not isinstance(tag, str) or not (tag_match := TAG.fullmatch(tag))
            or type(number) is not int or number < 1):
        raise ValueError('Invalid hotfix release coordinates.')
    if not isinstance(patches, list) or not patches:
        raise ValueError('Expected at least one approved backport.')
    for patch in patches:
        if (not isinstance(patch, dict) or set(patch) not in ({'commit'}, {'commit', 'paths'})
                or not isinstance(patch['commit'], str) or not SHA.fullmatch(patch['commit'])):
            raise ValueError('Invalid hotfix source commit.')
        if 'paths' in patch:
            paths = patch['paths']
            if (not isinstance(paths, list) or not paths
                    or not all(isinstance(path, str) and re.fullmatch(r'[A-Za-z0-9._/-]+', path)
                               and all(part not in ('', '.', '..') for part in path.split('/'))
                               for path in paths)
                    or len(set(paths)) != len(paths)):
                raise ValueError('Invalid hotfix source paths.')
    base_tag = f'v{tag_match[1]}'
    if tag_commit(base_tag) != base:
        raise ValueError('Production base does not match the canonical stable tag.')
    base_release = api(f'releases/tags/{base_tag}')
    if base_release['tag_name'] != base_tag or base_release['draft'] or base_release['prerelease']:
        raise ValueError('Production base must be a published stable release.')

    pr = api(f'pulls/{number}')
    if (pr['state'] != 'open' or pr['draft'] or pr['merged'] or pr['head']['sha'] != head
            or pr['base']['sha'] != base or pr['head']['repo']['full_name'] != REPO
            or pr['base']['repo']['full_name'] != REPO or not pr['head']['ref'].startswith('hotfix/')
            or not pr['base']['ref'].startswith('hotfix/')):
        raise ValueError('Review PR head and production base must match the release plan.')
    git('fetch', '--no-tags', 'origin', f'refs/pull/{number}/head')
    if git('rev-parse', 'FETCH_HEAD') != head:
        raise ValueError('Review PR changed while fetching the candidate.')
    git('merge-base', '--is-ancestor', base, 'HEAD')
    backport_head = validate_release_workflow(head, plan.get('pin_release_e2e', False))
    validate_backports(base, backport_head, patches)
    if versions(blob(head, 'backend/config/version.py'), blob(head, 'backend/pyproject.toml')) != tag_match[1]:
        raise ValueError('Hotfix must retain the backend version of the stable production base.')
    ci_workflow = blob(head, '.github/workflows/ci.yml')
    postgres_checks = postgres_check_names(ci_workflow, hashlib.sha256(ci_workflow).hexdigest())
    changed = set(git('diff', '--name-only', '--no-renames', base, head).splitlines())
    supplemental = [*CHECKS, *postgres_checks]
    if any(path.startswith('frontend/') or path == '.github/workflows/frontend-build.yml' for path in changed):
        supplemental.append('frontend-build')
    if changed & {'backend/pyproject.toml', 'backend/pdm.lock'}:
        supplemental.extend(('Review dependency changes', 'pip-audit (backend)'))
    if changed & {'frontend/package.json', 'frontend/package-lock.json'}:
        supplemental.extend(('Review dependency changes', 'npm audit (frontend)'))
    rules = read_protection() if required_checks is None else required_checks
    require_hotfix_checks(pr, rules, tuple(supplemental))
    require_code_review(pr)
    return tag, head


def verify(plan: dict) -> None:
    rules = read_protection()
    tag, head = validate(plan, required_checks=rules)
    candidate = {'tag': tag, 'head': head, 'main': git('rev-parse', 'HEAD'), 'required_checks': rules}
    with Path(os.environ['GITHUB_OUTPUT']).open('a', encoding='utf-8') as output:
        output.write(f'candidate={json.dumps(candidate, separators=(",", ":"))}\n')


def publish(plan: dict, candidate: dict, policy_token: str) -> None:
    if candidate['main'] != git('rev-parse', 'HEAD'):
        raise ValueError('Publication must use the exact verified plan commit.')
    tag, head = validate(plan, required_checks=candidate['required_checks'])
    if (tag, head) != (candidate['tag'], candidate['head']):
        raise ValueError('Verified hotfix identity changed before publication.')
    reference = tag_commit(tag)
    if reference is not None and reference != head:
        raise ValueError('Existing hotfix tag points elsewhere; it will not be moved.')
    published = api(f'releases/tags/{tag}', missing=True)
    if published is not None:
        if reference is None or published['tag_name'] != tag or published['draft'] or not published['prerelease']:
            raise ValueError('Existing release is not the expected published hotfix.')
        print(f'{tag} is already published at {head}.')
        return
    if api('git/ref/heads/main')['object']['sha'] != git('rev-parse', 'HEAD'):
        raise ValueError('Main advanced since the protected plan was checked out.')
    if not policy_token or read_protection(policy_token) != candidate['required_checks']:
        raise ValueError('Main branch protection changed since verification. Rerun the whole workflow.')
    if reference is None:
        api('git/refs', {'ref': f'refs/tags/{tag}', 'sha': head})
    if tag_commit(tag) != head:
        raise ValueError('Canonical hotfix tag does not identify the verified commit.')
    sources = ', '.join(f'`{patch["commit"]}`' for patch in plan['patches'])
    api('releases', {'tag_name': tag, 'target_commitish': head, 'name': tag,
                     'prerelease': True, 'make_latest': 'false',
                     'body': f'Backports of {sources} on `{plan["base"]}`. '
                             f'Review and CI: #{plan["review_pr"]}. Exact commit: `{head}`.'})
    print(f'Published {tag} at {head}.')


def main(args: list[str]) -> None:
    if args not in (['verify'], ['publish']):
        raise SystemExit('Specify verify or publish.')
    try:
        plan = json.loads(PLAN.read_text(encoding='utf-8'))
    except FileNotFoundError:
        if args == ['publish']:
            raise SystemExit('No reviewed hotfix release plan to publish.') from None
        print('No reviewed hotfix release plan to verify.')
        return

    if args == ['verify']:
        verify(plan)
    else:
        policy_token = os.environ.pop('OFP_POLICY_READ_TOKEN')
        publish(plan, json.loads(os.environ['OFP_HOTFIX_CANDIDATE']), policy_token)


if __name__ == '__main__':
    main(sys.argv[1:])
