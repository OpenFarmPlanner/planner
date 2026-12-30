const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { parseShard, discoverFiles, partition, filePattern, verifyDiscovery, verifyResults } = require('../scripts/ci/run_e2e_shard.cjs');
const refresh = require('../scripts/ci/refresh_e2e_timings.cjs');

const profile = { schema: 1, files: {
  'e2e/a.spec.ts': { tests: 2, duration_ms: 200 },
  'e2e/b.spec.ts': { tests: 1, duration_ms: 80 },
} };
const group = (file, count) => ({ file: `e2e/${file}.spec.ts`, tests: Array.from({ length: count }, (_, n) => `${file}-${n}`) });

test('all four release partitions cover every file and test exactly once', () => {
  const files = [group('a', 4), group('b', 1), group('new', 2), group('small', 1),
    { file: 'e2e/scrollbar-layout.spec.ts', tests: ['layout:chromium-scrollbars'] }];
  const shards = partition(files, profile, 4);
  assert.equal(shards.length, 4);
  assert.deepEqual(partition([...files].reverse(), profile, 4), shards);
  const assigned = shards.flatMap(shard => shard.files);
  assert.deepEqual(assigned.map(file => file.file).sort(), files.map(file => file.file).sort());
  assert.deepEqual(assigned.flatMap(file => file.tests).sort(), files.flatMap(file => file.tests).sort());
  assert.equal(shards[0].estimated_ms, 400);
  assert.equal(assigned.find(file => file.file === 'e2e/new.spec.ts').estimated_ms, 2 * 280 / 3);
  assert.ok(shards.every(shard => shard.files.length));
});

test('balances runtime rather than equal test counts', () => {
  const files = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => group(name, 1));
  const measured = { schema: 1, files: Object.fromEntries(files.map((file, index) => [file.file,
    { tests: 1, duration_ms: index < 3 ? 100 : 10 }])) };
  const shards = partition(files, measured, 3);
  assert.deepEqual(shards.map(shard => shard.estimated_ms), [110, 110, 110]);
  assert.ok(shards.every(shard => shard.files.length === 2));
});

test('discovers nested describes and retains every browser project variant', () => {
  const spec = (id, file, projects) => ({ id, file, tests: projects.map(projectName => ({ projectName })) });
  const report = { config: { rootDir: '/repo/frontend/e2e' }, suites: [
    { specs: [spec('one', 'a.spec.ts', ['chromium'])], suites: [
      { specs: [spec('two', 'a.spec.ts', ['chromium', 'chromium-scrollbars'])] },
    ] }, { specs: [spec('three', 'scrollbar-layout.spec.ts', ['chromium-scrollbars'])] },
  ] };
  const files = discoverFiles(report, '/repo/frontend');
  assert.equal(files.length, 2);
  assert.deepEqual(files[0].tests, ['one:chromium', 'two:chromium', 'two:chromium-scrollbars']);
  assert.deepEqual(files[1].tests, ['three:chromium-scrollbars']);
  assert.throws(() => discoverFiles({ ...report, errors: [{ message: 'syntax error' }] }, '/repo/frontend'));
  assert.throws(() => discoverFiles({ ...report, suites: [report.suites[0], report.suites[0]] }, '/repo/frontend'));
  assert.throws(() => discoverFiles({ ...report, suites: [] }, '/repo/frontend'));
  assert.throws(() => discoverFiles({ ...report, suites: [{ specs: [spec('x', '../outside.spec.ts', ['chromium'])] }] }, '/repo/frontend'));
});

test('file filters are anchored, literal and keep the separate scrollbar project', () => {
  const pattern = new RegExp(filePattern('e2e/a+[x].spec.ts'));
  assert.ok(pattern.test('/repo/frontend/e2e/a+[x].spec.ts'));
  assert.ok(pattern.test('e2e/a+[x].spec.ts'));
  assert.ok(!pattern.test('e2e/aaaaax.spec.ts'));
  assert.ok(!pattern.test('e2e/a+[x].spec.ts.bak'));
  assert.ok(!pattern.test('other-e2e/a+[x].spec.ts'));
  assert.ok(new RegExp(filePattern('e2e/scrollbar-layout.spec.ts')).test('/repo/frontend/e2e/scrollbar-layout.spec.ts'));
});

