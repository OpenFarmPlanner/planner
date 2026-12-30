// Decide from the changed files of a pull request (1) whether it changes only
// metadata (docs, Markdown, version numbers), so heavy CI jobs may be skipped,
// and which of the expensive backend jobs it needs: (2) the PostgreSQL migration
// tests and (3) the full Python/PostgreSQL version matrix. Fail closed: anything
// unexpected, including a failed diff, means "run everything". See
// docs/testing-and-ci.md.
const cp = require('node:child_process');
const fs = require('node:fs');

const VERSION = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)`;
// Each version file may only change its single version line.
const VERSION_LINES = {
  'backend/config/version.py': new RegExp(`^VERSION = "${VERSION}"$`),
  'backend/pyproject.toml': new RegExp(`^version = "${VERSION}"$`),
};
// Read by the running backend (settings.API_GUIDE_PATH), so it is not metadata.
const RUNTIME_DOCS = new Set(['docs/api.md']);

// Backend dependencies and the CI version setup: a change to any of these runs
// every Python and PostgreSQL version in the pull request (#2768).
const BACKEND_MATRIX_FILES = new Set([
  'backend/pyproject.toml',
  'backend/pdm.lock',
  '.github/workflows/ci.yml',
  '.github/workflows/backend-matrix.yml',
  '.github/workflows/classify-changes.yml',
  'scripts/ci/classify_changes.cjs',
]);
// Besides migrations and their tests, the migration tests run on what they are
// built on (test base, fixtures, settings, dependencies) and on the CI
// definition of the job itself.
const MIGRATION_TEST_FILES = new Set([
  ...BACKEND_MATRIX_FILES,
  'backend/conftest.py',
  'backend/pytest.ini',
  'backend/farm/tests/migration_base.py',
  'backend/config/sqlite_options.py',
]);
const MIGRATION_TEST_PATTERNS = [
  /^backend\/[^/]+\/migrations\//,
  /^backend\/(?:.+\/)?test_migrations_[^/]*\.py$/,
  /^backend\/config\/settings[^/]*\.py$/,
];
// Project modules that migrations and migration tests import (read from the
// base, see importedModules()): a change to one can break them, so it counts.
const PROJECT_IMPORT = /^\s*(?:from|import)\s+((?:farm|crops|accounts|notifications|community|config)(?:\.\w+)*)(?:\s+import\s+([^#\n]+))?/gm;
const IMPORT_SCOPE = [
  'backend/*/migrations/*.py', 'backend/*test_migrations_*.py', 'backend/farm/tests/migration_base.py',
];

function isDocumentation(file) {
  if (RUNTIME_DOCS.has(file)) return false;
  if (file.startsWith('docs/')) return true;
  if (!file.endsWith('.md')) return false;
  return !file.includes('/') || file.startsWith('.claude/');
}

/**
 * @param {string[]} files changed paths
 * @param {Record<string, string[]>} changedLines version file -> its added/removed lines without the +/- marker
 */
function classify(files, changedLines = {}) {
  if (!files.length) return { metadataOnly: false, reason: 'no changed files could be determined' };
  for (const file of files) {
    if (isDocumentation(file)) continue;
    const pattern = VERSION_LINES[file];
    if (!pattern) return { metadataOnly: false, reason: `${file} is not metadata` };
    const lines = changedLines[file];
    if (!lines?.length || !lines.every((line) => pattern.test(line))) {
      return { metadataOnly: false, reason: `${file} changes more than its version line` };
    }
  }
  return { metadataOnly: true, reason: `metadata-only: ${files.join(', ')}` };
}

/**
 * Module names (and imported submodule candidates) that the migration code and
 * tests import from the project.
 * @param {string} source concatenated Python source
 * @returns {string[]}
 */
function importedModules(source) {
  const modules = new Set();
  for (const [, module, names] of source.matchAll(PROJECT_IMPORT)) {
    modules.add(module);
    for (const name of (names ?? '').split(',').map((part) => part.trim().split(/\s+/)[0])) {
      if (/^\w+$/.test(name)) modules.add(`${module}.${name}`);
    }
  }
  return [...modules];
}

function isImportedModuleFile(file, modules) {
  return modules.some((module) => {
    const path = `backend/${module.replaceAll('.', '/')}`;
    return file === `${path}.py` || file === `${path}/__init__.py` || file.startsWith(`${path}/`);
  });
}

/**
 * Which expensive backend jobs a non-metadata change needs.
 * @param {string[]} files changed paths
 * @param {string[]} modules project modules imported by migrations and migration tests
 */
function backendScope(files, modules = []) {
  return {
    migrationTests: files.some((file) => MIGRATION_TEST_FILES.has(file)
      || MIGRATION_TEST_PATTERNS.some((pattern) => pattern.test(file))
      || isImportedModuleFile(file, modules)),
    backendMatrix: files.some((file) => BACKEND_MATRIX_FILES.has(file)),
  };
}

function git(...args) {
  return cp.execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', timeout: 60_000 });
}

function changedLinesOf(base, head, file) {
  return git('diff', '--unified=0', '--no-color', base, head, '--', file).split('\n')
    .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
    .map((line) => line.slice(1));
}

function importedModulesOf(base) {
  try {
    return importedModules(git('grep', '-h', '-E', '^\\s*(from|import)\\s+(farm|crops|accounts|notifications|community|config)\\b',
      base, '--', ...IMPORT_SCOPE));
  } catch (error) {
    if (error.status === 1) return []; // git grep: no match
    throw error;
  }
}

// Protected hotfix pull requests (base branch hotfix/*) always run every
// backend job: the hotfix publisher requires each of them to have succeeded.
function isHotfixBase(baseRef) {
  return baseRef.startsWith('hotfix/');
}

function classifyRange(base, head, baseRef = '') {
  const files = git('diff', '--name-only', '--no-renames', base, head).split('\n').filter(Boolean);
  const changedLines = Object.fromEntries(files.filter((file) => VERSION_LINES[file])
    .map((file) => [file, changedLinesOf(base, head, file)]));
  const result = classify(files, changedLines);
  if (isHotfixBase(baseRef)) return { ...result, migrationTests: true, backendMatrix: true };
  if (result.metadataOnly) return { ...result, migrationTests: false, backendMatrix: false };
  return { ...result, ...backendScope(files, importedModulesOf(base)) };
}

function main() {
  let result;
  try {
    const [base, head] = process.argv.slice(2);
    if (!/^[0-9a-f]{40}$/.test(base ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) {
      throw new Error('Usage: node scripts/ci/classify_changes.cjs BASE_SHA HEAD_SHA');
    }
    result = classifyRange(base, head, process.env.GITHUB_BASE_REF ?? '');
  } catch (error) {
    result = {
      metadataOnly: false, migrationTests: true, backendMatrix: true,
      reason: `classification failed, running everything: ${error.message}`,
    };
  }
  console.log(`Change classification: ${result.reason}`);
  console.log(`PostgreSQL migration tests: ${result.migrationTests}; full Python/PostgreSQL matrix: ${result.backendMatrix}`);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT,
      `metadata_only=${result.metadataOnly}\nmigration_tests=${result.migrationTests}\nbackend_matrix=${result.backendMatrix}\n`);
  }
}

if (require.main === module) main();
module.exports = { classify, classifyRange, isDocumentation, backendScope, importedModules, isHotfixBase };
