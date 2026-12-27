import axios, { type GenericAbortSignal } from 'axios';
import { classifyUnavailableResponse } from './errors';
import { isKnownUpdateInProgress } from '../deployAnnouncement/deployStatusStore';

/**
 * Bounded retries of safe reads while the backend answers "not serving right
 * now" (docs/maintenance-mode.md): a deploy in progress, or the proxy's
 * 502/504 while the backend restarts. Writes are never retried here: after
 * a lost response a write may already be stored, and replaying it would
 * duplicate or overwrite it. The user saves again deliberately.
 */
export const UNAVAILABLE_RETRY_LIMIT = 2;
/** Upper bound on waiting for a known update to finish serving reads again (10 minutes). */
export const UPDATE_WAIT_MAX_MS = 10 * 60 * 1_000;
const SAFE_METHODS = new Set(['get', 'head']);
const DEFAULT_DELAYS_MS = [1_000, 3_000];
const UPDATE_WAIT_DELAYS_MS = [2_000, 3_000, 5_000];
const MIN_DELAY_MS = 1_000;
const MAX_DELAY_MS = 10_000;
const MAX_UPDATE_WAIT_DELAY_MS = 5_000;

export const DEPLOY_ANNOUNCEMENT_PATH = '/deploy-announcement/';

export function isDeployAnnouncementRequest(url: string | undefined): boolean {
  return typeof url === 'string' && url.includes(DEPLOY_ANNOUNCEMENT_PATH);
}

/**
 * Whether `error` is a failed read caused by the backend being unavailable
 * (502, 503, or 504) while a deploy update is known to be running.
 */
export function isUnavailableReadStatus(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  if (status !== 502 && status !== 503 && status !== 504) return false;
  return SAFE_METHODS.has((error.config?.method ?? 'get').toLowerCase());
}

/**
 * Retried: the deploy gate's 503 refusal (it carries a gate code) and the
 * proxy's 502/504 while the backend restarts. A bare 503 is an ordinary
 * failure of that endpoint and keeps its own error handling outside a known update.
 */
function isRetryableUnavailable(error: unknown): boolean {
  return classifyUnavailableResponse(error) !== null;
}

export interface UnavailableRetryDecision {
  delayMs: number;
  /** True when this retry is waiting out a known update (shows the waiting notice). */
  waitForUpdate: boolean;
}

/**
 * Decides whether and how long to wait before retrying a failed safe read.
 *
 * - Writes (`POST`/`PUT`/`PATCH`/`DELETE`) are NEVER retried.
 * - During a known update, safe reads (`GET`/`HEAD`) failing with 502, 503 or
 *   504 keep retrying (every 2–5 s, up to `UPDATE_WAIT_MAX_MS`) so views load
 *   automatically once the backend answers again. `/deploy-announcement/` is
 *   excluded because its controller already polls it every few seconds.
 * - Outside a known update, retries stay bounded (`UNAVAILABLE_RETRY_LIMIT = 2`)
 *   and bare 503 responses are not retried.
 */
export function getUnavailableRetryDecision(
  error: unknown,
  attempt: number,
  options: {
    knownUpdate?: boolean;
    waitStartedAt?: number | null;
    now?: number;
  } = {},
): UnavailableRetryDecision | null {
  if (!axios.isAxiosError(error)) return null;
  if (!SAFE_METHODS.has((error.config?.method ?? 'get').toLowerCase())) return null;
  if (error.config?.signal?.aborted) return null;

  const knownUpdate = options.knownUpdate ?? isKnownUpdateInProgress();
  if (knownUpdate && !isDeployAnnouncementRequest(error.config?.url) && isUnavailableReadStatus(error)) {
    const now = options.now ?? performance.now();
    const waitStartedAt = options.waitStartedAt ?? now;
    if (now - waitStartedAt >= UPDATE_WAIT_MAX_MS) return null;
    const baseDelay = UPDATE_WAIT_DELAYS_MS[Math.min(attempt, UPDATE_WAIT_DELAYS_MS.length - 1)]
      ?? MAX_UPDATE_WAIT_DELAY_MS;
    const retryAfter = Number(error.response?.headers?.['retry-after']);
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(Math.max(retryAfter * 1_000, MIN_DELAY_MS), MAX_UPDATE_WAIT_DELAY_MS)
      : Math.min(baseDelay, MAX_UPDATE_WAIT_DELAY_MS);
    return { delayMs, waitForUpdate: true };
  }

  if (attempt >= UNAVAILABLE_RETRY_LIMIT) return null;
  if (!isRetryableUnavailable(error)) return null;
  const retryAfter = Number(error.response?.headers?.['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return {
      delayMs: Math.min(Math.max(retryAfter * 1_000, MIN_DELAY_MS), MAX_DELAY_MS),
      waitForUpdate: false,
    };
  }
  return { delayMs: DEFAULT_DELAYS_MS[attempt] ?? MAX_DELAY_MS, waitForUpdate: false };
}

/** Delay before the next attempt, or null when the failure is not retried. */
export function unavailableRetryDelay(error: unknown, attempt: number): number | null {
  return getUnavailableRetryDecision(error, attempt)?.delayMs ?? null;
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
