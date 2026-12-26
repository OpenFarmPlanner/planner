import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveClientRelease, resolveStrykerRepoRoot } from './strykerSandbox.ts';

describe('resolveStrykerRepoRoot', () => {
  it('returns the repository root for a Stryker sandbox directory', () => {
    expect(resolveStrykerRepoRoot('/repo/frontend/.stryker-tmp/sandbox-AbC123')).toBe('/repo');
  });

  it('returns null for normal and non-sandbox directories', () => {
    expect(resolveStrykerRepoRoot('/repo/frontend')).toBeNull();
    expect(resolveStrykerRepoRoot('/repo/frontend/.stryker-tmp/sandbox-AbC123/src')).toBeNull();
    expect(resolveStrykerRepoRoot('/repo/frontend/.stryker-tmp/other-dir')).toBeNull();
  });
});

describe('resolveClientRelease', () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(tmpdir(), 'ofp-stryker-release-'));
    mkdirSync(path.join(repoRoot, 'frontend/.stryker-tmp/sandbox-test'), { recursive: true });
  });

  afterEach(() => rmSync(repoRoot, { force: true, recursive: true }));

  it('reads version.py from the repo root in a normal checkout', () => {
    mkdirSync(path.join(repoRoot, 'backend/config'), { recursive: true });
    writeFileSync(path.join(repoRoot, 'backend/config/version.py'), 'VERSION = "1.2.3"\n');

    expect(resolveClientRelease(path.join(repoRoot, 'frontend'))).toBe('1.2.3');
  });

  it('reads version.py from the real repo root inside a Stryker sandbox', () => {
    mkdirSync(path.join(repoRoot, 'backend/config'), { recursive: true });
    writeFileSync(path.join(repoRoot, 'backend/config/version.py'), 'VERSION = "1.2.3"\n');

    expect(
      resolveClientRelease(path.join(repoRoot, 'frontend/.stryker-tmp/sandbox-test')),
    ).toBe('1.2.3');
  });

  it('returns undefined when version.py is absent in a frontend-only checkout', () => {
    expect(resolveClientRelease(path.join(repoRoot, 'frontend'))).toBeUndefined();
    expect(
      resolveClientRelease(path.join(repoRoot, 'frontend/.stryker-tmp/sandbox-test')),
    ).toBeUndefined();
  });

  it('returns undefined when version.py has no matching VERSION line', () => {
    mkdirSync(path.join(repoRoot, 'backend/config'), { recursive: true });
    writeFileSync(path.join(repoRoot, 'backend/config/version.py'), 'VERSION = "invalid"\n');

    expect(resolveClientRelease(path.join(repoRoot, 'frontend'))).toBeUndefined();
  });
});
