const { test } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const {
  REPO, WORKFLOW, JOB, encodeResult, publish, parseResult, failureFromLog, runTitle, verifyTask,
} = require('../scripts/ci/agent_task_context_verifier.cjs');

const SHA = 'a'.repeat(40);
const REQUEST = '0f8fad5b-d9cb-469f-a165-70867728950e';
const STARTED = Date.parse('2026-12-04T12:00:00Z');
const githubResponse = (value, status = 200, headers = ['X-Github-Request-Id: 1:2:3']) =>
  `HTTP/1.1 ${status} Status\r\n${headers.join('\r\n')}\r\n\r\n${value === undefined ? '' : JSON.stringify(value)}`;
const storageResponse = (text, status = 200) => `HTTP/1.1 ${status} Status\r\nContent-Type: text/plain\r\n\r\n${text}`;
const context = (changes = {}) => ({
  number: 1058, title: 'Queue', body: 'Approved', state: 'open', updated_at: '2026-12-04T11:59:00Z',
  user: { id: 159707412, login: 'stipsitzm' }, labels: [], comments: [], ...changes,
});
const envelope = (changes = {}) => ({
  schema: 1, repository: REPO, number: 1058, request_id: REQUEST, workflow_sha: SHA, run_id: 77, run_attempt: 1,
  context: context(), ...changes,
});
const logOf = lines => `﻿2026-12-04T12:00:01.1234567Z Current runner version '2.338.2'\n${
  lines.map(line => `2026-12-04T12:00:02.0000000Z ${line}`).join('\n')}\n`;
const run = (changes = {}) => ({
  id: 77, path: WORKFLOW, event: 'workflow_dispatch', head_branch: 'main', head_sha: SHA,
  repository: { full_name: REPO }, head_repository: { full_name: REPO }, display_title: runTitle(1058, REQUEST),
  run_attempt: 1, created_at: '2026-12-04T12:00:05Z', status: 'completed', conclusion: 'success',
  html_url: 'https://github.com/OpenFarmPlanner/planner/actions/runs/77', ...changes,
});
const job = (changes = {}) => ({ id: 88, name: JOB, run_id: 77, run_attempt: 1, head_sha: SHA, conclusion: 'success', ...changes });
const options = (changes = {}) => ({
  trustedSha: SHA, requestId: REQUEST, now: () => STARTED, sleep: async () => {}, pollMs: 0, ...changes,
});
const workflowEnv = (changes = {}) => ({
  GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: `${REPO}/${WORKFLOW}@refs/heads/main`, GITHUB_SHA: SHA, GITHUB_WORKFLOW_SHA: SHA,
  GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1', TASK_NUMBER: '1058', REQUEST_ID: REQUEST, ...changes,
});

function fakeGitHub(t, changes = {}) {
  const state = {
    main: SHA, runs: [run()], run: run(), jobs: [job()], log: logOf(encodeResult(envelope())),
    task: { updated_at: '2026-12-04T11:59:00Z' }, failures: {}, ...changes,
  };
  const calls = [];
  t.mock.method(cp, 'spawnSync', (binary, argv) => {
    assert.equal(binary, 'gh');
    const endpoint = argv[2];
    calls.push({ endpoint, method: argv[4], fields: argv.slice(5).filter((_, index) => index % 2) });
    const failure = Object.entries(state.failures).find(([suffix]) => endpoint.endsWith(suffix));
    if (failure) return failure[1];
    const ok = value => ({ status: 0, stdout: githubResponse(value) });
    if (endpoint.endsWith('/branches/main')) return ok({ commit: { sha: state.main } });
    if (endpoint.endsWith('/dispatches')) return { status: 0, stdout: githubResponse(undefined, 204) };
    if (endpoint.includes('/workflows/agent-task-context.yml/runs?')) return ok({ workflow_runs: state.runs });
    if (endpoint.endsWith('/actions/runs/77')) return ok(state.run);
    if (endpoint.includes('/actions/runs/77/jobs?')) return ok({ jobs: state.jobs });
    if (endpoint.endsWith('/actions/jobs/88/logs')) return { status: 0, stdout: storageResponse(state.log) };
    if (/\/(issues|pulls)\/1058$/.test(endpoint)) return ok(state.task);
    throw new Error(`Unexpected request ${endpoint}`);
  });
  return calls;
}

test('published results survive the log intact and task text cannot forge or command the log', () => {
  const forged = `${encodeResult(envelope({ number: 1 }))[0]}`;
  const body = `Approved\n2026-12-04T12:00:02.0000000Z ${forged}\n::add-mask::secret\n::stop-commands::x\n${'x'.repeat(20000)}`;
  const lines = [];
  const read = (number, { comments }) => {
    assert.equal(number, 1058);
    assert.equal(comments, true);
    return context({ body });
  };
  assert.equal(publish(workflowEnv(), { read, print: line => lines.push(line) }), 0);
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.match(line, /^AGENT_TASK_CONTEXT_V1 \d+\/\d+ [0-9a-f]{64} [A-Za-z0-9+/=]+$/);
    assert.ok(!line.includes('::'));
  }
  assert.deepEqual(parseResult(logOf(lines)), envelope({ context: context({ body }) }));
});