test('rejects malformed shard ranges and timing data instead of silently dropping coverage', () => {
  assert.deepEqual(parseShard('2/3'), { current: 2, total: 3 });
  for (const input of ['0/3', '4/3', '1/0', '1/3;echo', '1.5/3', '1/9007199254740992', undefined]) {
    assert.throws(() => parseShard(input));
  }
  for (const bad of [{}, { schema: 1, files: {} }, { schema: 1, files: { x: { tests: 0, duration_ms: 4 } } },
    { schema: 1, files: { x: { tests: 1, duration_ms: NaN } } }]) {
    assert.throws(() => partition([group('a', 1)], bad, 1));
  }
  assert.throws(() => partition([group('a', 1)], profile, 3));
});

test('the committed timing profile measures every current spec file', () => {
  const measured = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/ci/e2e_timings.json'), 'utf8'));
  const specs = fs.readdirSync(path.join(__dirname, '../frontend/e2e'))
    .filter(name => name.endsWith('.spec.ts')).map(name => `e2e/${name}`);
  const missing = specs.filter(file => !measured.files[file]);
  assert.deepEqual(missing, [], 'Add each new spec to scripts/ci/e2e_timings.json: refresh the profile from '
    + 'a successful run (docs/testing-and-ci.md, "Duration-aware file partitions"), or add an estimate '
    + '{ tests, duration_ms } until the next refresh. Unmeasured files are balanced by the average only.');
  assert.deepEqual(Object.keys(measured.files).filter(file => !specs.includes(file)), [],
    'Remove deleted spec files from scripts/ci/e2e_timings.json.');
});

test('release discovery requires every spec file and both Chromium projects', () => {
  const files = [{ file: 'e2e/a.spec.ts', tests: ['a:chromium'] },
    { file: 'e2e/b.spec.ts', tests: ['b:chromium-scrollbars'] }];
  verifyDiscovery(files, profile);
  assert.throws(() => verifyDiscovery([files[0], { ...files[1], tests: ['b:chromium'] }], profile),
    /missing the chromium-scrollbars project/);
  assert.throws(() => verifyDiscovery(files.slice(1), profile));
  assert.throws(() => verifyDiscovery([group('a', 0), files[1]], profile));
  assert.throws(() => verifyDiscovery([group('extra', 1), ...files], profile));
});

test('release success requires each discovered test to pass in the expected partition', () => {
  const selected = { index: 4, files: [{ tests: ['a:chromium', 'b:chromium-scrollbars'] }] };
  const first = { id: 'a', project: 'chromium', status: 'passed' };
  const second = { id: 'b', project: 'chromium-scrollbars', status: 'passed' };
  const report = { status: 'passed', partition: '4/4', tests: [second, first] };
  verifyResults(selected, 4, report);
  for (const change of [
    { status: 'failed' }, { partition: '3/4' }, { partition: '1/3' }, { tests: [] }, { tests: [first] },
    { tests: [first, first] }, { tests: [first, second, first] },
    { tests: [first, { ...second, project: 'chromium' }] },
    { tests: [first, { ...second, status: 'skipped' }] },
    { tests: [first, { ...second, status: 'failed' }] },
  ]) assert.throws(() => verifyResults(selected, 4, { ...report, ...change }));
  assert.throws(() => verifyResults({ index: 4, files: [] }, 4, { ...report, tests: [] }));
});

