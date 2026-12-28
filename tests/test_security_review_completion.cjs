const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { evaluate, parseApproval, approvedReview, readArtifact, snapshot, enforce, verifiedNativeCodexReview, verifiedNativeContext,
  verifiedAntigravityReview, ANTIGRAVITY_OWNER_ID, TERMINAL_STATES } =
  require('../.github/scripts/security-review-completion.cjs');

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const SCOPE = ['backend/farm/views/crops.py'];
const triage = { head_sha: HEAD, scope: SCOPE, security_required: true };
const completed = { state: 'claude_completed', provider: 'claude', result: 'no_issues', head_sha: HEAD, scope: SCOPE, url: 'run' };
const input = changes => ({ head: HEAD, scope: SCOPE, triage, ...changes });

test('only verified completion or an explicit exemption/approval can allow the gate', () => {
  assert.equal(evaluate(input({ claude: completed })).state, 'claude_completed');
  assert.equal(evaluate(input({ claude: completed })).allowed, true);
  const skipped = evaluate(input({ triage: { ...triage, security_required: false } }));
  assert.equal(skipped.state, 'triage_skipped');
  assert.match(skipped.reason, /not security reviewed/);
  for (const [state, changes] of [
    ['triage_pending', { triage: null }],
    ['review_pending', {}],
    ['claude_allowance_exhausted', { claude: { state: 'claude_allowance_exhausted' } }],
    ['claude_failed', { failed: true }],
    ['review_pending', { claude: { ...completed, state: 'claude_finishing' } }],
    ['codex_pending', { request: {} }],
    ['codex_rejected', { request: {}, rejection: {} }],
    ['manual_review_required', { triage: { ...triage, self_changed: true } }],
    ['manual_review_required', { triage: { ...triage, self_push: true } }],
    ['stale_review', { claude: { ...completed, head_sha: OLD } }],
    ['stale_review', { claude: { ...completed, scope: [] } }],
    ['stale_review', { triage: { ...triage, head_sha: OLD, security_required: false } }],
  ]) {
    const result = evaluate(input(changes));
    assert.equal(result.state, state);
    assert.equal(result.allowed, false, state);
  }
});

function approvalComment(mode = 'manual', sha = HEAD, overrides = {}) {
  const statement = mode === 'manual'
    ? 'I independently reviewed this exact commit and approve its security review.'
    : 'I verified the completed Codex Security Report for this exact commit.';
  const report = mode === 'manual' ? 'https://github.com/owner/repo/pull/1#issuecomment-10'
    : 'https://chatgpt.com/codex/tasks/task_review';
  return { id: 11, user: { login: 'maintainer', type: 'User' }, created_at: '2026-11-12T10:01:00Z',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-11',
    body: `/security-review approve ${mode} ${sha} ${report}\n${statement}\nResult: No unresolved findings\nReviewed base: ${OLD}\nReason: provider unavailable`, ...overrides };
}
const reportComment = { id: 10, user: { login: 'reviewer', type: 'User' },
  created_at: '2026-11-12T10:00:00Z', body: `<!-- manual-security-review:${HEAD} -->\nScope: \`${SCOPE[0]}\`\nReviewed base: ${OLD}\nResult: No unresolved findings` };

test('approval requires a human, an exact SHA, explicit statement and a supported report URL', () => {
  assert.ok(parseApproval(approvalComment(), HEAD));
  assert.ok(parseApproval(approvalComment('codex'), HEAD));
  assert.ok(parseApproval({ ...approvalComment(), body: approvalComment().body.replaceAll('\n', '\r\n') }, HEAD));
  assert.equal(parseApproval(approvalComment('manual', OLD), HEAD), null);
  assert.equal(parseApproval(approvalComment('codex', HEAD, { user: { type: 'Bot' } }), HEAD), null);
  assert.equal(parseApproval(approvalComment('codex', HEAD, { body: approvalComment('codex').body.replace('chatgpt.com', 'evil.test') }), HEAD), null);
  assert.equal(parseApproval({ ...approvalComment(), body: '/security-review approve manual ' + HEAD + ' https://github.com\nLGTM' }, HEAD), null);
  assert.equal(parseApproval({ ...approvalComment('codex'), body: approvalComment('codex').body.replace('Result: No unresolved findings', '') }, HEAD), null);
});

test('manual contingency is authorized, scoped, linked, and rejects authoring-session self-review', async () => {
  const github = { rest: { repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: 'admin' } }) } } };
  const args = { github, coordinates: { owner: 'owner', repo: 'repo', issue_number: 1 },
    head: HEAD, base: OLD, scope: SCOPE, comments: [reportComment, approvalComment()] };
  assert.equal((await approvedReview(args)).mode, 'manual');
  for (const body of [reportComment.body + '\nAuthoring-session review',
    reportComment.body.replace(SCOPE[0], 'another-file'), reportComment.body.replace(HEAD, OLD)]) {
    assert.equal(await approvedReview({ ...args, comments: [{ ...reportComment, body }, approvalComment()] }), null);
  }
  github.rest.repos.getCollaboratorPermissionLevel = async () => ({ data: { permission: 'read' } });
  assert.equal(await approvedReview(args), null);
});

test('Codex task attestation remains distinct from automatic completion and manual code review', async () => {
  const github = { rest: { repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: 'maintain' } }) } } };
  const approval = await approvedReview({ github, coordinates: {}, comments: [approvalComment('codex')], head: HEAD, base: OLD, scope: SCOPE });
  const result = evaluate(input({ approval }));
  assert.equal(result.state, 'codex_completed_attested');
  assert.match(result.reason, /not automated verification/);
});

test('every contingency route binds the current base even without verifiable native evidence', async () => {
  for (const native of [false, true]) {
    for (const mode of ['manual', 'codex']) {
      const f = native ? nativeSnapshotFixture() : fixture();
      f.args.expectedHead = HEAD;
      if (native) f.receipt.body = f.receipt.body.replace('chatgpt.com', 'unsupported.example');
      else f.args.github.rest.repos = { getCollaboratorPermissionLevel: async () => ({ data: { permission: 'maintain' } }) };
      f.args.codexVerifier = async () => ({ allowed: false, state: 'codex_evidence_invalid' });
      const approval = approvalComment(mode);
      f.comments.push(reportComment, approval);
      assert.equal((await snapshot(f.args)).allowed, true);
      approval.body = approval.body.replace(`Reviewed base: ${OLD}\n`, '');
      assert.equal((await snapshot(f.args)).allowed, false, `${native}/${mode}: head-only approval`);
      approval.body = approvalComment(mode).body;
      f.args.github.rest.pulls.get = async () => ({ data: { state: 'open', base: { sha: HEAD },
        labels: [], user: { login: 'author' }, head: { sha: HEAD, repo: { full_name: 'owner/repo' } } } });
      assert.equal((await snapshot(f.args)).allowed, false, `${native}/${mode}: old-base approval`);
    }
  }
});

function fixture(changes = {}) {
  const pr = { number: 1, state: 'open', draft: false, base: { sha: OLD }, user: { login: 'author' }, labels: [],
    head: { sha: HEAD, ref: 'fix/test', repo: { full_name: 'owner/repo' } }, ...changes };
  const jobs = [{ name: 'Triage', conclusion: 'success' }, { name: 'Claude security review', conclusion: 'success' }];
  const comments = [];
  const run = { id: 99, run_attempt: 1, created_at: '2026-11-16T21:34:30Z', head_sha: HEAD, head_branch: 'fix/test', head_repository: { full_name: 'owner/repo' }, pull_requests: [{ number: 1 }] };
  const methods = { files() {}, comments() {}, jobs() {} };
  const github = { rest: {
    pulls: { get: async () => ({ data: pr }), listFiles: methods.files },
    issues: { listComments: methods.comments },
    actions: { listWorkflowRuns: async () => ({ data: { workflow_runs: [run] } }), listJobsForWorkflowRun: methods.jobs },
  }, paginate: async method => method === methods.files ? SCOPE.map(filename => ({ filename, status: 'modified' }))
    : method === methods.comments ? comments : jobs };
  const artifacts = { 'security-review-triage': { ...triage, pull_request: 1 }, 'security-review-completion': completed };
  return { pr, jobs, comments, run, artifacts, args: { github,
    context: { repo: { owner: 'owner', repo: 'repo' }, payload: { pull_request: { number: 1 } } },
    expectedHead: HEAD, artifactReader: async ({ name }) => artifacts[name] ?? null } };
}

test('snapshot requires completed provider job and evidence for current head/scope', async () => {
  const f = fixture();
  assert.equal((await snapshot(f.args)).state, 'claude_completed');
  f.jobs[1].conclusion = 'failure';
  assert.equal((await snapshot(f.args)).allowed, false);
  f.jobs[1].conclusion = 'success';
  f.artifacts['security-review-completion'] = { ...completed, head_sha: OLD };
  assert.equal((await snapshot(f.args)).state, 'stale_review');
  f.pr.head.sha = OLD;
  assert.equal((await snapshot(f.args)).state, 'stale_head');
});

test('completion evidence read while its provider job is still finishing stays pending', async () => {
  for (const status of ['queued', 'in_progress']) {
    const f = fixture();
    Object.assign(f.jobs[1], { status, conclusion: null });
    const reader = f.args.artifactReader;
    // The jobs list predates the artifact read; success becomes visible in between.
    f.args.artifactReader = async args => {
      const report = await reader(args);
      if (args.name === 'security-review-completion') f.jobs[1] = { ...f.jobs[1], status: 'completed', conclusion: 'success' };
      return report;
    };
    const pending = await snapshot(f.args);
    assert.deepEqual([pending.state, pending.allowed], ['review_pending', false], status);
    assert.equal((await snapshot(f.args)).state, 'claude_completed', status);
  }
  const f = fixture();
  Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
  f.artifacts['security-review-completion'] = { ...completed, head_sha: OLD };
  assert.equal((await snapshot(f.args)).state, 'review_pending');
  Object.assign(f.jobs[1], { status: 'completed', conclusion: 'success' });
  assert.equal((await snapshot(f.args)).state, 'stale_review');
  for (const changes of [{ scope: [] }, { result: 'issues_open' }, { provider: 'codex' }]) {
    f.artifacts['security-review-completion'] = { ...completed, ...changes };
    assert.equal((await snapshot(f.args)).allowed, false, JSON.stringify(changes));
  }
  f.artifacts['security-review-completion'] = completed;
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped', 'neutral']) {
    Object.assign(f.jobs[1], { status: 'completed', conclusion });
    assert.equal((await snapshot(f.args)).state, 'claude_failed', conclusion);
  }
  Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
  f.jobs[0].conclusion = 'failure';
  assert.equal((await snapshot(f.args)).state, 'claude_failed');
  f.jobs[0].conclusion = 'success';
  // A wrong run or attempt yields no evidence; an unfinished job never fills that gap.
  delete f.artifacts['security-review-completion'];
  assert.equal((await snapshot(f.args)).state, 'review_pending');
  Object.assign(f.jobs[1], { status: 'completed', conclusion: 'success' });
  assert.equal((await snapshot(f.args)).state, 'review_pending');
  f.jobs.splice(1, 1);
  f.artifacts['security-review-completion'] = completed;
  assert.equal((await snapshot(f.args)).state, 'claude_failed');
});

test('a completion artifact that is listed but not yet readable stays pending only while its job finishes (#1091, #2114)', async () => {
  const f = fixture();
  const reader = f.args.artifactReader;
  const failWith = error => async args => {
    if (args.name === 'security-review-completion') throw error;
    return reader(args);
  };
  const errors = [
    [Object.assign(new Error('Not Found'), { status: 404 }), /Not Found/],
    [Object.assign(new Error('Forbidden'), { status: 403 }), /Forbidden/],
    [Object.assign(new Error('Bad Gateway'), { status: 502 }), /Bad Gateway/],
    [Object.assign(new Error('Command failed: unzip'), { status: undefined }), /unzip/],
    [new SyntaxError('Unexpected end of JSON input'), /Unexpected end of JSON input/],
  ];
  for (const [error, pattern] of errors) {
    Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
    f.args.artifactReader = failWith(error);
    assert.equal((await snapshot(f.args)).state, 'review_pending', String(error));
    // Once the job has a conclusion, an unreadable artifact is no longer a timing gap.
    Object.assign(f.jobs[1], { status: 'completed', conclusion: 'success' });
    await assert.rejects(snapshot(f.args), pattern);
  }
});

test('bounded polling waits for a finishing provider job and stops on its real conclusion', async () => {
  let time = 0, polls = 0;
  const core = { info() {}, setOutput() {}, setFailed() {},
    summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } };
  const poll = async (conclusion, finishAfter) => {
    const f = fixture();
    Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
    time = 0; polls = 0;
    const result = await enforce({ github: f.args.github, context: f.args.context, core, expectedHead: HEAD,
      timeoutMs: 100, intervalMs: 30, now: () => time, wait: async ms => { time += ms; },
      inspect: async args => {
        if (++polls > finishAfter) Object.assign(f.jobs[1], { status: 'completed', conclusion });
        return snapshot({ ...f.args, ...args });
      } });
    return { result, polls };
  };
  let { result, polls: count } = await poll('success', 2);
  assert.deepEqual([result.state, result.allowed, count], ['claude_completed', true, 3]);
  ({ result, polls: count } = await poll('failure', 1));
  assert.deepEqual([result.state, result.allowed, count], ['claude_failed', false, 2]);
  ({ result } = await poll('cancelled', 1));
  assert.equal(result.state, 'claude_failed');
  ({ result } = await poll('success', Infinity));
  assert.deepEqual([result.state, result.allowed], ['timed_out', false]);
  assert.match(result.reason, /review_pending/);
});

test('authenticated local execution is accepted without a manual approval or available cloud provider', async () => {
  const f = fixture();
  f.jobs[1].conclusion = 'failure';
  f.artifacts['security-review-completion'] = { state: 'claude_allowance_exhausted' };
  f.args.codexVerifier = async input => {
    assert.equal(input.head, HEAD);
    assert.equal(input.base, OLD);
    assert.deepEqual(input.scope, SCOPE);
    return { state: 'codex_local_completed', allowed: true, evidence: 'signed report' };
  };
  assert.equal((await snapshot(f.args)).allowed, true);
  f.args.codexVerifier = async () => ({ state: 'codex_local_incomplete', allowed: false });
  assert.equal((await snapshot(f.args)).allowed, false);
});

test('real GitHub empty pull_requests metadata is supported without accepting another PR artifact', async () => {
  const f = fixture();
  f.run.pull_requests = [];
  assert.equal((await snapshot(f.args)).state, 'claude_completed');
  f.run.head_branch = 'another-branch';
  assert.equal((await snapshot(f.args)).allowed, false);
});

test('own-fix pushes require genuine review of the final head, without starting a review loop', async () => {
  const f = fixture();
  f.artifacts['security-review-triage'] = { ...triage, pull_request: 1, self_push: true };
  delete f.artifacts['security-review-completion'];
  f.jobs[1].conclusion = 'skipped';
  const original = { ...f.run, id: 98, head_sha: OLD };
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [f.run, original] } });
  const previous = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun && args.run_id === 98
    ? [{ name: 'Claude security review', conclusion: 'success' }] : previous(method, args);
  let finalReport = { ...completed, head_sha: OLD };
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => args.run.id === 98
    ? args.name === 'security-review-triage' ? { pull_request: 1 } : finalReport : reader(args);
  assert.equal((await snapshot(f.args)).allowed, false);
  finalReport = completed;
  assert.equal((await snapshot(f.args)).state, 'claude_completed');
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun && args.run_id === 98
    ? [{ name: 'Claude security review', status: 'in_progress', conclusion: null }] : previous(method, args);
  assert.equal((await snapshot(f.args)).state, 'review_pending');
});

