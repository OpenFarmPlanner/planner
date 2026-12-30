/**
 * Check scripts/ci/e2e_timings.json against the shard logs of one green,
 * retry-free full release E2E run on main, and regenerate it from them when it
 * no longer balances the shards (docs/testing-and-ci.md, "Duration-aware file partitions").
 * Reads GitHub through the authenticated `gh` CLI; job logs, not artifacts.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { listTests, partition, verifyDiscovery } = require('./run_e2e_shard.cjs');

const REPOSITORY = 'OpenFarmPlanner/planner';
const WORKFLOW_PATH = '.github/workflows/release-e2e.yml';
const SHARD_JOB = /^Full Chromium \(shard ([1-9]\d*)\/([1-9]\d*)\)$/;
const RECORD = /^\S+ E2E_TIMING_(RUN|SELECTED|TEST|FILE) (\{.*\})\r?$/gm;
const THRESHOLD_SECONDS = 120;
const PROFILE_PATH = path.join(__dirname, 'e2e_timings.json');
const WORKFLOW_FILE_PATH = path.resolve(__dirname, '../..', WORKFLOW_PATH);

function parseLog(log) {
  const records = { RUN: [], SELECTED: [], TEST: [], FILE: [] };
  for (const match of log.matchAll(RECORD)) records[match[1]].push(JSON.parse(match[2]));
  return records;
}

const testKey = test => `${test.id}:${test.project}`;

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
};

/**
 * Runners differ by 10-25 % in speed, which would be read as slow or fast files.
 * A shard's speed is the median ratio of its files' cost per test to the
 * reference profile's; files the reference lacks do not count.
 */
function shardSpeeds(shards, reference) {
  const speeds = shards.map(rows => {
    const ratios = rows.filter(row => reference.files[row.file]).map(row => (row.duration_ms / row.attempts)
      / (reference.files[row.file].duration_ms / reference.files[row.file].tests));
    return ratios.length ? median(ratios) : 1;
  });
  const mean = speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length;
  return speeds.map(speed => speed / mean);
}

/** Fail unless the shard logs hold one complete, passing, retry-free run. */
function measure(logs, reference) {
  const total = logs.length;
  const tests = new Set();
  const files = new Map();
  const shards = [];
  logs.forEach((log, position) => {
    const { RUN, SELECTED, TEST, FILE } = parseLog(log);
    const partitionName = `${position + 1}/${total}`;
    const [run] = RUN;
    if (RUN.length !== 1 || run.status !== 'passed' || run.retries !== 0 || run.partition !== partitionName) {
      throw new Error(`Shard ${partitionName} has no single passing, retry-free timing run.`);
    }
    const selected = new Map(SELECTED.map(test => [testKey(test), test.file]));
    if (!selected.size || selected.size !== SELECTED.length || selected.size !== run.selected_count
      || TEST.length !== selected.size || new Set(TEST.map(testKey)).size !== selected.size
      || TEST.some(test => test.status !== 'passed' || test.retry !== 0 || selected.get(testKey(test)) !== test.file)) {
      throw new Error(`Shard ${partitionName} did not pass each selected test exactly once.`);
    }
    for (const key of selected.keys()) {
      if (tests.has(key)) throw new Error(`Test ${key} ran in more than one shard.`);
      tests.add(key);
    }
    let measured = 0;
    for (const row of FILE) {
      const count = TEST.filter(test => test.file === row.file).length;
      if (files.has(row.file) || !count || row.attempts !== count
        || !Number.isFinite(row.duration_ms) || row.duration_ms <= 0) {
        throw new Error(`Shard ${partitionName} has an inconsistent timing record for ${row.file}.`);
      }
      files.set(row.file, { tests: count, duration_ms: row.duration_ms });
      measured += count;
    }
    if (measured !== TEST.length) throw new Error(`Shard ${partitionName} is missing file timing records.`);
    shards.push(FILE);
  });
  const speeds = shardSpeeds(shards, reference);
  shards.forEach((rows, index) => {
    for (const row of rows) files.get(row.file).duration_ms = Math.round(row.duration_ms / speeds[index]);
  });
  return { tests: tests.size, files, speeds: speeds.map(speed => Math.round(speed * 1000) / 1000) };
}

/** Profile for the current spec inventory; specs newer than the run get the average cost. */
function buildProfile(discovered, measurement, source) {
  const rows = [...measurement.files.values()];
  const average = rows.reduce((sum, row) => sum + row.duration_ms, 0) / rows.reduce((sum, row) => sum + row.tests, 0);
  const estimated = [];
  const files = {};
  for (const group of [...discovered].sort((a, b) => a.file.localeCompare(b.file))) {
    let row = measurement.files.get(group.file);
    if (!row) {
      estimated.push(group.file);
      row = { tests: group.tests.length, duration_ms: Math.round(group.tests.length * average) };
    }
    files[group.file] = row;
  }
  const profile = {
    schema: 1,
    source: {
      ...source, tests: measurement.tests, retries: 0, shard_speeds: measurement.speeds,
      ...(estimated.length && { estimated }),
    },
    files,
  };
  verifyDiscovery(discovered, profile);
  return profile;
}

/** Shard durations that `assignment`'s partition is expected to take at `costs`' speeds. */
function predict(discovered, assignment, costs, total) {
  return partition(discovered, assignment, total).map(shard => shard.files.reduce((sum, group) => {
    const row = costs.files[group.file];
    return sum + group.tests.length * row.duration_ms / row.tests;
  }, 0) / 1000);
}

