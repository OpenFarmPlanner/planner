const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function workflow(name) {
  const yaml = fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8');
  const lines = yaml.match(/^\s+script: \|\n([\s\S]*)$/m)[1].trimEnd().split('\n');
  const indent = lines[0].search(/\S/);
  const script = lines.map(line => line.slice(indent)).join('\n');
  const condition = yaml.match(/    if: >-\n([\s\S]*?)(?=\n    \S)/)?.[1].trim() ?? 'true';
  // GitHub's contains() for strings: ignores case and reads null as ''.
  const contains = (text, part) => String(text ?? '').toLowerCase().includes(part.toLowerCase());
  const evaluateCondition = new Function('github', 'contains', `return (${condition});`);
  return { yaml, script, evaluate: new AsyncFunction('github', 'context', 'core', script),
    shouldRun: event => evaluateCondition(event, contains) };
}
const parent = workflow('issue-parent-link');
const notFound = () => Object.assign(new Error('missing'), { status: 404 });
const context = { repo: { owner: 'owner', repo: 'repo' } };
const core = failures => ({ info() {}, warning() {}, setFailed: message => failures.push(message) });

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

const issueEvent = (author_association, body) =>
  ({ event_name: 'issues', event: { issue: { author_association, body } } });

test('parent workflow filters untrusted issue events before runner allocation', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'NONE']) {
    assert.equal(parent.shouldRun(issueEvent(association, 'Parent epic: #912')), association !== 'NONE');
  }
  assert.equal(parent.shouldRun({ event_name: 'workflow_dispatch' }), true);
  assert.equal(parent.shouldRun({ event_name: 'schedule' }), true);
  assert.match(parent.yaml, /types: \[opened, edited, reopened\]/);
});

test('an issue event without a declaration takes no runner (#3625)', () => {
  for (const body of ['Parent epic: #912', '**Parent epic:** #912', 'Text\n\nparent EPIC: #912\nMore']) {
    assert.equal(parent.shouldRun(issueEvent('OWNER', body)), true, body);
  }
  for (const body of [null, '', 'The work queue', 'See epic #912']) {
    assert.equal(parent.shouldRun(issueEvent('OWNER', body)), false, String(body));
  }
});

