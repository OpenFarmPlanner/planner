"""Publish the exact backport named by a protected main-branch release plan."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from scripts.ci.release_pr import REPO, VERSION, api, blob, git, require_checks, versions

PLAN = Path('scripts/ci/hotfix_release_plan.json')
CHECKS = ('quality', 'security-review-completion', 'backend-tests',
          'frontend-build',
          'frontend-tests (1)', 'frontend-tests (2)', 'frontend-tests (3)',
          'Analyze (python)', 'Analyze (javascript-typescript)', 'Full release E2E result')
# The base of the #1985 backport predates the required PostgreSQL matrix.
LEGACY_CI_SHA256 = '876ceb8522d49df2bf01a8bf7f787f371bc710353fac5c67ed88436937dca92c'
GITHUB_ACTIONS_APP = 15368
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


def validate(plan: dict) -> tuple[str, str]:
    if set(plan) != {'tag', 'base', 'head', 'source', 'review_pr'}:
        raise ValueError('Invalid hotfix release plan.')
    tag, base, head, source, number = (plan[key] for key in ('tag', 'base', 'head', 'source', 'review_pr'))
    if (not all(isinstance(value, str) and SHA.fullmatch(value) for value in (base, head, source))
            or not isinstance(tag, str) or not (tag_match := TAG.fullmatch(tag))
            or type(number) is not int or number < 1):
        raise ValueError('Invalid hotfix release coordinates.')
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
    git('merge-base', '--is-ancestor', source, 'HEAD')
    source_parent = git('rev-parse', f'{source}^')
    for commit, parent in ((head, base), (source, source_parent)):
        if git('rev-list', '--parents', '-n', '1', commit).split() != [commit, parent]:
            raise ValueError('Expected a single-parent backport and source commit.')
    expected_tree = git('merge-tree', '--write-tree', f'--merge-base={source_parent}', base, source)
    if expected_tree != git('rev-parse', f'{head}^{{tree}}'):
        raise ValueError('Hotfix must be an unchanged cherry-pick of its source on main.')
    if versions(blob(head, 'backend/config/version.py'), blob(head, 'backend/pyproject.toml')) != tag_match[1]:
        raise ValueError('Hotfix must retain the backend version of the stable production base.')
    workflow = '.github/workflows/release-e2e.yml'
    if blob(head, workflow) != blob('HEAD', workflow):
        raise ValueError('Hotfix must carry the currently reviewed release E2E workflow.')
    ci_digest = hashlib.sha256(blob(head, '.github/workflows/ci.yml')).hexdigest()
    postgres_checks = (('backend-postgres-tests',) if ci_digest == LEGACY_CI_SHA256 else
                       ('backend-postgres-tests (15)', 'backend-postgres-tests (16)'))
    require_checks(pr, [{'context': check, 'app_id': GITHUB_ACTIONS_APP}
                        for check in (*CHECKS, *postgres_checks)],
                   passing_conclusions=frozenset({'success'}))
    return tag, head


def publish(plan: dict) -> None:
    tag, head = validate(plan)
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
    if reference is None:
        api('git/refs', {'ref': f'refs/tags/{tag}', 'sha': head})
    if tag_commit(tag) != head:
        raise ValueError('Canonical hotfix tag does not identify the verified commit.')
    api('releases', {'tag_name': tag, 'target_commitish': head, 'name': tag,
                     'prerelease': True, 'make_latest': 'false',
                     'body': f'Backport of `{plan["source"]}` on `{plan["base"]}`. '
                             f'Review and CI: #{plan["review_pr"]}. Exact commit: `{head}`.'})
    print(f'Published {tag} at {head}.')


if __name__ == '__main__':
    publish(json.loads(PLAN.read_text(encoding='utf-8')))
