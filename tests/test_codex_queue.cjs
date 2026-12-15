const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function workflow(name) {
  const yaml = fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8');
  const lines = yaml.match(/^\s+script: \|\n([\s\S]*)$/m)[1].trimEnd().split('\n');
  const indent = lines[0].search(/\S/);
  const script = lines.map(line => line.slice(indent)).join('\n');
  const condition = yaml.match(/    if: >-\n([\s\S]*?)(?=\n    \S)/)[1].trim();
  return { yaml, evaluate: new AsyncFunction('github', 'context', 'core', script),
    shouldRun: new Function('github', `return (${condition});`) };
}
const queue = workflow('work-queue');
const parent = workflow('issue-parent-link');
const notFound = () => Object.assign(new Error('missing'), { status: 404 });
const context = { repo: { owner: 'owner', repo: 'repo' } };
const core = failures => ({ info() {}, setFailed: message => failures.push(message) });

function fixture({ body = '## Ordered work items\n- [ ] #3\n- [ ] #4\n\n## Notes\n- [ ] #99',
  states = {}, current = [], queueState = 'open', pulls = {} } = {}) {
  const changes = [], failures = [];
  const item = number => ({ number, state: 'open', labels: [], ...states[number] });
  const github = { rest: { issues: {
    get: async ({ issue_number: number }) => {
      if (number === 1058) return { data: { state: queueState, body } };
      if (states[number] === 'missing') throw notFound();
      return { data: item(number) };
    },
    listForRepo() {},
    removeLabel: async ({ issue_number, name }) => changes.push(['remove', issue_number, name]),
    addLabels: async ({ issue_number, labels }) => changes.push(['add', issue_number, labels]),
    getLabel: async () => ({ data: {} }),
    createLabel: async ({ name }) => changes.push(['create', name]),
  }, pulls: { get: async ({ pull_number }) => ({ data: { state: 'open', ...pulls[pull_number] } }) } },
  paginate: async (_method, params) => current.filter(issue =>
    issue.labels.includes(params.labels) && (params.state === 'all' || issue.state !== 'closed')) };
  return { changes, failures, github, run: () => queue.evaluate(github, context, core(failures)) };
}

test('queue selects first eligible item and migrates obsolete markers including closed issues', async () => {
  const f = fixture({ current: [{ number: 9, state: 'closed', labels: ['queue:next', 'codex:next'] }] });
  await f.run();
  assert.deepEqual(f.changes, [['remove', 9, 'codex:next'], ['remove', 9, 'queue:next'], ['add', 3, ['queue:next']]]);
});

test('closed, blocked and needs-decision issues are skipped and headings bound the list', async () => {
  for (const state of [{ state: 'closed' }, { labels: [{ name: 'blocked' }] }, { labels: ['NEEDS-DECISION'] }]) {
    const f = fixture({ states: { 3: state } });
    await f.run();
    assert.deepEqual(f.changes, [['add', 4, ['queue:next']]]);
  }
  const f = fixture({ states: { 3: { state: 'closed' }, 4: { state: 'closed' } },
    current: [{ number: 9, labels: ['queue:next'] }] });
  await f.run();
  assert.deepEqual(f.changes, [['remove', 9, 'queue:next']]);
});

test('an open PR is a review gate; merged PRs advance; unmerged closed PRs block', async () => {
  const options = { body: '## Ordered work items\n- [ ] PR #3\n- [ ] #4',
    states: { 3: { pull_request: {}, labels: ['blocked'] } } };
  const open = fixture(options);
  await open.run();
  assert.deepEqual(open.changes, [['add', 3, ['queue:next']]]);
  const merged = fixture({ ...options, pulls: { 3: { merged: true, state: 'closed' } } });
  await merged.run();
  assert.deepEqual(merged.changes, [['add', 4, ['queue:next']]]);
  const closed = fixture({ ...options, pulls: { 3: { state: 'closed' } } });
  await closed.run();
  assert.equal(closed.failures.length, 1);
  assert.deepEqual(closed.changes, []);
});

test('stable selection is idempotent and an absent label is created', async () => {
  const stable = fixture({ states: { 3: { labels: ['queue:next'] } }, current: [{ number: 3, labels: ['queue:next'] }] });
  await stable.run();
  assert.deepEqual(stable.changes, []);
  const missing = fixture();
  missing.github.rest.issues.getLabel = async () => { throw notFound(); };
  await missing.run();
  assert.deepEqual(missing.changes, [['create', 'queue:next'], ['add', 3, ['queue:next']]]);
});