test('issue text never reaches the script source (#3625)', () => {
  assert.doesNotMatch(parent.script, /\$\{\{/);
  assert.match(parent.yaml, /\npermissions:\n  issues: write\n\njobs:/);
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
  const children = Array.from({ length: 100 }, (_, i) => ({ number: 2000 + i, state: 'open' }));
  const f = parentFixture({ children });
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.equal(f.failures.length, 1);
  assert.match(f.failures[0], /epic #912 is full \(100 native children, 100 open\).*owner decision/);
});

const DAY = 24 * 60 * 60 * 1000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();

// In-memory issues and native hierarchy, enough for the reconciliation and the link runs.
// `before` runs ahead of every request, to let a test change the state mid-run.
function hierarchyFixture(issues, parents, env = {}) {
  const store = new Map(issues.map(issue => [issue.number, { author_association: 'MEMBER', state: 'open',
    body: '', id: issue.number * 10, ...issue }]));
  const native = new Map(Object.entries(parents).map(([child, epic]) => [Number(child), epic]));
  const writes = [], failures = [], infos = [], warnings = [], liveOverrides = new Map();
  const hooks = { before() {} };
  const live = number => ({ ...store.get(number), ...liveOverrides.get(number) });
  const childrenOf = epic => [...native].filter(([, parent]) => parent === epic)
    .map(([child]) => ({ ...store.get(child) }));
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
    hooks.before(route, params);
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
      if (native.get(child.number) !== number) throw notFound();
      native.delete(child.number);
      writes.push(['unlink', child.number, number]);
      return { data: {} };
    }
    throw new Error('unexpected route ' + route);
  } };
  const reporter = { info: line => infos.push(line), warning: line => warnings.push(line),
    setFailed: message => failures.push(message) };
  // The run an opened issue starts.
  const link = number => parent.evaluate(github,
    { ...context, eventName: 'issues', payload: { issue: { number } } }, reporter);
  const run = (eventName = 'workflow_dispatch', mode = 'apply') => {
    const saved = { ...process.env };
    Object.assign(process.env, { RECONCILE_MODE: mode, EPIC_ARCHIVE_APPLY: '' }, env);
    const payload = eventName === 'schedule' ? {} : { inputs: { issue_number: '', mode } };
    return parent.evaluate(github, { ...context, eventName, payload }, reporter)
      .finally(() => { process.env = saved; });
  };
  const unlinked = () => writes.filter(([kind]) => kind === 'unlink').map(([, number]) => number);
  return { store, native, writes, failures, infos, warnings, liveOverrides, hooks, link, run, unlinked };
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
  assert.deepEqual(f.writes, [['body', 5], ['unlink', 5, 912], ['unlink', 1, 912], ['unlink', 4, 912]]);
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

test('an epic with 100 open children keeps them all and the run names the reason', async () => {
  const { issues, parents } = fullEpic(100);
  const reason = /epic #912 is full \(100 native children, 100 open\).*open children are never detached/;
  const linking = hierarchyFixture([...issues, declared(300)], parents);
  await linking.link(300);
  assert.deepEqual(linking.writes, []);
  assert.equal(linking.failures.length, 1);
  assert.match(linking.failures[0], reason);
  const daily = hierarchyFixture([...issues, declared(300)], parents);
  await daily.run();
  assert.deepEqual(daily.writes, []);
  assert.match(daily.infos.join('\n'), reason);
  assert.equal(daily.failures.length, 1);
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

// Epic #912 with native children 100.., the first `open` of them open. The others were
// closed within the last days; the higher the number, the longer ago (0.01 days apart).
function fullEpic(open, total = 100) {
  const issues = [epic912], parents = {};
  const now = Date.now();
  for (let i = 0; i < total; i++) {
    const closed = { state: 'closed', closed_at: new Date(now - (1 + i / 100) * DAY).toISOString() };
    issues.push(declared(100 + i, i < open ? {} : closed));
    parents[100 + i] = 912;
  }
  return { issues, parents };
}

test('linking into a full epic detaches only the child closed longest (#3625)', async () => {
  const { issues, parents } = fullEpic(30);
  const oldest = { ...issues.find(issue => issue.number === 150), closed_at: ago(6),
    labels: ['P2'] };
  issues[issues.findIndex(issue => issue.number === 150)] = oldest;
  const f = hierarchyFixture([...issues, declared(300)], parents);
  await f.link(300);
  assert.deepEqual(f.writes, [['unlink', 150, 912], ['link', 300, 912]]);
  assert.deepEqual(f.failures, []);
  const detached = f.store.get(150);
  assert.deepEqual([detached.state, detached.labels, detached.body],
    ['closed', ['P2'], 'Parent epic: #912\n\nText']);
  assert.match(f.infos.join('\n'), /#150 \(epic #912\): archived/);
});

test('children closed at the same moment are detached by issue number (#3625)', async () => {
  const { issues, parents } = fullEpic(30);
  const closed_at = ago(6);
  for (const issue of issues) if ([140, 160].includes(issue.number)) issue.closed_at = closed_at;
  const f = hierarchyFixture([...issues, declared(300)], parents);
  await f.link(300);
  assert.deepEqual(f.unlinked(), [140]);
});

test('a child that cannot be detached safely is reported and the next oldest is used (#3625)', async () => {
  const blockers = [
    { body: 'Parent epic: #1013' },
    { body: 'No declaration', author_association: 'NONE' },
    { id: 1 },
  ];
  for (const blocker of blockers) {
    const { issues, parents } = fullEpic(30);
    const f = hierarchyFixture([...issues, declared(300)], parents);
    // The listing shows the real id; only the id case differs on the re-read.
    f.liveOverrides.set(199, blocker);
    await f.link(300);
    assert.deepEqual(f.writes, [['unlink', 198, 912], ['link', 300, 912]]);
    assert.deepEqual(f.failures, []);
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /^#199 \(epic #912\): manual/);
  }
  const { issues, parents } = fullEpic(30);
  const f = hierarchyFixture([...issues, declared(300)], parents);
  f.hooks.before = (route, params) => {
    if (route.startsWith('DELETE') && params.sub_issue_id === 1990) throw new Error('server error');
  };
  await f.link(300);
  assert.deepEqual(f.writes, [['unlink', 198, 912], ['link', 300, 912]]);
  assert.match(f.warnings[0], /^#199 \(epic #912\): failed, server error/);
});

test('a full epic with no safely detachable child fails and says so (#3625)', async () => {
  const { issues, parents } = fullEpic(99);
  const f = hierarchyFixture([...issues, declared(300)], parents);
  f.liveOverrides.set(199, { body: 'Parent epic: #1013' });
  await f.link(300);
  assert.deepEqual(f.writes, []);
  assert.equal(f.failures.length, 1);
  assert.match(f.failures[0], /99 open\) and no closed child could be detached safely/);
});

test('a child reopened or closed again before the detach stays attached (#3625)', async () => {
  for (const change of [{ state: 'open', closed_at: null }, { closed_at: ago(0) }]) {
    const { issues, parents } = fullEpic(30);
    const f = hierarchyFixture([...issues, declared(300)], parents);
    f.liveOverrides.set(199, change);
    await f.link(300);
    assert.deepEqual(f.writes, [['unlink', 198, 912], ['link', 300, 912]]);
    assert.equal(f.native.get(199), 912);
  }
});

test('two runs for the same full epic both link and detach no open child (#3625)', async () => {
  const { issues, parents } = fullEpic(30);
  const f = hierarchyFixture([...issues, declared(300), declared(301)], parents);
  await Promise.all([f.link(300), f.link(301)]);
  assert.deepEqual(f.failures, []);
  assert.deepEqual([f.native.get(300), f.native.get(301)], [912, 912]);
  assert.deepEqual(f.unlinked().sort(), [198, 199]);
  assert.ok(f.unlinked().every(number => f.store.get(number).state === 'closed'));
});

test('a run that loses the detach reads the epic again instead of failing (#3625)', async () => {
  const { issues, parents } = fullEpic(30);
  const f = hierarchyFixture([...issues, declared(300)], parents);
  f.hooks.before = (route, params) => {
    // Another run removes the child between the parent check and this request.
    if (route.startsWith('DELETE') && params.sub_issue_id === 1990) f.native.delete(199);
  };
  await f.link(300);
  assert.deepEqual(f.writes, [['link', 300, 912]]);
  assert.deepEqual(f.failures, []);
});

test('a run whose freed place was taken reads the epic again and retries (#3625)', async () => {
  const { issues, parents } = fullEpic(30);
  const f = hierarchyFixture([...issues, declared(300), declared(301)], parents);
  let taken = false;
  f.hooks.before = route => {
    if (!taken && route.startsWith('POST')) {
      taken = true;
      f.native.set(301, 912);
    }
  };
  await f.link(300);
  assert.deepEqual(f.writes, [['unlink', 199, 912], ['unlink', 198, 912], ['link', 300, 912]]);
  assert.deepEqual(f.failures, []);
});

test('a link another run made meanwhile is accepted (#3625)', async () => {
  const f = hierarchyFixture([epic912, declared(300)], {});
  f.hooks.before = route => {
    // The fake then refuses the POST with 422, like GitHub for a second parent.
    if (route.startsWith('POST')) f.native.set(300, 912);
  };
  await f.link(300);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.failures, []);
  assert.match(f.infos.join('\n'), /#300: already belongs to epic #912/);
});

test('a link GitHub keeps refusing fails after a bounded number of attempts (#3625)', async t => {
  t.mock.method(Math, 'random', () => 0); // no pause between the attempts
  const { issues, parents } = fullEpic(30);
  const f = hierarchyFixture([...issues, declared(300)], parents);
  let attempts = 0;
  f.hooks.before = route => {
    if (route.startsWith('POST')) {
      attempts += 1;
      throw Object.assign(new Error('unprocessable'), { status: 422 });
    }
  };
  await f.link(300);
  assert.equal(attempts, 10);
  assert.deepEqual(f.unlinked(), [199]);
  assert.equal(f.failures.length, 1);
  assert.match(f.failures[0], /could not be attached under epic #912 after 10 attempts: unprocessable/);
});

test('the reconciliation leaves a reserve of 20 places, counting the backfill (#3625)', async () => {
  const { issues, parents } = fullEpic(30, 95);
  const missing = Array.from({ length: 10 }, (_, i) => declared(300 + i));
  const dry = hierarchyFixture([...issues, ...missing], parents);
  await dry.run('workflow_dispatch', 'dry-run');
  assert.deepEqual(dry.writes, []);
  const real = hierarchyFixture([...issues, ...missing], parents);
  await real.run();
  assert.equal(dry.infos[0], 'Dry run, nothing changed: linked 10, archived 25');
  assert.equal(real.infos[0], 'Applied: linked 10, archived 25');
  assert.deepEqual(dry.infos.slice(1), real.infos.slice(1));
  assert.deepEqual(real.unlinked(), Array.from({ length: 25 }, (_, i) => 194 - i));
  assert.equal([...real.native.values()].length, 80);
  assert.ok(missing.every(issue => real.native.get(issue.number) === 912));
  assert.match(real.infos.join('\n'), /- #912: 80\/100 \(40 open\)/);
  assert.deepEqual(real.failures, []);
});

test('with more than 80 open children the reserve detaches the closed ones only (#3625)', async () => {
  const { issues, parents } = fullEpic(85, 95);
  const f = hierarchyFixture(issues, parents);
  await f.run();
  assert.equal(f.unlinked().length, 10);
  assert.ok(f.unlinked().every(number => f.store.get(number).state === 'closed'));
  assert.match(f.infos.join('\n'), /- #912: 85\/100 \(85 open\)/);
  assert.deepEqual(f.failures, []);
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

test('the epic-link workflow does not call AI and the autofix workflow stays disabled', () => {
  assert.doesNotMatch(parent.yaml, /OPENAI_API_KEY|codex-action|child_process|exec\(|actions\/checkout|\brun:/);
  const disabled = fs.readFileSync('.github/workflows/codex-autofix.yml', 'utf8');
  assert.doesNotMatch(disabled.split('permissions:')[0], /workflow_run:/);
  assert.match(disabled, /\n    if: false\n/);
});

// Queue labels (#3641)
const labels = workflow('queue-labels');
const OWNER_USER = { __typename: 'User', login: 'stipsitzm', databaseId: 159707412 };
const queueText = (...rows) => ['Intro mentions #900.', '', '## Ordered work items', '', ...rows, '',
  '## Active assignments', '', '- [ ] #901 — outside the section'].join('\n');
const numbered = (from, count) => Array.from({ length: count }, (_, i) => from + i);
const rowsFor = numbers => numbers.map(number => `- [ ] #${number} — Item`);

// `state` maps issue numbers to their label names and is changed by the fake writes.
function labelFixture(t, { body, rows = [], issue = {}, state = {}, pulls = [], missing = [],
  existingLabels = ['queue', 'queue:waiting'], mode = 'apply', event = 'schedule',
  allowMass = '', fail = () => null } = {}) {
  const writes = [], queries = [], failures = [], summary = [], waits = [];
  t.mock.method(global, 'setTimeout', (resolve, ms) => { waits.push(ms); resolve(); });
  const set = { SYNC_MODE: event === 'schedule' ? '' : mode, ALLOW_MASS_REMOVAL: allowMass };
  const write = (name, params, effect) => {
    const error = fail(name, params, writes.length);
    if (error) throw error;
    writes.push({ name, ...params });
    effect?.();
  };
  const issues = {
    listForRepo: () => {},
    getLabel: async ({ name }) => { if (!existingLabels.includes(name)) throw notFound(); },
    createLabel: async ({ name }) => write('createLabel', { label: name }, () => existingLabels.push(name)),
    addLabels: async ({ issue_number, labels: added }) => write('add', { issue_number, labels: added },
      () => { state[issue_number] = [...new Set([...(state[issue_number] ?? []), ...added])]; }),
    removeLabel: async ({ issue_number, name }) => write('remove', { issue_number, label: name },
      () => { state[issue_number] = state[issue_number].filter(label => label !== name); }),
  };
  const github = {
    rest: { issues },
    paginate: async (method, params) => {
      assert.equal(method, issues.listForRepo);
      assert.equal(params.state, 'all');
      return Object.entries(state).filter(([, names]) => names.includes(params.labels))
        .map(([number]) => ({ number: Number(number),
          ...(pulls.includes(Number(number)) ? { pull_request: {} } : {}) }));
    },
    graphql: async query => {
      queries.push(query);
      if (query.includes('lastEditedAt')) {
        return { repository: { issue: { body: body ?? queueText(...rows), author: OWNER_USER,
          editor: OWNER_USER, lastEditedAt: '2027-01-02T00:00:00Z', ...issue } } };
      }
      const data = { repository: {} }, errors = [];
      for (const [, digits] of query.matchAll(/issueOrPullRequest\(number: (\d+)\)/g)) {
        const number = Number(digits);
        if (missing.includes(number)) errors.push({ type: 'NOT_FOUND' });
        data.repository[`n${number}`] = missing.includes(number) ? null
          : { __typename: pulls.includes(number) ? 'PullRequest' : 'Issue' };
      }
      if (errors.length) throw Object.assign(new Error('not found'), { data, errors });
      return data;
    },
  };
  const runContext = { ...context, eventName: event, payload: {} };
  const output = { ...core(failures), summary: { addRaw(text) { summary.push(text); return this; },
    async write() {} } };
  const run = async () => {
    summary.length = 0;
    const before = { ...process.env };
    Object.assign(process.env, set);
    try {
      await labels.evaluate(github, runContext, output);
    } finally {
      process.env = before;
    }
  };
  return { run, writes, queries, failures, state, waits, existingLabels, report: () => summary.join('') };
}
const changes = f => f.writes.map(w => `${w.name} #${w.issue_number} ${w.labels?.join('+') ?? w.label}`);
const both = ['queue', 'queue:waiting'];

test('queue rows get the label, removed rows lose both, other labels stay (#3641)', async t => {
  const f = labelFixture(t, { rows: ['- [ ] #1 — New', '- [x] #2 — Closed and tested'],
    state: { 2: ['queue'], 3: ['queue', 'queue:waiting'], 4: ['queue:waiting'] } });
  f.state[3].push('queue:active', 'bug');
  await f.run();
  assert.deepEqual(changes(f), ['add #1 queue', 'remove #3 queue', 'remove #3 queue:waiting',
    'remove #4 queue:waiting']);
  assert.deepEqual(f.state[3], ['queue:active', 'bug']);
  assert.deepEqual(f.failures, []);
});

test('only a marker with a reason in the row itself means waiting (#3641)', async t => {
  const rows = [
    '- [ ] #1 — A · **Waiting:** owner acceptance<br>**Manual test:** Open it.',
    '- [ ] #2 — B · **Waiting:** `postgres-migration-tests` must be required',
    '- [ ] #3 — C<br>**Manual test:** Add `**Waiting:** x` to row #4.',
    '- [ ] #4 — D with `**Waiting:** <reason>` in code',
    '- [ ] #5 — E<br>**Manual test (part 1):** Text **Waiting:** like this.',
    '- [ ] #6 — F, waiting for the owner, Waiting: evidence',
    '- [ ] #7 — G',
  ];
  const f = labelFixture(t, { rows, state: { 7: ['queue', 'queue:waiting'] } });
  await f.run();
  assert.deepEqual(changes(f), ['add #1 queue+queue:waiting', 'add #2 queue+queue:waiting',
    'add #3 queue', 'add #4 queue', 'add #5 queue', 'add #6 queue', 'remove #7 queue:waiting']);
  assert.match(f.report(), /manual-test hint is ignored: #5/);
  assert.deepEqual(f.failures, []);
});

test('a marker without a reason adds no waiting label and needs attention (#3641)', async t => {
  for (const row of ['- [ ] #1 — A · **Waiting:**', '- [ ] #1 — A · **Waiting:** <br>**Manual test:** x',
    '- [ ] #1 — A · **Waiting:** · [PR #2](url)', '- [ ] #1 — A · **Waiting:** **Tier:** low']) {
    const f = labelFixture(t, { rows: [row] });
    await f.run();
    assert.deepEqual(changes(f), ['add #1 queue'], row);
    assert.match(f.report(), /Marker without a reason: #1/);
    assert.equal(f.failures.length, 1);
  }
});

test('only the own number counts; ops rows and pull requests are skipped and reported (#3641)', async t => {
  const f = labelFixture(t, { pulls: [30, 31], state: { 31: ['queue'] }, rows: [
    '- [ ] #1 — Follow-up to #2, after #3 · [PR #4](url)<br>**Manual test:** Open #5.',
    '- [ ] OpenFarmPlanner/ops#6 — Ops item for #7', '- [ ] PR #8 — Gate', '- [ ] #30 — Is a pull request',
    '- [x] openfarmplanner/planner#9 — Other repository by name', '- [ ] owner/repo#10 — Qualified'] });
  await f.run();
  assert.deepEqual(changes(f), ['add #1 queue', 'add #10 queue']);
  assert.match(f.report(), /Skipped rows: OpenFarmPlanner\/ops#6 \(other repository\), PR #8 \(pull request\), openfarmplanner\/planner#9 \(other repository\), #30 \(pull request\)/);
  assert.deepEqual(f.state[31], ['queue']);
  assert.deepEqual(f.failures, []);
});

test('a missing, empty, renamed or doubled section changes nothing and fails (#3641)', async t => {
  const bodies = ['', 'No section', queueText(), queueText('- [ ] OpenFarmPlanner/ops#1 — Only ops'),
    queueText('Only prose'), '## Ordered work item\n\n- [ ] #1 — A', '## Ordered work items (old)\n- [ ] #1 — A',
    `${queueText('- [ ] #1 — A')}\n## Ordered work items\n- [ ] #2 — B`];
  for (const body of bodies) {
    for (const event of ['schedule', 'workflow_dispatch']) {
      const f = labelFixture(t, { body, event, mode: 'dry-run', state: { 5: both }, existingLabels: [] });
      await f.run();
      assert.deepEqual(f.writes, [], body);
      assert.equal(f.failures.length, 1, body);
      assert.match(f.report(), /^Nothing changed: /);
    }
  }
});

test('a trusted author and last editor are required (#3641)', async t => {
  const other = { __typename: 'User', login: 'someone', databaseId: 1 };
  const bot = { __typename: 'Bot', login: 'stipsitzm' };
  for (const issue of [{ author: other }, { editor: other }, { editor: bot }, { editor: null },
    { lastEditedAt: null, editor: other }, { author: { ...OWNER_USER, databaseId: 1 } }]) {
    const f = labelFixture(t, { rows: ['- [ ] #1 — A'], issue, state: { 5: both } });
    await f.run();
    assert.deepEqual(f.writes, [], JSON.stringify(issue));
    assert.equal(f.failures.length, 1);
  }
  const untouched = labelFixture(t, { rows: ['- [ ] #1 — A'], issue: { lastEditedAt: null, editor: null } });
  await untouched.run();
  assert.equal(untouched.writes.length, 1);
  const reader = fs.readFileSync('scripts/ci/agent_task_context.cjs', 'utf8');
  for (const name of ['OWNER_ID', 'OWNER_LOGIN']) {
    const value = text => text.match(new RegExp(`const ${name} = (.+);`))[1].replace(/["']/g, '');
    assert.equal(value(labels.script), value(reader));
  }
});

test('unreadable and duplicate rows are reported, and no label is removed for unreadable ones (#3641)', async t => {
  const f = labelFixture(t, { state: { 2: ['queue'], 9: both }, rows: ['- [ ] #1 — A',
    '- [] #2 — Damaged checkbox', '- [ ] #3, #4 — Two numbers', 'Loose prose', '### Sub heading'] });
  await f.run();
  assert.deepEqual(changes(f), ['add #1 queue']);
  assert.equal(f.report().match(/Unreadable row in line/g).length, 4);
  assert.match(f.report(), /Kept `queue`: #2, #9/);
  assert.equal(f.failures.length, 1);
  const twice = labelFixture(t, { state: { 1: both },
    rows: ['- [ ] #1 — A', '- [ ] #1 — A again', '- [ ] #2 — B', '- [ ] #2 — B · **Waiting:** x'] });
  await twice.run();
  assert.deepEqual(changes(twice), ['add #2 queue']);
  assert.match(twice.report(), /Duplicate row: #1[\s\S]*Duplicate row: #2/);
  assert.equal(twice.failures.length, 1);
});

test('a row for a number that does not exist is reported and the others are applied (#3641)', async t => {
  const f = labelFixture(t, { rows: rowsFor([1, 2]), missing: [2] });
  await f.run();
  assert.deepEqual(changes(f), ['add #1 queue']);
  assert.match(f.report(), /Row without an issue: #2/);
  assert.equal(f.failures.length, 1);
});

test('a mass removal is held until a manual run allows it (#3641)', async t => {
  const state = () => ({ ...Object.fromEntries(numbered(100, 31).map(n => [n, [...both]])),
    1: ['queue', 'queue:waiting'] });
  for (const event of ['schedule', 'workflow_dispatch']) {
    const f = labelFixture(t, { rows: rowsFor([1, 2]), state: state(), event });
    await f.run();
    assert.deepEqual(changes(f), ['add #2 queue', 'remove #1 queue:waiting']);
    assert.match(f.report(), /31 issues would leave the queue at once[\s\S]*allow_mass_removal/);
    assert.equal(f.failures.length, 1);
  }
  const allowed = labelFixture(t, { rows: rowsFor([1]), state: state(), event: 'workflow_dispatch',
    allowMass: 'true' });
  await allowed.run();
  assert.equal(allowed.writes.length, 63);
  assert.deepEqual(allowed.failures, []);
  const below = state();
  delete below[100];
  const usual = labelFixture(t, { rows: rowsFor([1]), state: below });
  await usual.run();
  assert.equal(usual.writes.length, 61);
});

test('a dry run reports what an applied run writes, and a second run writes nothing (#3641)', async t => {
  const options = () => ({ rows: ['- [ ] #1 — A · **Waiting:** x', '- [ ] #2 — B'], state: { 3: ['queue'] },
    existingLabels: [] });
  const dry = labelFixture(t, { ...options(), event: 'workflow_dispatch', mode: 'dry-run' });
  await dry.run();
  assert.deepEqual(dry.writes, []);
  assert.match(dry.report(), /Dry run, nothing changed: 3 writes planned/);
  assert.match(dry.report(), /Add `queue`: #1, #2\n- Remove `queue`: #3\n- Add `queue:waiting`: #1/);
  const f = labelFixture(t, { ...options(), event: 'workflow_dispatch', mode: 'apply' });
  await f.run();
  assert.deepEqual(changes(f), ['createLabel #undefined queue', 'createLabel #undefined queue:waiting',
    'add #1 queue+queue:waiting', 'add #2 queue', 'remove #3 queue']);
  assert.equal(f.report().split('\n').slice(2).join('\n'), dry.report().split('\n').slice(2).join('\n'));
  const written = f.writes.length;
  await f.run();
  assert.equal(f.writes.length, written);
  assert.match(f.report(), /Applied: 0 of 0 writes/);
});

test('the queue is read with few requests (#3641)', async t => {
  const f = labelFixture(t, { rows: rowsFor(numbered(1, 145)) });
  await f.run();
  assert.equal(f.queries.length, 3); // the queue, then 100 and 45 unknown numbers
  assert.equal(f.writes.length, 145);
  assert.equal(f.waits.filter(ms => ms === 1000).length, 145);
  await f.run();
  assert.equal(f.queries.length, 4);
});

const limited = (headers, message = 'You have exceeded a secondary rate limit', status = 403) =>
  Object.assign(new Error(message), { status, response: { headers } });

test('a secondary rate limit is waited out, and a lasting one reports what is left (#3641)', async t => {
  let refusals = 0;
  const once = labelFixture(t, { rows: rowsFor([1, 2]),
    fail: () => refusals++ === 0 ? limited({ 'retry-after': '42' }) : null });
  await once.run();
  assert.equal(once.writes.length, 2);
  assert.ok(once.waits.includes(42000));
  assert.deepEqual(once.failures, []);

  for (const [headers, attempts] of [[{}, 4], [{ 'retry-after': '3600' }, 1]]) {
    let tries = 0;
    const f = labelFixture(t, { rows: rowsFor([1, 2, 3]), state: { 9: ['queue'] },
      fail: (name, params) => params.issue_number === 1 ? null : (tries++, limited(headers)) });
    await f.run();
    assert.equal(tries, attempts);
    assert.deepEqual(changes(f), ['add #1 queue']);
    assert.match(f.report(), /Applied: 1 of 4 writes/);
    assert.match(f.report(), /3 of 4 writes left for the next run: add queue to #2; add queue to #3; remove queue from #9/);
    assert.equal(f.failures.length, 1);
  }
});

test('a refused write stops the run, any other failed write only reports itself (#3641)', async t => {
  const denied = labelFixture(t, { rows: rowsFor([1, 2]),
    fail: () => limited({}, 'Resource not accessible by integration') });
  await denied.run();
  assert.match(denied.report(), /2 of 2 writes left/);
  assert.equal(denied.waits.length, 0);
  const broken = labelFixture(t, { rows: rowsFor([1, 2]),
    fail: (name, params) => params.issue_number === 1 ? Object.assign(new Error('gone'), { status: 410 }) : null });
  await broken.run();
  assert.deepEqual(changes(broken), ['add #2 queue']);
  assert.match(broken.report(), /Failed to add queue to #1: gone/);
  assert.equal(broken.failures.length, 1);
});

test('a label already removed by someone else is accepted (#3641)', async t => {
  const f = labelFixture(t, { rows: rowsFor([1]), state: { 1: ['queue'], 9: ['queue'] },
    fail: () => notFound() });
  await f.run();
  assert.deepEqual(f.failures, []);
});

test('the label workflow runs hourly or by hand, one at a time, with only issue access (#3641)', () => {
  assert.match(labels.yaml, /\npermissions:\n  issues: write\n\nconcurrency:\n  group: queue-labels\n  cancel-in-progress: false\n/);
  assert.match(labels.yaml, /cron: "[1-5]\d \* \* \* \*"/);
  assert.match(labels.yaml, /default: dry-run/);
  assert.doesNotMatch(labels.yaml.split('\njobs:')[0], /\n  issues:\n    types:/);
  assert.doesNotMatch(labels.script, /\$\{\{/);
});