// Lists an older and a newer exact-head run in the given API order, each with its own jobs and evidence.
function sameHeadRuns(f, { older = {}, newer = {}, apiOrder = 'older-first' }) {
  const entries = [{ run: { ...f.run, id: 98 }, jobs: f.jobs, artifacts: f.artifacts, ...older },
    { run: f.run, jobs: f.jobs, artifacts: f.artifacts, ...newer }];
  const listed = entries.map(entry => entry.run);
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs:
    apiOrder === 'older-first' ? listed : [...listed].reverse() } });
  const byRun = run => entries.find(entry => entry.run === run);
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
    ? entries.find(entry => entry.run.id === args.run_id).jobs : paginate(method, args);
  f.args.artifactReader = async args => byRun(args.run).artifacts[args.name] ?? null;
  return listed;
}

const runJobs = (triageConclusion, reviewConclusion, status = 'completed') => [
  { name: 'Triage', status: 'completed', conclusion: triageConclusion },
  { name: 'Claude security review', status, conclusion: reviewConclusion }];

test('runs created in the same second select the newest run regardless of API order (#1179)', async () => {
  for (const apiOrder of ['older-first', 'newer-first']) {
    // Concurrency cancelled the lower run ID; the later run in the same second completed.
    const f = fixture();
    sameHeadRuns(f, { apiOrder, older: { run: { ...f.run, id: 43961454080 },
      jobs: runJobs('cancelled', 'cancelled'), artifacts: {} }, newer: { run: { ...f.run, id: 43961454290 } } });
    assert.equal((await snapshot(f.args)).state, 'claude_completed', apiOrder);
  }
  // Equal timestamps and run IDs fall back to the newest attempt.
  const f = fixture();
  const [latest] = sameHeadRuns(f, { apiOrder: 'newer-first', older: { run: { ...f.run, run_attempt: 2 } } });
  const selected = [];
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => { selected.push(args.run); return reader(args); };
  await snapshot(f.args);
  assert.equal(selected[0], latest);
});

test('a newer same-head failure, cancellation or pending run still wins over an older success (#1179)', async () => {
  const triageOnly = { 'security-review-triage': { ...triage, pull_request: 1 } };
  const cases = [
    ['claude_failed', runJobs('success', 'failure'), { ...triageOnly, 'security-review-completion': { state: 'claude_failed' } }],
    ['claude_failed', runJobs('success', 'cancelled'), triageOnly],
    ['review_pending', runJobs('success', null, 'in_progress'), triageOnly],
    ['triage_failed', runJobs('failure', 'skipped'), {}],
    ['triage_failed', runJobs('cancelled', 'cancelled'), {}],
    ['triage_pending', [], {}],
  ];
  for (const [state, jobs, artifacts] of cases) {
    for (const timing of ['earlier second', 'same second']) {
      for (const apiOrder of ['older-first', 'newer-first']) {
        const f = fixture();
        sameHeadRuns(f, { apiOrder, older: timing === 'earlier second'
          ? { run: { ...f.run, id: 100, created_at: '2026-11-16T21:34:29Z' } } : {},
        newer: { run: timing === 'same second' ? f.run : { ...f.run, id: 98 }, jobs, artifacts } });
        const result = await snapshot(f.args);
        assert.deepEqual([result.state, result.allowed], [state, false], `${state}/${timing}/${apiOrder}`);
      }
    }
  }
});

test('runs without a usable creation time or identity fail closed instead of guessing an order', async () => {
  for (const changes of [{ created_at: undefined }, { created_at: 'not a date' }, { id: '100' }, { run_attempt: 1.5 }]) {
    const f = fixture();
    sameHeadRuns(f, { newer: { run: { ...f.run, id: 100, ...changes } } });
    const result = await snapshot(f.args);
    assert.deepEqual([result.state, result.allowed], ['evidence_unavailable', false], JSON.stringify(changes));
  }
  // Another branch's malformed run is not part of this PR's selection.
  const f = fixture();
  sameHeadRuns(f, { newer: { run: { ...f.run, id: 100, created_at: undefined, head_branch: 'other' } } });
  assert.equal((await snapshot(f.args)).state, 'claude_completed');
});

test('delivered request, bot rejection, silence and a reaction are never clean completion', async () => {
  const f = fixture();
  f.jobs[1].conclusion = 'failure';
  f.artifacts['security-review-completion'] = { state: 'claude_allowance_exhausted' };
  f.comments.push({ created_at: '2026-11-12T10:00:00Z', body: `@codex security review\n<!-- codex-security-fallback:${HEAD} -->`, reactions: { eyes: 1 } });
  assert.equal((await snapshot(f.args)).state, 'codex_pending');
  f.comments.push({ created_at: '2026-11-12T10:00:03Z', user: { login: 'chatgpt-codex-connector[bot]', type: 'Bot' },
    body: 'To use Codex here, create a Codex account and connect to github.' });
  assert.equal((await snapshot(f.args)).state, 'codex_rejected');
});

test('draft, fork, Dependabot and explicit skip exemptions are not security reviewed', async () => {
  for (const changes of [{ draft: true }, { user: { login: 'dependabot[bot]' } },
    { labels: [{ name: 'skip-claude' }] }, { head: { sha: HEAD, repo: { full_name: 'fork/repo' } } }]) {
    const result = await snapshot(fixture(changes).args);
    assert.equal(result.state, 'triage_skipped');
    assert.match(result.reason, /not security reviewed/);
  }
});

test('reruns/new pushes cannot inherit older triage or review evidence', async () => {
  const f = fixture();
  f.run.head_sha = OLD;
  assert.equal((await snapshot(f.args)).allowed, false);
  f.run.head_sha = HEAD;
  f.artifacts['security-review-triage'] = { ...triage, pull_request: 2 };
  assert.equal((await snapshot(f.args)).allowed, false);
  f.artifacts['security-review-triage'] = { ...triage, pull_request: 1, security_required: false };
  f.pr.labels = [{ name: 'claude-security' }];
  assert.equal((await snapshot(f.args)).allowed, false);
});

test('artifact evidence is bound to its trusted workflow run and current attempt', async () => {
  const run = { id: 99, run_attempt: 2, head_sha: HEAD };
  const artifact = { id: 10, name: 'security-review-completion', expired: false, size_in_bytes: 1000,
    workflow_run: { id: 99, head_sha: HEAD } };
  let report = { schema: 1, run_id: 99, run_attempt: 2, ...completed };
  const github = { rest: { actions: { listWorkflowRunArtifacts() {}, downloadArtifact: async () => ({ data: execFileSync('python3', ['-c',
    'import io,json,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); z.writestr("security-review-completion.json",sys.argv[1]); z.close(); sys.stdout.buffer.write(b.getvalue())',
    JSON.stringify(report)]) }) } }, paginate: async () => [artifact] };
  const args = { github, coordinates: { owner: 'owner', repo: 'repo' }, run,
    name: 'security-review-completion', filename: 'security-review-completion.json' };
  assert.equal((await readArtifact(args)).state, 'claude_completed');
  report = { ...report, run_attempt: 1 };
  assert.equal(await readArtifact(args), null);
  report = { ...report, run_attempt: 2, run_id: 100 };
  assert.equal(await readArtifact(args), null);
  artifact.workflow_run.head_sha = OLD;
  assert.equal(await readArtifact(args), null);
  artifact.workflow_run.head_sha = HEAD;
  artifact.expired = true;
  assert.equal(await readArtifact(args), null);
});

test('self-changing review workflow cannot turn its own edited triage into an exemption', async () => {
  const f = fixture();
  f.args.github.rest.pulls.listFiles = () => {};
  const previous = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.pulls.listFiles
    ? [{ filename: '.github/workflows/claude-pr.yml', status: 'modified' }] : previous(method, args);
  f.artifacts['security-review-triage'] = { ...triage, scope: ['.github/workflows/claude-pr.yml'], security_required: false, pull_request: 1 };
  assert.equal((await snapshot(f.args)).state, 'manual_review_required');
});

test('bounded polling reports timeout, permits an evidenced retry, and stops on rejection', async () => {
  let time = 0;
  const output = [], summary = { addHeading() { return this; }, addRaw(value) { output.push(value); return this; }, async write() {} };
  const core = { info() {}, summary, setOutput() {}, setFailed(value) { output.push(value); } };
  const args = { github: {}, context: { repo: { owner: 'owner', repo: 'repo' } }, core, expectedHead: HEAD, timeoutMs: 100, intervalMs: 50,
    now: () => time, wait: async ms => { time += ms; } };
  assert.equal((await enforce({ ...args, inspect: async () => evaluate(input({ request: {} })) })).state, 'timed_out');
  assert.ok(output.some(line => /blocked: timed_out/.test(line)));
  assert.ok(output.some(line => /trusted local Codex launcher/.test(line)));
  assert.equal((await enforce({ ...args, inspect: async () => evaluate(input({ claude: completed })) })).allowed, true);
  time = 0;
  assert.equal((await enforce({ ...args, inspect: async () => evaluate(input({ request: {}, rejection: {} })) })).state, 'codex_rejected');
  assert.equal(time, 0);
  assert.equal((await enforce({ ...args, inspect: async () => { throw new Error('API unavailable'); } })).state, 'evidence_unavailable');
});

test('required quality job loads immutable base policy and bootstrap needs explicit human approval', async () => {
  const workflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  const quality = workflow.slice(workflow.indexOf('  quality:'));
  assert.match(quality, /persist-credentials: false/);
  assert.match(quality, /needs: security-review-completion/);
  assert.match(quality, /if: always\(\)/);
  assert.match(quality, /needs\.security-review-completion\.result != 'success'/);
  assert.doesNotMatch(quality, /actions: read|pull-requests: read/);
  const start = workflow.indexOf('      - name: Evaluate security review completion');
  const end = workflow.indexOf('  quality:', start);
  const script = workflow.slice(start, end).split('          script: |\n')[1]
    .split('\n').map(line => line.startsWith('            ') ? line.slice(12) : line).join('\n');
  const runScript = new (Object.getPrototypeOf(async function () {}).constructor)('github', 'context', 'core', 'require', script);
  const { args, comments } = fixture();
  args.context.payload.pull_request = { number: 1, head: { sha: HEAD }, base: { sha: OLD } };
  args.github.rest.repos = {
    getContent: async ({ ref }) => { assert.equal(ref, OLD); throw Object.assign(new Error('missing'), { status: 404 }); },
    getCollaboratorPermissionLevel: async () => ({ data: { permission: 'admin' } }),
  };
  const summary = { addHeading() { return this; }, addRaw() { return this; }, async write() {} };
  await assert.rejects(runScript(args.github, args.context, { summary }, require), /explicit human maintainer review/);
  comments.push({ user: { type: 'User', login: 'owner' }, body: `/security-review bootstrap ${HEAD}\nI independently reviewed this exact commit and approve installing the security review gate.`, html_url: 'approval' });
  await runScript(args.github, args.context, { summary }, require);
  comments[0].body = comments[0].body.replace(HEAD, OLD);
  await assert.rejects(runScript(args.github, args.context, { summary }, require), /explicit human maintainer review/);
});

const NATIVE_NOW = Date.parse('2026-11-15T07:26:00Z');

// Snapshot reads the wall clock when it validates the fixed native-review receipts.
beforeEach(({ mock }) => {
  mock.timers.enable({ apis: ['Date'], now: NATIVE_NOW });
});
function nativeFixture() {
  const base = { user: { id: 199175422, type: 'Bot' }, performed_via_github_app: { id: 1144995 },
    created_at: '2026-11-15T07:25:17Z', updated_at: '2026-11-15T07:25:21Z' };
  const evidence = { repository: 'owner/repo', pullRequestNumber: 1, headSha: HEAD, status: 'completed' };
  const summary = { ...structuredClone(base), id: 1, node_id: 'summary', html_url: 'https://github.com/owner/repo/pull/1#issuecomment-1',
    body: `<!-- codex-security-review:v1 ${JSON.stringify(evidence)} -->\n<!-- codex-review-state:v1 ${JSON.stringify({ security_review: { commit_sha: HEAD, status: 'completed', has_any_findings: null, has_unresolved_findings: null } })} -->` };
  summary.created_at = '2026-11-15T07:25:01Z';
  summary.history = [{ diff: summary.body.replaceAll('completed', 'running') +
    `\n| 🔒 **Security Review** | 🔄 **Running** since <relative-time datetime="2026-11-15T07:25:00Z">2026-11-15T07:25:00Z</relative-time> | \`${HEAD.slice(0, 7)}\` | Manual request |`,
    editedAt: '2026-11-15T07:25:01Z', deletedAt: null, editor: { __typename: 'Bot', databaseId: 199175422 } }];
  const receipt = { ...structuredClone(base), id: 2, node_id: 'receipt', html_url: 'https://github.com/owner/repo/pull/1#issuecomment-2',
    body: `<!-- codex-review-receipt:v1 -->\n\n### 🛡️ Codex Security Review\n\nSecurity review completed. No security issues were found in this pull request.\n\n**Reviewed commit:** \`${HEAD.slice(0, 10)}\`\n\n[View security finding report](https://chatgpt.com/codex/cloud/tasks/task_review)` };
  const comments = [summary, receipt];
  const graphql = async query => query.includes('query NativeContext(')
    ? { repository: { pullRequest: { baseRefName: 'main', baseRefOid: OLD, headRefOid: HEAD, baseRef: { target: { oid: OLD } },
      timelineItems: { totalCount: 40, nodes: [], pageInfo: { hasNextPage: false } } } } }
    : { nodes: comments.map(comment => ({ id: comment.node_id,
      body: comment.body, updatedAt: comment.updated_at, lastEditedAt: null, editor: null,
      userContentEdits: { nodes: comment.history ?? [], pageInfo: { hasNextPage: false, endCursor: null } },
      author: { __typename: 'Bot', databaseId: 199175422 } })) };
  return { evidence, summary, receipt, comments, args: { head: HEAD, now: NATIVE_NOW, comments,
    context: { repo: { owner: 'owner', repo: 'repo' }, payload: { pull_request: { number: 1 } } },
    github: { graphql, rest: { git: { getRef: async () => { throw Object.assign(new Error('Not found'), { status: 404 }); } }, repos: { getCommit: async ({ ref }) => {
      if (![HEAD, HEAD.slice(0, 10)].includes(ref)) throw new Error('Unknown commit');
      return { data: { sha: HEAD } };
    } } } } } };
}

test('genuine current-head native clean completion needs no human comment or signing key', async () => {
  const f = nativeFixture();
  const result = await verifiedNativeCodexReview(f.args);
  assert.equal(result.state, 'codex_native_completed');
  assert.equal(result.allowed, true);
  assert.equal(result.evidence, f.receipt.html_url);
});

test('ordinary code review, human copies, and lookalike bot names are not native evidence', async () => {
  for (const mutate of [
    f => { f.summary.body = 'Code review completed. No issues.'; },
    f => { f.summary.user = { id: 199175422, type: 'User' }; },
    f => { f.summary.user.id = 123; },
    f => { f.summary.performed_via_github_app.id = 123; },
    f => { delete f.summary.performed_via_github_app; },
    f => { f.summary.body = f.summary.body.replace(HEAD, 'b'.repeat(40)); },
  ]) {
    const f = nativeFixture(); mutate(f);
    assert.equal(await verifiedNativeCodexReview(f.args), null);
  }
});

test('wrong PR, malformed summary, and nonterminal outcomes remain blocked', async () => {
  for (const changes of [{ repository: 'other/repo' }, { pullRequestNumber: 2 },
    { status: 'running' }, { status: 'failed' }, { status: 'cancelled' }]) {
    const f = nativeFixture();
    f.summary.body = `<!-- codex-security-review:v1 ${JSON.stringify({ ...f.evidence, ...changes })} -->`;
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  }
  const f = nativeFixture(); f.summary.body = '<!-- codex-security-review:v1 {invalid} -->';
  assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
});