test('invalid, duplicate, missing and incorrectly typed queue rows fail before any writes', async () => {
  for (const body of ['No section', '## Ordered work items\n- [ ] #3\n- [x] #3',
    '## Ordered work items\n- [ ] #0', '## Ordered work items\n- [ ] #9007199254740993',
    '## Ordered work items\n- [ ] PR typo #3\n- [ ] #4']) {
    const f = fixture({ body });
    await f.run();
    assert.equal(f.failures.length, 1, body);
    assert.deepEqual(f.changes, []);
  }
  for (const state of ['missing', { pull_request: {} }]) {
    const f = fixture({ states: { 3: state } });
    await f.run();
    assert.equal(f.failures.length, 1);
    assert.deepEqual(f.changes, []);
  }
  const f = fixture({ body: '## Ordered work items\n- [ ] PR #3' });
  await f.run();
  assert.equal(f.failures.length, 1);
  assert.deepEqual(f.changes, []);
});

test('closed queue makes no mutations; an empty list removes obsolete markers', async () => {
  const f = fixture({ queueState: 'closed' });
  await f.run();
  assert.equal(f.failures.length, 1);
  assert.deepEqual(f.changes, []);
  const empty = fixture({ body: '## Ordered work items\n\n## Notes\n- [ ] #99',
    current: [{ number: 9, labels: ['queue:next'] }] });
  await empty.run();
  assert.deepEqual(empty.changes, [['remove', 9, 'queue:next']]);
});

test('only trusted state events, queue edits and blocking label changes allocate marker jobs', () => {
  const event = (action, number = 3, label = 'blocked', association = 'MEMBER') => ({ event_name: 'issues',
    event: { action, issue: { number, author_association: association }, label: { name: label } } });
  for (const action of ['closed', 'reopened', 'labeled', 'unlabeled']) assert.equal(queue.shouldRun(event(action)), true);
  assert.equal(queue.shouldRun(event('edited', 1058)), true);
  assert.equal(queue.shouldRun(event('edited')), false);
  for (const label of ['queue:next', 'codex:next']) {
    assert.equal(queue.shouldRun(event('labeled', 3, label)), false);
    assert.equal(queue.shouldRun(event('unlabeled', 3, label)), false);
  }
  assert.equal(queue.shouldRun({ event_name: 'workflow_dispatch' }), true);
  for (const action of ['closed', 'reopened']) assert.equal(queue.shouldRun(event(action, 3, '', 'NONE')), false);
  const pr = (association, merged) => ({ event_name: 'pull_request_target',
    event: { pull_request: { author_association: association, merged } } });
  assert.equal(queue.shouldRun(pr('NONE', false)), false);
  assert.equal(queue.shouldRun(pr('NONE', true)), true);
  assert.equal(queue.shouldRun(pr('COLLABORATOR', false)), true);
  assert.match(queue.yaml, /    concurrency:\n      group: work-queue-marker/);
});

function parentFixture({ child = {}, epic = {}, existing = null, error = null, input = '1063',
  children = [], event = null } = {}) {
  const writes = [], reads = [], failures = [];
  const github = { rest: { issues: { get: async ({ issue_number }) => {
    reads.push(issue_number);
    return { data: issue_number === 1063
      ? { number: 1063, id: 987654, author_association: 'MEMBER', body: '**Parent epic:** #912', ...child }
      : { number: 912, title: 'Epic: Planning', ...epic } };
  } } }, request: async (route, params) => {
    if (route.endsWith('/sub_issues') && route.startsWith('GET')) {
      return { data: children.slice((params.page - 1) * 100, params.page * 100) };
    }
    if (route.startsWith('GET')) {
      if (error) throw error;
      if (!existing) throw notFound();
      return { data: existing };
    }
    writes.push({ route, ...params });
  } };
  const runContext = event
    ? { ...context, eventName: 'issues', payload: { action: event, issue: { number: 1063 } } }
    : { ...context, eventName: 'workflow_dispatch', payload: { inputs: { issue_number: input } } };
  return { writes, reads, failures, run: () => parent.evaluate(github, runContext, core(failures)) };
}

test('native epic link uses global child ID and explicitly refuses replacement', async () => {
  const f = parentFixture();
  await f.run();
  assert.deepEqual(f.reads, [1063, 912]);
  assert.deepEqual(f.writes, [{ route: 'POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues',
    owner: 'owner', repo: 'repo', issue_number: 912, sub_issue_id: 987654, replace_parent: false,
    headers: { 'X-GitHub-Api-Version': '2026-03-10' } }]);
});

