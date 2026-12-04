// Claude Code cloud sessions cannot reach GitHub GraphQL, so they cannot run the task reader (#2070).
// The workflow below runs the unchanged reader on trusted main; this client dispatches it, checks the
// run's GitHub metadata and reads the result back from that run's job log. Run the client from a
// checkout of current main, never from a task's PR branch.
const cp = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const { readTask, httpResponse, failureCause } = require('./agent_task_context.cjs');

const REPO = 'OpenFarmPlanner/planner';
const WORKFLOW = '.github/workflows/agent-task-context.yml';
const JOB = 'Read verified task context';
const MARKER = 'AGENT_TASK_CONTEXT_V1';
const ERROR_MARKER = 'AGENT_TASK_CONTEXT_V1_ERROR';
const CHUNK = 8000;
const CLOCK_SKEW_MS = 2 * 60 * 1000;
const TASK = /^[1-9][0-9]{0,8}$/;
const SHA = /^[0-9a-f]{40}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOG_LINE = /^﻿?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z (.*)$/;
const RESULT_LINE = new RegExp(`^${MARKER} (\\d+)/(\\d+) ([0-9a-f]{64}) ([A-Za-z0-9+/=]+)$`);
const ERROR_LINE = new RegExp(`^${ERROR_MARKER} ([A-Za-z0-9+/=]+)$`);

const runTitle = (number, requestId) => `Agent task context ${number} ${requestId}`;
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

/** The result as log lines: base64 never carries workflow commands or look-alike lines from task text. */
function encodeResult(envelope) {
  const data = Buffer.from(JSON.stringify(envelope)).toString('base64');
  const digest = sha256(data);
  const count = Math.max(1, Math.ceil(data.length / CHUNK));
  return Array.from({ length: count }, (_, index) =>
    `${MARKER} ${index + 1}/${count} ${digest} ${data.slice(index * CHUNK, (index + 1) * CHUNK)}`);
}

/** Runs inside the workflow: reads the task with the run's read-only token and prints the result. */
function publish(env = process.env, { read = readTask, print = line => process.stdout.write(`${line}\n`) } = {}) {
  try {
    if (env.GITHUB_REPOSITORY !== REPO || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_WORKFLOW_REF !== `${REPO}/${WORKFLOW}@refs/heads/main`
      || !SHA.test(env.GITHUB_SHA ?? '') || env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA) {
      throw new Error('The verifier only runs from its own workflow on main.');
    }
    if (!TASK.test(env.TASK_NUMBER ?? '') || !REQUEST_ID.test(env.REQUEST_ID ?? '')) {
      throw new Error('Invalid verification request.');
    }
    const number = Number(env.TASK_NUMBER);
    const envelope = {
      schema: 1, repository: REPO, number, request_id: env.REQUEST_ID, workflow_sha: env.GITHUB_SHA,
      run_id: Number(env.GITHUB_RUN_ID), run_attempt: Number(env.GITHUB_RUN_ATTEMPT),
      context: read(number, { comments: true }),
    };
    encodeResult(envelope).forEach(print);
    return 0;
  } catch (error) {
    print(`${ERROR_MARKER} ${Buffer.from(String(error?.message)).toString('base64')}`);
    return 1;
  }
}

function logContents(log) {
  return String(log).split(/\r?\n/).flatMap(line => {
    const match = LOG_LINE.exec(line);
    return match ? [match[1]] : [];
  });
}

/** The single, complete result in a job log; anything partial, duplicated or altered is rejected. */
function parseResult(log) {
  const chunks = new Map();
  let count = null, digest = null;
  for (const content of logContents(log)) {
    const match = RESULT_LINE.exec(content);
    if (!match) continue;
    const [index, total] = [Number(match[1]), Number(match[2])];
    if ((count !== null && (total !== count || match[3] !== digest)) || index < 1 || index > total || chunks.has(index)) {
      throw new Error('The verifier log holds an ambiguous result.');
    }
    [count, digest] = [total, match[3]];
    chunks.set(index, match[4]);
  }
  if (count === null || chunks.size !== count) throw new Error('The verifier log holds no complete result.');
  const data = Array.from({ length: count }, (_, index) => chunks.get(index + 1)).join('');
  if (sha256(data) !== digest || Buffer.from(data, 'base64').toString('base64') !== data) {
    throw new Error('The verifier result is corrupted.');
  }
  try { return JSON.parse(Buffer.from(data, 'base64').toString('utf8')); }
  catch { throw new Error('The verifier result is corrupted.'); }
}

/** The reader's fixed failure message from a failed run, or a generic one; never raw log text. */
function failureFromLog(log) {
  const causes = logContents(log).flatMap(content => {
    const match = ERROR_LINE.exec(content);
    return match ? [Buffer.from(match[1], 'base64').toString('utf8')] : [];
  });
  return causes.length === 1 && /^[\x20-\x7E]{1,500}$/.test(causes[0]) ? causes[0] : 'no readable cause was recorded';
}

function gh(endpoint, { method = 'GET', fields = [], json = true, label = 'GitHub' } = {}) {
  const args = ['api', '--include', endpoint, '--method', method];
  for (const [key, value] of fields) args.push('-f', `${key}=${value}`);
  const result = cp.spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const response = httpResponse(result.stdout);
  if (result.error || result.status !== 0 || !response || response.status < 200 || response.status > 299) {
    // Job logs are served from a storage host after a GitHub redirect, without GitHub's request ID.
    const [code, cause] = label === 'the job log' && response && !result.error
      ? ['github-error', `it answered HTTP ${response.status}`] : failureCause(result, response);
    throw Object.assign(new Error(`Cannot verify GitHub task context: the request for ${label} failed because ${cause}.`), { code });
  }
  if (!json) return response.body;
  try { return response.body.trim() ? JSON.parse(response.body) : null; }
  catch { throw new Error('Incomplete GitHub response.'); }
}