test('missing, nonclean, stale, mismatched or forged receipts never complete review', async () => {
  for (const mutate of [
    f => { f.comments.pop(); },
    f => { f.receipt.body = f.receipt.body.replace('No security issues were found in this pull request.', 'Found a security issue.'); },
    f => { f.receipt.body = f.receipt.body.replace(HEAD.slice(0, 10), 'bbbbbbbbbb'); },
    f => { f.receipt.body = f.receipt.body.replace(HEAD.slice(0, 10), 'aaaa'); },
    f => { f.receipt.body = f.receipt.body.replace('chatgpt.com', 'evil.test'); },
    f => { f.receipt.html_url = 'https://github.com/owner/repo/pull/2#issuecomment-2'; },
    f => { f.receipt.created_at = '2026-11-14T07:25:17Z'; },
    f => { f.summary.updated_at = '2026-11-01T07:25:21Z'; },
    f => { f.summary.updated_at = '2026-11-16T07:25:21Z'; },
    f => { f.receipt.user.id = 123; },
    f => { delete f.receipt.node_id; },
  ]) {
    const f = nativeFixture(); mutate(f);
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  }
});

test('a human edit or incomplete/changing GraphQL snapshot cannot preserve app provenance', async () => {
  for (const mutate of [
    nodes => { nodes[0].editor = { __typename: 'User', databaseId: 1 }; nodes[0].lastEditedAt = 'now'; },
    nodes => { nodes[1].author = { __typename: 'User', databaseId: 199175422 }; },
    nodes => { nodes[1].body += 'changed'; },
    nodes => { nodes[1].updatedAt = 'changed'; },
    nodes => { delete nodes[1].editor; },
    nodes => { delete nodes[0].lastEditedAt; },
    nodes => { nodes.pop(); },
  ]) {
    const f = nativeFixture(); const read = f.args.github.graphql;
    f.args.github.graphql = async () => { const data = await read(); mutate(data.nodes); return data; };
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  }
});

test('newer running review or findings supersede an earlier clean result for the same head', async () => {
  const f = nativeFixture();
  f.comments.push({ ...f.summary, id: 3, updated_at: '2026-11-15T07:26:01Z',
    body: f.summary.body.replace('completed', 'running') });
  assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  f.comments.pop();
  f.comments.push({ ...f.receipt, id: 4, created_at: '2026-11-15T07:25:20Z',
    body: f.receipt.body.replace('No security issues were found in this pull request.', 'Security findings remain.') });
  assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
});

function nativeSnapshotFixture() {
  const f = nativeFixture();
  const listFiles = () => {}, listComments = () => {}, listArtifacts = 'GET /repos/{owner}/{repo}/actions/artifacts';
  f.contextRecord = { schema: 1, run_id: 12, run_attempt: 1, pull_request: 1,
    head_sha: HEAD, base_sha: OLD, base_ref: 'main', scope: SCOPE, workflow_sha: OLD };
  f.contextRun = { id: 12, run_attempt: 1, path: '.github/workflows/native-security-context.yml',
    event: 'workflow_dispatch', head_sha: OLD, head_branch: 'main', head_repository: { full_name: 'owner/repo' },
    created_at: '2026-11-15T07:24:00Z' };
  f.contextArtifacts = [{ id: 15, name: `native-review-context-1-${HEAD}`,
    created_at: '2026-11-15T07:24:30Z', workflow_run: { id: 12 } }];
  f.args.artifactReader = async () => f.contextRecord;
  f.args.github.rest = {
    git: f.args.github.rest.git,
    pulls: { get: async () => ({ data: { state: 'open', base: { sha: OLD }, labels: [], user: { login: 'owner' },
      head: { sha: HEAD, repo: { full_name: 'owner/repo' } } } }), listFiles },
    issues: { listComments },
    // No Gemini workflow runs: the native route decides without them.
    actions: { listArtifacts, getWorkflowRun: async () => ({ data: f.contextRun }),
      listWorkflowRuns: async () => ({ data: { workflow_runs: [] } }) },
    repos: { ...f.args.github.rest.repos,
      getCollaboratorPermissionLevel: async () => ({ data: { permission: 'maintain' } }) },
  };
  f.args.github.paginate = async method => method === listFiles ? SCOPE.map(filename => ({ filename }))
    : method === listArtifacts ? f.contextArtifacts : f.comments;
  return f;
}

test('snapshot uses native completion under the base policy without a Claude rerun or human attestation', async () => {
  const f = nativeSnapshotFixture();
  const result = await snapshot({ ...f.args, expectedHead: HEAD });
  assert.equal(result.allowed, true);
  assert.equal(result.state, 'codex_native_completed');
  const incomplete = { state: 'codex_local_incomplete', allowed: false, reason: 'signed finding' };
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => incomplete })).state, 'codex_local_incomplete');
  f.summary.body = f.summary.body.replace('completed', 'running');
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).allowed, false);
});


test('running native review is polled until completion without a CI rerun', async () => {
  let inspections = 0, time = 0;
  const result = await enforce({ github: {}, context: { repo: { owner: 'owner', repo: 'repo' } },
    expectedHead: HEAD, now: () => time, wait: async ms => { time += ms; }, intervalMs: 10,
    timeoutMs: 100, core: { info() {}, setOutput() {}, setFailed() { assert.fail('must wait for completion'); },
      summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } },
    inspect: async () => {
      const f = nativeFixture(); inspections++;
      if (inspections === 1) f.summary.body = f.summary.body.replace('completed', 'running');
      return verifiedNativeCodexReview(f.args);
    } });
  assert.equal(inspections, 2);
  assert.equal(time, 10);
  assert.equal(result.state, 'codex_native_completed');
});

test('a completed summary waits for its publishing receipt while stale evidence remains invalid', async () => {
  const f = nativeFixture(); f.comments.pop();
  assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_pending');
  const updated = f.summary.updated_at;
  f.summary.updated_at = '2026-11-14T07:25:21Z';
  assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_invalid');
  f.summary.updated_at = updated;
  let inspections = 0, time = 0;
  const result = await enforce({ github: {}, context: { repo: { owner: 'owner', repo: 'repo' } },
    expectedHead: HEAD, now: () => time, wait: async ms => { time += ms; }, intervalMs: 10,
    timeoutMs: 100, core: { info() {}, setOutput() {}, setFailed() { assert.fail('must wait for publication'); },
      summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } },
    inspect: async () => { if (++inspections === 2) f.comments.push(f.receipt);
      return verifiedNativeCodexReview(f.args); } });
  assert.equal(inspections, 2);
  assert.equal(time, 10);
  assert.equal(result.state, 'codex_native_completed');
});

test('receipt publication cannot be bypassed with an earlier contingency or signed result', async () => {
  const f = nativeSnapshotFixture(); f.comments.pop();
  f.summary.updated_at = new Date().toISOString();
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending');
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_native_pending');
});


test('unverifiable provider evidence preserves the explicit independent human contingency', async () => {
  for (const mutate of [
    f => { f.receipt.body = f.receipt.body.replace('chatgpt.com', 'unsupported.example'); },
    f => { f.args.github.graphql = async () => { throw new Error('GitHub unavailable'); }; },
  ]) {
    const f = nativeSnapshotFixture(); mutate(f);
    f.comments.push(reportComment, approvalComment());
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'manual_review_approved');
  }
  const f = fixture(); f.comments.push(reportComment, approvalComment());
  f.args.github.rest.repos = { getCollaboratorPermissionLevel: async () => ({ data: { permission: 'maintain' } }) };
  assert.equal((await snapshot({ ...f.args, codexVerifier: async () => ({ allowed: false,
    state: 'codex_evidence_invalid', reason: 'expired signed receipt' }) })).state, 'manual_review_approved');
  assert.equal((await snapshot({ ...f.args, codexVerifier: async () => {
    throw new Error('Provider evidence API unavailable');
  } })).state, 'manual_review_approved');
});

test('a contingency cannot hide a supported completed nonclean native result', async () => {
  const f = nativeSnapshotFixture();
  f.receipt.body = f.receipt.body.replace('No security issues were found in this pull request.', 'Found security issues.');
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_incomplete');
});

test('invalid sibling summaries cannot hide authenticated pending reviews or findings', async () => {
  for (const reverse of [false, true]) {
    for (const kind of ['pending', 'summary-finding', 'receipt-finding', 'malformed-sibling']) {
      const f = nativeSnapshotFixture();
      const sibling = { ...f.summary, id: 9, node_id: 'edited-summary',
        html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9' };
      f.comments.push(sibling, reportComment, approvalComment());
      const read = f.args.github.graphql;
      f.args.github.graphql = async query => { const data = await read(query);
        const edited = data.nodes?.find(node => node.id === sibling.node_id);
        if (edited) { edited.editor = { __typename: 'User', databaseId: 1 }; edited.lastEditedAt = 'now'; }
        return data; };
      if (kind === 'summary-finding') {
        f.summary.body = f.summary.body.replace('"has_any_findings":null', '"has_any_findings":true');
      } else if (kind === 'receipt-finding') {
        f.receipt.body = f.receipt.body.replace('No security issues were found in this pull request.', 'Security findings remain.');
      } else {
        f.summary.body = f.summary.body.replaceAll('completed', 'running');
        if (kind === 'malformed-sibling') sibling.body = '<!-- codex-security-review:v1 {broken} -->';
      }
      if (reverse) f.comments.reverse();
      const result = await snapshot({ ...f.args, expectedHead: HEAD });
      assert.equal(result.state, ['pending', 'malformed-sibling'].includes(kind)
        ? 'codex_native_pending' : 'codex_native_incomplete', kind);
    }
  }
});

test('authenticated nonclean receipts block even when their summary is unavailable', async () => {
  const f = nativeSnapshotFixture();
  f.comments.splice(f.comments.indexOf(f.summary), 1);
  f.receipt.body = f.receipt.body.replace('No security issues were found in this pull request.', 'Security findings remain.');
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_incomplete');
});


test('native commit abbreviations must resolve unambiguously to the entire current SHA', async () => {
  for (const getCommit of [
    async () => ({ data: { sha: HEAD.slice(0, 10) + 'b'.repeat(30) } }),
    async () => { throw Object.assign(new Error('Ambiguous abbreviated commit'), { status: 422 }); },
    async () => { throw Object.assign(new Error('Commit missing'), { status: 404 }); },
  ]) {
    const f = nativeFixture(); f.args.github.rest.repos.getCommit = getCommit;
    const result = await verifiedNativeCodexReview(f.args);
    assert.equal(result.allowed, false);
    assert.equal(result.state, 'codex_native_invalid');
  }
});


test('hex-named Git references cannot shadow a reviewed commit abbreviation', async () => {
  const f = nativeFixture();
  f.args.github.rest.git.getRef = async ({ ref }) => {
    if (ref.startsWith('heads/')) return { data: { object: { sha: HEAD } } };
    throw Object.assign(new Error('Not found'), { status: 404 });
  };
  assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  f.args.github.rest.git.getRef = async () => { throw new Error('API unavailable'); };
  assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
});


test('overlapping same-head native reviews cannot hide a findings receipt with a later clean one', async () => {
  for (const findingsFirst of [true, false]) {
    const f = nativeSnapshotFixture();
    const other = { ...structuredClone(f.receipt), id: 5, node_id: 'findings',
      html_url: 'https://github.com/owner/repo/pull/1#issuecomment-5',
      created_at: findingsFirst ? '2026-11-15T07:25:16Z' : '2026-11-15T07:25:18Z',
      body: f.receipt.body.replace('No security issues were found in this pull request.', 'Found security issues.')
        .replace('task_review', 'task_other') };
    f.comments.push(other, reportComment, approvalComment());
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_incomplete');
  }
});

test('a newer running native review takes precedence over an older human contingency', async () => {
  const f = nativeSnapshotFixture();
  f.summary.body = f.summary.body.replace('completed', 'running');
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending');
});


test('an older-head summary updated later cannot hide a pending current-head review', async () => {
  const f = nativeSnapshotFixture();
  f.summary.body = f.summary.body.replace('completed', 'running');
  f.comments.push({ ...structuredClone(f.summary), id: 9, node_id: 'other-summary',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9', updated_at: '2026-11-15T07:26:01Z',
    body: `<!-- codex-security-review:v1 ${JSON.stringify({ ...f.evidence, headSha: OLD })} -->` },
    reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending');
});


test('an older-head receipt published later does not reject clean current-head completion', async () => {
  const f = nativeFixture();
  f.comments.push({ ...structuredClone(f.receipt), id: 9, node_id: 'other-receipt',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9', created_at: '2026-11-15T07:26:01Z',
    body: f.receipt.body.replace(HEAD.slice(0, 10), OLD.slice(0, 10)) });
  assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_completed');
});


test('second-granularity timestamp ties keep a pending review ahead of completed evidence', async () => {
  for (const reverse of [false, true]) {
    const f = nativeSnapshotFixture();
    const running = { ...structuredClone(f.summary), id: 9, node_id: 'tied-summary',
      html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9',
      body: f.summary.body.replace('completed', 'running') };
    f.comments.push(running, reportComment, approvalComment());
    if (reverse) f.comments.reverse();
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending');
  }
});


test('any authenticated same-head running task blocks a later completed task', async () => {
  const f = nativeSnapshotFixture();
  f.comments.push({ ...structuredClone(f.summary), id: 9, node_id: 'older-running',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-9',
    updated_at: '2026-11-15T07:25:00Z', body: f.summary.body.replace('completed', 'running') },
    reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending');
});

test('a human-edited pending marker is unverifiable evidence rather than an authenticated running task', async () => {
  const f = nativeSnapshotFixture();
  f.summary.body = f.summary.body.replace('completed', 'running');
  const read = f.args.github.graphql;
  f.args.github.graphql = async () => { const data = await read();
    data.nodes[0].editor = { __typename: 'User', databaseId: 1 }; data.nodes[0].lastEditedAt = 'now'; return data; };
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'manual_review_approved');
});


test('native review context binds the exact main base and changed-file scope', async () => {
  for (const mutate of [
    f => { f.contextRecord.base_sha = 'c'.repeat(40); },
    f => { f.contextRecord.scope = ['hidden-code.py']; },
    f => { f.contextRecord.workflow_sha = HEAD; },
    f => { f.contextArtifacts[0].created_at = '2026-11-15T07:26:00Z'; },
  ]) {
    const f = nativeSnapshotFixture(); mutate(f);
    f.comments.push(reportComment, approvalComment());
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
  }
});

test('a queued context run cannot certify a receipt published before its artifact', async () => {
  const f = nativeSnapshotFixture();
  f.contextRun.created_at = '2026-11-15T07:20:00Z';
  f.contextArtifacts[0].created_at = '2026-11-15T07:26:00Z';
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
  delete f.contextArtifacts[0].created_at;
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
});

test('a task started before a base refresh cannot use context published before its completion', async () => {
  const f = nativeSnapshotFixture();
  f.contextArtifacts[0].created_at = '2026-11-15T07:25:10Z';
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
  f.contextArtifacts[0].created_at = '2026-11-15T07:24:30Z';
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_completed');
});

test('native task start requires an authentic running revision for this full head', async () => {
  const clean = nativeFixture();
  assert.equal((await verifiedNativeCodexReview(clean.args)).review_started_at, '2026-11-15T07:25:00.000Z');
  for (const mutate of [
    f => { f.summary.history = []; },
    f => { f.summary.history[0].editor = { __typename: 'User', databaseId: 1 }; },
    f => { f.summary.history[0].deletedAt = '2026-11-15T07:25:02Z'; },
    f => { f.summary.history[0].diff = f.summary.history[0].diff.replaceAll(HEAD, OLD); },
    f => { f.summary.history[0].diff = f.summary.history[0].diff.replaceAll('07:25:00Z', '07:26:00Z'); },
    f => { f.summary.history[0].editedAt = '2026-11-15T07:26:00Z'; },
    f => { f.summary.history[0].diff = f.summary.history[0].diff.replace('**Security Review**', '**Code Review**'); },
  ]) {
    const f = nativeFixture(); mutate(f);
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false);
  }
});

test('a retargeted PR cannot reuse a clean native review while retaining its head', async () => {
  const f = nativeSnapshotFixture(); const read = f.args.github.graphql;
  f.args.github.graphql = async query => { const data = await read(query);
    if (data.repository) data.repository.pullRequest.timelineItems.nodes.push({ __typename: 'BaseRefChangedEvent' });
    return data; };
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
});

test('unfiltered timeline totals do not count as base-change history', async () => {
  const f = nativeSnapshotFixture();
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_completed');
  const read = f.args.github.graphql;
  f.args.github.graphql = async query => { const data = await read(query);
    if (data.repository) delete data.repository.pullRequest.timelineItems.nodes;
    return data; };
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
});

test('native completion waits for trusted context and rejects another workflow as its producer', async () => {
  const f = nativeSnapshotFixture(); f.contextRun.path = '.github/workflows/untrusted.yml';
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
  f.contextRun.path = '.github/workflows/native-security-context.yml';
  f.contextArtifacts = [];
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
});

test('old-base CI snapshots fail after a base update without a head update', async () => {
  const f = fixture(); f.args.context.payload.pull_request.base = { sha: 'c'.repeat(40) };
  assert.equal((await snapshot(f.args)).state, 'stale_base');
});

test('trusted context producer captures API file scope without executing PR code', async () => {
  const source = fs.readFileSync('.github/workflows/native-security-context.yml', 'utf8');
  assert.doesNotMatch(source, /actions\/checkout|git checkout|git clone/);
  const script = source.split('          script: |\n')[1].split('\n      - name:')[0]
    .split('\n').map(line => line.startsWith('            ') ? line.slice(12) : line).join('\n');
  const run = new (Object.getPrototypeOf(async function () {}).constructor)('github', 'context', 'require', 'process', script);
  const expected = { number: 1, state: 'open', head: { sha: HEAD }, base: { sha: OLD, ref: 'main' } };
  let captures = [], reads = 0, changeAt = 0;
  const github = { rest: { pulls: { get: async () => ({ data: changeAt && ++reads === changeAt
    ? { ...expected, base: { sha: HEAD, ref: 'main' } } : expected }), listFiles() {} } },
    paginate: async () => [{ filename: 'new.py', previous_filename: 'old.py', status: 'renamed' }] };
  const args = [github, { repo: { owner: 'owner', repo: 'repo' },
    payload: { inputs: { pull_request: '1', head_sha: HEAD, base_sha: OLD } },
    ref: 'refs/heads/main', sha: OLD, runId: 12 }, () => ({ writeFileSync: (path, data) => captures.push(JSON.parse(data)) }),
  { env: { GITHUB_RUN_ATTEMPT: '1', GITHUB_WORKFLOW_SHA: OLD } }];
  await run(...args);
  assert.deepEqual(captures[0].scope, ['new.py', 'old.py']);
  assert.equal(captures[0].base_sha, OLD);
  assert.equal(captures[0].workflow_sha, OLD);
  for (changeAt of [1, 2]) { reads = 0; captures = [];
    await assert.rejects(run(...args), /PR changed/); assert.equal(captures.length, 0); }
  changeAt = 0; captures = [];
  args[3].env.GITHUB_WORKFLOW_SHA = HEAD;
  await assert.rejects(run(...args), /workflow source/); assert.equal(captures.length, 0);
});


test('context transport failure does not hide a separately valid base-bound signed review', async () => {
  const f = nativeSnapshotFixture(); f.args.artifactReader = async () => { throw new Error('Artifact unavailable'); };
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_local_completed');
});

test('base and metadata edits both run the normal required CI jobs', () => {
  const workflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(workflow, /types: \[opened, synchronize, reopened, ready_for_review, edited\]/);
  for (const id of ['frontend-tests', 'backend-tests', 'backend-postgres-tests', 'security-review-completion', 'quality']) {
    const block = workflow.slice(workflow.indexOf(`  ${id}:\n`)).split(/\n  [a-z][a-z-]+:\n/)[0];
    assert.doesNotMatch(block, /Ignored metadata edit|github\.event\.action|github\.event\.changes\.base/);
    const condition = block.match(/^    if: (.+)$/m)?.[1];
    // Only the file-based metadata-only classification (#1206) may skip work; it
    // never depends on the event action, so edits run exactly what a push runs.
    const gated = "${{ !cancelled() && needs.changes.outputs.metadata_only != 'true' }}";
    assert.equal(condition, {
      quality: 'always()',
      'security-review-completion': "github.event_name == 'pull_request'",
      'frontend-tests': '${{ !cancelled() }}',
      'backend-tests': gated,
      'backend-postgres-tests': gated,
    }[id]);
  }
  const classifier = fs.readFileSync('.github/workflows/classify-changes.yml', 'utf8');
  assert.doesNotMatch(classifier, /github\.event\.action|github\.event\.changes|pull_request\.title|pull_request\.body/);
  assert.match(workflow, /current\.base\.sha !== pr\.base\.sha/);
});


test('a valid base-bound signed review does not need a missing native context artifact', async () => {
  const f = nativeSnapshotFixture(); f.contextArtifacts = [];
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_local_completed');
});

test('a context producer rerun remains pending until its current-attempt artifact arrives', async () => {
  const f = nativeSnapshotFixture(); f.contextRun.status = 'in_progress'; f.args.artifactReader = async () => null;
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
});


test('native inline findings reported in the authenticated summary block an older clean receipt', async () => {
  const f = nativeSnapshotFixture();
  f.summary.body = f.summary.body.replace('"has_any_findings":null', '"has_any_findings":true');
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_incomplete');
});


function addBaseBoundContingency(f, base = OLD, reportBase = OLD) {
  f.comments.push({ ...reportComment, body: reportComment.body.replace(`Reviewed base: ${OLD}`, `Reviewed base: ${reportBase}`) },
    { ...approvalComment(), body: approvalComment().body.replace(`Reviewed base: ${OLD}`, `Reviewed base: ${base}`) });
}

test('missing or unavailable context supports an optional independently reviewed base-bound contingency', async () => {
  for (const transport of [false, true]) {
    const f = nativeSnapshotFixture(); addBaseBoundContingency(f);
    if (transport) f.args.artifactReader = async () => { throw new Error('Context transport unavailable'); };
    else f.contextArtifacts = [];
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'manual_review_approved');
  }
});