test('existing parent is idempotent and a different parent cannot be replaced', async () => {
  for (const number of [912, 999]) {
    const f = parentFixture({ existing: { number } });
    await f.run();
    assert.deepEqual(f.writes, []);
    assert.equal(f.failures.length, number === 912 ? 0 : 1);
  }
});

test('untrusted/PR children and absent declarations are skipped', async () => {
  for (const child of [{ author_association: 'NONE' }, { pull_request: {} }, { body: 'No parent' }]) {
    const f = parentFixture({ child });
    await f.run();
    assert.deepEqual(f.reads, [1063]);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.failures, []);
  }
});

test('invalid IDs and non-epic parents fail without writes', async () => {
  for (const input of ['0', '-1', '9007199254740993', 'bad']) {
    const f = parentFixture({ input });
    await f.run();
    assert.equal(f.failures.length, 1);
    assert.deepEqual(f.reads, []);
  }
  for (const body of ['Parent epic: #0', 'Parent epic: #1063', 'Parent epic: #9007199254740993']) {
    const f = parentFixture({ child: { body } });
    await f.run();
    assert.equal(f.failures.length, 1);
    assert.deepEqual(f.writes, []);
  }
  for (const epic of [{ title: 'Task' }, { pull_request: {} }]) {
    const f = parentFixture({ epic });
    await f.run();
    assert.equal(f.failures.length, 1);
    assert.deepEqual(f.writes, []);
  }
});

test('unexpected parent API failures propagate instead of creating another link', async () => {
  const f = parentFixture({ error: Object.assign(new Error('forbidden'), { status: 403 }) });
  await assert.rejects(f.run, /forbidden/);
  assert.deepEqual(f.writes, []);
});

test('parent workflow filters untrusted issue events before runner allocation', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'NONE']) {
    assert.equal(parent.shouldRun({ event_name: 'issues', event: { issue: { author_association: association } } }),
      association !== 'NONE');
  }
  assert.equal(parent.shouldRun({ event_name: 'workflow_dispatch' }), true);
  assert.equal(parent.shouldRun({ event_name: 'schedule' }), true);
  assert.match(parent.yaml, /types: \[opened, edited, reopened\]/);
});

test('editing a closed issue never relinks it; reopening does (#2399)', async () => {
  const closed = parentFixture({ event: 'edited', child: { state: 'closed' } });
  await closed.run();
  assert.deepEqual(closed.writes, []);
  assert.deepEqual(closed.failures, []);
  const reopened = parentFixture({ event: 'reopened', child: { state: 'open' } });
  await reopened.run();
  assert.equal(reopened.writes.length, 1);
  assert.equal(reopened.writes[0].issue_number, 912);
});

