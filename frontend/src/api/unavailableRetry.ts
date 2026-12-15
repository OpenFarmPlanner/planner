import axios, { type GenericAbortSignal } from 'axios';
import { classifyUnavailableResponse } from './errors';

/**
 * Bounded retries of safe reads while the backend answers "not serving right
 * now" (docs/maintenance-mode.md): a deploy in progress, or the proxy's
 * 502/504 while the backend restarts. Writes are never retried here: after
 * a lost response a write may already be stored, and replaying it would
 * duplicate or overwrite it. The user saves again deliberately.
 */
export const UNAVAILABLE_RETRY_LIMIT = 2;
const SAFE_METHODS = new Set(['get', 'head']);
const DEFAULT_DELAYS_MS = [1_000, 3_000];
const MIN_DELAY_MS = 1_000;
const MAX_DELAY_MS = 10_000;

/**
 * Retried: the deploy gate's 503 refusal (it carries a gate code) and the
 * proxy's 502/504 while the backend restarts. A bare 503 is an ordinary
 * failure of that endpoint and keeps its own error handling.
 */
function isRetryableUnavailable(error: unknown): boolean {
  return classifyUnavailableResponse(error) !== null;
}

/** Delay before the next attempt, or null when the failure is not retried. */
export function unavailableRetryDelay(error: unknown, attempt: number): number | null {
  if (!axios.isAxiosError(error) || attempt >= UNAVAILABLE_RETRY_LIMIT) return null;
  if (!isRetryableUnavailable(error)) return null;
  if (!SAFE_METHODS.has((error.config?.method ?? 'get').toLowerCase())) return null;
  if (error.config?.signal?.aborted) return null;
  const retryAfter = Number(error.response?.headers?.['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(Math.max(retryAfter * 1_000, MIN_DELAY_MS), MAX_DELAY_MS);
  }
  return DEFAULT_DELAYS_MS[attempt] ?? MAX_DELAY_MS;
}

/** Resolves after `delayMs`, or at once when the request is aborted meanwhile. */
export function waitForRetry(delayMs: number, signal?: GenericAbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener?.('abort', onAbort);
  });
}