test('context contingency rejects head-only, wrong-base or unbound reports and cannot override a real mismatch', async () => {
  for (const kind of ['head-only', 'wrong-base', 'report-base', 'mismatch']) {
    const f = nativeSnapshotFixture();
    if (kind === 'head-only') f.comments.push(
      { ...reportComment, body: reportComment.body.replace(`Reviewed base: ${OLD}\n`, '') },
      { ...approvalComment(), body: approvalComment().body.replace(`Reviewed base: ${OLD}\n`, '') });
    else addBaseBoundContingency(f, kind === 'wrong-base' ? HEAD : OLD, kind === 'report-base' ? HEAD : OLD);
    if (kind === 'mismatch') f.contextRecord.scope = ['another-file'];
    else f.contextArtifacts = [];
    const result = await snapshot({ ...f.args, expectedHead: HEAD });
    assert.equal(result.allowed, false, kind);
  }
});


test('superseded main-base context artifacts do not block a fresh current-base capture', async () => {
  for (const reverse of [false, true]) {
    const f = nativeSnapshotFixture();
    const read = f.args.github.rest.actions.getWorkflowRun;
    f.args.github.rest.actions.getWorkflowRun = async args => args.run_id === 13
      ? { data: { ...f.contextRun, id: 13, head_sha: 'c'.repeat(40) } } : read(args);
    f.args.artifactReader = async ({ run }) => run.id === 13
      ? { ...f.contextRecord, run_id: 13, base_sha: 'c'.repeat(40), workflow_sha: 'c'.repeat(40) }
      : f.contextRecord;
    f.contextArtifacts.push({ ...f.contextArtifacts[0], id: 16, workflow_run: { id: 13 } });
    if (reverse) f.contextArtifacts.reverse();
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_completed');
  }
  const f = nativeSnapshotFixture();
  f.contextRecord.base_sha = f.contextRecord.workflow_sha = 'c'.repeat(40);
  f.contextRun.head_sha = 'c'.repeat(40);
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
});

test('a changed actual main ref cannot be waived with old-base human or signed evidence', async () => {
  const f = nativeSnapshotFixture(); const read = f.args.github.graphql;
  f.args.github.graphql = async query => { const data = await read(query);
    if (data.repository) data.repository.pullRequest.baseRef.target.oid = HEAD;
    return data; };
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'stale_base');
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'stale_base');
});

test('the context requester dispatches only the fixed read-only recorder on main', async () => {
  const source = fs.readFileSync('.github/workflows/native-security-context-request.yml', 'utf8');
  assert.doesNotMatch(source, /actions\/checkout|git checkout|git clone/);
  assert.match(source, /actions: write/);
  const script = source.split('          script: |\n')[1]
    .split('\n').map(line => line.startsWith('            ') ? line.slice(12) : line).join('\n');
  const run = new (Object.getPrototypeOf(async function () {}).constructor)('github', 'context', script);
  let calls = [];
  const github = { rest: { actions: { createWorkflowDispatch: async args => calls.push(args) } } };
  const pr = { number: 1, head: { sha: HEAD, repo: { full_name: 'owner/repo' } }, base: { sha: OLD, ref: 'main' } };
  const context = { repo: { owner: 'owner', repo: 'repo' }, payload: { pull_request: pr } };
  await run(github, context);
  assert.deepEqual(calls, [{ owner: 'owner', repo: 'repo', workflow_id: 'native-security-context.yml', ref: 'main',
    inputs: { pull_request: '1', head_sha: HEAD, base_sha: OLD } }]);
  for (const change of [() => { pr.base.ref = 'untrusted'; },
    () => { pr.base.ref = 'main'; pr.head.repo.full_name = 'fork/repo'; }]) {
    calls = []; change(); await run(github, context); assert.deepEqual(calls, []);
  }
});

test('only a dispatch on main can authenticate the recorder workflow source', async () => {
  const f = nativeSnapshotFixture();
  assert.equal(f.contextRun.head_sha, f.contextRecord.workflow_sha);
  assert.notEqual(f.contextRun.head_sha, HEAD);
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_completed');
  f.contextRun.event = 'pull_request_target'; f.contextRun.head_sha = HEAD;
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
  f.contextRun.event = 'workflow_dispatch'; f.contextRun.head_sha = OLD; f.contextRun.head_branch = 'untrusted';
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_pending');
});


test('an older completion cannot be rebound to a later same-head task start', async () => {
  const f = nativeSnapshotFixture();
  f.comments.push({ ...structuredClone(f.receipt), id: 19, node_id: 'pre-context-receipt',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-19',
    created_at: '2026-11-15T07:23:00Z', updated_at: '2026-11-15T07:23:00Z' });
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_ambiguous');
});

test('every native receipt must follow the running revision beyond timestamp precision', async () => {
  for (const offset of [0, 999, 1000]) {
    const f = nativeFixture();
    f.receipt.created_at = new Date(Date.parse(f.summary.history[0].editedAt) + offset).toISOString();
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, offset === 1000, String(offset));
    if (!offset) {
      const newer = { ...f.receipt, id: 19, node_id: 'newer-duplicate',
        html_url: 'https://github.com/owner/repo/pull/1#issuecomment-19', created_at: '2026-11-15T07:25:17Z' };
      f.comments.push(newer);
      assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_ambiguous');
    }
  }
});

test('overlapping same-head tasks cannot assign a later start to an earlier receipt', async () => {
  const f = nativeSnapshotFixture();
  const earlier = structuredClone(f.summary.history[0]);
  earlier.diff = earlier.diff.replaceAll('07:25:00Z', '07:23:00Z');
  earlier.editedAt = '2026-11-15T07:23:01Z';
  f.summary.created_at = earlier.editedAt;
  f.summary.history.push(earlier);
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_ambiguous');
});

test('duplicate running revisions remain ambiguous even with identical start and edit timestamps', async () => {
  for (const tiedEdit of [false, true]) {
    const f = nativeFixture(); const second = structuredClone(f.summary.history[0]);
    if (!tiedEdit) second.editedAt = '2026-11-15T07:25:02Z';
    f.summary.history.push(second);
    assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_ambiguous');
  }
});

test('an existing human contingency cannot override an ambiguous potentially pending native task', async () => {
  const f = nativeSnapshotFixture();
  f.summary.history.push(structuredClone(f.summary.history[0]));
  f.comments.push(reportComment, approvalComment());
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_ambiguous');
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
    codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_native_ambiguous');
});

test('unsupported earlier running revisions cannot disappear from task correlation', async () => {
  for (const kind of ['row', 'delay', 'metadata', 'malformed', 'submillisecond']) {
    const f = nativeFixture(); const earlier = structuredClone(f.summary.history[0]);
    earlier.diff = earlier.diff.replaceAll('07:25:00Z', '07:23:00Z');
    earlier.editedAt = '2026-11-15T07:23:01Z';
    f.summary.created_at = earlier.editedAt;
    if (kind === 'row') earlier.diff = earlier.diff.replace('**Security Review**', '**Unknown**');
    if (kind === 'delay') earlier.diff = earlier.diff.replaceAll('07:23:00Z', '07:15:00Z');
    if (kind === 'metadata') earlier.diff = earlier.diff.replace('"status":"running"', '"status":"completed"');
    if (kind === 'malformed') earlier.diff = earlier.diff.split('\n').map(line => line.startsWith('<!-- codex-security-review:v1 ')
      ? '<!-- codex-security-review:v1 {broken} -->' : line).join('\n');
    if (kind === 'submillisecond') {
      f.summary.created_at = earlier.editedAt = '2026-11-15T07:25:01Z';
      earlier.diff = earlier.diff.replaceAll('07:23:00Z', '07:25:00.0001Z');
    }
    f.summary.history.push(earlier);
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, false, kind);
  }
});

test('visible same-head running rows remain evidence when both hidden markers are unusable', async () => {
  for (const kind of ['malformed', 'unsupported', 'row-format', 'other-head']) {
    const f = nativeSnapshotFixture(); const earlier = structuredClone(f.summary.history[0]);
    earlier.diff = earlier.diff.replaceAll('07:25:00Z', '07:23:00Z');
    earlier.editedAt = '2026-11-15T07:23:01Z'; f.summary.created_at = earlier.editedAt;
    if (kind === 'unsupported') earlier.diff = earlier.diff.replaceAll(':v1 ', ':v2 ');
    else earlier.diff = earlier.diff.split('\n').map(line =>
      ['<!-- codex-security-review:v1 ', '<!-- codex-review-state:v1 '].some(prefix => line.startsWith(prefix))
        ? '<!-- unusable provider metadata -->' : line).join('\n');
    if (kind === 'row-format') earlier.diff = earlier.diff.replace('🔒', '🔐');
    if (kind === 'other-head') earlier.diff = earlier.diff.replaceAll(HEAD.slice(0, 7), OLD.slice(0, 7));
    f.summary.history.push(earlier); f.comments.push(reportComment, approvalComment());
    const result = await snapshot({ ...f.args, expectedHead: HEAD });
    assert.equal(result.state, kind === 'other-head' ? 'codex_native_completed' : 'codex_native_ambiguous', kind);
  }
});