test('the publisher refuses anything but its own dispatch on main and records a fixed cause', () => {
  const refusals = [
    { GITHUB_REPOSITORY: 'someone/fork' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/other.yml@refs/heads/main` },
    { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) }, { GITHUB_SHA: 'main' }, { TASK_NUMBER: '1e3' }, { TASK_NUMBER: '0' },
    { REQUEST_ID: 'not-a-uuid' },
  ];
  for (const change of refusals) {
    const lines = [];
    const read = () => assert.fail('The reader must not run');
    assert.equal(publish(workflowEnv(change), { read, print: line => lines.push(line) }), 1);
    assert.equal(lines.length, 1);
    assert.throws(() => parseResult(logOf(lines)), /no complete result/);
    assert.match(failureFromLog(logOf(lines)), /only runs from its own workflow|Invalid verification request/);
  }
  const lines = [];
  const read = () => { throw new Error('Task author or last editor is not the authorized owner.'); };
  assert.equal(publish(workflowEnv(), { read, print: line => lines.push(line) }), 1);
  assert.equal(failureFromLog(logOf(lines)), 'Task author or last editor is not the authorized owner.');
});

test('incomplete, duplicated, mixed or altered log results are rejected', () => {
  const lines = encodeResult(envelope({ context: context({ body: 'x'.repeat(30000) }) }));
  assert.ok(lines.length > 2);
  const other = encodeResult(envelope({ number: 7 }));
  const tampered = lines.map((line, index) => (index === 1 ? `${line.slice(0, -4)}AAAA` : line));
  assert.throws(() => parseResult(logOf([])), /no complete result/);
  assert.throws(() => parseResult(logOf(lines.slice(1))), /no complete result/);
  assert.throws(() => parseResult(logOf([...lines, lines[0]])), /ambiguous/);
  assert.throws(() => parseResult(logOf([...lines, ...other])), /ambiguous/);
  assert.throws(() => parseResult(logOf(tampered)), /corrupted/);
  const loose = 'e30=e30=';
  const digest = require('node:crypto').createHash('sha256').update(loose).digest('hex');
  assert.throws(() => parseResult(logOf([`AGENT_TASK_CONTEXT_V1 1/1 ${digest} ${loose}`])), /corrupted/);
  // Marker text that does not start a log line's content is not a result line.
  assert.throws(() => parseResult(logOf(other.map(line => `echo ${line}`))), /no complete result/);
  assert.throws(() => parseResult(other.join('\n')), /no complete result/);
  assert.equal(failureFromLog(logOf(['AGENT_TASK_CONTEXT_V1_ERROR ' + Buffer.from('\u001b[31m').toString('base64')])),
    'no readable cause was recorded');
});

test('the client dispatches on main, waits for its run and returns the verified context', async t => {
  let polls = 0;
  const calls = fakeGitHub(t, { runs: [run({ status: 'queued', conclusion: null })] });
  t.mock.method(cp, 'spawnSync', ((original) => (binary, argv) => {
    if (argv[2].endsWith('/actions/runs/77') && polls++ === 0) {
      return { status: 0, stdout: githubResponse(run({ status: 'in_progress', conclusion: null })) };
    }
    return original(binary, argv);
  })(cp.spawnSync));
  const result = await verifyTask(1058, options());
  assert.deepEqual(result.context, context());
  const dispatch = calls.find(call => call.endpoint.endsWith('/dispatches'));
  assert.equal(dispatch.method, 'POST');
  assert.deepEqual(dispatch.fields, ['ref=main', 'inputs[number]=1058', `inputs[request_id]=${REQUEST}`]);
  assert.ok(calls.findIndex(call => call.endpoint.endsWith('/branches/main')) < calls.indexOf(dispatch));
  assert.equal(polls, 2);
});

test('pull request tasks are checked for later changes on the pull request', async t => {
  const pr = envelope({ context: context({ pull_request: {} }) });
  const calls = fakeGitHub(t, { log: logOf(encodeResult(pr)) });
  assert.deepEqual((await verifyTask(1058, options())).context, pr.context);
  assert.ok(calls.some(call => call.endpoint.endsWith('/pulls/1058')));
});

test('the client fails closed on every unverifiable run, job, result or snapshot', async t => {
  const cases = [
    ['stale checkout', { main: 'b'.repeat(40) }, /not current main/],
    ['other workflow', { run: run({ path: '.github/workflows/other.yml' }) }, /first attempt of the trusted workflow/],
    ['other branch', { run: run({ head_branch: 'feature' }) }, /first attempt of the trusted workflow/],
    ['fork head', { run: run({ head_repository: { full_name: 'someone/planner' } }) }, /first attempt/],
    ['re-run', { run: run({ run_attempt: 2 }) }, /first attempt/],
    ['other event', { run: run({ event: 'push' }) }, /first attempt/],
    ['old run', { run: run({ created_at: '2026-12-04T11:50:00Z' }) }, /first attempt/],
    ['main moved', { run: run({ head_sha: 'c'.repeat(40) }) }, /Main moved/],
    ['two jobs', { jobs: [job(), job({ id: 89, run_attempt: 2 })] }, /unexpected jobs/],
    ['renamed job', { jobs: [job({ name: 'Other' })] }, /unexpected jobs/],
    ['re-run job', { jobs: [job({ run_attempt: 2 })] }, /unexpected jobs/],
    ['job on other commit', { jobs: [job({ head_sha: 'c'.repeat(40) })] }, /unexpected jobs/],
    ['run swapped after listing', { run: run({ id: 79 }) }, /could not be identified/],
    ['run renamed after listing', { run: run({ display_title: 'Agent task context 1058 other' }) }, /first attempt/],
    ['failed job in a successful run', { jobs: [job({ conclusion: 'failure' })] }, /rejected #1058/],
    ['other task in context', { log: logOf(encodeResult(envelope({ context: context({ number: 7 }) }))) }, /another request/],
    ['other request', { log: logOf(encodeResult(envelope({ request_id: '1f8fad5b-d9cb-469f-a165-70867728950e' }))) }, /another request/],
    ['other task', { log: logOf(encodeResult(envelope({ number: 7 }))) }, /another request/],
    ['other workflow revision', { log: logOf(encodeResult(envelope({ workflow_sha: 'c'.repeat(40) }))) }, /another request/],
    ['other run', { log: logOf(encodeResult(envelope({ run_id: 76 }))) }, /another request/],
    ['missing result', { log: logOf([]) }, /no complete result/],
    ['changed task', { task: { updated_at: '2026-12-04T12:00:30Z' } }, /changed after verification/],
    ['ambiguous runs', { runs: [run(), run({ id: 78 })] }, /More than one verifier run/],
    ['rejected task', {
      run: run({ conclusion: 'failure' }), jobs: [job({ conclusion: 'failure' })],
      log: logOf(['AGENT_TASK_CONTEXT_V1_ERROR ' + Buffer.from('Task author or last editor is not the authorized owner.').toString('base64')]),
    }, /rejected #1058: Task author or last editor is not the authorized owner\. \(https:/],
    ['failed without cause', { run: run({ conclusion: 'cancelled' }) }, /rejected #1058: no readable cause/],
  ];
  for (const [name, changes, error] of cases) {
    await t.test(name, async t => {
      const calls = fakeGitHub(t, changes);
      await assert.rejects(verifyTask(1058, options()), error);
      if (name === 'stale checkout') assert.ok(!calls.some(call => call.endpoint.endsWith('/dispatches')));
    });
  }
});

test('the client stops waiting and names refusals by the environment or the log host', async t => {
  await t.test('no run', async t => {
    let clock = STARTED;
    fakeGitHub(t, { runs: [run({ display_title: 'Agent task context 1058 other' })] });
    await assert.rejects(verifyTask(1058, options({ now: () => (clock += 30000) })), /did not start in time/);
  });
  await t.test('unfinished run', async t => {
    let clock = STARTED;
    fakeGitHub(t, { runs: [run({ status: 'queued' })], run: run({ status: 'in_progress' }) });
    await assert.rejects(verifyTask(1058, options({ now: () => (clock += 60000) })), /did not finish in time/);
  });
  await t.test('proxy refusal', async t => {
    fakeGitHub(t, { failures: { '/dispatches': { status: 1, stdout: githubResponse({}, 403, ['Server: proxy']) } } });
    await assert.rejects(verifyTask(1058, options()), error => error.code === 'environment-policy'
      && /verifier dispatch failed because the execution environment refused it/.test(error.message));
  });
  await t.test('log host failure', async t => {
    fakeGitHub(t, { failures: { '/logs': { status: 1, stdout: storageResponse('gone', 404) } } });
    await assert.rejects(verifyTask(1058, options()), /job log failed because it answered HTTP 404/);
  });
  await t.test('invalid input', async t => {
    const calls = fakeGitHub(t);
    await assert.rejects(verifyTask(0, options()), /Invalid task number/);
    await assert.rejects(verifyTask(1058, options({ trustedSha: null })), /could not be identified/);
    assert.equal(calls.length, 0);
  });
});