function localHead() {
  const result = cp.spawnSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function checkRun(run, { trustedSha, title, started }) {
  const created = Date.parse(run?.created_at);
  if (run?.path !== WORKFLOW || run.event !== 'workflow_dispatch' || run.head_branch !== 'main'
    || run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO || run.display_title !== title
    || run.run_attempt !== 1 || !Number.isFinite(created) || created < started - CLOCK_SKEW_MS) {
    throw new Error(`The verifier run is not a first attempt of the trusted workflow on main (${run?.html_url}).`);
  }
  if (run.head_sha !== trustedSha) throw new Error('Main moved during verification. Update the main checkout and rerun.');
}

function checkJob(jobs, run, trustedSha) {
  const job = jobs?.length === 1 ? jobs[0] : null;
  if (!job || job.name !== JOB || job.run_id !== run.id || job.run_attempt !== 1 || job.head_sha !== trustedSha) {
    throw new Error(`The verifier run has unexpected jobs (${run.html_url}).`);
  }
  return job;
}

function checkEnvelope(envelope, { number, requestId, trustedSha, run }) {
  if (envelope?.schema !== 1 || envelope.repository !== REPO || envelope.number !== number
    || envelope.request_id !== requestId || envelope.workflow_sha !== trustedSha || envelope.run_id !== run.id
    || envelope.run_attempt !== 1 || envelope.context?.number !== number || typeof envelope.context.updated_at !== 'string') {
    throw new Error(`The verifier result belongs to another request (${run.html_url}).`);
  }
}

/** Dispatches the verifier on main and returns the verified task context, exactly as the reader prints it. */
async function verifyTask(number, {
  trustedSha = localHead(), requestId = crypto.randomUUID(), now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  pollMs = 5000, startTimeoutMs = 2 * 60 * 1000, runTimeoutMs = 10 * 60 * 1000,
} = {}) {
  if (!TASK.test(String(number)) || !Number.isSafeInteger(number)) throw new Error('Invalid task number.');
  if (!SHA.test(trustedSha ?? '') || !REQUEST_ID.test(requestId)) throw new Error('The main checkout could not be identified.');
  if (gh(`repos/${REPO}/branches/main`, { label: 'main' })?.commit?.sha !== trustedSha) {
    throw new Error('This checkout is not current main. Update it and run the verifier from it.');
  }
  const workflow = `repos/${REPO}/actions/workflows/${path.basename(WORKFLOW)}`;
  const title = runTitle(number, requestId);
  const started = now();
  gh(`${workflow}/dispatches`, { method: 'POST', json: false, label: 'the verifier dispatch',
    fields: [['ref', 'main'], ['inputs[number]', String(number)], ['inputs[request_id]', requestId]] });
  let found = null;
  while (!found) {
    const runs = gh(`${workflow}/runs?event=workflow_dispatch&branch=main&per_page=50`, { label: 'verifier runs' })?.workflow_runs;
    const matches = (runs ?? []).filter(item => item.display_title === title);
    if (matches.length > 1) throw new Error('More than one verifier run answers this request.');
    found = matches[0] ?? null;
    if (!found) {
      if (now() - started > startTimeoutMs) throw new Error('The verifier run did not start in time.');
      await sleep(pollMs);
    }
  }
  let run = gh(`repos/${REPO}/actions/runs/${found.id}`, { label: 'the verifier run' });
  while (run?.status !== 'completed') {
    if (now() - started > runTimeoutMs) throw new Error(`The verifier run did not finish in time (${found.html_url}).`);
    await sleep(pollMs);
    run = gh(`repos/${REPO}/actions/runs/${found.id}`, { label: 'the verifier run' });
  }
  if (run.id !== found.id) throw new Error('The verifier run could not be identified.');
  checkRun(run, { trustedSha, title, started });
  const job = checkJob(gh(`repos/${REPO}/actions/runs/${run.id}/jobs?filter=all&per_page=10`, { label: 'verifier jobs' })?.jobs,
    run, trustedSha);
  const log = gh(`repos/${REPO}/actions/jobs/${job.id}/logs`, { json: false, label: 'the job log' });
  if (run.conclusion !== 'success' || job.conclusion !== 'success') {
    throw new Error(`The verifier rejected #${number}: ${failureFromLog(log)} (${run.html_url})`);
  }
  const envelope = parseResult(log);
  checkEnvelope(envelope, { number, requestId, trustedSha, run });
  const kind = envelope.context.pull_request ? 'pulls' : 'issues';
  const current = gh(`repos/${REPO}/${kind}/${number}`, { label: `#${number}` });
  if (Date.parse(current?.updated_at) !== Date.parse(envelope.context.updated_at)) {
    throw new Error('The task changed after verification; rerun the verifier.');
  }
  return { context: envelope.context, run };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--publish') {
    process.exitCode = publish();
  } else if (args.length === 1 && TASK.test(args[0])) {
    verifyTask(Number(args[0])).then(({ context, run }) => {
      process.stdout.write(JSON.stringify(context, null, 2) + '\n');
      console.error(`Verified by ${run.html_url}`);
    }, error => { console.error(error.message); process.exitCode = 1; });
  } else {
    console.error('Usage: node scripts/ci/agent_task_context_verifier.cjs ISSUE_OR_PR_NUMBER');
    process.exitCode = 1;
  }
}
module.exports = { REPO, WORKFLOW, JOB, encodeResult, publish, parseResult, failureFromLog, runTitle, verifyTask };