test('authenticated visible running summaries block even when current hidden markers are unusable', async () => {
  for (const kind of ['missing', 'malformed', 'unsupported']) {
    const f = nativeSnapshotFixture(); f.summary.body = f.summary.history[0].diff;
    if (kind === 'missing') f.summary.body = f.summary.body.split('\n').filter(line => !line.startsWith('<!-- codex-')).join('\n');
    if (kind === 'malformed') f.summary.body = f.summary.body.split('\n').map(line => line.startsWith('<!-- codex-')
      ? '<!-- codex-security-review:v1 {broken} -->' : line).join('\n');
    if (kind === 'unsupported') f.summary.body = f.summary.body.replaceAll(':v1 ', ':v2 ');
    f.comments.push(reportComment, approvalComment());
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending', kind);
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
      codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_native_pending', kind);
  }
});

test('authenticated cross-read mutations cannot fall through to older approval or signed evidence', async () => {
  for (const stage of ['summary-body', 'summary-version', 'receipt', 'history']) {
    const f = nativeSnapshotFixture(); const read = f.args.github.graphql;
    f.args.github.graphql = async (query, vars) => {
      const data = await read(query); if (!data.nodes) return data;
      const node = data.nodes.find(item => item.id === (stage === 'receipt' ? f.receipt.node_id : f.summary.node_id));
      if (stage === 'history' && !query.includes('userContentEdits')) return data;
      if (node) {
        if (stage !== 'summary-version') node.body = node.body.replaceAll('completed', 'running');
        node.updatedAt = '2026-11-15T07:25:22Z';
        node.lastEditedAt = node.updatedAt; node.editor = { __typename: 'Bot', databaseId: 199175422 };
      }
      return data;
    };
    f.comments.push(reportComment, approvalComment());
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_pending', stage);
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD,
      codexVerifier: async () => ({ allowed: true, state: 'codex_local_completed' }) })).state, 'codex_native_pending', stage);
  }
});

test('a changing native snapshot automatically refetches and completes once consistent', async () => {
  const f = nativeFixture(); const read = f.args.github.graphql;
  f.args.github.graphql = async query => { const data = await read(query);
    const node = data.nodes.find(item => item.id === f.summary.node_id);
    node.updatedAt = '2026-11-15T07:25:22Z';
    node.lastEditedAt = node.updatedAt; node.editor = { __typename: 'Bot', databaseId: 199175422 };
    return data; };
  let inspections = 0, time = 0;
  const result = await enforce({ github: {}, context: { repo: { owner: 'owner', repo: 'repo' } },
    expectedHead: HEAD, now: () => time, intervalMs: 10, timeoutMs: 100,
    wait: async ms => { time += ms; f.summary.updated_at = '2026-11-15T07:25:22Z'; },
    core: { info() {}, setOutput() {}, setFailed() { assert.fail('must refetch changing evidence'); },
      summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } },
    inspect: async () => { inspections++; return verifiedNativeCodexReview(f.args); } });
  assert.equal(inspections, 2); assert.equal(time, 10); assert.equal(result.state, 'codex_native_completed');
});

test('second-precision artifact timestamps cannot certify a task in the same timestamp second', async () => {
  const f = nativeSnapshotFixture();
  f.contextArtifacts[0].created_at = '2026-11-15T07:25:00Z';
  f.summary.history[0].diff = f.summary.history[0].diff.replaceAll('07:25:00Z', '07:25:00.500Z');
  assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, 'codex_native_context_invalid');
});

test('distinct receipt tasks are ambiguous even if only one start is visible', async () => {
  const f = nativeFixture();
  f.comments.push({ ...structuredClone(f.receipt), id: 19, node_id: 'second-task',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-19',
    body: f.receipt.body.replace('task_review', 'task_other') });
  assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_ambiguous');
});

test('task history must be complete across pages and retains snapshot provenance', async () => {
  for (const kind of ['valid', 'deleted', 'changed', 'truncated']) {
    const f = nativeFixture(); const read = f.args.github.graphql;
    f.args.github.graphql = async (query, vars) => {
      const data = await read(query);
      if (!query.includes('userContentEdits')) return data;
      const node = data.nodes.find(node => node.id === f.summary.node_id);
      if (vars.cursor) {
        if (kind === 'deleted') node.userContentEdits.nodes[0].deletedAt = '2026-11-15T07:25:10Z';
        if (kind === 'changed') node.body += 'changed';
        if (kind === 'truncated') node.userContentEdits.pageInfo = { hasNextPage: true, endCursor: vars.cursor };
      } else {
        node.userContentEdits = { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'older-page' } };
      }
      return data;
    };
    assert.equal((await verifiedNativeCodexReview(f.args)).allowed, kind === 'valid', kind);
  }
});

test('native completion is revalidated after context and signed-provider reads', async () => {
  for (const stage of ['context', 'signed']) {
    for (const mode of ['running', 'finding', 'new-task']) {
      const f = nativeSnapshotFixture();
      f.comments.push(reportComment, approvalComment());
      const read = f.args.github.paginate;
      f.args.github.paginate = async (method, args) => {
        const value = await read(method, args);
        return method === f.args.github.rest.issues.listComments ? structuredClone(value) : value;
      };
      const mutate = () => {
        if (mode === 'running') f.summary.body = f.summary.body.replaceAll('completed', 'running');
        else if (mode === 'finding') f.receipt.body = f.receipt.body.replace(
          'No security issues were found in this pull request.', 'Security findings remain.');
        else f.comments.push({ ...structuredClone(f.summary), id: 17, node_id: 'new-task',
          html_url: 'https://github.com/owner/repo/pull/1#issuecomment-17',
          body: f.summary.body.replaceAll('completed', 'running') });
      };
      if (stage === 'context') f.args.artifactReader = async () => { mutate(); return f.contextRecord; };
      const result = await snapshot({ ...f.args, expectedHead: HEAD, codexVerifier: async () => {
        if (stage === 'signed') mutate();
        return { allowed: true, state: 'codex_local_completed' };
      } });
      assert.equal(result.state, 'codex_native_pending', `${stage}/${mode}`);
    }
  }
});

test('native provenance and history are checked again after Git object resolution', async () => {
  for (const kind of ['body', 'history']) {
    const f = nativeFixture();
    f.args.comments = structuredClone(f.comments);
    f.args.github.rest.repos.getCommit = async () => {
      if (kind === 'body') f.summary.body = f.summary.body.replaceAll('completed', 'running');
      else f.summary.history.push(structuredClone(f.summary.history[0]));
      return { data: { sha: HEAD } };
    };
    assert.equal((await verifiedNativeCodexReview(f.args)).state, 'codex_native_pending', kind);
  }
});

test('all successful providers refetch comments after slow evidence reads', async () => {
  for (const provider of ['claude', 'signed', 'human']) {
    const f = fixture();
    f.args.github.rest.repos = { getCollaboratorPermissionLevel: async () => {
      f.comments.push({ id: 99, body: 'New review evidence' });
      return { data: { permission: 'maintain' } };
    } };
    if (provider === 'human') f.comments.push(reportComment, approvalComment());
    if (provider === 'signed') f.args.codexVerifier = async () => {
      f.comments.push({ id: 99, body: 'New review evidence' });
      return { allowed: true, state: 'codex_local_completed' };
    };
    if (provider === 'claude') {
      const read = f.args.artifactReader;
      f.args.artifactReader = async args => {
        if (args.name === 'security-review-completion') f.comments.push({ id: 99, body: 'New review evidence' });
        return read(args);
      };
    }
    assert.equal((await snapshot(f.args)).state, 'codex_native_pending', provider);
  }
});

test('a head or base changed during context reads invalidates completion', async () => {
  for (const field of ['head', 'base']) {
    const f = nativeSnapshotFixture();
    f.args.artifactReader = async () => {
      f.args.github.rest.pulls.get = async () => ({ data: {
        head: { sha: field === 'head' ? OLD : HEAD }, base: { sha: field === 'base' ? HEAD : OLD },
      } });
      return f.contextRecord;
    };
    assert.equal((await snapshot({ ...f.args, expectedHead: HEAD })).state, `stale_${field}`);
  }
});

const AG_NOW = Date.parse('2026-12-13T12:00:00Z');
function antigravityReport({ head = HEAD, base = OLD, paths = SCOPE, verdict = 'No issues', ...overrides } = {}) {
  const body = [`<!-- antigravity-security-review:${head} -->`, '### Antigravity security review',
    `Reviewed base: ${base}`, 'Model: Gemini 3 Pro', 'Changed files:', ...paths.map(file => `- \`${file}\``),
    '', 'Findings: none. Checked authorization and project scoping in `backend/farm/views/crops.py`.', '',
    `Antigravity security review of ${head}: ${verdict}`].join('\n');
  return { id: 21, node_id: 'IC_21', user: { id: ANTIGRAVITY_OWNER_ID, login: 'stipsitzm', type: 'User' },
    created_at: '2026-12-13T11:00:00Z', updated_at: '2026-12-13T11:00:00Z',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-21', body, ...overrides };
}
function antigravityArgs(comments, { permission = 'admin', node = {} } = {}) {
  const github = {
    graphql: async (query, { id }) => {
      const comment = comments.find(item => item.node_id === id);
      return { node: { body: comment.body, createdAt: comment.created_at, lastEditedAt: null,
        author: { __typename: 'User', databaseId: comment.user.id }, userContentEdits: { totalCount: 0 }, ...node } };
    },
    rest: { repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission } }) } },
  };
  return { github, comments, head: HEAD, base: OLD, scope: SCOPE, now: AG_NOW,
    context: { repo: { owner: 'owner', repo: 'repo' }, payload: { pull_request: { number: 1 } } } };
}
const agState = async (comments, options) => (await verifiedAntigravityReview(antigravityArgs(comments, options)))?.state ?? null;

test('an unedited owner-reported clean Antigravity review of the exact head, base and scope completes', async () => {
  const result = await verifiedAntigravityReview(antigravityArgs([antigravityReport()]));
  assert.equal(result.state, 'antigravity_owner_reported');
  assert.equal(result.allowed, true);
  assert.match(result.reason, /not automated provider verification/);
  assert.equal(await agState([antigravityReport({ body: antigravityReport().body.replaceAll('\n', '\r\n') })]),
    'antigravity_owner_reported');
});

test('Antigravity reports by anyone but the owner, or posted by an agent, are not evidence', async () => {
  for (const user of [{ id: 1, login: 'stipsitzm-lookalike', type: 'User' },
    { id: ANTIGRAVITY_OWNER_ID, login: 'stipsitzm', type: 'Bot' }]) {
    assert.equal(await agState([antigravityReport({ user })]), null);
  }
  assert.equal(await agState([antigravityReport()], { node: { author: { __typename: 'User', databaseId: 7 } } }),
    'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport()], { permission: 'write' }), 'antigravity_evidence_invalid');
  const agent = antigravityReport();
  agent.body = agent.body.replace('Findings:', '---\n_Generated by [Claude Code](https://claude.ai/code)_\nFindings:');
  assert.equal(await agState([agent]), 'antigravity_evidence_invalid');
  const request = antigravityReport();
  request.body = `### Antigravity review request\n${request.body}`;
  assert.equal(await agState([request]), null, 'the marker must open the comment');
});

test('an edited Antigravity report is rejected through REST and GraphQL edit history', async () => {
  assert.equal(await agState([antigravityReport({ updated_at: '2026-12-13T11:05:00Z' })]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport()], { node: { lastEditedAt: '2026-12-13T11:05:00Z' } }), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport()], { node: { userContentEdits: { totalCount: 1 } } }), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport()], { node: { body: 'changed' } }), 'antigravity_evidence_invalid');
});

test('a stale head, base or scope never transfers an Antigravity review', async () => {
  assert.equal(await agState([antigravityReport({ head: OLD })]), null, 'another head is not this head\'s evidence');
  const wrongVerdictHead = antigravityReport();
  wrongVerdictHead.body = wrongVerdictHead.body.replace(`review of ${HEAD}:`, `review of ${OLD}:`);
  assert.equal(await agState([wrongVerdictHead]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport({ base: HEAD })]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport({ paths: [...SCOPE, 'backend/extra.py'] })]), 'antigravity_evidence_invalid');
  const noModel = antigravityReport();
  noModel.body = noModel.body.replace('Model: Gemini 3 Pro\n', '');
  assert.equal(await agState([noModel]), 'antigravity_evidence_invalid');
});

test('missing or duplicate changed paths are rejected', async () => {
  assert.equal(await agState([antigravityReport({ paths: [] })]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport({ paths: [SCOPE[0], SCOPE[0]] })]), 'antigravity_evidence_invalid');
});

test('reported findings block, and a newer findings result beats an older clean one', async () => {
  assert.equal(await agState([antigravityReport({ verdict: '2 findings' })]), 'antigravity_incomplete');
  const clean = antigravityReport();
  const findings = antigravityReport({ id: 22, node_id: 'IC_22', verdict: '1 finding',
    created_at: '2026-12-13T11:30:00Z', updated_at: '2026-12-13T11:30:00Z',
    html_url: 'https://github.com/owner/repo/pull/1#issuecomment-22' });
  assert.equal(await agState([clean, findings]), 'antigravity_incomplete');
  assert.equal(await agState([findings, clean]), 'antigravity_incomplete', 'comment order does not matter');
  const laterClean = antigravityReport({ id: 23, node_id: 'IC_23', created_at: '2026-12-13T11:45:00Z',
    updated_at: '2026-12-13T11:45:00Z', html_url: 'https://github.com/owner/repo/pull/1#issuecomment-23' });
  assert.equal(await agState([findings, laterClean]), 'antigravity_incomplete',
    'a later clean report of the same unchanged head cannot hide reported findings');
  const unsupported = antigravityReport({ verdict: '0 findings' });
  assert.equal(await agState([unsupported]), 'antigravity_evidence_invalid');
});

test('an Antigravity report older than seven days or dated in the future is rejected', async () => {
  const at = iso => ({ created_at: iso, updated_at: iso });
  assert.equal(await agState([antigravityReport(at('2026-12-06T11:59:00Z'))]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport(at('2026-12-13T12:10:00Z'))]), 'antigravity_evidence_invalid');
  assert.equal(await agState([antigravityReport(at('2026-12-06T12:01:00Z'))]), 'antigravity_owner_reported');
});

test('the gate completes on an owner-reported Antigravity review when no provider has allowance', async () => {
  const f = fixture();
  f.jobs[1].conclusion = 'failure';
  f.artifacts['security-review-completion'] = { state: 'claude_allowance_exhausted' };
  f.args.codexVerifier = async () => null;
  f.args.antigravityVerifier = async input => {
    assert.equal(input.head, HEAD);
    assert.equal(input.base, OLD);
    assert.deepEqual(input.scope, SCOPE);
    return { state: 'antigravity_owner_reported', allowed: true, evidence: 'owner report' };
  };
  assert.equal((await snapshot(f.args)).state, 'antigravity_owner_reported');
  f.args.antigravityVerifier = async () => ({ state: 'antigravity_incomplete', allowed: false });
  f.args.codexVerifier = async () => ({ state: 'codex_local_completed', allowed: true, evidence: 'signed' });
  assert.equal((await snapshot(f.args)).state, 'antigravity_incomplete', 'reported findings are never hidden');
  f.args.antigravityVerifier = async () => ({ state: 'antigravity_evidence_invalid', allowed: false });
  f.args.codexVerifier = async () => null;
  assert.equal((await snapshot(f.args)).state, 'antigravity_evidence_invalid');
});

// Automatic Gemini review (gemini-pr.yml). Claude did not complete in these fixtures unless a
// test says otherwise, so the Gemini evidence decides the gate.
const geminiClean = { schema: 1, provider: 'gemini', state: 'gemini_completed', result: 'no_issues',
  code_review_result: 'no_issues', pull_request: 1, run_id: 200, run_attempt: 1, head_sha: HEAD, base_sha: OLD,
  scope: SCOPE, security_findings: [], code_findings: [], model: 'gemini-4-hydrogen' };
