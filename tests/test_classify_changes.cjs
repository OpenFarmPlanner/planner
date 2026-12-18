const assert = require('node:assert/strict');
const { test } = require('node:test');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { classify, classifyRange, backendScope, importedModules } = require('../scripts/ci/classify_changes.cjs');

const releaseBump = {
  'backend/config/version.py': ['VERSION = "1.181.0"', 'VERSION = "1.181.1"'],
  'backend/pyproject.toml': ['version = "1.181.0"', 'version = "1.181.1"'],
};

test('a release version bump is metadata-only', () => {
  assert.equal(classify(Object.keys(releaseBump), releaseBump).metadataOnly, true);
});

test('documentation and root Markdown are metadata-only', () => {
  const files = ['docs/testing-and-ci.md', 'docs/images/x.png', 'README.md', 'CHANGELOG.md', '.claude/skills/x/SKILL.md'];
  assert.equal(classify(files).metadataOnly, true);
});

test('any application, workflow, script or dependency change runs everything', () => {
  for (const file of ['frontend/src/App.tsx', '.github/workflows/ci.yml', 'scripts/ci/classify_changes.cjs',
    'frontend/package-lock.json', 'backend/pdm.lock', 'frontend/README.md', 'tests/test_x.cjs']) {
    assert.equal(classify(['docs/a.md', file]).metadataOnly, false, file);
  }
});

test('the API guide is served by the backend and therefore not metadata', () => {
  assert.equal(classify(['docs/api.md']).metadataOnly, false);
});

test('a version file that changes anything besides its version line runs everything', () => {
  assert.equal(classify(['backend/pyproject.toml'], {
    'backend/pyproject.toml': ['version = "1.0.1"', '"django>=6.0"'],
  }).metadataOnly, false);
  assert.equal(classify(['backend/config/version.py'], { 'backend/config/version.py': [] }).metadataOnly, false);
  assert.equal(classify(['backend/config/version.py']).metadataOnly, false);
});

test('an empty or undeterminable diff fails closed', () => {
  assert.equal(classify([]).metadataOnly, false);
});

const IMPORTED = ['farm.utils', 'crops.plant_families', 'farm.models'];

test('an ordinary application change needs neither the migration tests nor the version matrix', () => {
  for (const file of ['frontend/src/App.tsx', 'backend/farm/views.py', 'backend/farm/tests/test_crops.py',
    'backend/farm/test_postgres_row_locks.py', 'backend/farm/tests/test_postgres_row_locks.py',
    'scripts/ci/release_pr.py', '.github/workflows/e2e.yml', '.github/workflows/release-e2e.yml',
    'frontend/package-lock.json', 'tests/test_x.cjs']) {
    assert.deepEqual(backendScope([file], IMPORTED), { migrationTests: false, backendMatrix: false }, file);
  }
});

test('a migration, a migration test or what they depend on runs the migration tests', () => {
  for (const file of ['backend/farm/migrations/0202_x.py', 'backend/crops/migrations/0030_y.py',
    'backend/accounts/tests/test_migrations_no_automatic_library_trust.py', 'backend/farm/tests/migration_base.py',
    'backend/conftest.py', 'backend/pytest.ini', 'backend/config/settings.py', 'backend/config/settings_test.py',
    'backend/pyproject.toml', 'backend/pdm.lock', '.github/workflows/ci.yml',
    '.github/workflows/backend-matrix.yml', 'scripts/ci/classify_changes.cjs',
    'backend/farm/utils/text.py', 'backend/crops/plant_families.py', 'backend/farm/models/crop.py']) {
    assert.equal(backendScope([file], IMPORTED).migrationTests, true, file);
  }
  assert.equal(backendScope(['backend/farm/utils.py', 'docs/a.md'], ['farm.utils']).migrationTests, true);
});

test('a module the migrations do not import does not run the migration tests', () => {
  assert.equal(backendScope(['backend/farm/utils/text.py'], ['crops.plant_families']).migrationTests, false);
  assert.equal(backendScope(['backend/farm/utils_other.py'], ['farm.utils']).migrationTests, false);
});

test('only backend dependencies and the CI version setup run every Python and PostgreSQL version', () => {
  for (const file of ['backend/pyproject.toml', 'backend/pdm.lock', '.github/workflows/ci.yml',
    '.github/workflows/backend-matrix.yml', '.github/workflows/classify-changes.yml']) {
    assert.equal(backendScope([file]).backendMatrix, true, file);
  }
  for (const file of ['backend/farm/migrations/0202_x.py', 'backend/conftest.py', 'frontend/package-lock.json']) {
    assert.equal(backendScope([file]).backendMatrix, false, file);
  }
});

test('imports of project modules are read from migration source', () => {
  const modules = importedModules([
    'from farm.utils import normalize_text, other as o', '    import crops.plant_health_values',
    'from django.db import models', '# from farm.ignored import x', 'from farm import harvest_window',
  ].join('\n'));
  assert.deepEqual(modules.sort(), ['crops.plant_health_values', 'farm', 'farm.harvest_window', 'farm.utils',
    'farm.utils.normalize_text', 'farm.utils.other'].sort());
});

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classify-'));
  const git = (...args) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
    { cwd: dir, encoding: 'utf8' }).trim();
  const write = (map) => Object.entries(map).forEach(([name, text]) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  });
  git('init', '-q');
  write(files);
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  return { dir, base, git, write, head() { git('add', '.'); git('commit', '-qm', 'head'); return git('rev-parse', 'HEAD'); } };
}

test('classifyRange reads the imported modules from the base and applies the hotfix and metadata rules', () => {
  const r = repo({
    'backend/farm/migrations/0001_a.py': 'from farm.utils import normalize_text\n',
    'backend/farm/utils.py': 'x = 1\n', 'backend/farm/views.py': 'x = 1\n', 'docs/a.md': 'a\n',
  });
  const cwd = process.cwd();
  try {
    process.chdir(r.dir);
    r.write({ 'backend/farm/views.py': 'x = 2\n' });
    let head = r.head();
    assert.deepEqual(pick(classifyRange(r.base, head)), [false, false, false]);
    assert.deepEqual(pick(classifyRange(r.base, head, 'hotfix/v1.2.3')), [false, true, true]);
    r.write({ 'backend/farm/utils.py': 'x = 2\n' });
    head = r.head();
    assert.deepEqual(pick(classifyRange(r.base, head)), [false, true, false]);
    r.write({ 'docs/a.md': 'b\n' });
    const docsOnly = r.head();
    assert.deepEqual(pick(classifyRange(head, docsOnly)), [true, false, false]);
    assert.throws(() => classifyRange('f'.repeat(40), head));
  } finally {
    process.chdir(cwd);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

function pick(result) {
  return [result.metadataOnly, result.migrationTests, result.backendMatrix];
}
