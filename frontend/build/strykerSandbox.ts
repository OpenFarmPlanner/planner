import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const STRYKER_SANDBOX_RE = /^(.*)\/frontend\/\.stryker-tmp\/sandbox-[^/]+$/;

// Inside Stryker's sandbox (frontend/.stryker-tmp/sandbox-*), paths relative to
// vite.config.ts resolve into .stryker-tmp/ instead of the repository root.
export function resolveStrykerRepoRoot(configDir: string): string | null {
  return configDir.match(STRYKER_SANDBOX_RE)?.[1] ?? null;
}

// The bundle may outlive its serving API release. A frontend-only checkout has no version file.
export function resolveClientRelease(configDir: string): string | undefined {
  const repoRoot = resolveStrykerRepoRoot(configDir) ?? path.resolve(configDir, '..');
  const versionFile = path.join(repoRoot, 'backend/config/version.py');
  return existsSync(versionFile)
    ? readFileSync(versionFile, 'utf8').match(/^VERSION = "(\d+\.\d+\.\d+)"$/m)?.[1]
    : undefined;
}