const geminiFinding = { path: SCOPE[0], line: 12, severity: 'high', title: 'Missing project scope', explanation: 'IDOR.' };
const geminiRun = changes => ({ id: 200, run_attempt: 1, created_at: '2026-11-16T21:34:31Z', status: 'completed',
  head_sha: HEAD, head_branch: 'fix/test', head_repository: { full_name: 'owner/repo' }, pull_requests: [{ number: 1 }],
  html_url: 'gemini-run', ...changes });
const geminiJob = (conclusion = 'success', status = 'completed') => [{ name: 'Gemini review', status, conclusion }];

function geminiFixture({ claudeCompleted = false } = {}) {
  const f = fixture();
  if (!claudeCompleted) {
    f.jobs[1].conclusion = 'failure';
    f.artifacts['security-review-completion'] = { state: 'claude_allowance_exhausted' };
  }
  f.geminiRuns = [geminiRun()];
  f.geminiJobs = { 200: geminiJob() };
  f.geminiEvidence = { 200: { ...geminiClean } };
  const { actions } = f.args.github.rest;
  actions.listWorkflowRuns = async ({ workflow_id }) => ({ data: { workflow_runs:
    workflow_id === 'gemini-pr.yml' ? f.geminiRuns : [f.run] } });
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === actions.listJobsForWorkflowRun &&
    Object.hasOwn(f.geminiJobs, args.run_id) ? f.geminiJobs[args.run_id] : paginate(method, args);
  const reader = f.args.artifactReader;
  // The mocked reader does not bind run attempts itself, so these tests exercise the gate's own binding.
  f.args.artifactReader = async args => args.name === 'gemini-review-completion'
    ? f.geminiEvidence[args.run.id] ?? null : reader(args);
  return f;
}
const geminiState = async f => {
  const result = await snapshot(f.args);
  return [result.state, result.allowed];
};

test('a successful Gemini job with exact-head, base and scope evidence completes the gate', async () => {
  const f = geminiFixture();
  const result = await snapshot(f.args);
  assert.deepEqual([result.state, result.allowed, result.evidence], ['gemini_completed', true, 'gemini-run']);
  // The run's PR list can be empty for same-repository runs; branch, head and artifact PR still bind it.
  f.geminiRuns[0].pull_requests = [];
  assert.deepEqual(await geminiState(f), ['gemini_completed', true]);
  // Code-review findings are reported but are not security findings.
  f.geminiEvidence[200] = { ...geminiClean, code_review_result: 'findings', code_findings: [geminiFinding] };
  assert.deepEqual(await geminiState(f), ['gemini_completed', true]);
});

test('stale head, base or changed-file scope never transfers a Gemini review', async () => {
  for (const changes of [{ head_sha: OLD }, { base_sha: HEAD }, { scope: [] },
    { scope: [...SCOPE, 'backend/extra.py'] }]) {
    const f = geminiFixture();
    Object.assign(f.geminiEvidence[200], changes);
    const result = await snapshot(f.args);
    assert.equal(result.allowed, false, JSON.stringify(changes));
    assert.match(result.reason, /Gemini review: gemini_evidence_invalid/, JSON.stringify(changes));
  }
  // A run for an older head is not evidence for this head at all.
  const f = geminiFixture();
  f.geminiRuns[0].head_sha = OLD;
  assert.deepEqual(await geminiState(f), ['claude_allowance_exhausted', false]);
});

test('Gemini evidence of another PR, run or attempt is rejected', async () => {
  for (const [changes, run] of [[{ pull_request: 2 }, {}], [{ run_id: 199 }, {}], [{ run_attempt: 1 }, { run_attempt: 2 }],
    [{ provider: 'claude' }, {}]]) {
    const f = geminiFixture();
    Object.assign(f.geminiEvidence[200], changes);
    Object.assign(f.geminiRuns[0], run);
    const result = await snapshot(f.args);
    assert.equal(result.allowed, false, JSON.stringify(changes));
    assert.match(result.reason, /Gemini review: gemini_evidence_invalid/, JSON.stringify(changes));
  }
});

test('clean Gemini evidence counts only when its job succeeded', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'neutral']) {
    const f = geminiFixture();
    f.geminiJobs[200] = geminiJob(conclusion);
    const result = await snapshot(f.args);
    assert.equal(result.allowed, false, conclusion);
    assert.match(result.reason, /Gemini review: gemini_failed/, conclusion);
  }
  for (const changes of [{ state: 'gemini_failed', reason: 'quota' }, { result: 'findings' },
    { security_findings: [geminiFinding] }, { security_findings: undefined }]) {
    const f = geminiFixture();
    Object.assign(f.geminiEvidence[200], changes);
    assert.equal((await snapshot(f.args)).allowed, false, JSON.stringify(changes));
  }
  // Without a configured key the reviewer records that it did not run; other routes decide.
  const f = geminiFixture();
  f.geminiEvidence[200] = { ...geminiClean, state: 'gemini_unavailable' };
  const result = await snapshot(f.args);
  assert.equal(result.state, 'claude_allowance_exhausted');
  assert.doesNotMatch(result.reason, /Gemini/);
});

// Claude failed for good, so a still-running Gemini review is the only open route.
function geminiOnlyFixture() {
  const f = geminiFixture();
  f.artifacts['security-review-completion'] = { state: 'claude_failed' };
  return f;
}

test('Gemini evidence read while its job is still finishing stays pending (#1091)', async () => {
  for (const status of ['queued', 'in_progress']) {
    const f = geminiOnlyFixture();
    f.geminiJobs[200] = geminiJob(null, status);
    assert.deepEqual(await geminiState(f), ['gemini_pending', false], status);
    f.geminiJobs[200] = geminiJob('success');
    assert.deepEqual(await geminiState(f), ['gemini_completed', true], status);
  }
  // A listed artifact that cannot be downloaded yet is a timing gap only while the job runs.
  const f = geminiOnlyFixture();
  f.geminiJobs[200] = geminiJob(null, 'in_progress');
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => {
    if (args.name === 'gemini-review-completion') throw Object.assign(new Error('Not Found'), { status: 404 });
    return reader(args);
  };
  assert.deepEqual(await geminiState(f), ['gemini_pending', false]);
  f.geminiJobs[200] = geminiJob('success');
  await assert.rejects(snapshot(f.args), /Not Found/);
  // A run that has not created its job yet is pending, not an older decision.
  const starting = geminiOnlyFixture();
  starting.geminiRuns = [geminiRun({ id: 201, status: 'queued', created_at: '2026-11-16T21:35:00Z' }), geminiRun()];
  assert.deepEqual(await geminiState(starting), ['gemini_pending', false]);
});

test('a pending Gemini review does not hold a completed Claude review but outlasts a failed one', async () => {
  const f = geminiFixture({ claudeCompleted: true });
  f.geminiJobs[200] = geminiJob(null, 'in_progress');
  assert.deepEqual(await geminiState(f), ['claude_completed', true]);
  const failed = geminiOnlyFixture();
  failed.geminiJobs[200] = geminiJob(null, 'in_progress');
  assert.deepEqual(await geminiState(failed), ['gemini_pending', false]);
  assert.ok(!TERMINAL_STATES.includes('gemini_pending'));
  // The bounded poll completes once the Gemini job succeeds.
  let time = 0, polls = 0;
  const core = { info() {}, setOutput() {}, setFailed() {},
    summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } };
  const result = await enforce({ github: failed.args.github, context: failed.args.context, core, expectedHead: HEAD,
    timeoutMs: 100, intervalMs: 30, now: () => time, wait: async ms => { time += ms; },
    inspect: async args => {
      if (++polls > 1) failed.geminiJobs[200] = geminiJob('success');
      return snapshot({ ...failed.args, ...args });
    } });
  assert.deepEqual([result.state, result.allowed, polls], ['gemini_completed', true, 2]);
});

test('reported Gemini security findings block every route, including a newer clean re-run', async () => {
  const f = geminiFixture({ claudeCompleted: true });
  f.geminiEvidence[200] = { ...geminiClean, state: 'gemini_findings', result: 'findings', security_findings: [geminiFinding] };
  f.geminiJobs[200] = geminiJob('failure');
  assert.deepEqual(await geminiState(f), ['gemini_incomplete', false]);
  assert.ok(TERMINAL_STATES.includes('gemini_incomplete'));
  f.args.codexVerifier = async () => ({ state: 'codex_local_completed', allowed: true, evidence: 'signed' });
  assert.deepEqual(await geminiState(f), ['gemini_incomplete', false]);
  // A clean re-run of the same unchanged head cannot hide the earlier findings.
  f.geminiRuns = [geminiRun({ id: 201, created_at: '2026-11-16T21:40:00Z' }), ...f.geminiRuns];
  f.geminiJobs[201] = geminiJob();
  f.geminiEvidence[201] = { ...geminiClean, run_id: 201 };
  assert.deepEqual(await geminiState(f), ['gemini_incomplete', false]);
  // Findings bound to another PR are not this PR's evidence.
  f.geminiEvidence[200].pull_request = 2;
  assert.deepEqual(await geminiState(f), ['codex_local_completed', true]);
});

test('a newer failed, cancelled or running Gemini run wins over an older success (#1179)', async () => {
  const cases = [
    ['gemini_failed', geminiJob('failure'), { state: 'gemini_failed', reason: 'quota' }],
    ['cancelled', geminiJob('cancelled'), null],
    ['gemini_pending', geminiJob(null, 'in_progress'), null],
  ];
  for (const [label, jobs, evidence] of cases) {
    for (const timing of ['earlier second', 'same second']) {
      for (const apiOrder of ['older-first', 'newer-first']) {
        const f = geminiFixture();
        const older = geminiRun(timing === 'earlier second' ? { id: 202, created_at: '2026-11-16T21:34:30Z' } : {});
        const newer = geminiRun({ id: timing === 'same second' ? 201 : 199 });
        f.geminiRuns = apiOrder === 'older-first' ? [older, newer] : [newer, older];
        f.geminiJobs = { [older.id]: geminiJob(), [newer.id]: jobs };
        f.geminiEvidence = { [older.id]: { ...geminiClean, run_id: older.id },
          ...(evidence ? { [newer.id]: { ...geminiClean, ...evidence, run_id: newer.id } } : {}) };
        const result = await snapshot(f.args);
        assert.equal(result.allowed, false, `${label}/${timing}/${apiOrder}`);
      }
    }
  }
  // An ignored label event skips the job and does not supersede the review.
  const f = geminiFixture();
  f.geminiRuns = [geminiRun({ id: 201, created_at: '2026-11-16T21:40:00Z' }), geminiRun()];
  f.geminiJobs[201] = geminiJob('skipped');
  assert.deepEqual(await geminiState(f), ['gemini_completed', true]);
  // Runs without a usable order fail closed, because they could hide findings.
  f.geminiRuns[0].created_at = 'not a date';
  assert.deepEqual(await geminiState(f), ['evidence_unavailable', false]);
});

test('a PR that edits the Gemini workflow cannot certify itself', async () => {
  const f = geminiFixture();
  const scope = [...SCOPE, '.github/workflows/gemini-pr.yml'].sort();
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.pulls.listFiles
    ? scope.map(filename => ({ filename, status: 'modified' })) : paginate(method, args);
  f.geminiEvidence[200].scope = scope;
  f.artifacts['security-review-triage'] = { ...triage, scope, pull_request: 1 };
  assert.deepEqual(await geminiState(f), ['claude_allowance_exhausted', false]);
  f.geminiEvidence[200] = { ...geminiClean, scope, state: 'gemini_findings', result: 'findings', security_findings: [geminiFinding] };
  assert.deepEqual(await geminiState(f), ['claude_allowance_exhausted', false]);
});

test('a repository without the Gemini workflow keeps the existing routes', async () => {
  const f = geminiFixture({ claudeCompleted: true });
  f.args.github.rest.actions.listWorkflowRuns = async ({ workflow_id }) => {
    if (workflow_id === 'gemini-pr.yml') throw Object.assign(new Error('Not Found'), { status: 404 });
    return { data: { workflow_runs: [f.run] } };
  };
  assert.deepEqual(await geminiState(f), ['claude_completed', true]);
});

test('Gemini findings bind to the head they name, and a Claude self-change still waits for Gemini', async () => {
  const f = geminiFixture();
  f.geminiEvidence[200] = { ...geminiClean, head_sha: OLD, state: 'gemini_findings', result: 'findings', security_findings: [geminiFinding] };
  const result = await snapshot(f.args);
  assert.equal(result.state, 'claude_allowance_exhausted');
  assert.match(result.reason, /Gemini review: gemini_failed/);
  const scope = [...SCOPE, '.github/workflows/claude-pr.yml'].sort();
  for (const [jobs, state] of [[geminiJob(null, 'in_progress'), 'gemini_pending'], [geminiJob(), 'gemini_completed'],
    [geminiJob('failure'), 'manual_review_required']]) {
    const g = geminiFixture();
    const paginate = g.args.github.paginate;
    g.args.github.paginate = async (method, args) => method === g.args.github.rest.pulls.listFiles
      ? scope.map(filename => ({ filename, status: 'modified' })) : paginate(method, args);
    g.geminiEvidence[200].scope = scope;
    g.geminiJobs[200] = jobs;
    assert.equal((await snapshot(g.args)).state, state);
  }
});

test('exact-head triage artifact read errors stay pending while the producing run finishes (#2114)', async () => {
  const errors = [
    [Object.assign(new Error('Forbidden'), { status: 403 }), /Forbidden/],
    [Object.assign(new Error('Bad Gateway'), { status: 502 }), /Bad Gateway/],
    [new Error('Command failed: unzip'), /unzip/],
    [new SyntaxError('Unexpected end of JSON input'), /Unexpected end of JSON input/],
  ];
  for (const [error, pattern] of errors) {
    const f = fixture();
    // Comment 1 reproduction: Triage already completed, while another job in the run is still running.
    f.run.status = 'in_progress';
    f.jobs[0] = { name: 'Triage', status: 'completed', conclusion: 'success' };
    f.jobs[1] = { name: 'Claude code review', status: 'in_progress', conclusion: null };
    const reader = f.args.artifactReader;
    const calls = [];
    f.args.artifactReader = async args => {
      calls.push(args.name);
      if (args.name === 'security-review-triage') throw error;
      return reader(args);
    };
    assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['triage_pending', false]], String(error));
    assert.deepEqual(calls, ['security-review-triage'], 'does not read completion while triage is still unreadable');

    // Once the producing run finishes, unreadable triage evidence fails closed.
    f.run.status = 'completed';
    f.jobs[1] = { name: 'Claude security review', status: 'completed', conclusion: 'success' };
    await assert.rejects(snapshot(f.args), pattern);
  }
  // A failed triage job never turns a read error into pending, even while the run is in progress.
  const f = fixture();
  f.run.status = 'in_progress';
  f.jobs[0] = { name: 'Triage', status: 'completed', conclusion: 'failure' };
  f.jobs[1] = { name: 'Claude code review', status: 'in_progress', conclusion: null };
  f.args.artifactReader = async () => { throw Object.assign(new Error('Bad Gateway'), { status: 502 }); };
  await assert.rejects(snapshot(f.args), /Bad Gateway/);
});

