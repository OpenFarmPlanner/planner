/**
 * Shared safe `localStorage` access for persistent view state.
 *
 * View state (expanded rows, sorting, display options) is permanent per
 * browser (usually scoped by project id). Search texts and filters do not use
 * this helper — they remain tab-scoped or in memory so returning to a view
 * never silently hides data.
 */

export function projectViewStateKey(
  prefix: string,
  projectId: number | null | undefined,
): string | undefined {
  return typeof projectId === 'number' && Number.isFinite(projectId) && projectId > 0
    ? `${prefix}.${projectId}`
    : undefined;
}

export function readStoredViewState<T>(
  key: string | null | undefined,
  validate: (value: unknown) => T | undefined,
): T | undefined {
  if (!key) {
    return undefined;
  }
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) {
      return undefined;
    }
    return validate(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

export function writeStoredViewState(
  key: string | null | undefined,
  value: unknown,
): void {
  if (!key) {
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable or full (private browsing, quota exceeded).
  }
}

export function removeStoredViewState(key: string | null | undefined): void {
  if (!key) {
    return;
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage may be unavailable.
  }
}

export function getStoredViewStateKeys(prefix: string): string[] {
  const keys: string[] = [];
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(prefix)) {
        keys.push(key);
      }
    }
  } catch {
    return [];
  }
  return keys;
}

export function updateStoredViewState(
  key: string,
  update: (current: unknown) => unknown,
): void {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) {
      return;
    }
    const next = update(JSON.parse(raw) as unknown);
    if (next === undefined) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(next));
    }
  } catch {
    // Storage may be unavailable or hold invalid JSON.
  }
}