test('the full release aggregate requires four checkout receipts from the same SHA and attempt', t => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/release-e2e.yml'), 'utf8');
  const script = workflow.match(/- name: Require four passing checkouts at the run SHA\n(?: +if: .*\n)? +run: \|\n((?: {10}.*\n)+)/)[1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-receipts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sha = '1'.repeat(40);
  function receiptDir(index, attempt) {
    return path.join(root, 'receipts', `release-shard-${index}-attempt-${attempt}`);
  }
  function verify() {
    return spawnSync('bash', ['-e', '-c', script], { cwd: root, env: {
      PATH: process.env.PATH, GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: '2', GITHUB_STEP_SUMMARY: path.join(root, 'summary'),
    } }).status;
  }
  for (let index = 1; index <= 4; index++) {
    const dir = receiptDir(index, 2);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `shard-${index}.sha`), `${sha}\n`);
  }
  assert.equal(verify(), 0);
  fs.mkdirSync(receiptDir(5, 2));
  assert.notEqual(verify(), 0, 'extra checkout');
  fs.rmdirSync(receiptDir(5, 2));
  fs.renameSync(receiptDir(4, 2), receiptDir(4, 1));
  assert.notEqual(verify(), 0, 'wrong attempt');
  fs.renameSync(receiptDir(4, 1), receiptDir(4, 2));
  const fourth = path.join(receiptDir(4, 2), 'shard-4.sha');
  fs.writeFileSync(fourth, `${'2'.repeat(40)}\n`);
  assert.notEqual(verify(), 0, 'wrong SHA');
  fs.unlinkSync(fourth);
  assert.notEqual(verify(), 0, 'missing checkout');
});

const timingLog = (shard, total, rows, overrides = {}) => {
  const tests = rows.flatMap(([file, count]) => Array.from({ length: count }, (_, n) => (
    { id: `${file}-${n}`, file, project: 'chromium', status: 'passed', retry: 0 })));
  const run = { status: 'passed', partition: `${shard}/${total}`, selected_count: tests.length, retries: 0, ...overrides };
  const line = (kind, value) => `2026-01-01T00:00:00.0000000Z E2E_TIMING_${kind} ${JSON.stringify(value)}\r`;
  return ['unrelated output', line('RUN', run),
    ...tests.map(({ id, file, project }) => line('SELECTED', { id, file, project })),
    ...tests.map(value => line('TEST', value)),
    ...rows.map(([file, count, duration_ms]) => line('FILE', { file, duration_ms, attempts: count }))].join('\n');
};
const costs = entries => ({ schema: 1, files: Object.fromEntries(entries.map(([file, duration_ms]) => (
  [file, { tests: 1, duration_ms }]))) });

test('timing logs are measured only from a complete, passing, retry-free run', () => {
  const reference = costs([['e2e/a.spec.ts', 100], ['e2e/b.spec.ts', 100]]);
  const first = timingLog(1, 2, [['e2e/a.spec.ts', 2, 200]]);
  const second = timingLog(2, 2, [['e2e/b.spec.ts', 1, 100]]);
  const measured = refresh.measure([first, second], reference);
  assert.equal(measured.tests, 3);
  assert.deepEqual(measured.files.get('e2e/a.spec.ts'), { tests: 2, duration_ms: 200 });
  for (const bad of [
    [first], [second, first], [first, first],
    [first, timingLog(2, 2, [['e2e/b.spec.ts', 1, 100]], { retries: 1 })],
    [first, timingLog(2, 2, [['e2e/b.spec.ts', 1, 100]], { status: 'failed' })],
    [first, timingLog(2, 2, [['e2e/b.spec.ts', 1, 100]], { selected_count: 2 })],
    [first, timingLog(2, 2, [['e2e/a.spec.ts', 2, 200]])],
    [first, second.replace('"status":"passed","retry":0', '"status":"skipped","retry":0')],
    [first, second.split('\n').filter(line => !line.includes('E2E_TIMING_FILE')).join('\n')],
    [first, ''],
  ]) assert.throws(() => refresh.measure(bad, reference));
});