test('self-push original triage and completion artifact read errors stay pending only while unfinished (#2114)', async () => {
  const errors = [
    [Object.assign(new Error('Forbidden'), { status: 403 }), /Forbidden/],
    [Object.assign(new Error('Service Unavailable'), { status: 503 }), /Service Unavailable/],
    [new Error('Command failed: unzip'), /unzip/],
    [new SyntaxError('Unexpected token'), /Unexpected token/],
  ];
  for (const failingArtifact of ['security-review-triage', 'security-review-completion']) {
    for (const [error, pattern] of errors) {
      const f = fixture();
      f.artifacts['security-review-triage'] = { ...triage, pull_request: 1, self_push: true };
      delete f.artifacts['security-review-completion'];
      f.run.status = 'completed';
      f.jobs[0] = { name: 'Triage', status: 'completed', conclusion: 'success' };
      f.jobs[1] = { name: 'Claude security review', status: 'completed', conclusion: 'skipped' };
      const original = { ...f.run, id: 98, head_sha: OLD, status: 'in_progress' };
      const originalJobs = [
        { name: 'Triage', status: 'completed', conclusion: 'success' },
        { name: 'Claude security review', status: 'completed', conclusion: 'success' },
        { name: 'Claude code review', status: 'in_progress', conclusion: null },
      ];
      f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [f.run, original] } });
      const paginate = f.args.github.paginate;
      f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun && args.run_id === 98
        ? originalJobs : paginate(method, args);
      const reader = f.args.artifactReader;
      f.args.artifactReader = async args => {
        if (args.run.id === 98) {
          if (args.name === failingArtifact) throw error;
          return args.name === 'security-review-triage' ? { pull_request: 1 } : completed;
        }
        return reader(args);
      };
      const pending = await snapshot(f.args);
      assert.deepEqual([pending.state, pending.allowed], ['review_pending', false], `${failingArtifact}/${error}`);

      // Once the original run finishes, unreadable evidence fails closed.
      original.status = 'completed';
      originalJobs[2] = { name: 'Claude code review', status: 'completed', conclusion: 'success' };
      await assert.rejects(snapshot(f.args), pattern);
    }
  }
});

test('corrupt ZIP and truncated JSON from readArtifact stay pending while unfinished and fail closed after (#2114)', async () => {
  const truncatedZip = execFileSync('python3', ['-c',
    'import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); z.writestr("security-review-completion.json","{trunc"); z.close(); sys.stdout.buffer.write(b.getvalue())']);
  for (const [label, payload, pattern] of [
    ['corrupt zip', Buffer.from('not a valid zip archive'), /unzip/],
    ['truncated json', truncatedZip, /JSON|position|Unexpected/i],
  ]) {
    const f = fixture();
    Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
    f.args.github.rest.actions.listWorkflowRunArtifacts = () => {};
    f.args.github.rest.actions.downloadArtifact = async () => ({ data: payload });
    const paginate = f.args.github.paginate;
    f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listWorkflowRunArtifacts
      ? [{ id: 10, name: args.run_id === 99 ? 'security-review-completion' : 'other', expired: false,
        size_in_bytes: payload.length, workflow_run: { id: 99, head_sha: HEAD } }]
      : paginate(method, args);
    // Keep triage readable via a wrapper while letting completion go through real readArtifact.
    const triageData = f.artifacts['security-review-triage'];
    f.args.artifactReader = args => args.name === 'security-review-triage'
      ? Promise.resolve(triageData) : readArtifact(args);
    assert.equal((await snapshot(f.args)).state, 'review_pending', label);
    Object.assign(f.jobs[1], { status: 'completed', conclusion: 'success' });
    await assert.rejects(snapshot(f.args), pattern, label);
  }
});

test('Gemini non-404, corrupt archive, and JSON parse errors stay pending only while unfinished (#2114)', async () => {
  for (const [error, pattern] of [
    [Object.assign(new Error('Forbidden'), { status: 403 }), /Forbidden/],
    [new Error('Command failed: unzip'), /unzip/],
    [new SyntaxError('Unexpected end of JSON input'), /Unexpected end of JSON input/],
  ]) {
    const f = geminiOnlyFixture();
    f.geminiJobs[200] = geminiJob(null, 'in_progress');
    const reader = f.args.artifactReader;
    f.args.artifactReader = async args => {
      if (args.name === 'gemini-review-completion') throw error;
      return reader(args);
    };
    assert.deepEqual(await geminiState(f), ['gemini_pending', false], String(error));
    f.geminiJobs[200] = geminiJob('success');
    await assert.rejects(snapshot(f.args), pattern);
  }
});

test('enforce retries transient 5xx and 429 errors on GitHub API reads and recovers (#2114)', async () => {
  const makeCore = logs => ({
    info(msg) { logs.push(msg); }, setOutput() {}, setFailed(msg) { logs.push(`FAILED: ${msg}`); },
    summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} },
  });
  const httpErr = (status, name = 'HttpError', message = 'SECRET_RESPONSE_BODY_DO_NOT_LOG') =>
    Object.assign(new Error(message), { status, name, response: { headers: { authorization: 'token-secret' }, data: 'SECRET_DATA' } });

  // Comment 2 reproduction: listJobsForWorkflowRun returns 502 even after the provider run succeeded.
  for (const [endpoint, status] of [
    ['listJobsForWorkflowRun', 502],
    ['listWorkflowRuns', 503],
    ['artifacts', 429],
  ]) {
    const f = fixture();
    const listRuns = f.args.github.rest.actions.listWorkflowRuns;
    f.args.github.rest.actions.listWorkflowRuns = async args =>
      args.workflow_id === 'gemini-pr.yml' ? { data: { workflow_runs: [] } } : listRuns(args);
    let calls = 0;
    if (endpoint === 'listJobsForWorkflowRun') {
      const paginate = f.args.github.paginate;
      f.args.github.paginate = async (method, args) => {
        if (method === f.args.github.rest.actions.listJobsForWorkflowRun && ++calls === 1) throw httpErr(status);
        return paginate(method, args);
      };
    } else if (endpoint === 'listWorkflowRuns') {
      const list = f.args.github.rest.actions.listWorkflowRuns;
      f.args.github.rest.actions.listWorkflowRuns = async args => {
        if (args.workflow_id === 'claude-pr.yml' && ++calls === 1) throw httpErr(status);
        return list(args);
      };
    } else {
      const reader = f.args.artifactReader;
      f.args.artifactReader = async args => {
        if (args.name === 'security-review-completion' && ++calls === 1) throw httpErr(status);
        return reader(args);
      };
    }
    let time = 0;
    const logs = [];
    const result = await enforce({
      github: f.args.github, context: f.args.context, core: makeCore(logs), expectedHead: HEAD,
      timeoutMs: 100, intervalMs: 30, now: () => time, wait: async ms => { time += ms; },
      inspect: args => snapshot({ ...f.args, ...args }),
    });
    assert.deepEqual([result.state, result.allowed, calls], ['claude_completed', true, 2], `${endpoint}/${status}`);
    assert.ok(logs.some(line => line.includes(`status ${status}`) && line.includes('HttpError')), `${endpoint}/${status} log`);
    for (const line of logs) {
      assert.doesNotMatch(line, /SECRET_RESPONSE_BODY_DO_NOT_LOG|SECRET_DATA|token-secret|authorization/);
    }
  }
});

test('enforce fails closed with evidence_unavailable after timeout on persistent transient errors and logs safely (#2114)', async () => {
  const logs = [];
  const core = {
    info(msg) { logs.push(msg); }, setOutput() {}, setFailed(msg) { logs.push(`FAILED: ${msg}`); },
    summary: { addHeading() { return this; }, addRaw(raw) { logs.push(`SUMMARY: ${raw}`); return this; }, async write() {} },
  };
  let time = 0, polls = 0;
  const result = await enforce({
    github: {}, context: { repo: { owner: 'owner', repo: 'repo' } }, core, expectedHead: HEAD,
    timeoutMs: 90, intervalMs: 30, now: () => time, wait: async ms => { time += ms; },
    inspect: async () => {
      polls++;
      throw Object.assign(new Error('Bearer super-secret-token'), { status: 503, name: 'HttpError' });
    },
  });
  assert.deepEqual([result.state, result.allowed, polls], ['evidence_unavailable', false, 4]);
  assert.ok(logs.some(line => line.includes('status 503') && line.includes('HttpError')));
  for (const line of logs) {
    assert.doesNotMatch(line, /super-secret-token|Bearer/);
  }

  // Unsafe error.name values are omitted; non-transient errors stop immediately.
  const unsafeLogs = [];
  let unsafePolls = 0;
  const unsafeResult = await enforce({
    github: {}, context: { repo: { owner: 'owner', repo: 'repo' } },
    core: { ...core, info(msg) { unsafeLogs.push(msg); }, setFailed(msg) { unsafeLogs.push(`FAILED: ${msg}`); },
      summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} } },
    expectedHead: HEAD, timeoutMs: 100, intervalMs: 30, now: () => 0, wait: async () => {},
    inspect: async () => {
      unsafePolls++;
      throw Object.assign(new Error('SECRET_MSG'), { status: 403, name: 'Bad\nTokenSecret' });
    },
  });
  assert.deepEqual([unsafeResult.state, unsafeResult.allowed, unsafePolls], ['evidence_unavailable', false, 1]);
  assert.match(unsafeLogs[0], /\(status 403\)/);
  for (const line of unsafeLogs) {
    assert.doesNotMatch(line, /SECRET_MSG|TokenSecret/);
  }
});

test('enforce logs finishing artifact read errors safely without leaking messages or bodies (#2114)', async () => {
  const f = fixture();
  Object.assign(f.jobs[1], { status: 'in_progress', conclusion: null });
  let calls = 0;
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => {
    if (args.name === 'security-review-completion' && ++calls === 1) {
      throw Object.assign(new SyntaxError('SECRET_ARTIFACT_CONTENT'), { name: 'SyntaxError' });
    }
    if (calls >= 1) Object.assign(f.jobs[1], { status: 'completed', conclusion: 'success' });
    return reader(args);
  };
  let time = 0;
  const logs = [];
  const core = {
    info(msg) { logs.push(msg); }, setOutput() {}, setFailed() {},
    summary: { addHeading() { return this; }, addRaw() { return this; }, async write() {} },
  };
  const result = await enforce({
    github: f.args.github, context: f.args.context, core, expectedHead: HEAD,
    timeoutMs: 100, intervalMs: 30, now: () => time, wait: async ms => { time += ms; },
    inspect: args => snapshot({ ...f.args, ...args }),
  });
  assert.deepEqual([result.state, result.allowed], ['claude_completed', true]);
  assert.ok(logs.some(line => line.includes('security-review-completion') && line.includes('SyntaxError')));
  for (const line of logs) {
    assert.doesNotMatch(line, /SECRET_ARTIFACT_CONTENT/);
  }
});

test('verifiedNativeContext rethrows transient 5xx/429 errors for retry while preserving unavailable on non-transient errors (#2114)', async () => {
  for (const mode of ['graphql', 'artifacts', 'getWorkflowRun', 'artifactReader']) {
    const f = nativeSnapshotFixture();
    const transient = Object.assign(new Error('Bad Gateway'), { status: 502, name: 'HttpError' });
    if (mode === 'graphql') {
      const graphql = f.args.github.graphql;
      f.args.github.graphql = async query => {
        if (query.includes('query NativeContext(')) throw transient;
        return graphql(query);
      };
    } else if (mode === 'artifacts') {
      const paginate = f.args.github.paginate;
      f.args.github.paginate = async (method, args) => {
        if (method === f.args.github.rest.actions.listArtifacts) throw transient;
        return paginate(method, args);
      };
    } else if (mode === 'getWorkflowRun') {
      f.args.github.rest.actions.getWorkflowRun = async () => { throw transient; };
    } else {
      f.args.artifactReader = async () => { throw transient; };
    }
    await assert.rejects(verifiedNativeContext({
      github: f.args.github, context: f.args.context, head: HEAD, base: OLD, scope: SCOPE,
      reviewStartTime: '2026-11-15T07:25:00Z', artifactReader: f.args.artifactReader,
    }), /Bad Gateway/, mode);

    // Non-transient error keeps returning codex_native_context_unavailable.
    transient.status = 403;
    const result = await verifiedNativeContext({
      github: f.args.github, context: f.args.context, head: HEAD, base: OLD, scope: SCOPE,
      reviewStartTime: '2026-11-15T07:25:00Z', artifactReader: f.args.artifactReader,
    });
    assert.equal(result.state, 'codex_native_context_unavailable', mode);
  }
});

// Helper for realistic GitHub jobs carrying monotonic/timestamp ordering keys (#2360).
const timedClaudeJobs = ({ id, createdAt, startedAt, completedAt, triageConclusion = 'success',
  securityConclusion = 'success', securityStatus = 'completed', codeConclusion = 'success' }) => [
  { id, name: 'Triage', status: 'completed', conclusion: triageConclusion,
    created_at: createdAt, started_at: startedAt, completed_at: completedAt },
  { id: id + 1, name: 'Claude code review', status: 'completed', conclusion: codeConclusion,
    created_at: createdAt, started_at: startedAt, completed_at: completedAt },
  { id: id + 2, name: 'Claude security review', status: securityStatus, conclusion: securityConclusion,
    created_at: createdAt, started_at: startedAt, completed_at: securityStatus === 'completed' ? completedAt : null },
];

test('same-second concurrency-cancelled run with higher run ID does not shadow completed review (#2360)', async () => {
  // Reproduces PR #2590 (security skipped) and PR #2357 (security skipped) as well as security completed,
  // in both run ID orders and both API response orders.
  for (const [securityRequired, expectedState] of [[true, 'claude_completed'], [false, 'triage_skipped']]) {
    for (const cancelledHigherId of [true, false]) {
      for (const apiOrder of ['older-first', 'newer-first']) {
        const f = fixture();
        const cancelledId = cancelledHigherId ? 49062045978 : 49062045970;
        const winnerId = 49062045971;
        const cancelledRun = { ...f.run, id: cancelledId, created_at: '2026-12-13T03:32:34Z',
          run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'cancelled' };
        const winnerRun = { ...f.run, id: winnerId, created_at: '2026-12-13T03:32:34Z',
          run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success' };
        const cancelledJobs = timedClaudeJobs({ id: 150915674542, createdAt: '2026-12-13T03:32:34Z',
          startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:35Z',
          triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'cancelled' });
        const winnerJobs = timedClaudeJobs({ id: 150915680359, createdAt: '2026-12-13T03:32:36Z',
          startedAt: '2026-12-13T03:32:38Z', completedAt: '2026-12-13T03:32:48Z',
          securityConclusion: securityRequired ? 'success' : 'skipped' });
        const winnerArtifacts = securityRequired
          ? { 'security-review-triage': { ...triage, pull_request: 1, security_required: true },
            'security-review-completion': completed }
          : { 'security-review-triage': { ...triage, pull_request: 1, security_required: false } };
        const runs = apiOrder === 'older-first' ? [cancelledRun, winnerRun] : [winnerRun, cancelledRun];
        const jobsById = { [cancelledId]: cancelledJobs, [winnerId]: winnerJobs };
        f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: runs } });
        const paginate = f.args.github.paginate;
        f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
          ? jobsById[args.run_id] : paginate(method, args);
        f.args.artifactReader = async args => args.run.id === winnerId ? winnerArtifacts[args.name] ?? null : null;
        const result = await snapshot(f.args);
        assert.deepEqual([result.state, result.allowed], [expectedState, true],
          `${expectedState}/cancelledHigherId=${cancelledHigherId}/${apiOrder}`);
      }
    }
  }
});