test('a full epic is reported with its capacity instead of a failing link request', async () => {
  const children = Array.from({ length: 100 }, (_, i) => ({ number: 2000 + i, state: i < 30 ? 'open' : 'closed' }));
  const f = parentFixture({ children });
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.equal(f.failures.length, 1);
  assert.match(f.failures[0], /epic #912 is full \(100 native children, 30 open\)/);
});

const DAY = 24 * 60 * 60 * 1000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();

// In-memory issues and native hierarchy, enough for the reconciliation.
function hierarchyFixture(issues, parents, env = {}) {
  const store = new Map(issues.map(issue => [issue.number, { author_association: 'MEMBER', state: 'open',
    body: '', id: issue.number * 10, ...issue }]));
  const native = new Map(Object.entries(parents).map(([child, epic]) => [Number(child), epic]));
  const writes = [], failures = [], infos = [], liveOverrides = new Map();
  const live = number => ({ ...store.get(number), ...liveOverrides.get(number) });
  const childrenOf = epic => [...native].filter(([, parent]) => parent === epic)
    .map(([child]) => store.get(child));
  const github = { rest: { issues: {
    get: async ({ issue_number }) => {
      if (!store.has(issue_number)) throw notFound();
      return { data: live(issue_number) };
    },
    update: async ({ issue_number, body }) => {
      writes.push(['body', issue_number]);
      store.get(issue_number).body = body;
    },
    listForRepo() {},
  } }, paginate: async (_method, params) => {
    assert.equal(params.state, 'open');
    return [...store.values()].filter(issue => issue.state === 'open');
  }, request: async (route, params) => {
    const number = params.issue_number;
    if (route === 'GET /repos/{owner}/{repo}/issues/{issue_number}/parent') {
      if (!native.has(number)) throw notFound();
      return { data: store.get(native.get(number)) };
    }
    if (route === 'GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues') {
      assert.equal(params.per_page, 100);
      const all = childrenOf(number);
      return { data: all.slice((params.page - 1) * 100, params.page * 100) };
    }
    const child = [...store.values()].find(issue => issue.id === params.sub_issue_id);
    if (route === 'POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues') {
      assert.equal(params.replace_parent, false);
      if (native.has(child.number) || childrenOf(number).length >= 100) {
        throw Object.assign(new Error('unprocessable'), { status: 422 });
      }
      native.set(child.number, number);
      writes.push(['link', child.number, number]);
      return { data: {} };
    }
    if (route === 'DELETE /repos/{owner}/{repo}/issues/{issue_number}/sub_issue') {
      assert.equal(native.get(child.number), number);
      native.delete(child.number);
      writes.push(['unlink', child.number, number]);
      return { data: {} };
    }
    throw new Error('unexpected route ' + route);
  } };
  const reporter = { info: line => infos.push(line), setFailed: message => failures.push(message) };
  const run = (eventName = 'workflow_dispatch', mode = 'apply') => {
    const saved = { ...process.env };
    Object.assign(process.env, { RECONCILE_MODE: mode, EPIC_ARCHIVE_APPLY: '' }, env);
    const payload = eventName === 'schedule' ? {} : { inputs: { issue_number: '', mode } };
    return parent.evaluate(github, { ...context, eventName, payload }, reporter)
      .finally(() => { process.env = saved; });
  };
  return { store, native, writes, failures, infos, liveOverrides, run };
}

const epic912 = { number: 912, title: 'Epic: Graphic' };
const declared = (number, extra = {}) => ({ number, body: 'Parent epic: #912\n\nText', ...extra });

test('reconciliation archives only children closed for 7+ days on a daily schedule, after recording the declaration', async () => {
  assert.match(parent.yaml, /cron:\s*"17 3 \* \* \*"/);
  const f = hierarchyFixture([
    epic912,
    declared(1, { state: 'closed', closed_at: ago(8) }),
    declared(2, { state: 'closed', closed_at: ago(6.999) }),
    declared(3),
    declared(4, { state: 'closed', closed_at: ago(7.001) }),
    { number: 5, state: 'closed', closed_at: ago(30), body: 'Legacy text\n- [x] done' },
    { number: 6, state: 'closed', closed_at: ago(30), author_association: 'NONE' },
    { number: 7, state: 'closed', closed_at: ago(30), body: 'Parent epic: #1013' },
  ], { 1: 912, 2: 912, 3: 912, 4: 912, 5: 912, 6: 912, 7: 912 });
  await f.run();
  assert.deepEqual(f.writes, [['unlink', 1, 912], ['unlink', 4, 912], ['body', 5], ['unlink', 5, 912]]);
  assert.equal(f.store.get(5).body, 'Parent epic: #912\n\nLegacy text\n- [x] done');
  assert.deepEqual([...f.native.keys()].sort(), [2, 3, 6, 7]);
  assert.equal(f.store.get(1).state, 'closed');
  assert.match(f.infos.join('\n'), /#6 \(epic #912\): manual, no declaration/);
  assert.match(f.infos.join('\n'), /#7 \(epic #912\): manual, declares epic #1013/);
  assert.equal(f.failures.length, 1);
});

test('a dry run reports the same plan without writing; repeated runs change nothing more', async () => {
  const issues = [epic912, declared(1, { state: 'closed', closed_at: ago(40) }), declared(8)];
  const dry = hierarchyFixture(issues, { 1: 912 });
  await dry.run('workflow_dispatch', 'dry-run');
  assert.deepEqual(dry.writes, []);
  assert.match(dry.infos[0], /^Dry run, nothing changed: archived 1, linked 1$/);
  const real = hierarchyFixture(issues, { 1: 912 });
  await real.run();
  assert.deepEqual(real.writes, [['unlink', 1, 912], ['link', 8, 912]]);
  await real.run();
  assert.equal(real.writes.length, 2);
  assert.deepEqual(real.infos.filter(line => line.startsWith('Applied')),
    ['Applied: archived 1, linked 1', 'Applied: no changes']);
  assert.deepEqual(real.failures, []);
});

test('archiving frees room for backfill in a full epic, across sub-issue pages', async () => {
  const issues = [epic912];
  const parents = {};
  for (let n = 100; n < 200; n++) {
    issues.push(declared(n, n >= 190 ? { state: 'closed', closed_at: ago(60) } : {}));
    parents[n] = 912;
  }
  issues.push(declared(300), declared(301, { author_association: 'NONE' }));
  const f = hierarchyFixture(issues, parents);
  await f.run();
  assert.equal(f.writes.filter(([kind]) => kind === 'unlink').length, 10);
  assert.deepEqual(f.writes.filter(([kind]) => kind === 'link'), [['link', 300, 912]]);
  assert.equal(f.native.get(301), undefined);
  assert.match(f.infos.join('\n'), /- #912: 91\/100 \(91 open\)/);
});

test('a still-full epic is reported, never relieved by detaching open or recent children', async () => {
  const issues = [epic912];
  const parents = {};
  for (let n = 100; n < 200; n++) {
    issues.push(declared(n, n >= 195 ? { state: 'closed', closed_at: ago(5) } : {}));
    parents[n] = 912;
  }
  issues.push(declared(300));
  const f = hierarchyFixture(issues, parents);
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.match(f.infos.join('\n'), /#300 \(epic #912\): full, epic #912 is full \(100 native children, 95 open\)/);
  assert.equal(f.failures.length, 1);
});

test('sub-issue listing is bounded even if the API never returns a short page', async () => {
  const page = Array.from({ length: 100 }, (_, i) => ({ number: 5000 + i, state: 'open' }));
  const f = hierarchyFixture([epic912], {});
  const github = { rest: { issues: { get: async () => ({ data: {} }), listForRepo() {} } },
    paginate: async () => [epic912], request: async () => ({ data: page }) };
  await assert.rejects(parent.evaluate(github, { ...context, eventName: 'workflow_dispatch',
    payload: { inputs: { issue_number: '' } } }, core(f.failures)), /more than 50 pages/);
});

test('a child reopened or moved after the listing is left attached', async () => {
  const f = hierarchyFixture([epic912, declared(1, { state: 'closed', closed_at: ago(40) }),
    declared(2, { state: 'closed', closed_at: ago(40) })], { 1: 912, 2: 912 });
  f.liveOverrides.set(1, { state: 'open', closed_at: null });
  f.liveOverrides.set(2, { closed_at: ago(1) });
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.deepEqual([...f.native.keys()].sort(), [1, 2]);
});

test('a scheduled run only writes once the owner has enabled it', async () => {
  const issues = [epic912, declared(1, { state: 'closed', closed_at: ago(40) })];
  const off = hierarchyFixture(issues, { 1: 912 });
  await off.run('schedule');
  assert.deepEqual(off.writes, []);
  const on = hierarchyFixture(issues, { 1: 912 }, { EPIC_ARCHIVE_APPLY: 'true' });
  await on.run('schedule');
  assert.deepEqual(on.writes, [['unlink', 1, 912]]);
});

test('a backfill conflict with another native parent is reported, never replaced', async () => {
  const f = hierarchyFixture([epic912, { number: 1013, title: 'Epic: Library' }, declared(5)], { 5: 1013 });
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.match(f.infos.join('\n'), /#5 \(epic #912\): conflict, already has epic #1013/);
});

test('deprecated dispatch delegates to one queue implementation and no workflow calls AI', () => {
  const legacy = fs.readFileSync('.github/workflows/codex-queue.yml', 'utf8');
  assert.match(legacy, /uses: \.\/\.github\/workflows\/work-queue.yml/);
  assert.doesNotMatch(legacy, /issues:\n|script:|pull_request_target:/);
  assert.match(queue.yaml, /  workflow_call:/);
  // Labeling a PR gate needs PR write permission in both reusable-workflow
  // layers; mocks of the issues labels API do not enforce token permissions.
  for (const yaml of [queue.yaml, legacy]) {
    const permissions = yaml.match(/^permissions:\n([\s\S]*?)(?=\n\S)/m)[1];
    assert.match(permissions, /^  issues: write$/m);
    assert.match(permissions, /^  pull-requests: write$/m);
    assert.doesNotMatch(permissions, /^  contents: write$/m);
  }
  for (const yaml of [queue.yaml, parent.yaml, legacy]) {
    assert.doesNotMatch(yaml, /OPENAI_API_KEY|codex-action|child_process|exec\(|actions\/checkout|\brun:/);
  }
  const disabled = fs.readFileSync('.github/workflows/codex-autofix.yml', 'utf8');
  assert.doesNotMatch(disabled.split('permissions:')[0], /workflow_run:/);
  assert.match(disabled, /\n    if: false\n/);
});