test('a shard on a 1.25x slow runner gets its durations scaled down', () => {
  const names = ['a', 'b', 'grown', 'c', 'd', 'e'].map(name => `e2e/${name}.spec.ts`);
  const reference = costs(names.map(file => [file, 100]));
  const measured = refresh.measure([
    timingLog(1, 2, [[names[0], 1, 125], [names[1], 1, 125], [names[2], 1, 250]]),
    timingLog(2, 2, [[names[3], 1, 75], [names[4], 1, 75], [names[5], 1, 75]]),
  ], reference);
  assert.deepEqual(measured.speeds, [1.25, 0.75]);
  // The runner's share disappears; a file that really grew stays twice as expensive.
  assert.deepEqual(names.map(file => measured.files.get(file).duration_ms), [100, 100, 200, 100, 100, 100]);
});

test('a refreshed profile follows the current spec inventory and estimates newer files', () => {
  const measured = { tests: 3, speeds: [1], files: new Map([
    ['e2e/a.spec.ts', { tests: 2, duration_ms: 300 }], ['e2e/deleted.spec.ts', { tests: 1, duration_ms: 90 }]]) };
  const discovered = [{ file: 'e2e/b.spec.ts', tests: ['b:chromium-scrollbars'] },
    { file: 'e2e/a.spec.ts', tests: ['a:chromium'] }];
  const built = refresh.buildProfile(discovered, measured, { run_url: 'url', head_sha: 'sha' });
  assert.deepEqual(Object.keys(built.files), ['e2e/a.spec.ts', 'e2e/b.spec.ts']);
  assert.deepEqual(built.files['e2e/b.spec.ts'], { tests: 1, duration_ms: 130 });
  assert.deepEqual(built.source, {
    run_url: 'url', head_sha: 'sha', tests: 3, retries: 0, shard_speeds: [1], estimated: ['e2e/b.spec.ts'],
  });
});

test('reports a profile as stale only when its predicted spread passes the threshold', () => {
  const files = ['a', 'b', 'c', 'd'].map(name => group(name, 1));
  const profileOf = durations => costs(files.map((file, index) => [file.file, durations[index]]));
  const measured = profileOf([400_000, 300_000, 200_000, 100_000]);
  const fresh = refresh.assess(files, measured, measured, 2);
  assert.equal(fresh.stale, false);
  const stale = refresh.assess(files, profileOf([400_000, 100_000, 100_000, 400_000]), measured, 2);
  assert.deepEqual(stale.before, [700, 300]);
  assert.deepEqual(stale.after, [500, 500]);
  assert.equal(stale.stale, true);
  assert.equal(refresh.assess(files, profileOf([400_000, 100_000, 100_000, 400_000]), measured, 2, 400).stale, false);
  const source = { run_url: 'https://github.com/o/r/actions/runs/42', head_sha: 'sha', tests: 4, shard_speeds: [1, 1] };
  const text = refresh.report(stale, { source }, 120);
  assert.match(text, /is stale: its predicted spread is 400 s \(threshold: 120 s\)/);
  assert.match(text, /actions\/runs\/42 at `sha`/);
  assert.match(text, /node scripts\/ci\/refresh_e2e_timings\.cjs --force --run 42\n/);
  assert.doesNotMatch(refresh.report(fresh, { source }, 120), /--force/);
});