test('same-second burst with zero-job cancelled runs selects the winning completed run (#2360, PR #2551)', async () => {
  const f = fixture();
  const baseRun = { ...f.run, created_at: '2026-12-12T05:39:39Z', run_started_at: '2026-12-12T05:39:39Z' };
  const runs = [
    { ...baseRun, id: 48937386028, status: 'completed', conclusion: 'cancelled' },
    { ...baseRun, id: 48937385703, status: 'completed', conclusion: 'cancelled' },
    { ...baseRun, id: 48937385587, status: 'completed', conclusion: 'cancelled' },
    { ...baseRun, id: 48937385366, status: 'completed', conclusion: 'cancelled' },
    { ...baseRun, id: 48937385999, status: 'completed', conclusion: 'success' },
  ];
  const jobsById = {
    48937386028: [],
    48937385703: [],
    48937385587: [],
    48937385366: timedClaudeJobs({ id: 150513901822, createdAt: '2026-12-12T05:39:39Z',
      startedAt: '2026-12-12T05:39:39Z', completedAt: '2026-12-12T05:39:40Z',
      triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'cancelled' }),
    48937385999: timedClaudeJobs({ id: 150513907722, createdAt: '2026-12-12T05:39:41Z',
      startedAt: '2026-12-12T05:39:42Z', completedAt: '2026-12-12T05:39:54Z' }),
  };
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: runs } });
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
    ? jobsById[args.run_id] : paginate(method, args);
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => args.run.id === 48937385999 ? reader(args) : null;
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['claude_completed', true]]);

  // If every same-second run is zero-job cancelled, the gate still blocks.
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: runs.slice(0, 2) } });
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['triage_pending', false]]);

  // A zero-job cancelled run from a later second still beats an earlier completed run.
  const laterCancelled = { ...baseRun, id: 48937386028, created_at: '2026-12-12T05:39:40Z',
    run_started_at: '2026-12-12T05:39:40Z', status: 'completed', conclusion: 'cancelled' };
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [runs[4], laterCancelled] } });
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['triage_pending', false]]);
});

test('tied job.created_at demotes only a cancelled run that finished before the active run started (#2360)', async () => {
  const makeCase = (cancelledCompletedAt, cancelledJobId) => {
    const f = fixture();
    const cancelled = { ...f.run, id: 200, created_at: '2026-12-13T03:32:34Z',
      run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'cancelled' };
    const active = { ...f.run, id: 199, created_at: '2026-12-13T03:32:34Z',
      run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success' };
    const jobsById = {
      200: timedClaudeJobs({ id: cancelledJobId, createdAt: '2026-12-13T03:32:34Z',
        startedAt: '2026-12-13T03:32:34Z', completedAt: cancelledCompletedAt,
        triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'cancelled' }),
      199: timedClaudeJobs({ id: 1000, createdAt: '2026-12-13T03:32:34Z',
        startedAt: '2026-12-13T03:32:38Z', completedAt: '2026-12-13T03:32:48Z' }),
    };
    f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [cancelled, active] } });
    const paginate = f.args.github.paginate;
    f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
      ? jobsById[args.run_id] : paginate(method, args);
    const reader = f.args.artifactReader;
    f.args.artifactReader = async args => args.run.id === 199 ? reader(args) : null;
    return f;
  };
  // Finished before active started, even with a higher job ID: concurrency-cancelled earlier event.
  assert.equal((await snapshot(makeCase('2026-12-13T03:32:35Z', 2000).args)).state, 'claude_completed');
  // Finished after active started with higher job ID: treat as newer cancellation and block.
  assert.equal((await snapshot(makeCase('2026-12-13T03:32:40Z', 2000).args)).state, 'triage_failed');
});

test('newer same-second failure, pending, or cancellation with lower run ID still blocks (#2360)', async () => {
  const triageOnly = { 'security-review-triage': { ...triage, pull_request: 1 } };
  const cases = [
    ['claude_failed', timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:36Z',
      startedAt: '2026-12-13T03:32:37Z', completedAt: '2026-12-13T03:32:50Z', securityConclusion: 'failure' }),
    { ...triageOnly, 'security-review-completion': { state: 'claude_failed' } }],
    ['review_pending', timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:36Z',
      startedAt: '2026-12-13T03:32:37Z', completedAt: '2026-12-13T03:32:40Z',
      securityConclusion: null, securityStatus: 'in_progress' }), triageOnly],
    ['triage_failed', timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:36Z',
      startedAt: '2026-12-13T03:32:37Z', completedAt: '2026-12-13T03:32:40Z',
      triageConclusion: 'failure', securityConclusion: 'skipped' }), {}],
    ['triage_failed', timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:36Z',
      startedAt: '2026-12-13T03:32:37Z', completedAt: '2026-12-13T03:32:40Z',
      triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'cancelled' }), {}],
    // A run with conclusion=cancelled that contains a failed job is never treated as concurrency-cancelled.
    ['claude_failed', timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:34Z',
      startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:35Z',
      triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'failure' }), triageOnly],
  ];
  for (const [expectedState, newerJobs, newerArtifacts] of cases) {
    const f = fixture();
    const olderSuccess = { ...f.run, id: 500, created_at: '2026-12-13T03:32:34Z',
      run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success' };
    const newerBad = { ...f.run, id: 499, created_at: '2026-12-13T03:32:34Z',
      run_started_at: '2026-12-13T03:32:34Z', status: 'completed',
      conclusion: expectedState === 'triage_failed' ? 'cancelled' : 'failure' };
    const jobsById = {
      500: timedClaudeJobs({ id: 1000, createdAt: '2026-12-13T03:32:34Z',
        startedAt: '2026-12-13T03:32:35Z', completedAt: '2026-12-13T03:32:45Z' }),
      499: newerJobs,
    };
    f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [olderSuccess, newerBad] } });
    const paginate = f.args.github.paginate;
    f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
      ? jobsById[args.run_id] : paginate(method, args);
    const reader = f.args.artifactReader;
    f.args.artifactReader = async args => args.run.id === 499 ? newerArtifacts[args.name] ?? null : reader(args);
    const result = await snapshot(f.args);
    assert.deepEqual([result.state, result.allowed], [expectedState, false], expectedState);
  }
});

test('same-second rerun started later supersedes earlier attempt, including queued zero-job rerun (#2360)', async () => {
  const f = fixture();
  const earlierSuccess = { ...f.run, id: 49062045978, run_attempt: 1, created_at: '2026-12-13T03:32:34Z',
    run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success' };
  const laterRerun = { ...f.run, id: 49062045971, run_attempt: 2, created_at: '2026-12-13T03:32:34Z',
    run_started_at: '2026-12-13T04:01:18Z', status: 'queued', conclusion: null };
  const jobsById = {
    49062045978: timedClaudeJobs({ id: 1000, createdAt: '2026-12-13T03:32:34Z',
      startedAt: '2026-12-13T03:32:35Z', completedAt: '2026-12-13T03:32:45Z' }),
    49062045971: [],
  };
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [earlierSuccess, laterRerun] } });
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
    ? jobsById[args.run_id] : paginate(method, args);
  const reader = f.args.artifactReader;
  f.args.artifactReader = async args => args.run.id === 49062045978 ? reader(args) : null;
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['triage_pending', false]]);

  // Once the rerun finishes cleanly, it passes.
  Object.assign(laterRerun, { status: 'completed', conclusion: 'success' });
  jobsById[49062045971] = timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T04:01:20Z',
    startedAt: '2026-12-13T04:01:22Z', completedAt: '2026-12-13T04:02:00Z' });
  f.args.artifactReader = async args => args.run.id === 49062045971 ? reader(args) : null;
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['claude_completed', true]]);
});

test('genuinely unordered or malformed same-second runs fail closed with evidence_unavailable (#2360)', async () => {
  // Invalid run_started_at on a single run fails closed.
  {
    const f = fixture();
    f.run.run_started_at = 'not-a-date';
    const result = await snapshot(f.args);
    assert.deepEqual([result.state, result.allowed], ['evidence_unavailable', false]);
  }
  // Malformed job timestamps/IDs, tied job.created_at with equal/missing job ID, and mixed job metadata fail closed.
  const baseRun = id => ({ id, run_attempt: 1, created_at: '2026-12-13T03:32:34Z',
    run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success',
    head_sha: HEAD, head_branch: 'fix/test', head_repository: { full_name: 'owner/repo' }, pull_requests: [{ number: 1 }] });
  const badCases = [
    ['malformed job created_at',
      timedClaudeJobs({ id: 100, createdAt: 'invalid', startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:40Z' }),
      timedClaudeJobs({ id: 200, createdAt: '2026-12-13T03:32:35Z', startedAt: '2026-12-13T03:32:36Z', completedAt: '2026-12-13T03:32:40Z' })],
    ['non-integer job id',
      timedClaudeJobs({ id: 100, createdAt: '2026-12-13T03:32:34Z', startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:40Z' }),
      [{ name: 'Triage', status: 'completed', conclusion: 'failure', id: '200' }]],
    ['tied job created_at and missing job id',
      [{ name: 'Triage', status: 'completed', conclusion: 'success', created_at: '2026-12-13T03:32:34Z' },
        { name: 'Claude security review', status: 'completed', conclusion: 'success' }],
      [{ name: 'Triage', status: 'completed', conclusion: 'failure', created_at: '2026-12-13T03:32:34Z' },
        { name: 'Claude security review', status: 'completed', conclusion: 'skipped' }]],
    ['tied job created_at and equal job id',
      timedClaudeJobs({ id: 100, createdAt: '2026-12-13T03:32:34Z', startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:40Z' }),
      timedClaudeJobs({ id: 100, createdAt: '2026-12-13T03:32:34Z', startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:40Z', securityConclusion: 'failure' })],
    ['mixed job metadata (one run has timing, queued sibling has none)',
      timedClaudeJobs({ id: 100, createdAt: '2026-12-13T03:32:34Z', startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:40Z' }),
      []],
  ];
  for (const [label, jobsA, jobsB] of badCases) {
    const f = fixture();
    const runA = baseRun(200);
    const runB = label.includes('queued') ? { ...baseRun(199), status: 'queued', conclusion: null } : baseRun(199);
    const jobsById = { 200: jobsA, 199: jobsB };
    f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [runA, runB] } });
    const paginate = f.args.github.paginate;
    f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
      ? jobsById[args.run_id] : paginate(method, args);
    const result = await snapshot(f.args);
    assert.deepEqual([result.state, result.allowed], ['evidence_unavailable', false], label);
  }
});

test('self_push run paired with same-second concurrency-cancelled higher-ID run resolves via original reviewer (#2360)', async () => {
  const f = fixture();
  const cancelled = { ...f.run, id: 300, created_at: '2026-12-13T03:32:34Z',
    run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'cancelled' };
  const selfPush = { ...f.run, id: 299, created_at: '2026-12-13T03:32:34Z',
    run_started_at: '2026-12-13T03:32:34Z', status: 'completed', conclusion: 'success' };
  const original = { ...f.run, id: 250, head_sha: OLD, created_at: '2026-12-13T03:30:00Z',
    run_started_at: '2026-12-13T03:30:00Z', status: 'completed', conclusion: 'success' };
  const jobsById = {
    300: timedClaudeJobs({ id: 1000, createdAt: '2026-12-13T03:32:34Z',
      startedAt: '2026-12-13T03:32:34Z', completedAt: '2026-12-13T03:32:35Z',
      triageConclusion: 'cancelled', codeConclusion: 'cancelled', securityConclusion: 'cancelled' }),
    299: timedClaudeJobs({ id: 2000, createdAt: '2026-12-13T03:32:36Z',
      startedAt: '2026-12-13T03:32:38Z', completedAt: '2026-12-13T03:32:48Z', securityConclusion: 'skipped' }),
    250: timedClaudeJobs({ id: 500, createdAt: '2026-12-13T03:30:01Z',
      startedAt: '2026-12-13T03:30:02Z', completedAt: '2026-12-13T03:33:00Z' }),
  };
  f.args.github.rest.actions.listWorkflowRuns = async () => ({ data: { workflow_runs: [cancelled, selfPush, original] } });
  const paginate = f.args.github.paginate;
  f.args.github.paginate = async (method, args) => method === f.args.github.rest.actions.listJobsForWorkflowRun
    ? jobsById[args.run_id] : paginate(method, args);
  f.args.artifactReader = async args => {
    if (args.run.id === 299) {
      return args.name === 'security-review-triage' ? { ...triage, pull_request: 1, self_push: true } : null;
    }
    if (args.run.id === 250) {
      return args.name === 'security-review-triage' ? { pull_request: 1 } : completed;
    }
    return null;
  };
  assert.deepEqual([await snapshot(f.args)].map(r => [r.state, r.allowed]), [['claude_completed', true]]);
});

test('Gemini same-second concurrency-cancelled run with higher run ID does not shadow clean review (#2360)', async () => {
  const timedGeminiJob = (id, createdAt, startedAt, completedAt, conclusion = 'success') => [
    { id, name: 'Gemini review', status: 'completed', conclusion,
      created_at: createdAt, started_at: startedAt, completed_at: completedAt },
  ];
  // Reversed run IDs: cancelled earlier event has higher run ID (201 > 200).
  const f = geminiFixture();
  f.geminiRuns = [
    geminiRun({ id: 201, created_at: '2026-12-13T03:32:34Z', run_started_at: '2026-12-13T03:32:34Z', conclusion: 'cancelled' }),
    geminiRun({ id: 200, created_at: '2026-12-13T03:32:34Z', run_started_at: '2026-12-13T03:32:34Z', conclusion: 'success' }),
  ];
  f.geminiJobs = {
    201: timedGeminiJob(1000, '2026-12-13T03:32:34Z', '2026-12-13T03:32:34Z', '2026-12-13T03:32:35Z', 'cancelled'),
    200: timedGeminiJob(2000, '2026-12-13T03:32:36Z', '2026-12-13T03:32:38Z', '2026-12-13T03:32:48Z', 'success'),
  };
  f.geminiEvidence = { 200: { ...geminiClean, run_id: 200 } };
  assert.deepEqual(await geminiState(f), ['gemini_completed', true]);

  // Zero-job cancelled sibling is skipped cleanly while completed sibling passes.
  f.geminiJobs[201] = [];
  assert.deepEqual(await geminiState(f), ['gemini_completed', true]);

  // Newer failing Gemini run with LOWER run ID still beats an older clean run with higher run ID.
  f.geminiRuns = [
    geminiRun({ id: 201, created_at: '2026-12-13T03:32:34Z', run_started_at: '2026-12-13T03:32:34Z', conclusion: 'success' }),
    geminiRun({ id: 200, created_at: '2026-12-13T03:32:34Z', run_started_at: '2026-12-13T03:32:34Z', conclusion: 'failure' }),
  ];
  f.geminiJobs = {
    201: timedGeminiJob(1000, '2026-12-13T03:32:34Z', '2026-12-13T03:32:35Z', '2026-12-13T03:32:45Z', 'success'),
    200: timedGeminiJob(2000, '2026-12-13T03:32:36Z', '2026-12-13T03:32:38Z', '2026-12-13T03:32:48Z', 'failure'),
  };
  f.geminiEvidence = {
    201: { ...geminiClean, run_id: 201 },
    200: { ...geminiClean, run_id: 200, state: 'gemini_failed', reason: 'quota' },
  };
  const failedResult = await snapshot(f.args);
  assert.equal(failedResult.allowed, false);
  assert.match(failedResult.reason, /Gemini review: gemini_failed/);

  // Findings in ANY same-second Gemini run still block with gemini_incomplete.
  f.geminiEvidence[201] = { ...geminiClean, run_id: 201, state: 'gemini_findings', result: 'findings', security_findings: [geminiFinding] };
  f.geminiEvidence[200] = { ...geminiClean, run_id: 200 };
  f.geminiJobs[200] = timedGeminiJob(2000, '2026-12-13T03:32:36Z', '2026-12-13T03:32:38Z', '2026-12-13T03:32:48Z', 'success');
  assert.deepEqual(await geminiState(f), ['gemini_incomplete', false]);

  // Tied Gemini job creation times with no job ID fail closed.
  f.geminiEvidence = { 201: { ...geminiClean, run_id: 201 }, 200: { ...geminiClean, run_id: 200 } };
  f.geminiJobs = {
    201: [{ name: 'Gemini review', status: 'completed', conclusion: 'success', created_at: '2026-12-13T03:32:34Z' }],
    200: [{ name: 'Gemini review', status: 'completed', conclusion: 'failure', created_at: '2026-12-13T03:32:34Z' }],
  };
  assert.deepEqual(await geminiState(f), ['evidence_unavailable', false]);
});