const spread = seconds => Math.max(...seconds) - Math.min(...seconds);

function assess(discovered, current, fresh, total, threshold = THRESHOLD_SECONDS) {
  const before = predict(discovered, current, fresh, total);
  const after = predict(discovered, fresh, fresh, total);
  return { before, after, stale: spread(before) > threshold && spread(after) < spread(before) };
}

function report(assessment, profile, threshold) {
  const row = (label, seconds) => `| ${label} | ${seconds.map(Math.round).join(' / ')} | ${Math.round(spread(seconds))} |`;
  const { source } = profile;
  return [
    `Measured in ${source.run_url} at \`${source.head_sha}\` (${source.tests} tests, retry-free).`,
    `Runner speed per shard, removed from the durations: ${source.shard_speeds.join(' / ')}.`,
    '',
    '| Profile | Predicted seconds per shard | Spread (s) |',
    '| --- | --- | --- |',
    row('Committed', assessment.before),
    row('Refreshed', assessment.after),
    '',
    `The committed profile is ${assessment.stale ? 'stale' : 'fresh enough'}: its predicted spread is `
      + `${Math.round(spread(assessment.before))} s (threshold: ${threshold} s).`,
    ...(source.estimated ? [`Estimated, not measured: ${source.estimated.join(', ')}.`] : []),
    ...(assessment.stale ? [
      '',
      'To refresh, run this on a branch from `main` and open a PR (a risky path, so it needs a full release E2E):',
      '',
      '```bash',
      `node scripts/ci/refresh_e2e_timings.cjs --force --run ${source.run_url.split('/').pop()}`,
      '```',
      '',
      'Without `--run` it measures the newest green run.',
    ] : []),
  ].join('\n') + '\n';
}

function eligibleRun(run) {
  return run.status === 'completed' && run.conclusion === 'success' && run.run_attempt === 1
    && run.head_branch === 'main' && ['schedule', 'workflow_dispatch'].includes(run.event)
    && String(run.path).split('@')[0] === WORKFLOW_PATH && run.head_repository?.full_name === REPOSITORY;
}

/** Shard jobs in partition order, or null for a run that did not execute them all (a skipped schedule). */
function shardJobs(jobs) {
  const shards = jobs.map(job => ({ job, match: SHARD_JOB.exec(job.name) })).filter(item => item.match)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
  const complete = shards.length > 0 && shards.every((item, index) => Number(item.match[1]) === index + 1
    && Number(item.match[2]) === shards.length && item.job.conclusion === 'success');
  return complete ? shards.map(item => item.job) : null;
}

function ghApiArgs(endpoint, { allowEscapeSequences = false } = {}) {
  return ['api', ...(allowEscapeSequences ? ['--allow-escape-sequences'] : []), `repos/${REPOSITORY}/${endpoint}`];
}

function gh(endpoint, options) {
  return execFileSync('gh', ghApiArgs(endpoint, options), {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

/** The requested run, or the newest eligible one. */
function findRun(runId, fetch) {
  const candidates = runId ? [JSON.parse(fetch(`actions/runs/${runId}`))]
    : JSON.parse(fetch('actions/workflows/release-e2e.yml/runs?branch=main&status=success&per_page=50')).workflow_runs;
  for (const run of candidates.filter(eligibleRun)) {
    const jobs = shardJobs(JSON.parse(fetch(`actions/runs/${run.id}/jobs?per_page=100`)).jobs);
    if (jobs) return { run, jobs };
  }
  throw new Error('No green, retry-free, complete full release E2E run on main found.');
}

function shardCount(workflow) {
  const match = /run_e2e_shard\.cjs \$\{\{ matrix\.shard \}\}\/([1-9]\d*) /.exec(workflow);
  if (!match) throw new Error('Cannot read the shard count of the release E2E workflow.');
  return Number(match[1]);
}

function parseArguments(argv) {
  const options = { run: null, report: null, check: false, force: false };
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index];
    if (name === '--check' || name === '--force') options[name.slice(2)] = true;
    else if (name === '--run' && /^[1-9]\d*$/.test(argv[index + 1] || '')) options.run = argv[++index];
    else if (name === '--report' && argv[index + 1]) options.report = argv[++index];
    else throw new Error('Usage: node scripts/ci/refresh_e2e_timings.cjs [--run ID] [--report FILE] [--check | --force]');
  }
  return options;
}

function main(argv) {
  const options = parseArguments(argv);
  const { run, jobs } = findRun(options.run, gh);
  const current = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
  const measurement = measure(
    jobs.map(job => gh(`actions/jobs/${job.id}/logs`, { allowEscapeSequences: true })),
    current,
  );
  const discovered = listTests(path.resolve(__dirname, '../../frontend'));
  const fresh = buildProfile(discovered, measurement, { run_url: run.html_url, head_sha: run.head_sha });
  const total = shardCount(fs.readFileSync(WORKFLOW_FILE_PATH, 'utf8'));
  const assessment = assess(discovered, current, fresh, total);
  const text = report(assessment, fresh, THRESHOLD_SECONDS);
  process.stdout.write(text);
  if (options.report) fs.writeFileSync(options.report, text);
  const write = !options.check && (options.force || assessment.stale);
  if (write) fs.writeFileSync(PROFILE_PATH, `${JSON.stringify(fresh, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `stale=${assessment.stale}\n`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = {
  parseLog, measure, buildProfile, predict, assess, report, eligibleRun, shardJobs, findRun, shardCount, parseArguments,
  ghApiArgs,
};