test('the weekly check only opens or comments on one issue and cannot change the repository', t => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/refresh-e2e-timings.yml'), 'utf8');
  assert.doesNotMatch(workflow, /secrets\.|git push|gh pr |contents: write|pull-requests:/);
  assert.match(workflow, /refresh_e2e_timings\.cjs --check /);
  const script = workflow.match(/- name: Open or update the issue\n(?: {8}.*\n)*? {8}run: \|\n((?: {10}.*\n)+)/)[1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timing-issue-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'gh'), '#!/bin/sh\necho "$@" >> "$CALLS"\n'
    + 'if [ "$2" = list ]; then echo "$EXISTING"; fi\n', { mode: 0o755 });
  const calls = existing => {
    const log = path.join(root, `calls-${existing || 'none'}`);
    const result = spawnSync('bash', ['-e', '-c', script], { env: {
      PATH: `${root}:${process.env.PATH}`, CALLS: log, EXISTING: existing, TITLE: 'title', RUNNER_TEMP: root,
    } });
    assert.equal(result.status, 0);
    // The first call is the search; its quoted --jq filter is on the same line.
    return fs.readFileSync(log, 'utf8').trim().split('\n').filter(line => !line.startsWith('issue list '));
  };
  const report = path.join(root, 'report.md');
  fs.writeFileSync(report, 'spread\n');
  assert.deepEqual(calls('5'), [`issue comment 5 --body-file ${report}`]);
  assert.equal(fs.readFileSync(report, 'utf8'), 'spread\n');
  assert.deepEqual(calls(''), [`issue create --title title --label ci --label P3 --body-file ${report}`]);
  assert.equal(fs.readFileSync(report, 'utf8'), 'spread\n\nParent epic: #1049\n');
});

test('only a green first-attempt run on main that executed every shard is measured', () => {
  const run = { id: 7, status: 'completed', conclusion: 'success', run_attempt: 1, head_branch: 'main',
    event: 'schedule', path: '.github/workflows/release-e2e.yml',
    head_repository: { full_name: 'OpenFarmPlanner/planner' } };
  assert.ok(refresh.eligibleRun(run));
  for (const change of [{ conclusion: 'failure' }, { run_attempt: 2 }, { head_branch: 'fix/x' },
    { event: 'pull_request' }, { path: '.github/workflows/e2e.yml' }, { head_repository: { full_name: 'a/b' } }]) {
    assert.ok(!refresh.eligibleRun({ ...run, ...change }));
  }
  const job = (shard, conclusion = 'success') => ({ id: shard, name: `Full Chromium (shard ${shard}/2)`, conclusion });
  assert.deepEqual(refresh.shardJobs([job(2), { name: 'Full release E2E result' }, job(1)]), [job(1), job(2)]);
  assert.equal(refresh.shardJobs([job(1)]), null);
  assert.equal(refresh.shardJobs([job(1), job(2, 'failure')]), null);

  const responses = {
    'actions/workflows/release-e2e.yml/runs?branch=main&status=success&per_page=50':
      { workflow_runs: [{ ...run, id: 9, run_attempt: 2 }, { ...run, id: 8 }, run] },
    'actions/runs/8/jobs?per_page=100': { jobs: [{ name: 'Full Chromium (shard ${{ matrix.shard }}/4)' }] },
    'actions/runs/7/jobs?per_page=100': { jobs: [job(1), job(2)] },
    'actions/runs/9': { ...run, id: 9, run_attempt: 2 },
  };
  const fetch = endpoint => JSON.stringify(responses[endpoint]);
  assert.equal(refresh.findRun(null, fetch).run.id, 7);
  assert.throws(() => refresh.findRun('9', fetch), /No green/);
});

test('reads the shard count from the release workflow and rejects unknown arguments', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/release-e2e.yml'), 'utf8');
  assert.equal(refresh.shardCount(workflow), 4);
  assert.throws(() => refresh.shardCount('nothing'));
  assert.deepEqual(refresh.parseArguments(['--run', '12', '--check']),
    { run: '12', report: null, check: true, force: false });
  for (const argv of [['--run', 'x'], ['--report'], ['--write']]) assert.throws(() => refresh.parseArguments(argv));
});

test('passes --allow-escape-sequences only when reading raw job logs', () => {
  assert.deepEqual(
    refresh.ghApiArgs('actions/runs/42'),
    ['api', 'repos/OpenFarmPlanner/planner/actions/runs/42'],
  );
  assert.deepEqual(
    refresh.ghApiArgs('actions/jobs/99/logs', { allowEscapeSequences: true }),
    ['api', '--allow-escape-sequences', 'repos/OpenFarmPlanner/planner/actions/jobs/99/logs'],
  );
});
